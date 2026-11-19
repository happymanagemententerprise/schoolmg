-- SaaS owner school editing and reusable multi-school groups.
BEGIN;

CREATE TABLE IF NOT EXISTS public.school_groups (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 100),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS school_groups_name_ci_key
  ON public.school_groups (lower(btrim(name)));

CREATE TABLE IF NOT EXISTS public.school_group_memberships (
  school_id uuid NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  group_id uuid NOT NULL REFERENCES public.school_groups(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (school_id, group_id)
);
ALTER TABLE public.school_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.school_group_memberships ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.school_groups, public.school_group_memberships FROM PUBLIC, anon, authenticated;

CREATE OR REPLACE FUNCTION public.platform_school_details(p_school_id uuid)
RETURNS jsonb LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' AS $function$
DECLARE v_result jsonb;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.platform_memberships pm
    WHERE pm.auth_user_id = (SELECT auth.uid()) AND pm.platform_role = 'saas_owner' AND pm.is_active
  ) THEN RAISE EXCEPTION 'Active SaaS-owner access is required.' USING ERRCODE = '42501'; END IF;

  SELECT jsonb_build_object(
    'id', s.id, 'name', s.name, 'status', s.status, 'logo_url', s.logo_url,
    'primary_color', COALESCE(s.primary_color, '#254c46'),
    'organization_name', o.name,
    'plan_code', sub.plan_code, 'plan_name', p.name,
    'subscription_status', sub.status,
    'price_per_student_per_term', sub.price_per_student_per_term,
    'prepaid_terms', sub.prepaid_terms, 'discount_percent', sub.discount_percent,
    'groups', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name) ORDER BY g.name)
      FROM public.school_group_memberships gm JOIN public.school_groups g ON g.id = gm.group_id
      WHERE gm.school_id = s.id), '[]'::jsonb),
    'all_groups', COALESCE((SELECT jsonb_agg(jsonb_build_object('id', g.id, 'name', g.name) ORDER BY g.name)
      FROM public.school_groups g), '[]'::jsonb)
  ) INTO v_result
  FROM public.schools s
  JOIN public.organizations o ON o.id = s.organization_id
  LEFT JOIN LATERAL (
    SELECT ss.plan_code, ss.status, ss.price_per_student_per_term, ss.prepaid_terms, ss.discount_percent
    FROM public.school_subscriptions ss WHERE ss.school_id = s.id
    ORDER BY CASE WHEN ss.status IN ('active', 'trialing', 'past_due') THEN 0 ELSE 1 END,
      ss.starts_on DESC NULLS LAST, ss.created_at DESC LIMIT 1
  ) sub ON true
  LEFT JOIN public.subscription_plans p ON p.code = sub.plan_code
  WHERE s.id = p_school_id;
  IF v_result IS NULL THEN RAISE EXCEPTION 'School not found.' USING ERRCODE = 'P0002'; END IF;
  RETURN v_result;
END;
$function$;
REVOKE ALL ON FUNCTION public.platform_school_details(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_school_details(uuid) TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_update_school(
  p_school_id uuid, p_school_name text, p_school_status text,
  p_primary_color text, p_plan_code text, p_prepaid_terms smallint,
  p_discount_percent smallint, p_group_names text[]
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_plan public.subscription_plans%ROWTYPE;
  v_updated_rows integer;
  v_group_names text[];
  v_name text;
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM public.platform_memberships pm
    WHERE pm.auth_user_id = (SELECT auth.uid()) AND pm.platform_role = 'saas_owner' AND pm.is_active
  ) THEN RAISE EXCEPTION 'Active SaaS-owner access is required.' USING ERRCODE = '42501'; END IF;
  IF length(btrim(p_school_name)) NOT BETWEEN 2 AND 120
    OR p_school_status NOT IN ('active', 'suspended', 'closed')
    OR p_prepaid_terms NOT BETWEEN 1 AND 3
    OR p_discount_percent NOT BETWEEN 0 AND 100
    OR p_primary_color !~ '^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$'
    OR coalesce(cardinality(p_group_names), 0) > 30
  THEN RAISE EXCEPTION 'Check the school name, status, colour, plan and billing values.' USING ERRCODE = '22023'; END IF;
  IF NOT EXISTS (SELECT 1 FROM public.schools WHERE id = p_school_id) THEN
    RAISE EXCEPTION 'School not found.' USING ERRCODE = 'P0002';
  END IF;
  IF EXISTS (SELECT 1 FROM unnest(COALESCE(p_group_names, ARRAY[]::text[])) AS groups(name)
    WHERE length(btrim(groups.name)) NOT BETWEEN 2 AND 100) THEN
    RAISE EXCEPTION 'Group names must be between 2 and 100 characters.' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO v_plan FROM public.subscription_plans
  WHERE code = btrim(p_plan_code) AND is_available FOR SHARE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Choose an available subscription tier.' USING ERRCODE = '22023'; END IF;

  UPDATE public.schools SET name = btrim(p_school_name), status = p_school_status,
    primary_color = p_primary_color WHERE id = p_school_id;

  UPDATE public.school_subscriptions SET plan_code = v_plan.code,
    prepaid_terms = p_prepaid_terms, discount_percent = p_discount_percent,
    price_per_student_per_term = v_plan.price_per_student_per_term
  WHERE id = (SELECT id FROM public.school_subscriptions
    WHERE school_id = p_school_id
    ORDER BY CASE WHEN status IN ('active', 'trialing', 'past_due') THEN 0 ELSE 1 END,
      starts_on DESC NULLS LAST, created_at DESC LIMIT 1 FOR UPDATE);
  GET DIAGNOSTICS v_updated_rows = ROW_COUNT;
  IF v_updated_rows = 0 THEN
    INSERT INTO public.school_subscriptions (school_id, plan_code, status, starts_on,
      prepaid_terms, discount_percent, price_per_student_per_term)
    VALUES (p_school_id, v_plan.code, 'active', current_date, p_prepaid_terms,
      p_discount_percent, v_plan.price_per_student_per_term);
  END IF;

  DELETE FROM public.school_group_memberships WHERE school_id = p_school_id;
  SELECT COALESCE(array_agg(DISTINCT btrim(n)), ARRAY[]::text[]) INTO v_group_names
    FROM unnest(COALESCE(p_group_names, ARRAY[]::text[])) AS items(n);
  FOREACH v_name IN ARRAY v_group_names
  LOOP
    INSERT INTO public.school_groups (name) VALUES (v_name)
    ON CONFLICT ((lower(btrim(name)))) DO NOTHING;
    INSERT INTO public.school_group_memberships (school_id, group_id)
    SELECT p_school_id, id FROM public.school_groups WHERE lower(btrim(name)) = lower(v_name)
    ON CONFLICT DO NOTHING;
  END LOOP;
  RETURN public.platform_school_details(p_school_id);
END;
$function$;
REVOKE ALL ON FUNCTION public.platform_update_school(uuid, text, text, text, text, smallint, smallint, text[]) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_update_school(uuid, text, text, text, text, smallint, smallint, text[]) TO authenticated;

COMMIT;
