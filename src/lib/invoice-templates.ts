/**
 * Standalone Light-Mode Commercial HTML Print Templates (A4, A5, 80mm, 58mm).
 *
 * Guarantees:
 * - Strict light-mode isolation (`:root { color-scheme: light only; }`, `#FFFFFF` / `#000000`)
 * - Strict XSS & markup safety via `escapeHtml` on every user, store, party, and item string
 * - Strict English commercial output only (zero `marname` / `mar_address`, zero Marathi text)
 * - Exact `PAKKA_GST` -> `TAX INVOICE` vs `KACCHA_ESTIMATE` -> `ESTIMATE MEMO` (zero GST/GSTIN)
 * - Exact integer `BIGINT` paise formatting via `Decimal.js` (`toRupees`) & `tabular-nums`
 */

import Decimal from 'decimal.js';
import type { BillPrintData } from './printer';
import { computePercentagePaise, splitIntraStateGstPaise, toRupees } from './money';
import { escapeHtml, normalizePrintPageSize, type PrintPageSize } from './print-engine';
import type { PrintPaperFormat } from './printer-config';
import { formatBillingItemLabel, formatFullItemName } from './item-display';

export interface PrintStoreMetaInput {
  name?: string | null;
  legalName?: string | null;
  legal_name?: string | null;
  address?: string | null;
  full_address?: string | null;
  address_line1?: string | null;
  address_line2?: string | null;
  city?: string | null;
  state?: string | null;
  pincode?: string | null;
  phone?: string | null;
  gstin?: string | null;
  stateName?: string | null;
  stateCode?: string | null;
  state_code?: string | null;
  bank_name?: string | null;
  bank_account_no?: string | null;
  bank_ifsc?: string | null;
  bank_branch?: string | null;
  upi_id?: string | null;
  default_terms_conditions?: string | null;
  stamp_signature_data_url?: string | null;
  profile_config?: {
    enable_b2b_documents?: boolean;
    enable_advanced_tax_invoice?: boolean;
    enable_extended_pricing?: boolean;
  } | null;
}

export interface LedgerStatementRowLike {
  transaction_date: string;
  document_number: string;
  document_type: string;
  description: string;
  debit_paise: number;
  credit_paise: number;
  running_balance_paise: number;
}

export interface LedgerPendingBillRowLike {
  docNumber: string;
  billDate: string;
  dueDate?: string;
  docType?: string;
  totalPaise: number;
  paidPaise?: number;
  balanceDuePaise: number;
  overdueDays?: number;
}

export interface LedgerPrintInput {
  store: PrintStoreMetaInput;
  partyName: string;
  partyLegalName?: string;
  partyAcCode?: string;
  partyPhone?: string;
  partyGstin?: string;
  partyAddress?: string;
  scopeLabel: string;
  fromDate: string;
  toDate: string;
  openingBalancePaise: number;
  closingBalancePaise: number;
  totalDebitsPaise: number;
  totalCreditsPaise: number;
  entries: LedgerStatementRowLike[];
  pendingBills?: LedgerPendingBillRowLike[];
}

/** Strips non-ASCII / Marathi characters while preserving printable ASCII (`&`, `<`, `>`, `"`, `'`, etc.). */
export function sanitizeEnglishPrintText(input?: unknown): string {
  if (input === null || input === undefined) return '';
  return String(input)
    .replace(/₹/g, 'Rs. ')
    .replace(/[—–]/g, '-')
    .replace(/[•·]/g, '*')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, '...')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanHtmlText(input?: unknown): string {
  return escapeHtml(sanitizeEnglishPrintText(input));
}

/** Formats integer paise with Indian digit grouping (`12,34,567.00`) strictly via Decimal. */
export function formatIndianRupeesGrouped(paise: number | null | undefined): {
  sign: string;
  formatted: string;
} {
  const num = Number.isFinite(Number(paise)) ? Math.round(Number(paise || 0)) : 0;
  const absStr = toRupees(Math.abs(num));
  const [intPart, decPart] = absStr.split('.');
  const indianInt =
    intPart.length > 3
      ? intPart.slice(0, intPart.length - 3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') +
        ',' +
        intPart.slice(intPart.length - 3)
      : intPart;
  return {
    sign: num < 0 ? '-' : '',
    formatted: `${indianInt}.${decPart}`,
  };
}

export function formatInrHtml(paise: number | null | undefined, withSymbol: boolean = true): string {
  const { sign, formatted } = formatIndianRupeesGrouped(paise);
  return withSymbol ? `${sign}&#8377; ${formatted}` : `${sign}${formatted}`;
}

export function formatRsPlain(paise: number | null | undefined, withPrefix: boolean = true): string {
  const { sign, formatted } = formatIndianRupeesGrouped(paise);
  return withPrefix ? `${sign}Rs. ${formatted}` : `${sign}${formatted}`;
}

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seventy', 'Eighty', 'Ninety'];

function twoDigitsToWords(n: number): string {
  if (n < 20) return ONES[n];
  const t = Math.floor(n / 10);
  const o = n % 10;
  return `${TENS[t]}${o > 0 ? ' ' + ONES[o] : ''}`.trim();
}

function intToIndianWords(n: number): string {
  const num = Math.floor(Math.abs(n));
  if (num === 0) return 'Zero';

  const crore = Math.floor(num / 10000000);
  const lakh = Math.floor((num % 10000000) / 100000);
  const thousand = Math.floor((num % 100000) / 1000);
  const hundred = Math.floor((num % 1000) / 100);
  const rest = num % 100;

  const parts: string[] = [];
  if (crore > 0) parts.push(`${intToIndianWords(crore)} Crore`);
  if (lakh > 0) parts.push(`${twoDigitsToWords(lakh)} Lakh`);
  if (thousand > 0) parts.push(`${twoDigitsToWords(thousand)} Thousand`);
  if (hundred > 0) parts.push(`${ONES[hundred]} Hundred`);
  if (rest > 0) parts.push(twoDigitsToWords(rest));
  return parts.join(' ').trim();
}

/** Converts integer paise into Indian Lakh/Crore Amount in Words. */
export function amountInIndianWords(paise: number | null | undefined): string {
  const total = Math.max(0, Math.round(Number(paise || 0)));
  const rupees = Math.floor(total / 100);
  const remPaise = total % 100;
  const rupeePart = `Rupees ${intToIndianWords(rupees)}`;
  if (remPaise > 0) {
    return `${rupeePart} and ${twoDigitsToWords(remPaise)} Paise Only`;
  }
  return `${rupeePart} Only`;
}

function normalizeStoreMeta(store: PrintStoreMetaInput = {}, fallback?: Partial<BillPrintData>) {
  const addressParts = [
    store.full_address || store.address,
    store.address_line1,
    store.address_line2,
    store.city,
    store.state,
    store.pincode,
  ]
    .filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  const composedAddress =
    store.address || store.full_address || addressParts.join(', ') || fallback?.storeAddress || '';

  return {
    name: sanitizeEnglishPrintText(store.name || store.legalName || store.legal_name || fallback?.storeName || ''),
    address: sanitizeEnglishPrintText(composedAddress),
    phone: sanitizeEnglishPrintText(store.phone || fallback?.storePhone || ''),
    gstin: sanitizeEnglishPrintText(store.gstin || fallback?.storeGstin || ''),
    stateName: sanitizeEnglishPrintText(store.stateName || store.state || fallback?.customerState || 'Maharashtra'),
    stateCode: sanitizeEnglishPrintText(store.stateCode || store.state_code || fallback?.customerStateCode || '27'),
  };
}

function intPaise(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? Math.round(n) : 0;
}

export function formatDateDDMMYY(rawDate?: string | null): string {
  const clean = String(rawDate || '').trim();
  if (!clean) return '';
  const iso = clean.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) {
    return `${iso[3]}/${iso[2]}/${iso[1].slice(-2)}`;
  }
  const dmy = clean.match(/^(\d{2})[\/-](\d{2})[\/-](\d{2,4})$/);
  if (dmy) {
    return `${dmy[1]}/${dmy[2]}/${dmy[3].slice(-2)}`;
  }
  const parsed = new Date(clean);
  if (!Number.isNaN(parsed.getTime())) {
    const dd = String(parsed.getDate()).padStart(2, '0');
    const mm = String(parsed.getMonth() + 1).padStart(2, '0');
    const yy = String(parsed.getFullYear()).slice(-2);
    return `${dd}/${mm}/${yy}`;
  }
  return sanitizeEnglishPrintText(clean);
}

export function formatTime12Hour(rawTimeOrIso?: string | null): string | undefined {
  const clean = sanitizeEnglishPrintText(rawTimeOrIso || '');
  if (!clean) return undefined;

  const amPmMatch = clean.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(am|pm)$/i);
  if (amPmMatch) {
    const h = String(Number(amPmMatch[1]) || 12).padStart(2, '0');
    const m = amPmMatch[2].padStart(2, '0');
    const meridiem = amPmMatch[3].toUpperCase();
    return `${h}:${m} ${meridiem}`;
  }

  const h24Match = clean.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (h24Match) {
    let hour = Number(h24Match[1]);
    const min = h24Match[2];
    const meridiem = hour >= 12 ? 'PM' : 'AM';
    hour = hour % 12 || 12;
    return `${String(hour).padStart(2, '0')}:${min} ${meridiem}`;
  }

  const dt = new Date(clean);
  if (!Number.isNaN(dt.getTime())) {
    let hour = dt.getHours();
    const min = String(dt.getMinutes()).padStart(2, '0');
    const meridiem = hour >= 12 ? 'PM' : 'AM';
    hour = hour % 12 || 12;
    return `${String(hour).padStart(2, '0')}:${min} ${meridiem}`;
  }

  return clean;
}

export function computeCombinedDiscountLabel(params: {
  discountPaise: number;
  subtotalPaise: number;
  discountType?: string | null;
  discountValue?: number | null;
  currencyPrefix?: string;
}): string {
  const discPaise = Math.max(0, Math.round(Number(params.discountPaise || 0)));
  if (discPaise <= 0) return '';

  let pctDec: Decimal;
  if (
    String(params.discountType || '').toUpperCase() === 'PERCENT' &&
    Number(params.discountValue || 0) > 0
  ) {
    pctDec = new Decimal(Number(params.discountValue)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  } else {
    const base = Math.max(1, Math.round(Number(params.subtotalPaise || 0)));
    pctDec = new Decimal(discPaise)
      .mul(100)
      .div(base)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  }

  const pctStr = pctDec.toFixed(2).replace(/\.?0+$/, '');
  const { formatted } = formatIndianRupeesGrouped(discPaise);
  const sym = params.currencyPrefix ?? '₹';
  return `Discount (${pctStr}%): ${sym}${formatted}`;
}

function formatTimeFromRaw(raw: Record<string, any>): string | undefined {
  const explicit = raw.invoiceTime || raw.invoice_time;
  if (typeof explicit === 'string' && explicit.trim()) {
    return formatTime12Hour(explicit);
  }
  const created = raw.created_at || raw.createdAt;
  if (typeof created === 'string' && created.trim()) {
    return formatTime12Hour(created);
  }
  return formatTime12Hour(new Date().toISOString());
}

function extractCleanPhoneStrings(data: BillPrintData): string[] {
  const rawList: string[] = [];
  if (Array.isArray(data.customerPhones)) {
    for (const p of data.customerPhones) {
      if (p) rawList.push(String(p));
    }
  }
  if (data.customerWhatsapp) rawList.push(String(data.customerWhatsapp));
  if (data.customerPhone) rawList.push(String(data.customerPhone));

  const seen = new Set<string>();
  const out: string[] = [];
  for (const entry of rawList) {
    for (const part of entry.split(/[,/|;\n]+/)) {
      const clean = sanitizeEnglishPrintText(part);
      if (!clean) continue;
      const digits = clean.replace(/\D/g, '');
      const key = digits.length >= 10 ? digits.slice(-10) : digits || clean.toLowerCase();
      if (!seen.has(key)) {
        seen.add(key);
        out.push(clean);
      }
    }
  }
  return out;
}

function buildMemoDocumentTitleSlug(data: Pick<BillPrintData, 'invoiceNumber' | 'invoiceDate'>): string {
  const ymMatch = String(data.invoiceDate || '').trim().match(/^(\d{4}-\d{2})/);
  const ym = ymMatch ? ymMatch[1] : new Date().toISOString().slice(0, 7);
  const safeNum =
    sanitizeEnglishPrintText(data.invoiceNumber || '1')
      .replace(/[^A-Za-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || '1';
  return `Memo-${ym}-${safeNum}`;
}

type FlexibleVoucher = Partial<BillPrintData> & Record<string, any>;

function normalizeVoucherData(raw: FlexibleVoucher): BillPrintData {
  const rawType = raw.invoiceType || raw.invoice_type;
  const invoiceType: 'PAKKA_GST' | 'KACCHA_ESTIMATE' =
    rawType === 'PAKKA_GST' ? 'PAKKA_GST' : 'KACCHA_ESTIMATE';

  const rawItems: any[] = Array.isArray(raw.items)
    ? raw.items
    : Array.isArray(raw.invoice_items)
      ? raw.invoice_items
      : [];

  const items = rawItems.map((it) => ({
    name: String(it.name || it.product_name || it.description || 'Item'),
    variantType: it.variantType || it.variant_type || undefined,
    variantSize: it.variantSize || it.variant_size || undefined,
    uom: String(it.uom || it.uom_code || 'PCS'),
    qty: Number(it.qty ?? it.quantity ?? it.quantity_billed ?? 1),
    unitRatePaise: intPaise(it.unitRatePaise ?? it.unit_rate_paise),
    discountType: it.discountType || it.discount_type || undefined,
    discountValue: it.discountValue !== undefined ? Number(it.discountValue) : undefined,
    discountPaise: intPaise(it.discountPaise ?? it.discount_paise ?? it.discount_amount_paise),
    taxablePaise: intPaise(
      it.taxablePaise ?? it.taxable_amount_paise ?? it.taxable_value_paise ?? it.taxable_paise
    ),
    gstRate: invoiceType === 'PAKKA_GST' ? Number(it.gstRate ?? it.gst_rate ?? 0) : 0,
    totalPaise: intPaise(
      it.totalPaise ?? it.total_paise ?? it.total_item_paise ?? it.line_total_paise ?? it.total_amount
    ),
    hsn: it.hsn || it.hsn_code || undefined,
  }));

  const isTax = invoiceType === 'PAKKA_GST';
  const totalPaise = intPaise(
    raw.totalPaise ?? raw.grand_total_paise ?? raw.total_paise ?? raw.total_amount
  );
  const rawPaid =
    raw.paidPaise ??
    raw.paid_paise ??
    raw.amount_received_paise ??
    raw.paid_amount_paise ??
    raw.cashTenderedPaise ??
    raw.cash_tendered_paise;

  return {
    invoiceNumber: String(raw.invoiceNumber || raw.invoice_number || (isTax ? 'DOC-001' : '1')),
    invoiceType,
    invoiceDate: String(raw.invoiceDate || raw.invoice_date || ''),
    invoiceTime: formatTimeFromRaw(raw),
    storeName: String(raw.storeName || raw.store_name || ''),
    storeAddress: String(raw.storeAddress || raw.store_address || ''),
    storePhone: raw.storePhone || raw.store_phone || undefined,
    storeGstin: isTax ? (raw.storeGstin || raw.store_gstin || undefined) : undefined,
    customerName: String(
      raw.customerName ||
        raw.customer_name ||
        raw.party_name ||
        raw.party?.name ||
        'Counter Cash Customer'
    ),
    customerLegalName: raw.customerLegalName || raw.customer_legal_name || undefined,
    customerPhone: raw.customerPhone || raw.customer_phone || raw.party_phone || undefined,
    customerPhones: Array.isArray(raw.customerPhones)
      ? raw.customerPhones
      : Array.isArray(raw.customer_phones)
        ? raw.customer_phones
        : undefined,
    customerWhatsapp: raw.customerWhatsapp || raw.customer_whatsapp || raw.party_whatsapp || undefined,
    customerEmail: raw.customerEmail || raw.customer_email || undefined,
    customerArea:
      raw.customerArea || raw.customer_area || raw.party_area || raw.area_name || undefined,
    customerGstin: isTax ? (raw.customerGstin || raw.customer_gstin || raw.party_gstin || undefined) : undefined,
    customerAddress: raw.customerAddress || raw.customer_address || raw.party_address || undefined,
    customerShippingAddress: raw.customerShippingAddress || raw.customer_shipping_address || undefined,
    customerState: raw.customerState || raw.customer_state || undefined,
    customerStateCode: raw.customerStateCode || raw.customer_state_code || undefined,
    placeOfSupply: isTax ? (raw.placeOfSupply || raw.place_of_supply || undefined) : undefined,
    isDuplicate: Boolean(raw.isDuplicate),
    printCount: raw.printCount,
    items,
    subtotalPaise: intPaise(raw.subtotalPaise ?? raw.subtotal_paise ?? totalPaise),
    discountPaise: intPaise(raw.discountPaise ?? raw.discount_paise),
    invoiceDiscountPaise: intPaise(raw.invoiceDiscountPaise ?? raw.invoice_discount_paise),
    additionalDiscountType:
      raw.additionalDiscountType || raw.additional_discount_type || raw.invoice_discount_type || undefined,
    additionalDiscountValue:
      raw.additionalDiscountValue !== undefined
        ? Number(raw.additionalDiscountValue)
        : raw.additional_discount_value !== undefined
          ? Number(raw.additional_discount_value)
          : raw.invoice_discount_value !== undefined
            ? Number(raw.invoice_discount_value)
            : undefined,
    additionalDiscountPaise: intPaise(raw.additionalDiscountPaise ?? raw.additional_discount_paise),
    packingChargesPaise: intPaise(raw.packingChargesPaise ?? raw.packing_charges_paise),
    freightChargesPaise: intPaise(raw.freightChargesPaise ?? raw.freight_charges_paise),
    transportChargesPaise: intPaise(raw.transportChargesPaise ?? raw.transport_charges_paise),
    taxablePaise: isTax ? intPaise(raw.taxablePaise ?? raw.taxable_amount_paise ?? raw.taxable_paise) : 0,
    cgstPaise: isTax ? intPaise(raw.cgstPaise ?? raw.cgst_paise) : 0,
    sgstPaise: isTax ? intPaise(raw.sgstPaise ?? raw.sgst_paise) : 0,
    igstPaise: isTax ? intPaise(raw.igstPaise ?? raw.igst_paise) : 0,
    roundOffPaise: intPaise(raw.roundOffPaise ?? raw.round_off_paise),
    totalPaise,
    paymentMode: String(raw.paymentMode || raw.payment_mode || 'CASH'),
    paidPaise: rawPaid !== undefined ? intPaise(rawPaid) : undefined,
    cashTenderedPaise: intPaise(raw.cashTenderedPaise ?? raw.cash_tendered_paise),
    changeReturnedPaise: intPaise(raw.changeReturnedPaise ?? raw.change_returned_paise),
    balanceDuePaise: intPaise(raw.balanceDuePaise ?? raw.balance_due_paise ?? raw.balance_amount_paise),
    transporterName: raw.transporterName || raw.transporter_name || raw.transportName || raw.transport_name || undefined,
    transportName: raw.transportName || raw.transport_name || raw.transporterName || raw.transporter_name || undefined,
    lrNumber: raw.lrNumber || raw.lr_number || undefined,
    vehicleNumber: raw.vehicleNumber || raw.vehicle_number || undefined,
    dispatchMode: raw.dispatchMode || raw.dispatch_mode || undefined,
    packedBy: raw.packedBy || raw.packed_by || undefined,
  };
}

/**
 * Custom Commercial Estimate Memo HTML Renderer (100.6mm x 148mm / 10.06cm x 14.8cm):
 * - Exact @page { size: 100.6mm 148mm; margin: 3mm; } (94.6mm printable body)
 * - Top Header: Bold Company Name ONLY (zero address, phone, GSTIN) + Memo No, DD/MM/YY Date, hh:mm AM/PM Time
 * - Party Block (#f5f5f5, 1.5px solid #000): Bold Customer Name + Customer Address underneath, Area on right
 * - Compact high-contrast Items Table (#, Item, Qty, Rate, Amt)
 * - Combined Discount format: `Discount (X%): ₹Y`
 * - Pinned highlighted Grand Total bar at the bottom of the memo
 */
export function buildEstimateMemoHtml(
  invoice: FlexibleVoucher,
  store: PrintStoreMetaInput = {}
): string {
  const data = normalizeVoucherData({ ...invoice, invoiceType: 'KACCHA_ESTIMATE' });
  const storeInfo = normalizeStoreMeta(store, data);
  const storeName = escapeHtml(storeInfo.name);

  const memoDateDisplay = escapeHtml(formatDateDDMMYY(data.invoiceDate) || data.invoiceDate);
  const memoTimeDisplay = escapeHtml(formatTime12Hour(data.invoiceTime) || formatTime12Hour(new Date().toISOString()) || '');

  const customerName = cleanHtmlText(data.customerName || 'CASH');
  const customerAddress = cleanHtmlText(data.customerAddress || '');
  const customerArea = cleanHtmlText(data.customerArea || '');
  const phoneList = extractCleanPhoneStrings(data);
  const phonesDisplay = cleanHtmlText(phoneList.join(' / '));
  const transportDisplay = cleanHtmlText(data.transportName || data.transporterName || '');
  const packedByDisplay = cleanHtmlText(data.packedBy || '');

  const itemsNetBase = Math.max(0, (data.subtotalPaise || 0) - (data.discountPaise || 0)) || data.subtotalPaise || 0;
  const billDiscountPaise = data.additionalDiscountPaise || data.invoiceDiscountPaise || 0;
  const combinedDiscountLine =
    billDiscountPaise > 0
      ? computeCombinedDiscountLabel({
          discountPaise: billDiscountPaise,
          subtotalPaise: itemsNetBase,
          discountType: data.additionalDiscountType,
          discountValue: data.additionalDiscountValue,
          currencyPrefix: '₹',
        })
      : '';
  const freightPaise = data.freightChargesPaise || 0;
  const transportPaise = data.transportChargesPaise || 0;
  const packingPaise = data.packingChargesPaise || 0;

  const docTitle = buildMemoDocumentTitleSlug(data);
  const { formatted: grandTotalFormatted } = formatIndianRupeesGrouped(data.totalPaise);

  const itemRowsHtml = data.items
    .map((it, idx) => {
      const itemLabel = cleanHtmlText(formatBillingItemLabel(it.name, it.variantType, it.variantSize));
      const isReturn = Number(it.qty || 0) < 0 || Number(it.unitRatePaise || 0) < 0;
      const returnBadge = isReturn
        ? '<span style="display:inline-block;margin-left:4px;padding:0 4px;font-size:9px;font-weight:700;border:1px solid #B91C1C;color:#B91C1C;border-radius:2px;">RETURNED</span>'
        : '';
      const subParts: string[] = [];
      if (it.discountPaise && it.discountPaise > 0) {
        const lineDisc =
          it.discountType === 'FLAT'
            ? `Disc -${formatRsPlain(it.discountPaise, false)}`
            : `Disc ${it.discountValue || 0}%`;
        subParts.push(cleanHtmlText(lineDisc));
      }
      const subHtml = subParts.length > 0 ? `<div class="var-sub">${subParts.join(' &bull; ')}</div>` : '';
      const qtyStr = `${it.qty}${it.uom && it.uom !== 'PCS' ? ` ${cleanHtmlText(it.uom)}` : ''}`;

      return `
      <tr>
        <td class="c idx-col">${idx + 1}</td>
        <td>
          <div class="item-name">${itemLabel}${returnBadge}</div>
          ${subHtml}
        </td>
        <td class="r num">${qtyStr}</td>
        <td class="r num">${formatInrHtml(it.unitRatePaise, false)}</td>
        <td class="r num bold">${formatInrHtml(it.totalPaise, false)}</td>
      </tr>`;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(docTitle)}</title>
<style>
  :root { color-scheme: light only; }
  @page { size: 104.9mm 188mm; margin: 0 !important; }
  * { box-sizing: border-box; }
  html {
    margin: 0;
    padding: 0;
    width: 104.9mm;
    height: auto;
    background: #FFFFFF !important;
    color: #000000 !important;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  body {
    margin: 0;
    padding: 0;
    width: 104.9mm;
    height: auto;
    box-sizing: border-box;
    overflow-x: hidden;
    background: #FFFFFF !important;
    color: #000000 !important;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
    font-size: 11px;
    line-height: 1.3;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  .memo-page {
    display: flex;
    flex-direction: column;
    width: 104.9mm;
    min-height: 185mm;
    height: auto;
    padding: 7mm 5.5mm 7mm 5.5mm;
    box-sizing: border-box;
    overflow-x: hidden;
    background: #ffffff;
    color: #000000;
  }
  .memo-body {
    flex: 1 0 auto;
  }
  .num { font-variant-numeric: tabular-nums; text-align: right; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; }
  .bold { font-weight: 800; }
  .c { text-align: center; }
  .r { text-align: right; }
  .top-head-row {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 3mm;
    border-bottom: 2px solid #000000;
    padding-bottom: 4px;
    margin-bottom: 5px;
  }
  .top-head-left {
    flex: 1 1 auto;
    min-width: 0;
  }
  .top-head-right {
    flex: 0 0 auto;
    text-align: right;
    white-space: nowrap;
  }
  .store-name {
    margin: 0;
    padding: 0;
    font-size: 18.5px;
    font-weight: 800;
    color: #000000;
    text-transform: uppercase;
    letter-spacing: 0.02em;
    line-height: 1.1;
    word-break: break-word;
  }
  .doc-meta {
    margin: 0;
    padding: 0;
    text-align: right;
    font-size: 11px;
    font-weight: 700;
    color: #000000;
    line-height: 1.1;
    white-space: nowrap;
  }
  .doc-no {
    margin: 0 0 2px 0;
    padding: 0;
    font-size: 13px;
    font-weight: 800;
    color: #000000;
    line-height: 1.1;
  }
  .party-box {
    background: #f5f5f5 !important;
    border: 1.5px solid #000000;
    padding: 5px 7px;
    margin-bottom: 5px;
    font-size: 10.5px;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  .party-table {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
    margin-bottom: 0;
  }
  .party-table td {
    border: none !important;
    padding: 0;
    vertical-align: top;
  }
  .party-left { width: 58%; padding-right: 6px !important; }
  .party-right { width: 42%; text-align: right; }
  .party-name {
    font-size: 13px;
    font-weight: 800;
    color: #000000;
    line-height: 1.2;
  }
  .party-addr {
    margin-top: 2px;
    font-size: 10.5px;
    font-weight: 600;
    color: #000000;
    line-height: 1.25;
    word-break: break-word;
    overflow-wrap: anywhere;
  }
  .party-area {
    font-size: 11px;
    font-weight: 800;
    color: #000000;
  }
  .meta-line {
    margin-top: 1.5px;
    font-size: 10px;
    font-weight: 600;
    color: #000000;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    table-layout: fixed;
    margin-bottom: 6px;
  }
  thead { display: table-header-group; }
  th, td {
    border: 1px solid #334155;
    padding: 3px 4px;
    vertical-align: top;
    color: #000000;
    font-size: 10.5px;
    word-break: break-word;
    overflow-wrap: anywhere;
  }
  th {
    background: #eaeaea !important;
    border-top: 1.5px solid #000000;
    border-bottom: 1.5px solid #000000;
    font-weight: 800;
    font-size: 10.5px;
    color: #000000;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  .idx-col { font-weight: 700; }
  .item-name { font-weight: 700; color: #000000; }
  .var-sub { font-size: 9.5px; color: #1E293B; margin-top: 1px; }
  .memo-footer-total {
    margin-top: auto;
    flex-shrink: 0;
    padding-top: 3mm;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .charges-lines {
    border-top: 1px solid #334155;
    padding: 3px 2px 4px;
    font-size: 11px;
    font-weight: 700;
  }
  .charge-line {
    display: flex;
    justify-content: space-between;
    padding: 1.5px 0;
  }
  .grand-bar {
    background: #efefef !important;
    border: 2px solid #000000;
    padding: 6px 8px;
    display: flex;
    justify-content: space-between;
    align-items: center;
    font-size: 15.5px;
    font-weight: 800;
    color: #000000;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
</style>
</head>
<body>
  <div class="memo-page">
    <div class="memo-body">
      ${data.isDuplicate ? '<div style="border:1px solid #000;text-align:center;font-weight:800;font-size:10px;padding:2px;margin-bottom:4px;">DUPLICATE COPY</div>' : ''}
      <div class="top-head-row">
        <div class="top-head-left">
          <h1 class="store-name">${storeName}</h1>
        </div>
        <div class="top-head-right">
          <div class="doc-meta mono">
            <div class="doc-no">Memo No: ${cleanHtmlText(data.invoiceNumber)}</div>
            <div style="margin:0 0 2px 0;padding:0;line-height:1.1;">Date: ${memoDateDisplay}</div>
            ${memoTimeDisplay ? `<div style="margin:0;padding:0;line-height:1.1;">Time: ${memoTimeDisplay}</div>` : ''}
          </div>
        </div>
      </div>

      <div class="party-box">
        <table class="party-table">
          <tr>
            <td class="party-left">
              <div class="party-name">${customerName}</div>
              ${customerAddress ? `<div class="party-addr">${customerAddress}</div>` : ''}
              ${phonesDisplay ? `<div class="meta-line mono">Ph: ${phonesDisplay}</div>` : ''}
            </td>
            <td class="party-right">
              ${customerArea ? `<div class="party-area">Area: ${customerArea}</div>` : ''}
              ${transportDisplay ? `<div class="meta-line">Transport: ${transportDisplay}</div>` : ''}
              ${packedByDisplay ? `<div class="meta-line">Packed By: ${packedByDisplay}</div>` : ''}
            </td>
          </tr>
        </table>
      </div>

      <table>
        <thead>
          <tr>
            <th class="c" style="width:7%;">#</th>
            <th style="width:47%;text-align:left;">Item</th>
            <th class="r" style="width:10%;">Qty</th>
            <th class="r" style="width:17%;">Rate</th>
            <th class="r" style="width:19%;">Amt</th>
          </tr>
        </thead>
        <tbody>
          ${itemRowsHtml}
        </tbody>
      </table>
    </div>

    <div class="memo-footer-total">
      ${
        combinedDiscountLine || freightPaise > 0 || transportPaise > 0 || packingPaise > 0
          ? `<div class="charges-lines">
               ${combinedDiscountLine ? `<div class="charge-line" style="justify-content:flex-end;"><span>${escapeHtml(combinedDiscountLine)}</span></div>` : ''}
               ${freightPaise > 0 ? `<div class="charge-line"><span>Freight</span><span class="num">+${formatInrHtml(freightPaise)}</span></div>` : ''}
               ${transportPaise > 0 ? `<div class="charge-line"><span>Transport</span><span class="num">+${formatInrHtml(transportPaise)}</span></div>` : ''}
               ${packingPaise > 0 ? `<div class="charge-line"><span>Packing</span><span class="num">+${formatInrHtml(packingPaise)}</span></div>` : ''}
             </div>`
          : ''
      }
      <div class="grand-bar">
        <span>Grand Total</span>
        <span class="num mono">&#8377;${grandTotalFormatted}</span>
      </div>
    </div>
  </div>
</body>
</html>`;
}


/**
 * High-readability A5 (148x210mm) Estimate Memo HTML renderer:
 * - Strict #000000 on #FFFFFF high-contrast layout (6mm page margins)
 * - Readable 12px-13px table/body and 14px-16px headers/Grand Total
 * - Strictly omits title banner, Round Off, Last Balance, and Signature blocks
 * - Prints Party Name, Area, ALL Contact Numbers, Transport Name, Packed By, Date, Time & Plain Memo No
 * - Prints Paid & Balance Due ONLY when paid > 0
 */
export function buildA5MemoHtml(
  invoice: FlexibleVoucher,
  store: PrintStoreMetaInput = {}
): string {
  const data = normalizeVoucherData({ ...invoice, invoiceType: 'KACCHA_ESTIMATE' });
  const storeInfo = normalizeStoreMeta(store, data);
  const storeName = escapeHtml(storeInfo.name);
  const storeAddress = escapeHtml(storeInfo.address);
  const storePhone = escapeHtml(storeInfo.phone);

  const customerName = cleanHtmlText(data.customerName || 'CASH');
  const customerArea = cleanHtmlText(data.customerArea || '');
  const phoneList = extractCleanPhoneStrings(data);
  const phonesDisplay = cleanHtmlText(phoneList.join(' / '));
  const transportDisplay = cleanHtmlText(data.transportName || data.transporterName || '');
  const packedByDisplay = cleanHtmlText(data.packedBy || '');
  const lrDisplay = cleanHtmlText(data.lrNumber || '');

  const billDiscountPaise = data.additionalDiscountPaise || data.invoiceDiscountPaise || 0;
  const freightPaise = data.freightChargesPaise || 0;
  const transportPaise = data.transportChargesPaise || 0;
  const packingPaise = data.packingChargesPaise || 0;
  const hasBreakdown =
    data.discountPaise > 0 ||
    billDiscountPaise > 0 ||
    freightPaise > 0 ||
    transportPaise > 0 ||
    packingPaise > 0;

  const rawPaidPaise =
    data.paidPaise !== undefined ? data.paidPaise : data.cashTenderedPaise || 0;
  const paidPaise = Math.max(0, Math.min(data.totalPaise, Number(rawPaidPaise || 0)));
  const balanceDuePaise =
    paidPaise > 0
      ? Math.max(0, Number(data.balanceDuePaise ?? data.totalPaise - paidPaise))
      : 0;

  const docTitle = buildMemoDocumentTitleSlug(data);

  const itemRowsHtml = data.items
    .map((it, idx) => {
      const varParts = [
        it.variantType && it.variantType !== 'Standard' ? it.variantType : '',
        it.variantSize && it.variantSize !== 'Standard' ? it.variantSize : '',
      ].filter(Boolean);
      const itemLabel = cleanHtmlText(formatBillingItemLabel(it.name));
      const isReturn = Number(it.qty || 0) < 0 || Number(it.unitRatePaise || 0) < 0;
      const returnBadge = isReturn
        ? '<span style="display:inline-block;margin-left:4px;padding:0 4px;font-size:9px;font-weight:700;border:1px solid #B91C1C;color:#B91C1C;border-radius:2px;">RETURNED</span>'
        : '';
      const varSub =
        varParts.length > 0
          ? `<div class="var-sub">${cleanHtmlText(varParts.join(' - '))}</div>`
          : '';
      const discText =
        it.discountPaise && it.discountPaise > 0
          ? it.discountType === 'FLAT'
            ? formatInrHtml(it.discountPaise, false)
            : `${it.discountValue || 0}%`
          : '&mdash;';

      return `
      <tr>
        <td class="c">${idx + 1}</td>
        <td>
          <div class="item-name">${itemLabel}${returnBadge}</div>
          ${varSub}
        </td>
        <td class="r num">${it.qty}</td>
        <td class="c">${cleanHtmlText(it.uom || 'PCS')}</td>
        <td class="r num">${formatInrHtml(it.unitRatePaise, false)}</td>
        <td class="r num">${discText}</td>
        <td class="r num bold">${formatInrHtml(it.totalPaise, false)}</td>
      </tr>`;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(docTitle)}</title>
<style>
  :root { color-scheme: light only; }
  @page { size: A5 portrait; margin: 6mm; }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    background: #FFFFFF !important;
    color: #000000 !important;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
    font-size: 12.5px;
    line-height: 1.35;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  .doc { width: 100%; background: #FFFFFF; color: #000000; }
  .num { font-variant-numeric: tabular-nums; text-align: right; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; }
  .bold { font-weight: 700; }
  .c { text-align: center; }
  .r { text-align: right; }
  .dup-banner {
    border: 1px solid #000000;
    text-align: center;
    font-weight: 700;
    font-size: 11px;
    padding: 3px;
    margin-bottom: 6px;
    letter-spacing: 0.05em;
  }
  .top-head {
    display: flex;
    justify-content: space-between;
    align-items: flex-start;
    gap: 10px;
    border-bottom: 2px solid #000000;
    padding-bottom: 7px;
    margin-bottom: 8px;
  }
  .store-name {
    font-size: 21px;
    font-weight: 800;
    color: #000000;
    text-transform: uppercase;
    letter-spacing: 0.02em;
    line-height: 1.15;
  }
  .doc-meta {
    text-align: right;
    flex-shrink: 0;
    font-size: 13px;
    font-weight: 700;
    color: #000000;
    line-height: 1.35;
  }
  .doc-no {
    font-size: 14px;
    font-weight: 800;
    color: #000000;
  }
  .party-grid {
    display: grid;
    grid-template-columns: 1.35fr 0.95fr;
    gap: 8px;
    background: #f5f5f5 !important;
    border: 1.5px solid #000000;
    padding: 6px 8px;
    margin-bottom: 7px;
    font-size: 12px;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  .party-name {
    font-size: 14.5px;
    font-weight: 800;
    color: #000000;
  }
  .meta-line {
    margin-top: 2px;
    color: #000000;
  }
  .lbl {
    font-weight: 700;
    color: #111827;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 7px;
  }
  thead { display: table-header-group; }
  th, td {
    border: 1px solid #475569;
    padding: 4px 5px;
    vertical-align: top;
    color: #000000;
    font-size: 12.5px;
  }
  th {
    background: #eaeaea !important;
    border-top: 1.5px solid #000000;
    border-bottom: 1.5px solid #000000;
    font-weight: 700;
    font-size: 12px;
    color: #000000;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  tbody tr:nth-child(even) { background: #F8FAFC; }
  tr, .totals-wrap { break-inside: avoid; page-break-inside: avoid; }
  .item-name { font-weight: 600; color: #000000; }
  .var-sub { font-size: 11px; color: #334155; margin-top: 1px; }
  .totals-wrap {
    display: flex;
    justify-content: flex-end;
    margin-bottom: 6px;
  }
  .totals-box {
    width: 58%;
    border: 1px solid #475569;
    padding: 6px 8px;
    font-size: 12.5px;
  }
  .tot-row {
    display: flex;
    justify-content: space-between;
    padding: 2px 0;
  }
  .tot-grand {
    background: #efefef !important;
    border: 2px solid #000000;
    margin-top: 5px;
    padding: 6px 8px;
    font-size: 16px;
    font-weight: 800;
    color: #000000;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  .tot-paid {
    border-top: 1px dashed #94A3B8;
    margin-top: 4px;
    padding-top: 4px;
    font-weight: 600;
  }
  .words-line {
    border-top: 1px solid #94A3B8;
    padding-top: 4px;
    font-size: 11.5px;
    font-weight: 600;
    color: #0F172A;
  }
  body, .doc, .party-grid, th, .tot-grand {
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
</style>
</head>
<body>
  <div class="doc">
    ${data.isDuplicate ? '<div class="dup-banner">DUPLICATE COPY</div>' : ''}
    <div class="top-head">
      <div>
        <div class="store-name">${storeName}</div>
      </div>
      <div class="doc-meta">
        <div class="doc-no mono">No: ${cleanHtmlText(data.invoiceNumber)}</div>
        <div class="mono" style="margin-top:2px;">Date: ${cleanHtmlText(data.invoiceDate)}</div>
        ${data.invoiceTime ? `<div class="mono">Time: ${cleanHtmlText(data.invoiceTime)}</div>` : ''}
      </div>
    </div>

    <div class="party-grid">
      <div>
        <div class="party-name">${customerName}</div>
        ${customerArea ? `<div class="meta-line"><span class="lbl">Area:</span> ${customerArea}</div>` : ''}
        ${phonesDisplay ? `<div class="meta-line mono"><span class="lbl">Contact:</span> ${phonesDisplay}</div>` : ''}
      </div>
      <div class="r">
        ${transportDisplay ? `<div class="meta-line"><span class="lbl">Transport:</span> ${transportDisplay}</div>` : ''}
        ${lrDisplay ? `<div class="meta-line mono"><span class="lbl">LR:</span> ${lrDisplay}</div>` : ''}
        ${packedByDisplay ? `<div class="meta-line"><span class="lbl">Packed By:</span> ${packedByDisplay}</div>` : ''}
        <div class="meta-line"><span class="lbl">Mode:</span> ${cleanHtmlText(data.paymentMode || 'CASH')}</div>
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th class="c" style="width:26px;">#</th>
          <th style="text-align:left;">Item</th>
          <th class="r" style="width:46px;">Qty</th>
          <th class="c" style="width:44px;">Unit</th>
          <th class="r" style="width:68px;">Rate</th>
          <th class="r" style="width:48px;">Disc</th>
          <th class="r" style="width:82px;">Amount</th>
        </tr>
      </thead>
      <tbody>
        ${itemRowsHtml}
      </tbody>
    </table>

    <div class="totals-wrap">
      <div class="totals-box">
        ${hasBreakdown ? `<div class="tot-row"><span>Subtotal</span><span class="num">${formatInrHtml(data.subtotalPaise)}</span></div>` : ''}
        ${data.discountPaise > 0 ? `<div class="tot-row"><span>Line Discounts</span><span class="num">-${formatInrHtml(data.discountPaise)}</span></div>` : ''}
        ${billDiscountPaise > 0 ? `<div class="tot-row"><span>Discount</span><span class="num">-${formatInrHtml(billDiscountPaise)}</span></div>` : ''}
        ${freightPaise > 0 ? `<div class="tot-row"><span>Freight</span><span class="num">+${formatInrHtml(freightPaise)}</span></div>` : ''}
        ${transportPaise > 0 ? `<div class="tot-row"><span>Transport</span><span class="num">+${formatInrHtml(transportPaise)}</span></div>` : ''}
        ${packingPaise > 0 ? `<div class="tot-row"><span>Packing</span><span class="num">+${formatInrHtml(packingPaise)}</span></div>` : ''}
        <div class="tot-row tot-grand">
          <span>Grand Total</span>
          <span class="num">${formatInrHtml(data.totalPaise)}</span>
        </div>
        ${
          paidPaise > 0
            ? `<div class="tot-row tot-paid"><span>Paid</span><span class="num">${formatInrHtml(paidPaise)}</span></div>
               ${balanceDuePaise > 0 ? `<div class="tot-row bold"><span>Balance Due</span><span class="num">${formatInrHtml(balanceDuePaise)}</span></div>` : ''}`
            : ''
        }
      </div>
    </div>

    <div class="words-line">
      Amount in Words: ${escapeHtml(amountInIndianWords(data.totalPaise))}
    </div>
  </div>
</body>
</html>`;
}


/**
 * Self-contained A4 (210x297mm) & A5 (148x210mm) HTML Invoice/Estimate print renderer
 * for isolated iframe printing (strict light-mode, zero dark bleed, English fields only).
 */
export function buildA4InvoiceHtml(
  invoice: FlexibleVoucher,
  store: PrintStoreMetaInput = {},
  format: 'MEMO_100x148' | 'A4' | 'A5' = 'A4'
): string {
  const data = normalizeVoucherData(invoice);
  if (format === 'MEMO_100x148' && data.invoiceType !== 'PAKKA_GST') {
    return buildEstimateMemoHtml(data, store);
  }
  if (format === 'A5' && data.invoiceType !== 'PAKKA_GST') {
    return buildA5MemoHtml(data, store);
  }
  const storeInfo = normalizeStoreMeta(store, data);
  const isA5 = format === 'A5';
  const isTax = data.invoiceType === 'PAKKA_GST';
  const profCfg = ((invoice as any)?.profileConfig || store?.profile_config || {}) as Record<string, unknown>;
  const advTax = isTax && profCfg.enable_advanced_tax_invoice === true;
  const extPricing = profCfg.enable_extended_pricing === true;

  const storeName = escapeHtml(storeInfo.name);
  const storeAddress = escapeHtml(storeInfo.address);
  const storePhone = escapeHtml(storeInfo.phone);
  const storeGstin = isTax ? escapeHtml(storeInfo.gstin) : '';
  const stateName = escapeHtml(storeInfo.stateName);
  const stateCode = escapeHtml(storeInfo.stateCode);

  const customerName = cleanHtmlText(
    (isTax && data.customerLegalName ? data.customerLegalName : data.customerName) ||
      'Counter Cash Customer'
  );
  const customerAddress = cleanHtmlText(data.customerAddress || '');
  const customerShipping = cleanHtmlText(data.customerShippingAddress || '');
  const customerPhone = cleanHtmlText(data.customerWhatsapp || data.customerPhone || '');
  const customerGstin = isTax ? cleanHtmlText(data.customerGstin || '') : '';

  const isInter = isTax && Boolean(data.igstPaise > 0);
  const hsnMap = new Map<
    string,
    { hsn: string; rate: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }
  >();
  if (isTax) {
    for (const it of data.items) {
      const hsn = sanitizeEnglishPrintText(it.hsn || '8536') || '8536';
      const rate = Number(it.gstRate || 0);
      const key = `${hsn}::${rate}`;
      const prev = hsnMap.get(key) || { hsn, rate, taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
      prev.taxablePaise += it.taxablePaise || 0;
      hsnMap.set(key, prev);
    }
    for (const entry of Array.from(hsnMap.values())) {
      if (isInter) {
        entry.igstPaise = computePercentagePaise(entry.taxablePaise, entry.rate);
      } else {
        const split = splitIntraStateGstPaise(entry.taxablePaise, entry.rate);
        entry.cgstPaise = split.cgstPaise;
        entry.sgstPaise = split.sgstPaise;
      }
    }
  }
  const hsnRows = Array.from(hsnMap.values()).sort((a, b) => a.hsn.localeCompare(b.hsn) || a.rate - b.rate);
  const addlDisc = data.additionalDiscountPaise || data.invoiceDiscountPaise || 0;

  const itemRowsHtml = data.items
    .map((it, idx) => {
      const itemLabel = cleanHtmlText(formatBillingItemLabel(it.name, it.variantType, it.variantSize));
      const isReturn = Number(it.qty || 0) < 0 || Number(it.unitRatePaise || 0) < 0;
      const returnBadge = isReturn
        ? '<span style="display:inline-block;margin-left:4px;padding:0 4px;font-size:9px;font-weight:700;border:1px solid #B91C1C;color:#B91C1C;border-radius:2px;">RETURNED</span>'
        : '';
      const varSub = '';
      const discText =
        it.discountPaise && it.discountPaise > 0
          ? extPricing
            ? `${Number(it.discountValue || 0)}% (${formatInrHtml(it.discountPaise, true)})`
            : it.discountType === 'FLAT'
              ? formatInrHtml(it.discountPaise, false)
              : `${it.discountValue || 0}%`
          : '&mdash;';

      return `
      <tr>
        <td class="c">${idx + 1}</td>
        <td>
          <div class="item-name">${itemLabel}${returnBadge}</div>
          ${varSub}
        </td>
        ${isTax ? `<td class="c mono">${cleanHtmlText(it.hsn || '8536')}</td>` : ''}
        <td class="r num">${it.qty}</td>
        <td class="c">${cleanHtmlText(it.uom || 'PCS')}</td>
        <td class="r num">${formatInrHtml(it.unitRatePaise, false)}</td>
        <td class="r num">${discText}</td>
        ${isTax ? `<td class="r num">${formatInrHtml(it.taxablePaise, false)}</td><td class="c num">${it.gstRate}%</td>` : ''}
        <td class="r num bold">${formatInrHtml(it.totalPaise, false)}</td>
      </tr>`;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${cleanHtmlText(data.invoiceNumber)}</title>
<style>
  :root { color-scheme: light only; }
  @page {
    size: ${isA5 ? 'A5' : 'A4'} portrait;
    margin: ${isA5 ? '8mm' : '10mm'};
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
    color: #000000 !important;
    background: #FFFFFF !important;
    font-size: ${isA5 ? '9px' : '10.5px'};
    line-height: 1.35;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  .doc { width: 100%; background: #FFFFFF; }
  .num { font-variant-numeric: tabular-nums; text-align: right; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; }
  .bold { font-weight: 700; }
  .muted { color: #334155; }
  .c { text-align: center; }
  .r { text-align: right; }
  .dup-banner {
    background: #FEF2F2;
    border: 1.5px solid #DC2626;
    color: #B91C1C;
    text-align: center;
    font-weight: 700;
    font-size: 9px;
    letter-spacing: 0.08em;
    padding: 4px;
    margin-bottom: 6px;
  }
  .header-box {
    border: 1px solid #334155;
    background: #F8FAFC;
    padding: ${isA5 ? '6px 8px' : '8px 10px'};
    display: flex;
    justify-content: space-between;
    align-items: center;
    margin-bottom: 6px;
  }
  .brand-left { display: flex; align-items: center; gap: 10px; }
  .doc-title {
    font-size: ${isA5 ? '14px' : '17px'};
    font-weight: 800;
    letter-spacing: 0.04em;
    color: #000000;
    margin: 0;
  }
  .doc-sub {
    font-size: ${isA5 ? '8px' : '9.5px'};
    color: #334155;
    margin: 1px 0 0 0;
  }
  .copy-tag {
    display: inline-block;
    border: 1px solid #64748B;
    background: #FFFFFF;
    padding: 2px 6px;
    border-radius: 3px;
    font-size: ${isA5 ? '8px' : '9px'};
    font-weight: 700;
    color: #0F172A;
    text-transform: uppercase;
  }
  .meta-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    border: 1px solid #475569;
    margin-bottom: 6px;
  }
  .meta-cell { padding: ${isA5 ? '6px 8px' : '8px 10px'}; }
  .meta-cell:first-child { border-right: 1px solid #475569; }
  .seller-name {
    font-size: ${isA5 ? '11px' : '13px'};
    font-weight: 700;
    color: #000000;
    margin-bottom: 2px;
  }
  .meta-kv {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px 8px;
  }
  .kv-lbl {
    display: block;
    font-size: ${isA5 ? '7.5px' : '9px'};
    color: #475569;
    text-transform: uppercase;
    font-weight: 600;
  }
  .kv-val { font-weight: 700; color: #000000; }
  .buyer-box {
    border: 1px solid #475569;
    padding: ${isA5 ? '6px 8px' : '7px 10px'};
    margin-bottom: 6px;
    display: grid;
    grid-template-columns: 1.2fr 0.8fr;
    gap: 8px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 6px;
  }
  thead { display: table-header-group; }
  th, td {
    border: 1px solid #94A3B8;
    padding: ${isA5 ? '3.5px 4px' : '5px 6px'};
    vertical-align: top;
    color: #000000;
  }
  th {
    background: #F1F5F9;
    color: #0F172A;
    font-weight: 700;
    font-size: ${isA5 ? '8px' : '9.5px'};
    border-color: #475569;
  }
  tbody tr:nth-child(even) { background: #F8FAFC; }
  tr, .totals-block, .words-block, .hsn-summary-block, .signature-block {
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .item-name { font-weight: 600; color: #000000; }
  .var-sub { font-size: ${isA5 ? '7.5px' : '9px'}; color: #334155; }
  .totals-block {
    display: grid;
    grid-template-columns: 1.15fr 0.85fr;
    border: 1px solid #475569;
    margin-bottom: 6px;
  }
  .totals-left {
    padding: ${isA5 ? '6px 8px' : '8px 10px'};
    border-right: 1px solid #475569;
    font-size: ${isA5 ? '8px' : '9.5px'};
    color: #334155;
  }
  .totals-right { padding: ${isA5 ? '6px 8px' : '8px 10px'}; }
  .tot-row { display: flex; justify-content: space-between; padding: 1.5px 0; }
  .tot-grand {
    border-top: 1.5px solid #000000;
    margin-top: 4px;
    padding-top: 4px;
    font-size: ${isA5 ? '11px' : '12.5px'};
    font-weight: 700;
    color: ${isTax ? '#1D4ED8' : '#000000'};
  }
  .words-block {
    border: 1px solid #475569;
    background: #F8FAFC;
    padding: ${isA5 ? '4px 8px' : '5px 10px'};
    font-weight: 600;
    margin-bottom: 6px;
  }
  .hsn-summary-block { margin-bottom: 6px; }
  .hsn-title {
    font-weight: 700;
    font-size: ${isA5 ? '8px' : '9.5px'};
    background: #F1F5F9;
    border: 1px solid #475569;
    border-bottom: 0;
    padding: 3px 6px;
    text-transform: uppercase;
  }
  .signature-block {
    display: grid;
    grid-template-columns: 1fr 1fr;
    border: 1px solid #475569;
  }
  .sig-box {
    padding: ${isA5 ? '6px 8px' : '8px 10px'};
    height: ${isA5 ? '44px' : '54px'};
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    font-size: ${isA5 ? '8px' : '9.5px'};
  }
  .sig-box:first-child {
    border-right: 1px solid #475569;
    justify-content: flex-end;
    color: #334155;
  }
</style>
</head>
<body>
  <div class="doc">
    ${data.isDuplicate ? '<div class="dup-banner">*** DUPLICATE COPY — ISSUED FOR REFERENCE / RECORD ***</div>' : ''}
    <div class="header-box">
      <div class="brand-left">
        <svg width="${isA5 ? '22' : '26'}" height="${isA5 ? '22' : '26'}" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="2" y="3" width="5" height="18" fill="#0F172A" />
          <rect x="9.5" y="7" width="5" height="14" fill="#2563EB" />
          <rect x="17" y="3" width="5" height="18" fill="#0F172A" />
        </svg>
        <div>
          <h1 class="doc-title">${isTax ? 'TAX INVOICE' : 'ESTIMATE MEMO'}</h1>
          <p class="doc-sub">${
            isTax
              ? 'Issued under Section 31 of CGST Act, 2017'
              : 'Commercial Estimate &amp; Dispatch Memo &mdash; Non-Statutory'
          }</p>
        </div>
      </div>
      <div class="r">
        <span class="copy-tag">${
          data.isDuplicate
            ? 'Duplicate Copy'
            : isTax
              ? 'Original for Recipient'
              : 'Commercial Copy'
        }</span>
        <div class="muted mono" style="font-size:8px;margin-top:2px;">${format} Format</div>
      </div>
    </div>

    <div class="meta-grid">
      <div class="meta-cell">
        <div class="seller-name">${storeName}</div>
        ${storeAddress ? `<div class="muted">${storeAddress}</div>` : ''}
        ${storePhone ? `<div class="muted">Ph: ${storePhone}</div>` : ''}
        ${isTax && storeGstin ? `<div class="bold mono" style="margin-top:2px;">GSTIN: ${storeGstin}</div>` : ''}
        ${isTax ? `<div class="muted">State: ${stateName} (Code: ${stateCode})</div>` : ''}
      </div>
      <div class="meta-cell">
        <div class="meta-kv">
          <div>
            <span class="kv-lbl">Document No</span>
            <span class="kv-val mono">${cleanHtmlText(data.invoiceNumber)}</span>
          </div>
          <div>
            <span class="kv-lbl">Date</span>
            <span class="kv-val mono">${cleanHtmlText(data.invoiceDate)}</span>
          </div>
          <div>
            <span class="kv-lbl">Payment Mode</span>
            <span class="kv-val">${cleanHtmlText(data.paymentMode || 'CASH')}</span>
          </div>
          ${
            isTax
              ? `<div>
                   <span class="kv-lbl">Place of Supply</span>
                   <span class="kv-val">${cleanHtmlText(data.placeOfSupply || `${data.customerState || storeInfo.stateName} (${data.customerStateCode || storeInfo.stateCode})`)}</span>
                 </div>`
              : `<div>
                   <span class="kv-lbl">Document Type</span>
                   <span class="kv-val">Estimate Memo</span>
                 </div>`
          }
          ${
            data.transporterName || data.lrNumber
              ? `<div style="grid-column:span 2;margin-top:2px;">
                   <span class="kv-lbl">Dispatch / LR</span>
                   <span class="mono">${cleanHtmlText([data.transporterName, data.lrNumber ? `LR: ${data.lrNumber}` : ''].filter(Boolean).join(' | '))}</span>
                 </div>`
              : ''
          }
          ${
            advTax && (invoice as any)?.ewayBillNo
              ? `<div style="grid-column:span 2;margin-top:2px;">
                   <span class="kv-lbl">E-Way Bill No</span>
                   <span class="mono bold">${cleanHtmlText((invoice as any).ewayBillNo)}</span>
                 </div>`
              : ''
          }
          ${
            advTax && (invoice as any)?.customerPoNo
              ? `<div style="grid-column:span 2;margin-top:2px;">
                   <span class="kv-lbl">Customer PO</span>
                   <span class="mono">${cleanHtmlText((invoice as any).customerPoNo)}${(invoice as any)?.customerPoDate ? ` (${cleanHtmlText((invoice as any).customerPoDate)})` : ''}</span>
                 </div>`
              : ''
          }
        </div>
      </div>
    </div>

    <div class="buyer-box">
      <div>
        <span class="kv-lbl">${advTax ? 'Bill To (Buyer)' : isTax ? 'Billed To (Buyer)' : 'Customer'}</span>
        <div class="bold" style="font-size:${isA5 ? '10px' : '12px'};margin-top:1px;">${customerName}</div>
        ${
          advTax && (invoice as any)?.billToAddress
            ? `<div class="muted">${cleanHtmlText((invoice as any).billToAddress)}</div>`
            : customerAddress
              ? `<div class="muted">${customerAddress}</div>`
              : ''
        }
        ${
          advTax && (invoice as any)?.shipToAddress
            ? `<div class="muted" style="margin-top:3px;"><strong style="color:#0F172A;">Ship To:</strong> ${cleanHtmlText((invoice as any).shipToAddress)}</div>`
            : customerShipping && customerShipping !== customerAddress
              ? `<div class="muted">Ship To: ${customerShipping}</div>`
              : ''
        }
        ${customerPhone ? `<div class="muted">Contact: ${customerPhone}</div>` : ''}
      </div>
      <div>
        ${
          isTax
            ? `${customerGstin ? `<div class="bold mono">Buyer GSTIN: ${customerGstin}</div>` : '<div class="muted">Unregistered Consumer (B2C)</div>'}
               <div class="muted">State: ${cleanHtmlText(data.customerState || storeInfo.stateName)} (${cleanHtmlText(data.customerStateCode || storeInfo.stateCode)})</div>`
            : `<div class="muted">Area / Location: ${cleanHtmlText(data.customerState || 'Local')}</div>`
        }
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th class="c" style="width:24px;">#</th>
          <th style="text-align:left;">Description of Goods</th>
          ${isTax ? '<th class="c" style="width:52px;">HSN</th>' : ''}
          <th class="r" style="width:42px;">Qty</th>
          <th class="c" style="width:38px;">Unit</th>
          <th class="r" style="width:62px;">Rate</th>
          <th class="r" style="width:46px;">Disc</th>
          ${isTax ? '<th class="r" style="width:66px;">Taxable</th><th class="c" style="width:38px;">GST %</th>' : ''}
          <th class="r" style="width:74px;">Amount</th>
        </tr>
      </thead>
      <tbody>
        ${itemRowsHtml}
      </tbody>
    </table>

    <div class="totals-block">
      <div class="totals-left">
        ${
          advTax &&
          (invoice as any)?.showBankDetails !== false &&
          (invoice as any)?.show_bank_details !== false &&
          (store?.bank_name || store?.bank_account_no || store?.bank_ifsc || store?.upi_id)
            ? `<div style="margin-bottom:6px;padding-bottom:5px;border-bottom:1px dashed #CBD5E1;">
                 <div class="bold" style="color:#000000;margin-bottom:2px;">Bank Account Details</div>
                 ${store?.bank_name ? `<div>Bank: <strong>${cleanHtmlText(store.bank_name)}</strong>${store?.bank_branch ? ` (${cleanHtmlText(store.bank_branch)})` : ''}</div>` : ''}
                 ${store?.bank_account_no ? `<div class="mono">A/c No: <strong>${cleanHtmlText(store.bank_account_no)}</strong>${store?.bank_ifsc ? ` | IFSC: <strong>${cleanHtmlText(store.bank_ifsc)}</strong>` : ''}</div>` : store?.bank_ifsc ? `<div class="mono">IFSC: <strong>${cleanHtmlText(store.bank_ifsc)}</strong></div>` : ''}
                 ${store?.upi_id ? `<div class="mono">UPI ID: ${cleanHtmlText(store.upi_id)}</div>` : ''}
               </div>`
            : ''
        }
        <div class="bold" style="color:#000000;margin-bottom:3px;">Terms &amp; Conditions</div>
        ${
          advTax && ((invoice as any)?.termsConditions || store?.default_terms_conditions)
            ? String((invoice as any)?.termsConditions || store?.default_terms_conditions)
                .split(/\r?\n/)
                .filter((line) => line.trim().length > 0)
                .map((line) => `<div>${cleanHtmlText(line)}</div>`)
                .join('')
            : `<div>1. Goods once sold will not be taken back without valid bill.</div>
               <div>2. Subject to local jurisdiction.</div>`
        }
      </div>
      <div class="totals-right">
        <div class="tot-row"><span class="muted">Gross Subtotal</span><span class="num">${formatInrHtml(data.subtotalPaise)}</span></div>
        ${data.discountPaise > 0 ? `<div class="tot-row"><span class="muted">Line Discounts</span><span class="num">-${formatInrHtml(data.discountPaise)}</span></div>` : ''}
        ${addlDisc > 0 ? `<div class="tot-row"><span class="muted">Discount</span><span class="num">-${formatInrHtml(addlDisc)}</span></div>` : ''}
        ${data.freightChargesPaise && data.freightChargesPaise > 0 ? `<div class="tot-row"><span class="muted">Freight Charges</span><span class="num">+${formatInrHtml(data.freightChargesPaise)}</span></div>` : ''}
        ${
          advTax && Number((invoice as any)?.freightGstPaise || 0) > 0
            ? `<div class="tot-row"><span class="muted">Freight GST (${Number((invoice as any)?.freightGstPercent || 0)}%)</span><span class="num">+${formatInrHtml(Number((invoice as any)?.freightGstPaise || 0))}</span></div>`
            : ''
        }
        ${data.transportChargesPaise && data.transportChargesPaise > 0 ? `<div class="tot-row"><span class="muted">Transport Charges</span><span class="num">+${formatInrHtml(data.transportChargesPaise)}</span></div>` : ''}
        ${data.packingChargesPaise && data.packingChargesPaise > 0 ? `<div class="tot-row"><span class="muted">Packing Charges</span><span class="num">+${formatInrHtml(data.packingChargesPaise)}</span></div>` : ''}
        ${
          isTax
            ? `<div class="tot-row"><span class="muted">CGST</span><span class="num">${formatInrHtml(data.cgstPaise)}</span></div>
               <div class="tot-row"><span class="muted">SGST</span><span class="num">${formatInrHtml(data.sgstPaise)}</span></div>
               ${data.igstPaise > 0 ? `<div class="tot-row"><span class="muted">IGST</span><span class="num">${formatInrHtml(data.igstPaise)}</span></div>` : ''}`
            : ''
        }
        ${data.roundOffPaise !== 0 ? `<div class="tot-row"><span class="muted">Round Off</span><span class="num">${formatInrHtml(data.roundOffPaise)}</span></div>` : ''}
        <div class="tot-row tot-grand">
          <span>${isTax ? 'INVOICE TOTAL' : 'ESTIMATE TOTAL'}</span>
          <span class="num">${formatInrHtml(data.totalPaise)}</span>
        </div>
        ${data.cashTenderedPaise && data.cashTenderedPaise > 0 ? `<div class="tot-row"><span class="muted">Paid Applied</span><span class="num">${formatInrHtml(data.cashTenderedPaise)}</span></div>` : ''}
        ${data.balanceDuePaise && data.balanceDuePaise > 0 ? `<div class="tot-row bold"><span>Balance Due</span><span class="num">${formatInrHtml(data.balanceDuePaise)}</span></div>` : ''}
      </div>
    </div>

    <div class="words-block">
      Amount in Words: ${escapeHtml(amountInIndianWords(data.totalPaise))}
    </div>

    ${
      isTax && hsnRows.length > 0
        ? `<div class="hsn-summary-block">
             <div class="hsn-title">HSN / SAC Tax Summary</div>
             <table style="margin-bottom:0;">
               <thead>
                 <tr>
                   <th style="text-align:left;">HSN</th>
                   <th class="c">GST %</th>
                   <th class="r">Taxable</th>
                   ${
                     isInter
                       ? '<th class="r">IGST</th>'
                       : '<th class="r">CGST</th><th class="r">SGST</th>'
                   }
                   <th class="r">Total Tax</th>
                 </tr>
               </thead>
               <tbody>
                 ${hsnRows
                   .map(
                     (h) => `
                   <tr>
                     <td class="mono">${escapeHtml(h.hsn)}</td>
                     <td class="c num">${h.rate}%</td>
                     <td class="r num">${formatInrHtml(h.taxablePaise, false)}</td>
                     ${
                       isInter
                         ? `<td class="r num">${formatInrHtml(h.igstPaise, false)}</td>`
                         : `<td class="r num">${formatInrHtml(h.cgstPaise, false)}</td><td class="r num">${formatInrHtml(h.sgstPaise, false)}</td>`
                     }
                     <td class="r num bold">${formatInrHtml(h.cgstPaise + h.sgstPaise + h.igstPaise, false)}</td>
                   </tr>`
                   )
                   .join('')}
               </tbody>
             </table>
           </div>`
        : ''
    }

    <div class="signature-block">
      <div class="sig-box">Receiver Signature / Acceptance</div>
      <div class="sig-box r" style="height:auto;min-height:${isA5 ? '52px' : '64px'};">
        <div class="bold">For ${storeName}</div>
        ${
          advTax &&
          (invoice as any)?.showStampSignature !== false &&
          typeof store?.stamp_signature_data_url === 'string' &&
          /^data:image\/(png|webp|jpeg);base64,/i.test(store.stamp_signature_data_url)
            ? `<div style="margin:3px 0;display:flex;justify-content:flex-end;">
                 <img src="${store.stamp_signature_data_url}" alt="Stamp & Signature" style="max-height:42px;max-width:130px;object-fit:contain;" />
               </div>`
            : ''
        }
        <div class="muted">Authorized Signatory</div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

export type B2BDocType = 'QUOTATION' | 'PROFORMA_INVOICE' | 'PURCHASE_ORDER' | 'CUSTOMER_PO';

export function buildB2BDocumentHtml(
  doc: FlexibleVoucher & { docType?: B2BDocType; doc_type?: B2BDocType },
  store: PrintStoreMetaInput = {}
): string {
  const docType = (doc.docType || doc.doc_type || 'QUOTATION') as B2BDocType;
  const titleMap: Record<B2BDocType, string> = {
    QUOTATION: 'QUOTATION',
    PROFORMA_INVOICE: 'PROFORMA INVOICE',
    PURCHASE_ORDER: 'PURCHASE ORDER',
    CUSTOMER_PO: 'CUSTOMER PURCHASE ORDER',
  };
  const subMap: Record<B2BDocType, string> = {
    QUOTATION: 'Commercial Price Quotation — Non-Posting Document',
    PROFORMA_INVOICE: 'Proforma Invoice — Non-Statutory Reference',
    PURCHASE_ORDER: 'Supplier Purchase Order — Non-Posting Document',
    CUSTOMER_PO: 'Received Customer Purchase Order — Non-Posting Document',
  };

  const docTitle = titleMap[docType] || 'QUOTATION';
  const docSub = subMap[docType] || 'Commercial B2B Document';

  const forcedTaxLike = {
    ...doc,
    invoiceType: 'PAKKA_GST' as const,
    invoice_type: 'PAKKA_GST' as const,
    profileConfig: {
      ...(doc as any).profileConfig,
      ...(store.profile_config || {}),
      enable_advanced_tax_invoice: true,
    },
  };
  const baseHtml = buildA4InvoiceHtml(forcedTaxLike, store, 'A4');
  return baseHtml
    .replace('<h1 class="doc-title">TAX INVOICE</h1>', `<h1 class="doc-title">${docTitle}</h1>`)
    .replace('Issued under Section 31 of CGST Act, 2017', escapeHtml(docSub))
    .replace('Original for Recipient', 'Commercial Copy')
    .replace('<span>INVOICE TOTAL</span>', `<span>${docTitle} TOTAL</span>`);
}

/**
 * Self-contained 80mm / 58mm thermal receipt HTML generator for isolated iframe printing.
 * Accepts `'80mm' | '58mm'` or numeric `80 | 58`.
 */
export function buildThermalReceiptHtml(
  invoice: FlexibleVoucher,
  store: PrintStoreMetaInput = {},
  width: '80mm' | '58mm' | 80 | 58 = '80mm'
): string {
  const voucher = normalizeVoucherData(invoice);
  const storeInfo = normalizeStoreMeta(store, voucher);
  const widthMm: 80 | 58 = width === 58 || width === '58mm' ? 58 : 80;
  const isTax = voucher.invoiceType === 'PAKKA_GST';
  const isNarrow = widthMm === 58;
  const pageMargin = isNarrow ? '1.5mm' : '2mm';

  const storeName = storeInfo.name.toUpperCase();
  const storeAddress = storeInfo.address;
  const storePhone = storeInfo.phone;
  const storeGstin = isTax ? storeInfo.gstin : '';

  const customerName = sanitizeEnglishPrintText(
    (isTax && voucher.customerLegalName ? voucher.customerLegalName : voucher.customerName) ||
      'Counter Cash Customer'
  );
  const customerPhone = sanitizeEnglishPrintText(voucher.customerWhatsapp || voucher.customerPhone || '');
  const customerGstin = isTax ? sanitizeEnglishPrintText(voucher.customerGstin || '') : '';
  const addlDisc = voucher.additionalDiscountPaise || voucher.invoiceDiscountPaise || 0;

  const isInter = isTax && Boolean(voucher.igstPaise > 0);
  const thermalGstSlabs: Array<{ rate: number; taxablePaise: number; taxPaise: number }> = [];
  if (isTax) {
    const slabMap = new Map<number, number>();
    for (const it of voucher.items) {
      const rate = Number(it.gstRate || 0);
      slabMap.set(rate, (slabMap.get(rate) || 0) + (it.taxablePaise || 0));
    }
    for (const [rate, taxablePaise] of Array.from(slabMap.entries()).sort((a, b) => a[0] - b[0])) {
      let taxPaise = 0;
      if (isInter) {
        taxPaise = computePercentagePaise(taxablePaise, rate);
      } else {
        const s = splitIntraStateGstPaise(taxablePaise, rate);
        taxPaise = s.cgstPaise + s.sgstPaise;
      }
      thermalGstSlabs.push({ rate, taxablePaise, taxPaise });
    }
  }

  const itemRows = voucher.items
    .map((it, idx) => {
      const varParts = [
        it.variantType && it.variantType !== 'Standard' ? it.variantType : '',
        it.variantSize && it.variantSize !== 'Standard' ? it.variantSize : '',
      ].filter(Boolean);
      const itemTitle =
        varParts.length > 0
          ? `${idx + 1}. ${sanitizeEnglishPrintText(it.name)} (${sanitizeEnglishPrintText(varParts.join(' '))})`
          : `${idx + 1}. ${sanitizeEnglishPrintText(it.name)}`;

      const qtyRate = `${it.qty} ${sanitizeEnglishPrintText(it.uom || 'PCS')} x Rs.${toRupees(it.unitRatePaise)}`;
      const lineAmt = formatRsPlain(it.totalPaise);
      const metaParts: string[] = [];
      if (it.discountPaise && it.discountPaise > 0) {
        metaParts.push(
          it.discountType === 'FLAT'
            ? `Disc: -${formatRsPlain(it.discountPaise)}`
            : `Disc ${it.discountValue || 0}%: -${formatRsPlain(it.discountPaise)}`
        );
      }
      if (isTax && it.hsn) {
        metaParts.push(`HSN ${sanitizeEnglishPrintText(it.hsn)} (${it.gstRate || 0}%)`);
      }

      return `
      <div class="item-row">
        <div class="item-name">${escapeHtml(itemTitle)}</div>
        <div class="item-calc">
          <span class="qty-rate">${escapeHtml(qtyRate)}</span>
          <span class="amt num">${escapeHtml(lineAmt)}</span>
        </div>
        ${metaParts.length > 0 ? `<div class="item-meta">${escapeHtml(metaParts.join(' | '))}</div>` : ''}
      </div>`;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${cleanHtmlText(voucher.invoiceNumber)}</title>
<style>
  :root { color-scheme: light only; }
  @page {
    size: ${widthMm}mm auto;
    margin: ${pageMargin};
  }
  * { box-sizing: border-box; }
  html, body {
    margin: 0;
    padding: 0;
    width: ${isNarrow ? '54mm' : '74mm'};
    font-family: ui-monospace, "Cascadia Mono", Consolas, "Courier New", monospace;
    font-size: ${isNarrow ? '10px' : '11px'};
    line-height: 1.32;
    color: #000000 !important;
    background: #FFFFFF !important;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  .slip { width: 100%; }
  .center { text-align: center; }
  .bold { font-weight: 700; }
  .num { font-variant-numeric: tabular-nums; text-align: right; }
  .store-name {
    font-size: ${isNarrow ? '12px' : '14px'};
    font-weight: 800;
    letter-spacing: 0.03em;
  }
  .doc-banner {
    font-size: ${isNarrow ? '11px' : '13px'};
    font-weight: 800;
    text-align: center;
    letter-spacing: 0.06em;
    padding: 2px 0;
  }
  .sep-dbl { border-top: 2px solid #000000; margin: 4px 0; }
  .sep-thin { border-top: 1px dashed #334155; margin: 4px 0; }
  .kv {
    display: flex;
    justify-content: space-between;
    gap: 6px;
    padding: 1px 0;
  }
  .item-row { padding: 3px 0; border-bottom: 1px dotted #CBD5E1; break-inside: avoid; page-break-inside: avoid; }
  .item-name { font-weight: 700; word-break: break-word; }
  .item-calc {
    display: flex;
    justify-content: space-between;
    gap: 6px;
    padding-left: 6px;
  }
  .item-meta {
    font-size: ${isNarrow ? '9px' : '10px'};
    color: #334155;
    padding-left: 6px;
  }
  .grand {
    font-size: ${isNarrow ? '12px' : '13.5px'};
    font-weight: 800;
    padding: 2px 0;
  }
  .totals-block, .signature-block { break-inside: avoid; page-break-inside: avoid; }
</style>
</head>
<body>
  <div class="slip">
    <div class="center store-name">${escapeHtml(storeName)}</div>
    ${storeAddress ? `<div class="center">${escapeHtml(storeAddress)}</div>` : ''}
    ${storePhone ? `<div class="center">Ph: ${escapeHtml(storePhone)}</div>` : ''}
    ${isTax && storeGstin ? `<div class="center bold">GSTIN: ${escapeHtml(storeGstin)}</div>` : ''}

    <div class="sep-dbl"></div>
    ${voucher.isDuplicate ? '<div class="center bold">*** DUPLICATE COPY ***</div>' : ''}
    <div class="doc-banner">${isTax ? 'TAX INVOICE' : 'ESTIMATE MEMO'}</div>
    <div class="sep-dbl"></div>

    <div class="kv bold">
      <span>No: ${cleanHtmlText(voucher.invoiceNumber)}</span>
      <span class="num">${cleanHtmlText(voucher.invoiceDate)}</span>
    </div>
    <div>Party: ${escapeHtml(customerName)}</div>
    ${customerPhone ? `<div>Mob: ${escapeHtml(customerPhone)}</div>` : ''}
    ${customerGstin ? `<div class="bold">Party GSTIN: ${escapeHtml(customerGstin)}</div>` : ''}

    <div class="sep-thin"></div>
    <div class="kv bold">
      <span>ITEM / QTY x RATE</span>
      <span>AMOUNT</span>
    </div>
    <div class="sep-thin"></div>

    ${itemRows}

    <div class="totals-block">
      <div class="sep-thin"></div>
      <div class="kv"><span>Subtotal</span><span class="num">${escapeHtml(formatRsPlain(voucher.subtotalPaise))}</span></div>
      ${voucher.discountPaise > 0 ? `<div class="kv"><span>Line Discounts</span><span class="num">-${escapeHtml(formatRsPlain(voucher.discountPaise))}</span></div>` : ''}
      ${addlDisc > 0 ? `<div class="kv"><span>Addl Discount</span><span class="num">-${escapeHtml(formatRsPlain(addlDisc))}</span></div>` : ''}
      ${voucher.freightChargesPaise && voucher.freightChargesPaise > 0 ? `<div class="kv"><span>Freight</span><span class="num">+${escapeHtml(formatRsPlain(voucher.freightChargesPaise))}</span></div>` : ''}
      ${voucher.transportChargesPaise && voucher.transportChargesPaise > 0 ? `<div class="kv"><span>Transport</span><span class="num">+${escapeHtml(formatRsPlain(voucher.transportChargesPaise))}</span></div>` : ''}
      ${voucher.packingChargesPaise && voucher.packingChargesPaise > 0 ? `<div class="kv"><span>Packing</span><span class="num">+${escapeHtml(formatRsPlain(voucher.packingChargesPaise))}</span></div>` : ''}
      ${
        isTax
          ? `${voucher.cgstPaise > 0 ? `<div class="kv"><span>CGST</span><span class="num">${escapeHtml(formatRsPlain(voucher.cgstPaise))}</span></div>` : ''}
             ${voucher.sgstPaise > 0 ? `<div class="kv"><span>SGST</span><span class="num">${escapeHtml(formatRsPlain(voucher.sgstPaise))}</span></div>` : ''}
             ${voucher.igstPaise > 0 ? `<div class="kv"><span>IGST</span><span class="num">${escapeHtml(formatRsPlain(voucher.igstPaise))}</span></div>` : ''}
             ${
               thermalGstSlabs.length > 0
                 ? `<div class="sep-thin"></div>
                    <div class="bold" style="font-size:${isNarrow ? '9px' : '10px'};">GST SUMMARY</div>
                    ${thermalGstSlabs
                      .map(
                        (s) =>
                          `<div class="kv item-meta" style="padding-left:0;"><span>${s.rate}% on ${escapeHtml(formatRsPlain(s.taxablePaise))}</span><span class="num">${escapeHtml(formatRsPlain(s.taxPaise))}</span></div>`
                      )
                      .join('')}`
                 : ''
             }`
          : ''
      }
      ${voucher.roundOffPaise !== 0 ? `<div class="kv"><span>Round Off</span><span class="num">${escapeHtml(formatRsPlain(voucher.roundOffPaise))}</span></div>` : ''}

      <div class="sep-dbl"></div>
      <div class="kv grand">
        <span>GRAND TOTAL</span>
        <span class="num">${escapeHtml(formatRsPlain(voucher.totalPaise))}</span>
      </div>
      <div class="sep-dbl"></div>
    </div>

    <div class="kv">
      <span>Mode: ${cleanHtmlText(voucher.paymentMode || 'CASH')}</span>
      <span>Items: ${voucher.items.length}</span>
    </div>
    ${voucher.cashTenderedPaise && voucher.cashTenderedPaise > 0 ? `<div class="kv"><span>Paid / Tendered</span><span class="num">${escapeHtml(formatRsPlain(voucher.cashTenderedPaise))}</span></div>` : ''}
    ${voucher.changeReturnedPaise && voucher.changeReturnedPaise > 0 ? `<div class="kv"><span>Change</span><span class="num">${escapeHtml(formatRsPlain(voucher.changeReturnedPaise))}</span></div>` : ''}
    ${voucher.balanceDuePaise && voucher.balanceDuePaise > 0 ? `<div class="kv bold"><span>BALANCE DUE</span><span class="num">${escapeHtml(formatRsPlain(voucher.balanceDuePaise))}</span></div>` : ''}

    <div class="sep-thin"></div>
    <div class="center bold" style="padding:4px 0 8px 0;">Thank you for your business!</div>
  </div>
</body>
</html>`;
}


/**
 * Generates an alignment test slip & printer calibration check for A4, A5, 80mm, or 58mm.
 */
export function buildTestPrintHtml(
  store: PrintStoreMetaInput = {},
  pageSize: PrintPageSize | PrintPaperFormat = '80mm'
): string {
  const normalized = normalizePrintPageSize(pageSize);
  const storeInfo = normalizeStoreMeta(store);
  const nowStr = new Date().toISOString().split('T')[0];

  const sampleVoucher: BillPrintData = {
    invoiceNumber: `TEST-SLIP-${normalized}`,
    invoiceType: 'KACCHA_ESTIMATE',
    invoiceDate: nowStr,
    storeName: storeInfo.name,
    storeAddress: storeInfo.address || 'Workstation Printer Test',
    storePhone: storeInfo.phone || undefined,
    customerName: `Alignment Ruler (${normalized})`,
    items: [
      {
        name:
          normalized === '58mm'
            ? '12345678901234567890123456789012'
            : '123456789012345678901234567890123456789012345678',
        uom: 'PCS',
        qty: 2,
        unitRatePaise: 12500,
        taxablePaise: 25000,
        gstRate: 0,
        totalPaise: 25000,
      },
      {
        name: '3/4" Bolt & Alignment Check <Sample>',
        uom: 'BOX',
        qty: 1,
        unitRatePaise: 50000,
        taxablePaise: 50000,
        gstRate: 0,
        totalPaise: 50000,
      },
    ],
    subtotalPaise: 75000,
    discountPaise: 0,
    taxablePaise: 0,
    cgstPaise: 0,
    sgstPaise: 0,
    igstPaise: 0,
    roundOffPaise: 0,
    totalPaise: 75000,
    paymentMode: 'TEST',
  };

  if (normalized === 'MEMO_100x148' || normalized === 'MEMO_105x188') {
    return buildEstimateMemoHtml(sampleVoucher, store);
  }
  if (normalized === 'A4' || normalized === 'A5') {
    return buildA4InvoiceHtml(sampleVoucher, store, normalized);
  }
  return buildThermalReceiptHtml(sampleVoucher, store, normalized);
}

/**
 * Generates an isolated A4 / A5 English Account Ledger Statement HTML document.
 */
export function buildLedgerStatementHtml(
  input: LedgerPrintInput,
  format: 'A4' | 'A5' = 'A4'
): string {
  const isA5 = format === 'A5';
  const storeInfo = normalizeStoreMeta(input.store);
  const rowsHtml = (input.entries || [])
    .map(
      (e) => `
      <tr>
        <td class="mono">${cleanHtmlText(e.transaction_date)}</td>
        <td class="mono bold">${cleanHtmlText(e.document_number)}</td>
        <td>${cleanHtmlText(e.document_type)}</td>
        <td>${cleanHtmlText(e.description)}</td>
        <td class="r num">${e.debit_paise > 0 ? formatInrHtml(e.debit_paise, false) : '&mdash;'}</td>
        <td class="r num">${e.credit_paise > 0 ? formatInrHtml(e.credit_paise, false) : '&mdash;'}</td>
        <td class="r num bold">${formatInrHtml(Math.abs(e.running_balance_paise), false)} ${e.running_balance_paise >= 0 ? 'Dr' : 'Cr'}</td>
      </tr>`
    )
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${cleanHtmlText(`Ledger_${input.partyName}`)}</title>
<style>
  :root { color-scheme: light only; }
  @page { size: ${format} portrait; margin: ${isA5 ? '8mm' : '10mm'}; }
  * { box-sizing: border-box; }
  html, body {
    margin: 0; padding: 0;
    font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Arial, sans-serif;
    background: #FFFFFF !important;
    color: #000000 !important;
    font-size: ${isA5 ? '8.5px' : '10px'};
    line-height: 1.35;
    -webkit-print-color-adjust: exact !important;
    print-color-adjust: exact !important;
  }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
  .mono { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-variant-numeric: tabular-nums; }
  .bold { font-weight: 700; }
  .r { text-align: right; }
  .header { border: 1px solid #475569; background: #F8FAFC; padding: 8px 10px; margin-bottom: 6px; display: flex; justify-content: space-between; align-items: flex-start; }
  .title { font-size: ${isA5 ? '13px' : '16px'}; font-weight: 800; margin: 0; color: #000000; }
  .meta { border: 1px solid #475569; padding: 7px 10px; margin-bottom: 6px; display: grid; grid-template-columns: 1.2fr 0.8fr; gap: 8px; }
  .summary-strip { border: 1px solid #475569; display: grid; grid-template-columns: repeat(4, 1fr); margin-bottom: 6px; }
  .sum-cell { padding: 5px 8px; border-right: 1px solid #CBD5E1; }
  .sum-cell:last-child { border-right: 0; }
  .sum-lbl { font-size: 8px; text-transform: uppercase; color: #475569; font-weight: 700; }
  .sum-val { font-size: 11px; font-weight: 700; font-variant-numeric: tabular-nums; }
  table { width: 100%; border-collapse: collapse; margin-bottom: 6px; }
  thead { display: table-header-group; }
  th, td { border: 1px solid #94A3B8; padding: ${isA5 ? '3px 4px' : '4px 6px'}; color: #000000; }
  th { background: #F1F5F9; border-color: #475569; font-weight: 700; text-align: left; }
  tr, .signature-block { break-inside: avoid; page-break-inside: avoid; }
  .signature-block { display: flex; justify-content: space-between; border: 1px solid #475569; padding: 8px 10px; margin-top: 8px; }
</style>
</head>
<body>
  <div class="header">
    <div>
      <h1 class="title">ACCOUNT LEDGER STATEMENT</h1>
      <div class="bold">${escapeHtml(storeInfo.name)}</div>
      ${storeInfo.address ? `<div>${escapeHtml(storeInfo.address)}</div>` : ''}
      ${storeInfo.phone ? `<div>Ph: ${escapeHtml(storeInfo.phone)}</div>` : ''}
    </div>
    <div class="r">
      <div class="bold">${cleanHtmlText(input.scopeLabel)}</div>
      <div class="mono">Period: ${cleanHtmlText(input.fromDate)} to ${cleanHtmlText(input.toDate)}</div>
    </div>
  </div>
  <div class="meta">
    <div>
      <div style="font-size:8px;text-transform:uppercase;color:#475569;font-weight:700;">Account Holder</div>
      <div class="bold" style="font-size:12px;">${cleanHtmlText(input.partyLegalName || input.partyName)}</div>
      ${input.partyAcCode ? `<div class="mono">A/C Code: ${cleanHtmlText(input.partyAcCode)}</div>` : ''}
      ${input.partyAddress ? `<div>${cleanHtmlText(input.partyAddress)}</div>` : ''}
    </div>
    <div class="r">
      ${input.partyPhone ? `<div>Contact: ${cleanHtmlText(input.partyPhone)}</div>` : ''}
      ${input.partyGstin ? `<div class="mono bold">GSTIN: ${cleanHtmlText(input.partyGstin)}</div>` : ''}
    </div>
  </div>
  <div class="summary-strip">
    <div class="sum-cell"><div class="sum-lbl">Opening Bal</div><div class="sum-val">${formatInrHtml(Math.abs(input.openingBalancePaise))} ${input.openingBalancePaise >= 0 ? 'Dr' : 'Cr'}</div></div>
    <div class="sum-cell"><div class="sum-lbl">Total Debits</div><div class="sum-val">${formatInrHtml(input.totalDebitsPaise)}</div></div>
    <div class="sum-cell"><div class="sum-lbl">Total Credits</div><div class="sum-val">${formatInrHtml(input.totalCreditsPaise)}</div></div>
    <div class="sum-cell"><div class="sum-lbl">Closing Bal</div><div class="sum-val">${formatInrHtml(Math.abs(input.closingBalancePaise))} ${input.closingBalancePaise >= 0 ? 'Dr' : 'Cr'}</div></div>
  </div>
  <table>
    <thead>
      <tr>
        <th style="width:74px;">Date</th>
        <th style="width:92px;">Voucher No</th>
        <th style="width:82px;">Type</th>
        <th>Particulars</th>
        <th class="r" style="width:74px;">Debit</th>
        <th class="r" style="width:74px;">Credit</th>
        <th class="r" style="width:88px;">Balance</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml || '<tr><td colspan="7" style="text-align:center;">No transactions in selected period.</td></tr>'}
    </tbody>
  </table>
  <div class="signature-block">
    <div>Statement generated strictly in English commercial format.</div>
    <div class="bold">For ${escapeHtml(storeInfo.name)}</div>
  </div>
</body>
</html>`;
}


/** Builds clean light-mode HTML for Warehouse Packing Slip (No Prices). */
export function buildPackingSlipHtml(slip: {
  packing_slip_number: string;
  created_at: string;
  party_name: string;
  destination_city?: string | null;
  party_phone?: string | null;
  sales_order_number?: string | null;
  transporter_name?: string | null;
  lr_number?: string | null;
  vehicle_number?: string | null;
  dispatch_mode?: string | null;
  total_boxes?: number | null;
  total_weight_kg?: number | null;
  packed_by?: string | null;
  checker_name?: string | null;
  items: Array<{
    product_name: string;
    sku: string;
    bin_location?: string | null;
    uom_code: string;
    packed_qty: number;
  }>;
}): string {
  const rows = (slip.items || [])
    .map(
      (it, idx) => `
      <tr>
        <td style="text-align:center;" class="mono">${idx + 1}</td>
        <td style="font-weight:600;">${cleanHtmlText(it.product_name)}</td>
        <td class="mono">${cleanHtmlText(it.sku)}</td>
        <td style="text-align:center;" class="mono">${cleanHtmlText(it.bin_location || '-')}</td>
        <td style="text-align:center;" class="mono">${cleanHtmlText(it.uom_code)}</td>
        <td class="num bold">${it.packed_qty}</td>
        <td style="text-align:center;">[  ]</td>
      </tr>`
    )
    .join('');

  return `<div style="font-family:Arial,sans-serif;font-size:11px;color:#000000;">
    <div style="border:1px solid #334155;background:#F8FAFC;padding:10px;display:flex;justify-content:space-between;margin-bottom:8px;">
      <div>
        <div style="font-size:16px;font-weight:800;">WAREHOUSE PACKING SLIP / DELIVERY CHALLAN</div>
        <div style="font-size:10px;color:#334155;">Internal Dispatch &amp; Loading Document (No Prices)</div>
      </div>
      <div style="text-align:right;" class="mono">
        <div style="font-size:14px;font-weight:800;">${cleanHtmlText(slip.packing_slip_number)}</div>
        <div>Date: ${cleanHtmlText((slip.created_at || '').split('T')[0])}</div>
      </div>
    </div>
    <div style="border:1px solid #475569;display:grid;grid-template-columns:1fr 1fr;margin-bottom:8px;">
      <div style="padding:8px;border-right:1px solid #475569;">
        <div style="font-size:9px;font-weight:700;text-transform:uppercase;color:#475569;">Ship To</div>
        <div style="font-size:13px;font-weight:700;">${cleanHtmlText(slip.party_name)}</div>
        ${slip.destination_city ? `<div>Destination: ${cleanHtmlText(slip.destination_city)}</div>` : ''}
        ${slip.party_phone ? `<div>Phone: ${cleanHtmlText(slip.party_phone)}</div>` : ''}
        ${slip.sales_order_number ? `<div class="mono bold">Ref Order: ${cleanHtmlText(slip.sales_order_number)}</div>` : ''}
      </div>
      <div style="padding:8px;background:#F8FAFC;">
        <div style="font-size:9px;font-weight:700;text-transform:uppercase;color:#475569;">Logistics &amp; Cargo</div>
        <div>Transporter: <strong>${cleanHtmlText(slip.transporter_name || 'Self-Pickup')}</strong></div>
        <div>LR / Bilty No: <strong>${cleanHtmlText(slip.lr_number || 'N/A')}</strong></div>
        <div>Vehicle No: <strong>${cleanHtmlText(slip.vehicle_number || 'N/A')}</strong></div>
        <div>Mode: <strong>${cleanHtmlText(slip.dispatch_mode || 'LOCAL')}</strong></div>
        <div>Total Packages: <strong>${Number(slip.total_boxes || 0)} Box(es)</strong>${slip.total_weight_kg ? ` &bull; Weight: <strong>${slip.total_weight_kg} kg</strong>` : ''}</div>
      </div>
    </div>
    <table style="width:100%;border-collapse:collapse;margin-bottom:10px;">
      <thead>
        <tr style="background:#F1F5F9;">
          <th style="border:1px solid #475569;padding:5px;width:28px;">#</th>
          <th style="border:1px solid #475569;padding:5px;text-align:left;">Item Description</th>
          <th style="border:1px solid #475569;padding:5px;width:90px;">SKU / Code</th>
          <th style="border:1px solid #475569;padding:5px;width:65px;">Bin Loc</th>
          <th style="border:1px solid #475569;padding:5px;width:52px;">UOM</th>
          <th style="border:1px solid #475569;padding:5px;width:68px;" class="num">Packed Qty</th>
          <th style="border:1px solid #475569;padding:5px;width:48px;">Picked</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="signature-block" style="border:1px solid #475569;display:grid;grid-template-columns:1fr 1fr 1fr;">
      <div style="padding:8px;border-right:1px solid #475569;height:60px;display:flex;flex-direction:column;justify-content:space-between;">
        <span>Packed By:</span><strong>${cleanHtmlText(slip.packed_by || 'Warehouse Staff')}</strong>
      </div>
      <div style="padding:8px;border-right:1px solid #475569;height:60px;display:flex;flex-direction:column;justify-content:space-between;">
        <span>Checked By:</span><strong>${cleanHtmlText(slip.checker_name || 'Quality Checker')}</strong>
      </div>
      <div style="padding:8px;height:60px;display:flex;flex-direction:column;justify-content:space-between;text-align:right;">
        <span>Driver / Receiver:</span><span>Signature &amp; Stamp</span>
      </div>
    </div>
  </div>`;
}

/** Builds clean light-mode HTML for Godown Material Transfer Note. */
export function buildGodownChallanHtml(challan: {
  transfer_number: string;
  transfer_date: string;
  status: string;
  from_warehouse_name: string;
  to_warehouse_name: string;
  notes?: string | null;
  items?: Array<{ product_name: string; sku: string; uom: string; quantity: number }>;
}): string {
  const rows = (challan.items || [])
    .map(
      (it, idx) => `
      <tr>
        <td style="border:1px solid #94A3B8;padding:5px;text-align:center;" class="mono">${idx + 1}</td>
        <td style="border:1px solid #94A3B8;padding:5px;font-weight:600;">${cleanHtmlText(it.product_name)}</td>
        <td style="border:1px solid #94A3B8;padding:5px;" class="mono">${cleanHtmlText(it.sku)}</td>
        <td style="border:1px solid #94A3B8;padding:5px;text-align:center;" class="mono">${cleanHtmlText(it.uom)}</td>
        <td style="border:1px solid #94A3B8;padding:5px;" class="num bold">${it.quantity}</td>
      </tr>`
    )
    .join('');

  return `<div style="font-family:Arial,sans-serif;font-size:11px;color:#000000;">
    <div style="border:1px solid #334155;background:#F8FAFC;padding:10px;text-align:center;margin-bottom:8px;">
      <div style="font-size:16px;font-weight:800;">MATERIAL TRANSFER NOTE (GODOWN CHALLAN)</div>
      <div style="font-size:10px;color:#334155;">Internal Stock Movement &bull; Non-Commercial Challan</div>
    </div>
    <div style="border:1px solid #475569;display:grid;grid-template-columns:1fr 1fr;margin-bottom:8px;">
      <div style="padding:8px;border-right:1px solid #475569;">
        <div style="font-size:9px;text-transform:uppercase;color:#475569;font-weight:700;">Dispatching From</div>
        <div style="font-size:13px;font-weight:700;">${cleanHtmlText(challan.from_warehouse_name)}</div>
      </div>
      <div style="padding:8px;">
        <div style="font-size:9px;text-transform:uppercase;color:#475569;font-weight:700;">Receiving At</div>
        <div style="font-size:13px;font-weight:700;">${cleanHtmlText(challan.to_warehouse_name)}</div>
      </div>
    </div>
    <div style="border:1px solid #475569;background:#F8FAFC;padding:6px 8px;display:flex;justify-content:space-between;margin-bottom:8px;" class="mono">
      <span>Challan No: <strong>${cleanHtmlText(challan.transfer_number)}</strong></span>
      <span>Date: <strong>${cleanHtmlText(challan.transfer_date)}</strong></span>
      <span>Status: <strong>${cleanHtmlText(challan.status)}</strong></span>
    </div>
    ${challan.notes ? `<div style="border:1px solid #CBD5E1;padding:6px 8px;margin-bottom:8px;">Notes / Vehicle: ${cleanHtmlText(challan.notes)}</div>` : ''}
    <table style="width:100%;border-collapse:collapse;margin-bottom:14px;">
      <thead>
        <tr style="background:#F1F5F9;">
          <th style="border:1px solid #475569;padding:5px;width:28px;">#</th>
          <th style="border:1px solid #475569;padding:5px;text-align:left;">Item Description</th>
          <th style="border:1px solid #475569;padding:5px;width:96px;">SKU</th>
          <th style="border:1px solid #475569;padding:5px;width:64px;">UOM</th>
          <th style="border:1px solid #475569;padding:5px;width:78px;" class="num">Quantity</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>
    <div class="signature-block" style="display:grid;grid-template-columns:1fr 1fr;gap:24px;margin-top:20px;text-align:center;">
      <div style="border-top:1px solid #475569;padding-top:6px;"><strong>Dispatch Godown Manager</strong><div style="font-size:9px;">Signature &amp; Stamp</div></div>
      <div style="border-top:1px solid #475569;padding-top:6px;"><strong>Receiving Godown In-Charge</strong><div style="font-size:9px;">Signature &amp; Verification</div></div>
    </div>
  </div>`;
}

/** Builds clean light-mode HTML for Receivables Aging & Follow-Up Report. */
export function buildAgingReportHtml(params: {
  storeName?: string;
  generatedDate?: string;
  totalMarketOutstandingPaise: number;
  bucket030Paise: number;
  bucket3160Paise: number;
  bucket6190PlusPaise: number;
  rows: Array<{
    partyName: string;
    phone?: string;
    totalDuePaise: number;
    bucket030Paise?: number;
    bucket3160Paise?: number;
    bucket6190Paise?: number;
    bucket90PlusPaise?: number;
    maxOverdueDays?: number;
  }>;
}): string {
  const rowsHtml = params.rows
    .map(
      (r, idx) => `
      <tr>
        <td style="border:1px solid #94A3B8;padding:4px 6px;text-align:center;" class="mono">${idx + 1}</td>
        <td style="border:1px solid #94A3B8;padding:4px 6px;font-weight:600;">${cleanHtmlText(r.partyName)}</td>
        <td style="border:1px solid #94A3B8;padding:4px 6px;" class="mono">${cleanHtmlText(r.phone || '-')}</td>
        <td style="border:1px solid #94A3B8;padding:4px 6px;" class="num">${formatInrHtml(r.bucket030Paise || 0)}</td>
        <td style="border:1px solid #94A3B8;padding:4px 6px;" class="num">${formatInrHtml(r.bucket3160Paise || 0)}</td>
        <td style="border:1px solid #94A3B8;padding:4px 6px;" class="num">${formatInrHtml((r.bucket6190Paise || 0) + (r.bucket90PlusPaise || 0))}</td>
        <td style="border:1px solid #94A3B8;padding:4px 6px;" class="num bold">${formatInrHtml(r.totalDuePaise)}</td>
      </tr>`
    )
    .join('');

  return `<div style="font-family:Arial,sans-serif;font-size:10px;color:#000000;">
    <div style="border:1px solid #334155;background:#F8FAFC;padding:8px 10px;display:flex;justify-content:space-between;margin-bottom:8px;">
      <div>
        <div style="font-size:15px;font-weight:800;">RECEIVABLES AGING &amp; RECOVERY REPORT</div>
        <div>${cleanHtmlText(params.storeName || '')}</div>
      </div>
      <div class="mono" style="text-align:right;">Date: ${cleanHtmlText(params.generatedDate || new Date().toISOString().split('T')[0])}</div>
    </div>
    <div style="border:1px solid #475569;display:grid;grid-template-columns:repeat(4,1fr);margin-bottom:8px;">
      <div style="padding:6px 8px;border-right:1px solid #CBD5E1;"><div style="font-size:8px;text-transform:uppercase;color:#475569;">Total Market Due</div><div class="num bold">${formatInrHtml(params.totalMarketOutstandingPaise)}</div></div>
      <div style="padding:6px 8px;border-right:1px solid #CBD5E1;"><div style="font-size:8px;text-transform:uppercase;color:#475569;">0-30 Days</div><div class="num bold">${formatInrHtml(params.bucket030Paise)}</div></div>
      <div style="padding:6px 8px;border-right:1px solid #CBD5E1;"><div style="font-size:8px;text-transform:uppercase;color:#475569;">31-60 Days</div><div class="num bold">${formatInrHtml(params.bucket3160Paise)}</div></div>
      <div style="padding:6px 8px;"><div style="font-size:8px;text-transform:uppercase;color:#475569;">60+ / 90+ Days</div><div class="num bold">${formatInrHtml(params.bucket6190PlusPaise)}</div></div>
    </div>
    <table style="width:100%;border-collapse:collapse;">
      <thead>
        <tr style="background:#F1F5F9;">
          <th style="border:1px solid #475569;padding:5px;width:26px;">#</th>
          <th style="border:1px solid #475569;padding:5px;text-align:left;">Party Name</th>
          <th style="border:1px solid #475569;padding:5px;width:90px;">Contact</th>
          <th style="border:1px solid #475569;padding:5px;width:82px;" class="num">0-30 Days</th>
          <th style="border:1px solid #475569;padding:5px;width:82px;" class="num">31-60 Days</th>
          <th style="border:1px solid #475569;padding:5px;width:82px;" class="num">60+ Days</th>
          <th style="border:1px solid #475569;padding:5px;width:90px;" class="num">Total Due</th>
        </tr>
      </thead>
      <tbody>${rowsHtml || '<tr><td colspan="7" style="border:1px solid #94A3B8;padding:8px;text-align:center;">No outstanding receivables.</td></tr>'}</tbody>
    </table>
  </div>`;
}

/** Builds clean light-mode HTML for Postal Envelope Address Label (strictly English, no Marathi). */
export function buildPartyEnvelopeHtml(fields: {
  name?: string;
  displayName?: string;
  addressParts: Array<string | undefined | null>;
  pincode?: string;
  contact?: string;
  bookingStation?: string;
}): string {
  const addr = fields.addressParts.filter((v): v is string => Boolean(v && v.trim())).join(', ');
  return `<div style="font-family:Arial,sans-serif;color:#000000;border:2px solid #0F172A;padding:18px;max-width:130mm;">
    <div style="font-size:10px;font-weight:700;text-transform:uppercase;letter-spacing:0.08em;color:#475569;margin-bottom:6px;">To,</div>
    <div style="font-size:16px;font-weight:800;margin-bottom:6px;">${cleanHtmlText(fields.name || fields.displayName || 'Party Name')}</div>
    <div style="font-size:12px;line-height:1.5;margin-bottom:8px;">${cleanHtmlText(addr)}${fields.pincode ? ` - ${cleanHtmlText(fields.pincode)}` : ''}</div>
    ${fields.contact ? `<div class="mono" style="font-size:11px;font-weight:700;">Contact: ${cleanHtmlText(fields.contact)}</div>` : ''}
    ${fields.bookingStation ? `<div style="font-size:10px;margin-top:4px;">Booking Station: ${cleanHtmlText(fields.bookingStation)}</div>` : ''}
  </div>`;
}

/** Builds clean light-mode HTML for Party Account Profile Sheet (strictly English, no Marathi). */
export function buildPartyProfileHtml(fields: {
  name: string;
  acCode: string;
  groupName: string;
  accountType: string;
  gstin?: string;
  panNo?: string;
  addressParts: Array<string | undefined | null>;
  pincode?: string;
  whatsappNo?: string;
  creditDays: number;
  creditLimitPaise: number;
}): string {
  const addr = fields.addressParts.filter((v): v is string => Boolean(v && v.trim())).join(', ');
  return `<div style="font-family:Arial,sans-serif;font-size:11px;color:#000000;">
    <div style="border-bottom:2px solid #0F172A;padding-bottom:10px;margin-bottom:12px;display:flex;justify-content:space-between;align-items:flex-start;">
      <div>
        <div style="font-size:17px;font-weight:800;">${cleanHtmlText(fields.name)}</div>
        <div style="color:#334155;">A/C Code: <strong class="mono">${cleanHtmlText(fields.acCode)}</strong> &bull; ${cleanHtmlText(fields.groupName)} (${cleanHtmlText(fields.accountType)})</div>
      </div>
      <div style="text-align:right;" class="mono">
        <div>GSTIN: <strong>${cleanHtmlText(fields.gstin || 'Unregistered')}</strong></div>
        <div>PAN: <strong>${cleanHtmlText(fields.panNo || '-')}</strong></div>
      </div>
    </div>
    <div style="display:grid;grid-template-columns:1fr 1fr;gap:14px;border:1px solid #475569;padding:12px;">
      <div>
        <div style="font-weight:700;margin-bottom:4px;text-transform:uppercase;font-size:9px;color:#475569;">Address &amp; Route</div>
        <div>${cleanHtmlText(addr)}${fields.pincode ? ` - ${cleanHtmlText(fields.pincode)}` : ''}</div>
      </div>
      <div>
        <div style="font-weight:700;margin-bottom:4px;text-transform:uppercase;font-size:9px;color:#475569;">Contacts &amp; Credit</div>
        <div>WhatsApp: ${cleanHtmlText(fields.whatsappNo || '-')}</div>
        <div>Credit Days: ${Number(fields.creditDays || 0)}d &bull; Limit: ${formatInrHtml(fields.creditLimitPaise)}</div>
      </div>
    </div>
  </div>`;
}
