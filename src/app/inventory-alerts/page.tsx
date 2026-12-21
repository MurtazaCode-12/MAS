'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  Package,
  ShoppingCart,
  TrendingDown,
  Search,
  Filter,
  DollarSign,
  CheckCircle2,
  RefreshCw,
  Edit2,
  Check,
  X,
  ArrowRight
} from 'lucide-react';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import { CachedProduct, getCachedProducts, cacheProducts, syncMasterDataFromSupabase } from '@/lib/offline-store';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { formatINR, computePercentagePaise } from '@/lib/money';
import { useTenantConfig } from '@/context/TenantConfigContext';
import Decimal from 'decimal.js';

interface LowStockItem extends CachedProduct {
  deficit_qty: number;
  replenishment_cost_paise: number;
  urgency: 'CRITICAL_ZERO' | 'HIGH' | 'MODERATE';
}

function InventoryAlertsPageContent() {
  const { isStockTrackingEnabled, activeStore } = useTenantConfig();
  const [products, setProducts] = useState<CachedProduct[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [urgencyFilter, setUrgencyFilter] = useState<'ALL' | 'CRITICAL_ZERO' | 'HIGH' | 'MODERATE'>('ALL');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editReorderQty, setEditReorderQty] = useState<string>('');
  const [flashMessage, setFlashMessage] = useState<string | null>(null);

  const fetchStockData = async () => {
    setLoading(true);
    try {
      await syncMasterDataFromSupabase(activeStore?.id);
      let prods = await getCachedProducts();

      if (isSupabaseConfigured() && activeStore?.id) {
        let { data, error } = await supabase
          .from('products')
          .select('*')
          .eq('store_id', activeStore.id)
          .eq('is_active', true)
          .is('deleted_at', null)
          .order('current_stock_base_qty', { ascending: true });

        if (error && (error.code === '42703' || `${error.message || ''}`.toLowerCase().includes('deleted_at'))) {
          const res = await supabase
            .from('products')
            .select('*')
            .eq('store_id', activeStore.id)
            .eq('is_active', true)
            .order('current_stock_base_qty', { ascending: true });
          data = res.data;
          error = res.error;
        }

        if (!error && data) {
          // Filter out any deleted products & merge fresh Supabase quantities
          const dbMap = new Map(data.map((d: any) => [d.id, d]));
          prods = prods
            .filter((p) => dbMap.has(p.id))
            .map((p) => {
              const dbMatch = dbMap.get(p.id);
              return {
                ...p,
                current_stock_base_qty: Number(dbMatch.current_stock_base_qty ?? 0) || 0,
                reorder_level_qty: Number(dbMatch.reorder_level_qty ?? p.reorder_level_qty ?? 10) || 10,
              };
            });
        }
      }

      setProducts(prods || []);
    } catch (err) {
      console.error('Error fetching stock alerts:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchStockData();
  }, [activeStore?.id]);

  const handleSaveReorderLevel = async (productId: string) => {
    const newLevel = parseFloat(editReorderQty);
    if (isNaN(newLevel) || newLevel < 0) {
      setFlashMessage('Reorder level must be zero or a positive number.');
      setTimeout(() => setFlashMessage(null), 3500);
      return;
    }

    const targetProd = products.find((p) => p.id === productId);
    if (!targetProd) return;

    try {
      if (isSupabaseConfigured()) {
        const { error } = await supabase
          .from('products')
          .update({ reorder_level_qty: newLevel })
          .eq('id', productId);
        if (error) {
          throw new Error([error.code, error.message, error.details].filter(Boolean).join(' — '));
        }
      }

      const updatedProd = { ...targetProd, reorder_level_qty: newLevel };
      await cacheProducts([updatedProd], { storeId: activeStore?.id, syncRemote: false });
      setProducts((prev) => prev.map((p) => (p.id === productId ? updatedProd : p)));

      setFlashMessage(`✓ Reorder threshold updated to ${newLevel}!`);
      setEditingId(null);
      setTimeout(() => setFlashMessage(null), 3000);
    } catch (err: any) {
      setFlashMessage(`Failed to update reorder level: ${err?.message || String(err)}`);
      setTimeout(() => setFlashMessage(null), 5000);
    }
  };

  // Compute Low Stock Items (suppressed cleanly when Track Stock is No)
  const lowStockItems: LowStockItem[] = !isStockTrackingEnabled
    ? []
    : (products || [])
    .filter((p) => {
      const currentStock = Number(p.current_stock_base_qty ?? 0) || 0;
      const threshold = Number(p.reorder_level_qty ?? 10) || 10;
      return currentStock <= threshold;
    })
    .map((p) => {
      const currentStock = Number(p.current_stock_base_qty ?? 0) || 0;
      const threshold = Number(p.reorder_level_qty ?? 10) || 10;
      const deficit = Math.max(0, threshold - currentStock);

      const variantRows: Array<Record<string, any>> =
        Array.isArray(p.variants) && p.variants.length > 0
          ? (p.variants as Array<Record<string, any>>)
          : [];
      const activeVariant = variantRows[0] ?? null;

      const explicitCostPaise = Number(
        activeVariant?.cost_rate_paise ??
          activeVariant?.purchase_rate_paise ??
          p.purchase_rate_paise ??
          0
      ) || 0;

      const sellingReferencePaise = Number(
        activeVariant?.tax_invoice_rate_paise ??
          activeVariant?.taxable_rate_paise ??
          activeVariant?.retail_price_paise ??
          p.taxable_rate_paise ??
          0
      ) || 0;

      const costRatePaise =
        explicitCostPaise > 0
          ? explicitCostPaise
          : sellingReferencePaise > 0
          ? computePercentagePaise(sellingReferencePaise, 75)
          : 0;

      const replenishmentPaise = new Decimal(deficit).times(costRatePaise ?? 0).round().toNumber();

      let urgency: LowStockItem['urgency'] = 'MODERATE';
      if (currentStock <= 0) {
        urgency = 'CRITICAL_ZERO';
      } else if (currentStock <= threshold / 2) {
        urgency = 'HIGH';
      }

      return {
        ...p,
        current_stock_base_qty: currentStock,
        reorder_level_qty: threshold,
        deficit_qty: deficit,
        replenishment_cost_paise: replenishmentPaise,
        urgency,
      };
    })
    .sort((a, b) => a.current_stock_base_qty - b.current_stock_base_qty);

  // Aggregated KPIs
  const totalDepletedItems = lowStockItems.length;
  const criticalZeroItems = lowStockItems.filter((i) => i.urgency === 'CRITICAL_ZERO').length;
  const totalEstimatedCapitalPaise = lowStockItems.reduce(
    (acc, i) => acc + (i.replenishment_cost_paise ?? 0),
    0
  );

  const filteredItems = lowStockItems.filter((item) => {
    const matchesUrgency = urgencyFilter === 'ALL' || item.urgency === urgencyFilter;
    const q = search.trim().toLowerCase();
    const matchesSearch =
      !q ||
      (item.name || '').toLowerCase().includes(q) ||
      (item.item_code || item.sku || '').toLowerCase().includes(q);
    return matchesUrgency && matchesSearch;
  });

  return (
    <div className="flex-1 flex flex-col bg-amber-50/50 text-slate-900 text-[15px] overflow-hidden">
      {flashMessage && (
        <div className="bg-emerald-600 text-white px-4 py-2 font-bold flex items-center justify-between select-none shadow-sm">
          <span>{flashMessage}</span>
          <button onClick={() => setFlashMessage(null)} className="text-white hover:text-emerald-200">
            &times;
          </button>
        </div>
      )}

      {/* Top Header */}
      <div className="bg-white border-b border-slate-200 px-6 py-3.5 flex items-center justify-between shadow-flat-sm">
        <div>
          <h1 className="text-base font-bold text-slate-900 flex items-center space-x-2">
            <AlertTriangle className="w-5 h-5 text-amber-500" />
            <span>Inventory Reorder & Low Stock Alerts</span>
          </h1>
          <p className="text-slate-500 text-[11px] mt-0.5">
            Real-time replenishment radar: monitors safety thresholds and prevents warehouse stock-outs.
          </p>
        </div>

        <div className="flex items-center space-x-2.5">
          <button
            onClick={fetchStockData}
            className="flex items-center space-x-1 px-3 py-1.5 border border-slate-300 rounded font-semibold text-slate-700 hover:bg-slate-50 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            <span>Refresh Stock</span>
          </button>
          <Link
            href="/purchases"
            className="flex items-center space-x-1 px-3.5 py-1.5 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold shadow-flat transition-colors"
          >
            <ShoppingCart className="w-4 h-4" />
            <span>+ Supplier Purchase Order</span>
          </Link>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="px-6 py-3 grid grid-cols-3 gap-3 border-b border-slate-200 bg-white">
        <div className="bg-amber-50/70 border border-amber-300 rounded p-2.5">
          <div className="flex items-center justify-between text-amber-800 font-bold text-[10px] uppercase">
            <span>Depleted Items (Below Threshold)</span>
            <AlertTriangle className="w-4 h-4 text-amber-600" />
          </div>
          <div className="mt-1 font-mono font-bold text-amber-900 text-xl">{totalDepletedItems}</div>
        </div>

        <div className="bg-red-50/70 border border-red-300 rounded p-2.5">
          <div className="flex items-center justify-between text-red-800 font-bold text-[10px] uppercase">
            <span>Completely Out of Stock (0 Qty)</span>
            <TrendingDown className="w-4 h-4 text-red-600" />
          </div>
          <div className="mt-1 font-mono font-bold text-red-900 text-xl">{criticalZeroItems}</div>
        </div>

        <div className="bg-blue-50/70 border border-blue-200 rounded p-2.5">
          <div className="flex items-center justify-between text-blue-800 font-bold text-[10px] uppercase">
            <span>Estimated Reorder Capital</span>
            <DollarSign className="w-4 h-4 text-blue-600" />
          </div>
          <div className="mt-1 font-mono font-bold text-blue-900 text-lg">
            {formatINR(totalEstimatedCapitalPaise)}
          </div>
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
            placeholder="Search depleted item by name or SKU..."
            className="w-full pl-8 pr-3 py-1 bg-white border border-slate-300 rounded text-xs focus:border-blue-600 focus:outline-none"
          />
        </div>

        <div className="flex items-center space-x-2">
          <span className="text-[11px] font-bold text-slate-600">Urgency:</span>
          <select
            value={urgencyFilter}
            onChange={(e) => setUrgencyFilter(e.target.value as any)}
            className="bg-white border border-slate-300 px-2.5 py-1 rounded text-xs font-semibold focus:border-blue-600 focus:outline-none"
          >
            <option value="ALL">All Low Stock Items</option>
            <option value="CRITICAL_ZERO">Critical 0 Qty</option>
            <option value="HIGH">High Deficit</option>
            <option value="MODERATE">Moderate Warning</option>
          </select>
        </div>
      </div>

      {/* Low Stock Items Table */}
      <div className="flex-1 overflow-auto px-6 py-4">
        {!isStockTrackingEnabled ? (
          <div className="bg-white border border-[#E2E8F0] rounded-md p-8 text-center space-y-2">
            <AlertTriangle className="w-8 h-8 text-amber-500 mx-auto" />
            <h2 className="text-sm font-bold text-[#0F172A]">Stock tracking is disabled for this company</h2>
            <p className="text-xs text-[#475569] max-w-md mx-auto">
              Global <strong>Track Stock</strong> is currently disabled for this organization. Low-stock alerts and stock deductions are suppressed. An Owner can review Stock Tracking under <strong>Settings &rarr; Company Profile</strong>.
            </p>
          </div>
        ) : (
        <div className="bg-white border border-[#E2E8F0] rounded-md overflow-hidden">
          <table className="w-full text-left border-collapse text-xs">
            <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569] font-semibold uppercase text-[11px] tracking-wider select-none">
              <tr>
                <th className="py-2.5 px-3 w-28">Item Code</th>
                <th className="py-2.5 px-4">Item Description</th>
                <th className="py-2.5 px-3 w-20 text-center">Unit</th>
                <th className="py-2.5 px-3 text-right bg-red-50/40">Current Stock</th>
                <th className="py-2.5 px-4 text-center w-36">Reorder Threshold</th>
                <th className="py-2.5 px-3 text-right">Deficit Qty</th>
                <th className="py-2.5 px-3 text-center">Urgency</th>
                <th className="py-2.5 px-4 text-center w-32">Quick Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E8F0]">
              {filteredItems.map((item) => (
                <tr key={item.id} className="hover:bg-[#F1F5F9] transition-colors">
                  <td className="py-3 px-3 font-mono font-semibold text-[#0F172A] tabular-nums">{item.item_code || item.sku || '—'}</td>
                  <td className="py-3 px-4 font-semibold text-[#0F172A]">{item.name}</td>
                  <td className="py-3 px-3 text-center font-mono text-[#475569]">{item.base_uom_code || 'PCS'}</td>
                  <td className="py-3 px-3 text-right font-mono font-bold bg-red-50/30">
                    <span
                      className={
                        item.current_stock_base_qty <= 0
                          ? 'text-red-700 text-[13px] font-extrabold'
                          : 'text-amber-700 font-bold'
                      }
                    >
                      {item.current_stock_base_qty}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-center">
                    {editingId === item.id ? (
                      <div className="flex items-center justify-center space-x-1">
                        <input
                          type="number"
                          step="any"
                          value={editReorderQty}
                          onChange={(e) => setEditReorderQty(e.target.value)}
                          className="w-16 px-1.5 py-0.5 border border-blue-500 rounded font-mono font-bold text-xs text-right focus:outline-none"
                        />
                        <button
                          onClick={() => handleSaveReorderLevel(item.id)}
                          className="p-1 bg-emerald-600 text-white rounded hover:bg-emerald-700"
                          title="Save"
                        >
                          <Check className="w-3 h-3" />
                        </button>
                        <button
                          onClick={() => setEditingId(null)}
                          className="p-1 bg-slate-200 text-slate-700 rounded hover:bg-slate-300"
                          title="Cancel"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      </div>
                    ) : (
                      <div
                        onClick={() => {
                          setEditingId(item.id);
                          setEditReorderQty(String(item.reorder_level_qty ?? 10));
                        }}
                        className="inline-flex items-center space-x-1 px-2 py-0.5 rounded cursor-pointer hover:bg-slate-100 text-slate-700 font-mono font-semibold"
                        title="Click to edit reorder threshold"
                      >
                        <span>{item.reorder_level_qty ?? 10}</span>
                        <Edit2 className="w-2.5 h-2.5 text-slate-400" />
                      </div>
                    )}
                  </td>
                  <td className="py-3 px-3 text-right font-mono font-bold text-red-700">
                    -{item.deficit_qty}
                  </td>
                  <td className="py-3 px-3 text-center">
                    {item.urgency === 'CRITICAL_ZERO' && (
                      <span className="inline-block bg-red-600 text-white px-2 py-0.5 rounded text-[10px] font-bold">
                        OUT OF STOCK
                      </span>
                    )}
                    {item.urgency === 'HIGH' && (
                      <span className="inline-block bg-amber-100 text-amber-800 px-2 py-0.5 rounded text-[10px] font-bold">
                        High Deficit
                      </span>
                    )}
                    {item.urgency === 'MODERATE' && (
                      <span className="inline-block bg-yellow-100 text-yellow-800 px-2 py-0.5 rounded text-[10px] font-bold">
                        Warning
                      </span>
                    )}
                  </td>
                  <td className="py-3 px-4 text-center">
                    <Link
                      href={`/purchases?reorder_item=${encodeURIComponent(item.name)}&qty=${item.deficit_qty || 20}`}
                      className="inline-flex items-center space-x-1 px-2.5 py-1 bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 rounded font-bold text-[11px] transition-colors"
                    >
                      <ShoppingCart className="w-3 h-3" />
                      <span>+ Reorder</span>
                    </Link>
                  </td>
                </tr>
              ))}

              {filteredItems.length === 0 && (
                <tr>
                  <td colSpan={8} className="py-12 text-center text-slate-500">
                    <CheckCircle2 className="w-8 h-8 text-emerald-500 mx-auto mb-2" />
                    <p className="font-bold text-slate-700">All inventory levels are healthy!</p>
                    <p className="text-[11px] text-slate-400 mt-0.5">
                      No products are currently below their reorder threshold.
                    </p>
                  </td>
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

export default function InventoryAlertsPage() {
  return (
    <ModuleErrorBoundary moduleName="Inventory Alerts">
      <InventoryAlertsPageContent />
    </ModuleErrorBoundary>
  );
}
