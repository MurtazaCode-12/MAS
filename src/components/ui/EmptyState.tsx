'use client';

import React from 'react';
import { FilePlus2, FilterX, Inbox, Plus } from 'lucide-react';

export type EmptyStateVariant = 'empty' | 'filtered';

interface EmptyStateProps {
  variant: EmptyStateVariant;
  title?: string;
  description?: string;
  actionLabel?: string;
  onAction?: () => void;
  clearLabel?: string;
  onClearFilters?: () => void;
  icon?: React.ReactNode;
  className?: string;
}

/**
 * Shared empty state clearly distinguishing unpopulated modules ("Create Your First ...")
 * from zero-match filter states ("No results match your filter" + Clear Filters button).
 */
export function EmptyState({
  variant,
  title,
  description,
  actionLabel,
  onAction,
  clearLabel = 'Clear Filters',
  onClearFilters,
  icon,
  className = '',
}: EmptyStateProps) {
  const isFiltered = variant === 'filtered';
  const resolvedTitle =
    title || (isFiltered ? 'No results match your filter' : 'No records created yet');
  const resolvedDescription =
    description ||
    (isFiltered
      ? 'Adjust your search query, date range, area, or status filters to view matching records.'
      : 'Get started by creating your first entry.');

  return (
    <div
      className={`bg-white border border-[#E2E8F0] rounded-xl px-6 py-10 text-center shadow-[0_1px_3px_rgba(15,23,42,0.04)] flex flex-col items-center justify-center ${className}`}
    >
      <div
        className={`w-12 h-12 rounded-2xl flex items-center justify-center mb-3 border ${
          isFiltered
            ? 'bg-amber-50 border-amber-200 text-[#B45309]'
            : 'bg-[#EFF6FF] border-blue-200 text-[#1E40AF]'
        }`}
      >
        {icon || (isFiltered ? <FilterX className="w-5 h-5" /> : <Inbox className="w-5 h-5" />)}
      </div>

      <h3 className="text-[16px] font-bold text-[#0F172A]">{resolvedTitle}</h3>
      <p className="text-[13px] text-[#475569] mt-1 max-w-md leading-relaxed">
        {resolvedDescription}
      </p>

      <div className="mt-5 flex flex-wrap items-center justify-center gap-2">
        {isFiltered && onClearFilters && (
          <button
            type="button"
            onClick={onClearFilters}
            className="min-h-[44px] px-4 py-2 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-[#0F172A] font-semibold text-sm inline-flex items-center gap-2 transition-all duration-150 ease-out cursor-pointer"
          >
            <FilterX className="w-4 h-4 text-[#475569]" />
            <span>{clearLabel}</span>
          </button>
        )}

        {onAction && actionLabel && (
          <button
            type="button"
            onClick={onAction}
            className="min-h-[44px] px-4 py-2 rounded-lg bg-[#1E40AF] hover:bg-[#1D4ED8] text-white font-semibold text-sm inline-flex items-center gap-2 shadow-sm transition-all duration-150 ease-out cursor-pointer"
          >
            {isFiltered ? <Plus className="w-4 h-4" /> : <FilePlus2 className="w-4 h-4" />}
            <span>{actionLabel}</span>
          </button>
        )}
      </div>
    </div>
  );
}

export default EmptyState;
