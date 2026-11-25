-- Allow admins and the student's current teachers to replace a student's
-- subject selections. Without a DELETE policy, RLS silently no-ops the
-- delete, so the next insert collides with the existing row (HTTP 409).

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_policies
     WHERE schemaname = 'public'
       AND tablename  = 'subject_selections'
       AND policyname = 'subject_selections_delete'
  ) THEN
    CREATE POLICY subject_selections_delete
      ON public.subject_selections
      FOR DELETE
      TO authenticated
      USING (
        has_school_access(school_id)
        AND (
          is_admin_user()
          OR EXISTS (
            SELECT 1
              FROM public.students s
             WHERE s.id = subject_selections.student_id
               AND s.class_id = ANY (teacher_class_ids())
          )
        )
      );
  END IF;
END $$;
