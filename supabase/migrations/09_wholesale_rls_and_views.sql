-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Wholesale RLS Policies & Analytical Views
-- 09_wholesale_rls_and_views.sql
-- Enforces tenant isolation on all wholesale tables & provides segregated ledgers,
-- aging analysis, salesman performance, and low-stock reorder triggers
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. ROW LEVEL SECURITY (RLS) FOR NEW TABLES
-- ------------------------------------------------------------------------------
ALTER TABLE price_lists ENABLE ROW LEVEL SECURITY;
ALTER TABLE price_list_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE party_price_list_assignments ENABLE ROW LEVEL SECURITY;
ALTER TABLE volume_pricing_slabs ENABLE ROW LEVEL SECURITY;
ALTER TABLE salesmen ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_order_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE packing_slips ENABLE ROW LEVEL SECURITY;
ALTER TABLE packing_slip_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE debit_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE debit_note_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE payment_receipts ENABLE ROW LEVEL SECURITY;
ALTER TABLE bill_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE pdc_register ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE godown_transfers ENABLE ROW LEVEL SECURITY;
ALTER TABLE godown_transfer_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE voided_documents_archive ENABLE ROW LEVEL SECURITY;

-- Helper macro for clean policy creation
CREATE POLICY "Users can access price_lists for accessible stores" ON price_lists
    FOR ALL USING (is_store_accessible(store_id));

CREATE POLICY "Users can access price_list_items" ON price_list_items
    FOR ALL USING (
        EXISTS (SELECT 1 FROM price_lists pl WHERE pl.id = price_list_items.price_list_id AND is_store_accessible(pl.store_id))
    );

CREATE POLICY "Users can access party_price_list_assignments" ON party_price_list_assignments
    FOR ALL USING (is_store_accessible(store_id));

CREATE POLICY "Users can access volume_pricing_slabs" ON volume_pricing_slabs
    FOR ALL USING (is_store_accessible(store_id));

CREATE POLICY "Users can access salesmen" ON salesmen
    FOR ALL USING (is_store_accessible(store_id));

CREATE POLICY "Users can access sales_orders" ON sales_orders
    FOR ALL USING (is_store_accessible(store_id));

CREATE POLICY "Users can access sales_order_items" ON sales_order_items
    FOR ALL USING (
        EXISTS (SELECT 1 FROM sales_orders so WHERE so.id = sales_order_items.sales_order_id AND is_store_accessible(so.store_id))
    );

CREATE POLICY "Users can access packing_slips" ON packing_slips
    FOR ALL USING (is_store_accessible(store_id));

CREATE POLICY "Users can access packing_slip_items" ON packing_slip_items
    FOR ALL USING (
        EXISTS (SELECT 1 FROM packing_slips ps WHERE ps.id = packing_slip_items.packing_slip_id AND is_store_accessible(ps.store_id))
    );

CREATE POLICY "Users can access debit_notes" ON debit_notes
    FOR ALL USING (is_store_accessible(store_id));

CREATE POLICY "Users can access debit_note_items" ON debit_note_items
    FOR ALL USING (
        EXISTS (SELECT 1 FROM debit_notes dn WHERE dn.id = debit_note_items.debit_note_id AND is_store_accessible(dn.store_id))
    );

CREATE POLICY "Users can access payment_receipts" ON payment_receipts
    FOR ALL USING (is_store_accessible(store_id));

CREATE POLICY "Users can access bill_settlements" ON bill_settlements
    FOR ALL USING (is_store_accessible(store_id));

CREATE POLICY "Users can access pdc_register" ON pdc_register
    FOR ALL USING (is_store_accessible(store_id));

CREATE POLICY "Users can access approval_requests" ON approval_requests
    FOR ALL USING (is_store_accessible(store_id));

CREATE POLICY "Users can access godown_transfers" ON godown_transfers
    FOR ALL USING (is_store_accessible(store_id));

CREATE POLICY "Users can access godown_transfer_items" ON godown_transfer_items
    FOR ALL USING (
        EXISTS (SELECT 1 FROM godown_transfers gt WHERE gt.id = godown_transfer_items.transfer_id AND is_store_accessible(gt.store_id))
    );

CREATE POLICY "Users can access voided_documents_archive" ON voided_documents_archive
    FOR ALL USING (is_store_accessible(store_id));

-- ------------------------------------------------------------------------------
-- 2. VIEW: BILL-BY-BILL AGING REPORT (0-30, 31-60, 61-90, 90+ Days)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE VIEW view_customer_aging AS
SELECT 
    inv.store_id,
    p.id AS party_id,
    p.code AS party_code,
    p.name AS party_name,
    p.phone AS party_phone,
    p.credit_limit_paise,
    p.credit_days,
    p.credit_hold,
    p.is_blacklisted,
    COUNT(inv.id) AS open_invoices_count,
    SUM(inv.balance_amount_paise) AS total_outstanding_paise,
    
    -- Aging Buckets
    SUM(CASE WHEN (CURRENT_DATE - inv.invoice_date) <= 30 THEN inv.balance_amount_paise ELSE 0 END) AS bucket_0_30_paise,
    SUM(CASE WHEN (CURRENT_DATE - inv.invoice_date) BETWEEN 31 AND 60 THEN inv.balance_amount_paise ELSE 0 END) AS bucket_31_60_paise,
    SUM(CASE WHEN (CURRENT_DATE - inv.invoice_date) BETWEEN 61 AND 90 THEN inv.balance_amount_paise ELSE 0 END) AS bucket_61_90_paise,
    SUM(CASE WHEN (CURRENT_DATE - inv.invoice_date) > 90 THEN inv.balance_amount_paise ELSE 0 END) AS bucket_90_plus_paise,
    MAX(CURRENT_DATE - inv.invoice_date) AS oldest_overdue_days
FROM invoices inv
JOIN parties p ON p.id = inv.party_id
WHERE inv.balance_amount_paise > 0 
  AND inv.status = 'ACTIVE'
GROUP BY 
    inv.store_id, p.id, p.code, p.name, p.phone, 
    p.credit_limit_paise, p.credit_days, p.credit_hold, p.is_blacklisted;

-- ------------------------------------------------------------------------------
-- 3. VIEW: SEGREGATED CUSTOMER LEDGERS (Tax vs. Memo vs. Consolidated)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE VIEW view_segregated_ledger AS
SELECT 
    inv.store_id,
    inv.party_id,
    inv.invoice_date AS transaction_date,
    'INVOICE' AS entry_type,
    inv.invoice_number AS document_number,
    inv.invoice_type AS document_type,
    CASE 
        WHEN inv.invoice_type = 'PAKKA_GST' THEN 'TAX_ONLY'
        ELSE 'MEMO_ONLY'
    END AS ledger_scope,
    'Sales Invoice #' || inv.invoice_number AS description,
    inv.total_paise AS debit_paise,
    0::BIGINT AS credit_paise,
    inv.status,
    inv.created_at
FROM invoices inv
WHERE inv.status != 'VOIDED'

UNION ALL

SELECT 
    pr.store_id,
    pr.party_id,
    pr.receipt_date AS transaction_date,
    'RECEIPT' AS entry_type,
    pr.receipt_number AS document_number,
    pr.payment_mode AS document_type,
    'CONSOLIDATED' AS ledger_scope, -- Receipts apply to consolidated customer standing
    COALESCE(pr.narration, 'Payment Receipt #' || pr.receipt_number) AS description,
    0::BIGINT AS debit_paise,
    pr.amount_paise AS credit_paise,
    pr.status,
    pr.created_at
FROM payment_receipts pr
WHERE pr.status = 'CONFIRMED'

UNION ALL

SELECT 
    cn.store_id,
    cn.party_id,
    cn.issue_date AS transaction_date,
    'CREDIT_NOTE' AS entry_type,
    cn.credit_note_number AS document_number,
    'SALES_RETURN' AS document_type,
    'TAX_ONLY' AS ledger_scope,
    'Credit Note: ' || cn.reason AS description,
    0::BIGINT AS debit_paise,
    cn.amount_paise AS credit_paise,
    cn.status,
    cn.created_at
FROM credit_notes cn
WHERE cn.status != 'VOIDED'

UNION ALL

SELECT 
    dn.store_id,
    dn.party_id,
    dn.issue_date AS transaction_date,
    'DEBIT_NOTE' AS entry_type,
    dn.debit_note_number AS document_number,
    'RATE_DIFFERENCE' AS document_type,
    'TAX_ONLY' AS ledger_scope,
    'Debit Note: ' || dn.reason AS description,
    dn.amount_paise AS debit_paise,
    0::BIGINT AS credit_paise,
    dn.status,
    dn.created_at
FROM debit_notes dn
WHERE dn.status != 'VOIDED';

-- ------------------------------------------------------------------------------
-- 4. VIEW: SALESMAN PERFORMANCE & COMMISSIONS
-- ------------------------------------------------------------------------------
CREATE OR REPLACE VIEW view_salesman_performance AS
SELECT 
    sm.store_id,
    sm.id AS salesman_id,
    sm.code AS salesman_code,
    sm.name AS salesman_name,
    sm.territory,
    sm.commission_type,
    sm.commission_rate_percent,
    sm.monthly_target_paise,
    
    -- Realized Sales
    COALESCE(SUM(inv.total_paise), 0)::BIGINT AS total_invoiced_sales_paise,
    
    -- Realized Collections
    COALESCE(SUM(pr.amount_paise), 0)::BIGINT AS total_realized_collections_paise,
    
    -- Computed Commission
    CASE 
        WHEN sm.commission_type = 'ON_SALES' THEN 
            ROUND(COALESCE(SUM(inv.total_paise), 0) * (sm.commission_rate_percent / 100.0))::BIGINT
        ELSE 
            ROUND(COALESCE(SUM(pr.amount_paise), 0) * (sm.commission_rate_percent / 100.0))::BIGINT
    END AS commission_accrued_paise
FROM salesmen sm
LEFT JOIN invoices inv ON inv.salesman_id = sm.id AND inv.status = 'ACTIVE'
LEFT JOIN payment_receipts pr ON pr.salesman_id = sm.id AND pr.status = 'CONFIRMED'
WHERE sm.is_active = TRUE
GROUP BY 
    sm.store_id, sm.id, sm.code, sm.name, sm.territory, 
    sm.commission_type, sm.commission_rate_percent, sm.monthly_target_paise;

-- ------------------------------------------------------------------------------
-- 5. VIEW: MULTI-GODOWN LOW-STOCK REORDER ALERTS
-- ------------------------------------------------------------------------------
CREATE OR REPLACE VIEW view_low_stock_reorder_alerts AS
SELECT 
    p.store_id,
    p.id AS product_id,
    p.sku,
    p.name AS product_name,
    p.hsn_code,
    uom.code AS base_uom_code,
    p.current_stock_base_qty,
    p.reorder_level_qty,
    (p.reorder_level_qty - p.current_stock_base_qty) AS deficit_qty,
    w.name AS default_warehouse_name,
    CASE 
        WHEN p.current_stock_base_qty <= 0 THEN 'OUT_OF_STOCK'
        WHEN p.current_stock_base_qty <= (p.reorder_level_qty * 0.5) THEN 'CRITICAL'
        ELSE 'LOW_STOCK'
    END AS urgency_level
FROM products p
JOIN units_of_measure uom ON uom.id = p.base_uom_id
LEFT JOIN warehouses w ON w.id = p.default_godown_id
WHERE p.current_stock_base_qty <= p.reorder_level_qty
  AND p.is_active = TRUE;
