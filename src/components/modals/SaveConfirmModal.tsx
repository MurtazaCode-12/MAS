'use client';

import React, { useEffect, useRef } from 'react';
import { CheckCircle2, X } from 'lucide-react';
import { formatINR } from '@/lib/money';

interface SaveConfirmModalProps {
  invoiceNumber: string;
  invoiceType: 'KACCHA_ESTIMATE' | 'PAKKA_GST';
  customerName: string;
  totalPaise: number;
  itemCount: number;
  onConfirm: () => void;
  onCancel: () => void;
}

export default function SaveConfirmModal({
  invoiceNumber,
  invoiceType,
  customerName,
  totalPaise,
  itemCount,
  onConfirm,
  onCancel,
}: SaveConfirmModalProps) {
  const yesButtonRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    yesButtonRef.current?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() === 'y' || e.key === 'Enter') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        onConfirm();
      } else if (e.key.toLowerCase() === 'n' || e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        e.stopImmediatePropagation?.();
        onCancel();
      }
    };

    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [onConfirm, onCancel]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 animate-in fade-in duration-100 select-none">
      <div className="bg-white rounded-xl shadow-2xl border-2 border-blue-600 max-w-sm w-full overflow-hidden animate-in zoom-in-95 duration-100 p-5 text-center">
        <div className="w-12 h-12 bg-blue-100 text-blue-600 rounded-full flex items-center justify-center mx-auto mb-3">
          <CheckCircle2 className="w-6 h-6" />
        </div>

        <h3 className="font-extrabold text-base text-slate-900">
          Save & Print {invoiceType === 'PAKKA_GST' ? 'Tax Invoice' : 'Estimate Memo'}?
        </h3>
        
        <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5 my-3 text-xs text-left space-y-1">
          <div className="flex justify-between">
            <span className="text-slate-500">Doc No:</span>
            <span className="font-mono font-bold text-slate-900">{invoiceNumber}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-500">Customer:</span>
            <span className="font-semibold text-slate-800 truncate max-w-[180px]">{customerName}</span>
          </div>
          <div className="flex justify-between">
            <span className="text-slate-500">Items:</span>
            <span className="font-mono text-slate-800">{itemCount} items</span>
          </div>
          <div className="flex justify-between border-t border-slate-200 pt-1 text-sm font-bold">
            <span className="text-slate-700">Total:</span>
            <span className="font-mono text-emerald-700">{formatINR(totalPaise)}</span>
          </div>
        </div>

        <p className="text-xs font-semibold text-slate-600 mb-4">
          Press <kbd className="bg-slate-100 border border-slate-300 font-mono px-1.5 py-0.5 rounded text-blue-700 font-bold">Y</kbd> or <kbd className="bg-slate-100 border border-slate-300 font-mono px-1.5 py-0.5 rounded text-blue-700 font-bold">Enter</kbd> to Save • <kbd className="bg-slate-100 border border-slate-300 font-mono px-1.5 py-0.5 rounded text-slate-600">N</kbd> or <kbd className="bg-slate-100 border border-slate-300 font-mono px-1.5 py-0.5 rounded text-slate-600">Esc</kbd> to Cancel
        </p>

        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            onClick={onCancel}
            className="w-full py-2 border border-slate-300 text-slate-700 hover:bg-slate-100 rounded-lg font-bold text-xs cursor-pointer"
          >
            No (N / Esc)
          </button>
          <button
            ref={yesButtonRef}
            type="button"
            onClick={onConfirm}
            className="w-full py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-lg font-bold text-xs shadow-flat cursor-pointer focus:ring-2 focus:ring-blue-400"
          >
            Yes, Save (Y)
          </button>
        </div>
      </div>
    </div>
  );
}
