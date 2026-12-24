'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useStaffRole } from '@/context/StaffRoleContext';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { verifyMemoPinInput } from '@/components/MemoPinModal';
import {
  applyOfflineMemoDelete,
  getLinkedReceiptImpact,
  isUnsyncedLocalMemoInStore,
  markInvoicesDeletedLocally,
  type LinkedReceiptImpact,
} from '@/lib/offline-store';
import { formatINR } from '@/lib/formatters';
import { formatUserError } from '@/lib/format-user-error';
import { ShieldAlert, KeyRound, X, Trash2, Loader2, Lock, Settings, AlertTriangle } from 'lucide-react';

interface PinDeleteBillModalProps {
  isOpen: boolean;
  storeId: string;
  invoiceId: string;
  invoiceNumber: string;
  invoiceType: 'PAKKA_GST' | 'KACCHA_ESTIMATE';
  customerName: string;
  onDeleted: (deletedNumber: string) => void;
  onClose: () => void;
}

export default function PinDeleteBillModal({
  isOpen,
  storeId,
  invoiceId,
  invoiceNumber,
  invoiceType,
  customerName,
  onDeleted,
  onClose,
}: PinDeleteBillModalProps) {
  const router = useRouter();
  const { getApprovalPinStatus } = useStaffRole();
  const { activeStore } = useTenantConfig();
  const [pin, setPin] = useState('');
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(false);
  const [checkingPin, setCheckingPin] = useState(false);
  const [pinConfigured, setPinConfigured] = useState<boolean | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [linkedImpact, setLinkedImpact] = useState<LinkedReceiptImpact | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const isOnline =
    typeof navigator === 'undefined' ? true : Boolean(navigator.onLine && isSupabaseConfigured());
  const storedDeleteHash =
    activeStore?.id === storeId ? activeStore.memo_delete_pin_hash ?? null : null;
  const isLegacyBcrypt =
    activeStore?.id === storeId ? Boolean(activeStore.is_legacy_delete_bcrypt) : false;

  useEffect(() => {
    if (!isOpen || !storeId || !invoiceId) {
      setLinkedImpact(null);
      return;
    }
    let cancelled = false;
    void getLinkedReceiptImpact(storeId, [invoiceId])
      .then((impact) => {
        if (!cancelled) setLinkedImpact(impact);
      })
      .catch(() => {
        if (!cancelled) setLinkedImpact(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, storeId, invoiceId]);

  useEffect(() => {
    if (!isOpen) return;
    setPin('');
    setReason('');
    setErrorMsg(null);

    if (storedDeleteHash || isLegacyBcrypt) {
      setPinConfigured(true);
      if (!isOnline && isLegacyBcrypt && !storedDeleteHash) {
        setErrorMsg(
          'Delete Memo PIN uses a legacy hash; reconnect to the internet or update the Delete Memo PIN in Admin > Security.'
        );
      }
      setTimeout(() => inputRef.current?.focus(), 40);
      return;
    }

    if (!isOnline) {
      setPinConfigured(false);
      return;
    }

    setCheckingPin(true);
    getApprovalPinStatus()
      .then((res) => {
        const configured = Boolean((res as any).has_delete_pin ?? res.is_pin_configured);
        setPinConfigured(configured);
        if (configured) {
          setTimeout(() => inputRef.current?.focus(), 40);
        }
      })
      .catch(() => {
        setPinConfigured(false);
      })
      .finally(() => setCheckingPin(false));
  }, [isOpen, storedDeleteHash, isLegacyBcrypt, isOnline, getApprovalPinStatus]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  const docLabel = invoiceType === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo';
  const pinLabel =
    invoiceType === 'KACCHA_ESTIMATE' ? 'Delete Memo PIN' : 'Delete Approval PIN';

  const handleConfirmDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setErrorMsg(null);
    try {
      const check = await verifyMemoPinInput({
        storeId,
        action: 'delete',
        enteredPin: pin,
        storedHash: storedDeleteHash,
        isLegacyDeleteBcrypt: isLegacyBcrypt,
        isOnline,
      });

      if (!check.ok) {
        setErrorMsg(check.error || 'Invalid Delete PIN.');
        setPin('');
        inputRef.current?.focus();
        return;
      }

      const localOnly = await isUnsyncedLocalMemoInStore(storeId, invoiceId, invoiceNumber);
      if (localOnly || !isOnline || !supabase) {
        await applyOfflineMemoDelete({
          storeId,
          invoiceId,
          invoiceNumber,
          reason: '',
          deletePinHash: check.pinHash,
          forceLocalOnly: localOnly,
        });
      } else {
        const { data, error } = await supabase.rpc('delete_invoice_with_pin_atomic', {
          p_store_id: storeId,
          p_invoice_id: invoiceId,
          p_approval_pin: check.rawPin,
          p_reason: '',
          p_delete_pin_hash: check.deferredToServerBcrypt ? null : check.pinHash,
        });
        const errMessage = String(error?.message || (data as any)?.message || '');
        if (/not found|access denied/i.test(errMessage)) {
          // Stale-flag fallback: unsynced memo not present on server -> purge locally cleanly
          await applyOfflineMemoDelete({
            storeId,
            invoiceId,
            invoiceNumber,
            reason: '',
            deletePinHash: check.pinHash,
            forceLocalOnly: true,
          });
          onDeleted(invoiceNumber);
          return;
        }
        if (error) {
          console.error('[MAS Delete Error]', {
            code: error.code,
            message: error.message,
            details: error.details,
            hint: error.hint,
            ids: [invoiceId],
          });
          setErrorMsg(formatUserError(error).message);
          setPin('');
          inputRef.current?.focus();
          return;
        }
        if (data && typeof data === 'object' && 'success' in data && !(data as any).success) {
          setErrorMsg((data as any).message || 'Could not delete document.');
          setPin('');
          inputRef.current?.focus();
          return;
        }
        await markInvoicesDeletedLocally(storeId, [invoiceId]);
      }

      onDeleted(invoiceNumber);
    } catch (err) {
      setErrorMsg(formatUserError(err).message);
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
      <div className="bg-white border border-[#E2E8F0] rounded-[8px] shadow-2xl w-full max-w-md overflow-hidden">
        <div className="bg-[#FEF2F2] border-b border-red-200 px-4 py-3 flex items-center justify-between">
          <div className="flex items-center gap-2 text-[#B91C1C]">
            <ShieldAlert className="w-5 h-5" />
            <div>
              <h2 className="text-sm font-bold">
                Delete {docLabel} #{invoiceNumber}
              </h2>
              <p className="text-[11px] text-red-700">{customerName}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded border border-red-200 bg-white text-[#B91C1C] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5">
          {checkingPin ? (
            <div className="py-6 text-center text-sm text-[#475569] flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" />
              <span>Checking Owner Approval PIN status...</span>
            </div>
          ) : pinConfigured === false ? (
            <div className="space-y-4 text-center py-2">
              <div className="w-11 h-11 rounded-full bg-amber-50 border border-amber-200 text-amber-700 flex items-center justify-center mx-auto">
                <Lock className="w-5 h-5" />
              </div>
              <div className="space-y-1">
                <p className="text-sm font-bold text-[#0F172A]">{pinLabel} Not Configured</p>
                <p className="text-xs text-[#475569]">
                  A Store Owner or Company Admin must configure the 4–6 digit {pinLabel} in Admin &gt; Security before saved bills can be deleted.
                </p>
              </div>
              <div className="flex gap-2 justify-center">
                <button
                  type="button"
                  onClick={onClose}
                  className="h-9 px-3 rounded-[6px] border border-[#E2E8F0] text-xs font-semibold text-[#475569] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    router.push('/admin?tab=PIN');
                  }}
                  className="h-9 px-3 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Settings className="w-3.5 h-3.5" />
                  <span>Configure PIN in Admin</span>
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleConfirmDelete} className="space-y-4">
              {linkedImpact &&
                (linkedImpact.totalPaymentPaise > 0 || linkedImpact.count > 0) && (
                  <div className="bg-amber-100 border-2 border-amber-400 text-slate-900 rounded-lg p-3 text-[15px] font-semibold flex items-start gap-2">
                    <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
                    <span>
                      {linkedImpact.hasMultiBillReceipt
                        ? `Deleting this memo will also remove ${formatINR(linkedImpact.totalPaymentPaise)} (this memo's payment) from the linked Cash Entry receipt.`
                        : `Deleting this memo will also delete its linked receipt payment of ${formatINR(linkedImpact.totalPaymentPaise)}.`}
                    </span>
                  </div>
                )}

              <p className="text-xs text-[#475569] leading-relaxed">
                Deleting reverses stock deductions and posts an audit-safe cancellation ledger reversal. This action is logged permanently.
              </p>

              {errorMsg && (
                <div className="p-2.5 rounded-[6px] bg-[#FEF2F2] border border-red-200 text-xs font-medium text-[#B91C1C]">
                  {errorMsg}
                </div>
              )}

              <div>
                <label className="block text-xs font-semibold text-[#0F172A] mb-1">
                  {pinLabel} ({isLegacyBcrypt ? '4–8 digits' : '4–6 digits'}) *
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-[#64748B] absolute left-3 top-3 pointer-events-none" />
                  <input
                    ref={inputRef}
                    type="password"
                    inputMode="numeric"
                    autoFocus
                    maxLength={isLegacyBcrypt ? 8 : 6}
                    value={pin}
                    onChange={(e) =>
                      setPin(e.target.value.replace(/\D/g, '').slice(0, isLegacyBcrypt ? 8 : 6))
                    }
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.stopPropagation();
                        if (!loading && pin.length >= 4) {
                          void handleConfirmDelete(e as unknown as React.FormEvent);
                        }
                      }
                    }}
                    placeholder="••••"
                    className="w-full h-11 pl-9 pr-3 border-2 border-[#CBD5E1] rounded-[6px] text-center font-mono text-xl tracking-[0.3em] text-[#0F172A] mas-focus-ring"
                    required
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={onClose}
                  className="h-10 px-4 rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-xs font-semibold text-[#475569] cursor-pointer"
                >
                  Cancel (Esc)
                </button>
                <button
                  type="submit"
                  disabled={loading || pin.length < 4}
                  className="h-10 px-4 rounded-[6px] bg-[#B91C1C] hover:bg-red-800 disabled:opacity-50 text-white text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Trash2 className="w-4 h-4" />}
                  <span>Confirm Delete</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
