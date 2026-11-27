-- ============================================================
--  SaaS-owner onboarding — Premium add-ons for a Standard tier
--
--  The owner can attach up to two Premium feature flags to the new school.
--  schools.enabled_features is already merged with the plan by
--  private.school_has_feature(), public.school_entitlements and
--  public.school_feature_flags(), so these flags become real entitlements.
--
--  The entitlement-marker trigger must keep refusing browser writes, so this
--  migration gives the definer RPC a private, transaction-scoped marker that
--  a client cannot set through PostgREST.
-- ============================================================

BEGIN;

-- Private marker: only SECURITY DEFINER code owned by the schema owner can
-- insert here. A client cannot grant itself a marker by setting a GUC.
CREATE TABLE IF NOT EXISTS private.platform_addon_updates (
  xact_id bigint PRIMARY KEY,
  created_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON TABLE private.platform_addon_updates FROM PUBLIC, anon, authenticated;

-- Allow a server-side platform call to set its own add-on marker while
-- keeping direct client updates of entitlement columns forbidden.
CREATE OR REPLACE FUNCTION private.protect_school_entitlement_markers()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF (SELECT auth.uid()) IS NULL THEN
    RETURN NEW;
  END IF;

  IF TG_OP = 'UPDATE'
     AND NOT EXISTS (
       SELECT 1 FROM private.platform_addon_updates
       WHERE xact_id = pg_catalog.txid_current()
     )
     AND (
       NEW.legacy_full_access IS DISTINCT FROM OLD.legacy_full_access
       OR NEW.enabled_features IS DISTINCT FROM OLD.enabled_features
     ) THEN
    RAISE EXCEPTION 'entitlement markers are server-managed'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;

COMMENT ON FUNCTION private.protect_school_entitlement_markers() IS
  'Prevents browser writes from changing server-managed entitlement markers; the platform add-on RPC opts in with a private transaction-scoped marker.';

CREATE OR REPLACE FUNCTION public.platform_set_school_enabled_features(
  p_school_id uuid,
  p_features jsonb DEFAULT '{}'::jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_features jsonb := COALESCE(p_features, '{}'::jsonb);
  v_allowed  text[] := ARRAY['security_guard', 'pickup_alerts', 'hostel', 'priority_support'];
  v_exists   boolean;
BEGIN
  IF (SELECT auth.uid()) IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.platform_memberships pm
    WHERE pm.auth_user_id = (SELECT auth.uid())
      AND pm.platform_role = 'saas_owner' AND pm.is_active
  ) THEN
    RAISE EXCEPTION 'Active SaaS-owner access is required.' USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.jsonb_typeof(v_features) <> 'object' THEN
    RAISE EXCEPTION 'Choose at most two supported premium add-on features.'
      USING ERRCODE = '22023';
  END IF;

  IF (SELECT count(*) FROM pg_catalog.jsonb_object_keys(v_features)) > 2
     OR EXISTS (SELECT 1 FROM pg_catalog.jsonb_each_text(v_features) WHERE value <> 'true')
     OR EXISTS (
       SELECT 1 FROM pg_catalog.jsonb_object_keys(v_features) AS feature
       WHERE feature <> ALL (v_allowed)
     ) THEN
    RAISE EXCEPTION 'Choose at most two supported premium add-on features.'
      USING ERRCODE = '22023';
  END IF;

  SELECT EXISTS (SELECT 1 FROM public.schools WHERE id = p_school_id) INTO v_exists;
  IF NOT v_exists THEN
    RAISE EXCEPTION 'School not found.' USING ERRCODE = 'P0002';
  END IF;

  -- The marker lives only for this transaction and is invisible to clients.
  INSERT INTO private.platform_addon_updates (xact_id) VALUES (pg_catalog.txid_current())
  ON CONFLICT DO NOTHING;

  UPDATE public.schools
  SET enabled_features = COALESCE(enabled_features, '{}'::jsonb) || v_features
  WHERE id = p_school_id;

  DELETE FROM private.platform_addon_updates WHERE xact_id = pg_catalog.txid_current();

  RETURN v_features;
END;
$function$;

REVOKE ALL ON FUNCTION public.platform_set_school_enabled_features(uuid, jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.platform_set_school_enabled_features(uuid, jsonb) TO authenticated;

COMMIT;
