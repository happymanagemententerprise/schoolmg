BEGIN;
-- Additional per-term charges are fixed in naira across all plans.
ALTER TABLE public.school_subscriptions
  ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
  ADD COLUMN IF NOT EXISTS cancellation_reason text;

-- Retain the existing status rules while permitting the cancellation state.
DO $block$
DECLARE c record;
BEGIN
  FOR c IN SELECT conname, pg_get_expr(conbin, conrelid) AS expression
    FROM pg_constraint WHERE conrelid = 'public.school_subscriptions'::regclass
      AND contype = 'c' AND conname ILIKE '%status%'
  LOOP
    IF position('cancelled' IN c.expression) = 0 THEN
      EXECUTE format('ALTER TABLE public.school_subscriptions DROP CONSTRAINT %I', c.conname);
      EXECUTE format('ALTER TABLE public.school_subscriptions ADD CONSTRAINT %I CHECK ((%s) OR status = %L)',
        c.conname, c.expression, 'cancelled');
    END IF;
  END LOOP;
END;
$block$;

CREATE OR REPLACE FUNCTION private.platform_accounting_breakdown_rows()
RETURNS TABLE (
  school_id uuid, school_name text, school_status text,
  student_count bigint, teacher_count bigint, parent_count bigint,
  plan text, subscription_status text, currency text,
  price_per_student_per_term bigint, prepaid_terms smallint, discount_percent smallint,
  teacher_rate bigint, parent_rate bigint, student_net numeric, teacher_net numeric,
  parent_net numeric, cancelled_at timestamptz, cancellation_reason text
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  SELECT a.school_id, a.school_name, a.school_status, a.student_count, a.teacher_count, a.parent_count,
    a.plan, a.subscription_status, a.currency, a.price_per_student_per_term, a.prepaid_terms, a.discount_percent,
    1000::bigint, 1000::bigint, a.estimated_term_amount,
    CASE WHEN a.subscription_status IN ('active', 'past_due') THEN
      a.teacher_count::numeric * 1000 END,
    CASE WHEN a.subscription_status IN ('active', 'past_due') THEN
      a.parent_count::numeric * 1000 END,
    sub.cancelled_at, sub.cancellation_reason
  FROM private.platform_accounting_rows() a
  LEFT JOIN LATERAL (
    SELECT ss.cancelled_at, ss.cancellation_reason FROM public.school_subscriptions ss
    WHERE ss.school_id = a.school_id
    ORDER BY CASE WHEN ss.status IN ('active', 'trialing', 'past_due') THEN 0 ELSE 1 END,
      ss.starts_on DESC NULLS LAST, ss.created_at DESC LIMIT 1
  ) sub ON true;
$function$;
REVOKE ALL ON FUNCTION private.platform_accounting_breakdown_rows() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.platform_accounting_breakdown_rows() TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_accounting_breakdown()
RETURNS TABLE (
  school_id uuid, school_name text, school_status text,
  student_count bigint, teacher_count bigint, parent_count bigint,
  plan text, subscription_status text, currency text,
  price_per_student_per_term bigint, prepaid_terms smallint, discount_percent smallint,
  teacher_rate bigint, parent_rate bigint, student_net numeric, teacher_net numeric,
  parent_net numeric, cancelled_at timestamptz, cancellation_reason text
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $function$
  SELECT * FROM private.platform_accounting_breakdown_rows();
$function$;
REVOKE ALL ON FUNCTION public.platform_accounting_breakdown() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_accounting_breakdown() TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_set_subscription_cancelled(
  p_school_id uuid, p_cancelled boolean, p_reason text DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $function$
DECLARE v_id public.school_subscriptions.id%TYPE; v_status text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.platform_memberships pm
    WHERE pm.auth_user_id = (SELECT auth.uid()) AND pm.platform_role = 'saas_owner' AND pm.is_active)
  THEN RAISE EXCEPTION 'Active SaaS-owner access is required.' USING ERRCODE = '42501'; END IF;
  IF p_cancelled IS NULL OR length(coalesce(p_reason, '')) > 500 THEN
    RAISE EXCEPTION 'Provide a valid action and a reason of at most 500 characters.' USING ERRCODE = '22023';
  END IF;
  SELECT ss.id, ss.status INTO v_id, v_status FROM public.school_subscriptions ss
    WHERE ss.school_id = p_school_id
    ORDER BY CASE WHEN ss.status IN ('active', 'trialing', 'past_due') THEN 0 ELSE 1 END,
      ss.starts_on DESC NULLS LAST, ss.created_at DESC LIMIT 1 FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'No subscription found for this school.'; END IF;
  IF p_cancelled AND v_status NOT IN ('active', 'trialing', 'past_due') THEN
    RAISE EXCEPTION 'Only a current subscription can be cancelled.';
  ELSIF NOT p_cancelled AND v_status <> 'cancelled' THEN
    RAISE EXCEPTION 'Only a cancelled subscription can be reactivated.';
  END IF;
  IF p_cancelled THEN
    UPDATE public.school_subscriptions SET status = 'cancelled', cancelled_at = now(),
      cancellation_reason = nullif(btrim(p_reason), '')
      WHERE school_id = p_school_id AND status IN ('active', 'trialing', 'past_due');
  ELSE
    UPDATE public.school_subscriptions SET status = 'active' WHERE id = v_id;
  END IF;
  RETURN true;
END;
$function$;
REVOKE ALL ON FUNCTION public.platform_set_subscription_cancelled(uuid, boolean, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_set_subscription_cancelled(uuid, boolean, text) TO authenticated;
COMMIT;
