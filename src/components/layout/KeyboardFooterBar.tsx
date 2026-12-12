'use client';

import React from 'react';

const SHORTCUTS = [
  { key: 'Enter', label: 'Select / Next' },
  { key: 'Double-Enter', label: 'Totals' },
  { key: 'F2', label: 'Billing / All Bills' },
  { key: 'F3', label: 'Logistics' },
  { key: 'F4', label: 'Parties' },
  { key: 'F6', label: 'Discount' },
  { key: 'F8 / Shift+F8', label: 'Tax / Memo' },
  { key: 'Ctrl+A', label: 'Save' },
];

export default function KeyboardFooterBar() {
  return (
    <footer
      aria-label="Keyboard Shortcuts Bar"
      className="no-print hidden md:flex w-full min-w-0 box-border bg-[#F8FAFC] text-[#475569] border-t border-[#E2E8F0] px-4 py-1.5 lg:py-0 lg:h-9 text-[11px] font-medium flex-wrap lg:flex-nowrap items-center justify-center lg:justify-between gap-x-3 gap-y-1 shrink-0 select-none overflow-x-auto"
    >
      <div className="flex min-w-0 flex-wrap lg:flex-nowrap items-center gap-x-2.5 gap-y-1">
        {SHORTCUTS.map((s, idx) => (
          <React.Fragment key={s.key}>
            <span className="inline-flex items-center space-x-1">
              <kbd className="bg-white text-[#0F172A] border border-[#E2E8F0] px-1.5 py-0.5 rounded font-mono text-[10px] font-semibold">
                {s.key}
              </kbd>
              <span className="text-[#475569]">{s.label}</span>
            </span>
            {idx < SHORTCUTS.length - 1 && (
              <span className="text-[#CBD5E1] hidden lg:inline" aria-hidden="true">
                &bull;
              </span>
            )}
          </React.Fragment>
        ))}
      </div>
      <span className="text-[10px] text-[#475569] font-mono hidden xl:inline">
        Ctrl+K Search &bull; F1 Shortcuts
      </span>
    </footer>
  );
}
