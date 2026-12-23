-- Migration 1042: Bulletproof return-bill deletion (signed stock reversal + swap-based ledger reversal)
-- Safe for positive sales, negative-qty returns, legacy negative-rate returns, zero-total bills, and CASH bills.

CREATE OR REPLACE FUNCTION public.delete_invoice_with_pin_atomic(
    p_store_id UUID,
    p_invoice_id UUID,
    p_approval_pin TEXT DEFAULT NULL,
    p_reason TEXT DEFAULT '',
    p_delete_pin_hash TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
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
    v_reverse_delta NUMERIC := 0;
    v_debtors_acc UUID;
    v_cash_acc UUID;
    v_bank_acc UUID;
    v_disc_acc UUID;
    v_book VARCHAR(20);
    v_del_vno TEXT;
    v_rv_del_vno TEXT;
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
            'message', 'Bill #' || COALESCE(v_inv.invoice_number, '') || ' was already deleted.'
        );
    END IF;

    IF COALESCE(v_inv.is_converted, FALSE) = TRUE THEN
        RAISE EXCEPTION 'Cannot delete an Estimate Memo already converted to a Tax Invoice.';
    END IF;

    v_reason_text := COALESCE(NULLIF(BTRIM(COALESCE(p_reason, '')), ''), 'Deleted with Delete Memo PIN');

    SELECT name INTO v_party_name FROM public.parties WHERE id = v_inv.party_id AND store_id = p_store_id;
    v_party_name := COALESCE(NULLIF(BTRIM(v_party_name), ''), 'Customer');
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
                  AND COALESCE(is_reversal, FALSE) = FALSE
                  AND (COALESCE(debit_paise, 0) > 0 OR COALESCE(credit_paise, 0) > 0)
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

    -- 3. Exact signed item stock reversal (handles positive sales, negative-qty returns, and legacy negative-rate returns)
    IF v_track_stock THEN
        FOR v_item IN
            SELECT * FROM public.invoice_items
            WHERE invoice_id = p_invoice_id
            ORDER BY product_id ASC NULLS LAST, variant_id ASC NULLS LAST, size_id ASC NULLS LAST
        LOOP
            IF v_item.product_id IS NOT NULL THEN
                v_reverse_delta := CASE
                    WHEN COALESCE(v_item.base_quantity_deducted, 0) <> 0 THEN v_item.base_quantity_deducted
                    WHEN COALESCE(v_item.quantity_billed, 0) < 0 THEN v_item.quantity_billed
                    WHEN COALESCE(v_item.unit_rate_paise, 0) < 0 THEN -ABS(COALESCE(v_item.quantity_billed, 0))
                    ELSE ABS(COALESCE(v_item.quantity_billed, 0))
                END;

                IF v_reverse_delta <> 0 THEN
                    UPDATE public.products
                    SET current_stock_base_qty = current_stock_base_qty + v_reverse_delta,
                        updated_at = NOW()
                    WHERE id = v_item.product_id AND store_id = p_store_id
                    RETURNING current_stock_base_qty INTO v_curr_stock;

                    IF v_item.variant_id IS NOT NULL THEN
                        UPDATE public.product_variants
                        SET current_stock_base_qty = current_stock_base_qty + v_reverse_delta,
                            updated_at = NOW()
                        WHERE id = v_item.variant_id AND store_id = p_store_id;
                    END IF;

                    IF v_item.size_id IS NOT NULL THEN
                        UPDATE public.product_sizes
                        SET current_stock_base_qty = current_stock_base_qty + v_reverse_delta,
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
                        CASE WHEN v_reverse_delta >= 0 THEN 'VOID_RETURN' ELSE 'ADJUSTMENT_SUB' END,
                        CASE WHEN v_inv.invoice_type = 'PAKKA_GST' THEN 'TAX_INVOICE' ELSE 'ESTIMATE_MEMO' END,
                        v_inv.id, COALESCE(v_inv.invoice_number, v_inv.id::TEXT),
                        ABS(v_reverse_delta), ABS(COALESCE(v_item.unit_rate_paise, 0)), COALESCE(v_curr_stock, 0),
                        CASE WHEN v_reverse_delta >= 0
                             THEN 'Stock restored on PIN delete of #' || COALESCE(v_inv.invoice_number, '')
                             ELSE 'Return stock reversed on PIN delete of #' || COALESCE(v_inv.invoice_number, '')
                        END,
                        v_actor, NOW()
                    );
                END IF;
            END IF;
        END LOOP;
    END IF;

    -- 4. Guaranteed non-negative invoice ledger reversal: swap debit_paise and credit_paise from original entries
    FOR v_le IN
        SELECT *
        FROM public.ledger_entries
        WHERE store_id = p_store_id
          AND voucher_id = v_inv.id
          AND COALESCE(is_reversal, FALSE) = FALSE
          AND (COALESCE(debit_paise, 0) > 0 OR COALESCE(credit_paise, 0) > 0)
        ORDER BY created_at ASC, id ASC
    LOOP
        INSERT INTO public.ledger_entries (
            store_id, ledger_book, voucher_id, voucher_no, voucher_type,
            entry_date, account_id, party_id, debit_paise, credit_paise,
            narration, is_reversal, created_by, created_at
        ) VALUES (
            p_store_id,
            COALESCE(v_le.ledger_book, v_book),
            v_inv.id,
            v_del_vno,
            'SALE_REVERSAL',
            CURRENT_DATE,
            v_le.account_id,
            v_le.party_id,
            COALESCE(v_le.credit_paise, 0),
            COALESCE(v_le.debit_paise, 0),
            'PIN DELETE REVERSAL: #' || COALESCE(v_inv.invoice_number, ''),
            TRUE,
            v_actor,
            NOW()
        );
    END LOOP;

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
$$;

NOTIFY pgrst, 'reload schema';
