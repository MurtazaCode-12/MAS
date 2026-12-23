/**
 * Unified `Item` label & Type+Size merge helpers.
 *
 * Rules:
 * - `mergeTypeAndSize(type, size)` merges legacy `type` + `size` into ONE unified `Item` string:
 *   - Strips standalone `"Standard"` (case-insensitive, including `"(Standard)"`, `"- Standard"`, `"— Standard"`).
 *   - If both remain and one contains the other (case-insensitive), keeps the more complete one.
 *   - Otherwise joins with a single space (`'patti3'`, `'462'` -> `'patti3 462'`).
 * - `formatBillingItemLabel` / `formatFullItemName` renders `Product Name — Item`
 *   (or `Product Name` when `Item` is blank), never duplicating `Item` if already in `productName`.
 */

function stripStandard(raw?: string | null): string {
  return String(raw ?? '')
    .replace(/\s*\(\s*standard\s*\)\s*/gi, ' ')
    .replace(/\s*[—\-/]\s*standard\b/gi, '')
    .replace(/\bstandard\b/gi, (m, offset, str) => {
      const trimmed = String(str).trim().toLowerCase();
      return trimmed === 'standard' ? '' : m;
    })
    .replace(/\s+/g, ' ')
    .trim();
}

export function mergeTypeAndSize(
  type?: string | null,
  size?: string | null
): string {
  const cleanType = stripStandard(type);
  const cleanSize = stripStandard(size);

  const t = cleanType.toLowerCase() === 'standard' ? '' : cleanType;
  const s = cleanSize.toLowerCase() === 'standard' ? '' : cleanSize;

  if (!t && !s) return '';
  if (!t) return s;
  if (!s) return t;

  const tLower = t.toLowerCase();
  const sLower = s.toLowerCase();
  if (tLower === sLower) return s;
  if (sLower.includes(tLower)) return s;
  if (tLower.includes(sLower)) return t;
  return `${t} ${s}`.replace(/\s+/g, ' ').trim();
}

export function formatBillingItemLabel(
  productName: string,
  itemOrType?: string | null,
  legacySize?: string | null
): string {
  const base = stripStandard(productName);
  if (!base) return '';

  const baseLower = base.toLowerCase();
  const containsToken = (token: string): boolean => {
    const tokLower = token.toLowerCase().trim();
    if (!tokLower) return false;
    if (
      baseLower === tokLower ||
      baseLower.endsWith(tokLower) ||
      baseLower.endsWith(`(${tokLower})`) ||
      baseLower.endsWith(`- ${tokLower}`) ||
      baseLower.endsWith(`— ${tokLower}`)
    ) {
      return true;
    }
    const escaped = tokLower.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const sepPattern = new RegExp(`(?:^|[\\s—\\-/(])${escaped}(?:$|[\\s—\\-/),])`, 'i');
    return sepPattern.test(baseLower);
  };

  const rawType = stripStandard(itemOrType);
  const rawSize = stripStandard(legacySize);
  const remainingType = rawType && !containsToken(rawType) ? rawType : '';
  const remainingSize = rawSize && !containsToken(rawSize) ? rawSize : '';

  const unifiedItem = mergeTypeAndSize(remainingType, remainingSize);
  if (!unifiedItem || containsToken(unifiedItem)) return base;

  return `${base} — ${unifiedItem}`;
}

export function formatFullItemName(
  productName: string,
  itemOrType?: string | null,
  legacySize?: string | null
): string {
  return formatBillingItemLabel(productName, itemOrType, legacySize);
}
