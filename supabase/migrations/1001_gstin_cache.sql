-- ==============================================================================
-- MAS (Mcodes Accounting Software) - 30-Day Shared GSTIN Lookup Cache
-- 1001_gstin_cache.sql
-- Purpose:
--   1. Stores verified GSTIN records from gstinapi.in / AppyFlow for 30 days
--   2. Eliminates duplicate paid API credits across tenants & repeated lookups
--   3. Restricts INSERT/UPDATE/DELETE strictly to service_role (Edge Function)
-- ==============================================================================

CREATE TABLE IF NOT EXISTS public.gstin_cache (
    gstin TEXT PRIMARY KEY,
    provider TEXT NOT NULL,
    normalized_data JSONB NOT NULL,
    fetched_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_gstin_cache_fetched_at
    ON public.gstin_cache (fetched_at DESC);

ALTER TABLE public.gstin_cache ENABLE ROW LEVEL SECURITY;

-- Allow authenticated users to read cached GSTIN entries
DROP POLICY IF EXISTS gstin_cache_authenticated_select ON public.gstin_cache;
CREATE POLICY gstin_cache_authenticated_select
    ON public.gstin_cache
    FOR SELECT
    TO authenticated
    USING (true);

-- Explicitly deny client writes; Edge Function writes via service_role
REVOKE INSERT, UPDATE, DELETE ON public.gstin_cache FROM anon, authenticated;
GRANT SELECT ON public.gstin_cache TO authenticated;
GRANT ALL ON public.gstin_cache TO service_role;

NOTIFY pgrst, 'reload schema';
