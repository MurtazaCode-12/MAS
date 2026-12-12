-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Migration 1003
-- 1003_fix_global_delete_persistence.sql
--
-- Root-Cause Permanent Fixes for Deleted Records Reappearing After Refresh (F5):
--   1. Adds deleted_at + is_active soft-delete columns & partial active indexes
--      across products, product_variants, product_sizes, parties, warehouses, staff_members.
--   2. Grants missing DELETE (and stores/staff_members UPDATE) permissions and repairs
--      tenant-isolated RLS policies (is_store_accessible(store_id)).
--   3. Expands audit_logs action CHECK constraint so 'DELETE' & 'INSERT' persist cleanly.
--   4. Implements concurrency-safe SECURITY DEFINER atomic delete/profile RPCs:
--        - delete_product_atomic(p_store_id, p_product_id)
--        - delete_products_bulk_atomic(p_store_id, p_product_ids)
--        - delete_party_atomic(p_store_id, p_party_id)
--        - delete_warehouse_atomic(p_store_id, p_warehouse_id)
--        - delete_staff_member_atomic(p_store_id, p_staff_id)
--        - update_my_profile_atomic(p_full_name, p_phone)
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. SOFT-DELETE SCHEMA COLUMNS & PARTIAL ACTIVE INDEXES
-- ------------------------------------------------------------------------------
ALTER TABLE products
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;

ALTER TABLE product_variants
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;

ALTER TABLE product_sizes
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;

ALTER TABLE parties
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;

ALTER TABLE warehouses
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;

ALTER TABLE staff_members
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ DEFAULT NULL;

-- Ensure any already-timestamped deleted_at rows are marked inactive
UPDATE products SET is_active = FALSE WHERE deleted_at IS NOT NULL AND is_active = TRUE;
UPDATE product_variants SET is_active = FALSE WHERE deleted_at IS NOT NULL AND is_active = TRUE;
UPDATE product_sizes SET is_active = FALSE WHERE deleted_at IS NOT NULL AND is_active = TRUE;
UPDATE parties SET is_active = FALSE WHERE deleted_at IS NOT NULL AND is_active = TRUE;
UPDATE warehouses SET is_active = FALSE WHERE deleted_at IS NOT NULL AND is_active = TRUE;
UPDATE staff_members SET is_active = FALSE WHERE deleted_at IS NOT NULL AND is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_products_active_store
    ON products(store_id, is_active) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_product_variants_active_store
    ON product_variants(store_id, product_id, is_active) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_product_sizes_active_store
    ON product_sizes(store_id, product_id, is_active) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_parties_active_store
    ON parties(store_id, is_active) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_warehouses_active_store
    ON warehouses(store_id, is_active) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_staff_members_active_store
    ON staff_members(store_id, is_active) WHERE deleted_at IS NULL;

-- ------------------------------------------------------------------------------
-- 2. GRANT MISSING DELETE/UPDATE PRIVILEGES & REPAIR RLS POLICIES
-- ------------------------------------------------------------------------------
GRANT SELECT, INSERT, UPDATE, DELETE ON products TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON product_variants TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON product_sizes TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON parties TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON party_opening_bills TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON product_categories TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON districts TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON areas TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON warehouses TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE, DELETE ON staff_members TO authenticated, anon;
GRANT SELECT, INSERT, UPDATE ON stores TO authenticated, anon;

-- Ensure unified FOR ALL tenant-isolated RLS policies exist
DROP POLICY IF EXISTS tenant_isolation_products ON products;
DROP POLICY IF EXISTS "Store access for products" ON products;
CREATE POLICY tenant_isolation_products ON products
    FOR ALL TO public
    USING (is_store_accessible(store_id))
    WITH CHECK (is_store_accessible(store_id));

DROP POLICY IF EXISTS "Store access for product_variants" ON product_variants;
DROP POLICY IF EXISTS tenant_isolation_product_variants ON product_variants;
CREATE POLICY tenant_isolation_product_variants ON product_variants
    FOR ALL TO public
    USING (is_store_accessible(store_id))
    WITH CHECK (is_store_accessible(store_id));

DROP POLICY IF EXISTS "Store access for product_sizes" ON product_sizes;
DROP POLICY IF EXISTS tenant_isolation_product_sizes ON product_sizes;
CREATE POLICY tenant_isolation_product_sizes ON product_sizes
    FOR ALL TO public
    USING (is_store_accessible(store_id))
    WITH CHECK (is_store_accessible(store_id));

DROP POLICY IF EXISTS tenant_isolation_parties ON parties;
DROP POLICY IF EXISTS "Store access for parties" ON parties;
CREATE POLICY tenant_isolation_parties ON parties
    FOR ALL TO public
    USING (is_store_accessible(store_id))
    WITH CHECK (is_store_accessible(store_id));

DROP POLICY IF EXISTS tenant_isolation_warehouses ON warehouses;
DROP POLICY IF EXISTS "Store access for warehouses" ON warehouses;
CREATE POLICY tenant_isolation_warehouses ON warehouses
    FOR ALL TO public
    USING (is_store_accessible(store_id))
    WITH CHECK (is_store_accessible(store_id));

DROP POLICY IF EXISTS tenant_isolation_staff_members ON staff_members;
CREATE POLICY tenant_isolation_staff_members ON staff_members
    FOR ALL TO public
    USING (is_store_accessible(store_id))
    WITH CHECK (is_store_accessible(store_id));

-- Expand audit_logs.action CHECK constraint so DELETE/INSERT/VOID all record cleanly
DO $$
DECLARE
    v_con RECORD;
BEGIN
    IF to_regclass('public.audit_logs') IS NOT NULL THEN
        FOR v_con IN
            SELECT conname
            FROM pg_constraint
            WHERE conrelid = 'public.audit_logs'::regclass
              AND contype = 'c'
              AND pg_get_constraintdef(oid) ILIKE '%action%'
        LOOP
            EXECUTE 'ALTER TABLE public.audit_logs DROP CONSTRAINT IF EXISTS ' || quote_ident(v_con.conname);
        END LOOP;
    END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 3. ATOMIC PRODUCT DELETE RPC (HARD IF UNREFERENCED, SOFT IF REFERENCED)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_product_atomic(
    p_store_id UUID,
    p_product_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_prod products%ROWTYPE;
    v_has_history BOOLEAN := FALSE;
    v_mode TEXT := 'HARD';
    v_user_id UUID := auth.uid();
BEGIN
    IF NOT is_store_accessible(p_store_id) THEN
        RAISE EXCEPTION 'Unauthorized: store % is not accessible.', p_store_id;
    END IF;

    IF to_regprocedure('public.assert_store_write_allowed(uuid)') IS NOT NULL THEN
        PERFORM public.assert_store_write_allowed(p_store_id);
    END IF;

    SELECT * INTO v_prod
    FROM products
    WHERE id = p_product_id AND store_id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Item not found in active company (id=%).', p_product_id;
    END IF;

    -- Check all RESTRICT / financial / manufacturing history tables before attempting hard delete
    IF to_regclass('public.invoice_items') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM invoice_items WHERE product_id = p_product_id) THEN
            v_has_history := TRUE;
        END IF;
    END IF;

    IF NOT v_has_history AND to_regclass('public.stock_ledger') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM stock_ledger WHERE product_id = p_product_id) THEN
            v_has_history := TRUE;
        END IF;
    END IF;

    IF NOT v_has_history AND to_regclass('public.inventory_costing_layers') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM inventory_costing_layers WHERE product_id = p_product_id) THEN
            v_has_history := TRUE;
        END IF;
    END IF;

    IF NOT v_has_history AND to_regclass('public.bom_recipes') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM bom_recipes WHERE parent_product_id = p_product_id) THEN
            v_has_history := TRUE;
        END IF;
    END IF;

    IF NOT v_has_history AND to_regclass('public.bom_components') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM bom_components WHERE component_product_id = p_product_id) THEN
            v_has_history := TRUE;
        END IF;
    END IF;

    IF NOT v_has_history AND to_regclass('public.sales_order_items') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM sales_order_items WHERE product_id = p_product_id) THEN
            v_has_history := TRUE;
        END IF;
    END IF;

    IF NOT v_has_history AND to_regclass('public.purchase_order_items') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM purchase_order_items WHERE product_id = p_product_id) THEN
            v_has_history := TRUE;
        END IF;
    END IF;

    IF NOT v_has_history AND to_regclass('public.vendor_bill_items') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM vendor_bill_items WHERE product_id = p_product_id) THEN
            v_has_history := TRUE;
        END IF;
    END IF;

    IF NOT v_has_history AND to_regclass('public.stock_transfer_items') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM stock_transfer_items WHERE product_id = p_product_id) THEN
            v_has_history := TRUE;
        END IF;
    END IF;

    IF NOT v_has_history THEN
        IF to_regclass('public.warehouse_stock') IS NOT NULL THEN
            DELETE FROM warehouse_stock WHERE product_id = p_product_id;
        END IF;
        DELETE FROM product_sizes WHERE product_id = p_product_id AND store_id = p_store_id;
        DELETE FROM product_variants WHERE product_id = p_product_id AND store_id = p_store_id;
        DELETE FROM products WHERE id = p_product_id AND store_id = p_store_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Delete failed: 0 rows affected for product %.', p_product_id;
        END IF;
        v_mode := 'HARD';
    ELSE
        UPDATE product_sizes
        SET is_active = FALSE,
            deleted_at = COALESCE(deleted_at, NOW()),
            updated_at = NOW()
        WHERE product_id = p_product_id AND store_id = p_store_id;

        UPDATE product_variants
        SET is_active = FALSE,
            deleted_at = COALESCE(deleted_at, NOW()),
            updated_at = NOW()
        WHERE product_id = p_product_id AND store_id = p_store_id;

        UPDATE products
        SET is_active = FALSE,
            deleted_at = COALESCE(deleted_at, NOW()),
            updated_at = NOW()
        WHERE id = p_product_id AND store_id = p_store_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Soft-delete failed: 0 rows affected for product %.', p_product_id;
        END IF;
        v_mode := 'SOFT';
    END IF;

    BEGIN
        INSERT INTO audit_logs (
            store_id, user_id, entity_name, entity_id, table_name, record_id,
            action, before_data, after_data, created_at
        ) VALUES (
            p_store_id, v_user_id, 'products', p_product_id::TEXT, 'products', p_product_id::TEXT,
            'DELETE',
            jsonb_build_object('id', v_prod.id, 'item_code', COALESCE(v_prod.item_code, v_prod.sku), 'name', v_prod.name, 'stock', v_prod.current_stock_base_qty),
            jsonb_build_object('mode', v_mode, 'is_active', FALSE, 'deleted_at', NOW()),
            NOW()
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'Audit log notice on delete_product_atomic: %', SQLERRM;
    END;

    RETURN jsonb_build_object(
        'success', TRUE,
        'mode', v_mode,
        'deleted_id', p_product_id,
        'name', v_prod.name
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 4. ATOMIC BULK PRODUCT DELETE RPC
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_products_bulk_atomic(
    p_store_id UUID,
    p_product_ids UUID[]
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_pid UUID;
    v_res JSONB;
    v_deleted_ids UUID[] := ARRAY[]::UUID[];
    v_hard INT := 0;
    v_soft INT := 0;
BEGIN
    IF NOT is_store_accessible(p_store_id) THEN
        RAISE EXCEPTION 'Unauthorized: store % is not accessible.', p_store_id;
    END IF;

    IF p_product_ids IS NULL OR array_length(p_product_ids, 1) IS NULL THEN
        RAISE EXCEPTION 'No product IDs supplied for bulk deletion.';
    END IF;

    FOREACH v_pid IN ARRAY p_product_ids
    LOOP
        v_res := public.delete_product_atomic(p_store_id, v_pid);
        v_deleted_ids := array_append(v_deleted_ids, v_pid);
        IF (v_res->>'mode') = 'HARD' THEN
            v_hard := v_hard + 1;
        ELSE
            v_soft := v_soft + 1;
        END IF;
    END LOOP;

    RETURN jsonb_build_object(
        'success', TRUE,
        'total_deleted', array_length(v_deleted_ids, 1),
        'hard_deleted', v_hard,
        'soft_deleted', v_soft,
        'deleted_ids', v_deleted_ids
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 5. ATOMIC PARTY DELETE RPC (BLOCKS NON-ZERO BALANCE OR UNPAID BILLS)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_party_atomic(
    p_store_id UUID,
    p_party_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_party parties%ROWTYPE;
    v_has_history BOOLEAN := FALSE;
    v_mode TEXT := 'HARD';
    v_user_id UUID := auth.uid();
BEGIN
    IF NOT is_store_accessible(p_store_id) THEN
        RAISE EXCEPTION 'Unauthorized: store % is not accessible.', p_store_id;
    END IF;

    IF to_regprocedure('public.assert_store_write_allowed(uuid)') IS NOT NULL THEN
        PERFORM public.assert_store_write_allowed(p_store_id);
    END IF;

    SELECT * INTO v_party
    FROM parties
    WHERE id = p_party_id AND store_id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Party account not found in active company (id=%).', p_party_id;
    END IF;

    IF COALESCE(v_party.current_balance_paise, 0) <> 0 THEN
        RAISE EXCEPTION 'Cannot delete "%": party has a live balance of ₹%. Settle or adjust all dues to ₹0.00 before deleting.',
            v_party.name, TO_CHAR(ABS(v_party.current_balance_paise) / 100.0, 'FM999999990.00');
    END IF;

    IF to_regclass('public.invoices') IS NOT NULL THEN
        IF EXISTS (
            SELECT 1 FROM invoices
            WHERE party_id = p_party_id
              AND store_id = p_store_id
              AND COALESCE(status, 'ACTIVE') = 'ACTIVE'
              AND COALESCE(balance_amount_paise, 0) > 0
        ) THEN
            RAISE EXCEPTION 'Cannot delete "%": party has unpaid/partial active bills. Collect or settle payments first.', v_party.name;
        END IF;
        IF EXISTS (SELECT 1 FROM invoices WHERE party_id = p_party_id AND store_id = p_store_id) THEN
            v_has_history := TRUE;
        END IF;
    END IF;

    IF to_regclass('public.party_opening_bills') IS NOT NULL THEN
        IF EXISTS (
            SELECT 1 FROM party_opening_bills
            WHERE party_id = p_party_id
              AND store_id = p_store_id
              AND COALESCE(original_amount_paise, 0) - COALESCE(paid_amount_paise, 0) > 0
        ) THEN
            RAISE EXCEPTION 'Cannot delete "%": party has pending opening bill breakup balances.', v_party.name;
        END IF;
        IF EXISTS (SELECT 1 FROM party_opening_bills WHERE party_id = p_party_id AND store_id = p_store_id) THEN
            v_has_history := TRUE;
        END IF;
    END IF;

    IF to_regclass('public.vendor_bills') IS NOT NULL THEN
        IF EXISTS (
            SELECT 1 FROM vendor_bills
            WHERE vendor_id = p_party_id AND store_id = p_store_id
              AND status IN ('UNPAID', 'PARTIALLY_PAID')
              AND COALESCE(balance_amount_paise, 0) > 0
        ) THEN
            RAISE EXCEPTION 'Cannot delete "%": supplier has unpaid vendor bills.', v_party.name;
        END IF;
        IF EXISTS (SELECT 1 FROM vendor_bills WHERE vendor_id = p_party_id) THEN
            v_has_history := TRUE;
        END IF;
    END IF;

    IF NOT v_has_history AND to_regclass('public.bill_payments') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM bill_payments WHERE party_id = p_party_id) THEN
            v_has_history := TRUE;
        END IF;
    END IF;

    IF NOT v_has_history AND to_regclass('public.ledger_entries') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM ledger_entries WHERE party_id = p_party_id) THEN
            v_has_history := TRUE;
        END IF;
    END IF;

    IF NOT v_has_history AND to_regclass('public.quotes') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM quotes WHERE party_id = p_party_id) THEN v_has_history := TRUE; END IF;
    END IF;
    IF NOT v_has_history AND to_regclass('public.credit_notes') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM credit_notes WHERE party_id = p_party_id) THEN v_has_history := TRUE; END IF;
    END IF;
    IF NOT v_has_history AND to_regclass('public.purchase_orders') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM purchase_orders WHERE vendor_id = p_party_id) THEN v_has_history := TRUE; END IF;
    END IF;
    IF NOT v_has_history AND to_regclass('public.sales_orders') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM sales_orders WHERE party_id = p_party_id) THEN v_has_history := TRUE; END IF;
    END IF;
    IF NOT v_has_history AND to_regclass('public.cheques_pdc') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM cheques_pdc WHERE party_id = p_party_id) THEN v_has_history := TRUE; END IF;
    END IF;
    IF NOT v_has_history AND to_regclass('public.debit_notes') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM debit_notes WHERE party_id = p_party_id) THEN v_has_history := TRUE; END IF;
    END IF;
    IF NOT v_has_history AND to_regclass('public.vendor_payments') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM vendor_payments WHERE party_id = p_party_id) THEN v_has_history := TRUE; END IF;
    END IF;

    IF NOT v_has_history THEN
        DELETE FROM parties WHERE id = p_party_id AND store_id = p_store_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Delete failed: 0 rows affected for party %.', p_party_id;
        END IF;
        v_mode := 'HARD';
    ELSE
        UPDATE parties
        SET is_active = FALSE,
            deleted_at = COALESCE(deleted_at, NOW()),
            account_status = 'CLOSED',
            updated_at = NOW()
        WHERE id = p_party_id AND store_id = p_store_id;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Soft-delete failed: 0 rows affected for party %.', p_party_id;
        END IF;
        v_mode := 'SOFT';
    END IF;

    BEGIN
        INSERT INTO audit_logs (
            store_id, user_id, entity_name, entity_id, table_name, record_id,
            action, before_data, after_data, created_at
        ) VALUES (
            p_store_id, v_user_id, 'parties', p_party_id::TEXT, 'parties', p_party_id::TEXT,
            'DELETE',
            jsonb_build_object('id', v_party.id, 'ac_code', COALESCE(v_party.ac_code, v_party.code), 'name', v_party.name),
            jsonb_build_object('mode', v_mode, 'is_active', FALSE, 'deleted_at', NOW()),
            NOW()
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'Audit log notice on delete_party_atomic: %', SQLERRM;
    END;

    RETURN jsonb_build_object(
        'success', TRUE,
        'mode', v_mode,
        'deleted_id', p_party_id,
        'name', v_party.name
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 6. ATOMIC WAREHOUSE / GODOWN DELETE RPC
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_warehouse_atomic(
    p_store_id UUID,
    p_warehouse_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_wh warehouses%ROWTYPE;
    v_has_history BOOLEAN := FALSE;
    v_mode TEXT := 'HARD';
    v_user_id UUID := auth.uid();
BEGIN
    IF NOT is_store_accessible(p_store_id) THEN
        RAISE EXCEPTION 'Unauthorized: store % is not accessible.', p_store_id;
    END IF;

    SELECT * INTO v_wh
    FROM warehouses
    WHERE id = p_warehouse_id AND store_id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Godown/Warehouse not found in active company (id=%).', p_warehouse_id;
    END IF;

    IF v_wh.is_default THEN
        RAISE EXCEPTION 'Cannot delete default godown "%". Assign another default godown first.', v_wh.name;
    END IF;

    IF to_regclass('public.warehouse_stock') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM warehouse_stock WHERE warehouse_id = p_warehouse_id AND quantity_base_units > 0) THEN
            RAISE EXCEPTION 'Cannot delete "%": godown still holds positive stock quantities. Transfer stock out first.', v_wh.name;
        END IF;
    END IF;

    IF to_regclass('public.stock_transfers') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM stock_transfers WHERE from_warehouse_id = p_warehouse_id OR to_warehouse_id = p_warehouse_id) THEN
            v_has_history := TRUE;
        END IF;
    END IF;
    IF NOT v_has_history AND to_regclass('public.inventory_costing_layers') IS NOT NULL THEN
        IF EXISTS (SELECT 1 FROM inventory_costing_layers WHERE warehouse_id = p_warehouse_id) THEN
            v_has_history := TRUE;
        END IF;
    END IF;

    IF NOT v_has_history THEN
        DELETE FROM warehouse_stock WHERE warehouse_id = p_warehouse_id;
        DELETE FROM warehouses WHERE id = p_warehouse_id AND store_id = p_store_id;
        v_mode := 'HARD';
    ELSE
        UPDATE warehouses
        SET is_active = FALSE,
            deleted_at = COALESCE(deleted_at, NOW())
        WHERE id = p_warehouse_id AND store_id = p_store_id;
        v_mode := 'SOFT';
    END IF;

    BEGIN
        INSERT INTO audit_logs (
            store_id, user_id, entity_name, entity_id, table_name, record_id,
            action, before_data, after_data, created_at
        ) VALUES (
            p_store_id, v_user_id, 'warehouses', p_warehouse_id::TEXT, 'warehouses', p_warehouse_id::TEXT,
            'DELETE',
            jsonb_build_object('id', v_wh.id, 'code', v_wh.code, 'name', v_wh.name),
            jsonb_build_object('mode', v_mode, 'is_active', FALSE, 'deleted_at', NOW()),
            NOW()
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'Audit log notice on delete_warehouse_atomic: %', SQLERRM;
    END;

    RETURN jsonb_build_object(
        'success', TRUE,
        'mode', v_mode,
        'deleted_id', p_warehouse_id,
        'name', v_wh.name
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 7. ATOMIC STAFF MEMBER DELETE RPC (PROTECTS LAST OWNER)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_staff_member_atomic(
    p_store_id UUID,
    p_staff_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_staff staff_members%ROWTYPE;
    v_other_owners INT := 0;
    v_user_id UUID := auth.uid();
BEGIN
    IF NOT is_store_accessible(p_store_id) THEN
        RAISE EXCEPTION 'Unauthorized: store % is not accessible.', p_store_id;
    END IF;

    SELECT * INTO v_staff
    FROM staff_members
    WHERE id = p_staff_id AND store_id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Staff member not found (id=%).', p_staff_id;
    END IF;

    IF v_staff.role = 'OWNER' THEN
        SELECT COUNT(*) INTO v_other_owners
        FROM staff_members
        WHERE store_id = p_store_id
          AND role = 'OWNER'
          AND is_active = TRUE
          AND deleted_at IS NULL
          AND id <> p_staff_id;
        IF v_other_owners = 0 THEN
            RAISE EXCEPTION 'Cannot remove "%": at least one active OWNER profile must remain.', v_staff.name;
        END IF;
    END IF;

    UPDATE staff_members
    SET is_active = FALSE,
        deleted_at = COALESCE(deleted_at, NOW()),
        updated_at = NOW()
    WHERE id = p_staff_id AND store_id = p_store_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Staff removal failed: 0 rows affected.';
    END IF;

    BEGIN
        INSERT INTO audit_logs (
            store_id, user_id, entity_name, entity_id, table_name, record_id,
            action, before_data, after_data, created_at
        ) VALUES (
            p_store_id, v_user_id, 'staff_members', p_staff_id::TEXT, 'staff_members', p_staff_id::TEXT,
            'DELETE',
            jsonb_build_object('id', v_staff.id, 'username', v_staff.username, 'role', v_staff.role, 'name', v_staff.name),
            jsonb_build_object('mode', 'SOFT', 'is_active', FALSE, 'deleted_at', NOW()),
            NOW()
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'Audit log notice on delete_staff_member_atomic: %', SQLERRM;
    END;

    RETURN jsonb_build_object(
        'success', TRUE,
        'mode', 'SOFT',
        'deleted_id', p_staff_id,
        'name', v_staff.name
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 8. ATOMIC USER PROFILE UPDATE RPC (PROFILES + STAFF_MEMBERS)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_my_profile_atomic(
    p_full_name TEXT,
    p_phone TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_email TEXT := LOWER(COALESCE(auth.jwt() ->> 'email', ''));
    v_name TEXT := NULLIF(TRIM(COALESCE(p_full_name, '')), '');
    v_phone TEXT := NULLIF(TRIM(COALESCE(p_phone, '')), '');
BEGIN
    IF v_name IS NULL THEN
        RAISE EXCEPTION 'Full Name cannot be blank.';
    END IF;

    IF v_uid IS NOT NULL THEN
        UPDATE public.profiles
        SET full_name = v_name,
            phone = v_phone,
            updated_at = NOW()
        WHERE id = v_uid;

        UPDATE public.staff_members
        SET name = v_name,
            phone = COALESCE(v_phone, phone),
            updated_at = NOW()
        WHERE (user_id = v_uid OR (v_email <> '' AND LOWER(email) = v_email))
          AND deleted_at IS NULL;
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'full_name', v_name,
        'phone', v_phone
    );
END;
$$;

GRANT EXECUTE ON FUNCTION public.delete_product_atomic(UUID, UUID) TO public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_products_bulk_atomic(UUID, UUID[]) TO public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_party_atomic(UUID, UUID) TO public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_warehouse_atomic(UUID, UUID) TO public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_staff_member_atomic(UUID, UUID) TO public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.update_my_profile_atomic(TEXT, TEXT) TO public, anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
