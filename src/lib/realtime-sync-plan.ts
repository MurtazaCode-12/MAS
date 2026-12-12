export const REALTIME_SYNC_TABLES = [
  'invoices',
  'bill_payments',
  'parties',
  'products',
  'product_variants',
  'sales_orders',
] as const;

export const REALTIME_DEBOUNCE_MS = 800;
export const WAKE_SYNC_COOLDOWN_MS = 30_000;

export interface RealtimeInvalidationPlan {
  queryKeys: string[][];
  emitFinancialInvalidated: boolean;
  skipProductsInEvent: boolean;
  emitSalesOrdersInvalidated: boolean;
}

/**
 * Pure planner mapping changed PostgreSQL table names -> affected TanStack Query keys
 * and legacy DOM event bridges for a single active tenant store.
 */
export function computeRealtimeInvalidationPlan(
  tables: Iterable<string>,
  storeId: string,
  opts: { trackStock: boolean }
): RealtimeInvalidationPlan {
  const tableSet = new Set(Array.from(tables));
  const keyMap = new Map<string, string[]>();
  const addKey = (key: string[]) => {
    keyMap.set(key.join('::'), key);
  };

  const hasInvoicesOrPayments = tableSet.has('invoices') || tableSet.has('bill_payments');
  const hasParties = tableSet.has('parties');
  const hasProductsOrVariants = tableSet.has('products') || tableSet.has('product_variants');
  const hasSalesOrders = tableSet.has('sales_orders');

  if (hasInvoicesOrPayments) {
    addKey(['invoices', storeId]);
    addKey(['ledger', storeId]);
    addKey(['bill-wise-outstanding', storeId]);
    addKey(['parties', storeId]);
    addKey(['dashboard', storeId]);
    addKey(['reports', storeId]);
    if (opts.trackStock) {
      addKey(['products', storeId]);
    }
  }

  if (hasParties) {
    addKey(['parties', storeId]);
  }

  if (hasProductsOrVariants) {
    addKey(['products', storeId]);
  }

  if (hasSalesOrders) {
    addKey(['sales-orders', storeId]);
  }

  return {
    queryKeys: Array.from(keyMap.values()),
    emitFinancialInvalidated: hasInvoicesOrPayments,
    skipProductsInEvent: !opts.trackStock && !hasProductsOrVariants,
    emitSalesOrdersInvalidated: hasSalesOrders,
  };
}
