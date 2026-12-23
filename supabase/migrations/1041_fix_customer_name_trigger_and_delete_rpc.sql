-- ============================================================================
-- MIGRATION 1041:
-- 1. Drop broken trg_sync_party_name_to_invoices (public.invoices uses party_id
--    -> parties.name and has no customer_name column)
-- 2. Fix delete_invoice_with_pin_atomic (remove v_inv.customer_name reference)
-- ============================================================================

DROP TRIGGER IF EXISTS sync_party_name_to_invoices ON public.parties;
DROP FUNCTION IF EXISTS public.trg_sync_party_name_to_invoices();

DO $$
DECLARE
    v_oid OID;
    v_def TEXT;
    v_patched TEXT;
BEGIN
    SELECT p.oid INTO v_oid
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname = 'delete_invoice_with_pin_atomic'
    LIMIT 1;

    IF v_oid IS NOT NULL THEN
        v_def := pg_get_functiondef(v_oid);
        v_patched := replace(
            v_def,
            'v_party_name := COALESCE(NULLIF(BTRIM(v_party_name), ''''), NULLIF(BTRIM(v_inv.customer_name), ''''), ''Customer'');',
            'v_party_name := COALESCE(NULLIF(BTRIM(v_party_name), ''''), ''Customer'');'
        );
        IF v_patched IS DISTINCT FROM v_def THEN
            EXECUTE v_patched;
        END IF;
    END IF;
END $$;

NOTIFY pgrst, 'reload schema';
