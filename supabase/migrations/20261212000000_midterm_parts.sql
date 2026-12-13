-- ============================================================
--  Mid-term breakdown
--
--  Some schools record a mid-term as the sum of two or three tests
--  (e.g. Test 1 + Test 2 = Mid-term). This column keeps the individual
--  test marks; midterm_score remains the authoritative total so every
--  existing report, ranking and promotion rule keeps working unchanged.
--
--  Example: {"test1": 8, "test2": 9}
-- ============================================================

ALTER TABLE public.grades
  ADD COLUMN IF NOT EXISTS midterm_parts jsonb;

COMMENT ON COLUMN public.grades.midterm_parts IS
  'Optional per-test breakdown of midterm_score, keyed by the configured mid-term test key. midterm_score always stores the sum.';
