import Decimal from 'decimal.js';

// Configure Decimal precision and rounding mode (ROUND_HALF_UP is standard Indian statutory accounting)
Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

/**
 * Parses a live keystroke numeric string safely without NaN glitches.
 * Intermediate tokens like "", "-", ".", or "-." evaluate cleanly as 0.
 */
export function parseLiveNumericInput(raw: string | number | null | undefined): number {
  if (typeof raw === 'number') return Number.isFinite(raw) ? raw : 0;
  const trimmed = String(raw ?? '').trim();
  if (!trimmed || trimmed === '-' || trimmed === '.' || trimmed === '-.') return 0;
  try {
    const d = new Decimal(trimmed);
    const n = d.toNumber();
    return Number.isFinite(n) ? n : 0;
  } catch {
    return 0;
  }
}

export type DocumentClass = 'PAKKA_GST' | 'KACCHA_ESTIMATE' | 'SALES_ORDER' | 'DELIVERY_CHALLAN';
export type LedgerBook = 'TAX' | 'MEMO';

export interface LineItemPricingInput {
  productId: string;
  sizeId?: string;
  variantId?: string;
  productName: string;
  sku: string;
  hsnCode?: string;
  uomId: string;
  uomCode: string;
  quantity: number | string;
  unitRatePaise: number;
  discountType?: 'PERCENT' | 'FLAT';
  discountValue?: number;
  gstRate: number;
  isRateManuallyEdited?: boolean;
}

export interface CalculatedLineItem {
  productId: string;
  sizeId?: string;
  variantId?: string;
  productName: string;
  sku: string;
  hsnCode: string;
  uomId: string;
  uomCode: string;
  quantity: number;
  unitRatePaise: number;
  grossPaise: number;
  discountType: 'PERCENT' | 'FLAT';
  discountValue: number;
  discountPaise: number;
  lineNetPaise: number;
  allocatedBillDiscountPaise: number;
  taxableValuePaise: number;
  gstRate: number;
  cgstPaise: number;
  sgstPaise: number;
  igstPaise: number;
  totalTaxPaise: number;
  totalPaise: number;
  isRateManuallyEdited: boolean;
}

export interface BillCalculationOptions {
  documentType: DocumentClass;
  items: LineItemPricingInput[];
  overallDiscountType?: 'PERCENT' | 'FLAT' | 'FLAT_RUPEES';
  overallDiscountValue?: number;
  packingChargesPaise?: number;
  handlingChargesPaise?: number;
  freightChargesPaise?: number;
  freightGstRate?: number;
  transportChargesPaise?: number;
  transportGstRate?: number;
  applyFreightTransportGst?: boolean;
  isInterState?: boolean;
  placeOfSupply?: string;
  applyRoundOff?: boolean;
}

export interface BillCalculationSummary {
  documentType: DocumentClass;
  ledgerBook: LedgerBook;
  items: CalculatedLineItem[];
  itemsCount: number;
  totalQuantity: number;
  grossItemsSubtotalPaise: number;
  totalLineDiscountPaise: number;
  itemsNetSubtotalPaise: number;
  overallDiscountPaise: number;
  totalSavingsPaise: number;
  taxableValuePaise: number;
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
  grossPayablePaise: number;
  roundedTotalPaise: number;
  roundOffPaise: number;
}

/**
 * Returns Indian Financial Year string (April 1 to March 31)
 * Example: 2026-11-24 -> '26-27'; 2027-02-15 -> '26-27'; 2027-04-01 -> '27-28'
 */
export function getIndianFinancialYear(dateInput?: Date | string): string {
  const d = dateInput ? new Date(dateInput) : new Date();
  const year = d.getFullYear();
  const month = d.getMonth() + 1; // 1-12

  let startYY: number;
  let endYY: number;

  if (month >= 4) {
    startYY = year % 100;
    endYY = (year + 1) % 100;
  } else {
    startYY = (year - 1) % 100;
    endYY = year % 100;
  }

  const s = startYY.toString().padStart(2, '0');
  const e = endYY.toString().padStart(2, '0');
  return `${s}-${e}`;
}

/**
 * Generates canonical document number preview (e.g. INV/26-27/0001 or EST/26-27/0001)
 */
export function generateVoucherNumberPreview(
  docType: DocumentClass,
  sequenceNum: number = 1,
  dateInput?: Date | string
): string {
  if (docType === 'KACCHA_ESTIMATE') {
    const seq = Number.isFinite(sequenceNum) && sequenceNum > 0 ? Math.floor(sequenceNum) : 1;
    return `${seq}`;
  }
  const fy = getIndianFinancialYear(dateInput);
  const prefix = docType === 'PAKKA_GST' ? 'INV' : docType === 'SALES_ORDER' ? 'SO' : 'DC';
  const padded = sequenceNum.toString().padStart(4, '0');
  return `${prefix}/${fy}/${padded}`;
}

/**
 * Canonical Calculation Engine:
 * Implements strict statutory Indian CGST Act 2017 rules with full decimal.js precision.
 * 
 * In Tax Invoice (PAKKA_GST):
 * - Strict Line Net = Gross - Line Discount
 * - Section 15(3)(a) overall discount distributed proportionally pre-tax across lines,
 *   with any 1-paisa rounding remainder absorbed into the largest line item.
 * - Intra-state: CGST = round_half_up(taxable * rate / 200), SGST = CGST (strictly identical).
 * - Inter-state: IGST = round_half_up(taxable * rate / 100).
 * - Statutory Round-Off: final payable rounded to nearest whole rupee (±₹0.50).
 * - Target ledger_book = 'TAX'.
 * 
 * In Estimate Memo (KACCHA_ESTIMATE), Sales Order, Delivery Challan:
 * - Strict Non-Statutory Exclusion: ALL GST is purged to 0 across lines, freight, transport, and summaries.
 * - Line Total = Line Net Value (Gross - Line Discount).
 * - Target ledger_book = 'MEMO'.
 */
export function calculateCanonicalInvoice(options: BillCalculationOptions): BillCalculationSummary {
  const isTaxInvoice = options.documentType === 'PAKKA_GST';
  const ledgerBook: LedgerBook = isTaxInvoice ? 'TAX' : 'MEMO';
  const isInterState = Boolean(options.isInterState);

  let totalQty = new Decimal(0);
  let grossItemsSubtotal = new Decimal(0);
  let totalLineDiscount = new Decimal(0);
  let itemsNetSubtotal = new Decimal(0);

  // Step 1 & 2: Calculate Line Gross, Line Discount, and Line Net for each item
  interface IntermediateLine {
    input: LineItemPricingInput;
    qty: Decimal;
    ratePaise: Decimal;
    grossPaise: Decimal;
    discountType: 'PERCENT' | 'FLAT';
    discountValue: Decimal;
    discountPaise: Decimal;
    lineNetPaise: Decimal;
    allocatedBillDiscountPaise: Decimal;
    taxablePaise: Decimal;
    gstRate: Decimal;
  }

  const intermediateLines: IntermediateLine[] = options.items.map((it) => {
    const qty = new Decimal(it.quantity || 0);
    const ratePaise = new Decimal(it.unitRatePaise || 0);
    const grossPaise = qty.times(ratePaise).round();

    totalQty = totalQty.plus(qty);
    grossItemsSubtotal = grossItemsSubtotal.plus(grossPaise);

    const discType: 'PERCENT' | 'FLAT' = it.discountType || 'PERCENT';
    const discVal = new Decimal(it.discountValue || 0);

    let discountPaise = new Decimal(0);
    if (discType === 'FLAT') {
      discountPaise = discVal.times(100).round();
    } else if (discVal.greaterThan(0)) {
      discountPaise = grossPaise.times(discVal.dividedBy(100)).round();
    }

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

    totalLineDiscount = totalLineDiscount.plus(discountPaise);
    const lineNetPaise = grossPaise.minus(discountPaise);
    itemsNetSubtotal = itemsNetSubtotal.plus(lineNetPaise);

    // Gated GST Rate: Strictly 0% if non-tax document
    const effectiveGstRate = isTaxInvoice ? new Decimal(it.gstRate || 0) : new Decimal(0);

    return {
      input: it,
      qty,
      ratePaise,
      grossPaise,
      discountType: discType,
      discountValue: discVal,
      discountPaise,
      lineNetPaise,
      allocatedBillDiscountPaise: new Decimal(0),
      taxablePaise: lineNetPaise,
      gstRate: effectiveGstRate,
    };
  });

  // Step 3: Proportional Overall Bill Discount (Section 15(3)(a))
  let overallDiscountPaise = new Decimal(0);
  const addlDiscType = options.overallDiscountType || 'PERCENT';
  const addlDiscVal = new Decimal(options.overallDiscountValue || 0);

  if (itemsNetSubtotal.greaterThan(0)) {
    if (addlDiscType === 'PERCENT' && addlDiscVal.greaterThan(0)) {
      overallDiscountPaise = itemsNetSubtotal.times(addlDiscVal.dividedBy(100)).round();
    } else if ((addlDiscType === 'FLAT' || addlDiscType === 'FLAT_RUPEES') && addlDiscVal.greaterThan(0)) {
      overallDiscountPaise = addlDiscVal.times(100).round();
    }

    if (overallDiscountPaise.greaterThan(itemsNetSubtotal)) {
      overallDiscountPaise = itemsNetSubtotal;
    }
  }

  // Allocate overall bill discount proportionally across lines pre-tax
  if (overallDiscountPaise.greaterThan(0) && itemsNetSubtotal.greaterThan(0)) {
    let allocatedSum = new Decimal(0);
    let maxNetIdx = 0;
    let maxNetVal = new Decimal(-1);

    intermediateLines.forEach((line, idx) => {
      if (line.lineNetPaise.greaterThan(maxNetVal)) {
        maxNetVal = line.lineNetPaise;
        maxNetIdx = idx;
      }
      const share = overallDiscountPaise
        .times(line.lineNetPaise)
        .dividedBy(itemsNetSubtotal)
        .round();
      line.allocatedBillDiscountPaise = share;
      allocatedSum = allocatedSum.plus(share);
    });

    // Absorb any 1-paisa rounding remainder into the largest line item
    const remainder = overallDiscountPaise.minus(allocatedSum);
    if (!remainder.isZero() && intermediateLines[maxNetIdx]) {
      intermediateLines[maxNetIdx].allocatedBillDiscountPaise =
        intermediateLines[maxNetIdx].allocatedBillDiscountPaise.plus(remainder);
    }

    // Compute final taxable value per line
    intermediateLines.forEach((line) => {
      line.taxablePaise = line.lineNetPaise.minus(line.allocatedBillDiscountPaise);
      if (!line.lineNetPaise.isNegative() && line.taxablePaise.isNegative()) {
        line.taxablePaise = new Decimal(0);
      }
    });
  }

  // Step 4 & 5: Compute Line Taxes and display totals
  let totalCgstPaise = new Decimal(0);
  let totalSgstPaise = new Decimal(0);
  let totalIgstPaise = new Decimal(0);
  let totalItemsTaxPaise = new Decimal(0);
  let totalEffectiveTaxablePaise = new Decimal(0);

  const calculatedItems: CalculatedLineItem[] = intermediateLines.map((line) => {
    totalEffectiveTaxablePaise = totalEffectiveTaxablePaise.plus(line.taxablePaise);

    let cgst = new Decimal(0);
    let sgst = new Decimal(0);
    let igst = new Decimal(0);

    if (isTaxInvoice && line.gstRate.greaterThan(0) && line.taxablePaise.greaterThan(0)) {
      if (isInterState) {
        igst = line.taxablePaise.times(line.gstRate).dividedBy(100).round();
      } else {
        // Intrastate: CGST = round_half_up(taxable * rate / 200), strictly identical SGST = CGST
        cgst = line.taxablePaise.times(line.gstRate).dividedBy(200).round();
        sgst = cgst;
      }
    }

    const lineTax = cgst.plus(sgst).plus(igst);
    totalCgstPaise = totalCgstPaise.plus(cgst);
    totalSgstPaise = totalSgstPaise.plus(sgst);
    totalIgstPaise = totalIgstPaise.plus(igst);
    totalItemsTaxPaise = totalItemsTaxPaise.plus(lineTax);

    // Displayed Line Total: In Estimate Memo mode, Displayed Line Total strictly equals post-discount Line Net
    const displayTotalPaise = isTaxInvoice
      ? line.lineNetPaise.plus(lineTax).toNumber()
      : line.lineNetPaise.toNumber();

    return {
      productId: line.input.productId,
      sizeId: line.input.sizeId,
      variantId: line.input.variantId,
      productName: line.input.productName,
      sku: line.input.sku,
      hsnCode: line.input.hsnCode || '',
      uomId: line.input.uomId,
      uomCode: line.input.uomCode,
      quantity: line.qty.toNumber(),
      unitRatePaise: line.ratePaise.toNumber(),
      grossPaise: line.grossPaise.toNumber(),
      discountType: line.discountType,
      discountValue: line.discountValue.toNumber(),
      discountPaise: line.discountPaise.toNumber(),
      lineNetPaise: line.lineNetPaise.toNumber(),
      allocatedBillDiscountPaise: line.allocatedBillDiscountPaise.toNumber(),
      taxableValuePaise: line.taxablePaise.toNumber(),
      gstRate: line.gstRate.toNumber(),
      cgstPaise: cgst.toNumber(),
      sgstPaise: sgst.toNumber(),
      igstPaise: igst.toNumber(),
      totalTaxPaise: lineTax.toNumber(),
      totalPaise: displayTotalPaise,
      isRateManuallyEdited: Boolean(line.input.isRateManuallyEdited),
    };
  });

  // Step 6: Additional Charges (Packing, Freight & Transport Expenses)
  const packingPaise = new Decimal(options.packingChargesPaise || 0);
  const handlingPaise = new Decimal(options.handlingChargesPaise || 0);
  const freightPaise = new Decimal(options.freightChargesPaise || 0);
  const transportPaise = new Decimal(options.transportChargesPaise || 0);

  let freightGstPaise = new Decimal(0);
  let transportGstPaise = new Decimal(0);

  if (isTaxInvoice) {
    const fRate = options.applyFreightTransportGst === false ? 0 : (options.freightGstRate !== undefined ? options.freightGstRate : 18);
    const tRate = options.applyFreightTransportGst === false ? 0 : (options.transportGstRate !== undefined ? options.transportGstRate : 18);

    let freightCgst = new Decimal(0);
    let freightSgst = new Decimal(0);
    let freightIgst = new Decimal(0);
    if (fRate > 0 && freightPaise.greaterThan(0)) {
      if (isInterState) {
        freightIgst = freightPaise.times(new Decimal(fRate).dividedBy(100)).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
        freightGstPaise = freightIgst;
      } else {
        freightCgst = freightPaise.times(new Decimal(fRate).dividedBy(200)).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
        freightSgst = freightCgst;
        freightGstPaise = freightCgst.plus(freightSgst);
      }
    }

    let transportCgst = new Decimal(0);
    let transportSgst = new Decimal(0);
    let transportIgst = new Decimal(0);
    if (tRate > 0 && transportPaise.greaterThan(0)) {
      if (isInterState) {
        transportIgst = transportPaise.times(new Decimal(tRate).dividedBy(100)).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
        transportGstPaise = transportIgst;
      } else {
        transportCgst = transportPaise.times(new Decimal(tRate).dividedBy(200)).toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
        transportSgst = transportCgst;
        transportGstPaise = transportCgst.plus(transportSgst);
      }
    }

    if (isInterState) {
      totalIgstPaise = totalIgstPaise.plus(freightIgst).plus(transportIgst);
    } else {
      totalCgstPaise = totalCgstPaise.plus(freightCgst).plus(transportCgst);
      totalSgstPaise = totalSgstPaise.plus(freightSgst).plus(transportSgst);
    }
  }

  const grandTotalTaxPaise = totalCgstPaise.plus(totalSgstPaise).plus(totalIgstPaise);

  // Step 7: Gross Payable before Round-Off
  // In Estimate Memo: itemsNetSubtotal - overallDiscountPaise + packing + handling + freight + transport (taxes are 0)
  // In Tax Invoice: effectiveTaxable + packing + handling + freight + transport + grandTotalTaxPaise
  const effectiveGoodsValue = itemsNetSubtotal.minus(overallDiscountPaise);
  const grossPayable = effectiveGoodsValue
    .plus(packingPaise)
    .plus(handlingPaise)
    .plus(freightPaise)
    .plus(transportPaise)
    .plus(grandTotalTaxPaise);

  // Step 8: Round-Off disabled by default (opt-in only via applyRoundOff: true)
  const shouldRoundOff = Boolean(options.applyRoundOff);
  const roundedTotalPaise = shouldRoundOff
    ? grossPayable.dividedBy(100).round().times(100)
    : grossPayable;
  const roundOffPaise = shouldRoundOff ? roundedTotalPaise.minus(grossPayable) : new Decimal(0);

  const totalSavingsPaise = totalLineDiscount.plus(overallDiscountPaise);

  return {
    documentType: options.documentType,
    ledgerBook,
    items: calculatedItems,
    itemsCount: calculatedItems.length,
    totalQuantity: totalQty.toNumber(),
    grossItemsSubtotalPaise: grossItemsSubtotal.toNumber(),
    totalLineDiscountPaise: totalLineDiscount.toNumber(),
    itemsNetSubtotalPaise: itemsNetSubtotal.toNumber(),
    overallDiscountPaise: overallDiscountPaise.toNumber(),
    totalSavingsPaise: totalSavingsPaise.toNumber(),
    taxableValuePaise: totalEffectiveTaxablePaise.toNumber(),
    packingChargesPaise: packingPaise.toNumber(),
    handlingChargesPaise: handlingPaise.toNumber(),
    freightChargesPaise: freightPaise.toNumber(),
    freightGstPaise: freightGstPaise.toNumber(),
    transportChargesPaise: transportPaise.toNumber(),
    transportGstPaise: transportGstPaise.toNumber(),
    cgstPaise: totalCgstPaise.toNumber(),
    sgstPaise: totalSgstPaise.toNumber(),
    igstPaise: totalIgstPaise.toNumber(),
    totalTaxPaise: grandTotalTaxPaise.toNumber(),
    grossPayablePaise: grossPayable.toNumber(),
    roundedTotalPaise: roundedTotalPaise.toNumber(),
    roundOffPaise: roundOffPaise.toNumber(),
  };
}
