'use client';

import React, { useState, useRef, useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Package, X, Check } from 'lucide-react';
import {
  CachedProduct,
  cacheProducts,
  getUomIdByCode,
  generateUUID,
  generateNextItemCode,
  generateVariantCode,
  sanitizePaise,
  sanitizeNumber,
} from '@/lib/offline-store';
import { INITIAL_MOCK_STORE } from '@/lib/mock-data';
import { toPaise, computePercentagePaise } from '@/lib/money';
import { useMasterData } from '@/context/MasterDataContext';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { ITEM_UOM_OPTIONS, ITEM_GST_SLABS } from '@/components/products/ItemEditorWorkspace';
import { itemSchema, formatZodError } from '@/lib/validators';
import { formatUserError } from '@/lib/format-user-error';
import { focusNextEnterField, handleFormEnterNavigation } from '@/lib/enter-navigation';
import AutoCompleteInput from '@/components/AutoCompleteInput';

interface QuickCreateProductModalProps {
  initialName?: string;
  onCreated: (product: CachedProduct) => void;
  onClose: () => void;
}

export default function QuickCreateProductModal({
  initialName = '',
  onCreated,
  onClose,
}: QuickCreateProductModalProps) {
  const queryClient = useQueryClient();
  const { products, setProductsState } = useMasterData();
  const { activeStore, isStockTrackingEnabled, isReadOnlyLicense } = useTenantConfig();
  const autoItemCode = generateNextItemCode(products);
  const autoVariantCode = generateVariantCode(autoItemCode, 0);

  const [name, setName] = useState(initialName);
  const [retailPrice, setRetailPrice] = useState('100');
  const [memoRate, setMemoRate] = useState('90');
  const [purchaseRate, setPurchaseRate] = useState('0');
  const [uomCode, setUomCode] = useState('PCS');
  const [hsnCode, setHsnCode] = useState('8536');
  const [gstRate, setGstRate] = useState('18');
  const [openingStock, setOpeningStock] = useState('100');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const nameRef = useRef<HTMLInputElement>(null);
  const formRef = useRef<HTMLFormElement>(null);

  const handleQuickFormKeyDown = (e: React.KeyboardEvent<HTMLFormElement>) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      void handleSubmit();
      return;
    }
    if (e.key !== 'Enter' || e.shiftKey) return;
    if (e.defaultPrevented) return;
    const target = e.target as HTMLElement;
    const advanced = handleFormEnterNavigation(e, formRef.current);
    if (!advanced && target instanceof HTMLInputElement && target.type !== 'submit') {
      e.preventDefault();
      void handleSubmit();
    }
  };

  useEffect(() => {
    setTimeout(() => {
      nameRef.current?.focus();
      nameRef.current?.select();
    }, 50);
  }, []);

  const handleSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    if (isSubmitting) return;
    setErrorMsg(null);

    if (isReadOnlyLicense) {
      setErrorMsg('Company license or support session is Read-Only. Creating new items is disabled.');
      return;
    }

    if (!name.trim()) {
      setErrorMsg('Item Name is required.');
      nameRef.current?.focus();
      return;
    }

    setIsSubmitting(true);
    try {
      const newProdId = generateUUID();
      const newVarId = generateUUID();
      const retailPaise = Math.max(0, sanitizePaise(toPaise(retailPrice || '0')));
      const memoPaise = Math.max(0, sanitizePaise(toPaise(memoRate || retailPrice || '0')));
      const purchasePaise = Math.max(0, sanitizePaise(toPaise(purchaseRate || '0')));
      const gst = Math.max(0, sanitizeNumber(gstRate, 18));
      const stockQty = isStockTrackingEnabled ? Math.max(0, sanitizeNumber(openingStock, 0)) : 0;
      const cleanHsn = hsnCode.trim() || '8536';
      const uomId = getUomIdByCode(uomCode);
      const storeId = activeStore?.id || INITIAL_MOCK_STORE.id;

      const parsedItem = itemSchema.safeParse({
        name: name.trim(),
        taxable_rate_paise: retailPaise,
        memo_rate_paise: memoPaise,
        gst_rate: gst,
      });
      if (!parsedItem.success) {
        setErrorMsg(formatZodError(parsedItem.error));
        return;
      }

      const newProduct: CachedProduct = {
        id: newProdId,
        item_code: autoItemCode,
        sku: autoItemCode,
        name: name.trim(),
        hsn_code: cleanHsn,
        gst_rate: gst,
        base_uom_id: uomId,
        base_uom_code: uomCode,
        current_stock_base_qty: stockQty,
        taxable_rate_paise: retailPaise,
        memo_rate_paise: memoPaise,
        purchase_rate_paise: purchasePaise,
        variants: [
          {
            id: newVarId,
            store_id: storeId,
            product_id: newProdId,
            variant_code: autoVariantCode,
            variant_type: 'Standard',
            size: 'Standard',
            uom: uomCode,
            sku: autoVariantCode,
            hsn_code: cleanHsn,
            gst_rate: gst,
            purchase_rate_paise: purchasePaise,
            taxable_rate_paise: retailPaise,
            memo_rate_paise: memoPaise,
            current_stock_base_qty: stockQty,
          },
        ],
        tiers: [
          {
            uom_id: uomId,
            uom_code: uomCode,
            uom_name: uomCode,
            tier_level: 1,
            conversion_multiplier: 1,
            is_default_sales_uom: true,
            retail_price_paise: retailPaise,
            memo_rate_paise: memoPaise,
            wholesale_price_paise: purchasePaise > 0 ? purchasePaise : computePercentagePaise(retailPaise, 90),
            mrp_paise: computePercentagePaise(retailPaise, 115),
            taxable_rate_paise: retailPaise,
          },
        ],
      };

      // Queue-first optimistic persistence + non-blocking background Supabase sync
      await cacheProducts([newProduct], { storeId });
      await setProductsState((prev) => [newProduct, ...prev]);
      queryClient.setQueryData<CachedProduct[]>(['products', storeId], (prev = []) => {
        const filtered = prev.filter((p) => p.id !== newProduct.id);
        return [newProduct, ...filtered].sort((a, b) =>
          a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
        );
      });
      onCreated(newProduct);
    } catch (err: any) {
      setErrorMsg(formatUserError(err).message);
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 animate-in fade-in duration-100 select-none"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.preventDefault();
          onClose();
        }
      }}
    >
      <div className="bg-white rounded-xl shadow-2xl border border-slate-300 w-full max-w-lg overflow-hidden animate-in zoom-in-95 duration-100">
        <div className="bg-slate-900 text-white px-4 py-3 flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <Package className="w-4 h-4 text-emerald-400" />
            <h2 className="font-bold text-xs uppercase tracking-wider">Quick Create Item (Alt+C)</h2>
            <span className="bg-blue-600 text-white font-mono text-[10px] font-bold px-2 py-0.5 rounded">
              {autoItemCode}
            </span>
          </div>
          <button onClick={onClose} className="text-slate-400 hover:text-white p-1">
            <X className="w-4 h-4" />
          </button>
        </div>

        <form
          ref={formRef}
          data-enter-container="true"
          onSubmit={handleSubmit}
          onKeyDown={handleQuickFormKeyDown}
          className="p-4 space-y-3 text-xs"
        >
          {errorMsg && (
            <div className="bg-red-50 border border-red-200 text-red-800 px-3 py-2 rounded font-semibold text-xs">
              {errorMsg}
            </div>
          )}
          <div>
            <label className="block text-[11px] font-bold text-slate-700 mb-1">Item Name *</label>
            <input
              ref={nameRef}
              type="text"
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Anchor Roma 1-Way Switch"
              className="w-full px-2.5 py-2 bg-slate-50 border border-slate-300 rounded text-sm font-semibold text-slate-900 focus:ring-2 focus:ring-blue-600 focus:bg-blue-50/70 focus:border-blue-600 focus:outline-none"
            />
          </div>

          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Tax Invoice Rate (₹) *</label>
              <input
                type="number"
                step="any"
                required
                value={retailPrice}
                onChange={(e) => setRetailPrice(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded text-xs font-mono font-bold text-emerald-800 text-right focus:ring-2 focus:ring-blue-600 focus:bg-blue-50/70 focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Estimate Memo Rate (₹)</label>
              <input
                type="number"
                step="any"
                value={memoRate}
                onChange={(e) => setMemoRate(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded text-xs font-mono font-bold text-slate-800 text-right focus:ring-2 focus:ring-blue-600 focus:bg-blue-50/70 focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Purchase Rate (₹)</label>
              <input
                type="number"
                step="any"
                value={purchaseRate}
                onChange={(e) => setPurchaseRate(e.target.value)}
                className="w-full px-2.5 py-1.5 bg-slate-50 border border-slate-300 rounded text-xs font-mono font-bold text-slate-700 text-right focus:ring-2 focus:ring-blue-600 focus:bg-blue-50/70 focus:border-blue-600 focus:outline-none"
              />
            </div>
          </div>

          <div className={`grid ${isStockTrackingEnabled ? 'grid-cols-4' : 'grid-cols-3'} gap-3`}>
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">Unit (UOM)</label>
              <AutoCompleteInput
                ariaLabel="Unit (UOM)"
                value={uomCode}
                allowCustom={true}
                minDropdownWidth={120}
                options={ITEM_UOM_OPTIONS.map((u) => ({ value: u, label: u }))}
                onChange={(val) => setUomCode((val || 'PCS').toUpperCase())}
                className="w-full px-2 py-1.5 bg-slate-50 border border-slate-300 rounded text-xs font-semibold focus:ring-2 focus:ring-blue-600 focus:border-blue-600 focus:outline-none uppercase"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">HSN / SAC</label>
              <input
                type="text"
                inputMode="numeric"
                maxLength={8}
                value={hsnCode}
                onChange={(e) => setHsnCode(e.target.value.replace(/\D/g, ''))}
                className="w-full px-2 py-1.5 bg-slate-50 border border-slate-300 rounded text-xs font-mono font-bold focus:ring-2 focus:ring-blue-600 focus:border-blue-600 focus:outline-none"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold text-slate-700 mb-1">GST %</label>
              <AutoCompleteInput
                ariaLabel="GST %"
                value={gstRate}
                allowCustom={false}
                minDropdownWidth={110}
                options={ITEM_GST_SLABS.map((slab) => ({
                  value: String(slab),
                  label: `${slab}%`,
                  keywords: `${slab} ${slab}%`,
                }))}
                onChange={(val) => setGstRate(val || '18')}
                onSelectAndAdvance={(_val, _opt) => {
                  if (!isStockTrackingEnabled) {
                    void handleSubmit();
                  } else if (formRef.current) {
                    requestAnimationFrame(() => focusNextEnterField(document.activeElement as HTMLElement, formRef.current));
                  }
                }}
                className="w-full px-2 py-1.5 bg-slate-50 border border-slate-300 rounded text-xs font-bold focus:ring-2 focus:ring-blue-600 focus:border-blue-600 focus:outline-none"
              />
            </div>
            {isStockTrackingEnabled && (
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">Opening Stock</label>
                <input
                  type="number"
                  step="any"
                  value={openingStock}
                  onChange={(e) => setOpeningStock(e.target.value)}
                  className="w-full px-2 py-1.5 bg-slate-50 border border-slate-300 rounded text-xs font-mono font-bold text-right focus:ring-2 focus:ring-blue-600 focus:border-blue-600 focus:outline-none"
                />
              </div>
            )}
          </div>

          <div className="flex items-center justify-end space-x-2 pt-3 border-t border-slate-200">
            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
              onClick={onClose}
              className="px-3 py-1.5 border border-slate-300 text-slate-700 rounded font-semibold text-xs hover:bg-slate-100 cursor-pointer"
            >
              Cancel (Esc)
            </button>
            <button
              type="submit"
              disabled={isSubmitting}
              className="px-4 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-bold text-xs shadow-flat flex items-center space-x-1 cursor-pointer"
            >
              <Check className="w-3.5 h-3.5" />
              <span>{isSubmitting ? 'Saving...' : 'Save & Select (Enter)'}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
