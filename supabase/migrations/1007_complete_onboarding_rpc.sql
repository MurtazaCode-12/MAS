-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Migration 1007
-- 1007_complete_onboarding_rpc.sql
-- Purpose: Allow Company Owner / Admin to finalize PENDING_ONBOARDING setup
-- (company metadata, track_stock lock-in, Approval PIN, and transition
-- PENDING_ONBOARDING -> ACTIVE) via SECURITY DEFINER RPC without opening
-- direct stores.license_status mutations to non-super-admins.
-- ==============================================================================

CREATE OR REPLACE FUNCTION public.complete_store_onboarding_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_store_id UUID;
    v_is_super BOOLEAN := FALSE;
    v_is_admin BOOLEAN := FALSE;
    v_store RECORD;
    v_pin TEXT;
    v_track_stock BOOLEAN;
BEGIN
    IF v_uid IS NULL THEN
        RAISE EXCEPTION 'AUTH_REQUIRED: Active session required to complete onboarding.';
    END IF;

    v_store_id := NULLIF(BTRIM(p_payload ->> 'store_id'), '')::UUID;
    IF v_store_id IS NULL THEN
        RAISE EXCEPTION 'Missing store_id.';
    END IF;

    v_is_super := public.is_super_admin();
    SELECT EXISTS (
        SELECT 1
        FROM public.user_stores us
        WHERE us.store_id = v_store_id
          AND us.user_id = v_uid
          AND us.is_active = TRUE
          AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
          AND us.role IN ('OWNER', 'COMPANY_ADMIN')
    ) INTO v_is_admin;

    IF NOT v_is_super AND NOT v_is_admin THEN
        RAISE EXCEPTION 'FORBIDDEN: Only Store Owner or Company Admin may complete onboarding.';
    END IF;

    SELECT id, license_status, track_stock_configured
    INTO v_store
    FROM public.stores
    WHERE id = v_store_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Store % not found.', v_store_id;
    END IF;

    v_track_stock := COALESCE((p_payload ->> 'track_stock')::BOOLEAN, TRUE);

    UPDATE public.stores
    SET name = COALESCE(NULLIF(BTRIM(p_payload ->> 'name'), ''), name),
        legal_name = COALESCE(NULLIF(BTRIM(p_payload ->> 'legal_name'), ''), legal_name),
        trade_name = COALESCE(NULLIF(BTRIM(p_payload ->> 'trade_name'), ''), trade_name),
        gstin = COALESCE(NULLIF(BTRIM(p_payload ->> 'gstin'), ''), gstin),
        state_code = COALESCE(NULLIF(BTRIM(p_payload ->> 'state_code'), ''), state_code),
        state = COALESCE(NULLIF(BTRIM(p_payload ->> 'state'), ''), state),
        city = COALESCE(NULLIF(BTRIM(p_payload ->> 'city'), ''), city),
        full_address = COALESCE(NULLIF(BTRIM(p_payload ->> 'full_address'), ''), full_address),
        pincode = COALESCE(NULLIF(BTRIM(p_payload ->> 'pincode'), ''), pincode),
        owner_name = COALESCE(NULLIF(BTRIM(p_payload ->> 'owner_name'), ''), owner_name),
        owner_phone = COALESCE(NULLIF(BTRIM(p_payload ->> 'owner_phone'), ''), owner_phone),
        invoice_prefix = COALESCE(NULLIF(BTRIM(p_payload ->> 'invoice_prefix'), ''), invoice_prefix),
        memo_prefix = COALESCE(NULLIF(BTRIM(p_payload ->> 'memo_prefix'), ''), memo_prefix),
        logo_data_url = CASE
            WHEN p_payload ? 'logo_data_url' THEN NULLIF(BTRIM(p_payload ->> 'logo_data_url'), '')
            ELSE logo_data_url
        END,
        bank_details = CASE
            WHEN jsonb_typeof(p_payload -> 'bank_details') = 'object' THEN p_payload -> 'bank_details'
            ELSE bank_details
        END,
        license_status = CASE
            WHEN license_status = 'PENDING_ONBOARDING' THEN 'ACTIVE'
            ELSE license_status
        END,
        track_stock = v_track_stock,
        track_stock_configured = TRUE,
        updated_at = NOW()
    WHERE id = v_store_id;

    INSERT INTO public.store_settings (
        store_id, track_stock, track_stock_configured, updated_at
    ) VALUES (
        v_store_id, v_track_stock, TRUE, NOW()
    )
    ON CONFLICT (store_id) DO UPDATE
    SET track_stock = EXCLUDED.track_stock,
        track_stock_configured = TRUE,
        updated_at = NOW();

    v_pin := NULLIF(BTRIM(p_payload ->> 'approval_pin'), '');
    IF v_pin IS NOT NULL THEN
        PERFORM public.set_approval_pin(v_store_id, v_pin);
    END IF;

    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, action, new_state, timestamp
    ) VALUES (
        v_store_id,
        v_uid,
        'stores',
        v_store_id::TEXT,
        'ONBOARDING_COMPLETED',
        jsonb_build_object(
            'track_stock', v_track_stock,
            'previous_license_status', v_store.license_status,
            'new_license_status', CASE WHEN v_store.license_status = 'PENDING_ONBOARDING' THEN 'ACTIVE' ELSE v_store.license_status END,
            'pin_configured', (v_pin IS NOT NULL)
        ),
        NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'store_id', v_store_id,
        'license_status', CASE WHEN v_store.license_status = 'PENDING_ONBOARDING' THEN 'ACTIVE' ELSE v_store.license_status END
    );
END;
$function$;

GRANT EXECUTE ON FUNCTION public.complete_store_onboarding_atomic(JSONB) TO authenticated;
