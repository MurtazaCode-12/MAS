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

/**
 * Extract raw text from a PDF ArrayBuffer.
 * Works seamlessly in Browser (client-side Tauri/Next.js) and Node.js.
 * Tier 1: pdfjs-dist legacy build with local /pdf.worker.min.mjs
 * Tier 2: pdf-parse fallback
 * Tier 3: Native Web Streams DecompressionStream('deflate') for FlateDecode streams
 * Tier 4: ASCII / Latin-1 stream text extractor
 */
export async function extractPdfText(buffer: ArrayBuffer): Promise<string> {
  if (!buffer || buffer.byteLength === 0) {
    throw new Error('PDF file is 0 bytes (empty file).');
  }

  // Tier 1: pdfjs-dist legacy build
  try {
    const pdfjsLib: any = await import('pdfjs-dist/legacy/build/pdf.mjs');
    if (typeof window !== 'undefined' && pdfjsLib.GlobalWorkerOptions) {
      try {
        pdfjsLib.GlobalWorkerOptions.workerSrc = window.location?.origin
          ? `${window.location.origin}/pdf.worker.min.mjs`
          : '/pdf.worker.min.mjs';
      } catch {}
    }

    const loadingTask = pdfjsLib.getDocument({
      data: new Uint8Array(buffer),
      useSystemFonts: true,
      disableFontFace: true,
      isEvalSupported: false,
    });
    const doc = await loadingTask.promise;
    const pageTexts: string[] = [];
    for (let pageNum = 1; pageNum <= doc.numPages; pageNum++) {
      const page = await doc.getPage(pageNum);
      const content = await page.getTextContent();
      const reconstructed = reconstructPdfPageTextFromItems((content?.items || []) as PdfTextItemLike[]);
      if (reconstructed) {
        pageTexts.push(reconstructed);
      }
    }

    const fullText = pageTexts.join('\n');
    if (fullText.trim().length > 0) {
      return fullText;
    }
  } catch (pdfjsErr: any) {
    console.warn('pdfjs-dist extraction failed, trying PDFParse & stream decompression:', pdfjsErr);
  }

  // Tier 2: pdf-parse fallback
  try {
    const pdfModule: any = await import('pdf-parse');
    const PDFParse = pdfModule.PDFParse || pdfModule.default?.PDFParse || pdfModule.default || pdfModule;
    if (typeof PDFParse.setWorker === 'function') {
      try {
        PDFParse.setWorker('/pdf.worker.min.mjs');
      } catch {}
    }
    const parser = new PDFParse({ data: new Uint8Array(buffer) });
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

  // Tier 3: Decompress raw Flate streams using native browser/Node DecompressionStream
  try {
    const bytes = new Uint8Array(buffer);
    const latin1Decoder = new TextDecoder('latin1');
    const rawBinaryStr = latin1Decoder.decode(bytes);

    const streamRegex = /stream\r?\n([\s\S]*?)\r?\nendstream/g;
    let streamMatch;
    const extractedWords: string[] = [];

    while ((streamMatch = streamRegex.exec(rawBinaryStr)) !== null) {
      const streamDataStr = streamMatch[1];
      const streamBytes = new Uint8Array(streamDataStr.length);
      for (let i = 0; i < streamDataStr.length; i++) {
        streamBytes[i] = streamDataStr.charCodeAt(i) & 0xff;
      }

      // Try decompressing with DecompressionStream('deflate')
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
          // Look for text in (...) Tj and [(...)] TJ operators
          const tjRegex = /\(([^)]+)\)\s*Tj/g;
          let m;
          while ((m = tjRegex.exec(decompressedText)) !== null) {
            if (m[1] && m[1].trim().length > 1) {
              extractedWords.push(m[1].trim());
            }
          }

          const tjArrayRegex = /\[([^\]]+)\]\s*TJ/g;
          while ((m = tjArrayRegex.exec(decompressedText)) !== null) {
            const inner = m[1];
            const subMatches = inner.match(/\(([^)]+)\)/g);
            if (subMatches) {
              const joined = subMatches.map((s) => s.slice(1, -1)).join(' ');
              if (joined.trim().length > 1) {
                extractedWords.push(joined.trim());
              }
            }
          }
        }
      } catch {
        // Individual stream failed decompression, continue to next stream
      }
    }

    if (extractedWords.length > 5) {
      return extractedWords.join('\n');
    }
  } catch (decompressErr) {
    console.warn('Flate stream decompressor error:', decompressErr);
  }

  // Tier 4: ASCII / UTF-8 text streams from raw PDF binary
  const bytes = new Uint8Array(buffer);
  const decoder = new TextDecoder('latin1');
  const fullStr = decoder.decode(bytes);

  const textMatches: string[] = [];
  const tjRegex = /\(([^)]+)\)\s*Tj/g;
  let m;
  while ((m = tjRegex.exec(fullStr)) !== null) {
    if (m[1] && m[1].trim().length > 1) {
      textMatches.push(m[1].trim());
    }
  }

  const tjArrayRegex = /\[([^\]]+)\]\s*TJ/g;
  while ((m = tjArrayRegex.exec(fullStr)) !== null) {
    const inner = m[1];
    const subMatches = inner.match(/\(([^)]+)\)/g);
    if (subMatches) {
      const joined = subMatches.map((s) => s.slice(1, -1)).join(' ');
      if (joined.trim().length > 1) {
        textMatches.push(joined.trim());
      }
    }
  }

  if (textMatches.length > 0) {
    return textMatches.join('\n');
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
