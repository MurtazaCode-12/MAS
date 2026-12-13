/**
 * Pure TypeScript, Zero-Dependency Multi-Page A4 / A5 PDF 1.4 Engine.
 *
 * Guarantees:
 * - Exact millimeter templates: A4 (210x297mm) and A5 (148x210mm)
 * - Uses built-in WinAnsi Helvetica / Helvetica-Bold with strict `Rs.` currency formatting
 *   (zero corrupted Unicode `₹` glyphs)
 * - Strict No-Marathi print guarantee (English commercial fields only)
 * - Multi-page pagination with repeated table headers across 25-100+ items
 * - Indian numbering Amount in Words (Lakhs / Crores)
 */

import type { BillPrintData } from './printer';
import { computePercentagePaise, splitIntraStateGstPaise, toRupees } from './money';
import type { EscPosStoreInfo } from './escpos-builder';

export type PdfPageFormat = 'A4' | 'A5';

export interface LedgerStatementRow {
  transaction_date: string;
  document_number: string;
  document_type: string;
  description: string;
  debit_paise: number;
  credit_paise: number;
  running_balance_paise: number;
}

export interface LedgerPendingBillRow {
  docNumber: string;
  billDate: string;
  dueDate?: string;
  docType?: string;
  totalPaise: number;
  paidPaise?: number;
  balanceDuePaise: number;
  overdueDays?: number;
}

export interface LedgerPdfInput {
  store: EscPosStoreInfo;
  partyName: string;
  partyLegalName?: string;
  partyAcCode?: string;
  partyPhone?: string;
  partyGstin?: string;
  partyAddress?: string;
  scopeLabel: string;
  fromDate: string;
  toDate: string;
  openingBalancePaise: number;
  closingBalancePaise: number;
  totalDebitsPaise: number;
  totalCreditsPaise: number;
  entries: LedgerStatementRow[];
  pendingBills?: LedgerPendingBillRow[];
}

export function sanitizePdfText(input?: string | null): string {
  if (!input) return '';
  return String(input)
    .replace(/₹/g, 'Rs. ')
    .replace(/[—–]/g, '-')
    .replace(/[•·]/g, '*')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, '...')
    // Keep strictly printable WinAnsi/ASCII characters so Helvetica never renders garbled bytes
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function escapePdfLiteral(text: string): string {
  return sanitizePdfText(text)
    .replace(/\\/g, '\\\\')
    .replace(/\(/g, '\\(')
    .replace(/\)/g, '\\)');
}

export function formatRsPdf(paise: number | null | undefined, withPrefix: boolean = true): string {
  const num = Number(paise || 0);
  const absStr = toRupees(Math.abs(num));
  const [intPart, decPart] = absStr.split('.');
  const indianInt =
    intPart.length > 3
      ? intPart.slice(0, intPart.length - 3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') +
        ',' +
        intPart.slice(intPart.length - 3)
      : intPart;
  const sign = num < 0 ? '-' : '';
  return withPrefix ? `${sign}Rs. ${indianInt}.${decPart}` : `${sign}${indianInt}.${decPart}`;
}

// ============================================================================
// INDIAN NUMBERING AMOUNT IN WORDS (LAKHS / CRORES)
// ============================================================================

const ONES = [
  '',
  'One',
  'Two',
  'Three',
  'Four',
  'Five',
  'Six',
  'Seven',
  'Eight',
  'Nine',
  'Ten',
  'Eleven',
  'Twelve',
  'Thirteen',
  'Fourteen',
  'Fifteen',
  'Sixteen',
  'Seventeen',
  'Eighteen',
  'Nineteen',
];
const TENS = ['', '', 'Twenty', 'Thirty', 'Forty', 'Fifty', 'Sixty', 'Seven' + 'ty', 'Eighty', 'Ninety'];

function twoDigitsToWords(n: number): string {
  if (n < 20) return ONES[n];
  const t = Math.floor(n / 10);
  const o = n % 10;
  return `${TENS[t]}${o > 0 ? ' ' + ONES[o] : ''}`.trim();
}

function intToIndianWords(n: number): string {
  const num = Math.floor(Math.abs(n));
  if (num === 0) return 'Zero';

  const crore = Math.floor(num / 10000000);
  const lakh = Math.floor((num % 10000000) / 100000);
  const thousand = Math.floor((num % 100000) / 1000);
  const hundred = Math.floor((num % 1000) / 100);
  const rest = num % 100;

  const parts: string[] = [];
  if (crore > 0) parts.push(`${intToIndianWords(crore)} Crore`);
  if (lakh > 0) parts.push(`${twoDigitsToWords(lakh)} Lakh`);
  if (thousand > 0) parts.push(`${twoDigitsToWords(thousand)} Thousand`);
  if (hundred > 0) parts.push(`${ONES[hundred]} Hundred`);
  if (rest > 0) parts.push(twoDigitsToWords(rest));
  return parts.join(' ').trim();
}

export function amountInIndianWords(paise: number | null | undefined): string {
  const total = Math.max(0, Math.round(Number(paise || 0)));
  const rupees = Math.floor(total / 100);
  const remPaise = total % 100;
  const rupeePart = `Rupees ${intToIndianWords(rupees)}`;
  if (remPaise > 0) {
    return `${rupeePart} and ${twoDigitsToWords(remPaise)} Paise Only`;
  }
  return `${rupeePart} Only`;
}

// Approximate Helvetica glyph width estimation (points at given fontSize)
function estimateTextWidth(text: string, fontSize: number, bold: boolean = false): number {
  let units = 0;
  const clean = sanitizePdfText(text);
  for (let i = 0; i < clean.length; i++) {
    const c = clean[i];
    if ('il.,:|! '.includes(c)) units += 0.28;
    else if ('mwMW'.includes(c)) units += 0.78;
    else if (c >= 'A' && c <= 'Z') units += 0.64;
    else if (c >= '0' && c <= '9') units += 0.56;
    else units += 0.52;
  }
  return units * fontSize * (bold ? 1.04 : 1.0);
}

function wrapTextToWidth(text: string, maxWidthPt: number, fontSize: number, bold: boolean = false): string[] {
  const clean = sanitizePdfText(text);
  if (!clean) return [];
  const words = clean.split(' ');
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    const candidate = cur ? `${cur} ${w}` : w;
    if (estimateTextWidth(candidate, fontSize, bold) <= maxWidthPt) {
      cur = candidate;
    } else {
      if (cur) lines.push(cur);
      if (estimateTextWidth(w, fontSize, bold) > maxWidthPt) {
        // Hard-split oversized token
        let slice = '';
        for (const ch of w) {
          if (estimateTextWidth(slice + ch, fontSize, bold) > maxWidthPt && slice) {
            lines.push(slice);
            slice = ch;
          } else {
            slice += ch;
          }
        }
        cur = slice;
      } else {
        cur = w;
      }
    }
  }
  if (cur) lines.push(cur);
  return lines;
}

// ============================================================================
// MINIMAL VECTOR + TEXT PDF BUILDER (PDF 1.4)
// ============================================================================

class SimplePdfBuilder {
  readonly width: number;
  readonly height: number;
  readonly margin: number;
  readonly contentWidth: number;
  private pages: string[][] = [];
  private currentOps: string[] = [];
  y: number; // Top-down cursor in points

  constructor(format: PdfPageFormat) {
    // 1 mm = 2.83464567 pt
    if (format === 'A5') {
      this.width = 419.53;
      this.height = 595.28;
      this.margin = 18;
    } else {
      this.width = 595.28;
      this.height = 841.89;
      this.margin = 24;
    }
    this.contentWidth = this.width - this.margin * 2;
    this.y = this.margin;
    this.startPage();
  }

  private toPdfY(topY: number): number {
    return this.height - topY;
  }

  startPage(): void {
    if (this.currentOps.length > 0) {
      this.pages.push(this.currentOps);
    }
    this.currentOps = [];
    this.y = this.margin;
  }

  get pageCount(): number {
    return this.pages.length + (this.currentOps.length > 0 ? 1 : 0);
  }

  remainingHeight(bottomPadding: number = 22): number {
    return this.height - this.margin - bottomPadding - this.y;
  }

  setStrokeColor(r: number, g: number, b: number): void {
    this.currentOps.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} RG`);
  }

  setFillColor(r: number, g: number, b: number): void {
    this.currentOps.push(`${r.toFixed(3)} ${g.toFixed(3)} ${b.toFixed(3)} rg`);
  }

  drawLine(x1: number, topY1: number, x2: number, topY2: number, lineWidth = 0.6): void {
    this.currentOps.push(
      `${lineWidth.toFixed(2)} w ${x1.toFixed(2)} ${this.toPdfY(topY1).toFixed(2)} m ${x2.toFixed(2)} ${this.toPdfY(topY2).toFixed(2)} l S`
    );
  }

  drawRect(
    x: number,
    topY: number,
    w: number,
    h: number,
    opts?: { fill?: [number, number, number]; stroke?: [number, number, number]; lineWidth?: number }
  ): void {
    const pdfBottom = this.height - (topY + h);
    if (opts?.fill) {
      this.setFillColor(...opts.fill);
    }
    if (opts?.stroke) {
      this.setStrokeColor(...opts.stroke);
      this.currentOps.push(`${(opts.lineWidth ?? 0.6).toFixed(2)} w`);
    }
    const op = opts?.fill && opts?.stroke ? 'B' : opts?.fill ? 'f' : 'S';
    this.currentOps.push(
      `${x.toFixed(2)} ${pdfBottom.toFixed(2)} ${w.toFixed(2)} ${h.toFixed(2)} re ${op}`
    );
  }

  drawText(
    text: string,
    x: number,
    topBaselineY: number,
    opts?: {
      fontSize?: number;
      bold?: boolean;
      color?: [number, number, number];
      align?: 'LEFT' | 'RIGHT' | 'CENTER';
      boxWidth?: number;
    }
  ): void {
    const clean = sanitizePdfText(text);
    if (!clean) return;
    const fontSize = opts?.fontSize ?? 9;
    const bold = opts?.bold ?? false;
    const fontKey = bold ? 'F2' : 'F1';
    const color = opts?.color ?? [0.059, 0.09, 0.165]; // #0F172A

    let drawX = x;
    if (opts?.align === 'RIGHT' && opts?.boxWidth !== undefined) {
      const estW = estimateTextWidth(clean, fontSize, bold);
      drawX = Math.max(x, x + opts.boxWidth - estW);
    } else if (opts?.align === 'CENTER' && opts?.boxWidth !== undefined) {
      const estW = estimateTextWidth(clean, fontSize, bold);
      drawX = x + Math.max(0, (opts.boxWidth - estW) / 2);
    }

    const pdfY = this.toPdfY(topBaselineY);
    this.setFillColor(...color);
    this.currentOps.push(
      `BT /${fontKey} ${fontSize.toFixed(1)} Tf 1 0 0 1 ${drawX.toFixed(2)} ${pdfY.toFixed(2)} Tm (${escapePdfLiteral(clean)}) Tj ET`
    );
  }

  /** Draws crisp flat geometric M monogram mark (neutral #0F172A + Royal Cobalt #2563EB) */
  drawMasMark(x: number, topY: number, size: number): void {
    const barW = size * 0.22;
    this.drawRect(x, topY, barW, size, { fill: [0.059, 0.09, 0.165] });
    this.drawRect(x + size * 0.39, topY + size * 0.18, barW, size * 0.82, { fill: [0.145, 0.388, 0.922] });
    this.drawRect(x + size * 0.78, topY, barW, size, { fill: [0.059, 0.09, 0.165] });
  }

  buildBytes(pageFooterBuilder?: (pageNum: number, totalPages: number) => string[]): Uint8Array {
    const finalPages = [...this.pages];
    if (this.currentOps.length > 0) {
      finalPages.push(this.currentOps);
    }
    const total = finalPages.length;

    const objects: string[] = [];
    const addObj = (body: string): number => {
      objects.push(body);
      return objects.length;
    };

    // 1: Catalog, 2: Pages placeholder, 3: Helvetica, 4: Helvetica-Bold
    const catalogId = addObj('');
    const pagesId = addObj('');
    const fontRegularId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>');

    const pageIds: number[] = [];
    for (let i = 0; i < total; i++) {
      const ops = [...finalPages[i]];
      if (pageFooterBuilder) {
        ops.push(...pageFooterBuilder(i + 1, total));
      }
      const streamData = ops.join('\n');
      const contentId = addObj(`<< /Length ${streamData.length} >>\nstream\n${streamData}\nendstream`);
      const pageId = addObj(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${this.width.toFixed(2)} ${this.height.toFixed(2)}] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`
      );
      pageIds.push(pageId);
    }

    objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
    objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

    // Assemble PDF 1.4 byte stream with exact xref offsets
    const chunks: string[] = ['%PDF-1.4\n'];
    const offsets: number[] = [0];
    let byteCursor = chunks[0].length;

    for (let i = 0; i < objects.length; i++) {
      offsets.push(byteCursor);
      const entry = `${i + 1} 0 obj\n${objects[i]}\nendobj\n`;
      chunks.push(entry);
      byteCursor += entry.length;
    }

    const xrefOffset = byteCursor;
    chunks.push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
    for (let i = 1; i <= objects.length; i++) {
      chunks.push(`${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
    }
    chunks.push(`trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF`);

    const fullStr = chunks.join('');
    const out = new Uint8Array(fullStr.length);
    for (let i = 0; i < fullStr.length; i++) {
      out[i] = fullStr.charCodeAt(i) & 0xff;
    }
    return out;
  }
}

// ============================================================================
// VOUCHER PDF (A4 / A5 TAX INVOICE & ESTIMATE MEMO)
// ============================================================================

export function generateVoucherPdfBytes(
  data: BillPrintData,
  format: PdfPageFormat = 'A4',
  storeMeta: EscPosStoreInfo = {}
): Uint8Array {
  const doc = new SimplePdfBuilder(format);
  const isA5 = format === 'A5';
  const isTax = data.invoiceType === 'PAKKA_GST';
  const fsBase = isA5 ? 7.5 : 8.5;
  const fsSmall = isA5 ? 6.5 : 7.5;
  const fsHeader = isA5 ? 11 : 13;

  const storeName = sanitizePdfText(storeMeta.name || data.storeName || 'MAS ENTERPRISE');
  const storeAddress = sanitizePdfText(storeMeta.address || data.storeAddress || '');
  const storePhone = sanitizePdfText(storeMeta.phone || data.storePhone || '');
  const storeGstin = isTax ? sanitizePdfText(storeMeta.gstin || data.storeGstin || '') : '';
  const stateName = sanitizePdfText(storeMeta.stateName || 'Maharashtra');
  const stateCode = sanitizePdfText(storeMeta.stateCode || '27');

  const customerName = sanitizePdfText(
    (isTax && data.customerLegalName ? data.customerLegalName : data.customerName) || 'Counter Cash Customer'
  );
  const customerAddress = sanitizePdfText(data.customerAddress || '');
  const customerPhone = sanitizePdfText(data.customerWhatsapp || data.customerPhone || '');
  const customerGstin = isTax ? sanitizePdfText(data.customerGstin || '') : '';

  const m = doc.margin;
  const cw = doc.contentWidth;

  // Column geometry matching exact paper width
  interface ColDef {
    key: string;
    label: string;
    width: number;
    align: 'LEFT' | 'CENTER' | 'RIGHT';
  }

  const cols: ColDef[] = isTax
    ? isA5
      ? [
          { key: 'idx', label: '#', width: 16, align: 'CENTER' },
          { key: 'desc', label: 'Item - Type (Size)', width: 120, align: 'LEFT' },
          { key: 'hsn', label: 'HSN', width: 34, align: 'CENTER' },
          { key: 'qty', label: 'Qty', width: 26, align: 'RIGHT' },
          { key: 'uom', label: 'Unit', width: 24, align: 'CENTER' },
          { key: 'rate', label: 'Rate', width: 42, align: 'RIGHT' },
          { key: 'disc', label: 'Disc', width: 26, align: 'RIGHT' },
          { key: 'taxable', label: 'Taxable', width: 44, align: 'RIGHT' },
          { key: 'gst', label: 'GST', width: 22, align: 'CENTER' },
          { key: 'amt', label: 'Amount', width: cw - 354, align: 'RIGHT' },
        ]
      : [
          { key: 'idx', label: '#', width: 22, align: 'CENTER' },
          { key: 'desc', label: 'Item - Type (Size)', width: 168, align: 'LEFT' },
          { key: 'hsn', label: 'HSN', width: 46, align: 'CENTER' },
          { key: 'qty', label: 'Qty', width: 38, align: 'RIGHT' },
          { key: 'uom', label: 'Unit', width: 32, align: 'CENTER' },
          { key: 'rate', label: 'Rate', width: 58, align: 'RIGHT' },
          { key: 'disc', label: 'Disc', width: 38, align: 'RIGHT' },
          { key: 'taxable', label: 'Taxable', width: 62, align: 'RIGHT' },
          { key: 'gst', label: 'GST %', width: 32, align: 'CENTER' },
          { key: 'amt', label: 'Amount', width: cw - 496, align: 'RIGHT' },
        ]
    : isA5
    ? [
        { key: 'idx', label: '#', width: 20, align: 'CENTER' },
        { key: 'desc', label: 'Item - Type (Size)', width: 166, align: 'LEFT' },
        { key: 'qty', label: 'Qty', width: 36, align: 'RIGHT' },
        { key: 'uom', label: 'Unit', width: 32, align: 'CENTER' },
        { key: 'rate', label: 'Rate', width: 50, align: 'RIGHT' },
        { key: 'disc', label: 'Disc', width: 32, align: 'RIGHT' },
        { key: 'amt', label: 'Amount', width: cw - 336, align: 'RIGHT' },
      ]
    : [
        { key: 'idx', label: '#', width: 24, align: 'CENTER' },
        { key: 'desc', label: 'Item - Type (Size)', width: 248, align: 'LEFT' },
        { key: 'qty', label: 'Qty', width: 48, align: 'RIGHT' },
        { key: 'uom', label: 'Unit', width: 42, align: 'CENTER' },
        { key: 'rate', label: 'Rate', width: 66, align: 'RIGHT' },
        { key: 'disc', label: 'Disc', width: 46, align: 'RIGHT' },
        { key: 'amt', label: 'Amount', width: cw - 474, align: 'RIGHT' },
      ];

  const drawDocumentHeader = (isContinuation: boolean) => {
    const hdrH = isContinuation ? (isA5 ? 24 : 28) : (isA5 ? 32 : 38);
    doc.drawRect(m, doc.y, cw, hdrH, {
      fill: [0.973, 0.98, 0.988],
      stroke: [0.58, 0.64, 0.72],
      lineWidth: 0.7,
    });
    if (isTax) {
      // Subtle Royal Cobalt top accent bar on Tax Invoices
      doc.drawRect(m, doc.y, cw, 2.2, { fill: [0.145, 0.388, 0.922] });
    }

    const markSize = isContinuation ? 12 : isA5 ? 16 : 20;
    doc.drawMasMark(m + 8, doc.y + (hdrH - markSize) / 2 + 1, markSize);

    const titleX = m + 8 + markSize + 8;
    doc.drawText(isTax ? 'TAX INVOICE' : 'ESTIMATE MEMO', titleX, doc.y + (isContinuation ? 15 : isA5 ? 14 : 17), {
      fontSize: isContinuation ? fsBase + 1 : fsHeader,
      bold: true,
    });

    if (!isContinuation) {
      doc.drawText(
        isTax
          ? 'Issued under Section 31 of CGST Act, 2017'
          : 'Commercial Estimate & Dispatch Memo - Non-Statutory',
        titleX,
        doc.y + (isA5 ? 25 : 29),
        { fontSize: fsSmall, color: [0.278, 0.333, 0.412] }
      );
    }

    const rightLabel = data.isDuplicate
      ? 'DUPLICATE COPY'
      : isTax
      ? 'ORIGINAL FOR RECIPIENT'
      : 'COMMERCIAL COPY';
    doc.drawText(rightLabel, m + cw - 150, doc.y + (isContinuation ? 15 : 15), {
      fontSize: fsSmall,
      bold: true,
      align: 'RIGHT',
      boxWidth: 142,
      color: data.isDuplicate ? [0.725, 0.11, 0.11] : [0.278, 0.333, 0.412],
    });
    if (isContinuation) {
      doc.drawText(`Doc: ${data.invoiceNumber} | ${data.invoiceDate}`, m + cw - 200, doc.y + 23, {
        fontSize: fsSmall,
        align: 'RIGHT',
        boxWidth: 192,
      });
    } else {
      doc.drawText(`${format} Format`, m + cw - 120, doc.y + (isA5 ? 25 : 29), {
        fontSize: fsSmall,
        align: 'RIGHT',
        boxWidth: 112,
        color: [0.4, 0.45, 0.54],
      });
    }

    doc.y += hdrH + 4;

    if (isContinuation) return;

    // Two-column Seller & Invoice Meta Block
    const halfW = cw / 2;
    const addrLines = wrapTextToWidth(storeAddress, halfW - 14, fsSmall);
    const metaHeight = Math.max(isA5 ? 58 : 66, 30 + addrLines.length * (fsSmall + 2.5));

    doc.drawRect(m, doc.y, cw, metaHeight, { stroke: [0.58, 0.64, 0.72], lineWidth: 0.6 });
    doc.drawLine(m + halfW, doc.y, m + halfW, doc.y + metaHeight, 0.6);

    let sy = doc.y + 12;
    doc.drawText(storeName, m + 7, sy, { fontSize: fsBase + 1, bold: true });
    sy += fsBase + 3.5;
    for (const al of addrLines.slice(0, 3)) {
      doc.drawText(al, m + 7, sy, { fontSize: fsSmall, color: [0.278, 0.333, 0.412] });
      sy += fsSmall + 2.5;
    }
    if (storePhone) {
      doc.drawText(`Ph: ${storePhone}`, m + 7, sy, { fontSize: fsSmall, color: [0.278, 0.333, 0.412] });
      sy += fsSmall + 2.5;
    }
    if (isTax) {
      if (storeGstin) {
        doc.drawText(`GSTIN: ${storeGstin}`, m + 7, sy, { fontSize: fsSmall, bold: true });
        sy += fsSmall + 2.5;
      }
      doc.drawText(`State: ${stateName} (${stateCode})`, m + 7, sy, {
        fontSize: fsSmall,
        color: [0.278, 0.333, 0.412],
      });
    }

    const rx = m + halfW + 7;
    let ry = doc.y + 12;
    doc.drawText('Document No:', rx, ry, { fontSize: fsSmall, color: [0.4, 0.45, 0.54] });
    doc.drawText(data.invoiceNumber, rx + (isA5 ? 54 : 66), ry, { fontSize: fsBase, bold: true });
    ry += fsBase + 3.5;
    doc.drawText('Date:', rx, ry, { fontSize: fsSmall, color: [0.4, 0.45, 0.54] });
    doc.drawText(data.invoiceDate, rx + (isA5 ? 54 : 66), ry, { fontSize: fsSmall, bold: true });
    ry += fsSmall + 3.5;
    doc.drawText('Payment:', rx, ry, { fontSize: fsSmall, color: [0.4, 0.45, 0.54] });
    doc.drawText(data.paymentMode || 'CASH', rx + (isA5 ? 54 : 66), ry, { fontSize: fsSmall, bold: true });
    ry += fsSmall + 3.5;
    if (isTax) {
      doc.drawText('Place of Supply:', rx, ry, { fontSize: fsSmall, color: [0.4, 0.45, 0.54] });
      doc.drawText(
        sanitizePdfText(data.placeOfSupply || `${data.customerState || stateName} (${data.customerStateCode || stateCode})`),
        rx + (isA5 ? 54 : 66),
        ry,
        { fontSize: fsSmall }
      );
      ry += fsSmall + 3.5;
    }
    if (data.transporterName || data.lrNumber) {
      const logi = [data.transporterName, data.lrNumber ? `LR: ${data.lrNumber}` : ''].filter(Boolean).join(' | ');
      doc.drawText(logi, rx, ry, { fontSize: fsSmall, color: [0.278, 0.333, 0.412] });
    }

    doc.y += metaHeight + 4;

    // Buyer / Recipient Block
    const buyerAddrLines = wrapTextToWidth(customerAddress, halfW - 14, fsSmall);
    const buyerH = Math.max(isA5 ? 36 : 42, 22 + buyerAddrLines.slice(0, 2).length * (fsSmall + 2.5));
    doc.drawRect(m, doc.y, cw, buyerH, { stroke: [0.58, 0.64, 0.72], lineWidth: 0.6 });

    let by = doc.y + 10;
    doc.drawText(isTax ? 'Billed To (Buyer):' : 'Customer:', m + 7, by, {
      fontSize: fsSmall,
      bold: true,
      color: [0.278, 0.333, 0.412],
    });
    by += fsSmall + 3;
    doc.drawText(customerName, m + 7, by, { fontSize: fsBase, bold: true });
    by += fsBase + 2.5;
    for (const bl of buyerAddrLines.slice(0, 2)) {
      doc.drawText(bl, m + 7, by, { fontSize: fsSmall, color: [0.278, 0.333, 0.412] });
      by += fsSmall + 2.2;
    }

    let bry = doc.y + 10;
    if (customerPhone) {
      doc.drawText(`Contact: ${customerPhone}`, rx, bry, { fontSize: fsSmall });
      bry += fsSmall + 3;
    }
    if (isTax) {
      doc.drawText(customerGstin ? `Buyer GSTIN: ${customerGstin}` : 'Unregistered Consumer (B2C)', rx, bry, {
        fontSize: fsSmall,
        bold: Boolean(customerGstin),
      });
      bry += fsSmall + 3;
      doc.drawText(
        `State: ${sanitizePdfText(data.customerState || 'Maharashtra')} (${sanitizePdfText(data.customerStateCode || '27')})`,
        rx,
        bry,
        { fontSize: fsSmall, color: [0.278, 0.333, 0.412] }
      );
    }

    doc.y += buyerH + 5;
  };

  const drawTableHeader = () => {
    const thH = isA5 ? 16 : 18;
    doc.drawRect(m, doc.y, cw, thH, {
      fill: [0.945, 0.961, 0.976],
      stroke: [0.58, 0.64, 0.72],
      lineWidth: 0.6,
    });
    let cx = m;
    for (let i = 0; i < cols.length; i++) {
      const col = cols[i];
      if (i > 0) doc.drawLine(cx, doc.y, cx, doc.y + thH, 0.4);
      doc.drawText(col.label, cx + 3, doc.y + thH - 5, {
        fontSize: fsSmall,
        bold: true,
        align: col.align,
        boxWidth: col.width - 6,
        color: [0.2, 0.25, 0.33],
      });
      cx += col.width;
    }
    doc.y += thH;
  };

  // Start Page 1
  drawDocumentHeader(false);
  drawTableHeader();

  const descCol = cols.find((c) => c.key === 'desc')!;
  const lineSpacing = fsSmall + 2.2;

  for (let idx = 0; idx < data.items.length; idx++) {
    const it = data.items[idx];
    const varDetails = [
      it.variantType && it.variantType !== 'Standard' ? it.variantType : '',
      it.variantSize && it.variantSize !== 'Standard' ? it.variantSize : '',
    ].filter(Boolean);
    const fullDesc = varDetails.length > 0 ? `${it.name} - ${varDetails.join(' ')}` : it.name;
    const descLines = wrapTextToWidth(fullDesc, descCol.width - 6, fsSmall);
    const rowH = Math.max(isA5 ? 14 : 16, 6 + descLines.length * lineSpacing);

    if (doc.remainingHeight(30) < rowH) {
      doc.startPage();
      drawDocumentHeader(true);
      drawTableHeader();
    }

    const rowTop = doc.y;
    if (idx % 2 === 1) {
      doc.drawRect(m, rowTop, cw, rowH, { fill: [0.988, 0.992, 0.996] });
    }
    doc.drawRect(m, rowTop, cw, rowH, { stroke: [0.8, 0.84, 0.88], lineWidth: 0.4 });

    let cx = m;
    for (let cIdx = 0; cIdx < cols.length; cIdx++) {
      const col = cols[cIdx];
      if (cIdx > 0) doc.drawLine(cx, rowTop, cx, rowTop + rowH, 0.35);

      if (col.key === 'desc') {
        let dy = rowTop + fsSmall + 3;
        for (const dl of descLines) {
          doc.drawText(dl, cx + 3, dy, { fontSize: fsSmall });
          dy += lineSpacing;
        }
      } else {
        let val = '';
        if (col.key === 'idx') val = String(idx + 1);
        else if (col.key === 'hsn') val = sanitizePdfText(it.hsn || '8536');
        else if (col.key === 'qty') val = String(it.qty);
        else if (col.key === 'uom') val = sanitizePdfText(it.uom || 'PCS');
        else if (col.key === 'rate') val = formatRsPdf(it.unitRatePaise, false);
        else if (col.key === 'disc') {
          val =
            it.discountPaise && it.discountPaise > 0
              ? it.discountType === 'FLAT'
                ? formatRsPdf(it.discountPaise, false)
                : `${it.discountValue || 0}%`
              : '-';
        } else if (col.key === 'taxable') val = formatRsPdf(it.taxablePaise, false);
        else if (col.key === 'gst') val = `${it.gstRate || 0}%`;
        else if (col.key === 'amt') val = formatRsPdf(it.totalPaise, false);

        doc.drawText(val, cx + 3, rowTop + fsSmall + 3.5, {
          fontSize: fsSmall,
          bold: col.key === 'amt',
          align: col.align,
          boxWidth: col.width - 6,
        });
      }
      cx += col.width;
    }
    doc.y += rowH;
  }

  doc.y += 6;

  // Build Summary Breakdown rows cleanly
  const summaryRows: Array<{ label: string; value: string; bold?: boolean }> = [
    { label: 'Gross Subtotal', value: formatRsPdf(data.subtotalPaise) },
  ];
  if (data.discountPaise > 0) {
    summaryRows.push({ label: 'Line Discounts', value: `-${formatRsPdf(data.discountPaise)}` });
  }
  const addlDisc = data.additionalDiscountPaise || data.invoiceDiscountPaise || 0;
  if (addlDisc > 0) {
    summaryRows.push({ label: 'Addl Discount', value: `-${formatRsPdf(addlDisc)}` });
  }
  if (data.freightChargesPaise && data.freightChargesPaise > 0) {
    summaryRows.push({ label: 'Freight Charges', value: `+${formatRsPdf(data.freightChargesPaise)}` });
  }
  if (data.transportChargesPaise && data.transportChargesPaise > 0) {
    summaryRows.push({ label: 'Transport Charges', value: `+${formatRsPdf(data.transportChargesPaise)}` });
  }
  if (data.packingChargesPaise && data.packingChargesPaise > 0) {
    summaryRows.push({ label: 'Packing Charges', value: `+${formatRsPdf(data.packingChargesPaise)}` });
  }
  if (isTax) {
    summaryRows.push({ label: 'CGST', value: formatRsPdf(data.cgstPaise) });
    summaryRows.push({ label: 'SGST', value: formatRsPdf(data.sgstPaise) });
    if (data.igstPaise > 0) {
      summaryRows.push({ label: 'IGST', value: formatRsPdf(data.igstPaise) });
    }
  }
  if (data.roundOffPaise !== 0) {
    summaryRows.push({ label: 'Round Off', value: formatRsPdf(data.roundOffPaise) });
  }
  summaryRows.push({
    label: isTax ? 'INVOICE TOTAL' : 'ESTIMATE TOTAL',
    value: formatRsPdf(data.totalPaise),
    bold: true,
  });
  if (data.cashTenderedPaise && data.cashTenderedPaise > 0) {
    summaryRows.push({ label: 'Paid Applied', value: formatRsPdf(data.cashTenderedPaise) });
  }
  if (data.balanceDuePaise && data.balanceDuePaise > 0) {
    summaryRows.push({ label: 'Balance Due', value: formatRsPdf(data.balanceDuePaise), bold: true });
  }

  // Keep Summary + Words + Signatory cleanly together without clipping
  const summaryBoxH = Math.max(isA5 ? 74 : 88, 12 + summaryRows.length * (fsSmall + 4.5));
  const wordsText = `Amount in Words: ${amountInIndianWords(data.totalPaise)}`;
  const wordsLines = wrapTextToWidth(wordsText, cw - 14, fsSmall, true);
  const wordsBoxH = 10 + wordsLines.length * (fsSmall + 2.5);

  // HSN summary grouped by (HSN, GST%) for Tax Invoices
  const hsnSummary: Array<{
    hsn: string;
    rate: number;
    taxablePaise: number;
    cgstPaise: number;
    sgstPaise: number;
    igstPaise: number;
    totalTaxPaise: number;
  }> = [];

  if (isTax) {
    const map = new Map<string, { hsn: string; rate: number; taxablePaise: number }>();
    for (const it of data.items) {
      const hsn = sanitizePdfText(it.hsn || '8536');
      const rate = Number(it.gstRate || 0);
      const key = `${hsn}::${rate}`;
      const cur = map.get(key) || { hsn, rate, taxablePaise: 0 };
      cur.taxablePaise += it.taxablePaise;
      map.set(key, cur);
    }
    const isInter = Boolean(data.igstPaise > 0);
    for (const entry of Array.from(map.values()).sort((a, b) => a.hsn.localeCompare(b.hsn) || a.rate - b.rate)) {
      let c = 0;
      let s = 0;
      let ig = 0;
      if (isInter) {
        ig = computePercentagePaise(entry.taxablePaise, entry.rate);
      } else {
        const split = splitIntraStateGstPaise(entry.taxablePaise, entry.rate);
        c = split.cgstPaise;
        s = split.sgstPaise;
      }
      hsnSummary.push({
        hsn: entry.hsn,
        rate: entry.rate,
        taxablePaise: entry.taxablePaise,
        cgstPaise: c,
        sgstPaise: s,
        igstPaise: ig,
        totalTaxPaise: c + s + ig,
      });
    }
  }

  const hsnBoxH =
    isTax && hsnSummary.length > 0 ? 28 + hsnSummary.length * (fsSmall + 5) : 0;
  const sigBoxH = isA5 ? 42 : 50;
  const neededBottomH = summaryBoxH + wordsBoxH + hsnBoxH + sigBoxH + 22;

  if (doc.remainingHeight(20) < neededBottomH) {
    doc.startPage();
    drawDocumentHeader(true);
  }

  // Bank / Terms (left) + Totals (right)
  const leftW = cw * 0.52;
  const rightW = cw - leftW;
  doc.drawRect(m, doc.y, cw, summaryBoxH, { stroke: [0.58, 0.64, 0.72], lineWidth: 0.6 });
  doc.drawLine(m + leftW, doc.y, m + leftW, doc.y + summaryBoxH, 0.6);

  let ly = doc.y + 12;
  doc.drawText('Terms & Settlement Details:', m + 7, ly, { fontSize: fsSmall, bold: true });
  ly += fsSmall + 4;
  doc.drawText('1. Goods once sold will not be taken back without valid bill.', m + 7, ly, {
    fontSize: fsSmall - 0.5,
    color: [0.33, 0.4, 0.5],
  });
  ly += fsSmall + 2.5;
  doc.drawText('2. Subject to local jurisdiction.', m + 7, ly, {
    fontSize: fsSmall - 0.5,
    color: [0.33, 0.4, 0.5],
  });

  let ty = doc.y + 12;
  for (const row of summaryRows) {
    if (row.bold && row.label.includes('TOTAL')) {
      doc.drawLine(m + leftW, ty - 8, m + cw, ty - 8, 0.6);
    }
    doc.drawText(row.label, m + leftW + 7, ty, {
      fontSize: row.bold ? fsBase : fsSmall,
      bold: row.bold,
      color: row.bold ? [0.059, 0.09, 0.165] : [0.278, 0.333, 0.412],
    });
    doc.drawText(row.value, m + leftW + 7, ty, {
      fontSize: row.bold ? fsBase : fsSmall,
      bold: row.bold,
      align: 'RIGHT',
      boxWidth: rightW - 14,
      color: row.label.includes('TOTAL') ? [0.145, 0.388, 0.922] : [0.059, 0.09, 0.165],
    });
    ty += fsSmall + 4.3;
  }

  doc.y += summaryBoxH + 4;

  // Amount in Words strip
  doc.drawRect(m, doc.y, cw, wordsBoxH, {
    fill: [0.973, 0.98, 0.988],
    stroke: [0.58, 0.64, 0.72],
    lineWidth: 0.6,
  });
  let wy = doc.y + fsSmall + 4;
  for (const wl of wordsLines) {
    doc.drawText(wl, m + 7, wy, { fontSize: fsSmall, bold: true });
    wy += fsSmall + 2.5;
  }
  doc.y += wordsBoxH + 4;

  // HSN Tax Summary Table (Tax Invoice Only)
  if (isTax && hsnSummary.length > 0) {
    doc.drawRect(m, doc.y, cw, hsnBoxH, { stroke: [0.58, 0.64, 0.72], lineWidth: 0.6 });
    doc.drawRect(m, doc.y, cw, 13, { fill: [0.945, 0.961, 0.976], stroke: [0.58, 0.64, 0.72], lineWidth: 0.5 });
    doc.drawText('HSN / SAC Tax Summary', m + 6, doc.y + 9.5, { fontSize: fsSmall, bold: true });

    let hy = doc.y + 22;
    const hCols = data.igstPaise > 0
      ? [
          { l: 'HSN', w: cw * 0.22, a: 'LEFT' as const },
          { l: 'GST %', w: cw * 0.14, a: 'CENTER' as const },
          { l: 'Taxable', w: cw * 0.24, a: 'RIGHT' as const },
          { l: 'IGST', w: cw * 0.2, a: 'RIGHT' as const },
          { l: 'Total Tax', w: cw * 0.2, a: 'RIGHT' as const },
        ]
      : [
          { l: 'HSN', w: cw * 0.2, a: 'LEFT' as const },
          { l: 'GST %', w: cw * 0.12, a: 'CENTER' as const },
          { l: 'Taxable', w: cw * 0.22, a: 'RIGHT' as const },
          { l: 'CGST', w: cw * 0.15, a: 'RIGHT' as const },
          { l: 'SGST', w: cw * 0.15, a: 'RIGHT' as const },
          { l: 'Total Tax', w: cw * 0.16, a: 'RIGHT' as const },
        ];

    let hx = m;
    for (const hc of hCols) {
      doc.drawText(hc.l, hx + 4, hy, { fontSize: fsSmall - 0.5, bold: true, align: hc.a, boxWidth: hc.w - 8 });
      hx += hc.w;
    }
    hy += 3;
    doc.drawLine(m, hy, m + cw, hy, 0.4);
    hy += fsSmall + 3;

    for (const hs of hsnSummary) {
      let rxCursor = m;
      const vals =
        data.igstPaise > 0
          ? [hs.hsn, `${hs.rate}%`, formatRsPdf(hs.taxablePaise, false), formatRsPdf(hs.igstPaise, false), formatRsPdf(hs.totalTaxPaise, false)]
          : [
              hs.hsn,
              `${hs.rate}%`,
              formatRsPdf(hs.taxablePaise, false),
              formatRsPdf(hs.cgstPaise, false),
              formatRsPdf(hs.sgstPaise, false),
              formatRsPdf(hs.totalTaxPaise, false),
            ];
      for (let i = 0; i < hCols.length; i++) {
        doc.drawText(vals[i], rxCursor + 4, hy, {
          fontSize: fsSmall - 0.5,
          align: hCols[i].a,
          boxWidth: hCols[i].w - 8,
        });
        rxCursor += hCols[i].w;
      }
      hy += fsSmall + 4;
    }
    doc.y += hsnBoxH + 4;
  }

  // Bottom Signatory Box
  doc.drawRect(m, doc.y, cw, sigBoxH, { stroke: [0.58, 0.64, 0.72], lineWidth: 0.6 });
  doc.drawLine(m + cw / 2, doc.y, m + cw / 2, doc.y + sigBoxH, 0.6);
  doc.drawText('Receiver Signature / Acceptance', m + 8, doc.y + sigBoxH - 8, {
    fontSize: fsSmall,
    color: [0.33, 0.4, 0.5],
  });
  doc.drawText(`For ${storeName}`, m + cw / 2 + 8, doc.y + 13, {
    fontSize: fsBase,
    bold: true,
    align: 'RIGHT',
    boxWidth: cw / 2 - 16,
  });
  doc.drawText('Authorized Signatory', m + cw / 2 + 8, doc.y + sigBoxH - 8, {
    fontSize: fsSmall,
    align: 'RIGHT',
    boxWidth: cw / 2 - 16,
    color: [0.33, 0.4, 0.5],
  });

  return doc.buildBytes((pageNum, totalPages) => {
    const fy = doc.height - 12;
    return [
      `0.400 0.450 0.540 rg BT /F1 7.0 Tf 1 0 0 1 ${m.toFixed(2)} ${(doc.height - fy).toFixed(2)} Tm (${escapePdfLiteral(
        `Generated by MAS ERP | ${data.invoiceNumber}`
      )}) Tj ET`,
      `0.400 0.450 0.540 rg BT /F1 7.0 Tf 1 0 0 1 ${(doc.width - m - 55).toFixed(2)} ${(doc.height - fy).toFixed(2)} Tm (${escapePdfLiteral(
        `Page ${pageNum} of ${totalPages}`
      )}) Tj ET`,
    ];
  });
}

export function generateVoucherPdfBlob(
  data: BillPrintData,
  format: PdfPageFormat = 'A4',
  storeMeta: EscPosStoreInfo = {}
): Blob {
  const bytes = generateVoucherPdfBytes(data, format, storeMeta);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: 'application/pdf' });
}

// ============================================================================
// CUSTOMER LEDGER STATEMENT PDF (ENGLISH-ONLY, MULTI-PAGE)
// ============================================================================

export function generateLedgerPdfBytes(
  input: LedgerPdfInput,
  format: PdfPageFormat = 'A4'
): Uint8Array {
  const doc = new SimplePdfBuilder(format);
  const m = doc.margin;
  const cw = doc.contentWidth;
  const fsBase = format === 'A5' ? 7.5 : 8.5;
  const fsSmall = format === 'A5' ? 6.5 : 7.5;

  const drawLedgerHeader = (isCont: boolean) => {
    doc.drawRect(m, doc.y, cw, isCont ? 24 : 52, {
      fill: [0.973, 0.98, 0.988],
      stroke: [0.58, 0.64, 0.72],
      lineWidth: 0.7,
    });
    doc.drawMasMark(m + 8, doc.y + 6, 14);
    doc.drawText(`${sanitizePdfText(input.store.name || 'MAS ENTERPRISE')} - ACCOUNT STATEMENT`, m + 28, doc.y + 15, {
      fontSize: fsBase + 1.5,
      bold: true,
    });
    if (!isCont) {
      doc.drawText(
        `Party: ${sanitizePdfText(input.partyLegalName || input.partyName)}${input.partyAcCode ? ` (${input.partyAcCode})` : ''}`,
        m + 8,
        doc.y + 30,
        { fontSize: fsBase, bold: true }
      );
      doc.drawText(
        `Period: ${input.fromDate || 'Start'} to ${input.toDate || 'Today'} | Scope: ${input.scopeLabel}${
          input.partyGstin ? ` | GSTIN: ${input.partyGstin}` : ''
        }`,
        m + 8,
        doc.y + 42,
        { fontSize: fsSmall, color: [0.278, 0.333, 0.412] }
      );
      doc.y += 56;
    } else {
      doc.y += 28;
    }
  };

  const cols = [
    { key: 'date', l: 'Date', w: cw * 0.13, a: 'LEFT' as const },
    { key: 'doc', l: 'Doc #', w: cw * 0.17, a: 'LEFT' as const },
    { key: 'desc', l: 'Particulars', w: cw * 0.28, a: 'LEFT' as const },
    { key: 'dr', l: 'Debit', w: cw * 0.13, a: 'RIGHT' as const },
    { key: 'cr', l: 'Credit', w: cw * 0.13, a: 'RIGHT' as const },
    { key: 'bal', l: 'Balance', w: cw * 0.16, a: 'RIGHT' as const },
  ];

  const drawCols = () => {
    doc.drawRect(m, doc.y, cw, 16, { fill: [0.945, 0.961, 0.976], stroke: [0.58, 0.64, 0.72], lineWidth: 0.6 });
    let cx = m;
    for (const c of cols) {
      doc.drawText(c.l, cx + 3, doc.y + 11.5, { fontSize: fsSmall, bold: true, align: c.a, boxWidth: c.w - 6 });
      cx += c.w;
    }
    doc.y += 16;
  };

  drawLedgerHeader(false);

  const pendingList = (input.pendingBills || []).filter((b) => (b.balanceDuePaise || 0) > 0);
  if (pendingList.length > 0) {
    const pCols = [
      { l: 'Bill #', w: cw * 0.24, a: 'LEFT' as const },
      { l: 'Bill Date', w: cw * 0.16, a: 'LEFT' as const },
      { l: 'Due Date / Status', w: cw * 0.22, a: 'LEFT' as const },
      { l: 'Bill Total', w: cw * 0.19, a: 'RIGHT' as const },
      { l: 'Balance Due', w: cw * 0.19, a: 'RIGHT' as const },
    ];
    const drawPendingHeader = () => {
      doc.drawText(`OUTSTANDING / PENDING BILLS (${pendingList.length})`, m, doc.y + 10, {
        fontSize: fsSmall,
        bold: true,
        color: [0.573, 0.251, 0.055],
      });
      doc.y += 14;
      doc.drawRect(m, doc.y, cw, 15, { fill: [1, 0.984, 0.922], stroke: [0.85, 0.78, 0.55], lineWidth: 0.5 });
      let cx = m;
      for (const c of pCols) {
        doc.drawText(c.l, cx + 3, doc.y + 10.5, { fontSize: fsSmall, bold: true, align: c.a, boxWidth: c.w - 6 });
        cx += c.w;
      }
      doc.y += 15;
    };

    drawPendingHeader();
    let totalDuePending = 0;
    for (const pb of pendingList) {
      totalDuePending += Number(pb.balanceDuePaise || 0);
      if (doc.remainingHeight(30) < 16) {
        doc.startPage();
        drawLedgerHeader(true);
        drawPendingHeader();
      }
      doc.drawRect(m, doc.y, cw, 14, { stroke: [0.88, 0.9, 0.94], lineWidth: 0.35 });
      const dueTxt =
        (pb.overdueDays || 0) > 0
          ? `${pb.dueDate || pb.billDate} (${pb.overdueDays}d overdue)`
          : pb.dueDate || pb.billDate || '-';
      const pVals = [
        sanitizePdfText(pb.docNumber || ''),
        sanitizePdfText(pb.billDate || ''),
        sanitizePdfText(dueTxt),
        formatRsPdf(pb.totalPaise, false),
        formatRsPdf(pb.balanceDuePaise, false),
      ];
      let cx = m;
      for (let i = 0; i < pCols.length; i++) {
        doc.drawText(pVals[i].slice(0, 30), cx + 3, doc.y + 10, {
          fontSize: fsSmall,
          bold: i === 4,
          align: pCols[i].a,
          boxWidth: pCols[i].w - 6,
        });
        cx += pCols[i].w;
      }
      doc.y += 14;
    }
    doc.drawRect(m, doc.y, cw, 16, { fill: [0.973, 0.98, 0.988], stroke: [0.7, 0.75, 0.82], lineWidth: 0.5 });
    doc.drawText('Total Pending Bill Balance Due', m + 4, doc.y + 11, { fontSize: fsSmall, bold: true });
    doc.drawText(formatRsPdf(totalDuePending, true), m + cw * 0.62, doc.y + 11, {
      fontSize: fsSmall,
      bold: true,
      align: 'RIGHT',
      boxWidth: cw * 0.38 - 4,
    });
    doc.y += 24;
    if (doc.remainingHeight(30) < 36) {
      doc.startPage();
      drawLedgerHeader(true);
    }
  }

  drawCols();

  for (const row of input.entries) {
    if (doc.remainingHeight(30) < 16) {
      doc.startPage();
      drawLedgerHeader(true);
      drawCols();
    }
    doc.drawRect(m, doc.y, cw, 15, { stroke: [0.85, 0.88, 0.92], lineWidth: 0.35 });
    const balLabel = `${formatRsPdf(Math.abs(row.running_balance_paise), false)} ${row.running_balance_paise >= 0 ? 'Dr' : 'Cr'}`;
    const vals = [
      row.transaction_date || '',
      row.document_number || '',
      sanitizePdfText(row.description || row.document_type || ''),
      row.debit_paise > 0 ? formatRsPdf(row.debit_paise, false) : '-',
      row.credit_paise > 0 ? formatRsPdf(row.credit_paise, false) : '-',
      balLabel,
    ];
    let cx = m;
    for (let i = 0; i < cols.length; i++) {
      doc.drawText(vals[i].slice(0, 32), cx + 3, doc.y + 10.5, {
        fontSize: fsSmall,
        align: cols[i].a,
        boxWidth: cols[i].w - 6,
      });
      cx += cols[i].w;
    }
    doc.y += 15;
  }

  doc.y += 6;
  if (doc.remainingHeight(20) < 34) {
    doc.startPage();
    drawLedgerHeader(true);
  }
  doc.drawRect(m, doc.y, cw, 26, { fill: [0.973, 0.98, 0.988], stroke: [0.58, 0.64, 0.72], lineWidth: 0.6 });
  doc.drawText(
    `Opening: ${formatRsPdf(Math.abs(input.openingBalancePaise))} ${input.openingBalancePaise >= 0 ? 'Dr' : 'Cr'}  |  Debits: ${formatRsPdf(input.totalDebitsPaise)}  |  Credits: ${formatRsPdf(input.totalCreditsPaise)}`,
    m + 8,
    doc.y + 11,
    { fontSize: fsSmall }
  );
  doc.drawText(
    `Closing Balance: ${formatRsPdf(Math.abs(input.closingBalancePaise))} ${input.closingBalancePaise >= 0 ? 'Dr' : 'Cr'}`,
    m + 8,
    doc.y + 21,
    { fontSize: fsBase, bold: true, color: [0.145, 0.388, 0.922] }
  );

  return doc.buildBytes((pageNum, totalPages) => [
    `0.400 0.450 0.540 rg BT /F1 7.0 Tf 1 0 0 1 ${(doc.width - m - 55).toFixed(2)} ${(12).toFixed(2)} Tm (${escapePdfLiteral(
      `Page ${pageNum} of ${totalPages}`
    )}) Tj ET`,
  ]);
}

export function generateLedgerPdfBlob(input: LedgerPdfInput, format: PdfPageFormat = 'A4'): Blob {
  const bytes = generateLedgerPdfBytes(input, format);
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  return new Blob([copy.buffer], { type: 'application/pdf' });
}

// ============================================================================
// HIDDEN IFRAME PDF PRINT & BROWSER DOWNLOAD HELPERS
// ============================================================================

function escapeHtmlPrint(input?: string | null): string {
  if (!input) return '';
  return String(input)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatInrHtml(paise: number | null | undefined, withSymbol: boolean = true): string {
  const num = Number(paise || 0);
  const absStr = toRupees(Math.abs(num));
  const [intPart, decPart] = absStr.split('.');
  const indianInt =
    intPart.length > 3
      ? intPart.slice(0, intPart.length - 3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') +
        ',' +
        intPart.slice(intPart.length - 3)
      : intPart;
  const sign = num < 0 ? '-' : '';
  return withSymbol ? `${sign}&#8377; ${indianInt}.${decPart}` : `${sign}${indianInt}.${decPart}`;
}

/**
 * Self-contained A4 (210x297mm) & A5 (148x210mm) HTML Invoice/Estimate print renderer
 * for isolated iframe printing (zero sidebar/navbar/modal bleed, English commercial fields only).
 */
export function buildVoucherPrintHtml(
  data: BillPrintData,
  format: PdfPageFormat = 'A4',
  storeMeta: EscPosStoreInfo = {}
): string {
  const isA5 = format === 'A5';
  const isTax = data.invoiceType === 'PAKKA_GST';

  const storeName = escapeHtmlPrint(sanitizePdfText(storeMeta.name || data.storeName || 'MAS ENTERPRISE'));
  const storeAddress = escapeHtmlPrint(sanitizePdfText(storeMeta.address || data.storeAddress || ''));
  const storePhone = escapeHtmlPrint(sanitizePdfText(storeMeta.phone || data.storePhone || ''));
  const storeGstin = isTax ? escapeHtmlPrint(sanitizePdfText(storeMeta.gstin || data.storeGstin || '')) : '';
  const stateName = escapeHtmlPrint(sanitizePdfText(storeMeta.stateName || 'Maharashtra'));
  const stateCode = escapeHtmlPrint(sanitizePdfText(storeMeta.stateCode || '27'));

  // Strictly English commercial buyer details (zero marname / mar_address)
  const customerName = escapeHtmlPrint(
    sanitizePdfText(
      (isTax && data.customerLegalName ? data.customerLegalName : data.customerName) ||
        'Counter Cash Customer'
    )
  );
  const customerAddress = escapeHtmlPrint(sanitizePdfText(data.customerAddress || ''));
  const customerShipping = escapeHtmlPrint(sanitizePdfText(data.customerShippingAddress || ''));
  const customerPhone = escapeHtmlPrint(sanitizePdfText(data.customerWhatsapp || data.customerPhone || ''));
  const customerGstin = isTax ? escapeHtmlPrint(sanitizePdfText(data.customerGstin || '')) : '';

  const isInter = Boolean(data.igstPaise > 0);
  const hsnMap = new Map<string, { hsn: string; rate: number; taxablePaise: number; cgstPaise: number; sgstPaise: number; igstPaise: number }>();
  if (isTax) {
    for (const it of data.items) {
      const hsn = sanitizePdfText(it.hsn || '8536') || '8536';
      const rate = Number(it.gstRate || 0);
      const key = `${hsn}::${rate}`;
      const prev = hsnMap.get(key) || { hsn, rate, taxablePaise: 0, cgstPaise: 0, sgstPaise: 0, igstPaise: 0 };
      prev.taxablePaise += it.taxablePaise || 0;
      hsnMap.set(key, prev);
    }
    for (const entry of Array.from(hsnMap.values())) {
      if (isInter) {
        entry.igstPaise = computePercentagePaise(entry.taxablePaise, entry.rate);
      } else {
        const split = splitIntraStateGstPaise(entry.taxablePaise, entry.rate);
        entry.cgstPaise = split.cgstPaise;
        entry.sgstPaise = split.sgstPaise;
      }
    }
  }
  const hsnRows = Array.from(hsnMap.values()).sort((a, b) => a.hsn.localeCompare(b.hsn) || a.rate - b.rate);

  const addlDisc = data.additionalDiscountPaise || data.invoiceDiscountPaise || 0;

  const itemRowsHtml = data.items
    .map((it, idx) => {
      const varParts = [
        it.variantType && it.variantType !== 'Standard' ? it.variantType : '',
        it.variantSize && it.variantSize !== 'Standard' ? it.variantSize : '',
      ].filter(Boolean);
      const itemLabel = escapeHtmlPrint(sanitizePdfText(it.name));
      const varSub =
        varParts.length > 0
          ? `<div class="var-sub">${escapeHtmlPrint(sanitizePdfText(varParts.join(' • ')))}</div>`
          : '';
      const discText =
        it.discountPaise && it.discountPaise > 0
          ? it.discountType === 'FLAT'
            ? formatInrHtml(it.discountPaise, false)
            : `${it.discountValue || 0}%`
          : '&mdash;';

      return `
      <tr>
        <td class="c">${idx + 1}</td>
        <td>
          <div class="item-name">${itemLabel}</div>
          ${varSub}
        </td>
        ${isTax ? `<td class="c mono">${escapeHtmlPrint(sanitizePdfText(it.hsn || '8536'))}</td>` : ''}
        <td class="r num">${it.qty}</td>
        <td class="c">${escapeHtmlPrint(sanitizePdfText(it.uom || 'PCS'))}</td>
        <td class="r num">${formatInrHtml(it.unitRatePaise, false)}</td>
        <td class="r num">${discText}</td>
        ${
          isTax
            ? `<td class="r num">${formatInrHtml(it.taxablePaise, false)}</td>
               <td class="c num">${it.gstRate || 0}%</td>`
            : ''
        }
        <td class="r num bold">${formatInrHtml(it.totalPaise, false)}</td>
      </tr>`;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${isTax ? 'TAX INVOICE' : 'ESTIMATE MEMO'} - ${escapeHtmlPrint(data.invoiceNumber)}</title>
<style>
  @page {
    size: ${isA5 ? 'A5' : 'A4'} portrait;
    margin: ${isA5 ? '8mm' : '10mm'};
  }
  * {
    box-sizing: border-box;
    -webkit-print-color-adjust: exact;
    print-color-adjust: exact;
  }
  html, body {
    margin: 0;
    padding: 0;
    background: #FFFFFF;
    color: #0F172A;
    font-family: 'Inter', 'Segoe UI', Arial, sans-serif;
    font-size: ${isA5 ? '9.5px' : '11px'};
    line-height: 1.35;
  }
  .doc {
    width: 100%;
    max-width: ${isA5 ? '132mm' : '190mm'};
    margin: 0 auto;
  }
  .num, .mono {
    font-variant-numeric: tabular-nums;
    font-family: ui-monospace, 'Cascadia Mono', Consolas, monospace;
  }
  .r { text-align: right; }
  .c { text-align: center; }
  .bold { font-weight: 700; }
  .muted { color: #475569; }
  .dup-banner {
    border: 1.5px solid #B91C1C;
    background: #FEF2F2;
    color: #B91C1C;
    text-align: center;
    font-weight: 700;
    font-size: ${isA5 ? '8.5px' : '10px'};
    padding: 3px 6px;
    margin-bottom: 6px;
    letter-spacing: 0.08em;
  }
  .header-box {
    border: 1px solid #94A3B8;
    border-top: ${isTax ? '3px solid #2563EB' : '1px solid #94A3B8'};
    background: #F8FAFC;
    padding: ${isA5 ? '6px 8px' : '8px 10px'};
    display: flex;
    align-items: center;
    justify-content: space-between;
    margin-bottom: 6px;
  }
  .brand-left {
    display: flex;
    align-items: center;
    gap: 8px;
  }
  .doc-title {
    font-size: ${isA5 ? '13px' : '15px'};
    font-weight: 700;
    letter-spacing: 0.04em;
    color: #0F172A;
    margin: 0;
  }
  .doc-sub {
    font-size: ${isA5 ? '8px' : '9.5px'};
    color: #475569;
    margin: 1px 0 0 0;
  }
  .copy-tag {
    display: inline-block;
    border: 1px solid #CBD5E1;
    background: #FFFFFF;
    padding: 2px 6px;
    border-radius: 3px;
    font-size: ${isA5 ? '8px' : '9px'};
    font-weight: 700;
    color: #334155;
    text-transform: uppercase;
  }
  .meta-grid {
    display: grid;
    grid-template-columns: 1fr 1fr;
    border: 1px solid #94A3B8;
    margin-bottom: 6px;
  }
  .meta-cell {
    padding: ${isA5 ? '6px 8px' : '8px 10px'};
  }
  .meta-cell:first-child {
    border-right: 1px solid #94A3B8;
  }
  .seller-name {
    font-size: ${isA5 ? '11px' : '13px'};
    font-weight: 700;
    color: #0F172A;
    margin-bottom: 2px;
  }
  .meta-kv {
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 4px 8px;
  }
  .kv-lbl {
    display: block;
    font-size: ${isA5 ? '7.5px' : '9px'};
    color: #64748B;
    text-transform: uppercase;
    font-weight: 600;
  }
  .kv-val {
    font-weight: 700;
    color: #0F172A;
  }
  .buyer-box {
    border: 1px solid #94A3B8;
    padding: ${isA5 ? '6px 8px' : '7px 10px'};
    margin-bottom: 6px;
    display: grid;
    grid-template-columns: 1.2fr 0.8fr;
    gap: 8px;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    margin-bottom: 6px;
  }
  thead {
    display: table-header-group;
  }
  th, td {
    border: 1px solid #CBD5E1;
    padding: ${isA5 ? '3.5px 4px' : '5px 6px'};
    vertical-align: top;
  }
  th {
    background: #F1F5F9;
    color: #1E293B;
    font-weight: 700;
    font-size: ${isA5 ? '8px' : '9.5px'};
    border-color: #94A3B8;
  }
  tbody tr:nth-child(even) {
    background: #F8FAFC;
  }
  tr, .totals-block, .words-block, .hsn-summary-block, .signature-block {
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .item-name {
    font-weight: 600;
    color: #0F172A;
  }
  .var-sub {
    font-size: ${isA5 ? '7.5px' : '9px'};
    color: #475569;
  }
  .totals-block {
    display: grid;
    grid-template-columns: 1.15fr 0.85fr;
    border: 1px solid #94A3B8;
    margin-bottom: 6px;
  }
  .totals-left {
    padding: ${isA5 ? '6px 8px' : '8px 10px'};
    border-right: 1px solid #94A3B8;
    font-size: ${isA5 ? '8px' : '9.5px'};
    color: #475569;
  }
  .totals-right {
    padding: ${isA5 ? '6px 8px' : '8px 10px'};
  }
  .tot-row {
    display: flex;
    justify-content: space-between;
    padding: 1.5px 0;
  }
  .tot-grand {
    border-top: 1.5px solid #0F172A;
    margin-top: 4px;
    padding-top: 4px;
    font-size: ${isA5 ? '11px' : '12.5px'};
    font-weight: 700;
    color: ${isTax ? '#2563EB' : '#0F172A'};
  }
  .words-block {
    border: 1px solid #94A3B8;
    background: #F8FAFC;
    padding: ${isA5 ? '4px 8px' : '5px 10px'};
    font-weight: 600;
    margin-bottom: 6px;
  }
  .hsn-summary-block {
    margin-bottom: 6px;
  }
  .hsn-title {
    font-weight: 700;
    font-size: ${isA5 ? '8px' : '9.5px'};
    background: #F1F5F9;
    border: 1px solid #94A3B8;
    border-bottom: 0;
    padding: 3px 6px;
    text-transform: uppercase;
  }
  .signature-block {
    display: grid;
    grid-template-columns: 1fr 1fr;
    border: 1px solid #94A3B8;
  }
  .sig-box {
    padding: ${isA5 ? '6px 8px' : '8px 10px'};
    height: ${isA5 ? '44px' : '54px'};
    display: flex;
    flex-direction: column;
    justify-content: space-between;
    font-size: ${isA5 ? '8px' : '9.5px'};
  }
  .sig-box:first-child {
    border-right: 1px solid #94A3B8;
    justify-content: flex-end;
    color: #64748B;
  }
</style>
</head>
<body>
  <div class="doc">
    ${data.isDuplicate ? '<div class="dup-banner">*** DUPLICATE COPY — ISSUED FOR REFERENCE / RECORD ***</div>' : ''}
    <div class="header-box">
      <div class="brand-left">
        <svg width="${isA5 ? '22' : '26'}" height="${isA5 ? '22' : '26'}" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="2" y="3" width="5" height="18" fill="#0F172A" />
          <rect x="9.5" y="7" width="5" height="14" fill="#2563EB" />
          <rect x="17" y="3" width="5" height="18" fill="#0F172A" />
        </svg>
        <div>
          <h1 class="doc-title">${isTax ? 'TAX INVOICE' : 'ESTIMATE MEMO'}</h1>
          <p class="doc-sub">${
            isTax
              ? 'Issued under Section 31 of CGST Act, 2017'
              : 'Commercial Estimate & Dispatch Memo — Non-Statutory'
          }</p>
        </div>
      </div>
      <div class="r">
        <span class="copy-tag">${
          data.isDuplicate
            ? 'Duplicate Copy'
            : isTax
            ? 'Original for Recipient'
            : 'Commercial Copy'
        }</span>
        <div class="muted mono" style="font-size:8px;margin-top:2px;">${format} Format</div>
      </div>
    </div>

    <div class="meta-grid">
      <div class="meta-cell">
        <div class="seller-name">${storeName}</div>
        ${storeAddress ? `<div class="muted">${storeAddress}</div>` : ''}
        ${storePhone ? `<div class="muted">Ph: ${storePhone}</div>` : ''}
        ${isTax && storeGstin ? `<div class="bold mono" style="margin-top:2px;">GSTIN: ${storeGstin}</div>` : ''}
        ${isTax ? `<div class="muted">State: ${stateName} (Code: ${stateCode})</div>` : ''}
      </div>
      <div class="meta-cell">
        <div class="meta-kv">
          <div>
            <span class="kv-lbl">Document No</span>
            <span class="kv-val mono">${escapeHtmlPrint(data.invoiceNumber)}</span>
          </div>
          <div>
            <span class="kv-lbl">Date</span>
            <span class="kv-val mono">${escapeHtmlPrint(data.invoiceDate)}</span>
          </div>
          <div>
            <span class="kv-lbl">Payment Mode</span>
            <span class="kv-val">${escapeHtmlPrint(data.paymentMode || 'CASH')}</span>
          </div>
          ${
            isTax
              ? `<div>
                   <span class="kv-lbl">Place of Supply</span>
                   <span class="kv-val">${escapeHtmlPrint(sanitizePdfText(data.placeOfSupply || `${data.customerState || stateName} (${data.customerStateCode || stateCode})`))}</span>
                 </div>`
              : `<div>
                   <span class="kv-lbl">Document Type</span>
                   <span class="kv-val">Estimate Memo</span>
                 </div>`
          }
          ${
            data.transporterName || data.lrNumber
              ? `<div style="grid-column:span 2;margin-top:2px;">
                   <span class="kv-lbl">Dispatch / LR</span>
                   <span class="mono">${escapeHtmlPrint(sanitizePdfText([data.transporterName, data.lrNumber ? `LR: ${data.lrNumber}` : ''].filter(Boolean).join(' | ')))}</span>
                 </div>`
              : ''
          }
        </div>
      </div>
    </div>

    <div class="buyer-box">
      <div>
        <span class="kv-lbl">${isTax ? 'Billed To (Buyer)' : 'Customer'}</span>
        <div class="bold" style="font-size:${isA5 ? '10px' : '12px'};margin-top:1px;">${customerName}</div>
        ${customerAddress ? `<div class="muted">${customerAddress}</div>` : ''}
        ${customerShipping && customerShipping !== customerAddress ? `<div class="muted">Ship To: ${customerShipping}</div>` : ''}
        ${customerPhone ? `<div class="muted">Contact: ${customerPhone}</div>` : ''}
      </div>
      <div>
        ${
          isTax
            ? `${customerGstin ? `<div class="bold mono">Buyer GSTIN: ${customerGstin}</div>` : '<div class="muted">Unregistered Consumer (B2C)</div>'}
               <div class="muted">State: ${escapeHtmlPrint(sanitizePdfText(data.customerState || stateName))} (${escapeHtmlPrint(sanitizePdfText(data.customerStateCode || stateCode))})</div>`
            : `<div class="muted">Area / Location: ${escapeHtmlPrint(sanitizePdfText(data.customerState || 'Local'))}</div>`
        }
      </div>
    </div>

    <table>
      <thead>
        <tr>
          <th class="c" style="width:24px;">#</th>
          <th style="text-align:left;">Description of Goods</th>
          ${isTax ? '<th class="c" style="width:52px;">HSN</th>' : ''}
          <th class="r" style="width:42px;">Qty</th>
          <th class="c" style="width:38px;">Unit</th>
          <th class="r" style="width:62px;">Rate</th>
          <th class="r" style="width:46px;">Disc</th>
          ${isTax ? '<th class="r" style="width:66px;">Taxable</th><th class="c" style="width:38px;">GST %</th>' : ''}
          <th class="r" style="width:74px;">Amount</th>
        </tr>
      </thead>
      <tbody>
        ${itemRowsHtml}
      </tbody>
    </table>

    <div class="totals-block">
      <div class="totals-left">
        <div class="bold" style="color:#0F172A;margin-bottom:3px;">Terms &amp; Settlement Notes</div>
        <div>1. Goods once sold will not be taken back without valid bill.</div>
        <div>2. Subject to local jurisdiction.</div>
      </div>
      <div class="totals-right">
        <div class="tot-row"><span class="muted">Gross Subtotal</span><span class="num">${formatInrHtml(data.subtotalPaise)}</span></div>
        ${data.discountPaise > 0 ? `<div class="tot-row"><span class="muted">Line Discounts</span><span class="num">-${formatInrHtml(data.discountPaise)}</span></div>` : ''}
        ${addlDisc > 0 ? `<div class="tot-row"><span class="muted">Addl Discount</span><span class="num">-${formatInrHtml(addlDisc)}</span></div>` : ''}
        ${data.freightChargesPaise && data.freightChargesPaise > 0 ? `<div class="tot-row"><span class="muted">Freight Charges</span><span class="num">+${formatInrHtml(data.freightChargesPaise)}</span></div>` : ''}
        ${data.transportChargesPaise && data.transportChargesPaise > 0 ? `<div class="tot-row"><span class="muted">Transport Charges</span><span class="num">+${formatInrHtml(data.transportChargesPaise)}</span></div>` : ''}
        ${data.packingChargesPaise && data.packingChargesPaise > 0 ? `<div class="tot-row"><span class="muted">Packing Charges</span><span class="num">+${formatInrHtml(data.packingChargesPaise)}</span></div>` : ''}
        ${
          isTax
            ? `<div class="tot-row"><span class="muted">CGST</span><span class="num">${formatInrHtml(data.cgstPaise)}</span></div>
               <div class="tot-row"><span class="muted">SGST</span><span class="num">${formatInrHtml(data.sgstPaise)}</span></div>
               ${data.igstPaise > 0 ? `<div class="tot-row"><span class="muted">IGST</span><span class="num">${formatInrHtml(data.igstPaise)}</span></div>` : ''}`
            : ''
        }
        ${data.roundOffPaise !== 0 ? `<div class="tot-row"><span class="muted">Round Off</span><span class="num">${formatInrHtml(data.roundOffPaise)}</span></div>` : ''}
        <div class="tot-row tot-grand">
          <span>${isTax ? 'INVOICE TOTAL' : 'ESTIMATE TOTAL'}</span>
          <span class="num">${formatInrHtml(data.totalPaise)}</span>
        </div>
        ${data.cashTenderedPaise && data.cashTenderedPaise > 0 ? `<div class="tot-row"><span class="muted">Paid Applied</span><span class="num">${formatInrHtml(data.cashTenderedPaise)}</span></div>` : ''}
        ${data.balanceDuePaise && data.balanceDuePaise > 0 ? `<div class="tot-row bold"><span>Balance Due</span><span class="num">${formatInrHtml(data.balanceDuePaise)}</span></div>` : ''}
      </div>
    </div>

    <div class="words-block">
      Amount in Words: ${escapeHtmlPrint(amountInIndianWords(data.totalPaise))}
    </div>

    ${
      isTax && hsnRows.length > 0
        ? `<div class="hsn-summary-block">
             <div class="hsn-title">HSN / SAC Tax Summary</div>
             <table style="margin-bottom:0;">
               <thead>
                 <tr>
                   <th style="text-align:left;">HSN</th>
                   <th class="c">GST %</th>
                   <th class="r">Taxable</th>
                   ${
                     isInter
                       ? '<th class="r">IGST</th>'
                       : '<th class="r">CGST</th><th class="r">SGST</th>'
                   }
                   <th class="r">Total Tax</th>
                 </tr>
               </thead>
               <tbody>
                 ${hsnRows
                   .map(
                     (h) => `
                   <tr>
                     <td class="mono">${escapeHtmlPrint(h.hsn)}</td>
                     <td class="c num">${h.rate}%</td>
                     <td class="r num">${formatInrHtml(h.taxablePaise, false)}</td>
                     ${
                       isInter
                         ? `<td class="r num">${formatInrHtml(h.igstPaise, false)}</td>`
                         : `<td class="r num">${formatInrHtml(h.cgstPaise, false)}</td><td class="r num">${formatInrHtml(h.sgstPaise, false)}</td>`
                     }
                     <td class="r num bold">${formatInrHtml(h.cgstPaise + h.sgstPaise + h.igstPaise, false)}</td>
                   </tr>`
                   )
                   .join('')}
               </tbody>
             </table>
           </div>`
        : ''
    }

    <div class="signature-block">
      <div class="sig-box">Receiver Signature / Acceptance</div>
      <div class="sig-box r">
        <div class="bold">For ${storeName}</div>
        <div class="muted">Authorized Signatory</div>
      </div>
    </div>
  </div>
</body>
</html>`;
}

/**
 * Unified hidden <iframe> HTML print trigger used for A4, A5, 80mm, and 58mm prints.
 * Cleans up cleanly after `afterprint` or safety timeout with zero dashboard bleed.
 */
export function printHtmlInIsolatedIframe(html: string): Promise<{ ok: boolean; error?: string }> {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return Promise.resolve({ ok: false, error: 'DOM print is unavailable outside browser.' });
  }

  return new Promise((resolve) => {
    try {
      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      iframe.style.opacity = '0';
      iframe.style.pointerEvents = 'none';
      iframe.setAttribute('aria-hidden', 'true');

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        setTimeout(() => {
          if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        }, 1200);
      };

      const timeoutGuard = setTimeout(() => {
        cleanup();
        resolve({ ok: true });
      }, 8000);

      iframe.onload = () => {
        try {
          const win = iframe.contentWindow;
          if (!win) {
            clearTimeout(timeoutGuard);
            cleanup();
            resolve({ ok: false, error: 'Print iframe contentWindow unavailable.' });
            return;
          }
          win.onafterprint = () => {
            clearTimeout(timeoutGuard);
            cleanup();
          };
          win.focus();
          win.print();
          clearTimeout(timeoutGuard);
          cleanup();
          resolve({ ok: true });
        } catch (err: any) {
          clearTimeout(timeoutGuard);
          cleanup();
          resolve({ ok: false, error: err?.message || String(err) });
        }
      };

      document.body.appendChild(iframe);
      iframe.srcdoc = html;
    } catch (err: any) {
      resolve({ ok: false, error: err?.message || String(err) });
    }
  });
}

export function downloadPdfBlob(blob: Blob, filename: string): void {
  if (typeof document === 'undefined' || typeof URL === 'undefined') return;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    if (a.parentNode) a.parentNode.removeChild(a);
    URL.revokeObjectURL(url);
  }, 1500);
}

/**
 * Renders the generated PDF Blob inside a temporary hidden <iframe>, triggers print(),
 * and revokes the Object URL cleanly on completion without printing any dashboard chrome.
 */
export function printPdfBlob(blob: Blob): Promise<{ ok: boolean; error?: string }> {
  if (typeof document === 'undefined' || typeof window === 'undefined' || typeof URL === 'undefined') {
    return Promise.resolve({ ok: false, error: 'PDF iframe printing requires a browser DOM.' });
  }

  return new Promise((resolve) => {
    const blobUrl = URL.createObjectURL(blob);
    const iframe = document.createElement('iframe');
    iframe.style.position = 'fixed';
    iframe.style.right = '0';
    iframe.style.bottom = '0';
    iframe.style.width = '1px';
    iframe.style.height = '1px';
    iframe.style.border = '0';
    iframe.style.opacity = '0';
    iframe.style.pointerEvents = 'none';
    iframe.setAttribute('aria-hidden', 'true');

    let cleaned = false;
    const cleanup = () => {
      if (cleaned) return;
      cleaned = true;
      setTimeout(() => {
        if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
        URL.revokeObjectURL(blobUrl);
      }, 2500);
    };

    const timeoutGuard = setTimeout(() => {
      cleanup();
      resolve({ ok: true });
    }, 8000);

    iframe.onload = () => {
      try {
        const win = iframe.contentWindow;
        if (!win) {
          clearTimeout(timeoutGuard);
          cleanup();
          resolve({ ok: false, error: 'PDF iframe contentWindow unavailable.' });
          return;
        }
        win.onafterprint = () => {
          clearTimeout(timeoutGuard);
          cleanup();
        };
        setTimeout(() => {
          try {
            win.focus();
            win.print();
            clearTimeout(timeoutGuard);
            cleanup();
            resolve({ ok: true });
          } catch (printErr: any) {
            clearTimeout(timeoutGuard);
            cleanup();
            resolve({ ok: false, error: printErr?.message || String(printErr) });
          }
        }, 120);
      } catch (err: any) {
        clearTimeout(timeoutGuard);
        cleanup();
        resolve({ ok: false, error: err?.message || String(err) });
      }
    };

    iframe.src = blobUrl;
    document.body.appendChild(iframe);
  });
}
