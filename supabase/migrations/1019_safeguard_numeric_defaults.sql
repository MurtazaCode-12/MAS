-- ============================================================================
-- Migration 1019: Safeguard NOT NULL Numeric & Paise Column Defaults
-- Prevents PostgreSQL 23502 across products, product_variants, product_sizes,
-- parties, and party_opening_bills.
-- ============================================================================

-- 1. products: backfill any nulls & guarantee DEFAULT 0 / safe defaults
UPDATE public.products
SET taxable_rate_paise = COALESCE(taxable_rate_paise, 0),
    memo_rate_paise = COALESCE(memo_rate_paise, taxable_rate_paise, 0),
    last_purchase_cost_paise = COALESCE(last_purchase_cost_paise, 0),
    current_stock_base_qty = COALESCE(current_stock_base_qty, 0),
    min_stock_alert_qty = COALESCE(min_stock_alert_qty, 0),
    reorder_level_qty = COALESCE(reorder_level_qty, 10),
    gst_rate = COALESCE(gst_rate, 18.00)
WHERE taxable_rate_paise IS NULL
   OR memo_rate_paise IS NULL
   OR last_purchase_cost_paise IS NULL
   OR current_stock_base_qty IS NULL
   OR min_stock_alert_qty IS NULL
   OR reorder_level_qty IS NULL
   OR gst_rate IS NULL;

ALTER TABLE public.products
  ALTER COLUMN taxable_rate_paise SET DEFAULT 0,
  ALTER COLUMN memo_rate_paise SET DEFAULT 0,
  ALTER COLUMN last_purchase_cost_paise SET DEFAULT 0,
  ALTER COLUMN current_stock_base_qty SET DEFAULT 0,
  ALTER COLUMN min_stock_alert_qty SET DEFAULT 0,
  ALTER COLUMN reorder_level_qty SET DEFAULT 10,
  ALTER COLUMN gst_rate SET DEFAULT 18.00;

-- 2. product_variants (canonical variant matrix): previously lacked DEFAULT 0 on rate columns
UPDATE public.product_variants
SET taxable_rate_paise = COALESCE(taxable_rate_paise, 0),
    memo_rate_paise = COALESCE(memo_rate_paise, taxable_rate_paise, 0),
    purchase_rate_paise = COALESCE(purchase_rate_paise, 0),
    current_stock_base_qty = COALESCE(current_stock_base_qty, 0),
    gst_rate = COALESCE(gst_rate, 18.00),
    variant_type = COALESCE(NULLIF(TRIM(variant_type), ''), 'Standard'),
    size = COALESCE(NULLIF(TRIM(size), ''), 'Standard')
WHERE taxable_rate_paise IS NULL
   OR memo_rate_paise IS NULL
   OR purchase_rate_paise IS NULL
   OR current_stock_base_qty IS NULL
   OR gst_rate IS NULL
   OR variant_type IS NULL
   OR size IS NULL;

ALTER TABLE public.product_variants
  ALTER COLUMN taxable_rate_paise SET DEFAULT 0,
  ALTER COLUMN memo_rate_paise SET DEFAULT 0,
  ALTER COLUMN purchase_rate_paise SET DEFAULT 0,
  ALTER COLUMN current_stock_base_qty SET DEFAULT 0,
  ALTER COLUMN gst_rate SET DEFAULT 18.00,
  ALTER COLUMN variant_type SET DEFAULT 'Standard',
  ALTER COLUMN size SET DEFAULT 'Standard';

-- 3. product_sizes (if legacy table still exists in public schema)
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.tables
    WHERE table_schema = 'public' AND table_name = 'product_sizes'
  ) THEN
    EXECUTE 'ALTER TABLE public.product_sizes ALTER COLUMN taxable_rate_paise SET DEFAULT 0';
    EXECUTE 'ALTER TABLE public.product_sizes ALTER COLUMN memo_rate_paise SET DEFAULT 0';
    EXECUTE 'ALTER TABLE public.product_sizes ALTER COLUMN purchase_rate_paise SET DEFAULT 0';
    EXECUTE 'ALTER TABLE public.product_sizes ALTER COLUMN current_stock_base_qty SET DEFAULT 0';
    EXECUTE 'ALTER TABLE public.product_sizes ALTER COLUMN gst_rate SET DEFAULT 18.00';
  END IF;
END $$;

-- 4. parties: safeguard numeric/paise defaults
UPDATE public.parties
SET opening_balance_paise = COALESCE(opening_balance_paise, 0),
    credit_limit_paise = COALESCE(credit_limit_paise, 0),
    current_balance_paise = COALESCE(current_balance_paise, 0),
    credit_days = COALESCE(credit_days, 0),
    credit_limit_days = COALESCE(credit_limit_days, credit_days, 0),
    followup_days = COALESCE(followup_days, 0)
WHERE opening_balance_paise IS NULL
   OR credit_limit_paise IS NULL
   OR current_balance_paise IS NULL
   OR credit_days IS NULL
   OR credit_limit_days IS NULL
   OR followup_days IS NULL;

ALTER TABLE public.parties
  ALTER COLUMN opening_balance_paise SET DEFAULT 0,
  ALTER COLUMN credit_limit_paise SET DEFAULT 0,
  ALTER COLUMN current_balance_paise SET DEFAULT 0,
  ALTER COLUMN credit_days SET DEFAULT 0,
  ALTER COLUMN credit_limit_days SET DEFAULT 0,
  ALTER COLUMN followup_days SET DEFAULT 0;

-- 5. party_opening_bills: previously lacked DEFAULT 0 on original_amount_paise (note: balance_due_paise is GENERATED ALWAYS)
UPDATE public.party_opening_bills
SET original_amount_paise = COALESCE(original_amount_paise, 0),
    paid_amount_paise = COALESCE(paid_amount_paise, 0)
WHERE original_amount_paise IS NULL
   OR paid_amount_paise IS NULL;

ALTER TABLE public.party_opening_bills
  ALTER COLUMN original_amount_paise SET DEFAULT 0,
  ALTER COLUMN paid_amount_paise SET DEFAULT 0;

NOTIFY pgrst, 'reload schema';
