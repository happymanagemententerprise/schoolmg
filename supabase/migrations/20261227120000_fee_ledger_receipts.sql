-- ============================================================
--  Fee ledger + receipts: atomic manual payment recording
--
--  Admins (and custom staff with "fees: manage") record cash, bank
--  transfer or POS payments against a student's outstanding fees,
--  producing a payment_transactions receipt row and reconciling
--  student_fees in one transaction.
--
--  Browser sessions cannot call record_fee_payment() (service_role
--  only), and the tier-enforcement trigger is bypassed by SECURITY
--  DEFINER routines, so this RPC enforces admin/read-only-tier and
--  tenant checks explicitly.
-- ============================================================
BEGIN;

ALTER TABLE public.payment_transactions
  DROP CONSTRAINT IF EXISTS payment_transactions_gateway_check;
ALTER TABLE public.payment_transactions
  ADD CONSTRAINT payment_transactions_gateway_check
  CHECK (gateway IN ('paystack','flutterwave','interswitch','cash','bank_transfer','pos'));

CREATE INDEX IF NOT EXISTS payment_transactions_school_created_idx
  ON public.payment_transactions (school_id, created_at DESC);
CREATE INDEX IF NOT EXISTS student_fees_school_student_idx
  ON public.student_fees (school_id, student_id);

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
  v_row      public.payment_transactions%ROWTYPE;
  v_caller   bigint := public.public_user_id();
  v_tier     text;
  v_manual   boolean;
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
    jsonb_build_object('fee_id', p_fee_id, 'received_by', v_caller, 'note', NULLIF(btrim(COALESCE(p_note, '')), ''), 'source', 'manual_ledger')
  )
  RETURNING * INTO v_row;

  IF p_fee_id IS NOT NULL THEN
    UPDATE public.student_fees
      SET amount_paid = amount_paid + p_amount,
          status = CASE WHEN amount_paid + p_amount >= amount_due THEN 'paid'
                        WHEN amount_paid + p_amount > 0 THEN 'part_paid' ELSE status END
      WHERE id = p_fee_id AND student_id = p_student_id AND school_id = p_school_id;
  ELSE
    UPDATE public.student_fees
      SET amount_paid = amount_paid + p_amount,
          status = CASE WHEN amount_paid + p_amount >= amount_due THEN 'paid'
                        WHEN amount_paid + p_amount > 0 THEN 'part_paid' ELSE status END
      WHERE id = (
        SELECT sf.id FROM public.student_fees sf
        WHERE sf.student_id = p_student_id
          AND sf.school_id = p_school_id
          AND sf.status IN ('unpaid','part_paid')
        ORDER BY sf.created_at, sf.id LIMIT 1
      );
  END IF;

  INSERT INTO public.security_audit_log (actor_user_id, action, detail)
  VALUES (v_caller, 'manual_fee_payment', jsonb_build_object(
    'school_id', p_school_id, 'payment_id', v_row.id,
    'student_id', p_student_id, 'fee_id', p_fee_id,
    'reference', v_row.reference, 'amount', p_amount, 'gateway', p_gateway
  ));

  RETURN v_row;
END;
$function$;

REVOKE ALL ON FUNCTION public.record_manual_fee_payment(uuid, bigint, numeric, text, text, bigint, timestamptz, text)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_manual_fee_payment(uuid, bigint, numeric, text, text, bigint, timestamptz, text)
  TO authenticated;

COMMIT;
