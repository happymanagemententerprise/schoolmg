-- Make the subscription discount an explicit SaaS-owner value.
-- The onboarding and school-management RPCs accept p_discount_percent, and
-- must persist that value instead of relying on a generated value from terms.
BEGIN;

ALTER TABLE public.school_subscriptions
  ALTER COLUMN discount_percent DROP EXPRESSION IF EXISTS;

COMMIT;
