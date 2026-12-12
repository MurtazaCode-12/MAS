-- =============================================================================
-- Migration 1008: Accounting Logic, Float-Free Math, Atomic Reversals,
-- Concurrency Hardening, Voiding Paid-Memo Guard & 4-Way Tax Parity
-- =============================================================================

-- 1. Stock overselling policy column on stores and store_settings (default TRUE for traders)
ALTER TABLE public.stores
    ADD COLUMN IF NOT EXISTS allow_negative_stock BOOLEAN NOT NULL DEFAULT TRUE;

ALTER TABLE public.store_settings
    ADD COLUMN IF NOT EXISTS allow_negative_stock BOOLEAN NOT NULL DEFAULT TRUE;

-- 2. Physical uniqueness guarantee on (store_id, invoice_number)
CREATE UNIQUE INDEX IF NOT EXISTS uq_invoices_store_invoice_number
    ON public.invoices (store_id, invoice_number);

-- =============================================================================
-- 3. Authoritative create_invoice_atomic (Concurrency-Safe Numbering,
-- Deadlock-Free Stock Locking, Zero CGST/SGST Split Drift, No Freight GST
-- Double-Counting & Synchronous Double-Entry Zero-Sum Guard)
-- =============================================================================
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
    v_transporter_name VARCHAR(100);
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
    v_packed_by := p_payload->>'packed_by';
    v_transporter_name := p_payload->>'transporter_name';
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
    -- Completely ignores frontend preview number; keeps it only in client_ref.
    -- =========================================================================
    IF v_invoice_type = 'PAKKA_GST' THEN
        v_voucher_seq_type := 'TAX_INVOICE';
        v_prefix := COALESCE(v_store_inv_prefix, 'INV');
    ELSE
        v_voucher_seq_type := 'ESTIMATE_MEMO';
        v_prefix := COALESCE(v_store_memo_prefix, 'EST');
    END IF;

    INSERT INTO public.voucher_sequences (
        store_id, financial_year, voucher_type, prefix, last_seq, next_number, padding
    ) VALUES (
        v_store_id, v_fy, v_voucher_seq_type, v_prefix, 1, 2, 4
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
        WHERE store_id = v_store_id AND invoice_number = v_invoice_number
    ) LOOP
        v_next_seq := v_next_seq + 1;
        v_invoice_number := v_prefix || '/' || v_fy || '/' || LPAD(v_next_seq::TEXT, v_padding, '0');
        UPDATE public.voucher_sequences
        SET last_seq = v_next_seq,
            next_number = v_next_seq + 1,
            updated_at = NOW()
        WHERE id = v_seq_id;
    END LOOP;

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
    v_round_off_paise := COALESCE((p_payload->>'round_off_paise')::BIGINT, 0);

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

    -- Finalize header totals cleanly BEFORE insert (NO double counting of freight/transport GST!)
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
            v_round_off_paise := (ROUND(v_gross_payable / 100.0)::BIGINT * 100) - v_gross_payable;
            v_total_paise := v_gross_payable + v_round_off_paise;
        END IF;
    ELSE
        v_cgst_paise := 0;
        v_sgst_paise := 0;
        v_igst_paise := 0;
        v_tax_paise := 0;
        IF v_sum_item_taxable > 0 THEN
            v_gross_payable := v_sum_item_taxable + v_packing_charges + v_handling_charges + v_freight_charges + v_transport_charges;
            IF v_total_paise = 0 THEN
                v_round_off_paise := (ROUND(v_gross_payable / 100.0)::BIGINT * 100) - v_gross_payable;
                v_total_paise := v_gross_payable + v_round_off_paise;
            ELSE
                v_round_off_paise := COALESCE((p_payload->>'round_off_paise')::BIGINT, (ROUND(v_gross_payable / 100.0)::BIGINT * 100) - v_gross_payable);
            END IF;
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

    -- Single immutable INSERT into public.invoices with finalized statutory figures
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
        packed_by, transporter_name, lr_number, vehicle_number, dispatch_mode,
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
        v_cgst_paise, v_sgst_paise, v_igst_paise, v_tax_paise, v_round_off_paise,
        v_cash_tendered_paise, v_change_returned_paise,
        v_notes, v_client_ref, v_idempotency_key, v_client_bill_id,
        v_packed_by, v_transporter_name, v_lr_number, v_vehicle_number, v_dispatch_mode,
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
                        -- Exact Intra-State CGST = SGST = ROUND_HALF_UP(taxable * (rate / 2) / 100)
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
        v_invoice_date, v_sales_account_id, NULL, 0, (v_total_paise - v_tax_paise - v_round_off_paise),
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

    IF v_round_off_paise != 0 THEN
        IF v_round_off_paise > 0 THEN
            INSERT INTO public.ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise,
                narration, is_reversal, created_by, created_at
            ) VALUES (
                v_store_id, v_ledger_book, v_invoice_id, v_invoice_number,
                CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
                v_invoice_date, v_round_off_account_id, NULL, 0, v_round_off_paise,
                'Round Off Adjustment on #' || v_invoice_number, FALSE, v_actor_uid, NOW()
            );
        ELSE
            INSERT INTO public.ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise,
                narration, is_reversal, created_by, created_at
            ) VALUES (
                v_store_id, v_ledger_book, v_invoice_id, v_invoice_number,
                CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
                v_invoice_date, v_round_off_account_id, NULL, ABS(v_round_off_paise), 0,
                'Round Off Adjustment on #' || v_invoice_number, FALSE, v_actor_uid, NOW()
            );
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
        'round_off_paise', v_round_off_paise,
        'grand_total_paise', v_total_paise,
        'total_paise', v_total_paise,
        'paid_amount_paise', v_paid_paise,
        'balance_due_paise', v_balance_paise,
        'balance_amount_paise', v_balance_paise,
        'is_backdated', (v_invoice_date < CURRENT_DATE),
        'message', 'Invoice created and posted to ledger atomically.'
    );
END;
$function$;

-- =============================================================================
-- 4. Atomic Estimate Memo Voiding with Paid-Receipt Reversal & Zero-Sum Guard
-- =============================================================================
CREATE OR REPLACE FUNCTION public.void_estimate_memo_atomic(
    p_store_id UUID,
    p_invoice_id UUID,
    p_reason TEXT DEFAULT 'Voided from Master Bill Register',
    p_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor UUID := auth.uid();
    v_inv RECORD;
    v_item RECORD;
    v_bp RECORD;
    v_items_payload JSONB;
    v_party_name VARCHAR(255);
    v_curr_stock NUMERIC;
    v_memo_sales_acc UUID;
    v_debtors_acc UUID;
    v_round_off_acc UUID;
    v_cash_acc UUID;
    v_bank_acc UUID;
    v_track_stock BOOLEAN := TRUE;
    v_round_off_paise BIGINT := 0;
    v_sales_rev_paise BIGINT := 0;
    v_reversed_payments_paise BIGINT := 0;
    v_residual_paid_paise BIGINT := 0;
    v_void_vno TEXT;
    v_rev_vno TEXT;
    v_ledger_diff BIGINT := 0;
BEGIN
    PERFORM public.assert_store_access(p_store_id, 'vouchers.delete', 'estimate_memo_mode', TRUE);

    SELECT COALESCE(track_stock, TRUE) INTO v_track_stock FROM public.stores WHERE id = p_store_id;

    SELECT * INTO v_inv
    FROM public.invoices
    WHERE id = p_invoice_id AND store_id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Record not found or access denied.';
    END IF;

    IF v_inv.status IN ('VOIDED', 'CANCELLED') THEN
        RAISE EXCEPTION 'Document % is already voided.', v_inv.invoice_number;
    END IF;

    IF v_inv.invoice_type = 'PAKKA_GST' THEN
        RAISE EXCEPTION 'Statutory Tax Invoices cannot be voided. Issue a Credit Note or execute cancellation.';
    END IF;

    SELECT name INTO v_party_name FROM public.parties WHERE id = v_inv.party_id AND store_id = p_store_id;

    SELECT jsonb_agg(to_jsonb(i)) INTO v_items_payload
    FROM public.invoice_items i
    WHERE i.invoice_id = p_invoice_id;

    INSERT INTO public.voided_documents_archive (
        store_id, document_type, document_id, document_number,
        party_id, party_name, total_paise, deleted_by, deleted_at,
        deletion_reason, document_payload
    ) VALUES (
        p_store_id, 'ESTIMATE_MEMO', v_inv.id, v_inv.invoice_number,
        v_inv.party_id, v_party_name, v_inv.total_paise, v_actor, NOW(),
        COALESCE(p_reason, 'Voided from Master Bill Register / Recovery Desk'),
        jsonb_build_object('header', to_jsonb(v_inv), 'items', v_items_payload)
    );

    -- Lock & restore stock in deterministic ascending UUID order
    IF v_track_stock THEN
        FOR v_item IN
            SELECT * FROM public.invoice_items
            WHERE invoice_id = p_invoice_id
            ORDER BY product_id ASC, size_id ASC NULLS LAST
        LOOP
            IF v_item.product_id IS NOT NULL THEN
                UPDATE public.products
                SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted,
                    updated_at = NOW()
                WHERE id = v_item.product_id AND store_id = p_store_id
                RETURNING current_stock_base_qty INTO v_curr_stock;
            END IF;

            IF v_item.size_id IS NOT NULL THEN
                UPDATE public.product_sizes
                SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted
                WHERE id = v_item.size_id AND store_id = p_store_id;
            END IF;

            IF v_item.variant_id IS NOT NULL THEN
                UPDATE public.product_variants
                SET current_stock_base_qty = current_stock_base_qty + v_item.base_quantity_deducted
                WHERE id = v_item.variant_id AND store_id = p_store_id;
            END IF;

            INSERT INTO public.stock_movements (
                id, store_id, product_id, variant_id, size_id, warehouse_id,
                movement_type, reference_type, reference_id, reference_number,
                quantity_base_units, unit_cost_paise, balance_after_base_units,
                notes, created_by, created_at
            ) VALUES (
                gen_random_uuid(), p_store_id, v_item.product_id, v_item.variant_id, v_item.size_id, v_inv.warehouse_id,
                'VOID_RETURN', 'ESTIMATE_MEMO', v_inv.id, v_inv.invoice_number,
                v_item.base_quantity_deducted, v_item.unit_rate_paise, COALESCE(v_curr_stock, 0),
                'Stock restored upon voiding Estimate Memo #' || v_inv.invoice_number, v_actor, NOW()
            );
        END LOOP;
    END IF;

    v_debtors_acc := public.get_ledger_account_id(p_store_id, 'ACC-DEBTORS');
    v_round_off_acc := public.get_ledger_account_id(p_store_id, 'ACC-ROUNDOFF');
    v_cash_acc := public.get_ledger_account_id(p_store_id, 'ACC-CASH');
    v_bank_acc := public.get_ledger_account_id(p_store_id, 'ACC-BANK');

    -- Match exact original sales account credited for this voucher
    SELECT le.account_id INTO v_memo_sales_acc
    FROM public.ledger_entries le
    JOIN public.ledger_accounts la ON la.id = le.account_id
    WHERE le.store_id = p_store_id
      AND le.voucher_id = v_inv.id
      AND le.credit_paise > 0
      AND la.code IN ('ACC-SALES-MEMO', 'ACC-SALES', 'ACC-SALES-TAX')
    LIMIT 1;

    IF v_memo_sales_acc IS NULL THEN
        v_memo_sales_acc := public.get_ledger_account_id(p_store_id, 'ACC-SALES-MEMO');
    END IF;

    -- Atomically reverse any linked receipts if paid_amount_paise > 0 so Cash/Bank & Debtors leave zero orphans
    IF COALESCE(v_inv.paid_amount_paise, 0) > 0 THEN
        FOR v_bp IN
            SELECT * FROM public.bill_payments
            WHERE store_id = p_store_id AND invoice_id = p_invoice_id
            ORDER BY created_at ASC
        LOOP
            v_rev_vno := 'REV-' || v_bp.payment_number;
            INSERT INTO public.ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
            ) VALUES (
                p_store_id, 'MEMO', v_inv.id, v_rev_vno, 'RECEIPT_REVERSAL',
                CURRENT_DATE, v_debtors_acc, v_inv.party_id, v_bp.amount_paise, 0,
                'REVERSAL: Receipt #' || v_bp.payment_number || ' due to Void #' || v_inv.invoice_number, TRUE, v_actor, NOW()
            ), (
                p_store_id, 'MEMO', v_inv.id, v_rev_vno, 'RECEIPT_REVERSAL',
                CURRENT_DATE,
                CASE WHEN v_bp.payment_mode IN ('BANK_TRANSFER', 'BANK', 'UPI', 'CHEQUE') THEN v_bank_acc ELSE v_cash_acc END,
                v_inv.party_id, 0, v_bp.amount_paise,
                'REVERSAL: Refunded Receipt #' || v_bp.payment_number || ' on Void #' || v_inv.invoice_number, TRUE, v_actor, NOW()
            );
            v_reversed_payments_paise := v_reversed_payments_paise + v_bp.amount_paise;
        END LOOP;

        v_residual_paid_paise := GREATEST(0, COALESCE(v_inv.paid_amount_paise, 0) - v_reversed_payments_paise);
        IF v_residual_paid_paise > 0 THEN
            v_rev_vno := 'REV-CASH-' || v_inv.invoice_number;
            INSERT INTO public.ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
            ) VALUES (
                p_store_id, 'MEMO', v_inv.id, v_rev_vno, 'RECEIPT_REVERSAL',
                CURRENT_DATE, v_debtors_acc, v_inv.party_id, v_residual_paid_paise, 0,
                'REVERSAL: Paid amount on Void #' || v_inv.invoice_number, TRUE, v_actor, NOW()
            ), (
                p_store_id, 'MEMO', v_inv.id, v_rev_vno, 'RECEIPT_REVERSAL',
                CURRENT_DATE, v_cash_acc, v_inv.party_id, 0, v_residual_paid_paise,
                'REVERSAL: Cash refunded on Void #' || v_inv.invoice_number, TRUE, v_actor, NOW()
            );
        END IF;
    END IF;

    -- Reverse original Memo Sale & Round-Off (guaranteed zero-sum!)
    v_round_off_paise := COALESCE(v_inv.round_off_paise, 0);
    v_sales_rev_paise := COALESCE(v_inv.total_paise, 0) - v_round_off_paise;
    v_void_vno := 'VOID-' || v_inv.invoice_number;

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
    ) VALUES (
        p_store_id, 'MEMO', v_inv.id, v_void_vno, 'SALE_REVERSAL',
        CURRENT_DATE, v_memo_sales_acc, v_inv.party_id, v_sales_rev_paise, 0,
        'REVERSAL: Voided Estimate Memo #' || v_inv.invoice_number, TRUE, v_actor, NOW()
    );

    IF v_round_off_paise > 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            p_store_id, 'MEMO', v_inv.id, v_void_vno, 'SALE_REVERSAL',
            CURRENT_DATE, v_round_off_acc, NULL, v_round_off_paise, 0,
            'REVERSAL: Round-Off on Void #' || v_inv.invoice_number, TRUE, v_actor, NOW()
        );
    ELSIF v_round_off_paise < 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            p_store_id, 'MEMO', v_inv.id, v_void_vno, 'SALE_REVERSAL',
            CURRENT_DATE, v_round_off_acc, NULL, 0, ABS(v_round_off_paise),
            'REVERSAL: Round-Off on Void #' || v_inv.invoice_number, TRUE, v_actor, NOW()
        );
    END IF;

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
    ) VALUES (
        p_store_id, 'MEMO', v_inv.id, v_void_vno, 'SALE_REVERSAL',
        CURRENT_DATE, v_debtors_acc, v_inv.party_id, 0, v_inv.total_paise,
        'REVERSAL: Voided Estimate Memo #' || v_inv.invoice_number, TRUE, v_actor, NOW()
    );

    UPDATE public.invoices
    SET status = 'VOIDED',
        paid_amount_paise = 0,
        balance_amount_paise = 0,
        payment_status = 'VOIDED',
        void_reason = COALESCE(p_reason, 'Voided by user'),
        voided_by = v_actor,
        voided_at = NOW(),
        notes = COALESCE(notes, '') || ' [VOIDED: ' || COALESCE(p_reason, 'Voided by user') || ' at ' || NOW() || ']',
        updated_at = NOW()
    WHERE id = p_invoice_id AND store_id = p_store_id;

    IF v_inv.party_id IS NOT NULL AND COALESCE(v_inv.balance_amount_paise, 0) > 0 THEN
        UPDATE public.parties
        SET current_balance_paise = GREATEST(0, COALESCE(current_balance_paise, 0) - v_inv.balance_amount_paise),
            updated_at = NOW()
        WHERE id = v_inv.party_id AND store_id = p_store_id;
    END IF;

    -- Hard Double-Entry Zero-Sum Guard
    SELECT COALESCE(SUM(debit_paise - credit_paise), 0)
    INTO v_ledger_diff
    FROM public.ledger_entries
    WHERE store_id = p_store_id AND voucher_id = v_inv.id;

    IF v_ledger_diff <> 0 THEN
        RAISE EXCEPTION 'DOUBLE_ENTRY_IMBALANCE: Void reversal does not balance (diff = % paise) for %.',
            v_ledger_diff, v_inv.invoice_number;
    END IF;

    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, table_name, record_id,
        action, new_state, created_at, timestamp
    ) VALUES (
        p_store_id, v_actor, 'invoices', v_inv.id::TEXT, 'invoices', v_inv.id::TEXT,
        'ESTIMATE_MEMO_VOIDED',
        jsonb_build_object(
            'actor_user_id', v_actor,
            'store_id', p_store_id,
            'target_id', v_inv.id,
            'invoice_number', v_inv.invoice_number,
            'reason', COALESCE(p_reason, 'Voided from Master Bill Register'),
            'restored_amount_paise', v_inv.total_paise,
            'reversed_paid_paise', COALESCE(v_inv.paid_amount_paise, 0),
            'created_at', NOW()
        ),
        NOW(), NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'document_id', v_inv.id,
        'document_number', v_inv.invoice_number,
        'status', 'VOIDED',
        'restored_amount_paise', v_inv.total_paise,
        'reversed_paid_paise', COALESCE(v_inv.paid_amount_paise, 0)
    );
END;
$function$;

-- =============================================================================
-- 5. Atomic edit_estimate_memo_atomic (Strictly Rejects PAKKA_GST Edits;
-- Reverses Old Stock & Ledger + Posts Updated Stock & Ledger Atomically)
-- =============================================================================
CREATE OR REPLACE FUNCTION public.edit_estimate_memo_atomic(p_payload JSONB)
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
    v_old_item RECORD;
    v_items JSONB;
    v_item JSONB;
    v_idx INT;
    v_track_stock BOOLEAN := TRUE;
    v_allow_negative_stock BOOLEAN := TRUE;
    v_new_total_paise BIGINT := 0;
    v_new_subtotal_paise BIGINT := 0;
    v_new_round_off_paise BIGINT := 0;
    v_new_paid_paise BIGINT := 0;
    v_new_balance_paise BIGINT := 0;
    v_old_balance_paise BIGINT := 0;
    v_new_payment_status VARCHAR(20);
    v_packing_charges BIGINT := 0;
    v_handling_charges BIGINT := 0;
    v_freight_charges BIGINT := 0;
    v_transport_charges BIGINT := 0;
    v_addl_disc_paise BIGINT := 0;
    v_sum_item_net BIGINT := 0;
    v_item_product_id UUID;
    v_item_variant_id UUID;
    v_item_size_id UUID;
    v_item_uom_id UUID;
    v_item_qty NUMERIC;
    v_item_multiplier NUMERIC;
    v_item_base_qty NUMERIC;
    v_item_rate_paise BIGINT;
    v_item_total_paise BIGINT;
    v_item_disc_type VARCHAR(20);
    v_item_disc_val NUMERIC;
    v_item_disc_amount_paise BIGINT;
    v_item_desc TEXT;
    v_curr_stock NUMERIC;
    v_memo_sales_acc UUID;
    v_debtors_acc UUID;
    v_round_off_acc UUID;
    v_rev_vno TEXT;
    v_edit_vno TEXT;
    v_edit_seq INT;
    v_old_round_off BIGINT := 0;
    v_ledger_diff BIGINT := 0;
    v_lock_rec RECORD;
    v_req_rec RECORD;
    v_gross_payable BIGINT := 0;
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    v_invoice_id := (p_payload->>'invoice_id')::UUID;
    PERFORM public.assert_store_access(v_store_id, 'vouchers.edit', 'estimate_memo_mode', TRUE);

    SELECT COALESCE(track_stock, TRUE), COALESCE(allow_negative_stock, TRUE)
    INTO v_track_stock, v_allow_negative_stock
    FROM public.stores WHERE id = v_store_id;

    SELECT * INTO v_inv
    FROM public.invoices
    WHERE id = v_invoice_id AND store_id = v_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Record not found or access denied.';
    END IF;
    IF v_inv.invoice_type = 'PAKKA_GST' THEN
        RAISE EXCEPTION 'MCA_IMMUTABLE: Finalized Tax Invoices cannot be edited. Issue a Credit Note or Debit Note instead.';
    END IF;
    IF v_inv.status IN ('VOIDED', 'CANCELLED') THEN
        RAISE EXCEPTION 'Cannot edit a voided or cancelled Estimate Memo.';
    END IF;

    v_items := p_payload->'items';
    IF v_items IS NULL OR jsonb_array_length(v_items) = 0 THEN
        RAISE EXCEPTION 'Estimate Memo must contain at least one item.';
    END IF;

    -- Lock & restore old stock deltas first (append-only stock_movements)
    IF v_track_stock THEN
        FOR v_old_item IN
            SELECT * FROM public.invoice_items
            WHERE invoice_id = v_invoice_id
            ORDER BY product_id ASC, size_id ASC NULLS LAST
        LOOP
            IF v_old_item.product_id IS NOT NULL THEN
                UPDATE public.products
                SET current_stock_base_qty = current_stock_base_qty + v_old_item.base_quantity_deducted,
                    updated_at = NOW()
                WHERE id = v_old_item.product_id AND store_id = v_store_id
                RETURNING current_stock_base_qty INTO v_curr_stock;
            END IF;
            IF v_old_item.size_id IS NOT NULL THEN
                UPDATE public.product_sizes
                SET current_stock_base_qty = current_stock_base_qty + v_old_item.base_quantity_deducted
                WHERE id = v_old_item.size_id AND store_id = v_store_id;
            END IF;
            IF v_old_item.variant_id IS NOT NULL THEN
                UPDATE public.product_variants
                SET current_stock_base_qty = current_stock_base_qty + v_old_item.base_quantity_deducted
                WHERE id = v_old_item.variant_id AND store_id = v_store_id;
            END IF;

            INSERT INTO public.stock_movements (
                id, store_id, product_id, variant_id, size_id, warehouse_id,
                movement_type, reference_type, reference_id, reference_number,
                quantity_base_units, unit_cost_paise, balance_after_base_units,
                notes, created_by, created_at
            ) VALUES (
                gen_random_uuid(), v_store_id, v_old_item.product_id, v_old_item.variant_id, v_old_item.size_id, v_inv.warehouse_id,
                'VOID_RETURN', 'ESTIMATE_MEMO', v_inv.id, v_inv.invoice_number,
                v_old_item.base_quantity_deducted, v_old_item.unit_rate_paise, COALESCE(v_curr_stock, 0),
                'Edit reversal stock restore on #' || v_inv.invoice_number, v_actor, NOW()
            );
        END LOOP;

        -- Lock new line items in deterministic ascending UUID order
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

            IF FOUND AND v_lock_rec.store_id <> v_store_id THEN
                RAISE EXCEPTION 'IDOR_BLOCKED: Product % belongs to another store.', v_req_rec.id;
            END IF;
            IF FOUND AND NOT v_allow_negative_stock AND v_lock_rec.avail < v_req_rec.total_req_qty THEN
                RAISE EXCEPTION 'INSUFFICIENT_STOCK: Item "%" has only % available in stock (requested %).',
                    v_lock_rec.name, v_lock_rec.avail, v_req_rec.total_req_qty;
            END IF;
        END LOOP;
    END IF;

    -- Replace Estimate Memo line items (strictly permitted for KACCHA_ESTIMATE only)
    DELETE FROM public.invoice_items WHERE invoice_id = v_invoice_id;

    v_packing_charges := GREATEST(0, COALESCE((p_payload->>'packing_charges_paise')::BIGINT, 0));
    v_handling_charges := GREATEST(0, COALESCE((p_payload->>'handling_charges_paise')::BIGINT, 0));
    v_freight_charges := GREATEST(0, COALESCE((p_payload->>'freight_charges_paise')::BIGINT, 0));
    v_transport_charges := GREATEST(0, COALESCE((p_payload->>'transport_charges_paise')::BIGINT, 0));
    v_addl_disc_paise := GREATEST(0, COALESCE((p_payload->>'additional_discount_paise')::BIGINT, (p_payload->>'invoice_discount_paise')::BIGINT, 0));

    FOR v_idx IN 0..(jsonb_array_length(v_items) - 1) LOOP
        v_item := v_items->v_idx;
        v_item_product_id := (v_item->>'product_id')::UUID;
        v_item_variant_id := CASE WHEN (v_item->>'variant_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN (v_item->>'variant_id')::UUID ELSE NULL END;
        v_item_size_id := CASE WHEN (v_item->>'size_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN (v_item->>'size_id')::UUID ELSE NULL END;
        v_item_uom_id := COALESCE(
            CASE WHEN (v_item->>'uom_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN (v_item->>'uom_id')::UUID ELSE NULL END,
            'e0000000-0000-0000-0000-000000000001'::UUID
        );
        v_item_qty := COALESCE((v_item->>'quantity_billed')::NUMERIC, (v_item->>'quantity')::NUMERIC, (v_item->>'qty')::NUMERIC, 1);
        v_item_multiplier := COALESCE((v_item->>'conversion_multiplier')::NUMERIC, 1.0);
        v_item_base_qty := v_item_qty * v_item_multiplier;
        v_item_rate_paise := COALESCE((v_item->>'unit_rate_paise')::BIGINT, (v_item->>'rate_paise')::BIGINT, 0);
        v_item_total_paise := COALESCE((v_item->>'total_item_paise')::BIGINT, (v_item->>'total_paise')::BIGINT, ROUND(v_item_qty * v_item_rate_paise)::BIGINT);
        v_item_disc_type := COALESCE(v_item->>'discount_type', 'PERCENT');
        v_item_disc_val := COALESCE((v_item->>'discount_value')::NUMERIC, 0);
        v_item_disc_amount_paise := COALESCE((v_item->>'discount_amount_paise')::BIGINT, (v_item->>'discount_paise')::BIGINT, 0);
        v_item_desc := COALESCE(v_item->>'description', v_item->>'product_name', 'Billed Item');

        v_new_subtotal_paise := v_new_subtotal_paise + ROUND(v_item_qty * v_item_rate_paise)::BIGINT;
        v_sum_item_net := v_sum_item_net + v_item_total_paise;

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
            v_item_total_paise, 0, 0, 0, 0, v_item_total_paise,
            v_item_desc, NULL, NOW()
        );

        IF v_track_stock THEN
            UPDATE public.products
            SET current_stock_base_qty = current_stock_base_qty - v_item_base_qty,
                updated_at = NOW()
            WHERE id = v_item_product_id AND store_id = v_store_id
            RETURNING current_stock_base_qty INTO v_curr_stock;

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
                gen_random_uuid(), v_store_id, v_item_product_id, v_item_variant_id, v_item_size_id, v_inv.warehouse_id,
                'OUTWARD_SALE', 'ESTIMATE_MEMO', v_inv.id, v_inv.invoice_number,
                -v_item_base_qty, v_item_rate_paise, COALESCE(v_curr_stock, 0),
                'Edited Estimate Memo sale #' || v_inv.invoice_number, v_actor, NOW()
            );
        END IF;
    END LOOP;

    v_gross_payable := GREATEST(0, v_sum_item_net - v_addl_disc_paise) + v_packing_charges + v_handling_charges + v_freight_charges + v_transport_charges;
    v_new_round_off_paise := (ROUND(v_gross_payable / 100.0)::BIGINT * 100) - v_gross_payable;
    v_new_total_paise := COALESCE((p_payload->>'grand_total_paise')::BIGINT, v_gross_payable + v_new_round_off_paise);

    v_new_paid_paise := COALESCE(v_inv.paid_amount_paise, 0);
    IF v_new_paid_paise > v_new_total_paise THEN
        RAISE EXCEPTION 'Cannot reduce Estimate Memo total below already collected receipts (% paise). Void or refund excess first.', v_new_paid_paise;
    END IF;

    v_old_balance_paise := COALESCE(v_inv.balance_amount_paise, 0);
    v_new_balance_paise := GREATEST(0, v_new_total_paise - v_new_paid_paise);
    v_new_payment_status := CASE WHEN v_new_balance_paise = 0 THEN 'PAID' WHEN v_new_paid_paise > 0 THEN 'PARTIAL' ELSE 'UNPAID' END;

    -- Append-only ledger adjustments: reverse old entry + post updated entry
    SELECT COUNT(*)::INT + 1 INTO v_edit_seq
    FROM public.audit_logs
    WHERE store_id = v_store_id AND record_id = v_inv.id::TEXT AND action = 'ESTIMATE_MEMO_EDITED';

    v_rev_vno := 'EREV-' || v_edit_seq || '-' || v_inv.invoice_number;
    v_edit_vno := 'EUPD-' || v_edit_seq || '-' || v_inv.invoice_number;

    v_debtors_acc := public.get_ledger_account_id(v_store_id, 'ACC-DEBTORS');
    v_round_off_acc := public.get_ledger_account_id(v_store_id, 'ACC-ROUNDOFF');
    v_memo_sales_acc := public.get_ledger_account_id(v_store_id, 'ACC-SALES-MEMO');

    v_old_round_off := COALESCE(v_inv.round_off_paise, 0);

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
    ) VALUES (
        v_store_id, 'MEMO', v_inv.id, v_rev_vno, 'SALE_REVERSAL',
        CURRENT_DATE, v_memo_sales_acc, v_inv.party_id, (v_inv.total_paise - v_old_round_off), 0,
        'EDIT REVERSAL: #' || v_inv.invoice_number, TRUE, v_actor, NOW()
    ), (
        v_store_id, 'MEMO', v_inv.id, v_rev_vno, 'SALE_REVERSAL',
        CURRENT_DATE, v_debtors_acc, v_inv.party_id, 0, v_inv.total_paise,
        'EDIT REVERSAL: #' || v_inv.invoice_number, TRUE, v_actor, NOW()
    );

    IF v_old_round_off > 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            v_store_id, 'MEMO', v_inv.id, v_rev_vno, 'SALE_REVERSAL',
            CURRENT_DATE, v_round_off_acc, NULL, v_old_round_off, 0,
            'EDIT REVERSAL RO: #' || v_inv.invoice_number, TRUE, v_actor, NOW()
        );
    ELSIF v_old_round_off < 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            v_store_id, 'MEMO', v_inv.id, v_rev_vno, 'SALE_REVERSAL',
            CURRENT_DATE, v_round_off_acc, NULL, 0, ABS(v_old_round_off),
            'EDIT REVERSAL RO: #' || v_inv.invoice_number, TRUE, v_actor, NOW()
        );
    END IF;

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
    ) VALUES (
        v_store_id, 'MEMO', v_inv.id, v_edit_vno, 'ESTIMATE_MEMO',
        v_inv.invoice_date, v_debtors_acc, v_inv.party_id, v_new_total_paise, 0,
        'EDITED MEMO #' || v_inv.invoice_number, FALSE, v_actor, NOW()
    ), (
        v_store_id, 'MEMO', v_inv.id, v_edit_vno, 'ESTIMATE_MEMO',
        v_inv.invoice_date, v_memo_sales_acc, NULL, 0, (v_new_total_paise - v_new_round_off_paise),
        'EDITED MEMO REVENUE #' || v_inv.invoice_number, FALSE, v_actor, NOW()
    );

    IF v_new_round_off_paise > 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            v_store_id, 'MEMO', v_inv.id, v_edit_vno, 'ESTIMATE_MEMO',
            v_inv.invoice_date, v_round_off_acc, NULL, 0, v_new_round_off_paise,
            'EDITED MEMO RO #' || v_inv.invoice_number, FALSE, v_actor, NOW()
        );
    ELSIF v_new_round_off_paise < 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            v_store_id, 'MEMO', v_inv.id, v_edit_vno, 'ESTIMATE_MEMO',
            v_inv.invoice_date, v_round_off_acc, NULL, ABS(v_new_round_off_paise), 0,
            'EDITED MEMO RO #' || v_inv.invoice_number, FALSE, v_actor, NOW()
        );
    END IF;

    UPDATE public.invoices
    SET subtotal_paise = v_new_subtotal_paise,
        total_paise = v_new_total_paise,
        grand_total_paise = v_new_total_paise,
        round_off_paise = v_new_round_off_paise,
        balance_amount_paise = v_new_balance_paise,
        payment_status = v_new_payment_status,
        packing_charges_paise = v_packing_charges,
        handling_charges_paise = v_handling_charges,
        freight_charges_paise = v_freight_charges,
        transport_charges_paise = v_transport_charges,
        freight_gst_rate = 0,
        freight_gst_paise = 0,
        transport_gst_rate = 0,
        transport_gst_paise = 0,
        additional_discount_paise = v_addl_disc_paise,
        invoice_discount_paise = v_addl_disc_paise,
        updated_at = NOW()
    WHERE id = v_invoice_id AND store_id = v_store_id;

    IF v_inv.party_id IS NOT NULL THEN
        UPDATE public.parties
        SET current_balance_paise = GREATEST(0, COALESCE(current_balance_paise, 0) + (v_new_balance_paise - v_old_balance_paise)),
            updated_at = NOW()
        WHERE id = v_inv.party_id AND store_id = v_store_id;
    END IF;

    SELECT COALESCE(SUM(debit_paise - credit_paise), 0)
    INTO v_ledger_diff
    FROM public.ledger_entries
    WHERE store_id = v_store_id AND voucher_id = v_inv.id;

    IF v_ledger_diff <> 0 THEN
        RAISE EXCEPTION 'DOUBLE_ENTRY_IMBALANCE: Edit reversal/repost imbalanced (diff = % paise) for %.',
            v_ledger_diff, v_inv.invoice_number;
    END IF;

    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, table_name, record_id,
        action, new_state, created_at, timestamp
    ) VALUES (
        v_store_id, v_actor, 'invoices', v_inv.id::TEXT, 'invoices', v_inv.id::TEXT,
        'ESTIMATE_MEMO_EDITED',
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
        'total_paise', v_new_total_paise,
        'balance_amount_paise', v_new_balance_paise,
        'payment_status', v_new_payment_status
    );
END;
$function$;

-- =============================================================================
-- 6. Hard Double-Entry Zero-Sum + GST Parity in create_credit_note_atomic,
-- create_purchase_bill_atomic, and log_bill_payment_atomic
-- =============================================================================
CREATE OR REPLACE FUNCTION public.create_credit_note_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_store_id UUID;
    v_track_stock BOOLEAN := TRUE;
    v_invoice_id UUID;
    v_party_id UUID;
    v_reason TEXT;
    v_items JSONB;
    v_item JSONB;
    v_amount_paise BIGINT;
    v_user_id UUID := auth.uid();
    v_inv RECORD;
    v_cn_number VARCHAR(100);
    v_cn_id UUID;
    v_curr_stock NUMERIC(15, 3);
    v_taxable_paise BIGINT;
    v_cgst_paise BIGINT := 0;
    v_sgst_paise BIGINT := 0;
    v_igst_paise BIGINT := 0;
    v_tax_paise BIGINT := 0;
    v_is_interstate BOOLEAN := FALSE;
    v_acc_debtors UUID;
    v_acc_sales UUID;
    v_acc_cgst_out UUID;
    v_acc_sgst_out UUID;
    v_acc_igst_out UUID;
    v_ledger_diff BIGINT := 0;
    v_eff_tax_ratio NUMERIC := 0.18;
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    PERFORM public.assert_store_access(v_store_id, 'vouchers.create', NULL, TRUE);
    PERFORM public.check_store_license_and_module(v_store_id, 'tax_invoices');
    SELECT COALESCE(track_stock, TRUE) INTO v_track_stock FROM public.stores WHERE id = v_store_id;

    v_party_id := (p_payload->>'party_id')::UUID;
    v_invoice_id := (p_payload->>'invoice_id')::UUID;
    v_reason := COALESCE(p_payload->>'reason', 'Goods Return / Sales Adjustment');
    v_amount_paise := (p_payload->>'amount_paise')::BIGINT;

    IF v_amount_paise IS NULL OR v_amount_paise <= 0 THEN
        RAISE EXCEPTION 'Credit note amount must be strictly positive.';
    END IF;

    SELECT * INTO v_inv FROM public.invoices WHERE id = v_invoice_id AND store_id = v_store_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'Record not found or access denied.';
    END IF;
    IF v_inv.invoice_type != 'PAKKA_GST' THEN
        RAISE EXCEPTION 'Credit notes can only be issued against statutory Tax Invoices.';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.parties WHERE id = v_party_id AND store_id = v_store_id) THEN
        RAISE EXCEPTION 'IDOR_BLOCKED: Party does not belong to store.';
    END IF;

    v_cn_number := public.get_next_voucher_number(v_store_id, 'CREDIT_NOTE', CURRENT_DATE);

    INSERT INTO public.credit_notes (
        store_id, party_id, invoice_id, credit_note_number,
        issue_date, reason, amount_paise, remaining_balance_paise, status, created_at
    ) VALUES (
        v_store_id, v_party_id, v_invoice_id, v_cn_number,
        CURRENT_DATE, v_reason, v_amount_paise, v_amount_paise, 'ISSUED', NOW()
    ) RETURNING id INTO v_cn_id;

    v_items := p_payload->'items';
    IF v_track_stock AND v_items IS NOT NULL AND jsonb_array_length(v_items) > 0 THEN
        FOR v_item IN SELECT * FROM jsonb_array_elements(v_items) ORDER BY (value->>'product_id') ASC
        LOOP
            IF (v_item->>'product_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                UPDATE public.products
                SET current_stock_base_qty = current_stock_base_qty + (v_item->>'quantity')::NUMERIC, updated_at = NOW()
                WHERE id = (v_item->>'product_id')::UUID AND store_id = v_store_id
                RETURNING current_stock_base_qty INTO v_curr_stock;

                IF (v_item->>'size_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                    UPDATE public.product_sizes
                    SET current_stock_base_qty = current_stock_base_qty + (v_item->>'quantity')::NUMERIC
                    WHERE id = (v_item->>'size_id')::UUID AND store_id = v_store_id;
                END IF;

                IF (v_item->>'variant_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
                    UPDATE public.product_variants
                    SET current_stock_base_qty = current_stock_base_qty + (v_item->>'quantity')::NUMERIC
                    WHERE id = (v_item->>'variant_id')::UUID AND store_id = v_store_id;
                END IF;

                INSERT INTO public.stock_movements (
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

    -- Derive effective tax split cleanly from original invoice (supporting Intra-State CGST=SGST & Inter-State IGST)
    v_is_interstate := COALESCE(v_inv.igst_paise, 0) > 0;
    IF COALESCE(v_inv.taxable_value_paise, v_inv.taxable_paise, 0) > 0 THEN
        v_eff_tax_ratio := COALESCE(v_inv.tax_paise, COALESCE(v_inv.cgst_paise, 0) + COALESCE(v_inv.sgst_paise, 0) + COALESCE(v_inv.igst_paise, 0), 0)::NUMERIC
            / COALESCE(v_inv.taxable_value_paise, v_inv.taxable_paise)::NUMERIC;
    END IF;

    v_taxable_paise := ROUND(v_amount_paise / (1.0 + v_eff_tax_ratio))::BIGINT;
    IF v_is_interstate THEN
        v_igst_paise := v_amount_paise - v_taxable_paise;
        v_tax_paise := v_igst_paise;
    ELSE
        -- Enforce exact CGST === SGST reversal; absorb 1-paisa odd delta into v_taxable_paise so sum === v_amount_paise
        v_cgst_paise := ROUND((v_amount_paise - v_taxable_paise) / 2.0)::BIGINT;
        v_sgst_paise := v_cgst_paise;
        v_tax_paise := v_cgst_paise + v_sgst_paise;
        v_taxable_paise := v_amount_paise - v_tax_paise;
    END IF;

    v_acc_debtors := public.get_ledger_account_id(v_store_id, 'ACC-DEBTORS');
    v_acc_sales := public.get_ledger_account_id(v_store_id, 'ACC-SALES');
    v_acc_cgst_out := public.get_ledger_account_id(v_store_id, 'ACC-CGST-OUT');
    v_acc_sgst_out := public.get_ledger_account_id(v_store_id, 'ACC-SGST-OUT');
    v_acc_igst_out := public.get_ledger_account_id(v_store_id, 'ACC-IGST-OUT');

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by
    ) VALUES
    (v_store_id, 'TAX', v_cn_id, v_cn_number, 'CREDIT_NOTE', CURRENT_DATE, v_acc_debtors, v_party_id, 0, v_amount_paise, 'Credit Note #' || v_cn_number || ' against Tax Invoice #' || v_inv.invoice_number, v_user_id),
    (v_store_id, 'TAX', v_cn_id, v_cn_number, 'CREDIT_NOTE', CURRENT_DATE, v_acc_sales, v_party_id, v_taxable_paise, 0, 'Sales Return reversal under Credit Note #' || v_cn_number, v_user_id);

    IF v_is_interstate AND v_igst_paise > 0 THEN
        INSERT INTO public.ledger_entries (store_id, ledger_book, voucher_id, voucher_no, voucher_type, entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by)
        VALUES (v_store_id, 'TAX', v_cn_id, v_cn_number, 'CREDIT_NOTE', CURRENT_DATE, v_acc_igst_out, v_party_id, v_igst_paise, 0, 'Output IGST reversal under Credit Note #' || v_cn_number, v_user_id);
    ELSE
        IF v_cgst_paise > 0 THEN
            INSERT INTO public.ledger_entries (store_id, ledger_book, voucher_id, voucher_no, voucher_type, entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by)
            VALUES (v_store_id, 'TAX', v_cn_id, v_cn_number, 'CREDIT_NOTE', CURRENT_DATE, v_acc_cgst_out, v_party_id, v_cgst_paise, 0, 'Output CGST reversal under Credit Note #' || v_cn_number, v_user_id);
        END IF;
        IF v_sgst_paise > 0 THEN
            INSERT INTO public.ledger_entries (store_id, ledger_book, voucher_id, voucher_no, voucher_type, entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by)
            VALUES (v_store_id, 'TAX', v_cn_id, v_cn_number, 'CREDIT_NOTE', CURRENT_DATE, v_acc_sgst_out, v_party_id, v_sgst_paise, 0, 'Output SGST reversal under Credit Note #' || v_cn_number, v_user_id);
        END IF;
    END IF;

    UPDATE public.parties
    SET current_balance_paise = GREATEST(0, current_balance_paise - v_amount_paise), updated_at = NOW()
    WHERE id = v_party_id AND store_id = v_store_id;

    SELECT COALESCE(SUM(debit_paise - credit_paise), 0)
    INTO v_ledger_diff
    FROM public.ledger_entries
    WHERE store_id = v_store_id AND voucher_id = v_cn_id;

    IF v_ledger_diff <> 0 THEN
        RAISE EXCEPTION 'DOUBLE_ENTRY_IMBALANCE: Credit Note % imbalanced by % paise.', v_cn_number, v_ledger_diff;
    END IF;

    RETURN jsonb_build_object('success', TRUE, 'credit_note_id', v_cn_id, 'credit_note_number', v_cn_number, 'amount_paise', v_amount_paise, 'status', 'ISSUED');
END;
$function$;

CREATE OR REPLACE FUNCTION public.create_purchase_bill_atomic(p_payload JSONB)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_store_id UUID;
    v_vendor_id UUID;
    v_bill_number VARCHAR(100);
    v_bill_date DATE;
    v_due_date DATE;
    v_items JSONB;
    v_item JSONB;
    v_payment_mode VARCHAR(30);
    v_paid_paise BIGINT := 0;
    v_notes TEXT;
    v_user_id UUID := auth.uid();
    v_subtotal_paise BIGINT := 0;
    v_cgst_paise BIGINT := 0;
    v_sgst_paise BIGINT := 0;
    v_igst_paise BIGINT := 0;
    v_tax_paise BIGINT := 0;
    v_total_paise BIGINT := 0;
    v_balance_due BIGINT := 0;
    v_status VARCHAR(20);
    v_prod_id UUID;
    v_qty NUMERIC(15, 3);
    v_multiplier NUMERIC(15, 4);
    v_base_qty NUMERIC(15, 3);
    v_rate BIGINT;
    v_taxable BIGINT;
    v_gst_rate NUMERIC(5, 2);
    v_item_cgst BIGINT;
    v_item_sgst BIGINT;
    v_item_igst BIGINT;
    v_curr_stock NUMERIC(15, 3);
    v_bill_id UUID;
    v_store_state VARCHAR(50);
    v_vendor_state VARCHAR(50);
    v_is_interstate BOOLEAN := FALSE;
    v_acc_purchases UUID;
    v_acc_creditors UUID;
    v_acc_cgst_in UUID;
    v_acc_sgst_in UUID;
    v_acc_igst_in UUID;
    v_acc_cash UUID;
    v_acc_bank UUID;
    v_lock_rec RECORD;
    v_ledger_diff BIGINT := 0;
BEGIN
    v_store_id := (p_payload->>'store_id')::UUID;
    PERFORM public.assert_store_access(v_store_id, 'vouchers.create', NULL, TRUE);
    PERFORM public.check_store_license_and_module(v_store_id, 'purchases_suppliers');

    SELECT state_code INTO v_store_state FROM public.stores WHERE id = v_store_id;

    v_vendor_id := (p_payload->>'vendor_id')::UUID;
    SELECT state_code INTO v_vendor_state FROM public.parties WHERE id = v_vendor_id AND store_id = v_store_id FOR UPDATE;
    IF NOT FOUND THEN
        RAISE EXCEPTION 'IDOR_BLOCKED: Supplier does not belong to active store.';
    END IF;

    IF v_store_state IS NOT NULL AND v_vendor_state IS NOT NULL AND v_store_state <> v_vendor_state THEN
        v_is_interstate := TRUE;
    END IF;

    v_bill_number := p_payload->>'bill_number';
    v_bill_date := COALESCE((p_payload->>'bill_date')::DATE, CURRENT_DATE);
    v_due_date := COALESCE((p_payload->>'due_date')::DATE, v_bill_date + 30);
    v_payment_mode := COALESCE(p_payload->>'payment_mode', 'CREDIT');
    v_paid_paise := COALESCE((p_payload->>'paid_amount_paise')::BIGINT, 0);
    v_notes := p_payload->>'notes';

    v_items := p_payload->'items';
    IF v_items IS NULL OR jsonb_array_length(v_items) = 0 THEN
        RAISE EXCEPTION 'Purchase bill must contain at least one item.';
    END IF;

    FOR v_lock_rec IN
        SELECT DISTINCT (el->>'product_id')::UUID AS id
        FROM jsonb_array_elements(v_items) AS el
        WHERE (el->>'product_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        ORDER BY id ASC
    LOOP
        PERFORM 1 FROM public.products WHERE id = v_lock_rec.id AND store_id = v_store_id FOR UPDATE;
    END LOOP;

    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        v_qty := (v_item->>'quantity')::NUMERIC;
        v_rate := (v_item->>'unit_rate_paise')::BIGINT;
        v_gst_rate := COALESCE((v_item->>'gst_rate')::NUMERIC, 18.0);
        v_taxable := ROUND(v_qty * v_rate)::BIGINT;
        IF v_is_interstate THEN
            v_item_igst := ROUND(v_taxable * (v_gst_rate / 100.0))::BIGINT;
            v_item_cgst := 0;
            v_item_sgst := 0;
        ELSE
            v_item_cgst := ROUND(v_taxable * (v_gst_rate / 200.0))::BIGINT;
            v_item_sgst := v_item_cgst;
            v_item_igst := 0;
        END IF;
        v_subtotal_paise := v_subtotal_paise + v_taxable;
        v_cgst_paise := v_cgst_paise + v_item_cgst;
        v_sgst_paise := v_sgst_paise + v_item_sgst;
        v_igst_paise := v_igst_paise + v_item_igst;
    END LOOP;

    v_tax_paise := v_cgst_paise + v_sgst_paise + v_igst_paise;
    v_total_paise := v_subtotal_paise + v_tax_paise;
    v_paid_paise := LEAST(GREATEST(0, v_paid_paise), v_total_paise);
    v_balance_due := GREATEST(0, v_total_paise - v_paid_paise);
    v_status := CASE WHEN v_balance_due = 0 THEN 'PAID' WHEN v_paid_paise > 0 THEN 'PARTIALLY_PAID' ELSE 'UNPAID' END;

    INSERT INTO public.vendor_bills (
        store_id, vendor_id, bill_number, bill_date, due_date,
        subtotal_paise, tax_paise, total_paise, paid_amount_paise, balance_amount_paise, status, created_at
    ) VALUES (
        v_store_id, v_vendor_id, v_bill_number, v_bill_date, v_due_date,
        v_subtotal_paise, v_tax_paise, v_total_paise, v_paid_paise, v_balance_due, v_status, NOW()
    )
    ON CONFLICT (store_id, vendor_id, bill_number)
    DO UPDATE SET
        subtotal_paise = EXCLUDED.subtotal_paise,
        tax_paise = EXCLUDED.tax_paise,
        total_paise = EXCLUDED.total_paise,
        balance_amount_paise = EXCLUDED.balance_amount_paise
    RETURNING id INTO v_bill_id;

    FOR v_item IN SELECT * FROM jsonb_array_elements(v_items)
    LOOP
        IF (v_item->>'product_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
            v_prod_id := (v_item->>'product_id')::UUID;
        ELSE
            CONTINUE;
        END IF;

        IF NOT EXISTS (SELECT 1 FROM public.products WHERE id = v_prod_id AND store_id = v_store_id) THEN
            RAISE EXCEPTION 'IDOR_BLOCKED: Product % does not belong to store %.', v_prod_id, v_store_id;
        END IF;

        v_qty := (v_item->>'quantity')::NUMERIC;
        v_rate := (v_item->>'unit_rate_paise')::BIGINT;
        v_multiplier := COALESCE((v_item->>'conversion_multiplier')::NUMERIC, 1.0);
        v_base_qty := v_qty * v_multiplier;

        UPDATE public.products
        SET current_stock_base_qty = current_stock_base_qty + v_base_qty, last_purchase_cost_paise = v_rate, updated_at = NOW()
        WHERE id = v_prod_id AND store_id = v_store_id
        RETURNING current_stock_base_qty INTO v_curr_stock;

        INSERT INTO public.stock_movements (
            store_id, product_id, movement_type, reference_type, reference_id, reference_number,
            quantity_base_units, unit_cost_paise, balance_after_base_units, notes, created_by
        ) VALUES (
            v_store_id, v_prod_id, 'INWARD_PURCHASE', 'PURCHASE_BILL', v_bill_id, v_bill_number,
            v_base_qty, v_rate, COALESCE(v_curr_stock, 0), 'Inward purchase bill #' || v_bill_number, v_user_id
        );

        INSERT INTO public.stock_ledger (
            store_id, product_id, transaction_type, reference_type, reference_id, quantity_change_base_units, balance_after_base_units, created_at
        ) VALUES (
            v_store_id, v_prod_id, 'PURCHASE', 'BILL', v_bill_id, v_base_qty, COALESCE(v_curr_stock, 0), NOW()
        );
    END LOOP;

    v_acc_purchases := public.get_ledger_account_id(v_store_id, 'ACC-PURCHASES');
    v_acc_creditors := public.get_ledger_account_id(v_store_id, 'ACC-CREDITORS');
    v_acc_cgst_in := public.get_ledger_account_id(v_store_id, 'ACC-CGST-IN');
    v_acc_sgst_in := public.get_ledger_account_id(v_store_id, 'ACC-SGST-IN');
    v_acc_igst_in := public.get_ledger_account_id(v_store_id, 'ACC-IGST-IN');
    v_acc_cash := public.get_ledger_account_id(v_store_id, 'ACC-CASH');
    v_acc_bank := public.get_ledger_account_id(v_store_id, 'ACC-BANK');

    INSERT INTO public.ledger_entries (store_id, ledger_book, voucher_id, voucher_no, voucher_type, entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by)
    VALUES (v_store_id, 'TAX', v_bill_id, v_bill_number, 'PURCHASE', v_bill_date, v_acc_purchases, v_vendor_id, v_subtotal_paise, 0, 'Purchases from Vendor Bill #' || v_bill_number, v_user_id);

    IF v_is_interstate AND v_igst_paise > 0 THEN
        INSERT INTO public.ledger_entries (store_id, ledger_book, voucher_id, voucher_no, voucher_type, entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by)
        VALUES (v_store_id, 'TAX', v_bill_id, v_bill_number, 'PURCHASE', v_bill_date, v_acc_igst_in, v_vendor_id, v_igst_paise, 0, 'Input IGST ITC on Bill #' || v_bill_number, v_user_id);
    ELSE
        IF v_cgst_paise > 0 THEN
            INSERT INTO public.ledger_entries (store_id, ledger_book, voucher_id, voucher_no, voucher_type, entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by)
            VALUES (v_store_id, 'TAX', v_bill_id, v_bill_number, 'PURCHASE', v_bill_date, v_acc_cgst_in, v_vendor_id, v_cgst_paise, 0, 'Input CGST ITC on Bill #' || v_bill_number, v_user_id);
        END IF;
        IF v_sgst_paise > 0 THEN
            INSERT INTO public.ledger_entries (store_id, ledger_book, voucher_id, voucher_no, voucher_type, entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by)
            VALUES (v_store_id, 'TAX', v_bill_id, v_bill_number, 'PURCHASE', v_bill_date, v_acc_sgst_in, v_vendor_id, v_sgst_paise, 0, 'Input SGST ITC on Bill #' || v_bill_number, v_user_id);
        END IF;
    END IF;

    INSERT INTO public.ledger_entries (store_id, ledger_book, voucher_id, voucher_no, voucher_type, entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by)
    VALUES (v_store_id, 'TAX', v_bill_id, v_bill_number, 'PURCHASE', v_bill_date, v_acc_creditors, v_vendor_id, 0, v_total_paise, 'Credit for Vendor Bill #' || v_bill_number, v_user_id);

    IF v_paid_paise > 0 THEN
        INSERT INTO public.ledger_entries (store_id, ledger_book, voucher_id, voucher_no, voucher_type, entry_date, account_id, party_id, debit_paise, credit_paise, narration, created_by)
        VALUES
        (v_store_id, 'TAX', v_bill_id, 'PAY-' || v_bill_number, 'PAYMENT', v_bill_date, v_acc_creditors, v_vendor_id, v_paid_paise, 0, 'Payment against Vendor Bill #' || v_bill_number, v_user_id),
        (v_store_id, 'TAX', v_bill_id, 'PAY-' || v_bill_number, 'PAYMENT', v_bill_date, CASE WHEN v_payment_mode IN ('BANK', 'BANK_TRANSFER', 'UPI', 'CHEQUE') AND v_acc_bank IS NOT NULL THEN v_acc_bank ELSE v_acc_cash END, v_vendor_id, 0, v_paid_paise, 'Payment against Vendor Bill #' || v_bill_number, v_user_id);
    END IF;

    SELECT COALESCE(SUM(debit_paise - credit_paise), 0)
    INTO v_ledger_diff
    FROM public.ledger_entries
    WHERE store_id = v_store_id AND voucher_id = v_bill_id;

    IF v_ledger_diff <> 0 THEN
        RAISE EXCEPTION 'DOUBLE_ENTRY_IMBALANCE: Purchase Bill % imbalanced by % paise.', v_bill_number, v_ledger_diff;
    END IF;

    UPDATE public.parties SET current_balance_paise = current_balance_paise + v_balance_due, updated_at = NOW()
    WHERE id = v_vendor_id AND store_id = v_store_id;

    RETURN jsonb_build_object('success', TRUE, 'bill_id', v_bill_id, 'bill_number', v_bill_number, 'total_paise', v_total_paise, 'paid_amount_paise', v_paid_paise, 'balance_amount_paise', v_balance_due, 'status', v_status);
END;
$function$;

CREATE OR REPLACE FUNCTION public.log_bill_payment_atomic(
    p_invoice_id UUID,
    p_amount_paise BIGINT,
    p_payment_mode VARCHAR,
    p_payment_date DATE DEFAULT CURRENT_DATE,
    p_reference_number VARCHAR DEFAULT NULL,
    p_notes TEXT DEFAULT NULL,
    p_user_id UUID DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_actor UUID := COALESCE(auth.uid(), p_user_id);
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
    v_ledger_diff BIGINT := 0;
BEGIN
    IF p_amount_paise IS NULL OR p_amount_paise <= 0 THEN
        RAISE EXCEPTION 'Payment amount must be strictly greater than 0 paise.';
    END IF;

    SELECT * INTO v_inv FROM public.invoices WHERE id = p_invoice_id FOR UPDATE;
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
        SELECT * INTO v_open_bill FROM public.party_opening_bills WHERE id = p_invoice_id FOR UPDATE;
        IF NOT FOUND THEN
            RAISE EXCEPTION 'Record not found or access denied.';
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

    PERFORM public.assert_store_access(v_store_id, 'vouchers.create', NULL, TRUE);

    IF v_party_id IS NOT NULL THEN
        SELECT * INTO v_party FROM public.parties WHERE id = v_party_id AND store_id = v_store_id FOR UPDATE;
    END IF;

    v_payment_number := public.get_next_voucher_number(v_store_id, 'RECEIPT', p_payment_date);

    INSERT INTO public.bill_payments (
        store_id, invoice_id, opening_bill_id, party_id, payment_number,
        payment_date, amount_paise, payment_mode, reference_number,
        notes, created_by, created_at
    ) VALUES (
        v_store_id,
        CASE WHEN v_is_opening_bill THEN NULL ELSE p_invoice_id END,
        CASE WHEN v_is_opening_bill THEN p_invoice_id ELSE NULL END,
        v_party_id, v_payment_number,
        p_payment_date, p_amount_paise, p_payment_mode, p_reference_number,
        p_notes, v_actor, NOW()
    )
    RETURNING id INTO v_payment_id;

    IF v_is_opening_bill THEN
        UPDATE public.party_opening_bills
        SET paid_amount_paise = v_new_paid, status = v_new_status, updated_at = NOW()
        WHERE id = p_invoice_id AND store_id = v_store_id;
    ELSE
        UPDATE public.invoices
        SET paid_amount_paise = v_new_paid, balance_amount_paise = v_new_balance, payment_status = v_new_status, updated_at = NOW()
        WHERE id = p_invoice_id AND store_id = v_store_id;
    END IF;

    v_cash_acc_id := public.get_ledger_account_id(v_store_id, 'ACC-CASH');
    v_bank_acc_id := public.get_ledger_account_id(v_store_id, 'ACC-BANK');
    v_debtors_acc_id := public.get_ledger_account_id(v_store_id, 'ACC-DEBTORS');

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
    ) VALUES (
        v_store_id, v_ledger_book, v_payment_id, v_payment_number, 'RECEIPT',
        p_payment_date,
        CASE WHEN p_payment_mode IN ('BANK_TRANSFER', 'BANK', 'UPI', 'CHEQUE') AND v_bank_acc_id IS NOT NULL THEN v_bank_acc_id ELSE v_cash_acc_id END,
        v_party_id, p_amount_paise, 0,
        'Agst Ref ' || v_doc_label || ' #' || v_doc_number || ' via ' || p_payment_mode, FALSE, v_actor, NOW()
    );

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
    ) VALUES (
        v_store_id, v_ledger_book, v_payment_id, v_payment_number, 'RECEIPT',
        p_payment_date, v_debtors_acc_id, v_party_id, 0, p_amount_paise,
        'Agst Ref ' || v_doc_label || ' #' || v_doc_number || ' via ' || p_payment_mode, FALSE, v_actor, NOW()
    );

    SELECT COALESCE(SUM(debit_paise - credit_paise), 0)
    INTO v_ledger_diff
    FROM public.ledger_entries
    WHERE store_id = v_store_id AND voucher_id = v_payment_id;

    IF v_ledger_diff <> 0 THEN
        RAISE EXCEPTION 'DOUBLE_ENTRY_IMBALANCE: Payment receipt % imbalanced by % paise.', v_payment_number, v_ledger_diff;
    END IF;

    IF v_party.id IS NOT NULL THEN
        UPDATE public.parties
        SET current_balance_paise = GREATEST(0, current_balance_paise - p_amount_paise), updated_at = NOW()
        WHERE id = v_party.id AND store_id = v_store_id;

        SELECT (
            EXISTS (
                SELECT 1 FROM public.invoices
                WHERE party_id = v_party.id AND store_id = v_store_id AND status NOT IN ('VOIDED', 'CANCELLED') AND balance_amount_paise > 0
                  AND ((due_date IS NOT NULL AND due_date < CURRENT_DATE)
                       OR (COALESCE(v_party.credit_days, v_party.credit_limit_days, 0) > 0 AND (invoice_date + COALESCE(v_party.credit_days, v_party.credit_limit_days, 0)) < CURRENT_DATE))
            )
            OR EXISTS (
                SELECT 1 FROM public.party_opening_bills
                WHERE party_id = v_party.id AND store_id = v_store_id AND status <> 'PAID' AND (original_amount_paise - paid_amount_paise) > 0
                  AND due_date IS NOT NULL AND due_date < CURRENT_DATE
            )
        ) INTO v_has_overdue;

        IF NOT v_has_overdue AND COALESCE(v_party.credit_hold, FALSE) THEN
            UPDATE public.parties SET credit_hold = FALSE, credit_hold_reason = NULL, updated_at = NOW()
            WHERE id = v_party.id AND store_id = v_store_id;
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
$function$;

NOTIFY pgrst, 'reload schema';
