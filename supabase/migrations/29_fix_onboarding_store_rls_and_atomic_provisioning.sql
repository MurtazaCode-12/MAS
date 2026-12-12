-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Migration 29
-- 29_fix_onboarding_store_rls_and_atomic_provisioning.sql
-- Fix: Store & Member RLS on Onboarding + Full Atomic Tenant Provisioning
-- ==============================================================================

-- 1. Grant INSERT on stores for authenticated users so client / direct creation works
DROP POLICY IF EXISTS authenticated_insert_stores ON stores;
CREATE POLICY authenticated_insert_stores ON stores
    FOR INSERT TO authenticated
    WITH CHECK (TRUE);

DROP POLICY IF EXISTS anon_insert_stores ON stores;
CREATE POLICY anon_insert_stores ON stores
    FOR INSERT TO anon
    WITH CHECK (TRUE);

-- 2. Allow authenticated users to manage their user_stores rows
DROP POLICY IF EXISTS authenticated_user_stores_policy ON user_stores;
CREATE POLICY authenticated_user_stores_policy ON user_stores
    FOR ALL TO authenticated
    USING (user_id = auth.uid() OR is_store_accessible(store_id))
    WITH CHECK (user_id = auth.uid() OR is_store_accessible(store_id));

DROP POLICY IF EXISTS anon_user_stores_policy ON user_stores;
CREATE POLICY anon_user_stores_policy ON user_stores
    FOR ALL TO anon
    USING (TRUE)
    WITH CHECK (TRUE);

-- 3. Upgrade onboard_new_tenant_atomic to be the single bulletproof onboarding entrypoint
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
    v_trade_name VARCHAR(255);
    v_gstin VARCHAR(15);
    v_state_code VARCHAR(2);
    v_state VARCHAR(100);
    v_city VARCHAR(100);
    v_full_address TEXT;
    v_pincode VARCHAR(20);
    v_owner_name VARCHAR(150);
    v_owner_email VARCHAR(150);
    v_owner_phone VARCHAR(20);
    v_license_type VARCHAR(30);
    v_license_expires_at TIMESTAMPTZ;
    v_enabled_modules JSONB;
    v_bank_details JSONB;
    v_invoice_prefix VARCHAR(20);
    v_memo_prefix VARCHAR(20);
    v_logo_data_url TEXT;
    v_user_id UUID := NULL;
    v_approval_pin TEXT;
    v_user_email_prefix VARCHAR(100);
BEGIN
    -- Extract payload fields
    v_code := UPPER(TRIM(COALESCE(p_payload->>'code', 'STORE-' || SUBSTRING(v_store_id::text, 1, 6))));
    v_name := TRIM(p_payload->>'name');
    v_legal_name := COALESCE(TRIM(p_payload->>'legal_name'), v_name);
    v_trade_name := COALESCE(TRIM(p_payload->>'trade_name'), v_name);
    v_gstin := UPPER(TRIM(p_payload->>'gstin'));
    v_state_code := COALESCE(TRIM(p_payload->>'state_code'), '27');
    v_state := COALESCE(TRIM(p_payload->>'state'), 'Maharashtra');
    v_city := COALESCE(TRIM(p_payload->>'city'), 'Mumbai');
    v_full_address := TRIM(p_payload->>'full_address');
    v_pincode := COALESCE(TRIM(p_payload->>'pincode'), '400001');
    v_owner_name := TRIM(p_payload->>'owner_name');
    v_owner_email := LOWER(TRIM(p_payload->>'owner_email'));
    v_owner_phone := TRIM(p_payload->>'owner_phone');
    v_license_type := COALESCE(p_payload->>'license_type', 'ACTIVE_PERPETUAL');
    v_invoice_prefix := COALESCE(p_payload->>'invoice_prefix', 'INV');
    v_memo_prefix := COALESCE(p_payload->>'memo_prefix', 'EST');
    v_logo_data_url := p_payload->>'logo_data_url';
    v_approval_pin := TRIM(p_payload->>'approval_pin');

    -- Resolve user_id: from payload or auth.uid()
    IF p_payload->>'user_id' IS NOT NULL AND (p_payload->>'user_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_user_id := (p_payload->>'user_id')::UUID;
    ELSE
        v_user_id := auth.uid();
    END IF;

    IF v_name IS NULL OR length(v_name) = 0 THEN
        RAISE EXCEPTION 'Organization / Business Name is required.';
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

    -- 1. Insert Store Record
    INSERT INTO stores (
        id, code, name, legal_name, trade_name, gstin, state, state_code, city, pincode,
        address_line1, full_address, phone, email, bank_details, license_type, license_expires_at,
        enabled_modules, owner_name, owner_email, owner_phone, invoice_prefix, memo_prefix,
        logo_data_url, created_at, updated_at
    ) VALUES (
        v_store_id, v_code, v_name, v_legal_name, v_trade_name, v_gstin, v_state, v_state_code, v_city, v_pincode,
        COALESCE(v_full_address, v_city), v_full_address, v_owner_phone, v_owner_email, v_bank_details, v_license_type,
        '2099-12-31'::TIMESTAMPTZ, v_enabled_modules, v_owner_name, v_owner_email, v_owner_phone,
        v_invoice_prefix, v_memo_prefix, v_logo_data_url, NOW(), NOW()
    );

    -- 2. Link User in user_stores as OWNER
    IF v_user_id IS NOT NULL THEN
        INSERT INTO user_stores (user_id, store_id, role, is_active, created_at, updated_at)
        VALUES (v_user_id, v_store_id, 'OWNER', TRUE, NOW(), NOW())
        ON CONFLICT (user_id, store_id) DO UPDATE SET role = 'OWNER', is_active = TRUE;
    END IF;

    -- 3. Provision Owner in staff_members
    IF v_owner_email IS NOT NULL AND POSITION('@' IN v_owner_email) > 1 THEN
        v_user_email_prefix := SUBSTRING(v_owner_email FROM 1 FOR POSITION('@' IN v_owner_email) - 1);
    ELSE
        v_user_email_prefix := 'owner';
    END IF;

    INSERT INTO staff_members (
        store_id, name, username, email, phone, role, is_active, created_at, updated_at
    ) VALUES (
        v_store_id,
        COALESCE(v_owner_name, 'Store Owner'),
        v_user_email_prefix,
        v_owner_email,
        v_owner_phone,
        'OWNER',
        TRUE,
        NOW(),
        NOW()
    ) ON CONFLICT (store_id, username) DO UPDATE SET role = 'OWNER', is_active = TRUE;

    -- 4. Seed Standard Chart of Accounts
    PERFORM seed_store_ledger_accounts(v_store_id);

    -- 5. Seed Standard Financial Years
    PERFORM seed_store_financial_years(v_store_id);

    -- 6. Seed Default Warehouse / Godown
    INSERT INTO warehouses (store_id, code, name, is_active, is_default)
    VALUES (v_store_id, 'GODOWN-MAIN', 'Main Central Godown', TRUE, TRUE)
    ON CONFLICT (store_id, code) DO NOTHING;

    -- 7. Seed Default Unit of Measure
    INSERT INTO units_of_measure (store_id, code, name, is_fractional)
    VALUES (v_store_id, 'PCS', 'Pieces', FALSE)
    ON CONFLICT (store_id, code) DO NOTHING;

    -- 8. Configure Approval PIN if provided
    IF v_approval_pin IS NOT NULL AND length(v_approval_pin) >= 4 THEN
        PERFORM set_approval_pin(v_store_id, v_approval_pin);
    END IF;

    -- 9. Record in audit_logs
    INSERT INTO audit_logs (
        store_id, user_id, table_name, record_id, action, after_data, created_at
    ) VALUES (
        v_store_id, v_user_id, 'stores', v_store_id::TEXT, 'INSERT',
        jsonb_build_object('name', v_name, 'code', v_code, 'owner_email', v_owner_email),
        NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'store_id', v_store_id,
        'code', v_code,
        'name', v_name,
        'license_type', v_license_type,
        'message', 'Organization onboarded successfully with default ledger accounts, financial years, and security settings.'
    );
END;
$$;
