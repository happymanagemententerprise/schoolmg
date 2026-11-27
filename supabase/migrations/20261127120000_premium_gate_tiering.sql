-- Premium-only campus gate and gate-first attendance
--
-- Tiering is feature-key based, but the catalog had no rank and campus_gate
-- was a baseline module. This migration adds a real tier_level, makes the
-- campus gate and gate-first attendance Premium entitlements (or legacy full
-- access), and removes stale Basic/Pro gate grants. Add-ons remain a separate
-- Standard-tier onboarding option and still cannot grant the gate itself.
--
-- Existing user/password/auth_user_id rows and attendance history are untouched.

BEGIN;

-- ── 1. Real tier rank on the plan catalog ─────────────────────
ALTER TABLE public.subscription_plans
  ADD COLUMN IF NOT EXISTS tier_level integer;

UPDATE public.subscription_plans
SET tier_level = COALESCE(
  CASE code
    WHEN 'basic' THEN 1
    WHEN 'standard' THEN 2
    WHEN 'pro' THEN 3
    WHEN 'premium' THEN 4
  END,
  0
);

ALTER TABLE public.subscription_plans
  ALTER COLUMN tier_level SET NOT NULL;

DO $tier_check$
DECLARE
  v_name text;
BEGIN
  SELECT conname INTO v_name
  FROM pg_constraint
  WHERE conrelid = 'public.subscription_plans'::regclass
    AND conname = 'subscription_plans_tier_level_check';

  IF v_name IS NOT NULL THEN
    ALTER TABLE public.subscription_plans DROP CONSTRAINT subscription_plans_tier_level_check;
  END IF;
END
$tier_check$;

ALTER TABLE public.subscription_plans
  ADD CONSTRAINT subscription_plans_tier_level_check
  CHECK (tier_level BETWEEN 0 AND 4);

CREATE OR REPLACE FUNCTION private.set_subscription_plan_tier_level()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
BEGIN
  NEW.tier_level := COALESCE(
    CASE NEW.code
      WHEN 'basic' THEN 1
      WHEN 'standard' THEN 2
      WHEN 'pro' THEN 3
      WHEN 'premium' THEN 4
    END,
    0
  );
  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.set_subscription_plan_tier_level()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS hma_set_subscription_plan_tier_level ON public.subscription_plans;
CREATE TRIGGER hma_set_subscription_plan_tier_level
  BEFORE INSERT OR UPDATE OF code, tier_level ON public.subscription_plans
  FOR EACH ROW EXECUTE FUNCTION private.set_subscription_plan_tier_level();

-- ── 2. Gate features belong only to Premium ──────────────────
UPDATE public.subscription_plans
SET features = COALESCE(features, '{}'::jsonb) - 'campus_gate'
WHERE code IN ('basic', 'pro');

UPDATE public.subscription_plans
SET features = COALESCE(features, '{}'::jsonb)
  || '{"campus_gate": true, "gate_first_attendance": true}'::jsonb
WHERE code = 'premium';

-- Remove only the stale gate toggle from non-Premium schools. Other add-ons,
-- users, memberships, subscriptions and attendance rows are not changed.
UPDATE public.schools s
SET enabled_features = COALESCE(s.enabled_features, '{}'::jsonb) - 'campus_gate'
WHERE COALESCE(s.enabled_features, '{}'::jsonb) ? 'campus_gate'
  AND NOT COALESCE(s.legacy_full_access, false)
  AND NOT EXISTS (
    SELECT 1
    FROM public.school_subscriptions ss
    JOIN public.subscription_plans p ON p.code = ss.plan_code
    WHERE ss.school_id = s.id
      AND ss.status IN ('active', 'trialing')
      AND p.tier_level = 4
  );

-- ── 3. Entitlement authority ──────────────────────────────────
CREATE OR REPLACE FUNCTION private.school_has_feature(p_school_id uuid, p_feature text)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT
    p_feature IN (
      'people','classes','subjects','timetable','attendance','grades',
      'report_cards','promotion','student_portal','parent_portal','fees'
    )
    OR EXISTS (
      SELECT 1 FROM public.schools s
      WHERE s.id = p_school_id AND s.legacy_full_access
    )
    OR EXISTS (
      SELECT 1 FROM public.schools s
      WHERE s.id = p_school_id
        AND COALESCE((s.enabled_features ->> p_feature)::boolean, false)
    )
    OR EXISTS (
      SELECT 1
      FROM public.school_subscriptions ss
      JOIN public.subscription_plans p ON p.code = ss.plan_code
      WHERE ss.school_id = p_school_id
        AND ss.status IN ('active', 'trialing')
        AND p.is_available
        AND COALESCE((p.features ->> p_feature)::boolean, false)
    );
$function$;
REVOKE ALL ON FUNCTION private.school_has_feature(uuid, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.school_has_feature(uuid, text) TO authenticated;

DROP VIEW IF EXISTS public.school_entitlements;
CREATE VIEW public.school_entitlements
WITH (security_invoker = false, security_barrier = true)
AS
SELECT s.id AS id,
       s.name AS name,
       s.status AS status,
       sub.plan_code AS plan_code,
       p.name AS plan_name,
       COALESCE(p.tier_level, 0) AS tier_level,
       s.logo_url AS logo_url,
       s.primary_color AS primary_color,
       s.additional_colors AS additional_colors,
       COALESCE(p.features, '{}'::jsonb)
         || COALESCE(s.enabled_features, '{}'::jsonb)
         || jsonb_build_object(
              'people', true, 'classes', true, 'subjects', true,
              'timetable', true, 'attendance', true, 'grades', true,
              'report_cards', true, 'promotion', true, 'student_portal', true,
              'parent_portal', true, 'fees', true
            )
         || CASE WHEN s.legacy_full_access THEN jsonb_build_object(
              'assignments', true, 'lms', true, 'analytics', true,
              'leaderboards', true, 'parent_attendance', true, 'push', true,
              'campus_gate', true, 'security_guard', true, 'pickup_alerts', true,
              'gate_first_attendance', true, 'priority_support', true, 'hostel', true
            ) ELSE '{}'::jsonb END AS features
FROM public.schools AS s
LEFT JOIN LATERAL (
  SELECT ss.plan_code
  FROM public.school_subscriptions AS ss
  WHERE ss.school_id = s.id AND ss.status IN ('active', 'trialing')
  ORDER BY ss.starts_on DESC NULLS LAST, ss.created_at DESC NULLS LAST
  LIMIT 1
) AS sub ON true
LEFT JOIN public.subscription_plans AS p ON p.code = sub.plan_code
WHERE private.has_school_access(s.id);
REVOKE ALL ON public.school_entitlements FROM PUBLIC, anon;
GRANT SELECT ON public.school_entitlements TO authenticated;
COMMENT ON VIEW public.school_entitlements IS
  'Definer view filtered by private.has_school_access(); merges active plan features, add-ons and baseline modules. campus_gate and gate_first_attendance are Premium-only.';

CREATE OR REPLACE FUNCTION public.school_feature_flags(p_school_id uuid)
RETURNS jsonb
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT COALESCE(jsonb_object_agg(feature, true) FILTER (WHERE private.school_has_feature(p_school_id, feature)), '{}'::jsonb)
  FROM unnest(ARRAY[
    'people','classes','subjects','timetable','attendance','grades',
    'report_cards','promotion','student_portal','parent_portal','fees',
    'campus_gate','gate_first_attendance','security_guard','pickup_alerts',
    'assignments','lms','analytics','leaderboards','parent_attendance','push',
    'priority_support','hostel'
  ]) AS feature;
$function$;
REVOKE ALL ON FUNCTION public.school_feature_flags(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.school_feature_flags(uuid) TO service_role;

-- ── 4. Gate-first attendance only for entitled schools ───────
CREATE OR REPLACE FUNCTION private.require_gate_checkin_for_attendance()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_date date;
BEGIN
  IF lower(NEW.status) NOT IN ('present', 'late') THEN
    RETURN NEW;
  END IF;

  IF (SELECT auth.uid()) IS NULL THEN
    RETURN NEW;
  END IF;

  IF NOT private.school_has_feature(NEW.school_id, 'gate_first_attendance') THEN
    RETURN NEW;
  END IF;

  IF TG_TABLE_NAME = 'attendance' THEN
    v_date := NEW.date;
  ELSE
    v_date := NEW.attendance_date;
  END IF;

  IF v_date IS NULL OR NEW.student_id IS NULL OR NEW.school_id IS NULL THEN
    RAISE EXCEPTION 'A gate check-in is required before attendance can be recorded.'
      USING ERRCODE = '23514';
  END IF;

  IF NOT private.student_checked_in_at_gate(NEW.student_id, NEW.school_id, v_date) THEN
    RAISE EXCEPTION 'Student must sign in at the gate before attendance can be recorded.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.require_gate_checkin_for_attendance()
  FROM PUBLIC, anon, authenticated;
COMMENT ON FUNCTION private.require_gate_checkin_for_attendance() IS
  'On Premium-entitled schools, blocks browser present/late attendance writes unless the student has a same-day gate arrival.';

CREATE OR REPLACE FUNCTION public.gate_checkins_for_school_date(
  p_school_id uuid,
  p_date date
)
RETURNS TABLE (student_id bigint)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF (SELECT auth.uid()) IS NOT NULL THEN
    IF NOT private.has_school_access(p_school_id) THEN
      RAISE EXCEPTION 'No access to this school.' USING ERRCODE = '42501';
    END IF;
    IF NOT private.school_has_feature(p_school_id, 'campus_gate') THEN
      RAISE EXCEPTION 'The campus gate requires a Premium plan.' USING ERRCODE = '42501';
    END IF;
    IF NOT EXISTS (
      SELECT 1
      FROM public.users u
      WHERE u.auth_user_id = (SELECT auth.uid())
        AND u.role NOT IN ('student', 'parent')
    ) THEN
      RAISE EXCEPTION 'School staff access is required.' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN QUERY
  SELECT DISTINCT g.student_id
  FROM public.gate_events g
  WHERE g.school_id = p_school_id
    AND g.event_type = 'arrival'
    AND (g.event_at AT TIME ZONE 'Africa/Lagos')::date = p_date;
END;
$function$;
REVOKE ALL ON FUNCTION public.gate_checkins_for_school_date(uuid, date)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gate_checkins_for_school_date(uuid, date) TO authenticated, service_role;
COMMENT ON FUNCTION public.gate_checkins_for_school_date(uuid, date) IS
  'Student IDs with a gate arrival on a school date; Premium staff and the campus API only.';

-- ── 5. Operational roles cannot bypass plan checks via RPC ───
CREATE OR REPLACE FUNCTION private.require_operational_role_features()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
     AND NEW.role IS NOT DISTINCT FROM OLD.role
     AND NEW.school_id IS NOT DISTINCT FROM OLD.school_id THEN
    RETURN NEW;
  END IF;

  IF NEW.role = 'security_guard'
     AND NOT private.school_has_feature(NEW.school_id, 'campus_gate') THEN
    RAISE EXCEPTION 'Security Guard accounts require the Premium campus gate.'
      USING ERRCODE = '42501';
  END IF;

  IF NEW.role = 'hostel_staff'
     AND NOT private.school_has_feature(NEW.school_id, 'hostel') THEN
    RAISE EXCEPTION 'Hostel Supervisor accounts require the hostel feature.'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.require_operational_role_features()
  FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS hma_operational_role_features ON public.users;
CREATE TRIGGER hma_operational_role_features
  BEFORE INSERT OR UPDATE ON public.users
  FOR EACH ROW EXECUTE FUNCTION private.require_operational_role_features();

-- ── 6. Owner plan/add-on RPCs expose and enforce tier rank ───
DROP FUNCTION IF EXISTS public.platform_available_plans();
DROP FUNCTION IF EXISTS private.platform_available_plans();

CREATE OR REPLACE FUNCTION private.platform_available_plans()
RETURNS TABLE (
  code text,
  name text,
  tier_level integer,
  price_per_student_per_term bigint,
  currency text
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT p.code, p.name, p.tier_level, p.price_per_student_per_term, p.currency
  FROM public.subscription_plans AS p
  WHERE p.is_available
    AND EXISTS (
      SELECT 1
      FROM public.platform_memberships AS pm
      WHERE pm.auth_user_id = (SELECT auth.uid())
        AND pm.platform_role = 'saas_owner'
        AND pm.is_active
    )
  ORDER BY p.tier_level, p.price_per_student_per_term, p.name;
$function$;
REVOKE ALL ON FUNCTION private.platform_available_plans()
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.platform_available_plans() TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_available_plans()
RETURNS TABLE (
  code text,
  name text,
  tier_level integer,
  price_per_student_per_term bigint,
  currency text
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $function$
  SELECT * FROM private.platform_available_plans();
$function$;
REVOKE ALL ON FUNCTION public.platform_available_plans() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_available_plans() TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_set_school_enabled_features(
  p_school_id uuid,
  p_features jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_features jsonb := COALESCE(p_features, '{}'::jsonb);
  v_allowed  text[] := ARRAY['security_guard', 'pickup_alerts', 'hostel', 'priority_support'];
  v_exists   boolean;
BEGIN
  IF (SELECT auth.uid()) IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.platform_memberships pm
    WHERE pm.auth_user_id = (SELECT auth.uid())
      AND pm.platform_role = 'saas_owner' AND pm.is_active
  ) THEN
    RAISE EXCEPTION 'Active SaaS-owner access is required.' USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.jsonb_typeof(v_features) <> 'object' THEN
    RAISE EXCEPTION 'Choose at most two supported premium add-on features.'
      USING ERRCODE = '22023';
  END IF;

  IF (SELECT count(*) FROM pg_catalog.jsonb_object_keys(v_features)) > 2
     OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_each_text(v_features) WHERE value <> 'true')
     OR EXISTS (
       SELECT 1 FROM pg_catalog.jsonb_object_keys(v_features) AS feature
       WHERE feature <> ALL (v_allowed)
     ) THEN
    RAISE EXCEPTION 'Choose at most two supported premium add-on features.'
      USING ERRCODE = '22023';
  END IF;

  SELECT EXISTS (
    SELECT 1
    FROM public.schools s
    WHERE s.id = p_school_id
      AND (
        s.legacy_full_access
        OR EXISTS (
          SELECT 1
          FROM public.school_subscriptions ss
          JOIN public.subscription_plans p ON p.code = ss.plan_code
          WHERE ss.school_id = s.id
            AND ss.status IN ('active', 'trialing')
            AND p.tier_level = 2
        )
      )
  ) INTO v_exists;
  IF NOT v_exists THEN
    RAISE EXCEPTION 'Add-ons can only be selected for Standard-tier schools.'
      USING ERRCODE = '22023';
  END IF;

  INSERT INTO private.platform_addon_updates (xact_id) VALUES (pg_catalog.txid_current())
  ON CONFLICT DO NOTHING;

  UPDATE public.schools
  SET enabled_features = COALESCE(enabled_features, '{}'::jsonb) || v_features
  WHERE id = p_school_id;

  DELETE FROM private.platform_addon_updates WHERE xact_id = pg_catalog.txid_current();

  RETURN v_features;
END;
$function$;
REVOKE ALL ON FUNCTION public.platform_set_school_enabled_features(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_set_school_enabled_features(uuid, jsonb) TO authenticated;

COMMIT;
