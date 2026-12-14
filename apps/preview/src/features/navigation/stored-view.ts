import { MODEL_OPTIONS } from '@av/contracts/model-options';
import type { ModelId } from '@av/contracts/publication';
import { queryCamera, queryModel } from './query-model';

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

/** The view the pilot last looked at, as the URL wrote it, and the model Auto had on screen there. */
const VIEW_KEY = 'av.view.v1';
const MAX_ZOOM = 22;

interface StoredView {
  readonly camera: { center: [number, number]; zoom: number };
  /** The model Auto showed at this view; absent unless the model was Auto. */
  readonly auto: ModelId | null;
}

export function safeStorage(): StorageLike | null {
  try { return window.localStorage; } catch { return null; }
}

/** A URL that names no camera, model, site or route: it opens on the stored view. */
export function bareOpen(params: URLSearchParams, offline: boolean): boolean {
  return queryCamera(params) === null && queryModel(params, offline) === null && !params.has('site') && !params.has('route');
}

/** The stored view, held to the map's range; null when absent or unreadable. */
export function readStoredView(storage: StorageLike | null): StoredView | null {
  try {
    const stored: unknown = JSON.parse(storage?.getItem(VIEW_KEY) ?? 'null');
    if (!stored || typeof stored !== 'object') return null;
    const { lat, lon, z, auto } = stored as Record<string, unknown>;
    const camera = typeof lat === 'string' && typeof lon === 'string' && typeof z === 'string' ? queryCamera(new URLSearchParams({ lat, lon, z })) : null;
    if (!camera || Math.abs(camera.center[1]) > 85) return null;
    return {
      camera: { center: camera.center, zoom: Math.min(MAX_ZOOM, Math.max(0, camera.zoom)) },
      auto: typeof auto === 'string' && MODEL_OPTIONS.some(option => option.modelId === auto) ? auto as ModelId : null
    };
  } catch { return null; }
}

/** Stores the camera of the URL `params` describe, and the model Auto shows there (null unless the model is Auto). */
export function storeView(storage: StorageLike | null, params: URLSearchParams, auto: ModelId | null): void {
  const lat = params.get('lat'), lon = params.get('lon'), z = params.get('z');
  if (lat === null || lon === null || z === null) return;
  try { storage?.setItem(VIEW_KEY, JSON.stringify({ lat, lon, z, ...(auto ? { auto } : {}) })); } catch { /* storage full or blocked: the next open starts as a bare one does */ }
}

/** Removes the saved camera so the next bare open does not resume there. */
export function clearStoredView(storage: StorageLike | null): void {
  try { storage?.removeItem?.(VIEW_KEY); } catch { /* ignore */ }
}
