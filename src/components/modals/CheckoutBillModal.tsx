'use client';

import React, { useState, useEffect, useRef } from 'react';
import { 
  X, 
  Printer, 
  FileText, 
  CheckCircle2, 
  User, 
  CreditCard, 
  Receipt, 
  DollarSign,
  ArrowLeft,
  QrCode
} from 'lucide-react';
import { formatINR, toPaise, toRupees } from '@/lib/money';
import { BillPrintData } from '@/lib/printer';
import { PrintPaperFormat, loadWorkstationPrinterConfig } from '@/lib/printer-config';

interface CheckoutBillModalProps {
  data: BillPrintData;
  invoiceType: 'KACCHA_ESTIMATE' | 'PAKKA_GST';
  onInvoiceTypeChange: (type: 'KACCHA_ESTIMATE' | 'PAKKA_GST') => void;
  initialPaymentMode?: 'CASH' | 'UPI' | 'CREDIT' | 'BANK_TRANSFER';
  initialCashTendered?: string;
  onConfirmAndPrint: (
    paymentMode: 'CASH' | 'UPI' | 'CREDIT' | 'BANK_TRANSFER',
    cashTenderedPaise: number,
    printTarget: PrintPaperFormat
  ) => Promise<void>;
  onClose: () => void;
}

export default function CheckoutBillModal({
  data,
  invoiceType,
  onInvoiceTypeChange,
  initialPaymentMode = 'CASH',
  initialCashTendered = '',
  onConfirmAndPrint,
  onClose,
}: CheckoutBillModalProps) {
  const [paymentMode, setPaymentMode] = useState<'CASH' | 'UPI' | 'CREDIT' | 'BANK_TRANSFER'>(initialPaymentMode);
  const [cashTendered, setCashTendered] = useState<string>(
    initialCashTendered || toRupees(data.totalPaise).toString()
  );
  const [printTarget, setPrintTarget] = useState<PrintPaperFormat>(() => {
    const cfg = loadWorkstationPrinterConfig();
    return invoiceType === 'PAKKA_GST' ? cfg.taxInvoiceFormat : cfg.estimateMemoFormat;
  });
  const [isProcessing, setIsProcessing] = useState(false);

  const cashInputRef = useRef<HTMLInputElement>(null);

  const tenderedPaise = paymentMode === 'CASH' 
    ? toPaise(cashTendered) 
    : paymentMode === 'CREDIT' 
      ? 0 
      : data.totalPaise;
  const changePaise = paymentMode === 'CASH' && tenderedPaise > data.totalPaise 
    ? tenderedPaise - data.totalPaise 
    : 0;

  useEffect(() => {
    const cfg = loadWorkstationPrinterConfig();
    setPrintTarget(invoiceType === 'PAKKA_GST' ? cfg.taxInvoiceFormat : cfg.estimateMemoFormat);
  }, [invoiceType]);

  useEffect(() => {
    // Keep cash input synced cleanly unless manually edited/partial
    if (initialCashTendered && Number(initialCashTendered) > 0) {
      setCashTendered(initialCashTendered);
    } else {
      setCashTendered(toRupees(data.totalPaise).toString());
    }
  }, [initialCashTendered, data.totalPaise]);

  useEffect(() => {
    // Focus cash input if cash mode, select text for immediate entry
    if (paymentMode === 'CASH') {
      cashInputRef.current?.focus();
      cashInputRef.current?.select();
    }
  }, [paymentMode]);

  const handleConfirm = React.useCallback(async () => {
    if (isProcessing) return;
    setIsProcessing(true);
    try {
      await onConfirmAndPrint(paymentMode, tenderedPaise, printTarget);
    } finally {
      setIsProcessing(false);
    }
  }, [isProcessing, onConfirmAndPrint, paymentMode, tenderedPaise, printTarget]);

  useEffect(() => {
    const onWindowKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        onClose();
      } else if (e.key === 'Enter' && !isProcessing) {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        void handleConfirm();
      }
    };
    window.addEventListener('keydown', onWindowKeyDown, true);
    return () => window.removeEventListener('keydown', onWindowKeyDown, true);
  }, [onClose, isProcessing, handleConfirm]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onClose();
    } else if (e.key === 'Enter' && !isProcessing) {
      // If pressing Enter inside inputs, trigger checkout
      e.preventDefault();
      e.stopPropagation();
      void handleConfirm();
    }
  };

  return (
    <div 
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-3 md:p-6 animate-in fade-in duration-150 select-none"
      onKeyDown={handleKeyDown}
    >
      <div className="bg-white rounded-xl shadow-2xl border border-slate-300 w-full max-w-4xl overflow-hidden flex flex-col max-h-[92vh]">
        {/* Top Header */}
        <div className="bg-slate-900 text-white px-5 py-3.5 flex items-center justify-between border-b border-slate-800">
          <div className="flex items-center space-x-3">
            <div className="bg-emerald-600/30 p-2 rounded-lg border border-emerald-500/30">
              <Receipt className="w-5 h-5 text-emerald-400" />
            </div>
            <div>
              <div className="flex items-center space-x-2">
                <h2 className="text-base font-bold tracking-tight">Checkout & Bill Preview</h2>
                <span className={`px-2 py-0.5 rounded text-[11px] font-bold uppercase tracking-wider ${
                  invoiceType === 'PAKKA_GST' ? 'bg-blue-600 text-white' : 'bg-amber-600 text-white'
                }`}>
                  {invoiceType === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 font-mono">
                Doc#: {data.invoiceNumber} • Date: {data.invoiceDate}
              </p>
            </div>
          </div>

          <div className="flex items-center space-x-2">
            {/* Bill Type Switcher */}
            <div className="bg-slate-800 p-0.5 rounded-lg border border-slate-700 flex text-xs">
              <button
                type="button"
                onClick={() => onInvoiceTypeChange('KACCHA_ESTIMATE')}
                className={`px-2.5 py-1 rounded font-medium transition-colors ${
                  invoiceType === 'KACCHA_ESTIMATE'
                    ? 'bg-amber-600 text-white font-bold'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Estimate Memo
              </button>
              <button
                type="button"
                onClick={() => onInvoiceTypeChange('PAKKA_GST')}
                className={`px-2.5 py-1 rounded font-medium transition-colors ${
                  invoiceType === 'PAKKA_GST'
                    ? 'bg-blue-600 text-white font-bold'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                Tax Invoice
              </button>
            </div>

            <button 
              onClick={onClose} 
              className="text-slate-400 hover:text-white p-1 rounded-md hover:bg-slate-800 transition-colors ml-2"
              title="Close (Esc)"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Modal Split View Body */}
        <div className="grid grid-cols-12 flex-1 overflow-y-auto">
          {/* Left Column: Bill Summary & Line Items (7 cols) */}
          <div className="col-span-12 md:col-span-7 p-4 border-r border-slate-200 flex flex-col bg-slate-50/50">
            {/* Customer Info Card */}
            <div className="bg-white p-3 rounded-lg border border-slate-300 shadow-sm mb-3">
              <div className="flex items-center justify-between text-xs">
                <div className="flex items-center space-x-2">
                  <User className="w-4 h-4 text-blue-600" />
                  <div>
                    <span className="font-bold text-slate-900 text-sm">{data.customerName}</span>
                    {data.customerLegalName && data.customerLegalName !== data.customerName && (
                      <span className="text-slate-500 text-xs ml-1 font-normal">({data.customerLegalName})</span>
                    )}
                    {data.customerAddress && (
                      <span className="text-slate-500 text-xs ml-1.5">({data.customerAddress})</span>
                    )}
                  </div>
                </div>
                {data.customerPhone && (
                  <span className="text-slate-600 font-mono text-xs">Ph: {data.customerPhone}</span>
                )}
              </div>
              {data.customerGstin && (
                <div className="mt-1 text-[11px] text-slate-500 font-mono">
                  GSTIN: <span className="font-bold text-slate-800">{data.customerGstin}</span>
                </div>
              )}
              {(data.transporterName || data.lrNumber || data.vehicleNumber) && (
                <div className="mt-2 pt-2 border-t border-slate-100 flex flex-wrap gap-2 text-[11px] text-slate-600">
                  {data.transporterName && (
                    <span className="bg-slate-100 px-2 py-0.5 rounded font-medium">
                      🚚 {data.transporterName}
                    </span>
                  )}
                  {data.lrNumber && (
                    <span className="bg-slate-100 px-2 py-0.5 rounded font-mono">
                      LR#: {data.lrNumber}
                    </span>
                  )}
                  {data.vehicleNumber && (
                    <span className="bg-slate-100 px-2 py-0.5 rounded font-mono">
                      Veh: {data.vehicleNumber}
                    </span>
                  )}
                  {data.packedBy && (
                    <span className="bg-slate-100 px-2 py-0.5 rounded">
                      Packed By: {data.packedBy}
                    </span>
                  )}
                </div>
              )}
            </div>

            {/* Billed Items Table */}
            <div className="flex-1 bg-white rounded-lg border border-slate-300 overflow-hidden flex flex-col min-h-[180px]">
              <div className="bg-slate-100 px-3 py-2 border-b border-slate-200 text-[11px] font-bold text-slate-700 flex justify-between items-center">
                <span>Items ({data.items.length})</span>
                <span>Qty & Total</span>
              </div>
              <div className="flex-1 overflow-y-auto divide-y divide-slate-100 text-xs">
                {data.items.map((it, i) => (
                  <div key={i} className="p-2.5 flex items-center justify-between hover:bg-slate-50">
                    <div className="pr-2">
                      <div className="font-semibold text-slate-900">{it.name}</div>
                      <div className="text-[10px] text-slate-500 font-mono">
                        {it.qty} {it.uom} × {formatINR(it.unitRatePaise)}
                        {it.hsn && ` | HSN: ${it.hsn}`}
                      </div>
                    </div>
                    <div className="text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                      {formatINR(it.totalPaise)}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Subtotal & Tax Breakdown */}
            <div className="mt-3 bg-white p-3 rounded-lg border border-slate-300 text-xs space-y-1 font-mono">
              <div className="flex justify-between text-slate-600">
                <span>Subtotal:</span>
                <span>{formatINR(data.subtotalPaise)}</span>
              </div>
              {data.discountPaise > 0 && (
                <div className="flex justify-between text-amber-700">
                  <span>Line Discounts:</span>
                  <span>-{formatINR(data.discountPaise)}</span>
                </div>
              )}
              {data.invoiceDiscountPaise && data.invoiceDiscountPaise > 0 ? (
                <div className="flex justify-between text-amber-700 font-bold">
                  <span>Discount:</span>
                  <span>-{formatINR(data.invoiceDiscountPaise)}</span>
                </div>
              ) : null}
              {data.freightChargesPaise && data.freightChargesPaise > 0 ? (
                <div className="flex justify-between text-slate-700">
                  <span>Freight Expenses:</span>
                  <span>+{formatINR(data.freightChargesPaise)}</span>
                </div>
              ) : null}
              {data.transportChargesPaise && data.transportChargesPaise > 0 ? (
                <div className="flex justify-between text-slate-700">
                  <span>Transport Expenses:</span>
                  <span>+{formatINR(data.transportChargesPaise)}</span>
                </div>
              ) : null}
              {data.packingChargesPaise && data.packingChargesPaise > 0 ? (
                <div className="flex justify-between text-slate-700">
                  <span>Packing & Handling:</span>
                  <span>+{formatINR(data.packingChargesPaise)}</span>
                </div>
              ) : null}
              {invoiceType === 'PAKKA_GST' && (
                <>
                  <div className="flex justify-between text-slate-600">
                    <span>Taxable Value:</span>
                    <span>{formatINR(data.taxablePaise)}</span>
                  </div>
                  <div className="flex justify-between text-slate-500 text-[11px]">
                    <span>{data.igstPaise > 0 ? 'Taxes (IGST):' : 'Taxes (CGST+SGST):'}</span>
                    <span>{formatINR((data.cgstPaise || 0) + (data.sgstPaise || 0) + (data.igstPaise || 0))}</span>
                  </div>
                </>
              )}
              {tenderedPaise > 0 && tenderedPaise < data.totalPaise && (
                <div className="flex justify-between text-amber-700 font-semibold pt-1 border-t border-slate-100">
                  <span>Balance Due:</span>
                  <span>{formatINR(data.totalPaise - tenderedPaise)}</span>
                </div>
              )}
            </div>
          </div>

          {/* Right Column: Payment & Print Actions (5 cols) */}
          <div className="col-span-12 md:col-span-5 p-4 flex flex-col justify-between bg-white space-y-4">
            <div className="space-y-4">
              {/* Grand Total Box */}
              <div className="bg-slate-900 text-white p-4 rounded-xl shadow-md text-center">
                <span className="text-[11px] font-bold uppercase tracking-wider text-slate-400 block mb-1">
                  Total Bill Amount
                </span>
                <span className="text-3xl font-black font-mono text-emerald-400 tracking-tight">
                  {formatINR(data.totalPaise)}
                </span>
              </div>

              {/* Payment Mode Selector */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Payment Mode
                </label>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setPaymentMode('CASH')}
                    className={`py-2 px-3 rounded-lg border font-bold flex items-center justify-center space-x-1.5 transition-all ${
                      paymentMode === 'CASH'
                        ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                        : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-300'
                    }`}
                  >
                    <DollarSign className="w-3.5 h-3.5" />
                    <span>Cash</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentMode('UPI')}
                    className={`py-2 px-3 rounded-lg border font-bold flex items-center justify-center space-x-1.5 transition-all ${
                      paymentMode === 'UPI'
                        ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                        : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-300'
                    }`}
                  >
                    <QrCode className="w-3.5 h-3.5" />
                    <span>UPI / QR</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentMode('CREDIT')}
                    className={`py-2 px-3 rounded-lg border font-bold flex items-center justify-center space-x-1.5 transition-all ${
                      paymentMode === 'CREDIT'
                        ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                        : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-300'
                    }`}
                  >
                    <CreditCard className="w-3.5 h-3.5" />
                    <span>Credit (Khata)</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setPaymentMode('BANK_TRANSFER')}
                    className={`py-2 px-3 rounded-lg border font-bold flex items-center justify-center space-x-1.5 transition-all ${
                      paymentMode === 'BANK_TRANSFER'
                        ? 'bg-blue-600 text-white border-blue-600 shadow-sm'
                        : 'bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-300'
                    }`}
                  >
                    <span>Bank Transfer</span>
                  </button>
                </div>
              </div>

              {/* Cash Tendered & Change Return Box */}
              {paymentMode === 'CASH' && (
                <div className="bg-slate-50 p-3.5 rounded-xl border border-slate-300 space-y-2">
                  <div className="flex justify-between items-center">
                    <label className="text-xs font-bold text-slate-800">Cash Received (₹)</label>
                    <button
                      type="button"
                      onClick={() => setCashTendered(toRupees(data.totalPaise).toString())}
                      className="text-[11px] font-semibold text-blue-600 hover:underline"
                    >
                      Exact Amount
                    </button>
                  </div>
                  <input
                    ref={cashInputRef}
                    type="number"
                    step="any"
                    value={cashTendered}
                    onChange={(e) => setCashTendered(e.target.value)}
                    className="w-full px-3 py-2 bg-white border border-slate-300 rounded-lg text-lg font-mono font-bold text-right text-slate-900 focus:border-blue-600 focus:ring-1 focus:ring-blue-600"
                    placeholder="0"
                  />
                  <div className="flex justify-between items-center pt-1 border-t border-slate-200">
                    <span className="text-xs font-semibold text-slate-600">
                      {tenderedPaise > 0 && tenderedPaise < data.totalPaise ? 'Balance Due:' : 'Return Change:'}
                    </span>
                    <span
                      className={`text-base font-bold font-mono ${
                        tenderedPaise > 0 && tenderedPaise < data.totalPaise ? 'text-amber-700' : 'text-emerald-700'
                      }`}
                    >
                      {tenderedPaise > 0 && tenderedPaise < data.totalPaise
                        ? formatINR(data.totalPaise - tenderedPaise)
                        : formatINR(changePaise)}
                    </span>
                  </div>
                </div>
              )}

              {/* Print Output Selector */}
              <div>
                <label className="block text-xs font-bold text-slate-700 mb-1.5">
                  Print Destination
                </label>
                <div className="grid grid-cols-2 gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setPrintTarget('A4')}
                    className={`py-2 px-2.5 rounded-lg border font-semibold flex items-center space-x-2 transition-all ${
                      printTarget === 'A4'
                        ? 'bg-blue-50 text-blue-900 border-blue-500 ring-1 ring-blue-500'
                        : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    <FileText className="w-4 h-4 text-blue-600" />
                    <div className="text-left">
                      <div className="font-bold">
                        A4 Full Page {invoiceType === 'PAKKA_GST' ? '(Default)' : ''}
                      </div>
                      <div className="text-[10px] text-slate-500">210×297mm PDF</div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setPrintTarget('A5')}
                    className={`py-2 px-2.5 rounded-lg border font-semibold flex items-center space-x-2 transition-all ${
                      printTarget === 'A5'
                        ? 'bg-blue-50 text-blue-900 border-blue-500 ring-1 ring-blue-500'
                        : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    <FileText className="w-4 h-4 text-indigo-600" />
                    <div className="text-left">
                      <div className="font-bold">
                        A5 Half-Page {invoiceType === 'KACCHA_ESTIMATE' ? '(Default)' : ''}
                      </div>
                      <div className="text-[10px] text-slate-500">148×210mm Memo PDF</div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setPrintTarget('THERMAL_80MM')}
                    className={`py-2 px-2.5 rounded-lg border font-semibold flex items-center space-x-2 transition-all ${
                      printTarget === 'THERMAL_80MM'
                        ? 'bg-emerald-50 text-emerald-900 border-emerald-500 ring-1 ring-emerald-500'
                        : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    <Printer className="w-4 h-4 text-emerald-600" />
                    <div className="text-left">
                      <div className="font-bold">80mm Thermal</div>
                      <div className="text-[10px] text-slate-500">48 Cols Slip</div>
                    </div>
                  </button>

                  <button
                    type="button"
                    onClick={() => setPrintTarget('THERMAL_58MM')}
                    className={`py-2 px-2.5 rounded-lg border font-semibold flex items-center space-x-2 transition-all ${
                      printTarget === 'THERMAL_58MM'
                        ? 'bg-emerald-50 text-emerald-900 border-emerald-500 ring-1 ring-emerald-500'
                        : 'bg-slate-50 text-slate-700 border-slate-300 hover:bg-slate-100'
                    }`}
                  >
                    <Printer className="w-4 h-4 text-teal-600" />
                    <div className="text-left">
                      <div className="font-bold">58mm Thermal</div>
                      <div className="text-[10px] text-slate-500">32 Cols Slip</div>
                    </div>
                  </button>
                </div>
              </div>
            </div>

            {/* Bottom Actions */}
            <div className="pt-3 border-t border-slate-200 space-y-2">
              <button
                type="button"
                disabled={isProcessing}
                onClick={handleConfirm}
                className="w-full py-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded-xl shadow-lg flex items-center justify-center space-x-2 text-sm transition-all disabled:opacity-50"
              >
                <CheckCircle2 className="w-4 h-4" />
                <span>{isProcessing ? 'Processing...' : 'Confirm & Print Bill (Enter)'}</span>
              </button>

              <button
                type="button"
                onClick={onClose}
                className="w-full py-2 bg-slate-100 hover:bg-slate-200 text-slate-700 font-semibold rounded-lg text-xs flex items-center justify-center space-x-1.5 transition-colors"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Back to Bill (Esc)</span>
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
