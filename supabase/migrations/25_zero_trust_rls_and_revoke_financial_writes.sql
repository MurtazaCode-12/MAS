-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Migration 25
-- 25_zero_trust_rls_and_revoke_financial_writes.sql
-- Enforces Zero-Trust Row Level Security & Revokes Direct Financial Table Writes
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. ENABLE ROW LEVEL SECURITY ON ALL MASTER & FINANCIAL TABLES
-- ------------------------------------------------------------------------------
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE ledger_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE bill_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE credit_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE debit_notes ENABLE ROW LEVEL SECURITY;
ALTER TABLE bill_settlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_ledger ENABLE ROW LEVEL SECURITY;
ALTER TABLE parties ENABLE ROW LEVEL SECURITY;
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE staff_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE voucher_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;

-- ------------------------------------------------------------------------------
-- 2. TENANT-SCOPED SELECT POLICIES (ISOLATED TO STORE_ID / ORG_ID)
-- ------------------------------------------------------------------------------

-- Invoices: Scoped to accessible store_id
DROP POLICY IF EXISTS tenant_invoices_select_policy ON invoices;
CREATE POLICY tenant_invoices_select_policy ON invoices
    FOR SELECT
    USING (is_store_accessible(store_id));

-- Invoice Items: Scoped through parent invoice store_id
DROP POLICY IF EXISTS tenant_invoice_items_select_policy ON invoice_items;
CREATE POLICY tenant_invoice_items_select_policy ON invoice_items
    FOR SELECT
    USING (
        EXISTS (
            SELECT 1 FROM invoices 
            WHERE invoices.id = invoice_items.invoice_id 
              AND is_store_accessible(invoices.store_id)
        )
    );

-- Ledger Entries: Scoped to store_id
DROP POLICY IF EXISTS tenant_ledger_entries_select_policy ON ledger_entries;
CREATE POLICY tenant_ledger_entries_select_policy ON ledger_entries
    FOR SELECT
    USING (is_store_accessible(store_id));

-- Stock Movements: Scoped to store_id
DROP POLICY IF EXISTS tenant_stock_movements_select_policy ON stock_movements;
CREATE POLICY tenant_stock_movements_select_policy ON stock_movements
    FOR SELECT
    USING (is_store_accessible(store_id));

-- Bill Payments: Scoped to store_id
DROP POLICY IF EXISTS tenant_bill_payments_select_policy ON bill_payments;
CREATE POLICY tenant_bill_payments_select_policy ON bill_payments
    FOR SELECT
    USING (is_store_accessible(store_id));

-- Bill Settlements: Scoped to store_id
DROP POLICY IF EXISTS tenant_bill_settlements_select_policy ON bill_settlements;
CREATE POLICY tenant_bill_settlements_select_policy ON bill_settlements
    FOR SELECT
    USING (is_store_accessible(store_id));

-- Stock Ledger: Scoped to store_id
DROP POLICY IF EXISTS tenant_stock_ledger_select_policy ON stock_ledger;
CREATE POLICY tenant_stock_ledger_select_policy ON stock_ledger
    FOR SELECT
    USING (is_store_accessible(store_id));

-- Parties (Customers & Suppliers): Scoped to store_id
DROP POLICY IF EXISTS tenant_parties_select_policy ON parties;
CREATE POLICY tenant_parties_select_policy ON parties
    FOR SELECT
    USING (is_store_accessible(store_id));

DROP POLICY IF EXISTS tenant_parties_insert_policy ON parties;
CREATE POLICY tenant_parties_insert_policy ON parties
    FOR INSERT
    WITH CHECK (is_store_accessible(store_id));

DROP POLICY IF EXISTS tenant_parties_update_policy ON parties;
CREATE POLICY tenant_parties_update_policy ON parties
    FOR UPDATE
    USING (is_store_accessible(store_id))
    WITH CHECK (is_store_accessible(store_id));

-- Products: Scoped to store_id
DROP POLICY IF EXISTS tenant_products_select_policy ON products;
CREATE POLICY tenant_products_select_policy ON products
    FOR SELECT
    USING (is_store_accessible(store_id));

DROP POLICY IF EXISTS tenant_products_insert_policy ON products;
CREATE POLICY tenant_products_insert_policy ON products
    FOR INSERT
    WITH CHECK (is_store_accessible(store_id));

DROP POLICY IF EXISTS tenant_products_update_policy ON products;
CREATE POLICY tenant_products_update_policy ON products
    FOR UPDATE
    USING (is_store_accessible(store_id))
    WITH CHECK (is_store_accessible(store_id));

-- Stores: Scoped to store_id (or Super-Admin)
DROP POLICY IF EXISTS tenant_stores_select_policy ON stores;
CREATE POLICY tenant_stores_select_policy ON stores
    FOR SELECT
    USING (is_store_accessible(id));

-- Staff Members: Scoped to store_id
DROP POLICY IF EXISTS tenant_staff_members_select_policy ON staff_members;
CREATE POLICY tenant_staff_members_select_policy ON staff_members
    FOR SELECT
    USING (is_store_accessible(store_id));

-- Voucher Sequences: Scoped to store_id
DROP POLICY IF EXISTS tenant_voucher_sequences_select_policy ON voucher_sequences;
CREATE POLICY tenant_voucher_sequences_select_policy ON voucher_sequences
    FOR SELECT
    USING (is_store_accessible(store_id));

-- Audit Logs: Scoped to store_id
DROP POLICY IF EXISTS tenant_audit_logs_select_policy ON audit_logs;
CREATE POLICY tenant_audit_logs_select_policy ON audit_logs
    FOR SELECT
    USING (is_store_accessible(store_id));

-- ------------------------------------------------------------------------------
-- 3. REVOKE DIRECT WRITES ON FINANCIAL & LEDGER TABLES (ZERO-TRUST ERP STANDARD)
-- All financial mutations MUST occur via SECURITY DEFINER Atomic Procedures
-- ------------------------------------------------------------------------------
REVOKE INSERT, UPDATE, DELETE ON 
    invoices, 
    invoice_items, 
    ledger_entries, 
    stock_movements, 
    bill_payments, 
    credit_notes, 
    debit_notes,
    bill_settlements,
    stock_ledger
FROM authenticated, anon, PUBLIC;

-- Explicitly GRANT SELECT on all financial tables so frontend readers work cleanly
GRANT SELECT ON 
    invoices, 
    invoice_items, 
    ledger_entries, 
    stock_movements, 
    bill_payments, 
    credit_notes, 
    debit_notes,
    bill_settlements,
    stock_ledger
TO authenticated, anon;

-- Grant Master Data Permissions
GRANT SELECT, INSERT, UPDATE ON parties, products, voucher_sequences TO authenticated, anon;
GRANT SELECT ON stores, staff_members, audit_logs TO authenticated, anon;

-- ------------------------------------------------------------------------------
-- 4. GRANT PERMISSIONS ON SECURITY DEFINER RPC ATOMIC PROCEDURES
-- ------------------------------------------------------------------------------
GRANT EXECUTE ON FUNCTION create_invoice_atomic(JSONB) TO authenticated, anon, PUBLIC;
GRANT EXECUTE ON FUNCTION log_bill_payment_atomic(UUID, BIGINT, VARCHAR, DATE, VARCHAR, TEXT, UUID) TO authenticated, anon, PUBLIC;
GRANT EXECUTE ON FUNCTION update_invoice_recovery_atomic(UUID, BOOLEAN, DATE, TEXT) TO authenticated, anon, PUBLIC;
GRANT EXECUTE ON FUNCTION record_invoice_print_atomic(UUID) TO authenticated, anon, PUBLIC;
GRANT EXECUTE ON FUNCTION void_estimate_memo_atomic(UUID, UUID, UUID, TEXT) TO authenticated, anon, PUBLIC;

-- ------------------------------------------------------------------------------
-- 5. NOTIFY POSTGREST TO REFRESH SCHEMA CACHE
-- ------------------------------------------------------------------------------
NOTIFY pgrst, 'reload schema';
