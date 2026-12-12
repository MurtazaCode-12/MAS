import { openDB, DBSchema, IDBPDatabase } from 'idb';
import { supabase, isSupabaseConfigured } from './supabase';
import { INITIAL_MOCK_STORE } from './mock-data';

export const UOM_MAP: Record<string, string> = {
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

export function generateNextItemCode(existingProducts: { item_code?: string; sku?: string }[]): string {
  let maxNum = 0;
  for (const p of existingProducts) {
    const candidate = (p.item_code || p.sku || '').trim().toUpperCase();
    const match = candidate.match(/^ITM-(\d+)$/);
    if (match) {
      const n = parseInt(match[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  return `ITM-${String(maxNum + 1).padStart(4, '0')}`;
}

export function generateVariantCode(parentItemCode: string, index: number): string {
  const base = (parentItemCode || 'ITM-0001').trim().toUpperCase();
  return `${base}-${String(index + 1).padStart(2, '0')}`;
}

export function getUomIdByCode(code?: string): string {
  if (!code) return 'e0000000-0000-0000-0000-000000000001';
  const upper = code.toUpperCase().trim();
  return UOM_MAP[upper] || 'e0000000-0000-0000-0000-000000000001';
}

export function generateUUID(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function isValidUUID(val?: string | null): boolean {
  return Boolean(val && UUID_REGEX.test(val));
}

export function getActiveStoreIdFallback(explicitStoreId?: string): string {
  if (explicitStoreId && isValidUUID(explicitStoreId)) return explicitStoreId;
  if (typeof window !== 'undefined') {
    const stored = localStorage.getItem('mas_active_store_id');
    if (stored && isValidUUID(stored)) return stored;
  }
  return INITIAL_MOCK_STORE.id;
}

export interface AtomicDeleteResult {
  success: boolean;
  mode?: 'HARD' | 'SOFT' | 'LOCAL';
  deleted_id?: string;
  deleted_ids?: string[];
  error?: string;
  code?: string;
}

export interface CachedProductCategory {
  id: string;
  store_id?: string;
  code: string;
  name: string;
  description?: string;
  is_active?: boolean;
}

export interface CachedProductSize {
  id: string;
  store_id?: string;
  product_id: string;
  variant_code?: string;
  size: string; // e.g. "1.5 inch", "10mm", "XL", "500ml"
  uom?: string;
  sku?: string;
  taxable_rate_paise: number;
  memo_rate_paise: number;
  purchase_rate_paise?: number;
  gst_rate: number;
  hsn_code: string;
  current_stock_base_qty: number;
  is_hidden?: boolean;
  is_active?: boolean;
  deleted_at?: string | null;
}

export interface CachedProductVariant {
  id: string;
  store_id?: string;
  product_id: string;
  variant_code?: string;
  variant_type: string; // e.g. "Matte", "Glossy", "Heavy Duty", "Cotton"
  size: string;         // e.g. "10mm", "XL", "4x2 ft", "500ml"
  uom?: string;
  sku?: string;
  taxable_rate_paise: number;
  memo_rate_paise: number;
  purchase_rate_paise?: number;
  gst_rate?: number;
  hsn_code?: string;
  current_stock_base_qty: number;
  is_hidden?: boolean;
  is_active?: boolean;
  deleted_at?: string | null;
}

export interface CachedDistrict {
  id: string;
  store_id?: string;
  code: string;
  name: string; // e.g. "Pune", "Satara", "Mumbai"
  state: string;
  state_code: string;
  is_active?: boolean;
}

export interface CachedArea {
  id: string;
  store_id?: string;
  district_id?: string;
  district_name?: string;
  code: string;
  name: string; // e.g. "Kondhwa", "Raviwar Peth", "Baner"
  city?: string;
  assigned_salesman?: string;
  route_sequence?: number;
  is_active?: boolean;
}

export interface CachedProduct {
  id: string;
  store_id?: string;
  item_code?: string;
  sku: string;
  name: string;
  category_id?: string;
  category_name?: string;
  hsn_code: string;
  gst_rate: number;
  base_uom_id: string;
  base_uom_code: string;
  current_stock_base_qty: number;
  taxable_rate_paise?: number;
  memo_rate_paise?: number;
  purchase_rate_paise?: number;
  reorder_level_qty?: number;
  default_godown_id?: string;
  is_active?: boolean;
  deleted_at?: string | null;
  sizes?: CachedProductSize[];
  variants?: CachedProductVariant[];
  tiers: {
    uom_id: string;
    uom_code: string;
    uom_name: string;
    tier_level: number;
    conversion_multiplier: number;
    wholesale_price_paise: number;
    retail_price_paise: number;
    mrp_paise: number;
    taxable_rate_paise?: number;
    memo_rate_paise?: number;
    is_default_sales_uom: boolean;
  }[];
}

export interface PartyContactPerson {
  name: string;
  contact: string;
  email: string;
}

export interface PartyContactsJson {
  owner?: PartyContactPerson;
  contact_person?: PartyContactPerson;
  accounts_person?: PartyContactPerson;
}

export interface PartyBankDetails {
  bank_name?: string;
  account_no?: string;
  ifsc?: string;
  branch?: string;
  upi_id?: string;
}

export interface PartyLogisticsDetails {
  transporter_name?: string;
  transport_mode?: string;
  booking_station?: string;
  delivery_instructions?: string;
}

export interface PartySiteDetail {
  id: string;
  site_name: string;
  address: string;
  gstin?: string;
  contact_name?: string;
  contact_phone?: string;
  is_default?: boolean;
}

export interface PartyOtherDetails {
  msme_no?: string;
  tan_no?: string;
  cin_no?: string;
  trade_license?: string;
  custom_notes?: string;
}

export interface PartyDocumentMeta {
  id: string;
  name: string;
  doc_type: string;
  reference_no?: string;
  file_size_bytes?: number;
  mime_type?: string;
  data_url?: string;
  uploaded_at: string;
}

export interface PartyPromotionalPrefs {
  whatsapp_opt_in?: boolean;
  email_opt_in?: boolean;
  diwali_greeting?: boolean;
  new_year_greeting?: boolean;
  preferred_language?: 'ENGLISH' | 'MARATHI' | 'BOTH';
  festival_notes?: string;
}

export interface PartyOpeningBill {
  id: string;
  store_id?: string;
  party_id: string;
  bill_no: string;
  bill_date: string;
  due_date?: string;
  scope: 'TAX' | 'MEMO';
  original_amount_paise: number;
  paid_amount_paise: number;
  balance_due_paise?: number;
  status: 'UNPAID' | 'PARTIAL' | 'PAID';
}

export interface CachedParty {
  id: string;
  store_id?: string;
  code: string;
  ac_code?: string;
  short_code?: string;
  name: string;
  display_name?: string;
  legal_name?: string;
  trade_name?: string;
  party_type: 'CUSTOMER' | 'SUPPLIER' | 'BOTH';
  account_type?: 'CUSTOMER' | 'SUPPLIER' | 'BOTH';
  group_name?: 'Sundry Debtors' | 'Sundry Creditors' | string;
  category?: 'Wholesaler' | 'Retailer' | 'Distributor' | string;
  goods_or_service?: 'GOODS' | 'SERVICE' | 'BOTH' | string;
  grade?: '0' | 'A' | 'B' | 'C' | string;
  account_status?: 'OPEN' | 'CLOSE' | 'BLACKLISTED' | string;
  marathi_enabled?: boolean;
  marname?: string;
  mar_address?: string;
  gstin?: string;
  gst_type?: string;
  gst_status?: 'ACTIVE' | 'CANCELLED' | 'SUSPENDED' | 'UNREGISTERED' | string;
  einvoice_enabled?: boolean;
  logo_url?: string;
  pan_no?: string;
  gid_no?: string;
  fssai_no?: string;
  firm_reg_no?: string;
  tcs_applicable?: string;
  phone?: string;
  whatsapp_no?: string;
  email?: string;
  address_line1?: string;
  address_line2?: string;
  office_address?: string;
  residence_address?: string;
  city?: string;
  district_id?: string;
  district_name?: string;
  state?: string;
  state_code?: string;
  pincode?: string;
  main_area?: string;
  area_id?: string;
  area_name?: string;
  booking_station?: string;
  billing_address?: string;
  shipping_same_as_billing?: boolean;
  shipping_address?: string;
  opening_balance_paise?: number;
  opening_balance_type?: 'DR' | 'CR';
  credit_limit_paise: number;
  current_balance_paise: number;
  credit_days?: number;
  credit_limit_days?: number;
  followup_days?: number;
  tips?: string;
  credit_hold?: boolean;
  credit_hold_reason?: string;
  is_blacklisted?: boolean;
  blacklist_reason?: string;
  has_recovery_priority?: boolean;
  recovery_followup_date?: string;
  recovery_remark?: string;
  pricing_tier?: 'SUPER_STOCKIST' | 'WHOLESALER' | 'SEMI_WHOLESALER' | 'RETAILER' | 'SPECIAL';
  default_salesman_id?: string;
  contacts_json?: PartyContactsJson;
  bank_details?: PartyBankDetails;
  logistics_details?: PartyLogisticsDetails;
  site_details?: PartySiteDetail[];
  other_details?: PartyOtherDetails;
  documents_meta?: PartyDocumentMeta[];
  vehicle_names?: string[];
  promotional_prefs?: PartyPromotionalPrefs;
  opening_bills?: PartyOpeningBill[];
  last_followup_at?: string;
  is_cash_counter?: boolean;
  last_followup_channel?: 'WHATSAPP' | 'EMAIL' | string;
  last_followup_note?: string;
}

export interface OfflineInvoiceRecord {
  local_id: string;
  created_at: string;
  sync_status: 'PENDING' | 'SYNCED' | 'FAILED';
  error_message?: string;
  last_sync_error?: {
    code?: string;
    message: string;
    details?: string;
    hint?: string;
  };
  payload: any;
  server_response?: any;
}

interface MASDatabase extends DBSchema {
  products: {
    key: string;
    value: CachedProduct;
    indexes: { 'by-item-code': string; 'by-sku': string; 'by-name': string };
  };
  parties: {
    key: string;
    value: CachedParty;
    indexes: { 'by-phone': string; 'by-name': string };
  };
  offline_invoices: {
    key: string;
    value: OfflineInvoiceRecord;
    indexes: { 'by-status': string; 'by-date': string };
  };
  drafts: {
    key: string;
    value: { id: string; saved_at: string; data: any };
  };
}

const DB_NAME = 'mas_accounting_offline_db';
const DB_VERSION = 1;

let dbPromise: Promise<IDBPDatabase<MASDatabase>> | null = null;

export async function getDB(): Promise<IDBPDatabase<MASDatabase>> {
  if (typeof window === 'undefined') {
    // SSR guard
    throw new Error('IndexedDB is only accessible on client browser');
  }

  if (!dbPromise) {
    dbPromise = openDB<MASDatabase>(DB_NAME, DB_VERSION, {
      upgrade(db) {
        // Products store
        if (!db.objectStoreNames.contains('products')) {
          const prodStore = db.createObjectStore('products', { keyPath: 'id' });
          prodStore.createIndex('by-item-code', 'item_code');
          prodStore.createIndex('by-sku', 'sku');
          prodStore.createIndex('by-name', 'name');
        }

        // Parties store
        if (!db.objectStoreNames.contains('parties')) {
          const partyStore = db.createObjectStore('parties', { keyPath: 'id' });
          partyStore.createIndex('by-phone', 'phone');
          partyStore.createIndex('by-name', 'name');
        }

        // Offline queued invoices store
        if (!db.objectStoreNames.contains('offline_invoices')) {
          const invStore = db.createObjectStore('offline_invoices', { keyPath: 'local_id' });
          invStore.createIndex('by-status', 'sync_status');
          invStore.createIndex('by-date', 'created_at');
        }

        // Drafts store
        if (!db.objectStoreNames.contains('drafts')) {
          db.createObjectStore('drafts', { keyPath: 'id' });
        }
      },
    });
  }
  return dbPromise;
}

// ----------------------------------------------------------------------------
// Product Cache Ops
// ----------------------------------------------------------------------------
/** Replace IndexedDB products cache cleanly without pushing back to Supabase. */
export async function replaceLocalProductsCache(products: CachedProduct[]): Promise<void> {
  const db = await getDB();
  const tx = db.transaction('products', 'readwrite');
  await tx.store.clear();
  for (const prod of products) {
    await tx.store.put(prod);
  }
  await tx.done;
}

export async function removeCachedProductsLocal(productIds: string[]): Promise<void> {
  if (!productIds.length) return;
  const db = await getDB();
  const tx = db.transaction('products', 'readwrite');
  for (const id of productIds) {
    await tx.store.delete(id);
  }
  await tx.done;
}

export async function removeCachedProductLocal(productId: string): Promise<void> {
  await removeCachedProductsLocal([productId]);
}

export async function cacheProducts(
  products: CachedProduct[],
  options?: { storeId?: string; syncRemote?: boolean; replaceAllLocal?: boolean }
): Promise<void> {
  const normalizedProducts: CachedProduct[] = products.map((prod) => {
    const prodUuid = isValidUUID(prod.id) ? prod.id : generateUUID();
    return {
      ...prod,
      id: prodUuid,
      sizes: [],
      variants: prod.variants?.map((v) => ({
        ...v,
        id: isValidUUID(v.id) ? v.id : generateUUID(),
        product_id: prodUuid,
      })),
    };
  });

  // Strict DB-First Persistence when syncRemote is enabled
  if (options?.syncRemote !== false && isSupabaseConfigured() && supabase) {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      throw new Error('Offline: Connect to Supabase before saving catalog changes.');
    }

    const targetStoreId = getActiveStoreIdFallback(options?.storeId);
    const records = normalizedProducts.map((p) => ({
      id: p.id,
      store_id: targetStoreId,
      category_id: p.category_id || null,
      category_name: p.category_name || null,
      item_code: p.item_code || p.sku || null,
      sku: p.item_code || p.sku,
      name: p.name,
      hsn_code: p.hsn_code || '85390000',
      gst_rate: p.gst_rate ?? 18,
      base_uom_id: p.base_uom_id && p.base_uom_id.length === 36 ? p.base_uom_id : getUomIdByCode(p.base_uom_code),
      current_stock_base_qty: p.current_stock_base_qty || 0,
      taxable_rate_paise: p.taxable_rate_paise || null,
      memo_rate_paise: p.memo_rate_paise || null,
      is_active: true,
      deleted_at: null,
    }));

    if (records.length > 0) {
      const { error: prodUpsertErr } = await supabase
        .from('products')
        .upsert(records, { onConflict: 'id' });
      if (prodUpsertErr) {
        throw new Error(`Failed saving product(s) to Supabase: ${formatSupabaseError(prodUpsertErr)}`);
      }
    }

    // Upsert strictly into canonical public.product_variants
    const allVariants: any[] = [];
    for (const p of normalizedProducts) {
      if (p.variants && p.variants.length > 0) {
        for (let i = 0; i < p.variants.length; i++) {
          const v = p.variants[i];
          const vCode = v.variant_code || generateVariantCode(p.item_code || p.sku, i);
          allVariants.push({
            id: v.id,
            store_id: targetStoreId,
            product_id: p.id,
            variant_code: vCode,
            variant_type: v.variant_type || 'Standard',
            size: v.size || 'Standard',
            uom: v.uom || p.base_uom_code || 'PCS',
            sku: v.sku || vCode,
            hsn_code: v.hsn_code || p.hsn_code || '',
            gst_rate: v.gst_rate ?? p.gst_rate ?? 0,
            purchase_rate_paise: v.purchase_rate_paise || 0,
            taxable_rate_paise: v.taxable_rate_paise || 0,
            memo_rate_paise: v.memo_rate_paise || 0,
            current_stock_base_qty: v.current_stock_base_qty || 0,
            is_hidden: Boolean(v.is_hidden),
            is_active: true,
            deleted_at: null,
          });
        }
      }
    }

    if (allVariants.length > 0) {
      const { error: varUpsertErr } = await supabase
        .from('product_variants')
        .upsert(allVariants, { onConflict: 'id' });
      if (varUpsertErr) {
        throw new Error(`Failed saving product variants to Supabase: ${formatSupabaseError(varUpsertErr)}`);
      }
    }
  }

  // Only update IndexedDB AFTER Supabase confirms zero errors
  const db = await getDB();
  const tx = db.transaction('products', 'readwrite');
  if (options?.replaceAllLocal) {
    await tx.store.clear();
  }
  for (const prod of normalizedProducts) {
    await tx.store.put(prod);
  }
  await tx.done;
}

export async function saveProductSizes(productId: string, sizes: CachedProductSize[], storeId?: string): Promise<void> {
  // Route legacy size callers directly to canonical public.product_variants
  const mapped: CachedProductVariant[] = (sizes || []).map((s) => ({
    id: isValidUUID(s.id) ? s.id : generateUUID(),
    store_id: s.store_id,
    product_id: productId,
    variant_code: s.variant_code,
    variant_type: 'Standard',
    size: s.size || 'Standard',
    uom: s.uom,
    sku: s.sku,
    taxable_rate_paise: s.taxable_rate_paise,
    memo_rate_paise: s.memo_rate_paise,
    purchase_rate_paise: s.purchase_rate_paise,
    gst_rate: s.gst_rate,
    hsn_code: s.hsn_code,
    current_stock_base_qty: s.current_stock_base_qty,
    is_hidden: s.is_hidden,
    is_active: s.is_active,
    deleted_at: s.deleted_at,
  }));
  await saveProductVariants(productId, mapped, storeId);
}

export async function saveProductVariants(productId: string, variants: CachedProductVariant[], storeId?: string): Promise<void> {
  const db = await getDB();
  const prod = await db.get('products', productId);

  const normalizedVariants: CachedProductVariant[] = variants.map((v, idx) => {
    const vCode = v.variant_code || generateVariantCode(prod?.item_code || prod?.sku || 'ITM-0001', idx);
    return {
      ...v,
      id: isValidUUID(v.id) ? v.id : generateUUID(),
      product_id: productId,
      variant_code: vCode,
      variant_type: v.variant_type || 'Standard',
      size: v.size || 'Standard',
    };
  });

  if (isSupabaseConfigured() && supabase) {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      throw new Error('Offline: Connect to Supabase before saving item variants.');
    }

    const targetStoreId = getActiveStoreIdFallback(storeId);
    const records = normalizedVariants.map((v) => ({
      id: v.id,
      store_id: targetStoreId,
      product_id: productId,
      variant_code: v.variant_code,
      variant_type: v.variant_type || 'Standard',
      size: v.size || 'Standard',
      uom: v.uom || prod?.base_uom_code || 'PCS',
      sku: v.sku || v.variant_code,
      hsn_code: v.hsn_code || prod?.hsn_code || '',
      gst_rate: v.gst_rate ?? prod?.gst_rate ?? 0,
      purchase_rate_paise: v.purchase_rate_paise || 0,
      taxable_rate_paise: v.taxable_rate_paise || 0,
      memo_rate_paise: v.memo_rate_paise || 0,
      current_stock_base_qty: v.current_stock_base_qty || 0,
      is_hidden: Boolean(v.is_hidden),
      is_active: true,
      deleted_at: null,
    }));

    if (records.length > 0) {
      const { error } = await supabase
        .from('product_variants')
        .upsert(records, { onConflict: 'id' });
      if (error) {
        throw new Error(`Failed saving item variants to Supabase: ${formatSupabaseError(error)}`);
      }
    }
  }

  // Only update IndexedDB AFTER Supabase confirms zero errors
  if (prod) {
    prod.variants = normalizedVariants;
    prod.sizes = [];
    await db.put('products', prod);
  }
}

export async function getCachedProducts(): Promise<CachedProduct[]> {
  try {
    const db = await getDB();
    const all = await db.getAll('products');
    let mutated = false;
    const repaired: CachedProduct[] = [];
    const staleKeysToDelete: string[] = [];

    for (const prod of all) {
      const hasValidProdId = isValidUUID(prod.id);
      const nextProdId = hasValidProdId ? prod.id : generateUUID();
      let rowMutated = !hasValidProdId;

      const fixedSizes = prod.sizes?.map((s) => {
        const validSizeId = isValidUUID(s.id);
        if (!validSizeId || s.product_id !== nextProdId) rowMutated = true;
        return {
          ...s,
          id: validSizeId ? s.id : generateUUID(),
          product_id: nextProdId,
        };
      });

      const fixedVariants = prod.variants?.map((v) => {
        const validVarId = isValidUUID(v.id);
        if (!validVarId || v.product_id !== nextProdId) rowMutated = true;
        return {
          ...v,
          id: validVarId ? v.id : generateUUID(),
          product_id: nextProdId,
        };
      });

      if (rowMutated) {
        mutated = true;
        if (!hasValidProdId && prod.id) staleKeysToDelete.push(prod.id);
        repaired.push({
          ...prod,
          id: nextProdId,
          sizes: fixedSizes,
          variants: fixedVariants,
        });
      } else {
        repaired.push(prod);
      }
    }

    if (mutated) {
      const tx = db.transaction('products', 'readwrite');
      for (const oldId of staleKeysToDelete) {
        await tx.store.delete(oldId);
      }
      for (const rp of repaired) {
        await tx.store.put(rp);
      }
      await tx.done;
    }

    return repaired;
  } catch (err) {
    console.error('Error fetching cached products:', err);
    return [];
  }
}

// ----------------------------------------------------------------------------
// Customer / Party Cache Ops & Auto A/C Code Generator
// ----------------------------------------------------------------------------
export function generateNextPartyAcCode(existingParties: CachedParty[]): string {
  let maxSeq = 2514;
  for (const p of existingParties) {
    const raw = (p.ac_code || '').trim();
    if (/^\d+$/.test(raw)) {
      const n = parseInt(raw, 10);
      if (n > maxSeq) maxSeq = n;
    }
  }
  return String(maxSeq + 1);
}

export async function replaceLocalPartiesCache(parties: CachedParty[]): Promise<void> {
  const db = await getDB();
  const tx = db.transaction('parties', 'readwrite');
  await tx.store.clear();
  for (const party of parties) {
    await tx.store.put(party);
  }
  await tx.done;
}

export async function removeCachedPartyLocal(partyId: string): Promise<void> {
  const db = await getDB();
  await db.delete('parties', partyId);
}

export async function cacheParties(parties: CachedParty[]): Promise<void> {
  const db = await getDB();
  const tx = db.transaction('parties', 'readwrite');
  for (const party of parties) {
    await tx.store.put(party);
  }
  await tx.done;
}

export async function addCachedParty(
  party: CachedParty,
  storeId?: string,
  options?: { syncRemote?: boolean }
): Promise<void> {
  const effectiveStoreId = getActiveStoreIdFallback(storeId || party.store_id);
  const partyWithStore: CachedParty = { ...party, store_id: effectiveStoreId };

  // Strict DB-First Persistence when syncRemote is enabled
  if (options?.syncRemote !== false && isSupabaseConfigured() && supabase) {
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      throw new Error('Offline: Connect to Supabase before saving customer or supplier accounts.');
    }

    const signedOpeningPaise =
      party.opening_balance_type === 'CR'
        ? -Math.abs(party.opening_balance_paise || 0)
        : Math.abs(party.opening_balance_paise || 0);

    const upsertPayload = {
      id: party.id,
      store_id: effectiveStoreId,
      code: party.code,
      ac_code: party.ac_code || null,
      short_code: party.short_code || null,
      name: party.name,
      display_name: party.display_name || party.trade_name || party.name,
      legal_name: party.legal_name || party.name,
      trade_name: party.trade_name || party.display_name || party.name,
      party_type: party.party_type || party.account_type || 'CUSTOMER',
      account_type: party.account_type || party.party_type || 'CUSTOMER',
      group_name: party.group_name || ((party.account_type || party.party_type) === 'SUPPLIER' ? 'Sundry Creditors' : 'Sundry Debtors'),
      category: party.category || null,
      goods_or_service: party.goods_or_service || 'GOODS',
      grade: party.grade || '0',
      account_status: party.account_status || (party.is_blacklisted ? 'BLACKLISTED' : 'OPEN'),
      marathi_enabled: Boolean(party.marathi_enabled),
      marname: party.marname || null,
      mar_address: party.mar_address || null,
      gst_status: party.gst_status || 'ACTIVE',
      gst_type: party.gst_type || (party.gstin ? 'Regular' : 'Unregistered'),
      einvoice_enabled: Boolean(party.einvoice_enabled),
      logo_url: party.logo_url || null,
      gstin: party.gstin || null,
      pan_no: party.pan_no || null,
      gid_no: party.gid_no || null,
      fssai_no: party.fssai_no || null,
      firm_reg_no: party.firm_reg_no || null,
      tcs_applicable: party.tcs_applicable || 'No',
      phone: party.phone || party.whatsapp_no || null,
      whatsapp_no: party.whatsapp_no || party.phone || null,
      email: party.email || party.contacts_json?.accounts_person?.email || null,
      address_line1: party.address_line1 || party.office_address || null,
      address_line2: party.address_line2 || null,
      office_address: party.office_address || party.address_line1 || null,
      residence_address: party.residence_address || null,
      city: party.city || null,
      state: party.state || null,
      state_code: party.state_code || '27',
      pincode: party.pincode || null,
      billing_address: party.billing_address || party.office_address || null,
      shipping_same_as_billing: party.shipping_same_as_billing ?? true,
      shipping_address: party.shipping_address || null,
      district_id: isValidUUID(party.district_id) ? party.district_id : null,
      district_name: party.district_name || null,
      area_id: isValidUUID(party.area_id) ? party.area_id : null,
      main_area: party.main_area || null,
      area_name: party.area_name || null,
      booking_station: party.booking_station || party.logistics_details?.booking_station || null,
      opening_balance_paise: signedOpeningPaise,
      opening_balance_type: party.opening_balance_type || 'DR',
      credit_limit_paise: party.credit_limit_paise || 0,
      credit_days: party.credit_days ?? party.credit_limit_days ?? 0,
      credit_limit_days: party.credit_limit_days ?? party.credit_days ?? 0,
      followup_days: party.followup_days ?? 0,
      current_balance_paise: party.current_balance_paise || 0,
      tips: party.tips || null,
      credit_hold: Boolean(party.credit_hold),
      credit_hold_reason: party.credit_hold_reason || null,
      is_blacklisted: Boolean(party.is_blacklisted || party.account_status === 'BLACKLISTED'),
      blacklist_reason: party.blacklist_reason || null,
      is_active: party.account_status !== 'CLOSE',
      deleted_at: null,
      pricing_tier: party.pricing_tier || 'RETAILER',
      contacts_json: party.contacts_json || {},
      bank_details: party.bank_details || {},
      logistics_details: party.logistics_details || {},
      site_details: party.site_details || [],
      other_details: party.other_details || {},
      documents_meta: party.documents_meta || [],
      vehicle_names: party.vehicle_names || [],
      promotional_prefs: party.promotional_prefs || {},
      updated_at: new Date().toISOString(),
    };

    let { error } = await supabase.from('parties').upsert(upsertPayload, { onConflict: 'id' });
    if (error && (error.code === '42703' || `${error.message || ''}`.toLowerCase().includes('logo_url') || `${error.message || ''}`.toLowerCase().includes('einvoice_enabled'))) {
      const { einvoice_enabled: _e, logo_url: _l, ...fallbackPayload } = upsertPayload;
      const retry = await supabase.from('parties').upsert(fallbackPayload, { onConflict: 'id' });
      error = retry.error;
    }
    if (error) {
      throw new Error(`Failed saving party to Supabase: ${formatSupabaseError(error)}`);
    }

    // Persist Bill-Wise Opening Breakup rows if provided (check every error loudly)
    if (Array.isArray(party.opening_bills)) {
      const cleanBills = party.opening_bills.filter((b) => b.bill_no.trim() && b.original_amount_paise >= 0);
      const keepIds = cleanBills.map((b) => b.id).filter(Boolean);

      const { data: existingRows, error: fetchBillsErr } = await supabase
        .from('party_opening_bills')
        .select('id, paid_amount_paise')
        .eq('party_id', party.id)
        .eq('store_id', effectiveStoreId);

      if (fetchBillsErr) {
        throw new Error(`Failed reading opening bills from Supabase: ${formatSupabaseError(fetchBillsErr)}`);
      }

      if (existingRows) {
        const removedIds = existingRows
          .filter((r) => !keepIds.includes(r.id) && Number(r.paid_amount_paise || 0) === 0)
          .map((r) => r.id);
        if (removedIds.length > 0) {
          const { error: delBillsErr } = await supabase
            .from('party_opening_bills')
            .delete()
            .in('id', removedIds);
          if (delBillsErr) {
            throw new Error(`Failed removing old opening bills: ${formatSupabaseError(delBillsErr)}`);
          }
        }
      }

      if (cleanBills.length > 0) {
        const { error: upsertBillsErr } = await supabase.from('party_opening_bills').upsert(
          cleanBills.map((b) => ({
            id: b.id,
            store_id: effectiveStoreId,
            party_id: party.id,
            bill_no: b.bill_no.trim(),
            bill_date: b.bill_date || new Date().toISOString().split('T')[0],
            due_date: b.due_date || null,
            scope: b.scope === 'MEMO' ? 'MEMO' : 'TAX',
            original_amount_paise: Math.max(0, Math.round(b.original_amount_paise || 0)),
            paid_amount_paise: Math.max(0, Math.round(b.paid_amount_paise || 0)),
            status:
              (b.paid_amount_paise || 0) >= (b.original_amount_paise || 0) && b.original_amount_paise > 0
                ? 'PAID'
                : (b.paid_amount_paise || 0) > 0
                ? 'PARTIAL'
                : 'UNPAID',
            updated_at: new Date().toISOString(),
          })),
          { onConflict: 'id' }
        );
        if (upsertBillsErr) {
          throw new Error(`Failed saving opening bills to Supabase: ${formatSupabaseError(upsertBillsErr)}`);
        }
      }
    }
  }

  // Only update IndexedDB AFTER Supabase confirms zero errors
  const db = await getDB();
  await db.put('parties', partyWithStore);
}

export async function getCachedParties(): Promise<CachedParty[]> {
  try {
    const db = await getDB();
    return await db.getAll('parties');
  } catch (err) {
    console.error('Error fetching cached parties:', err);
    return [];
  }
}

// ----------------------------------------------------------------------------
// Master Data Sync: Fetch Live Updates from Supabase to IndexedDB
// ----------------------------------------------------------------------------
function isMissingSoftDeleteColError(err: any): boolean {
  const msg = `${err?.message || ''} ${err?.details || ''}`.toLowerCase();
  return err?.code === '42703' || msg.includes('deleted_at') || msg.includes('is_active');
}

async function fetchAllPagedRows<T = any>(
  buildPageQuery: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: any }>
): Promise<{ data: T[]; error: any }> {
  const PAGE_SIZE = 1000;
  const rows: T[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await buildPageQuery(offset, offset + PAGE_SIZE - 1);
    if (error) {
      return { data: rows, error };
    }
    if (!data || data.length === 0) {
      break;
    }
    rows.push(...data);
    if (data.length < PAGE_SIZE) {
      break;
    }
    offset += PAGE_SIZE;
  }

  return { data: rows, error: null };
}

const inFlightMasterSyncs = new Map<string, Promise<{ productsCount: number; partiesCount: number; synced: boolean }>>();

export async function syncMasterDataFromSupabase(
  explicitStoreId?: string,
  opts?: { scopes?: Array<'parties' | 'products'> }
): Promise<{ productsCount: number; partiesCount: number; synced: boolean }> {
  if (!isSupabaseConfigured() || !supabase || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return { productsCount: 0, partiesCount: 0, synced: false };
  }

  const client = supabase;
  const targetStoreId = getActiveStoreIdFallback(explicitStoreId);
  const syncParties = !opts?.scopes || opts.scopes.includes('parties');
  const syncProducts = !opts?.scopes || opts.scopes.includes('products');

  if (!syncParties && !syncProducts) {
    return { productsCount: 0, partiesCount: 0, synced: true };
  }

  const scopeKey = `${syncParties ? 'P' : ''}${syncProducts ? 'I' : ''}`;
  const dedupeKey = `${targetStoreId}:${scopeKey}`;
  const fullInFlight = inFlightMasterSyncs.get(`${targetStoreId}:PI`);
  if (fullInFlight) {
    return fullInFlight;
  }

  const existingPromise = inFlightMasterSyncs.get(dedupeKey);
  if (existingPromise) {
    return existingPromise;
  }

  const runSync = async (): Promise<{ productsCount: number; partiesCount: number; synced: boolean }> => {
  try {
    const emptyRes: { data: any[] | null; error: any } = { data: null, error: null };
    let [partyRes, prodRes, variantRes] = await Promise.all([
      syncParties
        ? fetchAllPagedRows((from, to) =>
            client.from('parties').select('*').eq('store_id', targetStoreId).is('deleted_at', null).or('is_active.is.null,is_active.eq.true').order('id', { ascending: true }).range(from, to)
          )
        : Promise.resolve(emptyRes),
      syncProducts
        ? fetchAllPagedRows((from, to) =>
            client.from('products').select('*').eq('store_id', targetStoreId).is('deleted_at', null).or('is_active.is.null,is_active.eq.true').order('id', { ascending: true }).range(from, to)
          )
        : Promise.resolve(emptyRes),
      syncProducts
        ? fetchAllPagedRows((from, to) =>
            client.from('product_variants').select('*').eq('store_id', targetStoreId).is('deleted_at', null).or('is_active.is.null,is_active.eq.true').order('id', { ascending: true }).range(from, to)
          )
        : Promise.resolve(emptyRes),
    ]);

    // Pre-migration graceful fallback if deleted_at/is_active column has not been applied yet
    if (
      (syncParties && isMissingSoftDeleteColError(partyRes.error)) ||
      (syncProducts && (isMissingSoftDeleteColError(prodRes.error) || isMissingSoftDeleteColError(variantRes.error)))
    ) {
      [partyRes, prodRes, variantRes] = await Promise.all([
        syncParties
          ? fetchAllPagedRows((from, to) =>
              client.from('parties').select('*').eq('store_id', targetStoreId).or('is_active.is.null,is_active.eq.true').order('id', { ascending: true }).range(from, to)
            )
          : Promise.resolve(emptyRes),
        syncProducts
          ? fetchAllPagedRows((from, to) =>
              client.from('products').select('*').eq('store_id', targetStoreId).or('is_active.is.null,is_active.eq.true').order('id', { ascending: true }).range(from, to)
            )
          : Promise.resolve(emptyRes),
        syncProducts
          ? fetchAllPagedRows((from, to) =>
              client.from('product_variants').select('*').eq('store_id', targetStoreId).order('id', { ascending: true }).range(from, to)
            )
          : Promise.resolve(emptyRes),
      ]);
    }

    let productsCount = 0;
    let partiesCount = 0;

    // Build canonical product_variants map by product_id
    const variantsByProduct = new Map<string, CachedProductVariant[]>();
    if (syncProducts && !variantRes.error && Array.isArray(variantRes.data)) {
      for (const row of variantRes.data) {
        const v: CachedProductVariant = {
          id: row.id,
          store_id: row.store_id,
          product_id: row.product_id,
          variant_code: row.variant_code || row.sku || undefined,
          variant_type: row.variant_type || 'Standard',
          size: row.size || 'Standard',
          uom: row.uom || 'PCS',
          sku: row.sku || row.variant_code || undefined,
          hsn_code: row.hsn_code || undefined,
          gst_rate: row.gst_rate !== null && row.gst_rate !== undefined ? Number(row.gst_rate) : undefined,
          purchase_rate_paise: Number(row.purchase_rate_paise || 0),
          taxable_rate_paise: Number(row.taxable_rate_paise || 0),
          memo_rate_paise: Number(row.memo_rate_paise || 0),
          current_stock_base_qty: Number(row.current_stock_base_qty || 0),
          is_hidden: row.is_hidden === true,
          is_active: row.is_active !== false,
          deleted_at: row.deleted_at ?? null,
        };
        const list = variantsByProduct.get(row.product_id) || [];
        list.push(v);
        variantsByProduct.set(row.product_id, list);
      }
    }

    const db = await getDB();

    // Full reconciliation on parties (even when empty []) so deleted parties never resurrect from IndexedDB
    if (syncParties && !partyRes.error && Array.isArray(partyRes.data)) {
      const tx = db.transaction('parties', 'readwrite');
      await tx.store.clear();
      for (const row of partyRes.data) {
        const rawOpening = Number(row.opening_balance_paise || 0);
        const party: CachedParty = {
          id: row.id,
          store_id: row.store_id,
          code: row.code,
          ac_code: row.ac_code || undefined,
          short_code: row.short_code || undefined,
          name: row.name,
          display_name: row.display_name || row.trade_name || row.name,
          legal_name: row.legal_name || row.name,
          trade_name: row.trade_name || row.display_name || row.name,
          gst_status: row.gst_status || 'ACTIVE',
          gst_type: row.gst_type || (row.gstin ? 'Regular' : 'Unregistered'),
          einvoice_enabled: Boolean(row.einvoice_enabled),
          logo_url: row.logo_url || undefined,
          party_type: row.party_type || row.account_type || 'CUSTOMER',
          account_type: row.account_type || row.party_type || 'CUSTOMER',
          group_name: row.group_name || 'Sundry Debtors',
          category: row.category || undefined,
          goods_or_service: row.goods_or_service || 'GOODS',
          grade: row.grade || '0',
          account_status: row.account_status || (row.is_blacklisted ? 'BLACKLISTED' : 'OPEN'),
          marathi_enabled: Boolean(row.marathi_enabled),
          marname: row.marname || undefined,
          mar_address: row.mar_address || undefined,
          gstin: row.gstin || undefined,
          pan_no: row.pan_no || undefined,
          gid_no: row.gid_no || undefined,
          fssai_no: row.fssai_no || undefined,
          firm_reg_no: row.firm_reg_no || undefined,
          tcs_applicable: row.tcs_applicable || 'No',
          phone: row.phone || undefined,
          whatsapp_no: row.whatsapp_no || row.phone || undefined,
          email: row.email || undefined,
          address_line1: row.address_line1 || undefined,
          address_line2: row.address_line2 || undefined,
          office_address: row.office_address || row.address_line1 || undefined,
          residence_address: row.residence_address || undefined,
          city: row.city || undefined,
          district_id: row.district_id || undefined,
          district_name: row.district_name || undefined,
          state: row.state || undefined,
          state_code: row.state_code || '27',
          pincode: row.pincode || undefined,
          billing_address: row.billing_address || undefined,
          shipping_same_as_billing: row.shipping_same_as_billing ?? true,
          shipping_address: row.shipping_address || undefined,
          main_area: row.main_area || undefined,
          area_id: row.area_id || undefined,
          area_name: row.area_name || undefined,
          booking_station: row.booking_station || undefined,
          opening_balance_paise: rawOpening,
          opening_balance_type: row.opening_balance_type === 'CR' || rawOpening < 0 ? 'CR' : 'DR',
          credit_limit_paise: Number(row.credit_limit_paise || 0),
          credit_limit_days: Number(row.credit_limit_days ?? row.credit_days ?? 0),
          current_balance_paise: Number(row.current_balance_paise || 0),
          credit_days: Number(row.credit_days ?? row.credit_limit_days ?? 0),
          followup_days: Number(row.followup_days || 0),
          tips: row.tips || undefined,
          credit_hold: Boolean(row.credit_hold),
          credit_hold_reason: row.credit_hold_reason || undefined,
          is_blacklisted: Boolean(row.is_blacklisted || row.account_status === 'BLACKLISTED'),
          blacklist_reason: row.blacklist_reason || undefined,
          pricing_tier: row.pricing_tier || 'RETAILER',
          default_salesman_id: row.default_salesman_id || undefined,
          contacts_json: row.contacts_json || undefined,
          bank_details: row.bank_details || undefined,
          logistics_details: row.logistics_details || undefined,
          site_details: Array.isArray(row.site_details) ? row.site_details : undefined,
          other_details: row.other_details || undefined,
          documents_meta: Array.isArray(row.documents_meta) ? row.documents_meta : undefined,
          vehicle_names: Array.isArray(row.vehicle_names) ? row.vehicle_names : undefined,
          promotional_prefs: row.promotional_prefs || undefined,
          last_followup_at: row.last_followup_at || undefined,
          last_followup_channel: row.last_followup_channel || undefined,
          last_followup_note: row.last_followup_note || undefined,
        };
        await tx.store.put(party);
        partiesCount++;
      }
      await tx.done;
    }

    // Guarded reconciliation on products (never clear IndexedDB unless BOTH products & variants succeeded)
    if (syncProducts && !prodRes.error && Array.isArray(prodRes.data) && !variantRes.error && Array.isArray(variantRes.data)) {
      const existingProds = await db.getAll('products');
      const prodMap = new Map(existingProds.map((p) => [p.id, p]));
      const tx = db.transaction('products', 'readwrite');
      await tx.store.clear();
      for (const row of prodRes.data) {
        const existing = prodMap.get(row.id);
        const tiers = existing?.tiers || [
          {
            uom_id: row.base_uom_id || 'e0000000-0000-0000-0000-000000000001',
            uom_code: 'PCS',
            uom_name: 'Piece',
            tier_level: 1,
            conversion_multiplier: 1,
            wholesale_price_paise: Number(row.taxable_rate_paise || 9000),
            retail_price_paise: Number(row.memo_rate_paise || 10500),
            mrp_paise: 12000,
            taxable_rate_paise: Number(row.taxable_rate_paise || 9000),
            memo_rate_paise: Number(row.memo_rate_paise || 10500),
            is_default_sales_uom: true,
          },
        ];
        const prod: CachedProduct = {
          id: row.id,
          category_id: row.category_id || undefined,
          category_name: row.category_name || undefined,
          item_code: row.item_code || row.sku || undefined,
          sku: row.item_code || row.sku,
          name: row.name,
          hsn_code: row.hsn_code || '85390000',
          gst_rate: Number(row.gst_rate ?? 18),
          base_uom_id: row.base_uom_id || 'e0000000-0000-0000-0000-000000000001',
          base_uom_code: existing?.base_uom_code || 'PCS',
          current_stock_base_qty: Number(row.current_stock_base_qty || 0),
          taxable_rate_paise: Number(row.taxable_rate_paise || 0),
          memo_rate_paise: Number(row.memo_rate_paise || 0),
          purchase_rate_paise: Number(row.purchase_rate_paise || 0),
          reorder_level_qty: Number(row.reorder_level_qty || 10),
          default_godown_id: row.default_godown_id || undefined,
          is_active: row.is_active !== false,
          deleted_at: row.deleted_at ?? null,
          sizes: [],
          variants: variantsByProduct.get(row.id) || [],
          tiers,
        };
        await tx.store.put(prod);
        productsCount++;
      }
      await tx.done;
    }

    const partySynced = !syncParties || (!partyRes.error && Array.isArray(partyRes.data));
    const prodSynced =
      !syncProducts ||
      (!prodRes.error && Array.isArray(prodRes.data) && !variantRes.error && Array.isArray(variantRes.data));
    return { productsCount, partiesCount, synced: partySynced && prodSynced };
  } catch (err) {
    console.warn('Could not sync master data from Supabase:', err);
    return { productsCount: 0, partiesCount: 0, synced: false };
  }
  };

  const promise = runSync().finally(() => {
    inFlightMasterSyncs.delete(dedupeKey);
  });
  inFlightMasterSyncs.set(dedupeKey, promise);
  return promise;
}

// ----------------------------------------------------------------------------
// Authoritative Atomic Delete Helpers (Zero Blind Optimistic Deletes)
// ----------------------------------------------------------------------------
function formatSupabaseError(err: any): string {
  if (!err) return 'Unknown database error';
  const parts = [err.code, err.message, err.details, err.hint].filter(Boolean);
  return parts.length > 0 ? parts.join(' — ') : String(err);
}

function isRpcMissingError(err: any, rpcName: string): boolean {
  const msg = `${err?.message || ''} ${err?.details || ''}`.toLowerCase();
  return err?.code === 'PGRST202' || msg.includes(`could not find the function public.${rpcName.toLowerCase()}`);
}

export async function deleteProductAtomic(
  productId: string,
  explicitStoreId?: string
): Promise<AtomicDeleteResult> {
  const targetStoreId = getActiveStoreIdFallback(explicitStoreId);

  if (!isSupabaseConfigured() || !supabase) {
    await removeCachedProductLocal(productId);
    return { success: true, mode: 'LOCAL', deleted_id: productId };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      success: false,
      error: 'Cannot delete catalog items while offline. Connect to Supabase to confirm deletion.',
    };
  }

  try {
    const { data, error } = await supabase.rpc('delete_product_atomic', {
      p_store_id: targetStoreId,
      p_product_id: productId,
    });

    if (!error && data?.success) {
      await removeCachedProductLocal(productId);
      return {
        success: true,
        mode: data.mode || 'SOFT',
        deleted_id: data.deleted_id || productId,
      };
    }

    if (error && !isRpcMissingError(error, 'delete_product_atomic')) {
      return { success: false, code: error.code, error: formatSupabaseError(error) };
    }

    // Verified fallback only if migration 1003 RPC has not been pushed yet
    const { data: hardDeleted, error: hardErr } = await supabase
      .from('products')
      .delete()
      .eq('id', productId)
      .eq('store_id', targetStoreId)
      .select('id');

    if (!hardErr && hardDeleted && hardDeleted.length > 0) {
      await removeCachedProductLocal(productId);
      return { success: true, mode: 'HARD', deleted_id: productId };
    }

    // FK restricted -> verified soft-delete
    const { data: softDeleted, error: softErr } = await supabase
      .from('products')
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq('id', productId)
      .eq('store_id', targetStoreId)
      .select('id');

    if (!softErr && softDeleted && softDeleted.length > 0) {
      await removeCachedProductLocal(productId);
      return { success: true, mode: 'SOFT', deleted_id: productId };
    }

    return {
      success: false,
      code: (softErr || hardErr || error)?.code,
      error: formatSupabaseError(softErr || hardErr || error || { message: '0 rows affected by server delete.' }),
    };
  } catch (err: any) {
    return { success: false, error: formatSupabaseError(err) };
  }
}

export async function deleteProductsBulkAtomic(
  productIds: string[],
  explicitStoreId?: string
): Promise<AtomicDeleteResult> {
  const uniqueIds = Array.from(new Set(productIds.filter(Boolean)));
  if (uniqueIds.length === 0) {
    return { success: false, error: 'No items selected.' };
  }

  const targetStoreId = getActiveStoreIdFallback(explicitStoreId);

  if (!isSupabaseConfigured() || !supabase) {
    await removeCachedProductsLocal(uniqueIds);
    return { success: true, mode: 'LOCAL', deleted_ids: uniqueIds };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      success: false,
      error: 'Cannot bulk-delete catalog items while offline. Connect to Supabase to confirm deletion.',
    };
  }

  try {
    const { data, error } = await supabase.rpc('delete_products_bulk_atomic', {
      p_store_id: targetStoreId,
      p_product_ids: uniqueIds,
    });

    if (!error && data?.success) {
      const confirmedIds: string[] = Array.isArray(data.deleted_ids) ? data.deleted_ids : uniqueIds;
      await removeCachedProductsLocal(confirmedIds);
      return {
        success: true,
        deleted_ids: confirmedIds,
      };
    }

    if (error && !isRpcMissingError(error, 'delete_products_bulk_atomic')) {
      return { success: false, code: error.code, error: formatSupabaseError(error) };
    }

    // Verified per-item fallback if RPC missing
    const confirmedIds: string[] = [];
    for (const id of uniqueIds) {
      const res = await deleteProductAtomic(id, targetStoreId);
      if (!res.success) {
        if (confirmedIds.length > 0) {
          await removeCachedProductsLocal(confirmedIds);
        }
        return {
          success: false,
          deleted_ids: confirmedIds,
          code: res.code,
          error: res.error || `Failed deleting product ${id}`,
        };
      }
      confirmedIds.push(id);
    }

    return { success: true, deleted_ids: confirmedIds };
  } catch (err: any) {
    return { success: false, error: formatSupabaseError(err) };
  }
}

export async function deletePartyAtomic(
  partyId: string,
  explicitStoreId?: string
): Promise<AtomicDeleteResult> {
  const targetStoreId = getActiveStoreIdFallback(explicitStoreId);

  if (!isSupabaseConfigured() || !supabase) {
    await removeCachedPartyLocal(partyId);
    return { success: true, mode: 'LOCAL', deleted_id: partyId };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return {
      success: false,
      error: 'Cannot delete party accounts while offline. Connect to Supabase to confirm deletion.',
    };
  }

  try {
    const { data, error } = await supabase.rpc('delete_party_atomic', {
      p_store_id: targetStoreId,
      p_party_id: partyId,
    });

    if (!error && data?.success) {
      await removeCachedPartyLocal(partyId);
      return {
        success: true,
        mode: data.mode || 'SOFT',
        deleted_id: data.deleted_id || partyId,
      };
    }

    if (error && !isRpcMissingError(error, 'delete_party_atomic')) {
      return { success: false, code: error.code, error: formatSupabaseError(error) };
    }

    // Verified fallback if RPC missing
    const { data: hardDeleted, error: hardErr } = await supabase
      .from('parties')
      .delete()
      .eq('id', partyId)
      .eq('store_id', targetStoreId)
      .select('id');

    if (!hardErr && hardDeleted && hardDeleted.length > 0) {
      await removeCachedPartyLocal(partyId);
      return { success: true, mode: 'HARD', deleted_id: partyId };
    }

    const { data: softDeleted, error: softErr } = await supabase
      .from('parties')
      .update({ is_active: false, account_status: 'CLOSED', updated_at: new Date().toISOString() })
      .eq('id', partyId)
      .eq('store_id', targetStoreId)
      .select('id');

    if (!softErr && softDeleted && softDeleted.length > 0) {
      await removeCachedPartyLocal(partyId);
      return { success: true, mode: 'SOFT', deleted_id: partyId };
    }

    return {
      success: false,
      code: (softErr || hardErr || error)?.code,
      error: formatSupabaseError(softErr || hardErr || error || { message: '0 rows affected deleting party.' }),
    };
  } catch (err: any) {
    return { success: false, error: formatSupabaseError(err) };
  }
}

export async function deleteWarehouseAtomic(
  warehouseId: string,
  explicitStoreId?: string
): Promise<AtomicDeleteResult> {
  const targetStoreId = getActiveStoreIdFallback(explicitStoreId);

  if (!isSupabaseConfigured() || !supabase) {
    return { success: true, mode: 'LOCAL', deleted_id: warehouseId };
  }

  try {
    const { data, error } = await supabase.rpc('delete_warehouse_atomic', {
      p_store_id: targetStoreId,
      p_warehouse_id: warehouseId,
    });
    if (!error && data?.success) {
      return { success: true, mode: data.mode || 'SOFT', deleted_id: data.deleted_id || warehouseId };
    }
    if (error && !isRpcMissingError(error, 'delete_warehouse_atomic')) {
      return { success: false, code: error.code, error: formatSupabaseError(error) };
    }

    const { data: rows, error: delErr } = await supabase
      .from('warehouses')
      .update({ is_active: false })
      .eq('id', warehouseId)
      .eq('store_id', targetStoreId)
      .select('id');

    if (!delErr && rows && rows.length > 0) {
      return { success: true, mode: 'SOFT', deleted_id: warehouseId };
    }
    return {
      success: false,
      code: (delErr || error)?.code,
      error: formatSupabaseError(delErr || error || { message: '0 rows affected deleting godown.' }),
    };
  } catch (err: any) {
    return { success: false, error: formatSupabaseError(err) };
  }
}

export async function deleteStaffMemberAtomic(
  staffId: string,
  explicitStoreId?: string
): Promise<AtomicDeleteResult> {
  const targetStoreId = getActiveStoreIdFallback(explicitStoreId);

  if (!isSupabaseConfigured() || !supabase) {
    return { success: true, mode: 'LOCAL', deleted_id: staffId };
  }

  try {
    const { data, error } = await supabase.rpc('delete_staff_member_atomic', {
      p_store_id: targetStoreId,
      p_staff_id: staffId,
    });
    if (!error && data?.success) {
      return { success: true, mode: data.mode || 'SOFT', deleted_id: data.deleted_id || staffId };
    }
    if (error && !isRpcMissingError(error, 'delete_staff_member_atomic')) {
      return { success: false, code: error.code, error: formatSupabaseError(error) };
    }

    const { data: rows, error: delErr } = await supabase
      .from('staff_members')
      .update({ is_active: false, updated_at: new Date().toISOString() })
      .eq('id', staffId)
      .eq('store_id', targetStoreId)
      .select('id');

    if (!delErr && rows && rows.length > 0) {
      return { success: true, mode: 'SOFT', deleted_id: staffId };
    }
    return {
      success: false,
      code: (delErr || error)?.code,
      error: formatSupabaseError(delErr || error || { message: '0 rows affected removing staff.' }),
    };
  } catch (err: any) {
    return { success: false, error: formatSupabaseError(err) };
  }
}

// ----------------------------------------------------------------------------
// Offline Invoicing Queue & Sync Engine
// ----------------------------------------------------------------------------
export interface SyncedInvoiceSummary {
  local_id: string;
  invoice_id?: string;
  server_invoice_number: string;
  client_ref?: string;
}

export interface SyncBatchResult {
  synced: number;
  failed: number;
  errors: string[];
  syncedInvoices: SyncedInvoiceSummary[];
}

// Mutex chain to prevent overlapping concurrent sync batches from double-submitting
let syncQueueChain: Promise<void> = Promise.resolve();

export async function queueOfflineInvoice(payload: any, autoSync: boolean = true): Promise<string> {
  const db = await getDB();
  const local_id = 'OFFLINE-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7);
  const enrichedPayload = {
    ...payload,
    idempotency_key: payload?.idempotency_key || generateUUID(),
    client_bill_id: payload?.client_bill_id || local_id,
    client_ref: payload?.client_ref || payload?.invoice_number || local_id,
  };
  const record: OfflineInvoiceRecord = {
    local_id,
    created_at: new Date().toISOString(),
    sync_status: 'PENDING',
    payload: enrichedPayload,
  };
  await db.put('offline_invoices', record);

  // Notify header sync indicator immediately
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('mas-invoice-created', { detail: { local_id, payload: enrichedPayload } }));
    window.dispatchEvent(new CustomEvent('mas-sync-updated', { detail: { local_id } }));
  }

  // Trigger sync in background immediately if requested and online
  if (autoSync && typeof navigator !== 'undefined' && navigator.onLine) {
    syncPendingInvoices().then(() => {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(new CustomEvent('mas-sync-updated', { detail: { local_id } }));
      }
    }).catch((err) => console.warn('Background invoice sync:', err));
  }

  return local_id;
}

export function matchesOfflineInvoiceStore(record: OfflineInvoiceRecord, storeId?: string | null): boolean {
  if (!storeId) return true;
  const recStoreId = record.payload?.store_id || INITIAL_MOCK_STORE.id;
  return recStoreId === storeId;
}

export function isPermanentSyncRejection(errorMessage?: string | null): boolean {
  if (!errorMessage) return false;
  return /READ_ONLY_SUPPORT_MODE|IDOR_BLOCKED|FORBIDDEN|LICENSE_LOCKED|SUSPENDED|REVOKED|RESTRICTED|DOUBLE_ENTRY_IMBALANCE|GST_|FY_LOCKED|PERIOD_LOCKED|CREDIT_HOLD|BLACKLISTED|Valid .* UUID is required|Cannot create invoice|\[P0001\]/i.test(
    errorMessage
  );
}

export async function getAllOfflineInvoices(storeId?: string | null): Promise<OfflineInvoiceRecord[]> {
  try {
    const db = await getDB();
    const all = await db.getAll('offline_invoices');
    return storeId ? all.filter((item) => matchesOfflineInvoiceStore(item, storeId)) : all;
  } catch (err) {
    console.error('Error fetching all offline invoices:', err);
    return [];
  }
}

export async function getPendingOfflineInvoices(storeId?: string | null): Promise<OfflineInvoiceRecord[]> {
  try {
    const db = await getDB();
    const pending = await db.getAllFromIndex('offline_invoices', 'by-status', 'PENDING');
    return storeId ? pending.filter((item) => matchesOfflineInvoiceStore(item, storeId)) : pending;
  } catch (err) {
    return [];
  }
}

export async function resolveStoreCounterCashPartyId(storeId: string): Promise<string | null> {
  if (!supabase || !storeId) return null;
  try {
    const { data } = await supabase
      .from('parties')
      .select('id, code, name, is_cash_counter')
      .eq('store_id', storeId)
      .eq('is_active', true)
      .is('deleted_at', null)
      .or('is_cash_counter.eq.true,code.eq.CASH-COUNTER,code.eq.CUST-CASH')
      .limit(1)
      .maybeSingle();
    if (data?.id) return data.id;
  } catch {
    // fallback below
  }
  return null;
}

async function runSyncPendingInvoicesInternal(
  retryFailed: boolean = true,
  storeId?: string | null
): Promise<SyncBatchResult> {
  if ((typeof navigator !== 'undefined' && !navigator.onLine) || !isSupabaseConfigured() || !supabase) {
    return { synced: 0, failed: 0, errors: [], syncedInvoices: [] };
  }

  const activeStoreFilter = storeId ?? (typeof window !== 'undefined' ? localStorage.getItem('mas_active_store_id') : null);
  const db = await getDB();
  let pending = await db.getAllFromIndex('offline_invoices', 'by-status', 'PENDING');
  if (retryFailed) {
    try {
      const failedList = await db.getAllFromIndex('offline_invoices', 'by-status', 'FAILED');
      if (failedList.length > 0) {
        pending = [...pending, ...failedList];
      }
    } catch (e) {
      // index query fallback
    }
  }

  if (activeStoreFilter) {
    pending = pending.filter((item) => matchesOfflineInvoiceStore(item, activeStoreFilter));
  }

  if (pending.length === 0) return { synced: 0, failed: 0, errors: [], syncedInvoices: [] };

  let synced = 0;
  let failed = 0;
  const errors: string[] = [];
  const syncedInvoices: SyncedInvoiceSummary[] = [];

  for (const item of pending) {
    const targetStoreId = item.payload?.store_id || INITIAL_MOCK_STORE.id;
    try {
      // 0. Ensure stable idempotency keys & client_ref exist BEFORE calling RPC (protects retries)
      const idempotencyKey = item.payload?.idempotency_key || item.local_id;
      const clientBillId = item.payload?.client_bill_id || item.local_id;
      const clientRef = item.payload?.client_ref || item.payload?.invoice_number || item.local_id;
      if (
        !item.payload?.idempotency_key ||
        !item.payload?.client_bill_id ||
        !item.payload?.client_ref
      ) {
        item.payload = {
          ...item.payload,
          idempotency_key: idempotencyKey,
          client_bill_id: clientBillId,
          client_ref: clientRef,
        };
        await db.put('offline_invoices', item);
      }

      // 1. Ensure billed products belong to targetStoreId (skip redundant cross-store upsert)
      if (item.payload && Array.isArray(item.payload.items)) {
        for (const it of item.payload.items) {
          if (it.variant_id && !isValidUUID(it.variant_id)) it.variant_id = null;
          if (it.size_id && !isValidUUID(it.size_id)) it.size_id = null;

          if (isValidUUID(it.product_id)) {
            const { data: prodExists } = await supabase
              .from('products')
              .select('id')
              .eq('id', it.product_id)
              .eq('store_id', targetStoreId)
              .maybeSingle();

            if (!prodExists) {
              const localProd = await db.get('products', it.product_id);
              if (
                localProd &&
                isValidUUID(localProd.id) &&
                (!localProd.store_id || localProd.store_id === targetStoreId)
              ) {
                const { error: prodSyncErr } = await supabase.from('products').upsert({
                  id: localProd.id,
                  store_id: targetStoreId,
                  item_code: localProd.item_code || localProd.sku || null,
                  sku: localProd.item_code || localProd.sku,
                  name: localProd.name,
                  hsn_code: localProd.hsn_code || '85390000',
                  gst_rate: localProd.gst_rate ?? 18,
                  base_uom_id:
                    localProd.base_uom_id && localProd.base_uom_id.length === 36
                      ? localProd.base_uom_id
                      : getUomIdByCode(localProd.base_uom_code),
                  current_stock_base_qty: Math.max(0, localProd.current_stock_base_qty),
                  is_active: true,
                }, { onConflict: 'id' });
                if (prodSyncErr) {
                  throw new Error(`Offline invoice product sync failed: ${formatSupabaseError(prodSyncErr)}`);
                }

                const targetVarId = isValidUUID(it.variant_id)
                  ? it.variant_id
                  : isValidUUID(it.size_id)
                  ? it.size_id
                  : null;
                if (targetVarId && localProd.variants) {
                  const localVar = localProd.variants.find((v) => v.id === targetVarId);
                  if (localVar && isValidUUID(localVar.id)) {
                    const { error: varSyncErr } = await supabase.from('product_variants').upsert({
                      id: localVar.id,
                      store_id: targetStoreId,
                      product_id: localProd.id,
                      variant_code: localVar.variant_code || localVar.sku || null,
                      variant_type: localVar.variant_type || 'Standard',
                      size: localVar.size || 'Standard',
                      uom: localVar.uom || localProd.base_uom_code || 'PCS',
                      sku: localVar.variant_code || localVar.sku || null,
                      hsn_code: localVar.hsn_code || localProd.hsn_code || '',
                      gst_rate: localVar.gst_rate ?? localProd.gst_rate ?? 0,
                      purchase_rate_paise: localVar.purchase_rate_paise || 0,
                      taxable_rate_paise: localVar.taxable_rate_paise || 0,
                      memo_rate_paise: localVar.memo_rate_paise || 0,
                      current_stock_base_qty: Math.max(0, localVar.current_stock_base_qty),
                    }, { onConflict: 'id' });
                    if (varSyncErr) {
                      throw new Error(`Offline invoice variant sync failed: ${formatSupabaseError(varSyncErr)}`);
                    }
                  }
                }
              }
            }
          }
        }
      }

      // 2. Ensure customer party belongs to targetStoreId (repair cross-store Counter Cash placeholder if needed)
      if (item.payload && item.payload.party_id && isValidUUID(item.payload.party_id)) {
        const isCounterCashHint =
          item.payload.party_id === 'f0000000-0000-0000-0000-000000000003' ||
          /^(CASH-COUNTER|CUST-CASH)$/i.test(String(item.payload.party_code || '')) ||
          /^counter\s+cash(\s+customer)?$/i.test(String(item.payload.party_name || '').trim()) ||
          /^walk-?in\s+counter\s+customer$/i.test(String(item.payload.party_name || '').trim());

        const { data: existingPartyForStore } = await supabase
          .from('parties')
          .select('id')
          .eq('id', item.payload.party_id)
          .eq('store_id', targetStoreId)
          .maybeSingle();

        if (!existingPartyForStore) {
          if (isCounterCashHint) {
            const storeCashPartyId = await resolveStoreCounterCashPartyId(targetStoreId);
            if (storeCashPartyId) {
              item.payload = {
                ...item.payload,
                party_id: storeCashPartyId,
                party_code: item.payload.party_code || 'CASH-COUNTER',
                party_name: item.payload.party_name || 'Counter Cash Customer',
              };
              await db.put('offline_invoices', item);
            }
          } else {
            const localParty = await db.get('parties', item.payload.party_id);
            if (localParty && (!localParty.store_id || localParty.store_id === targetStoreId)) {
              const { error: partySyncErr } = await supabase.from('parties').upsert({
                id: localParty.id,
                store_id: targetStoreId,
                code: localParty.code,
                name: localParty.name,
                trade_name: localParty.trade_name || localParty.name,
                party_type: localParty.party_type || 'CUSTOMER',
                phone: localParty.phone || null,
                gstin: localParty.gstin || null,
                district_id: isValidUUID(localParty.district_id) ? localParty.district_id : null,
                district_name: localParty.district_name || null,
                area_id: isValidUUID(localParty.area_id) ? localParty.area_id : null,
                area_name: localParty.area_name || null,
                credit_limit_days: localParty.credit_limit_days || 0,
                credit_limit_paise: localParty.credit_limit_paise || 0,
                current_balance_paise: localParty.current_balance_paise || 0,
                state_code: localParty.state_code || '27',
              }, { onConflict: 'id' });
              if (partySyncErr) {
                throw new Error(`Offline invoice party sync failed: ${formatSupabaseError(partySyncErr)}`);
              }
            }
          }
        }
      }

      // 3. Execute ACID atomic invoice stored procedure (server assigns authoritative sequential number)
      const { data, error } = await supabase.rpc('create_invoice_atomic', {
        p_payload: item.payload,
      });

      if (error) {
        item.last_sync_error = {
          code: error.code,
          message: error.message || 'RPC invocation failed',
          details: error.details,
          hint: error.hint,
        };
        throw new Error(
          `${error.code ? `[${error.code}] ` : ''}${error.message || error.details || error.hint || JSON.stringify(error)}`
        );
      }

      // Immediately delete synced bill from IndexedDB so it never lingers with an outdated preview number
      await db.delete('offline_invoices', item.local_id);
      synced++;
      syncedInvoices.push({
        local_id: item.local_id,
        invoice_id: data?.invoice_id,
        server_invoice_number: data?.invoice_number || item.payload?.invoice_number || item.local_id,
        client_ref: clientRef,
      });
    } catch (err: any) {
      const errMsg = err?.message || err?.details || err?.hint || String(err);
      console.error(`Failed to sync invoice ${item.local_id}:`, errMsg);
      item.sync_status = 'FAILED';
      item.error_message = errMsg;
      if (!item.last_sync_error) {
        item.last_sync_error = {
          code: err?.code || 'ERR_SYNC',
          message: errMsg,
          details: err?.details,
          hint: err?.hint,
        };
      }
      await db.put('offline_invoices', item);
      failed++;
      errors.push(`${item.payload?.invoice_number || item.local_id}: ${errMsg}`);
    }
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('mas-sync-updated', { detail: { synced, failed, errors, syncedInvoices } }));
    if (synced > 0) {
      window.dispatchEvent(new CustomEvent('mas-financial-invalidated', { detail: { synced, syncedInvoices, timestamp: Date.now() } }));
    }
  }

  return { synced, failed, errors, syncedInvoices };
}

export function syncPendingInvoices(
  retryFailed: boolean = true,
  storeId?: string | null
): Promise<SyncBatchResult> {
  const resultPromise = syncQueueChain.then(() => runSyncPendingInvoicesInternal(retryFailed, storeId));
  syncQueueChain = resultPromise.then(
    () => undefined,
    () => undefined
  );
  return resultPromise;
}

export async function retrySyncOfflineInvoice(local_id: string): Promise<{ success: boolean; error?: string; server_invoice_number?: string }> {
  try {
    const db = await getDB();
    const item = await db.get('offline_invoices', local_id);
    if (!item) return { success: false, error: 'Offline invoice record not found.' };

    // Auto-repair payment math and attach idempotency metadata if missing
    if (item.payload) {
      const grandTotal = Number(item.payload.grand_total_paise || item.payload.total_paise || 0);
      const paid = Number(item.payload.paid_amount_paise || 0);
      const clampedPaid = Math.min(Math.max(0, paid), grandTotal);
      item.payload.paid_amount_paise = clampedPaid;
      item.payload.balance_amount_paise = Math.max(0, grandTotal - clampedPaid);
      item.payload.payment_status = clampedPaid >= grandTotal ? 'PAID' : (clampedPaid > 0 ? 'PARTIAL' : 'UNPAID');
      item.payload.idempotency_key = item.payload.idempotency_key || item.local_id;
      item.payload.client_bill_id = item.payload.client_bill_id || item.local_id;
      item.payload.client_ref = item.payload.client_ref || item.payload.invoice_number || item.local_id;
    }

    item.sync_status = 'PENDING';
    item.error_message = undefined;
    item.last_sync_error = undefined;
    await db.put('offline_invoices', item);

    const result = await syncPendingInvoices(true, item.payload?.store_id || undefined);
    const matchedSuccess = result.syncedInvoices.find((s) => s.local_id === local_id);
    if (matchedSuccess) {
      return { success: true, server_invoice_number: matchedSuccess.server_invoice_number };
    }

    const updatedItem = await db.get('offline_invoices', local_id);
    if (!updatedItem) {
      return { success: true };
    }
    return {
      success: false,
      error: updatedItem.last_sync_error?.message || updatedItem.error_message || result.errors[0] || 'Sync retry failed.',
    };
  } catch (err: any) {
    console.error('Error in retrySyncOfflineInvoice:', err);
    return { success: false, error: err?.message || String(err) };
  }
}

export async function repairAndRetryAllOfflineInvoices(storeId?: string | null): Promise<SyncBatchResult> {
  try {
    const db = await getDB();
    const allInvoices = await db.getAll('offline_invoices');

    for (const item of allInvoices) {
      if (storeId && !matchesOfflineInvoiceStore(item, storeId)) continue;
      if (item.sync_status === 'FAILED' || item.sync_status === 'PENDING') {
        if (item.payload) {
          const grandTotal = Number(item.payload.grand_total_paise || item.payload.total_paise || 0);
          const paid = Number(item.payload.paid_amount_paise || 0);
          const clampedPaid = Math.min(Math.max(0, paid), grandTotal);
          item.payload.paid_amount_paise = clampedPaid;
          item.payload.balance_amount_paise = Math.max(0, grandTotal - clampedPaid);
          item.payload.payment_status = clampedPaid >= grandTotal ? 'PAID' : (clampedPaid > 0 ? 'PARTIAL' : 'UNPAID');
          item.payload.idempotency_key = item.payload.idempotency_key || item.local_id;
          item.payload.client_bill_id = item.payload.client_bill_id || item.local_id;
          item.payload.client_ref = item.payload.client_ref || item.payload.invoice_number || item.local_id;
        }
        item.sync_status = 'PENDING';
        item.error_message = undefined;
        item.last_sync_error = undefined;
        await db.put('offline_invoices', item);
      }
    }

    return await syncPendingInvoices(true, storeId);
  } catch (err: any) {
    console.error('Error in repairAndRetryAllOfflineInvoices:', err);
    return { synced: 0, failed: 0, errors: [err?.message || String(err)], syncedInvoices: [] };
  }
}

export async function discardAllFailedOfflineInvoices(storeId?: string | null): Promise<number> {
  try {
    const db = await getDB();
    const allInvoices = await db.getAll('offline_invoices');
    let discardedCount = 0;

    for (const item of allInvoices) {
      if (storeId && !matchesOfflineInvoiceStore(item, storeId)) continue;
      if (item.sync_status === 'FAILED') {
        await db.delete('offline_invoices', item.local_id);
        discardedCount++;
      }
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('mas-sync-updated', { detail: { discardedCount } }));
    }
    return discardedCount;
  } catch (err) {
    console.error('Error in discardAllFailedOfflineInvoices:', err);
    return 0;
  }
}

export async function discardOfflineInvoice(local_id: string): Promise<void> {
  try {
    const db = await getDB();
    await db.delete('offline_invoices', local_id);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('mas-sync-updated', { detail: { local_id, discarded: true } }));
    }
  } catch (err) {
    console.error('Error discarding offline invoice:', err);
  }
}

// ----------------------------------------------------------------------------
// Active Billing Draft
// ----------------------------------------------------------------------------
export async function saveActiveBillingDraft(data: any): Promise<void> {
  try {
    const db = await getDB();
    await db.put('drafts', {
      id: 'active_bill',
      saved_at: new Date().toISOString(),
      data,
    });
  } catch (e) {
    // Ignore draft persistence failure
  }
}

export async function getActiveBillingDraft(): Promise<any | null> {
  try {
    const db = await getDB();
    const draft = await db.get('drafts', 'active_bill');
    return draft ? draft.data : null;
  } catch (e) {
    return null;
  }
}

export async function clearActiveBillingDraft(): Promise<void> {
  try {
    const db = await getDB();
    await db.delete('drafts', 'active_bill');
  } catch (e) {
    // Ignore
  }
}

export async function saveDuplicateBillingDraft(data: any): Promise<void> {
  try {
    const db = await getDB();
    await db.put('drafts', {
      id: 'duplicate_bill',
      saved_at: new Date().toISOString(),
      data,
    });
  } catch (e) {
    // Ignore duplicate draft persistence failure
  }
}

export async function getDuplicateBillingDraft(): Promise<any | null> {
  try {
    const db = await getDB();
    const draft = await db.get('drafts', 'duplicate_bill');
    return draft ? draft.data : null;
  } catch (e) {
    return null;
  }
}

export async function clearDuplicateBillingDraft(): Promise<void> {
  try {
    const db = await getDB();
    await db.delete('drafts', 'duplicate_bill');
  } catch (e) {
    // Ignore
  }
}
