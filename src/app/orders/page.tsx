'use client';

import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { 
  ShoppingBag, 
  Plus, 
  Truck, 
  PackageCheck, 
  ReceiptText, 
  Calendar, 
  Search, 
  User, 
  AlertCircle,
  Clock,
  CheckCircle2,
  XCircle,
  ArrowRight,
  Filter
} from 'lucide-react';
import { getCachedParties, getCachedProducts, CachedParty, CachedProduct } from '@/lib/offline-store';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import Decimal from 'decimal.js';
import { formatINR, toRupees, toPaise, computePercentagePaise, splitIntraStateGstPaise } from '@/lib/money';
import SkeletonLoader from '@/components/ui/SkeletonLoader';
import EmptyState from '@/components/ui/EmptyState';
import ActiveFilterChips, { FilterChipItem } from '@/components/ui/ActiveFilterChips';

interface SalesOrderItemRow {
  id?: string;
  product_id: string;
  product_name: string;
  sku: string;
  uom_id: string;
  ordered_qty: number;
  dispatched_qty: number;
  remaining_qty: number;
  unit_rate_paise: number;
  discount_percent: number;
  taxable_paise: number;
  gst_rate: number;
  total_item_paise: number;
}

interface SalesOrder {
  id: string;
  order_number: string;
  order_date: string;
  expected_delivery_date?: string;
  party_id: string;
  party_name: string;
  party_phone?: string;
  status: 'DRAFT' | 'CONFIRMED' | 'PACKED' | 'PARTIALLY_DISPATCHED' | 'COMPLETED' | 'CANCELLED';
  subtotal_paise: number;
  total_paise: number;
  transporter_name?: string;
  dispatch_mode?: string;
  notes?: string;
  created_at: string;
  items: SalesOrderItemRow[];
}

function OrdersPageContent() {
  const router = useRouter();
  const [orders, setOrders] = useState<SalesOrder[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [filterStatus, setFilterStatus] = useState<string>('ALL');
  const [searchQuery, setSearchQuery] = useState('');
  const [notice, setNotice] = useState<{ type: 'success' | 'error'; message: string } | null>(null);

  // New Order Modal State
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [parties, setParties] = useState<CachedParty[]>([]);
  const [products, setProducts] = useState<CachedProduct[]>([]);
  const [selectedParty, setSelectedParty] = useState<CachedParty | null>(null);
  const [orderDate, setOrderDate] = useState(new Date().toISOString().split('T')[0]);
  const [expectedDate, setExpectedDate] = useState('');
  const [transporterName, setTransporterName] = useState('');
  const [dispatchMode, setDispatchMode] = useState('ROAD');
  const [orderNotes, setOrderNotes] = useState('');
  
  // Line Item Entry in Modal
  const [draftItems, setDraftItems] = useState<{
    productId: string;
    productName: string;
    sku: string;
    uomId: string;
    uomCode: string;
    qty: number;
    unitRatePaise: number;
    discPct: number;
    gstRate: number;
  }[]>([]);

  const [activeProdId, setActiveProdId] = useState('');
  const [activeQty, setActiveQty] = useState('1');
  const [activeRateRupees, setActiveRateRupees] = useState('');
  const [activeDiscPct, setActiveDiscPct] = useState('0');

  useEffect(() => {
    loadData();
    if (typeof window === 'undefined') return;
    const handleOrdersSync = () => {
      loadData();
    };
    window.addEventListener('mas-sales-orders-invalidated', handleOrdersSync);
    return () => {
      window.removeEventListener('mas-sales-orders-invalidated', handleOrdersSync);
    };
  }, []);

  async function loadData() {
    setIsLoading(true);
    try {
      const [cachedParts, cachedProds] = await Promise.all([
        getCachedParties(),
        getCachedProducts(),
      ]);
      setParties(cachedParts);
      setProducts(cachedProds);
      if (cachedParts.length > 0 && !selectedParty) {
        setSelectedParty(cachedParts[0]);
      }

      if (isSupabaseConfigured() && supabase) {
        const { data, error } = await supabase
          .from('sales_orders')
          .select(`
            *,
            parties(name, phone),
            sales_order_items(
              id, product_id, uom_id, ordered_qty, dispatched_qty, unit_rate_paise,
              discount_percent, taxable_paise, gst_rate, total_item_paise,
              products(name, sku)
            )
          `)
          .eq('store_id', INITIAL_MOCK_STORE.id)
          .order('order_date', { ascending: false });

        if (!error && data) {
          const mapped: SalesOrder[] = data.map((row: any) => ({
            id: row.id,
            order_number: row.order_number,
            order_date: row.order_date,
            expected_delivery_date: row.expected_delivery_date,
            party_id: row.party_id,
            party_name: row.parties?.name || 'Customer',
            party_phone: row.parties?.phone,
            status: row.status,
            subtotal_paise: Number(row.subtotal_paise || 0),
            total_paise: Number(row.total_paise || 0),
            transporter_name: row.transporter_name,
            dispatch_mode: row.dispatch_mode,
            notes: row.notes,
            created_at: row.created_at,
            items: Array.isArray(row.sales_order_items)
              ? row.sales_order_items.map((it: any) => ({
                  id: it.id,
                  product_id: it.product_id,
                  product_name: it.products?.name || 'Item',
                  sku: it.products?.sku || '',
                  uom_id: it.uom_id,
                  ordered_qty: Number(it.ordered_qty || 0),
                  dispatched_qty: Number(it.dispatched_qty || 0),
                  remaining_qty: Number(it.ordered_qty || 0) - Number(it.dispatched_qty || 0),
                  unit_rate_paise: Number(it.unit_rate_paise || 0),
                  discount_percent: Number(it.discount_percent || 0),
                  taxable_paise: Number(it.taxable_paise || 0),
                  gst_rate: Number(it.gst_rate || 18),
                  total_item_paise: Number(it.total_item_paise || 0),
                }))
              : [],
          }));
          setOrders(mapped);
        }
      }
    } catch (err: any) {
      console.warn('Error loading sales orders:', err);
    } finally {
      setIsLoading(false);
    }
  }

  const handleSelectProduct = (prodId: string) => {
    setActiveProdId(prodId);
    const prod = products.find((p) => p.id === prodId);
    if (prod) {
      const defaultTier = prod.tiers.find((t) => t.is_default_sales_uom) || prod.tiers[0];
      const rate = defaultTier ? (defaultTier.taxable_rate_paise || defaultTier.wholesale_price_paise) : 0;
      setActiveRateRupees(toRupees(rate));
    }
  };

  const handleAddDraftItem = () => {
    if (!activeProdId) return;
    const prod = products.find((p) => p.id === activeProdId);
    if (!prod) return;

    const qty = parseFloat(activeQty);
    if (isNaN(qty) || qty <= 0) return;

    const ratePaise = toPaise(activeRateRupees);
    const discPct = parseFloat(activeDiscPct) || 0;
    const tier = prod.tiers.find((t) => t.is_default_sales_uom) || prod.tiers[0];

    setDraftItems((prev) => [
      ...prev,
      {
        productId: prod.id,
        productName: prod.name,
        sku: prod.sku,
        uomId: tier ? tier.uom_id : prod.base_uom_id,
        uomCode: tier ? tier.uom_code : 'PCS',
        qty,
        unitRatePaise: ratePaise,
        discPct,
        gstRate: prod.gst_rate,
      },
    ]);

    setActiveProdId('');
    setActiveQty('1');
    setActiveRateRupees('');
    setActiveDiscPct('0');
  };

  const handleCreateOrder = async () => {
    if (!selectedParty || draftItems.length === 0) {
      setNotice({ type: 'error', message: 'Please select a customer and add at least one line item.' });
      return;
    }

    try {
      const orderNumber = 'SO-' + new Date().getFullYear() + '-' + Math.floor(1000 + Math.random() * 9000);
      
      let subtotalPaise = 0;
      let cgstTotalPaise = 0;
      let sgstTotalPaise = 0;
      let totalPaise = 0;

      const itemsPayload = draftItems.map((item) => {
        const itemGross = new Decimal(item.qty || 0).mul(item.unitRatePaise || 0).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
        const itemDisc = computePercentagePaise(itemGross, item.discPct || 0);
        const itemTaxable = itemGross - itemDisc;
        const gstSplit = splitIntraStateGstPaise(itemTaxable, item.gstRate || 0);
        const itemTotal = itemTaxable + gstSplit.totalTaxPaise;

        subtotalPaise += itemGross;
        cgstTotalPaise += gstSplit.cgstPaise;
        sgstTotalPaise += gstSplit.sgstPaise;
        totalPaise += itemTotal;

        return {
          product_id: item.productId,
          uom_id: item.uomId,
          ordered_qty: item.qty,
          dispatched_qty: 0,
          unit_rate_paise: item.unitRatePaise,
          discount_percent: item.discPct,
          discount_paise: itemDisc,
          taxable_paise: itemTaxable,
          gst_rate: item.gstRate,
          cgst_paise: gstSplit.cgstPaise,
          sgst_paise: gstSplit.sgstPaise,
          igst_paise: 0,
          total_item_paise: itemTotal,
        };
      });

      if (isSupabaseConfigured() && supabase) {
        const { data: newOrder, error: orderErr } = await supabase
          .from('sales_orders')
          .insert({
            store_id: INITIAL_MOCK_STORE.id,
            order_number: orderNumber,
            order_date: orderDate,
            expected_delivery_date: expectedDate || null,
            party_id: selectedParty.id,
            status: 'CONFIRMED',
            subtotal_paise: subtotalPaise,
            discount_paise: 0,
            taxable_paise: subtotalPaise,
            cgst_paise: cgstTotalPaise,
            sgst_paise: sgstTotalPaise,
            igst_paise: 0,
            total_paise: totalPaise,
            transporter_name: transporterName || null,
            dispatch_mode: dispatchMode,
            notes: orderNotes || null,
          })
          .select()
          .single();

        if (orderErr) throw orderErr;

        if (newOrder) {
          const orderItemsWithId = itemsPayload.map((it) => ({
            ...it,
            sales_order_id: newOrder.id,
          }));
          await supabase.from('sales_order_items').insert(orderItemsWithId);
        }
      }

      setNotice({ type: 'success', message: `Sales Order ${orderNumber} created successfully!` });
      setShowCreateModal(false);
      setDraftItems([]);
      await loadData();
    } catch (err: any) {
      setNotice({ type: 'error', message: err.message || 'Failed to create sales order.' });
    }
  };

  const handleGeneratePackingSlip = async (order: SalesOrder) => {
    try {
      const packingNumber = 'PS-' + new Date().getFullYear() + '-' + Math.floor(1000 + Math.random() * 9000);
      if (isSupabaseConfigured() && supabase) {
        const { data: ps, error: psErr } = await supabase
          .from('packing_slips')
          .insert({
            store_id: INITIAL_MOCK_STORE.id,
            packing_slip_number: packingNumber,
            sales_order_id: order.id,
            party_id: order.party_id,
            transporter_name: order.transporter_name || null,
            dispatch_mode: order.dispatch_mode || 'ROAD',
            status: 'PACKED',
            total_boxes: 1,
          })
          .select()
          .single();

        if (psErr) throw psErr;

        if (ps && order.items.length > 0) {
          const psItems = order.items.map((it) => ({
            packing_slip_id: ps.id,
            sales_order_item_id: it.id,
            product_id: it.product_id,
            uom_id: it.uom_id,
            packed_qty: it.remaining_qty > 0 ? it.remaining_qty : it.ordered_qty,
          }));
          await supabase.from('packing_slip_items').insert(psItems);
        }

        await supabase
          .from('sales_orders')
          .update({ status: 'PACKED', updated_at: new Date().toISOString() })
          .eq('id', order.id);
      }

      setNotice({
        type: 'success',
        message: `Packing Slip ${packingNumber} generated! Open Packing Slips screen to print for warehouse staff.`,
      });
      await loadData();
    } catch (err: any) {
      setNotice({ type: 'error', message: err.message || 'Failed to generate packing slip.' });
    }
  };

  const filteredOrders = orders.filter((ord) => {
    const matchesStatus = filterStatus === 'ALL' || ord.status === filterStatus;
    const matchesSearch =
      ord.order_number.toLowerCase().includes(searchQuery.toLowerCase()) ||
      ord.party_name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      (ord.transporter_name && ord.transporter_name.toLowerCase().includes(searchQuery.toLowerCase()));
    return matchesStatus && matchesSearch;
  });

  return (
    <div className="flex-1 bg-slate-50 p-6 flex flex-col overflow-y-auto text-xs">
      {notice && (
        <div
          className={`mb-4 p-3 rounded-lg border font-semibold flex items-center justify-between shadow-sm ${
            notice.type === 'success'
              ? 'bg-emerald-100 border-emerald-300 text-emerald-900'
              : 'bg-red-100 border-red-300 text-red-900'
          }`}
        >
          <div className="flex items-center space-x-2">
            {notice.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 text-emerald-600" />
            ) : (
              <AlertCircle className="w-4 h-4 text-red-600" />
            )}
            <span>{notice.message}</span>
          </div>
          <button onClick={() => setNotice(null)} className="font-bold text-base hover:opacity-75">
            &times;
          </button>
        </div>
      )}

      {/* Top Header Card */}
      <div className="bg-white border border-slate-300 rounded-lg p-4 mb-4 shadow-flat-sm flex flex-wrap justify-between items-center gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <ShoppingBag className="w-5 h-5 text-blue-600" />
            <h1 className="text-base font-bold text-slate-900">Sales Orders & Dispatch Pipeline</h1>
          </div>
          <p className="text-slate-500 mt-1">
            Capture advance orders, monitor warehouse packing slips, and convert backorders into final tax invoices.
          </p>
        </div>

        <div className="flex items-center space-x-2">
          <Link
            href="/packing-slips"
            className="bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-800 px-3 py-1.5 rounded font-semibold flex items-center space-x-1.5 transition-colors"
          >
            <PackageCheck className="w-4 h-4 text-blue-600" />
            <span>Warehouse Packing Slips</span>
          </Link>
          <button
            onClick={() => setShowCreateModal(true)}
            className="bg-blue-600 hover:bg-blue-700 text-white px-3 py-1.5 rounded font-semibold flex items-center space-x-1.5 shadow-sm transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>+ New Sales Order</span>
          </button>
        </div>
      </div>

      {/* Filters & Search Toolbar */}
      <div className="bg-white border border-slate-300 rounded-lg p-3 mb-4 shadow-flat-sm flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center space-x-2">
          <Filter className="w-4 h-4 text-slate-400" />
          <span className="font-bold text-slate-700 text-xs">Status:</span>
          {['ALL', 'CONFIRMED', 'PACKED', 'PARTIALLY_DISPATCHED', 'COMPLETED', 'CANCELLED'].map((st) => (
            <button
              key={st}
              onClick={() => setFilterStatus(st)}
              className={`px-2.5 py-1 rounded text-[11px] font-semibold transition-colors ${
                filterStatus === st
                  ? 'bg-blue-600 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {st.replace('_', ' ')}
            </button>
          ))}
        </div>

        <div className="relative w-64">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search order #, customer, transporter..."
            className="w-full pl-8 pr-3 py-1 bg-slate-50 border border-slate-300 rounded text-xs focus:bg-white focus:border-blue-600 focus:outline-none"
          />
        </div>
      </div>

      <ActiveFilterChips
        className="mb-3"
        chips={[
          ...(filterStatus !== 'ALL'
            ? [{ key: 'status', label: 'Status', value: filterStatus.replace('_', ' '), onRemove: () => setFilterStatus('ALL') }]
            : []),
          ...(searchQuery.trim()
            ? [{ key: 'search', label: 'Search', value: searchQuery.trim(), onRemove: () => setSearchQuery('') }]
            : []),
        ]}
        onClearAll={() => {
          setFilterStatus('ALL');
          setSearchQuery('');
        }}
        summaryText={`${filteredOrders.length} orders`}
      />

      {/* Orders Master Grid */}
      {isLoading ? (
        <SkeletonLoader variant="table" rows={6} columns={7} />
      ) : filteredOrders.length === 0 ? (
        <EmptyState
          variant={filterStatus !== 'ALL' || searchQuery.trim() ? 'filtered' : 'empty'}
          title={
            filterStatus !== 'ALL' || searchQuery.trim()
              ? 'No sales orders match your filter'
              : 'No sales orders created yet'
          }
          description={
            filterStatus !== 'ALL' || searchQuery.trim()
              ? 'Clear active status or search filters to inspect all sales orders.'
              : 'Click "+ New Sales Order" to start capturing advance bookings.'
          }
          onClearFilters={() => {
            setFilterStatus('ALL');
            setSearchQuery('');
          }}
          actionLabel="+ New Sales Order"
          onAction={() => setShowCreateModal(true)}
        />
      ) : (
      <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden shadow-[0_1px_3px_rgba(15,23,42,0.04)] flex-1">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-slate-50 border-b border-[#E2E8F0] text-[#475569] text-[12px] lg:text-[13px] font-semibold">
              <th className="py-2.5 px-3 w-10 text-center">#</th>
              <th className="py-2.5 px-3">Order Number</th>
              <th className="py-2.5 px-3">Order Date</th>
              <th className="py-2.5 px-4">Customer Details</th>
              <th className="py-2.5 px-3 text-center">Status</th>
              <th className="py-2.5 px-3">Logistics</th>
              <th className="py-2.5 px-4 text-right">Order Amount</th>
              <th className="py-2.5 px-4 text-center">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200 text-xs">
            {filteredOrders.map((ord, idx) => {
                const totalOrdered = ord.items.reduce((acc, it) => acc + it.ordered_qty, 0);
                const totalDispatched = ord.items.reduce((acc, it) => acc + it.dispatched_qty, 0);
                const progressPct = totalOrdered > 0 ? Math.round((totalDispatched / totalOrdered) * 100) : 0;

                return (
                  <tr key={ord.id} className="hover:bg-slate-50 transition-colors">
                    <td className="py-3 px-3 text-center text-slate-400 font-mono">{idx + 1}</td>
                    <td className="py-3 px-3 font-mono font-bold text-blue-700">
                      <div>{ord.order_number}</div>
                      <div className="text-[10px] text-slate-400 font-normal">
                        {ord.items.length} Line Items
                      </div>
                    </td>
                    <td className="py-3 px-3 font-mono text-slate-600">
                      <div>{ord.order_date}</div>
                      {ord.expected_delivery_date && (
                        <div className="text-[10px] text-amber-700 font-medium">
                          Due: {ord.expected_delivery_date}
                        </div>
                      )}
                    </td>
                    <td className="py-3 px-4">
                      <div className="font-bold text-slate-900">{ord.party_name}</div>
                      {ord.party_phone && <div className="text-[10px] text-slate-500 font-mono">Ph: {ord.party_phone}</div>}
                    </td>
                    <td className="py-3 px-3 text-center">
                      <span
                        className={`inline-block px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                          ord.status === 'COMPLETED'
                            ? 'bg-emerald-100 text-emerald-800'
                            : ord.status === 'PARTIALLY_DISPATCHED'
                            ? 'bg-blue-100 text-blue-800'
                            : ord.status === 'PACKED'
                            ? 'bg-purple-100 text-purple-800'
                            : ord.status === 'CANCELLED'
                            ? 'bg-slate-100 text-slate-500'
                            : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {ord.status.replace('_', ' ')}
                      </span>
                      {/* Backorder Fulfillment Progress */}
                      <div className="w-24 bg-slate-200 h-1.5 rounded-full mt-1.5 mx-auto overflow-hidden">
                        <div
                          className="bg-emerald-500 h-full rounded-full"
                          style={{ width: `${progressPct}%` }}
                        />
                      </div>
                      <div className="text-[9px] text-slate-500 font-mono mt-0.5">
                        {totalDispatched}/{totalOrdered} Dispatched ({progressPct}%)
                      </div>
                    </td>
                    <td className="py-3 px-3 text-slate-600">
                      <div>{ord.transporter_name || 'Self Dispatch'}</div>
                      <div className="text-[10px] text-slate-400 uppercase font-mono">{ord.dispatch_mode || 'ROAD'}</div>
                    </td>
                    <td className="py-3 px-4 text-right font-mono font-bold text-slate-900">
                      {formatINR(ord.total_paise)}
                    </td>
                    <td className="py-3 px-4 text-center">
                      <div className="flex items-center justify-center space-x-1.5">
                        {ord.status !== 'COMPLETED' && ord.status !== 'CANCELLED' && (
                          <>
                            <button
                              onClick={() => handleGeneratePackingSlip(ord)}
                              title="Generate Warehouse Packing Slip"
                              className="bg-purple-50 hover:bg-purple-100 text-purple-700 border border-purple-300 px-2 py-1 rounded text-[11px] font-semibold flex items-center space-x-1 transition-colors"
                            >
                              <PackageCheck className="w-3.5 h-3.5" />
                              <span>Pack</span>
                            </button>
                            <Link
                              href={`/?orderId=${ord.id}`}
                              title="Fulfill Order at Billing Counter"
                              className="bg-blue-600 hover:bg-blue-700 text-white px-2 py-1 rounded text-[11px] font-semibold flex items-center space-x-1 transition-colors shadow-sm"
                            >
                              <ReceiptText className="w-3.5 h-3.5" />
                              <span>Bill</span>
                            </Link>
                          </>
                        )}
                        {ord.status === 'COMPLETED' && (
                          <span className="text-emerald-700 font-bold text-[11px] flex items-center space-x-1">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Fulfilled</span>
                          </span>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
          </tbody>
        </table>
      </div>
      )}

      {/* New Sales Order Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4">
          <div className="bg-white rounded-lg shadow-2xl border border-slate-300 w-full max-w-3xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="bg-slate-800 text-white px-4 py-3 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <ShoppingBag className="w-4 h-4 text-blue-400" />
                <span className="font-bold text-sm">Create New Wholesale Sales Order</span>
              </div>
              <button onClick={() => setShowCreateModal(false)} className="text-slate-400 hover:text-white p-1">
                <XCircle className="w-5 h-5" />
              </button>
            </div>

            <div className="p-4 overflow-y-auto space-y-4">
              {/* Header Inputs */}
              <div className="grid grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Select Customer</label>
                  <select
                    value={selectedParty?.id || ''}
                    onChange={(e) => {
                      const p = parties.find((x) => x.id === e.target.value);
                      if (p) setSelectedParty(p);
                    }}
                    className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 font-semibold text-xs focus:bg-white"
                  >
                    {parties.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} {p.area_name ? `(${p.area_name})` : ''} - Bal: {formatINR(p.current_balance_paise)}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Order Date</label>
                  <input
                    type="date"
                    value={orderDate}
                    onChange={(e) => setOrderDate(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Expected Delivery Date</label>
                  <input
                    type="date"
                    value={expectedDate}
                    onChange={(e) => setExpectedDate(e.target.value)}
                    className="w-full bg-slate-50 border border-slate-300 rounded px-2.5 py-1.5 font-mono text-xs"
                  />
                </div>
              </div>

              {/* Logistics & Transporter Details */}
              <div className="grid grid-cols-3 gap-3 bg-slate-50 p-3 rounded-lg border border-slate-200">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Transporter Name</label>
                  <input
                    type="text"
                    value={transporterName}
                    onChange={(e) => setTransporterName(e.target.value)}
                    placeholder="e.g. VRL Logistics / Local Tempo"
                    className="w-full bg-white border border-slate-300 rounded px-2 py-1 text-xs"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Dispatch Mode</label>
                  <select
                    value={dispatchMode}
                    onChange={(e) => setDispatchMode(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded px-2 py-1 text-xs font-semibold"
                  >
                    <option value="ROAD">Road Transport</option>
                    <option value="COURIER">Courier / Parcel</option>
                    <option value="SELF_PICKUP">Self Pickup</option>
                    <option value="TEMPO">Local Tempo</option>
                    <option value="RAIL">Rail Cargo</option>
                    <option value="AIR">Air Cargo</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">Order Notes / Terms</label>
                  <input
                    type="text"
                    value={orderNotes}
                    onChange={(e) => setOrderNotes(e.target.value)}
                    placeholder="e.g. Urgent festival stock"
                    className="w-full bg-white border border-slate-300 rounded px-2 py-1 text-xs"
                  />
                </div>
              </div>

              {/* Item Fast Add Row */}
              <div className="border border-slate-300 rounded-lg p-3 bg-slate-100">
                <span className="block text-[11px] font-bold text-slate-700 mb-2 uppercase tracking-wide">
                  Add Order Item Lines
                </span>
                <div className="grid grid-cols-12 gap-2 items-end">
                  <div className="col-span-5">
                    <label className="block text-[10px] text-slate-500 font-semibold mb-0.5">Select Item</label>
                    <select
                      value={activeProdId}
                      onChange={(e) => handleSelectProduct(e.target.value)}
                      className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 text-xs font-medium"
                    >
                      <option value="">-- Choose Product --</option>
                      {products
                        .filter((p) => {
                          if (p.variants && p.variants.length > 0) {
                            return p.variants.some((v) => !v.is_hidden);
                          }
                          if (p.sizes && p.sizes.length > 0) {
                            return p.sizes.some((s) => !s.is_hidden);
                          }
                          return true;
                        })
                        .map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} (Stock: {p.current_stock_base_qty})
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="col-span-2">
                    <label className="block text-[10px] text-slate-500 font-semibold mb-0.5">Qty</label>
                    <input
                      type="number"
                      step="any"
                      min="1"
                      value={activeQty}
                      onChange={(e) => setActiveQty(e.target.value)}
                      className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 font-mono text-xs font-bold text-right"
                    />
                  </div>

                  <div className="col-span-2">
                    <label className="block text-[10px] text-slate-500 font-semibold mb-0.5">Rate (₹)</label>
                    <input
                      type="number"
                      step="any"
                      value={activeRateRupees}
                      onChange={(e) => setActiveRateRupees(e.target.value)}
                      className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 font-mono text-xs text-right"
                    />
                  </div>

                  <div className="col-span-2">
                    <label className="block text-[10px] text-slate-500 font-semibold mb-0.5">Disc %</label>
                    <input
                      type="number"
                      step="0.5"
                      value={activeDiscPct}
                      onChange={(e) => setActiveDiscPct(e.target.value)}
                      className="w-full bg-white border border-slate-300 rounded px-2 py-1.5 font-mono text-xs text-right"
                    />
                  </div>

                  <div className="col-span-1">
                    <button
                      type="button"
                      onClick={handleAddDraftItem}
                      className="w-full py-1.5 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded text-xs flex items-center justify-center"
                    >
                      Add
                    </button>
                  </div>
                </div>
              </div>

              {/* Items List in Modal */}
              <div className="border border-slate-300 rounded-lg overflow-hidden">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-200 text-slate-700 font-semibold text-[11px]">
                    <tr>
                      <th className="py-2 px-3">#</th>
                      <th className="py-2 px-3">Item Description</th>
                      <th className="py-2 px-2 text-center">UOM</th>
                      <th className="py-2 px-2 text-right">Qty</th>
                      <th className="py-2 px-3 text-right">Rate</th>
                      <th className="py-2 px-2 text-right">Disc%</th>
                      <th className="py-2 px-3 text-right">Taxable</th>
                      <th className="py-2 px-2 text-center">Action</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {draftItems.length === 0 ? (
                      <tr>
                        <td colSpan={8} className="py-6 text-center text-slate-400">
                          No items added yet. Add items above to save order.
                        </td>
                      </tr>
                    ) : (
                      draftItems.map((it, idx) => {
                        const lineGross = new Decimal(it.qty || 0).mul(it.unitRatePaise || 0).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
                        const lineTaxable = lineGross - computePercentagePaise(lineGross, it.discPct || 0);
                        return (
                          <tr key={idx} className="hover:bg-slate-50">
                            <td className="py-2 px-3 text-slate-400 font-mono">{idx + 1}</td>
                            <td className="py-2 px-3 font-semibold text-slate-900">{it.productName}</td>
                            <td className="py-2 px-2 text-center font-mono">{it.uomCode}</td>
                            <td className="py-2 px-2 text-right font-mono font-bold">{it.qty}</td>
                            <td className="py-2 px-3 text-right font-mono">{formatINR(it.unitRatePaise)}</td>
                            <td className="py-2 px-2 text-right font-mono">{it.discPct}%</td>
                            <td className="py-2 px-3 text-right font-mono font-bold text-slate-900">
                              {formatINR(lineTaxable)}
                            </td>
                            <td className="py-2 px-2 text-center">
                              <button
                                type="button"
                                onClick={() => setDraftItems((prev) => prev.filter((_, i) => i !== idx))}
                                className="text-red-500 hover:text-red-700 font-bold"
                              >
                                &times;
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>
            </div>

            {/* Modal Actions */}
            <div className="bg-slate-100 border-t border-slate-300 px-4 py-3 flex justify-between items-center">
              <div className="text-xs text-slate-600">
                Items: <strong>{draftItems.length} lines</strong>
              </div>
              <div className="flex space-x-2">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-3 py-1.5 bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 rounded font-semibold text-xs"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleCreateOrder}
                  disabled={draftItems.length === 0}
                  className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white font-bold rounded text-xs shadow-sm"
                >
                  Confirm & Save Sales Order
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

export default function OrdersPage() {
  return (
    <ModuleErrorBoundary moduleName="Sales Orders">
      <OrdersPageContent />
    </ModuleErrorBoundary>
  );
}
