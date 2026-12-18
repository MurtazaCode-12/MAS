'use client';

import React, { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { supabase } from '@/lib/supabase';
import { useStaffRole } from '@/context/StaffRoleContext';
import { formatUserError } from '@/lib/format-user-error';
import { ShieldAlert, KeyRound, X, Trash2, Loader2, Lock, Settings } from 'lucide-react';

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
  const [pin, setPin] = useState('');
  const [reason, setReason] = useState('');
  const [loading, setLoading] = useState(false);
  const [checkingPin, setCheckingPin] = useState(false);
  const [pinConfigured, setPinConfigured] = useState<boolean | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen) return;
    setPin('');
    setReason('');
    setErrorMsg(null);
    setCheckingPin(true);
    getApprovalPinStatus()
      .then((res) => {
        setPinConfigured(res.is_pin_configured);
        if (res.is_pin_configured) {
          setTimeout(() => inputRef.current?.focus(), 40);
        }
      })
      .catch(() => {
        setPinConfigured(true);
        setTimeout(() => inputRef.current?.focus(), 40);
      })
      .finally(() => setCheckingPin(false));
  }, [isOpen, getApprovalPinStatus]);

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

  const handleConfirmDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!/^\d{4,8}$/.test(pin.trim())) {
      setErrorMsg('Enter your 4 to 8 digit Owner Approval PIN.');
      return;
    }
    if (!supabase) {
      setErrorMsg('Supabase client is unavailable offline. Reconnect to delete saved bills.');
      return;
    }

    setLoading(true);
    setErrorMsg(null);
    try {
      const { data, error } = await supabase.rpc('delete_invoice_with_pin_atomic', {
        p_store_id: storeId,
        p_invoice_id: invoiceId,
        p_approval_pin: pin.trim(),
        p_reason: reason.trim() || `${docLabel} deleted from Billing with Owner Approval PIN`,
      });
      if (error) {
        setErrorMsg(formatUserError(error).message);
        setPin('');
        inputRef.current?.focus();
        return;
      }
      if (data && typeof data === 'object' && 'success' in data && !(data as any).success) {
        setErrorMsg((data as any).message || 'Could not delete document.');
        setPin('');
        return;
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
                <p className="text-sm font-bold text-[#0F172A]">Owner Approval PIN Not Configured</p>
                <p className="text-xs text-[#475569]">
                  A Store Owner or Company Admin must configure the 4–8 digit Approval PIN before saved bills can be deleted.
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
                  Owner Approval PIN (4–8 digits) *
                </label>
                <div className="relative">
                  <KeyRound className="w-4 h-4 text-[#64748B] absolute left-3 top-3 pointer-events-none" />
                  <input
                    ref={inputRef}
                    type="password"
                    inputMode="numeric"
                    maxLength={8}
                    value={pin}
                    onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 8))}
                    placeholder="••••"
                    className="w-full h-10 pl-9 pr-3 border border-[#E2E8F0] rounded-[6px] text-center font-mono text-lg tracking-[0.3em] text-[#0F172A] mas-focus-ring"
                    required
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#0F172A] mb-1">
                  Deletion Reason (Optional)
                </label>
                <input
                  type="text"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                  placeholder="e.g. Duplicate entry / wrong party"
                  className="w-full h-9 px-3 border border-[#E2E8F0] rounded-[6px] text-xs text-[#0F172A] mas-focus-ring"
                />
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
