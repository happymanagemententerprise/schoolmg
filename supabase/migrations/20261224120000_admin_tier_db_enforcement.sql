-- Database-level enforcement of Happy Campus staff/admin tiers.
--
-- Run in Supabase SQL Editor, or apply with:
--   supabase db push --linked --include-all --yes
--
-- Role matrix enforced here (interactive authenticated writes only):
--   * School Owner   : completely read-only on every public table.
--   * Vice Principal : cannot write users/memberships, cannot decide approval
--                      requests directly, and cannot change approval-gated
--                      session/term settings or create/remove sessions or
--                      terms; high-impact changes must be requested via an
--                      approval_requests row (pending) for the Principal.
--   * Principal      : cannot write users/memberships and cannot decide
--                      approval requests directly; decisions must go through
--                      public.principal_decide_request(), which verifies the
--                      Principal tier and executes the approved change in one
--                      transaction.
--   * Full Administrator (admin_tier IS NULL) and service-role / SECURITY
--     DEFINER RPCs (principal_decide_request, admin_update_user, platform
--     onboarding RPCs) are unaffected.
--
-- Note: campus-api uses the service-role key, so its routes are outside this
-- trigger. The matching API role mapping for Principal/VP is a separate change
-- in supabase/functions/campus-api/index.ts.

BEGIN;

CREATE OR REPLACE FUNCTION private.enforce_school_tier_writes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_uid  uuid := (SELECT auth.uid());
  v_tier text;
BEGIN
  -- Service-role writes (auth.uid() IS NULL) and SECURITY DEFINER RPCs
  -- (current_user differs from session_user, e.g. principal_decide_request
  -- and admin_update_user) enforce their own authorization.
  IF v_uid IS NULL OR current_user IS DISTINCT FROM session_user THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;

  SELECT u.admin_tier INTO v_tier
  FROM public.users u
  WHERE u.auth_user_id = v_uid;

  IF v_tier IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;

  IF v_tier = 'school_owner' THEN
    RAISE EXCEPTION 'School Owner accounts are read only.' USING ERRCODE = '42501';
  END IF;

  -- Principal and Vice Principal are not user/membership administrators.
  -- Creating or editing people, tiers, roles and memberships is reserved for
  -- full school administrators (and SaaS-owner RPCs).
  IF TG_TABLE_NAME IN (
    'users', 'school_memberships', 'organization_memberships', 'platform_memberships'
  ) THEN
    RAISE EXCEPTION 'Only a full school administrator can change users or memberships.'
      USING ERRCODE = '42501';
  END IF;

  -- Decisions go through principal_decide_request(); a Vice Principal may
  -- only submit a fresh pending request for their own account and school.
  IF TG_TABLE_NAME = 'approval_requests' THEN
    IF TG_OP = 'INSERT'
       AND v_tier = 'vice_principal'
       AND NEW.school_id IS NOT NULL
       AND COALESCE(NEW.status, 'pending') = 'pending'
       AND NEW.requested_by = public.public_user_id()
       AND NEW.decided_by IS NULL
       AND NEW.decision_note IS NULL
       AND NEW.decided_at IS NULL
    THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Approval requests can only be submitted by a Vice Principal and decided through principal_decide_request().'
      USING ERRCODE = '42501';
  END IF;

  -- Vice Principals do not directly change approval-gated session/term
  -- settings (opening the exam portal, switching the active session/term,
  -- publishing results, midterm or CA scores), nor create/remove sessions or
  -- terms. Those changes require Principal approval.
  IF v_tier = 'vice_principal' AND TG_TABLE_NAME IN ('sessions', 'terms') THEN
    IF TG_OP <> 'UPDATE' THEN
      RAISE EXCEPTION 'Vice Principals cannot create or remove sessions or terms.'
        USING ERRCODE = '42501';
    END IF;
    IF TG_TABLE_NAME = 'sessions' AND (
         NEW.is_current IS DISTINCT FROM OLD.is_current
      OR NEW.upload_open IS DISTINCT FROM OLD.upload_open
    ) THEN
      RAISE EXCEPTION 'Vice Principals must submit session changes for Principal approval.'
        USING ERRCODE = '42501';
    END IF;
    IF TG_TABLE_NAME = 'terms' AND (
         NEW.is_current IS DISTINCT FROM OLD.is_current
      OR NEW.results_published IS DISTINCT FROM OLD.results_published
      OR NEW.midterm_published IS DISTINCT FROM OLD.midterm_published
      OR NEW.ca_published IS DISTINCT FROM OLD.ca_published
    ) THEN
      RAISE EXCEPTION 'Vice Principals must submit term publish or activation changes for Principal approval.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$function$;

REVOKE ALL ON FUNCTION private.enforce_school_tier_writes() FROM PUBLIC, anon, authenticated;

-- Replace the previous trigger on every public table. security_audit_log is
-- excluded because it is an append-only platform audit trail.
DO $tier_guard$
DECLARE
  table_row record;
BEGIN
  FOR table_row IN
    SELECT n.nspname AS schemaname, c.relname AS tablename
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r', 'p')
      AND NOT c.relispartition
      AND c.relname <> 'security_audit_log'
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS school_owner_read_only ON %I.%I',
      table_row.schemaname, table_row.tablename);
    EXECUTE format('DROP TRIGGER IF EXISTS tier_write_guard ON %I.%I',
      table_row.schemaname, table_row.tablename);
    EXECUTE format(
      'CREATE TRIGGER tier_write_guard BEFORE INSERT OR UPDATE OR DELETE ON %I.%I '
      || 'FOR EACH ROW EXECUTE FUNCTION private.enforce_school_tier_writes()',
      table_row.schemaname, table_row.tablename
    );
  END LOOP;
END;
$tier_guard$;

-- Now that no trigger references the old function, remove it.
DROP FUNCTION IF EXISTS private.reject_school_owner_write();

COMMENT ON FUNCTION private.enforce_school_tier_writes() IS
  'Blocks interactive writes by School Owner and restricts Principal/Vice Principal user, membership, approval-decision and (VP) session/term writes.';

COMMIT;
