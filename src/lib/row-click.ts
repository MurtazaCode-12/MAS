import type React from 'react';

/**
 * Shared guard for full-row click-to-open tables.
 * Ignores clicks originating inside interactive controls or active text selections.
 */
export function shouldIgnoreRowClick(
  e: React.MouseEvent<HTMLElement>
): boolean {
  if (typeof window !== 'undefined') {
    const sel = window.getSelection()?.toString().trim();
    if (sel && sel.length > 0) return true;
  }
  const target = e.target as HTMLElement | null;
  if (!target) return false;
  if (
    target.closest(
      'input, textarea, select, button, a, label, [role="checkbox"], [role="switch"], [data-row-click-ignore="true"]'
    )
  ) {
    return true;
  }
  return false;
}
