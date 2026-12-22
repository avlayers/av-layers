import { AUTO_MODEL_ID } from '@av/client';
import { MODEL_OPTIONS } from '@av/contracts/model-options';

// URL parameters the entry chunk reads. Kept apart from `previewQuery` so the entry leaves the
// layer and theme registries to the app chunk.

/** A URL parameter as a finite number, or null. */
export function finiteParam(value: string | null): number | null {
  if (value === null || value.trim() === '') return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

/** The `model` URL parameter when it names a model this page serves, else null. */
export function queryModel(params: URLSearchParams, offline: boolean): string | null {
  const model = params.get('model');
  return model && (model === AUTO_MODEL_ID ? !offline : offline || MODEL_OPTIONS.some(option => option.modelId === model)) ? model : null;
}

/** Map zoom ceiling: ~0.84 m/px at 45°, separating adjacent launches while terrain, vectors and forecasts hold context. */
export const MAP_MAX_ZOOM = 16;

/** The `lat`, `lon` and `z` URL parameters as a camera held to `[0, MAP_MAX_ZOOM]`, or null when any is missing or `lat` is out of range. */
export function queryCamera(params: URLSearchParams): { center: [number, number]; zoom: number } | null {
  const lat = finiteParam(params.get('lat')), lon = finiteParam(params.get('lon')), zoom = finiteParam(params.get('z'));
  return lat !== null && Math.abs(lat) <= 90 && lon !== null && zoom !== null
    ? { center: [lon, lat], zoom: Math.min(MAP_MAX_ZOOM, Math.max(0, zoom)) }
    : null;
}

/** A first visit shows the area's launches, whose dots draw from z6. */
export function firstVisitCamera({ lat, lon }: { lat: number; lon: number }) {
  return { center: [lon, lat] as [number, number], zoom: 7 };
}

/** The immutable run named by a briefing link. */
export function queryRun(params: URLSearchParams): string | null {
  const run = params.get('run');
  return run && /^[a-zA-Z0-9_-]{1,128}$/.test(run) ? run : null;
}
