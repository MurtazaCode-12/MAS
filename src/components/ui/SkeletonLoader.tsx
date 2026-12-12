'use client';

import React from 'react';

export type SkeletonVariant = 'kpi' | 'table' | 'cards' | 'ledger' | 'page';

interface SkeletonLoaderProps {
  variant?: SkeletonVariant;
  rows?: number;
  columns?: number;
  className?: string;
}

/**
 * Layout-matched shimmer skeletons replacing raw spinning loaders across KPIs,
 * desktop tables, mobile stacked cards, and customer ledger panes.
 */
export function SkeletonLoader({
  variant = 'table',
  rows = 6,
  columns = 5,
  className = '',
}: SkeletonLoaderProps) {
  if (variant === 'kpi') {
    return (
      <div
        role="status"
        aria-label="Loading summary metrics"
        className={`grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4 ${className}`}
      >
        {Array.from({ length: 4 }).map((_, idx) => (
          <div
            key={idx}
            className="bg-white border border-[#E2E8F0] rounded-xl p-4 shadow-[0_1px_3px_rgba(15,23,42,0.04)] animate-pulse"
          >
            <div className="h-3 w-24 bg-slate-200 rounded mb-3" />
            <div className="h-7 w-32 bg-slate-200 rounded mb-2" />
            <div className="h-2.5 w-20 bg-slate-100 rounded" />
          </div>
        ))}
      </div>
    );
  }

  if (variant === 'ledger') {
    return (
      <div
        role="status"
        aria-label="Loading ledger workspace"
        className={`space-y-4 ${className}`}
      >
        <div className="bg-white border border-[#E2E8F0] rounded-xl p-5 shadow-[0_1px_3px_rgba(15,23,42,0.04)] animate-pulse">
          <div className="flex items-center justify-between gap-4 mb-5">
            <div className="flex items-center gap-3">
              <div className="w-12 h-12 rounded-xl bg-slate-200 shrink-0" />
              <div className="space-y-2">
                <div className="h-5 w-48 bg-slate-200 rounded" />
                <div className="h-3 w-36 bg-slate-100 rounded" />
              </div>
            </div>
            <div className="h-9 w-28 bg-slate-200 rounded-lg hidden sm:block" />
          </div>
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="bg-slate-50 border border-slate-200/80 rounded-lg p-3">
                <div className="h-2.5 w-20 bg-slate-200 rounded mb-2" />
                <div className="h-5 w-24 bg-slate-200 rounded" />
              </div>
            ))}
          </div>
        </div>
        <div className="bg-white border border-[#E2E8F0] rounded-xl overflow-hidden shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
          {Array.from({ length: rows }).map((_, r) => (
            <div
              key={r}
              className="h-[48px] px-4 flex items-center justify-between border-b border-slate-100 last:border-b-0 animate-pulse"
            >
              <div className="h-3.5 w-24 bg-slate-200 rounded" />
              <div className="h-3.5 w-40 bg-slate-100 rounded hidden sm:block" />
              <div className="h-3.5 w-20 bg-slate-200 rounded" />
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (variant === 'cards') {
    return (
      <div
        role="status"
        aria-label="Loading cards"
        className={`grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3 ${className}`}
      >
        {Array.from({ length: rows }).map((_, idx) => (
          <div
            key={idx}
            className="bg-white border border-[#E2E8F0] rounded-xl p-4 shadow-[0_1px_3px_rgba(15,23,42,0.04)] animate-pulse space-y-3"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="h-4 w-36 bg-slate-200 rounded" />
              <div className="h-4 w-20 bg-slate-200 rounded" />
            </div>
            <div className="flex items-center gap-2">
              <div className="h-5 w-20 bg-slate-100 rounded-full" />
              <div className="h-5 w-16 bg-slate-100 rounded-full" />
            </div>
            <div className="pt-2 border-t border-slate-100 flex items-center gap-2">
              <div className="h-9 flex-1 bg-slate-100 rounded-lg" />
              <div className="h-9 flex-1 bg-slate-100 rounded-lg" />
            </div>
          </div>
        ))}
      </div>
    );
  }

  if (variant === 'page') {
    return (
      <div role="status" aria-label="Loading view" className={`space-y-4 ${className}`}>
        <SkeletonLoader variant="kpi" />
        <SkeletonLoader variant="table" rows={rows} columns={columns} />
      </div>
    );
  }

  // Default: 'table' (desktop 48px shimmer rows + mobile stacked card shimmer)
  return (
    <div role="status" aria-label="Loading records" className={className}>
      {/* Desktop / Tablet 48px Table Skeleton */}
      <div className="hidden md:block bg-white border border-[#E2E8F0] rounded-xl overflow-hidden shadow-[0_1px_3px_rgba(15,23,42,0.04)]">
        <div className="h-11 bg-slate-50 border-b border-[#E2E8F0] px-4 grid gap-4 items-center" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
          {Array.from({ length: columns }).map((_, c) => (
            <div key={c} className="h-3 bg-slate-200 rounded w-3/4" />
          ))}
        </div>
        {Array.from({ length: rows }).map((_, r) => (
          <div
            key={r}
            className="h-[48px] px-4 border-b border-slate-100 last:border-b-0 grid gap-4 items-center animate-pulse"
            style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
          >
            {Array.from({ length: columns }).map((__, c) => (
              <div
                key={c}
                className={`h-3.5 rounded ${
                  c === columns - 1 ? 'ml-auto w-20 bg-slate-200' : c === 0 ? 'w-4/5 bg-slate-200' : 'w-2/3 bg-slate-100'
                }`}
              />
            ))}
          </div>
        ))}
      </div>

      {/* Mobile Stacked Card Skeleton */}
      <div className="md:hidden space-y-2.5">
        {Array.from({ length: Math.min(rows, 5) }).map((_, r) => (
          <div
            key={r}
            className="bg-white border border-[#E2E8F0] rounded-xl p-4 shadow-[0_1px_3px_rgba(15,23,42,0.04)] animate-pulse space-y-2.5"
          >
            <div className="flex items-center justify-between gap-3">
              <div className="h-4 w-40 bg-slate-200 rounded" />
              <div className="h-4 w-20 bg-slate-200 rounded" />
            </div>
            <div className="flex items-center gap-2">
              <div className="h-5 w-24 bg-slate-100 rounded-full" />
              <div className="h-5 w-16 bg-slate-100 rounded-full" />
            </div>
            <div className="h-10 bg-slate-100 rounded-lg" />
          </div>
        ))}
      </div>
    </div>
  );
}

export default SkeletonLoader;
