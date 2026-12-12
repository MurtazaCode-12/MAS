-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Fix Voucher Sequence Collisions & Idempotency
-- 1000_fix_voucher_sequence_collision.sql
-- Fixes:
--   1. Idempotent invoice deduplication via (store_id, idempotency_key) & client_bill_id
--   2. Backfill voucher_sequences from max existing invoices trailing numbers
--   3. Collision-proof FOR UPDATE loop inside create_invoice_atomic & get_next_voucher_number
--   4. Authoritative server-side sequential numbering (never let client preview override DB seq)
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. Schema Extensions (Idempotent)
-- ------------------------------------------------------------------------------
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS client_bill_id TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS client_ref TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_store_idempotency
    ON invoices(store_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_invoices_store_client_bill_id
    ON invoices(store_id, client_bill_id)
    WHERE client_bill_id IS NOT NULL;

ALTER TABLE voucher_sequences ADD COLUMN IF NOT EXISTS prefix VARCHAR(20) DEFAULT 'INV';
ALTER TABLE voucher_sequences ADD COLUMN IF NOT EXISTS padding INT DEFAULT 4;
ALTER TABLE voucher_sequences ADD COLUMN IF NOT EXISTS last_seq INT NOT NULL DEFAULT 0;
ALTER TABLE voucher_sequences ADD COLUMN IF NOT EXISTS next_number INT NOT NULL DEFAULT 1;

-- ------------------------------------------------------------------------------
-- 2. Backfill voucher_sequences (Idempotent One-Time Sync with Existing Invoices)
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    rec RECORD;
    v_prefix VARCHAR(20);
BEGIN
    FOR rec IN
        SELECT
            i.store_id,
            get_financial_year(i.invoice_date) AS fy,
            CASE WHEN i.invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END AS v_type,
            COALESCE(MAX(
                CASE
                    WHEN SUBSTRING(i.invoice_number FROM '([0-9]+)$') ~ '^[0-9]{1,8}$'
                    THEN SUBSTRING(i.invoice_number FROM '([0-9]+)$')::INT
                    ELSE 0
                END
            ), 0) AS max_seq
        FROM invoices i
        GROUP BY
            i.store_id,
            get_financial_year(i.invoice_date),
            CASE WHEN i.invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END
    LOOP
        SELECT
            CASE WHEN rec.v_type = 'TAX_INVOICE'
                THEN COALESCE(NULLIF(TRIM(s.invoice_prefix), ''), 'INV')
                ELSE COALESCE(NULLIF(TRIM(s.memo_prefix), ''), 'EST')
            END
        INTO v_prefix
        FROM stores s
        WHERE s.id = rec.store_id;

        v_prefix := COALESCE(v_prefix, CASE WHEN rec.v_type = 'TAX_INVOICE' THEN 'INV' ELSE 'EST' END);

        INSERT INTO voucher_sequences (
            store_id, financial_year, voucher_type, prefix, last_seq, next_number, padding, created_at, updated_at
        ) VALUES (
            rec.store_id, rec.fy, rec.v_type, v_prefix, rec.max_seq, rec.max_seq + 1, 4, NOW(), NOW()
        )
        ON CONFLICT (store_id, financial_year, voucher_type) DO UPDATE SET
            last_seq = GREATEST(
                COALESCE(voucher_sequences.last_seq, 0),
                COALESCE(voucher_sequences.next_number, 1) - 1,
                EXCLUDED.last_seq
            ),
            next_number = GREATEST(
                COALESCE(voucher_sequences.last_seq, 0),
                COALESCE(voucher_sequences.next_number, 1) - 1,
                EXCLUDED.last_seq
            ) + 1,
            prefix = EXCLUDED.prefix,
            updated_at = NOW();
    END LOOP;
END $$;

-- ------------------------------------------------------------------------------
-- 3. Collision-Proof get_next_voucher_number (keeps last_seq & next_number synced)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_next_voucher_number(
    p_store_id uuid,
    p_voucher_type character varying,
    p_date date DEFAULT CURRENT_DATE
)
RETURNS character varying
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_fy VARCHAR(20);
    v_prefix VARCHAR(20);
    v_store_inv_prefix VARCHAR(20);
    v_store_memo_prefix VARCHAR(20);
    v_next_seq INT;
    v_padding INT := 4;
    v_seq_id UUID;
    v_full_voucher_no VARCHAR(100);
    v_exists BOOLEAN;
BEGIN
    v_fy := get_financial_year(p_date);

    SELECT NULLIF(TRIM(invoice_prefix), ''), NULLIF(TRIM(memo_prefix), '')
    INTO v_store_inv_prefix, v_store_memo_prefix
    FROM stores WHERE id = p_store_id;

    IF UPPER(p_voucher_type) IN ('TAX_INVOICE', 'PAKKA_GST', 'TAX', 'INVOICE') THEN
        v_prefix := COALESCE(v_store_inv_prefix, 'INV');
    ELSIF UPPER(p_voucher_type) IN ('ESTIMATE_MEMO', 'KACCHA_ESTIMATE', 'MEMO', 'ESTIMATE') THEN
        v_prefix := COALESCE(v_store_memo_prefix, 'EST');
    ELSIF UPPER(p_voucher_type) IN ('CREDIT_NOTE', 'CN') THEN
        v_prefix := 'CN';
    ELSIF UPPER(p_voucher_type) IN ('DEBIT_NOTE', 'DN') THEN
        v_prefix := 'DN';
    ELSIF UPPER(p_voucher_type) IN ('RECEIPT', 'PAYMENT', 'RCPT') THEN
        v_prefix := 'RCPT';
    ELSE
        v_prefix := UPPER(SUBSTRING(p_voucher_type, 1, 3));
    END IF;

    -- Ensure sequence row exists
    INSERT INTO voucher_sequences (
        store_id, financial_year, voucher_type, prefix, last_seq, next_number, padding
    ) VALUES (
        p_store_id, v_fy, p_voucher_type, v_prefix, 0, 1, v_padding
    )
    ON CONFLICT (store_id, financial_year, voucher_type) DO UPDATE SET
        prefix = EXCLUDED.prefix;

    -- Lock sequence row FOR UPDATE
    SELECT
        id,
        GREATEST(COALESCE(last_seq, 0), COALESCE(next_number, 1) - 1),
        COALESCE(padding, 4),
        COALESCE(NULLIF(TRIM(prefix), ''), v_prefix)
    INTO v_seq_id, v_next_seq, v_padding, v_prefix
    FROM voucher_sequences
    WHERE store_id = p_store_id
      AND financial_year = v_fy
      AND voucher_type = p_voucher_type
    FOR UPDATE;

    -- Collision-proof increment loop
    LOOP
        v_next_seq := v_next_seq + 1;
        v_full_voucher_no := v_prefix || '/' || v_fy || '/' || LPAD(v_next_seq::TEXT, v_padding, '0');

        SELECT EXISTS (
            SELECT 1 FROM invoices
            WHERE store_id = p_store_id
              AND invoice_number = v_full_voucher_no
        ) INTO v_exists;

        EXIT WHEN NOT v_exists;
    END LOOP;

    UPDATE voucher_sequences
    SET last_seq = v_next_seq,
        next_number = v_next_seq + 1,
        updated_at = NOW()
    WHERE id = v_seq_id;

    RETURN v_full_voucher_no;
END;
$$;

-- ------------------------------------------------------------------------------
-- 4. Authoritative & Idempotent create_invoice_atomic
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_invoice_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_store_id UUID;
    v_invoice_type VARCHAR(50);
    v_pos_mode VARCHAR(20);
    v_invoice_number VARCHAR(100);
    v_invoice_date DATE;
    v_party_id UUID;
    v_payment_mode VARCHAR(50);
    v_total_paise BIGINT;
    v_raw_paid BIGINT;
    v_paid_paise BIGINT;
    v_balance_paise BIGINT;
    v_payment_status VARCHAR(20);
    v_cash_tendered_paise BIGINT;
    v_change_returned_paise BIGINT;
    v_notes TEXT;
    v_round_off_paise BIGINT;
    v_invoice_id UUID;
    v_voucher_seq_type VARCHAR(50);
    v_fy VARCHAR(20);
    v_prefix VARCHAR(20);
    v_store_inv_prefix VARCHAR(20);
    v_store_memo_prefix VARCHAR(20);
    v_seq_id UUID;
    v_next_seq INT;
    v_padding INT := 4;
    v_idempotency_key TEXT;
    v_client_bill_id TEXT;
    v_client_ref TEXT;
    v_existing_inv RECORD;
    v_items JSONB;
    v_item JSONB;
    v_idx INT;
    v_subtotal_paise BIGINT := 0;
    v_tax_paise BIGINT := 0;
    v_taxable_paise BIGINT := 0;
    v_cgst_paise BIGINT := 0;
    v_sgst_paise BIGINT := 0;
    v_igst_paise BIGINT := 0;
    v_is_interstate BOOLEAN := FALSE;
    v_store_state VARCHAR(100);
    v_party_state VARCHAR(100);
    v_ledger_book VARCHAR(20);
    v_cash_account_id UUID;
    v_bank_account_id UUID;
    v_debtors_account_id UUID;
    v_sales_account_id UUID;
    v_cgst_account_id UUID;
    v_sgst_account_id UUID;
    v_igst_account_id UUID;
    v_round_off_account_id UUID;
    v_packed_by VARCHAR(100);
    v_transporter_name VARCHAR(100);
    v_lr_number VARCHAR(100);
    v_vehicle_number VARCHAR(100);
    v_dispatch_mode VARCHAR(50);
    v_packing_charges BIGINT := 0;
    v_handling_charges BIGINT := 0;
    v_freight_charges BIGINT := 0;
    v_transport_charges BIGINT := 0;
    v_salesman_id UUID := NULL;
    v_warehouse_id UUID := NULL;
    v_sales_order_id UUID := NULL;
    v_new_stock NUMERIC;
    v_item_product_id UUID;
    v_item_variant_id UUID;
    v_item_size_id UUID;
    v_item_uom_id UUID;
    v_item_qty NUMERIC;
    v_item_multiplier NUMERIC;
    v_item_base_qty NUMERIC;
    v_item_rate_paise BIGINT;
    v_item_total_paise BIGINT;
    v_item_tax_rate NUMERIC;
    v_item_taxable_paise BIGINT;
    v_item_cgst_paise BIGINT;
    v_item_sgst_paise BIGINT;
    v_item_igst_paise BIGINT;
    v_item_disc_type VARCHAR(20);
    v_item_disc_val NUMERIC;
    v_item_disc_amount_paise BIGINT;
    v_item_tier_level INT;
    v_item_desc TEXT;
    v_item_hsn VARCHAR(50);
    v_payment_number VARCHAR(100);
    v_payment_id UUID;
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    IF v_store_id IS NULL THEN
        RAISE EXCEPTION 'Missing store_id in payload.';
    END IF;

    -- STEP A: Idempotency First — check before consuming a voucher sequence
    v_idempotency_key := NULLIF(TRIM(COALESCE(p_payload->>'idempotency_key', '')), '');
    v_client_bill_id := NULLIF(TRIM(COALESCE(p_payload->>'client_bill_id', '')), '');

    IF v_idempotency_key IS NOT NULL OR v_client_bill_id IS NOT NULL THEN
        SELECT
            id,
            invoice_number,
            invoice_type,
            payment_status,
            COALESCE(grand_total_paise, total_paise, 0) AS total_val,
            COALESCE(paid_amount_paise, 0) AS paid_val,
            COALESCE(balance_amount_paise, 0) AS balance_val
        INTO v_existing_inv
        FROM invoices
        WHERE store_id = v_store_id
          AND (
              (v_idempotency_key IS NOT NULL AND idempotency_key = v_idempotency_key)
              OR (v_client_bill_id IS NOT NULL AND client_bill_id = v_client_bill_id)
          )
        LIMIT 1;

        IF FOUND THEN
            RETURN jsonb_build_object(
                'success', TRUE,
                'idempotent_replay', TRUE,
                'invoice_id', v_existing_inv.id,
                'invoice_number', v_existing_inv.invoice_number,
                'invoice_type', v_existing_inv.invoice_type,
                'payment_status', v_existing_inv.payment_status,
                'grand_total_paise', v_existing_inv.total_val,
                'total_paise', v_existing_inv.total_val,
                'paid_amount_paise', v_existing_inv.paid_val,
                'balance_due_paise', v_existing_inv.balance_val,
                'balance_amount_paise', v_existing_inv.balance_val,
                'message', 'Invoice already committed on server (idempotent replay).'
            );
        END IF;
    END IF;

    -- Validate organization license and module permissions
    v_invoice_type := COALESCE(p_payload->>'invoice_type', 'KACCHA_ESTIMATE');
    IF v_invoice_type = 'KACCHA_ESTIMATE' THEN
        PERFORM check_store_license_and_module(v_store_id, 'estimate_memos');
    ELSE
        PERFORM check_store_license_and_module(v_store_id, 'tax_invoices');
    END IF;

    v_invoice_date := COALESCE((p_payload->>'invoice_date')::DATE, CURRENT_DATE);

    -- STATUTORY MCA RULE 11(g): Check Financial Year Lock
    BEGIN
        PERFORM check_financial_year_lock(v_store_id, v_invoice_date);
    EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION '%', SQLERRM;
    END;

    v_pos_mode := COALESCE(p_payload->>'pos_mode', 'RETAIL');
    v_payment_mode := COALESCE(p_payload->>'payment_mode', 'CASH');

    -- STEP D: Preserve offline preview number as client_ref; never trust client preview as authoritative invoice_number
    v_client_ref := NULLIF(TRIM(COALESCE(p_payload->>'client_ref', p_payload->>'invoice_number', '')), '');

    -- Party Resolution (self-heal counter-cash if null or invalid)
    IF p_payload->>'party_id' IS NOT NULL AND (p_payload->>'party_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_party_id := (p_payload->>'party_id')::UUID;
    END IF;

    IF v_party_id IS NULL THEN
        SELECT id INTO v_party_id FROM parties WHERE store_id = v_store_id AND code = 'CASH-COUNTER' LIMIT 1;
        IF v_party_id IS NULL THEN
            INSERT INTO parties (store_id, code, name, trade_name, party_type, is_active, area_name)
            VALUES (v_store_id, 'CASH-COUNTER', 'Counter Cash Customer', 'Counter Cash Customer', 'CUSTOMER', TRUE, 'Counter Area')
            ON CONFLICT (store_id, code) DO UPDATE SET is_active = TRUE
            RETURNING id INTO v_party_id;
        END IF;
    END IF;

    -- Fetch store metadata & party state for prefix and interstate calculation
    SELECT state_code, NULLIF(TRIM(invoice_prefix), ''), NULLIF(TRIM(memo_prefix), '')
    INTO v_store_state, v_store_inv_prefix, v_store_memo_prefix
    FROM stores WHERE id = v_store_id;

    SELECT state_code INTO v_party_state FROM parties WHERE id = v_party_id;

    IF v_store_state IS NOT NULL AND v_party_state IS NOT NULL AND v_store_state <> v_party_state THEN
        v_is_interstate := TRUE;
    END IF;

    -- Total and strict payment math clamping
    v_total_paise := COALESCE((p_payload->>'grand_total_paise')::BIGINT, (p_payload->>'total_paise')::BIGINT, 0);
    v_raw_paid := COALESCE(
        (p_payload->>'paid_amount_paise')::BIGINT,
        (p_payload->>'amount_received_paise')::BIGINT,
        (p_payload->>'paid_paise')::BIGINT,
        0
    );

    IF v_payment_mode = 'CREDIT' THEN
        v_paid_paise := 0;
        v_balance_paise := v_total_paise;
        v_payment_status := 'UNPAID';
        v_cash_tendered_paise := 0;
        v_change_returned_paise := 0;
    ELSE
        -- Strictly clamp paid_amount_paise between 0 and v_total_paise
        v_paid_paise := LEAST(GREATEST(v_raw_paid, 0), v_total_paise);
        v_balance_paise := GREATEST(0, v_total_paise - v_paid_paise);
        v_payment_status := CASE
            WHEN v_balance_paise = 0 THEN 'PAID'
            WHEN v_paid_paise > 0 THEN 'PARTIAL'
            ELSE 'UNPAID'
        END;
        v_cash_tendered_paise := COALESCE((p_payload->>'cash_tendered_paise')::BIGINT, v_paid_paise);
        v_change_returned_paise := GREATEST(0, v_cash_tendered_paise - v_total_paise);
    END IF;

    v_round_off_paise := COALESCE((p_payload->>'round_off_paise')::BIGINT, 0);
    v_notes := p_payload->>'notes';
    v_packed_by := p_payload->>'packed_by';
    v_transporter_name := p_payload->>'transporter_name';
    v_lr_number := p_payload->>'lr_number';
    v_vehicle_number := p_payload->>'vehicle_number';
    v_dispatch_mode := COALESCE(p_payload->>'dispatch_mode', 'ROAD');
    v_packing_charges := COALESCE((p_payload->>'packing_charges_paise')::BIGINT, 0);
    v_handling_charges := COALESCE((p_payload->>'handling_charges_paise')::BIGINT, 0);
    v_freight_charges := COALESCE((p_payload->>'freight_charges_paise')::BIGINT, 0);
    v_transport_charges := COALESCE((p_payload->>'transport_charges_paise')::BIGINT, 0);

    IF p_payload->>'salesman_id' IS NOT NULL AND (p_payload->>'salesman_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_salesman_id := (p_payload->>'salesman_id')::UUID;
    END IF;
    IF p_payload->>'warehouse_id' IS NOT NULL AND (p_payload->>'warehouse_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_warehouse_id := (p_payload->>'warehouse_id')::UUID;
    END IF;
    IF p_payload->>'sales_order_id' IS NOT NULL AND (p_payload->>'sales_order_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_sales_order_id := (p_payload->>'sales_order_id')::UUID;
    END IF;

    -- STEP C & D: Collision-Proof Authoritative Server Sequential Numbering
    v_fy := get_financial_year(v_invoice_date);
    IF v_invoice_type = 'PAKKA_GST' THEN
        v_voucher_seq_type := 'TAX_INVOICE';
        v_prefix := COALESCE(v_store_inv_prefix, 'INV');
    ELSE
        v_voucher_seq_type := 'ESTIMATE_MEMO';
        v_prefix := COALESCE(v_store_memo_prefix, 'EST');
    END IF;

    -- Ensure sequence row exists for (store_id, fy, voucher_type)
    INSERT INTO voucher_sequences (
        store_id, financial_year, voucher_type, prefix, last_seq, next_number, padding
    ) VALUES (
        v_store_id, v_fy, v_voucher_seq_type, v_prefix, 0, 1, 4
    )
    ON CONFLICT (store_id, financial_year, voucher_type) DO UPDATE SET
        prefix = EXCLUDED.prefix;

    -- Lock sequence row with FOR UPDATE
    SELECT
        id,
        GREATEST(COALESCE(last_seq, 0), COALESCE(next_number, 1) - 1),
        COALESCE(padding, 4),
        COALESCE(NULLIF(TRIM(prefix), ''), v_prefix)
    INTO v_seq_id, v_next_seq, v_padding, v_prefix
    FROM voucher_sequences
    WHERE store_id = v_store_id
      AND financial_year = v_fy
      AND voucher_type = v_voucher_seq_type
    FOR UPDATE;

    -- Loop until generated invoice_number is guaranteed unique in invoices for (store_id, invoice_type)
    LOOP
        v_next_seq := v_next_seq + 1;
        v_invoice_number := v_prefix || '/' || v_fy || '/' || LPAD(v_next_seq::TEXT, v_padding, '0');
        EXIT WHEN NOT EXISTS (
            SELECT 1 FROM invoices
            WHERE store_id = v_store_id
              AND invoice_type = v_invoice_type
              AND invoice_number = v_invoice_number
        );
    END LOOP;

    UPDATE voucher_sequences
    SET last_seq = v_next_seq,
        next_number = v_next_seq + 1,
        updated_at = NOW()
    WHERE id = v_seq_id;

    -- Extract subtotal & taxes from payload
    v_subtotal_paise := COALESCE((p_payload->>'subtotal_paise')::BIGINT, v_total_paise);
    v_taxable_paise := COALESCE((p_payload->>'taxable_paise')::BIGINT, (p_payload->>'taxable_value_paise')::BIGINT, v_total_paise);
    IF v_invoice_type = 'PAKKA_GST' THEN
        v_cgst_paise := COALESCE((p_payload->>'cgst_paise')::BIGINT, 0);
        v_sgst_paise := COALESCE((p_payload->>'sgst_paise')::BIGINT, 0);
        v_igst_paise := COALESCE((p_payload->>'igst_paise')::BIGINT, 0);
        v_tax_paise := v_cgst_paise + v_sgst_paise + v_igst_paise;
    END IF;

    -- 1. Insert Master Invoice Record
    INSERT INTO invoices (
        id, store_id, invoice_type, pos_mode, invoice_number, invoice_date,
        party_id, payment_mode, payment_status, total_paise, grand_total_paise,
        paid_amount_paise, balance_amount_paise,
        subtotal_paise, taxable_paise, taxable_value_paise,
        cgst_paise, sgst_paise, igst_paise, tax_paise, round_off_paise,
        cash_tendered_paise, change_returned_paise,
        notes, client_ref, idempotency_key, client_bill_id,
        packed_by, transporter_name, lr_number, vehicle_number, dispatch_mode,
        packing_charges_paise, handling_charges_paise, freight_charges_paise, transport_charges_paise,
        salesman_id, warehouse_id, sales_order_id, status, created_at, updated_at
    ) VALUES (
        gen_random_uuid(), v_store_id, v_invoice_type, v_pos_mode, v_invoice_number, v_invoice_date,
        v_party_id, v_payment_mode, v_payment_status, v_total_paise, v_total_paise,
        v_paid_paise, v_balance_paise,
        v_subtotal_paise, v_taxable_paise, v_taxable_paise,
        v_cgst_paise, v_sgst_paise, v_igst_paise, v_tax_paise, v_round_off_paise,
        v_cash_tendered_paise, v_change_returned_paise,
        v_notes, v_client_ref, v_idempotency_key, v_client_bill_id,
        v_packed_by, v_transporter_name, v_lr_number, v_vehicle_number, v_dispatch_mode,
        v_packing_charges, v_handling_charges, v_freight_charges, v_transport_charges,
        v_salesman_id, v_warehouse_id, v_sales_order_id, 'ACTIVE', NOW(), NOW()
    ) RETURNING id INTO v_invoice_id;

    -- 2. Process Line Items & Perpetual Inventory
    v_items := p_payload->'items';
    IF v_items IS NOT NULL AND jsonb_array_length(v_items) > 0 THEN
        FOR v_idx IN 0..(jsonb_array_length(v_items) - 1) LOOP
            v_item := v_items->v_idx;

            IF (v_item->>'product_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                v_item_product_id := (v_item->>'product_id')::UUID;
            ELSE
                v_item_product_id := gen_random_uuid();
            END IF;

            v_item_variant_id := NULL;
            IF (v_item->>'variant_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                v_item_variant_id := (v_item->>'variant_id')::UUID;
            END IF;

            v_item_size_id := NULL;
            IF (v_item->>'size_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                v_item_size_id := (v_item->>'size_id')::UUID;
            END IF;

            v_item_uom_id := 'e0000000-0000-0000-0000-000000000001'::UUID;
            IF (v_item->>'uom_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                v_item_uom_id := (v_item->>'uom_id')::UUID;
            END IF;

            v_item_qty := COALESCE((v_item->>'quantity_billed')::NUMERIC, (v_item->>'quantity')::NUMERIC, (v_item->>'qty')::NUMERIC, 1);
            v_item_multiplier := COALESCE((v_item->>'conversion_multiplier')::NUMERIC, 1.0);
            v_item_base_qty := v_item_qty * v_item_multiplier;
            v_item_rate_paise := COALESCE((v_item->>'unit_rate_paise')::BIGINT, (v_item->>'rate_paise')::BIGINT, 0);
            v_item_total_paise := COALESCE((v_item->>'total_item_paise')::BIGINT, (v_item->>'total_paise')::BIGINT, (v_item_qty * v_item_rate_paise)::BIGINT);
            v_item_tax_rate := COALESCE((v_item->>'gst_rate')::NUMERIC, (v_item->>'tax_rate')::NUMERIC, 0);
            v_item_taxable_paise := COALESCE((v_item->>'taxable_value_paise')::BIGINT, (v_item->>'taxable_paise')::BIGINT, v_item_total_paise);
            v_item_cgst_paise := COALESCE((v_item->>'cgst_paise')::BIGINT, 0);
            v_item_sgst_paise := COALESCE((v_item->>'sgst_paise')::BIGINT, 0);
            v_item_igst_paise := COALESCE((v_item->>'igst_paise')::BIGINT, 0);

            -- Strict Tax Gate: Estimate Memos MUST have zero tax on every line item
            IF v_invoice_type = 'KACCHA_ESTIMATE' THEN
                v_item_tax_rate := 0;
                v_item_cgst_paise := 0;
                v_item_sgst_paise := 0;
                v_item_igst_paise := 0;
                v_item_taxable_paise := v_item_total_paise;
            END IF;

            v_item_disc_type := COALESCE(v_item->>'discount_type', 'PERCENT');
            v_item_disc_val := COALESCE((v_item->>'discount_value')::NUMERIC, 0);
            v_item_disc_amount_paise := COALESCE((v_item->>'discount_amount_paise')::BIGINT, (v_item->>'discount_paise')::BIGINT, 0);
            v_item_tier_level := COALESCE((v_item->>'tier_level')::INT, 1);
            v_item_desc := COALESCE(v_item->>'description', v_item->>'product_name', 'Billed Item');
            v_item_hsn := v_item->>'hsn_code';

            -- Self-heal product in products table if missing
            IF NOT EXISTS (SELECT 1 FROM products WHERE id = v_item_product_id) THEN
                INSERT INTO products (id, store_id, sku, name, current_stock_base_qty, taxable_rate_paise, memo_rate_paise, is_active)
                VALUES (v_item_product_id, v_store_id, 'ITEM-' || SUBSTRING(v_item_product_id::TEXT FROM 1 FOR 8), v_item_desc, 1000, v_item_rate_paise, v_item_rate_paise, TRUE)
                ON CONFLICT (id) DO NOTHING;
            END IF;

            -- Insert Line Item
            INSERT INTO invoice_items (
                id, invoice_id, product_id, variant_id, size_id, uom_id, tier_level,
                quantity_billed, conversion_multiplier, base_quantity_deducted,
                unit_rate_paise, discount_type, discount_value, discount_percent, discount_paise, discount_amount_paise,
                taxable_value_paise, gst_rate, cgst_paise, sgst_paise, igst_paise, total_item_paise,
                description, hsn_code, created_at
            ) VALUES (
                gen_random_uuid(), v_invoice_id, v_item_product_id, v_item_variant_id, v_item_size_id, v_item_uom_id, v_item_tier_level,
                v_item_qty, v_item_multiplier, v_item_base_qty,
                v_item_rate_paise, v_item_disc_type, v_item_disc_val, v_item_disc_val, v_item_disc_amount_paise, v_item_disc_amount_paise,
                v_item_taxable_paise, v_item_tax_rate, v_item_cgst_paise, v_item_sgst_paise, v_item_igst_paise, v_item_total_paise,
                v_item_desc, v_item_hsn, NOW()
            );

            -- Deduct stock
            UPDATE products
            SET current_stock_base_qty = GREATEST(0, current_stock_base_qty - v_item_base_qty),
                updated_at = NOW()
            WHERE id = v_item_product_id
            RETURNING current_stock_base_qty INTO v_new_stock;

            IF v_item_size_id IS NOT NULL THEN
                UPDATE product_sizes
                SET current_stock_base_qty = GREATEST(0, current_stock_base_qty - v_item_base_qty)
                WHERE id = v_item_size_id;
            END IF;

            IF v_item_variant_id IS NOT NULL THEN
                UPDATE product_variants
                SET current_stock_base_qty = GREATEST(0, current_stock_base_qty - v_item_base_qty)
                WHERE id = v_item_variant_id;
            END IF;

            -- Record stock movement
            INSERT INTO stock_movements (
                id, store_id, product_id, variant_id, size_id, warehouse_id,
                movement_type, reference_type, reference_id, reference_number,
                quantity_base_units, unit_cost_paise, balance_after_base_units,
                notes, created_at
            ) VALUES (
                gen_random_uuid(), v_store_id, v_item_product_id, v_item_variant_id, v_item_size_id, v_warehouse_id,
                'SALE_OUT',
                CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
                v_invoice_id, v_invoice_number,
                -v_item_base_qty, v_item_rate_paise, COALESCE(v_new_stock, 0),
                'Sold on #' || v_invoice_number, NOW()
            );
        END LOOP;
    END IF;

    -- 3. Double-Entry Ledger Posting (Balanced Total Debits = Total Credits)
    v_ledger_book := CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX' ELSE 'MEMO' END;
    v_cash_account_id := get_ledger_account_id(v_store_id, 'ACC-CASH');
    v_bank_account_id := get_ledger_account_id(v_store_id, 'ACC-BANK');
    v_debtors_account_id := get_ledger_account_id(v_store_id, 'ACC-DEBTORS');
    v_sales_account_id := get_ledger_account_id(v_store_id, 'ACC-SALES');
    v_cgst_account_id := get_ledger_account_id(v_store_id, 'ACC-CGST');
    v_sgst_account_id := get_ledger_account_id(v_store_id, 'ACC-SGST');
    v_igst_account_id := get_ledger_account_id(v_store_id, 'ACC-IGST');
    v_round_off_account_id := get_ledger_account_id(v_store_id, 'ACC-ROUNDOFF');

    -- Entry 1: Debit Sundry Debtors (Customer Receivable)
    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise,
        narration, is_reversal, created_at
    ) VALUES (
        v_store_id, v_ledger_book, v_invoice_id, v_invoice_number,
        CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
        v_invoice_date, v_debtors_account_id, v_party_id, v_total_paise, 0,
        'Bill #' || v_invoice_number || ' (' || v_payment_status || ')', FALSE, NOW()
    );

    -- Entry 2: Credit Sales Revenue (Net of Tax and Round-Off)
    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise,
        narration, is_reversal, created_at
    ) VALUES (
        v_store_id, v_ledger_book, v_invoice_id, v_invoice_number,
        CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
        v_invoice_date, v_sales_account_id, NULL, 0, (v_total_paise - v_tax_paise - v_round_off_paise),
        'Revenue from #' || v_invoice_number, FALSE, NOW()
    );

    -- Entry 3: Credit GST Output Liability (if Tax Invoice)
    IF v_invoice_type = 'PAKKA_GST' AND v_tax_paise > 0 THEN
        IF v_is_interstate AND v_igst_paise > 0 THEN
            INSERT INTO ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise,
                narration, is_reversal, created_at
            ) VALUES (
                v_store_id, 'TAX', v_invoice_id, v_invoice_number, 'TAX_INVOICE',
                v_invoice_date, v_igst_account_id, NULL, 0, v_igst_paise,
                'IGST Output on #' || v_invoice_number, FALSE, NOW()
            );
        ELSE
            IF v_cgst_paise > 0 THEN
                INSERT INTO ledger_entries (
                    store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                    entry_date, account_id, party_id, debit_paise, credit_paise,
                    narration, is_reversal, created_at
                ) VALUES (
                    v_store_id, 'TAX', v_invoice_id, v_invoice_number, 'TAX_INVOICE',
                    v_invoice_date, v_cgst_account_id, NULL, 0, v_cgst_paise,
                    'CGST Output on #' || v_invoice_number, FALSE, NOW()
                );
            END IF;
            IF v_sgst_paise > 0 THEN
                INSERT INTO ledger_entries (
                    store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                    entry_date, account_id, party_id, debit_paise, credit_paise,
                    narration, is_reversal, created_at
                ) VALUES (
                    v_store_id, 'TAX', v_invoice_id, v_invoice_number, 'TAX_INVOICE',
                    v_invoice_date, v_sgst_account_id, NULL, 0, v_sgst_paise,
                    'SGST Output on #' || v_invoice_number, FALSE, NOW()
                );
            END IF;
        END IF;
    END IF;

    -- Entry 3b: Round-Off Balancing Entry (Guarantees Total Debits = Total Credits)
    IF v_round_off_paise != 0 THEN
        IF v_round_off_paise > 0 THEN
            INSERT INTO ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise,
                narration, is_reversal, created_at
            ) VALUES (
                v_store_id, v_ledger_book, v_invoice_id, v_invoice_number,
                CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
                v_invoice_date, v_round_off_account_id, NULL, 0, v_round_off_paise,
                'Round Off Adjustment on #' || v_invoice_number, FALSE, NOW()
            );
        ELSE
            INSERT INTO ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise,
                narration, is_reversal, created_at
            ) VALUES (
                v_store_id, v_ledger_book, v_invoice_id, v_invoice_number,
                CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
                v_invoice_date, v_round_off_account_id, NULL, ABS(v_round_off_paise), 0,
                'Round Off Adjustment on #' || v_invoice_number, FALSE, NOW()
            );
        END IF;
    END IF;

    -- Entry 4: Immediate Payment Settlement (if v_paid_paise > 0)
    IF v_paid_paise > 0 THEN
        v_payment_number := get_next_voucher_number(v_store_id, 'RECEIPT', v_invoice_date);

        -- Debit Cash or Bank
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise,
            narration, is_reversal, created_at
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_payment_number, 'RECEIPT',
            v_invoice_date,
            CASE WHEN v_payment_mode IN ('BANK_TRANSFER', 'UPI') THEN v_bank_account_id ELSE v_cash_account_id END,
            NULL, v_paid_paise, 0,
            'Payment Received on #' || v_invoice_number || ' via ' || v_payment_mode, FALSE, NOW()
        );

        -- Credit Customer (Sundry Debtors) to clear receivable
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise,
            narration, is_reversal, created_at
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_payment_number, 'RECEIPT',
            v_invoice_date, v_debtors_account_id, v_party_id,
            0, v_paid_paise,
            'Payment Receipt against #' || v_invoice_number, FALSE, NOW()
        );

        -- Log in bill_payments
        INSERT INTO bill_payments (
            store_id, invoice_id, party_id, payment_number,
            payment_date, amount_paise, payment_mode, reference_number,
            notes, created_at
        ) VALUES (
            v_store_id, v_invoice_id, v_party_id, v_payment_number,
            v_invoice_date, v_paid_paise, v_payment_mode, v_invoice_number,
            'POS Settlement for #' || v_invoice_number, NOW()
        ) RETURNING id INTO v_payment_id;
    END IF;

    -- 4. Update Customer Outstanding Balance in parties table
    IF v_party_id IS NOT NULL THEN
        UPDATE parties
        SET current_balance_paise = GREATEST(0, COALESCE(current_balance_paise, 0) + v_balance_paise),
            updated_at = NOW()
        WHERE id = v_party_id;
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'idempotent_replay', FALSE,
        'invoice_id', v_invoice_id,
        'invoice_number', v_invoice_number,
        'client_ref', v_client_ref,
        'invoice_type', v_invoice_type,
        'payment_status', v_payment_status,
        'grand_total_paise', v_total_paise,
        'total_paise', v_total_paise,
        'paid_amount_paise', v_paid_paise,
        'balance_due_paise', v_balance_paise,
        'balance_amount_paise', v_balance_paise,
        'message', 'Invoice created and posted to ledger atomically.'
    );
END;
$$;

GRANT EXECUTE ON FUNCTION public.get_next_voucher_number(UUID, VARCHAR, DATE) TO public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_invoice_atomic(JSONB) TO public, anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
