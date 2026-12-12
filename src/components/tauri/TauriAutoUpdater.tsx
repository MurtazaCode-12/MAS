'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Download, RefreshCw, X } from 'lucide-react';
import { isTauriRuntime } from '@/lib/printer-config';
import type { Update } from '@tauri-apps/plugin-updater';

export default function TauriAutoUpdater() {
  const [availableUpdate, setAvailableUpdate] = useState<Update | null>(null);
  const [isInstalling, setIsInstalling] = useState(false);
  const [progressPct, setProgressPct] = useState<number | null>(null);
  const [installError, setInstallError] = useState<string | null>(null);
  const updateRef = useRef<Update | null>(null);

  useEffect(() => {
    if (!isTauriRuntime()) return;

    let cancelled = false;
    const timer = window.setTimeout(async () => {
      try {
        const { check } = await import('@tauri-apps/plugin-updater');
        const update = await check({ timeout: 10_000 });
        if (!update) return;
        if (cancelled) {
          await update.close().catch(() => undefined);
          return;
        }
        updateRef.current = update;
        setAvailableUpdate(update);
      } catch {
        // Silent background check when offline or manifest unavailable
      }
    }, 3000);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      if (updateRef.current) {
        updateRef.current.close().catch(() => undefined);
        updateRef.current = null;
      }
    };
  }, []);

  if (!availableUpdate) return null;

  const handleInstall = async () => {
    setIsInstalling(true);
    setInstallError(null);
    let totalBytes = 0;
    let downloadedBytes = 0;

    try {
      await availableUpdate.downloadAndInstall((event) => {
        if (event.event === 'Started') {
          totalBytes = event.data.contentLength || 0;
          setProgressPct(0);
        } else if (event.event === 'Progress') {
          downloadedBytes += event.data.chunkLength;
          if (totalBytes > 0) {
            setProgressPct(Math.min(100, Math.round((downloadedBytes / totalBytes) * 100)));
          }
        } else if (event.event === 'Finished') {
          setProgressPct(100);
        }
      });

      const { relaunch } = await import('@tauri-apps/plugin-process');
      await relaunch();
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : 'Update installation failed.');
      setIsInstalling(false);
    }
  };

  const handleDismiss = async () => {
    const active = updateRef.current;
    updateRef.current = null;
    setAvailableUpdate(null);
    if (active) {
      await active.close().catch(() => undefined);
    }
  };

  return (
    <div className="w-full bg-white border-b border-[#E2E8F0] px-4 py-2 flex flex-wrap items-center justify-between gap-3 text-sm">
      <div className="flex items-center gap-2 min-w-0">
        <Download className="w-4 h-4 text-[#2563EB] shrink-0" />
        <span className="font-semibold text-[#0F172A] truncate">
          MAS Desktop v{availableUpdate.version} is ready to install
        </span>
        {availableUpdate.body && (
          <span className="text-[#475569] text-xs hidden sm:inline truncate max-w-md">
            — {availableUpdate.body}
          </span>
        )}
        {installError && (
          <span className="text-xs text-red-600 font-medium">{installError}</span>
        )}
      </div>

      <div className="flex items-center gap-2 shrink-0">
        <button
          type="button"
          onClick={handleInstall}
          disabled={isInstalling}
          className="h-8 px-3 rounded-md bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-60 text-white text-xs font-medium inline-flex items-center gap-1.5"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${isInstalling ? 'animate-spin' : ''}`} />
          {isInstalling
            ? progressPct !== null
              ? `Installing (${progressPct}%)...`
              : 'Downloading...'
            : 'Update & Restart'}
        </button>
        {!isInstalling && (
          <button
            type="button"
            onClick={handleDismiss}
            aria-label="Dismiss update notification"
            className="h-8 w-8 rounded-md border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#475569] inline-flex items-center justify-center"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>
    </div>
  );
}
