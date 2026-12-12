-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Migration 1012
-- 1012_unify_canonical_variants.sql
--
-- Canonical Variant Table Unification: `public.product_variants`
--   Why: `product_variants` holds live Type + Size (`variant_type`, `size`)
--        matrix rows and active `invoice_items.variant_id` references, whereas
--        `product_sizes` lacks `variant_type` and created a dual-table split.
--
-- Changes:
--   1. Idempotently backfills any missing rows from `public.product_sizes` into
--      `public.product_variants` (preserving exact UUIDs & historical FKs).
--   2. Syncs `invoice_items.variant_id` / `stock_movements.variant_id` if any
--      legacy rows only recorded `size_id`.
--   3. Updates `public.bulk_import_products_atomic(UUID, JSONB)` to persist
--      all imported child variants exclusively in `public.product_variants`.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. BACKFILL ANY MISSING product_sizes ROWS INTO CANONICAL product_variants
-- ------------------------------------------------------------------------------
DO $$
BEGIN
    IF to_regclass('public.product_sizes') IS NOT NULL
       AND to_regclass('public.product_variants') IS NOT NULL THEN

        INSERT INTO public.product_variants (
            id,
            store_id,
            product_id,
            variant_code,
            variant_type,
            size,
            uom,
            sku,
            barcode,
            hsn_code,
            gst_rate,
            taxable_rate_paise,
            memo_rate_paise,
            purchase_rate_paise,
            current_stock_base_qty,
            is_hidden,
            is_active,
            deleted_at,
            created_at,
            updated_at
        )
        SELECT
            ps.id,
            ps.store_id,
            ps.product_id,
            ps.variant_code,
            CASE
                WHEN POSITION(' — ' IN COALESCE(ps.size, '')) > 0
                    THEN COALESCE(NULLIF(TRIM(split_part(ps.size, ' — ', 1)), ''), 'Standard')
                ELSE 'Standard'
            END AS variant_type,
            CASE
                WHEN POSITION(' — ' IN COALESCE(ps.size, '')) > 0
                    THEN COALESCE(NULLIF(TRIM(substr(ps.size, POSITION(' — ' IN ps.size) + 3)), ''), 'Standard')
                ELSE COALESCE(NULLIF(TRIM(ps.size), ''), 'Standard')
            END AS size,
            COALESCE(NULLIF(TRIM(ps.uom), ''), 'PCS'),
            ps.sku,
            ps.barcode,
            COALESCE(NULLIF(TRIM(ps.hsn_code), ''), NULLIF(TRIM(p.hsn_code), ''), ''),
            COALESCE(ps.gst_rate, p.gst_rate, 0),
            COALESCE(ps.taxable_rate_paise, 0),
            COALESCE(ps.memo_rate_paise, 0),
            COALESCE(ps.purchase_rate_paise, 0),
            COALESCE(ps.current_stock_base_qty, 0),
            COALESCE(ps.is_hidden, FALSE),
            COALESCE(ps.is_active, TRUE),
            ps.deleted_at,
            COALESCE(ps.created_at, NOW()),
            COALESCE(ps.updated_at, NOW())
        FROM public.product_sizes ps
        LEFT JOIN public.products p ON p.id = ps.product_id
        ON CONFLICT (id) DO NOTHING;

        -- Link historical invoice_items & stock_movements that only recorded size_id
        UPDATE public.invoice_items ii
        SET variant_id = ii.size_id
        WHERE ii.variant_id IS NULL
          AND ii.size_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM public.product_variants pv WHERE pv.id = ii.size_id);

        UPDATE public.stock_movements sm
        SET variant_id = sm.size_id
        WHERE sm.variant_id IS NULL
          AND sm.size_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM public.product_variants pv WHERE pv.id = sm.size_id);
    END IF;
END $$;

-- ------------------------------------------------------------------------------
-- 2. UPDATE bulk_import_products_atomic TO WRITE TO public.product_variants ONLY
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

        -- Insert linked child rows exclusively into canonical public.product_variants
        IF v_item ? 'variants' AND jsonb_typeof(v_item->'variants') = 'array' AND jsonb_array_length(v_item->'variants') > 0 THEN
            IF v_existing_id IS NOT NULL THEN
                UPDATE public.product_variants
                SET is_active = FALSE, deleted_at = v_now, updated_at = v_now
                WHERE product_id = v_product_id AND store_id = p_store_id AND deleted_at IS NULL;
            END IF;

            v_var_idx := 0;
            FOR v_variant IN SELECT value FROM jsonb_array_elements(v_item->'variants')
            LOOP
                v_var_idx := v_var_idx + 1;
                v_var_code := v_item_code || '-' || LPAD(v_var_idx::TEXT, 2, '0');
                v_type_label := COALESCE(NULLIF(TRIM(COALESCE(v_variant->>'type', v_variant->>'variant_type', '')), ''), 'Standard');
                v_size_label := COALESCE(NULLIF(TRIM(COALESCE(v_variant->>'size', '')), ''), 'Standard');

                v_var_uom := UPPER(COALESCE(NULLIF(TRIM(COALESCE(v_variant->>'uom', '')), ''), v_uom_code));
                v_var_hsn := COALESCE(NULLIF(TRIM(COALESCE(v_variant->>'hsn_code', '')), ''), v_hsn, '');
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

                INSERT INTO public.product_variants (
                    store_id, product_id, variant_code, sku, variant_type, size, uom,
                    hsn_code, gst_rate, taxable_rate_paise, memo_rate_paise,
                    purchase_rate_paise, current_stock_base_qty,
                    is_active, is_hidden, deleted_at, created_at, updated_at
                ) VALUES (
                    p_store_id, v_product_id, v_var_code, v_var_code, v_type_label, v_size_label, v_var_uom,
                    v_var_hsn, v_var_gst, v_var_tax_paise, v_var_memo_paise,
                    v_var_cost_paise, v_var_stock,
                    TRUE, FALSE, NULL, v_now, v_now
                );
                v_var_count := v_var_count + 1;
            END LOOP;
        ELSE
            -- Always persist at least one linked child row in product_variants when item has 0 explicit variants
            IF v_existing_id IS NULL THEN
                v_var_code := v_item_code || '-01';
                v_type_label := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'variant_type', v_item->>'type', '')), ''), 'Standard');
                v_size_label := COALESCE(NULLIF(TRIM(COALESCE(v_item->>'size', '')), ''), 'Standard');
                INSERT INTO public.product_variants (
                    store_id, product_id, variant_code, sku, variant_type, size, uom,
                    hsn_code, gst_rate, taxable_rate_paise, memo_rate_paise,
                    purchase_rate_paise, current_stock_base_qty,
                    is_active, is_hidden, deleted_at, created_at, updated_at
                ) VALUES (
                    p_store_id, v_product_id, v_var_code, v_var_code, v_type_label, v_size_label, v_uom_code,
                    COALESCE(v_hsn, ''), v_gst, v_tax_paise, v_memo_paise,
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
