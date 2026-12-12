-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Migration 1011
-- 1011_atomic_bulk_product_import.sql
--
-- Fixes bulk-uploaded items vanishing after ~30 seconds by providing an atomic,
-- RLS & license-gated, collision-free batched bulk product importer RPC:
--   1. fn_mca_audit_trigger: supports transaction-local suppression so batched
--      bulk imports emit ONE summary BULK_IMPORT_PRODUCTS audit log instead of
--      1,500 individual row logs.
--   2. bulk_import_products_atomic(p_store_id UUID, p_items JSONB): locks the
--      store row, assigns sequential ITM-XXXX + ITM-XXXX-01 codes, converts
--      rupees -> BIGINT paise via NUMERIC math, resolves/seeds store UOMs,
--      persists parents in public.products + linked rows in public.product_sizes
--      with is_active=TRUE, is_hidden=FALSE, deleted_at=NULL.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. TRANSACTION-LOCAL ROW AUDIT SUPPRESSION FOR BULK IMPORTS
-- ------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.fn_mca_audit_trigger()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_store_id UUID;
    v_record_id TEXT;
    v_before JSONB := NULL;
    v_after JSONB := NULL;
    v_user_id UUID := auth.uid();
BEGIN
    IF COALESCE(current_setting('mas.suppress_row_audit', true), '') = 'true' THEN
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        ELSE
            RETURN NEW;
        END IF;
    END IF;

    -- Extract store_id and record_id
    IF TG_TABLE_NAME = 'stores' THEN
        v_store_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.id ELSE NEW.id END;
        v_record_id := v_store_id::TEXT;
    ELSE
        v_store_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.store_id ELSE NEW.store_id END;
        v_record_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.id::TEXT ELSE NEW.id::TEXT END;
    END IF;

    -- Prepare before/after payloads
    IF TG_OP IN ('UPDATE', 'DELETE') THEN
        v_before := to_jsonb(OLD);
        IF TG_TABLE_NAME = 'stores' AND v_before ? 'approval_pin_hash' THEN
            v_before := jsonb_set(v_before, '{approval_pin_hash}', '"[REDACTED_HASH]"');
        END IF;
    END IF;

    IF TG_OP IN ('INSERT', 'UPDATE') THEN
        v_after := to_jsonb(NEW);
        IF TG_TABLE_NAME = 'stores' AND v_after ? 'approval_pin_hash' THEN
            v_after := jsonb_set(v_after, '{approval_pin_hash}', '"[REDACTED_HASH]"');
        END IF;
    END IF;

    -- Insert into immutable audit_logs
    INSERT INTO audit_logs (
        store_id, user_id, table_name, record_id, action, before_data, after_data, created_at
    ) VALUES (
        v_store_id, v_user_id, TG_TABLE_NAME, v_record_id, TG_OP, v_before, v_after, NOW()
    );

    IF TG_OP = 'DELETE' THEN
        RETURN OLD;
    ELSE
        RETURN NEW;
    END IF;
EXCEPTION
    WHEN OTHERS THEN
        RAISE WARNING 'Audit trigger error on table %: %', TG_TABLE_NAME, SQLERRM;
        IF TG_OP = 'DELETE' THEN
            RETURN OLD;
        ELSE
            RETURN NEW;
        END IF;
END;
$function$;

-- ------------------------------------------------------------------------------
-- 2. ATOMIC BATCHED BULK PRODUCT IMPORTER RPC
-- ------------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.bulk_import_products_atomic(UUID, JSONB);

CREATE OR REPLACE FUNCTION public.bulk_import_products_atomic(
    p_store_id UUID,
    p_items JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_track_stock BOOLEAN := TRUE;
    v_seq BIGINT := 0;
    v_item JSONB;
    v_variant JSONB;
    v_product_id UUID;
    v_existing_id UUID;
    v_item_code TEXT;
    v_var_code TEXT;
    v_name TEXT;
    v_category TEXT;
    v_uom_code TEXT;
    v_uom_id UUID;
    v_hsn TEXT;
    v_raw_gst NUMERIC;
    v_gst NUMERIC;
    v_tax_paise BIGINT;
    v_memo_paise BIGINT;
    v_cost_paise BIGINT;
    v_stock NUMERIC;
    v_type_label TEXT;
    v_size_label TEXT;
    v_combined_size TEXT;
    v_var_uom TEXT;
    v_var_hsn TEXT;
    v_var_gst NUMERIC;
    v_var_tax_paise BIGINT;
    v_var_memo_paise BIGINT;
    v_var_cost_paise BIGINT;
    v_var_stock NUMERIC;
    v_var_idx INT;
    v_prod_count INT := 0;
    v_upd_count INT := 0;
    v_var_count INT := 0;
    v_first_code TEXT := NULL;
    v_last_code TEXT := NULL;
    v_now TIMESTAMPTZ := NOW();
BEGIN
    PERFORM public.assert_store_access(p_store_id, 'masters.manage', NULL, TRUE);

    IF p_items IS NULL OR jsonb_typeof(p_items) <> 'array' THEN
        RAISE EXCEPTION 'BULK_IMPORT_INVALID_PAYLOAD: p_items must be a JSON array.';
    END IF;

    IF jsonb_array_length(p_items) = 0 THEN
        RETURN jsonb_build_object(
            'inserted_products', 0,
            'updated_products', 0,
            'inserted_variants', 0,
            'first_code', NULL,
            'last_code', NULL
        );
    END IF;

    -- Serialize concurrent sequence allocation per store
    SELECT COALESCE(track_stock, TRUE)
    INTO v_track_stock
    FROM public.stores
    WHERE id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'STORE_NOT_FOUND: Store % does not exist.', p_store_id;
    END IF;

    -- Suppress per-row MCA audit trigger bloat; log ONE summary record below
    PERFORM set_config('mas.suppress_row_audit', 'true', true);

    SELECT COALESCE(MAX(
        CASE
            WHEN item_code ~ '^ITM-[0-9]+$' THEN substring(item_code FROM '^ITM-([0-9]+)$')::BIGINT
            WHEN sku ~ '^ITM-[0-9]+$' THEN substring(sku FROM '^ITM-([0-9]+)$')::BIGINT
            ELSE 0
        END
    ), 0)
    INTO v_seq
    FROM public.products
    WHERE store_id = p_store_id;

    FOR v_item IN SELECT value FROM jsonb_array_elements(p_items)
    LOOP
        v_name := NULLIF(TRIM(COALESCE(v_item->>'name', '')), '');
        IF v_name IS NULL THEN
            RAISE EXCEPTION 'BULK_IMPORT_INVALID_ROW: Product name cannot be empty.';
        END IF;

        v_category := NULLIF(TRIM(COALESCE(v_item->>'category', v_item->>'category_name', '')), '');
        v_uom_code := UPPER(COALESCE(NULLIF(TRIM(COALESCE(v_item->>'uom', '')), ''), 'PCS'));
        v_hsn := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'hsn_code', '')), ''), '8536');

        v_raw_gst := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'gst_rate', '')), '')::NUMERIC, 18);
        v_gst := CASE
            WHEN v_raw_gst IN (0, 5, 12, 18, 28) THEN v_raw_gst
            WHEN v_raw_gst <= 2.5 THEN 0
            WHEN v_raw_gst <= 8.5 THEN 5
            WHEN v_raw_gst <= 15 THEN 12
            WHEN v_raw_gst <= 23 THEN 18
            ELSE 28
        END;

        v_tax_paise := ROUND(COALESCE(NULLIF(TRIM(COALESCE(v_item->>'tax_rate_rupees', '')), '')::NUMERIC, 0) * 100)::BIGINT;
        v_memo_paise := ROUND(COALESCE(
            NULLIF(TRIM(COALESCE(v_item->>'memo_rate_rupees', '')), '')::NUMERIC,
            NULLIF(TRIM(COALESCE(v_item->>'tax_rate_rupees', '')), '')::NUMERIC,
            0
        ) * 100)::BIGINT;
        v_cost_paise := ROUND(COALESCE(NULLIF(TRIM(COALESCE(v_item->>'cost_rate_rupees', '')), '')::NUMERIC, 0) * 100)::BIGINT;

        IF v_tax_paise < 0 OR v_memo_paise < 0 OR v_cost_paise < 0 THEN
            RAISE EXCEPTION 'BULK_IMPORT_INVALID_ROW: Negative rate is not permitted for "%".', v_name;
        END IF;

        IF v_track_stock THEN
            v_stock := GREATEST(0, COALESCE(NULLIF(TRIM(COALESCE(v_item->>'current_stock', '')), '')::NUMERIC, 0));
        ELSE
            v_stock := 0;
        END IF;

        -- Resolve or create UOM row scoped to p_store_id so base_uom_id FK is always valid
        SELECT id INTO v_uom_id
        FROM public.units_of_measure
        WHERE store_id = p_store_id AND UPPER(code) = v_uom_code
        LIMIT 1;

        IF v_uom_id IS NULL THEN
            INSERT INTO public.units_of_measure (store_id, code, name, is_fractional)
            VALUES (p_store_id, v_uom_code, v_uom_code, v_uom_code IN ('KG', 'LTR', 'MTR'))
            RETURNING id INTO v_uom_id;
        END IF;

        -- Optional update path for matched existing product UUID
        v_existing_id := NULL;
        IF COALESCE(TRIM(v_item->>'existing_id'), '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
            v_existing_id := (TRIM(v_item->>'existing_id'))::UUID;
        END IF;

        v_product_id := NULL;
        IF v_existing_id IS NOT NULL THEN
            UPDATE public.products
            SET name = v_name,
                category_name = COALESCE(v_category, category_name),
                hsn_code = v_hsn,
                gst_rate = v_gst,
                base_uom_id = v_uom_id,
                taxable_rate_paise = v_tax_paise,
                memo_rate_paise = v_memo_paise,
                last_purchase_cost_paise = v_cost_paise,
                current_stock_base_qty = CASE WHEN v_track_stock THEN v_stock ELSE current_stock_base_qty END,
                is_active = TRUE,
                deleted_at = NULL,
                updated_at = v_now
            WHERE id = v_existing_id
              AND store_id = p_store_id
            RETURNING id, COALESCE(item_code, sku) INTO v_product_id, v_item_code;
        END IF;

        IF v_product_id IS NULL THEN
            -- Allocate next collision-free sequential ITM-XXXX code for p_store_id
            LOOP
                v_seq := v_seq + 1;
                v_item_code := 'ITM-' || LPAD(v_seq::TEXT, 4, '0');
                EXIT WHEN NOT EXISTS (
                    SELECT 1 FROM public.products
                    WHERE store_id = p_store_id
                      AND (sku = v_item_code OR item_code = v_item_code)
                );
            END LOOP;

            INSERT INTO public.products (
                store_id,
                item_code,
                sku,
                name,
                category_name,
                hsn_code,
                gst_rate,
                base_uom_id,
                current_stock_base_qty,
                taxable_rate_paise,
                memo_rate_paise,
                last_purchase_cost_paise,
                is_active,
                deleted_at,
                created_at,
                updated_at
            ) VALUES (
                p_store_id,
                v_item_code,
                v_item_code,
                v_name,
                v_category,
                v_hsn,
                v_gst,
                v_uom_id,
                v_stock,
                v_tax_paise,
                v_memo_paise,
                v_cost_paise,
                TRUE,
                NULL,
                v_now,
                v_now
            )
            RETURNING id INTO v_product_id;

            v_prod_count := v_prod_count + 1;
        ELSE
            v_upd_count := v_upd_count + 1;
        END IF;

        IF v_first_code IS NULL THEN
            v_first_code := v_item_code;
        END IF;
        v_last_code := v_item_code;

        -- Insert linked child rows into public.product_sizes (at least 1 per imported item)
        IF v_item ? 'variants' AND jsonb_typeof(v_item->'variants') = 'array' AND jsonb_array_length(v_item->'variants') > 0 THEN
            -- If updating an existing item with replacement variants, soft-deactivate stale ones first cleanly or replace
            IF v_existing_id IS NOT NULL THEN
                UPDATE public.product_sizes
                SET is_active = FALSE, deleted_at = v_now, updated_at = v_now
                WHERE product_id = v_product_id AND store_id = p_store_id AND deleted_at IS NULL;
            END IF;

            v_var_idx := 0;
            FOR v_variant IN SELECT value FROM jsonb_array_elements(v_item->'variants')
            LOOP
                v_var_idx := v_var_idx + 1;
                v_var_code := v_item_code || '-' || LPAD(v_var_idx::TEXT, 2, '0');
                v_type_label := TRIM(COALESCE(v_variant->>'type', v_variant->>'variant_type', ''));
                v_size_label := TRIM(COALESCE(v_variant->>'size', 'Standard'));
                IF v_size_label = '' THEN
                    v_size_label := 'Standard';
                END IF;
                IF v_type_label <> '' AND LOWER(v_type_label) <> 'standard' AND LOWER(v_size_label) <> LOWER(v_type_label) THEN
                    v_combined_size := CASE
                        WHEN LOWER(v_size_label) = 'standard' THEN v_type_label
                        ELSE v_type_label || ' — ' || v_size_label
                    END;
                ELSE
                    v_combined_size := v_size_label;
                END IF;

                v_var_uom := UPPER(COALESCE(NULLIF(TRIM(COALESCE(v_variant->>'uom', '')), ''), v_uom_code));
                v_var_hsn := COALESCE(NULLIF(TRIM(COALESCE(v_variant->>'hsn_code', '')), ''), v_hsn);
                v_raw_gst := COALESCE(NULLIF(TRIM(COALESCE(v_variant->>'gst_rate', '')), '')::NUMERIC, v_gst);
                v_var_gst := CASE
                    WHEN v_raw_gst IN (0, 5, 12, 18, 28) THEN v_raw_gst
                    WHEN v_raw_gst <= 2.5 THEN 0
                    WHEN v_raw_gst <= 8.5 THEN 5
                    WHEN v_raw_gst <= 15 THEN 12
                    WHEN v_raw_gst <= 23 THEN 18
                    ELSE 28
                END;

                v_var_tax_paise := ROUND(COALESCE(NULLIF(TRIM(COALESCE(v_variant->>'tax_rate_rupees', '')), '')::NUMERIC, (v_tax_paise::NUMERIC / 100.0)) * 100)::BIGINT;
                v_var_memo_paise := ROUND(COALESCE(NULLIF(TRIM(COALESCE(v_variant->>'memo_rate_rupees', '')), '')::NUMERIC, (v_memo_paise::NUMERIC / 100.0)) * 100)::BIGINT;
                v_var_cost_paise := ROUND(COALESCE(NULLIF(TRIM(COALESCE(v_variant->>'cost_rate_rupees', '')), '')::NUMERIC, (v_cost_paise::NUMERIC / 100.0)) * 100)::BIGINT;
                IF v_var_tax_paise < 0 OR v_var_memo_paise < 0 OR v_var_cost_paise < 0 THEN
                    RAISE EXCEPTION 'BULK_IMPORT_INVALID_ROW: Negative variant rate is not permitted for "%".', v_name;
                END IF;

                v_var_stock := CASE
                    WHEN v_track_stock THEN GREATEST(0, COALESCE(NULLIF(TRIM(COALESCE(v_variant->>'current_stock', '')), '')::NUMERIC, 0))
                    ELSE 0
                END;

                INSERT INTO public.product_sizes (
                    store_id, product_id, variant_code, sku, size, uom,
                    hsn_code, gst_rate, taxable_rate_paise, memo_rate_paise,
                    purchase_rate_paise, current_stock_base_qty,
                    is_active, is_hidden, deleted_at, created_at, updated_at
                ) VALUES (
                    p_store_id, v_product_id, v_var_code, v_var_code, v_combined_size, v_var_uom,
                    v_var_hsn, v_var_gst, v_var_tax_paise, v_var_memo_paise,
                    v_var_cost_paise, v_var_stock,
                    TRUE, FALSE, NULL, v_now, v_now
                );
                v_var_count := v_var_count + 1;
            END LOOP;
        ELSE
            -- Always persist at least one linked child row in product_sizes when item has 0 explicit variants
            IF v_existing_id IS NULL THEN
                v_var_code := v_item_code || '-01';
                v_size_label := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'size', '')), ''), 'Standard');
                INSERT INTO public.product_sizes (
                    store_id, product_id, variant_code, sku, size, uom,
                    hsn_code, gst_rate, taxable_rate_paise, memo_rate_paise,
                    purchase_rate_paise, current_stock_base_qty,
                    is_active, is_hidden, deleted_at, created_at, updated_at
                ) VALUES (
                    p_store_id, v_product_id, v_var_code, v_var_code, v_size_label, v_uom_code,
                    v_hsn, v_gst, v_tax_paise, v_memo_paise,
                    v_cost_paise, v_stock,
                    TRUE, FALSE, NULL, v_now, v_now
                );
                v_var_count := v_var_count + 1;
            END IF;
        END IF;
    END LOOP;

    -- Write ONE summary audit log per batch
    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, table_name, record_id,
        action, new_state, timestamp, created_at
    ) VALUES (
        p_store_id,
        v_uid,
        'products',
        COALESCE(v_first_code, 'BATCH') || '..' || COALESCE(v_last_code, 'BATCH'),
        'products',
        COALESCE(v_first_code, 'BATCH') || '..' || COALESCE(v_last_code, 'BATCH'),
        'BULK_IMPORT_PRODUCTS',
        jsonb_build_object(
            'imported_count', v_prod_count + v_upd_count,
            'inserted_products', v_prod_count,
            'updated_products', v_upd_count,
            'inserted_variants', v_var_count,
            'first_code', v_first_code,
            'last_code', v_last_code
        ),
        v_now,
        v_now
    );

    RETURN jsonb_build_object(
        'inserted_products', v_prod_count,
        'updated_products', v_upd_count,
        'inserted_variants', v_var_count,
        'first_code', v_first_code,
        'last_code', v_last_code
    );
END;
$$;

REVOKE ALL ON FUNCTION public.bulk_import_products_atomic(UUID, JSONB) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.bulk_import_products_atomic(UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.bulk_import_products_atomic(UUID, JSONB) TO service_role;

NOTIFY pgrst, 'reload schema';
