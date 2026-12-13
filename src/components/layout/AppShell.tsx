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

const AUTH_PAGES = ['/login', '/signup', '/onboarding'];

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = normalizeAppPath(usePathname());
  const { user, isSuperAdmin, mfaFactorId, isMfaVerified } = useAuth();
  const isStrictSuperAdmin = Boolean(isSuperAdmin === true && user?.app_metadata?.is_super_admin === true);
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
        <main className="flex-1 flex flex-col max-w-full overflow-x-clip bg-[#F8FAFC]">
          {children}
        </main>
      </AuthGuard>
    );
  }

  return (
    <AuthGuard>
      <div
        className={`w-full max-w-full flex bg-[#F8FAFC] text-[#0F172A] overflow-x-clip ${
          isBillingWorkspace ? 'min-h-screen lg:h-screen lg:max-h-screen lg:overflow-hidden' : 'min-h-screen'
        }`}
      >
        <Sidebar tabletOpen={tabletDrawerOpen} onCloseTablet={handleCloseTablet} />

        <div
          className={`flex-1 min-w-0 flex flex-col max-w-full overflow-x-clip ${
            isBillingWorkspace ? 'lg:h-full lg:min-h-0 lg:overflow-hidden' : ''
          }`}
        >
          <LicenseWarningBanner />
          <TauriAutoUpdater />
          <Header onOpenSidebar={() => setTabletDrawerOpen(true)} />
          <CommandPalette />
          <main
            className={`flex-1 flex flex-col min-w-0 max-w-full overflow-x-clip bg-[#F8FAFC] pb-[calc(64px+env(safe-area-inset-bottom))] md:pb-0 ${
              isBillingWorkspace ? 'lg:min-h-0 lg:overflow-hidden' : ''
            }`}
          >
            {children}
          </main>
          <KeyboardFooterBar />
        </div>

        <MobileBottomNav />
        <WhatsAppFallbackToast />
      </div>
    </AuthGuard>
  );
}
