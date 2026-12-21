/**
 * Reusable English-Only Commercial A4 PDF Blob Generators
 * Reuses MAS's pure TypeScript zero-dependency PDF 1.4 engine (`print-pdf.ts`).
 *
 * Guarantees:
 * - Zero new PDF library bloat
 * - Strict English commercial details (NEVER renders marname or mar_address)
 * - Exact BIGINT paise parity with PostgreSQL
 * - Clean `Tax Invoice` (PAKKA_GST) vs `Estimate Memo` (KACCHA_ESTIMATE, zero GST/GSTIN)
 */

import type { BillPrintData } from './printer';
type BillPrintItem = BillPrintData['items'][number];
import type { EscPosStoreInfo } from './escpos-builder';
import type { CachedParty } from './offline-store';
import {
  generateLedgerPdfBlob,
  generateVoucherPdfBlob,
  type LedgerPendingBillRow,
  type LedgerStatementRow,
} from './print-pdf';

export interface StorePdfProfile {
  name?: string | null;
  legal_name?: string | null;
  trade_name?: string | null;
  full_address?: string | null;
  address_line1?: string | null;
  city?: string | null;
  state?: string | null;
  state_code?: string | null;
  pincode?: string | null;
  phone?: string | null;
  gstin?: string | null;
  bank_name?: string | null;
  bank_account_no?: string | null;
  bank_ifsc?: string | null;
  bank_branch?: string | null;
  upi_id?: string | null;
  default_terms_conditions?: string | null;
  profile_config?: {
    enable_b2b_documents?: boolean;
    enable_advanced_tax_invoice?: boolean;
    enable_extended_pricing?: boolean;
  } | null;
}

export interface FlexibleInvoicePdfInput {
  id?: string;
  invoiceNumber?: string;
  invoice_number?: string;
  invoiceType?: 'PAKKA_GST' | 'KACCHA_ESTIMATE' | 'TAX' | 'MEMO';
  invoice_type?: 'PAKKA_GST' | 'KACCHA_ESTIMATE' | 'TAX' | 'MEMO';
  invoiceDate?: string;
  invoice_date?: string;
  invoiceTime?: string;
  invoice_time?: string;
  customerName?: string;
  party_name?: string;
  customerLegalName?: string;
  customerPhone?: string;
  customerPhones?: string[];
  customer_phones?: string[];
  party_phone?: string;
  customerWhatsapp?: string;
  party_whatsapp?: string;
  customerEmail?: string;
  party_email?: string;
  customerArea?: string;
  customer_area?: string;
  customerGstin?: string;
  customerAddress?: string;
  customerShippingAddress?: string;
  customerState?: string;
  customerStateCode?: string;
  placeOfSupply?: string;
  items?: BillPrintItem[];
  invoice_items?: Array<{
    description?: string;
    name?: string;
    uom_code?: string;
    hsn_code?: string;
    quantity_billed?: number;
    unit_rate_paise?: number;
    discount_amount_paise?: number;
    taxable_value_paise?: number;
    gst_rate?: number;
    total_item_paise?: number;
  }>;
  is_opening_bill?: boolean;
  subtotalPaise?: number;
  subtotal_paise?: number;
  discountPaise?: number;
  discount_paise?: number;
  invoiceDiscountPaise?: number;
  additionalDiscountType?: 'PERCENT' | 'FLAT';
  additionalDiscountValue?: number;
  additionalDiscountPaise?: number;
  totalSavingsPaise?: number;
  packingChargesPaise?: number;
  packing_charges_paise?: number;
  freightChargesPaise?: number;
  freight_charges_paise?: number;
  transportChargesPaise?: number;
  transport_charges_paise?: number;
  taxablePaise?: number;
  taxable_paise?: number;
  cgstPaise?: number;
  cgst_paise?: number;
  sgstPaise?: number;
  sgst_paise?: number;
  igstPaise?: number;
  igst_paise?: number;
  roundOffPaise?: number;
  round_off_paise?: number;
  totalPaise?: number;
  total_paise?: number;
  grand_total_paise?: number;
  paymentMode?: string;
  payment_status?: string;
  paidPaise?: number;
  paid_amount_paise?: number;
  amount_received_paise?: number;
  cashTenderedPaise?: number;
  changeReturnedPaise?: number;
  balanceDuePaise?: number;
  balance_amount_paise?: number;
  balance_due_paise?: number;
  transporterName?: string;
  transporter_name?: string;
  transportName?: string;
  transport_name?: string;
  lrNumber?: string;
  lr_number?: string;
  vehicleNumber?: string;
  vehicle_number?: string;
  dispatchMode?: string;
  packedBy?: string;
  isDuplicate?: boolean;
  printCount?: number;
  print_count?: number;
  storeName?: string;
  storeAddress?: string;
  storePhone?: string;
  storeGstin?: string;
}

function buildEnglishStoreAddress(store?: StorePdfProfile | null, fallback?: string): string {
  if (store?.full_address && store.full_address.trim()) {
    return store.full_address.trim();
  }
  const parts = [store?.address_line1, store?.city, store?.state, store?.pincode]
    .map((p) => (p || '').trim())
    .filter(Boolean);
  if (parts.length > 0) return parts.join(', ');
  return (fallback || '').trim();
}

function buildEnglishPartyAddress(party?: Partial<CachedParty> | null, fallback?: string): string {
  if (fallback && fallback.trim()) return fallback.trim();
  if (!party) return '';
  if (party.office_address && party.office_address.trim()) return party.office_address.trim();
  if (party.billing_address && party.billing_address.trim()) return party.billing_address.trim();
  const parts = [
    party.address_line1,
    party.address_line2,
    party.area_name,
    party.main_area,
    party.city,
    party.state,
    party.pincode,
  ]
    .map((v) => (v || '').trim())
    .filter(Boolean);
  return parts.join(', ');
}

function normalizeInvoiceType(
  rawType?: string
): 'PAKKA_GST' | 'KACCHA_ESTIMATE' {
  const upper = String(rawType || '').toUpperCase();
  if (upper === 'PAKKA_GST' || upper === 'TAX') return 'PAKKA_GST';
  return 'KACCHA_ESTIMATE';
}

export function normalizeBillPrintData(
  invoice: FlexibleInvoicePdfInput | BillPrintData,
  store?: StorePdfProfile | null,
  party?: Partial<CachedParty> | null
): { bill: BillPrintData; storeMeta: EscPosStoreInfo } {
  const raw = invoice as FlexibleInvoicePdfInput;
  const docType = normalizeInvoiceType(raw.invoiceType || raw.invoice_type);
  const isTax = docType === 'PAKKA_GST';

  const storeName =
    (store?.trade_name || store?.name || raw.storeName || '').trim();
  const storeAddress = isTax ? buildEnglishStoreAddress(store, raw.storeAddress) : '';
  const storePhone = isTax
    ? (store?.phone || raw.storePhone || '').trim() || undefined
    : undefined;
  const storeGstin = isTax
    ? (store?.gstin || raw.storeGstin || '').trim() || undefined
    : undefined;

  const docNumber = (raw.invoiceNumber || raw.invoice_number || 'DOCUMENT').trim();
  const docDate = (raw.invoiceDate || raw.invoice_date || new Date().toISOString().split('T')[0]).trim();
  const totalPaise = Number(raw.totalPaise ?? raw.total_paise ?? raw.grand_total_paise ?? 0);
  const balanceDuePaise = Number(
    raw.balanceDuePaise ?? raw.balance_amount_paise ?? raw.balance_due_paise ?? 0
  );

  let items: BillPrintItem[] = [];
  if (Array.isArray(raw.items) && raw.items.length > 0) {
    items = raw.items.map((it) => {
      const q = Number(it.qty ?? 1);
      const r = Number(it.unitRatePaise || 0);
      const baseName = String(it.name || 'Item').trim();
      const isRet = q < 0 || r < 0;
      return {
        ...it,
        name: isRet && !/RETURNED/i.test(baseName) ? `${baseName} [RETURNED]` : baseName,
        gstRate: isTax ? Number(it.gstRate || 0) : 0,
        hsn: isTax ? it.hsn : undefined,
      };
    });
  } else if (Array.isArray(raw.invoice_items) && raw.invoice_items.length > 0) {
    items = raw.invoice_items.map((it) => {
      const q = Number(it.quantity_billed ?? 1);
      const r = Number(it.unit_rate_paise || 0);
      const baseName = String(it.description || it.name || 'Item').trim();
      const isRet = q < 0 || r < 0;
      return {
        name: isRet && !/RETURNED/i.test(baseName) ? `${baseName} [RETURNED]` : baseName,
        uom: it.uom_code || 'PCS',
        qty: q,
        unitRatePaise: r,
        discountPaise: Number(it.discount_amount_paise || 0),
        taxablePaise: Number(it.taxable_value_paise || 0),
        gstRate: isTax ? Number(it.gst_rate || 0) : 0,
        totalPaise: Number(it.total_item_paise || 0),
        hsn: isTax ? it.hsn_code : undefined,
      };
    });
  } else {
    items = [
      {
        name: raw.is_opening_bill
          ? `Opening Balance B/F (#${docNumber})`
          : `${isTax ? 'Tax Invoice' : 'Estimate Memo'} #${docNumber}`,
        uom: 'PCS',
        qty: 1,
        unitRatePaise: totalPaise,
        discountPaise: 0,
        taxablePaise: isTax ? Number(raw.taxablePaise ?? raw.taxable_paise ?? totalPaise) : totalPaise,
        gstRate: 0,
        totalPaise,
      },
    ];
  }

  const partyName = (raw.customerName || raw.party_name || party?.name || 'CASH').trim();
  const customerAddress = buildEnglishPartyAddress(party, raw.customerAddress);
  const customerPhone =
    (
      raw.customerWhatsapp ||
      raw.customerPhone ||
      raw.party_whatsapp ||
      raw.party_phone ||
      party?.whatsapp_no ||
      party?.phone ||
      ''
    ).trim() || undefined;
  const customerGstin = isTax
    ? (raw.customerGstin || party?.gstin || '').trim() || undefined
    : undefined;

  const bill: BillPrintData = {
    invoiceNumber: docNumber,
    invoiceType: docType,
    invoiceDate: docDate,
    invoiceTime: raw.invoiceTime || raw.invoice_time,
    storeName,
    storeAddress,
    storePhone,
    storeGstin,
    customerName: partyName,
    customerLegalName: isTax ? (raw.customerLegalName || party?.legal_name || undefined) : undefined,
    customerPhone,
    customerPhones:
      Array.isArray(raw.customerPhones) && raw.customerPhones.length > 0
        ? raw.customerPhones
        : undefined,
    customerWhatsapp: customerPhone,
    customerEmail: (raw.customerEmail || raw.party_email || party?.email || '').trim() || undefined,
    customerArea:
      raw.customerArea || raw.customer_area || party?.area_name || party?.district_name || undefined,
    customerGstin,
    customerAddress: customerAddress || undefined,
    customerShippingAddress:
      (raw.customerShippingAddress || party?.shipping_address || '').trim() || undefined,
    customerState: (raw.customerState || party?.state || store?.state || 'Maharashtra').trim(),
    customerStateCode: (raw.customerStateCode || party?.state_code || store?.state_code || '27').trim(),
    placeOfSupply: isTax
      ? raw.placeOfSupply ||
        `${raw.customerState || party?.state || store?.state || 'Maharashtra'} (${
          raw.customerStateCode || party?.state_code || store?.state_code || '27'
        })`
      : undefined,
    items,
    subtotalPaise: Number(raw.subtotalPaise ?? raw.subtotal_paise ?? totalPaise),
    discountPaise: Number(raw.discountPaise ?? raw.discount_paise ?? 0),
    invoiceDiscountPaise: raw.invoiceDiscountPaise,
    additionalDiscountType: raw.additionalDiscountType,
    additionalDiscountValue: raw.additionalDiscountValue,
    additionalDiscountPaise: raw.additionalDiscountPaise,
    totalSavingsPaise: raw.totalSavingsPaise,
    packingChargesPaise: Number(raw.packingChargesPaise ?? raw.packing_charges_paise ?? 0),
    freightChargesPaise: Number(raw.freightChargesPaise ?? raw.freight_charges_paise ?? 0),
    transportChargesPaise: Number(raw.transportChargesPaise ?? raw.transport_charges_paise ?? 0),
    taxablePaise: isTax ? Number(raw.taxablePaise ?? raw.taxable_paise ?? 0) : 0,
    cgstPaise: isTax ? Number(raw.cgstPaise ?? raw.cgst_paise ?? 0) : 0,
    sgstPaise: isTax ? Number(raw.sgstPaise ?? raw.sgst_paise ?? 0) : 0,
    igstPaise: isTax ? Number(raw.igstPaise ?? raw.igst_paise ?? 0) : 0,
    roundOffPaise: Number(raw.roundOffPaise ?? raw.round_off_paise ?? 0),
    totalPaise,
    paymentMode:
      raw.paymentMode ||
      (raw.payment_status === 'PAID' || balanceDuePaise === 0 ? 'PAID' : 'CREDIT'),
    paidPaise:
      raw.paidPaise !== undefined
        ? Number(raw.paidPaise || 0)
        : raw.paid_amount_paise !== undefined
          ? Number(raw.paid_amount_paise || 0)
          : raw.amount_received_paise !== undefined
            ? Number(raw.amount_received_paise || 0)
            : raw.cashTenderedPaise,
    cashTenderedPaise: raw.cashTenderedPaise,
    changeReturnedPaise: raw.changeReturnedPaise,
    balanceDuePaise,
    transporterName: raw.transporterName || raw.transporter_name || raw.transportName || raw.transport_name,
    transportName: raw.transportName || raw.transport_name || raw.transporterName || raw.transporter_name,
    lrNumber: raw.lrNumber || raw.lr_number,
    vehicleNumber: raw.vehicleNumber || raw.vehicle_number,
    dispatchMode: raw.dispatchMode,
    packedBy: raw.packedBy,
    isDuplicate: raw.isDuplicate,
    printCount: raw.printCount ?? raw.print_count,
    billToAddress: (raw as any).billToAddress || (raw as any).bill_to_address || undefined,
    shipToAddress: (raw as any).shipToAddress || (raw as any).ship_to_address || undefined,
    ewayBillNo: (raw as any).ewayBillNo || (raw as any).eway_bill_no || undefined,
    freightGstPercent: Number((raw as any).freightGstPercent ?? (raw as any).freight_gst_percent ?? 0),
    freightGstPaise: Number((raw as any).freightGstPaise ?? (raw as any).freight_gst_paise ?? 0),
    termsConditions: (raw as any).termsConditions || (raw as any).terms_conditions || undefined,
    showStampSignature:
      typeof (raw as any).showStampSignature === 'boolean'
        ? (raw as any).showStampSignature
        : typeof (raw as any).show_stamp_signature === 'boolean'
          ? (raw as any).show_stamp_signature
          : true,
    showBankDetails:
      typeof (raw as any).showBankDetails === 'boolean'
        ? (raw as any).showBankDetails
        : typeof (raw as any).show_bank_details === 'boolean'
          ? (raw as any).show_bank_details
          : true,
    customerPoNo: (raw as any).customerPoNo || (raw as any).customer_po_no || undefined,
    customerPoDate: (raw as any).customerPoDate || (raw as any).customer_po_date || undefined,
    profileConfig: (raw as any).profileConfig || store?.profile_config || undefined,
  };

  const storeMeta: EscPosStoreInfo & Record<string, any> = {
    name: storeName,
    legalName: store?.legal_name || undefined,
    address: storeAddress,
    phone: storePhone,
    gstin: storeGstin,
    stateName: store?.state || 'Maharashtra',
    stateCode: store?.state_code || '27',
    bank_name: store?.bank_name || undefined,
    bank_account_no: store?.bank_account_no || undefined,
    bank_ifsc: store?.bank_ifsc || undefined,
    bank_branch: store?.bank_branch || undefined,
    upi_id: store?.upi_id || undefined,
    default_terms_conditions: store?.default_terms_conditions || undefined,
    profile_config: store?.profile_config || undefined,
  };

  return { bill, storeMeta };
}

/**
 * Generates an A4/A5 commercial PDF Blob (`application/pdf`) for a Tax Invoice or Estimate Memo.
 * Strictly English commercial fields only (never includes `marname` or `mar_address`).
 */
export function generateInvoicePdfBlob(
  invoice: FlexibleInvoicePdfInput | BillPrintData,
  store?: StorePdfProfile | null,
  party?: Partial<CachedParty> | null,
  formatOverride?: 'MEMO_100x148' | 'A4' | 'A5'
): Blob {
  const { bill, storeMeta } = normalizeInvoicePdfInputData(invoice, store, party);
  const resolvedFormat: 'MEMO_100x148' | 'A4' | 'A5' =
    formatOverride || (bill.invoiceType === 'PAKKA_GST' ? 'A4' : 'MEMO_100x148');
  return generateVoucherPdfBlob(bill, resolvedFormat, storeMeta);
}

// Keep internal alias clean for readability while exporting normalizeBillPrintData
function normalizeInvoicePdfInputData(
  invoice: FlexibleInvoicePdfInput | BillPrintData,
  store?: StorePdfProfile | null,
  party?: Partial<CachedParty> | null
) {
  return normalizeBillPrintData(invoice, store, party);
}

/**
 * Generates an A4 Outstanding & Account Ledger Statement PDF Blob (`application/pdf`)
 * with strictly English commercial party details, itemized pending bills, and closing balance.
 */
export function generatePartyStatementPdfBlob(
  party: Partial<CachedParty>,
  store: StorePdfProfile | null | undefined,
  pendingBills: LedgerPendingBillRow[] = [],
  ledgerEntries: LedgerStatementRow[] = [],
  opts?: {
    scopeLabel?: string;
    fromDate?: string;
    toDate?: string;
    openingBalancePaise?: number;
    closingBalancePaise?: number;
    totalDebitsPaise?: number;
    totalCreditsPaise?: number;
  }
): Blob {
  const storeName = (store?.trade_name || store?.name || '').trim();
  const storeAddress = buildEnglishStoreAddress(store);
  const partyAddress = buildEnglishPartyAddress(party);

  const computedDebits =
    opts?.totalDebitsPaise ??
    ledgerEntries.reduce((acc, row) => acc + Math.max(0, Number(row.debit_paise || 0)), 0);
  const computedCredits =
    opts?.totalCreditsPaise ??
    ledgerEntries.reduce((acc, row) => acc + Math.max(0, Number(row.credit_paise || 0)), 0);
  const openingPaise = opts?.openingBalancePaise ?? 0;
  const pendingSum = pendingBills.reduce(
    (acc, b) => acc + Math.max(0, Number(b.balanceDuePaise || 0)),
    0
  );
  const closingPaise =
    opts?.closingBalancePaise ??
    (ledgerEntries.length > 0
      ? ledgerEntries[ledgerEntries.length - 1].running_balance_paise
      : pendingSum || Number(party.current_balance_paise || 0));

  return generateLedgerPdfBlob(
    {
      store: {
        name: storeName,
        legalName: store?.legal_name || undefined,
        address: storeAddress,
        phone: store?.phone || undefined,
        gstin: store?.gstin || undefined,
        stateName: store?.state || undefined,
        stateCode: store?.state_code || undefined,
      },
      partyName: (party.name || 'Customer').trim(),
      partyLegalName: party.legal_name || undefined,
      partyAcCode: party.ac_code || party.code || undefined,
      partyPhone: party.whatsapp_no || party.phone || undefined,
      partyGstin: party.gstin || undefined,
      partyAddress: partyAddress || undefined,
      scopeLabel: opts?.scopeLabel || 'Outstanding & Ledger Statement',
      fromDate: opts?.fromDate || 'Opening',
      toDate: opts?.toDate || new Date().toISOString().split('T')[0],
      openingBalancePaise: openingPaise,
      closingBalancePaise: closingPaise,
      totalDebitsPaise: computedDebits,
      totalCreditsPaise: computedCredits,
      entries: ledgerEntries,
      pendingBills,
    },
    'A4'
  );
}
