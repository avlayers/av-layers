/** Lists load their rows as they are scrolled into view. */
import { useState } from 'preact/hooks';

/** Rows loaded before the first scroll: a phone shows no more. */
const FIRST = 8;
/** Rows loaded ahead of the visible ones. */
const AHEAD = 2;

/** `rowHeight` in px. Loaded rows stay loaded while the list is open. */
export function useLoadedRows(rowHeight: number) {
  const [count, setCount] = useState(FIRST);
  return {
    isLoaded: (row: number): boolean => row < count,
    onScroll({ currentTarget: { scrollTop, clientHeight } }: { readonly currentTarget: HTMLElement }): void {
      const seen = Math.ceil((scrollTop + clientHeight) / rowHeight) + AHEAD;
      if (seen > count) setCount(seen);
    }
  };
}
