import Decimal from 'decimal.js';
import { formatINR as safeFormatINR } from './formatters';

// Configure Decimal precision and rounding mode (ROUND_HALF_UP is standard Indian accounting)
Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

/**
 * Converts a rupee amount (string or number, e.g. "124.50" or 124.5) to integer paise (12450)
 * Uses Decimal to guarantee zero floating point representation errors.
 */
export function toPaise(rupees: string | number | Decimal | null | undefined): number {
  if (rupees === null || rupees === undefined || rupees === '') return 0;
  if (typeof rupees === 'number' && !Number.isFinite(rupees)) return 0;
  try {
    const d = new Decimal(rupees);
    return d.isFinite() ? d.times(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber() : 0;
  } catch {
    return 0;
  }
}

/**
 * Converts rupees input strictly via Decimal.js (ROUND_HALF_UP) into integer paise.
 */
export function rupeesToPaise(input: string | number | Decimal | null | undefined): number {
  if (input === null || input === undefined || input === '') return 0;
  if (typeof input === 'number' && !Number.isFinite(input)) return 0;
  try {
    const d = new Decimal(input);
    return d.isFinite() ? d.mul(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber() : 0;
  } catch {
    return 0;
  }
}

/**
 * Converts integer paise cleanly into a fixed 2-decimal rupee string (e.g., 118900 -> "1189.00").
 */
export function paiseToDecimalString(paise: number | bigint | Decimal | null | undefined): string {
  if (paise === null || paise === undefined) return '0.00';
  try {
    const raw = typeof paise === 'bigint' ? paise.toString() : paise;
    if (typeof raw === 'number' && !Number.isFinite(raw)) return '0.00';
    const d = new Decimal(raw);
    return d.isFinite() ? d.div(100).toFixed(2) : '0.00';
  } catch {
    return '0.00';
  }
}

/**
 * Computes percentage of an integer paise base strictly with Decimal.ROUND_HALF_UP.
 */
export function computePercentagePaise(
  amountPaise: number | null | undefined,
  percentage: number | string | null | undefined
): number {
  const safeAmount = amountPaise ?? 0;
  const safePct = percentage ?? 0;
  if (typeof safeAmount !== 'number' || !Number.isFinite(safeAmount) || safeAmount === 0) return 0;
  try {
    const p = new Decimal(safePct);
    if (!p.isFinite() || p.isZero()) return 0;
    return new Decimal(safeAmount).times(p).dividedBy(100).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
  } catch {
    return 0;
  }
}

/**
 * Intra-state GST split guaranteed zero 1-paisa drift:
 * CGST = ROUND_HALF_UP(taxablePaise * (gstRate / 2) / 100), SGST = CGST, totalTax = CGST + SGST.
 */
export function splitIntraStateGstPaise(taxablePaise: number, gstRate: number): {
  cgstPaise: number;
  sgstPaise: number;
  totalTaxPaise: number;
} {
  if (!Number.isFinite(taxablePaise) || taxablePaise <= 0 || !Number.isFinite(gstRate) || gstRate <= 0) {
    return { cgstPaise: 0, sgstPaise: 0, totalTaxPaise: 0 };
  }
  const halfTax = new Decimal(taxablePaise)
    .mul(gstRate)
    .div(200)
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toNumber();
  return { cgstPaise: halfTax, sgstPaise: halfTax, totalTaxPaise: halfTax * 2 };
}

/**
 * Converts integer paise (e.g. 12450) to exact decimal string in Rupees ("124.50")
 */
export function toRupees(paise: number | bigint | Decimal | null | undefined): string {
  if (paise === null || paise === undefined) return '0.00';
  if (typeof paise === 'number' && !Number.isFinite(paise)) return '0.00';
  try {
    const d = new Decimal(paise.toString());
    return d.isFinite() ? d.dividedBy(100).toFixed(2) : '0.00';
  } catch {
    return '0.00';
  }
}

/**
 * Formats integer paise into Indian currency format (e.g. ₹ 1,24,500.00)
 */
export function formatINR(
  paise: number | bigint | Decimal | null | undefined,
  includeSymbol: boolean = true
): string {
  return safeFormatINR(paise, includeSymbol);
}

export interface ItemCalculationParams {
  quantity: number | string; // e.g. 2 Boxes
  unitRatePaise: number; // e.g. 102000 paise (₹ 1,020.00)
  discountType?: 'PERCENT' | 'FLAT';
  discountValue?: number; // e.g. 5% or 50 rupees
  discountPercent?: number; // e.g. 5%
  discountPaise?: number; // direct fixed discount
  gstRate: number; // e.g. 18.00%
  isInterState?: boolean; // if true -> IGST, else CGST + SGST
}

export interface ItemCalculationResult {
  grossPaise: number;
  discountType: 'PERCENT' | 'FLAT';
  discountValue: number;
  discountPaise: number;
  taxableValuePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalPaise: number;
}

/**
 * Perform exact item pricing calculations according to Indian GST standards.
 * Base value = Qty * Unit Rate
 * Taxable value = Gross - Discount
 * Tax = Taxable * GST%
 * Everything returned in exact integer paise.
 */
export function calculateItemFinancials(params: ItemCalculationParams): ItemCalculationResult {
  const qty = new Decimal(params.quantity || 0);
  const ratePaise = new Decimal(params.unitRatePaise || 0);
  const grossPaise = qty.times(ratePaise).round();

  // Determine discount type and value
  const discType: 'PERCENT' | 'FLAT' = params.discountType || (params.discountPaise && !params.discountPercent ? 'FLAT' : 'PERCENT');
  let discVal = new Decimal(params.discountValue !== undefined ? params.discountValue : (params.discountPercent || 0));

  // Compute discount
  let discountPaise = new Decimal(0);
  if (discType === 'FLAT') {
    if (params.discountValue !== undefined) {
      discountPaise = new Decimal(params.discountValue).times(100).round();
    } else if (params.discountPaise) {
      discountPaise = new Decimal(params.discountPaise);
      discVal = discountPaise.dividedBy(100);
    }
  } else {
    // PERCENT
    if (discVal.greaterThan(0)) {
      const discRate = discVal.dividedBy(100);
      discountPaise = grossPaise.times(discRate).round();
    }
  }

  // Ensure discount doesn't exceed positive gross, and handle negative return rows cleanly
  if (qty.isNegative() || ratePaise.isNegative()) {
    if (discType === 'PERCENT' && discVal.greaterThan(0)) {
      const absGross = grossPaise.abs();
      const absDisc = absGross.times(discVal.dividedBy(100)).round();
      const cappedAbsDisc = absDisc.greaterThan(absGross) ? absGross : absDisc;
      discountPaise = cappedAbsDisc.negated();
    } else {
      discountPaise = new Decimal(0);
    }
  } else if (discountPaise.greaterThan(grossPaise)) {
    discountPaise = grossPaise;
  }

  const taxableValuePaise = grossPaise.minus(discountPaise);

  const gstRateDec = new Decimal(params.gstRate || 0).dividedBy(100);

  let cgstPaise = new Decimal(0);
  let sgstPaise = new Decimal(0);
  let igstPaise = new Decimal(0);

  if (params.isInterState) {
    igstPaise = taxableValuePaise.times(gstRateDec).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  } else {
    // Intrastate: CGST = ROUND_HALF_UP(taxable * (rate / 2) / 100), SGST = CGST
    cgstPaise = taxableValuePaise.times(gstRateDec).dividedBy(2).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
    sgstPaise = cgstPaise;
  }

  const totalPaise = taxableValuePaise.plus(cgstPaise).plus(sgstPaise).plus(igstPaise);

  return {
    grossPaise: grossPaise.toNumber(),
    discountType: discType,
    discountValue: discVal.toNumber(),
    discountPaise: discountPaise.toNumber(),
    taxableValuePaise: taxableValuePaise.toNumber(),
    cgstPaise: cgstPaise.toNumber(),
    sgstPaise: sgstPaise.toNumber(),
    igstPaise: igstPaise.toNumber(),
    totalPaise: totalPaise.toNumber(),
  };
}

/**
 * Calculates bill total and round-off to nearest whole Rupee.
 * In India, commercial retail bills round off to nearest 1 INR (100 paise).
 */
export function calculateBillRoundOff(totalPaise: number): {
  roundedTotalPaise: number;
  roundOffPaise: number;
} {
  const dec = new Decimal(totalPaise);
  // Divide by 100 to get rupees, round to nearest integer, multiply back by 100
  const roundedRupees = dec.dividedBy(100).round();
  const roundedTotalPaise = roundedRupees.times(100).toNumber();
  const roundOffPaise = roundedTotalPaise - totalPaise;

  return {
    roundedTotalPaise,
    roundOffPaise,
  };
}

export interface BillFinancialsParams {
  subtotalPaise: number;
  lineDiscountPaise: number;
  taxablePaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  invoiceDiscountType?: 'PERCENT' | 'FLAT_RUPEES' | 'FLAT';
  invoiceDiscountValue?: number;
  additionalDiscountType?: 'PERCENT' | 'FLAT' | 'FLAT_RUPEES';
  additionalDiscountValue?: number;
  packingChargesPaise?: number;
  handlingChargesPaise?: number;
  freightChargesPaise?: number;
  freightGstRate?: number;
  transportChargesPaise?: number;
  transportGstRate?: number;
  applyFreightTransportGst?: boolean;
  isInterState?: boolean;
  isEstimateMemo?: boolean; // If Estimate/Memo, GST is suppressed
}

export interface BillFinancialsResult {
  invoiceDiscountPaise: number;
  additionalDiscountPaise: number;
  totalSavingsPaise: number;
  effectiveTaxablePaise: number;
  packingChargesPaise: number;
  handlingChargesPaise: number;
  freightChargesPaise: number;
  freightGstPaise: number;
  transportChargesPaise: number;
  transportGstPaise: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalTaxPaise: number;
  grossTotalPaise: number;
  roundedTotalPaise: number;
  roundOffPaise: number;
}

/**
 * Calculates complete multi-line invoice financials including invoice-level discount,
 * packing charges, freight, transport expenses with GST, and mathematical round-off using Decimal.js.
 */
export function calculateBillFinancials(params: BillFinancialsParams): BillFinancialsResult {
  const taxableDec = new Decimal(params.taxablePaise || 0);

  // 1. Compute invoice-level additional discount
  let invDiscountPaise = new Decimal(0);
  const discType = params.additionalDiscountType || params.invoiceDiscountType || 'PERCENT';
  const discVal = new Decimal(
    params.additionalDiscountValue !== undefined ? params.additionalDiscountValue : (params.invoiceDiscountValue || 0)
  );

  if (discType === 'PERCENT' && discVal.greaterThan(0)) {
    invDiscountPaise = taxableDec.times(discVal.dividedBy(100)).round();
  } else if ((discType === 'FLAT' || discType === 'FLAT_RUPEES') && discVal.greaterThan(0)) {
    invDiscountPaise = discVal.times(100).round();
  }

  if (invDiscountPaise.greaterThan(taxableDec)) {
    invDiscountPaise = taxableDec;
  }

  const effectiveTaxable = taxableDec.minus(invDiscountPaise);

  // 2. Additional Charges (Packing, Freight & Transport Expenses)
  const packingPaise = new Decimal(params.packingChargesPaise || 0);
  const handlingPaise = new Decimal(params.handlingChargesPaise || 0);
  const freightPaise = new Decimal(params.freightChargesPaise || 0);
  const transportPaise = new Decimal(params.transportChargesPaise || 0);

  // Freight & Transport GST
  let freightGstPaise = new Decimal(0);
  let transportGstPaise = new Decimal(0);

  if (!params.isEstimateMemo) {
    const fRate = params.applyFreightTransportGst === false ? 0 : (params.freightGstRate !== undefined ? params.freightGstRate : 18);
    const tRate = params.applyFreightTransportGst === false ? 0 : (params.transportGstRate !== undefined ? params.transportGstRate : 18);

    if (fRate > 0 && freightPaise.greaterThan(0)) {
      freightGstPaise = freightPaise.times(new Decimal(fRate).dividedBy(100)).round();
    }
    if (tRate > 0 && transportPaise.greaterThan(0)) {
      transportGstPaise = transportPaise.times(new Decimal(tRate).dividedBy(100)).round();
    }
  }

  const logisticsGstPaise = freightGstPaise.plus(transportGstPaise);

  // 3. Taxes (Suppressed if Estimate Memo)
  let cgstDec = new Decimal(0);
  let sgstDec = new Decimal(0);
  let igstDec = new Decimal(0);

  if (!params.isEstimateMemo) {
    cgstDec = new Decimal(params.cgstPaise || 0);
    sgstDec = new Decimal(params.sgstPaise || 0);
    igstDec = new Decimal(params.igstPaise || 0);

    // If invoice discount applies, scale down GST proportionally
    if (invDiscountPaise.greaterThan(0) && taxableDec.greaterThan(0)) {
      const scale = effectiveTaxable.dividedBy(taxableDec);
      cgstDec = cgstDec.times(scale).round();
      sgstDec = sgstDec.times(scale).round();
      igstDec = igstDec.times(scale).round();
    }

    // Add freight & transport GST
    if (logisticsGstPaise.greaterThan(0)) {
      if (params.isInterState) {
        igstDec = igstDec.plus(logisticsGstPaise);
      } else {
        const halfLogisticsGst = logisticsGstPaise.dividedBy(2).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
        cgstDec = cgstDec.plus(halfLogisticsGst);
        sgstDec = sgstDec.plus(halfLogisticsGst);
      }
    }
  }

  const totalTax = cgstDec.plus(sgstDec).plus(igstDec);
  const gross = effectiveTaxable
    .plus(packingPaise)
    .plus(handlingPaise)
    .plus(freightPaise)
    .plus(transportPaise)
    .plus(totalTax);

  const { roundedTotalPaise, roundOffPaise } = calculateBillRoundOff(gross.toNumber());

  const totalSavingsPaise = new Decimal(params.lineDiscountPaise || 0).plus(invDiscountPaise).toNumber();

  return {
    invoiceDiscountPaise: invDiscountPaise.toNumber(),
    additionalDiscountPaise: invDiscountPaise.toNumber(),
    totalSavingsPaise,
    effectiveTaxablePaise: effectiveTaxable.toNumber(),
    packingChargesPaise: packingPaise.toNumber(),
    handlingChargesPaise: handlingPaise.toNumber(),
    freightChargesPaise: freightPaise.toNumber(),
    freightGstPaise: freightGstPaise.toNumber(),
    transportChargesPaise: transportPaise.toNumber(),
    transportGstPaise: transportGstPaise.toNumber(),
    cgstPaise: cgstDec.toNumber(),
    sgstPaise: sgstDec.toNumber(),
    igstPaise: igstDec.toNumber(),
    totalTaxPaise: totalTax.toNumber(),
    grossTotalPaise: gross.toNumber(),
    roundedTotalPaise,
    roundOffPaise,
  };
}
