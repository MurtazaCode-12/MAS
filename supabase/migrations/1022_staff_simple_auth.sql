-- ==============================================================================
-- MAS (Mcodes Accounting Software) — Staff Simple Auth (Username + 4-Digit PIN)
-- Migration: 1022_staff_simple_auth.sql
--
-- Scope:
--   1. Adds `username` and `auth_mode` ('STANDARD' | 'STAFF_SIMPLE') to `public.profiles`
--   2. Adds case-insensitive unique index on `LOWER(username)` (partial, non-null)
--   3. Protects `auth_mode` / `username` from client-side self-escalation via trigger
--   4. Creates `public.resolve_login_identity(p_identifier TEXT)` RPC (anon + authenticated)
--   5. Upgrades `public.get_store_team_members(p_store_id UUID)` to include `username` & `auth_mode`
-- ==============================================================================

-- 1. Extend public.profiles idempotently
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS username TEXT;
ALTER TABLE public.profiles ADD COLUMN IF NOT EXISTS auth_mode TEXT NOT NULL DEFAULT 'STANDARD';

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conname = 'chk_profiles_auth_mode'
          AND conrelid = 'public.profiles'::regclass
    ) THEN
        ALTER TABLE public.profiles
            ADD CONSTRAINT chk_profiles_auth_mode
            CHECK (auth_mode IN ('STANDARD', 'STAFF_SIMPLE'));
    END IF;
END $$;

-- 2. Unique case-insensitive username index
CREATE UNIQUE INDEX IF NOT EXISTS idx_profiles_username_lower
    ON public.profiles (LOWER(username))
    WHERE username IS NOT NULL;

-- 3. Extend profile update guard so regular users cannot self-change `auth_mode` or `username`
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

    IF (NEW.auth_mode IS DISTINCT FROM OLD.auth_mode OR NEW.username IS DISTINCT FROM OLD.username) THEN
        IF auth.uid() IS NOT NULL AND NOT public.is_super_admin() THEN
            RAISE EXCEPTION 'Only an authorized administrator or service role can change username or auth_mode.';
        END IF;
    END IF;

    NEW.updated_at := NOW();
    RETURN NEW;
END;
$$;

-- 4. Login resolver RPC (Username or Email -> email + auth_mode)
CREATE OR REPLACE FUNCTION public.resolve_login_identity(p_identifier TEXT)
RETURNS TABLE(
    email TEXT,
    auth_mode TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_ident TEXT := LOWER(TRIM(COALESCE(p_identifier, '')));
BEGIN
    IF v_ident = '' THEN
        RETURN;
    END IF;

    IF POSITION('@' IN v_ident) > 0 THEN
        RETURN QUERY
        SELECT
            v_ident::TEXT AS email,
            COALESCE(
                (
                    SELECT p.auth_mode
                    FROM public.profiles p
                    WHERE LOWER(p.email) = v_ident
                    LIMIT 1
                ),
                'STANDARD'
            )::TEXT AS auth_mode;
        RETURN;
    END IF;

    RETURN QUERY
    SELECT
        LOWER(COALESCE(NULLIF(TRIM(p.email), ''), NULLIF(TRIM(au.email), '')))::TEXT AS email,
        COALESCE(p.auth_mode, 'STANDARD')::TEXT AS auth_mode
    FROM public.profiles p
    LEFT JOIN auth.users au ON au.id = p.id
    WHERE p.username IS NOT NULL
      AND LOWER(p.username) = v_ident
      AND COALESCE(NULLIF(TRIM(p.email), ''), NULLIF(TRIM(au.email), '')) IS NOT NULL
    LIMIT 1;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_login_identity(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.resolve_login_identity(TEXT) TO anon, authenticated;

-- 5. Update get_store_team_members(p_store_id) to expose username and auth_mode
DROP FUNCTION IF EXISTS public.get_store_team_members(UUID);

CREATE OR REPLACE FUNCTION public.get_store_team_members(p_store_id UUID)
RETURNS TABLE(
    id UUID,
    user_id UUID,
    store_id UUID,
    role TEXT,
    is_active BOOLEAN,
    member_status TEXT,
    permissions_json JSONB,
    invited_by UUID,
    created_at TIMESTAMPTZ,
    updated_at TIMESTAMPTZ,
    full_name TEXT,
    email TEXT,
    phone TEXT,
    username TEXT,
    auth_mode TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $function$
BEGIN
    PERFORM public.assert_store_access(p_store_id, NULL, NULL, FALSE);

    IF NOT (
        public.is_store_admin(p_store_id)
        OR public.has_active_readonly_support_session(p_store_id)
    ) THEN
        RAISE EXCEPTION 'FORBIDDEN: Only Store Owner or Company Admin can view team members.';
    END IF;

    RETURN QUERY
    SELECT
        us.id,
        us.user_id,
        us.store_id,
        us.role::TEXT,
        COALESCE(us.is_active, TRUE) AS is_active,
        COALESCE(us.member_status, CASE WHEN COALESCE(us.is_active, TRUE) THEN 'ACTIVE' ELSE 'SUSPENDED' END)::TEXT AS member_status,
        COALESCE(us.permissions_json, '{}'::jsonb) AS permissions_json,
        us.invited_by,
        us.created_at,
        us.updated_at,
        COALESCE(
            NULLIF(TRIM(p.full_name), ''),
            NULLIF(TRIM(sm.name), ''),
            NULLIF(TRIM(au.raw_user_meta_data ->> 'full_name'), ''),
            SPLIT_PART(COALESCE(au.email, p.email, ''), '@', 1),
            'Team Member'
        )::TEXT AS full_name,
        COALESCE(NULLIF(TRIM(au.email), ''), NULLIF(TRIM(p.email), ''), NULLIF(TRIM(sm.email), ''), us.user_id::TEXT)::TEXT AS email,
        COALESCE(NULLIF(TRIM(p.phone), ''), NULLIF(TRIM(sm.phone), ''), '')::TEXT AS phone,
        NULLIF(TRIM(p.username), '')::TEXT AS username,
        COALESCE(p.auth_mode, 'STANDARD')::TEXT AS auth_mode
    FROM public.user_stores us
    LEFT JOIN public.profiles p ON p.id = us.user_id
    LEFT JOIN auth.users au ON au.id = us.user_id
    LEFT JOIN LATERAL (
        SELECT s.name, s.email, s.phone
        FROM public.staff_members s
        WHERE s.store_id = p_store_id
          AND (s.user_id = us.user_id OR (au.email IS NOT NULL AND LOWER(s.email) = LOWER(au.email)))
        ORDER BY s.created_at DESC
        LIMIT 1
    ) sm ON TRUE
    WHERE us.store_id = p_store_id
    ORDER BY
        CASE WHEN us.role = 'OWNER' THEN 0 WHEN us.role = 'COMPANY_ADMIN' THEN 1 ELSE 2 END,
        us.created_at ASC;
END;
$function$;

REVOKE ALL ON FUNCTION public.get_store_team_members(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_store_team_members(UUID) TO authenticated;

NOTIFY pgrst, 'reload schema';
