'use client';

import React, { useEffect, useRef, useState } from 'react';
import { Calendar } from 'lucide-react';
import { formatDateDDMMYY, parseDDMMYYToISO } from '@/lib/date-format';

export interface DateInputDDMMYYProps {
  value: string;
  onChange: (isoDate: string) => void;
  className?: string;
  inputRef?: React.Ref<HTMLInputElement>;
  id?: string;
  name?: string;
  disabled?: boolean;
  min?: string;
  max?: string;
  placeholder?: string;
  onKeyDown?: React.KeyboardEventHandler<HTMLInputElement>;
  'aria-label'?: string;
}

export default function DateInputDDMMYY({
  value,
  onChange,
  className = '',
  inputRef,
  id,
  name,
  disabled = false,
  min,
  max,
  placeholder = 'DD/MM/YY',
  onKeyDown,
  'aria-label': ariaLabel,
}: DateInputDDMMYYProps) {
  const [text, setText] = useState<string>(() => formatDateDDMMYY(value));
  const nativePickerRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    setText(formatDateDDMMYY(value));
  }, [value]);

  const commitText = () => {
    const trimmed = text.trim();
    if (!trimmed) {
      if (value) onChange('');
      return;
    }
    const iso = parseDDMMYYToISO(trimmed);
    if (iso) {
      setText(formatDateDDMMYY(iso));
      if (iso !== value) onChange(iso);
    } else {
      setText(formatDateDDMMYY(value));
    }
  };

  return (
    <div className={`relative inline-flex items-center ${className}`}>
      <input
        ref={inputRef}
        id={id}
        name={name}
        type="text"
        inputMode="numeric"
        disabled={disabled}
        value={text}
        placeholder={placeholder}
        aria-label={ariaLabel || 'Date (DD/MM/YY)'}
        onChange={(e) => {
          const next = e.target.value;
          setText(next);
          if (/^\d{2}[\/\-]\d{2}[\/\-]\d{2}$/.test(next.trim())) {
            const iso = parseDDMMYYToISO(next.trim());
            if (iso && iso !== value) onChange(iso);
          }
        }}
        onBlur={commitText}
        onKeyDown={(e) => {
          if (e.key === 'Enter') {
            commitText();
          }
          onKeyDown?.(e);
        }}
        className="w-full h-full bg-transparent pr-7 pl-2.5 text-[15px] font-semibold font-mono tabular-nums text-slate-900 focus:outline-none"
      />
      <button
        type="button"
        tabIndex={-1}
        data-enter-skip="true"
        disabled={disabled}
        onClick={() => {
          const picker = nativePickerRef.current;
          if (!picker) return;
          if (typeof picker.showPicker === 'function') {
            try {
              picker.showPicker();
              return;
            } catch {
              // Fallback to click/focus
            }
          }
          picker.focus();
          picker.click();
        }}
        className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-500 hover:text-slate-800 p-0.5 cursor-pointer disabled:opacity-40"
        title="Open calendar picker"
      >
        <Calendar className="w-4 h-4" />
      </button>
      <input
        ref={nativePickerRef}
        type="date"
        tabIndex={-1}
        data-enter-skip="true"
        disabled={disabled}
        value={/^\d{4}-\d{2}-\d{2}$/.test(value) ? value : ''}
        min={min}
        max={max}
        onChange={(e) => {
          const nextIso = e.target.value;
          if (nextIso) {
            setText(formatDateDDMMYY(nextIso));
            onChange(nextIso);
          }
        }}
        className="sr-only"
        aria-hidden="true"
      />
    </div>
  );
}
