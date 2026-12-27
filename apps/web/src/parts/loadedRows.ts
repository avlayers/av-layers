/** Lists load their rows as they come into view. */
import { useLayoutEffect, useRef, useState } from 'preact/hooks';

/** Rows loaded ahead of the visible ones. */
const AHEAD = 2;

interface Kept {
  /** Scroll position of the list, px. */
  top: number;
}
/**
 * `rowHeight`: the least height of a row, px. Loaded rows stay loaded while the list is open. With `kept` it opens where it was when it closed.
 */
export function useLoadedRows(rowHeight: number, kept?: Kept) {
  const list = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState(0);
  useLayoutEffect(() => {
    const el = list.current!;
    if (kept) el.scrollTop = kept.top;
    const read = (): void => {
      const seen = Math.ceil((el.scrollTop + el.clientHeight) / rowHeight) + AHEAD;
      setCount(before => Math.max(before, seen));
    };
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    el.addEventListener('scroll', read, { passive: true });
    return () => {
      if (kept) kept.top = el.scrollTop;
      watch.disconnect();
      el.removeEventListener('scroll', read);
    };
  }, [rowHeight, kept]);
  return { list, isLoaded: (row: number): boolean => row < count };
}
