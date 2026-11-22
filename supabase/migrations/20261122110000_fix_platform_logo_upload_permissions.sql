-- The platform logo endpoint runs in the campus-api Edge Function with the
-- service role key. These tables intentionally have no service_role grants in
-- the original schema, so the owner check and school update failed with
-- "permission denied" even though the SaaS owner was signed in. Grant only the
-- read/update privileges this private endpoint needs.
BEGIN;

GRANT SELECT ON public.platform_memberships TO service_role;
GRANT SELECT, UPDATE ON public.schools TO service_role;
GRANT UPDATE (auth_user_id) ON public.users TO service_role;

COMMIT;
