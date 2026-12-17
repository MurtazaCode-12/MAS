'use client';

import React, { useState, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  X,
  DollarSign,
  CheckCircle2,
  AlertCircle,
  Zap,
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR, toPaise, toRupees } from '@/lib/money';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { syncAccountingState } from '@/lib/sync-accounting-state';
import { paymentPayloadSchema, formatZodError } from '@/lib/validators';

export interface OpenInvoiceItem {
  id: string;
  source: 'INVOICE' | 'OPENING_BILL';
  invoice_number: string;
  invoice_date: string;
  due_date?: string;
  invoice_type: 'PAKKA_GST' | 'KACCHA_ESTIMATE';
  total_paise: number;
  paid_amount_paise: number;
  balance_amount_paise: number;
  allocatedPaise: number;
}

interface BillSettlementModalProps {
  partyId: string;
  partyName: string;
  partyBalancePaise?: number;
  onClose: () => void;
  onSettled: () => void;
}

export default function BillSettlementModal({
  partyId,
  partyName,
  partyBalancePaise = 0,
  onClose,
  onSettled,
}: BillSettlementModalProps) {
  const queryClient = useQueryClient();
  const { activeStore } = useTenantConfig();
  const activeStoreId = activeStore?.id || INITIAL_MOCK_STORE.id;

  const [openBills, setOpenBills] = useState<OpenInvoiceItem[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [amountRupees, setAmountRupees] = useState<string>('');
  const [paymentMode, setPaymentMode] = useState<'CASH' | 'BANK_TRANSFER' | 'UPI' | 'CHEQUE'>('CASH');
  const [paymentDate, setPaymentDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [bankName, setBankName] = useState<string>('');
  const [referenceNo, setReferenceNo] = useState<string>('');
  const [narration, setNarration] = useState<string>('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    async function loadOpenBills() {
      setIsLoading(true);
      setErrorMessage(null);
      try {
        if (isSupabaseConfigured() && supabase) {
          const [invRes, openingRes] = await Promise.all([
            supabase
              .from('invoices')
              .select('id, invoice_number, invoice_date, due_date, invoice_type, grand_total_paise, total_paise, paid_amount_paise, balance_amount_paise, balance_due_paise')
              .eq('store_id', activeStoreId)
              .eq('party_id', partyId)
              .neq('status', 'VOIDED')
              .neq('status', 'CANCELLED')
              .or('is_converted.is.null,is_converted.eq.false')
              .gt('balance_amount_paise', 0)
              .order('invoice_date', { ascending: true }),
            supabase
              .from('party_opening_bills')
              .select('*')
              .eq('store_id', activeStoreId)
              .eq('party_id', partyId)
              .in('status', ['UNPAID', 'PARTIAL'])
              .order('bill_date', { ascending: true }),
          ]);

          if (invRes.error) throw invRes.error;
          if (cancelled) return;

          const openingMapped: OpenInvoiceItem[] = (openingRes.data || [])
            .map((ob: any) => {
              const total = Number(ob.original_amount_paise || 0);
              const paid = Number(ob.paid_amount_paise || 0);
              const due = Math.max(0, total - paid);
              return {
                id: ob.id,
                source: 'OPENING_BILL' as const,
                invoice_number: ob.bill_no,
                invoice_date: ob.bill_date,
                due_date: ob.due_date || undefined,
                invoice_type: (ob.scope === 'MEMO' ? 'KACCHA_ESTIMATE' : 'PAKKA_GST') as 'PAKKA_GST' | 'KACCHA_ESTIMATE',
                total_paise: total,
                paid_amount_paise: paid,
                balance_amount_paise: due,
                allocatedPaise: 0,
              };
            })
            .filter((b) => b.balance_amount_paise > 0);

          const liveMapped: OpenInvoiceItem[] = (invRes.data || [])
            .map((inv: any) => ({
              id: inv.id,
              source: 'INVOICE' as const,
              invoice_number: inv.invoice_number,
              invoice_date: inv.invoice_date,
              due_date: inv.due_date || undefined,
              invoice_type: (inv.invoice_type === 'KACCHA_ESTIMATE' ? 'KACCHA_ESTIMATE' : 'PAKKA_GST') as 'PAKKA_GST' | 'KACCHA_ESTIMATE',
              total_paise: Number(inv.grand_total_paise || inv.total_paise || 0),
              paid_amount_paise: Number(inv.paid_amount_paise || 0),
              balance_amount_paise: Number(inv.balance_amount_paise ?? inv.balance_due_paise ?? 0),
              allocatedPaise: 0,
            }))
            .filter((b) => b.balance_amount_paise > 0);

          const merged = [...openingMapped, ...liveMapped].sort((a, b) =>
            a.invoice_date.localeCompare(b.invoice_date)
          );
          setOpenBills(merged);

          const totalOpen = merged.reduce((acc, b) => acc + b.balance_amount_paise, 0);
          if (totalOpen > 0) {
            setAmountRupees(toRupees(totalOpen).toString());
          } else if (partyBalancePaise > 0) {
            setAmountRupees(toRupees(partyBalancePaise).toString());
          }
        } else {
          setOpenBills([]);
        }
      } catch (err: any) {
        console.warn('Error loading open bills:', err);
        if (!cancelled) setErrorMessage(err.message || 'Failed to load open bills.');
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    }
    loadOpenBills();
    return () => {
      cancelled = true;
    };
  }, [partyId, activeStoreId, partyBalancePaise]);

  const totalOpenBalancePaise = openBills.reduce((acc, b) => acc + b.balance_amount_paise, 0);
  const totalEnteredPaise = toPaise(amountRupees);

  const handleAutoFifoAllocate = () => {
    let remPaise = totalEnteredPaise;
    const updated = openBills.map((bill) => {
      if (remPaise <= 0) {
        return { ...bill, allocatedPaise: 0 };
      }
      const alloc = Math.min(remPaise, bill.balance_amount_paise);
      remPaise -= alloc;
      return { ...bill, allocatedPaise: alloc };
    });
    setOpenBills(updated);
  };

  const handleSelectSingleBillAgstRef = (index: number) => {
    const target = openBills[index];
    if (!target) return;
    setAmountRupees(toRupees(target.balance_amount_paise));
    setOpenBills((prev) =>
      prev.map((b, i) => ({
        ...b,
        allocatedPaise: i === index ? b.balance_amount_paise : 0,
      }))
    );
  };

  const handleManualAllocChange = (index: number, valRupees: string) => {
    const valPaise = toPaise(valRupees);
    setOpenBills((prev) =>
      prev.map((bill, i) => {
        if (i !== index) return bill;
        const clamped = Math.min(Math.max(0, valPaise), bill.balance_amount_paise);
        return { ...bill, allocatedPaise: clamped };
      })
    );
  };

  const totalAllocatedPaise = openBills.reduce((acc, b) => acc + b.allocatedPaise, 0);
  const unallocatedAdvancePaise = Math.max(0, totalEnteredPaise - totalAllocatedPaise);

  const handleConfirmSettlement = async () => {
    if (totalEnteredPaise <= 0) {
      setErrorMessage('Please enter a valid payment receipt amount.');
      return;
    }

    setIsSubmitting(true);
    setErrorMessage(null);

    try {
      if (isSupabaseConfigured() && supabase) {
        // Compute allocations: if operator explicitly entered manual allocations use them; otherwise FIFO across all open live & opening bills
        let allocationsToApply = openBills
          .filter((b) => b.allocatedPaise > 0)
          .map((b) => ({ bill: b, amount_paise: b.allocatedPaise }));

        let fifoRemaining = totalEnteredPaise;
        if (allocationsToApply.length === 0 && openBills.length > 0) {
          allocationsToApply = [];
          for (const b of openBills) {
            if (fifoRemaining <= 0) break;
            const alloc = Math.min(fifoRemaining, b.balance_amount_paise);
            if (alloc > 0) {
              allocationsToApply.push({ bill: b, amount_paise: alloc });
              fifoRemaining -= alloc;
            }
          }
        } else {
          fifoRemaining = Math.max(0, totalEnteredPaise - totalAllocatedPaise);
        }

        // Pre-flight Zod validation before calling Supabase RPCs
        for (const item of allocationsToApply) {
          const parsedPay = paymentPayloadSchema.safeParse({
            invoice_id: item.bill.id,
            amount_paise: item.amount_paise,
            payment_mode: paymentMode,
            payment_date: paymentDate,
          });
          if (!parsedPay.success) {
            setErrorMessage(formatZodError(parsedPay.error));
            setIsSubmitting(false);
            return;
          }
        }

        // Settle each allocated live Tax Invoice / Estimate Memo / party_opening_bill atomically via upgraded log_bill_payment_atomic
        // (Handles Agst Ref allocation across both tables and auto-releases Credit Lock when overdue bills clear)
        for (const item of allocationsToApply) {
          const agstNote = `${narration ? `${narration} — ` : ''}Agst Ref #${item.bill.invoice_number} (${item.bill.source === 'OPENING_BILL' ? 'Opening' : 'Bill'})`;
          const { error } = await supabase.rpc('log_bill_payment_atomic', {
            p_invoice_id: item.bill.id,
            p_amount_paise: item.amount_paise,
            p_payment_mode: paymentMode,
            p_payment_date: paymentDate,
            p_reference_number: referenceNo.trim() || null,
            p_notes: agstNote,
            p_user_id: null,
          });
          if (error) throw error;
        }

        // If unallocated on-account advance remains (or zero open bills exist), post cleanly via settle_bills_atomic
        if (fifoRemaining > 0) {
          const receiptNo = `RCPT-${new Date().getFullYear()}-${Math.floor(1000 + Math.random() * 9000)}`;
          const { error: advErr } = await supabase.rpc('settle_bills_atomic', {
            p_payload: {
              store_id: activeStoreId,
              party_id: partyId,
              receipt_number: receiptNo,
              receipt_date: paymentDate,
              amount_paise: fifoRemaining,
              payment_mode: paymentMode,
              bank_name: bankName || null,
              reference_no: referenceNo || null,
              narration: narration || `On-Account Receipt from ${partyName}`,
              auto_fifo: false,
              allocations: [],
            },
          });
          if (advErr) throw advErr;
        }
      }

      await syncAccountingState(queryClient, activeStoreId, { partyId, scope: 'PAYMENT' });
      onSettled();
      onClose();
    } catch (err: any) {
      console.error('Settlement RPC failed:', err);
      setErrorMessage(err.message || 'Payment settlement failed.');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
      <div className="bg-white rounded-xl shadow-2xl border border-slate-300 w-full max-w-4xl overflow-hidden flex flex-col max-h-[90vh]">
        {/* Header */}
        <div className="bg-slate-900 text-white px-5 py-3.5 flex justify-between items-center select-none">
          <div className="flex items-center space-x-2.5">
            <DollarSign className="w-5 h-5 text-emerald-400" />
            <div>
              <h2 className="text-sm font-bold text-white">F6 Bill-Wise Payment Settlement (Agst Ref)</h2>
              <p className="text-[11px] text-slate-400">
                Party: <span className="text-white font-semibold">{partyName}</span> &bull; Merges Live Bills &amp; Historical Opening Bills
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white transition-colors p-1"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Error Alert */}
        {errorMessage && (
          <div className="bg-red-50 border-b border-red-200 text-red-800 px-5 py-2 text-xs flex items-center justify-between">
            <div className="flex items-center space-x-2">
              <AlertCircle className="w-4 h-4 text-red-600 flex-shrink-0" />
              <span>{errorMessage}</span>
            </div>
            <button onClick={() => setErrorMessage(null)} className="text-red-600 hover:text-red-900 font-bold">
              &times;
            </button>
          </div>
        )}

        {/* Form Body */}
        <div className="p-5 flex-1 overflow-y-auto space-y-4 text-xs">
          {/* Top Payment Configuration Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 bg-slate-50 p-3 rounded-lg border border-slate-200">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">
                Receipt Amount (₹) *
              </label>
              <input
                type="number"
                min="0"
                step="any"
                value={amountRupees}
                onChange={(e) => setAmountRupees(e.target.value)}
                placeholder="0.00"
                className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 font-mono font-bold text-sm text-slate-900 focus:border-blue-600 text-right"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Payment Mode
              </label>
              <select
                value={paymentMode}
                onChange={(e) => setPaymentMode(e.target.value as any)}
                className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 font-semibold text-slate-800 focus:border-blue-600"
              >
                <option value="CASH">Cash Counter</option>
                <option value="BANK_TRANSFER">Bank Transfer (NEFT/RTGS)</option>
                <option value="UPI">UPI / QR Code</option>
                <option value="CHEQUE">Cheque / Demand Draft</option>
              </select>
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Receipt Date
              </label>
              <input
                type="date"
                value={paymentDate}
                onChange={(e) => setPaymentDate(e.target.value)}
                className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 font-mono text-slate-800"
              />
            </div>

            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Ref / Cheque / UTR #
              </label>
              <input
                type="text"
                value={referenceNo}
                onChange={(e) => setReferenceNo(e.target.value)}
                placeholder="UTR / Cheque No."
                className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 font-mono text-xs text-slate-800"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              type="text"
              value={bankName}
              onChange={(e) => setBankName(e.target.value)}
              placeholder="Receiving Bank Name (optional)"
              className="bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 text-xs"
            />
            <input
              type="text"
              value={narration}
              onChange={(e) => setNarration(e.target.value)}
              placeholder="Remarks / Narration (optional)"
              className="bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 text-xs"
            />
          </div>

          {/* Allocation Actions Header */}
          <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-200">
            <div>
              <span className="font-bold text-slate-800 text-xs">Open Bills to Settle Against Reference ({openBills.length})</span>
              <span className="text-[11px] text-slate-500 ml-2">
                Total Open Due: <strong className="text-amber-700 font-mono">{formatINR(totalOpenBalancePaise)}</strong>
              </span>
            </div>

            <div className="flex items-center space-x-2">
              <button
                type="button"
                onClick={handleAutoFifoAllocate}
                className="bg-blue-50 hover:bg-blue-100 border border-blue-300 text-blue-700 px-2.5 py-1 rounded text-xs font-semibold flex items-center space-x-1 transition-colors cursor-pointer"
                title="Automatically allocate receipt amount starting from oldest unpaid bill"
              >
                <Zap className="w-3.5 h-3.5 text-blue-600" />
                <span>Auto-Allocate (FIFO)</span>
              </button>
            </div>
          </div>

          {/* Open Bills Table */}
          <div className="border border-slate-200 rounded-lg overflow-hidden bg-white max-h-64 overflow-y-auto">
            <table className="w-full border-collapse text-left">
              <thead className="sticky top-0 bg-slate-100 border-b border-slate-200 text-slate-700 text-[11px] font-semibold select-none">
                <tr>
                  <th className="py-2 px-3">Doc #</th>
                  <th className="py-2 px-3">Date / Due</th>
                  <th className="py-2 px-3">Origin</th>
                  <th className="py-2 px-3">Scope</th>
                  <th className="py-2 px-3 text-right">Bill Total</th>
                  <th className="py-2 px-3 text-right">Balance Due</th>
                  <th className="py-2 px-3 text-right w-40">Agst Ref Alloc (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {isLoading ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-400">
                      Loading open unpaid live invoices &amp; opening bills...
                    </td>
                  </tr>
                ) : openBills.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-400">
                      No unpaid invoices, memos, or opening bills found. Receipt will be recorded as On-Account payment.
                    </td>
                  </tr>
                ) : (
                  openBills.map((bill, idx) => (
                    <tr key={bill.id} className="hover:bg-slate-50 transition-colors">
                      <td className="py-2 px-3 font-mono font-bold text-slate-900">{bill.invoice_number}</td>
                      <td className="py-2 px-3 font-mono text-slate-600 text-[11px]">
                        <div>{bill.invoice_date}</div>
                        {bill.due_date && <div className="text-[10px] text-slate-400">Due: {bill.due_date}</div>}
                      </td>
                      <td className="py-2 px-3">
                        <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-slate-100 border border-slate-200 text-slate-700">
                          {bill.source === 'OPENING_BILL' ? 'Opening' : 'Live Bill'}
                        </span>
                      </td>
                      <td className="py-2 px-3">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                            bill.invoice_type === 'PAKKA_GST'
                              ? 'bg-blue-100 text-blue-800'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {bill.invoice_type === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right font-mono text-slate-700">
                        {formatINR(bill.total_paise)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono font-bold text-amber-700">
                        {formatINR(bill.balance_amount_paise)}
                      </td>
                      <td className="py-2 px-3 text-right">
                        <div className="flex items-center space-x-1">
                          <input
                            type="number"
                            min="0"
                            max={toRupees(bill.balance_amount_paise)}
                            step="any"
                            value={bill.allocatedPaise > 0 ? toRupees(bill.allocatedPaise) : ''}
                            onChange={(e) => handleManualAllocChange(idx, e.target.value)}
                            placeholder="0.00"
                            className="w-full bg-slate-50 border border-slate-300 rounded px-2 py-0.5 font-mono text-xs text-right font-semibold focus:bg-white"
                          />
                          <button
                            type="button"
                            onClick={() => handleSelectSingleBillAgstRef(idx)}
                            className="px-1.5 py-0.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 border border-emerald-200 rounded text-[10px] font-bold shrink-0 cursor-pointer"
                            title="Settle this bill in full (Agst Ref)"
                          >
                            Full
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {/* Allocation Summary Bar */}
          <div className="bg-slate-100 border border-slate-200 p-3 rounded-lg flex flex-wrap justify-between items-center gap-3 text-xs select-none">
            <div className="space-y-0.5">
              <span className="text-[11px] text-slate-500 font-medium">Receipt Amount: </span>
              <strong className="font-mono text-slate-900">{formatINR(totalEnteredPaise)}</strong>
            </div>
            <div className="space-y-0.5">
              <span className="text-[11px] text-slate-500 font-medium">Allocated (Agst Ref): </span>
              <strong className="font-mono text-emerald-700">{formatINR(totalAllocatedPaise)}</strong>
            </div>
            {unallocatedAdvancePaise > 0 && (
              <div className="space-y-0.5">
                <span className="text-[11px] text-slate-500 font-medium">
                  {totalAllocatedPaise === 0 && openBills.length > 0 ? 'Will Auto-FIFO on Save: ' : 'Unallocated Advance: '}
                </span>
                <strong className="font-mono text-blue-700">+{formatINR(unallocatedAdvancePaise)}</strong>
              </div>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="bg-slate-50 border-t border-slate-200 px-5 py-3 flex justify-between items-center select-none">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-1.5 bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 rounded text-xs font-semibold transition-colors"
          >
            Cancel
          </button>

          <button
            type="button"
            onClick={handleConfirmSettlement}
            disabled={isSubmitting || totalEnteredPaise <= 0}
            className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 disabled:bg-slate-300 text-white rounded-lg text-xs font-bold flex items-center space-x-1.5 shadow-md transition-all cursor-pointer"
          >
            <CheckCircle2 className="w-4 h-4" />
            <span>{isSubmitting ? 'Processing Settlement...' : `Confirm Payment: ${formatINR(totalEnteredPaise)}`}</span>
          </button>
        </div>
      </div>
    </div>
  );
}
