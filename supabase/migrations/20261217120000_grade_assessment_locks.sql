-- Protect submitted assessment marks at the database boundary. A teacher can
-- submit each mark once; an administrator must explicitly unlock it to correct.
ALTER TABLE public.grades
  ADD COLUMN IF NOT EXISTS assessment_locks jsonb NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN IF NOT EXISTS submitted_fields text[] NOT NULL DEFAULT '{}';

-- Existing non-zero marks are treated as already submitted. Zero marks in old
-- rows cannot be distinguished from the old default, so they remain editable.
UPDATE public.grades
   SET assessment_locks = jsonb_strip_nulls(jsonb_build_object(
     'midterm', CASE WHEN coalesce(midterm_score, 0) <> 0 THEN true END,
     'test',    CASE WHEN coalesce(ca_score, 0) <> 0 THEN true END,
     'exam',    CASE WHEN coalesce(exam_score, 0) <> 0 THEN true END
   ));

CREATE OR REPLACE FUNCTION private.guard_grade_assessment_write()
RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE
  v_field text;
  v_is_admin boolean := public.is_admin_user();
  v_admin_unlock boolean := coalesce(current_setting('hma.admin_grade_unlock', true), '') = '1' AND public.is_admin_user();
  v_open boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.assessment_locks := '{}'::jsonb;
  END IF;
  IF TG_OP = 'UPDATE' AND v_admin_unlock THEN
    IF cardinality(coalesce(NEW.submitted_fields, '{}')) <> 0 THEN
      RAISE EXCEPTION 'An unlock operation cannot change a score.' USING ERRCODE = '22023';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    -- Lock metadata is server managed; a direct table update cannot clear it.
    NEW.assessment_locks := OLD.assessment_locks;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF cardinality(NEW.submitted_fields) = 0 THEN
      RAISE EXCEPTION 'Submit a specific assessment mark.' USING ERRCODE = '22023';
    END IF;
  END IF;

  FOREACH v_field IN ARRAY coalesce(NEW.submitted_fields, '{}') LOOP
    IF v_field NOT IN ('midterm', 'test', 'exam') THEN
      RAISE EXCEPTION 'Unknown assessment field.' USING ERRCODE = '22023';
    END IF;

    IF TG_OP = 'INSERT' THEN
      IF (v_field <> 'midterm' AND (coalesce(NEW.midterm_score, 0) <> 0 OR NEW.midterm_parts IS NOT NULL)) OR
         (v_field <> 'test' AND coalesce(NEW.ca_score, 0) <> 0) OR
         (v_field <> 'exam' AND coalesce(NEW.exam_score, 0) <> 0) THEN
        RAISE EXCEPTION 'Insert one assessment at a time.' USING ERRCODE = '42501';
      END IF;
    ELSE
      IF coalesce(OLD.assessment_locks ->> v_field, 'false') = 'true' THEN
        RAISE EXCEPTION 'This assessment is locked. Ask an administrator to unlock it.' USING ERRCODE = '42501';
      END IF;
    END IF;

    IF NOT v_is_admin THEN
      SELECT coalesce((s.upload_open ->> v_field)::boolean, false)
        INTO v_open
        FROM public.terms t
        JOIN public.sessions s ON s.id = t.session_id
       WHERE t.id = NEW.term_id;
      IF NOT coalesce(v_open, false) THEN
        RAISE EXCEPTION 'Score entry for this assessment is closed.' USING ERRCODE = '42501';
      END IF;
    END IF;

    NEW.assessment_locks := coalesce(NEW.assessment_locks, '{}'::jsonb) || jsonb_build_object(v_field, true);
  END LOOP;

  -- Require every actual score change to be declared. This closes the route
  -- where a caller could update a score while submitting an empty marker list.
  IF TG_OP = 'UPDATE' THEN
    IF NEW.midterm_score IS DISTINCT FROM OLD.midterm_score AND NOT ('midterm' = ANY(coalesce(NEW.submitted_fields, '{}'))) OR
       NEW.midterm_parts IS DISTINCT FROM OLD.midterm_parts AND NOT ('midterm' = ANY(coalesce(NEW.submitted_fields, '{}'))) OR
       NEW.ca_score IS DISTINCT FROM OLD.ca_score AND NOT ('test' = ANY(coalesce(NEW.submitted_fields, '{}'))) OR
       NEW.exam_score IS DISTINCT FROM OLD.exam_score AND NOT ('exam' = ANY(coalesce(NEW.submitted_fields, '{}'))) THEN
      RAISE EXCEPTION 'Assessment changes must be submitted as a single assessment.' USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.guard_grade_assessment_write() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS guard_grade_assessment_write ON public.grades;
CREATE TRIGGER guard_grade_assessment_write
BEFORE INSERT OR UPDATE ON public.grades
FOR EACH ROW EXECUTE FUNCTION private.guard_grade_assessment_write();

CREATE OR REPLACE FUNCTION public.admin_unlock_grade_assessment(
  p_student_id bigint, p_subject_id bigint, p_term_id bigint, p_field text
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
BEGIN
  IF NOT public.is_admin_user() THEN
    RAISE EXCEPTION 'Only an administrator can unlock an assessment.' USING ERRCODE = '42501';
  END IF;
  IF p_field NOT IN ('midterm', 'test', 'exam') THEN
    RAISE EXCEPTION 'Unknown assessment field.' USING ERRCODE = '22023';
  END IF;
  PERFORM set_config('hma.admin_grade_unlock', '1', true);
  UPDATE public.grades
     SET assessment_locks = coalesce(assessment_locks, '{}'::jsonb) - p_field,
         submitted_fields = '{}'
   WHERE student_id = p_student_id AND subject_id = p_subject_id AND term_id = p_term_id;
  RETURN FOUND;
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_unlock_grade_assessment(bigint, bigint, bigint, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_unlock_grade_assessment(bigint, bigint, bigint, text) TO authenticated;
