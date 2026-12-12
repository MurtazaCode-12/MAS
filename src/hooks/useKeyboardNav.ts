'use client';

import { useRef, useCallback } from 'react';

export interface NavFieldConfig {
  key: string;
  ref: React.RefObject<HTMLInputElement | HTMLSelectElement | HTMLButtonElement | HTMLElement>;
  onEnter?: () => boolean | void; // return true to prevent default advance
  onBack?: () => boolean | void;  // return true to prevent default back
  canAdvance?: () => boolean;
}

export function useKeyboardNav(fields: NavFieldConfig[]) {
  const fieldsRef = useRef(fields);
  fieldsRef.current = fields;

  const focusFieldByIndex = useCallback((index: number) => {
    const list = fieldsRef.current;
    if (index >= 0 && index < list.length) {
      const target = list[index]?.ref?.current;
      if (target) {
        target.focus();
        if ('select' in target && typeof (target as HTMLInputElement).select === 'function') {
          (target as HTMLInputElement).select();
        }
        return true;
      }
    }
    return false;
  }, []);

  const focusFieldByKey = useCallback((key: string) => {
    const list = fieldsRef.current;
    const idx = list.findIndex((f) => f.key === key);
    if (idx !== -1) {
      return focusFieldByIndex(idx);
    }
    return false;
  }, [focusFieldByIndex]);

  const advanceFrom = useCallback((currentKey: string) => {
    const list = fieldsRef.current;
    const currentIndex = list.findIndex((f) => f.key === currentKey);
    if (currentIndex === -1) return false;

    // Check if custom onEnter intercepted
    const currentConfig = list[currentIndex];
    if (currentConfig.onEnter) {
      const intercepted = currentConfig.onEnter();
      if (intercepted === true) return true;
    }

    // Advance to next valid element
    for (let next = currentIndex + 1; next < list.length; next++) {
      if (focusFieldByIndex(next)) return true;
    }
    return false;
  }, [focusFieldByIndex]);

  const retreatFrom = useCallback((currentKey: string) => {
    const list = fieldsRef.current;
    const currentIndex = list.findIndex((f) => f.key === currentKey);
    if (currentIndex <= 0) return false;

    // Check if custom onBack intercepted
    const currentConfig = list[currentIndex];
    if (currentConfig.onBack) {
      const intercepted = currentConfig.onBack();
      if (intercepted === true) return true;
    }

    // Retreat to previous valid element
    for (let prev = currentIndex - 1; prev >= 0; prev--) {
      if (focusFieldByIndex(prev)) return true;
    }
    return false;
  }, [focusFieldByIndex]);

  /**
   * Helper keydown handler to attach to inputs
   * Enter -> Advances to next field
   * Shift+Enter -> Retreats to previous field
   * Backspace (when input is completely empty) -> Retreats to previous field
   */
  const handleNavKeyDown = useCallback((
    e: React.KeyboardEvent<HTMLInputElement | HTMLSelectElement | HTMLButtonElement>,
    currentKey: string,
    options?: {
      allowEmptyBackspaceRetreat?: boolean;
      customAdvance?: () => void;
      customRetreat?: () => void;
    }
  ) => {
    if (e.key === 'Enter') {
      // Don't advance if Shift or Ctrl is pressed
      if (e.shiftKey) {
        e.preventDefault();
        if (options?.customRetreat) {
          options.customRetreat();
        } else {
          retreatFrom(currentKey);
        }
        return;
      }

      e.preventDefault();
      if (options?.customAdvance) {
        options.customAdvance();
      } else {
        advanceFrom(currentKey);
      }
    } else if (e.key === 'Backspace' && options?.allowEmptyBackspaceRetreat) {
      const input = e.currentTarget as HTMLInputElement;
      if (input && (input.value === '' || input.value === undefined)) {
        e.preventDefault();
        retreatFrom(currentKey);
      }
    }
  }, [advanceFrom, retreatFrom]);

  return {
    focusFieldByIndex,
    focusFieldByKey,
    advanceFrom,
    retreatFrom,
    handleNavKeyDown,
  };
}
