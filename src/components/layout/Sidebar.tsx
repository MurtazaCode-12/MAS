'use client';

import React, { useState, useEffect } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import {
  FilePlus2,
  ReceiptText,
  Users,
  Package,
  BookOpen,
  PieChart,
  Settings,
  ShieldAlert,
  ChevronLeft,
  ChevronRight,
  ChevronDown,
  X,
} from 'lucide-react';
import { useAuth } from '@/context/AuthContext';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useStaffRole } from '@/context/StaffRoleContext';
import { FeatureKey, ModularPermissionKey } from '@/lib/rbac';
import { isRouteEnabled } from '@/config/feature-flags';
import { MasLogo } from '@/components/BrandLogo';
import { normalizeAppPath } from '@/lib/route-path';

interface SidebarSubItem {
  href: string;
  label: string;
  requiresStock?: boolean;
  moduleKey?: string;
  featureKey?: FeatureKey;
  permissionKey?: ModularPermissionKey;
  companyAdminOnly?: boolean;
}

interface SidebarNavItem {
  id: string;
  label: string;
  href: string;
  icon: React.ComponentType<{ className?: string }>;
  matchPaths: string[];
  superAdminOnly?: boolean;
  featureKey?: FeatureKey;
  permissionKey?: ModularPermissionKey;
  anyPermissionKeys?: ModularPermissionKey[];
  subItems?: SidebarSubItem[];
}

interface SidebarProps {
  tabletOpen: boolean;
  onCloseTablet: () => void;
}

export default function Sidebar({ tabletOpen, onCloseTablet }: SidebarProps) {
  const pathname = normalizeAppPath(usePathname());
  const { user, isSuperAdmin, isAuthInitialized, isLoading: authLoading, isProfileLoading } = useAuth();
  const { isModuleEnabled, isStockTrackingEnabled, hasFeature } = useTenantConfig();
  const { isCompanyAdmin, hasModularPermission } = useStaffRole();

  const [desktopCollapsed, setDesktopCollapsed] = useState(false);
  const [hoverExpanded, setHoverExpanded] = useState(false);
  const [expandedGroup, setExpandedGroup] = useState<string | null>(null);

  const canShowSuperAdminConsole = Boolean(
    isAuthInitialized &&
      !authLoading &&
      !isProfileLoading &&
      isSuperAdmin === true &&
      user?.app_metadata?.is_super_admin === true
  );

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem('mas_sidebar_collapsed');
      if (saved === 'true') setDesktopCollapsed(true);
    } catch {
      // Ignore storage failures
    }
  }, []);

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

  const toggleDesktopCollapse = () => {
    setDesktopCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('mas_sidebar_collapsed', String(next));
      } catch {
        // Ignore
      }
      if (next) setHoverExpanded(false);
      return next;
    });
  };

  const navItems: SidebarNavItem[] = [
    {
      id: 'billing',
      label: 'Billing',
      href: '/',
      icon: FilePlus2,
      featureKey: 'invoicing',
      matchPaths: ['/'],
    },
    {
      id: 'all-bills',
      label: 'All Bills',
      href: '/invoices',
      icon: ReceiptText,
      featureKey: 'invoicing',
      matchPaths: ['/invoices', '/credit-notes', '/debit-notes', '/orders', '/packing-slips', '/quotes', '/recurring'],
      subItems: [
        { href: '/invoices', label: 'Master Bill Register' },
        { href: '/orders', label: 'Sales Orders', moduleKey: 'sales_orders_packing' },
        { href: '/packing-slips', label: 'Packing Slips', moduleKey: 'sales_orders_packing' },
        { href: '/credit-notes', label: 'Credit Notes' },
        { href: '/debit-notes', label: 'Debit Notes' },
        { href: '/quotes', label: 'Quotations' },
        { href: '/recurring', label: 'Recurring Bills' },
      ],
    },
    {
      id: 'parties',
      label: 'Parties',
      href: '/customers',
      icon: Users,
      matchPaths: ['/customers', '/aging', '/areas', '/salesmen'],
      subItems: [
        { href: '/customers', label: 'Customer & Supplier Master' },
        { href: '/aging', label: 'Bill-Wise Aging' },
        { href: '/areas', label: 'Area & Route Master' },
        { href: '/salesmen', label: 'Field Agents' },
      ],
    },
    {
      id: 'stock',
      label: 'Stock',
      href: '/products',
      icon: Package,
      permissionKey: 'masters.manage',
      matchPaths: ['/products', '/inventory-alerts', '/transfers', '/warehouses', '/vendor-bills', '/purchases', '/bom', '/barcodes'],
      subItems: [
        { href: '/products', label: 'Item Matrix', featureKey: 'inventory', permissionKey: 'masters.manage' },
        { href: '/inventory-alerts', label: 'Stock Alerts', requiresStock: true, featureKey: 'inventory', permissionKey: 'masters.manage' },
        { href: '/warehouses', label: 'Godowns', moduleKey: 'inventory_godowns', featureKey: 'multi_godown', permissionKey: 'masters.manage' },
        { href: '/transfers', label: 'Godown Transfers', moduleKey: 'inventory_godowns', featureKey: 'multi_godown', permissionKey: 'masters.manage' },
        { href: '/vendor-bills', label: 'Vendor Bills', moduleKey: 'purchases_suppliers', permissionKey: 'vouchers.create' },
        { href: '/purchases', label: 'Purchase Orders', moduleKey: 'purchases_suppliers', permissionKey: 'vouchers.create' },
        { href: '/bom', label: 'Item Assembly & BOM', featureKey: 'inventory', permissionKey: 'masters.manage' },
      ],
    },
    {
      id: 'accounts',
      label: 'Accounts',
      href: '/daybook',
      icon: BookOpen,
      anyPermissionKeys: ['reports.view', 'vouchers.edit', 'exports.run'],
      matchPaths: ['/daybook', '/banking', '/trial-balance', '/pdc', '/expenses', '/assets', '/projects', '/currencies'],
      subItems: [
        { href: '/daybook', label: 'Receipts & Day Book', permissionKey: 'vouchers.create' },
        { href: '/banking', label: 'Bank Reconciliation', featureKey: 'brs_import', permissionKey: 'reports.view' },
        { href: '/trial-balance', label: 'Trial Balance & BS', permissionKey: 'reports.view' },
        { href: '/pdc', label: 'PDC Cheque Register', permissionKey: 'vouchers.edit' },
        { href: '/expenses', label: 'Expenses', permissionKey: 'vouchers.create' },
        { href: '/assets', label: 'Fixed Assets', moduleKey: 'fixed_assets', permissionKey: 'reports.view' },
        { href: '/projects', label: 'Projects & Costing', moduleKey: 'projects_job_costing', permissionKey: 'reports.view' },
      ],
    },
    {
      id: 'tally-reports',
      label: 'Tally & Reports',
      href: '/reports',
      icon: PieChart,
      anyPermissionKeys: ['reports.view', 'exports.run'],
      matchPaths: ['/reports', '/taxation'],
      subItems: [
        { href: '/reports', label: 'P&L & Sales Reports', permissionKey: 'reports.view' },
        { href: '/banking#tally-export', label: 'Tally XML Export', featureKey: 'tally_export', permissionKey: 'exports.run' },
        { href: '/taxation', label: 'GST Statutory Filings', permissionKey: 'reports.view' },
      ],
    },
    {
      id: 'settings',
      label: 'Settings',
      href: isCompanyAdmin ? '/admin' : '/settings/profile',
      icon: Settings,
      matchPaths: ['/admin', '/staff', '/settings/staff', '/settings/profile', '/settings/printing', '/approvals', '/recycle-bin'],
      subItems: [
        { href: '/admin', label: 'Organization Profile', companyAdminOnly: true },
        { href: '/settings/printing', label: 'Printer Setup' },
        { href: '/settings/staff', label: 'Team & Permissions', companyAdminOnly: true },
        { href: '/staff', label: 'Staff & PIN Access', companyAdminOnly: true },
        { href: '/settings/profile', label: 'My Profile & 2FA' },
        { href: '/approvals', label: 'Approvals Queue', companyAdminOnly: true },
        { href: '/recycle-bin', label: 'Recycle Bin', permissionKey: 'vouchers.delete' },
      ],
    },
    {
      id: 'super-admin',
      label: 'Super-Admin',
      href: '/super-admin',
      icon: ShieldAlert,
      matchPaths: ['/super-admin'],
      superAdminOnly: true,
    },
  ];

  const visibleItems = navItems
    .filter((item) => {
      if (item.superAdminOnly && !canShowSuperAdminConsole) return false;
      if (!item.subItems && !isRouteEnabled(item.href)) return false;
      if (item.featureKey && !hasFeature(item.featureKey)) return false;
      if (item.permissionKey && !hasModularPermission(item.permissionKey)) return false;
      if (item.anyPermissionKeys && !item.anyPermissionKeys.some((k) => hasModularPermission(k))) return false;
      return true;
    })
    .map((item) => ({
      ...item,
      subItems: item.subItems?.filter((sub) => {
        if (!isRouteEnabled(sub.href)) return false;
        if (sub.requiresStock && !isStockTrackingEnabled) return false;
        if (sub.moduleKey && !isModuleEnabled(sub.moduleKey as any)) return false;
        if (sub.featureKey && !hasFeature(sub.featureKey)) return false;
        if (sub.companyAdminOnly && !isCompanyAdmin && !canShowSuperAdminConsole) return false;
        if (sub.permissionKey && !hasModularPermission(sub.permissionKey)) return false;
        return true;
      }),
    }))
    .filter((item) => !item.subItems || item.subItems.length > 0);

  const isNavItemActive = (item: SidebarNavItem) =>
    item.matchPaths.includes(pathname);

  const renderSidebarLinks = (expanded: boolean, isTouchDrawer: boolean) => (
    <nav aria-label="Primary Sidebar Navigation" className="flex-1 overflow-y-auto px-2 py-2 space-y-1">
      {visibleItems.map((item) => {
        const Icon = item.icon;
        const active = isNavItemActive(item);
        const hasSubs = Boolean(item.subItems && item.subItems.length > 0);
        const subOpen = expanded && expandedGroup === item.id;

        return (
          <div key={item.id}>
            <div
              className={`flex items-center rounded-[6px] transition-colors duration-150 ${
                active
                  ? 'bg-[#EFF6FF] text-[#2563EB] font-semibold'
                  : 'text-[#475569] hover:bg-[#F1F5F9] hover:text-[#0F172A] font-medium'
              }`}
            >
              <Link
                href={item.href}
                title={!expanded ? item.label : undefined}
                onClick={() => {
                  if (isTouchDrawer) onCloseTablet();
                }}
                className={`flex-1 min-w-0 flex items-center ${
                  expanded ? 'gap-2.5 px-2.5' : 'justify-center px-0'
                } ${isTouchDrawer ? 'min-h-[44px] text-[15px]' : 'h-10 text-[14px]'}`}
              >
                <Icon
                  className={`w-[18px] h-[18px] shrink-0 ${
                    active ? 'text-[#2563EB]' : 'text-[#475569]'
                  }`}
                />
                {expanded && <span className="truncate">{item.label}</span>}
              </Link>

              {expanded && hasSubs && (
                <button
                  type="button"
                  onClick={() => setExpandedGroup((prev) => (prev === item.id ? null : item.id))}
                  aria-label={`Expand ${item.label} links`}
                  className={`${
                    isTouchDrawer ? 'min-h-[44px] min-w-[36px]' : 'h-10 w-7'
                  } flex items-center justify-center text-[#64748B] hover:text-[#0F172A] rounded-r-[6px] cursor-pointer shrink-0`}
                >
                  <ChevronDown
                    className={`w-3.5 h-3.5 transition-transform duration-150 ${
                      subOpen ? 'rotate-180 text-[#2563EB]' : ''
                    }`}
                  />
                </button>
              )}
            </div>

            {subOpen && item.subItems && (
              <div className="mt-0.5 ml-4 pl-3 border-l border-[#E2E8F0] space-y-0.5">
                {item.subItems.map((sub) => {
                  const subPath = sub.href.split('#')[0];
                  const subActive = pathname === subPath && !sub.href.includes('#');
                  return (
                    <Link
                      key={sub.href}
                      href={sub.href}
                      onClick={() => {
                        if (isTouchDrawer) onCloseTablet();
                      }}
                      className={`block rounded-[6px] px-2.5 flex items-center truncate transition-colors duration-150 ${
                        isTouchDrawer ? 'min-h-[44px] text-[14px]' : 'h-9 text-[13px]'
                      } ${
                        subActive
                          ? 'text-[#2563EB] bg-[#EFF6FF]/70 font-semibold'
                          : 'text-[#475569] hover:text-[#0F172A] hover:bg-[#F1F5F9]'
                      }`}
                    >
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
  );

  // Desktop (>1280px) expanded state respects toggle; Laptop (1024-1279px) defaults to 60px collapsed rail
  const isWideExpanded = !desktopCollapsed;

  return (
    <>
      {/* 1. Desktop (>=1280px) & Laptop (1024px-1279px) Rail Spacer so Main Workspace never pushes or clips */}
      <div
        className={`hidden lg:block shrink-0 transition-[width] duration-150 ${
          isWideExpanded ? 'lg:w-[60px] xl:w-[220px]' : 'lg:w-[60px] xl:w-[60px]'
        }`}
        aria-hidden="true"
      />

      {/* 2. Fixed Left Light-Slate Rail (expands as clean overlay on hover at 1024-1279px or when collapsed) */}
      <aside
        aria-label="Workspace Sidebar"
        onMouseEnter={() => setHoverExpanded(true)}
        onMouseLeave={() => setHoverExpanded(false)}
        className={`no-print hidden lg:flex flex-col fixed inset-y-0 left-0 z-40 bg-[#F8FAFC] border-r border-[#E2E8F0] transition-[width] duration-150 ease-out select-none ${
          hoverExpanded
            ? 'w-[220px]'
            : isWideExpanded
            ? 'w-[60px] xl:w-[220px]'
            : 'w-[60px]'
        }`}
      >
        {/* Top 48px Brand Strip aligned to 48px White Header */}
        <div className="h-12 min-h-[48px] px-3 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between shrink-0">
          <Link href="/" className="flex items-center min-w-0">
            <span className={hoverExpanded ? 'inline-flex' : isWideExpanded ? 'hidden xl:inline-flex' : 'hidden'}>
              <MasLogo variant="light" />
            </span>
            <span className={hoverExpanded ? 'hidden' : isWideExpanded ? 'inline-flex xl:hidden' : 'inline-flex'}>
              <MasLogo variant="icon" />
            </span>
          </Link>
        </div>

        {/* Navigation Links (show labels if hoverExpanded or wide xl uncollapsed) */}
        <div className={`flex-1 flex flex-col min-h-0 ${hoverExpanded ? 'flex' : isWideExpanded ? 'hidden xl:flex' : 'hidden'}`}>
          {renderSidebarLinks(true, false)}
        </div>
        <div className={`flex-1 flex flex-col min-h-0 ${hoverExpanded ? 'hidden' : isWideExpanded ? 'flex xl:hidden' : 'flex'}`}>
          {renderSidebarLinks(false, false)}
        </div>

        {/* Bottom Collapse Toggle (Desktop >= 1280px) */}
        <div className="p-2 border-t border-[#E2E8F0] hidden xl:flex items-center justify-end shrink-0">
          <button
            type="button"
            onClick={toggleDesktopCollapse}
            aria-label={desktopCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            title={desktopCollapsed ? 'Pin Sidebar Open' : 'Collapse Sidebar'}
            className="w-full h-10 rounded-[6px] border border-transparent hover:border-[#E2E8F0] hover:bg-[#F1F5F9] text-[#475569] hover:text-[#0F172A] flex items-center justify-center gap-2 text-[13px] font-medium cursor-pointer transition-colors duration-150"
          >
            {desktopCollapsed ? (
              <ChevronRight className="w-4 h-4 shrink-0" />
            ) : (
              <>
                <ChevronLeft className="w-4 h-4 shrink-0" />
                <span>Collapse</span>
              </>
            )}
          </button>
        </div>
      </aside>

      {/* 3. Tablet (768px-1023px) Collapsible Slide-Over Drawer */}
      {tabletOpen && (
        <div
          className="no-print hidden md:block lg:hidden fixed inset-0 z-50 mas-overlay-scrim animate-in fade-in duration-150 ease-out"
          onClick={onCloseTablet}
        >
          <aside
            role="dialog"
            aria-modal="true"
            aria-label="Tablet Navigation Drawer"
            onClick={(e) => e.stopPropagation()}
            className="w-[248px] h-full bg-[#F8FAFC] border-r border-[#E2E8F0] flex flex-col select-none animate-in slide-in-from-left-4 duration-150 ease-out"
          >
            <div className="h-12 min-h-[48px] px-3 border-b border-[#E2E8F0] bg-white flex items-center justify-between shrink-0">
              <Link href="/" onClick={onCloseTablet} className="flex items-center">
                <MasLogo variant="light" />
              </Link>
              <button
                type="button"
                onClick={onCloseTablet}
                aria-label="Close Navigation Drawer"
                className="min-h-[44px] min-w-[44px] rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] text-[#475569] flex items-center justify-center cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            {renderSidebarLinks(true, true)}
          </aside>
        </div>
      )}
    </>
  );
}
