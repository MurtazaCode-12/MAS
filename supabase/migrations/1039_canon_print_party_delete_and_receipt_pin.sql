-- ============================================================================
-- MIGRATION 1039:
-- 1. Fix trg_protect_system_cash_party (strictly OLD.is_system_cash = TRUE)
-- 2. One-time safe numeric prefix cleanup on parties.name + sync to invoices
-- 3. Fix delete_invoice_with_pin_atomic (23502 on NULL product_id/unit_rate,
--    NULL p_reason, zero balance_due_paise writes, zero DISTINCT+FOR UPDATE)
-- 4. Add delete_receipt_voucher_with_pin_atomic (Delete PIN verified)
-- ============================================================================

-- 1. Strictly scope Built-in CASH party protection to OLD.is_system_cash = TRUE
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

-- 2. Safe one-time numeric prefix cleanup on parties.name + sync to invoices
DO $$
DECLARE
    v_party RECORD;
    v_clean_name TEXT;
    v_exists BOOLEAN;
BEGIN
    FOR v_party IN
        SELECT id, store_id, name
        FROM public.parties
        WHERE COALESCE(is_system_cash, FALSE) = FALSE
          AND deleted_at IS NULL
          AND name ~ '^[0-9]{2,6}\s*[-–—:]\s+'
    LOOP
        v_clean_name := BTRIM(regexp_replace(v_party.name, '^[0-9]{2,6}\s*[-–—:]\s+', ''));
        IF v_clean_name <> '' AND v_clean_name <> v_party.name THEN
            SELECT EXISTS (
                SELECT 1
                FROM public.parties p2
                WHERE p2.store_id = v_party.store_id
                  AND p2.id <> v_party.id
                  AND p2.deleted_at IS NULL
                  AND LOWER(BTRIM(p2.name)) = LOWER(v_clean_name)
            ) INTO v_exists;

            IF NOT v_exists THEN
                UPDATE public.parties
                SET name = v_clean_name,
                    updated_at = NOW()
                WHERE id = v_party.id;

                PERFORM set_config('mas.trusted_invoice_rpc', 'on', TRUE);
                UPDATE public.invoices
                SET customer_name = v_clean_name,
                    updated_at = NOW()
                WHERE store_id = v_party.store_id
                  AND party_id = v_party.id
                  AND customer_name IS DISTINCT FROM v_clean_name;
            END IF;
        END IF;
    END LOOP;
END $$;

CREATE OR REPLACE FUNCTION public.trg_sync_party_name_to_invoices()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.name IS DISTINCT FROM OLD.name AND BTRIM(COALESCE(NEW.name, '')) <> '' THEN
        PERFORM set_config('mas.trusted_invoice_rpc', 'on', TRUE);
        UPDATE public.invoices
        SET customer_name = NEW.name,
            updated_at = NOW()
        WHERE store_id = NEW.store_id
          AND party_id = NEW.id
          AND customer_name IS DISTINCT FROM NEW.name;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS sync_party_name_to_invoices ON public.parties;
CREATE TRIGGER sync_party_name_to_invoices
    AFTER UPDATE OF name ON public.parties
    FOR EACH ROW
    EXECUTE FUNCTION public.trg_sync_party_name_to_invoices();

-- 3. Fix delete_invoice_with_pin_atomic (no 23502 on NULL product_id/unit_rate/reason)
DROP FUNCTION IF EXISTS public.delete_invoice_with_pin_atomic(uuid, uuid, text, text, text);
CREATE OR REPLACE FUNCTION public.delete_invoice_with_pin_atomic(
    p_store_id UUID,
    p_invoice_id UUID,
    p_approval_pin TEXT DEFAULT NULL::TEXT,
    p_reason TEXT DEFAULT ''::TEXT,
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

    v_reason_text := COALESCE(NULLIF(BTRIM(COALESCE(p_reason, '')), ''), 'Deleted with Delete Memo PIN');

    SELECT name INTO v_party_name FROM public.parties WHERE id = v_inv.party_id AND store_id = p_store_id;
    v_party_name := COALESCE(NULLIF(BTRIM(v_party_name), ''), NULLIF(BTRIM(v_inv.customer_name), ''), 'Customer');
    SELECT jsonb_agg(to_jsonb(i)) INTO v_items_payload FROM public.invoice_items i WHERE i.invoice_id = p_invoice_id;

    INSERT INTO public.voided_documents_archive (
        store_id, document_type, document_id, document_number,
        party_id, party_name, total_paise, deleted_by, deleted_at,
        deletion_reason, document_payload
    ) VALUES (
        p_store_id,
        CASE WHEN v_inv.invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
        v_inv.id, COALESCE(v_inv.invoice_number, v_inv.id::TEXT),
        v_inv.party_id, v_party_name, COALESCE(v_inv.total_paise, 0), v_actor, NOW(),
        v_reason_text,
        jsonb_build_object('header', to_jsonb(v_inv), 'items', COALESCE(v_items_payload, '[]'::JSONB))
    );

    v_book := CASE WHEN v_inv.invoice_type = 'PAKKA_GST' THEN 'TAX' ELSE 'MEMO' END;
    v_debtors_acc := public.get_ledger_account_id(p_store_id, 'ACC-DEBTORS');
    v_cash_acc := public.get_ledger_account_id(p_store_id, 'ACC-CASH');
    v_bank_acc := public.get_ledger_account_id(p_store_id, 'ACC-BANK');
    v_disc_acc := public.get_ledger_account_id(p_store_id, 'ACC-DISCOUNT');
    v_cgst_acc := public.get_ledger_account_id(p_store_id, 'ACC-CGST-OUT');
    v_sgst_acc := public.get_ledger_account_id(p_store_id, 'ACC-SGST-OUT');
    v_igst_acc := public.get_ledger_account_id(p_store_id, 'ACC-IGST-OUT');
    v_round_off_acc := public.get_ledger_account_id(p_store_id, 'ACC-ROUNDOFF');

    -- 1. Cascade-delete / reduce linked receipt_vouchers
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

        v_rv_del_vno := 'RCPVOID-' || TO_CHAR(clock_timestamp(), 'YYYYMMDDHH24MISSMS') || '-' || COALESCE(v_rv.receipt_number, v_rv.id::TEXT);

        IF NOT v_has_other_allocs AND COALESCE(v_rv.excess_on_account_paise, 0) = 0 THEN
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
                    COALESCE(v_le.ledger_book, v_book),
                    v_rv.id,
                    v_rv_del_vno,
                    'RECEIPT_REVERSAL',
                    CURRENT_DATE,
                    v_le.account_id,
                    v_le.party_id,
                    COALESCE(v_le.credit_paise, 0),
                    COALESCE(v_le.debit_paise, 0),
                    'PIN DELETE RECEIPT REVERSAL: #' || COALESCE(v_rv.receipt_number, '') || ' (Memo #' || COALESCE(v_inv.invoice_number, '') || ')',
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
                    'PIN DELETE PARTIAL RECEIPT REVERSAL: #' || COALESCE(v_rv.receipt_number, '') || ' (Memo #' || COALESCE(v_inv.invoice_number, '') || ')',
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
                    'PIN DELETE RECEIPT DISCOUNT REVERSAL: #' || COALESCE(v_rv.receipt_number, '') || ' (Memo #' || COALESCE(v_inv.invoice_number, '') || ')',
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
                    'PIN DELETE RECEIPT REVERSAL: #' || COALESCE(v_rv.receipt_number, '') || ' (Memo #' || COALESCE(v_inv.invoice_number, '') || ')',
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

    -- 2. Reverse & delete standalone bill_payments
    v_del_vno := 'PINVOID-' || TO_CHAR(clock_timestamp(), 'YYYYMMDDHH24MISSMS') || '-' || COALESCE(v_inv.invoice_number, v_inv.id::TEXT);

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
                'PIN DELETE PAYMENT REVERSAL: #' || COALESCE(v_inv.invoice_number, ''),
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
                'PIN DELETE PAYMENT DISCOUNT REVERSAL: #' || COALESCE(v_inv.invoice_number, ''),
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
                'PIN DELETE PAYMENT REVERSAL: #' || COALESCE(v_inv.invoice_number, ''),
                TRUE, v_actor, NOW()
            );
        END IF;

        DELETE FROM public.bill_payments
        WHERE id = v_bp.id AND store_id = p_store_id;

        v_deleted_payment_paise := v_deleted_payment_paise + COALESCE(v_bp.amount_paise, 0);
        v_reversed_discount_paise := v_reversed_discount_paise + COALESCE(v_bp.discount_paise, 0);
    END LOOP;

    -- 3. Restore signed item stock deltas (skip stock_movements insert when product_id IS NULL)
    IF v_track_stock THEN
        FOR v_item IN
            SELECT * FROM public.invoice_items
            WHERE invoice_id = p_invoice_id
            ORDER BY product_id ASC NULLS LAST, variant_id ASC NULLS LAST, size_id ASC NULLS LAST
        LOOP
            IF v_item.product_id IS NOT NULL THEN
                UPDATE public.products
                SET current_stock_base_qty = current_stock_base_qty + COALESCE(v_item.base_quantity_deducted, 0),
                    updated_at = NOW()
                WHERE id = v_item.product_id AND store_id = p_store_id
                RETURNING current_stock_base_qty INTO v_curr_stock;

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
                    v_inv.id, COALESCE(v_inv.invoice_number, v_inv.id::TEXT),
                    COALESCE(v_item.base_quantity_deducted, 0), COALESCE(v_item.unit_rate_paise, 0), COALESCE(v_curr_stock, 0),
                    'Stock restored on PIN delete of #' || COALESCE(v_inv.invoice_number, ''), v_actor, NOW()
                );
            END IF;
        END LOOP;
    END IF;

    -- 4. Reverse sale ledger entries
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
        'PIN DELETE REVERSAL: #' || COALESCE(v_inv.invoice_number, ''), TRUE, v_actor, NOW()
    ), (
        p_store_id, v_book, v_inv.id, v_del_vno, 'SALE_REVERSAL',
        CURRENT_DATE, v_debtors_acc, v_inv.party_id,
        GREATEST(0, -COALESCE(v_inv.total_paise, 0)),
        GREATEST(0, COALESCE(v_inv.total_paise, 0)),
        'PIN DELETE REVERSAL: #' || COALESCE(v_inv.invoice_number, ''), TRUE, v_actor, NOW()
    );

    IF COALESCE(v_inv.cgst_paise, 0) > 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            p_store_id, v_book, v_inv.id, v_del_vno, 'SALE_REVERSAL',
            CURRENT_DATE, v_cgst_acc, NULL, v_inv.cgst_paise, 0,
            'PIN DELETE REVERSAL CGST #' || COALESCE(v_inv.invoice_number, ''), TRUE, v_actor, NOW()
        );
    END IF;
    IF COALESCE(v_inv.sgst_paise, 0) > 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            p_store_id, v_book, v_inv.id, v_del_vno, 'SALE_REVERSAL',
            CURRENT_DATE, v_sgst_acc, NULL, v_inv.sgst_paise, 0,
            'PIN DELETE REVERSAL SGST #' || COALESCE(v_inv.invoice_number, ''), TRUE, v_actor, NOW()
        );
    END IF;
    IF COALESCE(v_inv.igst_paise, 0) > 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            p_store_id, v_book, v_inv.id, v_del_vno, 'SALE_REVERSAL',
            CURRENT_DATE, v_igst_acc, NULL, v_inv.igst_paise, 0,
            'PIN DELETE REVERSAL IGST #' || COALESCE(v_inv.invoice_number, ''), TRUE, v_actor, NOW()
        );
    END IF;
    IF v_old_ro > 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            p_store_id, v_book, v_inv.id, v_del_vno, 'SALE_REVERSAL',
            CURRENT_DATE, v_round_off_acc, NULL, v_old_ro, 0,
            'PIN DELETE REVERSAL RO #' || COALESCE(v_inv.invoice_number, ''), TRUE, v_actor, NOW()
        );
    ELSIF v_old_ro < 0 THEN
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise, narration, is_reversal, created_by, created_at
        ) VALUES (
            p_store_id, v_book, v_inv.id, v_del_vno, 'SALE_REVERSAL',
            CURRENT_DATE, v_round_off_acc, NULL, 0, ABS(v_old_ro),
            'PIN DELETE REVERSAL RO #' || COALESCE(v_inv.invoice_number, ''), TRUE, v_actor, NOW()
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
            'restored_total_paise', COALESCE(v_inv.total_paise, 0)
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
        'message', 'Bill #' || COALESCE(v_inv.invoice_number, '') || ' deleted and linked receipts/stock/ledger reversed cleanly.'
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.delete_invoice_with_pin_atomic(uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_invoice_with_pin_atomic(uuid, uuid, text, text, text) TO authenticated;

-- 4. Atomic PIN-verified Cash Receipt Deletion
DROP FUNCTION IF EXISTS public.delete_receipt_voucher_with_pin_atomic(uuid, uuid, text, text, text);
CREATE OR REPLACE FUNCTION public.delete_receipt_voucher_with_pin_atomic(
    p_store_id UUID,
    p_receipt_id UUID,
    p_approval_pin TEXT DEFAULT NULL::TEXT,
    p_reason TEXT DEFAULT ''::TEXT,
    p_delete_pin_hash TEXT DEFAULT NULL::TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'extensions', 'pg_temp'
AS $function$
DECLARE
    v_actor UUID := auth.uid();
    v_rv RECORD;
    v_alloc RECORD;
    v_inv RECORD;
    v_le RECORD;
    v_del_vno TEXT;
    v_reason_text TEXT;
    v_new_paid BIGINT;
    v_inv_grand BIGINT;
    v_new_bal BIGINT;
    v_rv_ledger_diff BIGINT := 0;
    v_affected_invoices_count INT := 0;
BEGIN
    PERFORM public.assert_store_access(p_store_id, 'vouchers.delete', NULL, TRUE);

    PERFORM public.verify_memo_pin_internal(
        p_store_id,
        'delete',
        NULLIF(BTRIM(COALESCE(p_approval_pin, '')), ''),
        NULLIF(BTRIM(COALESCE(p_delete_pin_hash, '')), '')
    );

    SELECT * INTO v_rv
    FROM public.receipt_vouchers
    WHERE id = p_receipt_id AND store_id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Cash receipt not found or access denied.';
    END IF;

    IF UPPER(COALESCE(v_rv.status, 'ACTIVE')) IN ('CANCELLED', 'VOIDED', 'DELETED') THEN
        RETURN jsonb_build_object(
            'success', TRUE,
            'deleted', TRUE,
            'already_deleted', TRUE,
            'receipt_id', v_rv.id,
            'receipt_number', v_rv.receipt_number,
            'affected_invoices_count', 0,
            'status', 'CANCELLED'
        );
    END IF;

    v_reason_text := COALESCE(NULLIF(BTRIM(COALESCE(p_reason, '')), ''), 'Deleted with Delete PIN');
    v_del_vno := 'RCPVOID-' || TO_CHAR(clock_timestamp(), 'YYYYMMDDHH24MISSMS') || '-' || COALESCE(v_rv.receipt_number, v_rv.id::TEXT);

    PERFORM set_config('mas.trusted_invoice_rpc', 'on', TRUE);

    -- Lock and reduce affected invoices in deterministic order
    FOR v_alloc IN
        SELECT
            ra.invoice_id,
            COALESCE(SUM(ra.adjust_paise), 0) AS adj_paise,
            COALESCE(SUM(ra.discount_paise), 0) AS disc_paise
        FROM public.receipt_allocations ra
        WHERE ra.receipt_id = p_receipt_id
          AND ra.store_id = p_store_id
        GROUP BY ra.invoice_id
        ORDER BY ra.invoice_id ASC
    LOOP
        SELECT * INTO v_inv
        FROM public.invoices
        WHERE id = v_alloc.invoice_id AND store_id = p_store_id
        FOR UPDATE;

        IF FOUND AND UPPER(COALESCE(v_inv.status, 'ACTIVE')) NOT IN ('CANCELLED', 'VOIDED', 'DELETED') THEN
            v_inv_grand := GREATEST(0, COALESCE(v_inv.grand_total_paise, v_inv.total_paise, 0));
            v_new_paid := GREATEST(0, COALESCE(v_inv.paid_amount_paise, 0) - (v_alloc.adj_paise + v_alloc.disc_paise));
            v_new_bal := GREATEST(0, v_inv_grand - v_new_paid);

            UPDATE public.invoices
            SET paid_amount_paise = v_new_paid,
                balance_amount_paise = v_new_bal,
                payment_status = CASE
                    WHEN v_new_bal <= 0 THEN 'PAID'
                    WHEN v_new_paid > 0 THEN 'PARTIAL'
                    ELSE 'UNPAID'
                END,
                updated_at = NOW()
            WHERE id = v_inv.id AND store_id = p_store_id;

            v_affected_invoices_count := v_affected_invoices_count + 1;
        END IF;
    END LOOP;

    DELETE FROM public.receipt_allocations
    WHERE receipt_id = p_receipt_id AND store_id = p_store_id;

    DELETE FROM public.bill_payments
    WHERE receipt_id = p_receipt_id AND store_id = p_store_id;

    FOR v_le IN
        SELECT *
        FROM public.ledger_entries
        WHERE store_id = p_store_id
          AND voucher_id = p_receipt_id
    LOOP
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise,
            narration, is_reversal, created_by, created_at
        ) VALUES (
            p_store_id,
            COALESCE(v_le.ledger_book, 'TAX'),
            v_rv.id,
            v_del_vno,
            'RECEIPT_REVERSAL',
            CURRENT_DATE,
            v_le.account_id,
            v_le.party_id,
            COALESCE(v_le.credit_paise, 0),
            COALESCE(v_le.debit_paise, 0),
            'PIN DELETE RECEIPT #' || COALESCE(v_rv.receipt_number, ''),
            TRUE,
            v_actor,
            NOW()
        );
    END LOOP;

    SELECT COALESCE(SUM(debit_paise - credit_paise), 0)
    INTO v_rv_ledger_diff
    FROM public.ledger_entries
    WHERE store_id = p_store_id AND voucher_id = v_rv.id;

    IF v_rv_ledger_diff <> 0 THEN
        RAISE EXCEPTION 'DOUBLE_ENTRY_IMBALANCE: Receipt reversal diff = % paise on #%.', v_rv_ledger_diff, v_rv.receipt_number;
    END IF;

    IF v_rv.party_id IS NOT NULL THEN
        UPDATE public.parties
        SET current_balance_paise = COALESCE(current_balance_paise, 0) + COALESCE(v_rv.net_total_paise, 0) + COALESCE(v_rv.total_discount_paise, 0),
            updated_at = NOW()
        WHERE id = v_rv.party_id AND store_id = p_store_id;
    END IF;

    UPDATE public.receipt_vouchers
    SET status = 'CANCELLED',
        net_total_paise = 0,
        total_adjusted_paise = 0,
        total_discount_paise = 0,
        excess_on_account_paise = 0,
        updated_at = NOW()
    WHERE id = p_receipt_id AND store_id = p_store_id;

    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, table_name, record_id,
        action, new_state, created_at, timestamp
    ) VALUES (
        p_store_id, v_actor, 'receipt_vouchers', v_rv.id::TEXT, 'receipt_vouchers', v_rv.id::TEXT,
        'RECEIPT_DELETED_WITH_PIN',
        jsonb_build_object(
            'receipt_id', v_rv.id,
            'receipt_number', v_rv.receipt_number,
            'party_id', v_rv.party_id,
            'restored_net_total_paise', COALESCE(v_rv.net_total_paise, 0),
            'restored_discount_paise', COALESCE(v_rv.total_discount_paise, 0),
            'affected_invoices_count', v_affected_invoices_count,
            'reason', v_reason_text
        ),
        NOW(), NOW()
    );

    RETURN jsonb_build_object(
        'success', TRUE,
        'deleted', TRUE,
        'receipt_id', v_rv.id,
        'receipt_number', v_rv.receipt_number,
        'affected_invoices_count', v_affected_invoices_count,
        'status', 'CANCELLED',
        'message', 'Receipt #' || COALESCE(v_rv.receipt_number, '') || ' deleted cleanly.'
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.delete_receipt_voucher_with_pin_atomic(uuid, uuid, text, text, text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.delete_receipt_voucher_with_pin_atomic(uuid, uuid, text, text, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
