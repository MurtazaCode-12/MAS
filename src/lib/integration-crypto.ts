/**
 * Shared Web Crypto API utilities, SSRF URL guard, and path normalization
 * for MAS Multi-App Integration (API Keys & Signed Webhooks).
 * Uses exclusively `crypto.getRandomValues` and `crypto.subtle` (browser + Node + Deno safe).
 */

export const API_KEY_SCOPES = [
  { key: 'catalog:read', label: 'Catalog Read', desc: 'Read products, prices, HSN/GST & stock levels' },
  { key: 'parties:read', label: 'Parties Read', desc: 'Read active customers & credit balances' },
  { key: 'orders:write', label: 'Orders Write', desc: 'Create idempotent external sales orders' },
  { key: 'inventory:sync', label: 'Inventory Sync', desc: 'Subscribe & pull live stock synchronization' },
] as const;

export const WEBHOOK_EVENTS = [
  { key: 'product.updated', label: 'product.updated', desc: 'Product master or rate updates' },
  { key: 'stock.changed', label: 'stock.changed', desc: 'Stock balance adjustments & movements' },
  { key: 'order.created', label: 'order.created', desc: 'New external/internal sales orders created' },
  { key: 'ping.test', label: 'ping.test', desc: 'Manual webhook connectivity test pings' },
] as const;

export function bytesToHex(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

export async function sha256Hex(input: string): Promise<string> {
  const encoded = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest('SHA-256', encoded);
  return bytesToHex(new Uint8Array(digest));
}

/**
 * Generates an API key pair using crypto.getRandomValues ONLY.
 * Format: `mas_live_` + 32 random hex chars. Only prefix & SHA-256 hash are stored in DB.
 */
export async function generateApiKeyPair(): Promise<{
  rawKey: string;
  keyPrefix: string;
  keyHash: string;
}> {
  const randomBytes = new Uint8Array(16);
  crypto.getRandomValues(randomBytes);
  const rawKey = `mas_live_${bytesToHex(randomBytes)}`;
  const keyPrefix = rawKey.slice(0, 17); // e.g. mas_live_a1b2c3d4
  const keyHash = await sha256Hex(rawKey);
  return { rawKey, keyPrefix, keyHash };
}

/**
 * Generates a webhook signing secret (`whsec_` + 32 random hex chars) using crypto.getRandomValues.
 */
export function generateWebhookSecret(): string {
  const randomBytes = new Uint8Array(16);
  crypto.getRandomValues(randomBytes);
  return `whsec_${bytesToHex(randomBytes)}`;
}

export async function hmacSha256Hex(secret: string, message: string): Promise<string> {
  const enc = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(message));
  return bytesToHex(new Uint8Array(sig));
}

export async function signWebhookPayload(
  signingSecret: string,
  rawBody: string,
  timestampSec?: number
): Promise<{ timestamp: string; signatureHex: string; header: string }> {
  const ts = String(timestampSec ?? Math.floor(Date.now() / 1000));
  const signatureHex = await hmacSha256Hex(signingSecret, `${ts}.${rawBody}`);
  return {
    timestamp: ts,
    signatureHex,
    header: `t=${ts},v1=${signatureHex}`,
  };
}

export async function verifyWebhookSignature(
  signingSecret: string,
  rawBody: string,
  signatureHeader: string
): Promise<boolean> {
  if (!signatureHeader || !signingSecret) return false;
  const parts = signatureHeader.split(',').map((s) => s.trim());
  const tPart = parts.find((p) => p.startsWith('t='));
  const v1Part = parts.find((p) => p.startsWith('v1='));
  if (!tPart || !v1Part) return false;
  const ts = tPart.slice(2);
  const providedSig = v1Part.slice(3).toLowerCase();
  if (!ts || !/^[0-9a-f]{64}$/.test(providedSig)) return false;

  const expectedSig = await hmacSha256Hex(signingSecret, `${ts}.${rawBody}`);
  if (expectedSig.length !== providedSig.length) return false;
  let diff = 0;
  for (let i = 0; i < expectedSig.length; i++) {
    diff |= expectedSig.charCodeAt(i) ^ providedSig.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * SSRF Guard for webhook endpoint URLs:
 * Requires strict `https:` and blocks localhost, loopback, private LAN CIDR ranges,
 * cloud metadata IPs (169.254.*), IPv6 loopback/ULA, and `.local`/`.internal` hostnames.
 */
export function validateSsrfSafeHttpsUrl(rawUrl: string): {
  valid: boolean;
  normalizedUrl?: string;
  reason?: string;
} {
  const trimmed = String(rawUrl || '').trim();
  if (!trimmed) {
    return { valid: false, reason: 'Webhook URL is required.' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'Invalid webhook URL syntax.' };
  }

  if (parsed.protocol !== 'https:') {
    return { valid: false, reason: 'Webhook URL must strictly use https://.' };
  }
  if (parsed.username || parsed.password) {
    return { valid: false, reason: 'Webhook URL must not contain embedded credentials.' };
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) {
    return { valid: false, reason: 'Webhook URL hostname is empty.' };
  }

  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    !host.includes('.')
  ) {
    return { valid: false, reason: `Host "${host}" is blocked by SSRF security policy.` };
  }

  // Block private / loopback / metadata IPv4 addresses
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 192 && b === 168) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return { valid: false, reason: `Private or metadata IP "${host}" is blocked by SSRF policy.` };
    }
  }

  // Block IPv6 loopback / link-local / ULA prefixes
  if (host.includes(':') && (host.startsWith('fe80:') || host.startsWith('fc') || host.startsWith('fd'))) {
    return { valid: false, reason: `Private IPv6 address "${host}" is blocked by SSRF policy.` };
  }

  return { valid: true, normalizedUrl: parsed.toString() };
}

/**
 * Strips leading `/functions/v1/external-api` or `/external-api` prefixes so routing matches
 * `/v1/health`, `/v1/products`, `/v1/parties`, and `/v1/sales-orders` uniformly.
 */
export function normalizeExternalApiPath(pathname: string): string {
  let clean = (pathname || '/').replace(/\/+/g, '/');
  clean = clean.replace(/^\/functions\/v1\/external-api(?=\/|$)/, '');
  clean = clean.replace(/^\/external-api(?=\/|$)/, '');
  if (!clean.startsWith('/')) clean = '/' + clean;
  if (clean.length > 1 && clean.endsWith('/')) clean = clean.slice(0, -1);
  return clean;
}
