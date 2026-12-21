-- ============================================================================
-- MIGRATION 1035: CORE FIXES — FOR UPDATE DISTINCT CRASH, NEGATIVE-QTY RETURNS,
-- BUILT-IN PROTECTED CASH PARTY, AUTO-PAID CASH + MODIFY TRANSITIONS,
-- AND OLD-PIN VERIFICATION
-- ============================================================================

-- 1. Built-in protected CASH party + is_auto_cash on receipt_vouchers
ALTER TABLE public.parties
    ADD COLUMN IF NOT EXISTS is_system_cash BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.receipt_vouchers
    ADD COLUMN IF NOT EXISTS is_auto_cash BOOLEAN NOT NULL DEFAULT FALSE;

-- Backfill every existing store with a single canonical CASH party (preserving party_id links)
DO $$
DECLARE
    v_store RECORD;
    v_cash_id UUID;
BEGIN
    FOR v_store IN SELECT id FROM public.stores LOOP
        SELECT id INTO v_cash_id
        FROM public.parties
        WHERE store_id = v_store.id
          AND deleted_at IS NULL
          AND (
              is_system_cash = TRUE
              OR is_cash_counter = TRUE
              OR UPPER(BTRIM(name)) IN ('CASH', 'COUNTER CASH', 'COUNTER CASH CUSTOMER')
          )
        ORDER BY is_system_cash DESC, is_cash_counter DESC, created_at ASC
        LIMIT 1;

        IF v_cash_id IS NOT NULL THEN
            UPDATE public.parties
            SET name = 'CASH',
                is_system_cash = TRUE,
                is_cash_counter = TRUE,
                is_active = TRUE,
                updated_at = NOW()
            WHERE id = v_cash_id;
        ELSE
            INSERT INTO public.parties (
                store_id, name, party_type, is_system_cash, is_cash_counter, is_active, created_at, updated_at
            ) VALUES (
                v_store.id, 'CASH', 'CUSTOMER', TRUE, TRUE, TRUE, NOW(), NOW()
            );
        END IF;
    END LOOP;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_parties_store_system_cash
    ON public.parties (store_id)
    WHERE is_system_cash = TRUE;

-- Backfill existing auto-created counter-cash receipts
UPDATE public.receipt_vouchers rv
SET is_auto_cash = TRUE
WHERE rv.is_auto_cash = FALSE
  AND (
      rv.receipt_number LIKE 'CASH-%'
      OR (
          rv.party_id IN (SELECT id FROM public.parties WHERE is_system_cash = TRUE)
          AND (COALESCE(rv.narration, '') ILIKE '%Auto%' OR COALESCE(rv.narration, '') ILIKE '%Counter Cash%')
      )
  );

-- Guard trigger preventing deletion/renaming of built-in CASH party
CREATE OR REPLACE FUNCTION public.trg_protect_system_cash_party()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
BEGIN
    IF TG_OP = 'DELETE' THEN
        IF COALESCE(OLD.is_system_cash, FALSE) = TRUE THEN
            RAISE EXCEPTION 'Built-in CASH party cannot be deleted.';
        END IF;
        RETURN OLD;
    END IF;

    IF TG_OP = 'UPDATE' AND COALESCE(OLD.is_system_cash, FALSE) = TRUE THEN
        IF NEW.deleted_at IS NOT NULL OR COALESCE(NEW.is_system_cash, FALSE) = FALSE THEN
            RAISE EXCEPTION 'Built-in CASH party cannot be deleted.';
        END IF;
        IF UPPER(BTRIM(COALESCE(NEW.name, ''))) <> 'CASH' THEN
            RAISE EXCEPTION 'Built-in CASH party cannot be renamed.';
        END IF;
    END IF;

    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS protect_system_cash_party ON public.parties;
CREATE TRIGGER protect_system_cash_party
    BEFORE DELETE OR UPDATE ON public.parties
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_protect_system_cash_party();

-- Auto-create built-in CASH party for every newly created store
CREATE OR REPLACE FUNCTION public.trg_seed_store_cash_party()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    INSERT INTO public.parties (
        store_id, name, party_type, is_system_cash, is_cash_counter, is_active, created_at, updated_at
    ) VALUES (
        NEW.id, 'CASH', 'CUSTOMER', TRUE, TRUE, TRUE, NOW(), NOW()
    )
    ON CONFLICT DO NOTHING;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS seed_store_cash_party ON public.stores;
CREATE TRIGGER seed_store_cash_party
    AFTER INSERT ON public.stores
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_seed_store_cash_party();

-- Relax any legacy chk_invoices_paid_amount so negative/zero pure-return bills save cleanly
ALTER TABLE public.invoices DROP CONSTRAINT IF EXISTS chk_invoices_paid_amount;
ALTER TABLE public.invoices ADD CONSTRAINT chk_invoices_paid_amount
    CHECK (paid_amount_paise >= 0 AND paid_amount_paise <= GREATEST(0, COALESCE(grand_total_paise, total_paise, 0)));


-- 2. Updated create_invoice_atomic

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
    v_show_bank_details BOOLEAN := TRUE;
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
    v_item_is_return BOOLEAN := FALSE;
    v_signed_stock_delta NUMERIC := 0;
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
    v_party_is_system_cash BOOLEAN := FALSE;
    v_auto_cash_rv_id UUID;
    v_auto_cash_vno TEXT;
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
                        CASE
                            WHEN public.safe_json_numeric(COALESCE(el->>'quantity_billed', el->>'quantity', el->>'qty'), 1) < 0
                              OR public.safe_json_bigint(COALESCE(el->>'unit_rate_paise', el->>'rate_paise', el->>'taxable_rate_paise'), 0) < 0
                            THEN -ABS(public.safe_json_numeric(COALESCE(el->>'quantity_billed', el->>'quantity', el->>'qty'), 1))
                                 * GREATEST(0.0001, public.safe_json_numeric(el->>'conversion_multiplier', 1.0))
                            ELSE ABS(public.safe_json_numeric(COALESCE(el->>'quantity_billed', el->>'quantity', el->>'qty'), 1))
                                 * GREATEST(0.0001, public.safe_json_numeric(el->>'conversion_multiplier', 1.0))
                        END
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

    v_total_paise := public.safe_json_bigint(COALESCE(p_payload->>'grand_total_paise', p_payload->>'total_paise'), 0);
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
            v_item_rate_paise := public.safe_json_bigint(COALESCE(v_item->>'unit_rate_paise', v_item->>'rate_paise', v_item->>'taxable_rate_paise'), 0);
            v_item_is_return := (v_item_rate_paise < 0);
            v_item_total_paise := public.safe_json_bigint(COALESCE(v_item->>'total_item_paise', v_item->>'line_total_paise', v_item->>'total_paise'), ROUND(v_item_qty * v_item_rate_paise)::BIGINT);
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
            v_gross_payable := (v_sum_item_taxable - v_addl_disc_paise) + v_packing_charges + v_handling_charges + v_freight_charges + v_transport_charges;
            v_total_paise := v_gross_payable;
        END IF;
    END IF;

    SELECT (COALESCE(p.is_system_cash, FALSE) OR COALESCE(p.is_cash_counter, FALSE))
    INTO v_party_is_system_cash
    FROM public.parties p
    WHERE p.id = v_party_id AND p.store_id = v_store_id;

    v_raw_paid := GREATEST(0, public.safe_json_bigint(COALESCE(p_payload->>'paid_amount_paise', p_payload->>'amount_received_paise', p_payload->>'paid_paise'), 0));
    IF COALESCE(v_party_is_system_cash, FALSE) THEN
        v_raw_paid := GREATEST(0, v_total_paise);
        IF v_payment_mode = 'CREDIT' THEN
            v_payment_mode := 'CASH';
        END IF;
    END IF;

    IF v_payment_mode = 'CREDIT' THEN
        v_paid_paise := 0;
        v_balance_paise := v_total_paise;
        v_payment_status := 'UNPAID';
        v_cash_tendered_paise := 0;
        v_change_returned_paise := 0;
    ELSE
        v_paid_paise := LEAST(GREATEST(v_raw_paid, 0), GREATEST(0, v_total_paise));
        v_balance_paise := v_total_paise - v_paid_paise;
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
    v_show_bank_details := COALESCE((p_payload->>'show_bank_details')::boolean, TRUE);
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
        bill_to_address, ship_to_address, eway_bill_no, terms_conditions, show_stamp_signature, show_bank_details, customer_po_no, customer_po_date, source_b2b_document_id,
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
        v_bill_to_address, v_ship_to_address, v_eway_bill_no, v_terms_conditions, v_show_stamp_signature, v_show_bank_details, v_customer_po_no, v_customer_po_date, v_source_b2b_doc_id,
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

            v_item_qty := public.safe_json_numeric(COALESCE(v_item->>'quantity_billed', v_item->>'quantity', v_item->>'qty'), 1);
            IF v_item_qty = 0 THEN
                RAISE EXCEPTION 'Item quantity cannot be zero.';
            END IF;
            v_item_multiplier := GREATEST(0.0001, public.safe_json_numeric(v_item->>'conversion_multiplier', 1.0));
            v_item_base_qty := ABS(v_item_qty) * v_item_multiplier;
            v_item_rate_paise := public.safe_json_bigint(COALESCE(v_item->>'unit_rate_paise', v_item->>'rate_paise', v_item->>'taxable_rate_paise'), 0);
            v_item_is_return := (v_item_qty < 0 OR v_item_rate_paise < 0);
            v_item_total_paise := public.safe_json_bigint(COALESCE(v_item->>'total_item_paise', v_item->>'line_total_paise', v_item->>'total_paise'), ROUND(v_item_qty * v_item_rate_paise)::BIGINT);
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
                unit_rate_paise, is_return, discount_type, discount_value, discount_percent, discount_paise, discount_amount_paise,
                taxable_value_paise, gst_rate, cgst_paise, sgst_paise, igst_paise, total_item_paise,
                description, hsn_code, created_at
            ) VALUES (
                gen_random_uuid(), v_invoice_id, v_item_product_id, v_item_variant_id, v_item_size_id, v_item_uom_id, v_item_tier_level,
                v_item_qty, v_item_multiplier, CASE WHEN v_item_is_return THEN -v_item_base_qty ELSE v_item_base_qty END,
                v_item_rate_paise, v_item_is_return, v_item_disc_type, v_item_disc_val, v_item_disc_val, v_item_disc_amount_paise, v_item_disc_amount_paise,
                v_item_taxable_paise, v_item_tax_rate, v_item_cgst_paise, v_item_sgst_paise, v_item_igst_paise, v_item_total_paise,
                v_item_desc, v_item_hsn, NOW()
            );

            IF v_track_stock THEN
                v_signed_stock_delta := CASE WHEN v_item_is_return THEN v_item_base_qty ELSE -v_item_base_qty END;
                UPDATE public.products
                SET current_stock_base_qty = current_stock_base_qty + v_signed_stock_delta,
                    updated_at = NOW()
                WHERE id = v_item_product_id AND store_id = v_store_id
                RETURNING current_stock_base_qty INTO v_new_stock;

                IF v_item_size_id IS NOT NULL THEN
                    UPDATE public.product_sizes
                    SET current_stock_base_qty = current_stock_base_qty + v_signed_stock_delta
                    WHERE id = v_item_size_id AND store_id = v_store_id;
                END IF;

                IF v_item_variant_id IS NOT NULL THEN
                    UPDATE public.product_variants
                    SET current_stock_base_qty = current_stock_base_qty + v_signed_stock_delta
                    WHERE id = v_item_variant_id AND store_id = v_store_id;
                END IF;

                INSERT INTO public.stock_movements (
                    id, store_id, product_id, variant_id, size_id, warehouse_id,
                    movement_type, reference_type, reference_id, reference_number,
                    quantity_base_units, unit_cost_paise, balance_after_base_units,
                    notes, created_by, created_at
                ) VALUES (
                    gen_random_uuid(), v_store_id, v_item_product_id, v_item_variant_id, v_item_size_id, v_warehouse_id,
                    CASE WHEN v_item_is_return THEN 'RETURN_IN' ELSE 'OUTWARD_SALE' END,
                    CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
                    v_invoice_id, v_invoice_number,
                    v_signed_stock_delta, v_item_rate_paise, COALESCE(v_new_stock, 0),
                    CASE WHEN v_item_is_return THEN 'Material return on #' || v_invoice_number ELSE 'Sold on #' || v_invoice_number END,
                    v_actor_uid, NOW()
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
        v_invoice_date, v_debtors_account_id, v_party_id, GREATEST(0, v_total_paise), GREATEST(0, -v_total_paise),
        'Bill #' || v_invoice_number || ' (' || v_payment_status || ')', FALSE, v_actor_uid, NOW()
    );

    INSERT INTO public.ledger_entries (
        store_id, ledger_book, voucher_id, voucher_no, voucher_type,
        entry_date, account_id, party_id, debit_paise, credit_paise,
        narration, is_reversal, created_by, created_at
    ) VALUES (
        v_store_id, v_ledger_book, v_invoice_id, v_invoice_number,
        CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
        v_invoice_date, v_sales_account_id, NULL, GREATEST(0, -(v_total_paise - v_tax_paise)), GREATEST(0, v_total_paise - v_tax_paise),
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

        IF COALESCE(v_party_is_system_cash, FALSE) THEN
            v_auto_cash_rv_id := gen_random_uuid();
            v_auto_cash_vno := 'CASH-' || v_invoice_number;

            INSERT INTO public.receipt_vouchers (
                id, store_id, receipt_number, receipt_date, party_id, payment_mode,
                net_total_paise, total_adjusted_paise, total_discount_paise, excess_on_account_paise,
                narration, is_auto_cash, status, created_by, created_at, updated_at
            ) VALUES (
                v_auto_cash_rv_id, v_store_id, v_auto_cash_vno, v_invoice_date, v_party_id, v_payment_mode,
                v_paid_paise, v_paid_paise, 0, 0,
                'Auto Counter Cash Receipt for #' || v_invoice_number, TRUE, 'ACTIVE', v_actor_uid, NOW(), NOW()
            );

            INSERT INTO public.receipt_allocations (
                store_id, receipt_id, invoice_id, adjust_paise, discount_percent, discount_paise, remarks, created_at
            ) VALUES (
                v_store_id, v_auto_cash_rv_id, v_invoice_id, v_paid_paise, 0, 0,
                'Auto Cash Settlement #' || v_invoice_number, NOW()
            );

            INSERT INTO public.bill_payments (
                store_id, invoice_id, party_id, receipt_id, payment_number,
                payment_date, amount_paise, discount_paise, payment_mode, reference_number,
                notes, status, created_by, created_at
            ) VALUES (
                v_store_id, v_invoice_id, v_party_id, v_auto_cash_rv_id, v_auto_cash_vno,
                v_invoice_date, v_paid_paise, 0, v_payment_mode, v_invoice_number,
                'Auto Counter Cash Settlement #' || v_invoice_number, 'ACTIVE', v_actor_uid, NOW()
            ) RETURNING id INTO v_payment_id;

            INSERT INTO public.ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise,
                narration, is_reversal, created_by, created_at
            ) VALUES (
                v_store_id, 'TAX', v_auto_cash_rv_id, v_auto_cash_vno, 'RECEIPT',
                v_invoice_date,
                CASE WHEN v_payment_mode IN ('BANK_TRANSFER', 'BANK', 'UPI', 'CHEQUE') THEN v_bank_account_id ELSE v_cash_account_id END,
                NULL, v_paid_paise, 0,
                'Auto Cash Receipt #' || v_auto_cash_vno || ' (' || v_payment_mode || ')', FALSE, v_actor_uid, NOW()
            ), (
                v_store_id, 'TAX', v_auto_cash_rv_id, v_auto_cash_vno, 'RECEIPT',
                v_invoice_date, v_debtors_account_id, v_party_id,
                0, v_paid_paise,
                'Auto Cash Receipt against #' || v_invoice_number, FALSE, v_actor_uid, NOW()
            );
        ELSE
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

-- 3. Updated update_invoice_atomic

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
    v_item_is_return BOOLEAN := FALSE;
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
    v_signed_base_qty NUMERIC := 0;
    v_new_party_is_cash BOOLEAN := FALSE;
    v_manual_settled_paise BIGINT := 0;
    v_target_auto_cash_paise BIGINT := 0;
    v_auto_rv RECORD;
    v_le RECORD;
    v_cash_acc UUID;
    v_bank_acc UUID;
    v_auto_rv_vno TEXT;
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
                        CASE
                            WHEN public.safe_json_numeric(COALESCE(el->>'quantity_billed', el->>'quantity', el->>'qty'), 1) < 0
                              OR public.safe_json_bigint(COALESCE(el->>'unit_rate_paise', el->>'rate_paise', el->>'taxable_rate_paise'), 0) < 0
                            THEN -ABS(public.safe_json_numeric(COALESCE(el->>'quantity_billed', el->>'quantity', el->>'qty'), 1))
                                 * GREATEST(0.0001, public.safe_json_numeric(el->>'conversion_multiplier', 1.0))
                            ELSE ABS(public.safe_json_numeric(COALESCE(el->>'quantity_billed', el->>'quantity', el->>'qty'), 1))
                                 * GREATEST(0.0001, public.safe_json_numeric(el->>'conversion_multiplier', 1.0))
                        END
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
                        CASE
                            WHEN public.safe_json_numeric(COALESCE(el->>'quantity_billed', el->>'quantity', el->>'qty'), 1) < 0
                              OR public.safe_json_bigint(COALESCE(el->>'unit_rate_paise', el->>'rate_paise', el->>'taxable_rate_paise'), 0) < 0
                            THEN -ABS(public.safe_json_numeric(COALESCE(el->>'quantity_billed', el->>'quantity', el->>'qty'), 1))
                                 * GREATEST(0.0001, public.safe_json_numeric(el->>'conversion_multiplier', 1.0))
                            ELSE ABS(public.safe_json_numeric(COALESCE(el->>'quantity_billed', el->>'quantity', el->>'qty'), 1))
                                 * GREATEST(0.0001, public.safe_json_numeric(el->>'conversion_multiplier', 1.0))
                        END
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

        v_item_qty := public.safe_json_numeric(COALESCE(v_item->>'quantity_billed', v_item->>'quantity', v_item->>'qty'), 1);
        IF v_item_qty = 0 THEN
            RAISE EXCEPTION 'Item quantity cannot be zero.';
        END IF;
        v_item_multiplier := GREATEST(0.0001, public.safe_json_numeric(v_item->>'conversion_multiplier', 1.0));
        v_item_base_qty := ABS(v_item_qty) * v_item_multiplier;
        v_item_rate_paise := public.safe_json_bigint(COALESCE(v_item->>'unit_rate_paise', v_item->>'rate_paise', v_item->>'taxable_rate_paise'), 0);
        v_item_is_return := (v_item_qty < 0 OR v_item_rate_paise < 0);
        v_signed_base_qty := CASE WHEN v_item_is_return THEN -v_item_base_qty ELSE v_item_base_qty END;
        v_item_total_paise := public.safe_json_bigint(COALESCE(v_item->>'total_item_paise', v_item->>'line_total_paise', v_item->>'total_paise'), ROUND(v_item_qty * v_item_rate_paise)::BIGINT);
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
            unit_rate_paise, is_return, discount_type, discount_value, discount_percent, discount_paise, discount_amount_paise,
            taxable_value_paise, gst_rate, cgst_paise, sgst_paise, igst_paise, total_item_paise,
            description, hsn_code, created_at
        ) VALUES (
            gen_random_uuid(), v_invoice_id, v_item_product_id, v_item_variant_id, v_item_size_id, v_item_uom_id, 1,
            v_item_qty, v_item_multiplier, v_signed_base_qty,
            v_item_rate_paise, v_item_is_return, v_item_disc_type, v_item_disc_val, v_item_disc_val, v_item_disc_amount_paise, v_item_disc_amount_paise,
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
        v_new_total_paise := public.safe_json_bigint(COALESCE(p_payload->>'grand_total_paise', p_payload->>'total_paise'), v_gross_payable);
    ELSE
        v_taxable_paise := GREATEST(0, v_sum_item_taxable - v_addl_disc_paise);
        v_cgst_paise := 0;
        v_sgst_paise := 0;
        v_igst_paise := 0;
        v_tax_paise := 0;
        v_gross_payable := v_taxable_paise + v_packing_charges + v_handling_charges + v_freight_charges + v_transport_charges;
        v_new_total_paise := public.safe_json_bigint(COALESCE(p_payload->>'grand_total_paise', p_payload->>'total_paise'), v_gross_payable);
    END IF;

    v_cash_acc := public.get_ledger_account_id(v_store_id, 'ACC-CASH');
    v_bank_acc := public.get_ledger_account_id(v_store_id, 'ACC-BANK');
    v_debtors_acc := public.get_ledger_account_id(v_store_id, 'ACC-DEBTORS');

    SELECT (COALESCE(p.is_system_cash, FALSE) OR COALESCE(p.is_cash_counter, FALSE))
    INTO v_new_party_is_cash
    FROM public.parties p
    WHERE p.id = v_party_id AND p.store_id = v_store_id;

    -- Sum manual (non-auto-cash) settled payments first
    SELECT COALESCE(SUM(ra.adjust_paise + ra.discount_paise), 0)
    INTO v_manual_settled_paise
    FROM public.receipt_allocations ra
    JOIN public.receipt_vouchers rv ON rv.id = ra.receipt_id
    WHERE ra.invoice_id = v_invoice_id
      AND rv.store_id = v_store_id
      AND COALESCE(rv.is_auto_cash, FALSE) = FALSE
      AND COALESCE(rv.status, 'ACTIVE') NOT IN ('CANCELLED', 'VOIDED', 'DELETED');

    -- Include any legacy standalone (non-receipt) bill_payments when staying on same non-cash party
    IF v_manual_settled_paise = 0 AND NOT COALESCE(v_new_party_is_cash, FALSE) AND NOT EXISTS (
        SELECT 1 FROM public.receipt_allocations ra
        JOIN public.receipt_vouchers rv ON rv.id = ra.receipt_id
        WHERE ra.invoice_id = v_invoice_id AND COALESCE(rv.is_auto_cash, FALSE) = TRUE
          AND COALESCE(rv.status, 'ACTIVE') NOT IN ('CANCELLED', 'VOIDED', 'DELETED')
    ) THEN
        SELECT COALESCE(SUM(bp.amount_paise + COALESCE(bp.discount_paise, 0)), 0)
        INTO v_manual_settled_paise
        FROM public.bill_payments bp
        WHERE bp.invoice_id = v_invoice_id
          AND bp.store_id = v_store_id
          AND bp.receipt_id IS NULL
          AND COALESCE(bp.status, 'ACTIVE') NOT IN ('CANCELLED', 'VOIDED', 'DELETED');
    END IF;

    IF v_manual_settled_paise > GREATEST(0, v_new_total_paise) THEN
        RAISE EXCEPTION 'Cannot reduce bill total (% paise) below existing manual receipt allocations (% paise). Adjust the receipt first.',
            v_new_total_paise, v_manual_settled_paise;
    END IF;

    IF COALESCE(v_new_party_is_cash, FALSE) THEN
        v_target_auto_cash_paise := GREATEST(0, v_new_total_paise - v_manual_settled_paise);
    ELSE
        v_target_auto_cash_paise := 0;
    END IF;

    -- Cancel or resize existing is_auto_cash receipt_vouchers linked to this invoice
    FOR v_auto_rv IN
        SELECT rv.*
        FROM public.receipt_vouchers rv
        WHERE rv.store_id = v_store_id
          AND COALESCE(rv.is_auto_cash, FALSE) = TRUE
          AND COALESCE(rv.status, 'ACTIVE') NOT IN ('CANCELLED', 'VOIDED', 'DELETED')
          AND rv.id IN (
              SELECT DISTINCT ra.receipt_id
              FROM public.receipt_allocations ra
              WHERE ra.invoice_id = v_invoice_id AND ra.store_id = v_store_id
          )
        ORDER BY rv.id ASC
        FOR UPDATE
    LOOP
        v_auto_rv_vno := 'CASHUPD-' || TO_CHAR(clock_timestamp(), 'YYYYMMDDHH24MISSMS') || '-' || v_auto_rv.receipt_number;

        -- Reverse all existing ledger_entries for this auto-cash receipt
        FOR v_le IN
            SELECT * FROM public.ledger_entries WHERE store_id = v_store_id AND voucher_id = v_auto_rv.id
        LOOP
            INSERT INTO public.ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise,
                narration, is_reversal, created_by, created_at
            ) VALUES (
                v_store_id, v_le.ledger_book, v_auto_rv.id, v_auto_rv_vno, 'RECEIPT_REVERSAL',
                CURRENT_DATE, v_le.account_id, v_le.party_id,
                COALESCE(v_le.credit_paise, 0), COALESCE(v_le.debit_paise, 0),
                'Modify Auto-Cash Reversal #' || v_inv.invoice_number, TRUE, v_actor, NOW()
            );
        END LOOP;

        IF v_target_auto_cash_paise > 0 THEN
            UPDATE public.receipt_vouchers
            SET party_id = v_party_id,
                net_total_paise = v_target_auto_cash_paise,
                total_adjusted_paise = v_target_auto_cash_paise,
                updated_at = NOW()
            WHERE id = v_auto_rv.id AND store_id = v_store_id;

            UPDATE public.receipt_allocations
            SET adjust_paise = v_target_auto_cash_paise
            WHERE receipt_id = v_auto_rv.id AND invoice_id = v_invoice_id AND store_id = v_store_id;

            UPDATE public.bill_payments
            SET party_id = v_party_id,
                amount_paise = v_target_auto_cash_paise
            WHERE receipt_id = v_auto_rv.id AND invoice_id = v_invoice_id AND store_id = v_store_id;

            INSERT INTO public.ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise,
                narration, is_reversal, created_by, created_at
            ) VALUES (
                v_store_id, 'TAX', v_auto_rv.id, v_auto_rv_vno, 'RECEIPT',
                v_invoice_date,
                CASE WHEN UPPER(COALESCE(v_auto_rv.payment_mode, 'CASH')) IN ('BANK_TRANSFER', 'BANK', 'UPI', 'CHEQUE') THEN v_bank_acc ELSE v_cash_acc END,
                NULL, v_target_auto_cash_paise, 0,
                'Updated Auto-Cash Receipt #' || v_inv.invoice_number, FALSE, v_actor, NOW()
            ), (
                v_store_id, 'TAX', v_auto_rv.id, v_auto_rv_vno, 'RECEIPT',
                v_invoice_date, v_debtors_acc, v_party_id,
                0, v_target_auto_cash_paise,
                'Updated Auto-Cash Receipt #' || v_inv.invoice_number, FALSE, v_actor, NOW()
            );

            v_target_auto_cash_paise := 0; -- handled by existing receipt
        ELSE
            UPDATE public.receipt_vouchers
            SET status = 'CANCELLED',
                net_total_paise = 0,
                total_adjusted_paise = 0,
                total_discount_paise = 0,
                excess_on_account_paise = 0,
                updated_at = NOW()
            WHERE id = v_auto_rv.id AND store_id = v_store_id;

            DELETE FROM public.receipt_allocations WHERE receipt_id = v_auto_rv.id AND store_id = v_store_id;
            DELETE FROM public.bill_payments WHERE receipt_id = v_auto_rv.id AND store_id = v_store_id;
        END IF;
    END LOOP;

    -- If switched Regular Customer -> CASH and no auto-cash receipt existed yet, create one
    IF COALESCE(v_new_party_is_cash, FALSE) AND v_target_auto_cash_paise > 0 THEN
        v_auto_rv_vno := 'CASH-' || v_inv.invoice_number || '-' || UPPER(SUBSTRING(gen_random_uuid()::TEXT, 1, 4));
        INSERT INTO public.receipt_vouchers (
            id, store_id, receipt_number, receipt_date, party_id, payment_mode,
            net_total_paise, total_adjusted_paise, total_discount_paise, excess_on_account_paise,
            narration, is_auto_cash, status, created_by, created_at, updated_at
        ) VALUES (
            gen_random_uuid(), v_store_id, v_auto_rv_vno, v_invoice_date, v_party_id, 'CASH',
            v_target_auto_cash_paise, v_target_auto_cash_paise, 0, 0,
            'Auto Counter Cash Receipt for #' || v_inv.invoice_number, TRUE, 'ACTIVE', v_actor, NOW(), NOW()
        ) RETURNING * INTO v_auto_rv;

        INSERT INTO public.receipt_allocations (
            store_id, receipt_id, invoice_id, adjust_paise, discount_percent, discount_paise, remarks, created_at
        ) VALUES (
            v_store_id, v_auto_rv.id, v_invoice_id, v_target_auto_cash_paise, 0, 0,
            'Auto Cash Settlement #' || v_inv.invoice_number, NOW()
        );

        INSERT INTO public.bill_payments (
            store_id, invoice_id, party_id, receipt_id, payment_number,
            payment_date, amount_paise, discount_paise, payment_mode, reference_number,
            notes, status, created_by, created_at
        ) VALUES (
            v_store_id, v_invoice_id, v_party_id, v_auto_rv.id, v_auto_rv_vno,
            v_invoice_date, v_target_auto_cash_paise, 0, 'CASH', v_inv.invoice_number,
            'Auto Counter Cash Settlement #' || v_inv.invoice_number, 'ACTIVE', v_actor, NOW()
        );

        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise,
            narration, is_reversal, created_by, created_at
        ) VALUES (
            v_store_id, 'TAX', v_auto_rv.id, v_auto_rv_vno, 'RECEIPT',
            v_invoice_date, v_cash_acc, NULL, v_target_auto_cash_paise, 0,
            'Auto Cash Receipt #' || v_auto_rv_vno, FALSE, v_actor, NOW()
        ), (
            v_store_id, 'TAX', v_auto_rv.id, v_auto_rv_vno, 'RECEIPT',
            v_invoice_date, v_debtors_acc, v_party_id, 0, v_target_auto_cash_paise,
            'Auto Cash Receipt against #' || v_inv.invoice_number, FALSE, v_actor, NOW()
        );
    END IF;

    v_settled_paise := CASE
        WHEN COALESCE(v_new_party_is_cash, FALSE) THEN GREATEST(0, v_new_total_paise)
        ELSE v_manual_settled_paise
    END;

    v_old_balance_paise := COALESCE(v_inv.balance_amount_paise, 0);
    v_new_balance_paise := v_new_total_paise - v_settled_paise;
    v_new_payment_status := CASE
        WHEN v_new_balance_paise <= 0 AND (v_settled_paise > 0 OR COALESCE(v_new_party_is_cash, FALSE) OR v_new_total_paise <= 0) THEN 'PAID'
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
        CURRENT_DATE, v_old_sales_acc, v_inv.party_id,
        GREATEST(0, COALESCE(v_inv.total_paise, 0) - v_old_tax_paise - v_old_round_off),
        GREATEST(0, -(COALESCE(v_inv.total_paise, 0) - v_old_tax_paise - v_old_round_off)),
        'MODIFY REVERSAL: #' || v_inv.invoice_number, TRUE, v_actor, NOW()
    ), (
        v_store_id, v_old_book, v_inv.id, v_rev_vno, 'SALE_REVERSAL',
        CURRENT_DATE, v_debtors_acc, v_inv.party_id,
        GREATEST(0, -COALESCE(v_inv.total_paise, 0)),
        GREATEST(0, COALESCE(v_inv.total_paise, 0)),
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
        v_invoice_date, v_debtors_acc, v_party_id,
        GREATEST(0, v_new_total_paise), GREATEST(0, -v_new_total_paise),
        'MODIFIED BILL #' || v_inv.invoice_number, FALSE, v_actor, NOW()
    ), (
        v_store_id, v_new_book, v_inv.id, v_upd_vno,
        CASE WHEN v_invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
        v_invoice_date, v_new_sales_acc, NULL,
        GREATEST(0, -(v_new_total_paise - v_tax_paise)), GREATEST(0, v_new_total_paise - v_tax_paise),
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

-- 4. Fixed delete_invoice_with_pin_atomic (no DISTINCT + FOR UPDATE)

CREATE OR REPLACE FUNCTION public.delete_invoice_with_pin_atomic(
    p_store_id UUID,
    p_invoice_id UUID,
    p_approval_pin TEXT DEFAULT NULL::TEXT,
    p_reason TEXT DEFAULT NULL::TEXT,
    p_delete_pin_hash TEXT DEFAULT NULL::TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
    v_actor UUID := auth.uid();
    v_inv RECORD;
    v_item RECORD;
    v_rv RECORD;
    v_le RECORD;
    v_bp RECORD;
    v_items_payload JSONB;
    v_party_name TEXT;
    v_track_stock BOOLEAN := TRUE;
    v_curr_stock NUMERIC := 0;
    v_sales_acc UUID;
    v_debtors_acc UUID;
    v_cash_acc UUID;
    v_bank_acc UUID;
    v_disc_acc UUID;
    v_cgst_acc UUID;
    v_sgst_acc UUID;
    v_igst_acc UUID;
    v_round_off_acc UUID;
    v_book VARCHAR(20);
    v_del_vno TEXT;
    v_rv_del_vno TEXT;
    v_old_tax BIGINT := 0;
    v_old_ro BIGINT := 0;
    v_ledger_diff BIGINT := 0;
    v_rv_ledger_diff BIGINT := 0;
    v_reason_text TEXT;
    v_alloc_adjust_paise BIGINT := 0;
    v_alloc_discount_paise BIGINT := 0;
    v_has_other_allocs BOOLEAN := FALSE;
    v_cancelled_receipt_ids UUID[] := ARRAY[]::UUID[];
    v_reduced_receipt_ids UUID[] := ARRAY[]::UUID[];
    v_cancelled_receipts_count INT := 0;
    v_reduced_receipts_count INT := 0;
    v_deleted_payment_paise BIGINT := 0;
    v_reversed_discount_paise BIGINT := 0;
    v_pay_acc UUID;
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

    -- Idempotent return if already cancelled/deleted
    IF UPPER(COALESCE(v_inv.status, 'ACTIVE')) IN ('CANCELLED', 'VOIDED', 'DELETED')
       OR v_inv.voided_at IS NOT NULL THEN
        RETURN jsonb_build_object(
            'success', TRUE,
            'deleted', TRUE,
            'already_deleted', TRUE,
            'invoice_id', v_inv.id,
            'invoice_number', v_inv.invoice_number,
            'cancelled_receipts_count', 0,
            'reduced_receipts_count', 0,
            'deleted_payment_paise', 0,
            'reversed_discount_paise', 0,
            'status', 'CANCELLED',
            'message', 'Bill #' || v_inv.invoice_number || ' was already deleted.'
        );
    END IF;

    IF COALESCE(v_inv.is_converted, FALSE) = TRUE THEN
        RAISE EXCEPTION 'Cannot delete an Estimate Memo already converted to a Tax Invoice.';
    END IF;

    v_reason_text := COALESCE(NULLIF(BTRIM(p_reason), ''), 'Deleted with Delete Memo PIN');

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

    -- Resolve ledger accounts once
    v_book := CASE WHEN v_inv.invoice_type = 'PAKKA_GST' THEN 'TAX' ELSE 'MEMO' END;
    v_debtors_acc := public.get_ledger_account_id(p_store_id, 'ACC-DEBTORS');
    v_cash_acc := public.get_ledger_account_id(p_store_id, 'ACC-CASH');
    v_bank_acc := public.get_ledger_account_id(p_store_id, 'ACC-BANK');
    v_disc_acc := public.get_ledger_account_id(p_store_id, 'ACC-DISCOUNT');
    v_cgst_acc := public.get_ledger_account_id(p_store_id, 'ACC-CGST-OUT');
    v_sgst_acc := public.get_ledger_account_id(p_store_id, 'ACC-SGST-OUT');
    v_igst_acc := public.get_ledger_account_id(p_store_id, 'ACC-IGST-OUT');
    v_round_off_acc := public.get_ledger_account_id(p_store_id, 'ACC-ROUNDOFF');

    -- =========================================================================
    -- 1. CASCADE-DELETE / REDUCE LINKED RECEIPT VOUCHERS (ZERO ON-ACCOUNT)
    -- =========================================================================
    FOR v_rv IN
        SELECT rv.*
        FROM public.receipt_vouchers rv
        WHERE rv.store_id = p_store_id
          AND COALESCE(rv.status, 'ACTIVE') NOT IN ('CANCELLED', 'VOIDED', 'DELETED')
          AND rv.id IN (
              SELECT DISTINCT ra.receipt_id
              FROM public.receipt_allocations ra
              WHERE ra.invoice_id = p_invoice_id
                AND ra.store_id = p_store_id
          )
        ORDER BY rv.id ASC
        FOR UPDATE
    LOOP
        SELECT
            COALESCE(SUM(ra.adjust_paise), 0),
            COALESCE(SUM(ra.discount_paise), 0)
        INTO v_alloc_adjust_paise, v_alloc_discount_paise
        FROM public.receipt_allocations ra
        WHERE ra.receipt_id = v_rv.id
          AND ra.invoice_id = p_invoice_id
          AND ra.store_id = p_store_id;

        SELECT EXISTS (
            SELECT 1
            FROM public.receipt_allocations ra2
            WHERE ra2.receipt_id = v_rv.id
              AND ra2.invoice_id <> p_invoice_id
              AND ra2.store_id = p_store_id
        ) INTO v_has_other_allocs;

        v_rv_del_vno := 'RCPVOID-' || TO_CHAR(clock_timestamp(), 'YYYYMMDDHH24MISSMS') || '-' || v_rv.receipt_number;

        IF NOT v_has_other_allocs AND COALESCE(v_rv.excess_on_account_paise, 0) = 0 THEN
            -- Case A: Receipt covers ONLY this memo -> cancel entire receipt
            UPDATE public.receipt_vouchers
            SET status = 'CANCELLED',
                net_total_paise = 0,
                total_adjusted_paise = 0,
                total_discount_paise = 0,
                excess_on_account_paise = 0,
                updated_at = NOW()
            WHERE id = v_rv.id AND store_id = p_store_id;

            DELETE FROM public.receipt_allocations
            WHERE receipt_id = v_rv.id AND store_id = p_store_id;

            DELETE FROM public.bill_payments
            WHERE receipt_id = v_rv.id AND store_id = p_store_id;

            FOR v_le IN
                SELECT *
                FROM public.ledger_entries
                WHERE store_id = p_store_id
                  AND voucher_id = v_rv.id
            LOOP
                INSERT INTO public.ledger_entries (
                    store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                    entry_date, account_id, party_id, debit_paise, credit_paise,
                    narration, is_reversal, created_by, created_at
                ) VALUES (
                    p_store_id,
                    v_le.ledger_book,
                    v_rv.id,
                    v_rv_del_vno,
                    'RECEIPT_REVERSAL',
                    CURRENT_DATE,
                    v_le.account_id,
                    v_le.party_id,
                    COALESCE(v_le.credit_paise, 0),
                    COALESCE(v_le.debit_paise, 0),
                    'PIN DELETE RECEIPT REVERSAL: #' || v_rv.receipt_number || ' (Memo #' || v_inv.invoice_number || ')',
                    TRUE,
                    v_actor,
                    NOW()
                );
            END LOOP;

            v_cancelled_receipt_ids := array_append(v_cancelled_receipt_ids, v_rv.id);
            v_cancelled_receipts_count := v_cancelled_receipts_count + 1;
            v_deleted_payment_paise := v_deleted_payment_paise + COALESCE(v_rv.net_total_paise, 0);
            v_reversed_discount_paise := v_reversed_discount_paise + COALESCE(v_rv.total_discount_paise, 0);
        ELSE
            -- Case B: Multi-bill receipt (or has unrelated excess) -> remove only this memo's share
            DELETE FROM public.receipt_allocations
            WHERE receipt_id = v_rv.id
              AND invoice_id = p_invoice_id
              AND store_id = p_store_id;

            DELETE FROM public.bill_payments
            WHERE receipt_id = v_rv.id
              AND invoice_id = p_invoice_id
              AND store_id = p_store_id;

            UPDATE public.receipt_vouchers
            SET net_total_paise = GREATEST(0, net_total_paise - v_alloc_adjust_paise),
                total_adjusted_paise = GREATEST(0, total_adjusted_paise - v_alloc_adjust_paise),
                total_discount_paise = GREATEST(0, total_discount_paise - v_alloc_discount_paise),
                updated_at = NOW()
            WHERE id = v_rv.id AND store_id = p_store_id;

            v_pay_acc := CASE WHEN UPPER(COALESCE(v_rv.payment_mode, 'CASH')) = 'CASH' THEN v_cash_acc ELSE v_bank_acc END;

            IF v_alloc_adjust_paise > 0 THEN
                INSERT INTO public.ledger_entries (
                    store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                    entry_date, account_id, party_id, debit_paise, credit_paise,
                    narration, is_reversal, created_by, created_at
                ) VALUES (
                    p_store_id, 'TAX', v_rv.id, v_rv_del_vno, 'RECEIPT_REVERSAL',
                    CURRENT_DATE, v_pay_acc, NULL, 0, v_alloc_adjust_paise,
                    'PIN DELETE PARTIAL RECEIPT REVERSAL: #' || v_rv.receipt_number || ' (Memo #' || v_inv.invoice_number || ')',
                    TRUE, v_actor, NOW()
                );
            END IF;

            IF v_alloc_discount_paise > 0 THEN
                INSERT INTO public.ledger_entries (
                    store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                    entry_date, account_id, party_id, debit_paise, credit_paise,
                    narration, is_reversal, created_by, created_at
                ) VALUES (
                    p_store_id, 'TAX', v_rv.id, v_rv_del_vno, 'RECEIPT_REVERSAL',
                    CURRENT_DATE, v_disc_acc, NULL, 0, v_alloc_discount_paise,
                    'PIN DELETE RECEIPT DISCOUNT REVERSAL: #' || v_rv.receipt_number || ' (Memo #' || v_inv.invoice_number || ')',
                    TRUE, v_actor, NOW()
                );
            END IF;

            IF (v_alloc_adjust_paise + v_alloc_discount_paise) > 0 THEN
                INSERT INTO public.ledger_entries (
                    store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                    entry_date, account_id, party_id, debit_paise, credit_paise,
                    narration, is_reversal, created_by, created_at
                ) VALUES (
                    p_store_id, 'TAX', v_rv.id, v_rv_del_vno, 'RECEIPT_REVERSAL',
                    CURRENT_DATE, v_debtors_acc, v_rv.party_id, (v_alloc_adjust_paise + v_alloc_discount_paise), 0,
                    'PIN DELETE RECEIPT REVERSAL: #' || v_rv.receipt_number || ' (Memo #' || v_inv.invoice_number || ')',
                    TRUE, v_actor, NOW()
                );
            END IF;

            v_reduced_receipt_ids := array_append(v_reduced_receipt_ids, v_rv.id);
            v_reduced_receipts_count := v_reduced_receipts_count + 1;
            v_deleted_payment_paise := v_deleted_payment_paise + v_alloc_adjust_paise;
            v_reversed_discount_paise := v_reversed_discount_paise + v_alloc_discount_paise;
        END IF;

        SELECT COALESCE(SUM(debit_paise - credit_paise), 0)
        INTO v_rv_ledger_diff
        FROM public.ledger_entries
        WHERE store_id = p_store_id AND voucher_id = v_rv.id;

        IF v_rv_ledger_diff <> 0 THEN
            RAISE EXCEPTION 'DOUBLE_ENTRY_IMBALANCE: Receipt reversal diff = % paise on #%.', v_rv_ledger_diff, v_rv.receipt_number;
        END IF;
    END LOOP;

    -- =========================================================================
    -- 2. REVERSE & DELETE ANY STANDALONE BILL_PAYMENTS (E.G. COUNTER CASH POS)
    -- =========================================================================
    v_del_vno := 'PINVOID-' || TO_CHAR(clock_timestamp(), 'YYYYMMDDHH24MISSMS') || '-' || v_inv.invoice_number;

    FOR v_bp IN
        SELECT *
        FROM public.bill_payments
        WHERE invoice_id = p_invoice_id
          AND store_id = p_store_id
          AND COALESCE(status, 'ACTIVE') NOT IN ('CANCELLED', 'VOIDED', 'DELETED')
        ORDER BY created_at ASC, id ASC
    LOOP
        v_pay_acc := CASE WHEN UPPER(COALESCE(v_bp.payment_mode, 'CASH')) = 'CASH' THEN v_cash_acc ELSE v_bank_acc END;

        IF COALESCE(v_bp.amount_paise, 0) > 0 THEN
            INSERT INTO public.ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise,
                narration, is_reversal, created_by, created_at
            ) VALUES (
                p_store_id, v_book, v_inv.id, v_del_vno, 'RECEIPT_REVERSAL',
                CURRENT_DATE, v_pay_acc, NULL, 0, COALESCE(v_bp.amount_paise, 0),
                'PIN DELETE PAYMENT REVERSAL: #' || v_inv.invoice_number,
                TRUE, v_actor, NOW()
            );
        END IF;

        IF COALESCE(v_bp.discount_paise, 0) > 0 THEN
            INSERT INTO public.ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise,
                narration, is_reversal, created_by, created_at
            ) VALUES (
                p_store_id, v_book, v_inv.id, v_del_vno, 'RECEIPT_REVERSAL',
                CURRENT_DATE, v_disc_acc, NULL, 0, COALESCE(v_bp.discount_paise, 0),
                'PIN DELETE PAYMENT DISCOUNT REVERSAL: #' || v_inv.invoice_number,
                TRUE, v_actor, NOW()
            );
        END IF;

        IF (COALESCE(v_bp.amount_paise, 0) + COALESCE(v_bp.discount_paise, 0)) > 0 THEN
            INSERT INTO public.ledger_entries (
                store_id, ledger_book, voucher_id, voucher_no, voucher_type,
                entry_date, account_id, party_id, debit_paise, credit_paise,
                narration, is_reversal, created_by, created_at
            ) VALUES (
                p_store_id, v_book, v_inv.id, v_del_vno, 'RECEIPT_REVERSAL',
                CURRENT_DATE, v_debtors_acc, v_inv.party_id,
                (COALESCE(v_bp.amount_paise, 0) + COALESCE(v_bp.discount_paise, 0)), 0,
                'PIN DELETE PAYMENT REVERSAL: #' || v_inv.invoice_number,
                TRUE, v_actor, NOW()
            );
        END IF;

        DELETE FROM public.bill_payments
        WHERE id = v_bp.id AND store_id = p_store_id;

        v_deleted_payment_paise := v_deleted_payment_paise + COALESCE(v_bp.amount_paise, 0);
        v_reversed_discount_paise := v_reversed_discount_paise + COALESCE(v_bp.discount_paise, 0);
    END LOOP;

    -- =========================================================================
    -- 3. RESTORE SIGNED ITEM STOCK DELTAS (NORMAL +QTY, RETURN ROWS -QTY)
    -- =========================================================================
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

    -- =========================================================================
    -- 4. REVERSE MEMO / INVOICE SALE LEDGER ENTRIES
    -- =========================================================================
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
        CURRENT_DATE, v_sales_acc, v_inv.party_id,
        GREATEST(0, COALESCE(v_inv.total_paise, 0) - v_old_tax - v_old_ro),
        GREATEST(0, -(COALESCE(v_inv.total_paise, 0) - v_old_tax - v_old_ro)),
        'PIN DELETE REVERSAL: #' || v_inv.invoice_number, TRUE, v_actor, NOW()
    ), (
        p_store_id, v_book, v_inv.id, v_del_vno, 'SALE_REVERSAL',
        CURRENT_DATE, v_debtors_acc, v_inv.party_id,
        GREATEST(0, -COALESCE(v_inv.total_paise, 0)),
        GREATEST(0, COALESCE(v_inv.total_paise, 0)),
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
            'party_id', v_inv.party_id,
            'cancelled_receipt_ids', v_cancelled_receipt_ids,
            'reduced_receipt_ids', v_reduced_receipt_ids,
            'deleted_payment_paise', v_deleted_payment_paise,
            'reversed_discount_paise', v_reversed_discount_paise,
            'reason', v_reason_text,
            'restored_total_paise', v_inv.total_paise
        ),
        NOW(), NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'deleted', TRUE,
        'invoice_id', v_inv.id,
        'invoice_number', v_inv.invoice_number,
        'cancelled_receipts_count', v_cancelled_receipts_count,
        'reduced_receipts_count', v_reduced_receipts_count,
        'deleted_payment_paise', v_deleted_payment_paise,
        'reversed_discount_paise', v_reversed_discount_paise,
        'status', 'CANCELLED',
        'message', 'Bill #' || v_inv.invoice_number || ' deleted and linked receipts/stock/ledger reversed cleanly.'
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.delete_invoice_with_pin_atomic(uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_invoice_with_pin_atomic(uuid, uuid, text, text, text) TO authenticated;


-- 5. Old-PIN Verification inside set_store_memo_pins
DROP FUNCTION IF EXISTS public.set_store_memo_pins(UUID, TEXT, TEXT, TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.set_store_memo_pins(
    p_store_id UUID,
    p_modify_pin TEXT DEFAULT NULL,
    p_delete_pin TEXT DEFAULT NULL,
    p_modify_pin_hash TEXT DEFAULT NULL,
    p_delete_pin_hash TEXT DEFAULT NULL,
    p_old_modify_pin_hash TEXT DEFAULT NULL,
    p_old_delete_pin_hash TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_actor UUID := auth.uid();
    v_role TEXT;
    v_mod_pin TEXT := NULLIF(btrim(COALESCE(p_modify_pin, '')), '');
    v_del_pin TEXT := NULLIF(btrim(COALESCE(p_delete_pin, '')), '');
    v_mod_hash_in TEXT := NULLIF(lower(btrim(COALESCE(p_modify_pin_hash, ''))), '');
    v_del_hash_in TEXT := NULLIF(lower(btrim(COALESCE(p_delete_pin_hash, ''))), '');
    v_old_mod_hash_in TEXT := NULLIF(lower(btrim(COALESCE(p_old_modify_pin_hash, ''))), '');
    v_old_del_hash_in TEXT := NULLIF(lower(btrim(COALESCE(p_old_delete_pin_hash, ''))), '');
    v_existing_mod TEXT;
    v_existing_del TEXT;
    v_new_mod_hash TEXT;
    v_new_del_hash TEXT;
BEGIN
    PERFORM public.assert_store_access(p_store_id, NULL, NULL, TRUE);

    IF NOT public.is_platform_super_admin() THEN
        SELECT UPPER(COALESCE(role, ''))
        INTO v_role
        FROM public.user_stores
        WHERE store_id = p_store_id
          AND user_id = v_actor
          AND COALESCE(member_status, 'ACTIVE') = 'ACTIVE'
        LIMIT 1;

        IF v_role NOT IN ('OWNER', 'COMPANY_ADMIN') THEN
            RAISE EXCEPTION 'FORBIDDEN: Only Store Owner or Company Admin can update Memo PINs.';
        END IF;
    END IF;

    IF v_mod_pin IS NULL AND v_del_pin IS NULL AND v_mod_hash_in IS NULL AND v_del_hash_in IS NULL THEN
        RAISE EXCEPTION 'Provide at least one PIN or hash (Modify Memo PIN or Delete Memo PIN).';
    END IF;

    IF v_mod_pin IS NOT NULL AND v_mod_pin !~ '^[0-9]{4,6}$' THEN
        RAISE EXCEPTION 'Modify Memo PIN must be 4 to 6 numeric digits.';
    END IF;

    IF v_del_pin IS NOT NULL AND v_del_pin !~ '^[0-9]{4,6}$' THEN
        RAISE EXCEPTION 'Delete Memo PIN must be 4 to 6 numeric digits.';
    END IF;

    IF v_mod_hash_in IS NOT NULL AND v_mod_hash_in !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'Invalid Modify Memo PIN hash format.';
    END IF;

    IF v_del_hash_in IS NOT NULL AND v_del_hash_in !~ '^[0-9a-f]{64}$' THEN
        RAISE EXCEPTION 'Invalid Delete Memo PIN hash format.';
    END IF;

    IF v_mod_pin IS NOT NULL AND v_del_pin IS NOT NULL AND v_mod_pin = v_del_pin THEN
        RAISE EXCEPTION 'Modify Memo PIN and Delete Memo PIN must be different.';
    END IF;

    IF v_mod_hash_in IS NOT NULL AND v_del_hash_in IS NOT NULL AND v_mod_hash_in = v_del_hash_in THEN
        RAISE EXCEPTION 'Modify Memo PIN and Delete Memo PIN must be different.';
    END IF;

    SELECT
        NULLIF(btrim(ss.memo_modify_pin_hash), ''),
        COALESCE(
            NULLIF(btrim(ss.memo_delete_pin_hash), ''),
            NULLIF(btrim(ss.owner_approval_pin_hash), '')
        )
    INTO v_existing_mod, v_existing_del
    FROM public.store_settings ss
    WHERE ss.store_id = p_store_id;

    -- Require current (old) PIN hash when changing an already-configured PIN
    IF (v_mod_pin IS NOT NULL OR v_mod_hash_in IS NOT NULL) AND v_existing_mod IS NOT NULL THEN
        IF v_old_mod_hash_in IS NULL OR lower(v_existing_mod) <> v_old_mod_hash_in THEN
            RAISE EXCEPTION 'Current Modify Memo PIN is incorrect.';
        END IF;
    END IF;

    IF (v_del_pin IS NOT NULL OR v_del_hash_in IS NOT NULL) AND v_existing_del IS NOT NULL THEN
        IF v_existing_del !~ '^\$2[aby]\$' THEN
            IF v_old_del_hash_in IS NULL OR lower(v_existing_del) <> v_old_del_hash_in THEN
                RAISE EXCEPTION 'Current Delete Memo PIN is incorrect.';
            END IF;
        END IF;
    END IF;

    -- Sequential same-PIN check across domains when raw PINs are supplied
    IF v_mod_pin IS NOT NULL AND v_del_pin IS NULL AND v_del_hash_in IS NULL AND v_existing_del IS NOT NULL THEN
        IF v_existing_del ~ '^\$2[aby]\$' THEN
            IF extensions.crypt(v_mod_pin, v_existing_del) = v_existing_del THEN
                RAISE EXCEPTION 'Modify Memo PIN and Delete Memo PIN must be different.';
            END IF;
        ELSIF lower(v_existing_del) = public.compute_memo_pin_sha256(p_store_id, 'delete', v_mod_pin) THEN
            RAISE EXCEPTION 'Modify Memo PIN and Delete Memo PIN must be different.';
        END IF;
    END IF;

    IF v_del_pin IS NOT NULL AND v_mod_pin IS NULL AND v_mod_hash_in IS NULL AND v_existing_mod IS NOT NULL THEN
        IF lower(v_existing_mod) = public.compute_memo_pin_sha256(p_store_id, 'modify', v_del_pin) THEN
            RAISE EXCEPTION 'Modify Memo PIN and Delete Memo PIN must be different.';
        END IF;
    END IF;

    v_new_mod_hash := COALESCE(
        v_mod_hash_in,
        CASE WHEN v_mod_pin IS NOT NULL THEN public.compute_memo_pin_sha256(p_store_id, 'modify', v_mod_pin) ELSE NULL END,
        v_existing_mod
    );
    v_new_del_hash := COALESCE(
        v_del_hash_in,
        CASE WHEN v_del_pin IS NOT NULL THEN public.compute_memo_pin_sha256(p_store_id, 'delete', v_del_pin) ELSE NULL END,
        v_existing_del
    );

    INSERT INTO public.store_settings (
        store_id,
        memo_modify_pin_hash,
        memo_delete_pin_hash,
        owner_approval_pin_hash,
        is_pin_configured,
        updated_at
    ) VALUES (
        p_store_id,
        v_new_mod_hash,
        v_new_del_hash,
        v_new_del_hash,
        (v_new_mod_hash IS NOT NULL OR v_new_del_hash IS NOT NULL),
        NOW()
    )
    ON CONFLICT (store_id) DO UPDATE SET
        memo_modify_pin_hash = COALESCE(EXCLUDED.memo_modify_pin_hash, public.store_settings.memo_modify_pin_hash),
        memo_delete_pin_hash = COALESCE(EXCLUDED.memo_delete_pin_hash, public.store_settings.memo_delete_pin_hash),
        owner_approval_pin_hash = COALESCE(EXCLUDED.memo_delete_pin_hash, public.store_settings.owner_approval_pin_hash),
        is_pin_configured = TRUE,
        updated_at = NOW();

    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, table_name, record_id,
        action, new_state, created_at, timestamp
    ) VALUES (
        p_store_id, v_actor, 'store_settings', p_store_id::TEXT, 'store_settings', p_store_id::TEXT,
        'MEMO_PINS_UPDATED',
        jsonb_build_object(
            'updated_modify_pin', (v_mod_pin IS NOT NULL OR v_mod_hash_in IS NOT NULL),
            'updated_delete_pin', (v_del_pin IS NOT NULL OR v_del_hash_in IS NOT NULL),
            'has_modify_pin', v_new_mod_hash IS NOT NULL,
            'has_delete_pin', v_new_del_hash IS NOT NULL
        ),
        NOW(), NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'has_modify_pin', v_new_mod_hash IS NOT NULL,
        'has_delete_pin', v_new_del_hash IS NOT NULL,
        'memo_modify_pin_hash', v_new_mod_hash,
        'memo_delete_pin_hash', v_new_del_hash
    );
END;
$$;

REVOKE ALL ON FUNCTION public.set_store_memo_pins(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_store_memo_pins(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
