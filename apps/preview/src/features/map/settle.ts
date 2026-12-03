import type { Map } from 'maplibre-gl';

/** How often a moving camera is sampled for a pause. */
const SAMPLE_MS = 100;
/** A camera that moved less than this share of the view between samples has paused. */
const STILL = 0.02;

/**
 * Calls `settled` when the camera stops: on `moveend`, and earlier, once per pause, when a moving camera pauses
 * (the tail of a fling, a held drag; never mid-zoom), so loads for the new view start before inertia ends.
 * Returns the unsubscribe.
 */
export function onSettle(map: Pick<Map, 'on' | 'off' | 'getBounds' | 'getZoom'>, settled: () => void): () => void {
  let timer: ReturnType<typeof setInterval> | null = null, last: number[] | null = null, paused = false;
  const box = () => { const b = map.getBounds(); return [b.getWest(), b.getSouth(), b.getEast(), b.getNorth(), map.getZoom()]; };
  const stop = () => { if (timer !== null) { clearInterval(timer); timer = null; } last = null; paused = false; };
  const sample = () => {
    const next = box(), previous = last;
    last = next;
    if (!previous) return;
    const width = next[2]! - next[0]!, height = next[3]! - next[1]!;
    // A zoom is short and passes through scales nobody stops at: it waits for `moveend`.
    const still = next[4] === previous[4] && Math.abs(next[0]! - previous[0]!) < width * STILL && Math.abs(next[2]! - previous[2]!) < width * STILL
      && Math.abs(next[1]! - previous[1]!) < height * STILL && Math.abs(next[3]! - previous[3]!) < height * STILL;
    if (still && !paused) settled();
    paused = still;
  };
  const start = () => { if (timer === null) { last = box(); timer = setInterval(sample, SAMPLE_MS); } };
  const end = () => { stop(); settled(); };
  map.on('movestart', start); map.on('moveend', end);
  return () => { stop(); map.off('movestart', start); map.off('moveend', end); };
}
