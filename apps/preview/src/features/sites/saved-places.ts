import type { GeoPoint } from '@av/client';
import { LEGACY_PLACES_KEY, SAVED_PLACES_KEY, WIPE_KEY } from '@av/versions';
import { signal, type ReadonlySignal } from '@preact/signals';
import { defaultName, MAX_NAME, normalizePlace, sameSavedSpot, spotKey, type SavedPlace } from '@av/packs/places';
import type { StorageLike } from '../navigation/stored-view';

export { defaultName, sameSavedSpot, spotKey, type SavedPlace } from '@av/packs/places';

export const UNSAVED_PLACES = 'Places · unsaved';

interface SavedPlaces {
  /** Saved places, latest first. */
  readonly list: ReadonlySignal<readonly SavedPlace[]>;
  /** Some edits in this list have not reached storage. */
  readonly sessionOnly: boolean;
  /** Saved place at `point` (within 5e-6 degrees), or null. */
  at(point: GeoPoint): SavedPlace | null;
  /** Saves `place` when this tab shows it unsaved, or drops it when this tab shows it saved. Returns whether it is saved afterwards. */
  toggle(place: SavedPlace): boolean;
  /** Renames the saved place at `point`; an empty name returns it to its default coordinate name. */
  rename(point: GeoPoint, name: string): void;
  /** Stores terrain-estimated wind sectors for the saved place at `point`. */
  setWind(point: GeoPoint, wind: number): void;
  /** Remembers sectors that arrived after the place was unstarred, applied by the next `toggle` that saves it. */
  holdWind(point: GeoPoint, wind: number): void;
  /** Replaces an own placeholder with the catalog launch at the same spot. The launch's name replaces a coordinate name. */
  adoptLaunch(point: GeoPoint, name: string): void;
  /** Adopts other tabs' changes while retaining edits this tab could not write. */
  reload(event?: Pick<StorageEvent, 'key'>): void;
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

function safeSet(storage: StorageLike | null, key: string, value: string): boolean {
  if (!storage) return false;
  try { storage.setItem(key, value); return true; } catch { return false; }
}

/** Reads `av.places.v1`, migrating `preview-favorite-sites` once if present. */
export function createSavedPlaces(storage: StorageLike | null): SavedPlaces {
  let wipe = safeGet(storage, WIPE_KEY);
  let durable = (() => {
    const current = safeGet(storage, SAVED_PLACES_KEY);
    if (current !== null) return parseList(current);
    const legacy = safeGet(storage, LEGACY_PLACES_KEY);
    if (legacy === null) return [];
    const migrated = parseList(legacy);
    // A failed write keeps the old key: it is the only copy once this page is gone.
    if (safeSet(storage, SAVED_PLACES_KEY, JSON.stringify(migrated))) {
      try { storage?.removeItem?.(LEGACY_PLACES_KEY); } catch { /* ignore */ }
    }
    return migrated;
  })();

  const list = signal<readonly SavedPlace[]>(durable);
  /** Sectors estimated after an unstar, keyed by spot, until the next save of that spot. */
  const heldWind = new Map<string, number>();

  // A pilot's edit owns its spot. Automatic updates apply only while the stored place still matches.
  const pending = new Map<string, SavedPlace | null>();

  function forget(): void {
    durable = [];
    pending.clear();
    heldWind.clear();
  }

  function current(): SavedPlace[] {
    try {
      const marker = storage?.getItem(WIPE_KEY) ?? null;
      if (marker !== wipe) {
        forget();
        wipe = marker;
      }
      const raw = storage?.getItem(SAVED_PLACES_KEY);
      if (raw != null) durable = parseList(raw);
      // A write can beat the storage event. Keep a failed migration until the legacy copy goes too.
      else if (durable.length && storage?.getItem(LEGACY_PLACES_KEY) === null) forget();
    } catch { /* a blocked read keeps the last readable list */ }
    if (!pending.size) return durable;
    const stored = new Map(durable.map(place => [spotKey(place), place]));
    for (const [key, prior] of pending) {
      if (prior && JSON.stringify(stored.get(key)) !== JSON.stringify(prior)) pending.delete(key);
    }
    const local = new Map(list.peek().filter(place => pending.has(spotKey(place))).map(place => [spotKey(place), place]));
    const rest = durable.flatMap(place => {
      const key = spotKey(place);
      if (!pending.has(key)) return [place];
      const edit = local.get(key);
      local.delete(key);
      return edit ? [edit] : [];
    });
    return [...local.values(), ...rest];
  }

  const mutate = (point: GeoPoint, source: 'pilot' | 'automatic', change: (current: SavedPlace[]) => SavedPlace[] | null): void => {
    const next = change(current());
    if (!next) return;
    if (safeSet(storage, SAVED_PLACES_KEY, JSON.stringify(next))) {
      durable = next;
      pending.clear();
    } else {
      const prior = durable.find(place => sameSavedSpot(place, point));
      const edit = next.find(place => sameSavedSpot(place, point));
      const key = spotKey(prior ?? edit ?? point);
      if (JSON.stringify(prior) === JSON.stringify(edit)) pending.delete(key);
      else if (source === 'pilot' || !pending.has(key)) pending.set(key, source === 'pilot' ? null : prior ?? null);
    }
    list.value = next;
  };

  return {
    list,
    get sessionOnly() { return pending.size > 0; },
    at: point => list.peek().find(place => sameSavedSpot(place, point)) ?? null,
    toggle(place) {
      const normalized = normalizePlace({ ...place, name: place.name.trim() || defaultName(place) });
      if (!normalized) return false;
      // The star shows this tab's list. Storage is re-read so another tab's other places stay, and a click does not
      // remove a place that tab saved while this star still showed unsaved.
      const wantSaved = !list.peek().some(other => sameSavedSpot(other, normalized));
      const key = spotKey(normalized);
      let saved = false;
      mutate(normalized, 'pilot', current => {
        const remembered = heldWind.get(key);
        const withWind = normalized.wind !== undefined || remembered === undefined ? normalized : { ...normalized, wind: remembered };
        const has = current.find(other => sameSavedSpot(other, normalized));
        saved = wantSaved;
        if (!wantSaved) return has ? current.filter(other => !sameSavedSpot(other, normalized)) : current;
        if (!has) return [withWind, ...current];
        // This tab held sectors while another tab saved the spot without them.
        if (withWind.wind === undefined || has.wind !== undefined) return current;
        return current.map(place => sameSavedSpot(place, normalized) ? { ...place, wind: withWind.wind } : place);
      });
      if (saved) heldWind.delete(key);
      return saved;
    },
    rename(point, name) {
      const clean = name.trim().slice(0, MAX_NAME);
      mutate(point, 'pilot', current => current.map(place => sameSavedSpot(place, point) ? { ...place, name: clean || defaultName(place) } : place));
    },
    setWind(point, wind) {
      if (!Number.isInteger(wind) || wind < 0 || wind > 0xffff) return;
      mutate(point, 'automatic', current => {
        const update = (place: SavedPlace) => sameSavedSpot(place, point) ? { ...place, wind } : place;
        if (current.some(place => sameSavedSpot(place, point))) return current.map(update);
        // Another tab unstarred the place. Hold its sectors until the storage event arrives.
        heldWind.set(spotKey(point), wind);
        if (list.peek().some(place => sameSavedSpot(place, point))) list.value = list.peek().map(update);
        return null;
      });
    },
    adoptLaunch(point, name) {
      const clean = name.trim().slice(0, MAX_NAME);
      if (!clean) return;
      mutate(point, 'automatic', current => current.map(place => sameSavedSpot(place, point) && place.own ? { name: clean, lat: place.lat, lon: place.lon } : place));
    },
    holdWind(point, wind) {
      if (!Number.isInteger(wind) || wind < 0 || wind > 0xffff) return;
      heldWind.set(spotKey(point), wind);
    },
    reload(event) {
      if (event?.key === null) forget();
      else if (event && event.key !== SAVED_PLACES_KEY && event.key !== WIPE_KEY) return;
      list.value = current();
    }
  };
}
