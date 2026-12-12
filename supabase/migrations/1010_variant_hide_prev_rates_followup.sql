-- ==============================================================================
-- MAS (Mcodes Accounting Software) - Migration 1010
-- 1010_variant_hide_prev_rates_followup.sql
--
-- Covers:
--   1. Per-Variant Soft Visibility (is_hidden BOOLEAN NOT NULL DEFAULT FALSE)
--      on product_variants & product_sizes (non-destructive: preserves
--      invoice_items, stock_movements, and Tally 01_Masters.xml).
--   2. Fast Customer Previous-Rate RPC (get_party_last_rates)
--      returning last billed unit rate per (product_id, size_id/variant_id)
--      strictly scoped to PAKKA_GST vs KACCHA_ESTIMATE & non-voided invoices.
--   3. Follow-Up Tracking Columns (last_followup_at, last_followup_channel,
--      last_followup_note) on invoices & parties + party_followups audit log
--      table + atomic RPC record_followup_sent_atomic.
-- ==============================================================================

-- ------------------------------------------------------------------------------
-- 1. PER-VARIANT SOFT VISIBILITY (is_hidden)
-- ------------------------------------------------------------------------------
ALTER TABLE public.product_variants
    ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT FALSE;

ALTER TABLE public.product_sizes
    ADD COLUMN IF NOT EXISTS is_hidden BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_product_variants_store_visible
    ON public.product_variants(store_id, product_id)
    WHERE is_hidden = FALSE AND is_active = TRUE;

CREATE INDEX IF NOT EXISTS idx_product_sizes_store_visible
    ON public.product_sizes(store_id, product_id)
    WHERE is_hidden = FALSE AND is_active = TRUE;

-- ------------------------------------------------------------------------------
-- 2. FAST CUSTOMER PREVIOUS-RATE RPC (get_party_last_rates)
-- ------------------------------------------------------------------------------
CREATE INDEX IF NOT EXISTS idx_invoices_store_party_type_date
    ON public.invoices(store_id, party_id, invoice_type, invoice_date DESC, created_at DESC)
    WHERE status = 'ACTIVE' AND voided_at IS NULL;

DROP FUNCTION IF EXISTS public.get_party_last_rates(UUID, UUID, TEXT);

CREATE OR REPLACE FUNCTION public.get_party_last_rates(
    p_store_id UUID,
    p_party_id UUID,
    p_invoice_type TEXT DEFAULT 'PAKKA_GST'
)
RETURNS TABLE (
    product_id UUID,
    size_id UUID,
    variant_id UUID,
    rate_paise BIGINT,
    invoice_date DATE,
    invoice_number TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_type TEXT;
BEGIN
    IF p_store_id IS NULL OR p_party_id IS NULL THEN
        RETURN;
    END IF;

    PERFORM public.assert_store_access(p_store_id, NULL, NULL, FALSE);

    v_type := CASE
        WHEN UPPER(COALESCE(p_invoice_type, '')) = 'PAKKA_GST' THEN 'PAKKA_GST'
        ELSE 'KACCHA_ESTIMATE'
    END;

    RETURN QUERY
    SELECT DISTINCT ON (ii.product_id, COALESCE(ii.size_id, ii.variant_id))
        ii.product_id,
        ii.size_id,
        ii.variant_id,
        COALESCE(ii.unit_rate_paise, 0)::BIGINT AS rate_paise,
        i.invoice_date,
        i.invoice_number::TEXT
    FROM public.invoice_items ii
    INNER JOIN public.invoices i ON i.id = ii.invoice_id
    WHERE i.store_id = p_store_id
      AND i.party_id = p_party_id
      AND i.invoice_type = v_type
      AND UPPER(COALESCE(i.status, 'ACTIVE')) = 'ACTIVE'
      AND i.voided_at IS NULL
    ORDER BY
        ii.product_id,
        COALESCE(ii.size_id, ii.variant_id),
        i.invoice_date DESC,
        i.created_at DESC;
END;
$$;

REVOKE ALL ON FUNCTION public.get_party_last_rates(UUID, UUID, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.get_party_last_rates(UUID, UUID, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_party_last_rates(UUID, UUID, TEXT) TO service_role;

-- ------------------------------------------------------------------------------
-- 3. PAYMENT FOLLOW-UP TRACKING COLUMNS, LOG TABLE & ATOMIC RPC
-- ------------------------------------------------------------------------------
ALTER TABLE public.invoices
    ADD COLUMN IF NOT EXISTS last_followup_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_followup_channel TEXT,
    ADD COLUMN IF NOT EXISTS last_followup_note TEXT;

ALTER TABLE public.parties
    ADD COLUMN IF NOT EXISTS last_followup_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS last_followup_channel TEXT,
    ADD COLUMN IF NOT EXISTS last_followup_note TEXT;

DO $$
BEGIN
    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'invoices_last_followup_channel_check'
          AND conrelid = 'public.invoices'::regclass
    ) THEN
        ALTER TABLE public.invoices
            ADD CONSTRAINT invoices_last_followup_channel_check
            CHECK (last_followup_channel IS NULL OR last_followup_channel IN ('WHATSAPP', 'EMAIL'));
    END IF;

    IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
        WHERE conname = 'parties_last_followup_channel_check'
          AND conrelid = 'public.parties'::regclass
    ) THEN
        ALTER TABLE public.parties
            ADD CONSTRAINT parties_last_followup_channel_check
            CHECK (last_followup_channel IS NULL OR last_followup_channel IN ('WHATSAPP', 'EMAIL'));
    END IF;
END $$;

CREATE TABLE IF NOT EXISTS public.party_followups (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    store_id UUID NOT NULL REFERENCES public.stores(id) ON DELETE CASCADE,
    party_id UUID NOT NULL REFERENCES public.parties(id) ON DELETE CASCADE,
    invoice_ids UUID[] NOT NULL DEFAULT ARRAY[]::UUID[],
    channel TEXT NOT NULL CHECK (channel IN ('WHATSAPP', 'EMAIL')),
    note TEXT,
    created_by UUID REFERENCES auth.users(id),
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_party_followups_store_party
    ON public.party_followups(store_id, party_id, created_at DESC);

ALTER TABLE public.party_followups ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "Store access for party_followups" ON public.party_followups;
CREATE POLICY "Store access for party_followups" ON public.party_followups
    FOR SELECT
    USING (public.is_store_accessible(store_id));

DROP FUNCTION IF EXISTS public.record_followup_sent_atomic(UUID, UUID, UUID[], TEXT, TEXT);

CREATE OR REPLACE FUNCTION public.record_followup_sent_atomic(
    p_store_id UUID,
    p_party_id UUID,
    p_invoice_ids UUID[] DEFAULT ARRAY[]::UUID[],
    p_channel TEXT DEFAULT 'WHATSAPP',
    p_note TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
    v_uid UUID := auth.uid();
    v_channel TEXT;
    v_note TEXT;
    v_now TIMESTAMPTZ := NOW();
    v_party_name TEXT;
    v_updated_invoices INT := 0;
    v_followup_id UUID;
BEGIN
    IF p_store_id IS NULL OR p_party_id IS NULL THEN
        RAISE EXCEPTION 'store_id and party_id are required.';
    END IF;

    PERFORM public.assert_store_access(p_store_id, NULL, NULL, TRUE);

    v_channel := UPPER(TRIM(COALESCE(p_channel, '')));
    IF v_channel NOT IN ('WHATSAPP', 'EMAIL') THEN
        RAISE EXCEPTION 'Invalid follow-up channel %. Must be WHATSAPP or EMAIL.', v_channel;
    END IF;

    v_note := NULLIF(TRIM(COALESCE(p_note, '')), '');

    SELECT name INTO v_party_name
    FROM public.parties
    WHERE id = p_party_id AND store_id = p_store_id
    FOR UPDATE;

    IF NOT FOUND THEN
        RAISE EXCEPTION 'Party % not found in store %.', p_party_id, p_store_id;
    END IF;

    UPDATE public.parties
    SET last_followup_at = v_now,
        last_followup_channel = v_channel,
        last_followup_note = COALESCE(v_note, last_followup_note),
        updated_at = v_now
    WHERE id = p_party_id
      AND store_id = p_store_id;

    IF p_invoice_ids IS NOT NULL AND COALESCE(array_length(p_invoice_ids, 1), 0) > 0 THEN
        UPDATE public.invoices
        SET last_followup_at = v_now,
            last_followup_channel = v_channel,
            last_followup_note = COALESCE(v_note, last_followup_note),
            updated_at = v_now
        WHERE store_id = p_store_id
          AND party_id = p_party_id
          AND id = ANY(p_invoice_ids);

        GET DIAGNOSTICS v_updated_invoices = ROW_COUNT;
    END IF;

    INSERT INTO public.party_followups (
        store_id, party_id, invoice_ids, channel, note, created_by, created_at
    ) VALUES (
        p_store_id,
        p_party_id,
        COALESCE(p_invoice_ids, ARRAY[]::UUID[]),
        v_channel,
        v_note,
        v_uid,
        v_now
    )
    RETURNING id INTO v_followup_id;

    INSERT INTO public.audit_logs (
        store_id, user_id, entity_name, entity_id, table_name, record_id,
        action, new_state, timestamp, created_at
    ) VALUES (
        p_store_id,
        v_uid,
        'parties',
        p_party_id::TEXT,
        'party_followups',
        v_followup_id::TEXT,
        'PAYMENT_FOLLOWUP_SENT',
        jsonb_build_object(
            'party_id', p_party_id,
            'party_name', v_party_name,
            'channel', v_channel,
            'invoice_ids', COALESCE(p_invoice_ids, ARRAY[]::UUID[]),
            'updated_invoices', v_updated_invoices,
            'note', v_note,
            'followup_at', v_now
        ),
        v_now,
        v_now
    );

    RETURN jsonb_build_object(
        'ok', TRUE,
        'followup_id', v_followup_id,
        'followup_at', v_now,
        'channel', v_channel,
        'updated_invoices', v_updated_invoices
    );
END;
$$;

REVOKE ALL ON FUNCTION public.record_followup_sent_atomic(UUID, UUID, UUID[], TEXT, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.record_followup_sent_atomic(UUID, UUID, UUID[], TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.record_followup_sent_atomic(UUID, UUID, UUID[], TEXT, TEXT) TO service_role;

NOTIFY pgrst, 'reload schema';
