import Decimal from 'decimal.js';
import { SimplePdfBuilder, formatRsPdf, sanitizePdfText, escapePdfLiteral } from '@/lib/print-pdf';
import { escapeHtml } from '@/lib/print-engine';
import { formatINR } from '@/lib/money';

export interface CashEntryOpenBillInput {
  id: string;
  invoice_number: string;
  invoice_date: string;
  invoice_type: string;
  total_paise: number;
  paid_amount_paise: number;
  due_date?: string | null;
  is_converted?: boolean | null;
  status?: string | null;
}

export interface CashEntryBillRow {
  invoiceId: string;
  refNo: string;
  refDate: string;
  rawDate: string;
  transactionType: string;
  debitAmtPaise: number;
  creditAmtPaise: number;
  balanceDueBeforePaise: number;
  discPct: number;
  adjustAmtPaise: number;
  discountPaise: number;
  closingAmtPaise: number;
  remarks: string;
}

export interface CashEntrySummary {
  netTotalPaise: number;
  totalDebitPaise: number;
  totalPriorCreditPaise: number;
  totalAdjustPaise: number;
  totalDiscountPaise: number;
  differencePaise: number;
  excessOnAccountPaise: number;
  totalClosingPaise: number;
}

export function formatShortDateDDMMYY(raw?: string | null): string {
  const str = String(raw || '').trim();
  if (!str) return '-';
  const ddmmyy = str.match(/^(\d{2})[-/](\d{2})[-/](\d{2})$/);
  if (ddmmyy) return `${ddmmyy[1]}/${ddmmyy[2]}/${ddmmyy[3]}`;
  const ddmmyyyy = str.match(/^(\d{2})[-/](\d{2})[-/](\d{4})$/);
  if (ddmmyyyy) return `${ddmmyyyy[1]}/${ddmmyyyy[2]}/${ddmmyyyy[3].slice(-2)}`;
  const iso = str.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (iso) return `${iso[3]}/${iso[2]}/${iso[1].slice(-2)}`;
  return str;
}

export function buildInitialCashEntryRows(
  bills: CashEntryOpenBillInput[],
  existingAllocations?: Array<{
    invoice_id: string;
    adjust_paise: number;
    discount_percent?: number;
    discount_paise?: number;
    remarks?: string | null;
  }>
): CashEntryBillRow[] {
  const allocMap = new Map<string, { adjust: number; discPct: number; disc: number; remarks: string }>();
  for (const a of existingAllocations || []) {
    allocMap.set(a.invoice_id, {
      adjust: Math.max(0, Math.round(Number(a.adjust_paise || 0))),
      discPct: Number(a.discount_percent || 0),
      disc: Math.max(0, Math.round(Number(a.discount_paise || 0))),
      remarks: String(a.remarks || ''),
    });
  }

  return [...bills]
    .filter((b) => {
      if (b.status === 'CANCELLED' || b.status === 'VOIDED' || b.is_converted) return false;
      const due = Math.max(0, Math.round(Number(b.total_paise || 0) - Number(b.paid_amount_paise || 0)));
      return due > 0 || allocMap.has(b.id);
    })
    .sort((a, b) => {
      const dateCmp = String(a.invoice_date || '').localeCompare(String(b.invoice_date || ''));
      if (dateCmp !== 0) return dateCmp;
      return String(a.invoice_number || '').localeCompare(String(b.invoice_number || ''));
    })
    .map((b) => {
      const total = Math.max(0, Math.round(Number(b.total_paise || 0)));
      const priorPaid = Math.max(0, Math.min(total, Math.round(Number(b.paid_amount_paise || 0))));
      const prevAlloc = allocMap.get(b.id);
      const dueBefore = Math.max(0, total - priorPaid);
      const adj = prevAlloc ? Math.min(dueBefore, prevAlloc.adjust) : 0;
      const disc = prevAlloc ? Math.min(Math.max(0, dueBefore - adj), prevAlloc.disc) : 0;
      const closing = Math.max(0, dueBefore - adj - disc);
      return {
        invoiceId: b.id,
        refNo: b.invoice_number,
        refDate: formatShortDateDDMMYY(b.invoice_date),
        rawDate: b.invoice_date,
        transactionType:
          b.invoice_type === 'PAKKA_GST'
            ? 'Tax Invoice'
            : b.invoice_type === 'OPENING_BILL'
              ? 'Opening Bill'
              : 'Estimate Memo',
        debitAmtPaise: total,
        creditAmtPaise: priorPaid,
        balanceDueBeforePaise: dueBefore,
        discPct: prevAlloc ? prevAlloc.discPct : 0,
        adjustAmtPaise: adj,
        discountPaise: disc,
        closingAmtPaise: closing,
        remarks: prevAlloc ? prevAlloc.remarks : '',
      };
    });
}

/**
 * FIFO auto-allocation: distributes netTotalPaise across unpaid rows in oldest-date-first order.
 * If a row already specifies a valid Disc% (0..99.99), computes settlement discount proportionally
 * via Decimal.js ROUND_HALF_UP so cash adjusted + discount never exceeds remaining bill due.
 */
export function allocateReceiptFifo(
  rows: CashEntryBillRow[],
  netTotalPaise: number
): CashEntryBillRow[] {
  let remainingNet = new Decimal(Math.max(0, Math.round(netTotalPaise || 0)));

  return rows.map((row) => {
    const due = Math.max(0, Math.round(row.balanceDueBeforePaise || 0));
    if (due <= 0 || remainingNet.lte(0)) {
      return {
        ...row,
        adjustAmtPaise: 0,
        discountPaise: 0,
        closingAmtPaise: due,
      };
    }

    const pct = Math.max(0, Math.min(99.99, Number(row.discPct || 0)));
    let discPaise = 0;
    let adjPaise = 0;

    if (pct > 0) {
      const fullDiscPaise = new Decimal(due)
        .mul(pct)
        .div(100)
        .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
        .toNumber();
      const netRequiredToClear = Math.max(0, due - fullDiscPaise);
      if (remainingNet.gte(netRequiredToClear)) {
        adjPaise = netRequiredToClear;
        discPaise = fullDiscPaise;
      } else {
        adjPaise = Math.min(due, remainingNet.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber());
        const propDisc = new Decimal(adjPaise)
          .mul(pct)
          .div(100 - pct)
          .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
          .toNumber();
        discPaise = Math.max(0, Math.min(due - adjPaise, propDisc));
      }
    } else {
      adjPaise = Math.min(due, remainingNet.toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toNumber());
      discPaise = 0;
    }

    remainingNet = remainingNet.minus(adjPaise);
    const closing = Math.max(0, due - adjPaise - discPaise);
    return {
      ...row,
      adjustAmtPaise: adjPaise,
      discountPaise: discPaise,
      closingAmtPaise: closing,
    };
  });
}

export function applyRowManualDiscPct(
  rows: CashEntryBillRow[],
  rowIndex: number,
  nextDiscPct: number,
  netTotalPaise: number
): CashEntryBillRow[] {
  const safePct = Math.max(0, Math.min(100, Number.isFinite(nextDiscPct) ? nextDiscPct : 0));
  const otherAdjustedSum = rows.reduce(
    (sum, r, i) => (i === rowIndex ? sum : sum + Math.max(0, r.adjustAmtPaise || 0)),
    0
  );
  const availableNet = Math.max(0, Math.round(netTotalPaise || 0) - otherAdjustedSum);

  return rows.map((row, idx) => {
    if (idx !== rowIndex) return row;
    const due = Math.max(0, row.balanceDueBeforePaise || 0);
    const discPaise = new Decimal(due)
      .mul(safePct)
      .div(100)
      .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
      .toNumber();
    const maxPayableOnBill = Math.max(0, due - discPaise);
    const currentAdj = Math.max(0, row.adjustAmtPaise || 0);
    const nextAdj =
      currentAdj === 0 && availableNet > 0
        ? Math.min(maxPayableOnBill, availableNet)
        : Math.min(maxPayableOnBill, currentAdj);
    const closing = Math.max(0, due - nextAdj - discPaise);
    return {
      ...row,
      discPct: safePct,
      discountPaise: discPaise,
      adjustAmtPaise: nextAdj,
      closingAmtPaise: closing,
    };
  });
}

export function applyRowManualAdjust(
  rows: CashEntryBillRow[],
  rowIndex: number,
  nextAdjustPaise: number
): CashEntryBillRow[] {
  return rows.map((row, idx) => {
    if (idx !== rowIndex) return row;
    const due = Math.max(0, row.balanceDueBeforePaise || 0);
    const disc = Math.max(0, row.discountPaise || 0);
    const clampedAdj = Math.max(0, Math.min(Math.max(0, due - disc), Math.round(nextAdjustPaise || 0)));
    return {
      ...row,
      adjustAmtPaise: clampedAdj,
      closingAmtPaise: Math.max(0, due - clampedAdj - disc),
    };
  });
}

/**
 * Manual checkbox toggle on Cash Entry:
 * - Checked: fills row AdjustAmt with min(rowRemainingDue, remainingUnallocatedNetTotal) using exact integer paise.
 * - Unchecked: resets row AdjustAmt, Disc%, and Discount back to 0.
 */
export function toggleCashEntryRowSelection(
  rows: CashEntryBillRow[],
  rowIndex: number,
  checked: boolean,
  netTotalPaise: number
): CashEntryBillRow[] {
  const safeNet = new Decimal(Math.max(0, Math.round(netTotalPaise || 0)));
  const allocatedElsewhere = rows.reduce((sum, r, i) => {
    if (i === rowIndex) return sum;
    return sum.plus(Math.max(0, Math.round(r.adjustAmtPaise || 0)));
  }, new Decimal(0));
  const remainingUnallocated = Decimal.max(0, safeNet.minus(allocatedElsewhere))
    .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
    .toNumber();

  return rows.map((row, idx) => {
    if (idx !== rowIndex) return row;
    const due = Math.max(0, Math.round(row.balanceDueBeforePaise || 0));
    if (!checked) {
      return {
        ...row,
        discPct: 0,
        discountPaise: 0,
        adjustAmtPaise: 0,
        closingAmtPaise: due,
      };
    }

    const pct = Math.max(0, Math.min(99.99, Number(row.discPct || 0)));
    let discPaise = Math.max(0, Math.round(row.discountPaise || 0));
    if (pct > 0 && discPaise === 0) {
      discPaise = new Decimal(due)
        .mul(pct)
        .div(100)
        .toDecimalPlaces(0, Decimal.ROUND_HALF_UP)
        .toNumber();
    }
    const remainingDue = Math.max(0, due - discPaise);
    const adjPaise = Math.min(remainingDue, remainingUnallocated);
    return {
      ...row,
      adjustAmtPaise: adjPaise,
      discountPaise: discPaise,
      closingAmtPaise: Math.max(0, due - adjPaise - discPaise),
    };
  });
}

export function computeReceiptSummary(
  rows: CashEntryBillRow[],
  netTotalPaise: number
): CashEntrySummary {
  const safeNet = Math.max(0, Math.round(netTotalPaise || 0));
  let totalDebitPaise = 0;
  let totalPriorCreditPaise = 0;
  let totalAdjustPaise = 0;
  let totalDiscountPaise = 0;
  let totalClosingPaise = 0;

  for (const r of rows) {
    totalDebitPaise += Math.max(0, Math.round(r.debitAmtPaise || 0));
    totalPriorCreditPaise += Math.max(0, Math.round(r.creditAmtPaise || 0));
    totalAdjustPaise += Math.max(0, Math.round(r.adjustAmtPaise || 0));
    totalDiscountPaise += Math.max(0, Math.round(r.discountPaise || 0));
    totalClosingPaise += Math.max(0, Math.round(r.closingAmtPaise || 0));
  }

  const differencePaise = safeNet - totalAdjustPaise;
  const excessOnAccountPaise = Math.max(0, differencePaise);

  return {
    netTotalPaise: safeNet,
    totalDebitPaise,
    totalPriorCreditPaise,
    totalAdjustPaise,
    totalDiscountPaise,
    differencePaise,
    excessOnAccountPaise,
    totalClosingPaise,
  };
}

export function buildReceiptVoucherPrintHtml(params: {
  storeName: string;
  receiptNumber: string;
  receiptDate: string;
  partyName: string;
  partyAddress?: string;
  partyPhone?: string;
  paymentMode: string;
  narration?: string;
  rows: CashEntryBillRow[];
  summary: CashEntrySummary;
}): string {
  const allocatedRows = params.rows.filter((r) => r.adjustAmtPaise > 0 || r.discountPaise > 0);
  const rowsHtml = allocatedRows
    .map(
      (r) => `
      <tr>
        <td>${escapeHtml(r.refNo)}</td>
        <td>${escapeHtml(r.refDate)}</td>
        <td>${escapeHtml(r.transactionType)}</td>
        <td class="num">${formatINR(r.debitAmtPaise)}</td>
        <td class="num">${formatINR(r.adjustAmtPaise)}</td>
        <td class="num">${r.discountPaise > 0 ? formatINR(r.discountPaise) : '-'}</td>
        <td class="num"><strong>${formatINR(r.closingAmtPaise)}</strong></td>
      </tr>`
    )
    .join('');

  return `
    <style>
      @page { size: A5 portrait; margin: 8mm; }
      body { font-family: Arial, Helvetica, sans-serif; color: #000; background: #fff; font-size: 11px; margin: 0; }
      .hdr { display: flex; justify-content: space-between; align-items: flex-start; border-bottom: 2px solid #000; padding-bottom: 6px; margin-bottom: 8px; }
      .store { font-size: 16px; font-weight: 800; text-transform: uppercase; }
      .title { font-size: 13px; font-weight: 700; text-transform: uppercase; }
      .box { border: 1px solid #000; background: #f5f5f5; padding: 6px 8px; margin-bottom: 8px; display: flex; justify-content: space-between; gap: 10px; }
      table { width: 100%; border-collapse: collapse; margin-bottom: 8px; }
      th, td { border: 1px solid #333; padding: 4px 5px; font-size: 10px; }
      th { background: #efefef; text-align: left; font-weight: 700; }
      .num { text-align: right; font-variant-numeric: tabular-nums; font-family: monospace; }
      .summary { border: 1.5px solid #000; background: #f5f5f5; padding: 7px 10px; display: flex; justify-content: space-between; flex-wrap: wrap; gap: 8px; font-size: 11px; }
    </style>
    <div class="hdr">
      <div>
        <div class="store">${escapeHtml(params.storeName)}</div>
        <div class="title">Receipt / Cash Entry Voucher</div>
      </div>
      <div style="text-align:right;font-family:monospace;">
        <div><strong>Receipt No:</strong> ${escapeHtml(params.receiptNumber)}</div>
        <div><strong>Date:</strong> ${escapeHtml(formatShortDateDDMMYY(params.receiptDate))}</div>
        <div><strong>Mode:</strong> ${escapeHtml(params.paymentMode)}</div>
      </div>
    </div>
    <div class="box">
      <div>
        <div style="font-weight:700;font-size:12px;">${escapeHtml(params.partyName)}</div>
        ${params.partyAddress ? `<div>${escapeHtml(params.partyAddress)}</div>` : ''}
        ${params.partyPhone ? `<div style="font-family:monospace;">Ph: ${escapeHtml(params.partyPhone)}</div>` : ''}
      </div>
      <div style="text-align:right;">
        <div style="font-size:10px;text-transform:uppercase;">Net Received (Cr)</div>
        <div style="font-size:15px;font-weight:800;font-family:monospace;">${formatINR(params.summary.netTotalPaise)}</div>
      </div>
    </div>
    ${
      allocatedRows.length > 0
        ? `<table>
      <thead>
        <tr>
          <th>RefNo</th>
          <th>Date</th>
          <th>Type</th>
          <th class="num">Bill Amt</th>
          <th class="num">Adjusted</th>
          <th class="num">Discount</th>
          <th class="num">Closing</th>
        </tr>
      </thead>
      <tbody>${rowsHtml}</tbody>
    </table>`
        : '<div style="padding:8px;border:1px solid #ccc;margin-bottom:8px;">Adjusted as On-Account Credit</div>'
    }
    <div class="summary">
      <div><strong>Adjusted:</strong> ${formatINR(params.summary.totalAdjustPaise)}</div>
      <div><strong>Discount:</strong> ${formatINR(params.summary.totalDiscountPaise)}</div>
      <div><strong>Excess / On-Account:</strong> ${formatINR(params.summary.excessOnAccountPaise)}</div>
      <div><strong>Total Net (Cr):</strong> ${formatINR(params.summary.netTotalPaise)}</div>
    </div>
    ${params.narration ? `<div style="margin-top:6px;"><strong>Narration:</strong> ${escapeHtml(params.narration)}</div>` : ''}
  `;
}

export function generateReceiptVoucherPdfBlob(params: {
  storeName: string;
  receiptNumber: string;
  receiptDate: string;
  partyName: string;
  partyAddress?: string;
  partyPhone?: string;
  paymentMode: string;
  narration?: string;
  rows: CashEntryBillRow[];
  summary: CashEntrySummary;
}): Blob {
  const doc = new SimplePdfBuilder('A5');
  const m = doc.margin;
  const cw = doc.contentWidth;

  doc.drawText(sanitizePdfText(params.storeName).toUpperCase(), m, doc.y + 12, { fontSize: 12, bold: true });
  doc.drawText('PAYMENT RECEIPT VOUCHER', m, doc.y + 23, { fontSize: 8.5, bold: true });
  doc.drawText(`Receipt No: ${sanitizePdfText(params.receiptNumber)}`, m + cw * 0.5, doc.y + 11, {
    fontSize: 8,
    bold: true,
    align: 'RIGHT',
    boxWidth: cw * 0.5,
  });
  doc.drawText(
    `Date: ${formatShortDateDDMMYY(params.receiptDate)} | Mode: ${sanitizePdfText(params.paymentMode)}`,
    m + cw * 0.5,
    doc.y + 21,
    { fontSize: 7.2, align: 'RIGHT', boxWidth: cw * 0.5 }
  );
  doc.y += 28;
  doc.drawLine(m, doc.y, m + cw, doc.y, 0.9);
  doc.y += 5;

  doc.drawRect(m, doc.y, cw, 34, { fill: [0.96, 0.96, 0.96], stroke: [0, 0, 0], lineWidth: 0.6 });
  doc.drawText(sanitizePdfText(params.partyName), m + 6, doc.y + 11, { fontSize: 9, bold: true });
  if (params.partyAddress) {
    doc.drawText(sanitizePdfText(params.partyAddress).slice(0, 62), m + 6, doc.y + 21, { fontSize: 7 });
  }
  if (params.partyPhone) {
    doc.drawText(`Ph: ${sanitizePdfText(params.partyPhone)}`, m + 6, doc.y + 30, { fontSize: 7 });
  }
  doc.drawText('NET RECEIVED (CR)', m + cw * 0.55, doc.y + 11, {
    fontSize: 7,
    bold: true,
    align: 'RIGHT',
    boxWidth: cw * 0.45 - 6,
  });
  doc.drawText(formatRsPdf(params.summary.netTotalPaise, true), m + cw * 0.55, doc.y + 24, {
    fontSize: 10.5,
    bold: true,
    align: 'RIGHT',
    boxWidth: cw * 0.45 - 6,
  });
  doc.y += 42;

  const allocated = params.rows.filter((r) => r.adjustAmtPaise > 0 || r.discountPaise > 0);
  if (allocated.length > 0) {
    const cols = [
      { label: 'RefNo', w: cw * 0.2, a: 'LEFT' as const },
      { label: 'Date', w: cw * 0.14, a: 'LEFT' as const },
      { label: 'Type', w: cw * 0.18, a: 'LEFT' as const },
      { label: 'Bill Amt', w: cw * 0.16, a: 'RIGHT' as const },
      { label: 'Adjusted', w: cw * 0.16, a: 'RIGHT' as const },
      { label: 'Closing', w: cw * 0.16, a: 'RIGHT' as const },
    ];
    doc.drawRect(m, doc.y, cw, 15, { fill: [0.94, 0.94, 0.94], stroke: [0, 0, 0], lineWidth: 0.5 });
    let cx = m;
    for (const c of cols) {
      doc.drawText(c.label, cx + 2, doc.y + 10.5, { fontSize: 7, bold: true, align: c.a, boxWidth: c.w - 4 });
      cx += c.w;
    }
    doc.y += 15;

    for (const r of allocated) {
      if (doc.remainingHeight(55) < 16) {
        doc.startPage();
      }
      doc.drawRect(m, doc.y, cw, 15, { stroke: [0.8, 0.8, 0.8], lineWidth: 0.35 });
      const vals = [
        r.refNo,
        r.refDate,
        r.transactionType,
        formatRsPdf(r.debitAmtPaise, false),
        formatRsPdf(r.adjustAmtPaise, false),
        formatRsPdf(r.closingAmtPaise, false),
      ];
      cx = m;
      for (let i = 0; i < cols.length; i++) {
        doc.drawText(sanitizePdfText(vals[i]).slice(0, 22), cx + 2, doc.y + 10.5, {
          fontSize: 7,
          align: cols[i].a,
          boxWidth: cols[i].w - 4,
        });
        cx += cols[i].w;
      }
      doc.y += 15;
    }
    doc.y += 6;
  }

  doc.drawRect(m, doc.y, cw, 28, { fill: [0.95, 0.95, 0.95], stroke: [0, 0, 0], lineWidth: 0.9 });
  doc.drawText(
    `Adjusted: ${formatRsPdf(params.summary.totalAdjustPaise)}   |   Discount: ${formatRsPdf(params.summary.totalDiscountPaise)}   |   On-Account: ${formatRsPdf(params.summary.excessOnAccountPaise)}`,
    m + 6,
    doc.y + 11,
    { fontSize: 7.2, bold: true }
  );
  if (params.narration) {
    doc.drawText(`Narration: ${sanitizePdfText(params.narration).slice(0, 72)}`, m + 6, doc.y + 22, { fontSize: 7 });
  }

  const bytes = doc.buildBytes((p: number, t: number) => [
    `0.400 0.450 0.540 rg BT /F1 7.0 Tf 1 0 0 1 ${(doc.width - m - 50).toFixed(2)} ${(12).toFixed(2)} Tm (${escapePdfLiteral(`Page ${p} of ${t}`)}) Tj ET`,
  ]);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: 'application/pdf' });
}
