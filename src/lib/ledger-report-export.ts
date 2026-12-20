import { escapeHtml, printHtmlDocumentSafely } from '@/lib/print-engine';
import { downloadPdfBlob, generateReportTablePdfBlob, type ReportPdfColumn } from '@/lib/print-pdf';

export interface LedgerReportExportConfig {
  storeName: string;
  title: string;
  subtitle?: string;
  filterSummary?: string;
  filename: string;
  columns: ReportPdfColumn[];
  rows: string[][];
  totalsRow?: string[];
}

export function buildReportTablePrintHtml(cfg: LedgerReportExportConfig): string {
  const headerCells = cfg.columns
    .map(
      (c) =>
        `<th style="width:${c.widthPct}%;text-align:${c.align.toLowerCase()};">${escapeHtml(c.label)}</th>`
    )
    .join('');

  const bodyRows = cfg.rows
    .map((r) => {
      const tds = cfg.columns
        .map(
          (c, i) =>
            `<td style="text-align:${c.align.toLowerCase()};" class="${c.align === 'RIGHT' ? 'num' : ''}">${escapeHtml(r[i] ?? '')}</td>`
        )
        .join('');
      return `<tr>${tds}</tr>`;
    })
    .join('');

  const footRow =
    cfg.totalsRow && cfg.totalsRow.length > 0
      ? `<tfoot><tr>${cfg.columns
          .map(
            (c, i) =>
              `<th style="text-align:${c.align.toLowerCase()};" class="${c.align === 'RIGHT' ? 'num' : ''}">${escapeHtml(cfg.totalsRow?.[i] ?? '')}</th>`
          )
          .join('')}</tr></tfoot>`
      : '';

  return `
    <style>
      @page { size: A4 portrait; margin: 10mm; }
      body { font-family: Arial, Helvetica, sans-serif; color: #000; background: #fff; font-size: 10.5px; margin: 0; }
      .hdr { border-bottom: 2px solid #000; padding-bottom: 6px; margin-bottom: 8px; display: flex; justify-content: space-between; align-items: flex-end; gap: 12px; }
      .store { font-size: 16px; font-weight: 800; text-transform: uppercase; }
      .title { font-size: 13px; font-weight: 700; text-transform: uppercase; text-align: right; }
      .filters { background: #f5f5f5; border: 1px solid #000; padding: 5px 8px; margin-bottom: 8px; font-size: 9.5px; }
      table { width: 100%; border-collapse: collapse; }
      th, td { border: 1px solid #444; padding: 4px 6px; font-size: 9.5px; }
      thead th { background: #eceff3; font-weight: 700; }
      tfoot th { background: #f5f5f5; font-weight: 800; border-top: 2px solid #000; }
      .num { font-family: monospace; font-variant-numeric: tabular-nums; }
    </style>
    <div class="hdr">
      <div>
        <div class="store">${escapeHtml(cfg.storeName)}</div>
        ${cfg.subtitle ? `<div>${escapeHtml(cfg.subtitle)}</div>` : ''}
      </div>
      <div class="title">${escapeHtml(cfg.title)}</div>
    </div>
    ${cfg.filterSummary ? `<div class="filters"><strong>Filters:</strong> ${escapeHtml(cfg.filterSummary)}</div>` : ''}
    <table>
      <thead><tr>${headerCells}</tr></thead>
      <tbody>${bodyRows}</tbody>
      ${footRow}
    </table>
  `;
}

export async function printLedgerOrReportTable(
  cfg: LedgerReportExportConfig,
  pageSize: 'A4' | 'A5' = 'A4'
): Promise<{ ok: boolean; error?: string }> {
  const html = buildReportTablePrintHtml(cfg);
  return printHtmlDocumentSafely(html, pageSize, cfg.filename);
}

export function exportLedgerOrReportPdf(cfg: LedgerReportExportConfig): void {
  const blob = generateReportTablePdfBlob({
    storeName: cfg.storeName,
    title: cfg.title,
    subtitle: cfg.subtitle,
    filterSummary: cfg.filterSummary,
    columns: cfg.columns,
    rows: cfg.rows,
    totalsRow: cfg.totalsRow,
  });
  downloadPdfBlob(blob, cfg.filename);
}
