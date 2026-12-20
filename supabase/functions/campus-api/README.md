# Campus API Edge Function

This function keeps the existing `/api/*` paths used by the frontend, validates each user access
token with Supabase Auth, and loads the user's school role from `public.users`. The service key is
used only inside the function.

## Deploy

From the repository root, after installing and linking the Supabase CLI:

```sh
supabase functions deploy campus-api --project-ref erlhyrswcqpqpqzbgmgb
supabase functions deploy push-dispatch --project-ref erlhyrswcqpqpqzbgmgb
```

In Supabase Dashboard → Edge Functions → Secrets, set `FRONTEND_ORIGINS` to the exact Cloudflare
Pages origin, `SCHOOL_TIMEZONE=Africa/Lagos`, and a long random `CAMPUS_SCHEDULER_SECRET`. Set
`VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` to enable push. Set
`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER` only if parent SMS is enabled.
Supabase supplies the project URL and service-role key to hosted Edge Functions. Never add private
values to Cloudflare Pages build variables.

Set the Cloudflare Pages build variable `VITE_CAMPUS_API_URL` to
`https://<project-ref>.supabase.co/functions/v1/campus-api`.

## Scheduler

Run [`supabase/scheduler_setup.sql`](../../scheduler_setup.sql) in the Supabase SQL Editor after
enabling `pg_cron`, `pg_net`, and Vault. Store `campus_scheduler_url`, `CAMPUS_SCHEDULER_SECRET`,
and `PUSH_DISPATCH_SECRET` in Vault. Each secret must match the corresponding Edge Function secret.
The SQL installs two idempotent once-per-minute jobs: the campus scheduler tick, and a push
dispatcher that drains queued teacher alerts from `push_outbox`. Keep both tokens in server-side
settings; do not put them in Pages or browser code. The dispatcher also needs the VAPID keys listed
above.

The function-level JWT gateway check is disabled in `supabase/config.toml` because this handler
validates end-user JWTs itself and the scheduler uses its own secret. Every protected `/api/*`
route still validates the Supabase session and checks the database role.
