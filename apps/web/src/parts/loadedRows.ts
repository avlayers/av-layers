/** Lists load their rows as they come into view. */
import { useLayoutEffect, useRef, useState } from 'preact/hooks';

/** Rows loaded ahead of the visible ones. */
const AHEAD = 2;

/** `rowHeight`: the least height of a row, px. Loaded rows stay loaded while the list is open. */
export function useLoadedRows(rowHeight: number) {
  const list = useRef<HTMLDivElement>(null);
  const [count, setCount] = useState(0);
  useLayoutEffect(() => {
    const el = list.current!;
    const read = (): void => {
      const seen = Math.ceil((el.scrollTop + el.clientHeight) / rowHeight) + AHEAD;
      setCount(before => Math.max(before, seen));
    };
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    el.addEventListener('scroll', read, { passive: true });
    return () => {
      watch.disconnect();
      el.removeEventListener('scroll', read);
    };
  }, [rowHeight]);
  return { list, isLoaded: (row: number): boolean => row < count };
}
