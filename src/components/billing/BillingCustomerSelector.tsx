'use client';

import React, { useState, useEffect, useMemo, useRef, useCallback, useDeferredValue } from 'react';
import { useRouter } from 'next/navigation';
import {
  Search,
  X,
  List as ListIcon,
  LayoutGrid,
  Users,
  Plus,
  ShieldAlert,
  Lock,
  CheckCircle2,
  MapPin,
  KeyRound,
  Settings,
} from 'lucide-react';
import { CustomerOverlayRecord } from '@/components/modals/AlphabeticalOverlayModal';
import PartyLogoAvatar from '@/components/customers/PartyLogoAvatar';
import MobileAlphabetScrubber from '@/components/billing/MobileAlphabetScrubber';
import { formatINR } from '@/lib/money';
import { useStaffRole } from '@/context/StaffRoleContext';
import { useTypeAheadJump } from '@/hooks/useTypeAheadJump';
import { filterCustomerRecords } from '@/components/CustomerPicker';
import { computeCenteredOverlayWindow } from '@/lib/catalog-filter';

const CUSTOMER_WINDOW_SIZE = 60;

export type CustomerViewMode = 'LIST' | 'TILES';

export const CUSTOMER_VIEW_STORAGE_KEY = 'mas_customer_view_mode';

const ALPHABET = ['#', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'J', 'K', 'L', 'M', 'N', 'O', 'P', 'Q', 'R', 'S', 'T', 'U', 'V', 'W', 'X', 'Y', 'Z'];

function getLetterKey(str: string): string {
  const clean = (str || '').trim();
  if (!clean) return '#';
  const first = clean[0].toUpperCase();
  return first >= 'A' && first <= 'Z' ? first : '#';
}

function getCreditUtilizationPct(balPaise: number, limitPaise?: number): number {
  if (!limitPaise || limitPaise <= 0 || balPaise <= 0) return 0;
  return Math.min(100, Math.round((balPaise / limitPaise) * 100));
}

function isPartyLocked(cust: CustomerOverlayRecord): boolean {
  const overdueDays = cust.overdue_days || 0;
  const limitDays = cust.credit_limit_days || 0;
  const overDays = limitDays > 0 && overdueDays > limitDays && cust.current_balance_paise > 0;
  const overLimit = (cust.credit_limit_paise || 0) > 0 && cust.current_balance_paise > (cust.credit_limit_paise || 0);
  return Boolean(cust.is_blacklisted || cust.credit_hold || overDays || overLimit);
}

interface CustomerRowProps {
  customer: CustomerOverlayRecord;
  isActive: boolean;
  onSelect: (cust: CustomerOverlayRecord) => void;
  onHover: () => void;
}

const CustomerListRow = React.memo(function CustomerListRow({
  customer,
  isActive,
  onSelect,
  onHover,
}: CustomerRowProps) {
  const locked = isPartyLocked(customer);
  const bal = customer.current_balance_paise || 0;
  const areaLabel = [customer.district_name, customer.area_name].filter(Boolean).join(' — ');

  return (
    <button
      type="button"
      onClick={() => onSelect(customer)}
      onMouseEnter={onHover}
      className={`w-full h-12 px-4 flex items-center justify-between gap-3 border-b border-[#E2E8F0] text-left cursor-pointer select-none ${
        isActive
          ? 'bg-[#EFF6FF] ring-2 ring-inset ring-[#2563EB] text-[#0F172A]'
          : 'bg-white hover:bg-slate-50 text-[#0F172A]'
      }`}
    >
      <div className="flex items-center gap-3 min-w-0 flex-1">
        <PartyLogoAvatar
          name={customer.trade_name || customer.name}
          logoUrl={customer.logo_url}
          sizePx={28}
        />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 min-w-0">
            <span className="font-bold text-sm text-[#0F172A] truncate">{customer.name}</span>
            {customer.code && (
              <span className="text-[11px] font-mono font-semibold text-slate-500 shrink-0">
                #{customer.code}
              </span>
            )}
            {customer.has_recovery_priority && (
              <span className="bg-[#FEF2F2] text-[#DC2626] border border-red-200 text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0">
                RECOVERY
              </span>
            )}
          </div>
        </div>
      </div>

      <div className="hidden md:flex items-center text-xs text-slate-600 w-56 truncate shrink-0">
        {areaLabel ? (
          <span className="inline-flex items-center gap-1 truncate">
            <MapPin className="w-3 h-3 text-slate-400 shrink-0" />
            <span className="truncate">{areaLabel}</span>
          </span>
        ) : (
          <span className="text-slate-400">—</span>
        )}
      </div>

      <div className="w-36 text-right font-mono text-sm font-bold tabular-nums shrink-0">
        <span className={bal > 0 ? 'text-[#0F172A]' : bal < 0 ? 'text-[#059669]' : 'text-slate-500'}>
          {formatINR(Math.abs(bal))}
        </span>{' '}
        <span className="text-[11px] font-semibold text-slate-500">{bal < 0 ? 'Cr' : 'Dr'}</span>
      </div>

      <div className="w-24 flex justify-end shrink-0">
        {customer.is_blacklisted ? (
          <span className="bg-[#FEF2F2] text-[#B91C1C] border border-red-200 px-2.5 py-0.5 rounded-full text-[12px] font-semibold">
            LOCKED
          </span>
        ) : locked ? (
          <span className="bg-[#FFFBEB] text-[#B45309] border border-amber-200 px-2.5 py-0.5 rounded-full text-[12px] font-semibold">
            LOCKED
          </span>
        ) : (
          <span className="bg-[#ECFDF5] text-[#047857] border border-emerald-200 px-2.5 py-0.5 rounded-full text-[12px] font-semibold">
            OK
          </span>
        )}
      </div>
    </button>
  );
});

const CustomerTileCard = React.memo(function CustomerTileCard({
  customer,
  isActive,
  onSelect,
  onHover,
}: CustomerRowProps) {
  const locked = isPartyLocked(customer);
  const bal = customer.current_balance_paise || 0;
  const utilPct = getCreditUtilizationPct(bal, customer.credit_limit_paise);
  const areaLabel = [customer.district_name, customer.area_name].filter(Boolean).join(' — ');
  const barColor =
    locked || utilPct >= 90
      ? 'bg-[#DC2626]'
      : utilPct >= 65
      ? 'bg-[#D97706]'
      : 'bg-[#059669]';

  return (
    <button
      type="button"
      onClick={() => onSelect(customer)}
      onMouseEnter={onHover}
      className={`p-4 rounded-xl border text-left cursor-pointer select-none flex flex-col justify-between gap-3 ${
        isActive
          ? 'bg-[#EFF6FF] border-[#2563EB] ring-2 ring-[#2563EB]/40'
          : 'bg-white border-[#E2E8F0] hover:border-slate-300 hover:bg-slate-50/70'
      }`}
    >
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex items-start gap-3 min-w-0">
          <PartyLogoAvatar
            name={customer.trade_name || customer.name}
            logoUrl={customer.logo_url}
            sizePx={44}
          />
          <div className="min-w-0">
            <div className="font-bold text-sm text-[#0F172A] truncate">
              {customer.trade_name || customer.name}
            </div>
            {customer.trade_name && customer.trade_name !== customer.name && (
              <div className="text-[11px] text-slate-500 truncate">{customer.name}</div>
            )}
            <div className="text-xs text-slate-600 truncate mt-0.5">
              {customer.owner_name || customer.phone || 'Contact not set'}
            </div>
          </div>
        </div>

        <span
          className={`px-2.5 py-0.5 rounded-full text-[12px] font-semibold shrink-0 ${
            customer.is_blacklisted
              ? 'bg-[#FEF2F2] text-[#B91C1C] border border-red-200'
              : locked
              ? 'bg-[#FFFBEB] text-[#B45309] border border-amber-200'
              : 'bg-[#ECFDF5] text-[#047857] border border-emerald-200'
          }`}
        >
          {locked ? 'LOCKED' : 'OK'}
        </span>
      </div>

      <div className="flex items-center justify-between gap-2 text-[11px]">
        <span className="bg-slate-100 text-[#334155] border border-[#E2E8F0] px-2 py-0.5 rounded font-medium truncate max-w-[60%]">
          {areaLabel || 'General Route'}
        </span>
        <span className="font-mono font-bold text-sm tabular-nums text-[#0F172A] shrink-0">
          {formatINR(Math.abs(bal))}{' '}
          <span className="text-[10px] text-slate-500">{bal < 0 ? 'Cr' : 'Dr'}</span>
        </span>
      </div>

      <div className="space-y-1">
        <div className="flex justify-between text-[10px] font-semibold text-slate-500 tabular-nums">
          <span>Credit Limit Usage</span>
          <span>
            {(customer.credit_limit_paise || 0) > 0
              ? `${utilPct}% of ${formatINR(customer.credit_limit_paise || 0)}`
              : 'No Limit'}
          </span>
        </div>
        <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
          <div
            className={`h-full rounded-full ${barColor}`}
            style={{ width: `${(customer.credit_limit_paise || 0) > 0 ? utilPct : 0}%` }}
          />
        </div>
      </div>
    </button>
  );
});

export interface BillingCustomerSelectorProps {
  isOpen: boolean;
  customers: CustomerOverlayRecord[];
  initialQuery?: string;
  activeVoucherType?: 'PAKKA_GST' | 'KACCHA_ESTIMATE';
  onSelectCustomer: (customer: CustomerOverlayRecord) => void;
  onCreateNew?: () => void;
  onClose: () => void;
}

export default function BillingCustomerSelector({
  isOpen,
  customers,
  initialQuery = '',
  activeVoucherType = 'KACCHA_ESTIMATE',
  onSelectCustomer,
  onCreateNew,
  onClose,
}: BillingCustomerSelectorProps) {
  const router = useRouter();
  const { hasPermission, verifyApprovalPin, getApprovalPinStatus } = useStaffRole();
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listContainerRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef<Array<HTMLDivElement | null>>([]);
  const [pinConfigured, setPinConfigured] = useState<boolean | null>(null);
  const [windowStart, setWindowStart] = useState(0);
  const [visibleCount, setVisibleCount] = useState(CUSTOMER_WINDOW_SIZE);

  const [viewMode, setViewMode] = useState<CustomerViewMode>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem(CUSTOMER_VIEW_STORAGE_KEY);
      if (saved === 'LIST' || saved === 'TILES') return saved;
    }
    return 'LIST';
  });

  const [filterQuery, setFilterQuery] = useState(initialQuery);
  const deferredQuery = useDeferredValue(filterQuery);
  const [activeIndex, setActiveIndex] = useState(0);
  const [gridCols, setGridCols] = useState(3);
  const [jumpLetter, setJumpLetter] = useState<string | null>(null);

  // Overdue / Credit Lock Override State
  const [lockError, setLockError] = useState<{
    customer: CustomerOverlayRecord;
    reason: string;
  } | null>(null);
  const [showPinOverride, setShowPinOverride] = useState(false);
  const [adminPin, setAdminPin] = useState('');
  const [pinError, setPinError] = useState<string | null>(null);

  const toggleViewMode = useCallback(() => {
    setViewMode((prev) => {
      const next: CustomerViewMode = prev === 'LIST' ? 'TILES' : 'LIST';
      if (typeof window !== 'undefined') {
        localStorage.setItem(CUSTOMER_VIEW_STORAGE_KEY, next);
      }
      return next;
    });
  }, []);

  // Measure grid column count dynamically in TILES mode
  useEffect(() => {
    const updateCols = () => {
      if (viewMode === 'LIST') {
        setGridCols(1);
        return;
      }
      const w = window.innerWidth;
      if (w >= 1024) setGridCols(3);
      else if (w >= 768) setGridCols(2);
      else setGridCols(1);
    };
    updateCols();
    window.addEventListener('resize', updateCols);
    return () => window.removeEventListener('resize', updateCols);
  }, [viewMode]);

  useEffect(() => {
    if (isOpen) {
      if (typeof window !== 'undefined') {
        const savedMode = localStorage.getItem(CUSTOMER_VIEW_STORAGE_KEY);
        if (savedMode === 'LIST' || savedMode === 'TILES') {
          setViewMode(savedMode);
        }
      }
      setFilterQuery(initialQuery === 'Counter Cash Customer' ? '' : initialQuery);
      setActiveIndex(0);
      setJumpLetter(null);
      setLockError(null);
      setShowPinOverride(false);
      setPinError(null);
      setAdminPin('');
      setTimeout(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      }, 20);
    }
  }, [isOpen, initialQuery]);

  // Strict A -> Z sorted + multi-word filtered list across Name, Area, and Phone
  const displayedList = useMemo(() => {
    const sorted = [...customers].sort((a, b) =>
      a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })
    );
    return filterCustomerRecords(sorted, deferredQuery);
  }, [customers, deferredQuery]);

  const typeAhead = useTypeAheadJump({
    items: displayedList,
    activeIndex,
    timeoutMs: 1800,
    enabled: isOpen && !showPinOverride && !lockError,
    getPrimaryLabel: (c) => c.name || '',
    getSecondaryText: (c) =>
      [c.area_name, c.district_name, c.phone, c.code, c.trade_name].filter(Boolean).join(' '),
    onJump: (jumpIdx) => {
      const win = computeCenteredOverlayWindow(displayedList.length, jumpIdx, CUSTOMER_WINDOW_SIZE);
      setWindowStart(win.start);
      setVisibleCount(win.end);
      setActiveIndex(jumpIdx);
    },
  });

  useEffect(() => {
    if (!isOpen || displayedList.length === 0) return;
    if (activeIndex < windowStart || activeIndex >= visibleCount) {
      const win = computeCenteredOverlayWindow(displayedList.length, activeIndex, CUSTOMER_WINDOW_SIZE);
      setWindowStart(win.start);
      setVisibleCount(win.end);
    }
  }, [activeIndex, windowStart, visibleCount, displayedList.length, isOpen]);

  // Precompute A-Z jump positions
  const letterIndexMap = useMemo(() => {
    const map: Record<string, number> = {};
    displayedList.forEach((c, idx) => {
      const k = getLetterKey(c.name);
      if (map[k] === undefined) map[k] = idx;
    });
    return map;
  }, [displayedList]);

  useEffect(() => {
    if (activeIndex >= displayedList.length && displayedList.length > 0) {
      setActiveIndex(displayedList.length - 1);
    }
  }, [displayedList.length, activeIndex]);

  useEffect(() => {
    if (!isOpen) return;
    const node = itemRefs.current[activeIndex];
    if (node && typeof node.scrollIntoView === 'function') {
      node.scrollIntoView({ block: 'nearest' });
    }
  }, [activeIndex, isOpen, viewMode]);

  const handleConfirmSelection = useCallback(
    (cust: CustomerOverlayRecord) => {
      if (cust.is_blacklisted) {
        setLockError({
          customer: cust,
          reason: `Account BLACKLISTED${cust.blacklist_reason ? ` (${cust.blacklist_reason})` : ''}.`,
        });
        return;
      }

      const overdueDays = cust.overdue_days || 0;
      const limitDays = cust.credit_limit_days || 0;
      const isOverdue = limitDays > 0 && overdueDays > limitDays && cust.current_balance_paise > 0;
      const isOverLimit =
        (cust.credit_limit_paise || 0) > 0 &&
        cust.current_balance_paise > (cust.credit_limit_paise || 0);

      if (cust.credit_hold || isOverdue || isOverLimit) {
        const msg = cust.credit_hold
          ? `Credit Hold active${cust.credit_hold_reason ? ` (${cust.credit_hold_reason})` : ''}.`
          : isOverdue
          ? `Overdue by ${overdueDays} days (limit ${limitDays} days).`
          : `Balance exceeds credit limit (${formatINR(cust.credit_limit_paise || 0)}).`;
        setLockError({ customer: cust, reason: msg });
        return;
      }

      onSelectCustomer(cust);
    },
    [onSelectCustomer]
  );

  const handleExecutePinOverride = useCallback(async () => {
    if (!lockError) return;
    if (hasPermission('can_override_credit_lock')) {
      setLockError(null);
      setShowPinOverride(false);
      onSelectCustomer(lockError.customer);
      return;
    }
    const res = await verifyApprovalPin(adminPin, 'CREDIT_LOCK_OVERRIDE', lockError.customer.id);
    if (!res.success) {
      setPinError(res.message || 'Incorrect Manager Approval PIN.');
      return;
    }
    setLockError(null);
    setShowPinOverride(false);
    setPinError(null);
    setAdminPin('');
    onSelectCustomer(lockError.customer);
  }, [lockError, hasPermission, verifyApprovalPin, adminPin, onSelectCustomer]);

  const jumpToLetter = useCallback(
    (letter: string) => {
      setFilterQuery('');
      setJumpLetter(letter);
      const target = letterIndexMap[letter];
      if (target !== undefined) {
        setActiveIndex(target);
      }
    },
    [letterIndexMap]
  );

  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      // Alt+V toggles List <-> Tiles live even when typing
      if (e.altKey && (e.key === 'v' || e.key === 'V')) {
        e.preventDefault();
        e.stopPropagation();
        toggleViewMode();
        return;
      }

      if (e.altKey && (e.key === 'c' || e.key === 'C')) {
        e.preventDefault();
        e.stopPropagation();
        onCreateNew?.();
        return;
      }

      if (showPinOverride) {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          setShowPinOverride(false);
          setPinError(null);
          setAdminPin('');
        } else if (e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          handleExecutePinOverride();
        }
        return;
      }

      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        if (lockError) {
          setLockError(null);
          return;
        }
        if (typeAhead.buffer.length > 0) {
          typeAhead.clearBuffer();
          return;
        }
        if (filterQuery.length > 0) {
          setFilterQuery('');
          return;
        }
        onClose();
        return;
      }

      if (e.key === 'F10' && lockError) {
        e.preventDefault();
        e.stopPropagation();
        setShowPinOverride(true);
        return;
      }

      const stepCols = viewMode === 'TILES' ? gridCols : 1;

      if (e.key === 'ArrowDown') {
        e.preventDefault();
        e.stopPropagation();
        if (document.activeElement === searchInputRef.current) {
          searchInputRef.current?.blur();
          listContainerRef.current?.focus();
          setActiveIndex(0);
          return;
        }
        setActiveIndex((prev) => Math.min(displayedList.length - 1, prev + stepCols));
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex((prev) => Math.max(0, prev - stepCols));
        return;
      }
      if (e.key === 'ArrowRight' && viewMode === 'TILES') {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex((prev) => Math.min(displayedList.length - 1, prev + 1));
        return;
      }
      if (e.key === 'ArrowLeft' && viewMode === 'TILES') {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex((prev) => Math.max(0, prev - 1));
        return;
      }
      if (e.key === 'Home') {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex(0);
        return;
      }
      if (e.key === 'End') {
        e.preventDefault();
        e.stopPropagation();
        setActiveIndex(Math.max(0, displayedList.length - 1));
        return;
      }
      if (e.key === 'Enter') {
        if (document.activeElement?.getAttribute('data-selector-action') === 'create-new') return;
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        if (displayedList[activeIndex]) {
          handleConfirmSelection(displayedList[activeIndex]);
        }
        return;
      }

      // Type-ahead jump when search box is NOT focused (1800ms auto-reset)
      if (document.activeElement !== searchInputRef.current) {
        if (e.key === 'Backspace' && typeAhead.buffer.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          typeAhead.popBufferChar();
          return;
        }
        if (e.key === '/') {
          e.preventDefault();
          e.stopPropagation();
          typeAhead.clearBuffer();
          searchInputRef.current?.focus();
          return;
        }
        typeAhead.handleTypeAheadKeyDown(e);
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [
    isOpen,
    viewMode,
    gridCols,
    displayedList,
    activeIndex,
    filterQuery,
    lockError,
    showPinOverride,
    toggleViewMode,
    onCreateNew,
    onClose,
    handleConfirmSelection,
    handleExecutePinOverride,
    typeAhead,
  ]);

  const activeLetterDisplay = useMemo(() => {
    if (jumpLetter) return jumpLetter;
    const active = displayedList[activeIndex];
    return active ? getLetterKey(active.name) : '#';
  }, [jumpLetter, displayedList, activeIndex]);

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-50 mas-overlay-scrim flex items-center justify-center p-2 sm:p-4 lg:p-6 animate-in fade-in duration-150 ease-out">
      <div className="w-full max-w-6xl h-[90vh] sm:h-[86vh] bg-white border border-[#E2E8F0] rounded-xl shadow-2xl flex flex-col overflow-hidden">
        {/* Header Bar */}
        <div className="bg-[#0F172A] text-white px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <div className="bg-[#1E40AF] p-2 rounded-lg shrink-0">
              <Users className="w-5 h-5 text-white" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <h2 className="font-bold text-base tracking-tight">Select Billing Customer / Party</h2>
                <span
                  className={`text-[11px] font-bold uppercase px-2.5 py-0.5 rounded-full ${
                    activeVoucherType === 'PAKKA_GST'
                      ? 'bg-[#1E40AF] text-white'
                      : 'bg-slate-800 text-indigo-200 border border-indigo-400'
                  }`}
                >
                  {activeVoucherType === 'PAKKA_GST' ? 'TAX INVOICE - GST' : 'ESTIMATE MEMO - NON-GST'}
                </span>
              </div>
              <p className="text-[12px] text-slate-400">
                {displayedList.length} accounts A &rarr; Z &bull; Arrow keys highlight, Enter selects
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {/* Active Letter Indicator Badge */}
            <div
              title="Current Active Alphabet Group"
              className="min-h-[44px] lg:min-h-[36px] px-2.5 rounded-lg bg-slate-800 border border-slate-700 flex items-center gap-1.5 text-xs font-mono font-bold text-blue-300"
            >
              <span className="text-[10px] font-sans uppercase text-slate-400">Group</span>
              <span className="bg-[#1E40AF] text-white px-2 py-0.5 rounded">{activeLetterDisplay}</span>
            </div>

            {/* List / Tiles Mode Toggle + Alt+V */}
            <div
              className="inline-flex items-center bg-slate-800 border border-slate-700 rounded-lg p-0.5"
              role="group"
              aria-label="Customer View Mode"
            >
              <button
                type="button"
                onClick={() => {
                  setViewMode('LIST');
                  if (typeof window !== 'undefined') localStorage.setItem(CUSTOMER_VIEW_STORAGE_KEY, 'LIST');
                }}
                className={`min-h-[40px] lg:min-h-[32px] px-2.5 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors duration-150 ${
                  viewMode === 'LIST'
                    ? 'bg-[#1E40AF] text-white'
                    : 'text-slate-300 hover:text-white'
                }`}
                title="List View (Alt+V)"
              >
                <ListIcon className="w-3.5 h-3.5" />
                <span>List</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  setViewMode('TILES');
                  if (typeof window !== 'undefined') localStorage.setItem(CUSTOMER_VIEW_STORAGE_KEY, 'TILES');
                }}
                className={`min-h-[40px] lg:min-h-[32px] px-2.5 py-1.5 rounded-md text-xs font-semibold flex items-center gap-1.5 cursor-pointer transition-colors duration-150 ${
                  viewMode === 'TILES'
                    ? 'bg-[#1E40AF] text-white'
                    : 'text-slate-300 hover:text-white'
                }`}
                title="Tiles View (Alt+V)"
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>Tiles</span>
              </button>
            </div>
            <kbd className="hidden lg:inline-block bg-slate-800 border border-slate-700 text-blue-300 px-1.5 py-1 rounded text-[10px] font-mono font-semibold">
              Alt+V
            </kbd>

            {onCreateNew && (
              <button
                type="button"
                data-selector-action="create-new"
                onClick={onCreateNew}
                className="min-h-[44px] lg:min-h-[36px] px-3 py-1.5 bg-[#047857] hover:bg-emerald-800 text-white rounded-lg text-xs font-bold flex items-center gap-1 cursor-pointer transition-colors duration-150"
                title="Quick Create New Party (Alt+C)"
              >
                <Plus className="w-3.5 h-3.5" />
                <span>+ Create New (Alt+C)</span>
              </button>
            )}

            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] min-w-[44px] lg:min-h-[36px] lg:min-w-[36px] flex items-center justify-center text-slate-400 hover:text-white rounded-lg hover:bg-slate-800 cursor-pointer"
              title="Close (Esc)"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Search + Desktop/Tablet Horizontal A-Z Instant Letter Jump Strip */}
        <div className="bg-[#F8FAFC] border-b border-[#E2E8F0] px-4 sm:px-5 py-3 space-y-2.5 shrink-0">
          <div className="relative">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-3.5" />
            <input
              ref={searchInputRef}
              type="text"
              value={filterQuery}
              onChange={(e) => {
                setFilterQuery(e.target.value);
                setActiveIndex(0);
                setJumpLetter(null);
              }}
              placeholder="Search by customer name, A/C code, area, district, or phone..."
              className="w-full h-[48px] lg:h-[46px] pl-10 pr-24 bg-white border border-slate-300 rounded-lg text-[16px] font-medium text-[#0F172A] mas-focus-ring"
            />
            {filterQuery && (
              <button
                type="button"
                onClick={() => {
                  setFilterQuery('');
                  setActiveIndex(0);
                  searchInputRef.current?.focus();
                }}
                className="absolute right-2.5 top-1.5 min-h-[36px] text-xs font-semibold text-slate-600 hover:text-slate-900 px-2.5 py-1 bg-slate-100 rounded-md cursor-pointer"
              >
                Clear
              </button>
            )}
          </div>

          {/* Desktop & Tablet (>=768px): Horizontal A-Z Letter Jump Bar */}
          <div className="hidden md:flex items-center gap-1 flex-wrap">
            <span className="text-[12px] font-semibold text-[#475569] mr-1">Jump A–Z:</span>
            {ALPHABET.map((letter) => {
              const hasEntries = letterIndexMap[letter] !== undefined;
              const isJumpActive = activeLetterDisplay === letter;
              return (
                <button
                  key={letter}
                  type="button"
                  disabled={!hasEntries}
                  onClick={() => jumpToLetter(letter)}
                  className={`min-h-[32px] min-w-[28px] px-1.5 rounded text-[12px] font-mono font-bold flex items-center justify-center cursor-pointer transition-colors duration-150 ${
                    isJumpActive
                      ? 'bg-[#1E40AF] text-white'
                      : hasEntries
                      ? 'bg-white border border-[#E2E8F0] text-[#334155] hover:bg-[#EFF6FF] hover:border-[#2563EB]'
                      : 'text-slate-300 cursor-not-allowed'
                  }`}
                >
                  {letter}
                </button>
              );
            })}
          </div>
        </div>

        {/* Credit Lock / Blacklist Override Banner */}
        {lockError && (
          <div className="bg-[#FEF2F2] border-b border-red-200 px-5 py-3 flex flex-wrap items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2 text-xs font-bold text-[#DC2626]">
              <ShieldAlert className="w-4 h-4 shrink-0" />
              <span>
                {lockError.customer.name}: {lockError.reason}
              </span>
            </div>
            <div className="flex items-center gap-2">
              {!lockError.customer.is_blacklisted && (
                <button
                  type="button"
                  onClick={async () => {
                    setShowPinOverride(true);
                    try {
                      const status = await getApprovalPinStatus();
                      setPinConfigured(status.is_pin_configured);
                    } catch {
                      setPinConfigured(null);
                    }
                  }}
                  className="px-3 py-1 bg-[#DC2626] hover:bg-red-700 text-white rounded text-xs font-bold flex items-center gap-1 cursor-pointer"
                >
                  <KeyRound className="w-3.5 h-3.5" />
                  <span>Manager PIN Override (F10)</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setLockError(null)}
                className="px-2.5 py-1 border border-red-300 text-[#DC2626] rounded text-xs font-semibold bg-white cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          </div>
        )}

        {/* Inline PIN Override Box (with is_pin_configured pre-check) */}
        {showPinOverride && lockError && (
          <div className="bg-[#FFFBEB] border-b border-amber-200 px-5 py-3 flex flex-wrap items-center justify-between gap-3 shrink-0">
            {pinConfigured === false ? (
              <>
                <div className="flex items-center gap-2 text-xs font-semibold text-[#B45309]">
                  <ShieldAlert className="w-4 h-4 shrink-0" />
                  <span>Approval PIN is not configured yet for this organization.</span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      onClose();
                      router.push('/admin#pin');
                    }}
                    className="px-3 py-1.5 bg-[#2563EB] hover:bg-[#1D4ED8] text-white rounded-[6px] text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    <Settings className="w-3.5 h-3.5" />
                    <span>Settings &rarr; Security &amp; Approval PINs</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowPinOverride(false)}
                    className="px-2.5 py-1.5 bg-white border border-amber-300 text-[#475569] rounded-[6px] text-xs font-semibold cursor-pointer"
                  >
                    Cancel
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="flex items-center gap-2 text-xs font-bold text-[#D97706]">
                  <Lock className="w-4 h-4" />
                  <span>Enter Owner Approval PIN to override lock for {lockError.customer.name}:</span>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="password"
                    value={adminPin}
                    onChange={(e) => {
                      setAdminPin(e.target.value);
                      setPinError(null);
                    }}
                    placeholder="Approval PIN"
                    autoFocus
                    className="px-3 py-1.5 bg-white border border-amber-300 rounded text-xs font-mono w-32"
                  />
                  <button
                    type="button"
                    onClick={handleExecutePinOverride}
                    className="px-3 py-1.5 bg-[#D97706] text-white rounded text-xs font-bold cursor-pointer"
                  >
                    Authorize &amp; Select
                  </button>
                  {pinError && <span className="text-xs font-bold text-[#DC2626]">{pinError}</span>}
                </div>
              </>
            )}
          </div>
        )}

        {/* Main Content: List View OR 3/2/1-Col Tiles View + Mobile Vertical A-Z Scrubber */}
        <div className="flex-1 overflow-hidden relative bg-white flex">
          <div
            ref={listContainerRef}
            tabIndex={-1}
            onScroll={(e) => {
              const el = e.currentTarget;
              if (visibleCount >= displayedList.length) return;
              if (el.scrollHeight - el.scrollTop - el.clientHeight < 220) {
                setVisibleCount((prev) => Math.min(displayedList.length, prev + CUSTOMER_WINDOW_SIZE));
              }
            }}
            className="flex-1 overflow-y-auto pr-9 md:pr-0 outline-none relative"
          >
          {typeAhead.buffer.length > 0 && (
            <div className="sticky top-2 z-20 flex justify-end px-4 pointer-events-none">
              <div className="pointer-events-auto inline-flex items-center gap-2 px-3 py-1 rounded-full bg-[#FFF7ED] border border-[#FDBA74] text-[#9A3412] text-xs font-semibold shadow-sm">
                <span>Jumping: &ldquo;{typeAhead.buffer}&rdquo;</span>
                <button
                  type="button"
                  onClick={() => {
                    typeAhead.clearBuffer();
                    listContainerRef.current?.focus();
                  }}
                  className="w-4 h-4 rounded-full bg-[#FED7AA] hover:bg-[#FDBA74] text-[#9A3412] inline-flex items-center justify-center font-bold cursor-pointer leading-none"
                  aria-label="Clear jump"
                >
                  &times;
                </button>
              </div>
            </div>
          )}
          {displayedList.length === 0 ? (
            <div className="py-20 text-center space-y-2 text-slate-500">
              <Users className="w-10 h-10 text-slate-300 mx-auto" />
              <p className="text-sm font-semibold text-slate-700">
                No customers match &ldquo;{filterQuery}&rdquo;
              </p>
              {onCreateNew && (
                <button
                  type="button"
                  onClick={onCreateNew}
                  className="inline-flex items-center gap-1 px-4 py-2 min-h-[44px] bg-[#1E40AF] hover:bg-[#1D4ED8] text-white rounded-lg text-xs font-bold cursor-pointer"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>+ Create New (Alt+C)</span>
                </button>
              )}
            </div>
          ) : viewMode === 'LIST' ? (
            <div>
              {/* Sticky List Header */}
              <div className="sticky top-0 z-10 bg-slate-100 border-b border-[#E2E8F0] px-4 py-2 flex items-center justify-between gap-3 text-[12px] font-semibold text-[#475569]">
                <div className="flex-1">Customer / Party Name</div>
                <div className="hidden md:block w-56">Route (Main Area — Area)</div>
                <div className="w-36 text-right tabular-nums">Balance (Dr/Cr)</div>
                <div className="w-24 text-right">Status</div>
              </div>
              {displayedList
                .slice(
                  filterQuery.trim() ? 0 : windowStart,
                  Math.max((filterQuery.trim() ? 0 : windowStart) + CUSTOMER_WINDOW_SIZE, visibleCount)
                )
                .map((cust, sliceIdx) => {
                const idx = (filterQuery.trim() ? 0 : windowStart) + sliceIdx;
                return (
                <div
                  key={cust.id}
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                >
                  <CustomerListRow
                    customer={cust}
                    isActive={idx === activeIndex}
                    onSelect={handleConfirmSelection}
                    onHover={() => setActiveIndex(idx)}
                  />
                </div>
                );
              })}
            </div>
          ) : (
            <div className="p-4 sm:p-5 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4 bg-[#F8FAFC] min-h-full content-start">
              {displayedList
                .slice(
                  filterQuery.trim() ? 0 : windowStart,
                  Math.max((filterQuery.trim() ? 0 : windowStart) + CUSTOMER_WINDOW_SIZE, visibleCount)
                )
                .map((cust, sliceIdx) => {
                const idx = (filterQuery.trim() ? 0 : windowStart) + sliceIdx;
                return (
                <div
                  key={cust.id}
                  ref={(el) => {
                    itemRefs.current[idx] = el;
                  }}
                >
                  <CustomerTileCard
                    customer={cust}
                    isActive={idx === activeIndex}
                    onSelect={handleConfirmSelection}
                    onHover={() => setActiveIndex(idx)}
                  />
                </div>
                );
              })}
            </div>
          )}
          </div>

          {/* Mobile (<768px): Right-edge thumb-scrubbing A-Z rail */}
          <MobileAlphabetScrubber
            letters={ALPHABET}
            activeLetter={activeLetterDisplay}
            availableMap={letterIndexMap}
            onSelectLetter={jumpToLetter}
          />
        </div>

        {/* Modal Footer */}
        <div className="bg-[#F8FAFC] border-t border-[#E2E8F0] px-5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 shrink-0">
          <div className="flex items-center gap-4">
            <span className="inline-flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5 text-[#059669]" />
              <strong>Enter</strong> Select &amp; Jump to Item Entry
            </span>
            <span>
              <strong>↑ ↓ ← →</strong> Navigate &bull; <strong>Alt+V</strong> Toggle List/Tiles &bull;{' '}
              <strong>Esc</strong> Close
            </span>
          </div>
          <span className="font-mono text-[11px] text-slate-500">
            Showing {displayedList.length} A&rarr;Z
          </span>
        </div>
      </div>
    </div>
  );
}
