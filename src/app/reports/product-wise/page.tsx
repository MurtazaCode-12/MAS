'use client';

import React, { useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useMasterData } from '@/context/MasterDataContext';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import HighDensityLedgerShell from '@/components/ledgers/HighDensityLedgerShell';
import DateInputDDMMYY from '@/components/DateInputDDMMYY';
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
import { formatDateDDMMYY } from '@/lib/date-format';
import { shouldIgnoreRowClick } from '@/lib/row-click';
import { Search, Printer, Download, RefreshCw, AlertTriangle, X } from 'lucide-react';

interface ProductLedgerRow {
  key: string;
  productId: string;
  productName: string;
  itemName: string;
  itemCode: string;
  category: string;
  uomCode: string;
  currentStock: number;
  billCount: number;
  salesQty: number;
  returnQty: number;
  netQty: number;
  taxAmountPaise: number;
  memoAmountPaise: number;
  totalAmountPaise: number;
}

function ProductWiseReportWorkspace() {
  const router = useRouter();
  const { activeStore } = useTenantConfig();
  const { products } = useMasterData();
  const activeStoreId = activeStore?.id || '';
  const storeName = activeStore?.trade_name || activeStore?.name || 'MAS Enterprise';

  const now = new Date();
  const defaultMonth = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  const defaultRange = getMonthDateRange(defaultMonth)!;

  const [monthFilter, setMonthFilter] = useState<string>(defaultMonth);
  const [fromDate, setFromDate] = useState<string>(defaultRange.from);
  const [toDate, setToDate] = useState<string>(defaultRange.to);
  const [voucherType, setVoucherType] = useState<'ALL' | 'PAKKA_GST' | 'KACCHA_ESTIMATE'>('ALL');
  const [itemSearchQuery, setItemSearchQuery] = useState<string>('');
  const [showZeroSales, setShowZeroSales] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<string | null>(null);

  const handleMonthChange = (nextMonth: string) => {
    setMonthFilter(nextMonth);
    const range = getMonthDateRange(nextMonth);
    if (range) {
      setFromDate(range.from);
      setToDate(range.to);
    }
  };

  const {
    data: ledgerPayload,
    isLoading,
    refetch,
    error,
  } = useQuery<{
    rows: ProductLedgerRow[];
    taxTotalPaise: number;
    memoTotalPaise: number;
    totalQty: number;
    totalAmountPaise: number;
  }>({
    queryKey: ['product-wise-ledger', activeStoreId, fromDate, toDate, voucherType],
    enabled: Boolean(activeStoreId),
    queryFn: async () => {
      const isOnline =
        typeof navigator === 'undefined' ? true : navigator.onLine && isSupabaseConfigured();
      if (isOnline && supabase) {
        const { data, error: rpcErr } = await supabase.rpc('get_product_wise_ledger', {
          p_store_id: activeStoreId,
          p_from_date: fromDate || null,
          p_to_date: toDate || null,
          p_voucher_filter: voucherType,
          p_product_id: null,
          p_item_query: null,
        });
        if (!rpcErr && data && typeof data === 'object') {
          const rawRows = Array.isArray((data as any).rows) ? (data as any).rows : [];
          const mapped: ProductLedgerRow[] = rawRows.map((r: any, idx: number) => ({
            key: `${r.product_id || 'p'}::${r.size_id || r.item_name || idx}`,
            productId: String(r.product_id || ''),
            productName: String(r.product_name || 'Item'),
            itemName: String(r.item_name || ''),
            itemCode: String(r.item_code || ''),
            category: String(r.category || ''),
            uomCode: String(r.uom_code || 'PCS'),
            currentStock: Number(r.current_stock ?? 0) || 0,
            billCount: Number(r.bill_count ?? 0) || 0,
            salesQty: Number(r.sales_qty ?? 0) || 0,
            returnQty: Number(r.return_qty ?? 0) || 0,
            netQty: Number(r.net_qty ?? 0) || 0,
            taxAmountPaise: Number(r.tax_amount_paise ?? 0) || 0,
            memoAmountPaise: Number(r.memo_amount_paise ?? 0) || 0,
            totalAmountPaise: Number(r.total_amount_paise ?? 0) || 0,
          }));
          return {
            rows: mapped,
            taxTotalPaise: Number((data as any).tax_total_paise ?? 0) || 0,
            memoTotalPaise: Number((data as any).memo_total_paise ?? 0) || 0,
            totalQty: Number((data as any).total_qty ?? 0) || 0,
            totalAmountPaise: Number((data as any).total_amount_paise ?? 0) || 0,
          };
        }
      }

      // Offline fallback against IndexedDB
      const cached = await getCachedServerInvoicesForOffline(activeStoreId);
      const agg = aggregateProductWiseReport({
        invoices: (cached || []) as ProductReportInvoiceInput[],
        products,
        fromDate,
        toDate,
        voucherTypeFilter: voucherType,
        includeZeroSaleItems: true,
      });
      return {
        rows: agg.rows.map((r) => ({
          key: r.key,
          productId: r.productId,
          productName: r.productName,
          itemName: r.variantLabel,
          itemCode: '',
          category: r.categoryName,
          uomCode: r.uomCode,
          currentStock: Number(r.currentStock ?? 0) || 0,
          billCount: r.billCount,
          salesQty: r.salesQty,
          returnQty: r.returnQty,
          netQty: r.totalQty,
          taxAmountPaise: r.taxAmountPaise,
          memoAmountPaise: r.memoAmountPaise,
          totalAmountPaise: r.netBilledPaise,
        })),
        taxTotalPaise: agg.totalTaxAmountPaise,
        memoTotalPaise: agg.totalMemoAmountPaise,
        totalQty: agg.totalQty,
        totalAmountPaise: agg.totalNetBilledPaise,
      };
    },
  });

  const filteredRows = useMemo(() => {
    const base = ledgerPayload?.rows || [];
    const words = itemSearchQuery
      .trim()
      .toLowerCase()
      .split(/\s+/)
      .filter(Boolean);

    return base
      .filter((r) => {
        if (!showZeroSales && words.length === 0 && r.billCount === 0 && r.netQty === 0) {
          return false;
        }
        if (words.length === 0) return true;
        const hay = `${r.productName} ${r.itemName} ${r.itemCode} ${r.category}`.toLowerCase();
        return words.every((w) => hay.includes(w));
      })
      .sort((a, b) => {
        const pCmp = compareNatural(a.productName, b.productName);
        if (pCmp !== 0) return pCmp;
        return compareNatural(a.itemName, b.itemName);
      });
  }, [ledgerPayload?.rows, itemSearchQuery, showZeroSales]);

  const totals = useMemo(() => {
    let salesQty = 0;
    let returnQty = 0;
    let netQty = 0;
    let taxPaise = 0;
    let memoPaise = 0;
    let netPaise = 0;
    for (const r of filteredRows) {
      salesQty += r.salesQty;
      returnQty += r.returnQty;
      netQty += r.netQty;
      taxPaise += r.taxAmountPaise;
      memoPaise += r.memoAmountPaise;
      netPaise += r.totalAmountPaise;
    }
    return { salesQty, returnQty, netQty, taxPaise, memoPaise, netPaise };
  }, [filteredRows]);

  const buildExportConfig = (): LedgerReportExportConfig => ({
    storeName,
    title: 'Product-Wise Sales Ledger',
    subtitle: `Period: ${fromDate ? formatDateDDMMYY(fromDate) : 'Start'} to ${
      toDate ? formatDateDDMMYY(toDate) : 'Today'
    } | Mode: ${
      voucherType === 'PAKKA_GST'
        ? 'Tax Invoice Only'
        : voucherType === 'KACCHA_ESTIMATE'
        ? 'Estimate Memo Only'
        : 'All (Tax + Memo)'
    }`,
    filterSummary: itemSearchQuery.trim()
      ? `Search: "${itemSearchQuery.trim()}" | ${filteredRows.length} items`
      : `${filteredRows.length} items`,
    filename: `Product_Wise_Ledger_${fromDate || 'all'}_to_${toDate || 'all'}`,
    columns: [
      { label: 'Product', align: 'LEFT', widthPct: 22 },
      { label: 'Item', align: 'LEFT', widthPct: 18 },
      { label: 'Bills', align: 'RIGHT', widthPct: 6 },
      { label: 'Sales Qty', align: 'RIGHT', widthPct: 10 },
      { label: 'Returns', align: 'RIGHT', widthPct: 8 },
      { label: 'Net Qty', align: 'RIGHT', widthPct: 10 },
      { label: 'Tax Inv ₹', align: 'RIGHT', widthPct: 9 },
      { label: 'Memo ₹', align: 'RIGHT', widthPct: 8 },
      { label: 'Net Total ₹', align: 'RIGHT', widthPct: 9 },
    ],
    rows: filteredRows.map((r) => [
      r.productName,
      r.itemName || '—',
      String(r.billCount),
      `${r.salesQty} ${r.uomCode}`,
      r.returnQty > 0 ? `${r.returnQty} ${r.uomCode}` : '0',
      `${r.netQty} ${r.uomCode}`,
      formatINR(r.taxAmountPaise),
      formatINR(r.memoAmountPaise),
      formatINR(r.totalAmountPaise),
    ]),
    totalsRow: [
      'TOTAL',
      `${filteredRows.length} items`,
      '',
      String(totals.salesQty),
      String(totals.returnQty),
      String(totals.netQty),
      formatINR(totals.taxPaise),
      formatINR(totals.memoPaise),
      formatINR(totals.netPaise),
    ],
  });

  return (
    <div className="flex-1 min-h-0 flex flex-col bg-amber-50/40 text-slate-900 overflow-hidden select-none">
      <HighDensityLedgerShell
        banner={
          feedback || error ? (
            <div className="px-4 py-1.5 bg-amber-100 border-b border-amber-300 text-[13px] font-semibold text-slate-900 flex items-center gap-2">
              {error && <AlertTriangle className="w-4 h-4 text-red-700" />}
              <span>{error ? String((error as any)?.message || error) : feedback}</span>
            </div>
          ) : undefined
        }
        band1Left={
          <div className="flex flex-wrap items-center gap-2">
            <div className="relative w-64 sm:w-80">
              <Search className="w-4 h-4 text-slate-500 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={itemSearchQuery}
                onChange={(e) => setItemSearchQuery(e.target.value)}
                placeholder="Search Product, Item, Code..."
                className="w-full h-9 pl-8 pr-7 bg-white border-2 border-amber-300 rounded-md text-[15px] font-semibold text-slate-900 mas-focus-ring"
              />
              {itemSearchQuery && (
                <button
                  type="button"
                  onClick={() => setItemSearchQuery('')}
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
            <label className="inline-flex items-center gap-1.5 px-2.5 h-9 rounded-md border border-amber-300 bg-white text-[13px] font-bold text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={showZeroSales}
                onChange={(e) => setShowZeroSales(e.target.checked)}
                className="accent-amber-600 w-4 h-4"
              />
              <span>Show Zero-Sale Items</span>
            </label>
          </div>
        }
        band1Middle={
          <div className="flex items-center gap-2 text-[14px] font-semibold text-slate-800">
            <span className="font-bold text-slate-900 tabular-nums">
              {filteredRows.length} Items
            </span>
            <span className="text-slate-400">&bull;</span>
            <span className="font-mono font-bold text-slate-900 tabular-nums">
              Net Qty: {totals.netQty}
            </span>
            {totals.returnQty > 0 && (
              <span className="px-2 py-0.5 rounded bg-rose-100 border border-rose-300 text-rose-900 text-[12px] font-bold tabular-nums">
                Returns: {totals.returnQty}
              </span>
            )}
            <button
              type="button"
              onClick={() => void refetch()}
              className="h-8 w-8 bg-white hover:bg-amber-50 border border-amber-300 rounded-md text-slate-700 inline-flex items-center justify-center cursor-pointer"
              title="Refresh Ledger"
            >
              <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin text-amber-700' : ''}`} />
            </button>
          </div>
        }
        summaryRows={[
          { label: 'Sales Qty', value: String(totals.salesQty), toneClass: 'text-slate-900' },
          { label: 'Net Sold Qty', value: String(totals.netQty), toneClass: 'text-emerald-700' },
          { label: 'Net Amount', value: formatINR(totals.netPaise), toneClass: 'text-slate-950' },
        ]}
        filterBar={
          <div className="flex items-center gap-2 flex-nowrap overflow-x-auto w-full">
            <input
              type="month"
              value={monthFilter}
              onChange={(e) => handleMonthChange(e.target.value)}
              className="h-9 px-2.5 bg-white border border-slate-300 rounded-md text-[14px] font-mono font-semibold text-slate-900 mas-focus-ring shrink-0"
              aria-label="Quick Month Filter"
            />
            <div className="flex items-center gap-1 shrink-0">
              <span className="text-[14px] font-bold text-slate-800">From</span>
              <DateInputDDMMYY
                value={fromDate}
                onChange={(nextIso) => {
                  setFromDate(nextIso);
                  setMonthFilter('');
                }}
                className="h-9 w-32 bg-white border border-slate-300 rounded-md mas-focus-ring"
              />
            </div>
            <div className="flex items-center gap-1 shrink-0">
              <span className="text-[14px] font-bold text-slate-800">To</span>
              <DateInputDDMMYY
                value={toDate}
                onChange={(nextIso) => {
                  setToDate(nextIso);
                  setMonthFilter('');
                }}
                className="h-9 w-32 bg-white border border-slate-300 rounded-md mas-focus-ring"
              />
            </div>
            <div className="inline-flex rounded-md border border-slate-300 overflow-hidden text-[13px] font-bold bg-white shrink-0">
              {([
                { id: 'ALL', label: 'All' },
                { id: 'PAKKA_GST', label: 'Tax Invoice' },
                { id: 'KACCHA_ESTIMATE', label: 'Estimate Memo' },
              ] as const).map((opt) => (
                <button
                  key={opt.id}
                  type="button"
                  onClick={() => setVoucherType(opt.id)}
                  className={`h-9 px-2.5 border-r border-slate-300 last:border-r-0 cursor-pointer ${
                    voucherType === opt.id ? 'bg-slate-900 text-white' : 'text-slate-700 hover:bg-slate-100'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <button
              type="button"
              onClick={() => {
                if (filteredRows.length === 0) return;
                void printLedgerOrReportTable(buildExportConfig(), 'A4');
              }}
              disabled={filteredRows.length === 0}
              className="h-9 px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-[13px] font-bold text-slate-900 inline-flex items-center gap-1.5 disabled:opacity-45 cursor-pointer shrink-0"
            >
              <Printer className="w-4 h-4" />
              <span>Print</span>
            </button>
            <button
              type="button"
              onClick={() => {
                if (filteredRows.length === 0) return;
                exportLedgerOrReportPdf(buildExportConfig());
                setFeedback('✓ Exported Product-Wise Sales Ledger PDF.');
                setTimeout(() => setFeedback(null), 3000);
              }}
              disabled={filteredRows.length === 0}
              className="h-9 px-3 rounded-md bg-blue-600 hover:bg-blue-700 text-white text-[13px] font-bold inline-flex items-center gap-1.5 disabled:opacity-45 cursor-pointer shrink-0"
            >
              <Download className="w-4 h-4" />
              <span>PDF</span>
            </button>
            <button
              type="button"
              onClick={() => router.push('/')}
              className="ml-auto h-9 px-3 rounded-md border border-slate-300 bg-white hover:bg-slate-100 text-[13px] font-bold text-slate-800 cursor-pointer shrink-0"
            >
              Close
            </button>
          </div>
        }
        taxInvoiceTotalLabel="Tax Invoice Sales"
        taxInvoiceTotalPaise={totals.taxPaise}
        estimateMemoTotalLabel="Estimate Memo Sales"
        estimateMemoTotalPaise={totals.memoPaise}
      >
        {filteredRows.length === 0 ? (
          <div className="p-12 text-center text-[15px] text-slate-600 font-semibold">
            {isLoading
              ? 'Loading complete Product-Wise Ledger...'
              : 'No product sales matched the selected date range or filters.'}
          </div>
        ) : (
          <table className="w-full border-collapse text-left min-w-[960px]">
            <thead className="sticky top-0 z-10 bg-amber-200 border-b-2 border-amber-400 text-[15px] font-bold text-slate-900 select-none">
              <tr className="h-10">
                <th className="py-2 px-3 border-r border-amber-300">Product</th>
                <th className="py-2 px-3 border-r border-amber-300">Item</th>
                <th className="py-2 px-3 border-r border-amber-300">Category</th>
                <th className="py-2 px-3 border-r border-amber-300 text-right">Bills</th>
                <th className="py-2 px-3 border-r border-amber-300 text-right">Sales Qty</th>
                <th className="py-2 px-3 border-r border-amber-300 text-right">Returns</th>
                <th className="py-2 px-3 border-r border-amber-300 text-right">Net Sold</th>
                <th className="py-2 px-3 border-r border-amber-300 text-right">Tax Inv ₹</th>
                <th className="py-2 px-3 border-r border-amber-300 text-right">Memo ₹</th>
                <th className="py-2 px-3 text-right">Net Total ₹</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 text-[16px] text-slate-900">
              {filteredRows.map((r) => (
                <tr
                  key={r.key}
                  onClick={(e) => {
                    if (shouldIgnoreRowClick(e) || !r.productId) return;
                    router.push(`/products?open=${encodeURIComponent(r.productId)}`);
                  }}
                  className="h-11 hover:bg-amber-50 cursor-pointer transition-colors"
                >
                  <td className="px-3 font-bold text-slate-950 border-r border-slate-200">
                    {r.productName}
                  </td>
                  <td className="px-3 font-semibold text-blue-900 border-r border-slate-200">
                    {r.itemName || '—'}
                  </td>
                  <td className="px-3 text-[14px] text-slate-600 border-r border-slate-200">
                    {r.category || 'General'}
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums border-r border-slate-200">
                    {r.billCount}
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums border-r border-slate-200">
                    {r.salesQty} <span className="text-[12px] font-sans text-slate-500">{r.uomCode}</span>
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums text-rose-700 border-r border-slate-200">
                    {r.returnQty > 0 ? r.returnQty : '0'}
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums font-bold text-emerald-800 border-r border-slate-200">
                    {r.netQty} <span className="text-[12px] font-sans text-slate-500">{r.uomCode}</span>
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums text-blue-900 border-r border-slate-200">
                    {formatINR(r.taxAmountPaise)}
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums text-amber-900 border-r border-slate-200">
                    {formatINR(r.memoAmountPaise)}
                  </td>
                  <td className="px-3 text-right font-mono tabular-nums font-extrabold text-slate-950">
                    {formatINR(r.totalAmountPaise)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </HighDensityLedgerShell>
    </div>
  );
}

export default function ProductWiseReportPage() {
  return (
    <ModuleErrorBoundary moduleName="Product-Wise Sales Ledger">
      <ProductWiseReportWorkspace />
    </ModuleErrorBoundary>
  );
}
