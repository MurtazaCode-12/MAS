/**
 * Shared WhatsApp & Email commercial dispatch utilities.
 * Always uses clean English business identifiers & commercial amounts (ZERO Marathi leakage).
 */

import { formatINR } from './money';
import { CachedParty } from './offline-store';
import { BillPrintData } from './printer';
import type { EscPosStoreInfo } from './escpos-builder';
import { loadWorkstationPrinterConfig } from './printer-config';
import { downloadPdfBlob, generateVoucherPdfBlob, type PdfPageFormat } from './print-pdf';

export function resolvePartyDispatchContacts(party?: Partial<CachedParty> | null): {
  whatsappNo: string;
  accountsEmail: string;
} {
  if (!party) {
    return { whatsappNo: '', accountsEmail: '' };
  }
  const whatsappNo = (
    party.whatsapp_no ||
    party.phone ||
    party.contacts_json?.owner?.contact ||
    party.contacts_json?.contact_person?.contact ||
    party.contacts_json?.accounts_person?.contact ||
    ''
  ).trim();

  const accountsEmail = (
    party.contacts_json?.accounts_person?.email ||
    party.contacts_json?.contact_person?.email ||
    party.contacts_json?.owner?.email ||
    party.email ||
    ''
  ).trim();

  return { whatsappNo, accountsEmail };
}

export function normalizeIndianPhone(rawPhone?: string | null): string {
  const digits = (rawPhone || '').replace(/[^0-9]/g, '');
  if (!digits) return '';
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `91${digits.slice(1)}`;
  return digits;
}

export function formatBillDispatchMessage(opts: {
  storeName: string;
  partyName: string;
  docNumber: string;
  docDate: string;
  docType: 'PAKKA_GST' | 'KACCHA_ESTIMATE' | 'TAX' | 'MEMO';
  totalPaise: number;
  paidPaise?: number;
  balanceDuePaise: number;
  dueDate?: string;
  isReminder?: boolean;
}): { subject: string; body: string } {
  const isTax = opts.docType === 'PAKKA_GST' || opts.docType === 'TAX';
  const docLabel = isTax ? 'Tax Invoice' : 'Estimate Memo';
  const paid = Math.max(0, opts.paidPaise || 0);
  const due = Math.max(0, opts.balanceDuePaise || 0);

  if (opts.isReminder) {
    const subject = `Payment Reminder: ${docLabel} #${opts.docNumber} (${formatINR(due)} Due) — ${opts.storeName}`;
    const body = [
      `Dear ${opts.partyName},`,
      ``,
      `This is a gentle payment reminder for ${docLabel} #${opts.docNumber} dated ${opts.docDate} from ${opts.storeName}.`,
      ``,
      `Bill Total: ${formatINR(opts.totalPaise)}`,
      `Paid Amount: ${formatINR(paid)}`,
      `Balance Due: ${formatINR(due)}`,
      opts.dueDate ? `Due Date: ${opts.dueDate}` : null,
      ``,
      `Kindly arrange settlement via NEFT/RTGS/UPI at your earliest convenience. A PDF copy of this bill is included for your reference.`,
      ``,
      `Regards,`,
      opts.storeName,
    ]
      .filter((l) => l !== null)
      .join('\n');
    return { subject, body };
  }

  const subject = `${docLabel} #${opts.docNumber} (${formatINR(opts.totalPaise)}) from ${opts.storeName}`;
  const body = [
    `Dear ${opts.partyName},`,
    ``,
    `Thank you for your business with ${opts.storeName}. Here is your ${docLabel} summary:`,
    ``,
    `Document #: ${opts.docNumber}`,
    `Date: ${opts.docDate}`,
    `Bill Total: ${formatINR(opts.totalPaise)}`,
    `Paid: ${formatINR(paid)}`,
    `Balance Due: ${formatINR(due)}`,
    ``,
    `Please find the attached/printed PDF copy for your records.`,
    ``,
    `Regards,`,
    opts.storeName,
  ].join('\n');

  return { subject, body };
}

export function formatBillPrintDataMessage(data: BillPrintData): { subject: string; body: string } {
  const balanceDue = data.balanceDuePaise ?? 0;
  const paid = Math.max(0, (data.totalPaise || 0) - balanceDue);
  return formatBillDispatchMessage({
    storeName: data.storeName,
    partyName: data.customerName,
    docNumber: data.invoiceNumber,
    docDate: data.invoiceDate,
    docType: data.invoiceType,
    totalPaise: data.totalPaise,
    paidPaise: paid,
    balanceDuePaise: balanceDue,
    isReminder: false,
  });
}

export function dispatchViaWhatsApp(
  phone: string | undefined,
  message: string
): { opened: boolean; copied: boolean } {
  const normalized = normalizeIndianPhone(phone);
  if (normalized.length >= 10 && typeof window !== 'undefined') {
    window.open(`https://wa.me/${normalized}?text=${encodeURIComponent(message)}`, '_blank');
    return { opened: true, copied: false };
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard) {
    navigator.clipboard.writeText(message).catch(() => {});
    return { opened: false, copied: true };
  }
  return { opened: false, copied: false };
}

export interface WhatsAppPdfDispatchResult {
  opened: boolean;
  sharedFile: boolean;
  downloadedPdf: boolean;
  copiedMessage: boolean;
  cancelled?: boolean;
  filename: string;
  format: PdfPageFormat;
}

export function buildBillPdfFilename(
  bill: Pick<BillPrintData, 'invoiceType' | 'invoiceNumber'>,
  format: PdfPageFormat = 'A4'
): string {
  const isTax = bill.invoiceType === 'PAKKA_GST';
  const safeNum =
    String(bill.invoiceNumber || 'Document')
      .replace(/[^A-Za-z0-9_-]+/g, '_')
      .replace(/^_+|_+$/g, '') || 'Document';
  return `${isTax ? 'TaxInvoice' : 'EstimateMemo'}_${safeNum}_${format}.pdf`;
}

export function resolveBillPdfFormat(
  invoiceType: BillPrintData['invoiceType'],
  override?: PdfPageFormat
): PdfPageFormat {
  if (override === 'A4' || override === 'A5') return override;
  const cfg = loadWorkstationPrinterConfig();
  if (invoiceType === 'PAKKA_GST') {
    return cfg.taxInvoiceFormat === 'A5' ? 'A5' : 'A4';
  }
  return cfg.estimateMemoFormat === 'A4' ? 'A4' : 'A5';
}

export function isMobileShareEnvironment(): boolean {
  if (typeof navigator === 'undefined') return false;
  return /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
    navigator.userAgent || ''
  );
}

/**
 * Generates an English commercial PDF for the bill (Tax Invoice or Estimate Memo with strict zero-tax parity)
 * and dispatches BOTH the PDF and the WhatsApp message together:
 * - Mobile (Android/iOS): uses Web Share API with the PDF File + message caption together.
 * - Desktop Browser / PWA / Tauri: triggers instant PDF download synchronously and opens WhatsApp chat
 *   pre-filled with the message in the same click turn (zero popup-blocker interception).
 */
export async function dispatchBillWithPdfViaWhatsApp(opts: {
  bill: BillPrintData;
  phone?: string;
  message?: string;
  formatOverride?: PdfPageFormat;
  storeMeta?: EscPosStoreInfo;
}): Promise<WhatsAppPdfDispatchResult> {
  const isTax = opts.bill.invoiceType === 'PAKKA_GST';
  const pdfFormat = resolveBillPdfFormat(opts.bill.invoiceType, opts.formatOverride);
  const filename = buildBillPdfFilename(opts.bill, pdfFormat);
  const safeBill: BillPrintData = isTax
    ? opts.bill
    : { ...opts.bill, storeGstin: undefined, customerGstin: undefined };
  const safeStoreMeta: EscPosStoreInfo = {
    name: opts.storeMeta?.name || safeBill.storeName,
    legalName: opts.storeMeta?.legalName,
    address: opts.storeMeta?.address || safeBill.storeAddress,
    phone: opts.storeMeta?.phone || safeBill.storePhone,
    gstin: isTax ? opts.storeMeta?.gstin || safeBill.storeGstin : undefined,
    stateName: opts.storeMeta?.stateName || safeBill.customerState,
    stateCode: opts.storeMeta?.stateCode || safeBill.customerStateCode,
  };

  const { subject, body } = formatBillPrintDataMessage(safeBill);
  const message = (opts.message || body).trim();
  const targetPhone = opts.phone ?? safeBill.customerWhatsapp ?? safeBill.customerPhone;
  const blob = generateVoucherPdfBlob(safeBill, pdfFormat, safeStoreMeta);

  // Mobile native share sheet passes PDF attachment + caption text directly into WhatsApp mobile app
  if (
    isMobileShareEnvironment() &&
    typeof File !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    typeof navigator.canShare === 'function' &&
    typeof navigator.share === 'function'
  ) {
    try {
      const pdfFile = new File([blob], filename, { type: 'application/pdf' });
      if (navigator.canShare({ files: [pdfFile] })) {
        await navigator.share({
          title: subject,
          text: message,
          files: [pdfFile],
        });
        return {
          opened: true,
          sharedFile: true,
          downloadedPdf: false,
          copiedMessage: false,
          filename,
          format: pdfFormat,
        };
      }
    } catch (shareErr: any) {
      if (shareErr?.name === 'AbortError') {
        return {
          opened: false,
          sharedFile: false,
          downloadedPdf: false,
          copiedMessage: false,
          cancelled: true,
          filename,
          format: pdfFormat,
        };
      }
      // Non-abort share error falls through cleanly to PDF download + wa.me message
    }
  }

  // Desktop / fallback: run synchronously inside the click gesture so Chrome/Edge never block window.open
  let downloadedPdf = false;
  try {
    downloadPdfBlob(blob, filename);
    downloadedPdf = true;
  } catch {
    downloadedPdf = false;
  }

  const normalized = normalizeIndianPhone(targetPhone);
  if (normalized.length >= 10 && typeof window !== 'undefined') {
    window.open(`https://wa.me/${normalized}?text=${encodeURIComponent(message)}`, '_blank');
    return {
      opened: true,
      sharedFile: false,
      downloadedPdf,
      copiedMessage: false,
      filename,
      format: pdfFormat,
    };
  }

  let copiedMessage = false;
  if (typeof navigator !== 'undefined' && navigator.clipboard) {
    navigator.clipboard.writeText(message).catch(() => {});
    copiedMessage = true;
  }

  return {
    opened: false,
    sharedFile: false,
    downloadedPdf,
    copiedMessage,
    filename,
    format: pdfFormat,
  };
}

export function formatWhatsAppPdfToast(
  res: WhatsAppPdfDispatchResult,
  partyName?: string,
  docLabel: string = 'Bill'
): string | null {
  if (res.cancelled) return null;
  if (res.sharedFile) {
    return `Shared ${docLabel} PDF (${res.filename}) & summary via Share Sheet.`;
  }
  if (res.opened && res.downloadedPdf) {
    return `Downloaded ${res.filename} & opened WhatsApp for ${partyName || 'customer'} — attach the PDF with your message to send.`;
  }
  if (res.opened) {
    return `Opened WhatsApp for ${partyName || 'customer'} (${res.filename}).`;
  }
  if (res.downloadedPdf) {
    return `No WhatsApp # on file — downloaded ${res.filename} & copied message to clipboard!`;
  }
  return 'No WhatsApp # on file — bill summary copied to clipboard!';
}

export function dispatchViaEmail(
  email: string | undefined,
  subject: string,
  body: string
): { opened: boolean; copied: boolean } {
  const cleanEmail = (email || '').trim();
  if (cleanEmail && typeof window !== 'undefined') {
    window.location.href = `mailto:${encodeURIComponent(cleanEmail)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    return { opened: true, copied: false };
  }
  if (typeof navigator !== 'undefined' && navigator.clipboard) {
    navigator.clipboard.writeText(`${subject}\n\n${body}`).catch(() => {});
    return { opened: false, copied: true };
  }
  return { opened: false, copied: false };
}
