'use client';

import React, { Suspense, useEffect, useMemo, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import {
  Calendar,
  Download,
  ExternalLink,
  Printer,
  RefreshCw,
  UserCheck,
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useStaffRole } from '@/context/StaffRoleContext';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR } from '@/lib/money';
import { formatUserError } from '@/lib/format-user-error';
import {
  cacheServerAreasForOffline,
  cacheServerInvoicesForOffline,
  getOfflineLedgerDataset,
  isNetworkOfflineError,
  mergePendingOfflineInvoicesForLedger,
} from '@/lib/offline-store';
import {
  computeSalespersonLedgerSummary,
  isEffectiveLedgerVoucher,
  resolveInvoiceSalespersonName,
  type LedgerInvoiceInput,
  type LedgerPartyInput,
} from '@/lib/ledger-utils';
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
  const { activeStore } = useTenantConfig();
  const { staffMembers } = useStaffRole();
  const storeId = activeStore?.id || INITIAL_MOCK_STORE.id;

  const [selectedSalesperson, setSelectedSalesperson] = useState<string>(
    () => searchParams.get('salesperson') || ''
  );
  const [voucherScope, setVoucherScope] = useState<'ALL' | 'PAKKA_GST' | 'KACCHA_ESTIMATE'>('ALL');
  const [fromDate, setFromDate] = useState<string>('');
  const [toDate, setToDate] = useState<string>('');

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

  const handlePrintSalesperson = async () => {
    const res = await printLedgerOrReportTable(buildSalespersonExportConfig());
    if (!res.ok) setExportMsg(res.error || 'Could not print salesperson ledger.');
  };

  const handleExportSalespersonPdf = () => {
    exportLedgerOrReportPdf(buildSalespersonExportConfig());
    setExportMsg(`Downloaded Salesperson Ledger PDF for ${selectedSalesperson}.`);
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
            disabled={spSummary.rows.length === 0}
            onClick={() => void handlePrintSalesperson()}
            className="h-10 px-3.5 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] rounded-[6px] text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 disabled:opacity-45 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5 text-[#2563EB]" />
            <span>Print</span>
          </button>
          <button
            type="button"
            disabled={spSummary.rows.length === 0}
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
      <div className="bg-white border border-[#E2E8F0] rounded-[8px] p-3.5 grid grid-cols-1 md:grid-cols-12 gap-3 items-end">
        <div className="md:col-span-4 space-y-1">
          <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Select Salesperson ({salespersonOptions.length})
          </label>
          <select
            value={selectedSalesperson}
            onChange={(e) => setSelectedSalesperson(e.target.value)}
            className="w-full h-[42px] px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-sm font-semibold text-[#0F172A] mas-focus-ring cursor-pointer"
          >
            <option value="">Select Salesperson...</option>
            {salespersonOptions.map((opt) => (
              <option key={opt.name} value={opt.name}>
                {opt.name} ({opt.count} {opt.count === 1 ? 'bill' : 'bills'})
              </option>
            ))}
          </select>
        </div>

        <div className="md:col-span-2 space-y-1">
          <label className="block text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">
            Voucher Scope
          </label>
          <select
            value={voucherScope}
            onChange={(e) => setVoucherScope(e.target.value as any)}
            className="w-full h-[42px] px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-sm font-medium text-[#0F172A] mas-focus-ring cursor-pointer"
          >
            <option value="ALL">All Bills</option>
            <option value="PAKKA_GST">Tax Invoices Only</option>
            <option value="KACCHA_ESTIMATE">Estimate Memos Only</option>
          </select>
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
        </div>
      </div>

      {/* 4 KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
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
      </div>

      {/* Vouchers Table */}
      <div className="bg-white border border-[#E2E8F0] rounded-[8px] overflow-hidden">
        {isLoading ? (
          <div className="p-4">
            <SkeletonLoader rows={6} variant="table" />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[11px] font-semibold uppercase tracking-wider text-[#475569]">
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
                    <td colSpan={9} className="py-8 text-center text-sm text-[#64748B]">
                      No bills matched {selectedSalesperson || 'this salesperson'} in the selected period.
                    </td>
                  </tr>
                ) : (
                  spSummary.rows.map((row) => (
                    <tr key={row.invoiceId} className="hover:bg-[#F8FAFC] transition-colors">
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
                  ))
                )}

                {spSummary.rows.length > 0 && (
                  <tr className="bg-[#F8FAFC] border-t-2 border-[#E2E8F0] font-bold">
                    <td colSpan={5} className="py-2.5 px-3 text-right text-xs uppercase tracking-wider text-[#475569]">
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
