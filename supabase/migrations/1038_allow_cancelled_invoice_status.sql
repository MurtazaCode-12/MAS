-- ============================================================================
-- Migration 1038: Allow 'CANCELLED' alongside 'ACTIVE' and 'VOIDED' in invoices_status_check
-- ============================================================================

ALTER TABLE public.invoices DROP CONSTRAINT IF EXISTS invoices_status_check;
ALTER TABLE public.invoices ADD CONSTRAINT invoices_status_check
    CHECK ((status)::text = ANY ((ARRAY['ACTIVE'::character varying, 'VOIDED'::character varying, 'CANCELLED'::character varying])::text[]));

NOTIFY pgrst, 'reload schema';
