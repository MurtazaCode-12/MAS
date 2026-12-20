-- =============================================================================
-- Migration 1030: Per-Profile Feature Flags (profile_config), Extended Pricing,
-- Advanced Tax Invoice Branding/Columns, B2B Documents Pack & Storage Bucket
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. store_settings: profile_config + Advanced Tax Invoice Branding Columns
-- -----------------------------------------------------------------------------
ALTER TABLE public.store_settings
    ADD COLUMN IF NOT EXISTS profile_config JSONB NOT NULL DEFAULT '{"enable_b2b_documents":false,"enable_advanced_tax_invoice":false,"enable_extended_pricing":false}'::jsonb,
    ADD COLUMN IF NOT EXISTS bank_name TEXT,
    ADD COLUMN IF NOT EXISTS bank_account_no TEXT,
    ADD COLUMN IF NOT EXISTS bank_ifsc TEXT,
    ADD COLUMN IF NOT EXISTS bank_branch TEXT,
    ADD COLUMN IF NOT EXISTS upi_id TEXT,
    ADD COLUMN IF NOT EXISTS default_terms_conditions TEXT,
    ADD COLUMN IF NOT EXISTS stamp_signature_url TEXT;

UPDATE public.store_settings
SET profile_config = jsonb_build_object(
    'enable_b2b_documents', COALESCE((profile_config->>'enable_b2b_documents')::boolean, FALSE),
    'enable_advanced_tax_invoice', COALESCE((profile_config->>'enable_advanced_tax_invoice')::boolean, FALSE),
    'enable_extended_pricing', COALESCE((profile_config->>'enable_extended_pricing')::boolean, FALSE)
)
WHERE profile_config IS NULL
   OR NOT (profile_config ? 'enable_b2b_documents')
   OR NOT (profile_config ? 'enable_advanced_tax_invoice')
   OR NOT (profile_config ? 'enable_extended_pricing');

-- Anti-Tamper Trigger: block direct client updates to profile_config
CREATE OR REPLACE FUNCTION public.guard_store_settings_profile_config()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF NEW.profile_config IS DISTINCT FROM OLD.profile_config THEN
        IF COALESCE(current_setting('app.allow_profile_config_update', true), '') <> 'true' THEN
            RAISE EXCEPTION 'FORBIDDEN: profile_config can only be updated by Platform Super Admin.';
        END IF;
    END IF;
    RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS trg_guard_store_settings_profile_config ON public.store_settings;
CREATE TRIGGER trg_guard_store_settings_profile_config
    BEFORE UPDATE ON public.store_settings
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_store_settings_profile_config();

-- Super Admin RPC to update per-store profile_config (murtaza@mcodes.tech + is_super_admin ONLY)
CREATE OR REPLACE FUNCTION public.admin_update_store_profile_config(
    p_store_id UUID,
    p_profile_config JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor_uid UUID := auth.uid();
    v_clean_config JSONB;
    v_old_config JSONB;
BEGIN
    IF NOT public.is_platform_super_admin() THEN
        RAISE EXCEPTION 'FORBIDDEN: Only Platform Super Admin (murtaza@mcodes.tech) can modify profile_config.';
    END IF;

    IF p_store_id IS NULL THEN
        RAISE EXCEPTION 'store_id is required.';
    END IF;

    IF NOT EXISTS (SELECT 1 FROM public.stores WHERE id = p_store_id) THEN
        RAISE EXCEPTION 'Store % not found.', p_store_id;
    END IF;

    SELECT profile_config INTO v_old_config
    FROM public.store_settings
    WHERE store_id = p_store_id;

    v_clean_config := jsonb_build_object(
        'enable_b2b_documents', COALESCE((p_profile_config->>'enable_b2b_documents')::boolean, FALSE),
        'enable_advanced_tax_invoice', COALESCE((p_profile_config->>'enable_advanced_tax_invoice')::boolean, FALSE),
        'enable_extended_pricing', COALESCE((p_profile_config->>'enable_extended_pricing')::boolean, FALSE)
    );

    PERFORM set_config('app.allow_profile_config_update', 'true', true);

    INSERT INTO public.store_settings (store_id, profile_config, updated_at)
    VALUES (p_store_id, v_clean_config, NOW())
    ON CONFLICT (store_id) DO UPDATE
        SET profile_config = EXCLUDED.profile_config,
            updated_at = NOW();

    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, table_name, record_id,
        action, old_state, new_state, created_at, timestamp
    ) VALUES (
        p_store_id,
        v_actor_uid,
        'store_settings',
        p_store_id::TEXT,
        'store_settings',
        p_store_id::TEXT,
        'PROFILE_CONFIG_UPDATED',
        COALESCE(v_old_config, '{}'::jsonb),
        v_clean_config,
        NOW(),
        NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'store_id', p_store_id,
        'profile_config', v_clean_config
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_update_store_profile_config(UUID, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_update_store_profile_config(UUID, JSONB) TO authenticated;

-- Super Admin RPC to fetch all store profile_configs cleanly
CREATE OR REPLACE FUNCTION public.admin_get_store_profile_configs()
RETURNS TABLE (
    store_id UUID,
    profile_config JSONB
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    IF NOT public.is_platform_super_admin() THEN
        RAISE EXCEPTION 'FORBIDDEN: Only Platform Super Admin can view all store profile_configs.';
    END IF;

    RETURN QUERY
    SELECT
        s.id AS store_id,
        COALESCE(
            ss.profile_config,
            '{"enable_b2b_documents":false,"enable_advanced_tax_invoice":false,"enable_extended_pricing":false}'::jsonb
        ) AS profile_config
    FROM public.stores s
    LEFT JOIN public.store_settings ss ON ss.store_id = s.id;
END;
$function$;

REVOKE ALL ON FUNCTION public.admin_get_store_profile_configs() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.admin_get_store_profile_configs() TO authenticated;

-- -----------------------------------------------------------------------------
-- 2. Extended Pricing & Advanced Tax Invoice Columns
-- -----------------------------------------------------------------------------
ALTER TABLE public.products
    ADD COLUMN IF NOT EXISTS list_price_paise BIGINT NOT NULL DEFAULT 0;

ALTER TABLE public.product_variants
    ADD COLUMN IF NOT EXISTS list_price_paise BIGINT NOT NULL DEFAULT 0;

DO $$
BEGIN
    IF to_regclass('public.product_sizes') IS NOT NULL THEN
        ALTER TABLE public.product_sizes
            ADD COLUMN IF NOT EXISTS list_price_paise BIGINT NOT NULL DEFAULT 0;
    END IF;
END $$;

ALTER TABLE public.invoices
    ADD COLUMN IF NOT EXISTS bill_to_address TEXT,
    ADD COLUMN IF NOT EXISTS ship_to_address TEXT,
    ADD COLUMN IF NOT EXISTS eway_bill_no TEXT,
    ADD COLUMN IF NOT EXISTS freight_gst_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS freight_gst_paise BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS terms_conditions TEXT,
    ADD COLUMN IF NOT EXISTS show_stamp_signature BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS customer_po_no TEXT,
    ADD COLUMN IF NOT EXISTS customer_po_date DATE,
    ADD COLUMN IF NOT EXISTS source_b2b_document_id UUID;

-- -----------------------------------------------------------------------------
-- 3. Dedicated Non-Posting B2B Documents Pack (Zero Stock / Ledger Pollution)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.b2b_documents (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
    doc_type TEXT NOT NULL CHECK (doc_type IN ('QUOTATION','PROFORMA_INVOICE','PURCHASE_ORDER','CUSTOMER_PO')),
    doc_number TEXT NOT NULL,
    doc_date DATE NOT NULL DEFAULT CURRENT_DATE,
    party_id UUID REFERENCES public.parties(id) ON DELETE SET NULL,
    party_name TEXT NOT NULL,
    party_gstin TEXT,
    party_state_code TEXT,
    bill_to_address TEXT,
    ship_to_address TEXT,
    customer_po_no TEXT,
    customer_po_date DATE,
    transport_name TEXT,
    eway_bill_no TEXT,
    subtotal_paise BIGINT NOT NULL DEFAULT 0,
    discount_paise BIGINT NOT NULL DEFAULT 0,
    discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
    taxable_amount_paise BIGINT NOT NULL DEFAULT 0,
    cgst_paise BIGINT NOT NULL DEFAULT 0,
    sgst_paise BIGINT NOT NULL DEFAULT 0,
    igst_paise BIGINT NOT NULL DEFAULT 0,
    freight_paise BIGINT NOT NULL DEFAULT 0,
    freight_gst_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
    freight_gst_paise BIGINT NOT NULL DEFAULT 0,
    grand_total_paise BIGINT NOT NULL DEFAULT 0,
    terms_conditions TEXT,
    show_stamp_signature BOOLEAN NOT NULL DEFAULT TRUE,
    remarks TEXT,
    status TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','CANCELLED')),
    is_converted BOOLEAN NOT NULL DEFAULT FALSE,
    converted_invoice_id UUID REFERENCES public.invoices(id) ON DELETE SET NULL,
    idempotency_key UUID,
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_b2b_documents_store_idempotency
    ON public.b2b_documents (store_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_b2b_documents_store_type_date
    ON public.b2b_documents (store_id, doc_type, doc_date DESC, created_at DESC);

CREATE TABLE IF NOT EXISTS public.b2b_document_items (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    document_id UUID NOT NULL REFERENCES public.b2b_documents(id) ON DELETE CASCADE,
    store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
    line_index INT NOT NULL DEFAULT 0,
    product_id UUID,
    variant_id UUID,
    product_name TEXT NOT NULL,
    sku TEXT,
    hsn_code TEXT,
    uom_code TEXT DEFAULT 'PCS',
    quantity NUMERIC(14,3) NOT NULL DEFAULT 1,
    list_price_paise BIGINT NOT NULL DEFAULT 0,
    unit_rate_paise BIGINT NOT NULL DEFAULT 0,
    discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
    discount_paise BIGINT NOT NULL DEFAULT 0,
    taxable_amount_paise BIGINT NOT NULL DEFAULT 0,
    gst_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
    cgst_paise BIGINT NOT NULL DEFAULT 0,
    sgst_paise BIGINT NOT NULL DEFAULT 0,
    igst_paise BIGINT NOT NULL DEFAULT 0,
    total_paise BIGINT NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_b2b_document_items_doc
    ON public.b2b_document_items (document_id, line_index);

ALTER TABLE public.b2b_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.b2b_document_items ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "b2b_documents_select_policy" ON public.b2b_documents;
DROP POLICY IF EXISTS "b2b_documents_insert_policy" ON public.b2b_documents;
DROP POLICY IF EXISTS "b2b_documents_update_policy" ON public.b2b_documents;
DROP POLICY IF EXISTS "b2b_documents_delete_policy" ON public.b2b_documents;

CREATE POLICY "b2b_documents_select_policy"
    ON public.b2b_documents FOR SELECT TO authenticated
    USING (public.is_store_accessible(store_id));

CREATE POLICY "b2b_documents_insert_policy"
    ON public.b2b_documents FOR INSERT TO authenticated
    WITH CHECK (
        public.is_store_accessible(store_id)
        AND NOT public.has_active_readonly_support_session(store_id)
    );

CREATE POLICY "b2b_documents_update_policy"
    ON public.b2b_documents FOR UPDATE TO authenticated
    USING (
        public.is_store_accessible(store_id)
        AND NOT public.has_active_readonly_support_session(store_id)
    )
    WITH CHECK (
        public.is_store_accessible(store_id)
        AND NOT public.has_active_readonly_support_session(store_id)
    );

CREATE POLICY "b2b_documents_delete_policy"
    ON public.b2b_documents FOR DELETE TO authenticated
    USING (
        public.is_store_accessible(store_id)
        AND NOT public.has_active_readonly_support_session(store_id)
    );

DROP POLICY IF EXISTS "b2b_document_items_select_policy" ON public.b2b_document_items;
DROP POLICY IF EXISTS "b2b_document_items_insert_policy" ON public.b2b_document_items;
DROP POLICY IF EXISTS "b2b_document_items_update_policy" ON public.b2b_document_items;
DROP POLICY IF EXISTS "b2b_document_items_delete_policy" ON public.b2b_document_items;

CREATE POLICY "b2b_document_items_select_policy"
    ON public.b2b_document_items FOR SELECT TO authenticated
    USING (public.is_store_accessible(store_id));

CREATE POLICY "b2b_document_items_insert_policy"
    ON public.b2b_document_items FOR INSERT TO authenticated
    WITH CHECK (
        public.is_store_accessible(store_id)
        AND NOT public.has_active_readonly_support_session(store_id)
    );

CREATE POLICY "b2b_document_items_update_policy"
    ON public.b2b_document_items FOR UPDATE TO authenticated
    USING (
        public.is_store_accessible(store_id)
        AND NOT public.has_active_readonly_support_session(store_id)
    )
    WITH CHECK (
        public.is_store_accessible(store_id)
        AND NOT public.has_active_readonly_support_session(store_id)
    );

CREATE POLICY "b2b_document_items_delete_policy"
    ON public.b2b_document_items FOR DELETE TO authenticated
    USING (
        public.is_store_accessible(store_id)
        AND NOT public.has_active_readonly_support_session(store_id)
    );

-- Guarded Atomic Save RPC for B2B Documents (Zero Stock / Zero Ledger Impact)
CREATE OR REPLACE FUNCTION public.save_b2b_document_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor_uid UUID := auth.uid();
    v_store_id UUID;
    v_doc_id UUID;
    v_doc_type TEXT;
    v_doc_number TEXT;
    v_doc_date DATE;
    v_party_id UUID;
    v_party_name TEXT;
    v_idempotency_uuid UUID := NULL;
    v_raw_idemp TEXT;
    v_existing RECORD;
    v_b2b_enabled BOOLEAN := FALSE;
    v_fy TEXT;
    v_prefix TEXT;
    v_seq_type TEXT;
    v_seq_id UUID;
    v_next_seq INT;
    v_items JSONB;
    v_item JSONB;
    v_idx INT;
BEGIN
    IF v_actor_uid IS NULL THEN
        RAISE EXCEPTION 'UNAUTHORIZED: Authentication required.';
    END IF;

    v_store_id := NULLIF(btrim(p_payload->>'store_id'), '')::UUID;
    IF v_store_id IS NULL THEN
        RAISE EXCEPTION 'store_id is required.';
    END IF;

    PERFORM public.assert_store_access(v_store_id);

    IF public.has_active_readonly_support_session(v_store_id) THEN
        RAISE EXCEPTION 'READ_ONLY_SUPPORT_MODE: Support sessions cannot modify client data.';
    END IF;

    SELECT COALESCE((profile_config->>'enable_b2b_documents')::boolean, FALSE)
    INTO v_b2b_enabled
    FROM public.store_settings
    WHERE store_id = v_store_id;

    IF NOT COALESCE(v_b2b_enabled, FALSE) THEN
        RAISE EXCEPTION 'FEATURE_DISABLED: B2B Documents Pack is not enabled for this store profile.';
    END IF;

    v_doc_type := UPPER(btrim(COALESCE(p_payload->>'doc_type', '')));
    IF v_doc_type NOT IN ('QUOTATION','PROFORMA_INVOICE','PURCHASE_ORDER','CUSTOMER_PO') THEN
        RAISE EXCEPTION 'INVALID_DOC_TYPE: %', v_doc_type;
    END IF;

    v_raw_idemp := NULLIF(btrim(COALESCE(p_payload->>'idempotency_key', '')), '');
    IF v_raw_idemp ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        v_idempotency_uuid := v_raw_idemp::UUID;
    END IF;

    -- Idempotent replay check
    IF v_idempotency_uuid IS NOT NULL THEN
        SELECT id, doc_number, doc_type INTO v_existing
        FROM public.b2b_documents
        WHERE store_id = v_store_id AND idempotency_key = v_idempotency_uuid
        LIMIT 1;
        IF FOUND THEN
            RETURN jsonb_build_object(
                'success', TRUE,
                'idempotent_replay', TRUE,
                'id', v_existing.id,
                'doc_number', v_existing.doc_number,
                'doc_type', v_existing.doc_type
            );
        END IF;
    END IF;

    v_doc_date := COALESCE(NULLIF(btrim(p_payload->>'doc_date'), '')::DATE, CURRENT_DATE);
    v_party_id := CASE
        WHEN COALESCE(p_payload->>'party_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN (p_payload->>'party_id')::UUID
        ELSE NULL
    END;
    IF v_party_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.parties WHERE id = v_party_id AND store_id <> v_store_id) THEN
        RAISE EXCEPTION 'IDOR_BLOCKED: Party belongs to another store.';
    END IF;
    v_party_name := COALESCE(NULLIF(btrim(p_payload->>'party_name'), ''), 'Counter Party');

    IF COALESCE(p_payload->>'id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        v_doc_id := (p_payload->>'id')::UUID;
        SELECT id, doc_number, is_converted INTO v_existing
        FROM public.b2b_documents
        WHERE id = v_doc_id AND store_id = v_store_id
        FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'B2B document % not found.', v_doc_id;
        END IF;
        IF COALESCE(v_existing.is_converted, FALSE) THEN
            RAISE EXCEPTION 'Cannot edit a document that has already been converted to a Tax Invoice.';
        END IF;
        v_doc_number := COALESCE(NULLIF(btrim(p_payload->>'doc_number'), ''), v_existing.doc_number);

        UPDATE public.b2b_documents
        SET doc_date = v_doc_date,
            party_id = v_party_id,
            party_name = v_party_name,
            party_gstin = NULLIF(btrim(p_payload->>'party_gstin'), ''),
            party_state_code = NULLIF(btrim(p_payload->>'party_state_code'), ''),
            bill_to_address = NULLIF(btrim(p_payload->>'bill_to_address'), ''),
            ship_to_address = NULLIF(btrim(p_payload->>'ship_to_address'), ''),
            customer_po_no = NULLIF(btrim(p_payload->>'customer_po_no'), ''),
            customer_po_date = NULLIF(btrim(p_payload->>'customer_po_date'), '')::DATE,
            transport_name = NULLIF(btrim(p_payload->>'transport_name'), ''),
            eway_bill_no = NULLIF(btrim(p_payload->>'eway_bill_no'), ''),
            subtotal_paise = GREATEST(0, public.safe_json_bigint(p_payload->>'subtotal_paise', 0)),
            discount_paise = GREATEST(0, public.safe_json_bigint(p_payload->>'discount_paise', 0)),
            discount_percent = GREATEST(0, public.safe_json_numeric(p_payload->>'discount_percent', 0)),
            taxable_amount_paise = GREATEST(0, public.safe_json_bigint(p_payload->>'taxable_amount_paise', 0)),
            cgst_paise = GREATEST(0, public.safe_json_bigint(p_payload->>'cgst_paise', 0)),
            sgst_paise = GREATEST(0, public.safe_json_bigint(p_payload->>'sgst_paise', 0)),
            igst_paise = GREATEST(0, public.safe_json_bigint(p_payload->>'igst_paise', 0)),
            freight_paise = GREATEST(0, public.safe_json_bigint(p_payload->>'freight_paise', 0)),
            freight_gst_percent = GREATEST(0, public.safe_json_numeric(p_payload->>'freight_gst_percent', 0)),
            freight_gst_paise = GREATEST(0, public.safe_json_bigint(p_payload->>'freight_gst_paise', 0)),
            grand_total_paise = GREATEST(0, public.safe_json_bigint(p_payload->>'grand_total_paise', 0)),
            terms_conditions = NULLIF(btrim(p_payload->>'terms_conditions'), ''),
            show_stamp_signature = COALESCE((p_payload->>'show_stamp_signature')::boolean, TRUE),
            remarks = NULLIF(btrim(p_payload->>'remarks'), ''),
            status = COALESCE(NULLIF(UPPER(btrim(p_payload->>'status')), ''), 'ACTIVE'),
            updated_at = NOW()
        WHERE id = v_doc_id AND store_id = v_store_id;

        DELETE FROM public.b2b_document_items WHERE document_id = v_doc_id AND store_id = v_store_id;
    ELSE
        -- Generate per-type FY sequence: QTN/26-27/001, PI/26-27/001, PO/26-27/001, CPO/26-27/001
        IF EXTRACT(MONTH FROM v_doc_date) >= 4 THEN
            v_fy := LPAD((EXTRACT(YEAR FROM v_doc_date)::INT % 100)::TEXT, 2, '0') || '-' ||
                    LPAD(((EXTRACT(YEAR FROM v_doc_date)::INT + 1) % 100)::TEXT, 2, '0');
        ELSE
            v_fy := LPAD(((EXTRACT(YEAR FROM v_doc_date)::INT - 1) % 100)::TEXT, 2, '0') || '-' ||
                    LPAD((EXTRACT(YEAR FROM v_doc_date)::INT % 100)::TEXT, 2, '0');
        END IF;

        v_prefix := CASE v_doc_type
            WHEN 'QUOTATION' THEN 'QTN'
            WHEN 'PROFORMA_INVOICE' THEN 'PI'
            WHEN 'PURCHASE_ORDER' THEN 'PO'
            WHEN 'CUSTOMER_PO' THEN 'CPO'
        END;
        v_seq_type := 'B2B_' || v_doc_type;

        SELECT id, current_sequence INTO v_seq_id, v_next_seq
        FROM public.voucher_sequences
        WHERE store_id = v_store_id AND voucher_type = v_seq_type AND financial_year = v_fy
        FOR UPDATE;

        IF NOT FOUND THEN
            v_next_seq := 1;
            INSERT INTO public.voucher_sequences (store_id, voucher_type, financial_year, prefix, current_sequence, padding_length)
            VALUES (v_store_id, v_seq_type, v_fy, v_prefix || '/', v_next_seq, 3)
            ON CONFLICT (store_id, voucher_type, financial_year) DO UPDATE
                SET current_sequence = public.voucher_sequences.current_sequence + 1
            RETURNING current_sequence INTO v_next_seq;
        ELSE
            v_next_seq := v_next_seq + 1;
            UPDATE public.voucher_sequences
            SET current_sequence = v_next_seq, updated_at = NOW()
            WHERE id = v_seq_id;
        END IF;

        v_doc_number := v_prefix || '/' || v_fy || '/' || LPAD(v_next_seq::TEXT, 3, '0');

        INSERT INTO public.b2b_documents (
            store_id, doc_type, doc_number, doc_date, party_id, party_name,
            party_gstin, party_state_code, bill_to_address, ship_to_address,
            customer_po_no, customer_po_date, transport_name, eway_bill_no,
            subtotal_paise, discount_paise, discount_percent, taxable_amount_paise,
            cgst_paise, sgst_paise, igst_paise,
            freight_paise, freight_gst_percent, freight_gst_paise, grand_total_paise,
            terms_conditions, show_stamp_signature, remarks, status,
            is_converted, idempotency_key, created_by
        ) VALUES (
            v_store_id, v_doc_type, v_doc_number, v_doc_date, v_party_id, v_party_name,
            NULLIF(btrim(p_payload->>'party_gstin'), ''),
            NULLIF(btrim(p_payload->>'party_state_code'), ''),
            NULLIF(btrim(p_payload->>'bill_to_address'), ''),
            NULLIF(btrim(p_payload->>'ship_to_address'), ''),
            NULLIF(btrim(p_payload->>'customer_po_no'), ''),
            NULLIF(btrim(p_payload->>'customer_po_date'), '')::DATE,
            NULLIF(btrim(p_payload->>'transport_name'), ''),
            NULLIF(btrim(p_payload->>'eway_bill_no'), ''),
            GREATEST(0, public.safe_json_bigint(p_payload->>'subtotal_paise', 0)),
            GREATEST(0, public.safe_json_bigint(p_payload->>'discount_paise', 0)),
            GREATEST(0, public.safe_json_numeric(p_payload->>'discount_percent', 0)),
            GREATEST(0, public.safe_json_bigint(p_payload->>'taxable_amount_paise', 0)),
            GREATEST(0, public.safe_json_bigint(p_payload->>'cgst_paise', 0)),
            GREATEST(0, public.safe_json_bigint(p_payload->>'sgst_paise', 0)),
            GREATEST(0, public.safe_json_bigint(p_payload->>'igst_paise', 0)),
            GREATEST(0, public.safe_json_bigint(p_payload->>'freight_paise', 0)),
            GREATEST(0, public.safe_json_numeric(p_payload->>'freight_gst_percent', 0)),
            GREATEST(0, public.safe_json_bigint(p_payload->>'freight_gst_paise', 0)),
            GREATEST(0, public.safe_json_bigint(p_payload->>'grand_total_paise', 0)),
            NULLIF(btrim(p_payload->>'terms_conditions'), ''),
            COALESCE((p_payload->>'show_stamp_signature')::boolean, TRUE),
            NULLIF(btrim(p_payload->>'remarks'), ''),
            'ACTIVE',
            FALSE,
            v_idempotency_uuid,
            v_actor_uid
        ) RETURNING id INTO v_doc_id;
    END IF;

    v_items := COALESCE(p_payload->'items', '[]'::jsonb);
    IF jsonb_array_length(v_items) > 0 THEN
        FOR v_idx IN 0..(jsonb_array_length(v_items) - 1) LOOP
            v_item := v_items->v_idx;
            INSERT INTO public.b2b_document_items (
                document_id, store_id, line_index, product_id, variant_id,
                product_name, sku, hsn_code, uom_code, quantity,
                list_price_paise, unit_rate_paise, discount_percent, discount_paise,
                taxable_amount_paise, gst_rate, cgst_paise, sgst_paise, igst_paise, total_paise
            ) VALUES (
                v_doc_id,
                v_store_id,
                v_idx,
                CASE WHEN COALESCE(v_item->>'product_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (v_item->>'product_id')::UUID ELSE NULL END,
                CASE WHEN COALESCE(v_item->>'variant_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (v_item->>'variant_id')::UUID ELSE NULL END,
                COALESCE(NULLIF(btrim(v_item->>'product_name'), ''), 'Item'),
                NULLIF(btrim(v_item->>'sku'), ''),
                NULLIF(btrim(v_item->>'hsn_code'), ''),
                COALESCE(NULLIF(btrim(v_item->>'uom_code'), ''), 'PCS'),
                GREATEST(0.001, public.safe_json_numeric(v_item->>'quantity', 1)),
                GREATEST(0, public.safe_json_bigint(v_item->>'list_price_paise', 0)),
                GREATEST(0, public.safe_json_bigint(v_item->>'unit_rate_paise', 0)),
                GREATEST(0, public.safe_json_numeric(v_item->>'discount_percent', 0)),
                GREATEST(0, public.safe_json_bigint(v_item->>'discount_paise', 0)),
                GREATEST(0, public.safe_json_bigint(v_item->>'taxable_amount_paise', 0)),
                GREATEST(0, public.safe_json_numeric(v_item->>'gst_rate', 0)),
                GREATEST(0, public.safe_json_bigint(v_item->>'cgst_paise', 0)),
                GREATEST(0, public.safe_json_bigint(v_item->>'sgst_paise', 0)),
                GREATEST(0, public.safe_json_bigint(v_item->>'igst_paise', 0)),
                GREATEST(0, public.safe_json_bigint(v_item->>'total_paise', 0))
            );
        END LOOP;
    END IF;

    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, table_name, record_id,
        action, new_state, created_at, timestamp
    ) VALUES (
        v_store_id,
        v_actor_uid,
        'b2b_documents',
        v_doc_id::TEXT,
        'b2b_documents',
        v_doc_id::TEXT,
        'B2B_DOCUMENT_SAVED',
        jsonb_build_object('doc_type', v_doc_type, 'doc_number', v_doc_number, 'grand_total_paise', GREATEST(0, public.safe_json_bigint(p_payload->>'grand_total_paise', 0))),
        NOW(),
        NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'idempotent_replay', FALSE,
        'id', v_doc_id,
        'doc_number', v_doc_number,
        'doc_type', v_doc_type
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.save_b2b_document_atomic(JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_b2b_document_atomic(JSONB) TO authenticated;

-- -----------------------------------------------------------------------------
-- 4. Private Storage Bucket `store-assets` for Stamp & Signature (PNG/WebP <= 500KB)
-- -----------------------------------------------------------------------------
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'store-assets',
    'store-assets',
    FALSE,
    512000,
    ARRAY['image/png', 'image/webp']
)
ON CONFLICT (id) DO UPDATE SET
    public = FALSE,
    file_size_limit = 512000,
    allowed_mime_types = ARRAY['image/png', 'image/webp'];

DROP POLICY IF EXISTS "store_assets_select_policy" ON storage.objects;
DROP POLICY IF EXISTS "store_assets_insert_policy" ON storage.objects;
DROP POLICY IF EXISTS "store_assets_update_policy" ON storage.objects;
DROP POLICY IF EXISTS "store_assets_delete_policy" ON storage.objects;

CREATE POLICY "store_assets_select_policy"
ON storage.objects FOR SELECT TO authenticated
USING (
    bucket_id = 'store-assets'
    AND public.extract_shared_bills_store_id(name) IS NOT NULL
    AND public.is_store_accessible(public.extract_shared_bills_store_id(name))
);

CREATE POLICY "store_assets_insert_policy"
ON storage.objects FOR INSERT TO authenticated
WITH CHECK (
    bucket_id = 'store-assets'
    AND public.extract_shared_bills_store_id(name) IS NOT NULL
    AND public.is_store_accessible(public.extract_shared_bills_store_id(name))
    AND NOT public.has_active_readonly_support_session(public.extract_shared_bills_store_id(name))
);

CREATE POLICY "store_assets_update_policy"
ON storage.objects FOR UPDATE TO authenticated
USING (
    bucket_id = 'store-assets'
    AND public.extract_shared_bills_store_id(name) IS NOT NULL
    AND public.is_store_accessible(public.extract_shared_bills_store_id(name))
    AND NOT public.has_active_readonly_support_session(public.extract_shared_bills_store_id(name))
)
WITH CHECK (
    bucket_id = 'store-assets'
    AND public.extract_shared_bills_store_id(name) IS NOT NULL
    AND public.is_store_accessible(public.extract_shared_bills_store_id(name))
    AND NOT public.has_active_readonly_support_session(public.extract_shared_bills_store_id(name))
);

CREATE POLICY "store_assets_delete_policy"
ON storage.objects FOR DELETE TO authenticated
USING (
    bucket_id = 'store-assets'
    AND public.extract_shared_bills_store_id(name) IS NOT NULL
    AND public.is_store_accessible(public.extract_shared_bills_store_id(name))
    AND NOT public.has_active_readonly_support_session(public.extract_shared_bills_store_id(name))
);


CREATE OR REPLACE FUNCTION public.create_invoice_atomic(p_payload jsonb, p_idempotency_key uuid DEFAULT NULL::uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor_uid UUID := auth.uid();
    v_store_id UUID;
    v_track_stock BOOLEAN := TRUE;
    v_allow_negative_stock BOOLEAN := TRUE;
    v_invoice_type VARCHAR(50);
    v_pos_mode VARCHAR(20);
    v_invoice_number VARCHAR(100);
    v_invoice_date DATE;
    v_latest_tax_date DATE;
    v_pin_res JSONB;
    v_backdate_pin TEXT;
    v_has_recent_pin_override BOOLEAN := FALSE;
    v_party_id UUID;
    v_party_salesperson_id UUID;
    v_party_salesperson_name TEXT;
    v_party_default_salesman_id UUID;
    v_salesperson_id UUID := NULL;
    v_salesperson_name TEXT := NULL;
    v_payment_mode VARCHAR(50);
    v_total_paise BIGINT;
    v_raw_paid BIGINT;
    v_paid_paise BIGINT;
    v_balance_paise BIGINT;
    v_payment_status VARCHAR(20);
    v_cash_tendered_paise BIGINT;
    v_change_returned_paise BIGINT;
    v_notes TEXT;
    v_round_off_paise BIGINT := 0;
    v_invoice_id UUID;
    v_voucher_seq_type VARCHAR(50);
    v_fy VARCHAR(20);
    v_month_key TEXT;
    v_seq_period VARCHAR(20);
    v_prefix VARCHAR(20);
    v_store_inv_prefix VARCHAR(20);
    v_store_memo_prefix VARCHAR(20);
    v_seq_id UUID;
    v_next_seq INT;
    v_existing_memo_max INT := 0;
    v_padding INT := 4;
    v_raw_idemp_str TEXT;
    v_idempotency_uuid UUID := NULL;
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
    v_sum_item_taxable BIGINT := 0;
    v_sum_item_cgst BIGINT := 0;
    v_sum_item_sgst BIGINT := 0;
    v_sum_item_igst BIGINT := 0;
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
    v_transporter_name VARCHAR(150);
    v_lr_number VARCHAR(100);
    v_vehicle_number VARCHAR(100);
    v_dispatch_mode VARCHAR(50);
    v_packing_charges BIGINT := 0;
    v_handling_charges BIGINT := 0;
    v_freight_charges BIGINT := 0;
    v_freight_gst_rate NUMERIC(5, 2) := 0;
    v_freight_gst_paise BIGINT := 0;
    v_freight_cgst_paise BIGINT := 0;
    v_freight_sgst_paise BIGINT := 0;
    v_freight_igst_paise BIGINT := 0;
    v_transport_charges BIGINT := 0;
    v_transport_gst_rate NUMERIC(5, 2) := 0;
    v_transport_gst_paise BIGINT := 0;
    v_transport_cgst_paise BIGINT := 0;
    v_transport_sgst_paise BIGINT := 0;
    v_transport_igst_paise BIGINT := 0;
    v_addl_disc_type VARCHAR(20);
    v_addl_disc_val NUMERIC := 0;
    v_addl_disc_paise BIGINT := 0;
    v_salesman_id UUID := NULL;
    v_warehouse_id UUID := NULL;
    v_sales_order_id UUID := NULL;
    v_source_b2b_doc_id UUID := NULL;
    v_b2b_doc RECORD;
    v_bill_to_address TEXT;
    v_ship_to_address TEXT;
    v_eway_bill_no TEXT;
    v_terms_conditions TEXT;
    v_show_stamp_signature BOOLEAN := TRUE;
    v_customer_po_no TEXT;
    v_customer_po_date DATE;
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
    v_item_tax_rate NUMERIC := 0;
    v_default_uom_id UUID;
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
    v_lock_rec RECORD;
    v_req_rec RECORD;
    v_ledger_diff BIGINT := 0;
    v_gross_payable BIGINT := 0;
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    IF v_store_id IS NULL THEN
        RAISE EXCEPTION 'Missing store_id in payload.';
    END IF;

    v_invoice_type := COALESCE(p_payload->>'invoice_type', 'KACCHA_ESTIMATE');
    PERFORM public.assert_store_access(
        v_store_id,
        CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'invoices.issue' ELSE 'vouchers.create' END,
        CASE WHEN v_invoice_type = 'KACCHA_ESTIMATE' THEN 'estimate_memo_mode' ELSE NULL END,
        TRUE
    );

    -- Idempotency replay protection (safe after store membership assertion)
    v_raw_idemp_str := NULLIF(TRIM(COALESCE(p_payload->>'idempotency_key', '')), '');
    IF p_idempotency_key IS NOT NULL THEN
        v_idempotency_uuid := p_idempotency_key;
    ELSIF v_raw_idemp_str ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_idempotency_uuid := v_raw_idemp_str::UUID;
    END IF;

    v_client_bill_id := NULLIF(TRIM(COALESCE(p_payload->>'client_bill_id', '')), '');

    IF v_idempotency_uuid IS NOT NULL OR v_client_bill_id IS NOT NULL THEN
        SELECT
            id, invoice_number, invoice_type, payment_status,
            COALESCE(grand_total_paise, total_paise, 0) AS total_val,
            COALESCE(paid_amount_paise, 0) AS paid_val,
            COALESCE(balance_amount_paise, 0) AS balance_val
        INTO v_existing_inv
        FROM public.invoices
        WHERE store_id = v_store_id
          AND (
              (v_idempotency_uuid IS NOT NULL AND idempotency_key = v_idempotency_uuid)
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

    IF v_invoice_type = 'KACCHA_ESTIMATE' THEN
        PERFORM public.check_store_license_and_module(v_store_id, 'estimate_memos');
    ELSE
        PERFORM public.check_store_license_and_module(v_store_id, 'tax_invoices');
    END IF;

    v_invoice_date := COALESCE((p_payload->>'invoice_date')::DATE, CURRENT_DATE);
    PERFORM public.check_financial_year_lock(v_store_id, v_invoice_date);

    v_fy := public.get_financial_year(v_invoice_date);
    v_month_key := public.voucher_month_key(v_invoice_date);

    -- Statutory Tax Invoice Sequence-Date Inversion Guard
    IF v_invoice_type = 'PAKKA_GST' THEN
        SELECT MAX(invoice_date)
        INTO v_latest_tax_date
        FROM public.invoices
        WHERE store_id = v_store_id
          AND invoice_type = 'PAKKA_GST'
          AND COALESCE(status, 'ACTIVE') = 'ACTIVE'
          AND public.get_financial_year(invoice_date) = v_fy;

        IF v_latest_tax_date IS NOT NULL AND v_invoice_date < v_latest_tax_date THEN
            v_backdate_pin := NULLIF(TRIM(COALESCE(p_payload->>'approval_pin', '')), '');
            IF v_backdate_pin IS NOT NULL THEN
                v_pin_res := public.verify_approval_pin(v_store_id, v_backdate_pin, 'TAX_INVOICE_BACKDATE', 'BACKDATE_' || v_invoice_date::TEXT);
                IF COALESCE((v_pin_res->>'success')::BOOLEAN, FALSE) IS NOT TRUE THEN
                    RAISE EXCEPTION 'TAX_INVOICE_BACKDATE_REQUIRES_PIN: %', COALESCE(v_pin_res->>'message', 'Invalid Approval PIN for backdated Tax Invoice.');
                END IF;
            ELSE
                SELECT EXISTS (
                    SELECT 1 FROM public.audit_logs
                    WHERE store_id = v_store_id
                      AND user_id = v_actor_uid
                      AND action = 'PIN_OVERRIDE'
                      AND (new_state->>'action_type') = 'TAX_INVOICE_BACKDATE'
                      AND COALESCE(timestamp, created_at) > NOW() - INTERVAL '3 minutes'
                ) INTO v_has_recent_pin_override;

                IF NOT v_has_recent_pin_override THEN
                    RAISE EXCEPTION 'TAX_INVOICE_BACKDATE_REQUIRES_PIN: Backdating a Tax Invoice earlier than latest issued Tax Invoice date (%) requires Approval PIN verification.', v_latest_tax_date;
                END IF;
            END IF;
        END IF;
    END IF;

    v_pos_mode := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'pos_mode', '')), ''), 'RETAIL');
    v_payment_mode := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'payment_mode', '')), ''), 'CREDIT');
    v_client_ref := NULLIF(TRIM(COALESCE(p_payload->>'client_ref', p_payload->>'invoice_number', '')), '');

    IF p_payload->>'party_id' IS NOT NULL AND (p_payload->>'party_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_party_id := (p_payload->>'party_id')::UUID;
        IF NOT EXISTS (SELECT 1 FROM public.parties WHERE id = v_party_id AND store_id = v_store_id) THEN
            RAISE EXCEPTION 'IDOR_BLOCKED: Party % does not belong to store %.', v_party_id, v_store_id;
        END IF;
    END IF;

    IF v_party_id IS NULL THEN
        SELECT id INTO v_party_id FROM public.parties WHERE store_id = v_store_id AND code = 'CASH-COUNTER' LIMIT 1;
        IF v_party_id IS NULL THEN
            INSERT INTO public.parties (store_id, code, name, trade_name, party_type, is_active, area_name)
            VALUES (v_store_id, 'CASH-COUNTER', 'Counter Cash Customer', 'Counter Cash Customer', 'CUSTOMER', TRUE, 'Counter Area')
            ON CONFLICT (store_id, code) DO UPDATE SET is_active = TRUE
            RETURNING id INTO v_party_id;
        END IF;
    END IF;

    SELECT
        state_code,
        NULLIF(TRIM(invoice_prefix), ''),
        NULLIF(TRIM(memo_prefix), ''),
        COALESCE(track_stock, TRUE),
        COALESCE(allow_negative_stock, TRUE)
    INTO v_store_state, v_store_inv_prefix, v_store_memo_prefix, v_track_stock, v_allow_negative_stock
    FROM public.stores WHERE id = v_store_id;

    SELECT state_code, salesperson_id, NULLIF(TRIM(salesperson_name), ''), default_salesman_id
    INTO v_party_state, v_party_salesperson_id, v_party_salesperson_name, v_party_default_salesman_id
    FROM public.parties
    WHERE id = v_party_id AND store_id = v_store_id;

    IF v_store_state IS NOT NULL AND v_party_state IS NOT NULL AND v_store_state <> v_party_state THEN
        v_is_interstate := TRUE;
    END IF;

    v_notes := p_payload->>'notes';
    v_packed_by := NULLIF(TRIM(COALESCE(p_payload->>'packed_by', '')), '');
    v_transporter_name := NULLIF(TRIM(COALESCE(p_payload->>'transport_name', p_payload->>'transporter_name', '')), '');
    v_lr_number := p_payload->>'lr_number';
    v_vehicle_number := p_payload->>'vehicle_number';
    v_dispatch_mode := COALESCE(p_payload->>'dispatch_mode', 'ROAD');
    v_packing_charges := GREATEST(0, public.safe_json_bigint(p_payload->>'packing_charges_paise', 0));
    v_handling_charges := GREATEST(0, public.safe_json_bigint(p_payload->>'handling_charges_paise', 0));
    v_freight_charges := GREATEST(0, public.safe_json_bigint(p_payload->>'freight_charges_paise', 0));
    v_transport_charges := GREATEST(0, public.safe_json_bigint(p_payload->>'transport_charges_paise', 0));
    v_addl_disc_type := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'additional_discount_type', p_payload->>'invoice_discount_type', '')), ''), 'PERCENT');
    v_addl_disc_val := GREATEST(0, public.safe_json_numeric(COALESCE(p_payload->>'additional_discount_value', p_payload->>'invoice_discount_value'), 0));
    v_addl_disc_paise := GREATEST(0, public.safe_json_bigint(COALESCE(p_payload->>'additional_discount_paise', p_payload->>'invoice_discount_paise'), 0));

    IF p_payload->>'salesperson_id' IS NOT NULL AND (p_payload->>'salesperson_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_salesperson_id := (p_payload->>'salesperson_id')::UUID;
    ELSIF p_payload->>'salesman_id' IS NOT NULL AND (p_payload->>'salesman_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_salesperson_id := (p_payload->>'salesman_id')::UUID;
    ELSE
        v_salesperson_id := COALESCE(v_party_salesperson_id, v_party_default_salesman_id, v_actor_uid);
    END IF;

    IF v_salesperson_id IS NOT NULL AND EXISTS (SELECT 1 FROM public.salesmen WHERE id = v_salesperson_id AND store_id = v_store_id) THEN
        v_salesman_id := v_salesperson_id;
    ELSIF p_payload->>'salesman_id' IS NOT NULL AND (p_payload->>'salesman_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        IF EXISTS (SELECT 1 FROM public.salesmen WHERE id = (p_payload->>'salesman_id')::UUID AND store_id = v_store_id) THEN
            v_salesman_id := (p_payload->>'salesman_id')::UUID;
        END IF;
    END IF;

    v_salesperson_name := NULLIF(TRIM(COALESCE(p_payload->>'salesperson_name', '')), '');
    IF v_salesperson_name IS NULL AND v_salesperson_id IS NOT NULL THEN
        SELECT COALESCE(
            (SELECT NULLIF(TRIM(sm.name), '') FROM public.salesmen sm WHERE sm.id = v_salesperson_id LIMIT 1),
            CASE WHEN v_salesperson_id = v_party_salesperson_id THEN v_party_salesperson_name ELSE NULL END,
            (SELECT NULLIF(TRIM(st.name), '') FROM public.staff_members st WHERE (st.id = v_salesperson_id OR st.user_id = v_salesperson_id) AND st.store_id = v_store_id LIMIT 1),
            (SELECT COALESCE(NULLIF(TRIM(pr.full_name), ''), pr.email) FROM public.profiles pr WHERE pr.id = v_salesperson_id LIMIT 1)
        ) INTO v_salesperson_name;
    END IF;
    IF v_salesperson_name IS NULL THEN
        v_salesperson_name := v_party_salesperson_name;
    END IF;

    IF p_payload->>'warehouse_id' IS NOT NULL AND (p_payload->>'warehouse_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_warehouse_id := (p_payload->>'warehouse_id')::UUID;
    END IF;
    IF p_payload->>'sales_order_id' IS NOT NULL AND (p_payload->>'sales_order_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_sales_order_id := (p_payload->>'sales_order_id')::UUID;
    END IF;

    IF v_invoice_type = 'PAKKA_GST' THEN
        v_voucher_seq_type := 'TAX_INVOICE';
        v_seq_period := v_fy;
        v_prefix := COALESCE(v_store_inv_prefix, 'INV');

        INSERT INTO public.voucher_sequences (
            store_id, financial_year, voucher_type, prefix, last_seq, next_number, padding
        ) VALUES (
            v_store_id, v_seq_period, v_voucher_seq_type, v_prefix, 1, 2, 4
        )
        ON CONFLICT (store_id, financial_year, voucher_type) DO UPDATE SET
            prefix = COALESCE(NULLIF(TRIM(EXCLUDED.prefix), ''), public.voucher_sequences.prefix),
            last_seq = GREATEST(COALESCE(public.voucher_sequences.last_seq, 0), COALESCE(public.voucher_sequences.next_number, 1) - 1) + 1,
            next_number = GREATEST(COALESCE(public.voucher_sequences.last_seq, 0), COALESCE(public.voucher_sequences.next_number, 1) - 1) + 2,
            updated_at = NOW()
        RETURNING
            id,
            last_seq,
            COALESCE(padding, 4),
            COALESCE(NULLIF(TRIM(prefix), ''), v_prefix)
        INTO v_seq_id, v_next_seq, v_padding, v_prefix;

        v_invoice_number := v_prefix || '/' || v_fy || '/' || LPAD(v_next_seq::TEXT, v_padding, '0');
        WHILE EXISTS (
            SELECT 1 FROM public.invoices
            WHERE store_id = v_store_id
              AND invoice_type = 'PAKKA_GST'
              AND invoice_number = v_invoice_number
        ) LOOP
            v_next_seq := v_next_seq + 1;
            v_invoice_number := v_prefix || '/' || v_fy || '/' || LPAD(v_next_seq::TEXT, v_padding, '0');
            UPDATE public.voucher_sequences
            SET last_seq = v_next_seq,
                next_number = v_next_seq + 1,
                updated_at = NOW()
            WHERE id = v_seq_id;
        END LOOP;
    ELSE
        v_voucher_seq_type := 'ESTIMATE_MEMO';
        v_seq_period := 'MEMO-' || v_month_key;
        v_prefix := '';

        SELECT COALESCE(MAX(invoice_number::INT), 0)
        INTO v_existing_memo_max
        FROM public.invoices
        WHERE store_id = v_store_id
          AND invoice_type = 'KACCHA_ESTIMATE'
          AND public.voucher_month_key(invoice_date) = v_month_key
          AND invoice_number ~ '^[0-9]+$'
          AND LENGTH(invoice_number) <= 9;

        INSERT INTO public.voucher_sequences (
            store_id, financial_year, voucher_type, prefix, last_seq, next_number, padding
        ) VALUES (
            v_store_id, v_seq_period, v_voucher_seq_type, '', v_existing_memo_max + 1, v_existing_memo_max + 2, 1
        )
        ON CONFLICT (store_id, financial_year, voucher_type) DO UPDATE SET
            prefix = '',
            last_seq = GREATEST(COALESCE(public.voucher_sequences.last_seq, 0), COALESCE(public.voucher_sequences.next_number, 1) - 1, v_existing_memo_max) + 1,
            next_number = GREATEST(COALESCE(public.voucher_sequences.last_seq, 0), COALESCE(public.voucher_sequences.next_number, 1) - 1, v_existing_memo_max) + 2,
            updated_at = NOW()
        RETURNING id, last_seq
        INTO v_seq_id, v_next_seq;

        v_invoice_number := v_next_seq::TEXT;
        WHILE EXISTS (
            SELECT 1 FROM public.invoices
            WHERE store_id = v_store_id
              AND invoice_type = 'KACCHA_ESTIMATE'
              AND public.voucher_month_key(invoice_date) = v_month_key
              AND invoice_number = v_invoice_number
        ) LOOP
            v_next_seq := v_next_seq + 1;
            v_invoice_number := v_next_seq::TEXT;
            UPDATE public.voucher_sequences
            SET last_seq = v_next_seq,
                next_number = v_next_seq + 1,
                updated_at = NOW()
            WHERE id = v_seq_id;
        END LOOP;
    END IF;

    v_items := p_payload->'items';
    IF v_track_stock AND v_items IS NOT NULL AND jsonb_array_length(v_items) > 0 THEN
        FOR v_lock_rec IN
            SELECT DISTINCT (el->>'size_id')::UUID AS id
            FROM jsonb_array_elements(v_items) AS el
            WHERE (el->>'size_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
            ORDER BY id ASC
        LOOP
            PERFORM 1 FROM public.product_sizes WHERE id = v_lock_rec.id FOR UPDATE;
        END LOOP;

        FOR v_lock_rec IN
            SELECT DISTINCT (el->>'variant_id')::UUID AS id
            FROM jsonb_array_elements(v_items) AS el
            WHERE (el->>'variant_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
            ORDER BY id ASC
        LOOP
            PERFORM 1 FROM public.product_variants WHERE id = v_lock_rec.id FOR UPDATE;
        END LOOP;

        FOR v_req_rec IN
            SELECT
                (el->>'product_id')::UUID AS id,
                SUM(
                    public.safe_json_numeric(COALESCE(el->>'quantity_billed', el->>'quantity', el->>'qty'), 1)
                    * public.safe_json_numeric(el->>'conversion_multiplier', 1.0)
                ) AS total_req_qty
            FROM jsonb_array_elements(v_items) AS el
            WHERE (el->>'product_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
            GROUP BY (el->>'product_id')::UUID
            ORDER BY id ASC
        LOOP
            SELECT p.store_id, p.name, COALESCE(p.current_stock_base_qty, 0) AS avail
            INTO v_lock_rec
            FROM public.products p
            WHERE p.id = v_req_rec.id
            FOR UPDATE;

            IF FOUND THEN
                IF v_lock_rec.store_id <> v_store_id THEN
                    RAISE EXCEPTION 'IDOR_BLOCKED: Product % belongs to another store.', v_req_rec.id;
                END IF;
                IF NOT v_allow_negative_stock AND v_lock_rec.avail < v_req_rec.total_req_qty THEN
                    RAISE EXCEPTION 'INSUFFICIENT_STOCK: Item "%" has only % in stock (requested %).',
                        v_lock_rec.name, v_lock_rec.avail, v_req_rec.total_req_qty;
                END IF;
            END IF;
        END LOOP;

        IF NOT v_allow_negative_stock THEN
            FOR v_req_rec IN
                SELECT
                    (el->>'size_id')::UUID AS id,
                    SUM(
                        public.safe_json_numeric(COALESCE(el->>'quantity_billed', el->>'quantity', el->>'qty'), 1)
                        * public.safe_json_numeric(el->>'conversion_multiplier', 1.0)
                    ) AS total_req_qty
                FROM jsonb_array_elements(v_items) AS el
                WHERE (el->>'size_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                GROUP BY (el->>'size_id')::UUID
                ORDER BY id ASC
            LOOP
                SELECT ps.store_id, COALESCE(ps.variant_type || ' ' || ps.size, ps.size, 'Variant') AS vlabel, COALESCE(ps.current_stock_base_qty, 0) AS avail
                INTO v_lock_rec
                FROM public.product_sizes ps
                WHERE ps.id = v_req_rec.id;

                IF FOUND AND v_lock_rec.store_id = v_store_id AND v_lock_rec.avail < v_req_rec.total_req_qty THEN
                    RAISE EXCEPTION 'INSUFFICIENT_STOCK: Variant "%" has only % in stock (requested %).',
                        v_lock_rec.vlabel, v_lock_rec.avail, v_req_rec.total_req_qty;
                END IF;
            END LOOP;
        END IF;
    END IF;

    v_subtotal_paise := GREATEST(0, public.safe_json_bigint(p_payload->>'subtotal_paise', 0));
    v_taxable_paise := GREATEST(0, public.safe_json_bigint(COALESCE(p_payload->>'taxable_paise', p_payload->>'taxable_value_paise'), 0));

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
        v_freight_gst_rate := GREATEST(0, COALESCE(public.safe_json_numeric(p_payload->>'freight_gst_percent', NULL), public.safe_json_numeric(p_payload->>'freight_gst_rate', 0)));
        v_transport_gst_rate := GREATEST(0, public.safe_json_numeric(p_payload->>'transport_gst_rate', 0));

        IF v_freight_charges > 0 AND v_freight_gst_rate > 0 THEN
            IF v_is_interstate THEN
                v_freight_igst_paise := ROUND(v_freight_charges * (v_freight_gst_rate / 100.0))::BIGINT;
                v_freight_gst_paise := v_freight_igst_paise;
            ELSE
                v_freight_cgst_paise := ROUND(v_freight_charges * (v_freight_gst_rate / 200.0))::BIGINT;
                v_freight_sgst_paise := v_freight_cgst_paise;
                v_freight_gst_paise := v_freight_cgst_paise + v_freight_sgst_paise;
            END IF;
        END IF;

        IF v_transport_charges > 0 AND v_transport_gst_rate > 0 THEN
            IF v_is_interstate THEN
                v_transport_igst_paise := ROUND(v_transport_charges * (v_transport_gst_rate / 100.0))::BIGINT;
                v_transport_gst_paise := v_transport_igst_paise;
            ELSE
                v_transport_cgst_paise := ROUND(v_transport_charges * (v_transport_gst_rate / 200.0))::BIGINT;
                v_transport_sgst_paise := v_transport_cgst_paise;
                v_transport_gst_paise := v_transport_cgst_paise + v_transport_sgst_paise;
            END IF;
        END IF;
    END IF;

    v_total_paise := GREATEST(0, public.safe_json_bigint(COALESCE(p_payload->>'grand_total_paise', p_payload->>'total_paise'), 0));
    v_round_off_paise := 0;

    IF v_items IS NOT NULL AND jsonb_array_length(v_items) > 0 THEN
        FOR v_idx IN 0..(jsonb_array_length(v_items) - 1) LOOP
            v_item := v_items->v_idx;

            IF (v_item->>'product_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                v_item_product_id := (v_item->>'product_id')::UUID;
                IF EXISTS (SELECT 1 FROM public.products WHERE id = v_item_product_id AND store_id <> v_store_id) THEN
                    RAISE EXCEPTION 'IDOR_BLOCKED: Product % belongs to another store.', v_item_product_id;
                END IF;
            ELSE
                v_item_product_id := NULL;
            END IF;

            v_item_variant_id := CASE WHEN (v_item->>'variant_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN (v_item->>'variant_id')::UUID ELSE NULL END;
            v_item_size_id := CASE WHEN (v_item->>'size_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN (v_item->>'size_id')::UUID ELSE NULL END;

            v_item_qty := GREATEST(0, public.safe_json_numeric(COALESCE(v_item->>'quantity_billed', v_item->>'quantity', v_item->>'qty'), 1));
            v_item_rate_paise := GREATEST(0, public.safe_json_bigint(COALESCE(v_item->>'unit_rate_paise', v_item->>'rate_paise', v_item->>'taxable_rate_paise'), 0));
            v_item_total_paise := GREATEST(0, public.safe_json_bigint(COALESCE(v_item->>'total_item_paise', v_item->>'line_total_paise', v_item->>'total_paise'), ROUND(v_item_qty * v_item_rate_paise)::BIGINT));
            v_item_taxable_paise := GREATEST(0, public.safe_json_bigint(COALESCE(v_item->>'taxable_value_paise', v_item->>'taxable_paise'), v_item_total_paise));

            v_var_gst := NULL; v_size_gst := NULL; v_prod_gst := NULL;
            IF v_item_variant_id IS NOT NULL THEN
                SELECT gst_rate INTO v_var_gst FROM public.product_variants WHERE id = v_item_variant_id AND store_id = v_store_id;
            END IF;
            IF v_item_size_id IS NOT NULL THEN
                SELECT gst_rate INTO v_size_gst FROM public.product_sizes WHERE id = v_item_size_id AND store_id = v_store_id;
            END IF;
            IF v_item_product_id IS NOT NULL THEN
                SELECT gst_rate INTO v_prod_gst FROM public.products WHERE id = v_item_product_id AND store_id = v_store_id;
            END IF;

            IF v_invoice_type <> 'PAKKA_GST' THEN
                v_item_taxable_paise := v_item_total_paise;
                v_item_cgst_paise := 0; v_item_sgst_paise := 0; v_item_igst_paise := 0;
            ELSE
                v_item_tax_rate := GREATEST(0, COALESCE(NULLIF(public.safe_json_numeric(COALESCE(v_item->>'gst_rate', v_item->>'tax_rate'), -1), -1), v_var_gst, v_size_gst, v_prod_gst, 0));
                IF v_item_tax_rate > 0 AND v_item_taxable_paise > 0 THEN
                    IF v_is_interstate THEN
                        v_item_igst_paise := ROUND(v_item_taxable_paise * (v_item_tax_rate / 100.0))::BIGINT;
                        v_item_cgst_paise := 0; v_item_sgst_paise := 0;
                    ELSE
                        v_item_cgst_paise := ROUND(v_item_taxable_paise * (v_item_tax_rate / 200.0))::BIGINT;
                        v_item_sgst_paise := v_item_cgst_paise; v_item_igst_paise := 0;
                    END IF;
                ELSE
                    v_item_cgst_paise := 0; v_item_sgst_paise := 0; v_item_igst_paise := 0;
                END IF;
            END IF;

            v_sum_item_taxable := v_sum_item_taxable + v_item_taxable_paise;
            v_sum_item_cgst := v_sum_item_cgst + v_item_cgst_paise;
            v_sum_item_sgst := v_sum_item_sgst + v_item_sgst_paise;
            v_sum_item_igst := v_sum_item_igst + v_item_igst_paise;
        END LOOP;
    END IF;

    v_round_off_paise := 0;
    IF v_invoice_type = 'PAKKA_GST' THEN
        IF v_sum_item_taxable > 0 THEN
            v_taxable_paise := v_sum_item_taxable;
        END IF;
        IF v_is_interstate THEN
            v_cgst_paise := 0;
            v_sgst_paise := 0;
            v_igst_paise := v_sum_item_igst + v_freight_igst_paise + v_transport_igst_paise;
        ELSE
            v_cgst_paise := v_sum_item_cgst + v_freight_cgst_paise + v_transport_cgst_paise;
            v_sgst_paise := v_sum_item_sgst + v_freight_sgst_paise + v_transport_sgst_paise;
            v_igst_paise := 0;
        END IF;
        v_tax_paise := v_cgst_paise + v_sgst_paise + v_igst_paise;

        IF v_sum_item_taxable > 0 THEN
            v_gross_payable := v_taxable_paise + v_packing_charges + v_handling_charges + v_freight_charges + v_transport_charges + v_tax_paise;
            v_total_paise := v_gross_payable;
        END IF;
    ELSE
        v_cgst_paise := 0;
        v_sgst_paise := 0;
        v_igst_paise := 0;
        v_tax_paise := 0;
        IF v_sum_item_taxable > 0 THEN
            v_gross_payable := GREATEST(0, v_sum_item_taxable - v_addl_disc_paise) + v_packing_charges + v_handling_charges + v_freight_charges + v_transport_charges;
            v_total_paise := v_gross_payable;
        END IF;
    END IF;

    v_raw_paid := GREATEST(0, public.safe_json_bigint(COALESCE(p_payload->>'paid_amount_paise', p_payload->>'amount_received_paise', p_payload->>'paid_paise'), 0));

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
        v_cash_tendered_paise := GREATEST(0, public.safe_json_bigint(p_payload->>'cash_tendered_paise', v_paid_paise));
        v_change_returned_paise := GREATEST(0, v_cash_tendered_paise - v_total_paise);
    END IF;

    v_bill_to_address := NULLIF(btrim(p_payload->>'bill_to_address'), '');
    v_ship_to_address := NULLIF(btrim(p_payload->>'ship_to_address'), '');
    v_eway_bill_no := NULLIF(btrim(COALESCE(p_payload->>'eway_bill_no', p_payload->>'eway_bill_number')), '');
    v_terms_conditions := NULLIF(btrim(p_payload->>'terms_conditions'), '');
    v_show_stamp_signature := COALESCE((p_payload->>'show_stamp_signature')::boolean, TRUE);
    v_customer_po_no := NULLIF(btrim(p_payload->>'customer_po_no'), '');
    v_customer_po_date := NULLIF(btrim(p_payload->>'customer_po_date'), '')::DATE;
    IF COALESCE(p_payload->>'source_b2b_document_id', '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        v_source_b2b_doc_id := (p_payload->>'source_b2b_document_id')::UUID;
        IF v_invoice_type <> 'PAKKA_GST' THEN
            RAISE EXCEPTION 'Only Tax Invoices can convert a B2B document.';
        END IF;
        SELECT id, doc_type, doc_number, is_converted INTO v_b2b_doc
        FROM public.b2b_documents
        WHERE id = v_source_b2b_doc_id AND store_id = v_store_id
        FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Source B2B document % not found.', v_source_b2b_doc_id;
        END IF;
        IF COALESCE(v_b2b_doc.is_converted, FALSE) THEN
            RAISE EXCEPTION 'B2B document % is already converted to a Tax Invoice.', v_b2b_doc.doc_number;
        END IF;
        IF v_b2b_doc.doc_type NOT IN ('QUOTATION','PROFORMA_INVOICE','CUSTOMER_PO') THEN
            RAISE EXCEPTION 'Document type % cannot be converted to a Tax Invoice.', v_b2b_doc.doc_type;
        END IF;
    END IF;

    INSERT INTO public.invoices (
        id, store_id, invoice_type, pos_mode, invoice_number, invoice_date,
        party_id, payment_mode, payment_status, total_paise, grand_total_paise,
        paid_amount_paise, balance_amount_paise,
        subtotal_paise, taxable_paise, taxable_value_paise, discount_paise,
        invoice_discount_type, invoice_discount_value, invoice_discount_paise,
        additional_discount_type, additional_discount_value, additional_discount_paise,
        cgst_paise, sgst_paise, igst_paise, tax_paise, round_off_paise,
        cash_tendered_paise, change_returned_paise,
        notes, client_ref, idempotency_key, client_bill_id,
        packed_by, transporter_name, transport_name, lr_number, vehicle_number, dispatch_mode,
        packing_charges_paise, handling_charges_paise, freight_charges_paise, freight_gst_rate, freight_gst_percent, freight_gst_paise,
        bill_to_address, ship_to_address, eway_bill_no, terms_conditions, show_stamp_signature, customer_po_no, customer_po_date, source_b2b_document_id,
        transport_charges_paise, transport_gst_rate, transport_gst_paise,
        salesman_id, salesperson_id, salesperson_name,
        warehouse_id, sales_order_id, created_by, status, is_converted, created_at, updated_at
    ) VALUES (
        gen_random_uuid(), v_store_id, v_invoice_type, v_pos_mode, v_invoice_number, v_invoice_date,
        v_party_id, v_payment_mode, v_payment_status, v_total_paise, v_total_paise,
        v_paid_paise, v_balance_paise,
        v_subtotal_paise, v_taxable_paise, v_taxable_paise, v_addl_disc_paise,
        v_addl_disc_type, v_addl_disc_val, v_addl_disc_paise,
        v_addl_disc_type, v_addl_disc_val, v_addl_disc_paise,
        v_cgst_paise, v_sgst_paise, v_igst_paise, v_tax_paise, 0,
        v_cash_tendered_paise, v_change_returned_paise,
        v_notes, v_client_ref, v_idempotency_uuid, v_client_bill_id,
        v_packed_by, v_transporter_name, v_transporter_name, v_lr_number, v_vehicle_number, v_dispatch_mode,
        v_packing_charges, v_handling_charges, v_freight_charges, v_freight_gst_rate, v_freight_gst_rate, v_freight_gst_paise,
        v_bill_to_address, v_ship_to_address, v_eway_bill_no, v_terms_conditions, v_show_stamp_signature, v_customer_po_no, v_customer_po_date, v_source_b2b_doc_id,
        v_transport_charges, v_transport_gst_rate, v_transport_gst_paise,
        v_salesman_id, v_salesperson_id, v_salesperson_name,
        v_warehouse_id, v_sales_order_id, v_actor_uid, 'ACTIVE', FALSE, NOW(), NOW()
    ) RETURNING id INTO v_invoice_id;

    IF v_items IS NOT NULL AND jsonb_array_length(v_items) > 0 THEN
        FOR v_idx IN 0..(jsonb_array_length(v_items) - 1) LOOP
            v_item := v_items->v_idx;

            IF (v_item->>'product_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                v_item_product_id := (v_item->>'product_id')::UUID;
                IF EXISTS (SELECT 1 FROM public.products WHERE id = v_item_product_id AND store_id <> v_store_id) THEN
                    RAISE EXCEPTION 'IDOR_BLOCKED: Product % belongs to another store.', v_item_product_id;
                END IF;
            ELSE
                v_item_product_id := gen_random_uuid();
            END IF;

            v_item_variant_id := NULL;
            IF (v_item->>'variant_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                v_item_variant_id := (v_item->>'variant_id')::UUID;
                IF EXISTS (SELECT 1 FROM public.product_variants WHERE id = v_item_variant_id AND store_id <> v_store_id) THEN
                    RAISE EXCEPTION 'IDOR_BLOCKED: Variant % belongs to another store.', v_item_variant_id;
                END IF;
            END IF;

            v_item_size_id := NULL;
            IF (v_item->>'size_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                v_item_size_id := (v_item->>'size_id')::UUID;
                IF EXISTS (SELECT 1 FROM public.product_sizes WHERE id = v_item_size_id AND store_id <> v_store_id) THEN
                    RAISE EXCEPTION 'IDOR_BLOCKED: Size % belongs to another store.', v_item_size_id;
                END IF;
            END IF;

            SELECT id INTO v_default_uom_id FROM public.units_of_measure WHERE id = 'e0000000-0000-0000-0000-000000000001'::UUID LIMIT 1;
            IF v_default_uom_id IS NULL THEN
                SELECT id INTO v_default_uom_id FROM public.units_of_measure ORDER BY CASE WHEN UPPER(code) = 'PCS' THEN 0 ELSE 1 END, id ASC LIMIT 1;
            END IF;
            v_item_uom_id := v_default_uom_id;
            IF (v_item->>'uom_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                IF EXISTS (SELECT 1 FROM public.units_of_measure WHERE id = (v_item->>'uom_id')::UUID) THEN
                    v_item_uom_id := (v_item->>'uom_id')::UUID;
                END IF;
            END IF;

            v_item_qty := GREATEST(0, public.safe_json_numeric(COALESCE(v_item->>'quantity_billed', v_item->>'quantity', v_item->>'qty'), 1));
            v_item_multiplier := GREATEST(0.0001, public.safe_json_numeric(v_item->>'conversion_multiplier', 1.0));
            v_item_base_qty := v_item_qty * v_item_multiplier;
            v_item_rate_paise := GREATEST(0, public.safe_json_bigint(COALESCE(v_item->>'unit_rate_paise', v_item->>'rate_paise', v_item->>'taxable_rate_paise'), 0));
            v_item_total_paise := GREATEST(0, public.safe_json_bigint(COALESCE(v_item->>'total_item_paise', v_item->>'line_total_paise', v_item->>'total_paise'), ROUND(v_item_qty * v_item_rate_paise)::BIGINT));
            v_item_taxable_paise := GREATEST(0, public.safe_json_bigint(COALESCE(v_item->>'taxable_value_paise', v_item->>'taxable_paise'), v_item_total_paise));
            v_item_disc_type := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'discount_type', '')), ''), 'PERCENT');
            v_item_disc_val := GREATEST(0, public.safe_json_numeric(COALESCE(v_item->>'discount_value', v_item->>'discount_percent'), 0));
            v_item_disc_amount_paise := GREATEST(0, public.safe_json_bigint(COALESCE(v_item->>'discount_amount_paise', v_item->>'discount_paise'), 0));
            v_item_tier_level := GREATEST(1, public.safe_json_bigint(v_item->>'tier_level', 1)::INT);
            v_item_desc := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'description', v_item->>'product_name', '')), ''), 'Billed Item');

            v_var_hsn := NULL; v_var_gst := NULL;
            v_size_hsn := NULL; v_size_gst := NULL;
            v_prod_hsn := NULL; v_prod_gst := NULL;

            IF v_item_variant_id IS NOT NULL THEN
                SELECT NULLIF(TRIM(hsn_code), ''), gst_rate INTO v_var_hsn, v_var_gst
                FROM public.product_variants WHERE id = v_item_variant_id AND store_id = v_store_id;
            END IF;

            IF v_item_size_id IS NOT NULL THEN
                SELECT NULLIF(TRIM(hsn_code), ''), gst_rate INTO v_size_hsn, v_size_gst
                FROM public.product_sizes WHERE id = v_item_size_id AND store_id = v_store_id;
            END IF;

            SELECT NULLIF(TRIM(hsn_code), ''), gst_rate INTO v_prod_hsn, v_prod_gst
            FROM public.products WHERE id = v_item_product_id AND store_id = v_store_id;

            v_item_hsn := COALESCE(v_var_hsn, v_size_hsn, NULLIF(TRIM(v_item->>'hsn_code'), ''), v_prod_hsn);

            IF v_invoice_type <> 'PAKKA_GST' THEN
                v_item_tax_rate := 0;
                v_item_cgst_paise := 0;
                v_item_sgst_paise := 0;
                v_item_igst_paise := 0;
                v_item_taxable_paise := v_item_total_paise;
            ELSE
                v_item_tax_rate := GREATEST(0, COALESCE(
                    NULLIF(public.safe_json_numeric(COALESCE(v_item->>'gst_rate', v_item->>'tax_rate'), -1), -1),
                    v_var_gst,
                    v_size_gst,
                    v_prod_gst,
                    0
                ));
                IF v_item_tax_rate > 0 AND v_item_taxable_paise > 0 THEN
                    IF v_is_interstate THEN
                        v_item_igst_paise := ROUND(v_item_taxable_paise * (v_item_tax_rate / 100.0))::BIGINT;
                        v_item_cgst_paise := 0;
                        v_item_sgst_paise := 0;
                    ELSE
                        v_item_cgst_paise := ROUND(v_item_taxable_paise * (v_item_tax_rate / 200.0))::BIGINT;
                        v_item_sgst_paise := v_item_cgst_paise;
                        v_item_igst_paise := 0;
                    END IF;
                ELSE
                    v_item_cgst_paise := 0;
                    v_item_sgst_paise := 0;
                    v_item_igst_paise := 0;
                END IF;
            END IF;

            IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_item_product_id AND store_id = v_store_id) THEN
                INSERT INTO public.products (id, store_id, name, hsn_code, gst_rate, base_uom_id, current_stock_base_qty, taxable_rate_paise, memo_rate_paise, is_active)
                VALUES (v_item_product_id, v_store_id, COALESCE(v_item_desc, 'Billed Item'), COALESCE(v_item_hsn, ''), COALESCE(v_item_tax_rate, 0), v_item_uom_id, 0, COALESCE(v_item_rate_paise, 0), COALESCE(v_item_rate_paise, 0), TRUE)
                ON CONFLICT (id) DO NOTHING;
            END IF;

            INSERT INTO public.invoice_items (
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

            IF v_track_stock THEN
                UPDATE public.products
                SET current_stock_base_qty = current_stock_base_qty - v_item_base_qty,
                    updated_at = NOW()
                WHERE id = v_item_product_id AND store_id = v_store_id
                RETURNING current_stock_base_qty INTO v_new_stock;

                IF v_item_size_id IS NOT NULL THEN
                    UPDATE public.product_sizes
                    SET current_stock_base_qty = current_stock_base_qty - v_item_base_qty
                    WHERE id = v_item_size_id AND store_id = v_store_id;
                END IF;

                IF v_item_variant_id IS NOT NULL THEN
                    UPDATE public.product_variants
                    SET current_stock_base_qty = current_stock_base_qty - v_item_base_qty
                    WHERE id = v_item_variant_id AND store_id = v_store_id;
                END IF;

                INSERT INTO public.stock_movements (
                    id, store_id, product_id, variant_id, size_id, warehouse_id,
                    movement_type, reference_type, reference_id, reference_number,
                    quantity_base_units, unit_cost_paise, balance_after_base_units,
                    notes, created_by, created_at
                ) VALUES (
                    gen_random_uuid(), v_store_id, v_item_product_id, v_item_variant_id, v_item_size_id, v_warehouse_id,
                    'OUTWARD_SALE',
                    CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
                    v_invoice_id, v_invoice_number,
                    -v_item_base_qty, v_item_rate_paise, COALESCE(v_new_stock, 0),
                    'Sold on #' || v_invoice_number, v_actor_uid, NOW()
                );
            END IF;
        END LOOP;
    END IF;

    v_ledger_book := CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX' ELSE 'MEMO' END;
    v_cash_account_id := public.get_ledger_account_id(v_store_id, 'ACC-CASH');
    v_bank_account_id := public.get_ledger_account_id(v_store_id, 'ACC-BANK');
    v_debtors_account_id := public.get_ledger_account_id(v_store_id, 'ACC-DEBTORS');
    v_sales_account_id := public.get_ledger_account_id(
        v_store_id,
        CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'ACC-SALES' ELSE 'ACC-SALES-MEMO' END
    );
    IF v_debtors_account_id IS NULL OR v_sales_account_id IS NULL OR v_cash_account_id IS NULL OR v_bank_account_id IS NULL THEN
        PERFORM public.seed_store_ledger_accounts(v_store_id);
        v_cash_account_id := public.get_ledger_account_id(v_store_id, 'ACC-CASH');
        v_bank_account_id := public.get_ledger_account_id(v_store_id, 'ACC-BANK');
        v_debtors_account_id := public.get_ledger_account_id(v_store_id, 'ACC-DEBTORS');
        v_sales_account_id := public.get_ledger_account_id(
            v_store_id,
            CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'ACC-SALES' ELSE 'ACC-SALES-MEMO' END
        );
        v_cgst_account_id := public.get_ledger_account_id(v_store_id, 'ACC-CGST-OUT');
        v_sgst_account_id := public.get_ledger_account_id(v_store_id, 'ACC-SGST-OUT');
        v_igst_account_id := public.get_ledger_account_id(v_store_id, 'ACC-IGST-OUT');
        v_round_off_account_id := public.get_ledger_account_id(v_store_id, 'ACC-ROUNDOFF');
    END IF;
    v_cgst_account_id := public.get_ledger_account_id(v_store_id, 'ACC-CGST-OUT');
    v_sgst_account_id := public.get_ledger_account_id(v_store_id, 'ACC-SGST-OUT');
    v_igst_account_id := public.get_ledger_account_id(v_store_id, 'ACC-IGST-OUT');
    v_round_off_account_id := public.get_ledger_account_id(v_store_id, 'ACC-ROUNDOFF');

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise,
        narration, is_reversal, created_by, created_at
    ) VALUES (
        v_store_id, v_ledger_book, v_invoice_id, v_invoice_number,
        CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
        v_invoice_date, v_debtors_account_id, v_party_id, v_total_paise, 0,
        'Bill #' || v_invoice_number || ' (' || v_payment_status || ')', FALSE, v_actor_uid, NOW()
    );

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise,
        narration, is_reversal, created_by, created_at
    ) VALUES (
        v_store_id, v_ledger_book, v_invoice_id, v_invoice_number,
        CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
        v_invoice_date, v_sales_account_id, NULL, 0, (v_total_paise - v_tax_paise),
        'Revenue from #' || v_invoice_number, FALSE, v_actor_uid, NOW()
    );

    IF v_invoice_type = 'PAKKA_GST' AND v_tax_paise > 0 THEN
        IF v_is_interstate AND v_igst_paise > 0 THEN
            INSERT INTO public.ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise,
                narration, is_reversal, created_by, created_at
            ) VALUES (
                v_store_id, 'TAX', v_invoice_id, v_invoice_number, 'TAX_INVOICE',
                v_invoice_date, v_igst_account_id, NULL, 0, v_igst_paise,
                'IGST Output on #' || v_invoice_number, FALSE, v_actor_uid, NOW()
            );
        ELSE
            IF v_cgst_paise > 0 THEN
                INSERT INTO public.ledger_entries (
                    store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                    entry_date, account_id, party_id, debit_paise, credit_paise,
                    narration, is_reversal, created_by, created_at
                ) VALUES (
                    v_store_id, 'TAX', v_invoice_id, v_invoice_number, 'TAX_INVOICE',
                    v_invoice_date, v_cgst_account_id, NULL, 0, v_cgst_paise,
                    'CGST Output on #' || v_invoice_number, FALSE, v_actor_uid, NOW()
                );
            END IF;
            IF v_sgst_paise > 0 THEN
                INSERT INTO public.ledger_entries (
                    store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                    entry_date, account_id, party_id, debit_paise, credit_paise,
                    narration, is_reversal, created_by, created_at
                ) VALUES (
                    v_store_id, 'TAX', v_invoice_id, v_invoice_number, 'TAX_INVOICE',
                    v_invoice_date, v_sgst_account_id, NULL, 0, v_sgst_paise,
                    'SGST Output on #' || v_invoice_number, FALSE, v_actor_uid, NOW()
                );
            END IF;
        END IF;
    END IF;

    IF v_paid_paise > 0 THEN
        v_payment_number := public.get_next_voucher_number(v_store_id, 'RECEIPT', v_invoice_date);

        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise,
            narration, is_reversal, created_by, created_at
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_payment_number, 'RECEIPT',
            v_invoice_date,
            CASE WHEN v_payment_mode IN ('BANK_TRANSFER', 'BANK', 'UPI', 'CHEQUE') THEN v_bank_account_id ELSE v_cash_account_id END,
            NULL, v_paid_paise, 0,
            'Payment Received on #' || v_invoice_number || ' via ' || v_payment_mode, FALSE, v_actor_uid, NOW()
        );

        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise,
            narration, is_reversal, created_by, created_at
        ) VALUES (
            v_store_id, v_ledger_book, v_invoice_id, v_payment_number, 'RECEIPT',
            v_invoice_date, v_debtors_account_id, v_party_id,
            0, v_paid_paise,
            'Payment Receipt against #' || v_invoice_number, FALSE, v_actor_uid, NOW()
        );

        INSERT INTO public.bill_payments (
            store_id, invoice_id, party_id, payment_number,
            payment_date, amount_paise, payment_mode, reference_number,
            notes, created_by, created_at
        ) VALUES (
            v_store_id, v_invoice_id, v_party_id, v_payment_number,
            v_invoice_date, v_paid_paise, v_payment_mode, v_invoice_number,
            'POS Settlement for #' || v_invoice_number, v_actor_uid, NOW()
        ) RETURNING id INTO v_payment_id;
    END IF;

    SELECT COALESCE(SUM(debit_paise - credit_paise), 0)
    INTO v_ledger_diff
    FROM public.ledger_entries
    WHERE store_id = v_store_id AND voucher_id = v_invoice_id;

    IF v_ledger_diff <> 0 THEN
        RAISE EXCEPTION 'DOUBLE_ENTRY_IMBALANCE: Debits do not equal Credits (diff = % paise) for voucher %.',
            v_ledger_diff, v_invoice_number;
    END IF;

    IF v_source_b2b_doc_id IS NOT NULL THEN
        UPDATE public.b2b_documents
        SET is_converted = TRUE,
            converted_invoice_id = v_invoice_id,
            updated_at = NOW()
        WHERE id = v_source_b2b_doc_id AND store_id = v_store_id;

        INSERT INTO public.audit_logs (
            store_id, user_id, entity_name, entity_id, table_name, record_id,
            action, new_state, created_at, timestamp
        ) VALUES (
            v_store_id, v_actor_uid, 'b2b_documents', v_source_b2b_doc_id::TEXT,
            'b2b_documents', v_source_b2b_doc_id::TEXT, 'B2B_DOC_CONVERTED_TO_INVOICE',
            jsonb_build_object('converted_invoice_id', v_invoice_id, 'invoice_number', v_invoice_number, 'doc_number', v_b2b_doc.doc_number),
            NOW(), NOW()
        );
    END IF;

    IF v_party_id IS NOT NULL THEN
        UPDATE public.parties
        SET current_balance_paise = GREATEST(0, COALESCE(current_balance_paise, 0) + v_balance_paise),
            updated_at = NOW()
        WHERE id = v_party_id AND store_id = v_store_id;
    END IF;

    IF v_invoice_date <> CURRENT_DATE THEN
        INSERT INTO public.audit_logs (
            store_id, user_id, entity_name, entity_id, table_name, record_id,
            action, new_state, created_at, timestamp
        ) VALUES (
            v_store_id,
            v_actor_uid,
            'invoices',
            v_invoice_id::TEXT,
            'invoices',
            v_invoice_id::TEXT,
            CASE WHEN v_invoice_date < CURRENT_DATE THEN 'BACKDATED_VOUCHER_RECORDED' ELSE 'FUTURE_DATED_VOUCHER_RECORDED' END,
            jsonb_build_object(
                'is_backdated', (v_invoice_date < CURRENT_DATE),
                'voucher_date', v_invoice_date,
                'server_recorded_at', NOW(),
                'invoice_number', v_invoice_number,
                'invoice_type', v_invoice_type
            ),
            NOW(),
            NOW()
        );
    END IF;

    RETURN jsonb_build_object(
        'success', TRUE,
        'idempotent_replay', FALSE,
        'invoice_id', v_invoice_id,
        'invoice_number', v_invoice_number,
        'client_ref', v_client_ref,
        'invoice_type', v_invoice_type,
        'payment_status', v_payment_status,
        'taxable_value_paise', v_taxable_paise,
        'cgst_paise', v_cgst_paise,
        'sgst_paise', v_sgst_paise,
        'igst_paise', v_igst_paise,
        'tax_paise', v_tax_paise,
        'round_off_paise', 0,
        'grand_total_paise', v_total_paise,
        'total_paise', v_total_paise,
        'paid_amount_paise', v_paid_paise,
        'balance_due_paise', v_balance_paise,
        'balance_amount_paise', v_balance_paise,
        'packed_by', v_packed_by,
        'transport_name', v_transporter_name,
        'salesperson_id', v_salesperson_id,
        'salesperson_name', v_salesperson_name,
        'is_backdated', (v_invoice_date < CURRENT_DATE),
        'message', 'Invoice created and posted to ledger atomically.'
    );
END;
$function$
;

CREATE OR REPLACE FUNCTION public.update_invoice_atomic(p_payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
    v_actor UUID := auth.uid();
    v_store_id UUID;
    v_invoice_id UUID;
    v_inv RECORD;
    v_party_id UUID;
    v_invoice_date DATE;
    v_invoice_type VARCHAR(50);
    v_payment_mode VARCHAR(50);
    v_track_stock BOOLEAN := TRUE;
    v_allow_negative_stock BOOLEAN := TRUE;
    v_store_state VARCHAR(100);
    v_party_state VARCHAR(100);
    v_is_interstate BOOLEAN := FALSE;
    v_packed_by TEXT;
    v_transporter_name TEXT;
    v_lr_number TEXT;
    v_vehicle_number TEXT;
    v_dispatch_mode VARCHAR(50);
    v_notes TEXT;
    v_addl_disc_type VARCHAR(20);
    v_addl_disc_val NUMERIC := 0;
    v_addl_disc_paise BIGINT := 0;
    v_packing_charges BIGINT := 0;
    v_handling_charges BIGINT := 0;
    v_freight_charges BIGINT := 0;
    v_freight_gst_rate NUMERIC(5,2) := 0;
    v_freight_gst_paise BIGINT := 0;
    v_freight_cgst_paise BIGINT := 0;
    v_freight_sgst_paise BIGINT := 0;
    v_freight_igst_paise BIGINT := 0;
    v_transport_charges BIGINT := 0;
    v_transport_gst_rate NUMERIC(5,2) := 0;
    v_transport_gst_paise BIGINT := 0;
    v_transport_cgst_paise BIGINT := 0;
    v_transport_sgst_paise BIGINT := 0;
    v_transport_igst_paise BIGINT := 0;
    v_items JSONB;
    v_item JSONB;
    v_idx INT;
    v_subtotal_paise BIGINT := 0;
    v_sum_item_taxable BIGINT := 0;
    v_sum_item_cgst BIGINT := 0;
    v_sum_item_sgst BIGINT := 0;
    v_sum_item_igst BIGINT := 0;
    v_taxable_paise BIGINT := 0;
    v_cgst_paise BIGINT := 0;
    v_sgst_paise BIGINT := 0;
    v_igst_paise BIGINT := 0;
    v_tax_paise BIGINT := 0;
    v_new_total_paise BIGINT := 0;
    v_gross_payable BIGINT := 0;
    v_alloc_settled_paise BIGINT := 0;
    v_settled_paise BIGINT := 0;
    v_new_balance_paise BIGINT := 0;
    v_old_balance_paise BIGINT := 0;
    v_new_payment_status VARCHAR(20);
    v_item_product_id UUID;
    v_item_variant_id UUID;
    v_item_size_id UUID;
    v_item_uom_id UUID;
    v_item_qty NUMERIC;
    v_item_multiplier NUMERIC;
    v_item_base_qty NUMERIC;
    v_item_rate_paise BIGINT;
    v_item_total_paise BIGINT;
    v_item_taxable_paise BIGINT;
    v_item_tax_rate NUMERIC;
    v_item_cgst_paise BIGINT;
    v_item_sgst_paise BIGINT;
    v_item_igst_paise BIGINT;
    v_item_disc_type VARCHAR(20);
    v_item_disc_val NUMERIC;
    v_item_disc_amount_paise BIGINT;
    v_item_desc TEXT;
    v_item_hsn VARCHAR(50);
    v_var_hsn TEXT;
    v_var_gst NUMERIC;
    v_size_hsn TEXT;
    v_size_gst NUMERIC;
    v_prod_hsn TEXT;
    v_prod_gst NUMERIC;
    v_delta_rec RECORD;
    v_lock_rec RECORD;
    v_curr_stock NUMERIC := 0;
    v_old_book VARCHAR(20);
    v_new_book VARCHAR(20);
    v_debtors_acc UUID;
    v_old_sales_acc UUID;
    v_new_sales_acc UUID;
    v_cgst_acc UUID;
    v_sgst_acc UUID;
    v_igst_acc UUID;
    v_round_off_acc UUID;
    v_mod_token TEXT;
    v_rev_vno TEXT;
    v_upd_vno TEXT;
    v_old_round_off BIGINT := 0;
    v_old_tax_paise BIGINT := 0;
    v_ledger_diff BIGINT := 0;
    v_salesperson_id UUID := NULL;
    v_salesperson_name TEXT := NULL;
    v_party_sp_id UUID := NULL;
    v_party_sp_name TEXT := NULL;
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    v_invoice_id := (p_payload->>'invoice_id')::UUID;

    IF v_store_id IS NULL OR v_invoice_id IS NULL THEN
        RAISE EXCEPTION 'Missing store_id or invoice_id in update payload.';
    END IF;

    SELECT * INTO v_inv
    FROM public.invoices
    WHERE id = v_invoice_id AND store_id = v_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Bill not found or access denied.';
    END IF;

    v_invoice_type := COALESCE(v_inv.invoice_type, 'KACCHA_ESTIMATE');

    PERFORM public.assert_store_access(
        v_store_id,
        CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'invoices.issue' ELSE 'vouchers.edit' END,
        CASE WHEN v_invoice_type = 'KACCHA_ESTIMATE' THEN 'estimate_memo_mode' ELSE NULL END,
        TRUE
    );

    IF UPPER(COALESCE(v_inv.status, 'ACTIVE')) IN ('CANCELLED', 'VOIDED', 'DELETED')
       OR v_inv.voided_at IS NOT NULL THEN
        RAISE EXCEPTION 'Cannot modify a cancelled or deleted bill (#%).', v_inv.invoice_number;
    END IF;

    IF COALESCE(v_inv.is_converted, FALSE) = TRUE THEN
        RAISE EXCEPTION 'Cannot modify an Estimate Memo already converted to a Tax Invoice.';
    END IF;

    IF v_invoice_type = 'KACCHA_ESTIMATE' THEN
        PERFORM public.verify_memo_pin_internal(
            v_store_id,
            'modify',
            NULLIF(BTRIM(COALESCE(p_payload->>'modify_pin', '')), ''),
            NULLIF(BTRIM(COALESCE(p_payload->>'modify_pin_hash', '')), '')
        );
    END IF;

    v_invoice_date := COALESCE((p_payload->>'invoice_date')::DATE, v_inv.invoice_date, CURRENT_DATE);
    PERFORM public.check_financial_year_lock(v_store_id, v_invoice_date);

    v_items := p_payload->'items';
    IF v_items IS NULL OR jsonb_array_length(v_items) = 0 THEN
        RAISE EXCEPTION 'Bill must contain at least one item.';
    END IF;

    SELECT
        state_code,
        COALESCE(track_stock, TRUE),
        COALESCE(allow_negative_stock, TRUE)
    INTO v_store_state, v_track_stock, v_allow_negative_stock
    FROM public.stores
    WHERE id = v_store_id;

    v_party_id := COALESCE(
        CASE
            WHEN (p_payload->>'party_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
            THEN (p_payload->>'party_id')::UUID
            ELSE NULL
        END,
        v_inv.party_id
    );

    IF v_party_id IS NOT NULL THEN
        SELECT state_code, salesperson_id, NULLIF(TRIM(salesperson_name), '')
        INTO v_party_state, v_party_sp_id, v_party_sp_name
        FROM public.parties
        WHERE id = v_party_id AND store_id = v_store_id;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'IDOR_BLOCKED: Party % does not belong to store %.', v_party_id, v_store_id;
        END IF;
    END IF;

    IF v_store_state IS NOT NULL AND v_party_state IS NOT NULL AND v_store_state <> v_party_state THEN
        v_is_interstate := TRUE;
    END IF;

    v_payment_mode := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'payment_mode', '')), ''), v_inv.payment_mode, 'CREDIT');
    v_notes := COALESCE(p_payload->>'notes', v_inv.notes);
    v_packed_by := NULLIF(TRIM(COALESCE(p_payload->>'packed_by', '')), '');
    v_transporter_name := NULLIF(TRIM(COALESCE(p_payload->>'transport_name', p_payload->>'transporter_name', '')), '');
    v_lr_number := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'lr_number', '')), ''), v_inv.lr_number);
    v_vehicle_number := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'vehicle_number', '')), ''), v_inv.vehicle_number);
    v_dispatch_mode := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'dispatch_mode', '')), ''), v_inv.dispatch_mode, 'ROAD');

    v_salesperson_id := COALESCE(
        CASE WHEN (p_payload->>'salesperson_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
             THEN (p_payload->>'salesperson_id')::UUID ELSE NULL END,
        v_party_sp_id,
        v_inv.salesperson_id
    );
    v_salesperson_name := COALESCE(
        NULLIF(TRIM(COALESCE(p_payload->>'salesperson_name', '')), ''),
        v_party_sp_name,
        v_inv.salesperson_name
    );

    v_packing_charges := GREATEST(0, public.safe_json_bigint(p_payload->>'packing_charges_paise', 0));
    v_handling_charges := GREATEST(0, public.safe_json_bigint(p_payload->>'handling_charges_paise', 0));
    v_freight_charges := GREATEST(0, public.safe_json_bigint(p_payload->>'freight_charges_paise', 0));
    v_transport_charges := GREATEST(0, public.safe_json_bigint(p_payload->>'transport_charges_paise', 0));
    v_addl_disc_type := COALESCE(NULLIF(TRIM(COALESCE(p_payload->>'additional_discount_type', p_payload->>'invoice_discount_type', '')), ''), 'PERCENT');
    v_addl_disc_val := GREATEST(0, public.safe_json_numeric(COALESCE(p_payload->>'additional_discount_value', p_payload->>'invoice_discount_value'), 0));
    v_addl_disc_paise := GREATEST(0, public.safe_json_bigint(COALESCE(p_payload->>'additional_discount_paise', p_payload->>'invoice_discount_paise'), 0));

    -- Strict Tax Gate on logistics charges
    IF v_invoice_type <> 'PAKKA_GST' THEN
        v_freight_gst_rate := 0;
        v_freight_gst_paise := 0;
        v_transport_gst_rate := 0;
        v_transport_gst_paise := 0;
    ELSE
        v_freight_gst_rate := GREATEST(0, COALESCE(public.safe_json_numeric(p_payload->>'freight_gst_percent', NULL), public.safe_json_numeric(p_payload->>'freight_gst_rate', 0)));
        v_transport_gst_rate := GREATEST(0, public.safe_json_numeric(p_payload->>'transport_gst_rate', 0));

        IF v_freight_charges > 0 AND v_freight_gst_rate > 0 THEN
            IF v_is_interstate THEN
                v_freight_igst_paise := ROUND(v_freight_charges * (v_freight_gst_rate / 100.0))::BIGINT;
                v_freight_gst_paise := v_freight_igst_paise;
            ELSE
                v_freight_cgst_paise := ROUND(v_freight_charges * (v_freight_gst_rate / 200.0))::BIGINT;
                v_freight_sgst_paise := v_freight_cgst_paise;
                v_freight_gst_paise := v_freight_cgst_paise + v_freight_sgst_paise;
            END IF;
        END IF;

        IF v_transport_charges > 0 AND v_transport_gst_rate > 0 THEN
            IF v_is_interstate THEN
                v_transport_igst_paise := ROUND(v_transport_charges * (v_transport_gst_rate / 100.0))::BIGINT;
                v_transport_gst_paise := v_transport_igst_paise;
            ELSE
                v_transport_cgst_paise := ROUND(v_transport_charges * (v_transport_gst_rate / 200.0))::BIGINT;
                v_transport_sgst_paise := v_transport_cgst_paise;
                v_transport_gst_paise := v_transport_cgst_paise + v_transport_sgst_paise;
            END IF;
        END IF;
    END IF;

    -- -------------------------------------------------------------------------
    -- Exact Per-Product & Per-Variant Stock Deltas (Zero Double Deduction)
    -- delta > 0 => extra units sold (deduct delta)
    -- delta < 0 => units reduced/removed (restore ABS(delta))
    -- -------------------------------------------------------------------------
    IF v_track_stock THEN
        FOR v_delta_rec IN
            WITH old_prod AS (
                SELECT product_id, SUM(COALESCE(base_quantity_deducted, 0)) AS old_qty
                FROM public.invoice_items
                WHERE invoice_id = v_invoice_id AND product_id IS NOT NULL
                GROUP BY product_id
            ),
            new_prod AS (
                SELECT
                    (el->>'product_id')::UUID AS product_id,
                    SUM(
                        public.safe_json_numeric(COALESCE(el->>'quantity_billed', el->>'quantity', el->>'qty'), 1)
                        * public.safe_json_numeric(el->>'conversion_multiplier', 1.0)
                    ) AS new_qty
                FROM jsonb_array_elements(v_items) AS el
                WHERE (el->>'product_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                GROUP BY (el->>'product_id')::UUID
            )
            SELECT
                COALESCE(n.product_id, o.product_id) AS product_id,
                (COALESCE(n.new_qty, 0) - COALESCE(o.old_qty, 0)) AS net_delta
            FROM old_prod o
            FULL OUTER JOIN new_prod n ON n.product_id = o.product_id
            ORDER BY COALESCE(n.product_id, o.product_id) ASC
        LOOP
            SELECT p.store_id, p.name, COALESCE(p.current_stock_base_qty, 0) AS avail
            INTO v_lock_rec
            FROM public.products p
            WHERE p.id = v_delta_rec.product_id
            FOR UPDATE;

            IF NOT FOUND THEN
                CONTINUE;
            END IF;
            IF v_lock_rec.store_id <> v_store_id THEN
                RAISE EXCEPTION 'IDOR_BLOCKED: Product % belongs to another store.', v_delta_rec.product_id;
            END IF;
            IF NOT v_allow_negative_stock AND v_delta_rec.net_delta > 0 AND v_lock_rec.avail < v_delta_rec.net_delta THEN
                RAISE EXCEPTION 'INSUFFICIENT_STOCK: Item "%" has only % available in stock (additional needed %).',
                    v_lock_rec.name, v_lock_rec.avail, v_delta_rec.net_delta;
            END IF;

            IF v_delta_rec.net_delta <> 0 THEN
                UPDATE public.products
                SET current_stock_base_qty = current_stock_base_qty - v_delta_rec.net_delta,
                    updated_at = NOW()
                WHERE id = v_delta_rec.product_id AND store_id = v_store_id
                RETURNING current_stock_base_qty INTO v_curr_stock;

                INSERT INTO public.stock_movements (
                    id, store_id, product_id, variant_id, size_id, warehouse_id,
                    movement_type, reference_type, reference_id, reference_number,
                    quantity_base_units, unit_cost_paise, balance_after_base_units,
                    notes, created_by, created_at
                ) VALUES (
                    gen_random_uuid(), v_store_id, v_delta_rec.product_id, NULL, NULL, v_inv.warehouse_id,
                    CASE WHEN v_delta_rec.net_delta > 0 THEN 'OUTWARD_SALE' ELSE 'ADJUSTMENT_IN' END,
                    CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
                    v_inv.id, v_inv.invoice_number,
                    -v_delta_rec.net_delta, 0, COALESCE(v_curr_stock, 0),
                    'Bill modified delta on #' || v_inv.invoice_number, v_actor, NOW()
                );
            END IF;
        END LOOP;

        -- Variant-level stock delta (canonical product_variants)
        FOR v_delta_rec IN
            WITH old_var AS (
                SELECT
                    COALESCE(variant_id, size_id) AS var_id,
                    MAX(product_id::TEXT)::UUID AS product_id,
                    SUM(COALESCE(base_quantity_deducted, 0)) AS old_qty
                FROM public.invoice_items
                WHERE invoice_id = v_invoice_id AND COALESCE(variant_id, size_id) IS NOT NULL
                GROUP BY COALESCE(variant_id, size_id)
            ),
            new_var AS (
                SELECT
                    COALESCE(
                        CASE WHEN (el->>'variant_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                             THEN (el->>'variant_id')::UUID ELSE NULL END,
                        CASE WHEN (el->>'size_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                             THEN (el->>'size_id')::UUID ELSE NULL END
                    ) AS var_id,
                    MAX((el->>'product_id'))::UUID AS product_id,
                    SUM(
                        public.safe_json_numeric(COALESCE(el->>'quantity_billed', el->>'quantity', el->>'qty'), 1)
                        * public.safe_json_numeric(el->>'conversion_multiplier', 1.0)
                    ) AS new_qty
                FROM jsonb_array_elements(v_items) AS el
                WHERE (
                    (el->>'variant_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                    OR (el->>'size_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                )
                GROUP BY 1
            )
            SELECT
                COALESCE(n.var_id, o.var_id) AS var_id,
                COALESCE(n.product_id, o.product_id) AS product_id,
                (COALESCE(n.new_qty, 0) - COALESCE(o.old_qty, 0)) AS net_delta
            FROM old_var o
            FULL OUTER JOIN new_var n ON n.var_id = o.var_id
            WHERE COALESCE(n.new_qty, 0) <> COALESCE(o.old_qty, 0)
            ORDER BY COALESCE(n.var_id, o.var_id) ASC
        LOOP
            IF NOT v_allow_negative_stock AND v_delta_rec.net_delta > 0 THEN
                SELECT pv.store_id, COALESCE(pv.variant_type || ' ' || pv.size, pv.size, 'Variant') AS vlabel, COALESCE(pv.current_stock_base_qty, 0) AS avail
                INTO v_lock_rec
                FROM public.product_variants pv
                WHERE pv.id = v_delta_rec.var_id
                FOR UPDATE;

                IF FOUND AND v_lock_rec.store_id = v_store_id AND v_lock_rec.avail < v_delta_rec.net_delta THEN
                    RAISE EXCEPTION 'INSUFFICIENT_STOCK: Variant "%" has only % available (additional needed %).',
                        v_lock_rec.vlabel, v_lock_rec.avail, v_delta_rec.net_delta;
                END IF;
            END IF;

            UPDATE public.product_variants
            SET current_stock_base_qty = current_stock_base_qty - v_delta_rec.net_delta,
                updated_at = NOW()
            WHERE id = v_delta_rec.var_id AND store_id = v_store_id;

            UPDATE public.product_sizes
            SET current_stock_base_qty = current_stock_base_qty - v_delta_rec.net_delta,
                updated_at = NOW()
            WHERE id = v_delta_rec.var_id AND store_id = v_store_id;
        END LOOP;
    END IF;

    -- Enable trusted session-local GUC ONLY inside this verified SECURITY DEFINER call
    PERFORM set_config('mas.trusted_invoice_rpc', 'on', TRUE);

    DELETE FROM public.invoice_items WHERE invoice_id = v_invoice_id;

    FOR v_idx IN 0..(jsonb_array_length(v_items) - 1) LOOP
        v_item := v_items->v_idx;

        IF (v_item->>'product_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
            v_item_product_id := (v_item->>'product_id')::UUID;
        ELSE
            RAISE EXCEPTION 'Valid product_id UUID is required on every billed line item.';
        END IF;
        IF EXISTS (SELECT 1 FROM public.products WHERE id = v_item_product_id AND store_id <> v_store_id) THEN
            RAISE EXCEPTION 'IDOR_BLOCKED: Product % belongs to another store.', v_item_product_id;
        END IF;

        v_item_variant_id := CASE WHEN (v_item->>'variant_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
            THEN (v_item->>'variant_id')::UUID ELSE NULL END;
        v_item_size_id := CASE WHEN (v_item->>'size_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
            THEN (v_item->>'size_id')::UUID ELSE NULL END;
        v_item_uom_id := COALESCE(
            CASE WHEN (v_item->>'uom_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
                 THEN (v_item->>'uom_id')::UUID ELSE NULL END,
            'e0000000-0000-0000-0000-000000000001'::UUID
        );

        v_item_qty := GREATEST(0, public.safe_json_numeric(COALESCE(v_item->>'quantity_billed', v_item->>'quantity', v_item->>'qty'), 1));
        v_item_multiplier := GREATEST(0.0001, public.safe_json_numeric(v_item->>'conversion_multiplier', 1.0));
        v_item_base_qty := v_item_qty * v_item_multiplier;
        v_item_rate_paise := GREATEST(0, public.safe_json_bigint(COALESCE(v_item->>'unit_rate_paise', v_item->>'rate_paise', v_item->>'taxable_rate_paise'), 0));
        v_item_total_paise := GREATEST(0, public.safe_json_bigint(COALESCE(v_item->>'total_item_paise', v_item->>'line_total_paise', v_item->>'total_paise'), ROUND(v_item_qty * v_item_rate_paise)::BIGINT));
        v_item_taxable_paise := GREATEST(0, public.safe_json_bigint(COALESCE(v_item->>'taxable_value_paise', v_item->>'taxable_paise'), v_item_total_paise));
        v_item_disc_type := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'discount_type', '')), ''), 'PERCENT');
        v_item_disc_val := GREATEST(0, public.safe_json_numeric(COALESCE(v_item->>'discount_value', v_item->>'discount_percent'), 0));
        v_item_disc_amount_paise := GREATEST(0, public.safe_json_bigint(COALESCE(v_item->>'discount_amount_paise', v_item->>'discount_paise'), 0));
        v_item_desc := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'description', v_item->>'product_name', '')), ''), 'Billed Item');

        v_var_hsn := NULL; v_var_gst := NULL;
        v_size_hsn := NULL; v_size_gst := NULL;
        v_prod_hsn := NULL; v_prod_gst := NULL;

        IF v_item_variant_id IS NOT NULL THEN
            SELECT NULLIF(TRIM(hsn_code), ''), gst_rate INTO v_var_hsn, v_var_gst
            FROM public.product_variants WHERE id = v_item_variant_id AND store_id = v_store_id;
        END IF;
        IF v_item_size_id IS NOT NULL THEN
            SELECT NULLIF(TRIM(hsn_code), ''), gst_rate INTO v_size_hsn, v_size_gst
            FROM public.product_sizes WHERE id = v_item_size_id AND store_id = v_store_id;
        END IF;
        SELECT NULLIF(TRIM(hsn_code), ''), gst_rate INTO v_prod_hsn, v_prod_gst
        FROM public.products WHERE id = v_item_product_id AND store_id = v_store_id;

        v_item_hsn := COALESCE(v_var_hsn, v_size_hsn, NULLIF(TRIM(v_item->>'hsn_code'), ''), v_prod_hsn);

        IF v_invoice_type <> 'PAKKA_GST' THEN
            v_item_tax_rate := 0;
            v_item_cgst_paise := 0;
            v_item_sgst_paise := 0;
            v_item_igst_paise := 0;
            v_item_taxable_paise := v_item_total_paise;
        ELSE
            v_item_tax_rate := GREATEST(0, COALESCE(NULLIF(public.safe_json_numeric(COALESCE(v_item->>'gst_rate', v_item->>'tax_rate'), -1), -1), v_var_gst, v_size_gst, v_prod_gst, 0));
            IF v_item_tax_rate > 0 AND v_item_taxable_paise > 0 THEN
                IF v_is_interstate THEN
                    v_item_igst_paise := ROUND(v_item_taxable_paise * (v_item_tax_rate / 100.0))::BIGINT;
                    v_item_cgst_paise := 0;
                    v_item_sgst_paise := 0;
                ELSE
                    v_item_cgst_paise := ROUND(v_item_taxable_paise * (v_item_tax_rate / 200.0))::BIGINT;
                    v_item_sgst_paise := v_item_cgst_paise;
                    v_item_igst_paise := 0;
                END IF;
            ELSE
                v_item_cgst_paise := 0;
                v_item_sgst_paise := 0;
                v_item_igst_paise := 0;
            END IF;
        END IF;

        v_subtotal_paise := v_subtotal_paise + ROUND(v_item_qty * v_item_rate_paise)::BIGINT;
        v_sum_item_taxable := v_sum_item_taxable + v_item_taxable_paise;
        v_sum_item_cgst := v_sum_item_cgst + v_item_cgst_paise;
        v_sum_item_sgst := v_sum_item_sgst + v_item_sgst_paise;
        v_sum_item_igst := v_sum_item_igst + v_item_igst_paise;

        INSERT INTO public.invoice_items (
            id, invoice_id, product_id, variant_id, size_id, uom_id, tier_level,
            quantity_billed, conversion_multiplier, base_quantity_deducted,
            unit_rate_paise, discount_type, discount_value, discount_percent, discount_paise, discount_amount_paise,
            taxable_value_paise, gst_rate, cgst_paise, sgst_paise, igst_paise, total_item_paise,
            description, hsn_code, created_at
        ) VALUES (
            gen_random_uuid(), v_invoice_id, v_item_product_id, v_item_variant_id, v_item_size_id, v_item_uom_id, 1,
            v_item_qty, v_item_multiplier, v_item_base_qty,
            v_item_rate_paise, v_item_disc_type, v_item_disc_val, v_item_disc_val, v_item_disc_amount_paise, v_item_disc_amount_paise,
            v_item_taxable_paise, v_item_tax_rate, v_item_cgst_paise, v_item_sgst_paise, v_item_igst_paise, v_item_total_paise,
            v_item_desc, v_item_hsn, NOW()
        );
    END LOOP;

    IF v_invoice_type = 'PAKKA_GST' THEN
        v_taxable_paise := COALESCE(NULLIF(public.safe_json_bigint(p_payload->>'taxable_value_paise', 0), 0), v_sum_item_taxable);
        IF v_sum_item_taxable > 0 THEN
            v_taxable_paise := v_sum_item_taxable;
        END IF;
        IF v_is_interstate THEN
            v_cgst_paise := 0;
            v_sgst_paise := 0;
            v_igst_paise := v_sum_item_igst + v_freight_igst_paise + v_transport_igst_paise;
        ELSE
            v_cgst_paise := v_sum_item_cgst + v_freight_cgst_paise + v_transport_cgst_paise;
            v_sgst_paise := v_sum_item_sgst + v_freight_sgst_paise + v_transport_sgst_paise;
            v_igst_paise := 0;
        END IF;
        v_tax_paise := v_cgst_paise + v_sgst_paise + v_igst_paise;
        v_gross_payable := v_taxable_paise + v_packing_charges + v_handling_charges + v_freight_charges + v_transport_charges + v_tax_paise;
        v_new_total_paise := GREATEST(0, public.safe_json_bigint(COALESCE(p_payload->>'grand_total_paise', p_payload->>'total_paise'), v_gross_payable));
    ELSE
        v_taxable_paise := GREATEST(0, v_sum_item_taxable - v_addl_disc_paise);
        v_cgst_paise := 0;
        v_sgst_paise := 0;
        v_igst_paise := 0;
        v_tax_paise := 0;
        v_gross_payable := v_taxable_paise + v_packing_charges + v_handling_charges + v_freight_charges + v_transport_charges;
        v_new_total_paise := GREATEST(0, public.safe_json_bigint(COALESCE(p_payload->>'grand_total_paise', p_payload->>'total_paise'), v_gross_payable));
    END IF;

    -- Verify new Grand Total covers existing settled receipt allocations
    SELECT COALESCE(SUM(ra.adjust_paise + ra.discount_paise), 0)
    INTO v_alloc_settled_paise
    FROM public.receipt_allocations ra
    JOIN public.receipt_vouchers rv ON rv.id = ra.receipt_id
    WHERE ra.invoice_id = v_invoice_id
      AND COALESCE(rv.status, 'ACTIVE') NOT IN ('CANCELLED', 'VOIDED', 'DELETED');

    v_settled_paise := GREATEST(COALESCE(v_inv.paid_amount_paise, 0), COALESCE(v_alloc_settled_paise, 0));
    IF v_settled_paise > v_new_total_paise THEN
        RAISE EXCEPTION 'Cannot reduce bill total (% paise) below existing settled receipt allocations (% paise). Adjust the receipt first.',
            v_new_total_paise, v_settled_paise;
    END IF;

    v_old_balance_paise := COALESCE(v_inv.balance_amount_paise, 0);
    v_new_balance_paise := GREATEST(0, v_new_total_paise - v_settled_paise);
    v_new_payment_status := CASE
        WHEN v_new_balance_paise = 0 THEN 'PAID'
        WHEN v_settled_paise > 0 THEN 'PARTIAL'
        ELSE 'UNPAID'
    END;

    -- Append-only ledger reversal & updated repost (zero-sum guaranteed per voucher_no)
    v_old_book := CASE WHEN v_inv.invoice_type = 'PAKKA_GST' THEN 'TAX' ELSE 'MEMO' END;
    v_new_book := v_old_book;
    v_mod_token := TO_CHAR(clock_timestamp(), 'YYYYMMDDHH24MISSMS') || '-' || UPPER(SUBSTRING(gen_random_uuid()::TEXT, 1, 4));
    v_rev_vno := 'MODREV-' || v_mod_token || '-' || v_inv.invoice_number;
    v_upd_vno := 'MODUPD-' || v_mod_token || '-' || v_inv.invoice_number;

    v_debtors_acc := public.get_ledger_account_id(v_store_id, 'ACC-DEBTORS');
    v_cgst_acc := public.get_ledger_account_id(v_store_id, 'ACC-CGST-OUT');
    v_sgst_acc := public.get_ledger_account_id(v_store_id, 'ACC-SGST-OUT');
    v_igst_acc := public.get_ledger_account_id(v_store_id, 'ACC-IGST-OUT');
    v_round_off_acc := public.get_ledger_account_id(v_store_id, 'ACC-ROUNDOFF');

    SELECT le.account_id INTO v_old_sales_acc
    FROM public.ledger_entries le
    JOIN public.ledger_accounts la ON la.id = le.account_id
    WHERE le.store_id = v_store_id
      AND le.voucher_id = v_inv.id
      AND le.credit_paise > 0
      AND la.code IN ('ACC-SALES', 'ACC-SALES-TAX', 'ACC-SALES-MEMO')
    ORDER BY le.created_at DESC
    LIMIT 1;

    IF v_old_sales_acc IS NULL THEN
        v_old_sales_acc := public.get_ledger_account_id(
            v_store_id,
            CASE WHEN v_inv.invoice_type = 'PAKKA_GST' THEN 'ACC-SALES' ELSE 'ACC-SALES-MEMO' END
        );
    END IF;
    v_new_sales_acc := public.get_ledger_account_id(
        v_store_id,
        CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'ACC-SALES' ELSE 'ACC-SALES-MEMO' END
    );

    v_old_round_off := COALESCE(v_inv.round_off_paise, 0);
    v_old_tax_paise := COALESCE(v_inv.cgst_paise, 0) + COALESCE(v_inv.sgst_paise, 0) + COALESCE(v_inv.igst_paise, 0);

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
    ) VALUES (
        v_store_id, v_old_book, v_inv.id, v_rev_vno, 'SALE_REVERSAL',
        CURRENT_DATE, v_old_sales_acc, v_inv.party_id, (COALESCE(v_inv.total_paise, 0) - v_old_tax_paise - v_old_round_off), 0,
        'MODIFY REVERSAL: #' || v_inv.invoice_number, TRUE, v_actor, NOW()
    ), (
        v_store_id, v_old_book, v_inv.id, v_rev_vno, 'SALE_REVERSAL',
        CURRENT_DATE, v_debtors_acc, v_inv.party_id, 0, COALESCE(v_inv.total_paise, 0),
        'MODIFY REVERSAL: #' || v_inv.invoice_number, TRUE, v_actor, NOW()
    );

    IF COALESCE(v_inv.cgst_paise, 0) > 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            v_store_id, v_old_book, v_inv.id, v_rev_vno, 'SALE_REVERSAL',
            CURRENT_DATE, v_cgst_acc, NULL, v_inv.cgst_paise, 0,
            'MODIFY REVERSAL CGST: #' || v_inv.invoice_number, TRUE, v_actor, NOW()
        );
    END IF;
    IF COALESCE(v_inv.sgst_paise, 0) > 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            v_store_id, v_old_book, v_inv.id, v_rev_vno, 'SALE_REVERSAL',
            CURRENT_DATE, v_sgst_acc, NULL, v_inv.sgst_paise, 0,
            'MODIFY REVERSAL SGST: #' || v_inv.invoice_number, TRUE, v_actor, NOW()
        );
    END IF;
    IF COALESCE(v_inv.igst_paise, 0) > 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            v_store_id, v_old_book, v_inv.id, v_rev_vno, 'SALE_REVERSAL',
            CURRENT_DATE, v_igst_acc, NULL, v_inv.igst_paise, 0,
            'MODIFY REVERSAL IGST: #' || v_inv.invoice_number, TRUE, v_actor, NOW()
        );
    END IF;
    IF v_old_round_off > 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            v_store_id, v_old_book, v_inv.id, v_rev_vno, 'SALE_REVERSAL',
            CURRENT_DATE, v_round_off_acc, NULL, v_old_round_off, 0,
            'MODIFY REVERSAL RO: #' || v_inv.invoice_number, TRUE, v_actor, NOW()
        );
    ELSIF v_old_round_off < 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            v_store_id, v_old_book, v_inv.id, v_rev_vno, 'SALE_REVERSAL',
            CURRENT_DATE, v_round_off_acc, NULL, 0, ABS(v_old_round_off),
            'MODIFY REVERSAL RO: #' || v_inv.invoice_number, TRUE, v_actor, NOW()
        );
    END IF;

    -- Updated sales ledger posting (round_off_paise = 0)
    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
    ) VALUES (
        v_store_id, v_new_book, v_inv.id, v_upd_vno,
        CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
        v_invoice_date, v_debtors_acc, v_party_id, v_new_total_paise, 0,
        'MODIFIED BILL #' || v_inv.invoice_number, FALSE, v_actor, NOW()
    ), (
        v_store_id, v_new_book, v_inv.id, v_upd_vno,
        CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
        v_invoice_date, v_new_sales_acc, NULL, 0, (v_new_total_paise - v_tax_paise),
        'MODIFIED REVENUE #' || v_inv.invoice_number, FALSE, v_actor, NOW()
    );

    IF v_invoice_type = 'PAKKA_GST' AND v_tax_paise > 0 THEN
        IF v_cgst_paise > 0 THEN
            INSERT INTO public.ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
            ) VALUES (
                v_store_id, 'TAX', v_inv.id, v_upd_vno, 'TAX_INVOICE',
                v_invoice_date, v_cgst_acc, NULL, 0, v_cgst_paise,
                'MODIFIED CGST #' || v_inv.invoice_number, FALSE, v_actor, NOW()
            );
        END IF;
        IF v_sgst_paise > 0 THEN
            INSERT INTO public.ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
            ) VALUES (
                v_store_id, 'TAX', v_inv.id, v_upd_vno, 'TAX_INVOICE',
                v_invoice_date, v_sgst_acc, NULL, 0, v_sgst_paise,
                'MODIFIED SGST #' || v_inv.invoice_number, FALSE, v_actor, NOW()
            );
        END IF;
        IF v_igst_paise > 0 THEN
            INSERT INTO public.ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
            ) VALUES (
                v_store_id, 'TAX', v_inv.id, v_upd_vno, 'TAX_INVOICE',
                v_invoice_date, v_igst_acc, NULL, 0, v_igst_paise,
                'MODIFIED IGST #' || v_inv.invoice_number, FALSE, v_actor, NOW()
            );
        END IF;
    END IF;

    SELECT COALESCE(SUM(debit_paise - credit_paise), 0)
    INTO v_ledger_diff
    FROM public.ledger_entries
    WHERE store_id = v_store_id AND voucher_id = v_inv.id;

    IF v_ledger_diff <> 0 THEN
        RAISE EXCEPTION 'DOUBLE_ENTRY_IMBALANCE: Updated ledger diff = % paise on #%.', v_ledger_diff, v_inv.invoice_number;
    END IF;

    UPDATE public.invoices
    SET party_id = v_party_id,
        invoice_date = v_invoice_date,
        payment_mode = v_payment_mode,
        transport_name = v_transporter_name,
        transporter_name = v_transporter_name,
        packed_by = v_packed_by,
        lr_number = v_lr_number,
        vehicle_number = v_vehicle_number,
        dispatch_mode = v_dispatch_mode,
        notes = v_notes,
        salesperson_id = v_salesperson_id,
        salesperson_name = v_salesperson_name,
        subtotal_paise = v_subtotal_paise,
        discount_paise = v_addl_disc_paise,
        invoice_discount_type = v_addl_disc_type,
        invoice_discount_value = v_addl_disc_val,
        invoice_discount_paise = v_addl_disc_paise,
        additional_discount_type = v_addl_disc_type,
        additional_discount_value = v_addl_disc_val,
        additional_discount_paise = v_addl_disc_paise,
        packing_charges_paise = v_packing_charges,
        handling_charges_paise = v_handling_charges,
        freight_charges_paise = v_freight_charges,
        freight_gst_rate = v_freight_gst_rate,
        freight_gst_percent = v_freight_gst_rate,
        freight_gst_paise = v_freight_gst_paise,
        bill_to_address = COALESCE(NULLIF(btrim(p_payload->>'bill_to_address'), ''), bill_to_address),
        ship_to_address = COALESCE(NULLIF(btrim(p_payload->>'ship_to_address'), ''), ship_to_address),
        eway_bill_no = COALESCE(NULLIF(btrim(COALESCE(p_payload->>'eway_bill_no', p_payload->>'eway_bill_number')), ''), eway_bill_no),
        terms_conditions = COALESCE(NULLIF(btrim(p_payload->>'terms_conditions'), ''), terms_conditions),
        show_stamp_signature = COALESCE((p_payload->>'show_stamp_signature')::boolean, show_stamp_signature, TRUE),
        customer_po_no = COALESCE(NULLIF(btrim(p_payload->>'customer_po_no'), ''), customer_po_no),
        customer_po_date = COALESCE(NULLIF(btrim(p_payload->>'customer_po_date'), '')::DATE, customer_po_date),
        transport_charges_paise = v_transport_charges,
        transport_gst_rate = v_transport_gst_rate,
        transport_gst_paise = v_transport_gst_paise,
        taxable_value_paise = CASE WHEN v_invoice_type = 'PAKKA_GST' THEN v_taxable_paise ELSE 0 END,
        taxable_paise = CASE WHEN v_invoice_type = 'PAKKA_GST' THEN v_taxable_paise ELSE 0 END,
        cgst_paise = v_cgst_paise,
        sgst_paise = v_sgst_paise,
        igst_paise = v_igst_paise,
        tax_paise = v_tax_paise,
        round_off_paise = 0,
        total_paise = v_new_total_paise,
        grand_total_paise = v_new_total_paise,
        paid_amount_paise = v_settled_paise,
        balance_amount_paise = v_new_balance_paise,
        balance_due_paise = v_new_balance_paise,
        payment_status = v_new_payment_status,
        updated_at = NOW()
    WHERE id = v_invoice_id AND store_id = v_store_id;

    -- Keep party balances synced even if party_id changed
    IF v_inv.party_id IS NOT NULL AND v_inv.party_id IS DISTINCT FROM v_party_id THEN
        UPDATE public.parties
        SET current_balance_paise = COALESCE(current_balance_paise, 0) - v_old_balance_paise,
            updated_at = NOW()
        WHERE id = v_inv.party_id AND store_id = v_store_id;

        IF v_party_id IS NOT NULL THEN
            UPDATE public.parties
            SET current_balance_paise = COALESCE(current_balance_paise, 0) + v_new_balance_paise,
                updated_at = NOW()
            WHERE id = v_party_id AND store_id = v_store_id;
        END IF;
    ELSIF v_party_id IS NOT NULL AND v_new_balance_paise <> v_old_balance_paise THEN
        UPDATE public.parties
        SET current_balance_paise = COALESCE(current_balance_paise, 0) + (v_new_balance_paise - v_old_balance_paise),
            updated_at = NOW()
        WHERE id = v_party_id AND store_id = v_store_id;
    END IF;

    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, table_name, record_id,
        action, before_data, after_data, new_state, created_at, timestamp
    ) VALUES (
        v_store_id, v_actor, 'invoices', v_inv.id::TEXT, 'invoices', v_inv.id::TEXT,
        CASE WHEN v_invoice_type = 'KACCHA_ESTIMATE' THEN 'MEMO_MODIFIED_WITH_PIN' ELSE 'INVOICE_MODIFIED' END,
        jsonb_build_object(
            'invoice_number', v_inv.invoice_number,
            'party_id', v_inv.party_id,
            'total_paise', v_inv.total_paise,
            'balance_amount_paise', v_old_balance_paise
        ),
        jsonb_build_object(
            'invoice_number', v_inv.invoice_number,
            'party_id', v_party_id,
            'total_paise', v_new_total_paise,
            'balance_amount_paise', v_new_balance_paise
        ),
        jsonb_build_object(
            'invoice_number', v_inv.invoice_number,
            'old_total_paise', v_inv.total_paise,
            'new_total_paise', v_new_total_paise
        ),
        NOW(), NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'invoice_id', v_inv.id,
        'invoice_number', v_inv.invoice_number,
        'invoice_type', v_invoice_type,
        'payment_status', v_new_payment_status,
        'grand_total_paise', v_new_total_paise,
        'total_paise', v_new_total_paise,
        'paid_amount_paise', v_settled_paise,
        'balance_amount_paise', v_new_balance_paise,
        'balance_due_paise', v_new_balance_paise,
        'round_off_paise', 0,
        'message', 'Bill #' || v_inv.invoice_number || ' updated atomically.'
    );
END;
$function$
;

DROP FUNCTION IF EXISTS public.delete_invoice_with_pin_atomic(uuid, uuid, text, text);
CREATE OR REPLACE FUNCTION public.delete_invoice_with_pin_atomic(p_store_id uuid, p_invoice_id uuid, p_approval_pin text DEFAULT NULL::text, p_reason text DEFAULT NULL::text, p_delete_pin_hash text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
    v_actor UUID := auth.uid();
    v_pin_hash TEXT;
    v_clean_pin TEXT;
    v_inv RECORD;
    v_item RECORD;
    v_items_payload JSONB;
    v_party_name TEXT;
    v_track_stock BOOLEAN := TRUE;
    v_curr_stock NUMERIC := 0;
    v_has_active_receipts BOOLEAN := FALSE;
    v_sales_acc UUID;
    v_debtors_acc UUID;
    v_cgst_acc UUID;
    v_sgst_acc UUID;
    v_igst_acc UUID;
    v_round_off_acc UUID;
    v_book VARCHAR(20);
    v_del_vno TEXT;
    v_old_tax BIGINT := 0;
    v_old_ro BIGINT := 0;
    v_ledger_diff BIGINT := 0;
    v_reason_text TEXT;
BEGIN
    PERFORM public.assert_store_access(p_store_id, 'vouchers.delete', NULL, TRUE);

    SELECT COALESCE(s.track_stock, TRUE)
    INTO v_track_stock
    FROM public.stores s
    WHERE s.id = p_store_id;

    PERFORM public.verify_memo_pin_internal(
        p_store_id,
        'delete',
        NULLIF(BTRIM(COALESCE(p_approval_pin, '')), ''),
        NULLIF(BTRIM(COALESCE(p_delete_pin_hash, '')), '')
    );

    SELECT * INTO v_inv
    FROM public.invoices
    WHERE id = p_invoice_id AND store_id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Bill not found or access denied.';
    END IF;

    IF UPPER(COALESCE(v_inv.status, 'ACTIVE')) IN ('CANCELLED', 'VOIDED', 'DELETED')
       OR v_inv.voided_at IS NOT NULL THEN
        RAISE EXCEPTION 'Bill #% is already cancelled or deleted.', v_inv.invoice_number;
    END IF;

    IF COALESCE(v_inv.is_converted, FALSE) = TRUE THEN
        RAISE EXCEPTION 'Cannot delete an Estimate Memo already converted to a Tax Invoice.';
    END IF;

    SELECT (
        EXISTS (
            SELECT 1
            FROM public.receipt_allocations ra
            JOIN public.receipt_vouchers rv ON rv.id = ra.receipt_id
            WHERE ra.invoice_id = p_invoice_id
              AND COALESCE(rv.status, 'ACTIVE') NOT IN ('CANCELLED', 'VOIDED', 'DELETED')
        )
        OR EXISTS (
            SELECT 1
            FROM public.bill_payments bp
            WHERE bp.invoice_id = p_invoice_id
              AND COALESCE(bp.status, 'ACTIVE') NOT IN ('CANCELLED', 'VOIDED', 'DELETED')
        )
    ) INTO v_has_active_receipts;

    IF v_has_active_receipts THEN
        RAISE EXCEPTION 'Cannot delete bill #% because active receipts are allocated to it. Adjust or remove the receipt first.', v_inv.invoice_number;
    END IF;

    v_reason_text := COALESCE(NULLIF(BTRIM(p_reason), ''), 'Deleted with Owner Approval PIN');

    SELECT name INTO v_party_name FROM public.parties WHERE id = v_inv.party_id AND store_id = p_store_id;
    SELECT jsonb_agg(to_jsonb(i)) INTO v_items_payload FROM public.invoice_items i WHERE i.invoice_id = p_invoice_id;

    INSERT INTO public.voided_documents_archive (
        store_id, document_type, document_id, document_number,
        party_id, party_name, total_paise, deleted_by, deleted_at,
        deletion_reason, document_payload
    ) VALUES (
        p_store_id,
        CASE WHEN v_inv.invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
        v_inv.id, v_inv.invoice_number,
        v_inv.party_id, v_party_name, COALESCE(v_inv.total_paise, 0), v_actor, NOW(),
        v_reason_text,
        jsonb_build_object('header', to_jsonb(v_inv), 'items', COALESCE(v_items_payload, '[]'::JSONB))
    );

    -- Restore item stock back to inventory
    IF v_track_stock THEN
        FOR v_item IN
            SELECT * FROM public.invoice_items
            WHERE invoice_id = p_invoice_id
            ORDER BY product_id ASC, variant_id ASC NULLS LAST, size_id ASC NULLS LAST
        LOOP
            IF v_item.product_id IS NOT NULL THEN
                UPDATE public.products
                SET current_stock_base_qty = current_stock_base_qty + COALESCE(v_item.base_quantity_deducted, 0),
                    updated_at = NOW()
                WHERE id = v_item.product_id AND store_id = p_store_id
                RETURNING current_stock_base_qty INTO v_curr_stock;
            END IF;

            IF v_item.variant_id IS NOT NULL THEN
                UPDATE public.product_variants
                SET current_stock_base_qty = current_stock_base_qty + COALESCE(v_item.base_quantity_deducted, 0),
                    updated_at = NOW()
                WHERE id = v_item.variant_id AND store_id = p_store_id;
            END IF;

            IF v_item.size_id IS NOT NULL THEN
                UPDATE public.product_sizes
                SET current_stock_base_qty = current_stock_base_qty + COALESCE(v_item.base_quantity_deducted, 0),
                    updated_at = NOW()
                WHERE id = v_item.size_id AND store_id = p_store_id;
            END IF;

            INSERT INTO public.stock_movements (
                id, store_id, product_id, variant_id, size_id, warehouse_id,
                movement_type, reference_type, reference_id, reference_number,
                quantity_base_units, unit_cost_paise, balance_after_base_units,
                notes, created_by, created_at
            ) VALUES (
                gen_random_uuid(), p_store_id, v_item.product_id, v_item.variant_id, v_item.size_id, v_inv.warehouse_id,
                'VOID_RETURN',
                CASE WHEN v_inv.invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
                v_inv.id, v_inv.invoice_number,
                COALESCE(v_item.base_quantity_deducted, 0), v_item.unit_rate_paise, COALESCE(v_curr_stock, 0),
                'Stock restored on PIN delete of #' || v_inv.invoice_number, v_actor, NOW()
            );
        END LOOP;
    END IF;

    v_book := CASE WHEN v_inv.invoice_type = 'PAKKA_GST' THEN 'TAX' ELSE 'MEMO' END;
    v_del_vno := 'PINVOID-' || TO_CHAR(clock_timestamp(), 'YYYYMMDDHH24MISSMS') || '-' || v_inv.invoice_number;

    v_debtors_acc := public.get_ledger_account_id(p_store_id, 'ACC-DEBTORS');
    v_cgst_acc := public.get_ledger_account_id(p_store_id, 'ACC-CGST-OUT');
    v_sgst_acc := public.get_ledger_account_id(p_store_id, 'ACC-SGST-OUT');
    v_igst_acc := public.get_ledger_account_id(p_store_id, 'ACC-IGST-OUT');
    v_round_off_acc := public.get_ledger_account_id(p_store_id, 'ACC-ROUNDOFF');

    SELECT le.account_id INTO v_sales_acc
    FROM public.ledger_entries le
    JOIN public.ledger_accounts la ON la.id = le.account_id
    WHERE le.store_id = p_store_id
      AND le.voucher_id = v_inv.id
      AND le.credit_paise > 0
      AND la.code IN ('ACC-SALES', 'ACC-SALES-TAX', 'ACC-SALES-MEMO')
    ORDER BY le.created_at DESC
    LIMIT 1;

    IF v_sales_acc IS NULL THEN
        v_sales_acc := public.get_ledger_account_id(
            p_store_id,
            CASE WHEN v_inv.invoice_type = 'PAKKA_GST' THEN 'ACC-SALES' ELSE 'ACC-SALES-MEMO' END
        );
    END IF;

    v_old_ro := COALESCE(v_inv.round_off_paise, 0);
    v_old_tax := COALESCE(v_inv.cgst_paise, 0) + COALESCE(v_inv.sgst_paise, 0) + COALESCE(v_inv.igst_paise, 0);

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
    ) VALUES (
        p_store_id, v_book, v_inv.id, v_del_vno, 'SALE_REVERSAL',
        CURRENT_DATE, v_sales_acc, v_inv.party_id, (COALESCE(v_inv.total_paise, 0) - v_old_tax - v_old_ro), 0,
        'PIN DELETE REVERSAL: #' || v_inv.invoice_number, TRUE, v_actor, NOW()
    ), (
        p_store_id, v_book, v_inv.id, v_del_vno, 'SALE_REVERSAL',
        CURRENT_DATE, v_debtors_acc, v_inv.party_id, 0, COALESCE(v_inv.total_paise, 0),
        'PIN DELETE REVERSAL: #' || v_inv.invoice_number, TRUE, v_actor, NOW()
    );

    IF COALESCE(v_inv.cgst_paise, 0) > 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            p_store_id, v_book, v_inv.id, v_del_vno, 'SALE_REVERSAL',
            CURRENT_DATE, v_cgst_acc, NULL, v_inv.cgst_paise, 0,
            'PIN DELETE REVERSAL CGST #' || v_inv.invoice_number, TRUE, v_actor, NOW()
        );
    END IF;
    IF COALESCE(v_inv.sgst_paise, 0) > 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            p_store_id, v_book, v_inv.id, v_del_vno, 'SALE_REVERSAL',
            CURRENT_DATE, v_sgst_acc, NULL, v_inv.sgst_paise, 0,
            'PIN DELETE REVERSAL SGST #' || v_inv.invoice_number, TRUE, v_actor, NOW()
        );
    END IF;
    IF COALESCE(v_inv.igst_paise, 0) > 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            p_store_id, v_book, v_inv.id, v_del_vno, 'SALE_REVERSAL',
            CURRENT_DATE, v_igst_acc, NULL, v_inv.igst_paise, 0,
            'PIN DELETE REVERSAL IGST #' || v_inv.invoice_number, TRUE, v_actor, NOW()
        );
    END IF;
    IF v_old_ro > 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            p_store_id, v_book, v_inv.id, v_del_vno, 'SALE_REVERSAL',
            CURRENT_DATE, v_round_off_acc, NULL, v_old_ro, 0,
            'PIN DELETE REVERSAL RO #' || v_inv.invoice_number, TRUE, v_actor, NOW()
        );
    ELSIF v_old_ro < 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            p_store_id, v_book, v_inv.id, v_del_vno, 'SALE_REVERSAL',
            CURRENT_DATE, v_round_off_acc, NULL, 0, ABS(v_old_ro),
            'PIN DELETE REVERSAL RO #' || v_inv.invoice_number, TRUE, v_actor, NOW()
        );
    END IF;

    SELECT COALESCE(SUM(debit_paise - credit_paise), 0)
    INTO v_ledger_diff
    FROM public.ledger_entries
    WHERE store_id = p_store_id AND voucher_id = v_inv.id;

    IF v_ledger_diff <> 0 THEN
        RAISE EXCEPTION 'DOUBLE_ENTRY_IMBALANCE: Delete reversal diff = % paise on #%.', v_ledger_diff, v_inv.invoice_number;
    END IF;

    PERFORM set_config('mas.trusted_invoice_rpc', 'on', TRUE);

    UPDATE public.invoices
    SET status = 'CANCELLED',
        payment_status = 'CANCELLED',
        paid_amount_paise = 0,
        balance_amount_paise = 0,
        balance_due_paise = 0,
        voided_at = NOW(),
        voided_by = v_actor,
        void_reason = v_reason_text,
        updated_at = NOW()
    WHERE id = p_invoice_id AND store_id = p_store_id;

    IF v_inv.party_id IS NOT NULL AND COALESCE(v_inv.balance_amount_paise, 0) <> 0 THEN
        UPDATE public.parties
        SET current_balance_paise = COALESCE(current_balance_paise, 0) - COALESCE(v_inv.balance_amount_paise, 0),
            updated_at = NOW()
        WHERE id = v_inv.party_id AND store_id = p_store_id;
    END IF;

    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, table_name, record_id,
        action, new_state, created_at, timestamp
    ) VALUES (
        p_store_id, v_actor, 'invoices', v_inv.id::TEXT, 'invoices', v_inv.id::TEXT,
        CASE WHEN v_inv.invoice_type = 'KACCHA_ESTIMATE' THEN 'MEMO_DELETED_WITH_PIN' ELSE 'INVOICE_DELETED_WITH_PIN' END,
        jsonb_build_object(
            'invoice_id', v_inv.id,
            'invoice_number', v_inv.invoice_number,
            'invoice_type', v_inv.invoice_type,
            'reason', v_reason_text,
            'restored_total_paise', v_inv.total_paise
        ),
        NOW(), NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'invoice_id', v_inv.id,
        'invoice_number', v_inv.invoice_number,
        'status', 'CANCELLED',
        'message', 'Bill #' || v_inv.invoice_number || ' deleted and stock/ledger restored cleanly.'
    );
END;
$function$
;


REVOKE ALL ON FUNCTION public.update_invoice_atomic(jsonb) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_invoice_atomic(jsonb) TO authenticated;

REVOKE ALL ON FUNCTION public.delete_invoice_with_pin_atomic(uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_invoice_with_pin_atomic(uuid, uuid, text, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
