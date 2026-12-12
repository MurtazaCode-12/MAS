-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Recovery Desk & Master Ledger Settlements
-- 17_recovery_desk_and_ledger_settlements.sql
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. RECOVERY DESK & PRINT COLUMNS ON INVOICES
-- ------------------------------------------------------------------------------
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS payment_status VARCHAR(20) NOT NULL DEFAULT 'UNPAID';
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS is_recovery_priority BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS recovery_followup_date DATE;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS recovery_remark TEXT;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS recovery_flagged_at TIMESTAMPTZ;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS print_count INT NOT NULL DEFAULT 0;
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS last_printed_at TIMESTAMPTZ;

-- Backfill payment_status based on existing paid_amount_paise and balance_amount_paise
UPDATE invoices 
SET payment_status = CASE 
    WHEN balance_amount_paise <= 0 AND total_paise > 0 THEN 'PAID'
    WHEN paid_amount_paise > 0 AND balance_amount_paise > 0 THEN 'PARTIAL'
    ELSE 'UNPAID'
END
WHERE payment_status = 'UNPAID';

CREATE INDEX IF NOT EXISTS idx_invoices_recovery 
ON invoices(store_id, is_recovery_priority, recovery_followup_date);

CREATE INDEX IF NOT EXISTS idx_invoices_party_balance 
ON invoices(party_id, payment_status, balance_amount_paise);

-- ------------------------------------------------------------------------------
-- 2. BILL PAYMENTS TABLE (PARTIAL & FULL SETTLEMENTS AUDIT TRAIL)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS bill_payments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
    party_id UUID NOT NULL REFERENCES parties(id) ON DELETE RESTRICT,
    payment_number VARCHAR(100) NOT NULL,
    payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
    amount_paise BIGINT NOT NULL CHECK (amount_paise > 0),
    payment_mode VARCHAR(30) NOT NULL CHECK (payment_mode IN ('CASH', 'UPI', 'BANK_TRANSFER', 'CHEQUE', 'BANK')),
    reference_number VARCHAR(100),
    notes TEXT,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bill_payments_invoice ON bill_payments(invoice_id);
CREATE INDEX IF NOT EXISTS idx_bill_payments_party ON bill_payments(party_id);
CREATE INDEX IF NOT EXISTS idx_bill_payments_store_date ON bill_payments(store_id, payment_date);

-- ------------------------------------------------------------------------------
-- 3. LOG_BILL_PAYMENT_ATOMIC (Single Source of Truth Payment RPC)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION log_bill_payment_atomic(
    p_invoice_id UUID,
    p_amount_paise BIGINT,
    p_payment_mode VARCHAR(30),
    p_payment_date DATE DEFAULT CURRENT_DATE,
    p_reference_number VARCHAR(100) DEFAULT NULL,
    p_notes TEXT DEFAULT NULL,
    p_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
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
    v_has_overdue BOOLEAN;
BEGIN
    -- Validate amount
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

    -- Check if payment exceeds remaining balance
    v_new_paid := v_inv.paid_amount_paise + p_amount_paise;
    IF v_new_paid > v_inv.total_paise THEN
        RAISE EXCEPTION 'Payment of ₹% exceeds the bill balance due of ₹%.',
            (p_amount_paise / 100.0)::NUMERIC(15,2),
            (v_inv.balance_amount_paise / 100.0)::NUMERIC(15,2);
    END IF;

    v_new_balance := v_inv.total_paise - v_new_paid;
    v_new_status := CASE WHEN v_new_balance = 0 THEN 'PAID' ELSE 'PARTIAL' END;

    -- 2. Lock party row FOR UPDATE
    SELECT * INTO v_party 
    FROM parties 
    WHERE id = v_inv.party_id 
    FOR UPDATE;

    -- 3. Generate sequential payment receipt number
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

    -- 6. Insert balanced double-entry into ledger_entries matching invoice ledger_book
    v_ledger_book := CASE WHEN v_inv.invoice_type = 'PAKKA_GST' THEN 'TAX' ELSE 'MEMO' END;
    v_cash_acc_id := get_ledger_account_id(v_inv.store_id, 'ACC-CASH');
    v_bank_acc_id := get_ledger_account_id(v_inv.store_id, 'ACC-BANK');
    v_debtors_acc_id := get_ledger_account_id(v_inv.store_id, 'ACC-DEBTORS');

    -- DEBIT: Cash or Bank
    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
    ) VALUES (
        v_inv.store_id, v_ledger_book, v_payment_id, v_payment_number, 'RECEIPT',
        p_payment_date,
        CASE WHEN p_payment_mode IN ('BANK_TRANSFER', 'BANK', 'UPI', 'CHEQUE') AND v_bank_acc_id IS NOT NULL 
             THEN v_bank_acc_id ELSE v_cash_acc_id END,
        v_inv.party_id, p_amount_paise, 0,
        'Settlement for ' || CASE WHEN v_inv.invoice_type = 'PAKKA_GST' THEN 'Tax Invoice' ELSE 'Estimate Memo' END || 
        ' #' || v_inv.invoice_number || ' via ' || p_payment_mode,
        p_user_id
    );

    -- CREDIT: Sundry Debtors (Customer Ledger)
    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
    ) VALUES (
        v_inv.store_id, v_ledger_book, v_payment_id, v_payment_number, 'RECEIPT',
        p_payment_date, v_debtors_acc_id, v_inv.party_id,
        0, p_amount_paise,
        'Settlement for ' || CASE WHEN v_inv.invoice_type = 'PAKKA_GST' THEN 'Tax Invoice' ELSE 'Estimate Memo' END || 
        ' #' || v_inv.invoice_number || ' via ' || p_payment_mode,
        p_user_id
    );

    -- 7. Update Customer Account Closing Balance
    IF v_party.id IS NOT NULL THEN
        UPDATE parties 
        SET current_balance_paise = GREATEST(0, current_balance_paise - p_amount_paise),
            updated_at = NOW()
        WHERE id = v_party.id;

        -- 8. Check if Customer has any remaining overdue bills; if not, automatically release credit lock
        SELECT EXISTS (
            SELECT 1 FROM invoices 
            WHERE party_id = v_party.id 
              AND store_id = v_inv.store_id
              AND status NOT IN ('VOIDED', 'CANCELLED')
              AND balance_amount_paise > 0
              AND due_date IS NOT NULL
              AND due_date < CURRENT_DATE
        ) INTO v_has_overdue;

        IF NOT v_has_overdue AND v_party.credit_hold THEN
            UPDATE parties 
            SET credit_hold = FALSE,
                credit_hold_reason = NULL,
                updated_at = NOW()
            WHERE id = v_party.id;
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'payment_id', v_payment_id,
        'payment_number', v_payment_number,
        'invoice_id', v_inv.id,
        'invoice_number', v_inv.invoice_number,
        'paid_amount_paise', v_new_paid,
        'balance_amount_paise', v_new_balance,
        'payment_status', v_new_status,
        'overdue_lock_released', NOT v_has_overdue
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 4. UPGRADE VOID_ESTIMATE_MEMO_ATOMIC WITH REVERSAL DOUBLE-ENTRY
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION void_estimate_memo_atomic(
    p_store_id UUID,
    p_invoice_id UUID,
    p_user_id UUID DEFAULT NULL,
    p_reason TEXT DEFAULT NULL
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
    v_memo_sales_acc UUID;
    v_debtors_acc UUID;
    v_cash_acc UUID;
BEGIN
    -- 1. Lock invoice row FOR UPDATE
    SELECT * INTO v_inv 
    FROM invoices 
    WHERE id = p_invoice_id AND store_id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Invoice/Memo % not found in store %.', p_invoice_id, p_store_id;
    END IF;

    IF v_inv.status = 'VOIDED' THEN
        RAISE EXCEPTION 'Document % is already voided.', v_inv.invoice_number;
    END IF;

    -- Statutory Tax Invoices can NEVER be deleted or purged!
    IF v_inv.invoice_type = 'PAKKA_GST' THEN
        RAISE EXCEPTION 'Statutory Tax Invoices cannot be deleted or purged by law. Issue a Credit Note or execute official invoice cancellation.';
    END IF;

    SELECT name INTO v_party_name FROM parties WHERE id = v_inv.party_id;

    -- 2. Collate line items snapshot for Recycle Bin Archive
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
        COALESCE(p_reason, 'Voided from Master Bill Register / Recovery Desk'),
        jsonb_build_object(
            'header', to_jsonb(v_inv),
            'items', v_items_payload
        )
    );

    -- 4. Reverse Perpetual Inventory Movements (Product, Variant, Size, Warehouse)
    FOR v_item IN SELECT * FROM invoice_items WHERE invoice_id = p_invoice_id
    LOOP
        UPDATE products 
        SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted,
            updated_at = NOW()
        WHERE id = v_item.product_id;

        IF v_item.size_id IS NOT NULL THEN
            UPDATE product_sizes
            SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted,
                updated_at = NOW()
            WHERE id = v_item.size_id;
        END IF;

        IF v_item.variant_id IS NOT NULL THEN
            UPDATE product_variants
            SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted,
                updated_at = NOW()
            WHERE id = v_item.variant_id;
        END IF;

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

    -- 5. Post Reversing Double-Entry in ledger_entries (ledger_book = 'MEMO')
    v_memo_sales_acc := get_ledger_account_id(p_store_id, 'ACC-SALES-MEMO');
    v_debtors_acc := get_ledger_account_id(p_store_id, 'ACC-DEBTORS');
    v_cash_acc := get_ledger_account_id(p_store_id, 'ACC-CASH');

    -- Reversal 1: Debit Sales Memo (reverses revenue)
    IF v_inv.total_paise > 0 AND v_memo_sales_acc IS NOT NULL THEN
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by
        ) VALUES (
            p_store_id, 'MEMO', v_inv.id, v_inv.invoice_number, 'VOID_REVERSAL',
            CURRENT_DATE, v_memo_sales_acc, v_inv.party_id,
            v_inv.total_paise, 0,
            'Void Reversal for Estimate Memo #' || v_inv.invoice_number || ': ' || COALESCE(p_reason, 'Voided'),
            TRUE, p_user_id
        );
    END IF;

    -- Reversal 2: Credit Debtors for unpaid balance
    IF v_inv.balance_amount_paise > 0 AND v_debtors_acc IS NOT NULL THEN
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by
        ) VALUES (
            p_store_id, 'MEMO', v_inv.id, v_inv.invoice_number, 'VOID_REVERSAL',
            CURRENT_DATE, v_debtors_acc, v_inv.party_id,
            0, v_inv.balance_amount_paise,
            'Void Reversal for Estimate Memo #' || v_inv.invoice_number || ': ' || COALESCE(p_reason, 'Voided'),
            TRUE, p_user_id
        );
    END IF;

    -- Reversal 3: Credit Cash for any tendered payment refunded
    IF v_inv.paid_amount_paise > 0 AND v_cash_acc IS NOT NULL THEN
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by
        ) VALUES (
            p_store_id, 'MEMO', v_inv.id, v_inv.invoice_number, 'VOID_REVERSAL',
            CURRENT_DATE, v_cash_acc, v_inv.party_id,
            0, v_inv.paid_amount_paise,
            'Cash Refund Reversal for Voided Estimate Memo #' || v_inv.invoice_number,
            TRUE, p_user_id
        );
    END IF;

    -- 6. Reverse Customer Outstanding Balance
    IF v_inv.balance_amount_paise > 0 AND v_inv.party_id IS NOT NULL THEN
        UPDATE parties 
        SET current_balance_paise = GREATEST(0, current_balance_paise - v_inv.balance_amount_paise),
            updated_at = NOW()
        WHERE id = v_inv.party_id;
    END IF;

    -- 7. Mark Document Voided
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
        'message', 'Estimate Memo successfully voided, stock restored, and ledger reversed.'
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 5. RECOVERY TOGGLE & PRINT TRACKING ATOMIC RPCS
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION update_invoice_recovery_atomic(
    p_invoice_id UUID,
    p_is_priority BOOLEAN,
    p_followup_date DATE DEFAULT NULL,
    p_remark TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
    UPDATE invoices
    SET is_recovery_priority = p_is_priority,
        recovery_followup_date = CASE WHEN p_is_priority THEN p_followup_date ELSE NULL END,
        recovery_remark = CASE WHEN p_is_priority THEN p_remark ELSE NULL END,
        recovery_flagged_at = CASE WHEN p_is_priority THEN COALESCE(recovery_flagged_at, NOW()) ELSE NULL END,
        updated_at = NOW()
    WHERE id = p_invoice_id;

    RETURN jsonb_build_object(
        'success', TRUE, 
        'invoice_id', p_invoice_id,
        'is_recovery_priority', p_is_priority
    );
END;
$$;

CREATE OR REPLACE FUNCTION record_invoice_print_atomic(p_invoice_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_count INT;
    v_date TIMESTAMPTZ;
BEGIN
    UPDATE invoices
    SET print_count = print_count + 1,
        last_printed_at = NOW(),
        updated_at = NOW()
    WHERE id = p_invoice_id
    RETURNING print_count, last_printed_at INTO v_count, v_date;

    RETURN jsonb_build_object(
        'success', TRUE, 
        'print_count', v_count,
        'last_printed_at', v_date
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 6. UPGRADE VIEW_SEGREGATED_LEDGER TO INCLUDE BILL PAYMENTS
-- ------------------------------------------------------------------------------
DROP VIEW IF EXISTS view_segregated_ledger;
CREATE OR REPLACE VIEW view_segregated_ledger AS
SELECT 
    inv.store_id,
    inv.party_id,
    inv.invoice_date AS transaction_date,
    'INVOICE'::VARCHAR(50) AS entry_type,
    inv.invoice_number AS document_number,
    inv.invoice_type::VARCHAR(50) AS document_type,
    CASE 
        WHEN inv.invoice_type = 'PAKKA_GST' THEN 'TAX_ONLY'::VARCHAR(50)
        ELSE 'MEMO_ONLY'::VARCHAR(50)
    END AS ledger_scope,
    CASE 
        WHEN inv.invoice_type = 'PAKKA_GST' THEN ('Tax Invoice #' || inv.invoice_number)::VARCHAR(255)
        ELSE ('Estimate Memo #' || inv.invoice_number)::VARCHAR(255)
    END AS description,
    inv.total_paise AS debit_paise,
    0::BIGINT AS credit_paise,
    inv.status::VARCHAR(20) AS status,
    inv.created_at
FROM invoices inv
WHERE inv.status != 'VOIDED'

UNION ALL

SELECT 
    bp.store_id,
    bp.party_id,
    bp.payment_date AS transaction_date,
    'BILL_PAYMENT'::VARCHAR(50) AS entry_type,
    bp.payment_number AS document_number,
    bp.payment_mode::VARCHAR(50) AS document_type,
    CASE 
        WHEN inv.invoice_type = 'PAKKA_GST' THEN 'TAX_ONLY'::VARCHAR(50)
        ELSE 'MEMO_ONLY'::VARCHAR(50)
    END AS ledger_scope,
    ('Part Payment for ' || CASE WHEN inv.invoice_type = 'PAKKA_GST' THEN 'Tax Invoice' ELSE 'Estimate Memo' END || 
    ' #' || inv.invoice_number || ' via ' || bp.payment_mode)::VARCHAR(255) AS description,
    0::BIGINT AS debit_paise,
    bp.amount_paise AS credit_paise,
    'CONFIRMED'::VARCHAR(20) AS status,
    bp.created_at
FROM bill_payments bp
JOIN invoices inv ON inv.id = bp.invoice_id

UNION ALL

SELECT 
    pr.store_id,
    pr.party_id,
    pr.receipt_date AS transaction_date,
    'RECEIPT'::VARCHAR(50) AS entry_type,
    pr.receipt_number AS document_number,
    pr.payment_mode::VARCHAR(50) AS document_type,
    'CONSOLIDATED'::VARCHAR(50) AS ledger_scope,
    COALESCE(pr.narration, 'General Payment Receipt #' || pr.receipt_number)::VARCHAR(255) AS description,
    0::BIGINT AS debit_paise,
    pr.amount_paise AS credit_paise,
    pr.status::VARCHAR(20) AS status,
    pr.created_at
FROM payment_receipts pr
WHERE pr.status = 'CONFIRMED'

UNION ALL

SELECT 
    cn.store_id,
    cn.party_id,
    cn.issue_date AS transaction_date,
    'CREDIT_NOTE'::VARCHAR(50) AS entry_type,
    cn.credit_note_number AS document_number,
    'SALES_RETURN'::VARCHAR(50) AS document_type,
    'TAX_ONLY'::VARCHAR(50) AS ledger_scope,
    ('Credit Note: ' || cn.reason)::VARCHAR(255) AS description,
    0::BIGINT AS debit_paise,
    cn.amount_paise AS credit_paise,
    cn.status::VARCHAR(20) AS status,
    cn.created_at
FROM credit_notes cn
WHERE cn.status != 'VOIDED'

UNION ALL

SELECT 
    dn.store_id,
    dn.party_id,
    dn.issue_date AS transaction_date,
    'DEBIT_NOTE'::VARCHAR(50) AS entry_type,
    dn.debit_note_number AS document_number,
    'CHARGE'::VARCHAR(50) AS document_type,
    'TAX_ONLY'::VARCHAR(50) AS ledger_scope,
    ('Debit Note: ' || dn.reason)::VARCHAR(255) AS description,
    dn.amount_paise AS debit_paise,
    0::BIGINT AS credit_paise,
    dn.status::VARCHAR(20) AS status,
    dn.created_at
FROM debit_notes dn
WHERE dn.status != 'VOIDED';
