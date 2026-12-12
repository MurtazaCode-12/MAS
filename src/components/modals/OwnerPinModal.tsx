'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';
import { useStaffRole } from '@/context/StaffRoleContext';
import { 
  ShieldAlert, 
  KeyRound, 
  X, 
  Delete, 
  Lock, 
  Settings, 
  AlertTriangle, 
  Loader2 
} from 'lucide-react';

interface OwnerPinModalProps {
  isOpen: boolean;
  reason: string;
  actionType?: string;
  referenceId?: string;
  onSuccess: () => void;
  onCancel: () => void;
}

export default function OwnerPinModal({
  isOpen,
  reason,
  actionType = 'OVERRIDE',
  referenceId,
  onSuccess,
  onCancel,
}: OwnerPinModalProps) {
  const router = useRouter();
  const { verifyApprovalPin, getApprovalPinStatus } = useStaffRole();

  const [pin, setPin] = useState('');
  const [isVerifying, setIsVerifying] = useState(false);
  const [isCheckingStatus, setIsCheckingStatus] = useState(true);
  const [pinStatus, setPinStatus] = useState<{
    is_pin_configured: boolean;
    is_locked: boolean;
    minutes_remaining: number;
  } | null>(null);
  const [attemptsRemaining, setAttemptsRemaining] = useState<number | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (isOpen) {
      setPin('');
      setErrorMsg('');
      setIsVerifying(false);
      setIsCheckingStatus(true);
      setAttemptsRemaining(null);

      // Check server-side PIN configuration & lockout status
      getApprovalPinStatus()
        .then((status) => {
          setPinStatus(status);
          setIsCheckingStatus(false);
          if (status.is_pin_configured && !status.is_locked) {
            setTimeout(() => inputRef.current?.focus(), 50);
          }
        })
        .catch(() => {
          setIsCheckingStatus(false);
          setTimeout(() => inputRef.current?.focus(), 50);
        });
    }
  }, [isOpen, getApprovalPinStatus]);

  const handleVerify = async (pinToTest: string) => {
    if (pinToTest.length < 4 || isVerifying) return;
    setIsVerifying(true);
    setErrorMsg('');

    try {
      const res = await verifyApprovalPin(pinToTest, actionType, referenceId);
      if (res.success) {
        onSuccess();
      } else if (res.code === 'PIN_NOT_CONFIGURED') {
        setPinStatus({ is_pin_configured: false, is_locked: false, minutes_remaining: 0 });
      } else if (res.code === 'PIN_LOCKED') {
        setPinStatus({
          is_pin_configured: true,
          is_locked: true,
          minutes_remaining: res.minutes_remaining || 15,
        });
      } else {
        setErrorMsg(res.message || 'Invalid Approval PIN. Authorization rejected.');
        if (typeof res.attempts_remaining === 'number') {
          setAttemptsRemaining(res.attempts_remaining);
        }
        setPin('');
        inputRef.current?.focus();
      }
    } catch (err: any) {
      setErrorMsg(err.message || 'Error verifying PIN. Please try again.');
      setPin('');
    } finally {
      setIsVerifying(false);
    }
  };

  const handleDigit = (digit: string) => {
    if (pin.length < 6) {
      const newPin = pin + digit;
      setPin(newPin);
      setErrorMsg('');
      if (newPin.length >= 4) {
        // Auto-verify on 4 digits if not already verifying
        handleVerify(newPin);
      }
    }
  };

  const handleBackspace = () => {
    setPin((prev) => prev.slice(0, -1));
    setErrorMsg('');
  };

  const handleClear = () => {
    setPin('');
    setErrorMsg('');
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onCancel();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      handleVerify(pin);
    }
  };

  if (!isOpen) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 select-none backdrop-blur-[2px]"
      onKeyDown={handleKeyDown}
    >
      <div className="bg-white rounded-xl shadow-2xl border border-slate-200 w-full max-w-sm overflow-hidden animate-in fade-in zoom-in-95 duration-150">
        {/* Header */}
        <div className="bg-gradient-to-r from-red-600 to-rose-700 px-5 py-4 text-white flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-white/20 rounded-lg">
              <ShieldAlert className="w-5 h-5 text-white" />
            </div>
            <div>
              <h2 className="text-base font-bold tracking-tight">Manager Authorization Required</h2>
              <p className="text-xs text-red-100">Setup-Before-Use Safeguard</p>
            </div>
          </div>
          <button
            onClick={onCancel}
            className="p-1 rounded-lg text-white/80 hover:text-white hover:bg-white/10 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Loading state */}
        {isCheckingStatus ? (
          <div className="p-8 flex flex-col items-center justify-center space-y-3">
            <Loader2 className="w-8 h-8 text-blue-600 animate-spin" />
            <p className="text-xs font-semibold text-slate-600">Verifying Security Gateway Status...</p>
          </div>
        ) : pinStatus && !pinStatus.is_pin_configured ? (
          /* UNCONFIGURED PIN BLOCK BANNER */
          <div className="p-5 space-y-4">
            <div className="bg-amber-50 border border-amber-300 rounded-lg p-4 text-amber-900 space-y-2">
              <div className="flex items-center gap-2 text-amber-800 font-bold text-xs uppercase tracking-wide">
                <AlertTriangle className="w-4 h-4 text-amber-600 flex-shrink-0" />
                <span>Approval PIN Not Configured</span>
              </div>
              <p className="text-xs text-amber-800 leading-relaxed">
                This restricted action requires an authorized Manager/Owner PIN, but no PIN has been configured for this organization yet.
              </p>
              <p className="text-[11px] text-amber-700 font-medium">
                Under zero-trust ERP controls, an Administrator must configure an Approval PIN in Store Settings before any overrides can be executed.
              </p>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs text-slate-700">
              <span className="font-bold text-slate-900">Attempted Action:</span> {reason}
            </div>

            <div className="pt-2 flex flex-col gap-2">
              <button
                type="button"
                onClick={() => {
                  onCancel();
                  router.push('/admin#pin');
                }}
                className="w-full py-2.5 px-4 bg-blue-600 hover:bg-blue-700 active:bg-blue-800 text-white font-bold text-xs rounded-lg shadow-sm flex items-center justify-center gap-2 transition-all"
              >
                <Settings className="w-4 h-4" />
                <span>Configure PIN in Settings</span>
              </button>
              <button
                type="button"
                onClick={onCancel}
                className="w-full py-2 px-4 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold text-xs rounded-lg transition-colors text-center"
              >
                Cancel (Esc)
              </button>
            </div>
          </div>
        ) : pinStatus && pinStatus.is_locked ? (
          /* LOCKED OUT STATE */
          <div className="p-5 space-y-4">
            <div className="bg-rose-50 border border-rose-300 rounded-lg p-4 text-rose-900 space-y-2">
              <div className="flex items-center gap-2 text-rose-800 font-bold text-xs uppercase tracking-wide">
                <Lock className="w-4 h-4 text-rose-600 flex-shrink-0" />
                <span>Security Lockout Active</span>
              </div>
              <p className="text-xs text-rose-800 leading-relaxed">
                Too many incorrect PIN attempts (5). For organization security, manager overrides are temporarily locked.
              </p>
              <div className="bg-rose-100/70 rounded p-2 text-xs font-bold text-rose-900 text-center">
                Lockout remaining: ~{pinStatus.minutes_remaining} minutes
              </div>
            </div>

            <button
              type="button"
              onClick={onCancel}
              className="w-full py-2.5 px-4 bg-slate-700 hover:bg-slate-800 text-white font-bold text-xs rounded-lg transition-colors"
            >
              Dismiss (Esc)
            </button>
          </div>
        ) : (
          /* NORMAL PIN INPUT BODY */
          <div className="p-5 space-y-4">
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3 text-xs text-amber-900 leading-relaxed font-medium">
              <span className="font-bold text-amber-950">Action:</span> {reason}
            </div>

            <p className="text-xs text-slate-500 text-center">
              Enter the 4–6 digit Manager Approval PIN to authorize.
            </p>

            {/* Hidden real input for physical keyboard / auto-focus */}
            <input
              ref={inputRef}
              type="password"
              maxLength={6}
              value={pin}
              onChange={(e) => {
                const val = e.target.value.replace(/\D/g, '');
                setPin(val);
                if (val.length >= 4) handleVerify(val);
              }}
              className="opacity-0 absolute -z-10 pointer-events-none"
              autoFocus
            />

            {/* Masked PIN Display */}
            <div
              onClick={() => inputRef.current?.focus()}
              className="flex justify-center gap-3 py-2 cursor-pointer"
            >
              {[0, 1, 2, 3].map((idx) => {
                const filled = idx < pin.length;
                return (
                  <div
                    key={idx}
                    className={`w-12 h-12 rounded-xl flex items-center justify-center text-xl font-bold border-2 transition-all ${
                      filled
                        ? 'border-red-600 bg-red-50 text-red-700 shadow-sm'
                        : 'border-slate-300 bg-slate-50 text-transparent'
                    }`}
                  >
                    {filled ? '●' : '○'}
                  </div>
                );
              })}
            </div>

            {/* Warning when attempts are declining */}
            {attemptsRemaining !== null && attemptsRemaining < 5 && (
              <div className="text-center text-[11px] font-bold text-amber-700 bg-amber-50 py-1 px-2.5 rounded border border-amber-200">
                ⚠️ {attemptsRemaining} attempt(s) remaining before 15-min lockout.
              </div>
            )}

            {errorMsg && (
              <div className="text-center text-xs font-semibold text-red-600 bg-red-50 py-1.5 px-3 rounded border border-red-200 animate-shake">
                {errorMsg}
              </div>
            )}

            {/* Touch Numpad */}
            <div className="grid grid-cols-3 gap-2 pt-2">
              {[1, 2, 3, 4, 5, 6, 7, 8, 9].map((num) => (
                <button
                  key={num}
                  type="button"
                  onClick={() => handleDigit(num.toString())}
                  className="h-11 rounded-lg bg-slate-100 hover:bg-slate-200 active:bg-slate-300 text-slate-800 font-bold text-base transition-colors"
                >
                  {num}
                </button>
              ))}
              <button
                type="button"
                onClick={handleClear}
                className="h-11 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-600 font-semibold text-xs transition-colors"
              >
                CLEAR
              </button>
              <button
                type="button"
                onClick={() => handleDigit('0')}
                className="h-11 rounded-lg bg-slate-100 hover:bg-slate-200 active:bg-slate-300 text-slate-800 font-bold text-base transition-colors"
              >
                0
              </button>
              <button
                type="button"
                onClick={handleBackspace}
                className="h-11 rounded-lg bg-slate-100 hover:bg-slate-200 text-slate-700 flex items-center justify-center transition-colors"
              >
                <Delete className="w-5 h-5" />
              </button>
            </div>

            {/* Footer */}
            <div className="bg-slate-50 -mx-5 -mb-5 px-5 py-3 border-t border-slate-200 flex items-center justify-between">
              <button
                type="button"
                onClick={onCancel}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:text-slate-800 transition-colors"
              >
                Cancel (Esc)
              </button>
              <button
                type="button"
                onClick={() => handleVerify(pin)}
                disabled={pin.length < 4 || isVerifying}
                className="px-5 py-2 text-xs font-bold text-white bg-red-600 hover:bg-red-700 disabled:opacity-50 disabled:pointer-events-none rounded-lg shadow-sm flex items-center gap-1.5 transition-all"
              >
                <KeyRound className="w-4 h-4" />
                {isVerifying ? 'Verifying...' : 'Authorize (Enter)'}
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
