/**
 * Shared WhatsApp & Email commercial dispatch utilities.
 * Always uses clean English business identifiers & commercial amounts (ZERO Marathi leakage).
 */

import { formatINR } from './money';
import { CachedParty } from './offline-store';
import { BillPrintData } from './printer';
import type { EscPosStoreInfo } from './escpos-builder';
import { loadWorkstationPrinterConfig } from './printer-config';
import { type PdfPageFormat } from './print-pdf';
import { generateInvoicePdfBlob, type StorePdfProfile } from './pdf-blob-generator';
import {
  sanitizeWhatsAppPhone,
  sendDocumentOnWhatsApp,
  type SendDocumentOnWhatsAppResult,
} from './whatsapp-share';

export interface PartyPhoneCandidate {
  raw: string;
  normalized: string;
  display: string;
}

function formatReadableIndianPhone(normalized: string, raw: string): string {
  if (/^91\d{10}$/.test(normalized)) {
    const local = normalized.slice(2);
    return `+91 ${local.slice(0, 5)} ${local.slice(5)}`;
  }
  return raw.trim() || normalized;
}

export function extractPartyPhoneNumbers(
  party?: Partial<CachedParty> | {
    whatsapp_no?: string | null;
    phone?: string | null;
    customerWhatsapp?: string | null;
    customerPhone?: string | null;
    customerPhones?: string[] | null;
    party_whatsapp?: string | null;
    party_phone?: string | null;
    contacts_json?: any;
  } | null,
  extraPhone?: string | null
): PartyPhoneCandidate[] {
  const rawPool: string[] = [];
  if (extraPhone) rawPool.push(extraPhone);
  if (!party) {
    return buildUniquePhoneCandidates(rawPool);
  }
  const anyP = party as any;
  if (anyP.whatsapp_no) rawPool.push(String(anyP.whatsapp_no));
  if (anyP.phone) rawPool.push(String(anyP.phone));
  if (anyP.party_whatsapp) rawPool.push(String(anyP.party_whatsapp));
  if (anyP.party_phone) rawPool.push(String(anyP.party_phone));
  if (anyP.customerWhatsapp) rawPool.push(String(anyP.customerWhatsapp));
  if (anyP.customerPhone) rawPool.push(String(anyP.customerPhone));
  if (Array.isArray(anyP.customerPhones)) {
    for (const ph of anyP.customerPhones) {
      if (ph) rawPool.push(String(ph));
    }
  }
  const cj = anyP.contacts_json;
  if (cj && typeof cj === 'object') {
    if (Array.isArray(cj.phones)) {
      for (const ph of cj.phones) {
        if (ph) rawPool.push(String(ph));
      }
    }
    if (cj.owner?.contact) rawPool.push(String(cj.owner.contact));
    if (cj.contact_person?.contact) rawPool.push(String(cj.contact_person.contact));
    if (cj.accounts_person?.contact) rawPool.push(String(cj.accounts_person.contact));
  }
  return buildUniquePhoneCandidates(rawPool);
}

function buildUniquePhoneCandidates(rawPool: string[]): PartyPhoneCandidate[] {
  const seen = new Set<string>();
  const out: PartyPhoneCandidate[] = [];
  for (const item of rawPool) {
    const trimmed = String(item || '').trim();
    if (!trimmed) continue;
    const normalized = sanitizeWhatsAppPhone(trimmed);
    if (!normalized || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push({
      raw: trimmed,
      normalized,
      display: formatReadableIndianPhone(normalized, trimmed),
    });
  }
  return out;
}

export function formatPartyPhoneList(
  party?: Parameters<typeof extractPartyPhoneNumbers>[0],
  extraPhone?: string | null
): string[] {
  return extractPartyPhoneNumbers(party, extraPhone).map((c) => {
    const digits = c.normalized;
    return digits.length === 12 && digits.startsWith('91') ? digits.slice(2) : c.raw || digits;
  });
}

export function extractEditableContactPhones(party?: Partial<CachedParty> | null): string[] {
  if (!party) return [];
  const cj = party.contacts_json || {};
  const candidates = extractPartyPhoneNumbers(party);
  const primaryNorm = sanitizeWhatsAppPhone(party.whatsapp_no || party.phone || '');
  const list = candidates
    .filter((c) => !primaryNorm || c.normalized !== primaryNorm || candidates.length === 1)
    .map((c) => (c.normalized.length === 12 && c.normalized.startsWith('91') ? c.normalized.slice(2) : c.raw));

  // Avoid repeating primary when user edits multi-contact array separately
  if (Array.isArray(cj.phones) && cj.phones.length > 0 && primaryNorm) {
    return list.filter((ph) => sanitizeWhatsAppPhone(ph) !== primaryNorm);
  }
  return list.filter((ph) => sanitizeWhatsAppPhone(ph) !== primaryNorm);
}

export function resolvePartyDispatchContacts(party?: Partial<CachedParty> | null): {
  whatsappNo: string;
  accountsEmail: string;
} {
  if (!party) {
    return { whatsappNo: '', accountsEmail: '' };
  }
  const allPhones = extractPartyPhoneNumbers(party);
  const whatsappNo = (
    party.whatsapp_no ||
    party.phone ||
    allPhones[0]?.raw ||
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
  popupBlocked?: boolean;
  offline?: boolean;
  cancelled?: boolean;
  signedUrl?: string;
  storagePath?: string;
  error?: string;
  filename: string;
  format: PdfPageFormat;
}

export function buildBillPdfFilename(
  bill: Pick<BillPrintData, 'invoiceType' | 'invoiceNumber' | 'invoiceDate'>,
  format: PdfPageFormat = 'A4'
): string {
  const isTax = bill.invoiceType === 'PAKKA_GST';
  const safeNum =
    String(bill.invoiceNumber || (isTax ? 'Document' : '1'))
      .replace(/[^A-Za-z0-9_-]+/g, '-')
      .replace(/^-+|-+$/g, '') || (isTax ? 'Document' : '1');
  if (!isTax) {
    const ymMatch = String(bill.invoiceDate || '').trim().match(/^(\d{4}-\d{2})/);
    const ym = ymMatch ? ymMatch[1] : new Date().toISOString().slice(0, 7);
    return `Memo-${ym}-${safeNum}.pdf`;
  }
  return `TaxInvoice_${safeNum}_${format}.pdf`;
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

/**
 * Unified helper routing any voucher WhatsApp dispatch through private `shared-bills`
 * Supabase Storage + 30-day Signed URL + pre-opened popup / Tauri opener (`sendDocumentOnWhatsApp`).
 */
export async function dispatchBillWithPdfViaWhatsApp(opts: {
  bill: BillPrintData;
  storeId?: string;
  partyId?: string | null;
  docId?: string;
  phone?: string;
  message?: string;
  summaryLines?: string[];
  formatOverride?: PdfPageFormat;
  storeMeta?: EscPosStoreInfo;
  store?: StorePdfProfile | null;
  existingSignedUrl?: string | null;
  onProgress?: (msg: string) => void;
}): Promise<WhatsAppPdfDispatchResult> {
  const isTax = opts.bill.invoiceType === 'PAKKA_GST';
  const pdfFormat = resolveBillPdfFormat(opts.bill.invoiceType, opts.formatOverride);
  const filename = buildBillPdfFilename(opts.bill, pdfFormat);
  const safeBill: BillPrintData = isTax
    ? opts.bill
    : { ...opts.bill, storeGstin: undefined, customerGstin: undefined };
  const storeProfile: StorePdfProfile = opts.store || {
    name: opts.storeMeta?.name || safeBill.storeName,
    legal_name: opts.storeMeta?.legalName,
    full_address: opts.storeMeta?.address || safeBill.storeAddress,
    phone: opts.storeMeta?.phone || safeBill.storePhone,
    gstin: isTax ? opts.storeMeta?.gstin || safeBill.storeGstin : undefined,
    state: opts.storeMeta?.stateName || safeBill.customerState,
    state_code: opts.storeMeta?.stateCode || safeBill.customerStateCode,
  };

  const pdfBlob = generateInvoicePdfBlob(safeBill, storeProfile, null, pdfFormat);
  const targetPhone = sanitizeWhatsAppPhone(
    opts.phone ?? safeBill.customerWhatsapp ?? safeBill.customerPhone
  );

  const summaryLines =
    opts.summaryLines && opts.summaryLines.length > 0
      ? opts.summaryLines
      : [
          `Bill Date: ${safeBill.invoiceDate}`,
          `Total Amount: ${formatINR(safeBill.totalPaise)}`,
          ...(Number(safeBill.balanceDuePaise || 0) > 0
            ? [`Balance Due: ${formatINR(safeBill.balanceDuePaise)}`]
            : [`Payment Status: PAID`]),
        ];

  const shareRes: SendDocumentOnWhatsAppResult = await sendDocumentOnWhatsApp({
    storeId: opts.storeId || '',
    storeName: storeProfile.trade_name || storeProfile.name || safeBill.storeName,
    phone: targetPhone,
    partyId: opts.partyId || null,
    partyName: safeBill.customerName,
    docId: opts.docId || safeBill.invoiceNumber,
    docNumber: safeBill.invoiceNumber,
    docType: safeBill.invoiceType,
    amountFormatted: formatINR(safeBill.totalPaise),
    summaryLines,
    pdfBlob,
    existingSignedUrl: opts.existingSignedUrl,
    onProgress: opts.onProgress,
  });

  return {
    opened: shareRes.opened,
    sharedFile: false,
    downloadedPdf: Boolean(shareRes.offline),
    copiedMessage: false,
    popupBlocked: shareRes.popupBlocked,
    offline: shareRes.offline,
    signedUrl: shareRes.signedUrl,
    storagePath: shareRes.storagePath,
    error: shareRes.error,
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
  if (res.error) return res.error;
  if (res.popupBlocked) {
    return `${docLabel} PDF uploaded for ${partyName || 'customer'} — click Open WhatsApp or Copy PDF Link in the popup banner.`;
  }
  if (res.opened && res.signedUrl) {
    return `Uploaded ${docLabel} PDF & opened WhatsApp for ${partyName || 'customer'} with 30-day download link.`;
  }
  if (res.opened) {
    return `Opened WhatsApp for ${partyName || 'customer'} (${res.filename}).`;
  }
  return res.error || 'Could not dispatch WhatsApp message.';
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
