import Decimal from 'decimal.js';

export interface ProfileConfig {
  enable_b2b_documents: boolean;
  enable_advanced_tax_invoice: boolean;
  enable_extended_pricing: boolean;
  show_mrp_discount_in_items: boolean;
}

export const DEFAULT_PROFILE_CONFIG: ProfileConfig = {
  enable_b2b_documents: false,
  enable_advanced_tax_invoice: false,
  enable_extended_pricing: false,
  show_mrp_discount_in_items: false,
};

export function normalizeProfileConfig(raw: unknown): ProfileConfig {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_PROFILE_CONFIG };
  }
  const obj = raw as Record<string, unknown>;
  return {
    enable_b2b_documents: obj.enable_b2b_documents === true,
    enable_advanced_tax_invoice: obj.enable_advanced_tax_invoice === true,
    enable_extended_pricing: obj.enable_extended_pricing === true,
    show_mrp_discount_in_items: obj.show_mrp_discount_in_items === true,
  };
}

export interface FreightGstBreakup {
  freightGstPercent: number;
  freightGstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
}

/**
 * Computes exact integer paise Freight GST using Decimal.ROUND_HALF_UP
 * and splits cleanly into CGST+SGST (intra-state) or IGST (inter-state).
 */
export function computeFreightGstBreakupPaise(
  freightPaise: number,
  freightGstPercent: number,
  isInterstate: boolean
): FreightGstBreakup {
  const cleanFreight = Math.max(0, Math.round(Number(freightPaise || 0)));
  const cleanRate = Math.max(0, Number(freightGstPercent || 0));
  if (cleanFreight <= 0 || cleanRate <= 0 || !Number.isFinite(cleanRate)) {
    return {
      freightGstPercent: cleanRate > 0 && Number.isFinite(cleanRate) ? cleanRate : 0,
      freightGstPaise: 0,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: 0,
    };
  }

  if (isInterstate) {
    const igst = new Decimal(cleanFreight)
      .mul(cleanRate)
      .div(100)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
      .toNumber();
    return {
      freightGstPercent: cleanRate,
      freightGstPaise: igst,
      cgstPaise: 0,
      sgstPaise: 0,
      igstPaise: igst,
    };
  }

  const half = new Decimal(cleanFreight)
    .mul(cleanRate)
    .div(200)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toNumber();
  return {
    freightGstPercent: cleanRate,
    freightGstPaise: half * 2,
    cgstPaise: half,
    sgstPaise: half,
    igstPaise: 0,
  };
}
