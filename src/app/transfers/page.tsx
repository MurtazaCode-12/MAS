'use client';

import React, { useState, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { syncAccountingState } from '@/lib/sync-accounting-state';
import {
  ArrowLeftRight,
  Plus,
  Search,
  Building2,
  Calendar,
  Truck,
  CheckCircle2,
  Clock,
  Printer,
  X,
  Trash2,
  Package,
  Layers,
  ArrowRight,
  AlertCircle,
  RefreshCw
} from 'lucide-react';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { CachedProduct, getCachedProducts, syncMasterDataFromSupabase } from '@/lib/offline-store';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR } from '@/lib/money';
import { printHtmlDocument } from '@/lib/print-engine';
import { buildGodownChallanHtml } from '@/lib/invoice-templates';

interface LiveWarehouse {
  id: string;
  code: string;
  name: string;
  is_default?: boolean;
}

interface GodownTransferItem {
  product_id: string;
  product_name: string;
  sku: string;
  uom: string;
  quantity: number;
}

interface GodownTransferRecord {
  id: string;
  transfer_number: string;
  transfer_date: string;
  from_warehouse_id: string;
  from_warehouse_name: string;
  to_warehouse_id: string;
  to_warehouse_name: string;
  status: 'DRAFT' | 'IN_TRANSIT' | 'COMPLETED';
  notes?: string;
  items_count: number;
  items?: GodownTransferItem[];
  created_at: string;
}

export default function TransfersPage() {
  const queryClient = useQueryClient();
  const { activeStore } = useTenantConfig();
  const activeStoreId = activeStore?.id || INITIAL_MOCK_STORE.id;
  const [transfers, setTransfers] = useState<GodownTransferRecord[]>([]);
  const [warehouses, setWarehouses] = useState<LiveWarehouse[]>([]);
  const [products, setProducts] = useState<CachedProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [notice, setNotice] = useState<string | null>(null);

  // New Transfer Modal State
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [fromWarehouse, setFromWarehouse] = useState('');
  const [toWarehouse, setToWarehouse] = useState('');
  const [transferDate, setTransferDate] = useState(new Date().toISOString().split('T')[0]);
  const [transferNotes, setTransferNotes] = useState('');
  const [itemsToTransfer, setItemsToTransfer] = useState<GodownTransferItem[]>([]);

  // Item Search in Modal
  const [itemQuery, setItemQuery] = useState('');
  const [selectedProduct, setSelectedProduct] = useState<CachedProduct | null>(null);
  const [itemQty, setItemQty] = useState('10');
  const [submitting, setSubmitting] = useState(false);

  // Printable Challan Modal
  const [activeChallan, setActiveChallan] = useState<GodownTransferRecord | null>(null);

  const fetchTransfers = async () => {
    setLoading(true);
    try {
      await syncMasterDataFromSupabase(activeStoreId);
      const prods = await getCachedProducts();
      setProducts(prods);

      if (isSupabaseConfigured() && supabase) {
        let { data: whData, error: whErr } = await supabase
          .from('warehouses')
          .select('id, code, name, is_default')
          .eq('store_id', activeStoreId)
          .eq('is_active', true)
          .is('deleted_at', null)
          .order('is_default', { ascending: false })
          .order('name');

        if (whErr && (whErr.code === '42703' || `${whErr.message || ''}`.toLowerCase().includes('deleted_at'))) {
          const fallbackWh = await supabase
            .from('warehouses')
            .select('id, code, name, is_default')
            .eq('store_id', activeStoreId)
            .eq('is_active', true)
            .order('is_default', { ascending: false })
            .order('name');
          whData = fallbackWh.data;
          whErr = fallbackWh.error;
        }

        if (whErr) {
          throw new Error(whErr.message || 'Could not load godowns from warehouses.');
        }

        const liveWarehouses: LiveWarehouse[] = Array.isArray(whData)
          ? whData.map((w: any) => ({
              id: w.id,
              code: w.code || 'WH',
              name: w.name || 'Godown',
              is_default: Boolean(w.is_default),
            }))
          : [];
        setWarehouses(liveWarehouses);
        setFromWarehouse((prev) =>
          prev && liveWarehouses.some((w) => w.id === prev) ? prev : liveWarehouses[0]?.id || ''
        );
        setToWarehouse((prev) =>
          prev && liveWarehouses.some((w) => w.id === prev)
            ? prev
            : liveWarehouses[1]?.id || liveWarehouses[0]?.id || ''
        );

        const { data, error } = await supabase
          .from('godown_transfers')
          .select(`
            *,
            from_wh:from_warehouse_id (id, name),
            to_wh:to_warehouse_id (id, name),
            godown_transfer_items (
              product_id,
              quantity_base_units,
              products (name, sku, base_uom_code)
            )
          `)
          .eq('store_id', activeStoreId)
          .order('created_at', { ascending: false });

        if (!error && data) {
          const mapped: GodownTransferRecord[] = data.map((t: any) => ({
            id: t.id,
            transfer_number: t.transfer_number,
            transfer_date: t.transfer_date,
            from_warehouse_id: t.from_warehouse_id,
            from_warehouse_name: t.from_wh?.name || 'Central Godown',
            to_warehouse_id: t.to_warehouse_id,
            to_warehouse_name: t.to_wh?.name || 'Counter Storefront',
            status: t.status,
            notes: t.notes,
            items_count: t.godown_transfer_items?.length || 0,
            items: (t.godown_transfer_items || []).map((i: any) => ({
              product_id: i.product_id,
              product_name: i.products?.name || 'Item',
              sku: i.products?.sku || '',
              uom: i.products?.base_uom_code || 'PCS',
              quantity: Number(i.quantity_base_units) || 0,
            })),
            created_at: t.created_at,
          }));
          setTransfers(mapped);
          setLoading(false);
          return;
        }
        if (error) {
          throw new Error(error.message || 'Could not load godown transfers.');
        }
      }

      setTransfers([]);
    } catch (err: any) {
      console.error('Error fetching transfers:', err);
      setNotice(`Error loading transfers/godowns: ${err?.message || 'Database error'}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchTransfers();
  }, [activeStoreId]);

  const handleAddItemToTransfer = () => {
    if (!selectedProduct) return;
    const qty = parseFloat(itemQty);
    if (isNaN(qty) || qty <= 0) return;

    if (itemsToTransfer.some((i) => i.product_id === selectedProduct.id)) {
      setItemsToTransfer((prev) =>
        prev.map((i) =>
          i.product_id === selectedProduct.id ? { ...i, quantity: i.quantity + qty } : i
        )
      );
    } else {
      setItemsToTransfer((prev) => [
        ...prev,
        {
          product_id: selectedProduct.id,
          product_name: selectedProduct.name,
          sku: selectedProduct.sku,
          uom: selectedProduct.base_uom_code,
          quantity: qty,
        },
      ]);
    }

    setSelectedProduct(null);
    setItemQuery('');
    setItemQty('10');
  };

  const handleRemoveTransferItem = (productId: string) => {
    setItemsToTransfer((prev) => prev.filter((i) => i.product_id !== productId));
  };

  const handleExecuteTransfer = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fromWarehouse || !toWarehouse) {
      setNotice('Please select both Source Godown and Destination Godown.');
      setTimeout(() => setNotice(null), 4000);
      return;
    }

    if (fromWarehouse === toWarehouse) {
      setNotice('Source Godown and Destination Godown cannot be the same!');
      setTimeout(() => setNotice(null), 4000);
      return;
    }

    if (itemsToTransfer.length === 0) {
      setNotice('Please add at least one line item to transfer.');
      setTimeout(() => setNotice(null), 4000);
      return;
    }

    setSubmitting(true);
    const transferNum = `TRF-2026-${String(Math.floor(1000 + Math.random() * 9000))}`;

    try {
      if (isSupabaseConfigured()) {
        const payload = {
          store_id: activeStoreId,
          transfer_number: transferNum,
          transfer_date: transferDate,
          from_warehouse_id: fromWarehouse,
          to_warehouse_id: toWarehouse,
          notes: transferNotes.trim() || 'Inter-godown stock movement',
          items: itemsToTransfer.map((it) => ({
            product_id: it.product_id,
            quantity_base_units: it.quantity,
          })),
        };

        const { data, error } = await supabase.rpc('record_godown_transfer_atomic', {
          p_payload: payload,
        });

        if (error) throw error;
      }

      const fromWhName = warehouses.find((w) => w.id === fromWarehouse)?.name || 'Source Godown';
      const toWhName = warehouses.find((w) => w.id === toWarehouse)?.name || 'Destination Godown';

      const newRecord: GodownTransferRecord = {
        id: `tr-${Date.now()}`,
        transfer_number: transferNum,
        transfer_date: transferDate,
        from_warehouse_id: fromWarehouse,
        from_warehouse_name: fromWhName,
        to_warehouse_id: toWarehouse,
        to_warehouse_name: toWhName,
        status: 'COMPLETED',
        notes: transferNotes,
        items_count: itemsToTransfer.length,
        items: [...itemsToTransfer],
        created_at: new Date().toISOString(),
      };

      setTransfers((prev) => [newRecord, ...prev]);
      await syncAccountingState(queryClient, activeStoreId, {
        scope: 'GODOWN_TRANSFER',
      });
      setNotice(`✓ Godown Transfer ${transferNum} executed atomically! Stock deducted and credited.`);
      setShowCreateModal(false);
      setItemsToTransfer([]);
      setTransferNotes('');
      setTimeout(() => setNotice(null), 4000);
    } catch (err: any) {
      setNotice(`Transfer failed: ${err?.message || 'Database error'}`);
      setTimeout(() => setNotice(null), 4000);
    } finally {
      setSubmitting(false);
    }
  };

  const filteredTransfers = transfers.filter((t) => {
    const matchesStatus = statusFilter === 'ALL' || t.status === statusFilter;
    const q = search.toLowerCase();
    const matchesSearch =
      !search ||
      t.transfer_number.toLowerCase().includes(q) ||
      t.from_warehouse_name.toLowerCase().includes(q) ||
      t.to_warehouse_name.toLowerCase().includes(q) ||
      (t.notes && t.notes.toLowerCase().includes(q));
    return matchesStatus && matchesSearch;
  });

  return (
    <div className="flex-1 flex flex-col bg-slate-50 text-slate-800 text-xs overflow-hidden">
      {notice && (
        <div className="bg-emerald-600 text-white px-4 py-2 font-bold flex items-center justify-between select-none shadow-sm">
          <span>{notice}</span>
          <button onClick={() => setNotice(null)} className="text-white hover:text-emerald-200">
            &times;
          </button>
        </div>
      )}

      {/* Top Header Bar */}
      <div className="bg-white border-b border-slate-200 px-6 py-3.5 flex items-center justify-between shadow-flat-sm">
        <div>
          <h1 className="text-base font-bold text-slate-900 flex items-center space-x-2">
            <ArrowLeftRight className="w-5 h-5 text-blue-600" />
            <span>Inter-Godown Transfers & Material Challans</span>
          </h1>
          <p className="text-slate-500 text-[11px] mt-0.5">
            Atomic stock movement between Central Depots, Regional Warehouses, and Retail Storefront Bins.
          </p>
        </div>

        <div className="flex items-center space-x-2.5">
          <button
            onClick={fetchTransfers}
            className="flex items-center space-x-1 px-3 py-1.5 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh</span>
          </button>
          <button
            onClick={() => setShowCreateModal(true)}
            className="flex items-center space-x-1 px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold shadow-flat transition-colors"
          >
            <Plus className="w-4 h-4" />
            <span>+ New Godown Transfer</span>
          </button>
        </div>
      </div>

      {/* Filter and Search Bar */}
      <div className="px-6 py-2.5 bg-slate-100/70 border-b border-slate-200 flex items-center justify-between gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search transfer by challan #, warehouse or notes..."
            className="w-full pl-8 pr-3 py-1 bg-white border border-slate-300 rounded text-xs focus:border-blue-600 focus:outline-none"
          />
        </div>

        <div className="flex items-center space-x-2">
          <span className="text-[11px] font-bold text-slate-600">Status:</span>
          <select
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
            className="bg-white border border-slate-300 px-2.5 py-1 rounded text-xs font-semibold focus:border-blue-600 focus:outline-none"
          >
            <option value="ALL">All Statuses</option>
            <option value="COMPLETED">Completed</option>
            <option value="IN_TRANSIT">In Transit</option>
            <option value="DRAFT">Draft</option>
          </select>
        </div>
      </div>

      {/* Transfers Grid Table */}
      <div className="flex-1 overflow-auto px-6 py-4">
        <div className="bg-white border border-slate-300 rounded-lg overflow-hidden shadow-flat-sm">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-slate-100 border-b border-slate-300 text-slate-700 font-bold uppercase text-[10px] tracking-wider select-none">
              <tr>
                <th className="py-2.5 px-3 w-36">Challan / Transfer #</th>
                <th className="py-2.5 px-3 w-28">Date</th>
                <th className="py-2.5 px-4">Source Godown (From)</th>
                <th className="py-2.5 px-1 w-6 text-center"></th>
                <th className="py-2.5 px-4">Destination Godown (To)</th>
                <th className="py-2.5 px-3 text-center">Items</th>
                <th className="py-2.5 px-3 text-center">Status</th>
                <th className="py-2.5 px-4 text-center w-28">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {filteredTransfers.map((trf) => (
                <tr key={trf.id} className="hover:bg-slate-50 transition-colors">
                  <td className="py-3 px-3 font-mono font-bold text-blue-700">
                    {trf.transfer_number}
                  </td>
                  <td className="py-3 px-3 font-mono text-slate-600">{trf.transfer_date}</td>
                  <td className="py-3 px-4">
                    <div className="font-bold text-slate-900">{trf.from_warehouse_name}</div>
                  </td>
                  <td className="py-3 px-1 text-center text-slate-400">
                    <ArrowRight className="w-3.5 h-3.5 text-blue-500 inline" />
                  </td>
                  <td className="py-3 px-4">
                    <div className="font-bold text-slate-900">{trf.to_warehouse_name}</div>
                  </td>
                  <td className="py-3 px-3 text-center font-bold text-slate-800">
                    <span className="inline-block bg-slate-100 border border-slate-200 px-2 py-0.5 rounded text-[11px] font-mono">
                      {trf.items_count} items
                    </span>
                  </td>
                  <td className="py-3 px-3 text-center">
                    {trf.status === 'COMPLETED' && (
                      <span className="inline-flex items-center space-x-1 bg-emerald-100 text-emerald-800 px-2 py-0.5 rounded text-[10px] font-bold">
                        <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                        <span>Completed</span>
                      </span>
                    )}
                    {trf.status === 'IN_TRANSIT' && (
                      <span className="inline-flex items-center space-x-1 bg-amber-100 text-amber-800 px-2 py-0.5 rounded text-[10px] font-bold">
                        <Truck className="w-3 h-3 text-amber-600" />
                        <span>In Transit</span>
                      </span>
                    )}
                    {trf.status === 'DRAFT' && (
                      <span className="inline-flex items-center space-x-1 bg-slate-100 text-slate-700 px-2 py-0.5 rounded text-[10px] font-bold">
                        <Clock className="w-3 h-3" />
                        <span>Draft</span>
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-center">
                    <button
                      onClick={() => setActiveChallan(trf)}
                      className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 border border-slate-300 rounded font-semibold text-slate-700 text-[11px] flex items-center justify-center space-x-1 transition-colors mx-auto"
                    >
                      <Printer className="w-3 h-3 text-blue-600" />
                      <span>Print Note</span>
                    </button>
                  </td>
                </tr>
              ))}

              {filteredTransfers.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-slate-500">
                    No godown transfers recorded. Click &ldquo;+ New Godown Transfer&rdquo; to transfer stock.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* MODAL: New Multi-Item Godown Transfer */}
      {showCreateModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-lg border border-slate-300 shadow-2xl w-full max-w-2xl overflow-hidden flex flex-col max-h-[90vh]">
            <div className="bg-slate-900 text-white px-5 py-3 flex items-center justify-between">
              <div className="flex items-center space-x-2">
                <ArrowLeftRight className="w-5 h-5 text-blue-400" />
                <h3 className="font-bold text-sm">Issue Inter-Godown Stock Transfer</h3>
              </div>
              <button
                onClick={() => setShowCreateModal(false)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <form onSubmit={handleExecuteTransfer} className="p-5 flex-1 overflow-y-auto space-y-4">
              <div className="grid grid-cols-2 gap-3 bg-slate-50 p-3 rounded border border-slate-200">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Source Godown (From) <span className="text-red-500">*</span>
                  </label>
                  <select
                    value={fromWarehouse}
                    onChange={(e) => setFromWarehouse(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 font-semibold text-slate-800 focus:border-blue-600 focus:outline-none"
                  >
                    {warehouses.length === 0 && <option value="">No active godowns found</option>}
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name} ({w.code})
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Destination Godown (To) <span className="text-red-500">*</span>
                  </label>
                  <select
                    value={toWarehouse}
                    onChange={(e) => setToWarehouse(e.target.value)}
                    className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 font-semibold text-slate-800 focus:border-blue-600 focus:outline-none"
                  >
                    {warehouses.length === 0 && <option value="">No active godowns found</option>}
                    {warehouses.map((w) => (
                      <option key={w.id} value={w.id}>
                        {w.name} ({w.code})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Add Item Line Box */}
              <div className="border border-blue-200 bg-blue-50/50 p-3 rounded space-y-2">
                <span className="text-[11px] font-bold text-blue-900 block uppercase tracking-wider">
                  + Add Line Item to Transfer
                </span>

                <div className="grid grid-cols-12 gap-2 items-center">
                  <div className="col-span-7">
                    <select
                      value={selectedProduct?.id || ''}
                      onChange={(e) => {
                        const prod = products.find((p) => p.id === e.target.value);
                        setSelectedProduct(prod || null);
                      }}
                      className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 font-semibold text-xs focus:border-blue-600 focus:outline-none"
                    >
                      <option value="">Select Item to Move...</option>
                      {products.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} ({p.sku}) &bull; Stock: {p.current_stock_base_qty} {p.base_uom_code}
                        </option>
                      ))}
                    </select>
                  </div>

                  <div className="col-span-3">
                    <input
                      type="number"
                      step="any"
                      value={itemQty}
                      onChange={(e) => setItemQty(e.target.value)}
                      placeholder="Quantity"
                      className="w-full bg-white border border-slate-300 rounded px-2.5 py-1.5 font-mono font-bold text-right text-xs focus:border-blue-600 focus:outline-none"
                    />
                  </div>

                  <div className="col-span-2">
                    <button
                      type="button"
                      onClick={handleAddItemToTransfer}
                      disabled={!selectedProduct}
                      className="w-full py-1.5 bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white rounded font-bold text-xs transition-colors"
                    >
                      Add
                    </button>
                  </div>
                </div>
              </div>

              {/* Items List Table */}
              <div className="border border-slate-300 rounded overflow-hidden">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-100 border-b border-slate-300 text-slate-700 font-bold uppercase text-[10px]">
                    <tr>
                      <th className="py-2 px-3">Item Description</th>
                      <th className="py-2 px-3 w-28">SKU</th>
                      <th className="py-2 px-3 w-20 text-center">UOM</th>
                      <th className="py-2 px-3 w-24 text-right">Transfer Qty</th>
                      <th className="py-2 px-2 w-10 text-center"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200">
                    {itemsToTransfer.map((it) => (
                      <tr key={it.product_id} className="hover:bg-slate-50">
                        <td className="py-2 px-3 font-semibold text-slate-900">{it.product_name}</td>
                        <td className="py-2 px-3 font-mono text-slate-600">{it.sku}</td>
                        <td className="py-2 px-3 text-center font-mono">{it.uom}</td>
                        <td className="py-2 px-3 text-right font-mono font-bold text-blue-700">
                          {it.quantity}
                        </td>
                        <td className="py-2 px-2 text-center">
                          <button
                            type="button"
                            onClick={() => handleRemoveTransferItem(it.product_id)}
                            className="text-red-500 hover:text-red-700"
                          >
                            <Trash2 className="w-3.5 h-3.5 inline" />
                          </button>
                        </td>
                      </tr>
                    ))}

                    {itemsToTransfer.length === 0 && (
                      <tr>
                        <td colSpan={5} className="py-6 text-center text-slate-400 italic">
                          No items added yet. Select an item above and click &ldquo;Add&rdquo;.
                        </td>
                      </tr>
                    )}
                  </tbody>
                </table>
              </div>

              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Transfer Dispatch Notes / Vehicle # / Driver
                </label>
                <input
                  type="text"
                  value={transferNotes}
                  onChange={(e) => setTransferNotes(e.target.value)}
                  placeholder="e.g. Van MH-04-AX-9912, Driver Ramesh Kumar"
                  className="w-full px-3 py-1.5 bg-slate-50 border border-slate-300 rounded text-xs focus:border-blue-600 focus:outline-none"
                />
              </div>

              <div className="flex items-center justify-end space-x-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowCreateModal(false)}
                  className="px-4 py-1.5 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || itemsToTransfer.length === 0}
                  className="px-4 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold transition-colors disabled:opacity-50"
                >
                  {submitting ? 'Executing Transfer...' : 'Confirm & Move Stock'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL: Printable Godown Transfer Note / Delivery Challan */}
      {activeChallan && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white rounded-lg border border-slate-300 shadow-2xl w-full max-w-2xl overflow-hidden my-auto">
            <div className="bg-slate-900 text-white px-5 py-3 flex items-center justify-between no-print">
              <div className="flex items-center space-x-2">
                <Printer className="w-4 h-4 text-emerald-400" />
                <h3 className="font-bold text-sm">Material Transfer Note - {activeChallan.transfer_number}</h3>
              </div>
              <div className="flex items-center space-x-2">
                <button
                  onClick={() => {
                    if (!activeChallan) return;
                    const html = buildGodownChallanHtml(activeChallan);
                    void printHtmlDocument(html, 'A4', activeChallan.transfer_number);
                  }}
                  className="px-3 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold text-xs flex items-center space-x-1"
                >
                  <Printer className="w-3.5 h-3.5" />
                  <span>Print Note</span>
                </button>
                <button
                  onClick={() => setActiveChallan(null)}
                  className="text-slate-400 hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-8 text-slate-800 bg-white font-sans text-xs space-y-4">
              <div className="border border-slate-400 p-3 text-center bg-slate-50">
                <h2 className="text-base font-bold uppercase tracking-wider text-slate-900">
                  MATERIAL TRANSFER NOTE (GODOWN CHALLAN)
                </h2>
                <p className="text-[10px] text-slate-600 mt-0.5">
                  Internal Stock Movement &bull; Non-Commercial Challan
                </p>
              </div>

              <div className="grid grid-cols-2 gap-4 border border-slate-300 p-3 rounded">
                <div>
                  <span className="text-[10px] uppercase font-bold text-slate-500 block">Dispatching From:</span>
                  <div className="font-bold text-sm text-slate-900">{activeChallan.from_warehouse_name}</div>
                  <div className="text-[11px] text-slate-600 mt-0.5">Primary Warehouse Location</div>
                </div>
                <div>
                  <span className="text-[10px] uppercase font-bold text-slate-500 block">Receiving At:</span>
                  <div className="font-bold text-sm text-slate-900">{activeChallan.to_warehouse_name}</div>
                  <div className="text-[11px] text-slate-600 mt-0.5">Storefront / Destination Hub</div>
                </div>
              </div>

              <div className="grid grid-cols-3 gap-2 text-[11px] bg-slate-50 p-2.5 border border-slate-300 rounded font-mono">
                <div>Challan No: <strong>{activeChallan.transfer_number}</strong></div>
                <div>Date: <strong>{activeChallan.transfer_date}</strong></div>
                <div>Status: <strong className="text-emerald-700">{activeChallan.status}</strong></div>
              </div>

              {activeChallan.notes && (
                <div className="text-[11px] text-slate-700 italic bg-amber-50 p-2 border border-amber-200 rounded">
                  Notes / Vehicle: {activeChallan.notes}
                </div>
              )}

              <table className="w-full border-collapse border border-slate-300 text-xs">
                <thead className="bg-slate-100 font-bold text-slate-700">
                  <tr>
                    <th className="border border-slate-300 p-2 text-center w-8">#</th>
                    <th className="border border-slate-300 p-2">Item Description</th>
                    <th className="border border-slate-300 p-2 w-28">SKU</th>
                    <th className="border border-slate-300 p-2 w-20 text-center">UOM</th>
                    <th className="border border-slate-300 p-2 w-24 text-right">Quantity</th>
                  </tr>
                </thead>
                <tbody>
                  {(activeChallan.items || []).map((it, idx) => (
                    <tr key={idx}>
                      <td className="border border-slate-300 p-2 text-center font-mono">{idx + 1}</td>
                      <td className="border border-slate-300 p-2 font-semibold text-slate-900">{it.product_name}</td>
                      <td className="border border-slate-300 p-2 font-mono">{it.sku}</td>
                      <td className="border border-slate-300 p-2 text-center font-mono">{it.uom}</td>
                      <td className="border border-slate-300 p-2 text-right font-mono font-bold text-blue-700">
                        {it.quantity}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>

              <div className="grid grid-cols-2 gap-8 pt-8 text-[11px] text-center">
                <div className="border-t border-slate-400 pt-2">
                  <span className="font-bold text-slate-800">Dispatch Godown Manager</span>
                  <div className="text-[10px] text-slate-500">Signature & Stamp</div>
                </div>
                <div className="border-t border-slate-400 pt-2">
                  <span className="font-bold text-slate-800">Receiving Godown In-Charge</span>
                  <div className="text-[10px] text-slate-500">Signature & Verification</div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
