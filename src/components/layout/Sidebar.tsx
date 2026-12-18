'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  FilePlus2,
  Users,
  Package,
  BookOpen,
  Settings,
  ShieldAlert,
  ChevronDown,
  X,
  Camera,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useStaffRole } from '@/context/StaffRoleContext';
import { FeatureKey, ModularPermissionKey } from '@/lib/rbac';
import { isRouteEnabled } from '@/config/feature-flags';
import { MasLogo } from '@/components/BrandLogo';
import { normalizeAppPath } from '@/lib/route-path';
import { isStrictPlatformSuperAdmin } from '@/lib/super-admin';

interface DrawerSubItem {
  href?: string;
  action?: 'scan-bill';
  label: string;
  requiresStock?: boolean;
  moduleKey?: string;
  featureKey?: FeatureKey;
  permissionKey?: ModularPermissionKey;
  companyAdminOnly?: boolean;
  superAdminOnly?: boolean;
}

interface DrawerNavGroup {
  id: string;
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  matchPaths: string[];
  superAdminOnly?: boolean;
  featureKey?: FeatureKey;
  permissionKey?: ModularPermissionKey;
  anyPermissionKeys?: ModularPermissionKey[];
  subItems: DrawerSubItem[];
}

interface SidebarProps {
  tabletOpen: boolean;
  onCloseTablet: () => void;
}

/**
 * Responsive (<1024px) Slide-Over Navigation Drawer.
 * Desktop (>=1024px) uses the full-width Horizontal Top Menu Bar in Header.tsx
 * with zero left-rail space reservation.
 */
export default function Sidebar({ tabletOpen, onCloseTablet }: SidebarProps) {
  const pathname = normalizeAppPath(usePathname());
  const router = useRouter();
  const { user, isSuperAdmin, isAuthInitialized, isLoading: authLoading, isProfileLoading } = useAuth();
  const { isModuleEnabled, isStockTrackingEnabled, hasFeature, isReadOnlyLicense } = useTenantConfig();
  const { isCompanyAdmin, hasModularPermission } = useStaffRole();

  const [expandedGroup, setExpandedGroup] = useState<string | null>('billing');

  const canShowSuperAdminConsole = Boolean(
    isAuthInitialized &&
      !authLoading &&
      !isProfileLoading &&
      isSuperAdmin === true &&
      isStrictPlatformSuperAdmin(user)
  );

  useEffect(() => {
    onCloseTablet();
  }, [pathname, onCloseTablet]);

  useEffect(() => {
    if (!tabletOpen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseTablet();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [tabletOpen, onCloseTablet]);

  if (!tabletOpen) {
    return null;
  }

  const handleScanBill = () => {
    onCloseTablet();
    if (pathname === '/') {
      window.dispatchEvent(new CustomEvent('mas-open-scan-bill'));
    } else {
      router.push('/?open_scan=1');
    }
  };

  const navGroups: DrawerNavGroup[] = [
    {
      id: 'billing',
      label: 'Billing',
      href: '/',
      icon: FilePlus2,
      featureKey: 'invoicing',
      matchPaths: ['/', '/invoices', '/cash-entry', '/daybook', '/credit-notes', '/orders', '/packing-slips'],
      subItems: [
        { href: '/', label: 'New Bill (Tax / Memo)' },
        { href: '/cash-entry', label: 'Cash Entry (FIFO Receipts)', permissionKey: 'vouchers.create' },
        { href: '/invoices', label: 'All Bills & Memos' },
        ...(isReadOnlyLicense ? [] : [{ action: 'scan-bill' as const, label: 'Scan Bill / Memo (AI)' }]),
        { href: '/daybook', label: 'Receipts & Day Book', permissionKey: 'vouchers.create' },
        { href: '/orders', label: 'Sales Orders', moduleKey: 'sales_orders_packing' },
        { href: '/packing-slips', label: 'Packing Slips', moduleKey: 'sales_orders_packing' },
        { href: '/credit-notes', label: 'Credit Notes', permissionKey: 'vouchers.create' },
      ],
    },
    {
      id: 'parties',
      label: 'Parties',
      href: '/customers',
      icon: Users,
      matchPaths: ['/customers', '/areas', '/salesmen'],
      subItems: [
        { href: '/customers?action=new', label: 'Create Party' },
        { href: '/customers', label: 'All Parties / Edit Party' },
        { href: '/areas', label: 'Area & Route Master' },
        { href: '/salesmen', label: 'Salesmen Master' },
      ],
    },
    {
      id: 'items',
      label: 'Items',
      href: '/products',
      icon: Package,
      permissionKey: 'masters.manage',
      matchPaths: ['/products', '/reports/product-wise', '/inventory-alerts', '/warehouses', '/transfers', '/bom'],
      subItems: [
        { href: '/products?action=new', label: 'Create Item', featureKey: 'inventory', permissionKey: 'masters.manage' },
        { href: '/products', label: 'All Items / Stock Matrix', featureKey: 'inventory', permissionKey: 'masters.manage' },
        { href: '/reports/product-wise', label: 'Product-Wise Sales Report', featureKey: 'inventory', permissionKey: 'reports.view' },
        { href: '/inventory-alerts', label: 'Stock Alerts', requiresStock: true, featureKey: 'inventory', permissionKey: 'masters.manage' },
        { href: '/warehouses', label: 'Godowns', moduleKey: 'inventory_godowns', featureKey: 'multi_godown', permissionKey: 'masters.manage' },
        { href: '/transfers', label: 'Godown Transfers', moduleKey: 'inventory_godowns', featureKey: 'multi_godown', permissionKey: 'masters.manage' },
        { href: '/bom', label: 'Item Assembly & BOM', featureKey: 'inventory', permissionKey: 'masters.manage' },
      ],
    },
    {
      id: 'ledgers',
      label: 'Ledgers',
      href: '/ledgers/customer',
      icon: BookOpen,
      anyPermissionKeys: ['reports.view', 'exports.run'],
      matchPaths: ['/ledgers/customer', '/ledgers/area', '/ledgers/salesperson', '/aging', '/reports', '/reports/product-wise', '/trial-balance'],
      subItems: [
        { href: '/ledgers/customer', label: 'Customer-Based Ledger', permissionKey: 'reports.view' },
        { href: '/ledgers/area', label: 'Area-Based Ledger', permissionKey: 'reports.view' },
        { href: '/ledgers/salesperson', label: 'Salesperson-Based Ledger', permissionKey: 'reports.view' },
        { href: '/aging', label: 'Bill-Wise Aging & Recovery', permissionKey: 'reports.view' },
        { href: '/reports/product-wise', label: 'Product-Wise Sales Report', permissionKey: 'reports.view' },
        { href: '/reports', label: 'P&L & Sales Reports', permissionKey: 'reports.view' },
        { href: '/trial-balance', label: 'Trial Balance', permissionKey: 'reports.view' },
      ],
    },
    {
      id: 'settings',
      label: 'Settings',
      href: isCompanyAdmin ? '/admin' : '/settings/profile',
      icon: Settings,
      matchPaths: ['/settings/printing', '/settings/backups', '/banking', '/admin', '/staff', '/settings/staff', '/settings/profile', '/recycle-bin', '/super-admin'],
      subItems: [
        { href: '/settings/printing', label: 'Printer & Receipt Setup' },
        { href: '/settings/backups', label: 'Local Backups (3-Copy)' },
        { href: '/banking#tally-export', label: 'Tally XML & Bank Reconciliation', featureKey: 'tally_export', permissionKey: 'exports.run' },
        { href: '/admin', label: 'Company Admin', companyAdminOnly: true },
        { href: '/staff', label: 'Staff & PIN Access', companyAdminOnly: true },
        { href: '/recycle-bin', label: 'Recycle Bin', permissionKey: 'vouchers.delete' },
        { href: '/settings/profile', label: 'My Profile & Logout' },
        { href: '/super-admin', label: 'Super Admin', superAdminOnly: true },
      ],
    },
  ];

  const visibleGroups = navGroups
    .filter((group) => {
      if (group.superAdminOnly && !canShowSuperAdminConsole) return false;
      if (group.featureKey && !hasFeature(group.featureKey)) return false;
      if (group.permissionKey && !hasModularPermission(group.permissionKey)) return false;
      if (group.anyPermissionKeys && !group.anyPermissionKeys.some((k) => hasModularPermission(k))) return false;
      return true;
    })
    .map((group) => ({
      ...group,
      subItems: group.subItems.filter((sub) => {
        if (sub.superAdminOnly && !canShowSuperAdminConsole) return false;
        if (sub.href && !isRouteEnabled(sub.href)) return false;
        if (sub.requiresStock && !isStockTrackingEnabled) return false;
        if (sub.moduleKey && !isModuleEnabled(sub.moduleKey as any)) return false;
        if (sub.featureKey && !hasFeature(sub.featureKey)) return false;
        if (sub.companyAdminOnly && !isCompanyAdmin && !canShowSuperAdminConsole) return false;
        if (sub.permissionKey && !hasModularPermission(sub.permissionKey)) return false;
        return true;
      }),
    }))
    .filter((group) => group.subItems.length > 0);

  return (
    <div
      className="no-print lg:hidden fixed inset-0 z-50 mas-overlay-scrim animate-in fade-in duration-150 ease-out"
      onClick={onCloseTablet}
    >
      <aside
        role="dialog"
        aria-modal="true"
        aria-label="Mobile & Tablet Navigation Drawer"
        onClick={(e) => e.stopPropagation()}
        className="w-[276px] max-w-[85vw] h-full bg-white border-r border-[#E2E8F0] flex flex-col select-none animate-in slide-in-from-left-4 duration-150 ease-out"
      >
        <div className="h-14 min-h-[56px] px-4 border-b border-[#E2E8F0] bg-white flex items-center justify-between shrink-0">
          <Link href="/" onClick={onCloseTablet} className="flex items-center">
            <MasLogo variant="light" />
          </Link>
          <button
            type="button"
            onClick={onCloseTablet}
            aria-label="Close Navigation Drawer"
            className="min-h-[42px] min-w-[42px] rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] text-[#475569] flex items-center justify-center cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <nav aria-label="Drawer Navigation" className="flex-1 overflow-y-auto px-3 py-3 space-y-1.5">
          {visibleGroups.map((group) => {
            const Icon = group.icon;
            const active = group.matchPaths.includes(pathname);
            const subOpen = expandedGroup === group.id || active;

            return (
              <div key={group.id} className="space-y-1">
                <button
                  type="button"
                  onClick={() => setExpandedGroup((prev) => (prev === group.id ? null : group.id))}
                  className={`w-full min-h-[44px] px-3 rounded-[6px] flex items-center justify-between text-[15px] cursor-pointer transition-colors ${
                    active
                      ? 'bg-[#EFF6FF] text-[#2563EB] font-semibold'
                      : 'text-[#0F172A] hover:bg-[#F1F5F9] font-semibold'
                  }`}
                >
                  <span className="flex items-center gap-2.5">
                    <Icon className={`w-4 h-4 ${active ? 'text-[#2563EB]' : 'text-[#475569]'}`} />
                    <span>{group.label}</span>
                  </span>
                  <ChevronDown
                    className={`w-4 h-4 transition-transform ${subOpen ? 'rotate-180 text-[#2563EB]' : 'text-[#64748B]'}`}
                  />
                </button>

                {subOpen && (
                  <div className="ml-4 pl-3 border-l border-[#E2E8F0] space-y-0.5">
                    {group.subItems.map((sub) => {
                      if (sub.action === 'scan-bill') {
                        return (
                          <button
                            key={sub.label}
                            type="button"
                            onClick={handleScanBill}
                            className="w-full min-h-[42px] px-2.5 rounded-[6px] flex items-center gap-2 text-[14px] font-medium text-[#2563EB] hover:bg-[#EFF6FF] cursor-pointer text-left"
                          >
                            <Camera className="w-4 h-4 shrink-0" />
                            <span>{sub.label}</span>
                          </button>
                        );
                      }

                      const subPath = (sub.href || '').split('#')[0].split('?')[0];
                      const subActive = pathname === subPath && !sub.href?.includes('#') && !sub.href?.includes('?');
                      return (
                        <Link
                          key={`${sub.href}-${sub.label}`}
                          href={sub.href || '/'}
                          onClick={onCloseTablet}
                          className={`min-h-[42px] rounded-[6px] px-2.5 flex items-center gap-2 text-[14px] transition-colors ${
                            sub.superAdminOnly
                              ? 'text-[#2563EB] font-semibold hover:bg-[#EFF6FF]'
                              : subActive
                              ? 'text-[#2563EB] bg-[#EFF6FF]/70 font-semibold'
                              : 'text-[#334155] hover:text-[#0F172A] hover:bg-[#F1F5F9] font-medium'
                          }`}
                        >
                          {sub.superAdminOnly && <ShieldAlert className="w-4 h-4 shrink-0" />}
                          <span className="truncate">{sub.label}</span>
                        </Link>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </nav>
      </aside>
    </div>
  );
}
