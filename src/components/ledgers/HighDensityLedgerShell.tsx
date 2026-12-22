'use client';

import React from 'react';
import { Trash2 } from 'lucide-react';
import { formatINR } from '@/lib/money';

export interface HighDensityLedgerShellProps {
  /** Band 1 — Left (col-span-5): 3 tight single-line rows (Party/Filter, Address/Chips, Contact/Area) */
  band1Left: React.ReactNode;
  /** Band 1 — Middle (col-span-3): 3 tight single-line rows (GSTIN/Scope, Phone, Type/Group) */
  band1Middle: React.ReactNode;
  /** Band 1 — Right (col-span-4): 4 compact single-line right-aligned figures */
  summaryRows: Array<{
    label: string;
    value: string;
    toneClass?: string;
  }>;
  /** Band 2 — Single-row filter & action strip */
  filterBar: React.ReactNode;
  /** Optional inline alert/status banner */
  banner?: React.ReactNode;
  /** Band 3 — Full-height edge-to-edge scrolling table */
  children: React.ReactNode;
  /** Optional ref for the Band 3 scroll container */
  tableScrollRef?: React.RefObject<HTMLDivElement>;
  /** Band 4 — Bottom bar left cluster */
  selectedDeleteCount?: number;
  onDeleteSelected?: () => void;
  deleteShortcutHint?: string;
  /** Band 4 — Bottom bar right split totals */
  taxInvoiceTotalLabel?: string;
  taxInvoiceTotalPaise: number;
  estimateMemoTotalLabel?: string;
  estimateMemoTotalPaise: number;
}

export default function HighDensityLedgerShell({
  band1Left,
  band1Middle,
  summaryRows,
  filterBar,
  banner,
  children,
  tableScrollRef,
  selectedDeleteCount = 0,
  onDeleteSelected,
  deleteShortcutHint = 'F1: All | F3: Select | Del: Delete',
  taxInvoiceTotalLabel = 'Tax Invoice Pending',
  taxInvoiceTotalPaise,
  estimateMemoTotalLabel = 'Estimate Memo Pending',
  estimateMemoTotalPaise,
}: HighDensityLedgerShellProps) {
  return (
    <div className="flex-1 min-h-0 w-full overflow-hidden flex flex-col bg-amber-100/70 text-slate-900">
      {/* BAND 1: Compact Party / Filter Context + Numeric Summary */}
      <div className="bg-amber-100 border-b border-amber-300 px-2.5 py-1.5 shrink-0">
        <div className="grid grid-cols-12 gap-x-3 gap-y-1 items-start">
          <div className="col-span-12 md:col-span-5 min-w-0 space-y-1">
            {band1Left}
          </div>
          <div className="col-span-6 md:col-span-3 min-w-0 space-y-1">
            {band1Middle}
          </div>
          <div className="col-span-6 md:col-span-4 min-w-0 bg-white/80 border border-amber-300 rounded-md px-2.5 py-1 space-y-0.5">
            {summaryRows.map((row) => (
              <div
                key={row.label}
                className="flex items-center justify-between gap-2 text-[15px] font-bold tabular-nums whitespace-nowrap leading-snug"
              >
                <span className="text-slate-600 text-[14px] font-semibold">{row.label}</span>
                <span className={`font-mono ${row.toneClass || 'text-slate-900'}`}>{row.value}</span>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* BAND 2: Single-Row Filter & Action Strip */}
      <div className="bg-amber-200/70 border-b-2 border-amber-400 px-2.5 py-1 shrink-0 flex items-center gap-2 flex-nowrap overflow-x-auto">
        {filterBar}
      </div>

      {banner && <div className="shrink-0">{banner}</div>}

      {/* BAND 3: Full-Height Edge-to-Edge Ledger Table */}
      <div
        ref={tableScrollRef}
        className="flex-1 min-h-0 bg-white overflow-y-auto overflow-x-auto"
      >
        {children}
      </div>

      {/* BAND 4: Slim Pinned Bottom Action & Split-Totals Bar */}
      <div className="shrink-0 bg-slate-200 border-t-2 border-slate-300 px-2.5 py-1.5 flex items-center justify-between gap-2 overflow-hidden">
        <div className="flex items-center gap-2.5 min-w-0">
          {onDeleteSelected && (
            <button
              type="button"
              disabled={selectedDeleteCount === 0}
              onClick={onDeleteSelected}
              className="bg-rose-600 hover:bg-rose-700 disabled:opacity-45 text-white font-bold text-[15px] px-3 py-1 rounded-lg whitespace-nowrap inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Trash2 className="w-4 h-4" />
              <span>
                Delete Bills{selectedDeleteCount > 0 ? ` (${selectedDeleteCount})` : ''}
              </span>
            </button>
          )}
          <span className="text-[13px] xl:text-[14px] font-semibold text-slate-700 whitespace-nowrap truncate">
            {deleteShortcutHint}
          </span>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div className="bg-blue-200 border-2 border-blue-400 text-blue-950 font-extrabold text-[15px] px-3 py-1 rounded-lg whitespace-nowrap tabular-nums font-mono">
            {taxInvoiceTotalLabel}: {formatINR(taxInvoiceTotalPaise)}
          </div>
          <div className="bg-amber-200 border-2 border-amber-400 text-amber-950 font-extrabold text-[15px] px-3 py-1 rounded-lg whitespace-nowrap tabular-nums font-mono">
            {estimateMemoTotalLabel}: {formatINR(estimateMemoTotalPaise)}
          </div>
        </div>
      </div>
    </div>
  );
}
