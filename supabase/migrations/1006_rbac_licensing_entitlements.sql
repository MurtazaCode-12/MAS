-- ==============================================================================
-- MIGRATION 1006: 3-TIER RBAC, 6-STATE LICENSING, SEAT CAPS & TAMPER-PROOF AUDIT
-- Preserves live schema keys (stores, store_id, user_stores, audit_logs) and all
-- existing SECURITY DEFINER accounting RPC logic from Migrations 01-1005.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1A. EXTEND stores WITH 6-STATE LICENSING & AMC LIFECYCLE COLUMNS
-- ------------------------------------------------------------------------------
ALTER TABLE public.stores
    ADD COLUMN IF NOT EXISTS license_status TEXT NOT NULL DEFAULT 'ACTIVE',
    ADD COLUMN IF NOT EXISTS one_time_paid_amount_paise BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS one_time_paid_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS plan_code TEXT NOT NULL DEFAULT 'STANDARD',
    ADD COLUMN IF NOT EXISTS billing_cycle TEXT NOT NULL DEFAULT 'YEARLY',
    ADD COLUMN IF NOT EXISTS subscription_expires_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS grace_until TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS max_users INTEGER NOT NULL DEFAULT 3;

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stores_license_status_check' AND conrelid = 'public.stores'::regclass) THEN
        ALTER TABLE public.stores ADD CONSTRAINT stores_license_status_check
            CHECK (license_status IN ('PENDING_ONBOARDING','ACTIVE','GRACE_PERIOD','RESTRICTED','SUSPENDED','REVOKED'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stores_plan_code_check' AND conrelid = 'public.stores'::regclass) THEN
        ALTER TABLE public.stores ADD CONSTRAINT stores_plan_code_check
            CHECK (plan_code IN ('STARTER','STANDARD','PRO','ENTERPRISE'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stores_billing_cycle_check' AND conrelid = 'public.stores'::regclass) THEN
        ALTER TABLE public.stores ADD CONSTRAINT stores_billing_cycle_check
            CHECK (billing_cycle IN ('MONTHLY','YEARLY','NONE'));
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'stores_max_users_check' AND conrelid = 'public.stores'::regclass) THEN
        ALTER TABLE public.stores ADD CONSTRAINT stores_max_users_check
            CHECK (max_users >= 1);
    END IF;
END $$;

UPDATE public.stores
SET license_status = CASE
        WHEN license_type = 'SUSPENDED' THEN 'SUSPENDED'
        WHEN license_type = 'EXPIRED' THEN 'RESTRICTED'
        ELSE COALESCE(NULLIF(TRIM(license_status), ''), 'ACTIVE')
    END,
    subscription_expires_at = COALESCE(subscription_expires_at, license_expires_at);

-- Column-level protection on stores: ONLY SUPER_ADMIN / service_role can mutate licensing columns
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
        current_user IN ('postgres', 'supabase_admin')
        OR COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
        OR (auth.uid() IS NOT NULL AND public.is_super_admin())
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

DROP TRIGGER IF EXISTS trg_guard_stores_license_columns ON public.stores;
CREATE TRIGGER trg_guard_stores_license_columns
    BEFORE UPDATE ON public.stores
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_stores_license_columns();

-- ------------------------------------------------------------------------------
-- 1B. EXTEND user_stores WITH GRANULAR RBAC & SEAT STATUS (BEFORE store_settings RLS)
-- ------------------------------------------------------------------------------
ALTER TABLE public.user_stores
    ADD COLUMN IF NOT EXISTS member_status TEXT NOT NULL DEFAULT 'ACTIVE',
    ADD COLUMN IF NOT EXISTS permissions_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS invited_by UUID REFERENCES auth.users(id);

ALTER TABLE public.user_stores DROP CONSTRAINT IF EXISTS user_stores_role_check;
ALTER TABLE public.user_stores
    ADD CONSTRAINT user_stores_role_check
    CHECK ((role)::text = ANY (ARRAY['OWNER','COMPANY_ADMIN','EMPLOYEE','MANAGER','CASHIER','ACCOUNTANT']::text[]));

DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'user_stores_member_status_check' AND conrelid = 'public.user_stores'::regclass) THEN
        ALTER TABLE public.user_stores
            ADD CONSTRAINT user_stores_member_status_check
            CHECK (member_status IN ('ACTIVE','SUSPENDED','INVITED'));
    END IF;
END $$;

UPDATE public.user_stores
SET member_status = CASE WHEN is_active THEN 'ACTIVE' ELSE 'SUSPENDED' END,
    permissions_json = CASE
        WHEN role IN ('OWNER', 'COMPANY_ADMIN') THEN
            '{"vouchers.create":true,"vouchers.edit":true,"vouchers.delete":true,"invoices.issue":true,"reports.view":true,"masters.manage":true,"exports.run":true}'::jsonb
        WHEN role = 'ACCOUNTANT' THEN
            '{"vouchers.create":true,"vouchers.edit":true,"vouchers.delete":false,"invoices.issue":true,"reports.view":true,"masters.manage":true,"exports.run":true}'::jsonb
        WHEN role = 'MANAGER' THEN
            '{"vouchers.create":true,"vouchers.edit":true,"vouchers.delete":false,"invoices.issue":true,"reports.view":true,"masters.manage":true,"exports.run":true}'::jsonb
        ELSE
            '{"vouchers.create":true,"vouchers.edit":false,"vouchers.delete":false,"invoices.issue":true,"reports.view":false,"masters.manage":false,"exports.run":false}'::jsonb
    END
WHERE permissions_json = '{}'::jsonb OR permissions_json IS NULL;

INSERT INTO public.user_stores (user_id, store_id, role, is_active, member_status, permissions_json)
SELECT
    u.id,
    s.id,
    'COMPANY_ADMIN',
    TRUE,
    'ACTIVE',
    '{"vouchers.create":true,"vouchers.edit":true,"vouchers.delete":true,"invoices.issue":true,"reports.view":true,"masters.manage":true,"exports.run":true}'::jsonb
FROM public.stores s
JOIN auth.users u ON LOWER(u.email) = LOWER(COALESCE(s.owner_email, ''))
WHERE NOT EXISTS (
    SELECT 1 FROM public.user_stores us
    WHERE us.store_id = s.id AND us.user_id = u.id
)
ON CONFLICT (user_id, store_id) DO NOTHING;

-- ------------------------------------------------------------------------------
-- 2. SEPARATE 1:1 store_settings FOR DAILY OPERATIONAL CONFIG BY COMPANY_ADMIN
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.store_settings (
    store_id UUID PRIMARY KEY REFERENCES public.stores(id) ON DELETE CASCADE,
    track_stock BOOLEAN NOT NULL DEFAULT TRUE,
    track_stock_configured BOOLEAN NOT NULL DEFAULT FALSE,
    enable_estimate_memo BOOLEAN NOT NULL DEFAULT TRUE,
    enable_marathi_transliteration BOOLEAN NOT NULL DEFAULT FALSE,
    tally_ledger_mappings JSONB NOT NULL DEFAULT '{}'::jsonb,
    approval_pin_hash TEXT,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO public.store_settings (
    store_id, track_stock, track_stock_configured, enable_estimate_memo, approval_pin_hash
)
SELECT
    s.id,
    COALESCE(s.track_stock, TRUE),
    COALESCE(s.track_stock_configured, FALSE),
    COALESCE((s.enabled_modules ->> 'estimate_memos')::BOOLEAN, TRUE),
    s.approval_pin_hash
FROM public.stores s
ON CONFLICT (store_id) DO NOTHING;

CREATE OR REPLACE FUNCTION public.trg_init_store_settings_fn()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    INSERT INTO public.store_settings (
        store_id, track_stock, track_stock_configured, enable_estimate_memo, approval_pin_hash
    ) VALUES (
        NEW.id,
        COALESCE(NEW.track_stock, TRUE),
        COALESCE(NEW.track_stock_configured, FALSE),
        COALESCE((NEW.enabled_modules ->> 'estimate_memos')::BOOLEAN, TRUE),
        NEW.approval_pin_hash
    )
    ON CONFLICT (store_id) DO NOTHING;
    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_init_store_settings ON public.stores;
CREATE TRIGGER trg_init_store_settings
    AFTER INSERT ON public.stores
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_init_store_settings_fn();

CREATE OR REPLACE FUNCTION public.trg_sync_store_settings_to_stores_fn()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    NEW.updated_at := NOW();
    UPDATE public.stores
    SET track_stock = NEW.track_stock,
        track_stock_configured = NEW.track_stock_configured,
        approval_pin_hash = COALESCE(NEW.approval_pin_hash, approval_pin_hash),
        is_pin_configured = CASE WHEN COALESCE(NEW.approval_pin_hash, '') <> '' THEN TRUE ELSE is_pin_configured END,
        enabled_modules = jsonb_set(COALESCE(enabled_modules, '{}'::jsonb), '{estimate_memos}', to_jsonb(NEW.enable_estimate_memo), true),
        updated_at = NOW()
    WHERE id = NEW.store_id;
    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_sync_store_settings_to_stores ON public.store_settings;
CREATE TRIGGER trg_sync_store_settings_to_stores
    BEFORE UPDATE ON public.store_settings
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_sync_store_settings_to_stores_fn();

ALTER TABLE public.store_settings ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS store_settings_select_policy ON public.store_settings;
CREATE POLICY store_settings_select_policy
    ON public.store_settings
    FOR SELECT
    TO authenticated
    USING (public.is_store_accessible(store_id) OR public.is_super_admin());

DROP POLICY IF EXISTS store_settings_admin_write_policy ON public.store_settings;
CREATE POLICY store_settings_admin_write_policy
    ON public.store_settings
    FOR ALL
    TO authenticated
    USING (
        public.is_super_admin()
        OR EXISTS (
            SELECT 1 FROM public.user_stores us
            WHERE us.store_id = store_settings.store_id
              AND us.user_id = auth.uid()
              AND us.is_active = TRUE
              AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
              AND us.role IN ('OWNER', 'COMPANY_ADMIN')
        )
    )
    WITH CHECK (
        public.is_super_admin()
        OR EXISTS (
            SELECT 1 FROM public.user_stores us
            WHERE us.store_id = store_settings.store_id
              AND us.user_id = auth.uid()
              AND us.is_active = TRUE
              AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
              AND us.role IN ('OWNER', 'COMPANY_ADMIN')
        )
    );

-- ------------------------------------------------------------------------------
-- 3. PER-TENANT FEATURE ENTITLEMENTS (store_entitlement_overrides)
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.store_entitlement_overrides (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
    feature_key TEXT NOT NULL CHECK (
        feature_key IN (
            'estimate_memo_mode',
            'tally_export',
            'brs_import',
            'gstin_lookup',
            'whatsapp_dispatch',
            'multi_godown'
        )
    ),
    is_enabled BOOLEAN NOT NULL,
    expires_at TIMESTAMPTZ,
    reason TEXT,
    updated_by UUID REFERENCES auth.users(id),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (store_id, feature_key)
);

ALTER TABLE public.store_entitlement_overrides ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS store_entitlements_member_select_policy ON public.store_entitlement_overrides;
CREATE POLICY store_entitlements_member_select_policy
    ON public.store_entitlement_overrides
    FOR SELECT
    TO authenticated
    USING (
        public.is_super_admin()
        OR EXISTS (
            SELECT 1 FROM public.user_stores us
            WHERE us.store_id = store_entitlement_overrides.store_id
              AND us.user_id = auth.uid()
              AND us.is_active = TRUE
              AND us.member_status = 'ACTIVE'
        )
    );

DROP POLICY IF EXISTS store_entitlements_super_admin_write_policy ON public.store_entitlement_overrides;
CREATE POLICY store_entitlements_super_admin_write_policy
    ON public.store_entitlement_overrides
    FOR ALL
    TO authenticated
    USING (auth.uid() IS NOT NULL AND public.is_super_admin())
    WITH CHECK (auth.uid() IS NOT NULL AND public.is_super_admin());

-- ------------------------------------------------------------------------------
-- 4. TAMPER-PROOF GLOBAL & TENANT audit_logs
-- ------------------------------------------------------------------------------
ALTER TABLE public.audit_logs
    ALTER COLUMN store_id DROP NOT NULL,
    ALTER COLUMN entity_name SET DEFAULT 'SYSTEM',
    ALTER COLUMN entity_id SET DEFAULT 'GLOBAL';

CREATE OR REPLACE FUNCTION public.prevent_audit_log_mutation()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    RAISE EXCEPTION 'TAMPER_BLOCKED: audit_logs is append-only under MCA Rule 11(g). Updates and deletions are strictly prohibited.';
END;
$function$;

DROP TRIGGER IF EXISTS trg_prevent_audit_log_tampering ON public.audit_logs;
DROP TRIGGER IF EXISTS trg_prevent_audit_log_mutation ON public.audit_logs;
CREATE TRIGGER trg_prevent_audit_log_mutation
    BEFORE UPDATE OR DELETE ON public.audit_logs
    FOR EACH ROW
    EXECUTE FUNCTION public.prevent_audit_log_mutation();

DROP POLICY IF EXISTS tenant_audit_logs_select_policy ON public.audit_logs;
CREATE POLICY tenant_audit_logs_select_policy
    ON public.audit_logs
    FOR SELECT
    TO authenticated
    USING (
        public.is_super_admin()
        OR (store_id IS NOT NULL AND public.is_store_accessible(store_id))
    );

DROP POLICY IF EXISTS super_admin_insert_audit_logs ON public.audit_logs;
CREATE POLICY super_admin_insert_audit_logs
    ON public.audit_logs
    FOR INSERT
    TO authenticated
    WITH CHECK (
        auth.uid() IS NOT NULL
        AND (
            public.is_super_admin()
            OR (store_id IS NOT NULL AND public.is_store_accessible(store_id))
        )
    );

-- ------------------------------------------------------------------------------
-- 5. PLAN FEATURE DEFAULTS & DETERMINISTIC 5-STEP ENFORCEMENT HELPER
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.plan_default_feature_enabled(
    p_plan_code TEXT,
    p_feature_key TEXT
)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
AS $function$
    SELECT CASE UPPER(COALESCE(p_plan_code, 'STANDARD'))
        WHEN 'ENTERPRISE' THEN TRUE
        WHEN 'PRO' THEN TRUE
        WHEN 'STANDARD' THEN p_feature_key IN (
            'estimate_memo_mode',
            'tally_export',
            'brs_import',
            'gstin_lookup',
            'whatsapp_dispatch'
        )
        WHEN 'STARTER' THEN p_feature_key IN (
            'estimate_memo_mode',
            'gstin_lookup'
        )
        ELSE TRUE
    END;
$function$;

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
    v_debug_active BOOLEAN := FALSE;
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
        current_user IN ('postgres', 'supabase_admin')
        OR COALESCE(current_setting('request.jwt.claim.role', true), '') = 'service_role'
    );

    -- STEP 1: Identity check
    IF NOT v_is_service THEN
        IF v_uid IS NULL THEN
            RAISE EXCEPTION 'AUTH_REQUIRED: Active authenticated session is required.';
        END IF;

        v_is_super := public.is_super_admin();
        IF v_is_super THEN
            IF p_require_write THEN
                SELECT EXISTS (
                    SELECT 1 FROM public.audit_logs
                    WHERE store_id = p_store_id
                      AND user_id = v_uid
                      AND action = 'SUPPORT_DEBUG_STARTED'
                      AND COALESCE((new_state ->> 'expires_at')::TIMESTAMPTZ, created_at + INTERVAL '2 hours') > NOW()
                ) INTO v_debug_active;

                IF NOT v_debug_active THEN
                    RAISE EXCEPTION 'SUPPORT_DEBUG_REQUIRED: Super Admin cannot perform tenant financial writes without an active time-bound SUPPORT_DEBUG_STARTED session.';
                END IF;
            END IF;
        ELSE
            -- STEP 2: Active Membership check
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

    -- STEP 3: Lifecycle State & Date Window Check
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

    -- STEP 4: Feature Entitlement Check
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

    -- STEP 5: Granular Permission Check (enforced for non-owner EMPLOYEEs)
    IF NOT v_is_service AND NOT v_is_super AND p_required_permission IS NOT NULL THEN
        IF COALESCE(v_member.role, '') NOT IN ('OWNER', 'COMPANY_ADMIN') THEN
            IF COALESCE((v_member.permissions_json ->> p_required_permission)::BOOLEAN, FALSE) IS DISTINCT FROM TRUE THEN
                RAISE EXCEPTION 'PERMISSION_DENIED: Missing required permission "%".', p_required_permission;
            END IF;
        END IF;
    END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION public.check_store_license_and_module(
    p_store_id uuid,
    p_module_key character varying DEFAULT NULL::character varying
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_store RECORD;
    v_mapped_feature TEXT;
    v_override_enabled BOOLEAN;
BEGIN
    SELECT license_type, license_status, plan_code, license_expires_at, subscription_expires_at, grace_until, enabled_modules
    INTO v_store
    FROM public.stores
    WHERE id = p_store_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Store % does not exist.', p_store_id;
    END IF;

    IF COALESCE(v_store.license_status, 'ACTIVE') IN ('SUSPENDED', 'REVOKED') OR v_store.license_type IN ('SUSPENDED', 'EXPIRED') THEN
        RAISE EXCEPTION 'Organization license is % (locked). Modifications are blocked.', COALESCE(v_store.license_status, v_store.license_type);
    END IF;

    IF v_store.subscription_expires_at IS NOT NULL AND v_store.subscription_expires_at < NOW() THEN
        IF v_store.grace_until IS NULL OR NOW() > v_store.grace_until THEN
            RAISE EXCEPTION 'Organization subscription expired on %. Renewal required.', v_store.subscription_expires_at;
        END IF;
    ELSIF v_store.license_type != 'ACTIVE_PERPETUAL' AND v_store.license_expires_at IS NOT NULL AND v_store.license_expires_at < NOW() THEN
        IF v_store.grace_until IS NULL OR NOW() > v_store.grace_until THEN
            RAISE EXCEPTION 'Organization license expired on %. Operating in read-only mode.', v_store.license_expires_at;
        END IF;
    END IF;

    IF p_module_key IS NOT NULL THEN
        v_mapped_feature := CASE p_module_key
            WHEN 'estimate_memos' THEN 'estimate_memo_mode'
            ELSE NULL
        END;

        IF v_mapped_feature IS NOT NULL THEN
            SELECT is_enabled INTO v_override_enabled
            FROM public.store_entitlement_overrides
            WHERE store_id = p_store_id
              AND feature_key = v_mapped_feature
              AND (expires_at IS NULL OR expires_at > NOW())
            LIMIT 1;
            IF FOUND THEN
                IF NOT v_override_enabled THEN
                    RAISE EXCEPTION 'Module "%" is disabled by entitlement override.', p_module_key;
                END IF;
                RETURN;
            END IF;
        END IF;

        IF v_store.enabled_modules IS NOT NULL THEN
            IF COALESCE((v_store.enabled_modules ->> p_module_key)::BOOLEAN, TRUE) = FALSE THEN
                RAISE EXCEPTION 'Module "%" is disabled for this organization.', p_module_key;
            END IF;
        END IF;
    END IF;
END;
$function$;

-- ------------------------------------------------------------------------------
-- 6. RACE-SAFE SEAT-CAP ENFORCEMENT (assert_seat_available + user_stores TRIGGER)
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.assert_seat_available(p_store_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_max_users INTEGER;
    v_license_status TEXT;
    v_used_seats INTEGER;
BEGIN
    SELECT max_users, license_status
    INTO v_max_users, v_license_status
    FROM public.stores
    WHERE id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'STORE_NOT_FOUND: Store % does not exist.', p_store_id;
    END IF;

    IF v_license_status IN ('SUSPENDED', 'REVOKED', 'RESTRICTED') THEN
        RAISE EXCEPTION 'LICENSE_LOCKED: Cannot add or activate staff while store status is %.', v_license_status;
    END IF;

    SELECT COUNT(*)::INT
    INTO v_used_seats
    FROM public.user_stores
    WHERE store_id = p_store_id
      AND COALESCE(member_status, 'ACTIVE') IN ('ACTIVE', 'INVITED');

    IF v_used_seats >= COALESCE(v_max_users, 3) THEN
        RAISE EXCEPTION 'SEAT_CAP_REACHED: Seat limit reached (% / % seats used). Contact MCodes Support to upgrade max_users.', v_used_seats, COALESCE(v_max_users, 3);
    END IF;

    RETURN jsonb_build_object(
        'allowed', TRUE,
        'used_seats', v_used_seats,
        'max_users', COALESCE(v_max_users, 3)
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.trg_enforce_seat_cap_fn()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_new_counts BOOLEAN := COALESCE(NEW.member_status, 'ACTIVE') IN ('ACTIVE', 'INVITED');
    v_old_counts BOOLEAN := CASE WHEN TG_OP = 'UPDATE' THEN COALESCE(OLD.member_status, 'ACTIVE') IN ('ACTIVE', 'INVITED') ELSE FALSE END;
BEGIN
    IF v_new_counts AND NOT v_old_counts THEN
        PERFORM public.assert_seat_available(NEW.store_id);
    END IF;
    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_enforce_seat_cap ON public.user_stores;
CREATE TRIGGER trg_enforce_seat_cap
    BEFORE INSERT OR UPDATE OF member_status ON public.user_stores
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_enforce_seat_cap_fn();

-- ------------------------------------------------------------------------------
-- 7. WIRE assert_store_access(...) INTO EXISTING FINANCIAL & MASTER RPCs
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_invoice_atomic(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_store_id UUID;
    v_track_stock BOOLEAN := TRUE;
    v_invoice_type VARCHAR(50);
    v_pos_mode VARCHAR(20);
    v_invoice_number VARCHAR(100);
    v_invoice_date DATE;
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

    -- Idempotency First
    v_idempotency_key := NULLIF(TRIM(COALESCE(p_payload->>'idempotency_key', '')), '');
    v_client_bill_id := NULLIF(TRIM(COALESCE(p_payload->>'client_bill_id', '')), '');

    IF v_idempotency_key IS NOT NULL OR v_client_bill_id IS NOT NULL THEN
        SELECT
            id,
            invoice_number,
            invoice_type,
            payment_status,
            COALESCE(grand_total_paise, total_paise, 0) AS total_val,
            COALESCE(paid_amount_paise, 0) AS paid_val,
            COALESCE(balance_amount_paise, 0) AS balance_val
        INTO v_existing_inv
        FROM invoices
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

    v_invoice_type := COALESCE(p_payload->>'invoice_type', 'KACCHA_ESTIMATE');
    PERFORM public.assert_store_access(
        v_store_id,
        'vouchers.create',
        CASE WHEN v_invoice_type = 'KACCHA_ESTIMATE' THEN 'estimate_memo_mode' ELSE NULL END,
        TRUE
    );
    IF v_invoice_type = 'KACCHA_ESTIMATE' THEN
        PERFORM check_store_license_and_module(v_store_id, 'estimate_memos');
    ELSE
        PERFORM check_store_license_and_module(v_store_id, 'tax_invoices');
    END IF;

    v_invoice_date := COALESCE((p_payload->>'invoice_date')::DATE, CURRENT_DATE);

    BEGIN
        PERFORM check_financial_year_lock(v_store_id, v_invoice_date);
    EXCEPTION WHEN OTHERS THEN
        RAISE EXCEPTION '%', SQLERRM;
    END;

    v_pos_mode := COALESCE(p_payload->>'pos_mode', 'RETAIL');
    v_payment_mode := COALESCE(p_payload->>'payment_mode', 'CASH');
    v_client_ref := NULLIF(TRIM(COALESCE(p_payload->>'client_ref', p_payload->>'invoice_number', '')), '');

    IF p_payload->>'party_id' IS NOT NULL AND (p_payload->>'party_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_party_id := (p_payload->>'party_id')::UUID;
    END IF;

    IF v_party_id IS NULL THEN
        SELECT id INTO v_party_id FROM parties WHERE store_id = v_store_id AND code = 'CASH-COUNTER' LIMIT 1;
        IF v_party_id IS NULL THEN
            INSERT INTO parties (store_id, code, name, trade_name, party_type, is_active, area_name)
            VALUES (v_store_id, 'CASH-COUNTER', 'Counter Cash Customer', 'Counter Cash Customer', 'CUSTOMER', TRUE, 'Counter Area')
            ON CONFLICT (store_id, code) DO UPDATE SET is_active = TRUE
            RETURNING id INTO v_party_id;
        END IF;
    END IF;

    -- Fetch store metadata including track_stock toggle
    SELECT state_code, NULLIF(TRIM(invoice_prefix), ''), NULLIF(TRIM(memo_prefix), ''), COALESCE(track_stock, TRUE)
    INTO v_store_state, v_store_inv_prefix, v_store_memo_prefix, v_track_stock
    FROM stores WHERE id = v_store_id;

    SELECT state_code INTO v_party_state FROM parties WHERE id = v_party_id;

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

    -- Collision-Proof Authoritative Server Sequential Numbering
    v_fy := get_financial_year(v_invoice_date);
    IF v_invoice_type = 'PAKKA_GST' THEN
        v_voucher_seq_type := 'TAX_INVOICE';
        v_prefix := COALESCE(v_store_inv_prefix, 'INV');
    ELSE
        v_voucher_seq_type := 'ESTIMATE_MEMO';
        v_prefix := COALESCE(v_store_memo_prefix, 'EST');
    END IF;

    INSERT INTO voucher_sequences (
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
    FROM voucher_sequences
    WHERE store_id = v_store_id
      AND financial_year = v_fy
      AND voucher_type = v_voucher_seq_type
    FOR UPDATE;

    LOOP
        v_next_seq := v_next_seq + 1;
        v_invoice_number := v_prefix || '/' || v_fy || '/' || LPAD(v_next_seq::TEXT, v_padding, '0');
        EXIT WHEN NOT EXISTS (
            SELECT 1 FROM invoices
            WHERE store_id = v_store_id
              AND invoice_type = v_invoice_type
              AND invoice_number = v_invoice_number
        );
    END LOOP;

    UPDATE voucher_sequences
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

    INSERT INTO invoices (
        id, store_id, invoice_type, pos_mode, invoice_number, invoice_date,
        party_id, payment_mode, payment_status, total_paise, grand_total_paise,
        paid_amount_paise, balance_amount_paise,
        subtotal_paise, taxable_paise, taxable_value_paise,
        cgst_paise, sgst_paise, igst_paise, tax_paise, round_off_paise,
        cash_tendered_paise, change_returned_paise,
        notes, client_ref, idempotency_key, client_bill_id,
        packed_by, transporter_name, lr_number, vehicle_number, dispatch_mode,
        packing_charges_paise, handling_charges_paise, freight_charges_paise, freight_gst_rate, freight_gst_paise, transport_charges_paise, transport_gst_rate, transport_gst_paise,
        salesman_id, warehouse_id, sales_order_id, status, created_at, updated_at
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
        v_salesman_id, v_warehouse_id, v_sales_order_id, 'ACTIVE', NOW(), NOW()
    ) RETURNING id INTO v_invoice_id;

    -- Process Line Items (variant-level HSN & GST resolution + conditional stock deduction)
    v_items := p_payload->'items';
    IF v_items IS NOT NULL AND jsonb_array_length(v_items) > 0 THEN
        FOR v_idx IN 0..(jsonb_array_length(v_items) - 1) LOOP
            v_item := v_items->v_idx;

            IF (v_item->>'product_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                v_item_product_id := (v_item->>'product_id')::UUID;
            ELSE
                v_item_product_id := gen_random_uuid();
            END IF;

            v_item_variant_id := NULL;
            IF (v_item->>'variant_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                v_item_variant_id := (v_item->>'variant_id')::UUID;
            END IF;

            v_item_size_id := NULL;
            IF (v_item->>'size_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                v_item_size_id := (v_item->>'size_id')::UUID;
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

            -- Read variant / size / parent product HSN & GST cleanly
            v_var_hsn := NULL; v_var_gst := NULL;
            v_size_hsn := NULL; v_size_gst := NULL;
            v_prod_hsn := NULL; v_prod_gst := NULL;

            IF v_item_variant_id IS NOT NULL THEN
                SELECT NULLIF(TRIM(hsn_code), ''), gst_rate INTO v_var_hsn, v_var_gst
                FROM product_variants WHERE id = v_item_variant_id;
            END IF;

            IF v_item_size_id IS NOT NULL THEN
                SELECT NULLIF(TRIM(hsn_code), ''), gst_rate INTO v_size_hsn, v_size_gst
                FROM product_sizes WHERE id = v_item_size_id;
            END IF;

            SELECT NULLIF(TRIM(hsn_code), ''), gst_rate INTO v_prod_hsn, v_prod_gst
            FROM products WHERE id = v_item_product_id;

            v_item_hsn := COALESCE(v_var_hsn, v_size_hsn, NULLIF(TRIM(v_item->>'hsn_code'), ''), v_prod_hsn);

            -- Strict Tax Gate: Estimate Memos MUST have zero tax on every line item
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

            -- Self-heal product in products table if missing
            IF NOT EXISTS (SELECT 1 FROM products WHERE id = v_item_product_id) THEN
                INSERT INTO products (id, store_id, name, hsn_code, gst_rate, current_stock_base_qty, taxable_rate_paise, memo_rate_paise, is_active)
                VALUES (v_item_product_id, v_store_id, v_item_desc, COALESCE(v_item_hsn, ''), v_item_tax_rate, 0, v_item_rate_paise, v_item_rate_paise, TRUE)
                ON CONFLICT (id) DO NOTHING;
            END IF;

            INSERT INTO invoice_items (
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

            -- Only deduct stock & record stock movements when stores.track_stock = TRUE
            IF v_track_stock THEN
                UPDATE products
                SET current_stock_base_qty = GREATEST(0, current_stock_base_qty - v_item_base_qty),
                    updated_at = NOW()
                WHERE id = v_item_product_id
                RETURNING current_stock_base_qty INTO v_new_stock;

                IF v_item_size_id IS NOT NULL THEN
                    UPDATE product_sizes
                    SET current_stock_base_qty = GREATEST(0, current_stock_base_qty - v_item_base_qty)
                    WHERE id = v_item_size_id;
                END IF;

                IF v_item_variant_id IS NOT NULL THEN
                    UPDATE product_variants
                    SET current_stock_base_qty = GREATEST(0, current_stock_base_qty - v_item_base_qty)
                    WHERE id = v_item_variant_id;
                END IF;

                INSERT INTO stock_movements (
                    id, store_id, product_id, variant_id, size_id, warehouse_id,
                    movement_type, reference_type, reference_id, reference_number,
                    quantity_base_units, unit_cost_paise, balance_after_base_units,
                    notes, created_at
                ) VALUES (
                    gen_random_uuid(), v_store_id, v_item_product_id, v_item_variant_id, v_item_size_id, v_warehouse_id,
                    'SALE_OUT',
                    CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
                    v_invoice_id, v_invoice_number,
                    -v_item_base_qty, v_item_rate_paise, COALESCE(v_new_stock, 0),
                    'Sold on #' || v_invoice_number, NOW()
                );
            END IF;
        END LOOP;
    END IF;

    -- Double-Entry Ledger Posting
    v_ledger_book := CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX' ELSE 'MEMO' END;
    v_cash_account_id := get_ledger_account_id(v_store_id, 'ACC-CASH');
    v_bank_account_id := get_ledger_account_id(v_store_id, 'ACC-BANK');
    v_debtors_account_id := get_ledger_account_id(v_store_id, 'ACC-DEBTORS');
    v_sales_account_id := get_ledger_account_id(v_store_id, 'ACC-SALES');
    v_cgst_account_id := get_ledger_account_id(v_store_id, 'ACC-CGST');
    v_sgst_account_id := get_ledger_account_id(v_store_id, 'ACC-SGST');
    v_igst_account_id := get_ledger_account_id(v_store_id, 'ACC-IGST');
    v_round_off_account_id := get_ledger_account_id(v_store_id, 'ACC-ROUNDOFF');

    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise,
        narration, is_reversal, created_at
    ) VALUES (
        v_store_id, v_ledger_book, v_invoice_id, v_invoice_number,
        CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
        v_invoice_date, v_debtors_account_id, v_party_id, v_total_paise, 0,
        'Bill #' || v_invoice_number || ' (' || v_payment_status || ')', FALSE, NOW()
    );

    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise,
        narration, is_reversal, created_at
    ) VALUES (
        v_store_id, v_ledger_book, v_invoice_id, v_invoice_number,
        CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
        v_invoice_date, v_sales_account_id, NULL, 0, (v_total_paise - v_tax_paise - v_round_off_paise),
        'Revenue from #' || v_invoice_number, FALSE, NOW()
    );

    IF v_invoice_type = 'PAKKA_GST' AND v_tax_paise > 0 THEN
        IF v_is_interstate AND v_igst_paise > 0 THEN
            INSERT INTO ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise,
                narration, is_reversal, created_at
            ) VALUES (
                v_store_id, 'TAX', v_invoice_id, v_invoice_number, 'TAX_INVOICE',
                v_invoice_date, v_igst_account_id, NULL, 0, v_igst_paise,
                'IGST Output on #' || v_invoice_number, FALSE, NOW()
            );
        ELSE
            IF v_cgst_paise > 0 THEN
                INSERT INTO ledger_entries (
                    store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                    entry_date, account_id, party_id, debit_paise, credit_paise,
                    narration, is_reversal, created_at
                ) VALUES (
                    v_store_id, 'TAX', v_invoice_id, v_invoice_number, 'TAX_INVOICE',
                    v_invoice_date, v_cgst_account_id, NULL, 0, v_cgst_paise,
                    'CGST Output on #' || v_invoice_number, FALSE, NOW()
                );
            END IF;
            IF v_sgst_paise > 0 THEN
                INSERT INTO ledger_entries (
                    store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                    entry_date, account_id, party_id, debit_paise, credit_paise,
                    narration, is_reversal, created_at
                ) VALUES (
                    v_store_id, 'TAX', v_invoice_id, v_invoice_number, 'TAX_INVOICE',
                    v_invoice_date, v_sgst_account_id, NULL, 0, v_sgst_paise,
                    'SGST Output on #' || v_invoice_number, FALSE, NOW()
                );
            END IF;
        END IF;
    END IF;

    IF v_round_off_paise != 0 THEN
        IF v_round_off_paise > 0 THEN
            INSERT INTO ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise,
                narration, is_reversal, created_at
            ) VALUES (
                v_store_id, v_ledger_book, v_invoice_id, v_invoice_number,
                CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
                v_invoice_date, v_round_off_account_id, NULL, 0, v_round_off_paise,
                'Round Off Adjustment on #' || v_invoice_number, FALSE, NOW()
            );
        ELSE
            INSERT INTO ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise,
                narration, is_reversal, created_at
            ) VALUES (
                v_store_id, v_ledger_book, v_invoice_id, v_invoice_number,
                CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
                v_invoice_date, v_round_off_account_id, NULL, ABS(v_round_off_paise), 0,
                'Round Off Adjustment on #' || v_invoice_number, FALSE, NOW()
            );
        END IF;
    END IF;

    IF v_paid_paise > 0 THEN
        v_payment_number := get_next_voucher_number(v_store_id, 'RECEIPT', v_invoice_date);

        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise,
            narration, is_reversal, created_at
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_payment_number, 'RECEIPT',
            v_invoice_date,
            CASE WHEN v_payment_mode IN ('BANK_TRANSFER', 'UPI') THEN v_bank_account_id ELSE v_cash_account_id END,
            NULL, v_paid_paise, 0,
            'Payment Received on #' || v_invoice_number || ' via ' || v_payment_mode, FALSE, NOW()
        );

        INSERT INTO ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise,
            narration, is_reversal, created_at
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_payment_number, 'RECEIPT',
            v_invoice_date, v_debtors_account_id, v_party_id,
            0, v_paid_paise,
            'Payment Receipt against #' || v_invoice_number, FALSE, NOW()
        );

        INSERT INTO bill_payments (
            store_id, invoice_id, party_id, payment_number,
            payment_date, amount_paise, payment_mode, reference_number,
            notes, created_at
        ) VALUES (
            v_store_id, v_invoice_id, v_party_id, v_payment_number,
            v_invoice_date, v_paid_paise, v_payment_mode, v_invoice_number,
            'POS Settlement for #' || v_invoice_number, NOW()
        ) RETURNING id INTO v_payment_id;
    END IF;

    IF v_party_id IS NOT NULL THEN
        UPDATE parties
        SET current_balance_paise = GREATEST(0, COALESCE(current_balance_paise, 0) + v_balance_paise),
            updated_at = NOW()
        WHERE id = v_party_id;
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
        'message', 'Invoice created and posted to ledger atomically.'
    );
END;
$function$;

CREATE OR REPLACE FUNCTION public.log_bill_payment_atomic(p_invoice_id uuid, p_amount_paise bigint, p_payment_mode character varying, p_payment_date date DEFAULT CURRENT_DATE, p_reference_number character varying DEFAULT NULL::character varying, p_notes text DEFAULT NULL::text, p_user_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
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

    -- Try live invoices first
    SELECT * INTO v_inv
    FROM invoices
    WHERE id = p_invoice_id
    FOR UPDATE;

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
        -- Try historical party_opening_bills row
        SELECT * INTO v_open_bill
        FROM party_opening_bills
        WHERE id = p_invoice_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Bill % not found in invoices or party_opening_bills.', p_invoice_id;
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

    IF v_party_id IS NOT NULL THEN
        SELECT * INTO v_party
        FROM parties
        WHERE id = v_party_id
        FOR UPDATE;
    END IF;

    PERFORM public.assert_store_access(v_store_id, 'vouchers.create', NULL, TRUE);

    v_payment_number := get_next_voucher_number(v_store_id, 'RECEIPT', p_payment_date);

    INSERT INTO bill_payments (
        store_id, invoice_id, opening_bill_id, party_id, payment_number,
        payment_date, amount_paise, payment_mode, reference_number,
        notes, created_by, created_at
    ) VALUES (
        v_store_id,
        CASE WHEN v_is_opening_bill THEN NULL ELSE p_invoice_id END,
        CASE WHEN v_is_opening_bill THEN p_invoice_id ELSE NULL END,
        v_party_id, v_payment_number,
        p_payment_date, p_amount_paise, p_payment_mode, p_reference_number,
        p_notes, p_user_id, NOW()
    )
    RETURNING id INTO v_payment_id;

    IF v_is_opening_bill THEN
        UPDATE party_opening_bills
        SET paid_amount_paise = v_new_paid,
            status = v_new_status,
            updated_at = NOW()
        WHERE id = p_invoice_id;
    ELSE
        UPDATE invoices
        SET paid_amount_paise = v_new_paid,
            balance_amount_paise = v_new_balance,
            payment_status = v_new_status,
            updated_at = NOW()
        WHERE id = p_invoice_id;
    END IF;

    v_cash_acc_id := get_ledger_account_id(v_store_id, 'ACC-CASH');
    v_bank_acc_id := get_ledger_account_id(v_store_id, 'ACC-BANK');
    v_debtors_acc_id := get_ledger_account_id(v_store_id, 'ACC-DEBTORS');

    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_at
    ) VALUES (
        v_store_id, v_ledger_book, v_payment_id, v_payment_number, 'RECEIPT',
        p_payment_date,
        CASE WHEN p_payment_mode IN ('BANK_TRANSFER', 'BANK', 'UPI', 'CHEQUE') AND v_bank_acc_id IS NOT NULL
             THEN v_bank_acc_id ELSE v_cash_acc_id END,
        v_party_id, p_amount_paise, 0,
        'Agst Ref ' || v_doc_label || ' #' || v_doc_number || ' via ' || p_payment_mode,
        FALSE, NOW()
    );

    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_at
    ) VALUES (
        v_store_id, v_ledger_book, v_payment_id, v_payment_number, 'RECEIPT',
        p_payment_date, v_debtors_acc_id, v_party_id,
        0, p_amount_paise,
        'Agst Ref ' || v_doc_label || ' #' || v_doc_number || ' via ' || p_payment_mode,
        FALSE, NOW()
    );

    IF v_party.id IS NOT NULL THEN
        UPDATE parties
        SET current_balance_paise = GREATEST(0, current_balance_paise - p_amount_paise),
            updated_at = NOW()
        WHERE id = v_party.id;

        -- Auto-release Credit Lock when zero overdue unpaid live or opening bills remain
        SELECT (
            EXISTS (
                SELECT 1 FROM invoices
                WHERE party_id = v_party.id
                  AND store_id = v_store_id
                  AND status NOT IN ('VOIDED', 'CANCELLED')
                  AND balance_amount_paise > 0
                  AND (
                      (due_date IS NOT NULL AND due_date < CURRENT_DATE)
                      OR (COALESCE(v_party.credit_days, v_party.credit_limit_days, 0) > 0
                          AND (invoice_date + COALESCE(v_party.credit_days, v_party.credit_limit_days, 0)) < CURRENT_DATE)
                  )
            )
            OR EXISTS (
                SELECT 1 FROM party_opening_bills
                WHERE party_id = v_party.id
                  AND store_id = v_store_id
                  AND status <> 'PAID'
                  AND (original_amount_paise - paid_amount_paise) > 0
                  AND due_date IS NOT NULL
                  AND due_date < CURRENT_DATE
            )
        ) INTO v_has_overdue;

        IF NOT v_has_overdue AND COALESCE(v_party.credit_hold, FALSE) THEN
            UPDATE parties
            SET credit_hold = FALSE,
                credit_hold_reason = NULL,
                updated_at = NOW()
            WHERE id = v_party.id;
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
$function$
;

CREATE OR REPLACE FUNCTION public.void_estimate_memo_atomic(p_store_id uuid, p_invoice_id uuid, p_reason text DEFAULT 'Voided from Master Bill Register'::text, p_user_id uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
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

    SELECT COALESCE(track_stock, TRUE) INTO v_track_stock FROM stores WHERE id = p_store_id;

    SELECT * INTO v_inv
    FROM invoices
    WHERE id = p_invoice_id AND store_id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Document % not found.', p_invoice_id;
    END IF;

    IF v_inv.status = 'VOIDED' THEN
        RAISE EXCEPTION 'Document % is already voided.', v_inv.invoice_number;
    END IF;

    IF v_inv.invoice_type = 'PAKKA_GST' THEN
        RAISE EXCEPTION 'Statutory Tax Invoices cannot be voided. Issue a Credit Note or execute cancellation.';
    END IF;

    SELECT name INTO v_party_name FROM parties WHERE id = v_inv.party_id;

    SELECT jsonb_agg(to_jsonb(i)) INTO v_items_payload
    FROM invoice_items i
    WHERE i.invoice_id = p_invoice_id;

    INSERT INTO voided_documents_archive (
        store_id, document_type, document_id, document_number,
        party_id, party_name, total_paise, deleted_by, deleted_at,
        deletion_reason, document_payload
    ) VALUES (
        p_store_id, 'ESTIMATE_MEMO', v_inv.id, v_inv.invoice_number,
        v_inv.party_id, v_party_name, v_inv.total_paise, p_user_id, NOW(),
        COALESCE(p_reason, 'Voided from Master Bill Register / Recovery Desk'),
        jsonb_build_object('header', to_jsonb(v_inv), 'items', v_items_payload)
    );

    IF v_track_stock THEN
        FOR v_item IN SELECT * FROM invoice_items WHERE invoice_id = p_invoice_id
        LOOP
            UPDATE products
            SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted,
                updated_at = NOW()
            WHERE id = v_item.product_id
            RETURNING current_stock_base_qty INTO v_curr_stock;

            IF v_item.size_id IS NOT NULL THEN
                UPDATE product_sizes
                SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted
                WHERE id = v_item.size_id;
            END IF;

            IF v_item.variant_id IS NOT NULL THEN
                UPDATE product_variants
                SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted
                WHERE id = v_item.variant_id;
            END IF;

            INSERT INTO stock_movements (
                id, store_id, product_id, variant_id, size_id, warehouse_id,
                movement_type, reference_type, reference_id, reference_number,
                quantity_base_units, unit_cost_paise, balance_after_base_units,
                notes, created_at
            ) VALUES (
                gen_random_uuid(), p_store_id, v_item.product_id, v_item.variant_id, v_item.size_id, v_inv.warehouse_id,
                'VOID_RETURN', 'ESTIMATE_MEMO', v_inv.id, v_inv.invoice_number,
                v_item.base_quantity_deducted, v_item.unit_rate_paise, COALESCE(v_curr_stock, 0),
                'Stock restored upon voiding Estimate Memo #' || v_inv.invoice_number, NOW()
            );
        END LOOP;
    END IF;

    UPDATE invoices
    SET status = 'VOIDED',
        notes = COALESCE(notes, '') || ' [VOIDED: ' || COALESCE(p_reason, 'Voided by user') || ' at ' || NOW() || ']',
        updated_at = NOW()
    WHERE id = p_invoice_id;

    v_memo_sales_acc := get_ledger_account_id(p_store_id, 'ACC-SALES-MEMO');
    v_debtors_acc := get_ledger_account_id(p_store_id, 'ACC-DEBTORS');

    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_at
    ) VALUES (
        p_store_id, 'MEMO', v_inv.id, v_inv.invoice_number, 'SALE_REVERSAL',
        CURRENT_DATE, v_memo_sales_acc, v_inv.party_id, COALESCE(v_inv.taxable_value_paise, v_inv.total_paise), 0,
        'REVERSAL: Voided Estimate Memo #' || v_inv.invoice_number, TRUE, NOW()
    );

    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_at
    ) VALUES (
        p_store_id, 'MEMO', v_inv.id, v_inv.invoice_number, 'SALE_REVERSAL',
        CURRENT_DATE, v_debtors_acc, v_inv.party_id, 0, v_inv.total_paise,
        'REVERSAL: Voided Estimate Memo #' || v_inv.invoice_number, TRUE, NOW()
    );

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
$function$
;

CREATE OR REPLACE FUNCTION public.create_purchase_bill_atomic(p_payload jsonb)
 RETURNS jsonb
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
    PERFORM public.assert_store_access(v_store_id, 'vouchers.create', NULL, TRUE);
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
$function$
;

CREATE OR REPLACE FUNCTION public.create_credit_note_atomic(p_payload jsonb)
 RETURNS jsonb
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
    v_user_id UUID;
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
    PERFORM check_store_license_and_module(v_store_id, 'tax_invoices');
    SELECT COALESCE(track_stock, TRUE) INTO v_track_stock FROM stores WHERE id = v_store_id;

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

    v_cn_number := get_next_voucher_number(v_store_id, 'CREDIT_NOTE', CURRENT_DATE);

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

    v_items := p_payload->'items';
    IF v_track_stock AND v_items IS NOT NULL AND jsonb_array_length(v_items) > 0 THEN
        FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
        LOOP
            IF (v_item->>'product_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                UPDATE products
                SET current_stock_base_qty = current_stock_base_qty + (v_item->>'quantity')::NUMERIC,
                    updated_at = NOW()
                WHERE id = (v_item->>'product_id')::UUID
                RETURNING current_stock_base_qty INTO v_curr_stock;

                IF (v_item->>'size_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                    UPDATE product_sizes
                    SET current_stock_base_qty = current_stock_base_qty + (v_item->>'quantity')::NUMERIC
                    WHERE id = (v_item->>'size_id')::UUID;
                END IF;

                IF (v_item->>'variant_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                    UPDATE product_variants
                    SET current_stock_base_qty = current_stock_base_qty + (v_item->>'quantity')::NUMERIC
                    WHERE id = (v_item->>'variant_id')::UUID;
                END IF;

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

    v_taxable_paise := ROUND(v_amount_paise / 1.18);
    v_cgst_paise := ROUND((v_amount_paise - v_taxable_paise) / 2.0);
    v_sgst_paise := (v_amount_paise - v_taxable_paise) - v_cgst_paise;

    v_acc_debtors := get_ledger_account_id(v_store_id, 'ACC-DEBTORS');
    v_acc_sales_tax := get_ledger_account_id(v_store_id, 'ACC-SALES-TAX');
    v_acc_cgst_out := get_ledger_account_id(v_store_id, 'ACC-CGST-OUT');
    v_acc_sgst_out := get_ledger_account_id(v_store_id, 'ACC-SGST-OUT');

    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
    ) VALUES (
        v_store_id, 'TAX', v_cn_id, v_cn_number, 'CREDIT_NOTE',
        CURRENT_DATE, v_acc_debtors, v_party_id, 0, v_amount_paise,
        'Credit Note #' || v_cn_number || ' against Tax Invoice #' || v_inv.invoice_number,
        v_user_id
    );

    INSERT INTO ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
    ) VALUES (
        v_store_id, 'TAX', v_cn_id, v_cn_number, 'CREDIT_NOTE',
        CURRENT_DATE, v_acc_sales_tax, v_party_id, v_taxable_paise, 0,
        'Sales Return reversal under Credit Note #' || v_cn_number,
        v_user_id
    );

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
$function$
;

CREATE OR REPLACE FUNCTION public.delete_party_atomic(p_store_id uuid, p_party_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_party parties%ROWTYPE;
    v_has_history BOOLEAN := FALSE;
    v_mode TEXT := 'HARD';
    v_user_id UUID := auth.uid();
BEGIN
    IF NOT is_store_accessible(p_store_id) THEN
        RAISE EXCEPTION 'Unauthorized: store % is not accessible.', p_store_id;
    END IF;

    PERFORM public.assert_store_access(p_store_id, 'masters.manage', NULL, TRUE);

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
$function$
;

CREATE OR REPLACE FUNCTION public.delete_product_atomic(p_store_id uuid, p_product_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_prod products%ROWTYPE;
    v_has_history BOOLEAN := FALSE;
    v_mode TEXT := 'HARD';
    v_user_id UUID := auth.uid();
BEGIN
    IF NOT is_store_accessible(p_store_id) THEN
        RAISE EXCEPTION 'Unauthorized: store % is not accessible.', p_store_id;
    END IF;

    PERFORM public.assert_store_access(p_store_id, 'masters.manage', NULL, TRUE);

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
$function$
;

CREATE OR REPLACE FUNCTION public.delete_products_bulk_atomic(p_store_id uuid, p_product_ids uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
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

    PERFORM public.assert_store_access(p_store_id, 'masters.manage', NULL, TRUE);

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
$function$
;

CREATE OR REPLACE FUNCTION public.delete_staff_member_atomic(p_store_id uuid, p_staff_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_staff staff_members%ROWTYPE;
    v_other_owners INT := 0;
    v_user_id UUID := auth.uid();
BEGIN
    IF NOT is_store_accessible(p_store_id) THEN
        RAISE EXCEPTION 'Unauthorized: store % is not accessible.', p_store_id;
    END IF;

    PERFORM public.assert_store_access(p_store_id, 'masters.manage', NULL, TRUE);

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
$function$
;

CREATE OR REPLACE FUNCTION public.delete_warehouse_atomic(p_store_id uuid, p_warehouse_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_wh warehouses%ROWTYPE;
    v_has_history BOOLEAN := FALSE;
    v_mode TEXT := 'HARD';
    v_user_id UUID := auth.uid();
BEGIN
    IF NOT is_store_accessible(p_store_id) THEN
        RAISE EXCEPTION 'Unauthorized: store % is not accessible.', p_store_id;
    END IF;

    PERFORM public.assert_store_access(p_store_id, 'masters.manage', 'multi_godown', TRUE);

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
$function$
;

NOTIFY pgrst, 'reload schema';
