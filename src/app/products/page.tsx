'use client';

import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';
import React, { useState, useEffect, useRef, useMemo, useDeferredValue, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { useQueryClient } from '@tanstack/react-query';
import { useVirtualList } from '@/hooks/useVirtualWindow';
import { useMasterData } from '@/context/MasterDataContext';
import { syncAccountingState } from '@/lib/sync-accounting-state';
import { formatUserError, isNetworkOfflineError } from '@/lib/format-user-error';
import { runLocalStoreBackup } from '@/lib/local-backup';
import { itemSchema, bulkImportRowSchema, formatZodError } from '@/lib/validators';
import { formatFullItemName } from '@/lib/item-display';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useStaffRole } from '@/context/StaffRoleContext';
import OwnerPinModal from '@/components/modals/OwnerPinModal';
import ItemEditorWorkspace, { ITEM_UOM_OPTIONS } from '@/components/products/ItemEditorWorkspace';
import SkeletonLoader from '@/components/ui/SkeletonLoader';
import EmptyState from '@/components/ui/EmptyState';
import ActiveFilterChips from '@/components/ui/ActiveFilterChips';
import { supabase, isSupabaseConfigured } from '@/lib/supabase';
import { useHotkeys } from 'react-hotkeys-hook';
import { 
  Package, 
  Layers, 
  Search, 
  Check, 
  Plus,
  History, 
  FileSpreadsheet,
  Building2,
  Tag,
  DollarSign,
  Boxes,
  Percent,
  X,
  AlertCircle,
  Sparkles,
  ArrowRight,
  TrendingUp,
  Zap,
  CornerDownLeft,
  SlidersHorizontal,
  FileText,
  UploadCloud,
  Download,
  Upload,
  Edit3,
  Copy,
  Trash2,
  CheckCircle2,
  RefreshCw,
  Sliders,
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Image as ImageIcon,
  Eye,
  EyeOff
} from 'lucide-react';
import { 
  CachedProduct, 
  CachedProductCategory,
  CachedProductVariant,
  getCachedProducts, 
  cacheProducts, 
  deleteProductAtomic,
  deleteProductsBulkAtomic,
  syncMasterDataFromSupabase,
  generateUUID,
  isValidUUID,
  generateNextItemCode,
  generateVariantCode,
  getUomIdByCode,
  sanitizePaise,
  sanitizeNumber,
} from '@/lib/offline-store';
import { MOCK_WAREHOUSES } from '@/lib/mock-data';
import { formatINR, toRupees, toPaise, computePercentagePaise, paiseToDecimalString } from '@/lib/money';
import { calculateMrpSalePricePaise, clampMrpDiscountPercent } from '@/lib/mrp-pricing';
import {
  matchesNormalizedItemSearch,
  sortProductsNaturally,
  compareNatural,
} from '@/lib/natural-sort';
import { useProfileConfig } from '@/hooks/useProfileConfig';
import {
  parseDocumentText,
  parseSpreadsheetBuffer,
  ExtractedProductItem,
} from '@/lib/universal-document-parser';
import { downloadSampleProductTemplate } from '@/lib/product-import-utils';

interface StockAdjustmentLog {
  id: string;
  timestamp: string;
  sku: string;
  productName: string;
  oldQty: number;
  newQty: number;
  delta: number;
  uom: string;
  reason: string;
}

export interface ExtractedItem {
  id: string;
  name: string;
  sku: string;
  unit: string;
  costPrice: number;
  sellingPrice: number;
  memoPrice?: number;
  gstRate: number;
  openingStock: number;
  hsnCode?: string;
  variants?: CachedProductVariant[];
  selected: boolean;
  isExisting: boolean;
  existingId?: string;
  oldPriceRupees?: number;
  oldStock?: number;
  validationError?: string;
}

const SELLING_UNITS = ITEM_UOM_OPTIONS.map((code) => ({
  code,
  name: code,
}));

function StockPageContent() {
  const queryClient = useQueryClient();
  const router = useRouter();
  const searchParams = useSearchParams();
  const urlAction = searchParams.get('action');
  const { products, categories, setProductsState: setProducts } = useMasterData();
  const { isStockTrackingEnabled, activeStore, isReadOnlyLicense } = useTenantConfig();
  const { show_mrp_discount_in_items } = useProfileConfig();
  const [search, setSearch] = useState('');
  const deferredSearch = useDeferredValue(search);
  const [activeRowIdx, setActiveRowIdx] = useState<number>(0);
  const [selectedCategory, setSelectedCategory] = useState('All');
  const [filterLowStock, setFilterLowStock] = useState(false);
  const [showHiddenTypes, setShowHiddenTypes] = useState(false);
  const [selectedProductId, setSelectedProductId] = useState<string | null>(null);
  const [flashNotice, setFlashNotice] = useState<string | null>(null);
  const tableContainerRef = useRef<HTMLDivElement>(null);

  // Category Master & Bulk MRP Discount State
  const [showCategoryModal, setShowCategoryModal] = useState(false);
  const [editingCategoryId, setEditingCategoryId] = useState<string | null>(null);
  const [catNameInput, setCatNameInput] = useState('');
  const [catDescInput, setCatDescInput] = useState('');
  const [catDiscountInput, setCatDiscountInput] = useState('0');
  const [isSavingCategory, setIsSavingCategory] = useState(false);
  const [catError, setCatError] = useState<string | null>(null);
  const [catResultBanner, setCatResultBanner] = useState<string | null>(null);

  // RBAC & Manager Approval Gateway
  const { hasPermission, hasModularPermission } = useStaffRole();
  const [showOwnerPinModal, setShowOwnerPinModal] = useState(false);
  const [pendingPinAction, setPendingPinAction] = useState<{
    reason: string;
    actionType?: string;
    referenceId?: string;
    callback: () => void;
  } | null>(null);

  // =========================================================================
  // EXCEL-LIKE SPREADSHEET GRID EDITING & BULK PRICE EDIT MODE
  // =========================================================================
  const [editingCell, setEditingCell] = useState<{ rowIdx: number; field: 'qty' | 'price' } | null>(null);
  const [editValue, setEditValue] = useState<string>('');
  const [savedCell, setSavedCell] = useState<{ id: string; field: 'qty' | 'price' } | null>(null);
  const cellInputRef = useRef<HTMLInputElement>(null);

  // High-End Bulk Price Mode (All prices live-editable at once)
  const [bulkPriceMode, setBulkPriceMode] = useState(false);
  const [bulkPercentAdjust, setBulkPercentAdjust] = useState('+5');

  // =========================================================================
  // 3. FULL-SCREEN ITEM WORKSPACE STATE (CREATE & EDIT)
  // =========================================================================
  const [editingProduct, setEditingProduct] = useState<CachedProduct | null>(null);
  const [showAddModal, setShowAddModal] = useState(false);
  const [createItemNonce, setCreateItemNonce] = useState(1);

  useEffect(() => {
    if (urlAction === 'new') {
      setEditingProduct(null);
      setShowAddModal(true);
    }
  }, [urlAction]);

  // =========================================================================
  // 4. ITEM SELECTION & DELETE (Single & Bulk)
  // =========================================================================
  const [selectedItemIds, setSelectedItemIds] = useState<Set<string>>(new Set());
  const [productToDelete, setProductToDelete] = useState<CachedProduct | null>(null);
  const [showBulkDeleteConfirm, setShowBulkDeleteConfirm] = useState(false);
  const [isDeletingProduct, setIsDeletingProduct] = useState(false);
  const [deleteErrorMsg, setDeleteErrorMsg] = useState<string | null>(null);

  // =========================================================================
  // 5. UNIVERSAL MULTI-FORMAT IMPORTER (Excel .xlsx/.xls, CSV, TSV, PDF, Images, JSON, TXT)
  // =========================================================================
  const [showUniversalModal, setShowUniversalModal] = useState(false);
  const [uploadedFileName, setUploadedFileName] = useState('');
  const [uploadedFileSize, setUploadedFileSize] = useState('');
  const [uploadedFileType, setUploadedFileType] = useState<'EXCEL' | 'CSV' | 'PDF' | 'IMAGE' | 'JSON' | 'TXT'>('EXCEL');
  const [uploadedImagePreview, setUploadedImagePreview] = useState<string | null>(null);
  const [isProcessingFile, setIsProcessingFile] = useState(false);
  const [processingStatusMsg, setProcessingStatusMsg] = useState<string | null>(null);
  const [universalExtractedItems, setUniversalExtractedItems] = useState<ExtractedItem[]>([]);
  const [expandedProductIds, setExpandedProductIds] = useState<Set<string>>(new Set());
  const [showDownloadSampleMenu, setShowDownloadSampleMenu] = useState(false);
  const [importTabFilter, setImportTabFilter] = useState<'ALL' | 'NEW' | 'EXISTING'>('ALL');
  const [importPreviewPage, setImportPreviewPage] = useState(1);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [bulkImportError, setBulkImportError] = useState<string | null>(null);
  const [isBulkImporting, setIsBulkImporting] = useState(false);
  const [bulkImportProgress, setBulkImportProgress] = useState<{
    committed: number;
    total: number;
    batchIndex: number;
    totalBatches: number;
  } | null>(null);
  const [rawExtractedText, setRawExtractedText] = useState<string>('');
  const [pastedText, setPastedText] = useState<string>('');
  const [activeModalTab, setActiveModalTab] = useState<'GRID' | 'PASTE'>('GRID');
  const universalFileInputRef = useRef<HTMLInputElement>(null);

  // Legacy modal compatibility states
  const [showPdfModal, setShowPdfModal] = useState(false);
  const [isPdfScanning, setIsPdfScanning] = useState(false);
  const [pdfFileName, setPdfFileName] = useState('');
  const [extractedItems, setExtractedItems] = useState<ExtractedItem[]>([]);
  const pdfInputRef = useRef<HTMLInputElement>(null);

  const [showExcelImportModal, setShowExcelImportModal] = useState(false);
  const [excelDiffs, setExcelDiffs] = useState<any[]>([]);
  const excelInputRef = useRef<HTMLInputElement>(null);

  // Legacy unused modals removed in favor of ItemEditorWorkspace

  // Audit Logs
  const [adjustmentLogs, setAdjustmentLogs] = useState<StockAdjustmentLog[]>([]);
  const [showLogsDrawer, setShowLogsDrawer] = useState(false);

  // Hotkeys
  useHotkeys('alt+a', (e) => {
    e.preventDefault();
    setShowAddModal(true);
  });

  useHotkeys('alt+p', (e) => {
    e.preventDefault();
    setBulkPriceMode((prev) => !prev);
  });

  const categoryOptions = useMemo(() => {
    const names = new Set<string>();
    categories.forEach((c) => {
      if (c.name) names.add(c.name);
    });
    products.forEach((p) => {
      if (p.category_name && p.category_name.trim()) {
        names.add(p.category_name.trim());
      }
    });
    return Array.from(names).sort((a, b) => a.localeCompare(b, undefined, { sensitivity: 'base' }));
  }, [categories, products]);

  const handleOpenNewCategory = () => {
    setEditingCategoryId(null);
    setCatNameInput('');
    setCatDescInput('');
    setCatDiscountInput('0');
    setCatError(null);
    setCatResultBanner(null);
    setShowCategoryModal(true);
  };

  const handleSelectEditCategory = (cat: CachedProductCategory) => {
    setEditingCategoryId(cat.id);
    setCatNameInput(cat.name || '');
    setCatDescInput(cat.description || '');
    setCatDiscountInput(String(clampMrpDiscountPercent(cat.default_mrp_discount_percent ?? 0)));
    setCatError(null);
    setCatResultBanner(null);
  };

  const handleSaveCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isReadOnlyLicense) {
      setCatError('Read-Only Support / Restricted Mode: Category updates are disabled.');
      return;
    }
    const cleanName = catNameInput.trim();
    if (!cleanName) {
      setCatError('Category Name is required.');
      return;
    }
    const rawDisc = sanitizeNumber(catDiscountInput || '0', 0);
    if (rawDisc < 0 || rawDisc > 100) {
      setCatError('Discount on MRP (%) must be between 0 and 100.');
      return;
    }
    const clampedDisc = clampMrpDiscountPercent(rawDisc);
    const storeId = activeStore?.id;
    if (!storeId) {
      setCatError('Active store context missing.');
      return;
    }

    setIsSavingCategory(true);
    setCatError(null);
    setCatResultBanner(null);

    try {
      let updatedProductsCount = 0;
      let updatedVariantsCount = 0;

      if (isSupabaseConfigured() && supabase) {
        const { data, error } = await supabase.rpc('update_category_discount_and_reprice_atomic', {
          p_store_id: storeId,
          p_category_id: editingCategoryId || null,
          p_name: cleanName,
          p_description: catDescInput.trim() || null,
          p_default_mrp_discount_percent: clampedDisc,
        });
        if (error) {
          throw error;
        }
        const rpcRes = (data || {}) as {
          category_id?: string;
          updated_products?: number;
          updated_variants?: number;
          name?: string;
          default_mrp_discount_percent?: number;
        };
        updatedProductsCount = Number(rpcRes.updated_products || 0);
        updatedVariantsCount = Number(rpcRes.updated_variants || 0);

        await syncMasterDataFromSupabase(storeId, { scopes: ['products'] });
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: ['categories', storeId] }),
          queryClient.invalidateQueries({ queryKey: ['products', storeId] }),
          syncAccountingState(queryClient, storeId, { scope: 'CATEGORY_DISCOUNT_REPRICE' }),
        ]);
      } else {
        // Offline / non-Supabase mock fallback using exact Decimal.js calculation
        const targetId = editingCategoryId || generateUUID();
        const existingCat = categories.find((c) => c.id === targetId);
        const oldNameLower = (existingCat?.name || cleanName).trim().toLowerCase();
        const newNameLower = cleanName.toLowerCase();

        const nextCats = existingCat
          ? categories.map((c) =>
              c.id === targetId
                ? {
                    ...c,
                    name: cleanName,
                    description: catDescInput.trim() || undefined,
                    default_mrp_discount_percent: clampedDisc,
                  }
                : c
            )
          : [
              ...categories,
              {
                id: targetId,
                store_id: storeId,
                code: `CAT-${cleanName.toUpperCase().slice(0, 12)}`,
                name: cleanName,
                description: catDescInput.trim() || undefined,
                default_mrp_discount_percent: clampedDisc,
                is_active: true,
              },
            ];
        queryClient.setQueryData(['categories', storeId], nextCats);

        const nextProducts = products.map((p) => {
          const matches =
            p.category_id === targetId ||
            (p.category_name || '').trim().toLowerCase() === oldNameLower ||
            (p.category_name || '').trim().toLowerCase() === newNameLower;
          if (!matches) return p;

          let prodTouched = false;
          const nextVariants = (p.variants || []).map((v) => {
            if ((v.mrp_paise || 0) > 0) {
              updatedVariantsCount++;
              prodTouched = true;
              const newPaise = calculateMrpSalePricePaise(v.mrp_paise, clampedDisc);
              return {
                ...v,
                mrp_discount_percent: clampedDisc,
                taxable_rate_paise: newPaise,
                memo_rate_paise: newPaise,
              };
            }
            return v;
          });

          let nextProdTax = p.taxable_rate_paise ?? 0;
          let nextProdMemo = p.memo_rate_paise ?? nextProdTax;
          let nextProdDisc = p.mrp_discount_percent ?? 0;
          if ((p.mrp_paise || 0) > 0) {
            updatedProductsCount++;
            prodTouched = true;
            nextProdTax = calculateMrpSalePricePaise(p.mrp_paise, clampedDisc);
            nextProdMemo = nextProdTax;
            nextProdDisc = clampedDisc;
          } else if (prodTouched && nextVariants[0]) {
            updatedProductsCount++;
            nextProdTax = nextVariants[0].taxable_rate_paise;
            nextProdMemo = nextVariants[0].memo_rate_paise;
            nextProdDisc = clampedDisc;
          }

          return {
            ...p,
            category_id: targetId,
            category_name: cleanName,
            mrp_discount_percent: nextProdDisc,
            taxable_rate_paise: nextProdTax,
            memo_rate_paise: nextProdMemo,
            variants: nextVariants,
          };
        });
        await setProducts(nextProducts);
      }

      const summary = `Updated ${updatedProductsCount} product${updatedProductsCount === 1 ? '' : 's'} and ${updatedVariantsCount} variant${updatedVariantsCount === 1 ? '' : 's'} (${cleanName}: ${clampedDisc}% off MRP).`;
      setCatResultBanner(summary);
      setFlashNotice(`✓ ${summary}`);
      setTimeout(() => setFlashNotice(null), 5000);
      setEditingCategoryId(null);
      setCatNameInput('');
      setCatDescInput('');
      setCatDiscountInput('0');
    } catch (err: any) {
      setCatError(formatUserError(err).message);
    } finally {
      setIsSavingCategory(false);
    }
  };

  const filtered = useMemo(() => {
    const q = deferredSearch.trim();
    const matchedCatObj =
      selectedCategory !== 'All'
        ? categories.find((c) => c.name.trim().toLowerCase() === selectedCategory.trim().toLowerCase())
        : undefined;

    const scored: Array<{ prod: typeof products[number]; score: number }> = [];
    for (const p of products) {
      const code = p.item_code || p.sku || '';
      const allVariants = (p.variants && p.variants.length > 0 ? p.variants : p.sizes) || [];

      const matchesCategory =
        selectedCategory === 'All'
          ? true
          : (matchedCatObj && p.category_id === matchedCatObj.id) ||
            (p.category_name || '').trim().toLowerCase() === selectedCategory.trim().toLowerCase();
      if (!matchesCategory) continue;

      const matchesLowStock = isStockTrackingEnabled && filterLowStock ? p.current_stock_base_qty < 50 : true;
      if (!matchesLowStock) continue;

      const hasOnlyHiddenVariants = allVariants.length > 0 && allVariants.every((v) => v.is_hidden);
      const matchesHiddenFilter = showHiddenTypes ? true : !hasOnlyHiddenVariants;
      if (!matchesHiddenFilter) continue;

      if (!q) {
        scored.push({ prod: p, score: 0 });
        continue;
      }

      const variantFields = allVariants.flatMap((v: any) => [
        formatFullItemName(p.name, v.variant_type, v.size),
        v.variant_type,
        v.size,
        v.variant_code,
        v.sku,
        v.hsn_code,
      ]);
      const { matched, score } = matchesNormalizedItemSearch(q, [
        p.name,
        code,
        p.hsn_code,
        p.category_name,
        ...variantFields,
      ]);
      if (matched) {
        scored.push({ prod: p, score });
      }
    }

    if (q) {
      scored.sort((a, b) => {
        if (a.score !== b.score) return a.score - b.score;
        return compareNatural(a.prod.name, b.prod.name);
      });
      return scored.map((s) => s.prod);
    }

    return sortProductsNaturally(scored.map((s) => s.prod));
  }, [products, categories, deferredSearch, selectedCategory, filterLowStock, showHiddenTypes, isStockTrackingEnabled]);

  const hiddenVariantProductCount = useMemo(
    () =>
      products.filter(
        (p) => (p.variants || []).some((v) => v.is_hidden) || (p.sizes || []).some((s) => s.is_hidden)
      ).length,
    [products]
  );

  const totalStockUnits = useMemo(
    () => (isStockTrackingEnabled ? products.reduce((acc, p) => acc + p.current_stock_base_qty, 0) : 0),
    [products, isStockTrackingEnabled]
  );
  const lowStockCount = useMemo(
    () => (isStockTrackingEnabled ? products.filter((p) => p.current_stock_base_qty < 50).length : 0),
    [products, isStockTrackingEnabled]
  );

  const { offsetY, startIndex, endIndex } = useVirtualList({
    totalItems: filtered.length,
    rowHeight: 44,
    containerRef: tableContainerRef,
    overscan: 5,
  });

  // =========================================================================
  // EXCEL SPREADSHEET CELL EDITING
  // =========================================================================
  const handleStartCellEdit = (rowIdx: number, field: 'qty' | 'price') => {
    const prod = filtered[rowIdx];
    if (!prod) return;

    setEditingCell({ rowIdx, field });
    const defaultTier = prod.tiers.find((t) => t.is_default_sales_uom) || prod.tiers[0];
    if (field === 'qty') {
      setEditValue(prod.current_stock_base_qty.toString());
    } else {
      setEditValue(toRupees(defaultTier.retail_price_paise).toString());
    }

    setTimeout(() => {
      cellInputRef.current?.focus();
      cellInputRef.current?.select();
    }, 20);
  };

  const handleSaveCellEdit = async (
    targetRowIdx: number,
    targetField: 'qty' | 'price',
    nextAction?: 'NEXT_ROW' | 'NEXT_COL' | 'PREV_ROW'
  ) => {
    const prod = filtered[targetRowIdx];
    if (!prod) {
      setEditingCell(null);
      return;
    }

    if (targetField === 'qty') {
      const newQty = parseFloat(editValue);
      if (!isNaN(newQty) && newQty >= 0 && newQty !== prod.current_stock_base_qty) {
        const executeStockUpdate = async () => {
          try {
            const delta = newQty - prod.current_stock_base_qty;
            const updatedProd = { ...prod, current_stock_base_qty: newQty };
            await cacheProducts([updatedProd], { storeId: activeStore?.id });

            const updated = products.map((p) => (p.id === prod.id ? updatedProd : p));
            await setProducts(updated);

            const logEntry: StockAdjustmentLog = {
              id: `ADJ-${Math.floor(1000 + Math.random() * 9000)}`,
              timestamp: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              sku: prod.sku,
              productName: prod.name,
              oldQty: prod.current_stock_base_qty,
              newQty,
              delta,
              uom: prod.base_uom_code,
              reason: 'Spreadsheet Grid Fast Edit',
            };
            setAdjustmentLogs((prev) => [logEntry, ...prev]);

            setSavedCell({ id: prod.id, field: 'qty' });
            setTimeout(() => setSavedCell(null), 2000);
          } catch (err: any) {
            setFlashNotice(`⚠ Failed updating stock for "${prod.name}": ${formatUserError(err).message}`);
            setTimeout(() => setFlashNotice(null), 6000);
          }
        };

        if (!hasPermission('can_manage_stock')) {
          setPendingPinAction({
            reason: `Manual stock adjustment for "${prod.name}" (${prod.current_stock_base_qty} → ${newQty}) requires Manager Approval PIN.`,
            actionType: 'STOCK_ADJUSTMENT',
            referenceId: prod.id,
            callback: executeStockUpdate,
          });
          setShowOwnerPinModal(true);
          setEditingCell(null);
          return;
        }

        await executeStockUpdate();
      }
    } else if (targetField === 'price') {
      const newPriceRupees = sanitizeNumber(editValue, 0);
      if (newPriceRupees > 0) {
        try {
          const newPricePaise = Math.max(0, sanitizePaise(toPaise(newPriceRupees)));
          const updatedVariants = (prod.variants || []).map((v, idx) =>
            idx === 0
              ? { ...v, taxable_rate_paise: newPricePaise, memo_rate_paise: v.memo_rate_paise ?? newPricePaise }
              : v
          );
          const updatedTiers = prod.tiers.map((t) =>
            t.is_default_sales_uom || t.tier_level === 1
              ? { ...t, retail_price_paise: newPricePaise, taxable_rate_paise: newPricePaise }
              : t
          );
          const updatedProd: CachedProduct = {
            ...prod,
            taxable_rate_paise: newPricePaise,
            memo_rate_paise: sanitizePaise(prod.memo_rate_paise ?? newPricePaise),
            variants: updatedVariants,
            tiers: updatedTiers,
          };
          await cacheProducts([updatedProd], { storeId: activeStore?.id });

          const updated = products.map((p) => (p.id === prod.id ? updatedProd : p));
          await setProducts(updated);

          setSavedCell({ id: prod.id, field: 'price' });
          setTimeout(() => setSavedCell(null), 2000);
        } catch (err: any) {
          setFlashNotice(`⚠ Failed updating price for "${prod.name}": ${formatUserError(err).message}`);
          setTimeout(() => setFlashNotice(null), 6000);
        }
      }
    }

    setEditingCell(null);

    if (nextAction === 'NEXT_ROW') {
      if (targetRowIdx < filtered.length - 1) {
        handleStartCellEdit(targetRowIdx + 1, targetField);
      }
    } else if (nextAction === 'PREV_ROW') {
      if (targetRowIdx > 0) {
        handleStartCellEdit(targetRowIdx - 1, targetField);
      }
    } else if (nextAction === 'NEXT_COL') {
      if (targetField === 'qty') {
        handleStartCellEdit(targetRowIdx, 'price');
      } else if (targetRowIdx < filtered.length - 1) {
        handleStartCellEdit(targetRowIdx + 1, 'qty');
      }
    }
  };

  // =========================================================================
  // 3. BULK PRICE UPDATE ENGINE (HIGH END BATCH REPRICING)
  // =========================================================================
  const handleBulkDirectPriceChange = async (prodId: string, newRupees: string) => {
    const val = sanitizeNumber(newRupees, 0);
    if (val <= 0) return;

    const target = products.find((p) => p.id === prodId);
    if (!target) return;

    try {
      const newPaise = Math.max(0, sanitizePaise(toPaise(val)));
      const updatedTiers = target.tiers.map((t) =>
        t.is_default_sales_uom || t.tier_level === 1
          ? { ...t, retail_price_paise: newPaise, taxable_rate_paise: newPaise }
          : t
      );
      const updatedProd: CachedProduct = {
        ...target,
        taxable_rate_paise: newPaise,
        memo_rate_paise: sanitizePaise(target.memo_rate_paise ?? newPaise),
        tiers: updatedTiers,
      };
      await cacheProducts([updatedProd], { storeId: activeStore?.id });

      const updated = products.map((p) => (p.id === prodId ? updatedProd : p));
      await setProducts(updated);
    } catch (err: any) {
      setFlashNotice(`⚠ Failed saving price change: ${formatUserError(err).message}`);
      setTimeout(() => setFlashNotice(null), 6000);
    }
  };

  const handleApplyBatchPercentAdjustment = async () => {
    const pct = parseFloat(bulkPercentAdjust);
    if (isNaN(pct) || pct === 0) return;

    const updated = products.map((p) => {
      const updatedTiers = p.tiers.map((t) => {
        const adjustedPaise = t.retail_price_paise + computePercentagePaise(t.retail_price_paise, pct);
        return {
          ...t,
          retail_price_paise: adjustedPaise,
          taxable_rate_paise: adjustedPaise,
          wholesale_price_paise: computePercentagePaise(adjustedPaise, 90),
          mrp_paise: computePercentagePaise(adjustedPaise, 115),
        };
      });
      const def = updatedTiers.find((t) => t.is_default_sales_uom) || updatedTiers[0];
      const nextTaxPaise = Math.max(0, sanitizePaise(def?.retail_price_paise ?? p.taxable_rate_paise));
      return {
        ...p,
        taxable_rate_paise: nextTaxPaise,
        memo_rate_paise: Math.max(0, sanitizePaise(p.memo_rate_paise ?? nextTaxPaise)),
        tiers: updatedTiers,
      };
    });

    try {
      await cacheProducts(updated, { storeId: activeStore?.id });
      await setProducts(updated);

      setFlashNotice(`✓ Adjusted prices of all ${products.length} items by ${pct > 0 ? `+${pct}%` : `${pct}%`}!`);
      setTimeout(() => setFlashNotice(null), 4000);
    } catch (err: any) {
      setFlashNotice(`⚠ Failed applying batch price adjustment: ${formatUserError(err).message}`);
      setTimeout(() => setFlashNotice(null), 6000);
    }
  };

  // =========================================================================
  // 4. ITEM SELECTION & DELETE (Single & Bulk)
  // =========================================================================
  const handleDeleteSingleProduct = async () => {
    if (!productToDelete || isDeletingProduct) return;
    const target = productToDelete;
    setIsDeletingProduct(true);
    setDeleteErrorMsg(null);

    try {
      const res = await deleteProductAtomic(target.id, activeStore?.id);
      if (!res.success) {
        const errText = `Delete failed: ${res.error || 'Server rejected deletion.'}`;
        setDeleteErrorMsg(errText);
        setFlashNotice(`⚠ ${errText}`);
        setTimeout(() => setFlashNotice(null), 6000);
        return; // Keep row visible (Zero Blind Optimistic Delete)
      }

      const updated = products.filter((p) => p.id !== target.id);
      await setProducts(updated);

      if (selectedItemIds.has(target.id)) {
        const next = new Set(selectedItemIds);
        next.delete(target.id);
        setSelectedItemIds(next);
      }

      setProductToDelete(null);
      if (activeStore?.id) {
        await syncAccountingState(queryClient, activeStore.id, { scope: 'PRODUCT_DELETED' });
      }
      setFlashNotice(
        res.mode === 'SOFT'
          ? `✓ Archived "${target.name}" cleanly (historical invoices preserved).`
          : `✓ Item "${target.name}" permanently deleted!`
      );
      setTimeout(() => setFlashNotice(null), 3500);
    } catch (err: any) {
      const errText = formatUserError(err).message;
      setDeleteErrorMsg(errText);
      setFlashNotice(`⚠ Delete failed: ${errText}`);
      setTimeout(() => setFlashNotice(null), 6000);
    } finally {
      setIsDeletingProduct(false);
    }
  };

  const handleToggleSelectProduct = (id: string) => {
    const next = new Set(selectedItemIds);
    if (next.has(id)) {
      next.delete(id);
    } else {
      next.add(id);
    }
    setSelectedItemIds(next);
  };

  const handleToggleSelectAll = () => {
    if (selectedItemIds.size === filtered.length) {
      setSelectedItemIds(new Set());
    } else {
      setSelectedItemIds(new Set(filtered.map((p) => p.id)));
    }
  };

  const handleConfirmBulkDelete = async () => {
    const ids = Array.from(selectedItemIds);
    const count = ids.length;
    if (count === 0 || isDeletingProduct) return;

    setIsDeletingProduct(true);
    setDeleteErrorMsg(null);
    try {
      const res = await deleteProductsBulkAtomic(ids, activeStore?.id);
      const confirmedSet = new Set(res.deleted_ids || []);

      if (confirmedSet.size > 0) {
        const updated = products.filter((p) => !confirmedSet.has(p.id));
        await setProducts(updated);
        const remainingSelection = new Set(ids.filter((id) => !confirmedSet.has(id)));
        setSelectedItemIds(remainingSelection);
        if (activeStore?.id) {
          await syncAccountingState(queryClient, activeStore.id, { scope: 'PRODUCTS_BULK_DELETED' });
        }
      }

      if (!res.success) {
        const errText = `Bulk delete failed: ${res.error || 'Server rejected deletion.'}`;
        setDeleteErrorMsg(errText);
        setFlashNotice(`⚠ ${errText}`);
        setTimeout(() => setFlashNotice(null), 6000);
        return; // Keep undeleted rows visible
      }

      setSelectedItemIds(new Set());
      setShowBulkDeleteConfirm(false);
      setFlashNotice(`✓ Successfully deleted ${confirmedSet.size || count} selected item(s) cleanly.`);
      setTimeout(() => setFlashNotice(null), 4000);
    } catch (err: any) {
      const errText = formatUserError(err).message;
      setDeleteErrorMsg(errText);
      setFlashNotice(`⚠ Bulk delete failed: ${errText}`);
      setTimeout(() => setFlashNotice(null), 6000);
    } finally {
      setIsDeletingProduct(false);
    }
  };

  // =========================================================================
  // 5. UNIVERSAL MULTI-FORMAT IMPORTER (Excel .xlsx/.xls, CSV, TSV, PDF, Images, JSON, TXT)
  // =========================================================================
  const toggleExpandImportItem = (id: string) => {
    setExpandedProductIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) {
        next.delete(id);
      } else {
        next.add(id);
      }
      return next;
    });
  };

  const handleAddVariantToImportItem = (itemId: string) => {
    setUniversalExtractedItems((prev) =>
      prev.map((it) => {
        if (it.id !== itemId) return it;
        const variants = it.variants ? [...it.variants] : [];
        const newV: CachedProductVariant = {
          id: generateUUID(),
          product_id: it.existingId || it.id,
          variant_type: 'Standard',
          size: 'Standard',
          uom: it.unit || 'PCS',
          hsn_code: it.hsnCode || '8536',
          gst_rate: it.gstRate ?? 18,
          purchase_rate_paise: toPaise(it.costPrice || 0),
          taxable_rate_paise: toPaise(it.sellingPrice || 100),
          memo_rate_paise: toPaise(it.memoPrice || it.sellingPrice || 100),
          current_stock_base_qty: 0,
        };
        return {
          ...it,
          variants: [...variants, newV],
        };
      })
    );
    setExpandedProductIds((prev) => new Set(prev).add(itemId));
  };

  const handleUpdateImportVariant = (
    itemId: string,
    vIdx: number,
    field: keyof CachedProductVariant,
    val: any
  ) => {
    setUniversalExtractedItems((prev) =>
      prev.map((it) => {
        if (it.id !== itemId || !it.variants) return it;
        const copy = [...it.variants];
        copy[vIdx] = { ...copy[vIdx], [field]: val };
        return { ...it, variants: copy };
      })
    );
  };

  const handleRemoveImportVariant = (itemId: string, vIdx: number) => {
    setUniversalExtractedItems((prev) =>
      prev.map((it) => {
        if (it.id !== itemId || !it.variants) return it;
        const filtered = it.variants.filter((_, i) => i !== vIdx);
        return { ...it, variants: filtered };
      })
    );
  };

  const handleAddNewRowToUniversal = () => {
    const newItem: ExtractedItem = {
      id: `man-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      name: '',
      sku: `SKU-${Math.floor(1000 + Math.random() * 9000)}`,
      unit: 'PCS',
      costPrice: 0,
      sellingPrice: 100,
      memoPrice: 100,
      gstRate: 18,
      openingStock: 10,
      variants: [],
      selected: true,
      isExisting: false,
    };
    setUniversalExtractedItems([newItem, ...universalExtractedItems]);
    setImportPreviewPage(1);
  };

  const handleRemoveRowFromUniversal = (id: string) => {
    setUniversalExtractedItems(universalExtractedItems.filter((it) => it.id !== id));
  };

  const handleParsePastedText = () => {
    if (!pastedText.trim()) return;
    setIsProcessingFile(true);
    try {
      const items = parseDocumentText(pastedText, products);
      if (items.length === 0) {
        setUploadError(
          'Could not find structured pricing or tabular lines in pasted text. Format lines like: "Item Name, Rate, Qty" or "Item Name @ Rate ... SKU".'
        );
      } else {
        setUploadError(null);
        setUniversalExtractedItems(items);
        setImportPreviewPage(1);
        setActiveModalTab('GRID');
        setUploadedFileName('Pasted_Catalog_Items.txt');
        setUploadedFileSize(`${(pastedText.length / 1024).toFixed(1)} KB`);
        setUploadedFileType('TXT');
      }
    } catch (err: any) {
      setUploadError(formatUserError(err).message);
    } finally {
      setIsProcessingFile(false);
      setProcessingStatusMsg(null);
    }
  };

  const handleUniversalFileUpload = async (file: File) => {
    if (!file) return;

    setUploadedFileName(file.name);
    const sizeKb = (file.size / 1024).toFixed(1);
    setUploadedFileSize(`${sizeKb} KB`);
    setShowUniversalModal(true);
    setActiveModalTab('GRID');
    setImportTabFilter('ALL');
    setImportPreviewPage(1);
    setUploadError(null);
    setBulkImportError(null);
    setBulkImportProgress(null);

    // CRITICAL: Check for 0-byte or empty file
    if (file.size === 0) {
      setUploadError(
        `The selected file "${file.name}" is completely empty (0.0 KB). Please ensure the file was downloaded properly and has content, or use the "Paste Text" tab to input items directly.`
      );
      setUniversalExtractedItems([]);
      setIsProcessingFile(false);
      return;
    }

    setIsProcessingFile(true);
    const ext = file.name.split('.').pop()?.toLowerCase() || '';

    try {
      if (file.type.startsWith('image/') || ['png', 'jpg', 'jpeg', 'webp', 'bmp'].includes(ext)) {
        setUploadedFileType('IMAGE');
        setUploadedImagePreview(null);
        setUniversalExtractedItems([]);
        setUploadError(
          'Image / photo scanning (PNG/JPG) is disabled. Please upload an Excel (.xlsx/.xls), CSV, or PDF file only.'
        );
      } else if (ext === 'pdf' || file.type === 'application/pdf') {
        // Client-side multi-tier PDF extraction (Tauri & Offline static export compatible)
        setUploadedFileType('PDF');
        setUploadedImagePreview(null);

        let data: any = null;
        try {
          setProcessingStatusMsg(`Opening PDF "${file.name}"...`);
          const buf = await file.arrayBuffer();
          const { extractPdfText, parseDocumentText } = await import('@/lib/universal-document-parser');
          const rawText = await extractPdfText(buf, {
            onProgress: (msg) => setProcessingStatusMsg(msg),
          });
          const items = parseDocumentText(rawText, products);
          data = {
            success: true,
            rawText,
            items,
            itemCount: items.length,
            textLength: rawText.length,
          };
        } catch (fallbackErr: any) {
          throw new Error(fallbackErr?.message || 'Failed to extract items from PDF.');
        }

        if (data.rawText) {
          setRawExtractedText(data.rawText);
          setPastedText(data.rawText);
        }

        if (!data.items || data.items.length === 0) {
          setUploadError(
            `Parsed ${data.textLength || 0} characters from PDF, but no standard pricing rows were matched. Check "Paste / Edit Text" tab to review text.`
          );
          setUniversalExtractedItems([]);
        } else {
          setUniversalExtractedItems(data.items);
          setFlashNotice(`✓ Successfully extracted ${data.itemCount} items from ${file.name}!`);
          setTimeout(() => setFlashNotice(null), 4000);
        }
      } else if (ext === 'json') {
        // JSON FILE
        setUploadedFileType('JSON');
        setUploadedImagePreview(null);
        const text = await file.text();
        const parsed = JSON.parse(text);
        const rawItems = Array.isArray(parsed) ? parsed : parsed.items || parsed.products || [parsed];
        const extracted: ExtractedItem[] = rawItems.map((r: any, idx: number) => {
          const name = r.name || r.itemName || r.description || `Item ${idx + 1}`;
          const sku = r.sku || r.code || r.itemCode || `SKU-${idx + 1}`;
          const match = products.find(
            (p) =>
              (p.item_code || '').toLowerCase() === sku.toLowerCase() ||
              p.sku.toLowerCase() === sku.toLowerCase() ||
              p.name.trim().toLowerCase() === name.trim().toLowerCase()
          );
          const canonVar =
            match?.variants?.find((v) => !v.is_hidden && v.is_active !== false && !v.deleted_at) ||
            match?.variants?.[0];
          const defaultTier = match ? match.tiers.find((t) => t.is_default_sales_uom) || match.tiers[0] : null;
          const oldRatePaise =
            match?.taxable_rate_paise ??
            canonVar?.taxable_rate_paise ??
            defaultTier?.taxable_rate_paise ??
            defaultTier?.retail_price_paise;
          const price = parseFloat(r.sellingPrice || r.price || r.rate || 0);
          const cost = parseFloat(r.costPrice || r.cost || r.wholesalePrice || 0);
          const qty = parseFloat(r.stock || r.openingStock || r.qty || 100);

          return {
            id: `json-${Date.now()}-${idx}`,
            name,
            sku,
            unit: (r.unit || r.uom || 'PCS').toUpperCase(),
            costPrice: cost > 0 ? cost : price > 0 ? Number((price * 0.85).toFixed(2)) : 50,
            sellingPrice: price > 0 ? price : 100,
            memoPrice: price > 0 ? price : 100,
            gstRate: parseFloat(r.gstRate || r.gst || match?.gst_rate || 18),
            openingStock: qty,
            hsnCode: String(r.hsnCode || r.hsn || match?.hsn_code || '8536'),
            selected: true,
            isExisting: !!match,
            existingId: match?.id,
            oldPriceRupees: oldRatePaise !== undefined ? Number(toRupees(oldRatePaise)) : undefined,
            oldStock: match ? match.current_stock_base_qty : undefined,
          };
        });
        setUniversalExtractedItems(extracted);
      } else if (['xlsx', 'xls', 'ods', 'csv', 'tsv'].includes(ext)) {
        // EXCEL WORKBOOK OR CSV / TSV (.xlsx, .xls, .ods, .csv, .tsv)
        setUploadedFileType(ext === 'csv' || ext === 'tsv' ? 'CSV' : 'EXCEL');
        setUploadedImagePreview(null);
        const arrayBuffer = await file.arrayBuffer();
        const items = await parseSpreadsheetBuffer(arrayBuffer, products);
        if (items.length === 0) {
          setUploadError('File was read, but no valid product rows were detected. Please check column headers.');
        }
        setUniversalExtractedItems(items);
      } else {
        // TXT / Other Raw Text
        setUploadedFileType('TXT');
        setUploadedImagePreview(null);
        const text = await file.text();
        setRawExtractedText(text);
        setPastedText(text);
        let items: ExtractedProductItem[] = [];
        try {
          const arrayBuffer = await file.arrayBuffer();
          items = await parseSpreadsheetBuffer(arrayBuffer, products);
        } catch {
          // ignore
        }
        if (items.length === 0) {
          items = parseDocumentText(text, products);
        }
        if (items.length === 0) {
          setUploadError('Text file read, but no standard pricing rows found. Review in "Paste / Edit Text" tab.');
        }
        setUniversalExtractedItems(items);
      }
    } catch (err: any) {
      console.error('File parsing error:', err);
      setUploadError(`Failed to process file: ${formatUserError(err).message}`);
      setUniversalExtractedItems([]);
    } finally {
      setIsProcessingFile(false);
      setProcessingStatusMsg(null);
    }
  };

  const handleConfirmUniversalImport = async (mode: 'ALL' | 'NEW_ONLY' | 'UPDATE_ONLY' = 'ALL') => {
    if (isReadOnlyLicense) {
      setBulkImportError('Subscription is currently in Read-Only / Restricted mode. Cannot import items.');
      return;
    }
    if (!hasPermission('can_manage_stock') && !hasModularPermission('masters.manage')) {
      setBulkImportError('Permission denied: masters.manage privilege is required to bulk import products.');
      return;
    }

    const selected = universalExtractedItems.filter((it) => it.selected);
    if (selected.length === 0) return;

    let rowsToCommit = selected;
    if (mode === 'NEW_ONLY') {
      rowsToCommit = selected.filter((it) => !it.isExisting);
    } else if (mode === 'UPDATE_ONLY') {
      rowsToCommit = selected.filter((it) => it.isExisting);
    }
    if (rowsToCommit.length === 0) return;

    if (!isSupabaseConfigured() || !supabase || !activeStore?.id) {
      setBulkImportError('Live Supabase session & active store are required to commit bulk imports.');
      return;
    }

    setBulkImportError(null);

    // 1. Zod Pre-Flight Validation on EVERY row before touching PostgreSQL
    const validatedPayloadRows: Array<Record<string, any>> = [];
    for (let idx = 0; idx < rowsToCommit.length; idx++) {
      const it = rowsToCommit[idx];
      const existingMatch = it.isExisting
        ? products.find(
            (p) =>
              (it.existingId && p.id === it.existingId) ||
              (it.sku && (p.sku?.toLowerCase() === it.sku.toLowerCase() || p.item_code?.toLowerCase() === it.sku.toLowerCase())) ||
              p.name.trim().toLowerCase() === it.name.trim().toLowerCase()
          )
        : undefined;

      const taxRupees = Number(it.sellingPrice ?? 0);
      const memoRupees = it.memoPrice !== undefined ? Number(it.memoPrice) : taxRupees;
      const costRupees = Number(it.costPrice ?? 0);
      const stockQty = isStockTrackingEnabled ? Number(it.openingStock ?? 0) : 0;

      const variantsPayload = (it.variants || []).map((v) => ({
        type: (v.variant_type || 'Standard').trim() || 'Standard',
        size: (v.size || 'Standard').trim() || 'Standard',
        uom: (v.uom || it.unit || 'PCS').trim().toUpperCase(),
        hsn_code: (v.hsn_code || it.hsnCode || '8536').trim(),
        gst_rate: Number(v.gst_rate ?? it.gstRate ?? 18),
        tax_rate_rupees: Number(toRupees(v.taxable_rate_paise ?? toPaise(taxRupees))),
        memo_rate_rupees: Number(toRupees(v.memo_rate_paise ?? toPaise(memoRupees))),
        cost_rate_rupees: Number(toRupees(v.purchase_rate_paise ?? toPaise(costRupees))),
        current_stock: isStockTrackingEnabled ? Number(v.current_stock_base_qty ?? 0) : 0,
      }));

      const candidate = {
        existing_id: existingMatch?.id && isValidUUID(existingMatch.id) ? existingMatch.id : null,
        name: (it.name || '').trim(),
        category: (existingMatch?.category_name || 'General Hardware').trim(),
        uom: (it.unit || 'PCS').trim().toUpperCase(),
        hsn_code: (it.hsnCode || '8536').trim(),
        gst_rate: Number(it.gstRate ?? 18),
        tax_rate_rupees: taxRupees,
        memo_rate_rupees: memoRupees,
        cost_rate_rupees: costRupees,
        current_stock: stockQty,
        variants: variantsPayload,
      };

      const parsed = bulkImportRowSchema.safeParse(candidate);
      if (!parsed.success) {
        setBulkImportError(
          `Row #${idx + 1} (${it.name || 'Unnamed item'}): ${formatZodError(parsed.error, candidate)}`
        );
        return;
      }

      validatedPayloadRows.push(parsed.data);
    }

    // 2. Chunk into 250-row sequential RPC commits (ZERO optimistic cache writes)
    const CHUNK_SIZE = 250;
    const chunks: Array<Array<Record<string, any>>> = [];
    for (let i = 0; i < validatedPayloadRows.length; i += CHUNK_SIZE) {
      chunks.push(validatedPayloadRows.slice(i, i + CHUNK_SIZE));
    }

    setIsBulkImporting(true);
    setBulkImportProgress({
      committed: 0,
      total: validatedPayloadRows.length,
      batchIndex: 1,
      totalBatches: chunks.length,
    });

    let totalInserted = 0;
    let totalUpdated = 0;
    let totalVariants = 0;
    let firstCode: string | null = null;
    let lastCode: string | null = null;
    let committedSoFar = 0;

    try {
      // Save automatic Pre-Bulk-Import safety snapshot before writing batches
      await runLocalStoreBackup({
        storeId: activeStore.id,
        storeName: activeStore.trade_name || activeStore.name || 'MAS Store',
        trigger: 'PRE_BULK_IMPORT',
      }).catch(() => undefined);

      for (let bIdx = 0; bIdx < chunks.length; bIdx++) {
        const chunk = chunks[bIdx];
        setBulkImportProgress({
          committed: committedSoFar,
          total: validatedPayloadRows.length,
          batchIndex: bIdx + 1,
          totalBatches: chunks.length,
        });

        const { data, error } = await supabase.rpc('bulk_import_products_atomic', {
          p_store_id: activeStore.id,
          p_items: chunk,
        });

        if (error) {
          setBulkImportError(
            `Batch ${bIdx + 1} of ${chunks.length} failed and was rolled back: ${error.message}`
          );
          return;
        }

        const resObj = (data || {}) as {
          inserted_products?: number;
          updated_products?: number;
          inserted_variants?: number;
          first_code?: string | null;
          last_code?: string | null;
        };

        totalInserted += Number(resObj.inserted_products || 0);
        totalUpdated += Number(resObj.updated_products || 0);
        totalVariants += Number(resObj.inserted_variants || 0);
        if (!firstCode && resObj.first_code) firstCode = resObj.first_code;
        if (resObj.last_code) lastCode = resObj.last_code;

        committedSoFar += chunk.length;
        setBulkImportProgress({
          committed: committedSoFar,
          total: validatedPayloadRows.length,
          batchIndex: bIdx + 1,
          totalBatches: chunks.length,
        });
      }

      // 3. Only after 100% batches confirm 200 OK, invalidate & reload live catalog from PostgreSQL
      await syncAccountingState(queryClient, activeStore.id, { scope: 'PRODUCTS_BULK_IMPORTED' });

      setShowUniversalModal(false);
      setBulkImportProgress(null);
      setBulkImportError(null);
      const codeRange = firstCode && lastCode ? ` (${firstCode}..${lastCode})` : '';
      setFlashNotice(
        `✓ Committed ${totalInserted} new + ${totalUpdated} updated items & ${totalVariants} variants to PostgreSQL${codeRange}.`
      );
      setTimeout(() => setFlashNotice(null), 5000);
    } catch (err: any) {
      setBulkImportError(
        `Bulk import interrupted (${committedSoFar}/${validatedPayloadRows.length} committed): ${formatUserError(err).message}`
      );
    } finally {
      setIsBulkImporting(false);
    }
  };

  // Real Excel .xlsx Export
  const handleExportExcel = async () => {
    const XLSX = await import('xlsx');
    const data = products.map((p, idx) => {
      const defaultTier = p.tiers.find((t) => t.is_default_sales_uom) || p.tiers[0];
      const baseRow: Record<string, any> = {
        'SL No': idx + 1,
        'Item Code': p.item_code || p.sku,
        'Item Description': p.name,
        'Unit (UOM)': p.base_uom_code,
        'Selling Price (₹)': Number(paiseToDecimalString(defaultTier?.retail_price_paise || 0)),
        'Wholesale Price (₹)': Number(paiseToDecimalString(defaultTier?.wholesale_price_paise || 0)),
        'GST %': p.gst_rate,
        'HSN Code': p.hsn_code,
      };
      if (isStockTrackingEnabled) {
        baseRow['Available Stock'] = p.current_stock_base_qty;
      }
      return baseRow;
    });

    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Stock Catalog');
    XLSX.writeFile(wb, `MAS_Stock_Catalog_${new Date().toISOString().split('T')[0]}.xlsx`);

    setFlashNotice('✓ Stock & Price List exported as Excel (.xlsx)!');
    setTimeout(() => setFlashNotice(null), 3500);
  };

  const handleExportCsv = () => {
    handleExportExcel();
  };

  const handleProcessPdfFile = (file: File) => {
    handleUniversalFileUpload(file);
  };

  const handleUploadCsvFile = (file: File) => {
    handleUniversalFileUpload(file);
  };

  const handleConfirmPdfImport = () => {
    handleConfirmUniversalImport('ALL');
  };

  const handleConfirmExcelUpdates = () => {
    handleConfirmUniversalImport('UPDATE_ONLY');
  };

  // =========================================================================
  // 6. FULL-SCREEN ENTER-BASED ITEM MASTER WORKSPACE HANDLERS
  // =========================================================================
  const handleOpenQuickEdit = (prod: CachedProduct) => {
    setShowAddModal(false);
    setEditingProduct(prod);
  };

  const handleSaveFromWorkspace = async (savedProd: CachedProduct) => {
    const isEdit = Boolean(editingProduct);
    const primaryVariant =
      (savedProd.variants || []).find((v) => !v.is_hidden && !v.deleted_at) ||
      savedProd.variants?.[0];
    const safeTaxPaise = Math.max(
      0,
      sanitizePaise(savedProd.taxable_rate_paise ?? primaryVariant?.taxable_rate_paise)
    );
    const safeMemoPaise = Math.max(
      0,
      sanitizePaise(savedProd.memo_rate_paise ?? primaryVariant?.memo_rate_paise ?? safeTaxPaise)
    );
    const safeMrpPaise = Math.max(
      0,
      sanitizePaise(savedProd.mrp_paise ?? primaryVariant?.mrp_paise)
    );
    const safeMrpDisc = clampMrpDiscountPercent(
      savedProd.mrp_discount_percent ?? primaryVariant?.mrp_discount_percent ?? 0
    );
    const canonicalProd: CachedProduct = {
      ...savedProd,
      mrp_paise: safeMrpPaise,
      mrp_discount_percent: safeMrpDisc,
      taxable_rate_paise: safeTaxPaise,
      memo_rate_paise: safeMemoPaise,
      purchase_rate_paise: Math.max(
        0,
        sanitizePaise(savedProd.purchase_rate_paise ?? primaryVariant?.purchase_rate_paise)
      ),
      gst_rate: Math.max(0, sanitizeNumber(savedProd.gst_rate ?? primaryVariant?.gst_rate, 18)),
      current_stock_base_qty: Math.max(0, sanitizeNumber(savedProd.current_stock_base_qty, 0)),
      sizes: [],
    };

    // Queue-first optimistic persistence: writes IndexedDB + pending_sync_queue immediately, triggers background sync
    await cacheProducts([canonicalProd], { storeId: activeStore?.id });

    if (
      isEdit &&
      isSupabaseConfigured() &&
      supabase &&
      (typeof navigator === 'undefined' || navigator.onLine)
    ) {
      const keepIds = (canonicalProd.variants || []).map((v) => v.id).filter(Boolean);
      if (keepIds.length > 0) {
        try {
          const { error: delVarErr } = await supabase
            .from('product_variants')
            .delete()
            .eq('product_id', canonicalProd.id)
            .not('id', 'in', `(${keepIds.join(',')})`);

          if (delVarErr && !isNetworkOfflineError(delVarErr)) {
            // Soft-deactivate variants referenced by historical invoices instead of failing
            const { error: softVarErr } = await supabase
              .from('product_variants')
              .update({ is_active: false, deleted_at: new Date().toISOString(), updated_at: new Date().toISOString() })
              .eq('product_id', canonicalProd.id)
              .not('id', 'in', `(${keepIds.join(',')})`);
            if (softVarErr && !isNetworkOfflineError(softVarErr)) {
              throw new Error(`Failed cleaning up removed variants: ${formatUserError(softVarErr).message}`);
            }
          }
        } catch (cleanErr: any) {
          if (!isNetworkOfflineError(cleanErr)) {
            throw cleanErr;
          }
        }
      }
    }

    // Update React / TanStack state & close workspace immediately with zero lag
    const alreadyExists = isEdit || products.some((p) => p.id === canonicalProd.id);
    const updated = alreadyExists
      ? products.map((p) => (p.id === canonicalProd.id ? canonicalProd : p))
      : [canonicalProd, ...products];
    await setProducts(updated);
    if (activeStore?.id) {
      queryClient.setQueryData<CachedProduct[]>(['products', activeStore.id], updated);
    }

    setFlashNotice(
      `✓ Item saved: ${canonicalProd.item_code || canonicalProd.sku} "${canonicalProd.name}" (${canonicalProd.variants?.length || 0} type/size row(s))`
    );
    setTimeout(() => setFlashNotice(null), 3500);
    if (isEdit) {
      setEditingProduct(null);
      setShowAddModal(false);
    } else {
      setCreateItemNonce((n) => n + 1);
    }
  };

  const handleSilentRowSynced = React.useCallback(
    async (canonicalProd: CachedProduct) => {
      const exists = products.some((p) => p.id === canonicalProd.id);
      const updated = exists
        ? products.map((p) => (p.id === canonicalProd.id ? canonicalProd : p))
        : [canonicalProd, ...products];
      await setProducts(updated);
      if (activeStore?.id) {
        queryClient.setQueryData<CachedProduct[]>(['products', activeStore.id], updated);
      }
    },
    [products, setProducts, activeStore?.id, queryClient]
  );

  if (showAddModal || editingProduct) {
    return (
      <div className="w-full flex-1 min-h-0 flex flex-col bg-[#F8FAFC]">
        {flashNotice && (
          <div className="bg-[#ECFDF5] border-b border-emerald-200 text-[#047857] px-4 sm:px-6 py-2 text-xs font-semibold flex items-center gap-2 shrink-0">
            <Check className="w-4 h-4 text-[#047857]" />
            <span>{flashNotice}</span>
          </div>
        )}
        <ItemEditorWorkspace
          key={editingProduct ? editingProduct.id : `create-item-${createItemNonce}`}
          mode={editingProduct ? 'EDIT' : 'CREATE'}
          initialProduct={editingProduct}
          existingProducts={products}
          trackStock={isStockTrackingEnabled}
          onSave={handleSaveFromWorkspace}
          onSilentRowSynced={handleSilentRowSynced}
          onNewItem={() => {
            setEditingProduct(null);
            setShowAddModal(true);
            setCreateItemNonce((n) => n + 1);
          }}
          onDelete={(p) => {
            setEditingProduct(null);
            setShowAddModal(false);
            setProductToDelete(p);
          }}
          onClose={() => {
            setEditingProduct(null);
            setShowAddModal(false);
            if (urlAction === 'new') router.replace('/products');
          }}
        />
      </div>
    );
  }

  return (
    <div className="w-full flex-1 bg-orange-50/50 p-4 sm:p-5 flex flex-col overflow-y-auto text-[15px] select-none">
      {/* Hidden File Inputs */}
      <input
        ref={universalFileInputRef}
        type="file"
        accept=".xlsx,.xls,.ods,.csv,.tsv,.txt,.pdf,.json"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files[0]) {
            handleUniversalFileUpload(e.target.files[0]);
            e.target.value = '';
          }
        }}
      />
      <input
        ref={pdfInputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files[0]) {
            handleUniversalFileUpload(e.target.files[0]);
            e.target.value = '';
          }
        }}
      />
      <input
        ref={excelInputRef}
        type="file"
        accept=".xlsx,.xls,.ods,.csv,.tsv,.txt"
        className="hidden"
        onChange={(e) => {
          if (e.target.files && e.target.files[0]) {
            handleUniversalFileUpload(e.target.files[0]);
            e.target.value = '';
          }
        }}
      />

      {/* Flash Success Notice */}
      {flashNotice && (
        <div className="mb-3 bg-emerald-100 border border-emerald-300 text-emerald-900 px-4 py-2 rounded font-bold flex items-center space-x-2 shadow-flat-sm animate-in fade-in duration-100">
          <Check className="w-4 h-4 text-emerald-600" />
          <span>{flashNotice}</span>
        </div>
      )}

      {/* Top Header Bar */}
      <div className="bg-orange-100 border-2 border-orange-300 rounded-xl px-4 py-3 mb-3 flex flex-wrap justify-between items-center gap-3">
        <div>
          <div className="flex items-center space-x-2">
            <Package className="w-5 h-5 text-orange-800" />
            <h1 className="text-[18px] font-bold text-slate-900">
              Stock &amp; Item Master Matrix
            </h1>
          </div>
          <p className="text-slate-700 mt-0.5 text-[14px] font-medium">
            Auto-coded ITM registry &amp; Type/Size variants. Supported uploads: Excel (.xlsx/.xls), CSV, and PDF only.
          </p>
        </div>

        {/* Action Controls */}
        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={() => {
              setEditingProduct(null);
              setShowAddModal(true);
            }}
            className="min-h-[44px] flex items-center space-x-1.5 bg-blue-600 hover:bg-blue-700 text-white px-4 rounded-lg font-bold text-[15px] transition-colors cursor-pointer"
            title="Add a new product with optional types & sizes (Alt+A)"
          >
            <Plus className="w-4 h-4 text-white" />
            <span>Add Item (Alt+A)</span>
          </button>

          <button
            onClick={handleOpenNewCategory}
            className="min-h-[44px] lg:h-10 flex items-center space-x-1.5 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] px-3 rounded-[6px] font-semibold text-xs transition-colors cursor-pointer"
            title="Manage Categories & Default Discount on MRP (%)"
          >
            <Tag className="w-4 h-4 text-[#2563EB]" />
            <span>Categories ({categories.length})</span>
          </button>

          <button
            onClick={() => universalFileInputRef.current?.click()}
            className="min-h-[44px] lg:h-10 flex items-center space-x-1.5 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] px-3 rounded-[6px] font-semibold text-xs transition-colors cursor-pointer"
            title="Upload Excel (.xlsx/.xls), CSV, or PDF only"
          >
            <UploadCloud className="w-4 h-4 text-[#2563EB]" />
            <span>Upload File</span>
          </button>

          <button
            onClick={() => setBulkPriceMode(!bulkPriceMode)}
            className={`min-h-[44px] lg:h-10 flex items-center space-x-1.5 px-3 rounded-[6px] font-semibold text-xs border transition-colors cursor-pointer ${
              bulkPriceMode
                ? 'bg-[#FFFBEB] text-[#B45309] border-amber-300 ring-2 ring-amber-200'
                : 'bg-white text-[#0F172A] border-[#E2E8F0] hover:bg-[#F1F5F9]'
            }`}
            title="Toggle bulk live-editing mode for all prices (Alt+P)"
          >
            <Zap className="w-3.5 h-3.5 text-[#B45309]" />
            <span>{bulkPriceMode ? 'Exit Bulk Mode' : 'Bulk Price Mode (Alt+P)'}</span>
          </button>

          <button
            onClick={handleExportExcel}
            className="min-h-[44px] lg:h-10 flex items-center space-x-1.5 bg-[#ECFDF5] hover:bg-emerald-100 border border-emerald-200 text-[#047857] px-3 rounded-[6px] font-semibold text-xs transition-colors cursor-pointer"
            title="Download complete stock & prices as authentic Excel spreadsheet (.xlsx)"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Export Excel</span>
          </button>

          {isStockTrackingEnabled && (
            <button
              onClick={() => setShowLogsDrawer(!showLogsDrawer)}
              className="min-h-[44px] lg:h-10 flex items-center space-x-1.5 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] px-3 rounded-[6px] font-semibold text-xs transition-colors cursor-pointer"
            >
              <History className="w-3.5 h-3.5 text-[#475569]" />
              <span>Audit Log</span>
            </button>
          )}
        </div>
      </div>

      {/* ========================================================================= */}
      {/* 🗑️ BATCH ACTIONS BAR (VISIBLE WHEN ITEMS ARE SELECTED) */}
      {/* ========================================================================= */}
      {selectedItemIds.size > 0 && (
        <div className="bg-slate-900 text-white rounded-lg px-4 py-2.5 mb-3 shadow-lg border border-slate-700 flex items-center justify-between animate-in slide-in-from-top-1 duration-150">
          <div className="flex items-center space-x-3">
            <span className="bg-blue-600 text-white font-bold text-xs px-2.5 py-0.5 rounded-full font-mono">
              {selectedItemIds.size}
            </span>
            <span className="font-semibold text-xs text-slate-200">
              {selectedItemIds.size === 1 ? '1 item selected' : `${selectedItemIds.size} items selected`}
            </span>
            <button
              onClick={() => setSelectedItemIds(new Set())}
              className="text-slate-400 hover:text-white text-[11px] underline ml-2 cursor-pointer"
            >
              Deselect All
            </button>
          </div>

          <div className="flex items-center space-x-2">
            <button
              onClick={() => setShowBulkDeleteConfirm(true)}
              className="bg-red-600 hover:bg-red-700 text-white px-3.5 py-1.5 rounded font-bold text-xs flex items-center space-x-1.5 shadow-sm transition-colors cursor-pointer"
              title="Delete all selected items"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Delete Selected ({selectedItemIds.size})</span>
            </button>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* HIGH-END BULK PRICE REPRICING TOOLBAR (VISIBLE WHEN BULK MODE ACTIVE) */}
      {/* ========================================================================= */}
      {bulkPriceMode && (
        <div className="bg-amber-50 border-2 border-amber-400 text-amber-950 rounded-lg p-3.5 mb-3 shadow-md animate-in slide-in-from-top-2 duration-150">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center space-x-2">
              <Zap className="w-5 h-5 text-amber-600" />
              <div>
                <span className="font-bold text-xs text-amber-950 block">
                  Bulk Price Editor Active
                </span>
                <span className="text-[11px] text-amber-800">
                  Every price input in the table below is now active. Tab or arrow down to reprice quickly!
                </span>
              </div>
            </div>

            {/* Batch % Inflation / Margin Adjuster */}
            <div className="flex items-center space-x-2 bg-white border border-amber-300 px-3 py-1.5 rounded-lg shadow-sm">
              <span className="font-bold text-slate-700 text-xs">Mass % Adjustment:</span>
              <select
                value={bulkPercentAdjust}
                onChange={(e) => setBulkPercentAdjust(e.target.value)}
                className="bg-slate-100 font-mono font-bold text-xs border border-slate-300 rounded px-2 py-0.5"
              >
                <option value="+5">+5% (Standard Increase)</option>
                <option value="+10">+10% (Festival / Peak Margin)</option>
                <option value="+15">+15% Markup</option>
                <option value="-5">-5% Clearance Discount</option>
                <option value="-10">-10% Flash Sale</option>
              </select>

              <button
                onClick={handleApplyBatchPercentAdjustment}
                className="bg-amber-600 hover:bg-amber-700 text-white font-bold px-3 py-1 rounded text-xs transition-colors shadow-sm"
              >
                Apply to All ({products.length} Items)
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Filter & Search Bar */}
      <div className="flex flex-wrap items-center justify-between mb-2.5 gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#94A3B8]" />
          <input
            type="text"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setActiveRowIdx(0);
            }}
            onKeyDown={(e) => {
              if (filtered.length === 0) return;
              if (e.key === 'ArrowDown') {
                e.preventDefault();
                setActiveRowIdx((prev) => {
                  const next = Math.min(filtered.length - 1, prev + 1);
                  if (tableContainerRef.current) {
                    const rowTop = next * 44;
                    const viewBottom = tableContainerRef.current.scrollTop + tableContainerRef.current.clientHeight;
                    if (rowTop + 44 > viewBottom) {
                      tableContainerRef.current.scrollTop = rowTop + 44 - tableContainerRef.current.clientHeight;
                    }
                  }
                  return next;
                });
              } else if (e.key === 'ArrowUp') {
                e.preventDefault();
                setActiveRowIdx((prev) => {
                  const next = Math.max(0, prev - 1);
                  if (tableContainerRef.current) {
                    const rowTop = next * 44;
                    if (rowTop < tableContainerRef.current.scrollTop) {
                      tableContainerRef.current.scrollTop = rowTop;
                    }
                  }
                  return next;
                });
              } else if (e.key === 'Enter') {
                const target = filtered[activeRowIdx] || filtered[0];
                if (target) {
                  e.preventDefault();
                  e.stopPropagation();
                  handleOpenQuickEdit(target);
                }
              }
            }}
            placeholder="Search items by name, type, size, code, or HSN (↑/↓ + Enter to edit)..."
            className="w-full h-[44px] lg:h-10 pl-9 pr-3 bg-white border border-[#E2E8F0] rounded-[6px] text-[16px] text-[#0F172A] mas-focus-ring"
          />
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <select
            value={selectedCategory}
            onChange={(e) => setSelectedCategory(e.target.value)}
            className="h-[44px] lg:h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-xs font-semibold text-[#0F172A] mas-focus-ring cursor-pointer"
            title="Filter items by Category"
          >
            <option value="All">All Categories</option>
            {categoryOptions.map((c) => {
              const rec = categories.find((cat) => cat.name === c);
              const disc = Number(rec?.default_mrp_discount_percent || 0);
              return (
                <option key={c} value={c}>
                  {show_mrp_discount_in_items && disc > 0 ? `${c} (${disc}% MRP Disc)` : c}
                </option>
              );
            })}
          </select>

          <button
            type="button"
            onClick={() => setShowHiddenTypes((prev) => !prev)}
            className={`h-[44px] lg:h-10 px-3 rounded-[6px] border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
              showHiddenTypes
                ? 'bg-[#EFF6FF] text-[#1D4ED8] border-[#2563EB]/40'
                : 'bg-white text-[#475569] border-[#E2E8F0] hover:bg-[#F1F5F9]'
            }`}
            title="Show items with hidden Type / Size variants"
          >
            {showHiddenTypes ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
            <span>
              Show Hidden Types{hiddenVariantProductCount > 0 ? ` (${hiddenVariantProductCount})` : ''}
            </span>
          </button>

          <div className="hidden md:flex items-center space-x-2 text-slate-600 text-[11px]">
            <span className="flex items-center space-x-1 bg-white border border-[#E2E8F0] px-2 py-0.5 rounded">
              <CornerDownLeft className="w-3 h-3 text-[#1E40AF]" />
              <span>Grid: <kbd className="font-mono font-bold text-[#0F172A]">Enter</kbd> saves &amp; moves to row below</span>
            </span>
            {isStockTrackingEnabled && (
              <span className="flex items-center space-x-1 bg-white border border-[#E2E8F0] px-2 py-0.5 rounded">
                <kbd className="font-mono font-bold text-[#0F172A]">Tab</kbd> jumps between Qty &amp; Price
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Active Search & Category Filter Chips */}
      <ActiveFilterChips
        className="mb-2.5"
        chips={[
          ...(search.trim()
            ? [{ key: 'search', label: 'Item Filter', value: search.trim(), onRemove: () => setSearch('') }]
            : []),
          ...(selectedCategory !== 'All'
            ? [{ key: 'category', label: 'Category', value: selectedCategory, onRemove: () => setSelectedCategory('All') }]
            : []),
        ]}
        onClearAll={() => {
          setSearch('');
          setSelectedCategory('All');
        }}
        summaryText={`${filtered.length} of ${products.length} items`}
      />

      {/* ========================================================================= */}
      {/* DESKTOP/TABLET (>=768px) SPREADSHEET GRID + MOBILE (<768px) STACKED CARDS */}
      {/* ========================================================================= */}
      <div className="md:hidden space-y-2.5 mb-3">
        {filtered.length === 0 ? (
          <EmptyState
            variant={search.trim() ? 'filtered' : 'empty'}
            title={search.trim() ? `No items match "${search}"` : 'No stock items created yet'}
            description={
              search.trim()
                ? 'Clear the search filter to browse your full item catalog.'
                : 'Add your first product above or import from Excel / PDF.'
            }
            onClearFilters={() => setSearch('')}
            actionLabel="+ Add First Item"
            onAction={() => {
              setEditingProduct(null);
              setShowAddModal(true);
            }}
          />
        ) : (
          filtered.slice(0, 60).map((prod) => {
            const defaultTier = prod.tiers.find((t) => t.is_default_sales_uom) || prod.tiers[0];
            return (
              <div
                key={`mob-prod-${prod.id}`}
                className="bg-white border border-[#E2E8F0] rounded-xl p-3.5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] space-y-2.5"
              >
                {/* Top Row: Item Name left + Selling Price right bold tabular */}
                <div className="flex items-start justify-between gap-2.5">
                  <div className="min-w-0">
                    <div className="font-bold text-[15px] text-[#0F172A] leading-snug">{prod.name}</div>
                    <div className="text-[11px] font-mono text-[#475569] mt-0.5">
                      {prod.item_code || prod.sku} &bull; HSN {prod.hsn_code || '—'}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-mono font-bold text-[16px] tabular-nums text-[#0F172A]">
                      {formatINR(defaultTier?.retail_price_paise || 0)}
                    </div>
                    <div className="text-[11px] text-[#475569]">Per {prod.base_uom_code}</div>
                  </div>
                </div>

                {/* Middle Row: Qty/Stock, Wholesale, GST, Variants chips */}
                <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold">
                  {isStockTrackingEnabled ? (
                    <span
                      className={`px-2.5 py-0.5 rounded-full font-mono tabular-nums ${
                        prod.current_stock_base_qty <= 0
                          ? 'mas-pill-overdue'
                          : prod.current_stock_base_qty < 50
                          ? 'mas-pill-partial'
                          : 'mas-pill-paid'
                      }`}
                    >
                      Stock: {prod.current_stock_base_qty} {prod.base_uom_code}
                    </span>
                  ) : (
                    <span className="bg-slate-100 text-[#475569] px-2.5 py-0.5 rounded-full">
                      Unit: {prod.base_uom_code}
                    </span>
                  )}
                  <span className="bg-[#EFF6FF] text-[#1E40AF] px-2.5 py-0.5 rounded-full font-mono tabular-nums">
                    Whsl: {formatINR(defaultTier?.wholesale_price_paise || 0)}
                  </span>
                  <span className="bg-slate-100 text-[#475569] px-2.5 py-0.5 rounded-full font-mono">
                    GST {prod.gst_rate}%
                  </span>
                  {prod.variants && prod.variants.length > 0 && (
                    <span className="bg-purple-50 text-purple-700 border border-purple-200 px-2.5 py-0.5 rounded-full">
                      {prod.variants.length} Variants
                    </span>
                  )}
                </div>

                {/* Bottom Action Strip: 44px tap targets */}
                <div className="grid grid-cols-3 gap-2 pt-1">
                  <button
                    type="button"
                    onClick={() => handleOpenQuickEdit(prod)}
                    className="min-h-[44px] rounded-lg bg-[#1E40AF] hover:bg-[#1D4ED8] text-white text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Edit</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedProductId(selectedProductId === prod.id ? null : prod.id)}
                    className="min-h-[44px] rounded-lg border border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <Layers className="w-3.5 h-3.5 text-[#1E40AF]" />
                    <span>Tiers</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setProductToDelete(prod)}
                    className="min-h-[44px] rounded-lg border border-red-200 bg-[#FEF2F2] text-[#B91C1C] text-xs font-semibold inline-flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Delete</span>
                  </button>
                </div>
              </div>
            );
          })
        )}
      </div>

      <div className="hidden md:flex bg-white border-2 border-orange-300 rounded-xl overflow-hidden flex-1 flex-col">
        <div
          ref={tableContainerRef}
          tabIndex={0}
          onKeyDown={(e) => {
            if (filtered.length === 0) return;
            const tag = (e.target as HTMLElement | null)?.tagName;
            if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActiveRowIdx((prev) => Math.min(filtered.length - 1, prev + 1));
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActiveRowIdx((prev) => Math.max(0, prev - 1));
            } else if (e.key === 'Enter') {
              const target = filtered[activeRowIdx] || filtered[0];
              if (target) {
                e.preventDefault();
                e.stopPropagation();
                handleOpenQuickEdit(target);
              }
            }
          }}
          className="overflow-x-auto overflow-y-auto flex-1 max-h-[calc(100vh-270px)] focus:outline-none"
        >
          <table className="w-full text-left border-collapse text-[15px]">
            <thead className="bg-orange-200/70 border-b-2 border-orange-300 text-[15px] font-bold text-slate-900 sticky top-0 select-none z-10">
              <tr>
                <th className="py-2 px-2 w-8 text-center">
                  <input
                    type="checkbox"
                    checked={filtered.length > 0 && selectedItemIds.size === filtered.length}
                    onChange={handleToggleSelectAll}
                    className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer w-3.5 h-3.5"
                    title="Select / Deselect All Items"
                  />
                </th>
                <th className="py-2 px-3 w-10 text-center">#</th>
                <th className="py-2 px-3 w-28">Item Code</th>
                <th className="py-2 px-4">Item Description</th>
                <th className="py-2 px-3 w-20 text-center">Unit</th>

                {/* 1. STOCK QTY COLUMN */}
                {isStockTrackingEnabled && (
                  <th className="py-2 px-3 w-36 text-right bg-blue-50/80 text-blue-900 border-x border-blue-200">
                    <div className="flex items-center justify-end space-x-1">
                      <span>Stock Qty</span>
                      <span className="text-[10px] text-blue-600 font-normal">[Enter &darr;]</span>
                    </div>
                  </th>
                )}

                {/* 2. SELLING PRICE COLUMN (DIRECTLY LIVE IN BULK PRICE MODE) */}
                <th
                  className={`py-2 px-3 w-40 text-right border-r transition-colors ${
                    bulkPriceMode
                      ? 'bg-amber-100/90 text-amber-950 border-amber-300'
                      : 'bg-emerald-50/80 text-emerald-900 border-emerald-200'
                  }`}
                >
                  <div className="flex items-center justify-end space-x-1">
                    <span>Selling Price (₹)</span>
                    <span className="text-[10px] text-emerald-700 font-normal">
                      {bulkPriceMode ? '[Live Bulk]' : '[Enter ↓]'}
                    </span>
                  </div>
                </th>

                <th className="py-2 px-3 w-28 text-right">Wholesale (₹)</th>
                <th className="py-2 px-3 w-20 text-center">GST %</th>
                <th className="py-2 px-3 w-28 text-center">Pack Info</th>
                <th className="py-2 px-3 w-28 text-center">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200 font-normal">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={isStockTrackingEnabled ? 11 : 10} className="p-6">
                    <EmptyState
                      variant={search.trim() ? 'filtered' : 'empty'}
                      title={search.trim() ? `No items match "${search}"` : 'No stock items created yet'}
                      onClearFilters={() => setSearch('')}
                      actionLabel="+ Add First Item"
                      onAction={() => {
                        setEditingProduct(null);
                        setShowAddModal(true);
                      }}
                    />
                  </td>
                </tr>
              ) : (
                <>
                  {offsetY > 0 && (
                    <tr style={{ height: `${offsetY}px` }} aria-hidden="true">
                      <td colSpan={isStockTrackingEnabled ? 11 : 10} className="p-0 border-none" />
                    </tr>
                  )}
                  {filtered.slice(startIndex, endIndex).map((prod, sliceIdx) => {
                    const idx = startIndex + sliceIdx;
                    const defaultTier = prod.tiers.find((t) => t.is_default_sales_uom) || prod.tiers[0];
                    const boxTier = prod.tiers.find((t) => t.uom_code === 'BOX');

                    const isEditingQty = editingCell?.rowIdx === idx && editingCell?.field === 'qty';
                    const isEditingPrice = editingCell?.rowIdx === idx && editingCell?.field === 'price';
                    const isQtySaved = savedCell?.id === prod.id && savedCell?.field === 'qty';
                    const isPriceSaved = savedCell?.id === prod.id && savedCell?.field === 'price';

                  return (
                    <tr
                      key={prod.id}
                      onMouseEnter={() => setActiveRowIdx(idx)}
                      className={`h-[44px] transition-colors ${
                        isQtySaved || isPriceSaved
                          ? 'bg-[#ECFDF5]'
                          : idx === activeRowIdx
                          ? 'bg-orange-100 ring-2 ring-inset ring-orange-400'
                          : isEditingQty || isEditingPrice
                          ? 'bg-[#EFF6FF]/60'
                          : 'hover:bg-[#F1F5F9]'
                      }`}
                    >
                      <td className="py-2 px-2 text-center" onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          checked={selectedItemIds.has(prod.id)}
                          onChange={() => handleToggleSelectProduct(prod.id)}
                          className="rounded border-slate-300 text-blue-600 focus:ring-blue-500 cursor-pointer w-3.5 h-3.5"
                        />
                      </td>
                      <td className="py-2 px-3 text-center text-slate-400 font-mono text-[11px]">
                        {idx + 1}
                      </td>

                      <td className="py-2 px-3">
                        <span className="bg-slate-100 text-slate-800 font-mono font-bold px-1.5 py-0.5 rounded border border-slate-200 text-[11px]">
                          {prod.item_code || prod.sku}
                        </span>
                      </td>

                      <td className="py-2 px-4">
                        <div className="flex items-center space-x-2">
                          <span
                            onClick={() => handleOpenQuickEdit(prod)}
                            className="font-semibold text-slate-900 hover:text-blue-700 cursor-pointer"
                            title="Click to edit item & variants"
                          >
                            {(() => {
                              const activeList = (prod.variants && prod.variants.length > 0 ? prod.variants : prod.sizes) || [];
                              const visibleVars = activeList.filter((v) => !v.is_hidden);
                              if (visibleVars.length === 1) {
                                const v = visibleVars[0] as any;
                                return formatFullItemName(prod.name, v.variant_type, v.size);
                              }
                              return prod.name;
                            })()}
                          </span>
                          {(() => {
                            const activeList = (prod.variants && prod.variants.length > 0 ? prod.variants : prod.sizes) || [];
                            if (activeList.length === 0) return null;
                            const visibleVarCount = activeList.filter((v) => !v.is_hidden).length;
                            const hiddenVarCount = activeList.length - visibleVarCount;
                            return (
                              <span className="inline-flex items-center gap-1">
                                <span
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    handleOpenQuickEdit(prod);
                                  }}
                                  className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-purple-100 text-purple-700 border border-purple-200 cursor-pointer hover:bg-purple-200 transition-colors"
                                  title="Click to view & manage types and sizes"
                                >
                                  <Layers className="w-3 h-3 mr-1 text-purple-600" />
                                  {showHiddenTypes ? activeList.length : visibleVarCount} Variants
                                </span>
                                {showHiddenTypes && hiddenVarCount > 0 && (
                                  <span
                                    onClick={(e) => {
                                      e.stopPropagation();
                                      handleOpenQuickEdit(prod);
                                    }}
                                    className="inline-flex items-center px-2 py-0.5 rounded-full text-[10px] font-bold bg-slate-200 text-[#475569] cursor-pointer"
                                    title="Contains hidden variant types — click to manage visibility"
                                  >
                                    {hiddenVarCount} HIDDEN
                                  </span>
                                )}
                              </span>
                            );
                          })()}
                        </div>
                        <div className="text-[10px] text-slate-500 flex flex-wrap items-center gap-2">
                          <span>HSN: <strong className="font-mono text-slate-700">{prod.hsn_code || '—'}</strong></span>
                          {prod.category_name && (
                            <span>&bull; {prod.category_name}</span>
                          )}
                          {(prod.mrp_paise || 0) > 0 && (
                            <span className="font-mono text-[#2563EB] font-semibold">
                              &bull; MRP {formatINR(prod.mrp_paise || 0)} ({clampMrpDiscountPercent(prod.mrp_discount_percent ?? 0)}% off)
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-2 px-3 text-center font-semibold text-slate-600">
                        {prod.base_uom_code}
                      </td>

                      {/* 1. SPREADSHEET CELL: STOCK QTY */}
                      {isStockTrackingEnabled && (
                      <td
                        className={`py-1.5 px-3 text-right border-x border-blue-200 relative cursor-pointer ${
                          isEditingQty ? 'bg-white ring-2 ring-blue-600 ring-inset' : 'hover:bg-blue-50/50'
                        }`}
                        onClick={() => {
                          if (!isEditingQty) handleStartCellEdit(idx, 'qty');
                        }}
                      >
                        {isEditingQty ? (
                          <div className="flex items-center space-x-1">
                            <input
                              ref={cellInputRef}
                              type="number"
                              step="any"
                              value={editValue}
                              onChange={(e) => setEditValue(e.target.value)}
                              onBlur={() => handleSaveCellEdit(idx, 'qty')}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleSaveCellEdit(idx, 'qty', 'NEXT_ROW');
                                } else if (e.key === 'Tab') {
                                  e.preventDefault();
                                  handleSaveCellEdit(idx, 'qty', 'NEXT_COL');
                                } else if (e.key === 'ArrowDown') {
                                  e.preventDefault();
                                  handleSaveCellEdit(idx, 'qty', 'NEXT_ROW');
                                } else if (e.key === 'ArrowUp') {
                                  e.preventDefault();
                                  handleSaveCellEdit(idx, 'qty', 'PREV_ROW');
                                } else if (e.key === 'Escape') {
                                  setEditingCell(null);
                                }
                              }}
                              className="w-full text-right font-mono font-bold text-sm bg-blue-50/20 text-slate-900 py-0.5 px-1 rounded focus:outline-none border-0"
                            />
                            <button
                              onMouseDown={(e) => {
                                e.preventDefault();
                                handleSaveCellEdit(idx, 'qty', 'NEXT_ROW');
                              }}
                              className="bg-blue-600 text-white p-1 rounded hover:bg-blue-700"
                            >
                              <Check className="w-3 h-3" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-end space-x-2 group">
                            <div className="text-right">
                              <span
                                className={`font-mono font-bold text-sm ${
                                  prod.current_stock_base_qty < 50 ? 'text-red-600' : 'text-slate-900'
                                }`}
                              >
                                {prod.current_stock_base_qty}
                              </span>
                              <span className="text-[10px] text-slate-500 ml-1">{prod.base_uom_code}</span>
                            </div>
                            {isQtySaved ? (
                              <span className="bg-emerald-600 text-white text-[9px] font-bold px-1.5 py-0.2 rounded">
                                Saved!
                              </span>
                            ) : (
                              <span className="opacity-0 group-hover:opacity-100 text-blue-600 text-[10px] font-mono">
                                edit
                              </span>
                            )}
                          </div>
                        )}
                      </td>
                      )}

                      {/* 2. SPREADSHEET CELL: SELLING PRICE */}
                      <td
                        className={`py-1.5 px-3 text-right border-r border-emerald-200 relative ${
                          bulkPriceMode
                            ? 'bg-amber-50/60'
                            : isEditingPrice
                            ? 'bg-white ring-2 ring-emerald-600 ring-inset'
                            : 'hover:bg-emerald-50/50 cursor-pointer'
                        }`}
                        onClick={() => {
                          if (!bulkPriceMode && !isEditingPrice) handleStartCellEdit(idx, 'price');
                        }}
                      >
                        {bulkPriceMode ? (
                          // High-End Bulk Price Mode: Live direct input on all rows!
                          <input
                            type="number"
                            step="any"
                            defaultValue={toRupees(defaultTier.retail_price_paise)}
                            onBlur={(e) => handleBulkDirectPriceChange(prod.id, e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === 'Enter') {
                                e.preventDefault();
                                handleBulkDirectPriceChange(prod.id, (e.target as HTMLInputElement).value);
                                // Focus next row's input
                                const nextInput = (e.target as HTMLElement).closest('tr')?.nextElementSibling?.querySelector('input[type="number"]');
                                (nextInput as HTMLInputElement)?.focus();
                                (nextInput as HTMLInputElement)?.select();
                              }
                            }}
                            className="w-full text-right font-mono font-bold text-xs bg-white text-emerald-900 border border-amber-300 rounded py-1 px-1.5 focus:border-amber-600 focus:ring-1 focus:ring-amber-500"
                          />
                        ) : isEditingPrice ? (
                          <div className="flex items-center space-x-1">
                            <input
                              ref={cellInputRef}
                              type="number"
                              step="any"
                              value={editValue}
                              onChange={(e) => setEditValue(e.target.value)}
                              onBlur={() => handleSaveCellEdit(idx, 'price')}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  e.preventDefault();
                                  handleSaveCellEdit(idx, 'price', 'NEXT_ROW');
                                } else if (e.key === 'Tab') {
                                  e.preventDefault();
                                  handleSaveCellEdit(idx, 'price', 'NEXT_COL');
                                } else if (e.key === 'ArrowDown') {
                                  e.preventDefault();
                                  handleSaveCellEdit(idx, 'price', 'NEXT_ROW');
                                } else if (e.key === 'ArrowUp') {
                                  e.preventDefault();
                                  handleSaveCellEdit(idx, 'price', 'PREV_ROW');
                                } else if (e.key === 'Escape') {
                                  setEditingCell(null);
                                }
                              }}
                              className="w-full text-right font-mono font-bold text-sm bg-emerald-50/20 text-slate-900 py-0.5 px-1 rounded focus:outline-none border-0"
                            />
                            <button
                              onMouseDown={(e) => {
                                e.preventDefault();
                                handleSaveCellEdit(idx, 'price', 'NEXT_ROW');
                              }}
                              className="bg-emerald-600 text-white p-1 rounded hover:bg-emerald-700"
                            >
                              <Check className="w-3 h-3" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center justify-end space-x-2 group">
                            <span className="font-mono font-bold text-sm text-emerald-800">
                              {formatINR(defaultTier.retail_price_paise)}
                            </span>
                            {isPriceSaved ? (
                              <span className="bg-emerald-600 text-white text-[9px] font-bold px-1.5 py-0.2 rounded">
                                Saved!
                              </span>
                            ) : (
                              <span className="opacity-0 group-hover:opacity-100 text-emerald-600 text-[10px] font-mono">
                                edit
                              </span>
                            )}
                          </div>
                        )}
                      </td>

                      <td className="py-2 px-3 num-align font-mono font-semibold text-slate-700">
                        {formatINR(defaultTier.wholesale_price_paise)}
                      </td>

                      <td className="py-2 px-3 text-center font-mono text-slate-600">
                        {prod.gst_rate}%
                      </td>

                      <td className="py-2 px-3 text-center text-[11px] text-slate-600">
                        {boxTier ? (
                          <span className="bg-slate-100 border border-slate-200 px-2 py-0.5 rounded font-mono">
                            {isStockTrackingEnabled
                              ? `${(prod.current_stock_base_qty / boxTier.conversion_multiplier).toFixed(1)} Boxes`
                              : `${boxTier.conversion_multiplier} ${prod.base_uom_code}/Box`}
                          </span>
                        ) : (
                          <span className="text-slate-400">Single UOM</span>
                        )}
                      </td>

                      {/* Actions: Quick Edit, Tiers, Delete */}
                      <td className="py-2 px-3 text-center">
                        <div className="flex items-center justify-center space-x-1.5">
                          <button
                            onClick={() => handleOpenQuickEdit(prod)}
                            className="text-slate-600 hover:text-blue-600 p-1 rounded hover:bg-slate-100 transition-colors cursor-pointer"
                            title="Quick Edit Product Details"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>

                          <button
                            onClick={() => setSelectedProductId(selectedProductId === prod.id ? null : prod.id)}
                            className="text-blue-600 hover:text-blue-800 font-semibold text-[11px] px-1 cursor-pointer"
                            title="View Multi-tier units & packs"
                          >
                            {selectedProductId === prod.id ? 'Hide' : 'Tiers'}
                          </button>

                          <button
                            onClick={() => setProductToDelete(prod)}
                            className="text-slate-400 hover:text-red-600 p-1 rounded hover:bg-red-50 transition-colors cursor-pointer"
                            title="Delete Item from Inventory"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
                {filtered.length > endIndex && (
                  <tr style={{ height: `${(filtered.length - endIndex) * 48}px` }} aria-hidden="true">
                    <td colSpan={isStockTrackingEnabled ? 11 : 10} className="p-0 border-none" />
                  </tr>
                )}
              </>
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* ========================================================================= */}
      {/* MODAL 1: UNIVERSAL MULTI-FORMAT IMPORTER (EXCEL, PDF, BILL PHOTOS, CSV, JSON) */}
      {/* ========================================================================= */}
      {showUniversalModal && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-300 rounded-xl max-w-7xl w-full shadow-2xl overflow-hidden flex flex-col max-h-[92vh] animate-in zoom-in-95 duration-150">
            {/* Modal Header */}
            <div className="bg-slate-900 text-white px-5 py-3.5 flex justify-between items-center">
              <div className="flex items-center space-x-2.5">
                {uploadedFileType === 'EXCEL' && <FileSpreadsheet className="w-5 h-5 text-emerald-400" />}
                {uploadedFileType === 'PDF' && <FileText className="w-5 h-5 text-red-400" />}
                {uploadedFileType === 'IMAGE' && <ImageIcon className="w-5 h-5 text-purple-400" />}
                {uploadedFileType === 'CSV' && <FileSpreadsheet className="w-5 h-5 text-blue-400" />}
                {uploadedFileType === 'JSON' && <Layers className="w-5 h-5 text-amber-400" />}
                {uploadedFileType === 'TXT' && <FileText className="w-5 h-5 text-slate-300" />}
                <div>
                  <h2 className="font-bold text-sm flex items-center space-x-2">
                    <span>Universal Product Importer & Price Updater</span>
                    <span className="text-[11px] font-mono px-2 py-0.5 rounded bg-slate-800 text-blue-400 border border-slate-700">
                      Format: {uploadedFileType}
                    </span>
                  </h2>
                  <p className="text-slate-400 text-[11px]">
                    {uploadedFileName} ({uploadedFileSize}) &bull; Supported formats: Excel (.xlsx/.xls), CSV, and PDF only
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowUniversalModal(false)}
                className="text-slate-400 hover:text-white p-1 rounded hover:bg-slate-800 transition-colors cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Modal Body */}
            <div className="p-5 overflow-y-auto flex-1 space-y-4">
              {/* Persistent Loud Error Banner for Atomic Bulk Commit Failures */}
              {bulkImportError && (
                <div className="bg-red-50 border border-red-300 rounded-[6px] p-3 text-xs text-red-900 flex items-start justify-between gap-3">
                  <div className="flex items-start gap-2.5">
                    <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
                    <div>
                      <div className="font-bold">Bulk Import Rejected / Halted</div>
                      <p className="mt-0.5 font-mono text-[11px] break-all">{bulkImportError}</p>
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setBulkImportError(null)}
                    className="text-red-500 hover:text-red-800 cursor-pointer shrink-0"
                    aria-label="Dismiss import error"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>
              )}

              {/* Sequential 250-Row Batch Commit Progress Bar */}
              {bulkImportProgress && (
                <div className="bg-[#EFF6FF] border border-[#DBEAFE] rounded-[6px] p-3 space-y-1.5 text-xs">
                  <div className="flex items-center justify-between font-semibold text-[#1E40AF]">
                    <span>
                      Committed {bulkImportProgress.committed} / {bulkImportProgress.total} items...
                    </span>
                    <span className="font-mono text-[11px]">
                      Batch {bulkImportProgress.batchIndex} of {bulkImportProgress.totalBatches}
                    </span>
                  </div>
                  <div className="w-full h-2 bg-white border border-[#DBEAFE] rounded-full overflow-hidden">
                    <div
                      className="h-full bg-[#2563EB] transition-all duration-150"
                      style={{
                        width: `${Math.min(
                          100,
                          Math.round((bulkImportProgress.committed / Math.max(1, bulkImportProgress.total)) * 100)
                        )}%`,
                      }}
                    />
                  </div>
                </div>
              )}

              {/* Optional Alert Banner */}
              {uploadError && (
                <div className="bg-amber-50 border border-amber-300 rounded-lg p-3 text-xs text-amber-950 flex items-start space-x-2.5">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div className="flex-1 space-y-1">
                    <p className="font-semibold">{uploadError}</p>
                    <div className="flex items-center space-x-3 pt-1 text-[11px]">
                      <button
                        type="button"
                        onClick={() => setActiveModalTab('PASTE')}
                        className="text-amber-800 underline font-bold hover:text-amber-950 cursor-pointer"
                      >
                        Switch to Paste Text Tab &rarr;
                      </button>
                      <button
                        type="button"
                        onClick={handleAddNewRowToUniversal}
                        className="text-amber-800 underline font-bold hover:text-amber-950 cursor-pointer"
                      >
                        + Add Items Manually &rarr;
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* View Switcher Tabs */}
              <div className="flex items-center justify-between border-b border-slate-200 pb-2">
                <div className="flex items-center space-x-2">
                  <button
                    type="button"
                    onClick={() => setActiveModalTab('GRID')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center space-x-1.5 ${
                      activeModalTab === 'GRID'
                        ? 'bg-slate-900 text-white shadow-flat'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    <span>Extracted Items Table ({universalExtractedItems.length})</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setActiveModalTab('PASTE')}
                    className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all cursor-pointer flex items-center space-x-1.5 ${
                      activeModalTab === 'PASTE'
                        ? 'bg-slate-900 text-white shadow-flat'
                        : 'text-slate-600 hover:text-slate-900 hover:bg-slate-100'
                    }`}
                  >
                    <Edit3 className="w-3.5 h-3.5" />
                    <span>Paste / Edit Raw Text</span>
                  </button>
                </div>

                <div className="flex items-center space-x-2">
                  {/* Download Sample Template Dropdown */}
                  <div className="relative">
                    <button
                      type="button"
                      onClick={() => setShowDownloadSampleMenu(!showDownloadSampleMenu)}
                      className="px-2.5 py-1 bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 rounded font-semibold text-xs flex items-center space-x-1 cursor-pointer transition-colors"
                      title="Download clean CSV or Excel sample with Types & Sizes columns"
                    >
                      <Download className="w-3.5 h-3.5 text-blue-600" />
                      <span>Download Sample Template</span>
                      <ChevronDown className="w-3 h-3 text-slate-400" />
                    </button>

                    {showDownloadSampleMenu && (
                      <div className="absolute right-0 mt-1 w-52 bg-white rounded-lg shadow-xl border border-slate-200 py-1 z-30">
                        <button
                          type="button"
                          onClick={() => {
                            downloadSampleProductTemplate('xlsx');
                            setShowDownloadSampleMenu(false);
                          }}
                          className="w-full px-3 py-1.5 text-left text-xs font-semibold text-slate-700 hover:bg-blue-50 hover:text-blue-700 flex items-center space-x-2 cursor-pointer"
                        >
                          <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                          <span>Excel Template (.xlsx)</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            downloadSampleProductTemplate('csv');
                            setShowDownloadSampleMenu(false);
                          }}
                          className="w-full px-3 py-1.5 text-left text-xs font-semibold text-slate-700 hover:bg-blue-50 hover:text-blue-700 flex items-center space-x-2 cursor-pointer"
                        >
                          <FileText className="w-3.5 h-3.5 text-blue-600" />
                          <span>CSV Template (.csv)</span>
                        </button>
                      </div>
                    )}
                  </div>

                  {activeModalTab === 'GRID' && (
                    <button
                      type="button"
                      onClick={handleAddNewRowToUniversal}
                      className="px-3 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded font-bold text-xs shadow-flat flex items-center space-x-1 transition-colors cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      <span>Add Row</span>
                    </button>
                  )}
                </div>
              </div>

              {isProcessingFile ? (
                <div className="p-6 space-y-3">
                  <div className="font-bold text-sm text-[#0F172A] text-center">
                    {processingStatusMsg || `Scanning & Extracting Items from ${uploadedFileName}...`}
                  </div>
                  <SkeletonLoader variant="table" rows={5} columns={5} />
                </div>
              ) : activeModalTab === 'PASTE' ? (
                /* PASTE / RAW TEXT VIEW */
                <div className="space-y-3">
                  <p className="text-slate-600 text-xs">
                    Paste raw catalog lines, quotation text, or copy-pasted invoice text below. The smart parser automatically recognizes item names, rates, SKUs, and units:
                  </p>
                  <textarea
                    rows={12}
                    value={pastedText}
                    onChange={(e) => setPastedText(e.target.value)}
                    placeholder={`Paste text here, for example:\nHavells 9W LED Bulb, HAV-9W, 120.00, 50, PCS, 18%\nAnchor Roma 6A Switch @ 45 ... ROMA-6A\nPolycab 2.5 sqmm Wire 90m - ₹2400 - Qty: 20\n1  Philips Batten  8539  10  PCS  280.00`}
                    className="w-full font-mono text-xs p-3 bg-slate-50 border border-slate-300 rounded-lg focus:bg-white focus:border-blue-600 focus:ring-0 leading-relaxed"
                  />
                  <div className="flex justify-between items-center">
                    <span className="text-slate-400 text-[11px]">
                      {pastedText.split('\n').filter(Boolean).length} lines entered
                    </span>
                    <button
                      type="button"
                      onClick={handleParsePastedText}
                      disabled={!pastedText.trim()}
                      className="px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:bg-slate-300 text-white font-bold text-xs rounded-lg shadow-flat flex items-center space-x-1.5 cursor-pointer"
                    >
                      <Sparkles className="w-4 h-4" />
                      <span>Extract & Populate Table</span>
                    </button>
                  </div>
                </div>
              ) : (
                <>
                  {/* Top Stats & Filter Tabs */}
                  {(() => {
                    const totalCount = universalExtractedItems.length;
                    const newCount = universalExtractedItems.filter((x) => !x.isExisting).length;
                    const updateCount = universalExtractedItems.filter((x) => x.isExisting).length;
                    const selectedCount = universalExtractedItems.filter((x) => x.selected).length;

                    const displayedItems = universalExtractedItems.filter((it) => {
                      if (importTabFilter === 'NEW') return !it.isExisting;
                      if (importTabFilter === 'EXISTING') return it.isExisting;
                      return true;
                    });
                    const IMPORT_PAGE_SIZE = 100;
                    const importTotalPages = Math.max(1, Math.ceil(displayedItems.length / IMPORT_PAGE_SIZE));
                    const safeImportPage = Math.min(importPreviewPage, importTotalPages);
                    const importPageStart = (safeImportPage - 1) * IMPORT_PAGE_SIZE;
                    const paginatedItems = displayedItems.slice(importPageStart, importPageStart + IMPORT_PAGE_SIZE);

                    return (
                      <>
                        <div className="flex flex-wrap items-center justify-between gap-3 bg-slate-50 border border-slate-200 rounded-lg p-2.5">
                          <div className="flex items-center space-x-2">
                            <button
                              type="button"
                              onClick={() => {
                                setImportTabFilter('ALL');
                                setImportPreviewPage(1);
                              }}
                              className={`px-3 py-1 rounded text-xs font-bold transition-colors cursor-pointer ${
                                importTabFilter === 'ALL'
                                  ? 'bg-blue-600 text-white shadow-flat'
                                  : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                              }`}
                            >
                              All Items ({totalCount})
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setImportTabFilter('NEW');
                                setImportPreviewPage(1);
                              }}
                              className={`px-3 py-1 rounded text-xs font-bold transition-colors cursor-pointer ${
                                importTabFilter === 'NEW'
                                  ? 'bg-emerald-600 text-white shadow-flat'
                                  : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                              }`}
                            >
                              New Products ({newCount})
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setImportTabFilter('EXISTING');
                                setImportPreviewPage(1);
                              }}
                              className={`px-3 py-1 rounded text-xs font-bold transition-colors cursor-pointer ${
                                importTabFilter === 'EXISTING'
                                  ? 'bg-amber-600 text-white shadow-flat'
                                  : 'bg-white border border-slate-300 text-slate-700 hover:bg-slate-100'
                              }`}
                            >
                              Price/Stock Updates ({updateCount})
                            </button>
                          </div>

                          <div className="flex items-center space-x-2 text-xs">
                            <button
                              type="button"
                              onClick={() =>
                                setUniversalExtractedItems(
                                  universalExtractedItems.map((it) => ({ ...it, selected: true }))
                                )
                              }
                              className="px-2.5 py-1 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-semibold rounded cursor-pointer"
                            >
                              Select All
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setUniversalExtractedItems(
                                  universalExtractedItems.map((it) => ({ ...it, selected: false }))
                                )
                              }
                              className="px-2.5 py-1 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 font-semibold rounded cursor-pointer"
                            >
                              Deselect All
                            </button>
                          </div>
                        </div>

                        {/* Optional Scanned Bill Photo Side-by-Side Preview */}
                        {uploadedFileType === 'IMAGE' && uploadedImagePreview && (
                          <div className="bg-purple-50 border border-purple-200 rounded-lg p-3 flex items-start space-x-4">
                            <div className="w-36 h-28 shrink-0 bg-white border border-purple-300 rounded overflow-hidden shadow-inner flex items-center justify-center">
                              <img
                                src={uploadedImagePreview}
                                alt="Scanned Bill"
                                className="object-contain w-full h-full"
                              />
                            </div>
                            <div className="flex-1 text-xs text-purple-900 space-y-1">
                              <div className="font-bold flex items-center space-x-1.5 text-purple-950">
                                <Sparkles className="w-4 h-4 text-purple-600" />
                                <span>Scanned Invoice Preview & Visual Verification</span>
                              </div>
                              <p className="text-purple-800 text-[11px]">
                                Review the photo of the bill on the left and edit or add the recognized line items in the table below before adding them to your inventory.
                              </p>
                            </div>
                          </div>
                        )}

                        {/* Editable Extracted Table */}
                        <div className="border border-slate-300 rounded-lg overflow-hidden shadow-inner">
                          <div className="max-h-[50vh] overflow-auto">
                            <table className="w-full min-w-[1180px] text-left border-collapse text-xs">
                              <thead className="bg-slate-100 border-b border-slate-300 text-[11px] font-semibold text-slate-700 sticky top-0 z-10 shadow-sm">
                                <tr>
                                  <th className="py-2.5 px-3 w-10 text-center whitespace-nowrap">
                                    <input
                                      type="checkbox"
                                      checked={
                                        displayedItems.length > 0 &&
                                        displayedItems.every((it) => it.selected)
                                      }
                                      onChange={(e) => {
                                        const checked = e.target.checked;
                                        const displayedIds = new Set(displayedItems.map((x) => x.id));
                                        setUniversalExtractedItems(
                                          universalExtractedItems.map((it) =>
                                            displayedIds.has(it.id) ? { ...it, selected: checked } : it
                                          )
                                        );
                                      }}
                                      className="rounded text-blue-600 focus:ring-0 cursor-pointer"
                                    />
                                  </th>
                                  <th className="py-2.5 px-3 w-20 text-center whitespace-nowrap">Status</th>
                                  <th className="py-2.5 px-3 w-32 text-center whitespace-nowrap">Types & Sizes</th>
                                  <th className="py-2.5 px-3 min-w-[240px] whitespace-nowrap">Item Description</th>
                                  <th className="py-2.5 px-3 min-w-[130px] w-32 whitespace-nowrap">Item Code</th>
                                  <th className="py-2.5 px-3 w-20 text-center whitespace-nowrap">Unit</th>
                                  <th className="py-2.5 px-3 w-28 text-right whitespace-nowrap">Cost (₹)</th>
                                  <th className="py-2.5 px-3 w-28 text-right whitespace-nowrap">Taxable (₹)</th>
                                  <th className="py-2.5 px-3 w-28 text-right whitespace-nowrap">Memo (₹)</th>
                                  {isStockTrackingEnabled && <th className="py-2.5 px-3 w-28 text-right whitespace-nowrap">Stock Qty</th>}
                                  <th className="py-2.5 px-3 w-24 text-center whitespace-nowrap">GST %</th>
                                  <th className="py-2.5 px-2 w-12 text-center whitespace-nowrap">Del</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-200">
                                {displayedItems.length === 0 ? (
                                  <tr>
                                    <td colSpan={isStockTrackingEnabled ? 12 : 11} className="py-10 text-center text-slate-400">
                                      <div className="flex flex-col items-center justify-center space-y-2">
                                        <AlertCircle className="w-6 h-6 text-slate-300" />
                                        <p className="font-semibold text-xs">No items currently in list.</p>
                                        <div className="flex items-center space-x-2 pt-1">
                                          <button
                                            type="button"
                                            onClick={handleAddNewRowToUniversal}
                                            className="px-3 py-1 bg-blue-600 hover:bg-blue-700 text-white rounded font-bold text-xs shadow-flat cursor-pointer"
                                          >
                                            + Add First Item
                                          </button>
                                          <button
                                            type="button"
                                            onClick={() => setActiveModalTab('PASTE')}
                                            className="px-3 py-1 bg-white border border-slate-300 hover:bg-slate-100 text-slate-700 rounded font-bold text-xs cursor-pointer"
                                          >
                                            Paste Raw Text
                                          </button>
                                        </div>
                                      </div>
                                    </td>
                                  </tr>
                                ) : (
                                  paginatedItems.map((it) => {
                                    const isExpanded = expandedProductIds.has(it.id);
                                    const variantCount = it.variants?.length || 0;

                                    return (
                                      <React.Fragment key={it.id}>
                                        <tr
                                          className={`transition-colors ${
                                            it.selected
                                              ? it.isExisting
                                                ? 'bg-amber-50/40 hover:bg-amber-50'
                                                : isExpanded
                                                ? 'bg-purple-50/30'
                                                : 'bg-white hover:bg-slate-50'
                                              : 'bg-slate-50 opacity-60'
                                          }`}
                                        >
                                          <td className="py-2 px-3 text-center">
                                            <input
                                              type="checkbox"
                                              checked={it.selected}
                                              onChange={(e) =>
                                                setUniversalExtractedItems(
                                                  universalExtractedItems.map((x) =>
                                                    x.id === it.id ? { ...x, selected: e.target.checked } : x
                                                  )
                                                )
                                              }
                                              className="rounded text-blue-600 focus:ring-0 cursor-pointer"
                                            />
                                          </td>
                                          <td className="py-2 px-3 text-center">
                                            {it.isExisting ? (
                                              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-amber-100 text-amber-800 border border-amber-300">
                                                Update
                                              </span>
                                            ) : (
                                              <span className="inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold bg-emerald-100 text-emerald-800 border border-emerald-300">
                                                New
                                              </span>
                                            )}
                                          </td>
                                          {/* Types & Sizes Badge */}
                                          <td className="py-2 px-3 text-center">
                                            {variantCount > 0 ? (
                                              <button
                                                type="button"
                                                onClick={() => toggleExpandImportItem(it.id)}
                                                className={`px-2 py-1 rounded text-[10px] font-bold flex items-center justify-center space-x-1 cursor-pointer transition-colors w-full ${
                                                  isExpanded
                                                    ? 'bg-purple-600 text-white shadow-sm'
                                                    : 'bg-purple-100 text-purple-900 border border-purple-300 hover:bg-purple-200'
                                                }`}
                                                title="Click to view/edit Types & Sizes"
                                              >
                                                <Layers className="w-3 h-3" />
                                                <span>{variantCount} Variant{variantCount === 1 ? '' : 's'}</span>
                                                {isExpanded ? (
                                                  <ChevronUp className="w-3 h-3" />
                                                ) : (
                                                  <ChevronDown className="w-3 h-3" />
                                                )}
                                              </button>
                                            ) : (
                                              <button
                                                type="button"
                                                onClick={() => handleAddVariantToImportItem(it.id)}
                                                className="px-2 py-0.5 rounded text-[10px] font-medium text-slate-500 hover:text-purple-700 hover:bg-purple-50 border border-slate-200 border-dashed flex items-center justify-center space-x-1 cursor-pointer transition-colors w-full"
                                                title="Add Types & Sizes to this item"
                                              >
                                                <Plus className="w-3 h-3 text-purple-600" />
                                                <span>+ Add</span>
                                              </button>
                                            )}
                                          </td>
                                          <td className="py-2 px-3 font-semibold text-slate-900 min-w-[240px]">
                                            <input
                                              type="text"
                                              value={it.name}
                                              title={it.name}
                                              placeholder="Item Description"
                                              onChange={(e) =>
                                                setUniversalExtractedItems(
                                                  universalExtractedItems.map((x) =>
                                                    x.id === it.id ? { ...x, name: e.target.value } : x
                                                  )
                                                )
                                              }
                                              className="w-full min-w-[220px] bg-transparent border border-transparent focus:border-blue-400 focus:bg-white p-1 rounded font-medium text-xs text-slate-900"
                                            />
                                          </td>
                                          <td className="py-2 px-3 font-mono font-bold text-slate-800 min-w-[130px]">
                                            <input
                                              type="text"
                                              value={it.sku}
                                              title={it.sku}
                                              onChange={(e) =>
                                                setUniversalExtractedItems(
                                                  universalExtractedItems.map((x) =>
                                                    x.id === it.id ? { ...x, sku: e.target.value } : x
                                                  )
                                                )
                                              }
                                              className="w-full min-w-[110px] bg-transparent border border-transparent focus:border-blue-400 focus:bg-white font-mono text-xs p-1 rounded"
                                            />
                                          </td>
                                          <td className="py-2 px-3 text-center">
                                            <input
                                              type="text"
                                              value={it.unit}
                                              onChange={(e) =>
                                                setUniversalExtractedItems(
                                                  universalExtractedItems.map((x) =>
                                                    x.id === it.id ? { ...x, unit: e.target.value.toUpperCase() } : x
                                                  )
                                                )
                                              }
                                              className="w-14 text-center font-bold text-slate-700 bg-transparent border border-transparent focus:border-blue-400 focus:bg-white p-1 rounded text-xs"
                                            />
                                          </td>
                                          <td className="py-2 px-3 text-right">
                                            <input
                                              type="number"
                                              step="any"
                                              value={it.costPrice}
                                              onChange={(e) =>
                                                setUniversalExtractedItems(
                                                  universalExtractedItems.map((x) =>
                                                    x.id === it.id ? { ...x, costPrice: parseFloat(e.target.value) || 0 } : x
                                                  )
                                                )
                                              }
                                              className="w-20 text-right font-mono font-semibold rounded p-1 border border-slate-300 text-slate-700"
                                            />
                                          </td>
                                          {/* Taxable Rate */}
                                          <td className="py-2 px-3 text-right">
                                            <div className="flex items-center justify-end space-x-1">
                                              {it.isExisting && it.oldPriceRupees !== undefined && it.oldPriceRupees !== it.sellingPrice && (
                                                <span className="text-[10px] text-slate-400 line-through">
                                                  ₹{it.oldPriceRupees}
                                                </span>
                                              )}
                                              <input
                                                type="number"
                                                step="any"
                                                value={it.sellingPrice}
                                                onChange={(e) =>
                                                  setUniversalExtractedItems(
                                                    universalExtractedItems.map((x) =>
                                                      x.id === it.id
                                                        ? { ...x, sellingPrice: parseFloat(e.target.value) || 0 }
                                                        : x
                                                    )
                                                  )
                                                }
                                                className={`w-24 text-right font-mono font-bold rounded p-1 border ${
                                                  it.isExisting && it.oldPriceRupees !== it.sellingPrice
                                                    ? 'bg-amber-100 text-amber-900 border-amber-400'
                                                    : 'text-emerald-800 border-slate-300'
                                                }`}
                                              />
                                            </div>
                                          </td>
                                          {/* Memo Rate */}
                                          <td className="py-2 px-3 text-right">
                                            <input
                                              type="number"
                                              step="any"
                                              value={it.memoPrice !== undefined ? it.memoPrice : it.sellingPrice}
                                              onChange={(e) =>
                                                setUniversalExtractedItems(
                                                  universalExtractedItems.map((x) =>
                                                    x.id === it.id
                                                      ? { ...x, memoPrice: parseFloat(e.target.value) || 0 }
                                                      : x
                                                  )
                                                )
                                              }
                                              className="w-24 text-right font-mono font-bold rounded p-1 border border-slate-300 text-slate-800"
                                            />
                                          </td>
                                          {/* Stock Qty */}
                                          {isStockTrackingEnabled && (
                                          <td className="py-2 px-3 text-right">
                                            <div className="flex items-center justify-end space-x-1">
                                              {it.isExisting && it.oldStock !== undefined && it.oldStock !== it.openingStock && (
                                                <span className="text-[10px] text-slate-400 line-through">
                                                  {it.oldStock}
                                                </span>
                                              )}
                                              <input
                                                type="number"
                                                step="any"
                                                value={it.openingStock}
                                                onChange={(e) =>
                                                  setUniversalExtractedItems(
                                                    universalExtractedItems.map((x) =>
                                                      x.id === it.id
                                                        ? { ...x, openingStock: parseFloat(e.target.value) || 0 }
                                                        : x
                                                    )
                                                  )
                                                }
                                                className={`w-20 text-right font-mono font-bold rounded p-1 border ${
                                                  it.isExisting && it.oldStock !== it.openingStock
                                                    ? 'bg-blue-100 text-blue-900 border-blue-400'
                                                    : 'text-slate-900 border-slate-300'
                                                }`}
                                              />
                                            </div>
                                          </td>
                                          )}
                                          <td className="py-2 px-3 text-center">
                                            <select
                                              value={it.gstRate}
                                              onChange={(e) =>
                                                setUniversalExtractedItems(
                                                  universalExtractedItems.map((x) =>
                                                    x.id === it.id
                                                      ? { ...x, gstRate: parseFloat(e.target.value) || 0 }
                                                      : x
                                                  )
                                                )
                                              }
                                              className="text-xs font-bold text-slate-800 border border-slate-300 rounded p-1"
                                            >
                                              <option value="0">0%</option>
                                              <option value="5">5%</option>
                                              <option value="12">12%</option>
                                              <option value="18">18%</option>
                                              <option value="28">28%</option>
                                            </select>
                                          </td>
                                          <td className="py-2 px-2 text-center">
                                            <button
                                              type="button"
                                              onClick={() => handleRemoveRowFromUniversal(it.id)}
                                              className="text-slate-400 hover:text-red-600 p-1 rounded hover:bg-red-50 transition-colors cursor-pointer"
                                              title="Remove row"
                                            >
                                              <Trash2 className="w-3.5 h-3.5" />
                                            </button>
                                          </td>
                                        </tr>

                                        {/* INLINE EXPANDED TYPES & SIZES DRILL-DOWN SUB-ROW */}
                                        {isExpanded && (
                                          <tr className="bg-purple-50/50">
                                            <td colSpan={12} className="p-3.5 border-b-2 border-purple-200">
                                              <div className="space-y-2.5 w-full">
                                                <div className="flex items-center justify-between">
                                                  <div className="flex items-center space-x-2">
                                                    <div className="bg-purple-600 text-white p-1 rounded">
                                                      <Layers className="w-3.5 h-3.5" />
                                                    </div>
                                                    <div>
                                                      <span className="font-bold text-slate-900 text-xs">
                                                        Types & Sizes for &quot;{it.name || 'Unnamed Product'}&quot;
                                                      </span>
                                                      <span className="text-slate-500 text-[11px] ml-2">
                                                        ({variantCount} variant{variantCount === 1 ? '' : 's'})
                                                      </span>
                                                    </div>
                                                  </div>

                                                  <button
                                                    type="button"
                                                    onClick={() => handleAddVariantToImportItem(it.id)}
                                                    className="bg-purple-600 hover:bg-purple-700 text-white px-2.5 py-1 rounded text-xs font-bold flex items-center space-x-1 shadow-sm transition-colors cursor-pointer"
                                                  >
                                                    <Plus className="w-3.5 h-3.5" />
                                                    <span>Add Type & Size</span>
                                                  </button>
                                                </div>

                                                {variantCount === 0 ? (
                                                  <div className="bg-white border border-dashed border-purple-300 rounded p-3 text-center text-slate-500 text-[11px]">
                                                    No variants defined yet. Click &quot;Add Type & Size&quot; above to configure distinct finishes or dimensions.
                                                  </div>
                                                ) : (
                                                  <div className="border border-purple-200 rounded overflow-hidden bg-white shadow-sm">
                                                    <table className="w-full text-xs">
                                                      <thead className="bg-purple-100/70 text-[10px] text-purple-900 font-bold uppercase border-b border-purple-200">
                                                        <tr>
                                                          <th className="p-1.5 text-left w-32">Type / Finish</th>
                                                          <th className="p-1.5 text-left w-32">Size / Dimension</th>
                                                          <th className="p-1.5 text-right w-24">Taxable Rate (₹)</th>
                                                          <th className="p-1.5 text-right w-24">Memo Rate (₹)</th>
                                                          {isStockTrackingEnabled && <th className="p-1.5 text-right w-20">Stock</th>}
                                                          <th className="p-1.5 text-left w-32">HSN Code</th>
                                                          <th className="p-1.5 text-center w-10">Del</th>
                                                        </tr>
                                                      </thead>
                                                      <tbody className="divide-y divide-purple-100">
                                                        {it.variants?.map((v, vIdx) => (
                                                          <tr key={v.id || vIdx} className="hover:bg-purple-50/40">
                                                            <td className="p-1">
                                                              <input
                                                                type="text"
                                                                value={v.variant_type}
                                                                onChange={(e) => handleUpdateImportVariant(it.id, vIdx, 'variant_type', e.target.value)}
                                                                placeholder="e.g. Matte, Glossy"
                                                                className="w-full px-2 py-1 border border-slate-300 rounded text-xs font-semibold focus:border-purple-600 focus:outline-none"
                                                              />
                                                            </td>
                                                            <td className="p-1">
                                                              <input
                                                                type="text"
                                                                value={v.size}
                                                                onChange={(e) => handleUpdateImportVariant(it.id, vIdx, 'size', e.target.value)}
                                                                placeholder="e.g. 10mm, 16mm"
                                                                className="w-full px-2 py-1 border border-slate-300 rounded text-xs font-semibold focus:border-purple-600 focus:outline-none"
                                                              />
                                                            </td>
                                                            <td className="p-1">
                                                              <input
                                                                type="number"
                                                                step="0.01"
                                                                value={toRupees(v.taxable_rate_paise)}
                                                                onChange={(e) => handleUpdateImportVariant(it.id, vIdx, 'taxable_rate_paise', toPaise(parseFloat(e.target.value) || 0))}
                                                                className="w-full px-2 py-1 border border-slate-300 rounded text-xs font-mono font-bold text-right text-emerald-800 focus:border-purple-600 focus:outline-none"
                                                              />
                                                            </td>
                                                            <td className="p-1">
                                                              <input
                                                                type="number"
                                                                step="0.01"
                                                                value={toRupees(v.memo_rate_paise)}
                                                                onChange={(e) => handleUpdateImportVariant(it.id, vIdx, 'memo_rate_paise', toPaise(parseFloat(e.target.value) || 0))}
                                                                className="w-full px-2 py-1 border border-slate-300 rounded text-xs font-mono font-bold text-right text-slate-800 focus:border-purple-600 focus:outline-none"
                                                              />
                                                            </td>
                                                            {isStockTrackingEnabled && (
                                                            <td className="p-1">
                                                              <input
                                                                type="number"
                                                                step="1"
                                                                value={v.current_stock_base_qty}
                                                                onChange={(e) => handleUpdateImportVariant(it.id, vIdx, 'current_stock_base_qty', parseFloat(e.target.value) || 0)}
                                                                className="w-full px-2 py-1 border border-slate-300 rounded text-xs font-mono font-bold text-right text-slate-900 focus:border-purple-600 focus:outline-none"
                                                              />
                                                            </td>
                                                            )}
                                                            <td className="p-1">
                                                              <input
                                                                type="text"
                                                                value={v.hsn_code || ''}
                                                                onChange={(e) => handleUpdateImportVariant(it.id, vIdx, 'hsn_code', e.target.value)}
                                                                placeholder="HSN Code"
                                                                className="w-full px-2 py-1 border border-slate-300 rounded text-xs font-mono focus:border-purple-600 focus:outline-none"
                                                              />
                                                            </td>
                                                            <td className="p-1 text-center">
                                                              <button
                                                                type="button"
                                                                onClick={() => handleRemoveImportVariant(it.id, vIdx)}
                                                                className="text-slate-400 hover:text-red-600 p-1 cursor-pointer transition-colors"
                                                                title="Delete Variant"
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
                                            </td>
                                          </tr>
                                        )}
                                      </React.Fragment>
                                    );
                                  })
                                )}
                              </tbody>
                            </table>
                          </div>
                        </div>
                        {importTotalPages > 1 && (
                          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#475569] px-1">
                            <span>
                              Showing <strong className="text-[#0F172A] tabular-nums">{importPageStart + 1}</strong>–
                              <strong className="text-[#0F172A] tabular-nums">
                                {Math.min(importPageStart + IMPORT_PAGE_SIZE, displayedItems.length)}
                              </strong>{' '}
                              of <strong className="text-[#0F172A] tabular-nums">{displayedItems.length}</strong> extracted rows
                            </span>
                            <div className="flex items-center gap-1.5">
                              <button
                                type="button"
                                disabled={safeImportPage <= 1}
                                onClick={() => setImportPreviewPage(Math.max(1, safeImportPage - 1))}
                                className="h-8 px-2.5 border border-[#CBD5E1] bg-white rounded-[6px] font-semibold text-xs text-[#0F172A] hover:bg-[#F1F5F9] disabled:opacity-40 cursor-pointer"
                              >
                                Prev
                              </button>
                              <span className="px-2 font-mono text-[11px] text-[#0F172A]">
                                Page {safeImportPage} / {importTotalPages}
                              </span>
                              <button
                                type="button"
                                disabled={safeImportPage >= importTotalPages}
                                onClick={() => setImportPreviewPage(Math.min(importTotalPages, safeImportPage + 1))}
                                className="h-8 px-2.5 border border-[#CBD5E1] bg-white rounded-[6px] font-semibold text-xs text-[#0F172A] hover:bg-[#F1F5F9] disabled:opacity-40 cursor-pointer"
                              >
                                Next
                              </button>
                            </div>
                          </div>
                        )}
                      </>
                    );
                  })()}
                </>
              )}
            </div>

            {/* Modal Footer */}
            {(() => {
              const selected = universalExtractedItems.filter((x) => x.selected);
              const selectedNewCount = selected.filter((x) => !x.isExisting).length;
              const selectedUpdateCount = selected.filter((x) => x.isExisting).length;
              const selectedVariantsCount = selected.reduce((acc, it) => acc + (it.variants?.length || 0), 0);

              return (
                <div className="bg-slate-100 px-5 py-3 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="text-slate-600 text-xs">
                    <strong className="text-slate-900">{selected.length}</strong> products &{' '}
                    <strong className="text-purple-700 font-bold">{selectedVariantsCount}</strong> types/sizes selected for import
                    {selected.length > 0 && (
                      <span className="text-slate-500 ml-1">
                        ({selectedNewCount} new items, {selectedUpdateCount} existing updates)
                      </span>
                    )}
                  </div>

                  <div className="flex items-center space-x-2">
                    <button
                      type="button"
                      disabled={isBulkImporting}
                      onClick={() => {
                        setBulkImportError(null);
                        setBulkImportProgress(null);
                        setShowUniversalModal(false);
                      }}
                      className="h-10 px-4 border border-[#E2E8F0] bg-white text-[#475569] rounded-[6px] font-semibold text-xs hover:bg-[#F1F5F9] cursor-pointer disabled:opacity-50"
                    >
                      Cancel
                    </button>

                    {selectedUpdateCount > 0 && selectedNewCount > 0 && (
                      <button
                        type="button"
                        disabled={isBulkImporting}
                        onClick={() => void handleConfirmUniversalImport('UPDATE_ONLY')}
                        className="h-10 px-3.5 bg-amber-600 hover:bg-amber-700 disabled:bg-slate-300 text-white rounded-[6px] font-semibold text-xs cursor-pointer"
                      >
                        Update Existing Only ({selectedUpdateCount})
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => void handleConfirmUniversalImport('ALL')}
                      disabled={selected.length === 0 || isBulkImporting}
                      className="h-10 px-5 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:bg-slate-300 text-white rounded-[6px] font-semibold text-xs flex items-center space-x-1.5 cursor-pointer"
                    >
                      <Check className="w-4 h-4" />
                      <span>
                        {isBulkImporting && bulkImportProgress
                          ? `Committing ${bulkImportProgress.committed}/${bulkImportProgress.total}...`
                          : `Confirm & Import (${selected.length} Products, ${selectedVariantsCount} Variants)`}
                      </span>
                    </button>
                  </div>
                </div>
              );
            })()}
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 2: SINGLE ITEM DELETE CONFIRMATION */}
      {/* ========================================================================= */}
      {productToDelete && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-300 rounded-xl max-w-md w-full shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150">
            <div className="bg-red-600 text-white px-5 py-3.5 flex justify-between items-center">
              <div className="flex items-center space-x-2">
                <AlertTriangle className="w-5 h-5 text-white" />
                <h2 className="font-bold text-sm">Confirm Item Deletion</h2>
              </div>
              <button
                onClick={() => setProductToDelete(null)}
                className="text-red-100 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <p className="text-slate-700 text-xs">
                Are you sure you want to permanently delete this product from your inventory catalog? This action will remove it from the active stock list.
              </p>

              <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 text-xs space-y-1.5">
                <div className="font-bold text-slate-900 text-sm">{productToDelete.name}</div>
                <div className="flex items-center justify-between text-slate-600 font-mono text-[11px]">
                  <span>Code: <strong>{productToDelete.item_code || productToDelete.sku}</strong></span>
                  <span>Unit: <strong>{productToDelete.base_uom_code}</strong></span>
                </div>
                <div className="flex items-center justify-between text-slate-600 font-mono text-[11px] pt-1 border-t border-slate-200">
                  {isStockTrackingEnabled ? (
                    <span>Current Stock: <strong className="text-slate-900">{productToDelete.current_stock_base_qty}</strong></span>
                  ) : (
                    <span>GST Slab: <strong className="text-slate-900">{productToDelete.gst_rate}%</strong></span>
                  )}
                  <span>Selling Price: <strong className="text-emerald-700">₹{(productToDelete.tiers[0]?.retail_price_paise || 0) / 100}</strong></span>
                </div>
              </div>

              <div className="flex items-center space-x-2 text-[11px] text-red-600 font-semibold bg-red-50 p-2 rounded border border-red-200">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>Existing historical sales bills will preserve historical records.</span>
              </div>

              {deleteErrorMsg && (
                <div className="text-[11px] text-red-700 font-semibold bg-red-50 border border-red-300 rounded p-2.5">
                  {deleteErrorMsg}
                </div>
              )}
            </div>

            <div className="bg-slate-100 px-5 py-3 border-t border-slate-200 flex justify-end space-x-3">
              <button
                type="button"
                disabled={isDeletingProduct}
                onClick={() => {
                  setDeleteErrorMsg(null);
                  setProductToDelete(null);
                }}
                className="px-4 py-1.5 border border-slate-300 text-slate-700 rounded font-semibold text-xs hover:bg-slate-200 cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeletingProduct || isReadOnlyLicense}
                onClick={handleDeleteSingleProduct}
                className="px-5 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded font-bold text-xs shadow-flat flex items-center space-x-1.5 cursor-pointer disabled:opacity-60"
              >
                <Trash2 className="w-4 h-4" />
                <span>{isDeletingProduct ? 'Deleting...' : 'Yes, Delete Item'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* MODAL 3: BATCH BULK DELETE CONFIRMATION */}
      {/* ========================================================================= */}
      {showBulkDeleteConfirm && (
        <div className="fixed inset-0 bg-slate-900/50 z-50 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-300 rounded-xl max-w-lg w-full shadow-2xl overflow-hidden animate-in zoom-in-95 duration-150">
            <div className="bg-red-600 text-white px-5 py-3.5 flex justify-between items-center">
              <div className="flex items-center space-x-2">
                <AlertTriangle className="w-5 h-5 text-white" />
                <h2 className="font-bold text-sm">
                  Delete {selectedItemIds.size} Selected Items?
                </h2>
              </div>
              <button
                onClick={() => setShowBulkDeleteConfirm(false)}
                className="text-red-100 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <p className="text-slate-700 text-xs">
                You are about to permanently delete <strong>{selectedItemIds.size} products</strong> from your inventory catalog. This action cannot be undone.
              </p>

              <div className="border border-slate-200 rounded-lg max-h-48 overflow-y-auto divide-y divide-slate-100 text-xs">
                {products
                  .filter((p) => selectedItemIds.has(p.id))
                  .map((p) => (
                    <div key={p.id} className="p-2.5 flex justify-between items-center hover:bg-slate-50">
                      <div>
                        <div className="font-bold text-slate-800">{p.name}</div>
                        <div className="font-mono text-[10px] text-slate-500">Code: {p.item_code || p.sku}</div>
                      </div>
                      <div className="text-right font-mono text-[11px]">
                        {isStockTrackingEnabled && (
                          <div className="text-slate-700">{p.current_stock_base_qty} {p.base_uom_code}</div>
                        )}
                        <div className="text-emerald-700 font-bold">₹{(p.tiers[0]?.retail_price_paise || 0) / 100}</div>
                      </div>
                    </div>
                  ))}
              </div>

              <div className="flex items-center space-x-2 text-[11px] text-red-600 font-semibold bg-red-50 p-2 rounded border border-red-200">
                <AlertTriangle className="w-4 h-4 shrink-0" />
                <span>All {selectedItemIds.size} items will be verified &amp; removed from Supabase and catalog cache.</span>
              </div>

              {deleteErrorMsg && (
                <div className="text-[11px] text-red-700 font-semibold bg-red-50 border border-red-300 rounded p-2.5">
                  {deleteErrorMsg}
                </div>
              )}
            </div>

            <div className="bg-slate-100 px-5 py-3 border-t border-slate-200 flex justify-end space-x-3">
              <button
                type="button"
                disabled={isDeletingProduct}
                onClick={() => {
                  setDeleteErrorMsg(null);
                  setShowBulkDeleteConfirm(false);
                }}
                className="px-4 py-1.5 border border-slate-300 text-slate-700 rounded font-semibold text-xs hover:bg-slate-200 cursor-pointer disabled:opacity-50"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeletingProduct}
                onClick={handleConfirmBulkDelete}
                className="px-5 py-1.5 bg-red-600 hover:bg-red-700 text-white rounded font-bold text-xs shadow-flat flex items-center space-x-1.5 cursor-pointer disabled:opacity-60"
              >
                <Trash2 className="w-4 h-4" />
                <span>{isDeletingProduct ? 'Deleting...' : `Delete All ${selectedItemIds.size} Items`}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================================= */}
      {/* CATEGORY MASTER & BULK MRP DISCOUNT MODAL */}
      {/* ========================================================================= */}
      {showCategoryModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-3 sm:p-4 select-none"
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              setShowCategoryModal(false);
            }
          }}
        >
          <div className="bg-white border border-[#E2E8F0] rounded-xl w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden shadow-2xl">
            <div className="bg-[#0F172A] text-white px-5 py-3.5 flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2.5">
                <Tag className="w-4 h-4 text-[#60A5FA]" />
                <div>
                  <h2 className="text-sm font-semibold">Category Master &amp; Default Discount on MRP</h2>
                  <p className="text-[11px] text-slate-300">
                    Updating a category&apos;s Discount on MRP (%) recalculates Sales Prices for all items in that category where MRP &gt; 0.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowCategoryModal(false)}
                className="text-slate-300 hover:text-white p-1 rounded cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {catError && (
              <div className="bg-[#FEF2F2] border-b border-red-200 text-[#B91C1C] px-5 py-2.5 text-xs font-semibold flex items-center gap-2 shrink-0">
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span>{catError}</span>
              </div>
            )}

            {catResultBanner && (
              <div className="bg-[#ECFDF5] border-b border-emerald-200 text-[#047857] px-5 py-2.5 text-xs font-semibold flex items-center justify-between gap-2 shrink-0">
                <div className="flex items-center gap-2">
                  <CheckCircle2 className="w-4 h-4 shrink-0" />
                  <span>{catResultBanner}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setCatResultBanner(null)}
                  className="opacity-70 hover:opacity-100 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            )}

            <div className="p-5 overflow-y-auto grid grid-cols-1 md:grid-cols-12 gap-5">
              {/* Left Form: Create / Edit Category */}
              <form onSubmit={handleSaveCategory} className="md:col-span-5 space-y-3.5 bg-[#F8FAFC] border border-[#E2E8F0] rounded-[6px] p-4">
                <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-2">
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#0F172A]">
                    {editingCategoryId ? 'Edit Category' : 'New Category'}
                  </h3>
                  {editingCategoryId && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingCategoryId(null);
                        setCatNameInput('');
                        setCatDescInput('');
                        setCatDiscountInput('0');
                        setCatError(null);
                      }}
                      className="text-[11px] font-semibold text-[#2563EB] hover:underline cursor-pointer"
                    >
                      + Create New
                    </button>
                  )}
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#475569] mb-1">
                    Category Name <span className="text-red-500">*</span>
                  </label>
                  <input
                    type="text"
                    value={catNameInput}
                    onChange={(e) => setCatNameInput(e.target.value)}
                    placeholder="e.g. Modular Switches / Cables"
                    className="w-full h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-[14px] text-[#0F172A] mas-focus-ring"
                  />
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#475569] mb-1">
                    Discount on MRP (%)
                  </label>
                  <div className="relative">
                    <input
                      type="number"
                      step="any"
                      min="0"
                      max="100"
                      value={catDiscountInput}
                      onChange={(e) => setCatDiscountInput(e.target.value)}
                      placeholder="0"
                      className="w-full h-10 px-3 pr-8 bg-white border border-[#E2E8F0] rounded-[6px] font-mono font-bold text-right tabular-nums text-[15px] text-[#2563EB] mas-focus-ring"
                    />
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 text-xs font-bold text-[#64748B]">%</span>
                  </div>
                  <p className="text-[11px] text-[#64748B] mt-1">
                    Auto-fills new items in this category and updates all existing items &amp; variants with MRP &gt; 0.
                  </p>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#475569] mb-1">
                    Description (Optional)
                  </label>
                  <input
                    type="text"
                    value={catDescInput}
                    onChange={(e) => setCatDescInput(e.target.value)}
                    placeholder="Optional notes"
                    className="w-full h-10 px-3 bg-white border border-[#E2E8F0] rounded-[6px] text-xs text-[#0F172A] mas-focus-ring"
                  />
                </div>

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="submit"
                    disabled={isSavingCategory || isReadOnlyLicense}
                    className="h-10 px-4 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Check className="w-4 h-4" />
                    <span>
                      {isSavingCategory
                        ? 'Updating...'
                        : editingCategoryId
                        ? 'Save & Reprice Items'
                        : 'Save Category'}
                    </span>
                  </button>
                </div>
              </form>

              {/* Right List: Categories Table */}
              <div className="md:col-span-7 border border-[#E2E8F0] rounded-[6px] overflow-hidden flex flex-col">
                <div className="bg-[#F8FAFC] px-3.5 py-2.5 border-b border-[#E2E8F0] flex items-center justify-between text-[11px] font-semibold uppercase text-[#475569]">
                  <span>Store Categories ({categories.length})</span>
                  <span>Click Edit to update Discount %</span>
                </div>
                <div className="flex-1 overflow-y-auto max-h-[380px] divide-y divide-[#E2E8F0]">
                  {categories.length === 0 ? (
                    <div className="p-8 text-center text-xs text-[#64748B]">
                      No categories found yet. Create your first category on the left.
                    </div>
                  ) : (
                    categories.map((cat) => {
                      const catProds = products.filter(
                        (p) =>
                          p.category_id === cat.id ||
                          (p.category_name || '').trim().toLowerCase() === cat.name.trim().toLowerCase()
                      );
                      const mrpItemsCount = catProds.filter(
                        (p) =>
                          (p.mrp_paise || 0) > 0 ||
                          (p.variants || []).some((v) => (v.mrp_paise || 0) > 0)
                      ).length;
                      const isEditingThis = editingCategoryId === cat.id;

                      return (
                        <div
                          key={cat.id}
                          className={`px-3.5 py-2.5 flex items-center justify-between gap-3 ${
                            isEditingThis ? 'bg-[#EFF6FF]/60' : 'hover:bg-[#F8FAFC]'
                          }`}
                        >
                          <div className="min-w-0">
                            <div className="font-semibold text-[#0F172A] text-xs flex items-center gap-2">
                              <span className="truncate">{cat.name}</span>
                              <span className="font-mono text-[10px] px-2 py-0.5 rounded bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] font-bold">
                                {clampMrpDiscountPercent(cat.default_mrp_discount_percent ?? 0)}% off MRP
                              </span>
                            </div>
                            <div className="text-[11px] text-[#64748B] mt-0.5">
                              {catProds.length} item{catProds.length === 1 ? '' : 's'} ({mrpItemsCount} with MRP)
                              {cat.description ? ` • ${cat.description}` : ''}
                            </div>
                          </div>
                          <button
                            type="button"
                            onClick={() => handleSelectEditCategory(cat)}
                            className="h-8 px-2.5 bg-white hover:bg-[#EFF6FF] border border-[#E2E8F0] rounded-[6px] text-[#2563EB] text-xs font-semibold inline-flex items-center gap-1 cursor-pointer shrink-0"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                            <span>Edit</span>
                          </button>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Slide-out Stock Adjustment Audit Log Drawer */}
      {isStockTrackingEnabled && showLogsDrawer && (
        <div className="fixed inset-y-0 right-0 w-96 bg-white border-l border-slate-300 shadow-2xl z-50 p-4 flex flex-col text-xs animate-in slide-in-from-right duration-200">
          <div className="flex justify-between items-center pb-3 border-b border-slate-200">
            <div className="flex items-center space-x-2">
              <History className="w-4 h-4 text-blue-600" />
              <h2 className="font-bold text-sm text-slate-900">Stock Adjustment Ledger</h2>
            </div>
            <button
              onClick={() => setShowLogsDrawer(false)}
              className="text-slate-500 hover:text-slate-800 text-sm font-bold"
            >
              &times;
            </button>
          </div>

          <p className="text-slate-500 text-[11px] my-2">
            Every cell edit immediately creates a double-entry Stock Adjustment record:
          </p>

          <div className="flex-1 overflow-y-auto space-y-2 mt-2 pr-1">
            {adjustmentLogs.map((log) => (
              <div key={log.id} className="bg-slate-50 border border-slate-200 rounded p-2.5">
                <div className="flex justify-between items-start">
                  <span className="font-mono font-bold text-blue-700 text-[11px]">{log.id}</span>
                  <span className="text-slate-400 text-[10px]">{log.timestamp}</span>
                </div>
                <div className="font-semibold text-slate-800 mt-1">{log.productName}</div>
                <div className="text-[11px] text-slate-500 font-mono mt-0.5">Code: {log.sku}</div>

                <div className="flex items-center justify-between mt-2 pt-2 border-t border-slate-200">
                  <div className="flex items-center space-x-1.5 font-mono text-[11px]">
                    <span className="text-slate-600">{log.oldQty}</span>
                    <span>&rarr;</span>
                    <strong className="text-slate-900">{log.newQty} {log.uom}</strong>
                  </div>
                  <span
                    className={`font-mono font-bold text-[11px] px-1.5 py-0.2 rounded ${
                      log.delta > 0
                        ? 'bg-emerald-100 text-emerald-800'
                        : 'bg-red-100 text-red-800'
                    }`}
                  >
                    {log.delta > 0 ? `+${log.delta}` : log.delta} {log.uom}
                  </span>
                </div>
                <div className="text-[10px] text-slate-400 mt-1 italic">
                  Reason: {log.reason}
                </div>
              </div>
            ))}
          </div>

          <div className="pt-3 border-t border-slate-200">
            <button
              onClick={() => setShowLogsDrawer(false)}
              className="w-full py-1.5 bg-slate-800 hover:bg-slate-700 text-white rounded font-semibold text-xs"
            >
              Close Ledger
            </button>
          </div>
        </div>
      )}

      {/* Manager Approval PIN Gateway Modal */}
      <OwnerPinModal
        isOpen={showOwnerPinModal}
        reason={pendingPinAction?.reason || ''}
        actionType={pendingPinAction?.actionType || 'STOCK_ADJUSTMENT'}
        referenceId={pendingPinAction?.referenceId}
        onSuccess={() => {
          const cb = pendingPinAction?.callback;
          setPendingPinAction(null);
          setShowOwnerPinModal(false);
          if (cb) cb();
        }}
        onCancel={() => {
          setPendingPinAction(null);
          setShowOwnerPinModal(false);
        }}
      />
    </div>
  );
}

export default function StockPage() {
  return (
    <ModuleErrorBoundary moduleName="Inventory & Item Master">
      <Suspense fallback={<div className="p-6 text-sm text-[#475569]">Loading Items...</div>}>
        <StockPageContent />
      </Suspense>
    </ModuleErrorBoundary>
  );
}
