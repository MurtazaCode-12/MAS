'use client';

import React, {
  useState,
  useEffect,
  useRef,
  useMemo,
  useCallback,
} from 'react';
import { createPortal } from 'react-dom';
import { ChevronDown } from 'lucide-react';
import { focusNextEnterField, focusPrevEnterField } from '@/lib/enter-navigation';
import {
  AutoCompleteOption,
  filterAndRankAutoCompleteOptions,
  findOptionByValue,
  resolveDisplayTextForValue,
  resolveAutoCompleteEnterAction,
  resolveAutoCompleteBlur,
} from '@/lib/autocomplete-logic';

export type { AutoCompleteOption };

export interface AutoCompleteInputProps {
  value: string;
  onChange: (value: string, option?: AutoCompleteOption) => void;
  options: AutoCompleteOption[];
  placeholder?: string;
  allowCustom?: boolean;
  disabled?: boolean;
  required?: boolean;
  openOnFocus?: boolean;
  maxVisible?: number;
  inputRef?: React.Ref<HTMLInputElement>;
  onSelectAndAdvance?: (selectedValue: string, option?: AutoCompleteOption) => void;
  onEmptyEnter?: () => void;
  onShiftEnter?: () => void;
  onEmptyBackspace?: () => void;
  'data-enter-field'?: string | boolean;
  'data-enter-cell'?: string | boolean;
  'data-enter-skip'?: string | boolean;
  'data-bill-summary'?: string;
  id?: string;
  ariaLabel?: string;
  title?: string;
  minDropdownWidth?: number;
  className?: string;
  containerClassName?: string;
  hideChevron?: boolean;
}

interface FloatingPosition {
  top?: number;
  bottom?: number;
  left: number;
  width: number;
  maxHeight: number;
}

function assignRef<T>(ref: React.Ref<T> | undefined, node: T | null) {
  if (!ref) return;
  if (typeof ref === 'function') {
    ref(node);
  } else {
    (ref as React.MutableRefObject<T | null>).current = node;
  }
}

export default function AutoCompleteInput({
  value,
  onChange,
  options,
  placeholder = 'Type to search...',
  allowCustom = false,
  disabled = false,
  required = false,
  openOnFocus = true,
  maxVisible = 40,
  inputRef,
  onSelectAndAdvance,
  onEmptyEnter,
  onShiftEnter,
  onEmptyBackspace,
  'data-enter-field': dataEnterField = 'true',
  'data-enter-cell': dataEnterCell,
  'data-enter-skip': dataEnterSkip,
  'data-bill-summary': dataBillSummary,
  id,
  ariaLabel,
  title,
  minDropdownWidth,
  className = '',
  containerClassName = '',
  hideChevron = false,
}: AutoCompleteInputProps) {
  const localInputRef = useRef<HTMLInputElement | null>(null);
  const optionRefs = useRef<Array<HTMLDivElement | null>>([]);

  const [isOpen, setIsOpen] = useState(false);
  const [isFocused, setIsFocused] = useState(false);
  const [hasTypedSinceFocus, setHasTypedSinceFocus] = useState(false);
  const [userNavigatedList, setUserNavigatedList] = useState(false);
  const [highlightedIndex, setHighlightedIndex] = useState(0);
  const [floatingPos, setFloatingPos] = useState<FloatingPosition | null>(null);

  const [inputText, setInputText] = useState(() =>
    resolveDisplayTextForValue(value, options, allowCustom)
  );
  const prevExternalValueRef = useRef<string>(value);

  const setMergedRef = useCallback(
    (node: HTMLInputElement | null) => {
      localInputRef.current = node;
      assignRef(inputRef, node);
    },
    [inputRef]
  );

  // Sync displayed label strictly when external value changes (GSTIN auto-fill / form clear) or async options resolve while blurred.
  useEffect(() => {
    const resolvedLabel = resolveDisplayTextForValue(value, options, allowCustom);
    if (value !== prevExternalValueRef.current) {
      prevExternalValueRef.current = value;
      setInputText(resolvedLabel);
      setHasTypedSinceFocus(false);
      setUserNavigatedList(false);
      return;
    }
    if (!isFocused && resolvedLabel !== inputText) {
      setInputText(resolvedLabel);
    }
  }, [value, options, allowCustom, isFocused, inputText]);

  const filterQuery = hasTypedSinceFocus ? inputText : '';
  const visibleOptions = useMemo(
    () => filterAndRankAutoCompleteOptions(options, filterQuery, maxVisible),
    [options, filterQuery, maxVisible]
  );

  // Reset highlighted index to top match whenever query changes
  useEffect(() => {
    if (!hasTypedSinceFocus) {
      const currentIdx = visibleOptions.findIndex(
        (o) => o.value === value || (value && o.value.toLowerCase() === value.toLowerCase())
      );
      setHighlightedIndex(currentIdx >= 0 ? currentIdx : 0);
    } else {
      setHighlightedIndex(0);
    }
  }, [filterQuery, visibleOptions, hasTypedSinceFocus, value]);

  // Keep active highlighted row scrolled cleanly into view
  useEffect(() => {
    if (!isOpen) return;
    const activeEl = optionRefs.current[highlightedIndex];
    if (activeEl && typeof activeEl.scrollIntoView === 'function') {
      activeEl.scrollIntoView({ block: 'nearest' });
    }
  }, [isOpen, highlightedIndex, visibleOptions.length]);

  const updateFloatingPosition = useCallback(() => {
    const el = localInputRef.current;
    if (!el || typeof window === 'undefined') return;
    const rect = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    const menuWidth = Math.max(rect.width, minDropdownWidth || 0);
    const clampedLeft = Math.max(8, Math.min(rect.left, window.innerWidth - menuWidth - 8));

    if (spaceBelow < 210 && spaceAbove > spaceBelow) {
      setFloatingPos({
        bottom: window.innerHeight - rect.top + 4,
        left: clampedLeft,
        width: menuWidth,
        maxHeight: Math.min(260, Math.max(120, spaceAbove - 12)),
      });
    } else {
      setFloatingPos({
        top: rect.bottom + 4,
        left: clampedLeft,
        width: menuWidth,
        maxHeight: Math.min(260, Math.max(120, spaceBelow - 12)),
      });
    }
  }, [minDropdownWidth]);

  useEffect(() => {
    if (!isOpen) {
      setFloatingPos(null);
      return;
    }
    updateFloatingPosition();
    window.addEventListener('scroll', updateFloatingPosition, true);
    window.addEventListener('resize', updateFloatingPosition);
    return () => {
      window.removeEventListener('scroll', updateFloatingPosition, true);
      window.removeEventListener('resize', updateFloatingPosition);
    };
  }, [isOpen, updateFloatingPosition, visibleOptions.length]);

  const advanceFocusFallback = useCallback(() => {
    const el = localInputRef.current;
    if (!el) return;
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        focusNextEnterField(el);
      });
    } else {
      focusNextEnterField(el);
    }
  }, []);

  const stepBackwardFallback = useCallback(() => {
    const el = localInputRef.current;
    if (!el) return;
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        focusPrevEnterField(el);
      });
    } else {
      focusPrevEnterField(el);
    }
  }, []);

  const commitAndAdvance = useCallback(
    (committedVal: string, opt?: AutoCompleteOption) => {
      const nextLabel = opt ? opt.label : allowCustom ? committedVal : '';
      prevExternalValueRef.current = committedVal;
      setInputText(nextLabel);
      setHasTypedSinceFocus(false);
      setUserNavigatedList(false);
      setIsOpen(false);
      onChange(committedVal, opt);
      if (onSelectAndAdvance) {
        onSelectAndAdvance(committedVal, opt);
      } else {
        advanceFocusFallback();
      }
    },
    [allowCustom, onChange, onSelectAndAdvance, advanceFocusFallback]
  );

  const handleFocus = (e: React.FocusEvent<HTMLInputElement>) => {
    if (disabled) return;
    setIsFocused(true);
    setHasTypedSinceFocus(false);
    setUserNavigatedList(false);
    try {
      e.currentTarget.select();
    } catch {
      // Ignore selection error
    }
    if (openOnFocus) {
      setIsOpen(true);
    }
  };

  const handleBlur = () => {
    setIsFocused(false);
    setIsOpen(false);
    setHasTypedSinceFocus(false);
    setUserNavigatedList(false);

    const resolved = resolveAutoCompleteBlur({
      inputText,
      value,
      options,
      allowCustom,
    });
    setInputText(resolved.nextText);
    if (resolved.shouldEmitChange) {
      prevExternalValueRef.current = resolved.emittedValue;
      onChange(resolved.emittedValue, resolved.option);
    }
  };

  const handleInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const nextText = e.target.value;
    setInputText(nextText);
    setHasTypedSinceFocus(true);
    setUserNavigatedList(false);
    setHighlightedIndex(0);
    setIsOpen(true);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (disabled) return;

    if (e.key === 'ArrowDown') {
      e.preventDefault();
      e.stopPropagation();
      if (!isOpen) {
        setIsOpen(true);
        return;
      }
      if (visibleOptions.length > 0) {
        setUserNavigatedList(true);
        setHighlightedIndex((prev) => (prev + 1) % visibleOptions.length);
      }
      return;
    }

    if (e.key === 'ArrowUp') {
      e.preventDefault();
      e.stopPropagation();
      if (!isOpen) {
        setIsOpen(true);
        if (visibleOptions.length > 0) {
          setUserNavigatedList(true);
          setHighlightedIndex(visibleOptions.length - 1);
        }
        return;
      }
      if (visibleOptions.length > 0) {
        setUserNavigatedList(true);
        setHighlightedIndex((prev) => (prev - 1 + visibleOptions.length) % visibleOptions.length);
      }
      return;
    }

    if (e.key === 'Escape') {
      if (isOpen) {
        e.preventDefault();
        e.stopPropagation();
        e.nativeEvent?.stopImmediatePropagation?.();
        setIsOpen(false);
        setHasTypedSinceFocus(false);
        setUserNavigatedList(false);
        if (!allowCustom) {
          setInputText(resolveDisplayTextForValue(value, options, false));
        }
      }
      return;
    }

    if (e.key === 'Backspace' && inputText === '' && onEmptyBackspace) {
      e.preventDefault();
      e.stopPropagation();
      setIsOpen(false);
      onEmptyBackspace();
      return;
    }

    if (e.key === 'Tab') {
      if (isOpen) {
        setIsOpen(false);
      }
      return;
    }

    if (e.key === 'Enter') {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      e.stopPropagation();

      if (e.shiftKey) {
        setIsOpen(false);
        setHasTypedSinceFocus(false);
        setUserNavigatedList(false);
        if (!allowCustom) {
          setInputText(resolveDisplayTextForValue(value, options, false));
        }
        if (onShiftEnter) {
          onShiftEnter();
        } else {
          stepBackwardFallback();
        }
        return;
      }

      const decision = resolveAutoCompleteEnterAction({
        inputText,
        value,
        options,
        visibleOptions,
        highlightedIndex,
        isOpen,
        hasTypedSinceFocus,
        userNavigatedList,
        allowCustom,
        hasOnEmptyEnter: Boolean(onEmptyEnter),
      });

      if (decision.kind === 'EMPTY_ENTER') {
        setIsOpen(false);
        onEmptyEnter?.();
        return;
      }

      if (decision.kind === 'ADVANCE_EMPTY') {
        const prevOpt = findOptionByValue(options, value);
        prevExternalValueRef.current = '';
        setInputText('');
        setHasTypedSinceFocus(false);
        setUserNavigatedList(false);
        setIsOpen(false);
        if (value !== '') {
          onChange('', undefined);
        }
        if (onSelectAndAdvance) {
          onSelectAndAdvance('', prevOpt ? undefined : decision.option);
        } else {
          advanceFocusFallback();
        }
        return;
      }

      if (decision.kind === 'COMMIT_AND_ADVANCE') {
        commitAndAdvance(decision.committedValue, decision.option);
        return;
      }

      // NO_MATCH_KEEP_OPEN
      setIsOpen(true);
    }
  };

  const portalMenu =
    isOpen && floatingPos && typeof document !== 'undefined'
      ? createPortal(
          <div
            data-enter-dropdown-open="true"
            data-dropdown-open="true"
            role="listbox"
            style={{
              position: 'fixed',
              top: floatingPos.top,
              bottom: floatingPos.bottom,
              left: floatingPos.left,
              width: floatingPos.width,
              maxHeight: floatingPos.maxHeight,
              zIndex: 9999,
            }}
            className="bg-white border border-[#CBD5E1] rounded-[6px] shadow-xl overflow-y-auto py-1 text-left"
          >
            {visibleOptions.length === 0 ? (
              allowCustom && inputText.trim() ? (
                <div
                  role="option"
                  aria-selected={true}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    commitAndAdvance(inputText.trim(), undefined);
                  }}
                  className="px-3 py-2 text-xs font-semibold text-[#2563EB] bg-[#EFF6FF] cursor-pointer flex items-center justify-between gap-2"
                >
                  <span>Use custom &ldquo;{inputText.trim()}&rdquo;</span>
                  <span className="text-[10px] font-mono text-[#475569]">Enter</span>
                </div>
              ) : (
                <div className="px-3 py-2 text-xs text-[#64748B]">No matching options</div>
              )
            ) : (
              visibleOptions.map((opt, idx) => {
                const isActive = idx === highlightedIndex;
                return (
                  <div
                    key={`${opt.value}-${idx}`}
                    ref={(el) => {
                      optionRefs.current[idx] = el;
                    }}
                    role="option"
                    aria-selected={isActive}
                    onMouseEnter={() => setHighlightedIndex(idx)}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      commitAndAdvance(opt.value, opt);
                    }}
                    className={`px-3 py-1.5 cursor-pointer flex items-center justify-between gap-2 transition-colors ${
                      isActive
                        ? 'bg-[#2563EB] text-white'
                        : 'text-[#0F172A] hover:bg-[#F1F5F9]'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="text-[13px] font-semibold truncate">{opt.label}</div>
                      {opt.sublabel && (
                        <div
                          className={`text-[11px] truncate ${
                            isActive ? 'text-blue-100' : 'text-[#64748B]'
                          }`}
                        >
                          {opt.sublabel}
                        </div>
                      )}
                    </div>
                  </div>
                );
              })
            )}
          </div>,
          document.body
        )
      : null;

  return (
    <div className={`relative w-full min-w-0 ${containerClassName}`}>
      <input
        id={id}
        ref={setMergedRef}
        type="text"
        value={inputText}
        disabled={disabled}
        required={required}
        placeholder={placeholder}
        title={title}
        aria-label={ariaLabel}
        data-enter-field={String(dataEnterField)}
        data-enter-cell={dataEnterCell !== undefined ? String(dataEnterCell) : undefined}
        data-enter-skip={dataEnterSkip !== undefined ? String(dataEnterSkip) : undefined}
        data-dropdown-open={isOpen ? 'true' : 'false'}
        data-bill-summary={dataBillSummary}
        autoComplete="off"
        onFocus={handleFocus}
        onBlur={handleBlur}
        onClick={() => {
          if (!disabled && !isOpen) setIsOpen(true);
        }}
        onChange={handleInputChange}
        onKeyDown={handleKeyDown}
        className={`w-full ${hideChevron ? '' : 'pr-7'} ${className}`}
      />
      {!hideChevron && !disabled && (
        <button
          type="button"
          tabIndex={-1}
          data-enter-skip="true"
          onMouseDown={(e) => {
            e.preventDefault();
            e.stopPropagation();
            if (isOpen) {
              setIsOpen(false);
            } else {
              localInputRef.current?.focus();
              setIsOpen(true);
            }
          }}
          className="absolute right-1.5 top-1/2 -translate-y-1/2 text-[#64748B] hover:text-[#0F172A] p-0.5 cursor-pointer"
          aria-label="Toggle options"
        >
          <ChevronDown className={`w-3.5 h-3.5 transition-transform ${isOpen ? 'rotate-180' : ''}`} />
        </button>
      )}
      {portalMenu}
    </div>
  );
}
