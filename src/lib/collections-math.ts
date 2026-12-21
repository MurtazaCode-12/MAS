import Decimal from 'decimal.js';

export interface CollectionInvoiceLike {
  id: string;
  invoice_type: string;
  invoice_date: string;
  paid_amount_paise?: number | null;
  status?: string | null;
  is_converted?: boolean | null;
}

export interface CollectionBillPaymentLike {
  id?: string;
  invoice_id?: string | null;
  receipt_id?: string | null;
  payment_date?: string | null;
  amount_paise?: number | null;
  status?: string | null;
}

export interface CollectionReceiptVoucherLike {
  id: string;
  receipt_date?: string | null;
  total_amount_paise?: number | null;
  amount_paise?: number | null;
  on_account_paise?: number | null;
  status?: string | null;
}

/**
 * Aggregates realized collections strictly by receipt / payment date (`payment_date` / `receipt_date`),
 * NOT by invoice_date — so payments collected this month against older invoices or On-Account cash
 * land in the exact month/day they were actually collected.
 */
export function aggregateCollectionsByPeriod(params: {
  invoices: CollectionInvoiceLike[];
  billPayments: CollectionBillPaymentLike[];
  receiptVouchers?: CollectionReceiptVoucherLike[];
  granularity: 'DAY' | 'MONTH';
  voucherTypeFilter?: 'ALL' | 'PAKKA_GST' | 'KACCHA_ESTIMATE';
}): Map<string, number> {
  const {
    invoices = [],
    billPayments = [],
    receiptVouchers = [],
    granularity,
    voucherTypeFilter = 'ALL',
  } = params;

  const toPeriodKey = (dateStr?: string | null): string | null => {
    const clean = String(dateStr || '').trim().slice(0, 10);
    if (!clean || clean.length < 7) return null;
    return granularity === 'DAY' ? clean : clean.slice(0, 7);
  };

  const invoiceById = new Map<string, CollectionInvoiceLike>();
  for (const inv of invoices) {
    if (inv?.id) invoiceById.set(inv.id, inv);
  }

  const periodTotals = new Map<string, Decimal>();
  const addToPeriod = (periodKey: string | null, amountPaise: number) => {
    if (!periodKey || amountPaise <= 0) return;
    const prev = periodTotals.get(periodKey) || new Decimal(0);
    periodTotals.set(periodKey, prev.plus(amountPaise));
  };

  const loggedByInvoice = new Map<string, number>();
  const allocatedByReceipt = new Map<string, number>();

  for (const bp of billPayments) {
    if (!bp) continue;
    const status = String(bp.status || 'ACTIVE').toUpperCase();
    if (status === 'VOIDED' || status === 'CANCELLED') continue;

    const amt = Math.max(0, Math.trunc(Number(bp.amount_paise || 0)));
    if (amt <= 0) continue;

    if (bp.receipt_id) {
      allocatedByReceipt.set(bp.receipt_id, (allocatedByReceipt.get(bp.receipt_id) || 0) + amt);
    }

    if (bp.invoice_id) {
      loggedByInvoice.set(bp.invoice_id, (loggedByInvoice.get(bp.invoice_id) || 0) + amt);
      const linkedInv = invoiceById.get(bp.invoice_id);
      if (voucherTypeFilter !== 'ALL' && linkedInv && linkedInv.invoice_type !== voucherTypeFilter) {
        continue;
      }
      if (voucherTypeFilter !== 'ALL' && !linkedInv) {
        continue;
      }
    } else if (voucherTypeFilter !== 'ALL') {
      continue;
    }

    addToPeriod(toPeriodKey(bp.payment_date), amt);
  }

  // On-Account / unallocated receipt_vouchers
  if (voucherTypeFilter === 'ALL') {
    for (const rv of receiptVouchers) {
      if (!rv) continue;
      const status = String(rv.status || 'ACTIVE').toUpperCase();
      if (status === 'VOIDED' || status === 'CANCELLED') continue;

      const totalAmt = Math.max(0, Math.trunc(Number(rv.total_amount_paise ?? rv.amount_paise ?? 0)));
      const allocatedAmt = allocatedByReceipt.get(rv.id) || 0;
      const unallocated =
        rv.on_account_paise !== undefined && rv.on_account_paise !== null
          ? Math.max(0, Math.trunc(Number(rv.on_account_paise)))
          : Math.max(0, totalAmt - allocatedAmt);

      addToPeriod(toPeriodKey(rv.receipt_date), unallocated);
    }
  }

  // Historical fallback for invoices whose paid_amount_paise exceeds logged bill_payments
  for (const inv of invoices) {
    if (!inv) continue;
    const invStatus = String(inv.status || 'ACTIVE').toUpperCase();
    if (invStatus === 'VOIDED' || invStatus === 'CANCELLED' || inv.is_converted) continue;
    if (voucherTypeFilter !== 'ALL' && inv.invoice_type !== voucherTypeFilter) continue;
    const paid = Math.max(0, Math.trunc(Number(inv.paid_amount_paise || 0)));
    const logged = loggedByInvoice.get(inv.id) || 0;
    const unloggedDelta = paid - logged;
    if (unloggedDelta > 0) {
      addToPeriod(toPeriodKey(inv.invoice_date), unloggedDelta);
    }
  }

  const out = new Map<string, number>();
  periodTotals.forEach((dec, key) => {
    out.set(key, dec.toNumber());
  });
  return out;
}
