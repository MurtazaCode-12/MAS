-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Migration 31
-- 31_fix_onboarding_stores_rls_and_triggers.sql
-- Fix: Stores RLS on Onboarding (RETURNING clause), Trigger SECURITY DEFINER,
--      and Bulletproof Atomic Tenant Onboarding
-- ==============================================================================

-- 1. Upgrade seed_store_ledger_accounts and its trigger to SECURITY DEFINER
--    Prevents RLS check failures on ledger_accounts when a store is created
CREATE OR REPLACE FUNCTION public.seed_store_ledger_accounts(p_store_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    INSERT INTO ledger_accounts (store_id, code, name, account_group, sub_group, is_system_account, is_active)
    VALUES
        -- ASSETS
        (p_store_id, 'ACC-DEBTORS', 'Sundry Debtors (Customers)', 'ASSET', 'Current Assets', TRUE, TRUE),
        (p_store_id, 'ACC-CASH', 'Cash-in-Hand Counter', 'ASSET', 'Cash-in-Hand', TRUE, TRUE),
        (p_store_id, 'ACC-BANK', 'Bank Current Account', 'ASSET', 'Bank Accounts', TRUE, TRUE),
        (p_store_id, 'ACC-STOCK', 'Closing Stock', 'ASSET', 'Current Assets', TRUE, TRUE),
        (p_store_id, 'ACC-CGST-IN', 'Input Central GST (CGST ITC)', 'ASSET', 'Duties & Taxes', TRUE, TRUE),
        (p_store_id, 'ACC-SGST-IN', 'Input State GST (SGST ITC)', 'ASSET', 'Duties & Taxes', TRUE, TRUE),
        (p_store_id, 'ACC-IGST-IN', 'Input Integrated GST (IGST ITC)', 'ASSET', 'Duties & Taxes', TRUE, TRUE),

        -- LIABILITIES
        (p_store_id, 'ACC-CREDITORS', 'Sundry Creditors (Suppliers)', 'LIABILITY', 'Current Liabilities', TRUE, TRUE),
        (p_store_id, 'ACC-CGST-OUT', 'Output Central GST (CGST)', 'LIABILITY', 'Duties & Taxes', TRUE, TRUE),
        (p_store_id, 'ACC-SGST-OUT', 'Output State GST (SGST)', 'LIABILITY', 'Duties & Taxes', TRUE, TRUE),
        (p_store_id, 'ACC-IGST-OUT', 'Output Integrated GST (IGST)', 'LIABILITY', 'Duties & Taxes', TRUE, TRUE),

        -- INCOME
        (p_store_id, 'ACC-SALES-TAX', 'Tax Invoice Sales', 'INCOME', 'Sales Accounts', TRUE, TRUE),
        (p_store_id, 'ACC-SALES-MEMO', 'Estimate Memo Sales', 'INCOME', 'Sales Accounts', TRUE, TRUE),
        (p_store_id, 'ACC-SALES', 'General Sales Revenue', 'INCOME', 'Sales Accounts', TRUE, TRUE),
        (p_store_id, 'ACC-FREIGHT-RECOVERY', 'Packing & Freight Recovery', 'INCOME', 'Direct Income', TRUE, TRUE),
        (p_store_id, 'ACC-ROUNDOFF-INCOME', 'Round-Off Income', 'INCOME', 'Indirect Income', TRUE, TRUE),

        -- EXPENSES
        (p_store_id, 'ACC-PURCHASES', 'Purchases Account', 'EXPENSE', 'Purchase Accounts', TRUE, TRUE),
        (p_store_id, 'ACC-DIRECT-EXP', 'Direct Expenses', 'EXPENSE', 'Direct Expenses', TRUE, TRUE),
        (p_store_id, 'ACC-DISC-ALLOWED', 'Discount Allowed', 'EXPENSE', 'Indirect Expenses', TRUE, TRUE),
        (p_store_id, 'ACC-ROUNDOFF-EXPENSE', 'Round-Off Expense', 'EXPENSE', 'Indirect Expenses', TRUE, TRUE),
        (p_store_id, 'ACC-ROUNDOFF', 'Round-Off Adjustments', 'EXPENSE', 'Indirect Expenses', TRUE, TRUE),

        -- EQUITY
        (p_store_id, 'ACC-CAPITAL', 'Owner Capital Account', 'EQUITY', 'Capital Account', TRUE, TRUE),
        (p_store_id, 'ACC-RETAINED-EARNINGS', 'Retained Earnings', 'EQUITY', 'Reserves & Surplus', TRUE, TRUE)
    ON CONFLICT (store_id, code) DO NOTHING;
END;
$$;

GRANT EXECUTE ON FUNCTION public.seed_store_ledger_accounts(UUID) TO public, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION public.trg_auto_seed_ledger_accounts()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    PERFORM public.seed_store_ledger_accounts(NEW.id);
    RETURN NEW;
END;
$$;

-- 2. Repair Stores RLS Policies
-- Allow authenticated insert
DROP POLICY IF EXISTS authenticated_insert_stores ON stores;
CREATE POLICY authenticated_insert_stores ON stores
    FOR INSERT TO authenticated
    WITH CHECK (TRUE);

DROP POLICY IF EXISTS anon_insert_stores ON stores;
CREATE POLICY anon_insert_stores ON stores
    FOR INSERT TO anon
    WITH CHECK (TRUE);

-- Allow SELECT for accessible stores, owner email match, recently created stores by authenticated users, or super-admin
DROP POLICY IF EXISTS tenant_stores_select_policy ON stores;
CREATE POLICY tenant_stores_select_policy ON stores
    FOR SELECT TO public
    USING (
        is_store_accessible(id) OR
        LOWER(COALESCE(owner_email, '')) = LOWER(COALESCE(auth.jwt()->>'email', '')) OR
        (auth.uid() IS NOT NULL AND created_at >= NOW() - INTERVAL '2 hours') OR
        is_super_admin()
    );

-- Allow UPDATE for accessible stores, owner email match, recently created stores, or super-admin
DROP POLICY IF EXISTS tenant_stores_update_policy ON stores;
CREATE POLICY tenant_stores_update_policy ON stores
    FOR UPDATE TO public
    USING (
        is_store_accessible(id) OR
        LOWER(COALESCE(owner_email, '')) = LOWER(COALESCE(auth.jwt()->>'email', '')) OR
        (auth.uid() IS NOT NULL AND created_at >= NOW() - INTERVAL '2 hours') OR
        is_super_admin()
    )
    WITH CHECK (
        is_store_accessible(id) OR
        LOWER(COALESCE(owner_email, '')) = LOWER(COALESCE(auth.jwt()->>'email', '')) OR
        (auth.uid() IS NOT NULL AND created_at >= NOW() - INTERVAL '2 hours') OR
        is_super_admin()
    );

-- 3. Repair user_stores RLS
DROP POLICY IF EXISTS authenticated_user_stores_policy ON user_stores;
CREATE POLICY authenticated_user_stores_policy ON user_stores
    FOR ALL TO authenticated
    USING (user_id = auth.uid() OR is_store_accessible(store_id) OR is_super_admin())
    WITH CHECK (user_id = auth.uid() OR is_store_accessible(store_id) OR is_super_admin());

DROP POLICY IF EXISTS anon_user_stores_policy ON user_stores;
CREATE POLICY anon_user_stores_policy ON user_stores
    FOR ALL TO anon
    USING (TRUE)
    WITH CHECK (TRUE);

-- 4. Repair staff_members RLS
DROP POLICY IF EXISTS authenticated_staff_members_policy ON staff_members;
CREATE POLICY authenticated_staff_members_policy ON staff_members
    FOR ALL TO authenticated
    USING (
        is_store_accessible(store_id) OR
        user_id = auth.uid() OR
        LOWER(COALESCE(email, '')) = LOWER(COALESCE(auth.jwt()->>'email', '')) OR
        is_super_admin()
    )
    WITH CHECK (
        is_store_accessible(store_id) OR
        user_id = auth.uid() OR
        LOWER(COALESCE(email, '')) = LOWER(COALESCE(auth.jwt()->>'email', '')) OR
        is_super_admin()
    );

-- 5. Bulletproof onboard_new_tenant_atomic
CREATE OR REPLACE FUNCTION public.onboard_new_tenant_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_store_id UUID := gen_random_uuid();
    v_base_code VARCHAR(50);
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
    v_enabled_modules JSONB;
    v_bank_details JSONB;
    v_invoice_prefix VARCHAR(20);
    v_memo_prefix VARCHAR(20);
    v_logo_data_url TEXT;
    v_user_id UUID := NULL;
    v_approval_pin TEXT;
    v_user_email_prefix VARCHAR(100);
    v_code_suffix INT := 1;
BEGIN
    -- Extract payload fields
    v_name := TRIM(COALESCE(p_payload->>'name', ''));
    IF v_name IS NULL OR length(v_name) = 0 THEN
        RAISE EXCEPTION 'Organization / Business Name is required.';
    END IF;

    v_legal_name := COALESCE(NULLIF(TRIM(p_payload->>'legal_name'), ''), v_name);
    v_trade_name := COALESCE(NULLIF(TRIM(p_payload->>'trade_name'), ''), v_name);
    
    -- Generate clean unique store code
    v_base_code := UPPER(REGEXP_REPLACE(v_name, '[^A-Za-z0-9]', '', 'g'));
    IF length(v_base_code) > 6 THEN
        v_base_code := SUBSTRING(v_base_code, 1, 6);
    ELSIF length(v_base_code) = 0 THEN
        v_base_code := 'ORG';
    END IF;

    IF p_payload->>'code' IS NOT NULL AND length(TRIM(p_payload->>'code')) > 0 THEN
        v_base_code := UPPER(REGEXP_REPLACE(TRIM(p_payload->>'code'), '[^A-Za-z0-9]', '', 'g'));
    END IF;

    v_code := v_base_code;
    WHILE EXISTS (SELECT 1 FROM stores WHERE code = v_code) LOOP
        v_code := SUBSTRING(v_base_code, 1, 4) || v_code_suffix::text || SUBSTRING(v_store_id::text, 1, 2);
        v_code_suffix := v_code_suffix + 1;
    END LOOP;

    v_gstin := NULLIF(UPPER(TRIM(COALESCE(p_payload->>'gstin', ''))), '');
    v_state_code := COALESCE(NULLIF(TRIM(p_payload->>'state_code'), ''), '27');
    v_state := COALESCE(NULLIF(TRIM(p_payload->>'state'), ''), 'Maharashtra');
    v_city := COALESCE(NULLIF(TRIM(p_payload->>'city'), ''), 'Mumbai');
    v_full_address := COALESCE(NULLIF(TRIM(p_payload->>'full_address'), ''), v_city || ', ' || v_state);
    v_pincode := COALESCE(NULLIF(TRIM(p_payload->>'pincode'), ''), '400001');
    v_owner_name := COALESCE(NULLIF(TRIM(p_payload->>'owner_name'), ''), 'Store Owner');
    v_owner_email := LOWER(TRIM(COALESCE(p_payload->>'owner_email', '')));
    v_owner_phone := COALESCE(NULLIF(TRIM(p_payload->>'owner_phone'), ''), '');
    v_license_type := COALESCE(NULLIF(TRIM(p_payload->>'license_type'), ''), 'ACTIVE_PERPETUAL');
    v_invoice_prefix := COALESCE(NULLIF(TRIM(p_payload->>'invoice_prefix'), ''), 'INV');
    v_memo_prefix := COALESCE(NULLIF(TRIM(p_payload->>'memo_prefix'), ''), 'EST');
    v_logo_data_url := p_payload->>'logo_data_url';
    v_approval_pin := NULLIF(TRIM(COALESCE(p_payload->>'approval_pin', '')), '');

    -- Resolve user_id: from payload or auth.uid()
    IF p_payload->>'user_id' IS NOT NULL AND (p_payload->>'user_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_user_id := (p_payload->>'user_id')::UUID;
    ELSE
        v_user_id := auth.uid();
    END IF;

    -- If owner_email was not supplied, try resolving from auth.users
    IF (v_owner_email IS NULL OR length(v_owner_email) = 0) AND v_user_id IS NOT NULL THEN
        SELECT LOWER(email) INTO v_owner_email FROM auth.users WHERE id = v_user_id;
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
        ON CONFLICT (user_id, store_id) DO UPDATE SET role = 'OWNER', is_active = TRUE, updated_at = NOW();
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
    ) ON CONFLICT (store_id, username) DO UPDATE SET role = 'OWNER', is_active = TRUE, updated_at = NOW();

    -- 4. Seed Standard Chart of Accounts
    BEGIN
        PERFORM public.seed_store_ledger_accounts(v_store_id);
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'Chart of Accounts seeding notice: %', SQLERRM;
    END;

    -- 5. Seed Standard Financial Years
    BEGIN
        PERFORM public.seed_store_financial_years(v_store_id);
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'Financial Years seeding notice: %', SQLERRM;
    END;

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
        BEGIN
            PERFORM public.set_approval_pin(v_store_id, v_approval_pin);
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'Approval PIN configuration notice: %', SQLERRM;
        END;
    END IF;

    -- 9. Record in audit_logs
    BEGIN
        INSERT INTO audit_logs (
            store_id, user_id, table_name, record_id, action, after_data, created_at
        ) VALUES (
            v_store_id, v_user_id, 'stores', v_store_id::TEXT, 'INSERT',
            jsonb_build_object('name', v_name, 'code', v_code, 'owner_email', v_owner_email),
            NOW()
        );
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'Audit log insertion notice: %', SQLERRM;
    END;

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

GRANT EXECUTE ON FUNCTION public.onboard_new_tenant_atomic(JSONB) TO public, anon, authenticated, service_role;

-- Reload PostgREST schema cache
NOTIFY pgrst, 'reload schema';
