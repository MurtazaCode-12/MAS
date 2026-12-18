'use client';

import React, { useState, useEffect } from 'react';
import { useHotkeys } from 'react-hotkeys-hook';
import { X, Printer, MessageCircle, Mail, Download, AlertTriangle } from 'lucide-react';
import { BillPrintData } from '@/lib/printer';
import { formatINR } from '@/lib/money';
import { formatThermalPlainText } from '@/lib/escpos-builder';
import { loadWorkstationPrinterConfig } from '@/lib/printer-config';
import { printVoucher, downloadVoucherPdf } from '@/lib/print-dispatcher';
import { formatUserError } from '@/lib/format-user-error';
import { formatBillPrintDataMessage, dispatchViaEmail, extractPartyPhoneNumbers, type PartyPhoneCandidate } from '@/lib/dispatch-utils';
import { generateInvoicePdfBlob } from '@/lib/pdf-blob-generator';
import { sendDocumentOnWhatsApp } from '@/lib/whatsapp-share';
import { useTenantConfig } from '@/context/TenantConfigContext';
import WhatsAppMultiNumberModal from '@/components/modals/WhatsAppMultiNumberModal';

interface KacchaReceiptModalProps {
  data: BillPrintData;
  storeId?: string;
  partyId?: string;
  invoiceId?: string;
  onClose: () => void;
}

export default function KacchaReceiptModal({
  data,
  storeId,
  partyId,
  invoiceId,
  onClose,
}: KacchaReceiptModalProps) {
  const { activeStore } = useTenantConfig();
  const [paperWidthMm, setPaperWidthMm] = useState<80 | 58>(() => {
    if (typeof window !== 'undefined') {
      const cfg = loadWorkstationPrinterConfig();
      if (cfg.estimateMemoFormat === 'THERMAL_58MM') return 58;
    }
    return 80;
  });
  const receiptText = formatThermalPlainText(data, {}, paperWidthMm === 58 ? 32 : 48);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [printError, setPrintError] = useState<string | null>(null);
  const [isPrinting, setIsPrinting] = useState(false);

  const handlePrint = async (forceBrowserFallback = false) => {
    setIsPrinting(true);
    setPrintError(null);
    try {
      const res = await printVoucher(data, {
        formatOverride: paperWidthMm === 58 ? 'THERMAL_58MM' : 'THERMAL_80MM',
        forceBrowserFallback,
      });
      if (!res.ok) {
        setPrintError(res.message || res.error || 'Thermal printer unavailable.');
        return;
      }
      if (res.usedFallback) {
        setFeedback(`⚠️ ${res.message}`);
        setTimeout(() => setFeedback(null), 5000);
        return;
      }
      onClose();
    } catch (err: unknown) {
      setPrintError(formatUserError(err).message);
    } finally {
      setIsPrinting(false);
    }
  };

  const handleDownloadPdf = () => {
    downloadVoucherPdf(data, 'MEMO_100x148');
    setFeedback(`Downloaded 10.06×14.8cm Memo PDF for ${data.invoiceNumber}`);
    setTimeout(() => setFeedback(null), 3000);
  };

  const [isSendingWhatsapp, setIsSendingWhatsapp] = useState(false);
  const [waMultiCandidates, setWaMultiCandidates] = useState<PartyPhoneCandidate[]>([]);
  const [showWaMultiModal, setShowWaMultiModal] = useState(false);

  const dispatchKacchaToPhone = async (
    targetPhone: string,
    existingSignedUrl?: string | null
  ): Promise<{ ok: boolean; signedUrl?: string; error?: string; popupBlocked?: boolean }> => {
    setIsSendingWhatsapp(true);
    setFeedback(existingSignedUrl ? 'Opening WhatsApp...' : 'Generating & uploading PDF...');
    try {
      const pdfBlob = generateInvoicePdfBlob(data, activeStore);
      const res = await sendDocumentOnWhatsApp({
        storeId: storeId || activeStore?.id || '',
        storeName: activeStore?.trade_name || activeStore?.name || data.storeName,
        phone: targetPhone,
        partyId: partyId || null,
        partyName: data.customerName,
        docId: invoiceId || data.invoiceNumber,
        docNumber: data.invoiceNumber,
        docType: data.invoiceType,
        amountFormatted: formatINR(data.totalPaise),
        summaryLines: [
          `Date: ${data.invoiceDate}`,
          `Total Amount: ${formatINR(data.totalPaise)}`,
          Number(data.balanceDuePaise || 0) > 0
            ? `Balance Due: ${formatINR(data.balanceDuePaise)}`
            : 'Payment Status: PAID',
        ],
        pdfBlob,
        existingSignedUrl,
        onProgress: (m) => setFeedback(m),
      });
      if (!res.ok) {
        setFeedback(res.error || 'Could not send WhatsApp PDF link.');
      } else if (res.popupBlocked) {
        setFeedback('PDF uploaded! Use the popup banner to open WhatsApp or copy the link.');
      } else {
        setFeedback(`PDF uploaded & opened WhatsApp for ${data.customerName}`);
      }
      setTimeout(() => setFeedback(null), 5000);
      return {
        ok: res.ok,
        signedUrl: res.signedUrl,
        error: res.error,
        popupBlocked: res.popupBlocked,
      };
    } finally {
      setIsSendingWhatsapp(false);
    }
  };

  const handleWhatsApp = async () => {
    if (isSendingWhatsapp) return;
    const candidates = extractPartyPhoneNumbers(data, data.customerWhatsapp || data.customerPhone);
    if (candidates.length > 1) {
      setWaMultiCandidates(candidates);
      setShowWaMultiModal(true);
      return;
    }
    await dispatchKacchaToPhone(candidates[0]?.normalized || data.customerWhatsapp || data.customerPhone || '');
  };

  const handleEmail = () => {
    const { subject, body } = formatBillPrintDataMessage(data);
    const res = dispatchViaEmail(data.customerEmail, subject, body);
    setFeedback(
      res.opened
        ? `Opened email draft for ${data.customerEmail}`
        : 'No email on file — email summary copied to clipboard!'
    );
    setTimeout(() => setFeedback(null), 3000);
  };

  useHotkeys('alt+w', (e) => {
    e.preventDefault();
    handleWhatsApp();
  });

  useHotkeys('alt+m', (e) => {
    e.preventDefault();
    handleEmail();
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showWaMultiModal) return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [onClose, showWaMultiModal]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div className="bg-white rounded-lg shadow-xl border border-slate-300 w-full max-w-md overflow-hidden flex flex-col max-h-[90vh]">
        <div className="bg-slate-800 text-white px-4 py-2.5 flex items-center justify-between no-print">
          <div className="flex items-center space-x-2">
            <Printer className="w-4 h-4 text-emerald-400" />
            <span className="font-semibold text-sm">
              {data.invoiceType === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'} ({paperWidthMm}mm Thermal)
            </span>
          </div>
          <div className="flex items-center gap-2">
            <div className="bg-slate-900 p-0.5 rounded border border-slate-700 flex text-[11px]">
              <button
                type="button"
                onClick={() => setPaperWidthMm(80)}
                className={`px-2 py-0.5 rounded font-semibold ${
                  paperWidthMm === 80 ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                80mm
              </button>
              <button
                type="button"
                onClick={() => setPaperWidthMm(58)}
                className={`px-2 py-0.5 rounded font-semibold ${
                  paperWidthMm === 58 ? 'bg-emerald-600 text-white' : 'text-slate-400 hover:text-white'
                }`}
              >
                58mm
              </button>
            </div>
            <button onClick={onClose} className="text-slate-400 hover:text-white">
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {feedback && (
          <div className="bg-emerald-50 border-b border-emerald-200 text-emerald-900 px-4 py-1.5 text-xs font-semibold no-print">
            {feedback}
          </div>
        )}

        {printError && (
          <div className="bg-amber-50 border-b border-amber-200 text-amber-950 px-3 py-2 text-xs space-y-1.5 no-print">
            <div className="flex items-start gap-1.5 font-medium">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <span>{printError}</span>
            </div>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => void handlePrint(true)}
                className="px-2 py-1 bg-white border border-amber-300 hover:bg-amber-100 rounded font-semibold cursor-pointer"
              >
                Browser Print
              </button>
              <button
                type="button"
                onClick={handleDownloadPdf}
                className="px-2 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded font-semibold cursor-pointer"
              >
                Download PDF
              </button>
            </div>
          </div>
        )}

        <div className="p-4 bg-slate-100 flex-1 overflow-y-auto flex justify-center">
          {/* Clean English Thermal Slip */}
          <pre
            className={`bg-white text-slate-900 p-4 font-mono text-[11px] leading-tight shadow-md border border-slate-300 whitespace-pre overflow-x-hidden ${
              paperWidthMm === 58 ? 'w-60' : 'w-80'
            }`}
          >
            {receiptText}
          </pre>
        </div>

        <div className="bg-slate-200 px-3 py-2.5 border-t border-slate-300 flex flex-wrap justify-between items-center gap-2 text-xs no-print">
          <div className="flex space-x-1.5">
            <button
              type="button"
              onClick={handleWhatsApp}
              className="bg-emerald-700 hover:bg-emerald-800 text-white px-2.5 py-1.5 rounded font-bold flex items-center space-x-1 cursor-pointer"
              title="Send PDF & Message via WhatsApp (Alt+W)"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              <span>Alt+W</span>
            </button>
            <button
              type="button"
              onClick={handleEmail}
              className="bg-indigo-600 hover:bg-indigo-700 text-white px-2.5 py-1.5 rounded font-bold flex items-center space-x-1 cursor-pointer"
              title="Send via Email (Alt+M)"
            >
              <Mail className="w-3.5 h-3.5" />
              <span>Alt+M</span>
            </button>
          </div>
          <div className="flex space-x-1.5">
            <button
              type="button"
              onClick={handleDownloadPdf}
              className="bg-white hover:bg-slate-100 border border-slate-300 text-slate-800 px-2.5 py-1.5 rounded font-semibold flex items-center space-x-1 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Save PDF</span>
            </button>
            <button
              onClick={onClose}
              className="bg-slate-300 hover:bg-slate-400 text-slate-800 px-2.5 py-1.5 rounded cursor-pointer"
            >
              Close
            </button>
            <button
              type="button"
              disabled={isPrinting}
              onClick={() => void handlePrint(false)}
              className="bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white px-3 py-1.5 rounded font-medium flex items-center space-x-1 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>{isPrinting ? 'Printing...' : `Print ${paperWidthMm}mm (F9)`}</span>
            </button>
          </div>
        </div>
      </div>
      <WhatsAppMultiNumberModal
        isOpen={showWaMultiModal}
        partyName={data.customerName}
        docLabel={`Estimate Memo #${data.invoiceNumber}`}
        candidates={waMultiCandidates}
        onSendToPhone={(phone, existingSignedUrl) =>
          dispatchKacchaToPhone(phone, existingSignedUrl)
        }
        onClose={() => setShowWaMultiModal(false)}
      />
    </div>
  );
}
