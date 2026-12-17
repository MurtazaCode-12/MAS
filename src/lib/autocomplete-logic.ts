export interface AutoCompleteOption {
  label: string;
  value: string;
  sublabel?: string;
  keywords?: string;
}

const WORD_SPLIT_REGEX = /[\s\-_/.,()|]+/;

export function findOptionByValue(
  options: AutoCompleteOption[],
  value: string | null | undefined
): AutoCompleteOption | undefined {
  if (value === null || value === undefined || value === '') return undefined;
  const exact = options.find((o) => o.value === value);
  if (exact) return exact;
  const lower = String(value).trim().toLowerCase();
  if (!lower) return undefined;
  return options.find((o) => o.value.trim().toLowerCase() === lower);
}

export function resolveDisplayTextForValue(
  value: string | null | undefined,
  options: AutoCompleteOption[],
  allowCustom: boolean
): string {
  const cleanVal = value === null || value === undefined ? '' : String(value);
  const matched = findOptionByValue(options, cleanVal);
  if (matched) return matched.label;
  if (allowCustom) return cleanVal;
  return '';
}

/**
 * Ranks options from first keystroke:
 * 1. Exact match on label or value
 * 2. Prefix match on label
 * 3. Word-start match on label
 * 4. Substring match on label or prefix/word-start on sublabel/keywords
 * 5. Substring match on sublabel or keywords
 * Always capped to `maxVisible` (default 40) so 1,500+ catalogs render at 60fps.
 */
export function filterAndRankAutoCompleteOptions(
  options: AutoCompleteOption[],
  rawQuery: string,
  maxVisible: number = 40
): AutoCompleteOption[] {
  const cap = Math.max(1, Number.isFinite(maxVisible) ? maxVisible : 40);
  const q = (rawQuery || '').trim().toLowerCase();
  if (!q) {
    return options.slice(0, cap);
  }

  const tierExact: AutoCompleteOption[] = [];
  const tierPrefix: AutoCompleteOption[] = [];
  const tierWordStart: AutoCompleteOption[] = [];
  const tierLabelSub: AutoCompleteOption[] = [];
  const tierMetaSub: AutoCompleteOption[] = [];

  for (let i = 0; i < options.length; i++) {
    const opt = options[i];
    const labelL = (opt.label || '').trim().toLowerCase();
    const valueL = (opt.value || '').trim().toLowerCase();
    const subL = (opt.sublabel || '').trim().toLowerCase();
    const kwL = (opt.keywords || '').trim().toLowerCase();

    if (labelL === q || valueL === q) {
      tierExact.push(opt);
      continue;
    }

    if (labelL.startsWith(q)) {
      tierPrefix.push(opt);
      continue;
    }

    const labelWords = labelL.split(WORD_SPLIT_REGEX).filter(Boolean);
    if (labelWords.some((w) => w.startsWith(q))) {
      tierWordStart.push(opt);
      continue;
    }

    const metaCombined = `${subL} ${kwL}`.trim();
    const metaWords = metaCombined ? metaCombined.split(WORD_SPLIT_REGEX).filter(Boolean) : [];
    if (labelL.includes(q) || metaWords.some((w) => w.startsWith(q))) {
      tierLabelSub.push(opt);
      continue;
    }

    if (metaCombined.includes(q)) {
      tierMetaSub.push(opt);
    }
  }

  const out: AutoCompleteOption[] = [];
  for (const bucket of [tierExact, tierPrefix, tierWordStart, tierLabelSub, tierMetaSub]) {
    for (let i = 0; i < bucket.length; i++) {
      out.push(bucket[i]);
      if (out.length >= cap) return out;
    }
  }
  return out;
}

export type AutoCompleteEnterAction =
  | { kind: 'EMPTY_ENTER' }
  | { kind: 'ADVANCE_EMPTY'; committedValue: string; option?: AutoCompleteOption }
  | { kind: 'COMMIT_AND_ADVANCE'; committedValue: string; option?: AutoCompleteOption }
  | { kind: 'NO_MATCH_KEEP_OPEN' };

export interface AutoCompleteEnterParams {
  inputText: string;
  value: string;
  options: AutoCompleteOption[];
  visibleOptions: AutoCompleteOption[];
  highlightedIndex: number;
  isOpen: boolean;
  hasTypedSinceFocus: boolean;
  userNavigatedList: boolean;
  allowCustom: boolean;
  hasOnEmptyEnter: boolean;
}

/**
 * Pure Enter-key state machine for Tally-style AutoCompleteInput.
 * Guarantees empty Billing rows trigger onEmptyEnter (for double-Enter checkout jump),
 * highlighted matches commit once cleanly, and unmatched strict fields never submit partial text.
 */
export function resolveAutoCompleteEnterAction(
  params: AutoCompleteEnterParams
): AutoCompleteEnterAction {
  const trimmed = (params.inputText || '').trim();

  if (trimmed === '' && !params.userNavigatedList) {
    if (params.hasOnEmptyEnter) {
      return { kind: 'EMPTY_ENTER' };
    }
    return { kind: 'ADVANCE_EMPTY', committedValue: '', option: undefined };
  }

  if (
    params.isOpen &&
    params.visibleOptions.length > 0 &&
    (params.hasTypedSinceFocus || params.userNavigatedList)
  ) {
    const safeIdx = Math.max(
      0,
      Math.min(params.highlightedIndex, params.visibleOptions.length - 1)
    );
    const chosen = params.visibleOptions[safeIdx] || params.visibleOptions[0];
    return {
      kind: 'COMMIT_AND_ADVANCE',
      committedValue: chosen.value,
      option: chosen,
    };
  }

  if (params.allowCustom && trimmed !== '' && params.visibleOptions.length === 0) {
    return {
      kind: 'COMMIT_AND_ADVANCE',
      committedValue: trimmed,
      option: undefined,
    };
  }

  if (!params.hasTypedSinceFocus && !params.userNavigatedList && trimmed !== '') {
    const exact =
      findOptionByValue(params.options, params.value) ||
      params.options.find(
        (o) =>
          o.label.trim().toLowerCase() === trimmed.toLowerCase() ||
          o.value.trim().toLowerCase() === trimmed.toLowerCase()
      );
    if (exact) {
      return {
        kind: 'COMMIT_AND_ADVANCE',
        committedValue: exact.value,
        option: exact,
      };
    }
    if (params.allowCustom) {
      return {
        kind: 'COMMIT_AND_ADVANCE',
        committedValue: trimmed,
        option: undefined,
      };
    }
  }

  if (params.visibleOptions.length > 0) {
    const safeIdx = Math.max(
      0,
      Math.min(params.highlightedIndex, params.visibleOptions.length - 1)
    );
    const chosen = params.visibleOptions[safeIdx] || params.visibleOptions[0];
    return {
      kind: 'COMMIT_AND_ADVANCE',
      committedValue: chosen.value,
      option: chosen,
    };
  }

  return { kind: 'NO_MATCH_KEEP_OPEN' };
}

export function resolveAutoCompleteBlur(params: {
  inputText: string;
  value: string;
  options: AutoCompleteOption[];
  allowCustom: boolean;
}): {
  nextText: string;
  shouldEmitChange: boolean;
  emittedValue: string;
  option?: AutoCompleteOption;
} {
  const trimmed = (params.inputText || '').trim();
  const currentOpt = findOptionByValue(params.options, params.value);

  if (params.allowCustom) {
    if (!trimmed) {
      return {
        nextText: '',
        shouldEmitChange: params.value !== '',
        emittedValue: '',
        option: undefined,
      };
    }
    const exactOpt = params.options.find(
      (o) =>
        o.label.trim().toLowerCase() === trimmed.toLowerCase() ||
        o.value.trim().toLowerCase() === trimmed.toLowerCase()
    );
    if (exactOpt) {
      return {
        nextText: exactOpt.label,
        shouldEmitChange: exactOpt.value !== params.value,
        emittedValue: exactOpt.value,
        option: exactOpt,
      };
    }
    return {
      nextText: trimmed,
      shouldEmitChange: trimmed !== params.value,
      emittedValue: trimmed,
      option: undefined,
    };
  }

  // Strict (!allowCustom): only commit if typed text matches an exact valid option; otherwise revert cleanly.
  if (trimmed) {
    const exactOpt = params.options.find(
      (o) =>
        o.label.trim().toLowerCase() === trimmed.toLowerCase() ||
        o.value.trim().toLowerCase() === trimmed.toLowerCase()
    );
    if (exactOpt) {
      return {
        nextText: exactOpt.label,
        shouldEmitChange: exactOpt.value !== params.value,
        emittedValue: exactOpt.value,
        option: exactOpt,
      };
    }
  }

  return {
    nextText: currentOpt ? currentOpt.label : '',
    shouldEmitChange: false,
    emittedValue: params.value,
    option: currentOpt,
  };
}
