-- ============================================================
--  Happy Man Academy — School branding (logo watermark)
-- ============================================================

BEGIN;

ALTER TABLE public.schools
  ADD COLUMN IF NOT EXISTS logo_url text;

COMMIT;
