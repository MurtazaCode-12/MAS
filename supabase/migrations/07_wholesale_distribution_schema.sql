-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Wholesale, Distribution & B2B Schema
-- 07_wholesale_distribution_schema.sql
-- Covers: Dual Rates, Price Lists, Volume Slabs, Sales Orders, Packing Slips,
-- Logistics, Bill-by-Bill Settlements, PDCs, Salesmen, Approvals, Void Archive
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. DUAL RATES ON PRODUCTS & UOM TIERS (Taxable vs. Memo Rate)
-- ------------------------------------------------------------------------------
ALTER TABLE products 
ADD COLUMN IF NOT EXISTS taxable_rate_paise BIGINT NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS memo_rate_paise BIGINT NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS reorder_level_qty NUMERIC(15, 3) NOT NULL DEFAULT 10.000,
ADD COLUMN IF NOT EXISTS default_godown_id UUID REFERENCES warehouses(id) ON DELETE SET NULL;

ALTER TABLE product_uom_tiers
ADD COLUMN IF NOT EXISTS taxable_rate_paise BIGINT NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS memo_rate_paise BIGINT NOT NULL DEFAULT 0;

-- Backfill initial rates from existing wholesale/retail prices if not set
UPDATE products 
SET taxable_rate_paise = COALESCE((SELECT wholesale_price_paise FROM product_uom_tiers WHERE product_id = products.id LIMIT 1), 0),
    memo_rate_paise = COALESCE((SELECT retail_price_paise FROM product_uom_tiers WHERE product_id = products.id LIMIT 1), 0)
WHERE taxable_rate_paise = 0 AND memo_rate_paise = 0;

UPDATE product_uom_tiers
SET taxable_rate_paise = wholesale_price_paise,
    memo_rate_paise = retail_price_paise
WHERE taxable_rate_paise = 0 AND memo_rate_paise = 0;

-- ------------------------------------------------------------------------------
-- 2. PARTY CREDIT RISK, BLACKLIST & PRICING TIERS
-- ------------------------------------------------------------------------------
ALTER TABLE parties
ADD COLUMN IF NOT EXISTS credit_hold BOOLEAN NOT NULL DEFAULT FALSE,
ADD COLUMN IF NOT EXISTS credit_hold_reason TEXT,
ADD COLUMN IF NOT EXISTS is_blacklisted BOOLEAN NOT NULL DEFAULT FALSE,
ADD COLUMN IF NOT EXISTS blacklist_reason TEXT,
ADD COLUMN IF NOT EXISTS pricing_tier VARCHAR(50) NOT NULL DEFAULT 'RETAILER' 
  CHECK (pricing_tier IN ('SUPER_STOCKIST', 'WHOLESALER', 'SEMI_WHOLESALER', 'RETAILER', 'SPECIAL')),
ADD COLUMN IF NOT EXISTS default_salesman_id UUID;

-- ------------------------------------------------------------------------------
-- 3. PARTY-WISE PRICE LISTS & VOLUME PRICING SLABS
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS price_lists (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    code VARCHAR(50) NOT NULL,
    name VARCHAR(150) NOT NULL,
    tier_type VARCHAR(50) NOT NULL DEFAULT 'WHOLESALER',
    currency VARCHAR(3) NOT NULL DEFAULT 'INR',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(store_id, code)
);

CREATE TABLE IF NOT EXISTS price_list_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    price_list_id UUID NOT NULL REFERENCES price_lists(id) ON DELETE CASCADE,
    product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    uom_id UUID NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
    taxable_rate_paise BIGINT NOT NULL,
    memo_rate_paise BIGINT NOT NULL,
    min_qty NUMERIC(15, 3) NOT NULL DEFAULT 1.000,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(price_list_id, product_id, uom_id)
);

CREATE TABLE IF NOT EXISTS party_price_list_assignments (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    party_id UUID NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
    price_list_id UUID NOT NULL REFERENCES price_lists(id) ON DELETE CASCADE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(store_id, party_id)
);

-- Quantity-Based Volume Slabs (e.g. 1-10 = base rate, 11-50 = 3% off, 51+ = 5% off)
CREATE TABLE IF NOT EXISTS volume_pricing_slabs (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    uom_id UUID REFERENCES units_of_measure(id) ON DELETE RESTRICT,
    min_qty NUMERIC(15, 3) NOT NULL,
    max_qty NUMERIC(15, 3), -- NULL denotes open-ended (e.g. 51+ units)
    discount_type VARCHAR(20) NOT NULL DEFAULT 'PERCENT' CHECK (discount_type IN ('PERCENT', 'FLAT_PAISE', 'FIXED_RATE_PAISE')),
    discount_value NUMERIC(15, 2) NOT NULL,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------------------------
-- 4. SALESMEN & FIELD AGENTS
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS salesmen (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    code VARCHAR(50) NOT NULL,
    name VARCHAR(150) NOT NULL,
    phone VARCHAR(20),
    email VARCHAR(100),
    territory VARCHAR(150),
    commission_rate_percent NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
    commission_type VARCHAR(30) NOT NULL DEFAULT 'ON_SALES' CHECK (commission_type IN ('ON_SALES', 'ON_COLLECTIONS')),
    monthly_target_paise BIGINT NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(store_id, code)
);

-- ------------------------------------------------------------------------------
-- 5. ORDER-TO-DISPATCH PIPELINE (Sales Orders & Packing Slips)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS sales_orders (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    branch_id UUID REFERENCES branches(id) ON DELETE SET NULL,
    order_number VARCHAR(100) NOT NULL,
    order_date DATE NOT NULL DEFAULT CURRENT_DATE,
    expected_delivery_date DATE,
    party_id UUID NOT NULL REFERENCES parties(id) ON DELETE RESTRICT,
    salesman_id UUID REFERENCES salesmen(id) ON DELETE SET NULL,
    warehouse_id UUID REFERENCES warehouses(id) ON DELETE SET NULL,
    
    status VARCHAR(30) NOT NULL DEFAULT 'CONFIRMED' 
      CHECK (status IN ('DRAFT', 'PENDING_APPROVAL', 'CONFIRMED', 'PACKED', 'PARTIALLY_DISPATCHED', 'COMPLETED', 'CANCELLED')),
    
    subtotal_paise BIGINT NOT NULL DEFAULT 0,
    discount_paise BIGINT NOT NULL DEFAULT 0,
    taxable_paise BIGINT NOT NULL DEFAULT 0,
    cgst_paise BIGINT NOT NULL DEFAULT 0,
    sgst_paise BIGINT NOT NULL DEFAULT 0,
    igst_paise BIGINT NOT NULL DEFAULT 0,
    round_off_paise BIGINT NOT NULL DEFAULT 0,
    total_paise BIGINT NOT NULL DEFAULT 0,
    
    -- Logistics & Transport Planning
    transporter_name VARCHAR(150),
    dispatch_mode VARCHAR(50) DEFAULT 'ROAD',
    shipping_address TEXT,
    notes TEXT,
    terms_conditions TEXT,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(store_id, order_number)
);

CREATE TABLE IF NOT EXISTS sales_order_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    sales_order_id UUID NOT NULL REFERENCES sales_orders(id) ON DELETE CASCADE,
    product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    uom_id UUID NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
    conversion_multiplier NUMERIC(15, 4) NOT NULL DEFAULT 1.0000,
    ordered_qty NUMERIC(15, 3) NOT NULL,
    dispatched_qty NUMERIC(15, 3) NOT NULL DEFAULT 0.000,
    remaining_qty NUMERIC(15, 3) GENERATED ALWAYS AS (ordered_qty - dispatched_qty) STORED,
    
    unit_rate_paise BIGINT NOT NULL,
    discount_percent NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
    discount_paise BIGINT NOT NULL DEFAULT 0,
    taxable_paise BIGINT NOT NULL DEFAULT 0,
    gst_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
    cgst_paise BIGINT NOT NULL DEFAULT 0,
    sgst_paise BIGINT NOT NULL DEFAULT 0,
    igst_paise BIGINT NOT NULL DEFAULT 0,
    total_item_paise BIGINT NOT NULL DEFAULT 0,
    
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Packing Slips for Warehouse fulfillment (Prices Omitted)
CREATE TABLE IF NOT EXISTS packing_slips (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    packing_slip_number VARCHAR(100) NOT NULL,
    sales_order_id UUID REFERENCES sales_orders(id) ON DELETE SET NULL,
    party_id UUID NOT NULL REFERENCES parties(id) ON DELETE RESTRICT,
    warehouse_id UUID REFERENCES warehouses(id) ON DELETE SET NULL,
    
    packed_by VARCHAR(150),
    checker_name VARCHAR(150),
    total_boxes INT NOT NULL DEFAULT 1,
    total_weight_kg NUMERIC(10, 3),
    
    transporter_name VARCHAR(150),
    lr_number VARCHAR(100),
    vehicle_number VARCHAR(50),
    dispatch_mode VARCHAR(50) NOT NULL DEFAULT 'ROAD'
      CHECK (dispatch_mode IN ('ROAD', 'COURIER', 'SELF_PICKUP', 'TEMPO', 'RAIL', 'AIR')),
    dispatch_date DATE,
    
    status VARCHAR(30) NOT NULL DEFAULT 'PACKED'
      CHECK (status IN ('PENDING', 'PACKED', 'DISPATCHED', 'INVOICED', 'CANCELLED')),
    
    notes TEXT,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(store_id, packing_slip_number)
);

CREATE TABLE IF NOT EXISTS packing_slip_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    packing_slip_id UUID NOT NULL REFERENCES packing_slips(id) ON DELETE CASCADE,
    sales_order_item_id UUID REFERENCES sales_order_items(id) ON DELETE SET NULL,
    product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    uom_id UUID NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
    packed_qty NUMERIC(15, 3) NOT NULL,
    bin_location VARCHAR(50),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------------------------
-- 6. INVOICE UPGRADE: LOGISTICS, DISCOUNTS & ORDER LINKAGE
-- ------------------------------------------------------------------------------
ALTER TABLE invoices
ADD COLUMN IF NOT EXISTS sales_order_id UUID REFERENCES sales_orders(id) ON DELETE SET NULL,
ADD COLUMN IF NOT EXISTS packing_slip_id UUID REFERENCES packing_slips(id) ON DELETE SET NULL,
ADD COLUMN IF NOT EXISTS salesman_id UUID REFERENCES salesmen(id) ON DELETE SET NULL,
ADD COLUMN IF NOT EXISTS warehouse_id UUID REFERENCES warehouses(id) ON DELETE SET NULL,

-- Logistics Fields
ADD COLUMN IF NOT EXISTS packed_by VARCHAR(150),
ADD COLUMN IF NOT EXISTS transporter_name VARCHAR(150),
ADD COLUMN IF NOT EXISTS lr_number VARCHAR(100),
ADD COLUMN IF NOT EXISTS vehicle_number VARCHAR(50),
ADD COLUMN IF NOT EXISTS dispatch_mode VARCHAR(50) DEFAULT 'ROAD',
ADD COLUMN IF NOT EXISTS dispatch_date DATE,

-- Itemized Additional Freight & Packing Charges
ADD COLUMN IF NOT EXISTS packing_charges_paise BIGINT NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS handling_charges_paise BIGINT NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS freight_charges_paise BIGINT NOT NULL DEFAULT 0,
ADD COLUMN IF NOT EXISTS freight_gst_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
ADD COLUMN IF NOT EXISTS freight_gst_paise BIGINT NOT NULL DEFAULT 0,

-- Invoice-Level Discount
ADD COLUMN IF NOT EXISTS invoice_discount_type VARCHAR(20) DEFAULT 'PERCENT',
ADD COLUMN IF NOT EXISTS invoice_discount_value NUMERIC(10, 2) DEFAULT 0.00,
ADD COLUMN IF NOT EXISTS invoice_discount_paise BIGINT NOT NULL DEFAULT 0;

-- ------------------------------------------------------------------------------
-- 7. DEBIT NOTES (Rate Differences, Short-Supply Claims & Additional Charges)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS debit_notes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    party_id UUID NOT NULL REFERENCES parties(id) ON DELETE RESTRICT,
    invoice_id UUID REFERENCES invoices(id) ON DELETE RESTRICT,
    debit_note_number VARCHAR(100) NOT NULL,
    issue_date DATE NOT NULL DEFAULT CURRENT_DATE,
    reason TEXT NOT NULL,
    amount_paise BIGINT NOT NULL,
    remaining_balance_paise BIGINT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'ISSUED' CHECK (status IN ('ISSUED', 'SETTLED', 'VOIDED')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(store_id, debit_note_number)
);

CREATE TABLE IF NOT EXISTS debit_note_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    debit_note_id UUID NOT NULL REFERENCES debit_notes(id) ON DELETE CASCADE,
    product_id UUID REFERENCES products(id) ON DELETE SET NULL,
    description TEXT NOT NULL,
    quantity NUMERIC(15, 3) NOT NULL DEFAULT 1.000,
    rate_difference_paise BIGINT NOT NULL,
    taxable_paise BIGINT NOT NULL,
    gst_rate NUMERIC(5, 2) NOT NULL DEFAULT 0.00,
    tax_paise BIGINT NOT NULL DEFAULT 0,
    total_paise BIGINT NOT NULL
);

-- ------------------------------------------------------------------------------
-- 8. BILL-BY-BILL SETTLEMENT & PAYMENT RECEIPTS
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payment_receipts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    party_id UUID NOT NULL REFERENCES parties(id) ON DELETE RESTRICT,
    receipt_number VARCHAR(100) NOT NULL,
    receipt_date DATE NOT NULL DEFAULT CURRENT_DATE,
    amount_paise BIGINT NOT NULL,
    payment_mode VARCHAR(30) NOT NULL CHECK (payment_mode IN ('CASH', 'BANK_TRANSFER', 'UPI', 'CHEQUE')),
    bank_name VARCHAR(150),
    reference_no VARCHAR(100),
    unallocated_amount_paise BIGINT NOT NULL DEFAULT 0,
    narration TEXT,
    salesman_id UUID REFERENCES salesmen(id) ON DELETE SET NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'CONFIRMED' CHECK (status IN ('CONFIRMED', 'CANCELLED')),
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(store_id, receipt_number)
);

CREATE TABLE IF NOT EXISTS bill_settlements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    payment_receipt_id UUID NOT NULL REFERENCES payment_receipts(id) ON DELETE CASCADE,
    invoice_id UUID NOT NULL REFERENCES invoices(id) ON DELETE RESTRICT,
    allocated_amount_paise BIGINT NOT NULL,
    settlement_date DATE NOT NULL DEFAULT CURRENT_DATE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------------------------
-- 9. POST-DATED CHEQUE (PDC) REGISTER
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS pdc_register (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    party_id UUID NOT NULL REFERENCES parties(id) ON DELETE RESTRICT,
    cheque_number VARCHAR(50) NOT NULL,
    bank_name VARCHAR(150) NOT NULL,
    branch_name VARCHAR(100),
    maturity_date DATE NOT NULL,
    amount_paise BIGINT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING' 
      CHECK (status IN ('PENDING', 'DEPOSITED', 'CLEARED', 'BOUNCED', 'RETURNED')),
    deposit_date DATE,
    clearance_date DATE,
    bounce_date DATE,
    bounce_charges_paise BIGINT NOT NULL DEFAULT 0,
    bounce_reason TEXT,
    salesman_id UUID REFERENCES salesmen(id) ON DELETE SET NULL,
    receipt_id UUID REFERENCES payment_receipts(id) ON DELETE SET NULL,
    notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------------------------
-- 10. MAKER-CHECKER APPROVAL QUEUE
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS approval_requests (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    request_type VARCHAR(50) NOT NULL 
      CHECK (request_type IN ('EXTRA_DISCOUNT', 'CREDIT_LIMIT_OVERRIDE', 'BLACKLIST_OVERRIDE', 'SALES_ORDER', 'MEMO_PURGE')),
    document_type VARCHAR(50) NOT NULL, -- 'INVOICE', 'SALES_ORDER', 'ESTIMATE_MEMO'
    document_id UUID,
    document_number VARCHAR(100),
    party_id UUID REFERENCES parties(id) ON DELETE SET NULL,
    requested_by UUID,
    requested_value_numeric NUMERIC(15, 2),
    justification TEXT NOT NULL,
    status VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED')),
    reviewed_by UUID,
    reviewed_at TIMESTAMPTZ,
    review_notes TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------------------------
-- 11. INTER-GODOWN TRANSFERS
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS godown_transfers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    transfer_number VARCHAR(100) NOT NULL,
    transfer_date DATE NOT NULL DEFAULT CURRENT_DATE,
    from_warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
    to_warehouse_id UUID NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
    status VARCHAR(20) NOT NULL DEFAULT 'COMPLETED' 
      CHECK (status IN ('DRAFT', 'IN_TRANSIT', 'COMPLETED', 'CANCELLED')),
    notes TEXT,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE(store_id, transfer_number)
);

CREATE TABLE IF NOT EXISTS godown_transfer_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    transfer_id UUID NOT NULL REFERENCES godown_transfers(id) ON DELETE CASCADE,
    product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    quantity_base_units NUMERIC(15, 3) NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ------------------------------------------------------------------------------
-- 12. VOIDED DOCUMENTS ARCHIVE & RECYCLE BIN (No Blind Deletions)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS voided_documents_archive (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    document_type VARCHAR(50) NOT NULL, -- 'ESTIMATE_MEMO', 'SALES_ORDER', 'PACKING_SLIP', etc.
    document_id UUID NOT NULL,
    document_number VARCHAR(100) NOT NULL,
    party_id UUID REFERENCES parties(id) ON DELETE SET NULL,
    party_name VARCHAR(255),
    total_paise BIGINT NOT NULL DEFAULT 0,
    deleted_by UUID,
    deleted_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    deletion_reason TEXT NOT NULL,
    document_payload JSONB NOT NULL,
    is_purged BOOLEAN NOT NULL DEFAULT FALSE,
    purged_by UUID,
    purged_at TIMESTAMPTZ
);

-- ------------------------------------------------------------------------------
-- 13. INDEXES FOR PERFORMANCE & HIGH CONCURRENCY
-- ------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_invoice_items_lookup 
ON invoice_items(product_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_invoices_party_date 
ON invoices(party_id, invoice_date DESC);

CREATE INDEX IF NOT EXISTS idx_invoices_type_status 
ON invoices(store_id, invoice_type, status);

CREATE INDEX IF NOT EXISTS idx_pdc_maturity 
ON pdc_register(store_id, maturity_date, status);

CREATE INDEX IF NOT EXISTS idx_bill_settlements_invoice 
ON bill_settlements(invoice_id);

CREATE INDEX IF NOT EXISTS idx_sales_order_status 
ON sales_orders(store_id, status);

CREATE INDEX IF NOT EXISTS idx_volume_slabs_prod 
ON volume_pricing_slabs(product_id, is_active);
