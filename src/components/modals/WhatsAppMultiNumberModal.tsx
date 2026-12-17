'use client';

import React, { useEffect, useState } from 'react';
import { MessageCircle, Check, Loader2, X, Send, Phone } from 'lucide-react';
import type { PartyPhoneCandidate } from '@/lib/dispatch-utils';

export interface WhatsAppMultiNumberModalProps {
  isOpen: boolean;
  partyName: string;
  docLabel?: string;
  candidates: PartyPhoneCandidate[];
  onSendToPhone: (
    phoneNormalized: string,
    existingSignedUrl?: string | null
  ) => Promise<{ ok: boolean; signedUrl?: string; error?: string; popupBlocked?: boolean }>;
  onClose: () => void;
}

export default function WhatsAppMultiNumberModal({
  isOpen,
  partyName,
  docLabel = 'Document',
  candidates,
  onSendToPhone,
  onClose,
}: WhatsAppMultiNumberModalProps) {
  const [cachedSignedUrl, setCachedSignedUrl] = useState<string | null>(null);
  const [sendingPhone, setSendingPhone] = useState<string | null>(null);
  const [sentPhones, setSentPhones] = useState<Record<string, boolean>>({});
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!isOpen) return;
    setCachedSignedUrl(null);
    setSendingPhone(null);
    setSentPhones({});
    setErrorMsg(null);
  }, [isOpen, partyName, docLabel]);

  useEffect(() => {
    if (!isOpen) return;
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
  }, [isOpen, onClose]);

  if (!isOpen || candidates.length === 0) return null;

  const handleClickSend = async (candidate: PartyPhoneCandidate) => {
    if (sendingPhone) return;
    setSendingPhone(candidate.normalized);
    setErrorMsg(null);
    try {
      const res = await onSendToPhone(candidate.normalized, cachedSignedUrl);
      if (res.signedUrl && !cachedSignedUrl) {
        setCachedSignedUrl(res.signedUrl);
      }
      if (res.ok) {
        setSentPhones((prev) => ({ ...prev, [candidate.normalized]: true }));
      } else {
        setErrorMsg(res.error || 'Could not send PDF via WhatsApp.');
      }
    } catch (err: any) {
      setErrorMsg(err?.message || 'Failed to dispatch WhatsApp PDF.');
    } finally {
      setSendingPhone(null);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[70] bg-slate-900/55 backdrop-blur-[1px] flex items-center justify-center p-4 select-none"
      role="dialog"
      aria-modal="true"
      aria-label={`Select WhatsApp number for ${partyName}`}
    >
      <div className="bg-white border border-[#E2E8F0] rounded-[8px] shadow-xl w-full max-w-md overflow-hidden">
        {/* Flat Commercial Header */}
        <div className="px-4 py-3 border-b border-[#E2E8F0] flex items-center justify-between bg-white">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-[6px] bg-[#ECFDF5] border border-emerald-200 text-[#059669] flex items-center justify-center shrink-0">
              <MessageCircle className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-[#0F172A] truncate">
                Select WhatsApp Number
              </h3>
              <p className="text-xs text-[#475569] truncate">
                {partyName} &bull; {docLabel}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-9 w-9 rounded-[6px] flex items-center justify-center text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] cursor-pointer"
            title="Close (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-4 space-y-2.5 bg-[#F8FAFC]">
          <p className="text-xs text-[#475569]">
            Multiple numbers are saved for this party. Click <strong className="text-[#0F172A]">Send</strong> on each number to open WhatsApp directly with the PDF link:
          </p>

          {errorMsg && (
            <div className="p-2.5 bg-[#FEF2F2] border border-red-200 rounded-[6px] text-xs font-medium text-[#B91C1C]">
              {errorMsg}
            </div>
          )}

          <div className="space-y-2">
            {candidates.map((c, idx) => {
              const isBusy = sendingPhone === c.normalized;
              const isSent = Boolean(sentPhones[c.normalized]);
              return (
                <div
                  key={c.normalized}
                  className="bg-white border border-[#E2E8F0] rounded-[6px] px-3 py-2.5 flex items-center justify-between gap-3"
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <div className="w-7 h-7 rounded-[6px] bg-[#F8FAFC] border border-[#E2E8F0] text-[#475569] flex items-center justify-center shrink-0">
                      <Phone className="w-3.5 h-3.5" />
                    </div>
                    <div className="min-w-0">
                      <div className="text-[15px] font-mono font-semibold text-[#0F172A] tabular-nums truncate">
                        {c.display}
                      </div>
                      <div className="text-[11px] text-[#64748B]">
                        {idx === 0 ? 'Primary WhatsApp / Contact' : `Contact #${idx + 1}`}
                      </div>
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={Boolean(sendingPhone)}
                    onClick={() => void handleClickSend(c)}
                    className={`h-9 px-3.5 rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 transition-colors cursor-pointer shrink-0 disabled:opacity-60 ${
                      isSent
                        ? 'bg-[#ECFDF5] border border-emerald-200 text-[#047857] hover:bg-emerald-100'
                        : 'bg-[#059669] hover:bg-[#047857] text-white'
                    }`}
                  >
                    {isBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : isSent ? (
                      <Check className="w-3.5 h-3.5" />
                    ) : (
                      <Send className="w-3.5 h-3.5" />
                    )}
                    <span>{isBusy ? 'Sending...' : isSent ? 'Send Again' : 'Send'}</span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        {/* Footer */}
        <div className="px-4 py-2.5 bg-white border-t border-[#E2E8F0] flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="h-9 px-4 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] text-xs font-semibold cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
}
