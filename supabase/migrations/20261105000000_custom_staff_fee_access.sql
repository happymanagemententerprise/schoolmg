-- Tier-aware custom staff accounts. Each enabled feature stores a per-user
-- access level ('view' or 'manage'), limited by the active school plan.

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS custom_title text,
  ADD COLUMN IF NOT EXISTS custom_features jsonb NOT NULL DEFAULT '{}'::jsonb;

DO $constraints$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.users'::regclass
      AND conname = 'users_custom_features_object_check'
  ) THEN
    ALTER TABLE public.users
      ADD CONSTRAINT users_custom_features_object_check
      CHECK (jsonb_typeof(custom_features) = 'object');
  END IF;

  ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_role_check;
  ALTER TABLE public.users ADD CONSTRAINT users_role_check
    CHECK (role IN ('admin','teacher','student','parent','security_guard','hostel_staff','bursar','librarian','custom_staff'));
END;
$constraints$;

-- Fees are a core billing module on every current plan. Custom staff access
-- still requires an explicit per-user grant in addition to the school plan.
UPDATE public.subscription_plans
SET features = COALESCE(features, '{}'::jsonb) || '{"fees":true}'::jsonb
WHERE code IN ('basic','pro','premium');

CREATE OR REPLACE FUNCTION private.current_user_has_school_feature(
  p_school_id uuid,
  p_feature text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.users AS u
    JOIN public.school_memberships AS sm ON sm.user_id = u.id
    WHERE u.id = public.public_user_id()
      AND u.role = 'custom_staff'
      AND u.custom_features ->> p_feature IN ('view', 'manage', 'true')
      AND sm.school_id = p_school_id
      AND sm.is_active
      AND private.school_has_feature(p_school_id, p_feature)
  );
$function$;
REVOKE ALL ON FUNCTION private.current_user_has_school_feature(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.current_user_has_school_feature(uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION private.current_user_can_manage_school_feature(
  p_school_id uuid,
  p_feature text
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.users AS u
    JOIN public.school_memberships AS sm ON sm.user_id = u.id
    WHERE u.id = public.public_user_id()
      AND u.role = 'custom_staff'
      AND u.custom_features ->> p_feature IN ('manage', 'true')
      AND sm.school_id = p_school_id
      AND sm.is_active
      AND private.school_has_feature(p_school_id, p_feature)
  );
$function$;
REVOKE ALL ON FUNCTION private.current_user_can_manage_school_feature(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION private.current_user_can_manage_school_feature(uuid, text) TO authenticated;

-- Keep fee writes protected by both the tenant membership and the selected
-- custom feature. School administrators retain their existing access.
DROP POLICY IF EXISTS fee_structures_write ON public.fee_structures;
CREATE POLICY fee_structures_write ON public.fee_structures
  FOR ALL TO authenticated
  USING (public.is_admin_user() OR private.current_user_can_manage_school_feature(school_id, 'fees'))
  WITH CHECK (public.is_admin_user() OR private.current_user_can_manage_school_feature(school_id, 'fees'));

DROP POLICY IF EXISTS student_fees_write ON public.student_fees;
CREATE POLICY student_fees_write ON public.student_fees
  FOR ALL TO authenticated
  USING (public.is_admin_user() OR private.current_user_can_manage_school_feature(school_id, 'fees'))
  WITH CHECK (public.is_admin_user() OR private.current_user_can_manage_school_feature(school_id, 'fees'));

-- Apply custom Manage grants to the modules whose tables support direct,
-- school-scoped writes. Existing role policies remain in force as well.
DO $custom_module_write_policies$
DECLARE
  v_row record;
  v_policy text;
BEGIN
  FOR v_row IN SELECT * FROM (VALUES
    ('classes','classes'), ('teacher_classes','classes'), ('subjects','subjects'),
    ('teacher_subjects','subjects'), ('departments','subjects'), ('time_slots','timetable'),
    ('timetables','timetable'),
    ('attendance','attendance'), ('attendance_daily','attendance'), ('attendance_weekly','attendance'),
    ('class_period_attendance','attendance'), ('grades','grades'), ('grading_structures','grades'), ('score_uploads','grades'),
    ('promotions','promotion'), ('promotion_overrides','promotion'), ('student_transfers','promotion'),
    ('assignments','assignments'), ('lms_lessons','lms'), ('lms_quizzes','lms'),
    ('lms_questions','lms'), ('lms_discussions','lms'), ('lms_posts','lms'),
    ('lms_attempts','lms'), ('gate_events','campus_gate'),
    ('hostels','hostel'), ('rooms','hostel'), ('hostel_staff_assignments','hostel'),
    ('hostel_presence_events','hostel'), ('hostel_daily_summaries','hostel')
  ) AS modules(table_name, feature_key)
  LOOP
    IF to_regclass(format('public.%I', v_row.table_name)) IS NULL
      OR NOT EXISTS (
        SELECT 1 FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = v_row.table_name AND column_name = 'school_id'
      ) THEN
      CONTINUE;
    END IF;
    v_policy := 'custom_manage_' || v_row.feature_key;
    EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_policy, v_row.table_name);
    EXECUTE format(
      'CREATE POLICY %I ON public.%I FOR ALL TO authenticated USING (private.current_user_can_manage_school_feature(school_id, %L)) WITH CHECK (private.current_user_can_manage_school_feature(school_id, %L))',
      v_policy, v_row.table_name, v_row.feature_key, v_row.feature_key
    );
  END LOOP;
END;
$custom_module_write_policies$;
