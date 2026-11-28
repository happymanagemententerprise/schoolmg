BEGIN;

-- Exempted attendance -------------------------------------------------------
--
-- Parents can register a future absence as Exempted. Those dates are written
-- to the daily register with status 'exempted', the 12:00 no-check-in sweep
-- skips them, and a parent who missed the alert can confirm it afterwards.
-- This migration is additive and safe to re-run; no existing attendance row
-- is rewritten.

-- 1. Allow the explicit Exempted status on every attendance register. --------
ALTER TABLE public.attendance DROP CONSTRAINT IF EXISTS attendance_status_check;
ALTER TABLE public.attendance_daily DROP CONSTRAINT IF EXISTS attendance_daily_status_check;
ALTER TABLE public.class_period_attendance DROP CONSTRAINT IF EXISTS class_period_attendance_status_check;

DO $exempt$
DECLARE
  r record;
BEGIN
  -- Older databases created unnamed checks; remove only status checks.
  FOR r IN
    SELECT c.oid::regclass AS tbl, con.conname
    FROM pg_constraint AS con
    JOIN pg_class AS c ON c.oid = con.conrelid
    JOIN pg_namespace AS n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relname IN ('attendance', 'attendance_daily', 'class_period_attendance')
      AND con.contype = 'c'
      AND pg_get_constraintdef(con.oid) ILIKE '%status%'
  LOOP
    EXECUTE format('ALTER TABLE %s DROP CONSTRAINT %I', r.tbl, r.conname);
  END LOOP;
END;
$exempt$;

ALTER TABLE public.attendance
  ADD CONSTRAINT attendance_status_check
  CHECK (status IN ('present', 'absent', 'late', 'exempted'));
ALTER TABLE public.attendance_daily
  ADD CONSTRAINT attendance_daily_status_check
  CHECK (status IN ('present', 'late', 'absent', 'unmarked', 'exempted'));
ALTER TABLE public.class_period_attendance
  ADD CONSTRAINT class_period_attendance_status_check
  CHECK (status IN ('present', 'absent', 'late', 'excused', 'exempted'));

-- 2. Parent exemption notices -----------------------------------------------
CREATE TABLE IF NOT EXISTS public.parent_exemptions (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  school_id  uuid   NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  student_id bigint NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  parent_id  bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  start_date date   NOT NULL,
  end_date   date   NOT NULL,
  reason     text,
  status     text   NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT parent_exemptions_date_order CHECK (end_date >= start_date),
  CONSTRAINT parent_exemptions_reason_length CHECK (char_length(coalesce(reason, '')) <= 280)
);
CREATE INDEX IF NOT EXISTS parent_exemptions_active_dates_idx
  ON public.parent_exemptions (school_id, start_date, end_date) WHERE status = 'active';
CREATE INDEX IF NOT EXISTS parent_exemptions_parent_idx
  ON public.parent_exemptions (school_id, parent_id, created_at DESC);

-- Track which notice produced an Exempted mark so cancellation cannot remove
-- another overlapping notice's marks or a teacher's existing attendance mark.
ALTER TABLE public.attendance
  ADD COLUMN IF NOT EXISTS exemption_id bigint REFERENCES public.parent_exemptions(id) ON DELETE SET NULL;
ALTER TABLE public.attendance_daily
  ADD COLUMN IF NOT EXISTS exemption_id bigint REFERENCES public.parent_exemptions(id) ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS attendance_exemption_id_idx ON public.attendance (exemption_id);
CREATE INDEX IF NOT EXISTS attendance_daily_exemption_id_idx ON public.attendance_daily (exemption_id);

-- 3. Confirmation of an alert that was already sent at noon -----------------
CREATE TABLE IF NOT EXISTS public.parent_absence_acknowledgements (
  id           bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  school_id    uuid   NOT NULL REFERENCES public.schools(id) ON DELETE CASCADE,
  dispatch_key text   NOT NULL UNIQUE,
  student_id   bigint NOT NULL REFERENCES public.students(id) ON DELETE CASCADE,
  parent_id    bigint NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  absence_date date   NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS parent_absence_acknowledgements_student_idx
  ON public.parent_absence_acknowledgements (school_id, student_id, absence_date);

ALTER TABLE public.parent_exemptions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.parent_absence_acknowledgements ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.parent_exemptions, public.parent_absence_acknowledgements FROM anon, authenticated;

-- Only the private campus API may write these rows; it re-checks the parent
-- link and school scope before every call.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE
  public.parent_exemptions,
  public.parent_absence_acknowledgements,
  public.attendance,
  public.attendance_daily
TO service_role;
-- Needed only so the API can stamp the authoritative exemption ID onto the
-- attendance rows it owns. No other table or role receives this privilege.
GRANT REFERENCES ON TABLE public.parent_exemptions TO service_role;

COMMENT ON TABLE public.parent_exemptions IS
  'Parent-declared Exempted date ranges. Suppresses the noon no-check-in SMS.';
COMMENT ON TABLE public.parent_absence_acknowledgements IS
  'Parent confirmation of a noon absence alert; one follow-up notice per dispatch.';

NOTIFY pgrst, 'reload schema';

COMMIT;
