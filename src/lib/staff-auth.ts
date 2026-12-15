/**
 * Deterministic Username + 4-digit PIN / Basic Password helpers strictly for
 * customer-created STAFF_SIMPLE accounts.
 *
 * Super Admin and Store Owner accounts continue using `validateStrongPassword`
 * and standard Supabase Auth credentials untouched.
 */

export type ProfileAuthMode = 'STANDARD' | 'STAFF_SIMPLE';

export const USERNAME_RULE_HINT =
  'Username must be 3–32 characters using letters, numbers, dots, underscores, or hyphens.';

export const STAFF_PIN_POLICY_HINT =
  'Min. 4 characters (e.g. 1234 or rahul12) — no complex rules';

/** Live input sanitizer for controlled username fields (lowercases and strips whitespace). */
export function sanitizeUsernameInput(raw: string): string {
  return String(raw ?? '').toLowerCase().replace(/\s+/g, '');
}

/**
 * Normalizes and validates a staff login username.
 * Trims, lowercases, strips spaces, and requires `/^[a-z0-9._-]{3,32}$/`.
 */
export function normalizeUsername(raw: string): string {
  const cleaned = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, '');
  if (!/^[a-z0-9._-]{3,32}$/.test(cleaned)) {
    throw new Error(USERNAME_RULE_HINT);
  }
  return cleaned;
}

/**
 * Validates a staff PIN or basic password (4–64 characters, zero complexity rules).
 * Accepts 4-digit PINs (`1234`), 6-digit PINs, or plain words (`rahul`, `shop1`).
 */
export function validateStaffPinOrPassword(raw: string): {
  valid: boolean;
  reason?: string;
  trimmed: string;
} {
  const trimmed = String(raw ?? '').trim();
  if (trimmed.length < 4) {
    return {
      valid: false,
      reason: 'PIN or Password must be at least 4 characters long.',
      trimmed,
    };
  }
  if (trimmed.length > 64) {
    return {
      valid: false,
      reason: 'PIN or Password cannot exceed 64 characters.',
      trimmed,
    };
  }
  return { valid: true, trimmed };
}

/**
 * Derives a deterministic GoTrue-compliant credential from a 4+ char staff PIN or password
 * so staff can log in with simple PINs without relaxing global Supabase Auth password rules.
 */
export function toSupabaseStaffPassword(raw: string): string {
  return `MasStaff1!#${String(raw ?? '').trim()}`;
}
