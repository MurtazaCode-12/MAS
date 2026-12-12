-- ==============================================================================
-- MIGRATION 13: 3-LEVEL PRODUCT CATALOG & 2-TIER CUSTOMER LOCATION (DISTRICT & AREA)
-- 1. Create product_categories table
-- 2. Link category_id to products
-- 3. Create product_sizes table (with taxable_rate_paise, memo_rate_paise, gst_rate, hsn_code, current_stock_base_qty)
-- 4. Create districts table (e.g., Pune, Satara) and link district_id to areas and parties
-- 5. Enable RLS with is_store_accessible on all new tables
-- 6. Seed sample categories and districts
-- ==============================================================================

-- 1. PRODUCT CATEGORIES (Level 1)
CREATE TABLE IF NOT EXISTS product_categories (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    code VARCHAR(50) NOT NULL,
    name VARCHAR(150) NOT NULL,
    description TEXT,
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (store_id, code)
);

CREATE INDEX IF NOT EXISTS idx_product_categories_store ON product_categories(store_id);

-- 2. LINK CATEGORY TO PRODUCTS (Level 2)
ALTER TABLE products
    ADD COLUMN IF NOT EXISTS category_id UUID REFERENCES product_categories(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS category_name VARCHAR(150);

CREATE INDEX IF NOT EXISTS idx_products_category ON products(store_id, category_id);

-- 3. PRODUCT SIZES / VARIANTS (Level 3)
CREATE TABLE IF NOT EXISTS product_sizes (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
    size VARCHAR(100) NOT NULL,                -- e.g. "1.5 inch", "10mm", "XL", "500ml"
    sku VARCHAR(100),
    barcode VARCHAR(100),
    taxable_rate_paise BIGINT NOT NULL DEFAULT 0,  -- Rate for Tax Invoice
    memo_rate_paise BIGINT NOT NULL DEFAULT 0,     -- Rate for Estimate Memo
    gst_rate NUMERIC(5, 2) NOT NULL DEFAULT 18.00 CHECK (gst_rate IN (0, 5, 12, 18, 28)),
    hsn_code VARCHAR(20) NOT NULL DEFAULT '8536',
    current_stock_base_qty DECIMAL(12, 3) NOT NULL DEFAULT 0,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_product_sizes_store_product ON product_sizes(store_id, product_id);
CREATE INDEX IF NOT EXISTS idx_product_sizes_barcode ON product_sizes(store_id, barcode);

-- Ensure product_variants also has gst_rate and hsn_code for dual compatibility
ALTER TABLE product_variants
    ADD COLUMN IF NOT EXISTS gst_rate NUMERIC(5, 2) NOT NULL DEFAULT 18.00,
    ADD COLUMN IF NOT EXISTS hsn_code VARCHAR(20) NOT NULL DEFAULT '8536';

-- Add size_id to invoice_items
ALTER TABLE invoice_items
    ADD COLUMN IF NOT EXISTS size_id UUID REFERENCES product_sizes(id) ON DELETE SET NULL;

-- 4. 2-TIER LOCATION: DISTRICTS (Primary) & AREAS (Sub-Area)
CREATE TABLE IF NOT EXISTS districts (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES stores(id) ON DELETE CASCADE,
    code VARCHAR(50) NOT NULL,
    name VARCHAR(150) NOT NULL,              -- e.g. "Pune", "Satara", "Mumbai City"
    state VARCHAR(100) NOT NULL DEFAULT 'Maharashtra',
    state_code VARCHAR(5) NOT NULL DEFAULT '27',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    UNIQUE (store_id, code)
);

CREATE INDEX IF NOT EXISTS idx_districts_store ON districts(store_id);

-- Link district_id to areas
ALTER TABLE areas
    ADD COLUMN IF NOT EXISTS district_id UUID REFERENCES districts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_areas_district ON areas(store_id, district_id);

-- Link district_id to parties
ALTER TABLE parties
    ADD COLUMN IF NOT EXISTS district_id UUID REFERENCES districts(id) ON DELETE SET NULL,
    ADD COLUMN IF NOT EXISTS district_name VARCHAR(150),
    ADD COLUMN IF NOT EXISTS credit_limit_days INT DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_parties_district ON parties(store_id, district_id);

-- 5. ENABLE ROW LEVEL SECURITY
ALTER TABLE product_categories ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Store access for product_categories" ON product_categories;
CREATE POLICY "Store access for product_categories" ON product_categories
    FOR ALL
    USING (is_store_accessible(store_id))
    WITH CHECK (is_store_accessible(store_id));

ALTER TABLE product_sizes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Store access for product_sizes" ON product_sizes;
CREATE POLICY "Store access for product_sizes" ON product_sizes
    FOR ALL
    USING (is_store_accessible(store_id))
    WITH CHECK (is_store_accessible(store_id));

ALTER TABLE districts ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "Store access for districts" ON districts;
CREATE POLICY "Store access for districts" ON districts
    FOR ALL
    USING (is_store_accessible(store_id))
    WITH CHECK (is_store_accessible(store_id));

-- 6. SEED SAMPLE DISTRICTS & CATEGORIES FOR EXISTING STORES
DO $$
DECLARE
    v_s RECORD;
    v_dist_pune_id UUID;
    v_dist_satara_id UUID;
    v_cat_fittings_id UUID;
    v_cat_switches_id UUID;
    v_cat_lighting_id UUID;
BEGIN
    FOR v_s IN SELECT id FROM stores LOOP
        -- Seed Districts
        IF NOT EXISTS (SELECT 1 FROM districts WHERE store_id = v_s.id AND code = 'DIST-PUNE') THEN
            INSERT INTO districts (store_id, code, name, state, state_code)
            VALUES (v_s.id, 'DIST-PUNE', 'Pune', 'Maharashtra', '27')
            RETURNING id INTO v_dist_pune_id;
        ELSE
            SELECT id INTO v_dist_pune_id FROM districts WHERE store_id = v_s.id AND code = 'DIST-PUNE';
        END IF;

        IF NOT EXISTS (SELECT 1 FROM districts WHERE store_id = v_s.id AND code = 'DIST-SATARA') THEN
            INSERT INTO districts (store_id, code, name, state, state_code)
            VALUES (v_s.id, 'DIST-SATARA', 'Satara', 'Maharashtra', '27')
            RETURNING id INTO v_dist_satara_id;
        END IF;

        IF NOT EXISTS (SELECT 1 FROM districts WHERE store_id = v_s.id AND code = 'DIST-MUMBAI') THEN
            INSERT INTO districts (store_id, code, name, state, state_code)
            VALUES (v_s.id, 'DIST-MUMBAI', 'Mumbai', 'Maharashtra', '27');
        END IF;

        -- Link existing areas to Pune district if unassigned
        UPDATE areas SET district_id = v_dist_pune_id WHERE store_id = v_s.id AND district_id IS NULL;

        -- Seed Product Categories
        IF NOT EXISTS (SELECT 1 FROM product_categories WHERE store_id = v_s.id AND code = 'CAT-FITTINGS') THEN
            INSERT INTO product_categories (store_id, code, name, description)
            VALUES (v_s.id, 'CAT-FITTINGS', 'Fittings & Valves', 'Pipes, joints, elbows and brass fittings')
            RETURNING id INTO v_cat_fittings_id;
        ELSE
            SELECT id INTO v_cat_fittings_id FROM product_categories WHERE store_id = v_s.id AND code = 'CAT-FITTINGS';
        END IF;

        IF NOT EXISTS (SELECT 1 FROM product_categories WHERE store_id = v_s.id AND code = 'CAT-SWITCHES') THEN
            INSERT INTO product_categories (store_id, code, name, description)
            VALUES (v_s.id, 'CAT-SWITCHES', 'Switches & Sockets', 'Modular switches, plates, and gang boxes')
            RETURNING id INTO v_cat_switches_id;
        END IF;

        IF NOT EXISTS (SELECT 1 FROM product_categories WHERE store_id = v_s.id AND code = 'CAT-LIGHTING') THEN
            INSERT INTO product_categories (store_id, code, name, description)
            VALUES (v_s.id, 'CAT-LIGHTING', 'Lighting & Fixtures', 'LED bulbs, panel lights, and tube lights')
            RETURNING id INTO v_cat_lighting_id;
        END IF;

        -- Assign categories to existing products if unassigned
        UPDATE products 
        SET category_id = v_cat_switches_id, category_name = 'Switches & Sockets'
        WHERE store_id = v_s.id AND category_id IS NULL AND (name ILIKE '%switch%' OR name ILIKE '%roma%' OR name ILIKE '%modular%');

        UPDATE products 
        SET category_id = v_cat_lighting_id, category_name = 'Lighting & Fixtures'
        WHERE store_id = v_s.id AND category_id IS NULL AND (name ILIKE '%led%' OR name ILIKE '%bulb%' OR name ILIKE '%light%');

        UPDATE products 
        SET category_id = v_cat_fittings_id, category_name = 'Fittings & Valves'
        WHERE store_id = v_s.id AND category_id IS NULL;
    END LOOP;
END $$;
