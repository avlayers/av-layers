import { useEffect, useRef, useState } from 'preact/hooks';
import type { ParentRequest } from './parent-forecast';
import type { compareParent } from './parent-badge';
import type { DisplayUnits, PointCardStars } from '@av/client';

/** The nested hour paints before its parent comparison starts. */
export function ParentCheck({ request, stars, units, onClear }: { request: ParentRequest; stars?: PointCardStars | null; units: DisplayUnits; onClear?: (clear: boolean) => void }) {
  const [result, set] = useState<Awaited<ReturnType<typeof compareParent>> | '?'>();
  const [revision, refresh] = useState(0);
  const clearRef = useRef(onClear);
  clearRef.current = onClear;
  const { api, child, point: { lat, lon }, validMs, cold, withdrawn } = request;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const invalidate = () => {
      controller.abort();
      clearRef.current?.(false);
      set('?');
      refresh(n => n + 1);
    };
    clearRef.current?.(false);
    import('./parent-badge')
      .then(m => m.compareParent({ api, child, point: { lat, lon }, validMs, cold, withdrawn }, signal, clear => { if (!signal.aborted) clearRef.current?.(clear); }, invalidate))
      .then(next => { if (!signal.aborted) set(next); }, () => { if (!signal.aborted) { set('?'); clearRef.current?.(false); } });
    return () => controller.abort();
  }, [api, child, lat, lon, validMs, cold, withdrawn, revision]);
  return result === '?' ? '?' : result ? <result.Badge reading={result.reading} stars={stars} units={units} /> : null;
}
