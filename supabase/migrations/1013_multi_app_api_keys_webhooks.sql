-- =============================================================================
-- Migration 1013: Multi-App Integration Layer (Hashed API Keys,
-- HTTPS Webhooks, Delivery Audit Logs & Idempotent Sales Orders)
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. store_api_keys (Only SHA-256 hashes + short prefixes stored; zero plaintext)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.store_api_keys (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
    name TEXT NOT NULL CHECK (char_length(trim(name)) >= 1),
    key_prefix TEXT NOT NULL,
    key_hash TEXT NOT NULL UNIQUE,
    scopes TEXT[] NOT NULL DEFAULT ARRAY['catalog:read']::TEXT[],
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    last_used_at TIMESTAMPTZ,
    revoked_at TIMESTAMPTZ,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by UUID REFERENCES auth.users(id)
);

CREATE INDEX IF NOT EXISTS idx_store_api_keys_store_created
    ON public.store_api_keys(store_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- 2. store_webhooks (Strict HTTPS URLs + HMAC-SHA256 signing secrets)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.store_webhooks (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
    url TEXT NOT NULL CHECK (url ~* '^https://'),
    signing_secret TEXT NOT NULL,
    events TEXT[] NOT NULL DEFAULT ARRAY['order.created']::TEXT[],
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    created_by UUID REFERENCES auth.users(id)
);

CREATE INDEX IF NOT EXISTS idx_store_webhooks_store_created
    ON public.store_webhooks(store_id, created_at DESC);

-- -----------------------------------------------------------------------------
-- 3. webhook_deliveries (Immutable delivery audit history per store)
-- -----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS public.webhook_deliveries (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    webhook_id UUID NOT NULL REFERENCES public.store_webhooks(id) ON DELETE CASCADE,
    store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL,
    payload JSONB NOT NULL,
    response_status INTEGER,
    response_body TEXT,
    error_message TEXT,
    delivered_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_store_time
    ON public.webhook_deliveries(store_id, delivered_at DESC);

-- -----------------------------------------------------------------------------
-- 4. sales_orders & sales_order_items Idempotency / Variant Support
-- -----------------------------------------------------------------------------
ALTER TABLE public.sales_orders
    ADD COLUMN IF NOT EXISTS external_ref TEXT;

ALTER TABLE public.sales_order_items
    ADD COLUMN IF NOT EXISTS variant_id UUID REFERENCES public.product_variants(id) ON DELETE SET NULL;

CREATE UNIQUE INDEX IF NOT EXISTS idx_sales_orders_store_external_ref
    ON public.sales_orders(store_id, external_ref)
    WHERE external_ref IS NOT NULL;

-- -----------------------------------------------------------------------------
-- 5. Strict Store Admin Helper & Emergency Super-Admin Revocation Guard
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION public.is_store_integration_admin(p_store_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
    SELECT auth.uid() IS NOT NULL
       AND EXISTS (
           SELECT 1
           FROM public.user_stores us
           WHERE us.store_id = p_store_id
             AND us.user_id = auth.uid()
             AND COALESCE(us.is_active, FALSE) = TRUE
             AND COALESCE(us.member_status, 'ACTIVE') = 'ACTIVE'
             AND us.role IN ('OWNER', 'COMPANY_ADMIN')
       );
$$;

-- Enforce that Super Admins who are NOT an OWNER/COMPANY_ADMIN of the store
-- can ONLY revoke (`is_active = FALSE`) API keys or webhooks and cannot mutate hashes/secrets/scopes.
CREATE OR REPLACE FUNCTION public.guard_super_admin_emergency_revoke()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
    IF auth.uid() IS NOT NULL
       AND public.is_platform_super_admin()
       AND NOT public.is_store_integration_admin(OLD.store_id) THEN
        IF NEW.is_active IS DISTINCT FROM FALSE THEN
            RAISE EXCEPTION 'FORBIDDEN: Platform Super Admin may only set is_active = FALSE for emergency revocation.';
        END IF;
        IF TG_TABLE_NAME = 'store_api_keys' THEN
            IF NEW.key_hash IS DISTINCT FROM OLD.key_hash
               OR NEW.key_prefix IS DISTINCT FROM OLD.key_prefix
               OR NEW.scopes IS DISTINCT FROM OLD.scopes
               OR NEW.name IS DISTINCT FROM OLD.name
               OR NEW.store_id IS DISTINCT FROM OLD.store_id THEN
                RAISE EXCEPTION 'FORBIDDEN: Platform Super Admin cannot alter API key credentials or scopes.';
            END IF;
        ELSIF TG_TABLE_NAME = 'store_webhooks' THEN
            IF NEW.url IS DISTINCT FROM OLD.url
               OR NEW.signing_secret IS DISTINCT FROM OLD.signing_secret
               OR NEW.events IS DISTINCT FROM OLD.events
               OR NEW.store_id IS DISTINCT FROM OLD.store_id THEN
                RAISE EXCEPTION 'FORBIDDEN: Platform Super Admin cannot alter webhook URLs, secrets, or events.';
            END IF;
        END IF;
    END IF;
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_super_admin_revoke_api_keys ON public.store_api_keys;
CREATE TRIGGER trg_guard_super_admin_revoke_api_keys
    BEFORE UPDATE ON public.store_api_keys
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_super_admin_emergency_revoke();

DROP TRIGGER IF EXISTS trg_guard_super_admin_revoke_webhooks ON public.store_webhooks;
CREATE TRIGGER trg_guard_super_admin_revoke_webhooks
    BEFORE UPDATE ON public.store_webhooks
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_super_admin_emergency_revoke();

-- -----------------------------------------------------------------------------
-- 6. Strict RLS Policies on store_api_keys, store_webhooks & webhook_deliveries
-- -----------------------------------------------------------------------------
ALTER TABLE public.store_api_keys ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.store_webhooks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.webhook_deliveries ENABLE ROW LEVEL SECURITY;

-- store_api_keys policies
DROP POLICY IF EXISTS store_api_keys_select ON public.store_api_keys;
CREATE POLICY store_api_keys_select ON public.store_api_keys
    FOR SELECT TO authenticated
    USING (
        public.is_store_integration_admin(store_id)
        OR public.is_platform_super_admin()
    );

DROP POLICY IF EXISTS store_api_keys_insert ON public.store_api_keys;
CREATE POLICY store_api_keys_insert ON public.store_api_keys
    FOR INSERT TO authenticated
    WITH CHECK (public.is_store_integration_admin(store_id));

DROP POLICY IF EXISTS store_api_keys_update ON public.store_api_keys;
CREATE POLICY store_api_keys_update ON public.store_api_keys
    FOR UPDATE TO authenticated
    USING (
        public.is_store_integration_admin(store_id)
        OR public.is_platform_super_admin()
    )
    WITH CHECK (
        public.is_store_integration_admin(store_id)
        OR (public.is_platform_super_admin() AND is_active = FALSE)
    );

DROP POLICY IF EXISTS store_api_keys_delete ON public.store_api_keys;
CREATE POLICY store_api_keys_delete ON public.store_api_keys
    FOR DELETE TO authenticated
    USING (public.is_store_integration_admin(store_id));

-- store_webhooks policies
DROP POLICY IF EXISTS store_webhooks_select ON public.store_webhooks;
CREATE POLICY store_webhooks_select ON public.store_webhooks
    FOR SELECT TO authenticated
    USING (
        public.is_store_integration_admin(store_id)
        OR public.is_platform_super_admin()
    );

DROP POLICY IF EXISTS store_webhooks_insert ON public.store_webhooks;
CREATE POLICY store_webhooks_insert ON public.store_webhooks
    FOR INSERT TO authenticated
    WITH CHECK (public.is_store_integration_admin(store_id));

DROP POLICY IF EXISTS store_webhooks_update ON public.store_webhooks;
CREATE POLICY store_webhooks_update ON public.store_webhooks
    FOR UPDATE TO authenticated
    USING (
        public.is_store_integration_admin(store_id)
        OR public.is_platform_super_admin()
    )
    WITH CHECK (
        public.is_store_integration_admin(store_id)
        OR (public.is_platform_super_admin() AND is_active = FALSE)
    );

DROP POLICY IF EXISTS store_webhooks_delete ON public.store_webhooks;
CREATE POLICY store_webhooks_delete ON public.store_webhooks
    FOR DELETE TO authenticated
    USING (public.is_store_integration_admin(store_id));

-- webhook_deliveries policies (read-only for store admins & super admin; writes via service_role)
DROP POLICY IF EXISTS webhook_deliveries_select ON public.webhook_deliveries;
CREATE POLICY webhook_deliveries_select ON public.webhook_deliveries
    FOR SELECT TO authenticated
    USING (
        public.is_store_integration_admin(store_id)
        OR public.is_platform_super_admin()
    );

GRANT SELECT, INSERT, UPDATE, DELETE ON public.store_api_keys TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON public.store_webhooks TO authenticated;
GRANT SELECT ON public.webhook_deliveries TO authenticated;

GRANT ALL ON public.store_api_keys TO service_role;
GRANT ALL ON public.store_webhooks TO service_role;
GRANT ALL ON public.webhook_deliveries TO service_role;

NOTIFY pgrst, 'reload schema';
