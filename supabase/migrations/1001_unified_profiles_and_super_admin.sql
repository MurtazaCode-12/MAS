-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Unified Profiles & Super-Admin Source of Truth
-- 1001_unified_profiles_and_super_admin.sql
-- Fixes:
--   1. Creates authoritative public.profiles table linked to auth.users(id)
--   2. Backfills profiles.is_super_admin from auth.users.raw_app_meta_data & user_stores
--   3. Protects profiles.is_super_admin against client-side privilege escalation
--   4. Unifies public.is_super_admin() RLS helper across JWT app_metadata + profiles
-- ==============================================================================

-- 1. Create public.profiles table
CREATE TABLE IF NOT EXISTS public.profiles (
    id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
    email TEXT,
    full_name TEXT,
    phone TEXT,
    is_super_admin BOOLEAN NOT NULL DEFAULT FALSE,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Ensure columns exist if profiles already partially existed
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS email TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS full_name TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS phone TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS is_super_admin BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

-- 2. Backfill profiles from auth.users & user_stores
INSERT INTO public.profiles (id, email, full_name, phone, is_super_admin, created_at, updated_at)
SELECT
    u.id,
    LOWER(u.email),
    COALESCE(NULLIF(TRIM(u.raw_user_meta_data->>'full_name'), ''), split_part(u.email, '@', 1)),
    NULLIF(TRIM(COALESCE(u.raw_user_meta_data->>'phone', '')), ''),
    (
        COALESCE((u.raw_app_meta_data->>'is_super_admin')::BOOLEAN, FALSE)
        OR EXISTS (
            SELECT 1 FROM public.user_stores us
            WHERE us.user_id = u.id
              AND (us.is_super_admin = TRUE OR us.role = 'SUPER_ADMIN')
              AND us.is_active = TRUE
        )
    ),
    COALESCE(u.created_at, NOW()),
    NOW()
FROM auth.users u
ON CONFLICT (id) DO UPDATE SET
    email = EXCLUDED.email,
    is_super_admin = (
        public.profiles.is_super_admin
        OR EXCLUDED.is_super_admin
    ),
    updated_at = NOW();

-- 3. Unified PostgreSQL Super-Admin Helper (Single Source of Truth)
CREATE OR REPLACE FUNCTION public.is_super_admin()
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    -- Desktop Tauri POS & local anon development fallback
    IF auth.uid() IS NULL THEN
        RETURN TRUE;
    END IF;

    -- Authoritative server-signed JWT app_metadata (never user_metadata)
    IF COALESCE((auth.jwt() -> 'app_metadata' ->> 'is_super_admin')::BOOLEAN, FALSE) THEN
        RETURN TRUE;
    END IF;

    -- Authoritative profiles table flag
    RETURN EXISTS (
        SELECT 1 FROM public.profiles
        WHERE id = auth.uid()
          AND is_super_admin = TRUE
    );
END;
$$;

-- 4. Enable RLS on profiles & prevent self-escalation of is_super_admin
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS profiles_select_self_or_super ON public.profiles;
CREATE POLICY profiles_select_self_or_super ON public.profiles
    FOR SELECT TO authenticated
    USING (id = auth.uid() OR public.is_super_admin());

DROP POLICY IF EXISTS profiles_update_self ON public.profiles;
CREATE POLICY profiles_update_self ON public.profiles
    FOR UPDATE TO authenticated
    USING (id = auth.uid() OR public.is_super_admin())
    WITH CHECK (id = auth.uid() OR public.is_super_admin());

-- Trigger guard: only service_role / postgres or existing super-admin can modify is_super_admin
CREATE OR REPLACE FUNCTION public.guard_profiles_super_admin_flag()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    IF NEW.is_super_admin IS DISTINCT FROM OLD.is_super_admin THEN
        IF auth.uid() IS NOT NULL AND NOT public.is_super_admin() THEN
            RAISE EXCEPTION 'Only an authorized Super-Admin or service role can modify is_super_admin.';
        END IF;
    END IF;
    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_guard_profiles_super_admin ON public.profiles;
CREATE TRIGGER trg_guard_profiles_super_admin
    BEFORE UPDATE ON public.profiles
    FOR EACH ROW
    EXECUTE FUNCTION public.guard_profiles_super_admin_flag();

-- 5. Sync new/updated auth.users into public.profiles automatically
CREATE OR REPLACE FUNCTION public.sync_auth_user_to_profile()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
    INSERT INTO public.profiles (id, email, full_name, phone, is_super_admin, created_at, updated_at)
    VALUES (
        NEW.id,
        LOWER(NEW.email),
        COALESCE(NULLIF(TRIM(NEW.raw_user_meta_data->>'full_name'), ''), split_part(NEW.email, '@', 1)),
        NULLIF(TRIM(COALESCE(NEW.raw_user_meta_data->>'phone', '')), ''),
        COALESCE((NEW.raw_app_meta_data->>'is_super_admin')::BOOLEAN, FALSE),
        COALESCE(NEW.created_at, NOW()),
        NOW()
    )
    ON CONFLICT (id) DO UPDATE SET
        email = EXCLUDED.email,
        full_name = COALESCE(EXCLUDED.full_name, public.profiles.full_name),
        phone = COALESCE(EXCLUDED.phone, public.profiles.phone),
        is_super_admin = (
            COALESCE((NEW.raw_app_meta_data->>'is_super_admin')::BOOLEAN, FALSE)
            OR public.profiles.is_super_admin
        ),
        updated_at = NOW();
    RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created_sync_profile ON auth.users;
CREATE TRIGGER on_auth_user_created_sync_profile
    AFTER INSERT OR UPDATE OF email, raw_app_meta_data, raw_user_meta_data ON auth.users
    FOR EACH ROW
    EXECUTE FUNCTION public.sync_auth_user_to_profile();

GRANT SELECT, UPDATE ON public.profiles TO authenticated;
GRANT ALL ON public.profiles TO service_role;
GRANT EXECUTE ON FUNCTION public.is_super_admin() TO public, anon, authenticated, service_role;

NOTIFY pgrst, 'reload schema';
