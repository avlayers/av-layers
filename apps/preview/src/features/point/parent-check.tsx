import { useEffect, useRef, useState } from 'preact/hooks';
import type { ParentRequest } from './parent-forecast';
import type { compareParent } from './parent-badge';
import type { PointCardStars, UnitSystem } from '@av/client';

/** The nested hour paints before its parent comparison starts. */
export function ParentCheck({ request, stars, units, onClear }: { request: ParentRequest; stars?: PointCardStars | null; units: UnitSystem; onClear?: (clear: boolean) => void }) {
  const [result, set] = useState<Awaited<ReturnType<typeof compareParent>> | '?'>();
  const clearRef = useRef(onClear);
  clearRef.current = onClear;
  const { api, child, point: { lat, lon }, validMs, cold } = request;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    clearRef.current?.(false);
    import('./parent-badge')
      .then(m => m.compareParent({ api, child, point: { lat, lon }, validMs, cold }, signal, clear => { if (!signal.aborted) clearRef.current?.(clear); }))
      .then(next => { if (!signal.aborted) set(next); }, () => { if (!signal.aborted) { set('?'); clearRef.current?.(false); } });
    return () => controller.abort();
  }, [api, child, lat, lon, validMs, cold]);
  return result === '?' ? '?' : result ? <result.Badge reading={result.reading} stars={stars} units={units} /> : null;
}
