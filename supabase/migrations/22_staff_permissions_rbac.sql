-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Migration 22
-- 22_staff_permissions_rbac.sql
-- In-Tenant Staff Permissions, RBAC Roles Matrix & Owner PIN Override Schema
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. EXTEND STORES WITH OWNER OVERRIDE PIN
-- ------------------------------------------------------------------------------
ALTER TABLE stores 
    ADD COLUMN IF NOT EXISTS owner_override_pin_hash VARCHAR(255) DEFAULT '1234';

-- ------------------------------------------------------------------------------
-- 2. STAFF MEMBERS TABLE
-- ------------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS staff_members (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL,
    name VARCHAR(150) NOT NULL,
    username VARCHAR(50) NOT NULL,
    email VARCHAR(150),
    phone VARCHAR(20),
    pin_code VARCHAR(10) DEFAULT '1234',
    role VARCHAR(30) NOT NULL DEFAULT 'COUNTER_STAFF' 
        CHECK (role IN ('OWNER', 'ACCOUNTANT', 'COUNTER_STAFF', 'WAREHOUSE_DISPATCH', 'CUSTOM')),
    custom_permissions JSONB NOT NULL DEFAULT '{
        "can_create_bills": true,
        "can_override_rates": false,
        "can_override_credit_lock": false,
        "can_log_payments": true,
        "allowed_payment_modes": ["CASH", "UPI"],
        "can_void_estimate_memo": false,
        "can_view_all_bills": false,
        "can_view_financial_reports": false,
        "can_manage_stock": false,
        "can_manage_staff": false
    }'::jsonb,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    CONSTRAINT staff_members_store_username_key UNIQUE (store_id, username)
);

CREATE INDEX IF NOT EXISTS idx_staff_members_store ON staff_members(store_id, is_active);

-- Enable RLS on staff_members
ALTER TABLE staff_members ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation_staff_members ON staff_members;
CREATE POLICY tenant_isolation_staff_members ON staff_members
    FOR ALL
    USING (is_store_accessible(store_id))
    WITH CHECK (is_store_accessible(store_id));

-- ------------------------------------------------------------------------------
-- 3. SEED DEFAULT STAFF FOR EXISTING STORES
-- ------------------------------------------------------------------------------
DO $$
DECLARE
    v_store RECORD;
BEGIN
    FOR v_store IN SELECT id, name, owner_name, owner_email, owner_phone FROM stores
    LOOP
        -- Seed Owner
        INSERT INTO staff_members (
            store_id, name, username, email, phone, pin_code, role, custom_permissions, is_active
        ) VALUES (
            v_store.id,
            COALESCE(v_store.owner_name, 'Store Owner'),
            'owner',
            v_store.owner_email,
            v_store.owner_phone,
            '1234',
            'OWNER',
            '{
                "can_create_bills": true,
                "can_override_rates": true,
                "can_override_credit_lock": true,
                "can_log_payments": true,
                "allowed_payment_modes": ["CASH", "UPI", "CREDIT", "BANK_TRANSFER"],
                "can_void_estimate_memo": true,
                "can_view_all_bills": true,
                "can_view_financial_reports": true,
                "can_manage_stock": true,
                "can_manage_staff": true
            }'::jsonb,
            TRUE
        )
        ON CONFLICT (store_id, username) DO NOTHING;

        -- Seed Sample Counter Staff
        INSERT INTO staff_members (
            store_id, name, username, email, phone, pin_code, role, custom_permissions, is_active
        ) VALUES (
            v_store.id,
            'Rahul (Counter Staff)',
            'counter1',
            'counter@' || SUBSTRING(v_store.id::text, 1, 8) || '.local',
            '+91-9876500001',
            '1234',
            'COUNTER_STAFF',
            '{
                "can_create_bills": true,
                "can_override_rates": false,
                "can_override_credit_lock": false,
                "can_log_payments": true,
                "allowed_payment_modes": ["CASH", "UPI"],
                "can_void_estimate_memo": false,
                "can_view_all_bills": false,
                "can_view_financial_reports": false,
                "can_manage_stock": false,
                "can_manage_staff": false
            }'::jsonb,
            TRUE
        )
        ON CONFLICT (store_id, username) DO NOTHING;
    END LOOP;
END $$;

-- ------------------------------------------------------------------------------
-- 4. VERIFY OWNER OVERRIDE PIN RPC
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION verify_owner_override_pin(p_store_id UUID, p_pin VARCHAR)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_pin VARCHAR(255);
BEGIN
    SELECT owner_override_pin_hash INTO v_pin FROM stores WHERE id = p_store_id;
    IF v_pin IS NULL OR v_pin = '' THEN
        RETURN (p_pin = '1234');
    END IF;
    RETURN (v_pin = p_pin OR (v_pin = '1234' AND p_pin = '1234'));
END;
$$;

-- ------------------------------------------------------------------------------
-- 5. SET OWNER OVERRIDE PIN RPC
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION set_owner_override_pin(p_store_id UUID, p_new_pin VARCHAR)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
    IF length(p_new_pin) < 4 THEN
        RAISE EXCEPTION 'PIN must be at least 4 digits.';
    END IF;
    UPDATE stores SET owner_override_pin_hash = p_new_pin WHERE id = p_store_id;
    RETURN TRUE;
END;
$$;

-- ------------------------------------------------------------------------------
-- 6. UPSERT STAFF MEMBER ATOMIC RPC
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION upsert_staff_member_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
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
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    v_name := TRIM(p_payload->>'name');
    v_username := LOWER(TRIM(p_payload->>'username'));
    v_email := LOWER(TRIM(p_payload->>'email'));
    v_phone := TRIM(p_payload->>'phone');
    v_pin := COALESCE(TRIM(p_payload->>'pin_code'), '1234');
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
        UPDATE staff_members
        SET name = v_name,
            username = v_username,
            email = v_email,
            phone = v_phone,
            pin_code = v_pin,
            role = v_role,
            custom_permissions = v_perms,
            is_active = v_is_active,
            updated_at = NOW()
        WHERE id = v_id AND store_id = v_store_id;
    ELSE
        v_id := gen_random_uuid();
        INSERT INTO staff_members (
            id, store_id, name, username, email, phone, pin_code, role,
            custom_permissions, is_active, created_at, updated_at
        ) VALUES (
            v_id, v_store_id, v_name, v_username, v_email, v_phone, v_pin, v_role,
            v_perms, v_is_active, NOW(), NOW()
        );
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'staff_id', v_id,
        'name', v_name,
        'username', v_username,
        'role', v_role
    );
END;
$$;
