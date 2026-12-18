'use client';

import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useAuth } from '@/context/AuthContext';
import {
  ALL_TRUE_PERMISSIONS,
  ModularPermissionKey,
  normalizePermissionsJson,
  PermissionsJson,
  UserStoreRole,
} from '@/lib/rbac';

export type StaffRoleType = 'OWNER' | 'ACCOUNTANT' | 'COUNTER_STAFF' | 'WAREHOUSE_DISPATCH' | 'CUSTOM';

export interface StaffPermissions {
  can_create_bills: boolean;
  can_override_rates: boolean;
  can_override_credit_lock: boolean;
  can_log_payments: boolean;
  allowed_payment_modes: ('CASH' | 'UPI' | 'CREDIT' | 'BANK_TRANSFER')[];
  can_void_estimate_memo: boolean;
  can_view_all_bills: boolean;
  can_view_financial_reports: boolean;
  can_manage_stock: boolean;
  can_manage_staff: boolean;
}

export interface StaffMember {
  id: string;
  store_id: string;
  name: string;
  username: string;
  email?: string;
  phone?: string;
  pin_code?: string;
  role: StaffRoleType;
  custom_permissions: StaffPermissions;
  is_active: boolean;
}

export const ROLE_PRESETS: Record<StaffRoleType, StaffPermissions> = {
  OWNER: {
    can_create_bills: true,
    can_override_rates: true,
    can_override_credit_lock: true,
    can_log_payments: true,
    allowed_payment_modes: ['CASH', 'UPI', 'CREDIT', 'BANK_TRANSFER'],
    can_void_estimate_memo: true,
    can_view_all_bills: true,
    can_view_financial_reports: true,
    can_manage_stock: true,
    can_manage_staff: true,
  },
  ACCOUNTANT: {
    can_create_bills: true,
    can_override_rates: true,
    can_override_credit_lock: false, // Requires Owner PIN
    can_log_payments: true,
    allowed_payment_modes: ['CASH', 'UPI', 'CREDIT', 'BANK_TRANSFER'],
    can_void_estimate_memo: false, // Requires Owner PIN
    can_view_all_bills: true,
    can_view_financial_reports: true,
    can_manage_stock: true,
    can_manage_staff: false,
  },
  COUNTER_STAFF: {
    can_create_bills: true,
    can_override_rates: false, // Requires Owner PIN
    can_override_credit_lock: false, // Strictly blocked or Requires Owner PIN
    can_log_payments: true,
    allowed_payment_modes: ['CASH', 'UPI'], // Bank / Cheque blocked
    can_void_estimate_memo: false, // Strictly blocked
    can_view_all_bills: false, // Own bills only
    can_view_financial_reports: false, // P&L / BS / GST blocked
    can_manage_stock: false, // View only
    can_manage_staff: false,
  },
  WAREHOUSE_DISPATCH: {
    can_create_bills: false,
    can_override_rates: false,
    can_override_credit_lock: false,
    can_log_payments: false,
    allowed_payment_modes: [],
    can_void_estimate_memo: false,
    can_view_all_bills: false,
    can_view_financial_reports: false,
    can_manage_stock: true, // Stock inward, transfers, packing slips
    can_manage_staff: false,
  },
  CUSTOM: {
    can_create_bills: true,
    can_override_rates: false,
    can_override_credit_lock: false,
    can_log_payments: true,
    allowed_payment_modes: ['CASH', 'UPI'],
    can_void_estimate_memo: false,
    can_view_all_bills: false,
    can_view_financial_reports: false,
    can_manage_stock: false,
    can_manage_staff: false,
  },
};

export const INITIAL_DEFAULT_STAFF: StaffMember = {
  id: 'staff-owner-001',
  store_id: 'a0000000-0000-0000-0000-000000000001',
  name: 'Store Owner',
  username: 'owner',
  role: 'OWNER',
  custom_permissions: { ...ROLE_PRESETS.OWNER },
  is_active: true,
};

export interface PinVerificationResult {
  success: boolean;
  code?: 'PIN_NOT_CONFIGURED' | 'PIN_LOCKED' | 'INVALID_PIN';
  message?: string;
  attempts_remaining?: number;
  minutes_remaining?: number;
}

interface StaffRoleContextType {
  activeStaff: StaffMember;
  staffMembers: StaffMember[];
  isLoading: boolean;
  membershipRole: UserStoreRole | null;
  memberStatus: 'ACTIVE' | 'SUSPENDED' | 'INVITED';
  permissionsJson: PermissionsJson;
  isCompanyAdmin: boolean;
  hasModularPermission: (permKey: ModularPermissionKey) => boolean;
  hasPermission: (permKey: keyof StaffPermissions) => boolean;
  canUsePaymentMode: (mode: 'CASH' | 'UPI' | 'CREDIT' | 'BANK_TRANSFER') => boolean;
  switchActiveStaff: (staffId: string) => void;
  verifyApprovalPin: (pin: string, actionType?: string, refId?: string) => Promise<PinVerificationResult>;
  verifyOwnerPin: (pin: string) => Promise<boolean>;
  setApprovalPin: (pin: string) => Promise<{ success: boolean; message: string }>;
  getApprovalPinStatus: () => Promise<{ is_pin_configured: boolean; is_locked: boolean; minutes_remaining: number }>;
  refreshStaffList: () => Promise<void>;
}

const StaffRoleContext = createContext<StaffRoleContextType | null>(null);

export function StaffRoleProvider({ children }: { children: React.ReactNode }) {
  const { activeStore, isLoading: isTenantLoading } = useTenantConfig();
  const { user, session, isAuthInitialized, isSuperAdmin } = useAuth();
  const [activeStaff, setActiveStaff] = useState<StaffMember>(INITIAL_DEFAULT_STAFF);
  const [staffMembers, setStaffMembers] = useState<StaffMember[]>([INITIAL_DEFAULT_STAFF]);
  const [membershipRole, setMembershipRole] = useState<UserStoreRole | null>('OWNER');
  const [memberStatus, setMemberStatus] = useState<'ACTIVE' | 'SUSPENDED' | 'INVITED'>('ACTIVE');
  const [rawPermissionsJson, setRawPermissionsJson] = useState<PermissionsJson>({ ...ALL_TRUE_PERMISSIONS });
  const [isLoading, setIsLoading] = useState(true);

  const refreshStaffList = useCallback(async () => {
    if (!activeStore?.id) return;
    if (!isAuthInitialized || isTenantLoading || !user?.id || (isSupabaseConfigured() && !session?.access_token)) {
      const fallbackOwner: StaffMember = {
        ...INITIAL_DEFAULT_STAFF,
        store_id: activeStore.id,
        name: activeStore.owner_name || 'Store Owner',
      };
      setStaffMembers([fallbackOwner]);
      setActiveStaff(fallbackOwner);
      setMembershipRole('OWNER');
      setMemberStatus('ACTIVE');
      setRawPermissionsJson({ ...ALL_TRUE_PERMISSIONS });
      setIsLoading(false);
      return;
    }
    setIsLoading(true);

    try {
      if (isSupabaseConfigured() && supabase) {
        // 1. Fetch authenticated user's user_stores RBAC membership for active store
        if (user?.id) {
          const { data: memberRow, error: memberErr } = await supabase
            .from('user_stores')
            .select('role, is_active, member_status, permissions_json')
            .eq('store_id', activeStore.id)
            .eq('user_id', user.id)
            .maybeSingle();

          if (!memberErr && memberRow) {
            const mRole = ((memberRow.role || 'EMPLOYEE').toUpperCase() as UserStoreRole);
            const mStatus = ((memberRow.member_status || (memberRow.is_active ? 'ACTIVE' : 'SUSPENDED')).toUpperCase() as 'ACTIVE' | 'SUSPENDED' | 'INVITED');
            setMembershipRole(mRole);
            setMemberStatus(mStatus);
            setRawPermissionsJson(normalizePermissionsJson(memberRow.permissions_json, mRole));
          } else if (isSuperAdmin) {
            setMembershipRole('OWNER');
            setMemberStatus('ACTIVE');
            setRawPermissionsJson({ ...ALL_TRUE_PERMISSIONS });
          }
        }

        // 2. Fetch store staff list (used for counter attribution & team roster)
        let { data, error } = await supabase
          .from('staff_members')
          .select('*')
          .eq('store_id', activeStore.id)
          .eq('is_active', true)
          .is('deleted_at', null)
          .order('role');

        if (error && (error.code === '42703' || `${error.message || ''}`.toLowerCase().includes('deleted_at'))) {
          const fallbackRes = await supabase
            .from('staff_members')
            .select('*')
            .eq('store_id', activeStore.id)
            .eq('is_active', true)
            .order('role');
          data = fallbackRes.data;
          error = fallbackRes.error;
        }

        if (!error && data && data.length > 0) {
          const mapped: StaffMember[] = data.map((row: any) => {
            const roleKey = (row.role || 'COUNTER_STAFF') as StaffRoleType;
            const preset = ROLE_PRESETS[roleKey] || ROLE_PRESETS.COUNTER_STAFF;
            const perms = { ...preset, ...(row.custom_permissions || {}) };
            return {
              id: row.id,
              store_id: row.store_id,
              name: row.name,
              username: row.username,
              email: row.email,
              phone: row.phone,
              pin_code: row.pin_code || undefined,
              role: roleKey,
              custom_permissions: perms,
              is_active: row.is_active,
            };
          });

          setStaffMembers(mapped);

          // Restore previously chosen staff from localStorage or match current user email / Owner
          const savedStaffId = typeof window !== 'undefined' ? localStorage.getItem(`mas_staff_${activeStore.id}`) : null;
          const byEmail = user?.email ? mapped.find((s) => (s.email || '').toLowerCase() === user.email?.toLowerCase()) : null;
          const found = byEmail || mapped.find((s) => s.id === savedStaffId) || mapped[0];
          setActiveStaff(found);
          setIsLoading(false);
          return;
        }
      }

      // Default mock fallback
      const fallbackOwner: StaffMember = {
        ...INITIAL_DEFAULT_STAFF,
        store_id: activeStore.id,
        name: activeStore.owner_name || 'Store Owner',
      };
      setStaffMembers([fallbackOwner]);
      setActiveStaff(fallbackOwner);
      setMembershipRole('OWNER');
      setMemberStatus('ACTIVE');
      setRawPermissionsJson({ ...ALL_TRUE_PERMISSIONS });
    } catch (err) {
      console.warn('Could not load staff list:', err);
    } finally {
      setIsLoading(false);
    }
  }, [activeStore?.id, activeStore?.owner_name, user?.id, user?.email, session?.access_token, isAuthInitialized, isTenantLoading, isSuperAdmin]);

  useEffect(() => {
    refreshStaffList();
  }, [refreshStaffList]);

  const isCompanyAdmin = useMemo(() => {
    if (isSuperAdmin) return true;
    return membershipRole === 'OWNER' || membershipRole === 'COMPANY_ADMIN';
  }, [isSuperAdmin, membershipRole]);

  const permissionsJson = useMemo<PermissionsJson>(() => {
    if (isCompanyAdmin) return { ...ALL_TRUE_PERMISSIONS };
    return rawPermissionsJson;
  }, [isCompanyAdmin, rawPermissionsJson]);

  const hasModularPermission = useCallback(
    (permKey: ModularPermissionKey): boolean => {
      if (isCompanyAdmin) return true;
      if (memberStatus !== 'ACTIVE') return false;
      return Boolean(permissionsJson[permKey]);
    },
    [isCompanyAdmin, memberStatus, permissionsJson]
  );

  const switchActiveStaff = (staffId: string) => {
    const target = staffMembers.find((s) => s.id === staffId);
    if (!target) return;
    setActiveStaff(target);
    if (typeof window !== 'undefined' && activeStore?.id) {
      localStorage.setItem(`mas_staff_${activeStore.id}`, target.id);
      window.dispatchEvent(new CustomEvent('mas-staff-changed', { detail: { staffId: target.id } }));
    }
  };

  const hasPermission = useCallback(
    (permKey: keyof StaffPermissions): boolean => {
      if (!activeStaff) return false;
      // Enforce authenticated user's modular permissions first if not an Admin
      if (!isCompanyAdmin && memberStatus !== 'ACTIVE') return false;
      if (!isCompanyAdmin) {
        if (permKey === 'can_manage_staff') return false;
        if (permKey === 'can_view_financial_reports' && !permissionsJson['reports.view']) return false;
        if (permKey === 'can_create_bills' && !permissionsJson['vouchers.create']) return false;
        if (permKey === 'can_void_estimate_memo' && !permissionsJson['vouchers.delete']) return false;
        if (permKey === 'can_manage_stock' && !permissionsJson['masters.manage']) return false;
        if (permKey === 'can_log_payments' && !permissionsJson['vouchers.create'] && !permissionsJson['vouchers.edit']) return false;
        if (permKey === 'can_override_rates' && !permissionsJson['vouchers.edit']) return false;
        // Modular grant overrides lower staff-preset restriction where explicit permission is enabled
        if (permKey === 'can_view_financial_reports' && permissionsJson['reports.view']) return true;
        if (permKey === 'can_manage_stock' && permissionsJson['masters.manage']) return true;
        if (permKey === 'can_void_estimate_memo' && permissionsJson['vouchers.delete']) return true;
        if (permKey === 'can_create_bills' && permissionsJson['vouchers.create']) return true;
      }
      if (activeStaff.role === 'OWNER') return true;
      return Boolean(activeStaff.custom_permissions?.[permKey]);
    },
    [activeStaff, isCompanyAdmin, memberStatus, permissionsJson]
  );

  const canUsePaymentMode = useCallback(
    (mode: 'CASH' | 'UPI' | 'CREDIT' | 'BANK_TRANSFER'): boolean => {
      if (!activeStaff) return false;
      if (activeStaff.role === 'OWNER' || activeStaff.role === 'ACCOUNTANT') return true;
      const allowed = activeStaff.custom_permissions?.allowed_payment_modes || ['CASH', 'UPI'];
      return allowed.includes(mode);
    },
    [activeStaff]
  );

  const verifyApprovalPin = async (
    pin: string,
    actionType: string = 'OVERRIDE',
    refId?: string
  ): Promise<PinVerificationResult> => {
    if (!pin || pin.trim().length === 0) {
      return { success: false, message: 'Please enter a PIN.' };
    }

    if (isSupabaseConfigured() && supabase && activeStore?.id) {
      try {
        const { data, error } = await supabase.rpc('verify_approval_pin', {
          p_store_id: activeStore.id,
          p_pin: pin.trim(),
          p_action_type: actionType,
          p_reference_id: refId || null,
        });

        if (error) {
          return { success: false, message: error.message };
        }

        return data as PinVerificationResult;
      } catch (err: any) {
        return { success: false, message: err.message || 'Error verifying PIN.' };
      }
    }

    return {
      success: false,
      code: 'PIN_NOT_CONFIGURED',
      message: 'Approval PIN verification requires an active database connection.',
    };
  };

  const verifyOwnerPin = async (pin: string): Promise<boolean> => {
    const res = await verifyApprovalPin(pin);
    return res.success;
  };

  const setApprovalPin = async (pin: string): Promise<{ success: boolean; message: string }> => {
    if (!activeStore?.id) throw new Error('No active store selected.');
    if (!isSupabaseConfigured() || !supabase) {
      throw new Error('Supabase is not configured.');
    }
    const { data, error } = await supabase.rpc('set_store_owner_approval_pin', {
      p_store_id: activeStore.id,
      p_new_pin: pin.trim(),
    });
    if (error) throw error;
    return data;
  };

  const getApprovalPinStatus = async (): Promise<{
    has_owner_approval_pin?: boolean;
    is_pin_configured: boolean;
    is_locked: boolean;
    minutes_remaining: number;
  }> => {
    if (!activeStore?.id || !isSupabaseConfigured() || !supabase) {
      return { has_owner_approval_pin: false, is_pin_configured: false, is_locked: false, minutes_remaining: 0 };
    }
    const { data, error } = await supabase.rpc('get_store_owner_approval_pin_status', {
      p_store_id: activeStore.id,
    });
    if (error || !data) {
      return { has_owner_approval_pin: false, is_pin_configured: false, is_locked: false, minutes_remaining: 0 };
    }
    const configured = Boolean(data.has_owner_approval_pin ?? data.is_pin_configured);
    return {
      has_owner_approval_pin: configured,
      is_pin_configured: configured,
      is_locked: Boolean(data.is_locked),
      minutes_remaining: Number(data.minutes_remaining || 0),
    };
  };

  return (
    <StaffRoleContext.Provider
      value={{
        activeStaff,
        staffMembers,
        isLoading,
        membershipRole,
        memberStatus,
        permissionsJson,
        isCompanyAdmin,
        hasModularPermission,
        hasPermission,
        canUsePaymentMode,
        switchActiveStaff,
        verifyApprovalPin,
        verifyOwnerPin,
        setApprovalPin,
        getApprovalPinStatus,
        refreshStaffList,
      }}
    >
      {children}
    </StaffRoleContext.Provider>
  );
}

export function useStaffRole() {
  const context = useContext(StaffRoleContext);
  if (!context) {
    throw new Error('useStaffRole must be used within a StaffRoleProvider');
  }
  return context;
}
