import {
  getAllOfflineInvoices,
  getCachedParties,
  getCachedProducts,
  getCachedServerAreasForOffline,
  getCachedServerInvoicesForOffline,
  getCachedServerPaymentsForOffline,
  getDB,
  getPendingSyncQueueItems,
  isValidUUID,
  type LocalBackupRecord,
} from '@/lib/offline-store';
import { isTauriRuntime } from '@/lib/printer-config';

export const MAX_ROLLING_LOCAL_BACKUPS = 3;
export const BACKUP_SUBDIR = 'backups';
export const WEEKLY_PLATFORM_BACKUP_MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;

export function isWeeklyBackupOverdue(
  lastExportedAt?: string | null,
  nowMs: number = Date.now()
): boolean {
  if (!lastExportedAt) return true;
  const ts = Date.parse(lastExportedAt);
  if (!Number.isFinite(ts)) return true;
  return nowMs - ts > WEEKLY_PLATFORM_BACKUP_MAX_AGE_MS;
}

export interface ParsedLocalBackupEnvelope {
  schema_version: number;
  store_id: string;
  store_name: string;
  trigger: 'DAILY_AUTO' | 'PRE_BULK_IMPORT' | 'MANUAL';
  created_at: string;
  backup_date: string;
  counts: LocalBackupRecord['counts'];
  data: {
    parties: any[];
    party_opening_bills: any[];
    areas: any[];
    products: any[];
    product_sizes: any[];
    invoices: any[];
    offline_invoices: any[];
    payments: any[];
    pending_sync_queue: any[];
  };
}

export function getStoreShortId(storeId: string): string {
  return String(storeId || 'store')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toLowerCase()
    .slice(0, 8) || 'store';
}

export function getLocalDateStamp(d: Date = new Date()): string {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function buildBackupFilename(
  storeId: string,
  dateStr: string,
  uniqueTimeSuffix?: string
): string {
  const shortId = getStoreShortId(storeId);
  const safeDate = String(dateStr || getLocalDateStamp()).replace(/[^0-9-]/g, '');
  if (uniqueTimeSuffix) {
    const cleanSuffix = uniqueTimeSuffix.replace(/[^a-zA-Z0-9-]/g, '');
    return `mas_${shortId}_${safeDate}_${cleanSuffix}.json`;
  }
  return `mas_${shortId}_${safeDate}.json`;
}

export function pruneRollingBackups<T extends { created_at: string; backup_id: string }>(
  records: T[],
  maxCopies: number = MAX_ROLLING_LOCAL_BACKUPS
): { keep: T[]; drop: T[] } {
  const limit = Math.max(1, maxCopies);
  const sorted = [...records].sort((a, b) => {
    const cmpDate = (b.created_at || '').localeCompare(a.created_at || '');
    if (cmpDate !== 0) return cmpDate;
    return (b.backup_id || '').localeCompare(a.backup_id || '');
  });
  return {
    keep: sorted.slice(0, limit),
    drop: sorted.slice(limit),
  };
}

export function pruneBackupFilenamesForStore(
  filenames: string[],
  storeId: string,
  maxCopies: number = MAX_ROLLING_LOCAL_BACKUPS
): { keep: string[]; drop: string[] } {
  const limit = Math.max(1, maxCopies);
  const shortId = getStoreShortId(storeId);
  const prefix = `mas_${shortId}_`;
  const matching = filenames
    .filter((f) => typeof f === 'string' && f.startsWith(prefix) && f.endsWith('.json'))
    .sort((a, b) => b.localeCompare(a));
  return {
    keep: matching.slice(0, limit),
    drop: matching.slice(limit),
  };
}

export async function buildStoreLocalBackupSnapshot(
  storeId: string,
  storeName: string,
  trigger: 'DAILY_AUTO' | 'PRE_BULK_IMPORT' | 'MANUAL' = 'MANUAL'
): Promise<LocalBackupRecord> {
  const now = new Date();
  const createdAt = now.toISOString();
  const backupDate = getLocalDateStamp(now);
  const timeSuffix = `${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}${String(now.getSeconds()).padStart(2, '0')}`;
  const backupId = `${storeId}:${backupDate}:${timeSuffix}:${Math.random().toString(36).slice(2, 6)}`;

  const [
    allParties,
    allProducts,
    areas,
    cachedInvoices,
    offlineInvoices,
    payments,
    queueItems,
  ] = await Promise.all([
    getCachedParties(),
    getCachedProducts(),
    getCachedServerAreasForOffline(storeId),
    getCachedServerInvoicesForOffline(storeId),
    getAllOfflineInvoices(storeId),
    getCachedServerPaymentsForOffline(storeId),
    getPendingSyncQueueItems(storeId),
  ]);

  const parties = allParties.filter((p) => !p.store_id || p.store_id === storeId);
  const products = allProducts.filter((p) => !p.store_id || p.store_id === storeId);
  const productSizes: any[] = [];
  for (const prod of products) {
    const vars = Array.isArray(prod.variants) ? prod.variants : [];
    for (const v of vars) {
      productSizes.push({ ...v, product_id: v.product_id || prod.id, store_id: v.store_id || storeId });
    }
  }

  const openingBills: any[] = [];
  const seenBillIds = new Set<string>();
  for (const p of parties) {
    const bills = Array.isArray(p.opening_bills) ? p.opening_bills : [];
    for (const b of bills) {
      if (b?.id && !seenBillIds.has(b.id)) {
        seenBillIds.add(b.id);
        openingBills.push({ ...b, store_id: b.store_id || storeId });
      }
    }
  }
  for (const q of queueItems) {
    if (q.entity_type === 'party_opening_bill' && q.local_opening_bill) {
      if (!seenBillIds.has(q.local_opening_bill.id)) {
        seenBillIds.add(q.local_opening_bill.id);
        openingBills.push({ ...q.local_opening_bill, store_id: storeId });
      }
    }
  }

  let invoiceItemsCount = 0;
  for (const inv of cachedInvoices) {
    invoiceItemsCount += Array.isArray(inv?.invoice_items) ? inv.invoice_items.length : 0;
  }
  for (const off of offlineInvoices) {
    invoiceItemsCount += Array.isArray(off?.payload?.items) ? off.payload.items.length : 0;
  }

  const counts: LocalBackupRecord['counts'] = {
    parties: parties.length,
    party_opening_bills: openingBills.length,
    areas: areas.length,
    products: products.length,
    product_sizes: productSizes.length,
    invoices: cachedInvoices.length + offlineInvoices.length,
    invoice_items: invoiceItemsCount,
    payments: payments.length,
    pending_sync_queue: queueItems.length,
  };

  const envelope: ParsedLocalBackupEnvelope = {
    schema_version: 1,
    store_id: storeId,
    store_name: storeName || 'MAS Store',
    trigger,
    created_at: createdAt,
    backup_date: backupDate,
    counts,
    data: {
      parties,
      party_opening_bills: openingBills,
      areas,
      products,
      product_sizes: productSizes,
      invoices: cachedInvoices,
      offline_invoices: offlineInvoices,
      payments,
      pending_sync_queue: queueItems,
    },
  };

  const snapshotJson = JSON.stringify(envelope);
  const fileName =
    trigger === 'DAILY_AUTO'
      ? buildBackupFilename(storeId, backupDate)
      : buildBackupFilename(storeId, backupDate, timeSuffix);

  return {
    backup_id: backupId,
    store_id: storeId,
    store_name: storeName || 'MAS Store',
    trigger,
    created_at: createdAt,
    backup_date: backupDate,
    file_name: fileName,
    byte_size: new Blob([snapshotJson]).size,
    counts,
    snapshot_json: snapshotJson,
  };
}

async function writeAndPruneTauriBackupFile(record: LocalBackupRecord): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    const fs = await import('@tauri-apps/plugin-fs');
    const baseOpts = { baseDir: fs.BaseDirectory.AppLocalData };

    await fs.mkdir(BACKUP_SUBDIR, { recursive: true, ...baseOpts });

    const filename =
      record.file_name || buildBackupFilename(record.store_id, record.backup_date);
    await fs.writeTextFile(
      `${BACKUP_SUBDIR}/${filename}`,
      record.snapshot_json,
      baseOpts
    );

    const entries = await fs.readDir(BACKUP_SUBDIR, baseOpts);
    const filenames = entries.map((e) => e.name).filter((n): n is string => Boolean(n));
    const { drop } = pruneBackupFilenamesForStore(
      filenames,
      record.store_id,
      MAX_ROLLING_LOCAL_BACKUPS
    );

    for (const oldFile of drop) {
      await fs.remove(`${BACKUP_SUBDIR}/${oldFile}`, baseOpts).catch(() => undefined);
    }
  } catch (err) {
    console.warn('[MAS Backup] Tauri filesystem backup write failed:', err);
  }
}

export async function runLocalStoreBackup(params: {
  storeId: string;
  storeName: string;
  trigger?: 'DAILY_AUTO' | 'PRE_BULK_IMPORT' | 'MANUAL';
}): Promise<LocalBackupRecord> {
  const { storeId, storeName, trigger = 'MANUAL' } = params;
  if (!storeId || !isValidUUID(storeId)) {
    throw new Error('Select an active company before running a local backup.');
  }

  const record = await buildStoreLocalBackupSnapshot(storeId, storeName, trigger);
  const db = await getDB();
  await db.put('local_backups', record);

  // Prune IndexedDB rolling snapshots strictly for this store_id
  const storeRecords = await db.getAllFromIndex('local_backups', 'by-store', storeId);
  const { drop } = pruneRollingBackups(storeRecords, MAX_ROLLING_LOCAL_BACKUPS);
  if (drop.length > 0) {
    const tx = db.transaction('local_backups', 'readwrite');
    for (const oldRec of drop) {
      await tx.store.delete(oldRec.backup_id);
    }
    await tx.done;
  }

  if (isTauriRuntime()) {
    await writeAndPruneTauriBackupFile(record);
  }

  if (typeof window !== 'undefined') {
    if (trigger === 'DAILY_AUTO') {
      try {
        window.localStorage.setItem(`mas_last_daily_backup_${storeId}`, record.backup_date);
      } catch {
        // ignore storage quota errors
      }
    }
    window.dispatchEvent(new CustomEvent('mas-local-backup-updated', { detail: { storeId } }));
  }

  return record;
}

export async function maybeRunDailyLocalBackup(
  storeId?: string | null,
  storeName?: string | null
): Promise<void> {
  if (typeof window === 'undefined' || !storeId || !isValidUUID(storeId)) return;
  try {
    const today = getLocalDateStamp();
    const lastKey = `mas_last_daily_backup_${storeId}`;
    if (window.localStorage.getItem(lastKey) === today) return;
    await runLocalStoreBackup({
      storeId,
      storeName: storeName || 'MAS Store',
      trigger: 'DAILY_AUTO',
    });
  } catch (err) {
    console.warn('[MAS Backup] Daily automatic backup notice:', err);
  }
}

export async function listStoreLocalBackups(storeId?: string | null): Promise<LocalBackupRecord[]> {
  if (typeof window === 'undefined' || !storeId) return [];
  try {
    const db = await getDB();
    const rows = await db.getAllFromIndex('local_backups', 'by-store', storeId);
    return rows.sort((a, b) => (b.created_at || '').localeCompare(a.created_at || ''));
  } catch {
    return [];
  }
}

export function downloadLocalBackupJson(record: LocalBackupRecord): void {
  if (typeof window === 'undefined') return;
  const filename =
    record.file_name || buildBackupFilename(record.store_id, record.backup_date);
  const blob = new Blob([record.snapshot_json], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function openTauriBackupsFolder(): Promise<{ opened: boolean; path?: string; error?: string }> {
  if (!isTauriRuntime()) {
    return { opened: false, error: 'Folder shortcut is only available in Tauri Desktop.' };
  }
  try {
    const [pathMod, openerMod, fsMod] = await Promise.all([
      import('@tauri-apps/api/path'),
      import('@tauri-apps/plugin-opener'),
      import('@tauri-apps/plugin-fs'),
    ]);
    await fsMod.mkdir(BACKUP_SUBDIR, {
      recursive: true,
      baseDir: fsMod.BaseDirectory.AppLocalData,
    });
    const appDataDir = await pathMod.appLocalDataDir();
    const backupsPath = await pathMod.join(appDataDir, BACKUP_SUBDIR);
    await openerMod.openPath(backupsPath);
    return { opened: true, path: backupsPath };
  } catch (err: any) {
    return {
      opened: false,
      error: err?.message || 'Could not open backups directory.',
    };
  }
}

export function parseAndValidateLocalBackup(
  jsonText: string,
  expectedStoreId?: string | null
): ParsedLocalBackupEnvelope {
  let parsed: any;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    throw new Error('Invalid JSON file. Please choose a valid MAS local backup (.json).');
  }
  if (!parsed || typeof parsed !== 'object' || !parsed.store_id || !parsed.data) {
    throw new Error('Missing MAS backup envelope fields (store_id or data).');
  }
  if (expectedStoreId && parsed.store_id !== expectedStoreId) {
    throw new Error(
      `Store mismatch: this backup belongs to "${parsed.store_name || parsed.store_id}", not the currently active company.`
    );
  }
  return parsed as ParsedLocalBackupEnvelope;
}

export async function restoreBackupToLocalCache(
  jsonText: string,
  expectedStoreId: string
): Promise<LocalBackupRecord['counts']> {
  const parsed = parseAndValidateLocalBackup(jsonText, expectedStoreId);
  const db = await getDB();

  const {
    parties = [],
    areas = [],
    products = [],
    invoices = [],
    offline_invoices = [],
    payments = [],
    pending_sync_queue = [],
  } = parsed.data;

  // Restore strictly into local IndexedDB stores without touching cloud PostgreSQL
  if (Array.isArray(parties) && parties.length > 0) {
    const tx = db.transaction('parties', 'readwrite');
    for (const p of parties) {
      if (p?.id) await tx.store.put({ ...p, store_id: p.store_id || expectedStoreId });
    }
    await tx.done;
  }

  if (Array.isArray(areas) && areas.length > 0) {
    const tx = db.transaction('cached_areas', 'readwrite');
    for (const a of areas) {
      if (a?.id) await tx.store.put({ ...a, store_id: a.store_id || expectedStoreId });
    }
    await tx.done;
  }

  if (Array.isArray(products) && products.length > 0) {
    const tx = db.transaction('products', 'readwrite');
    for (const prod of products) {
      if (prod?.id) await tx.store.put({ ...prod, store_id: prod.store_id || expectedStoreId });
    }
    await tx.done;
  }

  if (Array.isArray(invoices) && invoices.length > 0) {
    const tx = db.transaction('cached_invoices', 'readwrite');
    for (const inv of invoices) {
      if (inv?.id) await tx.store.put({ ...inv, store_id: inv.store_id || expectedStoreId });
    }
    await tx.done;
  }

  if (Array.isArray(payments) && payments.length > 0) {
    const tx = db.transaction('cached_payments', 'readwrite');
    for (const pay of payments) {
      if (pay?.id) await tx.store.put({ ...pay, store_id: pay.store_id || expectedStoreId });
    }
    await tx.done;
  }

  if (Array.isArray(offline_invoices) && offline_invoices.length > 0) {
    const tx = db.transaction('offline_invoices', 'readwrite');
    for (const off of offline_invoices) {
      if (off?.local_id) await tx.store.put(off);
    }
    await tx.done;
  }

  if (Array.isArray(pending_sync_queue) && pending_sync_queue.length > 0) {
    const tx = db.transaction('pending_sync_queue', 'readwrite');
    for (const q of pending_sync_queue) {
      if (q?.queue_id) {
        await tx.store.put({ ...q, store_id: q.store_id || expectedStoreId });
      }
    }
    await tx.done;
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent('mas-sync-updated', { detail: { restoredBackup: true } }));
    window.dispatchEvent(
      new CustomEvent('mas-financial-invalidated', {
        detail: { source: 'LOCAL_BACKUP_RESTORE', timestamp: Date.now() },
      })
    );
  }

  return parsed.counts;
}
