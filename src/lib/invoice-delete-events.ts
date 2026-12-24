'use client';

export interface InvoicesDeletedEventDetail {
  storeId: string;
  deletedIds: string[];
}

export const MAS_INVOICES_DELETED_EVENT = 'mas:invoices-deleted';

/**
 * Pure signed stock reversal delta matching SQL Migration 1042:
 * - Normal sale (+5) -> +5 (restores stock)
 * - Negative-qty return (-2) -> -2 (reverses returned stock)
 * - Legacy negative-rate return (+2 @ -150) -> -2 (reverses returned stock)
 */
export function computeSignedStockReversalDelta(params: {
  baseQuantityDeducted?: number | null;
  quantity?: number | null;
  ratePaise?: number | null;
}): number {
  const base = Number(params.baseQuantityDeducted ?? 0);
  if (Number.isFinite(base) && base !== 0) {
    return base;
  }
  const qty = Number(params.quantity ?? 0);
  if (!Number.isFinite(qty) || qty === 0) {
    return 0;
  }
  if (qty < 0) {
    return qty;
  }
  const rate = Number(params.ratePaise ?? 0);
  if (Number.isFinite(rate) && rate < 0) {
    return -Math.abs(qty);
  }
  return Math.abs(qty);
}

export function isLocalOnlyInvoiceRecord(params: {
  id?: string | null;
  invoiceNumber?: string | null;
  syncStatus?: string | null;
  hasPendingCreateJob?: boolean;
}): boolean {
  const num = String(params.invoiceNumber || '').trim().toUpperCase();
  if (num.startsWith('LOC-') || num.startsWith('OFFLINE-')) return true;
  const st = String(params.syncStatus || '').trim().toLowerCase();
  if (st === 'pending' || st === 'failed') return true;
  if (params.hasPendingCreateJob) return true;
  const id = String(params.id || '').trim();
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) {
    return true;
  }
  return false;
}

/**
 * Broadcasts deleted invoice/memo IDs across Billing, Unified Ledger, and caches.
 */
export function emitInvoicesDeleted(storeId: string, deletedIds: string[]): void {
  if (typeof window === 'undefined' || !storeId || !deletedIds || deletedIds.length === 0) return;
  const cleanIds = Array.from(new Set(deletedIds.map((id) => String(id || '').trim()).filter(Boolean)));
  if (cleanIds.length === 0) return;
  window.dispatchEvent(
    new CustomEvent<InvoicesDeletedEventDetail>(MAS_INVOICES_DELETED_EVENT, {
      detail: { storeId, deletedIds: cleanIds },
    })
  );
}

export function subscribeInvoicesDeleted(
  handler: (detail: InvoicesDeletedEventDetail) => void
): () => void {
  if (typeof window === 'undefined') return () => {};
  const listener = (ev: Event) => {
    const custom = ev as CustomEvent<InvoicesDeletedEventDetail>;
    if (custom?.detail?.storeId && Array.isArray(custom.detail.deletedIds)) {
      handler(custom.detail);
    }
  };
  window.addEventListener(MAS_INVOICES_DELETED_EVENT, listener);
  return () => window.removeEventListener(MAS_INVOICES_DELETED_EVENT, listener);
}
