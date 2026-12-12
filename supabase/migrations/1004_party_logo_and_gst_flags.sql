-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Migration 1004
-- 1004_party_logo_and_gst_flags.sql
--
-- Adds Party Logo Data URL (<40 KB WebP budget enforced by <=65,000 octet check),
-- E-Invoice applicability flag, and GST Status column cleanly.
-- ==============================================================================

ALTER TABLE public.parties
    ADD COLUMN IF NOT EXISTS logo_url TEXT DEFAULT NULL,
    ADD COLUMN IF NOT EXISTS einvoice_enabled BOOLEAN DEFAULT FALSE,
    ADD COLUMN IF NOT EXISTS gst_status TEXT DEFAULT NULL;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1
        FROM pg_constraint
        WHERE conrelid = 'public.parties'::regclass
          AND conname = 'chk_parties_logo_url_size'
    ) THEN
        ALTER TABLE public.parties
            ADD CONSTRAINT chk_parties_logo_url_size
            CHECK (logo_url IS NULL OR octet_length(logo_url) <= 65000);
    END IF;
END $$;

NOTIFY pgrst, 'reload schema';
