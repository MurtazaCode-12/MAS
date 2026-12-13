import Decimal from 'decimal.js';
import type { CachedProduct, CachedProductVariant } from './offline-store';
import { toRupees } from './money';

export interface PdfTextItemLike {
  str?: string;
  transform?: number[];
  width?: number;
  height?: number;
}

export interface ExtractedProductItem {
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

/**
 * Clean strings, remove quotes and excessive punctuation
 */
function cleanText(val: any): string {
  if (val === null || val === undefined) return '';
  return String(val).trim().replace(/^["']|["']$/g, '');
}

/**
 * Parse numeric prices, handling currencies, commas, and trailing symbols
 */
function parsePrice(val: any): number {
  if (typeof val === 'number') return isNaN(val) ? 0 : val;
  if (!val) return 0;
  const cleaned = String(val).replace(/[₹$€£\s,]/g, '').replace(/[+\/-]+$/, '');
  const n = parseFloat(cleaned);
  return isNaN(n) ? 0 : Math.max(0, n);
}

/**
 * Match an extracted item against the existing inventory catalog
 */
function matchExisting(
  name: string,
  sku: string,
  existingProducts: CachedProduct[]
): {
  isExisting: boolean;
  existingId?: string;
  oldPriceRupees?: number;
  oldStock?: number;
  existingHsn?: string;
  existingGst?: number;
} {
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
      existingHsn: match.hsn_code,
      existingGst: match.gst_rate,
    };
  }

  return { isExisting: false };
}

/**
 * Reconstructs rows and tab-separated columns from pdfjs-dist text items on a single page.
 * Groups items within +/-3.5pt Y tolerance, sorts top-to-bottom (descending Y) and left-to-right (ascending X),
 * and preserves kerning splits while inserting `\t` at clear column gaps.
 */
export function reconstructPdfPageTextFromItems(items: PdfTextItemLike[]): string {
  const filtered = (items || [])
    .filter((item) => item && typeof item.str === 'string' && item.str.trim().length > 0)
    .map((item) => {
      const transform = Array.isArray(item.transform) ? item.transform : [];
      const x = Number(transform[4] ?? 0);
      const y = Number(transform[5] ?? 0);
      const width = Math.max(0, Number(item.width ?? 0));
      const fontScale = Math.abs(Number(transform[0] ?? 0)) || 10;
      return {
        str: item.str as string,
        x: Number.isFinite(x) ? x : 0,
        y: Number.isFinite(y) ? y : 0,
        width: Number.isFinite(width) ? width : 0,
        fontScale: Number.isFinite(fontScale) && fontScale > 0 ? fontScale : 10,
      };
    });

  if (filtered.length === 0) return '';

  // Deterministic ordering by Y desc then X asc helps cluster skewed baselines accurately
  filtered.sort((a, b) => (b.y !== a.y ? b.y - a.y : a.x - b.x));

  interface RowCluster {
    meanY: number;
    sumY: number;
    items: typeof filtered;
  }

  const rows: RowCluster[] = [];
  const Y_TOLERANCE_PT = 3.5;

  for (const item of filtered) {
    let bestRow: RowCluster | null = null;
    let bestDelta = Infinity;
    for (const row of rows) {
      const delta = Math.abs(item.y - row.meanY);
      if (delta <= Y_TOLERANCE_PT && delta < bestDelta) {
        bestDelta = delta;
        bestRow = row;
      }
    }
    if (bestRow) {
      bestRow.items.push(item);
      bestRow.sumY += item.y;
      bestRow.meanY = bestRow.sumY / bestRow.items.length;
    } else {
      rows.push({
        meanY: item.y,
        sumY: item.y,
        items: [item],
      });
    }
  }

  // Sort rows top-to-bottom (descending Y)
  rows.sort((a, b) => b.meanY - a.meanY);

  const lineStrings: string[] = [];
  for (const row of rows) {
    row.items.sort((a, b) => a.x - b.x);
    let line = row.items[0].str.trim();
    let prev = row.items[0];

    for (let i = 1; i < row.items.length; i++) {
      const next = row.items[i];
      const prevRaw = prev.str;
      const nextText = next.str.trim();
      if (!nextText) {
        prev = next;
        continue;
      }

      const prevEnd = prev.x + (prev.width || 0);
      const gap = next.x - prevEnd;
      const avgCharWidth =
        prev.width > 0
          ? prev.width / Math.max(prevRaw.length, 1)
          : prev.fontScale;

      const columnGapThreshold = Math.max(10, avgCharWidth * 1.8);
      const wordSpaceThreshold = avgCharWidth * 0.25;

      if (gap > columnGapThreshold) {
        line += '\t' + nextText;
      } else if (gap > wordSpaceThreshold || /\s$/.test(prevRaw) || /^\s/.test(next.str)) {
        line += ' ' + nextText;
      } else {
        // Tight kerning split inside a single token/word
        line += nextText;
      }

      prev = next;
    }

    if (line.trim()) {
      lineStrings.push(line.trim());
    }
  }

  return lineStrings.join('\n');
}

export interface OcrWordLike {
  text?: string;
  bbox?: { x0?: number; y0?: number; x1?: number; y1?: number };
}

export interface OcrPageLike {
  text?: string | null;
  blocks?: Array<{
    paragraphs?: Array<{
      lines?: Array<{
        text?: string;
        words?: OcrWordLike[];
      }>;
    }>;
  }> | null;
}

/**
 * Reconstructs rows and tab-separated columns from Tesseract OCR word bounding boxes
 * (`y0=0` top-down coordinates), keeping horizontal table columns intact.
 */
export function reconstructOcrPageText(pageData: OcrPageLike | null | undefined): string {
  if (!pageData) return '';

  const words: Array<{
    str: string;
    x0: number;
    x1: number;
    midY: number;
    height: number;
  }> = [];

  for (const block of pageData.blocks || []) {
    for (const para of block?.paragraphs || []) {
      for (const line of para?.lines || []) {
        for (const w of line?.words || []) {
          const str = (w?.text || '').trim();
          if (!str) continue;
          const x0 = Number(w?.bbox?.x0 ?? 0);
          const y0 = Number(w?.bbox?.y0 ?? 0);
          const x1 = Number(w?.bbox?.x1 ?? x0 + str.length * 8);
          const y1 = Number(w?.bbox?.y1 ?? y0 + 12);
          const height = Math.max(8, Math.abs(y1 - y0));
          words.push({
            str,
            x0,
            x1: Math.max(x0, x1),
            midY: (y0 + y1) / 2,
            height,
          });
        }
      }
    }
  }

  if (words.length === 0) {
    return (pageData.text || '').trim();
  }

  // Top-to-bottom (`midY` ascending), left-to-right (`x0` ascending)
  words.sort((a, b) => (a.midY !== b.midY ? a.midY - b.midY : a.x0 - b.x0));

  interface OcrRowCluster {
    meanY: number;
    sumY: number;
    avgHeight: number;
    words: typeof words;
  }

  const rows: OcrRowCluster[] = [];
  for (const w of words) {
    let bestRow: OcrRowCluster | null = null;
    let bestDelta = Infinity;
    for (const row of rows) {
      const tolerance = Math.max(6, Math.max(row.avgHeight, w.height) * 0.55);
      const delta = Math.abs(w.midY - row.meanY);
      if (delta <= tolerance && delta < bestDelta) {
        bestDelta = delta;
        bestRow = row;
      }
    }
    if (bestRow) {
      bestRow.words.push(w);
      bestRow.sumY += w.midY;
      bestRow.meanY = bestRow.sumY / bestRow.words.length;
      bestRow.avgHeight = (bestRow.avgHeight + w.height) / 2;
    } else {
      rows.push({
        meanY: w.midY,
        sumY: w.midY,
        avgHeight: w.height,
        words: [w],
      });
    }
  }

  rows.sort((a, b) => a.meanY - b.meanY);

  const lines: string[] = [];
  for (const row of rows) {
    row.words.sort((a, b) => a.x0 - b.x0);
    let line = row.words[0].str;
    let prev = row.words[0];

    for (let i = 1; i < row.words.length; i++) {
      const next = row.words[i];
      const gap = next.x0 - prev.x1;
      const prevWidth = Math.max(prev.height * 0.5, prev.x1 - prev.x0);
      const avgCharWidth = Math.max(4, prevWidth / Math.max(prev.str.length, 1));
      const columnGapThreshold = Math.max(14, avgCharWidth * 1.9);

      if (gap > columnGapThreshold) {
        line += '\t' + next.str;
      } else {
        line += ' ' + next.str;
      }
      prev = next;
    }

    if (line.trim()) {
      lines.push(line.trim());
    }
  }

  return lines.join('\n');
}

const KNOWN_UOMS = new Set([
  'PCS',
  'PC',
  'BOX',
  'KG',
  'KGS',
  'MTR',
  'MTRS',
  'COIL',
  'NOS',
  'NO',
  'SET',
  'SETS',
  'LTR',
  'LTRS',
  'PKT',
  'BAG',
  'ROLL',
  'CTN',
  'DOZ',
  'PAIR',
  'EA',
  'UNIT',
]);

function normalizeUomToken(token: string): string | null {
  const up = token.trim().toUpperCase().replace(/[^A-Z]/g, '');
  if (!KNOWN_UOMS.has(up)) return null;
  if (up === 'PC' || up === 'NO') return 'PCS';
  if (up === 'KGS') return 'KG';
  if (up === 'MTRS') return 'MTR';
  if (up === 'SETS') return 'SET';
  if (up === 'LTRS') return 'LTR';
  return up;
}

function isPureHsnToken(token: string, rawCols: string[], idx: number): boolean {
  const clean = token.trim();
  if (!/^\d{4}(\d{2})?(\d{2})?$/.test(clean)) return false;
  const hasDecimalCols = rawCols.some((c, ci) => ci > idx && /^\d+\.\d{1,2}$/.test(c.replace(/[₹,\s]/g, '')));
  const hasUnitCols = rawCols.some((c, ci) => ci > idx && Boolean(normalizeUomToken(c)));
  return hasDecimalCols || hasUnitCols;
}

function isSkippableDocumentLine(lower: string): boolean {
  return (
    lower.startsWith('tax invoice') ||
    lower.startsWith('estimate memo') ||
    lower.startsWith('invoice no') ||
    lower.startsWith('bill no') ||
    lower.startsWith('quotation no') ||
    lower.includes('price list') ||
    lower.includes('estrate') ||
    lower.startsWith('terms & conditions') ||
    lower.startsWith('bank details') ||
    lower.startsWith('authorized sign') ||
    lower.startsWith('total amount') ||
    lower.startsWith('grand total') ||
    lower.startsWith('sub total') ||
    lower.startsWith('subtotal') ||
    lower.startsWith('cgst') ||
    lower.startsWith('sgst') ||
    lower.startsWith('igst') ||
    lower.startsWith('round off') ||
    lower.startsWith('gstin:') ||
    lower.startsWith('e&oe') ||
    /^page\s+\d+(\s+of\s+\d+)?$/.test(lower)
  );
}

function isSingleItemTableHeader(cols: string[]): boolean {
  if (cols.length < 2) return false;
  const joined = cols.map((c) => c.toLowerCase().trim());
  const itemKw = ['product', 'item', 'description', 'particulars', 'name', 'material', 'goods'];
  const metricKw = ['rate', 'price', 'mrp', 'amount', 'qty', 'quantity', 'stock', 'hsn', 'unit', 'uom', 'gst'];
  const nameColMatches = joined.filter((c) => itemKw.some((k) => c.includes(k))).length;
  const metricColMatches = joined.filter((c) => metricKw.some((k) => c.includes(k))).length;
  if (nameColMatches >= 2) return false;
  return nameColMatches === 1 && metricColMatches >= 1;
}

/**
 * Intelligent line-by-line document & catalog text parser.
 * Handles:
 * 1. Headered tabular PDF / TSV exports (Name, HSN, Qty, Unit, Rate, GST %)
 * 2. Distributor rate quotation syntax (Item @ Rate ... SKU)
 * 3. Repeated multi-column price lists (e.g. Size | Rate | Size | Rate)
 * 4. Headerless tabular / delimited lines (CSV, TSV, pipe, multi-space)
 */
export function parseDocumentText(
  rawText: string,
  existingProducts: CachedProduct[] = []
): ExtractedProductItem[] {
  if (!rawText || !rawText.trim()) return [];

  const lines = rawText.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const items: ExtractedProductItem[] = [];
  let currentCategory = '';

  let activeColMap: {
    hasHeader: boolean;
    colName: number;
    colSku: number;
    colHsn: number;
    colUnit: number;
    colQty: number;
    colCost: number;
    colRate: number;
    colMemo: number;
    colGst: number;
  } | null = null;

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    if (line.length < 2) continue;

    const lower = line.toLowerCase();

    if (isSkippableDocumentLine(lower)) {
      if (lower.startsWith('grand total') || lower.startsWith('total amount') || lower.startsWith('bank details')) {
        activeColMap = null;
      }
      continue;
    }

    const tabOrMultiSpaceCols = line.split(/\t+|\s{2,}/).map((c) => c.trim()).filter(Boolean);

    if (isSingleItemTableHeader(tabOrMultiSpaceCols)) {
      const headers = tabOrMultiSpaceCols.map((h) => h.toLowerCase());
      const findIdx = (kws: string[], exclude: string[] = []): number =>
        headers.findIndex(
          (h) => !exclude.some((ex) => h.includes(ex)) && kws.some((k) => h.includes(k))
        );

      const colName = findIdx(['product name', 'item name', 'description', 'particulars', 'product', 'item', 'name', 'material', 'goods']);
      const colSku = findIdx(['item code', 'product code', 'sku', 'part no', 'code'], ['hsn']);
      const colHsn = findIdx(['hsn', 'sac']);
      const colUnit = findIdx(['unit', 'uom']);
      const colQty = findIdx(['opening stock', 'stock', 'qty', 'quantity']);
      const colCost = findIdx(['purchase', 'cost', 'buy', 'landing']);
      const colMemo = findIdx(['memo', 'estimate']);
      const colRate = findIdx(['taxable rate', 'selling price', 'unit rate', 'rate', 'price', 'mrp'], ['purchase', 'cost', 'buy', 'memo', 'estimate', 'gst', 'tax']);
      const colGst = findIdx(['gst', 'tax %', 'tax rate']);

      if (colName !== -1 && (colRate !== -1 || colCost !== -1 || colMemo !== -1)) {
        activeColMap = {
          hasHeader: true,
          colName,
          colSku,
          colHsn,
          colUnit,
          colQty,
          colCost,
          colRate: colRate !== -1 ? colRate : colMemo !== -1 ? colMemo : colCost,
          colMemo,
          colGst,
        };
        continue;
      }
    }

    if (activeColMap && tabOrMultiSpaceCols.length >= 2) {
      const cols = tabOrMultiSpaceCols;
      const rawName = cleanText(cols[activeColMap.colName] || '');
      const rawSku = activeColMap.colSku !== -1 ? cleanText(cols[activeColMap.colSku] || '') : '';
      const rawHsn = activeColMap.colHsn !== -1 ? cleanText(cols[activeColMap.colHsn] || '') : '';
      const rawUnit = activeColMap.colUnit !== -1 ? cleanText(cols[activeColMap.colUnit] || '') : '';
      const rawQty = activeColMap.colQty !== -1 ? parsePrice(cols[activeColMap.colQty]) : 1;
      const rawRate = activeColMap.colRate !== -1 ? parsePrice(cols[activeColMap.colRate]) : 0;
      const rawCost = activeColMap.colCost !== -1 ? parsePrice(cols[activeColMap.colCost]) : 0;
      const rawMemo = activeColMap.colMemo !== -1 ? parsePrice(cols[activeColMap.colMemo]) : 0;
      let rawGst = 18;
      if (activeColMap.colGst !== -1 && cols[activeColMap.colGst]) {
        const gNum = parseInt(String(cols[activeColMap.colGst]).replace(/[^0-9]/g, ''), 10);
        if ([0, 5, 12, 18, 28].includes(gNum)) rawGst = gNum;
      }

      if (rawName && !/^\d+$/.test(rawName) && (rawRate > 0 || rawMemo > 0 || rawCost > 0)) {
        const effectiveRate = rawRate > 0 ? rawRate : rawMemo > 0 ? rawMemo : rawCost;
        const effectiveMemo = rawMemo > 0 ? rawMemo : effectiveRate;
        const effectiveCost =
          rawCost > 0
            ? rawCost
            : new Decimal(effectiveRate).mul(0.85).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
        const existingInfo = matchExisting(rawName, rawSku, existingProducts);
        const cleanSku =
          rawSku.toUpperCase() ||
          `${rawName.replace(/[^A-Za-z0-9]/g, '').slice(0, 7).toUpperCase()}-${100 + (idx % 900)}`;

        items.push({
          id: `ext-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
          name: rawName,
          sku: cleanSku,
          unit: normalizeUomToken(rawUnit) || 'PCS',
          costPrice: effectiveCost,
          sellingPrice: effectiveRate,
          memoPrice: effectiveMemo,
          gstRate: rawGst,
          openingStock: rawQty > 0 ? rawQty : 1,
          hsnCode: /^\d{4,8}$/.test(rawHsn) ? rawHsn : existingInfo.existingHsn || '8536',
          selected: true,
          ...existingInfo,
        });
        continue;
      }
    }

    // Category / Section Header
    const hasNumbers = /\d+(?:\.\d+)?/.test(line);
    const isExplicitHeader =
      (line.startsWith('*') && line.endsWith('*')) ||
      line.startsWith('👉') ||
      line.startsWith('###') ||
      (line.endsWith(':') && line.length < 40 && !line.includes('@'));

    if (isExplicitHeader || (!hasNumbers && line.length < 40 && !line.includes('\t'))) {
      currentCategory = line.replace(/[*👉#:]/g, '').trim();
      activeColMap = null;
      continue;
    }

    let parsed: {
      name: string;
      sku?: string;
      unit?: string;
      price: number;
      qty?: number;
      gst?: number;
      hsn?: string;
    } | null = null;

    // PATTERN 1: Quotation / Distributor format: [Description] @ [Rate] ... [SKU]
    const quoteMatch = line.match(/(.+?)\s*@\s*([0-9,.]+)\+?\s*(?:\.{1,10}\s*([A-Za-z0-9_-]+))?/);
    if (quoteMatch) {
      const namePart = quoteMatch[1].replace(/^[⚪•\-\*\d\.\s]+/, '').trim();
      const price = parsePrice(quoteMatch[2]);
      const sku = quoteMatch[3]?.trim();
      if (namePart.length >= 2 && price > 0) {
        parsed = {
          name: currentCategory ? `${currentCategory} - ${namePart}` : namePart,
          sku: sku || undefined,
          unit: 'PCS',
          price,
          qty: 50,
          gst: 18,
        };
      }
    }

    // PATTERN 1.5: Repeated multi-column Product-Rate pairs on the same row (e.g. "11\" \t 44.00 \t 13\" \t 46.00")
    if (!parsed && tabOrMultiSpaceCols.length >= 4 && tabOrMultiSpaceCols.length % 2 === 0) {
      const hasInvoiceHints = tabOrMultiSpaceCols.some(
        (c, ci) => Boolean(normalizeUomToken(c)) || /%$/.test(c) || isPureHsnToken(c, tabOrMultiSpaceCols, ci)
      );
      if (!hasInvoiceHints) {
        const linePairs: Array<{ name: string; price: number }> = [];
        let allPairsValid = true;
        for (let k = 0; k < tabOrMultiSpaceCols.length; k += 2) {
          const nameCand = tabOrMultiSpaceCols[k];
          const rateClean = tabOrMultiSpaceCols[k + 1].replace(/[,₹\s]/g, '');
          const rate = /^\d+(?:\.\d+)?$/.test(rateClean) ? parseFloat(rateClean) : NaN;
          if (!nameCand || /^\d+(?:\.\d+)?$/.test(nameCand) || isNaN(rate) || rate <= 0) {
            allPairsValid = false;
            break;
          }
          linePairs.push({
            name: currentCategory ? `${currentCategory} - ${nameCand}` : nameCand,
            price: rate,
          });
        }

        if (allPairsValid && linePairs.length >= 2) {
          for (const p of linePairs) {
            const cleanName = cleanText(p.name);
            const cleanSku = `${cleanName.replace(/[^A-Za-z0-9]/g, '').slice(0, 7).toUpperCase()}-${100 + (items.length % 900)}`;
            const existingInfo = matchExisting(cleanName, cleanSku, existingProducts);
            items.push({
              id: `ext-${Date.now()}-${items.length}-${Math.random().toString(36).slice(2, 6)}`,
              name: cleanName,
              sku: cleanSku,
              unit: 'PCS',
              costPrice: new Decimal(p.price || 0).mul(0.85).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
              sellingPrice: p.price,
              memoPrice: p.price,
              gstRate: existingInfo.existingGst ?? 18,
              openingStock: 50,
              hsnCode: existingInfo.existingHsn || '8536',
              selected: true,
              ...existingInfo,
            });
          }
          continue;
        }
      }
    }

    // PATTERN 2: Single-row tabular / delimited lines (tab, multi-space, comma, semicolon, pipe)
    const rowCols =
      tabOrMultiSpaceCols.length >= 2
        ? tabOrMultiSpaceCols
        : line.split(/[,;\t|]+/).map((p) => p.trim()).filter(Boolean);

    if (!parsed && rowCols.length >= 2) {
      let nameIdx = 0;
      if (/^\d{1,3}\.?$/.test(rowCols[0]) && rowCols.length >= 3 && isNaN(Number(rowCols[1].replace(/[^0-9.]/g, '')) || NaN)) {
        nameIdx = 1;
      }

      const nameCandidate = rowCols[nameIdx];
      let price = 0;
      let qty = 1;
      let unit = 'PCS';
      let gst = 18;
      let sku = '';
      let hsn = '';
      const numericCandidates: number[] = [];

      for (let i = nameIdx + 1; i < rowCols.length; i++) {
        const col = rowCols[i];
        const maybeUom = normalizeUomToken(col);
        if (maybeUom) {
          unit = maybeUom;
        } else if (/^(\d{1,2})%$/.test(col.trim())) {
          const g = parseInt(col.replace(/[^0-9]/g, ''), 10);
          if ([0, 5, 12, 18, 28].includes(g)) gst = g;
        } else if (!hsn && isPureHsnToken(col, rowCols, i)) {
          hsn = col.trim();
        } else if (/^[A-Za-z][A-Za-z0-9_-]{2,19}$/.test(col.trim()) && !normalizeUomToken(col)) {
          sku = col.trim().toUpperCase();
        } else {
          const num = parsePrice(col);
          if (num > 0) {
            numericCandidates.push(num);
          }
        }
      }

      if (numericCandidates.length === 1) {
        price = numericCandidates[0];
      } else if (numericCandidates.length === 2) {
        const [a, b] = numericCandidates;
        if (Number.isInteger(a) && a <= 1000 && b > 0 && rowCols.some((c) => Boolean(normalizeUomToken(c)))) {
          qty = a;
          price = b;
        } else {
          price = a;
          qty = b <= 10000 ? b : 1;
        }
      } else if (numericCandidates.length >= 3) {
        const [a, b, c] = numericCandidates;
        if (a > 0 && b > 0 && Math.abs(a * b - c) <= Math.max(1, c * 0.02)) {
          qty = a;
          price = b;
        } else {
          price = b;
          qty = Number.isInteger(a) && a <= 10000 ? a : 1;
        }
      }

      if (nameCandidate && nameCandidate.length >= 2 && !/^\d+$/.test(nameCandidate) && price > 0) {
        parsed = {
          name: currentCategory ? `${currentCategory} - ${nameCandidate}` : nameCandidate,
          sku: sku || undefined,
          unit,
          price,
          qty,
          gst,
          hsn: hsn || undefined,
        };
      }
    }

    // PATTERN 3: Single-space OCR / quotation line ending in Rate (e.g. "1 Anchor Roma Switch 45.00" or "Bracket 15 Inch Rs. 59")
    if (
      !parsed &&
      !/\d{2,4}[-/]\d{2}[-/]\d{2,4}/.test(line) &&
      !/\b(?:GSTIN|INVOICE|BILL|TOTAL|SUBTOTAL|MOBILE|PHONE|PIN|PAGE)\b/i.test(line)
    ) {
      const singleSpaceMatch = line.match(
        /^(?:\d{1,3}[.)]?\s+)?(.+?)\s+(?:Rs\.?|INR|₹)?\s*(\d{1,6}(?:,\d{3})*(?:\.\d{1,2})?)\s*(?:\/-)?$/i
      );
      if (singleSpaceMatch) {
        let nameCand = singleSpaceMatch[1].trim();
        const priceVal = parsePrice(singleSpaceMatch[2]);
        let unit = 'PCS';
        let qty = 1;
        const unitQtyMatch = nameCand.match(/\s+(\d{1,5})\s+(PCS|PC|BOX|KG|KGS|MTR|NO|NOS|SET|PKT|ROLL|LTR)$/i);
        if (unitQtyMatch) {
          qty = Math.max(1, parseFloat(unitQtyMatch[1]) || 1);
          unit = normalizeUomToken(unitQtyMatch[2]) || 'PCS';
          nameCand = nameCand.slice(0, unitQtyMatch.index).trim();
        }
        if (
          nameCand.length >= 3 &&
          /[A-Za-z]/.test(nameCand) &&
          !/^\d+$/.test(nameCand) &&
          priceVal > 0 &&
          priceVal < 1000000
        ) {
          parsed = {
            name: currentCategory ? `${currentCategory} - ${nameCand}` : nameCand,
            unit,
            price: priceVal,
            qty,
            gst: 18,
          };
        }
      }
    }

    if (parsed) {
      const cleanName = cleanText(parsed.name);
      const cleanSku = parsed.sku
        ? cleanText(parsed.sku).toUpperCase()
        : `${cleanName.replace(/[^A-Za-z0-9]/g, '').slice(0, 7).toUpperCase()}-${100 + (idx % 900)}`;

      const existingInfo = matchExisting(cleanName, cleanSku, existingProducts);

      items.push({
        id: `ext-${Date.now()}-${idx}-${Math.random().toString(36).slice(2, 6)}`,
        name: cleanName,
        sku: cleanSku,
        unit: parsed.unit || 'PCS',
        costPrice: new Decimal(parsed.price || 0).mul(0.85).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber(),
        sellingPrice: parsed.price,
        memoPrice: parsed.price,
        gstRate: parsed.gst ?? existingInfo.existingGst ?? 18,
        openingStock: parsed.qty || 1,
        hsnCode: parsed.hsn || existingInfo.existingHsn || '8536',
        selected: true,
        ...existingInfo,
      });
    }
  }

  return items;
}

function extractPdfStreamTextOperators(decoded: string): string[] {
  const results: string[] = [];

  const decodeHexText = (hex: string): string => {
    const clean = hex.replace(/[^0-9A-Fa-f]/g, '');
    if (clean.length < 2) return '';
    // UTF-16BE BOM or 4-byte Identity/UCS2 style hex
    if (clean.startsWith('FEFF') && clean.length >= 8) {
      let out = '';
      for (let i = 4; i + 3 < clean.length; i += 4) {
        const code = parseInt(clean.slice(i, i + 4), 16);
        if (code >= 32 && code < 65534) out += String.fromCharCode(code);
      }
      return out.trim();
    }
    if (clean.length % 2 === 0 && clean.length <= 160) {
      let ascii = '';
      let printable = 0;
      for (let i = 0; i < clean.length; i += 2) {
        const byte = parseInt(clean.slice(i, i + 2), 16);
        if (byte >= 32 && byte <= 126) {
          ascii += String.fromCharCode(byte);
          printable++;
        } else if (byte === 0) {
          // Ignore high zero byte in UTF-16BE
        } else {
          return '';
        }
      }
      if (printable >= 2) return ascii.trim();
    }
    return '';
  };

  const lines = decoded.split(/\b(?:Td|TD|T\*|Tm|ET)\b/);
  for (const chunk of lines) {
    const parts: string[] = [];
    const litRegex = /\(([^()]*(?:\\.[^()]*)*)\)\s*(?:Tj|'|")/g;
    let m: RegExpExecArray | null;
    while ((m = litRegex.exec(chunk)) !== null) {
      const cleaned = m[1].replace(/\\([()\\])/g, '$1').trim();
      if (cleaned) parts.push(cleaned);
    }

    const arrRegex = /\[([^\]]+)\]\s*TJ/g;
    while ((m = arrRegex.exec(chunk)) !== null) {
      const subLit = m[1].match(/\(([^()]*(?:\\.[^()]*)*)\)/g);
      if (subLit) {
        const joined = subLit
          .map((s) => s.slice(1, -1).replace(/\\([()\\])/g, '$1'))
          .join('');
        if (joined.trim()) parts.push(joined.trim());
      } else {
        const subHex = m[1].match(/<([0-9A-Fa-f\s]+)>/g);
        if (subHex) {
          const joined = subHex.map((s) => decodeHexText(s)).join('');
          if (joined.trim()) parts.push(joined.trim());
        }
      }
    }

    const hexRegex = /<([0-9A-Fa-f\s]{4,})>\s*Tj/g;
    while ((m = hexRegex.exec(chunk)) !== null) {
      const text = decodeHexText(m[1]);
      if (text) parts.push(text);
    }

    const joinedLine = parts.join('\t').trim();
    if (joinedLine.length > 1) {
      results.push(joinedLine);
    }
  }
  return results;
}

async function runOcrOnPdfPages(
  doc: any,
  onProgress?: (msg: string) => void
): Promise<string> {
  if (typeof document === 'undefined' || !doc || !doc.numPages) return '';

  onProgress?.(
    `Scanned PDF detected (${doc.numPages} page${doc.numPages > 1 ? 's' : ''}) — starting OCR text recognition...`
  );

  const { createWorker } = await import('tesseract.js');
  const worker = await createWorker('eng', 1, {
    logger: (info) => {
      if (info?.status === 'recognizing text' && typeof info.progress === 'number') {
        const pct = Math.round(info.progress * 100);
        onProgress?.(`Running OCR text scan (${pct}%)...`);
      }
    },
  });

  const pageOcrTexts: string[] = [];
  try {
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      onProgress?.(`OCR scanning page ${pageNum} of ${doc.numPages}...`);
      const page = await doc.getPage(pageNum);
      const baseViewport = page.getViewport({ scale: 1 });
      const maxDim = Math.max(baseViewport.width || 800, baseViewport.height || 1000);
      const scale = Math.min(2.5, Math.max(1.5, 2200 / maxDim));
      const viewport = page.getViewport({ scale });

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(viewport.width));
      canvas.height = Math.max(1, Math.floor(viewport.height));
      const ctx = canvas.getContext('2d');
      if (!ctx) continue;

      // White background prevents transparent image PDFs from turning black during OCR
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, canvas.width, canvas.height);

      await page.render({
        canvas,
        canvasContext: ctx,
        viewport,
      }).promise;

      const res = await worker.recognize(canvas, undefined, { blocks: true, text: true });
      const reconstructed = reconstructOcrPageText(res?.data as OcrPageLike);
      if (reconstructed.trim()) {
        pageOcrTexts.push(reconstructed.trim());
      }

      // Free canvas memory immediately after each page
      canvas.width = 0;
      canvas.height = 0;
    }
  } finally {
    await worker.terminate().catch(() => undefined);
  }

  return pageOcrTexts.join('\n');
}

/**
 * Extract raw text from a PDF ArrayBuffer.
 * Works seamlessly across Web (Vercel/Cloudflare), Tauri Desktop, and Node.
 * Tier 1: pdfjs-dist legacy build (Web Worker -> auto fallback to bundled in-process worker)
 * Tier 1.5: Automatic client-side OCR (tesseract.js) when PDF opens cleanly with 0 text layer (scanned image PDF)
 * Tier 2: pdf-parse fallback (Node SSR/CLI only so browser bundles never ship duplicate PDF workers)
 * Tier 3: Native DecompressionStream('deflate') with UTF-16BE / hex / literal PDF operator extraction
 * Tier 4: Raw PDF text-operator scan
 */
export async function extractPdfText(
  buffer: ArrayBuffer,
  opts?: { onProgress?: (status: string) => void }
): Promise<string> {
  if (!buffer || buffer.byteLength === 0) {
    throw new Error('PDF file is 0 bytes (empty file).');
  }

  let openedDoc: any = null;
  let pdfjsFailureReason = '';
  let ocrFailureReason = '';

  // Tier 1: pdfjs-dist legacy build (external legacy worker -> bundled in-process worker fallback)
  try {
    const pdfjsLib: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const origin =
      typeof window !== 'undefined' && window.location?.origin ? window.location.origin : '';

    if (typeof window !== 'undefined' && pdfjsLib.GlobalWorkerOptions) {
      try {
        pdfjsLib.GlobalWorkerOptions.workerSrc = origin
          ? `${origin}/pdf.worker.min.mjs`
          : '/pdf.worker.min.mjs';
      } catch {}
    }

    const commonDocOpts = {
      cMapUrl: origin ? `${origin}/pdfjs/cmaps/` : '/pdfjs/cmaps/',
      cMapPacked: true,
      standardFontDataUrl: origin
        ? `${origin}/pdfjs/standard_fonts/`
        : '/pdfjs/standard_fonts/',
      useSystemFonts: true,
      disableFontFace: true,
      isEvalSupported: false,
      verbosity: 0,
    };

    try {
      const loadingTask = pdfjsLib.getDocument({
        data: new Uint8Array(buffer.slice(0)),
        ...commonDocOpts,
      });
      openedDoc = await loadingTask.promise;
    } catch (workerErr: any) {
      if (workerErr?.name === 'PasswordException') {
        throw workerErr;
      }
      // Retry using bundled legacy worker directly in-process (CSP / offline / origin safe)
      try {
        // @ts-expect-error pdfjs-dist does not publish TypeScript declarations for pdf.worker.mjs
        const legacyWorker: any = await import('pdfjs-dist/legacy/build/pdf.worker.mjs');
        if (legacyWorker?.WorkerMessageHandler) {
          (globalThis as any).pdfjsWorker = legacyWorker;
        }
        const retryTask = pdfjsLib.getDocument({
          data: new Uint8Array(buffer.slice(0)),
          ...commonDocOpts,
        });
        openedDoc = await retryTask.promise;
      } catch (inProcessErr: any) {
        if (inProcessErr?.name === 'PasswordException') {
          throw inProcessErr;
        }
        throw inProcessErr || workerErr;
      }
    }

    if (openedDoc) {
      const pageTexts: string[] = [];
      for (let pageNum = 1; pageNum <= openedDoc.numPages; pageNum++) {
        opts?.onProgress?.(`Reading PDF text page ${pageNum} of ${openedDoc.numPages}...`);
        const page = await openedDoc.getPage(pageNum);
        const content = await page.getTextContent();
        const reconstructed = reconstructPdfPageTextFromItems(
          (content?.items || []) as PdfTextItemLike[]
        );
        if (reconstructed) {
          pageTexts.push(reconstructed);
        }
      }

      const fullText = pageTexts.join('\n');
      if (fullText.trim().length > 0) {
        return fullText;
      }

      // Tier 1.5: PDF opened cleanly but has 0 text layer -> Scanned Image PDF! Run Client OCR.
      if (openedDoc.numPages > 0 && typeof document !== 'undefined') {
        try {
          const ocrText = await runOcrOnPdfPages(openedDoc, opts?.onProgress);
          if (ocrText.trim().length > 0) {
            return ocrText;
          }
          ocrFailureReason =
            'OCR scanned the PDF pages but could not detect readable item text. Try pasting the text or uploading an Excel/CSV file.';
        } catch (ocrErr: any) {
          console.warn('Scanned PDF OCR failed:', ocrErr);
          ocrFailureReason =
            ocrErr?.message ||
            'Could not initialize offline OCR model. Check internet connection for first-time OCR download or paste text manually.';
        }
      }
    }
  } catch (pdfjsErr: any) {
    if (pdfjsErr?.name === 'PasswordException') {
      throw new Error(
        'This PDF is password-protected. Please remove the password protection or export an unlocked PDF and upload again.'
      );
    }
    pdfjsFailureReason = pdfjsErr?.message || String(pdfjsErr || '');
    console.warn('pdfjs-dist extraction failed, trying fallbacks:', pdfjsErr);
  }

  // Tier 2: pdf-parse fallback (Node / server environments only)
  if (typeof window === 'undefined') {
    try {
      const pdfModule: any = await import('pdf-parse');
      const PDFParse =
        pdfModule.PDFParse || pdfModule.default?.PDFParse || pdfModule.default || pdfModule;
      const parser = new PDFParse({ data: new Uint8Array(buffer.slice(0)) });
      if (typeof parser.load === 'function') {
        await parser.load();
      }
      const result = typeof parser.getText === 'function' ? await parser.getText() : await parser;
      const text = result?.text || (typeof result === 'string' ? result : '');
      if (text.trim().length > 0) {
        return text;
      }
    } catch (err: any) {
      console.warn('PDFParse failed, falling back to Flate stream decompressor:', err);
    }
  }

  // Tier 3: Decompress raw Flate streams using native browser/Node DecompressionStream
  try {
    const bytes = new Uint8Array(buffer.slice(0));
    const latin1Decoder = new TextDecoder('latin1');
    const rawBinaryStr = latin1Decoder.decode(bytes);

    const streamRegex = /stream[\r\n]+([\s\S]*?)[\r\n]*endstream/g;
    let streamMatch;
    const extractedLines: string[] = [];

    while ((streamMatch = streamRegex.exec(rawBinaryStr)) !== null) {
      const streamDataStr = streamMatch[1];
      const streamBytes = new Uint8Array(streamDataStr.length);
      for (let i = 0; i < streamDataStr.length; i++) {
        streamBytes[i] = streamDataStr.charCodeAt(i) & 0xff;
      }

      try {
        if (typeof DecompressionStream !== 'undefined') {
          const ds = new DecompressionStream('deflate');
          const writer = ds.writable.getWriter();
          writer.write(streamBytes).catch(() => {});
          writer.close().catch(() => {});

          const reader = ds.readable.getReader();
          const chunks: Uint8Array[] = [];
          let readDone = false;
          while (!readDone) {
            const { value, done } = await reader.read();
            if (done) {
              readDone = true;
            } else if (value) {
              chunks.push(value);
            }
          }

          const totalLen = chunks.reduce((acc, c) => acc + c.length, 0);
          const merged = new Uint8Array(totalLen);
          let offset = 0;
          for (const c of chunks) {
            merged.set(c, offset);
            offset += c.length;
          }

          const decompressedText = new TextDecoder('utf-8', { fatal: false }).decode(merged);
          extractedLines.push(...extractPdfStreamTextOperators(decompressedText));
        }
      } catch {
        // Individual stream failed decompression, continue to next stream
      }
    }

    if (extractedLines.length > 0) {
      return extractedLines.join('\n');
    }
  } catch (decompressErr) {
    console.warn('Flate stream decompressor error:', decompressErr);
  }

  // Tier 4: Raw PDF binary operator extraction (uncompressed streams)
  const bytes = new Uint8Array(buffer.slice(0));
  const decoder = new TextDecoder('latin1');
  const fullStr = decoder.decode(bytes);
  const textMatches = extractPdfStreamTextOperators(fullStr);

  if (textMatches.length > 0) {
    return textMatches.join('\n');
  }

  if (ocrFailureReason) {
    throw new Error(ocrFailureReason);
  }
  if (pdfjsFailureReason && !/invalid\s*pdf/i.test(pdfjsFailureReason)) {
    throw new Error(
      `Could not extract text from this PDF (${pdfjsFailureReason}). Check "Paste / Edit Text" or upload an Excel/CSV file.`
    );
  }

  throw new Error('Could not parse text from this PDF. It may be a scanned image without OCR.');
}

/**
 * Parse an Excel (.xlsx, .xls, .ods) spreadsheet buffer into ExtractedProductItem[]
 */
export async function parseSpreadsheetBuffer(
  buffer: ArrayBuffer,
  existingProducts: CachedProduct[] = []
): Promise<ExtractedProductItem[]> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(buffer, { type: 'array' });
  const sheetName = wb.SheetNames[0];
  if (!sheetName) throw new Error('Spreadsheet has no sheets.');

  const ws = wb.Sheets[sheetName];
  const rawRows: any[][] = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '' });

  if (!rawRows || rawRows.length === 0) {
    throw new Error('Spreadsheet is empty.');
  }

  const { parseProductRowsWithVariants } = await import('./product-import-utils');
  const result = parseProductRowsWithVariants(rawRows, existingProducts);
  return result.items;
}
