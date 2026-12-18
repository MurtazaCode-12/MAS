/**
 * Unified Print Dispatcher
 * Routes every voucher (Save & Print, F9 Estimate, F10 Tax Invoice, All Bills) and Ledger Statement:
 * - A4 / A5 -> Standalone light-mode HTML via Isolated Iframe Print Engine (`printHtmlDocumentSafely`)
 * - 80mm / 58mm inside Tauri (Spooler / LAN TCP) -> Silent ESC/POS native invoke
 * - 80mm / 58mm in Browser (or fallback) -> Isolated thermal iframe HTML via `printHtmlDocumentSafely`
 *
 * Gracefully guards all @tauri-apps/api calls behind isTauriRuntime() so Cloudflare Pages static export never throws.
 */

import type { BillPrintData } from './printer';
import {
  PrintPaperFormat,
  loadWorkstationPrinterConfig,
} from './printer-config';
import {
  EscPosStoreInfo,
  formatThermalPlainText,
} from './escpos-builder';
import {
  buildA4InvoiceHtml,
  buildEstimateMemoHtml,
  buildLedgerStatementHtml,
  buildTestPrintHtml,
} from './invoice-templates';
import {
  printHtmlDocumentSafely,
} from './print-engine';
import {
  LedgerPdfInput,
  downloadPdfBlob,
  generateLedgerPdfBlob,
  generateVoucherPdfBlob,
} from './print-pdf';
import { dispatchThermalWithBridge } from './thermal-print-bridge';

export interface PrintDispatchResult {
  ok: boolean;
  format: PrintPaperFormat;
  channel:
    | 'HTML_IFRAME'
    | 'PDF_IFRAME'
    | 'THERMAL_IFRAME'
    | 'TAURI_WINDOWS_SPOOLER'
    | 'TAURI_LAN_TCP'
    | 'QZ_TRAY';
  message: string;
  error?: string;
  usedFallback?: boolean;
  fallbackReason?: string;
  fallbackSuggested?: boolean;
}

export function buildVoucherDocumentTitle(
  voucher: Pick<BillPrintData, 'invoiceType' | 'invoiceNumber' | 'invoiceDate'>
): string {
  const isTax = voucher.invoiceType === 'PAKKA_GST';
  const safeNum =
    String(voucher.invoiceNumber || (isTax ? 'Document' : '1'))
      .replace(/[^A-Za-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || (isTax ? 'Document' : '1');
  if (!isTax) {
    const ymMatch = String(voucher.invoiceDate || '').trim().match(/^(\d{4}-\d{2})/);
    const ym = ymMatch ? ymMatch[1] : new Date().toISOString().slice(0, 7);
    return `Memo-${ym}-${safeNum}`;
  }
  return voucher.invoiceNumber || 'TaxInvoice';
}

export async function printVoucher(
  voucher: BillPrintData,
  options?: {
    formatOverride?: PrintPaperFormat;
    storeMeta?: EscPosStoreInfo;
    forceBrowserFallback?: boolean;
  }
): Promise<PrintDispatchResult> {
  const cfg = loadWorkstationPrinterConfig();
  const isTax = voucher.invoiceType === 'PAKKA_GST';
  const format: PrintPaperFormat =
    options?.formatOverride || (isTax ? cfg.taxInvoiceFormat : cfg.estimateMemoFormat);
  const storeMeta: EscPosStoreInfo = {
    name: options?.storeMeta?.name || voucher.storeName,
    legalName: options?.storeMeta?.legalName,
    address: options?.storeMeta?.address || voucher.storeAddress,
    phone: options?.storeMeta?.phone || voucher.storePhone,
    gstin: isTax ? options?.storeMeta?.gstin || voucher.storeGstin : undefined,
    stateName: options?.storeMeta?.stateName || voucher.customerState,
    stateCode: options?.storeMeta?.stateCode || voucher.customerStateCode,
  };

  try {
    if (format === 'MEMO_100x148' || format === 'A4' || format === 'A5') {
      const html =
        format === 'MEMO_100x148' && !isTax
          ? buildEstimateMemoHtml(voucher, storeMeta)
          : buildA4InvoiceHtml(voucher, storeMeta, format === 'MEMO_100x148' ? 'A4' : format);
      const docTitle = buildVoucherDocumentTitle(voucher);
      const res = await printHtmlDocumentSafely(html, format, docTitle);
      return {
        ok: res.ok,
        format,
        channel: 'HTML_IFRAME',
        message: res.ok
          ? `Sent ${isTax ? 'Tax Invoice' : 'Estimate Memo'} (${format === 'MEMO_100x148' ? '10.06×14.8cm' : format}) to print dialog.`
          : `Print failed: ${res.error || 'Unknown error'}`,
        error: res.error,
        fallbackSuggested: !res.ok,
      };
    }

    return await dispatchThermalWithBridge(voucher, cfg, storeMeta, {
      format,
      forceBrowserFallback: options?.forceBrowserFallback,
    });
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      format,
      channel: format === 'MEMO_100x148' || format === 'A4' || format === 'A5' ? 'HTML_IFRAME' : 'THERMAL_IFRAME',
      message: `Print failed: ${errMsg}`,
      error: errMsg,
      fallbackSuggested: true,
    };
  }
}

export function downloadVoucherPdf(
  voucher: BillPrintData,
  formatOverride?: 'MEMO_100x148' | 'A4' | 'A5',
  storeMeta?: EscPosStoreInfo
): void {
  const cfg = loadWorkstationPrinterConfig();
  const isTax = voucher.invoiceType === 'PAKKA_GST';
  const configured = isTax ? cfg.taxInvoiceFormat : cfg.estimateMemoFormat;
  const pdfFormat: 'MEMO_100x148' | 'A4' | 'A5' =
    formatOverride ||
    (!isTax
      ? configured === 'A5'
        ? 'A5'
        : 'MEMO_100x148'
      : configured === 'A5'
        ? 'A5'
        : 'A4');
  const blob = generateVoucherPdfBlob(voucher, pdfFormat, storeMeta);
  const safeNum = (voucher.invoiceNumber || 'Document').replace(/[^A-Za-z0-9_-]+/g, '_');
  const filename = isTax
    ? `TaxInvoice_${safeNum}_${pdfFormat}.pdf`
    : `${buildVoucherDocumentTitle(voucher)}.pdf`;
  downloadPdfBlob(blob, filename);
}

export async function printCustomerLedgerStatement(
  input: LedgerPdfInput,
  opts?: { format?: 'A4' | 'A5'; downloadOnly?: boolean }
): Promise<{ ok: boolean; error?: string }> {
  const fmt = opts?.format || 'A4';
  try {
    if (opts?.downloadOnly) {
      const blob = generateLedgerPdfBlob(input, fmt);
      const safeName = (input.partyName || 'Ledger').replace(/[^A-Za-z0-9_-]+/g, '_');
      downloadPdfBlob(blob, `Statement_${safeName}_${fmt}.pdf`);
      return { ok: true };
    }
    const html = buildLedgerStatementHtml(input, fmt);
    const safeTitle = `Statement_${input.partyName || 'Ledger'}_${fmt}`;
    return await printHtmlDocumentSafely(html, fmt, safeTitle);
  } catch (err: unknown) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function printWorkstationTestSlip(
  storeMeta: EscPosStoreInfo = {},
  overrideFormat?: PrintPaperFormat
): Promise<PrintDispatchResult> {
  const cfg = loadWorkstationPrinterConfig();
  const fmt = overrideFormat || cfg.estimateMemoFormat || 'THERMAL_80MM';
  const widthChars: 48 | 32 = fmt === 'THERMAL_58MM' ? 32 : 48;

  const ruler = widthChars === 48
    ? '123456789012345678901234567890123456789012345678'
    : '12345678901234567890123456789012';
  const sampleVoucher: BillPrintData = {
    invoiceNumber: 'TEST-SLIP-001',
    invoiceType: 'KACCHA_ESTIMATE',
    invoiceDate: new Date().toISOString().split('T')[0],
    storeName: storeMeta.name || 'MAS ENTERPRISE',
    storeAddress: storeMeta.address || 'Workstation Printer Test',
    storePhone: storeMeta.phone,
    customerName: `Alignment Ruler (${fmt})`,
    items: [
      {
        name: ruler.slice(0, 24),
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

  try {
    if (fmt === 'MEMO_100x148' || fmt === 'A4' || fmt === 'A5') {
      const html = buildTestPrintHtml(storeMeta, fmt);
      const r = await printHtmlDocumentSafely(html, fmt, `TestSlip-${fmt}`);
      return {
        ok: r.ok,
        format: fmt,
        channel: 'HTML_IFRAME',
        message: r.ok ? `Printed ${fmt} alignment test slip.` : `Test print failed: ${r.error}`,
        error: r.error,
      };
    }

    return await dispatchThermalWithBridge(sampleVoucher, cfg, storeMeta, {
      format: fmt,
      isTestSlip: true,
    });
  } catch (err: unknown) {
    const errMsg = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      format: fmt,
      channel: fmt === 'MEMO_100x148' || fmt === 'A4' || fmt === 'A5' ? 'HTML_IFRAME' : 'THERMAL_IFRAME',
      message: `Test print failed: ${errMsg}`,
      error: errMsg,
      fallbackSuggested: true,
    };
  }
}

export { formatThermalPlainText };
