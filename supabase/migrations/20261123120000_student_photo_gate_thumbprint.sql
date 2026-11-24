-- Student portraits and gate thumbprint captures.
-- Both images live in the public tenant-assets bucket under the school prefix.
ALTER TABLE public.students ADD COLUMN IF NOT EXISTS photo_url text;
ALTER TABLE public.gate_events ADD COLUMN IF NOT EXISTS thumbprint_url text;

COMMENT ON COLUMN public.students.photo_url IS 'Public tenant-assets URL for the student portrait uploaded by an administrator.';
COMMENT ON COLUMN public.gate_events.thumbprint_url IS 'Public tenant-assets URL for the thumbprint captured during gate check-in.';
