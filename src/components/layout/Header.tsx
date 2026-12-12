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
import { normalizeAppPath } from '@/lib/route-path';
import { useAuth } from '@/context/AuthContext';
import { MasLogo } from '@/components/BrandLogo';

const ROUTE_TITLES: Record<string, string> = {
  '/': 'Billing',
  '/invoices': 'All Bills',
  '/customers': 'Parties & Ledgers',
  '/products': 'Stock Matrix',
  '/daybook': 'Accounts & Day Book',
  '/banking': 'Tally & Bank Reconciliation',
  '/reports': 'Tally & Reports',
  '/taxation': 'GST Reports & Filings',
  '/admin': 'Settings & Organization',
  '/staff': 'Staff & PIN Security',
  '/settings/profile': 'My Profile & Security',
  '/super-admin': 'Super-Admin Console',
  '/aging': 'Bill-Wise Aging',
  '/areas': 'Area & Route Master',
  '/salesmen': 'Field Agents',
  '/orders': 'Sales Orders',
  '/packing-slips': 'Packing Slips',
  '/credit-notes': 'Credit Notes',
  '/debit-notes': 'Debit Notes',
  '/quotes': 'Quotations & Estimates',
  '/recurring': 'Recurring Bills',
  '/inventory-alerts': 'Stock Alerts',
  '/transfers': 'Godown Transfers',
  '/warehouses': 'Godowns Master',
  '/vendor-bills': 'Vendor Bills',
  '/purchases': 'Purchase Orders',
  '/bom': 'Item Assembly & BOM',
  '/barcodes': 'Barcode Labels',
  '/trial-balance': 'Trial Balance & Balance Sheet',
  '/pdc': 'PDC Cheque Register',
  '/expenses': 'Expenses Register',
  '/assets': 'Fixed Assets',
  '/projects': 'Projects & Costing',
  '/currencies': 'Currencies',
  '/approvals': 'Approvals Queue',
  '/recycle-bin': 'Recycle Bin',
  '/payroll': 'Payroll',
};

interface HeaderProps {
  onOpenSidebar?: () => void;
}

export default function Header({ onOpenSidebar }: HeaderProps) {
  const pathname = normalizeAppPath(usePathname());
  const router = useRouter();
  const { user, profile, isSuperAdmin, isAuthInitialized, isLoading: authLoading, isProfileLoading, signOut } = useAuth();
  const headerRef = useRef<HTMLElement>(null);

  const [isOnline, setIsOnline] = useState(true);
  const [pendingCount, setPendingCount] = useState(0);
  const [masterQueueItems, setMasterQueueItems] = useState<PendingSyncQueueRecord[]>([]);
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncPopoverOpen, setSyncPopoverOpen] = useState(false);
  const [syncToast, setSyncToast] = useState<{
    type: 'info' | 'success' | 'error' | 'warning';
    message: string;
  } | null>(null);
  const [busyQueueId, setBusyQueueId] = useState<string | null>(null);
  const [showHelp, setShowHelp] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);

  const { activeStore, storesList, switchActiveStore } = useTenantConfig();
  const canShowSuperAdminConsole = Boolean(
    isAuthInitialized &&
      !authLoading &&
      !isProfileLoading &&
      isSuperAdmin === true &&
      user?.app_metadata?.is_super_admin === true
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

  // Global F4 navigation to Parties & Ledgers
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
      }
    };
    document.addEventListener('mousedown', handleOutsideClick);

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setUserMenuOpen(false);
        setSyncPopoverOpen(false);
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
      await flushPendingSyncQueue(activeStore?.id || undefined);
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

  return (
    <>
      <header
        ref={headerRef}
        className="w-full max-w-full h-12 min-h-[48px] bg-white text-[#0F172A] border-b border-[#E2E8F0] px-3 lg:px-4 flex items-center justify-between gap-2 sticky top-0 z-30 select-none no-print"
      >
        {/* Left: Mobile Logo / Tablet Menu Button / Active Page Title */}
        <div className="flex items-center gap-2 min-w-0">
          {/* Mobile (<768px): Flat MAS Monogram */}
          <Link href="/" className="md:hidden shrink-0 flex items-center">
            <MasLogo variant="compact" />
          </Link>
          <span className="md:hidden text-[#E2E8F0] shrink-0">|</span>

          {/* Tablet (768-1023px): 44px Drawer Menu Button */}
          <button
            type="button"
            onClick={onOpenSidebar}
            aria-label="Open Navigation Menu"
            className="hidden md:inline-flex lg:hidden min-h-[44px] min-w-[44px] rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] text-[#0F172A] items-center justify-center shrink-0 cursor-pointer transition-colors duration-150"
          >
            <Menu className="w-5 h-5" />
          </button>

          <h1 className="text-[15px] lg:text-[16px] font-semibold text-[#0F172A] truncate">
            {activePageTitle}
          </h1>

          {/* Sync Status Pill & Actionable Recovery Popover */}
          <div className="relative">
            {(() => {
              let pillClass =
                'bg-[#ECFDF5] text-[#047857] border border-emerald-200 hover:bg-emerald-100/70';
              let pillIcon = isSyncing ? (
                <RefreshCw className="w-3 h-3 animate-spin" />
              ) : (
                <CheckCircle2 className="w-3 h-3" />
              );
              let pillLabel = isSyncing ? 'Syncing...' : 'Synced';

              if (masterFailedItems.length > 0) {
                pillClass =
                  'bg-[#FEF2F2] text-[#B91C1C] border border-red-200 hover:bg-red-100/70';
                pillIcon = <AlertTriangle className="w-3 h-3" />;
                pillLabel = `${masterFailedItems.length} Sync Failed`;
              } else if (!isOnline) {
                pillClass =
                  'bg-[#F1F5F9] text-[#475569] border border-[#CBD5E1] hover:bg-slate-200/70';
                pillIcon = <WifiOff className="w-3 h-3" />;
                pillLabel =
                  totalPendingCount > 0 ? `Offline Mode (${totalPendingCount})` : 'Offline Mode';
              } else if (totalPendingCount > 0) {
                pillClass =
                  'bg-[#FFFBEB] text-[#B45309] border border-amber-200 hover:bg-amber-100/70';
                pillIcon = isSyncing ? (
                  <RefreshCw className="w-3 h-3 animate-spin" />
                ) : (
                  <Clock className="w-3 h-3" />
                );
                pillLabel = `${totalPendingCount} Pending Sync`;
              }

              return (
                <button
                  type="button"
                  onClick={() => {
                    setUserMenuOpen(false);
                    setSyncPopoverOpen((prev) => !prev);
                  }}
                  aria-expanded={syncPopoverOpen}
                  title="Cloud sync status & offline queue recovery"
                  className={`hidden sm:inline-flex items-center gap-1.5 px-2.5 h-7 rounded-[6px] text-[11px] font-semibold shrink-0 cursor-pointer transition-colors ${pillClass}`}
                >
                  {pillIcon}
                  <span className="tabular-nums whitespace-nowrap">{pillLabel}</span>
                </button>
              );
            })()}

            {syncPopoverOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute left-0 top-full mt-1.5 w-80 sm:w-96 bg-white border border-[#E2E8F0] rounded-[6px] p-3 z-[120] space-y-2.5 text-[12px]"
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
        </div>

        {/* Right: Company Switcher + Ctrl+K Search + User Avatar Menu */}
        <div className="flex items-center gap-2 shrink-0 relative">
          {/* Company Switcher (Tablet & Desktop) */}
          <div className="hidden md:flex items-center min-w-0">
            <div className="flex items-center gap-1.5 min-h-[44px] lg:min-h-[40px] lg:h-10 rounded-[6px] border border-[#E2E8F0] bg-white px-2.5 max-w-[200px]">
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
            className="min-h-[44px] min-w-[44px] lg:min-h-[40px] lg:h-10 lg:w-auto rounded-[6px] border border-[#E2E8F0] bg-[#F8FAFC] hover:bg-[#F1F5F9] px-0 lg:px-3 text-[#475569] hover:text-[#0F172A] flex items-center justify-center lg:justify-between gap-2 text-[14px] cursor-pointer transition-colors duration-150"
          >
            <Search className="w-4 h-4 text-[#475569] shrink-0" />
            <span className="hidden lg:inline text-[14px] text-[#475569]">Search...</span>
            <kbd className="hidden lg:inline bg-white border border-[#E2E8F0] px-1.5 py-0.5 rounded text-[11px] font-mono font-medium text-[#475569]">
              Ctrl+K
            </kbd>
          </button>

          {/* User Avatar Menu */}
          <div className="relative">
            <button
              type="button"
              onClick={() => setUserMenuOpen((prev) => !prev)}
              aria-expanded={userMenuOpen}
              aria-label="User Account Menu"
              className="min-h-[44px] min-w-[44px] lg:min-h-[40px] lg:h-10 rounded-[6px] border border-[#E2E8F0] bg-white hover:bg-[#F1F5F9] px-2 flex items-center justify-center gap-1.5 cursor-pointer transition-colors duration-150"
            >
              <span className="w-6 h-6 rounded-[6px] bg-[#EFF6FF] text-[#2563EB] font-semibold text-[12px] flex items-center justify-center shrink-0">
                {userInitial}
              </span>
              <span className="hidden sm:inline text-[14px] font-medium text-[#0F172A] max-w-[96px] truncate">
                {userNameLabel}
              </span>
              <ChevronDown className="hidden sm:inline w-3.5 h-3.5 text-[#475569]" />
            </button>

            {userMenuOpen && (
              <div
                onClick={(e) => e.stopPropagation()}
                className="absolute right-0 top-full mt-1.5 w-64 bg-white border border-[#E2E8F0] rounded-[6px] p-2 z-[110] space-y-1.5 text-[14px] animate-in fade-in duration-150 ease-out"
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
                    className="w-full h-10 px-2.5 rounded-[6px] hover:bg-[#F1F5F9] text-[#0F172A] flex items-center gap-2 text-[13px] font-medium"
                  >
                    <ShieldAlert className="w-4 h-4 text-[#2563EB]" />
                    <span>Super-Admin Console</span>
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
