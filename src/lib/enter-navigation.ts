import type React from 'react';

export interface EnterNavigationOptions {
  /** Explicit override indicating a modal/popover/dropdown is open */
  hasOpenOverlay?: boolean;
  /** Called if Enter reaches the last focusable field before any submit button */
  onReachEnd?: () => void;
}

const SKIP_INPUT_TYPES = new Set(['hidden', 'file', 'reset']);

/**
 * Pure predicate deciding whether a DOM-like element can receive Enter-focus advance.
 * Exported for deterministic unit tests as well as runtime navigation.
 */
export function isEligibleEnterControl(el: {
  tagName?: string;
  type?: string;
  disabled?: boolean;
  readOnly?: boolean;
  hidden?: boolean;
  tabIndex?: number;
  getAttribute?: (name: string) => string | null;
  style?: { display?: string; visibility?: string };
  closest?: (selector: string) => unknown;
  offsetParent?: unknown;
  getClientRects?: () => { length: number };
}): boolean {
  if (!el || el.disabled) return false;
  if (typeof el.tabIndex === 'number' && el.tabIndex < 0) return false;
  if (el.hidden) return false;

  const tag = String(el.tagName || '').toUpperCase();
  const type = String(el.type || '').toLowerCase();

  if (tag === 'INPUT' && SKIP_INPUT_TYPES.has(type)) return false;
  if ((tag === 'INPUT' || tag === 'TEXTAREA') && el.readOnly) {
    if (el.getAttribute?.('data-enter-allow-readonly') !== 'true') return false;
  }

  if (el.getAttribute?.('aria-disabled') === 'true') return false;
  if (el.getAttribute?.('data-enter-skip') === 'true') return false;
  if (el.style?.display === 'none' || el.style?.visibility === 'hidden') return false;

  if (el.closest && el.closest('[hidden], [aria-hidden="true"], [data-enter-skip-group="true"]')) {
    return false;
  }

  // In real browsers, skip display:none ancestors cleanly when layout engine is present
  if (typeof el.getClientRects === 'function' && el.offsetParent === null) {
    // Allow position:fixed controls (like Bottom Action Bar buttons!) that still have rects
    const rects = el.getClientRects();
    if (!rects || rects.length === 0) return false;
  }

  return true;
}

/**
 * Pure index resolver given ordered focusable controls and the current active element.
 */
export function findNextEnterTarget<T>(controls: T[], current: T | null): T | null {
  if (!controls || controls.length === 0) return null;
  if (!current) return controls[0] ?? null;
  const idx = controls.indexOf(current);
  if (idx === -1) return controls[0] ?? null;
  if (idx + 1 < controls.length) return controls[idx + 1] ?? null;
  return null;
}

/**
 * Returns true if any modal/dialog/listbox/dropdown popup is currently open on screen
 * or on the active control, meaning Enter must select/confirm instead of advancing focus.
 */
export function hasActiveNavigationOverlay(
  target: HTMLElement | null,
  container?: HTMLElement | null,
  explicitOpen?: boolean
): boolean {
  if (explicitOpen) return true;
  if (target) {
    if (target.getAttribute('aria-expanded') === 'true') return true;
    if (target.closest('[role="listbox"], [role="menu"], [data-enter-dropdown-open="true"]')) {
      return true;
    }
  }
  if (typeof document === 'undefined') return false;
  const openNodes = document.querySelectorAll(
    '[role="dialog"], [role="listbox"], [role="menu"], [data-enter-dropdown-open="true"]'
  );
  for (const node of Array.from(openNodes)) {
    if (container && node === container) continue;
    // Ignore hidden closed dialogs
    const htmlNode = node as HTMLElement;
    if (htmlNode.hidden || htmlNode.style?.display === 'none') continue;
    if (typeof htmlNode.getClientRects === 'function' && htmlNode.getClientRects().length === 0) continue;
    return true;
  }
  return false;
}

/**
 * Shared Keyboard Enter Navigator across MAS forms (Parties, Items, Billing).
 * - Plain Enter advances to the next enabled, visible, editable control in DOM order.
 * - Textarea: Shift+Enter inserts newline; plain Enter moves to next field.
 * - Immediately yields on submit buttons, links, data-enter-ignore, or open modals/dropdowns.
 */
export function handleFormEnterKey(
  e: React.KeyboardEvent<HTMLElement>,
  containerEl?: HTMLElement | null,
  options?: EnterNavigationOptions
): void {
  if (e.key !== 'Enter') return;
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  const nativeEvt = e.nativeEvent as KeyboardEvent | undefined;
  if (nativeEvt?.isComposing) return;

  const target = e.target as HTMLElement | null;
  if (!target) return;

  const tag = target.tagName.toUpperCase();
  if (target.getAttribute('data-enter-ignore') === 'true' || target.closest('[data-enter-ignore="true"]')) {
    return;
  }

  // Let native submit/action buttons & links execute normally on Enter
  if (tag === 'A' || tag === 'BUTTON') {
    return;
  }
  if (tag === 'INPUT') {
    const inputType = String((target as HTMLInputElement).type || '').toLowerCase();
    if (inputType === 'submit' || inputType === 'button') return;
  }

  // Textarea: Shift+Enter inserts newline; plain Enter moves forward
  if (tag === 'TEXTAREA' && e.shiftKey) {
    return;
  }

  const root = containerEl || (e.currentTarget as HTMLElement | null);
  if (!root) return;

  if (hasActiveNavigationOverlay(target, root, options?.hasOpenOverlay)) {
    return;
  }

  const rawControls = Array.from(
    root.querySelectorAll<HTMLElement>(
      'input, select, textarea, button:not([tabindex="-1"])'
    )
  );
  const eligible = rawControls.filter((el) => isEligibleEnterControl(el));
  const next = findNextEnterTarget(eligible, target);

  e.preventDefault();
  if (next) {
    next.focus();
    if (
      next instanceof HTMLInputElement &&
      typeof next.select === 'function' &&
      next.type !== 'checkbox' &&
      next.type !== 'radio' &&
      next.type !== 'date'
    ) {
      next.select();
    }
  } else if (options?.onReachEnd) {
    options.onReachEnd();
  }
}
