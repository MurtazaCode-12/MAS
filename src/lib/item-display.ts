/**
 * Formats a product's full display label: `Product Name — Type (Size)`
 * with smart cleanup:
 * - Trims whitespace and skips empty/null values
 * - Completely strips standalone `"Standard"` variant labels (case-insensitive:
 *   `"Standard"`, `"(Standard)"`, `"- Standard"`, `"— Standard"`, `"/ Standard"`)
 *   from both variant fields and `productName`
 * - Avoids duplicating Type or Size if already present at the end of `productName`
 */
export function formatBillingItemLabel(
  productName: string,
  variantType?: string | null,
  variantSize?: string | null
): string {
  const base = String(productName || '')
    .replace(/\s*\(\s*standard\s*\)\s*/gi, ' ')
    .replace(/\s*[—\-/]\s*standard\b/gi, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!base) return '';

  const isMeaningful = (val?: string | null): val is string => {
    const clean = String(val ?? '')
      .replace(/\(\s*standard\s*\)/gi, '')
      .trim();
    return clean.length > 0 && clean.toLowerCase() !== 'standard';
  };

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

  const cleanType = isMeaningful(variantType) ? variantType.trim() : '';
  const cleanSize = isMeaningful(variantSize) ? variantSize.trim() : '';

  const includeType = cleanType && !containsToken(cleanType) ? cleanType : '';
  const includeSize =
    cleanSize &&
    cleanSize.toLowerCase() !== cleanType.toLowerCase() &&
    !containsToken(cleanSize)
      ? cleanSize
      : '';

  if (includeType && includeSize) {
    return `${base} — ${includeType} (${includeSize})`;
  }
  if (includeType) {
    return `${base} — ${includeType}`;
  }
  if (includeSize) {
    return `${base} (${includeSize})`;
  }
  return base;
}

export function formatFullItemName(
  productName: string,
  type?: string | null,
  size?: string | null
): string {
  return formatBillingItemLabel(productName, type, size);
}
