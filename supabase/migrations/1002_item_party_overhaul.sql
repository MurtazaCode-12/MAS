-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Migration 1002
-- 1002_item_party_overhaul.sql
--
-- Covers:
--   1. Global Stock Toggle (stores.track_stock, stores.track_stock_configured)
--   2. Auto-Generated Sequential Item & Variant Codes (ITM-0001, ITM-0001-01)
--   3. Variant-Level UOM, HSN, GST %, Purchase Rate on product_variants & product_sizes
--   4. Extended Parties Schema & party_opening_bills (Bill-Wise Opening Breakup)
--   5. Atomic RPC Upgrades: create_invoice_atomic, void_estimate_memo_atomic,
--      create_credit_note_atomic, log_bill_payment_atomic, onboard_new_tenant_atomic
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. GLOBAL STOCK TRACKING TOGGLE ON STORES
-- ------------------------------------------------------------------------------
ALTER TABLE stores
    ADD COLUMN IF NOT EXISTS track_stock BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS track_stock_configured BOOLEAN NOT NULL DEFAULT FALSE;

-- ------------------------------------------------------------------------------
-- 2. AUTO-GENERATED ITEM CODES & VARIANT-LEVEL UOM / HSN / GST / PURCHASE RATE
-- ------------------------------------------------------------------------------
ALTER TABLE products
    ADD COLUMN IF NOT EXISTS item_code TEXT;

ALTER TABLE products ALTER COLUMN hsn_code DROP NOT NULL;
ALTER TABLE products ALTER COLUMN sku DROP NOT NULL;

ALTER TABLE product_variants
    ADD COLUMN IF NOT EXISTS variant_code TEXT,
    ADD COLUMN IF NOT EXISTS uom TEXT DEFAULT 'PCS',
    ADD COLUMN IF NOT EXISTS hsn_code TEXT,
    ADD COLUMN IF NOT EXISTS gst_rate NUMERIC(5,2) DEFAULT 0,
    ADD COLUMN IF NOT EXISTS purchase_rate_paise BIGINT DEFAULT 0;

ALTER TABLE product_sizes
    ADD COLUMN IF NOT EXISTS variant_code TEXT,
    ADD COLUMN IF NOT EXISTS uom TEXT DEFAULT 'PCS',
    ADD COLUMN IF NOT EXISTS purchase_rate_paise BIGINT DEFAULT 0;

ALTER TABLE product_sizes ALTER COLUMN hsn_code DROP NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_products_store_item_code
    ON products(store_id, item_code)
    WHERE item_code IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_product_variants_variant_code
    ON product_variants(store_id, variant_code);

CREATE INDEX IF NOT EXISTS idx_product_sizes_variant_code
    ON product_sizes(store_id, variant_code);

-- Atomic counter table for concurrency-safe & batch-safe item_code / variant_code / ac_code generation
CREATE TABLE IF NOT EXISTS entity_code_sequences (
    scope_id UUID NOT NULL,
    entity_type TEXT NOT NULL,
    last_seq INT NOT NULL DEFAULT 0,
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (scope_id, entity_type)
);

-- Sequential ITM-0001 generator per store (atomic & batch-safe)
CREATE OR REPLACE FUNCTION public.get_next_item_code(p_store_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_max_num INT := 0;
    v_next_seq INT;
BEGIN
    SELECT COALESCE(MAX(
        CASE
            WHEN item_code ~ '^ITM-[0-9]+$' THEN SUBSTRING(item_code FROM '([0-9]+)$')::INT
            ELSE 0
        END
    ), 0)
    INTO v_max_num
    FROM products
    WHERE store_id = p_store_id;

    INSERT INTO entity_code_sequences (scope_id, entity_type, last_seq, updated_at)
    VALUES (p_store_id, 'ITEM', v_max_num + 1, NOW())
    ON CONFLICT (scope_id, entity_type) DO UPDATE
    SET last_seq = GREATEST(entity_code_sequences.last_seq, v_max_num) + 1,
        updated_at = NOW()
    RETURNING last_seq INTO v_next_seq;

    RETURN 'ITM-' || LPAD(v_next_seq::TEXT, 4, '0');
END;
$$;

-- Trigger to auto-populate products.item_code and backfill products.sku if blank
CREATE OR REPLACE FUNCTION public.trg_products_auto_item_code()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.item_code IS NULL OR TRIM(NEW.item_code) = '' THEN
        IF NEW.sku IS NOT NULL AND NEW.sku ~ '^ITM-[0-9]+$' THEN
            NEW.item_code := UPPER(TRIM(NEW.sku));
        ELSE
            NEW.item_code := public.get_next_item_code(NEW.store_id);
        END IF;
    ELSE
        NEW.item_code := UPPER(TRIM(NEW.item_code));
    END IF;

    IF NEW.sku IS NULL OR TRIM(NEW.sku) = '' THEN
        NEW.sku := NEW.item_code;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_products_before_insert_code ON products;
CREATE TRIGGER trg_products_before_insert_code
    BEFORE INSERT ON products
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_products_auto_item_code();

-- Backfill existing products with sequential ITM-0001.. per store
DO $$
DECLARE
    v_store RECORD;
    v_prod RECORD;
    v_seq INT;
BEGIN
    FOR v_store IN SELECT DISTINCT store_id FROM products LOOP
        SELECT COALESCE(MAX(
            CASE WHEN item_code ~ '^ITM-[0-9]+$' THEN SUBSTRING(item_code FROM '([0-9]+)$')::INT ELSE 0 END
        ), 0) INTO v_seq
        FROM products WHERE store_id = v_store.store_id;

        FOR v_prod IN
            SELECT id FROM products
            WHERE store_id = v_store.store_id AND (item_code IS NULL OR TRIM(item_code) = '')
            ORDER BY created_at ASC, id ASC
        LOOP
            v_seq := v_seq + 1;
            UPDATE products
            SET item_code = 'ITM-' || LPAD(v_seq::TEXT, 4, '0'),
                sku = COALESCE(NULLIF(TRIM(sku), ''), 'ITM-' || LPAD(v_seq::TEXT, 4, '0'))
            WHERE id = v_prod.id;
        END LOOP;
    END LOOP;
END $$;

-- Trigger to auto-populate variant_code (ITM-0001-01, ...) on product_variants & product_sizes
CREATE OR REPLACE FUNCTION public.trg_variant_auto_code()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
    v_parent_code TEXT;
    v_max_var INT := 0;
    v_max_size INT := 0;
    v_next INT;
BEGIN
    SELECT COALESCE(NULLIF(TRIM(item_code), ''), NULLIF(TRIM(sku), ''), 'ITM-0000')
    INTO v_parent_code
    FROM products
    WHERE id = NEW.product_id;

    v_parent_code := COALESCE(v_parent_code, 'ITM-0000');

    IF NEW.variant_code IS NULL OR TRIM(NEW.variant_code) = '' THEN
        SELECT COALESCE(MAX(
            CASE
                WHEN variant_code ~ '-[0-9]+$' THEN SUBSTRING(variant_code FROM '([0-9]+)$')::INT
                ELSE 0
            END
        ), 0)
        INTO v_max_var
        FROM product_variants
        WHERE product_id = NEW.product_id;

        SELECT COALESCE(MAX(
            CASE
                WHEN variant_code ~ '-[0-9]+$' THEN SUBSTRING(variant_code FROM '([0-9]+)$')::INT
                ELSE 0
            END
        ), 0)
        INTO v_max_size
        FROM product_sizes
        WHERE product_id = NEW.product_id;

        INSERT INTO entity_code_sequences (scope_id, entity_type, last_seq, updated_at)
        VALUES (NEW.product_id, 'VARIANT', GREATEST(v_max_var, v_max_size) + 1, NOW())
        ON CONFLICT (scope_id, entity_type) DO UPDATE
        SET last_seq = GREATEST(entity_code_sequences.last_seq, GREATEST(v_max_var, v_max_size)) + 1,
            updated_at = NOW()
        RETURNING last_seq INTO v_next;

        NEW.variant_code := v_parent_code || '-' || LPAD(v_next::TEXT, 2, '0');
    ELSE
        NEW.variant_code := UPPER(TRIM(NEW.variant_code));
    END IF;

    IF NEW.sku IS NULL OR TRIM(NEW.sku) = '' THEN
        NEW.sku := NEW.variant_code;
    END IF;

    IF NEW.uom IS NULL OR TRIM(NEW.uom) = '' THEN
        NEW.uom := 'PCS';
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_product_variants_before_insert_code ON product_variants;
CREATE TRIGGER trg_product_variants_before_insert_code
    BEFORE INSERT ON product_variants
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_variant_auto_code();

DROP TRIGGER IF EXISTS trg_product_sizes_before_insert_code ON product_sizes;
CREATE TRIGGER trg_product_sizes_before_insert_code
    BEFORE INSERT ON product_sizes
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_variant_auto_code();

-- Backfill variant_code, uom, hsn_code, gst_rate on existing product_variants & product_sizes
DO $$
DECLARE
    v_p RECORD;
    v_row RECORD;
    v_idx INT;
    v_uom_code TEXT;
BEGIN
    FOR v_p IN
        SELECT p.id, p.item_code, p.hsn_code, p.gst_rate, COALESCE(u.code, 'PCS') AS base_uom
        FROM products p
        LEFT JOIN units_of_measure u ON u.id = p.base_uom_id
    LOOP
        v_idx := 0;
        FOR v_row IN
            SELECT id FROM product_variants WHERE product_id = v_p.id ORDER BY created_at ASC, id ASC
        LOOP
            v_idx := v_idx + 1;
            UPDATE product_variants
            SET variant_code = COALESCE(NULLIF(TRIM(variant_code), ''), v_p.item_code || '-' || LPAD(v_idx::TEXT, 2, '0')),
                uom = COALESCE(NULLIF(TRIM(uom), ''), v_p.base_uom, 'PCS'),
                hsn_code = COALESCE(NULLIF(TRIM(hsn_code), ''), v_p.hsn_code),
                gst_rate = COALESCE(gst_rate, v_p.gst_rate, 0),
                purchase_rate_paise = COALESCE(purchase_rate_paise, 0)
            WHERE id = v_row.id;
        END LOOP;

        v_idx := 0;
        FOR v_row IN
            SELECT id FROM product_sizes WHERE product_id = v_p.id ORDER BY created_at ASC, id ASC
        LOOP
            v_idx := v_idx + 1;
            UPDATE product_sizes
            SET variant_code = COALESCE(NULLIF(TRIM(variant_code), ''), v_p.item_code || '-' || LPAD(v_idx::TEXT, 2, '0')),
                uom = COALESCE(NULLIF(TRIM(uom), ''), v_p.base_uom, 'PCS'),
                hsn_code = COALESCE(NULLIF(TRIM(hsn_code), ''), v_p.hsn_code),
                gst_rate = COALESCE(gst_rate, v_p.gst_rate, 0),
                purchase_rate_paise = COALESCE(purchase_rate_paise, 0)
            WHERE id = v_row.id;
        END LOOP;
    END LOOP;
END $$;

-- ------------------------------------------------------------------------------
-- 3. EXTENDED PARTIES SCHEMA & BILL-WISE OPENING BREAKUP TABLE
-- ------------------------------------------------------------------------------
ALTER TABLE parties
    ADD COLUMN IF NOT EXISTS account_type TEXT DEFAULT 'CUSTOMER',
    ADD COLUMN IF NOT EXISTS group_name TEXT DEFAULT 'Sundry Debtors',
    ADD COLUMN IF NOT EXISTS category TEXT,
    ADD COLUMN IF NOT EXISTS goods_or_service TEXT DEFAULT 'GOODS',
    ADD COLUMN IF NOT EXISTS ac_code TEXT,
    ADD COLUMN IF NOT EXISTS short_code TEXT,
    ADD COLUMN IF NOT EXISTS grade TEXT DEFAULT '0',
    ADD COLUMN IF NOT EXISTS account_status TEXT DEFAULT 'OPEN',
    ADD COLUMN IF NOT EXISTS display_name TEXT,
    ADD COLUMN IF NOT EXISTS marathi_enabled BOOLEAN NOT NULL DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS marname TEXT,
    ADD COLUMN IF NOT EXISTS mar_address TEXT,
    ADD COLUMN IF NOT EXISTS main_area TEXT,
    ADD COLUMN IF NOT EXISTS area_name VARCHAR(150),
    ADD COLUMN IF NOT EXISTS office_address TEXT,
    ADD COLUMN IF NOT EXISTS residence_address TEXT,
    ADD COLUMN IF NOT EXISTS booking_station TEXT,
    ADD COLUMN IF NOT EXISTS contacts_json JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS whatsapp_no TEXT,
    ADD COLUMN IF NOT EXISTS gst_type TEXT DEFAULT 'Regular',
    ADD COLUMN IF NOT EXISTS pan_no TEXT,
    ADD COLUMN IF NOT EXISTS gid_no TEXT,
    ADD COLUMN IF NOT EXISTS fssai_no TEXT,
    ADD COLUMN IF NOT EXISTS firm_reg_no TEXT,
    ADD COLUMN IF NOT EXISTS tcs_applicable TEXT DEFAULT 'No',
    ADD COLUMN IF NOT EXISTS credit_days INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS followup_days INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS opening_balance_type TEXT DEFAULT 'DR',
    ADD COLUMN IF NOT EXISTS tips TEXT,
    ADD COLUMN IF NOT EXISTS bank_details JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS logistics_details JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS site_details JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS other_details JSONB NOT NULL DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS documents_meta JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS vehicle_names JSONB NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS promotional_prefs JSONB NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS idx_parties_ac_code ON parties(store_id, ac_code);
CREATE INDEX IF NOT EXISTS idx_parties_main_area ON parties(store_id, main_area);

-- Sequential numeric ac_code generator (starting at 2515 per store, atomic & batch-safe)
CREATE OR REPLACE FUNCTION public.get_next_party_ac_code(p_store_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_max_ac INT := 2514;
    v_next_ac INT;
BEGIN
    SELECT GREATEST(2514, COALESCE(MAX(
        CASE WHEN ac_code ~ '^[0-9]+$' THEN ac_code::INT ELSE 0 END
    ), 2514))
    INTO v_max_ac
    FROM parties
    WHERE store_id = p_store_id;

    INSERT INTO entity_code_sequences (scope_id, entity_type, last_seq, updated_at)
    VALUES (p_store_id, 'PARTY_AC', v_max_ac + 1, NOW())
    ON CONFLICT (scope_id, entity_type) DO UPDATE
    SET last_seq = GREATEST(entity_code_sequences.last_seq, v_max_ac) + 1,
        updated_at = NOW()
    RETURNING last_seq INTO v_next_ac;

    RETURN v_next_ac::TEXT;
END;
$$;

CREATE OR REPLACE FUNCTION public.trg_parties_auto_ac_code()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF NEW.ac_code IS NULL OR TRIM(NEW.ac_code) = '' THEN
        NEW.ac_code := public.get_next_party_ac_code(NEW.store_id);
    END IF;
    IF NEW.display_name IS NULL OR TRIM(NEW.display_name) = '' THEN
        NEW.display_name := COALESCE(NULLIF(TRIM(NEW.trade_name), ''), NEW.name);
    END IF;
    IF NEW.account_type IS NULL OR TRIM(NEW.account_type) = '' THEN
        NEW.account_type := COALESCE(NULLIF(TRIM(NEW.party_type), ''), 'CUSTOMER');
    END IF;
    IF NEW.group_name IS NULL OR TRIM(NEW.group_name) = '' THEN
        NEW.group_name := CASE WHEN UPPER(NEW.account_type) = 'SUPPLIER' THEN 'Sundry Creditors' ELSE 'Sundry Debtors' END;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_parties_before_insert_ac_code ON parties;
CREATE TRIGGER trg_parties_before_insert_ac_code
    BEFORE INSERT ON parties
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_parties_auto_ac_code();

-- Backfill existing parties with extended defaults & ac_code
DO $$
DECLARE
    v_store RECORD;
    v_party RECORD;
    v_seq INT;
BEGIN
    FOR v_store IN SELECT DISTINCT store_id FROM parties LOOP
        SELECT GREATEST(2514, COALESCE(MAX(
            CASE WHEN ac_code ~ '^[0-9]+$' THEN ac_code::INT ELSE 0 END
        ), 2514)) INTO v_seq
        FROM parties WHERE store_id = v_store.store_id;

        FOR v_party IN
            SELECT id FROM parties
            WHERE store_id = v_store.store_id AND (ac_code IS NULL OR TRIM(ac_code) = '')
            ORDER BY created_at ASC, id ASC
        LOOP
            v_seq := v_seq + 1;
            UPDATE parties
            SET ac_code = v_seq::TEXT,
                account_type = COALESCE(NULLIF(TRIM(account_type), ''), party_type, 'CUSTOMER'),
                group_name = COALESCE(NULLIF(TRIM(group_name), ''), CASE WHEN party_type = 'SUPPLIER' THEN 'Sundry Creditors' ELSE 'Sundry Debtors' END),
                display_name = COALESCE(NULLIF(TRIM(display_name), ''), NULLIF(TRIM(trade_name), ''), name),
                main_area = COALESCE(NULLIF(TRIM(main_area), ''), district_name),
                office_address = COALESCE(NULLIF(TRIM(office_address), ''), billing_address, address_line1),
                pan_no = COALESCE(NULLIF(TRIM(pan_no), ''), pan),
                whatsapp_no = COALESCE(NULLIF(TRIM(whatsapp_no), ''), phone),
                account_status = COALESCE(NULLIF(TRIM(account_status), ''), CASE WHEN COALESCE(is_blacklisted, FALSE) THEN 'BLACKLISTED' ELSE 'OPEN' END),
                opening_balance_type = COALESCE(NULLIF(TRIM(opening_balance_type), ''), CASE WHEN COALESCE(opening_balance_paise, 0) < 0 THEN 'CR' ELSE 'DR' END)
            WHERE id = v_party.id;
        END LOOP;
    END LOOP;
END $$;

-- Bill-Wise Opening Breakup Table
CREATE TABLE IF NOT EXISTS party_opening_bills (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    party_id UUID NOT NULL REFERENCES parties(id) ON DELETE CASCADE,
    bill_no TEXT NOT NULL,
    bill_date DATE NOT NULL,
    due_date DATE,
    scope TEXT NOT NULL DEFAULT 'TAX' CHECK (scope IN ('TAX', 'MEMO')),
    original_amount_paise BIGINT NOT NULL CHECK (original_amount_paise >= 0),
    paid_amount_paise BIGINT NOT NULL DEFAULT 0 CHECK (paid_amount_paise >= 0),
    balance_due_paise BIGINT GENERATED ALWAYS AS (original_amount_paise - paid_amount_paise) STORED,
    status TEXT NOT NULL DEFAULT 'UNPAID' CHECK (status IN ('UNPAID', 'PARTIAL', 'PAID')),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_party_opening_bills_party ON party_opening_bills(store_id, party_id);
CREATE INDEX IF NOT EXISTS idx_party_opening_bills_status ON party_opening_bills(party_id, status, due_date);

ALTER TABLE party_opening_bills ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Store access for party_opening_bills" ON party_opening_bills;
CREATE POLICY "Store access for party_opening_bills" ON party_opening_bills
    FOR ALL
    USING (is_store_accessible(store_id))
    WITH CHECK (is_store_accessible(store_id));

-- Extend bill_payments to support settling either live invoices OR party_opening_bills
ALTER TABLE bill_payments ALTER COLUMN invoice_id DROP NOT NULL;
ALTER TABLE bill_payments
    ADD COLUMN IF NOT EXISTS opening_bill_id UUID REFERENCES party_opening_bills(id) ON DELETE RESTRICT;

CREATE INDEX IF NOT EXISTS idx_bill_payments_opening_bill ON bill_payments(opening_bill_id);

-- ------------------------------------------------------------------------------
-- 4. UPDATE ONBOARD_NEW_TENANT_ATOMIC (PERSIST track_stock & track_stock_configured)
-- ------------------------------------------------------------------------------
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
    v_track_stock BOOLEAN := TRUE;
    v_track_stock_configured BOOLEAN := FALSE;
    v_user_id UUID := NULL;
    v_approval_pin TEXT;
    v_user_email_prefix VARCHAR(100);
    v_code_suffix INT := 1;
BEGIN
    v_name := TRIM(COALESCE(p_payload->>'name', ''));
    IF v_name IS NULL OR length(v_name) = 0 THEN
        RAISE EXCEPTION 'Organization / Business Name is required.';
    END IF;

    v_legal_name := COALESCE(NULLIF(TRIM(p_payload->>'legal_name'), ''), v_name);
    v_trade_name := COALESCE(NULLIF(TRIM(p_payload->>'trade_name'), ''), v_name);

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

    IF p_payload ? 'track_stock' THEN
        v_track_stock := COALESCE((p_payload->>'track_stock')::BOOLEAN, TRUE);
        v_track_stock_configured := COALESCE((p_payload->>'track_stock_configured')::BOOLEAN, TRUE);
    END IF;

    IF p_payload->>'user_id' IS NOT NULL AND (p_payload->>'user_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_user_id := (p_payload->>'user_id')::UUID;
    ELSE
        v_user_id := auth.uid();
    END IF;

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

    INSERT INTO stores (
        id, code, name, legal_name, trade_name, gstin, state, state_code, city, pincode,
        address_line1, full_address, phone, email, bank_details, license_type, license_expires_at,
        enabled_modules, owner_name, owner_email, owner_phone, invoice_prefix, memo_prefix,
        logo_data_url, track_stock, track_stock_configured, created_at, updated_at
    ) VALUES (
        v_store_id, v_code, v_name, v_legal_name, v_trade_name, v_gstin, v_state, v_state_code, v_city, v_pincode,
        COALESCE(v_full_address, v_city), v_full_address, v_owner_phone, v_owner_email, v_bank_details, v_license_type,
        '2099-12-31'::TIMESTAMPTZ, v_enabled_modules, v_owner_name, v_owner_email, v_owner_phone,
        v_invoice_prefix, v_memo_prefix, v_logo_data_url, v_track_stock, v_track_stock_configured, NOW(), NOW()
    );

    IF v_user_id IS NOT NULL THEN
        INSERT INTO user_stores (user_id, store_id, role, is_active, created_at, updated_at)
        VALUES (v_user_id, v_store_id, 'OWNER', TRUE, NOW(), NOW())
        ON CONFLICT (user_id, store_id) DO UPDATE SET role = 'OWNER', is_active = TRUE, updated_at = NOW();
    END IF;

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

    BEGIN
        PERFORM seed_store_ledger_accounts(v_store_id);
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'Chart of Accounts seeding notice: %', SQLERRM;
    END;

    BEGIN
        PERFORM seed_store_financial_years(v_store_id);
    EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'Financial Years seeding notice: %', SQLERRM;
    END;

    INSERT INTO warehouses (store_id, code, name, is_active, is_default)
    VALUES (v_store_id, 'GODOWN-MAIN', 'Main Central Godown', TRUE, TRUE)
    ON CONFLICT (store_id, code) DO NOTHING;

    INSERT INTO units_of_measure (store_id, code, name, is_fractional)
    VALUES (v_store_id, 'PCS', 'Pieces', FALSE)
    ON CONFLICT (store_id, code) DO NOTHING;

    IF v_approval_pin IS NOT NULL AND length(v_approval_pin) >= 4 THEN
        BEGIN
            PERFORM set_approval_pin(v_store_id, v_approval_pin);
        EXCEPTION WHEN OTHERS THEN
            RAISE WARNING 'Approval PIN configuration notice: %', SQLERRM;
        END;
    END IF;

    BEGIN
        INSERT INTO audit_logs (
            store_id, user_id, table_name, record_id, action, after_data, created_at
        ) VALUES (
            v_store_id, v_user_id, 'stores', v_store_id::TEXT, 'INSERT',
            jsonb_build_object('name', v_name, 'code', v_code, 'owner_email', v_owner_email, 'track_stock', v_track_stock),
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
        'track_stock', v_track_stock,
        'license_type', v_license_type,
        'message', 'Organization onboarded successfully.'
    );
END;
$$;

-- ------------------------------------------------------------------------------
-- 5. UPGRADE CREATE_INVOICE_ATOMIC: Variant HSN/GST + Global track_stock Guard
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_invoice_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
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
    v_transport_charges BIGINT := 0;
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
    IF v_invoice_type = 'PAKKA_GST' THEN
        v_cgst_paise := COALESCE((p_payload->>'cgst_paise')::BIGINT, 0);
        v_sgst_paise := COALESCE((p_payload->>'sgst_paise')::BIGINT, 0);
        v_igst_paise := COALESCE((p_payload->>'igst_paise')::BIGINT, 0);
        v_tax_paise := v_cgst_paise + v_sgst_paise + v_igst_paise;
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
        packing_charges_paise, handling_charges_paise, freight_charges_paise, transport_charges_paise,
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
        v_packing_charges, v_handling_charges, v_freight_charges, v_transport_charges,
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
$$;

-- ------------------------------------------------------------------------------
-- 6. UPGRADE VOID_ESTIMATE_MEMO_ATOMIC: Respect stores.track_stock
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.void_estimate_memo_atomic(
    p_store_id uuid,
    p_invoice_id uuid,
    p_reason text DEFAULT 'Voided from Master Bill Register'::text,
    p_user_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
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
$$;

-- ------------------------------------------------------------------------------
-- 7. UPGRADE CREATE_CREDIT_NOTE_ATOMIC: Respect stores.track_stock
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_credit_note_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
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
$$;

-- ------------------------------------------------------------------------------
-- 8. UPGRADE LOG_BILL_PAYMENT_ATOMIC: Settle Live Invoices OR party_opening_bills
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.log_bill_payment_atomic(
    p_invoice_id uuid,
    p_amount_paise bigint,
    p_payment_mode character varying,
    p_payment_date date DEFAULT CURRENT_DATE,
    p_reference_number character varying DEFAULT NULL::character varying,
    p_notes text DEFAULT NULL::text,
    p_user_id uuid DEFAULT NULL::uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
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
$$;

GRANT EXECUTE ON FUNCTION public.get_next_item_code(UUID) TO public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.get_next_party_ac_code(UUID) TO public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.onboard_new_tenant_atomic(JSONB) TO public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_invoice_atomic(JSONB) TO public, anon, authenticated, service_role;
DROP FUNCTION IF EXISTS public.void_estimate_memo_atomic(UUID, UUID, UUID, TEXT);
GRANT EXECUTE ON FUNCTION public.void_estimate_memo_atomic(UUID, UUID, TEXT, UUID) TO public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_credit_note_atomic(JSONB) TO public, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.log_bill_payment_atomic(UUID, BIGINT, VARCHAR, DATE, VARCHAR, TEXT, UUID) TO public, anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
