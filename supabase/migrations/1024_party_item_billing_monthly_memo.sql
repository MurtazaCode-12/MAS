-- =============================================================================
-- Migration 1024: Party/Item Cleanup Schema, Case-Insensitive Areas,
-- Monthly Plain Estimate Memo Numbering (1, 2, 3...) & Zero Round-Off Policy
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Party, Invoice & Area Columns (Idempotent + Backfills)
-- -----------------------------------------------------------------------------
ALTER TABLE public.parties
    ADD COLUMN IF NOT EXISTS display_name TEXT,
    ADD COLUMN IF NOT EXISTS transport_name TEXT,
    ADD COLUMN IF NOT EXISTS contacts_json JSONB NOT NULL DEFAULT '{}'::jsonb;

-- Backfill parties.transport_name from logistics_details->>'transporter_name'
UPDATE public.parties
SET transport_name = NULLIF(TRIM(logistics_details->>'transporter_name'), '')
WHERE (transport_name IS NULL OR TRIM(transport_name) = '')
  AND COALESCE(TRIM(logistics_details->>'transporter_name'), '') <> '';

ALTER TABLE public.invoices
    ADD COLUMN IF NOT EXISTS packed_by TEXT,
    ADD COLUMN IF NOT EXISTS transport_name TEXT;

-- Backfill invoices.transport_name from transporter_name
UPDATE public.invoices
SET transport_name = NULLIF(TRIM(transporter_name), '')
WHERE (transport_name IS NULL OR TRIM(transport_name) = '')
  AND COALESCE(TRIM(transporter_name), '') <> '';

-- -----------------------------------------------------------------------------
-- 2. Areas: Deduplicate Case-Insensitive Names, Enforce RLS & Unique Index
-- -----------------------------------------------------------------------------
ALTER TABLE public.areas
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;

DO $$
DECLARE
    v_dup RECORD;
    v_keeper_id UUID;
    v_dup_ids UUID[];
BEGIN
    FOR v_dup IN
        SELECT
            store_id,
            LOWER(TRIM(name)) AS norm_name,
            ARRAY_AGG(id ORDER BY created_at ASC NULLS LAST, id ASC) AS ids
        FROM public.areas
        WHERE deleted_at IS NULL
          AND COALESCE(TRIM(name), '') <> ''
        GROUP BY store_id, LOWER(TRIM(name))
        HAVING COUNT(*) > 1
    LOOP
        v_keeper_id := v_dup.ids[1];
        v_dup_ids := v_dup.ids[2:ARRAY_LENGTH(v_dup.ids, 1)];

        -- Repoint parties referencing duplicate areas
        UPDATE public.parties
        SET area_id = v_keeper_id,
            area_name = (SELECT name FROM public.areas WHERE id = v_keeper_id),
            updated_at = NOW()
        WHERE store_id = v_dup.store_id
          AND area_id = ANY(v_dup_ids);

        -- Repoint multi-area routes referencing duplicate area UUIDs
        IF EXISTS (
            SELECT 1 FROM information_schema.columns
            WHERE table_schema = 'public' AND table_name = 'routes' AND column_name = 'area_ids'
        ) THEN
            UPDATE public.routes r
            SET area_ids = (
                SELECT ARRAY(
                    SELECT DISTINCT CASE WHEN aid = ANY(v_dup_ids) THEN v_keeper_id ELSE aid END
                    FROM UNNEST(r.area_ids) AS aid
                )
            ),
            updated_at = NOW()
            WHERE r.store_id = v_dup.store_id
              AND r.area_ids && v_dup_ids;
        END IF;

        -- Soft-delete duplicate area rows so unique index never fails
        UPDATE public.areas
        SET deleted_at = NOW(),
            is_active = FALSE
        WHERE id = ANY(v_dup_ids);
    END LOOP;
END $$;

ALTER TABLE public.areas ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Tenant isolation for areas" ON public.areas;
DROP POLICY IF EXISTS rls_areas_select ON public.areas;
CREATE POLICY rls_areas_select
    ON public.areas FOR SELECT TO authenticated
    USING (public.is_store_accessible(store_id));

DROP POLICY IF EXISTS rls_areas_insert ON public.areas;
CREATE POLICY rls_areas_insert
    ON public.areas FOR INSERT TO authenticated
    WITH CHECK (public.is_store_writable(store_id));

DROP POLICY IF EXISTS rls_areas_update ON public.areas;
CREATE POLICY rls_areas_update
    ON public.areas FOR UPDATE TO authenticated
    USING (public.is_store_writable(store_id))
    WITH CHECK (public.is_store_writable(store_id));

DROP POLICY IF EXISTS rls_areas_delete ON public.areas;
CREATE POLICY rls_areas_delete
    ON public.areas FOR DELETE TO authenticated
    USING (public.is_store_writable(store_id));

CREATE UNIQUE INDEX IF NOT EXISTS uq_areas_store_name_ci
    ON public.areas (store_id, LOWER(TRIM(name)))
    WHERE deleted_at IS NULL;

-- -----------------------------------------------------------------------------
-- 3. Monthly Estimate Memo Uniqueness & Immutable Month Helper
--    Keep PAKKA_GST unique per (store_id, invoice_number)
--    Scope KACCHA_ESTIMATE unique per (store_id, YYYY-MM, invoice_number)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.voucher_month_key(p_date DATE)
RETURNS TEXT
LANGUAGE SQL
IMMUTABLE
STRICT
AS $$
    SELECT LPAD(EXTRACT(YEAR FROM p_date)::INT::TEXT, 4, '0')
        || '-'
        || LPAD(EXTRACT(MONTH FROM p_date)::INT::TEXT, 2, '0');
$$;

DO $$
DECLARE
    v_con RECORD;
BEGIN
    -- Drop legacy global unique constraints on invoices covering (store_id, invoice_number)
    -- or (store_id, invoice_type, invoice_number) so different months can restart Memo # at 1.
    FOR v_con IN
        SELECT conname
        FROM pg_constraint
        WHERE conrelid = 'public.invoices'::regclass
          AND contype = 'u'
          AND (
              pg_get_constraintdef(oid) ILIKE '%(store_id, invoice_number)%'
              OR pg_get_constraintdef(oid) ILIKE '%(store_id, invoice_type, invoice_number)%'
          )
    LOOP
        EXECUTE format('ALTER TABLE public.invoices DROP CONSTRAINT IF EXISTS %I', v_con.conname);
    END LOOP;
END $$;

DROP INDEX IF EXISTS public.uq_invoices_store_invoice_number;

-- Non-unique fast lookup index for invoice number searches across both voucher types
CREATE INDEX IF NOT EXISTS idx_invoices_store_number_lookup
    ON public.invoices (store_id, invoice_number);

CREATE UNIQUE INDEX IF NOT EXISTS uq_invoices_store_tax_invoice_number
    ON public.invoices (store_id, invoice_number)
    WHERE invoice_type = 'PAKKA_GST';

CREATE UNIQUE INDEX IF NOT EXISTS uq_invoices_store_memo_monthly_number
    ON public.invoices (store_id, public.voucher_month_key(invoice_date), invoice_number)
    WHERE invoice_type = 'KACCHA_ESTIMATE';

-- -----------------------------------------------------------------------------
-- 4. Voucher Numbering: Monthly Plain Numbers (1, 2, 3...) for Estimate Memo,
--    Financial-Year Numbers (INV/YY-YY/0001) for Tax Invoice
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_next_voucher_number(
    p_store_id UUID,
    p_voucher_type CHARACTER VARYING,
    p_date DATE DEFAULT CURRENT_DATE
)
RETURNS CHARACTER VARYING
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_fy VARCHAR(20);
    v_month_key TEXT;
    v_seq_period VARCHAR(20);
    v_prefix VARCHAR(20);
    v_store_inv_prefix VARCHAR(20);
    v_store_memo_prefix VARCHAR(20);
    v_next_seq INT;
    v_existing_max INT := 0;
    v_padding INT := 4;
    v_seq_id UUID;
    v_full_voucher_no VARCHAR(100);
    v_exists BOOLEAN;
    v_norm_type TEXT := UPPER(COALESCE(p_voucher_type, 'ESTIMATE_MEMO'));
    v_is_memo BOOLEAN := FALSE;
BEGIN
    v_fy := public.get_financial_year(COALESCE(p_date, CURRENT_DATE));
    v_month_key := public.voucher_month_key(COALESCE(p_date, CURRENT_DATE));

    SELECT NULLIF(TRIM(invoice_prefix), ''), NULLIF(TRIM(memo_prefix), '')
    INTO v_store_inv_prefix, v_store_memo_prefix
    FROM public.stores WHERE id = p_store_id;

    IF v_norm_type IN ('TAX_INVOICE', 'PAKKA_GST', 'TAX', 'INVOICE') THEN
        v_prefix := COALESCE(v_store_inv_prefix, 'INV');
        v_seq_period := v_fy;
    ELSIF v_norm_type IN ('ESTIMATE_MEMO', 'KACCHA_ESTIMATE', 'MEMO', 'ESTIMATE') THEN
        v_is_memo := TRUE;
        v_prefix := '';
        v_seq_period := 'MEMO-' || v_month_key;
    ELSIF v_norm_type IN ('CREDIT_NOTE', 'CN') THEN
        v_prefix := 'CN';
        v_seq_period := v_fy;
    ELSIF v_norm_type IN ('DEBIT_NOTE', 'DN') THEN
        v_prefix := 'DN';
        v_seq_period := v_fy;
    ELSIF v_norm_type IN ('RECEIPT', 'PAYMENT', 'RCPT') THEN
        v_prefix := 'RCPT';
        v_seq_period := v_fy;
    ELSE
        v_prefix := UPPER(SUBSTRING(v_norm_type, 1, 3));
        v_seq_period := v_fy;
    END IF;

    IF v_is_memo THEN
        SELECT COALESCE(MAX(invoice_number::INT), 0)
        INTO v_existing_max
        FROM public.invoices
        WHERE store_id = p_store_id
          AND invoice_type = 'KACCHA_ESTIMATE'
          AND public.voucher_month_key(invoice_date) = v_month_key
          AND invoice_number ~ '^[0-9]+$'
          AND LENGTH(invoice_number) <= 9;
    END IF;

    -- Ensure sequence row exists
    INSERT INTO public.voucher_sequences (
        store_id, financial_year, voucher_type, prefix, last_seq, next_number, padding
    ) VALUES (
        p_store_id, v_seq_period, p_voucher_type, v_prefix, v_existing_max, v_existing_max + 1, CASE WHEN v_is_memo THEN 1 ELSE v_padding END
    )
    ON CONFLICT (store_id, financial_year, voucher_type) DO UPDATE SET
        prefix = EXCLUDED.prefix;

    -- Lock sequence row FOR UPDATE
    SELECT
        id,
        GREATEST(COALESCE(last_seq, 0), COALESCE(next_number, 1) - 1, v_existing_max),
        COALESCE(padding, 4),
        COALESCE(NULLIF(TRIM(prefix), ''), v_prefix)
    INTO v_seq_id, v_next_seq, v_padding, v_prefix
    FROM public.voucher_sequences
    WHERE store_id = p_store_id
      AND financial_year = v_seq_period
      AND voucher_type = p_voucher_type
    FOR UPDATE;

    -- Collision-proof increment loop
    LOOP
        v_next_seq := v_next_seq + 1;
        IF v_is_memo THEN
            v_full_voucher_no := v_next_seq::TEXT;
            SELECT EXISTS (
                SELECT 1 FROM public.invoices
                WHERE store_id = p_store_id
                  AND invoice_type = 'KACCHA_ESTIMATE'
                  AND public.voucher_month_key(invoice_date) = v_month_key
                  AND invoice_number = v_full_voucher_no
            ) INTO v_exists;
        ELSE
            v_full_voucher_no := v_prefix || '/' || v_fy || '/' || LPAD(v_next_seq::TEXT, v_padding, '0');
            IF v_norm_type IN ('TAX_INVOICE', 'PAKKA_GST', 'TAX', 'INVOICE') THEN
                SELECT EXISTS (
                    SELECT 1 FROM public.invoices
                    WHERE store_id = p_store_id
                      AND invoice_type = 'PAKKA_GST'
                      AND invoice_number = v_full_voucher_no
                ) INTO v_exists;
            ELSE
                SELECT EXISTS (
                    SELECT 1 FROM public.invoices
                    WHERE store_id = p_store_id
                      AND invoice_number = v_full_voucher_no
                ) INTO v_exists;
            END IF;
        END IF;

        EXIT WHEN NOT v_exists;
    END LOOP;

    UPDATE public.voucher_sequences
    SET last_seq = v_next_seq,
        next_number = v_next_seq + 1,
        updated_at = NOW()
    WHERE id = v_seq_id;

    RETURN v_full_voucher_no;
END;
$$;

-- Read-only preview helper for Billing UI (never consumes or mutates voucher_sequences)
CREATE OR REPLACE FUNCTION public.get_next_voucher_preview(
    p_store_id UUID,
    p_voucher_type CHARACTER VARYING,
    p_date DATE DEFAULT CURRENT_DATE
)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_target_date DATE := COALESCE(p_date, CURRENT_DATE);
    v_fy VARCHAR(20);
    v_month_key TEXT;
    v_seq_period VARCHAR(20);
    v_seq_type TEXT;
    v_prefix VARCHAR(20);
    v_store_inv_prefix VARCHAR(20);
    v_next_seq INT := 0;
    v_padding INT := 4;
    v_candidate TEXT;
    v_norm_type TEXT := UPPER(COALESCE(p_voucher_type, 'KACCHA_ESTIMATE'));
BEGIN
    PERFORM public.assert_store_access(p_store_id, NULL, NULL, FALSE);

    v_fy := public.get_financial_year(v_target_date);
    v_month_key := public.voucher_month_key(v_target_date);

    IF v_norm_type IN ('PAKKA_GST', 'TAX_INVOICE', 'TAX', 'INVOICE') THEN
        v_seq_type := 'TAX_INVOICE';
        v_seq_period := v_fy;

        SELECT NULLIF(TRIM(invoice_prefix), '')
        INTO v_store_inv_prefix
        FROM public.stores WHERE id = p_store_id;

        v_prefix := COALESCE(v_store_inv_prefix, 'INV');

        SELECT
            GREATEST(COALESCE(last_seq, 0), COALESCE(next_number, 1) - 1),
            COALESCE(padding, 4),
            COALESCE(NULLIF(TRIM(prefix), ''), v_prefix)
        INTO v_next_seq, v_padding, v_prefix
        FROM public.voucher_sequences
        WHERE store_id = p_store_id
          AND financial_year = v_seq_period
          AND voucher_type = v_seq_type;

        v_next_seq := COALESCE(v_next_seq, 0);
        LOOP
            v_next_seq := v_next_seq + 1;
            v_candidate := v_prefix || '/' || v_fy || '/' || LPAD(v_next_seq::TEXT, v_padding, '0');
            EXIT WHEN NOT EXISTS (
                SELECT 1 FROM public.invoices
                WHERE store_id = p_store_id
                  AND invoice_type = 'PAKKA_GST'
                  AND invoice_number = v_candidate
            );
        END LOOP;
        RETURN v_candidate;
    ELSE
        v_seq_type := 'ESTIMATE_MEMO';
        v_seq_period := 'MEMO-' || v_month_key;

        SELECT COALESCE(MAX(invoice_number::INT), 0)
        INTO v_next_seq
        FROM public.invoices
        WHERE store_id = p_store_id
          AND invoice_type = 'KACCHA_ESTIMATE'
          AND public.voucher_month_key(invoice_date) = v_month_key
          AND invoice_number ~ '^[0-9]+$'
          AND LENGTH(invoice_number) <= 9;

        SELECT GREATEST(v_next_seq, COALESCE(last_seq, 0), COALESCE(next_number, 1) - 1)
        INTO v_next_seq
        FROM public.voucher_sequences
        WHERE store_id = p_store_id
          AND financial_year = v_seq_period
          AND voucher_type = v_seq_type;

        v_next_seq := COALESCE(v_next_seq, 0);
        LOOP
            v_next_seq := v_next_seq + 1;
            v_candidate := v_next_seq::TEXT;
            EXIT WHEN NOT EXISTS (
                SELECT 1 FROM public.invoices
                WHERE store_id = p_store_id
                  AND invoice_type = 'KACCHA_ESTIMATE'
                  AND public.voucher_month_key(invoice_date) = v_month_key
                  AND invoice_number = v_candidate
            );
        END LOOP;
        RETURN v_candidate;
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.get_next_voucher_preview(UUID, CHARACTER VARYING, DATE) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_next_voucher_preview(UUID, CHARACTER VARYING, DATE) TO authenticated;

-- -----------------------------------------------------------------------------
-- 5. Authoritative create_invoice_atomic Update:
--    - Monthly plain sequential Estimate Memo numbers (1, 2, 3...)
--    - Zero automatic Round-Off (exact decimal totals)
--    - Persists packed_by and transport_name (alongside transporter_name)
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.create_invoice_atomic(p_payload JSONB)
RETURNS JSONB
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
    v_idempotency_key := NULLIF(TRIM(COALESCE(p_payload->>'idempotency_key', '')), '');
    v_client_bill_id := NULLIF(TRIM(COALESCE(p_payload->>'client_bill_id', '')), '');

    IF v_idempotency_key IS NOT NULL OR v_client_bill_id IS NOT NULL THEN
        SELECT
            id, invoice_number, invoice_type, payment_status,
            COALESCE(grand_total_paise, total_paise, 0) AS total_val,
            COALESCE(paid_amount_paise, 0) AS paid_val,
            COALESCE(balance_amount_paise, 0) AS balance_val
        INTO v_existing_inv
        FROM public.invoices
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

    v_pos_mode := COALESCE(p_payload->>'pos_mode', 'RETAIL');
    v_payment_mode := COALESCE(p_payload->>'payment_mode', 'CASH');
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

    SELECT state_code INTO v_party_state FROM public.parties WHERE id = v_party_id AND store_id = v_store_id;

    IF v_store_state IS NOT NULL AND v_party_state IS NOT NULL AND v_store_state <> v_party_state THEN
        v_is_interstate := TRUE;
    END IF;

    v_notes := p_payload->>'notes';
    v_packed_by := NULLIF(TRIM(COALESCE(p_payload->>'packed_by', '')), '');
    v_transporter_name := NULLIF(TRIM(COALESCE(p_payload->>'transport_name', p_payload->>'transporter_name', '')), '');
    v_lr_number := p_payload->>'lr_number';
    v_vehicle_number := p_payload->>'vehicle_number';
    v_dispatch_mode := COALESCE(p_payload->>'dispatch_mode', 'ROAD');
    v_packing_charges := GREATEST(0, COALESCE((p_payload->>'packing_charges_paise')::BIGINT, 0));
    v_handling_charges := GREATEST(0, COALESCE((p_payload->>'handling_charges_paise')::BIGINT, 0));
    v_freight_charges := GREATEST(0, COALESCE((p_payload->>'freight_charges_paise')::BIGINT, 0));
    v_transport_charges := GREATEST(0, COALESCE((p_payload->>'transport_charges_paise')::BIGINT, 0));
    v_addl_disc_type := COALESCE(p_payload->>'additional_discount_type', p_payload->>'invoice_discount_type', 'PERCENT');
    v_addl_disc_val := GREATEST(0, COALESCE((p_payload->>'additional_discount_value')::NUMERIC, (p_payload->>'invoice_discount_value')::NUMERIC, 0));
    v_addl_disc_paise := GREATEST(0, COALESCE((p_payload->>'additional_discount_paise')::BIGINT, (p_payload->>'invoice_discount_paise')::BIGINT, 0));

    IF p_payload->>'salesman_id' IS NOT NULL AND (p_payload->>'salesman_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_salesman_id := (p_payload->>'salesman_id')::UUID;
    END IF;
    IF p_payload->>'warehouse_id' IS NOT NULL AND (p_payload->>'warehouse_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_warehouse_id := (p_payload->>'warehouse_id')::UUID;
    END IF;
    IF p_payload->>'sales_order_id' IS NOT NULL AND (p_payload->>'sales_order_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
        v_sales_order_id := (p_payload->>'sales_order_id')::UUID;
    END IF;

    -- =========================================================================
    -- Authoritative Server-Side Numbering (Atomic Upsert-Increment + Lock)
    -- - PAKKA_GST: Financial-year scoped (INV/YY-YY/0001)
    -- - KACCHA_ESTIMATE: Calendar-month scoped plain numbers (1, 2, 3...)
    -- =========================================================================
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

    -- =========================================================================
    -- Deadlock-Free Deterministic Ascending UUID Locking (ORDER BY id ASC FOR UPDATE)
    -- =========================================================================
    v_items := p_payload->'items';
    IF v_track_stock AND v_items IS NOT NULL AND jsonb_array_length(v_items) > 0 THEN
        -- Lock distinct product_sizes ascending
        FOR v_lock_rec IN
            SELECT DISTINCT (el->>'size_id')::UUID AS id
            FROM jsonb_array_elements(v_items) AS el
            WHERE (el->>'size_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
            ORDER BY id ASC
        LOOP
            PERFORM 1 FROM public.product_sizes WHERE id = v_lock_rec.id FOR UPDATE;
        END LOOP;

        -- Lock distinct product_variants ascending
        FOR v_lock_rec IN
            SELECT DISTINCT (el->>'variant_id')::UUID AS id
            FROM jsonb_array_elements(v_items) AS el
            WHERE (el->>'variant_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
            ORDER BY id ASC
        LOOP
            PERFORM 1 FROM public.product_variants WHERE id = v_lock_rec.id FOR UPDATE;
        END LOOP;

        -- Lock distinct products ascending & validate oversell policy when allow_negative_stock = FALSE
        FOR v_req_rec IN
            SELECT
                (el->>'product_id')::UUID AS id,
                SUM(
                    COALESCE((el->>'quantity_billed')::NUMERIC, (el->>'quantity')::NUMERIC, (el->>'qty')::NUMERIC, 1)
                    * COALESCE((el->>'conversion_multiplier')::NUMERIC, 1.0)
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
                        COALESCE((el->>'quantity_billed')::NUMERIC, (el->>'quantity')::NUMERIC, (el->>'qty')::NUMERIC, 1)
                        * COALESCE((el->>'conversion_multiplier')::NUMERIC, 1.0)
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

    -- =========================================================================
    -- Sanitize Estimate Memo vs Compute Authoritative Tax Invoice Header Totals
    -- =========================================================================
    v_subtotal_paise := COALESCE((p_payload->>'subtotal_paise')::BIGINT, 0);
    v_taxable_paise := COALESCE((p_payload->>'taxable_paise')::BIGINT, (p_payload->>'taxable_value_paise')::BIGINT, 0);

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

    v_total_paise := COALESCE((p_payload->>'grand_total_paise')::BIGINT, (p_payload->>'total_paise')::BIGINT, 0);
    -- Round-off disabled by policy (exact decimal totals)
    v_round_off_paise := 0;

    -- Pre-compute authoritative item tax & taxable totals BEFORE single immutable INSERT into invoices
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

            v_item_qty := COALESCE((v_item->>'quantity_billed')::NUMERIC, (v_item->>'quantity')::NUMERIC, (v_item->>'qty')::NUMERIC, 1);
            v_item_rate_paise := COALESCE((v_item->>'unit_rate_paise')::BIGINT, (v_item->>'rate_paise')::BIGINT, 0);
            v_item_total_paise := COALESCE((v_item->>'total_item_paise')::BIGINT, (v_item->>'total_paise')::BIGINT, ROUND(v_item_qty * v_item_rate_paise)::BIGINT);
            v_item_taxable_paise := COALESCE((v_item->>'taxable_value_paise')::BIGINT, (v_item->>'taxable_paise')::BIGINT, v_item_total_paise);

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
                v_item_tax_rate := COALESCE((v_item->>'gst_rate')::NUMERIC, (v_item->>'tax_rate')::NUMERIC, v_var_gst, v_size_gst, v_prod_gst, 0);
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

    -- Finalize header totals cleanly BEFORE insert (exact totals, zero round-off)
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

    -- Recompute clamped payment splits using authoritative v_total_paise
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

    -- Single immutable INSERT into public.invoices with finalized figures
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
        packing_charges_paise, handling_charges_paise, freight_charges_paise, freight_gst_rate, freight_gst_paise,
        transport_charges_paise, transport_gst_rate, transport_gst_paise,
        salesman_id, warehouse_id, sales_order_id, created_by, status, created_at, updated_at
    ) VALUES (
        gen_random_uuid(), v_store_id, v_invoice_type, v_pos_mode, v_invoice_number, v_invoice_date,
        v_party_id, v_payment_mode, v_payment_status, v_total_paise, v_total_paise,
        v_paid_paise, v_balance_paise,
        v_subtotal_paise, v_taxable_paise, v_taxable_paise, v_addl_disc_paise,
        v_addl_disc_type, v_addl_disc_val, v_addl_disc_paise,
        v_addl_disc_type, v_addl_disc_val, v_addl_disc_paise,
        v_cgst_paise, v_sgst_paise, v_igst_paise, v_tax_paise, 0,
        v_cash_tendered_paise, v_change_returned_paise,
        v_notes, v_client_ref, v_idempotency_key, v_client_bill_id,
        v_packed_by, v_transporter_name, v_transporter_name, v_lr_number, v_vehicle_number, v_dispatch_mode,
        v_packing_charges, v_handling_charges, v_freight_charges, v_freight_gst_rate, v_freight_gst_paise,
        v_transport_charges, v_transport_gst_rate, v_transport_gst_paise,
        v_salesman_id, v_warehouse_id, v_sales_order_id, v_actor_uid, 'ACTIVE', NOW(), NOW()
    ) RETURNING id INTO v_invoice_id;

    -- =========================================================================
    -- Process Line Items with Exact Intra-State CGST === SGST Math
    -- =========================================================================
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

            v_item_uom_id := 'e0000000-0000-0000-0000-000000000001'::UUID;
            IF (v_item->>'uom_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                v_item_uom_id := (v_item->>'uom_id')::UUID;
            END IF;

            v_item_qty := COALESCE((v_item->>'quantity_billed')::NUMERIC, (v_item->>'quantity')::NUMERIC, (v_item->>'qty')::NUMERIC, 1);
            v_item_multiplier := COALESCE((v_item->>'conversion_multiplier')::NUMERIC, 1.0);
            v_item_base_qty := v_item_qty * v_item_multiplier;
            v_item_rate_paise := COALESCE((v_item->>'unit_rate_paise')::BIGINT, (v_item->>'rate_paise')::BIGINT, 0);
            v_item_total_paise := COALESCE((v_item->>'total_item_paise')::BIGINT, (v_item->>'total_paise')::BIGINT, ROUND(v_item_qty * v_item_rate_paise)::BIGINT);
            v_item_taxable_paise := COALESCE((v_item->>'taxable_value_paise')::BIGINT, (v_item->>'taxable_paise')::BIGINT, v_item_total_paise);
            v_item_disc_type := COALESCE(v_item->>'discount_type', 'PERCENT');
            v_item_disc_val := COALESCE((v_item->>'discount_value')::NUMERIC, 0);
            v_item_disc_amount_paise := COALESCE((v_item->>'discount_amount_paise')::BIGINT, (v_item->>'discount_paise')::BIGINT, 0);
            v_item_tier_level := COALESCE((v_item->>'tier_level')::INT, 1);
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
                v_item_tax_rate := COALESCE(
                    (v_item->>'gst_rate')::NUMERIC,
                    (v_item->>'tax_rate')::NUMERIC,
                    v_var_gst,
                    v_size_gst,
                    v_prod_gst,
                    0
                );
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
                INSERT INTO public.products (id, store_id, name, hsn_code, gst_rate, current_stock_base_qty, taxable_rate_paise, memo_rate_paise, is_active)
                VALUES (v_item_product_id, v_store_id, v_item_desc, COALESCE(v_item_hsn, ''), v_item_tax_rate, 0, v_item_rate_paise, v_item_rate_paise, TRUE)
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

    -- =========================================================================
    -- Double-Entry Ledger Posting (Using Statutory System Account Codes)
    -- =========================================================================
    v_ledger_book := CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX' ELSE 'MEMO' END;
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

    -- =========================================================================
    -- Hard Synchronous Double-Entry Zero-Sum Guard
    -- =========================================================================
    SELECT COALESCE(SUM(debit_paise - credit_paise), 0)
    INTO v_ledger_diff
    FROM public.ledger_entries
    WHERE store_id = v_store_id AND voucher_id = v_invoice_id;

    IF v_ledger_diff <> 0 THEN
        RAISE EXCEPTION 'DOUBLE_ENTRY_IMBALANCE: Debits do not equal Credits (diff = % paise) for voucher %.',
            v_ledger_diff, v_invoice_number;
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
        'is_backdated', (v_invoice_date < CURRENT_DATE),
        'message', 'Invoice created and posted to ledger atomically.'
    );
END;
$function$;

NOTIFY pgrst, 'reload schema';
