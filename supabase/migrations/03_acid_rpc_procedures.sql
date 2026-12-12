-- ==============================================================================
-- MAS (Mcodes Accounting Software) - ACID RPC Stored Procedures
-- 03_acid_rpc_procedures.sql
-- Concurrency row-locking, stock validation, and balanced double-entry posting
-- ==============================================================================

CREATE OR REPLACE FUNCTION create_invoice_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_store_id UUID;
    v_party_id UUID;
    v_invoice_type VARCHAR(30);
    v_pos_mode VARCHAR(20);
    v_invoice_number VARCHAR(100);
    v_invoice_date DATE;
    v_payment_mode VARCHAR(30);
    v_cash_tendered BIGINT;
    v_change_returned BIGINT;
    v_notes TEXT;
    v_user_id UUID;
    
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
    v_calc_discount BIGINT := 0;
    v_calc_taxable BIGINT := 0;
    v_calc_cgst BIGINT := 0;
    v_calc_sgst BIGINT := 0;
    v_calc_igst BIGINT := 0;
    v_calc_total BIGINT := 0;
    v_round_off BIGINT := 0;
    v_final_total BIGINT := 0;
    v_paid_amount BIGINT := 0;
    v_balance_amount BIGINT := 0;

    -- Product concurrency lock variables
    v_curr_stock NUMERIC(15, 3);
    v_prod_name VARCHAR(255);
    v_new_stock NUMERIC(15, 3);

    -- Header and ledger IDs
    v_invoice_id UUID;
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

    -- Balancing totals
    v_total_debits BIGINT := 0;
    v_total_credits BIGINT := 0;
BEGIN
    -- 1. Extract payload fields
    v_store_id := (p_payload->>'store_id')::UUID;
    v_party_id := (p_payload->>'party_id')::UUID;
    v_invoice_type := COALESCE(p_payload->>'invoice_type', 'PAKKA_GST');
    v_pos_mode := COALESCE(p_payload->>'pos_mode', 'RETAIL');
    v_invoice_number := p_payload->>'invoice_number';
    v_invoice_date := COALESCE((p_payload->>'invoice_date')::DATE, CURRENT_DATE);
    v_payment_mode := COALESCE(p_payload->>'payment_mode', 'CASH');
    v_cash_tendered := COALESCE((p_payload->>'cash_tendered_paise')::BIGINT, 0);
    v_change_returned := COALESCE((p_payload->>'change_returned_paise')::BIGINT, 0);
    v_notes := p_payload->>'notes';
    v_user_id := (p_payload->>'created_by')::UUID;
    v_items := p_payload->'items';

    IF jsonb_array_length(v_items) = 0 THEN
        RAISE EXCEPTION 'Invoice must contain at least one line item';
    END IF;

    -- Auto-generate invoice number if not provided
    IF v_invoice_number IS NULL OR v_invoice_number = '' THEN
        v_invoice_number := CASE 
            WHEN v_invoice_type = 'PAKKA_GST' THEN 'INV-' || TO_CHAR(CURRENT_DATE, 'YYYYMMDD') || '-' || LPAD(FLOOR(RANDOM() * 10000)::TEXT, 4, '0')
            ELSE 'EST-' || TO_CHAR(CURRENT_DATE, 'YYYYMMDD') || '-' || LPAD(FLOOR(RANDOM() * 10000)::TEXT, 4, '0')
        END;
    END IF;

    -- 2. Concurrency Control: Lock product inventory rows FOR UPDATE & Validate Stock
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        v_item_prod_id := (v_item->>'product_id')::UUID;
        v_qty_billed := (v_item->>'quantity_billed')::NUMERIC;
        v_multiplier := (v_item->>'conversion_multiplier')::NUMERIC;
        v_base_qty_deduct := v_qty_billed * v_multiplier;

        -- Acquire exclusive row-level lock on product row
        SELECT current_stock_base_qty, name 
        INTO v_curr_stock, v_prod_name
        FROM products 
        WHERE id = v_item_prod_id AND store_id = v_store_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Product with ID % not found in store %', v_item_prod_id, v_store_id;
        END IF;

        IF v_curr_stock < v_base_qty_deduct THEN
            RAISE EXCEPTION 'Out of stock for "%". Current stock: %, Requested: %', v_prod_name, v_curr_stock, v_base_qty_deduct;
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
        v_calc_discount := v_calc_discount + v_disc_paise;
        v_calc_taxable := v_calc_taxable + v_taxable_paise;
        v_calc_cgst := v_calc_cgst + v_cgst_paise;
        v_calc_sgst := v_calc_sgst + v_sgst_paise;
        v_calc_igst := v_calc_igst + v_igst_paise;
        v_calc_total := v_calc_total + v_item_total;
    END LOOP;

    v_round_off := COALESCE((p_payload->>'round_off_paise')::BIGINT, 0);
    v_final_total := v_calc_total + v_round_off;

    IF v_payment_mode = 'CREDIT' THEN
        v_paid_amount := 0;
        v_balance_amount := v_final_total;
    ELSIF v_payment_mode IN ('CASH', 'BANK_TRANSFER', 'UPI') THEN
        v_paid_amount := v_final_total;
        v_balance_amount := 0;
    ELSE
        -- SPLIT or custom payment
        v_paid_amount := COALESCE((p_payload->>'paid_amount_paise')::BIGINT, v_final_total);
        v_balance_amount := v_final_total - v_paid_amount;
    END IF;

    -- 3. Insert Invoice Header
    INSERT INTO invoices (
        store_id, party_id, invoice_type, pos_mode, invoice_number, invoice_date,
        subtotal_paise, discount_paise, taxable_value_paise, cgst_paise, sgst_paise, igst_paise,
        round_off_paise, total_paise, paid_amount_paise, balance_amount_paise,
        payment_mode, cash_tendered_paise, change_returned_paise,
        status, notes, created_by
    ) VALUES (
        v_store_id, v_party_id, v_invoice_type, v_pos_mode, v_invoice_number, v_invoice_date,
        v_calc_subtotal, v_calc_discount, v_calc_taxable, v_calc_cgst, v_calc_sgst, v_calc_igst,
        v_round_off, v_final_total, v_paid_amount, v_balance_amount,
        v_payment_mode, v_cash_tendered, v_change_returned,
        'ACTIVE', v_notes, v_user_id
    ) RETURNING id INTO v_invoice_id;

    -- 4. Insert Line Items & Deduct Stock
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        v_item_prod_id := (v_item->>'product_id')::UUID;
        v_item_uom_id := (v_item->>'uom_id')::UUID;
        v_tier_level := (v_item->>'tier_level')::INT;
        v_qty_billed := (v_item->>'quantity_billed')::NUMERIC;
        v_multiplier := (v_item->>'conversion_multiplier')::NUMERIC;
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

        -- Deduct stock in base units
        UPDATE products 
        SET current_stock_base_qty = current_stock_base_qty - v_base_qty_deduct,
            updated_at = NOW()
        WHERE id = v_item_prod_id
        RETURNING current_stock_base_qty INTO v_new_stock;

        -- Record movement in perpetual stock ledger
        INSERT INTO stock_ledger (
            store_id, product_id, transaction_type, reference_type, reference_id,
            quantity_change_base_units, balance_after_base_units
        ) VALUES (
            v_store_id, v_item_prod_id, 'SALE', 'INVOICE', v_invoice_id,
            -v_base_qty_deduct, v_new_stock
        );
    END LOOP;

    -- 5. Strict Double-Entry Posting to Ledger
    -- Find standard accounts for store
    SELECT id INTO v_cash_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-CASH' LIMIT 1;
    SELECT id INTO v_bank_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-BANK' LIMIT 1;
    SELECT id INTO v_debtors_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-DEBTORS' LIMIT 1;
    SELECT id INTO v_sales_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-SALES' LIMIT 1;
    SELECT id INTO v_cgst_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-CGST-OUT' LIMIT 1;
    SELECT id INTO v_sgst_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-SGST-OUT' LIMIT 1;
    SELECT id INTO v_igst_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-IGST-OUT' LIMIT 1;
    SELECT id INTO v_roundoff_acc_id FROM accounts WHERE store_id = v_store_id AND code = 'ACC-ROUNDOFF' LIMIT 1;

    -- Fallback to any valid account if default codes not yet seeded
    IF v_sales_acc_id IS NOT NULL THEN
        v_voucher_no := 'JV-SL-' || v_invoice_number;
        INSERT INTO journal_entries (
            store_id, voucher_no, voucher_type, entry_date,
            narration, reference_type, reference_id, status, created_by
        ) VALUES (
            v_store_id, v_voucher_no, 'SALES', v_invoice_date,
            'Sales Invoice #' || v_invoice_number, 'INVOICE', v_invoice_id, 'POSTED', v_user_id
        ) RETURNING id INTO v_journal_id;

        -- DEBIT: Cash / Bank (if paid) OR Sundry Debtors (if credit)
        IF v_paid_amount > 0 THEN
            INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
            VALUES (v_journal_id, CASE WHEN v_payment_mode IN ('BANK_TRANSFER', 'UPI') THEN v_bank_acc_id ELSE v_cash_acc_id END, v_paid_amount, 0, 'Receipt against bill #' || v_invoice_number);
            v_total_debits := v_total_debits + v_paid_amount;
        END IF;

        IF v_balance_amount > 0 THEN
            INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
            VALUES (v_journal_id, v_debtors_acc_id, v_balance_amount, 0, 'Outstanding credit on bill #' || v_invoice_number);
            v_total_debits := v_total_debits + v_balance_amount;
        END IF;

        -- CREDIT: Sales Revenue Account
        INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
        VALUES (v_journal_id, v_sales_acc_id, 0, v_calc_taxable, 'Sales revenue for bill #' || v_invoice_number);
        v_total_credits := v_total_credits + v_calc_taxable;

        -- CREDIT: Output CGST
        IF v_calc_cgst > 0 AND v_cgst_acc_id IS NOT NULL THEN
            INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
            VALUES (v_journal_id, v_cgst_acc_id, 0, v_calc_cgst, 'Output CGST for bill #' || v_invoice_number);
            v_total_credits := v_total_credits + v_calc_cgst;
        END IF;

        -- CREDIT: Output SGST
        IF v_calc_sgst > 0 AND v_sgst_acc_id IS NOT NULL THEN
            INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
            VALUES (v_journal_id, v_sgst_acc_id, 0, v_calc_sgst, 'Output SGST for bill #' || v_invoice_number);
            v_total_credits := v_total_credits + v_calc_sgst;
        END IF;

        -- CREDIT: Output IGST
        IF v_calc_igst > 0 AND v_igst_acc_id IS NOT NULL THEN
            INSERT INTO journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
            VALUES (v_journal_id, v_igst_acc_id, 0, v_calc_igst, 'Output IGST for bill #' || v_invoice_number);
            v_total_credits := v_total_credits + v_calc_igst;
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

        -- STRICT MATHEMATICAL AUDIT: Debits must equal Credits
        IF v_total_debits != v_total_credits THEN
            RAISE EXCEPTION 'Double-entry balance violation: Debits (%) != Credits (%)', v_total_debits, v_total_credits;
        END IF;
    END IF;

    -- 6. Update customer balance if credit is outstanding
    IF v_balance_amount > 0 THEN
        UPDATE parties 
        SET current_balance_paise = current_balance_paise + v_balance_amount,
            updated_at = NOW()
        WHERE id = v_party_id;
    END IF;

    -- 7. Return summary JSON
    RETURN jsonb_build_object(
        'success', true,
        'invoice_id', v_invoice_id,
        'invoice_number', v_invoice_number,
        'invoice_type', v_invoice_type,
        'total_paise', v_final_total,
        'paid_amount_paise', v_paid_amount,
        'balance_amount_paise', v_balance_amount
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- VOID INVOICE ATOMIC (Reversing Ledger Entry & Restoring Stock)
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

    -- 2. Restore inventory for all line items
    FOR v_item IN SELECT * FROM invoice_items WHERE invoice_id = p_invoice_id
    LOOP
        -- Acquire row lock
        PERFORM 1 FROM products WHERE id = v_item.product_id FOR UPDATE;

        UPDATE products
        SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted,
            updated_at = NOW()
        WHERE id = v_item.product_id
        RETURNING current_stock_base_qty INTO v_new_stock;

        -- Record reversal in stock ledger
        INSERT INTO stock_ledger (
            store_id, product_id, transaction_type, reference_type, reference_id,
            quantity_change_base_units, balance_after_base_units
        ) VALUES (
            p_store_id, v_item.product_id, 'SALE_REVERSAL', 'REVERSAL', p_invoice_id,
            v_item.base_quantity_deducted, v_new_stock
        );
    END LOOP;

    -- 3. Reverse customer balance if credit was pending
    IF v_inv.balance_amount_paise > 0 THEN
        UPDATE parties
        SET current_balance_paise = current_balance_paise - v_inv.balance_amount_paise,
            updated_at = NOW()
        WHERE id = v_inv.party_id;
    END IF;

    -- 4. Create Reversing Journal Entry
    SELECT id INTO v_orig_journal_id 
    FROM journal_entries 
    WHERE reference_id = p_invoice_id AND voucher_type = 'SALES' LIMIT 1;

    IF v_orig_journal_id IS NOT NULL THEN
        INSERT INTO journal_entries (
            store_id, voucher_no, voucher_type, entry_date,
            narration, reference_type, reference_id, status, created_by
        ) VALUES (
            p_store_id, 'REV-' || v_inv.invoice_number, 'REVERSAL', CURRENT_DATE,
            'Reversal for voided bill #' || v_inv.invoice_number || ': ' || COALESCE(p_void_reason, 'Cancelled'),
            'INVOICE_REVERSAL', p_invoice_id, 'POSTED', p_user_id
        ) RETURNING id INTO v_reversal_journal_id;

        -- Invert debits and credits from original journal lines
        FOR v_orig_line IN SELECT * FROM journal_lines WHERE journal_entry_id = v_orig_journal_id
        LOOP
            INSERT INTO journal_lines (
                journal_entry_id, account_id, debit_paise, credit_paise, line_narration
            ) VALUES (
                v_reversal_journal_id, v_orig_line.account_id,
                v_orig_line.credit_paise, -- Swap debit and credit!
                v_orig_line.debit_paise,
                'Reversal entry for bill #' || v_inv.invoice_number
            );
        END LOOP;
    END IF;

    -- 5. Mark invoice as VOIDED (Strictly preserve record, NO hard delete)
    UPDATE invoices
    SET status = 'VOIDED',
        voided_at = NOW(),
        void_reason = p_void_reason,
        voided_by = p_user_id,
        reversal_journal_id = v_reversal_journal_id,
        updated_at = NOW()
    WHERE id = p_invoice_id;

    RETURN jsonb_build_object(
        'success', true,
        'message', 'Invoice voided and inventory/ledger reversed successfully',
        'reversal_journal_id', v_reversal_journal_id
    );
END;
$$;
