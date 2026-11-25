-- The browser calls submit_lms_quiz(p_quiz_id, p_answers). That signature could
-- grade a quiz from another school because it never checked the tenant. Keep
-- the old signature as a compatibility wrapper and add a school-scoped form.
-- Both derive identity from Auth; neither accepts a client-supplied student.

-- School-scoped implementation. p_school_id is validated against the caller's
-- active school membership (or organisation access) before anything is read.
CREATE OR REPLACE FUNCTION public.submit_lms_quiz(
  p_school_id uuid,
  p_quiz_id bigint,
  p_answers jsonb
)
RETURNS TABLE(score integer, total integer, submitted_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_student_id bigint := public.current_student_id();
  v_score integer := 0;
  v_total integer := 0;
  v_q record;
  v_answer text;
  v_expected text;
  v_letter text;
  v_submitted timestamptz := now();
BEGIN
  IF auth.uid() IS NULL OR v_student_id IS NULL THEN
    RAISE EXCEPTION 'student authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_school_id IS NULL OR NOT private.has_school_access(p_school_id) THEN
    RAISE EXCEPTION 'school access required' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.students s
    WHERE s.id = v_student_id AND s.school_id = p_school_id
  ) THEN
    RAISE EXCEPTION 'student is not enrolled in this school' USING ERRCODE = '42501';
  END IF;
  IF p_answers IS NULL OR jsonb_typeof(p_answers) <> 'object' THEN RAISE EXCEPTION 'invalid answers'; END IF;
  IF (SELECT count(*) FROM jsonb_object_keys(p_answers)) > 200 OR EXISTS (
    SELECT 1 FROM jsonb_each_text(p_answers) a WHERE length(a.value) > 500
  ) THEN RAISE EXCEPTION 'answers exceed allowed size'; END IF;
  IF NOT EXISTS (
    SELECT 1
    FROM public.lms_quizzes z
    JOIN public.students s ON s.class_id = z.class_id AND s.school_id = z.school_id
    WHERE z.id = p_quiz_id
      AND z.school_id = p_school_id
      AND z.is_published
      AND s.id = v_student_id
  ) THEN
    RAISE EXCEPTION 'quiz is unavailable' USING ERRCODE = '42501';
  END IF;
  IF EXISTS (
    SELECT 1 FROM jsonb_object_keys(p_answers) a(key)
    WHERE NOT EXISTS (
      SELECT 1 FROM public.lms_questions q
      WHERE q.quiz_id = p_quiz_id
        AND q.school_id = p_school_id
        AND q.id::text = a.key
    )
  ) THEN RAISE EXCEPTION 'answer contains an unknown question'; END IF;
  IF EXISTS (
    SELECT 1 FROM public.lms_attempts a
    WHERE a.quiz_id = p_quiz_id
      AND a.school_id = p_school_id
      AND a.student_id = v_student_id
  ) THEN RAISE EXCEPTION 'quiz already submitted'; END IF;
  FOR v_q IN
    SELECT q.id, q.correct_answer, q.option_a, q.option_b, q.option_c, q.option_d, q.points
    FROM public.lms_questions q
    WHERE q.quiz_id = p_quiz_id AND q.school_id = p_school_id
  LOOP
    v_total := v_total + v_q.points;
    v_answer := lower(btrim(coalesce(p_answers->>v_q.id::text, '')));
    v_expected := lower(btrim(coalesce(v_q.correct_answer, '')));
    v_letter := upper(v_expected);
    IF v_letter = 'A' THEN v_expected := lower(btrim(coalesce(v_q.option_a, '')));
    ELSIF v_letter = 'B' THEN v_expected := lower(btrim(coalesce(v_q.option_b, '')));
    ELSIF v_letter = 'C' THEN v_expected := lower(btrim(coalesce(v_q.option_c, '')));
    ELSIF v_letter = 'D' THEN v_expected := lower(btrim(coalesce(v_q.option_d, '')));
    END IF;
    IF v_answer = v_expected OR v_answer = lower(btrim(coalesce(v_q.correct_answer, ''))) THEN
      v_score := v_score + v_q.points;
    END IF;
  END LOOP;
  IF v_total = 0 THEN RAISE EXCEPTION 'quiz has no questions'; END IF;

  INSERT INTO public.lms_attempts(school_id, quiz_id, student_id, score, total, answers, submitted_at)
  VALUES (p_school_id, p_quiz_id, v_student_id, v_score, v_total, p_answers, v_submitted);
  RETURN QUERY SELECT v_score, v_total, v_submitted;
END;
$function$;

-- Compatibility overload for the existing frontend call. Derive the school
-- from the quiz itself only when the caller has active access to that school;
-- the scoped implementation then revalidates the student and quiz tenancy.
CREATE OR REPLACE FUNCTION public.submit_lms_quiz(p_quiz_id bigint, p_answers jsonb)
RETURNS TABLE(score integer, total integer, submitted_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_school_id uuid;
BEGIN
  SELECT z.school_id INTO v_school_id
  FROM public.lms_quizzes z
  WHERE z.id = p_quiz_id AND private.has_school_access(z.school_id)
  LIMIT 1;
  IF v_school_id IS NULL THEN
    RAISE EXCEPTION 'quiz is unavailable' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT r.score, r.total, r.submitted_at
    FROM public.submit_lms_quiz(v_school_id, p_quiz_id, p_answers) AS r;
END;
$function$;

REVOKE ALL ON FUNCTION public.submit_lms_quiz(bigint,jsonb) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.submit_lms_quiz(uuid,bigint,jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_lms_quiz(bigint,jsonb) TO authenticated;
GRANT EXECUTE ON FUNCTION public.submit_lms_quiz(uuid,bigint,jsonb) TO authenticated;

NOTIFY pgrst, 'reload schema';
