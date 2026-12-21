'use client';

import React, { useState, useEffect, useMemo } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Building2,
  ShieldCheck,
  ShieldAlert,
  Plus,
  Search,
  CheckCircle2,
  AlertTriangle,
  X,
  Save,
  RotateCw,
  ArrowRight,
  ArrowLeft,
  Sparkles,
  Loader2,
  KeyRound,
  Users,
  Eye,
  Clock,
  RefreshCw,
  LogOut,
  SlidersHorizontal,
  Trash2,
  Lock,
  Ban,
  Copy,
  Check,
  Download,
} from 'lucide-react';
import { MasLogo } from '@/components/BrandLogo';
import { rupeesToPaise } from '@/lib/money';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import { isWeeklyBackupOverdue } from '@/lib/local-backup';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { STRICT_SUPER_ADMIN_EMAIL, isStrictPlatformSuperAdmin } from '@/lib/super-admin';
import {
  ProfileConfig,
  DEFAULT_PROFILE_CONFIG,
  normalizeProfileConfig,
} from '@/lib/profile-config';
import {
  useTenantConfig,
  TenantStore,
  LicenseType,
  DEFAULT_ENABLED_MODULES,
} from '@/context/TenantConfigContext';
import {
  BillingCycle,
  evaluateLifecycleState,
  extractEdgeFunctionError,
  FEATURE_ENTITLEMENT_DEFS,
  FeatureKey,
  LicenseStatus6,
  PlanCode,
  planDefaultFeatureEnabled,
  StoreEntitlementOverride,
} from '@/lib/rbac';
import { fetchGstinDetails, getStateFromGstin } from '@/lib/gstin-utils';
import {
  normalizeUsername,
  sanitizeUsernameInput,
  STAFF_PIN_POLICY_HINT,
  validateStaffPinOrPassword,
} from '@/lib/staff-auth';

type OverrideMode = 'INHERIT' | 'FORCE_ENABLED' | 'FORCE_DISABLED';

interface OverrideDraft {
  mode: OverrideMode;
  reason: string;
  expiresAt: string;
}

function createEmptyOverrideDrafts(): Record<FeatureKey, OverrideDraft> {
  const out = {} as Record<FeatureKey, OverrideDraft>;
  for (const def of FEATURE_ENTITLEMENT_DEFS) {
    out[def.key] = { mode: 'INHERIT', reason: '', expiresAt: '' };
  }
  return out;
}

const ALL_STATUS_FILTERS: ('ALL' | LicenseStatus6)[] = [
  'ALL',
  'ACTIVE',
  'PENDING_ONBOARDING',
  'GRACE_PERIOD',
  'RESTRICTED',
  'SUSPENDED',
  'REVOKED',
];

function addDaysToIsoDate(baseDateStr: string | null | undefined, days: number): string {
  const base = baseDateStr ? new Date(baseDateStr) : new Date();
  const effectiveBase = Number.isNaN(base.getTime()) || base.getTime() < Date.now() ? new Date() : base;
  effectiveBase.setUTCDate(effectiveBase.getUTCDate() + days);
  return effectiveBase.toISOString().split('T')[0];
}

function getStatusBadge(status: LicenseStatus6) {
  switch (status) {
    case 'ACTIVE':
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-[4px] border border-emerald-200 bg-emerald-50 text-emerald-800 text-[10px] font-bold uppercase tracking-wide">
          ACTIVE
        </span>
      );
    case 'PENDING_ONBOARDING':
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-[4px] border border-sky-200 bg-sky-50 text-sky-800 text-[10px] font-bold uppercase tracking-wide">
          PENDING SETUP
        </span>
      );
    case 'GRACE_PERIOD':
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-[4px] border border-amber-200 bg-amber-50 text-amber-800 text-[10px] font-bold uppercase tracking-wide">
          GRACE PERIOD
        </span>
      );
    case 'RESTRICTED':
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-[4px] border border-orange-200 bg-orange-50 text-orange-800 text-[10px] font-bold uppercase tracking-wide">
          RESTRICTED
        </span>
      );
    case 'SUSPENDED':
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-[4px] border border-rose-200 bg-rose-50 text-rose-800 text-[10px] font-bold uppercase tracking-wide">
          SUSPENDED
        </span>
      );
    case 'REVOKED':
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-[4px] border border-rose-300 bg-rose-100 text-rose-900 text-[10px] font-bold uppercase tracking-wide">
          REVOKED
        </span>
      );
    default:
      return (
        <span className="inline-flex items-center px-2 py-0.5 rounded-[4px] border border-[#E2E8F0] bg-[#F8FAFC] text-[#475569] text-[10px] font-bold uppercase">
          {status}
        </span>
      );
  }
}

function SuperAdminConsoleContent() {
  const router = useRouter();
  const {
    user,
    profile,
    isLoading: authLoading,
    isProfileLoading,
    isAuthInitialized,
    isMfaVerified,
    mfaFactorId,
    isSuperAdmin,
    verifyMfaOtp,
    signOut,
  } = useAuth();
  const {
    activeStore,
    storesList,
    activeSupportSession,
    startSupportSession,
    endSupportSession,
    refreshTenantConfig,
  } = useTenantConfig();
  const isStrictSuperAdmin = Boolean(
    isSuperAdmin === true &&
      user?.app_metadata?.is_super_admin === true &&
      isStrictPlatformSuperAdmin(user)
  );
  const [isExitingToStore, setIsExitingToStore] = useState(false);

  // Immediate fail-closed redirect for any user without strict murtaza@mcodes.tech + app_metadata.is_super_admin
  useEffect(() => {
    if (!isAuthInitialized || authLoading || isProfileLoading) return;
    if (!isStrictSuperAdmin) {
      router.replace(user ? '/' : '/login');
    }
  }, [isAuthInitialized, authLoading, isProfileLoading, isStrictSuperAdmin, user, router]);

  // One-time in-memory Credentials Ready summary after provisioning (never persisted)
  const [createdCredentials, setCreatedCredentials] = useState<{
    companyName: string;
    storeCode?: string;
    username?: string;
    email: string;
    password: string;
  } | null>(null);
  const [copiedCredentials, setCopiedCredentials] = useState(false);

  // Row-level 1-Click Suspend/Revoke & Delete confirmation modals
  const [rowSuspendTarget, setRowSuspendTarget] = useState<{
    store: TenantStore;
    targetStatus: 'SUSPENDED' | 'REVOKED' | 'ACTIVE';
  } | null>(null);
  const [rowSuspendReason, setRowSuspendReason] = useState('');
  const [isUpdatingRowStatus, setIsUpdatingRowStatus] = useState(false);
  const [rowDeleteTarget, setRowDeleteTarget] = useState<TenantStore | null>(null);
  const [rowDeleteConfirmName, setRowDeleteConfirmName] = useState('');
  const [isDeletingRowStore, setIsDeletingRowStore] = useState(false);

  // Dedicated Super Admin Sign-In State
  const [superIdentifier, setSuperIdentifier] = useState('');
  const [superPassword, setSuperPassword] = useState('');
  const [superAuthError, setSuperAuthError] = useState<string | null>(null);
  const [isSigningInSuper, setIsSigningInSuper] = useState(false);

  const [tenants, setTenants] = useState<TenantStore[]>([]);
  const [seatUsageByStore, setSeatUsageByStore] = useState<Record<string, number>>({});
  const [healthByStore, setHealthByStore] = useState<Record<string, { billCount: number; lastActiveAt: string | null }>>({});
  const [isLoading, setIsLoading] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<'ALL' | LicenseStatus6>('ALL');
  const [totpCode, setTotpCode] = useState('');
  const [totpError, setTotpError] = useState<string | null>(null);
  const [isVerifyingTotp, setIsVerifyingTotp] = useState(false);

  // Onboard Company & Owner Drawer State
  const [showOnboardDrawer, setShowOnboardDrawer] = useState(false);
  const [onboardError, setOnboardError] = useState<string | null>(null);
  const [isOnboarding, setIsOnboarding] = useState(false);
  const [isFetchingGstin, setIsFetchingGstin] = useState(false);
  const [onboardForm, setOnboardForm] = useState({
    company_name: '',
    legal_name: '',
    gstin: '',
    state_code: '27',
    state: 'Maharashtra',
    city: 'Mumbai',
    full_address: '',
    owner_name: '',
    owner_username: '',
    owner_email: '',
    owner_password: '',
    owner_phone: '',
    one_time_fee_inr: '25000',
    plan_code: 'STANDARD' as PlanCode,
    billing_cycle: 'YEARLY' as BillingCycle,
    license_status: 'PENDING_ONBOARDING' as LicenseStatus6,
    subscription_expires_at: addDaysToIsoDate(null, 365),
    grace_days: '15',
    max_users: '5',
    track_stock: true,
  });

  // Tenant Licensing & Entitlements Drawer State
  const [editingTenant, setEditingTenant] = useState<TenantStore | null>(null);
  const [drawerTab, setDrawerTab] = useState<'FEATURES' | 'LICENSING'>('FEATURES');
  const [editLicenseStatus, setEditLicenseStatus] = useState<LicenseStatus6>('ACTIVE');
  const [editPlanCode, setEditPlanCode] = useState<PlanCode>('STANDARD');
  const [editBillingCycle, setEditBillingCycle] = useState<BillingCycle>('YEARLY');
  const [editSubExpiry, setEditSubExpiry] = useState<string>('');
  const [editGraceUntil, setEditGraceUntil] = useState<string>('');
  const [editMaxUsers, setEditMaxUsers] = useState<number>(5);
  const [editLicenseNote, setEditLicenseNote] = useState<string>('');
  const [overrideDrafts, setOverrideDrafts] = useState<Record<FeatureKey, OverrideDraft>>(createEmptyOverrideDrafts);
  const [isSavingLicense, setIsSavingLicense] = useState(false);
  const [deleteConfirmName, setDeleteConfirmName] = useState('');
  const [isDeletingStore, setIsDeletingStore] = useState(false);

  // Per-Profile Feature Flags Modal State
  const [profileFeaturesModalStore, setProfileFeaturesModalStore] = useState<TenantStore | null>(null);
  const [profileFeaturesDraft, setProfileFeaturesDraft] =
    useState<ProfileConfig>(DEFAULT_PROFILE_CONFIG);
  const [isSavingProfileFeatures, setIsSavingProfileFeatures] = useState(false);

  // Confirmation-Gated Kill-Switch State
  const [pendingKillSwitch, setPendingKillSwitch] = useState<{
    status: LicenseStatus6;
    label: string;
  } | null>(null);
  const [killSwitchReason, setKillSwitchReason] = useState('');

  // Read-Only Support Session Modal State
  const [supportTargetTenant, setSupportTargetTenant] = useState<TenantStore | null>(null);
  const [supportReason, setSupportReason] = useState('');
  const [supportDuration, setSupportDuration] = useState<15 | 30 | 60>(30);
  const [isStartingSupport, setIsStartingSupport] = useState(false);

  const [flash, setFlash] = useState<{ message: string; type: 'success' | 'error' } | null>(null);
  const [lastPlatformBackupAt, setLastPlatformBackupAt] = useState<string | null>(null);
  const [isExportingPlatformBackup, setIsExportingPlatformBackup] = useState(false);
  const [platformBackupProgress, setPlatformBackupProgress] = useState<string | null>(null);

  const weeklyBackupOverdue = useMemo(
    () => isWeeklyBackupOverdue(lastPlatformBackupAt),
    [lastPlatformBackupAt]
  );

  const showFlash = (message: string, type: 'success' | 'error' = 'success') => {
    setFlash({ message, type });
    setTimeout(() => setFlash(null), 5000);
  };

  const refreshLastPlatformBackupMeta = async () => {
    let latestIso: string | null =
      typeof window !== 'undefined'
        ? window.localStorage.getItem('mas_last_platform_backup_at')
        : null;
    if (isSupabaseConfigured() && supabase) {
      try {
        const { data } = await supabase
          .from('audit_logs')
          .select('created_at, timestamp')
          .eq('action', 'PLATFORM_BACKUP_EXPORTED')
          .order('created_at', { ascending: false })
          .limit(1)
          .maybeSingle();
        const dbIso = (data as any)?.created_at || (data as any)?.timestamp || null;
        if (dbIso && (!latestIso || Date.parse(dbIso) > Date.parse(latestIso))) {
          latestIso = dbIso;
        }
      } catch {
        // Fallback to cached localStorage timestamp silently
      }
    }
    setLastPlatformBackupAt(latestIso);
  };

  const handleDownloadFullPlatformBackup = async () => {
    if (!isSupabaseConfigured() || !supabase) {
      showFlash('Live Supabase connection required for platform backup export.', 'error');
      return;
    }
    setIsExportingPlatformBackup(true);
    setPlatformBackupProgress('Authenticating & paginating all company records...');
    try {
      const { data: sessionData, error: sessionErr } = await supabase.auth.getSession();
      const accessToken = sessionData?.session?.access_token;
      if (sessionErr || !accessToken) {
        throw new Error('Active Super Admin session required. Please sign in again.');
      }

      const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || '';
      if (!supabaseUrl) {
        throw new Error('Supabase URL is missing in environment configuration.');
      }

      const res = await fetch(`${supabaseUrl}/functions/v1/admin-export-all-backup`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'Content-Type': 'application/json',
        },
        body: '{}',
      });

      if (!res.ok) {
        const errText = await res.text();
        let parsedErr = errText;
        try {
          const j = JSON.parse(errText);
          parsedErr = j?.error || j?.message || errText;
        } catch {
          // keep text error
        }
        throw new Error(parsedErr || `Export failed (HTTP ${res.status})`);
      }

      setPlatformBackupProgress('Preparing downloadable JSON file...');
      const blob = await res.blob();
      const disp = res.headers.get('Content-Disposition') || '';
      const fnMatch = disp.match(/filename="([^"]+)"/i);
      const filename =
        fnMatch?.[1] || `mas-platform-backup-${new Date().toISOString().slice(0, 10)}.json`;
      const exportedAt =
        res.headers.get('X-MAS-Backup-Exported-At') || new Date().toISOString();

      const blobUrl = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = blobUrl;
      anchor.download = filename;
      document.body.appendChild(anchor);
      anchor.click();
      document.body.removeChild(anchor);
      setTimeout(() => URL.revokeObjectURL(blobUrl), 1500);

      if (typeof window !== 'undefined') {
        window.localStorage.setItem('mas_last_platform_backup_at', exportedAt);
      }
      setLastPlatformBackupAt(exportedAt);
      showFlash(`✓ Downloaded ${filename} cleanly & recorded audit log.`);
    } catch (err: any) {
      showFlash(`Platform backup failed: ${err?.message || 'Unexpected error'}`, 'error');
    } finally {
      setIsExportingPlatformBackup(false);
      setPlatformBackupProgress(null);
    }
  };

  // Load Tenants via server-verified admin_list_stores_summary() RPC (only aggregate metrics)
  const loadTenants = async () => {
    if (!isStrictSuperAdmin || (mfaFactorId && !isMfaVerified)) {
      return;
    }
    setIsLoading(true);
    try {
      if (isSupabaseConfigured() && supabase) {
        const [{ data: storeRows, error }, { data: profileCfgRows }] = await Promise.all([
          supabase.rpc('admin_list_stores_summary'),
          supabase.rpc('admin_get_store_profile_configs'),
        ]);
        const profileCfgMap = new Map<string, ProfileConfig>();
        if (Array.isArray(profileCfgRows)) {
          for (const pc of profileCfgRows as any[]) {
            if (pc?.store_id) {
              profileCfgMap.set(pc.store_id, normalizeProfileConfig(pc.profile_config));
            }
          }
        }

        if (!error && Array.isArray(storeRows)) {
          const mapped: TenantStore[] = storeRows.map((row: any) => ({
            id: row.id,
            code: row.code || 'STORE',
            name: row.name || 'Store',
            legal_name: row.legal_name || row.name,
            trade_name: row.trade_name || row.name,
            gstin: row.gstin,
            pan: undefined,
            phone: row.owner_phone,
            email: row.owner_email,
            full_address: undefined,
            city: row.city || 'Mumbai',
            state: row.state || 'Maharashtra',
            state_code: row.state_code || '27',
            pincode: undefined,
            bank_details: undefined,
            invoice_prefix: 'INV',
            memo_prefix: 'EST',
            license_type: (row.license_type || 'ACTIVE_PERPETUAL') as LicenseType,
            license_expires_at: row.subscription_expires_at || null,
            license_status: ((row.license_status || 'ACTIVE').toUpperCase() as LicenseStatus6),
            plan_code: ((row.plan_code || 'STANDARD').toUpperCase() as PlanCode),
            billing_cycle: ((row.billing_cycle || 'YEARLY').toUpperCase() as BillingCycle),
            subscription_expires_at: row.subscription_expires_at || null,
            grace_until: row.grace_until || null,
            max_users: typeof row.max_users === 'number' ? row.max_users : 5,
            one_time_paid_amount_paise: Number(row.one_time_paid_amount_paise || 0),
            one_time_paid_at: null,
            enabled_modules: { ...DEFAULT_ENABLED_MODULES },
            profile_config: profileCfgMap.get(row.id) || { ...DEFAULT_PROFILE_CONFIG },
            track_stock: row.track_stock ?? true,
            track_stock_configured: true,
            owner_name: row.owner_name || 'Owner',
            owner_email: row.owner_email,
            owner_phone: row.owner_phone,
          }));

          const counts: Record<string, number> = {};
          const health: Record<string, { billCount: number; lastActiveAt: string | null }> = {};
          for (const row of storeRows as any[]) {
            counts[row.id] = Number(row.active_users || 0);
            health[row.id] = {
              billCount: Number(row.total_bill_count || 0),
              lastActiveAt: row.last_active_at || row.created_at || null,
            };
          }
          setSeatUsageByStore(counts);
          setHealthByStore(health);
          setTenants(mapped);
          return;
        }
        if (error) {
          showFlash(`Could not load tenant summary: ${error.message}`, 'error');
        }
      }
      setTenants(storesList);
    } catch (err: any) {
      console.warn('Could not load organizations:', err);
      setTenants(storesList);
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    if (!isAuthInitialized || authLoading || isProfileLoading) return;
    if (!user || !isStrictSuperAdmin) {
      setTenants([]);
      setIsLoading(false);
      return;
    }
    if (!mfaFactorId || isMfaVerified) {
      loadTenants();
      void refreshLastPlatformBackupMeta();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isAuthInitialized, authLoading, isProfileLoading, user?.id, isStrictSuperAdmin, mfaFactorId, isMfaVerified]);

  const handleSuperAdminSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    setSuperAuthError(null);
    const trimmedId = superIdentifier.trim();
    if (!trimmedId || !superPassword) {
      setSuperAuthError('Username or Email and Password are required.');
      return;
    }
    if (!isSupabaseConfigured() || !supabase) {
      setSuperAuthError('Live Supabase configuration is required for Super Admin authentication.');
      return;
    }

    const resolvedEmail =
      trimmedId.toLowerCase() === 'mcodes' ? STRICT_SUPER_ADMIN_EMAIL : trimmedId.toLowerCase();

    if (!resolvedEmail.includes('@')) {
      setSuperAuthError(`Enter a valid Super Admin email (${STRICT_SUPER_ADMIN_EMAIL}).`);
      return;
    }

    setIsSigningInSuper(true);
    try {
      const { data, error } = await supabase.auth.signInWithPassword({
        email: resolvedEmail,
        password: superPassword,
      });
      if (error || !data.user) {
        setSuperAuthError(error?.message || 'Authentication failed.');
        return;
      }

      if (!isStrictPlatformSuperAdmin(data.user)) {
        await supabase.auth.signOut({ scope: 'local' });
        setSuperPassword('');
        setSuperAuthError('Access denied: Super Admin privileges required');
        return;
      }

      setSuperPassword('');
      await refreshTenantConfig();
    } catch (err: any) {
      setSuperAuthError(err?.message || 'Sign-in failed.');
    } finally {
      setIsSigningInSuper(false);
    }
  };

  const handleExitToStoreView = async () => {
    setIsExitingToStore(true);
    try {
      if (activeSupportSession) {
        await endSupportSession({ redirectTo: null });
      }
      router.push('/');
    } finally {
      setIsExitingToStore(false);
    }
  };

  const filteredTenants = useMemo(() => {
    const q = searchQuery.toLowerCase().trim();
    return tenants.filter((t) => {
      const effective = evaluateLifecycleState(t).effectiveStatus;
      const matchSearch =
        !q ||
        t.name.toLowerCase().includes(q) ||
        (t.legal_name && t.legal_name.toLowerCase().includes(q)) ||
        t.code.toLowerCase().includes(q) ||
        (t.owner_name && t.owner_name.toLowerCase().includes(q)) ||
        (t.owner_email && t.owner_email.toLowerCase().includes(q)) ||
        (t.gstin && t.gstin.toLowerCase().includes(q)) ||
        (t.city && t.city.toLowerCase().includes(q));
      const matchStatus = statusFilter === 'ALL' || effective === statusFilter;
      return matchSearch && matchStatus;
    });
  }, [tenants, searchQuery, statusFilter]);

  const metrics = useMemo(() => {
    let active = 0;
    let pending = 0;
    let grace = 0;
    let restricted = 0;
    let locked = 0;
    for (const t of tenants) {
      const st = evaluateLifecycleState(t).effectiveStatus;
      if (st === 'ACTIVE') active += 1;
      else if (st === 'PENDING_ONBOARDING') pending += 1;
      else if (st === 'GRACE_PERIOD') grace += 1;
      else if (st === 'RESTRICTED') restricted += 1;
      else if (st === 'SUSPENDED' || st === 'REVOKED') locked += 1;
    }
    return { total: tenants.length, active, pending, grace, restricted, locked };
  }, [tenants]);

  // 1-Click GSTIN Lookup in Onboard Drawer
  const handleGstinLookup = async () => {
    const clean = onboardForm.gstin.trim().toUpperCase();
    if (clean.length !== 15) {
      showFlash('Enter a valid 15-character GSTIN before lookup.', 'error');
      return;
    }
    setIsFetchingGstin(true);
    try {
      const derivedState = getStateFromGstin(clean);
      const res = await fetchGstinDetails(clean);
      if (res.success && res.data) {
        setOnboardForm((prev) => ({
          ...prev,
          gstin: clean,
          company_name: prev.company_name || res.data?.tradeName || res.data?.legalName || '',
          legal_name: res.data?.legalName || prev.legal_name,
          city: res.data?.city || prev.city,
          state_code: res.data?.stateCode || derivedState?.stateCode || prev.state_code,
          state: res.data?.stateName || derivedState?.state || prev.state,
          full_address: res.data?.fullAddress || prev.full_address,
        }));
        showFlash(`GSTIN details resolved for ${res.data.tradeName || res.data.legalName || clean}.`);
      } else {
        setOnboardForm((prev) => ({
          ...prev,
          gstin: clean,
          state_code: derivedState?.stateCode || prev.state_code,
          state: derivedState?.state || prev.state,
        }));
        showFlash(res.errorMessage || res.warning || 'State code auto-filled from GSTIN prefix.', 'error');
      }
    } finally {
      setIsFetchingGstin(false);
    }
  };

  // Provision Company & Owner via Edge Function (Zero Rate-Limit)
  const handleProvisionCompany = async (e: React.FormEvent) => {
    e.preventDefault();
    setOnboardError(null);
    if (!onboardForm.company_name.trim()) {
      const msg = 'Company Name is required.';
      setOnboardError(msg);
      showFlash(msg, 'error');
      return;
    }
    if (!onboardForm.owner_username.trim() || !onboardForm.owner_password) {
      const msg = 'Username and PIN / Password are required.';
      setOnboardError(msg);
      showFlash(msg, 'error');
      return;
    }
    let cleanUsername = '';
    try {
      cleanUsername = normalizeUsername(onboardForm.owner_username);
    } catch (uErr: unknown) {
      const msg = uErr instanceof Error ? uErr.message : 'Invalid username.';
      setOnboardError(msg);
      showFlash(msg, 'error');
      return;
    }
    const pinCheck = validateStaffPinOrPassword(onboardForm.owner_password);
    if (!pinCheck.valid) {
      const msg = pinCheck.reason || STAFF_PIN_POLICY_HINT;
      setOnboardError(msg);
      showFlash(msg, 'error');
      return;
    }

    setIsOnboarding(true);
    try {
      const oneTimePaise = Math.max(0, rupeesToPaise(onboardForm.one_time_fee_inr || 0));
      const graceDays = Math.max(0, parseInt(onboardForm.grace_days || '15', 10) || 0);
      const maxUsers = Math.max(1, parseInt(onboardForm.max_users || '5', 10) || 5);

      if (isSupabaseConfigured() && supabase) {
        const cleanEmail =
          onboardForm.owner_email.trim().toLowerCase() || `${cleanUsername}@users.mas.local`;
        const plainPassword = pinCheck.trimmed;
        const cleanCompanyName = onboardForm.company_name.trim();

        const { data, error } = await supabase.functions.invoke('admin-provision-tenant', {
          body: {
            company_name: cleanCompanyName,
            legal_name: onboardForm.legal_name.trim() || cleanCompanyName,
            owner_name: onboardForm.owner_name.trim() || cleanCompanyName,
            owner_username: cleanUsername,
            owner_email: cleanEmail,
            owner_password: plainPassword,
            auth_mode: 'STAFF_SIMPLE',
            owner_phone: onboardForm.owner_phone.trim(),
            gstin: onboardForm.gstin.trim().toUpperCase() || null,
            state_code: onboardForm.state_code.trim() || '27',
            state: onboardForm.state.trim() || 'Maharashtra',
            city: onboardForm.city.trim() || 'Mumbai',
            full_address: onboardForm.full_address.trim(),
            plan_code: onboardForm.plan_code,
            billing_cycle: onboardForm.billing_cycle,
            license_status: onboardForm.license_status,
            max_users: maxUsers,
            one_time_paid_amount_paise: oneTimePaise,
            one_time_paid_at: oneTimePaise > 0 ? new Date().toISOString() : null,
            subscription_expires_at: onboardForm.subscription_expires_at
              ? new Date(onboardForm.subscription_expires_at).toISOString()
              : null,
            grace_days: graceDays,
            track_stock: onboardForm.track_stock,
          },
        });

        if (error || data?.error) {
          throw new Error(await extractEdgeFunctionError(error, data, 'Edge Function invocation failed.'));
        }

        setCreatedCredentials({
          companyName: cleanCompanyName,
          storeCode: data?.store?.code || undefined,
          username: cleanUsername,
          email: cleanEmail,
          password: plainPassword,
        });
        setCopiedCredentials(false);

        showFlash(
          `✓ Company "${cleanCompanyName}" provisioned (${data?.attached_existing_user ? 'linked existing auth user' : 'owner account created'}).`
        );
      }

      setShowOnboardDrawer(false);
      setOnboardError(null);
      setOnboardForm((prev) => ({
        ...prev,
        company_name: '',
        legal_name: '',
        gstin: '',
        full_address: '',
        owner_name: '',
        owner_username: '',
        owner_email: '',
        owner_password: '',
        owner_phone: '',
      }));
      await refreshTenantConfig();
      await loadTenants();
    } catch (err: any) {
      setOnboardError(err.message);
      showFlash(`Provisioning failed: ${err.message}`, 'error');
    } finally {
      setIsOnboarding(false);
    }
  };

  // Open Tenant Licensing & Entitlements Drawer
  const handleOpenLicensingDrawer = async (
    t: TenantStore,
    initialTab: 'FEATURES' | 'LICENSING' = 'LICENSING'
  ) => {
    setEditingTenant(t);
    setDrawerTab(initialTab);
    setDeleteConfirmName('');
    setPendingKillSwitch(null);
    setKillSwitchReason('');
    setEditLicenseStatus((t.license_status || 'ACTIVE') as LicenseStatus6);
    setEditPlanCode((t.plan_code || 'STANDARD') as PlanCode);
    setEditBillingCycle((t.billing_cycle || 'YEARLY') as BillingCycle);
    setEditSubExpiry(t.subscription_expires_at ? t.subscription_expires_at.split('T')[0] : '');
    setEditGraceUntil(t.grace_until ? t.grace_until.split('T')[0] : '');
    setEditMaxUsers(typeof t.max_users === 'number' ? t.max_users : 5);
    setEditLicenseNote('');

    const emptyDrafts = createEmptyOverrideDrafts();

    if (isSupabaseConfigured() && supabase) {
      const { data: overrides } = await supabase
        .from('store_entitlement_overrides')
        .select('*')
        .eq('store_id', t.id);

      if (Array.isArray(overrides)) {
        for (const ov of overrides as StoreEntitlementOverride[]) {
          if (ov.feature_key in emptyDrafts) {
            emptyDrafts[ov.feature_key] = {
              mode: ov.is_enabled ? 'FORCE_ENABLED' : 'FORCE_DISABLED',
              reason: ov.reason || '',
              expiresAt: ov.expires_at ? ov.expires_at.split('T')[0] : '',
            };
          }
        }
      }
    }

    setOverrideDrafts(emptyDrafts);
  };

  // Save Licensing, Overrides & Immutable audit_logs strictly via server-verified RPCs
  const handleSaveLicensingAndEntitlements = async () => {
    if (!editingTenant) return;
    setIsSavingLicense(true);
    try {
      const subExpIso = editSubExpiry ? new Date(editSubExpiry).toISOString() : null;
      const graceIso = editGraceUntil ? new Date(editGraceUntil).toISOString() : null;

      if (isSupabaseConfigured() && supabase) {
        const { error: rpcErr } = await supabase.rpc('admin_update_store_license', {
          p_store_id: editingTenant.id,
          p_license_status: editLicenseStatus,
          p_plan_code: editPlanCode,
          p_billing_cycle: editBillingCycle,
          p_subscription_expires_at: subExpIso,
          p_grace_until: graceIso,
          p_max_users: Math.max(1, editMaxUsers),
          p_reason: editLicenseNote.trim() || 'Super Admin licensing drawer update',
        });

        if (rpcErr) throw rpcErr;

        for (const def of FEATURE_ENTITLEMENT_DEFS) {
          const draft = overrideDrafts[def.key];
          const { error: ovErr } = await supabase.rpc('admin_set_entitlement_override', {
            p_store_id: editingTenant.id,
            p_feature_key: def.key,
            p_mode: draft.mode,
            p_reason: draft.reason.trim() || 'Super Admin manual entitlement override',
            p_expires_at: draft.mode !== 'INHERIT' && draft.expiresAt ? new Date(draft.expiresAt).toISOString() : null,
          });
          if (ovErr) throw ovErr;
        }
      }

      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('mas-entitlements-updated'));
      }
      showFlash(`✓ Licensing & entitlements updated for "${editingTenant.trade_name || editingTenant.name}".`);
      setEditingTenant(null);
      await refreshTenantConfig();
      await loadTenants();
    } catch (err: any) {
      showFlash(`Failed to save license changes: ${err.message}`, 'error');
    } finally {
      setIsSavingLicense(false);
    }
  };

  // Guarded Permanent Store Delete (server checks exact store name + logs STORE_PERMANENTLY_DELETED)
  const handlePermanentDeleteStore = async () => {
    if (!editingTenant) return;
    if (deleteConfirmName.trim().toLowerCase() !== editingTenant.name.trim().toLowerCase()) {
      showFlash(`Type the exact store name "${editingTenant.name}" to permanently delete.`, 'error');
      return;
    }
    if (!isSupabaseConfigured() || !supabase) return;

    setIsDeletingStore(true);
    try {
      const { error } = await supabase.rpc('admin_delete_store_permanently', {
        p_target_store_id: editingTenant.id,
        p_confirm_store_name: deleteConfirmName.trim(),
      });
      if (error) throw error;

      const deletedName = editingTenant.name;
      setEditingTenant(null);
      setDeleteConfirmName('');
      showFlash(`✓ Permanently deleted "${deletedName}" and logged STORE_PERMANENTLY_DELETED.`);
      await refreshTenantConfig();
      await loadTenants();
    } catch (err: any) {
      showFlash(`Permanent delete failed: ${err.message}`, 'error');
    } finally {
      setIsDeletingStore(false);
    }
  };

  // Confirmation-Gated Kill-Switch Execution (Restrict / Suspend / Reactivate / Revoke — zero hard delete)
  const handleExecuteKillSwitch = async () => {
    if (!editingTenant || !pendingKillSwitch) return;
    if (killSwitchReason.trim().length < 4) {
      showFlash('Please enter an audit reason (at least 4 characters).', 'error');
      return;
    }
    setIsSavingLicense(true);
    try {
      const subExpIso = editSubExpiry ? new Date(editSubExpiry).toISOString() : null;
      const graceIso = editGraceUntil ? new Date(editGraceUntil).toISOString() : null;
      if (isSupabaseConfigured() && supabase) {
        const { error } = await supabase.rpc('admin_update_store_license', {
          p_store_id: editingTenant.id,
          p_license_status: pendingKillSwitch.status,
          p_plan_code: editPlanCode,
          p_billing_cycle: editBillingCycle,
          p_subscription_expires_at: subExpIso,
          p_grace_until: graceIso,
          p_max_users: Math.max(1, editMaxUsers),
          p_reason: killSwitchReason.trim(),
        });
        if (error) throw error;
      }
      setEditLicenseStatus(pendingKillSwitch.status);
      showFlash(`✓ "${editingTenant.trade_name || editingTenant.name}" transitioned to ${pendingKillSwitch.status}.`);
      setPendingKillSwitch(null);
      setKillSwitchReason('');
      setEditingTenant(null);
      await refreshTenantConfig();
      await loadTenants();
    } catch (err: any) {
      showFlash(`Kill-switch update failed: ${err.message}`, 'error');
    } finally {
      setIsSavingLicense(false);
    }
  };

  const handleCopyCreatedCredentials = async () => {
    if (!createdCredentials) return;
    const text = [
      `Company Name: ${createdCredentials.companyName}${createdCredentials.storeCode ? ` (${createdCredentials.storeCode})` : ''}`,
      `Login Username: ${createdCredentials.username || createdCredentials.email}`,
      `PIN / Password: ${createdCredentials.password}`,
      `Portal URL: https://mas.mcodes.tech`,
    ].join('\n');
    try {
      await navigator.clipboard.writeText(text);
      setCopiedCredentials(true);
      setTimeout(() => setCopiedCredentials(false), 3000);
      showFlash('✓ Login credentials copied to clipboard.');
    } catch {
      showFlash('Clipboard unavailable — please copy the credentials manually.', 'error');
    }
  };

  const handleConfirmRowStatusChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rowSuspendTarget || !isSupabaseConfigured() || !supabase) return;
    const reason =
      rowSuspendReason.trim() ||
      `Super Admin quick action: set status to ${rowSuspendTarget.targetStatus}`;
    setIsUpdatingRowStatus(true);
    try {
      const t = rowSuspendTarget.store;
      const { error } = await supabase.rpc('admin_update_store_license', {
        p_store_id: t.id,
        p_license_status: rowSuspendTarget.targetStatus,
        p_plan_code: (t.plan_code || 'STANDARD') as PlanCode,
        p_billing_cycle: (t.billing_cycle || 'YEARLY') as BillingCycle,
        p_subscription_expires_at: t.subscription_expires_at || null,
        p_grace_until: t.grace_until || null,
        p_max_users: typeof t.max_users === 'number' ? t.max_users : 5,
        p_reason: reason,
      });
      if (error) throw error;
      showFlash(`✓ "${t.trade_name || t.name}" updated to ${rowSuspendTarget.targetStatus}.`);
      setRowSuspendTarget(null);
      setRowSuspendReason('');
      await refreshTenantConfig();
      await loadTenants();
    } catch (err: any) {
      showFlash(`Status update failed: ${err.message}`, 'error');
    } finally {
      setIsUpdatingRowStatus(false);
    }
  };

  const handleConfirmRowDeleteStore = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rowDeleteTarget || !isSupabaseConfigured() || !supabase) return;
    if (rowDeleteConfirmName.trim().toLowerCase() !== rowDeleteTarget.name.trim().toLowerCase()) {
      showFlash(`Type the exact store name "${rowDeleteTarget.name}" to permanently delete.`, 'error');
      return;
    }
    setIsDeletingRowStore(true);
    try {
      const { error } = await supabase.rpc('admin_delete_store_permanently', {
        p_target_store_id: rowDeleteTarget.id,
        p_confirm_store_name: rowDeleteConfirmName.trim(),
      });
      if (error) throw error;
      const deletedName = rowDeleteTarget.name;
      setRowDeleteTarget(null);
      setRowDeleteConfirmName('');
      showFlash(`✓ Permanently deleted "${deletedName}".`);
      await refreshTenantConfig();
      await loadTenants();
    } catch (err: any) {
      showFlash(`Delete failed: ${err.message}`, 'error');
    } finally {
      setIsDeletingRowStore(false);
    }
  };

  // Start Time-Bound Read-Only Support Session (capped <= 60m, logs SUPPORT_SESSION_STARTED)
  const handleConfirmStartSupportSession = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supportTargetTenant) return;
    const trimmed = supportReason.trim();
    if (trimmed.length < 8) {
      showFlash('Support reason must be at least 8 characters.', 'error');
      return;
    }
    setIsStartingSupport(true);
    try {
      if (!isSupabaseConfigured() || !supabase) {
        await startSupportSession(
          {
            id: `local-${Date.now()}`,
            storeId: supportTargetTenant.id,
            storeName: supportTargetTenant.trade_name || supportTargetTenant.name,
            reason: trimmed,
            startedAt: new Date().toISOString(),
            expiresAt: new Date(Date.now() + supportDuration * 60_000).toISOString(),
          },
          supportTargetTenant
        );
        return;
      }

      const { data, error } = await supabase.rpc('admin_start_support_session', {
        p_store_id: supportTargetTenant.id,
        p_reason: trimmed,
        p_duration_minutes: supportDuration,
      });
      if (error || !data?.id) {
        throw new Error(error?.message || 'Could not initiate read-only support session.');
      }

      const targetStore = supportTargetTenant;
      setSupportTargetTenant(null);
      setSupportReason('');
      await startSupportSession(
        {
          id: data.id,
          storeId: data.store_id,
          storeName: data.store_name || targetStore.trade_name || targetStore.name,
          reason: data.reason || trimmed,
          startedAt: data.started_at,
          expiresAt: data.expires_at,
        },
        targetStore
      );
    } catch (err: any) {
      showFlash(`Support session failed: ${err.message}`, 'error');
    } finally {
      setIsStartingSupport(false);
    }
  };

  // 1. Wait for Auth + Profile resolution before rendering Sign-In Gate or Console
  if (!isAuthInitialized || authLoading || (user && (isProfileLoading || !profile))) {
    return (
      <div className="flex-1 bg-[#F8FAFC] flex flex-col items-center justify-center p-6 text-[#475569]">
        <div className="flex flex-col items-center space-y-3">
          <Loader2 className="w-8 h-8 animate-spin text-[#2563EB]" />
          <p className="text-xs font-semibold tracking-wider text-[#64748B] uppercase">
            Verifying Platform Security...
          </p>
        </div>
      </div>
    );
  }

  // 2. Strict Super-Admin Gate: Zero flash & zero leakage for unauthorized/other users
  if (!isStrictSuperAdmin) {
    return null;
  }

  // 3. TOTP 2FA Verification Gate for enrolled Super-Admin
  if (mfaFactorId && !isMfaVerified) {
    const handleVerifyMfa = async (e: React.FormEvent) => {
      e.preventDefault();
      if (totpCode.trim().length !== 6) {
        setTotpError('Please enter a valid 6-digit authenticator code.');
        return;
      }
      setTotpError(null);
      setIsVerifyingTotp(true);
      const res = await verifyMfaOtp(totpCode.trim());
      setIsVerifyingTotp(false);
      if (!res.success) {
        setTotpError(res.error || 'Invalid 6-digit TOTP code.');
      }
    };

    return (
      <div className="flex-1 bg-slate-950 flex flex-col items-center justify-center p-4">
        <div className="bg-slate-900 border border-purple-500/40 p-6 rounded-xl max-w-md w-full space-y-4 shadow-2xl">
          <div className="flex items-center space-x-3">
            <div className="p-2.5 bg-purple-600/20 border border-purple-500/40 rounded-lg">
              <KeyRound className="w-5 h-5 text-purple-400" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-white">Super-Admin 2FA Verification Required</h2>
              <p className="text-[11px] text-slate-400">
                Enter the 6-digit TOTP code from your authenticator app to unlock the Multi-Tenant Console.
              </p>
            </div>
          </div>

          {totpError && (
            <div className="bg-rose-500/10 border border-rose-500/30 text-rose-300 text-xs p-2.5 rounded">
              {totpError}
            </div>
          )}

          <form onSubmit={handleVerifyMfa} className="space-y-3">
            <input
              type="text"
              maxLength={6}
              value={totpCode}
              onChange={(e) => setTotpCode(e.target.value.replace(/\D/g, ''))}
              placeholder="000000"
              autoFocus
              className="w-full bg-slate-800 border border-slate-700 rounded px-3 py-2 text-center font-mono font-bold tracking-[0.3em] text-base text-white focus:outline-none focus:ring-2 focus:ring-purple-500"
            />
            <div className="flex items-center justify-between pt-1">
              <Link href="/settings/profile" className="text-[11px] text-purple-400 hover:text-purple-300 underline">
                Manage 2FA in Account Settings
              </Link>
              <button
                type="submit"
                disabled={isVerifyingTotp}
                className="px-4 py-2 bg-purple-600 hover:bg-purple-700 disabled:opacity-50 text-white text-xs font-bold rounded flex items-center space-x-1.5 cursor-pointer"
              >
                {isVerifyingTotp && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Verify &amp; Continue</span>
              </button>
            </div>
          </form>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col bg-slate-100 min-h-0 select-none text-[15px]">
      {/* Flash Notice */}
      {flash && (
        <div
          className={`px-4 py-2 text-xs font-semibold flex items-center justify-between border-b ${
            flash.type === 'success'
              ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
              : 'bg-rose-50 text-rose-900 border-rose-200'
          }`}
        >
          <span>{flash.message}</span>
          <button onClick={() => setFlash(null)} className="opacity-70 hover:opacity-100 cursor-pointer">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Zero-Trust MFA Alert */}
      {!mfaFactorId && (
        <div className="bg-amber-50 border-b border-amber-200 px-4 py-2 flex items-center justify-between text-xs text-amber-900">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
            <span>
              <strong>Zero-Trust Alert:</strong> TOTP Two-Factor Authentication is not enrolled on {user?.email || 'Admin'}.
            </span>
          </div>
          <Link
            href="/settings/profile"
            className="bg-amber-900 hover:bg-amber-800 text-white font-semibold px-3 py-1 rounded-[5px] text-[11px] inline-flex items-center gap-1"
          >
            <span>Setup 2FA</span>
            <ArrowRight className="w-3 h-3" />
          </Link>
        </div>
      )}

      {/* Flat Hairline Header */}
      <div className="bg-slate-200/80 border-b-2 border-slate-300 px-5 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl border border-slate-300 bg-white flex items-center justify-center">
            <ShieldCheck className="w-5 h-5 text-slate-900" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h1 className="text-[15px] font-bold text-[#0F172A] tracking-tight">
                MCodes Super Admin Console
              </h1>
              <span className="bg-[#F1F5F9] text-[#334155] border border-[#E2E8F0] text-[10px] font-bold px-1.5 py-0.5 rounded-[4px] uppercase">
                6-State Licensing
              </span>
              {mfaFactorId && (
                <span className="bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-bold px-1.5 py-0.5 rounded-[4px] inline-flex items-center gap-1">
                  <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                  2FA Active
                </span>
              )}
            </div>
            <p className="text-[#64748B] text-[11px]">
              Provision client organizations via Edge Functions, enforce 6-state AMC licensing, and override plan entitlements.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          {weeklyBackupOverdue ? (
            <span
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[5px] bg-amber-50 text-amber-800 border border-amber-300 text-[11px] font-semibold"
              title={
                lastPlatformBackupAt
                  ? `Last platform backup exported at ${new Date(lastPlatformBackupAt).toLocaleString()}`
                  : 'No full platform backup recorded in audit logs yet.'
              }
            >
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600" />
              <span>Weekly Backup Overdue (&gt;7 days)</span>
            </span>
          ) : (
            <span
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-[5px] bg-emerald-50 text-emerald-800 border border-emerald-200 text-[11px] font-semibold tabular-nums"
              title={lastPlatformBackupAt || undefined}
            >
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600" />
              <span>Backup: {String(lastPlatformBackupAt).slice(0, 10)}</span>
            </span>
          )}

          <button
            type="button"
            onClick={handleDownloadFullPlatformBackup}
            disabled={isExportingPlatformBackup}
            className="h-10 inline-flex items-center gap-1.5 bg-white hover:bg-[#EFF6FF] text-[#1D4ED8] px-3 rounded-[6px] font-semibold text-xs border border-blue-200 transition cursor-pointer disabled:opacity-60"
            title={platformBackupProgress || 'Export all companies to a single JSON backup'}
          >
            {isExportingPlatformBackup ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <Download className="w-3.5 h-3.5" />
            )}
            <span>
              {isExportingPlatformBackup
                ? platformBackupProgress || 'Exporting All Companies...'
                : 'Download Full Platform Backup (All Companies)'}
            </span>
          </button>

          <button
            type="button"
            onClick={handleExitToStoreView}
            disabled={isExitingToStore}
            className="h-10 inline-flex items-center gap-1.5 bg-white hover:bg-[#F1F5F9] text-[#0F172A] px-3 rounded-[6px] font-semibold text-xs border border-[#E2E8F0] transition cursor-pointer disabled:opacity-60"
            title={
              activeSupportSession
                ? `End support session for ${activeSupportSession.storeName} and return to store view`
                : 'Return to Billing / Store workspace'
            }
          >
            {isExitingToStore ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : (
              <ArrowLeft className="w-3.5 h-3.5 text-[#475569]" />
            )}
            <span>Exit to Store View</span>
          </button>

          <button
            type="button"
            onClick={loadTenants}
            disabled={isLoading}
            className="h-10 inline-flex items-center gap-1.5 bg-white hover:bg-[#F8FAFC] text-[#334155] px-3 rounded-[6px] font-semibold text-xs border border-[#CBD5E1] transition cursor-pointer"
          >
            <RotateCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setOnboardError(null);
              setShowOnboardDrawer(true);
            }}
            className="h-10 inline-flex items-center gap-1.5 bg-[#2563EB] hover:bg-[#1D4ED8] text-white px-3.5 rounded-[6px] font-semibold text-xs transition cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Onboard Company &amp; Owner</span>
          </button>

          <button
            type="button"
            onClick={() => void signOut()}
            className="h-10 inline-flex items-center gap-1.5 bg-white hover:bg-rose-50 text-rose-700 px-3 rounded-[6px] font-semibold text-xs border border-rose-200 transition cursor-pointer"
          >
            <LogOut className="w-3.5 h-3.5" />
            <span>Sign Out</span>
          </button>
        </div>
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5 px-5 py-3 bg-[#F8FAFC] border-b border-[#E2E8F0]">
        <div className="bg-white p-2.5 rounded-[6px] border border-[#E2E8F0]">
          <span className="text-[10px] font-semibold text-[#64748B] uppercase">Total Tenants</span>
          <div className="text-[18px] font-bold font-mono tabular-nums text-[#0F172A] mt-0.5">{metrics.total}</div>
        </div>
        <div className="bg-white p-2.5 rounded-[6px] border border-[#E2E8F0]">
          <span className="text-[10px] font-semibold text-emerald-700 uppercase">Active</span>
          <div className="text-[18px] font-bold font-mono tabular-nums text-emerald-700 mt-0.5">{metrics.active}</div>
        </div>
        <div className="bg-white p-2.5 rounded-[6px] border border-[#E2E8F0]">
          <span className="text-[10px] font-semibold text-sky-700 uppercase">Pending Setup</span>
          <div className="text-[18px] font-bold font-mono tabular-nums text-sky-700 mt-0.5">{metrics.pending}</div>
        </div>
        <div className="bg-white p-2.5 rounded-[6px] border border-[#E2E8F0]">
          <span className="text-[10px] font-semibold text-amber-700 uppercase">Grace Period</span>
          <div className="text-[18px] font-bold font-mono tabular-nums text-amber-700 mt-0.5">{metrics.grace}</div>
        </div>
        <div className="bg-white p-2.5 rounded-[6px] border border-[#E2E8F0]">
          <span className="text-[10px] font-semibold text-orange-700 uppercase">Restricted</span>
          <div className="text-[18px] font-bold font-mono tabular-nums text-orange-700 mt-0.5">{metrics.restricted}</div>
        </div>
        <div className="bg-white p-2.5 rounded-[6px] border border-[#E2E8F0]">
          <span className="text-[10px] font-semibold text-rose-700 uppercase">Suspended / Revoked</span>
          <div className="text-[18px] font-bold font-mono tabular-nums text-rose-700 mt-0.5">{metrics.locked}</div>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="px-5 py-2.5 bg-white border-b border-[#E2E8F0] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1.5 flex-wrap">
          {ALL_STATUS_FILTERS.map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-2.5 py-1 rounded-[5px] text-[11px] font-semibold transition cursor-pointer ${
                statusFilter === st
                  ? 'bg-[#0F172A] text-white'
                  : 'bg-[#F1F5F9] text-[#475569] hover:bg-[#E2E8F0]'
              }`}
            >
              {st === 'ALL' ? 'All Companies' : st.replace('_', ' ')}
            </button>
          ))}
        </div>

        <div className="relative min-w-[260px]">
          <Search className="w-3.5 h-3.5 absolute left-2.5 top-2.5 text-[#94A3B8]" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search company, owner email, GSTIN, city..."
            className="w-full pl-8 pr-3 py-1.5 bg-[#F8FAFC] border border-[#CBD5E1] rounded-[6px] text-xs text-[#0F172A] focus:bg-white focus:outline-none focus:border-[#2563EB]"
          />
        </div>
      </div>

      {/* Tenants Ledger Table */}
      <div className="flex-1 overflow-auto bg-white">
        <table className="w-full text-left border-collapse">
          <thead className="bg-slate-200/80 text-slate-900 font-bold sticky top-0 z-10 border-b-2 border-slate-300 text-[15px]">
            <tr>
              <th className="py-2.5 px-4">Company &amp; Plan</th>
              <th className="py-2.5 px-3">Owner Contact</th>
              <th className="py-2.5 px-3">GSTIN &amp; Location</th>
              <th className="py-2.5 px-3">Lifecycle Status</th>
              <th className="py-2.5 px-3">Expiry / Grace</th>
              <th className="py-2.5 px-3">Seats &amp; Health</th>
              <th className="py-2.5 px-4 text-right">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-[#E2E8F0]">
            {filteredTenants.length === 0 ? (
              <tr>
                <td colSpan={7} className="py-12 text-center text-[#94A3B8]">
                  <Building2 className="w-8 h-8 mx-auto text-[#CBD5E1] mb-2" />
                  <p className="font-semibold text-xs">No companies match the active filter.</p>
                </td>
              </tr>
            ) : (
              filteredTenants.map((t) => {
                const isActiveSessionStore = activeStore?.id === t.id;
                const life = evaluateLifecycleState(t);
                const usedSeats = seatUsageByStore[t.id] || 0;
                const maxSeats = t.max_users || 5;
                const health = healthByStore[t.id];

                return (
                  <tr
                    key={t.id}
                    className={`hover:bg-[#F8FAFC] transition-colors ${isActiveSessionStore ? 'bg-[#EFF6FF]/60' : ''}`}
                  >
                    <td className="py-2.5 px-4">
                      <div className="font-semibold text-[#0F172A] text-[12px] flex items-center gap-1.5">
                        <span>{t.trade_name || t.name}</span>
                        {isActiveSessionStore && (
                          <span className="bg-[#2563EB] text-white text-[9px] font-bold px-1.5 py-0.5 rounded-[4px] uppercase">
                            Active
                          </span>
                        )}
                      </div>
                      <div className="text-[10px] text-[#64748B] font-mono mt-0.5">
                        {t.code} · <span className="text-[#334155] font-semibold">{t.plan_code || 'STANDARD'}</span> ({t.billing_cycle || 'YEARLY'})
                      </div>
                    </td>

                    <td className="py-2.5 px-3">
                      <div className="text-[#0F172A] font-medium">{t.owner_name || 'N/A'}</div>
                      <div className="text-[#64748B] text-[10px]">
                        {t.owner_email || 'No email'} {t.owner_phone ? `· ${t.owner_phone}` : ''}
                      </div>
                    </td>

                    <td className="py-2.5 px-3">
                      <div className="font-mono text-[#0F172A]">{t.gstin || 'Unregistered'}</div>
                      <div className="text-[#64748B] text-[10px]">
                        {t.city}, State {t.state_code || '27'}
                      </div>
                    </td>

                    <td className="py-2.5 px-3">{getStatusBadge(life.effectiveStatus)}</td>

                    <td className="py-2.5 px-3 font-mono tabular-nums text-[11px] text-[#334155]">
                      {t.subscription_expires_at ? (
                        <div>
                          <span>Sub: {t.subscription_expires_at.split('T')[0]}</span>
                          {t.grace_until && (
                            <div className="text-[10px] text-amber-700">Grace: {t.grace_until.split('T')[0]}</div>
                          )}
                        </div>
                      ) : (
                        <span className="text-[#94A3B8]">Perpetual</span>
                      )}
                    </td>

                    <td className="py-2.5 px-3">
                      <div className="flex items-center gap-1.5">
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] border border-[#E2E8F0] bg-[#F8FAFC] font-mono tabular-nums text-[11px] font-semibold text-[#0F172A]">
                          <Users className="w-3 h-3 text-[#64748B]" />
                          {usedSeats} / {maxSeats}
                        </span>
                        {health && (
                          <span className="font-mono tabular-nums text-[10px] text-[#475569]">
                            {health.billCount} bills
                          </span>
                        )}
                      </div>
                      {health?.lastActiveAt && (
                        <div className="text-[10px] text-[#64748B] font-mono mt-0.5">
                          Active: {health.lastActiveAt.split('T')[0]}
                        </div>
                      )}
                    </td>

                    <td className="py-2.5 px-4 text-right">
                      <div className="inline-flex items-center gap-1.5 flex-wrap justify-end">
                        <button
                          type="button"
                          onClick={() => {
                            setProfileFeaturesModalStore(t);
                            setProfileFeaturesDraft(normalizeProfileConfig(t.profile_config));
                          }}
                          className="bg-white hover:bg-[#F8FAFC] text-[#0F172A] px-2.5 py-1 rounded-[5px] font-semibold text-[11px] border border-[#CBD5E1] inline-flex items-center gap-1 transition cursor-pointer"
                        >
                          <Sparkles className="w-3 h-3 text-[#2563EB]" />
                          <span>Profile Features</span>
                          {(() => {
                            const pc = normalizeProfileConfig(t.profile_config);
                            const enabledCount =
                              Number(pc.enable_b2b_documents) +
                              Number(pc.enable_advanced_tax_invoice) +
                              Number(pc.enable_extended_pricing);
                            return enabledCount > 0 ? (
                              <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-[#EFF6FF] text-[#1D4ED8] text-[10px] font-bold">
                                {enabledCount}
                              </span>
                            ) : null;
                          })()}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenLicensingDrawer(t, 'FEATURES')}
                          className="bg-[#EFF6FF] hover:bg-blue-100 text-[#1D4ED8] px-2.5 py-1 rounded-[5px] font-semibold text-[11px] border border-blue-200 inline-flex items-center gap-1 transition cursor-pointer"
                        >
                          <SlidersHorizontal className="w-3 h-3" />
                          <span>Manage Features</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleOpenLicensingDrawer(t, 'LICENSING')}
                          className="bg-white hover:bg-[#F1F5F9] text-[#0F172A] px-2.5 py-1 rounded-[5px] font-semibold text-[11px] border border-[#CBD5E1] transition cursor-pointer"
                        >
                          Licensing &amp; Kill-Switch
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setSupportTargetTenant(t);
                            setSupportReason('');
                            setSupportDuration(30);
                          }}
                          className="bg-[#0F172A] hover:bg-[#1E293B] text-white px-2.5 py-1 rounded-[5px] font-semibold text-[11px] inline-flex items-center gap-1 transition cursor-pointer"
                        >
                          <Eye className="w-3 h-3" />
                          <span>Support View</span>
                        </button>
                        {life.effectiveStatus === 'SUSPENDED' || life.effectiveStatus === 'REVOKED' ? (
                          <button
                            type="button"
                            onClick={() => {
                              setRowSuspendReason('');
                              setRowSuspendTarget({ store: t, targetStatus: 'ACTIVE' });
                            }}
                            className="bg-emerald-50 hover:bg-emerald-100 text-emerald-800 border border-emerald-300 px-2.5 py-1 rounded-[5px] font-semibold text-[11px] inline-flex items-center gap-1 transition cursor-pointer"
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            <span>Activate</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => {
                              setRowSuspendReason('');
                              setRowSuspendTarget({ store: t, targetStatus: 'SUSPENDED' });
                            }}
                            className="bg-amber-50 hover:bg-amber-100 text-amber-900 border border-amber-300 px-2.5 py-1 rounded-[5px] font-semibold text-[11px] inline-flex items-center gap-1 transition cursor-pointer"
                          >
                            <Ban className="w-3 h-3" />
                            <span>Suspend</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => {
                            setRowSuspendReason('');
                            setRowSuspendTarget({ store: t, targetStatus: 'REVOKED' });
                          }}
                          className="bg-white hover:bg-rose-50 text-rose-800 border border-rose-200 px-2.5 py-1 rounded-[5px] font-semibold text-[11px] transition cursor-pointer"
                        >
                          Revoke
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setRowDeleteConfirmName('');
                            setRowDeleteTarget(t);
                          }}
                          title="Permanently Delete Company"
                          className="bg-rose-50 hover:bg-rose-100 text-rose-700 border border-rose-300 px-2.5 py-1 rounded-[5px] font-semibold text-[11px] inline-flex items-center gap-1 transition cursor-pointer"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Delete</span>
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* SLIDE-OVER DRAWER 1: ONBOARD COMPANY & OWNER (Edge Function: admin-provision-tenant) */}
      {showOnboardDrawer && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex justify-end">
          <div className="bg-white w-full max-w-xl h-full border-l border-[#E2E8F0] flex flex-col">
            <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between bg-[#F8FAFC]">
              <div className="flex items-center gap-2">
                <Sparkles className="w-4 h-4 text-[#2563EB]" />
                <div>
                  <h2 className="text-[14px] font-bold text-[#0F172A]">Onboard Company &amp; Owner</h2>
                  <p className="text-[11px] text-[#64748B]">Server-provisioned via Edge Function (zero signup rate-limits)</p>
                </div>
              </div>
              <button type="button" onClick={() => setShowOnboardDrawer(false)} className="text-[#64748B] hover:text-[#0F172A] cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleProvisionCompany} className="flex-1 overflow-y-auto p-5 space-y-4">
              {onboardError && (
                <div className="bg-rose-50 border border-rose-200 rounded-[6px] p-3 text-xs text-rose-900 flex items-start justify-between gap-2">
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                    <span>{onboardError}</span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setOnboardError(null)}
                    className="text-rose-500 hover:text-rose-800 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}
              {/* GSTIN + Lookup */}
              <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-[8px] p-3.5 space-y-3">
                <span className="text-[11px] font-bold text-[#334155] uppercase tracking-wider">1. Company Identity &amp; GSTIN</span>
                <div className="flex gap-2">
                  <input
                    type="text"
                    maxLength={15}
                    value={onboardForm.gstin}
                    onChange={(e) => setOnboardForm({ ...onboardForm, gstin: e.target.value.toUpperCase() })}
                    placeholder="GSTIN (Optional — 15 chars)"
                    className="flex-1 font-mono uppercase border border-[#CBD5E1] bg-white rounded-[6px] px-2.5 py-1.5 text-xs"
                  />
                  <button
                    type="button"
                    onClick={handleGstinLookup}
                    disabled={isFetchingGstin}
                    className="px-3 py-1.5 bg-[#0F172A] hover:bg-[#1E293B] text-white rounded-[6px] text-[11px] font-semibold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                  >
                    {isFetchingGstin ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <RefreshCw className="w-3.5 h-3.5" />}
                    <span>1-Click GSTIN Lookup</span>
                  </button>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">Company / Trade Name *</label>
                    <input
                      type="text"
                      required
                      value={onboardForm.company_name}
                      onChange={(e) => setOnboardForm({ ...onboardForm, company_name: e.target.value })}
                      placeholder="e.g. Apex Electricals"
                      className="w-full border border-[#CBD5E1] bg-white rounded-[6px] px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">Legal Entity Name</label>
                    <input
                      type="text"
                      value={onboardForm.legal_name}
                      onChange={(e) => setOnboardForm({ ...onboardForm, legal_name: e.target.value })}
                      placeholder="Legal Entity Name"
                      className="w-full border border-[#CBD5E1] bg-white rounded-[6px] px-2.5 py-1.5 text-xs"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">City</label>
                    <input
                      type="text"
                      value={onboardForm.city}
                      onChange={(e) => setOnboardForm({ ...onboardForm, city: e.target.value })}
                      className="w-full border border-[#CBD5E1] bg-white rounded-[6px] px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">State Code</label>
                    <input
                      type="text"
                      maxLength={2}
                      value={onboardForm.state_code}
                      onChange={(e) => setOnboardForm({ ...onboardForm, state_code: e.target.value })}
                      className="w-full font-mono border border-[#CBD5E1] bg-white rounded-[6px] px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">Track Stock</label>
                    <select
                      value={onboardForm.track_stock ? 'YES' : 'NO'}
                      onChange={(e) => setOnboardForm({ ...onboardForm, track_stock: e.target.value === 'YES' })}
                      className="w-full border border-[#CBD5E1] bg-white rounded-[6px] px-2 py-1.5 text-xs font-semibold"
                    >
                      <option value="YES">Yes (Default)</option>
                      <option value="NO">No (Catalog Only)</option>
                    </select>
                  </div>
                </div>
              </div>

              {/* Owner Auth Credentials */}
              <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-[8px] p-3.5 space-y-3">
                <span className="text-[11px] font-bold text-[#334155] uppercase tracking-wider">2. Owner Credentials (Company Admin)</span>
                <div className="grid grid-cols-2 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">Owner Name *</label>
                    <input
                      type="text"
                      required
                      value={onboardForm.owner_name}
                      onChange={(e) => setOnboardForm({ ...onboardForm, owner_name: e.target.value })}
                      placeholder="Ramesh Shah"
                      className="w-full border border-[#CBD5E1] bg-white rounded-[6px] px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">Phone</label>
                    <input
                      type="text"
                      value={onboardForm.owner_phone}
                      onChange={(e) => setOnboardForm({ ...onboardForm, owner_phone: e.target.value })}
                      placeholder="+91-9820011223"
                      className="w-full border border-[#CBD5E1] bg-white rounded-[6px] px-2.5 py-1.5 text-xs"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[13px] font-bold text-slate-800 mb-1">Username *</label>
                    <input
                      type="text"
                      required
                      value={onboardForm.owner_username}
                      onChange={(e) =>
                        setOnboardForm({
                          ...onboardForm,
                          owner_username: sanitizeUsernameInput(e.target.value),
                        })
                      }
                      placeholder="shree_traders"
                      className="w-full font-mono border border-slate-300 bg-white rounded-lg px-3 py-2 text-[15px]"
                    />
                  </div>
                  <div>
                    <label className="block text-[13px] font-bold text-slate-800 mb-1">PIN or Simple Password *</label>
                    <input
                      type="text"
                      required
                      minLength={4}
                      value={onboardForm.owner_password}
                      onChange={(e) => setOnboardForm({ ...onboardForm, owner_password: e.target.value })}
                      placeholder="1234 or shop1"
                      title={STAFF_PIN_POLICY_HINT}
                      className="w-full font-mono border border-slate-300 bg-white rounded-lg px-3 py-2 text-[15px]"
                    />
                  </div>
                  <div>
                    <label className="block text-[13px] font-bold text-slate-800 mb-1">Email (Optional)</label>
                    <input
                      type="email"
                      value={onboardForm.owner_email}
                      onChange={(e) => setOnboardForm({ ...onboardForm, owner_email: e.target.value })}
                      placeholder="Auto if blank"
                      className="w-full border border-slate-300 bg-white rounded-lg px-3 py-2 text-[15px]"
                    />
                  </div>
                </div>
              </div>

              {/* Licensing & Commercial Plan */}
              <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-[8px] p-3.5 space-y-3">
                <span className="text-[11px] font-bold text-[#334155] uppercase tracking-wider">3. Plan, One-Time License &amp; Seat Cap</span>
                <div className="grid grid-cols-3 gap-2.5">
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">One-Time Fee (₹)</label>
                    <input
                      type="number"
                      min={0}
                      value={onboardForm.one_time_fee_inr}
                      onChange={(e) => setOnboardForm({ ...onboardForm, one_time_fee_inr: e.target.value })}
                      className="w-full font-mono tabular-nums border border-[#CBD5E1] bg-white rounded-[6px] px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">Plan Code</label>
                    <select
                      value={onboardForm.plan_code}
                      onChange={(e) => setOnboardForm({ ...onboardForm, plan_code: e.target.value as PlanCode })}
                      className="w-full border border-[#CBD5E1] bg-white rounded-[6px] px-2 py-1.5 text-xs font-semibold"
                    >
                      <option value="STARTER">STARTER</option>
                      <option value="STANDARD">STANDARD</option>
                      <option value="PRO">PRO</option>
                      <option value="ENTERPRISE">ENTERPRISE</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">Billing Cycle</label>
                    <select
                      value={onboardForm.billing_cycle}
                      onChange={(e) => setOnboardForm({ ...onboardForm, billing_cycle: e.target.value as BillingCycle })}
                      className="w-full border border-[#CBD5E1] bg-white rounded-[6px] px-2 py-1.5 text-xs font-semibold"
                    >
                      <option value="YEARLY">YEARLY (AMC)</option>
                      <option value="MONTHLY">MONTHLY</option>
                      <option value="NONE">NONE (Perpetual)</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-4 gap-2.5">
                  <div className="col-span-2">
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">Initial Lifecycle State</label>
                    <select
                      value={onboardForm.license_status}
                      onChange={(e) => setOnboardForm({ ...onboardForm, license_status: e.target.value as LicenseStatus6 })}
                      className="w-full border border-[#CBD5E1] bg-white rounded-[6px] px-2 py-1.5 text-xs font-semibold"
                    >
                      <option value="PENDING_ONBOARDING">PENDING_ONBOARDING (First-Run Wizard)</option>
                      <option value="ACTIVE">ACTIVE (Skip Wizard)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">Grace Days</label>
                    <input
                      type="number"
                      min={0}
                      value={onboardForm.grace_days}
                      onChange={(e) => setOnboardForm({ ...onboardForm, grace_days: e.target.value })}
                      className="w-full font-mono border border-[#CBD5E1] bg-white rounded-[6px] px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">Max Seats</label>
                    <input
                      type="number"
                      min={1}
                      value={onboardForm.max_users}
                      onChange={(e) => setOnboardForm({ ...onboardForm, max_users: e.target.value })}
                      className="w-full font-mono border border-[#CBD5E1] bg-white rounded-[6px] px-2.5 py-1.5 text-xs"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#334155] mb-1">Subscription Expiry Date</label>
                  <input
                    type="date"
                    value={onboardForm.subscription_expires_at}
                    onChange={(e) => setOnboardForm({ ...onboardForm, subscription_expires_at: e.target.value })}
                    className="w-full font-mono border border-[#CBD5E1] bg-white rounded-[6px] px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>

              <div className="pt-3 border-t border-[#E2E8F0] flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowOnboardDrawer(false)}
                  className="px-4 py-1.5 rounded-[6px] bg-white border border-[#CBD5E1] text-[#334155] font-semibold text-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isOnboarding}
                  className="px-5 py-1.5 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {isOnboarding ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                  <span>{isOnboarding ? 'Provisioning Tenant...' : 'Provision Company & Owner'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* SLIDE-OVER DRAWER 2: TENANT LICENSING & ENTITLEMENTS */}
      {editingTenant && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex justify-end">
          <div className="bg-white w-full max-w-2xl h-full border-l border-[#E2E8F0] flex flex-col">
            <div className="px-5 py-3.5 border-b border-[#E2E8F0] flex items-center justify-between bg-[#F8FAFC]">
              <div>
                <div className="flex items-center gap-2">
                  <h2 className="text-[14px] font-bold text-[#0F172A]">
                    Licensing &amp; Entitlements: {editingTenant.trade_name || editingTenant.name}
                  </h2>
                  {getStatusBadge(editLicenseStatus)}
                </div>
                <p className="text-[10px] text-[#64748B] font-mono mt-0.5">Store UUID: {editingTenant.id}</p>
              </div>
              <button type="button" onClick={() => setEditingTenant(null)} className="text-[#64748B] hover:text-[#0F172A] cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="px-5 py-2 border-b border-[#E2E8F0] bg-white flex items-center gap-2">
              <button
                type="button"
                onClick={() => setDrawerTab('FEATURES')}
                className={`px-3 py-1.5 rounded-[6px] text-xs font-semibold cursor-pointer ${
                  drawerTab === 'FEATURES'
                    ? 'bg-[#2563EB] text-white'
                    : 'bg-[#F8FAFC] text-[#475569] border border-[#E2E8F0] hover:bg-[#F1F5F9]'
                }`}
              >
                Manage Features &amp; Seat Cap
              </button>
              <button
                type="button"
                onClick={() => setDrawerTab('LICENSING')}
                className={`px-3 py-1.5 rounded-[6px] text-xs font-semibold cursor-pointer ${
                  drawerTab === 'LICENSING'
                    ? 'bg-[#0F172A] text-white'
                    : 'bg-[#F8FAFC] text-[#475569] border border-[#E2E8F0] hover:bg-[#F1F5F9]'
                }`}
              >
                Licensing, Suspend &amp; Danger Zone
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 space-y-4">
              {drawerTab === 'FEATURES' && (
                <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-[8px] p-3.5 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-[12px] font-bold text-[#0F172A]">
                      Max Seat Cap (`stores.max_users`)
                    </div>
                    <p className="text-[11px] text-[#64748B]">
                      Active / Invited seats: <strong className="font-mono text-[#0F172A]">{seatUsageByStore[editingTenant.id] || 0}</strong> of{' '}
                      <strong className="font-mono text-[#0F172A]">{editMaxUsers}</strong>
                    </p>
                  </div>
                  <input
                    type="number"
                    min={1}
                    value={editMaxUsers}
                    onChange={(e) => setEditMaxUsers(Math.max(1, parseInt(e.target.value || '1', 10) || 1))}
                    className="w-28 h-10 font-mono text-right border border-[#CBD5E1] bg-white rounded-[6px] px-3 text-sm font-semibold text-[#0F172A]"
                  />
                </div>
              )}

              {/* Lifecycle & Plan Controls */}
              {drawerTab === 'LICENSING' && (
              <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-[8px] p-3.5 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-[11px] font-bold text-[#0F172A] uppercase tracking-wider">Lifecycle State &amp; Subscription</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setEditSubExpiry((prev) => addDaysToIsoDate(prev, 30))}
                      className="px-2 py-0.5 text-[10px] font-semibold bg-white border border-[#CBD5E1] rounded-[4px] hover:bg-[#EFF6FF] text-[#2563EB] cursor-pointer"
                    >
                      +30d Expiry
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditSubExpiry((prev) => addDaysToIsoDate(prev, 365))}
                      className="px-2 py-0.5 text-[10px] font-semibold bg-white border border-[#CBD5E1] rounded-[4px] hover:bg-[#EFF6FF] text-[#2563EB] cursor-pointer"
                    >
                      +1 Year AMC
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">Lifecycle State</label>
                    <select
                      value={editLicenseStatus}
                      onChange={(e) => setEditLicenseStatus(e.target.value as LicenseStatus6)}
                      className="w-full border border-[#CBD5E1] bg-white rounded-[6px] px-2 py-1.5 text-xs font-semibold"
                    >
                      <option value="PENDING_ONBOARDING">PENDING_ONBOARDING</option>
                      <option value="ACTIVE">ACTIVE</option>
                      <option value="GRACE_PERIOD">GRACE_PERIOD</option>
                      <option value="RESTRICTED">RESTRICTED (Read &amp; Exports Only)</option>
                      <option value="SUSPENDED">SUSPENDED (Locked)</option>
                      <option value="REVOKED">REVOKED (Permanently Blocked)</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">Plan Code</label>
                    <select
                      value={editPlanCode}
                      onChange={(e) => setEditPlanCode(e.target.value as PlanCode)}
                      className="w-full border border-[#CBD5E1] bg-white rounded-[6px] px-2 py-1.5 text-xs font-semibold"
                    >
                      <option value="STARTER">STARTER</option>
                      <option value="STANDARD">STANDARD</option>
                      <option value="PRO">PRO</option>
                      <option value="ENTERPRISE">ENTERPRISE</option>
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">Billing Cycle</label>
                    <select
                      value={editBillingCycle}
                      onChange={(e) => setEditBillingCycle(e.target.value as BillingCycle)}
                      className="w-full border border-[#CBD5E1] bg-white rounded-[6px] px-2 py-1.5 text-xs font-semibold"
                    >
                      <option value="YEARLY">YEARLY</option>
                      <option value="MONTHLY">MONTHLY</option>
                      <option value="NONE">NONE</option>
                    </select>
                  </div>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">Subscription Expires</label>
                    <input
                      type="date"
                      value={editSubExpiry}
                      onChange={(e) => setEditSubExpiry(e.target.value)}
                      className="w-full font-mono border border-[#CBD5E1] bg-white rounded-[6px] px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">Grace Until</label>
                    <input
                      type="date"
                      value={editGraceUntil}
                      onChange={(e) => setEditGraceUntil(e.target.value)}
                      className="w-full font-mono border border-[#CBD5E1] bg-white rounded-[6px] px-2.5 py-1.5 text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#334155] mb-1">
                      Max Seats (Active: {seatUsageByStore[editingTenant.id] || 0})
                    </label>
                    <input
                      type="number"
                      min={1}
                      value={editMaxUsers}
                      onChange={(e) => setEditMaxUsers(Math.max(1, parseInt(e.target.value || '1', 10) || 1))}
                      className="w-full font-mono border border-[#CBD5E1] bg-white rounded-[6px] px-2.5 py-1.5 text-xs"
                    />
                  </div>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#334155] mb-1">Audit Reason / Internal Note</label>
                  <input
                    type="text"
                    value={editLicenseNote}
                    onChange={(e) => setEditLicenseNote(e.target.value)}
                    placeholder="e.g. AMC payment received #UTR12345 / Temporary exception"
                    className="w-full border border-[#CBD5E1] bg-white rounded-[6px] px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>
              )}

              {/* Per-Tenant Feature Entitlement Overrides */}
              {drawerTab === 'FEATURES' && (
              <div className="border border-[#E2E8F0] rounded-[8px] overflow-hidden">
                <div className="px-3.5 py-2.5 bg-[#F8FAFC] border-b border-[#E2E8F0] flex items-center justify-between">
                  <span className="text-[11px] font-bold text-[#0F172A] uppercase tracking-wider">
                    Per-Tenant Entitlement Overrides (`store_entitlement_overrides`)
                  </span>
                  <span className="text-[10px] text-[#64748B]">Overrides Plan ({editPlanCode})</span>
                </div>

                <div className="divide-y divide-[#E2E8F0]">
                  {FEATURE_ENTITLEMENT_DEFS.map((def) => {
                    const planDefault = planDefaultFeatureEnabled(editPlanCode, def.key);
                    const draft = overrideDrafts[def.key];

                    return (
                      <div key={def.key} className="p-3 bg-white space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div>
                            <div className="font-semibold text-[#0F172A] text-[12px] flex items-center gap-2">
                              <span>{def.label}</span>
                              <span
                                className={`text-[9px] font-bold px-1.5 py-0.5 rounded-[4px] border ${
                                  planDefault
                                    ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                    : 'bg-slate-100 text-slate-600 border-slate-200'
                                }`}
                              >
                                Plan Default: {planDefault ? 'ON' : 'OFF'}
                              </span>
                            </div>
                            <p className="text-[10px] text-[#64748B]">{def.desc}</p>
                          </div>

                          <select
                            value={draft.mode}
                            onChange={(e) =>
                              setOverrideDrafts((prev) => ({
                                ...prev,
                                [def.key]: { ...prev[def.key], mode: e.target.value as OverrideMode },
                              }))
                            }
                            className={`border rounded-[5px] px-2 py-1 text-[11px] font-semibold ${
                              draft.mode === 'FORCE_ENABLED'
                                ? 'bg-emerald-50 border-emerald-300 text-emerald-800'
                                : draft.mode === 'FORCE_DISABLED'
                                ? 'bg-rose-50 border-rose-300 text-rose-800'
                                : 'bg-white border-[#CBD5E1] text-[#334155]'
                            }`}
                          >
                            <option value="INHERIT">Inherit Plan ({planDefault ? 'Enabled' : 'Disabled'})</option>
                            <option value="FORCE_ENABLED">Force Enabled Override</option>
                            <option value="FORCE_DISABLED">Force Disabled Override</option>
                          </select>
                        </div>

                        {draft.mode !== 'INHERIT' && (
                          <div className="grid grid-cols-3 gap-2 pt-1">
                            <input
                              type="text"
                              value={draft.reason}
                              onChange={(e) =>
                                setOverrideDrafts((prev) => ({
                                  ...prev,
                                  [def.key]: { ...prev[def.key], reason: e.target.value },
                                }))
                              }
                              placeholder="Reason for override..."
                              className="col-span-2 border border-[#CBD5E1] rounded-[5px] px-2 py-1 text-[11px]"
                            />
                            <input
                              type="date"
                              value={draft.expiresAt}
                              onChange={(e) =>
                                setOverrideDrafts((prev) => ({
                                  ...prev,
                                  [def.key]: { ...prev[def.key], expiresAt: e.target.value },
                                }))
                              }
                              title="Optional override expiry date"
                              className="font-mono border border-[#CBD5E1] rounded-[5px] px-2 py-1 text-[11px]"
                            />
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </div>
              )}

              {/* Guarded Permanent Delete Danger Zone (strictly separated from Suspend) */}
              {drawerTab === 'LICENSING' && (
                <div className="border border-rose-300 bg-rose-50/60 rounded-[8px] p-4 space-y-3">
                  <div className="flex items-start gap-2.5">
                    <Trash2 className="w-4 h-4 text-rose-700 shrink-0 mt-0.5" />
                    <div>
                      <h3 className="text-[12px] font-bold text-rose-950">
                        Danger Zone — Permanent Store Deletion
                      </h3>
                      <p className="text-[11px] text-rose-900 mt-0.5 leading-relaxed">
                        Default action for non-payment is <strong>Suspend (Block Login)</strong> below, which preserves accounting history.
                        Permanent Delete irretrievably deletes <strong>{editingTenant.name}</strong> and all its vouchers, stock, and ledgers
                        (shared <code className="font-mono">auth.users</code> logins belonging to other stores are preserved) and writes{' '}
                        <code className="font-mono">STORE_PERMANENTLY_DELETED</code> to <code className="font-mono">audit_logs</code>.
                      </p>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <input
                      type="text"
                      value={deleteConfirmName}
                      onChange={(e) => setDeleteConfirmName(e.target.value)}
                      placeholder={`Type exact store name "${editingTenant.name}" to enable delete...`}
                      className="flex-1 min-w-[220px] h-10 bg-white border border-rose-300 rounded-[6px] px-3 text-xs text-[#0F172A] focus:outline-none focus:border-rose-600"
                    />
                    <button
                      type="button"
                      onClick={() => void handlePermanentDeleteStore()}
                      disabled={
                        isDeletingStore ||
                        deleteConfirmName.trim().toLowerCase() !== editingTenant.name.trim().toLowerCase()
                      }
                      className="h-10 px-4 bg-rose-700 hover:bg-rose-800 disabled:bg-rose-300 text-white font-semibold text-xs rounded-[6px] inline-flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
                    >
                      {isDeletingStore ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Trash2 className="w-3.5 h-3.5" />}
                      <span>{isDeletingStore ? 'Deleting...' : 'Permanent Delete Store'}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="px-5 py-3 border-t border-[#E2E8F0] bg-[#F8FAFC] space-y-3">
              {/* Explicit Confirmation-Gated Lifecycle Kill-Switches (Zero Hard-Delete) */}
              {pendingKillSwitch ? (
                <div className="bg-rose-50 border border-rose-300 rounded-[6px] p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-[11px] font-bold text-rose-900">
                      Confirm Action: {pendingKillSwitch.label} ({pendingKillSwitch.status})
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setPendingKillSwitch(null);
                        setKillSwitchReason('');
                      }}
                      className="text-[11px] text-rose-700 hover:underline cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      value={killSwitchReason}
                      onChange={(e) => setKillSwitchReason(e.target.value)}
                      placeholder="Mandatory audit reason (logged to tamper-proof audit_logs)..."
                      className="flex-1 bg-white border border-rose-300 rounded-[5px] px-2.5 py-1.5 text-xs text-[#0F172A]"
                    />
                    <button
                      type="button"
                      onClick={handleExecuteKillSwitch}
                      disabled={isSavingLicense}
                      className="px-3 py-1.5 bg-rose-700 hover:bg-rose-800 text-white font-semibold text-xs rounded-[5px] cursor-pointer disabled:opacity-50"
                    >
                      Confirm &amp; Execute
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => setPendingKillSwitch({ status: 'RESTRICTED', label: 'Restrict (Read-Only + Exports)' })}
                      className="px-2.5 py-1 rounded-[5px] bg-orange-50 hover:bg-orange-100 border border-orange-300 text-orange-900 font-semibold text-[11px] cursor-pointer"
                    >
                      Restrict (Read-Only + Exports)
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingKillSwitch({ status: 'SUSPENDED', label: 'Suspend (Block Login)' })}
                      className="px-2.5 py-1 rounded-[5px] bg-rose-50 hover:bg-rose-100 border border-rose-300 text-rose-800 font-semibold text-[11px] cursor-pointer"
                    >
                      Suspend (Block Login)
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingKillSwitch({ status: 'ACTIVE', label: 'Reactivate' })}
                      className="px-2.5 py-1 rounded-[5px] bg-emerald-50 hover:bg-emerald-100 border border-emerald-300 text-emerald-800 font-semibold text-[11px] cursor-pointer"
                    >
                      Reactivate
                    </button>
                    <button
                      type="button"
                      onClick={() => setPendingKillSwitch({ status: 'REVOKED', label: 'Revoke (Archive)' })}
                      className="px-2.5 py-1 rounded-[5px] bg-slate-900 hover:bg-slate-800 text-white font-semibold text-[11px] cursor-pointer"
                    >
                      Revoke (Archive)
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setPendingKillSwitch(null);
                        setEditingTenant(null);
                      }}
                      className="px-4 py-1.5 rounded-[6px] bg-white border border-[#CBD5E1] text-[#334155] font-semibold text-xs cursor-pointer"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      onClick={handleSaveLicensingAndEntitlements}
                      disabled={isSavingLicense}
                      className="px-5 py-1.5 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
                    >
                      {isSavingLicense ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                      <span>{isSavingLicense ? 'Saving...' : 'Save & Log Audit'}</span>
                    </button>
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* MODAL 3: START EXPIRING READ-ONLY SUPPORT SESSION */}
      {profileFeaturesModalStore && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-lg border border-[#E2E8F0] rounded-[8px] overflow-hidden shadow-xl">
            <div className="px-5 py-3.5 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between">
              <div>
                <h3 className="text-[14px] font-bold text-[#0F172A]">
                  Profile Features — {profileFeaturesModalStore.trade_name || profileFeaturesModalStore.name}
                </h3>
                <p className="text-[11px] text-[#64748B]">
                  All flags default to OFF for standard clients. Changes apply immediately on next sync.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setProfileFeaturesModalStore(null)}
                className="text-[#64748B] hover:text-[#0F172A] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3">
              {[
                {
                  key: 'enable_b2b_documents' as const,
                  title: 'B2B Documents Pack',
                  desc: 'Quotations, Proforma Invoices, Purchase Orders & Received Customer POs with 1-click Tax Invoice conversion.',
                },
                {
                  key: 'enable_advanced_tax_invoice' as const,
                  title: 'Advanced Tax Invoice',
                  desc: 'Bill To / Ship To, E-Way Bill No., Freight GST %, Bank Account Details, Default Terms & Stamp/Signature.',
                },
                {
                  key: 'enable_extended_pricing' as const,
                  title: 'Extended Pricing',
                  desc: 'Item Master List Price (₹) and line-wise Discount (% + ₹ amount) on Billing & A4 printouts.',
                },
                {
                  key: 'show_mrp_discount_in_items' as const,
                  title: 'Show MRP & Discount in Items',
                  desc: 'Display MRP (₹) and MRP Discount % columns and fields in Item Master.',
                },
              ].map((item) => {
                const checked = profileFeaturesDraft[item.key];
                return (
                  <label
                    key={item.key}
                    className="flex items-start justify-between gap-4 p-3 rounded-[6px] border border-[#E2E8F0] hover:bg-[#F8FAFC] cursor-pointer"
                  >
                    <div>
                      <div className="text-xs font-bold text-[#0F172A]">{item.title}</div>
                      <div className="text-[11px] text-[#64748B] mt-0.5 leading-snug">{item.desc}</div>
                    </div>
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) =>
                        setProfileFeaturesDraft((prev) => ({
                          ...prev,
                          [item.key]: e.target.checked,
                        }))
                      }
                      className="mt-0.5 h-4 w-4 accent-[#2563EB] cursor-pointer shrink-0"
                    />
                  </label>
                );
              })}
            </div>

            <div className="px-5 py-3 border-t border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setProfileFeaturesModalStore(null)}
                className="h-9 px-4 rounded-[6px] border border-[#CBD5E1] bg-white text-xs font-semibold text-[#475569] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isSavingProfileFeatures}
                onClick={async () => {
                  if (!supabase || !profileFeaturesModalStore) return;
                  setIsSavingProfileFeatures(true);
                  try {
                    const { error } = await supabase.rpc('admin_update_store_profile_config', {
                      p_store_id: profileFeaturesModalStore.id,
                      p_profile_config: profileFeaturesDraft,
                    });
                    if (error) throw error;
                    const savedCfg = normalizeProfileConfig(profileFeaturesDraft);
                    setTenants((prev) =>
                      prev.map((st) =>
                        st.id === profileFeaturesModalStore.id
                          ? { ...st, profile_config: savedCfg }
                          : st
                      )
                    );
                    showFlash(
                      `Updated Profile Features for ${profileFeaturesModalStore.trade_name || profileFeaturesModalStore.name}.`,
                      'success'
                    );
                    setProfileFeaturesModalStore(null);
                  } catch (err: any) {
                    showFlash(`Failed to save Profile Features: ${err?.message || 'Error'}`, 'error');
                  } finally {
                    setIsSavingProfileFeatures(false);
                  }
                }}
                className="h-9 px-4 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {isSavingProfileFeatures ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Save className="w-3.5 h-3.5" />
                )}
                <span>{isSavingProfileFeatures ? 'Saving...' : 'Save Features'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {supportTargetTenant && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmStartSupportSession}
            className="bg-white w-full max-w-md border border-[#E2E8F0] rounded-[8px] overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Eye className="w-4 h-4 text-amber-700" />
                <h3 className="text-[14px] font-bold text-[#0F172A]">Start Read-Only Support View</h3>
              </div>
              <button
                type="button"
                onClick={() => setSupportTargetTenant(null)}
                className="text-[#64748B] hover:text-[#0F172A] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div className="bg-amber-50 border border-amber-200 rounded-[6px] p-3 text-[11px] text-amber-950 leading-relaxed">
                Viewing <strong>{supportTargetTenant.trade_name || supportTargetTenant.name}</strong> in strict{' '}
                <strong>READ_ONLY</strong> mode. All writes, edits, voids, and deletes are blocked at the database layer,
                and this access is logged in the client&apos;s Audit Trail.
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[#334155] mb-1">
                  Support Reason (minimum 8 characters) *
                </label>
                <input
                  type="text"
                  required
                  minLength={8}
                  autoFocus
                  value={supportReason}
                  onChange={(e) => setSupportReason(e.target.value)}
                  placeholder="e.g. Ticket #412 — Verify GSTR-1 invoice HSN summary"
                  className="w-full h-10 border border-[#CBD5E1] bg-white rounded-[6px] px-3 text-xs text-[#0F172A]"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[#334155] mb-1">
                  Session Duration (Auto-Expires)
                </label>
                <div className="grid grid-cols-3 gap-2">
                  {([15, 30, 60] as const).map((mins) => (
                    <button
                      key={mins}
                      type="button"
                      onClick={() => setSupportDuration(mins)}
                      className={`h-10 rounded-[6px] border text-xs font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer ${
                        supportDuration === mins
                          ? 'bg-[#2563EB] border-[#2563EB] text-white'
                          : 'bg-white border-[#CBD5E1] text-[#334155] hover:bg-[#F8FAFC]'
                      }`}
                    >
                      <Clock className="w-3.5 h-3.5" />
                      <span>{mins}m</span>
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div className="px-5 py-3 border-t border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setSupportTargetTenant(null)}
                className="px-4 py-1.5 rounded-[6px] bg-white border border-[#CBD5E1] text-[#334155] font-semibold text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isStartingSupport || supportReason.trim().length < 8}
                className="px-4 py-1.5 rounded-[6px] bg-amber-600 hover:bg-amber-700 disabled:opacity-50 text-white font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                {isStartingSupport ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Eye className="w-3.5 h-3.5" />}
                <span>{isStartingSupport ? 'Starting Session...' : 'Enter Read-Only View'}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL 4: ONE-TIME IN-MEMORY CREDENTIALS READY SUMMARY */}
      {createdCredentials && (
        <div className="fixed inset-0 bg-slate-900/45 z-50 flex items-center justify-center p-4">
          <div className="bg-white w-full max-w-md border border-[#E2E8F0] rounded-[8px] shadow-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-[#E2E8F0] bg-[#ECFDF5] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-[#047857]" />
                <h3 className="text-[14px] font-bold text-[#0F172A]">Credentials Ready</h3>
              </div>
              <button
                type="button"
                onClick={() => setCreatedCredentials(null)}
                className="text-[#475569] hover:text-[#0F172A] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3 text-[13px]">
              <p className="text-[12px] text-[#475569] leading-relaxed">
                Copy and hand over these credentials now. For security, passwords are kept strictly in memory and never stored in plaintext.
              </p>

              <div className="bg-[#F8FAFC] border border-[#E2E8F0] rounded-[6px] p-3.5 space-y-2.5">
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">Company Name</div>
                  <div className="font-bold text-[#0F172A]">
                    {createdCredentials.companyName}
                    {createdCredentials.storeCode ? ` (${createdCredentials.storeCode})` : ''}
                  </div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">Login Username</div>
                  <div className="font-mono font-semibold text-[#0F172A] select-all">{createdCredentials.username || createdCredentials.email}</div>
                </div>
                <div>
                  <div className="text-[11px] font-semibold uppercase tracking-wide text-[#64748B]">Password</div>
                  <div className="font-mono font-semibold text-[#2563EB] select-all">{createdCredentials.password}</div>
                </div>
              </div>
            </div>

            <div className="px-5 py-3 border-t border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => void handleCopyCreatedCredentials()}
                className="h-10 px-4 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                {copiedCredentials ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                <span>{copiedCredentials ? 'Copied!' : 'Copy Login Details'}</span>
              </button>
              <button
                type="button"
                onClick={() => setCreatedCredentials(null)}
                className="h-10 px-4 rounded-[6px] bg-white border border-[#CBD5E1] text-[#334155] font-semibold text-xs cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}

      {/* MODAL 5: ROW-LEVEL SUSPEND / REVOKE / ACTIVATE CONFIRMATION */}
      {rowSuspendTarget && (
        <div className="fixed inset-0 bg-slate-900/45 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmRowStatusChange}
            className="bg-white w-full max-w-md border border-[#E2E8F0] rounded-[8px] shadow-xl overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Ban className="w-4 h-4 text-amber-700" />
                <h3 className="text-[14px] font-bold text-[#0F172A]">
                  {rowSuspendTarget.targetStatus === 'ACTIVE'
                    ? 'Reactivate Company Access'
                    : rowSuspendTarget.targetStatus === 'REVOKED'
                    ? 'Revoke Company Access'
                    : 'Suspend Company Access'}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setRowSuspendTarget(null)}
                className="text-[#64748B] hover:text-[#0F172A] cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3">
              <p className="text-[12px] text-[#334155] leading-relaxed">
                Transition <strong>{rowSuspendTarget.store.trade_name || rowSuspendTarget.store.name}</strong> to{' '}
                <strong className="font-mono">{rowSuspendTarget.targetStatus}</strong>. All existing invoices, ledgers, and masters remain safely preserved.
              </p>
              <div>
                <label className="block text-[11px] font-semibold text-[#334155] mb-1">
                  Audit Note (Optional)
                </label>
                <input
                  type="text"
                  autoFocus
                  value={rowSuspendReason}
                  onChange={(e) => setRowSuspendReason(e.target.value)}
                  placeholder="e.g. AMC overdue / Client request..."
                  className="w-full h-10 border border-[#CBD5E1] bg-white rounded-[6px] px-3 text-xs text-[#0F172A]"
                />
              </div>
            </div>

            <div className="px-5 py-3 border-t border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setRowSuspendTarget(null)}
                className="h-9 px-4 rounded-[6px] bg-white border border-[#CBD5E1] text-[#334155] font-semibold text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isUpdatingRowStatus}
                className={`h-9 px-4 rounded-[6px] font-semibold text-xs text-white inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-50 ${
                  rowSuspendTarget.targetStatus === 'ACTIVE'
                    ? 'bg-emerald-600 hover:bg-emerald-700'
                    : 'bg-amber-600 hover:bg-amber-700'
                }`}
              >
                {isUpdatingRowStatus && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Confirm {rowSuspendTarget.targetStatus}</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* MODAL 6: ROW-LEVEL PERMANENT DELETE CONFIRMATION */}
      {rowDeleteTarget && (
        <div className="fixed inset-0 bg-slate-900/45 z-50 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmRowDeleteStore}
            className="bg-white w-full max-w-md border border-rose-300 rounded-[8px] shadow-xl overflow-hidden"
          >
            <div className="px-5 py-3.5 border-b border-rose-200 bg-rose-50 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Trash2 className="w-4 h-4 text-rose-700" />
                <h3 className="text-[14px] font-bold text-rose-950">Permanently Delete Company</h3>
              </div>
              <button
                type="button"
                onClick={() => setRowDeleteTarget(null)}
                className="text-rose-700 hover:text-rose-950 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-3">
              <p className="text-[12px] text-rose-950 leading-relaxed">
                This will permanently purge <strong>{rowDeleteTarget.name}</strong> and all its invoices, items, parties, and ledgers, while writing <code className="font-mono">STORE_PERMANENTLY_DELETED</code> to <code className="font-mono">audit_logs</code>.
              </p>
              <div>
                <label className="block text-[11px] font-semibold text-[#334155] mb-1">
                  Type exact store name &quot;{rowDeleteTarget.name}&quot; to confirm:
                </label>
                <input
                  type="text"
                  autoFocus
                  required
                  value={rowDeleteConfirmName}
                  onChange={(e) => setRowDeleteConfirmName(e.target.value)}
                  placeholder={rowDeleteTarget.name}
                  className="w-full h-10 border border-rose-300 bg-white rounded-[6px] px-3 text-xs text-[#0F172A]"
                />
              </div>
            </div>

            <div className="px-5 py-3 border-t border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setRowDeleteTarget(null)}
                className="h-9 px-4 rounded-[6px] bg-white border border-[#CBD5E1] text-[#334155] font-semibold text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={
                  isDeletingRowStore ||
                  rowDeleteConfirmName.trim().toLowerCase() !== rowDeleteTarget.name.trim().toLowerCase()
                }
                className="h-9 px-4 rounded-[6px] bg-rose-700 hover:bg-rose-800 disabled:bg-rose-300 text-white font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer disabled:cursor-not-allowed"
              >
                {isDeletingRowStore && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Delete Permanently</span>
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

export default function SuperAdminPage() {
  return (
    <ModuleErrorBoundary moduleName="Super Admin Console">
      <SuperAdminConsoleContent />
    </ModuleErrorBoundary>
  );
}
