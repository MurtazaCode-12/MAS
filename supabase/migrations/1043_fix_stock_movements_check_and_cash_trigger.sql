-- Migration 1043: Fix stock_movements_movement_type_check (allow RETURN_IN, ADJUSTMENT_IN, etc.)
-- and harden public.parties CASH protection trigger so normal parties never hit false rename errors.

-- 1. Align stock_movements_movement_type_check with all canonical RPC & client movement types
ALTER TABLE public.stock_movements
  DROP CONSTRAINT IF EXISTS stock_movements_movement_type_check;

ALTER TABLE public.stock_movements
  ADD CONSTRAINT stock_movements_movement_type_check
  CHECK (
    (movement_type)::text = ANY (
      ARRAY[
        'OUTWARD_SALE'::character varying,
        'INWARD_PURCHASE'::character varying,
        'SALES_RETURN'::character varying,
        'RETURN_IN'::character varying,
        'PURCHASE_RETURN'::character varying,
        'VOID_RETURN'::character varying,
        'TRANSFER_IN'::character varying,
        'TRANSFER_OUT'::character varying,
        'GODOWN_TRANSFER'::character varying,
        'TRANSFER'::character varying,
        'ADJUSTMENT_ADD'::character varying,
        'ADJUSTMENT_SUB'::character varying,
        'ADJUSTMENT_IN'::character varying,
        'OPENING_STOCK'::character varying
      ]::text[]
    )
  );

-- 2. Repair any non-CASH row that accidentally has is_system_cash = TRUE
UPDATE public.parties
SET is_system_cash = FALSE
WHERE is_system_cash = TRUE
  AND UPPER(BTRIM(COALESCE(name, ''))) <> 'CASH';

-- 3. Replace party CASH guard with one clean BEFORE UPDATE OR DELETE trigger
DROP TRIGGER IF EXISTS protect_system_cash_party ON public.parties;
DROP TRIGGER IF EXISTS trg_protect_system_cash_party ON public.parties;

CREATE OR REPLACE FUNCTION public.trg_protect_system_cash_party()
RETURNS TRIGGER
LANGUAGE plpgsql
AS $$
DECLARE
  v_old_is_cash BOOLEAN;
BEGIN
  v_old_is_cash := COALESCE(OLD.is_system_cash, FALSE) = TRUE
                   OR UPPER(BTRIM(COALESCE(OLD.name, ''))) = 'CASH';

  IF TG_OP = 'DELETE' THEN
    IF v_old_is_cash THEN
      RAISE EXCEPTION 'Built-in CASH party cannot be deleted.';
    END IF;
    RETURN OLD;
  END IF;

  IF TG_OP = 'UPDATE' AND v_old_is_cash THEN
    IF NEW.deleted_at IS NOT NULL OR COALESCE(NEW.is_system_cash, FALSE) IS DISTINCT FROM TRUE THEN
      RAISE EXCEPTION 'Built-in CASH party cannot be deleted.';
    END IF;
    IF UPPER(BTRIM(COALESCE(NEW.name, ''))) <> 'CASH' THEN
      RAISE EXCEPTION 'Built-in CASH party cannot be renamed.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

CREATE TRIGGER protect_system_cash_party
  BEFORE UPDATE OR DELETE ON public.parties
  FOR EACH ROW
  EXECUTE FUNCTION public.trg_protect_system_cash_party();

NOTIFY pgrst, 'reload schema';
