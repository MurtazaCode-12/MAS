-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Migration 20
-- 20_atomic_sync_engine_and_module_rpcs.sql
-- Comprehensive Atomic Sync Engine: Bill -> Stock Movements -> Double-Entry Ledger -> Party Balances
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. SEED INPUT GST ACCOUNTS INTO CHART OF ACCOUNTS
-- ------------------------------------------------------------------------------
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
        (p_store_id, 'ACC-CGST-IN', 'Input Central GST (CGST ITC)', 'ASSET', 'Duties & Taxes', TRUE, TRUE),
        (p_store_id, 'ACC-SGST-IN', 'Input State GST (SGST ITC)', 'ASSET', 'Duties & Taxes', TRUE, TRUE),
        (p_store_id, 'ACC-IGST-IN', 'Input Integrated GST (IGST ITC)', 'ASSET', 'Duties & Taxes', TRUE, TRUE),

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

-- ------------------------------------------------------------------------------
-- 2. CREATE STOCK_MOVEMENTS AUDIT TABLE
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS stock_movements (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE RESTRICT,
    product_id UUID NOT NULL REFERENCES products(id) ON DELETE RESTRICT,
    variant_id UUID REFERENCES product_variants(id) ON DELETE SET NULL,
    size_id UUID REFERENCES product_sizes(id) ON DELETE SET NULL,
    warehouse_id UUID REFERENCES warehouses(id) ON DELETE SET NULL,
    movement_type VARCHAR(50) NOT NULL CHECK (movement_type IN (
        'OUTWARD_SALE', 'INWARD_PURCHASE', 'SALES_RETURN', 
        'PURCHASE_RETURN', 'VOID_RETURN', 'TRANSFER_IN', 
        'TRANSFER_OUT', 'ADJUSTMENT_ADD', 'ADJUSTMENT_SUB'
    )),
    reference_type VARCHAR(50) NOT NULL, -- 'TAX_INVOICE', 'ESTIMATE_MEMO', 'PURCHASE_BILL', 'CREDIT_NOTE', 'VOID_LOG'
    reference_id UUID NOT NULL,
    reference_number VARCHAR(100),
    quantity_base_units NUMERIC(15, 3) NOT NULL, -- Negative for sales/deduction, positive for purchase/return
    unit_cost_paise BIGINT DEFAULT 0,
    balance_after_base_units NUMERIC(15, 3) NOT NULL,
    notes TEXT,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stock_movements_prod ON stock_movements(product_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movements_store_date ON stock_movements(store_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_stock_movements_ref ON stock_movements(reference_id);

-- Ensure required columns exist on invoice_items and parties
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS hsn_code VARCHAR(20);
ALTER TABLE invoice_items ADD COLUMN IF NOT EXISTS discount_paise BIGINT DEFAULT 0;
ALTER TABLE parties ADD COLUMN IF NOT EXISTS area_name VARCHAR(150);
ALTER TABLE products ADD COLUMN IF NOT EXISTS last_purchase_cost_paise BIGINT DEFAULT 0;

-- Enable RLS on stock_movements
ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_stock_movements ON stock_movements;
CREATE POLICY tenant_isolation_stock_movements ON stock_movements
    FOR ALL
    USING (is_store_accessible(store_id))
    WITH CHECK (is_store_accessible(store_id));

-- ------------------------------------------------------------------------------
-- 3. HARDEN CREATE_INVOICE_ATOMIC (Tax Invoices F8 & Estimate Memos Shift+F8)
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
    v_curr_party_balance BIGINT := 0;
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

    -- Ledger Account IDs
    v_acc_debtors UUID;
    v_acc_sales UUID;
    v_acc_cgst_out UUID;
    v_acc_sgst_out UUID;
    v_acc_igst_out UUID;
    v_acc_roundoff UUID;
    v_acc_cash UUID;
    v_acc_bank UUID;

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
    v_store_id := (p_payload->>'store_id')::UUID;
    v_invoice_type := p_payload->>'invoice_type';
    IF v_invoice_type NOT IN ('PAKKA_GST', 'KACCHA_ESTIMATE') THEN
        RAISE EXCEPTION 'Invalid invoice type: %. Must be PAKKA_GST or KACCHA_ESTIMATE', v_invoice_type;
    END IF;

    -- Check Store License & Module Enablement
    IF v_invoice_type = 'PAKKA_GST' THEN
        PERFORM check_store_license_and_module(v_store_id, 'tax_invoices');
    ELSE
        PERFORM check_store_license_and_module(v_store_id, 'estimate_memos');
    END IF;

    -- Safe UUID Extraction
    IF p_payload->>'party_id' IS NOT NULL AND (p_payload->>'party_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_party_id := (p_payload->>'party_id')::UUID;
    ELSE
        v_party_id := NULL;
    END IF;

    v_party_name := COALESCE(p_payload->>'party_name', 'Counter Cash');
    v_pos_mode := COALESCE(p_payload->>'pos_mode', 'RETAIL');
    v_invoice_number := p_payload->>'invoice_number';
    v_invoice_date := COALESCE((p_payload->>'invoice_date')::DATE, CURRENT_DATE);
    v_payment_mode := COALESCE(p_payload->>'payment_mode', 'CASH');
    v_cash_tendered := COALESCE((p_payload->>'cash_tendered')::BIGINT, 0);
    v_change_returned := COALESCE((p_payload->>'change_returned')::BIGINT, 0);
    v_notes := p_payload->>'notes';
    v_terms := p_payload->>'terms';

    -- Logistics
    v_packed_by := p_payload->>'packed_by';
    v_transporter_name := p_payload->>'transporter_name';
    v_lr_number := p_payload->>'lr_number';
    v_vehicle_number := p_payload->>'vehicle_number';
    v_dispatch_mode := p_payload->>'dispatch_mode';
    v_packing_charges := COALESCE((p_payload->>'packing_charges')::BIGINT, 0);
    v_handling_charges := COALESCE((p_payload->>'handling_charges')::BIGINT, 0);
    v_freight_charges := COALESCE((p_payload->>'freight_charges')::BIGINT, 0);
    v_transport_charges := COALESCE((p_payload->>'transport_charges')::BIGINT, 0);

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
    IF v_party_id IS NOT NULL THEN
        IF NOT EXISTS (SELECT 1 FROM parties WHERE id = v_party_id) THEN
            INSERT INTO parties (
                id, store_id, code, name, trade_name, party_type, is_active,
                current_balance_paise, credit_limit_paise, credit_days
            ) VALUES (
                v_party_id, v_store_id, 'CUST-' || SUBSTRING(v_party_id::TEXT, 1, 6),
                v_party_name, v_party_name, 'CUSTOMER', TRUE, 0, 50000000, 30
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
        v_qty_billed := (v_item->>'quantity_billed')::NUMERIC;
        v_unit_rate := (v_item->>'unit_rate_paise')::BIGINT;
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

    -- Settlement math
    IF v_payment_mode = 'CREDIT' THEN
        v_paid_paise := 0;
        v_balance_due := v_final_total;
        v_final_status := 'UNPAID';
    ELSE
        v_paid_paise := v_final_total;
        v_balance_due := 0;
        v_final_status := 'PAID';
    END IF;

    -- 3. Insert Invoice Master Record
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
    RETURNING id INTO v_invoice_id;

    -- 4. Second Pass: Insert Items, Deduct Stock & Write Stock Movements
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        IF (v_item->>'product_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
            v_item_prod_id := (v_item->>'product_id')::UUID;
        ELSE
            v_item_prod_id := gen_random_uuid();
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

        -- Ensure referenced sizes/variants exist
        IF v_item_size_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM product_sizes WHERE id = v_item_size_id) THEN
            v_item_size_id := NULL;
        END IF;
        IF v_item_variant_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM product_variants WHERE id = v_item_variant_id) THEN
            v_item_variant_id := NULL;
        END IF;

        v_qty_billed := (v_item->>'quantity_billed')::NUMERIC;
        v_unit_rate := (v_item->>'unit_rate_paise')::BIGINT;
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

        -- Check for BOM Bundle Assembly: If product is a kit, also deduct component items
        IF EXISTS (SELECT 1 FROM bom_kits WHERE parent_product_id = v_item_prod_id AND is_active = TRUE) THEN
            FOR v_component IN 
                SELECT bki.component_product_id, bki.quantity_needed, bk.yield_quantity
                FROM bom_kit_items bki
                JOIN bom_kits bk ON bk.id = bki.bom_kit_id
                WHERE bk.parent_product_id = v_item_prod_id AND bk.is_active = TRUE
            LOOP
                UPDATE products
                SET current_stock_base_qty = GREATEST(0, current_stock_base_qty - (v_base_qty_deduct * (v_component.quantity_needed / COALESCE(v_component.yield_quantity, 1.0)))),
                    updated_at = NOW()
                WHERE id = v_component.component_product_id
                RETURNING current_stock_base_qty INTO v_prod_curr_stock;

                -- Log component movement
                INSERT INTO stock_movements (
                    store_id, product_id, movement_type, reference_type,
                    reference_id, reference_number, quantity_base_units,
                    balance_after_base_units, notes, created_by
                ) VALUES (
                    v_store_id, v_component.component_product_id, 'OUTWARD_SALE',
                    v_invoice_type, v_invoice_id, v_invoice_number,
                    -(v_base_qty_deduct * (v_component.quantity_needed / COALESCE(v_component.yield_quantity, 1.0))),
                    COALESCE(v_prod_curr_stock, 0),
                    'BOM Bundle component deduction for ' || v_invoice_number,
                    v_user_id
                );
            END LOOP;
        END IF;

        -- Perpetual Inventory Deduction on Parent Product
        UPDATE products
        SET current_stock_base_qty = GREATEST(0, current_stock_base_qty - v_base_qty_deduct),
            updated_at = NOW()
        WHERE id = v_item_prod_id
        RETURNING current_stock_base_qty INTO v_prod_curr_stock;

        IF v_item_size_id IS NOT NULL THEN
            UPDATE product_sizes
            SET current_stock_base_qty = GREATEST(0, current_stock_base_qty - v_base_qty_deduct),
                updated_at = NOW()
            WHERE id = v_item_size_id;
        END IF;

        IF v_item_variant_id IS NOT NULL THEN
            UPDATE product_variants
            SET current_stock_base_qty = GREATEST(0, current_stock_base_qty - v_base_qty_deduct),
                updated_at = NOW()
            WHERE id = v_item_variant_id;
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

        -- Keep stock_ledger in sync
        INSERT INTO stock_ledger (
            store_id, product_id, transaction_type, reference_type,
            reference_id, quantity_change_base_units, balance_after_base_units, created_at
        ) VALUES (
            v_store_id, v_item_prod_id, 'SALE', 'INVOICE',
            v_invoice_id, -v_base_qty_deduct, COALESCE(v_prod_curr_stock, 0), NOW()
        );
    END LOOP;

    -- 5. Atomic Double-Entry Ledger Posting
    v_ledger_book := CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX' ELSE 'MEMO' END;
    v_acc_debtors := get_ledger_account_id(v_store_id, 'ACC-DEBTORS');
    v_acc_sales := get_ledger_account_id(v_store_id, CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'ACC-SALES-TAX' ELSE 'ACC-SALES-MEMO' END);
    v_acc_cgst_out := get_ledger_account_id(v_store_id, 'ACC-CGST-OUT');
    v_acc_sgst_out := get_ledger_account_id(v_store_id, 'ACC-SGST-OUT');
    v_acc_igst_out := get_ledger_account_id(v_store_id, 'ACC-IGST-OUT');
    v_acc_roundoff := get_ledger_account_id(v_store_id, 'ACC-ROUNDOFF');
    v_acc_cash := get_ledger_account_id(v_store_id, 'ACC-CASH');
    v_acc_bank := get_ledger_account_id(v_store_id, 'ACC-BANK');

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
        'Taxable Sales Revenue from ' || v_invoice_number,
        v_user_id
    );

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

    -- 6. Settlement Entry if Cash / Bank / UPI Tendered
    IF v_paid_paise > 0 THEN
        v_payment_number := get_next_voucher_number(v_store_id, 'RECEIPT', v_invoice_date);

        INSERT INTO bill_payments (
            store_id, invoice_id, party_id, payment_number,
            payment_date, amount_paise, payment_mode, reference_number,
            notes, created_by, created_at
        ) VALUES (
            v_store_id, v_invoice_id, v_party_id, v_payment_number,
            v_invoice_date, v_paid_paise, v_payment_mode,
            'COUNTER-INSTANT', 'Instant counter settlement', v_user_id, NOW()
        );

        -- DEBIT: Cash / Bank
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_payment_number, 'RECEIPT',
            v_invoice_date,
            CASE WHEN v_payment_mode IN ('BANK_TRANSFER', 'BANK', 'UPI', 'CHEQUE') AND v_acc_bank IS NOT NULL THEN v_acc_bank ELSE v_acc_cash END,
            v_party_id, v_paid_paise, 0,
            'Instant settlement for #' || v_invoice_number || ' via ' || v_payment_mode,
            v_user_id
        );

        -- CREDIT: Customer
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_payment_number, 'RECEIPT',
            v_invoice_date, v_acc_debtors, v_party_id, 0, v_paid_paise,
            'Instant settlement for #' || v_invoice_number || ' via ' || v_payment_mode,
            v_user_id
        );
    END IF;

    -- 7. Update Customer Account Balance Due & Credit Exposure %
    IF v_party_id IS NOT NULL THEN
        UPDATE parties 
        SET current_balance_paise = GREATEST(0, current_balance_paise + v_balance_due),
            updated_at = NOW()
        WHERE id = v_party_id;
    END IF;

    -- Return JSON payload
    RETURN jsonb_build_object(
        'success', TRUE,
        'invoice_id', v_invoice_id,
        'invoice_number', v_invoice_number,
        'invoice_type', v_invoice_type,
        'total_paise', v_final_total,
        'paid_amount_paise', v_paid_paise,
        'balance_amount_paise', v_balance_due,
        'payment_status', v_final_status
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 4. HARDEN LOG_BILL_PAYMENT_ATOMIC (Part Payment & Credit Lock Release)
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

    -- Check Store License
    PERFORM check_store_license_and_module(v_inv.store_id, NULL);

    -- Validate payment against remaining balance
    v_new_paid := v_inv.paid_amount_paise + p_amount_paise;
    IF v_new_paid > v_inv.total_paise THEN
        RAISE EXCEPTION 'Payment of ₹% exceeds the bill balance due of ₹%.',
            (p_amount_paise / 100.0)::NUMERIC(15,2),
            (v_inv.balance_amount_paise / 100.0)::NUMERIC(15,2);
    END IF;

    v_new_balance := v_inv.total_paise - v_new_paid;
    v_new_status := CASE WHEN v_new_balance = 0 THEN 'PAID' ELSE 'PARTIAL' END;

    -- 2. Lock party row FOR UPDATE
    IF v_inv.party_id IS NOT NULL THEN
        SELECT * INTO v_party 
        FROM parties 
        WHERE id = v_inv.party_id 
        FOR UPDATE;
    END IF;

    -- 3. Sequential payment receipt number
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

    -- 6. Insert balanced double-entry into ledger_entries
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

    -- CREDIT: Customer Ledger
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

        -- 8. Auto-release credit lock if no overdue bills remain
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
        'overdue_lock_released', NOT COALESCE(v_has_overdue, FALSE)
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 5. HARDEN VOID_ESTIMATE_MEMO_ATOMIC (Void / Delete Estimate Memo with Reversals)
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
    v_curr_stock NUMERIC(15, 3);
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
        RAISE EXCEPTION 'Statutory Tax Invoices cannot be deleted or purged by law. Issue a Credit Note or execute official cancellation.';
    END IF;

    -- Check Store License & Module Enablement
    PERFORM check_store_license_and_module(p_store_id, 'estimate_memos');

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

    -- 4. Reverse Perpetual Inventory Movements (Product, Variant, Size)
    FOR v_item IN SELECT * FROM invoice_items WHERE invoice_id = p_invoice_id
    LOOP
        UPDATE products 
        SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted,
            updated_at = NOW()
        WHERE id = v_item.product_id
        RETURNING current_stock_base_qty INTO v_curr_stock;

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

        -- Write VOID_RETURN movement
        INSERT INTO stock_movements (
            store_id, product_id, variant_id, size_id, warehouse_id,
            movement_type, reference_type, reference_id, reference_number,
            quantity_base_units, unit_cost_paise, balance_after_base_units,
            notes, created_by
        ) VALUES (
            p_store_id, v_item.product_id, v_item.variant_id, v_item.size_id, v_inv.warehouse_id,
            'VOID_RETURN', 'ESTIMATE_MEMO', v_inv.id, v_inv.invoice_number,
            v_item.base_quantity_deducted, v_item.unit_rate_paise, COALESCE(v_curr_stock, 0),
            'Stock restored upon voiding Estimate Memo #' || v_inv.invoice_number,
            p_user_id
        );
    END LOOP;

    -- 5. Mark document as VOIDED
    UPDATE invoices
    SET status = 'VOIDED',
        notes = COALESCE(notes, '') || ' [VOIDED: ' || COALESCE(p_reason, 'Voided by user') || ' at ' || NOW() || ']',
        updated_at = NOW()
    WHERE id = p_invoice_id;

    -- 6. Write Equal Reversing Double-Entry in MEMO Ledger Book
    v_memo_sales_acc := get_ledger_account_id(p_store_id, 'ACC-SALES-MEMO');
    v_debtors_acc := get_ledger_account_id(p_store_id, 'ACC-DEBTORS');

    -- Reversal DEBIT: Memo Sales Revenue
    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
    ) VALUES (
        p_store_id, 'MEMO', v_inv.id, v_inv.invoice_number, 'SALE_REVERSAL',
        CURRENT_DATE, v_memo_sales_acc, v_inv.party_id, COALESCE(v_inv.taxable_value_paise, v_inv.total_paise), 0,
        'REVERSAL: Voided Estimate Memo #' || v_inv.invoice_number, p_user_id
    );

    -- Reversal CREDIT: Customer Ledger
    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
    ) VALUES (
        p_store_id, 'MEMO', v_inv.id, v_inv.invoice_number, 'SALE_REVERSAL',
        CURRENT_DATE, v_debtors_acc, v_inv.party_id, 0, v_inv.total_paise,
        'REVERSAL: Voided Estimate Memo #' || v_inv.invoice_number, p_user_id
    );

    -- 7. Deduct from Customer Balance if memo was unpaid/partial
    IF v_inv.party_id IS NOT NULL AND v_inv.balance_amount_paise > 0 THEN
        UPDATE parties 
        SET current_balance_paise = GREATEST(0, current_balance_paise - v_inv.balance_amount_paise),
            updated_at = NOW()
        WHERE id = v_inv.party_id;
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'document_id', v_inv.id,
        'document_number', v_inv.invoice_number,
        'status', 'VOIDED',
        'restored_amount_paise', v_inv.total_paise
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 6. CREATE_PURCHASE_BILL_ATOMIC (Vendor Inward Bill & Costing Update)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION create_purchase_bill_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_store_id UUID;
    v_vendor_id UUID;
    v_bill_number VARCHAR(100);
    v_bill_date DATE;
    v_due_date DATE;
    v_items JSONB;
    v_item JSONB;
    v_payment_mode VARCHAR(30);
    v_paid_paise BIGINT := 0;
    v_notes TEXT;
    v_user_id UUID;

    -- Running totals
    v_subtotal_paise BIGINT := 0;
    v_tax_paise BIGINT := 0;
    v_total_paise BIGINT := 0;
    v_balance_due BIGINT := 0;
    v_status VARCHAR(20);

    -- Line items variables
    v_prod_id UUID;
    v_variant_id UUID;
    v_size_id UUID;
    v_qty NUMERIC(15, 3);
    v_multiplier NUMERIC(15, 4);
    v_base_qty NUMERIC(15, 3);
    v_rate BIGINT;
    v_taxable BIGINT;
    v_gst_rate NUMERIC(5, 2);
    v_item_tax BIGINT;
    v_curr_stock NUMERIC(15, 3);

    -- Accounts & IDs
    v_bill_id UUID;
    v_acc_purchases UUID;
    v_acc_creditors UUID;
    v_acc_cgst_in UUID;
    v_acc_sgst_in UUID;
    v_acc_cash UUID;
    v_acc_bank UUID;
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    -- Check Store License & Module Enablement
    PERFORM check_store_license_and_module(v_store_id, 'purchases_suppliers');

    v_vendor_id := (p_payload->>'vendor_id')::UUID;
    v_bill_number := p_payload->>'bill_number';
    v_bill_date := COALESCE((p_payload->>'bill_date')::DATE, CURRENT_DATE);
    v_due_date := COALESCE((p_payload->>'due_date')::DATE, v_bill_date + 30);
    v_payment_mode := COALESCE(p_payload->>'payment_mode', 'CREDIT');
    v_paid_paise := COALESCE((p_payload->>'paid_amount_paise')::BIGINT, 0);
    v_notes := p_payload->>'notes';
    IF p_payload->>'user_id' IS NOT NULL AND (p_payload->>'user_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_user_id := (p_payload->>'user_id')::UUID;
    END IF;

    -- Lock Vendor row FOR UPDATE
    PERFORM 1 FROM parties WHERE id = v_vendor_id FOR UPDATE;

    v_items := p_payload->'items';
    IF v_items IS NULL OR jsonb_array_length(v_items) = 0 THEN
        RAISE EXCEPTION 'Purchase bill must contain at least one item.';
    END IF;

    -- Calculate line items
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        v_qty := (v_item->>'quantity')::NUMERIC;
        v_rate := (v_item->>'unit_rate_paise')::BIGINT;
        v_gst_rate := COALESCE((v_item->>'gst_rate')::NUMERIC, 18.0);
        v_taxable := ROUND(v_qty * v_rate);
        v_item_tax := ROUND(v_taxable * (v_gst_rate / 100.0));

        v_subtotal_paise := v_subtotal_paise + v_taxable;
        v_tax_paise := v_tax_paise + v_item_tax;
    END LOOP;

    v_total_paise := v_subtotal_paise + v_tax_paise;
    v_balance_due := GREATEST(0, v_total_paise - v_paid_paise);
    v_status := CASE WHEN v_balance_due = 0 THEN 'PAID' WHEN v_paid_paise > 0 THEN 'PARTIALLY_PAID' ELSE 'UNPAID' END;

    -- Insert into vendor_bills
    INSERT INTO vendor_bills (
        store_id, vendor_id, bill_number, bill_date, due_date,
        subtotal_paise, tax_paise, total_paise, paid_amount_paise,
        balance_amount_paise, status, created_at
    ) VALUES (
        v_store_id, v_vendor_id, v_bill_number, v_bill_date, v_due_date,
        v_subtotal_paise, v_tax_paise, v_total_paise, v_paid_paise,
        v_balance_due, v_status, NOW()
    )
    ON CONFLICT (store_id, vendor_id, bill_number) 
    DO UPDATE SET 
        subtotal_paise = EXCLUDED.subtotal_paise,
        tax_paise = EXCLUDED.tax_paise,
        total_paise = EXCLUDED.total_paise,
        balance_amount_paise = EXCLUDED.balance_amount_paise
    RETURNING id INTO v_bill_id;

    -- Process Stock Inward & Moving Cost Layer
    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        IF (v_item->>'product_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
            v_prod_id := (v_item->>'product_id')::UUID;
        ELSE
            CONTINUE;
        END IF;

        v_qty := (v_item->>'quantity')::NUMERIC;
        v_rate := (v_item->>'unit_rate_paise')::BIGINT;
        v_multiplier := COALESCE((v_item->>'conversion_multiplier')::NUMERIC, 1.0);
        v_base_qty := v_qty * v_multiplier;

        -- Update Product Current Stock & Last Purchase Cost
        UPDATE products 
        SET current_stock_base_qty = current_stock_base_qty + v_base_qty,
            last_purchase_cost_paise = v_rate,
            updated_at = NOW()
        WHERE id = v_prod_id
        RETURNING current_stock_base_qty INTO v_curr_stock;

        -- Log Stock Inward Movement
        INSERT INTO stock_movements (
            store_id, product_id, movement_type, reference_type,
            reference_id, reference_number, quantity_base_units,
            unit_cost_paise, balance_after_base_units, notes, created_by
        ) VALUES (
            v_store_id, v_prod_id, 'INWARD_PURCHASE', 'PURCHASE_BILL',
            v_bill_id, v_bill_number, v_base_qty, v_rate, COALESCE(v_curr_stock, 0),
            'Inward purchase bill #' || v_bill_number, v_user_id
        );

        -- Keep stock_ledger in sync
        INSERT INTO stock_ledger (
            store_id, product_id, transaction_type, reference_type,
            reference_id, quantity_change_base_units, balance_after_base_units, created_at
        ) VALUES (
            v_store_id, v_prod_id, 'PURCHASE', 'BILL',
            v_bill_id, v_base_qty, COALESCE(v_curr_stock, 0), NOW()
        );
    END LOOP;

    -- Double-Entry Ledger Posting for Purchase Bill
    v_acc_purchases := get_ledger_account_id(v_store_id, 'ACC-PURCHASES');
    v_acc_creditors := get_ledger_account_id(v_store_id, 'ACC-CREDITORS');
    v_acc_cgst_in := get_ledger_account_id(v_store_id, 'ACC-CGST-IN');
    v_acc_sgst_in := get_ledger_account_id(v_store_id, 'ACC-SGST-IN');
    v_acc_cash := get_ledger_account_id(v_store_id, 'ACC-CASH');
    v_acc_bank := get_ledger_account_id(v_store_id, 'ACC-BANK');

    -- DEBIT: Purchase Account (Taxable Value)
    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
    ) VALUES (
        v_store_id, 'TAX', v_bill_id, v_bill_number, 'PURCHASE',
        v_bill_date, v_acc_purchases, v_vendor_id, v_subtotal_paise, 0,
        'Purchases from Vendor Bill #' || v_bill_number, v_user_id
    );

    -- DEBIT: Input Tax Credit (ITC)
    IF v_tax_paise > 0 THEN
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
        ) VALUES (
            v_store_id, 'TAX', v_bill_id, v_bill_number, 'PURCHASE',
            v_bill_date, COALESCE(v_acc_cgst_in, v_acc_purchases), v_vendor_id, ROUND(v_tax_paise / 2.0), 0,
            'Input CGST ITC on Bill #' || v_bill_number, v_user_id
        );

        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
        ) VALUES (
            v_store_id, 'TAX', v_bill_id, v_bill_number, 'PURCHASE',
            v_bill_date, COALESCE(v_acc_sgst_in, v_acc_purchases), v_vendor_id, v_tax_paise - ROUND(v_tax_paise / 2.0), 0,
            'Input SGST ITC on Bill #' || v_bill_number, v_user_id
        );
    END IF;

    -- CREDIT: Supplier / Sundry Creditors (Full Bill Total)
    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
    ) VALUES (
        v_store_id, 'TAX', v_bill_id, v_bill_number, 'PURCHASE',
        v_bill_date, v_acc_creditors, v_vendor_id, 0, v_total_paise,
        'Credit for Vendor Bill #' || v_bill_number, v_user_id
    );

    -- If immediate payment was logged:
    IF v_paid_paise > 0 THEN
        -- DEBIT: Supplier
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
        ) VALUES (
            v_store_id, 'TAX', v_bill_id, v_bill_number, 'PAYMENT',
            v_bill_date, v_acc_creditors, v_vendor_id, v_paid_paise, 0,
            'Payment against Vendor Bill #' || v_bill_number, v_user_id
        );

        -- CREDIT: Cash/Bank
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
        ) VALUES (
            v_store_id, 'TAX', v_bill_id, v_bill_number, 'PAYMENT',
            v_bill_date,
            CASE WHEN v_payment_mode IN ('BANK', 'BANK_TRANSFER', 'UPI', 'CHEQUE') AND v_acc_bank IS NOT NULL THEN v_acc_bank ELSE v_acc_cash END,
            v_vendor_id, 0, v_paid_paise,
            'Payment against Vendor Bill #' || v_bill_number, v_user_id
        );
    END IF;

    -- Update Vendor Accounts Payable balance
    UPDATE parties 
    SET current_balance_paise = current_balance_paise + v_balance_due,
        updated_at = NOW()
    WHERE id = v_vendor_id;

    RETURN jsonb_build_object(
        'success', TRUE,
        'bill_id', v_bill_id,
        'bill_number', v_bill_number,
        'total_paise', v_total_paise,
        'paid_amount_paise', v_paid_paise,
        'balance_amount_paise', v_balance_due,
        'status', v_status
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 7. CREATE_CREDIT_NOTE_ATOMIC (Sales Return / Credit Note Alt+F6)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION create_credit_note_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_store_id UUID;
    v_invoice_id UUID;
    v_party_id UUID;
    v_reason TEXT;
    v_items JSONB;
    v_item JSONB;
    v_amount_paise BIGINT;
    v_user_id UUID;

    v_inv RECORD;
    v_cn_number VARCHAR(100);
    v_cn_id UUID;
    v_curr_stock NUMERIC(15, 3);
    v_tax_rate NUMERIC(5, 2) := 18.0;
    v_taxable_paise BIGINT;
    v_cgst_paise BIGINT;
    v_sgst_paise BIGINT;

    -- Account IDs
    v_acc_debtors UUID;
    v_acc_sales_tax UUID;
    v_acc_cgst_out UUID;
    v_acc_sgst_out UUID;
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    -- Check Store License & Module Enablement
    PERFORM check_store_license_and_module(v_store_id, 'tax_invoices');

    v_party_id := (p_payload->>'party_id')::UUID;
    v_invoice_id := (p_payload->>'invoice_id')::UUID;
    v_reason := COALESCE(p_payload->>'reason', 'Goods Return / Sales Adjustment');
    v_amount_paise := (p_payload->>'amount_paise')::BIGINT;
    IF p_payload->>'user_id' IS NOT NULL AND (p_payload->>'user_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_user_id := (p_payload->>'user_id')::UUID;
    END IF;

    IF v_amount_paise IS NULL OR v_amount_paise <= 0 THEN
        RAISE EXCEPTION 'Credit note amount must be strictly positive.';
    END IF;

    -- 1. Validate Original Invoice
    SELECT * INTO v_inv 
    FROM invoices 
    WHERE id = v_invoice_id AND store_id = v_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Original invoice % not found.', v_invoice_id;
    END IF;

    IF v_inv.invoice_type != 'PAKKA_GST' THEN
        RAISE EXCEPTION 'Credit notes can only be issued against statutory Tax Invoices.';
    END IF;

    -- 2. Sequential Credit Note Number
    v_cn_number := get_next_voucher_number(v_store_id, 'CREDIT_NOTE', CURRENT_DATE);

    -- 3. Insert Credit Note Record
    INSERT INTO credit_notes (
        store_id, party_id, invoice_id, credit_note_number,
        issue_date, reason, amount_paise, remaining_balance_paise,
        status, created_at
    ) VALUES (
        v_store_id, v_party_id, v_invoice_id, v_cn_number,
        CURRENT_DATE, v_reason, v_amount_paise, v_amount_paise,
        'ISSUED', NOW()
    )
    RETURNING id INTO v_cn_id;

    -- 4. Process Returned Items and Restore Stock
    v_items := p_payload->'items';
    IF v_items IS NOT NULL AND jsonb_array_length(v_items) > 0 THEN
        FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
        LOOP
            IF (v_item->>'product_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                UPDATE products 
                SET current_stock_base_qty = current_stock_base_qty + (v_item->>'quantity')::NUMERIC,
                    updated_at = NOW()
                WHERE id = (v_item->>'product_id')::UUID
                RETURNING current_stock_base_qty INTO v_curr_stock;

                -- Log Return Movement
                INSERT INTO stock_movements (
                    store_id, product_id, movement_type, reference_type,
                    reference_id, reference_number, quantity_base_units,
                    balance_after_base_units, notes, created_by
                ) VALUES (
                    v_store_id, (v_item->>'product_id')::UUID, 'SALES_RETURN',
                    'CREDIT_NOTE', v_cn_id, v_cn_number, (v_item->>'quantity')::NUMERIC,
                    COALESCE(v_curr_stock, 0),
                    'Stock returned under Credit Note #' || v_cn_number || ' (ref ' || v_inv.invoice_number || ')',
                    v_user_id
                );
            END IF;
        END LOOP;
    END IF;

    -- 5. Proportional Tax Reversal
    v_taxable_paise := ROUND(v_amount_paise / 1.18);
    v_cgst_paise := ROUND((v_amount_paise - v_taxable_paise) / 2.0);
    v_sgst_paise := (v_amount_paise - v_taxable_paise) - v_cgst_paise;

    v_acc_debtors := get_ledger_account_id(v_store_id, 'ACC-DEBTORS');
    v_acc_sales_tax := get_ledger_account_id(v_store_id, 'ACC-SALES-TAX');
    v_acc_cgst_out := get_ledger_account_id(v_store_id, 'ACC-CGST-OUT');
    v_acc_sgst_out := get_ledger_account_id(v_store_id, 'ACC-SGST-OUT');

    -- CREDIT: Customer Ledger (Reduces customer debt)
    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
    ) VALUES (
        v_store_id, 'TAX', v_cn_id, v_cn_number, 'CREDIT_NOTE',
        CURRENT_DATE, v_acc_debtors, v_party_id, 0, v_amount_paise,
        'Credit Note #' || v_cn_number || ' against Tax Invoice #' || v_inv.invoice_number,
        v_user_id
    );

    -- DEBIT: Tax Sales Revenue (Sales Return Reversal)
    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
    ) VALUES (
        v_store_id, 'TAX', v_cn_id, v_cn_number, 'CREDIT_NOTE',
        CURRENT_DATE, v_acc_sales_tax, v_party_id, v_taxable_paise, 0,
        'Sales Return reversal under Credit Note #' || v_cn_number,
        v_user_id
    );

    -- DEBIT: Reverse Output CGST
    IF v_cgst_paise > 0 THEN
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
        ) VALUES (
            v_store_id, 'TAX', v_cn_id, v_cn_number, 'CREDIT_NOTE',
            CURRENT_DATE, v_acc_cgst_out, v_party_id, v_cgst_paise, 0,
            'Output CGST reversal under Credit Note #' || v_cn_number,
            v_user_id
        );
    END IF;

    -- DEBIT: Reverse Output SGST
    IF v_sgst_paise > 0 THEN
        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
        ) VALUES (
            v_store_id, 'TAX', v_cn_id, v_cn_number, 'CREDIT_NOTE',
            CURRENT_DATE, v_acc_sgst_out, v_party_id, v_sgst_paise, 0,
            'Output SGST reversal under Credit Note #' || v_cn_number,
            v_user_id
        );
    END IF;

    -- 6. Reduce Customer Closing Balance
    UPDATE parties
    SET current_balance_paise = GREATEST(0, current_balance_paise - v_amount_paise),
        updated_at = NOW()
    WHERE id = v_party_id;

    RETURN jsonb_build_object(
        'success', TRUE,
        'credit_note_id', v_cn_id,
        'credit_note_number', v_cn_number,
        'amount_paise', v_amount_paise,
        'status', 'ISSUED'
    );
END;
$$;
