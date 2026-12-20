-- The push-dispatch Edge Function runs with service_role and must drain the
-- outbox. Keep its access limited to reading pending payloads and updating
-- delivery status; subscription cleanup already has table privileges.
GRANT SELECT, UPDATE ON TABLE public.push_outbox TO service_role;
