-- ============================================================
--  Complete school onboarding
--  - school names are unique per tenant (they were global, which
--    prevented a new school from receiving the standard classes,
--    subjects and session)
--  - onboarding attaches the school to reusable school groups
--  - onboarding seeds the academic year, grading and configuration
-- ============================================================

BEGIN;

-- 1. Per-school uniqueness for shared reference data ------------
DO $ddl$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint
             WHERE conrelid = 'public.sessions'::regclass AND conname = 'sessions_name_key') THEN
    ALTER TABLE public.sessions DROP CONSTRAINT sessions_name_key;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conrelid = 'public.sessions'::regclass AND conname = 'sessions_school_id_name_key') THEN
    ALTER TABLE public.sessions ADD CONSTRAINT sessions_school_id_name_key UNIQUE (school_id, name);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_constraint
             WHERE conrelid = 'public.subjects'::regclass AND conname = 'subjects_name_key') THEN
    ALTER TABLE public.subjects DROP CONSTRAINT subjects_name_key;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conrelid = 'public.subjects'::regclass AND conname = 'subjects_school_id_name_key') THEN
    ALTER TABLE public.subjects ADD CONSTRAINT subjects_school_id_name_key UNIQUE (school_id, name);
  END IF;

  IF EXISTS (SELECT 1 FROM pg_constraint
             WHERE conrelid = 'public.classes'::regclass AND conname = 'classes_class_name_key') THEN
    ALTER TABLE public.classes DROP CONSTRAINT classes_class_name_key;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint
                 WHERE conrelid = 'public.classes'::regclass AND conname = 'classes_school_id_class_name_key') THEN
    ALTER TABLE public.classes ADD CONSTRAINT classes_school_id_class_name_key UNIQUE (school_id, class_name);
  END IF;
END
$ddl$;

-- 2. Owner can list reusable school groups before onboarding ----
CREATE OR REPLACE FUNCTION public.platform_school_groups()
RETURNS TABLE (id uuid, name text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS $function$
  SELECT g.id, g.name
  FROM public.school_groups g
  WHERE EXISTS (
    SELECT 1 FROM public.platform_memberships pm
    WHERE pm.auth_user_id = (SELECT auth.uid())
      AND pm.platform_role = 'saas_owner' AND pm.is_active
  )
  ORDER BY g.name
$function$;
REVOKE ALL ON FUNCTION public.platform_school_groups() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_school_groups() TO authenticated;

-- 3. Replace onboarding RPC ------------------------------------
DROP FUNCTION IF EXISTS public.platform_onboard_school(
  text, text, text, text, text, smallint, smallint, text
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
  p_group_names text[] DEFAULT ARRAY[]::text[]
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
  v_plan public.subscription_plans%ROWTYPE;
  v_email text := lower(btrim(p_admin_email));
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

  IF EXISTS (SELECT 1 FROM public.users u WHERE lower(btrim(u.email)) = v_email) THEN
    RAISE EXCEPTION 'An account profile already exists for this email. Use another administrator email.'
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

  -- The users_role_check constraint requires the lowercase role value.
  INSERT INTO public.users (name, email, role, auth_user_id, school_id)
  VALUES (btrim(p_admin_name), v_email, 'admin', NULL, v_school_id)
  RETURNING id INTO v_admin_id;

  INSERT INTO public.organization_memberships (organization_id, user_id, role, is_active)
  VALUES (v_org_id, v_admin_id, 'owner', true);

  INSERT INTO public.school_memberships (school_id, user_id, role)
  VALUES (v_school_id, v_admin_id, 'admin');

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
  text, text, text, text, text, smallint, smallint, text, text[]
) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_onboard_school(
  text, text, text, text, text, smallint, smallint, text, text[]
) TO authenticated;

COMMIT;
