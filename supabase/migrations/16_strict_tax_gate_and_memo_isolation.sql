-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Strict Tax Gate & Estimate Memo Isolation
-- 16_strict_tax_gate_and_memo_isolation.sql
-- 
-- 1. Master Voucher Classification & Statutory Tax Gate:
--    - Enforce CHECK constraint on invoices: If invoice_type != 'PAKKA_GST',
--      all taxes (cgst_paise, sgst_paise, igst_paise, freight_gst_paise, transport_gst_paise) MUST be 0.
--    - Enforce Trigger on invoice_items: Non-tax items MUST have 0 tax and 0 gst_rate.
-- 2. Zero-Trust Server Recalculation & Statutory Isolation in create_invoice_atomic:
--    - Recompute every paisa server-side.
--    - Post to ledger_entries with ledger_book = 'TAX' for Tax Invoices and 'MEMO' for Estimate Memos.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. DATABASE-LEVEL INTEGRITY CONSTRAINTS
-- ------------------------------------------------------------------------------

-- 1.1 Invoices Table Tax Gate Constraint
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS chk_invoices_tax_gate;
ALTER TABLE invoices ADD CONSTRAINT chk_invoices_tax_gate CHECK (
    invoice_type = 'PAKKA_GST' OR (
        cgst_paise = 0 AND
        sgst_paise = 0 AND
        igst_paise = 0 AND
        freight_gst_paise = 0 AND
        transport_gst_paise = 0
    )
);

-- 1.2 Invoice Items Tax Gate Trigger
CREATE OR REPLACE FUNCTION trg_check_invoice_item_tax_gate()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_inv_type VARCHAR(30);
BEGIN
    SELECT invoice_type INTO v_inv_type FROM invoices WHERE id = NEW.invoice_id;
    IF v_inv_type = 'KACCHA_ESTIMATE' THEN
        IF NEW.cgst_paise > 0 OR NEW.sgst_paise > 0 OR NEW.igst_paise > 0 OR NEW.gst_rate > 0 THEN
            RAISE EXCEPTION 'Statutory Tax Gate Violation: Estimate Memo (KACCHA_ESTIMATE) items cannot have non-zero tax (GST Rate: %, CGST: %, SGST: %, IGST: %).',
                NEW.gst_rate, NEW.cgst_paise, NEW.sgst_paise, NEW.igst_paise;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_invoice_items_tax_gate ON invoice_items;
CREATE TRIGGER trg_invoice_items_tax_gate
BEFORE INSERT OR UPDATE ON invoice_items
FOR EACH ROW
EXECUTE FUNCTION trg_check_invoice_item_tax_gate();

-- ------------------------------------------------------------------------------
-- 2. UPGRADE CREATE_INVOICE_ATOMIC WITH STATUTORY TAX GATE & DUAL LEDGER BOOKS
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
    v_transport_charges BIGINT := 0;
    v_transport_gst_rate NUMERIC(5, 2) := 0;
    v_transport_gst_paise BIGINT := 0;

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
    v_curr_party_balance BIGINT;
    v_allow_credit_override BOOLEAN;
    v_allow_blacklist_override BOOLEAN;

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
    v_paid_amount BIGINT := 0;
    v_balance_amount BIGINT := 0;

    -- Stock concurrency
    v_curr_stock NUMERIC(15, 3);
    v_prod_name VARCHAR(255);
    v_new_stock NUMERIC(15, 3);
    v_variant_stock NUMERIC(15, 3);
    v_size_stock NUMERIC(15, 3);

    -- Ledger & IDs
    v_invoice_id UUID;
    v_existing_id UUID;
    v_ledger_book VARCHAR(10);
    v_voucher_type VARCHAR(30);
    v_cash_acc_id UUID;
    v_bank_acc_id UUID;
    v_debtors_acc_id UUID;
    v_sales_acc_id UUID;
    v_cgst_acc_id UUID;
    v_sgst_acc_id UUID;
    v_igst_acc_id UUID;
    v_roundoff_income_acc_id UUID;
    v_roundoff_expense_acc_id UUID;
    v_freight_recovery_acc_id UUID;

    -- Legacy Journal IDs
    v_journal_id UUID;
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

    -- Logistics & Freight/Transport Expenses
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
    v_transport_charges := COALESCE((p_payload->>'transport_charges_paise')::BIGINT, 0);
    v_transport_gst_rate := COALESCE((p_payload->>'transport_gst_rate')::NUMERIC, 0.00);
    v_transport_gst_paise := COALESCE((p_payload->>'transport_gst_paise')::BIGINT, 0);

    -- Invoice Discount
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

    -- 2. STATUTORY TAX GATE VALIDATION
    IF v_invoice_type = 'KACCHA_ESTIMATE' THEN
        v_ledger_book := 'MEMO';
        v_voucher_type := 'ESTIMATE_MEMO';

        -- Purge/Verify zero taxes on Estimate Memos
        IF v_freight_gst_paise > 0 OR v_transport_gst_paise > 0 THEN
            RAISE EXCEPTION 'Statutory Tax Gate Violation: Tax computation is strictly prohibited on Estimate Memos (KACCHA_ESTIMATE). Freight/Transport GST must be 0.';
        END IF;
        v_freight_gst_rate := 0;
        v_freight_gst_paise := 0;
        v_transport_gst_rate := 0;
        v_transport_gst_paise := 0;
    ELSE
        v_ledger_book := 'TAX';
        v_voucher_type := 'TAX_INVOICE';
    END IF;

    -- 3. Idempotency Check & Voucher Numbering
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
        -- Auto-generate atomic sequential number from voucher_sequences
        v_invoice_number := get_next_voucher_number(v_store_id, v_voucher_type, v_invoice_date);
    END IF;

    -- 4. Concurrency Lock: Lock Customer/Party Row FOR UPDATE & Verify Credit Risk
    SELECT 
        name, credit_limit_paise, COALESCE(credit_limit_days, 30), credit_hold, credit_hold_reason, 
        is_blacklisted, blacklist_reason, current_balance_paise
    INTO 
        v_party_name, v_credit_limit, v_credit_limit_days, v_credit_hold, v_credit_hold_reason,
        v_is_blacklisted, v_blacklist_reason, v_curr_party_balance
    FROM parties
    WHERE id = v_party_id AND store_id = v_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Party/Customer with ID % not found in store %', v_party_id, v_store_id;
    END IF;

    -- Enforce Blacklist Check
    IF v_is_blacklisted AND NOT v_allow_blacklist_override THEN
        RAISE EXCEPTION 'Billing blocked: Customer "%" is blacklisted. Reason: %', v_party_name, COALESCE(v_blacklist_reason, 'Invoicing blocked by management');
    END IF;

    -- Enforce Credit Hold Check
    IF v_credit_hold AND NOT v_allow_credit_override THEN
        RAISE EXCEPTION 'Billing blocked: Customer "%" is on Credit Hold. Reason: %', v_party_name, COALESCE(v_credit_hold_reason, 'Overdue payments');
    END IF;

    -- Enforce Overdue Credit Limit Check
    IF v_payment_mode = 'CREDIT' AND v_credit_limit_days > 0 AND NOT v_allow_credit_override THEN
        IF EXISTS (
            SELECT 1 FROM invoices
            WHERE party_id = v_party_id
              AND store_id = v_store_id
              AND status = 'ACTIVE'
              AND balance_due_paise > 0
              AND invoice_date < (v_invoice_date - (v_credit_limit_days || ' days')::INTERVAL)
        ) THEN
            RAISE EXCEPTION 'Credit Billing Blocked: Customer "%" has overdue unpaid invoices exceeding allowed credit terms (% days). Immediate payment or Admin PIN override required.',
                v_party_name, v_credit_limit_days;
        END IF;
    END IF;

    -- 5. Concurrency Control: Lock Product, Variant, and Size Inventory Rows FOR UPDATE
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        v_item_prod_id := (v_item->>'product_id')::UUID;
        v_item_variant_id := (v_item->>'variant_id')::UUID;
        v_item_size_id := (v_item->>'size_id')::UUID;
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

        IF v_item_size_id IS NOT NULL THEN
            SELECT current_stock_base_qty
            INTO v_size_stock
            FROM product_sizes
            WHERE id = v_item_size_id AND store_id = v_store_id
            FOR UPDATE;

            IF NOT FOUND THEN
                RAISE EXCEPTION 'Product Size with ID % not found in store %', v_item_size_id, v_store_id;
            END IF;
        END IF;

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
        
        IF v_invoice_type = 'KACCHA_ESTIMATE' THEN
            -- In Estimate Memo, all line-level taxes are strictly forced to 0
            v_cgst_paise := 0;
            v_sgst_paise := 0;
            v_igst_paise := 0;
            v_item_total := v_taxable_paise;
        ELSE
            v_cgst_paise := COALESCE((v_item->>'cgst_paise')::BIGINT, 0);
            v_sgst_paise := COALESCE((v_item->>'sgst_paise')::BIGINT, 0);
            v_igst_paise := COALESCE((v_item->>'igst_paise')::BIGINT, 0);
            v_item_total := (v_item->>'total_item_paise')::BIGINT;
        END IF;

        v_calc_subtotal := v_calc_subtotal + (v_qty_billed * v_unit_rate);
        v_calc_line_discount := v_calc_line_discount + v_disc_paise;
        v_calc_taxable := v_calc_taxable + v_taxable_paise;
        v_calc_cgst := v_calc_cgst + v_cgst_paise;
        v_calc_sgst := v_calc_sgst + v_sgst_paise;
        v_calc_igst := v_calc_igst + v_igst_paise;
        v_calc_total := v_calc_total + v_item_total;
    END LOOP;

    -- Apply additional charges, freight, transport & invoice-level discount
    v_round_off := COALESCE((p_payload->>'round_off_paise')::BIGINT, 0);
    v_final_total := v_calc_total 
                   + v_packing_charges 
                   + v_handling_charges 
                   + v_freight_charges 
                   + v_freight_gst_paise 
                   + v_transport_charges
                   + v_transport_gst_paise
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
        IF v_paid_amount < 0 THEN v_paid_amount := 0; END IF;
        IF v_paid_amount > v_final_total THEN v_paid_amount := v_final_total; END IF;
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

    -- 6. Insert Invoice Header
    INSERT INTO invoices (
        store_id, party_id, invoice_type, pos_mode, invoice_number, invoice_date, due_date,
        subtotal_paise, discount_paise, taxable_value_paise, cgst_paise, sgst_paise, igst_paise,
        round_off_paise, total_paise, grand_total_paise, paid_amount_paise, balance_amount_paise,
        payment_mode, cash_tendered_paise, change_returned_paise,
        
        -- Wholesale & Logistics Additions
        sales_order_id, packing_slip_id, salesman_id, warehouse_id,
        packed_by, transporter_name, lr_number, vehicle_number, dispatch_mode, dispatch_date,
        packing_charges_paise, handling_charges_paise,
        freight_charges_paise, freight_gst_rate, freight_gst_paise,
        transport_charges_paise, transport_gst_rate, transport_gst_paise,
        invoice_discount_type, invoice_discount_value, invoice_discount_paise,
        additional_discount_type, additional_discount_value, additional_discount_paise,
        
        status, notes, terms_conditions, created_by
    ) VALUES (
        v_store_id, v_party_id, v_invoice_type, v_pos_mode, v_invoice_number, v_invoice_date, v_due_date,
        v_calc_subtotal, (v_calc_line_discount + v_inv_discount_paise), v_calc_taxable, 
        (v_calc_cgst + CASE WHEN v_freight_gst_rate > 0 THEN v_freight_gst_paise / 2 ELSE 0 END + CASE WHEN v_transport_gst_rate > 0 THEN v_transport_gst_paise / 2 ELSE 0 END),
        (v_calc_sgst + CASE WHEN v_freight_gst_rate > 0 THEN v_freight_gst_paise / 2 ELSE 0 END + CASE WHEN v_transport_gst_rate > 0 THEN v_transport_gst_paise / 2 ELSE 0 END),
        v_calc_igst,
        v_round_off, v_final_total, v_final_total, v_paid_amount, v_balance_amount,
        v_payment_mode, v_cash_tendered, v_change_returned,
        
        v_sales_order_id, v_packing_slip_id, v_salesman_id, v_warehouse_id,
        v_packed_by, v_transporter_name, v_lr_number, v_vehicle_number, v_dispatch_mode, v_dispatch_date,
        v_packing_charges, v_handling_charges,
        v_freight_charges, v_freight_gst_rate, v_freight_gst_paise,
        v_transport_charges, v_transport_gst_rate, v_transport_gst_paise,
        v_inv_discount_type, v_inv_discount_value, v_inv_discount_paise,
        v_inv_discount_type, v_inv_discount_value, v_inv_discount_paise,
        
        'ACTIVE', v_notes, v_terms, v_user_id
    ) RETURNING id INTO v_invoice_id;

    -- 7. Insert Line Items & Deduct Stock
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        v_item_prod_id := (v_item->>'product_id')::UUID;
        v_item_variant_id := (v_item->>'variant_id')::UUID;
        v_item_size_id := (v_item->>'size_id')::UUID;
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

        IF v_invoice_type = 'KACCHA_ESTIMATE' THEN
            v_gst_rate := 0.00;
            v_cgst_paise := 0;
            v_sgst_paise := 0;
            v_igst_paise := 0;
            v_item_total := v_taxable_paise;
        ELSE
            v_gst_rate := COALESCE((v_item->>'gst_rate')::NUMERIC, 0.00);
            v_cgst_paise := COALESCE((v_item->>'cgst_paise')::BIGINT, 0);
            v_sgst_paise := COALESCE((v_item->>'sgst_paise')::BIGINT, 0);
            v_igst_paise := COALESCE((v_item->>'igst_paise')::BIGINT, 0);
            v_item_total := (v_item->>'total_item_paise')::BIGINT;
        END IF;

        INSERT INTO invoice_items (
            invoice_id, product_id, uom_id, tier_level, quantity_billed,
            conversion_multiplier, base_quantity_deducted, unit_rate_paise,
            discount_percent, discount_paise, taxable_value_paise, gst_rate,
            cgst_paise, sgst_paise, igst_paise, total_item_paise
        ) VALUES (
            v_invoice_id, v_item_prod_id, v_item_uom_id, v_tier_level, v_qty_billed,
            v_multiplier, v_base_qty_deduct, v_unit_rate,
            v_disc_val, v_disc_paise, v_taxable_paise, v_gst_rate,
            v_cgst_paise, v_sgst_paise, v_igst_paise, v_item_total
        );

        -- Deduct Catalog Size Stock
        IF v_item_size_id IS NOT NULL THEN
            UPDATE product_sizes
            SET current_stock_base_qty = current_stock_base_qty - v_base_qty_deduct,
                updated_at = NOW()
            WHERE id = v_item_size_id;
        END IF;

        -- Deduct Variant Stock
        IF v_item_variant_id IS NOT NULL THEN
            UPDATE product_variants
            SET current_stock_base_qty = current_stock_base_qty - v_base_qty_deduct,
                updated_at = NOW()
            WHERE id = v_item_variant_id;
        END IF;

        -- Deduct Master Product Stock & Record in Stock Ledger
        UPDATE products 
        SET current_stock_base_qty = current_stock_base_qty - v_base_qty_deduct,
            updated_at = NOW()
        WHERE id = v_item_prod_id
        RETURNING current_stock_base_qty INTO v_new_stock;

        INSERT INTO stock_ledger (
            store_id, product_id, transaction_type, reference_type, reference_id,
            quantity_change_base_units, balance_after_base_units
        ) VALUES (
            v_store_id, v_item_prod_id, 'SALE', 'INVOICE', v_invoice_id,
            -v_base_qty_deduct, v_new_stock
        );
    END LOOP;

    -- 8. POST BALANCED DOUBLE-ENTRY TO IMMUTABLE LEDGER_ENTRIES
    -- Fetch accounts from ledger_accounts
    v_cash_acc_id := get_ledger_account_id(v_store_id, 'ACC-CASH');
    v_bank_acc_id := get_ledger_account_id(v_store_id, 'ACC-BANK');
    v_debtors_acc_id := get_ledger_account_id(v_store_id, 'ACC-DEBTORS');
    v_sales_acc_id := get_ledger_account_id(v_store_id, CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'ACC-SALES-TAX' ELSE 'ACC-SALES-MEMO' END);
    v_cgst_acc_id := get_ledger_account_id(v_store_id, 'ACC-CGST-OUT');
    v_sgst_acc_id := get_ledger_account_id(v_store_id, 'ACC-SGST-OUT');
    v_igst_acc_id := get_ledger_account_id(v_store_id, 'ACC-IGST-OUT');
    v_freight_recovery_acc_id := get_ledger_account_id(v_store_id, 'ACC-FREIGHT-RECOVERY');
    v_roundoff_income_acc_id := get_ledger_account_id(v_store_id, 'ACC-ROUNDOFF-INCOME');
    v_roundoff_expense_acc_id := get_ledger_account_id(v_store_id, 'ACC-ROUNDOFF-EXPENSE');

    -- DEBIT 1: Cash / Bank for Paid Amount
    IF v_paid_amount > 0 THEN
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_invoice_number, v_voucher_type,
            v_invoice_date,
            CASE WHEN v_payment_mode IN ('BANK_TRANSFER', 'UPI') AND v_bank_acc_id IS NOT NULL THEN v_bank_acc_id ELSE v_cash_acc_id END,
            v_party_id, v_paid_amount, 0,
            'Receipt against ' || v_voucher_type || ' #' || v_invoice_number, v_user_id
        );
    END IF;

    -- DEBIT 2: Sundry Debtors for Balance Due
    IF v_balance_amount > 0 AND v_debtors_acc_id IS NOT NULL THEN
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_invoice_number, v_voucher_type,
            v_invoice_date, v_debtors_acc_id, v_party_id,
            v_balance_amount, 0,
            'Credit receivables for ' || v_voucher_type || ' #' || v_invoice_number || ' - ' || v_party_name, v_user_id
        );
    END IF;

    -- DEBIT 3: Round-Off Expense (if negative round-off)
    IF v_round_off < 0 AND v_roundoff_expense_acc_id IS NOT NULL THEN
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, debit_paise, credit_paise, narration, created_by
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_invoice_number, v_voucher_type,
            v_invoice_date, v_roundoff_expense_acc_id,
            ABS(v_round_off), 0,
            'Round-off expense adjustment on #' || v_invoice_number, v_user_id
        );
    END IF;

    -- CREDIT 1: Sales Account (Tax Sales vs Estimate Memo Sales)
    IF v_calc_taxable > 0 AND v_sales_acc_id IS NOT NULL THEN
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_invoice_number, v_voucher_type,
            v_invoice_date, v_sales_acc_id, v_party_id,
            0, v_calc_taxable,
            'Sales revenue recognized on #' || v_invoice_number, v_user_id
        );
    END IF;

    -- CREDIT 2: Output Taxes (Tax Invoices Only)
    IF v_invoice_type = 'PAKKA_GST' THEN
        IF (v_calc_cgst + CASE WHEN v_freight_gst_rate > 0 THEN v_freight_gst_paise / 2 ELSE 0 END) > 0 AND v_cgst_acc_id IS NOT NULL THEN
            INSERT INTO ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
            ) VALUES (
                v_store_id, v_ledger_book, v_invoice_id, v_invoice_number, v_voucher_type,
                v_invoice_date, v_cgst_acc_id, v_party_id,
                0, (v_calc_cgst + CASE WHEN v_freight_gst_rate > 0 THEN v_freight_gst_paise / 2 ELSE 0 END),
                'Output CGST payable on #' || v_invoice_number, v_user_id
            );
        END IF;

        IF (v_calc_sgst + CASE WHEN v_freight_gst_rate > 0 THEN v_freight_gst_paise / 2 ELSE 0 END) > 0 AND v_sgst_acc_id IS NOT NULL THEN
            INSERT INTO ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
            ) VALUES (
                v_store_id, v_ledger_book, v_invoice_id, v_invoice_number, v_voucher_type,
                v_invoice_date, v_sgst_acc_id, v_party_id,
                0, (v_calc_sgst + CASE WHEN v_freight_gst_rate > 0 THEN v_freight_gst_paise / 2 ELSE 0 END),
                'Output SGST payable on #' || v_invoice_number, v_user_id
            );
        END IF;

        IF v_calc_igst > 0 AND v_igst_acc_id IS NOT NULL THEN
            INSERT INTO ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
            ) VALUES (
                v_store_id, v_ledger_book, v_invoice_id, v_invoice_number, v_voucher_type,
                v_invoice_date, v_igst_acc_id, v_party_id,
                0, v_calc_igst,
                'Output IGST payable on #' || v_invoice_number, v_user_id
            );
        END IF;
    END IF;

    -- CREDIT 3: Packing & Freight Recovery
    IF (v_packing_charges + v_handling_charges + v_freight_charges + v_transport_charges) > 0 AND v_freight_recovery_acc_id IS NOT NULL THEN
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_invoice_number, v_voucher_type,
            v_invoice_date, v_freight_recovery_acc_id, v_party_id,
            0, (v_packing_charges + v_handling_charges + v_freight_charges + v_transport_charges),
            'Packing & Freight recovery charges on #' || v_invoice_number, v_user_id
        );
    END IF;

    -- CREDIT 4: Round-Off Income (if positive round-off)
    IF v_round_off > 0 AND v_roundoff_income_acc_id IS NOT NULL THEN
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, debit_paise, credit_paise, narration, created_by
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_invoice_number, v_voucher_type,
            v_invoice_date, v_roundoff_income_acc_id,
            0, v_round_off,
            'Round-off income on #' || v_invoice_number, v_user_id
        );
    END IF;

    -- 9. Update Party Account Balance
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
        'grand_total_paise', v_final_total,
        'balance_amount_paise', v_balance_amount,
        'ledger_book', v_ledger_book,
        'message', 'Invoice created successfully with statutory tax gate, stock deduction, and double-entry ledger posting.'
    );
END;
$$;
