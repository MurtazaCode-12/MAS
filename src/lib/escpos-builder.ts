/**
 * Raw ESC/POS Byte Generator (80mm / 48 chars & 58mm / 32 chars)
 * + Isolated Thermal Iframe HTML Renderer for Browser Counters.
 *
 * Guarantees:
 * - Strictly ASCII output (formats amounts as `Rs. X.XX`, zero UTF-8 `₹` bytes)
 * - Strictly English commercial labels (never renders marname / mar_address)
 * - Zero GST/tax lines on ESTIMATE MEMO (KACCHA_ESTIMATE)
 * - Every printed line <= widthChars (48 or 32)
 */

import type { BillPrintData } from './printer';
import { computePercentagePaise, splitIntraStateGstPaise, toRupees } from './money';
import { printHtmlInIsolatedIframe } from './print-pdf';

export interface EscPosStoreInfo {
  name?: string;
  legalName?: string;
  address?: string;
  phone?: string;
  gstin?: string;
  stateName?: string;
  stateCode?: string;
}

export interface EscPosOptions {
  autoCut?: boolean;
  openDrawer?: boolean;
}

export function sanitizeEscPosAscii(input?: string | null): string {
  if (!input) return '';
  return String(input)
    .replace(/₹/g, 'Rs.')
    .replace(/[—–]/g, '-')
    .replace(/[•·]/g, '*')
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/…/g, '...')
    // Replace remaining non-ASCII bytes with space so budget thermal printers never print garbage
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function formatRsAscii(paise: number | null | undefined): string {
  const num = Number(paise || 0);
  const absStr = toRupees(Math.abs(num));
  const [intPart, decPart] = absStr.split('.');
  // Indian comma grouping in pure ASCII
  const formattedInt = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  const indianInt =
    intPart.length > 3
      ? intPart.slice(0, intPart.length - 3).replace(/\B(?=(\d{2})+(?!\d))/g, ',') +
        ',' +
        intPart.slice(intPart.length - 3)
      : formattedInt;
  const sign = num < 0 ? '-' : '';
  return `${sign}Rs. ${indianInt}.${decPart}`;
}

export function wrapAsciiLines(text: string, width: number): string[] {
  const clean = sanitizeEscPosAscii(text);
  if (!clean) return [];
  const words = clean.split(' ');
  const lines: string[] = [];
  let current = '';

  for (const w of words) {
    if (w.length > width) {
      if (current) {
        lines.push(current);
        current = '';
      }
      for (let i = 0; i < w.length; i += width) {
        lines.push(w.slice(i, i + width));
      }
      continue;
    }
    const candidate = current ? `${current} ${w}` : w;
    if (candidate.length <= width) {
      current = candidate;
    } else {
      lines.push(current);
      current = w;
    }
  }
  if (current) lines.push(current);
  return lines;
}

export function padTwoColumns(left: string, right: string, width: number): string {
  const cleanLeft = sanitizeEscPosAscii(left);
  const cleanRight = sanitizeEscPosAscii(right);
  if (cleanRight.length >= width) return cleanRight.slice(0, width);
  const maxLeft = Math.max(0, width - cleanRight.length - 1);
  const clippedLeft = cleanLeft.length > maxLeft ? cleanLeft.slice(0, maxLeft) : cleanLeft;
  const spaces = Math.max(1, width - clippedLeft.length - cleanRight.length);
  return `${clippedLeft}${' '.repeat(spaces)}${cleanRight}`;
}

function centerAscii(text: string, width: number): string {
  const clean = sanitizeEscPosAscii(text).slice(0, width);
  const leftPad = Math.max(0, Math.floor((width - clean.length) / 2));
  return `${' '.repeat(leftPad)}${clean}`;
}

interface ReceiptLine {
  text: string;
  align?: 'LEFT' | 'CENTER';
  bold?: boolean;
  doubleSize?: boolean;
}

function buildReceiptLines(
  voucher: BillPrintData,
  store: EscPosStoreInfo,
  widthChars: 48 | 32
): ReceiptLine[] {
  const sep = '-'.repeat(widthChars);
  const dblSep = '='.repeat(widthChars);
  const isTax = voucher.invoiceType === 'PAKKA_GST';

  const storeName = sanitizeEscPosAscii(store.name || voucher.storeName || 'MAS ENTERPRISE').toUpperCase();
  const storeAddress = sanitizeEscPosAscii(store.address || voucher.storeAddress || '');
  const storePhone = sanitizeEscPosAscii(store.phone || voucher.storePhone || '');
  const storeGstin = sanitizeEscPosAscii(store.gstin || voucher.storeGstin || '');

  // Strictly English commercial buyer details (no marname / mar_address)
  const customerDisplay = sanitizeEscPosAscii(
    (isTax && voucher.customerLegalName ? voucher.customerLegalName : voucher.customerName) ||
      'Counter Cash Customer'
  );
  const customerPhone = sanitizeEscPosAscii(voucher.customerWhatsapp || voucher.customerPhone || '');
  const customerGstin = isTax ? sanitizeEscPosAscii(voucher.customerGstin || '') : '';

  const lines: ReceiptLine[] = [];

  lines.push({ text: storeName.slice(0, widthChars), align: 'CENTER', bold: true, doubleSize: true });
  for (const addrLine of wrapAsciiLines(storeAddress, widthChars)) {
    lines.push({ text: addrLine, align: 'CENTER' });
  }
  if (storePhone) {
    lines.push({ text: `Ph: ${storePhone}`.slice(0, widthChars), align: 'CENTER' });
  }
  if (isTax && storeGstin) {
    lines.push({ text: `GSTIN: ${storeGstin}`.slice(0, widthChars), align: 'CENTER', bold: true });
  }

  lines.push({ text: dblSep, align: 'LEFT' });
  if (voucher.isDuplicate) {
    lines.push({ text: '*** DUPLICATE COPY ***', align: 'CENTER', bold: true });
  }
  lines.push({
    text: isTax ? 'TAX INVOICE' : 'ESTIMATE MEMO',
    align: 'CENTER',
    bold: true,
  });
  lines.push({ text: dblSep, align: 'LEFT' });

  lines.push({ text: padTwoColumns(`No: ${voucher.invoiceNumber}`, `Dt: ${voucher.invoiceDate}`, widthChars), bold: true });
  for (const custLine of wrapAsciiLines(`Party: ${customerDisplay}`, widthChars)) {
    lines.push({ text: custLine });
  }
  if (customerPhone) {
    lines.push({ text: `Mob: ${customerPhone}`.slice(0, widthChars) });
  }
  if (customerGstin) {
    lines.push({ text: `Party GSTIN: ${customerGstin}`.slice(0, widthChars) });
  }

  lines.push({ text: sep });
  if (widthChars >= 48) {
    lines.push({ text: 'ITEM                         QTYxRATE     AMOUNT', bold: true });
  } else {
    lines.push({ text: 'ITEM            QTYxRATE  AMOUNT', bold: true });
  }
  lines.push({ text: sep });

  for (let i = 0; i < voucher.items.length; i++) {
    const it = voucher.items[i];
    const variantParts = [
      it.variantType && it.variantType !== 'Standard' ? it.variantType : '',
      it.variantSize && it.variantSize !== 'Standard' ? it.variantSize : '',
    ].filter(Boolean);
    const fullItemName = variantParts.length > 0 ? `${it.name} (${variantParts.join(' ')})` : it.name;

    for (const nameLine of wrapAsciiLines(`${i + 1}. ${fullItemName}`, widthChars)) {
      lines.push({ text: nameLine, bold: true });
    }

    const qtyText = `${it.qty} ${sanitizeEscPosAscii(it.uom || 'PCS')} x ${toRupees(it.unitRatePaise)}`;
    const amtText = formatRsAscii(it.totalPaise);
    lines.push({ text: padTwoColumns(`  ${qtyText}`, amtText, widthChars) });

    if (it.discountPaise && it.discountPaise > 0) {
      const discLabel =
        it.discountType === 'FLAT'
          ? `  Disc: -${formatRsAscii(it.discountPaise)}`
          : `  Disc ${it.discountValue || 0}%: -${formatRsAscii(it.discountPaise)}`;
      lines.push({ text: discLabel.slice(0, widthChars) });
    }
    if (isTax && it.hsn) {
      lines.push({
        text: `  HSN: ${sanitizeEscPosAscii(it.hsn)} | GST ${it.gstRate || 0}%`.slice(0, widthChars),
      });
    }
  }

  lines.push({ text: sep });
  lines.push({ text: padTwoColumns('Subtotal', formatRsAscii(voucher.subtotalPaise), widthChars) });

  if (voucher.discountPaise > 0) {
    lines.push({ text: padTwoColumns('Line Discounts', `-${formatRsAscii(voucher.discountPaise)}`, widthChars) });
  }
  const addlDisc = voucher.additionalDiscountPaise || voucher.invoiceDiscountPaise || 0;
  if (addlDisc > 0) {
    lines.push({ text: padTwoColumns('Addl Discount', `-${formatRsAscii(addlDisc)}`, widthChars) });
  }
  if (voucher.freightChargesPaise && voucher.freightChargesPaise > 0) {
    lines.push({ text: padTwoColumns('Freight Charges', `+${formatRsAscii(voucher.freightChargesPaise)}`, widthChars) });
  }
  if (voucher.transportChargesPaise && voucher.transportChargesPaise > 0) {
    lines.push({ text: padTwoColumns('Transport Charges', `+${formatRsAscii(voucher.transportChargesPaise)}`, widthChars) });
  }
  if (voucher.packingChargesPaise && voucher.packingChargesPaise > 0) {
    lines.push({ text: padTwoColumns('Packing Charges', `+${formatRsAscii(voucher.packingChargesPaise)}`, widthChars) });
  }

  // Tax rows strictly restricted to PAKKA_GST Tax Invoices
  if (isTax) {
    if (voucher.cgstPaise > 0) {
      lines.push({ text: padTwoColumns('CGST', formatRsAscii(voucher.cgstPaise), widthChars) });
    }
    if (voucher.sgstPaise > 0) {
      lines.push({ text: padTwoColumns('SGST', formatRsAscii(voucher.sgstPaise), widthChars) });
    }
    if (voucher.igstPaise > 0) {
      lines.push({ text: padTwoColumns('IGST', formatRsAscii(voucher.igstPaise), widthChars) });
    }
  }

  if (voucher.roundOffPaise !== 0) {
    lines.push({ text: padTwoColumns('Round Off', formatRsAscii(voucher.roundOffPaise), widthChars) });
  }

  lines.push({ text: dblSep });
  lines.push({
    text: padTwoColumns('GRAND TOTAL', formatRsAscii(voucher.totalPaise), widthChars),
    bold: true,
  });
  lines.push({ text: dblSep });

  lines.push({
    text: padTwoColumns('Payment Mode', sanitizeEscPosAscii(voucher.paymentMode || 'CASH'), widthChars),
  });
  if (voucher.cashTenderedPaise && voucher.cashTenderedPaise > 0) {
    lines.push({
      text: padTwoColumns('Paid / Tendered', formatRsAscii(voucher.cashTenderedPaise), widthChars),
    });
    if (voucher.changeReturnedPaise && voucher.changeReturnedPaise > 0) {
      lines.push({
        text: padTwoColumns('Change Return', formatRsAscii(voucher.changeReturnedPaise), widthChars),
      });
    }
  }
  if (voucher.balanceDuePaise && voucher.balanceDuePaise > 0) {
    lines.push({
      text: padTwoColumns('BALANCE DUE', formatRsAscii(voucher.balanceDuePaise), widthChars),
      bold: true,
    });
  }

  lines.push({ text: sep });
  lines.push({ text: `Items: ${voucher.items.length}`, align: 'LEFT' });
  lines.push({ text: 'Thank you for your business!', align: 'CENTER', bold: true });

  return lines;
}

/**
 * Plain-text thermal preview (strict ASCII, exact column width 48 or 32).
 */
export function formatThermalPlainText(
  voucher: BillPrintData,
  store: EscPosStoreInfo = {},
  widthChars: 48 | 32 = 48
): string {
  const built = buildReceiptLines(voucher, store, widthChars);
  return (
    built
      .map((l) => (l.align === 'CENTER' ? centerAscii(l.text, widthChars) : l.text.slice(0, widthChars)))
      .join('\n') + '\n\n\n\n'
  );
}

/**
 * Pure TypeScript ESC/POS binary byte buffer builder for 80mm (48 cols) & 58mm (32 cols).
 * Emits standard ESC/POS opcodes (Init 0x1B 0x40, Align, Bold, Double-Size, Partial Cut, Drawer Kick).
 */
export function buildEscPosReceipt(
  voucher: BillPrintData,
  store: EscPosStoreInfo = {},
  widthChars: 48 | 32 = 48,
  opts: EscPosOptions = {}
): Uint8Array {
  const autoCut = opts.autoCut ?? true;
  const openDrawer = opts.openDrawer ?? false;

  const bytes: number[] = [];
  const push = (...vals: number[]) => bytes.push(...vals);
  const pushAscii = (text: string) => {
    const clean = sanitizeEscPosAscii(text).slice(0, widthChars);
    for (let i = 0; i < clean.length; i++) {
      bytes.push(clean.charCodeAt(i) & 0x7f);
    }
    bytes.push(0x0a); // LF
  };

  // ESC @ - Initialize printer
  push(0x1b, 0x40);

  const lines = buildReceiptLines(voucher, store, widthChars);
  for (const line of lines) {
    // Alignment
    if (line.align === 'CENTER') {
      push(0x1b, 0x61, 0x01);
    } else {
      push(0x1b, 0x61, 0x00);
    }
    // Emphasis
    push(0x1b, 0x45, line.bold ? 0x01 : 0x00);
    // Character size (double height + double width only on store header when requested)
    if (line.doubleSize) {
      push(0x1d, 0x21, widthChars >= 48 ? 0x11 : 0x01);
    } else {
      push(0x1d, 0x21, 0x00);
    }

    pushAscii(line.text);
  }

  // Reset formatting + feed 4 blank lines
  push(0x1b, 0x45, 0x00);
  push(0x1d, 0x21, 0x00);
  push(0x1b, 0x61, 0x00);
  push(0x0a, 0x0a, 0x0a, 0x0a);

  // Partial Cut (GS V 66 3)
  if (autoCut) {
    push(0x1d, 0x56, 0x42, 0x03);
  }

  // Cash Drawer Kick (ESC p 0 25 250)
  if (openDrawer) {
    push(0x1b, 0x70, 0x00, 0x19, 0xfa);
  }

  return new Uint8Array(bytes);
}

/**
 * Generates an ESC/POS alignment ruler + store header test slip.
 */
export function buildEscPosTestSlip(
  store: EscPosStoreInfo = {},
  widthChars: 48 | 32 = 48,
  opts: EscPosOptions = {}
): Uint8Array {
  const ruler = widthChars === 48
    ? '123456789012345678901234567890123456789012345678'
    : '12345678901234567890123456789012';
  const testVoucher: BillPrintData = {
    invoiceNumber: 'TEST-SLIP-001',
    invoiceType: 'KACCHA_ESTIMATE',
    invoiceDate: new Date().toISOString().split('T')[0],
    storeName: store.name || 'MAS ENTERPRISE',
    storeAddress: store.address || 'Workstation Printer Test',
    storePhone: store.phone,
    customerName: `Alignment Ruler (${widthChars} cols)`,
    items: [
      {
        name: ruler.slice(0, widthChars >= 48 ? 28 : 18),
        uom: 'PCS',
        qty: 2,
        unitRatePaise: 12500,
        taxablePaise: 25000,
        gstRate: 0,
        totalPaise: 25000,
      },
    ],
    subtotalPaise: 25000,
    discountPaise: 0,
    taxablePaise: 0,
    cgstPaise: 0,
    sgstPaise: 0,
    igstPaise: 0,
    roundOffPaise: 0,
    totalPaise: 25000,
    paymentMode: 'TEST',
  };

  return buildEscPosReceipt(testVoucher, store, widthChars, opts);
}

function escapeHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * Builds isolated, responsive HTML document for 80mm / 58mm thermal printing via hidden iframe.
 * Uses wrapped item names, tabular-nums currency columns, strict English commercial fields,
 * compact GST summary on Tax Invoices only, and exact @page thermal margins.
 */
export function buildThermalReceiptHtml(
  voucher: BillPrintData,
  store: EscPosStoreInfo = {},
  widthMm: 80 | 58 = 80
): string {
  const isTax = voucher.invoiceType === 'PAKKA_GST';
  const isNarrow = widthMm === 58;
  const pageMargin = isNarrow ? '1.5mm' : '2mm';
  const storeName = sanitizeEscPosAscii(store.name || voucher.storeName || 'MAS ENTERPRISE').toUpperCase();
  const storeAddress = sanitizeEscPosAscii(store.address || voucher.storeAddress || '');
  const storePhone = sanitizeEscPosAscii(store.phone || voucher.storePhone || '');
  const storeGstin = isTax ? sanitizeEscPosAscii(store.gstin || voucher.storeGstin || '') : '';

  const customerName = sanitizeEscPosAscii(
    (isTax && voucher.customerLegalName ? voucher.customerLegalName : voucher.customerName) ||
      'Counter Cash Customer'
  );
  const customerPhone = sanitizeEscPosAscii(voucher.customerWhatsapp || voucher.customerPhone || '');
  const customerGstin = isTax ? sanitizeEscPosAscii(voucher.customerGstin || '') : '';
  const addlDisc = voucher.additionalDiscountPaise || voucher.invoiceDiscountPaise || 0;

  const isInter = Boolean(voucher.igstPaise > 0);
  const thermalGstSlabs: Array<{ rate: number; taxablePaise: number; taxPaise: number }> = [];
  if (isTax) {
    const slabMap = new Map<number, number>();
    for (const it of voucher.items) {
      const rate = Number(it.gstRate || 0);
      slabMap.set(rate, (slabMap.get(rate) || 0) + (it.taxablePaise || 0));
    }
    for (const [rate, taxablePaise] of Array.from(slabMap.entries()).sort((a, b) => a[0] - b[0])) {
      let taxPaise = 0;
      if (isInter) {
        taxPaise = computePercentagePaise(taxablePaise, rate);
      } else {
        const s = splitIntraStateGstPaise(taxablePaise, rate);
        taxPaise = s.cgstPaise + s.sgstPaise;
      }
      thermalGstSlabs.push({ rate, taxablePaise, taxPaise });
    }
  }

  const itemRows = voucher.items
    .map((it, idx) => {
      const varParts = [
        it.variantType && it.variantType !== 'Standard' ? it.variantType : '',
        it.variantSize && it.variantSize !== 'Standard' ? it.variantSize : '',
      ].filter(Boolean);
      const itemTitle =
        varParts.length > 0
          ? `${idx + 1}. ${sanitizeEscPosAscii(it.name)} (${sanitizeEscPosAscii(varParts.join(' '))})`
          : `${idx + 1}. ${sanitizeEscPosAscii(it.name)}`;

      const qtyRate = `${it.qty} ${sanitizeEscPosAscii(it.uom || 'PCS')} x Rs.${toRupees(it.unitRatePaise)}`;
      const lineAmt = formatRsAscii(it.totalPaise);
      const metaParts: string[] = [];
      if (it.discountPaise && it.discountPaise > 0) {
        metaParts.push(
          it.discountType === 'FLAT'
            ? `Disc: -${formatRsAscii(it.discountPaise)}`
            : `Disc ${it.discountValue || 0}%: -${formatRsAscii(it.discountPaise)}`
        );
      }
      if (isTax && it.hsn) {
        metaParts.push(`HSN ${sanitizeEscPosAscii(it.hsn)} (${it.gstRate || 0}%)`);
      }

      return `
      <div class="item-row">
        <div class="item-name">${escapeHtml(itemTitle)}</div>
        <div class="item-calc">
          <span class="qty-rate">${escapeHtml(qtyRate)}</span>
          <span class="amt num">${escapeHtml(lineAmt)}</span>
        </div>
        ${metaParts.length > 0 ? `<div class="item-meta">${escapeHtml(metaParts.join(' | '))}</div>` : ''}
      </div>`;
    })
    .join('');

  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(voucher.invoiceNumber)}</title>
<style>
  @page {
    size: ${widthMm}mm auto;
    margin: ${pageMargin};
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
    color: #000000;
    width: 100%;
    max-width: ${widthMm}mm;
    overflow-x: hidden;
    font-family: ui-monospace, 'Cascadia Mono', 'Courier New', monospace;
    font-size: ${isNarrow ? '10px' : '11px'};
    line-height: 1.3;
  }
  .slip {
    width: 100%;
    padding: 1mm 0.5mm;
    word-wrap: break-word;
    overflow-wrap: break-word;
  }
  .center { text-align: center; }
  .bold { font-weight: 700; }
  .num { font-variant-numeric: tabular-nums; }
  .store-name {
    font-size: ${isNarrow ? '12px' : '14px'};
    font-weight: 700;
    letter-spacing: 0.03em;
  }
  .sep-dbl {
    border-top: 2px dashed #000000;
    margin: 4px 0;
  }
  .sep-thin {
    border-top: 1px dashed #000000;
    margin: 3px 0;
  }
  .doc-banner {
    text-align: center;
    font-weight: 700;
    font-size: ${isNarrow ? '11px' : '12px'};
    letter-spacing: 0.05em;
  }
  .kv {
    display: flex;
    justify-content: space-between;
    gap: 4px;
  }
  .item-row {
    padding: 2px 0;
    break-inside: avoid;
    page-break-inside: avoid;
  }
  .item-name {
    font-weight: 700;
    word-break: break-word;
  }
  .item-calc {
    display: flex;
    justify-content: space-between;
    gap: 6px;
  }
  .qty-rate {
    padding-left: 6px;
  }
  .amt {
    font-weight: 700;
    white-space: nowrap;
  }
  .item-meta {
    padding-left: 6px;
    font-size: ${isNarrow ? '9px' : '10px'};
  }
  .grand {
    font-size: ${isNarrow ? '12px' : '13px'};
    font-weight: 700;
    padding: 2px 0;
  }
</style>
</head>
<body>
  <div class="slip">
    <div class="center store-name">${escapeHtml(storeName)}</div>
    ${storeAddress ? `<div class="center">${escapeHtml(storeAddress)}</div>` : ''}
    ${storePhone ? `<div class="center">Ph: ${escapeHtml(storePhone)}</div>` : ''}
    ${isTax && storeGstin ? `<div class="center bold">GSTIN: ${escapeHtml(storeGstin)}</div>` : ''}

    <div class="sep-dbl"></div>
    ${voucher.isDuplicate ? '<div class="center bold">*** DUPLICATE COPY ***</div>' : ''}
    <div class="doc-banner">${isTax ? 'TAX INVOICE' : 'ESTIMATE MEMO'}</div>
    <div class="sep-dbl"></div>

    <div class="kv bold">
      <span>No: ${escapeHtml(sanitizeEscPosAscii(voucher.invoiceNumber))}</span>
      <span class="num">${escapeHtml(sanitizeEscPosAscii(voucher.invoiceDate))}</span>
    </div>
    <div>Party: ${escapeHtml(customerName)}</div>
    ${customerPhone ? `<div>Mob: ${escapeHtml(customerPhone)}</div>` : ''}
    ${customerGstin ? `<div class="bold">Party GSTIN: ${escapeHtml(customerGstin)}</div>` : ''}

    <div class="sep-thin"></div>
    <div class="kv bold">
      <span>ITEM / QTY x RATE</span>
      <span>AMOUNT</span>
    </div>
    <div class="sep-thin"></div>

    ${itemRows}

    <div class="sep-thin"></div>
    <div class="kv"><span>Subtotal</span><span class="num">${escapeHtml(formatRsAscii(voucher.subtotalPaise))}</span></div>
    ${voucher.discountPaise > 0 ? `<div class="kv"><span>Line Discounts</span><span class="num">-${escapeHtml(formatRsAscii(voucher.discountPaise))}</span></div>` : ''}
    ${addlDisc > 0 ? `<div class="kv"><span>Addl Discount</span><span class="num">-${escapeHtml(formatRsAscii(addlDisc))}</span></div>` : ''}
    ${voucher.freightChargesPaise && voucher.freightChargesPaise > 0 ? `<div class="kv"><span>Freight</span><span class="num">+${escapeHtml(formatRsAscii(voucher.freightChargesPaise))}</span></div>` : ''}
    ${voucher.transportChargesPaise && voucher.transportChargesPaise > 0 ? `<div class="kv"><span>Transport</span><span class="num">+${escapeHtml(formatRsAscii(voucher.transportChargesPaise))}</span></div>` : ''}
    ${voucher.packingChargesPaise && voucher.packingChargesPaise > 0 ? `<div class="kv"><span>Packing</span><span class="num">+${escapeHtml(formatRsAscii(voucher.packingChargesPaise))}</span></div>` : ''}
    ${
      isTax
        ? `${voucher.cgstPaise > 0 ? `<div class="kv"><span>CGST</span><span class="num">${escapeHtml(formatRsAscii(voucher.cgstPaise))}</span></div>` : ''}
           ${voucher.sgstPaise > 0 ? `<div class="kv"><span>SGST</span><span class="num">${escapeHtml(formatRsAscii(voucher.sgstPaise))}</span></div>` : ''}
           ${voucher.igstPaise > 0 ? `<div class="kv"><span>IGST</span><span class="num">${escapeHtml(formatRsAscii(voucher.igstPaise))}</span></div>` : ''}
           ${
             thermalGstSlabs.length > 0
               ? `<div class="sep-thin"></div>
                  <div class="bold" style="font-size:${isNarrow ? '9px' : '10px'};">GST SUMMARY</div>
                  ${thermalGstSlabs
                    .map(
                      (s) =>
                        `<div class="kv item-meta" style="padding-left:0;"><span>${s.rate}% on ${escapeHtml(formatRsAscii(s.taxablePaise))}</span><span class="num">${escapeHtml(formatRsAscii(s.taxPaise))}</span></div>`
                    )
                    .join('')}`
               : ''
           }`
        : ''
    }
    ${voucher.roundOffPaise !== 0 ? `<div class="kv"><span>Round Off</span><span class="num">${escapeHtml(formatRsAscii(voucher.roundOffPaise))}</span></div>` : ''}

    <div class="sep-dbl"></div>
    <div class="kv grand">
      <span>GRAND TOTAL</span>
      <span class="num">${escapeHtml(formatRsAscii(voucher.totalPaise))}</span>
    </div>
    <div class="sep-dbl"></div>

    <div class="kv">
      <span>Mode: ${escapeHtml(sanitizeEscPosAscii(voucher.paymentMode || 'CASH'))}</span>
      <span>Items: ${voucher.items.length}</span>
    </div>
    ${voucher.cashTenderedPaise && voucher.cashTenderedPaise > 0 ? `<div class="kv"><span>Paid / Tendered</span><span class="num">${escapeHtml(formatRsAscii(voucher.cashTenderedPaise))}</span></div>` : ''}
    ${voucher.changeReturnedPaise && voucher.changeReturnedPaise > 0 ? `<div class="kv"><span>Change</span><span class="num">${escapeHtml(formatRsAscii(voucher.changeReturnedPaise))}</span></div>` : ''}
    ${voucher.balanceDuePaise && voucher.balanceDuePaise > 0 ? `<div class="kv bold"><span>BALANCE DUE</span><span class="num">${escapeHtml(formatRsAscii(voucher.balanceDuePaise))}</span></div>` : ''}

    <div class="sep-thin"></div>
    <div class="center bold" style="padding:4px 0 8px 0;">Thank you for your business!</div>
  </div>
</body>
</html>`;
}

/**
 * Prints an isolated thermal HTML slip inside a hidden iframe (no dashboard chrome).
 */
export function printThermalHtmlIframe(html: string): Promise<{ ok: boolean; error?: string }> {
  return printHtmlInIsolatedIframe(html);
}
