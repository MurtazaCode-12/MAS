export type LicenseStatus6 =
  | 'PENDING_ONBOARDING'
  | 'ACTIVE'
  | 'GRACE_PERIOD'
  | 'RESTRICTED'
  | 'SUSPENDED'
  | 'REVOKED';

export type PlanCode = 'STARTER' | 'STANDARD' | 'PRO' | 'ENTERPRISE';

export type BillingCycle = 'MONTHLY' | 'YEARLY' | 'NONE';

export type FeatureKey =
  | 'invoicing'
  | 'estimate_memo_mode'
  | 'inventory'
  | 'tally_export'
  | 'brs_import'
  | 'external_api'
  | 'thermal_printing'
  | 'gstin_lookup'
  | 'whatsapp_dispatch'
  | 'multi_godown';

export type ModularPermissionKey =
  | 'vouchers.create'
  | 'vouchers.edit'
  | 'vouchers.delete'
  | 'invoices.issue'
  | 'reports.view'
  | 'masters.manage'
  | 'exports.run';

export type PermissionsJson = Record<ModularPermissionKey, boolean>;

export type UserStoreRole =
  | 'OWNER'
  | 'COMPANY_ADMIN'
  | 'EMPLOYEE'
  | 'MANAGER'
  | 'CASHIER'
  | 'ACCOUNTANT';

export interface StoreEntitlementOverride {
  id?: string;
  store_id: string;
  feature_key: FeatureKey;
  is_enabled: boolean;
  expires_at?: string | null;
  reason?: string | null;
  updated_by?: string | null;
  updated_at?: string;
}

export const ALL_TRUE_PERMISSIONS: PermissionsJson = {
  'vouchers.create': true,
  'vouchers.edit': true,
  'vouchers.delete': true,
  'invoices.issue': true,
  'reports.view': true,
  'masters.manage': true,
  'exports.run': true,
};

export const MODULAR_PERMISSION_DEFS: {
  key: ModularPermissionKey;
  label: string;
  desc: string;
}[] = [
  { key: 'vouchers.create', label: 'Create Vouchers', desc: 'Create sales bills, estimate memos, purchases & payments' },
  { key: 'vouchers.edit', label: 'Edit Vouchers', desc: 'Modify existing drafts, bills & ledger entries' },
  { key: 'vouchers.delete', label: 'Delete / Void', desc: 'Void estimate memos & delete draft entries' },
  { key: 'invoices.issue', label: 'Issue Tax Invoices', desc: 'Issue statutory GST Tax Invoices & print counter bills' },
  { key: 'reports.view', label: 'View Reports', desc: 'Access P&L, Balance Sheet, Trial Balance & GST registers' },
  { key: 'masters.manage', label: 'Manage Masters', desc: 'Edit products, stock, parties, warehouses & rates' },
  { key: 'exports.run', label: 'Run Exports', desc: 'Download Tally XML, GSTR JSON/CSV & Excel backups' },
];

export const FEATURE_ENTITLEMENT_DEFS: {
  key: FeatureKey;
  label: string;
  desc: string;
  plansIncluded: PlanCode[];
}[] = [
  {
    key: 'invoicing',
    label: 'Tax Invoicing & Billing (F2)',
    desc: 'GST Tax Invoice creation, counter billing & bill register',
    plansIncluded: ['STARTER', 'STANDARD', 'PRO', 'ENTERPRISE'],
  },
  {
    key: 'estimate_memo_mode',
    label: 'Estimate Memo Mode (Shift+F8)',
    desc: 'Internal non-GST Estimate Memo creation & dispatch counter',
    plansIncluded: ['STARTER', 'STANDARD', 'PRO', 'ENTERPRISE'],
  },
  {
    key: 'inventory',
    label: 'Inventory & Stock Matrix',
    desc: 'Stock tracking, Item Matrix, opening/current stock & low-stock alerts',
    plansIncluded: ['STARTER', 'STANDARD', 'PRO', 'ENTERPRISE'],
  },
  {
    key: 'tally_export',
    label: 'Tally XML Export',
    desc: 'Daybook, Masters & Voucher XML export for TallyPrime',
    plansIncluded: ['STANDARD', 'PRO', 'ENTERPRISE'],
  },
  {
    key: 'brs_import',
    label: 'Bank Reconciliation (BRS)',
    desc: 'Bank statement CSV/XLSX import & voucher matching',
    plansIncluded: ['STANDARD', 'PRO', 'ENTERPRISE'],
  },
  {
    key: 'external_api',
    label: 'Open API Keys & Webhooks',
    desc: 'Hashed external API keys & HMAC-SHA256 signed order webhooks',
    plansIncluded: ['STANDARD', 'PRO', 'ENTERPRISE'],
  },
  {
    key: 'thermal_printing',
    label: 'Thermal & ESC/POS Printing',
    desc: '58mm / 80mm thermal slip printing & Tauri native ESC/POS spooler',
    plansIncluded: ['STARTER', 'STANDARD', 'PRO', 'ENTERPRISE'],
  },
  {
    key: 'gstin_lookup',
    label: 'GSTIN Auto-Fill Lookup',
    desc: 'One-click taxpayer fetch from GST portal via Edge Function',
    plansIncluded: ['STARTER', 'STANDARD', 'PRO', 'ENTERPRISE'],
  },
  {
    key: 'whatsapp_dispatch',
    label: 'WhatsApp Invoice Dispatch',
    desc: 'One-click PDF/link share & overdue payment reminders',
    plansIncluded: ['STANDARD', 'PRO', 'ENTERPRISE'],
  },
  {
    key: 'multi_godown',
    label: 'Multi-Godown Inventory',
    desc: 'Multiple warehouses, inter-godown transfers & location stock',
    plansIncluded: ['PRO', 'ENTERPRISE'],
  },
];

export type RoleTemplateKey =
  | 'COMPANY_ADMIN'
  | 'ACCOUNTANT'
  | 'BILLING_STAFF'
  | 'VIEWER'
  | 'BILLING_COUNTER'
  | 'SALES_FIELD';

export const ROLE_TEMPLATES: Record<
  RoleTemplateKey,
  {
    label: string;
    staffRole: 'OWNER' | 'ACCOUNTANT' | 'COUNTER_STAFF' | 'CUSTOM';
    membershipRole: UserStoreRole;
    description: string;
    permissions: PermissionsJson;
  }
> = {
  COMPANY_ADMIN: {
    label: 'Company Admin',
    staffRole: 'OWNER',
    membershipRole: 'COMPANY_ADMIN',
    description: 'Full access across billing, masters, reports, exports & team management.',
    permissions: { ...ALL_TRUE_PERMISSIONS },
  },
  ACCOUNTANT: {
    label: 'Accountant',
    staffRole: 'ACCOUNTANT',
    membershipRole: 'ACCOUNTANT',
    description: 'Full accounting, GST invoicing, masters & exports without voucher deletion.',
    permissions: {
      'vouchers.create': true,
      'vouchers.edit': true,
      'vouchers.delete': false,
      'invoices.issue': true,
      'reports.view': true,
      'masters.manage': true,
      'exports.run': true,
    },
  },
  BILLING_STAFF: {
    label: 'Billing Staff',
    staffRole: 'COUNTER_STAFF',
    membershipRole: 'CASHIER',
    description: 'Counter POS billing & Tax Invoice issuance only; financial reports hidden.',
    permissions: {
      'vouchers.create': true,
      'vouchers.edit': false,
      'vouchers.delete': false,
      'invoices.issue': true,
      'reports.view': false,
      'masters.manage': false,
      'exports.run': false,
    },
  },
  VIEWER: {
    label: 'Viewer',
    staffRole: 'CUSTOM',
    membershipRole: 'EMPLOYEE',
    description: 'Read-only access to reports and ledgers; cannot create, edit, delete, or export.',
    permissions: {
      'vouchers.create': false,
      'vouchers.edit': false,
      'vouchers.delete': false,
      'invoices.issue': false,
      'reports.view': true,
      'masters.manage': false,
      'exports.run': false,
    },
  },
  BILLING_COUNTER: {
    label: 'Billing Counter Staff',
    staffRole: 'COUNTER_STAFF',
    membershipRole: 'CASHIER',
    description: 'Counter POS billing & Tax Invoice issuance only; financial reports hidden.',
    permissions: {
      'vouchers.create': true,
      'vouchers.edit': false,
      'vouchers.delete': false,
      'invoices.issue': true,
      'reports.view': false,
      'masters.manage': false,
      'exports.run': false,
    },
  },
  SALES_FIELD: {
    label: 'Sales / Field Staff',
    staffRole: 'CUSTOM',
    membershipRole: 'EMPLOYEE',
    description: 'Field order / Estimate Memo creation only; no invoice issue, masters, or reports.',
    permissions: {
      'vouchers.create': true,
      'vouchers.edit': false,
      'vouchers.delete': false,
      'invoices.issue': false,
      'reports.view': false,
      'masters.manage': false,
      'exports.run': false,
    },
  },
};

export function normalizePermissionsJson(
  raw: Partial<Record<string, unknown>> | null | undefined,
  fallbackRole?: string | null
): PermissionsJson {
  const roleUpper = (fallbackRole || '').toUpperCase();
  const base: PermissionsJson =
    roleUpper === 'OWNER' || roleUpper === 'COMPANY_ADMIN' || roleUpper === 'SUPER_ADMIN'
      ? { ...ALL_TRUE_PERMISSIONS }
      : roleUpper === 'ACCOUNTANT' || roleUpper === 'MANAGER'
      ? { ...ROLE_TEMPLATES.ACCOUNTANT.permissions }
      : { ...ROLE_TEMPLATES.BILLING_COUNTER.permissions };

  if (!raw || typeof raw !== 'object') {
    return base;
  }

  return {
    'vouchers.create': typeof raw['vouchers.create'] === 'boolean' ? raw['vouchers.create'] : base['vouchers.create'],
    'vouchers.edit': typeof raw['vouchers.edit'] === 'boolean' ? raw['vouchers.edit'] : base['vouchers.edit'],
    'vouchers.delete': typeof raw['vouchers.delete'] === 'boolean' ? raw['vouchers.delete'] : base['vouchers.delete'],
    'invoices.issue': typeof raw['invoices.issue'] === 'boolean' ? raw['invoices.issue'] : base['invoices.issue'],
    'reports.view': typeof raw['reports.view'] === 'boolean' ? raw['reports.view'] : base['reports.view'],
    'masters.manage': typeof raw['masters.manage'] === 'boolean' ? raw['masters.manage'] : base['masters.manage'],
    'exports.run': typeof raw['exports.run'] === 'boolean' ? raw['exports.run'] : base['exports.run'],
  };
}

export function planDefaultFeatureEnabled(
  planCode: string | null | undefined,
  featureKey: FeatureKey
): boolean {
  const plan = (planCode || 'STANDARD').toUpperCase();
  if (plan === 'ENTERPRISE' || plan === 'PRO') return true;
  if (plan === 'STANDARD') {
    return (
      featureKey === 'invoicing' ||
      featureKey === 'estimate_memo_mode' ||
      featureKey === 'inventory' ||
      featureKey === 'tally_export' ||
      featureKey === 'brs_import' ||
      featureKey === 'external_api' ||
      featureKey === 'thermal_printing' ||
      featureKey === 'gstin_lookup' ||
      featureKey === 'whatsapp_dispatch'
    );
  }
  if (plan === 'STARTER') {
    return (
      featureKey === 'invoicing' ||
      featureKey === 'estimate_memo_mode' ||
      featureKey === 'inventory' ||
      featureKey === 'thermal_printing' ||
      featureKey === 'gstin_lookup'
    );
  }
  return true;
}

export async function extractEdgeFunctionError(
  error: any,
  data: any,
  fallback = 'Edge Function request failed.'
): Promise<string> {
  if (data && typeof data === 'object' && typeof data.error === 'string' && data.error.trim()) {
    return data.error.trim();
  }
  if (error?.context && typeof error.context.json === 'function') {
    try {
      const parsed = await error.context.json();
      if (parsed && typeof parsed.error === 'string' && parsed.error.trim()) {
        return parsed.error.trim();
      }
    } catch {
      // ignore body parse failure
    }
  }
  if (error && typeof error.message === 'string' && error.message.trim()) {
    return error.message.trim();
  }
  return fallback;
}

export function evaluateEffectiveFeature(params: {
  planCode?: string | null;
  featureKey: FeatureKey;
  overrides?: StoreEntitlementOverride[] | null;
  enabledModules?: Record<string, boolean> | null;
  nowMs?: number;
}): { enabled: boolean; source: 'OVERRIDE' | 'MODULE_TOGGLE' | 'PLAN_DEFAULT'; expiresAt?: string | null; reason?: string | null } {
  const now = params.nowMs ?? Date.now();
  const overrides = Array.isArray(params.overrides) ? params.overrides : [];
  const activeOverride = overrides.find(
    (o) =>
      o.feature_key === params.featureKey &&
      (!o.expires_at || Date.parse(o.expires_at) > now)
  );

  if (activeOverride) {
    return {
      enabled: Boolean(activeOverride.is_enabled),
      source: 'OVERRIDE',
      expiresAt: activeOverride.expires_at || null,
      reason: activeOverride.reason || null,
    };
  }

  if (params.featureKey === 'estimate_memo_mode' && params.enabledModules?.estimate_memos === false) {
    return { enabled: false, source: 'MODULE_TOGGLE' };
  }
  if (params.featureKey === 'multi_godown' && params.enabledModules?.inventory_godowns === false) {
    return { enabled: false, source: 'MODULE_TOGGLE' };
  }

  return {
    enabled: planDefaultFeatureEnabled(params.planCode, params.featureKey),
    source: 'PLAN_DEFAULT',
  };
}

export interface EvaluatedLifecycleState {
  effectiveStatus: LicenseStatus6;
  isPendingOnboarding: boolean;
  isGracePeriod: boolean;
  isRestricted: boolean;
  isLocked: boolean;
  lockReason: string | null;
  graceDaysRemaining: number | null;
  expiryDaysRemaining: number | null;
}

export function evaluateLifecycleState(
  store: {
    license_status?: string | null;
    license_type?: string | null;
    subscription_expires_at?: string | null;
    grace_until?: string | null;
    license_expires_at?: string | null;
  } | null | undefined,
  nowMs?: number
): EvaluatedLifecycleState {
  if (!store) {
    return {
      effectiveStatus: 'ACTIVE',
      isPendingOnboarding: false,
      isGracePeriod: false,
      isRestricted: false,
      isLocked: false,
      lockReason: null,
      graceDaysRemaining: null,
      expiryDaysRemaining: null,
    };
  }

  const now = nowMs ?? Date.now();
  let effective = ((store.license_status || 'ACTIVE').toUpperCase() as LicenseStatus6);
  const legacyType = (store.license_type || 'ACTIVE_PERPETUAL').toUpperCase();

  if (legacyType === 'SUSPENDED') {
    effective = 'SUSPENDED';
  } else if (legacyType === 'EXPIRED' && effective === 'ACTIVE') {
    effective = 'RESTRICTED';
  }

  const subExpMs = store.subscription_expires_at ? Date.parse(store.subscription_expires_at) : null;
  const legacyExpMs =
    legacyType !== 'ACTIVE_PERPETUAL' && store.license_expires_at
      ? Date.parse(store.license_expires_at)
      : null;
  const graceUntilMs = store.grace_until ? Date.parse(store.grace_until) : null;
  const msPerDay = 86_400_000;

  let lockReason: string | null = null;

  if (effective === 'SUSPENDED') {
    lockReason = 'This workspace subscription has been suspended. Please contact MCodes Support to restore access.';
  } else if (effective === 'REVOKED') {
    lockReason = 'This workspace license has been revoked. Please contact MCodes Support for assistance.';
  } else if (effective === 'GRACE_PERIOD') {
    if (graceUntilMs !== null && Number.isFinite(graceUntilMs) && now > graceUntilMs) {
      effective = 'SUSPENDED';
      lockReason = 'Renewal grace period has expired. Please renew your AMC/subscription with MCodes Support.';
    }
  } else if (effective === 'ACTIVE') {
    const activeExpiryMs = subExpMs ?? legacyExpMs;
    if (activeExpiryMs !== null && Number.isFinite(activeExpiryMs) && now > activeExpiryMs) {
      if (graceUntilMs !== null && Number.isFinite(graceUntilMs) && now <= graceUntilMs) {
        effective = 'GRACE_PERIOD';
      } else {
        effective = 'SUSPENDED';
        lockReason = 'Your subscription term has ended. Please renew with MCodes Support to continue.';
      }
    }
  }

  const graceDaysRemaining =
    graceUntilMs !== null && Number.isFinite(graceUntilMs)
      ? Math.max(0, Math.ceil((graceUntilMs - now) / msPerDay))
      : null;

  const targetExpMs = subExpMs ?? legacyExpMs;
  const expiryDaysRemaining =
    targetExpMs !== null && Number.isFinite(targetExpMs)
      ? Math.ceil((targetExpMs - now) / msPerDay)
      : null;

  return {
    effectiveStatus: effective,
    isPendingOnboarding: effective === 'PENDING_ONBOARDING',
    isGracePeriod: effective === 'GRACE_PERIOD',
    isRestricted: effective === 'RESTRICTED',
    isLocked: effective === 'SUSPENDED' || effective === 'REVOKED',
    lockReason,
    graceDaysRemaining,
    expiryDaysRemaining,
  };
}
