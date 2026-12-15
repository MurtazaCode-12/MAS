'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  Users,
  UserPlus,
  ShieldCheck,
  ShieldAlert,
  Check,
  X,
  Edit2,
  Loader2,
  Lock,
  Power,
  KeyRound,
  BadgeCheck,
  Calendar,
} from 'lucide-react';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useStaffRole } from '@/context/StaffRoleContext';
import { useAuth } from '@/context/AuthContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import {
  normalizeUsername,
  sanitizeUsernameInput,
  STAFF_PIN_POLICY_HINT,
  validateStaffPinOrPassword,
  type ProfileAuthMode,
} from '@/lib/staff-auth';
import {
  FEATURE_ENTITLEMENT_DEFS,
  MODULAR_PERMISSION_DEFS,
  ModularPermissionKey,
  normalizePermissionsJson,
  PermissionsJson,
  ROLE_TEMPLATES,
  RoleTemplateKey,
  UserStoreRole,
} from '@/lib/rbac';

interface TeamMemberRow {
  id: string;
  user_id: string;
  store_id: string;
  role: UserStoreRole;
  is_active: boolean;
  member_status: 'ACTIVE' | 'SUSPENDED' | 'INVITED';
  permissions_json: PermissionsJson;
  created_at?: string;
  full_name: string;
  email: string;
  phone?: string;
  username?: string | null;
  auth_mode?: ProfileAuthMode;
}

const TEMPLATE_KEYS: RoleTemplateKey[] = ['ACCOUNTANT', 'BILLING_COUNTER', 'SALES_FIELD'];

function TeamAndPermissionsContent() {
  const { activeStore, effectiveLicenseStatus, lifecycleState, hasFeature, isReadOnlyLicense } = useTenantConfig();
  const { isCompanyAdmin, refreshStaffList } = useStaffRole();
  const { user, isSuperAdmin } = useAuth();

  const [members, setMembers] = useState<TeamMemberRow[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [flash, setFlash] = useState<{ text: string; isError: boolean } | null>(null);

  // Add Employee Drawer
  const [showInviteDrawer, setShowInviteDrawer] = useState(false);
  const [inviteTemplate, setInviteTemplate] = useState<RoleTemplateKey>('BILLING_COUNTER');
  const [inviteForm, setInviteForm] = useState({
    full_name: '',
    username: '',
    email: '',
    phone: '',
    password: '',
    permissions: { ...ROLE_TEMPLATES.BILLING_COUNTER.permissions },
  });
  const [isInviting, setIsInviting] = useState(false);

  // Edit Permissions Drawer
  const [editingMember, setEditingMember] = useState<TeamMemberRow | null>(null);
  const [editPermissions, setEditPermissions] = useState<PermissionsJson>({
    ...ROLE_TEMPLATES.BILLING_COUNTER.permissions,
  });
  const [isUpdatingPerms, setIsUpdatingPerms] = useState(false);
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const showToast = (text: string, isError = false) => {
    setFlash({ text, isError });
    setTimeout(() => setFlash(null), 5000);
  };

  const loadTeamMembers = useCallback(async () => {
    if (!activeStore?.id) return;
    setIsLoading(true);
    try {
      if (isSupabaseConfigured() && supabase) {
        const [{ data: usRows, error: usErr }, { data: staffRows }] = await Promise.all([
          supabase
            .from('user_stores')
            .select('id, user_id, store_id, role, is_active, member_status, permissions_json, created_at')
            .eq('store_id', activeStore.id)
            .order('created_at', { ascending: true }),
          supabase
            .from('staff_members')
            .select('name, email, phone, role')
            .eq('store_id', activeStore.id),
        ]);

        if (!usErr && Array.isArray(usRows)) {
          const userIds = usRows.map((r: any) => r.user_id).filter(Boolean);
          let profileMap: Record<string, { full_name?: string; email?: string; phone?: string }> = {};
          if (userIds.length > 0) {
            const { data: profRows } = await supabase
              .from('profiles')
              .select('id, full_name, email, phone, username, auth_mode')
              .in('id', userIds);
            if (Array.isArray(profRows)) {
              profileMap = Object.fromEntries(profRows.map((p: any) => [p.id, p]));
            }
          }

          const mapped: TeamMemberRow[] = usRows.map((r: any) => {
            const prof: any = profileMap[r.user_id] || {};
            const matchStaff = Array.isArray(staffRows)
              ? staffRows.find((s: any) => s.email && prof.email && s.email.toLowerCase() === prof.email.toLowerCase())
              : null;
            const roleUpper = ((r.role || 'EMPLOYEE').toUpperCase() as UserStoreRole);
            const statusUpper = ((r.member_status || (r.is_active ? 'ACTIVE' : 'SUSPENDED')).toUpperCase() as
              | 'ACTIVE'
              | 'SUSPENDED'
              | 'INVITED');

            return {
              id: r.id,
              user_id: r.user_id,
              store_id: r.store_id,
              role: roleUpper,
              is_active: Boolean(r.is_active),
              member_status: statusUpper,
              permissions_json: normalizePermissionsJson(r.permissions_json, roleUpper),
              created_at: r.created_at,
              full_name: prof.full_name || matchStaff?.name || prof.email?.split('@')[0] || 'Team Member',
              email: prof.email || matchStaff?.email || r.user_id,
              phone: prof.phone || matchStaff?.phone || '',
              username: prof.username || null,
              auth_mode: prof.auth_mode === 'STAFF_SIMPLE' ? 'STAFF_SIMPLE' : 'STANDARD',
            };
          });
          setMembers(mapped);
          return;
        }
      }
      setMembers([]);
    } catch (err: any) {
      console.warn('Could not load team members:', err);
    } finally {
      setIsLoading(false);
    }
  }, [activeStore?.id]);

  useEffect(() => {
    loadTeamMembers();
  }, [loadTeamMembers]);

  const maxUsers = activeStore?.max_users || 5;
  const usedSeats = members.filter((m) => m.member_status === 'ACTIVE' || m.member_status === 'INVITED').length;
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
    if (seatsFull) {
      showToast(`Seat cap reached (${usedSeats}/${maxUsers}). Suspend an inactive member or contact MCodes Support.`, true);
      return;
    }
    if (!inviteForm.full_name.trim()) {
      showToast('Full Name is required.', true);
      return;
    }
    let normalizedUsername = '';
    try {
      normalizedUsername = normalizeUsername(inviteForm.username);
    } catch (uErr: any) {
      showToast(uErr?.message || 'Valid Username is required.', true);
      return;
    }
    const pinCheck = validateStaffPinOrPassword(inviteForm.password);
    if (!pinCheck.valid) {
      showToast(pinCheck.reason || STAFF_PIN_POLICY_HINT, true);
      return;
    }
    const optionalEmail = inviteForm.email.trim().toLowerCase();
    if (optionalEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(optionalEmail)) {
      showToast('Enter a valid email address or leave Email blank for Username-only login.', true);
      return;
    }
    if (!isSupabaseConfigured() || !supabase) {
      showToast('Team provisioning requires an active database connection.', true);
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
          staff_role: tpl.staffRole,
          role: tpl.membershipRole,
          permissionsJson: inviteForm.permissions,
        },
      });

      if (error) throw new Error(error.message || 'Failed to add team member.');
      if (data?.error) throw new Error(data.error);

      showToast(`✓ Team member "${inviteForm.full_name.trim()}" (@${normalizedUsername}) added successfully.`);
      setShowInviteDrawer(false);
      setInviteForm({
        full_name: '',
        username: '',
        email: '',
        phone: '',
        password: '',
        permissions: { ...ROLE_TEMPLATES.BILLING_COUNTER.permissions },
      });
      await loadTeamMembers();
      await refreshStaffList();
    } catch (err: any) {
      showToast(err.message || 'Could not add team member.', true);
    } finally {
      setIsInviting(false);
    }
  };

  const handleOpenEditPermissions = (m: TeamMemberRow) => {
    setEditingMember(m);
    setEditPermissions({ ...m.permissions_json });
  };

  const handleSaveMemberPermissions = async () => {
    if (!editingMember || !isSupabaseConfigured() || !supabase) return;
    setIsUpdatingPerms(true);
    try {
      const { data, error } = await supabase.functions.invoke('admin-manage-staff', {
        body: {
          store_id: activeStore.id,
          action: 'UPDATE_PERMISSIONS',
          membership_id: editingMember.id,
          target_user_id: editingMember.user_id,
          permissions_json: editPermissions,
        },
      });
      if (error) throw new Error(error.message || 'Failed to update permissions.');
      if (data?.error) throw new Error(data.error);

      showToast(`✓ Permissions updated for ${editingMember.full_name}.`);
      setEditingMember(null);
      await loadTeamMembers();
      await refreshStaffList();
    } catch (err: any) {
      showToast(err.message || 'Failed to update permissions.', true);
    } finally {
      setIsUpdatingPerms(false);
    }
  };

  const handleToggleMemberStatus = async (m: TeamMemberRow) => {
    if (!isSupabaseConfigured() || !supabase) return;
    if (m.user_id === user?.id) {
      showToast('You cannot suspend your own active admin session.', true);
      return;
    }
    const nextStatus = m.member_status === 'ACTIVE' ? 'SUSPENDED' : 'ACTIVE';
    if (nextStatus === 'ACTIVE' && seatsFull) {
      showToast(`Cannot re-activate: seat cap (${usedSeats}/${maxUsers}) is full.`, true);
      return;
    }

    setTogglingId(m.id);
    try {
      const { data, error } = await supabase.functions.invoke('admin-manage-staff', {
        body: {
          store_id: activeStore.id,
          action: 'TOGGLE_STATUS',
          membership_id: m.id,
          target_user_id: m.user_id,
          member_status: nextStatus,
        },
      });
      if (error) throw new Error(error.message || 'Failed to toggle member status.');
      if (data?.error) throw new Error(data.error);

      showToast(`✓ ${m.full_name} is now ${nextStatus}.`);
      await loadTeamMembers();
      await refreshStaffList();
    } catch (err: any) {
      showToast(err.message || 'Could not update member status.', true);
    } finally {
      setTogglingId(null);
    }
  };

  if (!isCompanyAdmin && !isSuperAdmin) {
    return (
      <div className="flex-1 flex flex-col items-center justify-center p-6 bg-[#F8FAFC]">
        <div className="bg-white border border-[#E2E8F0] rounded-[10px] p-6 max-w-md text-center space-y-3">
          <Lock className="w-8 h-8 text-rose-600 mx-auto" />
          <h2 className="text-[15px] font-bold text-[#0F172A]">Restricted to Company Admin</h2>
          <p className="text-[12px] text-[#64748B]">
            Team seats, role templates, and employee permission matrices are managed strictly by the Store Owner or Company Admin.
          </p>
          <Link
            href="/"
            className="inline-block px-4 py-2 bg-[#2563EB] text-white text-xs font-semibold rounded-[6px]"
          >
            Back to Billing
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 flex flex-col bg-[#F8FAFC] min-h-0 select-none text-[12px]">
      {/* Flash */}
      {flash && (
        <div
          className={`px-4 py-2 text-xs font-semibold flex items-center justify-between border-b ${
            flash.isError
              ? 'bg-rose-50 text-rose-900 border-rose-200'
              : 'bg-emerald-50 text-emerald-900 border-emerald-200'
          }`}
        >
          <span>{flash.text}</span>
          <button type="button" onClick={() => setFlash(null)} className="cursor-pointer opacity-70 hover:opacity-100">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Header */}
      <div className="bg-white border-b border-[#E2E8F0] px-5 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <div className="w-9 h-9 rounded-[8px] border border-[#E2E8F0] bg-[#EFF6FF] flex items-center justify-center">
            <Users className="w-5 h-5 text-[#2563EB]" />
          </div>
          <div>
            <h1 className="text-[15px] font-bold text-[#0F172A] tracking-tight">Team &amp; Permissions</h1>
            <p className="text-[11px] text-[#64748B]">
              Provision staff logins, assign role templates, and enforce granular 7-permission RBAC for{' '}
              <strong className="text-[#0F172A]">{activeStore.trade_name || activeStore.name}</strong>.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Link
            href="/staff"
            className="px-3 py-1.5 rounded-[6px] bg-white hover:bg-[#F8FAFC] border border-[#CBD5E1] text-[#334155] font-semibold text-xs inline-flex items-center gap-1.5"
          >
            <KeyRound className="w-3.5 h-3.5" />
            <span>Counter PINs &amp; Switcher</span>
          </Link>

          <button
            type="button"
            disabled={seatsFull || isReadOnlyLicense}
            onClick={() => setShowInviteDrawer(true)}
            title={
              isReadOnlyLicense
                ? 'Disabled in Restricted/Read-Only license mode'
                : seatsFull
                ? `All ${maxUsers} seats used`
                : 'Invite new employee'
            }
            className="inline-flex items-center gap-1.5 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-slate-300 disabled:cursor-not-allowed text-white px-3.5 py-1.5 rounded-[6px] font-semibold text-xs transition cursor-pointer"
          >
            <UserPlus className="w-4 h-4" />
            <span>{seatsFull ? `Seats Full (${usedSeats}/${maxUsers})` : '+ Add Employee'}</span>
          </button>
        </div>
      </div>

      {/* Top Row: Live Seat Usage Meter + Read-Only License & AMC Status Card */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-3 px-5 py-4 border-b border-[#E2E8F0] bg-[#F8FAFC]">
        {/* Seat Usage Card */}
        <div className="bg-white border border-[#E2E8F0] rounded-[8px] p-4 flex flex-col justify-between space-y-3">
          <div className="flex items-center justify-between">
            <div>
              <span className="text-[10px] font-bold uppercase tracking-wider text-[#64748B]">Live Seat Usage</span>
              <div className="text-[20px] font-bold font-mono tabular-nums text-[#0F172A] mt-0.5">
                {usedSeats} / {maxUsers}{' '}
                <span className="text-[11px] font-normal text-[#64748B]">Active &amp; Invited Seats</span>
              </div>
            </div>
            <span
              className={`px-2 py-0.5 rounded-[4px] border text-[10px] font-bold uppercase ${
                seatsFull
                  ? 'bg-rose-50 text-rose-800 border-rose-200'
                  : 'bg-emerald-50 text-emerald-800 border-emerald-200'
              }`}
            >
              {seatsFull ? 'Cap Reached' : `${maxUsers - usedSeats} Available`}
            </span>
          </div>

          <div className="space-y-1.5">
            <div className="h-2 w-full bg-[#F1F5F9] rounded-full overflow-hidden border border-[#E2E8F0]">
              <div
                className={`h-full transition-all ${seatsFull ? 'bg-rose-600' : 'bg-[#2563EB]'}`}
                style={{ width: `${seatPercent}%` }}
              />
            </div>
            <p className="text-[11px] text-[#64748B]">
              Seat caps are strictly enforced by PostgreSQL (<code className="font-mono">assert_seat_available</code>).
            </p>
          </div>
        </div>

        {/* Read-Only License & AMC Status Card */}
        <div className="lg:col-span-2 bg-white border border-[#E2E8F0] rounded-[8px] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <BadgeCheck className="w-4 h-4 text-[#2563EB]" />
              <span className="text-[12px] font-bold text-[#0F172A]">License &amp; AMC Status (Read-Only)</span>
            </div>
            <div className="flex items-center gap-1.5">
              <span className="px-2 py-0.5 rounded-[4px] bg-[#EFF6FF] text-[#1D4ED8] border border-blue-200 text-[10px] font-bold uppercase">
                Plan: {activeStore.plan_code || 'STANDARD'}
              </span>
              <span
                className={`px-2 py-0.5 rounded-[4px] border text-[10px] font-bold uppercase ${
                  lifecycleState.isGracePeriod
                    ? 'bg-amber-50 text-amber-800 border-amber-200'
                    : lifecycleState.isRestricted || lifecycleState.isLocked
                    ? 'bg-rose-50 text-rose-800 border-rose-200'
                    : 'bg-emerald-50 text-emerald-800 border-emerald-200'
                }`}
              >
                {effectiveLicenseStatus}
              </span>
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-[11px] bg-[#F8FAFC] border border-[#E2E8F0] rounded-[6px] p-2.5">
            <div>
              <span className="text-[#64748B] block text-[10px]">Billing Cycle</span>
              <span className="font-semibold text-[#0F172A]">{activeStore.billing_cycle || 'YEARLY'}</span>
            </div>
            <div>
              <span className="text-[#64748B] block text-[10px]">Subscription Expiry</span>
              <span className="font-mono text-[#0F172A] inline-flex items-center gap-1">
                <Calendar className="w-3 h-3 text-[#64748B]" />
                {activeStore.subscription_expires_at
                  ? activeStore.subscription_expires_at.split('T')[0]
                  : 'Perpetual'}
              </span>
            </div>
            <div>
              <span className="text-[#64748B] block text-[10px]">Grace Window</span>
              <span className="font-mono text-[#0F172A]">
                {activeStore.grace_until ? activeStore.grace_until.split('T')[0] : 'Standard'}
              </span>
            </div>
            <div>
              <span className="text-[#64748B] block text-[10px]">Seat Cap</span>
              <span className="font-mono font-bold text-[#0F172A]">{maxUsers} Users</span>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {FEATURE_ENTITLEMENT_DEFS.map((f) => {
              const enabled = hasFeature(f.key);
              return (
                <span
                  key={f.key}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-[4px] border text-[10px] font-semibold ${
                    enabled
                      ? 'bg-emerald-50/70 text-emerald-800 border-emerald-200'
                      : 'bg-[#F8FAFC] text-[#94A3B8] border-[#E2E8F0] line-through'
                  }`}
                >
                  {enabled ? <Check className="w-3 h-3" /> : <X className="w-3 h-3" />}
                  <span>{f.label.replace(' (Shift+F8)', '')}</span>
                </span>
              );
            })}
          </div>
        </div>
      </div>

      {/* Team Members Table */}
      <div className="flex-1 overflow-auto bg-white">
        {isLoading ? (
          <div className="py-12 flex items-center justify-center gap-2 text-[#64748B]">
            <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" />
            <span>Loading organization members...</span>
          </div>
        ) : (
          <table className="w-full text-left border-collapse">
            <thead className="bg-[#F8FAFC] text-[#475569] font-semibold sticky top-0 z-10 border-b border-[#E2E8F0] text-[11px] uppercase tracking-wider">
              <tr>
                <th className="py-2.5 px-4">Team Member</th>
                <th className="py-2.5 px-3">Role</th>
                <th className="py-2.5 px-3">Seat Status</th>
                <th className="py-2.5 px-3">Granular RBAC Permissions</th>
                <th className="py-2.5 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {members.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-12 text-center text-[#94A3B8]">
                    No memberships registered for this store yet. Click <strong>+ Add Employee</strong> to create your first staff login.
                  </td>
                </tr>
              ) : (
                members.map((m) => {
                  const isOwnerOrAdmin = m.role === 'OWNER' || m.role === 'COMPANY_ADMIN';
                  const activePermCount = MODULAR_PERMISSION_DEFS.filter(
                    (p) => m.permissions_json[p.key]
                  ).length;

                  return (
                    <tr key={m.id} className="hover:bg-[#F8FAFC] transition-colors">
                      <td className="py-2.5 px-4">
                        <div className="font-semibold text-[#0F172A] text-[12px] flex items-center gap-1.5">
                          <span>{m.full_name}</span>
                          {m.username && (
                            <span className="bg-[#F8FAFC] text-[#2563EB] border border-[#E2E8F0] px-1.5 py-0.5 rounded-[4px] text-[10px] font-mono font-semibold">
                              @{m.username}
                            </span>
                          )}
                          {m.user_id === user?.id && (
                            <span className="bg-[#EFF6FF] text-[#2563EB] border border-blue-200 px-1.5 py-0.5 rounded-[4px] text-[9px] font-bold uppercase">
                              You
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-[#64748B] font-mono">
                          {m.email} {m.phone ? `· ${m.phone}` : ''}
                        </div>
                      </td>

                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-[4px] border text-[10px] font-bold uppercase ${
                            isOwnerOrAdmin
                              ? 'bg-amber-50 text-amber-800 border-amber-200'
                              : 'bg-[#F8FAFC] text-[#334155] border-[#CBD5E1]'
                          }`}
                        >
                          {m.role}
                        </span>
                      </td>

                      <td className="py-2.5 px-3">
                        <span
                          className={`inline-flex items-center px-2 py-0.5 rounded-[4px] border text-[10px] font-bold uppercase ${
                            m.member_status === 'ACTIVE'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : m.member_status === 'INVITED'
                              ? 'bg-sky-50 text-sky-800 border-sky-200'
                              : 'bg-rose-50 text-rose-800 border-rose-200'
                          }`}
                        >
                          {m.member_status}
                        </span>
                      </td>

                      <td className="py-2.5 px-3">
                        {isOwnerOrAdmin ? (
                          <span className="text-[11px] font-semibold text-emerald-700 inline-flex items-center gap-1">
                            <ShieldCheck className="w-3.5 h-3.5" />
                            Full Company Admin Access (7 / 7)
                          </span>
                        ) : (
                          <div className="flex flex-wrap gap-1">
                            {MODULAR_PERMISSION_DEFS.map((p) =>
                              m.permissions_json[p.key] ? (
                                <span
                                  key={p.key}
                                  className="px-1.5 py-0.5 rounded-[4px] bg-[#EFF6FF] text-[#1E40AF] border border-blue-200 text-[10px] font-medium"
                                >
                                  {p.label}
                                </span>
                              ) : null
                            )}
                            {activePermCount === 0 && (
                              <span className="text-[11px] text-[#94A3B8]">No write permissions</span>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="py-2.5 px-4 text-right">
                        {!isOwnerOrAdmin ? (
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleOpenEditPermissions(m)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 bg-white hover:bg-[#F1F5F9] border border-[#CBD5E1] rounded-[5px] text-[11px] font-semibold text-[#0F172A] cursor-pointer"
                            >
                              <Edit2 className="w-3 h-3" />
                              <span>Permissions</span>
                            </button>
                            <button
                              type="button"
                              disabled={togglingId === m.id}
                              onClick={() => handleToggleMemberStatus(m)}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 border rounded-[5px] text-[11px] font-semibold cursor-pointer disabled:opacity-50 ${
                                m.member_status === 'ACTIVE'
                                  ? 'bg-white hover:bg-rose-50 border-rose-200 text-rose-700'
                                  : 'bg-white hover:bg-emerald-50 border-emerald-200 text-emerald-700'
                              }`}
                            >
                              <Power className="w-3 h-3" />
                              <span>{m.member_status === 'ACTIVE' ? 'Suspend' : 'Activate'}</span>
                            </button>
                          </div>
                        ) : (
                          <span className="text-[10px] text-[#94A3B8] font-medium">Primary Admin</span>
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

      {/* ADD EMPLOYEE DRAWER (Calls Edge Function: admin-manage-staff) */}
      {showInviteDrawer && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex justify-end">
          <div className="bg-white w-full max-w-lg h-full border-l border-[#E2E8F0] flex flex-col">
            <div className="px-5 py-3.5 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between">
              <div className="flex items-center gap-2">
                <UserPlus className="w-4 h-4 text-[#2563EB]" />
                <div>
                  <h2 className="text-[14px] font-bold text-[#0F172A]">Add Employee &amp; Assign Role</h2>
                  <p className="text-[11px] text-[#64748B]">
                    Uses seat {usedSeats + 1} of {maxUsers} (zero signup rate-limits)
                  </p>
                </div>
              </div>
              <button type="button" onClick={() => setShowInviteDrawer(false)} className="text-[#64748B] hover:text-[#0F172A] cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleInviteSubmit} className="flex-1 overflow-y-auto p-5 space-y-4">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[#334155] mb-1">Full Name *</label>
                  <input
                    type="text"
                    required
                    value={inviteForm.full_name}
                    onChange={(e) => setInviteForm({ ...inviteForm, full_name: e.target.value })}
                    placeholder="e.g. Rahul Sharma"
                    className="w-full border border-[#CBD5E1] rounded-[6px] px-2.5 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#334155] mb-1">Username *</label>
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
                    className="w-full font-mono border border-[#CBD5E1] rounded-[6px] px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[#334155] mb-1">PIN or Basic Password *</label>
                  <input
                    type="text"
                    required
                    minLength={4}
                    maxLength={64}
                    value={inviteForm.password}
                    onChange={(e) => setInviteForm({ ...inviteForm, password: e.target.value })}
                    placeholder="e.g. 1234 or rahul12"
                    title={STAFF_PIN_POLICY_HINT}
                    className="w-full font-mono border border-[#CBD5E1] rounded-[6px] px-2.5 py-1.5 text-xs"
                  />
                  <div className="text-[10px] text-[#64748B] mt-1">{STAFF_PIN_POLICY_HINT}</div>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#334155] mb-1">
                    Email (Optional — leave blank for Username-only login)
                  </label>
                  <input
                    type="email"
                    value={inviteForm.email}
                    onChange={(e) => setInviteForm({ ...inviteForm, email: e.target.value })}
                    placeholder="Optional"
                    className="w-full border border-[#CBD5E1] rounded-[6px] px-2.5 py-1.5 text-xs"
                  />
                </div>
              </div>

              {/* One-Click Role Templates */}
              <div className="space-y-2">
                <span className="text-[11px] font-bold text-[#0F172A] uppercase tracking-wider">
                  One-Click Role Templates
                </span>
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                  {TEMPLATE_KEYS.map((key) => {
                    const tpl = ROLE_TEMPLATES[key];
                    const selected = inviteTemplate === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleSelectInviteTemplate(key)}
                        className={`p-2.5 rounded-[6px] border text-left transition cursor-pointer ${
                          selected
                            ? 'bg-[#EFF6FF] border-[#2563EB] text-[#0F172A]'
                            : 'bg-white border-[#E2E8F0] hover:bg-[#F8FAFC] text-[#334155]'
                        }`}
                      >
                        <div className="font-bold text-[11px]">{tpl.label}</div>
                        <div className="text-[10px] text-[#64748B] mt-0.5 leading-snug">{tpl.description}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Granular Checkboxes */}
              <div className="border border-[#E2E8F0] rounded-[8px] overflow-hidden">
                <div className="px-3 py-2 bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-bold text-[#334155] uppercase tracking-wider">
                  Fine-Tune Modular Permissions (`permissions_json`)
                </div>
                <div className="divide-y divide-[#E2E8F0]">
                  {MODULAR_PERMISSION_DEFS.map((perm) => (
                    <label
                      key={perm.key}
                      className="flex items-start gap-2.5 p-2.5 bg-white hover:bg-[#F8FAFC] cursor-pointer"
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
                        <div className="font-semibold text-[#0F172A] text-[12px]">{perm.label}</div>
                        <div className="text-[10px] text-[#64748B]">{perm.desc}</div>
                      </div>
                    </label>
                  ))}
                </div>
              </div>

              <div className="pt-3 border-t border-[#E2E8F0] flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowInviteDrawer(false)}
                  className="px-4 py-1.5 rounded-[6px] bg-white border border-[#CBD5E1] text-[#334155] font-semibold text-xs cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isInviting || seatsFull}
                  className="px-5 py-1.5 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {isInviting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <UserPlus className="w-3.5 h-3.5" />}
                  <span>{isInviting ? 'Creating Account...' : 'Create Staff Account'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* EDIT PERMISSIONS MODAL */}
      {editingMember && (
        <div className="fixed inset-0 bg-slate-900/40 z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-[#E2E8F0] rounded-[10px] max-w-lg w-full overflow-hidden flex flex-col">
            <div className="px-4 py-3 bg-[#F8FAFC] border-b border-[#E2E8F0] flex items-center justify-between">
              <div>
                <h2 className="text-[14px] font-bold text-[#0F172A]">Edit Permissions: {editingMember.full_name}</h2>
                <p className="text-[11px] text-[#64748B] font-mono">{editingMember.email}</p>
              </div>
              <button type="button" onClick={() => setEditingMember(null)} className="text-[#64748B] hover:text-[#0F172A] cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 space-y-3 max-h-[70vh] overflow-y-auto">
              <div className="flex flex-wrap gap-1.5">
                {TEMPLATE_KEYS.map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setEditPermissions({ ...ROLE_TEMPLATES[key].permissions })}
                    className="px-2.5 py-1 rounded-[5px] bg-[#F1F5F9] hover:bg-[#EFF6FF] hover:text-[#2563EB] border border-[#E2E8F0] text-[11px] font-semibold cursor-pointer"
                  >
                    Apply {ROLE_TEMPLATES[key].label}
                  </button>
                ))}
              </div>

              <div className="border border-[#E2E8F0] rounded-[8px] divide-y divide-[#E2E8F0]">
                {MODULAR_PERMISSION_DEFS.map((perm) => (
                  <label key={perm.key} className="flex items-start gap-2.5 p-2.5 hover:bg-[#F8FAFC] cursor-pointer">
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
                      <div className="font-semibold text-[#0F172A] text-[12px]">{perm.label}</div>
                      <div className="text-[10px] text-[#64748B]">{perm.desc}</div>
                    </div>
                  </label>
                ))}
              </div>
            </div>

            <div className="px-4 py-3 bg-[#F8FAFC] border-t border-[#E2E8F0] flex items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => setEditingMember(null)}
                className="px-4 py-1.5 rounded-[6px] bg-white border border-[#CBD5E1] text-[#334155] font-semibold text-xs cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveMemberPermissions}
                disabled={isUpdatingPerms}
                className="px-4 py-1.5 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white font-semibold text-xs inline-flex items-center gap-1.5 cursor-pointer"
              >
                {isUpdatingPerms && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Save Permissions</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function SettingsStaffPage() {
  return (
    <ModuleErrorBoundary moduleName="Team & Permissions">
      <TeamAndPermissionsContent />
    </ModuleErrorBoundary>
  );
}
