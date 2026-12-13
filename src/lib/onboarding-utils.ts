export interface OnboardingMembershipRow {
  store_id?: string | null;
  role?: string | null;
  is_active?: boolean | null;
  member_status?: string | null;
}

export interface OnboardingStoreRow {
  id: string;
  name?: string | null;
  legal_name?: string | null;
  trade_name?: string | null;
  gstin?: string | null;
  state_code?: string | null;
  state?: string | null;
  city?: string | null;
  full_address?: string | null;
  address_line1?: string | null;
  pincode?: string | null;
  license_status?: string | null;
  onboarding_completed?: boolean | null;
  track_stock?: boolean | null;
}

export type OnboardingStoreResolution =
  | {
      status: 'READY';
      storeId: string;
      role: string;
      store: OnboardingStoreRow | null;
    }
  | {
      status: 'STAFF_ONLY';
      storeId: string;
      role: string;
      store: OnboardingStoreRow | null;
    }
  | {
      status: 'NEEDS_PROVISION';
      storeId: '';
      role: null;
      store: null;
    };

const ADMIN_ONBOARDING_ROLES = new Set(['OWNER', 'COMPANY_ADMIN', 'ADMIN']);

export function normalizeMembershipRole(role?: string | null): string {
  return String(role ?? '').trim().toUpperCase();
}

export function isAdminOnboardingRole(role?: string | null): boolean {
  return ADMIN_ONBOARDING_ROLES.has(normalizeMembershipRole(role));
}

/**
 * Resolves the authoritative onboarding target store strictly from active server
 * `user_stores` memberships, ignoring unverified client fallback/mock store IDs.
 */
export function pickOnboardingTargetStore(params: {
  memberships: OnboardingMembershipRow[];
  stores: OnboardingStoreRow[];
  preferredStoreId?: string | null;
}): OnboardingStoreResolution {
  const activeMemberships = (params.memberships || []).filter((m) => {
    if (!m?.store_id) return false;
    if (m.is_active === false) return false;
    const memberStatus = String(m.member_status || 'ACTIVE').trim().toUpperCase();
    return memberStatus === 'ACTIVE';
  });

  if (activeMemberships.length === 0) {
    return {
      status: 'NEEDS_PROVISION',
      storeId: '',
      role: null,
      store: null,
    };
  }

  const storesById = new Map<string, OnboardingStoreRow>();
  for (const s of params.stores || []) {
    if (s?.id) storesById.set(s.id, s);
  }

  const adminMemberships = activeMemberships.filter((m) => isAdminOnboardingRole(m.role));
  if (adminMemberships.length === 0) {
    const firstStaff = activeMemberships[0];
    return {
      status: 'STAFF_ONLY',
      storeId: String(firstStaff.store_id),
      role: normalizeMembershipRole(firstStaff.role) || 'EMPLOYEE',
      store: storesById.get(String(firstStaff.store_id)) ?? null,
    };
  }

  const preferredId = String(params.preferredStoreId || '').trim();
  const pendingAdmin = adminMemberships.find((m) => {
    const store = storesById.get(String(m.store_id));
    if (!store) return false;
    return (
      String(store.license_status || '').toUpperCase() === 'PENDING_ONBOARDING' ||
      store.onboarding_completed === false
    );
  });

  const preferredAdmin = preferredId
    ? adminMemberships.find((m) => String(m.store_id) === preferredId)
    : undefined;

  const chosen = pendingAdmin || preferredAdmin || adminMemberships[0];
  const chosenStoreId = String(chosen.store_id);

  return {
    status: 'READY',
    storeId: chosenStoreId,
    role: normalizeMembershipRole(chosen.role),
    store: storesById.get(chosenStoreId) ?? null,
  };
}
