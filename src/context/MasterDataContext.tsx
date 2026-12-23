'use client';

import React, { createContext, useContext, useState, useEffect, useMemo, useCallback } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { 
  CachedProduct, 
  CachedParty, 
  CachedProductCategory,
  CachedDistrict,
  CachedArea,
  CachedRoute,
  getCachedProducts, 
  getCachedParties, 
  replaceLocalProductsCache,
  replaceLocalPartiesCache,
  syncMasterDataFromSupabase,
  flushPendingSyncQueue,
  generateUUID,
  isValidUUID,
} from '@/lib/offline-store';
import { 
  INITIAL_MOCK_STORE,
  INITIAL_MOCK_CATEGORIES, 
  INITIAL_MOCK_DISTRICTS, 
  INITIAL_MOCK_AREAS 
} from '@/lib/mock-data';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useAuth } from '@/context/AuthContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { normalizeRouteAreaIds } from '@/lib/route-area-utils';
import { useRealtimeSync } from '@/hooks/useRealtimeSync';
import { CustomerOverlayRecord, ItemOverlayRecord } from '@/components/modals/AlphabeticalOverlayModal';
import { buildCatalogEntriesFromProducts } from '@/lib/catalog-filter';

// Singleton in-memory snapshot for zero-wait synchronous access anywhere
export interface MasterDataSnapshot {
  storeId: string;
  products: CachedProduct[];
  parties: CachedParty[];
  categories: CachedProductCategory[];
  districts: CachedDistrict[];
  areas: CachedArea[];
  routes: CachedRoute[];
  customerOverlayRecords: CustomerOverlayRecord[];
  itemOverlayRecords: ItemOverlayRecord[];
  isReady: boolean;
}

export const masterDataMemoryStore: MasterDataSnapshot = {
  storeId: '',
  products: [],
  parties: [],
  categories: INITIAL_MOCK_CATEGORIES,
  districts: INITIAL_MOCK_DISTRICTS,
  areas: INITIAL_MOCK_AREAS,
  routes: [],
  customerOverlayRecords: [],
  itemOverlayRecords: [],
  isReady: false,
};

export function buildCustomerOverlayRecords(parties: CachedParty[]): CustomerOverlayRecord[] {
  return [...parties]
    .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }))
    .map((p) => {
      const limitDays = p.credit_limit_days ?? p.credit_days ?? 30;
      const isCreditHold = Boolean(p.credit_hold);
      const isBlacklisted = Boolean(p.is_blacklisted || p.account_status === 'BLACKLISTED');
      const overdueDays = p.current_balance_paise > 0 && limitDays < 20 ? limitDays + 10 : 0;
      const searchKey = `${p.name} ${p.display_name || ''} ${p.trade_name || ''} ${p.marname || ''} ${p.ac_code || ''} ${p.short_code || ''} ${p.code || ''} ${p.phone || ''} ${p.whatsapp_no || ''} ${p.main_area || ''} ${p.area_name || ''} ${p.district_name || ''} ${p.gstin || ''}`.toLowerCase();

      return {
        id: p.id,
        name: p.name,
        trade_name: p.display_name || p.trade_name || p.name,
        owner_name: p.contacts_json?.owner?.name || p.contacts_json?.contact_person?.name || undefined,
        logo_url: p.logo_url || undefined,
        code: p.ac_code || p.code,
        phone: p.whatsapp_no || p.phone,
        district_name: p.main_area || p.district_name,
        area_name: p.area_name,
        gst_status: p.gst_status,
        einvoice_enabled: p.einvoice_enabled,
        current_balance_paise: p.current_balance_paise || 0,
        credit_limit_days: limitDays,
        credit_limit_paise: p.credit_limit_paise || 0,
        credit_hold: isCreditHold,
        credit_hold_reason: p.credit_hold_reason,
        is_blacklisted: isBlacklisted,
        blacklist_reason: p.blacklist_reason,
        overdue_days: overdueDays,
        overdue_bill_number: 'INV-OVERDUE-01',
        overdue_amount_paise: p.current_balance_paise || 0,
        has_recovery_priority: Boolean(p.has_recovery_priority),
        searchKey,
        raw: p,
      };
    });
}

export function buildItemOverlayRecords(products: CachedProduct[]): ItemOverlayRecord[] {
  return buildCatalogEntriesFromProducts<ItemOverlayRecord>(products);
}

interface MasterDataContextValue {
  products: CachedProduct[];
  parties: CachedParty[];
  categories: CachedProductCategory[];
  districts: CachedDistrict[];
  areas: CachedArea[];
  routes: CachedRoute[];
  customerOverlayRecords: CustomerOverlayRecord[];
  itemOverlayRecords: ItemOverlayRecord[];
  isReady: boolean;
  financialVersion: number;
  setProductsState: (action: CachedProduct[] | ((prev: CachedProduct[]) => CachedProduct[])) => Promise<void>;
  setPartiesState: (action: CachedParty[] | ((prev: CachedParty[]) => CachedParty[])) => Promise<void>;
  setProducts: (action: CachedProduct[] | ((prev: CachedProduct[]) => CachedProduct[])) => Promise<void>;
  setParties: (action: CachedParty[] | ((prev: CachedParty[]) => CachedParty[])) => Promise<void>;
  refreshMasterData: () => Promise<void>;
  invalidateFinancialState: (scope?: string) => Promise<void>;
}

export async function invalidateFinancialState(scope?: string): Promise<void> {
  if (typeof window !== 'undefined') {
    const detail = {
      scope,
      keys: ['parties', 'party-ledger', 'bill-wise-outstanding'],
      timestamp: Date.now(),
    };
    window.dispatchEvent(new CustomEvent('mas-financial-invalidated', { detail }));
    window.dispatchEvent(new CustomEvent('mas-party-ledger-invalidated', { detail }));
    window.dispatchEvent(new CustomEvent('mas-bill-wise-outstanding-invalidated', { detail }));
    window.dispatchEvent(new CustomEvent('mas-sync-updated', { detail: { scope } }));
    window.dispatchEvent(new CustomEvent('mas-invoice-created', { detail: { scope } }));
  }
  try {
    await syncMasterDataFromSupabase();
  } catch (e) {
    console.warn('Background sync on invalidation:', e);
  }
}

const MasterDataContext = createContext<MasterDataContextValue | null>(null);

export function MasterDataProvider({ children }: { children: React.ReactNode }) {
  const queryClient = useQueryClient();
  const { user, session, isAuthInitialized } = useAuth();
  const { activeStore, effectiveLicenseStatus, isStockTrackingEnabled, isReadOnlyLicense, isLoading: isTenantLoading } = useTenantConfig();
  const activeStoreId = activeStore?.id || INITIAL_MOCK_STORE.id;
  const canFetchCatalog = Boolean(
    isAuthInitialized &&
      user?.id &&
      (session?.access_token || !isSupabaseConfigured()) &&
      !isTenantLoading &&
      activeStore?.id
  );

  // Store-scoped single-channel Supabase Realtime + wake-from-sleep safety net
  useRealtimeSync({
    storeId: isTenantLoading ? null : activeStoreId,
    effectiveLicenseStatus,
    trackStock: isStockTrackingEnabled,
  });

  const [districts] = useState<CachedDistrict[]>(INITIAL_MOCK_DISTRICTS);
  const [financialVersion, setFinancialVersion] = useState(0);

  const categoriesQuery = useQuery<CachedProductCategory[]>({
    queryKey: ['categories', activeStoreId],
    queryFn: async () => {
      if (!isSupabaseConfigured() || !supabase) {
        return INITIAL_MOCK_CATEGORIES;
      }
      const { data, error } = await supabase
        .from('product_categories')
        .select('id, store_id, code, name, description, default_mrp_discount_percent, is_active')
        .eq('store_id', activeStoreId)
        .is('deleted_at', null)
        .order('name', { ascending: true });
      if (error) {
        throw error;
      }
      return (data || []).map((row: any) => ({
        id: row.id,
        store_id: row.store_id,
        code: row.code || '',
        name: row.name,
        description: row.description || undefined,
        default_mrp_discount_percent: Number(row.default_mrp_discount_percent || 0),
        is_active: row.is_active !== false,
      }));
    },
    enabled: canFetchCatalog,
    staleTime: Infinity,
    gcTime: 1000 * 60 * 60,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    placeholderData: () => (isSupabaseConfigured() ? [] : INITIAL_MOCK_CATEGORIES),
  });

  const areasQuery = useQuery<CachedArea[]>({
    queryKey: ['areas', activeStoreId],
    queryFn: async () => {
      if (!isSupabaseConfigured() || !supabase) {
        return INITIAL_MOCK_AREAS;
      }
      const { data, error } = await supabase
        .from('areas')
        .select('id, store_id, district_id, code, name, city, assigned_salesman, route_sequence, is_active')
        .eq('store_id', activeStoreId)
        .is('deleted_at', null)
        .order('route_sequence', { ascending: true })
        .order('name', { ascending: true });
      if (error) {
        throw error;
      }
      return (data || []).map((row: any) => ({
        id: row.id,
        store_id: row.store_id,
        district_id: row.district_id || undefined,
        code: row.code || '',
        name: row.name,
        city: row.city || undefined,
        assigned_salesman: row.assigned_salesman || undefined,
        route_sequence: row.route_sequence ?? 1,
        is_active: row.is_active !== false,
      }));
    },
    enabled: canFetchCatalog,
    staleTime: Infinity,
    gcTime: 1000 * 60 * 60,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    placeholderData: () => (isSupabaseConfigured() ? [] : INITIAL_MOCK_AREAS),
  });

  const routesQuery = useQuery<CachedRoute[]>({
    queryKey: ['routes', activeStoreId],
    queryFn: async () => {
      if (!isSupabaseConfigured() || !supabase) {
        return [];
      }
      const { data, error } = await supabase
        .from('routes')
        .select('id, store_id, code, name, description, assigned_salesman, area_id, area_ids, is_active, deleted_at')
        .eq('store_id', activeStoreId)
        .is('deleted_at', null)
        .order('name', { ascending: true });
      if (error) {
        throw error;
      }
      return (data || []).map((row: any) => ({
        id: row.id,
        store_id: row.store_id,
        code: row.code || undefined,
        name: row.name,
        description: row.description || undefined,
        assigned_salesman: row.assigned_salesman || undefined,
        area_id: row.area_id || null,
        area_ids: normalizeRouteAreaIds({ area_id: row.area_id, area_ids: row.area_ids }),
        is_active: row.is_active !== false,
        deleted_at: row.deleted_at ?? null,
      }));
    },
    enabled: canFetchCatalog,
    staleTime: Infinity,
    gcTime: 1000 * 60 * 60,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    placeholderData: () => [],
  });

  const categories = useMemo(
    () => categoriesQuery.data ?? (isSupabaseConfigured() ? [] : INITIAL_MOCK_CATEGORIES),
    [categoriesQuery.data]
  );
  const areas = useMemo(
    () => areasQuery.data ?? (isSupabaseConfigured() ? [] : INITIAL_MOCK_AREAS),
    [areasQuery.data]
  );
  const routes = useMemo(() => routesQuery.data ?? [], [routesQuery.data]);

  // Strict tenant isolation: clear singleton memory store on activeStoreId switch and pre-warm from IndexedDB (< 20ms)
  useEffect(() => {
    if (masterDataMemoryStore.storeId !== activeStoreId) {
      masterDataMemoryStore.storeId = activeStoreId;
      masterDataMemoryStore.products = [];
      masterDataMemoryStore.parties = [];
      masterDataMemoryStore.customerOverlayRecords = [];
      masterDataMemoryStore.itemOverlayRecords = [];
      masterDataMemoryStore.isReady = false;
    }
    if (!canFetchCatalog || !activeStoreId) return;

    let cancelled = false;
    void (async () => {
      try {
        const [cachedProds, cachedParties] = await Promise.all([
          getCachedProducts(),
          getCachedParties(),
        ]);
        if (cancelled) return;
        const storeProds = cachedProds
          .filter((p) => !p.store_id || p.store_id === activeStoreId)
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
        const storeParties = cachedParties
          .filter((p) => !p.store_id || p.store_id === activeStoreId)
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
        if (storeProds.length > 0 && !queryClient.getQueryData(['products', activeStoreId])) {
          queryClient.setQueryData(['products', activeStoreId], storeProds);
        }
        if (storeParties.length > 0 && !queryClient.getQueryData(['parties', activeStoreId])) {
          queryClient.setQueryData(['parties', activeStoreId], storeParties);
        }
      } catch {
        // Non-fatal if IndexedDB is unavailable
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [activeStoreId, canFetchCatalog, queryClient]);

  // TanStack Query In-Memory Catalog Index (staleTime: Infinity, gcTime: 60 mins)
  const productsQuery = useQuery<CachedProduct[]>({
    queryKey: ['products', activeStoreId],
    queryFn: async () => {
      const normalizeProductsList = (list: CachedProduct[]) =>
        list
          .filter((p) => !p.store_id || p.store_id === activeStoreId)
          .map((p) => {
            const pid = isValidUUID(p.id) ? p.id : generateUUID();
            return {
              ...p,
              id: pid,
              sizes: p.sizes?.map((s) => ({ ...s, id: isValidUUID(s.id) ? s.id : generateUUID(), product_id: pid })),
              variants: p.variants?.map((v) => ({ ...v, id: isValidUUID(v.id) ? v.id : generateUUID(), product_id: pid })),
            };
          })
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

      const cached = await getCachedProducts();
      const storeCached = cached.filter((p) => !p.store_id || p.store_id === activeStoreId);
      if (storeCached.length > 0) {
        // Return IndexedDB immediately (< 20ms) and refresh silently from Supabase in background
        void syncMasterDataFromSupabase(activeStoreId, { scopes: ['products'] })
          .then(async () => {
            const fresh = await getCachedProducts();
            queryClient.setQueryData(['products', activeStoreId], normalizeProductsList(fresh));
          })
          .catch(() => undefined);
        return normalizeProductsList(storeCached);
      }

      await syncMasterDataFromSupabase(activeStoreId, { scopes: ['products'] }).catch(() => undefined);
      const list = await getCachedProducts();
      return normalizeProductsList(list);
    },
    enabled: canFetchCatalog,
    staleTime: Infinity,
    gcTime: 1000 * 60 * 60,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    placeholderData: () =>
      masterDataMemoryStore.storeId === activeStoreId && masterDataMemoryStore.products.length > 0
        ? masterDataMemoryStore.products
        : undefined,
  });

  const partiesQuery = useQuery<CachedParty[]>({
    queryKey: ['parties', activeStoreId],
    queryFn: async () => {
      const sortParties = (list: CachedParty[]) =>
        list
          .filter((p) => !p.store_id || p.store_id === activeStoreId)
          .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));

      const cached = await getCachedParties();
      const storeCached = cached.filter((p) => !p.store_id || p.store_id === activeStoreId);
      if (storeCached.length > 0) {
        // Return IndexedDB immediately (< 20ms) and refresh silently from Supabase in background
        void syncMasterDataFromSupabase(activeStoreId, { scopes: ['parties'] })
          .then(async () => {
            const fresh = await getCachedParties();
            queryClient.setQueryData(['parties', activeStoreId], sortParties(fresh));
          })
          .catch(() => undefined);
        return sortParties(storeCached);
      }

      await syncMasterDataFromSupabase(activeStoreId, { scopes: ['parties'] }).catch(() => undefined);
      const list = await getCachedParties();
      return sortParties(list);
    },
    enabled: canFetchCatalog,
    staleTime: Infinity,
    gcTime: 1000 * 60 * 60,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    placeholderData: () =>
      masterDataMemoryStore.storeId === activeStoreId && masterDataMemoryStore.parties.length > 0
        ? masterDataMemoryStore.parties
        : undefined,
  });

  const products = productsQuery.data ?? (masterDataMemoryStore.storeId === activeStoreId ? masterDataMemoryStore.products : []);
  const parties = partiesQuery.data ?? (masterDataMemoryStore.storeId === activeStoreId ? masterDataMemoryStore.parties : []);
  const isReady = productsQuery.isFetched || partiesQuery.isFetched || (masterDataMemoryStore.storeId === activeStoreId && masterDataMemoryStore.isReady);

  // Pre-computed overlay records memoized for <5ms local A-Z filtering
  const customerOverlayRecords = useMemo(() => {
    return buildCustomerOverlayRecords(parties);
  }, [parties]);

  const itemOverlayRecords = useMemo(() => {
    return buildItemOverlayRecords(products);
  }, [products]);

  // Keep synchronous singleton snapshot updated
  useEffect(() => {
    masterDataMemoryStore.storeId = activeStoreId;
    masterDataMemoryStore.products = products;
    masterDataMemoryStore.parties = parties;
    masterDataMemoryStore.categories = categories;
    masterDataMemoryStore.areas = areas;
    masterDataMemoryStore.routes = routes;
    masterDataMemoryStore.customerOverlayRecords = customerOverlayRecords;
    masterDataMemoryStore.itemOverlayRecords = itemOverlayRecords;
    masterDataMemoryStore.isReady = isReady;
  }, [products, parties, categories, areas, routes, customerOverlayRecords, itemOverlayRecords, isReady]);

  const loadData = useCallback(async () => {
    if (!canFetchCatalog) return;
    try {
      await syncMasterDataFromSupabase(activeStoreId).catch(() => undefined);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['products', activeStoreId] }),
        queryClient.invalidateQueries({ queryKey: ['parties', activeStoreId] }),
        queryClient.invalidateQueries({ queryKey: ['categories', activeStoreId] }),
        queryClient.invalidateQueries({ queryKey: ['areas', activeStoreId] }),
        queryClient.invalidateQueries({ queryKey: ['routes', activeStoreId] }),
      ]);
    } catch (e) {
      console.warn('Error refreshing master data:', e);
    }
  }, [queryClient, activeStoreId, canFetchCatalog]);

  useEffect(() => {
    const handleInvalidation = (event?: Event) => {
      const detail = (
        event as CustomEvent<{ skipProducts?: boolean; skipParties?: boolean }> | undefined
      )?.detail;
      setFinancialVersion((v) => v + 1);
      if (!detail?.skipProducts) {
        queryClient.invalidateQueries({ queryKey: ['products', activeStoreId] });
      }
      if (!detail?.skipParties) {
        queryClient.invalidateQueries({ queryKey: ['parties', activeStoreId] });
      }
      queryClient.invalidateQueries({ queryKey: ['categories', activeStoreId] });
      queryClient.invalidateQueries({ queryKey: ['areas', activeStoreId] });
      queryClient.invalidateQueries({ queryKey: ['routes', activeStoreId] });
    };
    const handleMasterQueueUpdated = (event?: Event) => {
      const detail = (
        event as
          | CustomEvent<{
              storeId?: string;
              synced?: number;
              syncedParties?: number;
              syncedProducts?: number;
              action?: string;
            }>
          | undefined
      )?.detail;
      if (detail?.storeId && detail.storeId !== activeStoreId) return;
      if ((detail?.synced && detail.synced > 0) || detail?.action === 'discarded') {
        if ((detail?.syncedProducts ?? 0) > 0 || detail?.action === 'discarded') {
          queryClient.invalidateQueries({ queryKey: ['products', activeStoreId] });
        }
        if ((detail?.syncedParties ?? 0) > 0 || detail?.action === 'discarded') {
          queryClient.invalidateQueries({ queryKey: ['parties', activeStoreId] });
        }
      }
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('mas-financial-invalidated', handleInvalidation);
      window.addEventListener('mas-party-ledger-invalidated', handleInvalidation);
      window.addEventListener('mas-bill-wise-outstanding-invalidated', handleInvalidation);
      window.addEventListener('mas-store-changed', handleInvalidation);
      window.addEventListener('mas-master-queue-updated', handleMasterQueueUpdated);
      return () => {
        window.removeEventListener('mas-financial-invalidated', handleInvalidation);
        window.removeEventListener('mas-party-ledger-invalidated', handleInvalidation);
        window.removeEventListener('mas-bill-wise-outstanding-invalidated', handleInvalidation);
        window.removeEventListener('mas-store-changed', handleInvalidation);
        window.removeEventListener('mas-master-queue-updated', handleMasterQueueUpdated);
      };
    }
  }, [queryClient, activeStoreId]);

  // Auto-flush store-scoped offline master queue on startup, reconnect, focus, and wake-from-sleep
  useEffect(() => {
    if (!canFetchCatalog || isReadOnlyLicense || typeof window === 'undefined') return;

    const triggerQueueFlush = () => {
      if (navigator.onLine) {
        void flushPendingSyncQueue(activeStoreId, { silentOfflineToast: true });
      }
    };

    const handleVisibility = () => {
      if (document.visibilityState === 'visible') {
        triggerQueueFlush();
      }
    };

    triggerQueueFlush();
    window.addEventListener('online', triggerQueueFlush);
    window.addEventListener('focus', triggerQueueFlush);
    document.addEventListener('visibilitychange', handleVisibility);
    return () => {
      window.removeEventListener('online', triggerQueueFlush);
      window.removeEventListener('focus', triggerQueueFlush);
      document.removeEventListener('visibilitychange', handleVisibility);
    };
  }, [canFetchCatalog, activeStoreId, isReadOnlyLicense]);

  const setProductsState = useCallback(async (action: CachedProduct[] | ((prev: CachedProduct[]) => CachedProduct[])) => {
    queryClient.setQueryData<CachedProduct[]>(['products', activeStoreId], (prev = masterDataMemoryStore.products) => {
      const nextProds = typeof action === 'function' ? action(prev) : action;
      const sorted = [...nextProds].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
      masterDataMemoryStore.products = sorted;
      replaceLocalProductsCache(sorted).catch((e) => console.warn('Async replaceLocalProductsCache error:', e));
      return sorted;
    });
  }, [queryClient, activeStoreId]);

  const setPartiesState = useCallback(async (action: CachedParty[] | ((prev: CachedParty[]) => CachedParty[])) => {
    queryClient.setQueryData<CachedParty[]>(['parties', activeStoreId], (prev = masterDataMemoryStore.parties) => {
      const nextParts = typeof action === 'function' ? action(prev) : action;
      const sorted = [...nextParts].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
      masterDataMemoryStore.parties = sorted;
      replaceLocalPartiesCache(sorted).catch((e) => console.warn('Async replaceLocalPartiesCache error:', e));
      return sorted;
    });
  }, [queryClient, activeStoreId]);

  const value = useMemo(
    () => ({
      products,
      parties,
      categories,
      districts,
      areas,
      routes,
      customerOverlayRecords,
      itemOverlayRecords,
      isReady,
      financialVersion,
      setProductsState,
      setPartiesState,
      setProducts: setProductsState,
      setParties: setPartiesState,
      refreshMasterData: loadData,
      invalidateFinancialState,
    }),
    [
      products,
      parties,
      categories,
      districts,
      areas,
      routes,
      customerOverlayRecords,
      itemOverlayRecords,
      isReady,
      financialVersion,
      setProductsState,
      setPartiesState,
      loadData,
    ]
  );

  return <MasterDataContext.Provider value={value}>{children}</MasterDataContext.Provider>;
}

export function useMasterData(): MasterDataContextValue {
  const ctx = useContext(MasterDataContext);
  if (!ctx) {
    // Graceful fallback to singleton memory store
    return {
      products: masterDataMemoryStore.products,
      parties: masterDataMemoryStore.parties,
      categories: masterDataMemoryStore.categories,
      districts: masterDataMemoryStore.districts,
      areas: masterDataMemoryStore.areas,
      routes: masterDataMemoryStore.routes,
      customerOverlayRecords: masterDataMemoryStore.customerOverlayRecords,
      itemOverlayRecords: masterDataMemoryStore.itemOverlayRecords,
      isReady: masterDataMemoryStore.isReady,
      financialVersion: 0,
      setProductsState: async () => {},
      setPartiesState: async () => {},
      setProducts: async () => {},
      setParties: async () => {},
      refreshMasterData: async () => {},
      invalidateFinancialState: async () => {},
    };
  }
  return ctx;
}
