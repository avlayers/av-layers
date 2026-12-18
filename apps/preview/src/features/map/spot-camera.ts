import { prefersReducedMotion } from '../../platform/layout';
import { distanceM, lonNear } from './mercator';

const SPOT_FLY_MAX_M = 150_000;

export interface SpotDestination {
  readonly center: { readonly lat: number; readonly lng: number };
  readonly zoom: number;
}

interface SpotCameraMap {
  getCenter(): { lat: number; lng: number };
  getZoom(): number;
  jumpTo(options: { center: [number, number]; zoom: number }, eventData?: Record<string, unknown>): unknown;
  flyTo?(options: { center: [number, number]; zoom: number; curve?: number; maxDuration?: number }, eventData?: Record<string, unknown>): unknown;
  easeTo?(options: { center: [number, number]; zoom: number; duration?: number }, eventData?: Record<string, unknown>): unknown;
  getMinZoom?(): number;
  stop?(): unknown;
  on?(type: 'movestart' | 'moveend', listener: (event: unknown) => void): unknown;
}

interface SpotCameraState {
  target: SpotDestination | null;
  staging: boolean;
  listening: boolean;
  readonly onSettle: Set<() => void>;
}

const states = new WeakMap<object, SpotCameraState>();
const isSpotEvent = (event: unknown): boolean => Boolean(event && typeof event === 'object' && 'spotCamera' in event);

/** Pending destination of an active `moveToSpot` transition, or null when idle. */
export const spotCameraTarget = (map: object | null | undefined): SpotDestination | null =>
  map ? (states.get(map)?.target ?? null) : null;

/**
 * Ends or clears an in-flight `spotCamera` transition. Returns true when a staging `jumpTo`
 * `moveend` should be ignored; otherwise clears the pending destination and runs settle callbacks
 * only when `settled` is true.
 */
export function endSpotCamera(map: object | null | undefined, settled: boolean): boolean {
  const state = map ? states.get(map) : undefined;
  if (!state) return false;
  if (settled && state.staging) return true;
  const callbacks = settled && state.target ? [...state.onSettle] : null;
  state.target = null;
  state.onSettle.clear();
  if (callbacks) for (const cb of callbacks) cb();
  return false;
}

/** Runs `callback` once the active `spotCamera` transition finishes; returns an unsubscribe handle. */
export function onSpotCameraSettle(map: object | null | undefined, callback: () => void): () => void {
  const state = map ? states.get(map) : undefined;
  if (!state?.target) return () => {};
  state.onSettle.add(callback);
  return () => { state.onSettle.delete(callback); };
}

/**
 * Moves the map to `target` with a bounded flight (`<= 150 km`) or an arrival settle (`> 150 km`)
 * that requests zero transit tiles. Cuts in 0 ms under `prefers-reduced-motion: reduce` or when
 * already at `target`.
 */
export function moveToSpot(map: SpotCameraMap, target: { readonly lat: number; readonly lon: number; readonly zoom: number }): boolean {
  const center = map.getCenter(), nearLon = lonNear(target.lon, center.lng);
  const distM = distanceM({ lat: center.lat, lon: center.lng }, { lat: target.lat, lon: nearLon });
  if (
    prefersReducedMotion()
    || (distM <= 50 && Math.abs(map.getZoom() - target.zoom) <= 0.05)
    || typeof map.flyTo !== 'function'
    || typeof map.easeTo !== 'function'
  ) {
    endSpotCamera(map, false);
    map.jumpTo({ center: [nearLon, target.lat], zoom: target.zoom });
    return false;
  }

  let state = states.get(map);
  if (!state) states.set(map, state = { target: null, staging: false, listening: false, onSettle: new Set() });
  if (!state.listening && typeof map.on === 'function') {
    state.listening = true;
    map.on('movestart', (event?: unknown) => { if (!isSpotEvent(event)) endSpotCamera(map, false); });
    map.on('moveend', (event?: unknown) => { endSpotCamera(map, isSpotEvent(event)); });
  }
  const hadActive = state.target !== null;
  state.onSettle.clear();
  if (hadActive && typeof map.stop === 'function') {
    state.staging = true;
    try { map.stop(); } finally { state.staging = false; }
  }
  state.target = { center: { lat: target.lat, lng: lonNear(target.lon, 0) }, zoom: target.zoom };

  if (distM <= SPOT_FLY_MAX_M) {
    map.flyTo({ center: [nearLon, target.lat], zoom: target.zoom, curve: 1.15, maxDuration: 650 }, { spotCamera: true });
    return true;
  }
  state.staging = true;
  try {
    map.jumpTo({ center: [target.lon, target.lat], zoom: Math.max(map.getMinZoom?.() ?? 0, target.zoom - 0.5) }, { spotCamera: true });
  } finally {
    state.staging = false;
  }
  map.easeTo({ center: [target.lon, target.lat], zoom: target.zoom, duration: 260 }, { spotCamera: true });
  return true;
}
