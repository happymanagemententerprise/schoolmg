BEGIN;

-- Full school administrators may assign the existing read-only tiers,
-- including the School Owner activity view. Full Administrator accounts
-- remain reserved for the SaaS owner.
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_admin_tier_check;
ALTER TABLE public.users ADD CONSTRAINT users_admin_tier_check
  CHECK (admin_tier IN ('principal','vice_principal','school_owner'));

CREATE OR REPLACE FUNCTION public.admin_update_user(p_user_id bigint, p_patch jsonb)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_caller_auth uuid := (SELECT auth.uid());
  v_actor_id bigint;
  v_target public.users%ROWTYPE;
  v_platform_owner boolean := false;
  v_school_admin boolean := false;
  v_allowed text[] := ARRAY[
    'name','phone','initials','tone','is_mentor','mentor_subject','mentor_bio',
    'role','staff_role','admin_tier','custom_title','custom_features'
  ];
BEGIN
  IF v_caller_auth IS NULL THEN
    RAISE EXCEPTION 'authentication required' USING ERRCODE = '42501';
  END IF;

  SELECT id INTO v_actor_id FROM public.users WHERE auth_user_id = v_caller_auth;
  SELECT EXISTS (
    SELECT 1 FROM public.platform_memberships pm
    WHERE pm.auth_user_id = v_caller_auth AND pm.platform_role = 'saas_owner' AND pm.is_active
  ) INTO v_platform_owner;
  SELECT * INTO v_target FROM public.users WHERE id = p_user_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'user not found' USING ERRCODE = 'P0002'; END IF;

  SELECT EXISTS (
    SELECT 1 FROM public.school_memberships sm
    JOIN public.users caller ON caller.id = sm.user_id
    WHERE sm.user_id = v_actor_id AND sm.school_id = v_target.school_id
      AND sm.is_active AND sm.role = 'admin' AND caller.role = 'admin'
      AND caller.admin_tier IS NULL
  ) INTO v_school_admin;

  IF NOT v_platform_owner AND NOT v_school_admin THEN
    RAISE EXCEPTION 'full administrator access to this school is required' USING ERRCODE = '42501';
  END IF;
  IF v_actor_id = v_target.id AND (
    p_patch ? 'role' OR p_patch ? 'staff_role' OR p_patch ? 'admin_tier'
  ) THEN
    RAISE EXCEPTION 'privilege changes to your own account are not allowed' USING ERRCODE = '42501';
  END IF;
  IF p_patch IS NULL OR jsonb_typeof(p_patch) <> 'object' OR EXISTS (
    SELECT 1 FROM jsonb_object_keys(p_patch) AS k(key) WHERE k.key <> ALL(v_allowed)
  ) THEN
    RAISE EXCEPTION 'unsupported user fields' USING ERRCODE = '22023';
  END IF;
  IF p_patch ? 'role' AND p_patch->>'role' NOT IN (
    'admin','teacher','student','parent','security_guard','hostel_staff','bursar','librarian','custom_staff'
  ) THEN RAISE EXCEPTION 'invalid role' USING ERRCODE = '22023'; END IF;
  IF p_patch ? 'staff_role' AND p_patch->>'staff_role' IS NOT NULL AND p_patch->>'staff_role' NOT IN (
    'Class Teacher','Subject Teacher','HOD'
  ) THEN RAISE EXCEPTION 'invalid staff role' USING ERRCODE = '22023'; END IF;
  IF p_patch ? 'admin_tier' AND p_patch->>'admin_tier' IS NOT NULL AND p_patch->>'admin_tier' NOT IN (
    'principal','vice_principal','school_owner'
  ) THEN RAISE EXCEPTION 'invalid administrator tier' USING ERRCODE = '22023'; END IF;
  IF p_patch ? 'admin_tier' AND p_patch->>'admin_tier' IS NOT NULL
     AND COALESCE(p_patch->>'role', v_target.role) <> 'admin' THEN
    RAISE EXCEPTION 'administrator tier requires the admin role' USING ERRCODE = '22023';
  END IF;
  IF NOT v_platform_owner AND (
    (p_patch ? 'role' AND p_patch->>'role' = 'admin' AND COALESCE(p_patch->>'admin_tier','') = '')
    OR (p_patch ? 'admin_tier' AND p_patch->>'admin_tier' IS NULL AND v_target.admin_tier IS NULL)
  ) THEN
    RAISE EXCEPTION 'only a SaaS owner can grant full administrator access' USING ERRCODE = '42501';
  END IF;

  UPDATE public.users SET
    name = CASE WHEN p_patch ? 'name' THEN p_patch->>'name' ELSE name END,
    phone = CASE WHEN p_patch ? 'phone' THEN p_patch->>'phone' ELSE phone END,
    initials = CASE WHEN p_patch ? 'initials' THEN p_patch->>'initials' ELSE initials END,
    tone = CASE WHEN p_patch ? 'tone' THEN p_patch->>'tone' ELSE tone END,
    is_mentor = CASE WHEN p_patch ? 'is_mentor' THEN (p_patch->>'is_mentor')::boolean ELSE is_mentor END,
    mentor_subject = CASE WHEN p_patch ? 'mentor_subject' THEN p_patch->>'mentor_subject' ELSE mentor_subject END,
    mentor_bio = CASE WHEN p_patch ? 'mentor_bio' THEN p_patch->>'mentor_bio' ELSE mentor_bio END,
    role = CASE WHEN p_patch ? 'role' THEN p_patch->>'role' ELSE role END,
    staff_role = CASE WHEN p_patch ? 'staff_role' THEN p_patch->>'staff_role' ELSE staff_role END,
    admin_tier = CASE WHEN p_patch ? 'admin_tier' THEN p_patch->>'admin_tier'
      WHEN p_patch ? 'role' AND p_patch->>'role' <> 'admin' THEN NULL ELSE admin_tier END,
    custom_title = CASE WHEN p_patch ? 'custom_title' THEN p_patch->>'custom_title' ELSE custom_title END,
    custom_features = CASE WHEN p_patch ? 'custom_features' THEN p_patch->'custom_features' ELSE custom_features END
  WHERE id = p_user_id;

  INSERT INTO public.security_audit_log(actor_user_id, actor_auth_id, target_user_id, action, detail)
  VALUES (v_actor_id, v_caller_auth, p_user_id, 'admin_update_user',
    jsonb_build_object('patch', p_patch, 'platform_owner', v_platform_owner));
END;
$function$;
REVOKE ALL ON FUNCTION public.admin_update_user(bigint, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.admin_update_user(bigint, jsonb) TO authenticated;

-- The School Owner role is observational. API role checks hide write routes,
-- and this trigger also blocks direct authenticated table writes that could
-- otherwise pass broad legacy administrator RLS policies.
CREATE OR REPLACE FUNCTION private.reject_school_owner_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_tier text;
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;
  SELECT u.admin_tier INTO v_tier
  FROM public.users u
  WHERE u.auth_user_id = (SELECT auth.uid());
  IF v_tier = 'school_owner' THEN
    RAISE EXCEPTION 'School Owner accounts are read only.' USING ERRCODE = '42501';
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$function$;
REVOKE ALL ON FUNCTION private.reject_school_owner_write() FROM PUBLIC, anon, authenticated;

DO $block$
DECLARE
  table_row record;
BEGIN
  FOR table_row IN
    SELECT n.nspname AS schemaname, c.relname AS tablename
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r','p')
      AND NOT c.relispartition
      AND c.relname <> 'security_audit_log'
  LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS school_owner_read_only ON %I.%I', table_row.schemaname, table_row.tablename);
    EXECUTE format(
      'CREATE TRIGGER school_owner_read_only BEFORE INSERT OR UPDATE OR DELETE ON %I.%I FOR EACH ROW EXECUTE FUNCTION private.reject_school_owner_write()',
      table_row.schemaname, table_row.tablename
    );
  END LOOP;
END;
$block$;

COMMIT;
