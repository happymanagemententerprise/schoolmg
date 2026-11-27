BEGIN;

-- Stage 2 of service-role narrowing. Only relations and RPCs actually used by
-- checked-in Edge Functions / the optional Node mirror keep privileges. Dangerous
-- maintenance options (TRUNCATE, TRIGGER, REFERENCES) are removed everywhere.
DO $migrations$
DECLARE
  r record;
BEGIN
  FOR r IN
    SELECT c.relname, n.nspname, a.privilege_type
    FROM pg_class AS c
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    CROSS JOIN LATERAL aclexplode(c.relacl) AS a
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r','p','v','m','f','S')
      AND a.grantee = (SELECT oid FROM pg_roles WHERE rolname = 'service_role')
  LOOP
    EXECUTE format('REVOKE %s ON %I.%I FROM service_role', r.privilege_type, r.nspname, r.relname);
  END LOOP;

  FOR r IN
    SELECT p.proname, n.nspname, pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_proc AS p
    JOIN pg_namespace AS n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND has_function_privilege('service_role', p.oid, 'EXECUTE')
  LOOP
    EXECUTE format('REVOKE EXECUTE ON FUNCTION %I.%I(%s) FROM service_role', r.nspname, r.proname, r.args);
  END LOOP;
END;
$migrations$;

-- Verified read/write relations used by campus-api, payment-checkout and the
-- Node mirror API. Other relations (including platform_owner_invites,
-- school_entitlements, security_audit_log and legacy LMS tables) stay revoked.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.class_period_attendance,
  public.classes,
  public.departments,
  public.events,
  public.gate_events,
  public.hostel_daily_summaries,
  public.hostel_presence_events,
  public.hostel_staff_assignments,
  public.hostels,
  public.notification_dispatches,
  public.organization_memberships,
  public.parent_pickup_pins,
  public.parent_students,
  public.payment_transactions,
  public.platform_memberships,
  public.push_subscriptions,
  public.school_memberships,
  public.school_notifications,
  public.schools,
  public.student_fees,
  public.students,
  public.teacher_classes,
  public.teacher_subjects,
  public.terms,
  public.time_slots,
  public.timetable_swaps,
  public.timetables,
  public.users
TO service_role;

-- hma_initials was inherited through PUBLIC; it is only used in seed SQL and
-- does not need to be callable by any live role.
REVOKE ALL ON FUNCTION public.hma_initials(text) FROM PUBLIC, anon, authenticated, service_role;

-- The only service-role RPCs still needed by deployed code and scheduled jobs.
GRANT EXECUTE ON FUNCTION public.confirm_payment(text) TO service_role;
GRANT EXECUTE ON FUNCTION public.school_feature_flags(uuid) TO service_role;
GRANT EXECUTE ON FUNCTION public.birthday_digest() TO service_role;
GRANT EXECUTE ON FUNCTION public.preclass_push_scan() TO service_role;

-- Future public objects must not silently inherit the old broad grants.
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON TABLES FROM service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON SEQUENCES FROM service_role;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM service_role;

COMMIT;
