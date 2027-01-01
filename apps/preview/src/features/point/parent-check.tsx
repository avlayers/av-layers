import { useEffect, useRef, useState } from 'preact/hooks';
import type { ParentReader } from '@av/client/route/parent';
import type { compareParent } from './parent-badge';
import type { DisplayUnits, GeoPoint, PinnedBuild, PointCardStars } from '@av/client';

/** One point's parent comparison: the forcing model's reading at the child's hour; `cold` reads the saved pack offline. */
export interface ParentRequest {
  api: ParentReader;
  withdrawn?: ReadonlyMap<string, unknown> | undefined;
  cold?: () => Promise<ReturnType<typeof import('@av/packs/parent').fromPack>>;
  child: PinnedBuild;
  point: GeoPoint;
  validMs: number;
  /** Aborts when the finger leaves the day strip. */
  release?: AbortSignal | undefined;
}

// A brief pause on an hour counts as reading it, even with a finger on the strip.
const DWELL_MS = 160;
function dwell(release: AbortSignal, signal: AbortSignal) {
  return new Promise<void>(resolve => {
    const stop = AbortSignal.any([release, signal]);
    if (stop.aborted) return resolve();
    const timer = setTimeout(resolve, DWELL_MS);
    stop.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
  });
}

/** The nested hour paints before its parent comparison starts. */
export function ParentCheck({ request, stars, units, onClear }: { request: ParentRequest; stars?: PointCardStars | null; units: DisplayUnits; onClear?: (clear: boolean) => void }) {
  const [result, set] = useState<Awaited<ReturnType<typeof compareParent>> | '?'>();
  const [revision, refresh] = useState(0);
  const clearRef = useRef(onClear);
  clearRef.current = onClear;
  const { api, child, point: { lat, lon }, validMs, cold, withdrawn, release } = request;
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
      .then(async m => {
        const read = (heldOnly = false) => m.compareParent({ api, child, point: { lat, lon }, validMs, cold, withdrawn },
          signal, clear => { if (!signal.aborted) clearRef.current?.(clear); }, invalidate, heldOnly);
        if (release && !release.aborted) {
          const hit = await read(true);
          if (hit !== undefined) return hit;
          await dwell(release, signal);
          signal.throwIfAborted();
        }
        return read();
      })
      .then(next => { if (!signal.aborted) set(next); }, () => { if (!signal.aborted) { set('?'); clearRef.current?.(false); } });
    return () => controller.abort();
  }, [api, child, lat, lon, validMs, cold, withdrawn, release, revision]);
  return result === '?' ? '?' : result ? <result.Badge reading={result.reading} stars={stars} units={units} /> : null;
}
