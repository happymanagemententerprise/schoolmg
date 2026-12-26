-- School Owner vs School Group Owner accounts set during SaaS onboarding.
--
-- A School Owner owns one school (read-only School activity view). A School
-- Group Owner owns the organization across every school in it (read-only
-- group overview). Both accounts are created by platform_onboard_school and
-- cannot be assigned from the school Administrator's Add person form.
--
-- The existing first school administrator account (full admin) is kept.

BEGIN;

-- 1. New read-only admin tier ----------------------------------------------
ALTER TABLE public.users DROP CONSTRAINT IF EXISTS users_admin_tier_check;
ALTER TABLE public.users ADD CONSTRAINT users_admin_tier_check
  CHECK (admin_tier IN ('principal','vice_principal','school_owner','school_group_owner'));

-- School administrators may only assign Principal / Vice Principal tiers;
-- owner tiers are provisioned by the SaaS-owner onboarding RPC.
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
    RAISE EXCEPTION 'full school administrator access to this school is required' USING ERRCODE = '42501';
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
    'principal','vice_principal'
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
  IF NOT v_platform_owner AND v_target.admin_tier IN ('school_owner','school_group_owner') AND (
    p_patch ? 'role' OR p_patch ? 'admin_tier'
  ) THEN
    RAISE EXCEPTION 'owner accounts are created during onboarding only' USING ERRCODE = '42501';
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

-- 2. Both owner tiers are read-only ----------------------------------------
CREATE OR REPLACE FUNCTION private.enforce_school_tier_writes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_uid  uuid := (SELECT auth.uid());
  v_tier text;
BEGIN
  IF v_uid IS NULL OR current_user IS DISTINCT FROM session_user THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;

  SELECT u.admin_tier INTO v_tier
  FROM public.users u
  WHERE u.auth_user_id = v_uid;

  IF v_tier IS NULL THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
  END IF;

  IF v_tier IN ('school_owner', 'school_group_owner') THEN
    RAISE EXCEPTION 'School Owner and School Group Owner accounts are read only.' USING ERRCODE = '42501';
  END IF;

  IF TG_TABLE_NAME IN (
    'users', 'school_memberships', 'organization_memberships', 'platform_memberships'
  ) THEN
    RAISE EXCEPTION 'Only a full school administrator can change users or memberships.'
      USING ERRCODE = '42501';
  END IF;

  IF TG_TABLE_NAME = 'approval_requests' THEN
    IF TG_OP = 'INSERT'
       AND v_tier = 'vice_principal'
       AND NEW.school_id IS NOT NULL
       AND COALESCE(NEW.status, 'pending') = 'pending'
       AND NEW.requested_by = public.public_user_id()
       AND NEW.decided_by IS NULL
       AND NEW.decision_note IS NULL
       AND NEW.decided_at IS NULL
    THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'Approval requests can only be submitted by a Vice Principal and decided through principal_decide_request().'
      USING ERRCODE = '42501';
  END IF;

  IF v_tier = 'vice_principal' AND TG_TABLE_NAME IN ('sessions', 'terms') THEN
    IF TG_OP <> 'UPDATE' THEN
      RAISE EXCEPTION 'Vice Principals cannot create or remove sessions or terms.'
        USING ERRCODE = '42501';
    END IF;
    IF TG_TABLE_NAME = 'sessions' AND (
         NEW.is_current IS DISTINCT FROM OLD.is_current
      OR NEW.upload_open IS DISTINCT FROM OLD.upload_open
    ) THEN
      RAISE EXCEPTION 'Vice Principals must submit session changes for Principal approval.'
        USING ERRCODE = '42501';
    END IF;
    IF TG_TABLE_NAME = 'terms' AND (
         NEW.is_current IS DISTINCT FROM OLD.is_current
      OR NEW.results_published IS DISTINCT FROM OLD.results_published
      OR NEW.midterm_published IS DISTINCT FROM OLD.midterm_published
      OR NEW.ca_published IS DISTINCT FROM OLD.ca_published
    ) THEN
      RAISE EXCEPTION 'Vice Principals must submit term publish or activation changes for Principal approval.'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN RETURN OLD; ELSE RETURN NEW; END IF;
END;
$function$;
REVOKE ALL ON FUNCTION private.enforce_school_tier_writes() FROM PUBLIC, anon, authenticated;

COMMENT ON FUNCTION private.enforce_school_tier_writes() IS
  'Blocks interactive writes by School Owner and School Group Owner and restricts Principal/Vice Principal user, membership, approval-decision and (VP) session/term writes.';

-- 3. Provision owner accounts during school onboarding ----------------------
DROP FUNCTION IF EXISTS public.platform_onboard_school(
  text, text, text, text, text, smallint, smallint, text, text[]
);

CREATE OR REPLACE FUNCTION public.platform_onboard_school(
  p_organization_name text,
  p_school_name text,
  p_admin_name text,
  p_admin_email text,
  p_plan_code text,
  p_prepaid_terms smallint DEFAULT 1,
  p_discount_percent smallint DEFAULT 0,
  p_primary_color text DEFAULT NULL,
  p_group_names text[] DEFAULT ARRAY[]::text[],
  p_school_owner_name text DEFAULT NULL,
  p_school_owner_email text DEFAULT NULL,
  p_group_owner_name text DEFAULT NULL,
  p_group_owner_email text DEFAULT NULL
)
RETURNS TABLE (
  organization_id uuid,
  school_id uuid,
  admin_profile_id bigint,
  plan_price bigint
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_org_id uuid;
  v_school_id uuid;
  v_admin_id bigint;
  v_session_id bigint;
  v_school_owner_id bigint;
  v_group_owner_id bigint;
  v_plan public.subscription_plans%ROWTYPE;
  v_email text := lower(btrim(p_admin_email));
  v_school_owner_email text := lower(btrim(p_school_owner_email));
  v_group_owner_email text := lower(btrim(p_group_owner_email));
  v_color text := NULL;
  v_year integer;
  v_session_name text;
  v_current_term text;
  v_group_names text[];
  v_group_name text;
  v_components jsonb := '[
    {"key":"ca1","label":"CA 1","max":20},
    {"key":"ca2","label":"CA 2","max":20},
    {"key":"exam","label":"Exam","max":60}
  ]'::jsonb;
BEGIN
  IF (SELECT auth.uid()) IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.platform_memberships pm
    WHERE pm.auth_user_id = (SELECT auth.uid())
      AND pm.platform_role = 'saas_owner' AND pm.is_active
  ) THEN
    RAISE EXCEPTION 'Active SaaS-owner access is required.' USING ERRCODE = '42501';
  END IF;

  IF length(btrim(p_organization_name)) NOT BETWEEN 2 AND 120
    OR length(btrim(p_school_name)) NOT BETWEEN 2 AND 120
    OR length(btrim(p_admin_name)) NOT BETWEEN 2 AND 120
    OR v_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
    OR p_prepaid_terms NOT BETWEEN 1 AND 3
    OR p_discount_percent NOT BETWEEN 0 AND 100
    OR coalesce(cardinality(p_group_names), 0) > 30
  THEN
    RAISE EXCEPTION 'Check the organization, school, administrator, email, group and prepaid values.'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM unnest(coalesce(p_group_names, ARRAY[]::text[])) AS g(name)
    WHERE btrim(g.name) <> '' AND length(btrim(g.name)) NOT BETWEEN 2 AND 100
  ) THEN
    RAISE EXCEPTION 'Group names must be between 2 and 100 characters.' USING ERRCODE = '22023';
  END IF;

  IF p_primary_color IS NOT NULL THEN
    v_color := btrim(p_primary_color);
    IF v_color !~ '^#[0-9a-fA-F]{3}$' AND v_color !~ '^#[0-9a-fA-F]{6}$' THEN
      RAISE EXCEPTION 'primary_color must be a hex color (#RGB or #RRGGBB).'
        USING ERRCODE = '22023';
    END IF;
  END IF;

  IF (coalesce(v_school_owner_email, '') <> '') <> (coalesce(btrim(p_school_owner_name), '') <> '')
     OR (coalesce(v_group_owner_email, '') <> '') <> (coalesce(btrim(p_group_owner_name), '') <> '')
     OR (v_school_owner_email IS NOT NULL AND v_school_owner_email <> ''
         AND (coalesce(length(btrim(p_school_owner_name)), 0) NOT BETWEEN 2 AND 120
              OR v_school_owner_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'))
     OR (v_group_owner_email IS NOT NULL AND v_group_owner_email <> ''
         AND (coalesce(length(btrim(p_group_owner_name)), 0) NOT BETWEEN 2 AND 120
              OR v_group_owner_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'))
  THEN
    RAISE EXCEPTION 'Enter both the name and email, or leave both blank, for the School Owner and School Group Owner.'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT 1 FROM unnest(ARRAY[v_email, v_school_owner_email, v_group_owner_email]) AS e(email)
    WHERE email IS NOT NULL AND email <> ''
    GROUP BY email HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Administrator, School Owner and School Group Owner need distinct email addresses.'
      USING ERRCODE = '23505';
  END IF;

  IF EXISTS (SELECT 1 FROM public.users u
             WHERE lower(btrim(u.email)) IN (v_email, v_school_owner_email, v_group_owner_email)) THEN
    RAISE EXCEPTION 'An account profile already exists for one of these emails. Use another address.'
      USING ERRCODE = '23505';
  END IF;

  SELECT * INTO v_plan FROM public.subscription_plans p
  WHERE p.code = btrim(p_plan_code) AND p.is_available FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Choose an available subscription plan.' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.organizations (name)
  VALUES (btrim(p_organization_name)) RETURNING id INTO v_org_id;

  INSERT INTO public.schools (organization_id, name, status, primary_color)
  VALUES (v_org_id, btrim(p_school_name), 'active', v_color)
  RETURNING id INTO v_school_id;

  -- Full school administrator (day-to-day operations).
  INSERT INTO public.users (name, email, role, admin_tier, auth_user_id, school_id)
  VALUES (btrim(p_admin_name), v_email, 'admin', NULL, NULL, v_school_id)
  RETURNING id INTO v_admin_id;

  INSERT INTO public.organization_memberships (organization_id, user_id, role, is_active)
  VALUES (v_org_id, v_admin_id, 'owner', true);

  INSERT INTO public.school_memberships (school_id, user_id, role)
  VALUES (v_school_id, v_admin_id, 'admin');

  -- School Owner: read-only activity for this school only.
  IF v_school_owner_email IS NOT NULL AND v_school_owner_email <> '' THEN
    INSERT INTO public.users (name, email, role, admin_tier, auth_user_id, school_id)
    VALUES (btrim(p_school_owner_name), v_school_owner_email, 'admin', 'school_owner', NULL, v_school_id)
    RETURNING id INTO v_school_owner_id;

    INSERT INTO public.school_memberships (school_id, user_id, role)
    VALUES (v_school_id, v_school_owner_id, 'admin');
  END IF;

  -- School Group Owner: read-only across every school in the organization.
  IF v_group_owner_email IS NOT NULL AND v_group_owner_email <> '' THEN
    INSERT INTO public.users (name, email, role, admin_tier, auth_user_id, school_id)
    VALUES (btrim(p_group_owner_name), v_group_owner_email, 'admin', 'school_group_owner', NULL, v_school_id)
    RETURNING id INTO v_group_owner_id;

    INSERT INTO public.organization_memberships (organization_id, user_id, role, is_active)
    VALUES (v_org_id, v_group_owner_id, 'owner', true);

    INSERT INTO public.school_memberships (school_id, user_id, role)
    VALUES (v_school_id, v_group_owner_id, 'admin');
  END IF;

  INSERT INTO public.school_subscriptions (
    school_id, plan_code, status, starts_on,
    prepaid_terms, discount_percent, price_per_student_per_term
  ) VALUES (
    v_school_id, v_plan.code, 'active', current_date,
    p_prepaid_terms, p_discount_percent, v_plan.price_per_student_per_term
  );

  -- Reusable groups; existing names are joined, not duplicated.
  SELECT COALESCE(array_agg(DISTINCT btrim(n)), ARRAY[]::text[]) INTO v_group_names
  FROM unnest(coalesce(p_group_names, ARRAY[]::text[])) AS items(n)
  WHERE btrim(n) <> '';
  FOREACH v_group_name IN ARRAY v_group_names LOOP
    INSERT INTO public.school_groups (name) VALUES (v_group_name)
    ON CONFLICT ((lower(btrim(name)))) DO NOTHING;
    INSERT INTO public.school_group_memberships (school_id, group_id)
    SELECT v_school_id, id FROM public.school_groups
    WHERE lower(btrim(name)) = lower(v_group_name)
    ON CONFLICT DO NOTHING;
  END LOOP;

  -- Academic session and terms for the current school year.
  v_year := CASE WHEN extract(month from current_date) >= 8
    THEN extract(year from current_date)::integer
    ELSE extract(year from current_date)::integer - 1 END;
  v_session_name := v_year::text || ' / ' || (v_year + 1)::text;
  v_current_term := CASE
    WHEN current_date BETWEEN make_date(v_year, 9, 1) AND make_date(v_year, 12, 20) THEN '1st Term'
    WHEN current_date BETWEEN make_date(v_year + 1, 1, 8) AND make_date(v_year + 1, 4, 10) THEN '2nd Term'
    WHEN current_date BETWEEN make_date(v_year + 1, 4, 25) AND make_date(v_year + 1, 7, 20) THEN '3rd Term'
    WHEN extract(month from current_date) BETWEEN 1 AND 4 THEN '2nd Term'
    ELSE '3rd Term'
  END;

  INSERT INTO public.sessions (school_id, name, is_current, upload_open, midterm_break)
  VALUES (v_school_id, v_session_name, true,
          '{"test":false,"exam":true}'::jsonb, '{}'::jsonb)
  RETURNING id INTO v_session_id;

  INSERT INTO public.terms (school_id, session_id, name, is_current, start_date, end_date)
  VALUES
    (v_school_id, v_session_id, '1st Term', v_current_term = '1st Term', make_date(v_year, 9, 1), make_date(v_year, 12, 20)),
    (v_school_id, v_session_id, '2nd Term', v_current_term = '2nd Term', make_date(v_year + 1, 1, 8), make_date(v_year + 1, 4, 10)),
    (v_school_id, v_session_id, '3rd Term', v_current_term = '3rd Term', make_date(v_year + 1, 4, 25), make_date(v_year + 1, 7, 20));

  -- Standard Nigerian secondary school classes.
  INSERT INTO public.classes (school_id, class_name, level, stream, year, selection_mode)
  VALUES
    (v_school_id, 'Grade 7',  'JSS', NULL, 7, 'chain'),
    (v_school_id, 'Grade 8',  'JSS', NULL, 8, 'chain'),
    (v_school_id, 'Grade 9',  'JSS', NULL, 9, 'chain'),
    (v_school_id, 'Grade 10 Pool',       'SS', NULL,         10, 'pool'),
    (v_school_id, 'Grade 10 Science',    'SS', 'Science',    10, 'chain'),
    (v_school_id, 'Grade 10 Commercial', 'SS', 'Commercial', 10, 'chain'),
    (v_school_id, 'Grade 10 Arts',       'SS', 'Arts',       10, 'chain'),
    (v_school_id, 'Grade 11 Science',    'SS', 'Science',    11, 'chain'),
    (v_school_id, 'Grade 11 Commercial', 'SS', 'Commercial', 11, 'chain'),
    (v_school_id, 'Grade 11 Arts',       'SS', 'Arts',       11, 'chain'),
    (v_school_id, 'Grade 12 Science',    'SS', 'Science',    12, 'graduate'),
    (v_school_id, 'Grade 12 Commercial', 'SS', 'Commercial', 12, 'graduate'),
    (v_school_id, 'Grade 12 Arts',       'SS', 'Arts',       12, 'graduate');

  -- Standard curriculum subjects.
  INSERT INTO public.subjects (school_id, name, code, is_core, level, group_name, color)
  SELECT v_school_id, s.name, s.code, s.is_core, s.level, s.group_name, s.color
  FROM (VALUES
    ('English Studies',                 'ENG', true,  'BOTH', 'General',    'blue'),
    ('Mathematics',                     'MAT', true,  'BOTH', 'General',    'green'),
    ('Nigerian History',                'NHI', false, 'BOTH', 'General',    'coral'),
    ('Yoruba',                          'YOR', false, 'BOTH', 'General',    'yellow'),
    ('Hausa',                           'HAU', false, 'BOTH', 'General',    'coral'),
    ('Igbo',                            'IGB', false, 'BOTH', 'General',    'green'),
    ('Christian Religious Studies',     'CRS', false, 'BOTH', 'General',    'blue'),
    ('Islamic Studies',                 'ISL', false, 'BOTH', 'General',    'green'),
    ('Intermediate Science',            'ISC', false, 'JSS',  'General',    'coral'),
    ('Social and Citizenship Studies',  'SOC', false, 'JSS',  'General',    'blue'),
    ('Digital Technologies',            'DGT', false, 'JSS',  'General',    'yellow'),
    ('Physical & Health Education',     'PHE', false, 'JSS',  'General',    'green'),
    ('Cultural & Creative Arts',        'CCA', false, 'JSS',  'General',    'coral'),
    ('Business Studies',                'BUS', false, 'JSS',  'General',    'yellow'),
    ('Physics',                         'PHY', false, 'SS',   'Science',    'blue'),
    ('Chemistry',                       'CHM', false, 'SS',   'Science',    'coral'),
    ('Biology',                         'BIO', false, 'SS',   'Science',    'green'),
    ('Further Mathematics',             'FUR', false, 'SS',   'Science',    'yellow'),
    ('Agricultural Science',            'AGR', false, 'SS',   'Science',    'green'),
    ('Technical Drawing',               'TEC', false, 'SS',   'Science',    'blue'),
    ('Geography',                       'GEO', false, 'SS',   'Science',    'coral'),
    ('Foods & Nutrition',               'FNS', false, 'SS',   'Science',    'yellow'),
    ('Health Education',                'HEL', false, 'SS',   'Science',    'green'),
    ('Financial Accounting',            'ACC', false, 'SS',   'Commercial', 'blue'),
    ('Commerce',                        'COM', false, 'SS',   'Commercial', 'coral'),
    ('Economics',                       'ECO', false, 'SS',   'Commercial', 'green'),
    ('Marketing',                       'MKT', false, 'SS',   'Commercial', 'yellow'),
    ('Office Practice',                 'OFF', false, 'SS',   'Commercial', 'blue'),
    ('Literature-in-English',           'LIT', false, 'SS',   'Arts',       'coral'),
    ('Government',                      'GOV', false, 'SS',   'Arts',       'blue'),
    ('Visual Arts',                     'VAS', false, 'SS',   'Arts',       'green'),
    ('Music',                           'MUS', false, 'SS',   'Arts',       'yellow'),
    ('French',                          'FRE', false, 'SS',   'Arts',       'blue'),
    ('Arabic',                          'ARA', false, 'SS',   'Arts',       'coral')
  ) AS s(name, code, is_core, level, group_name, color);

  -- Grading and school configuration defaults.
  INSERT INTO public.grading_structures (school_id, school_level, components, is_active)
  VALUES
    (v_school_id, 'JSS', v_components, true),
    (v_school_id, 'SSS', v_components, true)
  ON CONFLICT ON CONSTRAINT grading_structures_school_id_school_level_key DO NOTHING;

  INSERT INTO public.school_configuration (school_id, id, configuration)
  VALUES (v_school_id, 1, '{
    "gradingScale": [
      {"label":"A","min":80}, {"label":"B","min":70}, {"label":"C","min":60},
      {"label":"D","min":50}, {"label":"F","min":0}
    ],
    "feeItems": []
  }'::jsonb)
  ON CONFLICT ON CONSTRAINT school_configuration_pkey DO NOTHING;

  RETURN QUERY SELECT v_org_id, v_school_id, v_admin_id,
    v_plan.price_per_student_per_term;
END;
$function$;

REVOKE ALL ON FUNCTION public.platform_onboard_school(
  text, text, text, text, text, smallint, smallint, text, text[], text, text, text, text
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_onboard_school(
  text, text, text, text, text, smallint, smallint, text, text[], text, text, text, text
) TO authenticated;

COMMIT;
