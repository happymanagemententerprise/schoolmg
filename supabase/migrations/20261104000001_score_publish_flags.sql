-- ============================================================
--  Happy Man Academy — Mid-term and CA score publish flags
--  Admin controls when midterm (20) and CA (20) scores become
--  visible to students and parents, independent of full results.
-- ============================================================

BEGIN;

ALTER TABLE public.terms
  ADD COLUMN IF NOT EXISTS midterm_published     boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS midterm_published_at  timestamptz,
  ADD COLUMN IF NOT EXISTS midterm_published_by  bigint REFERENCES public.users(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS ca_published          boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS ca_published_at       timestamptz,
  ADD COLUMN IF NOT EXISTS ca_published_by       bigint REFERENCES public.users(id) ON DELETE SET NULL;

COMMENT ON COLUMN public.terms.midterm_published IS
  'When true, mid-term (20) scores are visible to students and parents.';
COMMENT ON COLUMN public.terms.ca_published IS
  'When true, second-half CA (20) scores are visible to students and parents.';

COMMIT;
