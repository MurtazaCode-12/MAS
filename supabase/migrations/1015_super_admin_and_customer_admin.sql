-- =============================================================================
-- Migration 1015: Super Admin Guarded Store Delete, Complete Feature Entitlements,
-- Customer Admin Team & Activity Timeline RPCs
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Expand Feature Entitlements on store_entitlement_overrides & Defaults
-- -----------------------------------------------------------------------------
ALTER TABLE public.store_entitlement_overrides
    DROP CONSTRAINT IF EXISTS store_entitlement_overrides_feature_key_check;

ALTER TABLE public.store_entitlement_overrides
    ADD CONSTRAINT store_entitlement_overrides_feature_key_check
    CHECK (
        feature_key = ANY (
            ARRAY[
                'invoicing',
                'estimate_memo_mode',
                'inventory',
                'tally_export',
                'brs_import',
                'external_api',
                'thermal_printing',
                'gstin_lookup',
                'whatsapp_dispatch',
                'multi_godown'
            ]::TEXT[]
        )
    );

CREATE OR REPLACE FUNCTION public.plan_default_feature_enabled(p_plan_code TEXT, p_feature_key TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $$
    SELECT CASE UPPER(COALESCE(p_plan_code, 'STANDARD'))
        WHEN 'ENTERPRISE' THEN TRUE
        WHEN 'PRO' THEN TRUE
        WHEN 'STANDARD' THEN p_feature_key IN (
            'invoicing',
            'estimate_memo_mode',
            'inventory',
            'tally_export',
            'brs_import',
            'external_api',
            'thermal_printing',
            'gstin_lookup',
            'whatsapp_dispatch'
        )
        WHEN 'STARTER' THEN p_feature_key IN (
            'invoicing',
            'estimate_memo_mode',
            'inventory',
            'thermal_printing',
            'gstin_lookup'
        )
        ELSE TRUE
    END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_entitlement_override(
    p_store_id UUID,
    p_feature_key TEXT,
    p_mode TEXT,
    p_reason TEXT DEFAULT NULL,
    p_expires_at TIMESTAMPTZ DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor UUID := auth.uid();
    v_prev JSONB := NULL;
    v_mode TEXT := UPPER(TRIM(COALESCE(p_mode, 'INHERIT')));
BEGIN
    IF NOT public.is_platform_super_admin() THEN
        RAISE EXCEPTION 'FORBIDDEN: Super Admin privilege required';
    END IF;

    IF p_feature_key NOT IN (
        'invoicing',
        'estimate_memo_mode',
        'inventory',
        'tally_export',
        'brs_import',
        'external_api',
        'thermal_printing',
        'gstin_lookup',
        'whatsapp_dispatch',
        'multi_godown'
    ) THEN
        RAISE EXCEPTION 'INVALID_FEATURE_KEY: %', p_feature_key;
    END IF;

    SELECT to_jsonb(ov) INTO v_prev
    FROM public.store_entitlement_overrides ov
    WHERE ov.store_id = p_store_id AND ov.feature_key = p_feature_key;

    IF v_mode = 'INHERIT' THEN
        DELETE FROM public.store_entitlement_overrides
        WHERE store_id = p_store_id AND feature_key = p_feature_key;
    ELSIF v_mode IN ('FORCE_ENABLED', 'FORCE_DISABLED') THEN
        INSERT INTO public.store_entitlement_overrides (
            store_id, feature_key, is_enabled, expires_at, reason, updated_by, updated_at
        ) VALUES (
            p_store_id, p_feature_key, (v_mode = 'FORCE_ENABLED'), p_expires_at,
            COALESCE(NULLIF(TRIM(p_reason), ''), 'Super Admin entitlement override'),
            v_actor, NOW()
        )
        ON CONFLICT (store_id, feature_key) DO UPDATE SET
            is_enabled = EXCLUDED.is_enabled,
            expires_at = EXCLUDED.expires_at,
            reason = EXCLUDED.reason,
            updated_by = v_actor,
            updated_at = NOW();
    ELSE
        RAISE EXCEPTION 'INVALID_OVERRIDE_MODE: %', v_mode;
    END IF;

    INSERT INTO public.audit_logs (
        store_id, user_id, user_role, entity_name, entity_id, table_name, record_id,
        action, previous_state, new_state, timestamp, created_at
    ) VALUES (
        p_store_id, v_actor, 'SUPER_ADMIN', 'store_entitlement_overrides', p_store_id::TEXT || ':' || p_feature_key,
        'store_entitlement_overrides', p_store_id::TEXT,
        'ENTITLEMENT_OVERRIDDEN',
        v_prev,
        jsonb_build_object(
            'actor_user_id', v_actor,
            'feature_key', p_feature_key,
            'mode', v_mode,
            'expires_at', p_expires_at,
            'reason', COALESCE(NULLIF(TRIM(p_reason), ''), 'Super Admin entitlement override')
        ),
        NOW(), NOW()
    );

    RETURN jsonb_build_object('success', TRUE, 'store_id', p_store_id, 'feature_key', p_feature_key, 'mode', v_mode);
END;
$function$;

-- -----------------------------------------------------------------------------
-- 2. Controlled Purge GUC Support for Immutability Triggers & Guarded Store Delete
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.prevent_store_hard_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF current_setting('mas.allow_store_purge', true) = 'on'
       AND (
           public.is_platform_super_admin()
           OR current_user IN ('postgres', 'supabase_admin')
       ) THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'FORBIDDEN: Hard-deleting stores is prohibited. Transition license_status to SUSPENDED or REVOKED instead.';
END;
$function$;

CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    -- During an authorized Super Admin permanent store purge, allow ONLY detaching store_id -> NULL
    -- so historical MCA audit rows remain preserved instead of failing RESTRICT FKs.
    IF TG_OP = 'UPDATE'
       AND current_setting('mas.allow_store_purge', true) = 'on'
       AND (
           public.is_platform_super_admin()
           OR current_user IN ('postgres', 'supabase_admin')
       )
       AND OLD.store_id IS NOT NULL
       AND NEW.store_id IS NULL
       AND NEW.id = OLD.id
       AND NEW.action IS NOT DISTINCT FROM OLD.action
       AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
       AND NEW.before_data IS NOT DISTINCT FROM OLD.before_data
       AND NEW.after_data IS NOT DISTINCT FROM OLD.after_data THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'TAMPER_BLOCKED: audit_logs is append-only under MCA Rule 11(g). Updates and deletions are strictly prohibited.';
END;
$function$;

CREATE OR REPLACE FUNCTION public.prevent_audit_log_tampering()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF TG_OP = 'UPDATE'
       AND current_setting('mas.allow_store_purge', true) = 'on'
       AND (
           public.is_platform_super_admin()
           OR current_user IN ('postgres', 'supabase_admin')
       )
       AND OLD.store_id IS NOT NULL
       AND NEW.store_id IS NULL
       AND NEW.id = OLD.id
       AND NEW.action IS NOT DISTINCT FROM OLD.action
       AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at THEN
        RETURN NEW;
    END IF;
    RAISE EXCEPTION 'MCA Rule 11(g) Violation: audit_logs is append-only and strictly immutable. Deletions and modifications are prohibited by law.';
END;
$function$;

CREATE OR REPLACE FUNCTION public.fn_enforce_tax_invoice_immutability()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF current_setting('mas.allow_store_purge', true) = 'on'
           AND (
               public.is_platform_super_admin()
               OR current_user IN ('postgres', 'supabase_admin')
           ) THEN
            RETURN OLD;
        END IF;
        IF OLD.invoice_type = 'PAKKA_GST' THEN
            RAISE EXCEPTION 'MCA Rule 11(g) Violation: Tax Invoices (PAKKA_GST) are legally immutable and cannot be deleted. Adjustments must be issued via Credit Note or Debit Note (Alt+F6).';
        END IF;
        RETURN OLD;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF OLD.invoice_type = 'PAKKA_GST' THEN
            IF OLD.total_paise <> NEW.total_paise
               OR COALESCE(OLD.taxable_value_paise, OLD.taxable_paise, 0) <> COALESCE(NEW.taxable_value_paise, NEW.taxable_paise, 0)
               OR COALESCE(OLD.tax_paise, COALESCE(OLD.cgst_paise, 0) + COALESCE(OLD.sgst_paise, 0) + COALESCE(OLD.igst_paise, 0), 0) <> COALESCE(NEW.tax_paise, COALESCE(NEW.cgst_paise, 0) + COALESCE(NEW.sgst_paise, 0) + COALESCE(NEW.igst_paise, 0), 0)
               OR OLD.invoice_number <> NEW.invoice_number
               OR OLD.invoice_date <> NEW.invoice_date
               OR (OLD.party_id IS DISTINCT FROM NEW.party_id) THEN
                RAISE EXCEPTION 'MCA Rule 11(g) Violation: Financial figures and invoice number of finalized Tax Invoice % cannot be altered. Issued Tax Invoices must be corrected via Credit Note (Alt+F6).', OLD.invoice_number;
            END IF;
        END IF;
        RETURN NEW;
    END IF;

    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.prevent_tax_invoice_item_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_inv_type TEXT;
BEGIN
    IF TG_OP = 'DELETE'
       AND current_setting('mas.allow_store_purge', true) = 'on'
       AND (
           public.is_platform_super_admin()
           OR current_user IN ('postgres', 'supabase_admin')
       ) THEN
        RETURN OLD;
    END IF;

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

CREATE OR REPLACE FUNCTION public.trg_prevent_ledger_modification()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $function$
BEGIN
    IF TG_OP = 'DELETE'
       AND current_setting('mas.allow_store_purge', true) = 'on'
       AND (
           public.is_platform_super_admin()
           OR current_user IN ('postgres', 'supabase_admin')
       ) THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'Double-entry ledger entries are strictly immutable and append-only. Modification or deletion of ledger_entries is prohibited under statutory accounting rules. Post a reversal entry instead.';
END;
$function$;

CREATE OR REPLACE FUNCTION public.prevent_stock_movement_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF TG_OP = 'DELETE'
       AND current_setting('mas.allow_store_purge', true) = 'on'
       AND (
           public.is_platform_super_admin()
           OR current_user IN ('postgres', 'supabase_admin')
       ) THEN
        RETURN OLD;
    END IF;
    RAISE EXCEPTION 'TAMPER_BLOCKED: stock_movements is append-only. Post a reversing stock movement instead of mutating or deleting history.';
END;
$function$;

-- Guarded Super-Admin-Only Permanent Store Delete
CREATE OR REPLACE FUNCTION public.admin_delete_store_permanently(
    p_target_store_id UUID,
    p_confirm_store_name TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor UUID := auth.uid();
    v_store RECORD;
    v_fk RECORD;
    v_rec RECORD;
BEGIN
    IF NOT public.is_platform_super_admin() THEN
        RAISE EXCEPTION 'FORBIDDEN: Super Admin privilege required';
    END IF;

    IF p_target_store_id IS NULL THEN
        RAISE EXCEPTION 'STORE_ID_REQUIRED: Target store ID is required.';
    END IF;

    SELECT * INTO v_store
    FROM public.stores
    WHERE id = p_target_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'STORE_NOT_FOUND: Store % does not exist.', p_target_store_id;
    END IF;

    IF LOWER(TRIM(COALESCE(p_confirm_store_name, ''))) = ''
       OR LOWER(TRIM(p_confirm_store_name)) <> LOWER(TRIM(v_store.name)) THEN
        RAISE EXCEPTION 'CONFIRMATION_MISMATCH: Confirmation name "%" does not match exact store name "%".',
            COALESCE(p_confirm_store_name, ''), v_store.name;
    END IF;

    -- 1. Write immutable audit record BEFORE deletion with store_id = NULL
    INSERT INTO public.audit_logs (
        store_id, user_id, user_role, entity_name, entity_id, table_name, record_id,
        action, new_state, timestamp, created_at
    ) VALUES (
        NULL,
        v_actor,
        'SUPER_ADMIN',
        'stores',
        p_target_store_id::TEXT,
        'stores',
        p_target_store_id::TEXT,
        'STORE_PERMANENTLY_DELETED',
        jsonb_build_object(
            'actor_user_id', v_actor,
            'deleted_store_id', p_target_store_id,
            'deleted_store_name', v_store.name,
            'trade_name', v_store.trade_name,
            'gstin', v_store.gstin,
            'deleted_by', v_actor,
            'deleted_at', NOW()
        ),
        NOW(),
        NOW()
    );

    -- 2. Enable transaction-local purge flags for guarded triggers
    PERFORM set_config('mas.allow_store_purge', 'on', true);
    PERFORM set_config('mas.suppress_row_audit', 'true', true);

    -- 3. Preserve historical store audit logs while detaching FK reference cleanly
    UPDATE public.audit_logs
    SET store_id = NULL
    WHERE store_id = p_target_store_id;

    -- 4. Delete grandchild tables that have RESTRICT FKs onto intermediate store-owned tables
    IF to_regclass('public.invoice_items') IS NOT NULL THEN
        DELETE FROM public.invoice_items WHERE invoice_id IN (SELECT id FROM public.invoices WHERE store_id = p_target_store_id);
    END IF;
    IF to_regclass('public.packing_slip_items') IS NOT NULL THEN
        DELETE FROM public.packing_slip_items WHERE packing_slip_id IN (SELECT id FROM public.packing_slips WHERE store_id = p_target_store_id);
    END IF;
    IF to_regclass('public.sales_order_items') IS NOT NULL THEN
        DELETE FROM public.sales_order_items WHERE sales_order_id IN (SELECT id FROM public.sales_orders WHERE store_id = p_target_store_id);
    END IF;
    IF to_regclass('public.purchase_order_items') IS NOT NULL THEN
        DELETE FROM public.purchase_order_items WHERE purchase_order_id IN (SELECT id FROM public.purchase_orders WHERE store_id = p_target_store_id);
    END IF;
    IF to_regclass('public.vendor_bill_items') IS NOT NULL THEN
        DELETE FROM public.vendor_bill_items WHERE vendor_bill_id IN (SELECT id FROM public.vendor_bills WHERE store_id = p_target_store_id);
    END IF;
    IF to_regclass('public.credit_note_items') IS NOT NULL THEN
        DELETE FROM public.credit_note_items WHERE credit_note_id IN (SELECT id FROM public.credit_notes WHERE store_id = p_target_store_id);
    END IF;
    IF to_regclass('public.debit_note_items') IS NOT NULL THEN
        DELETE FROM public.debit_note_items WHERE debit_note_id IN (SELECT id FROM public.debit_notes WHERE store_id = p_target_store_id);
    END IF;
    IF to_regclass('public.godown_transfer_items') IS NOT NULL THEN
        DELETE FROM public.godown_transfer_items WHERE transfer_id IN (SELECT id FROM public.godown_transfers WHERE store_id = p_target_store_id);
    END IF;
    IF to_regclass('public.stock_transfer_items') IS NOT NULL THEN
        DELETE FROM public.stock_transfer_items WHERE product_id IN (SELECT id FROM public.products WHERE store_id = p_target_store_id);
    END IF;
    IF to_regclass('public.price_list_items') IS NOT NULL THEN
        DELETE FROM public.price_list_items WHERE price_list_id IN (SELECT id FROM public.price_lists WHERE store_id = p_target_store_id);
    END IF;
    IF to_regclass('public.product_uom_tiers') IS NOT NULL THEN
        DELETE FROM public.product_uom_tiers WHERE product_id IN (SELECT id FROM public.products WHERE store_id = p_target_store_id);
    END IF;
    IF to_regclass('public.bom_kit_items') IS NOT NULL THEN
        DELETE FROM public.bom_kit_items WHERE bom_kit_id IN (SELECT id FROM public.bom_kits WHERE store_id = p_target_store_id);
    END IF;
    IF to_regclass('public.journal_lines') IS NOT NULL THEN
        DELETE FROM public.journal_lines WHERE journal_entry_id IN (SELECT id FROM public.journal_entries WHERE store_id = p_target_store_id);
    END IF;
    IF to_regclass('public.payslips') IS NOT NULL THEN
        DELETE FROM public.payslips WHERE payroll_run_id IN (SELECT id FROM public.payroll_runs WHERE store_id = p_target_store_id);
    END IF;
    IF to_regclass('public.project_milestones') IS NOT NULL THEN
        DELETE FROM public.project_milestones WHERE project_id IN (SELECT id FROM public.projects WHERE store_id = p_target_store_id);
    END IF;
    IF to_regclass('public.bank_statement_lines') IS NOT NULL THEN
        DELETE FROM public.bank_statement_lines WHERE bank_account_id IN (SELECT id FROM public.bank_accounts WHERE store_id = p_target_store_id);
    END IF;
    IF to_regclass('public.warehouse_stock') IS NOT NULL THEN
        DELETE FROM public.warehouse_stock WHERE warehouse_id IN (SELECT id FROM public.warehouses WHERE store_id = p_target_store_id);
    END IF;

    -- 5. Clear child tables referencing stores BEFORE units_of_measure / warehouses / accounts
    FOR v_rec IN
        SELECT unnest(ARRAY[
            'webhook_deliveries',
            'store_webhooks',
            'store_api_keys',
            'support_access_sessions',
            'store_entitlement_overrides',
            'store_settings',
            'bill_settlements',
            'bill_payments',
            'payment_receipts',
            'vendor_payments',
            'ledger_entries',
            'stock_movements',
            'stock_ledger',
            'inventory_costing_layers',
            'packing_slips',
            'invoices',
            'credit_notes',
            'debit_notes',
            'quotes',
            'recurring_profiles',
            'sales_orders',
            'purchase_orders',
            'vendor_bills',
            'godown_transfers',
            'volume_pricing_slabs',
            'party_price_list_assignments',
            'price_lists',
            'party_opening_bills',
            'party_followups',
            'cheques_pdc',
            'pdc_register',
            'voided_documents_archive',
            'approval_requests',
            'bom_recipes',
            'bom_components',
            'bom_kits',
            'product_sizes',
            'product_variants',
            'products',
            'product_categories',
            'parties',
            'salesmen',
            'areas',
            'districts',
            'expenses',
            'fixed_assets',
            'timesheets',
            'projects',
            'payroll_runs',
            'employees',
            'journal_entries',
            'bank_accounts',
            'exchange_rates',
            'financial_year_locks',
            'fiscal_years',
            'voucher_sequences',
            'warehouses',
            'units_of_measure',
            'staff_members',
            'user_stores',
            'branches',
            'documents'
        ]) AS tbl
    LOOP
        IF to_regclass('public.' || v_rec.tbl) IS NOT NULL THEN
            EXECUTE format('DELETE FROM public.%I WHERE store_id = $1', v_rec.tbl) USING p_target_store_id;
        END IF;
    END LOOP;

    -- Detach store default account pointers then purge accounts/groups
    UPDATE public.stores
    SET default_cash_account_id = NULL,
        default_sales_account_id = NULL
    WHERE id = p_target_store_id;

    IF to_regclass('public.ledger_accounts') IS NOT NULL THEN
        DELETE FROM public.ledger_accounts WHERE store_id = p_target_store_id;
    END IF;
    IF to_regclass('public.accounts') IS NOT NULL THEN
        DELETE FROM public.accounts WHERE store_id = p_target_store_id;
    END IF;
    IF to_regclass('public.account_groups') IS NOT NULL THEN
        DELETE FROM public.account_groups WHERE store_id = p_target_store_id;
    END IF;
    IF to_regclass('public.entity_code_sequences') IS NOT NULL THEN
        DELETE FROM public.entity_code_sequences WHERE scope_id = p_target_store_id;
    END IF;

    -- Catch any remaining public table with a store_id FK referencing public.stores (except audit_logs)
    FOR v_fk IN
        SELECT DISTINCT tc.table_name, kcu.column_name
        FROM information_schema.table_constraints tc
        JOIN information_schema.key_column_usage kcu
          ON tc.constraint_name = kcu.constraint_name AND tc.table_schema = kcu.table_schema
        JOIN information_schema.referential_constraints rc
          ON tc.constraint_name = rc.constraint_name AND tc.table_schema = rc.constraint_schema
        JOIN information_schema.constraint_column_usage ccu
          ON rc.unique_constraint_name = ccu.constraint_name AND rc.constraint_schema = ccu.constraint_schema
        WHERE tc.constraint_type = 'FOREIGN KEY'
          AND tc.table_schema = 'public'
          AND ccu.table_name = 'stores'
          AND tc.table_name <> 'audit_logs'
    LOOP
        EXECUTE format('DELETE FROM public.%I WHERE %I = $1', v_fk.table_name, v_fk.column_name)
            USING p_target_store_id;
    END LOOP;

    -- 6. Finally delete the store row itself (auth.users accounts stay untouched)
    DELETE FROM public.stores WHERE id = p_target_store_id;

    RETURN jsonb_build_object(
        'success', TRUE,
        'deleted_store_id', p_target_store_id,
        'deleted_store_name', v_store.name
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_delete_store_permanently(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_delete_store_permanently(UUID, TEXT) TO authenticated;

-- -----------------------------------------------------------------------------
-- 3. Customer Admin RPC: get_store_team_members(p_store_id)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_store_team_members(p_store_id UUID)
RETURNS TABLE(
    id UUID,
    user_id UUID,
    store_id UUID,
    role TEXT,
    is_active BOOLEAN,
    member_status TEXT,
    permissions_json JSONB,
    invited_by UUID,
    created_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ,
    full_name TEXT,
    email TEXT,
    phone TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    PERFORM public.assert_store_access(p_store_id, NULL, NULL, FALSE);

    IF NOT (
        public.is_store_admin(p_store_id)
        OR public.has_active_readonly_support_session(p_store_id)
    ) THEN
        RAISE EXCEPTION 'FORBIDDEN: Only Store Owner or Company Admin can view team members.';
    END IF;

    RETURN QUERY
    SELECT
        us.id,
        us.user_id,
        us.store_id,
        us.role::TEXT,
        COALESCE(us.is_active, TRUE) AS is_active,
        COALESCE(us.member_status, CASE WHEN COALESCE(us.is_active, TRUE) THEN 'ACTIVE' ELSE 'SUSPENDED' END)::TEXT AS member_status,
        COALESCE(us.permissions_json, '{}'::jsonb) AS permissions_json,
        us.invited_by,
        us.created_at,
        us.updated_at,
        COALESCE(
            NULLIF(TRIM(p.full_name), ''),
            NULLIF(TRIM(sm.name), ''),
            NULLIF(TRIM(au.raw_user_meta_data ->> 'full_name'), ''),
            SPLIT_PART(COALESCE(au.email, p.email, ''), '@', 1),
            'Team Member'
        )::TEXT AS full_name,
        COALESCE(NULLIF(TRIM(au.email), ''), NULLIF(TRIM(p.email), ''), NULLIF(TRIM(sm.email), ''), us.user_id::TEXT)::TEXT AS email,
        COALESCE(NULLIF(TRIM(p.phone), ''), NULLIF(TRIM(sm.phone), ''), '')::TEXT AS phone
    FROM public.user_stores us
    LEFT JOIN public.profiles p ON p.id = us.user_id
    LEFT JOIN auth.users au ON au.id = us.user_id
    LEFT JOIN LATERAL (
        SELECT s.name, s.email, s.phone
        FROM public.staff_members s
        WHERE s.store_id = p_store_id
          AND (s.user_id = us.user_id OR (au.email IS NOT NULL AND LOWER(s.email) = LOWER(au.email)))
        ORDER BY s.created_at DESC
        LIMIT 1
    ) sm ON TRUE
    WHERE us.store_id = p_store_id
    ORDER BY
        CASE WHEN us.role = 'OWNER' THEN 0 WHEN us.role = 'COMPANY_ADMIN' THEN 1 ELSE 2 END,
        us.created_at ASC;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_store_team_members(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_store_team_members(UUID) TO authenticated;

-- -----------------------------------------------------------------------------
-- 4. Customer Admin RPC: get_store_audit_timeline(...)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_store_audit_timeline(
    p_store_id UUID,
    p_actor_id UUID DEFAULT NULL,
    p_action_group TEXT DEFAULT 'ALL',
    p_from_date DATE DEFAULT NULL,
    p_to_date DATE DEFAULT NULL,
    p_limit INT DEFAULT 50,
    p_offset INT DEFAULT 0
)
RETURNS TABLE(
    id UUID,
    store_id UUID,
    actor_id UUID,
    actor_name TEXT,
    actor_email TEXT,
    user_role TEXT,
    action TEXT,
    action_group TEXT,
    target_type TEXT,
    target_id TEXT,
    before_json JSONB,
    metadata_json JSONB,
    created_at TIMESTAMPTZ,
    total_count BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_group TEXT := UPPER(TRIM(COALESCE(p_action_group, 'ALL')));
    v_limit INT := LEAST(200, GREATEST(1, COALESCE(p_limit, 50)));
    v_offset INT := GREATEST(0, COALESCE(p_offset, 0));
BEGIN
    PERFORM public.assert_store_access(p_store_id, NULL, NULL, FALSE);

    IF NOT (
        public.is_store_admin(p_store_id)
        OR public.has_active_readonly_support_session(p_store_id)
    ) THEN
        RAISE EXCEPTION 'FORBIDDEN: Only Store Owner or Company Admin can inspect activity timeline.';
    END IF;

    RETURN QUERY
    WITH base AS (
        SELECT
            al.id,
            al.store_id,
            COALESCE(
                al.user_id,
                CASE
                    WHEN COALESCE(al.new_state ->> 'actor_user_id', al.after_data ->> 'actor_user_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    THEN COALESCE(al.new_state ->> 'actor_user_id', al.after_data ->> 'actor_user_id')::UUID
                    ELSE NULL
                END
            ) AS resolved_actor_id,
            COALESCE(al.user_role, 'STAFF')::TEXT AS user_role,
            al.action::TEXT AS action,
            COALESCE(al.table_name, al.entity_name, 'system')::TEXT AS target_type,
            COALESCE(al.record_id, al.entity_id, '')::TEXT AS target_id,
            COALESCE(al.before_data, al.previous_state) AS before_json,
            COALESCE(al.after_data, al.new_state) AS metadata_json,
            COALESCE(al.created_at, al.timestamp, NOW()) AS evt_time,
            CASE
                WHEN al.action ILIKE '%VOID%' OR al.action ILIKE '%CANCEL%' THEN 'VOID'
                WHEN al.action IN ('DELETE', 'SOFT_DELETE', 'HARD_DELETE')
                  OR al.action ILIKE '%DELETED%'
                  OR al.action ILIKE '%REMOVED%' THEN 'DELETE'
                WHEN al.action ILIKE '%PIN%'
                  OR al.action ILIKE '%LOCK%'
                  OR al.action ILIKE '%SUPPORT%'
                  OR al.action ILIKE '%LICENSE%'
                  OR al.action ILIKE '%ENTITLEMENT%'
                  OR al.action ILIKE '%API_KEY%'
                  OR al.action ILIKE '%WEBHOOK%'
                  OR al.action ILIKE '%MEMBER_%'
                  OR al.action ILIKE '%SUBSCRIPTION%'
                  OR al.action ILIKE '%COMPANY_%' THEN 'SECURITY'
                WHEN al.action IN ('UPDATE', 'EDIT')
                  OR al.action ILIKE '%UPDATED%'
                  OR al.action ILIKE '%EXTENDED%'
                  OR al.action ILIKE '%CHANGED%' THEN 'EDIT'
                ELSE 'CREATE'
            END AS resolved_group
        FROM public.audit_logs al
        WHERE al.store_id = p_store_id
          AND (p_from_date IS NULL OR COALESCE(al.created_at, al.timestamp) >= p_from_date::TIMESTAMPTZ)
          AND (p_to_date IS NULL OR COALESCE(al.created_at, al.timestamp) < (p_to_date + 1)::TIMESTAMPTZ)
    )
    SELECT
        b.id,
        b.store_id,
        b.resolved_actor_id AS actor_id,
        COALESCE(
            NULLIF(TRIM(p.full_name), ''),
            NULLIF(TRIM(au.raw_user_meta_data ->> 'full_name'), ''),
            SPLIT_PART(COALESCE(au.email, p.email, ''), '@', 1),
            CASE WHEN b.user_role = 'SUPER_ADMIN' THEN 'Platform Super Admin' ELSE 'System / RPC' END
        )::TEXT AS actor_name,
        COALESCE(NULLIF(TRIM(au.email), ''), NULLIF(TRIM(p.email), ''), '')::TEXT AS actor_email,
        b.user_role,
        b.action,
        b.resolved_group::TEXT AS action_group,
        b.target_type,
        b.target_id,
        b.before_json,
        b.metadata_json,
        b.evt_time AS created_at,
        COUNT(*) OVER() AS total_count
    FROM base b
    LEFT JOIN public.profiles p ON p.id = b.resolved_actor_id
    LEFT JOIN auth.users au ON au.id = b.resolved_actor_id
    WHERE (p_actor_id IS NULL OR b.resolved_actor_id = p_actor_id)
      AND (v_group = 'ALL' OR b.resolved_group = v_group)
    ORDER BY b.evt_time DESC
    LIMIT v_limit
    OFFSET v_offset;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_store_audit_timeline(UUID, UUID, TEXT, DATE, DATE, INT, INT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_store_audit_timeline(UUID, UUID, TEXT, DATE, DATE, INT, INT) TO authenticated;

-- -----------------------------------------------------------------------------
-- 5. Customer Admin RPC: request_store_upgrade_atomic(...)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.request_store_upgrade_atomic(
    p_store_id UUID,
    p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor UUID := auth.uid();
    v_store RECORD;
BEGIN
    PERFORM public.assert_store_access(p_store_id, NULL, NULL, FALSE);

    IF public.has_active_readonly_support_session(p_store_id) THEN
        RAISE EXCEPTION 'READ_ONLY_SUPPORT_MODE: Support sessions cannot trigger upgrade requests.';
    END IF;

    IF NOT public.is_store_admin(p_store_id) THEN
        RAISE EXCEPTION 'FORBIDDEN: Only Store Owner or Company Admin can request a plan upgrade.';
    END IF;

    SELECT id, name, trade_name, plan_code, license_status, subscription_expires_at, max_users
    INTO v_store
    FROM public.stores
    WHERE id = p_store_id;

    INSERT INTO public.audit_logs (
        store_id, user_id, user_role, entity_name, entity_id, table_name, record_id,
        action, new_state, timestamp, created_at
    ) VALUES (
        p_store_id,
        v_actor,
        'COMPANY_ADMIN',
        'stores',
        p_store_id::TEXT,
        'stores',
        p_store_id::TEXT,
        'SUBSCRIPTION_UPGRADE_REQUESTED',
        jsonb_build_object(
            'actor_user_id', v_actor,
            'store_name', COALESCE(v_store.trade_name, v_store.name),
            'plan_code', v_store.plan_code,
            'license_status', v_store.license_status,
            'subscription_expires_at', v_store.subscription_expires_at,
            'max_users', v_store.max_users,
            'note', NULLIF(TRIM(COALESCE(p_note, '')), ''),
            'requested_at', NOW()
        ),
        NOW(),
        NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'store_id', p_store_id,
        'plan_code', v_store.plan_code,
        'license_status', v_store.license_status
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.request_store_upgrade_atomic(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.request_store_upgrade_atomic(UUID, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
