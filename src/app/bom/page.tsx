'use client';

import React, { useState, useEffect, useRef } from 'react';
import { 
  PackageOpen, 
  Plus, 
  Search, 
  CheckCircle2, 
  AlertTriangle, 
  Trash2, 
  Hammer, 
  TrendingUp, 
  TrendingDown, 
  Boxes, 
  Sparkles,
  ArrowRight,
  Layers,
  X,
  PackageCheck
} from 'lucide-react';
import { CachedProduct, getCachedProducts, cacheProducts, syncMasterDataFromSupabase } from '@/lib/offline-store';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { formatINR, toPaise, toRupees, computePercentagePaise } from '@/lib/money';

interface BundleComponent {
  productId: string;
  sku: string;
  name: string;
  qty: number;
  unitCostPaise: number;
  currentStock: number;
  uom: string;
}

interface Bundle {
  id: string;
  sku: string;
  name: string;
  sellingPricePaise: number;
  assembledStock: number;
  components: BundleComponent[];
}

export default function BundlesPage() {
  const [products, setProducts] = useState<CachedProduct[]>([]);
  const [bundles, setBundles] = useState<Bundle[]>([
    {
      id: 'bndl-1',
      sku: 'BNDL-HOME-WIRING',
      name: 'Complete 2-BHK Home Wiring Combo Pack',
      sellingPricePaise: 1150000, // ₹ 11,500
      assembledStock: 12,
      components: [
        {
          productId: '10000000-0000-0000-0000-000000000002',
          sku: 'WIR-1.5-RED',
          name: 'Polycab 1.5 sqmm Flame Retardant Wire (Red 90m)',
          qty: 2,
          unitCostPaise: 145000,
          currentStock: 240,
          uom: 'COIL',
        },
        {
          productId: '10000000-0000-0000-0000-000000000003',
          sku: 'SW-MOD-6A',
          name: 'Anchor Roma 6A 1-Way Modular Switch',
          qty: 12,
          unitCostPaise: 2800,
          currentStock: 1250,
          uom: 'PCS',
        },
        {
          productId: '10000000-0000-0000-0000-000000000001',
          sku: 'SKU-BULB-12W',
          name: 'Havells 12W LED Cool Day Bulb (B22)',
          qty: 6,
          unitCostPaise: 8200,
          currentStock: 1440,
          uom: 'PCS',
        },
      ],
    },
    {
      id: 'bndl-2',
      sku: 'BNDL-DIWALI-GIFT',
      name: 'Diwali Smart Lighting Hamper Pack',
      sellingPricePaise: 249900, // ₹ 2,499
      assembledStock: 25,
      components: [
        {
          productId: '10000000-0000-0000-0000-000000000001',
          sku: 'SKU-BULB-12W',
          name: 'Havells 12W LED Cool Day Bulb (B22)',
          qty: 4,
          unitCostPaise: 8200,
          currentStock: 1440,
          uom: 'PCS',
        },
        {
          productId: '10000000-0000-0000-0000-000000000003',
          sku: 'SW-MOD-6A',
          name: 'Anchor Roma 6A 1-Way Modular Switch',
          qty: 4,
          unitCostPaise: 2800,
          currentStock: 1250,
          uom: 'PCS',
        },
      ],
    },
  ]);

  const [notice, setNotice] = useState<string | null>(null);

  // Bundle Builder State
  const [showBuilder, setShowBuilder] = useState(false);
  const [bundleName, setBundleName] = useState('');
  const [bundleSku, setBundleSku] = useState('');
  const [bundleSellingPriceRupees, setBundleSellingPriceRupees] = useState('');
  const [recipeItems, setRecipeItems] = useState<BundleComponent[]>([]);

  // Item Search Autocomplete in Recipe Builder
  const [itemSearch, setItemSearch] = useState('');
  const [showItemDropdown, setShowItemDropdown] = useState(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Assemble Pack Modal State
  const [assemblingBundle, setAssemblingBundle] = useState<Bundle | null>(null);
  const [packQuantity, setPackQuantity] = useState('5');

  useEffect(() => {
    async function load() {
      await syncMasterDataFromSupabase();
      const prods = await getCachedProducts();
      setProducts(prods);
    }
    load();
  }, []);

  // Filtered catalog items for recipe picker
  const filteredProducts = products.filter((p) => {
    const code = p.item_code || p.sku || '';
    return (
      p.name.toLowerCase().includes(itemSearch.toLowerCase()) ||
      code.toLowerCase().includes(itemSearch.toLowerCase())
    );
  });

  // Add Item to Recipe
  const handleAddItemToRecipe = (prod: CachedProduct) => {
    // If already in recipe, increment qty
    const existing = recipeItems.find((it) => it.productId === prod.id);
    if (existing) {
      setRecipeItems(
        recipeItems.map((it) => (it.productId === prod.id ? { ...it, qty: it.qty + 1 } : it))
      );
    } else {
      const defaultTier = prod.tiers.find((t) => t.is_default_sales_uom) || prod.tiers[0];
      const estimatedCostPaise = computePercentagePaise(defaultTier.wholesale_price_paise, 85);

      const newItem: BundleComponent = {
        productId: prod.id,
        sku: prod.sku,
        name: prod.name,
        qty: 1,
        unitCostPaise: estimatedCostPaise,
        currentStock: prod.current_stock_base_qty,
        uom: prod.base_uom_code,
      };
      setRecipeItems([...recipeItems, newItem]);
    }
    setItemSearch('');
    setShowItemDropdown(false);
    searchInputRef.current?.focus();
  };

  const handleUpdateItemQty = (productId: string, newQty: number) => {
    if (newQty <= 0) {
      setRecipeItems(recipeItems.filter((it) => it.productId !== productId));
    } else {
      setRecipeItems(
        recipeItems.map((it) => (it.productId === productId ? { ...it, qty: newQty } : it))
      );
    }
  };

  const handleRemoveFromRecipe = (productId: string) => {
    setRecipeItems(recipeItems.filter((it) => it.productId !== productId));
  };

  // Recipe Cost & Profit Computations
  const totalCostOfContentsPaise = recipeItems.reduce(
    (acc, it) => acc + it.unitCostPaise * it.qty,
    0
  );
  const bundleSellingPricePaise = toPaise(bundleSellingPriceRupees);
  const grossProfitPaise = bundleSellingPricePaise - totalCostOfContentsPaise;
  const isProfitable = grossProfitPaise >= 0;
  const profitMarginPercent =
    bundleSellingPricePaise > 0
      ? ((grossProfitPaise / bundleSellingPricePaise) * 100).toFixed(1)
      : '0';

  // Save Bundle
  const handleSaveBundle = (e: React.FormEvent) => {
    e.preventDefault();
    if (!bundleName.trim() || recipeItems.length === 0 || bundleSellingPricePaise <= 0) return;

    const newBundle: Bundle = {
      id: `bndl-${Date.now()}`,
      sku: bundleSku.trim() || `BNDL-${Math.floor(1000 + Math.random() * 9000)}`,
      name: bundleName.trim(),
      sellingPricePaise: bundleSellingPricePaise,
      assembledStock: 0,
      components: recipeItems,
    };

    setBundles([newBundle, ...bundles]);
    setNotice(`Bundle "${newBundle.name}" created! You can now assemble units whenever needed.`);
    setTimeout(() => setNotice(null), 4000);

    // Reset Builder
    setBundleName('');
    setBundleSku('');
    setBundleSellingPriceRupees('');
    setRecipeItems([]);
    setShowBuilder(false);
  };

  // Assemble Units Handler
  const handleConfirmAssemble = async () => {
    if (!assemblingBundle) return;
    const unitsToPack = parseInt(packQuantity, 10);
    if (isNaN(unitsToPack) || unitsToPack <= 0) return;

    // Check component availability
    let insufficient = false;
    let missingItem = '';

    for (const comp of assemblingBundle.components) {
      const prod = products.find((p) => p.id === comp.productId);
      const needed = comp.qty * unitsToPack;
      if (prod && prod.current_stock_base_qty < needed) {
        insufficient = true;
        missingItem = `${prod.name} (Need: ${needed}, In Stock: ${prod.current_stock_base_qty})`;
        break;
      }
    }

    if (insufficient) {
      setNotice(`Cannot assemble: Not enough raw stock for ${missingItem}`);
      setTimeout(() => setNotice(null), 4000);
      return;
    }

    // Deduct component stock (DB-first on modified products only)
    const changedProducts: CachedProduct[] = [];
    const updatedProducts = products.map((prod) => {
      const comp = assemblingBundle.components.find((c) => c.productId === prod.id);
      if (comp) {
        const nextProd = {
          ...prod,
          current_stock_base_qty: prod.current_stock_base_qty - comp.qty * unitsToPack,
        };
        changedProducts.push(nextProd);
        return nextProd;
      }
      return prod;
    });

    try {
      if (changedProducts.length > 0) {
        await cacheProducts(changedProducts);
      }
      setProducts(updatedProducts);
    } catch (err: any) {
      setNotice(`Failed updating component stock in database: ${err?.message || String(err)}`);
      setTimeout(() => setNotice(null), 5000);
      return;
    }

    // Increase bundle stock
    setBundles(
      bundles.map((b) =>
        b.id === assemblingBundle.id
          ? { ...b, assembledStock: b.assembledStock + unitsToPack }
          : b
      )
    );

    setNotice(
      `Successfully assembled ${unitsToPack} units of "${assemblingBundle.name}"! Raw component stock deducted and Finished Bundle added to inventory.`
    );
    setTimeout(() => setNotice(null), 4000);
    setAssemblingBundle(null);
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
            <PackageOpen className="w-5 h-5 text-blue-600" />
            <h1 className="text-base font-bold text-slate-900">
              Bundles & Combo Packs (Item Assembly)
            </h1>
          </div>
          <p className="text-slate-500 mt-1">
            Create multi-item combo packs (e.g. Diwali Gift Hamper, Desktop PC Setup, Wiring Kits). Automatically calculates contents cost so you know your profit margin before selling.
          </p>
        </div>

        <button
          onClick={() => setShowBuilder(!showBuilder)}
          className={`flex items-center space-x-1.5 px-3.5 py-2 rounded font-bold text-xs shadow-flat transition-colors ${
            showBuilder
              ? 'bg-slate-700 text-white'
              : 'bg-blue-600 hover:bg-blue-700 text-white'
          }`}
        >
          {showBuilder ? <X className="w-4 h-4" /> : <Plus className="w-4 h-4" />}
          <span>{showBuilder ? 'Cancel Bundle Builder' : 'Create New Bundle'}</span>
        </button>
      </div>

      {/* ========================================================================= */}
      {/* 2. THE "CREATE BUNDLE" FLOW (TOP: DEFINITION, BOTTOM: RECIPE + COST HELPER) */}
      {/* ========================================================================= */}
      {showBuilder && (
        <div className="bg-white border-2 border-blue-500 rounded-xl p-5 mb-5 shadow-lg animate-in zoom-in-95 duration-150">
          <div className="flex justify-between items-center pb-3 border-b border-slate-200 mb-4">
            <div className="flex items-center space-x-2">
              <Sparkles className="w-5 h-5 text-blue-600" />
              <h2 className="font-bold text-sm text-slate-900">
                New Bundle / Combo Pack Builder
              </h2>
            </div>
            <span className="text-slate-500 text-[11px]">
              Combine individual items into a single profitable selling pack
            </span>
          </div>

          <form onSubmit={handleSaveBundle} className="space-y-4">
            {/* TOP SECTION: Define Bundle Name & Selling Price */}
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 shadow-flat-sm">
              <h3 className="font-bold text-xs text-slate-800 mb-2.5 pb-1 border-b border-slate-200">
                1. Bundle Identity & Target Price
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div className="sm:col-span-2">
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Bundle / Combo Name *
                  </label>
                  <input
                    type="text"
                    required
                    placeholder="e.g. Diwali Gift Hamper or Room Wiring Kit"
                    value={bundleName}
                    onChange={(e) => setBundleName(e.target.value)}
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded text-xs font-semibold text-slate-900 focus:border-blue-600 focus:outline-none"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Final Selling Price (₹) *
                  </label>
                  <input
                    type="number"
                    step="any"
                    required
                    placeholder="e.g. 2499"
                    value={bundleSellingPriceRupees}
                    onChange={(e) => setBundleSellingPriceRupees(e.target.value)}
                    className="w-full px-3 py-1.5 bg-white border border-slate-300 rounded text-xs font-mono font-bold text-emerald-700 text-right focus:border-blue-600 focus:outline-none text-sm"
                  />
                </div>
              </div>
            </div>

            {/* BOTTOM SECTION: The Recipe (Search & Add Items) */}
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-4 shadow-flat-sm">
              <div className="flex justify-between items-center mb-2.5 pb-1 border-b border-slate-200">
                <h3 className="font-bold text-xs text-slate-800">
                  2. The Recipe: Items Inside the Bundle
                </h3>
                <span className="text-[11px] text-slate-500">
                  Search and add the items that go into this package
                </span>
              </div>

              {/* Autocomplete Search Bar */}
              <div className="relative mb-3">
                <Search className="absolute left-3 top-2.5 w-4 h-4 text-slate-400" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={itemSearch}
                  onChange={(e) => {
                    setItemSearch(e.target.value);
                    setShowItemDropdown(true);
                  }}
                  onFocus={() => setShowItemDropdown(true)}
                  placeholder="Type item name or ITM code to add to recipe..."
                  className="w-full pl-9 pr-3 py-2 bg-white border border-slate-300 rounded-lg text-xs font-medium focus:border-blue-600 focus:outline-none shadow-flat-sm"
                />

                {/* Dropdown Results */}
                {showItemDropdown && itemSearch && filteredProducts.length > 0 && (
                  <div className="absolute left-0 right-0 top-full mt-1 bg-white border border-slate-300 rounded-lg shadow-xl z-30 max-h-56 overflow-y-auto divide-y divide-slate-100">
                    {filteredProducts.map((p) => {
                      const defaultTier = p.tiers.find((t) => t.is_default_sales_uom) || p.tiers[0];
                      const estCost = computePercentagePaise(defaultTier.wholesale_price_paise, 85);

                      return (
                        <div
                          key={p.id}
                          onClick={() => handleAddItemToRecipe(p)}
                          className="p-2.5 flex items-center justify-between hover:bg-blue-50 cursor-pointer transition-colors"
                        >
                          <div>
                            <div className="font-bold text-slate-900 text-xs">{p.name}</div>
                            <div className="text-[10px] text-slate-500 space-x-2">
                              <span>SKU: {p.sku}</span>
                              <span>In Stock: {p.current_stock_base_qty} {p.base_uom_code}</span>
                            </div>
                          </div>
                          <div className="text-right">
                            <span className="font-mono font-bold text-slate-800 text-xs">
                              {formatINR(estCost)}
                            </span>
                            <div className="text-[10px] text-slate-400">est. cost</div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Recipe Items Table */}
              {recipeItems.length === 0 ? (
                <div className="bg-white border border-dashed border-slate-300 rounded-lg p-6 text-center text-slate-400 text-xs">
                  <Boxes className="w-8 h-8 text-slate-300 mx-auto mb-1" />
                  <p className="font-medium text-slate-600">No items added to this bundle yet</p>
                  <p className="text-[11px] mt-0.5">
                    Use the search bar above to pick items (e.g., 1x Shampoo, 2x Soap, 1x Box)
                  </p>
                </div>
              ) : (
                <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
                  <table className="w-full text-left border-collapse text-xs">
                    <thead className="bg-slate-100 border-b border-slate-200 text-[11px] font-semibold text-slate-700">
                      <tr>
                        <th className="py-2 px-3">Item Description</th>
                        <th className="py-2 px-3 w-28 text-center">Unit Cost (₹)</th>
                        <th className="py-2 px-3 w-32 text-center">Quantity</th>
                        <th className="py-2 px-3 w-32 text-right">Subtotal Cost (₹)</th>
                        <th className="py-2 px-3 w-12 text-center">Del</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 font-mono">
                      {recipeItems.map((item) => (
                        <tr key={item.productId} className="hover:bg-slate-50">
                          <td className="py-2 px-3 font-sans">
                            <div className="font-semibold text-slate-900">{item.name}</div>
                            <div className="text-[10px] text-slate-400">SKU: {item.sku}</div>
                          </td>
                          <td className="py-2 px-3 text-center num-align text-slate-700">
                            {formatINR(item.unitCostPaise, false)}
                          </td>
                          <td className="py-2 px-3 text-center">
                            <div className="flex items-center justify-center space-x-1 font-sans">
                              <button
                                type="button"
                                onClick={() => handleUpdateItemQty(item.productId, item.qty - 1)}
                                className="w-5 h-5 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded font-bold text-xs"
                              >
                                -
                              </button>
                              <input
                                type="number"
                                min="1"
                                value={item.qty}
                                onChange={(e) =>
                                  handleUpdateItemQty(item.productId, parseInt(e.target.value, 10) || 1)
                                }
                                className="w-12 text-center py-0.5 bg-slate-50 border border-slate-300 rounded font-mono font-bold text-xs"
                              />
                              <button
                                type="button"
                                onClick={() => handleUpdateItemQty(item.productId, item.qty + 1)}
                                className="w-5 h-5 bg-slate-200 hover:bg-slate-300 text-slate-800 rounded font-bold text-xs"
                              >
                                +
                              </button>
                              <span className="text-[10px] text-slate-500 ml-1">{item.uom}</span>
                            </div>
                          </td>
                          <td className="py-2 px-3 num-align font-bold text-slate-900">
                            {formatINR(item.unitCostPaise * item.qty, false)}
                          </td>
                          <td className="py-2 px-3 text-center">
                            <button
                              type="button"
                              onClick={() => handleRemoveFromRecipe(item.productId)}
                              className="text-slate-400 hover:text-red-600 p-1"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>

            {/* VISUAL HELPER: PROFITABILITY & TOTAL COST OF CONTENTS */}
            <div
              className={`p-4 rounded-xl border-2 flex flex-wrap items-center justify-between gap-4 transition-colors ${
                isProfitable
                  ? 'bg-emerald-50 border-emerald-400 text-emerald-900'
                  : 'bg-red-50 border-red-400 text-red-900'
              }`}
            >
              <div className="flex items-center space-x-4">
                <div>
                  <span className="text-[10px] uppercase font-semibold text-slate-600 block">
                    Total Cost of Contents:
                  </span>
                  <span className="font-mono font-bold text-base text-slate-900">
                    {formatINR(totalCostOfContentsPaise)}
                  </span>
                </div>

                <div className="text-slate-400 font-bold">&rarr;</div>

                <div>
                  <span className="text-[10px] uppercase font-semibold text-slate-600 block">
                    Your Bundle Selling Price:
                  </span>
                  <span className="font-mono font-bold text-base text-blue-700">
                    {formatINR(bundleSellingPricePaise)}
                  </span>
                </div>
              </div>

              {/* Profit Indicator */}
              <div className="flex items-center space-x-3">
                <div className="text-right">
                  <span className="text-[10px] uppercase font-bold block">
                    {isProfitable ? 'Gross Profit Margin' : 'Loss Alert!'}
                  </span>
                  <div className="flex items-center space-x-1 font-mono font-bold text-sm">
                    {isProfitable ? (
                      <>
                        <TrendingUp className="w-4 h-4 text-emerald-700" />
                        <span className="text-emerald-800">
                          +{formatINR(grossProfitPaise)} ({profitMarginPercent}%)
                        </span>
                      </>
                    ) : (
                      <>
                        <AlertTriangle className="w-4 h-4 text-red-700" />
                        <span className="text-red-700">
                          {formatINR(grossProfitPaise)} (Selling below cost)
                        </span>
                      </>
                    )}
                  </div>
                </div>

                <button
                  type="submit"
                  disabled={recipeItems.length === 0 || bundleSellingPricePaise <= 0}
                  className="bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white font-bold py-2 px-5 rounded-lg text-xs shadow-flat transition-colors flex items-center space-x-1.5"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>Save Bundle Recipe</span>
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* ========================================================================= */}
      {/* ACTIVE BUNDLES LIST & ASSEMBLY CARDS */}
      {/* ========================================================================= */}
      <div className="space-y-4">
        {bundles.map((bundle) => {
          const costOfContentsPaise = bundle.components.reduce(
            (acc, it) => acc + it.unitCostPaise * it.qty,
            0
          );
          const profitPaise = bundle.sellingPricePaise - costOfContentsPaise;
          const margin = ((profitPaise / bundle.sellingPricePaise) * 100).toFixed(1);

          return (
            <div
              key={bundle.id}
              className="bg-white border border-slate-300 rounded-lg overflow-hidden shadow-flat-sm"
            >
              {/* Card Header */}
              <div className="bg-slate-100/80 border-b border-slate-200 px-4 py-3 flex flex-wrap justify-between items-center gap-3">
                <div className="flex items-center space-x-3">
                  <span className="font-mono font-bold bg-blue-600 text-white text-xs px-2 py-0.5 rounded">
                    {bundle.sku}
                  </span>
                  <span className="font-bold text-sm text-slate-900">{bundle.name}</span>
                  <span className="text-slate-400">|</span>
                  <span className="text-slate-600 text-xs font-medium">
                    Ready in Stock:{' '}
                    <strong className="font-mono text-emerald-700">{bundle.assembledStock} Units</strong>
                  </span>
                </div>

                {/* Right Header Pricing & Assemble Action */}
                <div className="flex items-center space-x-4">
                  <div className="text-right">
                    <span className="text-[10px] text-slate-500 block">Selling Price:</span>
                    <span className="font-mono font-bold text-sm text-blue-700">
                      {formatINR(bundle.sellingPricePaise)}
                    </span>
                  </div>

                  <div className="text-right">
                    <span className="text-[10px] text-slate-500 block">Profit per Pack:</span>
                    <span className="font-mono font-bold text-xs text-emerald-700">
                      +{formatINR(profitPaise)} ({margin}%)
                    </span>
                  </div>

                  {/* 1-Click Assemble / Pack Button */}
                  <button
                    onClick={() => {
                      setAssemblingBundle(bundle);
                      setPackQuantity('5');
                    }}
                    className="bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-1.5 rounded font-bold text-xs flex items-center space-x-1.5 shadow-flat transition-colors"
                  >
                    <Hammer className="w-3.5 h-3.5" />
                    <span>Assemble / Pack Units</span>
                  </button>
                </div>
              </div>

              {/* Components List */}
              <div className="p-4">
                <h4 className="font-bold text-slate-700 text-[11px] mb-2 flex items-center space-x-1.5">
                  <Boxes className="w-3.5 h-3.5 text-blue-600" />
                  <span>Items Contained in 1x Pack:</span>
                </h4>

                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                  {bundle.components.map((comp, idx) => (
                    <div
                      key={idx}
                      className="bg-slate-50 border border-slate-200 rounded p-2.5 flex justify-between items-center"
                    >
                      <div>
                        <div className="font-semibold text-slate-900 text-xs">{comp.name}</div>
                        <div className="text-[10px] text-slate-500 font-mono">
                          SKU: {comp.sku} (In Stock: {comp.currentStock} {comp.uom})
                        </div>
                      </div>
                      <div className="text-right">
                        <span className="bg-blue-100 text-blue-800 font-mono font-bold text-xs px-2 py-0.5 rounded">
                          {comp.qty}x {comp.uom}
                        </span>
                        <div className="text-[10px] text-slate-500 font-mono mt-0.5">
                          {formatINR(comp.unitCostPaise * comp.qty)}
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          );
        })}
      </div>

      {/* ========================================================================= */}
      {/* ASSEMBLE UNITS MODAL */}
      {/* ========================================================================= */}
      {assemblingBundle && (
        <div className="fixed inset-0 bg-slate-900/60 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-300 rounded-xl max-w-md w-full shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150">
            <div className="bg-slate-900 text-white px-5 py-3.5 flex justify-between items-center">
              <div className="flex items-center space-x-2">
                <PackageCheck className="w-5 h-5 text-emerald-400" />
                <h2 className="font-bold text-sm">Assemble / Pack Bundles</h2>
              </div>
              <button
                onClick={() => setAssemblingBundle(null)}
                className="text-slate-400 hover:text-white"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <div>
                <span className="text-slate-500 text-[11px] block">Selected Bundle:</span>
                <strong className="text-slate-900 text-sm">{assemblingBundle.name}</strong>
              </div>

              <div>
                <label className="block text-slate-700 font-bold mb-1">
                  How many bundles do you want to assemble?
                </label>
                <input
                  type="number"
                  min="1"
                  value={packQuantity}
                  onChange={(e) => setPackQuantity(e.target.value)}
                  className="w-full px-3 py-2 bg-slate-50 border border-slate-300 rounded font-mono font-bold text-sm text-slate-900 focus:bg-white focus:border-blue-600"
                />
              </div>

              <div className="bg-slate-50 border border-slate-200 rounded p-3 text-[11px] space-y-1.5 text-slate-700">
                <span className="font-bold text-slate-900 block mb-1">Raw Stock Impact:</span>
                {assemblingBundle.components.map((c, i) => {
                  const needed = c.qty * (parseInt(packQuantity, 10) || 1);
                  const hasEnough = c.currentStock >= needed;

                  return (
                    <div key={i} className="flex justify-between items-center">
                      <span>{c.name}:</span>
                      <strong className={hasEnough ? 'text-slate-900' : 'text-red-600'}>
                        -{needed} {c.uom} (Stock: {c.currentStock})
                      </strong>
                    </div>
                  );
                })}
              </div>

              <div className="flex items-center justify-end space-x-3 pt-2">
                <button
                  type="button"
                  onClick={() => setAssemblingBundle(null)}
                  className="px-4 py-2 border border-slate-300 text-slate-700 rounded font-semibold text-xs hover:bg-slate-100"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={handleConfirmAssemble}
                  className="px-5 py-2 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-bold text-xs shadow-flat flex items-center space-x-1.5"
                >
                  <Hammer className="w-4 h-4" />
                  <span>Confirm Assembly</span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
