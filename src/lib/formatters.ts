import Decimal from 'decimal.js';

Decimal.set({ precision: 20, rounding: Decimal.ROUND_HALF_UP });

function toSafeDecimal(value: number | bigint | string | Decimal | null | undefined): Decimal | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value === 'number' && !Number.isFinite(value)) return null;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (!trimmed || trimmed.toLowerCase() === 'nan' || trimmed.toLowerCase() === 'null' || trimmed.toLowerCase() === 'undefined') {
      return null;
    }
  }
  try {
    const dec = new Decimal(typeof value === 'bigint' ? value.toString() : value);
    return dec.isFinite() ? dec : null;
  } catch {
    return null;
  }
}

export interface FormatINROptions {
  isPaise?: boolean;
  includeSymbol?: boolean;
}

/**
 * Null-safe Indian Rupee formatter supporting integer paise (default) or decimal rupees.
 * Never throws or renders "NaN"; falls back cleanly to "₹ 0.00".
 */
export function formatINR(
  paiseOrRupees: number | bigint | string | Decimal | null | undefined,
  options?: boolean | FormatINROptions
): string {
  const opts: FormatINROptions =
    typeof options === 'boolean'
      ? { isPaise: true, includeSymbol: options }
      : { isPaise: options?.isPaise ?? true, includeSymbol: options?.includeSymbol ?? true };

  const dec = toSafeDecimal(paiseOrRupees);
  const safeRupees = dec ? (opts.isPaise ? dec.dividedBy(100) : dec) : new Decimal(0);
  const fixed = safeRupees.toFixed(2);
  const parts = fixed.split('.');
  let integerPart = parts[0] || '0';
  const decimalPart = parts[1] || '00';

  const isNegative = integerPart.startsWith('-');
  if (isNegative) {
    integerPart = integerPart.slice(1);
  }

  let lastThree = integerPart.slice(-3);
  const otherNumbers = integerPart.slice(0, -3);
  if (otherNumbers !== '') {
    lastThree = ',' + lastThree;
  }
  const formattedInteger = otherNumbers.replace(/\B(?=(\d{2})+(?!\d))/g, ',') + lastThree;
  const result = `${isNegative ? '-' : ''}${formattedInteger}.${decimalPart}`;
  return opts.includeSymbol ? `₹ ${result}` : result;
}

/**
 * Null-safe quantity formatter (up to 3 decimal places without trailing zeros).
 */
export function formatQty(val: number | string | Decimal | null | undefined): string {
  const dec = toSafeDecimal(val);
  if (!dec) return '—';
  return dec.toDecimalPlaces(3).toString();
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/**
 * Null-safe Indian commercial date formatter (e.g. "08 Dec 2026", or "—" on invalid/empty input).
 */
export function formatDate(d: string | Date | null | undefined): string {
  if (d === null || d === undefined || d === '') return '—';
  let parsed: Date;
  if (d instanceof Date) {
    parsed = d;
  } else {
    const str = String(d).trim();
    if (!str) return '—';
    // Treat plain ISO YYYY-MM-DD in UTC so timezone offsets never shift date backward
    if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
      const [y, m, day] = str.split('-').map((n) => parseInt(n, 10));
      if (!y || m < 1 || m > 12 || day < 1 || day > 31) return '—';
      const dd = String(day).padStart(2, '0');
      return `${dd} ${SHORT_MONTHS[m - 1]} ${y}`;
    }
    parsed = new Date(str);
  }
  if (Number.isNaN(parsed.getTime())) return '—';
  const day = String(parsed.getDate()).padStart(2, '0');
  const month = SHORT_MONTHS[parsed.getMonth()] || 'Jan';
  const year = parsed.getFullYear();
  return `${day} ${month} ${year}`;
}
