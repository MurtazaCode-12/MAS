-- ==============================================================================
-- 11. PARTIES STRUCTURED ADDRESS & GST AUTO-FETCH SCHEMA UPGRADE
-- ==============================================================================

-- 1. ADD STRUCTURED ADDRESS & GST METADATA TO PARTIES
ALTER TABLE parties
ADD COLUMN IF NOT EXISTS legal_name VARCHAR(255),
ADD COLUMN IF NOT EXISTS gst_status VARCHAR(50) DEFAULT 'ACTIVE',
ADD COLUMN IF NOT EXISTS address_line1 TEXT,
ADD COLUMN IF NOT EXISTS address_line2 TEXT,
ADD COLUMN IF NOT EXISTS billing_address TEXT,
ADD COLUMN IF NOT EXISTS shipping_same_as_billing BOOLEAN NOT NULL DEFAULT TRUE,
ADD COLUMN IF NOT EXISTS shipping_address TEXT;

-- 2. BACKFILL EXISTING PARTIES
UPDATE parties
SET 
    legal_name = COALESCE(legal_name, name),
    trade_name = COALESCE(trade_name, name),
    address_line1 = COALESCE(address_line1, billing_address_line1),
    address_line2 = COALESCE(address_line2, billing_address_line2),
    gst_status = COALESCE(gst_status, 'ACTIVE')
WHERE legal_name IS NULL OR address_line1 IS NULL OR gst_status IS NULL;

UPDATE parties
SET billing_address = CONCAT_WS(', ', NULLIF(address_line1, ''), NULLIF(address_line2, ''), NULLIF(city, ''), NULLIF(state, '')) || CASE WHEN pincode IS NOT NULL AND pincode != '' THEN ' - ' || pincode ELSE '' END
WHERE (billing_address IS NULL OR billing_address = '') AND (address_line1 IS NOT NULL OR city IS NOT NULL);

-- 3. ENSURE RLS POLICIES ARE IN PLACE FOR PARTIES
ALTER TABLE parties ENABLE ROW LEVEL SECURITY;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_policies 
        WHERE tablename = 'parties' AND policyname = 'Tenant isolation for parties'
    ) THEN
        CREATE POLICY "Tenant isolation for parties"
        ON parties FOR ALL
        USING (is_store_accessible(store_id))
        WITH CHECK (is_store_accessible(store_id));
    END IF;
END $$;
