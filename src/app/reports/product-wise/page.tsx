'use client';

import React, { useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useMasterData } from '@/context/MasterDataContext';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import MultiSelectFilter, { MultiSelectOption } from '@/components/filters/MultiSelectFilter';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { getCachedServerInvoicesForOffline } from '@/lib/offline-store';
import {
  aggregateProductWiseReport,
  getMonthDateRange,
  type ProductReportInvoiceInput,
} from '@/lib/product-report-utils';
import {
  exportLedgerOrReportPdf,
  printLedgerOrReportTable,
  type LedgerReportExportConfig,
} from '@/lib/ledger-report-export';
import { formatINR } from '@/lib/money';
import { compareNatural } from '@/lib/natural-sort';
import { BarChart3, Printer, Download, RefreshCw, AlertTriangle } from 'lucide-react';

function ProductWiseReportWorkspace() {
  const { activeStore } = useTenantConfig();
  const { products } = useMasterData();
  const activeStoreId = activeStore?.id || '';
  const storeName = activeStore?.trade_name || activeStore?.name || 'MCODES ENTERPRISE';

  const now = new Date();
  const defaultMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const defaultRange = getMonthDateRange(defaultMonth)!;

  const [monthFilter, setMonthFilter] = useState<string>(defaultMonth);
  const [fromDate, setFromDate] = useState<string>(defaultRange.from);
  const [toDate, setToDate] = useState<string>(defaultRange.to);
  const [selectedTypes, setSelectedTypes] = useState<string[]>([]);
  const [voucherType, setVoucherType] = useState<'ALL' | 'PAKKA_GST' | 'KACCHA_ESTIMATE'>('ALL');
  const [feedback, setFeedback] = useState<string | null>(null);

  const handleMonthChange = (nextMonth: string) => {
    setMonthFilter(nextMonth);
    const range = getMonthDateRange(nextMonth);
    if (range) {
      setFromDate(range.from);
      setToDate(range.to);
    }
  };

  const { data: invoices = [], isLoading, refetch, error } = useQuery<ProductReportInvoiceInput[]>({
    queryKey: ['product-wise-report', activeStoreId, fromDate, toDate],
    enabled: Boolean(activeStoreId),
    queryFn: async () => {
      const isOnline = typeof navigator === 'undefined' ? true : navigator.onLine && isSupabaseConfigured();
      if (isOnline && supabase) {
        let q = supabase
          .from('invoices')
          .select(
            'id, invoice_number, invoice_date, invoice_type, status, voided_at, is_converted, invoice_items(product_id, variant_id, size_id, product_name, description, quantity_billed, quantity, total_item_paise, total_paise, taxable_value_paise, cgst_paise, sgst_paise, igst_paise)'
          )
          .eq('store_id', activeStoreId)
          .neq('status', 'CANCELLED')
          .neq('status', 'VOIDED')
          .or('is_converted.is.null,is_converted.eq.false')
          .order('invoice_date', { ascending: false })
          .limit(2000);
        if (fromDate) q = q.gte('invoice_date', fromDate);
        if (toDate) q = q.lte('invoice_date', toDate);
        const { data, error: qErr } = await q;
        if (!qErr && Array.isArray(data)) {
          return data as ProductReportInvoiceInput[];
        }
      }
      const cached = await getCachedServerInvoicesForOffline(activeStoreId);
      return (cached || []) as ProductReportInvoiceInput[];
    },
  });

  const productTypeOptions: MultiSelectOption[] = useMemo(() => {
    const seen = new Map<string, MultiSelectOption>();
    for (const p of products) {
      if (p.category_name) {
        const key = p.category_name.trim();
        if (key && !seen.has(`cat:${key.toLowerCase()}`)) {
          seen.set(`cat:${key.toLowerCase()}`, { value: key, label: key, sublabel: 'Category' });
        }
      }
      for (const v of p.variants || []) {
        const vt = String(v.variant_type || '').trim();
        if (vt && vt.toLowerCase() !== 'standard' && !seen.has(`vt:${vt.toLowerCase()}`)) {
          seen.set(`vt:${vt.toLowerCase()}`, { value: vt, label: vt, sublabel: 'Type' });
        }
      }
    }
    return Array.from(seen.values()).sort((a, b) => compareNatural(a.label, b.label));
  }, [products]);

  const report = useMemo(
    () =>
      aggregateProductWiseReport({
        invoices,
        products,
        fromDate,
        toDate,
        selectedProductTypes: selectedTypes,
        voucherTypeFilter: voucherType,
      }),
    [invoices, products, fromDate, toDate, selectedTypes, voucherType]
  );

  const buildExportConfig = (): LedgerReportExportConfig => {
    const typeLabel =
      selectedTypes.length > 0 ? selectedTypes.join(', ') : 'All Product Types & Categories';
    return {
      storeName,
      title: 'Product-Wise Sales Report',
      subtitle: `Period: ${fromDate || 'Start'} to ${toDate || 'Today'} | Mode: ${
        voucherType === 'PAKKA_GST'
          ? 'Tax Invoice Only'
          : voucherType === 'KACCHA_ESTIMATE'
            ? 'Estimate Memo Only'
            : 'Tax Invoice + Estimate Memo'
      }`,
      filterSummary: `Types/Categories: ${typeLabel}`,
      filename: `Product_Wise_Report_${fromDate}_${toDate}`,
      columns: [
        { label: 'Product Name', widthPct: 28, align: 'LEFT' },
        { label: 'Type / Variant', widthPct: 16, align: 'LEFT' },
        { label: 'Category', widthPct: 14, align: 'LEFT' },
        { label: 'Qty', widthPct: 10, align: 'RIGHT' },
        { label: 'Taxable Rs.', widthPct: 11, align: 'RIGHT' },
        { label: 'GST Rs.', widthPct: 9, align: 'RIGHT' },
        { label: 'Net Billed Rs.', widthPct: 12, align: 'RIGHT' },
      ],
      rows: report.rows.map((r) => [
        r.productName,
        r.variantLabel,
        r.categoryName,
        `${r.totalQty} ${r.uomCode}`,
        formatINR(r.taxableValuePaise),
        formatINR(r.gstTaxPaise),
        formatINR(r.netBilledPaise),
      ]),
      totalsRow: [
        `TOTAL (${report.rows.length} Items)`,
        '',
        '',
        String(report.totalQty),
        formatINR(report.totalTaxablePaise),
        formatINR(report.totalTaxPaise),
        formatINR(report.totalNetBilledPaise),
      ],
    };
  };

  const handlePrint = async () => {
    const res = await printLedgerOrReportTable(buildExportConfig());
    if (!res.ok) setFeedback(res.error || 'Could not print report.');
  };

  const handleExportPdf = () => {
    exportLedgerOrReportPdf(buildExportConfig());
    setFeedback('Downloaded Product-Wise Sales Report PDF.');
    setTimeout(() => setFeedback(null), 3000);
  };

  return (
    <div className="flex-1 flex flex-col min-h-0 bg-amber-50/50 text-[15px]">
      {/* Header */}
      <div className="bg-amber-100 border-b-2 border-amber-300 px-4 lg:px-6 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-xl bg-amber-200 border border-amber-400 flex items-center justify-center text-amber-950">
            <BarChart3 className="w-5 h-5" />
          </div>
          <div>
            <h1 className="text-[18px] font-bold text-slate-900">Product-Wise Sales Report</h1>
            <p className="text-[14px] text-slate-700 font-medium">
              Billed quantities, taxable value, GST &amp; net sales grouped by product and variant (excludes cancelled &amp; converted drafts)
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => void refetch()}
            className="h-9 px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] rounded-[6px] text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            type="button"
            onClick={() => void handlePrint()}
            disabled={report.rows.length === 0}
            className="h-9 px-3 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] disabled:opacity-45 rounded-[6px] text-xs font-semibold text-[#0F172A] inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Printer className="w-3.5 h-3.5" />
            <span>Print</span>
          </button>
          <button
            type="button"
            onClick={handleExportPdf}
            disabled={report.rows.length === 0}
            className="h-9 px-3 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-45 text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export PDF</span>
          </button>
        </div>
      </div>

      {/* Filters */}
      <div className="bg-amber-100/80 border-b-2 border-amber-300 px-4 lg:px-6 py-3 grid grid-cols-1 md:grid-cols-12 gap-3 shrink-0">
        <div className="md:col-span-2">
          <label className="block text-[11px] font-semibold uppercase text-[#475569] mb-1">Month (YYYY-MM)</label>
          <input
            type="month"
            value={monthFilter}
            onChange={(e) => handleMonthChange(e.target.value)}
            className="w-full h-[38px] px-2.5 bg-white border border-[#CBD5E1] rounded-[6px] text-xs font-mono text-[#0F172A] mas-focus-ring"
          />
        </div>
        <div className="md:col-span-2">
          <label className="block text-[11px] font-semibold uppercase text-[#475569] mb-1">From Date</label>
          <input
            type="date"
            value={fromDate}
            onChange={(e) => {
              setFromDate(e.target.value);
              setMonthFilter('');
            }}
            className="w-full h-[38px] px-2.5 bg-white border border-[#CBD5E1] rounded-[6px] text-xs font-mono text-[#0F172A] mas-focus-ring"
          />
        </div>
        <div className="md:col-span-2">
          <label className="block text-[11px] font-semibold uppercase text-[#475569] mb-1">To Date</label>
          <input
            type="date"
            value={toDate}
            onChange={(e) => {
              setToDate(e.target.value);
              setMonthFilter('');
            }}
            className="w-full h-[38px] px-2.5 bg-white border border-[#CBD5E1] rounded-[6px] text-xs font-mono text-[#0F172A] mas-focus-ring"
          />
        </div>
        <div className="md:col-span-2">
          <label className="block text-[11px] font-semibold uppercase text-[#475569] mb-1">Document Type</label>
          <select
            value={voucherType}
            onChange={(e) => setVoucherType(e.target.value as any)}
            className="w-full h-[38px] px-2.5 bg-white border border-[#CBD5E1] rounded-[6px] text-xs font-semibold text-[#0F172A] mas-focus-ring"
          >
            <option value="ALL">All (Tax + Memo)</option>
            <option value="PAKKA_GST">Tax Invoice Only</option>
            <option value="KACCHA_ESTIMATE">Estimate Memo Only</option>
          </select>
        </div>
        <div className="md:col-span-4">
          <label className="block text-[11px] font-semibold uppercase text-[#475569] mb-1">
            Product Type / Category Filter
          </label>
          <MultiSelectFilter
            label="Types"
            options={productTypeOptions}
            selectedValues={selectedTypes}
            onChange={setSelectedTypes}
            placeholder="Filter categories or variant types..."
            allLabel="All Product Types"
          />
        </div>
      </div>

      {(feedback || error) && (
        <div className="px-4 lg:px-6 py-2 bg-[#EFF6FF] border-b border-blue-200 text-xs font-semibold text-[#1D4ED8] flex items-center gap-2">
          {error && <AlertTriangle className="w-4 h-4 text-[#B91C1C]" />}
          <span>{error ? String((error as any)?.message || error) : feedback}</span>
        </div>
      )}

      {/* Summary Strip */}
      <div className="px-4 lg:px-6 py-2.5 bg-[#F8FAFC] border-b border-[#E2E8F0] grid grid-cols-2 sm:grid-cols-4 gap-3 shrink-0">
        <div className="bg-white border border-[#E2E8F0] rounded-[6px] px-3 py-2">
          <div className="text-[11px] font-semibold uppercase text-[#64748B]">Products Billed</div>
          <div className="text-base font-mono font-bold text-[#0F172A]">{report.rows.length}</div>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-[6px] px-3 py-2">
          <div className="text-[11px] font-semibold uppercase text-[#64748B]">Total Quantity</div>
          <div className="text-base font-mono font-bold tabular-nums text-[#0F172A]">{report.totalQty}</div>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-[6px] px-3 py-2">
          <div className="text-[11px] font-semibold uppercase text-[#64748B]">GST Collected</div>
          <div className="text-base font-mono font-bold tabular-nums text-[#2563EB]">
            {formatINR(report.totalTaxPaise)}
          </div>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-[6px] px-3 py-2">
          <div className="text-[11px] font-semibold uppercase text-[#64748B]">Net Billed Amount</div>
          <div className="text-base font-mono font-bold tabular-nums text-[#047857]">
            {formatINR(report.totalNetBilledPaise)}
          </div>
        </div>
      </div>

      {/* Table */}
      <div className="flex-1 min-h-0 overflow-auto bg-white">
        {report.rows.length === 0 ? (
          <div className="p-12 text-center text-sm text-[#64748B]">
            {isLoading ? 'Loading product sales data...' : 'No product sales matched the selected date range or filters.'}
          </div>
        ) : (
          <table className="w-full border-collapse text-left min-w-[900px]">
            <thead className="sticky top-0 z-10 bg-amber-200/70 border-b-2 border-amber-300 text-[15px] font-bold text-slate-900">
              <tr className="h-10">
                <th className="py-2 px-3 border-r border-[#E2E8F0]">Product</th>
                <th className="py-2 px-3 border-r border-[#E2E8F0]">Type / Size</th>
                <th className="py-2 px-3 border-r border-[#E2E8F0]">Category</th>
                <th className="py-2 px-3 border-r border-[#E2E8F0] text-right">Bills</th>
                <th className="py-2 px-3 border-r border-[#E2E8F0] text-right">Total Qty</th>
                <th className="py-2 px-3 border-r border-[#E2E8F0] text-right">Avg Rate</th>
                <th className="py-2 px-3 border-r border-[#E2E8F0] text-right">Taxable</th>
                <th className="py-2 px-3 border-r border-[#E2E8F0] text-right">GST Tax</th>
                <th className="py-2 px-3 text-right">Net Billed</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0] text-sm">
              {report.rows.map((r) => (
                <tr key={r.key} className="h-10 hover:bg-[#F8FAFC]">
                  <td className="px-3 font-semibold text-[#0F172A] border-r border-[#E2E8F0]">
                    {r.productName}
                  </td>
                  <td className="px-3 text-xs text-[#475569] border-r border-[#E2E8F0]">
                    {r.variantLabel}
                  </td>
                  <td className="px-3 text-xs text-[#64748B] border-r border-[#E2E8F0]">
                    {r.categoryName}
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums border-r border-[#E2E8F0]">
                    {r.billCount}
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums font-semibold border-r border-[#E2E8F0]">
                    {r.totalQty} <span className="text-[11px] font-normal text-[#64748B]">{r.uomCode}</span>
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums text-[#475569] border-r border-[#E2E8F0]">
                    {formatINR(r.avgRatePaise)}
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums border-r border-[#E2E8F0]">
                    {formatINR(r.taxableValuePaise)}
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums text-[#2563EB] border-r border-[#E2E8F0]">
                    {formatINR(r.gstTaxPaise)}
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums font-bold text-[#0F172A]">
                    {formatINR(r.netBilledPaise)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </div>
  );
}

export default function ProductWiseReportPage() {
  return (
    <ModuleErrorBoundary moduleName="Product-Wise Sales Report">
      <ProductWiseReportWorkspace />
    </ModuleErrorBoundary>
  );
}
