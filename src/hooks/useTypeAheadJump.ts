'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type React from 'react';

export interface TypeAheadMatchOptions<T> {
  items: readonly T[];
  query: string;
  currentIndex: number;
  getPrimaryLabel: (item: T) => string;
  getSecondaryText?: (item: T) => string;
}

/**
 * Normalizes text for case-insensitive, whitespace-collapsed type-ahead matching.
 */
function normalizeTypeAheadText(value: string): string {
  return String(value || '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Pure type-ahead matcher for ERP lists:
 * 1. Prefix match on primary label across the full list (starts from 0).
 * 2. Multi-token / substring match across primary label + secondary text.
 * 3. Repeated single-letter cycling (e.g. "bb" -> next item starting with "b" after currentIndex, wrapping to 0).
 */
export function findTypeAheadMatchIndex<T>({
  items,
  query,
  currentIndex,
  getPrimaryLabel,
  getSecondaryText,
}: TypeAheadMatchOptions<T>): number {
  const len = items.length;
  if (len === 0) return -1;

  const normalizedQuery = normalizeTypeAheadText(query);
  if (!normalizedQuery) return -1;

  // Priority 1: Case-insensitive prefix match on primary label
  for (let i = 0; i < len; i++) {
    const primary = normalizeTypeAheadText(getPrimaryLabel(items[i]));
    if (primary.startsWith(normalizedQuery)) {
      return i;
    }
  }

  // Priority 2: Multi-token / substring match across primary + secondary fields
  const tokens = normalizedQuery.split(' ').filter(Boolean);
  for (let i = 0; i < len; i++) {
    const primary = normalizeTypeAheadText(getPrimaryLabel(items[i]));
    const secondary = getSecondaryText
      ? normalizeTypeAheadText(getSecondaryText(items[i]))
      : '';
    const haystack = secondary ? `${primary} ${secondary}` : primary;
    if (tokens.every((tok) => haystack.includes(tok))) {
      return i;
    }
  }

  // Priority 3: Repeated-character fallback (e.g. "bb", "bbb")
  if (normalizedQuery.length >= 2) {
    const firstChar = normalizedQuery[0];
    const isRepeatedSingleChar = normalizedQuery
      .split('')
      .every((ch) => ch === firstChar);

    if (isRepeatedSingleChar) {
      const startIdx = Math.max(0, Math.min(len - 1, currentIndex));
      for (let offset = 1; offset <= len; offset++) {
        const candidateIdx = (startIdx + offset) % len;
        const primary = normalizeTypeAheadText(getPrimaryLabel(items[candidateIdx]));
        if (primary.startsWith(firstChar)) {
          return candidateIdx;
        }
      }
    }
  }

  return -1;
}

export function isEditableElementFocused(target?: EventTarget | null): boolean {
  const el = (target as HTMLElement | null) ||
    (typeof document !== 'undefined' ? (document.activeElement as HTMLElement | null) : null);
  if (!el) return false;
  const tag = el.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (el.isContentEditable) return true;
  return false;
}

export function isTypeAheadPrintableKey(key: string, currentBuffer: string): boolean {
  if (key.length !== 1) return false;
  if (key === ' ') {
    // Ignore leading Space so it never scrolls or triggers buttons
    return currentBuffer.length > 0;
  }
  return /^[a-zA-Z0-9/\-"'.+&]$/.test(key);
}

export interface UseTypeAheadJumpOptions<T> {
  items: readonly T[];
  activeIndex: number;
  onJump: (matchedIndex: number, nextBuffer: string) => void;
  getPrimaryLabel: (item: T) => string;
  getSecondaryText?: (item: T) => string;
  timeoutMs?: number;
  enabled?: boolean;
}

export interface UseTypeAheadJumpResult {
  buffer: string;
  clearBuffer: () => void;
  popBufferChar: () => void;
  handleTypeAheadKeyDown: (e: KeyboardEvent | React.KeyboardEvent) => boolean;
}

/**
 * Shared leak-free type-ahead jump hook with 1800ms auto-reset.
 * Always clears pending timers on unmount, reset, blur, Escape, Enter, or disable.
 */
export function useTypeAheadJump<T>({
  items,
  activeIndex,
  onJump,
  getPrimaryLabel,
  getSecondaryText,
  timeoutMs = 1800,
  enabled = true,
}: UseTypeAheadJumpOptions<T>): UseTypeAheadJumpResult {
  const [buffer, setBuffer] = useState('');
  const bufferRef = useRef('');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const clearBuffer = useCallback(() => {
    clearTimer();
    bufferRef.current = '';
    setBuffer('');
  }, [clearTimer]);

  const scheduleReset = useCallback(() => {
    clearTimer();
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      bufferRef.current = '';
      setBuffer('');
    }, timeoutMs);
  }, [clearTimer, timeoutMs]);

  useEffect(() => {
    if (!enabled) {
      clearBuffer();
    }
  }, [enabled, clearBuffer]);

  useEffect(() => {
    return () => {
      clearTimer();
    };
  }, [clearTimer]);

  const popBufferChar = useCallback(() => {
    const next = bufferRef.current.slice(0, -1);
    bufferRef.current = next;
    setBuffer(next);
    if (!next) {
      clearTimer();
      return;
    }
    scheduleReset();
    const idx = findTypeAheadMatchIndex({
      items,
      query: next,
      currentIndex: activeIndex,
      getPrimaryLabel,
      getSecondaryText,
    });
    if (idx >= 0) {
      onJump(idx, next);
    }
  }, [items, activeIndex, getPrimaryLabel, getSecondaryText, onJump, clearTimer, scheduleReset]);

  const handleTypeAheadKeyDown = useCallback(
    (e: KeyboardEvent | React.KeyboardEvent): boolean => {
      if (!enabled) return false;
      if (e.ctrlKey || e.metaKey || e.altKey) return false;
      if (isEditableElementFocused(e.target)) return false;

      if (!isTypeAheadPrintableKey(e.key, bufferRef.current)) {
        return false;
      }

      e.preventDefault();
      e.stopPropagation();

      const nextBuffer = bufferRef.current + e.key;
      bufferRef.current = nextBuffer;
      setBuffer(nextBuffer);
      scheduleReset();

      const matchedIdx = findTypeAheadMatchIndex({
        items,
        query: nextBuffer,
        currentIndex: activeIndex,
        getPrimaryLabel,
        getSecondaryText,
      });

      if (matchedIdx >= 0) {
        onJump(matchedIdx, nextBuffer);
      }

      return true;
    },
    [enabled, items, activeIndex, getPrimaryLabel, getSecondaryText, onJump, scheduleReset]
  );

  return {
    buffer,
    clearBuffer,
    popBufferChar,
    handleTypeAheadKeyDown,
  };
}
