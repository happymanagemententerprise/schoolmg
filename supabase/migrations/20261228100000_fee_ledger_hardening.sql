-- ============================================================
--  Fee ledger hardening: audited receipt voiding + applied-fee
--  tracking
--
--  Manual receipts now record which student_fees row absorbed the
--  payment (applied_fee_id), including when the admin left "Apply
--  to fee" on automatic oldest-outstanding. A void RPC reverses
--  that credit, marks the payment failed (with void metadata), and
--  writes a manual_fee_payment_void audit event. Online gateway
--  payments cannot be voided here — they need a gateway refund.
-- ============================================================
BEGIN;

CREATE OR REPLACE FUNCTION public.record_manual_fee_payment(
  p_school_id  uuid,
  p_student_id bigint,
  p_amount     numeric,
  p_gateway    text,
  p_reference  text,
  p_fee_id     bigint DEFAULT NULL,
  p_paid_at    timestamptz DEFAULT NULL,
  p_note       text DEFAULT NULL
)
RETURNS public.payment_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_row             public.payment_transactions%ROWTYPE;
  v_caller          bigint := public.public_user_id();
  v_tier            text;
  v_manual          boolean;
  v_applied_fee_id  bigint;
BEGIN
  IF v_caller IS NULL OR NOT private.has_school_access(p_school_id) THEN
    RAISE EXCEPTION 'You do not have access to this school.' USING ERRCODE = '42501';
  END IF;

  SELECT u.admin_tier INTO v_tier FROM public.users u WHERE u.id = v_caller;
  IF v_tier IN ('school_owner','school_group_owner') THEN
    RAISE EXCEPTION 'School Owner and School Group Owner accounts are read only.' USING ERRCODE = '42501';
  END IF;
  v_manual := public.is_admin_user()
    OR private.current_user_can_manage_school_feature(p_school_id, 'fees');
  IF NOT v_manual THEN
    RAISE EXCEPTION 'Administrator or fee-management access is required.' USING ERRCODE = '42501';
  END IF;

  IF p_gateway NOT IN ('cash','bank_transfer','pos') THEN
    RAISE EXCEPTION 'Choose Cash, Bank transfer or POS for a manual receipt.' USING ERRCODE = '22023';
  END IF;
  IF p_amount IS NULL OR p_amount <= 0 THEN
    RAISE EXCEPTION 'Payment amount must be greater than zero.' USING ERRCODE = '22023';
  END IF;
  IF p_reference IS NULL OR btrim(p_reference) = '' THEN
    RAISE EXCEPTION 'A receipt number is required.' USING ERRCODE = '22023';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM public.students s
    WHERE s.id = p_student_id AND s.school_id = p_school_id
  ) THEN
    RAISE EXCEPTION 'Student does not belong to this school.' USING ERRCODE = '22023';
  END IF;
  IF p_fee_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.student_fees sf
    WHERE sf.id = p_fee_id AND sf.student_id = p_student_id AND sf.school_id = p_school_id
  ) THEN
    RAISE EXCEPTION 'Fee does not belong to this student and school.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.payment_transactions
    (school_id, student_id, amount, gateway, reference, status, created_at, metadata)
  VALUES (
    p_school_id, p_student_id, p_amount, p_gateway, btrim(p_reference), 'successful',
    LEAST(COALESCE(p_paid_at, now()), now() + interval '1 day'),
    jsonb_build_object('fee_id', p_fee_id, 'received_by', v_caller,
      'note', NULLIF(btrim(COALESCE(p_note, '')), ''), 'source', 'manual_ledger')
  )
  RETURNING * INTO v_row;

  IF p_fee_id IS NOT NULL THEN
    UPDATE public.student_fees
      SET amount_paid = amount_paid + p_amount,
          status = CASE WHEN amount_paid + p_amount > amount_due THEN 'overpaid'
                        WHEN amount_paid + p_amount >= amount_due THEN 'paid'
                        WHEN amount_paid + p_amount > 0 THEN 'part_paid' ELSE status END
      WHERE id = p_fee_id AND student_id = p_student_id AND school_id = p_school_id
      RETURNING id INTO v_applied_fee_id;
  ELSE
    UPDATE public.student_fees
      SET amount_paid = amount_paid + p_amount,
          status = CASE WHEN amount_paid + p_amount > amount_due THEN 'overpaid'
                        WHEN amount_paid + p_amount >= amount_due THEN 'paid'
                        WHEN amount_paid + p_amount > 0 THEN 'part_paid' ELSE status END
      WHERE id = (
        SELECT sf.id FROM public.student_fees sf
        WHERE sf.student_id = p_student_id
          AND sf.school_id = p_school_id
          AND sf.status IN ('unpaid','part_paid')
        ORDER BY sf.created_at, sf.id LIMIT 1
      )
      RETURNING id INTO v_applied_fee_id;
  END IF;

  UPDATE public.payment_transactions
    SET metadata = metadata || jsonb_build_object('applied_fee_id', v_applied_fee_id)
    WHERE id = v_row.id
    RETURNING * INTO v_row;

  INSERT INTO public.security_audit_log (actor_user_id, action, detail)
  VALUES (v_caller, 'manual_fee_payment', jsonb_build_object(
    'school_id', p_school_id, 'payment_id', v_row.id,
    'student_id', p_student_id, 'fee_id', v_applied_fee_id,
    'reference', v_row.reference, 'amount', p_amount, 'gateway', p_gateway
  ));

  RETURN v_row;
END;
$function$;

CREATE OR REPLACE FUNCTION public.void_manual_fee_payment(
  p_school_id  uuid,
  p_payment_id bigint,
  p_reason     text DEFAULT NULL
)
RETURNS public.payment_transactions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_row          public.payment_transactions%ROWTYPE;
  v_caller       bigint := public.public_user_id();
  v_tier         text;
  v_manual       boolean;
  v_fee_id       bigint;
  v_new_paid     numeric;
  v_due          numeric;
  v_status       text;
BEGIN
  IF v_caller IS NULL OR NOT private.has_school_access(p_school_id) THEN
    RAISE EXCEPTION 'You do not have access to this school.' USING ERRCODE = '42501';
  END IF;

  SELECT u.admin_tier INTO v_tier FROM public.users u WHERE u.id = v_caller;
  IF v_tier IN ('school_owner','school_group_owner') THEN
    RAISE EXCEPTION 'School Owner and School Group Owner accounts are read only.' USING ERRCODE = '42501';
  END IF;
  v_manual := public.is_admin_user()
    OR private.current_user_can_manage_school_feature(p_school_id, 'fees');
  IF NOT v_manual THEN
    RAISE EXCEPTION 'Administrator or fee-management access is required.' USING ERRCODE = '42501';
  END IF;

  SELECT * INTO v_row FROM public.payment_transactions
    WHERE id = p_payment_id AND school_id = p_school_id
    FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Receipt not found in this school.' USING ERRCODE = '22023';
  END IF;
  IF v_row.status <> 'successful' THEN
    RAISE EXCEPTION 'Only a successful receipt can be voided.' USING ERRCODE = '22023';
  END IF;
  IF v_row.metadata->>'source' IS DISTINCT FROM 'manual_ledger' THEN
    RAISE EXCEPTION 'Online payments cannot be voided here; use the payment gateway refund.' USING ERRCODE = '22023';
  END IF;

  -- New receipts store the exact fee that absorbed the payment. For older
  -- receipts, fall back to the fee that was outstanding when it was posted.
  v_fee_id := COALESCE(
    NULLIF(v_row.metadata->>'applied_fee_id', '')::bigint,
    NULLIF(v_row.metadata->>'fee_id', '')::bigint
  );
  IF v_fee_id IS NULL THEN
    SELECT sf.id INTO v_fee_id FROM public.student_fees sf
      WHERE sf.school_id = p_school_id
        AND sf.student_id = v_row.student_id
        AND sf.created_at <= v_row.created_at
        AND sf.amount_paid >= v_row.amount
      ORDER BY sf.created_at DESC, sf.id DESC LIMIT 1;
    IF v_fee_id IS NULL THEN
      SELECT sf.id INTO v_fee_id FROM public.student_fees sf
        WHERE sf.school_id = p_school_id
          AND sf.student_id = v_row.student_id
          AND sf.amount_paid > 0
        ORDER BY sf.created_at, sf.id LIMIT 1;
    END IF;
  END IF;

  IF v_fee_id IS NOT NULL THEN
    UPDATE public.student_fees sf
      SET amount_paid = GREATEST(0, sf.amount_paid - v_row.amount),
          status = CASE
            WHEN GREATEST(0, sf.amount_paid - v_row.amount) > sf.amount_due THEN 'overpaid'
            WHEN GREATEST(0, sf.amount_paid - v_row.amount) >= sf.amount_due THEN 'paid'
            WHEN GREATEST(0, sf.amount_paid - v_row.amount) > 0 THEN 'part_paid'
            ELSE 'unpaid' END
      WHERE sf.id = v_fee_id
        AND sf.school_id = p_school_id
        AND sf.student_id = v_row.student_id
      RETURNING sf.amount_paid, sf.amount_due INTO v_new_paid, v_due;
  END IF;

  UPDATE public.payment_transactions
    SET status = 'failed',
        metadata = COALESCE(metadata, '{}'::jsonb) || jsonb_build_object(
          'voided_at', now(),
          'voided_by', v_caller,
          'void_reason', NULLIF(btrim(COALESCE(p_reason, '')), '')
        )
    WHERE id = v_row.id
    RETURNING * INTO v_row;

  INSERT INTO public.security_audit_log (actor_user_id, action, detail)
  VALUES (v_caller, 'manual_fee_payment_void', jsonb_build_object(
    'school_id', p_school_id, 'payment_id', v_row.id,
    'student_id', v_row.student_id, 'fee_id', v_fee_id,
    'reference', v_row.reference, 'amount', v_row.amount,
    'reason', NULLIF(btrim(COALESCE(p_reason, '')), '')
  ));

  RETURN v_row;
END;
$function$;

REVOKE ALL ON FUNCTION public.record_manual_fee_payment(uuid, bigint, numeric, text, text, bigint, timestamptz, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_manual_fee_payment(uuid, bigint, numeric, text, text, bigint, timestamptz, text)
  TO authenticated;

REVOKE ALL ON FUNCTION public.void_manual_fee_payment(uuid, bigint, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.void_manual_fee_payment(uuid, bigint, text)
  TO authenticated;

COMMIT;
