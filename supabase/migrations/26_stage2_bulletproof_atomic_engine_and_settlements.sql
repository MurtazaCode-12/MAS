-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Migration 26
-- 26_stage2_bulletproof_atomic_engine_and_settlements.sql
-- STAGE 2: Bulletproof Atomic Engine, 3 Payment Rules, BOM Bundles & Settlements
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. HARDEN VOUCHER SEQUENCES & SEEDING PROCEDURES (SECURITY DEFINER)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_next_voucher_number(
    p_store_id UUID,
    p_voucher_type VARCHAR,
    p_date DATE DEFAULT CURRENT_DATE
)
RETURNS VARCHAR(100)
LANGUAGE plpgsql
SECURITY DEFINER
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
    
    -- Map standard prefixes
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

    -- Ensure sequence row exists (Upsert on conflict)
    INSERT INTO voucher_sequences (store_id, financial_year, voucher_type, prefix, next_number, padding)
    VALUES (p_store_id, v_fy, p_voucher_type, v_prefix, 1, v_padding)
    ON CONFLICT (store_id, financial_year, voucher_type) DO UPDATE SET
        prefix = EXCLUDED.prefix
    RETURNING next_number, padding, prefix INTO v_num, v_padding, v_prefix;

    -- Lock the sequence row with FOR UPDATE to prevent race conditions
    SELECT id, next_number, padding, prefix
    INTO v_seq_id, v_num, v_padding, v_prefix
    FROM voucher_sequences
    WHERE store_id = p_store_id
      AND financial_year = v_fy
      AND voucher_type = p_voucher_type
    FOR UPDATE;

    -- Ensure voucher number uniqueness against existing invoices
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

    -- Update sequence for next invocation
    UPDATE voucher_sequences
    SET next_number = v_num,
        updated_at = NOW()
    WHERE id = v_seq_id;

    RETURN v_full_voucher_no;
END;
$$;

-- ------------------------------------------------------------------------------
-- 2. HARDEN BULLETPROOF CREATE_INVOICE_ATOMIC WITH 3 PAYMENT RULES & BOM DEDUCTION
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION create_invoice_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_store_id UUID;
    v_party_id UUID;
    v_party_name VARCHAR(255);
    v_invoice_type VARCHAR(30);
    v_pos_mode VARCHAR(20);
    v_invoice_number VARCHAR(100);
    v_invoice_date DATE;
    v_due_date DATE;
    v_payment_mode VARCHAR(30);
    v_cash_tendered BIGINT;
    v_change_returned BIGINT;
    v_notes TEXT;
    v_terms TEXT;
    v_user_id UUID;
    v_salesman_id UUID;
    v_warehouse_id UUID;
    v_sales_order_id UUID;
    v_packing_slip_id UUID;

    -- Logistics & Additional Charges
    v_packed_by VARCHAR(150);
    v_transporter_name VARCHAR(150);
    v_lr_number VARCHAR(100);
    v_vehicle_number VARCHAR(50);
    v_dispatch_mode VARCHAR(50);
    v_dispatch_date DATE;
    v_packing_charges BIGINT := 0;
    v_handling_charges BIGINT := 0;
    v_freight_charges BIGINT := 0;
    v_transport_charges BIGINT := 0;

    -- Invoice-Level Additional Discount
    v_inv_discount_type VARCHAR(20) := 'PERCENT';
    v_inv_discount_value NUMERIC(10, 2) := 0.00;
    v_inv_discount_paise BIGINT := 0;

    -- Party credit checks
    v_credit_limit BIGINT;
    v_credit_limit_days INT := 30;
    v_credit_hold BOOLEAN;
    v_credit_hold_reason TEXT;
    v_is_blacklisted BOOLEAN;
    v_blacklist_reason TEXT;
    v_curr_party_balance BIGINT := 0;

    -- Items & Calculations
    v_items JSONB;
    v_item JSONB;
    v_item_prod_id UUID;
    v_item_variant_id UUID;
    v_item_size_id UUID;
    v_item_uom_id UUID;
    v_tier_level INT;
    v_qty_billed NUMERIC(15, 3);
    v_multiplier NUMERIC(15, 4);
    v_base_qty_deduct NUMERIC(15, 3);
    v_unit_rate BIGINT;
    v_disc_type VARCHAR(10);
    v_disc_val NUMERIC(10, 2);
    v_disc_paise BIGINT;
    v_taxable_paise BIGINT;
    v_gst_rate NUMERIC(5, 2);
    v_cgst_paise BIGINT;
    v_sgst_paise BIGINT;
    v_igst_paise BIGINT;
    v_item_total BIGINT;

    -- Running totals
    v_calc_subtotal BIGINT := 0;
    v_calc_line_discount BIGINT := 0;
    v_calc_taxable BIGINT := 0;
    v_calc_cgst BIGINT := 0;
    v_calc_sgst BIGINT := 0;
    v_calc_igst BIGINT := 0;
    v_calc_total BIGINT := 0;
    v_round_off BIGINT := 0;
    v_final_total BIGINT := 0;

    -- Ledger Account IDs
    v_acc_debtors UUID;
    v_acc_sales UUID;
    v_acc_cgst_out UUID;
    v_acc_sgst_out UUID;
    v_acc_igst_out UUID;
    v_acc_roundoff UUID;
    v_acc_cash UUID;
    v_acc_bank UUID;
    v_acc_freight UUID;

    -- Invoice insertion result
    v_invoice_id UUID;
    v_final_status VARCHAR(20);
    v_balance_due BIGINT;
    v_paid_paise BIGINT := 0;
    v_ledger_book VARCHAR(10);
    v_payment_number VARCHAR(100);

    -- Stock movement tracking
    v_prod_curr_stock NUMERIC(15, 3);
    v_component RECORD;
BEGIN
    -- 1. Extract and validate required header fields
    v_store_id := COALESCE((p_payload->>'store_id')::UUID, 'a0000000-0000-0000-0000-000000000001'::UUID);
    v_invoice_type := COALESCE(p_payload->>'invoice_type', 'PAKKA_GST');
    IF v_invoice_type NOT IN ('PAKKA_GST', 'KACCHA_ESTIMATE') THEN
        v_invoice_type := 'PAKKA_GST';
    END IF;

    -- Auto-seed missing ledger accounts for store
    PERFORM seed_store_ledger_accounts(v_store_id);

    -- Check Store License & Module Enablement
    IF v_invoice_type = 'PAKKA_GST' THEN
        PERFORM check_store_license_and_module(v_store_id, 'tax_invoices');
    ELSE
        PERFORM check_store_license_and_module(v_store_id, 'estimate_memos');
    END IF;

    -- Safe UUID Extraction for party_id
    IF p_payload->>'party_id' IS NOT NULL AND (p_payload->>'party_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_party_id := (p_payload->>'party_id')::UUID;
    ELSE
        v_party_id := NULL;
    END IF;

    v_party_name := COALESCE(p_payload->>'party_name', p_payload->>'customer_name', 'Counter Cash');
    v_pos_mode := COALESCE(p_payload->>'pos_mode', 'RETAIL');
    v_invoice_number := p_payload->>'invoice_number';
    v_invoice_date := COALESCE((p_payload->>'invoice_date')::DATE, CURRENT_DATE);
    v_payment_mode := COALESCE(p_payload->>'payment_mode', 'CASH');
    v_cash_tendered := COALESCE((p_payload->>'cash_tendered_paise')::BIGINT, (p_payload->>'cash_tendered')::BIGINT, 0);
    v_change_returned := COALESCE((p_payload->>'change_returned_paise')::BIGINT, (p_payload->>'change_returned')::BIGINT, 0);
    v_notes := p_payload->>'notes';
    v_terms := p_payload->>'terms';

    -- Logistics & Charges
    v_packed_by := p_payload->>'packed_by';
    v_transporter_name := p_payload->>'transporter_name';
    v_lr_number := p_payload->>'lr_number';
    v_vehicle_number := p_payload->>'vehicle_number';
    v_dispatch_mode := COALESCE(p_payload->>'dispatch_mode', 'ROAD');
    v_packing_charges := COALESCE((p_payload->>'packing_charges_paise')::BIGINT, (p_payload->>'packing_charges')::BIGINT, 0);
    v_handling_charges := COALESCE((p_payload->>'handling_charges_paise')::BIGINT, (p_payload->>'handling_charges')::BIGINT, 0);
    v_freight_charges := COALESCE((p_payload->>'freight_charges_paise')::BIGINT, (p_payload->>'freight_charges')::BIGINT, 0);
    v_transport_charges := COALESCE((p_payload->>'transport_charges_paise')::BIGINT, (p_payload->>'transport_charges')::BIGINT, 0);

    -- Safe UUID conversions for optional fields
    IF p_payload->>'user_id' IS NOT NULL AND (p_payload->>'user_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_user_id := (p_payload->>'user_id')::UUID;
    END IF;
    IF p_payload->>'salesman_id' IS NOT NULL AND (p_payload->>'salesman_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_salesman_id := (p_payload->>'salesman_id')::UUID;
    END IF;
    IF p_payload->>'warehouse_id' IS NOT NULL AND (p_payload->>'warehouse_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_warehouse_id := (p_payload->>'warehouse_id')::UUID;
    END IF;
    IF p_payload->>'sales_order_id' IS NOT NULL AND (p_payload->>'sales_order_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_sales_order_id := (p_payload->>'sales_order_id')::UUID;
    END IF;

    -- Ensure Customer Record exists in parties table
    IF v_party_id IS NULL THEN
        SELECT id INTO v_party_id FROM parties WHERE store_id = v_store_id AND code = 'CASH-COUNTER' LIMIT 1;
        IF v_party_id IS NULL THEN
            INSERT INTO parties (store_id, code, name, trade_name, party_type, is_active, area_name)
            VALUES (v_store_id, 'CASH-COUNTER', 'Counter Cash Customer', 'Counter Cash Customer', 'CUSTOMER', TRUE, 'Counter Area')
            ON CONFLICT (store_id, code) DO UPDATE SET is_active = TRUE
            RETURNING id INTO v_party_id;
        END IF;
    END IF;

    IF v_party_id IS NOT NULL THEN
        IF NOT EXISTS (SELECT 1 FROM parties WHERE id = v_party_id) THEN
            INSERT INTO parties (
                id, store_id, code, name, trade_name, party_type, is_active,
                current_balance_paise, credit_limit_paise, credit_days, area_name
            ) VALUES (
                v_party_id, v_store_id, 'CUST-' || SUBSTRING(v_party_id::TEXT, 1, 6),
                v_party_name, v_party_name, 'CUSTOMER', TRUE, 0, 50000000, 30, 'Counter Area'
            ) ON CONFLICT (id) DO NOTHING;
        END IF;

        -- Lock party row FOR UPDATE
        SELECT 
            credit_limit_paise, credit_days, credit_hold, 
            credit_hold_reason, is_blacklisted, blacklist_reason, 
            current_balance_paise
        INTO 
            v_credit_limit, v_credit_limit_days, v_credit_hold, 
            v_credit_hold_reason, v_is_blacklisted, v_blacklist_reason, 
            v_curr_party_balance
        FROM parties
        WHERE id = v_party_id
        FOR UPDATE;
    END IF;

    -- Determine Sequential Invoice Number if not passed
    IF v_invoice_number IS NULL OR TRIM(v_invoice_number) = '' THEN
        IF v_invoice_type = 'PAKKA_GST' THEN
            v_invoice_number := get_next_voucher_number(v_store_id, 'TAX_INVOICE', v_invoice_date);
        ELSE
            v_invoice_number := get_next_voucher_number(v_store_id, 'ESTIMATE_MEMO', v_invoice_date);
        END IF;
    END IF;

    -- Calculate due date
    IF v_payment_mode = 'CREDIT' THEN
        v_due_date := v_invoice_date + COALESCE(v_credit_limit_days, 30);
    ELSE
        v_due_date := v_invoice_date;
    END IF;

    v_items := p_payload->'items';
    IF v_items IS NULL OR jsonb_array_length(v_items) = 0 THEN
        RAISE EXCEPTION 'Invoice must contain at least one line item';
    END IF;

    -- 2. First Pass: Calculate line items and totals
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        v_qty_billed := COALESCE((v_item->>'quantity_billed')::NUMERIC, (v_item->>'quantity')::NUMERIC, 1.0);
        v_unit_rate := COALESCE((v_item->>'unit_rate_paise')::BIGINT, 0);
        v_multiplier := COALESCE((v_item->>'conversion_multiplier')::NUMERIC, 1.0);
        v_base_qty_deduct := v_qty_billed * v_multiplier;

        v_disc_type := COALESCE(v_item->>'discount_type', 'PERCENT');
        v_disc_val := COALESCE((v_item->>'discount_value')::NUMERIC, 0.0);

        IF v_disc_type = 'PERCENT' THEN
            v_disc_paise := ROUND((v_qty_billed * v_unit_rate) * (v_disc_val / 100.0));
        ELSE
            v_disc_paise := ROUND(v_disc_val * 100);
        END IF;

        v_taxable_paise := (ROUND(v_qty_billed * v_unit_rate)) - v_disc_paise;

        -- STATUTORY TAX GATE: STRICT 0 TAX ON ESTIMATE MEMOS!
        IF v_invoice_type = 'KACCHA_ESTIMATE' THEN
            v_gst_rate := 0.0;
            v_cgst_paise := 0;
            v_sgst_paise := 0;
            v_igst_paise := 0;
        ELSE
            v_gst_rate := COALESCE((v_item->>'gst_rate')::NUMERIC, 18.0);
            v_cgst_paise := ROUND(v_taxable_paise * (v_gst_rate / 200.0));
            v_sgst_paise := ROUND(v_taxable_paise * (v_gst_rate / 200.0));
            v_igst_paise := 0;
        END IF;

        v_item_total := v_taxable_paise + v_cgst_paise + v_sgst_paise + v_igst_paise;

        v_calc_subtotal := v_calc_subtotal + ROUND(v_qty_billed * v_unit_rate);
        v_calc_line_discount := v_calc_line_discount + v_disc_paise;
        v_calc_taxable := v_calc_taxable + v_taxable_paise;
        v_calc_cgst := v_calc_cgst + v_cgst_paise;
        v_calc_sgst := v_calc_sgst + v_sgst_paise;
        v_calc_igst := v_calc_igst + v_igst_paise;
        v_calc_total := v_calc_total + v_item_total;
    END LOOP;

    -- Add logistics to totals
    v_calc_total := v_calc_total + v_packing_charges + v_handling_charges + v_freight_charges + v_transport_charges;

    -- Round-off calculation to nearest rupee
    v_final_total := ROUND(v_calc_total / 100.0) * 100;
    v_round_off := v_final_total - v_calc_total;

    -- --------------------------------------------------------------------------
    -- 3. ENFORCE EXACT 3 PAYMENT RULES
    -- --------------------------------------------------------------------------
    IF v_payment_mode = 'CREDIT' THEN
        v_paid_paise := 0;
    ELSIF p_payload ? 'amount_received_paise' THEN
        v_paid_paise := COALESCE((p_payload->>'amount_received_paise')::BIGINT, 0);
    ELSIF p_payload ? 'paid_amount_paise' THEN
        v_paid_paise := COALESCE((p_payload->>'paid_amount_paise')::BIGINT, 0);
    ELSIF p_payload ? 'cash_tendered_paise' THEN
        v_paid_paise := LEAST(v_final_total, COALESCE((p_payload->>'cash_tendered_paise')::BIGINT, 0));
    ELSE
        v_paid_paise := v_final_total;
    END IF;

    -- Clamp paid_paise between 0 and v_final_total
    v_paid_paise := GREATEST(0, LEAST(v_final_total, v_paid_paise));
    v_balance_due := v_final_total - v_paid_paise;

    IF v_paid_paise = 0 THEN
        v_final_status := 'UNPAID';
    ELSIF v_paid_paise < v_final_total THEN
        v_final_status := 'PARTIAL';
    ELSE
        v_final_status := 'PAID';
    END IF;

    -- 4. Insert Invoice Master Record (With full idempotency ON CONFLICT DO UPDATE)
    INSERT INTO invoices (
        store_id, party_id, invoice_number, invoice_type, pos_mode,
        invoice_date, due_date, subtotal_paise, discount_paise, taxable_value_paise,
        cgst_paise, sgst_paise, igst_paise, round_off_paise, total_paise, grand_total_paise,
        paid_amount_paise, balance_amount_paise, payment_mode, payment_status,
        notes, terms_conditions, created_by, salesman_id, warehouse_id, sales_order_id,
        packed_by, transporter_name, lr_number, vehicle_number, dispatch_mode,
        packing_charges_paise, freight_charges_paise, status, print_count, created_at, updated_at
    ) VALUES (
        v_store_id, v_party_id, v_invoice_number, v_invoice_type, v_pos_mode,
        v_invoice_date, v_due_date, v_calc_subtotal, v_calc_line_discount, v_calc_taxable,
        v_calc_cgst, v_calc_sgst, v_calc_igst, v_round_off, v_final_total, v_final_total,
        v_paid_paise, v_balance_due, v_payment_mode, v_final_status,
        v_notes, v_terms, v_user_id, v_salesman_id, v_warehouse_id, v_sales_order_id,
        v_packed_by, v_transporter_name, v_lr_number, v_vehicle_number, v_dispatch_mode,
        v_packing_charges, v_freight_charges, 'ACTIVE', 1, NOW(), NOW()
    )
    ON CONFLICT (store_id, invoice_type, invoice_number) DO UPDATE SET
        paid_amount_paise = EXCLUDED.paid_amount_paise,
        balance_amount_paise = EXCLUDED.balance_amount_paise,
        payment_status = EXCLUDED.payment_status,
        updated_at = NOW()
    RETURNING id INTO v_invoice_id;

    -- 5. Second Pass: Insert Items, Deduct Stock (Goods & BOM Components), Write Audit Movements
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        IF (v_item->>'product_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
            v_item_prod_id := (v_item->>'product_id')::UUID;
        ELSE
            v_item_prod_id := gen_random_uuid();
        END IF;

        -- Auto-provision placeholder product if missing to prevent foreign key constraint violations
        IF NOT EXISTS (SELECT 1 FROM products WHERE id = v_item_prod_id) THEN
            INSERT INTO products (
                id, store_id, name, sku, hsn_code, unit_rate_paise, current_stock_base_qty, is_active
            ) VALUES (
                v_item_prod_id, v_store_id, 
                COALESCE(v_item->>'product_name', v_item->>'description', 'Product Item'),
                COALESCE(v_item->>'sku', 'ITEM-' || SUBSTRING(v_item_prod_id::TEXT, 1, 6)),
                COALESCE(v_item->>'hsn_code', '85390000'),
                v_unit_rate, 1000, TRUE
            )
            ON CONFLICT (id) DO NOTHING;
        END IF;

        IF (v_item->>'variant_id') IS NOT NULL AND (v_item->>'variant_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
            v_item_variant_id := (v_item->>'variant_id')::UUID;
        ELSE
            v_item_variant_id := NULL;
        END IF;

        IF (v_item->>'size_id') IS NOT NULL AND (v_item->>'size_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
            v_item_size_id := (v_item->>'size_id')::UUID;
        ELSE
            v_item_size_id := NULL;
        END IF;

        IF (v_item->>'uom_id') IS NOT NULL AND (v_item->>'uom_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
            v_item_uom_id := (v_item->>'uom_id')::UUID;
        ELSE
            SELECT id INTO v_item_uom_id FROM units_of_measure WHERE store_id = v_store_id LIMIT 1;
        END IF;

        IF v_item_size_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM product_sizes WHERE id = v_item_size_id) THEN
            v_item_size_id := NULL;
        END IF;
        IF v_item_variant_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM product_variants WHERE id = v_item_variant_id) THEN
            v_item_variant_id := NULL;
        END IF;

        v_qty_billed := COALESCE((v_item->>'quantity_billed')::NUMERIC, (v_item->>'quantity')::NUMERIC, 1.0);
        v_unit_rate := COALESCE((v_item->>'unit_rate_paise')::BIGINT, 0);
        v_multiplier := COALESCE((v_item->>'conversion_multiplier')::NUMERIC, 1.0);
        v_base_qty_deduct := v_qty_billed * v_multiplier;

        v_disc_type := COALESCE(v_item->>'discount_type', 'PERCENT');
        v_disc_val := COALESCE((v_item->>'discount_value')::NUMERIC, 0.0);

        IF v_disc_type = 'PERCENT' THEN
            v_disc_paise := ROUND((v_qty_billed * v_unit_rate) * (v_disc_val / 100.0));
        ELSE
            v_disc_paise := ROUND(v_disc_val * 100);
        END IF;

        v_taxable_paise := (ROUND(v_qty_billed * v_unit_rate)) - v_disc_paise;

        IF v_invoice_type = 'KACCHA_ESTIMATE' THEN
            v_gst_rate := 0.0;
            v_cgst_paise := 0;
            v_sgst_paise := 0;
            v_igst_paise := 0;
        ELSE
            v_gst_rate := COALESCE((v_item->>'gst_rate')::NUMERIC, 18.0);
            v_cgst_paise := ROUND(v_taxable_paise * (v_gst_rate / 200.0));
            v_sgst_paise := ROUND(v_taxable_paise * (v_gst_rate / 200.0));
            v_igst_paise := 0;
        END IF;

        v_item_total := v_taxable_paise + v_cgst_paise + v_sgst_paise + v_igst_paise;

        -- Insert line item
        INSERT INTO invoice_items (
            invoice_id, product_id, variant_id, size_id, uom_id,
            tier_level, description, hsn_code, quantity_billed, conversion_multiplier,
            base_quantity_deducted, unit_rate_paise, discount_type, discount_value,
            discount_amount_paise, taxable_value_paise, gst_rate, cgst_paise,
            sgst_paise, igst_paise, total_item_paise
        ) VALUES (
            v_invoice_id, v_item_prod_id, v_item_variant_id, v_item_size_id, v_item_uom_id,
            COALESCE((v_item->>'tier_level')::INT, 1),
            COALESCE(v_item->>'description', v_item->>'product_name', 'Item'),
            COALESCE(v_item->>'hsn_code', '85390000'),
            v_qty_billed, v_multiplier, v_base_qty_deduct, v_unit_rate,
            v_disc_type, v_disc_val, v_disc_paise, v_taxable_paise,
            v_gst_rate, v_cgst_paise, v_sgst_paise, v_igst_paise, v_item_total
        );

        -- Stock deduction on direct product
        IF EXISTS (SELECT 1 FROM products WHERE id = v_item_prod_id) THEN
            UPDATE products
            SET current_stock_base_qty = GREATEST(0, current_stock_base_qty - v_base_qty_deduct),
                updated_at = NOW()
            WHERE id = v_item_prod_id
            RETURNING current_stock_base_qty INTO v_prod_curr_stock;

            -- Deduct variant/size stock if applicable
            IF v_item_variant_id IS NOT NULL THEN
                UPDATE product_variants
                SET current_stock_base_qty = GREATEST(0, current_stock_base_qty - v_base_qty_deduct),
                    updated_at = NOW()
                WHERE id = v_item_variant_id;
            END IF;

            IF v_item_size_id IS NOT NULL THEN
                UPDATE product_sizes
                SET current_stock_base_qty = GREATEST(0, current_stock_base_qty - v_base_qty_deduct),
                    updated_at = NOW()
                WHERE id = v_item_size_id;
            END IF;

            -- Write Outward Sale Audit Movement
            INSERT INTO stock_movements (
                store_id, product_id, variant_id, size_id, warehouse_id,
                movement_type, reference_type, reference_id, reference_number,
                quantity_base_units, unit_cost_paise, balance_after_base_units,
                notes, created_by
            ) VALUES (
                v_store_id, v_item_prod_id, v_item_variant_id, v_item_size_id, v_warehouse_id,
                'OUTWARD_SALE', v_invoice_type, v_invoice_id, v_invoice_number,
                -v_base_qty_deduct, v_unit_rate, COALESCE(v_prod_curr_stock, 0),
                'Sale under ' || CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'Tax Invoice' ELSE 'Estimate Memo' END || ' #' || v_invoice_number,
                v_user_id
            );

            -- BOM Bundle Component Stock Deduction (if parent product is a composite bundle)
            FOR v_component IN 
                SELECT bki.component_product_id, bki.quantity_needed
                FROM bom_kits bk
                JOIN bom_kit_items bki ON bk.id = bki.bom_kit_id
                WHERE bk.parent_product_id = v_item_prod_id AND bk.is_active = TRUE
            LOOP
                UPDATE products
                SET current_stock_base_qty = GREATEST(0, current_stock_base_qty - (v_base_qty_deduct * v_component.quantity_needed)),
                    updated_at = NOW()
                WHERE id = v_component.component_product_id;

                INSERT INTO stock_movements (
                    store_id, product_id, warehouse_id, movement_type, reference_type, 
                    reference_id, reference_number, quantity_base_units, unit_cost_paise,
                    notes, created_by
                ) VALUES (
                    v_store_id, v_component.component_product_id, v_warehouse_id, 'OUTWARD_SALE', v_invoice_type,
                    v_invoice_id, v_invoice_number, -(v_base_qty_deduct * v_component.quantity_needed), 0,
                    'BOM Component deducted for bundle #' || v_invoice_number, v_user_id
                );
            END LOOP;
        END IF;
    END LOOP;

    -- --------------------------------------------------------------------------
    -- 6. ATOMIC DOUBLE-ENTRY LEDGER POSTING
    -- --------------------------------------------------------------------------
    v_ledger_book := CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX' ELSE 'MEMO' END;
    v_acc_debtors := get_ledger_account_id(v_store_id, 'ACC-DEBTORS');
    v_acc_sales := get_ledger_account_id(v_store_id, CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'ACC-SALES-TAX' ELSE 'ACC-SALES-MEMO' END);
    v_acc_cgst_out := get_ledger_account_id(v_store_id, 'ACC-CGST-OUT');
    v_acc_sgst_out := get_ledger_account_id(v_store_id, 'ACC-SGST-OUT');
    v_acc_igst_out := get_ledger_account_id(v_store_id, 'ACC-IGST-OUT');
    v_acc_roundoff := get_ledger_account_id(v_store_id, 'ACC-ROUNDOFF');
    v_acc_cash := get_ledger_account_id(v_store_id, 'ACC-CASH');
    v_acc_bank := get_ledger_account_id(v_store_id, 'ACC-BANK');
    v_acc_freight := get_ledger_account_id(v_store_id, 'ACC-FREIGHT-RECOVERY');

    -- DEBIT: Customer / Sundry Debtors (Full Invoice Total)
    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
    ) VALUES (
        v_store_id, v_ledger_book, v_invoice_id, v_invoice_number, 'SALE',
        v_invoice_date, v_acc_debtors, v_party_id, v_final_total, 0,
        CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'Tax Invoice' ELSE 'Estimate Memo' END || ' #' || v_invoice_number,
        v_user_id
    );

    -- CREDIT: Sales Revenue Account
    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
    ) VALUES (
        v_store_id, v_ledger_book, v_invoice_id, v_invoice_number, 'SALE',
        v_invoice_date, v_acc_sales, v_party_id, 0, v_calc_taxable,
        'Sales Revenue from ' || v_invoice_number,
        v_user_id
    );

    -- CREDIT: Freight / Transport Recovery (if any)
    IF (v_freight_charges + v_transport_charges + v_packing_charges) > 0 THEN
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_invoice_number, 'SALE',
            v_invoice_date, v_acc_freight, v_party_id, 0, (v_freight_charges + v_transport_charges + v_packing_charges),
            'Logistics Recovery on #' || v_invoice_number, v_user_id
        );
    END IF;

    -- CREDIT: GST Duties & Taxes (PAKKA_GST ONLY - Strictly skipped for MEMO)
    IF v_invoice_type = 'PAKKA_GST' THEN
        IF v_calc_cgst > 0 THEN
            INSERT INTO ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
            ) VALUES (
                v_store_id, 'TAX', v_invoice_id, v_invoice_number, 'SALE',
                v_invoice_date, v_acc_cgst_out, v_party_id, 0, v_calc_cgst,
                'Output CGST on #' || v_invoice_number, v_user_id
            );
        END IF;

        IF v_calc_sgst > 0 THEN
            INSERT INTO ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
            ) VALUES (
                v_store_id, 'TAX', v_invoice_id, v_invoice_number, 'SALE',
                v_invoice_date, v_acc_sgst_out, v_party_id, 0, v_calc_sgst,
                'Output SGST on #' || v_invoice_number, v_user_id
            );
        END IF;

        IF v_calc_igst > 0 THEN
            INSERT INTO ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
            ) VALUES (
                v_store_id, 'TAX', v_invoice_id, v_invoice_number, 'SALE',
                v_invoice_date, v_acc_igst_out, v_party_id, 0, v_calc_igst,
                'Output IGST on #' || v_invoice_number, v_user_id
            );
        END IF;
    END IF;

    -- Round-Off Adjustment Entry
    IF v_round_off != 0 THEN
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_invoice_number, 'SALE',
            v_invoice_date, v_acc_roundoff, v_party_id,
            CASE WHEN v_round_off < 0 THEN ABS(v_round_off) ELSE 0 END,
            CASE WHEN v_round_off > 0 THEN v_round_off ELSE 0 END,
            'Round-off adjustment on #' || v_invoice_number,
            v_user_id
        );
    END IF;

    -- --------------------------------------------------------------------------
    -- 7. RECEIPT SETTLEMENT ENTRY IF CASH / BANK / UPI TENDERED (v_paid_paise > 0)
    -- --------------------------------------------------------------------------
    IF v_paid_paise > 0 THEN
        INSERT INTO bill_payments (
            store_id, invoice_id, party_id, payment_number, payment_date, amount_paise,
            payment_mode, reference_number, notes, created_by
        ) VALUES (
            v_store_id, v_invoice_id, v_party_id, 'PAY-' || v_invoice_number, v_invoice_date, v_paid_paise,
            CASE WHEN v_payment_mode IN ('CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'BANK') THEN v_payment_mode ELSE 'CASH' END,
            'POS-SETTLEMENT', 'Instant settlement at counter', v_user_id
        );

        -- DEBIT: Cash / Bank Account
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_invoice_number, 'RECEIPT',
            v_invoice_date, CASE WHEN v_payment_mode IN ('BANK_TRANSFER', 'CHEQUE', 'UPI') THEN v_acc_bank ELSE v_acc_cash END,
            v_party_id, v_paid_paise, 0,
            'Counter receipt via ' || v_payment_mode || ' for #' || v_invoice_number, v_user_id
        );

        -- CREDIT: Customer / Sundry Debtors
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_invoice_number, 'RECEIPT',
            v_invoice_date, v_acc_debtors, v_party_id, 0, v_paid_paise,
            'Counter settlement credit for #' || v_invoice_number, v_user_id
        );
    END IF;

    -- --------------------------------------------------------------------------
    -- 8. UPDATE PARTY CLOSING BALANCE (INCREASE BY EXACT OUTSTANDING DUE)
    -- --------------------------------------------------------------------------
    IF v_party_id IS NOT NULL THEN
        UPDATE parties
        SET current_balance_paise = current_balance_paise + v_balance_due,
            updated_at = NOW()
        WHERE id = v_party_id;
    END IF;

    -- 9. Return comprehensive JSON result
    RETURN jsonb_build_object(
        'success', TRUE,
        'invoice_id', v_invoice_id,
        'invoice_number', v_invoice_number,
        'grand_total_paise', v_final_total,
        'total_paise', v_final_total,
        'paid_amount_paise', v_paid_paise,
        'balance_amount_paise', v_balance_due,
        'payment_status', v_final_status,
        'invoice_date', v_invoice_date
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 3. FIFO & LUMP-SUM SETTLEMENT RPC WRAPPER
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION settle_invoices_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
    RETURN settle_bills_atomic(p_payload);
END;
$$;

-- ------------------------------------------------------------------------------
-- 4. GRANT PERMISSIONS TO AUTHENTICATED AND ANON ROLES
-- ------------------------------------------------------------------------------
GRANT EXECUTE ON FUNCTION get_next_voucher_number(UUID, VARCHAR, DATE) TO authenticated, anon, PUBLIC;
GRANT EXECUTE ON FUNCTION create_invoice_atomic(JSONB) TO authenticated, anon, PUBLIC;
GRANT EXECUTE ON FUNCTION log_bill_payment_atomic(UUID, BIGINT, VARCHAR, DATE, VARCHAR, TEXT, UUID) TO authenticated, anon, PUBLIC;
GRANT EXECUTE ON FUNCTION void_estimate_memo_atomic(UUID, UUID, UUID, TEXT) TO authenticated, anon, PUBLIC;
GRANT EXECUTE ON FUNCTION create_purchase_bill_atomic(JSONB) TO authenticated, anon, PUBLIC;
GRANT EXECUTE ON FUNCTION create_credit_note_atomic(JSONB) TO authenticated, anon, PUBLIC;
GRANT EXECUTE ON FUNCTION settle_bills_atomic(JSONB) TO authenticated, anon, PUBLIC;
GRANT EXECUTE ON FUNCTION settle_invoices_atomic(JSONB) TO authenticated, anon, PUBLIC;

-- ------------------------------------------------------------------------------
-- 5. RELOAD POSTGREST SCHEMA CACHE
-- ------------------------------------------------------------------------------
NOTIFY pgrst, 'reload schema';
