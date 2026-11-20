-- Make the school-admin invite path reproducible on a fresh environment.
--
-- Two production defects blocked inviting an admin for an already-onboarded
-- school:
--   1. school_subscriptions.prepaid_terms only allowed (1, 2, 6) while the
--      onboarding RPC and owner UI offer (1, 2, 3).
--   2. The GoTrue invite trigger runs as supabase_auth_admin and was rejected
--      by public.prevent_self_role_or_auth_link_change() when it linked the
--      Auth user to the matching public.users profile.
--
-- Both blocks are idempotent: re-running them is a no-op.

BEGIN;

-- 1) Align prepaid_terms with the UI, while preserving legacy 6-term rows.
DO $migration$
DECLARE
  v_constraint_name text;
  v_definition      text;
BEGIN
  SELECT conname, pg_get_constraintdef(oid)
    INTO v_constraint_name, v_definition
  FROM pg_constraint
  WHERE conrelid = 'public.school_subscriptions'::regclass
    AND contype = 'c'
    AND pg_get_constraintdef(oid) ILIKE '%prepaid_terms%'
  ORDER BY conname
  LIMIT 1;

  IF v_constraint_name IS NULL THEN
    RAISE NOTICE 'No prepaid_terms CHECK constraint found; nothing changed.';
  ELSIF v_definition ILIKE '%1,2,3,6%' OR v_definition ILIKE '%1, 2, 3, 6%' THEN
    RAISE NOTICE 'prepaid_terms constraint already allows 1, 2, 3, 6.';
  ELSE
    RAISE NOTICE 'Replacing % (was: %)', v_constraint_name, v_definition;
    EXECUTE format(
      'ALTER TABLE public.school_subscriptions DROP CONSTRAINT %I',
      v_constraint_name
    );
    ALTER TABLE public.school_subscriptions
      ADD CONSTRAINT school_subscriptions_prepaid_terms_check
      CHECK (prepaid_terms IN (1, 2, 3, 6));
  END IF;
END
$migration$;

-- 2) Allow only the GoTrue/auth trigger role to bypass the role/Auth-mapping
--    guard. All administrator and service_role checks stay intact for every
--    other session.
DO $migration$
DECLARE
  v_definition text;
  v_patched    text;
BEGIN
  SELECT pg_get_functiondef(p.oid)
    INTO v_definition
  FROM pg_proc p
  WHERE p.pronamespace = 'public'::regnamespace
    AND p.proname = 'prevent_self_role_or_auth_link_change'
    AND p.prokind = 'f'
  ORDER BY p.oid
  LIMIT 1;

  IF v_definition IS NULL THEN
    RAISE NOTICE 'public.prevent_self_role_or_auth_link_change() not found; inspect the invite trigger manually.';
    RETURN;
  END IF;

  IF v_definition ILIKE '%supabase_auth_admin%' THEN
    RAISE NOTICE 'Auth-link guard already allows supabase_auth_admin.';
    RETURN;
  END IF;

  v_patched := regexp_replace(
    v_definition,
    '(\yBEGIN\y)',
    '\1' || E'\n  -- GoTrue invite/auth trigger runs under this DB role.\n  IF session_user = ''supabase_auth_admin'' THEN\n    RETURN NEW;\n  END IF;',
    1
  );

  IF v_patched = v_definition THEN
    RAISE EXCEPTION 'Could not locate BEGIN in prevent_self_role_or_auth_link_change(); patch the function body manually.';
  END IF;

  EXECUTE v_patched;
  RAISE NOTICE 'Patched public.prevent_self_role_or_auth_link_change() for supabase_auth_admin.';
END
$migration$;

COMMIT;
