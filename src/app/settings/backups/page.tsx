'use client';

import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  CheckCircle2,
  Database,
  Download,
  FolderOpen,
  HardDrive,
  RefreshCw,
  ShieldCheck,
  Upload,
  AlertTriangle,
} from 'lucide-react';
import { useQueryClient } from '@tanstack/react-query';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { type LocalBackupRecord, isValidUUID } from '@/lib/offline-store';
import {
  downloadLocalBackupJson,
  listStoreLocalBackups,
  openTauriBackupsFolder,
  parseAndValidateLocalBackup,
  restoreBackupToLocalCache,
  runLocalStoreBackup,
  type ParsedLocalBackupEnvelope,
} from '@/lib/local-backup';
import { isTauriRuntime } from '@/lib/printer-config';
import { ModuleErrorBoundary } from '@/components/ModuleErrorBoundary';

function formatBytes(bytes?: number): string {
  const b = Number(bytes || 0);
  if (b < 1024) return `${b} B`;
  if (b < 1024 * 1024) return `${(b / 1024).toFixed(1)} KB`;
  return `${(b / (1024 * 1024)).toFixed(2)} MB`;
}

function triggerLabel(t: LocalBackupRecord['trigger']): string {
  if (t === 'DAILY_AUTO') return 'Daily Auto';
  if (t === 'PRE_BULK_IMPORT') return 'Pre-Bulk Import';
  return 'Manual';
}

function BackupsSettingsContent() {
  const queryClient = useQueryClient();
  const { activeStore } = useTenantConfig();
  const storeId = activeStore?.id || '';
  const storeName = activeStore?.trade_name || activeStore?.name || 'MAS Store';
  const [isTauri, setIsTauri] = useState(false);
  const [snapshots, setSnapshots] = useState<LocalBackupRecord[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isCreating, setIsCreating] = useState(false);
  const [isRestoring, setIsRestoring] = useState(false);
  const [banner, setBanner] = useState<{ type: 'success' | 'error' | 'info'; message: string } | null>(null);
  const [restorePreview, setRestorePreview] = useState<{
    filename: string;
    rawJson: string;
    parsed: ParsedLocalBackupEnvelope;
  } | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const showBanner = (message: string, type: 'success' | 'error' | 'info' = 'success') => {
    setBanner({ message, type });
    setTimeout(() => setBanner(null), 6000);
  };

  const loadSnapshots = useCallback(async () => {
    if (!storeId || !isValidUUID(storeId)) {
      setSnapshots([]);
      setIsLoading(false);
      return;
    }
    setIsLoading(true);
    try {
      const list = await listStoreLocalBackups(storeId);
      setSnapshots(list);
    } finally {
      setIsLoading(false);
    }
  }, [storeId]);

  useEffect(() => {
    setIsTauri(isTauriRuntime());
    void loadSnapshots();
    const handler = () => void loadSnapshots();
    window.addEventListener('mas-local-backup-updated', handler);
    return () => window.removeEventListener('mas-local-backup-updated', handler);
  }, [loadSnapshots]);

  const handleBackupNow = async () => {
    if (!storeId || !isValidUUID(storeId)) {
      showBanner('Select an active company first.', 'error');
      return;
    }
    setIsCreating(true);
    try {
      const rec = await runLocalStoreBackup({ storeId, storeName, trigger: 'MANUAL' });
      await loadSnapshots();
      showBanner(
        `Local snapshot saved (${rec.file_name || 'IndexedDB'}) — keeping newest 3 copies for this company.`,
        'success'
      );
    } catch (err: any) {
      showBanner(err?.message || 'Could not create local backup.', 'error');
    } finally {
      setIsCreating(false);
    }
  };

  const handleOpenFolder = async () => {
    const res = await openTauriBackupsFolder();
    if (!res.opened) {
      showBanner(res.error || 'Could not open backups folder.', 'error');
    } else if (res.path) {
      showBanner(`Opened folder: ${res.path}`, 'info');
    }
  };

  const handleFileChosen = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseAndValidateLocalBackup(text, storeId);
      setRestorePreview({
        filename: file.name,
        rawJson: text,
        parsed,
      });
    } catch (err: any) {
      setRestorePreview(null);
      showBanner(err?.message || 'Invalid backup file.', 'error');
    }
  };

  const handleConfirmRestore = async () => {
    if (!restorePreview || !storeId) return;
    setIsRestoring(true);
    try {
      const counts = await restoreBackupToLocalCache(restorePreview.rawJson, storeId);
      await queryClient.invalidateQueries();
      setRestorePreview(null);
      showBanner(
        `Restored local cache (${counts.parties} parties, ${counts.products} items, ${counts.invoices} bills). Cloud server rows untouched.`,
        'success'
      );
    } catch (err: any) {
      showBanner(err?.message || 'Restore to local cache failed.', 'error');
    } finally {
      setIsRestoring(false);
    }
  };

  return (
    <div className="max-w-5xl mx-auto px-4 sm:px-6 py-6 space-y-5 text-[15px]">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 bg-slate-200/80 border-2 border-slate-300 rounded-xl p-4">
        <div>
          <h1 className="text-xl font-bold text-[#0F172A] flex items-center gap-2">
            <HardDrive className="w-5 h-5 text-[#2563EB]" />
            <span>Local Backups (3-Copy Rolling Safety)</span>
          </h1>
          <p className="text-sm text-[#475569] mt-1">
            Scoped to <span className="font-semibold text-[#0F172A]">{storeName}</span>. Saved daily &amp; before bulk imports (
            {isTauri ? 'Desktop Folder + IndexedDB' : 'IndexedDB Browser Cache'}).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {isTauri && (
            <button
              type="button"
              onClick={handleOpenFolder}
              className="h-10 px-3.5 rounded-md border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-sm font-medium inline-flex items-center gap-1.5 cursor-pointer"
            >
              <FolderOpen className="w-4 h-4 text-[#475569]" />
              <span>Open Backups Folder</span>
            </button>
          )}
          <input
            ref={fileInputRef}
            type="file"
            accept=".json,application/json"
            onChange={handleFileChosen}
            className="hidden"
          />
          <button
            type="button"
            onClick={() => fileInputRef.current?.click()}
            className="h-10 px-3.5 rounded-md border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-sm font-medium inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Upload className="w-4 h-4 text-[#475569]" />
            <span>Restore to Local Cache</span>
          </button>
          <button
            type="button"
            onClick={handleBackupNow}
            disabled={isCreating || !isValidUUID(storeId)}
            className="h-10 px-4 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-sm font-semibold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <RefreshCw className={`w-4 h-4 ${isCreating ? 'animate-spin' : ''}`} />
            <span>{isCreating ? 'Backing Up...' : 'Backup Now'}</span>
          </button>
        </div>
      </div>

      {banner && (
        <div
          className={`px-4 py-3 rounded-md border text-sm flex items-center gap-2 ${
            banner.type === 'error'
              ? 'bg-red-50 border-red-200 text-red-800'
              : banner.type === 'info'
              ? 'bg-blue-50 border-blue-200 text-blue-800'
              : 'bg-emerald-50 border-emerald-200 text-emerald-800'
          }`}
        >
          {banner.type === 'error' ? (
            <AlertTriangle className="w-4 h-4 shrink-0" />
          ) : (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          )}
          <span>{banner.message}</span>
        </div>
      )}

      {restorePreview && (
        <div className="bg-white border border-[#2563EB] rounded-lg p-4 space-y-3">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-[#0F172A] flex items-center gap-2">
                <ShieldCheck className="w-4 h-4 text-[#2563EB]" />
                <span>Preview Restore to Local Cache — {restorePreview.filename}</span>
              </h2>
              <p className="text-xs text-[#475569] mt-0.5">
                Snapshot Date: {restorePreview.parsed.backup_date} • Company: {restorePreview.parsed.store_name}. Restores your
                local offline IndexedDB cache only (never overwrites or deletes cloud PostgreSQL data).
              </p>
            </div>
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
            <div className="border border-[#E2E8F0] rounded p-2">
              <div className="text-[#64748B]">Parties</div>
              <div className="font-bold text-[#0F172A] tabular-nums">{restorePreview.parsed.counts?.parties ?? 0}</div>
            </div>
            <div className="border border-[#E2E8F0] rounded p-2">
              <div className="text-[#64748B]">Products / Variants</div>
              <div className="font-bold text-[#0F172A] tabular-nums">
                {restorePreview.parsed.counts?.products ?? 0} / {restorePreview.parsed.counts?.product_sizes ?? 0}
              </div>
            </div>
            <div className="border border-[#E2E8F0] rounded p-2">
              <div className="text-[#64748B]">Invoices / Items</div>
              <div className="font-bold text-[#0F172A] tabular-nums">
                {restorePreview.parsed.counts?.invoices ?? 0} / {restorePreview.parsed.counts?.invoice_items ?? 0}
              </div>
            </div>
            <div className="border border-[#E2E8F0] rounded p-2">
              <div className="text-[#64748B]">Payments / Areas</div>
              <div className="font-bold text-[#0F172A] tabular-nums">
                {restorePreview.parsed.counts?.payments ?? 0} / {restorePreview.parsed.counts?.areas ?? 0}
              </div>
            </div>
          </div>
          <div className="flex items-center justify-end gap-2 pt-1">
            <button
              type="button"
              onClick={() => setRestorePreview(null)}
              className="h-9 px-3 rounded-md border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-sm font-medium text-[#475569] cursor-pointer"
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleConfirmRestore}
              disabled={isRestoring}
              className="h-9 px-4 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-sm font-semibold cursor-pointer"
            >
              {isRestoring ? 'Restoring...' : 'Confirm Restore Local Cache'}
            </button>
          </div>
        </div>
      )}

      <div className="bg-white border border-[#E2E8F0] rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-[#E2E8F0] flex items-center justify-between">
          <div className="flex items-center gap-2 text-sm font-semibold text-[#0F172A]">
            <Database className="w-4 h-4 text-[#2563EB]" />
            <span>Rolling Snapshots (Newest 3 Retained Per Store)</span>
          </div>
          <span className="text-xs text-[#64748B] tabular-nums">{snapshots.length} / 3 stored</span>
        </div>

        {isLoading ? (
          <div className="p-6 text-sm text-[#64748B]">Loading local snapshots...</div>
        ) : snapshots.length === 0 ? (
          <div className="p-6 text-sm text-[#64748B]">
            No local backups stored yet for this company. Click <strong>Backup Now</strong> to create one.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="border-b border-[#E2E8F0] bg-[#F8FAFC] text-xs font-semibold text-[#475569]">
                  <th className="py-2.5 px-4">Snapshot Date</th>
                  <th className="py-2.5 px-4">Trigger</th>
                  <th className="py-2.5 px-4">File</th>
                  <th className="py-2.5 px-4 text-right">Parties</th>
                  <th className="py-2.5 px-4 text-right">Items / Var</th>
                  <th className="py-2.5 px-4 text-right">Bills</th>
                  <th className="py-2.5 px-4 text-right">Size</th>
                  <th className="py-2.5 px-4 text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E2E8F0]">
                {snapshots.map((snap) => (
                  <tr key={snap.backup_id} className="hover:bg-[#F8FAFC]">
                    <td className="py-3 px-4 font-medium text-[#0F172A] tabular-nums">
                      <div>{snap.backup_date}</div>
                      <div className="text-xs text-[#64748B]">
                        {new Date(snap.created_at).toLocaleTimeString()}
                      </div>
                    </td>
                    <td className="py-3 px-4">
                      <span className="inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-[#EFF6FF] text-[#2563EB] border border-blue-200">
                        {triggerLabel(snap.trigger)}
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono text-xs text-[#475569]">
                      {snap.file_name || `${snap.backup_date}.json`}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums text-[#0F172A]">
                      {snap.counts?.parties ?? 0}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums text-[#0F172A]">
                      {snap.counts?.products ?? 0} / {snap.counts?.product_sizes ?? 0}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums text-[#0F172A]">
                      {snap.counts?.invoices ?? 0}
                    </td>
                    <td className="py-3 px-4 text-right tabular-nums text-[#475569]">
                      {formatBytes(snap.byte_size)}
                    </td>
                    <td className="py-3 px-4 text-right">
                      <button
                        type="button"
                        onClick={() => downloadLocalBackupJson(snap)}
                        className="h-8 px-3 rounded-md border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-xs font-medium text-[#0F172A] inline-flex items-center gap-1.5 cursor-pointer"
                      >
                        <Download className="w-3.5 h-3.5 text-[#2563EB]" />
                        <span>Download (.json)</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}

export default function BackupsSettingsPage() {
  return (
    <ModuleErrorBoundary moduleName="Local Backups">
      <BackupsSettingsContent />
    </ModuleErrorBoundary>
  );
}
