-- Allow Mid-term maxima configured in grading_structures to be saved.
-- The app clamps every mark to its configured component maximum, so the
-- database only needs a non-negative bound. This lets a new CA stored in
-- Mid-term use a max above 20 and take part in the >100 average rule.

ALTER TABLE public.grades
  DROP CONSTRAINT IF EXISTS grades_midterm_score_check;
ALTER TABLE public.grades
  ADD CONSTRAINT grades_midterm_score_check
  CHECK (midterm_score IS NULL OR midterm_score >= 0);
