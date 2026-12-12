'use client';

import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import React, { useState, useEffect, useCallback } from 'react';
import { BookOpen, Calendar, CheckCircle, RefreshCw } from 'lucide-react';
import { formatINR } from '@/lib/formatters';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import EmptyState from '@/components/ui/EmptyState';

interface DaybookJournalEntry {
  id: string;
  voucherNo: string;
  voucherType: string;
  date: string;
  narration: string;
  lines: {
    accountCode: string;
    accountName: string;
    debitPaise: number;
    creditPaise: number;
  }[];
}

function DayBookPageContent() {
  const { activeStore } = useTenantConfig();
  const activeStoreId = activeStore?.id || INITIAL_MOCK_STORE.id;
  const [selectedDate, setSelectedDate] = useState<string>(new Date().toISOString().split('T')[0]);
  const [entries, setEntries] = useState<DaybookJournalEntry[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  const loadDaybook = useCallback(async () => {
    if (!isSupabaseConfigured() || !supabase) {
      setEntries([]);
      return;
    }
    setIsLoading(true);
    try {
      const { data, error } = await supabase
        .from('ledger_entries')
        .select('id, voucher_id, voucher_no, voucher_type, entry_date, debit_paise, credit_paise, narration, ledger_accounts(code, name)')
        .eq('store_id', activeStoreId)
        .eq('entry_date', selectedDate)
        .order('created_at', { ascending: false });

      if (!error && data) {
        const grouped = new Map<string, DaybookJournalEntry>();
        for (const row of data as any[]) {
          const vNo = row.voucher_no || row.voucher_id || row.id;
          const existing: DaybookJournalEntry = grouped.get(vNo) || {
            id: row.voucher_id || vNo,
            voucherNo: vNo,
            voucherType: row.voucher_type || 'JOURNAL',
            date: row.entry_date || selectedDate,
            narration: row.narration || `Voucher #${vNo}`,
            lines: [],
          };
          existing.lines.push({
            accountCode: row.ledger_accounts?.code || 'ACC',
            accountName: row.ledger_accounts?.name || 'Ledger Account',
            debitPaise: Number(row.debit_paise || 0),
            creditPaise: Number(row.credit_paise || 0),
          });
          grouped.set(vNo, existing);
        }
        setEntries(Array.from(grouped.values()));
      } else {
        setEntries([]);
      }
    } catch (err) {
      console.warn('Error fetching daybook entries:', err);
      setEntries([]);
    } finally {
      setIsLoading(false);
    }
  }, [activeStoreId, selectedDate]);

  useEffect(() => {
    loadDaybook();
  }, [loadDaybook]);

  const totalDebits = entries.reduce(
    (acc, e) => acc + e.lines.reduce((lAcc, l) => lAcc + l.debitPaise, 0),
    0
  );
  const totalCredits = entries.reduce(
    (acc, e) => acc + e.lines.reduce((lAcc, l) => lAcc + l.creditPaise, 0),
    0
  );

  return (
    <div className="flex-1 bg-[#F8FAFC] p-4 sm:p-6 flex flex-col overflow-y-auto text-xs">
      {/* Header */}
      <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-4 mb-4 flex flex-wrap justify-between items-center gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <BookOpen className="w-5 h-5 text-[#2563EB]" />
            <h1 className="text-base font-semibold text-[#0F172A]">General Day Book &amp; Journal Audit</h1>
          </div>
          <p className="text-[#475569] mt-1">
            Real-time daily double-entry log across posted Tax Invoices, Estimate Memos, receipts, and reversals.
          </p>
        </div>

        <div className="flex items-center space-x-2">
          <div className="flex items-center space-x-1.5 bg-white border border-[#E2E8F0] px-3 h-10 rounded-[6px]">
            <Calendar className="w-4 h-4 text-[#64748B]" />
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="bg-transparent font-mono font-medium text-[#0F172A] focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={loadDaybook}
            className="h-10 w-10 inline-flex items-center justify-center rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] text-[#475569] cursor-pointer"
            title="Refresh Day Book"
          >
            <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin text-[#2563EB]' : ''}`} />
          </button>
        </div>
      </div>

      {/* Summary Balance Integrity Banner */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 mb-4">
        <div className="bg-white border border-[#E2E8F0] p-3.5 rounded-[6px]">
          <span className="text-[11px] font-semibold text-[#475569] uppercase tracking-wider block">
            Total Day Debits (Dr)
          </span>
          <span className="text-lg font-bold font-mono tabular-nums text-[#0F172A]">
            {formatINR(totalDebits)}
          </span>
        </div>
        <div className="bg-white border border-[#E2E8F0] p-3.5 rounded-[6px]">
          <span className="text-[11px] font-semibold text-[#475569] uppercase tracking-wider block">
            Total Day Credits (Cr)
          </span>
          <span className="text-lg font-bold font-mono tabular-nums text-[#0F172A]">
            {formatINR(totalCredits)}
          </span>
        </div>
        <div className="bg-[#ECFDF5] border border-emerald-200 p-3.5 rounded-[6px] flex items-center space-x-3">
          <CheckCircle className="w-5 h-5 text-[#047857] shrink-0" />
          <div>
            <span className="text-[11px] font-semibold text-[#047857] uppercase block">Ledger Integrity</span>
            <span className="text-sm font-semibold text-[#047857]">
              {totalDebits === totalCredits ? 'BALANCED (ZERO GAP)' : 'OUT OF BALANCE'}
            </span>
          </div>
        </div>
      </div>

      {/* Journal Entries List */}
      <div className="space-y-3">
        {entries.length === 0 ? (
          <div className="bg-white border border-[#E2E8F0] rounded-[6px] p-6">
            <EmptyState
              variant="empty"
              title="No posted ledger vouchers on this date"
              description="Select another date or create a bill/receipt to inspect real-time double-entry postings."
            />
          </div>
        ) : (
          entries.map((entry) => (
            <div key={entry.id} className="bg-white border border-[#E2E8F0] rounded-[6px] overflow-hidden">
              <div className="px-4 py-2.5 border-b border-[#E2E8F0] flex flex-wrap justify-between items-center gap-2 bg-[#F8FAFC]">
                <div className="flex items-center space-x-2.5">
                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-[#EFF6FF] text-[#2563EB] border border-[#DBEAFE]">
                    {entry.voucherType}
                  </span>
                  <span className="font-mono font-semibold text-[#0F172A]">{entry.voucherNo}</span>
                  <span className="text-[#475569]">{entry.narration}</span>
                </div>
                <span className="text-[11px] font-mono text-[#64748B]">{entry.date}</span>
              </div>

              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b border-[#E2E8F0] text-[11px] text-[#475569] font-semibold bg-white">
                    <th className="py-2 px-4 w-36">Account Code</th>
                    <th className="py-2 px-4">Ledger Account</th>
                    <th className="py-2 px-4 w-36 text-right tabular-nums">Debit (₹)</th>
                    <th className="py-2 px-4 w-36 text-right tabular-nums">Credit (₹)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E8F0]">
                  {entry.lines.map((line, i) => (
                    <tr key={i} className="h-[40px] hover:bg-[#F1F5F9]">
                      <td className="py-1.5 px-4 font-mono text-[11px] text-[#64748B]">{line.accountCode}</td>
                      <td className="py-1.5 px-4 font-medium text-[#0F172A]">{line.accountName}</td>
                      <td className="py-1.5 px-4 text-right font-mono tabular-nums font-semibold text-[#0F172A]">
                        {line.debitPaise > 0 ? formatINR(line.debitPaise) : '—'}
                      </td>
                      <td className="py-1.5 px-4 text-right font-mono tabular-nums font-semibold text-[#047857]">
                        {line.creditPaise > 0 ? formatINR(line.creditPaise) : '—'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ))
        )}
      </div>
    </div>
  );
}

export default function DayBookPage() {
  return (
    <ModuleErrorBoundary moduleName="Day Book">
      <DayBookPageContent />
    </ModuleErrorBoundary>
  );
}
