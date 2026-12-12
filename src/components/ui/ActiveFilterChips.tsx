'use client';

import React from 'react';
import { Filter, X } from 'lucide-react';

export interface FilterChipItem {
  key: string;
  label: string;
  value: string;
  onRemove?: () => void;
}

interface ActiveFilterChipsProps {
  chips: FilterChipItem[];
  onClearAll?: () => void;
  summaryText?: string;
  className?: string;
}

/**
 * Displays removable filter pills above registers, ledgers, and reports whenever filters
 * are active so operators never mistake filtered subsets for full totals.
 */
export function ActiveFilterChips({
  chips,
  onClearAll,
  summaryText,
  className = '',
}: ActiveFilterChipsProps) {
  if (!chips || chips.length === 0) return null;

  return (
    <div
      role="region"
      aria-label="Active Filters"
      className={`bg-[#EFF6FF]/70 border border-blue-200/80 rounded-xl px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 ${className}`}
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[#1E40AF]">
          <Filter className="w-3.5 h-3.5" />
          <span>Active Filters:</span>
        </span>

        {chips.map((chip) => (
          <span
            key={chip.key}
            className="inline-flex items-center gap-1.5 bg-white border border-blue-200 text-[#0F172A] rounded-full pl-2.5 pr-1.5 py-1 text-[12px] font-semibold shadow-[0_1px_2px_rgba(15,23,42,0.04)]"
          >
            <span className="text-[#475569] font-medium">{chip.label}:</span>
            <span>{chip.value}</span>
            {chip.onRemove && (
              <button
                type="button"
                onClick={chip.onRemove}
                aria-label={`Remove ${chip.label} filter`}
                className="w-6 h-6 min-w-[24px] rounded-full hover:bg-blue-100 text-slate-500 hover:text-[#1E40AF] inline-flex items-center justify-center transition-colors duration-150 ease-out cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </span>
        ))}
      </div>

      <div className="flex items-center gap-3 ml-auto">
        {summaryText && (
          <span className="text-[12px] font-medium text-[#475569] tabular-nums">
            {summaryText}
          </span>
        )}
        {onClearAll && (
          <button
            type="button"
            onClick={onClearAll}
            className="min-h-[36px] px-2.5 py-1 rounded-lg bg-white hover:bg-blue-50 border border-blue-200 text-[#1E40AF] text-[12px] font-semibold transition-colors duration-150 ease-out cursor-pointer"
          >
            Clear All
          </button>
        )}
      </div>
    </div>
  );
}

export default ActiveFilterChips;
