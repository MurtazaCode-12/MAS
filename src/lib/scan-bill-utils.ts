import Decimal from 'decimal.js';
import { rupeesToPaise, formatINR } from './money';
import { calculateCanonicalInvoice, BillCalculationSummary } from './invoice-math';
import { invoicePayloadSchema, isValidUUID, formatZodError } from './validators';

Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

export type ScanVoucherType = 'TAX_INVOICE' | 'ESTIMATE_MEMO';
export type DbInvoiceType = 'PAKKA_GST' | 'KACCHA_ESTIMATE';
export type ScanConfidence = 'high' | 'medium' | 'low';

export interface ScannedBillItemRaw {
  description: string;
  size_or_type: string | null;
  qty: number;
  unit: string;
  rate_rupees: number;
  gst_percent: number;
  amount_rupees: number;
}

export interface ScannedBillRaw {
  voucher_type: ScanVoucherType;
  bill_date: string | null;
  bill_number: string | null;
  party_name: string;
  party_phone: string | null;
  party_gstin: string | null;
  items: ScannedBillItemRaw[];
  grand_total_rupees: number;
  confidence: ScanConfidence;
  notes: string | null;
}

export interface MatchableVariantLike {
  id: string;
  variant_code?: string | null;
  variant_type?: string | null;
  size?: string | null;
  uom?: string | null;
  sku?: string | null;
  hsn_code?: string | null;
  gst_rate?: number | null;
  taxable_rate_paise?: number | null;
  memo_rate_paise?: number | null;
  is_hidden?: boolean | null;
  is_active?: boolean | null;
  deleted_at?: string | null;
}

export interface MatchableProductLike {
  id: string;
  item_code?: string | null;
  sku?: string | null;
  name: string;
  category_name?: string | null;
  hsn_code?: string | null;
  gst_rate?: number | null;
  base_uom_id?: string | null;
  base_uom_code?: string | null;
  taxable_rate_paise?: number | null;
  memo_rate_paise?: number | null;
  is_active?: boolean | null;
  deleted_at?: string | null;
  variants?: MatchableVariantLike[] | null;
  sizes?: MatchableVariantLike[] | null;
}

export interface MatchablePartyLike {
  id: string;
  code?: string | null;
  name: string;
  display_name?: string | null;
  legal_name?: string | null;
  trade_name?: string | null;
  gstin?: string | null;
  phone?: string | null;
  whatsapp_no?: string | null;
  state_code?: string | null;
  is_cash_counter?: boolean | null;
  is_active?: boolean | null;
  deleted_at?: string | null;
}

export interface PartyMatchResult<T extends MatchablePartyLike = MatchablePartyLike> {
  matchedParty: T | null;
  matchReason: 'GSTIN' | 'PHONE' | 'NAME_EXACT' | 'NAME_FUZZY' | 'NONE';
  confidenceScore: number;
}

export interface ItemCatalogMatchResult<
  P extends MatchableProductLike = MatchableProductLike,
  V extends MatchableVariantLike = MatchableVariantLike
> {
  product: P | null;
  variant: V | null;
  product_id: string | null;
  variant_id: string | null;
  match_confidence: 'exact' | 'fuzzy' | 'unmatched';
  score: number;
}

export interface EditableScanItem {
  localKey: string;
  description: string;
  size_or_type: string;
  qty: number;
  unit: string;
  rate_rupees: number;
  gst_percent: number;
  extracted_amount_rupees: number;
  product_id: string | null;
  variant_id: string | null;
  item_code?: string | null;
  variant_code?: string | null;
  matched_product_name?: string | null;
  matched_variant_label?: string | null;
  hsn_code?: string | null;
  uom_id?: string | null;
  match_confidence: 'exact' | 'fuzzy' | 'unmatched';
}

export interface ScannedBillMathSummary {
  dbInvoiceType: DbInvoiceType;
  canonical: BillCalculationSummary;
  lineTotalsPaise: number[];
  extractedGrandTotalPaise: number;
  computedGrandTotalPaise: number;
  discrepancyPaise: number;
  hasMathDiscrepancy: boolean;
  needsVerificationBanner: boolean;
  verificationBannerText: string | null;
}

const UOM_FALLBACK_UUID_MAP: Record<string, string> = {
  PCS: 'e0000000-0000-0000-0000-000000000001',
  PIECE: 'e0000000-0000-0000-0000-000000000001',
  NOS: 'e0000000-0000-0000-0000-000000000001',
  SET: 'e0000000-0000-0000-0000-000000000002',
  BOX: 'e0000000-0000-0000-0000-000000000003',
  PKT: 'e0000000-0000-0000-0000-000000000003',
  KG: 'e0000000-0000-0000-0000-000000000004',
  MTR: 'e0000000-0000-0000-0000-000000000001',
  ROLL: 'e0000000-0000-0000-0000-000000000001',
  LTR: 'e0000000-0000-0000-0000-000000000001',
  LITER: 'e0000000-0000-0000-0000-000000000001',
  CTN: 'e0000000-0000-0000-0000-000000000005',
};

function safeRandomUuid(): string {
  if (typeof globalThis !== 'undefined' && globalThis.crypto && typeof globalThis.crypto.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

export function resolveScanUomId(unitCode?: string | null): string {
  const key = String(unitCode || 'PCS').trim().toUpperCase();
  return UOM_FALLBACK_UUID_MAP[key] || UOM_FALLBACK_UUID_MAP.PCS;
}

export function normalizeMatchText(raw?: string | null): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function normalizeCompactAlnum(raw?: string | null): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function normalizePhoneLast10(raw?: string | null): string {
  const digits = String(raw || '').replace(/\D/g, '');
  if (digits.length < 10) return digits;
  return digits.slice(-10);
}

function tokenize(raw?: string | null): string[] {
  const clean = normalizeMatchText(raw);
  if (!clean) return [];
  return clean.split(' ').filter((t) => t.length >= 1);
}

function computeTokenSimilarity(aRaw: string, bRaw: string): number {
  const aNorm = normalizeMatchText(aRaw);
  const bNorm = normalizeMatchText(bRaw);
  if (!aNorm || !bNorm) return 0;
  if (aNorm === bNorm) return 1;

  const aCompact = normalizeCompactAlnum(aRaw);
  const bCompact = normalizeCompactAlnum(bRaw);
  if (aCompact && bCompact && aCompact === bCompact) return 0.98;

  if (aNorm.length >= 4 && bNorm.length >= 4) {
    if (bNorm.includes(aNorm) || aNorm.includes(bNorm)) {
      const minLen = Math.min(aNorm.length, bNorm.length);
      const maxLen = Math.max(aNorm.length, bNorm.length);
      return 0.74 + 0.2 * (minLen / maxLen);
    }
  }

  const aTokens = tokenize(aNorm).filter((t) => t.length >= 2);
  const bTokens = tokenize(bNorm).filter((t) => t.length >= 2);
  if (aTokens.length === 0 || bTokens.length === 0) return 0;

  let matchedWeight = 0;
  for (const at of aTokens) {
    let bestToken = 0;
    for (const bt of bTokens) {
      if (at === bt) {
        bestToken = 1;
        break;
      }
      if (at.length >= 3 && bt.length >= 3 && (bt.startsWith(at) || at.startsWith(bt))) {
        bestToken = Math.max(bestToken, 0.85);
      }
    }
    matchedWeight += bestToken;
  }

  const denom = Math.max(aTokens.length, bTokens.length);
  return Math.min(0.92, matchedWeight / denom);
}

export function mapScanVoucherToDbType(voucherType: ScanVoucherType): DbInvoiceType {
  return voucherType === 'TAX_INVOICE' ? 'PAKKA_GST' : 'KACCHA_ESTIMATE';
}

export function mapDbTypeToScanVoucher(invoiceType: DbInvoiceType): ScanVoucherType {
  return invoiceType === 'PAKKA_GST' ? 'TAX_INVOICE' : 'ESTIMATE_MEMO';
}

export function normalizeScanItemsForVoucherType(
  items: EditableScanItem[],
  voucherType: ScanVoucherType
): EditableScanItem[] {
  const isTax = voucherType === 'TAX_INVOICE';
  return (items || []).map((row) => ({
    ...row,
    gst_percent: isTax ? Math.max(0, Math.min(100, Number(row.gst_percent) || 0)) : 0,
  }));
}

export function matchScannedParty<T extends MatchablePartyLike>(
  query: {
    party_name?: string | null;
    party_phone?: string | null;
    party_gstin?: string | null;
  },
  parties: T[]
): PartyMatchResult<T> {
  const activeParties = (parties || []).filter(
    (p) => p && p.is_active !== false && !p.deleted_at
  );
  if (activeParties.length === 0) {
    return { matchedParty: null, matchReason: 'NONE', confidenceScore: 0 };
  }

  // 1. Exact GSTIN match
  const scanGstin = String(query.party_gstin || '')
    .trim()
    .toUpperCase()
    .replace(/[^0-9A-Z]/g, '');
  if (scanGstin.length >= 15) {
    const gstinHit = activeParties.find(
      (p) =>
        String(p.gstin || '')
          .trim()
          .toUpperCase()
          .replace(/[^0-9A-Z]/g, '') === scanGstin
    );
    if (gstinHit) {
      return { matchedParty: gstinHit, matchReason: 'GSTIN', confidenceScore: 1 };
    }
  }

  // 2. Normalized 10-digit Phone / WhatsApp match
  const scanPhone = normalizePhoneLast10(query.party_phone);
  if (scanPhone.length >= 10) {
    const phoneHit = activeParties.find((p) => {
      const p1 = normalizePhoneLast10(p.phone);
      const p2 = normalizePhoneLast10(p.whatsapp_no);
      return p1 === scanPhone || p2 === scanPhone;
    });
    if (phoneHit) {
      return { matchedParty: phoneHit, matchReason: 'PHONE', confidenceScore: 0.96 };
    }
  }

  // 3. Name matching across name, trade_name, legal_name, display_name
  const scanName = String(query.party_name || '').trim();
  const scanNorm = normalizeMatchText(scanName);
  if (!scanNorm) {
    return { matchedParty: null, matchReason: 'NONE', confidenceScore: 0 };
  }

  const wantsCounterCash = /counter\s*cash|walk\s*in|cash\s*sale/i.test(scanNorm);

  let bestParty: T | null = null;
  let bestScore = 0;
  let bestExact = false;

  for (const p of activeParties) {
    const isCashCounter = Boolean(
      p.is_cash_counter || p.code === 'CASH-COUNTER' || p.code === 'CUST-CASH'
    );
    if (isCashCounter && !wantsCounterCash) continue;

    const candidateNames = [p.name, p.trade_name, p.legal_name, p.display_name].filter(
      (x): x is string => Boolean(x && String(x).trim())
    );

    for (const cName of candidateNames) {
      const cNorm = normalizeMatchText(cName);
      if (!cNorm) continue;
      if (cNorm === scanNorm) {
        bestParty = p;
        bestScore = 0.94;
        bestExact = true;
        break;
      }
      const sim = computeTokenSimilarity(scanName, cName);
      if (sim > bestScore) {
        bestScore = sim;
        bestParty = p;
      }
    }
    if (bestExact) break;
  }

  if (bestExact && bestParty) {
    return {
      matchedParty: bestParty,
      matchReason: 'NAME_EXACT',
      confidenceScore: bestScore,
    };
  }

  if (bestParty && bestScore >= 0.58) {
    return {
      matchedParty: bestParty,
      matchReason: 'NAME_FUZZY',
      confidenceScore: bestScore,
    };
  }

  return { matchedParty: null, matchReason: 'NONE', confidenceScore: 0 };
}

export function getVisibleCatalogVariants<T extends MatchableVariantLike>(
  product: MatchableProductLike
): T[] {
  const rawList =
    product.variants && product.variants.length > 0
      ? product.variants
      : product.sizes || [];
  return (rawList as T[]).filter(
    (v) => v && v.is_hidden !== true && v.is_active !== false && !v.deleted_at
  );
}

export function formatVariantLabel(variant?: MatchableVariantLike | null): string {
  if (!variant) return '';
  const typePart =
    variant.variant_type && variant.variant_type.trim() !== 'Standard'
      ? variant.variant_type.trim()
      : '';
  const sizePart = variant.size ? variant.size.trim() : '';
  return [typePart, sizePart].filter(Boolean).join(' • ') || sizePart || 'Standard';
}

export function matchScannedItemToCatalog<
  P extends MatchableProductLike,
  V extends MatchableVariantLike
>(
  extracted: {
    description: string;
    size_or_type?: string | null;
    unit?: string | null;
  },
  products: P[]
): ItemCatalogMatchResult<P, V> {
  const scanDesc = String(extracted.description || '').trim();
  const scanSize = String(extracted.size_or_type || '').trim();
  const combinedScan = [scanDesc, scanSize].filter(Boolean).join(' ').trim();

  if (!scanDesc || !products || products.length === 0) {
    return {
      product: null,
      variant: null,
      product_id: null,
      variant_id: null,
      match_confidence: 'unmatched',
      score: 0,
    };
  }

  let bestProduct: P | null = null;
  let bestVariant: V | null = null;
  let bestScore = 0;

  for (const prod of products) {
    if (!prod || prod.is_active === false || Boolean(prod.deleted_at)) continue;

    const rawVariants =
      prod.variants && prod.variants.length > 0
        ? prod.variants
        : prod.sizes || [];
    const visibleVariants = getVisibleCatalogVariants<V>(prod);

    // If product defines child variants and all are hidden/deleted, skip it cleanly
    if (rawVariants.length > 0 && visibleVariants.length === 0) {
      continue;
    }

    const codeNorm = normalizeCompactAlnum(prod.item_code || prod.sku);
    const scanCompact = normalizeCompactAlnum(combinedScan);
    const parentNameSim = computeTokenSimilarity(scanDesc, prod.name);
    const combinedParentSim = computeTokenSimilarity(combinedScan, prod.name);
    const parentScore =
      codeNorm && scanCompact && codeNorm === scanCompact
        ? 0.98
        : Math.max(parentNameSim, combinedParentSim);

    // Prevent unrelated size matching across different parent products
    if (parentScore < 0.45) continue;

    if (visibleVariants.length === 0) {
      if (parentScore > bestScore) {
        bestScore = parentScore;
        bestProduct = prod;
        bestVariant = null;
      }
      continue;
    }

    for (const v of visibleVariants) {
      const vType = v.variant_type && v.variant_type !== 'Standard' ? v.variant_type : '';
      const vSize = v.size || '';
      const vLabel = [vType, vSize].filter(Boolean).join(' ').trim() || 'Standard';

      const vSizeCompact = normalizeCompactAlnum(vSize);
      const vLabelCompact = normalizeCompactAlnum(vLabel);
      const scanSizeCompact = normalizeCompactAlnum(scanSize);

      let variantBonus = 0;
      if (scanSizeCompact) {
        if (scanSizeCompact === vSizeCompact || scanSizeCompact === vLabelCompact) {
          variantBonus = 0.25;
        } else {
          const simSize = computeTokenSimilarity(scanSize, vLabel);
          variantBonus = simSize >= 0.4 ? simSize * 0.2 : -0.08;
        }
      } else {
        const descCompact = normalizeCompactAlnum(scanDesc);
        if (
          vSizeCompact.length >= 2 &&
          descCompact.includes(vSizeCompact) &&
          vSizeCompact !== 'standard'
        ) {
          variantBonus = 0.22;
        } else if (
          vLabelCompact.length >= 2 &&
          descCompact.includes(vLabelCompact) &&
          vLabelCompact !== 'standard'
        ) {
          variantBonus = 0.22;
        } else {
          const labelTokens = tokenize(vLabel).filter((t) => t.length >= 2);
          if (labelTokens.some((tok) => descCompact.includes(tok))) {
            variantBonus = 0.08;
          }
        }
      }

      const fullSim = computeTokenSimilarity(combinedScan, `${prod.name} ${vLabel}`);
      const candidateScore = Math.max(parentScore + variantBonus, fullSim + (variantBonus > 0 ? 0.08 : 0));

      if (candidateScore > bestScore) {
        bestScore = candidateScore;
        bestProduct = prod;
        bestVariant = v;
      }
    }
  }

  if (!bestProduct || bestScore < 0.56) {
    return {
      product: null,
      variant: null,
      product_id: null,
      variant_id: null,
      match_confidence: 'unmatched',
      score: 0,
    };
  }

  const confidence: 'exact' | 'fuzzy' = bestScore >= 0.9 ? 'exact' : 'fuzzy';
  return {
    product: bestProduct,
    variant: bestVariant,
    product_id: isValidUUID(bestProduct.id) ? bestProduct.id : bestProduct.id,
    variant_id: bestVariant ? bestVariant.id : null,
    match_confidence: confidence,
    score: bestScore,
  };
}

export function buildEditableScanItems(
  extracted: ScannedBillRaw,
  products: MatchableProductLike[],
  overrideVoucherType?: ScanVoucherType
): EditableScanItem[] {
  const effectiveVoucherType = overrideVoucherType || extracted.voucher_type || 'ESTIMATE_MEMO';
  const isTax = effectiveVoucherType === 'TAX_INVOICE';

  return (extracted.items || []).map((item, idx) => {
    const match = matchScannedItemToCatalog(
      {
        description: item.description,
        size_or_type: item.size_or_type,
        unit: item.unit,
      },
      products
    );

    const matchedProduct = match.product;
    const matchedVariant = match.variant;
    const resolvedGst = isTax
      ? Math.max(
          0,
          Math.min(
            100,
            Number(
              item.gst_percent ||
                matchedVariant?.gst_rate ||
                matchedProduct?.gst_rate ||
                18
            ) || 0
          )
        )
      : 0;

    return {
      localKey: `scan-row-${idx}-${safeRandomUuid().slice(0, 8)}`,
      description: String(item.description || '').trim(),
      size_or_type: String(item.size_or_type || '').trim(),
      qty: Number(item.qty) > 0 ? Number(item.qty) : 1,
      unit:
        String(
          item.unit ||
            matchedVariant?.uom ||
            matchedProduct?.base_uom_code ||
            'PCS'
        )
          .trim()
          .toUpperCase() || 'PCS',
      rate_rupees: Math.max(0, Number(item.rate_rupees) || 0),
      gst_percent: resolvedGst,
      extracted_amount_rupees: Math.max(0, Number(item.amount_rupees) || 0),
      product_id: match.product_id,
      variant_id: match.variant_id,
      item_code: matchedProduct?.item_code || matchedProduct?.sku || null,
      variant_code: matchedVariant?.variant_code || matchedVariant?.sku || null,
      matched_product_name: matchedProduct?.name || null,
      matched_variant_label: matchedVariant ? formatVariantLabel(matchedVariant) : null,
      hsn_code: matchedVariant?.hsn_code || matchedProduct?.hsn_code || '85390000',
      uom_id: matchedProduct?.base_uom_id || resolveScanUomId(item.unit),
      match_confidence: match.match_confidence,
    };
  });
}

export function computeScannedBillSummary(params: {
  voucherType: ScanVoucherType;
  items: EditableScanItem[];
  extractedGrandTotalRupees: number;
  confidence?: ScanConfidence;
  isInterState?: boolean;
}): ScannedBillMathSummary {
  const dbInvoiceType = mapScanVoucherToDbType(params.voucherType);
  const isTax = dbInvoiceType === 'PAKKA_GST';

  const normalizedItems = (params.items || []).map((row, idx) => {
    const qty = Number(row.qty) > 0 ? Number(row.qty) : 0;
    const unitRatePaise = Math.max(0, rupeesToPaise(row.rate_rupees));
    const uomCode = String(row.unit || 'PCS').trim().toUpperCase() || 'PCS';
    return {
      productId: row.product_id || `pending-${idx}`,
      variantId: row.variant_id || undefined,
      productName:
        row.matched_product_name || row.description || `Item ${idx + 1}`,
      sku: row.variant_code || row.item_code || `SCAN-${idx + 1}`,
      hsnCode: row.hsn_code || '85390000',
      uomId: row.uom_id || resolveScanUomId(uomCode),
      uomCode,
      quantity: qty,
      unitRatePaise,
      discountType: 'PERCENT' as const,
      discountValue: 0,
      gstRate: isTax ? Math.max(0, Number(row.gst_percent) || 0) : 0,
      isRateManuallyEdited: true,
    };
  });

  const canonical = calculateCanonicalInvoice({
    documentType: dbInvoiceType,
    items: normalizedItems,
    isInterState: Boolean(params.isInterState),
  });

  const lineTotalsPaise = canonical.items.map((it) => it.totalPaise);
  const computedGrandTotalPaise = canonical.roundedTotalPaise;
  const extractedGrandTotalPaise = Math.max(
    0,
    rupeesToPaise(params.extractedGrandTotalRupees)
  );
  const discrepancyPaise = computedGrandTotalPaise - extractedGrandTotalPaise;
  const hasMathDiscrepancy =
    extractedGrandTotalPaise > 0 && computedGrandTotalPaise !== extractedGrandTotalPaise;
  const needsVerificationBanner =
    hasMathDiscrepancy || params.confidence === 'low';

  let verificationBannerText: string | null = null;
  if (hasMathDiscrepancy) {
    verificationBannerText = `Scanned total (${formatINR(
      extractedGrandTotalPaise
    )}) differs from calculated sum (${formatINR(
      computedGrandTotalPaise
    )}) — verify highlighted quantities/rates before saving.`;
  } else if (params.confidence === 'low') {
    verificationBannerText =
      'AI flagged low scan confidence on parts of this photo — verify quantities, rates, and party before saving.';
  }

  return {
    dbInvoiceType,
    canonical,
    lineTotalsPaise,
    extractedGrandTotalPaise,
    computedGrandTotalPaise,
    discrepancyPaise,
    hasMathDiscrepancy,
    needsVerificationBanner,
    verificationBannerText,
  };
}

export function validateScannedBillReadyToCommit(params: {
  storeId: string;
  party: MatchablePartyLike | null;
  items: EditableScanItem[];
}): { valid: boolean; error?: string } {
  if (!isValidUUID(params.storeId)) {
    return { valid: false, error: 'Active company store is missing or invalid.' };
  }
  if (!params.party || !isValidUUID(params.party.id)) {
    return {
      valid: false,
      error: 'Select an existing customer or click + Quick Create Party before saving.',
    };
  }
  if (!params.items || params.items.length === 0) {
    return {
      valid: false,
      error: 'At least 1 item is required before saving the scanned bill.',
    };
  }

  for (let i = 0; i < params.items.length; i++) {
    const row = params.items[i];
    if (!row.product_id || !isValidUUID(row.product_id)) {
      return {
        valid: false,
        error: `Line ${i + 1} ("${row.description || 'Unnamed'}") is unmatched — pick an existing item or click + Create in Catalog.`,
      };
    }
    if (row.variant_id && !isValidUUID(row.variant_id)) {
      return {
        valid: false,
        error: `Line ${i + 1} ("${row.description}") has an invalid variant reference.`,
      };
    }
    if (!Number.isFinite(Number(row.qty)) || Number(row.qty) <= 0) {
      return {
        valid: false,
        error: `Line ${i + 1} ("${row.description}") must have quantity greater than 0.`,
      };
    }
    if (!Number.isFinite(Number(row.rate_rupees)) || Number(row.rate_rupees) < 0) {
      return {
        valid: false,
        error: `Line ${i + 1} ("${row.description}") cannot have a negative rate.`,
      };
    }
  }

  return { valid: true };
}

export function buildScannedInvoiceRpcPayload(params: {
  storeId: string;
  storeStateCode?: string | null;
  party: MatchablePartyLike;
  voucherType: ScanVoucherType;
  billDate: string;
  billNumber?: string | null;
  paymentMode: 'CASH' | 'UPI' | 'CREDIT' | 'BANK_TRANSFER';
  items: EditableScanItem[];
  notes?: string | null;
  createdBy?: string | null;
  salesmanId?: string | null;
}): {
  payload: Record<string, any>;
  summary: ScannedBillMathSummary;
  validationError?: string;
} {
  const readyCheck = validateScannedBillReadyToCommit({
    storeId: params.storeId,
    party: params.party,
    items: params.items,
  });

  const isInterState = Boolean(
    params.party?.state_code &&
      params.storeStateCode &&
      params.party.state_code !== params.storeStateCode
  );

  const summary = computeScannedBillSummary({
    voucherType: params.voucherType,
    items: params.items,
    extractedGrandTotalRupees: 0,
    isInterState,
  });

  const isTax = summary.dbInvoiceType === 'PAKKA_GST';
  const totalPaise = summary.computedGrandTotalPaise;
  const isCashCounter = Boolean(
    params.party.is_cash_counter ||
      params.party.code === 'CASH-COUNTER' ||
      params.party.code === 'CUST-CASH'
  );
  const paidPaise =
    params.paymentMode === 'CREDIT'
      ? 0
      : isCashCounter || params.paymentMode === 'UPI' || params.paymentMode === 'BANK_TRANSFER'
      ? totalPaise
      : 0;
  const balancePaise = Math.max(0, totalPaise - paidPaise);
  const paymentStatus: 'PAID' | 'PARTIAL' | 'UNPAID' =
    balancePaise === 0 ? 'PAID' : paidPaise > 0 ? 'PARTIAL' : 'UNPAID';

  const idempotencyKey = safeRandomUuid();
  const cleanBillRef = String(params.billNumber || '').trim() || 'AI-SCAN';
  const todayIso = new Date().toISOString().split('T')[0];
  const invoiceDate = /^\d{4}-\d{2}-\d{2}$/.test(String(params.billDate || '').trim())
    ? String(params.billDate).trim()
    : todayIso;

  const payload = {
    idempotency_key: idempotencyKey,
    client_bill_id: idempotencyKey,
    client_ref: cleanBillRef,
    store_id: params.storeId,
    party_id: params.party.id,
    party_name: params.party.name,
    party_phone: params.party.phone || null,
    party_code: params.party.code || null,
    customer_name: params.party.name,
    invoice_type: summary.dbInvoiceType,
    pos_mode: 'RETAIL',
    invoice_number: cleanBillRef,
    invoice_date: invoiceDate,
    payment_mode: params.paymentMode,
    subtotal_paise: summary.canonical.grossItemsSubtotalPaise,
    taxable_paise: isTax ? summary.canonical.taxableValuePaise : 0,
    taxable_value_paise: isTax ? summary.canonical.taxableValuePaise : 0,
    cgst_paise: isTax ? summary.canonical.cgstPaise : 0,
    sgst_paise: isTax ? summary.canonical.sgstPaise : 0,
    igst_paise: isTax ? summary.canonical.igstPaise : 0,
    round_off_paise: summary.canonical.roundOffPaise,
    total_paise: totalPaise,
    grand_total_paise: totalPaise,
    amount_received_paise: paidPaise,
    paid_amount_paise: paidPaise,
    paid_paise: paidPaise,
    balance_amount_paise: balancePaise,
    balance_due_paise: balancePaise,
    payment_status: paymentStatus,
    cash_tendered_paise: paidPaise,
    change_returned_paise: 0,
    freight_gst_rate: 0,
    freight_gst_paise: 0,
    freight_tax_paise: 0,
    transport_gst_rate: 0,
    transport_gst_paise: 0,
    transport_tax_paise: 0,
    packing_gst_rate: 0,
    notes:
      [
        params.billNumber ? `Scanned Ref: ${params.billNumber}` : 'Created via AI Bill Scan',
        params.notes ? String(params.notes).trim() : '',
      ]
        .filter(Boolean)
        .join(' | ') || null,
    created_by: params.createdBy || 'owner',
    salesman_id: params.salesmanId && isValidUUID(params.salesmanId) ? params.salesmanId : null,
    items: params.items.map((row, idx) => {
      const canon = summary.canonical.items[idx];
      const displayLabel = [
        row.matched_product_name || row.description,
        row.matched_variant_label || row.size_or_type || '',
      ]
        .filter(Boolean)
        .join(' — ');
      const uomCode = String(row.unit || 'PCS').trim().toUpperCase() || 'PCS';
      return {
        product_id: row.product_id,
        variant_id: row.variant_id || null,
        size_id: null,
        item_code: row.item_code || null,
        variant_code: row.variant_code || null,
        product_name: displayLabel,
        description: displayLabel,
        sku: row.variant_code || row.item_code || null,
        hsn_code: isTax ? row.hsn_code || '85390000' : null,
        uom_id: isValidUUID(row.uom_id) ? row.uom_id : resolveScanUomId(uomCode),
        tier_level: 1,
        conversion_multiplier: 1,
        quantity_billed: Number(row.qty),
        unit_rate_paise: canon.unitRatePaise,
        discount_type: 'PERCENT',
        discount_value: 0,
        discount_percent: 0,
        discount_amount_paise: 0,
        discount_paise: 0,
        taxable_value_paise: isTax ? canon.taxableValuePaise : canon.lineNetPaise,
        gst_rate: isTax ? canon.gstRate : 0,
        cgst_paise: isTax ? canon.cgstPaise : 0,
        sgst_paise: isTax ? canon.sgstPaise : 0,
        igst_paise: isTax ? canon.igstPaise : 0,
        total_item_paise: canon.totalPaise,
      };
    }),
  };

  if (!readyCheck.valid) {
    return { payload, summary, validationError: readyCheck.error };
  }

  const parsed = invoicePayloadSchema.safeParse(payload);
  if (!parsed.success) {
    return {
      payload,
      summary,
      validationError: formatZodError(parsed.error, payload),
    };
  }

  return { payload, summary };
}
