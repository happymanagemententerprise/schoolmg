-- Update the per-student term prices for the three public school plans.
-- The school-level platform amount can then be included in the term fee batch.
DO $$
DECLARE
  v_label_column text;
  v_price_column text;
  v_updated integer;
BEGIN
  IF to_regclass('public.subscription_plans') IS NULL THEN
    RAISE EXCEPTION 'Expected public.subscription_plans table was not found';
  END IF;

  SELECT column_name INTO v_label_column
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'subscription_plans'
    AND column_name IN ('code', 'plan_code', 'name')
  ORDER BY CASE column_name WHEN 'code' THEN 1 WHEN 'plan_code' THEN 2 ELSE 3 END
  LIMIT 1;

  SELECT column_name INTO v_price_column
  FROM information_schema.columns
  WHERE table_schema = 'public' AND table_name = 'subscription_plans'
    AND column_name IN ('price_per_student_per_term', 'price_per_student_term', 'term_price_per_student')
  ORDER BY CASE column_name WHEN 'price_per_student_per_term' THEN 1 WHEN 'price_per_student_term' THEN 2 ELSE 3 END
  LIMIT 1;

  IF v_label_column IS NULL OR v_price_column IS NULL THEN
    RAISE EXCEPTION 'Could not identify plan label and per-student term price columns';
  END IF;

  EXECUTE format(
    'UPDATE public.subscription_plans
       SET %1$I = CASE lower(%2$I::text)
         WHEN ''basic'' THEN 3500
         WHEN ''standard'' THEN 5000
         WHEN ''premium'' THEN 7000
       END
     WHERE lower(%2$I::text) IN (''basic'', ''standard'', ''premium'')',
    v_price_column, v_label_column
  );
  GET DIAGNOSTICS v_updated = ROW_COUNT;
  IF v_updated <> 3 THEN
    RAISE EXCEPTION 'Expected to update Basic, Standard, and Premium plan prices, updated % rows', v_updated;
  END IF;
END $$;
