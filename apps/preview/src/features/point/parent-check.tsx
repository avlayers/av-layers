import { useEffect, useState } from 'preact/hooks';
import type { ParentRequest } from './parent-forecast';
import type { compareParent } from './parent-badge';
import type { PointCardStars, UnitSystem } from '@av/client';

/** The nested hour paints before its parent comparison starts. */
export function ParentCheck({ request, stars, units, onClear }: { request: ParentRequest; stars?: PointCardStars | null; units: UnitSystem; onClear?: (clear: boolean) => void }) {
  const [result, set] = useState<Awaited<ReturnType<typeof compareParent>> | '?'>();
  const { api, child, point: { lat, lon }, validMs, cold } = request;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    onClear?.(false);
    import('./parent-badge').then(m => m.compareParent({ api, child, point: { lat, lon }, validMs, cold }, signal))
      .then(next => { if (!signal.aborted) { set(next); onClear?.(next === null); } }, () => { if (!signal.aborted) { set('?'); onClear?.(false); } });
    return () => controller.abort();
  }, [api, child, lat, lon, validMs, cold, onClear]);
  return result === '?' ? '?' : result ? <result.Badge reading={result.reading} stars={stars} units={units} /> : null;
}
