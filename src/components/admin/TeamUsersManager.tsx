'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Users,
  UserPlus,
  ShieldCheck,
  Edit2,
  Power,
  Trash2,
  X,
  Loader2,
  RefreshCw,
  AlertTriangle,
  CheckCircle2,
  KeyRound,
  Lock,
  Eye,
  EyeOff,
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useAuth } from '@/context/AuthContext';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useStaffRole } from '@/context/StaffRoleContext';
import {
  extractEdgeFunctionError,
  MODULAR_PERMISSION_DEFS,
  normalizePermissionsJson,
  PermissionsJson,
  ROLE_TEMPLATES,
  RoleTemplateKey,
  UserStoreRole,
} from '@/lib/rbac';
import {
  normalizeUsername,
  sanitizeUsernameInput,
  STAFF_PIN_POLICY_HINT,
  validateStaffPinOrPassword,
  type ProfileAuthMode,
} from '@/lib/staff-auth';

export interface StoreTeamMemberRow {
  id: string;
  user_id: string;
  store_id: string;
  role: UserStoreRole;
  is_active: boolean;
  member_status: 'ACTIVE' | 'SUSPENDED' | 'INVITED';
  permissions_json: PermissionsJson;
  invited_by: string | null;
  created_at: string;
  updated_at: string | null;
  full_name: string;
  email: string;
  phone: string | null;
  username: string | null;
  auth_mode: ProfileAuthMode;
}

const ADMIN_ROLE_PRESET_KEYS: RoleTemplateKey[] = [
  'COMPANY_ADMIN',
  'ACCOUNTANT',
  'BILLING_STAFF',
  'VIEWER',
];

function inferPresetFromRoleAndPerms(
  role: string,
  perms: PermissionsJson
): RoleTemplateKey {
  const upper = (role || '').toUpperCase();
  if (upper === 'OWNER' || upper === 'COMPANY_ADMIN') return 'COMPANY_ADMIN';
  if (upper === 'ACCOUNTANT' || upper === 'MANAGER') return 'ACCOUNTANT';
  if (
    !perms['vouchers.create'] &&
    !perms['vouchers.edit'] &&
    !perms['vouchers.delete'] &&
    !perms['invoices.issue'] &&
    !perms['masters.manage']
  ) {
    return 'VIEWER';
  }
  return 'BILLING_STAFF';
}

export default function TeamUsersManager() {
  const { user, isSuperAdmin } = useAuth();
  const { activeStore, isReadOnlyLicense, isReadOnlySupportMode } = useTenantConfig();
  const { activeStaff, isCompanyAdmin: staffIsCompanyAdmin, refreshStaffList } = useStaffRole();

  const [members, setMembers] = useState<StoreTeamMemberRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [flash, setFlash] = useState<{ text: string; isError: boolean } | null>(null);

  // Add Staff Slide-Over Drawer
  const [showInviteDrawer, setShowInviteDrawer] = useState(false);
  const [inviteTemplate, setInviteTemplate] = useState<RoleTemplateKey>('BILLING_STAFF');
  const [inviteForm, setInviteForm] = useState<{
    full_name: string;
    username: string;
    email: string;
    phone: string;
    password: string;
    permissions: PermissionsJson;
  }>({
    full_name: '',
    username: '',
    email: '',
    phone: '',
    password: '',
    permissions: { ...ROLE_TEMPLATES.BILLING_STAFF.permissions },
  });
  const [showInviteSecret, setShowInviteSecret] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [isInviting, setIsInviting] = useState(false);

  // Reset Staff PIN / Password Modal
  const [resetPinMember, setResetPinMember] = useState<StoreTeamMemberRow | null>(null);
  const [resetPinValue, setResetPinValue] = useState('');
  const [showResetPinValue, setShowResetPinValue] = useState(false);
  const [resetPinError, setResetPinError] = useState<string | null>(null);
  const [isResettingPin, setIsResettingPin] = useState(false);

  // Edit Role & Permissions Modal
  const [editingMember, setEditingMember] = useState<StoreTeamMemberRow | null>(null);
  const [editTemplate, setEditTemplate] = useState<RoleTemplateKey>('BILLING_STAFF');
  const [editPermissions, setEditPermissions] = useState<PermissionsJson>({
    ...ROLE_TEMPLATES.BILLING_STAFF.permissions,
  });
  const [editError, setEditError] = useState<string | null>(null);
  const [isUpdatingPerms, setIsUpdatingPerms] = useState(false);

  // Status & Remove Access Confirm Modal
  const [togglingId, setTogglingId] = useState<string | null>(null);
  const [removingMember, setRemovingMember] = useState<StoreTeamMemberRow | null>(null);
  const [isRemoving, setIsRemoving] = useState(false);

  const isCompanyAdmin =
    isSuperAdmin ||
    staffIsCompanyAdmin ||
    activeStaff?.role === 'OWNER';
  const writeLocked = isReadOnlyLicense || isReadOnlySupportMode || !isCompanyAdmin;

  const showToast = useCallback((text: string, isError = false) => {
    setFlash({ text, isError });
  }, []);

  const loadTeamMembers = useCallback(async () => {
    if (!activeStore?.id || !isSupabaseConfigured() || !supabase) {
      setMembers([]);
      setIsLoading(false);
      return;
    }

    setIsLoading(true);
    try {
      const { data, error } = await supabase.rpc('get_store_team_members', {
        p_store_id: activeStore.id,
      });
      if (error) {
        throw new Error(error.message || 'Failed to load company team members.');
      }
      const rows = ((data as Array<Record<string, unknown>>) || []).map((row) => ({
        id: String(row.id),
        user_id: String(row.user_id),
        store_id: String(row.store_id),
        role: String(row.role || 'EMPLOYEE').toUpperCase() as UserStoreRole,
        is_active: row.is_active !== false,
        member_status: String(row.member_status || 'ACTIVE').toUpperCase() as
          | 'ACTIVE'
          | 'SUSPENDED'
          | 'INVITED',
        permissions_json: normalizePermissionsJson(
          row.permissions_json as Partial<PermissionsJson> | null | undefined,
          String(row.role || 'EMPLOYEE')
        ),
        invited_by: row.invited_by ? String(row.invited_by) : null,
        created_at: String(row.created_at || new Date().toISOString()),
        updated_at: row.updated_at ? String(row.updated_at) : null,
        full_name: String(row.full_name || 'Staff Member'),
        email: String(row.email || '—'),
        phone: row.phone ? String(row.phone) : null,
        username: row.username ? String(row.username) : null,
        auth_mode: (row.auth_mode === 'STAFF_SIMPLE' ? 'STAFF_SIMPLE' : 'STANDARD') as ProfileAuthMode,
      }));
      setMembers(rows);
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Unable to load store users.';
      showToast(msg, true);
    } finally {
      setIsLoading(false);
    }
  }, [activeStore?.id, showToast]);

  useEffect(() => {
    void loadTeamMembers();
  }, [loadTeamMembers]);

  const maxUsers = activeStore?.max_users ?? 5;
  const usedSeats = useMemo(
    () => members.filter((m) => m.member_status !== 'SUSPENDED').length,
    [members]
  );
  const seatsFull = usedSeats >= maxUsers;
  const seatPercent = Math.min(100, Math.round((usedSeats / Math.max(1, maxUsers)) * 100));

  const handleSelectInviteTemplate = (key: RoleTemplateKey) => {
    setInviteTemplate(key);
    setInviteForm((prev) => ({
      ...prev,
      permissions: { ...ROLE_TEMPLATES[key].permissions },
    }));
  };

  const handleInviteSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setInviteError(null);
    if (writeLocked) {
      setInviteError('Write actions are blocked in read-only or support mode.');
      return;
    }
    if (seatsFull) {
      setInviteError(`Seat cap (${usedSeats}/${maxUsers}) reached. Ask Platform Admin to increase max users.`);
      return;
    }
    if (!inviteForm.full_name.trim()) {
      setInviteError('Full Name is required.');
      return;
    }
    let normalizedUsername = '';
    try {
      normalizedUsername = normalizeUsername(inviteForm.username);
    } catch (uErr) {
      setInviteError(uErr instanceof Error ? uErr.message : 'Invalid username.');
      return;
    }
    const pinCheck = validateStaffPinOrPassword(inviteForm.password);
    if (!pinCheck.valid) {
      setInviteError(pinCheck.reason || STAFF_PIN_POLICY_HINT);
      return;
    }
    const optionalEmail = inviteForm.email.trim().toLowerCase();
    if (optionalEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(optionalEmail)) {
      setInviteError('Enter a valid email address or leave Email blank for Username-only login.');
      return;
    }
    if (!isSupabaseConfigured() || !supabase || !activeStore?.id) {
      setInviteError('Supabase is not configured or active store is missing.');
      return;
    }

    setIsInviting(true);
    try {
      const tpl = ROLE_TEMPLATES[inviteTemplate];
      const { data, error } = await supabase.functions.invoke('admin-manage-staff', {
        body: {
          storeId: activeStore.id,
          action: 'create',
          fullName: inviteForm.full_name.trim(),
          username: normalizedUsername,
          pinOrPassword: pinCheck.trimmed,
          email: optionalEmail || undefined,
          phone: inviteForm.phone.trim() || null,
          role: tpl.membershipRole,
          staff_role: tpl.staffRole,
          permissionsJson: inviteForm.permissions,
        },
      });

      if (error || data?.error) {
        throw new Error(await extractEdgeFunctionError(error, data, 'Failed to add staff member.'));
      }

      showToast(
        `Added "${inviteForm.full_name.trim()}" (@${normalizedUsername}, ${tpl.label}) to ${activeStore.name}.`
      );
      setShowInviteDrawer(false);
      setShowInviteSecret(false);
      setInviteTemplate('BILLING_STAFF');
      setInviteForm({
        full_name: '',
        username: '',
        email: '',
        phone: '',
        password: '',
        permissions: { ...ROLE_TEMPLATES.BILLING_STAFF.permissions },
      });
      await loadTeamMembers();
      await refreshStaffList();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Could not add staff member.';
      setInviteError(msg);
      showToast(msg, true);
    } finally {
      setIsInviting(false);
    }
  };

  const handleOpenResetPin = (member: StoreTeamMemberRow) => {
    setResetPinError(null);
    setResetPinValue('');
    setShowResetPinValue(false);
    setResetPinMember(member);
  };

  const handleConfirmResetPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!resetPinMember || writeLocked || !isSupabaseConfigured() || !supabase || !activeStore?.id) {
      return;
    }
    setResetPinError(null);
    const pinCheck = validateStaffPinOrPassword(resetPinValue);
    if (!pinCheck.valid) {
      setResetPinError(pinCheck.reason || STAFF_PIN_POLICY_HINT);
      return;
    }

    setIsResettingPin(true);
    try {
      const { data, error } = await supabase.functions.invoke('admin-manage-staff', {
        body: {
          storeId: activeStore.id,
          action: 'reset_password',
          targetUserId: resetPinMember.user_id,
          newPinOrPassword: pinCheck.trimmed,
        },
      });

      if (error || data?.error) {
        throw new Error(await extractEdgeFunctionError(error, data, 'Failed to reset staff PIN / password.'));
      }

      showToast(
        `Updated login PIN / password for ${resetPinMember.full_name}${
          resetPinMember.username ? ` (@${resetPinMember.username})` : ''
        }.`
      );
      setResetPinMember(null);
      setResetPinValue('');
      await loadTeamMembers();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to reset staff PIN / password.';
      setResetPinError(msg);
      showToast(msg, true);
    } finally {
      setIsResettingPin(false);
    }
  };

  const handleOpenEdit = (member: StoreTeamMemberRow) => {
    setEditError(null);
    setEditingMember(member);
    setEditTemplate(inferPresetFromRoleAndPerms(member.role, member.permissions_json));
    setEditPermissions({ ...member.permissions_json });
  };

  const handleSelectEditTemplate = (key: RoleTemplateKey) => {
    setEditTemplate(key);
    setEditPermissions({ ...ROLE_TEMPLATES[key].permissions });
  };

  const handleSavePermissions = async () => {
    if (!editingMember || writeLocked || !isSupabaseConfigured() || !supabase || !activeStore?.id) {
      return;
    }
    setEditError(null);
    setIsUpdatingPerms(true);
    try {
      const tpl = ROLE_TEMPLATES[editTemplate];
      const { data, error } = await supabase.functions.invoke('admin-manage-staff', {
        body: {
          store_id: activeStore.id,
          action: 'UPDATE_PERMISSIONS',
          membership_id: editingMember.id,
          target_user_id: editingMember.user_id,
          role: editingMember.role === 'OWNER' ? 'OWNER' : tpl.membershipRole,
          staff_role: editingMember.role === 'OWNER' ? 'OWNER' : tpl.staffRole,
          permissions_json: editPermissions,
        },
      });

      if (error || data?.error) {
        throw new Error(await extractEdgeFunctionError(error, data, 'Failed to update member role & permissions.'));
      }

      showToast(`Updated role & permissions for ${editingMember.full_name}.`);
      setEditingMember(null);
      await loadTeamMembers();
      await refreshStaffList();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update permissions.';
      setEditError(msg);
      showToast(msg, true);
    } finally {
      setIsUpdatingPerms(false);
    }
  };

  const handleToggleStatus = async (member: StoreTeamMemberRow) => {
    if (writeLocked || !isSupabaseConfigured() || !supabase || !activeStore?.id) return;
    if (member.user_id === user?.id) {
      showToast('You cannot suspend your own active session.', true);
      return;
    }
    const nextStatus = member.member_status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    if (nextStatus === 'ACTIVE' && seatsFull) {
      showToast(`Cannot re-activate: all ${maxUsers} seats are in use.`, true);
      return;
    }

    setTogglingId(member.id);
    try {
      const { data, error } = await supabase.functions.invoke('admin-manage-staff', {
        body: {
          store_id: activeStore.id,
          action: 'TOGGLE_STATUS',
          membership_id: member.id,
          target_user_id: member.user_id,
          member_status: nextStatus,
        },
      });

      if (error || data?.error) {
        throw new Error(await extractEdgeFunctionError(error, data, 'Failed to toggle member status.'));
      }

      showToast(`${member.full_name} is now ${nextStatus}.`);
      await loadTeamMembers();
      await refreshStaffList();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Failed to update status.';
      showToast(msg, true);
    } finally {
      setTogglingId(null);
    }
  };

  const handleConfirmRemoveAccess = async () => {
    if (!removingMember || writeLocked || !isSupabaseConfigured() || !supabase || !activeStore?.id) {
      return;
    }
    setIsRemoving(true);
    try {
      const { data, error } = await supabase.functions.invoke('admin-manage-staff', {
        body: {
          store_id: activeStore.id,
          action: 'REMOVE_ACCESS',
          membership_id: removingMember.id,
          target_user_id: removingMember.user_id,
        },
      });

      if (error || data?.error) {
        throw new Error(await extractEdgeFunctionError(error, data, 'Failed to remove store access.'));
      }

      showToast(`Removed store access for ${removingMember.full_name}. Shared auth login & audit history preserved.`);
      setRemovingMember(null);
      await loadTeamMembers();
      await refreshStaffList();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : 'Could not remove access.';
      showToast(msg, true);
    } finally {
      setIsRemoving(false);
    }
  };

  return (
    <div className="space-y-4">
      {flash && (
        <div
          className={`px-4 py-2.5 rounded-[6px] border text-xs font-medium flex items-center justify-between gap-2 ${
            flash.isError
              ? 'bg-[#FEF2F2] border-rose-200 text-rose-900'
              : 'bg-[#ECFDF5] border-emerald-200 text-emerald-900'
          }`}
        >
          <span className="flex items-center gap-2">
            {flash.isError ? (
              <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600" />
            ) : (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            )}
            <span>{flash.text}</span>
          </span>
          <button
            type="button"
            onClick={() => setFlash(null)}
            className="opacity-70 hover:opacity-100 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Header + Live Seat Meter */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-[#2563EB]" />
              <h2 className="text-[16px] font-semibold text-[#0F172A]">
                Team &amp; User Access ({activeStore?.name})
              </h2>
            </div>
            <p className="text-xs text-[#475569] mt-0.5">
              Live database memberships via <code className="font-mono text-[#0F172A]">user_stores</code>. Seat caps and writes are strictly enforced server-side.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/staff"
              className="h-10 px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <KeyRound className="w-3.5 h-3.5 text-[#475569]" />
              <span>Counter PINs</span>
            </Link>

            <button
              type="button"
              onClick={() => void loadTeamMembers()}
              disabled={isLoading}
              className="h-10 px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>

            <button
              type="button"
              disabled={writeLocked || seatsFull}
              onClick={() => {
                setInviteError(null);
                setShowInviteDrawer(true);
              }}
              className="h-10 px-4 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-slate-300 disabled:cursor-not-allowed text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              title={
                writeLocked
                  ? 'Disabled in Read-Only / Support Mode'
                  : seatsFull
                  ? `All ${maxUsers} seats allocated`
                  : 'Add staff login & role'
              }
            >
              <UserPlus className="w-4 h-4" />
              <span>{seatsFull ? `Seat Cap Full (${usedSeats}/${maxUsers})` : '+ Add Staff Member'}</span>
            </button>
          </div>
        </div>

        {/* Seat Usage Bar */}
        <div className="border border-[#E2E8F0] bg-[#F8FAFC] rounded-[6px] p-3.5 flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
              Licensed Seat Allocation (`stores.max_users`)
            </div>
            <div className="text-[15px] font-bold tabular-nums text-[#0F172A]">
              {usedSeats} / {maxUsers}{' '}
              <span className="text-xs font-normal text-[#475569]">Active &amp; Invited Users</span>
            </div>
          </div>
          <div className="flex items-center gap-3 min-w-[220px] flex-1 max-w-sm">
            <div className="flex-1 h-2 bg-[#E2E8F0] rounded-full overflow-hidden">
              <div
                className={`h-full transition-all ${seatsFull ? 'bg-rose-600' : 'bg-[#2563EB]'}`}
                style={{ width: `${seatPercent}%` }}
              />
            </div>
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-semibold border ${
                seatsFull
                  ? 'bg-[#FEF2F2] text-rose-700 border-rose-200'
                  : 'bg-[#ECFDF5] text-[#047857] border-emerald-200'
              }`}
            >
              {seatsFull ? 'Cap Reached' : `${Math.max(0, maxUsers - usedSeats)} Free`}
            </span>
          </div>
        </div>

        {isReadOnlySupportMode && (
          <div className="px-3.5 py-2 rounded-[6px] bg-amber-50 border border-amber-200 text-amber-900 text-xs flex items-center gap-2">
            <Lock className="w-4 h-4 shrink-0" />
            <span>Support Read-Only Mode active — team invites, permission updates, and removals are disabled.</span>
          </div>
        )}
      </div>

      {/* Live Team Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] overflow-x-auto">
        {isLoading ? (
          <div className="py-12 flex items-center justify-center gap-2 text-xs text-[#475569]">
            <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" />
            <span>Loading store team members...</span>
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                <th className="py-2.5 px-4">Member</th>
                <th className="py-2.5 px-3">Role Preset</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-3">Permissions Matrix</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {members.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-10 text-center text-[#475569]">
                    No memberships found for this store yet.
                  </td>
                </tr>
              ) : (
                members.map((m) => {
                  const isOwner = m.role === 'OWNER';
                  const isAdmin = m.role === 'OWNER' || m.role === 'COMPANY_ADMIN';
                  const isSelf = m.user_id === user?.id;
                  const activePerms = MODULAR_PERMISSION_DEFS.filter((p) => m.permissions_json[p.key]);

                  return (
                    <tr key={m.id} className="hover:bg-[#F1F5F9]/60 transition-colors">
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-1.5 font-semibold text-[#0F172A] text-[13px]">
                          <span>{m.full_name}</span>
                          {m.username && (
                            <span className="px-2 py-0.5 rounded-[4px] text-[11px] font-mono font-semibold bg-[#F8FAFC] text-[#2563EB] border border-[#E2E8F0]">
                              @{m.username}
                            </span>
                          )}
                          {isSelf && (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#EFF6FF] text-[#2563EB] border border-blue-200">
                              You
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[#475569] font-mono mt-0.5">
                          {m.username && m.email.endsWith('@users.mas.local')
                            ? `@${m.username} (Username Login)`
                            : m.email}
                          {m.phone ? ` · ${m.phone}` : ''}
                        </div>
                      </td>

                      <td className="py-3 px-3">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-semibold border ${
                            isOwner
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : isAdmin
                              ? 'bg-[#EFF6FF] text-[#1D4ED8] border-blue-200'
                              : 'bg-[#F8FAFC] text-[#334155] border-[#E2E8F0]'
                          }`}
                        >
                          {m.role}
                        </span>
                      </td>

                      <td className="py-3 px-3">
                        <span
                          className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-[10px] font-semibold border ${
                            m.member_status === 'ACTIVE'
                              ? 'bg-[#ECFDF5] text-[#047857] border-emerald-200'
                              : m.member_status === 'INVITED'
                              ? 'bg-sky-50 text-sky-800 border-sky-200'
                              : 'bg-[#FEF2F2] text-rose-700 border-rose-200'
                          }`}
                        >
                          {m.member_status}
                        </span>
                      </td>

                      <td className="py-3 px-3">
                        {isAdmin ? (
                          <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#047857]">
                            <ShieldCheck className="w-3.5 h-3.5" />
                            <span>Full Admin Access (7 / 7)</span>
                          </span>
                        ) : activePerms.length === 0 ? (
                          <span className="text-[11px] text-[#64748B]">Viewer (Read-Only)</span>
                        ) : (
                          <div className="flex flex-wrap gap-1 max-w-md">
                            {activePerms.map((p) => (
                              <span
                                key={p.key}
                                className="px-2 py-0.5 rounded-full bg-[#F8FAFC] border border-[#E2E8F0] text-[#0F172A] text-[10px] font-medium"
                              >
                                {p.label}
                              </span>
                            ))}
                          </div>
                        )}
                      </td>

                      <td className="py-3 px-4 text-right">
                        {isOwner ? (
                          <span className="text-[11px] text-[#64748B] font-medium">Primary Owner</span>
                        ) : (
                          <div className="inline-flex flex-wrap items-center justify-end gap-1.5">
                            <button
                              type="button"
                              disabled={writeLocked || isSelf}
                              onClick={() => handleOpenEdit(m)}
                              className="h-9 px-2.5 bg-white hover:bg-[#F1F5F9] disabled:opacity-40 border border-[#E2E8F0] rounded-[6px] text-[11px] font-semibold text-[#0F172A] inline-flex items-center gap-1 cursor-pointer"
                            >
                              <Edit2 className="w-3 h-3" />
                              <span>Role / Perms</span>
                            </button>

                            {(m.auth_mode === 'STAFF_SIMPLE' || m.role !== 'COMPANY_ADMIN') && (
                              <button
                                type="button"
                                disabled={writeLocked || isSelf}
                                onClick={() => handleOpenResetPin(m)}
                                className="h-9 px-2.5 bg-white hover:bg-[#EFF6FF] disabled:opacity-40 border border-[#E2E8F0] hover:border-blue-200 rounded-[6px] text-[11px] font-semibold text-[#2563EB] inline-flex items-center gap-1 cursor-pointer"
                                title="Reset staff PIN or basic password"
                              >
                                <KeyRound className="w-3 h-3" />
                                <span>Reset PIN / Password</span>
                              </button>
                            )}

                            <button
                              type="button"
                              disabled={writeLocked || isSelf || togglingId === m.id}
                              onClick={() => void handleToggleStatus(m)}
                              className={`h-9 px-2.5 bg-white disabled:opacity-40 border rounded-[6px] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer ${
                                m.member_status === 'ACTIVE'
                                  ? 'hover:bg-rose-50 border-rose-200 text-rose-700'
                                  : 'hover:bg-emerald-50 border-emerald-200 text-emerald-700'
                              }`}
                            >
                              <Power className="w-3 h-3" />
                              <span>{m.member_status === 'ACTIVE' ? 'Suspend' : 'Activate'}</span>
                            </button>

                            <button
                              type="button"
                              disabled={writeLocked || isSelf}
                              onClick={() => setRemovingMember(m)}
                              className="h-9 px-2.5 bg-white hover:bg-rose-50 disabled:opacity-40 border border-[#E2E8F0] hover:border-rose-200 text-rose-700 rounded-[6px] text-[11px] font-semibold inline-flex items-center gap-1 cursor-pointer"
                              title="Remove store access (preserves user account & audit trail)"
                            >
                              <Trash2 className="w-3 h-3" />
                              <span>Remove</span>
                            </button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}
      </div>

      {/* ADD STAFF DRAWER */}
      {showInviteDrawer && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex justify-end">
          <div className="bg-white w-full max-w-lg h-full border-l border-[#E2E8F0] flex flex-col">
            <div className="px-5 py-4 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between">
              <div>
                <h3 className="text-[15px] font-bold text-[#0F172A]">Add Staff Member</h3>
                <p className="text-xs text-[#475569]">
                  Seat {usedSeats + 1} of {maxUsers} · Creates instant active login via Edge Function
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowInviteDrawer(false)}
                className="text-[#475569] hover:text-[#0F172A] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleInviteSubmit} className="flex-1 overflow-y-auto p-5 space-y-4">
              {inviteError && (
                <div className="p-3 rounded-[6px] bg-[#FEF2F2] border border-rose-200 text-rose-900 text-xs flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" />
                  <span>{inviteError}</span>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#475569] mb-1">Full Name *</label>
                  <input
                    type="text"
                    required
                    value={inviteForm.full_name}
                    onChange={(e) => setInviteForm({ ...inviteForm, full_name: e.target.value })}
                    placeholder="e.g. Rahul Sharma"
                    className="h-10 w-full px-3 border border-[#E2E8F0] rounded-[6px] text-[15px] text-[#0F172A] mas-focus-ring"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#475569] mb-1">Username *</label>
                  <input
                    type="text"
                    required
                    autoCapitalize="none"
                    autoCorrect="off"
                    value={inviteForm.username}
                    onChange={(e) =>
                      setInviteForm({ ...inviteForm, username: sanitizeUsernameInput(e.target.value) })
                    }
                    placeholder="e.g. rahul_01"
                    className="h-10 w-full px-3 border border-[#E2E8F0] rounded-[6px] text-[15px] font-mono text-[#0F172A] mas-focus-ring"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#475569] mb-1">
                    PIN or Basic Password *
                  </label>
                  <div className="relative">
                    <input
                      type={showInviteSecret ? 'text' : 'password'}
                      required
                      minLength={4}
                      maxLength={64}
                      value={inviteForm.password}
                      onChange={(e) => setInviteForm({ ...inviteForm, password: e.target.value })}
                      placeholder="e.g. 1234 or rahul12"
                      className="h-10 w-full pl-3 pr-9 border border-[#E2E8F0] rounded-[6px] text-[15px] font-mono text-[#0F172A] mas-focus-ring"
                    />
                    <button
                      type="button"
                      onClick={() => setShowInviteSecret((v) => !v)}
                      className="absolute inset-y-0 right-0 px-2.5 flex items-center text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                      aria-label={showInviteSecret ? 'Hide PIN or password' : 'Show PIN or password'}
                    >
                      {showInviteSecret ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#475569] mb-1">Phone</label>
                  <input
                    type="text"
                    value={inviteForm.phone}
                    onChange={(e) => setInviteForm({ ...inviteForm, phone: e.target.value })}
                    placeholder="+91 98..."
                    className="h-10 w-full px-3 border border-[#E2E8F0] rounded-[6px] text-[15px] text-[#0F172A] mas-focus-ring"
                  />
                </div>
              </div>
              <p className="text-[11px] text-[#475569] -mt-2">{STAFF_PIN_POLICY_HINT}</p>

              <div>
                <label className="block text-xs font-semibold text-[#475569] mb-1">
                  Email <span className="font-normal text-[#64748B]">(Optional — leave blank for Username-only login)</span>
                </label>
                <input
                  type="email"
                  value={inviteForm.email}
                  onChange={(e) => setInviteForm({ ...inviteForm, email: e.target.value })}
                  placeholder="Optional — leave blank for Username-only login"
                  className="h-10 w-full px-3 border border-[#E2E8F0] rounded-[6px] text-[15px] text-[#0F172A] mas-focus-ring"
                />
              </div>

              {/* Role Presets */}
              <div className="space-y-2">
                <label className="block text-xs font-semibold text-[#475569]">Role Preset</label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                  {ADMIN_ROLE_PRESET_KEYS.map((key) => {
                    const tpl = ROLE_TEMPLATES[key];
                    const selected = inviteTemplate === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleSelectInviteTemplate(key)}
                        className={`p-3 rounded-[6px] border text-left cursor-pointer transition-colors ${
                          selected
                            ? 'bg-[#EFF6FF] border-[#2563EB] text-[#0F172A]'
                            : 'bg-white border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#334155]'
                        }`}
                      >
                        <div className="text-xs font-bold">{tpl.label}</div>
                        <div className="text-[11px] text-[#475569] mt-0.5 leading-snug">{tpl.description}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Granular Permissions */}
              <div className="border border-[#E2E8F0] rounded-[6px] overflow-hidden">
                <div className="px-3.5 py-2 bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
                  Fine-Tune Permissions (`permissions_json`)
                </div>
                <div className="divide-y divide-[#E2E8F0]">
                  {MODULAR_PERMISSION_DEFS.map((perm) => (
                    <label
                      key={perm.key}
                      className="flex items-start gap-2.5 px-3.5 py-2.5 bg-white hover:bg-[#F8FAFC] cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={Boolean(inviteForm.permissions[perm.key])}
                        onChange={(e) =>
                          setInviteForm((prev) => ({
                            ...prev,
                            permissions: { ...prev.permissions, [perm.key]: e.target.checked },
                          }))
                        }
                        className="mt-0.5 rounded text-[#2563EB]"
                      />
                      <div>
                        <div className="text-xs font-semibold text-[#0F172A]">{perm.label}</div>
                        <div className="text-[11px] text-[#475569]">{perm.desc}</div>
                      </div>
                    </label>
                  ))}
                </div>
              </div>

              <div className="pt-3 border-t border-[#E2E8F0] flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowInviteDrawer(false)}
                  className="h-10 px-4 bg-white border border-[#E2E8F0] text-[#475569] rounded-[6px] text-xs font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isInviting || seatsFull}
                  className="h-10 px-5 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-slate-300 text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {isInviting ? <Loader2 className="w-4 h-4 animate-spin" /> : <UserPlus className="w-4 h-4" />}
                  <span>{isInviting ? 'Provisioning...' : 'Add Staff Member'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT ROLE & PERMISSIONS MODAL */}
      {editingMember && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-[6px] w-full max-w-lg overflow-hidden flex flex-col">
            <div className="px-5 py-4 bg-[#F8FAFC] border-b border-[#E2E8F0] flex items-center justify-between">
              <div>
                <h3 className="text-[15px] font-bold text-[#0F172A]">
                  Role &amp; Permissions: {editingMember.full_name}
                </h3>
                <p className="text-xs text-[#475569] font-mono">{editingMember.email}</p>
              </div>
              <button
                type="button"
                onClick={() => setEditingMember(null)}
                className="text-[#475569] hover:text-[#0F172A] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[72vh] overflow-y-auto">
              {editError && (
                <div className="p-3 rounded-[6px] bg-[#FEF2F2] border border-rose-200 text-rose-900 text-xs flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" />
                  <span>{editError}</span>
                </div>
              )}

              <div>
                <div className="text-xs font-semibold text-[#475569] mb-2">Assign Role Preset</div>
                <div className="grid grid-cols-2 gap-2">
                  {ADMIN_ROLE_PRESET_KEYS.map((key) => {
                    const tpl = ROLE_TEMPLATES[key];
                    const selected = editTemplate === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleSelectEditTemplate(key)}
                        className={`h-10 px-3 rounded-[6px] border text-xs font-semibold text-left cursor-pointer ${
                          selected
                            ? 'bg-[#EFF6FF] border-[#2563EB] text-[#1D4ED8]'
                            : 'bg-white border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#0F172A]'
                        }`}
                      >
                        {tpl.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="border border-[#E2E8F0] rounded-[6px] divide-y divide-[#E2E8F0]">
                {MODULAR_PERMISSION_DEFS.map((perm) => (
                  <label
                    key={perm.key}
                    className="flex items-start gap-2.5 px-3.5 py-2.5 hover:bg-[#F8FAFC] cursor-pointer"
                  >
                    <input
                      type="checkbox"
                      checked={Boolean(editPermissions[perm.key])}
                      onChange={(e) =>
                        setEditPermissions((prev) => ({
                          ...prev,
                          [perm.key]: e.target.checked,
                        }))
                      }
                      className="mt-0.5 rounded text-[#2563EB]"
                    />
                    <div>
                      <div className="text-xs font-semibold text-[#0F172A]">{perm.label}</div>
                      <div className="text-[11px] text-[#475569]">{perm.desc}</div>
                    </div>
                  </label>
                ))}
              </div>
            </div>

            <div className="px-5 py-3.5 bg-[#F8FAFC] border-t border-[#E2E8F0] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingMember(null)}
                className="h-10 px-4 bg-white border border-[#E2E8F0] text-[#475569] rounded-[6px] text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isUpdatingPerms}
                onClick={() => void handleSavePermissions()}
                className="h-10 px-4 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-slate-300 text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {isUpdatingPerms && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Save Role &amp; Permissions</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* RESET STAFF PIN / PASSWORD MODAL */}
      {resetPinMember && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={handleConfirmResetPin}
            className="bg-white border border-[#E2E8F0] rounded-[6px] w-full max-w-md overflow-hidden"
          >
            <div className="px-5 py-4 bg-[#F8FAFC] border-b border-[#E2E8F0] flex items-center justify-between">
              <div>
                <h3 className="text-[15px] font-bold text-[#0F172A]">
                  Reset PIN / Password: {resetPinMember.full_name}
                </h3>
                <p className="text-xs text-[#475569] font-mono">
                  {resetPinMember.username ? `@${resetPinMember.username}` : resetPinMember.email}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setResetPinMember(null)}
                className="text-[#475569] hover:text-[#0F172A] cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-3">
              {resetPinError && (
                <div className="p-3 rounded-[6px] bg-[#FEF2F2] border border-rose-200 text-rose-900 text-xs flex items-start gap-2">
                  <AlertTriangle className="w-4 h-4 shrink-0 text-rose-600 mt-0.5" />
                  <span>{resetPinError}</span>
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-[#475569] mb-1">
                  New PIN or Basic Password *
                </label>
                <div className="relative">
                  <input
                    type={showResetPinValue ? 'text' : 'password'}
                    required
                    minLength={4}
                    maxLength={64}
                    autoFocus
                    value={resetPinValue}
                    onChange={(e) => setResetPinValue(e.target.value)}
                    placeholder="e.g. 1234 or rahul12"
                    className="h-10 w-full pl-3 pr-9 border border-[#E2E8F0] rounded-[6px] text-[15px] font-mono text-[#0F172A] mas-focus-ring"
                  />
                  <button
                    type="button"
                    onClick={() => setShowResetPinValue((v) => !v)}
                    className="absolute inset-y-0 right-0 px-2.5 flex items-center text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                    aria-label={showResetPinValue ? 'Hide PIN or password' : 'Show PIN or password'}
                  >
                    {showResetPinValue ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="text-[11px] text-[#475569] mt-1">{STAFF_PIN_POLICY_HINT}</p>
              </div>
            </div>

            <div className="px-5 py-3.5 bg-[#F8FAFC] border-t border-[#E2E8F0] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setResetPinMember(null)}
                className="h-10 px-4 bg-white border border-[#E2E8F0] text-[#475569] rounded-[6px] text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isResettingPin}
                className="h-10 px-4 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-slate-300 text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {isResettingPin && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Save New PIN / Password</span>
              </button>
            </div>
          </form>
        </div>
      )}

      {/* REMOVE STORE ACCESS CONFIRMATION */}
      {removingMember && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-[6px] w-full max-w-md p-5 space-y-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-[6px] bg-[#FEF2F2] border border-rose-200 flex items-center justify-center shrink-0">
                <Trash2 className="w-4 h-4 text-rose-600" />
              </div>
              <div>
                <h3 className="text-[15px] font-bold text-[#0F172A]">Remove Store Access?</h3>
                <p className="text-xs text-[#475569] mt-1">
                  This removes <strong>{removingMember.full_name}</strong> ({removingMember.email}) from{' '}
                  <strong>{activeStore?.name}</strong> and frees up their seat. Historical bills and audit logs remain intact.
                </p>
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#E2E8F0]">
              <button
                type="button"
                onClick={() => setRemovingMember(null)}
                className="h-10 px-4 bg-white border border-[#E2E8F0] text-[#475569] rounded-[6px] text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isRemoving}
                onClick={() => void handleConfirmRemoveAccess()}
                className="h-10 px-4 bg-rose-600 hover:bg-rose-700 disabled:bg-slate-300 text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
              >
                {isRemoving && <Loader2 className="w-4 h-4 animate-spin" />}
                <span>Remove Access</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
