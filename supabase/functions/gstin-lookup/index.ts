// Supabase Edge Function: gstin-lookup
// 4-Tier Cascading GSTIN Verification:
//   1. Shared 30-day PostgreSQL Cache (public.gstin_cache) — auto-busts incomplete rows missing addressLine1 & pincode
//   2. Primary Provider: gstinapi.in (?include=profile)
//   3. Fallback Provider: AppyFlow (taxpayerInfo.pradr.addr)
//   4. Offline / Quota-Exhausted Local Structural Fallback (local_fallback)

import { serve } from 'https://deno.land/std@0.168.0/http/server.ts';
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2.45.6';

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
const SANDBOX_TEST_GSTIN = '00AAAAA0000A1ZT';
const MOD36_CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const CACHE_TTL_MS = 30 * 24 * 60 * 60 * 1000; // 30 days

const GST_STATE_MAP: Record<string, string> = {
  '01': 'Jammu and Kashmir',
  '02': 'Himachal Pradesh',
  '03': 'Punjab',
  '04': 'Chandigarh',
  '05': 'Uttarakhand',
  '06': 'Haryana',
  '07': 'Delhi',
  '08': 'Rajasthan',
  '09': 'Uttar Pradesh',
  '10': 'Bihar',
  '11': 'Sikkim',
  '12': 'Arunachal Pradesh',
  '13': 'Nagaland',
  '14': 'Manipur',
  '15': 'Mizoram',
  '16': 'Tripura',
  '17': 'Meghalaya',
  '18': 'Assam',
  '19': 'West Bengal',
  '20': 'Jharkhand',
  '21': 'Odisha',
  '22': 'Chhattisgarh',
  '23': 'Madhya Pradesh',
  '24': 'Gujarat',
  '26': 'Dadra and Nagar Haveli and Daman and Diu',
  '27': 'Maharashtra',
  '28': 'Andhra Pradesh (Old)',
  '29': 'Karnataka',
  '30': 'Goa',
  '31': 'Lakshadweep',
  '32': 'Kerala',
  '33': 'Tamil Nadu',
  '34': 'Puducherry',
  '35': 'Andaman and Nicobar Islands',
  '36': 'Telangana',
  '37': 'Andhra Pradesh',
  '38': 'Ladakh',
  '97': 'Other Territory',
};

interface NormalizedGstinData {
  gstin: string;
  legalName: string;
  tradeName: string;
  status: string;
  taxpayerType: string;
  stateCode: string;
  stateName: string;
  pan: string;
  phone: string;
  addressLine1: string;
  addressLine2: string;
  area: string;
  building: string;
  street: string;
  locality: string;
  district: string;
  city: string;
  pincode: string;
  fullAddress: string;
}

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, 'Content-Type': 'application/json' },
  });
}

function verifyGstinMod36Checksum(gstin: string): boolean {
  if (!GSTIN_REGEX.test(gstin)) return false;
  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const codePoint = MOD36_CHARSET.indexOf(gstin[i]);
    if (codePoint === -1) return false;
    const factor = i % 2 === 0 ? 1 : 2;
    const product = codePoint * factor;
    sum += Math.floor(product / 36) + (product % 36);
  }
  const expectedChar = MOD36_CHARSET[(36 - (sum % 36)) % 36];
  return gstin[14] === expectedChar;
}

function toTitleStatus(rawStatus: unknown): string {
  const s = String(rawStatus || '').trim();
  if (!s) return 'Active';
  const upper = s.toUpperCase();
  if (upper.includes('ACTIVE')) return 'Active';
  if (upper.includes('CANCEL')) return 'Cancelled';
  if (upper.includes('SUSPEND')) return 'Suspended';
  if (upper.includes('INACTIVE')) return 'Inactive';
  if (upper.includes('UNVERIFIED')) return 'Unverified';
  return s.charAt(0).toUpperCase() + s.slice(1).toLowerCase();
}

function cleanStr(val: unknown): string {
  if (val === null || val === undefined) return '';
  return String(val).trim();
}

function joinParts(parts: unknown[]): string {
  return parts
    .map(cleanStr)
    .filter((v, i, arr) => Boolean(v) && arr.indexOf(v) === i)
    .join(', ');
}

function buildLocalFallbackData(cleanGstin: string): NormalizedGstinData {
  const stateCode = cleanGstin.slice(0, 2);
  const stateName = GST_STATE_MAP[stateCode] || '';
  const pan = cleanGstin.slice(2, 12);
  return {
    gstin: cleanGstin,
    legalName: '',
    tradeName: '',
    status: 'Unverified',
    taxpayerType: '',
    stateCode,
    stateName,
    pan,
    phone: '',
    addressLine1: '',
    addressLine2: '',
    area: '',
    building: '',
    street: '',
    locality: '',
    district: '',
    city: '',
    pincode: '',
    fullAddress: stateName,
  };
}

/**
 * Exact gstinapi.in (?include=profile) normalizer
 */
function normalizeGstinApiPayload(cleanGstin: string, json: Record<string, any>): NormalizedGstinData | null {
  const d: Record<string, any> = json?.data && typeof json.data === 'object' ? json.data : json;
  if (!d || typeof d !== 'object') return null;

  const legalName = cleanStr(d.legal_name || d.lgnm || d.legalName);
  const tradeName = cleanStr(d.trade_name || d.tradeNam || d.tradeName || legalName);
  if (!legalName && !tradeName) return null;

  const ad: Record<string, any> = (d.address_details && typeof d.address_details === 'object' ? d.address_details : null) || {};
  const rawAddress = cleanStr(d.address);

  let addressLine1 = joinParts([ad.building_number, ad.floor, ad.building_name]);
  if (!addressLine1 && rawAddress) {
    addressLine1 = rawAddress.split(',')[0]?.trim() || '';
  }

  const addressLine2 = joinParts([ad.street, ad.locality, ad.landmark]);
  const area = cleanStr(ad.locality || ad.street);
  const district = cleanStr(ad.district || d.district || ad.city || d.city);
  const city = cleanStr(ad.city || d.city || ad.district);

  let pincode = cleanStr(ad.pincode || d.pincode);
  if (!pincode && rawAddress) {
    const pinMatch = rawAddress.match(/\b[1-9][0-9]{5}\b/);
    if (pinMatch) pincode = pinMatch[0];
  }

  const rawStateCode = cleanStr(d.state_code || cleanGstin.slice(0, 2));
  const stateCode = rawStateCode.padStart(2, '0').slice(0, 2);
  const stateName = GST_STATE_MAP[stateCode] || cleanStr(d.state || ad.state);
  const pan = cleanGstin.slice(2, 12);

  const fallbackJoined =
    joinParts([addressLine1, addressLine2, city || district, stateName]) + (pincode ? ` - ${pincode}` : '');
  const fullAddress = rawAddress || fallbackJoined;

  return {
    gstin: cleanGstin,
    legalName: legalName || tradeName,
    tradeName: tradeName || legalName,
    status: toTitleStatus(d.status || d.sts),
    taxpayerType: cleanStr(d.taxpayer_type || d.dty || d.ctb || 'Regular'),
    stateCode,
    stateName,
    pan,
    phone: cleanStr(d.phone || d.mobile),
    addressLine1,
    addressLine2,
    area,
    building: addressLine1,
    street: cleanStr(ad.street),
    locality: cleanStr(ad.locality),
    district,
    city,
    pincode,
    fullAddress,
  };
}

/**
 * Exact AppyFlow (taxpayerInfo.pradr.addr) normalizer
 */
function normalizeAppyFlowPayload(cleanGstin: string, json: Record<string, any>): NormalizedGstinData | null {
  const info: Record<string, any> = json?.taxpayerInfo;
  if (!info || typeof info !== 'object') return null;

  const legalName = cleanStr(info.lgnm || info.legalName);
  const tradeName = cleanStr(info.tradeNam || info.tradeName || legalName);
  if (!legalName && !tradeName) return null;

  const a: Record<string, any> = (info.pradr?.addr && typeof info.pradr.addr === 'object' ? info.pradr.addr : null) || {};
  const addressLine1 = joinParts([a.bno, a.flno, a.bnm]);
  const addressLine2 = joinParts([a.st, a.loc, a.landMark]);
  const area = cleanStr(a.loc || a.st);
  const district = cleanStr(a.dst || a.city);
  const city = cleanStr(a.city || a.dst);
  let pincode = cleanStr(a.pncd);
  const adrStr = cleanStr(info.pradr?.adr);
  if (!pincode && adrStr) {
    const pinMatch = adrStr.match(/\b[1-9][0-9]{5}\b/);
    if (pinMatch) pincode = pinMatch[0];
  }

  const stateCode = cleanGstin.slice(0, 2);
  const stateName = GST_STATE_MAP[stateCode] || cleanStr(a.stcd);
  const pan = cleanGstin.slice(2, 12);
  const fallbackJoined =
    joinParts([addressLine1, addressLine2, city || district, stateName]) + (pincode ? ` - ${pincode}` : '');
  const fullAddress = adrStr || fallbackJoined;

  return {
    gstin: cleanGstin,
    legalName: legalName || tradeName,
    tradeName: tradeName || legalName,
    status: toTitleStatus(info.sts || info.status),
    taxpayerType: cleanStr(info.dty || info.ctb || 'Regular'),
    stateCode,
    stateName,
    pan,
    phone: cleanStr(info.phone || info.mobile),
    addressLine1,
    addressLine2,
    area,
    building: addressLine1,
    street: cleanStr(a.st),
    locality: cleanStr(a.loc),
    district,
    city,
    pincode,
    fullAddress,
  };
}

async function fetchFromGstinApi(cleanGstin: string, apiKey: string): Promise<{ data?: NormalizedGstinData; reason?: string }> {
  try {
    const res = await fetch(
      `https://www.gstinapi.in/v1/gstin/${encodeURIComponent(cleanGstin)}?include=profile`,
      {
        method: 'GET',
        headers: {
          'x-api-key': apiKey,
          'Accept': 'application/json',
        },
        signal: AbortSignal.timeout(8000),
      }
    );

    if (!res.ok) {
      return { reason: `gstinapi.in HTTP ${res.status}` };
    }

    const json = await res.json();
    if (json?.error === true || json?.flag === false) {
      return { reason: 'gstinapi.in lookup rejected' };
    }

    const normalized = normalizeGstinApiPayload(cleanGstin, json);
    if (!normalized) {
      return { reason: 'gstinapi.in returned empty taxpayer record' };
    }
    return { data: normalized };
  } catch (err: any) {
    return { reason: `gstinapi.in network error (${err?.message || 'timeout'})` };
  }
}

async function fetchFromAppyFlow(cleanGstin: string, keySecret: string): Promise<{ data?: NormalizedGstinData; reason?: string }> {
  try {
    const res = await fetch('https://appyflow.in/api/verifyGST', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
      },
      body: JSON.stringify({
        gstNo: cleanGstin,
        key_secret: keySecret,
      }),
      signal: AbortSignal.timeout(8000),
    });

    if (!res.ok) {
      return { reason: `AppyFlow HTTP ${res.status}` };
    }

    const json = await res.json();
    if (json?.error || !json?.taxpayerInfo) {
      return { reason: 'AppyFlow taxpayer record unavailable' };
    }

    const normalized = normalizeAppyFlowPayload(cleanGstin, json);
    if (!normalized) {
      return { reason: 'AppyFlow returned incomplete taxpayer record' };
    }
    return { data: normalized };
  } catch (err: any) {
    return { reason: `AppyFlow network error (${err?.message || 'timeout'})` };
  }
}

serve(async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response('ok', { headers: corsHeaders });
  }

  try {
    if (req.method !== 'POST') {
      return jsonResponse({ success: false, error: 'Method not allowed. Use POST.' }, 405);
    }

    // 1. Validate Authenticated User JWT
    const authHeader = req.headers.get('Authorization') || '';
    const token = authHeader.replace(/^Bearer\s+/i, '').trim();
    if (!token) {
      return jsonResponse({ success: false, error: 'Unauthorized: missing Bearer token.' }, 401);
    }

    const supabaseUrl = Deno.env.get('SUPABASE_URL') ?? '';
    const supabaseAnonKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
    const supabaseServiceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

    if (!supabaseUrl || !supabaseAnonKey || !supabaseServiceKey) {
      return jsonResponse({ success: false, error: 'Supabase runtime environment variables missing.' }, 500);
    }

    const userClient = createClient(supabaseUrl, supabaseAnonKey, {
      global: { headers: { Authorization: `Bearer ${token}` } },
    });
    const { data: userData, error: authError } = await userClient.auth.getUser(token);
    if (authError || !userData?.user) {
      return jsonResponse({ success: false, error: 'Unauthorized: invalid or expired user session.' }, 401);
    }

    // 2. Parse & Validate GSTIN (Regex + Mod-36 Checksum) BEFORE calling cache or paid APIs
    const body = await req.json().catch(() => ({}));
    const cleanGstin = String(body?.gstin || '').trim().toUpperCase();
    const forceRefresh = Boolean(body?.forceRefresh);
    const isSandboxGstin = cleanGstin === SANDBOX_TEST_GSTIN;

    if (!isSandboxGstin && (!cleanGstin || !GSTIN_REGEX.test(cleanGstin))) {
      return jsonResponse(
        {
          success: false,
          error: 'Invalid GSTIN format. Expected 15-character alphanumeric GSTIN (e.g. 27AAPFU0939F1ZV).',
        },
        400
      );
    }

    if (!isSandboxGstin && !verifyGstinMod36Checksum(cleanGstin)) {
      return jsonResponse(
        {
          success: false,
          error: 'Invalid GSTIN checksum digit (Mod-36 check failed). Please double-check for typos.',
        },
        400
      );
    }

    const serviceClient = createClient(supabaseUrl, supabaseServiceKey);

    // 3. TIER 1 — Shared 30-Day Cache (busts incomplete rows missing addressLine1 AND pincode)
    if (!forceRefresh && !isSandboxGstin) {
      const { data: cachedRow } = await serviceClient
        .from('gstin_cache')
        .select('provider, normalized_data, fetched_at')
        .eq('gstin', cleanGstin)
        .maybeSingle();

      if (cachedRow?.normalized_data && cachedRow?.fetched_at) {
        const ageMs = Date.now() - new Date(cachedRow.fetched_at).getTime();
        const cachedData = cachedRow.normalized_data as Partial<NormalizedGstinData>;
        const hasStructuredAddress = Boolean(cachedData.addressLine1 || cachedData.pincode);
        if (ageMs <= CACHE_TTL_MS && hasStructuredAddress) {
          return jsonResponse({
            success: true,
            source: 'cache',
            data: cachedRow.normalized_data,
          });
        }
      }
    }

    const failureReasons: string[] = [];

    // 4. TIER 2 — Primary Provider: gstinapi.in (?include=profile)
    const gstinApiKey = Deno.env.get('GSTINAPI_KEY')?.trim();
    if (gstinApiKey) {
      const primary = await fetchFromGstinApi(cleanGstin, gstinApiKey);
      if (primary.data) {
        if (!isSandboxGstin) {
          await serviceClient.from('gstin_cache').upsert(
            {
              gstin: cleanGstin,
              provider: 'gstinapi',
              normalized_data: primary.data,
              fetched_at: new Date().toISOString(),
            },
            { onConflict: 'gstin' }
          );
        }
        return jsonResponse({
          success: true,
          source: 'gstinapi',
          data: primary.data,
        });
      }
      if (primary.reason) failureReasons.push(primary.reason);
    } else {
      failureReasons.push('GSTINAPI_KEY not configured');
    }

    // 5. TIER 3 — Fallback Provider: AppyFlow
    const appyflowSecret = Deno.env.get('APPYFLOW_KEY_SECRET')?.trim();
    if (appyflowSecret) {
      const fallback = await fetchFromAppyFlow(cleanGstin, appyflowSecret);
      if (fallback.data) {
        if (!isSandboxGstin) {
          await serviceClient.from('gstin_cache').upsert(
            {
              gstin: cleanGstin,
              provider: 'appyflow',
              normalized_data: fallback.data,
              fetched_at: new Date().toISOString(),
            },
            { onConflict: 'gstin' }
          );
        }
        return jsonResponse({
          success: true,
          source: 'appyflow',
          data: fallback.data,
        });
      }
      if (fallback.reason) failureReasons.push(fallback.reason);
    } else {
      failureReasons.push('APPYFLOW_KEY_SECRET not configured');
    }

    // 6. TIER 4 — Local Structural Fallback (never cached so future live lookups succeed)
    const localData = buildLocalFallbackData(cleanGstin);
    return jsonResponse({
      success: true,
      source: 'local_fallback',
      data: localData,
      warning: `Live GSTN verification unavailable (${failureReasons.join('; ')}). State & PAN pre-filled locally; please complete trade/legal name manually.`,
    });
  } catch (err: any) {
    return jsonResponse(
      {
        success: false,
        error: err?.message || 'Internal error processing GSTIN lookup.',
      },
      500
    );
  }
});
