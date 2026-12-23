'use client';

import React, { useState, useCallback, useEffect } from 'react';
import { usePathname } from 'next/navigation';
import Sidebar from '@/components/layout/Sidebar';
import Header from '@/components/layout/Header';
import CommandPalette from '@/components/modals/CommandPalette';
import LicenseWarningBanner from '@/components/layout/LicenseWarningBanner';
import TauriAutoUpdater from '@/components/tauri/TauriAutoUpdater';
import KeyboardFooterBar from '@/components/layout/KeyboardFooterBar';
import MobileBottomNav from '@/components/layout/MobileBottomNav';
import WhatsAppFallbackToast from '@/components/modals/WhatsAppFallbackToast';
import AuthGuard from '@/components/auth/AuthGuard';
import { useAuth } from '@/context/AuthContext';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { normalizeAppPath } from '@/lib/route-path';
import { isStrictPlatformSuperAdmin } from '@/lib/super-admin';
import { registerOfflineServiceWorker } from '@/lib/pwa-register';
import { maybeRunDailyLocalBackup } from '@/lib/local-backup';

const AUTH_PAGES = ['/login', '/signup', '/onboarding'];

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = normalizeAppPath(usePathname());
  const { user, isSuperAdmin, mfaFactorId, isMfaVerified, offlineReverifyNeeded, signOut } = useAuth();
  const { activeStore } = useTenantConfig();
  const isStrictSuperAdmin = Boolean(isSuperAdmin === true && isStrictPlatformSuperAdmin(user));
  const isStandaloneSuperAdminGate =
    pathname === '/super-admin' && (!isStrictSuperAdmin || (Boolean(mfaFactorId) && !isMfaVerified));
  const isAuthPage = AUTH_PAGES.includes(pathname) || isStandaloneSuperAdminGate;
  const isBillingWorkspace = pathname === '/billing' || pathname === '/';
  const isFullHeightWorkspace =
    isBillingWorkspace ||
    pathname.startsWith('/ledgers') ||
    pathname === '/invoices' ||
    pathname === '/reports/product-wise';
  const [tabletDrawerOpen, setTabletDrawerOpen] = useState(false);

  useEffect(() => {
    void registerOfflineServiceWorker();
  }, []);

  useEffect(() => {
    if (!user?.id || !activeStore?.id) return;
    void maybeRunDailyLocalBackup(
      activeStore.id,
      activeStore.trade_name || activeStore.name || 'MAS Store'
    );
  }, [user?.id, activeStore?.id, activeStore?.trade_name, activeStore?.name]);

  const handleCloseTablet = useCallback(() => {
    setTabletDrawerOpen(false);
  }, []);

  if (isAuthPage) {
    return (
      <AuthGuard>
        <main className="flex-1 flex flex-col w-full max-w-full overflow-x-clip bg-[#F8FAFC]">
          {children}
        </main>
      </AuthGuard>
    );
  }

  return (
    <AuthGuard>
      <div
        className={`w-full max-w-full flex flex-col bg-slate-100 text-slate-900 overflow-x-clip ${
          isFullHeightWorkspace ? 'h-dvh max-h-dvh overflow-hidden' : 'min-h-screen'
        }`}
      >
        <LicenseWarningBanner />
        {offlineReverifyNeeded && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 py-2 text-xs text-amber-900 flex items-center justify-between gap-3">
            <span>
              Connection restored — please sign in to sync queued offline changes (unsaved drafts remain safe).
            </span>
            <button
              type="button"
              onClick={() => void signOut()}
              className="px-2.5 py-1 rounded bg-amber-600 hover:bg-amber-700 text-white font-semibold shrink-0"
            >
              Sign In to Sync
            </button>
          </div>
        )}
        <TauriAutoUpdater />
        <Header onOpenSidebar={() => setTabletDrawerOpen(true)} />
        <Sidebar tabletOpen={tabletDrawerOpen} onCloseTablet={handleCloseTablet} />
        <CommandPalette />
        <main
          className={`w-full flex-1 flex flex-col min-w-0 max-w-full overflow-x-clip bg-slate-100 pb-[calc(64px+env(safe-area-inset-bottom))] md:pb-0 ${
            isFullHeightWorkspace ? 'min-h-0 overflow-hidden' : ''
          }`}
        >
          {children}
        </main>
        {!isFullHeightWorkspace && <KeyboardFooterBar />}

        <MobileBottomNav />
        <WhatsAppFallbackToast />
      </div>
    </AuthGuard>
  );
}
