-- =============================================================================
-- Migration 1014: Fix Dual Owner + Super Admin Access & Support Session Scoping
-- Preserves strict READ_ONLY_SUPPORT_MODE on third-party client stores and
-- during active support sessions, while allowing store owners/members who also
-- hold platform super-admin privileges to operate normally on their own store.
-- =============================================================================

-- 1. Active store membership checker
CREATE OR REPLACE FUNCTION public.is_active_store_member(p_store_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
    SELECT auth.uid() IS NOT NULL
       AND p_store_id IS NOT NULL
       AND EXISTS (
           SELECT 1
           FROM public.user_stores us
           WHERE us.user_id = auth.uid()
             AND us.store_id = p_store_id
             AND COALESCE(us.is_active, FALSE) = TRUE
             AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
       );
$$;

-- 2. Read gate: active read-only support session OR unlocked active member
CREATE OR REPLACE FUNCTION public.is_store_accessible(check_store_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
    SELECT CASE
        WHEN auth.uid() IS NULL OR check_store_id IS NULL THEN FALSE
        WHEN public.has_active_readonly_support_session(check_store_id) THEN TRUE
        ELSE public.is_store_live_unlocked(check_store_id)
         AND public.is_active_store_member(check_store_id)
    END;
$$;

-- 3. Write gate: NEVER writable during an active read-only support session,
--    and NEVER writable unless caller is an active user_stores member of that store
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

    -- Explicit Read-Only Support Sessions ALWAYS lock writes until closed
    IF public.has_active_readonly_support_session(check_store_id) THEN
        RETURN FALSE;
    END IF;

    -- Must be an active member of check_store_id in user_stores
    -- (Platform Super Admins with no membership on client stores ALWAYS get FALSE)
    IF NOT public.is_active_store_member(check_store_id) THEN
        RETURN FALSE;
    END IF;

    IF NOT public.is_store_live_unlocked(check_store_id) THEN
        RETURN FALSE;
    END IF;

    SELECT license_status, license_type
    INTO v_store
    FROM public.stores
    WHERE id = check_store_id;

    IF NOT FOUND THEN
        RETURN FALSE;
    END IF;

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

-- 4. Assert Store Access: checks explicit Read-Only Support Session first,
--    then falls back to user_stores membership (supporting dual owner+super-admin),
--    then enforces READ_ONLY_SUPPORT_MODE on unjoined client stores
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
    v_in_support_mode BOOLEAN := FALSE;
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

        IF public.has_active_readonly_support_session(p_store_id) THEN
            IF p_require_write THEN
                RAISE EXCEPTION 'READ_ONLY_SUPPORT_MODE: Support sessions cannot modify client accounting data.';
            END IF;
            v_in_support_mode := TRUE;
        ELSE
            SELECT id, role, is_active, member_status, permissions_json
            INTO v_member
            FROM public.user_stores
            WHERE user_id = v_uid
              AND store_id = p_store_id
            LIMIT 1;

            IF NOT FOUND OR NOT COALESCE(v_member.is_active, FALSE) OR COALESCE(v_member.member_status, 'ACTIVE') <> 'ACTIVE' THEN
                IF public.is_platform_super_admin() THEN
                    IF p_require_write THEN
                        RAISE EXCEPTION 'READ_ONLY_SUPPORT_MODE: Support sessions cannot modify client accounting data.';
                    END IF;
                    RAISE EXCEPTION 'READ_ONLY_SUPPORT_MODE: Active read-only support session required to view client data.';
                END IF;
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

    IF NOT v_is_service AND NOT v_in_support_mode AND p_required_permission IS NOT NULL THEN
        IF COALESCE(v_member.role, '') NOT IN ('OWNER', 'COMPANY_ADMIN') THEN
            IF COALESCE((v_member.permissions_json ->> p_required_permission)::BOOLEAN, FALSE) IS DISTINCT FROM TRUE THEN
                RAISE EXCEPTION 'PERMISSION_DENIED: Missing required permission "%".', p_required_permission;
            END IF;
        END IF;
    END IF;
END;
$function$;

-- 5. Align split RLS write policies to delegate to is_store_writable(...)
--    (and split product_variants so read-only support sessions cannot mutate variants)
DO $$
DECLARE
    v_tbl TEXT;
    v_pol RECORD;
    v_direct_tables TEXT[] := ARRAY[
        'invoices', 'ledger_entries', 'stock_movements',
        'parties', 'party_opening_bills', 'products', 'product_sizes', 'product_variants'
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
            'CREATE POLICY %I ON public.%I FOR INSERT TO authenticated WITH CHECK (public.is_store_writable(store_id))',
            'rls_' || v_tbl || '_insert', v_tbl
        );
        EXECUTE format(
            'CREATE POLICY %I ON public.%I FOR UPDATE TO authenticated USING (public.is_store_writable(store_id)) WITH CHECK (public.is_store_writable(store_id))',
            'rls_' || v_tbl || '_update', v_tbl
        );
        EXECUTE format(
            'CREATE POLICY %I ON public.%I FOR DELETE TO authenticated USING (public.is_store_writable(store_id))',
            'rls_' || v_tbl || '_delete', v_tbl
        );
    END LOOP;

    -- invoice_items
    FOR v_pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'invoice_items' LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.invoice_items', v_pol.policyname);
    END LOOP;
    CREATE POLICY rls_invoice_items_select ON public.invoice_items
        FOR SELECT TO authenticated
        USING (EXISTS (SELECT 1 FROM public.invoices inv WHERE inv.id = invoice_items.invoice_id AND public.is_store_accessible(inv.store_id)));
    CREATE POLICY rls_invoice_items_insert ON public.invoice_items
        FOR INSERT TO authenticated
        WITH CHECK (EXISTS (SELECT 1 FROM public.invoices inv WHERE inv.id = invoice_items.invoice_id AND public.is_store_writable(inv.store_id)));
    CREATE POLICY rls_invoice_items_update ON public.invoice_items
        FOR UPDATE TO authenticated
        USING (EXISTS (SELECT 1 FROM public.invoices inv WHERE inv.id = invoice_items.invoice_id AND public.is_store_writable(inv.store_id)))
        WITH CHECK (EXISTS (SELECT 1 FROM public.invoices inv WHERE inv.id = invoice_items.invoice_id AND public.is_store_writable(inv.store_id)));
    CREATE POLICY rls_invoice_items_delete ON public.invoice_items
        FOR DELETE TO authenticated
        USING (EXISTS (SELECT 1 FROM public.invoices inv WHERE inv.id = invoice_items.invoice_id AND public.is_store_writable(inv.store_id)));

    -- bank_statement_lines
    FOR v_pol IN SELECT policyname FROM pg_policies WHERE schemaname = 'public' AND tablename = 'bank_statement_lines' LOOP
        EXECUTE format('DROP POLICY IF EXISTS %I ON public.bank_statement_lines', v_pol.policyname);
    END LOOP;
    CREATE POLICY rls_bank_statement_lines_select ON public.bank_statement_lines
        FOR SELECT TO authenticated
        USING (EXISTS (SELECT 1 FROM public.bank_accounts ba WHERE ba.id = bank_statement_lines.bank_account_id AND public.is_store_accessible(ba.store_id)));
    CREATE POLICY rls_bank_statement_lines_insert ON public.bank_statement_lines
        FOR INSERT TO authenticated
        WITH CHECK (EXISTS (SELECT 1 FROM public.bank_accounts ba WHERE ba.id = bank_statement_lines.bank_account_id AND public.is_store_writable(ba.store_id)));
    CREATE POLICY rls_bank_statement_lines_update ON public.bank_statement_lines
        FOR UPDATE TO authenticated
        USING (EXISTS (SELECT 1 FROM public.bank_accounts ba WHERE ba.id = bank_statement_lines.bank_account_id AND public.is_store_writable(ba.store_id)))
        WITH CHECK (EXISTS (SELECT 1 FROM public.bank_accounts ba WHERE ba.id = bank_statement_lines.bank_account_id AND public.is_store_writable(ba.store_id)));
    CREATE POLICY rls_bank_statement_lines_delete ON public.bank_statement_lines
        FOR DELETE TO authenticated
        USING (EXISTS (SELECT 1 FROM public.bank_accounts ba WHERE ba.id = bank_statement_lines.bank_account_id AND public.is_store_writable(ba.store_id)));
END $$;

-- 6. Allow Store Owners/Company Admins to update operational fields of their own unlocked store
--    (when NOT inside an active read-only support session; guard_stores_license_columns still protects license fields)
DROP POLICY IF EXISTS tenant_stores_update_policy ON public.stores;
CREATE POLICY tenant_stores_update_policy ON public.stores
    FOR UPDATE TO authenticated
    USING (
        NOT public.has_active_readonly_support_session(stores.id)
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
        NOT public.has_active_readonly_support_session(stores.id)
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

NOTIFY pgrst, 'reload schema';
