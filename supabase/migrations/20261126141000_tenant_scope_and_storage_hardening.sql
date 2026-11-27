-- Make tenancy self-contained and enforce it on every school-scoped table.
BEGIN;

-- Fresh databases must have the active-membership flag used by the helpers.
ALTER TABLE public.school_memberships
  ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true;
UPDATE public.school_memberships SET is_active = true WHERE is_active IS NULL;
ALTER TABLE public.school_memberships ALTER COLUMN is_active SET DEFAULT true;
ALTER TABLE public.school_memberships ALTER COLUMN is_active SET NOT NULL;

-- Tenant access requires an active membership and an active school. Platform
-- owners continue to manage suspended/closed schools through dedicated RPCs.
CREATE OR REPLACE FUNCTION private.has_school_access(p_school_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT (SELECT auth.uid()) IS NOT NULL
    AND EXISTS (
      SELECT 1 FROM public.schools s
      WHERE s.id = p_school_id AND s.status = 'active'
    )
    AND (
      EXISTS (
        SELECT 1
        FROM public.school_memberships sm
        JOIN public.users u ON u.id = sm.user_id
        WHERE sm.school_id = p_school_id
          AND sm.is_active
          AND u.auth_user_id = (SELECT auth.uid())
      )
      OR EXISTS (
        SELECT 1
        FROM public.schools s
        JOIN public.organization_memberships om ON om.organization_id = s.organization_id
        JOIN public.users u ON u.id = om.user_id
        WHERE s.id = p_school_id
          AND om.is_active
          AND u.auth_user_id = (SELECT auth.uid())
      )
    );
$function$;

-- A restrictive policy is ANDed with every permissive policy, so the many
-- role-based SELECT policies cannot leak rows from another school.
-- Excluded tables are intentionally global: platform membership/invite tables
-- (guarded by SaaS-owner RPCs), the plan catalog, and subject-choice defaults
-- whose existing policies deliberately allow school_id IS NULL.
DO $tenant_scope$
DECLARE
  v_table record;
  v_name text;
  v_excluded text[] := ARRAY[
    'platform_memberships','platform_owner_invites','subscription_plans',
    'subject_choice_groups','subject_choice_group_items'
  ];
BEGIN
  FOREACH v_name IN ARRAY v_excluded LOOP
    EXECUTE format('DROP POLICY IF EXISTS hma_active_school_scope ON public.%I', v_name);
  END LOOP;

  FOR v_table IN
    SELECT c.relname AS table_name
    FROM pg_class c
    JOIN pg_namespace n ON n.oid = c.relnamespace
    JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'school_id' AND NOT a.attisdropped
    WHERE n.nspname = 'public'
      AND c.relkind IN ('r','p')
      AND c.relrowsecurity
      AND c.relname <> ALL (v_excluded)
    ORDER BY c.relname
  LOOP
    EXECUTE format('DROP POLICY IF EXISTS hma_active_school_scope ON public.%I', v_table.table_name);
    EXECUTE format(
      'CREATE POLICY hma_active_school_scope ON public.%I AS RESTRICTIVE FOR ALL TO authenticated '
      'USING (private.has_school_access(school_id)) '
      'WITH CHECK (private.has_school_access(school_id))',
      v_table.table_name
    );
  END LOOP;
END;
$tenant_scope$;

-- These API privileges bypass row policies or allow schema-level changes.
REVOKE TRUNCATE, TRIGGER, REFERENCES ON ALL TABLES IN SCHEMA public
  FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES FOR ROLE postgres IN SCHEMA public
  REVOKE TRUNCATE, TRIGGER, REFERENCES ON TABLES FROM PUBLIC, anon, authenticated;

-- The view is only granted to the service role, but invoker semantics keep it
-- consistent with every other security-sensitive view.
ALTER VIEW public.class_subjects SET (security_invoker = true);
REVOKE ALL ON public.class_subjects FROM PUBLIC, anon;

-- Storage objects are currently readable across tenants by every signed-in
-- user. Scope reads and writes to the school prefix in the object path.
-- Supported layouts: schools/<school_id>/... and <school_id>/...
-- A LATERAL snapshot of objects.name avoids inner/outer alias ambiguity.
DROP POLICY IF EXISTS tenant_assets_read ON storage.objects;
CREATE POLICY tenant_assets_read ON storage.objects
  FOR SELECT TO authenticated
  USING (
    bucket_id = 'tenant-assets'
    AND EXISTS (
      SELECT 1
      FROM (SELECT storage.foldername(objects.name) AS parts) p
      JOIN public.schools s
        ON s.id::text = CASE WHEN p.parts[1] = 'schools' THEN p.parts[2] ELSE p.parts[1] END
      WHERE private.has_school_access(s.id)
    )
  );

DROP POLICY IF EXISTS tenant_assets_write_own ON storage.objects;
CREATE POLICY tenant_assets_write_own ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (
    bucket_id = 'tenant-assets'
    AND EXISTS (
      SELECT 1
      FROM (SELECT storage.foldername(objects.name) AS parts) p
      JOIN public.schools s
        ON s.id::text = CASE WHEN p.parts[1] = 'schools' THEN p.parts[2] ELSE p.parts[1] END
      WHERE private.has_school_access(s.id)
    )
  );

-- Remove temporary probe policies left by validation scripts.
DROP POLICY IF EXISTS temp_storage_probe_select ON storage.objects;
DROP POLICY IF EXISTS temp_storage_probe_delete ON storage.objects;

COMMIT;
