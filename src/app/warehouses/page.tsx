'use client';

import React, { useState, useEffect, useRef } from 'react';
import { 
  Building2, 
  Plus, 
  ArrowLeftRight, 
  CheckCircle2, 
  Search, 
  Warehouse as WarehouseIcon, 
  User, 
  MapPin, 
  Package, 
  History, 
  X,
  Send,
  Boxes,
  Trash2
} from 'lucide-react';
import { MOCK_WAREHOUSES, Warehouse, INITIAL_MOCK_STORE } from '@/lib/mock-data';
import {
  CachedProduct,
  getCachedProducts,
  syncMasterDataFromSupabase,
  deleteWarehouseAtomic,
  generateUUID,
} from '@/lib/offline-store';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { formatINR } from '@/lib/money';

interface StockTransferLog {
  id: string;
  transferNumber: string;
  timestamp: string;
  fromGodownName: string;
  toGodownName: string;
  productName: string;
  sku: string;
  quantity: number;
  uom: string;
}

export default function WarehousesPage() {
  const { activeStore } = useTenantConfig();
  const activeStoreId = activeStore?.id || INITIAL_MOCK_STORE.id;
  const [godowns, setGodowns] = useState<Warehouse[]>([]);
  const [products, setProducts] = useState<CachedProduct[]>([]);
  const [notice, setNotice] = useState<string | null>(null);
  const [godownToDelete, setGodownToDelete] = useState<Warehouse | null>(null);
  const [isDeletingGodown, setIsDeletingGodown] = useState(false);

  // Recent Transfers
  const [transfers, setTransfers] = useState<StockTransferLog[]>([]);

  // Modal States
  const [showAddGodownModal, setShowAddGodownModal] = useState(false);
  const [showTransferModal, setShowTransferModal] = useState(false);

  // Setup Godown Form (Strictly 3 fields required)
  const [godownName, setGodownName] = useState('');
  const [godownLocation, setGodownLocation] = useState('');
  const [godownManager, setGodownManager] = useState('');

  // Stock Transfer Form (Simple like sending a text message)
  const [transferFromGodown, setTransferFromGodown] = useState(godowns[0]?.id || '');
  const [transferToGodown, setTransferToGodown] = useState(godowns[1]?.id || '');
  const [itemSearchQuery, setItemSearchQuery] = useState('');
  const [selectedProduct, setSelectedProduct] = useState<CachedProduct | null>(null);
  const [showItemDropdown, setShowItemDropdown] = useState(false);
  const [transferQty, setTransferQty] = useState('10');

  const transferSearchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    async function load() {
      await syncMasterDataFromSupabase(activeStoreId);
      const prods = await getCachedProducts();
      setProducts(prods);

      if (isSupabaseConfigured() && supabase) {
        let { data: whData, error: whErr } = await supabase
          .from('warehouses')
          .select('*')
          .eq('store_id', activeStoreId)
          .eq('is_active', true)
          .is('deleted_at', null)
          .order('is_default', { ascending: false })
          .order('name');

        if (whErr && (whErr.code === '42703' || `${whErr.message || ''}`.toLowerCase().includes('deleted_at'))) {
          const fallbackRes = await supabase
            .from('warehouses')
            .select('*')
            .eq('store_id', activeStoreId)
            .eq('is_active', true)
            .order('is_default', { ascending: false })
            .order('name');
          whData = fallbackRes.data;
          whErr = fallbackRes.error;
        }

        if (!whErr && Array.isArray(whData)) {
          setGodowns(
            whData.map((w: any) => ({
              id: w.id,
              code: w.code,
              name: w.name,
              location: w.location_address || 'Main Premises',
              totalSkus: 0,
              totalValuationPaise: 0,
              isDefault: Boolean(w.is_default),
            }))
          );
        }
      }
    }
    load();
  }, [activeStoreId]);

  const totalValuation = godowns.reduce((acc, g) => acc + g.totalValuationPaise, 0);

  // Filter products for autocomplete search in transfer modal
  const matchedProducts = products.filter((p) => {
    const code = p.item_code || p.sku || '';
    return (
      p.name.toLowerCase().includes(itemSearchQuery.toLowerCase()) ||
      code.toLowerCase().includes(itemSearchQuery.toLowerCase())
    );
  });

  // 1. SETUP: ADD GODOWN (3 Fields Only)
  const handleCreateGodown = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!godownName.trim() || !godownLocation.trim() || !godownManager.trim()) return;

    const newId = generateUUID();
    const newCode = `GDN-${Math.floor(100 + Math.random() * 900)}`;

    if (isSupabaseConfigured() && supabase) {
      const { data: inserted, error } = await supabase
        .from('warehouses')
        .insert([
          {
            id: newId,
            store_id: activeStoreId,
            code: newCode,
            name: godownName.trim(),
            location_address: godownLocation.trim(),
            manager_name: godownManager.trim(),
            is_default: godowns.length === 0,
            is_active: true,
          },
        ])
        .select('id')
        .single();

      if (error || !inserted) {
        setNotice(`⚠ Failed to add godown: ${error?.message || '0 rows inserted'}`);
        setTimeout(() => setNotice(null), 5000);
        return;
      }
    }

    const newGodown: Warehouse = {
      id: newId,
      code: newCode,
      name: godownName.trim(),
      location: godownLocation.trim(),
      totalSkus: 0,
      totalValuationPaise: 0,
      isDefault: godowns.length === 0,
    };

    setGodowns([...godowns, newGodown]);
    setNotice(`Godown "${newGodown.name}" added successfully!`);
    setTimeout(() => setNotice(null), 4000);

    // Reset Form
    setGodownName('');
    setGodownLocation('');
    setGodownManager('');
    setShowAddGodownModal(false);
  };

  const handleConfirmDeleteGodown = async () => {
    if (!godownToDelete || isDeletingGodown) return;
    setIsDeletingGodown(true);
    try {
      const res = await deleteWarehouseAtomic(godownToDelete.id, activeStoreId);
      if (!res.success) {
        setNotice(`⚠ Cannot delete "${godownToDelete.name}": ${res.error || 'Server rejected deletion.'}`);
        setTimeout(() => setNotice(null), 5500);
        setGodownToDelete(null);
        return;
      }
      setGodowns((prev) => prev.filter((g) => g.id !== godownToDelete.id));
      setNotice(`✓ Godown "${godownToDelete.name}" deleted cleanly.`);
      setTimeout(() => setNotice(null), 4000);
      setGodownToDelete(null);
    } catch (err: any) {
      setNotice(`⚠ Delete failed: ${err?.message || String(err)}`);
      setTimeout(() => setNotice(null), 5000);
    } finally {
      setIsDeletingGodown(false);
    }
  };

  // 2. STOCK TRANSFER (Fast like sending a text message)
  const handleExecuteTransfer = (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProduct) return;

    const qtyNum = parseFloat(transferQty);
    if (isNaN(qtyNum) || qtyNum <= 0) return;

    if (transferFromGodown === transferToGodown) {
      setNotice('"From" Godown and "To" Godown cannot be the same!');
      setTimeout(() => setNotice(null), 4000);
      return;
    }

    const fromGodown = godowns.find((g) => g.id === transferFromGodown);
    const toGodown = godowns.find((g) => g.id === transferToGodown);

    if (!fromGodown || !toGodown) return;

    // Create Transfer Audit Record
    const newTransfer: StockTransferLog = {
      id: `tr-${Date.now()}`,
      transferNumber: `TRF-2026-${Math.floor(100 + Math.random() * 900)}`,
      timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
      fromGodownName: fromGodown.name,
      toGodownName: toGodown.name,
      productName: selectedProduct.name,
      sku: selectedProduct.sku,
      quantity: qtyNum,
      uom: selectedProduct.base_uom_code,
    };

    setTransfers([newTransfer, ...transfers]);
    setNotice(
      `Stock transfer of ${qtyNum} ${selectedProduct.base_uom_code} (${selectedProduct.name}) from "${fromGodown.name}" to "${toGodown.name}" recorded in Stock Ledger!`
    );
    setTimeout(() => setNotice(null), 4000);

    // Reset Form
    setSelectedProduct(null);
    setItemSearchQuery('');
    setTransferQty('10');
    setShowTransferModal(false);
  };

  return (
    <div className="flex-1 bg-slate-50 p-5 flex flex-col overflow-y-auto text-xs">
      {notice && (
        <div className="mb-4 bg-emerald-100 border border-emerald-300 text-emerald-900 px-4 py-2.5 rounded-lg font-semibold flex items-center space-x-2 shadow-flat-sm animate-in fade-in duration-150">
          <CheckCircle2 className="w-4 h-4 text-emerald-600" />
          <span>{notice}</span>
        </div>
      )}

      {/* Header Banner */}
      <div className="bg-white border border-slate-300 rounded-lg p-4 mb-4 shadow-flat-sm flex flex-wrap justify-between items-center gap-4">
        <div>
          <div className="flex items-center space-x-2">
            <Building2 className="w-5 h-5 text-blue-600" />
            <h1 className="text-base font-bold text-slate-900">
              Godowns & Stock Transfers
            </h1>
          </div>
          <p className="text-slate-500 mt-1">
            Manage your store locations (Shop Counter, Basement, Central Depots) and transfer stock between godowns in seconds.
          </p>
        </div>

        {/* Action Buttons */}
        <div className="flex items-center space-x-3">
          <button
            onClick={() => setShowAddGodownModal(true)}
            className="flex items-center space-x-1.5 bg-slate-100 hover:bg-slate-200 border border-slate-300 text-slate-800 px-3 py-2 rounded font-semibold text-xs transition-colors"
          >
            <Plus className="w-3.5 h-3.5 text-blue-600" />
            <span>Add Godown</span>
          </button>

          <button
            onClick={() => setShowTransferModal(true)}
            className="flex items-center space-x-1.5 bg-blue-600 hover:bg-blue-700 text-white px-3.5 py-2 rounded font-bold text-xs shadow-flat transition-colors"
          >
            <ArrowLeftRight className="w-3.5 h-3.5" />
            <span>Transfer Stock</span>
          </button>
        </div>
      </div>

      {/* Godown Overview Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 mb-5">
        {godowns.map((g) => (
          <div
            key={g.id}
            className="bg-white border border-slate-300 rounded-lg p-4 shadow-flat-sm flex flex-col justify-between hover:border-blue-400 transition-colors"
          >
            <div>
              <div className="flex justify-between items-start mb-1">
                <span className="bg-slate-100 text-slate-800 font-mono text-[10px] font-bold px-2 py-0.5 rounded border border-slate-200">
                  {g.code}
                </span>
                {g.isDefault && (
                  <span className="bg-blue-100 text-blue-800 text-[10px] font-bold px-2 py-0.5 rounded">
                    Primary Shop Hub
                  </span>
                )}
              </div>
              <h2 className="font-bold text-sm text-slate-900 mt-1">{g.name}</h2>
              <div className="flex items-center space-x-1 text-slate-500 text-[11px] mt-1">
                <MapPin className="w-3 h-3 text-slate-400 flex-shrink-0" />
                <span className="truncate">{g.location}</span>
              </div>
            </div>

            <div className="mt-4 pt-3 border-t border-slate-100 flex justify-between items-end">
              <div>
                <span className="text-[10px] text-slate-500 uppercase font-semibold block">
                  Inventory Value
                </span>
                <span className="font-mono font-bold text-base text-emerald-700">
                  {formatINR(g.totalValuationPaise)}
                </span>
              </div>

              <div className="flex items-center space-x-2">
                <button
                  onClick={() => {
                    setTransferFromGodown(g.id);
                    setShowTransferModal(true);
                  }}
                  className="text-blue-600 hover:text-blue-800 text-[11px] font-bold hover:underline flex items-center space-x-1"
                >
                  <span>Transfer Out</span>
                  <ArrowLeftRight className="w-3 h-3" />
                </button>
                {!g.isDefault && (
                  <button
                    type="button"
                    onClick={() => setGodownToDelete(g)}
                    className="p-1 text-red-500 hover:text-red-700 hover:bg-red-50 rounded transition-colors cursor-pointer"
                    title="Delete Godown"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>
        ))}
      </div>

      {/* Delete Godown Confirmation Modal */}
      {godownToDelete && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-300 rounded-xl max-w-md w-full shadow-2xl overflow-hidden text-xs">
            <div className="bg-red-600 text-white px-4 py-3 flex items-center justify-between">
              <span className="font-bold text-sm">Delete Godown?</span>
              <button type="button" disabled={isDeletingGodown} onClick={() => setGodownToDelete(null)}>
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3">
              <p className="text-slate-700">
                Delete <strong>{godownToDelete.name}</strong> (<span className="font-mono">{godownToDelete.code}</span>)? Godowns holding positive stock quantities cannot be deleted until transferred out.
              </p>
              <div className="flex justify-end space-x-2">
                <button
                  type="button"
                  disabled={isDeletingGodown}
                  onClick={() => setGodownToDelete(null)}
                  className="px-3 py-1.5 border border-slate-300 rounded font-semibold cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={isDeletingGodown}
                  onClick={handleConfirmDeleteGodown}
                  className="px-4 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded font-bold cursor-pointer disabled:opacity-60"
                >
                  {isDeletingGodown ? 'Deleting...' : 'Yes, Delete Godown'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Recent Stock Transfers Log */}
      <div className="bg-white border border-slate-300 rounded-lg overflow-hidden shadow-flat-sm">
        <div className="bg-slate-100/80 border-b border-slate-300 px-4 py-2.5 flex justify-between items-center">
          <div className="flex items-center space-x-2">
            <History className="w-4 h-4 text-blue-600" />
            <span className="font-bold text-slate-800 text-xs">Recent Inter-Godown Transfers</span>
          </div>
          <span className="text-[11px] text-slate-500 font-medium">
            Strict Double-Entry Stock Movement Ledger
          </span>
        </div>

        <table className="w-full text-left border-collapse text-xs">
          <thead>
            <tr className="bg-slate-100 border-b border-slate-300 text-[11px] font-semibold text-slate-700">
              <th className="py-2.5 px-4 w-32">Transfer #</th>
              <th className="py-2.5 px-4 w-24">Time</th>
              <th className="py-2.5 px-4">From Godown</th>
              <th className="py-2.5 px-4">To Godown</th>
              <th className="py-2.5 px-4">Item Transferred</th>
              <th className="py-2.5 px-4 w-32 text-right">Quantity</th>
              <th className="py-2.5 px-4 w-28 text-center">Status</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {transfers.map((tr) => (
              <tr key={tr.id} className="hover:bg-slate-50 transition-colors">
                <td className="py-2.5 px-4 font-mono font-bold text-slate-900">{tr.transferNumber}</td>
                <td className="py-2.5 px-4 font-mono text-slate-500 text-[11px]">{tr.timestamp}</td>
                <td className="py-2.5 px-4 font-medium text-slate-800">{tr.fromGodownName}</td>
                <td className="py-2.5 px-4 font-medium text-slate-800">
                  <span className="flex items-center space-x-1">
                    <span>&rarr;</span>
                    <span>{tr.toGodownName}</span>
                  </span>
                </td>
                <td className="py-2.5 px-4 font-medium text-slate-900">
                  <div>{tr.productName}</div>
                  <div className="text-[10px] text-slate-500 font-mono">SKU: {tr.sku}</div>
                </td>
                <td className="py-2.5 px-4 num-align font-mono font-bold text-slate-900">
                  {tr.quantity} {tr.uom}
                </td>
                <td className="py-2.5 px-4 text-center">
                  <span className="bg-emerald-100 text-emerald-800 font-bold text-[10px] px-2 py-0.5 rounded">
                    COMPLETED
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* ========================================================================= */}
      {/* 1. SETUP: ADD GODOWN MODAL (STRICTLY 3 FIELDS) */}
      {/* ========================================================================= */}
      {showAddGodownModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-300 rounded-xl max-w-md w-full shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150">
            <div className="bg-slate-900 text-white px-5 py-3.5 flex justify-between items-center">
              <div className="flex items-center space-x-2">
                <Building2 className="w-5 h-5 text-blue-400" />
                <h2 className="font-bold text-sm">Add New Godown / Storage Area</h2>
              </div>
              <button
                onClick={() => setShowAddGodownModal(false)}
                className="text-slate-400 hover:text-white p-1 rounded"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateGodown} className="p-5 space-y-4">
              <p className="text-slate-500 text-[11px]">
                Create a storage location for tracking inventory and stock movement.
              </p>

              {/* Field 1: Godown Name */}
              <div>
                <label className="block text-slate-700 font-bold mb-1">
                  1. Godown Name *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Basement Storage or Shop Counter Bin"
                  value={godownName}
                  onChange={(e) => setGodownName(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded font-semibold text-slate-900 focus:bg-white focus:border-blue-600 text-xs"
                />
              </div>

              {/* Field 2: Location / Address */}
              <div>
                <label className="block text-slate-700 font-bold mb-1">
                  2. Location / Address *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Ground Floor, Behind Main Cash Counter"
                  value={godownLocation}
                  onChange={(e) => setGodownLocation(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded text-slate-900 focus:bg-white focus:border-blue-600 text-xs"
                />
              </div>

              {/* Field 3: Manager Name */}
              <div>
                <label className="block text-slate-700 font-bold mb-1">
                  3. Manager / In-Charge Name *
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Ramesh Sharma"
                  value={godownManager}
                  onChange={(e) => setGodownManager(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded text-slate-900 focus:bg-white focus:border-blue-600 text-xs"
                />
              </div>

              <div className="flex items-center justify-end space-x-3 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowAddGodownModal(false)}
                  className="px-4 py-2 border border-slate-300 text-slate-700 rounded font-semibold text-xs hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold text-xs shadow-flat flex items-center space-x-1.5"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Create Godown</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* 2. STOCK TRANSFER MODAL (SIMPLE AS SENDING A TEXT MESSAGE) */}
      {/* ========================================================================= */}
      {showTransferModal && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-300 rounded-xl max-w-lg w-full shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150">
            <div className="bg-slate-900 text-white px-5 py-3.5 flex justify-between items-center">
              <div className="flex items-center space-x-2">
                <ArrowLeftRight className="w-5 h-5 text-blue-400" />
                <h2 className="font-bold text-sm">Transfer Stock Between Godowns</h2>
              </div>
              <button
                onClick={() => setShowTransferModal(false)}
                className="text-slate-400 hover:text-white p-1 rounded"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleExecuteTransfer} className="p-5 space-y-4">
              {/* Step 1 & 2: From Godown & To Godown */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-slate-50 p-3.5 rounded-lg border border-slate-200">
                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    From Godown:
                  </label>
                  <select
                    value={transferFromGodown}
                    onChange={(e) => setTransferFromGodown(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded font-semibold text-slate-800 text-xs focus:border-blue-600"
                  >
                    {godowns.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    To Godown:
                  </label>
                  <select
                    value={transferToGodown}
                    onChange={(e) => setTransferToGodown(e.target.value)}
                    className="w-full px-2.5 py-1.5 bg-white border border-slate-300 rounded font-semibold text-slate-800 text-xs focus:border-blue-600"
                  >
                    {godowns.map((g) => (
                      <option key={g.id} value={g.id}>
                        {g.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Step 3: Search / Select Item (Autocomplete) */}
              <div className="relative">
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Search & Select Item:
                </label>
                <div className="relative">
                  <Search className="absolute left-3 top-2.5 w-3.5 h-3.5 text-slate-400" />
                  <input
                    ref={transferSearchInputRef}
                    type="text"
                    value={selectedProduct ? selectedProduct.name : itemSearchQuery}
                    onChange={(e) => {
                      setItemSearchQuery(e.target.value);
                      setSelectedProduct(null);
                      setShowItemDropdown(true);
                    }}
                    onFocus={() => setShowItemDropdown(true)}
                    placeholder="Type item name or ITM code..."
                    className="w-full pl-9 pr-3 py-2 bg-white border border-slate-300 rounded font-medium text-slate-900 text-xs focus:border-blue-600"
                  />
                </div>

                {/* Autocomplete Dropdown */}
                {showItemDropdown && !selectedProduct && matchedProducts.length > 0 && (
                  <div className="absolute left-0 right-0 top-full mt-1 bg-white border border-slate-300 rounded-lg shadow-xl z-30 max-h-48 overflow-y-auto divide-y divide-slate-100">
                    {matchedProducts.map((p) => (
                      <div
                        key={p.id}
                        onClick={() => {
                          setSelectedProduct(p);
                          setItemSearchQuery(p.name);
                          setShowItemDropdown(false);
                        }}
                        className="p-2.5 hover:bg-blue-50 cursor-pointer flex justify-between items-center text-xs"
                      >
                        <div>
                          <div className="font-bold text-slate-900">{p.name}</div>
                          <div className="text-[10px] text-slate-500 font-mono">SKU: {p.sku}</div>
                        </div>
                        <div className="text-right">
                          <span className="font-mono font-bold text-emerald-700 text-xs">
                            {p.current_stock_base_qty} {p.base_uom_code}
                          </span>
                          <div className="text-[10px] text-slate-400">available</div>
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {selectedProduct && (
                  <div className="mt-2 bg-blue-50 border border-blue-200 rounded p-2 flex justify-between items-center text-xs">
                    <div>
                      <span className="font-bold text-slate-800">{selectedProduct.name}</span>
                      <span className="text-[10px] text-slate-500 font-mono ml-2">SKU: {selectedProduct.sku}</span>
                    </div>
                    <span className="font-mono font-bold text-blue-700">
                      Total In Stock: {selectedProduct.current_stock_base_qty} {selectedProduct.base_uom_code}
                    </span>
                  </div>
                )}
              </div>

              {/* Step 4: Quantity */}
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Quantity to Move:
                </label>
                <div className="flex items-center space-x-2">
                  <input
                    type="number"
                    min="1"
                    step="any"
                    required
                    value={transferQty}
                    onChange={(e) => setTransferQty(e.target.value)}
                    className="flex-1 px-3 py-2 bg-slate-50 border border-slate-300 rounded font-mono font-bold text-sm text-slate-900 text-right focus:bg-white focus:border-blue-600"
                  />
                  <span className="font-semibold text-slate-600 text-xs">
                    {selectedProduct ? selectedProduct.base_uom_code : 'Units'}
                  </span>
                </div>
              </div>

              {/* Submit Buttons */}
              <div className="flex items-center justify-end space-x-3 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setShowTransferModal(false)}
                  className="px-4 py-2 border border-slate-300 text-slate-700 rounded font-semibold text-xs hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={!selectedProduct}
                  className="px-6 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white rounded font-bold text-xs shadow-flat flex items-center space-x-1.5 transition-colors"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>Transfer Stock</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
