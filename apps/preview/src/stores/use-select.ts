import { useComputed } from '@preact/signals';
import { useRef } from 'preact/hooks';

/** Shallow-equal signal slice selector: prevents Preact re-renders when unrelated fields on a coarse store object change. */
export function useSelect<T extends Record<string, unknown>>(select: () => T): T {
  const prev = useRef<T | null>(null);
  return useComputed(() => {
    const next = select(), last = prev.current;
    if (last) {
      let same = true;
      for (const k in next) if (!Object.is(next[k], last[k])) { same = false; break; }
      if (same) return last;
    }
    return prev.current = next;
  }).value;
}
