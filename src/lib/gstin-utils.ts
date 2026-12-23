// GSTIN Utilities & Secure 4-Tier Cascading Edge Function Client
// Tier 1: Shared 30-day cache -> Tier 2: gstinapi.in -> Tier 3: AppyFlow -> Tier 4: Local Structural Fallback
// Never embeds API secrets in client bundles or makes direct external paid API calls from the browser.

import { supabase, isSupabaseConfigured } from './supabase';
import { resolveGstinPartyNames } from './party-name';

export const GST_STATE_MAP: Record<string, string> = {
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

// Strict Indian GSTIN Regex (15 alphanumeric characters)
export const GSTIN_REGEX = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z]{1}[1-9A-Z]{1}Z[0-9A-Z]{1}$/;
export const SANDBOX_TEST_GSTIN = '00AAAAA0000A1ZT';
const MOD36_CHARSET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * Computes & verifies the official 15th character Mod-36 checksum of an Indian GSTIN.
 */
export function verifyGstinChecksum(rawGstin: string): boolean {
  const clean = (rawGstin || '').trim().toUpperCase();
  if (!GSTIN_REGEX.test(clean)) return false;

  let sum = 0;
  for (let i = 0; i < 14; i++) {
    const codePoint = MOD36_CHARSET.indexOf(clean[i]);
    if (codePoint === -1) return false;
    const factor = i % 2 === 0 ? 1 : 2;
    const product = codePoint * factor;
    sum += Math.floor(product / 36) + (product % 36);
  }
  const expectedChar = MOD36_CHARSET[(36 - (sum % 36)) % 36];
  return clean[14] === expectedChar;
}

export function validateGstinDetailed(rawGstin: string): {
  valid: boolean;
  reason?: string;
  stateCode?: string;
  stateName?: string;
  pan?: string;
} {
  const clean = (rawGstin || '').trim().toUpperCase();
  if (clean === SANDBOX_TEST_GSTIN) {
    return {
      valid: true,
      stateCode: '00',
      stateName: 'Sandbox Test State',
      pan: clean.slice(2, 12),
    };
  }
  if (clean.length !== 15) {
    return { valid: false, reason: 'GSTIN must be exactly 15 characters.' };
  }
  if (!GSTIN_REGEX.test(clean)) {
    return {
      valid: false,
      reason: 'Invalid GSTIN format. Expected 2 digits + 10-char PAN + entity code + Z + check digit (e.g. 27AAPFU0939F1ZV).',
    };
  }
  const stateCode = clean.slice(0, 2);
  const stateName = GST_STATE_MAP[stateCode];
  if (!stateName) {
    return { valid: false, reason: `Unknown GST state code "${stateCode}".` };
  }
  if (!verifyGstinChecksum(clean)) {
    return {
      valid: false,
      stateCode,
      stateName,
      pan: clean.slice(2, 12),
      reason: 'Invalid GSTIN checksum digit (Mod-36 check failed). Please check for a typo before fetching.',
    };
  }
  return {
    valid: true,
    stateCode,
    stateName,
    pan: clean.slice(2, 12),
  };
}

export function isValidGstin(gstin: string): boolean {
  if (!gstin) return false;
  return validateGstinDetailed(gstin).valid;
}

export function getStateFromGstin(gstin: string): { state: string; stateCode: string } | null {
  if (!gstin || gstin.trim().length < 2) return null;
  const stateCode = gstin.trim().slice(0, 2);
  const stateName = GST_STATE_MAP[stateCode];
  if (!stateName) return null;
  return { state: stateName, stateCode };
}

export function extractPanFromGstin(gstin: string): string | null {
  const clean = (gstin || '').trim().toUpperCase();
  if (clean.length >= 12) {
    return clean.slice(2, 12);
  }
  return null;
}

export type GstinLookupSource = 'cache' | 'gstinapi' | 'appyflow' | 'local_fallback';

export interface NormalizedGstinRecord {
  gstin: string;
  legalName: string;
  tradeName: string;
  status: string;
  taxpayerType: string;
  stateCode: string;
  stateName: string;
  pan: string;
  phone?: string;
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

export interface GstinLookupResult {
  success: boolean;
  source?: GstinLookupSource;
  data?: NormalizedGstinRecord;
  gstin: string;
  legalName?: string;
  tradeName?: string;
  gstStatus?: string;
  taxpayerType?: string;
  einvoiceEnabled?: boolean;
  pan?: string;
  phone?: string;
  area?: string;
  building?: string;
  street?: string;
  locality?: string;
  district?: string;
  addressLine1?: string;
  addressLine2?: string;
  city?: string;
  state?: string;
  stateName?: string;
  stateCode?: string;
  pincode?: string;
  fullAddress?: string;
  warning?: string;
  errorMessage?: string;
}

function buildClientFallbackResult(cleanGstin: string, warning: string): GstinLookupResult {
  const stateCode = cleanGstin.slice(0, 2);
  const stateName = GST_STATE_MAP[stateCode] || '';
  const pan = cleanGstin.slice(2, 12);

  const normalized: NormalizedGstinRecord = {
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

  return {
    success: true,
    source: 'local_fallback',
    data: normalized,
    gstin: cleanGstin,
    legalName: '',
    tradeName: '',
    gstStatus: 'UNVERIFIED',
    taxpayerType: '',
    pan,
    phone: '',
    area: '',
    building: '',
    street: '',
    locality: '',
    district: '',
    addressLine1: '',
    addressLine2: '',
    city: '',
    state: stateName,
    stateName,
    stateCode,
    pincode: '',
    fullAddress: stateName,
    warning,
  };
}

/**
 * Live GSTIN Lookup strictly via Supabase Edge Function (`gstin-lookup`).
 * Validates 15-char regex + Mod-36 checksum locally BEFORE making any remote call.
 */
export async function fetchGstinDetails(
  rawGstin: string,
  options?: { forceRefresh?: boolean }
): Promise<GstinLookupResult> {
  const cleanGstin = (rawGstin || '').trim().toUpperCase();
  const validation = validateGstinDetailed(cleanGstin);

  if (!validation.valid) {
    return {
      success: false,
      gstin: cleanGstin,
      state: validation.stateName,
      stateName: validation.stateName,
      stateCode: validation.stateCode,
      pan: validation.pan,
      errorMessage: validation.reason || 'Invalid GSTIN.',
    };
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return buildClientFallbackResult(
      cleanGstin,
      'Offline mode detected. State & PAN extracted locally; please fill business name & address manually.'
    );
  }

  if (!isSupabaseConfigured() || !supabase) {
    return buildClientFallbackResult(
      cleanGstin,
      'Supabase cloud is not configured. State & PAN extracted locally.'
    );
  }

  try {
    const { data, error } = await supabase.functions.invoke('gstin-lookup', {
      body: {
        gstin: cleanGstin,
        forceRefresh: Boolean(options?.forceRefresh),
      },
    });

    if (error) {
      return buildClientFallbackResult(
        cleanGstin,
        `Live GSTN Edge Function unreachable (${error.message}). State & PAN extracted locally; enter details manually.`
      );
    }

    if (data && data.success && data.data) {
      const d: NormalizedGstinRecord = data.data;
      const names = resolveGstinPartyNames({
        tradeName: d.tradeName,
        tradeNam: (d as any).tradeNam,
        trade_name: (d as any).trade_name,
        legalName: d.legalName,
        lgnm: (d as any).lgnm,
        legal_name: (d as any).legal_name,
      });
      const addrLine1 = d.addressLine1 || [d.building, d.street].filter(Boolean).join(', ');
      const addrLine2 =
        d.addressLine2 || [d.locality, d.district !== d.city ? d.district : ''].filter(Boolean).join(', ');
      const resolvedArea = d.area || d.locality || d.street || '';

      return {
        success: true,
        source: data.source,
        data: {
          ...d,
          tradeName: names.tradeName,
          legalName: names.legalName,
          addressLine1: addrLine1,
          addressLine2: addrLine2,
          area: resolvedArea,
        },
        gstin: d.gstin || cleanGstin,
        legalName: names.legalName,
        tradeName: names.partyName,
        gstStatus: (d.status || 'Active').toUpperCase(),
        taxpayerType: d.taxpayerType,
        einvoiceEnabled: Boolean(
          (d as any).einvoiceEnabled ??
          (String((d as any).einvoiceStatus || '').toUpperCase() === 'YES' ||
            String((d as any).eInvoiceStatus || '').toUpperCase() === 'YES')
        ),
        pan: d.pan || validation.pan,
        phone: d.phone || '',
        area: resolvedArea,
        building: d.building || addrLine1,
        street: d.street,
        locality: d.locality || resolvedArea,
        district: d.district,
        addressLine1: addrLine1,
        addressLine2: addrLine2,
        city: d.city || d.district || '',
        state: d.stateName || validation.stateName || '',
        stateName: d.stateName || validation.stateName || '',
        stateCode: d.stateCode || validation.stateCode || '',
        pincode: d.pincode || '',
        fullAddress: d.fullAddress || '',
        warning: data.warning,
      };
    }

    if (data && data.error) {
      return {
        success: false,
        gstin: cleanGstin,
        state: validation.stateName,
        stateName: validation.stateName,
        stateCode: validation.stateCode,
        pan: validation.pan,
        errorMessage: data.error,
      };
    }

    return buildClientFallbackResult(
      cleanGstin,
      'No response from GSTIN verification service. State & PAN extracted locally.'
    );
  } catch (err: any) {
    return buildClientFallbackResult(
      cleanGstin,
      `Network error reaching GSTIN service (${err?.message || 'Timeout'}). State & PAN extracted locally.`
    );
  }
}
