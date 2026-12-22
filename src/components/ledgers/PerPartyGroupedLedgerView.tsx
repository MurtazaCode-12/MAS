'use client';

import React from 'react';
import { ExternalLink, Trash2 } from 'lucide-react';
import { formatINR } from '@/lib/money';
import type { PerPartyGroupedLedgerResult, PerPartyGroupedVoucherRow } from '@/lib/ledger-utils';
import type { LedgerReportExportConfig } from '@/lib/ledger-report-export';

interface PerPartyGroupedLedgerViewProps {
  data: PerPartyGroupedLedgerResult;
  onOpenInvoice: (invoiceId: string) => void;
  selectedMemoIds?: Set<string>;
  onToggleMemo?: (invoiceId: string) => void;
  onDeleteSelected?: () => void;
  emptyMessage?: string;
}

export function buildPerPartyGroupedExportConfig(params: {
  storeName: string;
  title: string;
  subtitle: string;
  filterSummary: string;
  filename: string;
  data: PerPartyGroupedLedgerResult;
}): LedgerReportExportConfig {
  const { storeName, title, subtitle, filterSummary, filename, data } = params;
  const rows: string[][] = [];

  for (const grp of data.groups) {
    rows.push([
      `PARTY: ${grp.partyName}`,
      grp.areaName || '-',
      'GROUP HEADER',
      '',
      '',
      '',
      '',
    ]);

    for (const r of grp.taxInvoices) {
      rows.push([
        r.refNo,
        r.dateDDMMYY,
        'Tax Invoice',
        formatINR(r.billAmtPaise),
        formatINR(r.paidPaise),
        formatINR(r.pendingBalancePaise),
        r.remarks || '-',
      ]);
    }
    if (grp.taxInvoices.length > 0) {
      rows.push([
        '',
        '',
        `Party Tax Invoice Total (${grp.taxInvoices.length})`,
        formatINR(grp.taxBilledPaise),
        formatINR(grp.taxPaidPaise),
        formatINR(grp.taxPendingPaise),
        '',
      ]);
    }

    for (const r of grp.estimateMemos) {
      rows.push([
        r.refNo,
        r.dateDDMMYY,
        r.isConverted ? 'Estimate Memo (Converted)' : 'Estimate Memo',
        formatINR(r.billAmtPaise),
        formatINR(r.paidPaise),
        formatINR(r.pendingBalancePaise),
        r.remarks || '-',
      ]);
    }
    if (grp.estimateMemos.length > 0) {
      rows.push([
        '',
        '',
        `Party Estimate Memo Total (${grp.estimateMemos.length})`,
        formatINR(grp.memoBilledPaise),
        formatINR(grp.memoPaidPaise),
        formatINR(grp.memoPendingPaise),
        '',
      ]);
    }
  }

  return {
    storeName,
    title,
    subtitle,
    filterSummary: `${filterSummary} | Tax Pending: ${formatINR(data.grandTaxPendingPaise)} | Memo Pending: ${formatINR(data.grandMemoPendingPaise)}`,
    filename,
    columns: [
      { label: 'RefNo', widthPct: 14, align: 'LEFT' },
      { label: 'RefDate', widthPct: 11, align: 'LEFT' },
      { label: 'Transaction Type', widthPct: 24, align: 'LEFT' },
      { label: 'Billed Rs.', widthPct: 13, align: 'RIGHT' },
      { label: 'Paid Rs.', widthPct: 13, align: 'RIGHT' },
      { label: 'Pending Rs.', widthPct: 13, align: 'RIGHT' },
      { label: 'Remarks', widthPct: 12, align: 'LEFT' },
    ],
    rows,
    totalsRow: [
      'GRAND TOTAL',
      '',
      `Tax: ${formatINR(data.grandTaxPendingPaise)} | Memo: ${formatINR(data.grandMemoPendingPaise)}`,
      formatINR(data.grandTaxBilledPaise + data.grandMemoBilledPaise),
      formatINR(data.grandTaxPaidPaise + data.grandMemoPaidPaise),
      formatINR(data.grandTaxPendingPaise + data.grandMemoPendingPaise),
      '',
    ],
  };
}

export default function PerPartyGroupedLedgerView({
  data,
  onOpenInvoice,
  selectedMemoIds,
  onToggleMemo,
  onDeleteSelected,
  emptyMessage = 'No bills or memos matched your filter.',
}: PerPartyGroupedLedgerViewProps) {
  const renderVoucherRow = (row: PerPartyGroupedVoucherRow) => {
    const canDelete = row.isMemo && !row.isConverted && Boolean(onToggleMemo);
    const isSelected = Boolean(selectedMemoIds?.has(row.invoiceId));
    return (
      <tr
        key={row.invoiceId}
        className={`text-[16px] font-semibold transition-colors ${
          isSelected
            ? 'bg-rose-100'
            : row.isConverted
              ? 'bg-slate-100/80 text-slate-500'
              : !row.isMemo
                ? 'bg-blue-100/90 hover:bg-blue-100 text-slate-900'
                : 'bg-amber-100/80 hover:bg-amber-100 text-slate-900'
        }`}
      >
        {onToggleMemo && (
          <td className="py-2 px-2 text-center">
            {canDelete ? (
              <input
                type="checkbox"
                checked={isSelected}
                onChange={() => onToggleMemo(row.invoiceId)}
                className="w-4 h-4 accent-[#DC2626] cursor-pointer"
                title="Select Estimate Memo for deletion"
              />
            ) : (
              <span className="text-xs text-slate-300">—</span>
            )}
          </td>
        )}
        <td className="py-2 px-3 font-mono font-bold">
          <button
            type="button"
            onClick={() => onOpenInvoice(row.invoiceId)}
            className="inline-flex items-center gap-1 text-blue-700 hover:underline cursor-pointer"
          >
            <span>{row.refNo}</span>
            <ExternalLink className="w-3.5 h-3.5" />
          </button>
        </td>
        <td className="py-2 px-3 font-mono text-[15px] text-slate-700">{row.dateDDMMYY}</td>
        <td className="py-2 px-3">
          <span
            className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded text-[14px] font-bold ${
              !row.isMemo
                ? 'bg-blue-200 text-blue-950 border border-blue-300'
                : 'bg-amber-200 text-amber-950 border border-amber-300'
            }`}
          >
            {row.isMemo ? 'Estimate Memo' : 'Tax Invoice'}
          </span>
          {row.isConverted && (
            <span className="ml-2 px-2 py-0.5 rounded bg-slate-200 text-slate-700 text-[13px] font-bold">
              {row.remarks || 'Converted'}
            </span>
          )}
        </td>
        <td className="py-2 px-3 text-right font-mono tabular-nums text-slate-900">
          {formatINR(row.billAmtPaise)}
        </td>
        <td className="py-2 px-3 text-right font-mono tabular-nums text-emerald-800">
          {formatINR(row.paidPaise)}
        </td>
        <td className="py-2 px-3 text-right font-mono tabular-nums font-extrabold text-amber-900">
          {row.isConverted ? '₹0.00' : formatINR(row.pendingBalancePaise)}
        </td>
        <td className="py-2 px-3 text-[14px] text-slate-700 truncate max-w-[200px]">
          {row.remarks || '—'}
        </td>
      </tr>
    );
  };

  return (
    <div className="space-y-3">
      {selectedMemoIds && selectedMemoIds.size > 0 && onDeleteSelected && (
        <div className="flex items-center justify-between px-4 py-2 bg-rose-50 border-2 border-rose-300 rounded-xl">
          <span className="text-[15px] font-bold text-rose-900">
            {selectedMemoIds.size} Estimate Memo{selectedMemoIds.size === 1 ? '' : 's'} selected
          </span>
          <button
            type="button"
            onClick={onDeleteSelected}
            className="h-9 px-4 bg-[#DC2626] hover:bg-[#B91C1C] text-white rounded-lg text-[15px] font-bold inline-flex items-center gap-1.5 cursor-pointer"
          >
            <Trash2 className="w-4 h-4" />
            <span>Delete Bills ({selectedMemoIds.size})</span>
          </button>
        </div>
      )}

      <div className="w-full">
        <table className="w-full text-left border-collapse">
          <thead className="sticky top-0 z-10 bg-amber-200 border-b-2 border-amber-400 text-slate-900 text-[15px] font-bold">
            <tr>
              {onToggleMemo && <th className="py-1.5 px-2 w-10 text-center">Sel</th>}
              <th className="py-1.5 px-2.5 w-32">RefNo</th>
              <th className="py-1.5 px-2.5 w-24">RefDate</th>
              <th className="py-1.5 px-2.5">Transaction Type</th>
              <th className="py-1.5 px-2.5 text-right w-32">Debit / Billed (₹)</th>
              <th className="py-1.5 px-2.5 text-right w-32">Credit / Paid (₹)</th>
              <th className="py-1.5 px-2.5 text-right w-36">Closing / Pending (₹)</th>
              <th className="py-1.5 px-2.5 w-40">Remarks</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {data.groups.length === 0 ? (
              <tr>
                <td colSpan={onToggleMemo ? 8 : 7} className="py-8 text-center text-[16px] font-semibold text-slate-500">
                  {emptyMessage}
                </td>
              </tr>
            ) : (
              data.groups.map((grp) => (
                <React.Fragment key={grp.partyId}>
                  <tr className="bg-slate-200/85 border-y-2 border-slate-300">
                    <td colSpan={onToggleMemo ? 8 : 7} className="py-2 px-3 text-[17px] font-extrabold text-slate-950">
                      <span>{grp.partyName}</span>
                      {grp.areaName && grp.areaName !== 'Unassigned' && (
                        <span className="ml-2 text-[14px] font-semibold text-slate-600">
                          ({grp.areaName})
                        </span>
                      )}
                    </td>
                  </tr>

                  {grp.taxInvoices.map(renderVoucherRow)}
                  {grp.taxInvoices.length > 0 && (
                    <tr className="bg-blue-200/80 border-b border-blue-300 text-[15px] font-bold text-blue-950">
                      <td colSpan={onToggleMemo ? 4 : 3} className="py-1.5 px-2.5 text-right">
                        Party Tax Invoice Total ({grp.taxInvoices.length})
                      </td>
                      <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">
                        {formatINR(grp.taxBilledPaise)}
                      </td>
                      <td className="py-1.5 px-2.5 text-right font-mono tabular-nums text-emerald-900">
                        {formatINR(grp.taxPaidPaise)}
                      </td>
                      <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">
                        {formatINR(grp.taxPendingPaise)}
                      </td>
                      <td className="py-1.5 px-2.5" />
                    </tr>
                  )}

                  {grp.estimateMemos.map(renderVoucherRow)}
                  {grp.estimateMemos.length > 0 && (
                    <tr className="bg-amber-200/80 border-b-2 border-amber-400 text-[15px] font-bold text-amber-950">
                      <td colSpan={onToggleMemo ? 4 : 3} className="py-1.5 px-2.5 text-right">
                        Party Estimate Memo Total ({grp.estimateMemos.length})
                      </td>
                      <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">
                        {formatINR(grp.memoBilledPaise)}
                      </td>
                      <td className="py-1.5 px-2.5 text-right font-mono tabular-nums text-emerald-900">
                        {formatINR(grp.memoPaidPaise)}
                      </td>
                      <td className="py-1.5 px-2.5 text-right font-mono tabular-nums">
                        {formatINR(grp.memoPendingPaise)}
                      </td>
                      <td className="py-1.5 px-2.5" />
                    </tr>
                  )}
                </React.Fragment>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
