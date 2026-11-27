-- Gate-first attendance
--
-- A present/late daily, class-period or subject attendance mark is only valid
-- after the student has an arrival event at the school gate on that school
-- date. Absences, unmarked rows and excused periods remain recordable: the
-- absence of a gate arrival is how those states are normally detected.
--
-- Existing rows are never rewritten. Browser writes are enforced by triggers;
-- service-role writes from the campus API are checked in the API layer, and
-- service-role maintenance/imports remain possible for data repair.

BEGIN;

-- Shared helper: an arrival on the same school date counts as a gate sign-in.
-- The app computes school dates in Africa/Lagos (SCHOOL_TIMEZONE's default),
-- so the database uses the same zone instead of the server's local timezone.
CREATE OR REPLACE FUNCTION private.student_checked_in_at_gate(
  p_student_id bigint,
  p_school_id uuid,
  p_date date
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1
    FROM public.gate_events g
    WHERE g.student_id = p_student_id
      AND g.school_id = p_school_id
      AND g.event_type = 'arrival'
      AND (g.event_at AT TIME ZONE 'Africa/Lagos')::date = p_date
  );
$function$;
REVOKE ALL ON FUNCTION private.student_checked_in_at_gate(bigint, uuid, date)
  FROM PUBLIC, anon, authenticated;

-- Trigger body shared by every attendance table. Only positive marks require
-- a gate arrival; service-role writes (auth.uid() NULL) are reserved for
-- maintenance/imports and are checked in the authenticated API layer.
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

DROP TRIGGER IF EXISTS hma_gate_first_attendance ON public.attendance;
CREATE TRIGGER hma_gate_first_attendance
  BEFORE INSERT OR UPDATE ON public.attendance
  FOR EACH ROW EXECUTE FUNCTION private.require_gate_checkin_for_attendance();

DROP TRIGGER IF EXISTS hma_gate_first_attendance ON public.attendance_daily;
CREATE TRIGGER hma_gate_first_attendance
  BEFORE INSERT OR UPDATE ON public.attendance_daily
  FOR EACH ROW EXECUTE FUNCTION private.require_gate_checkin_for_attendance();

DROP TRIGGER IF EXISTS hma_gate_first_attendance ON public.class_period_attendance;
CREATE TRIGGER hma_gate_first_attendance
  BEFORE INSERT OR UPDATE ON public.class_period_attendance
  FOR EACH ROW EXECUTE FUNCTION private.require_gate_checkin_for_attendance();

-- Read-only helper for attendance screens and the service-role campus API.
-- Staff of the school see only student IDs; gate-event details stay private.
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

COMMENT ON FUNCTION private.student_checked_in_at_gate(bigint, uuid, date) IS
  'True when the student has an arrival gate event on the given Africa/Lagos school date.';
COMMENT ON FUNCTION private.require_gate_checkin_for_attendance() IS
  'Blocks browser present/late attendance writes unless the student has a same-day gate arrival.';
COMMENT ON FUNCTION public.gate_checkins_for_school_date(uuid, date) IS
  'Student IDs with a gate arrival on a school date; available to active school staff and the campus API.';

COMMIT;
