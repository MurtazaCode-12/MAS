/**
 * Central Unified WhatsApp PDF Share Utility (Private Supabase Storage + 30-Day Signed URLs).
 *
 * Guarantees:
 * - Zero dependency bloat (uses Supabase Storage + native Web/Tauri openers)
 * - Strict store_id folder prefix (`${storeId}/${docTypeSlug}/${safeDocNumber}-${docId}.pdf`)
 *   against the PRIVATE `shared-bills` bucket (`public = false`)
 * - Synchronous popup-blocker-safe window reservation on Web + dynamic Tauri opener inside Tauri Desktop
 * - Zero Marathi (`marname` / `mar_address`) leakage in messages or paths
 * - Automatic `record_followup_sent_atomic` logging when `partyId` is present
 */

import type { QueryClient } from '@tanstack/react-query';
import { supabase, isSupabaseConfigured } from './supabase';
import { formatUserError } from './format-user-error';
import { isValidUUID } from './offline-store';
import { isTauriRuntime, loadWorkstationPrinterConfig } from './printer-config';
import { downloadPdfBlob } from './print-pdf';
import { recordFollowupSent } from './followup-message';

export const SHARED_BILLS_BUCKET = 'shared-bills';
export const SIGNED_PDF_TTL_SECONDS = 60 * 60 * 24 * 30; // 30 days
export const WHATSAPP_FALLBACK_EVENT = 'mas-whatsapp-fallback';

export type WhatsAppShareDocType = 'PAKKA_GST' | 'KACCHA_ESTIMATE' | 'STATEMENT' | string;

export interface SendDocumentOnWhatsAppParams {
  storeId: string;
  storeName: string;
  phone?: string | null;
  partyId?: string | null;
  partyName: string;
  docId: string;
  docNumber: string;
  docType: WhatsAppShareDocType;
  amountFormatted: string;
  invoiceIds?: string[];
  summaryLines?: string[];
  pdfBlob: Blob;
  existingSignedUrl?: string | null;
  autoDownloadLocal?: boolean;
  queryClient?: QueryClient | null;
  supabaseClient?: typeof supabase | null;
  onProgress?: (message: string) => void;
}

export interface WhatsAppFallbackToastPayload {
  kind: 'POPUP_BLOCKED' | 'OFFLINE_UPLOAD_FAILED' | 'UPLOAD_ERROR';
  title: string;
  message: string;
  whatsappUrl?: string;
  signedUrl?: string;
  fullText?: string;
  pdfBlob?: Blob;
  localFilename: string;
}

export interface SendDocumentOnWhatsAppResult {
  ok: boolean;
  reason?: 'INVALID_PHONE' | 'NOT_AUTHENTICATED' | 'UPLOAD_FAILED' | 'SIGNED_URL_FAILED';
  opened: boolean;
  popupBlocked?: boolean;
  offline?: boolean;
  storagePath?: string;
  signedUrl?: string;
  whatsappUrl?: string;
  messageText?: string;
  followupAt?: string;
  error?: string;
}

/**
 * Strips non-digits and normalizes 10-digit (or 0-prefixed 11-digit) Indian numbers to `91XXXXXXXXXX`.
 * Rejects numbers shorter than 10 digits cleanly by returning `''`.
 */
export function sanitizeWhatsAppPhone(rawPhone?: string | null): string {
  const digits = String(rawPhone || '').replace(/\D+/g, '');
  if (!digits) return '';
  if (digits.length === 10) return `91${digits}`;
  if (digits.length === 11 && digits.startsWith('0')) return `91${digits.slice(1)}`;
  if (digits.length >= 12 && digits.startsWith('91')) return digits;
  return digits.length >= 11 ? digits : '';
}

/**
 * Replaces path-breaking slashes/symbols (e.g. `INV/26-27/001` -> `INV-26-27-001`)
 * so Storage RLS folder segmentation (`${storeId}/...`) always resolves cleanly.
 */
export function sanitizeStorageDocNumber(docNumber?: string | null): string {
  const cleaned = String(docNumber || 'DOCUMENT')
    .trim()
    .replace(/[^a-zA-Z0-9-_]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
  return cleaned || 'DOCUMENT';
}

export function resolveWhatsAppDocLabel(docType: WhatsAppShareDocType): string {
  const upper = String(docType || '').toUpperCase();
  if (upper === 'PAKKA_GST' || upper === 'TAX') return 'Tax Invoice';
  if (upper === 'KACCHA_ESTIMATE' || upper === 'MEMO') return 'Estimate Memo';
  if (upper === 'STATEMENT' || upper === 'LEDGER') return 'Account Statement';
  return 'Document';
}

export function resolveWhatsAppDocSlug(docType: WhatsAppShareDocType): string {
  const upper = String(docType || '').toUpperCase();
  if (upper === 'PAKKA_GST' || upper === 'TAX') return 'tax-invoices';
  if (upper === 'KACCHA_ESTIMATE' || upper === 'MEMO') return 'estimate-memos';
  if (upper === 'STATEMENT' || upper === 'LEDGER') return 'statements';
  return 'documents';
}

/**
 * Builds a concise, strictly English commercial WhatsApp message containing
 * the clickable 30-day direct signed PDF download URL.
 */
export function buildWhatsAppDocumentMessage(params: {
  storeName: string;
  partyName: string;
  docType: WhatsAppShareDocType;
  docNumber: string;
  amountFormatted: string;
  signedUrl: string;
  summaryLines?: string[];
}): string {
  const docLabel = resolveWhatsAppDocLabel(params.docType);
  const storeName = String(params.storeName || 'MAS Enterprise').trim();
  const partyName = String(params.partyName || 'Valued Partner').trim();
  const lines: string[] = [
    `Dear ${partyName},`,
    ``,
    `Greetings from *${storeName}*.`,
    `Please find your *${docLabel} #${params.docNumber}* for *${params.amountFormatted}*.`,
  ];

  const cleanSummary = (params.summaryLines || [])
    .map((l) => String(l || '').trim())
    .filter(Boolean);
  if (cleanSummary.length > 0) {
    lines.push(``);
    lines.push(...cleanSummary);
  }

  lines.push(``);
  lines.push(`Download PDF: ${params.signedUrl}`);
  lines.push(`(Link valid for 30 days)`);
  lines.push(``);
  lines.push(`Regards,`);
  lines.push(storeName);

  return lines.join('\n');
}

export function emitWhatsAppFallbackToast(payload: WhatsAppFallbackToastPayload): void {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return;
  try {
    window.dispatchEvent(new CustomEvent(WHATSAPP_FALLBACK_EVENT, { detail: payload }));
  } catch {
    // Ignore CustomEvent failure outside DOM
  }
}

export async function openExternalWhatsAppUrl(
  whatsappUrl: string,
  preOpenedWindow?: Window | null
): Promise<{ opened: boolean; popupBlocked: boolean }> {
  if (isTauriRuntime()) {
    try {
      const opener = await import('@tauri-apps/plugin-opener');
      if (typeof opener.openUrl === 'function') {
        await opener.openUrl(whatsappUrl);
        return { opened: true, popupBlocked: false };
      }
    } catch {
      // Fall through cleanly to window.open if running inside an older shell
    }
  }

  if (preOpenedWindow && !preOpenedWindow.closed) {
    try {
      preOpenedWindow.location.href = whatsappUrl;
      return { opened: true, popupBlocked: false };
    } catch {
      // Ignore cross-window failure and try direct window.open
    }
  }

  if (typeof window !== 'undefined' && typeof window.open === 'function') {
    const win = window.open(whatsappUrl, '_blank');
    if (win && !win.closed) {
      return { opened: true, popupBlocked: false };
    }
  }

  return { opened: false, popupBlocked: true };
}

function closePreOpenedWindow(win: Window | null): void {
  if (!win) return;
  try {
    if (!win.closed) win.close();
  } catch {
    // Ignore close errors
  }
}

/**
 * Uploads the generated PDF Blob to Supabase Storage (`shared-bills`), generates a
 * 30-day signed URL, opens WhatsApp with the message + PDF link, and stamps `record_followup_sent_atomic`.
 */
export async function sendDocumentOnWhatsApp(
  params: SendDocumentOnWhatsAppParams
): Promise<SendDocumentOnWhatsAppResult> {
  const normalizedPhone = sanitizeWhatsAppPhone(params.phone);
  const safeDocNumber = sanitizeStorageDocNumber(params.docNumber);
  const localFilename = `${safeDocNumber}.pdf`;

  if (!normalizedPhone) {
    return {
      ok: false,
      reason: 'INVALID_PHONE',
      opened: false,
      error: 'No valid 10-digit WhatsApp number on file for this customer.',
    };
  }

  const shouldDownloadLocal =
    params.autoDownloadLocal ?? loadWorkstationPrinterConfig().autoDownloadWhatsappPdf;

  // On Web (non-Tauri), synchronously reserve a popup window BEFORE the first `await`
  // so Chrome/Edge do not block the WhatsApp tab after async upload finishes.
  const inTauri = isTauriRuntime();
  let waWindow: Window | null = null;
  if (!inTauri && typeof window !== 'undefined' && typeof window.open === 'function') {
    try {
      waWindow = window.open('about:blank', '_blank');
    } catch {
      waWindow = null;
    }
  }

  params.onProgress?.('Generating & uploading PDF...');

  const client = params.supabaseClient || supabase;
  const hasCloudClient = Boolean(
    params.supabaseClient || (isSupabaseConfigured() && client)
  );

  if (!hasCloudClient || !client || !isValidUUID(params.storeId)) {
    closePreOpenedWindow(waWindow);
    try {
      downloadPdfBlob(params.pdfBlob, localFilename);
    } catch {}
    const offlineMsg =
      'Cloud PDF upload requires an active connection. Downloaded the PDF locally so you can share it manually.';
    emitWhatsAppFallbackToast({
      kind: 'OFFLINE_UPLOAD_FAILED',
      title: 'Cloud Storage Unavailable',
      message: offlineMsg,
      pdfBlob: params.pdfBlob,
      localFilename,
    });
    return {
      ok: false,
      reason: 'NOT_AUTHENTICATED',
      opened: false,
      offline: true,
      error: offlineMsg,
    };
  }

  const slug = resolveWhatsAppDocSlug(params.docType);
  const safeDocId = sanitizeStorageDocNumber(params.docId || 'doc');
  const storagePath = `${params.storeId}/${slug}/${safeDocNumber}-${safeDocId}.pdf`;

  try {
    let signedUrl = (params.existingSignedUrl || '').trim();
    if (!signedUrl) {
      const { error: uploadErr } = await client.storage
        .from(SHARED_BILLS_BUCKET)
        .upload(storagePath, params.pdfBlob, {
          upsert: true,
          contentType: 'application/pdf',
          cacheControl: '3600',
        });

      if (uploadErr) {
        throw uploadErr;
      }

      const { data: signedData, error: signedErr } = await client.storage
        .from(SHARED_BILLS_BUCKET)
        .createSignedUrl(storagePath, SIGNED_PDF_TTL_SECONDS);

      if (signedErr || !signedData?.signedUrl) {
        throw signedErr || new Error('Could not generate 30-day PDF link.');
      }

      signedUrl = signedData.signedUrl;
    }
    const messageText = buildWhatsAppDocumentMessage({
      storeName: params.storeName,
      partyName: params.partyName,
      docType: params.docType,
      docNumber: params.docNumber,
      amountFormatted: params.amountFormatted,
      signedUrl,
      summaryLines: params.summaryLines,
    });

    const whatsappUrl = `https://wa.me/${normalizedPhone}?text=${encodeURIComponent(messageText)}`;

    if (shouldDownloadLocal) {
      try {
        downloadPdfBlob(params.pdfBlob, localFilename);
      } catch {
        // Non-blocking optional local download
      }
    }

    const openRes = await openExternalWhatsAppUrl(whatsappUrl, waWindow);
    if (!openRes.opened) {
      closePreOpenedWindow(waWindow);
      emitWhatsAppFallbackToast({
        kind: 'POPUP_BLOCKED',
        title: `PDF Ready for ${params.partyName}`,
        message: 'Your browser blocked the automatic WhatsApp tab. Click Open WhatsApp or Copy PDF Link below.',
        whatsappUrl,
        signedUrl,
        fullText: messageText,
        pdfBlob: params.pdfBlob,
        localFilename,
      });
    }

    let followupAt: string | undefined;
    if (params.partyId && isValidUUID(params.partyId)) {
      void recordFollowupSent({
        queryClient: params.queryClient || null,
        storeId: params.storeId,
        partyId: params.partyId,
        invoiceIds: params.invoiceIds || [],
        channel: 'WHATSAPP',
        note: `Shared ${resolveWhatsAppDocLabel(params.docType)} #${params.docNumber} PDF link`,
      })
        .then((res) => {
          followupAt = res.followupAt;
        })
        .catch(() => {});
    }

    return {
      ok: true,
      opened: openRes.opened,
      popupBlocked: openRes.popupBlocked,
      storagePath,
      signedUrl,
      whatsappUrl,
      messageText,
      followupAt,
    };
  } catch (err: unknown) {
    closePreOpenedWindow(waWindow);
    const parsed = formatUserError(err);
    const isOffline =
      parsed.category === 'NETWORK_OFFLINE' ||
      (typeof navigator !== 'undefined' && navigator.onLine === false);

    if (isOffline) {
      emitWhatsAppFallbackToast({
        kind: 'OFFLINE_UPLOAD_FAILED',
        title: 'Offline / Slow Network',
        message: 'Could not upload PDF link right now. Download the PDF locally or retry once online.',
        pdfBlob: params.pdfBlob,
        localFilename,
      });
    } else {
      emitWhatsAppFallbackToast({
        kind: 'UPLOAD_ERROR',
        title: 'WhatsApp PDF Share Failed',
        message: parsed.message,
        pdfBlob: params.pdfBlob,
        localFilename,
      });
    }

    return {
      ok: false,
      reason: 'UPLOAD_FAILED',
      opened: false,
      offline: isOffline,
      error: parsed.message,
    };
  }
}
