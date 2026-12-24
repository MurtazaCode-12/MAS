'use client';

import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  Package,
  Layers,
  Plus,
  Trash2,
  X,
  AlertCircle,
  Eye,
  EyeOff,
  ArrowLeft,
  Save,
} from 'lucide-react';
import { handleFormEnterNavigation } from '@/lib/enter-navigation';
import AutoCompleteInput, { AutoCompleteOption } from '@/components/AutoCompleteInput';
import {
  CachedProduct,
  CachedProductVariant,
  generateUUID,
  isValidUUID,
  generateNextItemCode,
  generateVariantCode,
  getUomIdByCode,
  sanitizePaise,
  sanitizeNumber,
} from '@/lib/offline-store';
import { toPaise, toRupees, computePercentagePaise } from '@/lib/money';
import {
  calculateMrpSalePriceRupeesString,
  clampMrpDiscountPercent,
} from '@/lib/mrp-pricing';
import { sortVariantsNaturally } from '@/lib/natural-sort';
import { itemSchema, formatZodError } from '@/lib/validators';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useProfileConfig } from '@/hooks/useProfileConfig';
import { formatFullItemName, mergeTypeAndSize } from '@/lib/item-display';
import { Search } from 'lucide-react';
import { cacheProducts } from '@/lib/offline-store';
import { formatUserError } from '@/lib/format-user-error';
import { useMasterData } from '@/context/MasterDataContext';
import MemoPinModal from '@/components/MemoPinModal';

export const ITEM_UOM_OPTIONS = ['PCS', 'SET', 'BOX', 'ROLL', 'KG', 'MTR', 'PKT', 'DOZ', 'NOS', 'LTR'] as const;
export const ITEM_GST_SLABS = [0, 5, 12, 18, 28] as const;

const GST_SLAB_OPTIONS: AutoCompleteOption[] = ITEM_GST_SLABS.map((slab) => ({
  value: String(slab),
  label: `${slab}%`,
  keywords: `${slab} ${slab}%`,
}));

interface EditableVariantRow {
  id: string;
  variant_code: string;
  variant_type: string;
  size: string;
  uom: string;
  hsn_code: string;
  gst_rate: number;
  mrp_str: string;
  mrp_discount_str: string;
  list_price_str: string;
  discount_overridden?: boolean;
  taxable_rate_str: string;
  memo_rate_str: string;
  purchase_rate_str: string;
  stock_str: string;
  is_hidden: boolean;
  dirty?: boolean;
  saveStatus?: 'idle' | 'saving' | 'saved' | 'error';
  saveError?: string;
}

interface ItemEditorWorkspaceProps {
  mode: 'CREATE' | 'EDIT';
  initialProduct?: CachedProduct | null;
  existingProducts: CachedProduct[];
  trackStock: boolean;
  onSave: (savedProduct: CachedProduct) => Promise<void> | void;
  onSilentRowSynced?: (savedProduct: CachedProduct) => Promise<void> | void;
  onNewItem?: () => void;
  onDelete?: (product: CachedProduct) => void;
  onClose: () => void;
}

function buildBlankRow(
  itemCode: string,
  rowIndex: number,
  defaults?: Partial<EditableVariantRow>
): EditableVariantRow {
  return {
    id: generateUUID(),
    variant_code: generateVariantCode(itemCode, rowIndex),
    variant_type: defaults?.variant_type ?? '',
    size: defaults?.size ?? '',
    uom: defaults?.uom ?? 'PCS',
    hsn_code: defaults?.hsn_code ?? '',
    gst_rate: defaults?.gst_rate ?? 18,
    mrp_str: defaults?.mrp_str ?? '',
    mrp_discount_str: defaults?.mrp_discount_str ?? '0',
    list_price_str: defaults?.list_price_str ?? '',
    discount_overridden: false,
    taxable_rate_str: defaults?.taxable_rate_str ?? '',
    memo_rate_str: defaults?.memo_rate_str ?? '',
    purchase_rate_str: defaults?.purchase_rate_str ?? '',
    stock_str: defaults?.stock_str ?? '0',
    is_hidden: defaults?.is_hidden ?? false,
  };
}

export default function ItemEditorWorkspace({
  mode,
  initialProduct,
  existingProducts,
  trackStock,
  onSave,
  onSilentRowSynced,
  onNewItem,
  onDelete,
  onClose,
}: ItemEditorWorkspaceProps) {
  const { activeStore, isReadOnlyLicense } = useTenantConfig();
  const { enable_extended_pricing, show_mrp_discount_in_items } = useProfileConfig();
  const { categories: liveCategories } = useMasterData();
  const workspaceRootRef = useRef<HTMLDivElement>(null);
  const [saveToast, setSaveToast] = useState<string | null>(null);

  const itemCode =
    mode === 'EDIT' && initialProduct
      ? (initialProduct.item_code || initialProduct.sku || generateNextItemCode(existingProducts))
      : generateNextItemCode(existingProducts);

  const initialCategoryName =
    initialProduct?.category_name ||
    liveCategories[0]?.name ||
    'General Hardware';

  const [itemName, setItemName] = useState<string>(initialProduct?.name || '');
  const categoryName = initialCategoryName;
  const itemClass: 'GOODS' | 'SERVICE' | 'BUNDLE' =
    ((initialProduct as any)?.item_class as 'GOODS' | 'SERVICE' | 'BUNDLE') || 'GOODS';
  const [marathiEnabled, setMarathiEnabled] = useState<boolean>(
    Boolean((initialProduct as any)?.marathi_enabled || (initialProduct as any)?.marathi_name)
  );
  const [marathiName, setMarathiName] = useState<string>((initialProduct as any)?.marathi_name || '');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [showHiddenTypes, setShowHiddenTypes] = useState<boolean>(true);
  const [isSaving, setIsSaving] = useState(false);

  const selectedCategoryRecord = useMemo(
    () =>
      liveCategories.find(
        (c) => c.name.trim().toLowerCase() === categoryName.trim().toLowerCase()
      ) || null,
    [liveCategories, categoryName]
  );

  const selectedCategoryDiscountStr = String(
    clampMrpDiscountPercent(selectedCategoryRecord?.default_mrp_discount_percent ?? 0)
  );

  const [rows, setRows] = useState<EditableVariantRow[]>(() => {
    if (mode === 'EDIT' && initialProduct) {
      const defaultTier = initialProduct.tiers?.find((t) => t.is_default_sales_uom) || initialProduct.tiers?.[0];
      const fallbackTaxable = initialProduct.taxable_rate_paise || defaultTier?.retail_price_paise || 0;
      const fallbackMemo = initialProduct.memo_rate_paise || defaultTier?.memo_rate_paise || fallbackTaxable;
      const fallbackPurchase = initialProduct.purchase_rate_paise || 0;
      const fallbackMrp = initialProduct.mrp_paise || 0;
      const fallbackMrpDisc = initialProduct.mrp_discount_percent ?? 0;
      const fallbackUom = initialProduct.base_uom_code || defaultTier?.uom_code || 'PCS';
      const fallbackHsn = initialProduct.hsn_code || '';
      const fallbackGst = initialProduct.gst_rate ?? 18;

      if (initialProduct.variants && initialProduct.variants.length > 0) {
        const sortedVariants = sortVariantsNaturally(initialProduct.variants);
        const mapped = sortedVariants.map((v, idx) => {
          const rowMrpPaise = v.mrp_paise ?? fallbackMrp;
          const rowDisc = v.mrp_discount_percent ?? fallbackMrpDisc;
          const unifiedItem = mergeTypeAndSize(v.variant_type, (v as any).item_name || v.size);
          return {
            id: v.id || generateUUID(),
            variant_code: v.variant_code || generateVariantCode(itemCode, idx),
            variant_type: '',
            size: unifiedItem,
            uom: v.uom || fallbackUom,
            hsn_code: v.hsn_code || fallbackHsn,
            gst_rate: v.gst_rate ?? fallbackGst,
            mrp_str: rowMrpPaise > 0 ? toRupees(rowMrpPaise) : '',
            mrp_discount_str: String(clampMrpDiscountPercent(rowDisc)),
            list_price_str:
              (v as any).list_price_paise || (initialProduct as any).list_price_paise
                ? toRupees(Number((v as any).list_price_paise || (initialProduct as any).list_price_paise || 0))
                : '',
            discount_overridden: true,
            taxable_rate_str: v.taxable_rate_paise ? toRupees(v.taxable_rate_paise) : toRupees(fallbackTaxable),
            memo_rate_str: v.memo_rate_paise ? toRupees(v.memo_rate_paise) : toRupees(fallbackMemo),
            purchase_rate_str: v.purchase_rate_paise ? toRupees(v.purchase_rate_paise) : toRupees(fallbackPurchase),
            stock_str: String(v.current_stock_base_qty ?? 0),
            is_hidden: Boolean(v.is_hidden),
          };
        });
        const matchedCat = liveCategories.find(
          (c) => c.name.trim().toLowerCase() === initialCategoryName.trim().toLowerCase()
        );
        const defaultDiscStr = String(
          clampMrpDiscountPercent(matchedCat?.default_mrp_discount_percent ?? fallbackMrpDisc ?? 0)
        );
        return [
          ...mapped,
          buildBlankRow(itemCode, mapped.length, {
            uom: fallbackUom,
            hsn_code: fallbackHsn,
            gst_rate: fallbackGst,
            mrp_discount_str: defaultDiscStr,
          }),
        ];
      }

      return [
        {
          id: generateUUID(),
          variant_code: generateVariantCode(itemCode, 0),
          variant_type: '',
          size: '',
          uom: fallbackUom,
          hsn_code: fallbackHsn,
          gst_rate: fallbackGst,
          mrp_str: fallbackMrp > 0 ? toRupees(fallbackMrp) : '',
          mrp_discount_str: String(clampMrpDiscountPercent(fallbackMrpDisc)),
          list_price_str: (initialProduct as any).list_price_paise
            ? toRupees(Number((initialProduct as any).list_price_paise || 0))
            : '',
          discount_overridden: true,
          taxable_rate_str: toRupees(fallbackTaxable),
          memo_rate_str: toRupees(fallbackMemo),
          purchase_rate_str: toRupees(fallbackPurchase),
          stock_str: String(initialProduct.current_stock_base_qty ?? 0),
          is_hidden: false,
        },
      ];
    }

    const matchedCat = liveCategories.find(
      (c) => c.name.trim().toLowerCase() === initialCategoryName.trim().toLowerCase()
    );
    const defaultDiscStr = String(
      clampMrpDiscountPercent(matchedCat?.default_mrp_discount_percent ?? 0)
    );
    return [buildBlankRow(itemCode, 0, { mrp_discount_str: defaultDiscStr })];
  });

  const [itemFilterQuery, setItemFilterQuery] = useState('');
  useEffect(() => {
    setItemFilterQuery('');
  }, [initialProduct?.id]);
  const nameInputRef = useRef<HTMLInputElement>(null);
  const marathiInputRef = useRef<HTMLInputElement>(null);
  const matrixTableRef = useRef<HTMLTableElement>(null);
  const mobileCardListRef = useRef<HTMLDivElement>(null);

  const focusFirstMatrixCell = (container: HTMLElement | null) => {
    if (!container) return;
    const focusables = Array.from(
      container.querySelectorAll<HTMLInputElement | HTMLSelectElement>(
        'input[data-enter-cell="true"]:not([disabled]), select[data-enter-cell="true"]:not([disabled])'
      )
    ).filter((el) => el.offsetParent !== null);
    const first = focusables[0];
    if (first) {
      first.focus();
      if (first instanceof HTMLInputElement) first.select();
    }
  };

  const handleHeaderEnterKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    source: 'name' | 'marathi'
  ) => {
    if (e.key !== 'Enter' || e.shiftKey) return;
    e.preventDefault();
    e.stopPropagation();
    if (source === 'name' && marathiEnabled && marathiInputRef.current) {
      marathiInputRef.current.focus();
      marathiInputRef.current.select();
      return;
    }
    if (matrixTableRef.current && matrixTableRef.current.offsetParent !== null) {
      focusFirstMatrixCell(matrixTableRef.current);
    } else {
      focusFirstMatrixCell(mobileCardListRef.current);
    }
  };

  const advanceMatrixCell = (
    scope: 'desktop' | 'mobile',
    rIdx: number,
    shiftKey: boolean,
    explicitTarget?: HTMLElement | null
  ) => {
    const container = scope === 'desktop' ? matrixTableRef.current : mobileCardListRef.current;
    if (!container) return;
    const focusables = Array.from(
      container.querySelectorAll<HTMLInputElement>(
        'input[data-enter-cell="true"]:not([disabled])'
      )
    ).filter((el) => el.offsetParent !== null);
    const activeTarget = explicitTarget || (typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null);
    const currentIdx = focusables.indexOf(activeTarget as HTMLInputElement);
    if (shiftKey) {
      if (currentIdx > 0) {
        const prevEl = focusables[currentIdx - 1];
        prevEl.focus();
        prevEl.select();
      } else if (marathiEnabled && marathiInputRef.current) {
        marathiInputRef.current.focus();
        marathiInputRef.current.select();
      } else {
        nameInputRef.current?.focus();
        nameInputRef.current?.select();
      }
      return;
    }
    if (currentIdx >= 0 && currentIdx + 1 < focusables.length) {
      const nextEl = focusables[currentIdx + 1];
      nextEl.focus();
      nextEl.select();
      return;
    }
    const prevRow = rows[rIdx];
    appendNewRow(prevRow);
    setTimeout(() => {
      const updated = scope === 'desktop' ? matrixTableRef.current : mobileCardListRef.current;
      if (!updated) return;
      const allCells = Array.from(
        updated.querySelectorAll<HTMLInputElement>(
          'input[data-enter-cell="true"]:not([disabled])'
        )
      ).filter((el) => el.offsetParent !== null);
      const newlyAddedFirst = allCells[focusables.length];
      if (newlyAddedFirst) {
        newlyAddedFirst.focus();
        newlyAddedFirst.select();
      }
    }, 35);
  };

  const handleMatrixCellKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    scope: 'desktop' | 'mobile',
    rIdx: number
  ) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      advanceMatrixCell(scope, rIdx, Boolean(e.shiftKey), e.currentTarget);
      return;
    }

    if (scope !== 'desktop') return;

    const input = e.currentTarget;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      if (input.getAttribute('aria-expanded') === 'true') {
        return; // Yield to open AutoCompleteInput dropdown
      }
      e.preventDefault();
      e.stopPropagation();
      const tr = input.closest('tr');
      const tbody = tr?.parentElement;
      if (!tr || !tbody) return;
      const rowInputs = Array.from(
        tr.querySelectorAll<HTMLInputElement>('input[data-enter-cell="true"]:not([disabled])')
      ).filter((el) => el.offsetParent !== null);
      const colIdx = rowInputs.indexOf(input);
      if (colIdx < 0) return;

      const allTrs = Array.from(tbody.querySelectorAll<HTMLTableRowElement>('tr'));
      const visRowIdx = allTrs.indexOf(tr as HTMLTableRowElement);
      const targetTr = allTrs[e.key === 'ArrowDown' ? visRowIdx + 1 : visRowIdx - 1];
      if (!targetTr) return;

      const targetInputs = Array.from(
        targetTr.querySelectorAll<HTMLInputElement>('input[data-enter-cell="true"]:not([disabled])')
      ).filter((el) => el.offsetParent !== null);
      const targetEl = targetInputs[Math.min(colIdx, targetInputs.length - 1)];
      if (targetEl) {
        const leavingRow = rowsRef.current[rIdx];
        if (leavingRow && leavingRow.dirty && isRowCompletedForAutoSave(leavingRow)) {
          triggerRowAutoSave(rIdx);
        }
        targetEl.focus();
        requestAnimationFrame(() => targetEl.select());
      }
      return;
    }

    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const val = input.value || '';
      const isNumber = input.type === 'number' || input.inputMode === 'decimal';
      const selStart = input.selectionStart;
      const selEnd = input.selectionEnd;
      const allSelected = selStart === 0 && selEnd === val.length && val.length > 0;
      const atBoundary =
        isNumber && selStart === null
          ? true
          : selStart === null ||
            allSelected ||
            (e.key === 'ArrowRight' ? selStart === val.length : selStart === 0);
      if (!atBoundary) return;

      const tr = input.closest('tr');
      if (!tr) return;
      const rowInputs = Array.from(
        tr.querySelectorAll<HTMLInputElement>('input[data-enter-cell="true"]:not([disabled])')
      ).filter((el) => el.offsetParent !== null);
      const colIdx = rowInputs.indexOf(input);
      const targetEl = rowInputs[e.key === 'ArrowRight' ? colIdx + 1 : colIdx - 1];
      if (targetEl) {
        e.preventDefault();
        e.stopPropagation();
        targetEl.focus();
        requestAnimationFrame(() => targetEl.select());
      }
    }
  };

  useEffect(() => {
    setTimeout(() => {
      nameInputRef.current?.focus();
      if (mode === 'EDIT') {
        nameInputRef.current?.select();
      }
    }, 40);
  }, [mode]);

  const updateRowField = (rowIdx: number, field: keyof EditableVariantRow, value: string | number | boolean) => {
    setRows((prev) => {
      const next = [...prev];
      const existing = next[rowIdx];
      if (!existing) return prev;

      if (field === 'mrp_str' || field === 'mrp_discount_str') {
        const strVal = String(value);
        const nextRow: EditableVariantRow = {
          ...existing,
          [field]: strVal,
          dirty: true,
          saveStatus: 'idle',
          saveError: undefined,
          ...(field === 'mrp_discount_str' ? { discount_overridden: true } : {}),
        };
        const recalculated = calculateMrpSalePriceRupeesString(
          nextRow.mrp_str,
          nextRow.mrp_discount_str
        );
        if (recalculated !== null) {
          nextRow.taxable_rate_str = recalculated;
          nextRow.memo_rate_str = recalculated;
        }
        next[rowIdx] = nextRow;
        return next;
      }

      next[rowIdx] = {
        ...existing,
        [field]: value,
        dirty: true,
        saveStatus: 'idle',
        saveError: undefined,
      };
      return next;
    });
  };

  const persistedProductIdRef = useRef<string>(
    mode === 'EDIT' && initialProduct && isValidUUID(initialProduct.id)
      ? initialProduct.id
      : generateUUID()
  );
  const autoSaveChainRef = useRef<Promise<void>>(Promise.resolve());
  const rowsRef = useRef<EditableVariantRow[]>(rows);
  rowsRef.current = rows;

  const isRowCompletedForAutoSave = useCallback(
    (r: EditableVariantRow): boolean => {
      if (!itemName.trim()) return false;
      const hasIdentity = Boolean(r.variant_type.trim() || r.size.trim());
      if (!hasIdentity) return false;
      const hasPrice =
        (parseFloat(r.taxable_rate_str || '0') || 0) > 0 ||
        (parseFloat(r.memo_rate_str || '0') || 0) > 0 ||
        (parseFloat(r.mrp_str || '0') || 0) > 0;
      if (!hasPrice) return false;
      const hsn = r.hsn_code.trim();
      if (hsn && !/^\d{4,8}$/.test(hsn)) return false;
      const discVal = sanitizeNumber(r.mrp_discount_str || '0', 0);
      if (discVal < 0 || discVal > 100) return false;
      return true;
    },
    [itemName]
  );

  const buildCanonicalProductSnapshot = useCallback(
    (sourceRows: EditableVariantRow[]): { error?: string; product?: CachedProduct } => {
      const productId =
        mode === 'EDIT' && initialProduct && isValidUUID(initialProduct.id)
          ? initialProduct.id
          : persistedProductIdRef.current;

      const preparedVariants: CachedProductVariant[] = sourceRows.map((r, idx) => {
        const mrpPaise = Math.max(0, sanitizePaise(toPaise(r.mrp_str || '0')));
        const mrpDiscountPercent = clampMrpDiscountPercent(r.mrp_discount_str);
        const taxablePaise = Math.max(0, sanitizePaise(toPaise(r.taxable_rate_str || '0')));
        const memoSource = r.memo_rate_str !== '' ? r.memo_rate_str : r.taxable_rate_str;
        const memoPaise = Math.max(0, sanitizePaise(toPaise(memoSource || '0')));
        const purchasePaise = Math.max(0, sanitizePaise(toPaise(r.purchase_rate_str || '0')));
        const stockQty = trackStock ? Math.max(0, sanitizeNumber(r.stock_str, 0)) : 0;
        const vCode = generateVariantCode(itemCode, idx);

        const unifiedItem = mergeTypeAndSize(r.variant_type, r.size);

        return {
          id: isValidUUID(r.id) ? r.id : generateUUID(),
          product_id: productId,
          variant_code: vCode,
          variant_type: '',
          size: unifiedItem,
          item_name: unifiedItem,
          uom: r.uom || 'PCS',
          sku: vCode,
          hsn_code: r.hsn_code.trim(),
          gst_rate: Math.max(0, sanitizeNumber(r.gst_rate, 18)),
          mrp_paise: mrpPaise,
          mrp_discount_percent: mrpDiscountPercent,
          list_price_paise: Math.max(0, sanitizePaise(toPaise(r.list_price_str || 0))),
          purchase_rate_paise: purchasePaise,
          taxable_rate_paise: taxablePaise,
          memo_rate_paise: memoPaise,
          current_stock_base_qty: stockQty,
          is_hidden: Boolean(r.is_hidden),
        };
      });

      const primary = preparedVariants.find((v) => !v.is_hidden) || preparedVariants[0];
      if (!primary) return { error: 'At least one variant row is required.' };

      const parsedItem = itemSchema.safeParse({
        name: itemName,
        mrp_paise: primary.mrp_paise ?? 0,
        mrp_discount_percent: primary.mrp_discount_percent ?? 0,
        list_price_paise: (primary as any).list_price_paise ?? 0,
        taxable_rate_paise: primary.taxable_rate_paise,
        memo_rate_paise: primary.memo_rate_paise,
        gst_rate: primary.gst_rate,
        variants: preparedVariants,
      });
      if (!parsedItem.success) {
        return { error: formatZodError(parsedItem.error) };
      }

      const primaryUom = primary.uom || 'PCS';
      const primaryUomId = getUomIdByCode(primaryUom);
      const totalVariantStock = trackStock
        ? preparedVariants.reduce((sum, v) => sum + (Number(v.current_stock_base_qty) || 0), 0)
        : initialProduct?.current_stock_base_qty || 0;

      const resolvedTierMrp =
        primary.mrp_paise && primary.mrp_paise > 0
          ? primary.mrp_paise
          : computePercentagePaise(primary.taxable_rate_paise, 115);

      const existingTiers = initialProduct?.tiers || [];
      const updatedTiers =
        existingTiers.length > 0
          ? existingTiers.map((t) =>
              t.is_default_sales_uom || t.tier_level === 1
                ? {
                    ...t,
                    uom_id: primaryUomId,
                    uom_code: primaryUom,
                    uom_name: primaryUom,
                    retail_price_paise: primary.taxable_rate_paise,
                    taxable_rate_paise: primary.taxable_rate_paise,
                    memo_rate_paise: primary.memo_rate_paise,
                    wholesale_price_paise:
                      primary.purchase_rate_paise && primary.purchase_rate_paise > 0
                        ? primary.purchase_rate_paise
                        : computePercentagePaise(primary.taxable_rate_paise, 90),
                    mrp_paise: resolvedTierMrp,
                  }
                : t
            )
          : [
              {
                uom_id: primaryUomId,
                uom_code: primaryUom,
                uom_name: primaryUom,
                tier_level: 1,
                conversion_multiplier: 1,
                wholesale_price_paise:
                  primary.purchase_rate_paise && primary.purchase_rate_paise > 0
                    ? primary.purchase_rate_paise
                    : computePercentagePaise(primary.taxable_rate_paise, 90),
                retail_price_paise: primary.taxable_rate_paise,
                taxable_rate_paise: primary.taxable_rate_paise,
                memo_rate_paise: primary.memo_rate_paise,
                mrp_paise: resolvedTierMrp,
                is_default_sales_uom: true,
              },
            ];

      const matchedCat = liveCategories.find(
        (c) => c.name.trim().toLowerCase() === categoryName.trim().toLowerCase()
      );

      const product: CachedProduct = {
        ...(initialProduct || {}),
        id: productId,
        store_id: activeStore?.id || initialProduct?.store_id,
        item_code: itemCode,
        sku: itemCode,
        name: itemName.trim(),
        category_id: matchedCat?.id || initialProduct?.category_id,
        category_name: categoryName.trim() || 'General Hardware',
        item_class: itemClass,
        marathi_enabled: marathiEnabled,
        marathi_name: marathiEnabled ? marathiName.trim() : '',
        hsn_code: primary.hsn_code || initialProduct?.hsn_code || '',
        gst_rate: primary.gst_rate,
        mrp_paise: primary.mrp_paise ?? 0,
        mrp_discount_percent: primary.mrp_discount_percent ?? 0,
        list_price_paise: (primary as any).list_price_paise ?? 0,
        taxable_rate_paise: primary.taxable_rate_paise,
        memo_rate_paise: primary.memo_rate_paise,
        purchase_rate_paise: primary.purchase_rate_paise ?? 0,
        base_uom_id: primaryUomId,
        base_uom_code: primaryUom,
        current_stock_base_qty: totalVariantStock,
        tiers: updatedTiers,
        variants: preparedVariants,
        sizes: [],
      } as CachedProduct;

      return { product };
    },
    [
      mode,
      initialProduct,
      itemCode,
      itemName,
      categoryName,
      itemClass,
      marathiEnabled,
      marathiName,
      trackStock,
      liveCategories,
      activeStore?.id,
    ]
  );

  const triggerRowAutoSave = useCallback(
    (rowIdx: number) => {
      if (isReadOnlyLicense) return;
      const snapshotRow = rowsRef.current[rowIdx];
      if (!snapshotRow || !isRowCompletedForAutoSave(snapshotRow)) return;

      const targetRowId = snapshotRow.id;
      setRows((prev) =>
        prev.map((r) => (r.id === targetRowId ? { ...r, saveStatus: 'saving', saveError: undefined } : r))
      );

      autoSaveChainRef.current = autoSaveChainRef.current.then(async () => {
        try {
          const currentRows = rowsRef.current.filter((r) => isRowCompletedForAutoSave(r) || !isRowBlankForSubmit(r));
          if (currentRows.length === 0) return;
          const { error, product } = buildCanonicalProductSnapshot(currentRows);
          if (error || !product) {
            setRows((prev) =>
              prev.map((r) =>
                r.id === targetRowId
                  ? { ...r, saveStatus: 'error', saveError: error || 'Validation failed.' }
                  : r
              )
            );
            return;
          }

          await cacheProducts([product], { storeId: activeStore?.id });
          await onSilentRowSynced?.(product);

          setRows((prev) =>
            prev.map((r) =>
              r.id === targetRowId ? { ...r, dirty: false, saveStatus: 'saved', saveError: undefined } : r
            )
          );
        } catch (err) {
          const msg = formatUserError(err).message;
          setRows((prev) =>
            prev.map((r) => (r.id === targetRowId ? { ...r, saveStatus: 'error', saveError: msg } : r))
          );
        }
      });
    },
    [isReadOnlyLicense, isRowCompletedForAutoSave, buildCanonicalProductSnapshot, activeStore?.id, onSilentRowSynced]
  );

  const handleRowContainerBlurCapture = useCallback(
    (e: React.FocusEvent<HTMLElement>, rowIdx: number) => {
      const container = e.currentTarget;
      setTimeout(() => {
        if (typeof document !== 'undefined' && container.contains(document.activeElement)) {
          return;
        }
        const row = rowsRef.current[rowIdx];
        if (!row || !row.dirty) return;
        if (!isRowCompletedForAutoSave(row)) return;
        triggerRowAutoSave(rowIdx);
      }, 45);
    },
    [isRowCompletedForAutoSave, triggerRowAutoSave]
  );

  const appendNewRow = useCallback(
    (sourceRow?: EditableVariantRow) => {
      setRows((prev) => {
        const nextIdx = prev.length;
        const newRow = buildBlankRow(itemCode, nextIdx, {
          uom: sourceRow?.uom || 'PCS',
          hsn_code: sourceRow?.hsn_code || '',
          gst_rate: sourceRow?.gst_rate ?? 18,
          mrp_discount_str: selectedCategoryDiscountStr,
        });
        return [...prev, newRow];
      });
    },
    [itemCode, selectedCategoryDiscountStr]
  );

  const [pendingDeleteVariantIdx, setPendingDeleteVariantIdx] = useState<number | null>(null);
  const existingVariantIdsRef = useRef<Set<string>>(
    new Set((initialProduct?.variants || []).map((v) => v.id).filter(Boolean))
  );

  const performRemoveRow = (rowIdx: number) => {
    setRows((prev) => {
      if (prev.length <= 1) {
        return [buildBlankRow(itemCode, 0, { mrp_discount_str: selectedCategoryDiscountStr })];
      }
      const filtered = prev.filter((_, i) => i !== rowIdx);
      return filtered.map((r, i) => ({
        ...r,
        variant_code: generateVariantCode(itemCode, i),
      }));
    });
  };

  const removeRow = (rowIdx: number) => {
    const target = rows[rowIdx];
    if (target?.id && existingVariantIdsRef.current.has(target.id)) {
      setPendingDeleteVariantIdx(rowIdx);
      return;
    }
    performRemoveRow(rowIdx);
  };

  const hasNumericInputInRow = (r: EditableVariantRow): boolean => {
    return (
      (parseFloat(r.mrp_str || '0') || 0) > 0 ||
      (parseFloat(r.list_price_str || '0') || 0) > 0 ||
      (parseFloat(r.taxable_rate_str || '0') || 0) > 0 ||
      (parseFloat(r.memo_rate_str || '0') || 0) > 0 ||
      (parseFloat(r.purchase_rate_str || '0') || 0) > 0 ||
      (parseFloat(r.stock_str || '0') || 0) > 0
    );
  };

  const isRowBlankForSubmit = (r: EditableVariantRow): boolean => {
    return !r.variant_type.trim() && !r.size.trim() && !hasNumericInputInRow(r);
  };

  const handleSaveItem = useCallback(async () => {
    if (isSaving) return;
    setErrorMsg(null);

    if (!itemName.trim()) {
      setErrorMsg('Please enter an Item Name before saving.');
      nameInputRef.current?.focus();
      return;
    }

    for (let idx = 0; idx < rows.length; idx++) {
      const r = rows[idx];
      const hasItemText = Boolean(r.size.trim() || r.variant_type.trim());
      if (!hasItemText && hasNumericInputInRow(r)) {
        setErrorMsg(`Enter an Item name for row #${idx + 1}`);
        workspaceRootRef.current
          ?.querySelector<HTMLInputElement>(`input[data-row-idx="${idx}"][data-col-idx="0"]`)
          ?.focus();
        return;
      }
    }

    const effectiveRows = rows.filter((r) => !isRowBlankForSubmit(r));
    if (effectiveRows.length === 0) {
      setErrorMsg('Enter at least one Item name');
      workspaceRootRef.current
        ?.querySelector<HTMLInputElement>('input[data-row-idx="0"][data-col-idx="0"]')
        ?.focus();
      return;
    }

    for (let i = 0; i < effectiveRows.length; i++) {
      const hsn = effectiveRows[i].hsn_code.trim();
      if (hsn && !/^\d{4,8}$/.test(hsn)) {
        setErrorMsg(`Row ${i + 1}: HSN / SAC Code must be 4 to 8 numeric digits (or leave blank).`);
        return;
      }
      const discVal = sanitizeNumber(effectiveRows[i].mrp_discount_str || '0', 0);
      if (discVal < 0 || discVal > 100) {
        setErrorMsg(`Row ${i + 1}: Discount on MRP must be between 0% and 100%.`);
        return;
      }
    }

    setIsSaving(true);
    try {
      const { error: snapErr, product: savedProduct } = buildCanonicalProductSnapshot(effectiveRows);
      if (snapErr || !savedProduct) {
        setErrorMsg(snapErr || 'Validation failed.');
        setIsSaving(false);
        return;
      }

      await onSave(savedProduct);
      setRows((prev) =>
        prev.map((r) => ({
          ...r,
          dirty: false,
          saveStatus: isRowBlankForSubmit(r) ? 'idle' : 'saved',
          saveError: undefined,
        }))
      );
      if (mode === 'CREATE') {
        persistedProductIdRef.current = generateUUID();
      }
      setSaveToast('Item saved');
      setTimeout(() => setSaveToast(null), 3000);
    } catch (err: any) {
      setErrorMsg(formatUserError(err).message);
    } finally {
      setIsSaving(false);
    }
  }, [
    isSaving,
    itemName,
    rows,
    buildCanonicalProductSnapshot,
    onSave,
    mode,
  ]);

  const handleResetToNew = useCallback(() => {
    setErrorMsg(null);
    setItemName('');
    setMarathiEnabled(false);
    setMarathiName('');
    persistedProductIdRef.current = generateUUID();
    const nextCode = generateNextItemCode(existingProducts);
    setRows([buildBlankRow(nextCode, 0, { mrp_discount_str: selectedCategoryDiscountStr })]);
    onNewItem?.();
    setTimeout(() => {
      nameInputRef.current?.focus();
    }, 40);
  }, [existingProducts, selectedCategoryDiscountStr, onNewItem]);

  return (
    <div
      ref={workspaceRootRef}
      data-enter-container="true"
      className="mas-editor-surface w-full flex-1 min-h-0 flex flex-col bg-[#F8FAFC] select-none"
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          if (pendingDeleteVariantIdx !== null) {
            e.preventDefault();
            e.stopPropagation();
            setPendingDeleteVariantIdx(null);
            return;
          }
          if (
            typeof document !== 'undefined' &&
            document.querySelector(
              '[role="dialog"][aria-modal="true"], [data-dropdown-open="true"], [data-enter-dropdown-open="true"], [aria-expanded="true"]'
            )
          ) {
            return;
          }
          if (itemFilterQuery.length > 0) {
            e.preventDefault();
            e.stopPropagation();
            setItemFilterQuery('');
            return;
          }
          e.preventDefault();
          e.stopPropagation();
          onClose();
        } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
          e.preventDefault();
          handleSaveItem();
        } else {
          handleFormEnterNavigation(e, workspaceRootRef.current);
        }
      }}
    >
      <div className="w-full flex-1 min-h-0 flex flex-col bg-white">
        {/* Top Workspace Header */}
        <div className="bg-orange-100 text-slate-900 px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0 border-b-2 border-orange-300">
          <div className="flex items-center space-x-3 min-w-0">
            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
              onClick={onClose}
              className="min-h-[42px] px-3.5 rounded-lg border border-orange-300 bg-white hover:bg-orange-50 text-slate-900 font-bold text-[15px] inline-flex items-center gap-1.5 cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-4 h-4 text-slate-700" />
              <span>All Items</span>
            </button>
            <div className="bg-orange-200 p-2 rounded-lg border border-orange-300 shrink-0">
              <Package className="w-5 h-5 text-orange-900" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center space-x-2.5 flex-wrap">
                <h2 className="font-bold text-[18px] text-slate-900 tracking-tight">
                  {mode === 'EDIT' ? 'Edit Item Master' : 'Create New Item Master'}
                </h2>
                <span className="bg-white text-slate-900 border border-orange-300 font-mono font-bold text-[14px] px-2.5 py-0.5 rounded-md">
                  {itemCode}
                </span>
              </div>
              <p className="hidden sm:flex text-[14px] text-slate-700 mt-0.5 items-center space-x-2 font-medium">
                <span>
                  Item Master &amp; Type/Size Matrix &bull; Enter advances cleanly &bull; Ctrl+S to Save
                </span>
              </p>
            </div>
          </div>

          {saveToast && (
            <span className="px-3 py-1 rounded-[6px] bg-[#ECFDF5] border border-emerald-200 text-[#047857] text-xs font-semibold">
              ✓ {saveToast}
            </span>
          )}
        </div>

        {/* Error Banner */}
        {errorMsg && (
          <div className="bg-[#FEF2F2] border-b border-red-200 text-[#B91C1C] px-4 sm:px-6 py-2.5 flex items-center space-x-2 text-sm font-semibold shrink-0">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Top Card: Item Code & Product Name */}
        <div className="bg-[#F8FAFC] border-b border-[#E2E8F0] px-4 sm:px-6 py-4 grid grid-cols-12 gap-3 lg:gap-4 items-end shrink-0">
          <div className="col-span-12 sm:col-span-4 lg:col-span-3">
            <label className="block mas-label mb-1.5">Item Code</label>
            <div className="h-[44px] lg:h-10 px-3 bg-[#F1F5F9] border border-[#E2E8F0] rounded-[6px] flex items-center font-mono font-semibold text-[16px] text-[#0F172A] select-text">
              {itemCode}
            </div>
          </div>

          <div className="col-span-12 sm:col-span-8 lg:col-span-9">
            <div className="flex items-center justify-between mb-1.5">
              <label className="mas-label">Product Name *</label>
              <label className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#2563EB] cursor-pointer">
                <input
                  type="checkbox"
                  checked={marathiEnabled}
                  onChange={(e) => setMarathiEnabled(e.target.checked)}
                  className="w-4 h-4 rounded text-[#2563EB]"
                />
                <span>Marathi Name</span>
              </label>
            </div>
            <input
              ref={nameInputRef}
              type="text"
              value={itemName}
              onChange={(e) => setItemName(e.target.value)}
              onKeyDown={(e) => handleHeaderEnterKeyDown(e, 'name')}
              placeholder="e.g. Polycab FR PVC Cable or LED Panel"
              className="w-full h-[44px] lg:h-10 px-3.5 bg-white border border-[#E2E8F0] rounded-[6px] text-[16px] font-semibold text-[#0F172A] mas-focus-ring"
            />
          </div>

          {marathiEnabled && (
            <div className="col-span-12">
              <label className="block mas-label mb-1">Marathi Display Name (मराठी नाव)</label>
              <input
                ref={marathiInputRef}
                type="text"
                value={marathiName}
                onChange={(e) => setMarathiName(e.target.value)}
                onKeyDown={(e) => handleHeaderEnterKeyDown(e, 'marathi')}
                placeholder="e.g. पॉलिकॅब वायर १.५ मिमी"
                className="w-full h-[48px] px-3.5 bg-white border border-slate-300 rounded-lg text-[16px] lg:text-[17px] font-medium text-[#0F172A] mas-focus-ring"
              />
            </div>
          )}
        </div>

        {/* Adaptive Type & Size Matrix (Desktop Spreadsheet | Tablet Sticky Type+Size | Mobile Stacked Variant Cards) */}
        <div className="flex-1 flex flex-col overflow-hidden p-4 sm:p-5 bg-[#F8FAFC] md:bg-white">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3 shrink-0">
            <div className="flex items-center space-x-2">
              <Layers className="w-4 h-4 text-[#1E40AF]" />
              <h3 className="text-sm font-bold uppercase text-[#0F172A] tracking-wide">
                Items Matrix ({rows.length} {rows.length === 1 ? 'Item' : 'Items'})
              </h3>
              <span className="hidden lg:inline text-xs text-[#475569]">
                (Sales Price = MRP &times; (1 - Disc% / 100))
              </span>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  value={itemFilterQuery}
                  onChange={(e) => setItemFilterQuery(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Escape' && itemFilterQuery.length > 0) {
                      e.preventDefault();
                      e.stopPropagation();
                      setItemFilterQuery('');
                      return;
                    }
                    if (e.key === 'ArrowDown') {
                      const firstCell = matrixTableRef.current?.querySelector<HTMLInputElement>(
                        'tbody tr input[data-enter-cell="true"]:not([disabled])'
                      );
                      if (firstCell) {
                        e.preventDefault();
                        e.stopPropagation();
                        firstCell.focus();
                        requestAnimationFrame(() => firstCell.select());
                      }
                    }
                  }}
                  placeholder="Search items inside this product..."
                  className="h-10 w-64 sm:w-72 pl-8 pr-7 bg-white border-2 border-orange-300 rounded-lg text-[16px] font-semibold text-slate-900 mas-focus-ring"
                />
                {itemFilterQuery && (
                  <button
                    type="button"
                    tabIndex={-1}
                    data-enter-skip="true"
                    onClick={() => setItemFilterQuery('')}
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                onClick={() => setShowHiddenTypes((prev) => !prev)}
                className={`min-h-[44px] lg:h-10 px-3 rounded-[6px] border text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition-colors ${
                  showHiddenTypes
                    ? 'bg-white text-[#475569] border-[#E2E8F0] hover:bg-[#F1F5F9]'
                    : 'bg-[#EFF6FF] text-[#1D4ED8] border-[#2563EB]/40'
                }`}
              >
                {showHiddenTypes ? <Eye className="w-3.5 h-3.5" /> : <EyeOff className="w-3.5 h-3.5" />}
                <span>Show Hidden Types ({rows.filter((r) => r.is_hidden).length})</span>
              </button>

              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                onClick={() => appendNewRow(rows[rows.length - 1])}
                className="min-h-[44px] lg:h-10 bg-[#EFF6FF] hover:bg-blue-100 text-[#1E40AF] border border-blue-200 px-3.5 py-1.5 rounded-[6px] font-bold text-xs inline-flex items-center space-x-1.5 cursor-pointer transition-colors duration-150"
              >
                <Plus className="w-4 h-4" />
                <span>+ Add Variant Row</span>
              </button>
            </div>
          </div>

          {/* MOBILE (<768px): Stacked Editable Variant Cards */}
          <div ref={mobileCardListRef} className="md:hidden flex-1 overflow-y-auto space-y-3 pr-0.5">
            {rows
              .map((row, rIdx) => ({ row, rIdx }))
              .filter(({ row }) => showHiddenTypes || !row.is_hidden)
              .map(({ row, rIdx }) => (
              <div
                key={`mob-var-${row.id}`}
                onBlurCapture={(e) => handleRowContainerBlurCapture(e, rIdx)}
                className={`border border-[#E2E8F0] rounded-[6px] p-4 space-y-3 ${
                  row.is_hidden ? 'bg-[#F8FAFC] opacity-80' : 'bg-white'
                }`}
              >
                <div className="flex items-center justify-between pb-2 border-b border-slate-100">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="text-xs font-mono font-bold bg-[#EFF6FF] text-[#1E40AF] px-2.5 py-0.5 rounded-full">
                      Variant #{rIdx + 1}
                    </span>
                    <span className="text-xs font-mono font-semibold text-[#475569]">
                      {generateVariantCode(itemCode, rIdx)}
                    </span>
                    {row.saveStatus === 'saving' && (
                      <span className="text-[10px] font-semibold text-[#2563EB]">Saving...</span>
                    )}
                    {row.saveStatus === 'saved' && (
                      <span className="text-[10px] font-semibold text-[#047857]">Saved</span>
                    )}
                    {row.saveStatus === 'error' && (
                      <button
                        type="button"
                        tabIndex={-1}
                        data-enter-skip="true"
                        onClick={() => triggerRowAutoSave(rIdx)}
                        className="text-[10px] font-semibold text-[#B91C1C] underline"
                      >
                        Retry
                      </button>
                    )}
                    {row.is_hidden && (
                      <span className="text-[10px] font-bold uppercase bg-slate-200 text-[#475569] px-2 py-0.5 rounded-full">
                        HIDDEN
                      </span>
                    )}
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      tabIndex={-1}
                      data-enter-skip="true"
                      onClick={() => updateRowField(rIdx, 'is_hidden', !row.is_hidden)}
                      className={`min-h-[44px] px-2.5 rounded-[6px] border text-xs font-semibold inline-flex items-center gap-1 cursor-pointer ${
                        row.is_hidden
                          ? 'border-slate-300 bg-slate-100 text-[#475569]'
                          : 'border-emerald-200 bg-emerald-50 text-emerald-700'
                      }`}
                    >
                      {row.is_hidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                      <span>{row.is_hidden ? 'Hidden' : 'Visible'}</span>
                    </button>
                    <button
                      type="button"
                      tabIndex={-1}
                      data-enter-skip="true"
                      onClick={() => removeRow(rIdx)}
                      className="min-h-[44px] min-w-[44px] rounded-[6px] border border-red-200 bg-[#FEF2F2] text-[#B91C1C] flex items-center justify-center cursor-pointer"
                      title="Remove Variant"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div className="col-span-2">
                    <label className="block mas-label mb-1">Item</label>
                    <input
                      data-enter-cell="true"
                      type="text"
                      value={row.size}
                      onChange={(e) => updateRowField(rIdx, 'size', e.target.value)}
                      onKeyDown={(e) => handleMatrixCellKeyDown(e, 'mobile', rIdx)}
                      placeholder="e.g. Heavy Duty 15 Inch"
                      className="w-full h-[48px] px-3 text-[16px] font-semibold text-[#0F172A] bg-white border border-slate-300 rounded-lg mas-focus-ring"
                    />
                  </div>
                  <div>
                    <label className="block mas-label mb-1">3. Unit</label>
                    <AutoCompleteInput
                      ariaLabel="Variant Unit"
                      data-enter-cell="true"
                      value={row.uom}
                      allowCustom={true}
                      minDropdownWidth={120}
                      options={[
                        ...(!ITEM_UOM_OPTIONS.includes(row.uom as any) && row.uom
                          ? [{ value: row.uom, label: row.uom }]
                          : []),
                        ...ITEM_UOM_OPTIONS.map((u) => ({ value: u, label: u })),
                      ]}
                      onChange={(val) => updateRowField(rIdx, 'uom', (val || 'PCS').toUpperCase())}
                      onSelectAndAdvance={() => requestAnimationFrame(() => advanceMatrixCell('mobile', rIdx, false))}
                      onShiftEnter={() => requestAnimationFrame(() => advanceMatrixCell('mobile', rIdx, true))}
                      className="w-full h-[48px] px-2.5 text-[16px] font-semibold text-[#0F172A] bg-white border border-slate-300 rounded-lg mas-focus-ring uppercase"
                    />
                  </div>
                  <div>
                    <label className="block mas-label mb-1">4. HSN / SAC</label>
                    <input
                      data-enter-cell="true"
                      type="text"
                      inputMode="numeric"
                      maxLength={8}
                      value={row.hsn_code}
                      onChange={(e) => updateRowField(rIdx, 'hsn_code', e.target.value.replace(/\D/g, ''))}
                      onKeyDown={(e) => handleMatrixCellKeyDown(e, 'mobile', rIdx)}
                      placeholder="8536"
                      className="w-full h-[48px] px-3 text-[16px] font-mono font-bold text-[#0F172A] bg-white border border-slate-300 rounded-lg mas-focus-ring"
                    />
                  </div>
                  <div>
                    <label className="block mas-label mb-1">5. GST %</label>
                    <AutoCompleteInput
                      ariaLabel="Variant GST Percentage"
                      data-enter-cell="true"
                      value={String(row.gst_rate)}
                      allowCustom={false}
                      minDropdownWidth={110}
                      options={GST_SLAB_OPTIONS}
                      onChange={(val) => updateRowField(rIdx, 'gst_rate', parseFloat(val) || 0)}
                      onSelectAndAdvance={() => requestAnimationFrame(() => advanceMatrixCell('mobile', rIdx, false))}
                      onShiftEnter={() => requestAnimationFrame(() => advanceMatrixCell('mobile', rIdx, true))}
                      className="w-full h-[48px] px-2.5 text-[16px] font-mono font-bold text-[#0F172A] bg-white border border-slate-300 rounded-lg mas-focus-ring"
                    />
                  </div>
                  {show_mrp_discount_in_items && (
                    <>
                      <div>
                        <label className="block mas-label mb-1">6. MRP (₹)</label>
                        <input
                          data-enter-cell="true"
                          type="number"
                          step="any"
                          min="0"
                          value={row.mrp_str}
                          onChange={(e) => updateRowField(rIdx, 'mrp_str', e.target.value)}
                          onKeyDown={(e) => handleMatrixCellKeyDown(e, 'mobile', rIdx)}
                          placeholder="0.00"
                          className="w-full h-[48px] px-3 text-[16px] font-mono font-bold text-right tabular-nums text-[#0F172A] bg-white border border-slate-300 rounded-lg mas-focus-ring"
                        />
                      </div>
                      <div>
                        <label className="block mas-label mb-1">7. Disc on MRP %</label>
                        <input
                          data-enter-cell="true"
                          type="number"
                          step="any"
                          min="0"
                          max="100"
                          value={row.mrp_discount_str}
                          onChange={(e) => updateRowField(rIdx, 'mrp_discount_str', e.target.value)}
                          onKeyDown={(e) => handleMatrixCellKeyDown(e, 'mobile', rIdx)}
                          placeholder="0"
                          className="w-full h-[48px] px-3 text-[16px] font-mono font-bold text-right tabular-nums text-[#2563EB] bg-white border border-slate-300 rounded-lg mas-focus-ring"
                        />
                      </div>
                    </>
                  )}
                  {enable_extended_pricing && (
                    <div>
                      <label className="block mas-label mb-1">List Price ₹</label>
                      <input
                        data-enter-cell="true"
                        type="number"
                        step="any"
                        min="0"
                        value={row.list_price_str}
                        onChange={(e) => updateRowField(rIdx, 'list_price_str', e.target.value)}
                        onKeyDown={(e) => handleMatrixCellKeyDown(e, 'mobile', rIdx)}
                        placeholder="0.00"
                        className="w-full h-[48px] px-3 text-[16px] font-mono font-bold text-right tabular-nums text-[#0F172A] bg-white border border-slate-300 rounded-lg mas-focus-ring"
                      />
                    </div>
                  )}
                  <div>
                    <label className="block mas-label mb-1">8. Tax Invoice Rate ₹</label>
                    <input
                      data-enter-cell="true"
                      type="number"
                      step="any"
                      min="0"
                      value={row.taxable_rate_str}
                      onChange={(e) => updateRowField(rIdx, 'taxable_rate_str', e.target.value)}
                      onKeyDown={(e) => handleMatrixCellKeyDown(e, 'mobile', rIdx)}
                      placeholder="0.00"
                      className="w-full h-[48px] px-3 text-[16px] font-mono font-bold text-right tabular-nums text-[#047857] bg-white border border-slate-300 rounded-lg mas-focus-ring"
                    />
                  </div>
                  <div>
                    <label className="block mas-label mb-1">9. Estimate Memo Rate ₹</label>
                    <input
                      data-enter-cell="true"
                      type="number"
                      step="any"
                      min="0"
                      value={row.memo_rate_str}
                      onChange={(e) => updateRowField(rIdx, 'memo_rate_str', e.target.value)}
                      onKeyDown={(e) => handleMatrixCellKeyDown(e, 'mobile', rIdx)}
                      placeholder="0.00"
                      className="w-full h-[48px] px-3 text-[16px] font-mono font-bold text-right tabular-nums text-[#1E40AF] bg-white border border-slate-300 rounded-lg mas-focus-ring"
                    />
                  </div>
                  <div>
                    <label className="block mas-label mb-1">10. Cost Rate ₹</label>
                    <input
                      data-enter-cell="true"
                      type="number"
                      step="any"
                      min="0"
                      value={row.purchase_rate_str}
                      onChange={(e) => updateRowField(rIdx, 'purchase_rate_str', e.target.value)}
                      onKeyDown={(e) => handleMatrixCellKeyDown(e, 'mobile', rIdx)}
                      placeholder="0.00"
                      className="w-full h-[48px] px-3 text-[16px] font-mono font-bold text-right tabular-nums text-[#0F172A] bg-white border border-slate-300 rounded-lg mas-focus-ring"
                    />
                  </div>
                  {trackStock && (
                    <div className="col-span-2">
                      <label className="block mas-label mb-1">11. Stock Qty</label>
                      <input
                        data-enter-cell="true"
                        type="number"
                        step="any"
                        min="0"
                        value={row.stock_str}
                        onChange={(e) => updateRowField(rIdx, 'stock_str', e.target.value)}
                        onKeyDown={(e) => handleMatrixCellKeyDown(e, 'mobile', rIdx)}
                        placeholder="0"
                        className="w-full h-[48px] px-3 text-[16px] font-mono font-bold text-right tabular-nums text-[#0F172A] bg-white border border-slate-300 rounded-lg mas-focus-ring"
                      />
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>

          {/* DESKTOP (>=1024px) & TABLET (768-1023px Sticky Type+Size Columns) MATRIX */}
          <div className="hidden md:block flex-1 overflow-auto border-2 border-orange-300 rounded-xl">
            <table ref={matrixTableRef} className="w-full text-left border-collapse min-w-[1340px]">
              <thead className="bg-orange-200/70 border-b-2 border-orange-300 sticky top-0 z-30 text-[15px] font-bold text-slate-900">
                <tr>
                  <th className="py-3 px-2.5 w-[260px] min-w-[260px] border-r border-[#E2E8F0] md:sticky md:left-0 lg:static md:z-30 bg-slate-50 md:shadow-[4px_0_8px_-4px_rgba(15,23,42,0.14)] lg:shadow-none">
                    Item
                  </th>
                  <th className="py-3 px-2.5 w-28 border-r border-[#E2E8F0]">Var Code</th>
                  <th className="py-3 px-2 w-24 border-r border-[#E2E8F0]">3. Unit</th>
                  <th className="py-3 px-2 w-24 border-r border-[#E2E8F0]">4. HSN / SAC</th>
                  <th className="py-3 px-2 w-24 border-r border-[#E2E8F0]">5. GST %</th>
                  {show_mrp_discount_in_items && (
                    <>
                      <th className="py-3 px-2.5 w-28 text-right border-r border-[#E2E8F0]">
                        MRP (₹)
                      </th>
                      <th className="py-3 px-2.5 w-24 text-right border-r border-[#E2E8F0] text-[#2563EB]">
                        Disc %
                      </th>
                    </>
                  )}
                  {enable_extended_pricing && (
                    <th className="py-3 px-2.5 w-28 text-right border-r border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A]">
                      List Price ₹
                    </th>
                  )}
                  <th className="py-3 px-2.5 w-32 text-right border-r border-[#E2E8F0] bg-[#ECFDF5]/60 text-[#047857]">
                    Tax Invoice ₹
                  </th>
                  <th className="py-3 px-2.5 w-32 text-right border-r border-[#E2E8F0] bg-[#EFF6FF]/60 text-[#1E40AF]">
                    Estimate Memo ₹
                  </th>
                  <th className="py-3 px-2.5 w-28 text-right border-r border-[#E2E8F0]">
                    Cost Rate ₹
                  </th>
                  {trackStock && (
                    <th className="py-3 px-2.5 w-24 text-right border-r border-[#E2E8F0] bg-[#FFFBEB]/60 text-[#B45309]">
                      Stock
                    </th>
                  )}
                  <th className="py-3 px-2 w-28 text-center border-r border-[#E2E8F0]">Visibility</th>
                  <th className="py-3 px-2 w-14 text-center">Del</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {rows
                  .map((row, rIdx) => ({ row, rIdx }))
                  .filter(({ row, rIdx }) => {
                    if (!showHiddenTypes && row.is_hidden) return false;
                    const q = itemFilterQuery.trim().toLowerCase();
                    if (!q) return true;
                    if (rIdx === rows.length - 1 && isRowBlankForSubmit(row)) return false;
                    const words = q.split(/\s+/).filter(Boolean);
                    const hay = `${row.size} ${row.variant_type} ${row.variant_code} ${row.hsn_code}`.toLowerCase();
                    return words.every((w) => hay.includes(w));
                  })
                  .map(({ row, rIdx }, visIdx) => (
                  <tr
                    key={row.id}
                    data-row-idx={visIdx}
                    onBlurCapture={(e) => handleRowContainerBlurCapture(e, rIdx)}
                    className={`h-[44px] transition-colors ${
                      row.is_hidden
                        ? 'bg-[#F8FAFC] opacity-75 hover:bg-[#F1F5F9]'
                        : 'bg-white hover:bg-[#F1F5F9]'
                    }`}
                  >
                    {/* Unified Item */}
                    <td className="p-1.5 border-r border-[#E2E8F0] md:sticky md:left-0 lg:static md:z-20 bg-white md:shadow-[4px_0_8px_-4px_rgba(15,23,42,0.14)] lg:shadow-none">
                      <div className="flex items-center gap-1.5">
                        <input
                          data-enter-cell="true"
                          data-row-idx={visIdx}
                          data-col-idx={0}
                          type="text"
                          value={row.size}
                          onChange={(e) => updateRowField(rIdx, 'size', e.target.value)}
                          onKeyDown={(e) => handleMatrixCellKeyDown(e, 'desktop', rIdx)}
                          placeholder="e.g. Heavy Duty 15 Inch"
                          className="w-full h-10 px-2.5 text-[15px] font-semibold text-[#0F172A] bg-white border border-slate-300 rounded-md mas-focus-ring"
                        />
                        {row.is_hidden && (
                          <span className="shrink-0 text-[10px] font-bold uppercase bg-slate-200 text-[#475569] px-2 py-0.5 rounded-full">
                            HIDDEN
                          </span>
                        )}
                      </div>
                    </td>

                    {/* Auto-generated Variant Code + Background Auto-Save Status */}
                    <td className="px-2.5 py-1.5 border-r border-[#E2E8F0] font-mono text-xs font-bold text-[#475569] bg-slate-50/70">
                      <div className="whitespace-nowrap">{generateVariantCode(itemCode, rIdx)}</div>
                      <div className="text-[10px] font-sans font-medium text-[#334155] leading-tight mt-0.5 max-w-[160px] break-words">
                        {formatFullItemName(itemName || 'Item', row.variant_type, row.size)}
                      </div>
                      {row.saveStatus === 'saving' && (
                        <div className="text-[10px] font-sans font-semibold text-[#2563EB]">Saving...</div>
                      )}
                      {row.saveStatus === 'saved' && (
                        <div className="text-[10px] font-sans font-semibold text-[#047857]">Saved</div>
                      )}
                      {row.saveStatus === 'error' && (
                        <button
                          type="button"
                          tabIndex={-1}
                          data-enter-skip="true"
                          onClick={() => triggerRowAutoSave(rIdx)}
                          className="text-[10px] font-sans font-semibold text-[#B91C1C] underline cursor-pointer"
                          title={row.saveError || 'Auto-save failed — click to retry'}
                        >
                          Retry
                        </button>
                      )}
                    </td>

                    {/* 3. Unit (UOM) */}
                    <td className="p-1.5 border-r border-[#E2E8F0]">
                      <AutoCompleteInput
                        ariaLabel="Variant Unit"
                        data-enter-cell="true"
                        value={row.uom}
                        allowCustom={true}
                        minDropdownWidth={120}
                        options={[
                          ...(!ITEM_UOM_OPTIONS.includes(row.uom as any) && row.uom
                            ? [{ value: row.uom, label: row.uom }]
                            : []),
                          ...ITEM_UOM_OPTIONS.map((u) => ({ value: u, label: u })),
                        ]}
                        onChange={(val) => updateRowField(rIdx, 'uom', (val || 'PCS').toUpperCase())}
                        onSelectAndAdvance={() => requestAnimationFrame(() => advanceMatrixCell('desktop', rIdx, false))}
                        onShiftEnter={() => requestAnimationFrame(() => advanceMatrixCell('desktop', rIdx, true))}
                        className="w-full h-10 px-2 text-[15px] font-bold text-[#0F172A] bg-white border border-slate-300 rounded-md mas-focus-ring uppercase"
                      />
                    </td>

                    {/* 4. HSN / SAC Code */}
                    <td className="p-1.5 border-r border-[#E2E8F0]">
                      <input
                        data-enter-cell="true"
                        type="text"
                        inputMode="numeric"
                        maxLength={8}
                        value={row.hsn_code}
                        onChange={(e) => updateRowField(rIdx, 'hsn_code', e.target.value.replace(/\D/g, ''))}
                        onKeyDown={(e) => handleMatrixCellKeyDown(e, 'desktop', rIdx)}
                        placeholder="8536"
                        className="w-full h-10 px-2 text-[15px] font-mono font-bold text-[#0F172A] bg-white border border-slate-300 rounded-md mas-focus-ring"
                      />
                    </td>

                    {/* 5. GST % */}
                    <td className="p-1.5 border-r border-[#E2E8F0]">
                      <AutoCompleteInput
                        ariaLabel="Variant GST Percentage"
                        data-enter-cell="true"
                        value={String(row.gst_rate)}
                        allowCustom={false}
                        minDropdownWidth={110}
                        options={GST_SLAB_OPTIONS}
                        onChange={(val) => updateRowField(rIdx, 'gst_rate', parseFloat(val) || 0)}
                        onSelectAndAdvance={() => requestAnimationFrame(() => advanceMatrixCell('desktop', rIdx, false))}
                        onShiftEnter={() => requestAnimationFrame(() => advanceMatrixCell('desktop', rIdx, true))}
                        className="w-full h-10 px-1.5 text-[15px] font-mono font-bold text-[#0F172A] bg-white border border-slate-300 rounded-md mas-focus-ring"
                      />
                    </td>

                    {show_mrp_discount_in_items && (
                      <>
                        {/* MRP (₹) */}
                        <td className="p-1.5 border-r border-[#E2E8F0]">
                          <input
                            data-enter-cell="true"
                            type="text"
                            inputMode="decimal"
                            value={row.mrp_str}
                            onChange={(e) =>
                              updateRowField(
                                rIdx,
                                'mrp_str',
                                e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1')
                              )
                            }
                            onKeyDown={(e) => handleMatrixCellKeyDown(e, 'desktop', rIdx)}
                            placeholder="0.00"
                            className="w-full h-10 px-2 text-[15px] font-mono font-bold text-right tabular-nums text-[#0F172A] bg-white border border-slate-300 rounded-md mas-focus-ring"
                          />
                        </td>

                        {/* Discount on MRP (%) */}
                        <td className="p-1.5 border-r border-[#E2E8F0]">
                          <input
                            data-enter-cell="true"
                            type="text"
                            inputMode="decimal"
                            value={row.mrp_discount_str}
                            onChange={(e) =>
                              updateRowField(
                                rIdx,
                                'mrp_discount_str',
                                e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1')
                              )
                            }
                            onKeyDown={(e) => handleMatrixCellKeyDown(e, 'desktop', rIdx)}
                            placeholder="0"
                            className="w-full h-10 px-2 text-[15px] font-mono font-bold text-right tabular-nums text-[#2563EB] bg-white border border-slate-300 rounded-md mas-focus-ring"
                          />
                        </td>
                      </>
                    )}

                    {/* List Price (Extended Pricing Only) */}
                    {enable_extended_pricing && (
                      <td className="p-1.5 border-r border-[#E2E8F0] bg-[#F8FAFC]/40">
                        <input
                          data-enter-cell="true"
                          type="text"
                          inputMode="decimal"
                          value={row.list_price_str}
                          onChange={(e) =>
                            updateRowField(
                              rIdx,
                              'list_price_str',
                              e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1')
                            )
                          }
                          onKeyDown={(e) => handleMatrixCellKeyDown(e, 'desktop', rIdx)}
                          placeholder="0.00"
                          className="w-full h-10 px-2 text-[15px] font-mono font-bold text-right tabular-nums text-[#0F172A] bg-white border border-slate-300 rounded-md mas-focus-ring"
                        />
                      </td>
                    )}

                    {/* Tax Invoice Rate */}
                    <td className="p-1.5 border-r border-[#E2E8F0] bg-[#ECFDF5]/30">
                      <input
                        data-enter-cell="true"
                        type="text"
                        inputMode="decimal"
                        value={row.taxable_rate_str}
                        onChange={(e) =>
                          updateRowField(
                            rIdx,
                            'taxable_rate_str',
                            e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1')
                          )
                        }
                        onKeyDown={(e) => handleMatrixCellKeyDown(e, 'desktop', rIdx)}
                        placeholder="0.00"
                        className="w-full h-10 px-2 text-[15px] font-mono font-bold text-right tabular-nums text-[#047857] bg-white border border-slate-300 rounded-md mas-focus-ring"
                      />
                    </td>

                    {/* Estimate Memo Rate */}
                    <td className="p-1.5 border-r border-[#E2E8F0] bg-[#EFF6FF]/30">
                      <input
                        data-enter-cell="true"
                        type="text"
                        inputMode="decimal"
                        value={row.memo_rate_str}
                        onChange={(e) =>
                          updateRowField(
                            rIdx,
                            'memo_rate_str',
                            e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1')
                          )
                        }
                        onKeyDown={(e) => handleMatrixCellKeyDown(e, 'desktop', rIdx)}
                        placeholder="0.00"
                        className="w-full h-10 px-2 text-[15px] font-mono font-bold text-right tabular-nums text-[#1E40AF] bg-white border border-slate-300 rounded-md mas-focus-ring"
                      />
                    </td>

                    {/* Cost Rate */}
                    <td className="p-1.5 border-r border-[#E2E8F0]">
                      <input
                        data-enter-cell="true"
                        type="text"
                        inputMode="decimal"
                        value={row.purchase_rate_str}
                        onChange={(e) =>
                          updateRowField(
                            rIdx,
                            'purchase_rate_str',
                            e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1')
                          )
                        }
                        onKeyDown={(e) => handleMatrixCellKeyDown(e, 'desktop', rIdx)}
                        placeholder="0.00"
                        className="w-full h-10 px-2 text-[15px] font-mono font-bold text-right tabular-nums text-[#0F172A] bg-white border border-slate-300 rounded-md mas-focus-ring"
                      />
                    </td>

                    {/* Stock Qty */}
                    {trackStock && (
                      <td className="p-1.5 border-r border-[#E2E8F0] bg-[#FFFBEB]/30">
                        <input
                          data-enter-cell="true"
                          type="text"
                          inputMode="decimal"
                          value={row.stock_str}
                          onChange={(e) =>
                            updateRowField(
                              rIdx,
                              'stock_str',
                              e.target.value.replace(/[^0-9.]/g, '').replace(/(\..*)\./g, '$1')
                            )
                          }
                          onKeyDown={(e) => handleMatrixCellKeyDown(e, 'desktop', rIdx)}
                          placeholder="0"
                          className="w-full h-10 px-2 text-[15px] font-mono font-bold text-right tabular-nums text-[#0F172A] bg-white border border-slate-300 rounded-md mas-focus-ring"
                        />
                      </td>
                    )}

                    {/* Visibility Toggle Switch */}
                    <td className="p-1.5 text-center border-r border-[#E2E8F0]">
                      <button
                        type="button"
                        tabIndex={-1}
                        data-enter-skip="true"
                        role="switch"
                        aria-checked={!row.is_hidden}
                        onClick={() => updateRowField(rIdx, 'is_hidden', !row.is_hidden)}
                        className={`min-h-[36px] px-2.5 rounded-[6px] border text-[11px] font-semibold inline-flex items-center justify-center gap-1.5 cursor-pointer transition-colors ${
                          row.is_hidden
                            ? 'bg-slate-100 border-slate-300 text-[#475569] hover:bg-slate-200'
                            : 'bg-emerald-50 border-emerald-200 text-emerald-700 hover:bg-emerald-100'
                        }`}
                        title={row.is_hidden ? 'Hidden from Billing & Pickers — click to show' : 'Visible in Billing & Pickers — click to hide'}
                      >
                        {row.is_hidden ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                        <span>{row.is_hidden ? 'Hidden' : 'Visible'}</span>
                      </button>
                    </td>

                    {/* Delete Row */}
                    <td className="p-1.5 text-center">
                      <button
                        type="button"
                        tabIndex={-1}
                        data-enter-skip="true"
                        onClick={() => removeRow(rIdx)}
                        className="min-h-[44px] min-w-[44px] lg:min-h-[36px] lg:min-w-[36px] inline-flex items-center justify-center text-slate-400 hover:text-[#B91C1C] rounded-lg hover:bg-[#FEF2F2] transition-colors cursor-pointer"
                        title="Remove Variant Row"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </td>
                  </tr>
                ))}
                {itemFilterQuery.trim().length > 0 &&
                  rows.filter((row, rIdx) => {
                    if (!showHiddenTypes && row.is_hidden) return false;
                    if (rIdx === rows.length - 1 && isRowBlankForSubmit(row)) return false;
                    const words = itemFilterQuery.trim().toLowerCase().split(/\s+/).filter(Boolean);
                    const hay = `${row.size} ${row.variant_type} ${row.variant_code} ${row.hsn_code}`.toLowerCase();
                    return words.every((w) => hay.includes(w));
                  }).length === 0 && (
                    <tr>
                      <td colSpan={14} className="py-10 text-center text-[#475569] bg-white">
                        <div className="space-y-2">
                          <p className="font-semibold text-[15px]">No matching items found</p>
                          <p className="text-xs text-slate-400">Press Esc to clear</p>
                          <button
                            type="button"
                            tabIndex={-1}
                            data-enter-skip="true"
                            onClick={() => setItemFilterQuery('')}
                            className="h-9 px-4 rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] text-xs font-semibold text-[#0F172A] cursor-pointer"
                          >
                            Clear Search
                          </button>
                        </div>
                      </td>
                    </tr>
                  )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Sticky Fixed Bottom Action Bar */}
        <div className="sticky bottom-0 z-20 bg-white border-t border-[#E2E8F0] px-4 sm:px-6 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isSaving || isReadOnlyLicense}
              onClick={handleSaveItem}
              title={isReadOnlyLicense ? 'Disabled in Read-Only Support / Restricted Mode' : 'Save Item (Ctrl+S)'}
              className="min-h-[44px] lg:h-[42px] px-5 bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white rounded-[6px] font-semibold text-sm inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Save className="w-4 h-4" />
              <span>{isSaving ? 'Saving...' : 'Save'}</span>
            </button>

            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
              onClick={handleResetToNew}
              className="min-h-[44px] lg:h-[42px] px-4 bg-white hover:bg-[#F1F5F9] border border-[#E2E8F0] text-[#0F172A] rounded-[6px] font-semibold text-sm inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <Plus className="w-4 h-4 text-[#2563EB]" />
              <span>New</span>
            </button>

            {mode === 'EDIT' && initialProduct && onDelete && (
              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                onClick={() => onDelete(initialProduct)}
                className="min-h-[44px] lg:h-[42px] px-4 border border-red-200 bg-[#FEF2F2] text-[#B91C1C] hover:bg-red-100 rounded-[6px] font-semibold text-sm inline-flex items-center gap-1.5 cursor-pointer transition-colors"
              >
                <Trash2 className="w-4 h-4" />
                <span>Delete</span>
              </button>
            )}

            <button
              type="button"
              tabIndex={-1}
              data-enter-skip="true"
              onClick={onClose}
              className="min-h-[44px] lg:h-[42px] px-4 border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] text-[#475569] rounded-[6px] font-semibold text-sm inline-flex items-center gap-1.5 cursor-pointer transition-colors"
            >
              <X className="w-4 h-4" />
              <span>Cancel</span>
            </button>
          </div>

          <span className="text-xs text-[#475569] font-medium">
            {trackStock
              ? 'Stock Tracking Active: Stock column saved per variant.'
              : 'Non-Stock Mode: Stock columns hidden across Item Master and Billing.'}
          </span>
        </div>
      </div>
      <MemoPinModal
        open={pendingDeleteVariantIdx !== null}
        action="delete"
        entityLabel={
          pendingDeleteVariantIdx !== null && rows[pendingDeleteVariantIdx]
            ? `Delete Variant: ${rows[pendingDeleteVariantIdx].variant_type || ''} ${rows[pendingDeleteVariantIdx].size || ''}`.trim()
            : 'Delete Variant'
        }
        storeId={activeStore?.id || ''}
        storedHash={activeStore?.memo_delete_pin_hash ?? null}
        isLegacyDeleteBcrypt={Boolean(activeStore?.is_legacy_delete_bcrypt)}
        onClose={() => setPendingDeleteVariantIdx(null)}
        onVerified={async () => {
          if (pendingDeleteVariantIdx !== null) {
            performRemoveRow(pendingDeleteVariantIdx);
          }
          setPendingDeleteVariantIdx(null);
        }}
      />
    </div>
  );
}
