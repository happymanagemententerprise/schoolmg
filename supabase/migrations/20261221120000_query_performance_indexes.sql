-- Support daily absence lookups by date and status.
CREATE INDEX IF NOT EXISTS attendance_daily_date_status_idx
  ON public.attendance_daily (attendance_date, status);

-- Support the student payment history ordered by newest first.
CREATE INDEX IF NOT EXISTS payment_transactions_student_created_idx
  ON public.payment_transactions (student_id, created_at DESC);

-- Support fee lookups for a student and fee structure during class billing.
CREATE INDEX IF NOT EXISTS student_fees_student_structure_term_idx
  ON public.student_fees (student_id, fee_structure_id, term_id);
