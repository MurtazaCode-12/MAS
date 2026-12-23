-- ============================================================================
-- MIGRATION 1040:
-- 1. Unify Type + Size into unified Item field (item_name + normalized size)
--    across product_sizes, invoice_items, and b2b_document_items
-- 2. Disambiguate any active duplicate unified Item labels safely (zero 23505)
-- 3. Add get_product_wise_ledger JSONB RPC (zero 1,000-row PostgREST cap,
--    LEFT JOIN + fallback matching, excludes cancelled & is_converted memos,
--    includes CASH counter sales & negative-qty returns)
-- ============================================================================

-- 1. Add backward-compatible unified item_name column (never drop legacy columns)
ALTER TABLE public.product_sizes
    ADD COLUMN IF NOT EXISTS item_name TEXT;

ALTER TABLE public.invoice_items
    ADD COLUMN IF NOT EXISTS item_name TEXT;

ALTER TABLE public.b2b_document_items
    ADD COLUMN IF NOT EXISTS item_name TEXT;

-- 2. Shared deterministic Type + Size -> unified Item label helper
CREATE OR REPLACE FUNCTION public.normalize_unified_item_label(
    p_type TEXT,
    p_size TEXT
)
RETURNS TEXT
LANGUAGE plpgsql
IMMUTABLE
AS $$
DECLARE
    v_type TEXT;
    v_size TEXT;
    v_type_lower TEXT;
    v_size_lower TEXT;
BEGIN
    v_type := BTRIM(COALESCE(p_type, ''));
    v_size := BTRIM(COALESCE(p_size, ''));

    -- Strip standalone or parenthesized/dashed "Standard"
    v_type := BTRIM(regexp_replace(v_type, '(?i)(^|[\s\-—–]+)\(?\s*standard\s*\)?([\s\-—–]+|$)', ' ', 'g'));
    v_size := BTRIM(regexp_replace(v_size, '(?i)(^|[\s\-—–]+)\(?\s*standard\s*\)?([\s\-—–]+|$)', ' ', 'g'));

    IF v_type ~* '^standard$' THEN v_type := ''; END IF;
    IF v_size ~* '^standard$' THEN v_size := ''; END IF;

    IF v_type = '' AND v_size = '' THEN
        RETURN '';
    ELSIF v_type = '' THEN
        RETURN v_size;
    ELSIF v_size = '' THEN
        RETURN v_type;
    END IF;

    v_type_lower := LOWER(v_type);
    v_size_lower := LOWER(v_size);

    IF v_type_lower = v_size_lower THEN
        RETURN v_size;
    ELSIF POSITION(v_type_lower IN v_size_lower) > 0 THEN
        RETURN v_size;
    ELSIF POSITION(v_size_lower IN v_type_lower) > 0 THEN
        RETURN v_type;
    ELSE
        RETURN v_type || ' ' || v_size;
    END IF;
END;
$$;

-- 3. Idempotent backfill on product_sizes + deterministic duplicate disambiguation
DO $$
DECLARE
    v_row RECORD;
    v_parts TEXT[];
    v_merged TEXT;
    v_dup RECORD;
    v_disambig_count INT := 0;
BEGIN
    FOR v_row IN
        SELECT id, size, item_name
        FROM public.product_sizes
    LOOP
        IF COALESCE(BTRIM(v_row.item_name), '') <> '' THEN
            v_merged := public.normalize_unified_item_label(NULL, v_row.item_name);
        ELSIF COALESCE(v_row.size, '') ~ '[—•|]' THEN
            v_parts := regexp_split_to_array(v_row.size, '\s*[—•|]\s*');
            v_merged := public.normalize_unified_item_label(
                v_parts[1],
                array_to_string(v_parts[2:array_length(v_parts, 1)], ' ')
            );
        ELSE
            v_merged := public.normalize_unified_item_label(NULL, v_row.size);
        END IF;

        UPDATE public.product_sizes
        SET item_name = v_merged,
            size = v_merged
        WHERE id = v_row.id
          AND (item_name IS DISTINCT FROM v_merged OR size IS DISTINCT FROM v_merged);
    END LOOP;

    -- Disambiguate any active duplicate unified Item labels within the same (store_id, product_id)
    FOR v_dup IN
        WITH ranked AS (
            SELECT
                id,
                store_id,
                product_id,
                item_name,
                ROW_NUMBER() OVER (
                    PARTITION BY store_id, product_id, LOWER(BTRIM(COALESCE(item_name, '')))
                    ORDER BY created_at ASC, id ASC
                ) AS rn
            FROM public.product_sizes
            WHERE deleted_at IS NULL
              AND COALESCE(BTRIM(item_name), '') <> ''
        )
        SELECT id, item_name, rn
        FROM ranked
        WHERE rn > 1
    LOOP
        UPDATE public.product_sizes
        SET item_name = v_dup.item_name || ' (' || v_dup.rn || ')',
            size = v_dup.item_name || ' (' || v_dup.rn || ')',
            updated_at = NOW()
        WHERE id = v_dup.id;
        v_disambig_count := v_disambig_count + 1;
    END LOOP;

    RAISE NOTICE 'Migration 1040: disambiguated % duplicate active product_sizes rows.', v_disambig_count;
END $$;

-- Backfill invoice_items.item_name from product_sizes where missing
UPDATE public.invoice_items ii
SET item_name = COALESCE(NULLIF(BTRIM(ps.item_name), ''), NULLIF(BTRIM(ps.size), ''), '')
FROM public.product_sizes ps
WHERE ii.size_id = ps.id
  AND COALESCE(BTRIM(ii.item_name), '') = ''
  AND COALESCE(BTRIM(COALESCE(ps.item_name, ps.size, '')), '') <> '';

-- 4. Product-Wise Ledger JSONB RPC (zero 1,000-row PostgREST cutoff, zero double-counting)
DROP FUNCTION IF EXISTS public.get_product_wise_ledger(UUID, DATE, DATE, TEXT, UUID, TEXT);
CREATE OR REPLACE FUNCTION public.get_product_wise_ledger(
    p_store_id UUID,
    p_from_date DATE DEFAULT NULL,
    p_to_date DATE DEFAULT NULL,
    p_voucher_filter TEXT DEFAULT 'ALL',
    p_product_id UUID DEFAULT NULL,
    p_item_query TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
DECLARE
    v_filter TEXT := UPPER(COALESCE(NULLIF(BTRIM(p_voucher_filter), ''), 'ALL'));
    v_query TEXT := LOWER(BTRIM(COALESCE(p_item_query, '')));
    v_rows JSONB := '[]'::JSONB;
    v_tax_total_paise BIGINT := 0;
    v_memo_total_paise BIGINT := 0;
    v_total_qty NUMERIC := 0;
    v_total_amount_paise BIGINT := 0;
BEGIN
    PERFORM public.assert_store_access(p_store_id, 'reports.view', NULL, TRUE);

    WITH valid_lines AS (
        SELECT
            ii.product_id,
            COALESCE(
                NULLIF(BTRIM(ii.item_name), ''),
                NULLIF(BTRIM(ps.item_name), ''),
                NULLIF(BTRIM(ps.size), ''),
                ''
            ) AS unified_item_name,
            COALESCE(ii.size_id, ps.id) AS resolved_size_id,
            inv.invoice_type,
            inv.invoice_date,
            inv.invoice_number,
            COALESCE(ii.quantity_billed, 0) AS qty,
            COALESCE(ii.total_item_paise, 0) AS line_total_paise
        FROM public.invoice_items ii
        JOIN public.invoices inv
          ON inv.id = ii.invoice_id
         AND inv.store_id = p_store_id
        LEFT JOIN public.product_sizes ps
          ON ps.id = ii.size_id
         AND ps.store_id = p_store_id
        WHERE UPPER(COALESCE(inv.status, 'ACTIVE')) NOT IN ('CANCELLED', 'VOIDED', 'DELETED')
          AND inv.voided_at IS NULL
          AND COALESCE(inv.is_converted, FALSE) = FALSE
          AND (p_from_date IS NULL OR inv.invoice_date >= p_from_date)
          AND (p_to_date IS NULL OR inv.invoice_date <= p_to_date)
          AND (
              v_filter = 'ALL'
              OR (v_filter = 'PAKKA_GST' AND inv.invoice_type = 'PAKKA_GST')
              OR (v_filter = 'KACCHA_ESTIMATE' AND inv.invoice_type = 'KACCHA_ESTIMATE')
          )
          AND (p_product_id IS NULL OR ii.product_id = p_product_id)
    ),
    catalog_variants AS (
        SELECT
            p.id AS product_id,
            p.name AS product_name,
            COALESCE(p.item_code, p.sku, '') AS item_code,
            COALESCE(p.category, '') AS category,
            COALESCE(p.base_uom_code, 'PCS') AS uom_code,
            ps.id AS size_id,
            COALESCE(NULLIF(BTRIM(ps.item_name), ''), NULLIF(BTRIM(ps.size), ''), '') AS unified_item_name,
            COALESCE(ps.current_stock_base_qty, p.current_stock_base_qty, 0) AS current_stock
        FROM public.products p
        LEFT JOIN public.product_sizes ps
          ON ps.product_id = p.id
         AND ps.store_id = p.store_id
         AND ps.deleted_at IS NULL
         AND COALESCE(ps.is_hidden, FALSE) = FALSE
         AND COALESCE(ps.is_active, TRUE) = TRUE
        WHERE p.store_id = p_store_id
          AND p.deleted_at IS NULL
          AND COALESCE(p.is_active, TRUE) = TRUE
          AND (p_product_id IS NULL OR p.id = p_product_id)
    ),
    line_agg AS (
        SELECT
            vl.product_id,
            vl.unified_item_name,
            MAX(vl.resolved_size_id::TEXT) AS any_size_id,
            SUM(CASE WHEN vl.qty > 0 THEN vl.qty ELSE 0 END) AS sales_qty,
            SUM(CASE WHEN vl.qty < 0 THEN ABS(vl.qty) ELSE 0 END) AS return_qty,
            SUM(vl.qty) AS net_qty,
            SUM(CASE WHEN vl.invoice_type = 'PAKKA_GST' THEN vl.line_total_paise ELSE 0 END) AS tax_amount_paise,
            SUM(CASE WHEN vl.invoice_type = 'KACCHA_ESTIMATE' THEN vl.line_total_paise ELSE 0 END) AS memo_amount_paise,
            SUM(vl.line_total_paise) AS total_amount_paise,
            COUNT(DISTINCT vl.invoice_number) AS bill_count,
            MAX(vl.invoice_date) AS last_sale_date
        FROM valid_lines vl
        GROUP BY vl.product_id, vl.unified_item_name
    ),
    combined AS (
        SELECT
            COALESCE(la.product_id, cv.product_id) AS product_id,
            COALESCE(p.name, cv.product_name, 'Deleted / Legacy Product') AS product_name,
            COALESCE(p.item_code, p.sku, cv.item_code, '') AS item_code,
            COALESCE(p.category, cv.category, '') AS category,
            COALESCE(p.base_uom_code, cv.uom_code, 'PCS') AS uom_code,
            COALESCE(cv.size_id::TEXT, la.any_size_id, '') AS size_id,
            COALESCE(NULLIF(BTRIM(la.unified_item_name), ''), NULLIF(BTRIM(cv.unified_item_name), ''), '') AS item_name,
            COALESCE(cv.current_stock, p.current_stock_base_qty, 0) AS current_stock,
            COALESCE(la.sales_qty, 0) AS sales_qty,
            COALESCE(la.return_qty, 0) AS return_qty,
            COALESCE(la.net_qty, 0) AS net_qty,
            COALESCE(la.tax_amount_paise, 0) AS tax_amount_paise,
            COALESCE(la.memo_amount_paise, 0) AS memo_amount_paise,
            COALESCE(la.total_amount_paise, 0) AS total_amount_paise,
            COALESCE(la.bill_count, 0) AS bill_count,
            la.last_sale_date
        FROM catalog_variants cv
        FULL OUTER JOIN line_agg la
          ON la.product_id = cv.product_id
         AND LOWER(BTRIM(COALESCE(la.unified_item_name, ''))) = LOWER(BTRIM(COALESCE(cv.unified_item_name, '')))
        LEFT JOIN public.products p
          ON p.id = COALESCE(la.product_id, cv.product_id)
         AND p.store_id = p_store_id
    ),
    filtered AS (
        SELECT *
        FROM combined c
        WHERE (
            v_query = ''
            OR LOWER(c.product_name || ' ' || c.item_name || ' ' || c.item_code || ' ' || c.category) LIKE '%' || v_query || '%'
        )
    )
    SELECT
        COALESCE(
            jsonb_agg(
                jsonb_build_object(
                    'product_id', f.product_id,
                    'product_name', f.product_name,
                    'item_code', f.item_code,
                    'category', f.category,
                    'uom_code', f.uom_code,
                    'size_id', f.size_id,
                    'item_name', f.item_name,
                    'current_stock', f.current_stock,
                    'sales_qty', f.sales_qty,
                    'return_qty', f.return_qty,
                    'net_qty', f.net_qty,
                    'tax_amount_paise', f.tax_amount_paise,
                    'memo_amount_paise', f.memo_amount_paise,
                    'total_amount_paise', f.total_amount_paise,
                    'bill_count', f.bill_count,
                    'last_sale_date', f.last_sale_date
                )
                ORDER BY f.product_name ASC, f.item_name ASC
            ),
            '[]'::JSONB
        ),
        COALESCE(SUM(f.tax_amount_paise), 0),
        COALESCE(SUM(f.memo_amount_paise), 0),
        COALESCE(SUM(f.net_qty), 0),
        COALESCE(SUM(f.total_amount_paise), 0)
    INTO v_rows, v_tax_total_paise, v_memo_total_paise, v_total_qty, v_total_amount_paise
    FROM filtered f;

    RETURN jsonb_build_object(
        'rows', v_rows,
        'tax_total_paise', v_tax_total_paise,
        'memo_total_paise', v_memo_total_paise,
        'total_qty', v_total_qty,
        'total_amount_paise', v_total_amount_paise
    );
END;
$function$;

REVOKE ALL ON FUNCTION public.get_product_wise_ledger(UUID, DATE, DATE, TEXT, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_product_wise_ledger(UUID, DATE, DATE, TEXT, UUID, TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';
