-- Audit events for bulk parent SMS / app notifications sent by the Campus API.
-- Only the service-role API can call this; browser roles have no execute grant.
CREATE OR REPLACE FUNCTION public.record_bulk_parent_message(
  p_actor_user_id bigint,
  p_school_id uuid,
  p_kind text,
  p_detail jsonb DEFAULT '{}'::jsonb
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF p_school_id IS NULL OR p_kind NOT IN ('arrears', 'absentees') THEN
    RAISE EXCEPTION 'invalid bulk parent message audit parameters' USING ERRCODE = '22023';
  END IF;
  INSERT INTO public.security_audit_log (actor_user_id, action, detail)
  VALUES (p_actor_user_id, 'bulk_parent_message', COALESCE(p_detail, '{}'::jsonb) || jsonb_build_object('school_id', p_school_id, 'kind', p_kind));
END;
$function$;

REVOKE ALL ON FUNCTION public.record_bulk_parent_message(bigint, uuid, text, jsonb)
  FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.record_bulk_parent_message(bigint, uuid, text, jsonb)
  TO service_role;
