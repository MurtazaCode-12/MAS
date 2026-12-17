'use client';

import React, { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { 
  TrendingUp, 
  Receipt, 
  FileText, 
  DollarSign, 
  Truck, 
  RefreshCw, 
  ArrowUpRight,
  ChevronDown,
  ChevronUp
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { formatINR } from '@/lib/money';

interface PulseData {
  taxInvoicePaise: number;
  taxInvoiceCount: number;
  memoInvoicePaise: number;
  memoInvoiceCount: number;
  cashCollectionsPaise: number;
  bankCollectionsPaise: number;
  pendingDispatchCount: number;
  isLoading: boolean;
  lastUpdated: string;
}

function DailyCashPulseComponent() {
  const router = useRouter();
  const { activeStore } = useTenantConfig();
  const activeStoreId = activeStore?.id || INITIAL_MOCK_STORE.id;
  // Collapsed by default on Billing to maximize above-the-fold counter workspace
  const [isExpanded, setIsExpanded] = useState(false);
  const [pulse, setPulse] = useState<PulseData>({
    taxInvoicePaise: 0,
    taxInvoiceCount: 0,
    memoInvoicePaise: 0,
    memoInvoiceCount: 0,
    cashCollectionsPaise: 0,
    bankCollectionsPaise: 0,
    pendingDispatchCount: 0,
    isLoading: true,
    lastUpdated: 'Just now',
  });

  const fetchDailyPulse = async () => {
    try {
      const today = new Date().toISOString().split('T')[0];
      const storeId = activeStoreId;

      let taxPaise = 0;
      let taxCount = 0;
      let memoPaise = 0;
      let memoCount = 0;
      let cashPaise = 0;
      let bankPaise = 0;
      let pendingOrders = 0;

      if (isSupabaseConfigured() && supabase) {
        // 1. Fetch Today's Invoices
        const { data: invoices, error } = await supabase
          .from('invoices')
          .select('id, invoice_type, total_paise, payment_mode, paid_amount_paise, status, is_converted')
          .eq('store_id', storeId)
          .gte('invoice_date', today)
          .neq('status', 'VOIDED')
          .neq('status', 'CANCELLED')
          .or('is_converted.is.null,is_converted.eq.false');

        if (!error && invoices) {
          for (const inv of invoices) {
            const amount = Number(inv.total_paise) || 0;
            const paid = Number(inv.paid_amount_paise) || 0;
            if (inv.invoice_type === 'PAKKA_GST') {
              taxPaise += amount;
              taxCount++;
            } else {
              memoPaise += amount;
              memoCount++;
            }

            if (inv.payment_mode === 'CASH') {
              cashPaise += paid;
            } else if (inv.payment_mode === 'UPI' || inv.payment_mode === 'BANK_TRANSFER') {
              bankPaise += paid;
            }
          }
        }

        // 2. Fetch Pending Dispatch / Unfulfilled Sales Orders
        const { count, error: orderErr } = await supabase
          .from('sales_orders')
          .select('id', { count: 'exact', head: true })
          .eq('store_id', storeId)
          .in('fulfillment_status', ['UNFULFILLED', 'PARTIAL']);

        if (!orderErr && count !== null) {
          pendingOrders = count;
        }
      }

      setPulse({
        taxInvoicePaise: taxPaise,
        taxInvoiceCount: taxCount,
        memoInvoicePaise: memoPaise,
        memoInvoiceCount: memoCount,
        cashCollectionsPaise: cashPaise,
        bankCollectionsPaise: bankPaise,
        pendingDispatchCount: pendingOrders,
        isLoading: false,
        lastUpdated: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      });
    } catch (e) {
      setPulse((prev) => ({ ...prev, isLoading: false }));
    }
  };

  useEffect(() => {
    fetchDailyPulse();
    const handleSyncRefresh = () => fetchDailyPulse();
    window.addEventListener('mas-invoice-created', handleSyncRefresh);
    window.addEventListener('mas-financial-invalidated', handleSyncRefresh);
    window.addEventListener('mas-party-ledger-invalidated', handleSyncRefresh);
    window.addEventListener('mas-bill-wise-outstanding-invalidated', handleSyncRefresh);
    window.addEventListener('mas-store-changed', handleSyncRefresh);

    return () => {
      window.removeEventListener('mas-invoice-created', handleSyncRefresh);
      window.removeEventListener('mas-financial-invalidated', handleSyncRefresh);
      window.removeEventListener('mas-party-ledger-invalidated', handleSyncRefresh);
      window.removeEventListener('mas-bill-wise-outstanding-invalidated', handleSyncRefresh);
      window.removeEventListener('mas-store-changed', handleSyncRefresh);
    };
  }, [activeStoreId]);

  return (
    <div className="bg-[#F8FAFC] text-[#0F172A] border-b border-[#E2E8F0] text-xs select-none no-print">
      {/* Compact 36px summary strip (collapsed by default on Billing) */}
      <div className="min-h-[36px] px-3 lg:px-4 flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0 overflow-x-auto mas-scroll-x">
          <span className="w-2 h-2 rounded-full bg-[#047857] shrink-0" />
          <span className="font-semibold text-[11px] uppercase tracking-wider text-[#475569] shrink-0">
            Daily Pulse
          </span>

          {!isExpanded && (
            <div className="flex items-center gap-2.5 text-[12px] font-mono text-[#475569] whitespace-nowrap pl-2 border-l border-[#E2E8F0]">
              <span>
                Tax: <strong className="text-[#0F172A] tabular-nums">{formatINR(pulse.taxInvoicePaise)}</strong>{' '}
                <span className="text-[#64748B]">({pulse.taxInvoiceCount})</span>
              </span>
              <span className="text-[#CBD5E1]">&bull;</span>
              <span>
                Memo: <strong className="text-[#0F172A] tabular-nums">{formatINR(pulse.memoInvoicePaise)}</strong>
              </span>
              <span className="hidden sm:inline text-[#CBD5E1]">&bull;</span>
              <span className="hidden sm:inline">
                Coll:{' '}
                <strong className="text-[#047857] tabular-nums">
                  {formatINR(pulse.cashCollectionsPaise + pulse.bankCollectionsPaise)}
                </strong>
              </span>
              <span className="hidden lg:inline text-[#CBD5E1]">&bull;</span>
              <span className="hidden lg:inline">
                Dispatch: <strong className="text-[#2563EB] tabular-nums">{pulse.pendingDispatchCount}</strong>
              </span>
            </div>
          )}

          {isExpanded && (
            <span className="text-[11px] text-[#475569] font-mono whitespace-nowrap">
              Today &bull; Updated {pulse.lastUpdated}
            </span>
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={fetchDailyPulse}
            disabled={pulse.isLoading}
            className="text-[#475569] hover:text-[#0F172A] p-1 rounded-[6px] hover:bg-[#F1F5F9] transition-colors duration-150 cursor-pointer"
            title="Refresh Pulse Totals"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${pulse.isLoading ? 'animate-spin text-[#2563EB]' : ''}`} />
          </button>
          <button
            type="button"
            onClick={() => setIsExpanded(!isExpanded)}
            className="text-[#0F172A] bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] px-2.5 py-0.5 rounded-[6px] flex items-center gap-1 text-[11px] font-medium transition-colors duration-150 cursor-pointer"
          >
            <span>{isExpanded ? 'Hide Daily Pulse' : 'Show Daily Pulse'}</span>
            {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
          </button>
        </div>
      </div>

      {isExpanded && (
        <div className="grid grid-cols-2 md:grid-cols-4 divide-y md:divide-y-0 md:divide-x divide-[#E2E8F0] border-t border-[#E2E8F0] bg-white px-2 py-2 animate-in slide-in-from-top-1 duration-150 ease-out">
          <div className="px-3 py-1 flex items-center justify-between">
            <div>
              <span className="text-[11px] font-semibold text-[#2563EB] flex items-center space-x-1">
                <FileText className="w-3 h-3" />
                <span>Tax Invoices (Today)</span>
              </span>
              <div className="text-sm font-bold font-mono tabular-nums text-[#0F172A] mt-0.5">
                {formatINR(pulse.taxInvoicePaise)}
              </div>
            </div>
            <span className="text-[11px] bg-[#EFF6FF] text-[#2563EB] px-2 py-0.5 rounded-full font-semibold tabular-nums">
              {pulse.taxInvoiceCount} bills
            </span>
          </div>

          <div className="px-3 py-1 flex items-center justify-between">
            <div>
              <span className="text-[11px] font-semibold text-[#B45309] flex items-center space-x-1">
                <Receipt className="w-3 h-3" />
                <span>Estimate Memos (Today)</span>
              </span>
              <div className="text-sm font-bold font-mono tabular-nums text-[#0F172A] mt-0.5">
                {formatINR(pulse.memoInvoicePaise)}
              </div>
            </div>
            <span className="text-[11px] bg-[#FFFBEB] text-[#B45309] px-2 py-0.5 rounded-full font-semibold tabular-nums">
              {pulse.memoInvoiceCount} memos
            </span>
          </div>

          <div className="px-3 py-1 flex items-center justify-between">
            <div>
              <span className="text-[11px] font-semibold text-[#047857] flex items-center space-x-1">
                <DollarSign className="w-3 h-3" />
                <span>Collections Received</span>
              </span>
              <div className="text-[12px] font-mono tabular-nums text-[#475569] mt-0.5 flex space-x-2">
                <span>Cash: <strong className="text-[#0F172A]">{formatINR(pulse.cashCollectionsPaise)}</strong></span>
                <span>&bull;</span>
                <span>Bank/UPI: <strong className="text-[#0F172A]">{formatINR(pulse.bankCollectionsPaise)}</strong></span>
              </div>
            </div>
          </div>

          <div
            onClick={() => router.push('/orders')}
            className="px-3 py-1 flex items-center justify-between cursor-pointer hover:bg-[#F1F5F9] rounded-[6px] transition-colors group"
            title="Click to view unfulfilled Sales Orders"
          >
            <div>
              <span className="text-[11px] font-semibold text-[#475569] flex items-center space-x-1">
                <Truck className="w-3 h-3 text-[#2563EB]" />
                <span>Dispatch Queue</span>
              </span>
              <div className="text-[12px] text-[#475569] font-medium mt-0.5 flex items-center space-x-1">
                <span className="text-sm font-bold font-mono tabular-nums text-[#0F172A]">
                  {pulse.pendingDispatchCount}
                </span>
                <span>orders pending dispatch</span>
              </div>
            </div>
            <ArrowUpRight className="w-4 h-4 text-[#94A3B8] group-hover:text-[#2563EB] transition-colors" />
          </div>
        </div>
      )}
    </div>
  );
}

const DailyCashPulse = React.memo(DailyCashPulseComponent);
export default DailyCashPulse;
