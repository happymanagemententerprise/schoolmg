-- Run in the Supabase SQL Editor after applying migrations and enabling
-- pg_cron, pg_net, and Vault. Create/update these Vault secrets first:
--   campus_scheduler_url    = https://erlhyrswcqpqpqzbgmgb.supabase.co
--   CAMPUS_SCHEDULER_SECRET = same value configured as the campus-api Edge Function secret
--   PUSH_DISPATCH_SECRET    = same value configured as the push-dispatch Edge Function secret

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'campus_scheduler_url') THEN
    RAISE EXCEPTION 'Missing Vault secret: campus_scheduler_url';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'CAMPUS_SCHEDULER_SECRET') THEN
    RAISE EXCEPTION 'Missing Vault secret: CAMPUS_SCHEDULER_SECRET';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM vault.decrypted_secrets WHERE name = 'PUSH_DISPATCH_SECRET') THEN
    RAISE EXCEPTION 'Missing Vault secret: PUSH_DISPATCH_SECRET';
  END IF;
END;
$$;

SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'campus-scheduler-tick';
SELECT cron.schedule(
  'campus-scheduler-tick',
  '* * * * *',
  $$
    SELECT net.http_post(
      url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'campus_scheduler_url')
        || '/functions/v1/campus-api/internal/scheduler/tick',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'CAMPUS_SCHEDULER_SECRET')
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 10000
    );
  $$
);

-- Queue class start alerts at 15, 10 and 5 minutes. The scanner uses the
-- current term, Lagos local time, the school's push entitlement, and approved
-- cover-teacher assignments.
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'hma-preclass-scan';
SELECT cron.schedule(
  'hma-preclass-scan',
  '* * * * *',
  $$SELECT public.preclass_push_scan();$$
);

-- Drain teacher pre-class Web Push notifications queued by preclass_push_scan().
SELECT cron.unschedule(jobid) FROM cron.job WHERE jobname = 'push-dispatch-tick';
SELECT cron.schedule(
  'push-dispatch-tick',
  '* * * * *',
  $$
    SELECT net.http_post(
      url := (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'campus_scheduler_url')
        || '/functions/v1/push-dispatch',
      headers := jsonb_build_object(
        'Content-Type', 'application/json',
        'Authorization', 'Bearer ' || (SELECT decrypted_secret FROM vault.decrypted_secrets WHERE name = 'PUSH_DISPATCH_SECRET')
      ),
      body := '{}'::jsonb,
      timeout_milliseconds := 20000
    );
  $$
);
