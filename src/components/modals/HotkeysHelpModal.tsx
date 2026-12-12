'use client';

import React, { useEffect } from 'react';
import { X, Keyboard } from 'lucide-react';

interface HotkeysHelpModalProps {
  onClose: () => void;
}

export default function HotkeysHelpModal({ onClose }: HotkeysHelpModalProps) {
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  const shortcuts = [
    { key: 'Enter', description: 'Advance to next field / Smart Empty-Row Save' },
    { key: 'Shift+Enter / Backspace', description: 'Step focus back to previous field' },
    { key: 'Ctrl+A / Ctrl+S', description: 'Instant Save & Finalize Bill' },
    { key: 'Ctrl+P', description: 'Instant Print (A4 / Thermal based on layout)' },
    { key: 'Ctrl+K', description: 'Universal Command Bar (Ledgers, Items, Docs)' },
    { key: 'F2', description: 'Focus Bill Date input' },
    { key: 'F3', description: 'Toggle Logistics, Transporter & Extra Charges' },
    { key: 'F4', description: 'Open Customer / Party Search' },
    { key: 'F5', description: 'Load Unfulfilled Sales Order into Bill' },
    { key: 'F6', description: 'Focus Bill-Level Trade Discount' },
    { key: 'F7', description: 'Cycle Item UOM: Box -> Set -> Piece' },
    { key: 'F8', description: 'Switch to Tax Invoice' },
    { key: 'Shift+F8', description: 'Switch to Estimate Memo' },
    { key: 'Alt+V', description: 'Toggle Customer Selector List / Tiles View' },
    { key: 'Alt+C', description: 'Quick-Create Customer or Product on the fly' },
    { key: 'Alt+2', description: 'One-Key Bill Duplication (Clone recent bill)' },
    { key: 'Esc', description: 'Close active modal / Discard in-progress bill' },
  ];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 animate-in fade-in duration-100">
      <div className="bg-white rounded-xl shadow-2xl border border-slate-300 w-full max-w-xl overflow-hidden animate-in zoom-in-95 duration-100">
        <div className="bg-slate-900 text-white px-5 py-3.5 flex items-center justify-between">
          <div className="flex items-center space-x-2">
            <Keyboard className="w-5 h-5 text-blue-400" />
            <span className="font-bold text-sm">Keyboard Navigation Shortcuts (100% Mouse-Free)</span>
          </div>
          <button
            onClick={onClose}
            className="text-slate-400 hover:text-white transition-colors cursor-pointer"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="p-4 bg-slate-50 text-xs max-h-[70vh] overflow-y-auto">
          <div className="grid grid-cols-1 gap-1.5">
            {shortcuts.map((sc) => (
              <div
                key={sc.key}
                className="flex items-center justify-between bg-white px-3 py-2 rounded-lg border border-slate-200 shadow-sm"
              >
                <kbd className="bg-slate-100 text-blue-700 border border-slate-300 px-2.5 py-0.5 rounded font-mono font-bold text-xs shadow-inner min-w-28 text-center">
                  {sc.key}
                </kbd>
                <span className="text-slate-700 font-semibold text-right">{sc.description}</span>
              </div>
            ))}
          </div>

          <div className="mt-3 p-3 bg-blue-50 border border-blue-200 rounded-lg text-blue-900 text-[11px] leading-relaxed">
            <p className="font-bold mb-0.5 text-blue-800">Tally-Style Enter-First Billing Tip:</p>
            <p>
              Type customer name &rarr; Press <kbd className="font-bold bg-white px-1 border rounded">Enter</kbd> to Date &rarr;
              Press <kbd className="font-bold bg-white px-1 border rounded">Enter</kbd> to Item &rarr;
              Press <kbd className="font-bold bg-white px-1 border rounded">Enter</kbd> to Qty &rarr;
              Press <kbd className="font-bold bg-white px-1 border rounded">Enter</kbd> to add. When done, press <kbd className="font-bold bg-white px-1 border rounded">Enter</kbd> on empty item line to instantly trigger Save Bill!
            </p>
          </div>
        </div>

        <div className="bg-slate-100 px-5 py-2.5 border-t border-slate-200 flex justify-end">
          <button
            onClick={onClose}
            className="bg-slate-800 hover:bg-slate-900 text-white text-xs px-4 py-1.5 rounded-lg font-bold cursor-pointer"
          >
            Close (Esc)
          </button>
        </div>
      </div>
    </div>
  );
}
