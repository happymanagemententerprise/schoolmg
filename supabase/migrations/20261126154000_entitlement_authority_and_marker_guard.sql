BEGIN;

-- The entitlement view must see active subscriptions even when the caller's
-- RLS policy hides subscription rows. Access is still restricted to the
-- caller's own active school by private.has_school_access(), which reads
-- auth.uid(). Security-invoker semantics broke premium entitlements.
ALTER VIEW public.school_entitlements SET (security_invoker = false, security_barrier = true);
REVOKE ALL ON public.school_entitlements FROM PUBLIC, anon;
GRANT SELECT ON public.school_entitlements TO authenticated;

-- Pricing/legacy switches are server-managed. Browser writes (auth.uid()
-- present) may still edit ordinary school columns, but cannot unlock add-ons
-- by flipping these markers. Service-role maintenance (auth.uid() NULL) and
-- definer onboarding that does not touch these columns are unaffected.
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

  IF TG_OP = 'UPDATE' AND (
       NEW.legacy_full_access IS DISTINCT FROM OLD.legacy_full_access
       OR NEW.enabled_features IS DISTINCT FROM OLD.enabled_features
     ) THEN
    RAISE EXCEPTION 'entitlement markers are server-managed'
      USING ERRCODE = '42501';
  END IF;

  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.protect_school_entitlement_markers() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS hma_protect_entitlement_markers ON public.schools;
CREATE TRIGGER hma_protect_entitlement_markers
  BEFORE UPDATE ON public.schools
  FOR EACH ROW EXECUTE FUNCTION private.protect_school_entitlement_markers();

COMMENT ON VIEW public.school_entitlements IS
  'Definer view filtered by private.has_school_access(); merges active plan features, add-ons and baseline modules.';
COMMENT ON FUNCTION private.protect_school_entitlement_markers() IS
  'Prevents browser writes from changing server-managed entitlement markers.';

COMMIT;
