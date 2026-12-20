-- Migration 1029: Separate Estimate Memo Modify PIN & Delete PIN (Online + Offline SHA-256)
CREATE EXTENSION IF NOT EXISTS pgcrypto;

ALTER TABLE public.store_settings
    ADD COLUMN IF NOT EXISTS memo_modify_pin_hash TEXT,
    ADD COLUMN IF NOT EXISTS memo_delete_pin_hash TEXT;

-- Backfill legacy Delete / Owner Approval PIN into memo_delete_pin_hash if unset
UPDATE public.store_settings ss
SET memo_delete_pin_hash = COALESCE(
        NULLIF(ss.memo_delete_pin_hash, ''),
        NULLIF(ss.owner_approval_pin_hash, ''),
        NULLIF(ss.approval_pin_hash, ''),
        NULLIF(s.approval_pin_hash, '')
    ),
    updated_at = NOW()
FROM public.stores s
WHERE s.id = ss.store_id
  AND NULLIF(ss.memo_delete_pin_hash, '') IS NULL
  AND COALESCE(
        NULLIF(ss.owner_approval_pin_hash, ''),
        NULLIF(ss.approval_pin_hash, ''),
        NULLIF(s.approval_pin_hash, '')
      ) IS NOT NULL;

CREATE OR REPLACE FUNCTION public.compute_memo_pin_sha256(
    p_store_id UUID,
    p_action TEXT,
    p_pin TEXT
)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = public, extensions, pg_temp
AS $$
    SELECT encode(
        extensions.digest(
            convert_to('mas-pin-v1:' || lower(p_store_id::text) || ':' || lower(p_action) || ':' || btrim(p_pin), 'UTF8'),
            'sha256'
        ),
        'hex'
    );
$$;

REVOKE ALL ON FUNCTION public.compute_memo_pin_sha256(UUID, TEXT, TEXT) FROM PUBLIC;

CREATE OR REPLACE FUNCTION public.verify_memo_pin_internal(
    p_store_id UUID,
    p_action TEXT,
    p_raw_pin TEXT DEFAULT NULL,
    p_pin_hash TEXT DEFAULT NULL
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_action TEXT := lower(btrim(COALESCE(p_action, '')));
    v_stored_hash TEXT;
    v_clean_raw TEXT := btrim(COALESCE(p_raw_pin, ''));
    v_clean_hash TEXT := lower(btrim(COALESCE(p_pin_hash, '')));
    v_computed TEXT;
BEGIN
    IF v_action NOT IN ('modify', 'delete') THEN
        RAISE EXCEPTION 'Invalid Memo PIN action.';
    END IF;

    IF v_action = 'modify' THEN
        SELECT NULLIF(btrim(ss.memo_modify_pin_hash), '')
        INTO v_stored_hash
        FROM public.store_settings ss
        WHERE ss.store_id = p_store_id;

        IF v_stored_hash IS NULL THEN
            RAISE EXCEPTION 'Modify Memo PIN is not configured yet. Ask the Store Owner to set it in Settings -> Security / PINs.';
        END IF;
    ELSE
        SELECT COALESCE(
            NULLIF(btrim(ss.memo_delete_pin_hash), ''),
            NULLIF(btrim(ss.owner_approval_pin_hash), ''),
            NULLIF(btrim(ss.approval_pin_hash), ''),
            NULLIF(btrim(s.approval_pin_hash), '')
        )
        INTO v_stored_hash
        FROM public.stores s
        LEFT JOIN public.store_settings ss ON ss.store_id = s.id
        WHERE s.id = p_store_id;

        IF v_stored_hash IS NULL THEN
            RAISE EXCEPTION 'Delete Memo PIN is not configured yet. Ask the Store Owner to set it in Settings -> Security / PINs.';
        END IF;
    END IF;

    -- Legacy bcrypt ($2a$/$2b$/$2y$) support
    IF v_stored_hash ~ '^\$2[aby]\$' THEN
        IF v_clean_raw = '' OR extensions.crypt(v_clean_raw, v_stored_hash) <> v_stored_hash THEN
            IF v_action = 'modify' THEN
                RAISE EXCEPTION 'Invalid Modify Memo PIN.';
            ELSE
                RAISE EXCEPTION 'Invalid Delete Memo PIN.';
            END IF;
        END IF;
        RETURN TRUE;
    END IF;

    -- Domain-salted SHA-256 verification (supports raw PIN online or precomputed SHA-256 hash from offline queue)
    IF v_clean_raw <> '' THEN
        v_computed := public.compute_memo_pin_sha256(p_store_id, v_action, v_clean_raw);
        IF v_computed = lower(v_stored_hash) THEN
            RETURN TRUE;
        END IF;
    ELSIF v_clean_hash <> '' THEN
        IF v_clean_hash = lower(v_stored_hash) THEN
            RETURN TRUE;
        END IF;
    END IF;

    IF v_action = 'modify' THEN
        RAISE EXCEPTION 'Invalid Modify Memo PIN.';
    ELSE
        RAISE EXCEPTION 'Invalid Delete Memo PIN.';
    END IF;
END;
$$;

REVOKE ALL ON FUNCTION public.verify_memo_pin_internal(UUID, TEXT, TEXT, TEXT) FROM PUBLIC, authenticated, anon;

CREATE OR REPLACE FUNCTION public.get_store_memo_pin_config(
    p_store_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, extensions, pg_temp
AS $$
DECLARE
    v_mod_hash TEXT;
    v_del_hash TEXT;
    v_is_legacy_bcrypt BOOLEAN := FALSE;
BEGIN
    PERFORM public.assert_store_access(p_store_id, NULL, NULL, FALSE);

    SELECT
        NULLIF(btrim(ss.memo_modify_pin_hash), ''),
        COALESCE(
            NULLIF(btrim(ss.memo_delete_pin_hash), ''),
            NULLIF(btrim(ss.owner_approval_pin_hash), ''),
            NULLIF(btrim(ss.approval_pin_hash), ''),
            NULLIF(btrim(s.approval_pin_hash), '')
        )
    INTO v_mod_hash, v_del_hash
    FROM public.stores s
    LEFT JOIN public.store_settings ss ON ss.store_id = s.id
    WHERE s.id = p_store_id;

    IF v_del_hash IS NOT NULL AND v_del_hash ~ '^\$2[aby]\$' THEN
        v_is_legacy_bcrypt := TRUE;
    END IF;

    RETURN jsonb_build_object(
        'has_modify_pin', v_mod_hash IS NOT NULL,
        'has_delete_pin', v_del_hash IS NOT NULL,
        'memo_modify_pin_hash', v_mod_hash,
        'memo_delete_pin_hash', CASE WHEN v_is_legacy_bcrypt THEN NULL ELSE v_del_hash END,
        'is_legacy_delete_bcrypt', v_is_legacy_bcrypt
    );
END;
$$;

REVOKE ALL ON FUNCTION public.get_store_memo_pin_config(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_store_memo_pin_config(UUID) TO authenticated;

CREATE OR REPLACE FUNCTION public.set_store_memo_pins(
    p_store_id UUID,
    p_modify_pin TEXT DEFAULT NULL,
    p_delete_pin TEXT DEFAULT NULL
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

    IF v_mod_pin IS NULL AND v_del_pin IS NULL THEN
        RAISE EXCEPTION 'Provide at least one PIN (Modify Memo PIN or Delete Memo PIN).';
    END IF;

    IF v_mod_pin IS NOT NULL AND v_mod_pin !~ '^[0-9]{4,6}$' THEN
        RAISE EXCEPTION 'Modify Memo PIN must be 4 to 6 numeric digits.';
    END IF;

    IF v_del_pin IS NOT NULL AND v_del_pin !~ '^[0-9]{4,6}$' THEN
        RAISE EXCEPTION 'Delete Memo PIN must be 4 to 6 numeric digits.';
    END IF;

    IF v_mod_pin IS NOT NULL AND v_del_pin IS NOT NULL AND v_mod_pin = v_del_pin THEN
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

    -- Sequential same-PIN check across domains
    IF v_mod_pin IS NOT NULL AND v_del_pin IS NULL AND v_existing_del IS NOT NULL THEN
        IF v_existing_del ~ '^\$2[aby]\$' THEN
            IF extensions.crypt(v_mod_pin, v_existing_del) = v_existing_del THEN
                RAISE EXCEPTION 'Modify Memo PIN and Delete Memo PIN must be different.';
            END IF;
        ELSIF lower(v_existing_del) = public.compute_memo_pin_sha256(p_store_id, 'delete', v_mod_pin) THEN
            RAISE EXCEPTION 'Modify Memo PIN and Delete Memo PIN must be different.';
        END IF;
    END IF;

    IF v_del_pin IS NOT NULL AND v_mod_pin IS NULL AND v_existing_mod IS NOT NULL THEN
        IF lower(v_existing_mod) = public.compute_memo_pin_sha256(p_store_id, 'modify', v_del_pin) THEN
            RAISE EXCEPTION 'Modify Memo PIN and Delete Memo PIN must be different.';
        END IF;
    END IF;

    v_new_mod_hash := CASE WHEN v_mod_pin IS NOT NULL THEN public.compute_memo_pin_sha256(p_store_id, 'modify', v_mod_pin) ELSE v_existing_mod END;
    v_new_del_hash := CASE WHEN v_del_pin IS NOT NULL THEN public.compute_memo_pin_sha256(p_store_id, 'delete', v_del_pin) ELSE v_existing_del END;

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
            'updated_modify_pin', v_mod_pin IS NOT NULL,
            'updated_delete_pin', v_del_pin IS NOT NULL,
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

REVOKE ALL ON FUNCTION public.set_store_memo_pins(UUID, TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.set_store_memo_pins(UUID, TEXT, TEXT) TO authenticated;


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
        v_freight_gst_rate := GREATEST(0, public.safe_json_numeric(p_payload->>'freight_gst_rate', 0));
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
