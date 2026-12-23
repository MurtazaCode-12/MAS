'use client';

import React, { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Download,
  ExternalLink,
  Printer,
  RefreshCw,
  X,
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useStaffRole } from '@/context/StaffRoleContext';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR } from '@/lib/money';
import DateInputDDMMYY from '@/components/DateInputDDMMYY';
import { shouldIgnoreRowClick } from '@/lib/row-click';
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
  buildPerPartyGroupedLedger,
  computeSalespersonLedgerSummary,
  computeSeparateVoucherPendingTotals,
  isEffectiveLedgerVoucher,
  isMemoVoucherType,
  resolveInvoiceSalespersonName,
  type LedgerInvoiceInput,
  type LedgerPartyInput,
} from '@/lib/ledger-utils';
import PerPartyGroupedLedgerView, {
  buildPerPartyGroupedExportConfig,
} from '@/components/ledgers/PerPartyGroupedLedgerView';
import HighDensityLedgerShell from '@/components/ledgers/HighDensityLedgerShell';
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
  const [groupedPartyMode, setGroupedPartyMode] = useState(false);
  const [spPickerOpen, setSpPickerOpen] = useState(false);
  const [spQuery, setSpQuery] = useState('');
  const [spHighlightIdx, setSpHighlightIdx] = useState(0);
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [focusedRowIdx, setFocusedRowIdx] = useState<number>(0);
  const [selectedMemoIds, setSelectedMemoIds] = useState<Set<string>>(() => new Set());
  const [deletePinOpen, setDeletePinOpen] = useState(false);
  const tableScrollRef = useRef<HTMLDivElement>(null);
  const spInputRef = useRef<HTMLInputElement>(null);
  const [spMenuPos, setSpMenuPos] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 280,
  });

  useEffect(() => {
    if (!spPickerOpen || !spInputRef.current) return;
    const updatePos = () => {
      if (!spInputRef.current) return;
      const r = spInputRef.current.getBoundingClientRect();
      setSpMenuPos({
        top: r.bottom + 4,
        left: Math.max(8, r.left),
        width: Math.max(r.width, 280),
      });
    };
    updatePos();
    window.addEventListener('resize', updatePos);
    window.addEventListener('scroll', updatePos, true);
    return () => {
      window.removeEventListener('resize', updatePos);
      window.removeEventListener('scroll', updatePos, true);
    };
  }, [spPickerOpen]);

  useEffect(() => {
    if (!tableScrollRef.current) return;
    const el = tableScrollRef.current.querySelector(
      `[data-ledger-row-idx="${focusedRowIdx}"]`
    ) as HTMLElement | null;
    if (el) el.scrollIntoView({ block: 'nearest' });
  }, [focusedRowIdx, billwiseMode, selectedSalesperson]);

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

  const groupedSpData = useMemo(() => {
    if (!selectedSalesperson) {
      return buildPerPartyGroupedLedger({ invoices: [] });
    }
    return buildPerPartyGroupedLedger({
      invoices: spDataset?.invoices || [],
      parties: spDataset?.parties || [],
      areas: spDataset?.areas || [],
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
      voucherScope,
      salespersonName: selectedSalesperson,
      billwiseOnly: billwiseMode,
    });
  }, [spDataset?.invoices, spDataset?.parties, spDataset?.areas, selectedSalesperson, fromDate, toDate, voucherScope, billwiseMode]);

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
    const cfg = groupedPartyMode
      ? buildPerPartyGroupedExportConfig({
          storeName: activeStore?.trade_name || activeStore?.name || INITIAL_MOCK_STORE.name,
          title: billwiseMode
            ? `Salesperson Billwise Balance — ${selectedSalesperson || 'All'}`
            : `Salesperson Ledger (Party-Grouped) — ${selectedSalesperson || 'All'}`,
          subtitle: `Period: ${fromDate || 'Opening'} to ${toDate || getTodayISO()} | Scope: ${voucherScope}`,
          filterSummary: `Salesperson: ${selectedSalesperson || 'Unassigned'}`,
          filename: `Salesperson_Grouped_${(selectedSalesperson || 'All').replace(/[^A-Za-z0-9_-]/g, '_')}_${getTodayISO()}`,
          data: groupedSpData,
        })
      : billwiseMode
        ? buildSalespersonBillwiseExportConfig()
        : buildSalespersonExportConfig();
    const res = await printLedgerOrReportTable(cfg);
    if (!res.ok) setExportMsg(res.error || 'Could not print salesperson ledger.');
  };

  const handleExportSalespersonPdf = () => {
    const cfg = groupedPartyMode
      ? buildPerPartyGroupedExportConfig({
          storeName: activeStore?.trade_name || activeStore?.name || INITIAL_MOCK_STORE.name,
          title: billwiseMode
            ? `Salesperson Billwise Balance — ${selectedSalesperson || 'All'}`
            : `Salesperson Ledger (Party-Grouped) — ${selectedSalesperson || 'All'}`,
          subtitle: `Period: ${fromDate || 'Opening'} to ${toDate || getTodayISO()} | Scope: ${voucherScope}`,
          filterSummary: `Salesperson: ${selectedSalesperson || 'Unassigned'}`,
          filename: `Salesperson_Grouped_${(selectedSalesperson || 'All').replace(/[^A-Za-z0-9_-]/g, '_')}_${getTodayISO()}`,
          data: groupedSpData,
        })
      : billwiseMode
        ? buildSalespersonBillwiseExportConfig()
        : buildSalespersonExportConfig();
    exportLedgerOrReportPdf(cfg);
    setExportMsg(
      groupedPartyMode
        ? `Downloaded Party-Grouped Salesperson PDF (${groupedSpData.groups.length} parties).`
        : billwiseMode
          ? `Downloaded Salesperson Billwise Balance PDF (${billwiseRows.length} pending bills).`
          : `Downloaded Salesperson Ledger PDF for ${selectedSalesperson}.`
    );
    setTimeout(() => setExportMsg(null), 3000);
  };

  return (
    <>
      <HighDensityLedgerShell
        tableScrollRef={tableScrollRef}
        band1Left={
          <>
            <div className="flex items-center gap-2 h-8">
              <span className="w-24 shrink-0 text-[14px] font-bold text-slate-700">Salesperson</span>
              <div className="flex-1 min-w-0 relative">
                <input
                  ref={spInputRef}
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
                  className="w-full h-8 px-2 bg-white border border-slate-300 rounded text-[16px] font-bold text-slate-900 mas-focus-ring"
                />
                {spPickerOpen &&
                  typeof document !== 'undefined' &&
                  createPortal(
                    <div
                      style={{ top: spMenuPos.top, left: spMenuPos.left, width: spMenuPos.width }}
                      className="fixed z-[90] bg-white border-2 border-slate-300 rounded-md shadow-2xl max-h-64 overflow-y-auto divide-y divide-slate-100"
                    >
                      {filteredSalespersonOptions.length === 0 ? (
                        <div className="p-3 text-[15px] text-center text-slate-500">No matching salesperson</div>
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
                            className={`w-full text-left px-3 py-2 flex items-center justify-between text-[16px] font-bold cursor-pointer ${
                              idx === spHighlightIdx
                                ? 'bg-blue-100 text-blue-950'
                                : opt.name === selectedSalesperson
                                  ? 'bg-blue-50 text-blue-800'
                                  : 'text-slate-900 hover:bg-blue-50'
                            }`}
                          >
                            <span>{opt.name}</span>
                            <span className="text-[13px] font-medium text-slate-500">
                              {opt.count} {opt.count === 1 ? 'bill' : 'bills'}
                            </span>
                          </button>
                        ))
                      )}
                    </div>,
                    document.body
                  )}
              </div>
            </div>
            <div className="flex items-center gap-2 h-8">
              <span className="w-24 shrink-0 text-[14px] font-bold text-slate-700">Parties</span>
              <div className="flex-1 min-w-0 h-8 px-2 bg-white/80 border border-amber-300 rounded flex items-center text-[15px] font-semibold text-slate-900 truncate">
                {spSummary.partyCount} Parties &bull; {spSummary.voucherCount} Bills
              </div>
            </div>
            <div className="flex items-center gap-2 h-8">
              <span className="w-24 shrink-0 text-[14px] font-bold text-slate-700">Scope</span>
              <div className="flex-1 min-w-0 h-8 px-2 bg-white/80 border border-amber-300 rounded flex items-center text-[15px] font-semibold text-slate-900 truncate">
                {voucherScope === 'ALL'
                  ? 'Tax Invoices + Estimate Memos'
                  : voucherScope === 'PAKKA_GST'
                    ? 'Tax Invoices Only'
                    : 'Estimate Memos Only'}
              </div>
            </div>
          </>
        }
        band1Middle={
          <>
            <div className="flex items-center gap-2 h-8">
              <span className="w-16 shrink-0 text-[14px] font-bold text-slate-700">Tax Bill</span>
              <div className="flex-1 min-w-0 h-8 px-2 bg-blue-100 border border-blue-300 rounded flex items-center text-[14px] font-mono font-bold text-blue-950 truncate">
                {formatINR(pendingSplit.taxInvoiceBilledPaise)}
              </div>
            </div>
            <div className="flex items-center gap-2 h-8">
              <span className="w-16 shrink-0 text-[14px] font-bold text-slate-700">Memo Bill</span>
              <div className="flex-1 min-w-0 h-8 px-2 bg-amber-200/70 border border-amber-400 rounded flex items-center text-[14px] font-mono font-bold text-amber-950 truncate">
                {formatINR(pendingSplit.estimateMemoBilledPaise)}
              </div>
            </div>
            <div className="flex items-center gap-2 h-8">
              <span className="w-16 shrink-0 text-[14px] font-bold text-slate-700">Staff</span>
              <div className="flex-1 min-w-0 h-8 px-2 bg-white/80 border border-amber-300 rounded flex items-center text-[14px] font-bold text-slate-900 truncate">
                {salespersonOptions.length} Active
              </div>
            </div>
          </>
        }
        summaryRows={[
          { label: 'Opening', value: formatINR(0) },
          { label: 'Debit (Sales)', value: formatINR(spSummary.totalSalesPaise) },
          {
            label: 'Credit (Paid)',
            value: formatINR(spSummary.totalCollectedPaise),
            toneClass: 'text-emerald-800',
          },
          {
            label: 'Closing (Due)',
            value: formatINR(spSummary.pendingBalancePaise),
            toneClass: 'text-amber-900',
          },
        ]}
        filterBar={
          <>
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-[14px] font-bold text-slate-800">From</span>
              <DateInputDDMMYY
                value={fromDate}
                onChange={(nextIso) => setFromDate(nextIso)}
                className="h-9 w-32 bg-white border border-slate-300 rounded mas-focus-ring"
              />
            </div>
            <div className="flex items-center gap-1.5 shrink-0">
              <span className="text-[14px] font-bold text-slate-800">To</span>
              <DateInputDDMMYY
                value={toDate}
                onChange={(nextIso) => setToDate(nextIso)}
                className="h-9 w-32 bg-white border border-slate-300 rounded mas-focus-ring"
              />
            </div>

            <div className="inline-flex rounded-md border border-slate-300 bg-white p-0.5 shrink-0">
              {([
                { id: 'ALL', label: 'All' },
                { id: 'PAKKA_GST', label: 'Tax Invoice' },
                { id: 'KACCHA_ESTIMATE', label: 'Estimate Memo' },
              ] as const).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setVoucherScope(opt.id)}
                  className={`h-8 px-2.5 rounded text-[14px] font-bold whitespace-nowrap cursor-pointer ${
                    voucherScope === opt.id
                      ? opt.id === 'PAKKA_GST'
                        ? 'bg-blue-600 text-white'
                        : opt.id === 'KACCHA_ESTIMATE'
                          ? 'bg-amber-600 text-white'
                          : 'bg-slate-900 text-white'
                      : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => void refetch()}
              className="h-9 px-3 bg-white hover:bg-slate-100 border border-slate-300 rounded-md text-[15px] font-bold text-slate-900 inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <RefreshCw className="w-4 h-4" />
              <span>OK</span>
            </button>

            <button
              type="button"
              onClick={() => setBillwiseMode((prev) => !prev)}
              className={`h-9 px-3 rounded-md border-2 text-[15px] font-bold whitespace-nowrap shrink-0 cursor-pointer ${
                billwiseMode
                  ? 'bg-indigo-600 text-white border-indigo-700'
                  : 'bg-white text-indigo-800 border-indigo-300 hover:bg-indigo-50'
              }`}
            >
              {billwiseMode ? '✓ Billwise Balance' : 'Billwise Balance'}
            </button>

            <button
              type="button"
              onClick={() => setGroupedPartyMode((prev) => !prev)}
              className={`h-9 px-3 rounded-md border-2 text-[15px] font-bold whitespace-nowrap shrink-0 cursor-pointer ${
                groupedPartyMode
                  ? 'bg-slate-900 text-white border-slate-950'
                  : 'bg-white text-slate-800 border-slate-300 hover:bg-slate-100'
              }`}
            >
              {groupedPartyMode ? '✓ Party-Grouped' : 'Party-Grouped'}
            </button>

            <button
              type="button"
              disabled={billwiseMode ? billwiseRows.length === 0 : spSummary.rows.length === 0}
              onClick={() => void handlePrintSalesperson()}
              className="h-9 px-3 bg-white hover:bg-slate-100 border border-slate-300 rounded-md text-[15px] font-bold text-slate-900 inline-flex items-center gap-1.5 disabled:opacity-45 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Printer className="w-4 h-4 text-blue-600" />
              <span>Print</span>
            </button>

            <button
              type="button"
              disabled={billwiseMode ? billwiseRows.length === 0 : spSummary.rows.length === 0}
              onClick={handleExportSalespersonPdf}
              className="h-9 px-3 bg-blue-600 hover:bg-blue-700 text-white rounded-md text-[15px] font-bold inline-flex items-center gap-1.5 disabled:opacity-45 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <Download className="w-4 h-4" />
              <span>PDF</span>
            </button>

            <button
              type="button"
              onClick={() => router.push('/')}
              className="ml-auto h-9 px-3 bg-slate-800 hover:bg-slate-900 text-white rounded-md text-[15px] font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <X className="w-4 h-4" />
              <span>Close</span>
            </button>
          </>
        }
        banner={
          <>
            {exportMsg && (
              <div className="px-3 py-1.5 border-b bg-blue-50 border-blue-200 text-blue-800 text-[14px] font-semibold">
                {exportMsg}
              </div>
            )}
            {fetchError && (
              <div className="px-3 py-1.5 border-b bg-red-50 border-red-200 text-red-700 text-[14px] font-semibold">
                {formatUserError(fetchError).message}
              </div>
            )}
          </>
        }
        selectedDeleteCount={selectedMemoIds.size}
        onDeleteSelected={() => setDeletePinOpen(true)}
        taxInvoiceTotalLabel="Tax Invoice Pending"
        taxInvoiceTotalPaise={pendingSplit.taxInvoicePendingPaise}
        estimateMemoTotalLabel="Estimate Memo Pending"
        estimateMemoTotalPaise={pendingSplit.estimateMemoPendingPaise}
      >
        {isLoading ? (
          <div className="p-4">
            <SkeletonLoader rows={8} variant="table" />
          </div>
        ) : groupedPartyMode ? (
          <PerPartyGroupedLedgerView
            data={groupedSpData}
            onOpenInvoice={(invId) => router.push(`/invoices?invoiceId=${encodeURIComponent(invId)}`)}
            selectedMemoIds={selectedMemoIds}
            onToggleMemo={(invId) => {
              setSelectedMemoIds((prev) => {
                const next = new Set(prev);
                if (next.has(invId)) next.delete(invId);
                else next.add(invId);
                return next;
              });
            }}
            onDeleteSelected={() => setDeletePinOpen(true)}
            emptyMessage={`No Tax Invoices or Estimate Memos matched for ${selectedSalesperson || 'this salesperson'}.`}
          />
        ) : billwiseMode ? (
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 z-10 bg-amber-200 border-b-2 border-amber-400 text-slate-900 text-[15px] font-bold">
              <tr>
                <th className="py-1.5 px-2 w-10 text-center">Chk</th>
                <th className="py-1.5 px-2.5 w-32">RefNo</th>
                <th className="py-1.5 px-2.5 w-24">RefDate</th>
                <th className="py-1.5 px-2.5 w-36">Type</th>
                <th className="py-1.5 px-2.5">Customer Name</th>
                <th className="py-1.5 px-2.5 w-32">Area</th>
                <th className="py-1.5 px-2.5 text-right w-32">Bill Amt (₹)</th>
                <th className="py-1.5 px-2.5 text-right w-32">Paid (₹)</th>
                <th className="py-1.5 px-2.5 text-right w-36">Pending Balance (₹)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-[16px] text-slate-900 tabular-nums">
              {billwiseRows.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-8 text-center text-[16px] font-semibold text-slate-500">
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
                      data-ledger-row-idx={rowIdx}
                      onClick={(e) => {
                        setFocusedRowIdx(rowIdx);
                        if (shouldIgnoreRowClick(e)) return;
                        router.push(`/?edit=${encodeURIComponent(row.invoiceId)}`);
                      }}
                      className={`font-semibold transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-rose-100'
                          : !row.isMemo
                            ? 'bg-blue-100/85 hover:bg-blue-100'
                            : 'bg-white hover:bg-amber-50/70'
                      } ${isFocused ? 'ring-2 ring-inset ring-slate-900' : ''}`}
                    >
                      <td className="py-1.5 px-2 text-center">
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
                          <span className="text-xs text-slate-300">—</span>
                        )}
                      </td>
                      <td className="py-1.5 px-2.5 font-mono font-bold">
                        <button
                          type="button"
                          onClick={() => router.push(`/invoices?invoiceId=${encodeURIComponent(row.invoiceId)}`)}
                          className="inline-flex items-center gap-1 text-blue-700 hover:underline cursor-pointer"
                        >
                          <span>{row.refNo}</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                      </td>
                      <td className="py-1.5 px-2.5 font-mono text-[15px] text-slate-700">{row.dateDDMMYY}</td>
                      <td className="py-1.5 px-2.5">
                        <span
                          className={`inline-block px-2 py-0.5 rounded text-xs font-bold ${
                            row.isMemo ? 'bg-amber-200 text-amber-950' : 'bg-blue-200 text-blue-950'
                          }`}
                        >
                          {row.isMemo ? 'Estimate Memo' : 'Tax Invoice'}
                        </span>
                      </td>
                      <td className="py-1.5 px-2.5">{row.partyName}</td>
                      <td className="py-1.5 px-2.5 text-[14px] text-slate-700">{row.areaName}</td>
                      <td className="py-1.5 px-2.5 text-right font-mono">{formatINR(row.billAmtPaise)}</td>
                      <td className="py-1.5 px-2.5 text-right font-mono text-emerald-800">{formatINR(row.paidPaise)}</td>
                      <td className="py-1.5 px-2.5 text-right font-mono font-extrabold text-amber-900">
                        {formatINR(row.pendingBalancePaise)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        ) : (
          <table className="w-full text-left border-collapse">
            <thead className="sticky top-0 z-10 bg-amber-200 border-b-2 border-amber-400 text-slate-900 text-[15px] font-bold">
              <tr>
                <th className="py-1.5 px-2 w-10 text-center">Chk</th>
                <th className="py-1.5 px-2.5 w-32">RefNo</th>
                <th className="py-1.5 px-2.5 w-24">RefDate</th>
                <th className="py-1.5 px-2.5 w-32">Type</th>
                <th className="py-1.5 px-2.5">Customer Name</th>
                <th className="py-1.5 px-2.5 w-32">Area</th>
                <th className="py-1.5 px-2.5 text-right w-32">DebitAmt (₹)</th>
                <th className="py-1.5 px-2.5 text-right w-32">CreditAmt (₹)</th>
                <th className="py-1.5 px-2.5 text-right w-32">Balance (₹)</th>
                <th className="py-1.5 px-2.5 text-center w-24">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-[16px] text-slate-900 tabular-nums">
              {spSummary.rows.length === 0 ? (
                <tr>
                  <td colSpan={10} className="py-8 text-center text-[16px] font-semibold text-slate-500">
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
                      data-ledger-row-idx={rowIdx}
                      onClick={(e) => {
                        setFocusedRowIdx(rowIdx);
                        if (shouldIgnoreRowClick(e)) return;
                        router.push(`/?edit=${encodeURIComponent(row.invoiceId)}`);
                      }}
                      className={`font-semibold transition-colors cursor-pointer ${
                        isSelected
                          ? 'bg-rose-100'
                          : isTaxRow
                            ? 'bg-blue-100/85 hover:bg-blue-100'
                            : 'bg-white hover:bg-amber-50/70'
                      } ${isFocused ? 'ring-2 ring-inset ring-slate-900' : ''}`}
                    >
                      <td className="py-1.5 px-2 text-center">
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
                          <span className="text-xs text-slate-300">—</span>
                        )}
                      </td>
                      <td className="py-1.5 px-2.5 font-mono font-bold">
                        <button
                          type="button"
                          onClick={() => router.push(`/invoices?invoiceId=${encodeURIComponent(row.invoiceId)}`)}
                          className="inline-flex items-center gap-1 text-blue-700 hover:underline cursor-pointer"
                        >
                          <span>{row.invoiceNumber}</span>
                          <ExternalLink className="w-3.5 h-3.5" />
                        </button>
                      </td>
                      <td className="py-1.5 px-2.5 font-mono text-[15px] text-slate-700">{row.invoiceDate}</td>
                      <td className="py-1.5 px-2.5">
                        <span
                          className={`px-2 py-0.5 rounded text-xs font-bold whitespace-nowrap ${
                            isTaxRow ? 'bg-blue-200 text-blue-950' : 'bg-amber-200 text-amber-950'
                          }`}
                        >
                          {isTaxRow ? 'Tax Invoice' : 'Estimate Memo'}
                        </span>
                      </td>
                      <td className="py-1.5 px-2.5 font-bold">
                        {row.partyId ? (
                          <button
                            type="button"
                            onClick={() =>
                              router.push(`/ledgers/customer?partyId=${encodeURIComponent(row.partyId)}`)
                            }
                            className="hover:text-blue-700 hover:underline text-left cursor-pointer"
                          >
                            {row.partyName}
                          </button>
                        ) : (
                          row.partyName
                        )}
                      </td>
                      <td className="py-1.5 px-2.5 text-[14px] text-slate-700">{row.areaName}</td>
                      <td className="py-1.5 px-2.5 text-right font-mono">{formatINR(row.totalPaise)}</td>
                      <td className="py-1.5 px-2.5 text-right font-mono text-emerald-800">
                        {row.paidAmountPaise > 0 ? formatINR(row.paidAmountPaise) : '—'}
                      </td>
                      <td
                        className={`py-1.5 px-2.5 text-right font-mono font-bold ${
                          row.balanceAmountPaise > 0 ? 'text-amber-800' : 'text-slate-600'
                        }`}
                      >
                        {formatINR(row.balanceAmountPaise)}
                      </td>
                      <td className="py-1.5 px-2.5 text-center">
                        <span
                          className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                            row.paymentStatus === 'PAID'
                              ? 'mas-pill-paid'
                              : row.paymentStatus === 'PARTIAL'
                                ? 'mas-pill-partial'
                                : 'bg-slate-200 text-slate-800'
                          }`}
                        >
                          {row.paymentStatus}
                        </span>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        )}
      </HighDensityLedgerShell>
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
          const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
          const idsToDelete = Array.from(selectedMemoIds).filter((id) => uuidRe.test(id));
          if (idsToDelete.length === 0) {
            throw new Error('No valid Estimate Memo IDs selected for deletion.');
          }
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
                p_reason: '',
                p_delete_pin_hash: deferredToServerBcrypt ? null : pinHash,
              });
              if (error) {
                console.error('[MAS Delete Error]', {
                  code: error.code,
                  message: error.message,
                  details: error.details,
                  hint: error.hint,
                  ids: idsToDelete,
                });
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
                reason: '',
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
    </>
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
