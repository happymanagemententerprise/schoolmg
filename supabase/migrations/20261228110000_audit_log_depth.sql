-- ============================================================
--  Audit log depth: richer RPC + high-value write audit triggers
--
--  Extends public.audit_log_feed with full-text filtering and
--  pagination/total count, adds audit_log_filter_options() for
--  actor/action dropdowns, and records publish, fee, class,
--  subject, teacher-assignment and billing actions through
--  SECURITY DEFINER triggers (client roles cannot write the log).
-- ============================================================
BEGIN;

DROP FUNCTION IF EXISTS public.audit_log_feed(bigint, text, uuid, date, date, integer, integer);

CREATE OR REPLACE FUNCTION public.audit_log_feed(
  p_actor_user_id bigint DEFAULT NULL,
  p_action text DEFAULT NULL,
  p_school_id uuid DEFAULT NULL,
  p_from date DEFAULT NULL,
  p_to date DEFAULT NULL,
  p_query text DEFAULT NULL,
  p_limit integer DEFAULT 100,
  p_offset integer DEFAULT 0
)
RETURNS TABLE (
  id bigint,
  created_at timestamptz,
  actor_user_id bigint,
  actor_name text,
  target_user_id bigint,
  target_name text,
  action text,
  detail jsonb,
  school_id uuid,
  total_count bigint
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_auth_id uuid := (SELECT auth.uid());
  v_actor_id bigint;
  v_school_id uuid;
  v_is_admin boolean := false;
  v_is_owner boolean := false;
  v_search text := NULLIF(btrim(COALESCE(p_query, '')), '');
BEGIN
  IF v_auth_id IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT u.id, u.school_id
    INTO v_actor_id, v_school_id
  FROM public.users u
  WHERE u.auth_user_id = v_auth_id
  LIMIT 1;

  SELECT EXISTS (
    SELECT 1 FROM public.platform_memberships pm
    WHERE pm.auth_user_id = v_auth_id
      AND pm.platform_role = 'saas_owner'
      AND pm.is_active
  ) INTO v_is_owner;

  SELECT EXISTS (
    SELECT 1 FROM public.school_memberships sm
    WHERE sm.user_id = v_actor_id
      AND sm.school_id = v_school_id
      AND sm.role = 'admin'
      AND sm.is_active
  ) INTO v_is_admin;

  IF NOT v_is_owner AND NOT v_is_admin THEN
    RAISE EXCEPTION 'SaaS owner or school administrator access required' USING ERRCODE = '42501';
  END IF;

  IF NOT v_is_owner AND p_school_id IS NOT NULL AND p_school_id <> v_school_id THEN
    RAISE EXCEPTION 'audit log is limited to your school' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH filtered AS (
    SELECT e.id, e.created_at, e.actor_user_id, actor.name AS actor_name,
           e.target_user_id, target_user.name AS target_name, e.action, e.detail,
           CASE WHEN e.detail->>'school_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
                THEN (e.detail->>'school_id')::uuid ELSE NULL END AS school_id
    FROM public.security_audit_log e
    LEFT JOIN public.users actor ON actor.id = e.actor_user_id
    LEFT JOIN public.users target_user ON target_user.id = e.target_user_id
    WHERE (
        v_is_owner
        OR (v_is_admin AND (
          e.actor_user_id = v_actor_id
          OR actor.school_id = v_school_id
          OR target_user.school_id = v_school_id
          OR CASE
            WHEN e.detail->>'school_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
            THEN (e.detail->>'school_id')::uuid = v_school_id
            ELSE false
          END
        ))
      )
      AND (p_actor_user_id IS NULL OR e.actor_user_id = p_actor_user_id)
      AND (NULLIF(trim(p_action), '') IS NULL OR e.action ILIKE '%' || trim(p_action) || '%')
      AND (p_school_id IS NULL OR CASE
        WHEN e.detail->>'school_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        THEN (e.detail->>'school_id')::uuid = p_school_id
        ELSE false
      END)
      AND (p_from IS NULL OR e.created_at >= p_from::timestamptz)
      AND (p_to IS NULL OR e.created_at < (p_to + 1)::timestamptz)
      AND (v_search IS NULL
           OR e.action ILIKE '%' || v_search || '%'
           OR COALESCE(actor.name, '') ILIKE '%' || v_search || '%'
           OR COALESCE(target_user.name, '') ILIKE '%' || v_search || '%'
           OR e.detail::text ILIKE '%' || v_search || '%'
           OR e.id::text = v_search)
  )
  SELECT f.id, f.created_at, f.actor_user_id, f.actor_name,
         f.target_user_id, f.target_name, f.action, f.detail, f.school_id,
         (SELECT count(*) FROM filtered)::bigint AS total_count
  FROM filtered f
  ORDER BY f.created_at DESC, f.id DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500)
  OFFSET GREATEST(COALESCE(p_offset, 0), 0);
END;
$function$;

REVOKE ALL ON FUNCTION public.audit_log_feed(bigint, text, uuid, date, date, text, integer, integer)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.audit_log_feed(bigint, text, uuid, date, date, text, integer, integer)
  TO authenticated;

CREATE OR REPLACE FUNCTION public.audit_log_filter_options()
RETURNS TABLE (actions text[], actors jsonb)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_auth_id uuid := (SELECT auth.uid());
  v_actor_id bigint;
  v_school_id uuid;
  v_is_admin boolean := false;
  v_is_owner boolean := false;
BEGIN
  IF v_auth_id IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT u.id, u.school_id INTO v_actor_id, v_school_id
  FROM public.users u WHERE u.auth_user_id = v_auth_id LIMIT 1;
  SELECT EXISTS (
    SELECT 1 FROM public.platform_memberships pm
    WHERE pm.auth_user_id = v_auth_id AND pm.platform_role = 'saas_owner' AND pm.is_active
  ) INTO v_is_owner;
  SELECT EXISTS (
    SELECT 1 FROM public.school_memberships sm
    WHERE sm.user_id = v_actor_id AND sm.school_id = v_school_id
      AND sm.role = 'admin' AND sm.is_active
  ) INTO v_is_admin;
  IF NOT v_is_owner AND NOT v_is_admin THEN
    RAISE EXCEPTION 'SaaS owner or school administrator access required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH visible AS (
    SELECT e.actor_user_id, e.action
    FROM public.security_audit_log e
    LEFT JOIN public.users actor ON actor.id = e.actor_user_id
    LEFT JOIN public.users target_user ON target_user.id = e.target_user_id
    WHERE v_is_owner OR (v_is_admin AND (
      e.actor_user_id = v_actor_id
      OR actor.school_id = v_school_id
      OR target_user.school_id = v_school_id
      OR CASE
        WHEN e.detail->>'school_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
        THEN (e.detail->>'school_id')::uuid = v_school_id
        ELSE false
      END
    ))
  )
  SELECT
    COALESCE((SELECT array_agg(DISTINCT action ORDER BY action) FROM visible), '{}'::text[]),
    COALESCE((
      SELECT jsonb_agg(jsonb_build_object('id', actor_user_id, 'name', name) ORDER BY name)
      FROM (
        SELECT DISTINCT v.actor_user_id, COALESCE(u.name, 'User ' || v.actor_user_id) AS name
        FROM visible v
        LEFT JOIN public.users u ON u.id = v.actor_user_id
        WHERE v.actor_user_id IS NOT NULL
      ) actor_list
    ), '[]'::jsonb);
END;
$function$;

REVOKE ALL ON FUNCTION public.audit_log_filter_options() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.audit_log_filter_options() TO authenticated;

-- Record CSV exports of the audit log itself.
CREATE OR REPLACE FUNCTION public.record_audit_log_export(
  p_row_count integer DEFAULT 0,
  p_filters jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_auth_id uuid := (SELECT auth.uid());
  v_actor_id bigint;
  v_school_id uuid;
  v_is_owner boolean := false;
  v_is_admin boolean := false;
BEGIN
  IF v_auth_id IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;
  SELECT u.id, u.school_id INTO v_actor_id, v_school_id
  FROM public.users u WHERE u.auth_user_id = v_auth_id LIMIT 1;
  SELECT EXISTS (
    SELECT 1 FROM public.platform_memberships pm
    WHERE pm.auth_user_id = v_auth_id AND pm.platform_role = 'saas_owner' AND pm.is_active
  ) INTO v_is_owner;
  SELECT EXISTS (
    SELECT 1 FROM public.school_memberships sm
    WHERE sm.user_id = v_actor_id AND sm.school_id = v_school_id
      AND sm.role = 'admin' AND sm.is_active
  ) INTO v_is_admin;
  IF NOT v_is_owner AND NOT v_is_admin THEN
    RAISE EXCEPTION 'SaaS owner or school administrator access required' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.security_audit_log (actor_user_id, actor_auth_id, action, detail)
  VALUES (v_actor_id, v_auth_id, 'audit_log_export', jsonb_build_object(
    'school_id', CASE WHEN v_is_owner THEN NULL ELSE v_school_id END,
    'row_count', GREATEST(COALESCE(p_row_count, 0), 0),
    'filters', COALESCE(p_filters, '{}'::jsonb)
  ));
END;
$function$;

REVOKE ALL ON FUNCTION public.record_audit_log_export(integer, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.record_audit_log_export(integer, jsonb) TO authenticated;

-- Generic SECURITY DEFINER trigger for high-value admin writes.
CREATE OR REPLACE FUNCTION private.audit_high_value_writes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_actor   bigint := public.public_user_id();
  v_auth    uuid := (SELECT auth.uid());
  v_old     jsonb := CASE WHEN TG_OP = 'INSERT' THEN NULL ELSE to_jsonb(OLD) END;
  v_new     jsonb := CASE WHEN TG_OP = 'DELETE' THEN NULL ELSE to_jsonb(NEW) END;
  v_row     jsonb := COALESCE(v_new, v_old);
  v_school  uuid;
  v_action  text;
  v_detail  jsonb;
  v_changes jsonb;
  v_publish boolean;
BEGIN
  IF v_actor IS NULL THEN
    RETURN NULL; -- automated/service-role writes have no user actor
  END IF;
  IF v_row->>'school_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' THEN
    v_school := (v_row->>'school_id')::uuid;
  END IF;

  IF TG_TABLE_NAME = 'terms' AND TG_OP = 'UPDATE' THEN
    v_changes := '{}'::jsonb;
    IF v_new->>'results_published' IS DISTINCT FROM v_old->>'results_published' THEN
      v_changes := v_changes || jsonb_build_object('results_published', jsonb_build_array(v_old->>'results_published', v_new->>'results_published'));
    END IF;
    IF v_new->>'midterm_published' IS DISTINCT FROM v_old->>'midterm_published' THEN
      v_changes := v_changes || jsonb_build_object('midterm_published', jsonb_build_array(v_old->>'midterm_published', v_new->>'midterm_published'));
    END IF;
    IF v_new->>'ca_published' IS DISTINCT FROM v_old->>'ca_published' THEN
      v_changes := v_changes || jsonb_build_object('ca_published', jsonb_build_array(v_old->>'ca_published', v_new->>'ca_published'));
    END IF;
    IF v_new->>'is_closed' IS DISTINCT FROM v_old->>'is_closed' THEN
      v_changes := v_changes || jsonb_build_object('is_closed', jsonb_build_array(v_old->>'is_closed', v_new->>'is_closed'));
    END IF;
    IF v_changes = '{}'::jsonb THEN RETURN NULL; END IF;
    v_publish := COALESCE((v_new->>'results_published')::boolean, false)
      OR COALESCE((v_new->>'midterm_published')::boolean, false)
      OR COALESCE((v_new->>'ca_published')::boolean, false);
    IF v_changes ? 'is_closed' AND NOT (v_changes ? 'results_published' OR v_changes ? 'midterm_published' OR v_changes ? 'ca_published') THEN
      v_action := CASE WHEN COALESCE((v_new->>'is_closed')::boolean, false) THEN 'term_close' ELSE 'term_reopen' END;
    ELSIF v_publish THEN
      v_action := 'term_results_publish';
    ELSE
      v_action := 'term_results_unpublish';
    END IF;
    v_detail := jsonb_build_object('school_id', v_school, 'term_id', v_row->>'id', 'name', v_row->>'name', 'changes', v_changes);

  ELSIF TG_TABLE_NAME = 'score_uploads' AND TG_OP = 'UPDATE' THEN
    IF v_new->>'status' IS DISTINCT FROM v_old->>'status' THEN
      v_action := 'result_upload_status';
      v_detail := jsonb_build_object('school_id', v_school, 'upload_id', v_row->>'id', 'status', v_new->>'status',
        'previous_status', v_old->>'status', 'kind', v_row->>'kind', 'row_count', v_row->>'row_count',
        'class_id', v_row->>'class_id', 'subject_id', v_row->>'subject_id', 'term_id', v_row->>'term_id');
    ELSE
      RETURN NULL;
    END IF;

  ELSIF TG_TABLE_NAME = 'fee_structures' THEN
    v_action := CASE TG_OP
      WHEN 'INSERT' THEN 'fee_structure_create'
      WHEN 'DELETE' THEN 'fee_structure_delete'
      ELSE 'fee_structure_update' END;
    v_detail := jsonb_build_object('school_id', v_school, 'fee_structure_id', v_row->>'id',
      'label', v_row->>'label', 'amount', v_row->>'amount', 'class_id', v_row->>'class_id',
      'level', v_row->>'level', 'is_termly', v_row->>'is_termly', 'is_active', v_row->>'is_active');

  ELSIF TG_TABLE_NAME = 'classes' THEN
    v_action := CASE TG_OP
      WHEN 'INSERT' THEN 'class_create'
      WHEN 'DELETE' THEN 'class_delete'
      ELSE 'class_update' END;
    v_detail := jsonb_build_object('school_id', v_school, 'class_id', v_row->>'id',
      'class_name', v_row->>'class_name', 'level', v_row->>'level', 'stream', v_row->>'stream',
      'year', v_row->>'year', 'selection_mode', v_row->>'selection_mode', 'next_class_id', v_row->>'next_class_id');

  ELSIF TG_TABLE_NAME = 'subjects' THEN
    v_action := CASE TG_OP
      WHEN 'INSERT' THEN 'subject_create'
      WHEN 'DELETE' THEN 'subject_delete'
      ELSE 'subject_update' END;
    v_detail := jsonb_build_object('school_id', v_school, 'subject_id', v_row->>'id',
      'name', v_row->>'name', 'code', v_row->>'code', 'is_core', v_row->>'is_core',
      'level', v_row->>'level', 'group_name', v_row->>'group_name');

  ELSIF TG_TABLE_NAME = 'teacher_classes' THEN
    v_action := CASE WHEN TG_OP = 'DELETE' THEN 'class_teacher_unassign' ELSE 'class_teacher_assign' END;
    v_detail := jsonb_build_object('school_id', v_school, 'teacher_id', v_row->>'teacher_id', 'class_id', v_row->>'class_id');

  ELSE
    RETURN NULL;
  END IF;

  INSERT INTO public.security_audit_log (actor_user_id, actor_auth_id, action, detail)
  VALUES (v_actor, v_auth, v_action, v_detail);
  RETURN NULL;
END;
$function$;

-- One event per bulk billing run, instead of one row per student fee.
CREATE OR REPLACE FUNCTION private.audit_fee_billing()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_actor  bigint := public.public_user_id();
  v_auth   uuid := (SELECT auth.uid());
  v_count  bigint;
  v_total  numeric;
  v_school uuid;
  v_term   text;
BEGIN
  IF v_actor IS NULL THEN RETURN NULL; END IF;
  SELECT count(*), COALESCE(sum(amount_due), 0), max(school_id::text), max(term_id::text)
    INTO v_count, v_total, v_school, v_term
  FROM new_rows;
  IF v_count = 0 THEN RETURN NULL; END IF;
  INSERT INTO public.security_audit_log (actor_user_id, actor_auth_id, action, detail)
  VALUES (v_actor, v_auth, 'fee_billing', jsonb_build_object(
    'school_id', v_school, 'rows', v_count, 'total_amount_due', v_total, 'term_id', v_term
  ));
  RETURN NULL;
END;
$function$;

DROP TRIGGER IF EXISTS audit_high_value_terms ON public.terms;
CREATE TRIGGER audit_high_value_terms AFTER UPDATE ON public.terms
  FOR EACH ROW EXECUTE FUNCTION private.audit_high_value_writes();

DROP TRIGGER IF EXISTS audit_high_value_score_uploads ON public.score_uploads;
CREATE TRIGGER audit_high_value_score_uploads AFTER UPDATE ON public.score_uploads
  FOR EACH ROW EXECUTE FUNCTION private.audit_high_value_writes();

DROP TRIGGER IF EXISTS audit_high_value_fee_structures ON public.fee_structures;
CREATE TRIGGER audit_high_value_fee_structures AFTER INSERT OR UPDATE OR DELETE ON public.fee_structures
  FOR EACH ROW EXECUTE FUNCTION private.audit_high_value_writes();

DROP TRIGGER IF EXISTS audit_high_value_classes ON public.classes;
CREATE TRIGGER audit_high_value_classes AFTER INSERT OR UPDATE OR DELETE ON public.classes
  FOR EACH ROW EXECUTE FUNCTION private.audit_high_value_writes();

DROP TRIGGER IF EXISTS audit_high_value_subjects ON public.subjects;
CREATE TRIGGER audit_high_value_subjects AFTER INSERT OR UPDATE OR DELETE ON public.subjects
  FOR EACH ROW EXECUTE FUNCTION private.audit_high_value_writes();

DROP TRIGGER IF EXISTS audit_high_value_teacher_classes ON public.teacher_classes;
CREATE TRIGGER audit_high_value_teacher_classes AFTER INSERT OR DELETE ON public.teacher_classes
  FOR EACH ROW EXECUTE FUNCTION private.audit_high_value_writes();

DROP TRIGGER IF EXISTS audit_fee_billing_insert ON public.student_fees;
CREATE TRIGGER audit_fee_billing_insert AFTER INSERT ON public.student_fees
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION private.audit_fee_billing();

COMMIT;
