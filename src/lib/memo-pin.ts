export type MemoPinAction = 'modify' | 'delete';

const MEMO_PIN_REGEX = /^\d{4,6}$/;

export function validateMemoPinFormat(pin: string): { valid: boolean; error?: string } {
  const clean = String(pin ?? '').trim();
  if (!MEMO_PIN_REGEX.test(clean)) {
    return {
      valid: false,
      error: 'PIN must be strictly 4 to 6 numeric digits.',
    };
  }
  return { valid: true };
}

export function isLegacyBcryptHash(hash?: string | null): boolean {
  if (!hash || typeof hash !== 'string') return false;
  const trimmed = hash.trim();
  return trimmed.startsWith('$2a$') || trimmed.startsWith('$2b$') || trimmed.startsWith('$2y$');
}

/**
 * Compact pure-JS SHA-256 fallback for environments where `crypto.subtle`
 * is unavailable (e.g., plain HTTP LAN IP sessions). Produces lowercase hex.
 */
export function sha256HexFallback(input: string): string {
  const bytes: number[] = [];
  if (typeof TextEncoder !== 'undefined') {
    const encoded = new TextEncoder().encode(input);
    for (let i = 0; i < encoded.length; i++) {
      bytes.push(encoded[i]);
    }
  } else {
    const utf8 = unescape(encodeURIComponent(input));
    for (let i = 0; i < utf8.length; i++) {
      bytes.push(utf8.charCodeAt(i) & 0xff);
    }
  }

  const K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ];

  const H = [
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
    0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ];

  const bitLen = bytes.length * 8;
  bytes.push(0x80);
  while ((bytes.length % 64) !== 56) {
    bytes.push(0x00);
  }
  const hiBits = Math.floor(bitLen / 0x100000000);
  const loBits = bitLen >>> 0;
  bytes.push(
    (hiBits >>> 24) & 0xff, (hiBits >>> 16) & 0xff, (hiBits >>> 8) & 0xff, hiBits & 0xff,
    (loBits >>> 24) & 0xff, (loBits >>> 16) & 0xff, (loBits >>> 8) & 0xff, loBits & 0xff
  );

  const rrot = (n: number, bits: number) => (n >>> bits) | (n << (32 - bits));
  const w = new Array<number>(64);

  for (let offset = 0; offset < bytes.length; offset += 64) {
    for (let i = 0; i < 16; i++) {
      const idx = offset + i * 4;
      w[i] = ((bytes[idx] << 24) | (bytes[idx + 1] << 16) | (bytes[idx + 2] << 8) | bytes[idx + 3]) >>> 0;
    }
    for (let i = 16; i < 64; i++) {
      const s0 = (rrot(w[i - 15], 7) ^ rrot(w[i - 15], 18) ^ (w[i - 15] >>> 3)) >>> 0;
      const s1 = (rrot(w[i - 2], 17) ^ rrot(w[i - 2], 19) ^ (w[i - 2] >>> 10)) >>> 0;
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = H[0], b = H[1], c = H[2], d = H[3];
    let e = H[4], f = H[5], g = H[6], h = H[7];

    for (let i = 0; i < 64; i++) {
      const S1 = (rrot(e, 6) ^ rrot(e, 11) ^ rrot(e, 25)) >>> 0;
      const ch = ((e & f) ^ (~e & g)) >>> 0;
      const temp1 = (h + S1 + ch + K[i] + w[i]) >>> 0;
      const S0 = (rrot(a, 2) ^ rrot(a, 13) ^ rrot(a, 22)) >>> 0;
      const maj = ((a & b) ^ (a & c) ^ (b & c)) >>> 0;
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    H[0] = (H[0] + a) >>> 0;
    H[1] = (H[1] + b) >>> 0;
    H[2] = (H[2] + c) >>> 0;
    H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0;
    H[5] = (H[5] + f) >>> 0;
    H[6] = (H[6] + g) >>> 0;
    H[7] = (H[7] + h) >>> 0;
  }

  return H.map((val) => val.toString(16).padStart(8, '0')).join('');
}

/**
 * Deterministic domain-salted SHA-256 hash matching PostgreSQL `compute_memo_pin_sha256` byte-for-byte:
 * `mas-pin-v1:${storeId.trim().toLowerCase()}:${action}:${pin.trim()}`
 */
export async function hashMemoPin(
  storeId: string,
  action: MemoPinAction,
  pin: string
): Promise<string> {
  const cleanStore = String(storeId ?? '').trim().toLowerCase();
  const cleanAction = action === 'delete' ? 'delete' : 'modify';
  const cleanPin = String(pin ?? '').trim();
  const payload = `mas-pin-v1:${cleanStore}:${cleanAction}:${cleanPin}`;

  if (typeof globalThis !== 'undefined' && globalThis.crypto?.subtle && typeof TextEncoder !== 'undefined') {
    try {
      const encoded = new TextEncoder().encode(payload);
      const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
      return Array.from(new Uint8Array(digest))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
    } catch {
      // Fallback to pure-JS SHA-256 below
    }
  }

  return sha256HexFallback(payload);
}

/**
 * Checks whether `enteredPin` matches an already-stored hash for the OTHER Memo PIN domain
 * (blocking setting Modify PIN and Delete PIN to the same digits even when updating one at a time).
 */
export async function isSamePinAsStoredOther(
  storeId: string,
  enteredPin: string,
  otherAction: MemoPinAction,
  otherStoredHash?: string | null
): Promise<boolean> {
  const cleanOther = String(otherStoredHash ?? '').trim().toLowerCase();
  if (!cleanOther || !/^[0-9a-f]{64}$/.test(cleanOther)) return false;
  const candidateHash = await hashMemoPin(storeId, otherAction, enteredPin);
  return candidateHash === cleanOther;
}

/**
 * Verifies the current (old) Memo PIN against `existingHash` before permitting a PIN change.
 * When `existingHash` is null/empty (first-time setup), returns `{ ok: true, oldPinHash: null }`.
 */
export async function verifyOldMemoPinChange(params: {
  storeId: string;
  action: MemoPinAction;
  oldPinInput: string;
  existingHash?: string | null;
}): Promise<{ ok: boolean; oldPinHash: string | null; error?: string }> {
  const existing = String(params.existingHash || '').trim().toLowerCase();
  if (!existing) {
    return { ok: true, oldPinHash: null };
  }
  const cleanOld = String(params.oldPinInput || '').trim();
  const label = params.action === 'modify' ? 'Modify' : 'Delete';
  if (!cleanOld) {
    return {
      ok: false,
      oldPinHash: null,
      error: `Enter your current ${label} PIN first.`,
    };
  }
  if (isLegacyBcryptHash(existing)) {
    return { ok: true, oldPinHash: null };
  }
  const computed = await hashMemoPin(params.storeId, params.action, cleanOld);
  if (computed !== existing) {
    return {
      ok: false,
      oldPinHash: null,
      error: `Current ${label} PIN is incorrect.`,
    };
  }
  return { ok: true, oldPinHash: computed };
}

export interface InMemoryMemoPinUnlock {
  invoiceId: string;
  rawPin: string;
  pinHash: string;
  createdAt: number;
}

const inMemoryModifyUnlocks = new Map<string, InMemoryMemoPinUnlock>();

/**
 * Stores a one-time, strictly in-memory unlock token for cross-route navigation
 * (e.g. Bills Register -> Billing `?edit=<id>`). Never touches URLs or web storage.
 */
export function setInMemoryMemoModifyUnlock(
  invoiceId: string,
  unlock: { rawPin: string; pinHash: string }
): void {
  if (!invoiceId) return;
  inMemoryModifyUnlocks.set(invoiceId, {
    invoiceId,
    rawPin: unlock.rawPin,
    pinHash: unlock.pinHash,
    createdAt: Date.now(),
  });
}

export function consumeInMemoryMemoModifyUnlock(
  invoiceId: string,
  maxAgeMs: number = 120_000
): InMemoryMemoPinUnlock | null {
  if (!invoiceId) return null;
  const rec = inMemoryModifyUnlocks.get(invoiceId);
  inMemoryModifyUnlocks.delete(invoiceId);
  if (!rec) return null;
  if (Date.now() - rec.createdAt > maxAgeMs) return null;
  return rec;
}
