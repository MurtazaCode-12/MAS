'use client';

import React, { useEffect, useRef } from 'react';
import { AlertTriangle } from 'lucide-react';

interface DiscardConfirmModalProps {
  onConfirmDiscard: () => void;
  onCancel: () => void;
}

export default function DiscardConfirmModal({
  onConfirmDiscard,
  onCancel,
}: DiscardConfirmModalProps) {
  const discardButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    discardButtonRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'y' || e.key === 'Enter') {
        e.preventDefault();
        onConfirmDiscard();
      } else if (e.key.toLowerCase() === 'n' || e.key === 'Escape') {
        e.preventDefault();
        onCancel();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onConfirmDiscard, onCancel]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 animate-in fade-in duration-100 select-none">
      <div className="bg-white rounded-xl shadow-2xl border-2 border-red-500 max-w-sm w-full overflow-hidden animate-in zoom-in-95 duration-100 p-5 text-center">
        <div className="w-12 h-12 bg-red-100 text-red-600 rounded-full flex items-center justify-center mx-auto mb-3">
          <AlertTriangle className="w-6 h-6" />
        </div>

        <h3 className="font-extrabold text-base text-slate-900">
          Discard In-Progress Bill?
        </h3>
        
        <p className="text-xs text-slate-600 my-2">
          You have unsaved line items. Are you sure you want to discard this bill and reset the counter?
        </p>

        <p className="text-xs font-semibold text-slate-600 mb-4">
          Press <kbd className="bg-slate-100 border border-slate-300 font-mono px-1.5 py-0.5 rounded text-red-700 font-bold">Y</kbd> or <kbd className="bg-slate-100 border border-slate-300 font-mono px-1.5 py-0.5 rounded text-red-700 font-bold">Enter</kbd> to Discard • <kbd className="bg-slate-100 border border-slate-300 font-mono px-1.5 py-0.5 rounded text-slate-600">N</kbd> or <kbd className="bg-slate-100 border border-slate-300 font-mono px-1.5 py-0.5 rounded text-slate-600">Esc</kbd> to Keep
        </p>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="w-full py-2 border border-slate-300 text-slate-700 hover:bg-slate-100 rounded-lg font-bold text-xs cursor-pointer"
          >
            Keep Bill (N)
          </button>
          <button
            ref={discardButtonRef}
            type="button"
            onClick={onConfirmDiscard}
            className="w-full py-2 bg-red-600 hover:bg-red-700 text-white rounded-lg font-bold text-xs shadow-flat cursor-pointer focus:ring-2 focus:ring-red-400"
          >
            Discard (Y)
          </button>
        </div>
      </div>
    </div>
  );
}
