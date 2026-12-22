-- ============================================================================
-- Migration 1037: Fix Generated Column balance_due_paise in RPCs & chk_invoices_paid_amount
-- ============================================================================

-- 1. Ensure chk_invoices_paid_amount cleanly allows negative/zero net-return bills with paid_amount_paise = 0
ALTER TABLE public.invoices DROP CONSTRAINT IF EXISTS chk_invoices_paid_amount;
ALTER TABLE public.invoices ADD CONSTRAINT chk_invoices_paid_amount
    CHECK (paid_amount_paise >= 0 AND paid_amount_paise <= GREATEST(0, COALESCE(grand_total_paise, total_paise, 0)));

-- 2. Strip generated column balance_due_paise assignments from UPDATE public.invoices
--    inside update_invoice_atomic, delete_invoice_with_pin_atomic, and save_receipt_voucher_atomic
DO $$
DECLARE
    v_proc RECORD;
    v_def TEXT;
    v_patched TEXT;
BEGIN
    FOR v_proc IN
        SELECT p.oid, p.proname
        FROM pg_proc p
        JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'public'
          AND p.proname IN (
              'create_invoice_atomic',
              'update_invoice_atomic',
              'delete_invoice_with_pin_atomic',
              'save_receipt_voucher_atomic',
              'convert_memo_to_tax_invoice_atomic'
          )
    LOOP
        v_def := pg_get_functiondef(v_proc.oid);
        v_patched := regexp_replace(
            v_def,
            '\mbalance_due_paise\s*=\s*[^,\r\n]+,\s*',
            '',
            'gi'
        );
        IF v_patched IS DISTINCT FROM v_def THEN
            EXECUTE v_patched;
        END IF;
    END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
