'use client';

import React, { useState, useEffect, useCallback } from 'react';
import { 
  ShieldCheck, 
  ShieldAlert, 
  KeyRound, 
  Lock, 
  Unlock, 
  Clock, 
  AlertTriangle, 
  CheckCircle2, 
  Eye, 
  EyeOff, 
  RefreshCw, 
  FileText,
  AlertCircle
} from 'lucide-react';
import { useStaffRole } from '@/context/StaffRoleContext';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';

interface AuditLogEntry {
  id: string;
  action: string;
  entity_name: string;
  entity_id: string;
  new_state: any;
  timestamp: string;
}

export default function SecurityPinManager() {
  const { activeStore } = useTenantConfig();
  const { getApprovalPinStatus, setApprovalPin, isCompanyAdmin, membershipRole } = useStaffRole();
  const canConfigureOwnerPin =
    isCompanyAdmin ||
    ['OWNER', 'COMPANY_ADMIN', 'ADMIN'].includes(String(membershipRole || '').toUpperCase());

  const [pinStatus, setPinStatus] = useState<{
    is_pin_configured: boolean;
    is_locked: boolean;
    minutes_remaining: number;
  }>({
    is_pin_configured: false,
    is_locked: false,
    minutes_remaining: 0,
  });
  const [isLoadingStatus, setIsLoadingStatus] = useState(true);

  // Form State
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formMsg, setFormMsg] = useState<{ text: string; isError: boolean } | null>(null);

  // Audit Logs
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [isLoadingLogs, setIsLoadingLogs] = useState(false);

  const fetchStatus = useCallback(async () => {
    setIsLoadingStatus(true);
    try {
      const status = await getApprovalPinStatus();
      setPinStatus(status);
    } catch (err) {
      console.error('Failed to fetch PIN status:', err);
    } finally {
      setIsLoadingStatus(false);
    }
  }, [getApprovalPinStatus]);

  const fetchAuditLogs = useCallback(async () => {
    if (!activeStore?.id || !isSupabaseConfigured() || !supabase) return;
    setIsLoadingLogs(true);
    try {
      const { data, error } = await supabase
        .from('audit_logs')
        .select('*')
        .eq('store_id', activeStore.id)
        .in('action', [
          'PIN_CONFIGURED',
          'OWNER_PIN_UPDATED',
          'INVOICE_DELETED_WITH_PIN',
          'PIN_OVERRIDE',
          'PIN_FAILED',
          'PIN_LOCKED',
          'CREDIT_LIMIT_OVERRIDE',
          'CREDIT_LOCK_OVERRIDE',
          'RATE_OVERRIDE',
          'VOID_ESTIMATE_MEMO',
          'STOCK_ADJUSTMENT',
        ])
        .order('timestamp', { ascending: false })
        .limit(20);

      if (!error && data) {
        setAuditLogs(data as AuditLogEntry[]);
      }
    } catch (err) {
      console.error('Failed to fetch security audit logs:', err);
    } finally {
      setIsLoadingLogs(false);
    }
  }, [activeStore?.id]);

  useEffect(() => {
    fetchStatus();
    fetchAuditLogs();
  }, [fetchStatus, fetchAuditLogs]);

  const handleSavePin = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormMsg(null);

    if (!canConfigureOwnerPin) {
      setFormMsg({
        text: 'Only Store Owner or Company Admin may set or change the Owner Approval PIN.',
        isError: true,
      });
      return;
    }

    const cleanPin = newPin.trim();
    if (cleanPin.length < 4 || cleanPin.length > 8 || !/^\d+$/.test(cleanPin)) {
      setFormMsg({ text: 'Owner Approval PIN must be strictly 4 to 8 numeric digits.', isError: true });
      return;
    }

    if (cleanPin !== confirmPin.trim()) {
      setFormMsg({ text: 'PINs do not match. Please re-enter carefully.', isError: true });
      return;
    }

    setIsSubmitting(true);
    try {
      const res = await setApprovalPin(cleanPin);
      if (res.success) {
        setFormMsg({
          text: res.message || 'Owner Approval PIN successfully saved and enforced.',
          isError: false,
        });
        setNewPin('');
        setConfirmPin('');
        await fetchStatus();
        await fetchAuditLogs();
      } else {
        setFormMsg({ text: res.message || 'Failed to set Owner Approval PIN.', isError: true });
      }
    } catch (err: any) {
      setFormMsg({ text: err.message || 'Failed to update Owner Approval PIN.', isError: true });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="space-y-5">
      {/* Overview Banner */}
      <div className="bg-gradient-to-r from-slate-900 to-slate-800 rounded-xl p-5 text-white shadow-sm flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 mb-1">
            <KeyRound className="w-5 h-5 text-amber-400" />
            <h2 className="text-base font-bold">Manager Approval PIN & Zero-Trust Override Gateway</h2>
          </div>
          <p className="text-xs text-slate-300 max-w-2xl leading-relaxed">
            Under zero-trust ERP principles and MCA audit compliance, high-risk overrides (credit limit bypass, manual rate changes, memo voiding, stock adjustments) require an explicit, cryptographic Bcrypt-hashed Manager PIN.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            fetchStatus();
            fetchAuditLogs();
          }}
          disabled={isLoadingStatus || isLoadingLogs}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-700/80 hover:bg-slate-700 active:bg-slate-600 rounded-lg text-xs font-semibold text-slate-200 transition-colors self-start sm:self-auto"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoadingStatus || isLoadingLogs ? 'animate-spin' : ''}`} />
          <span>Refresh Status</span>
        </button>
      </div>

      {/* Status Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        {/* Card 1: Configuration Status */}
        <div className="bg-white border border-slate-300 rounded-xl p-5 shadow-flat-sm flex items-start gap-4">
          <div className={`p-3 rounded-xl ${
            pinStatus.is_pin_configured ? 'bg-emerald-50 text-emerald-600' : 'bg-rose-50 text-rose-600'
          }`}>
            {pinStatus.is_pin_configured ? (
              <ShieldCheck className="w-6 h-6" />
            ) : (
              <ShieldAlert className="w-6 h-6" />
            )}
          </div>
          <div className="flex-1">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Gateway Policy</span>
              <span className={`px-2 py-0.5 rounded text-[10px] font-extrabold uppercase tracking-wide ${
                pinStatus.is_pin_configured 
                  ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' 
                  : 'bg-rose-100 text-rose-800 border border-rose-300'
              }`}>
                {pinStatus.is_pin_configured ? 'ACTIVE & ENFORCED' : 'NOT CONFIGURED (BLOCKED)'}
              </span>
            </div>
            <h3 className="text-sm font-bold text-slate-900 mt-1">
              {pinStatus.is_pin_configured 
                ? 'Owner Approval PIN Configured' 
                : 'Setup-Before-Use Enforced'}
            </h3>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              {pinStatus.is_pin_configured
                ? 'Bill deletion, credit overrides, and manager actions are protected by Bcrypt verification.'
                : 'Deleting saved bills or sensitive overrides is blocked until the Owner configures a 4–8 digit PIN below.'}
            </p>
          </div>
        </div>

        {/* Card 2: Lockout Protection */}
        <div className="bg-white border border-slate-300 rounded-xl p-5 shadow-flat-sm flex items-start gap-4">
          <div className={`p-3 rounded-xl ${
            pinStatus.is_locked ? 'bg-rose-50 text-rose-600' : 'bg-blue-50 text-blue-600'
          }`}>
            {pinStatus.is_locked ? (
              <Lock className="w-6 h-6" />
            ) : (
              <Unlock className="w-6 h-6" />
            )}
          </div>
          <div className="flex-1">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Brute-Force Guard</span>
              <span className={`px-2 py-0.5 rounded text-[10px] font-extrabold uppercase tracking-wide ${
                pinStatus.is_locked 
                  ? 'bg-rose-100 text-rose-800 border border-rose-300' 
                  : 'bg-blue-100 text-blue-800 border border-blue-300'
              }`}>
                {pinStatus.is_locked ? `LOCKED (~${pinStatus.minutes_remaining}m)` : 'NORMAL'}
              </span>
            </div>
            <h3 className="text-sm font-bold text-slate-900 mt-1">
              {pinStatus.is_locked ? 'Security Lockout Active' : 'Automated 15-Min Lockout'}
            </h3>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              {pinStatus.is_locked
                ? `5 consecutive incorrect attempts detected. Override authorization is frozen for ~${pinStatus.minutes_remaining} minutes.`
                : '5 consecutive failed attempts trigger an automatic 15-minute freeze to prevent brute-force attacks.'}
            </p>
          </div>
        </div>
      </div>

      {/* Set / Change PIN Form (OWNER / COMPANY_ADMIN Only) */}
      {canConfigureOwnerPin && (
      <div className="bg-white border border-slate-300 rounded-xl p-5 shadow-flat-sm space-y-4">
        <div className="flex items-center space-x-2 pb-2.5 border-b border-slate-200">
          <KeyRound className="w-4 h-4 text-blue-600" />
          <h3 className="text-sm font-bold text-slate-900">
            {pinStatus.is_pin_configured ? 'Update Owner Approval PIN' : 'Set Owner Approval PIN'}
          </h3>
        </div>

        {formMsg && (
          <div
            className={`p-3 rounded-lg text-xs font-semibold flex items-center space-x-2 ${
              formMsg.isError
                ? 'bg-rose-50 border border-rose-200 text-rose-800'
                : 'bg-emerald-50 border border-emerald-200 text-emerald-800'
            }`}
          >
            {formMsg.isError ? (
              <AlertCircle className="w-4 h-4 flex-shrink-0 text-rose-600" />
            ) : (
              <CheckCircle2 className="w-4 h-4 flex-shrink-0 text-emerald-600" />
            )}
            <span>{formMsg.text}</span>
          </div>
        )}

        <form onSubmit={handleSavePin} className="max-w-xl space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-slate-700 font-bold mb-1 text-xs">
                New Owner Approval PIN <span className="text-red-500">*</span>
              </label>
              <div className="relative">
                <input
                  type={showPin ? 'text' : 'password'}
                  maxLength={8}
                  required
                  value={newPin}
                  onChange={(e) => setNewPin(e.target.value.replace(/\D/g, ''))}
                  placeholder="4–8 numeric digits"
                  className="w-full bg-slate-50 border border-slate-300 rounded p-2.5 text-xs font-mono font-bold tracking-widest text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
                />
                <button
                  type="button"
                  onClick={() => setShowPin(!showPin)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                >
                  {showPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <p className="text-[10px] text-slate-400 mt-1">Between 4 and 8 numeric digits only.</p>
            </div>

            <div>
              <label className="block text-slate-700 font-bold mb-1 text-xs">
                Confirm New PIN <span className="text-red-500">*</span>
              </label>
              <input
                type={showPin ? 'text' : 'password'}
                maxLength={8}
                required
                value={confirmPin}
                onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ''))}
                placeholder="Confirm digits"
                className="w-full bg-slate-50 border border-slate-300 rounded p-2.5 text-xs font-mono font-bold tracking-widest text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <div className="pt-2 flex items-center justify-between">
            <p className="text-[11px] text-slate-500">
              PIN is irreversibly hashed using PostgreSQL <code className="text-slate-700 font-mono">crypt(..., gen_salt(&apos;bf&apos;, 10))</code>.
            </p>
            <button
              type="submit"
              disabled={isSubmitting || newPin.length < 4}
              className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold text-xs rounded-lg shadow-sm flex items-center gap-1.5 transition-all"
            >
              <ShieldCheck className="w-4 h-4" />
              <span>{isSubmitting ? 'Saving PIN...' : 'Save Owner Approval PIN'}</span>
            </button>
          </div>
        </form>
      </div>
      )}

      {/* Security Audit Trail */}
      <div className="bg-white border border-slate-300 rounded-xl p-5 shadow-flat-sm space-y-3">
        <div className="flex items-center justify-between pb-2.5 border-b border-slate-200">
          <div className="flex items-center space-x-2">
            <FileText className="w-4 h-4 text-slate-600" />
            <h3 className="text-sm font-bold text-slate-900">Security Override Audit Trail</h3>
          </div>
          <span className="text-[11px] text-slate-500 font-medium">Recent 20 logged events</span>
        </div>

        {auditLogs.length === 0 ? (
          <div className="py-8 text-center text-slate-400 text-xs">
            {isLoadingLogs ? 'Loading security audit logs...' : 'No security override events recorded yet. Every manager override attempt is permanently logged here.'}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-slate-600 font-bold">
                  <th className="py-2 px-3">Timestamp (IST)</th>
                  <th className="py-2 px-3">Action Type</th>
                  <th className="py-2 px-3">Reference / Target</th>
                  <th className="py-2 px-3">Audit Details</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {auditLogs.map((log) => {
                  const state = log.new_state || {};
                  return (
                    <tr key={log.id} className="hover:bg-slate-50 transition-colors">
                      <td className="py-2 px-3 font-mono text-slate-600 whitespace-nowrap">
                        {new Date(log.timestamp).toLocaleString('en-IN', {
                          day: '2-digit',
                          month: 'short',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                          second: '2-digit',
                        })}
                      </td>
                      <td className="py-2 px-3">
                        <span className={`px-2 py-0.5 rounded text-[10px] font-bold tracking-wide uppercase ${
                          log.action === 'PIN_CONFIGURED' 
                            ? 'bg-blue-100 text-blue-800'
                            : log.action === 'PIN_OVERRIDE'
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-amber-100 text-amber-800'
                        }`}>
                          {log.action}
                        </span>
                      </td>
                      <td className="py-2 px-3 font-mono text-slate-700">
                        {state.action_type || log.entity_name} {state.reference_id ? `(#${state.reference_id})` : ''}
                      </td>
                      <td className="py-2 px-3 text-slate-600 font-mono text-[11px] truncate max-w-xs">
                        {JSON.stringify(state)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
