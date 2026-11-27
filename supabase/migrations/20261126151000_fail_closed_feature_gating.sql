BEGIN;

-- No-subscription schools are no longer treated as full access implicitly.
-- Existing reviewed schools can be opted into the old behavior explicitly;
-- new schools get the baseline modules only until they are entitled.
ALTER TABLE public.schools
  ADD COLUMN IF NOT EXISTS legacy_full_access boolean NOT NULL DEFAULT false;

-- Baseline modules are available to every active school. Add-ons require an
-- explicit toggle or an active/trialing entitled plan. A lapsed/cancelled
-- subscription no longer unlocks everything.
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
      'report_cards','promotion','student_portal','parent_portal',
      'campus_gate','fees'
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
REVOKE ALL ON FUNCTION private.school_has_feature(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.school_has_feature(uuid, text) TO authenticated;

-- The client-facing view mirrors the DB authority. Baseline keys are always
-- present, and an explicitly marked legacy school receives every known key.
DROP VIEW IF EXISTS public.school_entitlements;
CREATE VIEW public.school_entitlements
WITH (security_invoker = true)
AS
SELECT s.id AS id,
       s.name AS name,
       s.status AS status,
       sub.plan_code AS plan_code,
       p.name AS plan_name,
       s.logo_url AS logo_url,
       s.primary_color AS primary_color,
       s.additional_colors AS additional_colors,
       COALESCE(p.features, '{}'::jsonb)
         || COALESCE(s.enabled_features, '{}'::jsonb)
         || jsonb_build_object(
              'people', true, 'classes', true, 'subjects', true,
              'timetable', true, 'attendance', true, 'grades', true,
              'report_cards', true, 'promotion', true, 'student_portal', true,
              'parent_portal', true, 'campus_gate', true, 'fees', true
            )
         || CASE WHEN s.legacy_full_access THEN jsonb_build_object(
              'assignments', true, 'lms', true, 'analytics', true,
              'leaderboards', true, 'parent_attendance', true, 'push', true,
              'security_guard', true, 'pickup_alerts', true,
              'priority_support', true, 'hostel', true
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

-- Server-side callers (campus-api / optional Node mirror) read this instead of
-- maintaining a second copy of the plan map. Clients cannot call it.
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
    'report_cards','promotion','student_portal','parent_portal','campus_gate','fees',
    'assignments','lms','analytics','leaderboards','parent_attendance','push',
    'security_guard','pickup_alerts','priority_support','hostel'
  ]) AS feature;
$function$;
REVOKE ALL ON FUNCTION public.school_feature_flags(uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.school_feature_flags(uuid) TO service_role;

COMMIT;
