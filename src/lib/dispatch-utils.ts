/**
 * Shared WhatsApp & Email commercial dispatch utilities.
 * Always uses clean English business identifiers & commercial amounts (ZERO Marathi leakage).
 */

import { formatINR } from './money';
import { CachedParty } from './offline-store';
import { BillPrintData } from './printer';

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
      `Kindly arrange settlement via NEFT/RTGS/UPI at your earliest convenience.`,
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
