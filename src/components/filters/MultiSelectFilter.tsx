'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ChevronDown, X, Search, Check } from 'lucide-react';

export interface MultiSelectOption {
  value: string;
  label: string;
  sublabel?: string;
}

interface MultiSelectFilterProps {
  label: string;
  options: MultiSelectOption[];
  selectedValues: string[];
  onChange: (nextValues: string[]) => void;
  placeholder?: string;
  allLabel?: string;
}

export default function MultiSelectFilter({
  label,
  options,
  selectedValues,
  onChange,
  placeholder = 'Search...',
  allLabel = 'All Selected',
}: MultiSelectFilterProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [highlightIdx, setHighlightIdx] = useState(0);
  const rootRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('mousedown', onDocClick);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      window.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const filteredOptions = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return options;
    const tokens = q.split(/\s+/).filter(Boolean);
    return options.filter((o) => {
      const hay = `${o.label} ${o.sublabel || ''}`.toLowerCase();
      return tokens.every((t) => hay.includes(t));
    });
  }, [options, query]);

  const visibleOptions = useMemo(() => filteredOptions.slice(0, 120), [filteredOptions]);

  useEffect(() => {
    setHighlightIdx(0);
  }, [query, open]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const activeEl = listRef.current.querySelector(`[data-ms-idx="${highlightIdx}"]`) as HTMLElement | null;
    if (activeEl) activeEl.scrollIntoView({ block: 'nearest' });
  }, [highlightIdx, open]);

  const selectedSet = useMemo(() => new Set(selectedValues), [selectedValues]);

  const toggleValue = (val: string) => {
    if (selectedSet.has(val)) {
      onChange(selectedValues.filter((v) => v !== val));
    } else {
      onChange([...selectedValues, val]);
    }
  };

  const selectedOptions = useMemo(
    () => options.filter((o) => selectedSet.has(o.value)),
    [options, selectedSet]
  );

  return (
    <div ref={rootRef} className="relative">
      <button
        type="button"
        onClick={() => setOpen((prev) => !prev)}
        className="w-full min-h-[42px] px-3 py-1.5 bg-white border border-[#CBD5E1] rounded-[6px] text-left flex items-center justify-between gap-2 text-[15px] hover:bg-[#F8FAFC] cursor-pointer"
      >
        <div className="min-w-0 flex-1 truncate">
          <span className="text-[#64748B] font-semibold mr-1.5">{label}:</span>
          {selectedOptions.length === 0 ? (
            <strong className="text-[#0F172A]">{allLabel}</strong>
          ) : selectedOptions.length === 1 ? (
            <strong className="text-[#2563EB]">{selectedOptions[0].label}</strong>
          ) : (
            <strong className="text-[#2563EB]">{selectedOptions.length} Selected</strong>
          )}
        </div>
        <ChevronDown className="w-4 h-4 text-[#64748B] shrink-0" />
      </button>

      {selectedOptions.length > 0 && (
        <div className="flex flex-wrap gap-1 mt-1.5">
          {selectedOptions.slice(0, 6).map((opt) => (
            <span
              key={opt.value}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-[#EFF6FF] border border-[#DBEAFE] text-[#1D4ED8] text-[11px] font-medium"
            >
              <span className="truncate max-w-[140px]">{opt.label}</span>
              <button
                type="button"
                onClick={() => toggleValue(opt.value)}
                className="hover:text-[#B91C1C] cursor-pointer"
                aria-label={`Remove ${opt.label}`}
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
          {selectedOptions.length > 6 && (
            <span className="text-[11px] text-[#64748B] px-1.5 py-0.5">
              +{selectedOptions.length - 6} more
            </span>
          )}
          <button
            type="button"
            onClick={() => onChange([])}
            className="text-[11px] font-semibold text-[#64748B] hover:text-[#B91C1C] underline ml-1 cursor-pointer"
          >
            Clear
          </button>
        </div>
      )}

      {open && (
        <div className="absolute left-0 right-0 mt-1 z-40 bg-white border border-[#CBD5E1] rounded-[6px] shadow-xl overflow-hidden min-w-[280px]">
          <div className="p-2.5 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center gap-2">
            <Search className="w-4 h-4 text-[#64748B] shrink-0" />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'ArrowDown') {
                  e.preventDefault();
                  setHighlightIdx((i) => Math.min(Math.max(0, visibleOptions.length - 1), i + 1));
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault();
                  setHighlightIdx((i) => Math.max(0, i - 1));
                } else if (e.key === 'Enter') {
                  e.preventDefault();
                  const target = visibleOptions[highlightIdx] || visibleOptions[0];
                  if (target) {
                    toggleValue(target.value);
                  }
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  setOpen(false);
                }
              }}
              placeholder={placeholder}
              className="w-full text-[15px] font-semibold bg-transparent focus:outline-none text-[#0F172A]"
              autoFocus
            />
          </div>
          <div className="px-2.5 py-1.5 border-b border-[#E2E8F0] flex items-center justify-between text-[13px]">
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                onChange(filteredOptions.map((o) => o.value));
              }}
              className="font-semibold text-[#2563EB] hover:underline cursor-pointer"
            >
              Select All ({filteredOptions.length})
            </button>
            <button
              type="button"
              onMouseDown={(e) => {
                e.preventDefault();
                onChange([]);
              }}
              className="font-semibold text-[#64748B] hover:text-[#B91C1C] cursor-pointer"
            >
              Clear
            </button>
          </div>
          <div ref={listRef} className="max-h-64 overflow-y-auto divide-y divide-[#F1F5F9]">
            {visibleOptions.length === 0 ? (
              <div className="p-3 text-[15px] text-center text-[#64748B]">No matching items</div>
            ) : (
              visibleOptions.map((opt, idx) => {
                const checked = selectedSet.has(opt.value);
                const isHighlighted = idx === highlightIdx;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    data-ms-idx={idx}
                    onMouseEnter={() => setHighlightIdx(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      toggleValue(opt.value);
                    }}
                    className={`w-full text-left px-3 py-2.5 flex items-center gap-2.5 text-[16px] font-bold cursor-pointer ${
                      isHighlighted
                        ? 'bg-[#DBEAFE] text-[#1E3A8A]'
                        : checked
                          ? 'bg-[#EFF6FF]/60 text-[#1D4ED8]'
                          : 'text-[#0F172A] hover:bg-[#EFF6FF]'
                    }`}
                  >
                    <span
                      className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                        checked
                          ? 'bg-[#2563EB] border-[#2563EB] text-white'
                          : 'bg-white border-[#CBD5E1]'
                      }`}
                    >
                      {checked && <Check className="w-3 h-3" />}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{opt.label}</span>
                    {opt.sublabel && (
                      <span className="text-[13px] font-medium text-[#64748B] shrink-0">{opt.sublabel}</span>
                    )}
                  </button>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
