import Decimal from 'decimal.js';

export interface LedgerPartyInput {
  id: string;
  name: string;
  code?: string | null;
  ac_code?: string | null;
  phone?: string | null;
  whatsapp_no?: string | null;
  area_id?: string | null;
  area_name?: string | null;
  district_name?: string | null;
  salesperson_id?: string | null;
  salesperson_name?: string | null;
  opening_balance_paise?: number | null;
  current_balance_paise?: number | null;
}

export interface LedgerInvoiceInput {
  id: string;
  invoice_number: string;
  invoice_type: 'PAKKA_GST' | 'KACCHA_ESTIMATE' | 'ESTIMATE_MEMO';
  invoice_date: string;
  due_date?: string | null;
  party_id: string;
  party_name?: string | null;
  total_paise: number;
  paid_amount_paise: number;
  balance_amount_paise: number;
  payment_status?: string | null;
  status?: string | null;
  is_converted?: boolean | null;
  converted_invoice_id?: string | null;
  salesperson_id?: string | null;
  salesperson_name?: string | null;
  created_at?: string | null;
}

export interface LedgerPaymentInput {
  id: string;
  invoice_id?: string | null;
  opening_bill_id?: string | null;
  receipt_id?: string | null;
  party_id?: string | null;
  payment_number?: string | null;
  payment_date: string;
  amount_paise: number;
  discount_paise?: number | null;
  payment_mode?: string | null;
  reference_number?: string | null;
  notes?: string | null;
  status?: string | null;
  created_at?: string | null;
}

export interface CustomerLedgerTxRow {
  id: string;
  date: string;
  sortOrder: number;
  docNumber: string;
  voucherType: 'TAX_INVOICE' | 'ESTIMATE_MEMO' | 'PAYMENT' | 'CREDIT_NOTE';
  particulars: string;
  debitPaise: number;
  creditPaise: number;
  runningBalancePaise: number;
  invoiceId?: string;
  isConvertedMemo?: boolean;
  convertedInvoiceNumber?: string;
  memoOriginalAmountPaise?: number;
  paymentStatus?: string | null;
}

export interface CustomerLedgerSummary {
  openingBalancePaise: number;
  rows: CustomerLedgerTxRow[];
  totalDebitsPaise: number;
  totalCreditsPaise: number;
  closingBalancePaise: number;
}

export interface AreaLedgerPartyRow {
  partyId: string;
  partyName: string;
  phone: string;
  areaName: string;
  salespersonName: string;
  openingBalancePaise: number;
  totalBilledPaise: number;
  totalPaidPaise: number;
  netBalanceDuePaise: number;
  voucherCount: number;
}

export interface AreaLedgerSummary {
  rows: AreaLedgerPartyRow[];
  totalParties: number;
  totalOpeningPaise: number;
  totalBilledPaise: number;
  totalPaidPaise: number;
  totalNetBalanceDuePaise: number;
}

export interface SalespersonLedgerVoucherRow {
  invoiceId: string;
  invoiceDate: string;
  invoiceNumber: string;
  invoiceType: 'PAKKA_GST' | 'KACCHA_ESTIMATE';
  partyId: string;
  partyName: string;
  areaName: string;
  totalPaise: number;
  paidAmountPaise: number;
  balanceAmountPaise: number;
  paymentStatus: string;
}

export interface SalespersonLedgerSummary {
  rows: SalespersonLedgerVoucherRow[];
  partyCount: number;
  voucherCount: number;
  totalSalesPaise: number;
  totalCollectedPaise: number;
  pendingBalancePaise: number;
}

export function isMemoVoucherType(invType?: string | null): boolean {
  const norm = String(invType || '').trim().toUpperCase();
  return norm === 'KACCHA_ESTIMATE' || norm === 'ESTIMATE_MEMO';
}

export function formatLedgerDateDDMMYY(raw?: string | null): string {
  const str = String(raw || '').trim();
  if (!str) return '-';
  const ddmmyy = str.match(/^(\d{2})[-/](\d{2})[-/](\d{2})$/);
  if (ddmmyy) return `${ddmmyy[1]}/${ddmmyy[2]}/${ddmmyy[3]}`;
  const ddmmyyyy = str.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (ddmmyyyy) return `${ddmmyyyy[1]}/${ddmmyyyy[2]}/${ddmmyyyy[3].slice(-2)}`;
  const iso = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1].slice(-2)}`;
  return str;
}

/**
 * Excludes VOIDED/CANCELLED bills AND converted Estimate Memos so financial
 * summary ledgers never double-count an Estimate Memo alongside its generated Tax Invoice.
 */
export function isEffectiveLedgerVoucher(
  inv: Pick<LedgerInvoiceInput, 'status' | 'is_converted' | 'invoice_type'>
): boolean {
  const status = String(inv.status || 'ACTIVE').toUpperCase();
  if (status === 'VOIDED' || status === 'CANCELLED') return false;
  if (isMemoVoucherType(inv.invoice_type) && Boolean(inv.is_converted)) return false;
  return true;
}

export function sumPaise(values: Array<number | null | undefined>): number {
  let acc = new Decimal(0);
  for (const val of values) {
    acc = acc.plus(Math.trunc(Number(val || 0)));
  }
  return acc.toNumber();
}

export function isDateWithinRange(dateStr: string | null | undefined, fromDate?: string, toDate?: string): boolean {
  const clean = (dateStr || '').slice(0, 10);
  if (!clean) return !fromDate && !toDate;
  if (fromDate && clean < fromDate) return false;
  if (toDate && clean > toDate) return false;
  return true;
}

export function resolveInvoiceSalespersonName(
  inv: Pick<LedgerInvoiceInput, 'party_id' | 'salesperson_name'>,
  partyMap?: Map<string, LedgerPartyInput>
): string {
  const direct = (inv.salesperson_name || '').trim();
  if (direct) return direct;
  const party = inv.party_id && partyMap ? partyMap.get(inv.party_id) : undefined;
  const fromParty = (party?.salesperson_name || '').trim();
  return fromParty || 'Unassigned';
}

export function resolvePartyAreaName(
  party: Pick<LedgerPartyInput, 'area_id' | 'area_name' | 'district_name'> & { name?: string | null } | undefined,
  areaNameById?: Map<string, string>
): string {
  if (!party) return 'Unassigned Area';
  const isCounterCash = (party.name || '').toLowerCase().includes('counter cash');
  if (party.area_id && areaNameById?.has(party.area_id)) {
    return (areaNameById.get(party.area_id) || '').trim() || (isCounterCash ? 'Counter Cash' : 'Unassigned Area');
  }
  const direct = (party.area_name || '').trim();
  if (direct) return direct;
  const dist = (party.district_name || '').trim();
  if (dist) return dist;
  return isCounterCash ? 'Counter Cash' : 'Unassigned Area';
}

/**
 * Pure float-free computation for /ledgers/customer:
 * Computes Opening Balance, Debit/Credit ledger rows, Running Balance & Closing Balance.
 * When `includeConvertedMemos` is true, displays all non-cancelled Estimate Memos
 * (including converted ones with a `Converted -> <Invoice No>` tag) while keeping
 * converted memos at ₹0 net impact on running/closing balance to prevent double-counting.
 */
export function computeCustomerLedgerStatement(params: {
  party: LedgerPartyInput | null;
  invoices: LedgerInvoiceInput[];
  allInvoices?: LedgerInvoiceInput[];
  payments?: LedgerPaymentInput[];
  fromDate?: string;
  toDate?: string;
  includeConvertedMemos?: boolean;
}): CustomerLedgerSummary {
  const { party, invoices, allInvoices, payments = [], fromDate, toDate, includeConvertedMemos = false } = params;
  if (!party) {
    return {
      openingBalancePaise: 0,
      rows: [],
      totalDebitsPaise: 0,
      totalCreditsPaise: 0,
      closingBalancePaise: 0,
    };
  }

  const lookupPool = allInvoices || invoices;
  const allById = new Map(lookupPool.map((i) => [i.id, i]));

  const nonCancelledPartyInvoices = invoices.filter((inv) => {
    if (inv.party_id !== party.id) return false;
    const status = String(inv.status || 'ACTIVE').toUpperCase();
    if (status === 'VOIDED' || status === 'CANCELLED') return false;
    if (!includeConvertedMemos && isMemoVoucherType(inv.invoice_type) && Boolean(inv.is_converted)) {
      return false;
    }
    return true;
  });

  const effectiveInvoices = nonCancelledPartyInvoices.filter((inv) => isEffectiveLedgerVoucher(inv));
  const effectiveInvoiceIds = new Set(effectiveInvoices.map((i) => i.id));
  const invoiceById = new Map(effectiveInvoices.map((i) => [i.id, i]));

  // Collect raw credit events from bill_payments / receipt_vouchers
  const paymentsByInvoice = new Map<string, number>();
  const rawTx: Array<Omit<CustomerLedgerTxRow, 'runningBalancePaise'>> = [];

  for (const inv of nonCancelledPartyInvoices) {
    const isTax = inv.invoice_type === 'PAKKA_GST';
    const isMemo = isMemoVoucherType(inv.invoice_type);
    const isConvertedMemo = Boolean(isMemo && inv.is_converted);
    const origPaise = Math.max(0, Math.trunc(Number(inv.total_paise || 0)));
    const paidPaise = Math.max(0, Math.trunc(Number(inv.paid_amount_paise || 0)));
    const resolvedStatus =
      inv.payment_status ||
      (origPaise > 0 && paidPaise >= origPaise ? 'PAID' : paidPaise > 0 ? 'PARTIAL' : 'UNPAID');
    const convertedTarget = inv.converted_invoice_id ? allById.get(inv.converted_invoice_id) : undefined;
    const convertedNo = convertedTarget?.invoice_number;

    const particulars = isTax
      ? `Tax Invoice #${inv.invoice_number}`
      : isConvertedMemo
        ? `Estimate Memo #${inv.invoice_number} (Orig: Rs ${(origPaise / 100).toFixed(2)}, ${resolvedStatus}, Converted -> ${convertedNo || 'Tax Invoice'})`
        : `Estimate Memo #${inv.invoice_number}`;

    rawTx.push({
      id: `inv-${inv.id}`,
      date: (inv.invoice_date || '').slice(0, 10),
      sortOrder: isConvertedMemo ? 0 : 1,
      docNumber: inv.invoice_number,
      voucherType: isTax ? 'TAX_INVOICE' : 'ESTIMATE_MEMO',
      particulars,
      debitPaise: isConvertedMemo ? 0 : origPaise,
      creditPaise: 0,
      invoiceId: inv.id,
      isConvertedMemo,
      convertedInvoiceNumber: convertedNo,
      memoOriginalAmountPaise: origPaise,
      paymentStatus: resolvedStatus,
    });
  }

  for (const p of payments) {
    const pStatus = String(p.status || 'ACTIVE').toUpperCase();
    if (pStatus === 'VOIDED' || pStatus === 'CANCELLED') continue;
    const belongsToParty =
      p.party_id === party.id || Boolean(p.invoice_id && effectiveInvoiceIds.has(p.invoice_id));
    if (!belongsToParty) continue;
    // Skip payments belonging exclusively to voided/converted memos if invoice is present & excluded
    if (p.invoice_id && !effectiveInvoiceIds.has(p.invoice_id)) {
      const excludedInv = invoices.find((x) => x.id === p.invoice_id);
      if (excludedInv) continue;
    }

    const cashAmt = Math.max(0, Math.trunc(Number(p.amount_paise || 0)));
    const discAmt = Math.max(0, Math.trunc(Number(p.discount_paise || 0)));
    const amt = cashAmt + discAmt;
    if (amt <= 0) continue;

    if (p.invoice_id) {
      paymentsByInvoice.set(p.invoice_id, (paymentsByInvoice.get(p.invoice_id) || 0) + amt);
    }

    const linkedInv = p.invoice_id ? invoiceById.get(p.invoice_id) : undefined;
    rawTx.push({
      id: `pay-${p.id}`,
      date: (p.payment_date || '').slice(0, 10),
      sortOrder: 2,
      docNumber: p.payment_number || linkedInv?.invoice_number || 'RCPT',
      voucherType: 'PAYMENT',
      particulars: [
        `Receipt${p.payment_mode ? ` (${p.payment_mode})` : ''}`,
        linkedInv ? `against #${linkedInv.invoice_number}` : 'On-Account Credit',
        discAmt > 0 ? `+ Disc ₹${(discAmt / 100).toFixed(2)}` : null,
        p.reference_number ? `Ref: ${p.reference_number}` : null,
      ]
        .filter(Boolean)
        .join(' '),
      debitPaise: 0,
      creditPaise: amt,
      invoiceId: p.invoice_id || undefined,
    });
  }

  // Fallback for historical bills where paid_amount_paise > recorded bill_payments
  for (const inv of effectiveInvoices) {
    const recordedSum = paymentsByInvoice.get(inv.id) || 0;
    const invPaid = Math.max(0, Math.trunc(Number(inv.paid_amount_paise || 0)));
    if (invPaid > recordedSum) {
      rawTx.push({
        id: `initpay-${inv.id}`,
        date: (inv.invoice_date || '').slice(0, 10),
        sortOrder: 2,
        docNumber: inv.invoice_number,
        voucherType: 'PAYMENT',
        particulars: `Payment Received on Bill #${inv.invoice_number}`,
        debitPaise: 0,
        creditPaise: invPaid - recordedSum,
        invoiceId: inv.id,
      });
    }
  }

  rawTx.sort((a, b) => {
    const dateCmp = a.date.localeCompare(b.date);
    if (dateCmp !== 0) return dateCmp;
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    return a.docNumber.localeCompare(b.docNumber);
  });

  let openingDec = new Decimal(Math.trunc(Number(party.opening_balance_paise || 0)));
  const periodTx: Array<Omit<CustomerLedgerTxRow, 'runningBalancePaise'>> = [];

  for (const tx of rawTx) {
    if (fromDate && tx.date && tx.date < fromDate) {
      openingDec = openingDec.plus(tx.debitPaise).minus(tx.creditPaise);
    } else if (!toDate || !tx.date || tx.date <= toDate) {
      periodTx.push(tx);
    }
  }

  let runningDec = openingDec;
  let totalDebitsDec = new Decimal(0);
  let totalCreditsDec = new Decimal(0);

  const rows: CustomerLedgerTxRow[] = periodTx.map((tx) => {
    totalDebitsDec = totalDebitsDec.plus(tx.debitPaise);
    totalCreditsDec = totalCreditsDec.plus(tx.creditPaise);
    runningDec = runningDec.plus(tx.debitPaise).minus(tx.creditPaise);
    return {
      ...tx,
      runningBalancePaise: runningDec.toNumber(),
    };
  });

  return {
    openingBalancePaise: openingDec.toNumber(),
    rows,
    totalDebitsPaise: totalDebitsDec.toNumber(),
    totalCreditsPaise: totalCreditsDec.toNumber(),
    closingBalancePaise: runningDec.toNumber(),
  };
}

/**
 * Pure float-free computation for /ledgers/area.
 * Excludes voided and converted Estimate Memos cleanly.
 */
export function computeAreaLedgerSummary(params: {
  parties: LedgerPartyInput[];
  invoices: LedgerInvoiceInput[];
  payments?: LedgerPaymentInput[];
  areaId?: string | null;
  areaName?: string | null;
  areaNameById?: Map<string, string>;
  fromDate?: string;
  toDate?: string;
}): AreaLedgerSummary {
  const { parties, invoices, payments, areaId, areaName, areaNameById, fromDate, toDate } = params;
  const normTargetName = (areaName || '').trim().toLowerCase();

  const matchingParties = parties.filter((p) => {
    if (areaId && p.area_id === areaId) return true;
    const resolved = resolvePartyAreaName(p, areaNameById).toLowerCase();
    if (normTargetName && resolved === normTargetName) return true;
    return false;
  });

  const rows: AreaLedgerPartyRow[] = [];
  let totalOpening = new Decimal(0);
  let totalBilled = new Decimal(0);
  let totalPaid = new Decimal(0);
  let totalDue = new Decimal(0);

  for (const party of matchingParties) {
    const stmt = computeCustomerLedgerStatement({
      party,
      invoices,
      payments,
      fromDate,
      toDate,
    });

    const effectiveCount = invoices.filter(
      (inv) =>
        inv.party_id === party.id &&
        isEffectiveLedgerVoucher(inv) &&
        isDateWithinRange(inv.invoice_date, fromDate, toDate)
    ).length;

    const netDue =
      !fromDate && !toDate && typeof party.current_balance_paise === 'number'
        ? Math.trunc(party.current_balance_paise)
        : stmt.closingBalancePaise;

    totalOpening = totalOpening.plus(stmt.openingBalancePaise);
    totalBilled = totalBilled.plus(stmt.totalDebitsPaise);
    totalPaid = totalPaid.plus(stmt.totalCreditsPaise);
    totalDue = totalDue.plus(netDue);

    rows.push({
      partyId: party.id,
      partyName: party.name,
      phone: (party.whatsapp_no || party.phone || '').trim(),
      areaName: resolvePartyAreaName(party, areaNameById),
      salespersonName: (party.salesperson_name || '').trim() || 'Unassigned',
      openingBalancePaise: stmt.openingBalancePaise,
      totalBilledPaise: stmt.totalDebitsPaise,
      totalPaidPaise: stmt.totalCreditsPaise,
      netBalanceDuePaise: netDue,
      voucherCount: effectiveCount,
    });
  }

  rows.sort((a, b) => a.partyName.localeCompare(b.partyName, undefined, { sensitivity: 'base' }));

  return {
    rows,
    totalParties: rows.length,
    totalOpeningPaise: totalOpening.toNumber(),
    totalBilledPaise: totalBilled.toNumber(),
    totalPaidPaise: totalPaid.toNumber(),
    totalNetBalanceDuePaise: totalDue.toNumber(),
  };
}

/**
 * Pure float-free computation for /ledgers/salesperson.
 * Attributes effective vouchers via invoice.salesperson_name || party.salesperson_name,
 * and excludes converted Estimate Memos so sales & collections are never double-counted.
 */
export function computeSalespersonLedgerSummary(params: {
  parties: LedgerPartyInput[];
  invoices: LedgerInvoiceInput[];
  salespersonName: string;
  areaNameById?: Map<string, string>;
  fromDate?: string;
  toDate?: string;
}): SalespersonLedgerSummary {
  const { parties, invoices, salespersonName, areaNameById, fromDate, toDate } = params;
  const targetNorm = salespersonName.trim().toLowerCase();
  const partyById = new Map(parties.map((p) => [p.id, p]));

  const distinctParties = new Set<string>();
  for (const p of parties) {
    if ((p.salesperson_name || '').trim().toLowerCase() === targetNorm) {
      distinctParties.add(p.id);
    }
  }

  let totalSales = new Decimal(0);
  let totalCollected = new Decimal(0);
  let totalPending = new Decimal(0);
  const rows: SalespersonLedgerVoucherRow[] = [];

  for (const inv of invoices) {
    if (!isEffectiveLedgerVoucher(inv)) continue;
    const sp = resolveInvoiceSalespersonName(inv, partyById);
    if (sp.toLowerCase() !== targetNorm) continue;
    if (!isDateWithinRange(inv.invoice_date, fromDate, toDate)) continue;

    if (inv.party_id) distinctParties.add(inv.party_id);
    const party = inv.party_id ? partyById.get(inv.party_id) : undefined;

    const total = Math.max(0, Math.trunc(Number(inv.total_paise || 0)));
    const paid = Math.max(0, Math.trunc(Number(inv.paid_amount_paise || 0)));
    const bal = Math.max(0, Math.trunc(Number(inv.balance_amount_paise ?? total - paid)));

    totalSales = totalSales.plus(total);
    totalCollected = totalCollected.plus(paid);
    totalPending = totalPending.plus(bal);

    rows.push({
      invoiceId: inv.id,
      invoiceDate: (inv.invoice_date || '').slice(0, 10),
      invoiceNumber: inv.invoice_number,
      invoiceType: isMemoVoucherType(inv.invoice_type) ? 'KACCHA_ESTIMATE' : 'PAKKA_GST',
      partyId: inv.party_id,
      partyName: party?.name || inv.party_name || 'Counter Cash',
      areaName: resolvePartyAreaName(party, areaNameById),
      totalPaise: total,
      paidAmountPaise: paid,
      balanceAmountPaise: bal,
      paymentStatus:
        inv.payment_status || (bal <= 0 ? 'PAID' : paid > 0 ? 'PARTIAL' : 'UNPAID'),
    });
  }

  rows.sort((a, b) => b.invoiceDate.localeCompare(a.invoiceDate));

  return {
    rows,
    partyCount: distinctParties.size,
    voucherCount: rows.length,
    totalSalesPaise: totalSales.toNumber(),
    totalCollectedPaise: totalCollected.toNumber(),
    pendingBalancePaise: totalPending.toNumber(),
  };
}

/**
 * Computes separate Tax Invoice Pending and Estimate Memo Pending totals (in paise)
 * using exact Decimal arithmetic, excluding cancelled/voided bills and converted memos.
 */
export interface SeparateVoucherTotals {
  taxInvoiceBilledPaise: number;
  taxInvoicePaidPaise: number;
  taxInvoicePendingPaise: number;
  estimateMemoBilledPaise: number;
  estimateMemoPaidPaise: number;
  estimateMemoPendingPaise: number;
}

export function computeSeparateVoucherPendingTotals(params: {
  invoices: LedgerInvoiceInput[];
  allowedPartyIds?: Set<string>;
  fromDate?: string;
  toDate?: string;
  salespersonName?: string;
}): SeparateVoucherTotals {
  const { invoices, allowedPartyIds, fromDate, toDate, salespersonName } = params;
  const spNorm = (salespersonName || '').trim().toLowerCase();
  let taxBilled = new Decimal(0);
  let taxPaid = new Decimal(0);
  let taxPending = new Decimal(0);
  let memoBilled = new Decimal(0);
  let memoPaid = new Decimal(0);
  let memoPending = new Decimal(0);

  for (const inv of invoices || []) {
    if (!inv) continue;
    const status = String(inv.status || 'ACTIVE').toUpperCase();
    if (status === 'VOIDED' || status === 'CANCELLED') continue;
    if (isMemoVoucherType(inv.invoice_type) && Boolean(inv.is_converted)) continue;
    if (allowedPartyIds && !allowedPartyIds.has(inv.party_id)) continue;
    if (spNorm && (inv.salesperson_name || '').trim().toLowerCase() !== spNorm) continue;

    const invDate = (inv.invoice_date || '').slice(0, 10);
    if (fromDate && invDate && invDate < fromDate) continue;
    if (toDate && invDate && invDate > toDate) continue;

    const total = Math.max(0, Math.trunc(Number(inv.total_paise || 0)));
    const paid = Math.max(0, Math.trunc(Number(inv.paid_amount_paise || 0)));
    const bal = Math.max(
      0,
      Math.trunc(Number(inv.balance_amount_paise ?? Math.max(0, total - paid)))
    );

    if (isMemoVoucherType(inv.invoice_type)) {
      memoBilled = memoBilled.plus(total);
      memoPaid = memoPaid.plus(paid);
      if (bal > 0) memoPending = memoPending.plus(bal);
    } else {
      taxBilled = taxBilled.plus(total);
      taxPaid = taxPaid.plus(paid);
      if (bal > 0) taxPending = taxPending.plus(bal);
    }
  }

  return {
    taxInvoiceBilledPaise: taxBilled.toNumber(),
    taxInvoicePaidPaise: taxPaid.toNumber(),
    taxInvoicePendingPaise: taxPending.toNumber(),
    estimateMemoBilledPaise: memoBilled.toNumber(),
    estimateMemoPaidPaise: memoPaid.toNumber(),
    estimateMemoPendingPaise: memoPending.toNumber(),
  };
}

export interface BillwiseBalanceRow {
  invoiceId: string;
  refNo: string;
  date: string;
  dateDDMMYY: string;
  invoiceType: 'PAKKA_GST' | 'KACCHA_ESTIMATE' | 'ESTIMATE_MEMO';
  isMemo: boolean;
  partyId: string;
  partyName: string;
  areaName: string;
  salespersonName: string;
  billAmtPaise: number;
  paidPaise: number;
  pendingBalancePaise: number;
}

export function buildBillwiseBalanceRows(params: {
  invoices: LedgerInvoiceInput[];
  parties?: LedgerPartyInput[];
  areas?: Array<{ id: string; name: string }>;
  allowedPartyIds?: Set<string>;
  fromDate?: string;
  toDate?: string;
  voucherScope?: 'ALL' | 'PAKKA_GST' | 'KACCHA_ESTIMATE';
  salespersonName?: string;
}): BillwiseBalanceRow[] {
  const {
    invoices,
    parties = [],
    areas = [],
    allowedPartyIds,
    fromDate,
    toDate,
    voucherScope = 'ALL',
    salespersonName,
  } = params;
  const partyById = new Map<string, LedgerPartyInput>();
  for (const p of parties) {
    if (p?.id) partyById.set(p.id, p);
  }
  const areaNameById = new Map<string, string>();
  for (const a of areas) {
    if (a?.id && a?.name) areaNameById.set(a.id, a.name);
  }
  const spNorm = (salespersonName || '').trim().toLowerCase();
  const rows: BillwiseBalanceRow[] = [];

  for (const inv of invoices || []) {
    if (!inv) continue;
    const status = String(inv.status || 'ACTIVE').toUpperCase();
    if (status === 'VOIDED' || status === 'CANCELLED') continue;
    const isMemo = isMemoVoucherType(inv.invoice_type);
    if (isMemo && Boolean(inv.is_converted)) continue;
    if (voucherScope === 'PAKKA_GST' && isMemo) continue;
    if (voucherScope === 'KACCHA_ESTIMATE' && !isMemo) continue;
    if (allowedPartyIds && !allowedPartyIds.has(inv.party_id)) continue;
    if (spNorm && (inv.salesperson_name || '').trim().toLowerCase() !== spNorm) continue;

    const invDate = (inv.invoice_date || '').slice(0, 10);
    if (fromDate && invDate && invDate < fromDate) continue;
    if (toDate && invDate && invDate > toDate) continue;

    const total = Math.max(0, Math.trunc(Number(inv.total_paise || 0)));
    const paid = Math.max(0, Math.trunc(Number(inv.paid_amount_paise || 0)));
    const bal = Math.max(
      0,
      Math.trunc(Number(inv.balance_amount_paise ?? Math.max(0, total - paid)))
    );
    if (bal <= 0) continue;

    const party = partyById.get(inv.party_id);
    const partyName = (party?.name || inv.party_name || 'Unknown Party').trim();
    const areaName = party ? resolvePartyAreaName(party, areaNameById) : 'Unassigned';

    rows.push({
      invoiceId: inv.id,
      refNo: inv.invoice_number || '-',
      date: invDate,
      dateDDMMYY: formatLedgerDateDDMMYY(invDate),
      invoiceType: inv.invoice_type,
      isMemo,
      partyId: inv.party_id,
      partyName,
      areaName,
      salespersonName: (inv.salesperson_name || party?.salesperson_name || '').trim(),
      billAmtPaise: total,
      paidPaise: paid,
      pendingBalancePaise: bal,
    });
  }

  rows.sort((a, b) => {
    const cmp = (a.date || '').localeCompare(b.date || '');
    if (cmp !== 0) return cmp;
    return (a.refNo || '').localeCompare(b.refNo || '');
  });

  return rows;
}

export interface PerPartyGroupedVoucherRow {
  invoiceId: string;
  refNo: string;
  date: string;
  dateDDMMYY: string;
  invoiceType: 'PAKKA_GST' | 'KACCHA_ESTIMATE' | 'ESTIMATE_MEMO';
  isMemo: boolean;
  isConverted: boolean;
  convertedInvoiceNumber?: string;
  partyId: string;
  partyName: string;
  areaName: string;
  salespersonName: string;
  billAmtPaise: number;
  paidPaise: number;
  pendingBalancePaise: number;
  remarks: string;
}

export interface PerPartyLedgerGroup {
  partyId: string;
  partyName: string;
  areaName: string;
  taxInvoices: PerPartyGroupedVoucherRow[];
  estimateMemos: PerPartyGroupedVoucherRow[];
  taxBilledPaise: number;
  taxPaidPaise: number;
  taxPendingPaise: number;
  memoBilledPaise: number;
  memoPaidPaise: number;
  memoPendingPaise: number;
}

export interface PerPartyGroupedLedgerResult {
  groups: PerPartyLedgerGroup[];
  grandTaxBilledPaise: number;
  grandTaxPaidPaise: number;
  grandTaxPendingPaise: number;
  grandMemoBilledPaise: number;
  grandMemoPaidPaise: number;
  grandMemoPendingPaise: number;
}

export function buildPerPartyGroupedLedger(params: {
  invoices: LedgerInvoiceInput[];
  parties?: LedgerPartyInput[];
  areas?: Array<{ id: string; name: string }>;
  allowedPartyIds?: Set<string>;
  fromDate?: string;
  toDate?: string;
  voucherScope?: 'ALL' | 'PAKKA_GST' | 'KACCHA_ESTIMATE';
  salespersonName?: string;
  billwiseOnly?: boolean;
}): PerPartyGroupedLedgerResult {
  const {
    invoices,
    parties = [],
    areas = [],
    allowedPartyIds,
    fromDate,
    toDate,
    voucherScope = 'ALL',
    salespersonName,
    billwiseOnly = false,
  } = params;

  const partyById = new Map<string, LedgerPartyInput>();
  for (const p of parties) {
    if (p?.id) partyById.set(p.id, p);
  }
  const areaNameById = new Map<string, string>();
  for (const a of areas) {
    if (a?.id && a?.name) areaNameById.set(a.id, a.name);
  }
  const invoiceNoById = new Map<string, string>();
  for (const inv of invoices || []) {
    if (inv?.id && inv?.invoice_number) {
      invoiceNoById.set(inv.id, inv.invoice_number);
    }
  }

  const spNorm = (salespersonName || '').trim().toLowerCase();
  const groupMap = new Map<string, PerPartyLedgerGroup>();

  for (const inv of invoices || []) {
    if (!inv) continue;
    const status = String(inv.status || 'ACTIVE').toUpperCase();
    if (status === 'VOIDED' || status === 'CANCELLED') continue;

    const isMemo = isMemoVoucherType(inv.invoice_type);
    const isConverted = isMemo && Boolean(inv.is_converted);
    if (voucherScope === 'PAKKA_GST' && isMemo) continue;
    if (voucherScope === 'KACCHA_ESTIMATE' && !isMemo) continue;
    if (allowedPartyIds && !allowedPartyIds.has(inv.party_id)) continue;
    if (spNorm && (inv.salesperson_name || '').trim().toLowerCase() !== spNorm) continue;

    const invDate = (inv.invoice_date || '').slice(0, 10);
    if (fromDate && invDate && invDate < fromDate) continue;
    if (toDate && invDate && invDate > toDate) continue;

    const total = Math.max(0, Math.trunc(Number(inv.total_paise || 0)));
    const paid = Math.max(0, Math.trunc(Number(inv.paid_amount_paise || 0)));
    const bal = Math.max(
      0,
      Math.trunc(Number(inv.balance_amount_paise ?? Math.max(0, total - paid)))
    );

    if (billwiseOnly && (isConverted || bal <= 0)) continue;

    const party = partyById.get(inv.party_id);
    const partyKey = inv.party_id || (inv.party_name || 'Unknown Party').trim();
    const partyName = (party?.name || inv.party_name || 'Unknown Party').trim();
    const areaName = party ? resolvePartyAreaName(party, areaNameById) : 'Unassigned';

    let grp = groupMap.get(partyKey);
    if (!grp) {
      grp = {
        partyId: partyKey,
        partyName,
        areaName,
        taxInvoices: [],
        estimateMemos: [],
        taxBilledPaise: 0,
        taxPaidPaise: 0,
        taxPendingPaise: 0,
        memoBilledPaise: 0,
        memoPaidPaise: 0,
        memoPendingPaise: 0,
      };
      groupMap.set(partyKey, grp);
    }

    const row: PerPartyGroupedVoucherRow = {
      invoiceId: inv.id,
      refNo: inv.invoice_number || '-',
      date: invDate,
      dateDDMMYY: formatLedgerDateDDMMYY(invDate),
      invoiceType: inv.invoice_type,
      isMemo,
      isConverted,
      convertedInvoiceNumber: inv.converted_invoice_id
        ? invoiceNoById.get(inv.converted_invoice_id)
        : undefined,
      partyId: partyKey,
      partyName,
      areaName,
      salespersonName: (inv.salesperson_name || party?.salesperson_name || '').trim(),
      billAmtPaise: total,
      paidPaise: paid,
      pendingBalancePaise: isConverted ? 0 : bal,
      remarks: isConverted
        ? `Converted -> ${inv.converted_invoice_id ? invoiceNoById.get(inv.converted_invoice_id) || 'Tax Invoice' : 'Tax Invoice'}`
        : '',
    };

    if (isMemo) {
      grp.estimateMemos.push(row);
      if (!isConverted) {
        grp.memoBilledPaise += total;
        grp.memoPaidPaise += paid;
        grp.memoPendingPaise += bal;
      }
    } else {
      grp.taxInvoices.push(row);
      grp.taxBilledPaise += total;
      grp.taxPaidPaise += paid;
      grp.taxPendingPaise += bal;
    }
  }

  const groups = Array.from(groupMap.values()).sort((a, b) =>
    a.partyName.localeCompare(b.partyName, undefined, { sensitivity: 'base' })
  );

  let grandTaxBilledPaise = 0;
  let grandTaxPaidPaise = 0;
  let grandTaxPendingPaise = 0;
  let grandMemoBilledPaise = 0;
  let grandMemoPaidPaise = 0;
  let grandMemoPendingPaise = 0;

  for (const grp of groups) {
    grp.taxInvoices.sort((a, b) => a.date.localeCompare(b.date) || a.refNo.localeCompare(b.refNo));
    grp.estimateMemos.sort((a, b) => a.date.localeCompare(b.date) || a.refNo.localeCompare(b.refNo));
    grandTaxBilledPaise += grp.taxBilledPaise;
    grandTaxPaidPaise += grp.taxPaidPaise;
    grandTaxPendingPaise += grp.taxPendingPaise;
    grandMemoBilledPaise += grp.memoBilledPaise;
    grandMemoPaidPaise += grp.memoPaidPaise;
    grandMemoPendingPaise += grp.memoPendingPaise;
  }

  return {
    groups,
    grandTaxBilledPaise,
    grandTaxPaidPaise,
    grandTaxPendingPaise,
    grandMemoBilledPaise,
    grandMemoPaidPaise,
    grandMemoPendingPaise,
  };
}
