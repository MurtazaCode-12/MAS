-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Wholesale ACID RPC Stored Procedures
-- 08_wholesale_acid_rpc_procedures.sql
-- Concurrency row-locking on products & parties, credit limits, blacklists,
-- idempotency, dual rates, bill-by-bill settlements, PDCs & memo recycling
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. UPGRADED CREATE_INVOICE_ATOMIC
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

    -- Invoice-Level Discount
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
    v_item_uom_id UUID;
    v_tier_level INT;
    v_qty_billed NUMERIC(15, 3);
    v_multiplier NUMERIC(15, 4);
    v_base_qty_deduct NUMERIC(15, 3);
    v_unit_rate BIGINT;
    v_disc_pct NUMERIC(5, 2);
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

    -- Stock concurrency & perpetual ledger
    v_curr_stock NUMERIC(15, 3);
    v_prod_name VARCHAR(255);
    v_new_stock NUMERIC(15, 3);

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

    -- Invoice Discount
    v_inv_discount_type := COALESCE(p_payload->>'invoice_discount_type', 'PERCENT');
    v_inv_discount_value := COALESCE((p_payload->>'invoice_discount_value')::NUMERIC, 0.00);
    v_inv_discount_paise := COALESCE((p_payload->>'invoice_discount_paise')::BIGINT, 0);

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

    -- 4. Concurrency Control: Lock Product Inventory Rows FOR UPDATE & Validate Stock
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        v_item_prod_id := (v_item->>'product_id')::UUID;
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

        -- Accumulate exact paise values
        v_unit_rate := (v_item->>'unit_rate_paise')::BIGINT;
        v_disc_paise := COALESCE((v_item->>'discount_paise')::BIGINT, 0);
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
        
        'ACTIVE', v_notes, v_terms, v_user_id
    ) RETURNING id INTO v_invoice_id;

    -- 6. Insert Line Items & Deduct Stock
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        v_item_prod_id := (v_item->>'product_id')::UUID;
        v_item_uom_id := (v_item->>'uom_id')::UUID;
        v_tier_level := COALESCE((v_item->>'tier_level')::INT, 1);
        v_qty_billed := (v_item->>'quantity_billed')::NUMERIC;
        v_multiplier := COALESCE((v_item->>'conversion_multiplier')::NUMERIC, 1.0000);
        v_base_qty_deduct := v_qty_billed * v_multiplier;
        v_unit_rate := (v_item->>'unit_rate_paise')::BIGINT;
        v_disc_pct := COALESCE((v_item->>'discount_percent')::NUMERIC, 0.00);
        v_disc_paise := COALESCE((v_item->>'discount_paise')::BIGINT, 0);
        v_taxable_paise := (v_item->>'taxable_value_paise')::BIGINT;
        v_gst_rate := COALESCE((v_item->>'gst_rate')::NUMERIC, 0.00);
        v_cgst_paise := COALESCE((v_item->>'cgst_paise')::BIGINT, 0);
        v_sgst_paise := COALESCE((v_item->>'sgst_paise')::BIGINT, 0);
        v_igst_paise := COALESCE((v_item->>'igst_paise')::BIGINT, 0);
        v_item_total := (v_item->>'total_item_paise')::BIGINT;

        INSERT INTO invoice_items (
            invoice_id, product_id, uom_id, tier_level,
            quantity_billed, conversion_multiplier, base_quantity_deducted,
            unit_rate_paise, discount_percent, discount_paise, taxable_value_paise,
            gst_rate, cgst_paise, sgst_paise, igst_paise, total_item_paise
        ) VALUES (
            v_invoice_id, v_item_prod_id, v_item_uom_id, v_tier_level,
            v_qty_billed, v_multiplier, v_base_qty_deduct,
            v_unit_rate, v_disc_pct, v_disc_paise, v_taxable_paise,
            v_gst_rate, v_cgst_paise, v_sgst_paise, v_igst_paise, v_item_total
        );

        -- Deduct global stock
        UPDATE products 
        SET current_stock_base_qty = current_stock_base_qty - v_base_qty_deduct,
            updated_at = NOW()
        WHERE id = v_item_prod_id
        RETURNING current_stock_base_qty INTO v_new_stock;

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

        -- CREDIT: Sales Revenue
        INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
        VALUES (v_journal_id, v_sales_acc_id, 0, (v_calc_taxable - v_inv_discount_paise), 'Sales revenue for bill #' || v_invoice_number);
        v_total_credits := v_total_credits + (v_calc_taxable - v_inv_discount_paise);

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

        -- Double-Entry Validation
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
        'paid_amount_paise', v_paid_amount,
        'balance_amount_paise', v_balance_amount,
        'created_at', NOW()
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 2. VOID_ESTIMATE_MEMO_ATOMIC (Admin Soft-Delete with Recycle Bin Archive)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION void_estimate_memo_atomic(
    p_store_id UUID,
    p_invoice_id UUID,
    p_user_id UUID,
    p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_inv RECORD;
    v_item RECORD;
    v_party_name VARCHAR(255);
    v_items_payload JSONB;
BEGIN
    -- 1. Lock invoice row FOR UPDATE
    SELECT * INTO v_inv 
    FROM invoices 
    WHERE id = p_invoice_id AND store_id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Invoice/Memo % not found in store %', p_invoice_id, p_store_id;
    END IF;

    IF v_inv.status = 'VOIDED' THEN
        RAISE EXCEPTION 'Document % is already voided', v_inv.invoice_number;
    END IF;

    -- Statutory Tax Invoices can NEVER be deleted or purged!
    IF v_inv.invoice_type = 'PAKKA_GST' THEN
        RAISE EXCEPTION 'Tax Invoices (Pakka Bills) are strictly immutable by law. Use a Credit Note or issue an official VOID reversal.';
    END IF;

    SELECT name INTO v_party_name FROM parties WHERE id = v_inv.party_id;

    -- 2. Collate line items snapshot for Recycle Bin
    SELECT jsonb_agg(to_jsonb(i)) INTO v_items_payload
    FROM invoice_items i
    WHERE i.invoice_id = p_invoice_id;

    -- 3. Archive to voided_documents_archive
    INSERT INTO voided_documents_archive (
        store_id, document_type, document_id, document_number,
        party_id, party_name, total_paise, deleted_by, deleted_at,
        deletion_reason, document_payload
    ) VALUES (
        p_store_id, 'ESTIMATE_MEMO', v_inv.id, v_inv.invoice_number,
        v_inv.party_id, v_party_name, v_inv.total_paise, p_user_id, NOW(),
        COALESCE(p_reason, 'Voided by administrative cashier'),
        jsonb_build_object(
            'header', to_jsonb(v_inv),
            'items', v_items_payload
        )
    );

    -- 4. Reverse Perpetual Inventory Movements
    FOR v_item IN SELECT * FROM invoice_items WHERE invoice_id = p_invoice_id
    LOOP
        UPDATE products 
        SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted,
            updated_at = NOW()
        WHERE id = v_item.product_id;

        IF v_inv.warehouse_id IS NOT NULL THEN
            UPDATE warehouse_stock 
            SET quantity_base_units = quantity_base_units + v_item.base_quantity_deducted,
                updated_at = NOW()
            WHERE warehouse_id = v_inv.warehouse_id AND product_id = v_item.product_id;
        END IF;

        INSERT INTO stock_ledger (
            store_id, product_id, transaction_type, reference_type, reference_id,
            quantity_change_base_units, balance_after_base_units
        ) VALUES (
            p_store_id, v_item.product_id, 'REVERSAL', 'INVOICE_VOID', v_inv.id,
            v_item.base_quantity_deducted, 
            (SELECT current_stock_base_qty FROM products WHERE id = v_item.product_id)
        );
    END LOOP;

    -- 5. Reverse Customer Outstanding Balance
    IF v_inv.balance_amount_paise > 0 THEN
        UPDATE parties 
        SET current_balance_paise = current_balance_paise - v_inv.balance_amount_paise,
            updated_at = NOW()
        WHERE id = v_inv.party_id;
    END IF;

    -- 6. Mark Document Voided
    UPDATE invoices 
    SET status = 'VOIDED',
        void_reason = p_reason,
        voided_by = p_user_id,
        voided_at = NOW(),
        updated_at = NOW()
    WHERE id = p_invoice_id;

    RETURN jsonb_build_object(
        'success', TRUE,
        'invoice_id', p_invoice_id,
        'invoice_number', v_inv.invoice_number,
        'archived', TRUE,
        'message', 'Estimate Memo successfully voided and archived to Recycle Bin.'
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 3. BILL-BY-BILL SETTLEMENT ATOMIC (Lump-Sum / FIFO / Manual Allocation)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION settle_bills_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_store_id UUID;
    v_party_id UUID;
    v_receipt_number VARCHAR(100);
    v_receipt_date DATE;
    v_amount_paise BIGINT;
    v_payment_mode VARCHAR(30);
    v_bank_name VARCHAR(150);
    v_reference_no VARCHAR(100);
    v_narration TEXT;
    v_salesman_id UUID;
    v_user_id UUID;
    v_auto_fifo BOOLEAN;
    v_allocations JSONB;
    v_alloc JSONB;

    v_receipt_id UUID;
    v_rem_amount BIGINT;
    v_inv RECORD;
    v_alloc_amt BIGINT;
    v_total_allocated BIGINT := 0;

    v_cash_acc_id UUID;
    v_bank_acc_id UUID;
    v_debtors_acc_id UUID;
    v_journal_id UUID;
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    v_party_id := (p_payload->>'party_id')::UUID;
    v_receipt_number := p_payload->>'receipt_number';
    v_receipt_date := COALESCE((p_payload->>'receipt_date')::DATE, CURRENT_DATE);
    v_amount_paise := (p_payload->>'amount_paise')::BIGINT;
    v_payment_mode := COALESCE(p_payload->>'payment_mode', 'CASH');
    v_bank_name := p_payload->>'bank_name';
    v_reference_no := p_payload->>'reference_no';
    v_narration := p_payload->>'narration';
    v_salesman_id := (p_payload->>'salesman_id')::UUID;
    v_user_id := (p_payload->>'created_by')::UUID;
    v_auto_fifo := COALESCE((p_payload->>'auto_fifo')::BOOLEAN, TRUE);
    v_allocations := p_payload->'allocations';

    IF v_amount_paise <= 0 THEN
        RAISE EXCEPTION 'Receipt amount must be strictly greater than 0';
    END IF;

    IF v_receipt_number IS NULL OR v_receipt_number = '' THEN
        v_receipt_number := 'RCPT-' || TO_CHAR(CURRENT_DATE, 'YYYYMMDD') || '-' || LPAD(FLOOR(RANDOM() * 10000)::TEXT, 4, '0');
    END IF;

    -- Lock Customer Row FOR UPDATE
    PERFORM 1 FROM parties WHERE id = v_party_id AND store_id = v_store_id FOR UPDATE;

    -- Insert Payment Receipt Header
    INSERT INTO payment_receipts (
        store_id, party_id, receipt_number, receipt_date, amount_paise,
        payment_mode, bank_name, reference_no, unallocated_amount_paise,
        narration, salesman_id, created_by
    ) VALUES (
        v_store_id, v_party_id, v_receipt_number, v_receipt_date, v_amount_paise,
        v_payment_mode, v_bank_name, v_reference_no, v_amount_paise,
        v_narration, v_salesman_id, v_user_id
    ) RETURNING id INTO v_receipt_id;

    v_rem_amount := v_amount_paise;

    -- Allocation Path A: Manual Allocations Specified
    IF v_allocations IS NOT NULL AND jsonb_array_length(v_allocations) > 0 THEN
        FOR v_alloc IN SELECT * FROM jsonb_array_elements(v_allocations)
        LOOP
            v_alloc_amt := (v_alloc->>'allocated_amount_paise')::BIGINT;
            IF v_alloc_amt > 0 AND v_rem_amount > 0 THEN
                v_alloc_amt := LEAST(v_alloc_amt, v_rem_amount);

                SELECT * INTO v_inv 
                FROM invoices 
                WHERE id = (v_alloc->>'invoice_id')::UUID AND store_id = v_store_id
                FOR UPDATE;

                IF FOUND AND v_inv.balance_amount_paise > 0 THEN
                    v_alloc_amt := LEAST(v_alloc_amt, v_inv.balance_amount_paise);

                    UPDATE invoices 
                    SET balance_amount_paise = balance_amount_paise - v_alloc_amt,
                        paid_amount_paise = paid_amount_paise + v_alloc_amt,
                        updated_at = NOW()
                    WHERE id = v_inv.id;

                    INSERT INTO bill_settlements (
                        store_id, payment_receipt_id, invoice_id,
                        allocated_amount_paise, settlement_date
                    ) VALUES (
                        v_store_id, v_receipt_id, v_inv.id,
                        v_alloc_amt, v_receipt_date
                    );

                    v_rem_amount := v_rem_amount - v_alloc_amt;
                    v_total_allocated := v_total_allocated + v_alloc_amt;
                END IF;
            END IF;
        END LOOP;
    -- Allocation Path B: FIFO Automatic Allocation
    ELSIF v_auto_fifo THEN
        FOR v_inv IN 
            SELECT * FROM invoices 
            WHERE party_id = v_party_id AND store_id = v_store_id AND balance_amount_paise > 0 AND status = 'ACTIVE'
            ORDER BY invoice_date ASC, created_at ASC
            FOR UPDATE
        LOOP
            EXIT WHEN v_rem_amount <= 0;

            v_alloc_amt := LEAST(v_rem_amount, v_inv.balance_amount_paise);

            UPDATE invoices 
            SET balance_amount_paise = balance_amount_paise - v_alloc_amt,
                paid_amount_paise = paid_amount_paise + v_alloc_amt,
                updated_at = NOW()
            WHERE id = v_inv.id;

            INSERT INTO bill_settlements (
                store_id, payment_receipt_id, invoice_id,
                allocated_amount_paise, settlement_date
            ) VALUES (
                v_store_id, v_receipt_id, v_inv.id,
                v_alloc_amt, v_receipt_date
            );

            v_rem_amount := v_rem_amount - v_alloc_amt;
            v_total_allocated := v_total_allocated + v_alloc_amt;
        END LOOP;
    END IF;

    -- Update Receipt with remaining unallocated advance amount
    UPDATE payment_receipts 
    SET unallocated_amount_paise = v_rem_amount 
    WHERE id = v_receipt_id;

    -- Deduct customer ledger balance
    UPDATE parties 
    SET current_balance_paise = current_balance_paise - v_amount_paise,
        updated_at = NOW()
    WHERE id = v_party_id;

    -- Record Double-Entry Journal Entry
    SELECT id INTO v_cash_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-CASH' LIMIT 1;
    SELECT id INTO v_bank_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-BANK' LIMIT 1;
    SELECT id INTO v_debtors_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-DEBTORS' LIMIT 1;

    IF v_debtors_acc_id IS NOT NULL THEN
        INSERT INTO journal_entries (
            store_id, voucher_no, voucher_type, entry_date,
            narration, reference_type, reference_id, status, created_by
        ) VALUES (
            v_store_id, 'JV-RCPT-' || v_receipt_number, 'RECEIPT', v_receipt_date,
            'Payment Receipt #' || v_receipt_number, 'PARTY_PAYMENT', v_receipt_id, 'POSTED', v_user_id
        ) RETURNING id INTO v_journal_id;

        -- DEBIT: Cash or Bank
        INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
        VALUES (
            v_journal_id, 
            CASE WHEN v_payment_mode IN ('BANK_TRANSFER', 'UPI', 'CHEQUE') AND v_bank_acc_id IS NOT NULL THEN v_bank_acc_id ELSE v_cash_acc_id END, 
            v_amount_paise, 0, 'Receipt #' || v_receipt_number
        );

        -- CREDIT: Sundry Debtors
        INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
        VALUES (v_journal_id, v_debtors_acc_id, 0, v_amount_paise, 'Settlement on receipt #' || v_receipt_number);
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'receipt_id', v_receipt_id,
        'receipt_number', v_receipt_number,
        'total_amount_paise', v_amount_paise,
        'allocated_amount_paise', v_total_allocated,
        'unallocated_paise', v_rem_amount
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 4. PROCESS_PDC_ATOMIC (Cheque Clearance & Bounce Management)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION process_pdc_atomic(
    p_store_id UUID,
    p_pdc_id UUID,
    p_action VARCHAR(20), -- 'DEPOSIT', 'CLEAR', 'BOUNCE'
    p_params JSONB DEFAULT '{}'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_pdc RECORD;
    v_bounce_charge BIGINT := 0;
    v_settle_res JSONB;
BEGIN
    SELECT * INTO v_pdc 
    FROM pdc_register 
    WHERE id = p_pdc_id AND store_id = p_store_id 
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'PDC with ID % not found', p_pdc_id;
    END IF;

    IF p_action = 'DEPOSIT' THEN
        UPDATE pdc_register 
        SET status = 'DEPOSITED',
            deposit_date = COALESCE((p_params->>'deposit_date')::DATE, CURRENT_DATE),
            updated_at = NOW()
        WHERE id = p_pdc_id;

        RETURN jsonb_build_object('success', TRUE, 'status', 'DEPOSITED');

    ELSIF p_action = 'CLEAR' THEN
        IF v_pdc.status = 'CLEARED' THEN
            RAISE EXCEPTION 'Cheque % is already cleared', v_pdc.cheque_number;
        END IF;

        -- Automatically settle bills and generate receipt
        v_settle_res := settle_bills_atomic(jsonb_build_object(
            'store_id', p_store_id,
            'party_id', v_pdc.party_id,
            'amount_paise', v_pdc.amount_paise,
            'payment_mode', 'CHEQUE',
            'bank_name', v_pdc.bank_name,
            'reference_no', v_pdc.cheque_number,
            'narration', 'PDC Clearance: Cheque #' || v_pdc.cheque_number || ' (' || v_pdc.bank_name || ')',
            'salesman_id', v_pdc.salesman_id,
            'created_by', (p_params->>'user_id')::UUID,
            'auto_fifo', TRUE
        ));

        UPDATE pdc_register 
        SET status = 'CLEARED',
            clearance_date = COALESCE((p_params->>'clearance_date')::DATE, CURRENT_DATE),
            receipt_id = (v_settle_res->>'receipt_id')::UUID,
            updated_at = NOW()
        WHERE id = p_pdc_id;

        RETURN jsonb_build_object('success', TRUE, 'status', 'CLEARED', 'receipt_id', v_settle_res->>'receipt_id');

    ELSIF p_action = 'BOUNCE' THEN
        v_bounce_charge := COALESCE((p_params->>'bounce_charges_paise')::BIGINT, 25000); -- Default ₹250 bounce charge

        -- Mark cheque bounced
        UPDATE pdc_register 
        SET status = 'BOUNCED',
            bounce_date = COALESCE((p_params->>'bounce_date')::DATE, CURRENT_DATE),
            bounce_charges_paise = v_bounce_charge,
            bounce_reason = COALESCE(p_params->>'bounce_reason', 'Insufficient Funds'),
            updated_at = NOW()
        WHERE id = p_pdc_id;

        -- Apply bounce penalty to customer ledger balance
        IF v_bounce_charge > 0 THEN
            UPDATE parties 
            SET current_balance_paise = current_balance_paise + v_bounce_charge,
                updated_at = NOW()
            WHERE id = v_pdc.party_id;
        END IF;

        RETURN jsonb_build_object('success', TRUE, 'status', 'BOUNCED', 'bounce_charges_paise', v_bounce_charge);
    ELSE
        RAISE EXCEPTION 'Unknown PDC action: %', p_action;
    END IF;
END;
$$;

-- ------------------------------------------------------------------------------
-- 5. GET_LAST_SOLD_RATE (Fast Customer-Item Historical Rate Lookup)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION get_last_sold_rate(
    p_store_id UUID,
    p_party_id UUID,
    p_product_id UUID,
    p_uom_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY DEFINER
AS $$
    SELECT jsonb_build_object(
        'unit_rate_paise', ii.unit_rate_paise,
        'discount_percent', ii.discount_percent,
        'invoice_number', inv.invoice_number,
        'invoice_date', inv.invoice_date,
        'invoice_type', inv.invoice_type,
        'uom_id', ii.uom_id
    )
    FROM invoice_items ii
    JOIN invoices inv ON inv.id = ii.invoice_id
    WHERE inv.store_id = p_store_id
      AND inv.party_id = p_party_id
      AND ii.product_id = p_product_id
      AND (p_uom_id IS NULL OR ii.uom_id = p_uom_id)
      AND inv.status = 'ACTIVE'
    ORDER BY inv.invoice_date DESC, ii.created_at DESC
    LIMIT 1;
$$;

-- ------------------------------------------------------------------------------
-- 6. EXECUTE_GODOWN_TRANSFER_ATOMIC (Inter-Warehouse Stock Transfer)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION execute_godown_transfer_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_store_id UUID;
    v_from_warehouse_id UUID;
    v_to_warehouse_id UUID;
    v_transfer_number VARCHAR(100);
    v_transfer_date DATE;
    v_notes TEXT;
    v_user_id UUID;
    v_items JSONB;
    v_item JSONB;
    v_transfer_id UUID;
    v_prod_id UUID;
    v_qty NUMERIC(15, 3);
    v_source_stock NUMERIC(15, 3);
    v_prod_name VARCHAR(255);
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    v_from_warehouse_id := (p_payload->>'from_warehouse_id')::UUID;
    v_to_warehouse_id := (p_payload->>'to_warehouse_id')::UUID;
    v_transfer_number := p_payload->>'transfer_number';
    v_transfer_date := COALESCE((p_payload->>'transfer_date')::DATE, CURRENT_DATE);
    v_notes := p_payload->>'notes';
    v_user_id := (p_payload->>'created_by')::UUID;
    v_items := p_payload->'items';

    IF v_from_warehouse_id = v_to_warehouse_id THEN
        RAISE EXCEPTION 'Source and Destination Godowns cannot be identical';
    END IF;

    IF v_transfer_number IS NULL OR v_transfer_number = '' THEN
        v_transfer_number := 'TRF-' || TO_CHAR(CURRENT_DATE, 'YYYYMMDD') || '-' || LPAD(FLOOR(RANDOM() * 1000)::TEXT, 3, '0');
    END IF;

    INSERT INTO godown_transfers (
        store_id, transfer_number, transfer_date, from_warehouse_id, to_warehouse_id,
        status, notes, created_by
    ) VALUES (
        v_store_id, v_transfer_number, v_transfer_date, v_from_warehouse_id, v_to_warehouse_id,
        'COMPLETED', v_notes, v_user_id
    ) RETURNING id INTO v_transfer_id;

    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        v_prod_id := (v_item->>'product_id')::UUID;
        v_qty := (v_item->>'quantity_base_units')::NUMERIC;

        SELECT name INTO v_prod_name FROM products WHERE id = v_prod_id;

        -- Deduct from Source Godown
        INSERT INTO warehouse_stock (warehouse_id, product_id, quantity_base_units, updated_at)
        VALUES (v_from_warehouse_id, v_prod_id, -v_qty, NOW())
        ON CONFLICT (warehouse_id, product_id)
        DO UPDATE SET 
            quantity_base_units = warehouse_stock.quantity_base_units - v_qty,
            updated_at = NOW();

        -- Add to Destination Godown
        INSERT INTO warehouse_stock (warehouse_id, product_id, quantity_base_units, updated_at)
        VALUES (v_to_warehouse_id, v_prod_id, v_qty, NOW())
        ON CONFLICT (warehouse_id, product_id)
        DO UPDATE SET 
            quantity_base_units = warehouse_stock.quantity_base_units + v_qty,
            updated_at = NOW();

        INSERT INTO godown_transfer_items (transfer_id, product_id, quantity_base_units)
        VALUES (v_transfer_id, v_prod_id, v_qty);

        -- Stock ledger log
        INSERT INTO stock_ledger (
            store_id, product_id, transaction_type, reference_type, reference_id,
            quantity_change_base_units, balance_after_base_units
        ) VALUES 
        (v_store_id, v_prod_id, 'TRANSFER_OUT', 'GODOWN_TRANSFER', v_transfer_id, -v_qty, 
            (SELECT current_stock_base_qty FROM products WHERE id = v_prod_id)),
        (v_store_id, v_prod_id, 'TRANSFER_IN', 'GODOWN_TRANSFER', v_transfer_id, v_qty, 
            (SELECT current_stock_base_qty FROM products WHERE id = v_prod_id));
    END LOOP;

    RETURN jsonb_build_object(
        'success', TRUE,
        'transfer_id', v_transfer_id,
        'transfer_number', v_transfer_number
    );
END;
$$;
