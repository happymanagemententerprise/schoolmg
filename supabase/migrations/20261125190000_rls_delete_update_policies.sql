-- RLS gaps found during the group-2/group-8 backend audit:
--   * LMS tables have SELECT/INSERT/UPDATE policies but no DELETE policies, so
--     teacher/admin deletes silently no-op.
--   * push_subscriptions has no self-delete policy for a browser client.
--   * school_notifications can be read and inserted but read_at cannot be set.
-- Every new policy is school-scoped via private.has_school_access(school_id).

-- ── LMS deletes ───────────────────────────────────────────────────────────
-- Admins may delete any record in their school; teachers may delete records
-- for classes they teach in that same school.

DROP POLICY IF EXISTS lms_lessons_delete ON public.lms_lessons;
CREATE POLICY lms_lessons_delete ON public.lms_lessons FOR DELETE TO authenticated
  USING (
    private.has_school_access(school_id)
    AND (
      public.is_admin_user()
      OR (
        class_id = ANY (public.teacher_class_ids())
        AND EXISTS (
          SELECT 1 FROM public.classes c
          WHERE c.id = lms_lessons.class_id AND c.school_id = lms_lessons.school_id
        )
      )
    )
  );

DROP POLICY IF EXISTS lms_quizzes_delete ON public.lms_quizzes;
CREATE POLICY lms_quizzes_delete ON public.lms_quizzes FOR DELETE TO authenticated
  USING (
    private.has_school_access(school_id)
    AND (
      public.is_admin_user()
      OR (
        class_id = ANY (public.teacher_class_ids())
        AND EXISTS (
          SELECT 1 FROM public.classes c
          WHERE c.id = lms_quizzes.class_id AND c.school_id = lms_quizzes.school_id
        )
      )
    )
  );

DROP POLICY IF EXISTS lms_discussions_delete ON public.lms_discussions;
CREATE POLICY lms_discussions_delete ON public.lms_discussions FOR DELETE TO authenticated
  USING (
    private.has_school_access(school_id)
    AND (
      public.is_admin_user()
      OR (
        class_id = ANY (public.teacher_class_ids())
        AND EXISTS (
          SELECT 1 FROM public.classes c
          WHERE c.id = lms_discussions.class_id AND c.school_id = lms_discussions.school_id
        )
      )
    )
  );

-- Questions inherit their class/quiz authority; a quiz is deleted together
-- with its questions and attempts through the existing ON DELETE CASCADE keys.
DROP POLICY IF EXISTS lms_questions_delete ON public.lms_questions;
CREATE POLICY lms_questions_delete ON public.lms_questions FOR DELETE TO authenticated
  USING (
    private.has_school_access(school_id)
    AND EXISTS (
      SELECT 1 FROM public.lms_quizzes q
      WHERE q.id = lms_questions.quiz_id
        AND q.school_id = lms_questions.school_id
        AND (
          public.is_admin_user()
          OR (
            q.class_id = ANY (public.teacher_class_ids())
            AND EXISTS (
              SELECT 1 FROM public.classes c
              WHERE c.id = q.class_id AND c.school_id = q.school_id
            )
          )
        )
    )
  );

REVOKE DELETE ON public.lms_lessons, public.lms_quizzes,
  public.lms_discussions, public.lms_questions FROM PUBLIC, anon;
GRANT DELETE ON public.lms_lessons, public.lms_quizzes,
  public.lms_discussions, public.lms_questions TO authenticated;

-- ── Web Push subscription self-delete ────────────────────────────────────
-- The private API writes these rows with the service role, but a browser
-- client that unsubscribes needs an RLS path of its own.
DROP POLICY IF EXISTS push_subscriptions_delete_own ON public.push_subscriptions;
CREATE POLICY push_subscriptions_delete_own ON public.push_subscriptions FOR DELETE TO authenticated
  USING (user_id = public.public_user_id() AND private.has_school_access(school_id));

REVOKE DELETE ON public.push_subscriptions FROM PUBLIC, anon;
GRANT DELETE ON public.push_subscriptions TO authenticated;

-- ── In-app notification read state ───────────────────────────────────────
-- A recipient may mark only their own rows read; a school admin may update
-- any row in their school. Only read_at is writable.
DROP POLICY IF EXISTS notifications_update_read ON public.school_notifications;
CREATE POLICY notifications_update_read ON public.school_notifications FOR UPDATE TO authenticated
  USING (
    private.has_school_access(school_id)
    AND (user_id = public.public_user_id() OR public.is_admin_user())
  )
  WITH CHECK (
    private.has_school_access(school_id)
    AND (user_id = public.public_user_id() OR public.is_admin_user())
  );

REVOKE UPDATE ON public.school_notifications FROM PUBLIC, anon, authenticated;
GRANT UPDATE (read_at) ON public.school_notifications TO authenticated;

NOTIFY pgrst, 'reload schema';
