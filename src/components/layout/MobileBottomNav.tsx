'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  FilePlus2,
  ReceiptText,
  Users,
  Package,
  Menu,
  X,
  FileCode2,
  Landmark,
  PieChart,
  Settings,
  ShieldAlert,
  BookOpen,
  UserCheck,
  Search,
  HelpCircle,
  LogOut,
  Building2,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { isRouteEnabled } from '@/config/feature-flags';
import { normalizeAppPath } from '@/lib/route-path';
import { isStrictPlatformSuperAdmin } from '@/lib/super-admin';

/**
 * Mobile Phone (<768px) Bottom 5-Tab Navigation Bar (`60px` + safe area)
 * Tabs: Billing, All Bills, Parties, Stock, More drawer (Ledgers/Accounts/Tally/Reports/Settings).
 */
export default function MobileBottomNav() {
  const pathname = normalizeAppPath(usePathname());
  const { user, isSuperAdmin, isAuthInitialized, isLoading: authLoading, isProfileLoading, signOut } = useAuth();
  const { activeStore, storesList, switchActiveStore, hasFeature } = useTenantConfig();
  const [moreOpen, setMoreOpen] = useState(false);

  const canShowSuperAdminConsole = Boolean(
    isAuthInitialized &&
      !authLoading &&
      !isProfileLoading &&
      isSuperAdmin === true &&
      isStrictPlatformSuperAdmin(user)
  );

  useEffect(() => {
    setMoreOpen(false);
  }, [pathname]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMoreOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const primaryTabs = [
    { href: '/', label: 'Billing', icon: FilePlus2, active: pathname === '/' },
    { href: '/invoices', label: 'All Bills', icon: ReceiptText, active: pathname === '/invoices' },
    { href: '/customers', label: 'Parties', icon: Users, active: pathname === '/customers' },
    { href: '/products', label: 'Stock', icon: Package, active: pathname === '/products' },
  ];

  const isMoreRouteActive = ['/ledgers/customer', '/ledgers/area', '/ledgers/salesperson', '/banking', '/reports', '/admin', '/settings/profile', '/settings/printing', '/settings/staff', '/daybook', '/trial-balance', '/staff', ...(canShowSuperAdminConsole ? ['/super-admin'] : [])].includes(
    pathname
  );

  return (
    <>
      <nav
        aria-label="Mobile Bottom Navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-50 bg-white border-t border-[#E2E8F0] pb-[env(safe-area-inset-bottom)] select-none no-print"
      >
        <div className="h-[60px] grid grid-cols-5 items-center px-1">
          {primaryTabs.map((tab) => {
            const Icon = tab.icon;
            return (
              <Link
                key={tab.href}
                href={tab.href}
                className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-[6px] mx-0.5 transition-colors duration-150 ease-out ${
                  tab.active
                    ? 'text-[#2563EB] bg-[#EFF6FF] font-semibold'
                    : 'text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] font-medium'
                }`}
              >
                <Icon className={`w-5 h-5 ${tab.active ? 'text-[#2563EB]' : 'text-[#475569]'}`} />
                <span className="text-[11px] leading-none">{tab.label}</span>
              </Link>
            );
          })}

          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            aria-expanded={moreOpen}
            aria-label="Open More Menu"
            className={`min-h-[44px] flex flex-col items-center justify-center gap-0.5 rounded-[6px] mx-0.5 transition-colors duration-150 ease-out cursor-pointer ${
              moreOpen || isMoreRouteActive
                ? 'text-[#2563EB] bg-[#EFF6FF] font-semibold'
                : 'text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9] font-medium'
            }`}
          >
            <Menu className="w-5 h-5" />
            <span className="text-[11px] leading-none">More</span>
          </button>
        </div>
      </nav>

      {/* More Slide-Up Drawer */}
      {moreOpen && (
        <div
          className="md:hidden fixed inset-0 z-[70] flex flex-col justify-end mas-overlay-scrim animate-in fade-in duration-150 ease-out no-print"
          onClick={() => setMoreOpen(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label="More Navigation Options"
            onClick={(e) => e.stopPropagation()}
            className="bg-white border-t border-[#E2E8F0] p-4 pb-[calc(16px+env(safe-area-inset-bottom))] max-h-[82vh] overflow-y-auto animate-in slide-in-from-bottom-4 duration-150 ease-out"
          >
            <div className="flex items-center justify-between pb-3 mb-3 border-b border-[#E2E8F0]">
              <div>
                <h2 className="text-[16px] font-semibold text-[#0F172A]">Accounts, Tally, Reports &amp; Settings</h2>
                <p className="text-[12px] text-[#475569]">
                  {activeStore?.trade_name || activeStore?.name || 'Active Organization'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setMoreOpen(false)}
                aria-label="Close More Menu"
                className="min-h-[44px] min-w-[44px] rounded-[6px] border border-[#E2E8F0] bg-[#F8FAFC] hover:bg-[#F1F5F9] text-[#475569] flex items-center justify-center cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {storesList.length > 1 && (
              <div className="mb-3 pb-3 border-b border-[#E2E8F0]">
                <label className="flex items-center gap-1.5 text-[12px] font-medium text-[#475569] mb-1.5">
                  <Building2 className="w-3.5 h-3.5 text-[#2563EB]" />
                  <span>Active Company</span>
                </label>
                <select
                  value={activeStore.id}
                  onChange={(e) => {
                    switchActiveStore(e.target.value);
                    setMoreOpen(false);
                  }}
                  className="w-full min-h-[44px] px-3 rounded-[6px] bg-white border border-[#E2E8F0] text-[16px] font-medium text-[#0F172A]"
                >
                  {storesList.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.trade_name || s.name} ({s.state_code || '27'})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-2 gap-2 mb-3">
              {hasFeature('tally_export') && (
                <Link
                  href="/banking#tally-export"
                  onClick={() => setMoreOpen(false)}
                  className="min-h-[48px] px-3 rounded-[6px] border border-[#E2E8F0] bg-[#EFF6FF]/60 hover:bg-[#EFF6FF] flex items-center gap-2 text-[#2563EB] font-semibold text-sm transition-colors duration-150"
                >
                  <FileCode2 className="w-4 h-4 shrink-0" />
                  <span>Tally Export</span>
                </Link>
              )}

              {hasFeature('brs_import') && (
                <Link
                  href="/banking"
                  onClick={() => setMoreOpen(false)}
                  className="min-h-[48px] px-3 rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] flex items-center gap-2 text-[#0F172A] font-medium text-sm transition-colors duration-150"
                >
                  <Landmark className="w-4 h-4 text-[#2563EB] shrink-0" />
                  <span>BRS Workbench</span>
                </Link>
              )}

              <Link
                href="/reports"
                onClick={() => setMoreOpen(false)}
                className="min-h-[48px] px-3 rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] flex items-center gap-2 text-[#0F172A] font-medium text-sm transition-colors duration-150"
              >
                <PieChart className="w-4 h-4 text-[#2563EB] shrink-0" />
                <span>Reports &amp; P&amp;L</span>
              </Link>

              <Link
                href="/admin"
                onClick={() => setMoreOpen(false)}
                className="min-h-[48px] px-3 rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] flex items-center gap-2 text-[#0F172A] font-medium text-sm transition-colors duration-150"
              >
                <Settings className="w-4 h-4 text-[#475569] shrink-0" />
                <span>Settings</span>
              </Link>
            </div>

            <div className="space-y-1 mb-3">
              <Link
                href="/ledgers/customer"
                onClick={() => setMoreOpen(false)}
                className="min-h-[44px] px-3 rounded-[6px] hover:bg-[#F1F5F9] flex items-center gap-2.5 text-sm font-medium text-[#0F172A]"
              >
                <BookOpen className="w-4 h-4 text-[#2563EB]" />
                <span>Customer-Based Ledger</span>
              </Link>
              <Link
                href="/ledgers/area"
                onClick={() => setMoreOpen(false)}
                className="min-h-[44px] px-3 rounded-[6px] hover:bg-[#F1F5F9] flex items-center gap-2.5 text-sm font-medium text-[#0F172A]"
              >
                <BookOpen className="w-4 h-4 text-[#2563EB]" />
                <span>Area-Based Ledger</span>
              </Link>
              <Link
                href="/ledgers/salesperson"
                onClick={() => setMoreOpen(false)}
                className="min-h-[44px] px-3 rounded-[6px] hover:bg-[#F1F5F9] flex items-center gap-2.5 text-sm font-medium text-[#0F172A]"
              >
                <BookOpen className="w-4 h-4 text-[#2563EB]" />
                <span>Salesperson-Based Ledger</span>
              </Link>
              <Link
                href="/daybook"
                onClick={() => setMoreOpen(false)}
                className="min-h-[44px] px-3 rounded-[6px] hover:bg-[#F1F5F9] flex items-center gap-2.5 text-sm font-medium text-[#0F172A]"
              >
                <BookOpen className="w-4 h-4 text-[#475569]" />
                <span>Accounts &amp; Day Book</span>
              </Link>
              {isRouteEnabled('/taxation') && (
                <Link
                  href="/taxation"
                  onClick={() => setMoreOpen(false)}
                  className="min-h-[44px] px-3 rounded-[6px] hover:bg-[#F1F5F9] flex items-center gap-2.5 text-sm font-medium text-[#0F172A]"
                >
                  <ReceiptText className="w-4 h-4 text-[#475569]" />
                  <span>GST Statutory Filings</span>
                </Link>
              )}
              <Link
                href="/staff"
                onClick={() => setMoreOpen(false)}
                className="min-h-[44px] px-3 rounded-[6px] hover:bg-[#F1F5F9] flex items-center gap-2.5 text-sm font-medium text-[#0F172A]"
              >
                <UserCheck className="w-4 h-4 text-[#475569]" />
                <span>Staff &amp; PIN Access</span>
              </Link>
              <Link
                href="/settings/profile"
                onClick={() => setMoreOpen(false)}
                className="min-h-[44px] px-3 rounded-[6px] hover:bg-[#F1F5F9] flex items-center gap-2.5 text-sm font-medium text-[#0F172A]"
              >
                <HelpCircle className="w-4 h-4 text-[#475569]" />
                <span>My Profile &amp; Security</span>
              </Link>
            </div>

            {canShowSuperAdminConsole && (
              <Link
                href="/super-admin"
                onClick={() => setMoreOpen(false)}
                className="min-h-[44px] px-3 mb-3 rounded-[6px] bg-[#EFF6FF] border border-[#E2E8F0] text-[#2563EB] font-semibold text-sm flex items-center gap-2.5"
              >
                <ShieldAlert className="w-4 h-4" />
                <span>Super-Admin Console</span>
              </Link>
            )}

            <div className="pt-3 border-t border-[#E2E8F0] grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
                }}
                className="min-h-[44px] px-3 rounded-[6px] border border-[#E2E8F0] bg-[#F8FAFC] text-[#0F172A] font-medium text-sm inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <Search className="w-4 h-4 text-[#2563EB]" />
                <span>Ctrl+K Search</span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMoreOpen(false);
                  signOut();
                }}
                className="min-h-[44px] px-3 rounded-[6px] border border-[#E2E8F0] bg-[#FEF2F2] text-[#B91C1C] font-medium text-sm inline-flex items-center justify-center gap-2 cursor-pointer"
              >
                <LogOut className="w-4 h-4" />
                <span>Sign Out</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
