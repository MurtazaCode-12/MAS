// Product Import Utilities: Sample Template & Smart Parent-Variant Grouping
// Strictly uses decimal.js (toPaise) for financial precision

import * as XLSX from 'xlsx';
import { toPaise, toRupees } from './money';
import { CachedProduct, CachedProductVariant, generateUUID } from './offline-store';
import { ExtractedProductItem } from './universal-document-parser';

export const SAMPLE_TEMPLATE_HEADERS = [
  'Product Name',
  'Base Unit (UOM)',
  'Purchase Rate',
  'Taxable Rate',
  'Memo Rate',
  'Opening Stock',
  'HSN Code',
  'GST Rate %',
  'Type',
  'Size',
  'Variant Taxable Rate',
  'Variant Memo Rate',
  'Variant Stock',
];

export const SAMPLE_TEMPLATE_ROWS = [
  {
    'Product Name': 'Anchor Roma Modular Switch',
    'Base Unit (UOM)': 'PCS',
    'Purchase Rate': 35,
    'Taxable Rate': 45,
    'Memo Rate': 42,
    'Opening Stock': 200,
    'HSN Code': '8536',
    'GST Rate %': 18,
    'Type': 'Matte',
    'Size': '10mm',
    'Variant Taxable Rate': 45,
    'Variant Memo Rate': 42,
    'Variant Stock': 100,
  },
  {
    'Product Name': 'Anchor Roma Modular Switch',
    'Base Unit (UOM)': 'PCS',
    'Purchase Rate': 35,
    'Taxable Rate': 45,
    'Memo Rate': 42,
    'Opening Stock': 200,
    'HSN Code': '8536',
    'GST Rate %': 18,
    'Type': 'Matte',
    'Size': '16mm',
    'Variant Taxable Rate': 48,
    'Variant Memo Rate': 45,
    'Variant Stock': 50,
  },
  {
    'Product Name': 'Anchor Roma Modular Switch',
    'Base Unit (UOM)': 'PCS',
    'Purchase Rate': 35,
    'Taxable Rate': 45,
    'Memo Rate': 42,
    'Opening Stock': 200,
    'HSN Code': '8536',
    'GST Rate %': 18,
    'Type': 'Glossy',
    'Size': '10mm',
    'Variant Taxable Rate': 50,
    'Variant Memo Rate': 47,
    'Variant Stock': 50,
  },
  {
    'Product Name': 'Havells 9W LED Bulb',
    'Base Unit (UOM)': 'PCS',
    'Purchase Rate': 90,
    'Taxable Rate': 120,
    'Memo Rate': 115,
    'Opening Stock': 80,
    'HSN Code': '8539',
    'GST Rate %': 18,
    'Type': '',
    'Size': '',
    'Variant Taxable Rate': '',
    'Variant Memo Rate': '',
    'Variant Stock': '',
  },
];

/**
 * Downloads the sample product import template in .xlsx or .csv format
 */
export function downloadSampleProductTemplate(format: 'xlsx' | 'csv' = 'xlsx') {
  if (typeof window === 'undefined') return;

  const fileName = `MAS_Product_Import_Template_With_Variants.${format}`;

  if (format === 'csv') {
    const csvRows: string[] = [];
    csvRows.push(SAMPLE_TEMPLATE_HEADERS.map((h) => `"${h}"`).join(','));

    for (const row of SAMPLE_TEMPLATE_ROWS) {
      const values = SAMPLE_TEMPLATE_HEADERS.map((h) => {
        const val = (row as any)[h] ?? '';
        return `"${String(val).replace(/"/g, '""')}"`;
      });
      csvRows.push(values.join(','));
    }

    const blob = new Blob([csvRows.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.setAttribute('download', fileName);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  } else {
    const ws = XLSX.utils.json_to_sheet(SAMPLE_TEMPLATE_ROWS, {
      header: SAMPLE_TEMPLATE_HEADERS,
    });

    // Set nice column widths
    ws['!cols'] = [
      { wch: 30 }, // Product Name
      { wch: 16 }, // Base Unit (UOM)
      { wch: 14 }, // Purchase Rate
      { wch: 14 }, // Taxable Rate
      { wch: 14 }, // Memo Rate
      { wch: 14 }, // Opening Stock
      { wch: 12 }, // HSN Code
      { wch: 12 }, // GST Rate %
      { wch: 15 }, // Type
      { wch: 15 }, // Size
      { wch: 20 }, // Variant Taxable Rate
      { wch: 20 }, // Variant Memo Rate
      { wch: 14 }, // Variant Stock
    ];

    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Products');
    XLSX.writeFile(wb, fileName);
  }
}

function cleanText(val: any): string {
  if (val === null || val === undefined) return '';
  return String(val).trim().replace(/^["']|["']$/g, '');
}

function parsePrice(val: any): number {
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  if (!val) return 0;
  const cleaned = String(val).replace(/[₹$€£\s,]/g, '').replace(/[+\/-]+$/, '');
  const n = parseFloat(cleaned);
  return isNaN(n) ? 0 : Math.max(0, n);
}

function matchExisting(
  name: string,
  sku: string,
  existingProducts: CachedProduct[]
): { isExisting: boolean; existingId?: string; oldPriceRupees?: number; oldStock?: number } {
  const normSku = sku.trim().toLowerCase();
  const normName = name.trim().replace(/\s+/g, ' ').toLowerCase();

  const match = existingProducts.find((p) => {
    if (normSku) {
      if ((p.item_code || '').trim().toLowerCase() === normSku) return true;
      if ((p.sku || '').trim().toLowerCase() === normSku) return true;
      if (
        Array.isArray(p.variants) &&
        p.variants.some(
          (v) =>
            (v.variant_code || '').trim().toLowerCase() === normSku ||
            (v.sku || '').trim().toLowerCase() === normSku
        )
      ) {
        return true;
      }
    }
    if (normName && p.name.trim().replace(/\s+/g, ' ').toLowerCase() === normName) return true;
    return false;
  });

  if (match) {
    const activeVariant =
      match.variants?.find((v) => !v.is_hidden && v.is_active !== false && !v.deleted_at) ||
      match.variants?.[0];
    const defaultTier = match.tiers?.find((t) => t.is_default_sales_uom) || match.tiers?.[0];
    const ratePaise =
      match.taxable_rate_paise ??
      activeVariant?.taxable_rate_paise ??
      defaultTier?.taxable_rate_paise ??
      defaultTier?.retail_price_paise;
    return {
      isExisting: true,
      existingId: match.id,
      oldPriceRupees: ratePaise !== undefined ? Number(toRupees(ratePaise)) : undefined,
      oldStock: match.current_stock_base_qty,
    };
  }

  return { isExisting: false };
}

export interface ParseResult {
  items: ExtractedProductItem[];
  warnings: string[];
  totalVariants: number;
}

/**
 * Parses raw 2D row data (from Excel or CSV), auto-maps headers,
 * groups multi-row variants under single parent items, and ensures financial precision.
 */
export function parseProductRowsWithVariants(
  rawRows: any[][],
  existingProducts: CachedProduct[] = []
): ParseResult {
  if (!rawRows || rawRows.length === 0) {
    return { items: [], warnings: ['The file has no data rows.'], totalVariants: 0 };
  }

  // Find header row by scoring key product terms
  let headerRowIdx = -1;
  let maxScore = 0;
  const keywords = ['product', 'item', 'description', 'name', 'sku', 'code', 'type', 'size', 'rate', 'price', 'stock', 'unit'];

  for (let r = 0; r < Math.min(rawRows.length, 15); r++) {
    const row = rawRows[r].map((cell) => String(cell || '').toLowerCase().trim());
    let score = 0;
    keywords.forEach((kw) => {
      if (row.some((cell) => cell.includes(kw))) score++;
    });
    if (score > maxScore) {
      maxScore = score;
      headerRowIdx = r;
    }
  }

  if (headerRowIdx === -1 || maxScore < 2) {
    headerRowIdx = 0;
  }

  const rawHeaders = rawRows[headerRowIdx].map((c) => String(c || '').toLowerCase().trim());

  // Helper to find column matching any keyword
  const findCol = (kwList: string[], excludeKw?: string[]): number => {
    return rawHeaders.findIndex((h) => {
      if (excludeKw && excludeKw.some((ex) => h.includes(ex))) return false;
      return kwList.some((kw) => h.includes(kw));
    });
  };

  // 1. Variant Columns (check with 'variant' qualifier first where applicable)
  const colVariantType = findCol(['variant type', 'item type', 'type', 'finish', 'model']);
  const colVariantSize = findCol(['variant size', 'item size', 'size', 'dimension', 'dimensions']);
  const colVariantTaxable = findCol(['variant taxable rate', 'variant taxable', 'variant rate', 'variant selling', 'variant price', 'variant retail']);
  const colVariantMemo = findCol(['variant memo rate', 'variant memo', 'variant estimate']);
  const colVariantStock = findCol(['variant stock', 'variant qty', 'variant quantity']);

  // 2. Parent Product Columns (excluding variant-specific headers)
  const colName = findCol(
    ['product name', 'item name', 'description', 'product', 'item', 'title', 'particulars'],
    ['variant']
  );
  const colSku = findCol(['item code', 'product code', 'sku', 'part no', 'part_no', 'code'], ['variant']);
  const colUnit = findCol(['base unit (uom)', 'base unit', 'unit', 'uom']);
  const colCost = findCol(['purchase rate', 'purchase price', 'cost price', 'cost', 'buy rate', 'buy price', 'landing']);
  const colPrice = findCol(
    ['taxable rate', 'taxable price', 'selling price', 'retail price', 'taxable', 'retail', 'sales price', 'rate', 'price', 'mrp'],
    ['variant', 'purchase', 'buy', 'cost', 'memo', 'estimate']
  );
  const colMemo = findCol(
    ['memo rate', 'memo price', 'estimate rate', 'kaccha rate', 'memo', 'estimate'],
    ['variant']
  );
  const colStock = findCol(
    ['opening stock', 'opening qty', 'stock qty', 'stock', 'qty', 'quantity', 'balance'],
    ['variant']
  );
  const colHsn = findCol(['hsn code', 'hsn']);
  const colGst = findCol(['gst rate %', 'gst rate', 'gst %', 'tax %', 'gst', 'tax']);

  const parentMap = new Map<string, ExtractedProductItem>();
  const warnings: string[] = [];
  let totalVariants = 0;

  for (let r = headerRowIdx + 1; r < rawRows.length; r++) {
    const row = rawRows[r];
    if (!row || row.every((c) => c === null || c === undefined || String(c).trim() === '')) {
      continue;
    }

    const rawName = colName !== -1 ? row[colName] : row[0];
    const nameStr = cleanText(rawName);

    if (!nameStr) {
      warnings.push(`Row ${r + 1}: Missing Product Name. Row was skipped.`);
      continue;
    }

    const skuStr = colSku !== -1 && row[colSku]
      ? cleanText(row[colSku]).toUpperCase()
      : `${nameStr.replace(/[^A-Za-z0-9]/g, '').slice(0, 7).toUpperCase()}-${Math.floor(100 + Math.random() * 900)}`;

    const unitStr = colUnit !== -1 && row[colUnit] ? cleanText(row[colUnit]).toUpperCase() : 'PCS';
    const costPrice = colCost !== -1 ? parsePrice(row[colCost]) : 0;
    const sellingPrice = colPrice !== -1 ? parsePrice(row[colPrice]) : 0;
    const memoPrice = colMemo !== -1 && row[colMemo] !== '' ? parsePrice(row[colMemo]) : sellingPrice;
    const openingStock = colStock !== -1 ? parsePrice(row[colStock]) : 0;
    const hsnCode = colHsn !== -1 && row[colHsn] ? cleanText(row[colHsn]) : '8536';
    const gstRate = colGst !== -1 && row[colGst] !== '' ? parsePrice(row[colGst]) : 18;

    // Check variant values in this row
    const vType = colVariantType !== -1 ? cleanText(row[colVariantType]) : '';
    const vSize = colVariantSize !== -1 ? cleanText(row[colVariantSize]) : '';
    const hasVariant = Boolean(vType || vSize);

    // Group by lowercased SKU or product name
    const groupKey = (skuStr || nameStr).trim().toLowerCase();

    let parent = parentMap.get(groupKey);

    if (!parent) {
      const existingInfo = matchExisting(nameStr, skuStr, existingProducts);
      const parentId = existingInfo.existingId || generateUUID();

      parent = {
        id: parentId,
        name: nameStr,
        sku: skuStr,
        unit: unitStr,
        costPrice,
        sellingPrice,
        memoPrice,
        gstRate,
        openingStock,
        hsnCode,
        variants: [],
        selected: true,
        isExisting: existingInfo.isExisting,
        existingId: existingInfo.existingId,
        oldPriceRupees: existingInfo.oldPriceRupees,
        oldStock: existingInfo.oldStock,
      };

      parentMap.set(groupKey, parent);
    } else {
      // Inherit parent rates or stock if earlier rows were empty
      if (costPrice > 0 && parent.costPrice === 0) parent.costPrice = costPrice;
      if (sellingPrice > 0 && parent.sellingPrice === 0) parent.sellingPrice = sellingPrice;
      if (memoPrice > 0 && (!parent.memoPrice || parent.memoPrice === 0)) parent.memoPrice = memoPrice;
      if (openingStock > 0 && parent.openingStock === 0) parent.openingStock = openingStock;
    }

    if (hasVariant) {
      // Inherit parent rates if variant-specific rates are omitted
      const vTaxableRate = colVariantTaxable !== -1 && row[colVariantTaxable] !== '' && row[colVariantTaxable] !== undefined
        ? parsePrice(row[colVariantTaxable])
        : parent.sellingPrice;

      const vMemoRate = colVariantMemo !== -1 && row[colVariantMemo] !== '' && row[colVariantMemo] !== undefined
        ? parsePrice(row[colVariantMemo])
        : (parent.memoPrice || parent.sellingPrice);

      const vStock = colVariantStock !== -1 && row[colVariantStock] !== '' && row[colVariantStock] !== undefined
        ? parsePrice(row[colVariantStock])
        : 0;

      const newVariant: CachedProductVariant = {
        id: generateUUID(),
        product_id: parent.id,
        variant_type: vType || 'Standard',
        size: vSize || 'Standard',
        uom: unitStr || 'PCS',
        hsn_code: hsnCode,
        gst_rate: gstRate,
        purchase_rate_paise: toPaise(costPrice),
        taxable_rate_paise: toPaise(vTaxableRate),
        memo_rate_paise: toPaise(vMemoRate),
        current_stock_base_qty: vStock,
        sku: `${parent.sku}-${vType || ''}-${vSize || ''}`.replace(/\s+/g, '-').toUpperCase(),
      };

      parent.variants = parent.variants || [];
      parent.variants.push(newVariant);
      totalVariants++;
    }
  }

  // Adjust parent stock if variants exist and parent opening stock was 0
  const allParents = Array.from(parentMap.values());
  for (const p of allParents) {
    if (p.variants && p.variants.length > 0) {
      const vStockTotal = p.variants.reduce((acc: number, v: CachedProductVariant) => acc + (Number(v.current_stock_base_qty) || 0), 0);
      if (p.openingStock === 0 && vStockTotal > 0) {
        p.openingStock = vStockTotal;
      }
    }
  }

  return {
    items: allParents,
    warnings,
    totalVariants,
  };
}
