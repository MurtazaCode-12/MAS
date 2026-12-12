-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Core Schema Migration
-- 01_core_schema.sql
-- ==============================================================================

-- Enable UUID extension and pgcrypto
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ------------------------------------------------------------------------------
-- 1. MULTI-TENANCY & STORES
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS stores (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    code VARCHAR(50) NOT NULL UNIQUE,
    name VARCHAR(255) NOT NULL,
    legal_name VARCHAR(255),
    gstin VARCHAR(15),
    pan VARCHAR(10),
    phone VARCHAR(20),
    email VARCHAR(100),
    address_line1 TEXT NOT NULL,
    address_line2 TEXT,
    city VARCHAR(100) NOT NULL,
    state VARCHAR(100) NOT NULL,
    state_code VARCHAR(2) NOT NULL, -- E.g. '27' for Maharashtra, '07' for Delhi
    pincode VARCHAR(10) NOT NULL,
    default_cash_account_id UUID,
    default_sales_account_id UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS user_stores (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id UUID NOT NULL, -- references auth.users(id)
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    role VARCHAR(50) NOT NULL CHECK (role IN ('OWNER', 'MANAGER', 'CASHIER', 'ACCOUNTANT')),
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (user_id, store_id)
);

-- ------------------------------------------------------------------------------
-- 2. AREAS & ROUTES (For Customer Grouping & Recovery Route Tracking)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS areas (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    code VARCHAR(50) NOT NULL,
    name VARCHAR(150) NOT NULL,
    city VARCHAR(100),
    assigned_salesman VARCHAR(150),
    route_sequence INT DEFAULT 1,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (store_id, code)
);

-- ------------------------------------------------------------------------------
-- 3. PARTIES (CUSTOMERS & SUPPLIERS)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS parties (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    area_id UUID REFERENCES areas(id) ON DELETE SET NULL,
    code VARCHAR(50) NOT NULL,
    name VARCHAR(255) NOT NULL,
    trade_name VARCHAR(255),
    party_type VARCHAR(20) NOT NULL CHECK (party_type IN ('CUSTOMER', 'SUPPLIER', 'BOTH')),
    gstin VARCHAR(15),
    pan VARCHAR(10),
    contact_person VARCHAR(150),
    phone VARCHAR(20),
    email VARCHAR(100),
    billing_address_line1 TEXT,
    billing_address_line2 TEXT,
    city VARCHAR(100),
    state VARCHAR(100),
    state_code VARCHAR(2),
    pincode VARCHAR(10),
    credit_limit_paise BIGINT NOT NULL DEFAULT 0, -- In paise (e.g., 50000000 = 5 Lakh INR)
    credit_days INT NOT NULL DEFAULT 0,
    opening_balance_paise BIGINT NOT NULL DEFAULT 0, -- Positive = Receivable, Negative = Payable
    current_balance_paise BIGINT NOT NULL DEFAULT 0,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (store_id, code)
);

-- ------------------------------------------------------------------------------
-- 4. UNIT OF MEASURE (UOM) DEFINITIONS
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS units_of_measure (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    code VARCHAR(20) NOT NULL, -- E.g. 'PCS', 'SET', 'BOX', 'KG', 'MTR', 'CTN'
    name VARCHAR(100) NOT NULL, -- E.g. 'Pieces', 'Sets', 'Boxes'
    is_fractional BOOLEAN NOT NULL DEFAULT FALSE, -- If true, allows decimal qty (like 1.5 KG)
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (store_id, code)
);

-- ------------------------------------------------------------------------------
-- 5. PRODUCTS & NESTED MULTI-TIER UOM PRICING
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS products (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    sku VARCHAR(100) NOT NULL,
    barcode VARCHAR(100),
    name VARCHAR(255) NOT NULL,
    description TEXT,
    hsn_code VARCHAR(20) NOT NULL, -- Harmonized System of Nomenclature for Indian GST
    gst_rate NUMERIC(5, 2) NOT NULL DEFAULT 18.00, -- E.g. 0%, 5%, 12%, 18%, 28%
    base_uom_id UUID NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT, 
    -- The base UOM is the lowest atomic denominator (e.g. Piece)
    -- All inventory quantities are strictly tracked in base UOM to prevent rounding errors
    current_stock_base_qty NUMERIC(15, 3) NOT NULL DEFAULT 0.000,
    min_stock_alert_qty NUMERIC(15, 3) DEFAULT 0.000,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (store_id, sku)
);

-- Nested multi-tier UOM conversions for a product (e.g. 1 Box = 12 Sets = 144 Pieces)
CREATE TABLE IF NOT EXISTS product_uom_tiers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    uom_id UUID NOT NULL REFERENCES units_of_measure(id) ON DELETE RESTRICT,
    tier_level INT NOT NULL, -- 1: Highest (e.g. Box), 2: Intermediate (e.g. Set), 3: Base (e.g. Piece)
    conversion_multiplier NUMERIC(15, 4) NOT NULL, 
    -- E.g. If base is Piece:
    -- Box multiplier = 144 (1 Box = 144 Pieces)
    -- Set multiplier = 12 (1 Set = 12 Pieces)
    -- Piece multiplier = 1 (1 Piece = 1 Piece)
    barcode VARCHAR(100),
    wholesale_price_paise BIGINT NOT NULL, -- Price per this UOM in paise
    retail_price_paise BIGINT NOT NULL,
    mrp_paise BIGINT NOT NULL,
    purchase_price_paise BIGINT NOT NULL DEFAULT 0,
    is_default_sales_uom BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (product_id, uom_id),
    UNIQUE (product_id, tier_level)
);

-- ------------------------------------------------------------------------------
-- 6. DOUBLE-ENTRY CHART OF ACCOUNTS
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS account_groups (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    code VARCHAR(50) NOT NULL,
    name VARCHAR(150) NOT NULL,
    parent_group_id UUID REFERENCES account_groups(id) ON DELETE RESTRICT,
    category VARCHAR(20) NOT NULL CHECK (category IN ('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (store_id, code)
);

CREATE TABLE IF NOT EXISTS accounts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    group_id UUID NOT NULL REFERENCES account_groups(id) ON DELETE RESTRICT,
    code VARCHAR(50) NOT NULL,
    name VARCHAR(255) NOT NULL,
    account_type VARCHAR(20) NOT NULL CHECK (account_type IN ('ASSET', 'LIABILITY', 'EQUITY', 'REVENUE', 'EXPENSE')),
    is_reconciliation BOOLEAN NOT NULL DEFAULT FALSE,
    opening_balance_paise BIGINT NOT NULL DEFAULT 0, -- Positive = Debit, Negative = Credit
    current_balance_paise BIGINT NOT NULL DEFAULT 0,
    is_system_account BOOLEAN NOT NULL DEFAULT FALSE,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (store_id, code)
);
