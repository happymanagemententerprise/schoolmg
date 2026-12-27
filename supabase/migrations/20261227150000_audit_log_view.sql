-- Read-only, tenant-scoped audit feed for SaaS owners and school admins.
CREATE OR REPLACE FUNCTION public.audit_log_feed(
  p_actor_user_id bigint DEFAULT NULL,
  p_action text DEFAULT NULL,
  p_school_id uuid DEFAULT NULL,
  p_from date DEFAULT NULL,
  p_to date DEFAULT NULL,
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
  school_id uuid
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_auth_id uuid := auth.uid();
  v_actor_id bigint;
  v_school_id uuid;
  v_is_admin boolean := false;
  v_is_owner boolean := false;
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
  SELECT e.id, e.created_at, e.actor_user_id, actor.name,
         e.target_user_id, target_user.name, e.action, e.detail,
         CASE WHEN e.detail->>'school_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$'
              THEN (e.detail->>'school_id')::uuid ELSE NULL END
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
  ORDER BY e.created_at DESC, e.id DESC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500)
  OFFSET GREATEST(COALESCE(p_offset, 0), 0);
END;
$function$;

REVOKE ALL ON FUNCTION public.audit_log_feed(bigint, text, uuid, date, date, integer, integer)
  FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.audit_log_feed(bigint, text, uuid, date, date, integer, integer)
  TO authenticated;
