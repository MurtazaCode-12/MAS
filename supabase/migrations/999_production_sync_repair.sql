-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Consolidated Production Repair
-- 999_production_sync_repair.sql
-- Fixes: Schema alignment, Ledger Sync, Overpayment Clamping, RPC Execution
-- ==============================================================================

-- 1. Ensure required columns exist across core relations
ALTER TABLE stores ADD COLUMN IF NOT EXISTS taxable_paise BIGINT DEFAULT 0;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS tax_paise BIGINT DEFAULT 0;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS owner_email VARCHAR(150);
ALTER TABLE stores ADD COLUMN IF NOT EXISTS approval_pin_hash TEXT;
ALTER TABLE stores ADD COLUMN IF NOT EXISTS is_pin_configured BOOLEAN DEFAULT FALSE;

ALTER TABLE parties ADD COLUMN IF NOT EXISTS current_balance_paise BIGINT DEFAULT 0;
ALTER TABLE parties ADD COLUMN IF NOT EXISTS district_id UUID;
ALTER TABLE parties ADD COLUMN IF NOT EXISTS district_name VARCHAR(100);
ALTER TABLE parties ADD COLUMN IF NOT EXISTS area_id UUID;
ALTER TABLE parties ADD COLUMN IF NOT EXISTS area_name VARCHAR(100);
ALTER TABLE parties ADD COLUMN IF NOT EXISTS credit_limit_days INT DEFAULT 0;
ALTER TABLE parties ADD COLUMN IF NOT EXISTS credit_limit_paise BIGINT DEFAULT 0;
ALTER TABLE parties ADD COLUMN IF NOT EXISTS state_code VARCHAR(2) DEFAULT '27';

ALTER TABLE invoices ADD COLUMN IF NOT EXISTS grand_total_paise BIGINT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS paid_amount_paise BIGINT DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS balance_amount_paise BIGINT DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS taxable_paise BIGINT DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS taxable_value_paise BIGINT DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS tax_paise BIGINT DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS cash_tendered_paise BIGINT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS change_returned_paise BIGINT DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS payment_status VARCHAR(20) DEFAULT 'UNPAID';

-- Fix any legacy nulls on grand_total_paise
UPDATE invoices 
SET grand_total_paise = total_paise 
WHERE grand_total_paise IS NULL AND total_paise IS NOT NULL;

-- Repair and re-assert check constraint on paid_amount_paise
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS chk_invoices_paid_amount;
UPDATE invoices 
SET paid_amount_paise = LEAST(GREATEST(0, paid_amount_paise), COALESCE(grand_total_paise, total_paise, 0)),
    balance_amount_paise = GREATEST(0, COALESCE(grand_total_paise, total_paise, 0) - LEAST(GREATEST(0, paid_amount_paise), COALESCE(grand_total_paise, total_paise, 0)))
WHERE paid_amount_paise > COALESCE(grand_total_paise, total_paise, 0) OR paid_amount_paise < 0;

ALTER TABLE invoices ADD CONSTRAINT chk_invoices_paid_amount
    CHECK (paid_amount_paise >= 0 AND paid_amount_paise <= COALESCE(grand_total_paise, total_paise, 0));

-- Ensure voucher_sequences has proper indexes and constraints
ALTER TABLE voucher_sequences ADD COLUMN IF NOT EXISTS prefix VARCHAR(20) DEFAULT 'INV';
ALTER TABLE voucher_sequences ADD COLUMN IF NOT EXISTS padding INT DEFAULT 4;
ALTER TABLE voucher_sequences ADD COLUMN IF NOT EXISTS next_number INT DEFAULT 1;

-- 2. Helper to self-heal and resolve standard ledger accounts
CREATE OR REPLACE FUNCTION public.get_ledger_account_id(p_store_id uuid, p_code character varying)
RETURNS uuid
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_acc_id UUID;
BEGIN
    SELECT id INTO v_acc_id
    FROM ledger_accounts
    WHERE store_id = p_store_id AND code = p_code;

    IF v_acc_id IS NULL THEN
        -- Seed default chart of accounts if missing
        BEGIN
            PERFORM seed_store_ledger_accounts(p_store_id);
        EXCEPTION WHEN OTHERS THEN
            NULL;
        END;

        SELECT id INTO v_acc_id
        FROM ledger_accounts
        WHERE store_id = p_store_id AND code = p_code;

        -- If still null, create emergency system account
        IF v_acc_id IS NULL THEN
            INSERT INTO ledger_accounts (
                store_id, code, name, account_group, sub_group, is_system_account, is_active
            ) VALUES (
                p_store_id, p_code, REPLACE(p_code, '-', ' '), 
                CASE 
                    WHEN p_code LIKE 'ACC-DEBTORS%' OR p_code LIKE 'ACC-CASH%' OR p_code LIKE 'ACC-BANK%' THEN 'ASSET'
                    WHEN p_code LIKE 'ACC-CGST%' OR p_code LIKE 'ACC-SGST%' OR p_code LIKE 'ACC-IGST%' THEN 'LIABILITY'
                    WHEN p_code LIKE 'ACC-SALES%' THEN 'INCOME'
                    ELSE 'EXPENSE'
                END,
                'System Generated', TRUE, TRUE
            )
            ON CONFLICT (store_id, code) DO UPDATE SET is_active = TRUE
            RETURNING id INTO v_acc_id;
        END IF;
    END IF;

    RETURN v_acc_id;
END;
$$;

-- 3. Self-healing sequential voucher generator
CREATE OR REPLACE FUNCTION public.get_next_voucher_number(p_store_id uuid, p_voucher_type character varying, p_date date DEFAULT CURRENT_DATE)
RETURNS character varying
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_fy VARCHAR(20);
    v_prefix VARCHAR(20);
    v_num INT;
    v_padding INT := 4;
    v_seq_id UUID;
    v_full_voucher_no VARCHAR(100);
    v_exists BOOLEAN;
BEGIN
    v_fy := get_financial_year(p_date);
    
    IF UPPER(p_voucher_type) IN ('TAX_INVOICE', 'PAKKA_GST', 'TAX', 'INVOICE') THEN
        v_prefix := 'INV';
    ELSIF UPPER(p_voucher_type) IN ('ESTIMATE_MEMO', 'KACCHA_ESTIMATE', 'MEMO', 'ESTIMATE') THEN
        v_prefix := 'EST';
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
    INSERT INTO voucher_sequences (store_id, financial_year, voucher_type, prefix, next_number, padding)
    VALUES (p_store_id, v_fy, p_voucher_type, v_prefix, 1, v_padding)
    ON CONFLICT (store_id, financial_year, voucher_type) DO UPDATE SET
        prefix = EXCLUDED.prefix
    RETURNING next_number, padding, prefix INTO v_num, v_padding, v_prefix;

    -- Lock sequence row for update
    SELECT id, next_number, padding, prefix
    INTO v_seq_id, v_num, v_padding, v_prefix
    FROM voucher_sequences
    WHERE store_id = p_store_id
      AND financial_year = v_fy
      AND voucher_type = p_voucher_type
    FOR UPDATE;

    -- Guarantee voucher number uniqueness against existing invoices
    LOOP
        v_full_voucher_no := v_prefix || '/' || v_fy || '/' || LPAD(v_num::TEXT, v_padding, '0');
        
        SELECT EXISTS (
            SELECT 1 FROM invoices 
            WHERE store_id = p_store_id 
              AND invoice_number = v_full_voucher_no
        ) INTO v_exists;

        v_num := v_num + 1;
        EXIT WHEN NOT v_exists;
    END LOOP;

    UPDATE voucher_sequences
    SET next_number = v_num,
        updated_at = NOW()
    WHERE id = v_seq_id;

    RETURN v_full_voucher_no;
END;
$$;

-- 4. Single Canonical, Bulletproof create_invoice_atomic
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
    v_created_by UUID;
    v_invoice_id UUID;
    v_voucher_seq_type VARCHAR(50);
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
    v_user_id UUID := NULL;
    v_salesman_id UUID := NULL;
    v_warehouse_id UUID := NULL;
    v_sales_order_id UUID := NULL;
    v_current_stock NUMERIC;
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
    v_invoice_number := NULLIF(TRIM(COALESCE(p_payload->>'invoice_number', '')), '');
    v_payment_mode := COALESCE(p_payload->>'payment_mode', 'CASH');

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

    -- Fetch party state for interstate tax calculation
    SELECT state_code INTO v_store_state FROM stores WHERE id = v_store_id;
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

    -- Auto-Generate Sequential Voucher Number if missing
    IF v_invoice_number IS NULL OR TRIM(v_invoice_number) = '' THEN
        IF v_invoice_type = 'PAKKA_GST' THEN
            v_voucher_seq_type := 'TAX_INVOICE';
        ELSE
            v_voucher_seq_type := 'ESTIMATE_MEMO';
        END IF;
        v_invoice_number := get_next_voucher_number(v_store_id, v_voucher_seq_type, v_invoice_date);
    END IF;

    -- Extract subtotal & taxes from payload or items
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
        notes, packed_by, transporter_name, lr_number, vehicle_number, dispatch_mode,
        packing_charges_paise, handling_charges_paise, freight_charges_paise, transport_charges_paise,
        salesman_id, warehouse_id, sales_order_id, status, created_at, updated_at
    ) VALUES (
        gen_random_uuid(), v_store_id, v_invoice_type, v_pos_mode, v_invoice_number, v_invoice_date,
        v_party_id, v_payment_mode, v_payment_status, v_total_paise, v_total_paise,
        v_paid_paise, v_balance_paise,
        v_subtotal_paise, v_taxable_paise, v_taxable_paise,
        v_cgst_paise, v_sgst_paise, v_igst_paise, v_tax_paise, v_round_off_paise,
        v_cash_tendered_paise, v_change_returned_paise,
        v_notes, v_packed_by, v_transporter_name, v_lr_number, v_vehicle_number, v_dispatch_mode,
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
                'Billed on #' || v_invoice_number, NOW()
            );
        END LOOP;
    END IF;

    -- 3. Double-Entry Accounting Postings to ledger_entries
    v_ledger_book := CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX' ELSE 'MEMO' END;
    v_debtors_account_id := get_ledger_account_id(v_store_id, 'ACC-DEBTORS');
    v_sales_account_id := get_ledger_account_id(v_store_id, CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'ACC-SALES' ELSE 'ACC-SALES-MEMO' END);
    v_cash_account_id := get_ledger_account_id(v_store_id, 'ACC-CASH');
    v_bank_account_id := get_ledger_account_id(v_store_id, 'ACC-BANK');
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
        'invoice_id', v_invoice_id,
        'invoice_number', v_invoice_number,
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

-- 5. Hardened log_bill_payment_atomic
CREATE OR REPLACE FUNCTION public.log_bill_payment_atomic(
    p_invoice_id uuid,
    p_amount_paise bigint,
    p_payment_mode character varying,
    p_payment_date date DEFAULT CURRENT_DATE,
    p_reference_number character varying DEFAULT NULL::character varying,
    p_notes text DEFAULT NULL::text,
    p_user_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_inv RECORD;
    v_party RECORD;
    v_new_paid BIGINT;
    v_new_balance BIGINT;
    v_new_status VARCHAR(20);
    v_payment_number VARCHAR(100);
    v_payment_id UUID;
    v_ledger_book VARCHAR(10);
    v_cash_acc_id UUID;
    v_bank_acc_id UUID;
    v_debtors_acc_id UUID;
BEGIN
    IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
        RAISE EXCEPTION 'Payment amount must be strictly greater than 0 paise.';
    END IF;

    -- 1. Lock invoice row FOR UPDATE
    SELECT * INTO v_inv 
    FROM invoices 
    WHERE id = p_invoice_id 
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Invoice % not found.', p_invoice_id;
    END IF;

    IF v_inv.status IN ('VOIDED', 'CANCELLED') THEN
        RAISE EXCEPTION 'Cannot record payment on a % invoice.', v_inv.status;
    END IF;

    -- Clamped payment calculation
    v_new_paid := LEAST(v_inv.paid_amount_paise + p_amount_paise, COALESCE(v_inv.grand_total_paise, v_inv.total_paise));
    v_new_balance := GREATEST(0, COALESCE(v_inv.grand_total_paise, v_inv.total_paise) - v_new_paid);
    v_new_status := CASE WHEN v_new_balance = 0 THEN 'PAID' ELSE 'PARTIAL' END;

    -- 2. Lock party row FOR UPDATE
    IF v_inv.party_id IS NOT NULL THEN
        SELECT * INTO v_party 
        FROM parties 
        WHERE id = v_inv.party_id 
        FOR UPDATE;
    END IF;

    -- 3. Sequential receipt number
    v_payment_number := get_next_voucher_number(v_inv.store_id, 'RECEIPT', p_payment_date);

    -- 4. Insert into bill_payments
    INSERT INTO bill_payments (
        store_id, invoice_id, party_id, payment_number,
        payment_date, amount_paise, payment_mode, reference_number,
        notes, created_by, created_at
    ) VALUES (
        v_inv.store_id, v_inv.id, v_inv.party_id, v_payment_number,
        p_payment_date, p_amount_paise, p_payment_mode, p_reference_number,
        p_notes, p_user_id, NOW()
    )
    RETURNING id INTO v_payment_id;

    -- 5. Update invoice settlement state
    UPDATE invoices
    SET paid_amount_paise = v_new_paid,
        balance_amount_paise = v_new_balance,
        payment_status = v_new_status,
        updated_at = NOW()
    WHERE id = v_inv.id;

    -- 6. Insert balanced double-entry into ledger_entries
    v_ledger_book := CASE WHEN v_inv.invoice_type = 'PAKKA_GST' THEN 'TAX' ELSE 'MEMO' END;
    v_cash_acc_id := get_ledger_account_id(v_inv.store_id, 'ACC-CASH');
    v_bank_acc_id := get_ledger_account_id(v_inv.store_id, 'ACC-BANK');
    v_debtors_acc_id := get_ledger_account_id(v_inv.store_id, 'ACC-DEBTORS');

    -- DEBIT: Cash or Bank
    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
    ) VALUES (
        v_inv.store_id, v_ledger_book, v_payment_id, v_payment_number, 'RECEIPT',
        p_payment_date,
        CASE WHEN p_payment_mode IN ('BANK_TRANSFER', 'BANK', 'UPI', 'CHEQUE') AND v_bank_acc_id IS NOT NULL 
             THEN v_bank_acc_id ELSE v_cash_acc_id END,
        v_inv.party_id, p_amount_paise, 0,
        'Settlement for ' || CASE WHEN v_inv.invoice_type = 'PAKKA_GST' THEN 'Tax Invoice' ELSE 'Estimate Memo' END || 
        ' #' || v_inv.invoice_number || ' via ' || p_payment_mode,
        FALSE, p_user_id, NOW()
    );

    -- CREDIT: Customer Ledger
    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
    ) VALUES (
        v_inv.store_id, v_ledger_book, v_payment_id, v_payment_number, 'RECEIPT',
        p_payment_date, v_debtors_acc_id, v_inv.party_id,
        0, p_amount_paise,
        'Settlement for ' || CASE WHEN v_inv.invoice_type = 'PAKKA_GST' THEN 'Tax Invoice' ELSE 'Estimate Memo' END || 
        ' #' || v_inv.invoice_number || ' via ' || p_payment_mode,
        FALSE, p_user_id, NOW()
    );

    -- 7. Update Customer Account Balance
    IF v_party.id IS NOT NULL THEN
        UPDATE parties 
        SET current_balance_paise = GREATEST(0, current_balance_paise - p_amount_paise),
            updated_at = NOW()
        WHERE id = v_party.id;
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'payment_id', v_payment_id,
        'payment_number', v_payment_number,
        'new_paid_paise', v_new_paid,
        'new_balance_paise', v_new_balance,
        'payment_status', v_new_status
    );
END;
$$;

-- 6. Hardened void_estimate_memo_atomic
CREATE OR REPLACE FUNCTION public.void_estimate_memo_atomic(
    p_store_id uuid,
    p_invoice_id uuid,
    p_reason text DEFAULT 'Voided from Master Bill Register'::text,
    p_user_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_inv RECORD;
    v_item RECORD;
    v_items_payload JSONB;
    v_party_name VARCHAR(255);
    v_curr_stock NUMERIC;
    v_memo_sales_acc UUID;
    v_debtors_acc UUID;
BEGIN
    SELECT * INTO v_inv
    FROM invoices
    WHERE id = p_invoice_id AND store_id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Document % not found.', p_invoice_id;
    END IF;

    IF v_inv.status = 'VOIDED' THEN
        RAISE EXCEPTION 'Document % is already voided.', v_inv.invoice_number;
    END IF;

    IF v_inv.invoice_type = 'PAKKA_GST' THEN
        RAISE EXCEPTION 'Statutory Tax Invoices cannot be voided. Issue a Credit Note or execute cancellation.';
    END IF;

    SELECT name INTO v_party_name FROM parties WHERE id = v_inv.party_id;

    -- Snapshot items for Recycle Bin
    SELECT jsonb_agg(to_jsonb(i)) INTO v_items_payload
    FROM invoice_items i
    WHERE i.invoice_id = p_invoice_id;

    INSERT INTO voided_documents_archive (
        store_id, document_type, document_id, document_number,
        party_id, party_name, total_paise, deleted_by, deleted_at,
        deletion_reason, document_payload
    ) VALUES (
        p_store_id, 'ESTIMATE_MEMO', v_inv.id, v_inv.invoice_number,
        v_inv.party_id, v_party_name, v_inv.total_paise, p_user_id, NOW(),
        COALESCE(p_reason, 'Voided from Master Bill Register / Recovery Desk'),
        jsonb_build_object('header', to_jsonb(v_inv), 'items', v_items_payload)
    );

    -- Reverse inventory movements
    FOR v_item IN SELECT * FROM invoice_items WHERE invoice_id = p_invoice_id
    LOOP
        UPDATE products 
        SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted,
            updated_at = NOW()
        WHERE id = v_item.product_id
        RETURNING current_stock_base_qty INTO v_curr_stock;

        IF v_item.size_id IS NOT NULL THEN
            UPDATE product_sizes
            SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted
            WHERE id = v_item.size_id;
        END IF;

        IF v_item.variant_id IS NOT NULL THEN
            UPDATE product_variants
            SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted
            WHERE id = v_item.variant_id;
        END IF;

        INSERT INTO stock_movements (
            id, store_id, product_id, variant_id, size_id, warehouse_id,
            movement_type, reference_type, reference_id, reference_number,
            quantity_base_units, unit_cost_paise, balance_after_base_units,
            notes, created_at
        ) VALUES (
            gen_random_uuid(), p_store_id, v_item.product_id, v_item.variant_id, v_item.size_id, v_inv.warehouse_id,
            'VOID_RETURN', 'ESTIMATE_MEMO', v_inv.id, v_inv.invoice_number,
            v_item.base_quantity_deducted, v_item.unit_rate_paise, COALESCE(v_curr_stock, 0),
            'Stock restored upon voiding Estimate Memo #' || v_inv.invoice_number, NOW()
        );
    END LOOP;

    -- Mark as VOIDED
    UPDATE invoices
    SET status = 'VOIDED',
        notes = COALESCE(notes, '') || ' [VOIDED: ' || COALESCE(p_reason, 'Voided by user') || ' at ' || NOW() || ']',
        updated_at = NOW()
    WHERE id = p_invoice_id;

    -- Reversing Double-Entry in MEMO Ledger Book
    v_memo_sales_acc := get_ledger_account_id(p_store_id, 'ACC-SALES-MEMO');
    v_debtors_acc := get_ledger_account_id(p_store_id, 'ACC-DEBTORS');

    -- Reversal DEBIT: Memo Sales Revenue
    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_at
    ) VALUES (
        p_store_id, 'MEMO', v_inv.id, v_inv.invoice_number, 'SALE_REVERSAL',
        CURRENT_DATE, v_memo_sales_acc, v_inv.party_id, COALESCE(v_inv.taxable_value_paise, v_inv.total_paise), 0,
        'REVERSAL: Voided Estimate Memo #' || v_inv.invoice_number, TRUE, NOW()
    );

    -- Reversal CREDIT: Customer Ledger
    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_at
    ) VALUES (
        p_store_id, 'MEMO', v_inv.id, v_inv.invoice_number, 'SALE_REVERSAL',
        CURRENT_DATE, v_debtors_acc, v_inv.party_id, 0, v_inv.total_paise,
        'REVERSAL: Voided Estimate Memo #' || v_inv.invoice_number, TRUE, NOW()
    );

    -- Deduct from Customer Balance if memo was unpaid/partial
    IF v_inv.party_id IS NOT NULL AND v_inv.balance_amount_paise > 0 THEN
        UPDATE parties 
        SET current_balance_paise = GREATEST(0, current_balance_paise - v_inv.balance_amount_paise),
            updated_at = NOW()
        WHERE id = v_inv.party_id;
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'document_id', v_inv.id,
        'document_number', v_inv.invoice_number,
        'status', 'VOIDED',
        'restored_amount_paise', v_inv.total_paise
    );
END;
$$;

-- ==============================================================================
-- 7. ATOMIC GODOWN TRANSFER RPC
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.record_godown_transfer_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_transfer_id UUID := gen_random_uuid();
    v_store_id UUID;
    v_transfer_number VARCHAR(50);
    v_transfer_date DATE;
    v_from_warehouse_id UUID;
    v_to_warehouse_id UUID;
    v_notes TEXT;
    v_items JSONB;
    v_item JSONB;
    v_product_id UUID;
    v_qty NUMERIC(15,4);
    v_created_by UUID := auth.uid();
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    v_transfer_number := TRIM(COALESCE(p_payload->>'transfer_number', 'TR-' || TO_CHAR(NOW(), 'YYYYMMDD-HH24MISS')));
    v_transfer_date := COALESCE(NULLIF(p_payload->>'transfer_date', '')::DATE, CURRENT_DATE);
    v_from_warehouse_id := (p_payload->>'from_warehouse_id')::UUID;
    v_to_warehouse_id := (p_payload->>'to_warehouse_id')::UUID;
    v_notes := p_payload->>'notes';
    v_items := p_payload->'items';

    IF v_store_id IS NULL THEN
        RAISE EXCEPTION 'store_id is required for godown transfer.';
    END IF;
    IF v_from_warehouse_id IS NULL OR v_to_warehouse_id IS NULL THEN
        RAISE EXCEPTION 'Source and Destination warehouses are required.';
    END IF;
    IF v_from_warehouse_id = v_to_warehouse_id THEN
        RAISE EXCEPTION 'Source and Destination warehouses cannot be identical.';
    END IF;
    IF v_items IS NULL OR jsonb_array_length(v_items) = 0 THEN
        RAISE EXCEPTION 'At least one item must be included in the transfer.';
    END IF;

    -- Insert transfer header
    INSERT INTO godown_transfers (
        id, store_id, transfer_number, transfer_date,
        from_warehouse_id, to_warehouse_id, status, notes,
        created_by, created_at
    ) VALUES (
        v_transfer_id, v_store_id, v_transfer_number, v_transfer_date,
        v_from_warehouse_id, v_to_warehouse_id, 'COMPLETED', v_notes,
        v_created_by, NOW()
    );

    -- Process transfer line items
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        v_product_id := (v_item->>'product_id')::UUID;
        v_qty := (v_item->>'quantity_base_units')::NUMERIC(15,4);

        IF v_product_id IS NULL OR v_qty IS NULL OR v_qty <= 0 THEN
            CONTINUE;
        END IF;

        INSERT INTO godown_transfer_items (
            id, transfer_id, product_id, quantity_base_units, created_at
        ) VALUES (
            gen_random_uuid(), v_transfer_id, v_product_id, v_qty, NOW()
        );

        -- Deduct from source warehouse
        INSERT INTO warehouse_stock (warehouse_id, product_id, quantity_base_units, updated_at)
        VALUES (v_from_warehouse_id, v_product_id, -v_qty, NOW())
        ON CONFLICT (warehouse_id, product_id)
        DO UPDATE SET quantity_base_units = warehouse_stock.quantity_base_units - v_qty, updated_at = NOW();

        -- Add to destination warehouse
        INSERT INTO warehouse_stock (warehouse_id, product_id, quantity_base_units, updated_at)
        VALUES (v_to_warehouse_id, v_product_id, v_qty, NOW())
        ON CONFLICT (warehouse_id, product_id)
        DO UPDATE SET quantity_base_units = warehouse_stock.quantity_base_units + v_qty, updated_at = NOW();

        -- Record stock movement
        INSERT INTO stock_movements (
            id, store_id, product_id, warehouse_id, movement_type,
            reference_type, reference_id, reference_number, quantity_base_units,
            notes, created_at
        ) VALUES (
            gen_random_uuid(), v_store_id, v_product_id, v_from_warehouse_id, 'TRANSFER',
            'GODOWN_TRANSFER', v_transfer_id, v_transfer_number, v_qty,
            'Transfer from ' || v_from_warehouse_id || ' to ' || v_to_warehouse_id, NOW()
        );
    END LOOP;

    RETURN jsonb_build_object(
        'success', TRUE,
        'transfer_id', v_transfer_id,
        'transfer_number', v_transfer_number,
        'message', 'Godown transfer recorded successfully.'
    );
END;
$$;

-- ==============================================================================
-- 8. PURGE VOIDED DOCUMENT ATOMIC RPC
-- ==============================================================================
CREATE OR REPLACE FUNCTION public.purge_voided_document_atomic(
    p_store_id UUID,
    p_archive_id UUID,
    p_admin_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    UPDATE voided_documents_archive
    SET is_purged = TRUE,
        purged_by = COALESCE(p_admin_user_id, auth.uid()),
        purged_at = NOW()
    WHERE id = p_archive_id AND (store_id = p_store_id OR p_store_id IS NULL);

    IF NOT FOUND THEN
        DELETE FROM voided_documents_archive WHERE id = p_archive_id;
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'message', 'Document permanently purged from archive.'
    );
END;
$$;

-- Grant EXECUTE to public, authenticated, anon, and service_role
GRANT EXECUTE ON FUNCTION public.get_ledger_account_id(uuid, character varying) TO public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_next_voucher_number(uuid, character varying, date) TO public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_invoice_atomic(JSONB) TO public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.log_bill_payment_atomic(uuid, bigint, character varying, date, character varying, text, uuid) TO public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.void_estimate_memo_atomic(uuid, uuid, text, uuid) TO public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_godown_transfer_atomic(JSONB) TO public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.purge_voided_document_atomic(uuid, uuid, uuid) TO public, anon, authenticated, service_role;

-- 9. Notify PostgREST to immediately refresh its schema cache
NOTIFY pgrst, 'reload schema';
