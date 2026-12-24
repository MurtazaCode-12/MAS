'use client';

import React, { useState, useEffect, useRef } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useHotkeys } from 'react-hotkeys-hook';
import {
  Wifi,
  WifiOff,
  HelpCircle,
  RefreshCw,
  Building2,
  ShieldAlert,
  Search,
  User,
  LogOut,
  Menu,
  ChevronDown,
  CheckCircle2,
  AlertTriangle,
  Clock,
  Trash2,
  X,
  ReceiptText,
  Users,
  Package,
  BookOpen,
  Settings,
  Camera,
} from 'lucide-react';
import {
  syncPendingInvoices,
  getPendingOfflineInvoices,
  flushPendingSyncQueue,
  getPendingSyncQueueItems,
  retryPendingSyncItem,
  discardPendingSyncItem,
  PendingSyncQueueRecord,
} from '@/lib/offline-store';
import { formatUserError } from '@/lib/format-user-error';
import HotkeysHelpModal from '@/components/modals/HotkeysHelpModal';
import { useTenantConfig } from '@/context/TenantConfigContext';
import { useProfileConfig } from '@/hooks/useProfileConfig';
import { useStaffRole } from '@/context/StaffRoleContext';
import { normalizeAppPath } from '@/lib/route-path';
import { useAuth } from '@/context/AuthContext';
import { MasLogo } from '@/components/BrandLogo';
import WorkspaceCloseButton from '@/components/ui/WorkspaceCloseButton';
import { isRouteEnabled } from '@/config/feature-flags';
import { isStrictPlatformSuperAdmin } from '@/lib/super-admin';
import { FeatureKey, ModularPermissionKey } from '@/lib/rbac';

const ROUTE_TITLES: Record<string, string> = {
  '/': 'Home',
  '/billing': 'Billing',
  '/cash-entry': 'Cash Entry',
  '/invoices': 'All Bills & Memos',
  '/documents/quotations': 'Quotations',
  '/documents/proforma': 'Proforma Invoices',
  '/documents/purchase-orders': 'Purchase Orders',
  '/documents/customer-pos': 'Received Customer POs',
  '/customers': 'Parties',
  '/products': 'Items & Stock Matrix',
  '/daybook': 'Day Book',
  '/banking': 'Tally & Bank',
  '/reports': 'Reports',
  '/reports/product-wise': 'Product-Wise Report',
  '/ledgers': 'Master Ledger',
  '/ledgers/customer': 'Master Ledger',
  '/ledgers/area': 'Area Ledger',
  '/ledgers/salesperson': 'Salesperson Ledger',
  '/taxation': 'GST Filings',
  '/admin': 'Company Admin',
  '/staff': 'Staff & PIN Access',
  '/settings/profile': 'My Profile',
  '/settings/printing': 'Print Settings',
  '/settings/backups': 'Local Backups',
  '/super-admin': 'Super Admin Console',
  '/aging': 'Bill-Wise Aging',
  '/areas': 'Area & Route Master',
  '/salesmen': 'Salesmen',
  '/orders': 'Sales Orders',
  '/packing-slips': 'Packing Slips',
  '/credit-notes': 'Credit Notes',
  '/debit-notes': 'Debit Notes',
  '/inventory-alerts': 'Stock Alerts',
  '/transfers': 'Godown Transfers',
  '/warehouses': 'Godowns',
  '/vendor-bills': 'Vendor Bills',
  '/trial-balance': 'Trial Balance',
  '/approvals': 'Approvals',
  '/recycle-bin': 'Recycle Bin',
};

interface TopMenuItem {
  label: string;
  href?: string;
  action?: 'scan-bill';
  description?: string;
  requiresStock?: boolean;
  moduleKey?: string;
  featureKey?: FeatureKey;
  permissionKey?: ModularPermissionKey;
  companyAdminOnly?: boolean;
  superAdminOnly?: boolean;
}

interface TopMenuGroup {
  id: 'billing' | 'parties' | 'items' | 'ledgers' | 'settings';
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  matchPaths: string[];
  items: TopMenuItem[];
}

interface HeaderProps {
  onOpenSidebar?: () => void;
}

export default function Header({ onOpenSidebar }: HeaderProps) {
  const pathname = normalizeAppPath(usePathname());
  const router = useRouter();
  const { user, profile, isSuperAdmin, isAuthInitialized, isLoading: authLoading, isProfileLoading, signOut } = useAuth();
  const { activeStore, storesList, switchActiveStore, isStockTrackingEnabled, hasFeature, isModuleEnabled, isReadOnlyLicense } =
    useTenantConfig();
  const { enable_b2b_documents } = useProfileConfig();
  const { isCompanyAdmin, hasModularPermission } = useStaffRole();
  const headerRef = useRef<HTMLElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const topMenuBtnRefs = useRef<Record<string, HTMLButtonElement | null>>({});
  const navMenuRef = useRef<HTMLDivElement | null>(null);

  const [isOnline, setIsOnline] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);
  const [masterQueueItems, setMasterQueueItems] = useState<PendingSyncQueueRecord[]>([]);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncPopoverOpen, setSyncPopoverOpen] = useState(false);
  const [openMenuId, setOpenMenuId] = useState<string | null>(null);
  const [focusedSubmenuIdx, setFocusedSubmenuIdx] = useState<number>(0);
  const [syncToast, setSyncToast] = useState<{
    type: 'info' | 'success' | 'error' | 'warning';
    message: string;
  } | null>(null);
  const [busyQueueId, setBusyQueueId] = useState<string | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  const canShowSuperAdminConsole = Boolean(
    isAuthInitialized &&
      !authLoading &&
      !isProfileLoading &&
      isSuperAdmin === true &&
      isStrictPlatformSuperAdmin(user)
  );

  // Global F2 navigation to Billing / All Bills Register
  useHotkeys('f2', (e) => {
    e.preventDefault();
    if (pathname === '/') {
      router.push('/invoices');
    } else {
      router.push('/');
    }
  });

  // Global F4 navigation to Parties
  useHotkeys('f4', (e) => {
    if (pathname !== '/customers') {
      e.preventDefault();
      router.push('/customers');
    }
  });

  useEffect(() => {
    setIsOnline(navigator.onLine);
    const handleOnline = () => {
      setIsOnline(true);
      triggerSync();
    };
    const handleOffline = () => setIsOnline(false);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    const handleSyncUpdated = () => {
      checkPending();
    };
    let toastTimer: number | null = null;
    const handleSyncToast = (e: Event) => {
      const detail = (
        e as CustomEvent<{ type?: 'info' | 'success' | 'error' | 'warning'; message?: string }>
      )?.detail;
      if (!detail?.message) return;
      setSyncToast({ type: detail.type || 'info', message: detail.message });
      if (toastTimer) window.clearTimeout(toastTimer);
      toastTimer = window.setTimeout(() => setSyncToast(null), 5000);
    };

    window.addEventListener('mas-sync-updated', handleSyncUpdated);
    window.addEventListener('mas-master-queue-updated', handleSyncUpdated);
    window.addEventListener('mas-sync-toast', handleSyncToast);

    const handleOutsideClick = (e: MouseEvent) => {
      if (headerRef.current && !headerRef.current.contains(e.target as Node)) {
        setUserMenuOpen(false);
        setSyncPopoverOpen(false);
        setOpenMenuId(null);
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (document.querySelector('[data-dropdown-open="true"], [role="dialog"][aria-modal="true"]')) {
        return;
      }
      if (e.key === 'Escape') {
        setUserMenuOpen(false);
        setSyncPopoverOpen(false);
        setOpenMenuId(null);
      }
    };
    window.addEventListener('keydown', handleKeyDown);

    checkPending();
    const interval = setInterval(checkPending, 10000);

    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('mas-sync-updated', handleSyncUpdated);
      window.removeEventListener('mas-master-queue-updated', handleSyncUpdated);
      window.removeEventListener('mas-sync-toast', handleSyncToast);
      document.removeEventListener('mousedown', handleOutsideClick);
      window.removeEventListener('keydown', handleKeyDown);
      if (toastTimer) window.clearTimeout(toastTimer);
      clearInterval(interval);
    };
  }, [activeStore?.id]);

  useEffect(() => {
    setUserMenuOpen(false);
    setSyncPopoverOpen(false);
    setOpenMenuId(null);
  }, [pathname]);

  const checkPending = async () => {
    try {
      const [pendingInv, queueRows] = await Promise.all([
        getPendingOfflineInvoices(activeStore?.id || undefined),
        getPendingSyncQueueItems(activeStore?.id || undefined),
      ]);
      setPendingCount(pendingInv.length);
      setMasterQueueItems(queueRows);
    } catch {
      // Ignore IndexedDB transient errors
    }
  };

  const triggerSync = async () => {
    if (isSyncing) return;
    setIsSyncing(true);
    try {
      await flushPendingSyncQueue(activeStore?.id || undefined, { retryFailed: true });
      await syncPendingInvoices(true, activeStore?.id || undefined);
      await checkPending();
    } catch (err) {
      setSyncToast({ type: 'error', message: formatUserError(err).message });
    } finally {
      setIsSyncing(false);
    }
  };

  const handleRetryQueueItem = async (queueId: string) => {
    if (busyQueueId) return;
    setBusyQueueId(queueId);
    try {
      await retryPendingSyncItem(queueId);
      await checkPending();
    } catch (err) {
      setSyncToast({ type: 'error', message: formatUserError(err).message });
    } finally {
      setBusyQueueId(null);
    }
  };

  const handleDiscardQueueItem = async (queueId: string) => {
    if (busyQueueId) return;
    setBusyQueueId(queueId);
    try {
      await discardPendingSyncItem(queueId);
      await checkPending();
    } catch (err) {
      setSyncToast({ type: 'error', message: formatUserError(err).message });
    } finally {
      setBusyQueueId(null);
    }
  };

  const handleScanBillTrigger = () => {
    setOpenMenuId(null);
    setUserMenuOpen(false);
    if (pathname === '/') {
      window.dispatchEvent(new CustomEvent('mas-open-scan-bill'));
    } else {
      router.push('/?open_scan=1');
    }
  };

  const rawMenuGroups: TopMenuGroup[] = [
    {
      id: 'billing',
      label: 'Billing',
      icon: ReceiptText,
      matchPaths: [
        '/',
        '/billing',
        '/cash-entry',
        '/invoices',
        '/daybook',
        '/credit-notes',
        '/orders',
        '/packing-slips',
        ...(enable_b2b_documents
          ? ['/documents/quotations', '/documents/proforma', '/documents/purchase-orders', '/documents/customer-pos']
          : []),
      ],
      items: [
        { label: 'New Bill (Tax / Memo)', href: '/billing', featureKey: 'invoicing' },
        { label: 'Cash Entry (FIFO Receipts)', href: '/cash-entry', permissionKey: 'vouchers.create' },
        { label: 'All Bills & Memos', href: '/invoices', featureKey: 'invoicing' },
        ...(isReadOnlyLicense
          ? []
          : [{ label: 'Scan Bill / Memo (AI)', action: 'scan-bill' as const, featureKey: 'invoicing' as FeatureKey }]),
        ...(enable_b2b_documents
          ? [
              { label: 'Documents: Quotations', href: '/documents/quotations' },
              { label: 'Documents: Proforma Invoices', href: '/documents/proforma' },
              { label: 'Documents: Purchase Orders', href: '/documents/purchase-orders' },
              { label: 'Documents: Received Customer POs', href: '/documents/customer-pos' },
            ]
          : []),
        { label: 'Receipts & Day Book', href: '/daybook', permissionKey: 'vouchers.create' },
        { label: 'Sales Orders', href: '/orders', moduleKey: 'sales_orders_packing' },
        { label: 'Packing Slips', href: '/packing-slips', moduleKey: 'sales_orders_packing' },
        { label: 'Credit Notes (Returns)', href: '/credit-notes', permissionKey: 'vouchers.create' },
      ],
    },
    {
      id: 'parties',
      label: 'Parties',
      icon: Users,
      matchPaths: ['/customers', '/areas', '/salesmen'],
      items: [
        { label: 'Create Party', href: '/customers?action=new' },
        { label: 'All Parties / Edit Party', href: '/customers' },
        { label: 'Area & Route Master', href: '/areas' },
        { label: 'Salesmen Master', href: '/salesmen' },
      ],
    },
    {
      id: 'items',
      label: 'Items',
      icon: Package,
      matchPaths: ['/products', '/reports/product-wise', '/inventory-alerts', '/warehouses', '/transfers', '/bom'],
      items: [
        { label: 'Create Item', href: '/products?action=new', featureKey: 'inventory', permissionKey: 'masters.manage' },
        { label: 'All Items / Stock Matrix', href: '/products', featureKey: 'inventory', permissionKey: 'masters.manage' },
        { label: 'Product-Wise Sales Report', href: '/reports/product-wise', featureKey: 'inventory', permissionKey: 'reports.view' },
        { label: 'Stock Alerts', href: '/inventory-alerts', requiresStock: true, featureKey: 'inventory', permissionKey: 'masters.manage' },
        { label: 'Godowns', href: '/warehouses', moduleKey: 'inventory_godowns', featureKey: 'multi_godown', permissionKey: 'masters.manage' },
        { label: 'Godown Transfers', href: '/transfers', moduleKey: 'inventory_godowns', featureKey: 'multi_godown', permissionKey: 'masters.manage' },
        { label: 'Item Assembly & BOM', href: '/bom', featureKey: 'inventory', permissionKey: 'masters.manage' },
      ],
    },
    {
      id: 'ledgers',
      label: 'Ledgers',
      icon: BookOpen,
      matchPaths: ['/ledgers', '/ledgers/customer', '/ledgers/area', '/ledgers/salesperson', '/ledgers/bills', '/bills', '/reports', '/reports/product-wise'],
      items: [
        { label: 'Master Ledger', href: '/ledgers', permissionKey: 'reports.view' },
        { label: 'Product-Wise Ledger', href: '/reports/product-wise', permissionKey: 'reports.view' },
        { label: 'Monthly Collections', href: '/reports', permissionKey: 'reports.view' },
      ],
    },
    {
      id: 'settings',
      label: 'Settings',
      icon: Settings,
      matchPaths: ['/settings/printing', '/settings/backups', '/banking', '/admin', '/staff', '/settings/staff', '/settings/profile', '/recycle-bin', '/super-admin'],
      items: [
        { label: 'Printer & Receipt Setup', href: '/settings/printing' },
        { label: 'Local Backups (3-Copy Rolling)', href: '/settings/backups' },
        { label: 'Tally XML & Bank Reconciliation', href: '/banking#tally-export', featureKey: 'tally_export', permissionKey: 'exports.run' },
        { label: 'Company Admin', href: '/admin', companyAdminOnly: true },
        { label: 'Staff & PIN Access', href: '/staff', companyAdminOnly: true },
        { label: 'Security & Memo PINs', href: '/admin?tab=PIN#memo-pins', companyAdminOnly: true },
        { label: 'Recycle Bin', href: '/recycle-bin', permissionKey: 'vouchers.delete' },
        { label: 'My Profile & Logout', href: '/settings/profile' },
        { label: 'Super Admin', href: '/super-admin', superAdminOnly: true },
      ],
    },
  ];

  const menuGroups = rawMenuGroups
    .map((group) => ({
      ...group,
      items: group.items.filter((item) => {
        if (item.superAdminOnly && !canShowSuperAdminConsole) return false;
        if (item.href && !isRouteEnabled(item.href)) return false;
        if (item.requiresStock && !isStockTrackingEnabled) return false;
        if (item.moduleKey && !isModuleEnabled(item.moduleKey as any)) return false;
        if (item.featureKey && !hasFeature(item.featureKey)) return false;
        if (item.companyAdminOnly && !isCompanyAdmin && !canShowSuperAdminConsole) return false;
        if (item.permissionKey && !hasModularPermission(item.permissionKey)) return false;
        return true;
      }),
    }))
    .filter((group) => group.items.length > 0);

  const masterFailedItems = masterQueueItems.filter((q) => q.status === 'failed');
  const masterPendingItems = masterQueueItems.filter((q) => q.status === 'pending');
  const totalPendingCount = masterPendingItems.length + pendingCount;

  const openCommandSearch = () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true }));
  };

  const activePageTitle = ROUTE_TITLES[pathname] || 'MAS Accounting';
  const activeCompanyLabel = activeStore.trade_name || activeStore.name || 'MAS Organization';
  const userNameLabel = profile?.full_name?.split(' ')[0] || user?.email?.split('@')[0] || 'Account';
  const userInitial = userNameLabel.charAt(0).toUpperCase();

  useEffect(() => {
    const onGlobalAltM = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'm') {
        const hasOpenModal = Boolean(
          document.querySelector('[data-dropdown-open="true"], [role="dialog"][aria-modal="true"], [role="dialog"], .fixed.inset-0')
        );
        if (hasOpenModal) return;
        const firstGroup = menuGroups[0];
        if (!firstGroup) return;
        e.preventDefault();
        e.stopPropagation();
        setSyncPopoverOpen(false);
        setOpenMenuId(firstGroup.id);
        setFocusedSubmenuIdx(0);
        requestAnimationFrame(() => {
          topMenuBtnRefs.current[firstGroup.id]?.focus();
        });
      }
    };
    window.addEventListener('keydown', onGlobalAltM, true);
    return () => window.removeEventListener('keydown', onGlobalAltM, true);
  }, [menuGroups]);

  useEffect(() => {
    if (!openMenuId) return;
    setFocusedSubmenuIdx(0);
    const raf = requestAnimationFrame(() => {
      navMenuRef.current?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [openMenuId]);

  const handleNavKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const activeEl = document.activeElement;
    if (!navRef.current?.contains(activeEl) && !navMenuRef.current?.contains(activeEl)) return;
    if (menuGroups.length === 0) return;

    const focusedGroupIdx = menuGroups.findIndex(
      (g) => topMenuBtnRefs.current[g.id] === activeEl || g.id === openMenuId
    );
    const currentGroupIdx = focusedGroupIdx >= 0 ? focusedGroupIdx : 0;
    const activeGroup = menuGroups[currentGroupIdx] || menuGroups[0];

    if (e.key === 'ArrowRight') {
      e.preventDefault();
      e.stopPropagation();
      (e.nativeEvent as any)?.stopImmediatePropagation?.();
      const nextIdx = (currentGroupIdx + 1) % menuGroups.length;
      const nextGroup = menuGroups[nextIdx];
      if (openMenuId !== null) {
        setOpenMenuId(nextGroup.id);
        setFocusedSubmenuIdx(0);
      } else {
        topMenuBtnRefs.current[nextGroup.id]?.focus();
      }
      return;
    }

    if (e.key === 'ArrowLeft') {
      e.preventDefault();
      e.stopPropagation();
      (e.nativeEvent as any)?.stopImmediatePropagation?.();
      const prevIdx = (currentGroupIdx - 1 + menuGroups.length) % menuGroups.length;
      const prevGroup = menuGroups[prevIdx];
      if (openMenuId !== null) {
        setOpenMenuId(prevGroup.id);
        setFocusedSubmenuIdx(0);
      } else {
        topMenuBtnRefs.current[prevGroup.id]?.focus();
      }
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      (e.nativeEvent as any)?.stopImmediatePropagation?.();
      if (!openMenuId) {
        setOpenMenuId(activeGroup.id);
        setFocusedSubmenuIdx(0);
        return;
      }
      setFocusedSubmenuIdx((idx) => (idx + 1) % activeGroup.items.length);
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      (e.nativeEvent as any)?.stopImmediatePropagation?.();
      if (!openMenuId) {
        setOpenMenuId(activeGroup.id);
        setFocusedSubmenuIdx(Math.max(0, activeGroup.items.length - 1));
        return;
      }
      setFocusedSubmenuIdx(
        (idx) => (idx - 1 + activeGroup.items.length) % activeGroup.items.length
      );
      return;
    }

    const dispatchProductsNav = (href?: string) => {
      if (typeof window === 'undefined' || !href) return;
      const mode =
        href === '/products?action=new'
          ? 'create'
          : href === '/products'
          ? 'list'
          : null;
      if (!mode) return;
      try {
        window.sessionStorage.setItem('mas:products-nav-intent', mode);
      } catch {}
      window.dispatchEvent(new CustomEvent('mas:products-nav', { detail: { mode } }));
    };

    if (e.key === 'Enter' || e.key === ' ') {
      if (!openMenuId) {
        e.preventDefault();
        e.stopPropagation();
        setOpenMenuId(activeGroup.id);
        setFocusedSubmenuIdx(0);
        return;
      }
      const targetItem = activeGroup.items[focusedSubmenuIdx] || activeGroup.items[0];
      if (targetItem) {
        e.preventDefault();
        e.stopPropagation();
        setOpenMenuId(null);
        if (targetItem.action === 'scan-bill') {
          handleScanBillTrigger();
        } else if (targetItem.href) {
          dispatchProductsNav(targetItem.href);
          router.push(targetItem.href);
        }
      }
      return;
    }

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      (e.nativeEvent as any)?.stopImmediatePropagation?.();
      setOpenMenuId(null);
      topMenuBtnRefs.current[activeGroup.id]?.focus();
    }
  };

  return (
    <>
      <header
        ref={headerRef}
        className="w-full max-w-full h-[52px] min-h-[52px] bg-slate-800 text-white border-b-2 border-slate-900 px-3 lg:px-5 flex items-center justify-between gap-3 sticky top-0 z-40 select-none no-print"
      >
        {/* Left: Drawer Button (<1024px) + MAS Brand + Top Dropdown Menus (>=1024px) */}
        <div className="flex items-center gap-2 lg:gap-3 min-w-0">
          <button
            type="button"
            onClick={onOpenSidebar}
            aria-label="Open Navigation Menu"
            className="lg:hidden min-h-[42px] min-w-[42px] rounded-lg border border-slate-600 bg-slate-700 hover:bg-slate-600 text-white inline-flex items-center justify-center shrink-0 cursor-pointer transition-colors"
          >
            <Menu className="w-5 h-5" />
          </button>

          <Link href="/" className="shrink-0 flex items-center">
            <span className="hidden sm:inline-flex">
              <MasLogo variant="dark" />
            </span>
            <span className="sm:hidden inline-flex">
              <MasLogo variant="compact" />
            </span>
          </Link>

          <span className="lg:hidden text-[15px] font-semibold text-white truncate">
            {activePageTitle}
          </span>

          {/* Desktop Horizontal Top Bar Dropdowns */}
          <nav
            ref={navRef}
            onKeyDown={handleNavKeyDown}
            aria-label="Primary Top Navigation"
            title="Press Alt+M for keyboard menu navigation"
            className="hidden lg:flex items-center gap-1 ml-1"
          >
            {menuGroups.map((group) => {
              const Icon = group.icon;
              const isActive = group.matchPaths.includes(pathname);
              const isOpen = openMenuId === group.id;

              const activePastelPill =
                group.id === 'billing'
                  ? pathname === '/cash-entry'
                    ? 'bg-emerald-200 text-slate-900 font-bold border border-emerald-400'
                    : pathname.startsWith('/documents/')
                    ? 'bg-teal-200 text-slate-900 font-bold border border-teal-400'
                    : 'bg-sky-200 text-slate-900 font-bold border border-sky-400'
                  : group.id === 'parties'
                  ? 'bg-violet-200 text-slate-900 font-bold border border-violet-400'
                  : group.id === 'items'
                  ? 'bg-orange-200 text-slate-900 font-bold border border-orange-400'
                  : group.id === 'ledgers'
                  ? 'bg-amber-200 text-slate-900 font-bold border border-amber-400'
                  : 'bg-slate-200 text-slate-900 font-bold border border-slate-400';

              return (
                <div
                  key={group.id}
                  className="relative"
                >
                  <button
                    ref={(el) => {
                      topMenuBtnRefs.current[group.id] = el;
                    }}
                    type="button"
                    aria-expanded={isOpen}
                    onClick={() => {
                      setSyncPopoverOpen(false);
                      setUserMenuOpen(false);
                      setFocusedSubmenuIdx(0);
                      setOpenMenuId((cur) => (cur === group.id ? null : group.id));
                    }}
                    className={`h-9 px-3 rounded-lg inline-flex items-center gap-1.5 text-[16px] transition-colors cursor-pointer whitespace-nowrap focus:outline-none focus:ring-2 focus:ring-sky-300 ${
                      isActive
                        ? activePastelPill
                        : isOpen
                        ? 'bg-slate-700 text-white font-semibold'
                        : 'text-white font-semibold hover:bg-slate-700'
                    }`}
                  >
                    <Icon className={`w-4 h-4 shrink-0 ${isActive ? 'text-slate-900' : 'text-slate-200'}`} />
                    <span>{group.label}</span>
                    <ChevronDown
                      className={`w-4 h-4 transition-transform duration-150 ${
                        isOpen ? 'rotate-180' : ''
                      } ${isActive ? 'text-slate-900' : 'text-slate-300'}`}
                    />
                  </button>

                  {isOpen && (
                    <div
                      ref={navMenuRef}
                      data-dropdown-open="true"
                      tabIndex={-1}
                      role="menu"
                      aria-label={`${group.label} Menu`}
                      className="absolute left-0 top-full pt-1.5 w-72 z-[120] outline-none"
                    >
                      <div className="bg-white text-slate-900 border-2 border-slate-300 rounded-xl shadow-xl p-1.5 space-y-0.5">
                        {group.items.map((item, itemIdx) => {
                          const isFocusedSubItem = isOpen && focusedSubmenuIdx === itemIdx;
                          if (item.action === 'scan-bill') {
                            return (
                              <button
                                key={item.label}
                                type="button"
                                role="menuitem"
                                onMouseEnter={() => setFocusedSubmenuIdx(itemIdx)}
                                onClick={handleScanBillTrigger}
                                className={`w-full min-h-[42px] px-3 rounded-lg text-left text-[15px] font-semibold flex items-center justify-between gap-2 transition-colors cursor-pointer ${
                                  isFocusedSubItem
                                    ? 'bg-slate-900 text-white'
                                    : 'text-slate-900 hover:bg-sky-100'
                                }`}
                              >
                                <span>{item.label}</span>
                                <Camera className={`w-4 h-4 shrink-0 ${isFocusedSubItem ? 'text-sky-300' : 'text-sky-700'}`} />
                              </button>
                            );
                          }

                          const hrefBase = (item.href || '').split('#')[0].split('?')[0];
                          const subActive = pathname === hrefBase && !item.href?.includes('#') && !item.href?.includes('?');

                          return (
                            <Link
                              key={`${item.href}-${item.label}`}
                              href={item.href || '/'}
                              role="menuitem"
                              onMouseEnter={() => setFocusedSubmenuIdx(itemIdx)}
                              onClick={() => {
                                setOpenMenuId(null);
                                if (item.href === '/products' || item.href === '/products?action=new') {
                                  const mode = item.href === '/products?action=new' ? 'create' : 'list';
                                  try {
                                    window.sessionStorage.setItem('mas:products-nav-intent', mode);
                                  } catch {}
                                  window.dispatchEvent(
                                    new CustomEvent('mas:products-nav', { detail: { mode } })
                                  );
                                }
                              }}
                              className={`w-full min-h-[42px] px-3 rounded-lg text-[15px] flex items-center justify-between gap-2 transition-colors ${
                                isFocusedSubItem
                                  ? 'bg-slate-900 text-white font-bold'
                                  : item.superAdminOnly
                                  ? 'text-slate-900 bg-slate-100 hover:bg-slate-200 font-bold'
                                  : subActive
                                  ? 'bg-sky-100 text-slate-900 font-bold'
                                  : 'text-slate-900 hover:bg-slate-100 font-medium'
                              }`}
                            >
                              <span className="truncate">{item.label}</span>
                              {item.superAdminOnly && (
                                <ShieldAlert className={`w-4 h-4 shrink-0 ${isFocusedSubItem ? 'text-amber-300' : 'text-slate-800'}`} />
                              )}
                            </Link>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </nav>
        </div>

        {/* Right Utility Cluster: Scan Bill + Sync Status Pill + Active Store Switcher + Search + Profile */}
        <div className="flex items-center gap-2 shrink-0 relative">
          {!isReadOnlyLicense && (
            <button
              type="button"
              onClick={handleScanBillTrigger}
              title="Scan handwritten memo or printed GST invoice with AI"
              className="hidden xl:inline-flex h-10 px-3 rounded-lg border border-sky-400 bg-sky-200 hover:bg-sky-300 text-slate-900 items-center gap-1.5 text-[15px] font-bold cursor-pointer transition-colors"
            >
              <Camera className="w-4 h-4 text-slate-900" />
              <span>Scan Bill</span>
            </button>
          )}

          {/* Sync Status Pill & Actionable Recovery Popover */}
          <div className="relative">
            {(() => {
              let pillClass =
                'bg-emerald-200 text-emerald-950 border border-emerald-400 hover:bg-emerald-300';
              let pillIcon = isSyncing ? (
                <RefreshCw className="w-4 h-4 animate-spin" />
              ) : (
                <CheckCircle2 className="w-4 h-4" />
              );
              let pillLabel = isSyncing ? 'Syncing...' : 'Synced';

              if (masterFailedItems.length > 0) {
                pillClass =
                  'bg-rose-200 text-rose-950 border border-rose-400 hover:bg-rose-300';
                pillIcon = <AlertTriangle className="w-4 h-4" />;
                pillLabel = `${masterFailedItems.length} Sync Failed`;
              } else if (!isOnline) {
                pillClass =
                  'bg-slate-200 text-slate-900 border border-slate-400 hover:bg-slate-300';
                pillIcon = <WifiOff className="w-4 h-4" />;
                pillLabel =
                  totalPendingCount > 0 ? `Offline Mode (${totalPendingCount})` : 'Offline Mode';
              } else if (totalPendingCount > 0) {
                pillClass =
                  'bg-amber-200 text-amber-950 border border-amber-400 hover:bg-amber-300';
                pillIcon = isSyncing ? (
                  <RefreshCw className="w-4 h-4 animate-spin" />
                ) : (
                  <Clock className="w-4 h-4" />
                );
                pillLabel = `${totalPendingCount} Pending Sync`;
              }

              return (
                <button
                  type="button"
                  onClick={() => {
                    setUserMenuOpen(false);
                    setOpenMenuId(null);
                    setSyncPopoverOpen((prev) => !prev);
                  }}
                  aria-expanded={syncPopoverOpen}
                  title="Cloud sync status & offline queue recovery"
                  className={`hidden sm:inline-flex items-center gap-1.5 px-3 h-9 rounded-lg text-[14px] font-bold shrink-0 cursor-pointer transition-colors ${pillClass}`}
                >
                  {pillIcon}
                  <span className="tabular-nums whitespace-nowrap">{pillLabel}</span>
                </button>
              );
            })()}
            {pathname !== '/' && pathname !== '/billing' && (
              <WorkspaceCloseButton className="h-9 px-2.5 text-[14px]" />
            )}

            {syncPopoverOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute right-0 top-full mt-1.5 w-80 sm:w-96 bg-white text-slate-900 border-2 border-slate-300 rounded-xl shadow-xl p-3 z-[120] space-y-2.5 text-[14px]"
              >
                <div className="flex items-center justify-between pb-2 border-b border-[#E2E8F0]">
                  <div>
                    <div className="font-semibold text-[#0F172A]">Cloud Sync &amp; Queue</div>
                    <div className="text-[11px] text-[#475569]">
                      {isOnline
                        ? `${masterQueueItems.length} queued change(s), ${pendingCount} bill(s)`
                        : 'Offline — changes saved locally until reconnect'}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={triggerSync}
                      disabled={isSyncing || !isOnline}
                      className="h-8 px-2.5 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] disabled:opacity-50 text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                    >
                      <RefreshCw className={`w-3 h-3 ${isSyncing ? 'animate-spin' : ''}`} />
                      <span>Sync Now</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setSyncPopoverOpen(false)}
                      aria-label="Close sync popover"
                      className="h-8 w-8 rounded-[6px] border border-[#E2E8F0] hover:bg-[#F1F5F9] flex items-center justify-center text-[#475569] cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>

                {masterQueueItems.length === 0 && pendingCount === 0 ? (
                  <div className="py-3 text-center text-[#047857] font-medium flex items-center justify-center gap-1.5">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>All parties, items, and bills are synced.</span>
                  </div>
                ) : (
                  <div className="max-h-64 overflow-y-auto space-y-2 pr-0.5">
                    {masterQueueItems.map((item) => {
                      const isFailed = item.status === 'failed';
                      const isBusy = busyQueueId === item.queue_id;
                      return (
                        <div
                          key={item.queue_id}
                          className={`p-2 rounded-[6px] border text-[11px] space-y-1.5 ${
                            isFailed
                              ? 'bg-[#FEF2F2] border-red-200'
                              : 'bg-[#FFFBEB] border-amber-200'
                          }`}
                        >
                          <div className="flex items-start justify-between gap-2">
                            <div className="min-w-0">
                              <div className="font-semibold text-[#0F172A] truncate">
                                {item.entity_label || item.entity_id}
                              </div>
                              <div className="text-[10px] uppercase tracking-wider text-[#475569]">
                                {item.entity_type.replace(/_/g, ' ')} •{' '}
                                {isFailed ? 'Failed' : 'Pending'}
                              </div>
                            </div>
                            <span
                              className={`shrink-0 px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                isFailed
                                  ? 'bg-red-100 text-[#B91C1C]'
                                  : 'bg-amber-100 text-[#B45309]'
                              }`}
                            >
                              {isFailed ? 'FAILED' : 'QUEUED'}
                            </span>
                          </div>

                          {isFailed && item.last_error && (
                            <div className="text-[#B91C1C] font-medium leading-snug">
                              {item.last_error}
                            </div>
                          )}

                          {isFailed && (
                            <div className="flex items-center justify-end gap-1.5 pt-1">
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleDiscardQueueItem(item.queue_id)}
                                className="h-7 px-2 rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#FEF2F2] text-[#B91C1C] font-semibold flex items-center gap-1 cursor-pointer"
                              >
                                <Trash2 className="w-3 h-3" />
                                <span>Discard</span>
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleRetryQueueItem(item.queue_id)}
                                className="h-7 px-2.5 rounded-[6px] bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-semibold flex items-center gap-1 cursor-pointer"
                              >
                                <RefreshCw className={`w-3 h-3 ${isBusy ? 'animate-spin' : ''}`} />
                                <span>Retry</span>
                              </button>
                            </div>
                          )}
                        </div>
                      );
                    })}

                    {pendingCount > 0 && (
                      <div className="p-2 rounded-[6px] border border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between text-[11px]">
                        <span className="font-medium text-[#0F172A]">
                          {pendingCount} offline invoice(s) queued
                        </span>
                        <button
                          type="button"
                          onClick={triggerSync}
                          disabled={isSyncing || !isOnline}
                          className="text-[#2563EB] font-semibold hover:underline cursor-pointer"
                        >
                          Sync
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Company Switcher (Tablet & Desktop) */}
          <div className="hidden md:flex items-center min-w-0">
            <div className="flex items-center gap-1.5 h-10 rounded-[6px] border border-[#E2E8F0] bg-white px-2.5 max-w-[200px]">
              <Building2 className="w-4 h-4 text-[#475569] shrink-0" />
              {storesList.length > 1 ? (
                <select
                  value={activeStore.id}
                  onChange={(e) => switchActiveStore(e.target.value)}
                  aria-label="Company Switcher"
                  className="bg-transparent text-[#0F172A] text-[14px] font-medium focus:outline-none cursor-pointer min-w-0 max-w-[155px] truncate"
                >
                  {storesList.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.trade_name || s.name} ({s.state_code || '27'})
                    </option>
                  ))}
                </select>
              ) : (
                <span
                  className="text-[#0F172A] text-[14px] font-medium truncate max-w-[155px]"
                  title={activeStore.legal_name || activeCompanyLabel}
                >
                  {activeCompanyLabel}
                </span>
              )}
            </div>
          </div>

          {/* Ctrl+K Global Search Trigger */}
          <button
            type="button"
            onClick={openCommandSearch}
            aria-label="Global Search (Ctrl+K)"
            title="Global Search (Ctrl+K)"
            className="h-10 px-2.5 lg:px-3 rounded-lg border border-slate-600 bg-slate-700 hover:bg-slate-600 text-white flex items-center justify-center gap-2 text-[14px] cursor-pointer transition-colors"
          >
            <Search className="w-4 h-4 text-slate-200 shrink-0" />
            <kbd className="hidden xl:inline bg-slate-800 border border-slate-600 px-1.5 py-0.5 rounded text-[13px] font-mono font-semibold text-slate-200">
              Ctrl+K
            </kbd>
          </button>

          {/* User Avatar Menu */}
          <div className="relative">
            <button
              type="button"
              onClick={() => {
                setSyncPopoverOpen(false);
                setOpenMenuId(null);
                setUserMenuOpen((prev) => !prev);
              }}
              aria-expanded={userMenuOpen}
              aria-label="User Account Menu"
              className="h-10 rounded-lg border border-slate-600 bg-slate-700 hover:bg-slate-600 text-white px-2.5 flex items-center justify-center gap-1.5 cursor-pointer transition-colors"
            >
              <span className="w-7 h-7 rounded-md bg-sky-200 text-slate-900 font-bold text-[14px] flex items-center justify-center shrink-0">
                {userInitial}
              </span>
              <span className="hidden sm:inline text-[15px] font-semibold text-white max-w-[110px] truncate">
                {userNameLabel}
              </span>
              <ChevronDown className="hidden sm:inline w-4 h-4 text-slate-300" />
            </button>

            {userMenuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute right-0 top-full mt-1.5 w-72 bg-white text-slate-900 border-2 border-slate-300 rounded-xl shadow-xl p-2 z-[120] space-y-1.5 text-[15px] animate-in fade-in duration-150 ease-out"
              >
                <div className="px-2.5 py-2 border-b border-[#E2E8F0]">
                  <div className="font-semibold text-[#0F172A] truncate">
                    {profile?.full_name || userNameLabel}
                  </div>
                  <div className="text-[12px] text-[#475569] truncate">
                    {user?.email || activeCompanyLabel}
                  </div>
                </div>

                {/* Network Status Row */}
                <div className="px-2.5 py-1.5 flex items-center justify-between text-[13px] border-b border-[#E2E8F0]">
                  <span className="flex items-center gap-1.5 text-[#475569]">
                    {isOnline ? (
                      <Wifi className="w-3.5 h-3.5 text-[#047857]" />
                    ) : (
                      <WifiOff className="w-3.5 h-3.5 text-[#B45309]" />
                    )}
                    <span className={isOnline ? 'text-[#047857] font-medium' : 'text-[#B45309] font-medium'}>
                      {isOnline ? 'Online' : 'Offline'}
                    </span>
                  </span>
                  <span className="text-[11px] font-mono text-[#64748B]">INR (₹)</span>
                </div>

                {!isReadOnlyLicense && (
                  <button
                    type="button"
                    onClick={handleScanBillTrigger}
                    className="w-full h-10 px-2.5 rounded-[6px] hover:bg-[#EFF6FF] text-[#2563EB] flex items-center gap-2 text-[13px] font-semibold cursor-pointer"
                  >
                    <Camera className="w-4 h-4" />
                    <span>Scan Bill / Memo (AI)</span>
                  </button>
                )}

                {pendingCount > 0 && (
                  <button
                    type="button"
                    onClick={triggerSync}
                    disabled={isSyncing}
                    className="w-full h-10 px-2.5 rounded-[6px] bg-[#EFF6FF] text-[#2563EB] font-medium text-[13px] flex items-center justify-between cursor-pointer"
                  >
                    <span className="flex items-center gap-2">
                      <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
                      <span>Sync Pending Bills</span>
                    </span>
                    <span className="font-semibold tabular-nums">{pendingCount}</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => {
                    setUserMenuOpen(false);
                    setShowHelp(true);
                  }}
                  className="w-full h-10 px-2.5 rounded-[6px] hover:bg-[#F1F5F9] text-[#0F172A] flex items-center justify-between text-[13px] font-medium cursor-pointer"
                >
                  <span className="flex items-center gap-2">
                    <HelpCircle className="w-4 h-4 text-[#475569]" />
                    <span>Keyboard Shortcuts</span>
                  </span>
                  <kbd className="bg-[#F8FAFC] border border-[#E2E8F0] px-1.5 py-0.5 rounded font-mono text-[11px] text-[#475569]">
                    F1
                  </kbd>
                </button>

                {canShowSuperAdminConsole && (
                  <Link
                    href="/super-admin"
                    onClick={() => setUserMenuOpen(false)}
                    className="w-full h-10 px-2.5 rounded-[6px] hover:bg-[#F1F5F9] text-[#2563EB] flex items-center gap-2 text-[13px] font-semibold"
                  >
                    <ShieldAlert className="w-4 h-4 text-[#2563EB]" />
                    <span>Super Admin Console</span>
                  </Link>
                )}

                <Link
                  href="/settings/profile"
                  onClick={() => setUserMenuOpen(false)}
                  className="w-full h-10 px-2.5 rounded-[6px] hover:bg-[#F1F5F9] text-[#0F172A] flex items-center gap-2 text-[13px] font-medium"
                >
                  <User className="w-4 h-4 text-[#475569]" />
                  <span>My Profile &amp; Security</span>
                </Link>

                <button
                  type="button"
                  onClick={() => {
                    setUserMenuOpen(false);
                    signOut();
                  }}
                  className="w-full h-10 px-2.5 rounded-[6px] hover:bg-[#FEF2F2] text-[#B91C1C] flex items-center gap-2 text-[13px] font-medium cursor-pointer"
                >
                  <LogOut className="w-4 h-4" />
                  <span>Sign Out</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </header>

      {showHelp && <HotkeysHelpModal onClose={() => setShowHelp(false)} />}

      {syncToast && (
        <div
          role="status"
          className={`fixed bottom-12 right-4 z-[130] max-w-sm rounded-[6px] border px-3.5 py-2.5 text-[12px] font-medium flex items-start gap-2 no-print ${
            syncToast.type === 'error'
              ? 'bg-[#FEF2F2] border-red-200 text-[#B91C1C]'
              : syncToast.type === 'warning'
              ? 'bg-[#FFFBEB] border-amber-200 text-[#B45309]'
              : syncToast.type === 'success'
              ? 'bg-[#ECFDF5] border-emerald-200 text-[#047857]'
              : 'bg-white border-[#E2E8F0] text-[#0F172A]'
          }`}
        >
          <span className="flex-1 leading-snug">{syncToast.message}</span>
          <button
            type="button"
            onClick={() => setSyncToast(null)}
            aria-label="Dismiss notification"
            className="text-current opacity-70 hover:opacity-100 shrink-0 cursor-pointer"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}
    </>
  );
}
