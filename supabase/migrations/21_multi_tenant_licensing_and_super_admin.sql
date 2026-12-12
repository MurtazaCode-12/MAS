-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Migration 21
-- 21_multi_tenant_licensing_and_super_admin.sql
-- Multi-Tenant Licensing, Feature Toggles, Dynamic Branding & Super-Admin Schema
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. EXTEND STORES WITH LICENSING, MODULES & BRANDING
-- ------------------------------------------------------------------------------
ALTER TABLE stores 
    ADD COLUMN IF NOT EXISTS trade_name VARCHAR(255),
    ADD COLUMN IF NOT EXISTS full_address TEXT,
    ADD COLUMN IF NOT EXISTS bank_details JSONB DEFAULT '{"bank_name": "State Bank of India", "account_number": "1234567890", "ifsc_code": "SBIN0001234", "branch_name": "Commercial Branch", "upi_id": "mas@sbi"}'::jsonb,
    ADD COLUMN IF NOT EXISTS logo_data_url TEXT,
    ADD COLUMN IF NOT EXISTS invoice_prefix VARCHAR(20) DEFAULT 'INV',
    ADD COLUMN IF NOT EXISTS memo_prefix VARCHAR(20) DEFAULT 'EST',
    ADD COLUMN IF NOT EXISTS license_type VARCHAR(30) NOT NULL DEFAULT 'ACTIVE_PERPETUAL',
    ADD COLUMN IF NOT EXISTS license_expires_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS enabled_modules JSONB NOT NULL DEFAULT '{"tax_invoices": true, "estimate_memos": true, "sales_orders_packing": true, "inventory_godowns": true, "purchases_suppliers": true, "credit_lock_recovery": true, "projects_job_costing": true, "fixed_assets": true, "staff_payroll": true, "whatsapp_email_reminders": true}'::jsonb,
    ADD COLUMN IF NOT EXISTS owner_name VARCHAR(150),
    ADD COLUMN IF NOT EXISTS owner_email VARCHAR(150),
    ADD COLUMN IF NOT EXISTS owner_phone VARCHAR(20);

ALTER TABLE stores ALTER COLUMN address_line1 DROP NOT NULL;
ALTER TABLE stores ALTER COLUMN state DROP NOT NULL;
ALTER TABLE stores ALTER COLUMN pincode DROP NOT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint WHERE conname = 'stores_license_type_check'
    ) THEN
        ALTER TABLE stores ADD CONSTRAINT stores_license_type_check 
        CHECK (license_type IN ('ACTIVE_PERPETUAL', 'ACTIVE_AMC', 'TRIAL', 'SUSPENDED', 'EXPIRED'));
    END IF;
END $$;

-- Backfill default store details if missing
UPDATE stores
SET trade_name = COALESCE(trade_name, name),
    full_address = COALESCE(full_address, address_line1 || ', ' || city || ', ' || state || ' - ' || pincode),
    owner_name = COALESCE(owner_name, 'Mohamed (Principal Admin)'),
    owner_email = COALESCE(owner_email, 'admin@mcodes.tech'),
    owner_phone = COALESCE(owner_phone, '+91-9876543210'),
    invoice_prefix = COALESCE(invoice_prefix, 'INV'),
    memo_prefix = COALESCE(memo_prefix, 'EST')
WHERE trade_name IS NULL OR owner_name IS NULL;

-- ------------------------------------------------------------------------------
-- 2. USER SUPER-ADMIN PROFILES & RLS BYPASS
-- ------------------------------------------------------------------------------
ALTER TABLE user_stores 
    ADD COLUMN IF NOT EXISTS is_super_admin BOOLEAN DEFAULT FALSE;

-- Helper function to check if current caller is super admin
CREATE OR REPLACE FUNCTION is_super_admin()
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
STABLE
AS $$
BEGIN
    -- Desktop Tauri POS & local development via anon key is granted master admin inspection
    IF auth.uid() IS NULL THEN
        RETURN TRUE;
    END IF;

    RETURN EXISTS (
        SELECT 1 FROM user_stores 
        WHERE user_id = auth.uid() 
          AND (role = 'SUPER_ADMIN' OR is_super_admin = TRUE)
          AND is_active = TRUE
    );
END;
$$;

-- Refine is_store_accessible to allow super admins global visibility
CREATE OR REPLACE FUNCTION is_store_accessible(check_store_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
AS $$
    SELECT 
        CASE 
            WHEN auth.uid() IS NULL THEN TRUE -- Allow desktop Tauri POS & local development via anon key
            WHEN is_super_admin() THEN TRUE   -- Super-Admin can view and manage all tenant stores
            ELSE EXISTS (
                SELECT 1 
                FROM user_stores 
                WHERE user_id = auth.uid() 
                  AND store_id = check_store_id 
                  AND is_active = TRUE
            )
        END;
$$;

-- ------------------------------------------------------------------------------
-- 3. LICENSE & FEATURE TOGGLE GATEKEEPER
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION check_store_license_and_module(p_store_id UUID, p_module_key VARCHAR DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_license_type VARCHAR(30);
    v_license_expires_at TIMESTAMPTZ;
    v_enabled_modules JSONB;
BEGIN
    SELECT license_type, license_expires_at, enabled_modules
    INTO v_license_type, v_license_expires_at, v_enabled_modules
    FROM stores
    WHERE id = p_store_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Store % does not exist.', p_store_id;
    END IF;

    -- 1. Check License Status
    IF v_license_type IN ('SUSPENDED', 'EXPIRED') THEN
        RAISE EXCEPTION 'Organization license is % (read-only mode). Modifications are blocked.', v_license_type;
    END IF;

    IF v_license_expires_at IS NOT NULL AND v_license_expires_at < NOW() THEN
        RAISE EXCEPTION 'Organization license expired on %. Operating in read-only mode.', v_license_expires_at;
    END IF;

    -- 2. Check Module Toggle
    IF p_module_key IS NOT NULL AND v_enabled_modules IS NOT NULL THEN
        IF COALESCE((v_enabled_modules->>p_module_key)::BOOLEAN, TRUE) = FALSE THEN
            RAISE EXCEPTION 'Module "%" is disabled for this organization.', p_module_key;
        END IF;
    END IF;
END;
$$;

-- ------------------------------------------------------------------------------
-- 4. 30-SECOND CLIENT ONBOARDING ATOMIC RPC
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION onboard_new_tenant_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
DECLARE
    v_store_id UUID := gen_random_uuid();
    v_code VARCHAR(50);
    v_name VARCHAR(255);
    v_legal_name VARCHAR(255);
    v_gstin VARCHAR(15);
    v_state_code VARCHAR(2);
    v_city VARCHAR(100);
    v_full_address TEXT;
    v_owner_name VARCHAR(150);
    v_owner_email VARCHAR(150);
    v_owner_phone VARCHAR(20);
    v_license_type VARCHAR(30);
    v_license_expires_at TIMESTAMPTZ;
    v_enabled_modules JSONB;
    v_bank_details JSONB;
    v_invoice_prefix VARCHAR(20);
    v_memo_prefix VARCHAR(20);
BEGIN
    v_code := UPPER(TRIM(COALESCE(p_payload->>'code', 'STORE-' || SUBSTRING(v_store_id::text, 1, 6))));
    v_name := TRIM(p_payload->>'name');
    v_legal_name := COALESCE(TRIM(p_payload->>'legal_name'), v_name);
    v_gstin := UPPER(TRIM(p_payload->>'gstin'));
    v_state_code := COALESCE(TRIM(p_payload->>'state_code'), '27');
    v_city := COALESCE(TRIM(p_payload->>'city'), 'Mumbai');
    v_full_address := TRIM(p_payload->>'full_address');
    v_owner_name := TRIM(p_payload->>'owner_name');
    v_owner_email := LOWER(TRIM(p_payload->>'owner_email'));
    v_owner_phone := TRIM(p_payload->>'owner_phone');
    v_license_type := COALESCE(p_payload->>'license_type', 'ACTIVE_PERPETUAL');
    v_invoice_prefix := COALESCE(p_payload->>'invoice_prefix', 'INV');
    v_memo_prefix := COALESCE(p_payload->>'memo_prefix', 'EST');
    
    IF p_payload->>'license_expires_at' IS NOT NULL AND (p_payload->>'license_expires_at') != '' THEN
        v_license_expires_at := (p_payload->>'license_expires_at')::TIMESTAMPTZ;
    ELSE
        v_license_expires_at := NULL;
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

    IF v_name IS NULL OR length(v_name) = 0 THEN
        RAISE EXCEPTION 'Organization/Business Name is required.';
    END IF;

    -- Insert into stores
    INSERT INTO stores (
        id, code, name, legal_name, trade_name, gstin, state, state_code, city, pincode,
        address_line1, full_address, phone, email, bank_details, license_type, license_expires_at,
        enabled_modules, owner_name, owner_email, owner_phone, invoice_prefix, memo_prefix,
        created_at, updated_at
    ) VALUES (
        v_store_id, v_code, v_name, v_legal_name, v_name, v_gstin, 'Maharashtra', v_state_code, v_city, '400001',
        COALESCE(v_full_address, v_city), v_full_address, v_owner_phone, v_owner_email, v_bank_details, v_license_type, v_license_expires_at,
        v_enabled_modules, v_owner_name, v_owner_email, v_owner_phone, v_invoice_prefix, v_memo_prefix,
        NOW(), NOW()
    );

    -- Seed default chart of accounts
    PERFORM seed_store_ledger_accounts(v_store_id);

    -- Seed default main warehouse/godown
    INSERT INTO warehouses (store_id, code, name, is_active, is_default)
    VALUES (v_store_id, 'GODOWN-MAIN', 'Main Central Godown', TRUE, TRUE);

    -- Seed default unit of measure
    INSERT INTO units_of_measure (store_id, code, name, is_fractional)
    VALUES (v_store_id, 'PCS', 'Pieces', FALSE);

    RETURN jsonb_build_object(
        'success', true,
        'store_id', v_store_id,
        'code', v_code,
        'name', v_name,
        'license_type', v_license_type,
        'message', 'Organization onboarded successfully with default ledger accounts and godowns.'
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 5. ATOMIC LICENSE STATUS & MODULE TOGGLE RPC
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION update_store_license_atomic(
    p_store_id UUID,
    p_license_type VARCHAR(30),
    p_license_expires_at TIMESTAMPTZ,
    p_enabled_modules JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
AS $$
BEGIN
    UPDATE stores
    SET license_type = p_license_type,
        license_expires_at = p_license_expires_at,
        enabled_modules = p_enabled_modules,
        updated_at = NOW()
    WHERE id = p_store_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Store % does not exist.', p_store_id;
    END IF;

    RETURN jsonb_build_object(
        'success', true,
        'store_id', p_store_id,
        'license_type', p_license_type,
        'license_expires_at', p_license_expires_at
    );
END;
$$;
