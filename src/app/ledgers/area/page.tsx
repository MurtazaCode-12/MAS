'use client';

import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import {
  Download,
  ExternalLink,
  Printer,
  RefreshCw,
  X,
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR } from '@/lib/money';
import DateInputDDMMYY from '@/components/DateInputDDMMYY';
import { shouldIgnoreRowClick } from '@/lib/row-click';
import { formatUserError } from '@/lib/format-user-error';
import {
  cacheServerAreasForOffline,
  cacheServerInvoicesForOffline,
  cacheServerPaymentsForOffline,
  getOfflineLedgerDataset,
  isNetworkOfflineError,
  mergePendingOfflineInvoicesForLedger,
} from '@/lib/offline-store';
import {
  buildBillwiseBalanceRows,
  buildPerPartyGroupedLedger,
  computeAreaLedgerSummary,
  computeSeparateVoucherPendingTotals,
  isMemoVoucherType,
  resolvePartyAreaName,
  type LedgerInvoiceInput,
  type LedgerPartyInput,
  type LedgerPaymentInput,
} from '@/lib/ledger-utils';
import PerPartyGroupedLedgerView, {
  buildPerPartyGroupedExportConfig,
} from '@/components/ledgers/PerPartyGroupedLedgerView';
import HighDensityLedgerShell from '@/components/ledgers/HighDensityLedgerShell';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import SkeletonLoader from '@/components/ui/SkeletonLoader';
import MultiSelectFilter, { type MultiSelectOption } from '@/components/filters/MultiSelectFilter';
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

function AreaLedgerContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { activeStore } = useTenantConfig();
  const storeId = activeStore?.id || INITIAL_MOCK_STORE.id;

  const [selectedAreaKeys, setSelectedAreaKeys] = useState<string[]>(() => {
    const areaParam = searchParams.get('area');
    return areaParam ? [areaParam] : [];
  });
  const [exportMsg, setExportMsg] = useState<string | null>(null);
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');
  const [voucherScope, setVoucherScope] = useState<'ALL' | 'PAKKA_GST' | 'KACCHA_ESTIMATE'>('ALL');
  const [billwiseMode, setBillwiseMode] = useState(false);
  const [groupedPartyMode, setGroupedPartyMode] = useState(false);

  const {
    data: areaDataset,
    isLoading,
    error: fetchError,
    refetch,
  } = useQuery({
    queryKey: ['ledger-area-dataset', storeId],
    queryFn: async (): Promise<{
      areas: AreaRow[];
      parties: LedgerPartyInput[];
      invoices: LedgerInvoiceInput[];
      payments: LedgerPaymentInput[];
    }> => {
      const isOfflineNow = typeof navigator !== 'undefined' && !navigator.onLine;
      if (isOfflineNow || !isSupabaseConfigured() || !supabase) {
        const offlineDs = await getOfflineLedgerDataset(storeId);
        return {
          areas: offlineDs.areas,
          parties: offlineDs.parties as LedgerPartyInput[],
          invoices: offlineDs.invoices as LedgerInvoiceInput[],
          payments: offlineDs.payments as LedgerPaymentInput[],
        };
      }

      try {
        const [areasRes, partiesRes, invoicesRes, paymentsRes] = await Promise.all([
          supabase
            .from('areas')
            .select('id, store_id, code, name, is_active')
            .eq('store_id', storeId)
            .order('name', { ascending: true }),
          supabase
            .from('parties')
            .select('id, name, code, ac_code, phone, whatsapp_no, area_id, area_name, district_name, salesperson_id, salesperson_name, opening_balance_paise, current_balance_paise')
            .eq('store_id', storeId)
            .eq('is_active', true)
            .is('deleted_at', null)
            .order('name', { ascending: true }),
          supabase
            .from('invoices')
            .select('id, invoice_number, invoice_type, invoice_date, due_date, party_id, total_paise, paid_amount_paise, balance_amount_paise, payment_status, status, is_converted, converted_invoice_id, salesperson_id, salesperson_name, created_at, idempotency_key')
            .eq('store_id', storeId)
            .neq('status', 'VOIDED')
            .neq('status', 'CANCELLED')
            .or('is_converted.is.null,is_converted.eq.false')
            .order('invoice_date', { ascending: true }),
          supabase
            .from('bill_payments')
            .select('id, invoice_id, party_id, payment_number, payment_date, amount_paise, payment_mode, reference_number, notes, created_at')
            .eq('store_id', storeId),
        ]);

        if (areasRes.error) throw areasRes.error;
        if (partiesRes.error) throw partiesRes.error;
        if (invoicesRes.error) throw invoicesRes.error;
        if (paymentsRes.error) throw paymentsRes.error;

        const dbAreas = (areasRes.data || []) as AreaRow[];
        const dbInvoices = (invoicesRes.data || []) as LedgerInvoiceInput[];
        const dbPayments = (paymentsRes.data || []) as LedgerPaymentInput[];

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
        void cacheServerPaymentsForOffline(storeId, dbPayments);

        const mergedInvoices = (await mergePendingOfflineInvoicesForLedger(
          storeId,
          dbInvoices
        )) as LedgerInvoiceInput[];

        return {
          areas: dbAreas,
          parties: (partiesRes.data || []) as LedgerPartyInput[],
          invoices: mergedInvoices,
          payments: dbPayments,
        };
      } catch (err) {
        if (isNetworkOfflineError(err) || (typeof navigator !== 'undefined' && !navigator.onLine)) {
          const offlineDs = await getOfflineLedgerDataset(storeId);
          return {
            areas: offlineDs.areas,
            parties: offlineDs.parties as LedgerPartyInput[],
            invoices: offlineDs.invoices as LedgerInvoiceInput[],
            payments: offlineDs.payments as LedgerPaymentInput[],
          };
        }
        throw err;
      }
    },
    staleTime: 30_000,
  });

  const areaNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const a of areaDataset?.areas || []) {
      if (a.id && a.name) map.set(a.id, a.name);
    }
    return map;
  }, [areaDataset?.areas]);

  const areaOptions = useMemo(() => {
    const map = new Map<string, { key: string; areaId: string | null; name: string; count: number }>();
    for (const a of areaDataset?.areas || []) {
      const cleanName = a.name.trim();
      if (!cleanName) continue;
      map.set(cleanName.toLowerCase(), {
        key: `name:${cleanName}`,
        areaId: a.id,
        name: cleanName,
        count: 0,
      });
    }
    for (const p of areaDataset?.parties || []) {
      const resolvedName = resolvePartyAreaName(p, areaNameById);
      const norm = resolvedName.toLowerCase();
      const existing = map.get(norm);
      if (existing) {
        existing.count += 1;
        if (!existing.areaId && p.area_id) existing.areaId = p.area_id;
      } else {
        map.set(norm, {
          key: `name:${resolvedName}`,
          areaId: p.area_id || null,
          name: resolvedName,
          count: 1,
        });
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    );
  }, [areaDataset?.areas, areaDataset?.parties, areaNameById]);

  const areaMultiOptions: MultiSelectOption[] = useMemo(
    () =>
      areaOptions.map((o) => ({
        value: o.key,
        label: o.name,
        sublabel: `${o.count} ${o.count === 1 ? 'party' : 'parties'}`,
      })),
    [areaOptions]
  );

  const selectedAreaOptions = useMemo(() => {
    if (selectedAreaKeys.length === 0) return areaOptions;
    const set = new Set(selectedAreaKeys);
    return areaOptions.filter((o) => set.has(o.key));
  }, [areaOptions, selectedAreaKeys]);

  const scopedInvoices = useMemo(() => {
    const all = areaDataset?.invoices || [];
    if (voucherScope === 'ALL') return all;
    return all.filter((i) => {
      const normalizedType = isMemoVoucherType(i.invoice_type) ? 'KACCHA_ESTIMATE' : 'PAKKA_GST';
      return normalizedType === voucherScope;
    });
  }, [areaDataset?.invoices, voucherScope]);

  const areaSummary = useMemo(() => {
    const allParties = areaDataset?.parties || [];
    const seenPartyIds = new Set<string>();
    const combinedRows: Array<{
      partyId: string;
      partyName: string;
      areaName: string;
      phone: string;
      salespersonName: string;
      openingBalancePaise: number;
      totalBilledPaise: number;
      totalPaidPaise: number;
      netBalanceDuePaise: number;
    }> = [];

    for (const opt of selectedAreaOptions) {
      const s = computeAreaLedgerSummary({
        parties: allParties,
        invoices: scopedInvoices,
        payments: areaDataset?.payments || [],
        areaId: opt.areaId,
        areaName: opt.name,
        areaNameById,
        fromDate: fromDate || undefined,
        toDate: toDate || undefined,
      });
      for (const r of s.rows) {
        if (seenPartyIds.has(r.partyId)) continue;
        seenPartyIds.add(r.partyId);
        combinedRows.push({
          ...r,
          areaName: opt.name,
        });
      }
    }

    combinedRows.sort((a, b) => a.partyName.localeCompare(b.partyName, undefined, { sensitivity: 'base' }));

    return {
      totalParties: combinedRows.length,
      totalOpeningPaise: combinedRows.reduce((s, r) => s + r.openingBalancePaise, 0),
      totalBilledPaise: combinedRows.reduce((s, r) => s + r.totalBilledPaise, 0),
      totalPaidPaise: combinedRows.reduce((s, r) => s + r.totalPaidPaise, 0),
      totalNetBalanceDuePaise: combinedRows.reduce((s, r) => s + r.netBalanceDuePaise, 0),
      rows: combinedRows,
    };
  }, [selectedAreaOptions, areaDataset, scopedInvoices, areaNameById, fromDate, toDate]);

  const pendingSplit = useMemo(() => {
    const allowedPartyIds = new Set(areaSummary.rows.map((r) => r.partyId));
    return computeSeparateVoucherPendingTotals({
      invoices: areaDataset?.invoices || [],
      allowedPartyIds,
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
    });
  }, [areaDataset?.invoices, areaSummary.rows, fromDate, toDate]);

  const billwiseRows = useMemo(() => {
    const allowedPartyIds = new Set(areaSummary.rows.map((r) => r.partyId));
    return buildBillwiseBalanceRows({
      invoices: areaDataset?.invoices || [],
      parties: areaDataset?.parties || [],
      areas: areaDataset?.areas || [],
      allowedPartyIds,
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
      voucherScope,
    });
  }, [areaDataset?.invoices, areaDataset?.parties, areaDataset?.areas, areaSummary.rows, fromDate, toDate, voucherScope]);

  const groupedAreaData = useMemo(() => {
    const allowedPartyIds = new Set(areaSummary.rows.map((r) => r.partyId));
    return buildPerPartyGroupedLedger({
      invoices: areaDataset?.invoices || [],
      parties: areaDataset?.parties || [],
      areas: areaDataset?.areas || [],
      allowedPartyIds,
      fromDate: fromDate || undefined,
      toDate: toDate || undefined,
      voucherScope,
      billwiseOnly: billwiseMode,
    });
  }, [areaDataset?.invoices, areaDataset?.parties, areaDataset?.areas, areaSummary.rows, fromDate, toDate, voucherScope, billwiseMode]);

  const buildAreaExportConfig = (): LedgerReportExportConfig => {
    const areaFilterDesc =
      selectedAreaKeys.length === 0
        ? `All Areas (${areaOptions.length})`
        : selectedAreaOptions.map((a) => a.name).join(', ');
    return {
      storeName: activeStore?.trade_name || activeStore?.name || INITIAL_MOCK_STORE.name,
      title: 'Area-Based Ledger Report',
      subtitle: `Period: ${fromDate || 'Opening'} to ${toDate || getTodayISO()}`,
      filterSummary: `Areas: ${areaFilterDesc}`,
      filename: `Area_Ledger_${getTodayISO()}`,
      columns: [
        { label: 'Customer Name', widthPct: 26, align: 'LEFT' },
        { label: 'Area', widthPct: 14, align: 'LEFT' },
        { label: 'Salesperson', widthPct: 14, align: 'LEFT' },
        { label: 'Opening', widthPct: 11, align: 'RIGHT' },
        { label: 'Total Billed', widthPct: 11, align: 'RIGHT' },
        { label: 'Total Paid', widthPct: 11, align: 'RIGHT' },
        { label: 'Net Due', widthPct: 13, align: 'RIGHT' },
      ],
      rows: areaSummary.rows.map((r) => [
        r.partyName,
        r.areaName,
        r.salespersonName,
        `${formatINR(Math.abs(r.openingBalancePaise))} ${r.openingBalancePaise < 0 ? 'Cr' : 'Dr'}`,
        formatINR(r.totalBilledPaise),
        formatINR(r.totalPaidPaise),
        `${formatINR(Math.abs(r.netBalanceDuePaise))} ${r.netBalanceDuePaise < 0 ? 'Cr' : 'Dr'}`,
      ]),
      totalsRow: [
        `GRAND TOTAL (${areaSummary.totalParties} Parties)`,
        '',
        '',
        `${formatINR(Math.abs(areaSummary.totalOpeningPaise))} ${areaSummary.totalOpeningPaise < 0 ? 'Cr' : 'Dr'}`,
        formatINR(areaSummary.totalBilledPaise),
        formatINR(areaSummary.totalPaidPaise),
        `${formatINR(Math.abs(areaSummary.totalNetBalanceDuePaise))} ${areaSummary.totalNetBalanceDuePaise < 0 ? 'Cr' : 'Dr'}`,
      ],
    };
  };

  const buildAreaBillwiseExportConfig = (): LedgerReportExportConfig => {
    const areaFilterDesc =
      selectedAreaKeys.length === 0
        ? `All Areas (${areaOptions.length})`
        : selectedAreaOptions.map((a) => a.name).join(', ');
    const totalBilled = billwiseRows.reduce((s, r) => s + r.billAmtPaise, 0);
    const totalPaid = billwiseRows.reduce((s, r) => s + r.paidPaise, 0);
    const totalPending = billwiseRows.reduce((s, r) => s + r.pendingBalancePaise, 0);
    return {
      storeName: activeStore?.trade_name || activeStore?.name || INITIAL_MOCK_STORE.name,
      title: 'Area Ledger — Billwise Balance',
      subtitle: `Pending Bills Only | Period: ${fromDate || 'Opening'} to ${toDate || getTodayISO()}`,
      filterSummary: `Areas: ${areaFilterDesc} | Tax Pending: ${formatINR(pendingSplit.taxInvoicePendingPaise)} | Memo Pending: ${formatINR(pendingSplit.estimateMemoPendingPaise)}`,
      filename: `Area_Billwise_Balance_${getTodayISO()}`,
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

  const handlePrintAreaLedger = async () => {
    const areaFilterDesc =
      selectedAreaKeys.length === 0
        ? `All Areas (${areaOptions.length})`
        : selectedAreaOptions.map((a) => a.name).join(', ');
    const cfg = groupedPartyMode
      ? buildPerPartyGroupedExportConfig({
          storeName: activeStore?.trade_name || activeStore?.name || INITIAL_MOCK_STORE.name,
          title: billwiseMode
            ? 'Area Billwise Balance (Party-Grouped)'
            : 'Area Ledger — Party-Grouped (Tax + Memo)',
          subtitle: `Period: ${fromDate || 'Opening'} to ${toDate || getTodayISO()} | Scope: ${voucherScope}`,
          filterSummary: `Areas: ${areaFilterDesc}`,
          filename: `Area_Grouped_Ledger_${getTodayISO()}`,
          data: groupedAreaData,
        })
      : billwiseMode
        ? buildAreaBillwiseExportConfig()
        : buildAreaExportConfig();
    const res = await printLedgerOrReportTable(cfg, 'A4');
    if (!res.ok) setExportMsg(res.error || 'Could not print area ledger.');
  };

  const handleExportAreaPdf = () => {
    const areaFilterDesc =
      selectedAreaKeys.length === 0
        ? `All Areas (${areaOptions.length})`
        : selectedAreaOptions.map((a) => a.name).join(', ');
    const cfg = groupedPartyMode
      ? buildPerPartyGroupedExportConfig({
          storeName: activeStore?.trade_name || activeStore?.name || INITIAL_MOCK_STORE.name,
          title: billwiseMode
            ? 'Area Billwise Balance (Party-Grouped)'
            : 'Area Ledger — Party-Grouped (Tax + Memo)',
          subtitle: `Period: ${fromDate || 'Opening'} to ${toDate || getTodayISO()} | Scope: ${voucherScope}`,
          filterSummary: `Areas: ${areaFilterDesc}`,
          filename: `Area_Grouped_Ledger_${getTodayISO()}`,
          data: groupedAreaData,
        })
      : billwiseMode
        ? buildAreaBillwiseExportConfig()
        : buildAreaExportConfig();
    exportLedgerOrReportPdf(cfg);
    setExportMsg(
      groupedPartyMode
        ? `Downloaded Area Party-Grouped PDF (${groupedAreaData.groups.length} parties).`
        : billwiseMode
          ? `Downloaded Area Billwise Balance PDF (${billwiseRows.length} pending bills).`
          : `Downloaded Area Ledger PDF (${areaSummary.totalParties} parties).`
    );
    setTimeout(() => setExportMsg(null), 3000);
  };

  return (
    <HighDensityLedgerShell
      band1Left={
        <>
          <div className="flex items-center gap-2 h-8">
            <span className="w-16 shrink-0 text-[14px] font-bold text-slate-700">Area</span>
            <div className="flex-1 min-w-0">
              <MultiSelectFilter
                compact
                hideChips
                label="Areas"
                allLabel={`All Areas (${areaOptions.length})`}
                options={areaMultiOptions}
                selectedValues={selectedAreaKeys}
                onChange={setSelectedAreaKeys}
                placeholder="Search area name..."
              />
            </div>
          </div>
          <div className="flex items-center gap-2 h-8">
            <span className="w-16 shrink-0 text-[14px] font-bold text-slate-700">Selected</span>
            <div className="flex-1 min-w-0 h-8 flex items-center gap-1 flex-nowrap overflow-x-auto">
              {selectedAreaKeys.length === 0 ? (
                <span className="text-[14px] font-semibold text-slate-600">
                  All {areaOptions.length} territories
                </span>
              ) : (
                <>
                  {selectedAreaOptions.map((a) => (
                    <span
                      key={a.key}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-blue-100 border border-blue-300 text-blue-900 text-[13px] font-bold shrink-0"
                    >
                      <span className="truncate max-w-[130px]">{a.name}</span>
                      <button
                        type="button"
                        onClick={() =>
                          setSelectedAreaKeys((prev) => prev.filter((k) => k !== a.key))
                        }
                        className="hover:text-rose-700 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    </span>
                  ))}
                  <button
                    type="button"
                    onClick={() => setSelectedAreaKeys([])}
                    className="text-[13px] font-bold text-rose-700 hover:underline shrink-0 ml-1 cursor-pointer"
                  >
                    Clear
                  </button>
                </>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2 h-8">
            <span className="w-16 shrink-0 text-[14px] font-bold text-slate-700">Parties</span>
            <div className="flex-1 min-w-0 h-8 px-2 bg-white/80 border border-amber-300 rounded flex items-center text-[15px] font-semibold text-slate-900 truncate">
              {areaSummary.totalParties} Parties in Scope
            </div>
          </div>
        </>
      }
      band1Middle={
        <>
          <div className="flex items-center gap-2 h-8">
            <span className="w-16 shrink-0 text-[14px] font-bold text-slate-700">Scope</span>
            <div className="flex-1 min-w-0 h-8 px-2 bg-white/80 border border-amber-300 rounded flex items-center text-[15px] font-bold text-slate-900 truncate">
              {voucherScope === 'ALL'
                ? 'All Vouchers'
                : voucherScope === 'PAKKA_GST'
                  ? 'Tax Invoices'
                  : 'Estimate Memos'}
            </div>
          </div>
          <div className="flex items-center gap-2 h-8">
            <span className="w-16 shrink-0 text-[14px] font-bold text-slate-700">Tax Due</span>
            <div className="flex-1 min-w-0 h-8 px-2 bg-blue-100 border border-blue-300 rounded flex items-center text-[14px] font-mono font-bold text-blue-950 truncate">
              {formatINR(pendingSplit.taxInvoicePendingPaise)}
            </div>
          </div>
          <div className="flex items-center gap-2 h-8">
            <span className="w-16 shrink-0 text-[14px] font-bold text-slate-700">Memo Due</span>
            <div className="flex-1 min-w-0 h-8 px-2 bg-amber-200/70 border border-amber-400 rounded flex items-center text-[14px] font-mono font-bold text-amber-950 truncate">
              {formatINR(pendingSplit.estimateMemoPendingPaise)}
            </div>
          </div>
        </>
      }
      summaryRows={[
        {
          label: 'Opening',
          value: `${formatINR(Math.abs(areaSummary.totalOpeningPaise))} ${areaSummary.totalOpeningPaise < 0 ? 'Cr' : 'Dr'}`,
        },
        { label: 'Debit', value: formatINR(areaSummary.totalBilledPaise) },
        {
          label: 'Credit',
          value: formatINR(areaSummary.totalPaidPaise),
          toneClass: 'text-emerald-800',
        },
        {
          label: 'Closing',
          value: `${formatINR(Math.abs(areaSummary.totalNetBalanceDuePaise))} ${areaSummary.totalNetBalanceDuePaise < 0 ? 'Cr' : 'Dr'}`,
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
            disabled={billwiseMode ? billwiseRows.length === 0 : areaSummary.rows.length === 0}
            onClick={() => void handlePrintAreaLedger()}
            className="h-9 px-3 bg-white hover:bg-slate-100 border border-slate-300 rounded-md text-[15px] font-bold text-slate-900 inline-flex items-center gap-1.5 disabled:opacity-45 whitespace-nowrap shrink-0 cursor-pointer"
          >
            <Printer className="w-4 h-4 text-blue-600" />
            <span>Print</span>
          </button>

          <button
            type="button"
            disabled={billwiseMode ? billwiseRows.length === 0 : areaSummary.rows.length === 0}
            onClick={handleExportAreaPdf}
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
      deleteShortcutHint="Click any party row to open itemized Customer Ledger"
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
          data={groupedAreaData}
          onOpenInvoice={(invId) => router.push(`/invoices?invoiceId=${encodeURIComponent(invId)}`)}
          emptyMessage="No Tax Invoices or Estimate Memos matched your area filter."
        />
      ) : billwiseMode ? (
        <table className="w-full text-left border-collapse">
          <thead className="sticky top-0 z-10 bg-amber-200 border-b-2 border-amber-400 text-slate-900 text-[15px] font-bold">
            <tr>
              <th className="py-1.5 px-2.5 w-32">RefNo</th>
              <th className="py-1.5 px-2.5 w-24">RefDate</th>
              <th className="py-1.5 px-2.5 w-36">Type</th>
              <th className="py-1.5 px-2.5">Customer</th>
              <th className="py-1.5 px-2.5 w-36">Area</th>
              <th className="py-1.5 px-2.5 text-right w-32">Bill Amt (₹)</th>
              <th className="py-1.5 px-2.5 text-right w-36">Paid (₹)</th>
              <th className="py-1.5 px-2.5 text-right w-36">Pending Balance (₹)</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 text-[16px] text-slate-900 tabular-nums">
            {billwiseRows.length === 0 ? (
              <tr>
                <td colSpan={8} className="py-8 text-center text-[16px] font-semibold text-slate-500">
                  No pending Tax Invoices or Estimate Memos matched your area filter.
                </td>
              </tr>
            ) : (
              billwiseRows.map((row) => (
                <tr
                  key={row.invoiceId}
                  onClick={(e) => {
                    if (shouldIgnoreRowClick(e)) return;
                    router.push(`/?edit=${encodeURIComponent(row.invoiceId)}`);
                  }}
                  className={`font-semibold transition-colors cursor-pointer ${
                    !row.isMemo ? 'bg-blue-100/85 hover:bg-blue-100' : 'bg-white hover:bg-amber-50/70'
                  }`}
                >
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
              ))
            )}
          </tbody>
        </table>
      ) : (
        <table className="w-full text-left border-collapse">
          <thead className="sticky top-0 z-10 bg-amber-200 border-b-2 border-amber-400 text-slate-900 text-[15px] font-bold">
            <tr>
              <th className="py-1.5 px-2.5 w-12 text-center">#</th>
              <th className="py-1.5 px-2.5">Customer / Company Name</th>
              <th className="py-1.5 px-2.5 w-36">Area</th>
              <th className="py-1.5 px-2.5 w-32">Mobile</th>
              <th className="py-1.5 px-2.5 w-32">Salesperson</th>
              <th className="py-1.5 px-2.5 text-right w-32">Opening</th>
              <th className="py-1.5 px-2.5 text-right w-32">Total Billed</th>
              <th className="py-1.5 px-2.5 text-right w-32">Total Paid</th>
              <th className="py-1.5 px-2.5 text-right w-36">Net Balance Due</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 text-[16px] text-slate-900 tabular-nums">
            {areaSummary.rows.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-8 text-center text-[16px] font-semibold text-slate-500">
                  No parties matched the selected area(s).
                </td>
              </tr>
            ) : (
              areaSummary.rows.map((row, idx) => (
                <tr
                  key={row.partyId}
                  onClick={() => router.push(`/ledgers/customer?partyId=${encodeURIComponent(row.partyId)}`)}
                  className="hover:bg-amber-50/70 cursor-pointer font-semibold"
                >
                  <td className="py-1.5 px-2.5 text-center font-mono text-[14px] text-slate-500">{idx + 1}</td>
                  <td className="py-1.5 px-2.5 font-bold text-blue-700 hover:underline">{row.partyName}</td>
                  <td className="py-1.5 px-2.5 text-[15px] text-slate-700">{row.areaName}</td>
                  <td className="py-1.5 px-2.5 font-mono text-[15px] text-slate-700">{row.phone || '—'}</td>
                  <td className="py-1.5 px-2.5 text-[15px] text-slate-700">{row.salespersonName}</td>
                  <td className="py-1.5 px-2.5 text-right font-mono text-[15px] text-slate-700">
                    {formatINR(Math.abs(row.openingBalancePaise))} {row.openingBalancePaise < 0 ? 'Cr' : 'Dr'}
                  </td>
                  <td className="py-1.5 px-2.5 text-right font-mono">{formatINR(row.totalBilledPaise)}</td>
                  <td className="py-1.5 px-2.5 text-right font-mono text-emerald-800">{formatINR(row.totalPaidPaise)}</td>
                  <td
                    className={`py-1.5 px-2.5 text-right font-mono font-bold ${
                      row.netBalanceDuePaise > 0
                        ? 'text-amber-800'
                        : row.netBalanceDuePaise < 0
                          ? 'text-emerald-800'
                          : 'text-slate-600'
                    }`}
                  >
                    {formatINR(Math.abs(row.netBalanceDuePaise))} {row.netBalanceDuePaise < 0 ? 'Cr' : 'Dr'}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      )}
    </HighDensityLedgerShell>
  );
}

export default function AreaLedgerPage() {
  return (
    <ModuleErrorBoundary moduleName="Area Ledger">
      <Suspense fallback={<div className="p-6 text-sm text-[#64748B]">Loading Area Ledger...</div>}>
        <AreaLedgerContent />
      </Suspense>
    </ModuleErrorBoundary>
  );
}
