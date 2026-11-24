-- The campus API runs with the service-role key and scopes every tenant query
-- itself. Table grants had drifted so service_role could read users but not
-- school_memberships, which made every authenticated API call fail with
-- "You do not have active access to this school." Restore the standard
-- service-role privileges so the private Edge Function can read tenancy rows
-- and write school-scoped data through its X-School-ID scope.
BEGIN;

GRANT USAGE ON SCHEMA public TO service_role;
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO service_role;

ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT ALL PRIVILEGES ON TABLES TO service_role;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT ALL PRIVILEGES ON SEQUENCES TO service_role;

COMMIT;
