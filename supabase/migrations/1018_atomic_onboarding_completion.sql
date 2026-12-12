-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Migration 1018
-- 1018_atomic_onboarding_completion.sql
-- Purpose:
--   1. Add explicit onboarding_completed flags to profiles, stores & store_settings
--      and safely backfill existing active tenants (never locking out active stores).
--   2. Allow self-upsert (SELECT / INSERT / UPDATE) on profiles and confirm
--      OWNER / COMPANY_ADMIN RLS on store_settings during PENDING_ONBOARDING.
--   3. Permit trigger-guarded PENDING_ONBOARDING -> ACTIVE transition ONLY inside
--      SECURITY DEFINER complete_onboarding_atomic() while keeping all client-side
--      license/billing/SUSPENDED/REVOKED protections strictly locked.
-- ==============================================================================

-- 1. Explicit onboarding completion flags across profile, store & operational settings
ALTER TABLE public.profiles
  ADD COLUMN IF NOT EXISTS onboarding_completed BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.stores
  ADD COLUMN IF NOT EXISTS onboarding_completed BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.store_settings
  ADD COLUMN IF NOT EXISTS onboarding_completed BOOLEAN NOT NULL DEFAULT FALSE;

-- Safe idempotent backfill for already-active stores (never marks PENDING_ONBOARDING as completed)
UPDATE public.stores
SET onboarding_completed = TRUE
WHERE COALESCE(license_status, 'ACTIVE') <> 'PENDING_ONBOARDING'
  AND onboarding_completed = FALSE;

UPDATE public.store_settings ss
SET onboarding_completed = TRUE,
    updated_at = NOW()
FROM public.stores s
WHERE s.id = ss.store_id
  AND COALESCE(s.license_status, 'ACTIVE') <> 'PENDING_ONBOARDING'
  AND ss.onboarding_completed = FALSE;

UPDATE public.profiles p
SET onboarding_completed = TRUE,
    updated_at = NOW()
WHERE p.onboarding_completed = FALSE
  AND (
    COALESCE(p.is_super_admin, FALSE) = TRUE
    OR EXISTS (
      SELECT 1
      FROM public.user_stores us
      JOIN public.stores s ON s.id = us.store_id
      WHERE us.user_id = p.id
        AND COALESCE(us.is_active, TRUE) = TRUE
        AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
        AND COALESCE(s.license_status, 'ACTIVE') <> 'PENDING_ONBOARDING'
    )
  );

-- Auto-mark ACTIVE newly inserted stores as onboarding_completed = TRUE unless PENDING_ONBOARDING
CREATE OR REPLACE FUNCTION public.trg_stores_default_onboarding_fn()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF COALESCE(NEW.license_status, 'ACTIVE') <> 'PENDING_ONBOARDING' THEN
        NEW.onboarding_completed := TRUE;
    END IF;
    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_stores_default_onboarding ON public.stores;
CREATE TRIGGER trg_stores_default_onboarding
    BEFORE INSERT ON public.stores
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_stores_default_onboarding_fn();

-- 2. Verify profiles self INSERT/SELECT/UPDATE & store_settings OWNER/COMPANY_ADMIN RLS
DROP POLICY IF EXISTS profiles_insert_self ON public.profiles;
CREATE POLICY profiles_insert_self ON public.profiles
    FOR INSERT TO authenticated
    WITH CHECK (id = auth.uid() OR public.is_platform_super_admin());

DROP POLICY IF EXISTS profiles_update_self ON public.profiles;
CREATE POLICY profiles_update_self ON public.profiles
    FOR UPDATE TO authenticated
    USING (id = auth.uid() OR public.is_platform_super_admin())
    WITH CHECK (id = auth.uid() OR public.is_platform_super_admin());

DROP POLICY IF EXISTS store_settings_admin_write_policy ON public.store_settings;
CREATE POLICY store_settings_admin_write_policy ON public.store_settings
    FOR ALL TO authenticated
    USING (
        public.is_platform_super_admin()
        OR EXISTS (
            SELECT 1 FROM public.user_stores us
            WHERE us.store_id = store_settings.store_id
              AND us.user_id = auth.uid()
              AND COALESCE(us.is_active, FALSE) = TRUE
              AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
              AND us.role IN ('OWNER', 'COMPANY_ADMIN')
        )
    )
    WITH CHECK (
        public.is_platform_super_admin()
        OR EXISTS (
            SELECT 1 FROM public.user_stores us
            WHERE us.store_id = store_settings.store_id
              AND us.user_id = auth.uid()
              AND COALESCE(us.is_active, FALSE) = TRUE
              AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
              AND us.role IN ('OWNER', 'COMPANY_ADMIN')
        )
    );

-- 3. Trigger guard: allow ONLY controlled PENDING_ONBOARDING -> ACTIVE inside complete_onboarding_atomic
CREATE OR REPLACE FUNCTION public.guard_stores_license_columns()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_is_privileged BOOLEAN;
    v_is_controlled_onboarding BOOLEAN := FALSE;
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

    v_is_controlled_onboarding := COALESCE(
        COALESCE(current_setting('mas.internal_onboarding_transition', true), '') = 'true'
        AND OLD.license_status = 'PENDING_ONBOARDING'
        AND NEW.license_status = 'ACTIVE'
        AND NEW.one_time_paid_amount_paise IS NOT DISTINCT FROM OLD.one_time_paid_amount_paise
        AND NEW.one_time_paid_at IS NOT DISTINCT FROM OLD.one_time_paid_at
        AND NEW.plan_code IS NOT DISTINCT FROM OLD.plan_code
        AND NEW.billing_cycle IS NOT DISTINCT FROM OLD.billing_cycle
        AND NEW.subscription_expires_at IS NOT DISTINCT FROM OLD.subscription_expires_at
        AND NEW.grace_until IS NOT DISTINCT FROM OLD.grace_until
        AND NEW.max_users IS NOT DISTINCT FROM OLD.max_users
        AND NEW.license_type IS NOT DISTINCT FROM OLD.license_type
        AND NEW.license_expires_at IS NOT DISTINCT FROM OLD.license_expires_at,
        FALSE
    );

    IF NOT COALESCE(v_is_privileged, FALSE) THEN
        IF (NEW.license_status IS DISTINCT FROM OLD.license_status AND NOT COALESCE(v_is_controlled_onboarding, FALSE))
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

-- 4. Canonical Atomic Onboarding Completion RPC
CREATE OR REPLACE FUNCTION public.complete_onboarding_atomic(
    p_store_id UUID,
    p_full_name TEXT DEFAULT NULL,
    p_phone TEXT DEFAULT NULL,
    p_store_name TEXT DEFAULT NULL,
    p_legal_name TEXT DEFAULT NULL,
    p_trade_name TEXT DEFAULT NULL,
    p_gstin TEXT DEFAULT NULL,
    p_address TEXT DEFAULT NULL,
    p_city TEXT DEFAULT NULL,
    p_state TEXT DEFAULT NULL,
    p_state_code TEXT DEFAULT NULL,
    p_pincode TEXT DEFAULT NULL,
    p_invoice_prefix TEXT DEFAULT NULL,
    p_memo_prefix TEXT DEFAULT NULL,
    p_logo_data_url TEXT DEFAULT NULL,
    p_bank_details JSONB DEFAULT NULL,
    p_approval_pin TEXT DEFAULT NULL,
    p_track_stock BOOLEAN DEFAULT TRUE
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_email TEXT;
    v_is_super BOOLEAN := FALSE;
    v_is_admin BOOLEAN := FALSE;
    v_store RECORD;
    v_updated_store public.stores%ROWTYPE;
    v_updated_profile public.profiles%ROWTYPE;
    v_updated_settings public.store_settings%ROWTYPE;
    v_clean_pin TEXT := NULLIF(BTRIM(COALESCE(p_approval_pin, '')), '');
    v_track_stock BOOLEAN := COALESCE(p_track_stock, TRUE);
    v_prev_status TEXT;
    v_next_status TEXT;
    v_full_name TEXT := NULLIF(BTRIM(COALESCE(p_full_name, '')), '');
    v_phone TEXT := NULLIF(BTRIM(COALESCE(p_phone, '')), '');
    v_store_name TEXT := NULLIF(BTRIM(COALESCE(p_store_name, '')), '');
    v_address TEXT := NULLIF(BTRIM(COALESCE(p_address, '')), '');
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'AUTH_REQUIRED: Active session required to complete onboarding.';
    END IF;

    IF p_store_id IS NULL THEN
        RAISE EXCEPTION 'INVALID_STORE: store_id is required.';
    END IF;

    IF v_clean_pin IS NOT NULL THEN
        IF LENGTH(v_clean_pin) < 4 OR LENGTH(v_clean_pin) > 6 OR v_clean_pin !~ '^\d+$' THEN
            RAISE EXCEPTION 'Approval PIN must be strictly 4 to 6 numeric digits.';
        END IF;
    END IF;

    v_is_super := public.is_platform_super_admin();
    SELECT EXISTS (
        SELECT 1
        FROM public.user_stores us
        WHERE us.store_id = p_store_id
          AND us.user_id = v_uid
          AND COALESCE(us.is_active, FALSE) = TRUE
          AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
          AND us.role IN ('OWNER', 'COMPANY_ADMIN')
    ) INTO v_is_admin;

    IF NOT v_is_super AND NOT v_is_admin THEN
        RAISE EXCEPTION 'FORBIDDEN: Only Store Owner or Company Admin may complete onboarding.';
    END IF;

    SELECT *
    INTO v_store
    FROM public.stores
    WHERE id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'STORE_NOT_FOUND: Store % does not exist.', p_store_id;
    END IF;

    v_prev_status := COALESCE(v_store.license_status, 'ACTIVE');
    IF v_prev_status IN ('SUSPENDED', 'REVOKED') OR COALESCE(v_store.license_type, '') = 'SUSPENDED' THEN
        RAISE EXCEPTION 'LICENSE_LOCKED: Store status is %. Contact MCodes Support.', v_prev_status;
    END IF;

    SELECT LOWER(email) INTO v_email FROM auth.users WHERE id = v_uid;

    -- A. Upsert authenticated user's profile cleanly (creates row if absent)
    INSERT INTO public.profiles (
        id, email, full_name, phone, onboarding_completed, created_at, updated_at
    ) VALUES (
        v_uid,
        v_email,
        COALESCE(v_full_name, v_store.owner_name, 'Store Owner'),
        COALESCE(v_phone, v_store.owner_phone, ''),
        TRUE,
        NOW(),
        NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
        email = COALESCE(public.profiles.email, EXCLUDED.email),
        full_name = COALESCE(v_full_name, public.profiles.full_name, EXCLUDED.full_name),
        phone = COALESCE(v_phone, public.profiles.phone, EXCLUDED.phone),
        onboarding_completed = TRUE,
        updated_at = NOW()
    RETURNING * INTO v_updated_profile;

    v_next_status := CASE
        WHEN v_prev_status = 'PENDING_ONBOARDING' THEN 'ACTIVE'
        ELSE v_prev_status
    END;

    -- B. Controlled store business profile + PENDING_ONBOARDING -> ACTIVE transition
    PERFORM set_config('mas.internal_onboarding_transition', 'true', true);
    UPDATE public.stores
    SET name = COALESCE(v_store_name, name),
        legal_name = COALESCE(NULLIF(BTRIM(COALESCE(p_legal_name, '')), ''), v_store_name, legal_name),
        trade_name = COALESCE(NULLIF(BTRIM(COALESCE(p_trade_name, '')), ''), v_store_name, trade_name),
        gstin = COALESCE(NULLIF(UPPER(BTRIM(COALESCE(p_gstin, ''))), ''), gstin),
        full_address = COALESCE(v_address, full_address),
        address_line1 = COALESCE(v_address, address_line1),
        city = COALESCE(NULLIF(BTRIM(COALESCE(p_city, '')), ''), city),
        state = COALESCE(NULLIF(BTRIM(COALESCE(p_state, '')), ''), state),
        state_code = COALESCE(NULLIF(BTRIM(COALESCE(p_state_code, '')), ''), state_code),
        pincode = COALESCE(NULLIF(BTRIM(COALESCE(p_pincode, '')), ''), pincode),
        owner_name = COALESCE(v_full_name, owner_name),
        owner_phone = COALESCE(v_phone, owner_phone),
        invoice_prefix = COALESCE(NULLIF(UPPER(BTRIM(COALESCE(p_invoice_prefix, ''))), ''), invoice_prefix),
        memo_prefix = COALESCE(NULLIF(UPPER(BTRIM(COALESCE(p_memo_prefix, ''))), ''), memo_prefix),
        logo_data_url = CASE
            WHEN p_logo_data_url IS NOT NULL THEN NULLIF(BTRIM(p_logo_data_url), '')
            ELSE logo_data_url
        END,
        bank_details = CASE
            WHEN p_bank_details IS NOT NULL AND jsonb_typeof(p_bank_details) = 'object' THEN p_bank_details
            ELSE bank_details
        END,
        license_status = v_next_status,
        track_stock = v_track_stock,
        track_stock_configured = TRUE,
        onboarding_completed = TRUE,
        updated_at = NOW()
    WHERE id = p_store_id
    RETURNING * INTO v_updated_store;
    PERFORM set_config('mas.internal_onboarding_transition', '', true);

    -- C. Upsert store_settings atomically
    INSERT INTO public.store_settings (
        store_id, track_stock, track_stock_configured, onboarding_completed, updated_at
    ) VALUES (
        p_store_id, v_track_stock, TRUE, TRUE, NOW()
    )
    ON CONFLICT (store_id) DO UPDATE SET
        track_stock = EXCLUDED.track_stock,
        track_stock_configured = TRUE,
        onboarding_completed = TRUE,
        updated_at = NOW()
    RETURNING * INTO v_updated_settings;

    -- D. Hash & store optional Approval PIN server-side via pgcrypto crypt()
    IF v_clean_pin IS NOT NULL THEN
        PERFORM public.set_approval_pin(p_store_id, v_clean_pin);
        UPDATE public.store_settings
        SET is_pin_configured = TRUE,
            updated_at = NOW()
        WHERE store_id = p_store_id
        RETURNING * INTO v_updated_settings;

        SELECT * INTO v_updated_store FROM public.stores WHERE id = p_store_id;
    END IF;

    -- E. Sync staff_members display name/phone if row exists
    UPDATE public.staff_members
    SET name = COALESCE(v_full_name, name),
        phone = COALESCE(v_phone, phone),
        updated_at = NOW()
    WHERE store_id = p_store_id
      AND (user_id = v_uid OR (v_email IS NOT NULL AND LOWER(email) = v_email));

    -- F. Immutable audit log entry
    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, table_name, record_id, action,
        previous_state, new_state, timestamp, created_at
    ) VALUES (
        p_store_id,
        v_uid,
        'stores',
        p_store_id::TEXT,
        'stores',
        p_store_id::TEXT,
        'ONBOARDING_COMPLETED',
        jsonb_build_object(
            'license_status', v_prev_status,
            'onboarding_completed', COALESCE(v_store.onboarding_completed, FALSE)
        ),
        jsonb_build_object(
            'actor_user_id', v_uid,
            'track_stock', v_track_stock,
            'previous_license_status', v_prev_status,
            'new_license_status', v_next_status,
            'onboarding_completed', TRUE,
            'pin_configured', (v_clean_pin IS NOT NULL)
        ),
        NOW(),
        NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'store_id', p_store_id,
        'license_status', v_next_status,
        'profile', to_jsonb(v_updated_profile),
        'store', to_jsonb(v_updated_store),
        'store_settings', to_jsonb(v_updated_settings)
    );
END;
$function$;

GRANT EXECUTE ON FUNCTION public.complete_onboarding_atomic(
    UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT, JSONB, TEXT, BOOLEAN
) TO authenticated;

-- Backward-compatible JSONB wrapper delegating strictly to complete_onboarding_atomic
CREATE OR REPLACE FUNCTION public.complete_store_onboarding_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_store_id UUID := NULLIF(BTRIM(p_payload ->> 'store_id'), '')::UUID;
BEGIN
    RETURN public.complete_onboarding_atomic(
        p_store_id := v_store_id,
        p_full_name := p_payload ->> 'owner_name',
        p_phone := p_payload ->> 'owner_phone',
        p_store_name := p_payload ->> 'name',
        p_legal_name := p_payload ->> 'legal_name',
        p_trade_name := p_payload ->> 'trade_name',
        p_gstin := p_payload ->> 'gstin',
        p_address := p_payload ->> 'full_address',
        p_city := p_payload ->> 'city',
        p_state := p_payload ->> 'state',
        p_state_code := p_payload ->> 'state_code',
        p_pincode := p_payload ->> 'pincode',
        p_invoice_prefix := p_payload ->> 'invoice_prefix',
        p_memo_prefix := p_payload ->> 'memo_prefix',
        p_logo_data_url := p_payload ->> 'logo_data_url',
        p_bank_details := p_payload -> 'bank_details',
        p_approval_pin := p_payload ->> 'approval_pin',
        p_track_stock := COALESCE((p_payload ->> 'track_stock')::BOOLEAN, TRUE)
    );
END;
$function$;

GRANT EXECUTE ON FUNCTION public.complete_store_onboarding_atomic(JSONB) TO authenticated;

NOTIFY pgrst, 'reload schema';
