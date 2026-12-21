'use client';

import React, { useState, useEffect, useCallback } from 'react';
import {
  ShieldCheck,
  ShieldAlert,
  KeyRound,
  Lock,
  Unlock,
  CheckCircle2,
  Eye,
  EyeOff,
  RefreshCw,
  FileText,
  AlertCircle,
  Pencil,
  Trash2,
} from 'lucide-react';
import { useStaffRole } from '@/context/StaffRoleContext';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import {
  validateMemoPinFormat,
  hashMemoPin,
  isSamePinAsStoredOther,
  verifyOldMemoPinChange,
} from '@/lib/memo-pin';
import { enqueueStoreMemoPinsSync } from '@/lib/offline-store';
import { formatUserError } from '@/lib/format-user-error';

interface AuditLogEntry {
  id: string;
  action: string;
  entity_name: string;
  entity_id: string;
  new_state: any;
  timestamp: string;
}

export default function SecurityPinManager() {
  const { activeStore, isReadOnlyLicense, updateCachedMemoPins } = useTenantConfig();
  const { getApprovalPinStatus, isCompanyAdmin, membershipRole } = useStaffRole();
  const canConfigureOwnerPin =
    isCompanyAdmin ||
    ['OWNER', 'COMPANY_ADMIN', 'ADMIN'].includes(String(membershipRole || '').toUpperCase());

  const [pinStatus, setPinStatus] = useState<{
    is_pin_configured: boolean;
    is_locked: boolean;
    minutes_remaining: number;
    has_modify_pin: boolean;
    has_delete_pin: boolean;
    is_legacy_delete_bcrypt: boolean;
  }>({
    is_pin_configured: Boolean(activeStore?.memo_modify_pin_hash || activeStore?.memo_delete_pin_hash || activeStore?.is_pin_configured),
    is_locked: false,
    minutes_remaining: 0,
    has_modify_pin: Boolean(activeStore?.memo_modify_pin_hash),
    has_delete_pin: Boolean(activeStore?.memo_delete_pin_hash || activeStore?.is_legacy_delete_bcrypt),
    is_legacy_delete_bcrypt: Boolean(activeStore?.is_legacy_delete_bcrypt),
  });
  const [isLoadingStatus, setIsLoadingStatus] = useState(true);

  const [oldModifyPin, setOldModifyPin] = useState('');
  const [oldDeletePin, setOldDeletePin] = useState('');
  const [modifyPin, setModifyPin] = useState('');
  const [deletePin, setDeletePin] = useState('');
  const [showModifyPin, setShowModifyPin] = useState(false);
  const [showDeletePin, setShowDeletePin] = useState(false);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [formMsg, setFormMsg] = useState<{ text: string; isError: boolean } | null>(null);

  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [isLoadingLogs, setIsLoadingLogs] = useState(false);

  const fetchStatus = useCallback(async () => {
    setIsLoadingStatus(true);
    try {
      const base = await getApprovalPinStatus();
      let hasMod = Boolean(activeStore?.memo_modify_pin_hash);
      let hasDel = Boolean(activeStore?.memo_delete_pin_hash || activeStore?.is_legacy_delete_bcrypt);
      let isLegacy = Boolean(activeStore?.is_legacy_delete_bcrypt);

      if (
        activeStore?.id &&
        isSupabaseConfigured() &&
        supabase &&
        (typeof navigator === 'undefined' || navigator.onLine)
      ) {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 5000);
        try {
          const { data: cfg } = await supabase
            .rpc('get_store_memo_pin_config', {
              p_store_id: activeStore.id,
            })
            .abortSignal(controller.signal);
          if (cfg && typeof cfg === 'object') {
            hasMod = Boolean((cfg as any).has_modify_pin);
            hasDel = Boolean((cfg as any).has_delete_pin);
            isLegacy = Boolean((cfg as any).is_legacy_delete_bcrypt);
            await Promise.race([
              updateCachedMemoPins(activeStore.id, {
                memo_modify_pin_hash: (cfg as any).memo_modify_pin_hash ?? null,
                memo_delete_pin_hash: (cfg as any).memo_delete_pin_hash ?? null,
                is_legacy_delete_bcrypt: isLegacy,
              }),
              new Promise<void>((resolve) => setTimeout(resolve, 2000)),
            ]);
          }
        } catch {
          // Non-fatal: keep cached PIN status when offline or RPC times out
        } finally {
          clearTimeout(timer);
        }
      }

      setPinStatus({
        is_pin_configured: Boolean(hasMod || hasDel || base.is_pin_configured),
        is_locked: Boolean(base.is_locked),
        minutes_remaining: Number(base.minutes_remaining || 0),
        has_modify_pin: hasMod,
        has_delete_pin: hasDel,
        is_legacy_delete_bcrypt: isLegacy,
      });
    } catch (err) {
      console.error('Failed to fetch PIN status:', err);
    } finally {
      setIsLoadingStatus(false);
    }
  }, [
    activeStore?.id,
    activeStore?.memo_modify_pin_hash,
    activeStore?.memo_delete_pin_hash,
    activeStore?.is_legacy_delete_bcrypt,
    getApprovalPinStatus,
    updateCachedMemoPins,
  ]);

  const fetchAuditLogs = useCallback(async () => {
    if (!activeStore?.id || !isSupabaseConfigured() || !supabase) return;
    setIsLoadingLogs(true);
    try {
      const { data, error } = await supabase
        .from('audit_logs')
        .select('*')
        .eq('store_id', activeStore.id)
        .in('action', [
          'MEMO_PINS_UPDATED',
          'MEMO_MODIFIED_WITH_PIN',
          'MEMO_DELETED_WITH_PIN',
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
    void fetchStatus();
    void fetchAuditLogs();
  }, [fetchStatus, fetchAuditLogs]);

  const handleSaveMemoPins = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormMsg(null);

    if (!canConfigureOwnerPin) {
      setFormMsg({
        text: 'Only Store Owner or Company Admin may set or change Estimate Memo PINs.',
        isError: true,
      });
      return;
    }

    if (isReadOnlyLicense) {
      setFormMsg({
        text: 'Read-Only Support Mode or restricted license: PIN updates are blocked.',
        isError: true,
      });
      return;
    }

    const cleanMod = modifyPin.trim();
    const cleanDel = deletePin.trim();

    if (!cleanMod && !cleanDel) {
      setFormMsg({
        text: 'Enter a 4–6 digit Modify Memo PIN and/or Delete Memo PIN to save.',
        isError: true,
      });
      return;
    }

    if (cleanMod) {
      const check = validateMemoPinFormat(cleanMod);
      if (!check.valid) {
        setFormMsg({ text: `Modify Memo PIN: ${check.error}`, isError: true });
        return;
      }
    }

    if (cleanDel) {
      const check = validateMemoPinFormat(cleanDel);
      if (!check.valid) {
        setFormMsg({ text: `Delete Memo PIN: ${check.error}`, isError: true });
        return;
      }
    }

    if (cleanMod && cleanDel && cleanMod === cleanDel) {
      setFormMsg({
        text: 'Modify PIN and Delete PIN must be different.',
        isError: true,
      });
      return;
    }

    if (!activeStore?.id) {
      setFormMsg({
        text: 'No active store selected.',
        isError: true,
      });
      return;
    }

    const storeId = activeStore.id;
    setIsSubmitting(true);
    try {
      let oldModHash: string | null = null;
      let oldDelHash: string | null = null;

      if (cleanMod && (pinStatus.has_modify_pin || activeStore.memo_modify_pin_hash)) {
        const oldCheck = await verifyOldMemoPinChange({
          storeId,
          action: 'modify',
          oldPinInput: oldModifyPin,
          existingHash: activeStore.memo_modify_pin_hash,
        });
        if (!oldCheck.ok) {
          setFormMsg({ text: oldCheck.error || 'Current Modify PIN is incorrect', isError: true });
          return;
        }
        oldModHash = oldCheck.oldPinHash;
      }

      if (cleanDel && (pinStatus.has_delete_pin || activeStore.memo_delete_pin_hash)) {
        const oldCheck = await verifyOldMemoPinChange({
          storeId,
          action: 'delete',
          oldPinInput: oldDeletePin,
          existingHash: activeStore.memo_delete_pin_hash,
        });
        if (!oldCheck.ok) {
          setFormMsg({ text: oldCheck.error || 'Current Delete PIN is incorrect', isError: true });
          return;
        }
        oldDelHash = oldCheck.oldPinHash;
      }

      if (cleanMod && !cleanDel && activeStore.memo_delete_pin_hash) {
        const collides = await isSamePinAsStoredOther(
          storeId,
          cleanMod,
          'delete',
          activeStore.memo_delete_pin_hash
        );
        if (collides) {
          setFormMsg({
            text: 'Modify PIN and Delete PIN must be different.',
            isError: true,
          });
          return;
        }
      }

      if (cleanDel && !cleanMod && activeStore.memo_modify_pin_hash) {
        const collides = await isSamePinAsStoredOther(
          storeId,
          cleanDel,
          'modify',
          activeStore.memo_modify_pin_hash
        );
        if (collides) {
          setFormMsg({
            text: 'Modify PIN and Delete PIN must be different.',
            isError: true,
          });
          return;
        }
      }

      const [modHash, delHash] = await Promise.all([
        cleanMod ? hashMemoPin(storeId, 'modify', cleanMod) : Promise.resolve(null),
        cleanDel ? hashMemoPin(storeId, 'delete', cleanDel) : Promise.resolve(null),
      ]);

      await Promise.race([
        updateCachedMemoPins(storeId, {
          ...(modHash ? { memo_modify_pin_hash: modHash } : {}),
          ...(delHash ? { memo_delete_pin_hash: delHash, is_legacy_delete_bcrypt: false } : {}),
        }),
        new Promise<void>((_, reject) =>
          setTimeout(() => reject(new Error('Local PIN cache write timed out.')), 2000)
        ),
      ]);

      setPinStatus((prev) => ({
        ...prev,
        is_pin_configured: true,
        has_modify_pin: Boolean(modHash) || prev.has_modify_pin,
        has_delete_pin: Boolean(delHash) || prev.has_delete_pin,
        is_legacy_delete_bcrypt: delHash ? false : prev.is_legacy_delete_bcrypt,
      }));
      setOldModifyPin('');
      setOldDeletePin('');
      setModifyPin('');
      setDeletePin('');
      setFormMsg({
        text: 'Memo PINs saved',
        isError: false,
      });

      // Fire non-blocking cloud sync in the background so UI unlocks immediately (< 50ms)
      void (async () => {
        const isOffline =
          (typeof navigator !== 'undefined' && !navigator.onLine) ||
          !isSupabaseConfigured() ||
          !supabase;

        if (isOffline) {
          try {
            await enqueueStoreMemoPinsSync({
              storeId,
              memo_modify_pin_hash: modHash,
              memo_delete_pin_hash: delHash,
              old_modify_pin_hash: oldModHash,
              old_delete_pin_hash: oldDelHash,
            });
            setFormMsg({
              text: 'PINs saved locally on this device — will sync to cloud automatically when connection stabilizes.',
              isError: false,
            });
          } catch (qErr) {
            console.error('[PIN Cloud Sync Error]', qErr);
          }
          return;
        }

        const controller = new AbortController();
        const timeoutId = setTimeout(() => controller.abort(), 5000);
        try {
          const rpcPromise = supabase
            .rpc('set_store_memo_pins', {
              p_store_id: storeId,
              p_modify_pin: null,
              p_delete_pin: null,
              p_modify_pin_hash: modHash,
              p_delete_pin_hash: delHash,
              p_old_modify_pin_hash: oldModHash,
              p_old_delete_pin_hash: oldDelHash,
            })
            .abortSignal(controller.signal);

          const { error } = await Promise.race([
            rpcPromise,
            new Promise<never>((_, reject) =>
              setTimeout(() => {
                controller.abort();
                reject(new Error('Cloud sync timed out after 5 seconds.'));
              }, 5000)
            ),
          ]);

          if (error) {
            throw error;
          }
          void fetchAuditLogs();
        } catch (syncErr) {
          console.error('[PIN Cloud Sync Error]', syncErr);
          try {
            await enqueueStoreMemoPinsSync({
              storeId,
              memo_modify_pin_hash: modHash,
              memo_delete_pin_hash: delHash,
              old_modify_pin_hash: oldModHash,
              old_delete_pin_hash: oldDelHash,
            });
          } catch (qErr) {
            console.error('[PIN Cloud Sync Error]', qErr);
          }
          setFormMsg({
            text: 'PINs saved locally on this device — will sync to cloud automatically when connection stabilizes.',
            isError: false,
          });
        } finally {
          clearTimeout(timeoutId);
        }
      })();
    } catch (err: any) {
      setFormMsg({ text: formatUserError(err).message, isError: true });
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
            <h2 className="text-base font-bold">Separate Modify &amp; Delete Memo PINs (Online + Offline)</h2>
          </div>
          <p className="text-xs text-slate-300 max-w-2xl leading-relaxed">
            Creating new Estimate Memos and viewing/printing saved memos never require a PIN. Editing any saved Estimate Memo requires the <strong>Modify Memo PIN</strong>, while deleting/cancelling requires a separate <strong>Delete Memo PIN</strong>.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            void fetchStatus();
            void fetchAuditLogs();
          }}
          disabled={isLoadingStatus || isLoadingLogs}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-slate-700/80 hover:bg-slate-700 active:bg-slate-600 rounded-lg text-xs font-semibold text-slate-200 transition-colors self-start sm:self-auto cursor-pointer"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isLoadingStatus || isLoadingLogs ? 'animate-spin' : ''}`} />
          <span>Refresh Status</span>
        </button>
      </div>

      {/* Status Cards */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <div className="bg-white border border-slate-300 rounded-xl p-5 shadow-flat-sm flex items-start gap-4">
          <div
            className={`p-3 rounded-xl ${
              pinStatus.has_modify_pin ? 'bg-emerald-50 text-emerald-600' : 'bg-amber-50 text-amber-600'
            }`}
          >
            <Pencil className="w-6 h-6" />
          </div>
          <div className="flex-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Modify Memo PIN</span>
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-extrabold uppercase tracking-wide ${
                  pinStatus.has_modify_pin
                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                    : 'bg-rose-100 text-rose-800 border border-rose-300'
                }`}
              >
                {pinStatus.has_modify_pin ? 'CONFIGURED' : 'NOT SET'}
              </span>
            </div>
            <h3 className="text-sm font-bold text-slate-900 mt-1">
              {pinStatus.has_modify_pin ? 'Modify Protection Active' : 'Modify PIN Required'}
            </h3>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              Required to edit any saved Estimate Memo from Billing or the Bills Register (online or offline).
            </p>
          </div>
        </div>

        <div className="bg-white border border-slate-300 rounded-xl p-5 shadow-flat-sm flex items-start gap-4">
          <div
            className={`p-3 rounded-xl ${
              pinStatus.is_locked
                ? 'bg-rose-50 text-rose-600'
                : pinStatus.has_delete_pin
                ? 'bg-emerald-50 text-emerald-600'
                : 'bg-rose-50 text-rose-600'
            }`}
          >
            {pinStatus.is_locked ? (
              <Lock className="w-6 h-6" />
            ) : pinStatus.has_delete_pin ? (
              <ShieldCheck className="w-6 h-6" />
            ) : (
              <ShieldAlert className="w-6 h-6" />
            )}
          </div>
          <div className="flex-1">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[11px] font-bold text-slate-500 uppercase tracking-wider">Delete Memo PIN</span>
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-extrabold uppercase tracking-wide ${
                  pinStatus.is_locked
                    ? 'bg-rose-100 text-rose-800 border border-rose-300'
                    : pinStatus.has_delete_pin
                    ? 'bg-emerald-100 text-emerald-800 border border-emerald-300'
                    : 'bg-rose-100 text-rose-800 border border-rose-300'
                }`}
              >
                {pinStatus.is_locked
                  ? `LOCKED (~${pinStatus.minutes_remaining}m)`
                  : pinStatus.has_delete_pin
                  ? 'CONFIGURED'
                  : 'NOT SET'}
              </span>
            </div>
            <h3 className="text-sm font-bold text-slate-900 mt-1">
              {pinStatus.has_delete_pin ? 'Delete Protection Active' : 'Delete PIN Required'}
            </h3>
            <p className="text-xs text-slate-500 mt-1 leading-relaxed">
              {pinStatus.is_legacy_delete_bcrypt
                ? 'Legacy bcrypt delete PIN detected. Re-save Delete Memo PIN below to enable offline delete verification.'
                : 'Required to delete/cancel any saved Estimate Memo from Billing, Search, or Bills Register.'}
            </p>
          </div>
        </div>
      </div>

      {/* Set / Change Separate Memo PINs (OWNER / COMPANY_ADMIN Only) */}
      {canConfigureOwnerPin ? (
        <div className="bg-white border border-slate-300 rounded-xl p-5 shadow-flat-sm space-y-4">
          <div className="flex items-center space-x-2 pb-2.5 border-b border-slate-200">
            <KeyRound className="w-4 h-4 text-blue-600" />
            <h3 className="text-sm font-bold text-slate-900">
              Configure Modify &amp; Delete Memo PINs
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

          <form onSubmit={handleSaveMemoPins} className="max-w-2xl space-y-4">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-slate-700 font-bold text-xs inline-flex items-center gap-1">
                    <Pencil className="w-3.5 h-3.5 text-blue-600" />
                    <span>Modify Memo PIN</span>
                  </label>
                  <span
                    className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                      pinStatus.has_modify_pin
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-amber-50 text-amber-700 border border-amber-200'
                    }`}
                  >
                    {pinStatus.has_modify_pin ? 'Set' : 'Not Set'}
                  </span>
                </div>
                {pinStatus.has_modify_pin && (
                  <div className="mb-2">
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      Current (Old) Modify PIN *
                    </label>
                    <input
                      type={showModifyPin ? 'text' : 'password'}
                      inputMode="numeric"
                      maxLength={6}
                      value={oldModifyPin}
                      onChange={(e) => setOldModifyPin(e.target.value.replace(/\D/g, ''))}
                      placeholder="Enter current Modify PIN"
                      className="w-full bg-amber-50/70 border border-amber-300 rounded p-2 text-xs font-mono font-bold tracking-widest text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                )}
                <div className="relative">
                  <input
                    type={showModifyPin ? 'text' : 'password'}
                    inputMode="numeric"
                    maxLength={6}
                    value={modifyPin}
                    onChange={(e) => setModifyPin(e.target.value.replace(/\D/g, ''))}
                    placeholder={pinStatus.has_modify_pin ? 'Enter new 4–6 digits to change' : '4–6 numeric digits'}
                    className="w-full bg-slate-50 border border-slate-300 rounded p-2.5 pr-9 text-xs font-mono font-bold tracking-widest text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowModifyPin(!showModifyPin)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                    aria-label="Toggle Modify PIN visibility"
                  >
                    {showModifyPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="text-[11px] text-slate-500 mt-1">Required to edit any saved Estimate Memo</p>
              </div>

              <div>
                <div className="flex items-center justify-between mb-1">
                  <label className="text-slate-700 font-bold text-xs inline-flex items-center gap-1">
                    <Trash2 className="w-3.5 h-3.5 text-rose-600" />
                    <span>Delete Memo PIN</span>
                  </label>
                  <span
                    className={`text-[10px] font-bold px-1.5 py-0.5 rounded ${
                      pinStatus.has_delete_pin
                        ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                        : 'bg-amber-50 text-amber-700 border border-amber-200'
                    }`}
                  >
                    {pinStatus.has_delete_pin ? 'Set' : 'Not Set'}
                  </span>
                </div>
                {pinStatus.has_delete_pin && (
                  <div className="mb-2">
                    <label className="block text-[11px] font-bold text-slate-600 mb-1">
                      Current (Old) Delete PIN *
                    </label>
                    <input
                      type={showDeletePin ? 'text' : 'password'}
                      inputMode="numeric"
                      maxLength={6}
                      value={oldDeletePin}
                      onChange={(e) => setOldDeletePin(e.target.value.replace(/\D/g, ''))}
                      placeholder="Enter current Delete PIN"
                      className="w-full bg-amber-50/70 border border-amber-300 rounded p-2 text-xs font-mono font-bold tracking-widest text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
                    />
                  </div>
                )}
                <div className="relative">
                  <input
                    type={showDeletePin ? 'text' : 'password'}
                    inputMode="numeric"
                    maxLength={6}
                    value={deletePin}
                    onChange={(e) => setDeletePin(e.target.value.replace(/\D/g, ''))}
                    placeholder={pinStatus.has_delete_pin ? 'Enter new 4–6 digits to change' : '4–6 numeric digits'}
                    className="w-full bg-slate-50 border border-slate-300 rounded p-2.5 pr-9 text-xs font-mono font-bold tracking-widest text-slate-900 focus:bg-white focus:border-blue-600 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={() => setShowDeletePin(!showDeletePin)}
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                    aria-label="Toggle Delete PIN visibility"
                  >
                    {showDeletePin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                  </button>
                </div>
                <p className="text-[11px] text-slate-500 mt-1">Required to delete/cancel any saved Estimate Memo</p>
              </div>
            </div>

            <div className="pt-2 flex flex-wrap items-center justify-between gap-3">
              <p className="text-[11px] text-slate-500">
                Both PINs must be 4–6 numeric digits, strictly different from each other, and are stored solely as domain-salted SHA-256 hashes.
              </p>
              <button
                type="submit"
                disabled={isSubmitting || (!modifyPin.trim() && !deletePin.trim())}
                className="px-5 py-2.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-bold text-xs rounded-lg shadow-sm flex items-center gap-1.5 transition-all cursor-pointer"
              >
                <ShieldCheck className="w-4 h-4" />
                <span>{isSubmitting ? 'Saving PINs...' : 'Save Memo PINs'}</span>
              </button>
            </div>
          </form>
        </div>
      ) : (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-xs font-semibold text-amber-900 flex items-center gap-2">
          <Unlock className="w-4 h-4 text-amber-700 shrink-0" />
          <span>Only the Store Owner or Company Admin can view or update the Modify and Delete Memo PIN settings.</span>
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
            {isLoadingLogs
              ? 'Loading security audit logs...'
              : 'No security override events recorded yet. Every PIN update, memo modify, and memo delete is permanently logged here.'}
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
                        <span
                          className={`px-2 py-0.5 rounded text-[10px] font-bold tracking-wide uppercase ${
                            log.action === 'MEMO_PINS_UPDATED' || log.action === 'PIN_CONFIGURED'
                              ? 'bg-blue-100 text-blue-800'
                              : log.action === 'MEMO_MODIFIED_WITH_PIN' || log.action === 'PIN_OVERRIDE'
                              ? 'bg-emerald-100 text-emerald-800'
                              : log.action === 'MEMO_DELETED_WITH_PIN' || log.action === 'INVOICE_DELETED_WITH_PIN'
                              ? 'bg-rose-100 text-rose-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {log.action}
                        </span>
                      </td>
                      <td className="py-2 px-3 font-mono text-slate-700">
                        {state.invoice_number ? `#${state.invoice_number}` : state.action_type || log.entity_name}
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
