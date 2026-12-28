-- ============================================================
--  CSV import upsert support + audited import batches
--
--  Existing students, parents, teachers, classes and subjects can
--  be updated by CSV (matched by admission number / email / class
--  name / subject code or name). Updates run through one tenant-
--  scoped SECURITY DEFINER RPC because browser UPDATE policies do
--  not cover every field; owner tiers stay read-only. Each import
--  run writes one csv_import_batch event with created/updated/failed
--  counts to public.security_audit_log.
-- ============================================================
BEGIN;

CREATE OR REPLACE FUNCTION public.admin_csv_update_row(
  p_school_id uuid,
  p_kind      text,
  p_match_id  bigint,
  p_payload   jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller   bigint := public.public_user_id();
  v_tier     text;
  v_manage   boolean;
  v_name     text;
  v_class_id bigint;
  v_gender   text;
  v_admission text;
  v_phone    text;
  v_level    text;
  v_stream   text;
  v_year     integer;
  v_code     text;
  v_group    text;
  v_core     boolean;
  v_role     text;
  v_staff    text;
  v_child_ids bigint[];
BEGIN
  IF v_caller IS NULL OR NOT private.has_school_access(p_school_id) THEN
    RAISE EXCEPTION 'You do not have access to this school.' USING ERRCODE = '42501';
  END IF;
  SELECT u.admin_tier INTO v_tier FROM public.users u WHERE u.id = v_caller;
  IF v_tier IN ('school_owner','school_group_owner') THEN
    RAISE EXCEPTION 'School Owner and School Group Owner accounts are read only.' USING ERRCODE = '42501';
  END IF;
  v_manage := public.is_admin_user()
    OR private.current_user_can_manage_school_feature(p_school_id, 'people');
  IF NOT v_manage THEN
    RAISE EXCEPTION 'Administrator or people-management access is required.' USING ERRCODE = '42501';
  END IF;
  IF p_kind NOT IN ('students','parents','teachers','classes','subjects') THEN
    RAISE EXCEPTION 'Unsupported import record type.' USING ERRCODE = '22023';
  END IF;
  IF p_match_id IS NULL THEN
    RAISE EXCEPTION 'Existing record to update must be identified.' USING ERRCODE = '22023';
  END IF;

  v_name := NULLIF(btrim(COALESCE(p_payload->>'name', '')), '');
  v_phone := NULLIF(btrim(COALESCE(p_payload->>'phone', '')), '');

  IF p_kind = 'students' THEN
    IF NOT EXISTS (
      SELECT 1 FROM public.students st
      JOIN public.users u ON u.id = st.user_id
      WHERE st.id = p_match_id AND u.school_id = p_school_id
    ) THEN
      RAISE EXCEPTION 'Student not found in this school.' USING ERRCODE = '22023';
    END IF;
    v_admission := NULLIF(btrim(COALESCE(p_payload->>'admissionno', '')), '');
    v_gender := upper(NULLIF(btrim(COALESCE(p_payload->>'gender', '')), ''));
    IF v_gender IS NOT NULL AND v_gender NOT IN ('M','F') THEN
      RAISE EXCEPTION 'Gender must be M or F.' USING ERRCODE = '22023';
    END IF;
    IF NULLIF(btrim(COALESCE(p_payload->>'class', '')), '') IS NOT NULL THEN
      SELECT c.id INTO v_class_id FROM public.classes c
        WHERE c.school_id = p_school_id
          AND lower(c.class_name) = lower(btrim(p_payload->>'class'));
      IF v_class_id IS NULL THEN
        RAISE EXCEPTION 'Import class does not exist in this school.' USING ERRCODE = '22023';
      END IF;
    END IF;
    IF v_name IS NOT NULL THEN
      UPDATE public.users u SET name = v_name
        FROM public.students st
        WHERE st.id = p_match_id AND u.id = st.user_id AND u.school_id = p_school_id;
    END IF;
    IF p_payload ? 'phone' THEN
      UPDATE public.users u SET phone = v_phone
        FROM public.students st
        WHERE st.id = p_match_id AND u.id = st.user_id AND u.school_id = p_school_id;
    END IF;
    UPDATE public.students st SET
      admission_no = COALESCE(v_admission, st.admission_no),
      gender = COALESCE(v_gender, st.gender),
      class_id = COALESCE(v_class_id, st.class_id)
    WHERE st.id = p_match_id;
    RETURN jsonb_build_object('action', 'updated', 'kind', p_kind, 'id', p_match_id, 'name', v_name);

  ELSIF p_kind IN ('parents', 'teachers') THEN
    v_role := CASE WHEN p_kind = 'parents' THEN 'parent' ELSE 'teacher' END;
    IF NOT EXISTS (
      SELECT 1 FROM public.users u
      WHERE u.id = p_match_id AND u.school_id = p_school_id AND u.role = v_role
    ) THEN
      RAISE EXCEPTION 'Account not found in this school.' USING ERRCODE = '22023';
    END IF;
    IF p_kind = 'teachers' THEN
      v_staff := NULLIF(btrim(COALESCE(p_payload->>'staffrole', '')), '');
      IF v_staff IS NOT NULL AND v_staff NOT IN ('Class Teacher','Subject Teacher','HOD') THEN
        RAISE EXCEPTION 'Staff role must be Subject Teacher, Class Teacher, or HOD.' USING ERRCODE = '22023';
      END IF;
    END IF;
    UPDATE public.users u SET
      name = COALESCE(v_name, u.name),
      phone = CASE WHEN p_payload ? 'phone' THEN v_phone ELSE u.phone END,
      staff_role = CASE WHEN p_kind = 'teachers' AND v_staff IS NOT NULL THEN v_staff ELSE u.staff_role END
    WHERE u.id = p_match_id AND u.school_id = p_school_id;

    IF p_kind = 'parents' AND p_payload ? 'childIds' THEN
      SELECT COALESCE(array_agg(DISTINCT st.id), '{}'::bigint[]) INTO v_child_ids
        FROM jsonb_array_elements_text(COALESCE(p_payload->'childIds', '[]'::jsonb)) AS elem(val)
        JOIN public.students st ON st.id = elem.val::bigint AND st.school_id = p_school_id;
      DELETE FROM public.parent_students ps
        WHERE ps.parent_id = p_match_id AND ps.school_id = p_school_id;
      IF cardinality(v_child_ids) > 0 THEN
        INSERT INTO public.parent_students (parent_id, student_id, school_id)
        SELECT p_match_id, cid, p_school_id FROM unnest(v_child_ids) AS cid;
      END IF;
    END IF;
    RETURN jsonb_build_object('action', 'updated', 'kind', p_kind, 'id', p_match_id, 'name', v_name);

  ELSIF p_kind = 'classes' THEN
    IF NOT EXISTS (SELECT 1 FROM public.classes c WHERE c.id = p_match_id AND c.school_id = p_school_id) THEN
      RAISE EXCEPTION 'Class not found in this school.' USING ERRCODE = '22023';
    END IF;
    v_level := upper(NULLIF(btrim(COALESCE(p_payload->>'level', '')), ''));
    IF v_level IS NOT NULL AND v_level NOT IN ('JSS','SS') THEN
      RAISE EXCEPTION 'Level must be JSS or SS.' USING ERRCODE = '22023';
    END IF;
    v_stream := NULLIF(btrim(COALESCE(p_payload->>'stream', '')), '');
    IF v_stream IS NOT NULL AND v_stream NOT IN ('Science','Commercial','Arts') THEN
      RAISE EXCEPTION 'Stream must be Science, Commercial, or Arts.' USING ERRCODE = '22023';
    END IF;
    v_year := NULLIF(btrim(COALESCE(p_payload->>'year', '')), '')::integer;
    IF v_year IS NOT NULL AND (v_year < 7 OR v_year > 12) THEN
      RAISE EXCEPTION 'Year must be between 7 and 12.' USING ERRCODE = '22023';
    END IF;
    UPDATE public.classes c SET
      level = COALESCE(v_level, c.level),
      stream = COALESCE(v_stream, c.stream),
      year = COALESCE(v_year, c.year)
    WHERE c.id = p_match_id AND c.school_id = p_school_id;
    RETURN jsonb_build_object('action', 'updated', 'kind', p_kind, 'id', p_match_id, 'name', v_name);

  ELSE -- subjects
    IF NOT EXISTS (SELECT 1 FROM public.subjects s WHERE s.id = p_match_id AND s.school_id = p_school_id) THEN
      RAISE EXCEPTION 'Subject not found in this school.' USING ERRCODE = '22023';
    END IF;
    v_code := upper(NULLIF(btrim(COALESCE(p_payload->>'code', '')), ''));
    v_level := upper(NULLIF(btrim(COALESCE(p_payload->>'level', '')), ''));
    IF v_level IS NOT NULL AND v_level NOT IN ('JSS','SS','BOTH') THEN
      RAISE EXCEPTION 'Level must be JSS, SS, or BOTH.' USING ERRCODE = '22023';
    END IF;
    v_group := NULLIF(btrim(COALESCE(p_payload->>'group', '')), '');
    IF v_group IS NOT NULL AND v_group NOT IN ('General','Science','Commercial','Arts') THEN
      RAISE EXCEPTION 'Group must be General, Science, Commercial, or Arts.' USING ERRCODE = '22023';
    END IF;
    v_core := CASE WHEN NULLIF(btrim(COALESCE(p_payload->>'type', '')), '') IS NOT NULL
      THEN lower(btrim(p_payload->>'type')) = 'core' ELSE NULL END;
    UPDATE public.subjects s SET
      name = COALESCE(v_name, s.name),
      code = COALESCE(v_code, s.code),
      level = COALESCE(v_level, s.level),
      group_name = COALESCE(v_group, s.group_name),
      is_core = COALESCE(v_core, s.is_core)
    WHERE s.id = p_match_id AND s.school_id = p_school_id;
    RETURN jsonb_build_object('action', 'updated', 'kind', p_kind, 'id', p_match_id, 'name', COALESCE(v_name, v_code));
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_csv_import_batch(
  p_school_id uuid,
  p_kind      text,
  p_created   integer,
  p_updated   integer,
  p_failed    integer,
  p_filename  text DEFAULT NULL
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller bigint := public.public_user_id();
  v_tier   text;
  v_manage boolean;
BEGIN
  IF v_caller IS NULL OR NOT private.has_school_access(p_school_id) THEN
    RAISE EXCEPTION 'You do not have access to this school.' USING ERRCODE = '42501';
  END IF;
  SELECT u.admin_tier INTO v_tier FROM public.users u WHERE u.id = v_caller;
  IF v_tier IN ('school_owner','school_group_owner') THEN
    RAISE EXCEPTION 'School Owner and School Group Owner accounts are read only.' USING ERRCODE = '42501';
  END IF;
  v_manage := public.is_admin_user()
    OR private.current_user_can_manage_school_feature(p_school_id, 'people');
  IF NOT v_manage THEN
    RAISE EXCEPTION 'Administrator or people-management access is required.' USING ERRCODE = '42501';
  END IF;
  INSERT INTO public.security_audit_log (actor_user_id, action, detail)
  VALUES (v_caller, 'csv_import_batch', jsonb_build_object(
    'school_id', p_school_id,
    'kind', p_kind,
    'created', GREATEST(COALESCE(p_created, 0), 0),
    'updated', GREATEST(COALESCE(p_updated, 0), 0),
    'failed', GREATEST(COALESCE(p_failed, 0), 0),
    'filename', left(COALESCE(p_filename, ''), 120)
  ));
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_csv_update_row(uuid, text, bigint, jsonb) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.admin_csv_update_row(uuid, text, bigint, jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.record_csv_import_batch(uuid, text, integer, integer, integer, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_csv_import_batch(uuid, text, integer, integer, integer, text) TO authenticated;

COMMIT;
