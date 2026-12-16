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
  invoice_type: 'PAKKA_GST' | 'KACCHA_ESTIMATE';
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
  invoice_id: string;
  party_id?: string | null;
  payment_number?: string | null;
  payment_date: string;
  amount_paise: number;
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

/**
 * Excludes VOIDED/CANCELLED bills AND converted Estimate Memos so financial
 * ledgers never double-count an Estimate Memo alongside its generated Tax Invoice.
 */
export function isEffectiveLedgerVoucher(
  inv: Pick<LedgerInvoiceInput, 'status' | 'is_converted' | 'invoice_type'>
): boolean {
  const status = String(inv.status || 'ACTIVE').toUpperCase();
  if (status === 'VOIDED' || status === 'CANCELLED') return false;
  if (inv.invoice_type === 'KACCHA_ESTIMATE' && Boolean(inv.is_converted)) return false;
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
  party: Pick<LedgerPartyInput, 'area_id' | 'area_name' | 'district_name'> | undefined,
  areaNameById?: Map<string, string>
): string {
  if (!party) return 'Unassigned Area';
  if (party.area_id && areaNameById?.has(party.area_id)) {
    return (areaNameById.get(party.area_id) || '').trim() || 'Unassigned Area';
  }
  const direct = (party.area_name || '').trim();
  if (direct) return direct;
  const dist = (party.district_name || '').trim();
  return dist || 'Unassigned Area';
}

/**
 * Pure float-free computation for /ledgers/customer:
 * Computes Opening Balance, Debit/Credit ledger rows, Running Balance & Closing Balance.
 */
export function computeCustomerLedgerStatement(params: {
  party: LedgerPartyInput | null;
  invoices: LedgerInvoiceInput[];
  payments?: LedgerPaymentInput[];
  fromDate?: string;
  toDate?: string;
}): CustomerLedgerSummary {
  const { party, invoices, payments = [], fromDate, toDate } = params;
  if (!party) {
    return {
      openingBalancePaise: 0,
      rows: [],
      totalDebitsPaise: 0,
      totalCreditsPaise: 0,
      closingBalancePaise: 0,
    };
  }

  const effectiveInvoices = invoices.filter(
    (inv) => inv.party_id === party.id && isEffectiveLedgerVoucher(inv)
  );
  const effectiveInvoiceIds = new Set(effectiveInvoices.map((i) => i.id));
  const invoiceById = new Map(effectiveInvoices.map((i) => [i.id, i]));

  // Collect raw credit events from bill_payments linked to effective invoices
  const paymentsByInvoice = new Map<string, number>();
  const rawTx: Array<Omit<CustomerLedgerTxRow, 'runningBalancePaise'>> = [];

  for (const inv of effectiveInvoices) {
    const isTax = inv.invoice_type === 'PAKKA_GST';
    rawTx.push({
      id: `inv-${inv.id}`,
      date: (inv.invoice_date || '').slice(0, 10),
      sortOrder: 1,
      docNumber: inv.invoice_number,
      voucherType: isTax ? 'TAX_INVOICE' : 'ESTIMATE_MEMO',
      particulars: isTax ? `Tax Invoice #${inv.invoice_number}` : `Estimate Memo #${inv.invoice_number}`,
      debitPaise: Math.max(0, Math.trunc(Number(inv.total_paise || 0))),
      creditPaise: 0,
      invoiceId: inv.id,
    });
  }

  for (const p of payments) {
    if (String(p.status || 'ACTIVE').toUpperCase() === 'VOIDED') continue;
    const belongsToParty = p.party_id === party.id || effectiveInvoiceIds.has(p.invoice_id);
    if (!belongsToParty) continue;
    // Skip payments belonging exclusively to voided/converted memos if invoice is present & excluded
    if (p.invoice_id && !effectiveInvoiceIds.has(p.invoice_id)) {
      const excludedInv = invoices.find((x) => x.id === p.invoice_id);
      if (excludedInv) continue;
    }

    const amt = Math.max(0, Math.trunc(Number(p.amount_paise || 0)));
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
        linkedInv ? `against #${linkedInv.invoice_number}` : null,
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
      invoiceType: inv.invoice_type,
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
