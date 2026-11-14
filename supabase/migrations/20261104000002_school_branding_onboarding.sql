-- ============================================================
--  Happy Man Academy — School primary_color in onboarding RPC
--  Adds p_primary_color to platform_onboard_school so the SaaS
--  owner can set each school's brand colour at creation time.
-- ============================================================

BEGIN;

-- Drop and recreate the RPC with the new parameter.
-- Using DROP + CREATE so the parameter list change is clean.
DROP FUNCTION IF EXISTS public.platform_onboard_school(
  text, text, text, text, text, smallint, smallint
);

CREATE OR REPLACE FUNCTION public.platform_onboard_school(
  p_organization_name text,
  p_school_name       text,
  p_admin_name        text,
  p_admin_email       text,
  p_plan_code         text,
  p_prepaid_terms     smallint DEFAULT 1,
  p_discount_percent  smallint DEFAULT 0,
  p_primary_color     text     DEFAULT NULL
)
RETURNS TABLE (
  organization_id  uuid,
  school_id        uuid,
  admin_profile_id bigint,
  plan_price       bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_org_id    uuid;
  v_school_id uuid;
  v_admin_id  bigint;
  v_plan      public.subscription_plans%ROWTYPE;
  v_email     text := lower(btrim(p_admin_email));
  v_color     text := NULL;
BEGIN
  -- Auth check: caller must be an active SaaS owner
  IF (SELECT auth.uid()) IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.platform_memberships AS pm
    WHERE pm.auth_user_id = (SELECT auth.uid())
      AND pm.platform_role = 'saas_owner'
      AND pm.is_active
  ) THEN
    RAISE EXCEPTION 'Active SaaS-owner access is required.' USING ERRCODE = '42501';
  END IF;

  -- Input validation
  IF length(btrim(p_organization_name)) NOT BETWEEN 2 AND 120
    OR length(btrim(p_school_name)) NOT BETWEEN 2 AND 120
    OR length(btrim(p_admin_name)) NOT BETWEEN 2 AND 120
    OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    OR p_prepaid_terms NOT BETWEEN 1 AND 3
    OR p_discount_percent NOT BETWEEN 0 AND 100
  THEN
    RAISE EXCEPTION 'Check the organization, school, administrator, email and prepaid values.'
      USING ERRCODE = '22023';
  END IF;

  -- Validate hex color if supplied (#RGB or #RRGGBB)
  IF p_primary_color IS NOT NULL THEN
    v_color := btrim(p_primary_color);
    IF v_color !~ '^#[0-9a-fA-F]{3}$' AND v_color !~ '^#[0-9a-fA-F]{6}$' THEN
      RAISE EXCEPTION 'primary_color must be a hex color (#RGB or #RRGGBB).'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF EXISTS (SELECT 1 FROM public.users AS u WHERE lower(btrim(u.email)) = v_email) THEN
    RAISE EXCEPTION 'An account profile already exists for this email. Use another administrator email.'
      USING ERRCODE = '23505';
  END IF;

  SELECT * INTO v_plan
  FROM public.subscription_plans AS p
  WHERE p.code = btrim(p_plan_code) AND p.is_available
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Choose an available subscription plan.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.organizations (name)
  VALUES (btrim(p_organization_name))
  RETURNING id INTO v_org_id;

  INSERT INTO public.schools (organization_id, name, status, primary_color)
  VALUES (v_org_id, btrim(p_school_name), 'active', v_color)
  RETURNING id INTO v_school_id;

  INSERT INTO public.school_memberships (school_id, user_id, role)
  SELECT v_school_id, u.id, 'admin'
  FROM public.users AS u
  WHERE u.id = (SELECT id FROM public.users LIMIT 1)
  ON CONFLICT DO NOTHING;

  -- Create the first administrator profile
  INSERT INTO public.users (name, email, role, school_id)
  VALUES (btrim(p_admin_name), v_email, 'Administrator', v_school_id)
  RETURNING id INTO v_admin_id;

  INSERT INTO public.school_memberships (school_id, user_id, role)
  VALUES (v_school_id, v_admin_id, 'admin')
  ON CONFLICT DO NOTHING;

  -- Attach subscription
  INSERT INTO public.school_subscriptions (
    school_id, plan_code, status, starts_on,
    prepaid_terms, discount_percent, price_per_student_per_term
  ) VALUES (
    v_school_id, v_plan.code, 'active', current_date,
    p_prepaid_terms, p_discount_percent, v_plan.price_per_student_per_term
  );

  RETURN QUERY SELECT v_org_id, v_school_id, v_admin_id, v_plan.price_per_student_per_term;
END;
$function$;

REVOKE ALL ON FUNCTION public.platform_onboard_school(
  text, text, text, text, text, smallint, smallint, text
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_onboard_school(
  text, text, text, text, text, smallint, smallint, text
) TO authenticated;

COMMIT;
