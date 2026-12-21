'use client';

import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import {
  Calendar,
  Download,
  ExternalLink,
  MapPin,
  Printer,
  RefreshCw,
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR } from '@/lib/money';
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
  computeAreaLedgerSummary,
  computeSeparateVoucherPendingTotals,
  isMemoVoucherType,
  resolvePartyAreaName,
  type LedgerInvoiceInput,
  type LedgerPartyInput,
  type LedgerPaymentInput,
} from '@/lib/ledger-utils';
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
    const cfg = billwiseMode ? buildAreaBillwiseExportConfig() : buildAreaExportConfig();
    const res = await printLedgerOrReportTable(cfg, 'A4');
    if (!res.ok) setExportMsg(res.error || 'Could not print area ledger.');
  };

  const handleExportAreaPdf = () => {
    const cfg = billwiseMode ? buildAreaBillwiseExportConfig() : buildAreaExportConfig();
    exportLedgerOrReportPdf(cfg);
    setExportMsg(
      billwiseMode
        ? `Downloaded Area Billwise Balance PDF (${billwiseRows.length} pending bills).`
        : `Downloaded Area Ledger PDF (${areaSummary.totalParties} parties).`
    );
    setTimeout(() => setExportMsg(null), 3000);
  };

  return (
    <div className="w-full min-h-[calc(100vh-56px)] bg-[#F8FAFC] text-[#0F172A] px-4 lg:px-6 py-4 space-y-4">
      {/* Header */}
      <div className="bg-white border border-[#E2E8F0] rounded-[8px] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-[6px] bg-[#EFF6FF] border border-blue-200 flex items-center justify-center shrink-0">
            <MapPin className="w-5 h-5 text-[#2563EB]" />
          </div>
          <div className="min-w-0">
            <h1 className="text-[18px] font-bold text-[#0F172A] tracking-tight truncate">
              Area Ledger
            </h1>
            <p className="text-[12px] text-[#64748B]">
              Territory-wise Party Balances, Period Billing &amp; Collections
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
            disabled={billwiseMode ? billwiseRows.length === 0 : areaSummary.rows.length === 0}
            onClick={() => void handlePrintAreaLedger()}
            className="h-10 px-3.5 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] rounded-[6px] text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 disabled:opacity-45 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5 text-[#2563EB]" />
            <span>Print</span>
          </button>
          <button
            type="button"
            disabled={billwiseMode ? billwiseRows.length === 0 : areaSummary.rows.length === 0}
            onClick={handleExportAreaPdf}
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
      <div className="bg-white border border-[#E2E8F0] rounded-[8px] p-3.5 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
        <div className="md:col-span-5 space-y-1">
          <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Select Areas ({areaOptions.length} Total)
          </label>
          <MultiSelectFilter
            label="Areas"
            allLabel="All Areas"
            options={areaMultiOptions}
            selectedValues={selectedAreaKeys}
            onChange={setSelectedAreaKeys}
            placeholder="Search area name..."
          />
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

        <div className="md:col-span-3 flex flex-wrap items-center gap-1.5">
          <Calendar className="w-3.5 h-3.5 text-[#64748B]" />
          <button
            type="button"
            onClick={() => {
              setFromDate('');
              setToDate('');
            }}
            className={`h-[42px] px-3 rounded-[6px] border text-xs font-semibold cursor-pointer ${
              !fromDate && !toDate
                ? 'bg-[#2563EB] text-white border-[#2563EB]'
                : 'bg-[#F8FAFC] text-[#475569] border-[#E2E8F0] hover:bg-[#F1F5F9]'
            }`}
          >
            All Dates
          </button>
          <button
            type="button"
            onClick={() => {
              setFromDate(getFyStartISO());
              setToDate(getTodayISO());
            }}
            className="h-[42px] px-3 rounded-[6px] border bg-[#F8FAFC] text-[#475569] border-[#E2E8F0] hover:bg-[#F1F5F9] text-xs font-semibold cursor-pointer"
          >
            This FY
          </button>
          <button
            type="button"
            onClick={() => setBillwiseMode((prev) => !prev)}
            className={`h-[42px] px-3.5 rounded-[6px] border-2 text-[13px] font-bold transition-colors cursor-pointer ${
              billwiseMode
                ? 'bg-indigo-600 text-white border-indigo-700 shadow-sm'
                : 'bg-white text-indigo-800 border-indigo-300 hover:bg-indigo-50'
            }`}
            title="Show only pending Tax Invoices and Estimate Memos with Balance Due > 0"
          >
            {billwiseMode ? '✓ Billwise Balance' : 'Billwise Balance'}
          </button>
          <div className="inline-flex rounded-[6px] border border-[#E2E8F0] bg-[#F8FAFC] p-0.5 ml-auto">
            {([
              { id: 'ALL', label: 'All' },
              { id: 'PAKKA_GST', label: 'Tax Invoices' },
              { id: 'KACCHA_ESTIMATE', label: 'Estimate Memos' },
            ] as const).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setVoucherScope(opt.id)}
                className={`h-[34px] px-2.5 rounded-[4px] text-xs font-semibold transition-colors cursor-pointer ${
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
      </div>

      {/* KPI Cards (incl. Separate Tax Invoice vs Estimate Memo Pending) */}
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
        <div className="bg-white border border-[#E2E8F0] rounded-[8px] px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Parties in Area
          </div>
          <div className="text-[18px] font-bold font-mono tabular-nums text-[#0F172A] mt-1">
            {areaSummary.totalParties}
          </div>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-[8px] px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Total Billed
          </div>
          <div className="text-[18px] font-bold font-mono tabular-nums text-[#0F172A] mt-1">
            {formatINR(areaSummary.totalBilledPaise)}
          </div>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-[8px] px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Total Paid
          </div>
          <div className="text-[18px] font-bold font-mono tabular-nums text-[#047857] mt-1">
            {formatINR(areaSummary.totalPaidPaise)}
          </div>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-[8px] px-4 py-3">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Area Balance Due
          </div>
          <div className="text-[18px] font-bold font-mono tabular-nums text-[#B45309] mt-1">
            {formatINR(Math.abs(areaSummary.totalNetBalanceDuePaise))}{' '}
            <span className="text-xs font-semibold">
              {areaSummary.totalNetBalanceDuePaise < 0 ? 'Cr' : 'Dr'}
            </span>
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

      {/* Parties Table OR Billwise Balance Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-[8px] overflow-hidden">
        {isLoading ? (
          <div className="p-4">
            <SkeletonLoader rows={6} variant="table" />
          </div>
        ) : billwiseMode ? (
          <div className="overflow-x-auto">
            <div className="px-3 py-2 bg-indigo-50 border-b border-indigo-200 text-[14px] font-semibold text-indigo-950">
              Area Billwise Balance — Pending Bills Only ({billwiseRows.length})
            </div>
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-amber-200/70 border-b-2 border-amber-300 text-[15px] font-bold text-slate-900">
                  <th className="py-2.5 px-3 w-36">RefNo</th>
                  <th className="py-2.5 px-3 w-28">Date</th>
                  <th className="py-2.5 px-3 w-36">Type</th>
                  <th className="py-2.5 px-3">Customer</th>
                  <th className="py-2.5 px-3 w-36">Area</th>
                  <th className="py-2.5 px-3 text-right w-36">Bill Amt (₹)</th>
                  <th className="py-2.5 px-3 text-right w-36">Paid (₹)</th>
                  <th className="py-2.5 px-3 text-right w-40">Pending Balance (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] text-[16px]">
                {billwiseRows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-8 text-center text-[16px] font-medium text-[#64748B]">
                      No pending Tax Invoices or Estimate Memos matched your area filter.
                    </td>
                  </tr>
                ) : (
                  billwiseRows.map((row) => (
                    <tr
                      key={row.invoiceId}
                      className={`font-semibold transition-colors ${
                        !row.isMemo ? 'bg-blue-100/70 hover:bg-blue-100' : 'bg-white hover:bg-amber-50/70'
                      }`}
                    >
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
                  ))
                )}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-amber-200/70 border-b-2 border-amber-300 text-[15px] font-bold text-slate-900">
                  <th className="py-2.5 px-3 w-12 text-center">#</th>
                  <th className="py-2.5 px-3">Customer / Company Name</th>
                  <th className="py-2.5 px-3 w-36">Area</th>
                  <th className="py-2.5 px-3 w-32">Mobile</th>
                  <th className="py-2.5 px-3 w-32">Salesperson</th>
                  <th className="py-2.5 px-3 text-right w-32">Opening</th>
                  <th className="py-2.5 px-3 text-right w-32">Total Billed</th>
                  <th className="py-2.5 px-3 text-right w-32">Total Paid</th>
                  <th className="py-2.5 px-3 text-right w-36">Net Balance Due</th>
                  <th className="py-2.5 px-3 text-right w-28">Ledger</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0] text-sm">
                {areaSummary.rows.length === 0 ? (
                  <tr>
                    <td colSpan={10} className="py-8 text-center text-sm text-[#64748B]">
                      No parties matched the selected area(s).
                    </td>
                  </tr>
                ) : (
                  areaSummary.rows.map((row, idx) => (
                    <tr
                      key={row.partyId}
                      onClick={() => router.push(`/ledgers/customer?partyId=${encodeURIComponent(row.partyId)}`)}
                      className="hover:bg-[#F8FAFC] cursor-pointer transition-colors"
                    >
                      <td className="py-2 px-3 text-center font-mono text-xs text-[#64748B]">
                        {idx + 1}
                      </td>
                      <td className="py-2 px-3 font-semibold text-[#0F172A]">
                        {row.partyName}
                      </td>
                      <td className="py-2 px-3 text-xs font-medium text-[#2563EB]">
                        {row.areaName}
                      </td>
                      <td className="py-2 px-3 font-mono text-xs text-[#475569]">
                        {row.phone || '—'}
                      </td>
                      <td className="py-2 px-3 text-xs text-[#475569]">
                        {row.salespersonName}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-xs text-[#475569]">
                        {formatINR(Math.abs(row.openingBalancePaise))}{' '}
                        {row.openingBalancePaise < 0 ? 'Cr' : 'Dr'}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-medium text-[#0F172A]">
                        {formatINR(row.totalBilledPaise)}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-[#047857]">
                        {formatINR(row.totalPaidPaise)}
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-mono tabular-nums font-bold ${
                          row.netBalanceDuePaise > 0
                            ? 'text-[#B45309]'
                            : row.netBalanceDuePaise < 0
                            ? 'text-[#047857]'
                            : 'text-[#64748B]'
                        }`}
                      >
                        {formatINR(Math.abs(row.netBalanceDuePaise))}{' '}
                        <span className="text-[11px] font-semibold">
                          {row.netBalanceDuePaise < 0 ? 'Cr' : 'Dr'}
                        </span>
                      </td>
                      <td className="py-2 px-3 text-right">
                        <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#2563EB]">
                          <span>Statement</span>
                          <ExternalLink className="w-3 h-3" />
                        </span>
                      </td>
                    </tr>
                  ))
                )}

                {areaSummary.rows.length > 0 && (
                  <tr className="bg-[#F8FAFC] border-t-2 border-[#E2E8F0] font-bold">
                    <td colSpan={5} className="py-2.5 px-3 text-right text-xs uppercase tracking-wider text-[#475569]">
                      Area Grand Totals ({areaSummary.totalParties} Parties)
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-xs text-[#475569]">
                      {formatINR(Math.abs(areaSummary.totalOpeningPaise))}{' '}
                      {areaSummary.totalOpeningPaise < 0 ? 'Cr' : 'Dr'}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#0F172A]">
                      {formatINR(areaSummary.totalBilledPaise)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#047857]">
                      {formatINR(areaSummary.totalPaidPaise)}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#B45309]">
                      {formatINR(Math.abs(areaSummary.totalNetBalanceDuePaise))}{' '}
                      {areaSummary.totalNetBalanceDuePaise < 0 ? 'Cr' : 'Dr'}
                    </td>
                    <td />
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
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
