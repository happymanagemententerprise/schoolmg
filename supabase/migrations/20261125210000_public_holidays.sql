-- Public holidays are stored as events with type = 'holiday' so they appear
-- on the existing school calendar. The old events CHECK constraint did not
-- allow that value, and there was no explicit DELETE policy for browser
-- clients removing an event they added.

ALTER TABLE public.events
  DROP CONSTRAINT IF EXISTS events_type_check;
ALTER TABLE public.events
  ADD CONSTRAINT events_type_check
  CHECK (type IN ('academic', 'meeting', 'event', 'session', 'holiday'));

DROP POLICY IF EXISTS events_delete ON public.events;
CREATE POLICY events_delete ON public.events FOR DELETE TO authenticated
  USING (private.has_school_access(school_id));

REVOKE DELETE ON public.events FROM PUBLIC, anon;
GRANT DELETE ON public.events TO authenticated;

NOTIFY pgrst, 'reload schema';
