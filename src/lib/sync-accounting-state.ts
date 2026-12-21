import { QueryClient } from '@tanstack/react-query';
import { invalidateFinancialState } from '@/context/MasterDataContext';

let browserQueryClient: QueryClient | null = null;

export function createMasQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: Infinity,
        gcTime: 1000 * 60 * 60, // 60 minutes in memory
        refetchInterval: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: true,
        retry: 1,
      },
    },
  });
}

export function getSharedQueryClient(): QueryClient {
  if (typeof window === 'undefined') {
    return createMasQueryClient();
  }
  if (!browserQueryClient) {
    browserQueryClient = createMasQueryClient();
  }
  return browserQueryClient;
}

export interface SyncAccountingOptions {
  partyId?: string;
  scope?: string;
}

/**
 * Centralized post-mutation cache invalidation across TanStack Query and legacy MasterDataContext listeners.
 * Wire into onSuccess of every financial/master mutation so Billing (F2), Parties (F4),
 * Master Bill Register, Inventory, Reports, and Daily Pulse update immediately with zero manual reload.
 */
export async function syncAccountingState(
  queryClient: QueryClient | null | undefined,
  storeId: string,
  opts?: SyncAccountingOptions
): Promise<void> {
  const client = queryClient || getSharedQueryClient();
  const keysToInvalidate: unknown[][] = [
    ['parties', storeId],
    ['products', storeId],
    ['invoices', storeId],
    ['ledger', storeId],
    ['bill-wise-outstanding', storeId],
    ['reports', storeId],
    ['dashboard', storeId],
    ['party-last-rates', storeId],
    ['customer-ledger'],
    ['area-ledger'],
    ['salesperson-ledger'],
    ['cash-entry'],
    ['receipt-vouchers'],
    ['collections'],
    ['billing-history'],
  ];

  if (opts?.partyId) {
    keysToInvalidate.push(['ledger', storeId, opts.partyId]);
    keysToInvalidate.push(['bill-wise-outstanding', storeId, opts.partyId]);
    keysToInvalidate.push(['party-last-rates', storeId, opts.partyId]);
  }

  await Promise.all(
    keysToInvalidate.map((queryKey) =>
      client.invalidateQueries({ queryKey, exact: false })
    )
  );

  // Bridge legacy IndexedDB + CustomEvent listeners cleanly
  await invalidateFinancialState(opts?.scope || 'ACCOUNTING_SYNC');
}
