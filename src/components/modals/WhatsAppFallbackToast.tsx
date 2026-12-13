'use client';

import React, { useEffect, useState } from 'react';
import { Check, Copy, Download, ExternalLink, AlertTriangle, X, MessageCircle } from 'lucide-react';
import {
  WHATSAPP_FALLBACK_EVENT,
  type WhatsAppFallbackToastPayload,
} from '@/lib/whatsapp-share';
import { downloadPdfBlob } from '@/lib/print-pdf';

export default function WhatsAppFallbackToast() {
  const [payload, setPayload] = useState<WhatsAppFallbackToastPayload | null>(null);
  const [copiedLabel, setCopiedLabel] = useState<string | null>(null);

  useEffect(() => {
    const onFallback = (e: Event) => {
      const detail = (e as CustomEvent<WhatsAppFallbackToastPayload>).detail;
      if (!detail) return;
      setCopiedLabel(null);
      setPayload(detail);
    };
    window.addEventListener(WHATSAPP_FALLBACK_EVENT, onFallback);
    return () => {
      window.removeEventListener(WHATSAPP_FALLBACK_EVENT, onFallback);
    };
  }, []);

  if (!payload) return null;

  const isPopupBlocked = payload.kind === 'POPUP_BLOCKED';

  const handleCopyLink = async () => {
    const textToCopy = payload.signedUrl || payload.fullText || '';
    if (!textToCopy) return;
    try {
      await navigator.clipboard?.writeText(textToCopy);
      setCopiedLabel('PDF Link Copied');
      setTimeout(() => setCopiedLabel(null), 2500);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleCopyMessage = async () => {
    if (!payload.fullText) return;
    try {
      await navigator.clipboard?.writeText(payload.fullText);
      setCopiedLabel('Message Copied');
      setTimeout(() => setCopiedLabel(null), 2500);
    } catch {
      // Ignore clipboard failure
    }
  };

  const handleDownloadLocal = () => {
    if (!payload.pdfBlob) return;
    downloadPdfBlob(payload.pdfBlob, payload.localFilename);
  };

  return (
    <div
      role="status"
      aria-live="polite"
      className="fixed bottom-4 right-4 z-[90] w-[calc(100vw-2rem)] max-w-md bg-white border border-[#CBD5E1] rounded-[6px] shadow-lg overflow-hidden no-print"
    >
      <div
        className={`px-4 py-2.5 flex items-center justify-between border-b border-[#E2E8F0] ${
          isPopupBlocked ? 'bg-[#ECFDF5] text-[#047857]' : 'bg-[#FFFBEB] text-[#92400E]'
        }`}
      >
        <div className="flex items-center gap-2 text-xs font-bold">
          {isPopupBlocked ? (
            <MessageCircle className="w-4 h-4 text-[#047857]" />
          ) : (
            <AlertTriangle className="w-4 h-4 text-[#D97706]" />
          )}
          <span>{payload.title}</span>
        </div>
        <button
          type="button"
          onClick={() => setPayload(null)}
          className="text-[#475569] hover:text-[#0F172A] p-0.5 cursor-pointer"
          title="Dismiss"
        >
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="p-3.5 space-y-3">
        <p className="text-xs text-[#334155] leading-relaxed">{payload.message}</p>

        <div className="flex flex-wrap items-center gap-2">
          {payload.whatsappUrl && (
            <a
              href={payload.whatsappUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => setTimeout(() => setPayload(null), 800)}
              className="h-9 px-3.5 bg-[#047857] hover:bg-emerald-800 text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              <span>Open WhatsApp</span>
            </a>
          )}

          {payload.signedUrl && (
            <button
              type="button"
              onClick={() => void handleCopyLink()}
              className="h-9 px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              {copiedLabel === 'PDF Link Copied' ? (
                <Check className="w-3.5 h-3.5 text-[#047857]" />
              ) : (
                <Copy className="w-3.5 h-3.5 text-[#2563EB]" />
              )}
              <span>{copiedLabel === 'PDF Link Copied' ? 'Copied Link!' : 'Copy PDF Link'}</span>
            </button>
          )}

          {payload.fullText && (
            <button
              type="button"
              onClick={() => void handleCopyMessage()}
              className="h-9 px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5 text-[#475569]" />
              <span>{copiedLabel === 'Message Copied' ? 'Copied!' : 'Copy Message'}</span>
            </button>
          )}

          {payload.pdfBlob && (
            <button
              type="button"
              onClick={handleDownloadLocal}
              className="h-9 px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-[#475569]" />
              <span>Download PDF</span>
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
