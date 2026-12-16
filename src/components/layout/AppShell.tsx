'use client';

import React, { useState, useCallback } from 'react';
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
import { normalizeAppPath } from '@/lib/route-path';
import { isStrictPlatformSuperAdmin } from '@/lib/super-admin';

const AUTH_PAGES = ['/login', '/signup', '/onboarding'];

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = normalizeAppPath(usePathname());
  const { user, isSuperAdmin, mfaFactorId, isMfaVerified } = useAuth();
  const isStrictSuperAdmin = Boolean(isSuperAdmin === true && isStrictPlatformSuperAdmin(user));
  const isStandaloneSuperAdminGate =
    pathname === '/super-admin' && (!isStrictSuperAdmin || (Boolean(mfaFactorId) && !isMfaVerified));
  const isAuthPage = AUTH_PAGES.includes(pathname) || isStandaloneSuperAdminGate;
  const isBillingWorkspace = pathname === '/';
  const [tabletDrawerOpen, setTabletDrawerOpen] = useState(false);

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
        className={`w-full max-w-full flex flex-col bg-[#F8FAFC] text-[#0F172A] overflow-x-clip ${
          isBillingWorkspace ? 'min-h-screen lg:h-screen lg:max-h-screen lg:overflow-hidden' : 'min-h-screen'
        }`}
      >
        <LicenseWarningBanner />
        <TauriAutoUpdater />
        <Header onOpenSidebar={() => setTabletDrawerOpen(true)} />
        <Sidebar tabletOpen={tabletDrawerOpen} onCloseTablet={handleCloseTablet} />
        <CommandPalette />
        <main
          className={`w-full flex-1 flex flex-col min-w-0 max-w-full overflow-x-clip bg-[#F8FAFC] pb-[calc(64px+env(safe-area-inset-bottom))] md:pb-0 ${
            isBillingWorkspace ? 'lg:min-h-0 lg:overflow-hidden' : ''
          }`}
        >
          {children}
        </main>
        <KeyboardFooterBar />

        <MobileBottomNav />
        <WhatsAppFallbackToast />
      </div>
    </AuthGuard>
  );
}
