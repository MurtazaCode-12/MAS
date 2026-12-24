import Decimal from 'decimal.js';
import { openDB, DBSchema, IDBPDatabase } from 'idb';
import { supabase, isSupabaseConfigured } from './supabase';
import { INITIAL_MOCK_STORE } from './mock-data';
import {
  formatUserError,
  isAuthExpiredError,
  isNetworkOfflineError,
} from './format-user-error';
import { sanitizeInvoiceSyncPayload, logMasSyncError } from './invoice-sync-sanitizer';
import { stripPartyCodePrefix } from './party-name';
import { mergeTypeAndSize } from './item-display';
import {
  computeSignedStockReversalDelta,
  emitInvoicesDeleted,
  isLocalOnlyInvoiceRecord,
} from './invoice-delete-events';
export { isNetworkOfflineError, sanitizeInvoiceSyncPayload, logMasSyncError };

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
  default_mrp_discount_percent?: number;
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
  mrp_paise?: number;
  mrp_discount_percent?: number;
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
  mrp_paise?: number;
  mrp_discount_percent?: number;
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

export interface CachedRoute {
  id: string;
  store_id?: string;
  code?: string;
  name: string;
  description?: string;
  assigned_salesman?: string;
  area_id?: string | null;
  area_ids: string[];
  is_active?: boolean;
  deleted_at?: string | null;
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
  mrp_paise?: number;
  mrp_discount_percent?: number;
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
  phones?: string[];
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
  route_id?: string;
  main_area?: string;
  area_id?: string;
  area_name?: string;
  booking_station?: string;
  transport_name?: string;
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
  salesperson_id?: string;
  salesperson_name?: string;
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
  is_system_cash?: boolean;
  is_cash_counter?: boolean;
  last_followup_channel?: 'WHATSAPP' | 'EMAIL' | string;
  last_followup_note?: string;
}

export function isSystemCashParty(party?: {
  is_system_cash?: boolean | null;
  is_cash_counter?: boolean | null;
  name?: string | null;
  code?: string | null;
} | null): boolean {
  if (!party) return false;
  if (party.is_system_cash === true || party.is_cash_counter === true) return true;
  const upperName = String(party.name || '').trim().toUpperCase();
  if (upperName === 'CASH' || upperName === 'COUNTER CASH' || upperName === 'COUNTER CASH CUSTOMER') {
    return true;
  }
  const upperCode = String(party.code || '').trim().toUpperCase();
  return upperCode === 'CASH-COUNTER' || upperCode === 'CUST-CASH';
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

export type SyncQueueEntityType =
  | 'party'
  | 'party_opening_bill'
  | 'product'
  | 'product_size'
  | 'product_variant'
  | 'invoice'
  | 'invoice_update'
  | 'invoice_delete'
  | 'receipt_voucher'
  | 'b2b_document'
  | 'store_memo_pins';

export type SyncQueueStatus = 'pending' | 'failed';

export interface OfflineSessionSnapshot {
  id: 'session_snapshot';
  user_id: string;
  email: string;
  full_name?: string;
  phone?: string;
  username?: string;
  role?: string;
  auth_mode?: 'STANDARD' | 'STAFF_SIMPLE';
  app_metadata?: { is_super_admin?: boolean };
  active_store_id?: string;
  store?: any;
  stores_list?: any[];
  entitlement_overrides?: any[];
  store_settings?: any;
  onboarding_completed: boolean;
  is_read_only_support_mode?: boolean;
  active_support_session?: any;
  verified_at: string;
}

export interface LocalBackupRecord {
  backup_id: string;
  store_id: string;
  store_name: string;
  trigger: 'DAILY_AUTO' | 'PRE_BULK_IMPORT' | 'MANUAL';
  created_at: string;
  backup_date: string;
  file_name?: string;
  byte_size?: number;
  counts: {
    parties: number;
    party_opening_bills: number;
    areas: number;
    products: number;
    product_sizes: number;
    invoices: number;
    invoice_items: number;
    payments: number;
    pending_sync_queue: number;
  };
  snapshot_json: string;
}

export interface PendingSyncQueueRecord {
  queue_id: string;
  store_id: string;
  entity_type: SyncQueueEntityType;
  entity_id: string;
  entity_label?: string;
  payload: Record<string, any>;
  status: SyncQueueStatus;
  retry_count: number;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  reconcile_bill_ids?: string[];
  local_party?: CachedParty;
  local_product?: CachedProduct;
  local_variant?: CachedProductVariant;
  local_opening_bill?: PartyOpeningBill;
  local_invoice?: OfflineInvoiceRecord;
  sanitized_healed?: boolean;
}

export interface FlushQueueResult {
  synced: number;
  syncedParties: number;
  syncedProducts: number;
  syncedInvoices?: number;
  syncedInvoiceSummaries?: SyncedInvoiceSummary[];
  pending: number;
  failed: number;
  offline: boolean;
  blockedReason?: string;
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
  pending_sync_queue: {
    key: string;
    value: PendingSyncQueueRecord;
    indexes: { 'by-store': string; 'by-status': string; 'by-created': string };
  };
  offline_auth: {
    key: string;
    value: OfflineSessionSnapshot;
  };
  cached_invoices: {
    key: string;
    value: any;
    indexes: { 'by-store': string; 'by-date': string };
  };
  cached_payments: {
    key: string;
    value: any;
    indexes: { 'by-store': string; 'by-invoice': string };
  };
  cached_areas: {
    key: string;
    value: CachedArea;
    indexes: { 'by-store': string };
  };
  cached_store_settings: {
    key: string;
    value: { store_id: string; updated_at: string; settings: any };
  };
  local_backups: {
    key: string;
    value: LocalBackupRecord;
    indexes: { 'by-store': string; 'by-created': string };
  };
  b2b_documents: {
    key: string;
    value: Record<string, any>;
    indexes: { 'by-store': string; 'by-type': string };
  };
}

const DB_NAME = 'mas_accounting_offline_db';
const DB_VERSION = 4;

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

        // Store-scoped dependency-ordered master sync queue
        if (!db.objectStoreNames.contains('pending_sync_queue')) {
          const qStore = db.createObjectStore('pending_sync_queue', { keyPath: 'queue_id' });
          qStore.createIndex('by-store', 'store_id');
          qStore.createIndex('by-status', 'status');
          qStore.createIndex('by-created', 'created_at');
        }

        // v3: Non-secret 14-day offline session snapshot (never stores tokens/passwords)
        if (!db.objectStoreNames.contains('offline_auth')) {
          db.createObjectStore('offline_auth', { keyPath: 'id' });
        }

        // v3: Cached server invoices for true offline Register, 3 Ledgers & Backups
        if (!db.objectStoreNames.contains('cached_invoices')) {
          const ciStore = db.createObjectStore('cached_invoices', { keyPath: 'id' });
          ciStore.createIndex('by-store', 'store_id');
          ciStore.createIndex('by-date', 'invoice_date');
        }

        // v3: Cached payments for offline Customer/Area/Salesperson Ledgers & Backups
        if (!db.objectStoreNames.contains('cached_payments')) {
          const cpStore = db.createObjectStore('cached_payments', { keyPath: 'id' });
          cpStore.createIndex('by-store', 'store_id');
          cpStore.createIndex('by-invoice', 'invoice_id');
        }

        // v3: Cached areas for offline Area Ledger & Party forms
        if (!db.objectStoreNames.contains('cached_areas')) {
          const caStore = db.createObjectStore('cached_areas', { keyPath: 'id' });
          caStore.createIndex('by-store', 'store_id');
        }

        // v3: Cached store settings
        if (!db.objectStoreNames.contains('cached_store_settings')) {
          db.createObjectStore('cached_store_settings', { keyPath: 'store_id' });
        }

        // v3: Rolling 3-copy local store backup snapshots (Web IndexedDB mirror)
        if (!db.objectStoreNames.contains('local_backups')) {
          const lbStore = db.createObjectStore('local_backups', { keyPath: 'backup_id' });
          lbStore.createIndex('by-store', 'store_id');
          lbStore.createIndex('by-created', 'created_at');
        }

        // v4: Non-posting B2B Documents (Quotations, Proforma, PO, Customer PO)
        if (!db.objectStoreNames.contains('b2b_documents')) {
          const b2bStore = db.createObjectStore('b2b_documents', { keyPath: 'id' });
          b2bStore.createIndex('by-store', 'store_id');
          b2bStore.createIndex('by-type', 'doc_type');
        }
      },
    });
  }
  return dbPromise;
}

// ----------------------------------------------------------------------------
// Store-Scoped Write Lock Guard (Read-Only Support / Restricted / Suspended)
// ----------------------------------------------------------------------------
const storeWriteLockReasons = new Map<string, string>();

export function setStoreWriteLock(storeId: string, reason: string | null): void {
  if (!storeId) return;
  if (reason) {
    storeWriteLockReasons.set(storeId, reason);
  } else {
    storeWriteLockReasons.delete(storeId);
  }
}

export function getStoreWriteLock(storeId?: string): string | null {
  if (!storeId) return null;
  return storeWriteLockReasons.get(storeId) || null;
}

export function assertMasterWriteAllowed(storeId: string, overrideReason?: string | null): void {
  const reason = overrideReason || getStoreWriteLock(storeId);
  if (reason) {
    throw new Error(reason);
  }
}

// ----------------------------------------------------------------------------
// Pure Dependency Ordering, Sanitization & Merge Helpers (Testable in Node)
// ----------------------------------------------------------------------------
export const SYNC_DEPENDENCY_ORDER: Record<SyncQueueEntityType, number> = {
  party: 1,
  party_opening_bill: 2,
  product: 3,
  product_size: 4,
  product_variant: 4,
  invoice: 5,
  invoice_update: 6,
  invoice_delete: 7,
  receipt_voucher: 8,
  b2b_document: 9,
  store_memo_pins: 10,
};

export const OFFLINE_AUTH_MAX_AGE_MS = 14 * 24 * 60 * 60 * 1000; // 14 days

export function isOfflineSnapshotValid(
  snap: Partial<OfflineSessionSnapshot> | null | undefined,
  nowMs: number = Date.now()
): boolean {
  if (!snap || !snap.user_id || !snap.verified_at) return false;
  const verifiedMs = Date.parse(snap.verified_at);
  if (!Number.isFinite(verifiedMs)) return false;
  const ageMs = nowMs - verifiedMs;
  return ageMs >= 0 && ageMs <= OFFLINE_AUTH_MAX_AGE_MS;
}

export async function saveOfflineSessionSnapshot(
  snap: Omit<OfflineSessionSnapshot, 'id'>
): Promise<void> {
  if (typeof window === 'undefined' || !snap.user_id) return;
  try {
    const db = await getDB();
    const existing = await db.get('offline_auth', 'session_snapshot');
    const cleanSnap: OfflineSessionSnapshot = {
      ...(existing || {}),
      ...snap,
      id: 'session_snapshot',
      app_metadata: snap.app_metadata
        ? { is_super_admin: Boolean(snap.app_metadata.is_super_admin) }
        : existing?.app_metadata,
      verified_at: snap.verified_at || new Date().toISOString(),
    };
    await db.put('offline_auth', cleanSnap);
  } catch (err) {
    console.warn('[MAS OfflineAuth] Could not save offline snapshot:', err);
  }
}

export async function mergeOfflineSessionStoreSnapshot(patch: {
  user_id?: string;
  active_store_id?: string;
  store?: any;
  stores_list?: any[];
  entitlement_overrides?: any[];
  store_settings?: any;
  is_read_only_support_mode?: boolean;
  active_support_session?: any;
  onboarding_completed?: boolean;
}): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    const db = await getDB();
    const existing = await db.get('offline_auth', 'session_snapshot');
    if (!existing && !patch.user_id) return;
    const nextSnap: OfflineSessionSnapshot = {
      ...(existing || {
        id: 'session_snapshot',
        user_id: patch.user_id || '',
        email: '',
        onboarding_completed: true,
        verified_at: new Date().toISOString(),
      }),
      ...patch,
      id: 'session_snapshot',
      onboarding_completed:
        typeof patch.onboarding_completed === 'boolean'
          ? patch.onboarding_completed
          : existing?.onboarding_completed ?? true,
    };
    await db.put('offline_auth', nextSnap);
  } catch {
    // Non-blocking snapshot merge
  }
}

export async function getOfflineSessionSnapshot(): Promise<OfflineSessionSnapshot | null> {
  if (typeof window === 'undefined') return null;
  try {
    const db = await getDB();
    const snap = await db.get('offline_auth', 'session_snapshot');
    return snap || null;
  } catch {
    return null;
  }
}

export async function clearOfflineSessionSnapshot(): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    const db = await getDB();
    await db.delete('offline_auth', 'session_snapshot');
  } catch {
    // Ignore storage delete errors on signout
  }
}

export async function cacheServerInvoicesForOffline(
  storeId: string,
  invoices: any[]
): Promise<void> {
  if (!storeId || !Array.isArray(invoices) || typeof window === 'undefined') return;
  try {
    const db = await getDB();
    const tx = db.transaction('cached_invoices', 'readwrite');
    for (const inv of invoices) {
      if (!inv?.id) continue;
      await tx.store.put({
        ...inv,
        store_id: inv.store_id || storeId,
      });
    }
    await tx.done;
  } catch {
    // Non-blocking cache warm
  }
}

export async function getCachedServerInvoicesForOffline(storeId?: string): Promise<any[]> {
  if (typeof window === 'undefined') return [];
  try {
    const db = await getDB();
    if (storeId) {
      return await db.getAllFromIndex('cached_invoices', 'by-store', storeId);
    }
    return await db.getAll('cached_invoices');
  } catch {
    return [];
  }
}

export async function upsertCachedInvoiceAfterSync(params: {
  storeId: string;
  localId: string;
  idempotencyKey?: string;
  serverInvoiceId?: string;
  serverInvoiceNumber: string;
  payload: any;
}): Promise<void> {
  if (typeof window === 'undefined') return;
  try {
    const db = await getDB();
    const tx = db.transaction('cached_invoices', 'readwrite');
    // Remove stale local_id or temporary OFFLINE-* records matching this invoice
    await tx.store.delete(params.localId).catch(() => undefined);
    if (params.idempotencyKey) {
      await tx.store.delete(params.idempotencyKey).catch(() => undefined);
    }
    const existingAll = await tx.store.index('by-store').getAll(params.storeId);
    for (const row of existingAll) {
      if (
        (params.idempotencyKey && row.idempotency_key === params.idempotencyKey) ||
        row.local_id === params.localId ||
        row.client_bill_id === params.localId ||
        (params.payload?.invoice_number &&
          String(row.invoice_number || '').startsWith('OFFLINE-') &&
          row.invoice_number === params.payload.invoice_number)
      ) {
        await tx.store.delete(row.id);
      }
    }

    const finalId = params.serverInvoiceId && isValidUUID(params.serverInvoiceId)
      ? params.serverInvoiceId
      : params.localId;
    await tx.store.put({
      ...params.payload,
      id: finalId,
      store_id: params.storeId,
      invoice_number: params.serverInvoiceNumber,
      idempotency_key: params.idempotencyKey || params.payload?.idempotency_key,
      status: 'ACTIVE',
      is_pending_sync: false,
      sync_status: 'SYNCED',
      created_at: params.payload?.created_at || new Date().toISOString(),
    });
    await tx.done;
  } catch {
    // Non-blocking cache update
  }
}

export async function cacheServerPaymentsForOffline(
  storeId: string,
  payments: any[]
): Promise<void> {
  if (!storeId || !Array.isArray(payments) || typeof window === 'undefined') return;
  try {
    const db = await getDB();
    const tx = db.transaction('cached_payments', 'readwrite');
    for (const p of payments) {
      if (!p?.id) continue;
      await tx.store.put({
        ...p,
        store_id: p.store_id || storeId,
      });
    }
    await tx.done;
  } catch {
    // Non-blocking cache warm
  }
}

export async function getCachedServerPaymentsForOffline(storeId?: string): Promise<any[]> {
  if (typeof window === 'undefined') return [];
  try {
    const db = await getDB();
    if (storeId) {
      return await db.getAllFromIndex('cached_payments', 'by-store', storeId);
    }
    return await db.getAll('cached_payments');
  } catch {
    return [];
  }
}

export async function cacheServerAreasForOffline(
  storeId: string,
  areas: CachedArea[]
): Promise<void> {
  if (!storeId || !Array.isArray(areas) || typeof window === 'undefined') return;
  try {
    const db = await getDB();
    const tx = db.transaction('cached_areas', 'readwrite');
    for (const a of areas) {
      if (!a?.id) continue;
      await tx.store.put({
        ...a,
        store_id: a.store_id || storeId,
      });
    }
    await tx.done;
  } catch {
    // Non-blocking cache warm
  }
}

export async function getCachedServerAreasForOffline(storeId?: string): Promise<CachedArea[]> {
  if (typeof window === 'undefined') return [];
  try {
    const db = await getDB();
    if (storeId) {
      return await db.getAllFromIndex('cached_areas', 'by-store', storeId);
    }
    return await db.getAll('cached_areas');
  } catch {
    return [];
  }
}

export function mapOfflineInvoiceToLedgerRow(off: OfflineInvoiceRecord): any {
  const p = off.payload || {};
  const totalPaise = Number(p.grand_total_paise ?? p.total_paise ?? 0);
  const isCredit = p.payment_mode === 'CREDIT';
  const rawPaid = Number(p.paid_amount_paise ?? (isCredit ? 0 : totalPaise));
  const paidPaise = Math.min(Math.max(0, rawPaid), totalPaise);
  const balPaise = Math.max(0, totalPaise - paidPaise);
  const payStatus = p.payment_status || (balPaise <= 0 ? 'PAID' : paidPaise > 0 ? 'PARTIAL' : 'UNPAID');

  return {
    id: off.local_id,
    idempotency_key: p.idempotency_key || null,
    invoice_number: p.invoice_number || off.local_id,
    invoice_type: p.invoice_type === 'PAKKA_GST' ? 'PAKKA_GST' : 'KACCHA_ESTIMATE',
    invoice_date: p.invoice_date || (off.created_at ? off.created_at.slice(0, 10) : new Date().toISOString().slice(0, 10)),
    due_date: p.due_date || null,
    party_id: p.party_id || '',
    party_name: p.party_name || null,
    total_paise: totalPaise,
    paid_amount_paise: paidPaise,
    balance_amount_paise: balPaise,
    payment_status: payStatus,
    status: 'ACTIVE',
    is_converted: false,
    converted_invoice_id: null,
    salesperson_id: p.salesperson_id || null,
    salesperson_name: p.salesperson_name || null,
    created_at: off.created_at || new Date().toISOString(),
  };
}

export async function mergePendingOfflineInvoicesForLedger(
  storeId: string,
  baseInvoices: any[]
): Promise<any[]> {
  try {
    const offList = await getAllOfflineInvoices(storeId);
    if (!offList || offList.length === 0) return baseInvoices;
    const seenNums = new Set(baseInvoices.map((i) => String(i?.invoice_number || '').trim()).filter(Boolean));
    const seenIdemp = new Set(baseInvoices.map((i) => String(i?.idempotency_key || '').trim()).filter(Boolean));
    const extra: any[] = [];
    for (const off of offList) {
      const mapped = mapOfflineInvoiceToLedgerRow(off);
      const idemp = String(mapped.idempotency_key || '').trim();
      const invNo = String(mapped.invoice_number || '').trim();
      if ((idemp && seenIdemp.has(idemp)) || (invNo && seenNums.has(invNo))) {
        continue;
      }
      extra.push(mapped);
    }
    return [...baseInvoices, ...extra];
  } catch {
    return baseInvoices;
  }
}

export async function getOfflineLedgerDataset(storeId: string): Promise<{
  areas: Array<{ id: string; name: string }>;
  rawParties: CachedParty[];
  parties: any[];
  invoices: any[];
  payments: any[];
}> {
  const [allParties, cachedInvoices, cachedPayments, cachedAreas, pendingQueue] = await Promise.all([
    getCachedParties(),
    getCachedServerInvoicesForOffline(storeId),
    getCachedServerPaymentsForOffline(storeId),
    getCachedServerAreasForOffline(storeId),
    getPendingSyncQueueItems(storeId),
  ]);

  const activeCachedInvoices = (cachedInvoices || []).filter((inv: any) => {
    const st = String(inv?.status || 'ACTIVE').toUpperCase();
    return st !== 'VOIDED' && st !== 'CANCELLED';
  });

  const pendingReceiptPayments = (pendingQueue || [])
    .filter((q: any) => q?.entity_type === 'receipt_voucher' && q?.sync_status !== 'SYNCED')
    .map((q: any) => {
      const p = q.payload || {};
      const discSum = Array.isArray(p.allocations)
        ? p.allocations.reduce((s: number, a: any) => s + Math.max(0, Math.round(Number(a?.discount_paise || 0))), 0)
        : 0;
      return {
        id: q.entity_id || q.queue_id,
        party_id: p.party_id,
        payment_number: `OFF-RCPT-${String(q.idempotency_key || '').slice(0, 6).toUpperCase()}`,
        payment_date: p.receipt_date || new Date().toISOString().split('T')[0],
        amount_paise: Math.max(0, Math.round(Number(p.net_total_paise || 0))),
        discount_paise: discSum,
        payment_mode: p.payment_mode || 'CASH',
        notes: p.narration || null,
        status: 'ACTIVE',
      };
    });

  const rawParties = allParties.filter((p) => !storeId || !p.store_id || p.store_id === storeId);
  const invoices = await mergePendingOfflineInvoicesForLedger(storeId, activeCachedInvoices);

  return {
    areas: cachedAreas
      .filter((a) => a.is_active !== false)
      .map((a) => ({ id: a.id, name: a.name }))
      .sort((a, b) => a.name.localeCompare(b.name)),
    rawParties,
    parties: rawParties,
    invoices,
    payments: [...(cachedPayments || []), ...pendingReceiptPayments],
  };
}

export async function cacheStoreSettingsForOffline(storeId: string, settings: any): Promise<void> {
  if (!storeId || !settings || typeof window === 'undefined') return;
  try {
    const db = await getDB();
    await db.put('cached_store_settings', {
      store_id: storeId,
      updated_at: new Date().toISOString(),
      settings,
    });
  } catch {
    // Non-blocking cache warm
  }
}

export async function getCachedStoreSettingsForOffline(storeId: string): Promise<any | null> {
  if (!storeId || typeof window === 'undefined') return null;
  try {
    const db = await getDB();
    const row = await db.get('cached_store_settings', storeId);
    return row?.settings || null;
  } catch {
    return null;
  }
}

const LOCAL_QUEUE_METADATA_KEYS = new Set([
  'queue_id',
  'sync_status',
  'retry_count',
  'last_error',
  'status',
  'local_party',
  'local_product',
  'local_variant',
  'local_opening_bill',
  'local_invoice',
  'reconcile_bill_ids',
  'opening_bills',
  'variants',
  'sizes',
  'tiers',
]);

export function sanitizeSupabaseUpsertPayload<T extends Record<string, any>>(
  payload: T
): Record<string, any> {
  const clean: Record<string, any> = {};
  for (const [k, v] of Object.entries(payload || {})) {
    if (LOCAL_QUEUE_METADATA_KEYS.has(k)) continue;
    clean[k] = v;
  }
  return clean;
}

export function sortQueueItemsByDependency(
  items: PendingSyncQueueRecord[]
): PendingSyncQueueRecord[] {
  return [...items].sort((a, b) => {
    const rankA = SYNC_DEPENDENCY_ORDER[a.entity_type] ?? 99;
    const rankB = SYNC_DEPENDENCY_ORDER[b.entity_type] ?? 99;
    if (rankA !== rankB) return rankA - rankB;
    const tA = Date.parse(a.created_at || '') || 0;
    const tB = Date.parse(b.created_at || '') || 0;
    if (tA !== tB) return tA - tB;
    return a.queue_id.localeCompare(b.queue_id);
  });
}

export function mergePendingQueueIntoParties(
  serverParties: CachedParty[],
  queueItems: PendingSyncQueueRecord[],
  storeId: string
): CachedParty[] {
  const map = new Map<string, CachedParty>();
  for (const p of serverParties) {
    map.set(p.id, p);
  }
  const scopedSorted = sortQueueItemsByDependency(
    (queueItems || []).filter((q) => q.store_id === storeId)
  );
  for (const q of scopedSorted) {
    if (q.entity_type === 'party' && q.local_party) {
      const existing = map.get(q.local_party.id);
      map.set(q.local_party.id, {
        ...(existing || {}),
        ...q.local_party,
        store_id: storeId,
      });
    } else if (q.entity_type === 'party_opening_bill' && q.local_opening_bill) {
      const parent = map.get(q.local_opening_bill.party_id);
      if (parent) {
        const prevBills = Array.isArray(parent.opening_bills) ? [...parent.opening_bills] : [];
        const idx = prevBills.findIndex((b) => b.id === q.local_opening_bill!.id);
        if (idx >= 0) {
          prevBills[idx] = q.local_opening_bill;
        } else {
          prevBills.push(q.local_opening_bill);
        }
        map.set(parent.id, { ...parent, opening_bills: prevBills });
      }
    }
  }
  return Array.from(map.values());
}

export function mergePendingQueueIntoProducts(
  serverProducts: CachedProduct[],
  queueItems: PendingSyncQueueRecord[],
  storeId: string
): CachedProduct[] {
  const map = new Map<string, CachedProduct>();
  for (const p of serverProducts) {
    map.set(p.id, { ...p, sizes: [] });
  }
  const scopedSorted = sortQueueItemsByDependency(
    (queueItems || []).filter((q) => q.store_id === storeId)
  );
  for (const q of scopedSorted) {
    if (q.entity_type === 'product' && q.local_product) {
      const existing = map.get(q.local_product.id);
      const mergedVariantMap = new Map<string, CachedProductVariant>();
      for (const v of existing?.variants || []) {
        mergedVariantMap.set(v.id, v);
      }
      for (const v of q.local_product.variants || []) {
        mergedVariantMap.set(v.id, { ...v, product_id: q.local_product.id, store_id: storeId });
      }
      map.set(q.local_product.id, {
        ...(existing || {}),
        ...q.local_product,
        sizes: [],
        variants: Array.from(mergedVariantMap.values()),
      });
    } else if (q.entity_type === 'product_variant' && q.local_variant) {
      const parent = map.get(q.local_variant.product_id);
      if (parent) {
        const prevVars = Array.isArray(parent.variants) ? [...parent.variants] : [];
        const nextVar = { ...q.local_variant, store_id: storeId };
        const idx = prevVars.findIndex((v) => v.id === nextVar.id);
        if (idx >= 0) {
          prevVars[idx] = nextVar;
        } else {
          prevVars.push(nextVar);
        }
        map.set(parent.id, { ...parent, sizes: [], variants: prevVars });
      }
    }
  }
  return Array.from(map.values());
}

function createTimeoutSignal(ms: number): { signal: AbortSignal; cleanup: () => void } {
  if (typeof AbortSignal !== 'undefined' && typeof (AbortSignal as any).timeout === 'function') {
    return { signal: (AbortSignal as any).timeout(ms), cleanup: () => {} };
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new Error('TimeoutError: Request timed out')), ms);
  return {
    signal: controller.signal,
    cleanup: () => clearTimeout(timer),
  };
}

let lastOfflineToastAt = 0;
function emitSyncToast(
  type: 'info' | 'success' | 'error' | 'warning',
  message: string,
  options?: { debounceOffline?: boolean }
): void {
  if (typeof window === 'undefined') return;
  if (options?.debounceOffline) {
    const now = Date.now();
    if (now - lastOfflineToastAt < 15000) return;
    lastOfflineToastAt = now;
  }
  window.dispatchEvent(new CustomEvent('mas-sync-toast', { detail: { type, message, timestamp: Date.now() } }));
}

function emitMasterQueueUpdated(detail?: Record<string, any>): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent('mas-master-queue-updated', { detail: detail || {} }));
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

function isFiniteNumericInput(val: unknown): boolean {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return false;
  if (typeof val === 'number') return Number.isFinite(val);
  try {
    const trimmed = String(val).trim();
    if (!trimmed) return false;
    return new Decimal(trimmed).isFinite();
  } catch {
    return false;
  }
}

export function sanitizePaise(val: unknown): number {
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') return 0;
  try {
    const raw =
      typeof val === 'bigint'
        ? val.toString()
        : typeof val === 'string'
        ? val.trim()
        : val;
    if (raw === '' || raw === null || raw === undefined) return 0;
    if (typeof raw === 'number' && !Number.isFinite(raw)) return 0;
    const d = new Decimal(raw as Decimal.Value);
    if (!d.isFinite()) return 0;
    const rounded = d.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber();
    return Object.is(rounded, -0) ? 0 : rounded;
  } catch {
    return 0;
  }
}

export function sanitizeNumber(val: unknown, fallback = 0): number {
  const safeFallback = Number.isFinite(fallback) ? (Object.is(fallback, -0) ? 0 : fallback) : 0;
  if (val === null || val === undefined || val === '' || typeof val === 'boolean') {
    return safeFallback;
  }
  try {
    const raw =
      typeof val === 'bigint'
        ? val.toString()
        : typeof val === 'string'
        ? val.trim()
        : val;
    if (raw === '' || raw === null || raw === undefined) return safeFallback;
    if (typeof raw === 'number' && !Number.isFinite(raw)) return safeFallback;
    const d = new Decimal(raw as Decimal.Value);
    if (!d.isFinite()) return safeFallback;
    const num = d.toNumber();
    return Object.is(num, -0) ? 0 : num;
  } catch {
    return safeFallback;
  }
}

export function sanitizeProductPayload(
  product: Record<string, any>,
  variants?: Array<Record<string, any>> | null,
  explicitStoreId?: string
): Record<string, any> {
  const variantList = Array.isArray(variants)
    ? variants
    : Array.isArray(product?.variants)
    ? product.variants
    : [];
  const firstVisibleVariant =
    variantList.find((v) => v && !v.is_hidden && !v.deleted_at && v.is_active !== false) ||
    variantList[0] ||
    null;

  const targetStoreId = getActiveStoreIdFallback(explicitStoreId || product?.store_id);
  const rawVarTax =
    firstVisibleVariant?.taxable_rate_paise ??
    firstVisibleVariant?.rate ??
    firstVisibleVariant?.retail_price_paise;
  const rawParentTax = product?.taxable_rate_paise ?? product?.retail_price_paise;

  const taxablePaise =
    isFiniteNumericInput(rawParentTax) && sanitizePaise(rawParentTax) > 0
      ? Math.max(0, sanitizePaise(rawParentTax))
      : isFiniteNumericInput(rawVarTax)
      ? Math.max(0, sanitizePaise(rawVarTax))
      : Math.max(0, sanitizePaise(rawParentTax));

  const rawVarMemo =
    firstVisibleVariant?.memo_rate_paise ?? firstVisibleVariant?.memo_rate;
  const rawParentMemo = product?.memo_rate_paise;
  const memoPaise =
    isFiniteNumericInput(rawParentMemo) && sanitizePaise(rawParentMemo) > 0
      ? Math.max(0, sanitizePaise(rawParentMemo))
      : isFiniteNumericInput(rawVarMemo) && sanitizePaise(rawVarMemo) > 0
      ? Math.max(0, sanitizePaise(rawVarMemo))
      : isFiniteNumericInput(rawParentMemo) || isFiniteNumericInput(rawVarMemo)
      ? Math.max(0, sanitizePaise(rawParentMemo ?? rawVarMemo))
      : taxablePaise;

  const rawCost =
    product?.last_purchase_cost_paise ??
    product?.purchase_rate_paise ??
    product?.cost_rate_paise ??
    firstVisibleVariant?.purchase_rate_paise ??
    firstVisibleVariant?.cost_rate_paise;
  const lastPurchaseCostPaise = Math.max(0, sanitizePaise(rawCost));

  const rawGst = isFiniteNumericInput(product?.gst_rate)
    ? product.gst_rate
    : firstVisibleVariant?.gst_rate;
  const gstRate = Math.max(0, sanitizeNumber(rawGst, 18));

  const rawMrp = isFiniteNumericInput(product?.mrp_paise) && sanitizePaise(product?.mrp_paise) > 0
    ? product.mrp_paise
    : firstVisibleVariant?.mrp_paise ?? product?.mrp_paise;
  const mrpPaise = Math.max(0, sanitizePaise(rawMrp));

  const rawMrpDisc = isFiniteNumericInput(product?.mrp_discount_percent)
    ? product.mrp_discount_percent
    : firstVisibleVariant?.mrp_discount_percent;
  const mrpDiscountPercent = Math.min(100, Math.max(0, sanitizeNumber(rawMrpDisc, 0)));

  const rawStock = isFiniteNumericInput(product?.current_stock_base_qty)
    ? product.current_stock_base_qty
    : isFiniteNumericInput(product?.stock_qty)
    ? product.stock_qty
    : firstVisibleVariant?.current_stock_base_qty;
  const stockQty = Math.max(0, sanitizeNumber(rawStock, 0));

  const reorderQty = Math.max(0, sanitizeNumber(product?.reorder_level_qty, 10));

  const cleanName = String(product?.name || '').trim() || 'Unnamed Item';
  const cleanCode = product?.item_code || product?.sku || null;
  const cleanSku = String(product?.item_code || product?.sku || cleanName).trim() || 'ITM';
  const cleanHsn =
    String(product?.hsn_code || firstVisibleVariant?.hsn_code || '85390000').trim() ||
    '85390000';
  const baseUomId = isValidUUID(product?.base_uom_id)
    ? product.base_uom_id
    : getUomIdByCode(product?.base_uom_code);

  return sanitizeSupabaseUpsertPayload({
    id: isValidUUID(product?.id) ? product.id : generateUUID(),
    store_id: targetStoreId,
    category_id: isValidUUID(product?.category_id) ? product.category_id : null,
    category_name: product?.category_name || null,
    item_code: cleanCode,
    sku: cleanSku,
    name: cleanName,
    hsn_code: cleanHsn,
    gst_rate: gstRate,
    base_uom_id: baseUomId,
    current_stock_base_qty: stockQty,
    mrp_paise: mrpPaise,
    mrp_discount_percent: mrpDiscountPercent,
    list_price_paise: Math.max(0, sanitizePaise(product?.list_price_paise)),
    taxable_rate_paise: taxablePaise,
    memo_rate_paise: memoPaise,
    last_purchase_cost_paise: lastPurchaseCostPaise,
    reorder_level_qty: reorderQty,
    is_active: product?.is_active !== false,
    deleted_at: null,
  });
}

export function sanitizeVariantPayload(
  variant: Record<string, any>,
  parentProduct?: Record<string, any> | null,
  explicitStoreId?: string,
  index = 0
): Record<string, any> {
  const targetStoreId = getActiveStoreIdFallback(
    explicitStoreId || variant?.store_id || parentProduct?.store_id
  );
  const prodId = isValidUUID(variant?.product_id)
    ? variant.product_id
    : isValidUUID(parentProduct?.id)
    ? parentProduct!.id
    : '';
  const vCode =
    variant?.variant_code ||
    generateVariantCode(parentProduct?.item_code || parentProduct?.sku || 'ITM-0001', index);

  const rawTax =
    variant?.taxable_rate_paise ??
    variant?.rate ??
    variant?.retail_price_paise ??
    parentProduct?.taxable_rate_paise;
  const taxablePaise = Math.max(0, sanitizePaise(rawTax));

  const rawMemo =
    variant?.memo_rate_paise ?? variant?.memo_rate ?? rawTax ?? parentProduct?.memo_rate_paise;
  const memoPaise = Math.max(0, sanitizePaise(rawMemo));

  const rawCost =
    variant?.purchase_rate_paise ??
    variant?.cost_rate_paise ??
    parentProduct?.purchase_rate_paise ??
    parentProduct?.last_purchase_cost_paise;
  const purchasePaise = Math.max(0, sanitizePaise(rawCost));

  const rawMrp = isFiniteNumericInput(variant?.mrp_paise)
    ? variant.mrp_paise
    : parentProduct?.mrp_paise;
  const mrpPaise = Math.max(0, sanitizePaise(rawMrp));

  const rawMrpDisc = isFiniteNumericInput(variant?.mrp_discount_percent)
    ? variant.mrp_discount_percent
    : parentProduct?.mrp_discount_percent;
  const mrpDiscountPercent = Math.min(100, Math.max(0, sanitizeNumber(rawMrpDisc, 0)));

  const rawGst = isFiniteNumericInput(variant?.gst_rate)
    ? variant.gst_rate
    : parentProduct?.gst_rate;
  const gstRate = Math.max(0, sanitizeNumber(rawGst, 18));

  const rawStock = isFiniteNumericInput(variant?.current_stock_base_qty)
    ? variant.current_stock_base_qty
    : variant?.stock_qty;
  const stockQty = Math.max(0, sanitizeNumber(rawStock, 0));

  const unifiedItem = mergeTypeAndSize(
    variant?.variant_type || variant?.type,
    variant?.item_name || variant?.size
  );

  return sanitizeSupabaseUpsertPayload({
    id: isValidUUID(variant?.id) ? variant.id : generateUUID(),
    store_id: targetStoreId,
    product_id: prodId,
    variant_code: vCode,
    variant_type: '',
    size: unifiedItem,
    item_name: unifiedItem,
    uom:
      String(variant?.uom || parentProduct?.base_uom_code || 'PCS').trim().toUpperCase() ||
      'PCS',
    sku: String(variant?.sku || vCode).trim() || vCode,
    hsn_code: String(variant?.hsn_code ?? parentProduct?.hsn_code ?? '').trim(),
    gst_rate: gstRate,
    mrp_paise: mrpPaise,
    mrp_discount_percent: mrpDiscountPercent,
    list_price_paise: Math.max(
      0,
      sanitizePaise(
        isFiniteNumericInput(variant?.list_price_paise)
          ? variant.list_price_paise
          : parentProduct?.list_price_paise
      )
    ),
    purchase_rate_paise: purchasePaise,
    taxable_rate_paise: taxablePaise,
    memo_rate_paise: memoPaise,
    current_stock_base_qty: stockQty,
    is_hidden: Boolean(variant?.is_hidden),
    is_active: variant?.is_active !== false,
    deleted_at: null,
  });
}

export function sanitizePartyPayload(
  party: Record<string, any>,
  explicitStoreId?: string
): Record<string, any> {
  const effectiveStoreId = getActiveStoreIdFallback(explicitStoreId || party?.store_id);
  const rawOpeningMag = sanitizePaise(party?.opening_balance_paise);
  const signedOpeningPaise =
    party?.opening_balance_type === 'CR'
      ? rawOpeningMag === 0
        ? 0
        : -Math.abs(rawOpeningMag)
      : Math.abs(rawOpeningMag);

  const creditLimitPaise = Math.max(0, sanitizePaise(party?.credit_limit_paise));
  const currentBalancePaise = sanitizePaise(party?.current_balance_paise);
  const creditDays = Math.max(
    0,
    Math.trunc(sanitizeNumber(party?.credit_days ?? party?.credit_limit_days, 0))
  );
  const followupDays = Math.max(0, Math.trunc(sanitizeNumber(party?.followup_days, 0)));

  const isCash = Boolean(party?.is_system_cash);
  const partyName =
    stripPartyCodePrefix(String(party?.name || ''), { isSystemCash: isCash }) || 'Unnamed Party';
  const rawDisplayName = String(party?.display_name || '').trim();
  const resolvedDisplayName =
    rawDisplayName && rawDisplayName !== partyName
      ? rawDisplayName
      : party?.trade_name && String(party.trade_name).trim() !== partyName
      ? String(party.trade_name).trim()
      : null;
  const partyCode = String(party?.code || party?.ac_code || '').trim() || `CUST-${Date.now().toString().slice(-4)}`;
  const partyType = party?.party_type || party?.account_type || 'CUSTOMER';
  const accountType = party?.account_type || party?.party_type || 'CUSTOMER';

  const resolvedTransportName =
    String(party?.transport_name || party?.logistics_details?.transporter_name || '').trim() || null;

  return sanitizeSupabaseUpsertPayload({
    id: isValidUUID(party?.id) ? party.id : generateUUID(),
    store_id: effectiveStoreId,
    code: partyCode,
    ac_code: party?.ac_code || null,
    short_code: party?.short_code || null,
    name: partyName,
    display_name: resolvedDisplayName,
    legal_name: party?.legal_name || partyName,
    trade_name: resolvedDisplayName || partyName,
    party_type: partyType,
    account_type: accountType,
    group_name:
      party?.group_name ||
      (accountType === 'SUPPLIER' ? 'Sundry Creditors' : 'Sundry Debtors'),
    category: party?.category || null,
    goods_or_service: party?.goods_or_service || 'GOODS',
    grade: party?.grade || '0',
    account_status:
      party?.account_status || (party?.is_blacklisted ? 'BLACKLISTED' : 'OPEN'),
    marathi_enabled: Boolean(party?.marathi_enabled),
    marname: party?.marname || null,
    mar_address: party?.mar_address || null,
    gst_status: party?.gst_status || 'ACTIVE',
    gst_type: party?.gst_type || (party?.gstin ? 'Regular' : 'Unregistered'),
    einvoice_enabled: Boolean(party?.einvoice_enabled),
    logo_url: party?.logo_url || null,
    gstin: party?.gstin || null,
    pan_no: party?.pan_no || null,
    gid_no: party?.gid_no || null,
    fssai_no: party?.fssai_no || null,
    firm_reg_no: party?.firm_reg_no || null,
    tcs_applicable: party?.tcs_applicable || 'No',
    phone: party?.phone || party?.whatsapp_no || null,
    whatsapp_no: party?.whatsapp_no || party?.phone || null,
    email: party?.email || party?.contacts_json?.accounts_person?.email || null,
    address_line1: party?.address_line1 || party?.office_address || null,
    address_line2: party?.address_line2 || null,
    office_address: party?.office_address || party?.address_line1 || null,
    residence_address: party?.residence_address || null,
    city: party?.city || null,
    state: party?.state || null,
    state_code: party?.state_code || '27',
    pincode: party?.pincode || null,
    billing_address: party?.billing_address || party?.office_address || null,
    shipping_same_as_billing: party?.shipping_same_as_billing ?? true,
    shipping_address: party?.shipping_address || null,
    district_id: isValidUUID(party?.district_id) ? party.district_id : null,
    district_name: party?.district_name || null,
    route_id: isValidUUID(party?.route_id) ? party.route_id : null,
    area_id: isValidUUID(party?.area_id) ? party.area_id : null,
    main_area: party?.main_area || null,
    area_name: party?.area_name || null,
    booking_station:
      party?.booking_station || party?.logistics_details?.booking_station || null,
    transport_name: resolvedTransportName,
    salesperson_id: isValidUUID(party?.salesperson_id) ? party.salesperson_id : (isValidUUID(party?.default_salesman_id) ? party.default_salesman_id : null),
    salesperson_name: String(party?.salesperson_name || '').trim() || null,
    default_salesman_id: isValidUUID(party?.default_salesman_id) ? party.default_salesman_id : (isValidUUID(party?.salesperson_id) ? party.salesperson_id : null),
    opening_balance_paise: signedOpeningPaise,
    opening_balance_type: party?.opening_balance_type || 'DR',
    credit_limit_paise: creditLimitPaise,
    credit_days: creditDays,
    credit_limit_days: creditDays,
    followup_days: followupDays,
    current_balance_paise: currentBalancePaise,
    tips: party?.tips || null,
    credit_hold: Boolean(party?.credit_hold),
    credit_hold_reason: party?.credit_hold_reason || null,
    is_blacklisted: Boolean(
      party?.is_blacklisted || party?.account_status === 'BLACKLISTED'
    ),
    blacklist_reason: party?.blacklist_reason || null,
    is_active: party?.account_status !== 'CLOSE' && party?.is_active !== false,
    deleted_at: null,
    pricing_tier: party?.pricing_tier || 'RETAILER',
    contacts_json: party?.contacts_json || {},
    bank_details: party?.bank_details || {},
    logistics_details: {
      ...(party?.logistics_details || {}),
      transporter_name: resolvedTransportName || undefined,
    },
    site_details: Array.isArray(party?.site_details) ? party.site_details : [],
    other_details: party?.other_details || {},
    documents_meta: Array.isArray(party?.documents_meta) ? party.documents_meta : [],
    vehicle_names: Array.isArray(party?.vehicle_names) ? party.vehicle_names : [],
    promotional_prefs: party?.promotional_prefs || {},
    updated_at: new Date().toISOString(),
  });
}

export function sanitizeOpeningBillPayload(
  b: Record<string, any>,
  partyId?: string,
  explicitStoreId?: string
): Record<string, any> {
  const effectiveStoreId = getActiveStoreIdFallback(explicitStoreId || b?.store_id);
  const originalPaise = Math.max(0, sanitizePaise(b?.original_amount_paise));
  const paidPaise = Math.max(0, sanitizePaise(b?.paid_amount_paise));
  const computedStatus =
    paidPaise >= originalPaise && originalPaise > 0
      ? 'PAID'
      : paidPaise > 0
      ? 'PARTIAL'
      : 'UNPAID';

  return sanitizeSupabaseUpsertPayload({
    id: isValidUUID(b?.id) ? b.id : generateUUID(),
    store_id: effectiveStoreId,
    party_id: isValidUUID(partyId) ? partyId : b?.party_id,
    bill_no: String(b?.bill_no || '').trim() || 'OB-1',
    bill_date: b?.bill_date || new Date().toISOString().split('T')[0],
    due_date: b?.due_date || null,
    scope: b?.scope === 'MEMO' ? 'MEMO' : 'TAX',
    original_amount_paise: originalPaise,
    paid_amount_paise: paidPaise,
    status: computedStatus,
    updated_at: new Date().toISOString(),
  });
}

function buildProductSupabasePayload(
  p: CachedProduct,
  storeId: string
): Record<string, any> {
  return sanitizeProductPayload(p, p.variants, storeId);
}

function buildVariantSupabasePayload(
  v: CachedProductVariant,
  prod: Pick<
    CachedProduct,
    'id' | 'item_code' | 'sku' | 'base_uom_code' | 'hsn_code' | 'gst_rate' | 'taxable_rate_paise' | 'memo_rate_paise' | 'purchase_rate_paise'
  >,
  storeId: string,
  index = 0
): Record<string, any> {
  return sanitizeVariantPayload(v, prod, storeId, index);
}

export async function cacheProducts(
  products: CachedProduct[],
  options?: {
    storeId?: string;
    syncRemote?: boolean;
    replaceAllLocal?: boolean;
    readOnlyReason?: string;
    deferFlush?: boolean;
  }
): Promise<void> {
  const targetStoreId = getActiveStoreIdFallback(options?.storeId);
  const shouldQueueRemote = options?.syncRemote !== false;

  if (shouldQueueRemote) {
    assertMasterWriteAllowed(targetStoreId, options?.readOnlyReason);
  }

  const normalizedProducts: CachedProduct[] = products.map((prod) => {
    const prodUuid = isValidUUID(prod.id) ? prod.id : generateUUID();
    const cleanVariants = prod.variants?.map((v, idx) => {
      const vId = isValidUUID(v.id) ? v.id : generateUUID();
      const sanitizedVar = sanitizeVariantPayload(
        { ...v, id: vId, product_id: prodUuid },
        prod,
        targetStoreId,
        idx
      );
      return {
        ...v,
        id: vId,
        store_id: targetStoreId,
        product_id: prodUuid,
        variant_code: sanitizedVar.variant_code,
        variant_type: sanitizedVar.variant_type,
        size: sanitizedVar.size,
        uom: sanitizedVar.uom,
        sku: sanitizedVar.sku,
        hsn_code: sanitizedVar.hsn_code,
        gst_rate: sanitizedVar.gst_rate,
        mrp_paise: sanitizedVar.mrp_paise,
        mrp_discount_percent: sanitizedVar.mrp_discount_percent,
        purchase_rate_paise: sanitizedVar.purchase_rate_paise,
        taxable_rate_paise: sanitizedVar.taxable_rate_paise,
        memo_rate_paise: sanitizedVar.memo_rate_paise,
        current_stock_base_qty: sanitizedVar.current_stock_base_qty,
      };
    });
    const sanitizedParent = sanitizeProductPayload(prod, cleanVariants, targetStoreId);
    return {
      ...prod,
      id: prodUuid,
      mrp_paise: sanitizedParent.mrp_paise,
      mrp_discount_percent: sanitizedParent.mrp_discount_percent,
      taxable_rate_paise: sanitizedParent.taxable_rate_paise,
      memo_rate_paise: sanitizedParent.memo_rate_paise,
      purchase_rate_paise: sanitizedParent.last_purchase_cost_paise,
      gst_rate: sanitizedParent.gst_rate,
      current_stock_base_qty: sanitizedParent.current_stock_base_qty,
      sizes: [],
      variants: cleanVariants,
    };
  });

  const db = await getDB();
  const prodTx = db.transaction('products', 'readwrite');
  if (options?.replaceAllLocal) {
    await prodTx.store.clear();
  }
  for (const prod of normalizedProducts) {
    await prodTx.store.put(prod);
  }
  await prodTx.done;

  if (shouldQueueRemote && isSupabaseConfigured() && normalizedProducts.length > 0) {
    const nowIso = new Date().toISOString();
    const existingAll = await db.getAllFromIndex('pending_sync_queue', 'by-store', targetStoreId);
    const existingByQueueId = new Map(existingAll.map((item) => [item.queue_id, item]));

    const qTx = db.transaction('pending_sync_queue', 'readwrite');
    for (const p of normalizedProducts) {
      const prodQueueId = `product:${p.id}`;
      const existingProdQ = existingByQueueId.get(prodQueueId);
      await qTx.store.put({
        queue_id: prodQueueId,
        store_id: targetStoreId,
        entity_type: 'product',
        entity_id: p.id,
        entity_label: `${p.item_code || p.sku || 'Item'} — ${p.name}`,
        payload: buildProductSupabasePayload(p, targetStoreId),
        status: 'pending',
        retry_count: 0,
        last_error: null,
        created_at: existingProdQ?.created_at || nowIso,
        updated_at: nowIso,
        local_product: p,
      });

      if (p.variants && p.variants.length > 0) {
        for (let i = 0; i < p.variants.length; i++) {
          const v = p.variants[i];
          const varQueueId = `product_variant:${v.id}`;
          const existingVarQ = existingByQueueId.get(varQueueId);
          await qTx.store.put({
            queue_id: varQueueId,
            store_id: targetStoreId,
            entity_type: 'product_variant',
            entity_id: v.id,
            entity_label: `${p.name} — ${v.variant_type || 'Standard'} (${v.size || 'Standard'})`,
            payload: buildVariantSupabasePayload(v, p, targetStoreId, i),
            status: 'pending',
            retry_count: 0,
            last_error: null,
            created_at: existingVarQ?.created_at || nowIso,
            updated_at: nowIso,
            local_variant: v,
          });
        }
      }
    }
    await qTx.done;

    emitMasterQueueUpdated({ storeId: targetStoreId, action: 'enqueued_products' });

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      emitSyncToast(
        'info',
        'Saved locally — will sync automatically when connection improves.',
        { debounceOffline: true }
      );
    } else if (!options?.deferFlush) {
      void flushPendingSyncQueue(targetStoreId);
    }
  }
}

export async function saveProductSizes(
  productId: string,
  sizes: CachedProductSize[],
  storeId?: string,
  options?: { syncRemote?: boolean; readOnlyReason?: string; deferFlush?: boolean }
): Promise<void> {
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
  await saveProductVariants(productId, mapped, storeId, options);
}

export async function saveProductVariants(
  productId: string,
  variants: CachedProductVariant[],
  storeId?: string,
  options?: { syncRemote?: boolean; readOnlyReason?: string; deferFlush?: boolean }
): Promise<void> {
  const targetStoreId = getActiveStoreIdFallback(storeId);
  const shouldQueueRemote = options?.syncRemote !== false;

  if (shouldQueueRemote) {
    assertMasterWriteAllowed(targetStoreId, options?.readOnlyReason);
  }

  const db = await getDB();
  const prod = await db.get('products', productId);

  const normalizedVariants: CachedProductVariant[] = variants.map((v, idx) => {
    const vId = isValidUUID(v.id) ? v.id : generateUUID();
    const sanitized = sanitizeVariantPayload(
      { ...v, id: vId, product_id: productId },
      prod,
      targetStoreId,
      idx
    );
    return {
      ...v,
      id: vId,
      store_id: targetStoreId,
      product_id: productId,
      variant_code: sanitized.variant_code,
      variant_type: sanitized.variant_type,
      size: sanitized.size,
      uom: sanitized.uom,
      sku: sanitized.sku,
      hsn_code: sanitized.hsn_code,
      gst_rate: sanitized.gst_rate,
      mrp_paise: sanitized.mrp_paise,
      mrp_discount_percent: sanitized.mrp_discount_percent,
      purchase_rate_paise: sanitized.purchase_rate_paise,
      taxable_rate_paise: sanitized.taxable_rate_paise,
      memo_rate_paise: sanitized.memo_rate_paise,
      current_stock_base_qty: sanitized.current_stock_base_qty,
    };
  });

  if (prod) {
    prod.variants = normalizedVariants;
    prod.sizes = [];
    await db.put('products', prod);
  }

  if (shouldQueueRemote && isSupabaseConfigured() && normalizedVariants.length > 0) {
    const nowIso = new Date().toISOString();
    const existingAll = await db.getAllFromIndex('pending_sync_queue', 'by-store', targetStoreId);
    const existingByQueueId = new Map(existingAll.map((item) => [item.queue_id, item]));
    const fallbackProdMeta = prod || {
      id: productId,
      item_code: 'ITM-0001',
      sku: 'ITM-0001',
      base_uom_code: 'PCS',
      hsn_code: '',
      gst_rate: 0,
    };

    const qTx = db.transaction('pending_sync_queue', 'readwrite');
    for (let i = 0; i < normalizedVariants.length; i++) {
      const v = normalizedVariants[i];
      const varQueueId = `product_variant:${v.id}`;
      const existingVarQ = existingByQueueId.get(varQueueId);
      await qTx.store.put({
        queue_id: varQueueId,
        store_id: targetStoreId,
        entity_type: 'product_variant',
        entity_id: v.id,
        entity_label: `${prod?.name || 'Item'} — ${v.variant_type || 'Standard'} (${v.size || 'Standard'})`,
        payload: buildVariantSupabasePayload(v, fallbackProdMeta, targetStoreId, i),
        status: 'pending',
        retry_count: 0,
        last_error: null,
        created_at: existingVarQ?.created_at || nowIso,
        updated_at: nowIso,
        local_variant: v,
      });
    }
    await qTx.done;

    emitMasterQueueUpdated({ storeId: targetStoreId, action: 'enqueued_variants' });

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      emitSyncToast(
        'info',
        'Saved locally — will sync automatically when connection improves.',
        { debounceOffline: true }
      );
    } else if (!options?.deferFlush) {
      void flushPendingSyncQueue(targetStoreId);
    }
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
        const unifiedItem = mergeTypeAndSize(v.variant_type, (v as any).item_name || v.size);
        if (
          !validVarId ||
          v.product_id !== nextProdId ||
          v.size !== unifiedItem ||
          (v.variant_type && v.variant_type !== '')
        ) {
          rowMutated = true;
        }
        return {
          ...v,
          id: validVarId ? v.id : generateUUID(),
          variant_type: '',
          size: unifiedItem,
          item_name: unifiedItem,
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

function buildPartySupabasePayload(
  party: CachedParty,
  effectiveStoreId: string
): Record<string, any> {
  return sanitizePartyPayload(party, effectiveStoreId);
}

function buildOpeningBillSupabasePayload(
  b: PartyOpeningBill,
  partyId: string,
  effectiveStoreId: string
): Record<string, any> {
  return sanitizeOpeningBillPayload(b, partyId, effectiveStoreId);
}

export async function addCachedParty(
  party: CachedParty,
  storeId?: string,
  options?: { syncRemote?: boolean; readOnlyReason?: string; deferFlush?: boolean }
): Promise<void> {
  const effectiveStoreId = getActiveStoreIdFallback(storeId || party.store_id);
  const shouldQueueRemote = options?.syncRemote !== false;

  if (shouldQueueRemote) {
    assertMasterWriteAllowed(effectiveStoreId, options?.readOnlyReason);
  }

  const normalizedPartyId = isValidUUID(party.id) ? party.id : generateUUID();
  const cleanBills: PartyOpeningBill[] = Array.isArray(party.opening_bills)
    ? party.opening_bills
        .filter((b) => b.bill_no.trim() && sanitizePaise(b.original_amount_paise) >= 0)
        .map((b) => ({
          ...b,
          id: isValidUUID(b.id) ? b.id : generateUUID(),
          party_id: normalizedPartyId,
          store_id: effectiveStoreId,
          original_amount_paise: Math.max(0, sanitizePaise(b.original_amount_paise)),
          paid_amount_paise: Math.max(0, sanitizePaise(b.paid_amount_paise)),
        }))
    : [];

  const sanitizedPartyRow = sanitizePartyPayload(
    { ...party, id: normalizedPartyId },
    effectiveStoreId
  );

  const partyWithStore: CachedParty = {
    ...party,
    id: normalizedPartyId,
    store_id: effectiveStoreId,
    opening_balance_paise: sanitizedPartyRow.opening_balance_paise,
    credit_limit_paise: sanitizedPartyRow.credit_limit_paise,
    current_balance_paise: sanitizedPartyRow.current_balance_paise,
    credit_days: sanitizedPartyRow.credit_days,
    credit_limit_days: sanitizedPartyRow.credit_limit_days,
    followup_days: sanitizedPartyRow.followup_days,
    ...(Array.isArray(party.opening_bills) ? { opening_bills: cleanBills } : {}),
  };

  const db = await getDB();
  await db.put('parties', partyWithStore);

  if (shouldQueueRemote && isSupabaseConfigured()) {
    const nowIso = new Date().toISOString();
    const existingAll = await db.getAllFromIndex('pending_sync_queue', 'by-store', effectiveStoreId);
    const existingByQueueId = new Map(existingAll.map((item) => [item.queue_id, item]));

    const qTx = db.transaction('pending_sync_queue', 'readwrite');
    const partyQueueId = `party:${partyWithStore.id}`;
    const existingPartyQ = existingByQueueId.get(partyQueueId);

    // If user removed any previously queued opening bill locally, prune orphaned queue row
    if (Array.isArray(party.opening_bills)) {
      const keepBillSet = new Set(cleanBills.map((b) => b.id));
      for (const existingItem of existingAll) {
        if (
          existingItem.entity_type === 'party_opening_bill' &&
          existingItem.payload?.party_id === partyWithStore.id &&
          !keepBillSet.has(existingItem.entity_id)
        ) {
          await qTx.store.delete(existingItem.queue_id);
        }
      }
    }

    await qTx.store.put({
      queue_id: partyQueueId,
      store_id: effectiveStoreId,
      entity_type: 'party',
      entity_id: partyWithStore.id,
      entity_label: `${partyWithStore.ac_code || partyWithStore.code || 'Party'} — ${partyWithStore.name}`,
      payload: buildPartySupabasePayload(partyWithStore, effectiveStoreId),
      status: 'pending',
      retry_count: 0,
      last_error: null,
      created_at: existingPartyQ?.created_at || nowIso,
      updated_at: nowIso,
      reconcile_bill_ids: Array.isArray(party.opening_bills)
        ? cleanBills.map((b) => b.id)
        : undefined,
      local_party: partyWithStore,
    });

    for (const bill of cleanBills) {
      const billQueueId = `party_opening_bill:${bill.id}`;
      const existingBillQ = existingByQueueId.get(billQueueId);
      await qTx.store.put({
        queue_id: billQueueId,
        store_id: effectiveStoreId,
        entity_type: 'party_opening_bill',
        entity_id: bill.id,
        entity_label: `Opening Bill ${bill.bill_no} (${partyWithStore.name})`,
        payload: buildOpeningBillSupabasePayload(bill, partyWithStore.id, effectiveStoreId),
        status: 'pending',
        retry_count: 0,
        last_error: null,
        created_at: existingBillQ?.created_at || nowIso,
        updated_at: nowIso,
        local_opening_bill: bill,
      });
    }

    await qTx.done;
    emitMasterQueueUpdated({ storeId: effectiveStoreId, action: 'enqueued_party' });

    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      emitSyncToast(
        'info',
        'Saved locally — will sync automatically when connection improves.',
        { debounceOffline: true }
      );
    } else if (!options?.deferFlush) {
      void flushPendingSyncQueue(effectiveStoreId);
    }
  }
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
// Store-Scoped Dependency-Ordered Sync Worker & Queue Helpers
// ----------------------------------------------------------------------------
const inFlightQueueFlushes = new Map<string, Promise<FlushQueueResult>>();
const queueFlushRerunRequested = new Set<string>();
const sleepMs = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function getPendingSyncQueueItems(storeId?: string): Promise<PendingSyncQueueRecord[]> {
  try {
    const targetStoreId = getActiveStoreIdFallback(storeId);
    const db = await getDB();
    const items = await db.getAllFromIndex('pending_sync_queue', 'by-store', targetStoreId);
    return sortQueueItemsByDependency(items);
  } catch (err) {
    console.error('Error reading pending_sync_queue:', err);
    return [];
  }
}

export async function isEntityQueuedInSyncQueue(
  storeId: string,
  refs: { partyId?: string; productIds?: string[]; variantIds?: string[] }
): Promise<{
  blocked: boolean;
  hasPending: boolean;
  hasFailed: boolean;
  blockingLabels: string[];
}> {
  try {
    const items = await getPendingSyncQueueItems(storeId);
    const prodSet = new Set((refs.productIds || []).filter(Boolean));
    const varSet = new Set((refs.variantIds || []).filter(Boolean));

    const matching = items.filter((item) => {
      if (item.entity_type === 'party' && refs.partyId && item.entity_id === refs.partyId) {
        return true;
      }
      if (item.entity_type === 'product' && prodSet.has(item.entity_id)) {
        return true;
      }
      if (
        (item.entity_type === 'product_variant' || item.entity_type === 'product_size') &&
        varSet.has(item.entity_id)
      ) {
        return true;
      }
      return false;
    });

    if (matching.length === 0) {
      return { blocked: false, hasPending: false, hasFailed: false, blockingLabels: [] };
    }

    return {
      blocked: true,
      hasPending: matching.some((m) => m.status === 'pending'),
      hasFailed: matching.some((m) => m.status === 'failed'),
      blockingLabels: matching.map((m) => m.entity_label || m.entity_type),
    };
  } catch {
    return { blocked: false, hasPending: false, hasFailed: false, blockingLabels: [] };
  }
}

export async function generateNextOfflineInvoiceNumber(
  explicitStoreId?: string | null,
  voucherType: 'PAKKA_GST' | 'KACCHA_ESTIMATE' | 'TAX' | 'MEMO' = 'KACCHA_ESTIMATE'
): Promise<string> {
  const isTax = voucherType === 'PAKKA_GST' || voucherType === 'TAX';
  const prefix = isTax ? 'OFFLINE-INV-' : 'LOC-';
  const targetStoreId = getActiveStoreIdFallback(explicitStoreId || undefined);

  let maxNum = 0;
  try {
    const db = await getDB();
    const [offList, cachedList, qList] = await Promise.all([
      db.getAll('offline_invoices'),
      db.getAllFromIndex('cached_invoices', 'by-store', targetStoreId).catch(() => []),
      db.getAllFromIndex('pending_sync_queue', 'by-store', targetStoreId).catch(() => []),
    ]);

    const inspectRef = (refVal: unknown) => {
      const s = String(refVal || '').trim();
      if (!s.startsWith(prefix)) return;
      const tail = Number.parseInt(s.slice(prefix.length), 10);
      if (Number.isFinite(tail) && tail > maxNum) {
        maxNum = tail;
      }
    };

    for (const r of offList) {
      if (!targetStoreId || matchesOfflineInvoiceStore(r, targetStoreId)) {
        inspectRef(r.payload?.invoice_number);
        inspectRef(r.payload?.client_ref);
      }
    }
    for (const c of cachedList) {
      inspectRef(c?.invoice_number);
      inspectRef(c?.client_ref);
    }
    for (const q of qList) {
      if (q.entity_type === 'invoice') {
        inspectRef(q.payload?.invoice_number);
        inspectRef(q.entity_label);
      }
    }
  } catch {
    // Fallback to timestamp suffix only if IDB unavailable
  }

  const nextSeq = maxNum + 1;
  return `${prefix}${String(nextSeq).padStart(3, '0')}`;
}

async function syncOfflineInvoicePayload(
  targetStoreId: string,
  rawPayload: any,
  localId: string
): Promise<SyncedInvoiceSummary & { idempotency_key: string }> {
  if (!supabase) throw new Error('Supabase client is unavailable.');

  const db = await getDB();
  const basePayload = { ...(rawPayload || {}) };
  basePayload.store_id = basePayload.store_id || targetStoreId;

  const idempotencyKey = isValidUUID(basePayload.idempotency_key)
    ? basePayload.idempotency_key
    : isValidUUID(localId)
    ? localId
    : generateUUID();
  const clientBillId = basePayload.client_bill_id || localId;
  const clientRef = basePayload.client_ref || basePayload.invoice_number || localId;

  basePayload.idempotency_key = idempotencyKey;
  basePayload.client_bill_id = clientBillId;
  basePayload.client_ref = clientRef;

  const payload = sanitizeInvoiceSyncPayload(basePayload, targetStoreId);

  // 1. Ensure billed products belong to targetStoreId (skip redundant cross-store upsert)
  if (Array.isArray(payload.items)) {
    for (const it of payload.items) {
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
            const cleanProd = sanitizeProductPayload(localProd, localProd.variants, targetStoreId);
            const { error: prodSyncErr } = await supabase
              .from('products')
              .upsert(cleanProd, { onConflict: 'id' });
            if (prodSyncErr) throw prodSyncErr;

            const targetVarId = isValidUUID(it.variant_id)
              ? it.variant_id
              : isValidUUID(it.size_id)
              ? it.size_id
              : null;
            if (targetVarId && localProd.variants) {
              const localVar = localProd.variants.find((v) => v.id === targetVarId);
              if (localVar && isValidUUID(localVar.id)) {
                const cleanVar = sanitizeVariantPayload(localVar, localProd, targetStoreId);
                const { error: varSyncErr } = await supabase
                  .from('product_variants')
                  .upsert(cleanVar, { onConflict: 'id' });
                if (varSyncErr) throw varSyncErr;
              }
            }
          }
        }
      }
    }
  }

  // 2. Ensure customer party belongs to targetStoreId (repair cross-store Counter Cash placeholder if needed)
  if (payload.party_id && isValidUUID(payload.party_id)) {
    const isCounterCashHint =
      payload.party_id === 'f0000000-0000-0000-0000-000000000003' ||
      /^(CASH-COUNTER|CUST-CASH)$/i.test(String(payload.party_code || '')) ||
      /^counter\s+cash(\s+customer)?$/i.test(String(payload.party_name || '').trim()) ||
      /^walk-?in\s+counter\s+customer$/i.test(String(payload.party_name || '').trim());

    const { data: existingPartyForStore } = await supabase
      .from('parties')
      .select('id')
      .eq('id', payload.party_id)
      .eq('store_id', targetStoreId)
      .maybeSingle();

    if (!existingPartyForStore) {
      if (isCounterCashHint) {
        const storeCashPartyId = await resolveStoreCounterCashPartyId(targetStoreId);
        if (storeCashPartyId) {
          payload.party_id = storeCashPartyId;
          payload.party_code = payload.party_code || 'CASH-COUNTER';
          payload.party_name = payload.party_name || 'Counter Cash Customer';
        }
      } else {
        const localParty = await db.get('parties', payload.party_id);
        if (localParty && (!localParty.store_id || localParty.store_id === targetStoreId)) {
          const cleanParty = sanitizePartyPayload(localParty, targetStoreId);
          const { error: partySyncErr } = await supabase
            .from('parties')
            .upsert(cleanParty, { onConflict: 'id' });
          if (partySyncErr) throw partySyncErr;
        }
      }
    }
  }

  // 3. Execute idempotent atomic invoice RPC (server deduplicates on store_id + p_idempotency_key)
  const { data, error } = await supabase.rpc('create_invoice_atomic', {
    p_payload: payload,
    p_idempotency_key: idempotencyKey,
  });

  if (error) {
    logMasSyncError('invoice', payload.invoice_number || localId, error);
    throw error;
  }

  const serverInvoiceId = data?.invoice_id;
  const serverInvoiceNumber = data?.invoice_number || payload.invoice_number || localId;

  await db.delete('offline_invoices', localId).catch(() => undefined);
  await upsertCachedInvoiceAfterSync({
    storeId: targetStoreId,
    localId,
    idempotencyKey,
    serverInvoiceId,
    serverInvoiceNumber,
    payload,
  });

  return {
    local_id: localId,
    invoice_id: serverInvoiceId,
    server_invoice_number: serverInvoiceNumber,
    client_ref: clientRef,
    idempotency_key: idempotencyKey,
  };
}

async function upsertQueueItemToSupabase(
  item: PendingSyncQueueRecord
): Promise<(SyncedInvoiceSummary & { idempotency_key: string }) | void> {
  if (!supabase) throw new Error('Supabase client is unavailable.');

  const timeout = createTimeoutSignal(15_000);

  try {
    if (item.entity_type === 'party') {
      const cleanPayload = sanitizePartyPayload(
        item.payload || item.local_party || {},
        item.store_id
      );
      let { error } = await supabase
        .from('parties')
        .upsert(cleanPayload, { onConflict: 'id' })
        .abortSignal(timeout.signal);

      if (
        error &&
        (error.code === '42703' ||
          `${error.message || ''}`.toLowerCase().includes('logo_url') ||
          `${error.message || ''}`.toLowerCase().includes('einvoice_enabled'))
      ) {
        const { einvoice_enabled: _e, logo_url: _l, ...fallbackPayload } = cleanPayload;
        const retry = await supabase
          .from('parties')
          .upsert(fallbackPayload, { onConflict: 'id' })
          .abortSignal(timeout.signal);
        error = retry.error;
      }

      if (error) throw error;

      // Reconcile removed unpaid opening bills cleanly when present
      if (Array.isArray(item.reconcile_bill_ids)) {
        const keepIds = item.reconcile_bill_ids;
        const { data: existingRows, error: fetchBillsErr } = await supabase
          .from('party_opening_bills')
          .select('id, paid_amount_paise')
          .eq('party_id', item.entity_id)
          .eq('store_id', item.store_id)
          .abortSignal(timeout.signal);

        if (fetchBillsErr) throw fetchBillsErr;

        if (existingRows && existingRows.length > 0) {
          const removedIds = existingRows
            .filter((r) => !keepIds.includes(r.id) && Number(r.paid_amount_paise || 0) === 0)
            .map((r) => r.id);
          if (removedIds.length > 0) {
            const { error: delBillsErr } = await supabase
              .from('party_opening_bills')
              .delete()
              .in('id', removedIds)
              .abortSignal(timeout.signal);
            if (delBillsErr) throw delBillsErr;
          }
        }
      }
      return;
    }

    if (item.entity_type === 'party_opening_bill') {
      const cleanPayload = sanitizeOpeningBillPayload(
        item.payload || item.local_opening_bill || {},
        item.payload?.party_id || item.local_opening_bill?.party_id,
        item.store_id
      );
      const { error } = await supabase
        .from('party_opening_bills')
        .upsert(cleanPayload, { onConflict: 'id' })
        .abortSignal(timeout.signal);
      if (error) throw error;
      return;
    }

    if (item.entity_type === 'product') {
      const db = await getDB();
      const localProd = item.local_product || (await db.get('products', item.entity_id));
      const cleanPayload = sanitizeProductPayload(
        item.payload || localProd || {},
        localProd?.variants,
        item.store_id
      );
      const { error } = await supabase
        .from('products')
        .upsert(cleanPayload, { onConflict: 'id' })
        .abortSignal(timeout.signal);
      if (error) throw error;
      return;
    }

    if (item.entity_type === 'product_variant' || item.entity_type === 'product_size') {
      const db = await getDB();
      const parentProdId = item.payload?.product_id || item.local_variant?.product_id;
      const parentProd = parentProdId ? await db.get('products', parentProdId) : null;
      const cleanPayload = sanitizeVariantPayload(
        item.payload || item.local_variant || {},
        parentProd,
        item.store_id
      );
      const { error } = await supabase
        .from('product_variants')
        .upsert(cleanPayload, { onConflict: 'id' })
        .abortSignal(timeout.signal);
      if (error) throw error;
      return;
    }

    if (item.entity_type === 'invoice') {
      const localId =
        item.local_invoice?.local_id ||
        item.payload?.client_bill_id ||
        item.entity_id;
      const healedPayload = sanitizeInvoiceSyncPayload(
        item.payload || item.local_invoice?.payload || {},
        item.store_id
      );
      return await syncOfflineInvoicePayload(item.store_id, healedPayload, localId);
    }

    if (item.entity_type === 'invoice_update') {
      const healedPayload = sanitizeInvoiceSyncPayload(
        {
          ...(item.payload || {}),
          invoice_id: item.payload?.invoice_id || item.entity_id,
          id: item.payload?.id || item.entity_id,
        },
        item.store_id
      );
      delete healedPayload.modify_pin;
      const { data, error } = await supabase
        .rpc('update_invoice_atomic', {
          p_payload: healedPayload,
        })
        .abortSignal(timeout.signal);
      if (error) {
        logMasSyncError('invoice_update', healedPayload.invoice_number || item.entity_id, error);
        throw error;
      }
      if (data && typeof data === 'object' && 'success' in data && !(data as any).success) {
        throw new Error((data as any).message || 'Failed syncing modified memo.');
      }
      return {
        local_id: item.entity_id,
        idempotency_key: item.entity_id,
        invoice_id: (data as any)?.invoice_id || item.entity_id,
        server_invoice_number: (data as any)?.invoice_number || healedPayload.invoice_number || item.entity_id,
      };
    }

    if (item.entity_type === 'invoice_delete') {
      const cleanDeleteHash = String(item.payload?.delete_pin_hash || '').trim() || null;
      const cleanReason =
        String(item.payload?.reason || '').trim() || 'Deleted offline with Delete Memo PIN';
      const { data, error } = await supabase
        .rpc('delete_invoice_with_pin_atomic', {
          p_store_id: item.store_id,
          p_invoice_id: item.payload?.invoice_id || item.entity_id,
          p_approval_pin: null,
          p_reason: cleanReason,
          p_delete_pin_hash: cleanDeleteHash,
        })
        .abortSignal(timeout.signal);
      if (error) {
        logMasSyncError('invoice_delete', item.entity_label || item.entity_id, error);
        throw error;
      }
      if (data && typeof data === 'object' && 'success' in data && !(data as any).success) {
        throw new Error((data as any).message || 'Failed syncing deleted memo.');
      }
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent('mas-financial-invalidated', {
            detail: { source: 'SYNC_INVOICE_DELETE', timestamp: Date.now() },
          })
        );
      }
      return {
        local_id: item.entity_id,
        idempotency_key: item.entity_id,
        invoice_id: item.entity_id,
        server_invoice_number: String(item.payload?.invoice_number || item.entity_label || item.entity_id),
      };
    }

    if (item.entity_type === 'receipt_voucher') {
      const { data, error } = await supabase
        .rpc('save_receipt_voucher_atomic', {
          p_payload: {
            ...(item.payload || {}),
            store_id: item.store_id,
          },
        })
        .abortSignal(timeout.signal);
      if (error) throw error;
      if (data && typeof data === 'object' && 'success' in data && !(data as any).success) {
        throw new Error((data as any).message || 'Failed syncing receipt voucher.');
      }
      return;
    }

    if (item.entity_type === 'store_memo_pins') {
      const modHash =
        typeof item.payload?.memo_modify_pin_hash === 'string' &&
        /^[0-9a-f]{64}$/i.test(item.payload.memo_modify_pin_hash)
          ? item.payload.memo_modify_pin_hash.toLowerCase()
          : null;
      const delHash =
        typeof item.payload?.memo_delete_pin_hash === 'string' &&
        /^[0-9a-f]{64}$/i.test(item.payload.memo_delete_pin_hash)
          ? item.payload.memo_delete_pin_hash.toLowerCase()
          : null;
      const oldModHash =
        typeof item.payload?.old_modify_pin_hash === 'string' &&
        /^[0-9a-f]{64}$/i.test(item.payload.old_modify_pin_hash)
          ? item.payload.old_modify_pin_hash.toLowerCase()
          : null;
      const oldDelHash =
        typeof item.payload?.old_delete_pin_hash === 'string' &&
        /^[0-9a-f]{64}$/i.test(item.payload.old_delete_pin_hash)
          ? item.payload.old_delete_pin_hash.toLowerCase()
          : null;
      if (!modHash && !delHash) {
        return;
      }
      const { error } = await supabase
        .rpc('set_store_memo_pins', {
          p_store_id: item.store_id,
          p_modify_pin: null,
          p_delete_pin: null,
          p_modify_pin_hash: modHash,
          p_delete_pin_hash: delHash,
          p_old_modify_pin_hash: oldModHash,
          p_old_delete_pin_hash: oldDelHash,
        })
        .abortSignal(timeout.signal);
      if (error) throw error;
      return;
    }

    if (item.entity_type === 'b2b_document') {
      const { data, error } = await supabase
        .rpc('save_b2b_document_atomic', {
          p_payload: {
            ...(item.payload || {}),
            store_id: item.store_id,
          },
        })
        .abortSignal(timeout.signal);
      if (error) {
        logMasSyncError('b2b_document', item.entity_label || item.entity_id, error);
        throw error;
      }
      if (data && typeof data === 'object' && 'success' in data && !(data as any).success) {
        throw new Error((data as any).message || 'Failed syncing B2B document.');
      }
      return;
    }
  } finally {
    timeout.cleanup();
  }
}

async function runFlushPendingSyncQueueInternal(
  targetStoreId: string,
  opts?: { retryFailed?: boolean; silentOfflineToast?: boolean }
): Promise<FlushQueueResult> {
  const db = await getDB();
  const initialAll = sortQueueItemsByDependency(
    await db.getAllFromIndex('pending_sync_queue', 'by-store', targetStoreId)
  );

  if (initialAll.length === 0) {
    return {
      synced: 0,
      syncedParties: 0,
      syncedProducts: 0,
      syncedInvoices: 0,
      pending: 0,
      failed: 0,
      offline: false,
    };
  }

  const writeLock = getStoreWriteLock(targetStoreId);
  if (writeLock) {
    return {
      synced: 0,
      syncedParties: 0,
      syncedProducts: 0,
      syncedInvoices: 0,
      pending: initialAll.filter((i) => i.status === 'pending').length,
      failed: initialAll.filter((i) => i.status === 'failed').length,
      offline: false,
      blockedReason: writeLock,
    };
  }

  if (!isSupabaseConfigured() || !supabase) {
    return {
      synced: 0,
      syncedParties: 0,
      syncedProducts: 0,
      syncedInvoices: 0,
      pending: initialAll.filter((i) => i.status === 'pending').length,
      failed: initialAll.filter((i) => i.status === 'failed').length,
      offline: true,
    };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    const pendingCnt = initialAll.filter((i) => i.status === 'pending').length;
    if (pendingCnt > 0 && !opts?.silentOfflineToast) {
      emitSyncToast(
        'info',
        'Saved locally — will sync automatically when connection improves.',
        { debounceOffline: true }
      );
    }
    emitMasterQueueUpdated({ storeId: targetStoreId, offline: true });
    return {
      synced: 0,
      syncedParties: 0,
      syncedProducts: 0,
      syncedInvoices: 0,
      pending: pendingCnt,
      failed: initialAll.filter((i) => i.status === 'failed').length,
      offline: true,
    };
  }

  const failedPartyIds = new Set<string>();
  const failedProductIds = new Set<string>();
  const failedVariantIds = new Set<string>();
  for (const row of initialAll) {
    if (row.status === 'failed' && !opts?.retryFailed) {
      if (row.entity_type === 'party') failedPartyIds.add(row.entity_id);
      if (row.entity_type === 'product') failedProductIds.add(row.entity_id);
      if (row.entity_type === 'product_variant' || row.entity_type === 'product_size') {
        failedVariantIds.add(row.entity_id);
      }
    }
  }

  const candidates = initialAll.filter((item) => {
    if (opts?.retryFailed) return true;
    if (item.status === 'pending') return true;
    if (
      item.status === 'failed' &&
      !item.sanitized_healed &&
      !isPermanentSyncRejection(item.last_error) &&
      (item.entity_type === 'invoice' ||
        /required details are missing|23502|22P02|customer_name/i.test(String(item.last_error || '')))
    ) {
      return true;
    }
    return false;
  });

  if (opts?.retryFailed) {
    const resetIso = new Date().toISOString();
    for (const c of candidates) {
      if (c.status === 'failed') {
        await db
          .put('pending_sync_queue', {
            ...c,
            status: 'pending',
            sanitized_healed: false,
            last_error: null,
            updated_at: resetIso,
          })
          .catch(() => undefined);
      }
    }
  }

  let synced = 0;
  let syncedParties = 0;
  let syncedProducts = 0;
  let syncedInvoices = 0;
  const syncedInvoiceSummaries: SyncedInvoiceSummary[] = [];
  let authRefreshedThisPass = false;
  let offlineDetected = false;

  const NETWORK_BACKOFF_MS = [1500, 4000];

  const isInvoiceDependencyFailed = (item: PendingSyncQueueRecord): boolean => {
    if (item.entity_type !== 'invoice') return false;
    if (item.payload?.party_id && failedPartyIds.has(item.payload.party_id)) return true;
    const lines = Array.isArray(item.payload?.items) ? item.payload.items : [];
    for (const ln of lines) {
      if (ln?.product_id && failedProductIds.has(ln.product_id)) return true;
      if (ln?.variant_id && failedVariantIds.has(ln.variant_id)) return true;
      if (ln?.size_id && failedVariantIds.has(ln.size_id)) return true;
    }
    return false;
  };

  for (const item of candidates) {
    if (offlineDetected) break;
    try {
      if (item.entity_type === 'party_opening_bill' && failedPartyIds.has(item.payload?.party_id)) {
        continue;
      }
      if (
        (item.entity_type === 'product_variant' || item.entity_type === 'product_size') &&
        failedProductIds.has(item.payload?.product_id)
      ) {
        continue;
      }
      if (isInvoiceDependencyFailed(item)) {
        continue;
      }
      if (item.entity_type === 'receipt_voucher' && failedPartyIds.has(item.payload?.party_id)) {
        continue;
      }

      const recordSuccess = (res: SyncedInvoiceSummary | void) => {
        synced++;
        if (item.entity_type === 'party' || item.entity_type === 'party_opening_bill') {
          syncedParties++;
        } else if (
          item.entity_type === 'invoice' ||
          item.entity_type === 'invoice_update' ||
          item.entity_type === 'invoice_delete'
        ) {
          syncedInvoices++;
          if (res) syncedInvoiceSummaries.push(res);
        } else {
          syncedProducts++;
        }
      };

      let completed = false;
      for (let attempt = 0; attempt <= NETWORK_BACKOFF_MS.length; attempt++) {
        try {
          const res = await upsertQueueItemToSupabase(item);
          await db.delete('pending_sync_queue', item.queue_id);
          recordSuccess(res);
          completed = true;
          break;
        } catch (err: any) {
          if (isAuthExpiredError(err)) {
            if (!authRefreshedThisPass && supabase) {
              authRefreshedThisPass = true;
              try {
                const { data: refreshData, error: refreshErr } = await supabase.auth.refreshSession();
                if (!refreshErr && refreshData?.session?.access_token) {
                  supabase.realtime?.setAuth?.(refreshData.session.access_token);
                  try {
                    const res = await upsertQueueItemToSupabase(item);
                    await db.delete('pending_sync_queue', item.queue_id);
                    recordSuccess(res);
                    completed = true;
                    break;
                  } catch (retryErr: any) {
                    err = retryErr;
                  }
                }
              } catch {
                // Refresh failed cleanly
              }
            }

            const formattedAuth = formatUserError(err);
            await db.put('pending_sync_queue', {
              ...item,
              status: 'pending',
              last_error: null,
              updated_at: new Date().toISOString(),
            });
            emitSyncToast('error', formattedAuth.message);
            offlineDetected = true;
            break;
          }

          if (isNetworkOfflineError(err)) {
            if (attempt < NETWORK_BACKOFF_MS.length) {
              await sleepMs(NETWORK_BACKOFF_MS[attempt]);
              if (typeof navigator !== 'undefined' && !navigator.onLine) {
                // Network dropped completely while waiting
                attempt = NETWORK_BACKOFF_MS.length;
              } else {
                continue;
              }
            }

            await db.put('pending_sync_queue', {
              ...item,
              status: 'pending',
              retry_count: (item.retry_count || 0) + 1,
              last_error: null,
              updated_at: new Date().toISOString(),
            });
            if (!opts?.silentOfflineToast) {
              emitSyncToast(
                'info',
                'Saved locally — will sync automatically when connection improves.',
                { debounceOffline: true }
              );
            }
            offlineDetected = true;
            break;
          }

          // Permanent validation / security / constraint failure
          const formatted = formatUserError(err);
          const refNo =
            item.payload?.invoice_number ||
            item.entity_label ||
            item.entity_id ||
            item.queue_id;
          logMasSyncError(item.entity_type, refNo, err);
          const nextPayload =
            item.entity_type === 'invoice'
              ? sanitizeInvoiceSyncPayload(item.payload, item.store_id)
              : item.payload;
          await db.put('pending_sync_queue', {
            ...item,
            payload: nextPayload,
            status: 'failed',
            sanitized_healed: true,
            retry_count: (item.retry_count || 0) + 1,
            last_error: formatted.message,
            updated_at: new Date().toISOString(),
          });
          if (item.entity_type === 'invoice') {
            const offId = item.local_invoice?.local_id || item.payload?.client_bill_id || item.entity_id;
            const offRec = await db.get('offline_invoices', offId).catch(() => undefined);
            if (offRec) {
              await db.put('offline_invoices', {
                ...offRec,
                sync_status: 'FAILED',
                error_message: formatted.message,
                last_sync_error: {
                  code: err?.code || 'ERR_SYNC',
                  message: formatted.message,
                  details: err?.details,
                  hint: err?.hint,
                },
              });
            }
          }
          if (item.entity_type === 'party') failedPartyIds.add(item.entity_id);
          if (item.entity_type === 'product') failedProductIds.add(item.entity_id);
          if (item.entity_type === 'product_variant' || item.entity_type === 'product_size') {
            failedVariantIds.add(item.entity_id);
          }
          emitSyncToast('error', `${item.entity_label ? `${item.entity_label}: ` : ''}${formatted.message}`);
          break;
        }
      }

      if (completed) {
        if (item.entity_type === 'party') failedPartyIds.delete(item.entity_id);
        if (item.entity_type === 'product') failedProductIds.delete(item.entity_id);
        if (item.entity_type === 'product_variant' || item.entity_type === 'product_size') {
          failedVariantIds.delete(item.entity_id);
        }
      }
    } catch (unexpectedErr: any) {
      // Per-item outer isolation guard: never abort remaining independent queue items
      const formatted = formatUserError(unexpectedErr);
      logMasSyncError(item.entity_type, item.entity_label || item.entity_id, unexpectedErr);
      await db
        .put('pending_sync_queue', {
          ...item,
          status: 'failed',
          sanitized_healed: true,
          retry_count: (item.retry_count || 0) + 1,
          last_error: formatted.message,
          updated_at: new Date().toISOString(),
        })
        .catch(() => undefined);
      if (item.entity_type === 'party') failedPartyIds.add(item.entity_id);
      if (item.entity_type === 'product') failedProductIds.add(item.entity_id);
      if (item.entity_type === 'product_variant' || item.entity_type === 'product_size') {
        failedVariantIds.add(item.entity_id);
      }
    }
  }

  const remaining = await db.getAllFromIndex('pending_sync_queue', 'by-store', targetStoreId);
  const result: FlushQueueResult = {
    synced,
    syncedParties,
    syncedProducts,
    syncedInvoices,
    syncedInvoiceSummaries,
    pending: remaining.filter((i) => i.status === 'pending').length,
    failed: remaining.filter((i) => i.status === 'failed').length,
    offline: offlineDetected,
  };

  emitMasterQueueUpdated({ storeId: targetStoreId, ...result });

  if (syncedInvoices > 0 && typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('mas-sync-updated', {
        detail: {
          synced: syncedInvoices,
          failed: 0,
          errors: [],
          syncedInvoices: syncedInvoiceSummaries,
        },
      })
    );
  }

  if (synced > 0 && typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('mas-financial-invalidated', {
        detail: {
          skipProducts: syncedProducts === 0 && syncedInvoices === 0,
          skipParties: syncedParties === 0 && syncedInvoices === 0,
          syncedInvoices: syncedInvoiceSummaries,
          source: 'OFFLINE_QUEUE_FLUSH',
          timestamp: Date.now(),
        },
      })
    );
  }

  return result;
}

export async function flushPendingSyncQueue(
  explicitStoreId?: string | null,
  opts?: { retryFailed?: boolean; silentOfflineToast?: boolean }
): Promise<FlushQueueResult> {
  const targetStoreId = getActiveStoreIdFallback(explicitStoreId || undefined);

  const existing = inFlightQueueFlushes.get(targetStoreId);
  if (existing) {
    queueFlushRerunRequested.add(targetStoreId);
    const firstResult = await existing;
    if (queueFlushRerunRequested.has(targetStoreId)) {
      queueFlushRerunRequested.delete(targetStoreId);
      return flushPendingSyncQueue(targetStoreId, opts);
    }
    return firstResult;
  }

  const promise = runFlushPendingSyncQueueInternal(targetStoreId, opts).finally(() => {
    inFlightQueueFlushes.delete(targetStoreId);
  });
  inFlightQueueFlushes.set(targetStoreId, promise);

  const res = await promise;
  if (queueFlushRerunRequested.has(targetStoreId)) {
    queueFlushRerunRequested.delete(targetStoreId);
    return flushPendingSyncQueue(targetStoreId, opts);
  }
  return res;
}

export async function retryPendingSyncItem(queueId: string): Promise<FlushQueueResult> {
  const db = await getDB();
  const item = await db.get('pending_sync_queue', queueId);
  if (!item) {
    return { synced: 0, syncedParties: 0, syncedProducts: 0, pending: 0, failed: 0, offline: false };
  }

  const nowIso = new Date().toISOString();
  await db.put('pending_sync_queue', {
    ...item,
    status: 'pending',
    sanitized_healed: false,
    last_error: null,
    updated_at: nowIso,
  });

  // Also reset failed parent in queue if user retries a child bill, variant, or invoice
  if (item.entity_type === 'party_opening_bill' && item.payload?.party_id) {
    const parentQ = await db.get('pending_sync_queue', `party:${item.payload.party_id}`);
    if (parentQ && parentQ.status === 'failed') {
      await db.put('pending_sync_queue', {
        ...parentQ,
        status: 'pending',
        last_error: null,
        updated_at: nowIso,
      });
    }
  } else if (
    (item.entity_type === 'product_variant' || item.entity_type === 'product_size') &&
    item.payload?.product_id
  ) {
    const parentQ = await db.get('pending_sync_queue', `product:${item.payload.product_id}`);
    if (parentQ && parentQ.status === 'failed') {
      await db.put('pending_sync_queue', {
        ...parentQ,
        status: 'pending',
        last_error: null,
        updated_at: nowIso,
      });
    }
  } else if (item.entity_type === 'invoice') {
    const offId = item.local_invoice?.local_id || item.payload?.client_bill_id || item.entity_id;
    const offRec = await db.get('offline_invoices', offId).catch(() => undefined);
    if (offRec) {
      await db.put('offline_invoices', {
        ...offRec,
        sync_status: 'PENDING',
        error_message: undefined,
        last_sync_error: undefined,
      });
    }
    if (item.payload?.party_id) {
      const pQ = await db.get('pending_sync_queue', `party:${item.payload.party_id}`);
      if (pQ && pQ.status === 'failed') {
        await db.put('pending_sync_queue', { ...pQ, status: 'pending', last_error: null, updated_at: nowIso });
      }
    }
    const itemsList = Array.isArray(item.payload?.items) ? item.payload.items : [];
    for (const ln of itemsList) {
      if (ln?.product_id) {
        const prodQ = await db.get('pending_sync_queue', `product:${ln.product_id}`);
        if (prodQ && prodQ.status === 'failed') {
          await db.put('pending_sync_queue', { ...prodQ, status: 'pending', last_error: null, updated_at: nowIso });
        }
      }
    }
  }

  emitMasterQueueUpdated({ storeId: item.store_id, action: 'retry_queued' });
  return flushPendingSyncQueue(item.store_id, { retryFailed: false });
}

export async function discardPendingSyncItem(queueId: string): Promise<void> {
  const db = await getDB();
  const item = await db.get('pending_sync_queue', queueId);
  if (!item) return;

  const storeItems = await db.getAllFromIndex('pending_sync_queue', 'by-store', item.store_id);
  const tx = db.transaction('pending_sync_queue', 'readwrite');
  await tx.store.delete(queueId);

  // Clean orphaned child queue rows when discarding a failed parent
  if (item.entity_type === 'party') {
    for (const other of storeItems) {
      if (other.entity_type === 'party_opening_bill' && other.payload?.party_id === item.entity_id) {
        await tx.store.delete(other.queue_id);
      }
    }
  } else if (item.entity_type === 'product') {
    for (const other of storeItems) {
      if (
        (other.entity_type === 'product_variant' || other.entity_type === 'product_size') &&
        other.payload?.product_id === item.entity_id
      ) {
        await tx.store.delete(other.queue_id);
      }
    }
  }
  await tx.done;

  if (
    item.entity_type === 'invoice' ||
    item.entity_type === 'invoice_update' ||
    item.entity_type === 'invoice_delete' ||
    item.entity_type === 'receipt_voucher'
  ) {
    const offId = item.local_invoice?.local_id || item.payload?.client_bill_id || item.entity_id;
    if (item.entity_type === 'invoice') {
      await db.delete('offline_invoices', offId).catch(() => undefined);
    }
    emitMasterQueueUpdated({ storeId: item.store_id, action: 'discarded' });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('mas-sync-updated', { detail: { local_id: offId, discarded: true } }));
    }
    return;
  }

  // Refresh local IndexedDB from authoritative server state so discarded failed drafts never linger
  const scope: 'parties' | 'products' =
    item.entity_type === 'party' || item.entity_type === 'party_opening_bill'
      ? 'parties'
      : 'products';

  if (typeof navigator !== 'undefined' && navigator.onLine && isSupabaseConfigured() && supabase) {
    await syncMasterDataFromSupabase(item.store_id, { scopes: [scope] });
  } else if (item.entity_type === 'party') {
    await db.delete('parties', item.entity_id);
  } else if (item.entity_type === 'product') {
    await db.delete('products', item.entity_id);
  }

  emitMasterQueueUpdated({ storeId: item.store_id, action: 'discarded' });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('mas-financial-invalidated', {
        detail: {
          skipProducts: scope !== 'products',
          skipParties: scope !== 'parties',
          source: 'QUEUE_DISCARDED',
          timestamp: Date.now(),
        },
      })
    );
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
  buildPageQuery: (
    from: number,
    to: number,
    signal: AbortSignal
  ) => PromiseLike<{ data: T[] | null; error: any }>
): Promise<{ data: T[]; error: any }> {
  const PAGE_SIZE = 1000;
  const rows: T[] = [];
  let offset = 0;

  while (true) {
    const timeout = createTimeoutSignal(15_000);
    let pageRes: { data: T[] | null; error: any };
    try {
      pageRes = await buildPageQuery(offset, offset + PAGE_SIZE - 1, timeout.signal);
    } finally {
      timeout.cleanup();
    }
    const { data, error } = pageRes;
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
    // Flush queued offline writes first so local changes never get stale-overwritten
    await flushPendingSyncQueue(targetStoreId, { silentOfflineToast: true }).catch(() => undefined);

    const emptyRes: { data: any[] | null; error: any } = { data: null, error: null };
    let [partyRes, prodRes, variantRes] = await Promise.all([
      syncParties
        ? fetchAllPagedRows((from, to, signal) =>
            client.from('parties').select('*').eq('store_id', targetStoreId).is('deleted_at', null).or('is_active.is.null,is_active.eq.true').order('id', { ascending: true }).range(from, to).abortSignal(signal)
          )
        : Promise.resolve(emptyRes),
      syncProducts
        ? fetchAllPagedRows((from, to, signal) =>
            client.from('products').select('*').eq('store_id', targetStoreId).is('deleted_at', null).or('is_active.is.null,is_active.eq.true').order('id', { ascending: true }).range(from, to).abortSignal(signal)
          )
        : Promise.resolve(emptyRes),
      syncProducts
        ? fetchAllPagedRows((from, to, signal) =>
            client.from('product_variants').select('*').eq('store_id', targetStoreId).is('deleted_at', null).or('is_active.is.null,is_active.eq.true').order('id', { ascending: true }).range(from, to).abortSignal(signal)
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
          ? fetchAllPagedRows((from, to, signal) =>
              client.from('parties').select('*').eq('store_id', targetStoreId).or('is_active.is.null,is_active.eq.true').order('id', { ascending: true }).range(from, to).abortSignal(signal)
            )
          : Promise.resolve(emptyRes),
        syncProducts
          ? fetchAllPagedRows((from, to, signal) =>
              client.from('products').select('*').eq('store_id', targetStoreId).or('is_active.is.null,is_active.eq.true').order('id', { ascending: true }).range(from, to).abortSignal(signal)
            )
          : Promise.resolve(emptyRes),
        syncProducts
          ? fetchAllPagedRows((from, to, signal) =>
              client.from('product_variants').select('*').eq('store_id', targetStoreId).order('id', { ascending: true }).range(from, to).abortSignal(signal)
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
          mrp_paise: Number(row.mrp_paise || 0),
          mrp_discount_percent: Number(row.mrp_discount_percent || 0),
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
    const remainingQueue = await db.getAllFromIndex('pending_sync_queue', 'by-store', targetStoreId);

    // Full reconciliation on parties with merge-safe pending queue preservation
    if (syncParties && !partyRes.error && Array.isArray(partyRes.data)) {
      const serverParties: CachedParty[] = partyRes.data.map((row: any) => {
        const rawOpening = Number(row.opening_balance_paise || 0);
        return {
          id: row.id,
          store_id: row.store_id,
          code: row.code,
          ac_code: row.ac_code || undefined,
          short_code: row.short_code || undefined,
          name: row.name,
          display_name:
            row.display_name && String(row.display_name).trim() !== String(row.name).trim()
              ? String(row.display_name).trim()
              : undefined,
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
          route_id: row.route_id || undefined,
          main_area: row.main_area || undefined,
          area_id: row.area_id || undefined,
          area_name: row.area_name || undefined,
          booking_station: row.booking_station || undefined,
          transport_name:
            row.transport_name || row.logistics_details?.transporter_name || undefined,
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
          salesperson_id: row.salesperson_id || row.default_salesman_id || undefined,
          salesperson_name: row.salesperson_name || undefined,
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
      });

      const mergedParties = mergePendingQueueIntoParties(
        serverParties,
        remainingQueue,
        targetStoreId
      );
      const tx = db.transaction('parties', 'readwrite');
      await tx.store.clear();
      for (const party of mergedParties) {
        await tx.store.put(party);
        partiesCount++;
      }
      await tx.done;
    }

    // Guarded reconciliation on products with merge-safe pending queue preservation
    if (syncProducts && !prodRes.error && Array.isArray(prodRes.data) && !variantRes.error && Array.isArray(variantRes.data)) {
      const existingProds = await db.getAll('products');
      const prodMap = new Map(existingProds.map((p) => [p.id, p]));
      const serverProducts: CachedProduct[] = prodRes.data.map((row: any) => {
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
        return {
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
          mrp_paise: Number(row.mrp_paise || 0),
          mrp_discount_percent: Number(row.mrp_discount_percent || 0),
          taxable_rate_paise: Number(row.taxable_rate_paise || 0),
          memo_rate_paise: Number(row.memo_rate_paise || 0),
          purchase_rate_paise: Number(row.last_purchase_cost_paise ?? row.purchase_rate_paise ?? 0),
          reorder_level_qty: Number(row.reorder_level_qty || 10),
          default_godown_id: row.default_godown_id || undefined,
          is_active: row.is_active !== false,
          deleted_at: row.deleted_at ?? null,
          sizes: [],
          variants: variantsByProduct.get(row.id) || [],
          tiers,
        };
      });

      const mergedProducts = mergePendingQueueIntoProducts(
        serverProducts,
        remainingQueue,
        targetStoreId
      );
      const tx = db.transaction('products', 'readwrite');
      await tx.store.clear();
      for (const prod of mergedProducts) {
        await tx.store.put(prod);
        productsCount++;
      }
      await tx.done;
    }

    const partySynced = !syncParties || (!partyRes.error && Array.isArray(partyRes.data));
    const prodSynced =
      !syncProducts ||
      (!prodRes.error && Array.isArray(prodRes.data) && !variantRes.error && Array.isArray(variantRes.data));
    if (partySynced || prodSynced) {
      void warmOfflineLedgersAndAreasCache(targetStoreId);
    }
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

const lastOfflineCacheWarmAt = new Map<string, number>();

export async function warmOfflineLedgersAndAreasCache(
  explicitStoreId?: string,
  force: boolean = false
): Promise<void> {
  if (!isSupabaseConfigured() || !supabase || (typeof navigator !== 'undefined' && !navigator.onLine)) {
    return;
  }
  const targetStoreId = getActiveStoreIdFallback(explicitStoreId);
  const now = Date.now();
  const prev = lastOfflineCacheWarmAt.get(targetStoreId) || 0;
  if (!force && now - prev < 60_000) return;
  lastOfflineCacheWarmAt.set(targetStoreId, now);

  try {
    const [areasRes, invRes, payRes] = await Promise.all([
      supabase
        .from('areas')
        .select('id, store_id, district_id, code, name, city, assigned_salesman, route_sequence, is_active')
        .eq('store_id', targetStoreId)
        .is('deleted_at', null)
        .order('name', { ascending: true }),
      supabase
        .from('invoices')
        .select('*, invoice_items(*), bill_payments(*)')
        .eq('store_id', targetStoreId)
        .neq('status', 'VOIDED')
        .neq('status', 'CANCELLED')
        .or('is_converted.is.null,is_converted.eq.false')
        .order('invoice_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(500),
      supabase
        .from('bill_payments')
        .select('id, store_id, invoice_id, party_id, payment_number, payment_date, amount_paise, payment_mode, reference_number, notes, created_at')
        .eq('store_id', targetStoreId)
        .order('payment_date', { ascending: false })
        .limit(1000),
    ]);

    if (!areasRes.error && Array.isArray(areasRes.data)) {
      await cacheServerAreasForOffline(
        targetStoreId,
        areasRes.data.map((r: any) => ({
          id: r.id,
          store_id: r.store_id,
          district_id: r.district_id || undefined,
          code: r.code || '',
          name: r.name,
          city: r.city || undefined,
          assigned_salesman: r.assigned_salesman || undefined,
          route_sequence: r.route_sequence ?? 1,
          is_active: r.is_active !== false,
        }))
      );
    }

    if (!invRes.error && Array.isArray(invRes.data)) {
      await cacheServerInvoicesForOffline(targetStoreId, invRes.data);
    }

    if (!payRes.error && Array.isArray(payRes.data)) {
      await cacheServerPaymentsForOffline(targetStoreId, payRes.data);
    }
  } catch {
    // Non-blocking background offline warm
  }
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
  const targetStoreId = getActiveStoreIdFallback(payload?.store_id);
  const local_id = payload?.client_bill_id && String(payload.client_bill_id).startsWith('OFFLINE-')
    ? String(payload.client_bill_id)
    : 'OFFLINE-' + Date.now() + '-' + Math.random().toString(36).substring(2, 7);
  const idempotencyKey = isValidUUID(payload?.idempotency_key)
    ? payload.idempotency_key
    : generateUUID();
  const rawInvNo = String(payload?.invoice_number || '').trim();
  const invoiceNumber = rawInvNo.startsWith('OFFLINE-')
    ? rawInvNo
    : await generateNextOfflineInvoiceNumber(targetStoreId, payload?.invoice_type || 'KACCHA_ESTIMATE');

  const nowIso = new Date().toISOString();
  const basePayload = {
    ...payload,
    store_id: targetStoreId,
    invoice_number: invoiceNumber,
    idempotency_key: idempotencyKey,
    client_bill_id: payload?.client_bill_id || local_id,
    client_ref: payload?.client_ref || invoiceNumber || local_id,
  };
  const enrichedPayload = sanitizeInvoiceSyncPayload(basePayload, targetStoreId);
  const record: OfflineInvoiceRecord = {
    local_id,
    created_at: nowIso,
    sync_status: 'PENDING',
    payload: enrichedPayload,
  };
  await db.put('offline_invoices', record);
  await db.put('pending_sync_queue', {
    queue_id: `invoice:${idempotencyKey}`,
    store_id: targetStoreId,
    entity_type: 'invoice',
    entity_id: idempotencyKey,
    entity_label: `${invoiceNumber} (${enrichedPayload.party_name || 'Counter Cash'})`,
    payload: enrichedPayload,
    status: 'pending',
    retry_count: 0,
    last_error: null,
    created_at: nowIso,
    updated_at: nowIso,
    local_invoice: record,
  });

  emitMasterQueueUpdated({ storeId: targetStoreId, action: 'enqueued_invoice' });

  // Notify header sync indicator immediately
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('mas-invoice-created', { detail: { local_id, payload: enrichedPayload } }));
    window.dispatchEvent(new CustomEvent('mas-sync-updated', { detail: { local_id } }));
  }

  // Trigger sync in background immediately if requested and online
  if (autoSync && typeof navigator !== 'undefined' && navigator.onLine) {
    syncPendingInvoices(true, targetStoreId).then(() => {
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
      .select('id, code, name, is_system_cash, is_cash_counter')
      .eq('store_id', storeId)
      .eq('is_active', true)
      .is('deleted_at', null)
      .or('is_system_cash.eq.true,is_cash_counter.eq.true,code.eq.CASH-COUNTER,code.eq.CUST-CASH')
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

  let synced = 0;
  let failed = 0;
  const errors: string[] = [];
  const syncedInvoices: SyncedInvoiceSummary[] = [];

  // 1. Flush dependency-ordered queue first (parties -> opening bills -> products -> variants -> invoices)
  const queueStoreTarget = activeStoreFilter || getActiveStoreIdFallback();
  const flushRes = await flushPendingSyncQueue(queueStoreTarget, {
    retryFailed: false,
    silentOfflineToast: true,
  }).catch(() => null);

  if (flushRes?.syncedInvoiceSummaries && flushRes.syncedInvoiceSummaries.length > 0) {
    synced += flushRes.syncedInvoiceSummaries.length;
    syncedInvoices.push(...flushRes.syncedInvoiceSummaries);
  }

  // 2. Sync any remaining offline_invoices not cleared by pending_sync_queue (legacy or manual retry)
  let pending = await db.getAllFromIndex('offline_invoices', 'by-status', 'PENDING');
  if (retryFailed) {
    try {
      const failedList = await db.getAllFromIndex('offline_invoices', 'by-status', 'FAILED');
      if (failedList.length > 0) {
        pending = [...pending, ...failedList];
      }
    } catch {
      // index query fallback
    }
  }

  if (activeStoreFilter) {
    pending = pending.filter((item) => matchesOfflineInvoiceStore(item, activeStoreFilter));
  }

  if (pending.length === 0) {
    if (synced > 0 && typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('mas-sync-updated', { detail: { synced, failed, errors, syncedInvoices } }));
      window.dispatchEvent(new CustomEvent('mas-financial-invalidated', { detail: { synced, syncedInvoices, timestamp: Date.now() } }));
    }
    return { synced, failed, errors, syncedInvoices };
  }

  for (const item of pending) {
    const targetStoreId = item.payload?.store_id || INITIAL_MOCK_STORE.id;
    const idempotencyKey = item.payload?.idempotency_key || item.local_id;
    try {
      const summary = await syncOfflineInvoicePayload(targetStoreId, item.payload, item.local_id);
      await db.delete('pending_sync_queue', `invoice:${summary.idempotency_key}`).catch(() => undefined);
      if (isValidUUID(idempotencyKey)) {
        await db.delete('pending_sync_queue', `invoice:${idempotencyKey}`).catch(() => undefined);
      }
      synced++;
      syncedInvoices.push({
        local_id: summary.local_id,
        invoice_id: summary.invoice_id,
        server_invoice_number: summary.server_invoice_number,
        client_ref: summary.client_ref,
      });
    } catch (err: any) {
      const formatted = formatUserError(err);
      const errMsg = formatted.message || err?.message || String(err);
      logMasSyncError('invoice', item.payload?.invoice_number || item.local_id, err);
      console.error(`Failed to sync invoice ${item.local_id}:`, errMsg);
      item.sync_status = 'FAILED';
      item.error_message = errMsg;
      item.last_sync_error = {
        code: err?.code || 'ERR_SYNC',
        message: errMsg,
        details: err?.details,
        hint: err?.hint,
      };
      await db.put('offline_invoices', item);
      if (isValidUUID(idempotencyKey)) {
        const qItem = await db.get('pending_sync_queue', `invoice:${idempotencyKey}`).catch(() => undefined);
        if (qItem) {
          await db.put('pending_sync_queue', {
            ...qItem,
            status: 'failed',
            last_error: errMsg,
            updated_at: new Date().toISOString(),
          });
        }
      }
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
      item.payload = sanitizeInvoiceSyncPayload(
        {
          ...item.payload,
          idempotency_key: item.payload.idempotency_key || item.local_id,
          client_bill_id: item.payload.client_bill_id || item.local_id,
          client_ref: item.payload.client_ref || item.payload.invoice_number || item.local_id,
        },
        item.payload.store_id || undefined
      );
    }

    item.sync_status = 'PENDING';
    item.error_message = undefined;
    item.last_sync_error = undefined;
    await db.put('offline_invoices', item);

    const idemKey = item.payload?.idempotency_key || item.local_id;
    if (isValidUUID(idemKey)) {
      const qRec = await db.get('pending_sync_queue', `invoice:${idemKey}`).catch(() => undefined);
      if (qRec) {
        await db.put('pending_sync_queue', {
          ...qRec,
          status: 'pending',
          last_error: null,
          updated_at: new Date().toISOString(),
        });
      }
    }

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
          item.payload = sanitizeInvoiceSyncPayload(
            {
              ...item.payload,
              idempotency_key: item.payload.idempotency_key || item.local_id,
              client_bill_id: item.payload.client_bill_id || item.local_id,
              client_ref: item.payload.client_ref || item.payload.invoice_number || item.local_id,
            },
            item.payload.store_id || storeId || undefined
          );
        }
        item.sync_status = 'PENDING';
        item.error_message = undefined;
        item.last_sync_error = undefined;
        await db.put('offline_invoices', item);

        const idemKey = item.payload?.idempotency_key || item.local_id;
        if (isValidUUID(idemKey)) {
          const qRec = await db.get('pending_sync_queue', `invoice:${idemKey}`).catch(() => undefined);
          if (qRec) {
            await db.put('pending_sync_queue', {
              ...qRec,
              payload: item.payload,
              status: 'pending',
              last_error: null,
              updated_at: new Date().toISOString(),
            });
          }
        }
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
        const idemKey = item.payload?.idempotency_key || item.local_id;
        if (isValidUUID(idemKey)) {
          await db.delete('pending_sync_queue', `invoice:${idemKey}`).catch(() => undefined);
        }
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
    const existing = await db.get('offline_invoices', local_id).catch(() => undefined);
    await db.delete('offline_invoices', local_id);
    const idemKey = existing?.payload?.idempotency_key || local_id;
    if (isValidUUID(idemKey)) {
      await db.delete('pending_sync_queue', `invoice:${idemKey}`).catch(() => undefined);
    }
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

export async function upsertAreaAutoSave(
  storeId: string,
  rawName: string,
  options?: {
    city?: string | null;
    districtName?: string | null;
    existingAreas?: CachedArea[];
  }
): Promise<{ area: CachedArea | null; created: boolean }> {
  const cleanName = String(rawName || '').trim();
  if (!cleanName || !storeId) return { area: null, created: false };

  const localMatch = (options?.existingAreas || []).find(
    (a) => a.name.trim().toLowerCase() === cleanName.toLowerCase()
  );
  if (localMatch) {
    return { area: localMatch, created: false };
  }

  if (
    !isSupabaseConfigured() ||
    !supabase ||
    (typeof navigator !== 'undefined' && !navigator.onLine)
  ) {
    return { area: null, created: false };
  }

  // Escape wildcard chars cleanly for case-insensitive exact match
  const escaped = cleanName.replace(/[%_]/g, (m) => `\\${m}`);
  const { data: existingRows, error: findErr } = await supabase
    .from('areas')
    .select('id, store_id, district_id, code, name, city, assigned_salesman, route_sequence, is_active')
    .eq('store_id', storeId)
    .is('deleted_at', null)
    .ilike('name', escaped)
    .limit(1);

  if (!findErr && existingRows && existingRows.length > 0) {
    const row: any = existingRows[0];
    return {
      area: {
        id: row.id,
        store_id: row.store_id,
        district_id: row.district_id || undefined,
        code: row.code || '',
        name: row.name,
        city: row.city || undefined,
        assigned_salesman: row.assigned_salesman || undefined,
        route_sequence: row.route_sequence ?? 1,
        is_active: row.is_active !== false,
      },
      created: false,
    };
  }

  const slug =
    cleanName
      .replace(/[^A-Za-z0-9]/g, '')
      .toUpperCase()
      .slice(0, 10) || 'AREA';
  const suffix = Math.random().toString(36).slice(2, 6).toUpperCase();
  const candidateId = generateUUID();
  const candidateCode = `AREA-${slug}-${suffix}`;

  const { data: inserted, error: insertErr } = await supabase
    .from('areas')
    .insert({
      id: candidateId,
      store_id: storeId,
      code: candidateCode,
      name: cleanName,
      city: options?.city || options?.districtName || null,
      is_active: true,
    })
    .select('id, store_id, district_id, code, name, city, assigned_salesman, route_sequence, is_active')
    .maybeSingle();

  if (insertErr) {
    if (insertErr.code === '23505') {
      const { data: retryRows } = await supabase
        .from('areas')
        .select('id, store_id, district_id, code, name, city, assigned_salesman, route_sequence, is_active')
        .eq('store_id', storeId)
        .is('deleted_at', null)
        .ilike('name', escaped)
        .limit(1);
      if (retryRows && retryRows.length > 0) {
        const r: any = retryRows[0];
        return {
          area: {
            id: r.id,
            store_id: r.store_id,
            district_id: r.district_id || undefined,
            code: r.code || '',
            name: r.name,
            city: r.city || undefined,
            assigned_salesman: r.assigned_salesman || undefined,
            route_sequence: r.route_sequence ?? 1,
            is_active: r.is_active !== false,
          },
          created: false,
        };
      }
    }
    throw new Error(formatUserError(insertErr).message);
  }

  if (inserted) {
    const r: any = inserted;
    return {
      area: {
        id: r.id,
        store_id: r.store_id,
        district_id: r.district_id || undefined,
        district_name: options?.districtName || undefined,
        code: r.code || candidateCode,
        name: r.name,
        city: r.city || undefined,
        assigned_salesman: r.assigned_salesman || undefined,
        route_sequence: r.route_sequence ?? 1,
        is_active: r.is_active !== false,
      },
      created: true,
    };
  }

  return { area: null, created: false };
}

export async function queueOrSaveReceiptVoucher(payload: {
  store_id: string;
  receipt_id?: string | null;
  idempotency_key: string;
  party_id: string;
  receipt_date: string;
  payment_mode: string;
  net_total_paise: number;
  narration?: string | null;
  allocations: Array<{
    invoice_id: string;
    adjust_paise: number;
    discount_percent: number;
    discount_paise: number;
    remarks?: string;
  }>;
}): Promise<{
  mode: 'ONLINE' | 'OFFLINE_QUEUED';
  receipt_id: string;
  receipt_number: string;
  net_total_paise: number;
  total_adjusted_paise: number;
  total_discount_paise: number;
  excess_on_account_paise: number;
}> {
  const targetStoreId = payload.store_id;
  const writeLock = getStoreWriteLock(targetStoreId);
  if (writeLock) {
    throw new Error(writeLock);
  }

  const isOnline =
    typeof navigator !== 'undefined' && navigator.onLine && isSupabaseConfigured() && Boolean(supabase);

  if (isOnline && supabase) {
    try {
      const timeout = createTimeoutSignal(15_000);
      try {
        const { data, error } = await supabase
          .rpc('save_receipt_voucher_atomic', { p_payload: payload })
          .abortSignal(timeout.signal);
        if (error) throw error;
        if (data && typeof data === 'object' && 'success' in data && !(data as any).success) {
          throw new Error((data as any).message || 'Could not save receipt voucher.');
        }
        const res = (data || {}) as any;
        return {
          mode: 'ONLINE',
          receipt_id: String(res.receipt_id || payload.receipt_id || payload.idempotency_key),
          receipt_number: String(res.receipt_number || 'RCPT'),
          net_total_paise: Number(res.net_total_paise ?? payload.net_total_paise),
          total_adjusted_paise: Number(res.total_adjusted_paise ?? 0),
          total_discount_paise: Number(res.total_discount_paise ?? 0),
          excess_on_account_paise: Number(res.excess_on_account_paise ?? 0),
        };
      } finally {
        timeout.cleanup();
      }
    } catch (err: any) {
      if (!isNetworkOfflineError(err)) {
        throw new Error(formatUserError(err).message);
      }
      // Fall through cleanly to offline sync queue on true network drop
    }
  }

  const db = await getDB();
  const totalDisc = (payload.allocations || []).reduce(
    (sum, a) => sum + Math.max(0, Math.round(Number(a.discount_paise || 0))),
    0
  );
  const totalAdj = (payload.allocations || []).reduce(
    (sum, a) => sum + Math.max(0, Math.round(Number(a.adjust_paise || 0))),
    0
  );
  const excess = Math.max(0, Math.round(payload.net_total_paise || 0) - totalAdj);
  const offlineNum = `OFF-RCPT-${Date.now().toString().slice(-6)}`;
  const nowIso = new Date().toISOString();

  await db.put('pending_sync_queue', {
    queue_id: `receipt:${payload.idempotency_key}`,
    entity_type: 'receipt_voucher',
    entity_id: payload.idempotency_key,
    store_id: targetStoreId,
    payload,
    status: 'pending',
    retry_count: 0,
    last_error: null,
    created_at: nowIso,
    updated_at: nowIso,
  });

  // Update local IndexedDB caches optimistically for immediate offline Ledger & Cash Entry feedback
  try {
    const invTx = db.transaction('cached_invoices', 'readwrite');
    for (const a of payload.allocations || []) {
      const existingInv = await invTx.store.get(a.invoice_id);
      if (existingInv) {
        const settle = Math.max(0, Math.round((a.adjust_paise || 0) + (a.discount_paise || 0)));
        const nextPaid = Math.min(
          Number(existingInv.total_paise || 0),
          Number(existingInv.paid_amount_paise || 0) + settle
        );
        const nextBal = Math.max(0, Number(existingInv.total_paise || 0) - nextPaid);
        await invTx.store.put({
          ...existingInv,
          paid_amount_paise: nextPaid,
          balance_amount_paise: nextBal,
          balance_due_paise: nextBal,
          payment_status: nextBal === 0 ? 'PAID' : nextPaid > 0 ? 'PARTIAL' : 'UNPAID',
        });
      }
    }
    await invTx.done;

    const payTx = db.transaction('cached_payments', 'readwrite');
    for (const a of payload.allocations || []) {
      if ((a.adjust_paise || 0) <= 0 && (a.discount_paise || 0) <= 0) continue;
      await payTx.store.put({
        id: `${payload.idempotency_key}-${a.invoice_id}`,
        store_id: targetStoreId,
        party_id: payload.party_id,
        invoice_id: a.invoice_id,
        payment_number: offlineNum,
        payment_date: payload.receipt_date,
        amount_paise: a.adjust_paise,
        discount_paise: a.discount_paise,
        payment_mode: payload.payment_mode,
        notes: a.remarks || payload.narration || 'Offline Cash Entry allocation',
        status: 'ACTIVE',
      });
    }
    if (excess > 0) {
      await payTx.store.put({
        id: `${payload.idempotency_key}-onacct`,
        store_id: targetStoreId,
        party_id: payload.party_id,
        invoice_id: null,
        payment_number: offlineNum,
        payment_date: payload.receipt_date,
        amount_paise: excess,
        discount_paise: 0,
        payment_mode: payload.payment_mode,
        notes: payload.narration || 'On-Account Receipt Credit (Offline)',
        status: 'ACTIVE',
      });
    }
    await payTx.done;
  } catch {
    // Non-blocking optimistic local cache
  }

  emitMasterQueueUpdated({ storeId: targetStoreId, action: 'enqueued_receipt' });

  return {
    mode: 'OFFLINE_QUEUED',
    receipt_id: payload.idempotency_key,
    receipt_number: offlineNum,
    net_total_paise: Math.max(0, Math.round(payload.net_total_paise || 0)),
    total_adjusted_paise: totalAdj,
    total_discount_paise: totalDisc,
    excess_on_account_paise: excess,
  };
}

/**
 * Pure builder for offline memo modify queue payload (zero plaintext PINs).
 */
export function buildOfflineMemoUpdateQueuePayload(params: {
  storeId: string;
  invoiceId: string;
  rawPayload: Record<string, any>;
  modifyPinHash: string;
}): Record<string, any> {
  const sanitized = sanitizeInvoiceSyncPayload(
    {
      ...(params.rawPayload || {}),
      invoice_id: params.invoiceId,
      id: params.invoiceId,
      modify_pin_hash: String(params.modifyPinHash || '').trim(),
    },
    params.storeId
  );
  delete sanitized.modify_pin;
  delete sanitized.approval_pin;
  return sanitized;
}

/**
 * Pure builder for offline memo delete queue payload (zero plaintext PINs).
 */
export function buildOfflineMemoDeleteQueuePayload(params: {
  storeId: string;
  invoiceId: string;
  invoiceNumber?: string;
  reason?: string;
  deletePinHash: string;
}): Record<string, any> {
  return {
    store_id: params.storeId,
    invoice_id: params.invoiceId,
    invoice_number: params.invoiceNumber || undefined,
    delete_pin_hash: String(params.deletePinHash || '').trim(),
    reason: String(params.reason || '').trim() || 'Deleted offline with Delete Memo PIN',
  };
}

/**
 * Applies a PIN-verified Estimate Memo edit locally in IndexedDB and queues
 * `invoice_update` for server sync upon reconnect (never storing plaintext PINs).
 */
export async function applyOfflineMemoUpdate(params: {
  storeId: string;
  invoiceId: string;
  payload: Record<string, any>;
  modifyPinHash: string;
}): Promise<void> {
  const db = await getDB();
  const cleanPayload = buildOfflineMemoUpdateQueuePayload({
    storeId: params.storeId,
    invoiceId: params.invoiceId,
    rawPayload: params.payload,
    modifyPinHash: params.modifyPinHash,
  });
  const nowIso = new Date().toISOString();

  const existingCached = await db.get('cached_invoices', params.invoiceId).catch(() => undefined);
  const partyRec = cleanPayload.party_id
    ? await db.get('parties', cleanPayload.party_id).catch(() => undefined)
    : undefined;
  const targetIsCash = isSystemCashParty({
    is_system_cash: partyRec?.is_system_cash ?? cleanPayload.is_system_cash,
    is_cash_counter: partyRec?.is_cash_counter ?? cleanPayload.is_cash_counter,
    name: partyRec?.name ?? cleanPayload.party_name,
    code: partyRec?.code,
  });

  const autoCashPaymentId = `${params.invoiceId}-autocash`;
  let computedPaid = Number(cleanPayload.paid_amount_paise ?? 0);
  let computedBalance = Number(cleanPayload.balance_amount_paise ?? 0);
  let computedPayStatus = String(cleanPayload.payment_status || 'UNPAID');

  try {
    const allPay = await db.getAllFromIndex('cached_payments', 'by-store', params.storeId);
    const manualPaid = allPay
      .filter(
        (p: any) =>
          String(p?.invoice_id || '') === params.invoiceId &&
          p?.id !== autoCashPaymentId &&
          !p?.is_auto_cash &&
          String(p?.status || 'ACTIVE').toUpperCase() === 'ACTIVE'
      )
      .reduce((s: number, p: any) => s + Math.max(0, Number(p?.amount_paise || 0) + Number(p?.discount_paise || 0)), 0);

    const netGrand = Number(cleanPayload.grand_total_paise ?? cleanPayload.total_paise ?? 0);
    if (targetIsCash) {
      const targetAuto = Math.max(0, netGrand - manualPaid);
      computedPaid = Math.max(0, netGrand);
      computedBalance = netGrand - computedPaid;
      computedPayStatus = 'PAID';
      if (targetAuto > 0) {
        await db.put('cached_payments', {
          id: autoCashPaymentId,
          store_id: params.storeId,
          party_id: cleanPayload.party_id,
          invoice_id: params.invoiceId,
          payment_number: `CASH-${cleanPayload.invoice_number || params.invoiceId}`,
          payment_date: cleanPayload.invoice_date,
          amount_paise: targetAuto,
          discount_paise: 0,
          payment_mode: 'CASH',
          is_auto_cash: true,
          notes: 'Auto Counter Cash Settlement (Offline)',
          status: 'ACTIVE',
        });
      } else {
        await db.delete('cached_payments', autoCashPaymentId).catch(() => undefined);
      }
    } else {
      await db.delete('cached_payments', autoCashPaymentId).catch(() => undefined);
      computedPaid = manualPaid;
      computedBalance = netGrand - manualPaid;
      computedPayStatus = computedBalance <= 0 && (manualPaid > 0 || netGrand <= 0) ? 'PAID' : manualPaid > 0 ? 'PARTIAL' : 'UNPAID';
    }
  } catch {
    // Non-fatal
  }

  if (existingCached) {
    await db.put('cached_invoices', {
      ...existingCached,
      party_id: cleanPayload.party_id ?? existingCached.party_id,
      invoice_date: cleanPayload.invoice_date || existingCached.invoice_date,
      payment_mode: cleanPayload.payment_mode || existingCached.payment_mode,
      subtotal_paise: cleanPayload.subtotal_paise,
      additional_discount_type: cleanPayload.additional_discount_type,
      additional_discount_value: cleanPayload.additional_discount_value,
      additional_discount_paise: cleanPayload.additional_discount_paise,
      freight_charges_paise: cleanPayload.freight_charges_paise,
      transport_charges_paise: cleanPayload.transport_charges_paise,
      packing_charges_paise: cleanPayload.packing_charges_paise,
      transport_name: cleanPayload.transport_name,
      transporter_name: cleanPayload.transporter_name,
      packed_by: cleanPayload.packed_by,
      notes: cleanPayload.notes,
      total_paise: cleanPayload.total_paise,
      grand_total_paise: cleanPayload.grand_total_paise,
      paid_amount_paise: computedPaid,
      balance_amount_paise: computedBalance,
      balance_due_paise: computedBalance,
      payment_status: computedPayStatus,
      invoice_items: cleanPayload.items || existingCached.invoice_items,
      updated_at: nowIso,
    });
  }

  await db.put('pending_sync_queue', {
    queue_id: `invoice_update:${params.invoiceId}`,
    store_id: params.storeId,
    entity_type: 'invoice_update',
    entity_id: params.invoiceId,
    entity_label: `${cleanPayload.invoice_number || params.invoiceId} (Modified)`,
    payload: cleanPayload,
    status: 'pending',
    retry_count: 0,
    last_error: null,
    created_at: nowIso,
    updated_at: nowIso,
  });

  emitMasterQueueUpdated({ storeId: params.storeId, action: 'enqueued_invoice_update' });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('mas-sync-updated', { detail: { invoiceId: params.invoiceId } }));
    window.dispatchEvent(
      new CustomEvent('mas-financial-invalidated', {
        detail: { source: 'OFFLINE_MEMO_UPDATE', timestamp: Date.now() },
      })
    );
  }
}

export interface LinkedReceiptImpact {
  count: number;
  totalPaymentPaise: number;
  totalDiscountPaise: number;
  hasMultiBillReceipt: boolean;
}

export interface ReceiptAllocationRemovalResult {
  action: 'UNCHANGED' | 'CANCEL_RECEIPT' | 'REDUCE_RECEIPT';
  removedAdjustPaise: number;
  removedDiscountPaise: number;
  nextReceipt: {
    net_total_paise: number;
    total_adjusted_paise: number;
    total_discount_paise: number;
    excess_on_account_paise: number;
    status: string;
    allocations: Array<Record<string, any>>;
  };
}

/**
 * Pure helper mirroring Case A (cancel single-bill receipt) & Case B (reduce multi-bill receipt
 * without moving adjust_paise into excess_on_account_paise) for offline deletion and unit tests.
 */
export function removeInvoiceFromReceiptAllocationsPure(
  receipt: {
    net_total_paise?: number | null;
    total_adjusted_paise?: number | null;
    total_discount_paise?: number | null;
    excess_on_account_paise?: number | null;
    status?: string | null;
    allocations?: Array<Record<string, any>> | null;
  },
  targetInvoiceId: string
): ReceiptAllocationRemovalResult {
  const allAllocs = Array.isArray(receipt.allocations) ? receipt.allocations : [];
  const matching = allAllocs.filter((a) => String(a?.invoice_id || '') === targetInvoiceId);
  if (matching.length === 0) {
    return {
      action: 'UNCHANGED',
      removedAdjustPaise: 0,
      removedDiscountPaise: 0,
      nextReceipt: {
        net_total_paise: Math.max(0, Number(receipt.net_total_paise || 0)),
        total_adjusted_paise: Math.max(0, Number(receipt.total_adjusted_paise || 0)),
        total_discount_paise: Math.max(0, Number(receipt.total_discount_paise || 0)),
        excess_on_account_paise: Math.max(0, Number(receipt.excess_on_account_paise || 0)),
        status: String(receipt.status || 'ACTIVE'),
        allocations: allAllocs,
      },
    };
  }

  const removedAdjustPaise = matching.reduce(
    (sum, a) => sum + Math.max(0, Number(a?.adjust_paise || 0)),
    0
  );
  const removedDiscountPaise = matching.reduce(
    (sum, a) => sum + Math.max(0, Number(a?.discount_paise || 0)),
    0
  );
  const remainingAllocs = allAllocs.filter((a) => String(a?.invoice_id || '') !== targetInvoiceId);
  const excessPaise = Math.max(0, Number(receipt.excess_on_account_paise || 0));

  if (remainingAllocs.length === 0 && excessPaise === 0) {
    return {
      action: 'CANCEL_RECEIPT',
      removedAdjustPaise,
      removedDiscountPaise,
      nextReceipt: {
        net_total_paise: 0,
        total_adjusted_paise: 0,
        total_discount_paise: 0,
        excess_on_account_paise: 0,
        status: 'CANCELLED',
        allocations: [],
      },
    };
  }

  return {
    action: 'REDUCE_RECEIPT',
    removedAdjustPaise,
    removedDiscountPaise,
    nextReceipt: {
      net_total_paise: Math.max(0, Number(receipt.net_total_paise || 0) - removedAdjustPaise),
      total_adjusted_paise: Math.max(0, Number(receipt.total_adjusted_paise || 0) - removedAdjustPaise),
      total_discount_paise: Math.max(0, Number(receipt.total_discount_paise || 0) - removedDiscountPaise),
      excess_on_account_paise: excessPaise,
      status: String(receipt.status || 'ACTIVE'),
      allocations: remainingAllocs,
    },
  };
}

/**
 * Lightweight read-only helper returning linked receipt/payment impact for one or more invoice IDs.
 * Works both online (Supabase) and offline (IndexedDB fallback).
 */
export async function getLinkedReceiptImpact(
  storeId: string,
  invoiceIds: string[]
): Promise<LinkedReceiptImpact> {
  const cleanIds = Array.from(new Set((invoiceIds || []).map((id) => String(id || '').trim()).filter(Boolean)));
  if (!storeId || cleanIds.length === 0) {
    return { count: 0, totalPaymentPaise: 0, totalDiscountPaise: 0, hasMultiBillReceipt: false };
  }

  const isOnline =
    (typeof navigator === 'undefined' || navigator.onLine) &&
    isSupabaseConfigured() &&
    Boolean(supabase);

  if (isOnline && supabase) {
    try {
      const [{ data: allocRows, error: allocErr }, { data: bpRows, error: bpErr }] = await Promise.all([
        supabase
          .from('receipt_allocations')
          .select('receipt_id, invoice_id, adjust_paise, discount_paise, receipt_vouchers!inner(id, status, excess_on_account_paise)')
          .eq('store_id', storeId)
          .in('invoice_id', cleanIds),
        supabase
          .from('bill_payments')
          .select('id, invoice_id, receipt_id, amount_paise, discount_paise, status')
          .eq('store_id', storeId)
          .in('invoice_id', cleanIds)
          .is('receipt_id', null),
      ]);

      if (!allocErr && !bpErr) {
        const activeAllocs = (allocRows || []).filter((r: any) => {
          const st = String(r?.receipt_vouchers?.status || 'ACTIVE').toUpperCase();
          return st !== 'CANCELLED' && st !== 'VOIDED' && st !== 'DELETED';
        });

        const receiptIds = Array.from(
          new Set(activeAllocs.map((r: any) => String(r.receipt_id || '')).filter(Boolean))
        );

        let hasMultiBillReceipt = activeAllocs.some(
          (r: any) => Number(r?.receipt_vouchers?.excess_on_account_paise || 0) > 0
        );

        if (receiptIds.length > 0 && !hasMultiBillReceipt) {
          const { data: siblingAllocs } = await supabase
            .from('receipt_allocations')
            .select('receipt_id, invoice_id')
            .eq('store_id', storeId)
            .in('receipt_id', receiptIds);
          const targetSet = new Set(cleanIds);
          hasMultiBillReceipt = (siblingAllocs || []).some(
            (s: any) => !targetSet.has(String(s.invoice_id || ''))
          );
        }

        const activeStandaloneBps = (bpRows || []).filter((bp: any) => {
          const st = String(bp?.status || 'ACTIVE').toUpperCase();
          return st !== 'CANCELLED' && st !== 'VOIDED' && st !== 'DELETED';
        });

        const totalPaymentPaise =
          activeAllocs.reduce((sum: number, r: any) => sum + Math.max(0, Number(r.adjust_paise || 0)), 0) +
          activeStandaloneBps.reduce((sum: number, bp: any) => sum + Math.max(0, Number(bp.amount_paise || 0)), 0);

        const totalDiscountPaise =
          activeAllocs.reduce((sum: number, r: any) => sum + Math.max(0, Number(r.discount_paise || 0)), 0) +
          activeStandaloneBps.reduce((sum: number, bp: any) => sum + Math.max(0, Number(bp.discount_paise || 0)), 0);

        return {
          count: receiptIds.length + activeStandaloneBps.length,
          totalPaymentPaise,
          totalDiscountPaise,
          hasMultiBillReceipt,
        };
      }
    } catch {
      // Fall through to IndexedDB offline inspection
    }
  }

  if (typeof window === 'undefined') {
    return { count: 0, totalPaymentPaise: 0, totalDiscountPaise: 0, hasMultiBillReceipt: false };
  }

  try {
    const targetSet = new Set(cleanIds);
    const allPayments = await getCachedServerPaymentsForOffline(storeId);
    const activePayments = allPayments.filter((p: any) => {
      const st = String(p?.status || 'ACTIVE').toUpperCase();
      return st !== 'CANCELLED' && st !== 'VOIDED' && st !== 'DELETED';
    });

    const matchingPayments = activePayments.filter((p: any) =>
      targetSet.has(String(p?.invoice_id || ''))
    );

    const receiptKeys = new Set<string>();
    let totalPaymentPaise = 0;
    let totalDiscountPaise = 0;
    let hasMultiBillReceipt = false;

    for (const p of matchingPayments) {
      totalPaymentPaise += Math.max(0, Number(p?.amount_paise || 0));
      totalDiscountPaise += Math.max(0, Number(p?.discount_paise || 0));
      const key = String(p?.receipt_id || p?.payment_number || p?.id || '');
      if (key) receiptKeys.add(key);

      if (p?.receipt_id || p?.payment_number) {
        const siblingExists = activePayments.some((other: any) => {
          const sameReceipt = p.receipt_id
            ? other.receipt_id === p.receipt_id
            : other.payment_number && other.payment_number === p.payment_number;
          return sameReceipt && !targetSet.has(String(other?.invoice_id || ''));
        });
        if (siblingExists) hasMultiBillReceipt = true;
      }
    }

    // Fallback for offline/Counter Cash invoices that have paid_amount_paise without a cached_payments row
    if (matchingPayments.length === 0) {
      const db = await getDB();
      for (const invId of cleanIds) {
        const inv =
          (await db.get('cached_invoices', invId).catch(() => undefined)) ||
          (await db.get('offline_invoices', invId).catch(() => undefined));
        const paid = Math.max(0, Number(inv?.paid_amount_paise ?? inv?.payload?.paid_amount_paise ?? 0));
        if (paid > 0) {
          totalPaymentPaise += paid;
          receiptKeys.add(`inline:${invId}`);
        }
      }
    }

    return {
      count: receiptKeys.size,
      totalPaymentPaise,
      totalDiscountPaise,
      hasMultiBillReceipt,
    };
  } catch {
    return { count: 0, totalPaymentPaise: 0, totalDiscountPaise: 0, hasMultiBillReceipt: false };
  }
}

/**
 * Immediately marks deleted invoice IDs as CANCELLED in local IndexedDB caches and broadcasts
 * `mas:invoices-deleted` so Billing Prev/Next history and open screens clean up instantaneously.
 */
export async function markInvoicesDeletedLocally(
  storeId: string,
  invoiceIds: string[]
): Promise<void> {
  const cleanIds = Array.from(new Set(invoiceIds.map((id) => String(id || '').trim()).filter(Boolean)));
  if (!storeId || cleanIds.length === 0) return;
  try {
    const db = await getDB();
    const nowIso = new Date().toISOString();
    for (const id of cleanIds) {
      await db.delete('offline_invoices', id).catch(() => undefined);
      const existingCached = await db.get('cached_invoices', id).catch(() => undefined);
      if (existingCached) {
        await db
          .put('cached_invoices', {
            ...existingCached,
            status: 'CANCELLED',
            payment_status: 'CANCELLED',
            paid_amount_paise: 0,
            balance_amount_paise: 0,
            balance_due_paise: 0,
            voided_at: nowIso,
            updated_at: nowIso,
          })
          .catch(() => undefined);
      }
    }
  } catch {
    // Non-fatal if IndexedDB is unavailable
  }
  emitInvoicesDeleted(storeId, cleanIds);
}

/**
 * Detects reliably whether an invoice/memo is local-only (LOC-*, OFFLINE-*, pending/failed sync,
 * has an unsynced create job in pending_sync_queue, or non-server UUID).
 */
export async function isUnsyncedLocalMemoInStore(
  storeId: string,
  invoiceId: string,
  invoiceNumber?: string | null
): Promise<boolean> {
  if (isLocalOnlyInvoiceRecord({ id: invoiceId, invoiceNumber })) {
    return true;
  }
  try {
    const db = await getDB();
    const offRec = await db.get('offline_invoices', invoiceId).catch(() => undefined);
    if (offRec) {
      if (
        isLocalOnlyInvoiceRecord({
          id: invoiceId,
          invoiceNumber: invoiceNumber || offRec?.payload?.invoice_number,
          syncStatus: offRec?.sync_status,
          hasPendingCreateJob: true,
        })
      ) {
        return true;
      }
    }
    const qItems = await db.getAllFromIndex('pending_sync_queue', 'by-store', storeId).catch(() => []);
    const hasPendingCreate = qItems.some(
      (q: any) =>
        q?.entity_type === 'invoice' &&
        (q?.entity_id === invoiceId ||
          q?.local_invoice?.local_id === invoiceId ||
          q?.payload?.client_bill_id === invoiceId ||
          q?.payload?.idempotency_key === invoiceId)
    );
    return hasPendingCreate;
  } catch {
    return false;
  }
}

/**
 * Applies a PIN-verified Estimate Memo deletion locally in IndexedDB (mirroring Case A
 * single-bill receipt cancellation, Case B multi-bill receipt reduction with zero On-Account
 * leftover, and signed stock delta restoration) and purges ALL queue jobs for local-only LOC-*
 * memos (or queues `invoice_delete` for already-synced server bills, never storing plaintext PINs).
 */
export async function applyOfflineMemoDelete(params: {
  storeId: string;
  invoiceId: string;
  invoiceNumber?: string;
  reason?: string;
  deletePinHash: string;
  forceLocalOnly?: boolean;
}): Promise<void> {
  const db = await getDB();
  const nowIso = new Date().toISOString();

  const offlineRec = await db.get('offline_invoices', params.invoiceId).catch(() => undefined);
  const existingCached = await db.get('cached_invoices', params.invoiceId).catch(() => undefined);
  const isLocalOnly =
    Boolean(params.forceLocalOnly) ||
    Boolean(offlineRec) ||
    (await isUnsyncedLocalMemoInStore(params.storeId, params.invoiceId, params.invoiceNumber));

  // Restore signed stock deltas in IndexedDB products cache
  const lineItems: any[] = Array.isArray(existingCached?.invoice_items)
    ? existingCached.invoice_items
    : Array.isArray(offlineRec?.payload?.items)
    ? offlineRec.payload.items
    : [];

  if (lineItems.length > 0) {
    try {
      const prodTx = db.transaction('products', 'readwrite');
      for (const ln of lineItems) {
        const pid = ln?.product_id;
        if (!pid) continue;
        const cachedProd = await prodTx.store.get(pid);
        if (!cachedProd) continue;
        const delta = computeSignedStockReversalDelta({
          baseQuantityDeducted: ln?.base_quantity_deducted,
          quantity: ln?.quantity_billed ?? ln?.quantity,
          ratePaise: ln?.unit_rate_paise ?? ln?.rate_paise,
        });
        if (!Number.isFinite(delta) || delta === 0) continue;
        await prodTx.store.put({
          ...cachedProd,
          current_stock_base_qty: Number(cachedProd.current_stock_base_qty || 0) + delta,
        });
      }
      await prodTx.done;
    } catch {
      // Non-fatal if local product cache is partial
    }
  }

  // Mirror Case A & Case B in IndexedDB cached_payments
  try {
    const allPayments = await db.getAllFromIndex('cached_payments', 'by-store', params.storeId);
    const payTx = db.transaction('cached_payments', 'readwrite');
    for (const p of allPayments) {
      if (String(p?.invoice_id || '') === params.invoiceId && p?.id) {
        await payTx.store.delete(p.id);
      }
    }
    await payTx.done;
  } catch {
    // Non-fatal
  }

  // Mirror Case A & Case B in pending_sync_queue receipt_voucher items
  try {
    const qItems = await db.getAllFromIndex('pending_sync_queue', 'by-store', params.storeId);
    for (const q of qItems) {
      if (q?.entity_type !== 'receipt_voucher' || !q?.payload) continue;
      const res = removeInvoiceFromReceiptAllocationsPure(q.payload, params.invoiceId);
      if (res.action === 'CANCEL_RECEIPT') {
        await db.delete('pending_sync_queue', q.queue_id);
      } else if (res.action === 'REDUCE_RECEIPT') {
        await db.put('pending_sync_queue', {
          ...q,
          payload: {
            ...q.payload,
            ...res.nextReceipt,
          },
          updated_at: nowIso,
        });
      }
    }
  } catch {
    // Non-fatal
  }

  if (isLocalOnly) {
    await db.delete('offline_invoices', params.invoiceId).catch(() => undefined);
    await db.delete('cached_invoices', params.invoiceId).catch(() => undefined);
    const idem = offlineRec?.payload?.idempotency_key || params.invoiceId;
    try {
      const qAll = await db.getAllFromIndex('pending_sync_queue', 'by-store', params.storeId);
      for (const q of qAll) {
        if (
          (q?.entity_type === 'invoice' ||
            q?.entity_type === 'invoice_update' ||
            q?.entity_type === 'invoice_delete') &&
          (q?.entity_id === params.invoiceId ||
            q?.entity_id === idem ||
            q?.local_invoice?.local_id === params.invoiceId ||
            q?.payload?.invoice_id === params.invoiceId ||
            q?.payload?.client_bill_id === params.invoiceId ||
            q?.payload?.idempotency_key === idem)
        ) {
          await db.delete('pending_sync_queue', q.queue_id).catch(() => undefined);
        }
      }
    } catch {
      await db.delete('pending_sync_queue', `invoice:${idem}`).catch(() => undefined);
    }
    emitMasterQueueUpdated({ storeId: params.storeId, action: 'deleted_offline_memo' });
    emitInvoicesDeleted(params.storeId, [params.invoiceId]);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('mas-sync-updated', { detail: { invoiceId: params.invoiceId } }));
      window.dispatchEvent(
        new CustomEvent('mas-financial-invalidated', {
          detail: { source: 'OFFLINE_MEMO_DELETE', timestamp: Date.now() },
        })
      );
    }
    return;
  }

  if (existingCached) {
    await db.put('cached_invoices', {
      ...existingCached,
      status: 'CANCELLED',
      payment_status: 'CANCELLED',
      paid_amount_paise: 0,
      balance_amount_paise: 0,
      balance_due_paise: 0,
      voided_at: nowIso,
      updated_at: nowIso,
    });
  }
  emitInvoicesDeleted(params.storeId, [params.invoiceId]);

  const cleanPayload = buildOfflineMemoDeleteQueuePayload(params);
  await db.delete('pending_sync_queue', `invoice_update:${params.invoiceId}`).catch(() => undefined);
  await db.put('pending_sync_queue', {
    queue_id: `invoice_delete:${params.invoiceId}`,
    store_id: params.storeId,
    entity_type: 'invoice_delete',
    entity_id: params.invoiceId,
    entity_label: `${params.invoiceNumber || params.invoiceId} (Deleted)`,
    payload: cleanPayload,
    status: 'pending',
    retry_count: 0,
    last_error: null,
    created_at: nowIso,
    updated_at: nowIso,
  });

  emitMasterQueueUpdated({ storeId: params.storeId, action: 'enqueued_invoice_delete' });
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('mas-sync-updated', { detail: { invoiceId: params.invoiceId } }));
    window.dispatchEvent(
      new CustomEvent('mas-financial-invalidated', {
        detail: { source: 'OFFLINE_MEMO_DELETE', timestamp: Date.now() },
      })
    );
  }
}

export async function getCachedB2BDocuments(
  storeId: string,
  docType?: string
): Promise<Array<Record<string, any>>> {
  if (!storeId || typeof window === 'undefined') return [];
  const db = await getDB();
  const rows = await db.getAllFromIndex('b2b_documents', 'by-store', storeId);
  return rows
    .filter((r) => !docType || r.doc_type === docType)
    .sort((a, b) => String(b.doc_date || '').localeCompare(String(a.doc_date || '')) || String(b.created_at || '').localeCompare(String(a.created_at || '')));
}

export async function saveCachedB2BDocuments(
  docs: Array<Record<string, any>>
): Promise<void> {
  if (typeof window === 'undefined' || !Array.isArray(docs) || docs.length === 0) return;
  const db = await getDB();
  const tx = db.transaction('b2b_documents', 'readwrite');
  for (const doc of docs) {
    if (doc?.id) {
      await tx.store.put(doc);
    }
  }
  await tx.done;
}

export async function queueOfflineB2BDocument(
  storeId: string,
  docPayload: Record<string, any>
): Promise<void> {
  assertMasterWriteAllowed(storeId);
  const db = await getDB();
  const nowIso = new Date().toISOString();
  const docId = isValidUUID(docPayload.id) ? docPayload.id : generateUUID();
  const idempotencyKey = isValidUUID(docPayload.idempotency_key)
    ? docPayload.idempotency_key
    : generateUUID();
  const docNumber = String(docPayload.doc_number || `OFFLINE-${docPayload.doc_type || 'DOC'}`).trim();

  const cachedDoc = {
    ...docPayload,
    id: docId,
    store_id: storeId,
    doc_number: docNumber,
    idempotency_key: idempotencyKey,
    sync_status: 'PENDING',
    updated_at: nowIso,
    created_at: docPayload.created_at || nowIso,
  };
  await db.put('b2b_documents', cachedDoc);

  await db.put('pending_sync_queue', {
    queue_id: `b2b_document:${idempotencyKey}`,
    store_id: storeId,
    entity_type: 'b2b_document',
    entity_id: idempotencyKey,
    entity_label: `${docNumber} (${docPayload.party_name || 'Party'})`,
    payload: {
      ...docPayload,
      store_id: storeId,
      idempotency_key: idempotencyKey,
    },
    status: 'pending',
    retry_count: 0,
    last_error: null,
    created_at: nowIso,
    updated_at: nowIso,
  });

  emitMasterQueueUpdated({ storeId, action: 'enqueued_b2b_document' });
}

export async function enqueueStoreMemoPinsSync(params: {
  storeId: string;
  memo_modify_pin_hash?: string | null;
  memo_delete_pin_hash?: string | null;
  old_modify_pin_hash?: string | null;
  old_delete_pin_hash?: string | null;
}): Promise<void> {
  const storeId = String(params.storeId || '').trim();
  if (!storeId) {
    throw new Error('Store ID is required to queue memo PIN sync.');
  }

  const rawMod = params.memo_modify_pin_hash ? String(params.memo_modify_pin_hash).trim().toLowerCase() : null;
  const rawDel = params.memo_delete_pin_hash ? String(params.memo_delete_pin_hash).trim().toLowerCase() : null;
  const rawOldMod = params.old_modify_pin_hash ? String(params.old_modify_pin_hash).trim().toLowerCase() : null;
  const rawOldDel = params.old_delete_pin_hash ? String(params.old_delete_pin_hash).trim().toLowerCase() : null;

  if (rawMod && !/^[0-9a-f]{64}$/.test(rawMod)) {
    throw new Error('Modify Memo PIN hash must be a 64-character lowercase hex digest.');
  }
  if (rawDel && !/^[0-9a-f]{64}$/.test(rawDel)) {
    throw new Error('Delete Memo PIN hash must be a 64-character lowercase hex digest.');
  }
  if (!rawMod && !rawDel) {
    return;
  }

  const db = await getDB();
  const queueId = `store_memo_pins:${storeId}`;
  const existing = await db.get('pending_sync_queue', queueId).catch(() => undefined);
  const nowIso = new Date().toISOString();

  const mergedModHash = rawMod ?? (existing?.payload?.memo_modify_pin_hash || null);
  const mergedDelHash = rawDel ?? (existing?.payload?.memo_delete_pin_hash || null);
  const mergedOldModHash = rawOldMod ?? (existing?.payload?.old_modify_pin_hash || null);
  const mergedOldDelHash = rawOldDel ?? (existing?.payload?.old_delete_pin_hash || null);

  await db.put('pending_sync_queue', {
    queue_id: queueId,
    store_id: storeId,
    entity_type: 'store_memo_pins',
    entity_id: storeId,
    entity_label: 'Store Memo Security PINs',
    payload: {
      store_id: storeId,
      memo_modify_pin_hash: mergedModHash,
      memo_delete_pin_hash: mergedDelHash,
      old_modify_pin_hash: mergedOldModHash,
      old_delete_pin_hash: mergedOldDelHash,
    },
    status: 'pending',
    retry_count: 0,
    last_error: null,
    created_at: existing?.created_at || nowIso,
    updated_at: nowIso,
  });

  emitMasterQueueUpdated({ storeId, action: 'enqueued_store_memo_pins' });
}
