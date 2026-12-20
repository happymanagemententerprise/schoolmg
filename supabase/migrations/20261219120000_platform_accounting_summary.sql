-- School-level accounting estimates for the SaaS owner console.
-- Counts are active students and distinct active teacher/parent memberships.
CREATE OR REPLACE FUNCTION private.platform_accounting_rows()
RETURNS TABLE (
  school_id uuid, school_name text, school_status text,
  student_count bigint, teacher_count bigint, parent_count bigint,
  plan text, subscription_status text, currency text,
  price_per_student_per_term bigint, prepaid_terms smallint, discount_percent smallint,
  estimated_term_amount numeric, estimated_prepaid_amount numeric
)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  SELECT s.id, s.name, s.status, counts.students, members.teachers, members.parents,
    COALESCE(p.name, sub.plan_code), sub.status, p.currency,
    sub.price_per_student_per_term, sub.prepaid_terms, sub.discount_percent,
    CASE WHEN sub.status IN ('active', 'past_due') AND sub.price_per_student_per_term IS NOT NULL
              AND p.currency IS NOT NULL THEN
      round(counts.students::numeric * sub.price_per_student_per_term *
        (1 - coalesce(sub.discount_percent, 0)::numeric / 100), 2) END,
    CASE WHEN sub.status IN ('active', 'past_due') AND sub.price_per_student_per_term IS NOT NULL
              AND p.currency IS NOT NULL THEN
      round(counts.students::numeric * sub.price_per_student_per_term *
        (1 - coalesce(sub.discount_percent, 0)::numeric / 100) * coalesce(sub.prepaid_terms, 1), 2) END
  FROM public.schools s
  CROSS JOIN LATERAL (
    SELECT count(*)::bigint AS students FROM public.students st
    WHERE st.school_id = s.id AND st.status = 'active'
  ) counts
  CROSS JOIN LATERAL (
    SELECT count(DISTINCT sm.user_id) FILTER (WHERE sm.role = 'teacher')::bigint AS teachers,
           count(DISTINCT sm.user_id) FILTER (WHERE sm.role = 'parent')::bigint AS parents
    FROM public.school_memberships sm WHERE sm.school_id = s.id AND sm.is_active
  ) members
  LEFT JOIN LATERAL (
    SELECT ss.plan_code, ss.status, ss.price_per_student_per_term, ss.prepaid_terms, ss.discount_percent
    FROM public.school_subscriptions ss WHERE ss.school_id = s.id
    ORDER BY CASE WHEN ss.status IN ('active', 'trialing', 'past_due') THEN 0 ELSE 1 END,
      ss.starts_on DESC NULLS LAST, ss.created_at DESC LIMIT 1
  ) sub ON true
  LEFT JOIN public.subscription_plans p ON p.code = sub.plan_code
  WHERE EXISTS (
    SELECT 1 FROM public.platform_memberships pm
    WHERE pm.auth_user_id = (SELECT auth.uid()) AND pm.platform_role = 'saas_owner' AND pm.is_active
  );
$function$;
REVOKE ALL ON FUNCTION private.platform_accounting_rows() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION private.platform_accounting_rows() TO authenticated;

CREATE OR REPLACE FUNCTION public.platform_accounting_summary()
RETURNS TABLE (
  school_id uuid, school_name text, school_status text,
  student_count bigint, teacher_count bigint, parent_count bigint,
  plan text, subscription_status text, currency text,
  price_per_student_per_term bigint, prepaid_terms smallint, discount_percent smallint,
  estimated_term_amount numeric, estimated_prepaid_amount numeric
)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = '' AS $function$
  SELECT * FROM private.platform_accounting_rows();
$function$;
REVOKE ALL ON FUNCTION public.platform_accounting_summary() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.platform_accounting_summary() TO authenticated;
