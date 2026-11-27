BEGIN;

-- Client-supplied actor IDs are audit metadata, not input. For browser writes
-- (auth.uid() present) they are replaced with the public user linked to that
-- Auth session and an active membership in the row's school. Trusted backend
-- writes (service role / postgres, auth.uid() NULL) keep their own actor IDs.
CREATE OR REPLACE FUNCTION private.enforce_actor_ids()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_auth uuid := (SELECT auth.uid());
  v_actor bigint;
  v_new jsonb;
  v_old jsonb;
BEGIN
  IF v_auth IS NULL THEN
    RETURN NEW;
  END IF;

  IF NEW.school_id IS NULL THEN
    RAISE EXCEPTION 'actor fields require a school-scoped row' USING ERRCODE = '42501';
  END IF;

  SELECT u.id INTO v_actor
  FROM public.users AS u
  JOIN public.school_memberships AS sm
    ON sm.user_id = u.id
   AND sm.school_id = NEW.school_id
   AND sm.is_active
  WHERE u.auth_user_id = v_auth;

  IF v_actor IS NULL THEN
    RAISE EXCEPTION 'active school membership required for actor fields' USING ERRCODE = '42501';
  END IF;

  IF TG_OP = 'INSERT' THEN
    CASE TG_TABLE_NAME
      WHEN 'approval_requests' THEN NEW.requested_by := v_actor;
      WHEN 'path_requests' THEN NEW.requested_by := v_actor;
      WHEN 'subject_selections' THEN NEW.requested_by := v_actor;
      WHEN 'portfolio_artifacts' THEN NEW.created_by := v_actor;
      WHEN 'remarks' THEN NEW.submitted_by := v_actor;
      WHEN 'student_transfers' THEN NEW.requested_by := v_actor;
      WHEN 'promotions' THEN NEW.decided_by := v_actor;
      WHEN 'promotion_overrides' THEN NEW.set_by := v_actor;
      ELSE NULL;
    END CASE;
    RETURN NEW;
  END IF;

  v_new := to_jsonb(NEW);
  v_old := to_jsonb(OLD);

  CASE TG_TABLE_NAME
    WHEN 'approval_requests' THEN
      IF v_new->>'decided_by' IS DISTINCT FROM v_old->>'decided_by'
         OR v_new->>'decided_at' IS DISTINCT FROM v_old->>'decided_at'
         OR (NEW.status IN ('approved','rejected','declined') AND NEW.status IS DISTINCT FROM OLD.status) THEN
        NEW.decided_by := v_actor;
      END IF;
    WHEN 'path_requests' THEN
      IF v_new->>'decided_by' IS DISTINCT FROM v_old->>'decided_by'
         OR v_new->>'decided_at' IS DISTINCT FROM v_old->>'decided_at'
         OR (NEW.status IN ('approved','rejected','declined') AND NEW.status IS DISTINCT FROM OLD.status) THEN
        NEW.decided_by := v_actor;
      END IF;
    WHEN 'subject_selections' THEN
      IF v_new->>'decided_by' IS DISTINCT FROM v_old->>'decided_by'
         OR v_new->>'decided_at' IS DISTINCT FROM v_old->>'decided_at'
         OR (NEW.status IN ('approved','rejected','declined') AND NEW.status IS DISTINCT FROM OLD.status) THEN
        NEW.decided_by := v_actor;
      END IF;
    WHEN 'portfolio_artifacts' THEN
      IF v_new->>'verified_by' IS DISTINCT FROM v_old->>'verified_by'
         OR v_new->>'decided_at' IS DISTINCT FROM v_old->>'decided_at'
         OR (NEW.status <> 'pending' AND NEW.status IS DISTINCT FROM OLD.status) THEN
        NEW.verified_by := v_actor;
      END IF;
    WHEN 'promotions' THEN
      NEW.decided_by := v_actor;
    WHEN 'promotion_overrides' THEN
      NEW.set_by := v_actor;
    WHEN 'remarks' THEN
      IF v_new->>'decided_by' IS DISTINCT FROM v_old->>'decided_by'
         OR v_new->>'decided_at' IS DISTINCT FROM v_old->>'decided_at'
         OR NEW.principal_remark IS DISTINCT FROM OLD.principal_remark
         OR (NEW.status <> 'pending' AND NEW.status IS DISTINCT FROM OLD.status) THEN
        NEW.decided_by := v_actor;
      END IF;
    WHEN 'student_transfers' THEN
      IF v_new->>'approved_by' IS DISTINCT FROM v_old->>'approved_by'
         OR v_new->>'decided_at' IS DISTINCT FROM v_old->>'decided_at'
         OR (NEW.status IN ('approved','rejected','declined') AND NEW.status IS DISTINCT FROM OLD.status) THEN
        NEW.approved_by := v_actor;
      END IF;
    WHEN 'terms' THEN
      IF NEW.results_published AND NOT OLD.results_published THEN
        NEW.published_by := v_actor;
      END IF;
      IF NEW.midterm_published AND NOT OLD.midterm_published THEN
        NEW.midterm_published_by := v_actor;
      END IF;
      IF NEW.ca_published AND NOT OLD.ca_published THEN
        NEW.ca_published_by := v_actor;
      END IF;
      IF NEW.is_closed AND NOT OLD.is_closed THEN
        NEW.closed_by := v_actor;
      END IF;
    WHEN 'sessions' THEN
      IF (NEW.is_closed AND NOT OLD.is_closed) OR (NOT NEW.upload_open AND OLD.upload_open) THEN
        NEW.closed_by := v_actor;
      END IF;
    ELSE NULL;
  END CASE;

  RETURN NEW;
END;
$function$;
REVOKE ALL ON FUNCTION private.enforce_actor_ids() FROM PUBLIC, anon, authenticated;

DO $migrations$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY[
    'approval_requests','path_requests','subject_selections','portfolio_artifacts',
    'promotions','promotion_overrides','remarks','student_transfers','terms','sessions'
  ] LOOP
    EXECUTE format('DROP TRIGGER IF EXISTS hma_enforce_actor_ids ON public.%I', t);
    EXECUTE format(
      'CREATE TRIGGER hma_enforce_actor_ids BEFORE INSERT OR UPDATE ON public.%I '
      || 'FOR EACH ROW EXECUTE FUNCTION private.enforce_actor_ids()', t
    );
  END LOOP;
END;
$migrations$;

COMMENT ON FUNCTION private.enforce_actor_ids() IS
  'Derives audit actor IDs from auth.uid() for browser writes; service-role writes keep their explicit actor IDs.';

COMMIT;
