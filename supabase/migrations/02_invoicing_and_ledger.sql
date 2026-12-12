-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Invoicing & Ledger Migration
-- 02_invoicing_and_ledger.sql
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. INVOICES (Pakka GST & Kaccha Estimates)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS invoices (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    party_id UUID NOT NULL REFERENCES parties(id) ON DELETE RESTRICT,
    invoice_type VARCHAR(30) NOT NULL CHECK (invoice_type IN ('PAKKA_GST', 'KACCHA_ESTIMATE')),
    pos_mode VARCHAR(20) NOT NULL DEFAULT 'RETAIL' CHECK (pos_mode IN ('RETAIL', 'WHOLESALE')),
    invoice_number VARCHAR(100) NOT NULL,
    invoice_date DATE NOT NULL DEFAULT CURRENT_DATE,
    due_date DATE,
    
    -- Monetary Values strictly stored in paise (1 INR = 100 paise)
    subtotal_paise BIGINT NOT NULL DEFAULT 0,
    discount_paise BIGINT NOT NULL DEFAULT 0,
    taxable_value_paise BIGINT NOT NULL DEFAULT 0,
    cgst_paise BIGINT NOT NULL DEFAULT 0,
    sgst_paise BIGINT NOT NULL DEFAULT 0,
    igst_paise BIGINT NOT NULL DEFAULT 0,
    round_off_paise BIGINT NOT NULL DEFAULT 0, -- can be negative or positive
    total_paise BIGINT NOT NULL DEFAULT 0,
    paid_amount_paise BIGINT NOT NULL DEFAULT 0,
    balance_amount_paise BIGINT NOT NULL DEFAULT 0,
    
    payment_mode VARCHAR(30) NOT NULL DEFAULT 'CASH' CHECK (payment_mode IN ('CASH', 'BANK_TRANSFER', 'UPI', 'CREDIT', 'SPLIT')),
    cash_tendered_paise BIGINT DEFAULT 0,
    change_returned_paise BIGINT DEFAULT 0,
    
    -- Status & Audit Trail (Strict NO Hard Deletes)
    status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE', 'VOIDED')),
    voided_at TIMESTAMPTZ,
    void_reason TEXT,
    voided_by UUID,
    reversal_journal_id UUID,

    -- India GST E-Invoicing & E-Way Bill fields
    irn_hash VARCHAR(100),
    ack_no VARCHAR(50),
    ack_date TIMESTAMPTZ,
    signed_qr_code TEXT,
    eway_bill_no VARCHAR(50),
    eway_bill_date TIMESTAMPTZ,
    eway_bill_valid_until TIMESTAMPTZ,

    notes TEXT,
    terms_conditions TEXT,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (store_id, invoice_type, invoice_number)
);

-- ------------------------------------------------------------------------------
-- 2. INVOICE LINE ITEMS
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS invoice_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
    product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    uom_id UUID NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
    tier_level INT NOT NULL,
    
    -- Quantities
    quantity_billed NUMERIC(15, 3) NOT NULL, -- e.g. 2 Boxes
    conversion_multiplier NUMERIC(15, 4) NOT NULL, -- e.g. 144
    base_quantity_deducted NUMERIC(15, 3) NOT NULL, -- 2 * 144 = 288 Pieces (exact impact)

    -- Pricing & Taxes in paise
    unit_rate_paise BIGINT NOT NULL, -- Price per chosen UOM
    discount_percent NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
    discount_paise BIGINT NOT NULL DEFAULT 0,
    taxable_value_paise BIGINT NOT NULL DEFAULT 0,
    gst_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
    cgst_paise BIGINT NOT NULL DEFAULT 0,
    sgst_paise BIGINT NOT NULL DEFAULT 0,
    igst_paise BIGINT NOT NULL DEFAULT 0,
    total_item_paise BIGINT NOT NULL DEFAULT 0,

    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------------------------
-- 3. DOUBLE-ENTRY GENERAL JOURNAL
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS journal_entries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    voucher_no VARCHAR(100) NOT NULL,
    voucher_type VARCHAR(30) NOT NULL CHECK (voucher_type IN ('SALES', 'PURCHASE', 'RECEIPT', 'PAYMENT', 'JOURNAL', 'CONTRA', 'REVERSAL')),
    entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
    narration TEXT NOT NULL,
    reference_type VARCHAR(30) CHECK (reference_type IN ('INVOICE', 'PARTY_PAYMENT', 'STOCK_ADJUSTMENT', 'MANUAL', 'INVOICE_REVERSAL')),
    reference_id UUID,
    status VARCHAR(20) NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED', 'VOIDED')),
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (store_id, voucher_type, voucher_no)
);

CREATE TABLE IF NOT EXISTS journal_lines (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    journal_entry_id UUID NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
    account_id UUID NOT NULL REFERENCES accounts(id) ON DELETE RESTRICT,
    debit_paise BIGINT NOT NULL DEFAULT 0 CHECK (debit_paise >= 0),
    credit_paise BIGINT NOT NULL DEFAULT 0 CHECK (credit_paise >= 0),
    line_narration TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    -- Enforce either debit or credit is positive
    CONSTRAINT chk_debit_or_credit CHECK (
        (debit_paise > 0 AND credit_paise = 0) OR
        (credit_paise > 0 AND debit_paise = 0)
    )
);

-- ------------------------------------------------------------------------------
-- 4. STOCK LEDGER (Perpetual Inventory Tracking)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS stock_ledger (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    transaction_type VARCHAR(30) NOT NULL CHECK (transaction_type IN ('SALE', 'PURCHASE', 'ADJUSTMENT', 'SALE_REVERSAL', 'PURCHASE_REVERSAL')),
    reference_type VARCHAR(30) NOT NULL CHECK (reference_type IN ('INVOICE', 'BILL', 'STOCK_COUNT', 'REVERSAL')),
    reference_id UUID NOT NULL,
    quantity_change_base_units NUMERIC(15, 3) NOT NULL, -- Negative for sales, positive for purchase/reversal
    balance_after_base_units NUMERIC(15, 3) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Fast Indexes for ledger and reporting queries
CREATE INDEX IF NOT EXISTS idx_invoices_store_date ON invoices(store_id, invoice_date);
CREATE INDEX IF NOT EXISTS idx_invoices_party ON invoices(party_id);
CREATE INDEX IF NOT EXISTS idx_journal_lines_account ON journal_lines(account_id);
CREATE INDEX IF NOT EXISTS idx_journal_entries_date ON journal_entries(store_id, entry_date);
CREATE INDEX IF NOT EXISTS idx_stock_ledger_product ON stock_ledger(product_id, created_at DESC);
