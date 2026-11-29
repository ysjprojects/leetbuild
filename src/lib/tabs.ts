import {type KeyboardEvent, useCallback} from 'react';

/** The element id of `tab` in the tab list `prefix` (a `useId`), for `aria-labelledby` and focus. */
export const tabId = (prefix: string, tab: string): string => `${prefix}-tab-${tab}`;

/** The element id of the one panel the tab list `prefix` switches, for `aria-controls`. */
export const tabPanelId = (prefix: string): string => `${prefix}-panel`;

/**
 * The keys of a tab list, as WAI-ARIA tabs have them with selection following focus: ← and → move to
 * the previous and next tab (wrapping), Home and End to the first and last; the tab reached is
 * selected and focused, the others staying out of the Tab order. `tabs` is a stable list.
 */
export function useTabKeys<T extends string>(
  prefix: string,
  tabs: readonly T[],
  current: T,
  onSelect: (tab: T) => void,
): (event: KeyboardEvent<HTMLElement>) => void {
  return useCallback(
    (event: KeyboardEvent<HTMLElement>) => {
      const at = tabs.indexOf(current);
      const next =
        event.key === 'ArrowRight'
          ? tabs[(at + 1) % tabs.length]
          : event.key === 'ArrowLeft'
          ? tabs[(at - 1 + tabs.length) % tabs.length]
          : event.key === 'Home'
          ? tabs[0]
          : event.key === 'End'
          ? tabs[tabs.length - 1]
          : undefined;
      if (next === undefined) return;
      event.preventDefault();
      onSelect(next);
      document.getElementById(tabId(prefix, next))?.focus();
    },
    [prefix, tabs, current, onSelect],
  );
}
