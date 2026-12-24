'use client';

import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import { Search, X, Check, ChevronDown } from 'lucide-react';
import { useTypeAheadJump } from '@/hooks/useTypeAheadJump';
import { computeCenteredOverlayWindow } from '@/lib/catalog-filter';
import { resolveMultiSelectKeyAction } from '@/lib/multi-select-utils';
export { resolveMultiSelectKeyAction };

export interface MultiSelectOption {
  id: string;
  label: string;
  sublabel?: string;
  badge?: string;
  searchText?: string;
}

const WINDOW_BATCH_SIZE = 60;

export function filterMultiSelectOptions<T extends MultiSelectOption>(
  options: readonly T[],
  query: string
): T[] {
  const q = String(query || '').trim().toLowerCase();
  if (!q) return [...options];
  const tokens = q.split(/\s+/).filter(Boolean);
  if (tokens.length === 0) return [...options];
  return options.filter((opt) => {
    const hay = [opt.label, opt.sublabel, opt.badge, opt.searchText]
      .filter(Boolean)
      .join(' ')
      .toLowerCase();
    return tokens.every((tok) => hay.includes(tok));
  });
}

export interface MultiSelectPickerProps {
  label: string;
  options: MultiSelectOption[];
  selectedIds: string[];
  onChangeSelectedIds: (nextIds: string[]) => void;
  icon?: React.ReactNode;
  searchPlaceholder?: string;
  emptyText?: string;
  buttonRef?: React.RefObject<HTMLButtonElement>;
  onTriggerKeyDown?: (e: React.KeyboardEvent<HTMLButtonElement>) => void;
  onAdvanceFocus?: () => void;
  onOpenChange?: (open: boolean) => void;
}

export function MultiSelectPicker({
  label,
  options,
  selectedIds,
  onChangeSelectedIds,
  icon,
  searchPlaceholder = 'Search...',
  emptyText = 'No matching options found',
  buttonRef: externalButtonRef,
  onTriggerKeyDown,
  onAdvanceFocus,
  onOpenChange,
}: MultiSelectPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [isNavigatingList, setIsNavigatingList] = useState(false);
  const [windowStart, setWindowStart] = useState(0);
  const [visibleCount, setVisibleCount] = useState(WINDOW_BATCH_SIZE);
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 0,
    left: 0,
    width: 320,
  });

  const internalBtnRef = useRef<HTMLButtonElement>(null);
  const btnRef = externalButtonRef || internalBtnRef;
  const searchInputRef = useRef<HTMLInputElement>(null);
  const listContainerRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const optionRefs = useRef<Record<number, HTMLButtonElement | null>>({});
  const hasArrowNavigatedRef = useRef(false);
  const prevOpenRef = useRef(false);

  const setOpenState = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      setOpen((prev) => {
        const val = typeof next === 'function' ? next(prev) : next;
        onOpenChange?.(val);
        return val;
      });
    },
    [onOpenChange]
  );

  const filteredOptions = useMemo(
    () => filterMultiSelectOptions(options, query),
    [options, query]
  );

  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds]);

  const typeAhead = useTypeAheadJump({
    items: filteredOptions,
    activeIndex: highlightedIndex,
    timeoutMs: 1800,
    enabled: open,
    getPrimaryLabel: (o) => o.label || '',
    getSecondaryText: (o) => [o.sublabel, o.searchText].filter(Boolean).join(' '),
    onJump: (jumpIdx) => {
      const win = computeCenteredOverlayWindow(filteredOptions.length, jumpIdx, WINDOW_BATCH_SIZE);
      setWindowStart(win.start);
      setVisibleCount(win.end);
      setHighlightedIndex(jumpIdx);
      setIsNavigatingList(true);
    },
  });

  const updatePosition = useCallback(() => {
    const el = btnRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 768;
    const desiredW = Math.min(380, Math.max(290, rect.width + 140));
    const left = Math.max(8, Math.min(rect.left, vw - desiredW - 8));
    const maxDropdownH = 360;
    const top =
      rect.bottom + 4 + maxDropdownH > vh && rect.top > maxDropdownH
        ? Math.max(8, rect.top - maxDropdownH - 4)
        : rect.bottom + 4;
    setCoords({ top, left, width: desiredW });
  }, [btnRef]);

  const clearTypeAheadRef = useRef(typeAhead.clearBuffer);
  clearTypeAheadRef.current = typeAhead.clearBuffer;

  // Guaranteed focus transfer off trigger button and directly into searchInputRef ONLY on open transition
  useEffect(() => {
    const wasOpen = prevOpenRef.current;
    prevOpenRef.current = open;

    if (!open) {
      if (wasOpen) {
        clearTypeAheadRef.current();
        setQuery('');
        setHighlightedIndex(0);
        setIsNavigatingList(false);
        hasArrowNavigatedRef.current = false;
        setWindowStart(0);
        setVisibleCount(WINDOW_BATCH_SIZE);
      }
      return;
    }

    if (!wasOpen) {
      setHighlightedIndex(0);
      setIsNavigatingList(false);
      hasArrowNavigatedRef.current = false;
    }
    updatePosition();
    const rafId = requestAnimationFrame(() => {
      searchInputRef.current?.focus();
    });
    const onResize = () => updatePosition();
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', onResize);
    };
  }, [open, updatePosition]);

  // Outside-click detection
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node | null;
      if (btnRef.current?.contains(t) || popoverRef.current?.contains(t)) return;
      setOpenState(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [open, btnRef, setOpenState]);

  // Keep centered window & highlighted row scrolled cleanly into view
  useEffect(() => {
    if (!open || filteredOptions.length === 0) return;
    if (highlightedIndex < windowStart || highlightedIndex >= visibleCount) {
      const win = computeCenteredOverlayWindow(
        filteredOptions.length,
        highlightedIndex,
        WINDOW_BATCH_SIZE
      );
      setWindowStart(win.start);
      setVisibleCount(win.end);
    }
    requestAnimationFrame(() => {
      optionRefs.current[highlightedIndex]?.scrollIntoView({ block: 'nearest' });
    });
  }, [highlightedIndex, open, filteredOptions.length, windowStart, visibleCount]);

  const toggleId = useCallback(
    (id: string) => {
      if (selectedSet.has(id)) {
        onChangeSelectedIds(selectedIds.filter((x) => x !== id));
      } else {
        onChangeSelectedIds([...selectedIds, id]);
      }
    },
    [selectedSet, selectedIds, onChangeSelectedIds]
  );

  const confirmAndAdvance = useCallback(() => {
    if (selectedIds.length === 0 && filteredOptions.length > 0) {
      const target = filteredOptions[highlightedIndex] || filteredOptions[0];
      if (target) {
        onChangeSelectedIds([target.id]);
      }
    }
    setOpenState(false);
    requestAnimationFrame(() => {
      onAdvanceFocus?.();
    });
  }, [
    selectedIds.length,
    filteredOptions,
    highlightedIndex,
    onChangeSelectedIds,
    setOpenState,
    onAdvanceFocus,
  ]);

  const handlePopoverKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const isInsideInput = document.activeElement === searchInputRef.current;

    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation();
      setOpenState(false);
      requestAnimationFrame(() => {
        btnRef.current?.focus();
      });
      return;
    }

    const action = resolveMultiSelectKeyAction({
      key: e.key,
      isInsideInput,
      inputValue: query,
      isNavigatingList: isNavigatingList || hasArrowNavigatedRef.current,
    });

    if (action === 'CONFIRM_CLOSE') {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation();
      confirmAndAdvance();
      return;
    }

    if (action === 'TOGGLE_KEEP_OPEN') {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation();
      const target = filteredOptions[highlightedIndex] || filteredOptions[0];
      if (target) toggleId(target.id);
      return;
    }

    if (action === 'MOVE_LIST') {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation();
      hasArrowNavigatedRef.current = true;
      setIsNavigatingList(true);
      if (e.key === 'ArrowDown') {
        setHighlightedIndex((prev) =>
          filteredOptions.length === 0 ? 0 : (prev + 1) % filteredOptions.length
        );
      } else {
        setHighlightedIndex((prev) =>
          filteredOptions.length === 0
            ? 0
            : (prev - 1 + filteredOptions.length) % filteredOptions.length
        );
      }
      return;
    }

    if (isInsideInput) {
      if (e.key.length === 1 || e.key === 'Backspace') {
        hasArrowNavigatedRef.current = false;
        setIsNavigatingList(false);
      }
      return;
    }

    if (e.key === 'Backspace') {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation();
      typeAhead.popBufferChar();
      return;
    }

    if (e.key === '/') {
      e.preventDefault();
      e.stopPropagation();
      e.nativeEvent.stopImmediatePropagation();
      typeAhead.clearBuffer();
      setIsNavigatingList(false);
      searchInputRef.current?.focus();
      return;
    }

    typeAhead.handleTypeAheadKeyDown(e);
  };

  const effectiveStart = query.trim() ? 0 : windowStart;
  const visibleSlice = filteredOptions.slice(
    effectiveStart,
    Math.max(effectiveStart + WINDOW_BATCH_SIZE, visibleCount)
  );

  return (
    <div className="relative inline-flex items-center shrink-0">
      <div
        className={`h-9 rounded-md border inline-flex items-center text-[14px] font-bold transition-colors ${
          selectedIds.length > 0
            ? 'bg-amber-200 border-amber-500 text-slate-900'
            : 'bg-white border-amber-300 hover:border-amber-500 text-slate-900'
        }`}
      >
        <button
          ref={btnRef}
          type="button"
          aria-expanded={open}
          onClick={() => setOpenState((p) => !p)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === 'ArrowDown' || e.key === ' ') {
              e.preventDefault();
              e.stopPropagation();
              e.nativeEvent.stopImmediatePropagation();
              setOpenState(true);
              return;
            }
            onTriggerKeyDown?.(e);
          }}
          className="h-full px-2.5 inline-flex items-center gap-1.5 cursor-pointer mas-focus-ring rounded-md"
        >
          {icon}
          <span className="whitespace-nowrap">
            {selectedIds.length > 0 ? `${label} (${selectedIds.length})` : label}
          </span>
          <ChevronDown className="w-3.5 h-3.5 text-slate-600 shrink-0" />
        </button>
        {selectedIds.length > 0 && (
          <button
            type="button"
            tabIndex={-1}
            data-enter-skip="true"
            onClick={(e) => {
              e.stopPropagation();
              onChangeSelectedIds([]);
            }}
            className="h-full px-1.5 border-l border-amber-400 hover:bg-amber-300/70 text-slate-800 hover:text-red-700 rounded-r-md cursor-pointer inline-flex items-center justify-center"
            aria-label={`Clear ${label}`}
            title={`Clear ${label}`}
          >
            <X className="w-3.5 h-3.5" />
          </button>
        )}
      </div>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            data-dropdown-open="true"
            onKeyDown={handlePopoverKeyDown}
            style={{
              position: 'fixed',
              top: coords.top,
              left: coords.left,
              width: coords.width,
              zIndex: 60,
            }}
            className="bg-white border-2 border-amber-400 rounded-lg shadow-2xl overflow-hidden flex flex-col max-h-[360px]"
          >
            <div className="p-2 bg-amber-50 border-b border-amber-200 space-y-1.5">
              <div className="relative">
                <Search className="w-4 h-4 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  ref={searchInputRef}
                  type="text"
                  value={query}
                  onChange={(e) => {
                    setQuery(e.target.value);
                    setHighlightedIndex(0);
                    setIsNavigatingList(false);
                    hasArrowNavigatedRef.current = false;
                  }}
                  placeholder={searchPlaceholder}
                  className="w-full h-9 pl-8 pr-8 bg-white border border-amber-300 rounded-md text-[15px] font-medium text-slate-900 mas-focus-ring"
                />
                {query.length > 0 && (
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setQuery('');
                      setHighlightedIndex(0);
                      setIsNavigatingList(false);
                      searchInputRef.current?.focus();
                    }}
                    className="absolute right-2 top-1/2 -translate-y-1/2 w-5 h-5 rounded-full bg-slate-100 hover:bg-slate-200 text-slate-700 inline-flex items-center justify-center text-xs font-bold cursor-pointer"
                    aria-label="Clear search"
                  >
                    &times;
                  </button>
                )}
              </div>
              <div className="flex items-center justify-between text-[11px] text-slate-600 px-0.5">
                <span>Space: Multi-select &bull; Enter: Confirm &amp; Next</span>
                <div className="flex items-center gap-2">
                  {typeAhead.buffer.length > 0 && (
                    <span className="px-2 py-0.5 rounded-full bg-[#FFF7ED] border border-[#FDBA74] text-[#9A3412] font-semibold">
                      Jumping: &ldquo;{typeAhead.buffer}&rdquo;
                    </span>
                  )}
                  {selectedIds.length > 0 && (
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => onChangeSelectedIds([])}
                      className="text-blue-700 font-bold hover:underline cursor-pointer"
                    >
                      Clear ({selectedIds.length})
                    </button>
                  )}
                </div>
              </div>
            </div>

            <div
              ref={listContainerRef}
              tabIndex={-1}
              onMouseDown={(e) => e.preventDefault()}
              onScroll={(e) => {
                const el = e.currentTarget;
                if (visibleCount >= filteredOptions.length) return;
                if (el.scrollHeight - el.scrollTop - el.clientHeight < 120) {
                  setVisibleCount((p) => Math.min(filteredOptions.length, p + WINDOW_BATCH_SIZE));
                }
              }}
              className="flex-1 overflow-y-auto divide-y divide-slate-100 outline-none"
            >
              {filteredOptions.length === 0 ? (
                <div className="p-5 text-center text-slate-500 text-sm space-y-2">
                  <p className="font-medium">{emptyText}</p>
                  <button
                    type="button"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => {
                      setQuery('');
                      setHighlightedIndex(0);
                      setIsNavigatingList(false);
                      searchInputRef.current?.focus();
                    }}
                    className="px-3 py-1 rounded border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-800 cursor-pointer"
                  >
                    Clear Search
                  </button>
                </div>
              ) : (
                visibleSlice.map((opt, sliceIdx) => {
                  const realIdx = effectiveStart + sliceIdx;
                  const isActive = realIdx === highlightedIndex;
                  const isChecked = selectedSet.has(opt.id);
                  return (
                    <button
                      key={opt.id}
                      ref={(el) => {
                        optionRefs.current[realIdx] = el;
                      }}
                      type="button"
                      data-ms-idx={realIdx}
                      onMouseDown={(e) => e.preventDefault()}
                      onMouseEnter={() => setHighlightedIndex(realIdx)}
                      onClick={() => {
                        setHighlightedIndex(realIdx);
                        toggleId(opt.id);
                      }}
                      className={`w-full px-3 py-2 text-left flex items-center justify-between gap-2 cursor-pointer transition-colors ${
                        isActive ? 'bg-amber-100' : 'bg-white hover:bg-slate-50'
                      }`}
                    >
                      <div className="min-w-0 flex-1">
                        <div className="font-bold text-[14px] text-slate-900 truncate flex items-center gap-1.5">
                          <span>{opt.label}</span>
                          {opt.badge && (
                            <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 border border-emerald-300">
                              {opt.badge}
                            </span>
                          )}
                        </div>
                        {opt.sublabel && (
                          <div className="text-[11px] text-slate-500 truncate">{opt.sublabel}</div>
                        )}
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

export default MultiSelectPicker;
