-- Migration 1017: Idempotent Supabase Realtime Publication & RLS Verification
-- Ensures all store-scoped core operational tables broadcast changes via supabase_realtime
-- and have Row Level Security strictly enabled.

DO $$
DECLARE
  v_table TEXT;
  v_tables TEXT[] := ARRAY[
    'invoices',
    'bill_payments',
    'parties',
    'products',
    'product_variants',
    'sales_orders'
  ];
BEGIN
  FOREACH v_table IN ARRAY v_tables LOOP
    -- Enforce RLS on every Realtime-broadcast table
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_table);

    -- Idempotently register into supabase_realtime only if absent
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = v_table
    ) THEN
      EXECUTE format('ALTER PUBLICATION supabase_realtime ADD TABLE public.%I', v_table);
    END IF;
  END LOOP;
END;
$$;

NOTIFY pgrst, 'reload schema';
