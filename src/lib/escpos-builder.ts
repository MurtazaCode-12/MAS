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
import { printHtmlDocumentSafely } from './print-engine';
import { buildThermalReceiptHtml } from './invoice-templates';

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

export { buildThermalReceiptHtml };

/**
 * Prints an isolated thermal HTML slip via the off-screen isolated iframe print engine.
 */
export function printThermalHtmlIframe(
  html: string,
  width: '80mm' | '58mm' = '80mm',
  documentTitle?: string
): Promise<{ ok: boolean; error?: string }> {
  return printHtmlDocumentSafely(html, width, documentTitle);
}
