'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { getCachedServerInvoicesForOffline } from '@/lib/offline-store';
import { formatINR } from '@/lib/money';
import { formatUserError } from '@/lib/format-user-error';
import { Search, X, Lock, AlertTriangle, Loader2, FileText, Trash2 } from 'lucide-react';

export interface LoadedBillingInvoiceRecord {
  id: string;
  store_id: string;
  party_id: string | null;
  invoice_number: string;
  invoice_type: 'PAKKA_GST' | 'KACCHA_ESTIMATE';
  invoice_date: string;
  payment_mode: 'CASH' | 'UPI' | 'CREDIT' | 'BANK_TRANSFER' | null;
  payment_status?: string | null;
  paid_amount_paise?: number | null;
  is_converted?: boolean | null;
  converted_invoice_id?: string | null;
  status?: string | null;
  billing_mode?: 'WHOLESALE' | 'RETAIL' | null;
  additional_discount_type?: 'PERCENT' | 'FLAT' | null;
  additional_discount_value?: number | null;
  additional_discount_paise?: number | null;
  freight_charges_paise?: number | null;
  freight_gst_rate?: number | null;
  transport_charges_paise?: number | null;
  transport_gst_rate?: number | null;
  packing_charges_paise?: number | null;
  transporter_name?: string | null;
  transport_name?: string | null;
  booking_station?: string | null;
  eway_bill_number?: string | null;
  lr_number?: string | null;
  packed_by?: string | null;
  notes?: string | null;
  total_paise: number;
  subtotal_paise?: number | null;
  created_at?: string;
  party?: {
    id?: string;
    name?: string | null;
    area?: string | null;
    district?: string | null;
    phone?: string | null;
    gstin?: string | null;
  } | null;
  party_name?: string | null;
  invoice_items?: any[];
}

interface BillSearchModalProps {
  isOpen: boolean;
  storeId: string;
  onSelectBill: (bill: LoadedBillingInvoiceRecord) => void;
  onDeleteBill?: (bill: LoadedBillingInvoiceRecord) => void;
  onClose: () => void;
}

export default function BillSearchModal({
  isOpen,
  storeId,
  onSelectBill,
  onDeleteBill,
  onClose,
}: BillSearchModalProps) {
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [bills, setBills] = useState<LoadedBillingInvoiceRecord[]>([]);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!isOpen || !storeId) return;
    setQuery('');
    setErrorMsg(null);
    setActiveIndex(0);
    setTimeout(() => inputRef.current?.focus(), 40);

    let cancelled = false;
    const loadBills = async () => {
      setLoading(true);
      try {
        const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine && isSupabaseConfigured();
        if (isOnline && supabase) {
          const { data, error } = await supabase
            .from('invoices')
            .select(
              'id, store_id, party_id, invoice_number, invoice_type, invoice_date, payment_mode, payment_status, paid_amount_paise, is_converted, converted_invoice_id, status, billing_mode, additional_discount_type, additional_discount_value, additional_discount_paise, freight_charges_paise, freight_gst_rate, transport_charges_paise, transport_gst_rate, packing_charges_paise, transporter_name, transport_name, booking_station, eway_bill_number, lr_number, packed_by, notes, total_paise, subtotal_paise, created_at, party:parties(id, name, area_name, district_name, phone, gstin), invoice_items(*)'
            )
            .eq('store_id', storeId)
            .neq('status', 'CANCELLED')
            .neq('status', 'VOIDED')
            .order('invoice_date', { ascending: false })
            .order('created_at', { ascending: false })
            .limit(200);
          if (!error && Array.isArray(data)) {
            if (!cancelled) setBills(data as unknown as LoadedBillingInvoiceRecord[]);
            return;
          }
        }
        const cached = await getCachedServerInvoicesForOffline(storeId);
        if (!cancelled) {
          const activeCached = (cached || []).filter(
            (inv: any) => inv?.status !== 'CANCELLED' && inv?.status !== 'VOIDED'
          );
          activeCached.sort((a: any, b: any) => {
            const dCmp = String(b.invoice_date || '').localeCompare(String(a.invoice_date || ''));
            if (dCmp !== 0) return dCmp;
            return String(b.created_at || '').localeCompare(String(a.created_at || ''));
          });
          setBills(activeCached as unknown as LoadedBillingInvoiceRecord[]);
        }
      } catch (err) {
        if (!cancelled) setErrorMsg(formatUserError(err).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };

    void loadBills();
    return () => {
      cancelled = true;
    };
  }, [isOpen, storeId]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return bills;
    return bills.filter((b) => {
      const docNo = String(b.invoice_number || '').toLowerCase();
      const partyName = String(b.party?.name || b.party_name || '').toLowerCase();
      const area = String(b.party?.area || '').toLowerCase();
      const packed = String(b.packed_by || '').toLowerCase();
      return docNo.includes(q) || partyName.includes(q) || area.includes(q) || packed.includes(q);
    });
  }, [bills, query]);

  useEffect(() => {
    setActiveIndex(0);
  }, [query]);

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [isOpen, onClose]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
      <div className="bg-white border border-[#E2E8F0] rounded-[8px] shadow-xl w-full max-w-3xl overflow-hidden flex flex-col max-h-[85vh]">
        <div className="px-4 py-3 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between">
          <div className="flex items-center gap-2">
            <FileText className="w-4 h-4 text-[#2563EB]" />
            <h2 className="text-[15px] font-bold text-[#0F172A]">Search &amp; Load Saved Bill / Memo</h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] text-[#475569] cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-3 border-b border-[#E2E8F0]">
          <div className="relative">
            <Search className="w-4 h-4 text-[#64748B] absolute left-3 top-3 pointer-events-none" />
            <input
              ref={inputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setActiveIndex((prev) => Math.min(filtered.length - 1, prev + 1));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setActiveIndex((prev) => Math.max(0, prev - 1));
                } else if (e.key === 'Enter' && filtered[activeIndex]) {
                  e.preventDefault();
                  onSelectBill(filtered[activeIndex]);
                }
              }}
              placeholder="Search by Bill / Memo #, Customer Name, Area, or Packed By..."
              className="w-full h-10 pl-9 pr-3 border border-[#E2E8F0] rounded-[6px] text-sm text-[#0F172A] mas-focus-ring"
            />
          </div>
        </div>

        <div className="flex-1 overflow-y-auto divide-y divide-[#E2E8F0]">
          {loading ? (
            <div className="p-8 text-center text-sm text-[#475569] flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin text-[#2563EB]" />
              <span>Loading saved bills...</span>
            </div>
          ) : errorMsg ? (
            <div className="p-6 text-center text-sm text-[#B91C1C] flex items-center justify-center gap-2">
              <AlertTriangle className="w-4 h-4" />
              <span>{errorMsg}</span>
            </div>
          ) : filtered.length === 0 ? (
            <div className="p-8 text-center text-sm text-[#64748B]">
              No matching bills or estimate memos found.
            </div>
          ) : (
            filtered.slice(0, 80).map((b, idx) => {
              const partyName = b.party?.name || b.party_name || 'Counter Cash Customer';
              const isSelected = idx === activeIndex;
              const isLocked = Boolean(b.is_converted);
              return (
                <button
                  key={b.id}
                  type="button"
                  onMouseEnter={() => setActiveIndex(idx)}
                  onClick={() => onSelectBill(b)}
                  className={`w-full text-left px-4 py-2.5 flex items-center justify-between gap-3 transition-colors cursor-pointer ${
                    isSelected ? 'bg-[#EFF6FF]' : 'hover:bg-[#F8FAFC]'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-bold text-sm text-[#0F172A]">
                        {b.invoice_number}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                          b.invoice_type === 'PAKKA_GST'
                            ? 'bg-[#EFF6FF] text-[#2563EB] border border-[#DBEAFE]'
                            : 'bg-[#F1F5F9] text-[#475569] border border-[#E2E8F0]'
                        }`}
                      >
                        {b.invoice_type === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'}
                      </span>
                      <span className="text-xs font-mono text-[#64748B]">{b.invoice_date}</span>
                      {isLocked && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-semibold bg-amber-50 text-amber-800 border border-amber-200">
                          <Lock className="w-3 h-3" />
                          <span>Locked</span>
                        </span>
                      )}
                    </div>
                    <div className="text-sm font-medium text-[#0F172A] truncate mt-0.5">
                      {partyName}
                      {b.party?.area ? (
                        <span className="text-xs text-[#64748B] font-normal"> — {b.party.area}</span>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <div className="text-right">
                      <div className="font-mono font-bold tabular-nums text-sm text-[#0F172A]">
                        {formatINR(b.total_paise || 0)}
                      </div>
                      <div className="text-[11px] text-[#64748B]">{b.payment_status || 'UNPAID'}</div>
                    </div>
                    {onDeleteBill && !isLocked && (
                      <span
                        role="button"
                        tabIndex={-1}
                        title={`Delete ${b.invoice_number}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onDeleteBill(b);
                        }}
                        className="p-1.5 rounded-[5px] border border-red-200 bg-white hover:bg-red-50 text-[#B91C1C] cursor-pointer"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </span>
                    )}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
