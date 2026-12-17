'use client';

import React, { useState, useEffect } from 'react';
import { useHotkeys } from 'react-hotkeys-hook';
import { X, Printer, MessageCircle, Mail, Download, AlertTriangle } from 'lucide-react';
import { formatINR, toRupees, computePercentagePaise, splitIntraStateGstPaise } from '@/lib/money';
import { BillPrintData } from '@/lib/printer';
import { PrintPaperFormat, loadWorkstationPrinterConfig } from '@/lib/printer-config';
import { formatThermalPlainText } from '@/lib/escpos-builder';
import { printVoucher, downloadVoucherPdf } from '@/lib/print-dispatcher';
import { formatUserError } from '@/lib/format-user-error';
import { formatBillPrintDataMessage, dispatchViaEmail, extractPartyPhoneNumbers, type PartyPhoneCandidate } from '@/lib/dispatch-utils';
import { generateInvoicePdfBlob } from '@/lib/pdf-blob-generator';
import { sendDocumentOnWhatsApp } from '@/lib/whatsapp-share';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useBusinessIdentity } from '@/config/business-identity';
import { MasLogo } from '@/components/BrandLogo';
import WhatsAppMultiNumberModal from '@/components/modals/WhatsAppMultiNumberModal';

interface PakkaGSTInvoiceModalProps {
  data: BillPrintData;
  storeId?: string;
  partyId?: string;
  invoiceId?: string;
  onClose: () => void;
}

export default function PakkaGSTInvoiceModal({
  data,
  storeId,
  partyId,
  invoiceId,
  onClose,
}: PakkaGSTInvoiceModalProps) {
  const { activeStore } = useTenantConfig();
  const { business } = useBusinessIdentity();

  const [printLayout, setPrintLayout] = useState<PrintPaperFormat>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem(`mas_layout_${data.invoiceType}`);
      if (saved === 'THERMAL') return 'THERMAL_80MM';
      if (saved === 'A4' || saved === 'A5' || saved === 'THERMAL_80MM' || saved === 'THERMAL_58MM') {
        return saved;
      }
      const cfg = loadWorkstationPrinterConfig();
      return data.invoiceType === 'PAKKA_GST' ? cfg.taxInvoiceFormat : cfg.estimateMemoFormat;
    }
    return data.invoiceType === 'PAKKA_GST' ? 'A4' : 'A5';
  });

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

  // Group items by GST Slab for statutory Tax Invoices
  const gstSlabSummary = React.useMemo(() => {
    if (data.invoiceType !== 'PAKKA_GST') return [];
    const map = new Map<number, { taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }>();
    for (const it of data.items) {
      const rate = it.gstRate || 0;
      const cur = map.get(rate) || { taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
      cur.taxablePaise += it.taxablePaise;
      map.set(rate, cur);
    }
    const isInter = Boolean(data.igstPaise > 0);
    return Array.from(map.entries())
      .map(([rate, vals]) => {
        let c = 0;
        let s = 0;
        let i = 0;
        if (isInter) {
          i = computePercentagePaise(vals.taxablePaise, rate);
        } else {
          const split = splitIntraStateGstPaise(vals.taxablePaise, rate);
          c = split.cgstPaise;
          s = split.sgstPaise;
        }
        return {
          rate,
          taxablePaise: vals.taxablePaise,
          cgstPaise: c,
          sgstPaise: s,
          igstPaise: i,
          totalTaxPaise: c + s + i,
        };
      })
      .sort((a, b) => a.rate - b.rate);
  }, [data]);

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
        printLayout === 'A5' ? 'A5' : data.invoiceType === 'PAKKA_GST' ? 'A4' : 'A5'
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
      if ((printLayout === 'THERMAL_80MM' || printLayout === 'THERMAL_58MM') && !res.usedFallback) {
        onClose();
      }
    } catch (err: unknown) {
      setPrintError(formatUserError(err).message);
    } finally {
      setIsPrinting(false);
    }
  };

  const handleDownloadPdf = () => {
    const pdfFormat = printLayout === 'A5' ? 'A5' : 'A4';
    downloadVoucherPdf(data, pdfFormat, storeMeta);
    setDispatchFeedback(`Downloaded ${pdfFormat} PDF for ${data.invoiceNumber}`);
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
        printLayout === 'A5' ? 'max-w-2xl' : isThermalLayout ? 'max-w-md' : 'max-w-4xl'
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
              onClick={handleDispatchWhatsApp}
              className="bg-emerald-600 hover:bg-emerald-700 text-white text-xs px-2.5 py-1.5 rounded-md flex items-center space-x-1 font-bold transition-colors cursor-pointer"
              title="Send PDF & Message via WhatsApp (Alt+W)"
            >
              <MessageCircle className="w-3.5 h-3.5" />
              <span>WhatsApp</span>
            </button>
            <button
              type="button"
              onClick={handleDispatchEmail}
              className="bg-indigo-600 hover:bg-indigo-700 text-white text-xs px-2.5 py-1.5 rounded-md flex items-center space-x-1 font-bold transition-colors cursor-pointer"
              title="Send Bill via Accounts Email (Alt+M)"
            >
              <Mail className="w-3.5 h-3.5" />
              <span>Email</span>
            </button>
            <button
              type="button"
              onClick={handleDownloadPdf}
              className="bg-slate-700 hover:bg-slate-600 text-white text-xs px-2.5 py-1.5 rounded-md flex items-center space-x-1 font-bold transition-colors cursor-pointer"
              title="Download Clean PDF"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Save PDF</span>
            </button>
            <button
              type="button"
              disabled={isPrinting}
              onClick={() => void handlePrint(false)}
              className="bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs px-3 py-1.5 rounded-md flex items-center space-x-1.5 font-bold transition-colors cursor-pointer shadow-sm"
            >
              <Printer className="w-3.5 h-3.5" />
              <span>{isPrinting ? 'Printing...' : `Print ${printLayout.replace('THERMAL_', '')} (F10)`}</span>
            </button>
            <button onClick={onClose} className="text-slate-400 hover:text-white p-1">
              <X className="w-5 h-5" />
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

        {/* Thermal Layout View */}
        {isThermalLayout ? (
          <div className="p-4 bg-slate-100 flex justify-center max-h-[80vh] overflow-y-auto">
            <pre
              className={`bg-white text-slate-900 p-4 font-mono text-[11px] leading-tight shadow-md border border-slate-300 whitespace-pre overflow-x-hidden ${
                printLayout === 'THERMAL_58MM' ? 'w-60' : 'w-80'
              }`}
            >
              {thermalText}
            </pre>
          </div>
        ) : (
          /* Printable A4 / A5 Layout View */
          <div
            className={`text-black bg-white font-sans leading-snug overflow-y-auto max-h-[82vh] ${
              printLayout === 'A5' ? 'p-4 text-[12px]' : 'p-8 text-xs'
            }`}
          >
            {data.isDuplicate && (
              <div className="bg-red-50 border-2 border-red-500 text-red-700 text-center font-bold text-[10px] py-1 mb-2 tracking-widest uppercase">
                DUPLICATE COPY
              </div>
            )}
            {data.invoiceType === 'KACCHA_ESTIMATE' && printLayout === 'A5' ? (
              <>
                <div className="border-b-2 border-black pb-2 mb-2 flex justify-between items-start gap-3">
                  <div>
                    <h2 className="font-bold text-base text-black">{storeName}</h2>
                    {storeAddress && <p className="text-xs text-slate-700">{storeAddress}</p>}
                    {storePhone && <p className="text-xs text-slate-700">Ph: {storePhone}</p>}
                  </div>
                  <div className="text-right text-xs font-mono shrink-0">
                    <div className="text-sm font-bold text-black">No: {data.invoiceNumber}</div>
                    <div>Date: {data.invoiceDate}</div>
                    {data.invoiceTime && <div>Time: {data.invoiceTime}</div>}
                  </div>
                </div>

                <div className="border border-slate-400 p-2.5 mb-2 grid grid-cols-2 gap-3 text-xs">
                  <div>
                    <h3 className="font-bold text-sm text-black">{data.customerName}</h3>
                    {(data.customerArea || data.customerAddress) && (
                      <p className="text-slate-700">
                        Area: {data.customerArea || data.customerAddress}
                      </p>
                    )}
                    {(() => {
                      const phones = extractPartyPhoneNumbers(data)
                        .map((c) => c.raw)
                        .join(' / ');
                      return phones ? <p className="text-slate-700 font-mono">Contact: {phones}</p> : null;
                    })()}
                  </div>
                  <div className="text-right space-y-0.5">
                    {(data.transportName || data.transporterName) && (
                      <p className="text-slate-800">
                        <span className="font-semibold">Transport:</span>{' '}
                        {data.transportName || data.transporterName}
                      </p>
                    )}
                    {data.lrNumber && (
                      <p className="text-slate-800 font-mono">LR: {data.lrNumber}</p>
                    )}
                    {data.packedBy && (
                      <p className="text-slate-800">
                        <span className="font-semibold">Packed By:</span> {data.packedBy}
                      </p>
                    )}
                    <p className="text-slate-700">Mode: {data.paymentMode || 'CASH'}</p>
                  </div>
                </div>
              </>
            ) : (
              <>
                {/* Top Header */}
                <div className="border border-slate-400 p-2.5 mb-2 flex justify-between items-center bg-slate-50">
                  <div className="flex items-center gap-3">
                    <MasLogo variant="print" />
                    <div>
                      <h1 className={`${printLayout === 'A5' ? 'text-sm' : 'text-base'} font-bold uppercase tracking-wider text-slate-900`}>
                        {data.invoiceType === 'KACCHA_ESTIMATE' ? 'ESTIMATE MEMO' : 'TAX INVOICE'}
                      </h1>
                      <p className={`${printLayout === 'A5' ? 'text-[9px]' : 'text-[10px]'} text-slate-600`}>
                        {data.invoiceType === 'KACCHA_ESTIMATE'
                          ? '(Commercial Estimate & Goods Movement Memo — Non-Statutory Statement)'
                          : '(Issued under Section 31 of CGST Act, 2017)'}
                      </p>
                    </div>
                  </div>
                  <div className="text-right">
                    {data.isDuplicate ? (
                      <span className={`${printLayout === 'A5' ? 'text-[9px]' : 'text-[10px]'} uppercase font-extrabold text-red-700 bg-red-50 border-2 border-red-600 px-2 py-0.5 rounded tracking-wider`}>
                        DUPLICATE COPY
                      </span>
                    ) : (
                      <span className={`${printLayout === 'A5' ? 'text-[9px]' : 'text-[10px]'} uppercase font-semibold text-slate-600 border border-slate-300 px-2 py-0.5 rounded`}>
                        {data.invoiceType === 'KACCHA_ESTIMATE' ? 'Commercial Copy' : 'Original for Recipient'}
                      </span>
                    )}
                    <div className="text-[9px] text-slate-400 font-mono mt-0.5">
                      {printLayout} Format {data.printCount && data.printCount > 1 ? `• Print #${data.printCount}` : ''}
                    </div>
                  </div>
                </div>

                {/* Supplier & Invoice Meta Grid */}
                <div className="border border-slate-400 grid grid-cols-2 divide-x divide-slate-400 mb-2">
                  {/* Supplier / Seller Info */}
                  <div className="p-2.5 space-y-0.5">
                    <h2 className={`font-bold ${printLayout === 'A5' ? 'text-xs' : 'text-sm'} text-slate-900`}>{storeName}</h2>
                    {business.legalName && business.legalName !== storeName && (
                      <p className="text-[9px] text-slate-500">({business.legalName})</p>
                    )}
                    <p className="text-slate-600">{storeAddress}</p>
                    {storePhone && <p className="text-slate-600">Ph: {storePhone}</p>}
                    {data.invoiceType === 'PAKKA_GST' && storeGstin && (
                      <p className="font-semibold text-slate-800">
                        GSTIN: <span className="font-mono">{storeGstin}</span>
                      </p>
                    )}
                    {data.invoiceType === 'PAKKA_GST' && (
                      <p className="text-slate-500 text-[10px]">
                        State: {stateName} (Code: {stateCode})
                      </p>
                    )}
                  </div>

                  {/* Invoice Specifics */}
                  <div className="p-2.5 space-y-1">
                    <div className="grid grid-cols-2 gap-1.5">
                      <div>
                        <span className="text-[10px] text-slate-500 uppercase font-semibold block">Document No:</span>
                        <span className="font-mono font-bold text-slate-900">{data.invoiceNumber}</span>
                      </div>
                      <div>
                        <span className="text-[10px] text-slate-500 uppercase font-semibold block">Date:</span>
                        <span className="font-mono font-bold text-slate-900">{data.invoiceDate}</span>
                      </div>
                    </div>

                    <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-slate-200">
                      <div>
                        <span className="text-[10px] text-slate-500 uppercase font-semibold block">Payment Mode:</span>
                        <span className="font-semibold text-slate-800">{data.paymentMode || 'CASH'}</span>
                      </div>
                      {data.invoiceType === 'PAKKA_GST' ? (
                        <div>
                          <span className="text-[10px] text-slate-500 uppercase font-semibold block">Place of Supply:</span>
                          <span className="font-semibold text-slate-800">{data.customerState || stateName}</span>
                        </div>
                      ) : (
                        <div>
                          <span className="text-[10px] text-slate-500 uppercase font-semibold block">Status:</span>
                          <span className="font-semibold text-slate-800">Estimate Active</span>
                        </div>
                      )}
                    </div>

                    {(data.transporterName || data.lrNumber) && (
                      <div className="grid grid-cols-2 gap-1.5 pt-1 border-t border-slate-200">
                        {data.transporterName && (
                          <div>
                            <span className="text-[10px] text-slate-500 uppercase font-semibold block">Transporter:</span>
                            <span className="font-medium text-slate-800">{data.transporterName}</span>
                          </div>
                        )}
                        {data.lrNumber && (
                          <div>
                            <span className="text-[10px] text-slate-500 uppercase font-semibold block">LR / Bilty No:</span>
                            <span className="font-mono font-bold text-slate-800">{data.lrNumber}</span>
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                </div>

                {/* Buyer / Recipient Details */}
                <div className="border border-slate-400 p-2.5 mb-2 bg-slate-50/50">
                  <span className="text-[10px] font-bold text-slate-600 uppercase tracking-wider block mb-0.5">
                    {data.invoiceType === 'PAKKA_GST' ? 'Details of Buyer / Recipient (Billed To):' : 'Customer Details:'}
                  </span>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <h3 className="font-bold text-slate-900">{data.customerName}</h3>
                      {data.customerLegalName && data.customerLegalName !== data.customerName && (
                        <p className="text-[11px] text-slate-500 font-medium">
                          Legal Name: <span className="font-semibold text-slate-700">{data.customerLegalName}</span>
                        </p>
                      )}
                      {data.customerAddress && <p className="text-slate-600">{data.customerAddress}</p>}
                      {data.customerPhone && <p className="text-slate-600">Ph: {data.customerPhone}</p>}
                    </div>
                    <div>
                      {data.invoiceType === 'PAKKA_GST' ? (
                        <>
                          {data.customerGstin ? (
                            <p className="font-semibold text-slate-800">
                              GSTIN / UIN: <span className="font-mono">{data.customerGstin}</span>
                            </p>
                          ) : (
                            <p className="text-slate-500 italic">Unregistered Consumer (B2C)</p>
                          )}
                          <p className="text-slate-600">
                            State: {data.customerState || 'Maharashtra'} ({data.customerStateCode || '27'})
                          </p>
                          <p className="text-slate-600 font-medium">
                            Place of Supply: {data.placeOfSupply || data.customerState || 'Maharashtra'} ({data.customerStateCode || '27'})
                          </p>
                        </>
                      ) : (
                        <>
                          <p className="text-slate-600">
                            Area / Location: {data.customerArea || data.customerState || 'Local'}
                          </p>
                          <p className="text-slate-500 text-[10px] italic">
                            Commercial dispatch memo.
                          </p>
                        </>
                      )}
                    </div>
                  </div>
                  {data.customerShippingAddress && data.customerShippingAddress !== data.customerAddress && (
                    <div className="border-t border-slate-300 mt-2 pt-1.5 text-slate-700">
                      <span className="text-[10px] font-bold text-slate-500 uppercase tracking-wider block">
                        Shipped To / Consignee Address:
                      </span>
                      <p className="text-slate-700">{data.customerShippingAddress}</p>
                    </div>
                  )}
                </div>
              </>
            )}

            {/* Line Items Table */}
            <div className="border border-slate-400 mb-2 overflow-hidden">
              <table className="w-full border-collapse">
                <thead className="bg-slate-100 text-slate-700 font-bold border-b border-slate-400 text-center">
                  <tr>
                    <th className="p-1 border-r border-slate-300 w-7">#</th>
                    <th className="p-1 border-r border-slate-300 text-left">Description of Goods</th>
                    {data.invoiceType === 'PAKKA_GST' && (
                      <th className="p-1 border-r border-slate-300 w-16">HSN</th>
                    )}
                    <th className="p-1 border-r border-slate-300 w-12">Qty</th>
                    <th className="p-1 border-r border-slate-300 w-16 text-right">Rate (₹)</th>
                    <th className="p-1 border-r border-slate-300 w-16 text-right">Disc</th>
                    {data.invoiceType === 'PAKKA_GST' && (
                      <>
                        <th className="p-1 border-r border-slate-300 w-20 text-right">Taxable (₹)</th>
                        <th className="p-1 border-r border-slate-300 w-12">GST %</th>
                      </>
                    )}
                    <th className="p-1 w-20 text-right">Amount (₹)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-300">
                  {data.items.map((it, idx) => (
                    <tr key={idx} className="hover:bg-slate-50">
                      <td className="p-1 border-r border-slate-300 text-center text-slate-500 font-mono">
                        {idx + 1}
                      </td>
                      <td className="p-1 border-r border-slate-300 text-left font-semibold text-slate-900">
                        <div>{it.name}</div>
                        {(it.variantType || it.variantSize) && (
                          <div className="text-[9px] text-purple-700 font-medium">
                            Type: {it.variantType || 'Standard'} • Size: {it.variantSize || 'Standard'}
                          </div>
                        )}
                      </td>
                      {data.invoiceType === 'PAKKA_GST' && (
                        <td className="p-1 border-r border-slate-300 text-center font-mono text-slate-600">
                          {it.hsn || '8536'}
                        </td>
                      )}
                      <td className="p-1 border-r border-slate-300 text-center font-mono font-bold text-slate-900">
                        {it.qty} {it.uom}
                      </td>
                      <td className="p-1 border-r border-slate-300 text-right font-mono text-slate-800">
                        {toRupees(it.unitRatePaise)}
                      </td>
                      <td className="p-1 border-r border-slate-300 text-right font-mono text-amber-800">
                        {it.discountPaise && it.discountPaise > 0 ? (
                          <span>
                            {it.discountType === 'FLAT' ? `₹${toRupees(it.discountPaise)}` : `${it.discountValue}%`}
                          </span>
                        ) : (
                          <span className="text-slate-400">-</span>
                        )}
                      </td>
                      {data.invoiceType === 'PAKKA_GST' && (
                        <>
                          <td className="p-1 border-r border-slate-300 text-right font-mono text-slate-900">
                            {toRupees(it.taxablePaise)}
                          </td>
                          <td className="p-1 border-r border-slate-300 text-center font-mono text-slate-700">
                            {it.gstRate || 0}%
                          </td>
                        </>
                      )}
                      <td className="p-1 text-right font-mono font-bold text-slate-900">
                        {toRupees(it.totalPaise)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {/* Calculations & Summary Section */}
            <div className="border border-slate-400 grid grid-cols-2 divide-x divide-slate-400 mb-2">
              {/* Left Column: Bank Details & Terms */}
              <div className="p-2.5 flex flex-col justify-between">
                <div>
                  <h4 className="font-bold text-slate-900 uppercase text-[10px] mb-1">Bank Payment Details:</h4>
                  {business.bankDetails ? (
                    <div className="space-y-0.5 text-slate-700 font-mono text-[10px]">
                      <p>Bank: <span className="font-bold">{business.bankDetails.bankName}</span></p>
                      <p>A/C Name: {business.bankDetails.accountName}</p>
                      <p>A/C No: <span className="font-bold">{business.bankDetails.accountNumber}</span></p>
                      <p>IFSC: {business.bankDetails.ifscCode}</p>
                      {business.bankDetails.upiId && <p>UPI ID: {business.bankDetails.upiId}</p>}
                    </div>
                  ) : (
                    <p className="text-slate-500 italic text-[10px]">Direct Cash / UPI Counter Settlement</p>
                  )}
                </div>

                <div className="mt-2 pt-1 border-t border-slate-200 text-[9px] text-slate-500">
                  <p>1. Goods once sold will not be taken back without valid bill.</p>
                  <p>2. Subject to local jurisdiction.</p>
                </div>
              </div>

              {/* Right Column: Financial Breakdown */}
              <div className="p-2.5 space-y-1">
                <div className="flex justify-between">
                  <span className="text-slate-600">Gross Subtotal:</span>
                  <span className="font-mono font-semibold">{formatINR(data.subtotalPaise)}</span>
                </div>
                {data.discountPaise > 0 && (
                  <div className="flex justify-between text-amber-700">
                    <span>Line Item Discounts:</span>
                    <span className="font-mono">-{formatINR(data.discountPaise)}</span>
                  </div>
                )}
                {data.additionalDiscountPaise && data.additionalDiscountPaise > 0 ? (
                  <div className="flex justify-between text-amber-800 font-semibold">
                    <span>
                      Discount {data.additionalDiscountType === 'PERCENT' ? `(${data.additionalDiscountValue}%)` : '(Flat)'}:
                    </span>
                    <span className="font-mono">-{formatINR(data.additionalDiscountPaise)}</span>
                  </div>
                ) : null}
                {data.totalSavingsPaise && data.totalSavingsPaise > 0 ? (
                  <div className="flex justify-between text-emerald-700 font-semibold">
                    <span>Total Savings:</span>
                    <span className="font-mono">-{formatINR(data.totalSavingsPaise)}</span>
                  </div>
                ) : null}
                {data.freightChargesPaise && data.freightChargesPaise > 0 ? (
                  <div className="flex justify-between text-slate-700">
                    <span>Freight Expenses:</span>
                    <span className="font-mono">+{formatINR(data.freightChargesPaise)}</span>
                  </div>
                ) : null}
                {data.transportChargesPaise && data.transportChargesPaise > 0 ? (
                  <div className="flex justify-between text-slate-700">
                    <span>Transport Expenses:</span>
                    <span className="font-mono">+{formatINR(data.transportChargesPaise)}</span>
                  </div>
                ) : null}
                {data.packingChargesPaise && data.packingChargesPaise > 0 ? (
                  <div className="flex justify-between text-slate-700">
                    <span>Packing & Handling:</span>
                    <span className="font-mono">{formatINR(data.packingChargesPaise)}</span>
                  </div>
                ) : null}
                {data.invoiceType === 'PAKKA_GST' && (
                  <>
                    <div className="flex justify-between">
                      <span className="text-slate-600">Central Tax (CGST):</span>
                      <span className="font-mono">{formatINR(data.cgstPaise)}</span>
                    </div>
                    <div className="flex justify-between">
                      <span className="text-slate-600">State Tax (SGST):</span>
                      <span className="font-mono">{formatINR(data.sgstPaise)}</span>
                    </div>
                    {data.igstPaise > 0 && (
                      <div className="flex justify-between">
                        <span className="text-slate-600">Integrated Tax (IGST):</span>
                        <span className="font-mono">{formatINR(data.igstPaise)}</span>
                      </div>
                    )}
                  </>
                )}
                <div className="border-t border-slate-400 pt-1.5 flex justify-between font-bold text-sm text-slate-900">
                  <span>{data.invoiceType === 'PAKKA_GST' ? 'INVOICE TOTAL:' : 'GRAND TOTAL:'}</span>
                  <span className="font-mono text-blue-700">{formatINR(data.totalPaise)}</span>
                </div>
                {(() => {
                  const rawPaid =
                    data.paidPaise !== undefined ? data.paidPaise : data.cashTenderedPaise || 0;
                  const paid = Math.max(0, Math.min(data.totalPaise, Number(rawPaid || 0)));
                  if (paid <= 0) return null;
                  const bal = Math.max(0, Number(data.balanceDuePaise ?? data.totalPaise - paid));
                  return (
                    <>
                      <div className="flex justify-between text-emerald-700 font-semibold">
                        <span>Paid:</span>
                        <span className="font-mono">{formatINR(paid)}</span>
                      </div>
                      {bal > 0 && (
                        <div className="flex justify-between text-amber-700 font-semibold">
                          <span>Balance Due:</span>
                          <span className="font-mono">{formatINR(bal)}</span>
                        </div>
                      )}
                    </>
                  );
                })()}
              </div>
            </div>

            {/* Statutory GST Slab Summary Table (Tax Invoices Only) */}
            {data.invoiceType === 'PAKKA_GST' && gstSlabSummary.length > 0 && (
              <div className="border border-slate-400 mb-2 overflow-hidden text-[9px]">
                <div className="bg-slate-100 font-bold px-2 py-1 border-b border-slate-300 text-slate-700 uppercase">
                  GST Rate Summary (Statutory Schedule):
                </div>
                <table className="w-full border-collapse text-right">
                  <thead className="bg-slate-50 text-slate-600 font-semibold border-b border-slate-200">
                    <tr>
                      <th className="p-1 text-center border-r border-slate-200">GST Rate</th>
                      <th className="p-1 border-r border-slate-200">Taxable Value (₹)</th>
                      <th className="p-1 border-r border-slate-200">CGST (₹)</th>
                      <th className="p-1 border-r border-slate-200">SGST (₹)</th>
                      {data.igstPaise > 0 && <th className="p-1 border-r border-slate-200">IGST (₹)</th>}
                      <th className="p-1">Total Tax (₹)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200 font-mono">
                    {gstSlabSummary.map((slab) => (
                      <tr key={slab.rate} className="hover:bg-slate-50">
                        <td className="p-1 text-center font-bold border-r border-slate-200">{slab.rate}%</td>
                        <td className="p-1 border-r border-slate-200">{toRupees(slab.taxablePaise)}</td>
                        <td className="p-1 border-r border-slate-200">{toRupees(slab.cgstPaise)}</td>
                        <td className="p-1 border-r border-slate-200">{toRupees(slab.sgstPaise)}</td>
                        {data.igstPaise > 0 && <td className="p-1 border-r border-slate-200">{toRupees(slab.igstPaise)}</td>}
                        <td className="p-1 font-bold text-slate-900">{toRupees(slab.totalTaxPaise)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            {/* Bottom Signatory (omitted on A5 Estimate Memos) */}
            {!(data.invoiceType === 'KACCHA_ESTIMATE' && printLayout === 'A5') && (
              <div className="border border-slate-400 grid grid-cols-2 divide-x divide-slate-400">
                <div className="p-3 text-[10px] text-slate-500 flex flex-col justify-end">
                  <p>Customer Signature / Acceptance</p>
                </div>
                <div className="p-3 text-right flex flex-col justify-between h-20">
                  <p className="font-semibold text-[11px] text-slate-800">For {storeName}</p>
                  <p className="text-[10px] text-slate-500">Authorized Signatory</p>
                </div>
              </div>
            )}
          </div>
        )}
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
