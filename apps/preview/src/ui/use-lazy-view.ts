import { useCallback, useLayoutEffect, useRef, useState } from 'preact/hooks';

/** A tap shares an in-flight preload. Only the current opener handles the result. The next tap retries a failed load. */
export function useLazyView<T>(wanted: boolean, importer: () => Promise<T>, onFail?: () => void) {
  const [view, setView] = useState<T | null>(null);
  const pending = useRef<Promise<T> | null>(null);
  const load = useCallback(() => pending.current ??= importer().catch(error => {
    pending.current = null;
    throw error;
  }), [importer]);
  useLayoutEffect(() => {
    if (!wanted || view) return;
    let live = true;
    void load().then(
      value => { if (live) setView(() => value); },
      () => { if (live) onFail?.(); }
    );
    return () => { live = false; };
  }, [wanted, view, load, onFail]);
  return [view, load] as const;
}
