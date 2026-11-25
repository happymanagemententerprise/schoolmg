-- Parent gate + noon absence alerts ----------------------------------------
--
-- Gate events already SMS linked parents. These changes let the API also
-- write a parent-specific in-app notification for every arrival/pickup and
-- for the 12:00 no-check-in sweep. dedupe_key makes those writes idempotent
-- when a gate event or scheduler tick is retried.
--
-- campus_gate is now a baseline capability for every school, so gate alerts
-- work for onboarded and future schools on every plan.

ALTER TABLE public.school_notifications
  ADD COLUMN IF NOT EXISTS dedupe_key text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'public.school_notifications'::regclass
      AND conname = 'school_notifications_dedupe_key_key'
  ) THEN
    ALTER TABLE public.school_notifications
      ADD CONSTRAINT school_notifications_dedupe_key_key UNIQUE (dedupe_key);
  END IF;
END $$;

UPDATE public.subscription_plans
SET features = COALESCE(features, '{}'::jsonb) || '{"campus_gate":true}'::jsonb
WHERE code IN ('basic', 'pro', 'premium');

-- Covers any school on a custom plan code as well as the standard tiers.
UPDATE public.schools
SET enabled_features = COALESCE(enabled_features, '{}'::jsonb) || '{"campus_gate":true}'::jsonb;

NOTIFY pgrst, 'reload schema';
