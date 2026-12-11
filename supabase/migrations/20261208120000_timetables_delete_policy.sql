-- Timetable DELETE policy — deploy-ordering sensitive.
--
-- Before this policy existed, regenerating a timetable could not clear the
-- previous rows: PostgREST returned success after deleting zero rows, then the
-- new insert hit the timetable's uniqueness constraint. The application now
-- expands every generated period across Monday–Friday before saving.
--
-- DO NOT APPLY THIS MIGRATION AHEAD OF THE MATCHING FRONTEND BUNDLE.
-- Older bundles expanded only one day's time slots, so an allowed DELETE
-- followed by a one-day insert would wipe the rest of the week. Apply this
-- after the all-days bundle (the `saveTimetable` change in `data.js`) is live.
--
-- The restrictive `hma_active_school_scope` policy still ANDs
-- private.has_school_access(school_id) into every DELETE.

BEGIN;

DROP POLICY IF EXISTS timetables_delete ON public.timetables;
CREATE POLICY timetables_delete ON public.timetables
  FOR DELETE TO authenticated
  USING (
    public.is_admin_user()
    OR (
      class_id = ANY (public.teacher_class_ids())
      AND private.has_school_access(school_id)
    )
  );

COMMIT;
