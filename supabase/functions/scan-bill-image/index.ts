// Supabase Edge Function: scan-bill-image
// Converts photos of handwritten memos or printed Tax Invoices into verified structured data
// using Google Gemini 2.5 Flash structured output, strictly scoped to active MAS tenants.

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.6';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const ALLOWED_MIME_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);
const MAX_IMAGE_BYTES = 5 * 1024 * 1024; // 5 MB
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;
const GEMINI_BASE_URL =
  'https://generativelanguage.googleapis.com/v1beta/models';
const GEMINI_MODEL_CASCADE: ReadonlyArray<{
  model: string;
  thinkingConfig?: Record<string, unknown>;
}> = [
  { model: 'gemini-3.5-flash', thinkingConfig: { thinkingLevel: 'MINIMAL' } },
  { model: 'gemini-3-flash-preview', thinkingConfig: { thinkingLevel: 'MINIMAL' } },
  { model: 'gemini-2.5-flash', thinkingConfig: { thinkingBudget: 0 } },
];

interface ExtractedBillItem {
  description: string;
  size_or_type: string | null;
  qty: number;
  unit: string;
  rate_rupees: number;
  gst_percent: number;
  amount_rupees: number;
}

interface ExtractedBillData {
  voucher_type: 'TAX_INVOICE' | 'ESTIMATE_MEMO';
  bill_date: string | null;
  bill_number: string | null;
  party_name: string;
  party_phone: string | null;
  party_gstin: string | null;
  items: ExtractedBillItem[];
  grand_total_rupees: number;
  confidence: 'high' | 'medium' | 'low';
  notes: string | null;
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function isLicenseWriteAllowed(store: {
  license_status?: string | null;
  license_type?: string | null;
  subscription_expires_at?: string | null;
  grace_until?: string | null;
  license_expires_at?: string | null;
}): { allowed: boolean; reason?: string } {
  let effective = String(store.license_status || 'ACTIVE').toUpperCase();
  if (store.license_type === 'SUSPENDED') {
    effective = 'SUSPENDED';
  } else if (store.license_type === 'EXPIRED' && effective === 'ACTIVE') {
    effective = 'RESTRICTED';
  }

  if (effective === 'RESTRICTED' || effective === 'SUSPENDED' || effective === 'REVOKED') {
    return {
      allowed: false,
      reason: `Company license is ${effective}. AI bill scanning is disabled in read-only or suspended states.`,
    };
  }

  const nowMs = Date.now();
  const graceMs = store.grace_until ? Date.parse(store.grace_until) : NaN;
  const withinGrace = Number.isFinite(graceMs) && nowMs <= graceMs;

  if (effective === 'GRACE_PERIOD') {
    if (Number.isFinite(graceMs) && !withinGrace) {
      return {
        allowed: false,
        reason: 'Grace period has expired. Please renew your MAS subscription to continue.',
      };
    }
    return { allowed: true };
  }

  if (effective === 'ACTIVE') {
    const subExpMs = store.subscription_expires_at
      ? Date.parse(store.subscription_expires_at)
      : NaN;
    if (Number.isFinite(subExpMs) && nowMs > subExpMs && !withinGrace) {
      return {
        allowed: false,
        reason: 'Subscription expired and beyond grace window.',
      };
    }
    const licExpMs = store.license_expires_at ? Date.parse(store.license_expires_at) : NaN;
    if (
      store.license_type !== 'ACTIVE_PERPETUAL' &&
      Number.isFinite(licExpMs) &&
      nowMs > licExpMs &&
      !withinGrace
    ) {
      return {
        allowed: false,
        reason: 'License term expired and beyond grace window.',
      };
    }
  }

  return { allowed: true };
}

function stripMarkdownFences(raw: string): string {
  let text = raw.trim();
  if (text.startsWith('```')) {
    text = text.replace(/^```(?:json)?\s*/i, '');
    text = text.replace(/\s*```$/i, '');
  }
  return text.trim();
}

function toSafeNumber(val: unknown, fallback = 0): number {
  const num = typeof val === 'number' ? val : Number(val);
  if (!Number.isFinite(num) || num < 0) return fallback;
  return num;
}

function normalizeNullableString(val: unknown): string | null {
  if (val === null || val === undefined) return null;
  const s = String(val).trim();
  return s.length > 0 ? s : null;
}

function validateAndNormalizeExtraction(raw: unknown): ExtractedBillData | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;

  const voucherType =
    String(obj.voucher_type || '').toUpperCase() === 'TAX_INVOICE'
      ? 'TAX_INVOICE'
      : 'ESTIMATE_MEMO';

  const rawDate = normalizeNullableString(obj.bill_date);
  let billDate: string | null = null;
  if (rawDate && ISO_DATE_REGEX.test(rawDate)) {
    const parsedTime = Date.parse(`${rawDate}T00:00:00Z`);
    if (Number.isFinite(parsedTime)) {
      billDate = rawDate;
    }
  }

  const rawConfidence = String(obj.confidence || 'medium').toLowerCase();
  const confidence: 'high' | 'medium' | 'low' =
    rawConfidence === 'high' || rawConfidence === 'low' ? rawConfidence : 'medium';

  const rawItems = Array.isArray(obj.items) ? obj.items : [];
  const items: ExtractedBillItem[] = rawItems
    .map((entry) => {
      if (!entry || typeof entry !== 'object') return null;
      const row = entry as Record<string, unknown>;
      const description = String(row.description || '').trim();
      if (!description) return null;
      const qty = toSafeNumber(row.qty, 1) || 1;
      const rateRupees = toSafeNumber(row.rate_rupees, 0);
      const gstPercent = voucherType === 'TAX_INVOICE' ? Math.min(100, toSafeNumber(row.gst_percent, 0)) : 0;
      const amountRupees = toSafeNumber(row.amount_rupees, qty * rateRupees);
      const unit = String(row.unit || 'PCS').trim().toUpperCase() || 'PCS';
      return {
        description,
        size_or_type: normalizeNullableString(row.size_or_type),
        qty,
        unit,
        rate_rupees: rateRupees,
        gst_percent: gstPercent,
        amount_rupees: amountRupees,
      };
    })
    .filter((item): item is ExtractedBillItem => item !== null);

  if (items.length === 0) {
    return null;
  }

  const rawGstin = normalizeNullableString(obj.party_gstin);
  const cleanGstin = rawGstin ? rawGstin.toUpperCase().replace(/[^0-9A-Z]/g, '') : null;

  return {
    voucher_type: voucherType,
    bill_date: billDate,
    bill_number: normalizeNullableString(obj.bill_number),
    party_name: String(obj.party_name || '').trim() || 'Counter Cash Customer',
    party_phone: normalizeNullableString(obj.party_phone),
    party_gstin: cleanGstin && cleanGstin.length === 15 ? cleanGstin : cleanGstin,
    items,
    grand_total_rupees: toSafeNumber(obj.grand_total_rupees, 0),
    confidence,
    notes: normalizeNullableString(obj.notes),
  };
}

const EXTRACTION_SCHEMA = {
  type: 'OBJECT',
  properties: {
    voucher_type: {
      type: 'STRING',
      enum: ['TAX_INVOICE', 'ESTIMATE_MEMO'],
    },
    bill_date: {
      type: 'STRING',
      nullable: true,
    },
    bill_number: {
      type: 'STRING',
      nullable: true,
    },
    party_name: {
      type: 'STRING',
    },
    party_phone: {
      type: 'STRING',
      nullable: true,
    },
    party_gstin: {
      type: 'STRING',
      nullable: true,
    },
    items: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        properties: {
          description: { type: 'STRING' },
          size_or_type: { type: 'STRING', nullable: true },
          qty: { type: 'NUMBER' },
          unit: { type: 'STRING' },
          rate_rupees: { type: 'NUMBER' },
          gst_percent: { type: 'NUMBER' },
          amount_rupees: { type: 'NUMBER' },
        },
        required: [
          'description',
          'qty',
          'unit',
          'rate_rupees',
          'gst_percent',
          'amount_rupees',
        ],
      },
    },
    grand_total_rupees: {
      type: 'NUMBER',
    },
    confidence: {
      type: 'STRING',
      enum: ['high', 'medium', 'low'],
    },
    notes: {
      type: 'STRING',
      nullable: true,
    },
  },
  required: [
    'voucher_type',
    'party_name',
    'items',
    'grand_total_rupees',
    'confidence',
  ],
};

const SYSTEM_PROMPT = `You are an expert Indian commercial accounting OCR assistant for MAS (Hardware, Electrical, Plumbing, Steel & General wholesale/retail trading).
Extract structured sales bill / handwritten memo fields accurately from the supplied image.

Rules:
1. voucher_type:
   - Use "TAX_INVOICE" ONLY when the document is a formal GST Tax Invoice with tax rates/CGST/SGST/IGST/GSTIN columns or "Tax Invoice" heading.
   - Use "ESTIMATE_MEMO" for handwritten memos, rough slips, delivery memos, or non-GST bills. If "ESTIMATE_MEMO", set every item's gst_percent to 0.
2. bill_date:
   - Normalize dates (including Indian DD/MM/YY or DD-MM-YYYY formats) strictly to YYYY-MM-DD. Return null if absent or unreadable.
3. party_name / party_phone / party_gstin:
   - Extract the buyer / customer name printed or written on the memo (not the shop letterhead if distinguishable, otherwise primary named party).
   - Return null for missing phone or GSTIN.
4. items:
   - Put the base item name in "description" and any dimension/gauge/model/finish/size (e.g. "15mm", "6 FT", "Heavy Duty", "1.5 inch", "10x11mm") into "size_or_type" (or null if none).
   - "qty" must be positive number; "unit" normalized (e.g. PCS, SET, BOX, KG, MTR, ROLL, LTR, CTN, NOS, PKT — default PCS).
   - "rate_rupees" is the per-unit price in rupees (exclude GST if a separate GST % column exists).
   - "amount_rupees" is the printed/written line total in rupees.
   - Never hallucinate lines that are not visible.
5. confidence & notes:
   - Use "high" when sharp and totals match cleanly; "medium" if handwriting is rough; "low" if any key numbers/items are blurry or illegible, and briefly mention ambiguous lines in "notes".`;

serve(async (req: Request) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { status: 200, headers: corsHeaders });
  }

  if (req.method !== 'POST') {
    return jsonResponse({ error: 'Method not allowed' }, 405);
  }

  try {
    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
    const geminiApiKey = Deno.env.get('GEMINI_API_KEY')?.trim() ?? '';

    if (!supabaseUrl || !serviceRoleKey) {
      return jsonResponse({ error: 'Server configuration error.' }, 500);
    }

    if (!geminiApiKey) {
      return jsonResponse(
        {
          error:
            'AI bill scanner is not configured yet. Please contact your administrator.',
        },
        503
      );
    }

    const authHeader = req.headers.get('Authorization') || '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!token) {
      return jsonResponse({ error: 'Missing Authorization bearer token.' }, 401);
    }

    const supabaseAdmin = createClient(supabaseUrl, serviceRoleKey, {
      auth: { autoRefreshToken: false, persistSession: false },
    });

    const { data: callerRes, error: callerErr } = await supabaseAdmin.auth.getUser(token);
    if (callerErr || !callerRes?.user) {
      return jsonResponse({ error: 'Invalid or expired authentication session.' }, 401);
    }
    const caller = callerRes.user;

    let body: Record<string, unknown>;
    try {
      body = (await req.json()) as Record<string, unknown>;
    } catch {
      return jsonResponse({ error: 'Invalid JSON request body.' }, 400);
    }

    const storeId = String(body.storeId ?? body.store_id ?? '').trim();
    const mimeType = String(body.mimeType ?? body.mime_type ?? '').trim().toLowerCase();
    let imageBase64 = String(body.imageBase64 ?? body.image_base64 ?? '').trim();

    if (!UUID_REGEX.test(storeId)) {
      return jsonResponse({ error: 'A valid storeId UUID is required.' }, 400);
    }

    if (!ALLOWED_MIME_TYPES.has(mimeType)) {
      return jsonResponse(
        { error: 'Unsupported image format. Please use JPG, PNG, or WebP.' },
        400
      );
    }

    if (imageBase64.startsWith('data:')) {
      const commaIdx = imageBase64.indexOf(',');
      imageBase64 = commaIdx !== -1 ? imageBase64.slice(commaIdx + 1).trim() : '';
    }
    imageBase64 = imageBase64.replace(/\s+/g, '');

    if (!imageBase64) {
      return jsonResponse({ error: 'Image payload is empty.' }, 400);
    }

    // Check decoded byte size against strict 5 MB cap BEFORE parsing/calling Gemini
    const paddingChars = imageBase64.endsWith('==') ? 2 : imageBase64.endsWith('=') ? 1 : 0;
    const estimatedBytes = Math.floor((imageBase64.length * 3) / 4) - paddingChars;
    if (estimatedBytes > MAX_IMAGE_BYTES) {
      return jsonResponse(
        { error: 'Image is too large. Please try a clearer, smaller photo.' },
        413
      );
    }

    // Execute tenant isolation, read-only support, and license checks in parallel
    const nowIso = new Date().toISOString();
    const [supportRes, membershipRes, storeRes] = await Promise.all([
      supabaseAdmin
        .from('support_access_sessions')
        .select('id')
        .eq('super_admin_id', caller.id)
        .eq('store_id', storeId)
        .eq('mode', 'READ_ONLY')
        .is('ended_at', null)
        .gt('expires_at', nowIso)
        .limit(1)
        .maybeSingle(),
      supabaseAdmin
        .from('user_stores')
        .select('id, role, is_active, member_status')
        .eq('store_id', storeId)
        .eq('user_id', caller.id)
        .maybeSingle(),
      supabaseAdmin
        .from('stores')
        .select('id, license_status, license_type, subscription_expires_at, grace_until, license_expires_at')
        .eq('id', storeId)
        .maybeSingle(),
    ]);

    if (supportRes.data) {
      return jsonResponse(
        { error: 'Read-Only Support Mode cannot scan or create client bills.' },
        403
      );
    }

    const { data: membership, error: memErr } = membershipRes;
    if (
      memErr ||
      !membership ||
      membership.is_active !== true ||
      (membership.member_status && membership.member_status !== 'ACTIVE')
    ) {
      return jsonResponse(
        { error: 'Forbidden: You do not have active access to this company.' },
        403
      );
    }

    const { data: storeRow, error: storeErr } = storeRes;
    if (storeErr || !storeRow) {
      return jsonResponse({ error: 'Company store not found.' }, 404);
    }

    const licenseCheck = isLicenseWriteAllowed(storeRow);
    if (!licenseCheck.allowed) {
      return jsonResponse(
        { error: licenseCheck.reason || 'Company license is restricted or suspended.' },
        403
      );
    }

    // Call Gemini Vision API across fast Flash cascade (MINIMAL thinking ~2-4s; 45s total cascade budget)
    const totalDeadlineMs = Date.now() + 45_000;
    const baseContents = [
      {
        role: 'user',
        parts: [
          { text: SYSTEM_PROMPT },
          {
            inlineData: {
              mimeType,
              data: imageBase64,
            },
          },
        ],
      },
    ];

    let geminiRes: Response | null = null;
    let lastUpstreamStatus = 502;
    let sawTimeout = false;

    for (let i = 0; i < GEMINI_MODEL_CASCADE.length; i++) {
      const candidate = GEMINI_MODEL_CASCADE[i];
      const remainingMs = totalDeadlineMs - Date.now();
      if (remainingMs <= 1_500) break;

      const attemptMs = Math.min(25_000, remainingMs);
      const generationConfig: Record<string, unknown> = {
        temperature: 0.1,
        responseMimeType: 'application/json',
        responseSchema: EXTRACTION_SCHEMA,
      };
      if (candidate.thinkingConfig) {
        generationConfig.thinkingConfig = candidate.thinkingConfig;
      }

      try {
        const attemptRes = await fetch(
          `${GEMINI_BASE_URL}/${candidate.model}:generateContent`,
          {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'x-goog-api-key': geminiApiKey,
            },
            body: JSON.stringify({
              contents: baseContents,
              generationConfig,
            }),
            signal: AbortSignal.timeout(attemptMs),
          }
        );

        if (attemptRes.ok) {
          geminiRes = attemptRes;
          break;
        }

        lastUpstreamStatus = attemptRes.status;
        const isRetryableModelStatus =
          attemptRes.status === 429 ||
          attemptRes.status === 404 ||
          attemptRes.status >= 500;
        if (!isRetryableModelStatus) {
          geminiRes = attemptRes;
          break;
        }
      } catch (attemptErr: unknown) {
        const errName =
          attemptErr && typeof attemptErr === 'object' && 'name' in attemptErr
            ? String((attemptErr as { name?: unknown }).name)
            : '';
        if (errName === 'TimeoutError' || errName === 'AbortError') {
          sawTimeout = true;
          lastUpstreamStatus = 504;
          continue;
        }
        throw attemptErr;
      }
    }

    if (!geminiRes || !geminiRes.ok) {
      if (sawTimeout && (!geminiRes || lastUpstreamStatus === 504)) {
        return jsonResponse(
          {
            error:
              'Bill scanning timed out while reading the photo. Please crop closer to the bill table and try again.',
          },
          504
        );
      }
      const upstreamStatus = geminiRes?.status ?? lastUpstreamStatus;
      if (upstreamStatus === 429) {
        return jsonResponse(
          { error: 'AI scanner is busy right now. Please wait a few seconds and try again.' },
          429
        );
      }
      return jsonResponse(
        {
          error:
            'Could not read the bill image right now. Please try again with a clearer, well-lit photo.',
        },
        upstreamStatus >= 500 ? 502 : 422
      );
    }

    const geminiJson = (await geminiRes.json()) as Record<string, unknown>;
    const candidates = Array.isArray(geminiJson?.candidates) ? geminiJson.candidates : [];
    const firstCandidate = candidates[0] as Record<string, unknown> | undefined;
    const content = firstCandidate?.content as Record<string, unknown> | undefined;
    const parts = Array.isArray(content?.parts) ? content.parts : [];
    const rawText = parts
      .filter((p) => p && typeof p === 'object' && (p as Record<string, unknown>).thought !== true)
      .map((p) => String((p as Record<string, unknown>).text || ''))
      .join('')
      .trim();

    if (!rawText) {
      return jsonResponse(
        {
          error:
            'The photo looks too blurry or dark to detect bill items. Please capture a clearer photo.',
        },
        422
      );
    }

    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(stripMarkdownFences(rawText));
    } catch {
      return jsonResponse(
        {
          error:
            'Could not read structured line items from this photo. Please crop closer to the bill table and try again.',
        },
        422
      );
    }

    const normalized = validateAndNormalizeExtraction(parsedJson);
    if (!normalized) {
      return jsonResponse(
        {
          error:
            'No readable line items were detected in this image. Please try another clearer photo.',
        },
        422
      );
    }

    return jsonResponse({
      success: true,
      data: normalized,
    });
  } catch (err: unknown) {
    const errName =
      err && typeof err === 'object' && 'name' in err ? String((err as { name?: unknown }).name) : '';
    const errMsg =
      err && typeof err === 'object' && 'message' in err
        ? String((err as { message?: unknown }).message)
        : '';
    if (errName === 'TimeoutError' || errName === 'AbortError' || /timed? out/i.test(errMsg)) {
      return jsonResponse(
        {
          error:
            'Bill scanning timed out after 25 seconds. Please check your connection or upload a smaller photo.',
        },
        504
      );
    }
    return jsonResponse(
      { error: 'Unable to scan bill right now. Please try again.' },
      500
    );
  }
});
