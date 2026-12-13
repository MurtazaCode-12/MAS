-- Migration 1020: Fix Onboarding Store Resolution, Active Provisioning Parity & Role Normalization
-- Safe, idempotent upgrade preserving all prior security guards (1006-1019).

-- 1. Harden complete_onboarding_atomic:
--    * Normalize role check (OWNER / COMPANY_ADMIN / ADMIN) while keeping non-admin staff blocked
--    * Idempotently ensure voucher_sequences & Counter Cash Party exist for self-signup stores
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
    v_fy TEXT;
    v_inv_prefix TEXT;
    v_memo_prefix TEXT;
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
          AND UPPER(BTRIM(COALESCE(us.role, ''))) IN ('OWNER', 'COMPANY_ADMIN', 'ADMIN')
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

    -- E. Ensure baseline voucher sequences & Counter Cash party exist (idempotent for self-signup stores)
    v_fy := COALESCE(NULLIF(BTRIM(COALESCE(v_updated_settings.current_financial_year, '')), ''), public.get_financial_year(CURRENT_DATE));
    v_inv_prefix := COALESCE(NULLIF(UPPER(BTRIM(COALESCE(v_updated_store.invoice_prefix, ''))), ''), 'INV');
    v_memo_prefix := COALESCE(NULLIF(UPPER(BTRIM(COALESCE(v_updated_store.memo_prefix, ''))), ''), 'EST');

    INSERT INTO public.voucher_sequences (store_id, financial_year, voucher_type, prefix, last_seq, next_number, padding)
    VALUES
        (p_store_id, v_fy, 'TAX_INVOICE', v_inv_prefix, 0, 1, 4),
        (p_store_id, v_fy, 'ESTIMATE_MEMO', v_memo_prefix, 0, 1, 4),
        (p_store_id, v_fy, 'PAKKA_GST', v_inv_prefix, 0, 1, 4),
        (p_store_id, v_fy, 'KACCHA_ESTIMATE', v_memo_prefix, 0, 1, 4),
        (p_store_id, v_fy, 'CREDIT_NOTE', 'CN', 0, 1, 4),
        (p_store_id, v_fy, 'PURCHASE', 'PB', 0, 1, 4),
        (p_store_id, v_fy, 'RECEIPT', 'RCPT', 0, 1, 4)
    ON CONFLICT (store_id, financial_year, voucher_type) DO NOTHING;

    INSERT INTO public.parties (
        store_id, code, name, trade_name, party_type,
        city, state, state_code, area_name,
        credit_limit_paise, credit_days, is_cash_counter, is_active
    ) VALUES (
        p_store_id, 'CASH-COUNTER', 'Counter Cash Customer', 'Counter Cash Customer', 'CUSTOMER',
        COALESCE(v_updated_store.city, 'Mumbai'),
        COALESCE(v_updated_store.state, 'Maharashtra'),
        COALESCE(v_updated_store.state_code, '27'),
        'Counter Area',
        0, 0, TRUE, TRUE
    )
    ON CONFLICT (store_id, code) DO NOTHING;

    -- F. Sync staff_members display name/phone if row exists
    UPDATE public.staff_members
    SET name = COALESCE(v_full_name, name),
        phone = COALESCE(v_phone, phone),
        updated_at = NOW()
    WHERE store_id = p_store_id
      AND (user_id = v_uid OR (v_email IS NOT NULL AND LOWER(email) = v_email));

    -- G. Immutable audit log entry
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

-- 2. Keep provision_store_defaults_atomic onboarding flags consistent across stores, store_settings, and profiles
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
    v_is_immediately_active BOOLEAN;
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
    v_is_immediately_active := (v_license_status = 'ACTIVE');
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
        track_stock, track_stock_configured, is_pin_configured, allow_negative_stock,
        onboarding_completed
    ) VALUES (
        v_code, v_company_name, v_legal_name, v_trade_name, v_gstin, v_pan, v_phone, v_email,
        v_address_line1, v_city, v_state, v_state_code, v_pincode,
        v_owner_name, v_owner_email, v_owner_phone,
        v_license_type, v_sub_expires, v_license_status,
        v_one_time_paise, v_one_time_at,
        v_plan_code, v_billing_cycle, v_sub_expires, v_grace_until, v_max_users,
        v_track_stock, v_is_immediately_active, FALSE, TRUE,
        v_is_immediately_active
    ) RETURNING * INTO v_store_rec;

    v_store_id := v_store_rec.id;

    -- 2. Upsert complete store_settings
    INSERT INTO public.store_settings (
        store_id, current_financial_year, track_stock, track_stock_configured,
        is_pin_configured, onboarding_completed, enable_estimate_memo, enable_marathi_transliteration,
        allow_negative_stock, tally_ledger_mappings, updated_at
    ) VALUES (
        v_store_id, v_fy, v_track_stock, v_is_immediately_active,
        FALSE, v_is_immediately_active, TRUE, FALSE,
        TRUE, v_tally_mappings, NOW()
    )
    ON CONFLICT (store_id) DO UPDATE SET
        current_financial_year = EXCLUDED.current_financial_year,
        track_stock = EXCLUDED.track_stock,
        track_stock_configured = EXCLUDED.track_stock_configured,
        is_pin_configured = FALSE,
        onboarding_completed = EXCLUDED.onboarding_completed,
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

    -- Sync profile onboarding_completed when provisioned as ACTIVE directly
    UPDATE public.profiles
    SET onboarding_completed = v_is_immediately_active,
        updated_at = NOW()
    WHERE id = v_owner_user_id;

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

-- 3. Backfill non-admin invited staff profiles belonging exclusively to active onboarded stores
UPDATE public.profiles p
SET onboarding_completed = TRUE,
    updated_at = NOW()
WHERE COALESCE(p.onboarding_completed, FALSE) = FALSE
  AND EXISTS (
      SELECT 1
      FROM public.user_stores us
      JOIN public.stores s ON s.id = us.store_id
      WHERE us.user_id = p.id
        AND COALESCE(us.is_active, FALSE) = TRUE
        AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
        AND COALESCE(s.onboarding_completed, FALSE) = TRUE
        AND COALESCE(s.license_status, 'ACTIVE') <> 'PENDING_ONBOARDING'
        AND UPPER(BTRIM(COALESCE(us.role, ''))) NOT IN ('OWNER', 'COMPANY_ADMIN', 'ADMIN')
  )
  AND NOT EXISTS (
      SELECT 1
      FROM public.user_stores us2
      JOIN public.stores s2 ON s2.id = us2.store_id
      WHERE us2.user_id = p.id
        AND COALESCE(us2.is_active, FALSE) = TRUE
        AND (
            UPPER(BTRIM(COALESCE(us2.role, ''))) IN ('OWNER', 'COMPANY_ADMIN', 'ADMIN')
            OR COALESCE(s2.onboarding_completed, FALSE) = FALSE
            OR COALESCE(s2.license_status, 'ACTIVE') = 'PENDING_ONBOARDING'
        )
  );

-- 4. Restore extensions schema on pgcrypto PIN helpers so Approval PIN hashing & verification succeed
CREATE OR REPLACE FUNCTION public.set_approval_pin(p_store_id uuid, p_pin text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
    v_clean_pin TEXT;
    v_uid UUID := auth.uid();
    v_is_admin BOOLEAN := FALSE;
BEGIN
    IF v_uid IS NULL AND current_user NOT IN ('postgres', 'supabase_admin') THEN
        RAISE EXCEPTION 'AUTH_REQUIRED: Active session required.';
    END IF;

    IF v_uid IS NOT NULL AND NOT public.is_platform_super_admin() THEN
        SELECT EXISTS (
            SELECT 1 FROM public.user_stores us
            WHERE us.store_id = p_store_id
              AND us.user_id = v_uid
              AND COALESCE(us.is_active, FALSE) = TRUE
              AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
              AND UPPER(BTRIM(COALESCE(us.role, ''))) IN ('OWNER', 'COMPANY_ADMIN', 'ADMIN')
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
    SET approval_pin_hash = extensions.crypt(v_clean_pin, extensions.gen_salt('bf', 10)),
        is_pin_configured = TRUE,
        pin_failed_attempts = 0,
        pin_locked_until = NULL,
        updated_at = NOW()
    WHERE id = p_store_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Store % does not exist.', p_store_id;
    END IF;

    INSERT INTO public.store_settings (store_id, approval_pin_hash, is_pin_configured, updated_at)
    SELECT id, approval_pin_hash, TRUE, NOW() FROM public.stores WHERE id = p_store_id
    ON CONFLICT (store_id) DO UPDATE SET
        approval_pin_hash = EXCLUDED.approval_pin_hash,
        is_pin_configured = TRUE,
        updated_at = NOW();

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

ALTER FUNCTION public.verify_approval_pin(uuid, text, character varying, text)
    SET search_path TO 'public', 'extensions', 'pg_temp';

NOTIFY pgrst, 'reload schema';
