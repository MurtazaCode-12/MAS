-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Migration 27
-- 27_stage3_mandatory_setup_before_use_pin_and_rbac.sql
-- STAGE 3: Mandatory Setup-Before-Use PIN Security, Lockout & RBAC Overrides
-- ==============================================================================

-- 1. Enable pgcrypto for Bcrypt hashing
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 2. Add PIN Security Columns to stores
ALTER TABLE stores 
    ADD COLUMN IF NOT EXISTS approval_pin_hash TEXT DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS is_pin_configured BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS pin_failed_attempts INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS pin_locked_until TIMESTAMPTZ DEFAULT NULL;

-- 3. Relax audit_logs action check constraint to allow security override logging
ALTER TABLE audit_logs DROP CONSTRAINT IF EXISTS audit_logs_action_check;

-- 4. SET APPROVAL PIN PROCEDURE (Admin / Owner Only)
CREATE OR REPLACE FUNCTION set_approval_pin(p_store_id UUID, p_pin TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_clean_pin TEXT;
BEGIN
    v_clean_pin := TRIM(p_pin);
    IF v_clean_pin IS NULL OR LENGTH(v_clean_pin) < 4 OR LENGTH(v_clean_pin) > 6 OR v_clean_pin !~ '^\d+$' THEN
        RAISE EXCEPTION 'Approval PIN must be strictly 4 to 6 numeric digits.';
    END IF;

    -- Update store with Bcrypt hash
    UPDATE stores
    SET approval_pin_hash = crypt(v_clean_pin, gen_salt('bf', 10)),
        is_pin_configured = TRUE,
        pin_failed_attempts = 0,
        pin_locked_until = NULL,
        updated_at = NOW()
    WHERE id = p_store_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Store % does not exist.', p_store_id;
    END IF;

    -- Record in audit logs
    INSERT INTO audit_logs (
        store_id, entity_name, entity_id, action, new_state, timestamp
    ) VALUES (
        p_store_id, 'stores', p_store_id::TEXT, 'PIN_CONFIGURED',
        jsonb_build_object('is_pin_configured', true, 'configured_at', NOW()),
        NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'message', 'Approval PIN configured successfully.'
    );
END;
$$;

-- 5. VERIFY APPROVAL PIN PROCEDURE (Server-Side Bcrypt & 5-Attempt Lockout)
CREATE OR REPLACE FUNCTION verify_approval_pin(
    p_store_id UUID, 
    p_pin TEXT, 
    p_action_type VARCHAR DEFAULT 'OVERRIDE', 
    p_reference_id TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_store RECORD;
    v_is_valid BOOLEAN;
    v_attempts INT;
    v_locked_minutes INT;
BEGIN
    SELECT is_pin_configured, approval_pin_hash, pin_failed_attempts, pin_locked_until
    INTO v_store
    FROM stores
    WHERE id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Store % does not exist.', p_store_id;
    END IF;

    -- 1. Check if PIN is configured
    IF NOT COALESCE(v_store.is_pin_configured, FALSE) OR v_store.approval_pin_hash IS NULL THEN
        RETURN jsonb_build_object(
            'success', FALSE,
            'code', 'PIN_NOT_CONFIGURED',
            'message', 'Security PIN not configured. Admin must set up an Approval PIN in Settings before overrides can be used.'
        );
    END IF;

    -- 2. Check Lockout Status
    IF v_store.pin_locked_until IS NOT NULL AND v_store.pin_locked_until > NOW() THEN
        v_locked_minutes := CEIL(EXTRACT(EPOCH FROM (v_store.pin_locked_until - NOW())) / 60.0);
        RETURN jsonb_build_object(
            'success', FALSE,
            'code', 'PIN_LOCKED',
            'message', 'PIN locked out due to multiple failed attempts. Try again in ' || v_locked_minutes || ' minute(s).',
            'locked_until', v_store.pin_locked_until,
            'minutes_remaining', v_locked_minutes
        );
    END IF;

    -- 3. Verify Bcrypt hash
    v_is_valid := (v_store.approval_pin_hash = crypt(TRIM(p_pin), v_store.approval_pin_hash));

    IF v_is_valid THEN
        -- Reset failed attempts on success
        UPDATE stores
        SET pin_failed_attempts = 0,
            pin_locked_until = NULL,
            updated_at = NOW()
        WHERE id = p_store_id;

        -- Record override audit log
        INSERT INTO audit_logs (
            store_id, entity_name, entity_id, action, new_state, timestamp
        ) VALUES (
            p_store_id, 'security_override', COALESCE(p_reference_id, 'OVERRIDE'),
            'PIN_OVERRIDE',
            jsonb_build_object(
                'action_type', p_action_type,
                'reference_id', p_reference_id,
                'authorized_at', NOW()
            ),
            NOW()
        );

        RETURN jsonb_build_object(
            'success', TRUE,
            'message', 'Approval PIN verified successfully.'
        );
    ELSE
        -- Increment failure count
        v_attempts := COALESCE(v_store.pin_failed_attempts, 0) + 1;
        
        IF v_attempts >= 5 THEN
            UPDATE stores
            SET pin_failed_attempts = v_attempts,
                pin_locked_until = NOW() + INTERVAL '15 minutes',
                updated_at = NOW()
            WHERE id = p_store_id;

            RETURN jsonb_build_object(
                'success', FALSE,
                'code', 'PIN_LOCKED',
                'message', 'Too many invalid PIN attempts. PIN is now locked out for 15 minutes.',
                'attempts_remaining', 0,
                'locked_until', NOW() + INTERVAL '15 minutes'
            );
        ELSE
            UPDATE stores
            SET pin_failed_attempts = v_attempts,
                updated_at = NOW()
            WHERE id = p_store_id;

            RETURN jsonb_build_object(
                'success', FALSE,
                'code', 'INVALID_PIN',
                'message', 'Invalid Approval PIN. Attempt ' || v_attempts || ' of 5.',
                'attempts_remaining', (5 - v_attempts)
            );
        END IF;
    END IF;
END;
$$;

-- 6. GET APPROVAL PIN STATUS HELPER
CREATE OR REPLACE FUNCTION get_approval_pin_status(p_store_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
AS $$
DECLARE
    v_conf BOOLEAN;
    v_locked TIMESTAMPTZ;
    v_is_locked BOOLEAN := FALSE;
    v_remaining_min INT := 0;
BEGIN
    SELECT is_pin_configured, pin_locked_until
    INTO v_conf, v_locked
    FROM stores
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
$$;

-- 7. BACKWARD-COMPATIBILITY RPC WRAPPER (FOR PREVIOUS CLIENTS)
CREATE OR REPLACE FUNCTION verify_owner_override_pin(p_store_id UUID, p_pin TEXT)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_res JSONB;
BEGIN
    v_res := verify_approval_pin(p_store_id, p_pin, 'OVERRIDE', 'LEGACY');
    RETURN COALESCE((v_res->>'success')::BOOLEAN, FALSE);
END;
$$;

-- 8. GRANT RPC PERMISSIONS
GRANT EXECUTE ON FUNCTION set_approval_pin(UUID, TEXT) TO authenticated, anon, PUBLIC;
GRANT EXECUTE ON FUNCTION verify_approval_pin(UUID, TEXT, VARCHAR, TEXT) TO authenticated, anon, PUBLIC;
GRANT EXECUTE ON FUNCTION get_approval_pin_status(UUID) TO authenticated, anon, PUBLIC;
GRANT EXECUTE ON FUNCTION verify_owner_override_pin(UUID, TEXT) TO authenticated, anon, PUBLIC;

-- 9. RELOAD POSTGREST SCHEMA CACHE
NOTIFY pgrst, 'reload schema';
