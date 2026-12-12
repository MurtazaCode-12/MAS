-- =============================================================================
-- Migration 1009: Super Admin Hardening (Server-Side RBAC, Atomic Tenant
-- Provisioning Seeder, Live Kill-Switches, Zero Hard-Delete & Expiring
-- Read-Only Support Access Sessions)
-- =============================================================================

-- =============================================================================
-- 0. Canonical Super Admin Helper (Strict JWT app_metadata ONLY — never user_metadata)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.is_platform_super_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
    SELECT auth.uid() IS NOT NULL
       AND COALESCE((auth.jwt() -> 'app_metadata' ->> 'is_super_admin')::BOOLEAN, FALSE) = TRUE;
$$;

CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
    SELECT public.is_platform_super_admin();
$$;

-- 1. Schema extensions (safe & idempotent)
ALTER TABLE public.audit_logs
    ALTER COLUMN action TYPE VARCHAR(120);

ALTER TABLE public.store_settings
    ADD COLUMN IF NOT EXISTS current_financial_year TEXT NOT NULL DEFAULT '26-27',
    ADD COLUMN IF NOT EXISTS is_pin_configured BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.parties
    ADD COLUMN IF NOT EXISTS is_cash_counter BOOLEAN NOT NULL DEFAULT FALSE;

UPDATE public.parties
SET is_cash_counter = TRUE
WHERE code IN ('CASH-COUNTER', 'CUST-CASH')
  AND is_cash_counter = FALSE;

-- Expiring Read-Only Support Sessions Table
CREATE TABLE IF NOT EXISTS public.support_access_sessions (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    super_admin_id UUID NOT NULL REFERENCES auth.users(id),
    store_id UUID NOT NULL REFERENCES public.stores(id),
    reason TEXT NOT NULL CHECK (char_length(trim(reason)) >= 8),
    mode TEXT NOT NULL DEFAULT 'READ_ONLY' CHECK (mode = 'READ_ONLY'),
    started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    expires_at TIMESTAMPTZ NOT NULL,
    ended_at TIMESTAMPTZ DEFAULT NULL
);

CREATE INDEX IF NOT EXISTS idx_support_access_sessions_lookup
    ON public.support_access_sessions (super_admin_id, store_id, expires_at)
    WHERE ended_at IS NULL;

ALTER TABLE public.support_access_sessions ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS support_sessions_select_policy ON public.support_access_sessions;
CREATE POLICY support_sessions_select_policy ON public.support_access_sessions
    FOR SELECT TO authenticated
    USING (
        (super_admin_id = auth.uid() AND public.is_platform_super_admin())
        OR EXISTS (
            SELECT 1 FROM public.user_stores us
            WHERE us.store_id = support_access_sessions.store_id
              AND us.user_id = auth.uid()
              AND COALESCE(us.is_active, FALSE) = TRUE
              AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
              AND us.role IN ('OWNER', 'COMPANY_ADMIN')
        )
    );

-- Hard-Delete Store Protection Trigger (stores can only be SUSPENDED or REVOKED)
CREATE OR REPLACE FUNCTION public.prevent_store_hard_delete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    RAISE EXCEPTION 'FORBIDDEN: Hard-deleting stores is prohibited. Transition license_status to SUSPENDED or REVOKED instead.';
END;
$function$;

DROP TRIGGER IF EXISTS trg_prevent_store_hard_delete ON public.stores;
CREATE TRIGGER trg_prevent_store_hard_delete
    BEFORE DELETE ON public.stores
    FOR EACH ROW
    EXECUTE FUNCTION public.prevent_store_hard_delete();

-- =============================================================================
-- 2. Read-Only Support Session Helper & Live License Checkers
-- =============================================================================
CREATE OR REPLACE FUNCTION public.has_active_readonly_support_session(p_store_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
    SELECT auth.uid() IS NOT NULL
       AND p_store_id IS NOT NULL
       AND public.is_platform_super_admin()
       AND EXISTS (
           SELECT 1 FROM public.support_access_sessions sas
           WHERE sas.super_admin_id = auth.uid()
             AND sas.store_id = p_store_id
             AND sas.mode = 'READ_ONLY'
             AND sas.ended_at IS NULL
             AND sas.expires_at > NOW()
       );
$$;

-- Reads live stores table to enforce SUSPENDED/REVOKED & expired windows on EVERY query
CREATE OR REPLACE FUNCTION public.is_store_live_unlocked(p_store_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_store RECORD;
    v_effective TEXT;
BEGIN
    IF p_store_id IS NULL THEN
        RETURN FALSE;
    END IF;

    SELECT license_status, license_type, subscription_expires_at, grace_until, license_expires_at
    INTO v_store
    FROM public.stores
    WHERE id = p_store_id;

    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

    v_effective := COALESCE(v_store.license_status, 'ACTIVE');
    IF v_store.license_type = 'SUSPENDED' THEN
        v_effective := 'SUSPENDED';
    ELSIF v_store.license_type = 'EXPIRED' AND v_effective = 'ACTIVE' THEN
        v_effective := 'RESTRICTED';
    END IF;

    IF v_effective IN ('SUSPENDED', 'REVOKED') THEN
        RETURN FALSE;
    END IF;

    IF v_effective = 'GRACE_PERIOD' THEN
        IF v_store.grace_until IS NOT NULL AND NOW() > v_store.grace_until THEN
            RETURN FALSE;
        END IF;
        RETURN TRUE;
    END IF;

    IF v_effective = 'ACTIVE' THEN
        IF v_store.subscription_expires_at IS NOT NULL AND NOW() > v_store.subscription_expires_at THEN
            IF v_store.grace_until IS NOT NULL AND NOW() <= v_store.grace_until THEN
                RETURN TRUE;
            END IF;
            RETURN FALSE;
        END IF;
        IF v_store.license_type <> 'ACTIVE_PERPETUAL' AND v_store.license_expires_at IS NOT NULL AND NOW() > v_store.license_expires_at THEN
            IF v_store.grace_until IS NOT NULL AND NOW() <= v_store.grace_until THEN
                RETURN TRUE;
            END IF;
            RETURN FALSE;
        END IF;
    END IF;

    RETURN TRUE;
END;
$function$;

CREATE OR REPLACE FUNCTION public.is_store_accessible(check_store_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
    SELECT CASE
        WHEN auth.uid() IS NULL OR check_store_id IS NULL THEN FALSE
        WHEN public.is_platform_super_admin() THEN public.has_active_readonly_support_session(check_store_id)
        ELSE public.is_store_live_unlocked(check_store_id)
         AND EXISTS (
             SELECT 1
             FROM public.user_stores us
             WHERE us.user_id = auth.uid()
               AND us.store_id = check_store_id
               AND COALESCE(us.is_active, FALSE) = TRUE
               AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
         )
    END;
$$;

CREATE OR REPLACE FUNCTION public.is_store_writable(check_store_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_store RECORD;
    v_effective TEXT;
BEGIN
    IF auth.uid() IS NULL OR check_store_id IS NULL THEN
        RETURN FALSE;
    END IF;

    -- Super Admin NEVER has write access on client accounting tables
    IF public.is_platform_super_admin() THEN
        RETURN FALSE;
    END IF;

    IF NOT EXISTS (
        SELECT 1
        FROM public.user_stores us
        WHERE us.user_id = auth.uid()
          AND us.store_id = check_store_id
          AND COALESCE(us.is_active, FALSE) = TRUE
          AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
    ) THEN
        RETURN FALSE;
    END IF;

    IF NOT public.is_store_live_unlocked(check_store_id) THEN
        RETURN FALSE;
    END IF;

    SELECT license_status, license_type
    INTO v_store
    FROM public.stores
    WHERE id = check_store_id;

    v_effective := COALESCE(v_store.license_status, 'ACTIVE');
    IF v_store.license_type = 'EXPIRED' AND v_effective = 'ACTIVE' THEN
        v_effective := 'RESTRICTED';
    END IF;

    IF v_effective IN ('RESTRICTED', 'SUSPENDED', 'REVOKED', 'PENDING_ONBOARDING') THEN
        RETURN FALSE;
    END IF;

    RETURN TRUE;
END;
$function$;

-- Update assert_store_access: Super Admin strictly blocked from writes (READ_ONLY_SUPPORT_MODE)
CREATE OR REPLACE FUNCTION public.assert_store_access(
    p_store_id UUID,
    p_required_permission TEXT DEFAULT NULL,
    p_required_feature TEXT DEFAULT NULL,
    p_require_write BOOLEAN DEFAULT FALSE
)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_is_service BOOLEAN;
    v_is_super BOOLEAN := FALSE;
    v_store RECORD;
    v_member RECORD;
    v_override_enabled BOOLEAN;
    v_has_override BOOLEAN := FALSE;
    v_effective_status TEXT;
BEGIN
    IF p_store_id IS NULL THEN
        RAISE EXCEPTION 'Missing store_id.';
    END IF;

    v_is_service := (
        COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), COALESCE(auth.jwt() ->> 'role', '')) = 'service_role'
        OR (
            session_user IN ('postgres', 'supabase_admin')
            AND v_uid IS NULL
            AND COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '') = ''
        )
    );

    IF NOT v_is_service THEN
        IF v_uid IS NULL THEN
            RAISE EXCEPTION 'AUTH_REQUIRED: Active authenticated session is required.';
        END IF;

        v_is_super := public.is_platform_super_admin();
        IF v_is_super THEN
            IF p_require_write THEN
                RAISE EXCEPTION 'READ_ONLY_SUPPORT_MODE: Support sessions cannot modify client accounting data.';
            END IF;
            IF NOT public.has_active_readonly_support_session(p_store_id) THEN
                RAISE EXCEPTION 'READ_ONLY_SUPPORT_MODE: Active read-only support session required to view client data.';
            END IF;
        ELSE
            SELECT id, role, is_active, member_status, permissions_json
            INTO v_member
            FROM public.user_stores
            WHERE user_id = v_uid
              AND store_id = p_store_id
            LIMIT 1;

            IF NOT FOUND OR NOT COALESCE(v_member.is_active, FALSE) OR COALESCE(v_member.member_status, 'ACTIVE') <> 'ACTIVE' THEN
                RAISE EXCEPTION 'ACCESS_DENIED: Active membership in store % is required.', p_store_id;
            END IF;
        END IF;
    END IF;

    -- Live License & Lifecycle Check (never relies on stale client/JWT state)
    SELECT
        id, license_status, license_type, plan_code,
        subscription_expires_at, grace_until, license_expires_at, enabled_modules
    INTO v_store
    FROM public.stores
    WHERE id = p_store_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'STORE_NOT_FOUND: Store % does not exist.', p_store_id;
    END IF;

    v_effective_status := COALESCE(v_store.license_status, 'ACTIVE');
    IF v_store.license_type = 'SUSPENDED' THEN
        v_effective_status := 'SUSPENDED';
    ELSIF v_store.license_type = 'EXPIRED' AND v_effective_status = 'ACTIVE' THEN
        v_effective_status := 'RESTRICTED';
    END IF;

    IF v_effective_status IN ('SUSPENDED', 'REVOKED') THEN
        RAISE EXCEPTION 'LICENSE_LOCKED: Store subscription status is %. Contact MCodes Support.', v_effective_status;
    END IF;

    IF v_effective_status = 'GRACE_PERIOD' THEN
        IF v_store.grace_until IS NOT NULL AND NOW() > v_store.grace_until THEN
            RAISE EXCEPTION 'LICENSE_LOCKED: Grace period expired on %. Renewal required.', v_store.grace_until;
        END IF;
    ELSIF v_effective_status = 'ACTIVE' THEN
        IF v_store.subscription_expires_at IS NOT NULL AND NOW() > v_store.subscription_expires_at THEN
            IF v_store.grace_until IS NOT NULL AND NOW() <= v_store.grace_until THEN
                v_effective_status := 'GRACE_PERIOD';
            ELSE
                RAISE EXCEPTION 'LICENSE_LOCKED: Subscription expired on %. Renewal required.', v_store.subscription_expires_at;
            END IF;
        ELSIF v_store.license_type <> 'ACTIVE_PERPETUAL' AND v_store.license_expires_at IS NOT NULL AND NOW() > v_store.license_expires_at THEN
            IF v_store.grace_until IS NOT NULL AND NOW() <= v_store.grace_until THEN
                v_effective_status := 'GRACE_PERIOD';
            ELSE
                RAISE EXCEPTION 'LICENSE_LOCKED: Subscription expired on %.', v_store.license_expires_at;
            END IF;
        END IF;
    END IF;

    IF v_effective_status = 'PENDING_ONBOARDING' AND p_require_write THEN
        RAISE EXCEPTION 'PENDING_ONBOARDING: Complete initial company setup before creating financial records.';
    END IF;

    IF v_effective_status = 'RESTRICTED' AND p_require_write AND COALESCE(p_required_permission, '') <> 'exports.run' THEN
        RAISE EXCEPTION 'LICENSE_RESTRICTED: Subscription is in Restricted mode. Historical reads and statutory exports remain enabled.';
    END IF;

    IF p_required_feature IS NOT NULL THEN
        SELECT is_enabled INTO v_override_enabled
        FROM public.store_entitlement_overrides
        WHERE store_id = p_store_id
          AND feature_key = p_required_feature
          AND (expires_at IS NULL OR expires_at > NOW())
        LIMIT 1;

        IF FOUND THEN
            v_has_override := TRUE;
            IF NOT v_override_enabled THEN
                RAISE EXCEPTION 'FEATURE_DISABLED: Feature "%" is disabled for this tenant.', p_required_feature;
            END IF;
        END IF;

        IF NOT v_has_override THEN
            IF NOT public.plan_default_feature_enabled(v_store.plan_code, p_required_feature) THEN
                RAISE EXCEPTION 'PLAN_UPGRADE_REQUIRED: Feature "%" is not included in plan "%".', p_required_feature, v_store.plan_code;
            END IF;

            IF p_required_feature = 'estimate_memo_mode' AND v_store.enabled_modules IS NOT NULL THEN
                IF COALESCE((v_store.enabled_modules ->> 'estimate_memos')::BOOLEAN, TRUE) = FALSE THEN
                    RAISE EXCEPTION 'FEATURE_DISABLED: Estimate Memo mode is disabled in company settings.';
                END IF;
            END IF;
        END IF;
    END IF;

    IF NOT v_is_service AND NOT v_is_super AND p_required_permission IS NOT NULL THEN
        IF COALESCE(v_member.role, '') NOT IN ('OWNER', 'COMPANY_ADMIN') THEN
            IF COALESCE((v_member.permissions_json ->> p_required_permission)::BOOLEAN, FALSE) IS DISTINCT FROM TRUE THEN
                RAISE EXCEPTION 'PERMISSION_DENIED: Missing required permission "%".', p_required_permission;
            END IF;
        END IF;
    END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.guard_stores_license_columns()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_is_privileged BOOLEAN;
BEGIN
    v_is_privileged := (
        COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), COALESCE(auth.jwt() ->> 'role', '')) = 'service_role'
        OR (
            session_user IN ('postgres', 'supabase_admin')
            AND auth.uid() IS NULL
            AND COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '') = ''
        )
        OR public.is_platform_super_admin()
    );

    IF NOT v_is_privileged THEN
        IF NEW.license_status IS DISTINCT FROM OLD.license_status
           OR NEW.one_time_paid_amount_paise IS DISTINCT FROM OLD.one_time_paid_amount_paise
           OR NEW.one_time_paid_at IS DISTINCT FROM OLD.one_time_paid_at
           OR NEW.plan_code IS DISTINCT FROM OLD.plan_code
           OR NEW.billing_cycle IS DISTINCT FROM OLD.billing_cycle
           OR NEW.subscription_expires_at IS DISTINCT FROM OLD.subscription_expires_at
           OR NEW.grace_until IS DISTINCT FROM OLD.grace_until
           OR NEW.max_users IS DISTINCT FROM OLD.max_users
           OR NEW.license_type IS DISTINCT FROM OLD.license_type
           OR NEW.license_expires_at IS DISTINCT FROM OLD.license_expires_at THEN
            RAISE EXCEPTION 'FORBIDDEN_LICENSE_MUTATION: Licensing and subscription fields may only be modified by MCodes Super Admin.';
        END IF;
    END IF;

    RETURN NEW;
END;
$function$;

-- =============================================================================
-- 4. Strict Split RLS Policies on Client Accounting Tables (Zero Super-Admin Writes)
-- =============================================================================
DO $$
DECLARE
    v_tbl TEXT;
    v_pol RECORD;
    v_direct_tables TEXT[] := ARRAY[
        'invoices', 'ledger_entries', 'stock_movements',
        'parties', 'party_opening_bills', 'products', 'product_sizes'
    ];
BEGIN
    FOREACH v_tbl IN ARRAY v_direct_tables LOOP
        FOR v_pol IN
            SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = v_tbl
        LOOP
            EXECUTE format('DROP POLICY IF EXISTS %I ON public.%I', v_pol.policyname, v_tbl);
        END LOOP;

        EXECUTE format(
            'CREATE POLICY %I ON public.%I FOR SELECT TO authenticated USING (public.is_store_accessible(store_id))',
            'rls_' || v_tbl || '_select', v_tbl
        );
        EXECUTE format(
            'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (NOT public.is_platform_super_admin() AND public.is_store_writable(store_id))',
            'rls_' || v_tbl || '_insert', v_tbl
        );
        EXECUTE format(
            'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (NOT public.is_platform_super_admin() AND public.is_store_writable(store_id)) WITH CHECK (NOT public.is_platform_super_admin() AND public.is_store_writable(store_id))',
            'rls_' || v_tbl || '_update', v_tbl
        );
        EXECUTE format(
            'CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (NOT public.is_platform_super_admin() AND public.is_store_writable(store_id))',
            'rls_' || v_tbl || '_delete', v_tbl
        );
    END LOOP;

    -- invoice_items (inherits via invoices.store_id)
    FOR v_pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'invoice_items' LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.invoice_items', v_pol.policyname);
    END LOOP;
    CREATE POLICY rls_invoice_items_select ON public.invoice_items
        FOR SELECT TO authenticated
        USING (EXISTS (SELECT 1 FROM public.invoices inv WHERE inv.id = invoice_items.invoice_id AND public.is_store_accessible(inv.store_id)));
    CREATE POLICY rls_invoice_items_insert ON public.invoice_items
        FOR INSERT TO authenticated
        WITH CHECK (NOT public.is_platform_super_admin() AND EXISTS (SELECT 1 FROM public.invoices inv WHERE inv.id = invoice_items.invoice_id AND public.is_store_writable(inv.store_id)));
    CREATE POLICY rls_invoice_items_update ON public.invoice_items
        FOR UPDATE TO authenticated
        USING (NOT public.is_platform_super_admin() AND EXISTS (SELECT 1 FROM public.invoices inv WHERE inv.id = invoice_items.invoice_id AND public.is_store_writable(inv.store_id)))
        WITH CHECK (NOT public.is_platform_super_admin() AND EXISTS (SELECT 1 FROM public.invoices inv WHERE inv.id = invoice_items.invoice_id AND public.is_store_writable(inv.store_id)));
    CREATE POLICY rls_invoice_items_delete ON public.invoice_items
        FOR DELETE TO authenticated
        USING (NOT public.is_platform_super_admin() AND EXISTS (SELECT 1 FROM public.invoices inv WHERE inv.id = invoice_items.invoice_id AND public.is_store_writable(inv.store_id)));

    -- bank_statement_lines (inherits via bank_accounts.store_id)
    FOR v_pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bank_statement_lines' LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.bank_statement_lines', v_pol.policyname);
    END LOOP;
    CREATE POLICY rls_bank_statement_lines_select ON public.bank_statement_lines
        FOR SELECT TO authenticated
        USING (EXISTS (SELECT 1 FROM public.bank_accounts ba WHERE ba.id = bank_statement_lines.bank_account_id AND public.is_store_accessible(ba.store_id)));
    CREATE POLICY rls_bank_statement_lines_insert ON public.bank_statement_lines
        FOR INSERT TO authenticated
        WITH CHECK (NOT public.is_platform_super_admin() AND EXISTS (SELECT 1 FROM public.bank_accounts ba WHERE ba.id = bank_statement_lines.bank_account_id AND public.is_store_writable(ba.store_id)));
    CREATE POLICY rls_bank_statement_lines_update ON public.bank_statement_lines
        FOR UPDATE TO authenticated
        USING (NOT public.is_platform_super_admin() AND EXISTS (SELECT 1 FROM public.bank_accounts ba WHERE ba.id = bank_statement_lines.bank_account_id AND public.is_store_writable(ba.store_id)))
        WITH CHECK (NOT public.is_platform_super_admin() AND EXISTS (SELECT 1 FROM public.bank_accounts ba WHERE ba.id = bank_statement_lines.bank_account_id AND public.is_store_writable(ba.store_id)));
    CREATE POLICY rls_bank_statement_lines_delete ON public.bank_statement_lines
        FOR DELETE TO authenticated
        USING (NOT public.is_platform_super_admin() AND EXISTS (SELECT 1 FROM public.bank_accounts ba WHERE ba.id = bank_statement_lines.bank_account_id AND public.is_store_writable(ba.store_id)));
END $$;

CREATE OR REPLACE FUNCTION public.is_store_admin(p_store_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
    SELECT auth.uid() IS NOT NULL
       AND p_store_id IS NOT NULL
       AND EXISTS (
           SELECT 1 FROM public.user_stores us
           WHERE us.store_id = p_store_id
             AND us.user_id = auth.uid()
             AND COALESCE(us.is_active, FALSE) = TRUE
             AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
             AND us.role IN ('OWNER', 'COMPANY_ADMIN')
       );
$$;

-- Update stores RLS: active members can SELECT their store row (so SUSPENDED renders lock UI); zero DELETE policy
DROP POLICY IF EXISTS tenant_stores_select_policy ON public.stores;
CREATE POLICY tenant_stores_select_policy ON public.stores
    FOR SELECT TO authenticated
    USING (
        public.is_platform_super_admin()
        OR EXISTS (
            SELECT 1 FROM public.user_stores us
            WHERE us.store_id = stores.id
              AND us.user_id = auth.uid()
              AND COALESCE(us.is_active, FALSE) = TRUE
              AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
        )
    );

-- Fix user_stores self-referential RLS recursion cleanly via SECURITY DEFINER helpers
DROP POLICY IF EXISTS user_stores_select_policy ON public.user_stores;
DROP POLICY IF EXISTS user_stores_write_policy ON public.user_stores;
DROP POLICY IF EXISTS user_stores_insert_policy ON public.user_stores;
DROP POLICY IF EXISTS user_stores_update_policy ON public.user_stores;
DROP POLICY IF EXISTS user_stores_delete_policy ON public.user_stores;

CREATE POLICY user_stores_select_policy ON public.user_stores
    FOR SELECT TO authenticated
    USING (
        user_id = auth.uid()
        OR public.is_platform_super_admin()
        OR public.is_store_admin(store_id)
    );

CREATE POLICY user_stores_insert_policy ON public.user_stores
    FOR INSERT TO authenticated
    WITH CHECK (
        public.is_platform_super_admin()
        OR public.is_store_admin(store_id)
    );

CREATE POLICY user_stores_update_policy ON public.user_stores
    FOR UPDATE TO authenticated
    USING (
        public.is_platform_super_admin()
        OR public.is_store_admin(store_id)
    )
    WITH CHECK (
        public.is_platform_super_admin()
        OR public.is_store_admin(store_id)
    );

CREATE POLICY user_stores_delete_policy ON public.user_stores
    FOR DELETE TO authenticated
    USING (
        public.is_platform_super_admin()
        OR public.is_store_admin(store_id)
    );

DROP POLICY IF EXISTS tenant_stores_update_policy ON public.stores;
CREATE POLICY tenant_stores_update_policy ON public.stores
    FOR UPDATE TO authenticated
    USING (
        NOT public.is_platform_super_admin()
        AND public.is_store_live_unlocked(stores.id)
        AND EXISTS (
            SELECT 1 FROM public.user_stores us
            WHERE us.store_id = stores.id
              AND us.user_id = auth.uid()
              AND COALESCE(us.is_active, FALSE) = TRUE
              AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
              AND us.role IN ('OWNER', 'COMPANY_ADMIN')
        )
    )
    WITH CHECK (
        NOT public.is_platform_super_admin()
        AND public.is_store_live_unlocked(stores.id)
        AND EXISTS (
            SELECT 1 FROM public.user_stores us
            WHERE us.store_id = stores.id
              AND us.user_id = auth.uid()
              AND COALESCE(us.is_active, FALSE) = TRUE
              AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
              AND us.role IN ('OWNER', 'COMPANY_ADMIN')
        )
    );

-- =============================================================================
-- 5. Complete Standard Chart of Accounts Seeder (including Transport Charges)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.seed_store_ledger_accounts(p_store_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    INSERT INTO public.ledger_accounts (store_id, code, name, account_group, sub_group, is_system_account, is_active)
    VALUES
        (p_store_id, 'ACC-DEBTORS', 'Sundry Debtors', 'ASSET', 'Current Assets', TRUE, TRUE),
        (p_store_id, 'ACC-CASH', 'Cash-in-Hand', 'ASSET', 'Cash-in-Hand', TRUE, TRUE),
        (p_store_id, 'ACC-BANK', 'Primary Bank Account', 'ASSET', 'Bank Accounts', TRUE, TRUE),
        (p_store_id, 'ACC-STOCK', 'Closing Stock', 'ASSET', 'Current Assets', TRUE, TRUE),
        (p_store_id, 'ACC-CGST-IN', 'Input CGST', 'ASSET', 'Duties & Taxes', TRUE, TRUE),
        (p_store_id, 'ACC-SGST-IN', 'Input SGST', 'ASSET', 'Duties & Taxes', TRUE, TRUE),
        (p_store_id, 'ACC-IGST-IN', 'Input IGST', 'ASSET', 'Duties & Taxes', TRUE, TRUE),

        (p_store_id, 'ACC-CREDITORS', 'Sundry Creditors', 'LIABILITY', 'Current Liabilities', TRUE, TRUE),
        (p_store_id, 'ACC-CGST-OUT', 'Output CGST', 'LIABILITY', 'Duties & Taxes', TRUE, TRUE),
        (p_store_id, 'ACC-SGST-OUT', 'Output SGST', 'LIABILITY', 'Duties & Taxes', TRUE, TRUE),
        (p_store_id, 'ACC-IGST-OUT', 'Output IGST', 'LIABILITY', 'Duties & Taxes', TRUE, TRUE),

        (p_store_id, 'ACC-SALES', 'Sales Account', 'INCOME', 'Sales Accounts', TRUE, TRUE),
        (p_store_id, 'ACC-SALES-TAX', 'Tax Invoice Sales', 'INCOME', 'Sales Accounts', TRUE, TRUE),
        (p_store_id, 'ACC-SALES-MEMO', 'Estimate Memo Sales', 'INCOME', 'Sales Accounts', TRUE, TRUE),
        (p_store_id, 'ACC-FREIGHT-RECOVERY', 'Freight & Forwarding', 'INCOME', 'Direct Income', TRUE, TRUE),
        (p_store_id, 'ACC-TRANSPORT', 'Transport Charges', 'INCOME', 'Direct Income', TRUE, TRUE),
        (p_store_id, 'ACC-ROUNDOFF-INCOME', 'Round-Off Income', 'INCOME', 'Indirect Income', TRUE, TRUE),

        (p_store_id, 'ACC-PURCHASES', 'Purchase Account', 'EXPENSE', 'Purchase Accounts', TRUE, TRUE),
        (p_store_id, 'ACC-DIRECT-EXP', 'Direct Expenses', 'EXPENSE', 'Direct Expenses', TRUE, TRUE),
        (p_store_id, 'ACC-DISC-ALLOWED', 'Discount Allowed', 'EXPENSE', 'Indirect Expenses', TRUE, TRUE),
        (p_store_id, 'ACC-ROUNDOFF-EXPENSE', 'Round-Off Expense', 'EXPENSE', 'Indirect Expenses', TRUE, TRUE),
        (p_store_id, 'ACC-ROUNDOFF', 'Round Off', 'EXPENSE', 'Indirect Expenses', TRUE, TRUE),

        (p_store_id, 'ACC-CAPITAL', 'Owner Capital Account', 'EQUITY', 'Capital Account', TRUE, TRUE),
        (p_store_id, 'ACC-RETAINED-EARNINGS', 'Retained Earnings', 'EQUITY', 'Reserves & Surplus', TRUE, TRUE)
    ON CONFLICT (store_id, code) DO NOTHING;
END;
$function$;

-- =============================================================================
-- 6. Server-Verified Super Admin RPCs
-- =============================================================================
CREATE OR REPLACE FUNCTION public.admin_list_stores_summary()
RETURNS TABLE (
    id UUID,
    code VARCHAR,
    name VARCHAR,
    trade_name VARCHAR,
    legal_name VARCHAR,
    gstin VARCHAR,
    city VARCHAR,
    state VARCHAR,
    state_code VARCHAR,
    owner_name VARCHAR,
    owner_email VARCHAR,
    owner_phone VARCHAR,
    license_status TEXT,
    license_type VARCHAR,
    plan_code TEXT,
    billing_cycle TEXT,
    subscription_expires_at TIMESTAMPTZ,
    grace_until TIMESTAMPTZ,
    max_users INTEGER,
    active_users BIGINT,
    total_bill_count BIGINT,
    last_active_at TIMESTAMPTZ,
    track_stock BOOLEAN,
    one_time_paid_amount_paise BIGINT,
    created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF NOT public.is_platform_super_admin() THEN
        RAISE EXCEPTION 'FORBIDDEN: Super Admin privilege required';
    END IF;

    RETURN QUERY
    SELECT
        s.id,
        s.code,
        s.name,
        s.trade_name,
        s.legal_name,
        s.gstin,
        s.city,
        s.state,
        s.state_code,
        s.owner_name,
        s.owner_email,
        s.owner_phone,
        s.license_status,
        s.license_type,
        s.plan_code,
        s.billing_cycle,
        s.subscription_expires_at,
        s.grace_until,
        s.max_users,
        COALESCE(u_cnt.cnt, 0)::BIGINT AS active_users,
        COALESCE(inv_agg.bill_count, 0)::BIGINT AS total_bill_count,
        GREATEST(s.updated_at, inv_agg.last_bill_at, al_agg.last_audit_at) AS last_active_at,
        COALESCE(s.track_stock, TRUE) AS track_stock,
        COALESCE(s.one_time_paid_amount_paise, 0)::BIGINT AS one_time_paid_amount_paise,
        s.created_at
    FROM public.stores s
    LEFT JOIN LATERAL (
        SELECT COUNT(*) AS cnt
        FROM public.user_stores us
        WHERE us.store_id = s.id
          AND COALESCE(us.member_status, CASE WHEN us.is_active THEN 'ACTIVE' ELSE 'SUSPENDED' END) IN ('ACTIVE', 'INVITED')
    ) u_cnt ON TRUE
    LEFT JOIN LATERAL (
        SELECT COUNT(*) AS bill_count, MAX(i.created_at) AS last_bill_at
        FROM public.invoices i
        WHERE i.store_id = s.id
    ) inv_agg ON TRUE
    LEFT JOIN LATERAL (
        SELECT MAX(al.created_at) AS last_audit_at
        FROM public.audit_logs al
        WHERE al.store_id = s.id
    ) al_agg ON TRUE
    ORDER BY s.created_at DESC;
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_update_store_license(
    p_store_id UUID,
    p_license_status TEXT,
    p_plan_code TEXT DEFAULT NULL,
    p_billing_cycle TEXT DEFAULT NULL,
    p_subscription_expires_at TIMESTAMPTZ DEFAULT NULL,
    p_grace_until TIMESTAMPTZ DEFAULT NULL,
    p_max_users INT DEFAULT NULL,
    p_reason TEXT DEFAULT 'Super Admin license update'
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor UUID := auth.uid();
    v_prev RECORD;
    v_new_status TEXT := UPPER(TRIM(COALESCE(p_license_status, 'ACTIVE')));
    v_new_plan TEXT;
    v_new_cycle TEXT;
    v_new_legacy_type VARCHAR(50);
    v_action TEXT;
BEGIN
    IF NOT public.is_platform_super_admin() THEN
        RAISE EXCEPTION 'FORBIDDEN: Super Admin privilege required';
    END IF;

    IF v_new_status NOT IN ('PENDING_ONBOARDING', 'ACTIVE', 'GRACE_PERIOD', 'RESTRICTED', 'SUSPENDED', 'REVOKED') THEN
        RAISE EXCEPTION 'INVALID_LICENSE_STATUS: %', v_new_status;
    END IF;

    SELECT * INTO v_prev FROM public.stores WHERE id = p_store_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'STORE_NOT_FOUND: Store % does not exist.', p_store_id;
    END IF;

    v_new_plan := UPPER(TRIM(COALESCE(p_plan_code, v_prev.plan_code, 'STANDARD')));
    IF v_new_plan NOT IN ('STARTER', 'STANDARD', 'PRO', 'ENTERPRISE') THEN
        RAISE EXCEPTION 'INVALID_PLAN_CODE: %', v_new_plan;
    END IF;

    v_new_cycle := UPPER(TRIM(COALESCE(p_billing_cycle, v_prev.billing_cycle, 'YEARLY')));
    IF v_new_cycle NOT IN ('MONTHLY', 'YEARLY', 'NONE') THEN
        RAISE EXCEPTION 'INVALID_BILLING_CYCLE: %', v_new_cycle;
    END IF;

    v_new_legacy_type := CASE
        WHEN v_new_status IN ('SUSPENDED', 'REVOKED') THEN 'SUSPENDED'
        WHEN v_new_status = 'RESTRICTED' THEN 'EXPIRED'
        WHEN v_new_cycle = 'NONE' THEN 'ACTIVE_PERPETUAL'
        ELSE 'ACTIVE_AMC'
    END;

    UPDATE public.stores
    SET license_status = v_new_status,
        license_type = v_new_legacy_type,
        plan_code = v_new_plan,
        billing_cycle = v_new_cycle,
        subscription_expires_at = p_subscription_expires_at,
        license_expires_at = p_subscription_expires_at,
        grace_until = p_grace_until,
        max_users = GREATEST(1, COALESCE(p_max_users, v_prev.max_users, 3)),
        updated_at = NOW()
    WHERE id = p_store_id;

    v_action := CASE
        WHEN v_new_status = 'SUSPENDED' THEN 'COMPANY_SUSPENDED'
        WHEN v_new_status = 'REVOKED' THEN 'COMPANY_REVOKED'
        WHEN v_new_status = 'RESTRICTED' THEN 'COMPANY_RESTRICTED'
        WHEN v_prev.license_status IN ('SUSPENDED', 'REVOKED', 'RESTRICTED') AND v_new_status = 'ACTIVE' THEN 'COMPANY_REACTIVATED'
        WHEN v_prev.plan_code IS DISTINCT FROM v_new_plan THEN 'PLAN_CHANGED'
        ELSE 'SUBSCRIPTION_EXTENDED'
    END;

    INSERT INTO public.audit_logs (
        store_id, user_id, user_role, entity_name, entity_id, table_name, record_id,
        action, previous_state, new_state, timestamp, created_at
    ) VALUES (
        p_store_id, v_actor, 'SUPER_ADMIN', 'stores', p_store_id::TEXT, 'stores', p_store_id::TEXT,
        v_action,
        jsonb_build_object(
            'license_status', v_prev.license_status,
            'plan_code', v_prev.plan_code,
            'billing_cycle', v_prev.billing_cycle,
            'subscription_expires_at', v_prev.subscription_expires_at,
            'grace_until', v_prev.grace_until,
            'max_users', v_prev.max_users
        ),
        jsonb_build_object(
            'actor_user_id', v_actor,
            'license_status', v_new_status,
            'plan_code', v_new_plan,
            'billing_cycle', v_new_cycle,
            'subscription_expires_at', p_subscription_expires_at,
            'grace_until', p_grace_until,
            'max_users', GREATEST(1, COALESCE(p_max_users, v_prev.max_users, 3)),
            'reason', COALESCE(NULLIF(TRIM(p_reason), ''), 'Super Admin license update')
        ),
        NOW(), NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'store_id', p_store_id,
        'license_status', v_new_status,
        'plan_code', v_new_plan,
        'action', v_action
    );
END;
$function$;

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

    IF p_feature_key NOT IN ('estimate_memo_mode', 'tally_export', 'brs_import', 'gstin_lookup', 'whatsapp_dispatch', 'multi_godown') THEN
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

CREATE OR REPLACE FUNCTION public.admin_start_support_session(
    p_store_id UUID,
    p_reason TEXT,
    p_duration_minutes INT DEFAULT 30
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor UUID := auth.uid();
    v_reason TEXT := TRIM(COALESCE(p_reason, ''));
    v_mins INT := LEAST(60, GREATEST(5, COALESCE(p_duration_minutes, 30)));
    v_store_name TEXT;
    v_session RECORD;
BEGIN
    IF NOT public.is_platform_super_admin() THEN
        RAISE EXCEPTION 'FORBIDDEN: Super Admin privilege required';
    END IF;

    IF char_length(v_reason) < 8 THEN
        RAISE EXCEPTION 'SUPPORT_REASON_REQUIRED: Reason must be at least 8 characters.';
    END IF;

    SELECT COALESCE(trade_name, name) INTO v_store_name FROM public.stores WHERE id = p_store_id;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'STORE_NOT_FOUND: Store % does not exist.', p_store_id;
    END IF;

    -- Close any previous open support sessions for this admin/store before issuing a fresh one
    UPDATE public.support_access_sessions
    SET ended_at = NOW()
    WHERE super_admin_id = v_actor
      AND store_id = p_store_id
      AND ended_at IS NULL;

    INSERT INTO public.support_access_sessions (
        super_admin_id, store_id, reason, mode, started_at, expires_at
    ) VALUES (
        v_actor, p_store_id, v_reason, 'READ_ONLY', NOW(), NOW() + make_interval(mins => v_mins)
    )
    RETURNING * INTO v_session;

    -- Immutable transparency log visible in the client Company Admin's audit trail
    INSERT INTO public.audit_logs (
        store_id, user_id, user_role, entity_name, entity_id, table_name, record_id,
        action, new_state, timestamp, created_at
    ) VALUES (
        p_store_id, v_actor, 'SUPER_ADMIN', 'support_access_sessions', v_session.id::TEXT,
        'support_access_sessions', v_session.id::TEXT,
        'SUPPORT_SESSION_STARTED',
        jsonb_build_object(
            'actor_user_id', v_actor,
            'session_id', v_session.id,
            'mode', 'READ_ONLY',
            'duration_minutes', v_mins,
            'reason', v_reason,
            'started_at', v_session.started_at,
            'expires_at', v_session.expires_at
        ),
        NOW(), NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'id', v_session.id,
        'store_id', p_store_id,
        'store_name', v_store_name,
        'mode', 'READ_ONLY',
        'reason', v_reason,
        'duration_minutes', v_mins,
        'started_at', v_session.started_at,
        'expires_at', v_session.expires_at
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.admin_end_support_session(p_session_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor UUID := auth.uid();
    v_session RECORD;
BEGIN
    IF NOT public.is_platform_super_admin() THEN
        RAISE EXCEPTION 'FORBIDDEN: Super Admin privilege required';
    END IF;

    SELECT * INTO v_session
    FROM public.support_access_sessions
    WHERE id = p_session_id AND super_admin_id = v_actor
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'SESSION_NOT_FOUND: Support session not found.';
    END IF;

    IF v_session.ended_at IS NULL THEN
        UPDATE public.support_access_sessions
        SET ended_at = NOW()
        WHERE id = p_session_id;

        INSERT INTO public.audit_logs (
            store_id, user_id, user_role, entity_name, entity_id, table_name, record_id,
            action, new_state, timestamp, created_at
        ) VALUES (
            v_session.store_id, v_actor, 'SUPER_ADMIN', 'support_access_sessions', v_session.id::TEXT,
            'support_access_sessions', v_session.id::TEXT,
            'SUPPORT_SESSION_ENDED',
            jsonb_build_object(
                'actor_user_id', v_actor,
                'session_id', v_session.id,
                'mode', 'READ_ONLY',
                'ended_at', NOW()
            ),
            NOW(), NOW()
        );
    END IF;

    RETURN jsonb_build_object('success', TRUE, 'session_id', p_session_id, 'ended_at', NOW());
END;
$function$;

-- =============================================================================
-- 7. Atomic Tenant Onboarding & Complete Accounting Seeder RPC
-- Callable strictly by service_role (Edge Function) or is_platform_super_admin()
-- =============================================================================
CREATE OR REPLACE FUNCTION public.provision_store_defaults_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_is_service BOOLEAN;
    v_actor_uid UUID;
    v_owner_user_id UUID;
    v_store_id UUID;
    v_store_rec RECORD;
    v_company_name TEXT;
    v_legal_name TEXT;
    v_trade_name TEXT;
    v_code TEXT;
    v_gstin TEXT;
    v_pan TEXT;
    v_phone TEXT;
    v_email TEXT;
    v_address_line1 TEXT;
    v_city TEXT;
    v_state TEXT;
    v_state_code TEXT;
    v_pincode TEXT;
    v_owner_name TEXT;
    v_owner_email TEXT;
    v_owner_phone TEXT;
    v_plan_code TEXT;
    v_billing_cycle TEXT;
    v_license_status TEXT;
    v_license_type TEXT;
    v_one_time_paise BIGINT;
    v_one_time_at TIMESTAMPTZ;
    v_sub_expires TIMESTAMPTZ;
    v_grace_until TIMESTAMPTZ;
    v_max_users INT;
    v_track_stock BOOLEAN;
    v_fy TEXT;
    v_tally_mappings JSONB;
    v_full_owner_perms JSONB := '{"vouchers.create":true,"vouchers.edit":true,"vouchers.delete":true,"invoices.issue":true,"reports.view":true,"masters.manage":true,"exports.run":true}'::jsonb;
BEGIN
    v_is_service := (
        COALESCE(NULLIF(current_setting('request.jwt.claim.role', true), ''), COALESCE(auth.jwt() ->> 'role', '')) = 'service_role'
        OR (
            session_user IN ('postgres', 'supabase_admin')
            AND auth.uid() IS NULL
            AND COALESCE(NULLIF(current_setting('request.jwt.claims', true), ''), '') = ''
        )
    );

    IF NOT v_is_service AND NOT public.is_platform_super_admin() THEN
        RAISE EXCEPTION 'FORBIDDEN: Super Admin or service_role privilege required.';
    END IF;

    v_owner_user_id := (p_payload->>'owner_user_id')::UUID;
    IF v_owner_user_id IS NULL THEN
        RAISE EXCEPTION 'owner_user_id is required.';
    END IF;

    v_actor_uid := COALESCE(
        CASE WHEN (p_payload->>'actor_user_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
             THEN (p_payload->>'actor_user_id')::UUID ELSE NULL END,
        auth.uid(),
        v_owner_user_id
    );

    v_company_name := TRIM(COALESCE(p_payload->>'company_name', p_payload->>'name', ''));
    IF v_company_name = '' THEN
        RAISE EXCEPTION 'company_name is required.';
    END IF;

    v_legal_name := TRIM(COALESCE(NULLIF(p_payload->>'legal_name', ''), v_company_name));
    v_trade_name := TRIM(COALESCE(NULLIF(p_payload->>'trade_name', ''), v_company_name));
    v_code := UPPER(TRIM(COALESCE(NULLIF(p_payload->>'code', ''), 'MAS-' || UPPER(SUBSTRING(gen_random_uuid()::TEXT, 1, 6)))));
    v_gstin := UPPER(NULLIF(TRIM(COALESCE(p_payload->>'gstin', '')), ''));
    v_pan := UPPER(NULLIF(TRIM(COALESCE(p_payload->>'pan', CASE WHEN v_gstin IS NOT NULL AND length(v_gstin) >= 12 THEN SUBSTRING(v_gstin, 3, 10) ELSE '' END)), ''));
    v_owner_name := TRIM(COALESCE(NULLIF(p_payload->>'owner_name', ''), v_company_name));
    v_owner_email := LOWER(TRIM(COALESCE(p_payload->>'owner_email', p_payload->>'email', '')));
    v_owner_phone := NULLIF(TRIM(COALESCE(p_payload->>'owner_phone', p_payload->>'phone', '')), '');
    v_phone := v_owner_phone;
    v_email := v_owner_email;
    v_address_line1 := NULLIF(TRIM(COALESCE(p_payload->>'address_line1', '')), '');
    v_city := TRIM(COALESCE(NULLIF(p_payload->>'city', ''), 'Mumbai'));
    v_state := TRIM(COALESCE(NULLIF(p_payload->>'state', ''), 'Maharashtra'));
    v_state_code := TRIM(COALESCE(
        NULLIF(p_payload->>'state_code', ''),
        CASE WHEN v_gstin IS NOT NULL AND length(v_gstin) >= 2 THEN SUBSTRING(v_gstin, 1, 2) ELSE '27' END
    ));
    v_pincode := NULLIF(TRIM(COALESCE(p_payload->>'pincode', '')), '');

    v_plan_code := UPPER(COALESCE(NULLIF(p_payload->>'plan_code', ''), 'STANDARD'));
    v_billing_cycle := UPPER(COALESCE(NULLIF(p_payload->>'billing_cycle', ''), 'YEARLY'));
    v_license_status := UPPER(COALESCE(NULLIF(p_payload->>'license_status', ''), 'PENDING_ONBOARDING'));
    IF v_license_status NOT IN ('PENDING_ONBOARDING', 'ACTIVE') THEN
        v_license_status := 'PENDING_ONBOARDING';
    END IF;
    v_license_type := CASE WHEN v_billing_cycle = 'NONE' THEN 'ACTIVE_PERPETUAL' ELSE 'ACTIVE_AMC' END;
    v_one_time_paise := GREATEST(0, COALESCE((p_payload->>'one_time_paid_amount_paise')::BIGINT, 0));
    v_one_time_at := CASE WHEN v_one_time_paise > 0 THEN COALESCE((p_payload->>'one_time_paid_at')::TIMESTAMPTZ, NOW()) ELSE NULL END;
    v_sub_expires := NULLIF(p_payload->>'subscription_expires_at', '')::TIMESTAMPTZ;
    v_grace_until := NULLIF(p_payload->>'grace_until', '')::TIMESTAMPTZ;
    v_max_users := GREATEST(1, COALESCE((p_payload->>'max_users')::INT, 3));
    v_track_stock := COALESCE((p_payload->>'track_stock')::BOOLEAN, TRUE);
    v_fy := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'current_financial_year', '')), ''), public.get_financial_year(CURRENT_DATE));

    v_tally_mappings := jsonb_build_object(
        'sales', 'Sales Account',
        'purchase', 'Purchase Account',
        'cgst_out', 'Output CGST',
        'sgst_out', 'Output SGST',
        'igst_out', 'Output IGST',
        'cgst_in', 'Input CGST',
        'sgst_in', 'Input SGST',
        'igst_in', 'Input IGST',
        'freight', 'Freight & Forwarding',
        'transport', 'Transport Charges',
        'discount', 'Discount Allowed',
        'round_off', 'Round Off',
        'cash', 'Cash-in-Hand',
        'bank', 'Primary Bank Account',
        'debtors', 'Sundry Debtors',
        'creditors', 'Sundry Creditors'
    );

    -- 1. Create store
    INSERT INTO public.stores (
        code, name, legal_name, trade_name, gstin, pan, phone, email,
        address_line1, city, state, state_code, pincode,
        owner_name, owner_email, owner_phone,
        license_type, license_expires_at, license_status,
        one_time_paid_amount_paise, one_time_paid_at,
        plan_code, billing_cycle, subscription_expires_at, grace_until, max_users,
        track_stock, track_stock_configured, is_pin_configured, allow_negative_stock
    ) VALUES (
        v_code, v_company_name, v_legal_name, v_trade_name, v_gstin, v_pan, v_phone, v_email,
        v_address_line1, v_city, v_state, v_state_code, v_pincode,
        v_owner_name, v_owner_email, v_owner_phone,
        v_license_type, v_sub_expires, v_license_status,
        v_one_time_paise, v_one_time_at,
        v_plan_code, v_billing_cycle, v_sub_expires, v_grace_until, v_max_users,
        v_track_stock, (v_license_status = 'ACTIVE'), FALSE, TRUE
    ) RETURNING * INTO v_store_rec;

    v_store_id := v_store_rec.id;

    -- 2. Upsert complete store_settings
    INSERT INTO public.store_settings (
        store_id, current_financial_year, track_stock, track_stock_configured,
        is_pin_configured, enable_estimate_memo, enable_marathi_transliteration,
        allow_negative_stock, tally_ledger_mappings, updated_at
    ) VALUES (
        v_store_id, v_fy, v_track_stock, (v_license_status = 'ACTIVE'),
        FALSE, TRUE, FALSE,
        TRUE, v_tally_mappings, NOW()
    )
    ON CONFLICT (store_id) DO UPDATE SET
        current_financial_year = EXCLUDED.current_financial_year,
        track_stock = EXCLUDED.track_stock,
        track_stock_configured = EXCLUDED.track_stock_configured,
        is_pin_configured = FALSE,
        tally_ledger_mappings = EXCLUDED.tally_ledger_mappings,
        updated_at = NOW();

    -- 3. Seed complete Chart of Accounts (16+ standard ledgers)
    PERFORM public.seed_store_ledger_accounts(v_store_id);

    -- 4. Initialize voucher_sequences for current FY starting at 0
    INSERT INTO public.voucher_sequences (store_id, financial_year, voucher_type, prefix, last_seq, next_number, padding)
    VALUES
        (v_store_id, v_fy, 'TAX_INVOICE', 'INV', 0, 1, 4),
        (v_store_id, v_fy, 'ESTIMATE_MEMO', 'EST', 0, 1, 4),
        (v_store_id, v_fy, 'PAKKA_GST', 'INV', 0, 1, 4),
        (v_store_id, v_fy, 'KACCHA_ESTIMATE', 'EST', 0, 1, 4),
        (v_store_id, v_fy, 'CREDIT_NOTE', 'CN', 0, 1, 4),
        (v_store_id, v_fy, 'PURCHASE', 'PB', 0, 1, 4),
        (v_store_id, v_fy, 'RECEIPT', 'RCPT', 0, 1, 4)
    ON CONFLICT (store_id, financial_year, voucher_type) DO NOTHING;

    -- 5A. Default Primary Godown ('Main Godown')
    INSERT INTO public.warehouses (store_id, code, name, location_address, is_default, is_active)
    VALUES (v_store_id, 'GDN-MAIN', 'Main Godown', COALESCE(v_address_line1, v_city || ', ' || v_state), TRUE, TRUE)
    ON CONFLICT (store_id, code) DO NOTHING;

    -- 5B. Default Cash Counter Party ('Counter Cash Customer')
    INSERT INTO public.parties (
        store_id, code, name, trade_name, party_type,
        city, state, state_code, area_name,
        credit_limit_paise, credit_days, is_cash_counter, is_active
    ) VALUES (
        v_store_id, 'CASH-COUNTER', 'Counter Cash Customer', 'Counter Cash Customer', 'CUSTOMER',
        v_city, v_state, v_state_code, 'Counter Area',
        0, 0, TRUE, TRUE
    )
    ON CONFLICT (store_id, code) DO UPDATE SET
        is_cash_counter = TRUE,
        is_active = TRUE;

    -- 6. Link owner in user_stores as COMPANY_ADMIN with full permissions
    INSERT INTO public.user_stores (
        user_id, store_id, role, is_active, member_status, permissions_json, invited_by
    ) VALUES (
        v_owner_user_id, v_store_id, 'COMPANY_ADMIN', TRUE, 'ACTIVE', v_full_owner_perms, v_actor_uid
    )
    ON CONFLICT (user_id, store_id) DO UPDATE SET
        role = 'COMPANY_ADMIN',
        is_active = TRUE,
        member_status = 'ACTIVE',
        permissions_json = v_full_owner_perms;

    -- 7. Write immutable COMPANY_CREATED audit_logs entry
    INSERT INTO public.audit_logs (
        store_id, user_id, user_role, entity_name, entity_id, table_name, record_id,
        action, new_state, timestamp, created_at
    ) VALUES (
        v_store_id, v_actor_uid, 'SUPER_ADMIN', 'stores', v_store_id::TEXT, 'stores', v_store_id::TEXT,
        'COMPANY_CREATED',
        jsonb_build_object(
            'actor_user_id', v_actor_uid,
            'store_id', v_store_id,
            'company_name', v_company_name,
            'owner_user_id', v_owner_user_id,
            'owner_email', v_owner_email,
            'plan_code', v_plan_code,
            'billing_cycle', v_billing_cycle,
            'license_status', v_license_status,
            'one_time_paid_amount_paise', v_one_time_paise,
            'subscription_expires_at', v_sub_expires,
            'max_users', v_max_users,
            'financial_year', v_fy
        ),
        NOW(), NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'store', to_jsonb(v_store_rec),
        'store_id', v_store_id,
        'owner_user_id', v_owner_user_id,
        'financial_year', v_fy
    );
END;
$function$;

NOTIFY pgrst, 'reload schema';
