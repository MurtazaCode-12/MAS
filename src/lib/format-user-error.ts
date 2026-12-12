export type UserErrorCategory = 'NETWORK_OFFLINE' | 'AUTH_EXPIRED' | 'DB_VALIDATION' | 'UNKNOWN';

export interface FormattedUserError {
  category: UserErrorCategory;
  message: string;
}

const OFFLINE_MESSAGE =
  'Connection is slow or offline. Changes are saved locally and will sync automatically.';
const AUTH_EXPIRED_MESSAGE =
  'Your session expired. Please sign in again to finish syncing.';
const GENERIC_FALLBACK_MESSAGE =
  'Something went wrong while saving. Please try again.';

function extractRawText(err: unknown): {
  code: string;
  status: number | null;
  name: string;
  message: string;
  details: string;
  hint: string;
} {
  if (err == null) {
    return { code: '', status: null, name: '', message: '', details: '', hint: '' };
  }
  if (typeof err === 'string') {
    return { code: '', status: null, name: '', message: err, details: '', hint: '' };
  }
  if (typeof err === 'object') {
    const obj = err as Record<string, any>;
    const cause = (obj.cause && typeof obj.cause === 'object' ? obj.cause : {}) as Record<string, any>;
    const rawStatus = obj.status ?? obj.statusCode ?? cause.status ?? cause.statusCode ?? null;
    const status = typeof rawStatus === 'number' ? rawStatus : Number.isFinite(Number(rawStatus)) && rawStatus !== null && rawStatus !== '' ? Number(rawStatus) : null;
    return {
      code: String(obj.code || cause.code || '').trim(),
      status,
      name: String(obj.name || cause.name || '').trim(),
      message: String(obj.message || obj.error_description || obj.error || cause.message || '').trim(),
      details: String(obj.details || cause.details || '').trim(),
      hint: String(obj.hint || cause.hint || '').trim(),
    };
  }
  return { code: '', status: null, name: '', message: String(err), details: '', hint: '' };
}

/**
 * Strips JS stack traces, bundler chunk URLs (`/_next/static/chunks/...`),
 * local filesystem paths, and `:line:col` noise so UI surfaces remain clean.
 */
export function stripTechnicalNoise(input: string): string {
  if (!input) return '';
  let text = String(input);

  // Drop multiline stack frames cleanly (`\n    at ...`)
  const stackIdx = text.search(/\r?\n\s*at\s+/);
  if (stackIdx !== -1) {
    text = text.slice(0, stackIdx);
  }

  // Drop inline `at fn (path:line:col)` fragments
  text = text.replace(/\s+at\s+(?:async\s+)?[^\n(]*\([^)]*\)/g, '');
  text = text.replace(/\s+at\s+(?:https?:\/\/|\/_next\/|webpack-internal:\/\/|[A-Za-z]:\\|\/Users\/|\/home\/)[^\s]*/g, '');

  // Strip /_next/static/chunks/... URLs and webpack/file paths
  text = text.replace(/https?:\/\/[^\s)]*\/_next\/[^\s)]*/gi, '');
  text = text.replace(/\/_next\/static\/chunks\/[^\s)]*/gi, '');
  text = text.replace(/webpack-internal:\/\/\/[^\s)]*/gi, '');
  text = text.replace(/[A-Za-z]:\\(?:[^\\\s:)]+\\)*[^\\\s:)]+(?::\d+(?::\d+)?)?/g, '');
  text = text.replace(/(?:^|\s)\/(?:Users|home|src|app|pages|components|lib)\/[^\s)]+(?::\d+(?::\d+)?)?/g, ' ');
  text = text.replace(/\b[\w.-]+\.(?:ts|tsx|js|jsx|mjs|cjs):\d+(?::\d+)?\b/gi, '');

  // Remove noisy exception prefixes like "Error: " or "TypeError: "
  text = text.replace(/^(?:Uncaught\s+)?(?:TypeError|ReferenceError|SyntaxError|Error|PostgrestError):\s*/i, '');
  text = text.replace(/^\[?P\d{4}\]?\s*/i, '');
  text = text.replace(/\s+/g, ' ').trim();

  if (
    !text ||
    /^(?:TypeError|ReferenceError|Error|undefined|null|\[object Object\])$/i.test(text)
  ) {
    return '';
  }

  return text.length > 260 ? `${text.slice(0, 257).trim()}...` : text;
}

export function isNetworkOfflineError(err: unknown): boolean {
  const { status, name, message, details } = extractRawText(err);
  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return true;
  }
  if (status !== null && [0, 502, 503, 504].includes(status)) {
    return true;
  }
  if (name === 'AbortError' || name === 'TimeoutError') {
    return true;
  }
  const combined = `${name} ${message} ${details}`.toLowerCase();
  return (
    combined.includes('failed to fetch') ||
    combined.includes('networkerror') ||
    combined.includes('network request failed') ||
    combined.includes('load failed') ||
    combined.includes('the internet connection appears to be offline') ||
    combined.includes('err_internet_disconnected') ||
    combined.includes('err_network_changed') ||
    combined.includes('err_connection_') ||
    combined.includes('signal is aborted') ||
    combined.includes('signal timed out') ||
    combined.includes('aborterror') ||
    combined.includes('timeouterror') ||
    combined.includes('timed out') ||
    combined.includes('etimedout') ||
    combined.includes('econnrefused') ||
    combined.includes('econnreset') ||
    combined.includes('enotfound') ||
    combined.includes('fetch failed')
  );
}

export function isAuthExpiredError(err: unknown): boolean {
  const { code, status, message, details } = extractRawText(err);
  if (status === 401 || code === 'PGRST301') {
    return true;
  }
  const combined = `${code} ${message} ${details}`.toLowerCase();
  return (
    combined.includes('jwt expired') ||
    combined.includes('invalid jwt') ||
    combined.includes('jwt malformed') ||
    combined.includes('token has expired') ||
    combined.includes('refresh token not found') ||
    combined.includes('auth session missing') ||
    combined.includes('session expired') ||
    combined.includes('not authenticated')
  );
}

/**
 * Formats any runtime, network, auth, or Supabase error into a clean,
 * human-readable category + message. Logs the complete raw error strictly
 * via `console.error` while never leaking stack traces or chunk paths to UI.
 */
export function formatUserError(
  err: unknown,
  opts?: { log?: boolean }
): FormattedUserError {
  if (opts?.log !== false && err !== undefined && err !== null) {
    console.error('[MAS Error]', err);
  }

  const { code, status, message, details, hint } = extractRawText(err);
  const combinedUpper = `${code} ${message} ${details}`.toUpperCase();

  // Check explicit DB / business constraint codes BEFORE navigator.onLine
  // only when the error is clearly a server validation / security rejection.
  if (code === '23505') {
    return {
      category: 'DB_VALIDATION',
      message: 'A record with this code, GSTIN, or name already exists.',
    };
  }
  if (code === '42501') {
    return {
      category: 'DB_VALIDATION',
      message: "You don't have permission to perform this action.",
    };
  }
  if (code === '23503') {
    return {
      category: 'DB_VALIDATION',
      message: "A linked record is missing or hasn't finished syncing yet.",
    };
  }
  if (code === '23502' || code === '22P02') {
    return {
      category: 'DB_VALIDATION',
      message: 'Some required details are missing or formatted incorrectly.',
    };
  }

  if (combinedUpper.includes('READ_ONLY_SUPPORT_MODE')) {
    return {
      category: 'DB_VALIDATION',
      message: 'Read-Only Support Mode: Cannot modify client accounting data during a support session.',
    };
  }
  if (
    combinedUpper.includes('LICENSE_LOCKED') ||
    combinedUpper.includes('LICENSE_SUSPENDED') ||
    combinedUpper.includes('LICENSE_REVOKED') ||
    combinedUpper.includes('LICENSE_RESTRICTED') ||
    combinedUpper.includes('SUBSCRIPTION IS CURRENTLY IN READ-ONLY')
  ) {
    const clean = stripTechnicalNoise(message);
    return {
      category: 'DB_VALIDATION',
      message:
        clean ||
        'Company license is in restricted or read-only mode. Contact support to restore editing.',
    };
  }
  if (combinedUpper.includes('IDOR_BLOCKED')) {
    return {
      category: 'DB_VALIDATION',
      message: 'This customer or item belongs to a different store and cannot be used here.',
    };
  }
  if (combinedUpper.includes('INSUFFICIENT_STOCK')) {
    const clean = stripTechnicalNoise(message.replace(/INSUFFICIENT_STOCK\s*:?\s*/i, ''));
    return {
      category: 'DB_VALIDATION',
      message: clean ? `Insufficient stock: ${clean}` : 'Insufficient stock available for this item.',
    };
  }
  if (combinedUpper.includes('SEAT_LIMIT_REACHED')) {
    return {
      category: 'DB_VALIDATION',
      message: 'User seat limit reached for this company plan.',
    };
  }
  if (combinedUpper.includes('FORBIDDEN')) {
    const clean = stripTechnicalNoise(message.replace(/FORBIDDEN\s*:?\s*/i, ''));
    return {
      category: 'DB_VALIDATION',
      message: clean || "You don't have permission to perform this action.",
    };
  }

  // Auth / session expiry
  if (isAuthExpiredError(err)) {
    return {
      category: 'AUTH_EXPIRED',
      message: AUTH_EXPIRED_MESSAGE,
    };
  }

  // Network / slow / offline / abort timeout
  if (isNetworkOfflineError(err)) {
    return {
      category: 'NETWORK_OFFLINE',
      message: OFFLINE_MESSAGE,
    };
  }

  // Other PostgREST / Postgres / HTTP 4xx validation errors
  const isDbOrValidation =
    Boolean(code && (/^(?:22|23|42|P0|PGRST)/i.test(code))) ||
    (status !== null && [400, 403, 404, 409, 422].includes(status)) ||
    combinedUpper.includes('CHECK CONSTRAINT') ||
    combinedUpper.includes('VIOLATES') ||
    combinedUpper.includes('CANNOT INCLUDE GST ON FREIGHT');

  if (isDbOrValidation) {
    const clean = stripTechnicalNoise(message || details || hint);
    return {
      category: 'DB_VALIDATION',
      message: clean || 'Please verify the entered details and try again.',
    };
  }

  const cleaned = stripTechnicalNoise(message || details || hint);
  return {
    category: 'UNKNOWN',
    message: cleaned || GENERIC_FALLBACK_MESSAGE,
  };
}
