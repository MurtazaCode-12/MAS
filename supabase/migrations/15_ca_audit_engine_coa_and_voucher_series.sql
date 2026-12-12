-- ==============================================================================
-- MAS (Mcodes Accounting Software) - CA-Audit-Ready Schema & Ledger Migration
-- 15_ca_audit_engine_coa_and_voucher_series.sql
-- 
-- Phase 1:
-- 1. Strict 5-Group Chart of Accounts (ledger_accounts)
-- 2. Financial Year Voucher Series (voucher_sequences, get_financial_year, get_next_voucher_number)
-- 3. Immutable Append-Only Ledger (ledger_entries, immutability trigger, deferred balance trigger)
-- 4. Bill-by-Bill Payment Integrity (invoices.grand_total_paise, balance_due_paise, check constraint)
-- 5. Row Level Security policies
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. STRICT 5-GROUP CHART OF ACCOUNTS (ledger_accounts)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ledger_accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    code VARCHAR(50) NOT NULL,
    name VARCHAR(255) NOT NULL,
    account_group VARCHAR(20) NOT NULL CHECK (account_group IN ('ASSET', 'LIABILITY', 'INCOME', 'EXPENSE', 'EQUITY')),
    sub_group VARCHAR(100),
    party_id UUID REFERENCES parties(id) ON DELETE RESTRICT,
    opening_balance_paise BIGINT NOT NULL DEFAULT 0, -- Positive = Debit balance, Negative = Credit balance
    current_balance_paise BIGINT NOT NULL DEFAULT 0,
    is_system_account BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (store_id, code)
);

CREATE INDEX IF NOT EXISTS idx_ledger_accounts_store_group ON ledger_accounts(store_id, account_group);
CREATE INDEX IF NOT EXISTS idx_ledger_accounts_party ON ledger_accounts(store_id, party_id) WHERE party_id IS NOT NULL;

-- Function to seed required system accounts per store
CREATE OR REPLACE FUNCTION seed_store_ledger_accounts(p_store_id UUID)
RETURNS VOID
LANGUAGE plpgsql
AS $$
BEGIN
    INSERT INTO ledger_accounts (store_id, code, name, account_group, sub_group, is_system_account, is_active)
    VALUES
        -- ASSETS
        (p_store_id, 'ACC-DEBTORS', 'Sundry Debtors (Customers)', 'ASSET', 'Current Assets', TRUE, TRUE),
        (p_store_id, 'ACC-CASH', 'Cash-in-Hand Counter', 'ASSET', 'Cash-in-Hand', TRUE, TRUE),
        (p_store_id, 'ACC-BANK', 'Bank Current Account', 'ASSET', 'Bank Accounts', TRUE, TRUE),
        (p_store_id, 'ACC-STOCK', 'Closing Stock', 'ASSET', 'Current Assets', TRUE, TRUE),

        -- LIABILITIES
        (p_store_id, 'ACC-CREDITORS', 'Sundry Creditors (Suppliers)', 'LIABILITY', 'Current Liabilities', TRUE, TRUE),
        (p_store_id, 'ACC-CGST-OUT', 'Output Central GST (CGST)', 'LIABILITY', 'Duties & Taxes', TRUE, TRUE),
        (p_store_id, 'ACC-SGST-OUT', 'Output State GST (SGST)', 'LIABILITY', 'Duties & Taxes', TRUE, TRUE),
        (p_store_id, 'ACC-IGST-OUT', 'Output Integrated GST (IGST)', 'LIABILITY', 'Duties & Taxes', TRUE, TRUE),

        -- INCOME
        (p_store_id, 'ACC-SALES-TAX', 'Tax Invoice Sales', 'INCOME', 'Sales Accounts', TRUE, TRUE),
        (p_store_id, 'ACC-SALES-MEMO', 'Estimate Memo Sales', 'INCOME', 'Sales Accounts', TRUE, TRUE),
        (p_store_id, 'ACC-SALES', 'General Sales Revenue', 'INCOME', 'Sales Accounts', TRUE, TRUE),
        (p_store_id, 'ACC-FREIGHT-RECOVERY', 'Packing & Freight Recovery', 'INCOME', 'Direct Income', TRUE, TRUE),
        (p_store_id, 'ACC-ROUNDOFF-INCOME', 'Round-Off Income', 'INCOME', 'Indirect Income', TRUE, TRUE),

        -- EXPENSES
        (p_store_id, 'ACC-PURCHASES', 'Purchases Account', 'EXPENSE', 'Purchase Accounts', TRUE, TRUE),
        (p_store_id, 'ACC-DIRECT-EXP', 'Direct Expenses', 'EXPENSE', 'Direct Expenses', TRUE, TRUE),
        (p_store_id, 'ACC-DISC-ALLOWED', 'Discount Allowed', 'EXPENSE', 'Indirect Expenses', TRUE, TRUE),
        (p_store_id, 'ACC-ROUNDOFF-EXPENSE', 'Round-Off Expense', 'EXPENSE', 'Indirect Expenses', TRUE, TRUE),
        (p_store_id, 'ACC-ROUNDOFF', 'Round-Off Adjustments', 'EXPENSE', 'Indirect Expenses', TRUE, TRUE),

        -- EQUITY
        (p_store_id, 'ACC-CAPITAL', 'Owner Capital Account', 'EQUITY', 'Capital Account', TRUE, TRUE),
        (p_store_id, 'ACC-RETAINED-EARNINGS', 'Retained Earnings', 'EQUITY', 'Reserves & Surplus', TRUE, TRUE)
    ON CONFLICT (store_id, code) DO NOTHING;
END;
$$;

-- Trigger to automatically seed system accounts for newly added stores
CREATE OR REPLACE FUNCTION trg_auto_seed_ledger_accounts()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    PERFORM seed_store_ledger_accounts(NEW.id);
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_stores_seed_ledger_accounts ON stores;
CREATE TRIGGER trg_stores_seed_ledger_accounts
AFTER INSERT ON stores
FOR EACH ROW
EXECUTE FUNCTION trg_auto_seed_ledger_accounts();

-- Seed system accounts for all existing stores
DO $$
DECLARE
    v_s RECORD;
BEGIN
    IF EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'stores') THEN
        FOR v_s IN SELECT id FROM stores LOOP
            PERFORM seed_store_ledger_accounts(v_s.id);
        END LOOP;
    END IF;
END $$;

-- Fast helper function to lookup or ensure ledger account ID by code
CREATE OR REPLACE FUNCTION get_ledger_account_id(p_store_id UUID, p_code VARCHAR)
RETURNS UUID
LANGUAGE plpgsql
AS $$
DECLARE
    v_acc_id UUID;
BEGIN
    SELECT id INTO v_acc_id
    FROM ledger_accounts
    WHERE store_id = p_store_id AND code = p_code;

    IF v_acc_id IS NULL THEN
        -- Run seeding in case it is a missing system account
        PERFORM seed_store_ledger_accounts(p_store_id);
        
        SELECT id INTO v_acc_id
        FROM ledger_accounts
        WHERE store_id = p_store_id AND code = p_code;
    END IF;

    RETURN v_acc_id;
END;
$$;

-- ------------------------------------------------------------------------------
-- 2. FINANCIAL YEAR VOUCHER SERIES (voucher_sequences)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS voucher_sequences (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    financial_year VARCHAR(20) NOT NULL, -- e.g. '26-27'
    voucher_type VARCHAR(30) NOT NULL,   -- e.g. 'TAX_INVOICE', 'ESTIMATE_MEMO', 'CREDIT_NOTE'
    prefix VARCHAR(20) NOT NULL,         -- e.g. 'INV', 'EST', 'CN'
    next_number INT NOT NULL DEFAULT 1,
    padding INT NOT NULL DEFAULT 4,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (store_id, financial_year, voucher_type)
);

CREATE INDEX IF NOT EXISTS idx_voucher_sequences_lookup 
ON voucher_sequences(store_id, financial_year, voucher_type);

-- Function to compute Indian Financial Year string (April 1 to March 31)
-- Example: 2026-11-23 -> '26-27'; 2027-02-15 -> '26-27'; 2027-04-01 -> '27-28'
CREATE OR REPLACE FUNCTION get_financial_year(p_date DATE DEFAULT CURRENT_DATE)
RETURNS VARCHAR(20)
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
    v_year INT;
    v_month INT;
    v_start_yy INT;
    v_end_yy INT;
BEGIN
    v_year := EXTRACT(YEAR FROM p_date)::INT;
    v_month := EXTRACT(MONTH FROM p_date)::INT;
    
    IF v_month >= 4 THEN
        v_start_yy := v_year % 100;
        v_end_yy := (v_year + 1) % 100;
    ELSE
        v_start_yy := (v_year - 1) % 100;
        v_end_yy := v_year % 100;
    END IF;
    
    RETURN LPAD(v_start_yy::TEXT, 2, '0') || '-' || LPAD(v_end_yy::TEXT, 2, '0');
END;
$$;

-- Function to lock and fetch the next sequential voucher number
-- Generates format e.g. 'INV/26-27/0001', 'EST/26-27/0001', 'CN/26-27/0001'
CREATE OR REPLACE FUNCTION get_next_voucher_number(
    p_store_id UUID,
    p_voucher_type VARCHAR,
    p_date DATE DEFAULT CURRENT_DATE
)
RETURNS VARCHAR(100)
LANGUAGE plpgsql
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
    ELSE
        v_prefix := UPPER(SUBSTRING(p_voucher_type, 1, 3));
    END IF;

    -- Ensure sequence row exists
    INSERT INTO voucher_sequences (store_id, financial_year, voucher_type, prefix, next_number, padding)
    VALUES (p_store_id, v_fy, p_voucher_type, v_prefix, 1, v_padding)
    ON CONFLICT (store_id, financial_year, voucher_type) DO NOTHING;

    -- Lock the sequence row with FOR UPDATE to prevent race conditions
    SELECT id, next_number, padding, prefix
    INTO v_seq_id, v_num, v_padding, v_prefix
    FROM voucher_sequences
    WHERE store_id = p_store_id
      AND financial_year = v_fy
      AND voucher_type = p_voucher_type
    FOR UPDATE;

    -- Check against existing invoices/credit notes to prevent any duplicate key errors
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
-- 3. IMMUTABLE APPEND-ONLY DOUBLE-ENTRY LEDGER (ledger_entries)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS ledger_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    ledger_book VARCHAR(10) NOT NULL CHECK (ledger_book IN ('TAX', 'MEMO')),
    voucher_id UUID,
    voucher_no VARCHAR(100) NOT NULL,
    voucher_type VARCHAR(30) NOT NULL,
    entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
    account_id UUID NOT NULL REFERENCES ledger_accounts(id) ON DELETE RESTRICT,
    party_id UUID REFERENCES parties(id) ON DELETE RESTRICT,
    debit_paise BIGINT NOT NULL DEFAULT 0 CHECK (debit_paise >= 0),
    credit_paise BIGINT NOT NULL DEFAULT 0 CHECK (credit_paise >= 0),
    narration TEXT NOT NULL DEFAULT '',
    is_reversal BOOLEAN NOT NULL DEFAULT FALSE,
    reversal_for_entry_id UUID REFERENCES ledger_entries(id) ON DELETE RESTRICT,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT chk_ledger_entries_dr_cr CHECK (
        (debit_paise > 0 AND credit_paise = 0) OR
        (credit_paise > 0 AND debit_paise = 0)
    )
);

CREATE INDEX IF NOT EXISTS idx_ledger_entries_store_book ON ledger_entries(store_id, ledger_book, entry_date);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_voucher ON ledger_entries(store_id, voucher_no);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_account ON ledger_entries(store_id, account_id);
CREATE INDEX IF NOT EXISTS idx_ledger_entries_party ON ledger_entries(store_id, party_id) WHERE party_id IS NOT NULL;

-- 3.1 Immutability Trigger (Prevent UPDATE or DELETE on ledger_entries)
CREATE OR REPLACE FUNCTION trg_prevent_ledger_modification()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    RAISE EXCEPTION 'Double-entry ledger entries are strictly immutable and append-only. Modification or deletion of ledger_entries is prohibited under statutory accounting rules. Post a reversal entry instead.';
END;
$$;

DROP TRIGGER IF EXISTS trg_ledger_entries_immutable ON ledger_entries;
CREATE TRIGGER trg_ledger_entries_immutable
BEFORE UPDATE OR DELETE ON ledger_entries
FOR EACH ROW
EXECUTE FUNCTION trg_prevent_ledger_modification();

-- 3.2 Deferred Constraint Trigger to enforce Debit = Credit balance per voucher
CREATE OR REPLACE FUNCTION trg_check_ledger_voucher_balance()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_diff BIGINT;
BEGIN
    SELECT COALESCE(SUM(debit_paise), 0) - COALESCE(SUM(credit_paise), 0)
    INTO v_diff
    FROM ledger_entries
    WHERE store_id = NEW.store_id
      AND voucher_no = NEW.voucher_no
      AND ledger_book = NEW.ledger_book;

    IF v_diff != 0 THEN
        RAISE EXCEPTION 'Double-entry trial balance mismatch on voucher % (Book: %): Debit - Credit = % paise. Transactions must strictly balance to 0.',
            NEW.voucher_no, NEW.ledger_book, v_diff;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_ledger_voucher_balance_deferred ON ledger_entries;
CREATE CONSTRAINT TRIGGER trg_ledger_voucher_balance_deferred
AFTER INSERT ON ledger_entries
DEFERRABLE INITIALLY DEFERRED
FOR EACH ROW
EXECUTE FUNCTION trg_check_ledger_voucher_balance();

-- 3.3 Trigger to keep ledger_accounts.current_balance_paise synchronized
CREATE OR REPLACE FUNCTION trg_sync_ledger_account_balance()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    UPDATE ledger_accounts
    SET current_balance_paise = current_balance_paise + (NEW.debit_paise - NEW.credit_paise),
        updated_at = NOW()
    WHERE id = NEW.account_id;
    
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_ledger_sync_account_balance ON ledger_entries;
CREATE TRIGGER trg_ledger_sync_account_balance
AFTER INSERT ON ledger_entries
FOR EACH ROW
EXECUTE FUNCTION trg_sync_ledger_account_balance();

-- ------------------------------------------------------------------------------
-- 4. BILL-BY-BILL PAYMENT INTEGRITY (invoices)
-- ------------------------------------------------------------------------------
-- 4.1 Ensure grand_total_paise exists
ALTER TABLE invoices ADD COLUMN IF NOT EXISTS grand_total_paise BIGINT;

-- 4.2 Populate grand_total_paise from total_paise for existing rows
UPDATE invoices
SET grand_total_paise = COALESCE(total_paise, 0)
WHERE grand_total_paise IS NULL;

-- 4.3 Sanitize paid_amount_paise for existing records
UPDATE invoices
SET paid_amount_paise = 0
WHERE paid_amount_paise IS NULL OR paid_amount_paise < 0;

UPDATE invoices
SET paid_amount_paise = grand_total_paise
WHERE paid_amount_paise > grand_total_paise;

-- 4.4 Set NOT NULL and DEFAULT constraints
ALTER TABLE invoices ALTER COLUMN grand_total_paise SET DEFAULT 0;
ALTER TABLE invoices ALTER COLUMN grand_total_paise SET NOT NULL;
ALTER TABLE invoices ALTER COLUMN paid_amount_paise SET DEFAULT 0;
ALTER TABLE invoices ALTER COLUMN paid_amount_paise SET NOT NULL;

-- 4.5 Add generated column balance_due_paise
DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM information_schema.columns 
        WHERE table_name = 'invoices' AND column_name = 'balance_due_paise'
    ) THEN
        ALTER TABLE invoices ADD COLUMN balance_due_paise BIGINT GENERATED ALWAYS AS (grand_total_paise - paid_amount_paise) STORED;
    END IF;
END $$;

-- 4.6 Payment Integrity Check Constraint: 0 <= paid_amount_paise <= grand_total_paise
ALTER TABLE invoices DROP CONSTRAINT IF EXISTS chk_invoices_paid_amount;
ALTER TABLE invoices ADD CONSTRAINT chk_invoices_paid_amount 
CHECK (paid_amount_paise >= 0 AND paid_amount_paise <= grand_total_paise);

-- 4.7 Synchronizer trigger for invoices total_paise <-> grand_total_paise
CREATE OR REPLACE FUNCTION trg_sync_invoice_totals()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.grand_total_paise IS NULL OR NEW.grand_total_paise = 0 THEN
        NEW.grand_total_paise := COALESCE(NEW.total_paise, 0);
    END IF;
    IF NEW.total_paise IS NULL OR NEW.total_paise = 0 THEN
        NEW.total_paise := COALESCE(NEW.grand_total_paise, 0);
    END IF;
    IF NEW.paid_amount_paise IS NULL THEN
        NEW.paid_amount_paise := 0;
    END IF;
    -- Clamp paid_amount_paise between 0 and grand_total_paise
    IF NEW.paid_amount_paise < 0 THEN
        NEW.paid_amount_paise := 0;
    END IF;
    IF NEW.paid_amount_paise > NEW.grand_total_paise THEN
        NEW.paid_amount_paise := NEW.grand_total_paise;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_invoices_sync_totals ON invoices;
CREATE TRIGGER trg_invoices_sync_totals
BEFORE INSERT OR UPDATE ON invoices
FOR EACH ROW
EXECUTE FUNCTION trg_sync_invoice_totals();

CREATE INDEX IF NOT EXISTS idx_invoices_balance_due ON invoices(store_id, balance_due_paise) 
WHERE status = 'ACTIVE';

-- ------------------------------------------------------------------------------
-- 5. ROW LEVEL SECURITY (RLS)
-- ------------------------------------------------------------------------------
ALTER TABLE ledger_accounts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Store access for ledger_accounts" ON ledger_accounts;
CREATE POLICY "Store access for ledger_accounts" ON ledger_accounts
    FOR ALL
    USING (is_store_accessible(store_id))
    WITH CHECK (is_store_accessible(store_id));

ALTER TABLE voucher_sequences ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Store access for voucher_sequences" ON voucher_sequences;
CREATE POLICY "Store access for voucher_sequences" ON voucher_sequences
    FOR ALL
    USING (is_store_accessible(store_id))
    WITH CHECK (is_store_accessible(store_id));

ALTER TABLE ledger_entries ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Store access for ledger_entries" ON ledger_entries;
CREATE POLICY "Store access for ledger_entries" ON ledger_entries
    FOR ALL
    USING (is_store_accessible(store_id))
    WITH CHECK (is_store_accessible(store_id));
