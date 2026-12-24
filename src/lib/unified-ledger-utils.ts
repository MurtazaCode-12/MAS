import Decimal from 'decimal.js';
import { formatDateDDMMYY } from './date-format';
import { formatINR } from './money';
import { escapeHtml } from './print-engine';

export type LedgerViewMode = 'STANDARD' | 'BILL_WISE' | 'AMOUNT_WISE';
export type LedgerDocTypeFilter = 'ALL' | 'PAKKA_GST' | 'KACCHA_ESTIMATE';
export type LedgerAmountSortDirection = 'DESC' | 'ASC';
export type LedgerPaperSize = 'A5' | 'A4';

export interface UnifiedLedgerParty {
  id: string;
  name: string;
  area_name?: string | null;
  district_name?: string | null;
  phone?: string | null;
  whatsapp_no?: string | null;
  is_system_cash?: boolean;
  opening_balance_paise?: number;
  current_balance_paise?: number;
  salesperson_name?: string | null;
}

export interface UnifiedLedgerInvoice {
  id: string;
  party_id?: string | null;
  invoice_number: string;
  invoice_type: 'PAKKA_GST' | 'KACCHA_ESTIMATE';
  invoice_date: string;
  created_at?: string;
  grand_total_paise?: number | null;
  total_paise?: number | null;
  paid_amount_paise?: number | null;
  discount_paise?: number | null;
  status?: string | null;
  voided_at?: string | null;
  is_converted?: boolean | null;
  converted_invoice_id?: string | null;
  salesperson_name?: string | null;
  notes?: string | null;
  remarks?: string | null;
  transport_name?: string | null;
  transporter_name?: string | null;
}

export interface UnifiedLedgerReceipt {
  id: string;
  party_id?: string | null;
  receipt_number?: string | null;
  receipt_date?: string | null;
  payment_date?: string | null;
  created_at?: string;
  net_total_paise?: number | null;
  amount_paise?: number | null;
  total_discount_paise?: number | null;
  discount_paise?: number | null;
  payment_mode?: string | null;
  status?: string | null;
  narration?: string | null;
  notes?: string | null;
  remarks?: string | null;
}

export interface UnifiedLedgerRow {
  rowKind: 'OPENING' | 'TXN' | 'PLACEHOLDER';
  id: string;
  entityType: 'OPENING' | 'INVOICE' | 'RECEIPT' | 'PLACEHOLDER';
  partyId: string;
  partyName: string;
  refNo: string;
  refDate: string;
  refDateFormatted: string;
  txnTypeLabel: string;
  invoiceType?: 'PAKKA_GST' | 'KACCHA_ESTIMATE';
  isConverted: boolean;
  convertedToNumber?: string | null;
  debitPaise: number;
  creditPaise: number;
  discPaise: number;
  closingPaise: number;
  billAmountPaise: number;
  paidAdjustedPaise: number;
  pendingBalancePaise: number;
  remarks: string;
  canDeleteMemo: boolean;
  canNavigate: boolean;
  salespersonName: string;
}

export function formatClosingDrCr(paise: number): string {
  const num = Number(paise || 0);
  const absStr = formatINR(Math.abs(num));
  return `${absStr} ${num < 0 ? 'Cr' : 'Dr'}`;
}

export interface UnifiedPartyGroup {
  partyId: string;
  partyName: string;
  areaName: string;
  phone: string;
  rows: UnifiedLedgerRow[];
  taxInvoiceTotalPaise: number;
  estimateMemoTotalPaise: number;
  closingBalancePaise: number;
}

export interface UnifiedLedgerTotals {
  taxInvoiceTotalPaise: number;
  estimateMemoTotalPaise: number;
  closingBalancePaise: number;
}

export interface UnifiedLedgerResult {
  groups: UnifiedPartyGroup[];
  flatRows: UnifiedLedgerRow[];
  grandTotals: UnifiedLedgerTotals;
}

/**
 * Extracts numeric memo/bill sequence for deterministic oldest-to-newest sorting.
 */
export function extractNumericDocOrder(docNo: string): number {
  const m = /(\d+)(?!.*\d)/.exec(String(docNo || ''));
  return m ? Number(m[1]) : 0;
}

/**
 * Auto-selects A5 when exactly 1 customer is selected (and no Area/Salesperson filter);
 * otherwise A4. Respects explicit manualOverride ('A5' | 'A4').
 */
export function resolveLedgerPrintPaperSize(params: {
  selectedCustomerIds: string[];
  selectedAreaIds: string[];
  selectedSalespersons: string[];
  manualOverride?: LedgerPaperSize | null;
}): LedgerPaperSize {
  if (params.manualOverride === 'A5' || params.manualOverride === 'A4') {
    return params.manualOverride;
  }
  if (
    params.selectedCustomerIds.length === 1 &&
    params.selectedAreaIds.length === 0 &&
    params.selectedSalespersons.length === 0
  ) {
    return 'A5';
  }
  return 'A4';
}

function isInvoiceCancelled(inv: UnifiedLedgerInvoice): boolean {
  const st = String(inv.status || 'ACTIVE').toUpperCase();
  return st === 'CANCELLED' || st === 'VOIDED' || st === 'DELETED' || Boolean(inv.voided_at);
}

function isReceiptCancelled(rcp: UnifiedLedgerReceipt): boolean {
  const st = String(rcp.status || 'ACTIVE').toUpperCase();
  return st === 'CANCELLED' || st === 'VOIDED' || st === 'DELETED';
}

function getInvoiceGrandPaise(inv: UnifiedLedgerInvoice): number {
  return Number(inv.grand_total_paise ?? inv.total_paise ?? 0) || 0;
}

/**
 * Builds Standard Per-Party Grouped, Bill-Wise, or Amount-Wise Ledger output
 * with strict zero-double-counting of converted memos and exact Decimal paise math.
 */
export function buildUnifiedLedgerData(params: {
  parties: UnifiedLedgerParty[];
  invoices: UnifiedLedgerInvoice[];
  receipts: UnifiedLedgerReceipt[];
  selectedAreaNames?: string[];
  selectedCustomerIds?: string[];
  selectedSalespersons?: string[];
  fromDate?: string;
  toDate?: string;
  docType?: LedgerDocTypeFilter;
  viewMode: LedgerViewMode;
  amountSortDirection?: LedgerAmountSortDirection;
}): UnifiedLedgerResult {
  const {
    parties,
    invoices,
    receipts,
    selectedAreaNames = [],
    selectedCustomerIds = [],
    selectedSalespersons = [],
    fromDate = '',
    toDate = '',
    docType = 'ALL',
    viewMode,
    amountSortDirection = 'DESC',
  } = params;

  const areaSet = new Set(selectedAreaNames.map((a) => a.trim().toLowerCase()).filter(Boolean));
  const custSet = new Set(selectedCustomerIds.filter(Boolean));
  const spSet = new Set(selectedSalespersons.map((s) => s.trim().toLowerCase()).filter(Boolean));

  const partyById = new Map<string, UnifiedLedgerParty>();
  for (const p of parties) {
    partyById.set(p.id, p);
  }

  const invoiceNumberById = new Map<string, string>();
  for (const inv of invoices) {
    if (inv.id && inv.invoice_number) {
      invoiceNumberById.set(inv.id, inv.invoice_number);
    }
  }

  const eligibleParties = parties.filter((p) => {
    if (custSet.size > 0 && !custSet.has(p.id)) return false;
    if (areaSet.size > 0) {
      const pArea = String(p.area_name || p.district_name || '').trim().toLowerCase();
      if (!areaSet.has(pArea)) return false;
    }
    return true;
  });

  const eligiblePartyIds = new Set(eligibleParties.map((p) => p.id));

  // Filter active invoices
  const activeInvoices = invoices.filter((inv) => {
    if (isInvoiceCancelled(inv)) return false;
    const pid = inv.party_id || '';
    if (!eligiblePartyIds.has(pid)) return false;
    if (docType !== 'ALL' && inv.invoice_type !== docType) return false;
    if (fromDate && String(inv.invoice_date || '') < fromDate) return false;
    if (toDate && String(inv.invoice_date || '') > toDate) return false;
    if (spSet.size > 0) {
      const sp = String(inv.salesperson_name || partyById.get(pid)?.salesperson_name || '')
        .trim()
        .toLowerCase();
      if (!spSet.has(sp)) return false;
    }
    return true;
  });

  // Filter active receipts (skip if docType !== 'ALL' or in BILL_WISE / AMOUNT_WISE)
  const activeReceipts =
    viewMode === 'STANDARD' && docType === 'ALL' && spSet.size === 0
      ? receipts.filter((rcp) => {
          if (isReceiptCancelled(rcp)) return false;
          const pid = rcp.party_id || '';
          if (!eligiblePartyIds.has(pid)) return false;
          const rDate = String(rcp.receipt_date || rcp.payment_date || '').slice(0, 10);
          if (fromDate && rDate && rDate < fromDate) return false;
          if (toDate && rDate && rDate > toDate) return false;
          return true;
        })
      : [];

  if (viewMode === 'BILL_WISE') {
    const openBills = activeInvoices
      .filter((inv) => {
        if (inv.is_converted === true) return false;
        const total = getInvoiceGrandPaise(inv);
        const paid = Number(inv.paid_amount_paise ?? 0) || 0;
        return total - paid > 0;
      })
      .sort((a, b) => {
        const dCmp = String(a.invoice_date || '').localeCompare(String(b.invoice_date || ''));
        if (dCmp !== 0) return dCmp;
        const nCmp =
          extractNumericDocOrder(a.invoice_number) - extractNumericDocOrder(b.invoice_number);
        if (nCmp !== 0) return nCmp;
        return String(a.created_at || '').localeCompare(String(b.created_at || ''));
      });

    const groupedMap = new Map<string, UnifiedPartyGroup>();
    let grandTax = new Decimal(0);
    let grandMemo = new Decimal(0);
    let grandClosing = new Decimal(0);

    for (const inv of openBills) {
      const pid = inv.party_id || 'UNKNOWN';
      const party = partyById.get(pid);
      const total = getInvoiceGrandPaise(inv);
      const paid = Number(inv.paid_amount_paise ?? 0) || 0;
      const pending = new Decimal(total).minus(paid).toNumber();

      if (!groupedMap.has(pid)) {
        groupedMap.set(pid, {
          partyId: pid,
          partyName: party?.name || 'Customer',
          areaName: party?.area_name || party?.district_name || '',
          phone: party?.phone || party?.whatsapp_no || '',
          rows: [],
          taxInvoiceTotalPaise: 0,
          estimateMemoTotalPaise: 0,
          closingBalancePaise: 0,
        });
      }
      const grp = groupedMap.get(pid)!;
      const row: UnifiedLedgerRow = {
        rowKind: 'TXN',
        id: inv.id,
        entityType: 'INVOICE',
        partyId: pid,
        partyName: grp.partyName,
        refNo: inv.invoice_number,
        refDate: String(inv.invoice_date || ''),
        refDateFormatted: formatDateDDMMYY(inv.invoice_date),
        txnTypeLabel: inv.invoice_type === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo',
        invoiceType: inv.invoice_type,
        isConverted: false,
        debitPaise: total,
        creditPaise: paid,
        discPaise: Number(inv.discount_paise ?? 0) || 0,
        closingPaise: pending,
        billAmountPaise: total,
        paidAdjustedPaise: paid,
        pendingBalancePaise: pending,
        remarks: String(inv.remarks || inv.notes || inv.transport_name || inv.transporter_name || ''),
        canDeleteMemo: inv.invoice_type === 'KACCHA_ESTIMATE',
        canNavigate: true,
        salespersonName: String(inv.salesperson_name || ''),
      };
      grp.rows.push(row);

      if (inv.invoice_type === 'PAKKA_GST') {
        grp.taxInvoiceTotalPaise = new Decimal(grp.taxInvoiceTotalPaise).plus(pending).toNumber();
        grandTax = grandTax.plus(pending);
      } else {
        grp.estimateMemoTotalPaise = new Decimal(grp.estimateMemoTotalPaise).plus(pending).toNumber();
        grandMemo = grandMemo.plus(pending);
      }
      grp.closingBalancePaise = new Decimal(grp.closingBalancePaise).plus(pending).toNumber();
      grandClosing = grandClosing.plus(pending);
    }

    const groups = Array.from(groupedMap.values());
    const flatRows = groups.flatMap((g) => g.rows);
    return {
      groups,
      flatRows,
      grandTotals: {
        taxInvoiceTotalPaise: grandTax.toNumber(),
        estimateMemoTotalPaise: grandMemo.toNumber(),
        closingBalancePaise: grandClosing.toNumber(),
      },
    };
  }

  if (viewMode === 'AMOUNT_WISE') {
    let grandTax = new Decimal(0);
    let grandMemo = new Decimal(0);
    let grandClosing = new Decimal(0);

    const flatRows: UnifiedLedgerRow[] = activeInvoices
      .filter((inv) => inv.is_converted !== true)
      .map((inv) => {
        const pid = inv.party_id || 'UNKNOWN';
        const party = partyById.get(pid);
        const total = getInvoiceGrandPaise(inv);
        const paid = Number(inv.paid_amount_paise ?? 0) || 0;
        const pending = new Decimal(total).minus(paid).toNumber();

        if (inv.invoice_type === 'PAKKA_GST') {
          grandTax = grandTax.plus(pending);
        } else {
          grandMemo = grandMemo.plus(pending);
        }
        grandClosing = grandClosing.plus(pending);

        return {
          rowKind: 'TXN' as const,
          id: inv.id,
          entityType: 'INVOICE' as const,
          partyId: pid,
          partyName: party?.name || 'Customer',
          refNo: inv.invoice_number,
          refDate: String(inv.invoice_date || ''),
          refDateFormatted: formatDateDDMMYY(inv.invoice_date),
          txnTypeLabel: inv.invoice_type === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo',
          invoiceType: inv.invoice_type,
          isConverted: false,
          debitPaise: total,
          creditPaise: paid,
          discPaise: Number(inv.discount_paise ?? 0) || 0,
          closingPaise: pending,
          billAmountPaise: total,
          paidAdjustedPaise: paid,
          pendingBalancePaise: pending,
          remarks: String(inv.remarks || inv.notes || ''),
          canDeleteMemo: inv.invoice_type === 'KACCHA_ESTIMATE',
          canNavigate: true,
          salespersonName: String(inv.salesperson_name || ''),
        };
      })
      .sort((a, b) => {
        const cmp =
          amountSortDirection === 'DESC'
            ? b.pendingBalancePaise - a.pendingBalancePaise
            : a.pendingBalancePaise - b.pendingBalancePaise;
        if (cmp !== 0) return cmp;
        return String(a.refDate).localeCompare(String(b.refDate));
      });

    return {
      groups: [],
      flatRows,
      grandTotals: {
        taxInvoiceTotalPaise: grandTax.toNumber(),
        estimateMemoTotalPaise: grandMemo.toNumber(),
        closingBalancePaise: grandClosing.toNumber(),
      },
    };
  }

  // STANDARD Per-Party Grouped Mode
  const invByParty = new Map<string, UnifiedLedgerInvoice[]>();
  for (const inv of activeInvoices) {
    const pid = inv.party_id || '';
    if (!invByParty.has(pid)) invByParty.set(pid, []);
    invByParty.get(pid)!.push(inv);
  }

  const rcpByParty = new Map<string, UnifiedLedgerReceipt[]>();
  for (const rcp of activeReceipts) {
    const pid = rcp.party_id || '';
    if (!rcpByParty.has(pid)) rcpByParty.set(pid, []);
    rcpByParty.get(pid)!.push(rcp);
  }

  const preInvByParty = new Map<string, UnifiedLedgerInvoice[]>();
  const preRcpByParty = new Map<string, UnifiedLedgerReceipt[]>();
  if (fromDate) {
    for (const inv of invoices) {
      if (isInvoiceCancelled(inv) || inv.is_converted === true) continue;
      const pid = inv.party_id || '';
      if (!eligiblePartyIds.has(pid)) continue;
      if (docType !== 'ALL' && inv.invoice_type !== docType) continue;
      if (spSet.size > 0) {
        const sp = String(inv.salesperson_name || partyById.get(pid)?.salesperson_name || '')
          .trim()
          .toLowerCase();
        if (!spSet.has(sp)) continue;
      }
      if (String(inv.invoice_date || '') < fromDate) {
        if (!preInvByParty.has(pid)) preInvByParty.set(pid, []);
        preInvByParty.get(pid)!.push(inv);
      }
    }
    if (docType === 'ALL' && spSet.size === 0) {
      for (const rcp of receipts) {
        if (isReceiptCancelled(rcp)) continue;
        const pid = rcp.party_id || '';
        if (!eligiblePartyIds.has(pid)) continue;
        const rDate = String(rcp.receipt_date || rcp.payment_date || '').slice(0, 10);
        if (rDate && rDate < fromDate) {
          if (!preRcpByParty.has(pid)) preRcpByParty.set(pid, []);
          preRcpByParty.get(pid)!.push(rcp);
        }
      }
    }
  }

  const groups: UnifiedPartyGroup[] = [];
  let grandTax = new Decimal(0);
  let grandMemo = new Decimal(0);
  let grandClosing = new Decimal(0);

  for (const party of eligibleParties) {
    const pInvs = invByParty.get(party.id) || [];
    const pRcps = rcpByParty.get(party.id) || [];
    if (spSet.size > 0) {
      const partySp = String(party.salesperson_name || '').trim().toLowerCase();
      if (pInvs.length === 0 && !spSet.has(partySp)) continue;
    }

    let effectiveOpeningDec = new Decimal(Number(party.opening_balance_paise ?? 0) || 0);
    if (fromDate) {
      for (const preInv of preInvByParty.get(party.id) || []) {
        effectiveOpeningDec = effectiveOpeningDec.plus(getInvoiceGrandPaise(preInv));
      }
      for (const preRcp of preRcpByParty.get(party.id) || []) {
        const amt = Number(preRcp.net_total_paise ?? preRcp.amount_paise ?? 0) || 0;
        const disc = Number(preRcp.total_discount_paise ?? preRcp.discount_paise ?? 0) || 0;
        effectiveOpeningDec = effectiveOpeningDec.minus(amt).minus(disc);
      }
    }
    const effectiveOpeningPaise = effectiveOpeningDec.toNumber();

    type ChronEntry =
      | { kind: 'INV'; sortDate: string; createdAt: string; inv: UnifiedLedgerInvoice }
      | { kind: 'RCP'; sortDate: string; createdAt: string; rcp: UnifiedLedgerReceipt };

    const entries: ChronEntry[] = [
      ...pInvs.map((inv) => ({
        kind: 'INV' as const,
        sortDate: String(inv.invoice_date || ''),
        createdAt: String(inv.created_at || ''),
        inv,
      })),
      ...pRcps.map((rcp) => ({
        kind: 'RCP' as const,
        sortDate: String(rcp.receipt_date || rcp.payment_date || '').slice(0, 10),
        createdAt: String(rcp.created_at || ''),
        rcp,
      })),
    ].sort((a, b) => {
      const dCmp = a.sortDate.localeCompare(b.sortDate);
      if (dCmp !== 0) return dCmp;
      return a.createdAt.localeCompare(b.createdAt);
    });

    let running = new Decimal(effectiveOpeningPaise);
    let partyTax = new Decimal(0);
    let partyMemo = new Decimal(0);
    const rows: UnifiedLedgerRow[] = [];

    if (effectiveOpeningPaise !== 0) {
      rows.push({
        rowKind: 'OPENING',
        id: `opening-${party.id}`,
        entityType: 'OPENING',
        partyId: party.id,
        partyName: party.name,
        refNo: '—',
        refDate: fromDate || '',
        refDateFormatted: fromDate ? formatDateDDMMYY(fromDate) : '—',
        txnTypeLabel: 'Opening Balance',
        isConverted: false,
        debitPaise: effectiveOpeningPaise > 0 ? effectiveOpeningPaise : 0,
        creditPaise: effectiveOpeningPaise < 0 ? Math.abs(effectiveOpeningPaise) : 0,
        discPaise: 0,
        closingPaise: effectiveOpeningPaise,
        billAmountPaise: 0,
        paidAdjustedPaise: 0,
        pendingBalancePaise: 0,
        remarks: '',
        canDeleteMemo: false,
        canNavigate: false,
        salespersonName: String(party.salesperson_name || ''),
      });
    }

    for (const item of entries) {
      if (item.kind === 'INV') {
        const inv = item.inv;
        const isConverted = inv.is_converted === true;
        const convertedToNumber =
          isConverted && inv.converted_invoice_id
            ? invoiceNumberById.get(inv.converted_invoice_id) || null
            : null;
        const total = getInvoiceGrandPaise(inv);
        const isReturn = !isConverted && total < 0;
        const debit = isConverted || isReturn ? 0 : total;
        const credit = isReturn ? Math.abs(total) : 0;

        if (!isConverted) {
          if (isReturn) {
            running = running.minus(credit);
          } else {
            running = running.plus(debit);
          }
          if (inv.invoice_type === 'PAKKA_GST') {
            partyTax = partyTax.plus(total);
          } else {
            partyMemo = partyMemo.plus(total);
          }
        }

        const paid = Number(inv.paid_amount_paise ?? 0) || 0;
        rows.push({
          rowKind: 'TXN',
          id: inv.id,
          entityType: 'INVOICE',
          partyId: party.id,
          partyName: party.name,
          refNo: inv.invoice_number,
          refDate: item.sortDate,
          refDateFormatted: formatDateDDMMYY(item.sortDate),
          txnTypeLabel: isReturn
            ? 'Return'
            : inv.invoice_type === 'PAKKA_GST'
            ? 'Tax Invoice'
            : 'Estimate Memo',
          invoiceType: inv.invoice_type,
          isConverted,
          convertedToNumber,
          debitPaise: debit,
          creditPaise: credit,
          discPaise: Number(inv.discount_paise ?? 0) || 0,
          closingPaise: running.toNumber(),
          billAmountPaise: total,
          paidAdjustedPaise: paid,
          pendingBalancePaise: isConverted ? 0 : new Decimal(total).minus(paid).toNumber(),
          remarks: isConverted
            ? `Converted -> ${convertedToNumber || 'Tax Invoice'}`
            : String(inv.remarks || inv.notes || inv.transport_name || inv.transporter_name || ''),
          canDeleteMemo: inv.invoice_type === 'KACCHA_ESTIMATE' && !isConverted,
          canNavigate: true,
          salespersonName: String(inv.salesperson_name || ''),
        });
      } else {
        const rcp = item.rcp;
        const amt = Number(rcp.net_total_paise ?? rcp.amount_paise ?? 0) || 0;
        const disc = Number(rcp.total_discount_paise ?? rcp.discount_paise ?? 0) || 0;
        running = running.minus(amt).minus(disc);
        const rcpNote = String(rcp.narration || rcp.remarks || rcp.notes || '').trim();
        const recPrefix = rcp.receipt_number ? `RecNo: ${rcp.receipt_number}` : '';
        const remarksText = recPrefix && rcpNote ? `${recPrefix} • ${rcpNote}` : recPrefix || rcpNote;

        rows.push({
          rowKind: 'TXN',
          id: rcp.id,
          entityType: 'RECEIPT',
          partyId: party.id,
          partyName: party.name,
          refNo: String(rcp.receipt_number || 'RCPT'),
          refDate: item.sortDate,
          refDateFormatted: formatDateDDMMYY(item.sortDate),
          txnTypeLabel: 'Receipt',
          isConverted: false,
          debitPaise: 0,
          creditPaise: amt,
          discPaise: disc,
          closingPaise: running.toNumber(),
          billAmountPaise: 0,
          paidAdjustedPaise: amt,
          pendingBalancePaise: 0,
          remarks: remarksText,
          canDeleteMemo: false,
          canNavigate: true,
          salespersonName: '',
        });
      }
    }

    if (rows.length === 0) {
      rows.push({
        rowKind: 'PLACEHOLDER',
        id: `empty-${party.id}`,
        entityType: 'PLACEHOLDER',
        partyId: party.id,
        partyName: party.name,
        refNo: '—',
        refDate: '',
        refDateFormatted: '—',
        txnTypeLabel: 'No transactions in period',
        isConverted: false,
        debitPaise: 0,
        creditPaise: 0,
        discPaise: 0,
        closingPaise: 0,
        billAmountPaise: 0,
        paidAdjustedPaise: 0,
        pendingBalancePaise: 0,
        remarks: '',
        canDeleteMemo: false,
        canNavigate: false,
        salespersonName: String(party.salesperson_name || ''),
      });
    }

    const partyClosing = running.toNumber();
    grandTax = grandTax.plus(partyTax);
    grandMemo = grandMemo.plus(partyMemo);
    grandClosing = grandClosing.plus(partyClosing);

    groups.push({
      partyId: party.id,
      partyName: party.name,
      areaName: party.area_name || party.district_name || '',
      phone: party.phone || party.whatsapp_no || '',
      rows,
      taxInvoiceTotalPaise: partyTax.toNumber(),
      estimateMemoTotalPaise: partyMemo.toNumber(),
      closingBalancePaise: partyClosing,
    });
  }

  return {
    groups,
    flatRows: groups.flatMap((g) => g.rows),
    grandTotals: {
      taxInvoiceTotalPaise: grandTax.toNumber(),
      estimateMemoTotalPaise: grandMemo.toNumber(),
      closingBalancePaise: grandClosing.toNumber(),
    },
  };
}

export function filterLedgerRowsByQuickSearch(
  rows: readonly UnifiedLedgerRow[],
  quickSearch: string,
  areaByPartyId?: Map<string, string>
): UnifiedLedgerRow[] {
  const q = String(quickSearch || '').trim().toLowerCase();
  if (!q) return [...rows];
  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [...rows];
  return rows.filter((r) => {
    const area = areaByPartyId?.get(r.partyId) || '';
    const hay = [
      r.refNo,
      r.partyName,
      area,
      r.txnTypeLabel,
      r.remarks,
      r.refDateFormatted,
      formatINR(r.debitPaise),
      formatINR(r.creditPaise),
      formatINR(r.closingPaise),
      formatINR(r.billAmountPaise),
      formatINR(r.pendingBalancePaise),
      String(Math.round((r.billAmountPaise || r.debitPaise || r.creditPaise || 0) / 100)),
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return tokens.every((t) => hay.includes(t));
  });
}

/**
 * Generates clean, zero-browser-header HTML for A5 or A4 Unified Master Ledger printing
 * via the isolated Blob-URL iframe engine (#mas-print-iframe).
 */
export function buildUnifiedLedgerPrintHtml(params: {
  storeName: string;
  paperSize: LedgerPaperSize;
  viewMode: LedgerViewMode;
  data: UnifiedLedgerResult;
  filterSummary: string;
}): string {
  const { storeName, paperSize, viewMode, data, filterSummary } = params;
  const pagePad = paperSize === 'A5' ? '6mm' : '8mm';
  const fontSize = paperSize === 'A5' ? '10.5px' : '11.5px';

  const bodyRowsHtml =
    viewMode === 'AMOUNT_WISE'
      ? data.flatRows
          .map(
            (r) => `
          <tr class="${r.invoiceType === 'PAKKA_GST' ? 'row-tax' : 'row-memo'}">
            <td>${escapeHtml(r.partyName)}</td>
            <td class="mono">${escapeHtml(r.refNo)}</td>
            <td>${escapeHtml(r.refDateFormatted)}</td>
            <td>${escapeHtml(r.txnTypeLabel)}</td>
            <td class="num">${escapeHtml(formatINR(r.billAmountPaise))}</td>
            <td class="num bold">${escapeHtml(formatINR(r.pendingBalancePaise))}</td>
          </tr>`
          )
          .join('')
      : data.groups
          .map((grp) => {
            const headerRow = `<tr class="party-hdr"><td colspan="8">${escapeHtml(grp.partyName)}${grp.areaName ? ` (${escapeHtml(grp.areaName)})` : ''}</td></tr>`;
            const txnRows = grp.rows
              .map((r) =>
                viewMode === 'BILL_WISE'
                  ? `<tr class="${r.invoiceType === 'PAKKA_GST' ? 'row-tax' : 'row-memo'}">
                      <td class="mono">${escapeHtml(r.refNo)}</td>
                      <td>${escapeHtml(r.refDateFormatted)}</td>
                      <td>${escapeHtml(r.txnTypeLabel)}</td>
                      <td class="num">${escapeHtml(formatINR(r.billAmountPaise))}</td>
                      <td class="num">${escapeHtml(formatINR(r.paidAdjustedPaise))}</td>
                      <td class="num bold">${escapeHtml(formatINR(r.pendingBalancePaise))}</td>
                      <td colspan="2">${escapeHtml(r.remarks)}</td>
                    </tr>`
                  : `<tr class="${
                      r.rowKind === 'PLACEHOLDER'
                        ? 'row-empty'
                        : r.rowKind === 'OPENING'
                        ? 'row-open'
                        : r.txnTypeLabel === 'Return'
                        ? 'row-ret'
                        : r.entityType === 'RECEIPT'
                        ? 'row-rcpt'
                        : r.invoiceType === 'PAKKA_GST'
                        ? 'row-tax'
                        : 'row-memo'
                    }">
                      <td class="mono">${escapeHtml(r.refNo)}</td>
                      <td>${escapeHtml(r.refDateFormatted)}</td>
                      <td>${escapeHtml(r.txnTypeLabel)}</td>
                      <td class="num">${r.debitPaise ? escapeHtml(formatINR(r.debitPaise)) : ''}</td>
                      <td class="num">${r.creditPaise ? escapeHtml(formatINR(r.creditPaise)) : ''}</td>
                      <td class="num">${r.discPaise ? escapeHtml(formatINR(r.discPaise)) : ''}</td>
                      <td class="num bold">${escapeHtml(formatClosingDrCr(r.closingPaise))}</td>
                      <td class="rem">${escapeHtml(r.remarks)}</td>
                    </tr>`
              )
              .join('');

            const subtotals = `
              <tr class="sub-tax"><td colspan="6">Party Tax Invoice Total</td><td class="num bold" colspan="2">${escapeHtml(formatINR(grp.taxInvoiceTotalPaise))}</td></tr>
              <tr class="sub-memo"><td colspan="6">Party Estimate Memo Total</td><td class="num bold" colspan="2">${escapeHtml(formatINR(grp.estimateMemoTotalPaise))}</td></tr>
              <tr class="sub-close"><td colspan="6">Party Closing Balance</td><td class="num bold" colspan="2">${escapeHtml(formatClosingDrCr(grp.closingBalancePaise))}</td></tr>
            `;
            return headerRow + txnRows + subtotals;
          })
          .join('');

  const headCols =
    viewMode === 'AMOUNT_WISE'
      ? `<tr><th>Party</th><th>RefNo</th><th>RefDate</th><th>Transaction Type</th><th class="num">Bill Amt</th><th class="num">Pending Amt</th></tr>`
      : viewMode === 'BILL_WISE'
      ? `<tr><th>RefNo</th><th>RefDate</th><th>Transaction Type</th><th class="num">Bill Amt</th><th class="num">Paid / Adj</th><th class="num">Pending Bal</th><th colspan="2">Remarks</th></tr>`
      : `<tr><th style="width:9%">RefNo</th><th style="width:9%">RefDate</th><th style="width:14%">Transaction Type</th><th class="num" style="width:12%">DebitAmt</th><th class="num" style="width:12%">CreditAmt</th><th class="num" style="width:9%">Disc</th><th class="num" style="width:15%">Closing</th><th style="width:20%">Remarks</th></tr>`;

  return `
    <style>
      @page { size: ${paperSize} portrait; margin: 0 !important; }
      .ledger-page { padding: ${pagePad}; font-family: Arial, sans-serif; font-size: ${fontSize}; color: #0F172A; }
      .hdr { display: flex; justify-content: space-between; align-items: flex-end; border-bottom: 2px solid #0F172A; padding-bottom: 4px; margin-bottom: 6px; }
      .hdr h1 { margin: 0; font-size: 15px; font-weight: 800; }
      .hdr .meta { font-size: 10px; color: #475569; text-align: right; }
      table { width: 100%; border-collapse: collapse; table-layout: fixed; }
      th, td { border: 1px solid #CBD5E1; padding: 3px 4px; vertical-align: top; word-wrap: break-word; overflow-wrap: break-word; }
      th { background: #F1F5F9; font-weight: 700; text-align: left; }
      .num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
      .mono { font-family: monospace; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
      .rem { overflow: hidden; text-overflow: ellipsis; }
      .bold { font-weight: 700; }
      .party-hdr td { background: #FEF3C7; font-weight: 800; font-size: 11px; }
      .row-tax td { background: #DBEAFE; }
      .row-memo td { background: #FEF3C7; }
      .row-rcpt td { background: #FFFFFF; }
      .row-ret td { background: #FFE4E6; }
      .row-open td { background: #F8FAFC; font-weight: 600; }
      .row-empty td { background: #F8FAFC; color: #64748B; font-style: italic; }
      .sub-tax td { background: #DBEAFE; color: #1E3A8A; font-weight: 700; }
      .sub-memo td { background: #FEF3C7; color: #78350F; font-weight: 700; }
      .sub-close td { background: #D1FAE5; color: #064E3B; font-weight: 800; }
      .grand-foot td { background: #0F172A; color: #FFFFFF; font-weight: 800; }
    </style>
    <div class="ledger-page">
      <div class="hdr">
        <div>
          <h1>${escapeHtml(storeName || 'MAS')} — Master Ledger</h1>
          <div style="font-size:10px;color:#475569;">${escapeHtml(filterSummary)}</div>
        </div>
        <div class="meta">Mode: ${escapeHtml(viewMode)} &bull; Paper: ${paperSize}</div>
      </div>
      <table>
        <thead>${headCols}</thead>
        <tbody>${bodyRowsHtml}</tbody>
        <tfoot>
          <tr class="grand-foot">
            <td colspan="${viewMode === 'AMOUNT_WISE' ? 2 : 3}">GRAND TOTAL BALANCE</td>
            <td class="num">Tax: ${escapeHtml(formatINR(data.grandTotals.taxInvoiceTotalPaise))}</td>
            <td class="num">Memo: ${escapeHtml(formatINR(data.grandTotals.estimateMemoTotalPaise))}</td>
            <td class="num" colspan="${viewMode === 'AMOUNT_WISE' ? 1 : 3}">Closing: ${escapeHtml(formatClosingDrCr(data.grandTotals.closingBalancePaise))}</td>
          </tr>
        </tfoot>
      </table>
    </div>
  `;
}
