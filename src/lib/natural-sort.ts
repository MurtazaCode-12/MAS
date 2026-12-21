/**
 * Fraction-safe natural small-to-big sorting & normalized item search matching
 * for Indian hardware / electrical sizes (e.g. 1/4" < 1/2" < 3/4" < 1" < 1 1/4" < 1 1/2" < 2" < 10").
 */

const textCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: 'base',
});

export type NaturalToken =
  | { kind: 'num'; value: number }
  | { kind: 'str'; value: string };

const NUMBER_PATTERN =
  /(\d+\s*[- ]\s*\d+\s*\/\s*[1-9]\d*|\d+\s*\/\s*[1-9]\d*|\d+(?:\.\d+)?)/g;

function parseNumericToken(raw: string): number {
  const clean = raw.trim();
  // Mixed number: "1 1/2" or "1-1/4"
  const mixed = clean.match(/^(\d+)\s*[- ]\s*(\d+)\s*\/\s*([1-9]\d*)$/);
  if (mixed) {
    const whole = Number(mixed[1]);
    const num = Number(mixed[2]);
    const den = Number(mixed[3]);
    return whole + num / den;
  }
  // Simple fraction: "1/2", "3/4", "5/8"
  const frac = clean.match(/^(\d+)\s*\/\s*([1-9]\d*)$/);
  if (frac) {
    return Number(frac[1]) / Number(frac[2]);
  }
  return Number(clean);
}

export function tokenizeNatural(input: string | null | undefined): NaturalToken[] {
  const str = String(input ?? '').trim();
  if (!str) return [];

  const tokens: NaturalToken[] = [];
  let lastIndex = 0;
  NUMBER_PATTERN.lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = NUMBER_PATTERN.exec(str)) !== null) {
    if (match.index > lastIndex) {
      const textPart = str.slice(lastIndex, match.index).trim();
      if (textPart) {
        tokens.push({ kind: 'str', value: textPart });
      }
    }
    const numVal = parseNumericToken(match[0]);
    if (Number.isFinite(numVal)) {
      tokens.push({ kind: 'num', value: numVal });
    } else {
      tokens.push({ kind: 'str', value: match[0] });
    }
    lastIndex = match.index + match[0].length;
  }

  if (lastIndex < str.length) {
    const tail = str.slice(lastIndex).trim();
    if (tail) {
      tokens.push({ kind: 'str', value: tail });
    }
  }

  return tokens;
}

export function compareNatural(
  a: string | null | undefined,
  b: string | null | undefined
): number {
  const aStr = String(a ?? '').trim();
  const bStr = String(b ?? '').trim();
  if (aStr === bStr) return 0;
  if (!aStr) return 1;
  if (!bStr) return -1;

  const aTokens = tokenizeNatural(aStr);
  const bTokens = tokenizeNatural(bStr);
  const minLen = Math.min(aTokens.length, bTokens.length);

  for (let i = 0; i < minLen; i++) {
    const ta = aTokens[i];
    const tb = bTokens[i];
    if (ta.kind === 'num' && tb.kind === 'num') {
      if (ta.value !== tb.value) {
        return ta.value - tb.value;
      }
    } else if (ta.kind === 'num' && tb.kind === 'str') {
      return -1;
    } else if (ta.kind === 'str' && tb.kind === 'num') {
      return 1;
    } else {
      const cmp = textCollator.compare(String(ta.value), String(tb.value));
      if (cmp !== 0) return cmp;
    }
  }

  if (aTokens.length !== bTokens.length) {
    return aTokens.length - bTokens.length;
  }
  return textCollator.compare(aStr, bStr);
}

export function sortProductsNaturally<
  T extends { name?: string | null; item_code?: string | null }
>(products: readonly T[]): T[] {
  return [...(products || [])].sort((a, b) => {
    const nameCmp = compareNatural(a?.name, b?.name);
    if (nameCmp !== 0) return nameCmp;
    return compareNatural(a?.item_code, b?.item_code);
  });
}

export function sortVariantsNaturally<
  T extends {
    variant_type?: string | null;
    type?: string | null;
    size?: string | null;
    variant_code?: string | null;
  }
>(variants: readonly T[]): T[] {
  return [...(variants || [])].sort((a, b) => {
    const typeA = String(a?.variant_type ?? a?.type ?? '').trim();
    const typeB = String(b?.variant_type ?? b?.type ?? '').trim();
    const typeCmp = compareNatural(typeA, typeB);
    if (typeCmp !== 0) return typeCmp;

    const sizeCmp = compareNatural(a?.size, b?.size);
    if (sizeCmp !== 0) return sizeCmp;

    return compareNatural(a?.variant_code, b?.variant_code);
  });
}

export function normalizeItemSearchText(raw: string | null | undefined): string {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/["'“”‘’]/g, '')
    .replace(/[—–]+/g, ' ')
    .replace(/[()[\],;:]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Tokenized multi-word search across Product Name, Variant Type, Variant Size, SKU/Code,
 * and combined formatted label. Handles punctuation differences like `1/2"` vs `1/2`.
 */
export function matchesNormalizedItemSearch(
  query: string,
  fields: Array<string | null | undefined>
): { matched: boolean; score: number } {
  const normQuery = normalizeItemSearchText(query);
  if (!normQuery) {
    return { matched: true, score: 0 };
  }

  const queryTokens = normQuery.split(' ').filter(Boolean);
  const normFields = fields.map((f) => normalizeItemSearchText(f)).filter(Boolean);
  const haystack = normFields.join(' ');

  for (const tok of queryTokens) {
    if (!haystack.includes(tok)) {
      return { matched: false, score: 9999 };
    }
  }

  const primary = normFields[0] || haystack;
  if (primary === normQuery) return { matched: true, score: 0 };
  if (primary.startsWith(normQuery)) return { matched: true, score: 1 };
  if (normFields.some((f) => f.startsWith(normQuery))) return { matched: true, score: 2 };
  if (primary.includes(normQuery)) return { matched: true, score: 3 };
  return { matched: true, score: 4 };
}
