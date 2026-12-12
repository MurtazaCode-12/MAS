-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Add area_name to parties table
-- 18_add_party_area_name.sql
-- ==============================================================================

ALTER TABLE parties ADD COLUMN IF NOT EXISTS area_name VARCHAR(150);

-- Backfill area_name from areas table where area_id matches
UPDATE parties p
SET area_name = a.name
FROM areas a
WHERE p.area_id = a.id AND (p.area_name IS NULL OR p.area_name = '');
