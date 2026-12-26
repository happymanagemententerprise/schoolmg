-- Offboarding export: let the campus-api service role read every school-data
-- table for a single school, and record each export in the append-only audit
-- trail through a SECURITY DEFINER RPC.
--
-- This does not widen anon/authenticated access: RLS and existing table grants
-- for browser roles are unchanged. Platform-internal tables and the audit log
-- are deliberately excluded from the export table list.

BEGIN;

-- Every public base table with a school_id column, plus organizations and
-- school_groups (the only related tables without school_id).
DO $export_grants$
DECLARE
  v_table text;
BEGIN
  FOREACH v_table IN ARRAY ARRAY[
    'approval_requests', 'assignments', 'attendance', 'attendance_daily',
    'attendance_weekly', 'class_period_attendance', 'classes', 'commendations',
    'departments', 'events', 'fee_structures', 'gate_events', 'grades',
    'grading_structures', 'hostel_daily_summaries', 'hostel_presence_events',
    'hostel_staff_assignments', 'hostels', 'lms_attempts', 'lms_discussions',
    'lms_lessons', 'lms_posts', 'lms_questions', 'lms_quizzes',
    'notification_dispatches', 'organization_memberships',
    'parent_absence_acknowledgements', 'parent_engagements', 'parent_exemptions',
    'parent_pickup_pins', 'parent_students', 'path_requests',
    'payment_transactions', 'portfolio_artifacts', 'promotion_overrides',
    'promotions', 'push_outbox', 'push_subscriptions', 'remarks', 'rooms',
    'school_configuration', 'school_group_memberships', 'school_memberships',
    'school_notifications', 'school_student_counts', 'school_subscriptions',
    'score_uploads', 'sessions', 'student_fees', 'student_transfers', 'students',
    'subject_choice_group_items', 'subject_choice_groups',
    'subject_selection_rules', 'subject_selections', 'subjects',
    'subscription_plans', 'teacher_classes', 'teacher_recognitions',
    'teacher_subjects', 'terms', 'time_slots', 'timetable_settings',
    'timetable_swaps', 'timetables', 'users', 'weekly_topics',
    'organizations', 'school_groups', 'schools'
  ] LOOP
    EXECUTE format('GRANT SELECT ON TABLE public.%I TO service_role', v_table);
  END LOOP;
END;
$export_grants$;

-- Dynamic table discovery for the export handler, so newly added school-scoped
-- tables appear in exports once they are granted to service_role above.
CREATE OR REPLACE FUNCTION public.platform_school_export_tables()
RETURNS TABLE(table_name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $function$
  SELECT c.relname::text
  FROM pg_catalog.pg_class AS c
  JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
  JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.oid
  WHERE n.nspname = 'public'
    AND c.relkind IN ('r', 'p')
    AND a.attname = 'school_id'
    AND NOT a.attisdropped
    AND c.relname NOT IN (
      'platform_memberships', 'platform_owner_invites', 'platform_school_dashboard'
    )
  ORDER BY c.relname;
$function$;

REVOKE ALL ON FUNCTION public.platform_school_export_tables() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.platform_school_export_tables() TO service_role;

-- Append-only audit entry for each completed school data export.
CREATE OR REPLACE FUNCTION public.platform_log_school_export(
  p_school_id uuid,
  p_actor_auth_id uuid,
  p_detail jsonb
)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
BEGIN
  INSERT INTO public.security_audit_log(actor_auth_id, action, detail)
  VALUES (
    p_actor_auth_id,
    'platform_school_data_export',
    jsonb_build_object('school_id', p_school_id) || COALESCE(p_detail, '{}'::jsonb)
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.platform_log_school_export(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.platform_log_school_export(uuid, uuid, jsonb) TO service_role;

COMMIT;
