-- ============================================================================
-- Migration 1023: Multi-Select Area Routes + Product MRP & Category Discounts
-- ============================================================================
-- 1. Creates public.routes with area_ids UUID[] DEFAULT '{}'::UUID[], migrates any
--    single area_id / legacy area routes cleanly, wires parties.route_id, and
--    applies strict tenant RLS (SELECT is_store_accessible, writes is_store_writable).
-- 2. Adds mrp_paise (BIGINT >= 0) and mrp_discount_percent (NUMERIC(5,2) 0..100)
--    to public.products, canonical public.product_variants (and product_sizes).
-- 3. Adds default_mrp_discount_percent (NUMERIC(5,2) 0..100) to public.product_categories,
--    backfills missing store categories from products.category_name, and exposes
--    atomic RPC update_category_discount_and_reprice_atomic(...) to reprice all
--    products & variants in a category where mrp_paise > 0.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. ROUTES TABLE & MULTI-SELECT AREA_IDS
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.routes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
    code VARCHAR(64),
    name VARCHAR(160) NOT NULL,
    description TEXT,
    assigned_salesman VARCHAR(120),
    area_id UUID REFERENCES public.areas(id) ON DELETE SET NULL,
    area_ids UUID[] NOT NULL DEFAULT '{}'::UUID[],
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    deleted_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.routes
    ADD COLUMN IF NOT EXISTS area_id UUID REFERENCES public.areas(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS area_ids UUID[] NOT NULL DEFAULT '{}'::UUID[],
    ADD COLUMN IF NOT EXISTS description TEXT,
    ADD COLUMN IF NOT EXISTS assigned_salesman VARCHAR(120),
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

ALTER TABLE public.areas
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

ALTER TABLE public.parties
    ADD COLUMN IF NOT EXISTS route_id UUID REFERENCES public.routes(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_routes_store_id ON public.routes(store_id);
CREATE INDEX IF NOT EXISTS idx_routes_area_ids ON public.routes USING GIN(area_ids);
CREATE INDEX IF NOT EXISTS idx_parties_route_id ON public.parties(route_id);

-- Migrate any single area_id on existing routes into area_ids[]
UPDATE public.routes
SET area_ids = ARRAY[area_id]
WHERE area_id IS NOT NULL
  AND (area_ids IS NULL OR cardinality(area_ids) = 0);

-- Safely bootstrap routes for existing stores that have areas or party main_area
-- groupings but zero rows in public.routes yet (preserving legacy data cleanly)
DO $$
DECLARE
    v_store RECORD;
    v_area RECORD;
    v_main RECORD;
    v_matched_area_ids UUID[];
    v_new_route_id UUID;
    v_slug TEXT;
BEGIN
    FOR v_store IN SELECT id FROM public.stores LOOP
        IF EXISTS (SELECT 1 FROM public.routes r WHERE r.store_id = v_store.id AND r.deleted_at IS NULL) THEN
            CONTINUE;
        END IF;

        -- A) Convert legacy "Route ..." rows stored in areas into public.routes entries
        FOR v_area IN
            SELECT a.id, a.name, a.code, a.assigned_salesman, a.is_active
            FROM public.areas a
            WHERE a.store_id = v_store.id
              AND a.deleted_at IS NULL
              AND COALESCE(a.is_active, TRUE) = TRUE
              AND a.name ~* '^Route\s+'
        LOOP
            v_slug := REGEXP_REPLACE(UPPER(COALESCE(v_area.code, v_area.name)), '[^A-Z0-9]+', '-', 'g');
            INSERT INTO public.routes (
                store_id, code, name, assigned_salesman, area_id, area_ids, is_active
            ) VALUES (
                v_store.id,
                'RTE-' || LEFT(TRIM(BOTH '-' FROM v_slug), 24),
                v_area.name,
                v_area.assigned_salesman,
                v_area.id,
                ARRAY[v_area.id],
                TRUE
            )
            RETURNING id INTO v_new_route_id;

            UPDATE public.parties
            SET route_id = v_new_route_id
            WHERE store_id = v_store.id
              AND deleted_at IS NULL
              AND route_id IS NULL
              AND area_id = v_area.id;
        END LOOP;

        -- B) Convert distinct party main_area groupings to routes containing matched areas
        FOR v_main IN
            SELECT DISTINCT TRIM(p.main_area) AS route_label
            FROM public.parties p
            WHERE p.store_id = v_store.id
              AND p.deleted_at IS NULL
              AND NULLIF(TRIM(p.main_area), '') IS NOT NULL
        LOOP
            IF EXISTS (
                SELECT 1 FROM public.routes r
                WHERE r.store_id = v_store.id
                  AND r.deleted_at IS NULL
                  AND LOWER(TRIM(r.name)) = LOWER(v_main.route_label)
            ) THEN
                CONTINUE;
            END IF;

            SELECT COALESCE(ARRAY_AGG(DISTINCT a.id), '{}'::UUID[])
            INTO v_matched_area_ids
            FROM public.areas a
            JOIN public.parties p
              ON p.store_id = v_store.id
             AND p.deleted_at IS NULL
             AND LOWER(TRIM(p.main_area)) = LOWER(v_main.route_label)
            WHERE a.store_id = v_store.id
              AND a.deleted_at IS NULL
              AND (
                  p.area_id = a.id
                  OR (NULLIF(TRIM(p.area_name), '') IS NOT NULL AND LOWER(TRIM(p.area_name)) = LOWER(TRIM(a.name)))
              );

            v_slug := REGEXP_REPLACE(UPPER(v_main.route_label), '[^A-Z0-9]+', '-', 'g');
            INSERT INTO public.routes (
                store_id, code, name, area_id, area_ids, is_active
            ) VALUES (
                v_store.id,
                'RTE-' || LEFT(TRIM(BOTH '-' FROM v_slug), 24),
                v_main.route_label,
                CASE WHEN cardinality(v_matched_area_ids) > 0 THEN v_matched_area_ids[1] ELSE NULL END,
                COALESCE(v_matched_area_ids, '{}'::UUID[]),
                TRUE
            )
            RETURNING id INTO v_new_route_id;

            UPDATE public.parties
            SET route_id = v_new_route_id
            WHERE store_id = v_store.id
              AND deleted_at IS NULL
              AND route_id IS NULL
              AND LOWER(TRIM(main_area)) = LOWER(v_main.route_label);
        END LOOP;
    END LOOP;
END $$;

-- Strict tenant RLS on public.routes
ALTER TABLE public.routes ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS rls_routes_select ON public.routes;
CREATE POLICY rls_routes_select
    ON public.routes FOR SELECT TO authenticated
    USING (public.is_store_accessible(store_id));

DROP POLICY IF EXISTS rls_routes_insert ON public.routes;
CREATE POLICY rls_routes_insert
    ON public.routes FOR INSERT TO authenticated
    WITH CHECK (public.is_store_writable(store_id));

DROP POLICY IF EXISTS rls_routes_update ON public.routes;
CREATE POLICY rls_routes_update
    ON public.routes FOR UPDATE TO authenticated
    USING (public.is_store_writable(store_id))
    WITH CHECK (public.is_store_writable(store_id));

DROP POLICY IF EXISTS rls_routes_delete ON public.routes;
CREATE POLICY rls_routes_delete
    ON public.routes FOR DELETE TO authenticated
    USING (public.is_store_writable(store_id));

-- Tighten public.areas RLS to block writes in Read-Only Support Mode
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

-- ----------------------------------------------------------------------------
-- 2. MRP & DISCOUNT ON MRP COLUMNS (PRODUCTS, VARIANTS, CATEGORIES)
-- ----------------------------------------------------------------------------
ALTER TABLE public.products
    ADD COLUMN IF NOT EXISTS mrp_paise BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS mrp_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0;

ALTER TABLE public.product_variants
    ADD COLUMN IF NOT EXISTS mrp_paise BIGINT NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS mrp_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0;

DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM information_schema.tables
        WHERE table_schema = 'public' AND table_name = 'product_sizes'
    ) THEN
        ALTER TABLE public.product_sizes
            ADD COLUMN IF NOT EXISTS mrp_paise BIGINT NOT NULL DEFAULT 0,
            ADD COLUMN IF NOT EXISTS mrp_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0;
    END IF;
END $$;

ALTER TABLE public.product_categories
    ADD COLUMN IF NOT EXISTS default_mrp_discount_percent NUMERIC(5,2) NOT NULL DEFAULT 0,
    ADD COLUMN IF NOT EXISTS deleted_at TIMESTAMPTZ;

-- Non-negative & percent range guards (idempotent)
DO $$
BEGIN
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_products_mrp_nonneg') THEN
        ALTER TABLE public.products ADD CONSTRAINT chk_products_mrp_nonneg CHECK (mrp_paise >= 0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_products_mrp_disc_range') THEN
        ALTER TABLE public.products ADD CONSTRAINT chk_products_mrp_disc_range CHECK (mrp_discount_percent >= 0 AND mrp_discount_percent <= 100);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_variants_mrp_nonneg') THEN
        ALTER TABLE public.product_variants ADD CONSTRAINT chk_variants_mrp_nonneg CHECK (mrp_paise >= 0);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_variants_mrp_disc_range') THEN
        ALTER TABLE public.product_variants ADD CONSTRAINT chk_variants_mrp_disc_range CHECK (mrp_discount_percent >= 0 AND mrp_discount_percent <= 100);
    END IF;
    IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_categories_mrp_disc_range') THEN
        ALTER TABLE public.product_categories ADD CONSTRAINT chk_categories_mrp_disc_range CHECK (default_mrp_discount_percent >= 0 AND default_mrp_discount_percent <= 100);
    END IF;
END $$;

-- Tighten public.product_categories RLS to block writes in Read-Only Support Mode
ALTER TABLE public.product_categories ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Store access for product_categories" ON public.product_categories;
DROP POLICY IF EXISTS rls_product_categories_select ON public.product_categories;
CREATE POLICY rls_product_categories_select
    ON public.product_categories FOR SELECT TO authenticated
    USING (public.is_store_accessible(store_id));

DROP POLICY IF EXISTS rls_product_categories_insert ON public.product_categories;
CREATE POLICY rls_product_categories_insert
    ON public.product_categories FOR INSERT TO authenticated
    WITH CHECK (public.is_store_writable(store_id));

DROP POLICY IF EXISTS rls_product_categories_update ON public.product_categories;
CREATE POLICY rls_product_categories_update
    ON public.product_categories FOR UPDATE TO authenticated
    USING (public.is_store_writable(store_id))
    WITH CHECK (public.is_store_writable(store_id));

DROP POLICY IF EXISTS rls_product_categories_delete ON public.product_categories;
CREATE POLICY rls_product_categories_delete
    ON public.product_categories FOR DELETE TO authenticated
    USING (public.is_store_writable(store_id));

-- Backfill missing categories from existing product category_name values & link category_id
DO $$
DECLARE
    v_cat RECORD;
    v_cat_id UUID;
    v_slug TEXT;
BEGIN
    FOR v_cat IN
        SELECT DISTINCT p.store_id, TRIM(p.category_name) AS cat_name
        FROM public.products p
        WHERE p.deleted_at IS NULL
          AND NULLIF(TRIM(p.category_name), '') IS NOT NULL
    LOOP
        SELECT c.id INTO v_cat_id
        FROM public.product_categories c
        WHERE c.store_id = v_cat.store_id
          AND c.deleted_at IS NULL
          AND LOWER(TRIM(c.name)) = LOWER(v_cat.cat_name)
        LIMIT 1;

        IF v_cat_id IS NULL THEN
            v_slug := REGEXP_REPLACE(UPPER(v_cat.cat_name), '[^A-Z0-9]+', '-', 'g');
            INSERT INTO public.product_categories (
                store_id, code, name, default_mrp_discount_percent, is_active
            ) VALUES (
                v_cat.store_id,
                'CAT-' || LEFT(TRIM(BOTH '-' FROM v_slug), 20) || '-' || UPPER(SUBSTRING(gen_random_uuid()::TEXT, 1, 4)),
                v_cat.cat_name,
                0,
                TRUE
            )
            RETURNING id INTO v_cat_id;
        END IF;

        UPDATE public.products
        SET category_id = v_cat_id,
            category_name = v_cat.cat_name
        WHERE store_id = v_cat.store_id
          AND deleted_at IS NULL
          AND category_id IS NULL
          AND LOWER(TRIM(COALESCE(category_name, ''))) = LOWER(v_cat.cat_name);
    END LOOP;
END $$;

-- ----------------------------------------------------------------------------
-- 3. ATOMIC CATEGORY DISCOUNT UPDATE & BULK MRP REPRICE RPC
-- ----------------------------------------------------------------------------
DROP FUNCTION IF EXISTS public.update_category_discount_and_reprice_atomic(UUID, UUID, TEXT, TEXT, NUMERIC);

CREATE OR REPLACE FUNCTION public.update_category_discount_and_reprice_atomic(
    p_store_id UUID,
    p_category_id UUID,
    p_name TEXT,
    p_description TEXT DEFAULT NULL,
    p_default_mrp_discount_percent NUMERIC DEFAULT 0
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_now TIMESTAMPTZ := NOW();
    v_name TEXT;
    v_desc TEXT;
    v_discount NUMERIC(5,2);
    v_cat_id UUID;
    v_cat_code VARCHAR(64);
    v_old_name TEXT;
    v_slug TEXT;
    v_updated_products INT := 0;
    v_updated_variants INT := 0;
    v_affected_product_ids UUID[];
BEGIN
    PERFORM public.assert_store_access(p_store_id, 'masters.manage', NULL, TRUE);

    v_name := NULLIF(TRIM(COALESCE(p_name, '')), '');
    IF v_name IS NULL THEN
        RAISE EXCEPTION 'INVALID_CATEGORY_NAME: Category name is required.';
    END IF;

    IF COALESCE(p_default_mrp_discount_percent, 0) < 0 OR COALESCE(p_default_mrp_discount_percent, 0) > 100 THEN
        RAISE EXCEPTION 'INVALID_MRP_DISCOUNT: Discount on MRP must be between 0%% and 100%%.';
    END IF;
    v_discount := ROUND(COALESCE(p_default_mrp_discount_percent, 0)::NUMERIC, 2);
    v_desc := NULLIF(TRIM(COALESCE(p_description, '')), '');

    IF EXISTS (
        SELECT 1 FROM public.product_categories c
        WHERE c.store_id = p_store_id
          AND c.deleted_at IS NULL
          AND LOWER(TRIM(c.name)) = LOWER(v_name)
          AND (p_category_id IS NULL OR c.id <> p_category_id)
    ) THEN
        RAISE EXCEPTION 'DUPLICATE_CATEGORY: A category named "%" already exists in this store.', v_name;
    END IF;

    IF p_category_id IS NOT NULL THEN
        SELECT c.id, c.code, c.name
        INTO v_cat_id, v_cat_code, v_old_name
        FROM public.product_categories c
        WHERE c.id = p_category_id
          AND c.store_id = p_store_id
          AND c.deleted_at IS NULL
        FOR UPDATE;
    END IF;

    PERFORM set_config('mas.suppress_row_audit', 'true', true);

    IF v_cat_id IS NOT NULL THEN
        UPDATE public.product_categories
        SET name = v_name,
            description = COALESCE(v_desc, description),
            default_mrp_discount_percent = v_discount,
            is_active = TRUE,
            updated_at = v_now
        WHERE id = v_cat_id
          AND store_id = p_store_id;
    ELSE
        v_slug := REGEXP_REPLACE(UPPER(v_name), '[^A-Z0-9]+', '-', 'g');
        v_cat_code := 'CAT-' || LEFT(COALESCE(NULLIF(TRIM(BOTH '-' FROM v_slug), ''), 'GEN'), 20) || '-' || UPPER(SUBSTRING(gen_random_uuid()::TEXT, 1, 4));
        v_old_name := v_name;

        INSERT INTO public.product_categories (
            store_id, code, name, description, default_mrp_discount_percent, is_active, created_at, updated_at
        ) VALUES (
            p_store_id, v_cat_code, v_name, v_desc, v_discount, TRUE, v_now, v_now
        )
        RETURNING id INTO v_cat_id;
    END IF;

    -- Link all active products matching this category_id or old/new category_name
    UPDATE public.products p
    SET category_id = v_cat_id,
        category_name = v_name,
        updated_at = v_now
    WHERE p.store_id = p_store_id
      AND p.deleted_at IS NULL
      AND (
          p.category_id = v_cat_id
          OR (
              p.category_id IS NULL
              AND (
                  LOWER(TRIM(COALESCE(p.category_name, ''))) = LOWER(COALESCE(v_old_name, v_name))
                  OR LOWER(TRIM(COALESCE(p.category_name, ''))) = LOWER(v_name)
              )
          )
      );

    SELECT COALESCE(ARRAY_AGG(p.id), '{}'::UUID[])
    INTO v_affected_product_ids
    FROM public.products p
    WHERE p.store_id = p_store_id
      AND p.deleted_at IS NULL
      AND COALESCE(p.is_active, TRUE) = TRUE
      AND p.category_id = v_cat_id;

    -- Reprice all child variants in this category where mrp_paise > 0
    IF cardinality(v_affected_product_ids) > 0 THEN
        UPDATE public.product_variants pv
        SET mrp_discount_percent = v_discount,
            taxable_rate_paise = ROUND((pv.mrp_paise::NUMERIC * (100.0 - v_discount)) / 100.0, 0)::BIGINT,
            memo_rate_paise = ROUND((pv.mrp_paise::NUMERIC * (100.0 - v_discount)) / 100.0, 0)::BIGINT,
            updated_at = v_now
        WHERE pv.store_id = p_store_id
          AND pv.product_id = ANY(v_affected_product_ids)
          AND pv.deleted_at IS NULL
          AND COALESCE(pv.is_active, TRUE) = TRUE
          AND COALESCE(pv.mrp_paise, 0) > 0;
        GET DIAGNOSTICS v_updated_variants = ROW_COUNT;

        -- Reprice parent products directly where parent mrp_paise > 0
        UPDATE public.products p
        SET mrp_discount_percent = v_discount,
            taxable_rate_paise = ROUND((p.mrp_paise::NUMERIC * (100.0 - v_discount)) / 100.0, 0)::BIGINT,
            memo_rate_paise = ROUND((p.mrp_paise::NUMERIC * (100.0 - v_discount)) / 100.0, 0)::BIGINT,
            updated_at = v_now
        WHERE p.store_id = p_store_id
          AND p.id = ANY(v_affected_product_ids)
          AND p.deleted_at IS NULL
          AND COALESCE(p.is_active, TRUE) = TRUE
          AND COALESCE(p.mrp_paise, 0) > 0;
        GET DIAGNOSTICS v_updated_products = ROW_COUNT;

        -- Sync parent display rates for items whose MRP lives on variants while parent mrp_paise = 0
        WITH first_var AS (
            SELECT DISTINCT ON (pv.product_id)
                pv.product_id,
                pv.mrp_paise,
                pv.mrp_discount_percent,
                pv.taxable_rate_paise,
                pv.memo_rate_paise
            FROM public.product_variants pv
            WHERE pv.store_id = p_store_id
              AND pv.product_id = ANY(v_affected_product_ids)
              AND pv.deleted_at IS NULL
              AND COALESCE(pv.is_active, TRUE) = TRUE
              AND COALESCE(pv.mrp_paise, 0) > 0
            ORDER BY pv.product_id, COALESCE(pv.is_hidden, FALSE) ASC, pv.variant_code ASC NULLS LAST, pv.id ASC
        ),
        extra_parent_updates AS (
            UPDATE public.products p
            SET mrp_paise = fv.mrp_paise,
                mrp_discount_percent = fv.mrp_discount_percent,
                taxable_rate_paise = fv.taxable_rate_paise,
                memo_rate_paise = fv.memo_rate_paise,
                updated_at = v_now
            FROM first_var fv
            WHERE p.id = fv.product_id
              AND p.store_id = p_store_id
              AND COALESCE(p.mrp_paise, 0) = 0
            RETURNING p.id
        )
        SELECT v_updated_products + COUNT(*)::INT
        INTO v_updated_products
        FROM extra_parent_updates;
    END IF;

    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, table_name, record_id,
        action, new_state, timestamp, created_at
    ) VALUES (
        p_store_id,
        v_uid,
        'product_categories',
        v_cat_id::TEXT,
        'product_categories',
        v_cat_id::TEXT,
        'CATEGORY_DISCOUNT_REPRICE',
        jsonb_build_object(
            'category_id', v_cat_id,
            'name', v_name,
            'default_mrp_discount_percent', v_discount,
            'updated_products', v_updated_products,
            'updated_variants', v_updated_variants
        ),
        v_now,
        v_now
    );

    RETURN jsonb_build_object(
        'category_id', v_cat_id,
        'code', v_cat_code,
        'name', v_name,
        'description', v_desc,
        'default_mrp_discount_percent', v_discount,
        'updated_products', v_updated_products,
        'updated_variants', v_updated_variants
    );
END;
$$;

REVOKE ALL ON FUNCTION public.update_category_discount_and_reprice_atomic(UUID, UUID, TEXT, TEXT, NUMERIC) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.update_category_discount_and_reprice_atomic(UUID, UUID, TEXT, TEXT, NUMERIC) TO authenticated;
GRANT EXECUTE ON FUNCTION public.update_category_discount_and_reprice_atomic(UUID, UUID, TEXT, TEXT, NUMERIC) TO service_role;

-- ----------------------------------------------------------------------------
-- 4. IDEMPOTENT SUPABASE REALTIME PUBLICATION REGISTRATION
-- ----------------------------------------------------------------------------
DO $$
BEGIN
    IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
        IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'routes') THEN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.routes;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'areas') THEN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.areas;
        END IF;
        IF NOT EXISTS (SELECT 1 FROM pg_publication_tables WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'product_categories') THEN
            ALTER PUBLICATION supabase_realtime ADD TABLE public.product_categories;
        END IF;
    END IF;
EXCEPTION WHEN OTHERS THEN
    -- Non-fatal if publication lacks permissions in local/custom Postgres setups
    NULL;
END $$;

NOTIFY pgrst, 'reload schema';
