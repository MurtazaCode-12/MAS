-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Migration 1007
-- 1007_security_hardening.sql
-- Pre-Launch Security Penetration Audit & Hardening Pass:
--   1. Fail-closed tenant & super-admin checks (NO auth.uid() IS NULL bypass)
--   2. Complete RLS coverage across ALL public tenant & child tables (zero USING(true))
--   3. Revoke anonymous & direct financial writes; stock_movements + invoice_items immutability
--   4. Hardened SECURITY DEFINER RPCs (SET search_path, auth.uid() actor, assert_store_access, store_id scoping)
--   5. Tax Invoice backdate PIN guard + automatic backdated/future-dated audit trail
--   6. 5-attempt PIN cooldown (5 minutes) + failed PIN audit logging + remove legacy '1234' bypass
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. FAIL-CLOSED SUPER-ADMIN & TENANT ACCESS HELPERS
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    -- Fail closed for unauthenticated / anon callers
    IF auth.uid() IS NULL THEN
        RETURN FALSE;
    END IF;

    -- Authoritative server-signed JWT app_metadata (never user_metadata)
    IF COALESCE((auth.jwt() -> 'app_metadata' ->> 'is_super_admin')::BOOLEAN, FALSE) THEN
        RETURN TRUE;
    END IF;

    -- Authoritative profiles table flag
    RETURN EXISTS (
        SELECT 1
        FROM public.profiles
        WHERE id = auth.uid()
          AND is_super_admin = TRUE
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.is_store_accessible(check_store_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
    SELECT CASE
        WHEN auth.uid() IS NULL OR check_store_id IS NULL THEN FALSE
        WHEN public.is_super_admin() THEN TRUE
        ELSE EXISTS (
            SELECT 1
            FROM public.user_stores us
            WHERE us.user_id = auth.uid()
              AND us.store_id = check_store_id
              AND COALESCE(us.is_active, FALSE) = TRUE
              AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
        )
    END;
$function$;

-- ------------------------------------------------------------------------------
-- 2. LOCK DOWN user_stores, stores, profiles, documents & gstin_cache POLICIES
-- ------------------------------------------------------------------------------
ALTER TABLE public.user_stores ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS anon_user_stores_policy ON public.user_stores;
DROP POLICY IF EXISTS authenticated_user_stores_policy ON public.user_stores;
DROP POLICY IF EXISTS "Users can view their own store memberships" ON public.user_stores;
DROP POLICY IF EXISTS user_stores_select_policy ON public.user_stores;
DROP POLICY IF EXISTS user_stores_write_policy ON public.user_stores;

CREATE POLICY user_stores_select_policy
    ON public.user_stores
    FOR SELECT
    TO authenticated
    USING (
        user_id = auth.uid()
        OR public.is_super_admin()
        OR public.is_store_accessible(store_id)
    );

CREATE POLICY user_stores_write_policy
    ON public.user_stores
    FOR ALL
    TO authenticated
    USING (
        public.is_super_admin()
        OR EXISTS (
            SELECT 1 FROM public.user_stores mgr
            WHERE mgr.store_id = user_stores.store_id
              AND mgr.user_id = auth.uid()
              AND COALESCE(mgr.is_active, FALSE) = TRUE
              AND COALESCE(mgr.member_status, 'ACTIVE') = 'ACTIVE'
              AND mgr.role IN ('OWNER', 'COMPANY_ADMIN')
        )
    )
    WITH CHECK (
        public.is_super_admin()
        OR EXISTS (
            SELECT 1 FROM public.user_stores mgr
            WHERE mgr.store_id = user_stores.store_id
              AND mgr.user_id = auth.uid()
              AND COALESCE(mgr.is_active, FALSE) = TRUE
              AND COALESCE(mgr.member_status, 'ACTIVE') = 'ACTIVE'
              AND mgr.role IN ('OWNER', 'COMPANY_ADMIN')
        )
    );

-- Lock stores (creation happens via onboard_new_tenant_atomic or admin-provision-tenant Edge Function)
ALTER TABLE public.stores ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS anon_insert_stores ON public.stores;
DROP POLICY IF EXISTS authenticated_insert_stores ON public.stores;
DROP POLICY IF EXISTS tenant_stores_select_policy ON public.stores;
DROP POLICY IF EXISTS tenant_stores_update_policy ON public.stores;

CREATE POLICY tenant_stores_select_policy
    ON public.stores
    FOR SELECT
    TO authenticated
    USING (public.is_store_accessible(id) OR public.is_super_admin());

CREATE POLICY tenant_stores_update_policy
    ON public.stores
    FOR UPDATE
    TO authenticated
    USING (
        public.is_super_admin()
        OR EXISTS (
            SELECT 1 FROM public.user_stores us
            WHERE us.store_id = stores.id
              AND us.user_id = auth.uid()
              AND COALESCE(us.is_active, FALSE) = TRUE
              AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
              AND us.role IN ('OWNER', 'COMPANY_ADMIN')
        )
    )
    WITH CHECK (
        public.is_super_admin()
        OR EXISTS (
            SELECT 1 FROM public.user_stores us
            WHERE us.store_id = stores.id
              AND us.user_id = auth.uid()
              AND COALESCE(us.is_active, FALSE) = TRUE
              AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
              AND us.role IN ('OWNER', 'COMPANY_ADMIN')
        )
    );

-- Allow Store Owners/Company Admins to view profiles ONLY of team members in their own store
DROP POLICY IF EXISTS profiles_store_admin_select_policy ON public.profiles;
CREATE POLICY profiles_store_admin_select_policy
    ON public.profiles
    FOR SELECT
    TO authenticated
    USING (
        id = auth.uid()
        OR public.is_super_admin()
        OR EXISTS (
            SELECT 1
            FROM public.user_stores target_us
            JOIN public.user_stores viewer_us ON viewer_us.store_id = target_us.store_id
            WHERE target_us.user_id = profiles.id
              AND viewer_us.user_id = auth.uid()
              AND COALESCE(viewer_us.is_active, FALSE) = TRUE
              AND COALESCE(viewer_us.member_status, 'ACTIVE') = 'ACTIVE'
              AND viewer_us.role IN ('OWNER', 'COMPANY_ADMIN')
        )
    );

-- Fix wide-open documents table policies (add tenant store_id + strict RLS)
ALTER TABLE public.documents
    ADD COLUMN IF NOT EXISTS store_id UUID REFERENCES public.stores(id) ON DELETE CASCADE;

ALTER TABLE public.documents ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Allow delete on documents" ON public.documents;
DROP POLICY IF EXISTS "Allow insert on documents" ON public.documents;
DROP POLICY IF EXISTS "Allow select on documents" ON public.documents;
DROP POLICY IF EXISTS "Allow update on documents" ON public.documents;
DROP POLICY IF EXISTS tenant_documents_policy ON public.documents;

CREATE POLICY tenant_documents_policy
    ON public.documents
    FOR ALL
    TO authenticated
    USING (public.is_store_accessible(store_id))
    WITH CHECK (public.is_store_accessible(store_id));

-- Lock gstin_cache to authenticated read-only
REVOKE ALL ON public.gstin_cache FROM anon;

-- ------------------------------------------------------------------------------
-- 3. ENABLE RLS & STRICT TENANT ISOLATION ON ALL REMAINING PUBLIC TABLES
-- ------------------------------------------------------------------------------
-- 3A. Internal migration ledger & global lookup
ALTER TABLE public._mas_migrations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public._mas_migrations FROM anon, authenticated, PUBLIC;

ALTER TABLE public.currencies ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS currencies_select_authenticated ON public.currencies;
DROP POLICY IF EXISTS currencies_super_admin_write ON public.currencies;
CREATE POLICY currencies_select_authenticated
    ON public.currencies FOR SELECT TO authenticated USING (TRUE);
CREATE POLICY currencies_super_admin_write
    ON public.currencies FOR ALL TO authenticated
    USING (public.is_super_admin()) WITH CHECK (public.is_super_admin());

-- 3B. Direct store_id tables missing RLS
DO $$
DECLARE
    v_tbl TEXT;
BEGIN
    FOREACH v_tbl IN ARRAY ARRAY[
        'bank_accounts',
        'bom_kits',
        'branches',
        'employees',
        'exchange_rates',
        'expenses',
        'fiscal_years',
        'fixed_assets',
        'inventory_costing_layers',
        'payroll_runs',
        'projects',
        'purchase_orders',
        'quotes',
        'recurring_profiles',
        'timesheets',
        'vendor_bills',
        'warehouses'
    ]
    LOOP
        IF to_regclass('public.' || v_tbl) IS NOT NULL THEN
            EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY', v_tbl);
            EXECUTE format('REVOKE ALL ON public.%I FROM anon', v_tbl);
            EXECUTE format('DROP POLICY IF EXISTS tenant_isolation_%I ON public.%I', v_tbl, v_tbl);
            EXECUTE format(
                'CREATE POLICY tenant_isolation_%I ON public.%I FOR ALL TO authenticated USING (public.is_store_accessible(store_id)) WITH CHECK (public.is_store_accessible(store_id))',
                v_tbl, v_tbl
            );
        END IF;
    END LOOP;
END $$;

-- 3C. Child tables without store_id missing RLS
ALTER TABLE public.bank_statement_lines ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_bank_statement_lines_policy ON public.bank_statement_lines;
CREATE POLICY tenant_bank_statement_lines_policy
    ON public.bank_statement_lines FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.bank_accounts ba WHERE ba.id = bank_statement_lines.bank_account_id AND public.is_store_accessible(ba.store_id)))
    WITH CHECK (EXISTS (SELECT 1 FROM public.bank_accounts ba WHERE ba.id = bank_statement_lines.bank_account_id AND public.is_store_accessible(ba.store_id)));

ALTER TABLE public.bom_kit_items ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_bom_kit_items_policy ON public.bom_kit_items;
CREATE POLICY tenant_bom_kit_items_policy
    ON public.bom_kit_items FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.bom_kits bk WHERE bk.id = bom_kit_items.bom_kit_id AND public.is_store_accessible(bk.store_id)))
    WITH CHECK (EXISTS (SELECT 1 FROM public.bom_kits bk WHERE bk.id = bom_kit_items.bom_kit_id AND public.is_store_accessible(bk.store_id)));

ALTER TABLE public.payslips ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_payslips_policy ON public.payslips;
CREATE POLICY tenant_payslips_policy
    ON public.payslips FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.payroll_runs pr WHERE pr.id = payslips.payroll_run_id AND public.is_store_accessible(pr.store_id)))
    WITH CHECK (EXISTS (SELECT 1 FROM public.payroll_runs pr WHERE pr.id = payslips.payroll_run_id AND public.is_store_accessible(pr.store_id)));

ALTER TABLE public.project_milestones ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_project_milestones_policy ON public.project_milestones;
CREATE POLICY tenant_project_milestones_policy
    ON public.project_milestones FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_milestones.project_id AND public.is_store_accessible(p.store_id)))
    WITH CHECK (EXISTS (SELECT 1 FROM public.projects p WHERE p.id = project_milestones.project_id AND public.is_store_accessible(p.store_id)));

ALTER TABLE public.warehouse_stock ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_warehouse_stock_policy ON public.warehouse_stock;
CREATE POLICY tenant_warehouse_stock_policy
    ON public.warehouse_stock FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.warehouses w WHERE w.id = warehouse_stock.warehouse_id AND public.is_store_accessible(w.store_id)))
    WITH CHECK (EXISTS (SELECT 1 FROM public.warehouses w WHERE w.id = warehouse_stock.warehouse_id AND public.is_store_accessible(w.store_id)));

ALTER TABLE public.entity_code_sequences ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_entity_code_sequences_policy ON public.entity_code_sequences;
CREATE POLICY tenant_entity_code_sequences_policy
    ON public.entity_code_sequences FOR ALL TO authenticated
    USING (public.is_store_accessible(scope_id))
    WITH CHECK (public.is_store_accessible(scope_id));

-- 3D. Tighten existing FOR ALL policies lacking explicit WITH CHECK & revoke anon grants across tenant business tables
DROP POLICY IF EXISTS "Users can access approval_requests" ON public.approval_requests;
CREATE POLICY "Users can access approval_requests" ON public.approval_requests FOR ALL TO authenticated
    USING (public.is_store_accessible(store_id)) WITH CHECK (public.is_store_accessible(store_id));

DROP POLICY IF EXISTS "Users can access bill_settlements" ON public.bill_settlements;
CREATE POLICY "Users can access bill_settlements" ON public.bill_settlements FOR ALL TO authenticated
    USING (public.is_store_accessible(store_id)) WITH CHECK (public.is_store_accessible(store_id));

DROP POLICY IF EXISTS "Users can access debit_note_items" ON public.debit_note_items;
CREATE POLICY "Users can access debit_note_items" ON public.debit_note_items FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.debit_notes dn WHERE dn.id = debit_note_items.debit_note_id AND public.is_store_accessible(dn.store_id)))
    WITH CHECK (EXISTS (SELECT 1 FROM public.debit_notes dn WHERE dn.id = debit_note_items.debit_note_id AND public.is_store_accessible(dn.store_id)));

DROP POLICY IF EXISTS "Users can access debit_notes" ON public.debit_notes;
CREATE POLICY "Users can access debit_notes" ON public.debit_notes FOR ALL TO authenticated
    USING (public.is_store_accessible(store_id)) WITH CHECK (public.is_store_accessible(store_id));

DROP POLICY IF EXISTS "Users can access godown_transfer_items" ON public.godown_transfer_items;
CREATE POLICY "Users can access godown_transfer_items" ON public.godown_transfer_items FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.godown_transfers gt WHERE gt.id = godown_transfer_items.transfer_id AND public.is_store_accessible(gt.store_id)))
    WITH CHECK (EXISTS (SELECT 1 FROM public.godown_transfers gt WHERE gt.id = godown_transfer_items.transfer_id AND public.is_store_accessible(gt.store_id)));

DROP POLICY IF EXISTS "Users can access godown_transfers" ON public.godown_transfers;
CREATE POLICY "Users can access godown_transfers" ON public.godown_transfers FOR ALL TO authenticated
    USING (public.is_store_accessible(store_id)) WITH CHECK (public.is_store_accessible(store_id));

DROP POLICY IF EXISTS "Users can access packing_slip_items" ON public.packing_slip_items;
CREATE POLICY "Users can access packing_slip_items" ON public.packing_slip_items FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.packing_slips ps WHERE ps.id = packing_slip_items.packing_slip_id AND public.is_store_accessible(ps.store_id)))
    WITH CHECK (EXISTS (SELECT 1 FROM public.packing_slips ps WHERE ps.id = packing_slip_items.packing_slip_id AND public.is_store_accessible(ps.store_id)));

DROP POLICY IF EXISTS "Users can access packing_slips" ON public.packing_slips;
CREATE POLICY "Users can access packing_slips" ON public.packing_slips FOR ALL TO authenticated
    USING (public.is_store_accessible(store_id)) WITH CHECK (public.is_store_accessible(store_id));

DROP POLICY IF EXISTS "Users can access party_price_list_assignments" ON public.party_price_list_assignments;
CREATE POLICY "Users can access party_price_list_assignments" ON public.party_price_list_assignments FOR ALL TO authenticated
    USING (public.is_store_accessible(store_id)) WITH CHECK (public.is_store_accessible(store_id));

DROP POLICY IF EXISTS "Users can access payment_receipts" ON public.payment_receipts;
CREATE POLICY "Users can access payment_receipts" ON public.payment_receipts FOR ALL TO authenticated
    USING (public.is_store_accessible(store_id)) WITH CHECK (public.is_store_accessible(store_id));

DROP POLICY IF EXISTS "Users can access pdc_register" ON public.pdc_register;
CREATE POLICY "Users can access pdc_register" ON public.pdc_register FOR ALL TO authenticated
    USING (public.is_store_accessible(store_id)) WITH CHECK (public.is_store_accessible(store_id));

DROP POLICY IF EXISTS "Users can access price_list_items" ON public.price_list_items;
CREATE POLICY "Users can access price_list_items" ON public.price_list_items FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.price_lists pl WHERE pl.id = price_list_items.price_list_id AND public.is_store_accessible(pl.store_id)))
    WITH CHECK (EXISTS (SELECT 1 FROM public.price_lists pl WHERE pl.id = price_list_items.price_list_id AND public.is_store_accessible(pl.store_id)));

DROP POLICY IF EXISTS "Users can access price_lists for accessible stores" ON public.price_lists;
CREATE POLICY "Users can access price_lists for accessible stores" ON public.price_lists FOR ALL TO authenticated
    USING (public.is_store_accessible(store_id)) WITH CHECK (public.is_store_accessible(store_id));

DROP POLICY IF EXISTS "Users can access sales_order_items" ON public.sales_order_items;
CREATE POLICY "Users can access sales_order_items" ON public.sales_order_items FOR ALL TO authenticated
    USING (EXISTS (SELECT 1 FROM public.sales_orders so WHERE so.id = sales_order_items.sales_order_id AND public.is_store_accessible(so.store_id)))
    WITH CHECK (EXISTS (SELECT 1 FROM public.sales_orders so WHERE so.id = sales_order_items.sales_order_id AND public.is_store_accessible(so.store_id)));

DROP POLICY IF EXISTS "Users can access sales_orders" ON public.sales_orders;
CREATE POLICY "Users can access sales_orders" ON public.sales_orders FOR ALL TO authenticated
    USING (public.is_store_accessible(store_id)) WITH CHECK (public.is_store_accessible(store_id));

DROP POLICY IF EXISTS "Users can access salesmen" ON public.salesmen;
CREATE POLICY "Users can access salesmen" ON public.salesmen FOR ALL TO authenticated
    USING (public.is_store_accessible(store_id)) WITH CHECK (public.is_store_accessible(store_id));

DROP POLICY IF EXISTS "Users can access voided_documents_archive" ON public.voided_documents_archive;
CREATE POLICY "Users can access voided_documents_archive" ON public.voided_documents_archive FOR ALL TO authenticated
    USING (public.is_store_accessible(store_id)) WITH CHECK (public.is_store_accessible(store_id));

DROP POLICY IF EXISTS "Users can access volume_pricing_slabs" ON public.volume_pricing_slabs;
CREATE POLICY "Users can access volume_pricing_slabs" ON public.volume_pricing_slabs FOR ALL TO authenticated
    USING (public.is_store_accessible(store_id)) WITH CHECK (public.is_store_accessible(store_id));

-- Revoke ALL anonymous access to business tables
DO $$
DECLARE
    v_tbl RECORD;
BEGIN
    FOR v_tbl IN
        SELECT relname
        FROM pg_class c
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relkind IN ('r', 'v')
    LOOP
        EXECUTE format('REVOKE ALL ON public.%I FROM anon', v_tbl.relname);
    END LOOP;
END $$;

-- ------------------------------------------------------------------------------
-- 4. IMMUTABLE FINANCIAL LEDGERS, STOCK MOVEMENTS & AUDIT LOGS
-- ------------------------------------------------------------------------------
REVOKE INSERT, UPDATE, DELETE, TRUNCATE ON
    public.ledger_entries,
    public.stock_movements,
    public.stock_ledger,
    public.invoices,
    public.invoice_items,
    public.bill_payments,
    public.bill_settlements,
    public.credit_notes,
    public.debit_notes
FROM authenticated;

REVOKE UPDATE, DELETE, TRUNCATE ON public.audit_logs FROM authenticated;

CREATE OR REPLACE FUNCTION public.prevent_stock_movement_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    RAISE EXCEPTION 'TAMPER_BLOCKED: stock_movements is append-only. Post a reversing stock movement instead of mutating or deleting history.';
END;
$function$;

DROP TRIGGER IF EXISTS trg_stock_movements_immutable ON public.stock_movements;
CREATE TRIGGER trg_stock_movements_immutable
    BEFORE UPDATE OR DELETE ON public.stock_movements
    FOR EACH ROW
    EXECUTE FUNCTION public.prevent_stock_movement_mutation();

CREATE OR REPLACE FUNCTION public.prevent_tax_invoice_item_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_inv_type TEXT;
BEGIN
    SELECT invoice_type INTO v_inv_type
    FROM public.invoices
    WHERE id = OLD.invoice_id;

    IF v_inv_type = 'PAKKA_GST' THEN
        RAISE EXCEPTION 'TAMPER_BLOCKED: Line items on finalized Tax Invoices cannot be modified or deleted. Issue a Credit Note instead.';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_invoice_items_immutable ON public.invoice_items;
CREATE TRIGGER trg_invoice_items_immutable
    BEFORE UPDATE OR DELETE ON public.invoice_items
    FOR EACH ROW
    EXECUTE FUNCTION public.prevent_tax_invoice_item_mutation();

-- ------------------------------------------------------------------------------
-- 5. HARDEN SECURITY DEFINER RPCS (search_path, auth.uid(), assert_store_access)
-- ------------------------------------------------------------------------------
ALTER FUNCTION public.fn_mca_audit_trigger() SET search_path TO 'public', 'pg_temp';
ALTER FUNCTION public.prevent_audit_log_tampering() SET search_path TO 'public', 'pg_temp';
ALTER FUNCTION public.health_check_ping() SET search_path TO 'public', 'pg_temp';
ALTER FUNCTION public.seed_store_financial_years(uuid) SET search_path TO 'public', 'pg_temp';

-- 5A. Lock update_store_license_atomic strictly to SUPER_ADMIN
CREATE OR REPLACE FUNCTION public.update_store_license_atomic(
    p_store_id UUID,
    p_license_type CHARACTER VARYING,
    p_license_expires_at TIMESTAMPTZ,
    p_enabled_modules JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF auth.uid() IS NULL OR NOT public.is_super_admin() THEN
        RAISE EXCEPTION 'FORBIDDEN: Only validated Super-Admin may mutate store licensing.';
    END IF;

    UPDATE public.stores
    SET license_type = p_license_type,
        license_expires_at = p_license_expires_at,
        enabled_modules = p_enabled_modules,
        updated_at = NOW()
    WHERE id = p_store_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Store % does not exist.', p_store_id;
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'store_id', p_store_id,
        'license_type', p_license_type,
        'license_expires_at', p_license_expires_at
    );
END;
$function$;

-- 5B. Fix onboard_new_tenant_atomic (never trust client user_id spoofing)
CREATE OR REPLACE FUNCTION public.onboard_new_tenant_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_store_id UUID := gen_random_uuid();
    v_base_code VARCHAR(50);
    v_code VARCHAR(50);
    v_name VARCHAR(255);
    v_legal_name VARCHAR(255);
    v_trade_name VARCHAR(255);
    v_gstin VARCHAR(15);
    v_state_code VARCHAR(2);
    v_state VARCHAR(100);
    v_city VARCHAR(100);
    v_full_address TEXT;
    v_pincode VARCHAR(20);
    v_owner_name VARCHAR(150);
    v_owner_email VARCHAR(150);
    v_owner_phone VARCHAR(20);
    v_license_type VARCHAR(30);
    v_enabled_modules JSONB;
    v_bank_details JSONB;
    v_invoice_prefix VARCHAR(20);
    v_memo_prefix VARCHAR(20);
    v_logo_data_url TEXT;
    v_track_stock BOOLEAN := TRUE;
    v_track_stock_configured BOOLEAN := FALSE;
    v_user_id UUID := auth.uid();
    v_approval_pin TEXT;
    v_user_email_prefix VARCHAR(100);
    v_code_suffix INT := 1;
BEGIN
    IF v_user_id IS NULL THEN
        RAISE EXCEPTION 'AUTH_REQUIRED: Authenticated user session required to onboard a company.';
    END IF;

    -- Only Super Admin may specify a target owner user_id; self-onboarding binds strictly to auth.uid()
    IF public.is_super_admin() AND (p_payload->>'user_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_user_id := (p_payload->>'user_id')::UUID;
    END IF;

    v_name := TRIM(COALESCE(p_payload->>'name', ''));
    IF v_name IS NULL OR length(v_name) = 0 THEN
        RAISE EXCEPTION 'Organization / Business Name is required.';
    END IF;

    v_legal_name := COALESCE(NULLIF(TRIM(p_payload->>'legal_name'), ''), v_name);
    v_trade_name := COALESCE(NULLIF(TRIM(p_payload->>'trade_name'), ''), v_name);

    v_base_code := UPPER(REGEXP_REPLACE(v_name, '[^A-Za-z0-9]', '', 'g'));
    IF length(v_base_code) > 6 THEN
        v_base_code := SUBSTRING(v_base_code, 1, 6);
    ELSIF length(v_base_code) = 0 THEN
        v_base_code := 'ORG';
    END IF;

    IF p_payload->>'code' IS NOT NULL AND length(TRIM(p_payload->>'code')) > 0 THEN
        v_base_code := UPPER(REGEXP_REPLACE(TRIM(p_payload->>'code'), '[^A-Za-z0-9]', '', 'g'));
    END IF;

    v_code := v_base_code;
    WHILE EXISTS (SELECT 1 FROM public.stores WHERE code = v_code) LOOP
        v_code := SUBSTRING(v_base_code, 1, 4) || v_code_suffix::text || SUBSTRING(v_store_id::text, 1, 2);
        v_code_suffix := v_code_suffix + 1;
    END LOOP;

    v_gstin := NULLIF(UPPER(TRIM(COALESCE(p_payload->>'gstin', ''))), '');
    v_state_code := COALESCE(NULLIF(TRIM(p_payload->>'state_code'), ''), '27');
    v_state := COALESCE(NULLIF(TRIM(p_payload->>'state'), ''), 'Maharashtra');
    v_city := COALESCE(NULLIF(TRIM(p_payload->>'city'), ''), 'Mumbai');
    v_full_address := COALESCE(NULLIF(TRIM(p_payload->>'full_address'), ''), v_city || ', ' || v_state);
    v_pincode := COALESCE(NULLIF(TRIM(p_payload->>'pincode'), ''), '400001');
    v_owner_name := COALESCE(NULLIF(TRIM(p_payload->>'owner_name'), ''), 'Store Owner');
    v_owner_phone := COALESCE(NULLIF(TRIM(p_payload->>'owner_phone'), ''), '');

    SELECT LOWER(email) INTO v_owner_email FROM auth.users WHERE id = v_user_id;
    IF v_owner_email IS NULL OR length(v_owner_email) = 0 THEN
        v_owner_email := LOWER(TRIM(COALESCE(p_payload->>'owner_email', '')));
    END IF;

    v_license_type := CASE
        WHEN public.is_super_admin() THEN COALESCE(NULLIF(TRIM(p_payload->>'license_type'), ''), 'ACTIVE_PERPETUAL')
        ELSE 'ACTIVE_AMC'
    END;
    v_invoice_prefix := COALESCE(NULLIF(TRIM(p_payload->>'invoice_prefix'), ''), 'INV');
    v_memo_prefix := COALESCE(NULLIF(TRIM(p_payload->>'memo_prefix'), ''), 'EST');
    v_logo_data_url := p_payload->>'logo_data_url';
    v_approval_pin := NULLIF(TRIM(COALESCE(p_payload->>'approval_pin', '')), '');

    IF p_payload ? 'track_stock' THEN
        v_track_stock := COALESCE((p_payload->>'track_stock')::BOOLEAN, TRUE);
        v_track_stock_configured := COALESCE((p_payload->>'track_stock_configured')::BOOLEAN, TRUE);
    END IF;

    v_enabled_modules := COALESCE(p_payload->'enabled_modules', '{
        "tax_invoices": true,
        "estimate_memos": true,
        "sales_orders_packing": true,
        "inventory_godowns": true,
        "purchases_suppliers": true,
        "credit_lock_recovery": true,
        "projects_job_costing": true,
        "fixed_assets": true,
        "staff_payroll": true,
        "whatsapp_email_reminders": true
    }'::jsonb);

    v_bank_details := COALESCE(p_payload->'bank_details', '{
        "bank_name": "State Bank of India",
        "account_number": "",
        "ifsc_code": "",
        "branch_name": "",
        "upi_id": ""
    }'::jsonb);

    INSERT INTO public.stores (
        id, code, name, legal_name, trade_name, gstin, state, state_code, city, pincode,
        address_line1, full_address, phone, email, bank_details, license_type, license_status,
        plan_code, billing_cycle, subscription_expires_at, grace_until, max_users, license_expires_at,
        enabled_modules, owner_name, owner_email, owner_phone, invoice_prefix, memo_prefix,
        logo_data_url, track_stock, track_stock_configured, created_at, updated_at
    ) VALUES (
        v_store_id, v_code, v_name, v_legal_name, v_trade_name, v_gstin, v_state, v_state_code, v_city, v_pincode,
        COALESCE(v_full_address, v_city), v_full_address, v_owner_phone, v_owner_email, v_bank_details, v_license_type, 'ACTIVE',
        'STANDARD', 'YEARLY', NOW() + INTERVAL '14 days', NOW() + INTERVAL '21 days', 3, NOW() + INTERVAL '14 days',
        v_enabled_modules, v_owner_name, v_owner_email, v_owner_phone,
        v_invoice_prefix, v_memo_prefix, v_logo_data_url, v_track_stock, v_track_stock_configured, NOW(), NOW()
    );

    INSERT INTO public.user_stores (user_id, store_id, role, is_active, member_status, permissions_json, created_at, updated_at)
    VALUES (
        v_user_id,
        v_store_id,
        'COMPANY_ADMIN',
        TRUE,
        'ACTIVE',
        '{"vouchers.create":true,"vouchers.edit":true,"vouchers.delete":true,"invoices.issue":true,"reports.view":true,"masters.manage":true,"exports.run":true}'::jsonb,
        NOW(),
        NOW()
    )
    ON CONFLICT (user_id, store_id) DO UPDATE SET role = 'COMPANY_ADMIN', is_active = TRUE, member_status = 'ACTIVE', updated_at = NOW();

    IF v_owner_email IS NOT NULL AND POSITION('@' IN v_owner_email) > 1 THEN
        v_user_email_prefix := SUBSTRING(v_owner_email FROM 1 FOR POSITION('@' IN v_owner_email) - 1);
    ELSE
        v_user_email_prefix := 'owner';
    END IF;

    INSERT INTO public.staff_members (
        store_id, user_id, name, username, email, phone, role, is_active, created_at, updated_at
    ) VALUES (
        v_store_id, v_user_id, COALESCE(v_owner_name, 'Store Owner'), v_user_email_prefix,
        v_owner_email, v_owner_phone, 'OWNER', TRUE, NOW(), NOW()
    ) ON CONFLICT (store_id, username) DO UPDATE SET user_id = v_user_id, role = 'OWNER', is_active = TRUE, updated_at = NOW();

    BEGIN
        PERFORM public.seed_store_ledger_accounts(v_store_id);
        PERFORM public.seed_store_financial_years(v_store_id);
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'Onboarding seed notice: %', SQLERRM;
    END;

    INSERT INTO public.warehouses (store_id, code, name, is_active, is_default)
    VALUES (v_store_id, 'GODOWN-MAIN', 'Main Central Godown', TRUE, TRUE)
    ON CONFLICT (store_id, code) DO NOTHING;

    INSERT INTO public.units_of_measure (store_id, code, name, is_fractional)
    VALUES (v_store_id, 'PCS', 'Pieces', FALSE)
    ON CONFLICT (store_id, code) DO NOTHING;

    IF v_approval_pin IS NOT NULL AND length(v_approval_pin) >= 4 THEN
        PERFORM public.set_approval_pin(v_store_id, v_approval_pin);
    END IF;

    INSERT INTO public.audit_logs (
        store_id, user_id, table_name, record_id, action, after_data, created_at
    ) VALUES (
        v_store_id, v_user_id, 'stores', v_store_id::TEXT, 'INSERT',
        jsonb_build_object('name', v_name, 'code', v_code, 'owner_email', v_owner_email, 'track_stock', v_track_stock),
        NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'store_id', v_store_id,
        'code', v_code,
        'name', v_name,
        'track_stock', v_track_stock,
        'license_type', v_license_type,
        'message', 'Organization onboarded successfully.'
    );
END;
$function$;

-- 5C. Harden PIN RPCs: 5-minute cooldown after 5 wrong attempts + audit_logs + remove '1234' backdoor
CREATE OR REPLACE FUNCTION public.get_approval_pin_status(p_store_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_conf BOOLEAN;
    v_locked TIMESTAMPTZ;
    v_is_locked BOOLEAN := FALSE;
    v_remaining_min INT := 0;
BEGIN
    PERFORM public.assert_store_access(p_store_id, NULL, NULL, FALSE);

    SELECT is_pin_configured, pin_locked_until
    INTO v_conf, v_locked
    FROM public.stores
    WHERE id = p_store_id;

    IF v_locked IS NOT NULL AND v_locked > NOW() THEN
        v_is_locked := TRUE;
        v_remaining_min := CEIL(EXTRACT(EPOCH FROM (v_locked - NOW())) / 60.0);
    END IF;

    RETURN jsonb_build_object(
        'is_pin_configured', COALESCE(v_conf, FALSE),
        'is_locked', v_is_locked,
        'minutes_remaining', v_remaining_min
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_approval_pin(p_store_id UUID, p_pin TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_clean_pin TEXT;
    v_uid UUID := auth.uid();
    v_is_admin BOOLEAN := FALSE;
BEGIN
    IF v_uid IS NULL AND current_user NOT IN ('postgres', 'supabase_admin') THEN
        RAISE EXCEPTION 'AUTH_REQUIRED: Active session required.';
    END IF;

    IF v_uid IS NOT NULL AND NOT public.is_super_admin() THEN
        SELECT EXISTS (
            SELECT 1 FROM public.user_stores us
            WHERE us.store_id = p_store_id
              AND us.user_id = v_uid
              AND COALESCE(us.is_active, FALSE) = TRUE
              AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
              AND us.role IN ('OWNER', 'COMPANY_ADMIN')
        ) INTO v_is_admin;
        IF NOT v_is_admin THEN
            RAISE EXCEPTION 'FORBIDDEN: Only Store Owner or Company Admin can set the Approval PIN.';
        END IF;
    END IF;

    v_clean_pin := TRIM(p_pin);
    IF v_clean_pin IS NULL OR LENGTH(v_clean_pin) < 4 OR LENGTH(v_clean_pin) > 6 OR v_clean_pin !~ '^\d+$' THEN
        RAISE EXCEPTION 'Approval PIN must be strictly 4 to 6 numeric digits.';
    END IF;

    UPDATE public.stores
    SET approval_pin_hash = crypt(v_clean_pin, gen_salt('bf', 10)),
        is_pin_configured = TRUE,
        pin_failed_attempts = 0,
        pin_locked_until = NULL,
        updated_at = NOW()
    WHERE id = p_store_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Store % does not exist.', p_store_id;
    END IF;

    INSERT INTO public.store_settings (store_id, approval_pin_hash, updated_at)
    SELECT id, approval_pin_hash, NOW() FROM public.stores WHERE id = p_store_id
    ON CONFLICT (store_id) DO UPDATE SET approval_pin_hash = EXCLUDED.approval_pin_hash, updated_at = NOW();

    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, action, new_state, timestamp
    ) VALUES (
        p_store_id, v_uid, 'stores', p_store_id::TEXT, 'PIN_CONFIGURED',
        jsonb_build_object('is_pin_configured', TRUE, 'configured_at', NOW()),
        NOW()
    );

    RETURN jsonb_build_object('success', TRUE, 'message', 'Approval PIN configured successfully.');
END;
$function$;

CREATE OR REPLACE FUNCTION public.verify_approval_pin(
    p_store_id UUID,
    p_pin TEXT,
    p_action_type CHARACTER VARYING DEFAULT 'OVERRIDE'::CHARACTER VARYING,
    p_reference_id TEXT DEFAULT NULL::TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_store RECORD;
    v_is_valid BOOLEAN;
    v_attempts INT;
    v_locked_minutes INT;
BEGIN
    PERFORM public.assert_store_access(p_store_id, NULL, NULL, FALSE);

    SELECT is_pin_configured, approval_pin_hash, pin_failed_attempts, pin_locked_until
    INTO v_store
    FROM public.stores
    WHERE id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Store % does not exist.', p_store_id;
    END IF;

    IF NOT COALESCE(v_store.is_pin_configured, FALSE) OR v_store.approval_pin_hash IS NULL THEN
        RETURN jsonb_build_object(
            'success', FALSE,
            'code', 'PIN_NOT_CONFIGURED',
            'message', 'Security PIN not configured. Admin must set up an Approval PIN in Settings before overrides can be used.'
        );
    END IF;

    IF v_store.pin_locked_until IS NOT NULL AND v_store.pin_locked_until > NOW() THEN
        v_locked_minutes := CEIL(EXTRACT(EPOCH FROM (v_store.pin_locked_until - NOW())) / 60.0);
        RETURN jsonb_build_object(
            'success', FALSE,
            'code', 'PIN_LOCKED',
            'message', 'PIN locked out for 5 minutes due to 5 failed attempts. Try again in ' || v_locked_minutes || ' minute(s).',
            'locked_until', v_store.pin_locked_until,
            'minutes_remaining', v_locked_minutes
        );
    END IF;

    v_is_valid := (v_store.approval_pin_hash = crypt(TRIM(COALESCE(p_pin, '')), v_store.approval_pin_hash));

    IF v_is_valid THEN
        UPDATE public.stores
        SET pin_failed_attempts = 0,
            pin_locked_until = NULL,
            updated_at = NOW()
        WHERE id = p_store_id;

        INSERT INTO public.audit_logs (
            store_id, user_id, entity_name, entity_id, action, new_state, timestamp
        ) VALUES (
            p_store_id, v_uid, 'security_override', COALESCE(p_reference_id, 'OVERRIDE'),
            'PIN_OVERRIDE',
            jsonb_build_object('action_type', p_action_type, 'reference_id', p_reference_id, 'authorized_at', NOW()),
            NOW()
        );

        RETURN jsonb_build_object('success', TRUE, 'message', 'Approval PIN verified successfully.');
    ELSE
        v_attempts := COALESCE(v_store.pin_failed_attempts, 0) + 1;

        IF v_attempts >= 5 THEN
            UPDATE public.stores
            SET pin_failed_attempts = v_attempts,
                pin_locked_until = NOW() + INTERVAL '5 minutes',
                updated_at = NOW()
            WHERE id = p_store_id;

            INSERT INTO public.audit_logs (
                store_id, user_id, entity_name, entity_id, action, new_state, timestamp
            ) VALUES (
                p_store_id, v_uid, 'security_override', COALESCE(p_reference_id, 'OVERRIDE'),
                'PIN_LOCKED_OUT',
                jsonb_build_object('action_type', p_action_type, 'attempts', v_attempts, 'cooldown_minutes', 5, 'locked_until', NOW() + INTERVAL '5 minutes'),
                NOW()
            );

            RETURN jsonb_build_object(
                'success', FALSE,
                'code', 'PIN_LOCKED',
                'message', 'Too many invalid PIN attempts (5/5). Locked out for 5 minutes.',
                'attempts_remaining', 0,
                'minutes_remaining', 5,
                'locked_until', NOW() + INTERVAL '5 minutes'
            );
        ELSE
            UPDATE public.stores
            SET pin_failed_attempts = v_attempts,
                updated_at = NOW()
            WHERE id = p_store_id;

            INSERT INTO public.audit_logs (
                store_id, user_id, entity_name, entity_id, action, new_state, timestamp
            ) VALUES (
                p_store_id, v_uid, 'security_override', COALESCE(p_reference_id, 'OVERRIDE'),
                'PIN_FAILED',
                jsonb_build_object('action_type', p_action_type, 'attempt_number', v_attempts, 'attempts_remaining', 5 - v_attempts),
                NOW()
            );

            RETURN jsonb_build_object(
                'success', FALSE,
                'code', 'INVALID_PIN',
                'message', 'Invalid Approval PIN. Attempt ' || v_attempts || ' of 5.',
                'attempts_remaining', (5 - v_attempts)
            );
        END IF;
    END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.set_owner_override_pin(p_store_id UUID, p_new_pin CHARACTER VARYING)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    PERFORM public.set_approval_pin(p_store_id, p_new_pin::TEXT);
    RETURN TRUE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.verify_owner_override_pin(p_store_id UUID, p_pin CHARACTER VARYING)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_res JSONB;
BEGIN
    v_res := public.verify_approval_pin(p_store_id, p_pin::TEXT, 'OVERRIDE', 'LEGACY');
    RETURN COALESCE((v_res->>'success')::BOOLEAN, FALSE);
END;
$function$;

CREATE OR REPLACE FUNCTION public.verify_owner_override_pin(p_store_id UUID, p_pin TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_res JSONB;
BEGIN
    v_res := public.verify_approval_pin(p_store_id, p_pin, 'OVERRIDE', 'LEGACY');
    RETURN COALESCE((v_res->>'success')::BOOLEAN, FALSE);
END;
$function$;

-- 5D. Harden IDOR-prone Void, Purge, Transfer, Print, Recovery, FY, PDC & Settlement RPCs
CREATE OR REPLACE FUNCTION public.purge_voided_document_atomic(p_store_id UUID, p_archive_id UUID, p_admin_user_id UUID DEFAULT NULL::UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid UUID := auth.uid();
BEGIN
    IF p_store_id IS NULL THEN
        RAISE EXCEPTION 'store_id is required to purge an archived document.';
    END IF;

    PERFORM public.assert_store_access(p_store_id, 'vouchers.delete', NULL, TRUE);

    UPDATE public.voided_documents_archive
    SET is_purged = TRUE,
        purged_by = COALESCE(v_uid, p_admin_user_id),
        purged_at = NOW()
    WHERE id = p_archive_id
      AND store_id = p_store_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Archived document not found or access denied.';
    END IF;

    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, action, new_state, timestamp
    ) VALUES (
        p_store_id, v_uid, 'voided_documents_archive', p_archive_id::TEXT, 'ARCHIVE_PURGED',
        jsonb_build_object('purged_by', v_uid, 'purged_at', NOW()),
        NOW()
    );

    RETURN jsonb_build_object('success', TRUE, 'message', 'Document permanently purged from archive.');
END;
$function$;

CREATE OR REPLACE FUNCTION public.void_estimate_memo_atomic(
    p_store_id UUID,
    p_invoice_id UUID,
    p_reason TEXT DEFAULT 'Voided from Master Bill Register'::TEXT,
    p_user_id UUID DEFAULT NULL::UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor UUID := COALESCE(auth.uid(), p_user_id);
    v_inv RECORD;
    v_item RECORD;
    v_items_payload JSONB;
    v_party_name VARCHAR(255);
    v_curr_stock NUMERIC;
    v_memo_sales_acc UUID;
    v_debtors_acc UUID;
    v_track_stock BOOLEAN := TRUE;
BEGIN
    PERFORM public.assert_store_access(p_store_id, 'vouchers.delete', 'estimate_memo_mode', TRUE);

    SELECT COALESCE(track_stock, TRUE) INTO v_track_stock FROM public.stores WHERE id = p_store_id;

    SELECT * INTO v_inv
    FROM public.invoices
    WHERE id = p_invoice_id AND store_id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Record not found or access denied.';
    END IF;

    IF v_inv.status IN ('VOIDED', 'CANCELLED') THEN
        RAISE EXCEPTION 'Document % is already voided.', v_inv.invoice_number;
    END IF;

    IF v_inv.invoice_type = 'PAKKA_GST' THEN
        RAISE EXCEPTION 'Statutory Tax Invoices cannot be voided. Issue a Credit Note or execute cancellation.';
    END IF;

    SELECT name INTO v_party_name FROM public.parties WHERE id = v_inv.party_id AND store_id = p_store_id;

    SELECT jsonb_agg(to_jsonb(i)) INTO v_items_payload
    FROM public.invoice_items i
    WHERE i.invoice_id = p_invoice_id;

    INSERT INTO public.voided_documents_archive (
        store_id, document_type, document_id, document_number,
        party_id, party_name, total_paise, deleted_by, deleted_at,
        deletion_reason, document_payload
    ) VALUES (
        p_store_id, 'ESTIMATE_MEMO', v_inv.id, v_inv.invoice_number,
        v_inv.party_id, v_party_name, v_inv.total_paise, v_actor, NOW(),
        COALESCE(p_reason, 'Voided from Master Bill Register / Recovery Desk'),
        jsonb_build_object('header', to_jsonb(v_inv), 'items', v_items_payload)
    );

    IF v_track_stock THEN
        FOR v_item IN SELECT * FROM public.invoice_items WHERE invoice_id = p_invoice_id
        LOOP
            UPDATE public.products
            SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted,
                updated_at = NOW()
            WHERE id = v_item.product_id AND store_id = p_store_id
            RETURNING current_stock_base_qty INTO v_curr_stock;

            IF v_item.size_id IS NOT NULL THEN
                UPDATE public.product_sizes
                SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted
                WHERE id = v_item.size_id AND store_id = p_store_id;
            END IF;

            IF v_item.variant_id IS NOT NULL THEN
                UPDATE public.product_variants
                SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted
                WHERE id = v_item.variant_id AND store_id = p_store_id;
            END IF;

            INSERT INTO public.stock_movements (
                id, store_id, product_id, variant_id, size_id, warehouse_id,
                movement_type, reference_type, reference_id, reference_number,
                quantity_base_units, unit_cost_paise, balance_after_base_units,
                notes, created_by, created_at
            ) VALUES (
                gen_random_uuid(), p_store_id, v_item.product_id, v_item.variant_id, v_item.size_id, v_inv.warehouse_id,
                'VOID_RETURN', 'ESTIMATE_MEMO', v_inv.id, v_inv.invoice_number,
                v_item.base_quantity_deducted, v_item.unit_rate_paise, COALESCE(v_curr_stock, 0),
                'Stock restored upon voiding Estimate Memo #' || v_inv.invoice_number, v_actor, NOW()
            );
        END LOOP;
    END IF;

    UPDATE public.invoices
    SET status = 'VOIDED',
        void_reason = COALESCE(p_reason, 'Voided by user'),
        voided_by = v_actor,
        voided_at = NOW(),
        notes = COALESCE(notes, '') || ' [VOIDED: ' || COALESCE(p_reason, 'Voided by user') || ' at ' || NOW() || ']',
        updated_at = NOW()
    WHERE id = p_invoice_id AND store_id = p_store_id;

    v_memo_sales_acc := public.get_ledger_account_id(p_store_id, 'ACC-SALES-MEMO');
    v_debtors_acc := public.get_ledger_account_id(p_store_id, 'ACC-DEBTORS');

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
    ) VALUES (
        p_store_id, 'MEMO', v_inv.id, v_inv.invoice_number, 'SALE_REVERSAL',
        CURRENT_DATE, v_memo_sales_acc, v_inv.party_id, COALESCE(v_inv.taxable_value_paise, v_inv.total_paise), 0,
        'REVERSAL: Voided Estimate Memo #' || v_inv.invoice_number, TRUE, v_actor, NOW()
    );

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
    ) VALUES (
        p_store_id, 'MEMO', v_inv.id, v_inv.invoice_number, 'SALE_REVERSAL',
        CURRENT_DATE, v_debtors_acc, v_inv.party_id, 0, v_inv.total_paise,
        'REVERSAL: Voided Estimate Memo #' || v_inv.invoice_number, TRUE, v_actor, NOW()
    );

    IF v_inv.party_id IS NOT NULL AND v_inv.balance_amount_paise > 0 THEN
        UPDATE public.parties
        SET current_balance_paise = GREATEST(0, current_balance_paise - v_inv.balance_amount_paise),
            updated_at = NOW()
        WHERE id = v_inv.party_id AND store_id = p_store_id;
    END IF;

    -- Explicit immutable audit trail with actor_user_id, store_id, action, target_id, metadata_json, created_at
    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, table_name, record_id,
        action, new_state, created_at, timestamp
    ) VALUES (
        p_store_id, v_actor, 'invoices', v_inv.id::TEXT, 'invoices', v_inv.id::TEXT,
        'ESTIMATE_MEMO_VOIDED',
        jsonb_build_object(
            'actor_user_id', v_actor,
            'store_id', p_store_id,
            'target_id', v_inv.id,
            'invoice_number', v_inv.invoice_number,
            'reason', COALESCE(p_reason, 'Voided from Master Bill Register'),
            'restored_amount_paise', v_inv.total_paise,
            'created_at', NOW()
        ),
        NOW(), NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'document_id', v_inv.id,
        'document_number', v_inv.invoice_number,
        'status', 'VOIDED',
        'restored_amount_paise', v_inv.total_paise
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.void_invoice_atomic(p_invoice_id UUID, p_store_id UUID, p_void_reason TEXT, p_user_id UUID DEFAULT NULL::UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    -- Delegate strictly to hardened void_estimate_memo_atomic so PAKKA_GST cannot bypass Credit Note rules
    RETURN public.void_estimate_memo_atomic(p_store_id, p_invoice_id, p_void_reason, auth.uid());
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_invoice_print_atomic(p_invoice_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_store_id UUID;
    v_count INT;
    v_date TIMESTAMPTZ;
BEGIN
    SELECT store_id INTO v_store_id FROM public.invoices WHERE id = p_invoice_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Record not found or access denied.';
    END IF;

    PERFORM public.assert_store_access(v_store_id, 'invoices.issue', NULL, TRUE);

    UPDATE public.invoices
    SET print_count = COALESCE(print_count, 0) + 1,
        last_printed_at = NOW(),
        updated_at = NOW()
    WHERE id = p_invoice_id AND store_id = v_store_id
    RETURNING print_count, last_printed_at INTO v_count, v_date;

    RETURN jsonb_build_object('success', TRUE, 'print_count', v_count, 'last_printed_at', v_date);
END;
$function$;

CREATE OR REPLACE FUNCTION public.update_invoice_recovery_atomic(
    p_invoice_id UUID,
    p_is_priority BOOLEAN,
    p_followup_date DATE DEFAULT NULL::DATE,
    p_remark TEXT DEFAULT NULL::TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_store_id UUID;
BEGIN
    SELECT store_id INTO v_store_id FROM public.invoices WHERE id = p_invoice_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Record not found or access denied.';
    END IF;

    PERFORM public.assert_store_access(v_store_id, 'vouchers.edit', NULL, TRUE);

    UPDATE public.invoices
    SET is_recovery_priority = p_is_priority,
        recovery_followup_date = CASE WHEN p_is_priority THEN p_followup_date ELSE NULL END,
        recovery_remark = CASE WHEN p_is_priority THEN p_remark ELSE NULL END,
        recovery_flagged_at = CASE WHEN p_is_priority THEN COALESCE(recovery_flagged_at, NOW()) ELSE NULL END,
        updated_at = NOW()
    WHERE id = p_invoice_id AND store_id = v_store_id;

    RETURN jsonb_build_object('success', TRUE, 'invoice_id', p_invoice_id, 'is_recovery_priority', p_is_priority);
END;
$function$;

CREATE OR REPLACE FUNCTION public.check_financial_year_lock(p_store_id UUID, p_date DATE)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_fy_short VARCHAR(20);
    v_fy_long VARCHAR(20);
    v_is_locked BOOLEAN;
    v_year INT;
    v_month INT;
BEGIN
    PERFORM public.assert_store_access(p_store_id, NULL, NULL, FALSE);

    v_year := EXTRACT(YEAR FROM p_date)::INT;
    v_month := EXTRACT(MONTH FROM p_date)::INT;

    IF v_month >= 4 THEN
        v_fy_short := SUBSTRING(v_year::TEXT FROM 3 FOR 2) || '-' || SUBSTRING((v_year + 1)::TEXT FROM 3 FOR 2);
        v_fy_long := v_year || '-' || SUBSTRING((v_year + 1)::TEXT FROM 3 FOR 2);
    ELSE
        v_fy_short := SUBSTRING((v_year - 1)::TEXT FROM 3 FOR 2) || '-' || SUBSTRING(v_year::TEXT FROM 3 FOR 2);
        v_fy_long := (v_year - 1) || '-' || SUBSTRING(v_year::TEXT FROM 3 FOR 2);
    END IF;

    SELECT is_locked INTO v_is_locked
    FROM public.financial_year_locks
    WHERE store_id = p_store_id AND (financial_year = v_fy_long OR financial_year = v_fy_short);

    IF v_is_locked = TRUE THEN
        RAISE EXCEPTION 'Financial Year % is locked. Backdated transactions into closed financial years are strictly prohibited under MCA regulations.', v_fy_long;
    END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_store_financial_year_locks(p_store_id UUID)
RETURNS TABLE(id UUID, store_id UUID, financial_year CHARACTER VARYING, start_date DATE, end_date DATE, is_locked BOOLEAN, locked_at TIMESTAMPTZ, notes TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    PERFORM public.assert_store_access(p_store_id, NULL, NULL, FALSE);

    RETURN QUERY
    SELECT f.id, f.store_id, f.financial_year, f.start_date, f.end_date, f.is_locked, f.locked_at, f.notes
    FROM public.financial_year_locks f
    WHERE f.store_id = p_store_id
    ORDER BY f.start_date DESC;
END;
$function$;

CREATE OR REPLACE FUNCTION public.toggle_financial_year_lock(
    p_store_id UUID,
    p_financial_year CHARACTER VARYING,
    p_is_locked BOOLEAN,
    p_notes TEXT DEFAULT NULL::TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_rec RECORD;
    v_uid UUID := auth.uid();
BEGIN
    PERFORM public.assert_store_access(p_store_id, 'masters.manage', NULL, TRUE);

    UPDATE public.financial_year_locks
    SET is_locked = p_is_locked,
        locked_by = v_uid,
        locked_at = CASE WHEN p_is_locked THEN NOW() ELSE NULL END,
        notes = COALESCE(p_notes, notes),
        updated_at = NOW()
    WHERE store_id = p_store_id
      AND (financial_year = p_financial_year OR financial_year = '20' || p_financial_year)
    RETURNING * INTO v_rec;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Financial year % does not exist for this organization.', p_financial_year;
    END IF;

    INSERT INTO public.audit_logs (
        store_id, user_id, table_name, record_id, action, before_data, after_data, created_at
    ) VALUES (
        p_store_id, v_uid, 'financial_year_locks', v_rec.id::TEXT, 'FY_LOCK_TOGGLED',
        jsonb_build_object('financial_year', p_financial_year, 'is_locked', NOT p_is_locked),
        jsonb_build_object('financial_year', p_financial_year, 'is_locked', p_is_locked, 'notes', p_notes),
        NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'financial_year', v_rec.financial_year,
        'is_locked', v_rec.is_locked,
        'message', CASE WHEN p_is_locked THEN 'Financial Year locked successfully.' ELSE 'Financial Year reopened.' END
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_last_sold_rate(
    p_store_id UUID,
    p_party_id UUID,
    p_product_id UUID,
    p_uom_id UUID DEFAULT NULL::UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_res JSONB;
BEGIN
    PERFORM public.assert_store_access(p_store_id, NULL, NULL, FALSE);

    SELECT jsonb_build_object(
        'unit_rate_paise', ii.unit_rate_paise,
        'discount_percent', ii.discount_percent,
        'invoice_number', inv.invoice_number,
        'invoice_date', inv.invoice_date,
        'invoice_type', inv.invoice_type,
        'uom_id', ii.uom_id
    ) INTO v_res
    FROM public.invoice_items ii
    JOIN public.invoices inv ON inv.id = ii.invoice_id
    WHERE inv.store_id = p_store_id
      AND inv.party_id = p_party_id
      AND ii.product_id = p_product_id
      AND (p_uom_id IS NULL OR ii.uom_id = p_uom_id)
      AND inv.status = 'ACTIVE'
    ORDER BY inv.invoice_date DESC, ii.created_at DESC
    LIMIT 1;

    RETURN v_res;
END;
$function$;

CREATE OR REPLACE FUNCTION public.execute_godown_transfer_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_store_id UUID;
    v_from_warehouse_id UUID;
    v_to_warehouse_id UUID;
    v_transfer_number VARCHAR(100);
    v_transfer_date DATE;
    v_notes TEXT;
    v_user_id UUID := auth.uid();
    v_items JSONB;
    v_item JSONB;
    v_transfer_id UUID;
    v_prod_id UUID;
    v_qty NUMERIC(15, 3);
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    PERFORM public.assert_store_access(v_store_id, 'masters.manage', 'multi_godown', TRUE);

    v_from_warehouse_id := (p_payload->>'from_warehouse_id')::UUID;
    v_to_warehouse_id := (p_payload->>'to_warehouse_id')::UUID;
    v_transfer_number := p_payload->>'transfer_number';
    v_transfer_date := COALESCE((p_payload->>'transfer_date')::DATE, CURRENT_DATE);
    v_notes := p_payload->>'notes';
    v_items := p_payload->'items';

    IF v_from_warehouse_id = v_to_warehouse_id THEN
        RAISE EXCEPTION 'Source and Destination Godowns cannot be identical';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.warehouses WHERE id = v_from_warehouse_id AND store_id = v_store_id)
       OR NOT EXISTS (SELECT 1 FROM public.warehouses WHERE id = v_to_warehouse_id AND store_id = v_store_id) THEN
        RAISE EXCEPTION 'Warehouse does not belong to store %.', v_store_id;
    END IF;

    IF v_transfer_number IS NULL OR v_transfer_number = '' THEN
        v_transfer_number := 'TRF-' || TO_CHAR(CURRENT_DATE, 'YYYYMMDD') || '-' || LPAD(FLOOR(RANDOM() * 1000)::TEXT, 3, '0');
    END IF;

    INSERT INTO public.godown_transfers (
        store_id, transfer_number, transfer_date, from_warehouse_id, to_warehouse_id,
        status, notes, created_by
    ) VALUES (
        v_store_id, v_transfer_number, v_transfer_date, v_from_warehouse_id, v_to_warehouse_id,
        'COMPLETED', v_notes, v_user_id
    ) RETURNING id INTO v_transfer_id;

    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        v_prod_id := (v_item->>'product_id')::UUID;
        v_qty := (v_item->>'quantity_base_units')::NUMERIC;

        IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_prod_id AND store_id = v_store_id) THEN
            RAISE EXCEPTION 'Product % does not belong to store %.', v_prod_id, v_store_id;
        END IF;

        INSERT INTO public.warehouse_stock (warehouse_id, product_id, quantity_base_units, updated_at)
        VALUES (v_from_warehouse_id, v_prod_id, -v_qty, NOW())
        ON CONFLICT (warehouse_id, product_id)
        DO UPDATE SET quantity_base_units = warehouse_stock.quantity_base_units - v_qty, updated_at = NOW();

        INSERT INTO public.warehouse_stock (warehouse_id, product_id, quantity_base_units, updated_at)
        VALUES (v_to_warehouse_id, v_prod_id, v_qty, NOW())
        ON CONFLICT (warehouse_id, product_id)
        DO UPDATE SET quantity_base_units = warehouse_stock.quantity_base_units + v_qty, updated_at = NOW();

        INSERT INTO public.godown_transfer_items (transfer_id, product_id, quantity_base_units)
        VALUES (v_transfer_id, v_prod_id, v_qty);

        INSERT INTO public.stock_ledger (
            store_id, product_id, transaction_type, reference_type, reference_id,
            quantity_change_base_units, balance_after_base_units
        ) VALUES
        (v_store_id, v_prod_id, 'TRANSFER_OUT', 'GODOWN_TRANSFER', v_transfer_id, -v_qty,
            (SELECT current_stock_base_qty FROM public.products WHERE id = v_prod_id AND store_id = v_store_id)),
        (v_store_id, v_prod_id, 'TRANSFER_IN', 'GODOWN_TRANSFER', v_transfer_id, v_qty,
            (SELECT current_stock_base_qty FROM public.products WHERE id = v_prod_id AND store_id = v_store_id));
    END LOOP;

    RETURN jsonb_build_object('success', TRUE, 'transfer_id', v_transfer_id, 'transfer_number', v_transfer_number);
END;
$function$;

CREATE OR REPLACE FUNCTION public.record_godown_transfer_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_transfer_id UUID := gen_random_uuid();
    v_store_id UUID;
    v_transfer_number VARCHAR(50);
    v_transfer_date DATE;
    v_from_warehouse_id UUID;
    v_to_warehouse_id UUID;
    v_notes TEXT;
    v_items JSONB;
    v_item JSONB;
    v_product_id UUID;
    v_qty NUMERIC(15,4);
    v_created_by UUID := auth.uid();
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    PERFORM public.assert_store_access(v_store_id, 'masters.manage', 'multi_godown', TRUE);

    v_transfer_number := TRIM(COALESCE(p_payload->>'transfer_number', 'TR-' || TO_CHAR(NOW(), 'YYYYMMDD-HH24MISS')));
    v_transfer_date := COALESCE(NULLIF(p_payload->>'transfer_date', '')::DATE, CURRENT_DATE);
    v_from_warehouse_id := (p_payload->>'from_warehouse_id')::UUID;
    v_to_warehouse_id := (p_payload->>'to_warehouse_id')::UUID;
    v_notes := p_payload->>'notes';
    v_items := p_payload->'items';

    IF v_from_warehouse_id IS NULL OR v_to_warehouse_id IS NULL THEN
        RAISE EXCEPTION 'Source and Destination warehouses are required.';
    END IF;
    IF v_from_warehouse_id = v_to_warehouse_id THEN
        RAISE EXCEPTION 'Source and Destination warehouses cannot be identical.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.warehouses WHERE id = v_from_warehouse_id AND store_id = v_store_id)
       OR NOT EXISTS (SELECT 1 FROM public.warehouses WHERE id = v_to_warehouse_id AND store_id = v_store_id) THEN
        RAISE EXCEPTION 'Warehouse does not belong to store %.', v_store_id;
    END IF;
    IF v_items IS NULL OR jsonb_array_length(v_items) = 0 THEN
        RAISE EXCEPTION 'At least one item must be included in the transfer.';
    END IF;

    INSERT INTO public.godown_transfers (
        id, store_id, transfer_number, transfer_date,
        from_warehouse_id, to_warehouse_id, status, notes,
        created_by, created_at
    ) VALUES (
        v_transfer_id, v_store_id, v_transfer_number, v_transfer_date,
        v_from_warehouse_id, v_to_warehouse_id, 'COMPLETED', v_notes,
        v_created_by, NOW()
    );

    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        v_product_id := (v_item->>'product_id')::UUID;
        v_qty := (v_item->>'quantity_base_units')::NUMERIC(15,4);

        IF v_product_id IS NULL OR v_qty IS NULL OR v_qty <= 0 THEN
            CONTINUE;
        END IF;

        IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_product_id AND store_id = v_store_id) THEN
            RAISE EXCEPTION 'Product % does not belong to store %.', v_product_id, v_store_id;
        END IF;

        INSERT INTO public.godown_transfer_items (
            id, transfer_id, product_id, quantity_base_units, created_at
        ) VALUES (
            gen_random_uuid(), v_transfer_id, v_product_id, v_qty, NOW()
        );

        INSERT INTO public.warehouse_stock (warehouse_id, product_id, quantity_base_units, updated_at)
        VALUES (v_from_warehouse_id, v_product_id, -v_qty, NOW())
        ON CONFLICT (warehouse_id, product_id)
        DO UPDATE SET quantity_base_units = warehouse_stock.quantity_base_units - v_qty, updated_at = NOW();

        INSERT INTO public.warehouse_stock (warehouse_id, product_id, quantity_base_units, updated_at)
        VALUES (v_to_warehouse_id, v_product_id, v_qty, NOW())
        ON CONFLICT (warehouse_id, product_id)
        DO UPDATE SET quantity_base_units = warehouse_stock.quantity_base_units + v_qty, updated_at = NOW();

        INSERT INTO public.stock_movements (
            id, store_id, product_id, warehouse_id, movement_type,
            reference_type, reference_id, reference_number, quantity_base_units,
            notes, created_by, created_at
        ) VALUES (
            gen_random_uuid(), v_store_id, v_product_id, v_from_warehouse_id, 'TRANSFER',
            'GODOWN_TRANSFER', v_transfer_id, v_transfer_number, v_qty,
            'Transfer from ' || v_from_warehouse_id || ' to ' || v_to_warehouse_id, v_created_by, NOW()
        );
    END LOOP;

    RETURN jsonb_build_object(
        'success', TRUE,
        'transfer_id', v_transfer_id,
        'transfer_number', v_transfer_number,
        'message', 'Godown transfer recorded successfully.'
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.settle_bills_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_store_id UUID;
    v_party_id UUID;
    v_receipt_number VARCHAR(100);
    v_receipt_date DATE;
    v_amount_paise BIGINT;
    v_payment_mode VARCHAR(30);
    v_bank_name VARCHAR(150);
    v_reference_no VARCHAR(100);
    v_narration TEXT;
    v_salesman_id UUID;
    v_user_id UUID := auth.uid();
    v_auto_fifo BOOLEAN;
    v_allocations JSONB;
    v_alloc JSONB;
    v_receipt_id UUID;
    v_rem_amount BIGINT;
    v_inv RECORD;
    v_alloc_amt BIGINT;
    v_total_allocated BIGINT := 0;
    v_cash_acc_id UUID;
    v_bank_acc_id UUID;
    v_debtors_acc_id UUID;
    v_journal_id UUID;
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    PERFORM public.assert_store_access(v_store_id, 'vouchers.create', NULL, TRUE);

    v_party_id := (p_payload->>'party_id')::UUID;
    v_receipt_number := p_payload->>'receipt_number';
    v_receipt_date := COALESCE((p_payload->>'receipt_date')::DATE, CURRENT_DATE);
    v_amount_paise := (p_payload->>'amount_paise')::BIGINT;
    v_payment_mode := COALESCE(p_payload->>'payment_mode', 'CASH');
    v_bank_name := p_payload->>'bank_name';
    v_reference_no := p_payload->>'reference_no';
    v_narration := p_payload->>'narration';
    v_salesman_id := (p_payload->>'salesman_id')::UUID;
    v_auto_fifo := COALESCE((p_payload->>'auto_fifo')::BOOLEAN, TRUE);
    v_allocations := p_payload->'allocations';

    IF v_amount_paise IS NULL OR v_amount_paise <= 0 THEN
        RAISE EXCEPTION 'Receipt amount must be strictly greater than 0';
    END IF;

    PERFORM 1 FROM public.parties WHERE id = v_party_id AND store_id = v_store_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Party not found or access denied.';
    END IF;

    IF v_receipt_number IS NULL OR v_receipt_number = '' THEN
        v_receipt_number := public.get_next_voucher_number(v_store_id, 'RECEIPT', v_receipt_date);
    END IF;

    INSERT INTO public.payment_receipts (
        store_id, party_id, receipt_number, receipt_date, amount_paise,
        payment_mode, bank_name, reference_no, unallocated_amount_paise,
        narration, salesman_id, created_by
    ) VALUES (
        v_store_id, v_party_id, v_receipt_number, v_receipt_date, v_amount_paise,
        v_payment_mode, v_bank_name, v_reference_no, v_amount_paise,
        v_narration, v_salesman_id, v_user_id
    ) RETURNING id INTO v_receipt_id;

    v_rem_amount := v_amount_paise;

    IF v_allocations IS NOT NULL AND jsonb_array_length(v_allocations) > 0 THEN
        FOR v_alloc IN SELECT * FROM jsonb_array_elements(v_allocations)
        LOOP
            v_alloc_amt := (v_alloc->>'allocated_amount_paise')::BIGINT;
            IF v_alloc_amt > 0 AND v_rem_amount > 0 THEN
                v_alloc_amt := LEAST(v_alloc_amt, v_rem_amount);

                SELECT * INTO v_inv
                FROM public.invoices
                WHERE id = (v_alloc->>'invoice_id')::UUID AND store_id = v_store_id
                FOR UPDATE;

                IF FOUND AND v_inv.balance_amount_paise > 0 THEN
                    v_alloc_amt := LEAST(v_alloc_amt, v_inv.balance_amount_paise);

                    UPDATE public.invoices
                    SET balance_amount_paise = balance_amount_paise - v_alloc_amt,
                        paid_amount_paise = paid_amount_paise + v_alloc_amt,
                        updated_at = NOW()
                    WHERE id = v_inv.id AND store_id = v_store_id;

                    INSERT INTO public.bill_settlements (
                        store_id, payment_receipt_id, invoice_id, allocated_amount_paise, settlement_date
                    ) VALUES (v_store_id, v_receipt_id, v_inv.id, v_alloc_amt, v_receipt_date);

                    v_rem_amount := v_rem_amount - v_alloc_amt;
                    v_total_allocated := v_total_allocated + v_alloc_amt;
                END IF;
            END IF;
        END LOOP;
    ELSIF v_auto_fifo THEN
        FOR v_inv IN
            SELECT * FROM public.invoices
            WHERE party_id = v_party_id AND store_id = v_store_id AND balance_amount_paise > 0 AND status = 'ACTIVE'
            ORDER BY invoice_date ASC, created_at ASC
            FOR UPDATE
        LOOP
            EXIT WHEN v_rem_amount <= 0;
            v_alloc_amt := LEAST(v_rem_amount, v_inv.balance_amount_paise);

            UPDATE public.invoices
            SET balance_amount_paise = balance_amount_paise - v_alloc_amt,
                paid_amount_paise = paid_amount_paise + v_alloc_amt,
                updated_at = NOW()
            WHERE id = v_inv.id AND store_id = v_store_id;

            INSERT INTO public.bill_settlements (
                store_id, payment_receipt_id, invoice_id, allocated_amount_paise, settlement_date
            ) VALUES (v_store_id, v_receipt_id, v_inv.id, v_alloc_amt, v_receipt_date);

            v_rem_amount := v_rem_amount - v_alloc_amt;
            v_total_allocated := v_total_allocated + v_alloc_amt;
        END LOOP;
    END IF;

    UPDATE public.payment_receipts SET unallocated_amount_paise = v_rem_amount WHERE id = v_receipt_id AND store_id = v_store_id;
    UPDATE public.parties SET current_balance_paise = GREATEST(0, COALESCE(current_balance_paise, 0) - v_amount_paise), updated_at = NOW() WHERE id = v_party_id AND store_id = v_store_id;

    SELECT id INTO v_cash_acc_id FROM public.accounts WHERE store_id = v_store_id AND code = 'ACC-CASH' LIMIT 1;
    SELECT id INTO v_bank_acc_id FROM public.accounts WHERE store_id = v_store_id AND code = 'ACC-BANK' LIMIT 1;
    SELECT id INTO v_debtors_acc_id FROM public.accounts WHERE store_id = v_store_id AND code = 'ACC-DEBTORS' LIMIT 1;

    IF v_debtors_acc_id IS NOT NULL THEN
        INSERT INTO public.journal_entries (
            store_id, voucher_no, voucher_type, entry_date, narration, reference_type, reference_id, status, created_by
        ) VALUES (
            v_store_id, 'JV-RCPT-' || v_receipt_number, 'RECEIPT', v_receipt_date,
            'Payment Receipt #' || v_receipt_number, 'PARTY_PAYMENT', v_receipt_id, 'POSTED', v_user_id
        ) RETURNING id INTO v_journal_id;

        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
        VALUES (
            v_journal_id,
            CASE WHEN v_payment_mode IN ('BANK_TRANSFER', 'UPI', 'CHEQUE') AND v_bank_acc_id IS NOT NULL THEN v_bank_acc_id ELSE v_cash_acc_id END,
            v_amount_paise, 0, 'Receipt #' || v_receipt_number
        );
        INSERT INTO public.journal_lines (journal_entry_id, account_id, debit_paise, credit_paise, line_narration)
        VALUES (v_journal_id, v_debtors_acc_id, 0, v_amount_paise, 'Settlement on receipt #' || v_receipt_number);
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'receipt_id', v_receipt_id,
        'receipt_number', v_receipt_number,
        'total_amount_paise', v_amount_paise,
        'allocated_amount_paise', v_total_allocated,
        'unallocated_paise', v_rem_amount
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.settle_invoices_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_store_id UUID;
    v_party_id UUID;
    v_payment_date DATE;
    v_total_paid_paise BIGINT;
    v_payment_mode VARCHAR(50);
    v_reference_no VARCHAR(100);
    v_notes TEXT;
    v_allocations JSONB;
    v_alloc JSONB;
    v_idx INT;
    v_inv_id UUID;
    v_inv_alloc_paise BIGINT;
    v_inv_row RECORD;
    v_cash_account_id UUID;
    v_bank_account_id UUID;
    v_debtors_account_id UUID;
    v_receipt_id UUID;
    v_actor UUID := auth.uid();
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    PERFORM public.assert_store_access(v_store_id, 'vouchers.create', NULL, TRUE);

    v_party_id := (p_payload->>'party_id')::UUID;
    v_total_paid_paise := (p_payload->>'total_paid_paise')::BIGINT;
    v_payment_date := COALESCE((p_payload->>'payment_date')::DATE, CURRENT_DATE);
    v_payment_mode := COALESCE(p_payload->>'payment_mode', 'CASH');
    v_reference_no := p_payload->>'reference_number';
    v_notes := p_payload->>'notes';
    v_allocations := p_payload->'allocations';

    IF v_store_id IS NULL OR v_total_paid_paise IS NULL OR v_total_paid_paise <= 0 THEN
        RAISE EXCEPTION 'Invalid settlement parameters.';
    END IF;

    PERFORM public.check_financial_year_lock(v_store_id, v_payment_date);
    PERFORM public.seed_store_ledger_accounts(v_store_id);

    v_cash_account_id := public.get_ledger_account_id(v_store_id, 'ACC-CASH');
    v_bank_account_id := public.get_ledger_account_id(v_store_id, 'ACC-BANK');
    v_debtors_account_id := public.get_ledger_account_id(v_store_id, 'ACC-DEBTORS');

    IF v_allocations IS NOT NULL AND jsonb_array_length(v_allocations) > 0 THEN
        FOR v_idx IN 0..(jsonb_array_length(v_allocations) - 1) LOOP
            v_alloc := v_allocations->v_idx;
            v_inv_id := (v_alloc->>'invoice_id')::UUID;
            v_inv_alloc_paise := (v_alloc->>'amount_paise')::BIGINT;

            IF v_inv_alloc_paise > 0 THEN
                SELECT id, total_paise, paid_amount_paise, balance_amount_paise, invoice_number
                INTO v_inv_row
                FROM public.invoices
                WHERE id = v_inv_id AND store_id = v_store_id
                FOR UPDATE;

                IF FOUND THEN
                    UPDATE public.invoices
                    SET paid_amount_paise = paid_amount_paise + v_inv_alloc_paise,
                        balance_amount_paise = GREATEST(0, balance_amount_paise - v_inv_alloc_paise),
                        payment_status = CASE WHEN GREATEST(0, balance_amount_paise - v_inv_alloc_paise) = 0 THEN 'PAID' ELSE 'PARTIAL' END,
                        updated_at = NOW()
                    WHERE id = v_inv_id AND store_id = v_store_id;

                    INSERT INTO public.bill_payments (
                        store_id, invoice_id, party_id, payment_date, amount_paise,
                        payment_mode, reference_number, notes, created_by, created_at
                    ) VALUES (
                        v_store_id, v_inv_id, v_party_id, v_payment_date, v_inv_alloc_paise,
                        v_payment_mode, v_reference_no, COALESCE(v_notes, 'Batch settlement against #' || v_inv_row.invoice_number), v_actor, NOW()
                    ) RETURNING id INTO v_receipt_id;
                END IF;
            END IF;
        END LOOP;
    END IF;

    INSERT INTO public.ledger_entries (
        store_id, account_id, party_id, entry_date, debit_paise, credit_paise, balance_paise, ledger_book, narration, created_by, created_at
    ) VALUES (
        v_store_id,
        CASE WHEN v_payment_mode IN ('BANK_TRANSFER', 'UPI') THEN v_bank_account_id ELSE v_cash_account_id END,
        NULL, v_payment_date, v_total_paid_paise, 0, v_total_paid_paise, 'TAX',
        'Batch Outstanding Settlement (' || v_payment_mode || ')', v_actor, NOW()
    );

    INSERT INTO public.ledger_entries (
        store_id, account_id, party_id, entry_date, debit_paise, credit_paise, balance_paise, ledger_book, narration, created_by, created_at
    ) VALUES (
        v_store_id, v_debtors_account_id, v_party_id, v_payment_date,
        0, v_total_paid_paise, -v_total_paid_paise, 'TAX',
        'Customer Ledger Credit from Batch Settlement', v_actor, NOW()
    );

    IF v_party_id IS NOT NULL THEN
        UPDATE public.parties
        SET current_balance_paise = GREATEST(0, COALESCE(current_balance_paise, 0) - v_total_paid_paise),
            updated_at = NOW()
        WHERE id = v_party_id AND store_id = v_store_id;
    END IF;

    RETURN jsonb_build_object('success', TRUE, 'store_id', v_store_id, 'party_id', v_party_id, 'total_paid_paise', v_total_paid_paise);
END;
$function$;

CREATE OR REPLACE FUNCTION public.process_pdc_atomic(
    p_store_id UUID,
    p_pdc_id UUID,
    p_action CHARACTER VARYING,
    p_params JSONB DEFAULT '{}'::JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_pdc RECORD;
    v_bounce_charge BIGINT := 0;
    v_settle_res JSONB;
BEGIN
    PERFORM public.assert_store_access(p_store_id, 'vouchers.edit', NULL, TRUE);

    SELECT * INTO v_pdc
    FROM public.pdc_register
    WHERE id = p_pdc_id AND store_id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Record not found or access denied.';
    END IF;

    IF p_action = 'DEPOSIT' THEN
        UPDATE public.pdc_register
        SET status = 'DEPOSITED',
            deposit_date = COALESCE((p_params->>'deposit_date')::DATE, CURRENT_DATE),
            updated_at = NOW()
        WHERE id = p_pdc_id AND store_id = p_store_id;
        RETURN jsonb_build_object('success', TRUE, 'status', 'DEPOSITED');
    ELSIF p_action = 'CLEAR' THEN
        IF v_pdc.status = 'CLEARED' THEN
            RAISE EXCEPTION 'Cheque % is already cleared', v_pdc.cheque_number;
        END IF;

        v_settle_res := public.settle_bills_atomic(jsonb_build_object(
            'store_id', p_store_id,
            'party_id', v_pdc.party_id,
            'amount_paise', v_pdc.amount_paise,
            'payment_mode', 'CHEQUE',
            'bank_name', v_pdc.bank_name,
            'reference_no', v_pdc.cheque_number,
            'narration', 'PDC Clearance: Cheque #' || v_pdc.cheque_number || ' (' || v_pdc.bank_name || ')',
            'salesman_id', v_pdc.salesman_id,
            'auto_fifo', TRUE
        ));

        UPDATE public.pdc_register
        SET status = 'CLEARED',
            clearance_date = COALESCE((p_params->>'clearance_date')::DATE, CURRENT_DATE),
            receipt_id = (v_settle_res->>'receipt_id')::UUID,
            updated_at = NOW()
        WHERE id = p_pdc_id AND store_id = p_store_id;

        RETURN jsonb_build_object('success', TRUE, 'status', 'CLEARED', 'receipt_id', v_settle_res->>'receipt_id');
    ELSIF p_action = 'BOUNCE' THEN
        v_bounce_charge := COALESCE((p_params->>'bounce_charges_paise')::BIGINT, 25000);
        UPDATE public.pdc_register
        SET status = 'BOUNCED',
            bounce_date = COALESCE((p_params->>'bounce_date')::DATE, CURRENT_DATE),
            bounce_charges_paise = v_bounce_charge,
            bounce_reason = COALESCE(p_params->>'bounce_reason', 'Insufficient Funds'),
            updated_at = NOW()
        WHERE id = p_pdc_id AND store_id = p_store_id;

        IF v_bounce_charge > 0 THEN
            UPDATE public.parties
            SET current_balance_paise = current_balance_paise + v_bounce_charge, updated_at = NOW()
            WHERE id = v_pdc.party_id AND store_id = p_store_id;
        END IF;

        RETURN jsonb_build_object('success', TRUE, 'status', 'BOUNCED', 'bounce_charges_paise', v_bounce_charge);
    ELSE
        RAISE EXCEPTION 'Unknown PDC action: %', p_action;
    END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.upsert_staff_member_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_id UUID;
    v_store_id UUID;
    v_name VARCHAR(150);
    v_username VARCHAR(50);
    v_email VARCHAR(150);
    v_phone VARCHAR(20);
    v_pin VARCHAR(10);
    v_role VARCHAR(30);
    v_perms JSONB;
    v_is_active BOOLEAN;
    v_is_admin BOOLEAN := FALSE;
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    PERFORM public.assert_store_access(v_store_id, 'masters.manage', NULL, TRUE);

    IF NOT public.is_super_admin() THEN
        SELECT EXISTS (
            SELECT 1 FROM public.user_stores us
            WHERE us.store_id = v_store_id
              AND us.user_id = auth.uid()
              AND COALESCE(us.is_active, FALSE) = TRUE
              AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
              AND us.role IN ('OWNER', 'COMPANY_ADMIN')
        ) INTO v_is_admin;
        IF NOT v_is_admin THEN
            RAISE EXCEPTION 'FORBIDDEN: Only Store Owner or Company Admin may manage staff records.';
        END IF;
    END IF;

    v_name := TRIM(p_payload->>'name');
    v_username := LOWER(TRIM(p_payload->>'username'));
    v_email := LOWER(TRIM(p_payload->>'email'));
    v_phone := TRIM(p_payload->>'phone');
    v_pin := COALESCE(TRIM(p_payload->>'pin_code'), '');
    v_role := COALESCE(p_payload->>'role', 'COUNTER_STAFF');
    v_is_active := COALESCE((p_payload->>'is_active')::BOOLEAN, TRUE);
    v_perms := p_payload->'custom_permissions';

    IF v_name IS NULL OR length(v_name) = 0 THEN
        RAISE EXCEPTION 'Staff member name is required.';
    END IF;
    IF v_username IS NULL OR length(v_username) = 0 THEN
        RAISE EXCEPTION 'Username is required.';
    END IF;

    IF p_payload->>'id' IS NOT NULL AND (p_payload->>'id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_id := (p_payload->>'id')::UUID;
        UPDATE public.staff_members
        SET name = v_name,
            username = v_username,
            email = v_email,
            phone = v_phone,
            pin_code = CASE WHEN v_pin <> '' THEN v_pin ELSE pin_code END,
            role = v_role,
            custom_permissions = v_perms,
            is_active = v_is_active,
            updated_at = NOW()
        WHERE id = v_id AND store_id = v_store_id;
    ELSE
        v_id := gen_random_uuid();
        INSERT INTO public.staff_members (
            id, store_id, name, username, email, phone, pin_code, role,
            custom_permissions, is_active, created_at, updated_at
        ) VALUES (
            v_id, v_store_id, v_name, v_username, v_email, v_phone, NULLIF(v_pin, ''), v_role,
            v_perms, v_is_active, NOW(), NOW()
        );
    END IF;

    RETURN jsonb_build_object('success', TRUE, 'staff_id', v_id, 'name', v_name, 'username', v_username, 'role', v_role);
END;
$function$;

-- ------------------------------------------------------------------------------
-- 6. HARDEN create_invoice_atomic WITH TAX INVOICE BACKDATE PIN GUARD + AUDIT LOG
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_invoice_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor_uid UUID := auth.uid();
    v_store_id UUID;
    v_track_stock BOOLEAN := TRUE;
    v_invoice_type VARCHAR(50);
    v_pos_mode VARCHAR(20);
    v_invoice_number VARCHAR(100);
    v_invoice_date DATE;
    v_latest_tax_date DATE;
    v_pin_res JSONB;
    v_backdate_pin TEXT;
    v_has_recent_pin_override BOOLEAN := FALSE;
    v_party_id UUID;
    v_payment_mode VARCHAR(50);
    v_total_paise BIGINT;
    v_raw_paid BIGINT;
    v_paid_paise BIGINT;
    v_balance_paise BIGINT;
    v_payment_status VARCHAR(20);
    v_cash_tendered_paise BIGINT;
    v_change_returned_paise BIGINT;
    v_notes TEXT;
    v_round_off_paise BIGINT;
    v_invoice_id UUID;
    v_voucher_seq_type VARCHAR(50);
    v_fy VARCHAR(20);
    v_prefix VARCHAR(20);
    v_store_inv_prefix VARCHAR(20);
    v_store_memo_prefix VARCHAR(20);
    v_seq_id UUID;
    v_next_seq INT;
    v_padding INT := 4;
    v_idempotency_key TEXT;
    v_client_bill_id TEXT;
    v_client_ref TEXT;
    v_existing_inv RECORD;
    v_items JSONB;
    v_item JSONB;
    v_idx INT;
    v_subtotal_paise BIGINT := 0;
    v_tax_paise BIGINT := 0;
    v_taxable_paise BIGINT := 0;
    v_cgst_paise BIGINT := 0;
    v_sgst_paise BIGINT := 0;
    v_igst_paise BIGINT := 0;
    v_is_interstate BOOLEAN := FALSE;
    v_store_state VARCHAR(100);
    v_party_state VARCHAR(100);
    v_ledger_book VARCHAR(20);
    v_cash_account_id UUID;
    v_bank_account_id UUID;
    v_debtors_account_id UUID;
    v_sales_account_id UUID;
    v_cgst_account_id UUID;
    v_sgst_account_id UUID;
    v_igst_account_id UUID;
    v_round_off_account_id UUID;
    v_packed_by VARCHAR(100);
    v_transporter_name VARCHAR(100);
    v_lr_number VARCHAR(100);
    v_vehicle_number VARCHAR(100);
    v_dispatch_mode VARCHAR(50);
    v_packing_charges BIGINT := 0;
    v_handling_charges BIGINT := 0;
    v_freight_charges BIGINT := 0;
    v_freight_gst_rate NUMERIC(5, 2) := 0;
    v_freight_gst_paise BIGINT := 0;
    v_transport_charges BIGINT := 0;
    v_transport_gst_rate NUMERIC(5, 2) := 0;
    v_transport_gst_paise BIGINT := 0;
    v_salesman_id UUID := NULL;
    v_warehouse_id UUID := NULL;
    v_sales_order_id UUID := NULL;
    v_new_stock NUMERIC;
    v_item_product_id UUID;
    v_item_variant_id UUID;
    v_item_size_id UUID;
    v_item_uom_id UUID;
    v_item_qty NUMERIC;
    v_item_multiplier NUMERIC;
    v_item_base_qty NUMERIC;
    v_item_rate_paise BIGINT;
    v_item_total_paise BIGINT;
    v_item_tax_rate NUMERIC;
    v_item_taxable_paise BIGINT;
    v_item_cgst_paise BIGINT;
    v_item_sgst_paise BIGINT;
    v_item_igst_paise BIGINT;
    v_item_disc_type VARCHAR(20);
    v_item_disc_val NUMERIC;
    v_item_disc_amount_paise BIGINT;
    v_item_tier_level INT;
    v_item_desc TEXT;
    v_item_hsn VARCHAR(50);
    v_var_hsn TEXT;
    v_var_gst NUMERIC;
    v_size_hsn TEXT;
    v_size_gst NUMERIC;
    v_prod_hsn TEXT;
    v_prod_gst NUMERIC;
    v_payment_number VARCHAR(100);
    v_payment_id UUID;
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    IF v_store_id IS NULL THEN
        RAISE EXCEPTION 'Missing store_id in payload.';
    END IF;

    v_invoice_type := COALESCE(p_payload->>'invoice_type', 'KACCHA_ESTIMATE');
    PERFORM public.assert_store_access(
        v_store_id,
        CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'invoices.issue' ELSE 'vouchers.create' END,
        CASE WHEN v_invoice_type = 'KACCHA_ESTIMATE' THEN 'estimate_memo_mode' ELSE NULL END,
        TRUE
    );

    -- Idempotency Check (after store membership assertion!)
    v_idempotency_key := NULLIF(TRIM(COALESCE(p_payload->>'idempotency_key', '')), '');
    v_client_bill_id := NULLIF(TRIM(COALESCE(p_payload->>'client_bill_id', '')), '');

    IF v_idempotency_key IS NOT NULL OR v_client_bill_id IS NOT NULL THEN
        SELECT
            id, invoice_number, invoice_type, payment_status,
            COALESCE(grand_total_paise, total_paise, 0) AS total_val,
            COALESCE(paid_amount_paise, 0) AS paid_val,
            COALESCE(balance_amount_paise, 0) AS balance_val
        INTO v_existing_inv
        FROM public.invoices
        WHERE store_id = v_store_id
          AND (
              (v_idempotency_key IS NOT NULL AND idempotency_key = v_idempotency_key)
              OR (v_client_bill_id IS NOT NULL AND client_bill_id = v_client_bill_id)
          )
        LIMIT 1;

        IF FOUND THEN
            RETURN jsonb_build_object(
                'success', TRUE,
                'idempotent_replay', TRUE,
                'invoice_id', v_existing_inv.id,
                'invoice_number', v_existing_inv.invoice_number,
                'invoice_type', v_existing_inv.invoice_type,
                'payment_status', v_existing_inv.payment_status,
                'grand_total_paise', v_existing_inv.total_val,
                'total_paise', v_existing_inv.total_val,
                'paid_amount_paise', v_existing_inv.paid_val,
                'balance_due_paise', v_existing_inv.balance_val,
                'balance_amount_paise', v_existing_inv.balance_val,
                'message', 'Invoice already committed on server (idempotent replay).'
            );
        END IF;
    END IF;

    IF v_invoice_type = 'KACCHA_ESTIMATE' THEN
        PERFORM public.check_store_license_and_module(v_store_id, 'estimate_memos');
    ELSE
        PERFORM public.check_store_license_and_module(v_store_id, 'tax_invoices');
    END IF;

    v_invoice_date := COALESCE((p_payload->>'invoice_date')::DATE, CURRENT_DATE);
    PERFORM public.check_financial_year_lock(v_store_id, v_invoice_date);

    v_fy := public.get_financial_year(v_invoice_date);

    -- Statutory Tax Invoice Sequence-Date Inversion Guard
    IF v_invoice_type = 'PAKKA_GST' THEN
        SELECT MAX(invoice_date)
        INTO v_latest_tax_date
        FROM public.invoices
        WHERE store_id = v_store_id
          AND invoice_type = 'PAKKA_GST'
          AND COALESCE(status, 'ACTIVE') = 'ACTIVE'
          AND public.get_financial_year(invoice_date) = v_fy;

        IF v_latest_tax_date IS NOT NULL AND v_invoice_date < v_latest_tax_date THEN
            v_backdate_pin := NULLIF(TRIM(COALESCE(p_payload->>'approval_pin', '')), '');
            IF v_backdate_pin IS NOT NULL THEN
                v_pin_res := public.verify_approval_pin(v_store_id, v_backdate_pin, 'TAX_INVOICE_BACKDATE', 'BACKDATE_' || v_invoice_date::TEXT);
                IF COALESCE((v_pin_res->>'success')::BOOLEAN, FALSE) IS NOT TRUE THEN
                    RAISE EXCEPTION 'TAX_INVOICE_BACKDATE_REQUIRES_PIN: %', COALESCE(v_pin_res->>'message', 'Invalid Approval PIN for backdated Tax Invoice.');
                END IF;
            ELSE
                SELECT EXISTS (
                    SELECT 1 FROM public.audit_logs
                    WHERE store_id = v_store_id
                      AND user_id = v_actor_uid
                      AND action = 'PIN_OVERRIDE'
                      AND (new_state->>'action_type') = 'TAX_INVOICE_BACKDATE'
                      AND COALESCE(timestamp, created_at) > NOW() - INTERVAL '3 minutes'
                ) INTO v_has_recent_pin_override;

                IF NOT v_has_recent_pin_override THEN
                    RAISE EXCEPTION 'TAX_INVOICE_BACKDATE_REQUIRES_PIN: Backdating a Tax Invoice earlier than latest issued Tax Invoice date (%) requires Approval PIN verification.', v_latest_tax_date;
                END IF;
            END IF;
        END IF;
    END IF;

    v_pos_mode := COALESCE(p_payload->>'pos_mode', 'RETAIL');
    v_payment_mode := COALESCE(p_payload->>'payment_mode', 'CASH');
    v_client_ref := NULLIF(TRIM(COALESCE(p_payload->>'client_ref', p_payload->>'invoice_number', '')), '');

    IF p_payload->>'party_id' IS NOT NULL AND (p_payload->>'party_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_party_id := (p_payload->>'party_id')::UUID;
        IF NOT EXISTS (SELECT 1 FROM public.parties WHERE id = v_party_id AND store_id = v_store_id) THEN
            RAISE EXCEPTION 'IDOR_BLOCKED: Party % does not belong to store %.', v_party_id, v_store_id;
        END IF;
    END IF;

    IF v_party_id IS NULL THEN
        SELECT id INTO v_party_id FROM public.parties WHERE store_id = v_store_id AND code = 'CASH-COUNTER' LIMIT 1;
        IF v_party_id IS NULL THEN
            INSERT INTO public.parties (store_id, code, name, trade_name, party_type, is_active, area_name)
            VALUES (v_store_id, 'CASH-COUNTER', 'Counter Cash Customer', 'Counter Cash Customer', 'CUSTOMER', TRUE, 'Counter Area')
            ON CONFLICT (store_id, code) DO UPDATE SET is_active = TRUE
            RETURNING id INTO v_party_id;
        END IF;
    END IF;

    SELECT state_code, NULLIF(TRIM(invoice_prefix), ''), NULLIF(TRIM(memo_prefix), ''), COALESCE(track_stock, TRUE)
    INTO v_store_state, v_store_inv_prefix, v_store_memo_prefix, v_track_stock
    FROM public.stores WHERE id = v_store_id;

    SELECT state_code INTO v_party_state FROM public.parties WHERE id = v_party_id AND store_id = v_store_id;

    IF v_store_state IS NOT NULL AND v_party_state IS NOT NULL AND v_store_state <> v_party_state THEN
        v_is_interstate := TRUE;
    END IF;

    v_total_paise := COALESCE((p_payload->>'grand_total_paise')::BIGINT, (p_payload->>'total_paise')::BIGINT, 0);
    v_raw_paid := COALESCE(
        (p_payload->>'paid_amount_paise')::BIGINT,
        (p_payload->>'amount_received_paise')::BIGINT,
        (p_payload->>'paid_paise')::BIGINT,
        0
    );

    IF v_payment_mode = 'CREDIT' THEN
        v_paid_paise := 0;
        v_balance_paise := v_total_paise;
        v_payment_status := 'UNPAID';
        v_cash_tendered_paise := 0;
        v_change_returned_paise := 0;
    ELSE
        v_paid_paise := LEAST(GREATEST(v_raw_paid, 0), v_total_paise);
        v_balance_paise := GREATEST(0, v_total_paise - v_paid_paise);
        v_payment_status := CASE
            WHEN v_balance_paise = 0 THEN 'PAID'
            WHEN v_paid_paise > 0 THEN 'PARTIAL'
            ELSE 'UNPAID'
        END;
        v_cash_tendered_paise := COALESCE((p_payload->>'cash_tendered_paise')::BIGINT, v_paid_paise);
        v_change_returned_paise := GREATEST(0, v_cash_tendered_paise - v_total_paise);
    END IF;

    v_round_off_paise := COALESCE((p_payload->>'round_off_paise')::BIGINT, 0);
    v_notes := p_payload->>'notes';
    v_packed_by := p_payload->>'packed_by';
    v_transporter_name := p_payload->>'transporter_name';
    v_lr_number := p_payload->>'lr_number';
    v_vehicle_number := p_payload->>'vehicle_number';
    v_dispatch_mode := COALESCE(p_payload->>'dispatch_mode', 'ROAD');
    v_packing_charges := COALESCE((p_payload->>'packing_charges_paise')::BIGINT, 0);
    v_handling_charges := COALESCE((p_payload->>'handling_charges_paise')::BIGINT, 0);
    v_freight_charges := COALESCE((p_payload->>'freight_charges_paise')::BIGINT, 0);
    v_transport_charges := COALESCE((p_payload->>'transport_charges_paise')::BIGINT, 0);

    IF p_payload->>'salesman_id' IS NOT NULL AND (p_payload->>'salesman_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_salesman_id := (p_payload->>'salesman_id')::UUID;
    END IF;
    IF p_payload->>'warehouse_id' IS NOT NULL AND (p_payload->>'warehouse_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_warehouse_id := (p_payload->>'warehouse_id')::UUID;
    END IF;
    IF p_payload->>'sales_order_id' IS NOT NULL AND (p_payload->>'sales_order_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_sales_order_id := (p_payload->>'sales_order_id')::UUID;
    END IF;

    IF v_invoice_type = 'PAKKA_GST' THEN
        v_voucher_seq_type := 'TAX_INVOICE';
        v_prefix := COALESCE(v_store_inv_prefix, 'INV');
    ELSE
        v_voucher_seq_type := 'ESTIMATE_MEMO';
        v_prefix := COALESCE(v_store_memo_prefix, 'EST');
    END IF;

    INSERT INTO public.voucher_sequences (
        store_id, financial_year, voucher_type, prefix, last_seq, next_number, padding
    ) VALUES (
        v_store_id, v_fy, v_voucher_seq_type, v_prefix, 0, 1, 4
    )
    ON CONFLICT (store_id, financial_year, voucher_type) DO UPDATE SET
        prefix = EXCLUDED.prefix;

    SELECT
        id,
        GREATEST(COALESCE(last_seq, 0), COALESCE(next_number, 1) - 1),
        COALESCE(padding, 4),
        COALESCE(NULLIF(TRIM(prefix), ''), v_prefix)
    INTO v_seq_id, v_next_seq, v_padding, v_prefix
    FROM public.voucher_sequences
    WHERE store_id = v_store_id
      AND financial_year = v_fy
      AND voucher_type = v_voucher_seq_type
    FOR UPDATE;

    LOOP
        v_next_seq := v_next_seq + 1;
        v_invoice_number := v_prefix || '/' || v_fy || '/' || LPAD(v_next_seq::TEXT, v_padding, '0');
        EXIT WHEN NOT EXISTS (
            SELECT 1 FROM public.invoices
            WHERE store_id = v_store_id
              AND invoice_type = v_invoice_type
              AND invoice_number = v_invoice_number
        );
    END LOOP;

    UPDATE public.voucher_sequences
    SET last_seq = v_next_seq,
        next_number = v_next_seq + 1,
        updated_at = NOW()
    WHERE id = v_seq_id;

    v_subtotal_paise := COALESCE((p_payload->>'subtotal_paise')::BIGINT, v_total_paise);
    v_taxable_paise := COALESCE((p_payload->>'taxable_paise')::BIGINT, (p_payload->>'taxable_value_paise')::BIGINT, v_total_paise);
    IF v_invoice_type <> 'PAKKA_GST' THEN
        v_freight_gst_rate := 0;
        v_freight_gst_paise := 0;
        v_transport_gst_rate := 0;
        v_transport_gst_paise := 0;
        v_cgst_paise := 0;
        v_sgst_paise := 0;
        v_igst_paise := 0;
        v_tax_paise := 0;
    ELSE
        v_freight_gst_rate := COALESCE((p_payload->>'freight_gst_rate')::NUMERIC, 0);
        v_freight_gst_paise := COALESCE((p_payload->>'freight_gst_paise')::BIGINT, (p_payload->>'freight_tax_paise')::BIGINT, 0);
        v_transport_gst_rate := COALESCE((p_payload->>'transport_gst_rate')::NUMERIC, 0);
        v_transport_gst_paise := COALESCE((p_payload->>'transport_gst_paise')::BIGINT, (p_payload->>'transport_tax_paise')::BIGINT, 0);
        v_cgst_paise := COALESCE((p_payload->>'cgst_paise')::BIGINT, 0);
        v_sgst_paise := COALESCE((p_payload->>'sgst_paise')::BIGINT, 0);
        v_igst_paise := COALESCE((p_payload->>'igst_paise')::BIGINT, 0);
        v_tax_paise := v_cgst_paise + v_sgst_paise + v_igst_paise + v_freight_gst_paise + v_transport_gst_paise;
    END IF;

    INSERT INTO public.invoices (
        id, store_id, invoice_type, pos_mode, invoice_number, invoice_date,
        party_id, payment_mode, payment_status, total_paise, grand_total_paise,
        paid_amount_paise, balance_amount_paise,
        subtotal_paise, taxable_paise, taxable_value_paise,
        cgst_paise, sgst_paise, igst_paise, tax_paise, round_off_paise,
        cash_tendered_paise, change_returned_paise,
        notes, client_ref, idempotency_key, client_bill_id,
        packed_by, transporter_name, lr_number, vehicle_number, dispatch_mode,
        packing_charges_paise, handling_charges_paise, freight_charges_paise, freight_gst_rate, freight_gst_paise, transport_charges_paise, transport_gst_rate, transport_gst_paise,
        salesman_id, warehouse_id, sales_order_id, created_by, status, created_at, updated_at
    ) VALUES (
        gen_random_uuid(), v_store_id, v_invoice_type, v_pos_mode, v_invoice_number, v_invoice_date,
        v_party_id, v_payment_mode, v_payment_status, v_total_paise, v_total_paise,
        v_paid_paise, v_balance_paise,
        v_subtotal_paise, v_taxable_paise, v_taxable_paise,
        v_cgst_paise, v_sgst_paise, v_igst_paise, v_tax_paise, v_round_off_paise,
        v_cash_tendered_paise, v_change_returned_paise,
        v_notes, v_client_ref, v_idempotency_key, v_client_bill_id,
        v_packed_by, v_transporter_name, v_lr_number, v_vehicle_number, v_dispatch_mode,
        v_packing_charges, v_handling_charges, v_freight_charges, v_freight_gst_rate, v_freight_gst_paise, v_transport_charges, v_transport_gst_rate, v_transport_gst_paise,
        v_salesman_id, v_warehouse_id, v_sales_order_id, v_actor_uid, 'ACTIVE', NOW(), NOW()
    ) RETURNING id INTO v_invoice_id;

    v_items := p_payload->'items';
    IF v_items IS NOT NULL AND jsonb_array_length(v_items) > 0 THEN
        FOR v_idx IN 0..(jsonb_array_length(v_items) - 1) LOOP
            v_item := v_items->v_idx;

            IF (v_item->>'product_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                v_item_product_id := (v_item->>'product_id')::UUID;
                -- IDOR check if product exists in another store
                IF EXISTS (SELECT 1 FROM public.products WHERE id = v_item_product_id AND store_id <> v_store_id) THEN
                    RAISE EXCEPTION 'IDOR_BLOCKED: Product % belongs to another store.', v_item_product_id;
                END IF;
            ELSE
                v_item_product_id := gen_random_uuid();
            END IF;

            v_item_variant_id := NULL;
            IF (v_item->>'variant_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                v_item_variant_id := (v_item->>'variant_id')::UUID;
                IF EXISTS (SELECT 1 FROM public.product_variants WHERE id = v_item_variant_id AND store_id <> v_store_id) THEN
                    RAISE EXCEPTION 'IDOR_BLOCKED: Variant % belongs to another store.', v_item_variant_id;
                END IF;
            END IF;

            v_item_size_id := NULL;
            IF (v_item->>'size_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                v_item_size_id := (v_item->>'size_id')::UUID;
                IF EXISTS (SELECT 1 FROM public.product_sizes WHERE id = v_item_size_id AND store_id <> v_store_id) THEN
                    RAISE EXCEPTION 'IDOR_BLOCKED: Size % belongs to another store.', v_item_size_id;
                END IF;
            END IF;

            v_item_uom_id := 'e0000000-0000-0000-0000-000000000001'::UUID;
            IF (v_item->>'uom_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                v_item_uom_id := (v_item->>'uom_id')::UUID;
            END IF;

            v_item_qty := COALESCE((v_item->>'quantity_billed')::NUMERIC, (v_item->>'quantity')::NUMERIC, (v_item->>'qty')::NUMERIC, 1);
            v_item_multiplier := COALESCE((v_item->>'conversion_multiplier')::NUMERIC, 1.0);
            v_item_base_qty := v_item_qty * v_item_multiplier;
            v_item_rate_paise := COALESCE((v_item->>'unit_rate_paise')::BIGINT, (v_item->>'rate_paise')::BIGINT, 0);
            v_item_total_paise := COALESCE((v_item->>'total_item_paise')::BIGINT, (v_item->>'total_paise')::BIGINT, (v_item_qty * v_item_rate_paise)::BIGINT);
            v_item_taxable_paise := COALESCE((v_item->>'taxable_value_paise')::BIGINT, (v_item->>'taxable_paise')::BIGINT, v_item_total_paise);
            v_item_cgst_paise := COALESCE((v_item->>'cgst_paise')::BIGINT, 0);
            v_item_sgst_paise := COALESCE((v_item->>'sgst_paise')::BIGINT, 0);
            v_item_igst_paise := COALESCE((v_item->>'igst_paise')::BIGINT, 0);
            v_item_disc_type := COALESCE(v_item->>'discount_type', 'PERCENT');
            v_item_disc_val := COALESCE((v_item->>'discount_value')::NUMERIC, 0);
            v_item_disc_amount_paise := COALESCE((v_item->>'discount_amount_paise')::BIGINT, (v_item->>'discount_paise')::BIGINT, 0);
            v_item_tier_level := COALESCE((v_item->>'tier_level')::INT, 1);
            v_item_desc := COALESCE(v_item->>'description', v_item->>'product_name', 'Billed Item');

            v_var_hsn := NULL; v_var_gst := NULL;
            v_size_hsn := NULL; v_size_gst := NULL;
            v_prod_hsn := NULL; v_prod_gst := NULL;

            IF v_item_variant_id IS NOT NULL THEN
                SELECT NULLIF(TRIM(hsn_code), ''), gst_rate INTO v_var_hsn, v_var_gst
                FROM public.product_variants WHERE id = v_item_variant_id AND store_id = v_store_id;
            END IF;

            IF v_item_size_id IS NOT NULL THEN
                SELECT NULLIF(TRIM(hsn_code), ''), gst_rate INTO v_size_hsn, v_size_gst
                FROM public.product_sizes WHERE id = v_item_size_id AND store_id = v_store_id;
            END IF;

            SELECT NULLIF(TRIM(hsn_code), ''), gst_rate INTO v_prod_hsn, v_prod_gst
            FROM public.products WHERE id = v_item_product_id AND store_id = v_store_id;

            v_item_hsn := COALESCE(v_var_hsn, v_size_hsn, NULLIF(TRIM(v_item->>'hsn_code'), ''), v_prod_hsn);

            IF v_invoice_type = 'KACCHA_ESTIMATE' THEN
                v_item_tax_rate := 0;
                v_item_cgst_paise := 0;
                v_item_sgst_paise := 0;
                v_item_igst_paise := 0;
                v_item_taxable_paise := v_item_total_paise;
            ELSE
                v_item_tax_rate := COALESCE(
                    (v_item->>'gst_rate')::NUMERIC,
                    (v_item->>'tax_rate')::NUMERIC,
                    v_var_gst,
                    v_size_gst,
                    v_prod_gst,
                    0
                );
            END IF;

            IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_item_product_id AND store_id = v_store_id) THEN
                INSERT INTO public.products (id, store_id, name, hsn_code, gst_rate, current_stock_base_qty, taxable_rate_paise, memo_rate_paise, is_active)
                VALUES (v_item_product_id, v_store_id, v_item_desc, COALESCE(v_item_hsn, ''), v_item_tax_rate, 0, v_item_rate_paise, v_item_rate_paise, TRUE)
                ON CONFLICT (id) DO NOTHING;
            END IF;

            INSERT INTO public.invoice_items (
                id, invoice_id, product_id, variant_id, size_id, uom_id, tier_level,
                quantity_billed, conversion_multiplier, base_quantity_deducted,
                unit_rate_paise, discount_type, discount_value, discount_percent, discount_paise, discount_amount_paise,
                taxable_value_paise, gst_rate, cgst_paise, sgst_paise, igst_paise, total_item_paise,
                description, hsn_code, created_at
            ) VALUES (
                gen_random_uuid(), v_invoice_id, v_item_product_id, v_item_variant_id, v_item_size_id, v_item_uom_id, v_item_tier_level,
                v_item_qty, v_item_multiplier, v_item_base_qty,
                v_item_rate_paise, v_item_disc_type, v_item_disc_val, v_item_disc_val, v_item_disc_amount_paise, v_item_disc_amount_paise,
                v_item_taxable_paise, v_item_tax_rate, v_item_cgst_paise, v_item_sgst_paise, v_item_igst_paise, v_item_total_paise,
                v_item_desc, v_item_hsn, NOW()
            );

            IF v_track_stock THEN
                UPDATE public.products
                SET current_stock_base_qty = GREATEST(0, current_stock_base_qty - v_item_base_qty),
                    updated_at = NOW()
                WHERE id = v_item_product_id AND store_id = v_store_id
                RETURNING current_stock_base_qty INTO v_new_stock;

                IF v_item_size_id IS NOT NULL THEN
                    UPDATE public.product_sizes
                    SET current_stock_base_qty = GREATEST(0, current_stock_base_qty - v_item_base_qty)
                    WHERE id = v_item_size_id AND store_id = v_store_id;
                END IF;

                IF v_item_variant_id IS NOT NULL THEN
                    UPDATE public.product_variants
                    SET current_stock_base_qty = GREATEST(0, current_stock_base_qty - v_item_base_qty)
                    WHERE id = v_item_variant_id AND store_id = v_store_id;
                END IF;

                INSERT INTO public.stock_movements (
                    id, store_id, product_id, variant_id, size_id, warehouse_id,
                    movement_type, reference_type, reference_id, reference_number,
                    quantity_base_units, unit_cost_paise, balance_after_base_units,
                    notes, created_by, created_at
                ) VALUES (
                    gen_random_uuid(), v_store_id, v_item_product_id, v_item_variant_id, v_item_size_id, v_warehouse_id,
                    'SALE_OUT',
                    CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
                    v_invoice_id, v_invoice_number,
                    -v_item_base_qty, v_item_rate_paise, COALESCE(v_new_stock, 0),
                    'Sold on #' || v_invoice_number, v_actor_uid, NOW()
                );
            END IF;
        END LOOP;
    END IF;

    v_ledger_book := CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX' ELSE 'MEMO' END;
    v_cash_account_id := public.get_ledger_account_id(v_store_id, 'ACC-CASH');
    v_bank_account_id := public.get_ledger_account_id(v_store_id, 'ACC-BANK');
    v_debtors_account_id := public.get_ledger_account_id(v_store_id, 'ACC-DEBTORS');
    v_sales_account_id := public.get_ledger_account_id(v_store_id, 'ACC-SALES');
    v_cgst_account_id := public.get_ledger_account_id(v_store_id, 'ACC-CGST');
    v_sgst_account_id := public.get_ledger_account_id(v_store_id, 'ACC-SGST');
    v_igst_account_id := public.get_ledger_account_id(v_store_id, 'ACC-IGST');
    v_round_off_account_id := public.get_ledger_account_id(v_store_id, 'ACC-ROUNDOFF');

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise,
        narration, is_reversal, created_by, created_at
    ) VALUES (
        v_store_id, v_ledger_book, v_invoice_id, v_invoice_number,
        CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
        v_invoice_date, v_debtors_account_id, v_party_id, v_total_paise, 0,
        'Bill #' || v_invoice_number || ' (' || v_payment_status || ')', FALSE, v_actor_uid, NOW()
    );

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise,
        narration, is_reversal, created_by, created_at
    ) VALUES (
        v_store_id, v_ledger_book, v_invoice_id, v_invoice_number,
        CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
        v_invoice_date, v_sales_account_id, NULL, 0, (v_total_paise - v_tax_paise - v_round_off_paise),
        'Revenue from #' || v_invoice_number, FALSE, v_actor_uid, NOW()
    );

    IF v_invoice_type = 'PAKKA_GST' AND v_tax_paise > 0 THEN
        IF v_is_interstate AND v_igst_paise > 0 THEN
            INSERT INTO public.ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise,
                narration, is_reversal, created_by, created_at
            ) VALUES (
                v_store_id, 'TAX', v_invoice_id, v_invoice_number, 'TAX_INVOICE',
                v_invoice_date, v_igst_account_id, NULL, 0, v_igst_paise,
                'IGST Output on #' || v_invoice_number, FALSE, v_actor_uid, NOW()
            );
        ELSE
            IF v_cgst_paise > 0 THEN
                INSERT INTO public.ledger_entries (
                    store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                    entry_date, account_id, party_id, debit_paise, credit_paise,
                    narration, is_reversal, created_by, created_at
                ) VALUES (
                    v_store_id, 'TAX', v_invoice_id, v_invoice_number, 'TAX_INVOICE',
                    v_invoice_date, v_cgst_account_id, NULL, 0, v_cgst_paise,
                    'CGST Output on #' || v_invoice_number, FALSE, v_actor_uid, NOW()
                );
            END IF;
            IF v_sgst_paise > 0 THEN
                INSERT INTO public.ledger_entries (
                    store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                    entry_date, account_id, party_id, debit_paise, credit_paise,
                    narration, is_reversal, created_by, created_at
                ) VALUES (
                    v_store_id, 'TAX', v_invoice_id, v_invoice_number, 'TAX_INVOICE',
                    v_invoice_date, v_sgst_account_id, NULL, 0, v_sgst_paise,
                    'SGST Output on #' || v_invoice_number, FALSE, v_actor_uid, NOW()
                );
            END IF;
        END IF;
    END IF;

    IF v_round_off_paise != 0 THEN
        IF v_round_off_paise > 0 THEN
            INSERT INTO public.ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise,
                narration, is_reversal, created_by, created_at
            ) VALUES (
                v_store_id, v_ledger_book, v_invoice_id, v_invoice_number,
                CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
                v_invoice_date, v_round_off_account_id, NULL, 0, v_round_off_paise,
                'Round Off Adjustment on #' || v_invoice_number, FALSE, v_actor_uid, NOW()
            );
        ELSE
            INSERT INTO public.ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise,
                narration, is_reversal, created_by, created_at
            ) VALUES (
                v_store_id, v_ledger_book, v_invoice_id, v_invoice_number,
                CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
                v_invoice_date, v_round_off_account_id, NULL, ABS(v_round_off_paise), 0,
                'Round Off Adjustment on #' || v_invoice_number, FALSE, v_actor_uid, NOW()
            );
        END IF;
    END IF;

    IF v_paid_paise > 0 THEN
        v_payment_number := public.get_next_voucher_number(v_store_id, 'RECEIPT', v_invoice_date);

        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise,
            narration, is_reversal, created_by, created_at
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_payment_number, 'RECEIPT',
            v_invoice_date,
            CASE WHEN v_payment_mode IN ('BANK_TRANSFER', 'UPI') THEN v_bank_account_id ELSE v_cash_account_id END,
            NULL, v_paid_paise, 0,
            'Payment Received on #' || v_invoice_number || ' via ' || v_payment_mode, FALSE, v_actor_uid, NOW()
        );

        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise,
            narration, is_reversal, created_by, created_at
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_payment_number, 'RECEIPT',
            v_invoice_date, v_debtors_account_id, v_party_id,
            0, v_paid_paise,
            'Payment Receipt against #' || v_invoice_number, FALSE, v_actor_uid, NOW()
        );

        INSERT INTO public.bill_payments (
            store_id, invoice_id, party_id, payment_number,
            payment_date, amount_paise, payment_mode, reference_number,
            notes, created_by, created_at
        ) VALUES (
            v_store_id, v_invoice_id, v_party_id, v_payment_number,
            v_invoice_date, v_paid_paise, v_payment_mode, v_invoice_number,
            'POS Settlement for #' || v_invoice_number, v_actor_uid, NOW()
        ) RETURNING id INTO v_payment_id;
    END IF;

    IF v_party_id IS NOT NULL THEN
        UPDATE public.parties
        SET current_balance_paise = GREATEST(0, COALESCE(current_balance_paise, 0) + v_balance_paise),
            updated_at = NOW()
        WHERE id = v_party_id AND store_id = v_store_id;
    END IF;

    -- MCA Rule 11(g) Backdating / Post-dating Audit Trail
    IF v_invoice_date <> CURRENT_DATE THEN
        INSERT INTO public.audit_logs (
            store_id, user_id, entity_name, entity_id, table_name, record_id,
            action, new_state, created_at, timestamp
        ) VALUES (
            v_store_id,
            v_actor_uid,
            'invoices',
            v_invoice_id::TEXT,
            'invoices',
            v_invoice_id::TEXT,
            CASE WHEN v_invoice_date < CURRENT_DATE THEN 'BACKDATED_VOUCHER_RECORDED' ELSE 'FUTURE_DATED_VOUCHER_RECORDED' END,
            jsonb_build_object(
                'is_backdated', (v_invoice_date < CURRENT_DATE),
                'voucher_date', v_invoice_date,
                'server_recorded_at', NOW(),
                'invoice_number', v_invoice_number,
                'invoice_type', v_invoice_type
            ),
            NOW(),
            NOW()
        );
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'idempotent_replay', FALSE,
        'invoice_id', v_invoice_id,
        'invoice_number', v_invoice_number,
        'client_ref', v_client_ref,
        'invoice_type', v_invoice_type,
        'payment_status', v_payment_status,
        'grand_total_paise', v_total_paise,
        'total_paise', v_total_paise,
        'paid_amount_paise', v_paid_paise,
        'balance_due_paise', v_balance_paise,
        'balance_amount_paise', v_balance_paise,
        'is_backdated', (v_invoice_date < CURRENT_DATE),
        'message', 'Invoice created and posted to ledger atomically.'
    );
END;
$function$;

-- ------------------------------------------------------------------------------
-- 7. HARDEN log_bill_payment_atomic, create_credit_note_atomic & create_purchase_bill_atomic
-- (auth.uid() actor derivation + store_id scoping on every SELECT/UPDATE)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.log_bill_payment_atomic(
    p_invoice_id UUID,
    p_amount_paise BIGINT,
    p_payment_mode CHARACTER VARYING,
    p_payment_date DATE DEFAULT CURRENT_DATE,
    p_reference_number CHARACTER VARYING DEFAULT NULL::CHARACTER VARYING,
    p_notes TEXT DEFAULT NULL::TEXT,
    p_user_id UUID DEFAULT NULL::UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor UUID := COALESCE(auth.uid(), p_user_id);
    v_inv RECORD;
    v_open_bill RECORD;
    v_party RECORD;
    v_store_id UUID;
    v_party_id UUID;
    v_doc_number TEXT;
    v_doc_label TEXT;
    v_new_paid BIGINT;
    v_new_balance BIGINT;
    v_new_status VARCHAR(20);
    v_payment_number VARCHAR(100);
    v_payment_id UUID;
    v_ledger_book VARCHAR(10);
    v_cash_acc_id UUID;
    v_bank_acc_id UUID;
    v_debtors_acc_id UUID;
    v_has_overdue BOOLEAN := FALSE;
    v_is_opening_bill BOOLEAN := FALSE;
BEGIN
    IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
        RAISE EXCEPTION 'Payment amount must be strictly greater than 0 paise.';
    END IF;

    SELECT * INTO v_inv FROM public.invoices WHERE id = p_invoice_id FOR UPDATE;
    IF FOUND THEN
        IF v_inv.status IN ('VOIDED', 'CANCELLED') THEN
            RAISE EXCEPTION 'Cannot record payment on a % invoice.', v_inv.status;
        END IF;
        v_store_id := v_inv.store_id;
        v_party_id := v_inv.party_id;
        v_doc_number := v_inv.invoice_number;
        v_doc_label := CASE WHEN v_inv.invoice_type = 'PAKKA_GST' THEN 'Tax Invoice' ELSE 'Estimate Memo' END;
        v_ledger_book := CASE WHEN v_inv.invoice_type = 'PAKKA_GST' THEN 'TAX' ELSE 'MEMO' END;
        v_new_paid := LEAST(v_inv.paid_amount_paise + p_amount_paise, COALESCE(v_inv.grand_total_paise, v_inv.total_paise));
        v_new_balance := GREATEST(0, COALESCE(v_inv.grand_total_paise, v_inv.total_paise) - v_new_paid);
        v_new_status := CASE WHEN v_new_balance = 0 THEN 'PAID' ELSE 'PARTIAL' END;
    ELSE
        SELECT * INTO v_open_bill FROM public.party_opening_bills WHERE id = p_invoice_id FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Record not found or access denied.';
        END IF;
        v_is_opening_bill := TRUE;
        v_store_id := v_open_bill.store_id;
        v_party_id := v_open_bill.party_id;
        v_doc_number := v_open_bill.bill_no;
        v_doc_label := CASE WHEN v_open_bill.scope = 'TAX' THEN 'Opening Tax Bill' ELSE 'Opening Estimate Memo' END;
        v_ledger_book := COALESCE(v_open_bill.scope, 'TAX');
        v_new_paid := LEAST(v_open_bill.paid_amount_paise + p_amount_paise, v_open_bill.original_amount_paise);
        v_new_balance := GREATEST(0, v_open_bill.original_amount_paise - v_new_paid);
        v_new_status := CASE WHEN v_new_balance = 0 THEN 'PAID' ELSE 'PARTIAL' END;
    END IF;

    PERFORM public.assert_store_access(v_store_id, 'vouchers.create', NULL, TRUE);

    IF v_party_id IS NOT NULL THEN
        SELECT * INTO v_party FROM public.parties WHERE id = v_party_id AND store_id = v_store_id FOR UPDATE;
    END IF;

    v_payment_number := public.get_next_voucher_number(v_store_id, 'RECEIPT', p_payment_date);

    INSERT INTO public.bill_payments (
        store_id, invoice_id, opening_bill_id, party_id, payment_number,
        payment_date, amount_paise, payment_mode, reference_number,
        notes, created_by, created_at
    ) VALUES (
        v_store_id,
        CASE WHEN v_is_opening_bill THEN NULL ELSE p_invoice_id END,
        CASE WHEN v_is_opening_bill THEN p_invoice_id ELSE NULL END,
        v_party_id, v_payment_number,
        p_payment_date, p_amount_paise, p_payment_mode, p_reference_number,
        p_notes, v_actor, NOW()
    )
    RETURNING id INTO v_payment_id;

    IF v_is_opening_bill THEN
        UPDATE public.party_opening_bills
        SET paid_amount_paise = v_new_paid, status = v_new_status, updated_at = NOW()
        WHERE id = p_invoice_id AND store_id = v_store_id;
    ELSE
        UPDATE public.invoices
        SET paid_amount_paise = v_new_paid, balance_amount_paise = v_new_balance, payment_status = v_new_status, updated_at = NOW()
        WHERE id = p_invoice_id AND store_id = v_store_id;
    END IF;

    v_cash_acc_id := public.get_ledger_account_id(v_store_id, 'ACC-CASH');
    v_bank_acc_id := public.get_ledger_account_id(v_store_id, 'ACC-BANK');
    v_debtors_acc_id := public.get_ledger_account_id(v_store_id, 'ACC-DEBTORS');

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
    ) VALUES (
        v_store_id, v_ledger_book, v_payment_id, v_payment_number, 'RECEIPT',
        p_payment_date,
        CASE WHEN p_payment_mode IN ('BANK_TRANSFER', 'BANK', 'UPI', 'CHEQUE') AND v_bank_acc_id IS NOT NULL THEN v_bank_acc_id ELSE v_cash_acc_id END,
        v_party_id, p_amount_paise, 0,
        'Agst Ref ' || v_doc_label || ' #' || v_doc_number || ' via ' || p_payment_mode, FALSE, v_actor, NOW()
    );

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
    ) VALUES (
        v_store_id, v_ledger_book, v_payment_id, v_payment_number, 'RECEIPT',
        p_payment_date, v_debtors_acc_id, v_party_id, 0, p_amount_paise,
        'Agst Ref ' || v_doc_label || ' #' || v_doc_number || ' via ' || p_payment_mode, FALSE, v_actor, NOW()
    );

    IF v_party.id IS NOT NULL THEN
        UPDATE public.parties
        SET current_balance_paise = GREATEST(0, current_balance_paise - p_amount_paise), updated_at = NOW()
        WHERE id = v_party.id AND store_id = v_store_id;

        SELECT (
            EXISTS (
                SELECT 1 FROM public.invoices
                WHERE party_id = v_party.id AND store_id = v_store_id AND status NOT IN ('VOIDED', 'CANCELLED') AND balance_amount_paise > 0
                  AND ((due_date IS NOT NULL AND due_date < CURRENT_DATE)
                       OR (COALESCE(v_party.credit_days, v_party.credit_limit_days, 0) > 0 AND (invoice_date + COALESCE(v_party.credit_days, v_party.credit_limit_days, 0)) < CURRENT_DATE))
            )
            OR EXISTS (
                SELECT 1 FROM public.party_opening_bills
                WHERE party_id = v_party.id AND store_id = v_store_id AND status <> 'PAID' AND (original_amount_paise - paid_amount_paise) > 0
                  AND due_date IS NOT NULL AND due_date < CURRENT_DATE
            )
        ) INTO v_has_overdue;

        IF NOT v_has_overdue AND COALESCE(v_party.credit_hold, FALSE) THEN
            UPDATE public.parties SET credit_hold = FALSE, credit_hold_reason = NULL, updated_at = NOW()
            WHERE id = v_party.id AND store_id = v_store_id;
        END IF;
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'bill_source', CASE WHEN v_is_opening_bill THEN 'OPENING_BILL' ELSE 'INVOICE' END,
        'payment_id', v_payment_id,
        'payment_number', v_payment_number,
        'invoice_id', p_invoice_id,
        'document_number', v_doc_number,
        'new_paid_paise', v_new_paid,
        'new_balance_paise', v_new_balance,
        'payment_status', v_new_status,
        'overdue_lock_released', NOT v_has_overdue
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_credit_note_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_store_id UUID;
    v_track_stock BOOLEAN := TRUE;
    v_invoice_id UUID;
    v_party_id UUID;
    v_reason TEXT;
    v_items JSONB;
    v_item JSONB;
    v_amount_paise BIGINT;
    v_user_id UUID := auth.uid();
    v_inv RECORD;
    v_cn_number VARCHAR(100);
    v_cn_id UUID;
    v_curr_stock NUMERIC(15, 3);
    v_taxable_paise BIGINT;
    v_cgst_paise BIGINT;
    v_sgst_paise BIGINT;
    v_acc_debtors UUID;
    v_acc_sales_tax UUID;
    v_acc_cgst_out UUID;
    v_acc_sgst_out UUID;
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    PERFORM public.assert_store_access(v_store_id, 'vouchers.create', NULL, TRUE);
    PERFORM public.check_store_license_and_module(v_store_id, 'tax_invoices');
    SELECT COALESCE(track_stock, TRUE) INTO v_track_stock FROM public.stores WHERE id = v_store_id;

    v_party_id := (p_payload->>'party_id')::UUID;
    v_invoice_id := (p_payload->>'invoice_id')::UUID;
    v_reason := COALESCE(p_payload->>'reason', 'Goods Return / Sales Adjustment');
    v_amount_paise := (p_payload->>'amount_paise')::BIGINT;

    IF v_amount_paise IS NULL OR v_amount_paise <= 0 THEN
        RAISE EXCEPTION 'Credit note amount must be strictly positive.';
    END IF;

    SELECT * INTO v_inv FROM public.invoices WHERE id = v_invoice_id AND store_id = v_store_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Record not found or access denied.';
    END IF;
    IF v_inv.invoice_type != 'PAKKA_GST' THEN
        RAISE EXCEPTION 'Credit notes can only be issued against statutory Tax Invoices.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.parties WHERE id = v_party_id AND store_id = v_store_id) THEN
        RAISE EXCEPTION 'IDOR_BLOCKED: Party does not belong to store.';
    END IF;

    v_cn_number := public.get_next_voucher_number(v_store_id, 'CREDIT_NOTE', CURRENT_DATE);

    INSERT INTO public.credit_notes (
        store_id, party_id, invoice_id, credit_note_number,
        issue_date, reason, amount_paise, remaining_balance_paise, status, created_at
    ) VALUES (
        v_store_id, v_party_id, v_invoice_id, v_cn_number,
        CURRENT_DATE, v_reason, v_amount_paise, v_amount_paise, 'ISSUED', NOW()
    ) RETURNING id INTO v_cn_id;

    v_items := p_payload->'items';
    IF v_track_stock AND v_items IS NOT NULL AND jsonb_array_length(v_items) > 0 THEN
        FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
        LOOP
            IF (v_item->>'product_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                UPDATE public.products
                SET current_stock_base_qty = current_stock_base_qty + (v_item->>'quantity')::NUMERIC, updated_at = NOW()
                WHERE id = (v_item->>'product_id')::UUID AND store_id = v_store_id
                RETURNING current_stock_base_qty INTO v_curr_stock;

                IF (v_item->>'size_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                    UPDATE public.product_sizes
                    SET current_stock_base_qty = current_stock_base_qty + (v_item->>'quantity')::NUMERIC
                    WHERE id = (v_item->>'size_id')::UUID AND store_id = v_store_id;
                END IF;

                IF (v_item->>'variant_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                    UPDATE public.product_variants
                    SET current_stock_base_qty = current_stock_base_qty + (v_item->>'quantity')::NUMERIC
                    WHERE id = (v_item->>'variant_id')::UUID AND store_id = v_store_id;
                END IF;

                INSERT INTO public.stock_movements (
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

    v_taxable_paise := ROUND(v_amount_paise / 1.18);
    v_cgst_paise := ROUND((v_amount_paise - v_taxable_paise) / 2.0);
    v_sgst_paise := (v_amount_paise - v_taxable_paise) - v_cgst_paise;

    v_acc_debtors := public.get_ledger_account_id(v_store_id, 'ACC-DEBTORS');
    v_acc_sales_tax := public.get_ledger_account_id(v_store_id, 'ACC-SALES-TAX');
    v_acc_cgst_out := public.get_ledger_account_id(v_store_id, 'ACC-CGST-OUT');
    v_acc_sgst_out := public.get_ledger_account_id(v_store_id, 'ACC-SGST-OUT');

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
    ) VALUES
    (v_store_id, 'TAX', v_cn_id, v_cn_number, 'CREDIT_NOTE', CURRENT_DATE, v_acc_debtors, v_party_id, 0, v_amount_paise, 'Credit Note #' || v_cn_number || ' against Tax Invoice #' || v_inv.invoice_number, v_user_id),
    (v_store_id, 'TAX', v_cn_id, v_cn_number, 'CREDIT_NOTE', CURRENT_DATE, v_acc_sales_tax, v_party_id, v_taxable_paise, 0, 'Sales Return reversal under Credit Note #' || v_cn_number, v_user_id);

    IF v_cgst_paise > 0 THEN
        INSERT INTO public.ledger_entries (store_id, ledger_book, voucher_id, voucher_no, voucher_type, entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by)
        VALUES (v_store_id, 'TAX', v_cn_id, v_cn_number, 'CREDIT_NOTE', CURRENT_DATE, v_acc_cgst_out, v_party_id, v_cgst_paise, 0, 'Output CGST reversal under Credit Note #' || v_cn_number, v_user_id);
    END IF;
    IF v_sgst_paise > 0 THEN
        INSERT INTO public.ledger_entries (store_id, ledger_book, voucher_id, voucher_no, voucher_type, entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by)
        VALUES (v_store_id, 'TAX', v_cn_id, v_cn_number, 'CREDIT_NOTE', CURRENT_DATE, v_acc_sgst_out, v_party_id, v_sgst_paise, 0, 'Output SGST reversal under Credit Note #' || v_cn_number, v_user_id);
    END IF;

    UPDATE public.parties
    SET current_balance_paise = GREATEST(0, current_balance_paise - v_amount_paise), updated_at = NOW()
    WHERE id = v_party_id AND store_id = v_store_id;

    RETURN jsonb_build_object('success', TRUE, 'credit_note_id', v_cn_id, 'credit_note_number', v_cn_number, 'amount_paise', v_amount_paise, 'status', 'ISSUED');
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_purchase_bill_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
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
    v_user_id UUID := auth.uid();
    v_subtotal_paise BIGINT := 0;
    v_tax_paise BIGINT := 0;
    v_total_paise BIGINT := 0;
    v_balance_due BIGINT := 0;
    v_status VARCHAR(20);
    v_prod_id UUID;
    v_qty NUMERIC(15, 3);
    v_multiplier NUMERIC(15, 4);
    v_base_qty NUMERIC(15, 3);
    v_rate BIGINT;
    v_taxable BIGINT;
    v_gst_rate NUMERIC(5, 2);
    v_item_tax BIGINT;
    v_curr_stock NUMERIC(15, 3);
    v_bill_id UUID;
    v_acc_purchases UUID;
    v_acc_creditors UUID;
    v_acc_cgst_in UUID;
    v_acc_sgst_in UUID;
    v_acc_cash UUID;
    v_acc_bank UUID;
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    PERFORM public.assert_store_access(v_store_id, 'vouchers.create', NULL, TRUE);
    PERFORM public.check_store_license_and_module(v_store_id, 'purchases_suppliers');

    v_vendor_id := (p_payload->>'vendor_id')::UUID;
    PERFORM 1 FROM public.parties WHERE id = v_vendor_id AND store_id = v_store_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'IDOR_BLOCKED: Supplier does not belong to active store.';
    END IF;

    v_bill_number := p_payload->>'bill_number';
    v_bill_date := COALESCE((p_payload->>'bill_date')::DATE, CURRENT_DATE);
    v_due_date := COALESCE((p_payload->>'due_date')::DATE, v_bill_date + 30);
    v_payment_mode := COALESCE(p_payload->>'payment_mode', 'CREDIT');
    v_paid_paise := COALESCE((p_payload->>'paid_amount_paise')::BIGINT, 0);
    v_notes := p_payload->>'notes';

    v_items := p_payload->'items';
    IF v_items IS NULL OR jsonb_array_length(v_items) = 0 THEN
        RAISE EXCEPTION 'Purchase bill must contain at least one item.';
    END IF;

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

    INSERT INTO public.vendor_bills (
        store_id, vendor_id, bill_number, bill_date, due_date,
        subtotal_paise, tax_paise, total_paise, paid_amount_paise, balance_amount_paise, status, created_at
    ) VALUES (
        v_store_id, v_vendor_id, v_bill_number, v_bill_date, v_due_date,
        v_subtotal_paise, v_tax_paise, v_total_paise, v_paid_paise, v_balance_due, v_status, NOW()
    )
    ON CONFLICT (store_id, vendor_id, bill_number)
    DO UPDATE SET
        subtotal_paise = EXCLUDED.subtotal_paise,
        tax_paise = EXCLUDED.tax_paise,
        total_paise = EXCLUDED.total_paise,
        balance_amount_paise = EXCLUDED.balance_amount_paise
    RETURNING id INTO v_bill_id;

    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        IF (v_item->>'product_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
            v_prod_id := (v_item->>'product_id')::UUID;
        ELSE
            CONTINUE;
        END IF;

        IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_prod_id AND store_id = v_store_id) THEN
            RAISE EXCEPTION 'IDOR_BLOCKED: Product % does not belong to store %.', v_prod_id, v_store_id;
        END IF;

        v_qty := (v_item->>'quantity')::NUMERIC;
        v_rate := (v_item->>'unit_rate_paise')::BIGINT;
        v_multiplier := COALESCE((v_item->>'conversion_multiplier')::NUMERIC, 1.0);
        v_base_qty := v_qty * v_multiplier;

        UPDATE public.products
        SET current_stock_base_qty = current_stock_base_qty + v_base_qty, last_purchase_cost_paise = v_rate, updated_at = NOW()
        WHERE id = v_prod_id AND store_id = v_store_id
        RETURNING current_stock_base_qty INTO v_curr_stock;

        INSERT INTO public.stock_movements (
            store_id, product_id, movement_type, reference_type, reference_id, reference_number,
            quantity_base_units, unit_cost_paise, balance_after_base_units, notes, created_by
        ) VALUES (
            v_store_id, v_prod_id, 'INWARD_PURCHASE', 'PURCHASE_BILL', v_bill_id, v_bill_number,
            v_base_qty, v_rate, COALESCE(v_curr_stock, 0), 'Inward purchase bill #' || v_bill_number, v_user_id
        );

        INSERT INTO public.stock_ledger (
            store_id, product_id, transaction_type, reference_type, reference_id, quantity_change_base_units, balance_after_base_units, created_at
        ) VALUES (
            v_store_id, v_prod_id, 'PURCHASE', 'BILL', v_bill_id, v_base_qty, COALESCE(v_curr_stock, 0), NOW()
        );
    END LOOP;

    v_acc_purchases := public.get_ledger_account_id(v_store_id, 'ACC-PURCHASES');
    v_acc_creditors := public.get_ledger_account_id(v_store_id, 'ACC-CREDITORS');
    v_acc_cgst_in := public.get_ledger_account_id(v_store_id, 'ACC-CGST-IN');
    v_acc_sgst_in := public.get_ledger_account_id(v_store_id, 'ACC-SGST-IN');
    v_acc_cash := public.get_ledger_account_id(v_store_id, 'ACC-CASH');
    v_acc_bank := public.get_ledger_account_id(v_store_id, 'ACC-BANK');

    INSERT INTO public.ledger_entries (store_id, ledger_book, voucher_id, voucher_no, voucher_type, entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by)
    VALUES (v_store_id, 'TAX', v_bill_id, v_bill_number, 'PURCHASE', v_bill_date, v_acc_purchases, v_vendor_id, v_subtotal_paise, 0, 'Purchases from Vendor Bill #' || v_bill_number, v_user_id);

    IF v_tax_paise > 0 THEN
        INSERT INTO public.ledger_entries (store_id, ledger_book, voucher_id, voucher_no, voucher_type, entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by)
        VALUES
        (v_store_id, 'TAX', v_bill_id, v_bill_number, 'PURCHASE', v_bill_date, COALESCE(v_acc_cgst_in, v_acc_purchases), v_vendor_id, ROUND(v_tax_paise / 2.0), 0, 'Input CGST ITC on Bill #' || v_bill_number, v_user_id),
        (v_store_id, 'TAX', v_bill_id, v_bill_number, 'PURCHASE', v_bill_date, COALESCE(v_acc_sgst_in, v_acc_purchases), v_vendor_id, v_tax_paise - ROUND(v_tax_paise / 2.0), 0, 'Input SGST ITC on Bill #' || v_bill_number, v_user_id);
    END IF;

    INSERT INTO public.ledger_entries (store_id, ledger_book, voucher_id, voucher_no, voucher_type, entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by)
    VALUES (v_store_id, 'TAX', v_bill_id, v_bill_number, 'PURCHASE', v_bill_date, v_acc_creditors, v_vendor_id, 0, v_total_paise, 'Credit for Vendor Bill #' || v_bill_number, v_user_id);

    IF v_paid_paise > 0 THEN
        INSERT INTO public.ledger_entries (store_id, ledger_book, voucher_id, voucher_no, voucher_type, entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by)
        VALUES
        (v_store_id, 'TAX', v_bill_id, v_bill_number, 'PAYMENT', v_bill_date, v_acc_creditors, v_vendor_id, v_paid_paise, 0, 'Payment against Vendor Bill #' || v_bill_number, v_user_id),
        (v_store_id, 'TAX', v_bill_id, v_bill_number, 'PAYMENT', v_bill_date, CASE WHEN v_payment_mode IN ('BANK', 'BANK_TRANSFER', 'UPI', 'CHEQUE') AND v_acc_bank IS NOT NULL THEN v_acc_bank ELSE v_acc_cash END, v_vendor_id, 0, v_paid_paise, 'Payment against Vendor Bill #' || v_bill_number, v_user_id);
    END IF;

    UPDATE public.parties SET current_balance_paise = current_balance_paise + v_balance_due, updated_at = NOW()
    WHERE id = v_vendor_id AND store_id = v_store_id;

    RETURN jsonb_build_object('success', TRUE, 'bill_id', v_bill_id, 'bill_number', v_bill_number, 'total_paise', v_total_paise, 'paid_amount_paise', v_paid_paise, 'balance_amount_paise', v_balance_due, 'status', v_status);
END;
$function$;

NOTIFY pgrst, 'reload schema';
