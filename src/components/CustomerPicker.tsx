'use client';

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Search, X, Check, ChevronDown, Users } from 'lucide-react';
import { useTypeAheadJump } from '@/hooks/useTypeAheadJump';
import { computeCenteredOverlayWindow } from '@/lib/catalog-filter';
import { compareNatural } from '@/lib/natural-sort';

export interface CustomerPickerOption {
  id: string;
  name: string;
  area_name?: string | null;
  district_name?: string | null;
  phone?: string | null;
  whatsapp_no?: string | null;
  is_system_cash?: boolean;
  current_balance_paise?: number;
}

const WINDOW_BATCH_SIZE = 60;

/**
 * Pure multi-word matcher across Customer Name, Area, and Phone numbers.
 * Matches all space-separated tokens in any order from character 1.
 */
export function filterCustomerRecords<T extends CustomerPickerOption>(
  customers: readonly T[],
  query: string
): T[] {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [...customers];
  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [...customers];
  return customers.filter((c) => {
    const hay = [
      c.name,
      c.area_name,
      c.district_name,
      c.phone,
      c.whatsapp_no,
    ]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return tokens.every((tok) => hay.includes(tok));
  });
}

export interface CustomerPickerProps {
  customers: CustomerPickerOption[];
  selectedIds: string[];
  onChangeSelectedIds: (nextIds: string[]) => void;
  placeholder?: string;
  buttonRef?: React.RefObject<HTMLButtonElement>;
  onAdvanceFocus?: () => void;
  className?: string;
}

/**
 * Shared ultra-fast type-ahead Customer Selector (multi-select with compact chips + portal dropdown).
 * - Focus INSIDE <input>: live multi-word filter across Name, Area, Phone; ArrowDown -> list; Enter -> toggle.
 * - Focus ON list container: useTypeAheadJump (1800ms auto-reset, Jumping pill, centered windowing).
 * - Dropdown renders via createPortal (fixed z-50) so overflow-hidden shells never slice it off.
 */
export function CustomerPicker({
  customers,
  selectedIds,
  onChangeSelectedIds,
  placeholder = 'All Customers (incl. CASH)',
  buttonRef: externalButtonRef,
  onAdvanceFocus,
  className = '',
}: CustomerPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);
  const [windowStart, setWindowStart] = useState(0);
  const [visibleCount, setVisibleCount] = useState(WINDOW_BATCH_SIZE);
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 340,
  });

  const internalBtnRef = useRef<HTMLButtonElement>(null);
  const btnRef = externalButtonRef || internalBtnRef;
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listContainerRef = useRef<HTMLDivElement>(null);
  const portalRef = useRef<HTMLDivElement>(null);

  const sortedCustomers = useMemo(() => {
    return [...customers].sort((a, b) => {
      const aCash = Boolean(a.is_system_cash || String(a.name || '').trim().toUpperCase() === 'CASH');
      const bCash = Boolean(b.is_system_cash || String(b.name || '').trim().toUpperCase() === 'CASH');
      if (aCash && !bCash) return -1;
      if (!aCash && bCash) return 1;
      return compareNatural(a.name || '', b.name || '');
    });
  }, [customers]);

  const filteredCustomers = useMemo(
    () => filterCustomerRecords(sortedCustomers, query),
    [sortedCustomers, query]
  );

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);
  const selectedObjects = useMemo(
    () => sortedCustomers.filter((c) => selectedSet.has(c.id)),
    [sortedCustomers, selectedSet]
  );

  const typeAhead = useTypeAheadJump({
    items: filteredCustomers,
    activeIndex,
    timeoutMs: 1800,
    enabled: open,
    getPrimaryLabel: (c) => c.name || '',
    getSecondaryText: (c) =>
      [c.area_name, c.district_name, c.phone, c.whatsapp_no].filter(Boolean).join(' '),
    onJump: (jumpIdx) => {
      const win = computeCenteredOverlayWindow(filteredCustomers.length, jumpIdx, WINDOW_BATCH_SIZE);
      setWindowStart(win.start);
      setVisibleCount(win.end);
      setActiveIndex(jumpIdx);
    },
  });

  const updatePosition = useCallback(() => {
    const el = btnRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const desiredW = Math.max(340, Math.min(460, rect.width + 120));
    const left = Math.max(8, Math.min(rect.left, vw - desiredW - 8));
    setCoords({
      top: rect.bottom + 4,
      left,
      width: desiredW,
    });
  }, [btnRef]);

  useEffect(() => {
    if (!open) {
      typeAhead.clearBuffer();
      setQuery('');
      setActiveIndex(0);
      setWindowStart(0);
      setVisibleCount(WINDOW_BATCH_SIZE);
      return;
    }
    updatePosition();
    const t = setTimeout(() => {
      searchInputRef.current?.focus();
    }, 10);
    const onResizeOrScroll = () => updatePosition();
    window.addEventListener('resize', onResizeOrScroll);
    return () => {
      clearTimeout(t);
      window.removeEventListener('resize', onResizeOrScroll);
    };
  }, [open, updatePosition, typeAhead]);

  // Close on outside click
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (btnRef.current?.contains(t) || portalRef.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, btnRef]);

  // Scroll active row into view & keep centered window synced
  useEffect(() => {
    if (!open || filteredCustomers.length === 0) return;
    if (activeIndex < windowStart || activeIndex >= visibleCount) {
      const win = computeCenteredOverlayWindow(filteredCustomers.length, activeIndex, WINDOW_BATCH_SIZE);
      setWindowStart(win.start);
      setVisibleCount(win.end);
    }
    requestAnimationFrame(() => {
      const el = listContainerRef.current?.querySelector<HTMLElement>(
        `[data-cust-idx="${activeIndex}"]`
      );
      el?.scrollIntoView({ block: 'nearest' });
    });
  }, [activeIndex, open, filteredCustomers.length, windowStart, visibleCount]);

  const toggleCustomer = useCallback(
    (id: string) => {
      if (selectedSet.has(id)) {
        onChangeSelectedIds(selectedIds.filter((x) => x !== id));
      } else {
        onChangeSelectedIds([...selectedIds, id]);
      }
    },
    [selectedSet, selectedIds, onChangeSelectedIds]
  );

  const effectiveStart = query.trim() ? 0 : windowStart;
  const visibleSlice = filteredCustomers.slice(
    effectiveStart,
    Math.max(effectiveStart + WINDOW_BATCH_SIZE, visibleCount)
  );

  const handlePortalKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    const isInsideInput = document.activeElement === searchInputRef.current;

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      if (isInsideInput && query.length > 0) {
        setQuery('');
        setActiveIndex(0);
        return;
      }
      if (!isInsideInput && typeAhead.buffer.length > 0) {
        typeAhead.clearBuffer();
        return;
      }
      setOpen(false);
      btnRef.current?.focus();
      return;
    }

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      if (isInsideInput) {
        searchInputRef.current?.blur();
        listContainerRef.current?.focus();
        setActiveIndex(0);
        return;
      }
      setActiveIndex((prev) => Math.min(Math.max(0, filteredCustomers.length - 1), prev + 1));
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      setActiveIndex((prev) => Math.max(0, prev - 1));
      return;
    }

    if (e.key === 'Enter') {
      e.preventDefault();
      e.stopPropagation();
      const target = filteredCustomers[activeIndex] || filteredCustomers[0];
      if (target) {
        toggleCustomer(target.id);
      }
      return;
    }

    if (!isInsideInput) {
      if (e.key === 'Backspace') {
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

  return (
    <div className={`relative inline-flex items-center gap-1.5 min-w-0 ${className}`}>
      <button
        ref={btnRef}
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === 'ArrowDown') {
            e.preventDefault();
            e.stopPropagation();
            setOpen(true);
          } else if (e.key === 'Tab' && !e.shiftKey && onAdvanceFocus && !open) {
            // allow natural tab
          }
        }}
        className="h-9 px-2.5 rounded-md bg-white border border-amber-300 hover:border-amber-500 text-slate-900 text-[14px] font-semibold inline-flex items-center gap-1.5 cursor-pointer mas-focus-ring shrink-0"
      >
        <Users className="w-3.5 h-3.5 text-amber-700 shrink-0" />
        <span className="truncate max-w-[175px]">
          {selectedObjects.length === 0
            ? placeholder
            : selectedObjects.length === 1
            ? selectedObjects[0].name
            : `${selectedObjects.length} Customers`}
        </span>
        <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
      </button>

      {selectedObjects.length > 0 && (
        <div className="flex items-center gap-1 overflow-x-auto max-w-[260px] no-scrollbar">
          {selectedObjects.slice(0, 2).map((c) => (
            <span
              key={c.id}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-200/90 border border-amber-400 text-[12px] font-bold text-slate-900 shrink-0"
            >
              <span className="truncate max-w-[95px]">{c.name}</span>
              <button
                type="button"
                tabIndex={-1}
                data-enter-skip="true"
                onClick={(e) => {
                  e.stopPropagation();
                  toggleCustomer(c.id);
                }}
                className="hover:text-red-700 cursor-pointer"
                aria-label={`Remove ${c.name}`}
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
          {selectedObjects.length > 2 && (
            <span className="text-[11px] font-bold px-1.5 py-0.5 rounded bg-amber-200 text-slate-900 shrink-0">
              +{selectedObjects.length - 2}
            </span>
          )}
        </div>
      )}

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={portalRef}
            onKeyDown={handlePortalKeyDown}
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              width: coords.width,
              zIndex: 60,
            }}
            className="bg-white border-2 border-amber-400 rounded-lg shadow-2xl overflow-hidden flex flex-col max-h-[380px]"
          >
            {/* Search Input Header */}
            <div className="p-2 bg-amber-50 border-b border-amber-200 space-y-1.5">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setActiveIndex(0);
                  }}
                  placeholder="Search Name, Area or Phone..."
                  className="w-full h-9 pl-8 pr-8 bg-white border border-amber-300 rounded-md text-[15px] font-medium text-slate-900 mas-focus-ring"
                />
                {query.length > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      setActiveIndex(0);
                      searchInputRef.current?.focus();
                    }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 inline-flex items-center justify-center text-xs font-bold cursor-pointer"
                    aria-label="Clear customer search"
                  >
                    &times;
                  </button>
                )}
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-600 px-0.5">
                <span>
                  {selectedIds.length > 0
                    ? `${selectedIds.length} selected`
                    : 'Showing all customers (incl. CASH)'}
                </span>
                <div className="flex items-center gap-2">
                  {typeAhead.buffer.length > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-[#FFF7ED] border border-[#FDBA74] text-[#9A3412] font-semibold">
                      Jumping: &ldquo;{typeAhead.buffer}&rdquo;
                    </span>
                  )}
                  {selectedIds.length > 0 && (
                    <button
                      type="button"
                      onClick={() => onChangeSelectedIds([])}
                      className="text-blue-700 font-bold hover:underline cursor-pointer"
                    >
                      Clear All
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      onAdvanceFocus?.();
                    }}
                    className="px-2 py-0.5 rounded bg-slate-900 text-white font-semibold cursor-pointer"
                  >
                    Done
                  </button>
                </div>
              </div>
            </div>

            {/* Windowed Customer List */}
            <div
              ref={listContainerRef}
              tabIndex={-1}
              onScroll={(e) => {
                const el = e.currentTarget;
                if (visibleCount >= filteredCustomers.length) return;
                if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
                  setVisibleCount((p) => Math.min(filteredCustomers.length, p + WINDOW_BATCH_SIZE));
                }
              }}
              className="flex-1 overflow-y-auto divide-y divide-slate-100 outline-none"
            >
              {filteredCustomers.length === 0 ? (
                <div className="p-6 text-center text-slate-500 text-sm space-y-2">
                  <p className="font-medium">No matching customers found</p>
                  <button
                    type="button"
                    onClick={() => {
                      setQuery('');
                      setActiveIndex(0);
                      searchInputRef.current?.focus();
                    }}
                    className="px-3 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 cursor-pointer"
                  >
                    Clear Search
                  </button>
                </div>
              ) : (
                visibleSlice.map((cust, sliceIdx) => {
                  const realIdx = effectiveStart + sliceIdx;
                  const isActive = realIdx === activeIndex;
                  const isChecked = selectedSet.has(cust.id);
                  return (
                    <button
                      key={cust.id}
                      type="button"
                      data-cust-idx={realIdx}
                      onMouseEnter={() => setActiveIndex(realIdx)}
                      onClick={() => toggleCustomer(cust.id)}
                      className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                        isActive ? 'bg-amber-100' : 'bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-[14px] text-slate-900 truncate flex items-center gap-1.5">
                          <span>{cust.name}</span>
                          {(cust.is_system_cash || cust.name.toUpperCase() === 'CASH') && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-300">
                              CASH
                            </span>
                          )}
                        </div>
                        <div className="text-[11px] text-slate-500 truncate">
                          {[cust.area_name || cust.district_name, cust.phone || cust.whatsapp_no]
                            .filter(Boolean)
                            .join(' • ') || '—'}
                        </div>
                      </div>
                      <span
                        className={`w-5 h-5 rounded border flex items-center justify-center shrink-0 ${
                          isChecked
                            ? 'bg-blue-600 border-blue-600 text-white'
                            : 'bg-white border-slate-300'
                        }`}
                      >
                        {isChecked && <Check className="w-3.5 h-3.5" />}
                      </span>
                    </button>
                  );
                })
              )}
            </div>
          </div>,
          document.body
        )}
    </div>
  );
}

export default CustomerPicker;
