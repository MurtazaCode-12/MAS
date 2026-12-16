/**
 * Structured Payment Follow-Up Message Builder & Atomic Tracking Helper.
 * Strictly English-only commercial wording (zero Marathi leakage).
 */

import type { QueryClient } from '@tanstack/react-query';
import { formatINR } from './money';
import { supabase, isSupabaseConfigured } from './supabase';
import { syncAccountingState } from './sync-accounting-state';
import { CachedParty, isValidUUID } from './offline-store';

export interface PendingBillSummary {
  billNumber: string;
  billDate: string;
  docType?: 'TAX' | 'MEMO' | 'PAKKA_GST' | 'KACCHA_ESTIMATE';
  totalPaise?: number;
  balanceDuePaise: number;
  overdueDays?: number;
}

export interface FollowupBankInfo {
  bank_name?: string;
  account_number?: string;
  ifsc_code?: string;
  branch_name?: string;
  upi_id?: string;
}

export interface FollowupMessageInput {
  companyName: string;
  partyName: string;
  totalBalanceDuePaise: number;
  pendingBills?: PendingBillSummary[];
  overdueDays?: number;
  creditDays?: number;
  followupDays?: number;
  bankDetails?: FollowupBankInfo | null;
}

export function sanitizeWhatsAppNumber(rawPhone?: string | null): string {
  const digits = (rawPhone || '').replace(/[^0-9]/g, '');
  if (!digits) return '';
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `91${digits.slice(1)}`;
  if (digits.length >= 12 && digits.startsWith('91')) return digits;
  return digits.length >= 10 ? digits : '';
}

export function resolveFollowupEmailTarget(party?: Partial<CachedParty> | null): string {
  if (!party) return '';
  return (
    party.contacts_json?.accounts_person?.email ||
    party.contacts_json?.contact_person?.email ||
    party.contacts_json?.owner?.email ||
    party.email ||
    ''
  ).trim();
}

export function resolveFollowupWhatsAppTarget(party?: Partial<CachedParty> | null): string {
  if (!party) return '';
  return (
    party.whatsapp_no ||
    party.phone ||
    party.contacts_json?.phones?.[0] ||
    party.contacts_json?.owner?.contact ||
    party.contacts_json?.contact_person?.contact ||
    party.contacts_json?.accounts_person?.contact ||
    ''
  ).trim();
}

export function formatShortBillDate(dateStr?: string | null): string {
  if (!dateStr) return '—';
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dateStr.trim());
  if (m) {
    return `${m[3]}-${m[2]}-${m[1].slice(2)}`;
  }
  return dateStr;
}

export function buildFollowupMessage(input: FollowupMessageInput): { subject: string; body: string } {
  const company = (input.companyName || 'MAS Enterprise').trim();
  const party = (input.partyName || 'Valued Partner').trim();
  const totalDue = Math.max(0, Number(input.totalBalanceDuePaise || 0));
  const bills = (input.pendingBills || []).filter((b) => (b.balanceDuePaise || 0) > 0);

  const maxBillOverdue = bills.reduce((mx, b) => Math.max(mx, Number(b.overdueDays || 0)), 0);
  const overdueDays = Math.max(0, Number(input.overdueDays ?? maxBillOverdue) || 0);
  const creditDays = Math.max(0, Number(input.creditDays ?? 0) || 0);
  const followupDays = Math.max(0, Number(input.followupDays ?? 0) || 0);

  const subject = `Payment Follow-Up: Balance Due ${formatINR(totalDue)} — ${party} (${company})`;

  const lines: string[] = [
    `Dear ${party},`,
    ``,
    `This is a gentle payment follow-up from ${company}.`,
    ``,
    `Total Balance Due: ${formatINR(totalDue)}`,
  ];

  if (overdueDays > 0) {
    const termsRef =
      creditDays > 0
        ? `Credit Terms: ${creditDays} days`
        : followupDays > 0
        ? `Follow-Up Cycle: ${followupDays} days`
        : '';
    lines.push(
      `Overdue Status: ${overdueDays} day(s) past due${termsRef ? ` (${termsRef})` : ''}`
    );
  }

  if (bills.length > 0) {
    lines.push(``);
    lines.push(`Pending Bills (${bills.length}):`);
    const listed = bills.slice(0, 12);
    for (const b of listed) {
      const label =
        b.docType === 'PAKKA_GST' || b.docType === 'TAX'
          ? 'Tax Invoice'
          : b.docType === 'KACCHA_ESTIMATE' || b.docType === 'MEMO'
          ? 'Estimate Memo'
          : 'Bill';
      const odSuffix = (b.overdueDays || 0) > 0 ? ` • ${b.overdueDays}d overdue` : '';
      lines.push(
        `- ${label} #${b.billNumber} (${formatShortBillDate(b.billDate)}): ${formatINR(b.balanceDuePaise)}${odSuffix}`
      );
    }
    if (bills.length > listed.length) {
      lines.push(`... and ${bills.length - listed.length} more pending bill(s).`);
    }
  }

  const bank = input.bankDetails;
  if (bank && (bank.upi_id || bank.account_number || bank.bank_name)) {
    lines.push(``);
    lines.push(`Payment / Bank Details:`);
    if (bank.upi_id) lines.push(`UPI ID: ${bank.upi_id}`);
    if (bank.bank_name) lines.push(`Bank: ${bank.bank_name}${bank.branch_name ? ` (${bank.branch_name})` : ''}`);
    if (bank.account_number) {
      lines.push(`A/C No: ${bank.account_number}${bank.ifsc_code ? ` | IFSC: ${bank.ifsc_code}` : ''}`);
    }
  }

  lines.push(``);
  lines.push(`Kindly share payment confirmation once remitted, or reply if you need the PDF statement.`);
  lines.push(``);
  lines.push(`Regards,`);
  lines.push(company);

  return { subject, body: lines.join('\n') };
}

export function formatFollowupTimestamp(iso?: string | null): string {
  if (!iso) return '';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';

  const now = new Date();
  const isSameDay = (a: Date, b: Date) =>
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate();

  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);

  const timeStr = dt.toLocaleTimeString('en-IN', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });

  if (isSameDay(dt, now)) {
    return `Today ${timeStr}`;
  }
  if (isSameDay(dt, yesterday)) {
    return `Yesterday ${timeStr}`;
  }
  const datePart = dt.toLocaleDateString('en-IN', {
    day: '2-digit',
    month: 'short',
  });
  return `${datePart}, ${timeStr}`;
}

export async function recordFollowupSent(params: {
  queryClient?: QueryClient | null;
  storeId: string;
  partyId: string;
  invoiceIds?: string[];
  channel: 'WHATSAPP' | 'EMAIL';
  note?: string;
}): Promise<{ ok: boolean; followupAt: string; error?: string }> {
  const fallbackNow = new Date().toISOString();
  const cleanInvoiceIds = (params.invoiceIds || []).filter((id) => isValidUUID(id));

  if (!isSupabaseConfigured() || !supabase || !isValidUUID(params.storeId) || !isValidUUID(params.partyId)) {
    return { ok: true, followupAt: fallbackNow };
  }

  try {
    const { data, error } = await supabase.rpc('record_followup_sent_atomic', {
      p_store_id: params.storeId,
      p_party_id: params.partyId,
      p_invoice_ids: cleanInvoiceIds,
      p_channel: params.channel,
      p_note: params.note || null,
    });

    if (error) {
      console.warn('record_followup_sent_atomic notice:', error.message);
      return { ok: false, followupAt: fallbackNow, error: error.message };
    }

    await syncAccountingState(params.queryClient || null, params.storeId, {
      partyId: params.partyId,
      scope: 'FOLLOWUP_SENT',
    });

    return {
      ok: true,
      followupAt: (data as any)?.followup_at || fallbackNow,
    };
  } catch (err: any) {
    console.warn('recordFollowupSent error:', err);
    return { ok: false, followupAt: fallbackNow, error: err?.message };
  }
}
