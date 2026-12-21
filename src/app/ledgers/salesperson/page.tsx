'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Calendar,
  Download,
  ExternalLink,
  Printer,
  RefreshCw,
  Trash2,
  UserCheck,
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useStaffRole } from '@/context/StaffRoleContext';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR } from '@/lib/money';
import { formatUserError } from '@/lib/format-user-error';
import {
  applyOfflineMemoDelete,
  cacheServerAreasForOffline,
  cacheServerInvoicesForOffline,
  getOfflineLedgerDataset,
  isNetworkOfflineError,
  mergePendingOfflineInvoicesForLedger,
} from '@/lib/offline-store';
import {
  buildBillwiseBalanceRows,
  computeSalespersonLedgerSummary,
  computeSeparateVoucherPendingTotals,
  isEffectiveLedgerVoucher,
  isMemoVoucherType,
  resolveInvoiceSalespersonName,
  type LedgerInvoiceInput,
  type LedgerPartyInput,
} from '@/lib/ledger-utils';
import MemoPinModal from '@/components/MemoPinModal';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import SkeletonLoader from '@/components/ui/SkeletonLoader';
import {
  exportLedgerOrReportPdf,
  printLedgerOrReportTable,
  type LedgerReportExportConfig,
} from '@/lib/ledger-report-export';

interface AreaRow {
  id: string;
  name: string;
}

function getTodayISO(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

function getFyStartISO(): string {
  const d = new Date();
  const y = d.getMonth() >= 3 ? d.getFullYear() : d.getFullYear() - 1;
  return `${y}-04-01`;
}

function SalespersonLedgerContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const { activeStore } = useTenantConfig();
  const { staffMembers } = useStaffRole();
  const storeId = activeStore?.id || INITIAL_MOCK_STORE.id;

  const [selectedSalesperson, setSelectedSalesperson] = useState<string>(
    () => searchParams.get('salesperson') || ''
  );
  const [voucherScope, setVoucherScope] = useState<'ALL' | 'PAKKA_GST' | 'KACCHA_ESTIMATE'>('ALL');
  const [billwiseMode, setBillwiseMode] = useState(false);
  const [spPickerOpen, setSpPickerOpen] = useState(false);
  const [spQuery, setSpQuery] = useState('');
  const [spHighlightIdx, setSpHighlightIdx] = useState(0);
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [focusedRowIdx, setFocusedRowIdx] = useState<number>(0);
  const [selectedMemoIds, setSelectedMemoIds] = useState<Set<string>>(() => new Set());
  const [deletePinOpen, setDeletePinOpen] = useState(false);

  const {
    data: spDataset,
    isLoading,
    error: fetchError,
    refetch,
  } = useQuery({
    queryKey: ['ledger-salesperson-dataset', storeId],
    queryFn: async (): Promise<{
      areas: AreaRow[];
      parties: LedgerPartyInput[];
      invoices: LedgerInvoiceInput[];
    }> => {
      const isOfflineNow = typeof navigator !== 'undefined' && !navigator.onLine;
      if (isOfflineNow || !isSupabaseConfigured() || !supabase) {
        const offlineDs = await getOfflineLedgerDataset(storeId);
        return {
          areas: offlineDs.areas,
          parties: offlineDs.parties as LedgerPartyInput[],
          invoices: offlineDs.invoices as LedgerInvoiceInput[],
        };
      }

      try {
        const [areasRes, partiesRes, invoicesRes] = await Promise.all([
          supabase
            .from('areas')
            .select('id, store_id, code, name, is_active')
            .eq('store_id', storeId),
          supabase
            .from('parties')
            .select('id, name, code, ac_code, phone, whatsapp_no, area_id, area_name, district_name, salesperson_id, salesperson_name, opening_balance_paise, current_balance_paise')
            .eq('store_id', storeId)
            .eq('is_active', true)
            .is('deleted_at', null),
          supabase
            .from('invoices')
            .select('id, invoice_number, invoice_type, invoice_date, due_date, party_id, total_paise, paid_amount_paise, balance_amount_paise, payment_status, status, is_converted, converted_invoice_id, salesperson_id, salesperson_name, created_at, idempotency_key')
            .eq('store_id', storeId)
            .neq('status', 'VOIDED')
            .neq('status', 'CANCELLED')
            .or('is_converted.is.null,is_converted.eq.false')
            .order('invoice_date', { ascending: false }),
        ]);

        if (areasRes.error) throw areasRes.error;
        if (partiesRes.error) throw partiesRes.error;
        if (invoicesRes.error) throw invoicesRes.error;

        const dbAreas = (areasRes.data || []) as AreaRow[];
        const dbInvoices = (invoicesRes.data || []) as LedgerInvoiceInput[];

        void cacheServerAreasForOffline(
          storeId,
          (areasRes.data || []).map((a: any) => ({
            id: a.id,
            store_id: a.store_id || storeId,
            code: a.code || '',
            name: a.name,
            is_active: a.is_active !== false,
          }))
        );
        void cacheServerInvoicesForOffline(storeId, dbInvoices);

        const mergedInvoices = (await mergePendingOfflineInvoicesForLedger(
          storeId,
          dbInvoices
        )) as LedgerInvoiceInput[];

        return {
          areas: dbAreas,
          parties: (partiesRes.data || []) as LedgerPartyInput[],
          invoices: mergedInvoices,
        };
      } catch (err) {
        if (isNetworkOfflineError(err) || (typeof navigator !== 'undefined' && !navigator.onLine)) {
          const offlineDs = await getOfflineLedgerDataset(storeId);
          return {
            areas: offlineDs.areas,
            parties: offlineDs.parties as LedgerPartyInput[],
            invoices: offlineDs.invoices as LedgerInvoiceInput[],
          };
        }
        throw err;
      }
    },
    staleTime: 30_000,
  });

  const areaNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of spDataset?.areas || []) {
      if (a.id && a.name) map.set(a.id, a.name);
    }
    return map;
  }, [spDataset?.areas]);

  const salespersonOptions = useMemo(() => {
    const map = new Map<string, { name: string; count: number }>();
    const ensureEntry = (rawName: string | null | undefined, incCount = 0) => {
      const clean = (rawName || '').trim() || 'Unassigned';
      const norm = clean.toLowerCase();
      const prev = map.get(norm);
      if (prev) {
        prev.count += incCount;
      } else {
        map.set(norm, { name: clean, count: incCount });
      }
    };

    for (const st of staffMembers) {
      if (st?.name) ensureEntry(st.name, 0);
    }
    const partyById = new Map((spDataset?.parties || []).map((p) => [p.id, p]));
    for (const p of spDataset?.parties || []) {
      if (p.salesperson_name) ensureEntry(p.salesperson_name, 0);
    }
    for (const inv of spDataset?.invoices || []) {
      if (!isEffectiveLedgerVoucher(inv)) continue;
      const sp = resolveInvoiceSalespersonName(inv, partyById);
      ensureEntry(sp, 1);
    }

    return Array.from(map.values()).sort((a, b) => {
      if (a.name === 'Unassigned') return 1;
      if (b.name === 'Unassigned') return -1;
      return a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    });
  }, [staffMembers, spDataset?.parties, spDataset?.invoices]);

  useEffect(() => {
    if (!selectedSalesperson && salespersonOptions.length > 0) {
      const assigned = salespersonOptions.find((o) => o.name !== 'Unassigned' && o.count > 0)
        || salespersonOptions.find((o) => o.name !== 'Unassigned')
        || salespersonOptions[0];
      if (assigned) setSelectedSalesperson(assigned.name);
    }
  }, [salespersonOptions, selectedSalesperson]);

  const scopedInvoices = useMemo(() => {
    const list = spDataset?.invoices || [];
    if (voucherScope === 'ALL') return list;
    return list.filter((i) => i.invoice_type === voucherScope);
  }, [spDataset?.invoices, voucherScope]);

  const spSummary = useMemo(() => {
    if (!selectedSalesperson) {
      return computeSalespersonLedgerSummary({
        parties: [],
        invoices: [],
        salespersonName: '',
      });
    }
    return computeSalespersonLedgerSummary({
      parties: spDataset?.parties || [],
      invoices: scopedInvoices,
      salespersonName: selectedSalesperson,
      areaNameById,
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
    });
  }, [selectedSalesperson, spDataset?.parties, scopedInvoices, areaNameById, fromDate, toDate]);

  const pendingSplit = useMemo(() => {
    return computeSeparateVoucherPendingTotals({
      invoices: spDataset?.invoices || [],
      salespersonName: selectedSalesperson || undefined,
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
    });
  }, [spDataset?.invoices, selectedSalesperson, fromDate, toDate]);

  const billwiseRows = useMemo(() => {
    if (!selectedSalesperson) return [];
    return buildBillwiseBalanceRows({
      invoices: spDataset?.invoices || [],
      parties: spDataset?.parties || [],
      areas: spDataset?.areas || [],
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
      voucherScope,
      salespersonName: selectedSalesperson,
    });
  }, [spDataset?.invoices, spDataset?.parties, spDataset?.areas, selectedSalesperson, fromDate, toDate, voucherScope]);

  const filteredSalespersonOptions = useMemo(() => {
    const q = spQuery.trim().toLowerCase();
    if (!q) return salespersonOptions;
    return salespersonOptions.filter((o) => o.name.toLowerCase().includes(q));
  }, [salespersonOptions, spQuery]);

  const isDeletableSpMemo = useCallback(
    (row?: (typeof spSummary.rows)[number] | null): boolean =>
      Boolean(row && row.invoiceId && isMemoVoucherType(row.invoiceType)),
    []
  );

  const deletableMemoIds = useMemo(() => {
    if (billwiseMode) {
      return billwiseRows.filter((r) => r.isMemo).map((r) => r.invoiceId);
    }
    return spSummary.rows.filter(isDeletableSpMemo).map((r) => r.invoiceId);
  }, [billwiseMode, billwiseRows, spSummary.rows, isDeletableSpMemo]);

  useEffect(() => {
    setSelectedMemoIds(new Set());
    setFocusedRowIdx(0);
  }, [selectedSalesperson, voucherScope, fromDate, toDate, billwiseMode]);

  useEffect(() => {
    if (deletePinOpen) return;
    const activeCount = billwiseMode ? billwiseRows.length : spSummary.rows.length;
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (activeCount === 0) return;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setFocusedRowIdx((prev) => Math.min(activeCount - 1, prev + 1));
      } else if (e.key === 'ArrowUp') {
        e.preventDefault();
        setFocusedRowIdx((prev) => Math.max(0, prev - 1));
      } else if (e.key === 'F3') {
        e.preventDefault();
        e.stopPropagation();
        if (billwiseMode) {
          const row = billwiseRows[focusedRowIdx];
          if (!row?.isMemo) return;
          setSelectedMemoIds((prev) => {
            const next = new Set(prev);
            if (next.has(row.invoiceId)) next.delete(row.invoiceId);
            else next.add(row.invoiceId);
            return next;
          });
        } else {
          const row = spSummary.rows[focusedRowIdx];
          if (!isDeletableSpMemo(row) || !row?.invoiceId) return;
          setSelectedMemoIds((prev) => {
            const next = new Set(prev);
            if (next.has(row.invoiceId)) next.delete(row.invoiceId);
            else next.add(row.invoiceId);
            return next;
          });
        }
      } else if (e.key === 'F1') {
        e.preventDefault();
        e.stopPropagation();
        if (deletableMemoIds.length === 0) return;
        setSelectedMemoIds((prev) =>
          prev.size === deletableMemoIds.length ? new Set() : new Set(deletableMemoIds)
        );
      } else if (e.key === 'Delete' && selectedMemoIds.size > 0) {
        e.preventDefault();
        setDeletePinOpen(true);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    deletePinOpen,
    billwiseMode,
    billwiseRows,
    spSummary.rows,
    focusedRowIdx,
    isDeletableSpMemo,
    deletableMemoIds,
    selectedMemoIds.size,
  ]);

  const [exportMsg, setExportMsg] = useState<string | null>(null);

  const buildSalespersonExportConfig = (): LedgerReportExportConfig => {
    return {
      storeName: activeStore?.trade_name || activeStore?.name || INITIAL_MOCK_STORE.name,
      title: `Salesperson Ledger — ${selectedSalesperson || 'All'}`,
      subtitle: `Period: ${fromDate || 'Opening'} to ${toDate || getTodayISO()} | Scope: ${voucherScope}`,
      filterSummary: `Salesperson: ${selectedSalesperson || 'Unassigned'} (${spSummary.voucherCount} bills)`,
      filename: `Salesperson_Ledger_${(selectedSalesperson || 'All').replace(/[^A-Za-z0-9_-]/g, '_')}_${getTodayISO()}`,
      columns: [
        { label: 'Date', widthPct: 12, align: 'LEFT' },
        { label: 'Doc #', widthPct: 15, align: 'LEFT' },
        { label: 'Type', widthPct: 13, align: 'LEFT' },
        { label: 'Customer Name', widthPct: 24, align: 'LEFT' },
        { label: 'Area', widthPct: 12, align: 'LEFT' },
        { label: 'Billed Rs.', widthPct: 8, align: 'RIGHT' },
        { label: 'Paid Rs.', widthPct: 8, align: 'RIGHT' },
        { label: 'Balance', widthPct: 8, align: 'RIGHT' },
      ],
      rows: spSummary.rows.map((r) => [
        r.invoiceDate,
        r.invoiceNumber,
        r.invoiceType === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo',
        r.partyName,
        r.areaName || '-',
        formatINR(r.totalPaise),
        formatINR(r.paidAmountPaise),
        formatINR(r.balanceAmountPaise),
      ]),
      totalsRow: [
        `TOTAL (${spSummary.voucherCount})`,
        '',
        '',
        `${spSummary.partyCount} Parties`,
        '',
        formatINR(spSummary.totalSalesPaise),
        formatINR(spSummary.totalCollectedPaise),
        formatINR(spSummary.pendingBalancePaise),
      ],
    };
  };

  const buildSalespersonBillwiseExportConfig = (): LedgerReportExportConfig => {
    const totalBilled = billwiseRows.reduce((s, r) => s + r.billAmtPaise, 0);
    const totalPaid = billwiseRows.reduce((s, r) => s + r.paidPaise, 0);
    const totalPending = billwiseRows.reduce((s, r) => s + r.pendingBalancePaise, 0);
    return {
      storeName: activeStore?.trade_name || activeStore?.name || INITIAL_MOCK_STORE.name,
      title: `Salesperson Billwise Balance — ${selectedSalesperson || 'All'}`,
      subtitle: `Pending Bills Only | Period: ${fromDate || 'Opening'} to ${toDate || getTodayISO()}`,
      filterSummary: `Salesperson: ${selectedSalesperson || 'Unassigned'} | Tax Pending: ${formatINR(pendingSplit.taxInvoicePendingPaise)} | Memo Pending: ${formatINR(pendingSplit.estimateMemoPendingPaise)}`,
      filename: `Salesperson_Billwise_${(selectedSalesperson || 'All').replace(/[^A-Za-z0-9_-]/g, '_')}_${getTodayISO()}`,
      columns: [
        { label: 'RefNo', widthPct: 12, align: 'LEFT' },
        { label: 'Date', widthPct: 10, align: 'LEFT' },
        { label: 'Type', widthPct: 11, align: 'LEFT' },
        { label: 'Customer', widthPct: 22, align: 'LEFT' },
        { label: 'Area', widthPct: 12, align: 'LEFT' },
        { label: 'Bill Amt', widthPct: 11, align: 'RIGHT' },
        { label: 'Paid', widthPct: 11, align: 'RIGHT' },
        { label: 'Pending', widthPct: 11, align: 'RIGHT' },
      ],
      rows: billwiseRows.map((r) => [
        r.refNo,
        r.dateDDMMYY,
        r.isMemo ? 'Memo' : 'Tax Inv',
        r.partyName,
        r.areaName,
        formatINR(r.billAmtPaise),
        formatINR(r.paidPaise),
        formatINR(r.pendingBalancePaise),
      ]),
      totalsRow: [
        `TOTAL (${billwiseRows.length})`,
        '',
        '',
        '',
        '',
        formatINR(totalBilled),
        formatINR(totalPaid),
        formatINR(totalPending),
      ],
    };
  };

  const handlePrintSalesperson = async () => {
    const cfg = billwiseMode ? buildSalespersonBillwiseExportConfig() : buildSalespersonExportConfig();
    const res = await printLedgerOrReportTable(cfg);
    if (!res.ok) setExportMsg(res.error || 'Could not print salesperson ledger.');
  };

  const handleExportSalespersonPdf = () => {
    const cfg = billwiseMode ? buildSalespersonBillwiseExportConfig() : buildSalespersonExportConfig();
    exportLedgerOrReportPdf(cfg);
    setExportMsg(
      billwiseMode
        ? `Downloaded Salesperson Billwise Balance PDF (${billwiseRows.length} pending bills).`
        : `Downloaded Salesperson Ledger PDF for ${selectedSalesperson}.`
    );
    setTimeout(() => setExportMsg(null), 3000);
  };

  return (
    <div className="w-full min-h-[calc(100vh-56px)] bg-[#F8FAFC] text-[#0F172A] px-4 lg:px-6 py-4 space-y-4">
      {/* Header */}
      <div className="bg-white border border-[#E2E8F0] rounded-[8px] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-[6px] bg-[#EFF6FF] border border-blue-200 flex items-center justify-center shrink-0">
            <UserCheck className="w-5 h-5 text-[#2563EB]" />
          </div>
          <div className="min-w-0">
            <h1 className="text-[18px] font-bold text-[#0F172A] tracking-tight truncate">
              Salesperson Ledger
            </h1>
            <p className="text-[12px] text-[#64748B]">
              Salesperson-wise Billed Sales, Collections &amp; Pending Party Balances
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void refetch()}
            className="h-10 px-3.5 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] rounded-[6px] text-xs font-semibold text-[#475569] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className="w-3.5 h-3.5" />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            disabled={billwiseMode ? billwiseRows.length === 0 : spSummary.rows.length === 0}
            onClick={() => void handlePrintSalesperson()}
            className="h-10 px-3.5 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] rounded-[6px] text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 disabled:opacity-45 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5 text-[#2563EB]" />
            <span>Print</span>
          </button>
          <button
            type="button"
            disabled={billwiseMode ? billwiseRows.length === 0 : spSummary.rows.length === 0}
            onClick={handleExportSalespersonPdf}
            className="h-10 px-3.5 bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 disabled:opacity-45 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export PDF</span>
          </button>
        </div>
      </div>

      {exportMsg && (
        <div className="px-4 py-2 rounded-[6px] border bg-[#EFF6FF] border-blue-200 text-[#1D4ED8] text-xs font-medium">
          {exportMsg}
        </div>
      )}

      {fetchError && (
        <div className="px-4 py-2.5 rounded-[6px] border bg-[#FEF2F2] border-red-200 text-[#B91C1C] text-xs font-medium">
          {formatUserError(fetchError).message}
        </div>
      )}

      {/* Filter Bar */}
      <div className="bg-amber-100 border-2 border-amber-300 rounded-xl p-3.5 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
        <div className="md:col-span-4 space-y-1 relative">
          <label className="block text-[14px] font-bold text-slate-900">
            Select Salesperson ({salespersonOptions.length})
          </label>
          <div className="relative">
            <input
              type="text"
              value={spPickerOpen ? spQuery : selectedSalesperson}
              placeholder="Search salesperson..."
              onFocus={() => {
                setSpQuery('');
                setSpHighlightIdx(0);
                setSpPickerOpen(true);
              }}
              onBlur={() => setTimeout(() => setSpPickerOpen(false), 120)}
              onChange={(e) => {
                setSpQuery(e.target.value);
                setSpHighlightIdx(0);
                setSpPickerOpen(true);
              }}
              onKeyDown={(e) => {
                if (!spPickerOpen && (e.key === 'ArrowDown' || e.key === 'Enter')) {
                  e.preventDefault();
                  setSpPickerOpen(true);
                  return;
                }
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setSpHighlightIdx((i) =>
                    Math.min(Math.max(0, filteredSalespersonOptions.length - 1), i + 1)
                  );
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setSpHighlightIdx((i) => Math.max(0, i - 1));
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  const target = filteredSalespersonOptions[spHighlightIdx] || filteredSalespersonOptions[0];
                  if (target) {
                    setSelectedSalesperson(target.name);
                    setSpPickerOpen(false);
                  }
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setSpPickerOpen(false);
                }
              }}
              className="w-full h-[42px] px-3 bg-white border border-[#CBD5E1] rounded-[6px] text-[16px] font-bold text-[#0F172A] mas-focus-ring"
            />
            {spPickerOpen && (
              <div className="absolute left-0 right-0 mt-1 z-40 bg-white border border-[#CBD5E1] rounded-[6px] shadow-xl max-h-64 overflow-y-auto divide-y divide-[#F1F5F9]">
                {filteredSalespersonOptions.length === 0 ? (
                  <div className="p-3 text-[15px] text-center text-[#64748B]">No matching salesperson</div>
                ) : (
                  filteredSalespersonOptions.map((opt, idx) => (
                    <button
                      key={opt.name}
                      type="button"
                      onMouseEnter={() => setSpHighlightIdx(idx)}
                      onMouseDown={(e) => {
                        e.preventDefault();
                        setSelectedSalesperson(opt.name);
                        setSpPickerOpen(false);
                      }}
                      className={`w-full text-left px-3 py-2.5 flex items-center justify-between text-[16px] font-bold cursor-pointer ${
                        idx === spHighlightIdx
                          ? 'bg-[#DBEAFE] text-[#1E3A8A]'
                          : opt.name === selectedSalesperson
                            ? 'bg-[#EFF6FF] text-[#1D4ED8]'
                            : 'text-[#0F172A] hover:bg-[#EFF6FF]'
                      }`}
                    >
                      <span>{opt.name}</span>
                      <span className="text-[13px] font-medium text-[#64748B]">
                        {opt.count} {opt.count === 1 ? 'bill' : 'bills'}
                      </span>
                    </button>
                  ))
                )}
              </div>
            )}
          </div>
        </div>

        <div className="md:col-span-3 space-y-1">
          <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Voucher Scope
          </label>
          <div className="inline-flex w-full rounded-[6px] border border-[#E2E8F0] bg-[#F8FAFC] p-0.5">
            {([
              { id: 'ALL', label: 'All' },
              { id: 'PAKKA_GST', label: 'Tax Invoices' },
              { id: 'KACCHA_ESTIMATE', label: 'Estimate Memos' },
            ] as const).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setVoucherScope(opt.id)}
                className={`flex-1 h-[36px] px-2 rounded-[4px] text-[11px] font-semibold transition-colors cursor-pointer whitespace-nowrap ${
                  voucherScope === opt.id
                    ? opt.id === 'PAKKA_GST'
                      ? 'bg-[#2563EB] text-white'
                      : opt.id === 'KACCHA_ESTIMATE'
                      ? 'bg-[#334155] text-white'
                      : 'bg-[#0F172A] text-white'
                    : 'text-[#475569] hover:text-[#0F172A]'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <div className="md:col-span-2 space-y-1">
          <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            From Date
          </label>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => setFromDate(e.target.value)}
            className="w-full h-[42px] px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] text-xs font-mono text-[#0F172A] mas-focus-ring"
          />
        </div>

        <div className="md:col-span-2 space-y-1">
          <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            To Date
          </label>
          <input
            type="date"
            value={toDate}
            onChange={(e) => setToDate(e.target.value)}
            className="w-full h-[42px] px-2.5 bg-white border border-[#E2E8F0] rounded-[6px] text-xs font-mono text-[#0F172A] mas-focus-ring"
          />
        </div>

        <div className="md:col-span-2 flex flex-wrap items-center gap-1.5">
          <Calendar className="w-3.5 h-3.5 text-[#64748B]" />
          <button
            type="button"
            onClick={() => {
              setFromDate('');
              setToDate('');
            }}
            className={`h-[42px] px-2.5 rounded-[6px] border text-xs font-semibold cursor-pointer ${
              !fromDate && !toDate
                ? 'bg-[#2563EB] text-white border-[#2563EB]'
                : 'bg-[#F8FAFC] text-[#475569] border-[#E2E8F0] hover:bg-[#F1F5F9]'
            }`}
          >
            All
          </button>
          <button
            type="button"
            onClick={() => {
              setFromDate(getFyStartISO());
              setToDate(getTodayISO());
            }}
            className="h-[42px] px-2.5 rounded-[6px] border bg-[#F8FAFC] text-[#475569] border-[#E2E8F0] hover:bg-[#F1F5F9] text-xs font-semibold cursor-pointer"
          >
            FY
          </button>
          <button
            type="button"
            onClick={() => setBillwiseMode((prev) => !prev)}
            className={`h-[42px] px-3 rounded-[6px] border-2 text-[13px] font-bold transition-colors cursor-pointer ${
              billwiseMode
                ? 'bg-indigo-600 text-white border-indigo-700 shadow-sm'
                : 'bg-white text-indigo-800 border-indigo-300 hover:bg-indigo-50'
            }`}
            title="Show only pending Tax Invoices and Estimate Memos with Balance Due > 0"
          >
            {billwiseMode ? '✓ Billwise' : 'Billwise Balance'}
          </button>
        </div>
      </div>

      {/* KPI Cards (incl. Separate Tax Invoice vs Estimate Memo Pending) */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="bg-white border border-[#E2E8F0] rounded-[8px] px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Parties Handled
          </div>
          <div className="text-[18px] font-bold font-mono tabular-nums text-[#0F172A] mt-1">
            {spSummary.partyCount}{' '}
            <span className="text-xs font-normal text-[#64748B]">
              ({spSummary.voucherCount} bills)
            </span>
          </div>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-[8px] px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Total Sales
          </div>
          <div className="text-[18px] font-bold font-mono tabular-nums text-[#0F172A] mt-1">
            {formatINR(spSummary.totalSalesPaise)}
          </div>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-[8px] px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Total Collections
          </div>
          <div className="text-[18px] font-bold font-mono tabular-nums text-[#047857] mt-1">
            {formatINR(spSummary.totalCollectedPaise)}
          </div>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-[8px] px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Pending Balance
          </div>
          <div className="text-[18px] font-bold font-mono tabular-nums text-[#B45309] mt-1">
            {formatINR(spSummary.pendingBalancePaise)}
          </div>
        </div>
        <div className="bg-blue-100 border-2 border-blue-400 rounded-xl px-4 py-3">
          <div className="text-[15px] font-bold uppercase tracking-wider text-blue-950">
            Tax Invoice Totals
          </div>
          <div className="text-[26px] leading-tight font-extrabold font-mono tabular-nums text-blue-950 mt-1">
            {formatINR(pendingSplit.taxInvoicePendingPaise)}
            <span className="text-[13px] font-bold ml-1.5 uppercase">Pending</span>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[13px] font-semibold text-blue-900 font-mono tabular-nums">
            <span>Billed: {formatINR(pendingSplit.taxInvoiceBilledPaise)}</span>
            <span>Paid: {formatINR(pendingSplit.taxInvoicePaidPaise)}</span>
          </div>
        </div>
        <div className="bg-amber-200/80 border-2 border-amber-400 rounded-xl px-4 py-3">
          <div className="text-[15px] font-bold uppercase tracking-wider text-amber-950">
            Estimate Memo Totals
          </div>
          <div className="text-[26px] leading-tight font-extrabold font-mono tabular-nums text-amber-950 mt-1">
            {formatINR(pendingSplit.estimateMemoPendingPaise)}
            <span className="text-[13px] font-bold ml-1.5 uppercase">Pending</span>
          </div>
          <div className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-[13px] font-semibold text-amber-900 font-mono tabular-nums">
            <span>Billed: {formatINR(pendingSplit.estimateMemoBilledPaise)}</span>
            <span>Paid: {formatINR(pendingSplit.estimateMemoPaidPaise)}</span>
          </div>
        </div>
      </div>

      {/* Vouchers Table OR Billwise Balance Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-[8px] overflow-hidden">
        {isLoading ? (
          <div className="p-4">
            <SkeletonLoader rows={6} variant="table" />
          </div>
        ) : billwiseMode ? (
          <div className="overflow-x-auto">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-indigo-50 border-b border-indigo-200 text-xs">
              <div className="text-indigo-950 font-semibold text-[14px]">
                Billwise Balance — Pending Bills Only ({billwiseRows.length}) &bull;{' '}
                <span className="text-xs font-medium text-indigo-800">
                  ↑/↓ Navigate &bull; F3 Toggle Memo &bull; F1 Select All Memos &bull; Del Delete Selected
                </span>
              </div>
              {selectedMemoIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => setDeletePinOpen(true)}
                  className="h-8 px-3 bg-[#DC2626] hover:bg-[#B91C1C] text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Selected ({selectedMemoIds.size})</span>
                </button>
              )}
            </div>
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-amber-200/70 border-b-2 border-amber-300 text-[15px] font-bold text-slate-900">
                  <th className="py-2.5 px-2 w-9 text-center">Sel</th>
                  <th className="py-2.5 px-3 w-36">RefNo</th>
                  <th className="py-2.5 px-3 w-28">Date</th>
                  <th className="py-2.5 px-3 w-36">Type</th>
                  <th className="py-2.5 px-3">Customer Name</th>
                  <th className="py-2.5 px-3 w-36">Area</th>
                  <th className="py-2.5 px-3 text-right w-36">Bill Amt (₹)</th>
                  <th className="py-2.5 px-3 text-right w-36">Paid (₹)</th>
                  <th className="py-2.5 px-3 text-right w-40">Pending Balance (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] text-[16px]">
                {billwiseRows.length === 0 ? (
                  <tr>
                    <td colSpan={9} className="py-8 text-center text-[16px] font-medium text-[#64748B]">
                      No pending Tax Invoices or Estimate Memos matched for {selectedSalesperson || 'this salesperson'}.
                    </td>
                  </tr>
                ) : (
                  billwiseRows.map((row, rowIdx) => {
                    const isSelected = row.isMemo && selectedMemoIds.has(row.invoiceId);
                    const isFocused = rowIdx === focusedRowIdx;
                    return (
                      <tr
                        key={row.invoiceId}
                        onClick={() => setFocusedRowIdx(rowIdx)}
                        className={`font-semibold transition-colors ${
                          isSelected
                            ? 'bg-rose-100'
                            : !row.isMemo
                              ? 'bg-blue-100/70 hover:bg-blue-100'
                              : 'bg-white hover:bg-amber-50/70'
                        } ${isFocused ? 'ring-2 ring-inset ring-slate-900' : ''}`}
                      >
                        <td className="py-2.5 px-2 text-center">
                          {row.isMemo ? (
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => {
                                setFocusedRowIdx(rowIdx);
                                setSelectedMemoIds((prev) => {
                                  const next = new Set(prev);
                                  if (next.has(row.invoiceId)) next.delete(row.invoiceId);
                                  else next.add(row.invoiceId);
                                  return next;
                                });
                              }}
                              className="w-4 h-4 accent-[#DC2626] cursor-pointer"
                            />
                          ) : (
                            <span className="text-xs text-[#CBD5E1]">—</span>
                          )}
                        </td>
                        <td className="py-2.5 px-3 font-mono font-bold text-[#0F172A]">
                          <button
                            type="button"
                            onClick={() => router.push(`/invoices?invoiceId=${encodeURIComponent(row.invoiceId)}`)}
                            className="inline-flex items-center gap-1 text-[#2563EB] hover:underline cursor-pointer"
                          >
                            <span>{row.refNo}</span>
                            <ExternalLink className="w-3.5 h-3.5" />
                          </button>
                        </td>
                        <td className="py-2.5 px-3 font-mono text-[15px] text-[#475569]">{row.dateDDMMYY}</td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`inline-block px-2 py-0.5 rounded text-xs font-bold ${
                              row.isMemo ? 'bg-amber-200 text-amber-950' : 'bg-blue-200 text-blue-950'
                            }`}
                          >
                            {row.isMemo ? 'Estimate Memo' : 'Tax Invoice'}
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-[#0F172A]">{row.partyName}</td>
                        <td className="py-2.5 px-3 text-[14px] text-[#475569]">{row.areaName}</td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#0F172A]">
                          {formatINR(row.billAmtPaise)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#047857]">
                          {formatINR(row.paidPaise)}
                        </td>
                        <td className="py-2.5 px-3 text-right font-mono tabular-nums font-extrabold text-[#B45309]">
                          {formatINR(row.pendingBalancePaise)}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-[#F8FAFC] border-b border-[#E2E8F0] text-xs">
              <div className="text-[#475569] font-medium">
                <span className="font-semibold text-[#0F172A]">Keyboard:</span>{' '}
                <kbd className="px-1.5 py-0.5 bg-white border border-[#CBD5E1] rounded font-mono text-[11px]">↑/↓</kbd> Navigate &bull;{' '}
                <kbd className="px-1.5 py-0.5 bg-white border border-[#CBD5E1] rounded font-mono text-[11px]">F3</kbd> Toggle Memo &bull;{' '}
                <kbd className="px-1.5 py-0.5 bg-white border border-[#CBD5E1] rounded font-mono text-[11px]">F1</kbd> Select All Memos &bull;{' '}
                <kbd className="px-1.5 py-0.5 bg-white border border-[#CBD5E1] rounded font-mono text-[11px]">Del</kbd> Delete Selected
              </div>
              {selectedMemoIds.size > 0 && (
                <button
                  type="button"
                  onClick={() => setDeletePinOpen(true)}
                  className="h-8 px-3 bg-[#DC2626] hover:bg-[#B91C1C] text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Selected ({selectedMemoIds.size})</span>
                </button>
              )}
            </div>
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-amber-200/70 border-b-2 border-amber-300 text-[15px] font-bold text-slate-900">
                  <th className="py-2.5 px-2 w-9 text-center">Sel</th>
                  <th className="py-2.5 px-3 w-28">Date</th>
                  <th className="py-2.5 px-3 w-36">Doc #</th>
                  <th className="py-2.5 px-3 w-32">Voucher</th>
                  <th className="py-2.5 px-3">Customer Name</th>
                  <th className="py-2.5 px-3 w-36">Area</th>
                  <th className="py-2.5 px-3 text-right w-32">Billed (₹)</th>
                  <th className="py-2.5 px-3 text-right w-32">Paid (₹)</th>
                  <th className="py-2.5 px-3 text-right w-32">Balance (₹)</th>
                  <th className="py-2.5 px-3 text-center w-24">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] text-sm">
                {spSummary.rows.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="py-8 text-center text-sm text-[#64748B]">
                      No bills matched {selectedSalesperson || 'this salesperson'} in the selected period.
                    </td>
                  </tr>
                ) : (
                  spSummary.rows.map((row, rowIdx) => {
                    const canDelete = isDeletableSpMemo(row);
                    const isSelected = selectedMemoIds.has(row.invoiceId);
                    const isFocused = rowIdx === focusedRowIdx;
                    const isTaxRow = row.invoiceType === 'PAKKA_GST';
                    return (
                    <tr
                      key={row.invoiceId}
                      onClick={() => setFocusedRowIdx(rowIdx)}
                      className={`transition-colors text-[15px] ${
                        isSelected
                          ? 'bg-rose-100'
                          : isTaxRow
                          ? 'bg-blue-100/80 hover:bg-blue-100'
                          : 'bg-white hover:bg-amber-50/70'
                      } ${isFocused ? 'ring-2 ring-inset ring-slate-900' : ''}`}
                    >
                      <td className="py-2 px-2 text-center">
                        {canDelete ? (
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => {
                              setFocusedRowIdx(rowIdx);
                              setSelectedMemoIds((prev) => {
                                const next = new Set(prev);
                                if (next.has(row.invoiceId)) next.delete(row.invoiceId);
                                else next.add(row.invoiceId);
                                return next;
                              });
                            }}
                            className="w-4 h-4 accent-[#DC2626] cursor-pointer"
                            title="Select Estimate Memo for deletion (F3)"
                          />
                        ) : (
                          <span className="text-[11px] text-[#CBD5E1]">—</span>
                        )}
                      </td>
                      <td className="py-2 px-3 font-mono text-xs text-[#475569]">
                        {row.invoiceDate}
                      </td>
                      <td className="py-2 px-3 font-mono font-semibold text-xs">
                        <button
                          type="button"
                          onClick={() => router.push(`/invoices?invoiceId=${encodeURIComponent(row.invoiceId)}`)}
                          className="inline-flex items-center gap-1 text-[#2563EB] hover:underline cursor-pointer"
                        >
                          <span>{row.invoiceNumber}</span>
                          <ExternalLink className="w-3 h-3" />
                        </button>
                      </td>
                      <td className="py-2 px-3">
                        <span
                          className={`px-2 py-0.5 rounded text-[11px] font-semibold whitespace-nowrap ${
                            row.invoiceType === 'PAKKA_GST'
                              ? 'bg-[#EFF6FF] text-[#2563EB] border border-[#DBEAFE]'
                              : 'bg-[#F8FAFC] text-[#475569] border border-[#E2E8F0]'
                          }`}
                        >
                          {row.invoiceType === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'}
                        </span>
                      </td>
                      <td className="py-2 px-3 font-semibold text-[#0F172A]">
                        {row.partyId ? (
                          <button
                            type="button"
                            onClick={() =>
                              router.push(`/ledgers/customer?partyId=${encodeURIComponent(row.partyId)}`)
                            }
                            className="hover:text-[#2563EB] hover:underline text-left cursor-pointer"
                          >
                            {row.partyName}
                          </button>
                        ) : (
                          row.partyName
                        )}
                      </td>
                      <td className="py-2 px-3 text-xs text-[#475569]">{row.areaName}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-medium text-[#0F172A]">
                        {formatINR(row.totalPaise)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-[#047857]">
                        {row.paidAmountPaise > 0 ? formatINR(row.paidAmountPaise) : '—'}
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-mono tabular-nums font-bold ${
                          row.balanceAmountPaise > 0 ? 'text-[#B45309]' : 'text-[#64748B]'
                        }`}
                      >
                        {formatINR(row.balanceAmountPaise)}
                      </td>
                      <td className="py-2 px-3 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                            row.paymentStatus === 'PAID'
                              ? 'mas-pill-paid'
                              : row.paymentStatus === 'PARTIAL'
                              ? 'mas-pill-partial'
                              : 'bg-[#F1F5F9] text-[#475569]'
                          }`}
                        >
                          {row.paymentStatus}
                        </span>
                      </td>
                    </tr>
                    );
                  })
                )}

                {spSummary.rows.length > 0 && (
                  <tr className="bg-[#F8FAFC] border-t-2 border-[#E2E8F0] font-bold">
                    <td colSpan={6} className="py-2.5 px-3 text-right text-xs uppercase tracking-wider text-[#475569]">
                      Salesperson Totals ({spSummary.voucherCount} Bills)
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#0F172A]">
                      {formatINR(spSummary.totalSalesPaise)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#047857]">
                      {formatINR(spSummary.totalCollectedPaise)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#B45309]">
                      {formatINR(spSummary.pendingBalancePaise)}
                    </td>
                    <td />
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
      <MemoPinModal
        open={deletePinOpen}
        action="delete"
        memoLabel={`${selectedMemoIds.size} Estimate Memo${selectedMemoIds.size === 1 ? '' : 's'}`}
        storeId={storeId}
        invoiceIds={Array.from(selectedMemoIds)}
        storedHash={activeStore?.id === storeId ? activeStore.memo_delete_pin_hash ?? null : null}
        isLegacyDeleteBcrypt={
          activeStore?.id === storeId ? Boolean(activeStore.is_legacy_delete_bcrypt) : false
        }
        onClose={() => setDeletePinOpen(false)}
        onVerified={async ({ rawPin, pinHash, deferredToServerBcrypt }) => {
          const idsToDelete = Array.from(selectedMemoIds);
          const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine;
          let deletedCount = 0;

          for (const invId of idsToDelete) {
            const matchedRow =
              spSummary.rows.find((r) => r.invoiceId === invId) ||
              billwiseRows.find((r) => r.invoiceId === invId);
            const matchedDocNo =
              matchedRow && 'invoiceNumber' in matchedRow
                ? matchedRow.invoiceNumber
                : matchedRow?.refNo;
            if (isOnline && isSupabaseConfigured() && supabase) {
              const { data, error } = await supabase.rpc('delete_invoice_with_pin_atomic', {
                p_store_id: storeId,
                p_invoice_id: invId,
                p_approval_pin: deferredToServerBcrypt ? rawPin : null,
                p_reason: 'Deleted from Salesperson Ledger with Delete Memo PIN',
                p_delete_pin_hash: deferredToServerBcrypt ? null : pinHash,
              });
              if (error) {
                throw new Error(formatUserError(error).message);
              }
              if (data && typeof data === 'object' && 'success' in data && !(data as any).success) {
                throw new Error((data as any).message || 'Delete Memo PIN rejected.');
              }
              deletedCount += 1;
            } else {
              await applyOfflineMemoDelete({
                storeId,
                invoiceId: invId,
                invoiceNumber: matchedDocNo,
                reason: 'Deleted from Salesperson Ledger (Offline)',
                deletePinHash: pinHash,
              });
              deletedCount += 1;
            }
          }

          setDeletePinOpen(false);
          setSelectedMemoIds(new Set());
          await Promise.all([
            queryClient.invalidateQueries({ queryKey: ['salesperson-ledger'] }),
            queryClient.invalidateQueries({ queryKey: ['customer-ledger'] }),
            queryClient.invalidateQueries({ queryKey: ['area-ledger'] }),
            queryClient.invalidateQueries({ queryKey: ['invoices'] }),
            queryClient.invalidateQueries({ queryKey: ['parties'] }),
            queryClient.invalidateQueries({ queryKey: ['products'] }),
            queryClient.invalidateQueries({ queryKey: ['cash-entry'] }),
            queryClient.invalidateQueries({ queryKey: ['receipt-vouchers'] }),
            queryClient.invalidateQueries({ queryKey: ['collections'] }),
            queryClient.invalidateQueries({ queryKey: ['reports'] }),
            queryClient.invalidateQueries({ queryKey: ['billing-history'] }),
          ]);
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('mas-financial-invalidated', {
                detail: { source: 'VOID_MEMO', timestamp: Date.now() },
              })
            );
          }
          setExportMsg(`Deleted ${deletedCount} Estimate Memo${deletedCount === 1 ? '' : 's'} cleanly.`);
          setTimeout(() => setExportMsg(null), 3500);
        }}
      />
    </div>
  );
}

export default function SalespersonLedgerPage() {
  return (
    <ModuleErrorBoundary moduleName="Salesperson Ledger">
      <Suspense fallback={<div className="p-6 text-sm text-[#64748B]">Loading Salesperson Ledger...</div>}>
        <SalespersonLedgerContent />
      </Suspense>
    </ModuleErrorBoundary>
  );
}
