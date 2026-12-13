-- Migration 1021: Private Supabase Storage Bucket (`shared-bills`) + Strict Tenant RLS
-- Ensures PDF bills/statements shared via WhatsApp are stored privately (public = false),
-- isolated strictly per store_id prefix, and accessible only via 30-day signed URLs.

-- 1. Create / enforce PRIVATE `shared-bills` bucket (10 MB max, application/pdf only)
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
    'shared-bills',
    'shared-bills',
    FALSE,
    10485760,
    ARRAY['application/pdf']
)
ON CONFLICT (id) DO UPDATE SET
    public = FALSE,
    file_size_limit = 10485760,
    allowed_mime_types = ARRAY['application/pdf'];

-- 2. Immutable safe UUID folder extractor (never throws 22P02 on malformed paths)
CREATE OR REPLACE FUNCTION public.extract_shared_bills_store_id(p_object_name TEXT)
RETURNS UUID
LANGUAGE sql
IMMUTABLE
AS $function$
    SELECT CASE
        WHEN COALESCE((storage.foldername(p_object_name))[1], '') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN ((storage.foldername(p_object_name))[1])::UUID
        ELSE NULL
    END;
$function$;

REVOKE ALL ON FUNCTION public.extract_shared_bills_store_id(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.extract_shared_bills_store_id(TEXT) TO authenticated;

-- 3. Drop old policy versions idempotently and enforce tenant-scoped RLS on storage.objects
DROP POLICY IF EXISTS "shared_bills_select_policy" ON storage.objects;
DROP POLICY IF EXISTS "shared_bills_insert_policy" ON storage.objects;
DROP POLICY IF EXISTS "shared_bills_update_policy" ON storage.objects;

-- SELECT: Required for createSignedUrl and authenticated download; allows active store members
-- (blocks SUSPENDED / REVOKED stores and unrelated tenants via public.is_store_accessible)
CREATE POLICY "shared_bills_select_policy"
ON storage.objects
FOR SELECT
TO authenticated
USING (
    bucket_id = 'shared-bills'
    AND public.extract_shared_bills_store_id(name) IS NOT NULL
    AND public.is_store_accessible(public.extract_shared_bills_store_id(name))
);

-- INSERT: Strictly scoped to `${store_id}/...`, blocks SUSPENDED/REVOKED stores AND Read-Only Support Mode
CREATE POLICY "shared_bills_insert_policy"
ON storage.objects
FOR INSERT
TO authenticated
WITH CHECK (
    bucket_id = 'shared-bills'
    AND public.extract_shared_bills_store_id(name) IS NOT NULL
    AND public.is_store_accessible(public.extract_shared_bills_store_id(name))
    AND NOT public.has_active_readonly_support_session(public.extract_shared_bills_store_id(name))
);

-- UPDATE: Required for Supabase Storage upload({ upsert: true }); strictly tenant- & write-guarded
CREATE POLICY "shared_bills_update_policy"
ON storage.objects
FOR UPDATE
TO authenticated
USING (
    bucket_id = 'shared-bills'
    AND public.extract_shared_bills_store_id(name) IS NOT NULL
    AND public.is_store_accessible(public.extract_shared_bills_store_id(name))
    AND NOT public.has_active_readonly_support_session(public.extract_shared_bills_store_id(name))
)
WITH CHECK (
    bucket_id = 'shared-bills'
    AND public.extract_shared_bills_store_id(name) IS NOT NULL
    AND public.is_store_accessible(public.extract_shared_bills_store_id(name))
    AND NOT public.has_active_readonly_support_session(public.extract_shared_bills_store_id(name))
);

NOTIFY pgrst, 'reload schema';
