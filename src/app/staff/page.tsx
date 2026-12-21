'use client';

import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import React, { useState } from 'react';
import Link from 'next/link';
import { 
  Users, 
  UserPlus, 
  ShieldCheck, 
  KeyRound, 
  Check, 
  X, 
  Edit2, 
  Trash2, 
  ArrowLeft, 
  AlertCircle,
  Lock,
  Phone,
  Mail,
  CheckCircle2,
  ShieldAlert
} from 'lucide-react';
import { useStaffRole, StaffMember, StaffRoleType, StaffPermissions, ROLE_PRESETS } from '@/context/StaffRoleContext';
import { useTenantConfig } from '@/context/TenantConfigContext';
import SecurityPinManager from '@/components/admin/SecurityPinManager';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { deleteStaffMemberAtomic } from '@/lib/offline-store';

const ROLE_COLORS: Record<StaffRoleType, { bg: string; text: string; border: string }> = {
  OWNER: { bg: 'bg-amber-50', text: 'text-amber-800', border: 'border-amber-300' },
  ACCOUNTANT: { bg: 'bg-blue-50', text: 'text-blue-800', border: 'border-blue-300' },
  COUNTER_STAFF: { bg: 'bg-emerald-50', text: 'text-emerald-800', border: 'border-emerald-300' },
  WAREHOUSE_DISPATCH: { bg: 'bg-purple-50', text: 'text-purple-800', border: 'border-purple-300' },
  CUSTOM: { bg: 'bg-slate-100', text: 'text-slate-800', border: 'border-slate-300' },
};

function StaffManagementPageContent() {
  const { activeStore } = useTenantConfig();
  const { activeStaff, staffMembers, hasPermission, isCompanyAdmin, refreshStaffList, switchActiveStaff, setApprovalPin } = useStaffRole();
  const isOwner = activeStaff?.role === 'OWNER' || isCompanyAdmin;

  // Modals
  const [showAddEditModal, setShowAddEditModal] = useState(false);
  const [editingStaff, setEditingStaff] = useState<StaffMember | null>(null);
  const [staffToDelete, setStaffToDelete] = useState<StaffMember | null>(null);
  const [isDeletingStaff, setIsDeletingStaff] = useState(false);
  const [showOwnerPinModal, setShowOwnerPinModal] = useState(false);

  // Form State
  const [formData, setFormData] = useState<{
    name: string;
    username: string;
    email: string;
    phone: string;
    pin_code: string;
    role: StaffRoleType;
    custom_permissions: StaffPermissions;
    is_active: boolean;
  }>({
    name: '',
    username: '',
    email: '',
    phone: '',
    pin_code: '',
    role: 'COUNTER_STAFF',
    custom_permissions: { ...ROLE_PRESETS.COUNTER_STAFF },
    is_active: true,
  });

  // Change Owner PIN Form
  const [newOwnerPin, setNewOwnerPin] = useState('');
  const [confirmOwnerPin, setConfirmOwnerPin] = useState('');
  const [pinChangeMsg, setPinChangeMsg] = useState<{ text: string; isError: boolean } | null>(null);

  // Notice / Status
  const [statusMsg, setStatusMsg] = useState<{ text: string; isError: boolean } | null>(null);
  const [isSaving, setIsSaving] = useState(false);

  // Guard access: only staff with can_manage_staff or OWNER
  const canManage = hasPermission('can_manage_staff') || activeStaff.role === 'OWNER';

  const handleOpenAddModal = () => {
    setEditingStaff(null);
    setFormData({
      name: '',
      username: '',
      email: '',
      phone: '',
      pin_code: '',
      role: 'COUNTER_STAFF',
      custom_permissions: { ...ROLE_PRESETS.COUNTER_STAFF },
      is_active: true,
    });
    setShowAddEditModal(true);
  };

  const handleOpenEditModal = (staff: StaffMember) => {
    setEditingStaff(staff);
    setFormData({
      name: staff.name,
      username: staff.username,
      email: staff.email || '',
      phone: staff.phone || '',
      pin_code: staff.pin_code || '',
      role: staff.role,
      custom_permissions: { ...staff.custom_permissions },
      is_active: staff.is_active,
    });
    setShowAddEditModal(true);
  };

  const handleRolePresetChange = (role: StaffRoleType) => {
    const preset = ROLE_PRESETS[role] || ROLE_PRESETS.COUNTER_STAFF;
    setFormData((prev) => ({
      ...prev,
      role,
      custom_permissions: { ...preset },
    }));
  };

  const handleTogglePermission = (key: keyof StaffPermissions) => {
    setFormData((prev) => ({
      ...prev,
      role: 'CUSTOM', // When manually toggling, switch role to CUSTOM
      custom_permissions: {
        ...prev.custom_permissions,
        [key]: !prev.custom_permissions[key],
      },
    }));
  };

  const handleTogglePaymentMode = (mode: 'CASH' | 'UPI' | 'CREDIT' | 'BANK_TRANSFER') => {
    setFormData((prev) => {
      const current = prev.custom_permissions.allowed_payment_modes || ['CASH', 'UPI'];
      const updated = current.includes(mode)
        ? current.filter((m) => m !== mode)
        : [...current, mode];
      return {
        ...prev,
        role: 'CUSTOM',
        custom_permissions: {
          ...prev.custom_permissions,
          allowed_payment_modes: updated,
        },
      };
    });
  };

  const handleSaveStaff = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!formData.name.trim() || !formData.username.trim()) {
      setStatusMsg({ text: 'Name and Username are required.', isError: true });
      return;
    }

    setIsSaving(true);
    setStatusMsg(null);

    const payload = {
      id: editingStaff?.id,
      store_id: activeStore.id,
      name: formData.name.trim(),
      username: formData.username.trim(),
      email: formData.email.trim() || null,
      phone: formData.phone.trim() || null,
      pin_code: formData.pin_code.trim() || Math.floor(1000 + Math.random() * 9000).toString(),
      role: formData.role,
      custom_permissions: formData.custom_permissions,
      is_active: formData.is_active,
    };

    try {
      if (isSupabaseConfigured() && supabase) {
        const { error } = await supabase.rpc('upsert_staff_member_atomic', {
          p_payload: payload,
        });
        if (error) throw error;
      }

      await refreshStaffList();
      setShowAddEditModal(false);
      setStatusMsg({
        text: `✓ Staff member "${formData.name}" saved successfully.`,
        isError: false,
      });
      setTimeout(() => setStatusMsg(null), 4000);
    } catch (err: any) {
      setStatusMsg({
        text: `Error saving staff member: ${err.message || err}`,
        isError: true,
      });
    } finally {
      setIsSaving(false);
    }
  };

  const handleConfirmDeleteStaff = async () => {
    if (!staffToDelete) return;
    setIsDeletingStaff(true);
    try {
      const res = await deleteStaffMemberAtomic(staffToDelete.id, activeStore?.id);
      if (!res.success) {
        setStatusMsg({
          text: `Failed to remove "${staffToDelete.name}": ${res.error || 'Server rejected deletion.'}`,
          isError: true,
        });
        return;
      }
      const deletedName = staffToDelete.name;
      setStaffToDelete(null);
      await refreshStaffList();
      setStatusMsg({
        text: `✓ Removed staff member "${deletedName}" cleanly.`,
        isError: false,
      });
      setTimeout(() => setStatusMsg(null), 4000);
    } catch (err: any) {
      setStatusMsg({
        text: `Error removing staff member: ${err.message || err}`,
        isError: true,
      });
    } finally {
      setIsDeletingStaff(false);
    }
  };

  const handleUpdateOwnerPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newOwnerPin.length < 4 || newOwnerPin.length > 6) {
      setPinChangeMsg({ text: 'PIN must be between 4 and 6 digits.', isError: true });
      return;
    }
    if (newOwnerPin !== confirmOwnerPin) {
      setPinChangeMsg({ text: 'PINs do not match.', isError: true });
      return;
    }

    try {
      const res = await setApprovalPin(newOwnerPin.trim());
      if (res.success) {
        setPinChangeMsg({ text: '✓ Manager Approval PIN updated & enforced successfully.', isError: false });
        setTimeout(() => {
          setShowOwnerPinModal(false);
          setPinChangeMsg(null);
          setNewOwnerPin('');
          setConfirmOwnerPin('');
        }, 1500);
      } else {
        setPinChangeMsg({ text: res.message || 'Failed to update PIN', isError: true });
      }
    } catch (err: any) {
      setPinChangeMsg({ text: `Failed to update PIN: ${err.message || err}`, isError: true });
    }
  };

  return (
    <div className="flex-1 bg-slate-100 flex flex-col overflow-y-auto text-[15px] select-none">
      {/* Top Header */}
      <div className="bg-slate-200/80 border-b-2 border-slate-300 px-6 py-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <Link
            href="/"
            className="p-2 rounded-lg bg-white border border-slate-300 hover:bg-slate-100 text-slate-900 transition-colors"
            title="Return to Billing Counter"
          >
            <ArrowLeft className="w-4 h-4" />
          </Link>
          <div>
            <div className="flex items-center gap-2">
              <Users className="w-5 h-5 text-slate-900" />
              <h1 className="text-[18px] font-bold text-slate-900">Staff &amp; PIN Access</h1>
            </div>
            <p className="text-slate-700 text-[14px] font-medium">
              Manage Memo Security PINs, staff logins, and role permissions for <span className="font-bold text-slate-900">{activeStore.trade_name || activeStore.name}</span>.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2.5">
          <Link
            href="/settings/staff"
            className="px-3 py-1.5 bg-blue-50 hover:bg-blue-100 text-blue-700 font-semibold text-xs rounded-lg border border-blue-200 flex items-center gap-1.5 transition-colors"
          >
            <Users className="w-3.5 h-3.5" />
            <span>Team &amp; Permissions (Seats)</span>
          </Link>
          {canManage && (
            <>
              <button
                onClick={() => setShowOwnerPinModal(true)}
                className="px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-xs rounded-lg border border-slate-300 flex items-center gap-1.5 transition-colors"
              >
                <KeyRound className="w-3.5 h-3.5 text-slate-600" />
                <span>Change Owner PIN</span>
              </button>
              <button
                onClick={handleOpenAddModal}
                className="px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold text-xs rounded-lg shadow-sm flex items-center gap-1.5 transition-colors"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>+ Add Staff Member</span>
              </button>
            </>
          )}
        </div>
      </div>

      {isOwner && (
        <div id="memo-pins" className="px-6 pt-5">
          <SecurityPinManager />
        </div>
      )}

      {/* Main Container */}
      <div className="p-6 max-w-6xl w-full mx-auto space-y-5">
        {statusMsg && (
          <div
            className={`p-3 rounded-lg border flex items-center gap-2 text-xs font-semibold ${
              statusMsg.isError
                ? 'bg-red-50 border-red-200 text-red-800'
                : 'bg-emerald-50 border-emerald-200 text-emerald-800'
            }`}
          >
            {statusMsg.isError ? <AlertCircle className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
            <span>{statusMsg.text}</span>
          </div>
        )}

        {!canManage && (
          <div className="p-3 rounded-lg border bg-amber-50 border-amber-200 text-amber-800 flex items-center gap-2 text-xs font-semibold">
            <ShieldAlert className="w-4 h-4 text-amber-600 flex-shrink-0" />
            <span>Read-Only View: You do not have permissions to create or modify staff members or change security PINs.</span>
          </div>
        )}

        {/* Staff Switcher Card for Testing & Counter Use */}
        <div className="bg-gradient-to-r from-blue-50 to-indigo-50 border border-blue-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3 shadow-sm">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-blue-600 text-white rounded-lg shadow-sm">
              <ShieldCheck className="w-5 h-5" />
            </div>
            <div>
              <div className="text-[10px] font-bold uppercase tracking-wider text-blue-600">Active Logged-In Staff Profile</div>
              <div className="text-sm font-bold text-slate-900 flex items-center gap-2">
                <span>{activeStaff.name}</span>
                <span className={`text-[10px] px-2 py-0.5 rounded font-bold uppercase border ${ROLE_COLORS[activeStaff.role]?.bg} ${ROLE_COLORS[activeStaff.role]?.text} ${ROLE_COLORS[activeStaff.role]?.border}`}>
                  {activeStaff.role.replace('_', ' ')}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <span className="text-xs text-slate-600 font-medium">Quick Switch Staff:</span>
            <select
              value={activeStaff.id}
              onChange={(e) => switchActiveStaff(e.target.value)}
              className="bg-white border border-slate-300 rounded-lg px-3 py-1.5 text-xs font-semibold text-slate-800 shadow-sm focus:ring-2 focus:ring-blue-500 cursor-pointer"
            >
              {staffMembers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name} ({s.role.replace('_', ' ')})
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Staff Roster Table */}
        <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
          <div className="px-5 py-3 border-b border-slate-200 bg-slate-50 flex items-center justify-between">
            <h2 className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Authorized Staff Members ({staffMembers.length})
            </h2>
          </div>

          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/60 text-slate-500 text-[11px] font-bold">
                <th className="py-2.5 px-4">Staff Member</th>
                <th className="py-2.5 px-4">Username & PIN</th>
                <th className="py-2.5 px-4">Role Badge</th>
                <th className="py-2.5 px-4">Allowed Payment Modes</th>
                <th className="py-2.5 px-4">Key Permissions</th>
                <th className="py-2.5 px-4 text-center">Status</th>
                {canManage && <th className="py-2.5 px-4 text-right">Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {staffMembers.map((staff) => {
                const perms = staff.custom_permissions || {};
                const colors = ROLE_COLORS[staff.role] || ROLE_COLORS.COUNTER_STAFF;

                return (
                  <tr key={staff.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3 px-4">
                      <div className="font-bold text-slate-900 text-xs">{staff.name}</div>
                      <div className="text-[10px] text-slate-400 flex items-center gap-2 mt-0.5">
                        {staff.phone && <span className="flex items-center gap-0.5"><Phone className="w-3 h-3" />{staff.phone}</span>}
                        {staff.email && <span className="flex items-center gap-0.5"><Mail className="w-3 h-3" />{staff.email}</span>}
                      </div>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-slate-700">
                      <div>@{staff.username}</div>
                      <div className="text-[10px] text-slate-400">PIN: ••••</div>
                    </td>
                    <td className="py-3 px-4">
                      <span className={`inline-flex px-2 py-0.5 rounded text-[10px] font-bold uppercase border ${colors.bg} ${colors.text} ${colors.border}`}>
                        {staff.role.replace('_', ' ')}
                      </span>
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex flex-wrap gap-1">
                        {(perms.allowed_payment_modes || ['CASH', 'UPI']).map((m) => (
                          <span key={m} className="bg-slate-100 text-slate-700 text-[9px] font-semibold px-1.5 py-0.5 rounded border border-slate-200">
                            {m}
                          </span>
                        ))}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <div className="flex flex-wrap gap-1 max-w-xs">
                        {perms.can_override_rates && (
                          <span className="bg-amber-50 text-amber-800 text-[9px] font-semibold px-1.5 py-0.5 rounded border border-amber-200">
                            Rate Override
                          </span>
                        )}
                        {perms.can_override_credit_lock && (
                          <span className="bg-rose-50 text-rose-800 text-[9px] font-semibold px-1.5 py-0.5 rounded border border-rose-200">
                            Credit Bypass
                          </span>
                        )}
                        {perms.can_view_financial_reports && (
                          <span className="bg-blue-50 text-blue-800 text-[9px] font-semibold px-1.5 py-0.5 rounded border border-blue-200">
                            P&L / Reports
                          </span>
                        )}
                        {perms.can_void_estimate_memo && (
                          <span className="bg-purple-50 text-purple-800 text-[9px] font-semibold px-1.5 py-0.5 rounded border border-purple-200">
                            Void Memo
                          </span>
                        )}
                        {perms.can_view_all_bills ? (
                          <span className="bg-emerald-50 text-emerald-800 text-[9px] font-semibold px-1.5 py-0.5 rounded border border-emerald-200">
                            All Bills
                          </span>
                        ) : (
                          <span className="bg-slate-100 text-slate-600 text-[9px] font-semibold px-1.5 py-0.5 rounded border border-slate-200">
                            Own Bills Only
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="py-3 px-4 text-center">
                      <span className={`inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded-full ${staff.is_active ? 'bg-emerald-100 text-emerald-800' : 'bg-red-100 text-red-800'}`}>
                        <span className={`w-1.5 h-1.5 rounded-full ${staff.is_active ? 'bg-emerald-600' : 'bg-red-600'}`} />
                        {staff.is_active ? 'Active' : 'Inactive'}
                      </span>
                    </td>
                    {canManage && (
                      <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => handleOpenEditModal(staff)}
                          className="px-2.5 py-1 bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 rounded border border-slate-300 font-semibold text-xs inline-flex items-center gap-1 transition-colors cursor-pointer"
                        >
                          <Edit2 className="w-3 h-3" />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => setStaffToDelete(staff)}
                          className="px-2.5 py-1 bg-white hover:bg-red-50 text-red-600 hover:text-red-700 rounded border border-red-200 font-semibold text-xs inline-flex items-center gap-1 transition-colors cursor-pointer"
                          title="Remove Staff Member"
                        >
                          <Trash2 className="w-3 h-3" />
                          <span>Delete</span>
                        </button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>

      {isOwner && (
        <div id="memo-pins" className="px-6 pt-5">
          <SecurityPinManager />
        </div>
      )}

      {/* Delete Staff Confirmation Modal */}
      {staffToDelete && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 select-none backdrop-blur-[2px]">
          <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-md overflow-hidden">
            <div className="bg-red-600 px-5 py-3 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Trash2 className="w-4 h-4" />
                <h2 className="text-sm font-bold">Remove Staff Member?</h2>
              </div>
              <button
                type="button"
                disabled={isDeletingStaff}
                onClick={() => setStaffToDelete(null)}
                className="text-red-100 hover:text-white p-1 rounded cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs text-slate-700">
              <p>
                Remove <strong>{staffToDelete.name}</strong> (<span className="font-mono">@{staffToDelete.username}</span>) from active counter logins?
              </p>
              <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded p-2 font-medium">
                Past invoice attribution and audit logs are preserved cleanly. At least one active OWNER profile must remain.
              </p>
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={isDeletingStaff}
                  onClick={() => setStaffToDelete(null)}
                  className="px-3.5 py-1.5 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isDeletingStaff}
                  onClick={handleConfirmDeleteStaff}
                  className="px-4 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded font-bold inline-flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>{isDeletingStaff ? 'Removing...' : 'Yes, Remove Staff'}</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Staff Modal */}
      {showAddEditModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 select-none backdrop-blur-[2px]">
          <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-2xl overflow-hidden animate-in fade-in zoom-in-95 duration-150 flex flex-col max-h-[90vh]">
            <div className="bg-slate-900 px-5 py-3 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Users className="w-4 h-4 text-blue-400" />
                <h2 className="text-sm font-bold">{editingStaff ? 'Edit Staff Member' : 'Add New Staff Member'}</h2>
              </div>
              <button
                onClick={() => setShowAddEditModal(false)}
                className="text-slate-400 hover:text-white p-1 rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleSaveStaff} className="p-5 overflow-y-auto space-y-4 flex-1">
              {/* Profile Details */}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Full Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={formData.name}
                    onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-300 rounded p-2 text-xs font-medium focus:bg-white focus:border-blue-600 focus:outline-none"
                    placeholder="e.g. Ramesh Patel"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Username (Login) <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    value={formData.username}
                    onChange={(e) => setFormData({ ...formData, username: e.target.value.toLowerCase().replace(/\s+/g, '') })}
                    className="w-full bg-slate-50 border border-slate-300 rounded p-2 text-xs font-mono font-medium focus:bg-white focus:border-blue-600 focus:outline-none"
                    placeholder="e.g. ramesh"
                  />
                </div>
              </div>

              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Phone Number</label>
                  <input
                    type="text"
                    value={formData.phone}
                    onChange={(e) => setFormData({ ...formData, phone: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-300 rounded p-2 text-xs font-medium focus:bg-white focus:border-blue-600 focus:outline-none"
                    placeholder="e.g. 9820012345"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Email Address</label>
                  <input
                    type="email"
                    value={formData.email}
                    onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                    className="w-full bg-slate-50 border border-slate-300 rounded p-2 text-xs font-medium focus:bg-white focus:border-blue-600 focus:outline-none"
                    placeholder="e.g. ramesh@store.com"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Quick PIN (4 Digits) <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="password"
                    maxLength={6}
                    required
                    value={formData.pin_code}
                    onChange={(e) => setFormData({ ...formData, pin_code: e.target.value.replace(/\D/g, '') })}
                    className="w-full bg-slate-50 border border-slate-300 rounded p-2 text-xs font-mono font-bold focus:bg-white focus:border-blue-600 focus:outline-none text-center"
                    placeholder="4-digit PIN"
                  />
                </div>
              </div>

              {/* Role Preset Selector */}
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1.5">
                  Role Preset (Auto-Configures Permissions)
                </label>
                <div className="grid grid-cols-4 gap-2">
                  {(['OWNER', 'ACCOUNTANT', 'COUNTER_STAFF', 'WAREHOUSE_DISPATCH'] as StaffRoleType[]).map((r) => {
                    const isSelected = formData.role === r;
                    const colors = ROLE_COLORS[r];
                    return (
                      <button
                        key={r}
                        type="button"
                        onClick={() => handleRolePresetChange(r)}
                        className={`p-2.5 rounded-lg border text-left transition-all ${
                          isSelected
                            ? `${colors.bg} ${colors.border} ring-2 ring-blue-500 shadow-sm`
                            : 'bg-white border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        <div className={`text-[11px] font-bold ${colors.text}`}>{r.replace('_', ' ')}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Granular Permission Matrix */}
              <div className="border border-slate-200 rounded-lg p-3 bg-slate-50/50 space-y-3">
                <div className="text-[11px] font-bold text-slate-800 uppercase tracking-wider flex items-center justify-between">
                  <span>Granular Permission Toggles</span>
                  <span className="text-[10px] text-slate-500 font-normal">Editing switches role to CUSTOM</span>
                </div>

                <div className="grid grid-cols-2 gap-2 text-xs">
                  <label className="flex items-center gap-2 p-1.5 rounded hover:bg-white cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formData.custom_permissions.can_create_bills}
                      onChange={() => handleTogglePermission('can_create_bills')}
                      className="rounded text-blue-600"
                    />
                    <span>Create Bills (Tax Invoice & Memo)</span>
                  </label>

                  <label className="flex items-center gap-2 p-1.5 rounded hover:bg-white cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formData.custom_permissions.can_override_rates}
                      onChange={() => handleTogglePermission('can_override_rates')}
                      className="rounded text-blue-600"
                    />
                    <span>Override Item Rates / Discounts</span>
                  </label>

                  <label className="flex items-center gap-2 p-1.5 rounded hover:bg-white cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formData.custom_permissions.can_override_credit_lock}
                      onChange={() => handleTogglePermission('can_override_credit_lock')}
                      className="rounded text-blue-600"
                    />
                    <span>Override Customer Credit Hold</span>
                  </label>

                  <label className="flex items-center gap-2 p-1.5 rounded hover:bg-white cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formData.custom_permissions.can_log_payments}
                      onChange={() => handleTogglePermission('can_log_payments')}
                      className="rounded text-blue-600"
                    />
                    <span>Log Part Payments (F6 Receipts)</span>
                  </label>

                  <label className="flex items-center gap-2 p-1.5 rounded hover:bg-white cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formData.custom_permissions.can_void_estimate_memo}
                      onChange={() => handleTogglePermission('can_void_estimate_memo')}
                      className="rounded text-blue-600"
                    />
                    <span>Void Estimate Memos (Alt+D)</span>
                  </label>

                  <label className="flex items-center gap-2 p-1.5 rounded hover:bg-white cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formData.custom_permissions.can_view_all_bills}
                      onChange={() => handleTogglePermission('can_view_all_bills')}
                      className="rounded text-blue-600"
                    />
                    <span>View All Staff Bills (vs Own Only)</span>
                  </label>

                  <label className="flex items-center gap-2 p-1.5 rounded hover:bg-white cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formData.custom_permissions.can_view_financial_reports}
                      onChange={() => handleTogglePermission('can_view_financial_reports')}
                      className="rounded text-blue-600"
                    />
                    <span>View Financial Reports & P&L</span>
                  </label>

                  <label className="flex items-center gap-2 p-1.5 rounded hover:bg-white cursor-pointer">
                    <input
                      type="checkbox"
                      checked={formData.custom_permissions.can_manage_stock}
                      onChange={() => handleTogglePermission('can_manage_stock')}
                      className="rounded text-blue-600"
                    />
                    <span>Manage Stock & Purchases</span>
                  </label>
                </div>

                {/* Payment Modes Allowed */}
                <div className="pt-2 border-t border-slate-200">
                  <div className="text-[10px] font-bold text-slate-600 uppercase mb-1">Permitted Payment Tender Modes:</div>
                  <div className="flex gap-2">
                    {(['CASH', 'UPI', 'CREDIT', 'BANK_TRANSFER'] as const).map((mode) => {
                      const allowed = (formData.custom_permissions.allowed_payment_modes || ['CASH', 'UPI']).includes(mode);
                      return (
                        <button
                          key={mode}
                          type="button"
                          onClick={() => handleTogglePaymentMode(mode)}
                          className={`px-2.5 py-1 rounded text-[11px] font-semibold border transition-all ${
                            allowed
                              ? 'bg-blue-600 text-white border-blue-600'
                              : 'bg-white text-slate-600 border-slate-300 hover:bg-slate-50'
                          }`}
                        >
                          {mode}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Status active checkbox */}
              <div className="flex items-center gap-2 pt-1">
                <input
                  type="checkbox"
                  id="staff-active"
                  checked={formData.is_active}
                  onChange={(e) => setFormData({ ...formData, is_active: e.target.checked })}
                  className="rounded text-blue-600"
                />
                <label htmlFor="staff-active" className="text-xs font-semibold text-slate-800 cursor-pointer">
                  Account Active (Permitted to log in and create bills)
                </label>
              </div>

              {/* Footer Buttons */}
              <div className="pt-3 border-t border-slate-200 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setShowAddEditModal(false)}
                  className="px-4 py-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSaving}
                  className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg text-xs font-bold shadow-sm disabled:opacity-50"
                >
                  {isSaving ? 'Saving...' : 'Save Staff Member'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Change Owner PIN Modal */}
      {showOwnerPinModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 select-none backdrop-blur-[2px]">
          <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-sm overflow-hidden animate-in fade-in zoom-in-95 duration-150">
            <div className="bg-gradient-to-r from-red-600 to-rose-700 px-5 py-3 text-white flex items-center justify-between">
              <div className="flex items-center gap-2">
                <KeyRound className="w-4 h-4 text-white" />
                <h2 className="text-sm font-bold">Update Master Owner PIN</h2>
              </div>
              <button
                onClick={() => setShowOwnerPinModal(false)}
                className="text-white/80 hover:text-white p-1 rounded"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleUpdateOwnerPin} className="p-5 space-y-4">
              <p className="text-xs text-slate-500">
                This PIN authorizes rate overrides, credit hold bypasses, and memo voids across all billing counters.
              </p>

              {pinChangeMsg && (
                <div
                  className={`p-2 rounded text-xs font-semibold ${
                    pinChangeMsg.isError
                      ? 'bg-red-50 text-red-700 border border-red-200'
                      : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  }`}
                >
                  {pinChangeMsg.text}
                </div>
              )}

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">New 4-Digit Owner PIN</label>
                <input
                  type="password"
                  maxLength={6}
                  required
                  value={newOwnerPin}
                  onChange={(e) => setNewOwnerPin(e.target.value.replace(/\D/g, ''))}
                  className="w-full bg-slate-50 border border-slate-300 rounded p-2 text-center font-mono font-bold text-lg tracking-widest focus:bg-white focus:border-red-600 focus:outline-none"
                  placeholder="••••"
                  autoFocus
                />
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Confirm New PIN</label>
                <input
                  type="password"
                  maxLength={6}
                  required
                  value={confirmOwnerPin}
                  onChange={(e) => setConfirmOwnerPin(e.target.value.replace(/\D/g, ''))}
                  className="w-full bg-slate-50 border border-slate-300 rounded p-2 text-center font-mono font-bold text-lg tracking-widest focus:bg-white focus:border-red-600 focus:outline-none"
                  placeholder="••••"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowOwnerPinModal(false)}
                  className="px-4 py-2 border border-slate-300 rounded-lg text-xs font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg text-xs font-bold shadow-sm"
                >
                  Update PIN
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}

export default function StaffManagementPage() {
  return (
    <ModuleErrorBoundary moduleName="Staff & Access Control">
      <StaffManagementPageContent />
    </ModuleErrorBoundary>
  );
}
