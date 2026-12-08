import type { GeoPoint } from '@av/client';
import { signal, type ReadonlySignal } from '@preact/signals';
import { lonNear } from '../map/mercator';
import type { StorageLike } from '../navigation/stored-view';

export const SAVED_PLACES_KEY = 'av.places.v1';
const LEGACY_KEY = 'preview-favorite-sites';
/** Half a 5-decimal grid step plus float slack: matches a raw click against its rounded saved coordinates. */
const SPOT_EPS = 5.5e-6;
const MAX_NAME = 60;

export interface SavedPlace {
  readonly name: string;
  /** 5 decimals, the precision `site=` carries. */
  readonly lat: number;
  readonly lon: number;
  /** True for a pilot-saved point that is not a catalog launch. */
  readonly own?: true;
  /** Terrain-estimated sectors (`Site.wind`) of a point with no launch; 0 for flat ground, absent until estimated. */
  readonly wind?: number;
}

interface SavedPlaces {
  /** Saved places, latest first. */
  readonly list: ReadonlySignal<readonly SavedPlace[]>;
  /** Saved place at `point` (within 5e-6 degrees), or null. */
  at(point: GeoPoint): SavedPlace | null;
  /** Saves `place` at the front, or drops it if already saved. Returns true when saved, false when removed. */
  toggle(place: SavedPlace): boolean;
  /** Renames the saved place at `point`; an empty name returns it to its default coordinate name. */
  rename(point: GeoPoint, name: string): void;
  /** Stores terrain-estimated wind sectors for the saved place at `point`. */
  setWind(point: GeoPoint, wind: number): void;
}

const round5 = (value: number): number => Math.round(value * 1e5) / 1e5;

/** Stable 5-decimal key for a point, longitude wrapped to [-180, 180]. */
export const spotKey = (point: GeoPoint): string => `${round5(point.lat).toFixed(5)},${round5(lonNear(point.lon, 0)).toFixed(5)}`;

/** Whether two coordinates refer to the same saved place (within 5e-6°). */
export function sameSavedSpot(a: GeoPoint, b: GeoPoint): boolean {
  return Math.abs(a.lat - b.lat) <= SPOT_EPS && Math.abs(lonNear(a.lon - b.lon, 0)) <= SPOT_EPS;
}

/** Default name for a newly starred point without a launch; single place to swap in nearest-town naming later. */
export function defaultName(point: GeoPoint): string {
  return `${point.lat.toFixed(3)}°, ${lonNear(point.lon, 0).toFixed(3)}°`;
}

function normalizePlace(raw: unknown): SavedPlace | null {
  if (!raw || typeof raw !== 'object') return null;
  const item = raw as Record<string, unknown>;
  const name = typeof item.name === 'string' ? item.name.trim().slice(0, MAX_NAME) : '';
  const lat = item.lat, lon = item.lon;
  if (!name || typeof lat !== 'number' || typeof lon !== 'number' || !Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 85) return null;
  const wind = typeof item.wind === 'number' && Number.isInteger(item.wind) && item.wind >= 0 && item.wind <= 0xffff ? item.wind : undefined;
  return {
    name, lat: round5(lat), lon: round5(lonNear(lon, 0)),
    ...(item.own === true ? { own: true as const } : {}),
    ...(wind !== undefined ? { wind } : {})
  };
}

function parseList(raw: string | null): SavedPlace[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const out: SavedPlace[] = [];
    for (const entry of parsed) {
      const place = normalizePlace(entry);
      if (place && !out.some(other => sameSavedSpot(other, place))) out.push(place);
    }
    return out;
  } catch { return []; }
}

function safeGet(storage: StorageLike | null, key: string): string | null {
  try { return storage?.getItem(key) ?? null; } catch { return null; }
}

function safeSet(storage: StorageLike | null, key: string, value: string): void {
  try { storage?.setItem(key, value); } catch { /* private mode or quota full: keep in memory */ }
}

/** Reads `av.places.v1`, migrating `preview-favorite-sites` once if present. */
export function createSavedPlaces(storage: StorageLike | null): SavedPlaces {
  const initial = (() => {
    const current = safeGet(storage, SAVED_PLACES_KEY);
    if (current !== null) return parseList(current);
    const legacy = safeGet(storage, LEGACY_KEY);
    if (legacy === null) return [];
    const migrated = parseList(legacy);
    safeSet(storage, SAVED_PLACES_KEY, JSON.stringify(migrated));
    try { storage?.removeItem?.(LEGACY_KEY); } catch { /* ignore */ }
    return migrated;
  })();

  const list = signal<readonly SavedPlace[]>(initial);

  /** Re-reads storage before mutating so saves from another tab survive; falls back to in-memory state if storage is blocked. */
  const mutate = (change: (current: SavedPlace[]) => SavedPlace[]): void => {
    const raw = safeGet(storage, SAVED_PLACES_KEY);
    const base = raw !== null ? parseList(raw) : [...list.peek()];
    const next = change(base);
    safeSet(storage, SAVED_PLACES_KEY, JSON.stringify(next));
    list.value = next;
  };

  return {
    list,
    at: point => list.peek().find(place => sameSavedSpot(place, point)) ?? null,
    toggle(place) {
      const normalized = normalizePlace({ ...place, name: place.name.trim() || defaultName(place) });
      if (!normalized) return false;
      let added = false;
      mutate(current => {
        if (current.some(other => sameSavedSpot(other, normalized))) return current.filter(other => !sameSavedSpot(other, normalized));
        added = true;
        return [normalized, ...current];
      });
      return added;
    },
    rename(point, name) {
      const clean = name.trim().slice(0, MAX_NAME);
      mutate(current => current.map(place => sameSavedSpot(place, point) ? { ...place, name: clean || defaultName(place) } : place));
    },
    setWind(point, wind) {
      if (!Number.isInteger(wind) || wind < 0 || wind > 0xffff) return;
      mutate(current => current.map(place => sameSavedSpot(place, point) ? { ...place, wind } : place));
    }
  };
}
