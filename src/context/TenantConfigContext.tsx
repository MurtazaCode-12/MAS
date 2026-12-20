'use client';

import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { useRouter } from 'next/navigation';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import {
  cacheStoreSettingsForOffline,
  getCachedStoreSettingsForOffline,
  getOfflineSessionSnapshot,
  isNetworkOfflineError,
  isOfflineSnapshotValid,
  mergeOfflineSessionStoreSnapshot,
  setStoreWriteLock,
} from '@/lib/offline-store';
import { useAuth } from '@/context/AuthContext';
import {
  BillingCycle,
  EvaluatedLifecycleState,
  evaluateEffectiveFeature,
  evaluateLifecycleState,
  FeatureKey,
  LicenseStatus6,
  PlanCode,
  StoreEntitlementOverride,
} from '@/lib/rbac';

export type LicenseType = 'ACTIVE_PERPETUAL' | 'ACTIVE_AMC' | 'TRIAL' | 'SUSPENDED' | 'EXPIRED';

export interface StoreModuleToggles {
  tax_invoices: boolean;
  estimate_memos: boolean;
  sales_orders_packing: boolean;
  inventory_godowns: boolean;
  purchases_suppliers: boolean;
  credit_lock_recovery: boolean;
  projects_job_costing: boolean;
  fixed_assets: boolean;
  staff_payroll: boolean;
  whatsapp_email_reminders: boolean;
}

export interface BankDetails {
  bank_name: string;
  account_number: string;
  ifsc_code: string;
  branch_name: string;
  upi_id?: string;
}

export interface TenantStore {
  id: string;
  code: string;
  name: string;
  legal_name: string;
  trade_name?: string;
  gstin?: string;
  pan?: string;
  phone?: string;
  email?: string;
  full_address?: string;
  city?: string;
  state?: string;
  state_code?: string;
  pincode?: string;
  bank_details?: BankDetails;
  logo_data_url?: string;
  invoice_prefix: string;
  memo_prefix: string;
  license_type: LicenseType;
  license_expires_at?: string | null;
  license_status?: LicenseStatus6;
  plan_code?: PlanCode;
  billing_cycle?: BillingCycle;
  subscription_expires_at?: string | null;
  grace_until?: string | null;
  max_users?: number;
  one_time_paid_amount_paise?: number;
  one_time_paid_at?: string | null;
  enabled_modules: StoreModuleToggles;
  track_stock: boolean;
  track_stock_configured: boolean;
  onboarding_completed?: boolean;
  is_pin_configured?: boolean;
  memo_modify_pin_hash?: string | null;
  memo_delete_pin_hash?: string | null;
  is_legacy_delete_bcrypt?: boolean;
  profile_config?: {
    enable_b2b_documents: boolean;
    enable_advanced_tax_invoice: boolean;
    enable_extended_pricing: boolean;
  };
  bank_name?: string | null;
  bank_account_no?: string | null;
  bank_ifsc?: string | null;
  bank_branch?: string | null;
  upi_id?: string | null;
  default_terms_conditions?: string | null;
  stamp_signature_url?: string | null;
  stamp_signature_data_url?: string | null;
  owner_name?: string;
  owner_email?: string;
  owner_phone?: string;
}

export const DEFAULT_ENABLED_MODULES: StoreModuleToggles = {
  tax_invoices: true,
  estimate_memos: true,
  sales_orders_packing: true,
  inventory_godowns: true,
  purchases_suppliers: true,
  credit_lock_recovery: true,
  projects_job_costing: true,
  fixed_assets: true,
  staff_payroll: true,
  whatsapp_email_reminders: true,
};

export const INITIAL_DEFAULT_TENANT: TenantStore = {
  id: INITIAL_MOCK_STORE.id,
  code: INITIAL_MOCK_STORE.code,
  name: INITIAL_MOCK_STORE.name,
  legal_name: INITIAL_MOCK_STORE.legal_name,
  trade_name: INITIAL_MOCK_STORE.name,
  gstin: INITIAL_MOCK_STORE.gstin,
  pan: INITIAL_MOCK_STORE.pan,
  phone: INITIAL_MOCK_STORE.phone,
  email: INITIAL_MOCK_STORE.email,
  full_address: `${INITIAL_MOCK_STORE.address_line1}, ${INITIAL_MOCK_STORE.city}, ${INITIAL_MOCK_STORE.state} - ${INITIAL_MOCK_STORE.pincode}`,
  city: INITIAL_MOCK_STORE.city,
  state: INITIAL_MOCK_STORE.state,
  state_code: INITIAL_MOCK_STORE.state_code,
  pincode: INITIAL_MOCK_STORE.pincode,
  bank_details: {
    bank_name: 'State Bank of India',
    account_number: '123456789012',
    ifsc_code: 'SBIN0001234',
    branch_name: 'Commercial Branch, Mumbai',
    upi_id: 'masenterprise@sbi',
  },
  invoice_prefix: 'INV',
  memo_prefix: 'EST',
  license_type: 'ACTIVE_PERPETUAL',
  license_expires_at: null,
  license_status: 'ACTIVE',
  plan_code: 'PRO',
  billing_cycle: 'YEARLY',
  subscription_expires_at: null,
  grace_until: null,
  max_users: 5,
  one_time_paid_amount_paise: 0,
  one_time_paid_at: null,
  enabled_modules: { ...DEFAULT_ENABLED_MODULES },
  track_stock: true,
  track_stock_configured: false,
  onboarding_completed: true,
  is_pin_configured: false,
  owner_name: 'Mohamed (Principal Admin)',
  owner_email: 'admin@mcodes.tech',
  owner_phone: '+91-9876543210',
};

export interface ActiveSupportSession {
  id: string;
  storeId: string;
  storeName: string;
  reason: string;
  startedAt: string;
  expiresAt: string;
}

const SUPPORT_SESSION_STORAGE_KEY = 'mas_readonly_support_session';

interface TenantConfigContextType {
  activeStore: TenantStore;
  storesList: TenantStore[];
  isLoading: boolean;
  isReadOnlyLicense: boolean;
  isReadOnlySupportMode: boolean;
  activeSupportSession: ActiveSupportSession | null;
  isStockTrackingEnabled: boolean;
  licenseStatus: LicenseType;
  effectiveLicenseStatus: LicenseStatus6;
  lifecycleState: EvaluatedLifecycleState;
  entitlementOverrides: StoreEntitlementOverride[];
  hasFeature: (featureKey: FeatureKey) => boolean;
  isSuperAdmin: boolean;
  isModuleEnabled: (moduleKey: keyof StoreModuleToggles) => boolean;
  switchActiveStore: (storeId: string) => Promise<void>;
  startSupportSession: (session: ActiveSupportSession, storeOverride?: TenantStore) => Promise<void>;
  endSupportSession: (options?: { redirectTo?: string | null }) => Promise<void>;
  updateStoreDetails: (updates: Partial<TenantStore>) => Promise<boolean>;
  applyStoreSnapshot: (storeRow: any, settingsRow?: any) => void;
  updateCachedMemoPins: (
    storeId: string,
    pins: {
      memo_modify_pin_hash?: string | null;
      memo_delete_pin_hash?: string | null;
      is_legacy_delete_bcrypt?: boolean;
    }
  ) => Promise<void>;
  refreshTenantConfig: () => Promise<TenantStore | null>;
}

const TenantConfigContext = createContext<TenantConfigContextType | null>(null);

const UNPROVISIONED_TENANT: TenantStore = {
  ...INITIAL_DEFAULT_TENANT,
  id: '',
  code: '',
  name: '',
  legal_name: '',
  trade_name: '',
  license_status: 'PENDING_ONBOARDING',
  onboarding_completed: false,
};

export function TenantConfigProvider({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const { user, isAuthInitialized, isSuperAdmin } = useAuth();
  const [activeStore, setActiveStore] = useState<TenantStore>(() =>
    isSupabaseConfigured() ? UNPROVISIONED_TENANT : INITIAL_DEFAULT_TENANT
  );
  const [storesList, setStoresList] = useState<TenantStore[]>(() =>
    isSupabaseConfigured() ? [] : [INITIAL_DEFAULT_TENANT]
  );
  const [entitlementOverrides, setEntitlementOverrides] = useState<StoreEntitlementOverride[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [activeSupportSession, setActiveSupportSession] = useState<ActiveSupportSession | null>(() => {
    if (typeof window === 'undefined') return null;
    try {
      const raw = window.sessionStorage.getItem(SUPPORT_SESSION_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as ActiveSupportSession;
      if (parsed?.expiresAt && Date.parse(parsed.expiresAt) > Date.now()) {
        return parsed;
      }
      window.sessionStorage.removeItem(SUPPORT_SESSION_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    return null;
  });

  useEffect(() => {
    if (!isSuperAdmin && activeSupportSession) {
      setActiveSupportSession(null);
      if (typeof window !== 'undefined') {
        window.sessionStorage.removeItem(SUPPORT_SESSION_STORAGE_KEY);
      }
      return;
    }
    if (!activeSupportSession) return;
    const msLeft = Date.parse(activeSupportSession.expiresAt) - Date.now();
    if (msLeft <= 0) {
      setActiveSupportSession(null);
      if (typeof window !== 'undefined') {
        window.sessionStorage.removeItem(SUPPORT_SESSION_STORAGE_KEY);
      }
      return;
    }
    const timer = window.setTimeout(() => {
      setActiveSupportSession(null);
      if (typeof window !== 'undefined') {
        window.sessionStorage.removeItem(SUPPORT_SESSION_STORAGE_KEY);
      }
    }, Math.min(msLeft, 2147483647));
    return () => window.clearTimeout(timer);
  }, [isSuperAdmin, activeSupportSession]);

  const lifecycleState = useMemo(() => evaluateLifecycleState(activeStore), [activeStore]);

  const isReadOnlySupportMode = useMemo(() => {
    if (!isSuperAdmin || !activeSupportSession) return false;
    return (
      activeSupportSession.storeId === activeStore?.id &&
      Date.parse(activeSupportSession.expiresAt) > Date.now()
    );
  }, [isSuperAdmin, activeSupportSession, activeStore?.id]);

  // Compute Read-Only Status (RESTRICTED / SUSPENDED / REVOKED / Read-Only Support Mode)
  const isReadOnlyLicense = useMemo(() => {
    return lifecycleState.isRestricted || lifecycleState.isLocked || isReadOnlySupportMode;
  }, [lifecycleState.isRestricted, lifecycleState.isLocked, isReadOnlySupportMode]);

  useEffect(() => {
    if (!activeStore?.id) return;
    if (isReadOnlySupportMode) {
      setStoreWriteLock(
        activeStore.id,
        'READ_ONLY_SUPPORT_MODE: Support sessions cannot modify client accounting data.'
      );
    } else if (
      lifecycleState.isLocked ||
      lifecycleState.effectiveStatus === 'SUSPENDED' ||
      lifecycleState.effectiveStatus === 'REVOKED'
    ) {
      setStoreWriteLock(
        activeStore.id,
        `LICENSE_${lifecycleState.effectiveStatus}: This company license is ${lifecycleState.effectiveStatus}. Editing is locked.`
      );
    } else if (
      lifecycleState.isRestricted ||
      lifecycleState.effectiveStatus === 'RESTRICTED'
    ) {
      setStoreWriteLock(
        activeStore.id,
        'LICENSE_RESTRICTED: Subscription is currently in Restricted read-only mode.'
      );
    } else {
      setStoreWriteLock(activeStore.id, null);
    }
  }, [
    activeStore?.id,
    isReadOnlySupportMode,
    lifecycleState.isLocked,
    lifecycleState.isRestricted,
    lifecycleState.effectiveStatus,
  ]);

  const hasFeature = useCallback(
    (featureKey: FeatureKey): boolean => {
      return evaluateEffectiveFeature({
        planCode: activeStore?.plan_code || 'STANDARD',
        featureKey,
        overrides: entitlementOverrides,
        enabledModules: (activeStore?.enabled_modules as unknown as Record<string, boolean>) || null,
      }).enabled;
    },
    [activeStore?.plan_code, activeStore?.enabled_modules, entitlementOverrides]
  );

  const isModuleEnabled = useCallback((moduleKey: keyof StoreModuleToggles): boolean => {
    if (moduleKey === 'tax_invoices') {
      return hasFeature('invoicing') && (activeStore?.enabled_modules?.tax_invoices ?? true);
    }
    if (moduleKey === 'estimate_memos') {
      return hasFeature('estimate_memo_mode');
    }
    if (moduleKey === 'inventory_godowns') {
      return hasFeature('inventory') && (activeStore?.enabled_modules?.[moduleKey] ?? true);
    }
    if (!activeStore || !activeStore.enabled_modules) return true;
    return activeStore.enabled_modules[moduleKey] ?? true;
  }, [activeStore, hasFeature]);

  const mapDbStoreToTenantStore = (row: any): TenantStore => {
    const modules = { ...DEFAULT_ENABLED_MODULES, ...(row.enabled_modules || {}) };
    return {
      id: row.id,
      code: row.code || 'STORE',
      name: row.name || 'MAS Store',
      legal_name: row.legal_name || row.name || 'MAS Legal Entity',
      trade_name: row.trade_name || row.name,
      gstin: row.gstin || undefined,
      pan: row.pan || undefined,
      phone: row.phone || undefined,
      email: row.email || undefined,
      full_address: row.full_address || (row.address_line1 ? `${row.address_line1}, ${row.city || ''}` : undefined),
      city: row.city || 'Mumbai',
      state: row.state || 'Maharashtra',
      state_code: row.state_code || '27',
      pincode: row.pincode || undefined,
      bank_details: row.bank_details || INITIAL_DEFAULT_TENANT.bank_details,
      logo_data_url: row.logo_data_url || undefined,
      invoice_prefix: row.invoice_prefix || 'INV',
      memo_prefix: row.memo_prefix || 'EST',
      license_type: row.license_type || 'ACTIVE_PERPETUAL',
      license_expires_at: row.license_expires_at || null,
      license_status: ((row.license_status || 'ACTIVE').toUpperCase() as LicenseStatus6),
      plan_code: ((row.plan_code || 'STANDARD').toUpperCase() as PlanCode),
      billing_cycle: ((row.billing_cycle || 'YEARLY').toUpperCase() as BillingCycle),
      subscription_expires_at: row.subscription_expires_at || null,
      grace_until: row.grace_until || null,
      max_users: typeof row.max_users === 'number' ? row.max_users : 5,
      one_time_paid_amount_paise: typeof row.one_time_paid_amount_paise === 'number' ? row.one_time_paid_amount_paise : Number(row.one_time_paid_amount_paise || 0),
      one_time_paid_at: row.one_time_paid_at || null,
      enabled_modules: modules,
      track_stock: row.track_stock ?? true,
      track_stock_configured: row.track_stock_configured ?? false,
      onboarding_completed:
        typeof row.onboarding_completed === 'boolean'
          ? row.onboarding_completed
          : (row.license_status || 'ACTIVE').toUpperCase() !== 'PENDING_ONBOARDING',
      is_pin_configured: Boolean(row.is_pin_configured),
      owner_name: row.owner_name || 'Admin',
      owner_email: row.owner_email || undefined,
      owner_phone: row.owner_phone || undefined,
    };
  };

  const fetchEntitlementOverrides = useCallback(async (storeId: string): Promise<StoreEntitlementOverride[]> => {
    if (!storeId || !isSupabaseConfigured() || !supabase) {
      setEntitlementOverrides([]);
      return [];
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      const snap = await getOfflineSessionSnapshot();
      const cached = snap?.active_store_id === storeId && Array.isArray(snap.entitlement_overrides)
        ? (snap.entitlement_overrides as StoreEntitlementOverride[])
        : [];
      setEntitlementOverrides(cached);
      return cached;
    }
    try {
      const { data, error } = await supabase
        .from('store_entitlement_overrides')
        .select('*')
        .eq('store_id', storeId);
      if (!error && Array.isArray(data)) {
        const list = data as StoreEntitlementOverride[];
        setEntitlementOverrides(list);
        return list;
      }
      if (error && isNetworkOfflineError(error)) {
        const snap = await getOfflineSessionSnapshot();
        const cached = snap?.active_store_id === storeId && Array.isArray(snap.entitlement_overrides)
          ? (snap.entitlement_overrides as StoreEntitlementOverride[])
          : [];
        setEntitlementOverrides(cached);
        return cached;
      }
    } catch (err) {
      console.warn('Could not load store entitlement overrides:', err);
    }
    return [];
  }, []);

  const hydrateFromOfflineSnapshot = useCallback(async (userId: string): Promise<TenantStore | null> => {
    const snap = await getOfflineSessionSnapshot();
    if (!snap || !isOfflineSnapshotValid(snap) || snap.user_id !== userId) {
      return null;
    }
    let candidateStore: TenantStore | null = snap.store?.id ? (snap.store as TenantStore) : null;
    const candidateList: TenantStore[] = Array.isArray(snap.stores_list) && snap.stores_list.length > 0
      ? (snap.stores_list as TenantStore[])
      : candidateStore
      ? [candidateStore]
      : [];

    if (!candidateStore && candidateList.length > 0) {
      const storedId = typeof window !== 'undefined' ? localStorage.getItem('mas_active_store_id') : null;
      candidateStore = candidateList.find((s) => s.id === storedId) || candidateList[0];
    }
    if (!candidateStore?.id) return null;

    const cachedSettings = await getCachedStoreSettingsForOffline(candidateStore.id);
    if (cachedSettings) {
      candidateStore = {
        ...candidateStore,
        track_stock:
          typeof cachedSettings.track_stock === 'boolean'
            ? cachedSettings.track_stock
            : candidateStore.track_stock,
        track_stock_configured: Boolean(
          cachedSettings.track_stock_configured ?? candidateStore.track_stock_configured
        ),
        onboarding_completed:
          typeof cachedSettings.onboarding_completed === 'boolean'
            ? cachedSettings.onboarding_completed || candidateStore.onboarding_completed
            : candidateStore.onboarding_completed,
        is_pin_configured: Boolean(
          cachedSettings.is_pin_configured ?? candidateStore.is_pin_configured
        ),
        memo_modify_pin_hash:
          cachedSettings.memo_modify_pin_hash ?? candidateStore.memo_modify_pin_hash ?? null,
        memo_delete_pin_hash:
          cachedSettings.memo_delete_pin_hash ?? candidateStore.memo_delete_pin_hash ?? null,
        is_legacy_delete_bcrypt: Boolean(
          cachedSettings.is_legacy_delete_bcrypt ?? candidateStore.is_legacy_delete_bcrypt
        ),
        profile_config: cachedSettings.profile_config ?? candidateStore.profile_config,
        bank_name: cachedSettings.bank_name ?? candidateStore.bank_name ?? null,
        bank_account_no: cachedSettings.bank_account_no ?? candidateStore.bank_account_no ?? null,
        bank_ifsc: cachedSettings.bank_ifsc ?? candidateStore.bank_ifsc ?? null,
        bank_branch: cachedSettings.bank_branch ?? candidateStore.bank_branch ?? null,
        upi_id: cachedSettings.upi_id ?? candidateStore.upi_id ?? null,
        default_terms_conditions:
          cachedSettings.default_terms_conditions ?? candidateStore.default_terms_conditions ?? null,
        stamp_signature_url:
          cachedSettings.stamp_signature_url ?? candidateStore.stamp_signature_url ?? null,
        stamp_signature_data_url:
          cachedSettings.stamp_signature_data_url ?? candidateStore.stamp_signature_data_url ?? null,
      };
    }

    setStoresList(candidateList.length > 0 ? candidateList : [candidateStore]);
    setActiveStore(candidateStore);
    setEntitlementOverrides(
      Array.isArray(snap.entitlement_overrides)
        ? (snap.entitlement_overrides as StoreEntitlementOverride[])
        : []
    );
    if (
      isSuperAdmin &&
      snap.is_read_only_support_mode &&
      snap.active_support_session?.expiresAt &&
      Date.parse(snap.active_support_session.expiresAt) > Date.now()
    ) {
      setActiveSupportSession(snap.active_support_session as ActiveSupportSession);
    }
    if (typeof window !== 'undefined') {
      localStorage.setItem('mas_active_store_id', candidateStore.id);
    }
    return candidateStore;
  }, [isSuperAdmin]);

  const refreshTenantConfig = useCallback(async (): Promise<TenantStore | null> => {
    if (!isSupabaseConfigured() || !supabase) {
      setIsLoading(false);
      return activeStore;
    }
    if (!isAuthInitialized) {
      return null;
    }
    if (!user?.id) {
      setActiveStore(UNPROVISIONED_TENANT);
      setActiveSupportSession(null);
      setStoresList([]);
      setEntitlementOverrides([]);
      setIsLoading(false);
      return null;
    }

    let resolvedStore: TenantStore | null = null;
    try {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        const offlineStore = await hydrateFromOfflineSnapshot(user.id);
        return offlineStore;
      }

      // Read live active support session from sessionStorage so endSupportSession/startSupportSession take effect immediately
      let liveSupportStoreId: string | null = null;
      let liveSupportObj: ActiveSupportSession | null = null;
      if (isSuperAdmin && typeof window !== 'undefined') {
        try {
          const rawSess = window.sessionStorage.getItem(SUPPORT_SESSION_STORAGE_KEY);
          if (rawSess) {
            const parsedSess = JSON.parse(rawSess) as ActiveSupportSession;
            if (parsedSess?.storeId && parsedSess?.expiresAt && Date.parse(parsedSess.expiresAt) > Date.now()) {
              liveSupportStoreId = parsedSess.storeId;
              liveSupportObj = parsedSess;
            }
          }
        } catch {
          // ignore storage errors
        }
      }

      const [membershipRes, storesRes] = await Promise.all([
        supabase
          .from('user_stores')
          .select('store_id, member_status, is_active')
          .eq('user_id', user.id)
          .eq('is_active', true),
        supabase.from('stores').select('*').order('name'),
      ]);

      if (
        (membershipRes.error && isNetworkOfflineError(membershipRes.error)) ||
        (storesRes.error && isNetworkOfflineError(storesRes.error))
      ) {
        const offlineStore = await hydrateFromOfflineSnapshot(user.id);
        return offlineStore;
      }

      const ownedStoreIds = new Set(
        (membershipRes.data || [])
          .filter((m: any) => !m.member_status || m.member_status === 'ACTIVE')
          .map((m: any) => m.store_id)
          .filter(Boolean)
      );

      if (!storesRes.error && storesRes.data && storesRes.data.length > 0) {
        const mappedList = storesRes.data.map(mapDbStoreToTenantStore);
        const ownedStores = mappedList.filter((s) => ownedStoreIds.has(s.id));
        const supportStore = liveSupportStoreId
          ? mappedList.find((s) => s.id === liveSupportStoreId)
          : undefined;

        let scopedList: TenantStore[] = ownedStores;
        if (supportStore) {
          scopedList = ownedStores.some((s) => s.id === supportStore.id)
            ? ownedStores
            : [supportStore, ...ownedStores];
        }

        let selected: TenantStore | undefined = supportStore;
        if (!selected && scopedList.length > 0) {
          const storedStoreId =
            typeof window !== 'undefined' ? localStorage.getItem('mas_active_store_id') : null;
          selected = scopedList.find((s) => s.id === storedStoreId) || scopedList[0];
        }

        if (selected) {
          let loadedSettingsRow: any = null;
          try {
            const { data: settingsRow } = await supabase
              .from('store_settings')
              .select(
                'track_stock, track_stock_configured, onboarding_completed, is_pin_configured, profile_config, bank_name, bank_account_no, bank_ifsc, bank_branch, upi_id, default_terms_conditions, stamp_signature_url'
              )
              .eq('store_id', selected.id)
              .maybeSingle();
            if (settingsRow) {
              const prevCachedSettings = await getCachedStoreSettingsForOffline(selected.id);
              const cachedDataUrl =
                prevCachedSettings?.stamp_signature_url === settingsRow.stamp_signature_url
                  ? prevCachedSettings?.stamp_signature_data_url ?? null
                  : null;
              loadedSettingsRow = {
                ...settingsRow,
                stamp_signature_data_url: cachedDataUrl,
              };
              selected = {
                ...selected,
                track_stock:
                  typeof settingsRow.track_stock === 'boolean'
                    ? settingsRow.track_stock
                    : selected.track_stock,
                track_stock_configured: Boolean(
                  settingsRow.track_stock_configured ?? selected.track_stock_configured
                ),
                onboarding_completed:
                  typeof settingsRow.onboarding_completed === 'boolean'
                    ? settingsRow.onboarding_completed || selected.onboarding_completed
                    : selected.onboarding_completed,
                is_pin_configured: Boolean(
                  settingsRow.is_pin_configured ?? selected.is_pin_configured
                ),
                profile_config: settingsRow.profile_config ?? selected.profile_config,
                bank_name: settingsRow.bank_name ?? null,
                bank_account_no: settingsRow.bank_account_no ?? null,
                bank_ifsc: settingsRow.bank_ifsc ?? null,
                bank_branch: settingsRow.bank_branch ?? null,
                upi_id: settingsRow.upi_id ?? null,
                default_terms_conditions: settingsRow.default_terms_conditions ?? null,
                stamp_signature_url: settingsRow.stamp_signature_url ?? null,
                stamp_signature_data_url: cachedDataUrl,
              };
            }
          } catch {
            // store_settings merge is best-effort
          }

          try {
            const { data: pinCfg } = await supabase.rpc('get_store_memo_pin_config', {
              p_store_id: selected.id,
            });
            if (pinCfg && typeof pinCfg === 'object') {
              const modHash = (pinCfg as any).memo_modify_pin_hash || null;
              const delHash = (pinCfg as any).memo_delete_pin_hash || null;
              const isLegacy = Boolean((pinCfg as any).is_legacy_delete_bcrypt);
              selected = {
                ...selected,
                is_pin_configured: Boolean(
                  (pinCfg as any).has_modify_pin ||
                    (pinCfg as any).has_delete_pin ||
                    selected.is_pin_configured
                ),
                memo_modify_pin_hash: modHash,
                memo_delete_pin_hash: delHash,
                is_legacy_delete_bcrypt: isLegacy,
              };
              loadedSettingsRow = {
                ...(loadedSettingsRow || {}),
                is_pin_configured: selected.is_pin_configured,
                memo_modify_pin_hash: modHash,
                memo_delete_pin_hash: delHash,
                is_legacy_delete_bcrypt: isLegacy,
              };
            }
          } catch {
            // PIN config RPC is best-effort
          }

          scopedList = scopedList.map((s) => (s.id === selected!.id ? selected! : s));
          resolvedStore = selected;
          setStoresList(scopedList);
          setActiveStore(selected);
          if (typeof window !== 'undefined') {
            localStorage.setItem('mas_active_store_id', selected.id);
          }
          const loadedOverrides = await fetchEntitlementOverrides(selected.id);

          if (loadedSettingsRow) {
            await cacheStoreSettingsForOffline(selected.id, loadedSettingsRow);
          }
          await mergeOfflineSessionStoreSnapshot({
            user_id: user.id,
            active_store_id: selected.id,
            store: selected,
            stores_list: scopedList,
            entitlement_overrides: loadedOverrides,
            is_read_only_support_mode: Boolean(isSuperAdmin && liveSupportStoreId === selected.id),
            active_support_session: liveSupportObj,
            onboarding_completed: selected.onboarding_completed,
          });
        } else {
          setStoresList(scopedList);
          setActiveStore(UNPROVISIONED_TENANT);
          setEntitlementOverrides([]);
          if (typeof window !== 'undefined') {
            localStorage.removeItem('mas_active_store_id');
          }
        }
      } else {
        setStoresList([]);
        if (!storesRes.error) {
          setActiveStore(UNPROVISIONED_TENANT);
          if (typeof window !== 'undefined') {
            localStorage.removeItem('mas_active_store_id');
          }
        }
        setEntitlementOverrides([]);
      }
    } catch (err) {
      if (isNetworkOfflineError(err) || (typeof navigator !== 'undefined' && !navigator.onLine)) {
        const offlineStore = await hydrateFromOfflineSnapshot(user.id);
        if (offlineStore) return offlineStore;
      }
      console.warn('Could not load tenant stores from Supabase:', err);
    } finally {
      setIsLoading(false);
    }
    return resolvedStore;
  }, [isAuthInitialized, user?.id, isSuperAdmin, fetchEntitlementOverrides, hydrateFromOfflineSnapshot]);

  useEffect(() => {
    refreshTenantConfig();
  }, [refreshTenantConfig]);

  // Real-time sync for store_entitlement_overrides & stores row changes (zero polling timers)
  useEffect(() => {
    const storeId = activeStore?.id;
    if (!storeId || !user?.id || !isSupabaseConfigured() || !supabase) return;

    const handleCustomRefresh = () => {
      void fetchEntitlementOverrides(storeId);
      void refreshTenantConfig();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('mas-entitlements-updated', handleCustomRefresh);
    }

    const channel = supabase
      .channel(`tenant-live-${storeId}`)
      .on(
        'postgres_changes',
        { event: '*', schema: 'public', table: 'store_entitlement_overrides', filter: `store_id=eq.${storeId}` },
        () => {
          void fetchEntitlementOverrides(storeId);
        }
      )
      .on(
        'postgres_changes',
        { event: 'UPDATE', schema: 'public', table: 'stores', filter: `id=eq.${storeId}` },
        () => {
          void refreshTenantConfig();
        }
      )
      .subscribe();

    return () => {
      if (typeof window !== 'undefined') {
        window.removeEventListener('mas-entitlements-updated', handleCustomRefresh);
      }
      try {
        void supabase.removeChannel(channel);
      } catch {
        // ignore channel cleanup error
      }
    };
  }, [activeStore?.id, user?.id, fetchEntitlementOverrides, refreshTenantConfig]);

  const switchActiveStore = async (storeId: string) => {
    const target = storesList.find((s) => s.id === storeId);
    if (!target) return;
    setActiveStore(target);
    await fetchEntitlementOverrides(target.id);
    if (typeof window !== 'undefined') {
      localStorage.setItem('mas_active_store_id', target.id);
      window.dispatchEvent(new CustomEvent('mas-store-changed', { detail: { storeId: target.id } }));
    }
  };

  const startSupportSession = async (session: ActiveSupportSession, storeOverride?: TenantStore) => {
    setActiveSupportSession(session);
    if (typeof window !== 'undefined') {
      try {
        window.sessionStorage.setItem(SUPPORT_SESSION_STORAGE_KEY, JSON.stringify(session));
        localStorage.setItem('mas_active_store_id', session.storeId);
      } catch {
        // ignore storage errors
      }
    }
    const target = storeOverride || storesList.find((s) => s.id === session.storeId);
    if (target) {
      setActiveStore(target);
    }
    await fetchEntitlementOverrides(session.storeId);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('mas-store-changed', { detail: { storeId: session.storeId } }));
    }
    router.push('/');
  };

  const endSupportSession = async (options?: { redirectTo?: string | null }) => {
    const sess = activeSupportSession;
    setActiveSupportSession(null);
    if (typeof window !== 'undefined') {
      try {
        window.sessionStorage.removeItem(SUPPORT_SESSION_STORAGE_KEY);
        if (sess && localStorage.getItem('mas_active_store_id') === sess.storeId) {
          localStorage.removeItem('mas_active_store_id');
        }
      } catch {
        // ignore storage errors
      }
    }
    if (sess && isSupabaseConfigured() && supabase) {
      try {
        await supabase.rpc('admin_end_support_session', { p_session_id: sess.id });
      } catch (err) {
        console.warn('Could not close support session cleanly:', err);
      }
    }
    await refreshTenantConfig();
    const targetRoute = options && 'redirectTo' in options ? options.redirectTo : '/super-admin';
    if (targetRoute) {
      router.push(targetRoute);
    }
  };

  const updateStoreDetails = async (updates: Partial<TenantStore>): Promise<boolean> => {
    if (!isSupabaseConfigured() || !supabase) {
      setActiveStore((prev) => ({ ...prev, ...updates }));
      return true;
    }

    try {
      // If updating daily store_settings operational toggles, sync to store_settings first (Company Admin allowed)
      if (updates.track_stock !== undefined || updates.track_stock_configured !== undefined) {
        const settingsPayload: Record<string, any> = {
          store_id: activeStore.id,
          updated_at: new Date().toISOString(),
        };
        if (updates.track_stock !== undefined) settingsPayload.track_stock = updates.track_stock;
        if (updates.track_stock_configured !== undefined) settingsPayload.track_stock_configured = updates.track_stock_configured;
        await supabase.from('store_settings').upsert(settingsPayload, { onConflict: 'store_id' });
      }

      const dbPayload: any = {
        name: updates.name,
        legal_name: updates.legal_name,
        trade_name: updates.trade_name,
        gstin: updates.gstin,
        state_code: updates.state_code,
        city: updates.city,
        full_address: updates.full_address,
        phone: updates.phone,
        email: updates.email,
        bank_details: updates.bank_details,
        logo_data_url: updates.logo_data_url,
        invoice_prefix: updates.invoice_prefix,
        memo_prefix: updates.memo_prefix,
        enabled_modules: updates.enabled_modules,
        track_stock: updates.track_stock,
        track_stock_configured: updates.track_stock_configured,
        owner_name: updates.owner_name,
        owner_email: updates.owner_email,
        owner_phone: updates.owner_phone,
        updated_at: new Date().toISOString(),
      };

      // Licensing columns are trigger-protected for non-super-admins; only attach if Super Admin
      if (isSuperAdmin) {
        dbPayload.license_type = updates.license_type;
        dbPayload.license_expires_at = updates.license_expires_at;
        dbPayload.license_status = updates.license_status;
        dbPayload.plan_code = updates.plan_code;
        dbPayload.billing_cycle = updates.billing_cycle;
        dbPayload.subscription_expires_at = updates.subscription_expires_at;
        dbPayload.grace_until = updates.grace_until;
        dbPayload.max_users = updates.max_users;
        dbPayload.one_time_paid_amount_paise = updates.one_time_paid_amount_paise;
        dbPayload.one_time_paid_at = updates.one_time_paid_at;
      }

      // Strip undefined
      Object.keys(dbPayload).forEach((k) => dbPayload[k] === undefined && delete dbPayload[k]);

      const { data: updatedRows, error } = await supabase
        .from('stores')
        .update(dbPayload)
        .eq('id', activeStore.id)
        .select('id');

      if (error) throw error;
      if (!updatedRows || updatedRows.length === 0) {
        throw new Error('0 rows updated on stores — check permissions or store ownership.');
      }

      setActiveStore((prev) => ({ ...prev, ...updates }));
      setStoresList((prev) =>
        prev.map((s) => (s.id === activeStore.id ? { ...s, ...updates } : s))
      );
      return true;
    } catch (err) {
      console.error('Failed to update store details:', err);
      return false;
    }
  };

  const applyStoreSnapshot = useCallback((storeRow: any, settingsRow?: any) => {
    if (!storeRow?.id) return;
    let mapped = mapDbStoreToTenantStore(storeRow);
    if (settingsRow) {
      mapped = {
        ...mapped,
        track_stock:
          typeof settingsRow.track_stock === 'boolean'
            ? settingsRow.track_stock
            : mapped.track_stock,
        track_stock_configured: Boolean(
          settingsRow.track_stock_configured ?? mapped.track_stock_configured
        ),
        onboarding_completed:
          typeof settingsRow.onboarding_completed === 'boolean'
            ? settingsRow.onboarding_completed || mapped.onboarding_completed
            : mapped.onboarding_completed,
        is_pin_configured: Boolean(settingsRow.is_pin_configured ?? mapped.is_pin_configured),
      };
    }
    setActiveStore(mapped);
    setStoresList((prev) =>
      prev.some((s) => s.id === mapped.id)
        ? prev.map((s) => (s.id === mapped.id ? mapped : s))
        : [...prev, mapped]
    );
    if (typeof window !== 'undefined') {
      localStorage.setItem('mas_active_store_id', mapped.id);
    }
  }, []);

  const updateCachedMemoPins = useCallback(
    async (
      storeId: string,
      pins: {
        memo_modify_pin_hash?: string | null;
        memo_delete_pin_hash?: string | null;
        is_legacy_delete_bcrypt?: boolean;
      }
    ) => {
      if (!storeId) return;
      const existing = (await getCachedStoreSettingsForOffline(storeId)) || {};
      const nextMod =
        pins.memo_modify_pin_hash !== undefined
          ? pins.memo_modify_pin_hash
          : existing.memo_modify_pin_hash ?? null;
      const nextDel =
        pins.memo_delete_pin_hash !== undefined
          ? pins.memo_delete_pin_hash
          : existing.memo_delete_pin_hash ?? null;
      const nextLegacy =
        pins.is_legacy_delete_bcrypt !== undefined
          ? pins.is_legacy_delete_bcrypt
          : Boolean(existing.is_legacy_delete_bcrypt);

      await cacheStoreSettingsForOffline(storeId, {
        ...existing,
        is_pin_configured: Boolean(nextMod || nextDel || existing.is_pin_configured),
        memo_modify_pin_hash: nextMod,
        memo_delete_pin_hash: nextDel,
        is_legacy_delete_bcrypt: nextLegacy,
      });

      setActiveStore((prev) =>
        prev.id === storeId
          ? {
              ...prev,
              is_pin_configured: Boolean(nextMod || nextDel || prev.is_pin_configured),
              memo_modify_pin_hash: nextMod,
              memo_delete_pin_hash: nextDel,
              is_legacy_delete_bcrypt: nextLegacy,
            }
          : prev
      );
      setStoresList((prev) =>
        prev.map((s) =>
          s.id === storeId
            ? {
                ...s,
                is_pin_configured: Boolean(nextMod || nextDel || s.is_pin_configured),
                memo_modify_pin_hash: nextMod,
                memo_delete_pin_hash: nextDel,
                is_legacy_delete_bcrypt: nextLegacy,
              }
            : s
        )
      );
    },
    []
  );

  const isStockTrackingEnabled = Boolean((activeStore?.track_stock ?? true) && hasFeature('inventory'));

  return (
    <TenantConfigContext.Provider
      value={{
        activeStore,
        storesList,
        isLoading,
        isReadOnlyLicense,
        isReadOnlySupportMode,
        activeSupportSession,
        isStockTrackingEnabled,
        licenseStatus: activeStore.license_type,
        effectiveLicenseStatus: lifecycleState.effectiveStatus,
        lifecycleState,
        entitlementOverrides,
        hasFeature,
        isSuperAdmin,
        isModuleEnabled,
        switchActiveStore,
        startSupportSession,
        endSupportSession,
        updateStoreDetails,
        applyStoreSnapshot,
        updateCachedMemoPins,
        refreshTenantConfig,
      }}
    >
      {children}
    </TenantConfigContext.Provider>
  );
}

export function useTenantConfig() {
  const context = useContext(TenantConfigContext);
  if (!context) {
    throw new Error('useTenantConfig must be used within a TenantConfigProvider');
  }
  return context;
}
