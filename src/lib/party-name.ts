/**
 * Shared Party naming & GSTIN Trade-Name resolution helpers.
 */

const NUMERIC_PREFIX_RE = /^\d{2,6}\s*[-–—:]\s+/;

function cleanNonBlankLabel(val: unknown): string {
  const s = String(val ?? '').trim();
  if (!s) return '';
  if (/^(-|na|n\/a|null|undefined)$/i.test(s)) return '';
  return s;
}

/**
 * Strips accidental leading numeric code prefixes (e.g. "2515 — RISING DESTINY" -> "RISING DESTINY")
 * while keeping genuine numeric-prefixed business names ("3M India", "7 Star Hardware") and
 * the built-in CASH party completely intact.
 */
export function stripPartyCodePrefix(
  rawName: string | null | undefined,
  options?: { isSystemCash?: boolean }
): string {
  const trimmed = String(rawName ?? '').trim();
  if (!trimmed) return '';
  if (options?.isSystemCash || trimmed.toUpperCase() === 'CASH') {
    return trimmed.toUpperCase() === 'CASH' ? 'CASH' : trimmed;
  }
  const stripped = trimmed.replace(NUMERIC_PREFIX_RE, '').trim();
  return stripped || trimmed;
}

/**
 * Resolves Party Name from GSTIN lookup payload:
 * - Strictly prefers Trade Name (`tradeNam` / `trade_name` / `tradeName`) when non-empty.
 * - Falls back to Legal / Owner Name (`lgnm` / `legal_name` / `legalName`) ONLY when Trade Name is blank.
 * - Returns `contactPerson` when Legal Name is distinct from the chosen Trade Name.
 */
export function resolveGstinPartyNames(record: {
  tradeName?: string | null;
  tradeNam?: string | null;
  trade_name?: string | null;
  legalName?: string | null;
  lgnm?: string | null;
  legal_name?: string | null;
}): {
  partyName: string;
  tradeName: string;
  legalName: string;
  contactPerson: string;
} {
  const tradeName = stripPartyCodePrefix(
    cleanNonBlankLabel(record.tradeName) ||
      cleanNonBlankLabel(record.tradeNam) ||
      cleanNonBlankLabel(record.trade_name)
  );
  const legalName = stripPartyCodePrefix(
    cleanNonBlankLabel(record.legalName) ||
      cleanNonBlankLabel(record.lgnm) ||
      cleanNonBlankLabel(record.legal_name)
  );
  const partyName = tradeName || legalName;
  const contactPerson =
    legalName && partyName && legalName.toLowerCase() !== partyName.toLowerCase()
      ? legalName
      : '';

  return {
    partyName,
    tradeName: tradeName || legalName,
    legalName,
    contactPerson,
  };
}
