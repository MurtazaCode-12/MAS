'use client';

export interface EnterNavigationOptions {
  /** Explicit override indicating a modal/popover/dropdown is open */
  hasOpenOverlay?: boolean;
  /** Optional hook invoked right after moving focus to the next field */
  onAfterFocus?: (nextEl: HTMLElement) => void;
}

export interface EnterNavigableElement {
  tagName?: string;
  type?: string;
  disabled?: boolean;
  readOnly?: boolean;
  hidden?: boolean;
  tabIndex?: number;
  offsetParent?: Element | null;
  style?: { display?: string; visibility?: string };
  getAttribute?: (name: string) => string | null;
  closest?: (selector: string) => Element | null;
  getClientRects?: () => { length: number };
  focus?: () => void;
  select?: () => void;
}

export const ORDERED_FIELD_SELECTOR =
  'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="file"]):not([disabled]):not([readonly]), textarea:not([disabled]):not([readonly])';

const SKIP_INPUT_TYPES = new Set([
  'hidden',
  'checkbox',
  'radio',
  'file',
  'submit',
  'button',
  'reset',
  'image',
]);

function isVisibleControl(el: EnterNavigableElement | null | undefined): boolean {
  if (!el || el.hidden) return false;
  if (el.style?.display === 'none' || el.style?.visibility === 'hidden') return false;
  if (typeof HTMLElement !== 'undefined' && el instanceof HTMLElement) {
    if (el.offsetParent === null && (!el.getClientRects || el.getClientRects().length === 0)) {
      return false;
    }
    if (typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const computed = window.getComputedStyle(el);
      if (computed.display === 'none' || computed.visibility === 'hidden') {
        return false;
      }
    }
  }
  return true;
}

/**
 * Returns true for visible, enabled data-entry controls eligible for unified Enter navigation:
 * - Text/number/date/tel/email/password inputs (including AutoCompleteInput fields; excluding hidden, checkbox, radio, file, readOnly)
 * - <textarea> (plain Enter advances; Shift+Enter inserts newline)
 * Strictly excludes helper buttons and elements marked [data-enter-skip="true"] or [data-enter-ignore="true"].
 */
export function isEligibleEnterControl(el: EnterNavigableElement | null | undefined): boolean {
  if (!el) return false;
  if (el.disabled || el.hidden) return false;
  if (typeof el.tabIndex === 'number' && el.tabIndex < 0) return false;

  if (
    el.getAttribute?.('data-enter-skip') === 'true' ||
    el.getAttribute?.('data-enter-ignore') === 'true' ||
    Boolean(el.closest?.('[data-enter-skip="true"], [data-enter-ignore="true"]'))
  ) {
    return false;
  }

  const tag = (el.tagName || '').toUpperCase();

  if (tag === 'INPUT') {
    const inputType = (el.type || 'text').toLowerCase();
    if (SKIP_INPUT_TYPES.has(inputType)) return false;
    if (el.readOnly) return false;
    return true;
  }

  if (tag === 'TEXTAREA') {
    return !el.readOnly;
  }

  return false;
}

/**
 * Returns true if any modal/dialog or open searchable dropdown overlay is active so Enter
 * yields cleanly to option selection or dialog handling instead of advancing fields behind it.
 */
export function hasActiveNavigationOverlay(
  target: EnterNavigableElement | null,
  container?: HTMLElement | null
): boolean {
  if (target) {
    if (
      target.getAttribute?.('aria-expanded') === 'true' ||
      target.getAttribute?.('data-dropdown-open') === 'true' ||
      target.getAttribute?.('data-enter-dropdown-open') === 'true'
    ) {
      return true;
    }
    if (
      target.closest?.(
        '[role="dialog"], [aria-modal="true"], [role="listbox"], [role="menu"], [data-dropdown-open="true"], [data-enter-dropdown-open="true"], [data-ledger-nav="true"]'
      )
    ) {
      return true;
    }
  }

  if (typeof document !== 'undefined') {
    const activeDialog = document.querySelector(
      '[data-dropdown-open="true"], [role="dialog"][aria-modal="true"], [role="dialog"]:not([hidden]), [aria-modal="true"]:not([hidden])'
    );
    if (activeDialog) return true;
  }

  const scope: ParentNode | null = container || (typeof document !== 'undefined' ? document : null);
  if (scope && typeof scope.querySelector === 'function') {
    const openDropdown = scope.querySelector(
      '[data-dropdown-open="true"], [data-enter-dropdown-open="true"], [data-enter-field="true"][aria-expanded="true"], [role="combobox"][aria-expanded="true"], [role="listbox"]:not([hidden]), [role="menu"]:not([hidden])'
    );
    if (openDropdown) return true;
  }

  return false;
}

export function getOrderedEnterControls(container?: HTMLElement | null): HTMLElement[] {
  const scope: ParentNode | null = container || (typeof document !== 'undefined' ? document : null);
  if (!scope || typeof scope.querySelectorAll !== 'function') return [];

  return Array.from(scope.querySelectorAll<HTMLElement>(ORDERED_FIELD_SELECTOR)).filter(
    (el) => isEligibleEnterControl(el) && isVisibleControl(el)
  );
}

export function findNextEnterTarget<T>(elements: T[], current: T | null | undefined): T | null {
  if (!current || elements.length === 0) return null;
  const idx = elements.indexOf(current);
  if (idx < 0 || idx + 1 >= elements.length) return null;
  return elements[idx + 1] ?? null;
}

export function findPrevEnterTarget<T>(elements: T[], current: T | null | undefined): T | null {
  if (!current || elements.length === 0) return null;
  const idx = elements.indexOf(current);
  if (idx <= 0) return null;
  return elements[idx - 1] ?? null;
}

function focusControl(el: HTMLElement | null, options?: EnterNavigationOptions): HTMLElement | null {
  if (!el || typeof el.focus !== 'function') return null;
  el.focus();
  if (el.tagName.toUpperCase() === 'INPUT') {
    const input = el as HTMLInputElement;
    if (typeof input.select === 'function') {
      try {
        input.select();
      } catch {
        // Some HTML5 input types (e.g., date/time) do not support selection ranges
      }
    }
  }
  options?.onAfterFocus?.(el);
  return el;
}

/**
 * Advances keyboard focus to the next visible, enabled data field inside containerEl (or closest form).
 */
export function focusNextEnterField(
  currentEl: EnterNavigableElement | null | undefined,
  containerEl?: HTMLElement | null,
  options?: EnterNavigationOptions
): HTMLElement | null {
  if (!currentEl) return null;
  const scope =
    containerEl ||
    ((currentEl.closest?.('[data-enter-container="true"], form') as HTMLElement | null) ?? null) ||
    (typeof document !== 'undefined' ? document.body : null);
  const controls = getOrderedEnterControls(scope);
  const nextEl = findNextEnterTarget(controls, currentEl as HTMLElement);
  return focusControl(nextEl, options);
}

/**
 * Moves keyboard focus to the previous visible, enabled data field inside containerEl (or closest form/container).
 */
export function focusPrevEnterField(
  currentEl: EnterNavigableElement | null | undefined,
  containerEl?: HTMLElement | null,
  options?: EnterNavigationOptions
): HTMLElement | null {
  if (!currentEl) return null;
  const scope =
    containerEl ||
    ((currentEl.closest?.('[data-enter-container="true"], form') as HTMLElement | null) ?? null) ||
    (typeof document !== 'undefined' ? document.body : null);
  const controls = getOrderedEnterControls(scope);
  const prevEl = findPrevEnterTarget(controls, currentEl as HTMLElement);
  return focusControl(prevEl, options);
}

/**
 * Unified form Enter-key navigation handler across Party Master, Item Master, and Billing:
 * - Guards at top for defaultPrevented or active modal/dialog/dropdown overlay.
 * - Plain Enter advances sequentially through inputs (including AutoCompleteInput) and <textarea> fields.
 * - Shift+Enter inside <textarea> inserts a newline naturally; Shift+Enter on other fields
 *   steps focus back to the previous field.
 * - Skips helper buttons and [data-enter-skip="true"] elements cleanly.
 */
export function handleFormEnterNavigation(
  e: {
    key: string;
    shiftKey?: boolean;
    ctrlKey?: boolean;
    metaKey?: boolean;
    altKey?: boolean;
    defaultPrevented?: boolean;
    isComposing?: boolean;
    keyCode?: number;
    nativeEvent?: { isComposing?: boolean };
    preventDefault: () => void;
    stopPropagation?: () => void;
    target: EventTarget | null;
  },
  containerEl?: HTMLElement | null,
  options?: EnterNavigationOptions
): boolean {
  if (e.defaultPrevented) return false;
  if (e.key !== 'Enter') return false;
  if (e.nativeEvent?.isComposing || e.isComposing || e.keyCode === 229) return false;
  if (e.ctrlKey || e.metaKey || e.altKey) return false;

  const target = e.target as EnterNavigableElement | null;
  if (options?.hasOpenOverlay || hasActiveNavigationOverlay(target, containerEl)) {
    return false;
  }

  if (!target || !isEligibleEnterControl(target)) {
    return false;
  }

  // Allow Shift+Enter to insert a newline cleanly inside multiline textareas
  if ((target.tagName || '').toUpperCase() === 'TEXTAREA' && e.shiftKey) {
    return false;
  }

  e.preventDefault();
  e.stopPropagation?.();

  if (e.shiftKey) {
    return Boolean(focusPrevEnterField(target, containerEl, options));
  }

  return Boolean(focusNextEnterField(target, containerEl, options));
}

/** Backwards-compatible export alias for handleFormEnterNavigation */
export const handleFormEnterKey = handleFormEnterNavigation;
