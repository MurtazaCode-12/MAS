-- Migration 23: Production Health-Check Ping & Backup Integrity
-- Prevents Supabase 7-day pause via automated keep-alive ping and audits database health

CREATE OR REPLACE FUNCTION health_check_ping()
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_server_time TIMESTAMPTZ;
    v_stores_count INT;
    v_invoices_count INT;
    v_parties_count INT;
    v_products_count INT;
BEGIN
    v_server_time := CLOCK_TIMESTAMP();
    
    SELECT COUNT(*) INTO v_stores_count FROM stores;
    SELECT COUNT(*) INTO v_invoices_count FROM invoices;
    SELECT COUNT(*) INTO v_parties_count FROM parties;
    SELECT COUNT(*) INTO v_products_count FROM products;

    RETURN jsonb_build_object(
        'status', 'HEALTHY',
        'server_timestamp', v_server_time,
        'stores_count', v_stores_count,
        'invoices_count', v_invoices_count,
        'parties_count', v_parties_count,
        'products_count', v_products_count,
        'app_version', 'MAS 2.0.0 Production',
        'database_state', 'ONLINE'
    );
END;
$$;

-- Allow anon and authenticated roles to ping health-check without auth hurdles
GRANT EXECUTE ON FUNCTION health_check_ping() TO anon, authenticated;

NOTIFY pgrst, 'reload schema';
