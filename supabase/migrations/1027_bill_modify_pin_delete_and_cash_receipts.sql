-- =============================================================================
-- Migration 1027: Owner Approval PIN, Atomic Bill Modify & PIN Delete,
--                 Cash Entry Receipt Vouchers & FIFO Allocations
-- Target DB: argrcyheufsotpchrldn (Schema-Safe, Store-Scoped)
-- =============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto WITH SCHEMA extensions;

-- -----------------------------------------------------------------------------
-- 1. OWNER APPROVAL PIN HARDENING (store_settings)
--    - Never expose owner_approval_pin_hash / approval_pin_hash to client SELECTs
--    - Expose boolean `has_owner_approval_pin` via view & SECURITY DEFINER RPC
-- -----------------------------------------------------------------------------
ALTER TABLE public.store_settings
    ADD COLUMN IF NOT EXISTS owner_approval_pin_hash TEXT;

UPDATE public.store_settings ss
SET owner_approval_pin_hash = COALESCE(
    NULLIF(ss.owner_approval_pin_hash, ''),
    NULLIF(ss.approval_pin_hash, ''),
    (SELECT NULLIF(s.approval_pin_hash, '') FROM public.stores s WHERE s.id = ss.store_id)
)
WHERE NULLIF(ss.owner_approval_pin_hash, '') IS NULL;

-- Ensure column-level SELECT never leaks cryptographic PIN hashes to client sessions
REVOKE SELECT ON public.store_settings FROM anon, authenticated;
GRANT SELECT (
    store_id,
    track_stock,
    track_stock_configured,
    enable_estimate_memo,
    enable_marathi_transliteration,
    tally_ledger_mappings,
    updated_at,
    allow_negative_stock,
    current_financial_year,
    is_pin_configured,
    onboarding_completed
) ON public.store_settings TO authenticated;

CREATE OR REPLACE VIEW public.store_settings_public AS
SELECT
    ss.store_id,
    ss.track_stock,
    ss.track_stock_configured,
    ss.enable_estimate_memo,
    ss.enable_marathi_transliteration,
    ss.tally_ledger_mappings,
    ss.allow_negative_stock,
    ss.current_financial_year,
    ss.is_pin_configured,
    ss.onboarding_completed,
    ss.updated_at,
    (
        COALESCE(
            NULLIF(ss.owner_approval_pin_hash, ''),
            NULLIF(ss.approval_pin_hash, '')
        ) IS NOT NULL
    ) AS has_owner_approval_pin
FROM public.store_settings ss
WHERE public.is_store_accessible(ss.store_id);

REVOKE ALL ON public.store_settings_public FROM PUBLIC;
GRANT SELECT ON public.store_settings_public TO authenticated;

CREATE OR REPLACE FUNCTION public.get_store_owner_approval_pin_status(p_store_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_has_pin BOOLEAN := FALSE;
    v_is_locked BOOLEAN := FALSE;
    v_locked_until TIMESTAMPTZ := NULL;
    v_remaining INT := 0;
BEGIN
    PERFORM public.assert_store_access(p_store_id, NULL, NULL, FALSE);

    SELECT
        (
            COALESCE(
                NULLIF(ss.owner_approval_pin_hash, ''),
                NULLIF(ss.approval_pin_hash, ''),
                NULLIF(s.approval_pin_hash, '')
            ) IS NOT NULL
        ),
        s.pin_locked_until
    INTO v_has_pin, v_locked_until
    FROM public.stores s
    LEFT JOIN public.store_settings ss ON ss.store_id = s.id
    WHERE s.id = p_store_id;

    IF v_locked_until IS NOT NULL AND v_locked_until > NOW() THEN
        v_is_locked := TRUE;
        v_remaining := CEIL(EXTRACT(EPOCH FROM (v_locked_until - NOW())) / 60.0)::INT;
    END IF;

    RETURN jsonb_build_object(
        'has_owner_approval_pin', COALESCE(v_has_pin, FALSE),
        'is_pin_configured', COALESCE(v_has_pin, FALSE),
        'is_locked', v_is_locked,
        'minutes_remaining', v_remaining
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_store_owner_approval_pin_status(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_store_owner_approval_pin_status(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.set_store_owner_approval_pin(p_store_id UUID, p_new_pin TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
    v_uid UUID := auth.uid();
    v_clean_pin TEXT;
    v_hash TEXT;
    v_is_admin BOOLEAN := FALSE;
BEGIN
    IF v_uid IS NULL AND current_user NOT IN ('postgres', 'supabase_admin') THEN
        RAISE EXCEPTION 'AUTH_REQUIRED: Active authenticated session required.';
    END IF;

    IF p_store_id IS NULL THEN
        RAISE EXCEPTION 'Missing store_id.';
    END IF;

    IF public.has_active_readonly_support_session(p_store_id) THEN
        RAISE EXCEPTION 'READ_ONLY_SUPPORT_MODE: Support sessions cannot modify Owner Approval PIN.';
    END IF;

    IF v_uid IS NOT NULL THEN
        SELECT EXISTS (
            SELECT 1
            FROM public.user_stores us
            WHERE us.store_id = p_store_id
              AND us.user_id = v_uid
              AND COALESCE(us.is_active, FALSE) = TRUE
              AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
              AND UPPER(BTRIM(COALESCE(us.role, ''))) IN ('OWNER', 'COMPANY_ADMIN', 'ADMIN')
        ) INTO v_is_admin;

        IF NOT v_is_admin THEN
            RAISE EXCEPTION 'FORBIDDEN: Only Store Owner or Company Admin may configure Owner Approval PIN.';
        END IF;
    END IF;

    v_clean_pin := BTRIM(COALESCE(p_new_pin, ''));
    IF v_clean_pin !~ '^\d{4,8}$' THEN
        RAISE EXCEPTION 'Owner Approval PIN must be strictly 4 to 8 numeric digits.';
    END IF;

    v_hash := extensions.crypt(v_clean_pin, extensions.gen_salt('bf', 10));

    UPDATE public.stores
    SET approval_pin_hash = v_hash,
        is_pin_configured = TRUE,
        pin_failed_attempts = 0,
        pin_locked_until = NULL,
        updated_at = NOW()
    WHERE id = p_store_id;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Store % does not exist.', p_store_id;
    END IF;

    INSERT INTO public.store_settings (
        store_id, owner_approval_pin_hash, approval_pin_hash, is_pin_configured, updated_at
    ) VALUES (
        p_store_id, v_hash, v_hash, TRUE, NOW()
    )
    ON CONFLICT (store_id) DO UPDATE SET
        owner_approval_pin_hash = EXCLUDED.owner_approval_pin_hash,
        approval_pin_hash = EXCLUDED.approval_pin_hash,
        is_pin_configured = TRUE,
        updated_at = NOW();

    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, table_name, record_id,
        action, new_state, created_at, timestamp
    ) VALUES (
        p_store_id, v_uid, 'store_settings', p_store_id::TEXT, 'store_settings', p_store_id::TEXT,
        'OWNER_PIN_UPDATED',
        jsonb_build_object('has_owner_approval_pin', TRUE, 'updated_at', NOW()),
        NOW(), NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'has_owner_approval_pin', TRUE,
        'message', 'Owner Approval PIN saved and enforced successfully.'
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.set_store_owner_approval_pin(UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_store_owner_approval_pin(UUID, TEXT) TO authenticated;

-- Keep legacy set_approval_pin & get_approval_pin_status aligned cleanly
CREATE OR REPLACE FUNCTION public.set_approval_pin(p_store_id UUID, p_pin TEXT)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
BEGIN
    RETURN public.set_store_owner_approval_pin(p_store_id, p_pin);
END;
$function$;

CREATE OR REPLACE FUNCTION public.get_approval_pin_status(p_store_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    RETURN public.get_store_owner_approval_pin_status(p_store_id);
END;
$function$;

-- -----------------------------------------------------------------------------
-- 2. CASH ENTRY / RECEIPT VOUCHERS SCHEMA & RLS
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.receipt_vouchers (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
    receipt_number VARCHAR(100) NOT NULL,
    receipt_date DATE NOT NULL DEFAULT CURRENT_DATE,
    party_id UUID NOT NULL REFERENCES public.parties(id) ON DELETE RESTRICT,
    payment_mode VARCHAR(50) NOT NULL DEFAULT 'CASH',
    net_total_paise BIGINT NOT NULL DEFAULT 0,
    total_adjusted_paise BIGINT NOT NULL DEFAULT 0,
    total_discount_paise BIGINT NOT NULL DEFAULT 0,
    excess_on_account_paise BIGINT NOT NULL DEFAULT 0,
    narration TEXT,
    idempotency_key UUID,
    status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE',
    created_by UUID,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.receipt_allocations (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
    receipt_id UUID NOT NULL REFERENCES public.receipt_vouchers(id) ON DELETE CASCADE,
    invoice_id UUID NOT NULL REFERENCES public.invoices(id) ON DELETE CASCADE,
    adjust_paise BIGINT NOT NULL DEFAULT 0,
    discount_percent NUMERIC(7, 4) NOT NULL DEFAULT 0,
    discount_paise BIGINT NOT NULL DEFAULT 0,
    remarks TEXT,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.bill_payments
    ADD COLUMN IF NOT EXISTS receipt_id UUID REFERENCES public.receipt_vouchers(id) ON DELETE CASCADE,
    ADD COLUMN IF NOT EXISTS discount_paise BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'ACTIVE';

CREATE UNIQUE INDEX IF NOT EXISTS uq_receipt_vouchers_store_idempotency
    ON public.receipt_vouchers (store_id, idempotency_key)
    WHERE idempotency_key IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS uq_receipt_vouchers_store_number
    ON public.receipt_vouchers (store_id, receipt_number);

CREATE INDEX IF NOT EXISTS idx_receipt_vouchers_store_date
    ON public.receipt_vouchers (store_id, receipt_date DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_receipt_vouchers_party
    ON public.receipt_vouchers (store_id, party_id);

CREATE INDEX IF NOT EXISTS idx_receipt_allocations_receipt
    ON public.receipt_allocations (receipt_id);

CREATE INDEX IF NOT EXISTS idx_receipt_allocations_invoice
    ON public.receipt_allocations (invoice_id);

CREATE INDEX IF NOT EXISTS idx_bill_payments_receipt
    ON public.bill_payments (receipt_id)
    WHERE receipt_id IS NOT NULL;

ALTER TABLE public.receipt_vouchers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.receipt_allocations ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS receipt_vouchers_select_policy ON public.receipt_vouchers;
CREATE POLICY receipt_vouchers_select_policy
    ON public.receipt_vouchers
    FOR SELECT
    TO authenticated
    USING (public.is_store_accessible(store_id));

DROP POLICY IF EXISTS receipt_allocations_select_policy ON public.receipt_allocations;
CREATE POLICY receipt_allocations_select_policy
    ON public.receipt_allocations
    FOR SELECT
    TO authenticated
    USING (public.is_store_accessible(store_id));

REVOKE INSERT, UPDATE, DELETE ON public.receipt_vouchers FROM anon, authenticated;
REVOKE INSERT, UPDATE, DELETE ON public.receipt_allocations FROM anon, authenticated;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgname = 'trg_audit_receipt_vouchers' AND tgrelid = 'public.receipt_vouchers'::regclass
    ) THEN
        CREATE TRIGGER trg_audit_receipt_vouchers
            AFTER INSERT OR UPDATE OR DELETE ON public.receipt_vouchers
            FOR EACH ROW EXECUTE FUNCTION public.fn_mca_audit_trigger();
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_trigger
        WHERE tgname = 'trg_audit_receipt_allocations' AND tgrelid = 'public.receipt_allocations'::regclass
    ) THEN
        CREATE TRIGGER trg_audit_receipt_allocations
            AFTER INSERT OR UPDATE OR DELETE ON public.receipt_allocations
            FOR EACH ROW EXECUTE FUNCTION public.fn_mca_audit_trigger();
    END IF;
END $$;

-- -----------------------------------------------------------------------------
-- 3. TRUSTED RPC IMMUTABILITY GATE (blocks direct client mutation; allows verified
--    SECURITY DEFINER RPCs `update_invoice_atomic` & `delete_invoice_with_pin_atomic`)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_enforce_tax_invoice_immutability()
RETURNS trigger
LANGUAGE plpgsql
AS $function$
BEGIN
    IF current_setting('mas.trusted_invoice_rpc', true) = 'on' THEN
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        END IF;
        RETURN NEW;
    END IF;

    IF TG_OP = 'DELETE' THEN
        IF current_setting('mas.allow_store_purge', true) = 'on'
           AND (
               public.is_platform_super_admin()
               OR current_user IN ('postgres', 'supabase_admin')
           ) THEN
            RETURN OLD;
        END IF;
        IF OLD.invoice_type = 'PAKKA_GST' THEN
            RAISE EXCEPTION 'MCA Rule 11(g) Violation: Tax Invoices (PAKKA_GST) are legally immutable and cannot be deleted directly.';
        END IF;
        RETURN OLD;
    END IF;

    IF TG_OP = 'UPDATE' THEN
        IF OLD.invoice_type = 'PAKKA_GST' THEN
            IF OLD.total_paise <> NEW.total_paise
               OR COALESCE(OLD.taxable_value_paise, OLD.taxable_paise, 0) <> COALESCE(NEW.taxable_value_paise, NEW.taxable_paise, 0)
               OR COALESCE(OLD.tax_paise, COALESCE(OLD.cgst_paise, 0) + COALESCE(OLD.sgst_paise, 0) + COALESCE(OLD.igst_paise, 0), 0) <> COALESCE(NEW.tax_paise, COALESCE(NEW.cgst_paise, 0) + COALESCE(NEW.sgst_paise, 0) + COALESCE(NEW.igst_paise, 0), 0)
               OR OLD.invoice_number <> NEW.invoice_number
               OR OLD.invoice_date <> NEW.invoice_date
               OR (OLD.party_id IS DISTINCT FROM NEW.party_id) THEN
                RAISE EXCEPTION 'MCA Rule 11(g) Violation: Financial figures and invoice number of finalized Tax Invoice % cannot be altered directly.', OLD.invoice_number;
            END IF;
        END IF;
        RETURN NEW;
    END IF;

    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.prevent_tax_invoice_item_mutation()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_inv_type TEXT;
BEGIN
    IF current_setting('mas.trusted_invoice_rpc', true) = 'on' THEN
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        END IF;
        RETURN NEW;
    END IF;

    IF TG_OP = 'DELETE'
       AND current_setting('mas.allow_store_purge', true) = 'on'
       AND (
           public.is_platform_super_admin()
           OR current_user IN ('postgres', 'supabase_admin')
       ) THEN
        RETURN OLD;
    END IF;

    SELECT invoice_type INTO v_inv_type
    FROM public.invoices
    WHERE id = OLD.invoice_id;

    IF v_inv_type = 'PAKKA_GST' THEN
        RAISE EXCEPTION 'TAMPER_BLOCKED: Line items on finalized Tax Invoices cannot be modified directly.';
    END IF;
    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    END IF;
    RETURN NEW;
END;
$function$;

-- -----------------------------------------------------------------------------
-- 4. ATOMIC BILL MODIFICATION RPC (`public.update_invoice_atomic`)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.update_invoice_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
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

    v_packing_charges := GREATEST(0, COALESCE((p_payload->>'packing_charges_paise')::BIGINT, 0));
    v_handling_charges := GREATEST(0, COALESCE((p_payload->>'handling_charges_paise')::BIGINT, 0));
    v_freight_charges := GREATEST(0, COALESCE((p_payload->>'freight_charges_paise')::BIGINT, 0));
    v_transport_charges := GREATEST(0, COALESCE((p_payload->>'transport_charges_paise')::BIGINT, 0));
    v_addl_disc_type := COALESCE(p_payload->>'additional_discount_type', p_payload->>'invoice_discount_type', 'PERCENT');
    v_addl_disc_val := GREATEST(0, COALESCE((p_payload->>'additional_discount_value')::NUMERIC, (p_payload->>'invoice_discount_value')::NUMERIC, 0));
    v_addl_disc_paise := GREATEST(0, COALESCE((p_payload->>'additional_discount_paise')::BIGINT, (p_payload->>'invoice_discount_paise')::BIGINT, 0));

    -- Strict Tax Gate on logistics charges
    IF v_invoice_type <> 'PAKKA_GST' THEN
        v_freight_gst_rate := 0;
        v_freight_gst_paise := 0;
        v_transport_gst_rate := 0;
        v_transport_gst_paise := 0;
    ELSE
        v_freight_gst_rate := GREATEST(0, COALESCE((p_payload->>'freight_gst_rate')::NUMERIC, 0));
        v_transport_gst_rate := GREATEST(0, COALESCE((p_payload->>'transport_gst_rate')::NUMERIC, 0));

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
                        COALESCE((el->>'quantity_billed')::NUMERIC, (el->>'quantity')::NUMERIC, (el->>'qty')::NUMERIC, 1)
                        * COALESCE((el->>'conversion_multiplier')::NUMERIC, 1.0)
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
                        COALESCE((el->>'quantity_billed')::NUMERIC, (el->>'quantity')::NUMERIC, (el->>'qty')::NUMERIC, 1)
                        * COALESCE((el->>'conversion_multiplier')::NUMERIC, 1.0)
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

        v_item_product_id := (v_item->>'product_id')::UUID;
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

        v_item_qty := COALESCE((v_item->>'quantity_billed')::NUMERIC, (v_item->>'quantity')::NUMERIC, (v_item->>'qty')::NUMERIC, 1);
        v_item_multiplier := COALESCE((v_item->>'conversion_multiplier')::NUMERIC, 1.0);
        v_item_base_qty := v_item_qty * v_item_multiplier;
        v_item_rate_paise := COALESCE((v_item->>'unit_rate_paise')::BIGINT, (v_item->>'rate_paise')::BIGINT, 0);
        v_item_total_paise := COALESCE((v_item->>'total_item_paise')::BIGINT, (v_item->>'total_paise')::BIGINT, ROUND(v_item_qty * v_item_rate_paise)::BIGINT);
        v_item_taxable_paise := COALESCE((v_item->>'taxable_value_paise')::BIGINT, (v_item->>'taxable_paise')::BIGINT, v_item_total_paise);
        v_item_disc_type := COALESCE(v_item->>'discount_type', 'PERCENT');
        v_item_disc_val := COALESCE((v_item->>'discount_value')::NUMERIC, 0);
        v_item_disc_amount_paise := COALESCE((v_item->>'discount_amount_paise')::BIGINT, (v_item->>'discount_paise')::BIGINT, 0);
        v_item_desc := COALESCE(v_item->>'description', v_item->>'product_name', 'Billed Item');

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
            v_item_tax_rate := COALESCE((v_item->>'gst_rate')::NUMERIC, (v_item->>'tax_rate')::NUMERIC, v_var_gst, v_size_gst, v_prod_gst, 0);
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
        v_taxable_paise := COALESCE(NULLIF((p_payload->>'taxable_value_paise')::BIGINT, 0), v_sum_item_taxable);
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
        v_new_total_paise := COALESCE((p_payload->>'grand_total_paise')::BIGINT, v_gross_payable);
    ELSE
        v_taxable_paise := GREATEST(0, v_sum_item_taxable - v_addl_disc_paise);
        v_cgst_paise := 0;
        v_sgst_paise := 0;
        v_igst_paise := 0;
        v_tax_paise := 0;
        v_gross_payable := v_taxable_paise + v_packing_charges + v_handling_charges + v_freight_charges + v_transport_charges;
        v_new_total_paise := COALESCE((p_payload->>'grand_total_paise')::BIGINT, v_gross_payable);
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
        freight_gst_paise = v_freight_gst_paise,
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
        'INVOICE_MODIFIED',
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
$function$;

REVOKE ALL ON FUNCTION public.update_invoice_atomic(JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_invoice_atomic(JSONB) TO authenticated;

-- -----------------------------------------------------------------------------
-- 5. PIN-PROTECTED MEMO / BILL DELETION RPC (`delete_invoice_with_pin_atomic`)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.delete_invoice_with_pin_atomic(
    p_store_id UUID,
    p_invoice_id UUID,
    p_approval_pin TEXT,
    p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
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

    SELECT
        COALESCE(
            NULLIF(ss.owner_approval_pin_hash, ''),
            NULLIF(ss.approval_pin_hash, ''),
            NULLIF(s.approval_pin_hash, '')
        ),
        COALESCE(s.track_stock, TRUE)
    INTO v_pin_hash, v_track_stock
    FROM public.stores s
    LEFT JOIN public.store_settings ss ON ss.store_id = s.id
    WHERE s.id = p_store_id;

    IF v_pin_hash IS NULL THEN
        RAISE EXCEPTION 'Owner Approval PIN is not configured yet. Ask the Store Owner to set it in Settings.';
    END IF;

    v_clean_pin := BTRIM(COALESCE(p_approval_pin, ''));
    IF v_clean_pin = '' OR extensions.crypt(v_clean_pin, v_pin_hash) <> v_pin_hash THEN
        RAISE EXCEPTION 'Invalid Owner Approval PIN.';
    END IF;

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
        'INVOICE_DELETED_WITH_PIN',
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
$function$;

REVOKE ALL ON FUNCTION public.delete_invoice_with_pin_atomic(UUID, UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_invoice_with_pin_atomic(UUID, UUID, TEXT, TEXT) TO authenticated;

-- -----------------------------------------------------------------------------
-- 6. ATOMIC CASH ENTRY / RECEIPT VOUCHER RPC (`save_receipt_voucher_atomic`)
--    Supports Create & Modify, FIFO/Manual Allocations, Cash Discount Allowed & On-Account Excess
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.save_receipt_voucher_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor UUID := auth.uid();
    v_store_id UUID;
    v_receipt_id UUID := NULL;
    v_is_modify BOOLEAN := FALSE;
    v_existing RECORD;
    v_idemp_uuid UUID := NULL;
    v_party_id UUID;
    v_receipt_date DATE;
    v_payment_mode VARCHAR(50);
    v_net_total_paise BIGINT := 0;
    v_narration TEXT;
    v_allocations JSONB;
    v_receipt_number VARCHAR(100);
    v_alloc_rec RECORD;
    v_inv RECORD;
    v_remaining_due BIGINT;
    v_total_adjusted BIGINT := 0;
    v_total_discount BIGINT := 0;
    v_excess_paise BIGINT := 0;
    v_cash_acc UUID;
    v_bank_acc UUID;
    v_debtors_acc UUID;
    v_disc_acc UUID;
    v_prev_settled BIGINT := 0;
    v_mod_token TEXT;
    v_rev_vno TEXT;
    v_post_vno TEXT;
    v_old_alloc RECORD;
    v_old_settled BIGINT := 0;
    v_restored_balance BIGINT := 0;
    v_new_inv_paid BIGINT := 0;
    v_new_inv_bal BIGINT := 0;
    v_ledger_diff BIGINT := 0;
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    PERFORM public.assert_store_access(v_store_id, 'vouchers.create', NULL, TRUE);

    IF (p_payload->>'receipt_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_receipt_id := (p_payload->>'receipt_id')::UUID;
        v_is_modify := TRUE;
    END IF;

    IF (p_payload->>'idempotency_key') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_idemp_uuid := (p_payload->>'idempotency_key')::UUID;
    END IF;

    -- Idempotency replay protection on new Receipt creation
    IF NOT v_is_modify AND v_idemp_uuid IS NOT NULL THEN
        SELECT * INTO v_existing
        FROM public.receipt_vouchers
        WHERE store_id = v_store_id AND idempotency_key = v_idemp_uuid
        LIMIT 1;

        IF FOUND THEN
            RETURN jsonb_build_object(
                'success', TRUE,
                'idempotent_replay', TRUE,
                'receipt_id', v_existing.id,
                'receipt_number', v_existing.receipt_number,
                'net_total_paise', v_existing.net_total_paise,
                'total_adjusted_paise', v_existing.total_adjusted_paise,
                'total_discount_paise', v_existing.total_discount_paise,
                'excess_on_account_paise', v_existing.excess_on_account_paise
            );
        END IF;
    END IF;

    v_party_id := CASE WHEN (p_payload->>'party_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        THEN (p_payload->>'party_id')::UUID ELSE NULL END;

    IF v_party_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.parties WHERE id = v_party_id AND store_id = v_store_id
    ) THEN
        RAISE EXCEPTION 'IDOR_BLOCKED: Valid party belonging to this store is required.';
    END IF;

    v_receipt_date := COALESCE((p_payload->>'receipt_date')::DATE, CURRENT_DATE);
    PERFORM public.check_financial_year_lock(v_store_id, v_receipt_date);

    v_payment_mode := UPPER(COALESCE(NULLIF(BTRIM(p_payload->>'payment_mode'), ''), 'CASH'));
    v_net_total_paise := GREATEST(0, COALESCE((p_payload->>'net_total_paise')::BIGINT, 0));
    v_narration := NULLIF(BTRIM(COALESCE(p_payload->>'narration', '')), '');
    v_allocations := COALESCE(p_payload->'allocations', '[]'::JSONB);

    PERFORM public.seed_store_ledger_accounts(v_store_id);
    v_cash_acc := public.get_ledger_account_id(v_store_id, 'ACC-CASH');
    v_bank_acc := public.get_ledger_account_id(v_store_id, 'ACC-BANK');
    v_debtors_acc := public.get_ledger_account_id(v_store_id, 'ACC-DEBTORS');
    v_disc_acc := public.get_ledger_account_id(v_store_id, 'ACC-DISC-ALLOWED');

    IF v_is_modify THEN
        SELECT * INTO v_existing
        FROM public.receipt_vouchers
        WHERE id = v_receipt_id AND store_id = v_store_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'Receipt voucher not found or access denied.';
        END IF;

        IF UPPER(COALESCE(v_existing.status, 'ACTIVE')) IN ('CANCELLED', 'VOIDED', 'DELETED') THEN
            RAISE EXCEPTION 'Cannot modify a cancelled receipt voucher.';
        END IF;

        v_receipt_number := v_existing.receipt_number;

        -- Roll back previous invoice allocations before applying new ones
        FOR v_old_alloc IN
            SELECT ra.invoice_id, SUM(ra.adjust_paise + ra.discount_paise) AS settled_paise
            FROM public.receipt_allocations ra
            WHERE ra.receipt_id = v_receipt_id
            GROUP BY ra.invoice_id
            ORDER BY ra.invoice_id ASC
        LOOP
            SELECT * INTO v_inv
            FROM public.invoices
            WHERE id = v_old_alloc.invoice_id AND store_id = v_store_id
            FOR UPDATE;

            IF FOUND THEN
                v_new_inv_paid := GREATEST(0, COALESCE(v_inv.paid_amount_paise, 0) - COALESCE(v_old_alloc.settled_paise, 0));
                v_restored_balance := LEAST(COALESCE(v_inv.total_paise, 0), GREATEST(0, COALESCE(v_inv.total_paise, 0) - v_new_inv_paid));

                UPDATE public.invoices
                SET paid_amount_paise = v_new_inv_paid,
                    balance_amount_paise = v_restored_balance,
                    balance_due_paise = v_restored_balance,
                    payment_status = CASE
                        WHEN v_restored_balance = 0 THEN 'PAID'
                        WHEN v_new_inv_paid > 0 THEN 'PARTIAL'
                        ELSE 'UNPAID'
                    END,
                    updated_at = NOW()
                WHERE id = v_inv.id AND store_id = v_store_id;
            END IF;
        END LOOP;

        DELETE FROM public.receipt_allocations WHERE receipt_id = v_receipt_id;
        DELETE FROM public.bill_payments WHERE receipt_id = v_receipt_id AND store_id = v_store_id;

        -- Reverse old party balance deduction
        v_prev_settled := COALESCE(v_existing.net_total_paise, 0) + COALESCE(v_existing.total_discount_paise, 0);
        IF v_existing.party_id IS NOT NULL AND v_prev_settled > 0 THEN
            UPDATE public.parties
            SET current_balance_paise = COALESCE(current_balance_paise, 0) + v_prev_settled,
                updated_at = NOW()
            WHERE id = v_existing.party_id AND store_id = v_store_id;
        END IF;

        -- Append-only ledger reversal for previous receipt posting
        IF v_prev_settled > 0 THEN
            v_mod_token := TO_CHAR(clock_timestamp(), 'YYYYMMDDHH24MISSMS') || '-' || UPPER(SUBSTRING(gen_random_uuid()::TEXT, 1, 4));
            v_rev_vno := 'RREV-' || v_mod_token || '-' || v_receipt_number;

            INSERT INTO public.ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
            ) VALUES (
                v_store_id, 'TAX', v_receipt_id, v_rev_vno, 'RECEIPT_REVERSAL',
                CURRENT_DATE, v_debtors_acc, v_existing.party_id, v_prev_settled, 0,
                'MODIFY REVERSAL RECEIPT #' || v_receipt_number, TRUE, v_actor, NOW()
            );

            IF COALESCE(v_existing.net_total_paise, 0) > 0 THEN
                INSERT INTO public.ledger_entries (
                    store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                    entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
                ) VALUES (
                    v_store_id, 'TAX', v_receipt_id, v_rev_vno, 'RECEIPT_REVERSAL',
                    CURRENT_DATE,
                    CASE WHEN UPPER(COALESCE(v_existing.payment_mode, 'CASH')) = 'CASH' THEN v_cash_acc ELSE v_bank_acc END,
                    NULL, 0, v_existing.net_total_paise,
                    'MODIFY REVERSAL CASH/BANK #' || v_receipt_number, TRUE, v_actor, NOW()
                );
            END IF;

            IF COALESCE(v_existing.total_discount_paise, 0) > 0 THEN
                INSERT INTO public.ledger_entries (
                    store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                    entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
                ) VALUES (
                    v_store_id, 'TAX', v_receipt_id, v_rev_vno, 'RECEIPT_REVERSAL',
                    CURRENT_DATE, v_disc_acc, NULL, 0, v_existing.total_discount_paise,
                    'MODIFY REVERSAL DISCOUNT #' || v_receipt_number, TRUE, v_actor, NOW()
                );
            END IF;
        END IF;
    ELSE
        v_receipt_id := gen_random_uuid();
        v_receipt_number := public.get_next_voucher_number(v_store_id, 'RECEIPT', v_receipt_date);
        WHILE EXISTS (
            SELECT 1 FROM public.receipt_vouchers
            WHERE store_id = v_store_id AND receipt_number = v_receipt_number
        ) LOOP
            v_receipt_number := public.get_next_voucher_number(v_store_id, 'RECEIPT', v_receipt_date);
        END LOOP;
    END IF;

    -- Validate & aggregate allocations in deterministic ascending invoice_id order
    FOR v_alloc_rec IN
        SELECT
            (el->>'invoice_id')::UUID AS invoice_id,
            GREATEST(0, COALESCE((el->>'adjust_paise')::BIGINT, 0)) AS adjust_paise,
            GREATEST(0, COALESCE((el->>'discount_percent')::NUMERIC, 0)) AS discount_percent,
            GREATEST(0, COALESCE((el->>'discount_paise')::BIGINT, 0)) AS discount_paise,
            NULLIF(BTRIM(COALESCE(el->>'remarks', '')), '') AS remarks
        FROM jsonb_array_elements(v_allocations) AS el
        WHERE (el->>'invoice_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
          AND (COALESCE((el->>'adjust_paise')::BIGINT, 0) > 0 OR COALESCE((el->>'discount_paise')::BIGINT, 0) > 0)
        ORDER BY (el->>'invoice_id')::UUID ASC
    LOOP
        SELECT * INTO v_inv
        FROM public.invoices
        WHERE id = v_alloc_rec.invoice_id AND store_id = v_store_id
        FOR UPDATE;

        IF NOT FOUND THEN
            RAISE EXCEPTION 'IDOR_BLOCKED: Invoice % does not belong to store.', v_alloc_rec.invoice_id;
        END IF;

        IF UPPER(COALESCE(v_inv.status, 'ACTIVE')) IN ('CANCELLED', 'VOIDED', 'DELETED')
           OR v_inv.voided_at IS NOT NULL THEN
            RAISE EXCEPTION 'Cannot allocate receipt to cancelled bill #%.', v_inv.invoice_number;
        END IF;

        IF COALESCE(v_inv.is_converted, FALSE) = TRUE THEN
            RAISE EXCEPTION 'Cannot allocate receipt to Estimate Memo #% already converted to a Tax Invoice.', v_inv.invoice_number;
        END IF;

        IF v_inv.party_id IS DISTINCT FROM v_party_id THEN
            RAISE EXCEPTION 'Allocation party mismatch on bill #%.', v_inv.invoice_number;
        END IF;

        v_remaining_due := GREATEST(0, COALESCE(v_inv.total_paise, 0) - COALESCE(v_inv.paid_amount_paise, 0));
        IF (v_alloc_rec.adjust_paise + v_alloc_rec.discount_paise) > v_remaining_due THEN
            RAISE EXCEPTION 'Allocation + Discount (% paise) exceeds remaining due (% paise) on bill #%.',
                (v_alloc_rec.adjust_paise + v_alloc_rec.discount_paise), v_remaining_due, v_inv.invoice_number;
        END IF;

        v_total_adjusted := v_total_adjusted + v_alloc_rec.adjust_paise;
        v_total_discount := v_total_discount + v_alloc_rec.discount_paise;
    END LOOP;

    IF v_net_total_paise <= 0 AND v_total_discount <= 0 THEN
        RAISE EXCEPTION 'Net Total or Discount must be greater than zero.';
    END IF;

    IF v_total_adjusted > v_net_total_paise THEN
        RAISE EXCEPTION 'Total Adjusted Amount (% paise) cannot exceed Net Total Received (% paise).',
            v_total_adjusted, v_net_total_paise;
    END IF;

    v_excess_paise := GREATEST(0, v_net_total_paise - v_total_adjusted);

    IF v_is_modify THEN
        UPDATE public.receipt_vouchers
        SET receipt_date = v_receipt_date,
            party_id = v_party_id,
            payment_mode = v_payment_mode,
            net_total_paise = v_net_total_paise,
            total_adjusted_paise = v_total_adjusted,
            total_discount_paise = v_total_discount,
            excess_on_account_paise = v_excess_paise,
            narration = v_narration,
            updated_at = NOW()
        WHERE id = v_receipt_id AND store_id = v_store_id;
    ELSE
        INSERT INTO public.receipt_vouchers (
            id, store_id, receipt_number, receipt_date, party_id, payment_mode,
            net_total_paise, total_adjusted_paise, total_discount_paise, excess_on_account_paise,
            narration, idempotency_key, status, created_by, created_at, updated_at
        ) VALUES (
            v_receipt_id, v_store_id, v_receipt_number, v_receipt_date, v_party_id, v_payment_mode,
            v_net_total_paise, v_total_adjusted, v_total_discount, v_excess_paise,
            v_narration, v_idemp_uuid, 'ACTIVE', v_actor, NOW(), NOW()
        );
    END IF;

    -- Persist allocations, update invoice balances, and sync bill_payments for ledger parity
    FOR v_alloc_rec IN
        SELECT
            (el->>'invoice_id')::UUID AS invoice_id,
            GREATEST(0, COALESCE((el->>'adjust_paise')::BIGINT, 0)) AS adjust_paise,
            GREATEST(0, COALESCE((el->>'discount_percent')::NUMERIC, 0)) AS discount_percent,
            GREATEST(0, COALESCE((el->>'discount_paise')::BIGINT, 0)) AS discount_paise,
            NULLIF(BTRIM(COALESCE(el->>'remarks', '')), '') AS remarks
        FROM jsonb_array_elements(v_allocations) AS el
        WHERE (el->>'invoice_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
          AND (COALESCE((el->>'adjust_paise')::BIGINT, 0) > 0 OR COALESCE((el->>'discount_paise')::BIGINT, 0) > 0)
        ORDER BY (el->>'invoice_id')::UUID ASC
    LOOP
        SELECT * INTO v_inv
        FROM public.invoices
        WHERE id = v_alloc_rec.invoice_id AND store_id = v_store_id
        FOR UPDATE;

        v_new_inv_paid := LEAST(
            COALESCE(v_inv.total_paise, 0),
            COALESCE(v_inv.paid_amount_paise, 0) + v_alloc_rec.adjust_paise + v_alloc_rec.discount_paise
        );
        v_new_inv_bal := GREATEST(0, COALESCE(v_inv.total_paise, 0) - v_new_inv_paid);

        UPDATE public.invoices
        SET paid_amount_paise = v_new_inv_paid,
            balance_amount_paise = v_new_inv_bal,
            balance_due_paise = v_new_inv_bal,
            payment_status = CASE
                WHEN v_new_inv_bal = 0 THEN 'PAID'
                WHEN v_new_inv_paid > 0 THEN 'PARTIAL'
                ELSE 'UNPAID'
            END,
            updated_at = NOW()
        WHERE id = v_inv.id AND store_id = v_store_id;

        INSERT INTO public.receipt_allocations (
            store_id, receipt_id, invoice_id, adjust_paise, discount_percent, discount_paise, remarks, created_at
        ) VALUES (
            v_store_id, v_receipt_id, v_inv.id, v_alloc_rec.adjust_paise, v_alloc_rec.discount_percent, v_alloc_rec.discount_paise, v_alloc_rec.remarks, NOW()
        );

        INSERT INTO public.bill_payments (
            store_id, invoice_id, party_id, receipt_id, payment_number,
            payment_date, amount_paise, discount_paise, payment_mode, reference_number, notes, status, created_by, created_at
        ) VALUES (
            v_store_id, v_inv.id, v_party_id, v_receipt_id, v_receipt_number,
            v_receipt_date, v_alloc_rec.adjust_paise, v_alloc_rec.discount_paise, v_payment_mode,
            v_receipt_number, COALESCE(v_alloc_rec.remarks, v_narration, 'Cash Entry allocation #' || v_inv.invoice_number),
            'ACTIVE', v_actor, NOW()
        );
    END LOOP;

    -- Record Excess / On-Account unallocated payment in bill_payments for Customer Ledger statement
    IF v_excess_paise > 0 THEN
        INSERT INTO public.bill_payments (
            store_id, invoice_id, party_id, receipt_id, payment_number,
            payment_date, amount_paise, discount_paise, payment_mode, reference_number, notes, status, created_by, created_at
        ) VALUES (
            v_store_id, NULL, v_party_id, v_receipt_id, v_receipt_number,
            v_receipt_date, v_excess_paise, 0, v_payment_mode,
            v_receipt_number, COALESCE(v_narration, 'On-Account Receipt Credit'), 'ACTIVE', v_actor, NOW()
        );
    END IF;

    -- Balanced double-entry ledger posting
    v_post_vno := CASE WHEN v_is_modify
        THEN 'RUPD-' || TO_CHAR(clock_timestamp(), 'YYYYMMDDHH24MISSMS') || '-' || v_receipt_number
        ELSE v_receipt_number
    END;

    IF v_net_total_paise > 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            v_store_id, 'TAX', v_receipt_id, v_post_vno, 'RECEIPT',
            v_receipt_date,
            CASE WHEN v_payment_mode = 'CASH' THEN v_cash_acc ELSE v_bank_acc END,
            NULL, v_net_total_paise, 0,
            'Receipt #' || v_receipt_number || ' (' || v_payment_mode || ')', FALSE, v_actor, NOW()
        );
    END IF;

    IF v_total_discount > 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            v_store_id, 'TAX', v_receipt_id, v_post_vno, 'RECEIPT',
            v_receipt_date, v_disc_acc, NULL, v_total_discount, 0,
            'Cash Discount Allowed on Receipt #' || v_receipt_number, FALSE, v_actor, NOW()
        );
    END IF;

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
    ) VALUES (
        v_store_id, 'TAX', v_receipt_id, v_post_vno, 'RECEIPT',
        v_receipt_date, v_debtors_acc, v_party_id, 0, (v_net_total_paise + v_total_discount),
        COALESCE(v_narration, 'Receipt #' || v_receipt_number || ' (' || v_payment_mode || ')'), FALSE, v_actor, NOW()
    );

    SELECT COALESCE(SUM(debit_paise - credit_paise), 0)
    INTO v_ledger_diff
    FROM public.ledger_entries
    WHERE store_id = v_store_id AND voucher_id = v_receipt_id;

    IF v_ledger_diff <> 0 THEN
        RAISE EXCEPTION 'DOUBLE_ENTRY_IMBALANCE: Receipt % diff = % paise.', v_receipt_number, v_ledger_diff;
    END IF;

    -- Update customer balance cleanly (preserves advance Cr balance when excess > due)
    UPDATE public.parties
    SET current_balance_paise = COALESCE(current_balance_paise, 0) - (v_net_total_paise + v_total_discount),
        updated_at = NOW()
    WHERE id = v_party_id AND store_id = v_store_id;

    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, table_name, record_id,
        action, new_state, created_at, timestamp
    ) VALUES (
        v_store_id, v_actor, 'receipt_vouchers', v_receipt_id::TEXT, 'receipt_vouchers', v_receipt_id::TEXT,
        CASE WHEN v_is_modify THEN 'RECEIPT_MODIFIED' ELSE 'RECEIPT_SAVED' END,
        jsonb_build_object(
            'receipt_id', v_receipt_id,
            'receipt_number', v_receipt_number,
            'party_id', v_party_id,
            'payment_mode', v_payment_mode,
            'net_total_paise', v_net_total_paise,
            'total_adjusted_paise', v_total_adjusted,
            'total_discount_paise', v_total_discount,
            'excess_on_account_paise', v_excess_paise
        ),
        NOW(), NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'idempotent_replay', FALSE,
        'receipt_id', v_receipt_id,
        'receipt_number', v_receipt_number,
        'receipt_date', v_receipt_date,
        'party_id', v_party_id,
        'payment_mode', v_payment_mode,
        'net_total_paise', v_net_total_paise,
        'total_adjusted_paise', v_total_adjusted,
        'total_discount_paise', v_total_discount,
        'excess_on_account_paise', v_excess_paise,
        'message', 'Receipt #' || v_receipt_number || ' saved successfully.'
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.save_receipt_voucher_atomic(JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.save_receipt_voucher_atomic(JSONB) TO authenticated;

NOTIFY pgrst, 'reload schema';
