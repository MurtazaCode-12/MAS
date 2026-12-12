-- =============================================================================
-- Migration 1016: Backfill Store Cash Counter Parties & Default Masters
-- Ensures every active store has its own store-scoped Counter Cash Customer,
-- Main Godown, Chart of Accounts, and Voucher Sequences so multi-tenant
-- billing never falls back to cross-store hardcoded UUIDs (f0000000-...03).
-- =============================================================================

DO $$
DECLARE
    v_store RECORD;
    v_has_cash BOOLEAN;
BEGIN
    FOR v_store IN
        SELECT id, city, state, state_code, address_line1
        FROM public.stores
    LOOP
        -- 1. Check if this store already has an active Counter Cash party
        SELECT EXISTS (
            SELECT 1
            FROM public.parties p
            WHERE p.store_id = v_store.id
              AND p.deleted_at IS NULL
              AND (
                  COALESCE(p.is_cash_counter, FALSE) = TRUE
                  OR UPPER(COALESCE(p.code, '')) IN ('CASH-COUNTER', 'CUST-CASH')
                  OR LOWER(TRIM(COALESCE(p.name, ''))) IN ('counter cash customer', 'walk-in counter customer', 'counter cash')
              )
        ) INTO v_has_cash;

        IF NOT v_has_cash THEN
            INSERT INTO public.parties (
                store_id,
                code,
                name,
                trade_name,
                party_type,
                city,
                state,
                state_code,
                area_name,
                credit_limit_paise,
                credit_days,
                is_cash_counter,
                is_active
            ) VALUES (
                v_store.id,
                'CASH-COUNTER',
                'Counter Cash Customer',
                'Counter Cash Customer',
                'CUSTOMER',
                COALESCE(NULLIF(TRIM(v_store.city), ''), 'Mumbai'),
                COALESCE(NULLIF(TRIM(v_store.state), ''), 'Maharashtra'),
                COALESCE(NULLIF(TRIM(v_store.state_code), ''), '27'),
                'Counter Area',
                0,
                0,
                TRUE,
                TRUE
            )
            ON CONFLICT (store_id, code) DO UPDATE SET
                is_cash_counter = TRUE,
                is_active = TRUE,
                deleted_at = NULL;
        END IF;

        -- 2. Default Main Godown
        INSERT INTO public.warehouses (
            store_id,
            code,
            name,
            location_address,
            is_default,
            is_active
        ) VALUES (
            v_store.id,
            'GDN-MAIN',
            'Main Godown',
            COALESCE(NULLIF(TRIM(v_store.address_line1), ''), COALESCE(NULLIF(TRIM(v_store.city), ''), 'Main')),
            TRUE,
            TRUE
        )
        ON CONFLICT (store_id, code) DO NOTHING;

        -- 3. Seed Chart of Accounts & FY 26-27 Voucher Sequences if missing
        PERFORM public.seed_store_ledger_accounts(v_store.id);

        INSERT INTO public.voucher_sequences (
            store_id,
            financial_year,
            voucher_type,
            prefix,
            last_seq,
            next_number,
            padding
        )
        VALUES
            (v_store.id, '26-27', 'TAX_INVOICE', 'INV', 0, 1, 4),
            (v_store.id, '26-27', 'ESTIMATE_MEMO', 'EST', 0, 1, 4),
            (v_store.id, '26-27', 'PAKKA_GST', 'INV', 0, 1, 4),
            (v_store.id, '26-27', 'KACCHA_ESTIMATE', 'EST', 0, 1, 4),
            (v_store.id, '26-27', 'CREDIT_NOTE', 'CN', 0, 1, 4),
            (v_store.id, '26-27', 'PURCHASE', 'PB', 0, 1, 4),
            (v_store.id, '26-27', 'RECEIPT', 'RCPT', 0, 1, 4)
        ON CONFLICT (store_id, financial_year, voucher_type) DO NOTHING;
    END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
