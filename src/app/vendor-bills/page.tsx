'use client';

import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import React, { useState, useEffect, useCallback } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import {
  ShoppingBag,
  CheckCircle2,
  Plus,
  RefreshCw,
  X,
  AlertCircle,
} from 'lucide-react';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR, formatDate } from '@/lib/formatters';
import { toPaise } from '@/lib/money';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useMasterData } from '@/context/MasterDataContext';
import { syncAccountingState } from '@/lib/sync-accounting-state';
import EmptyState from '@/components/ui/EmptyState';

interface LiveVendorBill {
  id: string;
  billNumber: string;
  vendorId: string;
  vendorName: string;
  billDate: string;
  dueDate: string;
  totalPaise: number;
  paidPaise: number;
  balancePaise: number;
  agingDays: number;
  status: string;
}

function VendorBillsPageContent() {
  const queryClient = useQueryClient();
  const { activeStore } = useTenantConfig();
  const { parties, products } = useMasterData();
  const activeStoreId = activeStore?.id || INITIAL_MOCK_STORE.id;

  const [bills, setBills] = useState<LiveVendorBill[]>([]);
  const [isLoading, setIsLoading] = useState(false);
  const [notice, setNotice] = useState<{ text: string; isError?: boolean } | null>(null);

  const [showAddModal, setShowAddModal] = useState(false);
  const [vendorId, setVendorId] = useState('');
  const [billNumber, setBillNumber] = useState('');
  const [billDate, setBillDate] = useState(() => new Date().toISOString().split('T')[0]);
  const [dueDate, setDueDate] = useState(() => new Date(Date.now() + 30 * 86400000).toISOString().split('T')[0]);
  const [selectedProductId, setSelectedProductId] = useState('');
  const [qty, setQty] = useState('1');
  const [unitRateRupees, setUnitRateRupees] = useState('');
  const [gstRate, setGstRate] = useState('18');
  const [notes, setNotes] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);

  const suppliers = parties.filter((p) => p.party_type === 'SUPPLIER' || p.party_type === 'BOTH' || p.account_type === 'SUPPLIER');
  const vendorOptions = suppliers.length > 0 ? suppliers : parties;

  const loadVendorBills = useCallback(async () => {
    if (!isSupabaseConfigured() || !supabase) {
      setBills([]);
      return;
    }
    setIsLoading(true);
    try {
      const { data, error } = await supabase
        .from('vendor_bills')
        .select('id, bill_number, vendor_id, bill_date, due_date, total_paise, paid_amount_paise, balance_amount_paise, status, parties:vendor_id(name)')
        .eq('store_id', activeStoreId)
        .order('bill_date', { ascending: false });

      if (!error && data) {
        const todayMs = Date.now();
        setBills(
          (data as any[]).map((b) => {
            const billMs = b.bill_date ? new Date(b.bill_date).getTime() : todayMs;
            const agingDays = Math.max(0, Math.floor((todayMs - billMs) / 86400000));
            return {
              id: b.id,
              billNumber: b.bill_number,
              vendorId: b.vendor_id,
              vendorName: b.parties?.name || parties.find((p) => p.id === b.vendor_id)?.name || 'Supplier',
              billDate: b.bill_date,
              dueDate: b.due_date || b.bill_date,
              totalPaise: Number(b.total_paise || 0),
              paidPaise: Number(b.paid_amount_paise || 0),
              balancePaise: Number(b.balance_amount_paise || 0),
              agingDays,
              status: b.status || 'UNPAID',
            };
          })
        );
      } else {
        setBills([]);
      }
    } catch (err) {
      console.warn('Error fetching vendor bills:', err);
      setBills([]);
    } finally {
      setIsLoading(false);
    }
  }, [activeStoreId, parties]);

  useEffect(() => {
    loadVendorBills();
  }, [loadVendorBills]);

  const aging0to30 = bills.filter((b) => b.agingDays <= 30 && b.balancePaise > 0).reduce((acc, b) => acc + b.balancePaise, 0);
  const aging31to60 = bills.filter((b) => b.agingDays > 30 && b.agingDays <= 60 && b.balancePaise > 0).reduce((acc, b) => acc + b.balancePaise, 0);
  const aging61to90 = bills.filter((b) => b.agingDays > 60 && b.agingDays <= 90 && b.balancePaise > 0).reduce((acc, b) => acc + b.balancePaise, 0);
  const aging90Plus = bills.filter((b) => b.agingDays > 90 && b.balancePaise > 0).reduce((acc, b) => acc + b.balancePaise, 0);
  const totalApOutstanding = bills.reduce((acc, b) => acc + b.balancePaise, 0);

  const handleCreatePurchaseBill = async (e: React.FormEvent) => {
    e.preventDefault();
    const chosenVendorId = vendorId || vendorOptions[0]?.id;
    const ratePaise = toPaise(unitRateRupees);
    const numQty = parseFloat(qty) || 0;
    if (!chosenVendorId || !billNumber.trim() || numQty <= 0 || ratePaise <= 0) {
      setNotice({ text: 'Supplier, Bill Number, positive Qty, and positive Rate are required.', isError: true });
      return;
    }
    if (!isSupabaseConfigured() || !supabase) {
      setNotice({ text: 'Purchase bill posting requires live Supabase connection.', isError: true });
      return;
    }

    setIsSubmitting(true);
    try {
      const { error } = await supabase.rpc('create_purchase_bill_atomic', {
        p_payload: {
          store_id: activeStoreId,
          vendor_id: chosenVendorId,
          bill_number: billNumber.trim(),
          bill_date: billDate,
          due_date: dueDate,
          payment_mode: 'CREDIT',
          paid_amount_paise: 0,
          notes: notes.trim() || 'Supplier Purchase Inward',
          items: [
            {
              product_id: selectedProductId || undefined,
              quantity: numQty,
              conversion_multiplier: 1,
              unit_rate_paise: ratePaise,
              gst_rate: parseFloat(gstRate) || 0,
            },
          ],
        },
      });
      if (error) throw error;

      setShowAddModal(false);
      setBillNumber('');
      setUnitRateRupees('');
      setNotes('');
      await syncAccountingState(queryClient, activeStoreId, {
        partyId: chosenVendorId,
        scope: 'PURCHASE_BILL_CREATED',
      });
      await loadVendorBills();
      setNotice({ text: `✓ Purchase bill ${billNumber.trim()} posted atomically via create_purchase_bill_atomic.` });
      setTimeout(() => setNotice(null), 4000);
    } catch (err: any) {
      setNotice({ text: err.message || 'Failed to record purchase bill.', isError: true });
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex-1 bg-[#F8FAFC] p-4 sm:p-6 flex flex-col overflow-y-auto text-xs">
      {notice && (
        <div
          className={`mb-4 px-4 py-2.5 rounded-[6px] border font-semibold flex items-center justify-between ${
            notice.isError
              ? 'bg-[#FEF2F2] border-red-200 text-[#B91C1C]'
              : 'bg-[#ECFDF5] border-emerald-200 text-[#047857]'
          }`}
        >
          <div className="flex items-center space-x-2">
            {notice.isError ? <AlertCircle className="w-4 h-4" /> : <CheckCircle2 className="w-4 h-4" />}
            <span>{notice.text}</span>
          </div>
          <button type="button" onClick={() => setNotice(null)}>
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Header */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-4 mb-4 flex flex-wrap justify-between items-center gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <ShoppingBag className="w-5 h-5 text-[#2563EB]" />
            <h1 className="text-base font-semibold text-[#0F172A]">Supplier Bills &amp; Purchases (AP Aging)</h1>
          </div>
          <p className="text-[#475569] mt-1">
            Post supplier inward bills via create_purchase_bill_atomic and monitor AP aging.
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <div className="bg-[#F8FAFC] border border-[#E2E8F0] px-3.5 py-2 rounded-[6px] flex items-center space-x-2">
            <span className="text-[#475569] font-medium">Total AP Due:</span>
            <span className="font-mono font-bold text-sm text-[#B45309] tabular-nums">
              {formatINR(totalApOutstanding)}
            </span>
          </div>
          <button
            type="button"
            onClick={loadVendorBills}
            className="h-10 w-10 rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] inline-flex items-center justify-center text-[#475569] cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin text-[#2563EB]' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setShowAddModal(true)}
            className="h-10 px-4 bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[6px] font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Plus className="w-4 h-4" />
            <span>Record Purchase Bill</span>
          </button>
        </div>
      </div>

      {/* AP Aging Metric Cards */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
        <div className="bg-white border border-[#E2E8F0] p-3 rounded-[6px]">
          <span className="text-[11px] text-[#475569] font-semibold">Current (0–30d)</span>
          <div className="font-mono font-bold text-sm text-[#0F172A] mt-1 tabular-nums">{formatINR(aging0to30)}</div>
        </div>
        <div className="bg-[#FFFBEB] border border-amber-200 p-3 rounded-[6px]">
          <span className="text-[11px] text-[#B45309] font-semibold">31–60 Days Due</span>
          <div className="font-mono font-bold text-sm text-[#B45309] mt-1 tabular-nums">{formatINR(aging31to60)}</div>
        </div>
        <div className="bg-[#FFFBEB] border border-amber-300 p-3 rounded-[6px]">
          <span className="text-[11px] text-[#B45309] font-semibold">61–90 Days Due</span>
          <div className="font-mono font-bold text-sm text-[#B45309] mt-1 tabular-nums">{formatINR(aging61to90)}</div>
        </div>
        <div className="bg-[#FEF2F2] border border-red-200 p-3 rounded-[6px]">
          <span className="text-[11px] text-[#B91C1C] font-semibold">Over 90 Days Due</span>
          <div className="font-mono font-bold text-sm text-[#B91C1C] mt-1 tabular-nums">{formatINR(aging90Plus)}</div>
        </div>
      </div>

      {/* Supplier Bills Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] overflow-hidden">
        {bills.length === 0 ? (
          <div className="p-6">
            <EmptyState
              variant="empty"
              title="No Supplier Bills recorded yet"
              description="Record a purchase bill to update Accounts Payable, inward stock layers, and Input Tax Credit."
              actionLabel="Record Purchase Bill"
              onAction={() => setShowAddModal(true)}
            />
          </div>
        ) : (
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-semibold text-[#475569]">
                <th className="py-2.5 px-4 w-32">Bill #</th>
                <th className="py-2.5 px-4">Supplier Name</th>
                <th className="py-2.5 px-4 w-28">Bill Date</th>
                <th className="py-2.5 px-4 w-28">Due Date</th>
                <th className="py-2.5 px-4 w-20 text-center">Aging</th>
                <th className="py-2.5 px-4 w-32 text-right tabular-nums">Total (₹)</th>
                <th className="py-2.5 px-4 w-32 text-right tabular-nums">Balance Due (₹)</th>
                <th className="py-2.5 px-4 w-28 text-center">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {bills.map((bill) => (
                <tr key={bill.id} className="h-[44px] hover:bg-[#F1F5F9] transition-colors">
                  <td className="py-2 px-4 font-mono font-semibold text-[#0F172A]">{bill.billNumber}</td>
                  <td className="py-2 px-4 font-semibold text-[#0F172A]">{bill.vendorName}</td>
                  <td className="py-2 px-4 font-mono text-[#475569]">{formatDate(bill.billDate)}</td>
                  <td className="py-2 px-4 font-mono text-[#475569]">{formatDate(bill.dueDate)}</td>
                  <td className="py-2 px-4 text-center">
                    <span className={`font-mono font-semibold text-[11px] px-1.5 py-0.5 rounded ${bill.agingDays > 30 ? 'mas-pill-partial' : 'bg-[#F1F5F9] text-[#475569]'}`}>
                      {bill.agingDays}d
                    </span>
                  </td>
                  <td className="py-2 px-4 text-right font-mono font-semibold text-[#0F172A] tabular-nums">
                    {formatINR(bill.totalPaise)}
                  </td>
                  <td className="py-2 px-4 text-right font-mono font-bold text-[#B45309] tabular-nums">
                    {formatINR(bill.balancePaise)}
                  </td>
                  <td className="py-2 px-4 text-center">
                    <span className={bill.status === 'PAID' ? 'mas-pill-paid px-2 py-0.5' : 'mas-pill-overdue px-2 py-0.5'}>
                      {bill.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {/* Record Purchase Bill Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-[#0F172A]/45 backdrop-blur-sm flex items-center justify-center p-4">
          <form onSubmit={handleCreatePurchaseBill} className="bg-white border border-[#E2E8F0] rounded-[6px] w-full max-w-lg overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E2E8F0] flex items-center justify-between">
              <h3 className="font-semibold text-sm text-[#0F172A]">Record Supplier Purchase Bill</h3>
              <button type="button" onClick={() => setShowAddModal(false)}>
                <X className="w-4 h-4 text-[#64748B]" />
              </button>
            </div>
            <div className="p-4 grid grid-cols-2 gap-3">
              <div className="col-span-2">
                <label className="block mas-label mb-1">Supplier *</label>
                <select
                  value={vendorId || vendorOptions[0]?.id || ''}
                  onChange={(e) => setVendorId(e.target.value)}
                  className="w-full h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-xs mas-focus-ring"
                  required
                >
                  {vendorOptions.length === 0 && <option value="">No Suppliers in Master</option>}
                  {vendorOptions.map((v) => (
                    <option key={v.id} value={v.id}>{v.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block mas-label mb-1">Supplier Bill # *</label>
                <input
                  type="text"
                  value={billNumber}
                  onChange={(e) => setBillNumber(e.target.value)}
                  placeholder="VINV-2026-001"
                  className="w-full h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-xs font-mono mas-focus-ring"
                  required
                />
              </div>
              <div>
                <label className="block mas-label mb-1">Bill Date *</label>
                <input
                  type="date"
                  value={billDate}
                  onChange={(e) => setBillDate(e.target.value)}
                  className="w-full h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-xs font-mono mas-focus-ring"
                  required
                />
              </div>
              <div className="col-span-2">
                <label className="block mas-label mb-1">Stock Item (Optional Inward Link)</label>
                <select
                  value={selectedProductId}
                  onChange={(e) => setSelectedProductId(e.target.value)}
                  className="w-full h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-xs mas-focus-ring"
                >
                  <option value="">Expense / Non-Stock Purchase</option>
                  {products.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block mas-label mb-1">Qty *</label>
                <input
                  type="number"
                  step="any"
                  min="0.001"
                  value={qty}
                  onChange={(e) => setQty(e.target.value)}
                  className="w-full h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-xs font-mono text-right mas-focus-ring"
                  required
                />
              </div>
              <div>
                <label className="block mas-label mb-1">Unit Rate (₹) *</label>
                <input
                  type="number"
                  step="any"
                  min="0.01"
                  value={unitRateRupees}
                  onChange={(e) => setUnitRateRupees(e.target.value)}
                  placeholder="0.00"
                  className="w-full h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-xs font-mono text-right mas-focus-ring"
                  required
                />
              </div>
              <div>
                <label className="block mas-label mb-1">GST %</label>
                <input
                  type="number"
                  step="any"
                  min="0"
                  value={gstRate}
                  onChange={(e) => setGstRate(e.target.value)}
                  className="w-full h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-xs font-mono text-right mas-focus-ring"
                />
              </div>
              <div>
                <label className="block mas-label mb-1">Due Date</label>
                <input
                  type="date"
                  value={dueDate}
                  onChange={(e) => setDueDate(e.target.value)}
                  className="w-full h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-xs font-mono mas-focus-ring"
                />
              </div>
            </div>
            <div className="px-4 py-3 bg-[#F8FAFC] border-t border-[#E2E8F0] flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowAddModal(false)}
                className="h-10 px-4 border border-[#E2E8F0] bg-white rounded-[6px] text-xs font-semibold cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSubmitting || vendorOptions.length === 0}
                className="h-10 px-4 bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[6px] text-xs font-semibold disabled:opacity-50 cursor-pointer"
              >
                {isSubmitting ? 'Posting...' : 'Post Purchase Bill'}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

export default function VendorBillsPage() {
  return (
    <ModuleErrorBoundary moduleName="Vendor Purchase Bills">
      <VendorBillsPageContent />
    </ModuleErrorBoundary>
  );
}
