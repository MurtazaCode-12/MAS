/**
 * Pure keyboard state-machine helper for MultiSelectPicker:
 * - Spacebar when query === '' OR isNavigatingList === true -> TOGGLE_KEEP_OPEN (preventDefault + stopPropagation).
 * - Spacebar when query !== '' AND isNavigatingList === false inside <input> -> ALLOW_INPUT (e.g. "SHREE RAM").
 * - Enter -> CONFIRM_CLOSE.
 */
export function resolveMultiSelectKeyAction(params: {
  key: string;
  isInsideInput: boolean;
  inputValue: string;
  isNavigatingList?: boolean;
}): 'ALLOW_INPUT' | 'TOGGLE_KEEP_OPEN' | 'CONFIRM_CLOSE' | 'MOVE_LIST' | 'OTHER' {
  const { key, isInsideInput, inputValue, isNavigatingList = false } = params;
  if (key === 'Enter') return 'CONFIRM_CLOSE';
  if (key === ' ') {
    if (isInsideInput && inputValue.length > 0 && !isNavigatingList) {
      return 'ALLOW_INPUT';
    }
    return 'TOGGLE_KEEP_OPEN';
  }
  if (key === 'ArrowDown' || key === 'ArrowUp') {
    return 'MOVE_LIST';
  }
  return isInsideInput ? 'ALLOW_INPUT' : 'OTHER';
}
