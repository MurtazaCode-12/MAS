'use client';

import React, { useState, useEffect, useRef } from 'react';
import { useHotkeys } from 'react-hotkeys-hook';
import { X, Printer, MessageCircle, Mail, Download, AlertTriangle } from 'lucide-react';
import { formatINR } from '@/lib/money';
import { BillPrintData } from '@/lib/printer';
import { PrintPaperFormat, loadWorkstationPrinterConfig } from '@/lib/printer-config';
import { formatThermalPlainText } from '@/lib/escpos-builder';
import { buildA4InvoiceHtml, buildA5MemoHtml, buildEstimateMemoHtml } from '@/lib/invoice-templates';
import { printVoucher } from '@/lib/print-dispatcher';
import { downloadPdfBlob } from '@/lib/print-pdf';
import { formatUserError } from '@/lib/format-user-error';
import { formatBillPrintDataMessage, dispatchViaEmail, extractPartyPhoneNumbers, type PartyPhoneCandidate } from '@/lib/dispatch-utils';
import { generateInvoicePdfBlob } from '@/lib/pdf-blob-generator';
import { sendDocumentOnWhatsApp } from '@/lib/whatsapp-share';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useBusinessIdentity } from '@/config/business-identity';
import WhatsAppMultiNumberModal from '@/components/modals/WhatsAppMultiNumberModal';

interface PakkaGSTInvoiceModalProps {
  data: BillPrintData;
  storeId?: string;
  partyId?: string;
  invoiceId?: string;
  remarks?: string;
  onClose: () => void;
}

export default function PakkaGSTInvoiceModal({
  data,
  storeId,
  partyId,
  invoiceId,
  remarks,
  onClose,
}: PakkaGSTInvoiceModalProps) {
  const { activeStore } = useTenantConfig();
  const { business } = useBusinessIdentity();
  const printButtonRef = useRef<HTMLButtonElement>(null);

  const [printLayout, setPrintLayout] = useState<PrintPaperFormat>(() => {
    if (typeof window !== 'undefined') {
      const cfg = loadWorkstationPrinterConfig();
      return data.invoiceType === 'PAKKA_GST' ? cfg.taxInvoiceFormat : cfg.estimateMemoFormat;
    }
    return data.invoiceType === 'PAKKA_GST' ? 'A4' : 'MEMO_100x148';
  });

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const cfg = loadWorkstationPrinterConfig();
    setPrintLayout(data.invoiceType === 'PAKKA_GST' ? cfg.taxInvoiceFormat : cfg.estimateMemoFormat);
  }, [data.invoiceType, data.invoiceNumber]);

  const handleSelectLayout = (layout: PrintPaperFormat) => {
    setPrintLayout(layout);
    setPrintError(null);
    if (typeof window !== 'undefined') {
      localStorage.setItem(`mas_layout_${data.invoiceType}`, layout);
    }
  };

  const storeName = business.tradeName || data.storeName;
  const storeAddress = business.address
    ? `${business.address.line1}, ${business.address.city}, ${business.address.state} - ${business.address.pincode}`
    : data.storeAddress;
  const storePhone = business.phone || data.storePhone;
  const storeGstin = business.gstin || data.storeGstin;
  const stateName = business.address?.state || 'Maharashtra';
  const stateCode = business.address?.stateCode || '27';

  const storeMeta = React.useMemo(
    () => ({
      name: storeName,
      legalName: business.legalName,
      address: storeAddress,
      phone: storePhone,
      gstin: data.invoiceType === 'PAKKA_GST' ? storeGstin : undefined,
      stateName,
      stateCode,
    }),
    [storeName, business.legalName, storeAddress, storePhone, data.invoiceType, storeGstin, stateName, stateCode]
  );

  const widthChars: 48 | 32 = printLayout === 'THERMAL_58MM' ? 32 : 48;
  const thermalText = formatThermalPlainText(data, storeMeta, widthChars);
  const [isPrinting, setIsPrinting] = useState(false);
  const [printError, setPrintError] = useState<string | null>(null);

  const previewHtml = React.useMemo(() => {
    if (printLayout === 'THERMAL_80MM' || printLayout === 'THERMAL_58MM') return '';
    if (data.invoiceType === 'KACCHA_ESTIMATE') {
      if (printLayout === 'MEMO_100x148') return buildEstimateMemoHtml(data, storeMeta);
      if (printLayout === 'A5') return buildA5MemoHtml(data, storeMeta);
    }
    const fmt = printLayout === 'A5' ? 'A5' : 'A4';
    return buildA4InvoiceHtml(data, storeMeta, fmt);
  }, [data, storeMeta, printLayout]);

  useEffect(() => {
    const timer = setTimeout(() => {
      printButtonRef.current?.focus();
    }, 40);
    return () => clearTimeout(timer);
  }, []);

  const [dispatchFeedback, setDispatchFeedback] = useState<string | null>(null);

  const [isSendingWhatsapp, setIsSendingWhatsapp] = useState(false);
  const [waMultiCandidates, setWaMultiCandidates] = useState<PartyPhoneCandidate[]>([]);
  const [showWaMultiModal, setShowWaMultiModal] = useState(false);

  const dispatchVoucherToPhone = async (
    targetPhone: string,
    existingSignedUrl?: string | null
  ): Promise<{ ok: boolean; signedUrl?: string; error?: string; popupBlocked?: boolean }> => {
    setIsSendingWhatsapp(true);
    setDispatchFeedback(existingSignedUrl ? 'Opening WhatsApp...' : 'Generating & uploading PDF...');
    try {
      const pdfBlob = generateInvoicePdfBlob(
        { ...data, storeName },
        {
          ...(activeStore || {}),
          name: storeName,
          legal_name: business.legalName || activeStore?.legal_name,
          full_address: storeAddress,
          phone: storePhone,
          gstin: data.invoiceType === 'PAKKA_GST' ? storeGstin : undefined,
        },
        null,
        printLayout === 'MEMO_100x148'
          ? 'MEMO_100x148'
          : printLayout === 'A5'
            ? 'A5'
            : data.invoiceType === 'PAKKA_GST'
              ? 'A4'
              : 'MEMO_100x148'
      );
      const res = await sendDocumentOnWhatsApp({
        storeId: storeId || activeStore?.id || '',
        storeName,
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
        onProgress: (m) => setDispatchFeedback(m),
      });
      if (!res.ok) {
        setDispatchFeedback(res.error || 'Could not send WhatsApp PDF link.');
      } else if (res.popupBlocked) {
        setDispatchFeedback('PDF uploaded! Use the popup action bar to open WhatsApp or copy the 30-day link.');
      } else {
        setDispatchFeedback(`PDF uploaded & opened WhatsApp for ${data.customerName}`);
      }
      setTimeout(() => setDispatchFeedback(null), 5000);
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

  const handleDispatchWhatsApp = async () => {
    if (isSendingWhatsapp) return;
    const candidates = extractPartyPhoneNumbers(data, data.customerWhatsapp || data.customerPhone);
    if (candidates.length > 1) {
      setWaMultiCandidates(candidates);
      setShowWaMultiModal(true);
      return;
    }
    await dispatchVoucherToPhone(candidates[0]?.normalized || data.customerWhatsapp || data.customerPhone || '');
  };

  const handleDispatchEmail = () => {
    const { subject, body } = formatBillPrintDataMessage({ ...data, storeName });
    const res = dispatchViaEmail(data.customerEmail, subject, body);
    setDispatchFeedback(
      res.opened
        ? `Opened email draft for ${data.customerEmail}`
        : res.copied
        ? 'No Accounts email on file — email text copied to clipboard!'
        : null
    );
    setTimeout(() => setDispatchFeedback(null), 3500);
  };

  useHotkeys('alt+w', (e) => {
    e.preventDefault();
    handleDispatchWhatsApp();
  });

  useHotkeys('alt+m', (e) => {
    e.preventDefault();
    handleDispatchEmail();
  });

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (showWaMultiModal) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        onClose();
      } else if (e.key === 'Enter') {
        const activeEl = document.activeElement as HTMLElement | null;
        if (activeEl?.dataset?.previewAction === 'secondary') return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        if (!isPrinting) {
          void handlePrint(false);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  });

  const handlePrint = async (forceBrowserFallback = false) => {
    setIsPrinting(true);
    setPrintError(null);
    try {
      const res = await printVoucher(data, {
        formatOverride: printLayout,
        storeMeta,
        forceBrowserFallback,
      });
      if (!res.ok) {
        setPrintError(res.message || res.error || 'Printer could not complete job.');
        return;
      }
      setDispatchFeedback(res.usedFallback ? `⚠️ ${res.message}` : res.message);
      setTimeout(() => setDispatchFeedback(null), res.usedFallback ? 5000 : 3000);
      onClose();
    } catch (err: unknown) {
      setPrintError(formatUserError(err).message);
    } finally {
      setIsPrinting(false);
    }
  };

  const handleDownloadPdf = () => {
    const pdfFormat =
      printLayout === 'MEMO_100x148'
        ? 'MEMO_100x148'
        : printLayout === 'A5'
          ? 'A5'
          : data.invoiceType === 'PAKKA_GST'
            ? 'A4'
            : 'MEMO_100x148';
    const pdfBlob = generateInvoicePdfBlob(
      { ...data, storeName },
      {
        ...(activeStore || {}),
        name: storeName,
        legal_name: business.legalName || activeStore?.legal_name,
        full_address: storeAddress,
        phone: storePhone,
        gstin: data.invoiceType === 'PAKKA_GST' ? storeGstin : undefined,
      },
      null,
      pdfFormat
    );
    const prefix = data.invoiceType === 'PAKKA_GST' ? 'TaxInvoice' : 'EstimateMemo';
    const safeNo = String(data.invoiceNumber || 'Document').replace(/[^A-Za-z0-9_-]/g, '_');
    downloadPdfBlob(pdfBlob, `${prefix}_${safeNo}`);
    setDispatchFeedback(`Downloaded ${pdfFormat === 'MEMO_100x148' ? '10.06×14.8cm Memo' : pdfFormat} PDF for ${data.invoiceNumber}`);
    setTimeout(() => setDispatchFeedback(null), 3000);
  };

  useHotkeys('f10', (e) => {
    e.preventDefault();
    void handlePrint();
  });

  const isThermalLayout = printLayout === 'THERMAL_80MM' || printLayout === 'THERMAL_58MM';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-3 md:p-4 overflow-y-auto select-none">
      <div className={`bg-white rounded-lg shadow-2xl border border-slate-300 w-full overflow-hidden my-auto transition-all ${
        printLayout === 'MEMO_100x148'
          ? 'max-w-xl'
          : printLayout === 'A5'
            ? 'max-w-2xl'
            : isThermalLayout
              ? 'max-w-md'
              : 'max-w-4xl'
      }`}>
        {/* Action Toolbar */}
        <div className="bg-slate-900 text-white px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 no-print border-b border-slate-800">
          <div className="flex items-center space-x-2">
            <Printer className="w-4 h-4 text-blue-400" />
            <span className="font-semibold text-xs sm:text-sm">
              {data.invoiceType === 'KACCHA_ESTIMATE'
                ? 'Estimate Memo Preview'
                : 'Tax Invoice Preview'}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {/* Print Layout Selector */}
            <div className="bg-slate-800 p-0.5 rounded-lg border border-slate-700 flex text-xs">
              {data.invoiceType !== 'PAKKA_GST' && (
                <button
                  type="button"
                  onClick={() => handleSelectLayout('MEMO_100x148')}
                  className={`px-2 py-1 rounded font-medium transition-colors ${
                    printLayout === 'MEMO_100x148' ? 'bg-blue-600 text-white font-bold' : 'text-slate-400 hover:text-white'
                  }`}
                  title="Custom Estimate Memo (10.06 × 14.8 cm)"
                >
                  10×14.8cm
                </button>
              )}
              <button
                type="button"
                onClick={() => handleSelectLayout('A4')}
                className={`px-2 py-1 rounded font-medium transition-colors ${
                  printLayout === 'A4' ? 'bg-blue-600 text-white font-bold' : 'text-slate-400 hover:text-white'
                }`}
                title="A4 Full Page PDF"
              >
                A4 PDF
              </button>
              <button
                type="button"
                onClick={() => handleSelectLayout('A5')}
                className={`px-2 py-1 rounded font-medium transition-colors ${
                  printLayout === 'A5' ? 'bg-blue-600 text-white font-bold' : 'text-slate-400 hover:text-white'
                }`}
                title="A5 Half-Page (148x210mm) Compact PDF"
              >
                A5 PDF
              </button>
              <button
                type="button"
                onClick={() => handleSelectLayout('THERMAL_80MM')}
                className={`px-2 py-1 rounded font-medium transition-colors ${
                  printLayout === 'THERMAL_80MM' ? 'bg-blue-600 text-white font-bold' : 'text-slate-400 hover:text-white'
                }`}
                title="80mm Thermal ESC/POS Slip (48 cols)"
              >
                80mm
              </button>
              <button
                type="button"
                onClick={() => handleSelectLayout('THERMAL_58MM')}
                className={`px-2 py-1 rounded font-medium transition-colors ${
                  printLayout === 'THERMAL_58MM' ? 'bg-blue-600 text-white font-bold' : 'text-slate-400 hover:text-white'
                }`}
                title="58mm Compact Thermal Slip (32 cols)"
              >
                58mm
              </button>
            </div>

            <button
              type="button"
              data-preview-action="secondary"
              onClick={handleDispatchWhatsApp}
              className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs px-2.5 py-1.5 rounded-md flex items-center space-x-1 font-bold transition-colors cursor-pointer"
              title="Send PDF & Message via WhatsApp (Alt+W)"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              <span>WhatsApp</span>
            </button>
            <button
              type="button"
              data-preview-action="secondary"
              onClick={handleDispatchEmail}
              className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs px-2.5 py-1.5 rounded-md flex items-center space-x-1 font-bold transition-colors cursor-pointer"
              title="Send Bill via Accounts Email (Alt+M)"
            >
              <Mail className="w-3.5 h-3.5" />
              <span>Email</span>
            </button>
            <button
              type="button"
              data-preview-action="secondary"
              onClick={handleDownloadPdf}
              className="bg-slate-700 hover:bg-slate-600 text-white text-xs px-2.5 py-1.5 rounded-md flex items-center space-x-1 font-bold transition-colors cursor-pointer"
              title="Download PDF"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Download PDF</span>
            </button>
            <button
              ref={printButtonRef}
              type="button"
              disabled={isPrinting}
              onClick={() => void handlePrint(false)}
              className="bg-blue-600 hover:bg-blue-700 focus:ring-2 focus:ring-blue-300 disabled:opacity-50 text-white text-xs px-3 py-1.5 rounded-md flex items-center space-x-1.5 font-bold transition-colors cursor-pointer shadow-sm"
              title="Print Document (Enter / F10)"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>{isPrinting ? 'Printing...' : 'Print'}</span>
            </button>
            <button
              type="button"
              data-preview-action="secondary"
              onClick={onClose}
              className="text-slate-300 hover:text-white px-2 py-1 rounded border border-slate-700 text-xs font-semibold inline-flex items-center gap-1 cursor-pointer"
              title="Close Preview (Esc)"
            >
              <X className="w-4 h-4" />
              <span className="hidden sm:inline">Close (Esc)</span>
            </button>
          </div>
        </div>

        {dispatchFeedback && (
          <div className="bg-emerald-50 border-b border-emerald-200 text-emerald-900 px-4 py-1.5 text-xs font-semibold no-print">
            {dispatchFeedback}
          </div>
        )}

        {printError && (
          <div className="bg-amber-50 border-b border-amber-200 text-amber-950 px-4 py-2 text-xs flex flex-wrap items-center justify-between gap-2 no-print">
            <div className="flex items-center gap-2 font-medium">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>{printError}</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void handlePrint(true)}
                className="px-2.5 py-1 bg-white border border-amber-300 hover:bg-amber-100 text-amber-900 font-semibold rounded cursor-pointer"
              >
                Browser Print Fallback
              </button>
              <button
                type="button"
                onClick={handleDownloadPdf}
                className="px-2.5 py-1 bg-blue-600 hover:bg-blue-700 text-white font-semibold rounded cursor-pointer"
              >
                Download PDF
              </button>
            </div>
          </div>
        )}

        {/* Exact 1:1 Document Preview Frame */}
        {isThermalLayout ? (
          <div className="p-4 bg-slate-100 flex justify-center max-h-[74vh] overflow-y-auto">
            <pre
              className={`bg-white text-slate-900 p-4 font-mono text-[11px] leading-tight shadow-md border border-slate-300 whitespace-pre overflow-x-hidden ${
                printLayout === 'THERMAL_58MM' ? 'w-60' : 'w-80'
              }`}
            >
              {thermalText}
            </pre>
          </div>
        ) : (
          <div className="bg-[#E2E8F0] p-4 flex justify-center overflow-auto max-h-[72vh]">
            <div
              className={`bg-white shadow-lg border border-slate-300 overflow-hidden shrink-0 ${
                printLayout === 'MEMO_100x148'
                  ? 'w-[470px] max-w-[95vw] h-[720px]'
                  : printLayout === 'A5'
                    ? 'w-[565px] h-[740px]'
                    : 'w-full max-w-[810px] h-[70vh]'
              }`}
            >
              <iframe
                title="Final Document Preview"
                srcDoc={previewHtml}
                className="w-full h-full border-0 bg-white block"
              />
            </div>
          </div>
        )}

        {remarks && remarks.trim() && (
          <div className="px-4 py-1.5 bg-[#F8FAFC] border-t border-slate-200 text-xs text-[#475569] no-print">
            <strong className="text-[#0F172A]">Remarks:</strong> {remarks}
          </div>
        )}

        {/* Bottom Modal Action Footer */}
        <div className="bg-[#F8FAFC] border-t border-slate-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 no-print">
          <span className="text-xs text-[#64748B] font-medium">
            {data.invoiceType === 'KACCHA_ESTIMATE' ? 'Estimate Memo' : 'Tax Invoice'} #{data.invoiceNumber} &bull;{' '}
            <strong className="font-mono text-[#0F172A]">{formatINR(data.totalPaise)}</strong>
          </span>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleDispatchWhatsApp}
              className="h-9 px-3 bg-white hover:bg-[#ECFDF5] border border-emerald-300 text-[#047857] font-semibold rounded-[6px] text-xs inline-flex items-center gap-1.5 cursor-pointer"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              <span>WhatsApp</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadPdf}
              className="h-9 px-3 bg-white hover:bg-[#F1F5F9] border border-[#CBD5E1] text-[#0F172A] font-semibold rounded-[6px] text-xs inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5 text-[#2563EB]" />
              <span>Download PDF</span>
            </button>
            <button
              type="button"
              disabled={isPrinting}
              onClick={() => void handlePrint(false)}
              className="h-9 px-4 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white font-bold rounded-[6px] text-xs inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>{isPrinting ? 'Printing...' : 'Print'}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              className="h-9 px-3 bg-white hover:bg-[#F1F5F9] border border-[#CBD5E1] text-[#475569] font-semibold rounded-[6px] text-xs cursor-pointer"
            >
              Close (Esc)
            </button>
          </div>
        </div>
      </div>
      <WhatsAppMultiNumberModal
        isOpen={showWaMultiModal}
        partyName={data.customerName}
        docLabel={`${data.invoiceType === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'} #${data.invoiceNumber}`}
        candidates={waMultiCandidates}
        onSendToPhone={(phone, existingSignedUrl) =>
          dispatchVoucherToPhone(phone, existingSignedUrl)
        }
        onClose={() => setShowWaMultiModal(false)}
      />
    </div>
  );
}
