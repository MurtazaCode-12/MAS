-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Row Level Security (RLS) Policies
-- 05_rls_policies.sql
-- Enforcing strict multi-tenant store isolation
-- ==============================================================================

-- Helper function to check if the authenticated user has access to a store
CREATE OR REPLACE FUNCTION is_store_accessible(check_store_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
AS $$
    SELECT EXISTS (
        SELECT 1 
        FROM user_stores 
        WHERE user_id = auth.uid() 
          AND store_id = check_store_id 
          AND is_active = TRUE
    );
$$;

-- Enable RLS on all tenant tables
ALTER TABLE stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_stores ENABLE ROW LEVEL SECURITY;
ALTER TABLE areas ENABLE ROW LEVEL SECURITY;
ALTER TABLE parties ENABLE ROW LEVEL SECURITY;
ALTER TABLE units_of_measure ENABLE ROW LEVEL SECURITY;
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE product_uom_tiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE account_groups ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE invoice_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_ledger ENABLE ROW LEVEL SECURITY;

-- 1. STORES
CREATE POLICY "Users can view accessible stores" 
ON stores FOR SELECT 
USING (is_store_accessible(id));

CREATE POLICY "Owners can update stores" 
ON stores FOR UPDATE 
USING (
    EXISTS (
        SELECT 1 FROM user_stores 
        WHERE user_id = auth.uid() 
          AND store_id = stores.id 
          AND role = 'OWNER' 
          AND is_active = TRUE
    )
);

-- 2. USER_STORES
CREATE POLICY "Users can view their own store memberships"
ON user_stores FOR SELECT
USING (user_id = auth.uid() OR is_store_accessible(store_id));

-- 3. AREAS
CREATE POLICY "Tenant isolation for areas"
ON areas FOR ALL
USING (is_store_accessible(store_id))
WITH CHECK (is_store_accessible(store_id));

-- 4. PARTIES
CREATE POLICY "Tenant isolation for parties"
ON parties FOR ALL
USING (is_store_accessible(store_id))
WITH CHECK (is_store_accessible(store_id));

-- 5. UNITS OF MEASURE
CREATE POLICY "Tenant isolation for units_of_measure"
ON units_of_measure FOR ALL
USING (is_store_accessible(store_id))
WITH CHECK (is_store_accessible(store_id));

-- 6. PRODUCTS
CREATE POLICY "Tenant isolation for products"
ON products FOR ALL
USING (is_store_accessible(store_id))
WITH CHECK (is_store_accessible(store_id));

-- 7. PRODUCT UOM TIERS
CREATE POLICY "Tenant isolation for product_uom_tiers"
ON product_uom_tiers FOR ALL
USING (
    EXISTS (
        SELECT 1 FROM products p 
        WHERE p.id = product_uom_tiers.product_id 
          AND is_store_accessible(p.store_id)
    )
)
WITH CHECK (
    EXISTS (
        SELECT 1 FROM products p 
        WHERE p.id = product_uom_tiers.product_id 
          AND is_store_accessible(p.store_id)
    )
);

-- 8. ACCOUNT GROUPS & ACCOUNTS
CREATE POLICY "Tenant isolation for account_groups"
ON account_groups FOR ALL
USING (is_store_accessible(store_id))
WITH CHECK (is_store_accessible(store_id));

CREATE POLICY "Tenant isolation for accounts"
ON accounts FOR ALL
USING (is_store_accessible(store_id))
WITH CHECK (is_store_accessible(store_id));

-- 9. INVOICES & INVOICE ITEMS
CREATE POLICY "Tenant isolation for invoices"
ON invoices FOR ALL
USING (is_store_accessible(store_id))
WITH CHECK (is_store_accessible(store_id));

CREATE POLICY "Tenant isolation for invoice_items"
ON invoice_items FOR ALL
USING (
    EXISTS (
        SELECT 1 FROM invoices inv 
        WHERE inv.id = invoice_items.invoice_id 
          AND is_store_accessible(inv.store_id)
    )
)
WITH CHECK (
    EXISTS (
        SELECT 1 FROM invoices inv 
        WHERE inv.id = invoice_items.invoice_id 
          AND is_store_accessible(inv.store_id)
    )
);

-- 10. JOURNAL ENTRIES & LINES
CREATE POLICY "Tenant isolation for journal_entries"
ON journal_entries FOR ALL
USING (is_store_accessible(store_id))
WITH CHECK (is_store_accessible(store_id));

CREATE POLICY "Tenant isolation for journal_lines"
ON journal_lines FOR ALL
USING (
    EXISTS (
        SELECT 1 FROM journal_entries je 
        WHERE je.id = journal_lines.journal_entry_id 
          AND is_store_accessible(je.store_id)
    )
)
WITH CHECK (
    EXISTS (
        SELECT 1 FROM journal_entries je 
        WHERE je.id = journal_lines.journal_entry_id 
          AND is_store_accessible(je.store_id)
    )
);

-- 11. STOCK LEDGER
CREATE POLICY "Tenant isolation for stock_ledger"
ON stock_ledger FOR ALL
USING (is_store_accessible(store_id))
WITH CHECK (is_store_accessible(store_id));
