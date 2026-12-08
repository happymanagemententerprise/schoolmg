-- Silent no-op deletes found during the two-session live verification run.
--
-- Several tables had SELECT/INSERT/UPDATE policies but no DELETE policy. With
-- RLS enabled PostgREST filters a DELETE down to zero rows and still returns
-- success, so application code that replaces a set ("delete then insert") kept
-- the old rows. The following writes were affected:
--
--   * teacher_classes / teacher_subjects — assigning a class or subject teacher
--     never persisted. The following insert hit the unique constraints:
--       teacher_classes(class_id)                          -> 23505
--       teacher_subjects(teacher_id,subject_id,class_id)   -> 23505
--     The UI updated its cache optimistically, so the change looked saved until
--     the next refresh.
--   * attendance_daily — re-saving a week could not replace the first snapshot.
--     The duplicate insert failed (23505), so attendance corrections were
--     rejected after the initial save.
--   * parent_students — clearing a parent's children could not remove a link.
--     Editing a parent could only add children, and a removed child kept portal
--     access.
--   * timetables — a regenerate could not clear the previous term's rows.
--
-- Every policy is admin/teacher scoped like its matching INSERT policy, and the
-- existing hma_active_school_scope RESTRICTIVE policy still ANDs
-- private.has_school_access(school_id) into the command.
--
-- NOTE: the timetables DELETE policy is safe only with the matching data.js fix
-- that expands Timetable.slotTimes() across all five school days before calling
-- _ensureTimeSlots(). Older bundles generated slots for one day, so deleting the
-- previous rows before writing no rows would wipe the timetable. Do not apply
-- this policy ahead of that frontend fix in production.

BEGIN;

DROP POLICY IF EXISTS teacher_classes_delete ON public.teacher_classes;
CREATE POLICY teacher_classes_delete ON public.teacher_classes
  FOR DELETE TO authenticated
  USING (public.is_admin_user() AND private.has_school_access(school_id));

DROP POLICY IF EXISTS teacher_subjects_delete ON public.teacher_subjects;
CREATE POLICY teacher_subjects_delete ON public.teacher_subjects
  FOR DELETE TO authenticated
  USING (public.is_admin_user() AND private.has_school_access(school_id));

DROP POLICY IF EXISTS attendance_daily_delete ON public.attendance_daily;
CREATE POLICY attendance_daily_delete ON public.attendance_daily
  FOR DELETE TO authenticated
  USING (
    public.is_admin_user()
    OR EXISTS (
      SELECT 1 FROM public.students s
      WHERE s.id = attendance_daily.student_id
        AND s.class_id = ANY (public.teacher_class_ids())
    )
  );

DROP POLICY IF EXISTS parent_students_delete ON public.parent_students;
CREATE POLICY parent_students_delete ON public.parent_students
  FOR DELETE TO authenticated
  USING (public.is_admin_user() AND private.has_school_access(school_id));

-- Ship with the data.js all-days time-slot fix (see note above).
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
