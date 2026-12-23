'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Lock, ShieldAlert, X, Eye, EyeOff, Pencil, Trash2, Loader2, AlertTriangle } from 'lucide-react';
import { useStaffRole } from '@/context/StaffRoleContext';
import {
  MemoPinAction,
  validateMemoPinFormat,
  hashMemoPin,
  isLegacyBcryptHash,
} from '@/lib/memo-pin';
import { getLinkedReceiptImpact, type LinkedReceiptImpact } from '@/lib/offline-store';
import { formatINR } from '@/lib/formatters';

export interface MemoPinVerificationInput {
  storeId: string;
  action: MemoPinAction;
  enteredPin: string;
  storedHash?: string | null;
  isLegacyDeleteBcrypt?: boolean;
  isOnline: boolean;
}

export interface MemoPinVerificationResult {
  ok: boolean;
  rawPin: string;
  pinHash: string;
  deferredToServerBcrypt?: boolean;
  error?: string;
}

/**
 * Pure verification routine used by `MemoPinModal` and unit tests:
 * - Rejects unconfigured PINs cleanly
 * - Rejects offline verification for legacy bcrypt delete hashes
 * - Validates 4-6 digit numeric format
 * - Compares domain-salted SHA-256 hash (`mas-pin-v1:{storeId}:{action}:{pin}`)
 */
export async function verifyMemoPinInput(
  input: MemoPinVerificationInput
): Promise<MemoPinVerificationResult> {
  const actionLabel = input.action === 'modify' ? 'Modify Memo PIN' : 'Delete Memo PIN';
  const cleanPin = String(input.enteredPin ?? '').trim();
  const isLegacy =
    Boolean(input.isLegacyDeleteBcrypt && input.action === 'delete') ||
    isLegacyBcryptHash(input.storedHash);

  if (!input.storedHash && !isLegacy) {
    return {
      ok: false,
      rawPin: '',
      pinHash: '',
      error: `${actionLabel} is not configured yet. Ask the Store Owner to set it in Settings -> Security.`,
    };
  }

  if (isLegacy && !input.isOnline) {
    return {
      ok: false,
      rawPin: '',
      pinHash: '',
      error:
        'Please ask the Store Owner to re-save the Delete Memo PIN in Settings -> Security to enable offline verification.',
    };
  }

  const fmt = validateMemoPinFormat(cleanPin);
  if (!fmt.valid) {
    return {
      ok: false,
      rawPin: '',
      pinHash: '',
      error: fmt.error || 'PIN must be 4 to 6 numeric digits.',
    };
  }

  const computedHash = await hashMemoPin(input.storeId, input.action, cleanPin);

  if (isLegacy) {
    // Online legacy bcrypt: server RPC verifies rawPin against crypt()
    return {
      ok: true,
      rawPin: cleanPin,
      pinHash: computedHash,
      deferredToServerBcrypt: true,
    };
  }

  if (computedHash.toLowerCase() !== String(input.storedHash || '').trim().toLowerCase()) {
    return {
      ok: false,
      rawPin: '',
      pinHash: '',
      error: `Incorrect ${actionLabel}`,
    };
  }

  return {
    ok: true,
    rawPin: cleanPin,
    pinHash: computedHash,
  };
}

export interface MemoPinModalProps {
  open: boolean;
  action: MemoPinAction;
  memoLabel?: string;
  entityLabel?: string;
  storeId: string;
  invoiceIds?: string[];
  linkedReceiptImpact?: LinkedReceiptImpact | null;
  storedHash?: string | null;
  isLegacyDeleteBcrypt?: boolean;
  onVerified: (result: {
    rawPin: string;
    pinHash: string;
    deferredToServerBcrypt?: boolean;
  }) => void | Promise<void>;
  onClose: () => void;
}

export default function MemoPinModal({
  open,
  action,
  memoLabel,
  entityLabel,
  storeId,
  invoiceIds,
  linkedReceiptImpact,
  storedHash,
  isLegacyDeleteBcrypt = false,
  onVerified,
  onClose,
}: MemoPinModalProps) {
  const router = useRouter();
  const { activeStaff, isCompanyAdmin } = useStaffRole();
  const isOwner = activeStaff?.role === 'OWNER' || isCompanyAdmin;
  const [pin, setPin] = useState('');
  const [showPin, setShowPin] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [fetchedImpact, setFetchedImpact] = useState<LinkedReceiptImpact | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const isDelete = action === 'delete';
  const actionLabel = isDelete ? 'Delete Memo PIN' : 'Modify Memo PIN';
  const isLegacy = (isDelete && isLegacyDeleteBcrypt) || isLegacyBcryptHash(storedHash);
  const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
  const isUnconfigured = !storedHash && !isLegacy;
  const isOfflineLegacyBlocked = isLegacy && !isOnline;
  const effectiveImpact = linkedReceiptImpact ?? fetchedImpact;
  const invoiceIdsKey = (invoiceIds || []).join(',');

  useEffect(() => {
    if (!open || !isDelete || linkedReceiptImpact) {
      setFetchedImpact(null);
      return;
    }
    const cleanIds = invoiceIdsKey ? invoiceIdsKey.split(',').filter(Boolean) : [];
    if (!storeId || cleanIds.length === 0) {
      setFetchedImpact(null);
      return;
    }
    let cancelled = false;
    void getLinkedReceiptImpact(storeId, cleanIds)
      .then((impact) => {
        if (!cancelled) setFetchedImpact(impact);
      })
      .catch(() => {
        if (!cancelled) setFetchedImpact(null);
      });
    return () => {
      cancelled = true;
    };
  }, [open, isDelete, storeId, invoiceIdsKey, linkedReceiptImpact]);

  useEffect(() => {
    if (!open) return;
    setPin('');
    setShowPin(false);
    setSubmitting(false);
    if (isUnconfigured) {
      setErrorMsg(
        `${actionLabel} is not configured yet. Ask the Store Owner to set it in Settings → Staff & PIN Access.`
      );
    } else if (isOfflineLegacyBlocked) {
      setErrorMsg(
        'Please ask the Store Owner to re-save the Delete Memo PIN in Settings → Staff & PIN Access to enable offline verification.'
      );
    } else {
      setErrorMsg(null);
      setTimeout(() => {
        inputRef.current?.focus();
        inputRef.current?.select();
      }, 30);
    }
  }, [open, actionLabel, isUnconfigured, isOfflineLegacyBlocked]);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  if (!open) return null;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    e.stopPropagation();
    if (submitting || isUnconfigured || isOfflineLegacyBlocked) return;

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const check = await verifyMemoPinInput({
        storeId,
        action,
        enteredPin: pin,
        storedHash,
        isLegacyDeleteBcrypt,
        isOnline,
      });

      if (!check.ok) {
        setErrorMsg(check.error || `Incorrect ${actionLabel}`);
        setPin('');
        setTimeout(() => inputRef.current?.focus(), 20);
        return;
      }

      await onVerified({
        rawPin: check.rawPin,
        pinHash: check.pinHash,
        deferredToServerBcrypt: check.deferredToServerBcrypt,
      });
    } catch (err: any) {
      setErrorMsg(err?.message || `Incorrect ${actionLabel}`);
      setPin('');
      setTimeout(() => inputRef.current?.focus(), 20);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-900/60 p-4"
      onKeyDown={(e) => e.stopPropagation()}
    >
      <div className="bg-white border-2 border-slate-300 rounded-xl shadow-2xl w-full max-w-md overflow-hidden">
        <div
          className={`px-4 py-3 border-b-2 flex items-center justify-between ${
            isDelete ? 'bg-rose-100 border-rose-300' : 'bg-sky-100 border-sky-300'
          }`}
        >
          <div className={`flex items-center gap-2 ${isDelete ? 'text-rose-950' : 'text-slate-900'}`}>
            {isDelete ? <Trash2 className="w-5 h-5 shrink-0" /> : <Pencil className="w-5 h-5 shrink-0" />}
            <div>
              <h2 className="text-[16px] font-bold leading-tight">
                {isDelete && entityLabel ? entityLabel : `Enter ${actionLabel}`}
              </h2>
              {memoLabel && (!isDelete || !entityLabel) ? (
                <p className={`text-[14px] font-semibold ${isDelete ? 'text-rose-900' : 'text-slate-700'}`}>
                  {memoLabel}
                </p>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            tabIndex={-1}
            onClick={onClose}
            className="p-1 rounded border border-slate-200 bg-white text-slate-600 hover:text-slate-900 cursor-pointer"
            aria-label="Close PIN modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4">
          {isDelete &&
            effectiveImpact &&
            (effectiveImpact.totalPaymentPaise > 0 || effectiveImpact.count > 0) && (
              <div className="bg-amber-100 border-2 border-amber-400 text-slate-900 rounded-lg p-3 text-[15px] font-semibold flex items-start gap-2">
                <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                <span>
                  {effectiveImpact.hasMultiBillReceipt
                    ? `Deleting this memo will also remove ${formatINR(effectiveImpact.totalPaymentPaise)} (this memo's payment) from the linked Cash Entry receipt.`
                    : `Deleting this memo will also delete its linked receipt payment of ${formatINR(effectiveImpact.totalPaymentPaise)}.`}
                </span>
              </div>
            )}

          {errorMsg && (
            <div className="p-2.5 rounded-[6px] bg-rose-50 border border-rose-200 text-rose-800 text-xs font-semibold flex items-start gap-2">
              <ShieldAlert className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {!isUnconfigured && !isOfflineLegacyBlocked ? (
            <div>
              <label className="block text-xs font-bold text-[#0F172A] mb-1.5">
                {actionLabel} (4–6 digits)
              </label>
              <div className="relative">
                <input
                  ref={inputRef}
                  type={showPin ? 'text' : 'password'}
                  inputMode="numeric"
                  maxLength={6}
                  autoComplete="off"
                  value={pin}
                  onChange={(e) => {
                    setPin(e.target.value.replace(/\D/g, ''));
                    if (errorMsg) setErrorMsg(null);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.stopPropagation();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      e.stopPropagation();
                      onClose();
                    }
                  }}
                  placeholder="••••"
                  className="w-full h-11 bg-white border border-[#94A3B8] rounded-[6px] px-3 pr-10 text-center font-mono text-lg font-extrabold tracking-[0.35em] text-[#0F172A] mas-focus-ring"
                />
                <button
                  type="button"
                  tabIndex={-1}
                  onClick={() => setShowPin((v) => !v)}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  aria-label="Toggle PIN visibility"
                >
                  {showPin ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
                </button>
              </div>
              <p className="text-[11px] text-[#64748B] mt-1.5 text-center">
                {isDelete
                  ? 'Deleting a saved Estimate Memo restores stock and reverses ledger postings.'
                  : 'Verified once for this edit session. Press Enter to unlock.'}
              </p>
            </div>
          ) : (
            <div className="py-2 text-center space-y-2">
              <div className="w-10 h-10 rounded-full bg-amber-100 border border-amber-300 text-amber-900 flex items-center justify-center mx-auto">
                <Lock className="w-5 h-5" />
              </div>
              <p className="text-[15px] text-slate-700 font-medium">
                Store Owner configuration is required in <strong>Settings → Staff &amp; PIN Access</strong>.
              </p>
              {isOwner && isUnconfigured && (
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    router.push('/admin?tab=PIN#memo-pins');
                  }}
                  className="mt-2 h-10 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[15px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Lock className="w-4 h-4" />
                  <span>Set PIN Now</span>
                </button>
              )}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-3 rounded-[6px] border border-[#CBD5E1] bg-white hover:bg-[#F8FAFC] text-xs font-semibold text-[#475569] cursor-pointer"
            >
              Cancel (Esc)
            </button>
            {!isUnconfigured && !isOfflineLegacyBlocked && (
              <button
                type="submit"
                disabled={submitting || pin.length < 4}
                className={`h-9 px-4 rounded-[6px] text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50 cursor-pointer ${
                  isDelete ? 'bg-[#DC2626] hover:bg-[#B91C1C]' : 'bg-[#2563EB] hover:bg-[#1D4ED8]'
                }`}
              >
                {submitting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Lock className="w-3.5 h-3.5" />}
                <span>{isDelete ? 'Verify & Delete' : 'Verify & Unlock'}</span>
              </button>
            )}
          </div>
        </form>
      </div>
    </div>
  );
}
