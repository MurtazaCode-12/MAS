'use client';

import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import React, { useState, useEffect, useMemo } from 'react';
import { 
  PieChart, 
  TrendingUp, 
  DollarSign, 
  ArrowUpRight, 
  ArrowDownRight, 
  Printer, 
  Download, 
  Calendar,
  FileText,
  Package,
  Layers,
  Filter,
  CheckCircle2,
  Clock
} from 'lucide-react';
import { formatINR } from '@/lib/money';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { useStaffRole } from '@/context/StaffRoleContext';
import RestrictedAccessView from '@/components/layout/RestrictedAccessView';
import ActiveFilterChips, { FilterChipItem } from '@/components/ui/ActiveFilterChips';
import SkeletonLoader from '@/components/ui/SkeletonLoader';
import EmptyState from '@/components/ui/EmptyState';

interface SalesRow {
  period: string; // "2026-11-23" or "2026-11"
  billCount: number;
  taxInvoiceCount: number;
  estimateCount: number;
  subtotalPaise: number;
  discountPaise: number;
  freightTransportPaise: number;
  gstPaise: number;
  totalPaise: number;
  paidPaise: number;
  balancePaise: number;
}

interface ProductSalesRow {
  period: string;
  productId: string;
  productName: string;
  sizeName?: string;
  categoryName: string;
  hsnCode: string;
  qtySold: number;
  uom: string;
  taxablePaise: number;
  taxPaise: number;
  totalPaise: number;
}

const SAMPLE_HISTORICAL_INVOICES = [
  {
    invoice_date: '2026-11-23',
    invoice_type: 'PAKKA_GST',
    invoice_number: 'INV-20261123-0101',
    subtotal_paise: 440000,
    discount_paise: 0,
    freight_charges_paise: 25000,
    transport_charges_paise: 15000,
    taxable_value_paise: 440000,
    cgst_paise: 39600,
    sgst_paise: 39600,
    igst_paise: 0,
    total_paise: 559200,
    paid_amount_paise: 559200,
    balance_amount_paise: 0,
    items: [
      { product_name: 'ADJUSTABLE BRACKET', size_name: '11', category_name: 'Fittings & Valves', hsn_code: '8538', quantity_billed: 10, uom_code: 'PCS', taxable_value_paise: 440000, cgst_paise: 39600, sgst_paise: 39600, total_item_paise: 519200 },
    ],
  },
  {
    invoice_date: '2026-11-23',
    invoice_type: 'KACCHA_ESTIMATE',
    invoice_number: 'EST-20261123-0102',
    subtotal_paise: 820000,
    discount_paise: 20000,
    freight_charges_paise: 0,
    transport_charges_paise: 0,
    taxable_value_paise: 800000,
    cgst_paise: 0,
    sgst_paise: 0,
    igst_paise: 0,
    total_paise: 800000,
    paid_amount_paise: 0,
    balance_amount_paise: 800000,
    items: [
      { product_name: 'ANCHOR ROMA SWITCH', size_name: '1-WAY 6A', category_name: 'Switches & Sockets', hsn_code: '8536', quantity_billed: 80, uom_code: 'PCS', taxable_value_paise: 800000, cgst_paise: 0, sgst_paise: 0, total_item_paise: 800000 },
    ],
  },
  {
    invoice_date: '2026-11-22',
    invoice_type: 'PAKKA_GST',
    invoice_number: 'INV-20261122-0089',
    subtotal_paise: 1250000,
    discount_paise: 50000,
    freight_charges_paise: 50000,
    transport_charges_paise: 20000,
    taxable_value_paise: 1200000,
    cgst_paise: 108000,
    sgst_paise: 108000,
    igst_paise: 0,
    total_paise: 1486000,
    paid_amount_paise: 1486000,
    balance_amount_paise: 0,
    items: [
      { product_name: 'HAVELLS LED PANEL LIGHT', size_name: '12W SLIM ROUND', category_name: 'Lighting & Fixtures', hsn_code: '9405', quantity_billed: 25, uom_code: 'PCS', taxable_value_paise: 1200000, cgst_paise: 108000, sgst_paise: 108000, total_item_paise: 1416000 },
    ],
  },
  {
    invoice_date: '2026-10-15',
    invoice_type: 'PAKKA_GST',
    invoice_number: 'INV-20261015-0012',
    subtotal_paise: 2200000,
    discount_paise: 100000,
    freight_charges_paise: 60000,
    transport_charges_paise: 30000,
    taxable_value_paise: 2100000,
    cgst_paise: 189000,
    sgst_paise: 189000,
    igst_paise: 0,
    total_paise: 2568000,
    paid_amount_paise: 2568000,
    balance_amount_paise: 0,
    items: [
      { product_name: 'ADJUSTABLE BRACKET', size_name: '11', category_name: 'Fittings & Valves', hsn_code: '8538', quantity_billed: 50, uom_code: 'PCS', taxable_value_paise: 2100000, cgst_paise: 189000, sgst_paise: 189000, total_item_paise: 2478000 },
    ],
  },
  {
    invoice_date: '2026-10-18',
    invoice_type: 'KACCHA_ESTIMATE',
    invoice_number: 'EST-20261018-0045',
    subtotal_paise: 1500000,
    discount_paise: 0,
    freight_charges_paise: 0,
    transport_charges_paise: 0,
    taxable_value_paise: 1500000,
    cgst_paise: 0,
    sgst_paise: 0,
    igst_paise: 0,
    total_paise: 1500000,
    paid_amount_paise: 500000,
    balance_amount_paise: 1000000,
    items: [
      { product_name: 'ANCHOR ROMA SWITCH', size_name: '1-WAY 6A', category_name: 'Switches & Sockets', hsn_code: '8536', quantity_billed: 150, uom_code: 'PCS', taxable_value_paise: 1500000, cgst_paise: 0, sgst_paise: 0, total_item_paise: 1500000 },
    ],
  },
];

function ReportsPageContent() {
  const { hasPermission } = useStaffRole();

  const [reportType, setReportType] = useState<
    'DASHBOARD' | 'SALES_REPORT' | 'PRODUCT_REPORT' | 'PL' | 'BALANCE_SHEET' | 'CASH_FLOW'
  >('DASHBOARD');

  // Sales & Product Filter States
  const [granularity, setGranularity] = useState<'DAY' | 'MONTH'>('DAY');
  const [voucherTypeFilter, setVoucherTypeFilter] = useState<'ALL' | 'PAKKA_GST' | 'KACCHA_ESTIMATE'>('ALL');
  const [productCategoryFilter, setProductCategoryFilter] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [invoices, setInvoices] = useState<any[]>([]);
  const [isLoading, setIsLoading] = useState(false);

  useEffect(() => {
    async function fetchInvoices() {
      if (!isSupabaseConfigured() || !supabase) return;
      setIsLoading(true);
      try {
        const { data, error } = await supabase
          .from('invoices')
          .select('*, invoice_items(*)')
          .eq('store_id', INITIAL_MOCK_STORE.id)
          .neq('status', 'VOIDED')
          .order('invoice_date', { ascending: false });

        if (!error && data && data.length > 0) {
          const formatted = data.map((inv: any) => ({
            invoice_date: inv.invoice_date,
            invoice_type: inv.invoice_type,
            invoice_number: inv.invoice_number,
            subtotal_paise: Number(inv.subtotal_paise || 0),
            discount_paise: Number(inv.discount_paise || 0),
            freight_charges_paise: Number(inv.freight_charges_paise || 0),
            transport_charges_paise: Number(inv.transport_charges_paise || 0),
            taxable_value_paise: Number(inv.taxable_value_paise || 0),
            cgst_paise: Number(inv.cgst_paise || 0),
            sgst_paise: Number(inv.sgst_paise || 0),
            igst_paise: Number(inv.igst_paise || 0),
            total_paise: Number(inv.total_paise || 0),
            paid_amount_paise: Number(inv.paid_amount_paise || 0),
            balance_amount_paise: Number(inv.balance_amount_paise || 0),
            items: (inv.invoice_items || []).map((it: any) => ({
              product_name: it.product_name || 'Item',
              size_name: it.size_name || undefined,
              category_name: it.category_name || 'General',
              hsn_code: it.hsn_code || '8536',
              quantity_billed: Number(it.quantity_billed || 1),
              uom_code: it.uom_code || 'PCS',
              taxable_value_paise: Number(it.taxable_value_paise || 0),
              cgst_paise: Number(it.cgst_paise || 0),
              sgst_paise: Number(it.sgst_paise || 0),
              total_item_paise: Number(it.total_item_paise || 0),
            })),
          }));
          setInvoices(formatted);
        }
      } catch (e) {
        console.warn('Could not fetch invoices from Supabase, using local data:', e);
      } finally {
        setIsLoading(false);
      }
    }
    fetchInvoices();
  }, []);

  // Filtered Invoices
  const filteredInvoices = useMemo(() => {
    return invoices.filter((inv) => {
      if (voucherTypeFilter !== 'ALL' && inv.invoice_type !== voucherTypeFilter) {
        return false;
      }
      return true;
    });
  }, [invoices, voucherTypeFilter]);

  // Aggregate Sales (Day-wise / Month-wise)
  const salesRows: SalesRow[] = useMemo(() => {
    const map = new Map<string, SalesRow>();

    for (const inv of filteredInvoices) {
      const key = granularity === 'DAY' ? inv.invoice_date : inv.invoice_date.slice(0, 7);
      const existing = map.get(key) || {
        period: key,
        billCount: 0,
        taxInvoiceCount: 0,
        estimateCount: 0,
        subtotalPaise: 0,
        discountPaise: 0,
        freightTransportPaise: 0,
        gstPaise: 0,
        totalPaise: 0,
        paidPaise: 0,
        balancePaise: 0,
      };

      existing.billCount += 1;
      if (inv.invoice_type === 'PAKKA_GST') existing.taxInvoiceCount += 1;
      else existing.estimateCount += 1;

      existing.subtotalPaise += inv.subtotal_paise || 0;
      existing.discountPaise += inv.discount_paise || 0;
      existing.freightTransportPaise += (inv.freight_charges_paise || 0) + (inv.transport_charges_paise || 0);
      existing.gstPaise += (inv.cgst_paise || 0) + (inv.sgst_paise || 0) + (inv.igst_paise || 0);
      existing.totalPaise += inv.total_paise || 0;
      existing.paidPaise += inv.paid_amount_paise || 0;
      existing.balancePaise += inv.balance_amount_paise || 0;

      map.set(key, existing);
    }

    return Array.from(map.values()).sort((a, b) => b.period.localeCompare(a.period));
  }, [filteredInvoices, granularity]);

  // Aggregate Product Sales (Day-wise / Month-wise)
  const productRows: ProductSalesRow[] = useMemo(() => {
    const map = new Map<string, ProductSalesRow>();

    for (const inv of filteredInvoices) {
      const periodKey = granularity === 'DAY' ? inv.invoice_date : inv.invoice_date.slice(0, 7);

      for (const it of inv.items || []) {
        if (productCategoryFilter !== 'ALL' && it.category_name !== productCategoryFilter) {
          continue;
        }

        const fullName = it.size_name ? `${it.product_name} — ${it.size_name}` : it.product_name;
        if (searchQuery.trim() && !fullName.toLowerCase().includes(searchQuery.trim().toLowerCase())) {
          continue;
        }

        const aggKey = `${periodKey}__${fullName}`;
        const existing = map.get(aggKey) || {
          period: periodKey,
          productId: fullName,
          productName: it.product_name,
          sizeName: it.size_name,
          categoryName: it.category_name || 'General',
          hsnCode: it.hsn_code || '8536',
          qtySold: 0,
          uom: it.uom_code || 'PCS',
          taxablePaise: 0,
          taxPaise: 0,
          totalPaise: 0,
        };

        existing.qtySold += it.quantity_billed || 1;
        existing.taxablePaise += it.taxable_value_paise || 0;
        existing.taxPaise += (it.cgst_paise || 0) + (it.sgst_paise || 0);
        existing.totalPaise += it.total_item_paise || it.taxable_value_paise || 0;

        map.set(aggKey, existing);
      }
    }

    return Array.from(map.values()).sort((a, b) => b.period.localeCompare(a.period) || b.totalPaise - a.totalPaise);
  }, [filteredInvoices, granularity, productCategoryFilter, searchQuery]);

  // Overall Totals
  const overallSalesTotal = useMemo(() => {
    return salesRows.reduce(
      (acc, r) => ({
        billCount: acc.billCount + r.billCount,
        taxInvoiceCount: acc.taxInvoiceCount + r.taxInvoiceCount,
        estimateCount: acc.estimateCount + r.estimateCount,
        subtotalPaise: acc.subtotalPaise + r.subtotalPaise,
        discountPaise: acc.discountPaise + r.discountPaise,
        freightTransportPaise: acc.freightTransportPaise + r.freightTransportPaise,
        gstPaise: acc.gstPaise + r.gstPaise,
        totalPaise: acc.totalPaise + r.totalPaise,
        paidPaise: acc.paidPaise + r.paidPaise,
        balancePaise: acc.balancePaise + r.balancePaise,
      }),
      {
        billCount: 0,
        taxInvoiceCount: 0,
        estimateCount: 0,
        subtotalPaise: 0,
        discountPaise: 0,
        freightTransportPaise: 0,
        gstPaise: 0,
        totalPaise: 0,
        paidPaise: 0,
        balancePaise: 0,
      }
    );
  }, [salesRows]);

  if (!hasPermission('can_view_financial_reports')) {
    return <RestrictedAccessView title="Sales & Financial Reports" />;
  }

  return (
    <div className="flex-1 bg-slate-50 p-6 flex flex-col overflow-y-auto text-xs">
      {/* Header */}
      <div className="bg-white border border-slate-300 rounded-lg p-4 mb-4 shadow-flat-sm flex flex-wrap justify-between items-center gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <PieChart className="w-5 h-5 text-blue-600" />
            <h1 className="text-base font-bold text-slate-900">Financial Reporting & Analytics Engine</h1>
          </div>
          <p className="text-slate-500 mt-1">
            Sales & Product Reports (Day/Month wise), Profit & Loss, Balance Sheet, and Cash Flow liquidity statements.
          </p>
        </div>

        {/* Report Selector Tabs */}
        <div className="inline-flex rounded-md shadow-sm border border-slate-300 overflow-hidden flex-wrap">
          <button
            onClick={() => setReportType('DASHBOARD')}
            className={`px-3 py-1 font-semibold transition-colors ${
              reportType === 'DASHBOARD' ? 'bg-blue-600 text-white' : 'bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            KPI Dashboard
          </button>
          <button
            onClick={() => setReportType('SALES_REPORT')}
            className={`px-3 py-1 font-semibold transition-colors ${
              reportType === 'SALES_REPORT' ? 'bg-blue-600 text-white' : 'bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            Sales Report (Day & Month)
          </button>
          <button
            onClick={() => setReportType('PRODUCT_REPORT')}
            className={`px-3 py-1 font-semibold transition-colors ${
              reportType === 'PRODUCT_REPORT' ? 'bg-blue-600 text-white' : 'bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            Product Sales (Day & Month)
          </button>
          <button
            onClick={() => setReportType('PL')}
            className={`px-3 py-1 font-semibold transition-colors ${
              reportType === 'PL' ? 'bg-blue-600 text-white' : 'bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            Profit & Loss (P&L)
          </button>
          <button
            onClick={() => setReportType('BALANCE_SHEET')}
            className={`px-3 py-1 font-semibold transition-colors ${
              reportType === 'BALANCE_SHEET' ? 'bg-blue-600 text-white' : 'bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            Balance Sheet
          </button>
          <button
            onClick={() => setReportType('CASH_FLOW')}
            className={`px-3 py-1 font-semibold transition-colors ${
              reportType === 'CASH_FLOW' ? 'bg-blue-600 text-white' : 'bg-white text-slate-700 hover:bg-slate-100'
            }`}
          >
            Cash Flow Statement
          </button>
        </div>
      </div>

      {/* VIEW 1: Executive KPI Dashboard */}
      {reportType === 'DASHBOARD' && (
        <div className="space-y-4">
          {/* Top 4 KPI Metrics */}
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-300 p-4 rounded-lg shadow-flat-sm">
              <span className="text-[10px] text-slate-500 uppercase font-semibold">Monthly Gross Sales</span>
              <div className="font-mono font-bold text-lg text-slate-900 mt-1">₹ 28,45,000.00</div>
              <div className="flex items-center text-emerald-700 text-[11px] font-semibold mt-1">
                <ArrowUpRight className="w-3.5 h-3.5 mr-0.5" />
                <span>+14.2% vs last month</span>
              </div>
            </div>

            <div className="bg-white border border-slate-300 p-4 rounded-lg shadow-flat-sm">
              <span className="text-[10px] text-slate-500 uppercase font-semibold">Net Operating Profit</span>
              <div className="font-mono font-bold text-lg text-emerald-700 mt-1">₹ 6,18,400.00</div>
              <div className="flex items-center text-slate-500 text-[11px] font-medium mt-1">
                <span>21.7% Net Margin</span>
              </div>
            </div>

            <div className="bg-white border border-slate-300 p-4 rounded-lg shadow-flat-sm">
              <span className="text-[10px] text-slate-500 uppercase font-semibold">Liquid Cash & Bank Runway</span>
              <div className="font-mono font-bold text-lg text-blue-700 mt-1">₹ 1,29,80,000.00</div>
              <div className="flex items-center text-slate-500 text-[11px] font-medium mt-1">
                <span>7.4 Months Operational Runway</span>
              </div>
            </div>

            <div className="bg-white border border-slate-300 p-4 rounded-lg shadow-flat-sm">
              <span className="text-[10px] text-slate-500 uppercase font-semibold">Trade AR Outstanding Due</span>
              <div className="font-mono font-bold text-lg text-amber-700 mt-1">₹ 91,55,000.00</div>
              <div className="flex items-center text-amber-800 text-[11px] font-medium mt-1">
                <span>DSO: 28 Days (Healthy)</span>
              </div>
            </div>
          </div>

          {/* Revenue Breakdown & Expense Graphs */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="bg-white border border-slate-300 rounded-lg p-4 shadow-flat-sm">
              <h2 className="font-bold text-sm text-slate-800 mb-3">Revenue By Product Category (YTD)</h2>
              <div className="space-y-3 font-mono">
                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="font-sans text-slate-700">Lighting & LED Fixtures</span>
                    <span className="font-bold">₹ 1,12,00,000 (48%)</span>
                  </div>
                  <div className="w-full bg-slate-100 h-2 rounded overflow-hidden">
                    <div className="bg-blue-600 h-full w-[48%]" />
                  </div>
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="font-sans text-slate-700">Modular Switches & Accessories</span>
                    <span className="font-bold">₹ 78,50,000 (34%)</span>
                  </div>
                  <div className="w-full bg-slate-100 h-2 rounded overflow-hidden">
                    <div className="bg-emerald-600 h-full w-[34%]" />
                  </div>
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="font-sans text-slate-700">Wires, Cables & Conduits</span>
                    <span className="font-bold">₹ 42,00,000 (18%)</span>
                  </div>
                  <div className="w-full bg-slate-100 h-2 rounded overflow-hidden">
                    <div className="bg-amber-600 h-full w-[18%]" />
                  </div>
                </div>
              </div>
            </div>

            <div className="bg-white border border-slate-300 rounded-lg p-4 shadow-flat-sm">
              <h2 className="font-bold text-sm text-slate-800 mb-3">Operating Expense Distribution</h2>
              <div className="space-y-3 font-mono">
                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="font-sans text-slate-700">Staff Salaries & Commission</span>
                    <span className="font-bold">₹ 13,80,000 (52%)</span>
                  </div>
                  <div className="w-full bg-slate-100 h-2 rounded overflow-hidden">
                    <div className="bg-slate-700 h-full w-[52%]" />
                  </div>
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="font-sans text-slate-700">Logistics & Route Delivery Fuel</span>
                    <span className="font-bold">₹ 6,40,000 (24%)</span>
                  </div>
                  <div className="w-full bg-slate-100 h-2 rounded overflow-hidden">
                    <div className="bg-slate-500 h-full w-[24%]" />
                  </div>
                </div>

                <div>
                  <div className="flex justify-between text-xs mb-1">
                    <span className="font-sans text-slate-700">Depot Rent & Utilities</span>
                    <span className="font-bold">₹ 6,34,000 (24%)</span>
                  </div>
                  <div className="w-full bg-slate-100 h-2 rounded overflow-hidden">
                    <div className="bg-slate-400 h-full w-[24%]" />
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* VIEW 2: SALES REPORT (DAY-WISE & MONTH-WISE) */}
      {reportType === 'SALES_REPORT' && (
        <div className="space-y-4">
          {/* Controls Bar */}
          <div className="bg-white border border-slate-300 rounded-lg p-3.5 shadow-flat-sm flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center space-x-3">
              <div className="flex items-center space-x-1 bg-slate-100 p-1 rounded border border-slate-300 font-semibold">
                <button
                  onClick={() => setGranularity('DAY')}
                  className={`px-3 py-1 rounded text-xs transition-colors ${
                    granularity === 'DAY' ? 'bg-blue-600 text-white font-bold' : 'text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  Day-Wise View
                </button>
                <button
                  onClick={() => setGranularity('MONTH')}
                  className={`px-3 py-1 rounded text-xs transition-colors ${
                    granularity === 'MONTH' ? 'bg-blue-600 text-white font-bold' : 'text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  Month-Wise View
                </button>
              </div>

              <div className="flex items-center space-x-1.5">
                <span className="text-slate-500 font-medium">Document:</span>
                <select
                  value={voucherTypeFilter}
                  onChange={(e) => setVoucherTypeFilter(e.target.value as any)}
                  className="bg-white border border-slate-300 rounded px-2 py-1 text-xs font-semibold focus:outline-none"
                >
                  <option value="ALL">All Documents (Tax Invoices + Estimate Memos)</option>
                  <option value="PAKKA_GST">Tax Invoices Only</option>
                  <option value="KACCHA_ESTIMATE">Estimate Memos Only</option>
                </select>
              </div>
            </div>

            <div className="flex items-center space-x-2">
              <span className="text-slate-500 font-mono text-[11px]">
                Showing {salesRows.length} {granularity === 'DAY' ? 'Days' : 'Months'}
              </span>
            </div>
          </div>

          {/* Active Filter Indicator */}
          <ActiveFilterChips
            chips={
              voucherTypeFilter !== 'ALL'
                ? [
                    {
                      key: 'doc',
                      label: 'Document Scope',
                      value: voucherTypeFilter === 'PAKKA_GST' ? 'Tax Invoices Only' : 'Estimate Memos Only',
                      onRemove: () => setVoucherTypeFilter('ALL'),
                    },
                  ]
                : []
            }
            onClearAll={() => setVoucherTypeFilter('ALL')}
            summaryText={`${overallSalesTotal.billCount} Bills in filtered view`}
          />

          {/* Aggregate KPI Strip */}
          {isLoading ? (
            <SkeletonLoader variant="page" rows={5} columns={6} />
          ) : (
          <>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 font-mono">
            <div className="bg-white border border-slate-300 p-3 rounded-lg shadow-flat-sm">
              <span className="text-[10px] text-slate-500 font-sans uppercase font-bold">Total Invoiced Sales</span>
              <div className="text-base font-bold text-slate-900 mt-0.5">{formatINR(overallSalesTotal.totalPaise)}</div>
              <div className="text-[10px] text-slate-500 font-sans mt-0.5">
                {overallSalesTotal.billCount} Bills ({overallSalesTotal.taxInvoiceCount} Tax, {overallSalesTotal.estimateCount} Memo)
              </div>
            </div>

            <div className="bg-white border border-slate-300 p-3 rounded-lg shadow-flat-sm">
              <span className="text-[10px] text-slate-500 font-sans uppercase font-bold">Freight & Transport</span>
              <div className="text-base font-bold text-blue-700 mt-0.5">{formatINR(overallSalesTotal.freightTransportPaise)}</div>
              <div className="text-[10px] text-slate-500 font-sans mt-0.5">Recovered logistics charges</div>
            </div>

            <div className="bg-white border border-slate-300 p-3 rounded-lg shadow-flat-sm">
              <span className="text-[10px] text-slate-500 font-sans uppercase font-bold">Cash / Paid Collections</span>
              <div className="text-base font-bold text-emerald-700 mt-0.5">{formatINR(overallSalesTotal.paidPaise)}</div>
              <div className="text-[10px] text-slate-500 font-sans mt-0.5">Realized cash / bank receipts</div>
            </div>

            <div className="bg-white border border-slate-300 p-3 rounded-lg shadow-flat-sm">
              <span className="text-[10px] text-slate-500 font-sans uppercase font-bold">Credit Balance Due</span>
              <div className="text-base font-bold text-amber-700 mt-0.5">{formatINR(overallSalesTotal.balancePaise)}</div>
              <div className="text-[10px] text-slate-500 font-sans mt-0.5">Outstanding on customer ledger</div>
            </div>
          </div>

          {/* Sales Report Table */}
          <div className="bg-white border border-slate-300 rounded-lg shadow-flat-sm overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-100 border-b border-slate-200 flex justify-between items-center font-sans font-bold text-xs text-slate-800">
              <div className="flex items-center space-x-2">
                <Calendar className="w-4 h-4 text-blue-600" />
                <span>{granularity === 'DAY' ? 'Day-Wise Sales Ledger Report' : 'Month-Wise Sales Ledger Report'}</span>
              </div>
            </div>

            <table className="w-full text-left border-collapse font-mono text-xs tabular-nums">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-sans font-semibold text-slate-500">
                  <th className="py-2 px-3">{granularity === 'DAY' ? 'Date' : 'Month'}</th>
                  <th className="py-2 px-3 text-center">Bills (Tax / Memo)</th>
                  <th className="py-2 px-3 text-right">Subtotal (₹)</th>
                  <th className="py-2 px-3 text-right">Discounts (₹)</th>
                  <th className="py-2 px-3 text-right">Freight & Transport (₹)</th>
                  <th className="py-2 px-3 text-right">GST (₹)</th>
                  <th className="py-2 px-3 text-right font-bold text-slate-900">Total Net (₹)</th>
                  <th className="py-2 px-3 text-right text-emerald-700">Paid (₹)</th>
                  <th className="py-2 px-3 text-right text-amber-700">Balance Due (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {salesRows.map((r) => (
                  <tr key={r.period} className="hover:bg-slate-50">
                    <td className="py-2 px-3 font-bold text-slate-900 font-sans">{r.period}</td>
                    <td className="py-2 px-3 text-center">
                      <span className="font-bold">{r.billCount}</span>
                      <span className="text-[10px] text-slate-400 font-sans ml-1">
                        ({r.taxInvoiceCount} Tax, {r.estimateCount} Memo)
                      </span>
                    </td>
                    <td className="py-2 px-3 text-right text-slate-700">{formatINR(r.subtotalPaise, false)}</td>
                    <td className="py-2 px-3 text-right text-red-700">{r.discountPaise > 0 ? `-${formatINR(r.discountPaise, false)}` : '-'}</td>
                    <td className="py-2 px-3 text-right text-blue-700">{r.freightTransportPaise > 0 ? `+${formatINR(r.freightTransportPaise, false)}` : '-'}</td>
                    <td className="py-2 px-3 text-right text-slate-700">{formatINR(r.gstPaise, false)}</td>
                    <td className="py-2 px-3 text-right font-bold text-slate-900">{formatINR(r.totalPaise, false)}</td>
                    <td className="py-2 px-3 text-right font-semibold text-emerald-700">{formatINR(r.paidPaise, false)}</td>
                    <td className="py-2 px-3 text-right font-semibold text-amber-700">{r.balancePaise > 0 ? formatINR(r.balancePaise, false) : '-'}</td>
                  </tr>
                ))}
                {salesRows.length === 0 && (
                  <tr>
                    <td colSpan={9} className="p-4 font-sans">
                      <EmptyState
                        variant={voucherTypeFilter !== 'ALL' ? 'filtered' : 'empty'}
                        title={voucherTypeFilter !== 'ALL' ? 'No sales match this document scope' : 'No sales recorded yet'}
                        onClearFilters={() => setVoucherTypeFilter('ALL')}
                      />
                    </td>
                  </tr>
                )}
              </tbody>
              {salesRows.length > 0 && (
                <tfoot>
                  <tr className="bg-slate-100 font-bold border-t-2 border-slate-300 text-slate-900">
                    <td className="py-2.5 px-3 font-sans">TOTALS:</td>
                    <td className="py-2.5 px-3 text-center">
                      {overallSalesTotal.billCount} Bills ({overallSalesTotal.taxInvoiceCount} Tax, {overallSalesTotal.estimateCount} Memo)
                    </td>
                    <td className="py-2.5 px-3 text-right">{formatINR(overallSalesTotal.subtotalPaise, false)}</td>
                    <td className="py-2.5 px-3 text-right text-red-700">{overallSalesTotal.discountPaise > 0 ? `-${formatINR(overallSalesTotal.discountPaise, false)}` : '-'}</td>
                    <td className="py-2.5 px-3 text-right text-blue-700">+{formatINR(overallSalesTotal.freightTransportPaise, false)}</td>
                    <td className="py-2.5 px-3 text-right">{formatINR(overallSalesTotal.gstPaise, false)}</td>
                    <td className="py-2.5 px-3 text-right text-blue-800">{formatINR(overallSalesTotal.totalPaise, false)}</td>
                    <td className="py-2.5 px-3 text-right text-emerald-800">{formatINR(overallSalesTotal.paidPaise, false)}</td>
                    <td className="py-2.5 px-3 text-right text-amber-800">{formatINR(overallSalesTotal.balancePaise, false)}</td>
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
          </>
          )}
        </div>
      )}

      {/* VIEW 3: PRODUCT SALES REPORT (DAY-WISE & MONTH-WISE) */}
      {reportType === 'PRODUCT_REPORT' && (
        <div className="space-y-4">
          {/* Controls Bar */}
          <div className="bg-white border border-slate-300 rounded-lg p-3.5 shadow-flat-sm flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center space-x-3">
              <div className="flex items-center space-x-1 bg-slate-100 p-1 rounded border border-slate-300 font-semibold">
                <button
                  onClick={() => setGranularity('DAY')}
                  className={`px-3 py-1 rounded text-xs transition-colors ${
                    granularity === 'DAY' ? 'bg-blue-600 text-white font-bold' : 'text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  Day-Wise Products
                </button>
                <button
                  onClick={() => setGranularity('MONTH')}
                  className={`px-3 py-1 rounded text-xs transition-colors ${
                    granularity === 'MONTH' ? 'bg-blue-600 text-white font-bold' : 'text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  Month-Wise Products
                </button>
              </div>

              <div className="flex items-center space-x-1.5">
                <span className="text-slate-500 font-medium">Category:</span>
                <select
                  value={productCategoryFilter}
                  onChange={(e) => setProductCategoryFilter(e.target.value)}
                  className="bg-white border border-slate-300 rounded px-2 py-1 text-xs font-semibold focus:outline-none"
                >
                  <option value="ALL">All Categories</option>
                  <option value="Fittings & Valves">Fittings & Valves</option>
                  <option value="Switches & Sockets">Switches & Sockets</option>
                  <option value="Lighting & Fixtures">Lighting & Fixtures</option>
                </select>
              </div>

              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Filter by product or size..."
                className="bg-white border border-slate-300 rounded px-2.5 py-1 text-xs font-medium w-48 focus:outline-none focus:ring-1 focus:ring-blue-600"
              />
            </div>

            <div className="flex items-center space-x-2">
              <span className="text-slate-500 font-mono text-[11px]">
                {productRows.length} Line Items Sold
              </span>
            </div>
          </div>

          <ActiveFilterChips
            chips={[
              ...(productCategoryFilter !== 'ALL'
                ? [{ key: 'cat', label: 'Category', value: productCategoryFilter, onRemove: () => setProductCategoryFilter('ALL') }]
                : []),
              ...(searchQuery.trim()
                ? [{ key: 'search', label: 'Search', value: searchQuery.trim(), onRemove: () => setSearchQuery('') }]
                : []),
            ]}
            onClearAll={() => {
              setProductCategoryFilter('ALL');
              setSearchQuery('');
            }}
            summaryText={`${productRows.length} items shown`}
          />

          {/* Product Sales Table */}
          <div className="bg-white border border-slate-300 rounded-lg shadow-flat-sm overflow-hidden">
            <div className="px-4 py-2.5 bg-slate-100 border-b border-slate-200 flex justify-between items-center font-sans font-bold text-xs text-slate-800">
              <div className="flex items-center space-x-2">
                <Package className="w-4 h-4 text-emerald-600" />
                <span>{granularity === 'DAY' ? 'Day-Wise Product Sales Report' : 'Month-Wise Product Sales Report'}</span>
              </div>
            </div>

            <table className="w-full text-left border-collapse font-mono text-xs tabular-nums">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-sans font-semibold text-slate-500">
                  <th className="py-2 px-3">{granularity === 'DAY' ? 'Date' : 'Month'}</th>
                  <th className="py-2 px-3">Product Name & Size</th>
                  <th className="py-2 px-3">Category</th>
                  <th className="py-2 px-3">HSN</th>
                  <th className="py-2 px-3 text-right">Quantity Sold</th>
                  <th className="py-2 px-3 text-right">Taxable Value (₹)</th>
                  <th className="py-2 px-3 text-right">GST Collected (₹)</th>
                  <th className="py-2 px-3 text-right font-bold text-slate-900">Total Revenue (₹)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {productRows.map((p, idx) => (
                  <tr key={`${p.period}-${p.productId}-${idx}`} className="hover:bg-slate-50">
                    <td className="py-2 px-3 font-bold text-slate-900 font-sans">{p.period}</td>
                    <td className="py-2 px-3 font-sans font-bold text-slate-900">
                      <span>{p.productName}</span>
                      {p.sizeName && <span className="ml-1 text-blue-700 font-semibold">[{p.sizeName}]</span>}
                    </td>
                    <td className="py-2 px-3 text-slate-600 font-sans">{p.categoryName}</td>
                    <td className="py-2 px-3 text-slate-500 font-mono text-[11px]">{p.hsnCode}</td>
                    <td className="py-2 px-3 text-right font-bold text-slate-900">
                      {p.qtySold} <span className="text-[10px] text-slate-500 font-sans">{p.uom}</span>
                    </td>
                    <td className="py-2 px-3 text-right text-slate-700">{formatINR(p.taxablePaise, false)}</td>
                    <td className="py-2 px-3 text-right text-slate-700">{formatINR(p.taxPaise, false)}</td>
                    <td className="py-2 px-3 text-right font-bold text-emerald-800">{formatINR(p.totalPaise, false)}</td>
                  </tr>
                ))}
                {productRows.length === 0 && (
                  <tr>
                    <td colSpan={8} className="p-4 font-sans">
                      <EmptyState
                        variant={productCategoryFilter !== 'ALL' || searchQuery.trim() ? 'filtered' : 'empty'}
                        title="No product sales match your filter"
                        onClearFilters={() => {
                          setProductCategoryFilter('ALL');
                          setSearchQuery('');
                        }}
                      />
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* VIEW 4: Profit & Loss Statement */}
      {reportType === 'PL' && (
        <div className="bg-white border border-slate-300 rounded-lg p-6 shadow-flat-sm max-w-4xl mx-auto w-full">
          <div className="text-center pb-4 border-b border-slate-300 mb-4">
            <h2 className="font-bold text-base text-slate-900">MAS ENTERPRISE PRIVATE LIMITED</h2>
            <p className="text-xs text-slate-600 font-semibold uppercase tracking-wider">Statement of Profit & Loss</p>
            <p className="text-[11px] text-slate-500">For the period ended 23rd November 2026 (In INR)</p>
          </div>

          <table className="w-full text-left border-collapse text-xs font-mono">
            <tbody>
              {/* REVENUE */}
              <tr className="bg-slate-100 font-bold font-sans text-slate-800">
                <td colSpan={2} className="py-2 px-3">I. REVENUE FROM OPERATIONS</td>
              </tr>
              <tr>
                <td className="py-2 px-4 font-sans">Gross Sales Revenue</td>
                <td className="py-2 px-4 num-align font-semibold">₹ 28,45,000.00</td>
              </tr>
              <tr>
                <td className="py-2 px-4 font-sans text-slate-600">Less: Sales Returns & Discounts</td>
                <td className="py-2 px-4 num-align text-red-700">-₹ 45,000.00</td>
              </tr>
              <tr className="font-bold border-t border-slate-200">
                <td className="py-2 px-4 font-sans">Net Revenue from Operations (A)</td>
                <td className="py-2 px-4 num-align text-slate-900">₹ 28,00,000.00</td>
              </tr>

              {/* COGS */}
              <tr className="bg-slate-100 font-bold font-sans text-slate-800 border-t-2 border-slate-300">
                <td colSpan={2} className="py-2 px-3">II. COST OF GOODS SOLD (COGS)</td>
              </tr>
              <tr>
                <td className="py-2 px-4 font-sans">Opening Stock at Cost</td>
                <td className="py-2 px-4 num-align">₹ 35,00,000.00</td>
              </tr>
              <tr>
                <td className="py-2 px-4 font-sans">Purchases during Period</td>
                <td className="py-2 px-4 num-align">₹ 18,20,000.00</td>
              </tr>
              <tr>
                <td className="py-2 px-4 font-sans text-slate-600">Less: Closing Stock at Cost</td>
                <td className="py-2 px-4 num-align text-emerald-700">-₹ 38,40,000.00</td>
              </tr>
              <tr className="font-bold border-t border-slate-200">
                <td className="py-2 px-4 font-sans">Total Cost of Goods Sold (B)</td>
                <td className="py-2 px-4 num-align text-slate-900">₹ 14,80,000.00</td>
              </tr>

              {/* GROSS PROFIT */}
              <tr className="bg-blue-50 font-bold text-blue-900 border-t-2 border-slate-400">
                <td className="py-2.5 px-4 font-sans">GROSS PROFIT (A - B)</td>
                <td className="py-2.5 px-4 num-align text-sm">₹ 13,20,000.00</td>
              </tr>

              {/* OPERATING EXPENSES */}
              <tr className="bg-slate-100 font-bold font-sans text-slate-800 border-t-2 border-slate-300">
                <td colSpan={2} className="py-2 px-3">III. OPERATING & ADMINISTRATIVE EXPENSES</td>
              </tr>
              <tr>
                <td className="py-2 px-4 font-sans">Employee Salaries & Allowances</td>
                <td className="py-2 px-4 num-align">₹ 4,50,000.00</td>
              </tr>
              <tr>
                <td className="py-2 px-4 font-sans">Rent, Electricity & Maintenance</td>
                <td className="py-2 px-4 num-align">₹ 1,24,500.00</td>
              </tr>
              <tr>
                <td className="py-2 px-4 font-sans">Logistics & Route Delivery Fuel</td>
                <td className="py-2 px-4 num-align">₹ 78,000.00</td>
              </tr>
              <tr>
                <td className="py-2 px-4 font-sans">Depreciation on Fixed Assets</td>
                <td className="py-2 px-4 num-align">₹ 49,100.00</td>
              </tr>
              <tr className="font-bold border-t border-slate-200">
                <td className="py-2 px-4 font-sans">Total Operating Expenses (C)</td>
                <td className="py-2 px-4 num-align text-slate-900">₹ 7,01,600.00</td>
              </tr>

              {/* NET PROFIT */}
              <tr className="bg-slate-800 text-white font-bold text-sm border-t-2 border-slate-900">
                <td className="py-3 px-4 font-sans uppercase">NET OPERATING PROFIT BEFORE TAX:</td>
                <td className="py-3 px-4 num-align text-emerald-400">₹ 6,18,400.00</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {/* VIEW 5: Balance Sheet */}
      {reportType === 'BALANCE_SHEET' && (
        <div className="bg-white border border-slate-300 rounded-lg p-6 shadow-flat-sm max-w-4xl mx-auto w-full">
          <div className="text-center pb-4 border-b border-slate-300 mb-4">
            <h2 className="font-bold text-base text-slate-900">MAS ENTERPRISE PRIVATE LIMITED</h2>
            <p className="text-xs text-slate-600 font-semibold uppercase tracking-wider">Balance Sheet</p>
            <p className="text-[11px] text-slate-500">As on 23rd November 2026</p>
          </div>

          <div className="grid grid-cols-2 gap-6 font-mono text-xs">
            {/* ASSETS */}
            <div className="border border-slate-300 rounded p-4">
              <h3 className="font-bold font-sans text-sm text-slate-900 pb-2 border-b border-slate-200 mb-3">
                ASSETS
              </h3>
              <div className="space-y-2">
                <div className="font-semibold font-sans text-slate-800">Non-Current Assets:</div>
                <div className="flex justify-between pl-2">
                  <span className="font-sans text-slate-600">Fixed Assets (Net of Dep.)</span>
                  <span>₹ 61,25,000.00</span>
                </div>

                <div className="font-semibold font-sans text-slate-800 pt-2">Current Assets:</div>
                <div className="flex justify-between pl-2">
                  <span className="font-sans text-slate-600">Inventory Stock at Cost</span>
                  <span>₹ 38,40,000.00</span>
                </div>
                <div className="flex justify-between pl-2">
                  <span className="font-sans text-slate-600">Sundry Trade Debtors (AR)</span>
                  <span>₹ 91,55,000.00</span>
                </div>
                <div className="flex justify-between pl-2">
                  <span className="font-sans text-slate-600">Bank & Cash-in-Hand</span>
                  <span>₹ 1,29,80,000.00</span>
                </div>

                <div className="border-t-2 border-slate-400 pt-3 flex justify-between font-bold font-sans text-sm text-blue-900">
                  <span>TOTAL ASSETS:</span>
                  <span className="font-mono text-emerald-700">₹ 3,21,00,000.00</span>
                </div>
              </div>
            </div>

            {/* LIABILITIES & EQUITY */}
            <div className="border border-slate-300 rounded p-4">
              <h3 className="font-bold font-sans text-sm text-slate-900 pb-2 border-b border-slate-200 mb-3">
                LIABILITIES & EQUITY
              </h3>
              <div className="space-y-2">
                <div className="font-semibold font-sans text-slate-800">Equity & Capital:</div>
                <div className="flex justify-between pl-2">
                  <span className="font-sans text-slate-600">Owners Capital Account</span>
                  <span>₹ 2,50,00,000.00</span>
                </div>
                <div className="flex justify-between pl-2">
                  <span className="font-sans text-slate-600">Retained Earnings (YTD)</span>
                  <span>₹ 28,15,400.00</span>
                </div>

                <div className="font-semibold font-sans text-slate-800 pt-2">Current Liabilities:</div>
                <div className="flex justify-between pl-2">
                  <span className="font-sans text-slate-600">Sundry Trade Creditors (AP)</span>
                  <span>₹ 37,88,600.00</span>
                </div>
                <div className="flex justify-between pl-2">
                  <span className="font-sans text-slate-600">Duties & Statutory Taxes Payable</span>
                  <span>₹ 4,96,000.00</span>
                </div>

                <div className="border-t-2 border-slate-400 pt-3 flex justify-between font-bold font-sans text-sm text-blue-900">
                  <span>TOTAL LIABILITIES & EQUITY:</span>
                  <span className="font-mono text-emerald-700">₹ 3,21,00,000.00</span>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* VIEW 6: Cash Flow Statement */}
      {reportType === 'CASH_FLOW' && (
        <div className="bg-white border border-slate-300 rounded-lg p-6 shadow-flat-sm max-w-4xl mx-auto w-full">
          <div className="text-center pb-4 border-b border-slate-300 mb-4">
            <h2 className="font-bold text-base text-slate-900">MAS ENTERPRISE PRIVATE LIMITED</h2>
            <p className="text-xs text-slate-600 font-semibold uppercase tracking-wider">Statement of Cash Flows</p>
            <p className="text-[11px] text-slate-500">For the period ended 23rd November 2026</p>
          </div>

          <table className="w-full text-left border-collapse text-xs font-mono">
            <tbody>
              <tr className="bg-slate-100 font-bold font-sans text-slate-800">
                <td colSpan={2} className="py-2 px-3">I. CASH FLOW FROM OPERATING ACTIVITIES</td>
              </tr>
              <tr>
                <td className="py-2 px-4 font-sans">Cash receipts from customer sales & credit recoveries</td>
                <td className="py-2 px-4 num-align text-emerald-700">+₹ 27,80,000.00</td>
              </tr>
              <tr>
                <td className="py-2 px-4 font-sans">Cash paid to inventory suppliers & vendors</td>
                <td className="py-2 px-4 num-align text-red-700">-₹ 16,50,000.00</td>
              </tr>
              <tr>
                <td className="py-2 px-4 font-sans">Cash paid for staff salaries & operating expenses</td>
                <td className="py-2 px-4 num-align text-red-700">-₹ 5,85,000.00</td>
              </tr>
              <tr className="font-bold border-t border-slate-200">
                <td className="py-2 px-4 font-sans">Net Cash from Operating Activities (A)</td>
                <td className="py-2 px-4 num-align text-emerald-700">+₹ 5,45,000.00</td>
              </tr>

              <tr className="bg-slate-100 font-bold font-sans text-slate-800 border-t-2 border-slate-300">
                <td colSpan={2} className="py-2 px-3">II. CASH FLOW FROM INVESTING & FINANCING</td>
              </tr>
              <tr>
                <td className="py-2 px-4 font-sans">Purchase of IT Equipment & Warehouse Scanners</td>
                <td className="py-2 px-4 num-align text-red-700">-₹ 1,20,000.00</td>
              </tr>
              <tr className="font-bold border-t border-slate-200">
                <td className="py-2 px-4 font-sans">Net Cash used in Investing Activities (B)</td>
                <td className="py-2 px-4 num-align text-red-700">-₹ 1,20,000.00</td>
              </tr>

              <tr className="bg-slate-800 text-white font-bold text-sm border-t-2 border-slate-900">
                <td className="py-3 px-4 font-sans uppercase">NET INCREASE IN CASH & CASH EQUIVALENTS:</td>
                <td className="py-3 px-4 num-align text-emerald-400">+₹ 4,25,000.00</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export default function ReportsPage() {
  return (
    <ModuleErrorBoundary moduleName="Reports & Tally Export">
      <ReportsPageContent />
    </ModuleErrorBoundary>
  );
}
