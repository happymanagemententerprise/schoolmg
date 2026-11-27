-- Close direct-API privilege escalation and payment-confirmation bypasses.
-- All changes are additive/idempotent and preserve existing Auth mappings.
BEGIN;

-- Audit trail for privileged profile changes. Only SECURITY DEFINER functions
-- write here: client roles have no table grants and RLS has no policies.
CREATE TABLE IF NOT EXISTS public.security_audit_log (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  created_at    timestamptz NOT NULL DEFAULT now(),
  actor_user_id bigint,
  actor_auth_id uuid,
  target_user_id bigint,
  action        text NOT NULL,
  detail        jsonb NOT NULL DEFAULT '{}'::jsonb
);
ALTER TABLE public.security_audit_log ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.security_audit_log FROM PUBLIC, anon, authenticated;
COMMENT ON TABLE public.security_audit_log IS
  'Append-only audit events written by trusted SECURITY DEFINER routines.';

-- Admin profile updates: tenant-scoped, self-protection, role validation.
-- SaaS owners remain the only roles allowed to grant admin_tier/admin role.
CREATE OR REPLACE FUNCTION public.admin_update_user(p_user_id bigint, p_patch jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller_auth uuid := (SELECT auth.uid());
  v_actor_id    bigint;
  v_target      public.users%ROWTYPE;
  v_platform_owner boolean := false;
  v_allowed text[] := ARRAY[
    'name','phone','initials','tone','is_mentor','mentor_subject','mentor_bio',
    'role','staff_role','admin_tier'
  ];
BEGIN
  IF v_caller_auth IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_actor_id FROM public.users WHERE auth_user_id = v_caller_auth;

  SELECT EXISTS (
    SELECT 1 FROM public.platform_memberships pm
    WHERE pm.auth_user_id = v_caller_auth
      AND pm.platform_role = 'saas_owner'
      AND pm.is_active
  ) INTO v_platform_owner;

  SELECT * INTO v_target FROM public.users WHERE id = p_user_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'user not found' USING ERRCODE = 'P0002';
  END IF;

  IF NOT v_platform_owner THEN
    IF v_actor_id IS NULL OR NOT (
      EXISTS (
        SELECT 1
        FROM public.school_memberships sm
        JOIN public.users caller ON caller.id = sm.user_id
        WHERE sm.user_id = v_actor_id
          AND sm.school_id = v_target.school_id
          AND sm.is_active
          AND sm.role = 'admin'
          AND caller.role = 'admin'
      )
      OR EXISTS (
        SELECT 1
        FROM public.organization_memberships om
        JOIN public.schools s ON s.organization_id = om.organization_id
        JOIN public.users caller ON caller.id = om.user_id
        WHERE s.id = v_target.school_id
          AND om.is_active
          AND om.role IN ('owner','operator')
          AND caller.auth_user_id = v_caller_auth
      )
    ) THEN
      RAISE EXCEPTION 'administrator access to this school is required' USING ERRCODE = '42501';
    END IF;
  END IF;

  IF v_actor_id = v_target.id AND (
    p_patch ? 'role' OR p_patch ? 'staff_role' OR p_patch ? 'admin_tier'
  ) THEN
    RAISE EXCEPTION 'privilege changes to your own account are not allowed' USING ERRCODE = '42501';
  END IF;

  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object'
     OR EXISTS (
       SELECT 1 FROM jsonb_object_keys(p_patch) AS k(key)
       WHERE k.key <> ALL (v_allowed)
     ) THEN
    RAISE EXCEPTION 'unsupported user fields' USING ERRCODE = '22023';
  END IF;

  IF NOT v_platform_owner AND (
    COALESCE(p_patch->>'role', '') = 'admin' OR p_patch ? 'admin_tier'
  ) THEN
    RAISE EXCEPTION 'only a SaaS owner can grant administrator privileges' USING ERRCODE = '42501';
  END IF;

  IF p_patch ? 'role'
     AND COALESCE(p_patch->>'role', '') NOT IN (
       'admin','teacher','student','parent','security_guard','hostel_staff',
       'bursar','librarian','custom_staff'
     ) THEN
    RAISE EXCEPTION 'invalid role' USING ERRCODE = '22023';
  END IF;
  IF p_patch ? 'staff_role'
     AND p_patch->>'staff_role' IS NOT NULL
     AND p_patch->>'staff_role' NOT IN ('Class Teacher','Subject Teacher','HOD') THEN
    RAISE EXCEPTION 'invalid staff role' USING ERRCODE = '22023';
  END IF;
  IF p_patch ? 'admin_tier'
     AND p_patch->>'admin_tier' IS NOT NULL
     AND p_patch->>'admin_tier' NOT IN ('principal','vice_principal') THEN
    RAISE EXCEPTION 'invalid administrator tier' USING ERRCODE = '22023';
  END IF;
  IF p_patch ? 'admin_tier' AND COALESCE(p_patch->>'role', v_target.role) <> 'admin' THEN
    RAISE EXCEPTION 'administrator tier requires the admin role' USING ERRCODE = '22023';
  END IF;

  UPDATE public.users SET
    name           = CASE WHEN p_patch ? 'name' THEN p_patch->>'name' ELSE name END,
    phone          = CASE WHEN p_patch ? 'phone' THEN p_patch->>'phone' ELSE phone END,
    initials       = CASE WHEN p_patch ? 'initials' THEN p_patch->>'initials' ELSE initials END,
    tone           = CASE WHEN p_patch ? 'tone' THEN p_patch->>'tone' ELSE tone END,
    is_mentor      = CASE WHEN p_patch ? 'is_mentor' THEN (p_patch->>'is_mentor')::boolean ELSE is_mentor END,
    mentor_subject = CASE WHEN p_patch ? 'mentor_subject' THEN p_patch->>'mentor_subject' ELSE mentor_subject END,
    mentor_bio     = CASE WHEN p_patch ? 'mentor_bio' THEN p_patch->>'mentor_bio' ELSE mentor_bio END,
    role           = CASE WHEN p_patch ? 'role' THEN p_patch->>'role' ELSE role END,
    staff_role     = CASE WHEN p_patch ? 'staff_role' THEN p_patch->>'staff_role' ELSE staff_role END,
    admin_tier     = CASE WHEN p_patch ? 'admin_tier' THEN p_patch->>'admin_tier' ELSE admin_tier END
  WHERE id = p_user_id;

  INSERT INTO public.security_audit_log
    (actor_user_id, actor_auth_id, target_user_id, action, detail)
  VALUES
    (v_actor_id, v_caller_auth, p_user_id, 'admin_update_user',
     jsonb_build_object('patch', p_patch, 'platform_owner', v_platform_owner));
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_update_user(bigint, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_user(bigint, jsonb) TO authenticated;

-- Manual/cash fee entry is a trusted server operation. Revoke browser access
-- and validate that all identifiers belong to the same school.
CREATE OR REPLACE FUNCTION public.record_fee_payment(
  p_school_id  uuid,
  p_student_id bigint,
  p_amount     numeric,
  p_gateway    text,
  p_reference  text,
  p_parent_id  bigint DEFAULT NULL,
  p_status     text DEFAULT 'successful',
  p_fee_id     bigint DEFAULT NULL
)
RETURNS public.payment_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_row public.payment_transactions%ROWTYPE;
BEGIN
  IF p_status NOT IN ('pending','successful','failed') THEN
    RAISE EXCEPTION 'Invalid payment status.' USING ERRCODE = '22023';
  END IF;
  IF p_gateway NOT IN ('paystack','flutterwave','interswitch','cash') THEN
    RAISE EXCEPTION 'Invalid payment gateway.' USING ERRCODE = '22023';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be greater than zero.' USING ERRCODE = '22023';
  END IF;
  IF p_reference IS NULL OR btrim(p_reference) = '' THEN
    RAISE EXCEPTION 'Payment reference is required.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.students
    WHERE id = p_student_id AND school_id = p_school_id
  ) THEN
    RAISE EXCEPTION 'Student does not belong to this school.' USING ERRCODE = '22023';
  END IF;
  IF p_fee_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.student_fees
    WHERE id = p_fee_id AND student_id = p_student_id AND school_id = p_school_id
  ) THEN
    RAISE EXCEPTION 'Fee does not belong to this student and school.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.payment_transactions
    (school_id, student_id, parent_id, amount, gateway, reference, status)
  VALUES (p_school_id, p_student_id, p_parent_id, p_amount, p_gateway, p_reference, p_status)
  RETURNING * INTO v_row;

  IF p_status = 'successful' THEN
    IF p_fee_id IS NOT NULL THEN
      UPDATE public.student_fees
        SET amount_paid = amount_paid + p_amount,
            status = CASE WHEN amount_paid + p_amount >= amount_due THEN 'paid'
                          WHEN amount_paid + p_amount > 0 THEN 'part_paid' ELSE status END
      WHERE id = p_fee_id
        AND student_id = p_student_id
        AND school_id = p_school_id;
    ELSE
      UPDATE public.student_fees
        SET amount_paid = amount_paid + p_amount,
            status = CASE WHEN amount_paid + p_amount >= amount_due THEN 'paid'
                          WHEN amount_paid + p_amount > 0 THEN 'part_paid' ELSE status END
      WHERE id = (
        SELECT id FROM public.student_fees
        WHERE student_id = p_student_id
          AND school_id = p_school_id
          AND status IN ('unpaid','part_paid')
        ORDER BY created_at LIMIT 1
      );
    END IF;
  END IF;
  RETURN v_row;
END;
$function$;
REVOKE ALL ON FUNCTION public.record_fee_payment(uuid, bigint, numeric, text, text, bigint, text, bigint)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_fee_payment(uuid, bigint, numeric, text, text, bigint, text, bigint)
  TO service_role;

-- Gateway webhook confirmation: service role only, pending -> successful only,
-- and fee rows must match the payment's own school and student.
CREATE OR REPLACE FUNCTION public.confirm_payment(p_reference text)
RETURNS public.payment_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_row    public.payment_transactions%ROWTYPE;
  v_fee_id bigint;
BEGIN
  SELECT * INTO v_row FROM public.payment_transactions WHERE reference = p_reference FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Payment reference not found.' USING ERRCODE = 'P0002';
  END IF;
  IF v_row.status = 'successful' THEN
    RETURN v_row;  -- idempotent webhook replay
  END IF;
  IF v_row.status <> 'pending' THEN
    RAISE EXCEPTION 'Only pending payments can be confirmed.' USING ERRCODE = '55006';
  END IF;

  UPDATE public.payment_transactions
    SET status = 'successful'
  WHERE id = v_row.id
  RETURNING * INTO v_row;

  v_fee_id := NULLIF(v_row.metadata->>'fee_id', '')::bigint;
  IF v_fee_id IS NOT NULL THEN
    UPDATE public.student_fees
      SET amount_paid = amount_paid + v_row.amount,
          status = CASE WHEN amount_paid + v_row.amount >= amount_due THEN 'paid'
                        WHEN amount_paid + v_row.amount > 0 THEN 'part_paid'
                        ELSE status END
    WHERE id = v_fee_id
      AND student_id = v_row.student_id
      AND school_id = v_row.school_id;
  ELSE
    UPDATE public.student_fees
      SET amount_paid = amount_paid + v_row.amount,
          status = CASE WHEN amount_paid + v_row.amount >= amount_due THEN 'paid'
                        WHEN amount_paid + v_row.amount > 0 THEN 'part_paid'
                        ELSE status END
    WHERE id = (
      SELECT id FROM public.student_fees
      WHERE student_id = v_row.student_id
        AND school_id = v_row.school_id
        AND status IN ('unpaid','part_paid')
      ORDER BY created_at LIMIT 1
    );
  END IF;
  RETURN v_row;
END;
$function$;
REVOKE ALL ON FUNCTION public.confirm_payment(text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.confirm_payment(text) TO service_role;

-- Scheduled maintenance jobs must not be triggerable by browser sessions.
REVOKE ALL ON FUNCTION public.birthday_digest() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.birthday_digest() TO service_role;
REVOKE ALL ON FUNCTION public.preclass_push_scan() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.preclass_push_scan() TO service_role;

-- Legacy client-controlled identity helpers are unused; fail closed.
REVOKE ALL ON FUNCTION public.app_user_id() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.app_user_role() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.has_school_access(uuid) FROM PUBLIC, anon;

-- Principal approvals: payload session/term IDs must belong to the request's school.
CREATE OR REPLACE FUNCTION public.principal_decide_request(p_request_id bigint, p_approve boolean, p_note text DEFAULT NULL::text)
RETURNS public.approval_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_row        public.approval_requests%ROWTYPE;
  v_actor      bigint;
  v_term_id    bigint;
  v_session_id bigint;
  v_session    bigint;
BEGIN
  SELECT * INTO v_row FROM public.approval_requests WHERE id = p_request_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Approval request not found.' USING ERRCODE = 'P0002'; END IF;
  IF v_row.status <> 'pending' THEN RAISE EXCEPTION 'Request already decided.' USING ERRCODE = '55006'; END IF;

  SELECT u.id INTO v_actor FROM public.users u
    WHERE u.auth_user_id = (SELECT auth.uid());
  IF v_actor IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.users u
    WHERE u.id = v_actor AND u.admin_tier = 'principal'
      AND private.has_school_access(v_row.school_id)
  ) THEN
    RAISE EXCEPTION 'Only the school Principal can decide this request.' USING ERRCODE = '42501';
  END IF;

  IF p_approve THEN
    CASE v_row.action_type
      WHEN 'open_exam_portal' THEN
        v_session_id := COALESCE(NULLIF(v_row.payload->>'session_id','')::bigint,
          (SELECT s.id FROM public.sessions s WHERE s.school_id = v_row.school_id AND s.is_current LIMIT 1));
        IF v_session_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM public.sessions s WHERE s.id = v_session_id AND s.school_id = v_row.school_id
        ) THEN
          RAISE EXCEPTION 'Session does not belong to this school.' USING ERRCODE = '22023';
        END IF;
        UPDATE public.sessions
          SET upload_open = COALESCE(upload_open,'{}'::jsonb) || jsonb_build_object('exam', true)
        WHERE id = v_session_id;

      WHEN 'publish_results' THEN
        v_term_id := NULLIF(v_row.payload->>'term_id','')::bigint;
        IF v_term_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM public.terms t WHERE t.id = v_term_id AND t.school_id = v_row.school_id
        ) THEN
          RAISE EXCEPTION 'Term does not belong to this school.' USING ERRCODE = '22023';
        END IF;
        UPDATE public.terms SET results_published = true WHERE id = v_term_id;

      WHEN 'change_term' THEN
        v_term_id := NULLIF(v_row.payload->>'term_id','')::bigint;
        IF v_term_id IS NULL OR NOT EXISTS (
          SELECT 1 FROM public.terms t WHERE t.id = v_term_id AND t.school_id = v_row.school_id
        ) THEN
          RAISE EXCEPTION 'Term does not belong to this school.' USING ERRCODE = '22023';
        END IF;
        SELECT t.session_id INTO v_session FROM public.terms t WHERE t.id = v_term_id;
        UPDATE public.terms SET is_current = (id = v_term_id)
          WHERE session_id = v_session AND school_id = v_row.school_id;

      ELSE
        RAISE EXCEPTION 'Action % is not auto-executable here.', v_row.action_type;
    END CASE;
    v_row.status := 'approved';
  ELSE
    v_row.status := 'rejected';
  END IF;

  v_row.decided_by := v_actor;
  v_row.decision_note := p_note;
  v_row.decided_at := now();

  UPDATE public.approval_requests
    SET status = v_row.status, decided_by = v_actor, decision_note = p_note, decided_at = now()
  WHERE id = p_request_id
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$function$;
REVOKE ALL ON FUNCTION public.principal_decide_request(bigint, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.principal_decide_request(bigint, boolean, text) TO authenticated;

-- Consistency with the rest of the hardened definer functions.
CREATE OR REPLACE FUNCTION public.submit_path_preference(p_stream text, p_note text DEFAULT '')
RETURNS public.path_requests
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_student_id bigint := public.current_student_id();
  v_school_id  uuid;
  v_session_id bigint;
  v_row        public.path_requests;
BEGIN
  IF v_student_id IS NULL THEN
    RAISE EXCEPTION 'Only a linked student can save a path preference.';
  END IF;
  IF p_stream IS NULL OR p_stream NOT IN ('Science', 'Commercial', 'Arts') THEN
    RAISE EXCEPTION 'Choose Science, Commercial or Arts.';
  END IF;

  SELECT school_id INTO v_school_id FROM public.students WHERE id = v_student_id;
  SELECT id INTO v_session_id FROM public.sessions
   WHERE school_id = v_school_id AND is_current = true
   ORDER BY id DESC LIMIT 1;
  IF v_session_id IS NULL THEN
    RAISE EXCEPTION 'No active session is configured for this school.';
  END IF;

  INSERT INTO public.path_requests (
    student_id, session_id, school_id, requested_stream, status,
    requested_by, note, created_at, decision_source
  ) VALUES (
    v_student_id, v_session_id, v_school_id, p_stream, 'pending',
    public.public_user_id(), coalesce(p_note, ''), now(), 'student'
  )
  ON CONFLICT (student_id, session_id) DO UPDATE
     SET requested_stream = excluded.requested_stream,
         note = excluded.note,
         requested_by = excluded.requested_by,
         status = CASE WHEN public.path_requests.admin_stream IS NULL THEN 'pending'
                       ELSE public.path_requests.status END
  RETURNING * INTO v_row;
  RETURN v_row;
END;
$function$;
REVOKE ALL ON FUNCTION public.submit_path_preference(text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.submit_path_preference(text, text) TO authenticated;

-- Replace the unqualified tenant helper in the subject-selection DELETE policy.
DROP POLICY IF EXISTS subject_selections_delete ON public.subject_selections;
CREATE POLICY subject_selections_delete ON public.subject_selections
  FOR DELETE TO authenticated
  USING (
    private.has_school_access(school_id)
    AND (
      public.is_admin_user()
      OR EXISTS (
        SELECT 1 FROM public.students s
        WHERE s.id = subject_selections.student_id
          AND s.class_id = ANY (public.teacher_class_ids())
      )
    )
  );

COMMIT;
