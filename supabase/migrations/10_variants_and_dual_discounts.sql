-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Product Variants & Dual Discounts Upgrade
-- Migration: 10_variants_and_dual_discounts.sql
-- Supports:
-- 1. product_variants table (Type + Size matrix, dual rates, RLS, stock)
-- 2. Line-item & Invoice-level dual discounts (PERCENT & FLAT)
-- 3. create_invoice_atomic with variant locking & Discount Allowed ledger lines
-- 4. void_invoice_atomic restoring variant stock
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. PRODUCT VARIANTS TABLE
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS product_variants (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    variant_type VARCHAR(100) NOT NULL, -- e.g. "Matte", "Glossy", "Heavy Duty", "Cotton"
    size VARCHAR(100) NOT NULL,         -- e.g. "10mm", "XL", "4x2 ft", "500ml"
    sku VARCHAR(100),
    barcode VARCHAR(100),
    taxable_rate_paise BIGINT NOT NULL, -- Rate for Pakka GST Bills
    memo_rate_paise BIGINT NOT NULL,    -- Rate for Kaccha / Delivery Challan
    current_stock_base_qty DECIMAL(12, 3) NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_product_variants_store_product ON product_variants(store_id, product_id);
CREATE INDEX IF NOT EXISTS idx_product_variants_barcode ON product_variants(store_id, barcode);

-- Enable RLS
ALTER TABLE product_variants ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Store access for product_variants" ON product_variants;
CREATE POLICY "Store access for product_variants" ON product_variants
    FOR ALL
    USING (is_store_accessible(store_id))
    WITH CHECK (is_store_accessible(store_id));

-- ------------------------------------------------------------------------------
-- 2. INVOICE_ITEMS & INVOICES COLUMNS FOR DUAL DISCOUNTS
-- ------------------------------------------------------------------------------
ALTER TABLE invoice_items
    ADD COLUMN IF NOT EXISTS variant_id UUID REFERENCES product_variants(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS discount_type VARCHAR(10) DEFAULT 'PERCENT',
    ADD COLUMN IF NOT EXISTS discount_value DECIMAL(10, 2) DEFAULT 0,
    ADD COLUMN IF NOT EXISTS discount_amount_paise BIGINT NOT NULL DEFAULT 0;

ALTER TABLE invoices
    ADD COLUMN IF NOT EXISTS additional_discount_type VARCHAR(10) DEFAULT 'PERCENT',
    ADD COLUMN IF NOT EXISTS additional_discount_value DECIMAL(10, 2) DEFAULT 0,
    ADD COLUMN IF NOT EXISTS additional_discount_paise BIGINT NOT NULL DEFAULT 0;

-- Ensure Discount Allowed account exists in accounts table
DO $$
DECLARE
    v_s RECORD;
    v_grp_id UUID;
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'accounts') THEN
        FOR v_s IN SELECT id FROM stores LOOP
            SELECT id INTO v_grp_id FROM account_groups WHERE store_id = v_s.id AND category = 'EXPENSE' LIMIT 1;
            IF v_grp_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accounts WHERE store_id = v_s.id AND code = 'ACC-DISC-ALLOWED') THEN
                INSERT INTO accounts (store_id, group_id, code, name, account_type, is_active)
                VALUES (v_s.id, v_grp_id, 'ACC-DISC-ALLOWED', 'Discount Allowed', 'EXPENSE', TRUE);
            END IF;
        END LOOP;
    END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 3. UPGRADE CREATE_INVOICE_ATOMIC WITH VARIANT LOCKING & DUAL DISCOUNTS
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
    v_freight_gst_rate NUMERIC(5, 2) := 0;
    v_freight_gst_paise BIGINT := 0;

    -- Invoice-Level Additional Discount
    v_inv_discount_type VARCHAR(20) := 'PERCENT';
    v_inv_discount_value NUMERIC(10, 2) := 0.00;
    v_inv_discount_paise BIGINT := 0;

    -- Party credit checks
    v_credit_limit BIGINT;
    v_credit_hold BOOLEAN;
    v_credit_hold_reason TEXT;
    v_is_blacklisted BOOLEAN;
    v_blacklist_reason TEXT;
    v_curr_party_balance BIGINT;
    v_allow_credit_override BOOLEAN;
    v_allow_blacklist_override BOOLEAN;

    -- Items & Calculations
    v_items JSONB;
    v_item JSONB;
    v_item_prod_id UUID;
    v_item_variant_id UUID;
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
    v_paid_amount BIGINT := 0;
    v_balance_amount BIGINT := 0;

    -- Stock concurrency
    v_curr_stock NUMERIC(15, 3);
    v_prod_name VARCHAR(255);
    v_new_stock NUMERIC(15, 3);
    v_variant_stock NUMERIC(15, 3);

    -- IDs
    v_invoice_id UUID;
    v_existing_id UUID;
    v_journal_id UUID;
    v_voucher_no VARCHAR(100);
    v_cash_acc_id UUID;
    v_bank_acc_id UUID;
    v_debtors_acc_id UUID;
    v_sales_acc_id UUID;
    v_cgst_acc_id UUID;
    v_sgst_acc_id UUID;
    v_igst_acc_id UUID;
    v_roundoff_acc_id UUID;
    v_freight_acc_id UUID;
    v_packing_acc_id UUID;
    v_disc_allowed_acc_id UUID;

    v_total_debits BIGINT := 0;
    v_total_credits BIGINT := 0;
BEGIN
    -- 1. Extract Header Fields
    v_store_id := (p_payload->>'store_id')::UUID;
    v_party_id := (p_payload->>'party_id')::UUID;
    v_invoice_type := COALESCE(p_payload->>'invoice_type', 'PAKKA_GST');
    v_pos_mode := COALESCE(p_payload->>'pos_mode', 'RETAIL');
    v_invoice_number := TRIM(p_payload->>'invoice_number');
    v_invoice_date := COALESCE((p_payload->>'invoice_date')::DATE, CURRENT_DATE);
    v_due_date := (p_payload->>'due_date')::DATE;
    v_payment_mode := COALESCE(p_payload->>'payment_mode', 'CASH');
    v_cash_tendered := COALESCE((p_payload->>'cash_tendered_paise')::BIGINT, 0);
    v_change_returned := COALESCE((p_payload->>'change_returned_paise')::BIGINT, 0);
    v_notes := p_payload->>'notes';
    v_terms := p_payload->>'terms_conditions';
    v_user_id := (p_payload->>'created_by')::UUID;
    v_salesman_id := (p_payload->>'salesman_id')::UUID;
    v_warehouse_id := (p_payload->>'warehouse_id')::UUID;
    v_sales_order_id := (p_payload->>'sales_order_id')::UUID;
    v_packing_slip_id := (p_payload->>'packing_slip_id')::UUID;

    -- Logistics
    v_packed_by := p_payload->>'packed_by';
    v_transporter_name := p_payload->>'transporter_name';
    v_lr_number := p_payload->>'lr_number';
    v_vehicle_number := p_payload->>'vehicle_number';
    v_dispatch_mode := COALESCE(p_payload->>'dispatch_mode', 'ROAD');
    v_dispatch_date := (p_payload->>'dispatch_date')::DATE;
    v_packing_charges := COALESCE((p_payload->>'packing_charges_paise')::BIGINT, 0);
    v_handling_charges := COALESCE((p_payload->>'handling_charges_paise')::BIGINT, 0);
    v_freight_charges := COALESCE((p_payload->>'freight_charges_paise')::BIGINT, 0);
    v_freight_gst_rate := COALESCE((p_payload->>'freight_gst_rate')::NUMERIC, 0.00);
    v_freight_gst_paise := COALESCE((p_payload->>'freight_gst_paise')::BIGINT, 0);

    -- Invoice Discount (support both additional_discount and invoice_discount keys)
    v_inv_discount_type := COALESCE(p_payload->>'additional_discount_type', p_payload->>'invoice_discount_type', 'PERCENT');
    v_inv_discount_value := COALESCE((p_payload->>'additional_discount_value')::NUMERIC, (p_payload->>'invoice_discount_value')::NUMERIC, 0.00);
    v_inv_discount_paise := COALESCE((p_payload->>'additional_discount_paise')::BIGINT, (p_payload->>'invoice_discount_paise')::BIGINT, 0);

    -- Overrides
    v_allow_credit_override := COALESCE((p_payload->>'allow_credit_limit_override')::BOOLEAN, FALSE);
    v_allow_blacklist_override := COALESCE((p_payload->>'allow_blacklist_override')::BOOLEAN, FALSE);

    v_items := p_payload->'items';
    IF jsonb_array_length(v_items) = 0 THEN
        RAISE EXCEPTION 'Invoice must contain at least one line item';
    END IF;

    -- 2. Idempotency Check: prevent duplicate insert if offline queue retries
    IF v_invoice_number IS NOT NULL AND v_invoice_number != '' THEN
        SELECT id INTO v_existing_id 
        FROM invoices 
        WHERE store_id = v_store_id AND invoice_type = v_invoice_type AND invoice_number = v_invoice_number
        LIMIT 1;

        IF v_existing_id IS NOT NULL THEN
            RETURN jsonb_build_object(
                'success', TRUE,
                'invoice_id', v_existing_id,
                'invoice_number', v_invoice_number,
                'idempotent_replay', TRUE,
                'message', 'Invoice already safely recorded.'
            );
        END IF;
    ELSE
        -- Auto-generate number
        v_invoice_number := CASE 
            WHEN v_invoice_type = 'PAKKA_GST' THEN 'INV-' || TO_CHAR(CURRENT_DATE, 'YYYYMMDD') || '-' || LPAD(FLOOR(RANDOM() * 10000)::TEXT, 4, '0')
            ELSE 'EST-' || TO_CHAR(CURRENT_DATE, 'YYYYMMDD') || '-' || LPAD(FLOOR(RANDOM() * 10000)::TEXT, 4, '0')
        END;
    END IF;

    -- 3. Concurrency Lock: Lock Customer/Party Row FOR UPDATE & Verify Credit Risk
    SELECT 
        name, credit_limit_paise, credit_hold, credit_hold_reason, 
        is_blacklisted, blacklist_reason, current_balance_paise
    INTO 
        v_party_name, v_credit_limit, v_credit_hold, v_credit_hold_reason,
        v_is_blacklisted, v_blacklist_reason, v_curr_party_balance
    FROM parties
    WHERE id = v_party_id AND store_id = v_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Party/Customer with ID % not found in store %', v_party_id, v_store_id;
    END IF;

    -- Enforce Blacklist Check
    IF v_is_blacklisted AND NOT v_allow_blacklist_override THEN
        RAISE EXCEPTION 'Billing blocked: Customer "%" is blacklisted. Reason: %', v_party_name, COALESCE(v_blacklist_reason, 'No reason specified');
    END IF;

    -- Enforce Credit Hold Check
    IF v_credit_hold AND NOT v_allow_credit_override THEN
        RAISE EXCEPTION 'Billing blocked: Customer "%" is on Credit Hold. Reason: %', v_party_name, COALESCE(v_credit_hold_reason, 'Overdue payments');
    END IF;

    -- 4. Concurrency Control: Lock Product and Variant Inventory Rows FOR UPDATE
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        v_item_prod_id := (v_item->>'product_id')::UUID;
        v_item_variant_id := (v_item->>'variant_id')::UUID;
        v_qty_billed := (v_item->>'quantity_billed')::NUMERIC;
        v_multiplier := COALESCE((v_item->>'conversion_multiplier')::NUMERIC, 1.0000);
        v_base_qty_deduct := v_qty_billed * v_multiplier;

        SELECT current_stock_base_qty, name 
        INTO v_curr_stock, v_prod_name
        FROM products 
        WHERE id = v_item_prod_id AND store_id = v_store_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Product with ID % not found in store %', v_item_prod_id, v_store_id;
        END IF;

        -- If variant specified, lock the variant row FOR UPDATE
        IF v_item_variant_id IS NOT NULL THEN
            SELECT current_stock_base_qty 
            INTO v_variant_stock 
            FROM product_variants 
            WHERE id = v_item_variant_id AND store_id = v_store_id
            FOR UPDATE;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Product Variant with ID % not found in store %', v_item_variant_id, v_store_id;
            END IF;
        END IF;

        -- Accumulate exact paise values
        v_unit_rate := (v_item->>'unit_rate_paise')::BIGINT;
        v_disc_paise := COALESCE((v_item->>'discount_amount_paise')::BIGINT, (v_item->>'discount_paise')::BIGINT, 0);
        v_taxable_paise := (v_item->>'taxable_value_paise')::BIGINT;
        v_cgst_paise := COALESCE((v_item->>'cgst_paise')::BIGINT, 0);
        v_sgst_paise := COALESCE((v_item->>'sgst_paise')::BIGINT, 0);
        v_igst_paise := COALESCE((v_item->>'igst_paise')::BIGINT, 0);
        v_item_total := (v_item->>'total_item_paise')::BIGINT;

        v_calc_subtotal := v_calc_subtotal + (v_qty_billed * v_unit_rate);
        v_calc_line_discount := v_calc_line_discount + v_disc_paise;
        v_calc_taxable := v_calc_taxable + v_taxable_paise;
        v_calc_cgst := v_calc_cgst + v_cgst_paise;
        v_calc_sgst := v_calc_sgst + v_sgst_paise;
        v_calc_igst := v_calc_igst + v_igst_paise;
        v_calc_total := v_calc_total + v_item_total;
    END LOOP;

    -- Apply additional charges & invoice-level discount
    v_round_off := COALESCE((p_payload->>'round_off_paise')::BIGINT, 0);
    v_final_total := v_calc_total 
                   + v_packing_charges 
                   + v_handling_charges 
                   + v_freight_charges 
                   + v_freight_gst_paise 
                   - v_inv_discount_paise 
                   + v_round_off;

    -- Determine Paid vs. Balance
    IF v_payment_mode = 'CREDIT' THEN
        v_paid_amount := 0;
        v_balance_amount := v_final_total;
    ELSIF v_payment_mode IN ('CASH', 'BANK_TRANSFER', 'UPI') THEN
        v_paid_amount := v_final_total;
        v_balance_amount := 0;
    ELSE
        v_paid_amount := COALESCE((p_payload->>'paid_amount_paise')::BIGINT, v_final_total);
        v_balance_amount := v_final_total - v_paid_amount;
    END IF;

    -- Enforce Credit Limit Check for Credit Extension
    IF v_balance_amount > 0 AND v_credit_limit > 0 THEN
        IF (v_curr_party_balance + v_balance_amount) > v_credit_limit AND NOT v_allow_credit_override THEN
            RAISE EXCEPTION 'Credit limit exceeded for "%". Limit: ₹%, Current Due: ₹%, Bill Balance: ₹%, Total Exposure: ₹%',
                v_party_name,
                (v_credit_limit / 100.0),
                (v_curr_party_balance / 100.0),
                (v_balance_amount / 100.0),
                ((v_curr_party_balance + v_balance_amount) / 100.0);
        END IF;
    END IF;

    -- 5. Insert Invoice Header
    INSERT INTO invoices (
        store_id, party_id, invoice_type, pos_mode, invoice_number, invoice_date, due_date,
        subtotal_paise, discount_paise, taxable_value_paise, cgst_paise, sgst_paise, igst_paise,
        round_off_paise, total_paise, paid_amount_paise, balance_amount_paise,
        payment_mode, cash_tendered_paise, change_returned_paise,
        
        -- Wholesale & Logistics Additions
        sales_order_id, packing_slip_id, salesman_id, warehouse_id,
        packed_by, transporter_name, lr_number, vehicle_number, dispatch_mode, dispatch_date,
        packing_charges_paise, handling_charges_paise, freight_charges_paise, freight_gst_rate, freight_gst_paise,
        invoice_discount_type, invoice_discount_value, invoice_discount_paise,
        additional_discount_type, additional_discount_value, additional_discount_paise,
        
        status, notes, terms_conditions, created_by
    ) VALUES (
        v_store_id, v_party_id, v_invoice_type, v_pos_mode, v_invoice_number, v_invoice_date, v_due_date,
        v_calc_subtotal, (v_calc_line_discount + v_inv_discount_paise), v_calc_taxable, 
        (v_calc_cgst + CASE WHEN v_freight_gst_rate > 0 THEN v_freight_gst_paise / 2 ELSE 0 END),
        (v_calc_sgst + CASE WHEN v_freight_gst_rate > 0 THEN v_freight_gst_paise / 2 ELSE 0 END),
        v_calc_igst,
        v_round_off, v_final_total, v_paid_amount, v_balance_amount,
        v_payment_mode, v_cash_tendered, v_change_returned,
        
        v_sales_order_id, v_packing_slip_id, v_salesman_id, v_warehouse_id,
        v_packed_by, v_transporter_name, v_lr_number, v_vehicle_number, v_dispatch_mode, v_dispatch_date,
        v_packing_charges, v_handling_charges, v_freight_charges, v_freight_gst_rate, v_freight_gst_paise,
        v_inv_discount_type, v_inv_discount_value, v_inv_discount_paise,
        v_inv_discount_type, v_inv_discount_value, v_inv_discount_paise,
        
        'ACTIVE', v_notes, v_terms, v_user_id
    ) RETURNING id INTO v_invoice_id;

    -- 6. Insert Line Items & Deduct Stock
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        v_item_prod_id := (v_item->>'product_id')::UUID;
        v_item_variant_id := (v_item->>'variant_id')::UUID;
        v_item_uom_id := (v_item->>'uom_id')::UUID;
        v_tier_level := COALESCE((v_item->>'tier_level')::INT, 1);
        v_qty_billed := (v_item->>'quantity_billed')::NUMERIC;
        v_multiplier := COALESCE((v_item->>'conversion_multiplier')::NUMERIC, 1.0000);
        v_base_qty_deduct := v_qty_billed * v_multiplier;
        v_unit_rate := (v_item->>'unit_rate_paise')::BIGINT;
        
        v_disc_type := COALESCE(v_item->>'discount_type', 'PERCENT');
        v_disc_val := COALESCE((v_item->>'discount_value')::NUMERIC, (v_item->>'discount_percent')::NUMERIC, 0.00);
        v_disc_paise := COALESCE((v_item->>'discount_amount_paise')::BIGINT, (v_item->>'discount_paise')::BIGINT, 0);
        
        v_taxable_paise := (v_item->>'taxable_value_paise')::BIGINT;
        v_gst_rate := COALESCE((v_item->>'gst_rate')::NUMERIC, 0.00);
        v_cgst_paise := COALESCE((v_item->>'cgst_paise')::BIGINT, 0);
        v_sgst_paise := COALESCE((v_item->>'sgst_paise')::BIGINT, 0);
        v_igst_paise := COALESCE((v_item->>'igst_paise')::BIGINT, 0);
        v_item_total := (v_item->>'total_item_paise')::BIGINT;

        INSERT INTO invoice_items (
            invoice_id, product_id, variant_id, uom_id, tier_level,
            quantity_billed, conversion_multiplier, base_quantity_deducted,
            unit_rate_paise, discount_percent, discount_paise,
            discount_type, discount_value, discount_amount_paise,
            taxable_value_paise, gst_rate, cgst_paise, sgst_paise, igst_paise, total_item_paise
        ) VALUES (
            v_invoice_id, v_item_prod_id, v_item_variant_id, v_item_uom_id, v_tier_level,
            v_qty_billed, v_multiplier, v_base_qty_deduct,
            v_unit_rate, CASE WHEN v_disc_type = 'PERCENT' THEN v_disc_val ELSE 0.00 END, v_disc_paise,
            v_disc_type, v_disc_val, v_disc_paise,
            v_taxable_paise, v_gst_rate, v_cgst_paise, v_sgst_paise, v_igst_paise, v_item_total
        );

        -- Deduct global stock from parent product
        UPDATE products 
        SET current_stock_base_qty = current_stock_base_qty - v_base_qty_deduct,
            updated_at = NOW()
        WHERE id = v_item_prod_id
        RETURNING current_stock_base_qty INTO v_new_stock;

        -- Deduct variant stock if variant selected
        IF v_item_variant_id IS NOT NULL THEN
            UPDATE product_variants
            SET current_stock_base_qty = current_stock_base_qty - v_base_qty_deduct,
                updated_at = NOW()
            WHERE id = v_item_variant_id;
        END IF;

        -- Deduct warehouse-specific stock if warehouse specified
        IF v_warehouse_id IS NOT NULL THEN
            INSERT INTO warehouse_stock (warehouse_id, product_id, quantity_base_units, updated_at)
            VALUES (v_warehouse_id, v_item_prod_id, -v_base_qty_deduct, NOW())
            ON CONFLICT (warehouse_id, product_id)
            DO UPDATE SET 
                quantity_base_units = warehouse_stock.quantity_base_units - v_base_qty_deduct,
                updated_at = NOW();
        END IF;

        -- Record perpetual stock ledger movement
        INSERT INTO stock_ledger (
            store_id, product_id, transaction_type, reference_type, reference_id,
            quantity_change_base_units, balance_after_base_units
        ) VALUES (
            v_store_id, v_item_prod_id, 'SALE', 'INVOICE', v_invoice_id,
            -v_base_qty_deduct, v_new_stock
        );

        -- Update Sales Order fulfillment quantities if linked
        IF v_sales_order_id IS NOT NULL AND v_item->>'sales_order_item_id' IS NOT NULL THEN
            UPDATE sales_order_items
            SET dispatched_qty = dispatched_qty + v_qty_billed
            WHERE id = (v_item->>'sales_order_item_id')::UUID;
        END IF;
    END LOOP;

    -- Update parent Sales Order status if all items dispatched
    IF v_sales_order_id IS NOT NULL THEN
        IF NOT EXISTS (
            SELECT 1 FROM sales_order_items 
            WHERE sales_order_id = v_sales_order_id AND (ordered_qty - dispatched_qty) > 0.001
        ) THEN
            UPDATE sales_orders SET status = 'COMPLETED', updated_at = NOW() WHERE id = v_sales_order_id;
        ELSE
            UPDATE sales_orders SET status = 'PARTIALLY_DISPATCHED', updated_at = NOW() WHERE id = v_sales_order_id;
        END IF;
    END IF;

    -- 7. Strict Double-Entry Posting to Ledger
    SELECT id INTO v_cash_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-CASH' LIMIT 1;
    SELECT id INTO v_bank_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-BANK' LIMIT 1;
    SELECT id INTO v_debtors_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-DEBTORS' LIMIT 1;
    SELECT id INTO v_sales_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-SALES' LIMIT 1;
    SELECT id INTO v_cgst_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-CGST-OUT' LIMIT 1;
    SELECT id INTO v_sgst_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-SGST-OUT' LIMIT 1;
    SELECT id INTO v_igst_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-IGST-OUT' LIMIT 1;
    SELECT id INTO v_roundoff_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-ROUNDOFF' LIMIT 1;
    SELECT id INTO v_freight_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-FREIGHT-OUT' LIMIT 1;
    SELECT id INTO v_packing_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-PACKING-OUT' LIMIT 1;
    SELECT id INTO v_disc_allowed_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-DISC-ALLOWED' LIMIT 1;

    IF v_sales_acc_id IS NOT NULL THEN
        v_voucher_no := 'JV-SL-' || v_invoice_number;
        INSERT INTO journal_entries (
            store_id, voucher_no, voucher_type, entry_date,
            narration, reference_type, reference_id, status, created_by
        ) VALUES (
            v_store_id, v_voucher_no, 'SALES', v_invoice_date,
            'Sales Invoice #' || v_invoice_number || ' - ' || v_party_name, 'INVOICE', v_invoice_id, 'POSTED', v_user_id
        ) RETURNING id INTO v_journal_id;

        -- DEBIT: Cash / Bank (if paid) OR Sundry Debtors (if credit)
        IF v_paid_amount > 0 THEN
            INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
            VALUES (
                v_journal_id, 
                CASE WHEN v_payment_mode IN ('BANK_TRANSFER', 'UPI') AND v_bank_acc_id IS NOT NULL THEN v_bank_acc_id ELSE v_cash_acc_id END, 
                v_paid_amount, 0, 'Receipt against bill #' || v_invoice_number
            );
            v_total_debits := v_total_debits + v_paid_amount;
        END IF;

        IF v_balance_amount > 0 AND v_debtors_acc_id IS NOT NULL THEN
            INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
            VALUES (v_journal_id, v_debtors_acc_id, v_balance_amount, 0, 'Credit receivable on bill #' || v_invoice_number);
            v_total_debits := v_total_debits + v_balance_amount;
        END IF;

        -- DEBIT: Discount Allowed (if expense account exists & additional discount given)
        IF v_inv_discount_paise > 0 AND v_disc_allowed_acc_id IS NOT NULL THEN
            INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
            VALUES (v_journal_id, v_disc_allowed_acc_id, v_inv_discount_paise, 0, 'Additional discount on bill #' || v_invoice_number);
            v_total_debits := v_total_debits + v_inv_discount_paise;

            -- CREDIT: Sales Revenue at Gross Taxable Value
            INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
            VALUES (v_journal_id, v_sales_acc_id, 0, v_calc_taxable, 'Sales revenue for bill #' || v_invoice_number);
            v_total_credits := v_total_credits + v_calc_taxable;
        ELSE
            -- CREDIT: Sales Revenue at Net Taxable Value
            INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
            VALUES (v_journal_id, v_sales_acc_id, 0, (v_calc_taxable - v_inv_discount_paise), 'Net sales revenue for bill #' || v_invoice_number);
            v_total_credits := v_total_credits + (v_calc_taxable - v_inv_discount_paise);
        END IF;

        -- CREDIT: Taxes
        IF v_calc_cgst > 0 AND v_cgst_acc_id IS NOT NULL THEN
            INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
            VALUES (v_journal_id, v_cgst_acc_id, 0, v_calc_cgst, 'Output CGST for bill #' || v_invoice_number);
            v_total_credits := v_total_credits + v_calc_cgst;
        END IF;

        IF v_calc_sgst > 0 AND v_sgst_acc_id IS NOT NULL THEN
            INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
            VALUES (v_journal_id, v_sgst_acc_id, 0, v_calc_sgst, 'Output SGST for bill #' || v_invoice_number);
            v_total_credits := v_total_credits + v_calc_sgst;
        END IF;

        IF v_calc_igst > 0 AND v_igst_acc_id IS NOT NULL THEN
            INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
            VALUES (v_journal_id, v_igst_acc_id, 0, v_calc_igst, 'Output IGST for bill #' || v_invoice_number);
            v_total_credits := v_total_credits + v_calc_igst;
        END IF;

        -- CREDIT: Additional Charges (Freight & Packing)
        IF v_freight_charges > 0 AND v_freight_acc_id IS NOT NULL THEN
            INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
            VALUES (v_journal_id, v_freight_acc_id, 0, (v_freight_charges + v_freight_gst_paise), 'Freight recovery #' || v_invoice_number);
            v_total_credits := v_total_credits + (v_freight_charges + v_freight_gst_paise);
        END IF;

        IF (v_packing_charges + v_handling_charges) > 0 AND v_packing_acc_id IS NOT NULL THEN
            INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
            VALUES (v_journal_id, v_packing_acc_id, 0, (v_packing_charges + v_handling_charges), 'Packing charges #' || v_invoice_number);
            v_total_credits := v_total_credits + (v_packing_charges + v_handling_charges);
        END IF;

        -- Round Off Adjustment
        IF v_round_off != 0 AND v_roundoff_acc_id IS NOT NULL THEN
            IF v_round_off > 0 THEN
                INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
                VALUES (v_journal_id, v_roundoff_acc_id, 0, v_round_off, 'Round-off addition');
                v_total_credits := v_total_credits + v_round_off;
            ELSE
                INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
                VALUES (v_journal_id, v_roundoff_acc_id, ABS(v_round_off), 0, 'Round-off discount');
                v_total_debits := v_total_debits + ABS(v_round_off);
            END IF;
        END IF;

        -- Double-Entry Balance Verification
        IF v_total_debits != v_total_credits THEN
            RAISE EXCEPTION 'Double-entry balance violation: Debits (%) != Credits (%)', v_total_debits, v_total_credits;
        END IF;
    END IF;

    -- 8. Update Customer Ledger Balance if Credit Extended
    IF v_balance_amount > 0 THEN
        UPDATE parties 
        SET current_balance_paise = current_balance_paise + v_balance_amount,
            updated_at = NOW()
        WHERE id = v_party_id;
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'invoice_id', v_invoice_id,
        'invoice_number', v_invoice_number,
        'total_paise', v_final_total,
        'message', 'Invoice created atomically with variant stock updates & balanced ledger.'
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 4. UPGRADE VOID_INVOICE_ATOMIC TO RESTORE VARIANT STOCK
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION void_invoice_atomic(
    p_invoice_id UUID,
    p_store_id UUID,
    p_void_reason TEXT,
    p_user_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_inv RECORD;
    v_item RECORD;
    v_new_stock NUMERIC(15, 3);
    v_orig_journal_id UUID;
    v_reversal_journal_id UUID;
    v_orig_line RECORD;
BEGIN
    -- 1. Fetch invoice FOR UPDATE
    SELECT * INTO v_inv
    FROM invoices
    WHERE id = p_invoice_id AND store_id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Invoice not found or does not belong to store';
    END IF;

    IF v_inv.status = 'VOIDED' THEN
        RAISE EXCEPTION 'Invoice is already voided';
    END IF;

    -- 2. Restore inventory for all line items (both product and variant)
    FOR v_item IN SELECT * FROM invoice_items WHERE invoice_id = p_invoice_id
    LOOP
        -- Acquire row lock
        PERFORM 1 FROM products WHERE id = v_item.product_id FOR UPDATE;

        UPDATE products
        SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted,
            updated_at = NOW()
        WHERE id = v_item.product_id
        RETURNING current_stock_base_qty INTO v_new_stock;

        -- If variant was attached, also restore variant stock
        IF v_item.variant_id IS NOT NULL THEN
            UPDATE product_variants
            SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted,
                updated_at = NOW()
            WHERE id = v_item.variant_id;
        END IF;

        -- Record reversal in stock ledger
        INSERT INTO stock_ledger (
            store_id, product_id, transaction_type, reference_type, reference_id,
            quantity_change_base_units, balance_after_base_units
        ) VALUES (
            p_store_id, v_item.product_id, 'VOID_REVERSAL', 'INVOICE', p_invoice_id,
            v_item.base_quantity_deducted, v_new_stock
        );
    END LOOP;

    -- 3. Reverse customer credit balance if bill had an unpaid balance
    IF v_inv.balance_amount_paise > 0 AND v_inv.party_id IS NOT NULL THEN
        UPDATE parties
        SET current_balance_paise = current_balance_paise - v_inv.balance_amount_paise,
            updated_at = NOW()
        WHERE id = v_inv.party_id;
    END IF;

    -- 4. Create Reversing Journal Entry
    SELECT id INTO v_orig_journal_id
    FROM journal_entries
    WHERE reference_id = p_invoice_id AND reference_type = 'INVOICE' AND store_id = p_store_id
    LIMIT 1;

    IF v_orig_journal_id IS NOT NULL THEN
        INSERT INTO journal_entries (
            store_id, voucher_no, voucher_type, entry_date,
            narration, reference_type, reference_id, status, created_by
        ) VALUES (
            p_store_id,
            'REV-' || v_inv.invoice_number,
            'REVERSAL',
            CURRENT_DATE,
            'Void reversal of Invoice #' || v_inv.invoice_number || ' - Reason: ' || COALESCE(p_void_reason, 'No reason given'),
            'INVOICE',
            p_invoice_id,
            'POSTED',
            p_user_id
        ) RETURNING id INTO v_reversal_journal_id;

        -- Reverse all original lines (debits become credits, credits become debits)
        FOR v_orig_line IN SELECT * FROM journal_lines WHERE journal_entry_id = v_orig_journal_id
        LOOP
            INSERT INTO journal_lines (
                journal_entry_id, account_id, debit_paise, credit_paise, line_narration
            ) VALUES (
                v_reversal_journal_id,
                v_orig_line.account_id,
                v_orig_line.credit_paise,
                v_orig_line.debit_paise,
                'Reversal of line: ' || COALESCE(v_orig_line.line_narration, '')
            );
        END LOOP;
    END IF;

    -- 5. Mark invoice as VOIDED
    UPDATE invoices
    SET status = 'VOIDED',
        notes = COALESCE(notes, '') || ' [VOIDED on ' || CURRENT_DATE::TEXT || ': ' || COALESCE(p_void_reason, 'No reason') || ']',
        updated_at = NOW()
    WHERE id = p_invoice_id;

    RETURN jsonb_build_object(
        'success', TRUE,
        'invoice_id', p_invoice_id,
        'status', 'VOIDED',
        'message', 'Invoice voided cleanly. Inventory and ledgers restored.'
    );
END;
$$;
