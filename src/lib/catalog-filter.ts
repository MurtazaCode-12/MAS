import { formatBillingItemLabel } from './item-display';
import {
  compareNatural,
  normalizeItemSearchText,
  matchesNormalizedItemSearch,
} from './natural-sort';

/**
 * Pure, zero-dependency catalog record builder and A-Z / multi-word search filter helpers.
 * Safe for both browser React components and Node unit tests.
 */

export const LETTER_FILTER_OPTIONS = [
  'ALL',
  '#',
  'A',
  'B',
  'C',
  'D',
  'E',
  'F',
  'G',
  'H',
  'I',
  'J',
  'K',
  'L',
  'M',
  'N',
  'O',
  'P',
  'Q',
  'R',
  'S',
  'T',
  'U',
  'V',
  'W',
  'X',
  'Y',
  'Z',
] as const;

export function getLetterKey(str?: string | null): string {
  const trimmed = (str || '').trim();
  if (!trimmed) return '#';
  const first = trimmed[0].toUpperCase();
  if (first >= 'A' && first <= 'Z') return first;
  return '#';
}

export interface CatalogItemLike {
  id: string;
  product_id?: string;
  size_id?: string | null;
  variant_id?: string | null;
  item_code?: string;
  variant_code?: string;
  name: string;
  category_name?: string;
  product_name: string;
  size_name?: string;
  variant_type?: string;
  sku?: string;
  available_stock: number;
  uom_code: string;
  taxable_rate_paise: number;
  memo_rate_paise: number;
  gst_rate: number;
  hsn_code: string;
  searchKey?: string;
  rawProduct: any;
  rawSize?: any;
  rawVariant?: any;
}

export function buildCatalogEntriesFromProducts<T extends CatalogItemLike = CatalogItemLike>(
  products: any[]
): T[] {
  const records: CatalogItemLike[] = [];

  for (const p of products || []) {
    if (!p || p.is_active === false || Boolean(p.deleted_at)) continue;

    const defaultTier = p.tiers?.find((t: any) => t.is_default_sales_uom) || p.tiers?.[0];
    const baseTaxableRate = Number(
      p.taxable_rate_paise ?? defaultTier?.taxable_rate_paise ?? defaultTier?.wholesale_price_paise ?? defaultTier?.retail_price_paise ?? 0
    );
    const baseMemoRate = Number(
      p.memo_rate_paise ?? defaultTier?.memo_rate_paise ?? defaultTier?.retail_price_paise ?? baseTaxableRate
    );
    const productCode = p.item_code || p.sku || '';

    const rawVariantList =
      p.variants && p.variants.length > 0
        ? p.variants
        : p.sizes && p.sizes.length > 0
        ? p.sizes
        : [];
    const hasAnyVariants = rawVariantList.length > 0;

    if (hasAnyVariants) {
      const visibleVariants = rawVariantList.filter(
        (v: any) => v && v.is_hidden !== true && v.is_active !== false && !v.deleted_at
      );
      for (const v of visibleVariants) {
        const fullName = formatBillingItemLabel(p.name, v.variant_type, v.size);
        const varCode = v.variant_code || v.sku || productCode;
        const hsn = v.hsn_code || p.hsn_code || '';
        const searchKey = normalizeItemSearchText(
          `${fullName} ${p.name} ${v.variant_type || ''} ${v.size || ''} ${productCode} ${varCode} ${hsn} ${p.category_name || ''}`
        );
        records.push({
          id: v.id,
          product_id: p.id,
          size_id: null,
          variant_id: v.id,
          item_code: productCode || undefined,
          variant_code: v.variant_code || v.sku || undefined,
          name: fullName,
          category_name: p.category_name || 'General',
          product_name: p.name,
          size_name: v.size,
          variant_type: v.variant_type,
          sku: varCode,
          available_stock: Number(v.current_stock_base_qty || 0),
          uom_code: v.uom || p.base_uom_code || 'PCS',
          taxable_rate_paise: Number(v.taxable_rate_paise ?? baseTaxableRate),
          memo_rate_paise: Number(v.memo_rate_paise ?? baseMemoRate),
          gst_rate: Number(v.gst_rate ?? p.gst_rate ?? 18),
          hsn_code: hsn,
          searchKey,
          rawProduct: p,
          rawVariant: v,
        });
      }
    } else {
      // LEFT JOIN base-product fallback for products with 0 variants/sizes
      const hsn = p.hsn_code || '';
      const searchKey = `${p.name} ${productCode} ${hsn} ${p.category_name || ''}`.toLowerCase();
      records.push({
        id: p.id,
        product_id: p.id,
        size_id: null,
        variant_id: null,
        item_code: productCode || undefined,
        name: p.name,
        category_name: p.category_name || 'General',
        product_name: p.name,
        sku: productCode,
        available_stock: Number(p.current_stock_base_qty || 0),
        uom_code: p.base_uom_code || 'PCS',
        taxable_rate_paise: baseTaxableRate,
        memo_rate_paise: baseMemoRate,
        gst_rate: Number(p.gst_rate ?? 18),
        hsn_code: hsn,
        searchKey,
        rawProduct: p,
      });
    }
  }

  return (records as T[]).sort((a, b) =>
    a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
  );
}

export interface ParentProductGroup<T extends CatalogItemLike = CatalogItemLike> {
  id: string;
  product_id: string;
  name: string;
  product_name: string;
  item_code: string;
  category_name: string;
  hsn_code: string;
  gst_rate: number;
  uom_code: string;
  total_stock: number;
  taxable_min_paise: number;
  taxable_max_paise: number;
  memo_min_paise: number;
  memo_max_paise: number;
  visibleVariants: T[];
  distinctTypes: string[];
  searchKey: string;
  rawProduct: any;
}

function isCatalogEntryVisible(entry: CatalogItemLike): boolean {
  if (!entry) return false;
  if (entry.rawProduct) {
    if (entry.rawProduct.is_active === false || Boolean(entry.rawProduct.deleted_at)) {
      return false;
    }
  }
  if (entry.rawVariant) {
    if (
      entry.rawVariant.is_hidden === true ||
      entry.rawVariant.is_active === false ||
      Boolean(entry.rawVariant.deleted_at)
    ) {
      return false;
    }
  }
  if (entry.rawSize) {
    if (
      entry.rawSize.is_hidden === true ||
      entry.rawSize.is_active === false ||
      Boolean(entry.rawSize.deleted_at)
    ) {
      return false;
    }
  }
  return true;
}

export function groupCatalogEntriesByParent<T extends CatalogItemLike = CatalogItemLike>(
  entries: T[]
): ParentProductGroup<T>[] {
  const buckets = new Map<string, T[]>();

  for (const entry of entries || []) {
    if (!isCatalogEntryVisible(entry)) continue;
    const productId = entry.product_id || entry.id;
    if (!productId) continue;
    const list = buckets.get(productId);
    if (list) {
      list.push(entry);
    } else {
      buckets.set(productId, [entry]);
    }
  }

  const groups: ParentProductGroup<T>[] = [];
  Array.from(buckets.entries()).forEach(([productId, variantsRaw]) => {
    if (variantsRaw.length === 0) return;

    const visibleVariants = [...variantsRaw].sort((a, b) => {
      const ta = (a.variant_type || 'Standard').trim();
      const tb = (b.variant_type || 'Standard').trim();
      const tCmp = compareNatural(ta, tb);
      if (tCmp !== 0) return tCmp;
      const sa = (a.size_name || 'Standard').trim();
      const sb = (b.size_name || 'Standard').trim();
      const sCmp = compareNatural(sa, sb);
      if (sCmp !== 0) return sCmp;
      return compareNatural(a.variant_code || a.sku || a.name, b.variant_code || b.sku || b.name);
    });

    const first = visibleVariants[0];
    const rawProduct = first.rawProduct || null;
    const productName = (rawProduct?.name || first.product_name || first.name || '').trim();
    const itemCode = (
      rawProduct?.item_code ||
      rawProduct?.sku ||
      first.item_code ||
      first.sku ||
      ''
    ).trim();
    const categoryName = (
      (rawProduct?.category_name || first.category_name || 'General') as string
    ).trim() || 'General';
    const hsnCode = (rawProduct?.hsn_code || first.hsn_code || '').trim();
    const gstRate = Number(rawProduct?.gst_rate ?? first.gst_rate ?? 18);
    const uomCode = (rawProduct?.base_uom_code || first.uom_code || 'PCS').trim() || 'PCS';

    let taxableMin = Number.POSITIVE_INFINITY;
    let taxableMax = Number.NEGATIVE_INFINITY;
    let memoMin = Number.POSITIVE_INFINITY;
    let memoMax = Number.NEGATIVE_INFINITY;
    let totalStock = 0;

    const typeSet = new Set<string>();
    const searchParts: string[] = [productName, itemCode, categoryName, hsnCode];

    for (const v of visibleVariants) {
      const taxRate = Number(v.taxable_rate_paise ?? 0);
      const memoRate = Number(v.memo_rate_paise ?? 0);
      if (taxRate < taxableMin) taxableMin = taxRate;
      if (taxRate > taxableMax) taxableMax = taxRate;
      if (memoRate < memoMin) memoMin = memoRate;
      if (memoRate > memoMax) memoMax = memoRate;
      totalStock += Number(v.available_stock || 0);

      const cleanType = (v.variant_type || '').trim();
      if (cleanType) {
        typeSet.add(cleanType);
      }

      searchParts.push(
        v.name || '',
        v.variant_code || '',
        v.sku || '',
        cleanType,
        v.size_name || '',
        v.hsn_code || ''
      );
    }

    const distinctTypes = Array.from(typeSet).sort((a, b) => compareNatural(a, b));

    groups.push({
      id: productId,
      product_id: productId,
      name: productName,
      product_name: productName,
      item_code: itemCode,
      category_name: categoryName,
      hsn_code: hsnCode,
      gst_rate: gstRate,
      uom_code: uomCode,
      total_stock: totalStock,
      taxable_min_paise: Number.isFinite(taxableMin) ? taxableMin : 0,
      taxable_max_paise: Number.isFinite(taxableMax) ? taxableMax : 0,
      memo_min_paise: Number.isFinite(memoMin) ? memoMin : 0,
      memo_max_paise: Number.isFinite(memoMax) ? memoMax : 0,
      visibleVariants,
      distinctTypes,
      searchKey: normalizeItemSearchText(searchParts.join(' ')),
      rawProduct,
    });
  });

  return groups.sort((a, b) => {
    const cmp = compareNatural(a.product_name, b.product_name);
    if (cmp !== 0) return cmp;
    return compareNatural(a.item_code, b.item_code);
  });
}

export function buildParentCatalogGroupsFromProducts<T extends CatalogItemLike = CatalogItemLike>(
  products: any[]
): ParentProductGroup<T>[] {
  const entries = buildCatalogEntriesFromProducts<T>(products);
  return groupCatalogEntriesByParent<T>(entries);
}

export function filterGroupVariants<T extends CatalogItemLike = CatalogItemLike>(
  variants: T[],
  opts?: { selectedType?: string; searchQuery?: string }
): T[] {
  const selectedType = (opts?.selectedType || 'ALL').trim();
  const q = (opts?.searchQuery || '').trim().toLowerCase();
  const tokens = q ? q.split(/\s+/).filter(Boolean) : [];

  return (variants || []).filter((v) => {
    if (selectedType && selectedType !== 'ALL') {
      const vt = (v.variant_type || '').trim();
      if (vt !== selectedType) return false;
    }
    if (tokens.length > 0) {
      const haystack = `${v.variant_code || ''} ${v.sku || ''} ${v.variant_type || ''} ${v.size_name || ''} ${v.uom_code || ''} ${v.hsn_code || ''} ${v.name || ''}`.toLowerCase();
      for (const tok of tokens) {
        if (!haystack.includes(tok)) return false;
      }
    }
    return true;
  });
}

export function findBestMatchingVariantIndex<T extends CatalogItemLike = CatalogItemLike>(
  variants: T[],
  searchQuery?: string | null
): number {
  const q = (searchQuery || '').trim().toLowerCase();
  if (!q || !variants || variants.length === 0) return 0;

  const tokens = q.split(/\s+/).filter(Boolean);
  let bestIdx = 0;
  let bestScore = 0;

  for (let i = 0; i < variants.length; i++) {
    const v = variants[i];
    const varCode = (v.variant_code || v.sku || '').toLowerCase();
    const sizeStr = (v.size_name || '').toLowerCase();
    const typeStr = (v.variant_type || '').toLowerCase();
    const hsnStr = (v.hsn_code || '').toLowerCase();
    const childOnlyHaystack = `${varCode} ${typeStr} ${sizeStr} ${hsnStr}`.trim();

    let score = 0;
    if (varCode && varCode === q) score += 100;
    else if (varCode && varCode.includes(q)) score += 60;
    if (sizeStr && sizeStr === q) score += 50;
    else if (sizeStr && sizeStr.includes(q)) score += 35;
    if (typeStr && typeStr === q) score += 45;
    else if (typeStr && typeStr.includes(q)) score += 25;

    for (const tok of tokens) {
      if (varCode === tok) score += 35;
      else if (varCode.includes(tok)) score += 20;
      if (sizeStr.includes(tok)) score += 18;
      if (typeStr.includes(tok)) score += 15;
      if (hsnStr.includes(tok)) score += 10;
      if (childOnlyHaystack.includes(tok)) score += 2;
    }

    if (score > bestScore) {
      bestScore = score;
      bestIdx = i;
    }
  }

  return bestIdx;
}

export interface OverlayFilterParams {
  searchQuery?: string;
  activeLetter?: string;
  selectedCategory?: string;
  type?: 'ITEM' | 'CUSTOMER';
}

export function filterCatalogOverlayEntries<
  T extends {
    name: string;
    product_name?: string;
    category_name?: string;
    sku?: string;
    item_code?: string;
    variant_code?: string;
    hsn_code?: string;
    phone?: string;
    searchKey?: string;
  }
>(entries: T[], params: OverlayFilterParams): T[] {
  const {
    searchQuery = '',
    activeLetter = 'ALL',
    selectedCategory = 'ALL',
    type = 'ITEM',
  } = params;

  const trimmedQuery = normalizeItemSearchText(searchQuery);
  // Typing in search automatically overrides any letter filter back to ALL
  const effectiveLetter = trimmedQuery.length > 0 ? 'ALL' : activeLetter || 'ALL';

  const matchedWithScore: Array<{ entry: T; score: number }> = [];
  for (const entry of entries) {
    if (type === 'ITEM' && selectedCategory && selectedCategory !== 'ALL') {
      const cat = (entry.category_name || 'General').trim() || 'General';
      if (cat !== selectedCategory) continue;
    }

    if (effectiveLetter !== 'ALL') {
      const targetName = entry.product_name || entry.name;
      if (getLetterKey(targetName) !== effectiveLetter) continue;
    }

    if (trimmedQuery) {
      const { matched, score } = matchesNormalizedItemSearch(trimmedQuery, [
        entry.product_name || entry.name,
        entry.name,
        entry.item_code,
        entry.variant_code,
        entry.sku,
        entry.hsn_code,
        entry.phone,
        entry.searchKey,
      ]);
      if (!matched) continue;
      matchedWithScore.push({ entry, score });
    } else {
      matchedWithScore.push({ entry, score: 0 });
    }
  }

  if (trimmedQuery) {
    matchedWithScore.sort((a, b) => {
      if (a.score !== b.score) return a.score - b.score;
      return compareNatural(a.entry.product_name || a.entry.name, b.entry.product_name || b.entry.name);
    });
  }

  return matchedWithScore.map((m) => m.entry);
}

/**
 * Computes a centered window [start, end) around `targetIndex` so large catalogs (1,500+ items)
 * render and highlight `lastAddedItemId` even when it is far past the initial 40 items.
 */
export function computeCenteredOverlayWindow(
  totalLength: number,
  targetIndex: number,
  batchSize: number = 60
): { start: number; end: number } {
  if (totalLength <= 0) return { start: 0, end: 0 };
  if (targetIndex < 0 || targetIndex >= totalLength) {
    return { start: 0, end: Math.min(totalLength, batchSize) };
  }
  const before = Math.min(15, Math.floor(batchSize / 4));
  const start = Math.max(0, targetIndex - before);
  const end = Math.min(totalLength, start + batchSize);
  return { start, end };
}
