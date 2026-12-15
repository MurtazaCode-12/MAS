'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, MapPin, Search, X } from 'lucide-react';
import type { CachedArea } from '@/lib/offline-store';
import { toggleAreaSelection } from '@/lib/route-area-utils';

interface MultiSelectAreaPickerProps {
  areas: CachedArea[];
  selectedAreaIds: string[];
  onChange: (nextIds: string[]) => void;
  placeholder?: string;
  disabled?: boolean;
}

export default function MultiSelectAreaPicker({
  areas,
  selectedAreaIds,
  onChange,
  placeholder = 'Select one or more areas for this route...',
  disabled = false,
}: MultiSelectAreaPickerProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [query, setQuery] = useState('');
  const containerRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setIsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  useEffect(() => {
    if (isOpen) {
      const t = setTimeout(() => searchRef.current?.focus(), 30);
      return () => clearTimeout(t);
    }
  }, [isOpen]);

  const areaById = useMemo(() => {
    const map = new Map<string, CachedArea>();
    for (const a of areas) {
      map.set(a.id.toLowerCase(), a);
    }
    return map;
  }, [areas]);

  const selectedAreas = useMemo(() => {
    const list: CachedArea[] = [];
    for (const id of selectedAreaIds) {
      const found = areaById.get(id.toLowerCase());
      if (found) list.push(found);
    }
    return list;
  }, [selectedAreaIds, areaById]);

  const selectedSet = useMemo(
    () => new Set(selectedAreaIds.map((id) => id.toLowerCase())),
    [selectedAreaIds]
  );

  const filteredAreas = useMemo(() => {
    const q = query.trim().toLowerCase();
    const sorted = [...areas].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    if (!q) return sorted;
    return sorted.filter(
      (a) =>
        a.name.toLowerCase().includes(q) ||
        (a.code || '').toLowerCase().includes(q) ||
        (a.city || '').toLowerCase().includes(q) ||
        (a.district_name || '').toLowerCase().includes(q)
    );
  }, [areas, query]);

  const handleToggle = (areaId: string) => {
    if (disabled) return;
    onChange(toggleAreaSelection(selectedAreaIds, areaId));
  };

  const handleRemoveChip = (areaId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    if (disabled) return;
    onChange(selectedAreaIds.filter((id) => id.toLowerCase() !== areaId.toLowerCase()));
  };

  return (
    <div ref={containerRef} className="relative">
      {/* Selected Area Chips + Trigger Box */}
      <div
        role="button"
        tabIndex={disabled ? -1 : 0}
        onClick={() => {
          if (!disabled) setIsOpen((prev) => !prev);
        }}
        onKeyDown={(e) => {
          if (disabled) return;
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setIsOpen((prev) => !prev);
          } else if (e.key === 'Escape') {
            setIsOpen(false);
          }
        }}
        className={`min-h-[42px] w-full px-2.5 py-1.5 bg-white border rounded-[6px] flex items-center justify-between gap-2 transition-colors ${
          disabled
            ? 'border-[#E2E8F0] bg-[#F8FAFC] opacity-60 cursor-not-allowed'
            : isOpen
            ? 'border-[#2563EB] ring-2 ring-[#2563EB]/15 cursor-pointer'
            : 'border-[#E2E8F0] hover:border-[#94A3B8] cursor-pointer'
        }`}
      >
        <div className="flex flex-wrap items-center gap-1.5 flex-1 min-w-0">
          {selectedAreas.length === 0 ? (
            <span className="text-[13px] text-[#94A3B8] px-1 truncate">{placeholder}</span>
          ) : (
            selectedAreas.map((area) => (
              <span
                key={area.id}
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-[5px] bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] text-xs font-semibold"
              >
                <MapPin className="w-3 h-3 shrink-0 text-[#2563EB]" />
                <span className="truncate max-w-[160px]">{area.name}</span>
                {!disabled && (
                  <button
                    type="button"
                    aria-label={`Remove ${area.name}`}
                    onClick={(e) => handleRemoveChip(area.id, e)}
                    className="ml-0.5 rounded hover:bg-[#DBEAFE] text-[#1D4ED8] p-0.5 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                )}
              </span>
            ))
          )}
        </div>

        <div className="flex items-center gap-1.5 shrink-0 pl-1">
          {selectedAreas.length > 0 && (
            <span className="text-[11px] font-mono font-semibold text-[#475569] bg-[#F1F5F9] px-1.5 py-0.5 rounded">
              {selectedAreas.length}
            </span>
          )}
          <ChevronDown className={`w-4 h-4 text-[#64748B] transition-transform ${isOpen ? 'rotate-180' : ''}`} />
        </div>
      </div>

      {/* Searchable Multi-Select Dropdown */}
      {isOpen && !disabled && (
        <div className="absolute left-0 right-0 mt-1.5 bg-white border border-[#E2E8F0] rounded-[6px] shadow-lg z-40 overflow-hidden">
          <div className="p-2 border-b border-[#E2E8F0] bg-[#F8FAFC] flex items-center gap-2">
            <div className="relative flex-1">
              <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                ref={searchRef}
                type="text"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.stopPropagation();
                    setIsOpen(false);
                  }
                }}
                placeholder="Search areas by name or city..."
                className="w-full h-9 pl-8 pr-2.5 bg-white border border-[#E2E8F0] rounded-[6px] text-[13px] text-[#0F172A] mas-focus-ring"
              />
            </div>
            {selectedAreaIds.length > 0 && (
              <button
                type="button"
                onClick={() => onChange([])}
                className="h-9 px-2.5 text-xs font-semibold text-[#475569] hover:text-[#0F172A] bg-white border border-[#E2E8F0] rounded-[6px] cursor-pointer shrink-0"
              >
                Clear
              </button>
            )}
          </div>

          <div className="max-h-56 overflow-y-auto divide-y divide-[#F1F5F9]">
            {filteredAreas.length === 0 ? (
              <div className="px-3 py-4 text-center text-xs text-[#64748B]">
                {areas.length === 0
                  ? 'No areas created yet. Add areas first in the Areas tab.'
                  : `No areas match "${query}"`}
              </div>
            ) : (
              filteredAreas.map((area) => {
                const checked = selectedSet.has(area.id.toLowerCase());
                return (
                  <label
                    key={area.id}
                    className={`px-3 py-2.5 flex items-center justify-between gap-2 text-xs cursor-pointer transition-colors ${
                      checked ? 'bg-[#EFF6FF]/60 hover:bg-[#EFF6FF]' : 'bg-white hover:bg-[#F8FAFC]'
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => handleToggle(area.id)}
                        className="sr-only"
                      />
                      <span
                        className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 transition-colors ${
                          checked
                            ? 'bg-[#2563EB] border-[#2563EB] text-white'
                            : 'bg-white border-[#CBD5E1]'
                        }`}
                      >
                        {checked && <Check className="w-3 h-3 stroke-[2.5]" />}
                      </span>
                      <div className="min-w-0">
                        <div className="font-semibold text-[#0F172A] truncate">{area.name}</div>
                        {(area.city || area.code) && (
                          <div className="text-[11px] text-[#64748B] truncate">
                            {[area.code, area.city].filter(Boolean).join(' • ')}
                          </div>
                        )}
                      </div>
                    </div>
                    {area.route_sequence ? (
                      <span className="text-[10px] font-mono text-[#64748B] bg-[#F1F5F9] px-1.5 py-0.5 rounded shrink-0">
                        #{area.route_sequence}
                      </span>
                    ) : null}
                  </label>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
