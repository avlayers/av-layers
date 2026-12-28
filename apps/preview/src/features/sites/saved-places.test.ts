import { describe, expect, it } from 'vitest';
import { WIPE_KEY } from '@av/versions';
import { createSavedPlaces, defaultName, sameSavedSpot } from './saved-places';

const SAVED_PLACES_KEY = 'av.places.v1';

function memoryStorage(entries: Record<string, string> = {}) {
  const map = new Map(Object.entries(entries));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); }
  };
}

describe('saved-places', () => {
  it('migrates preview-favorite-sites once into av.places.v1 and removes the old key', () => {
    const storage = memoryStorage({
      'preview-favorite-sites': JSON.stringify([
        { name: 'Coronet Peak', lat: -44.92678, lon: 168.73612 },
        { name: '', lat: 45, lon: 6 },
        { name: 'Out of bounds', lat: 95, lon: 6 }
      ])
    });
    const saved = createSavedPlaces(storage);
    expect(saved.list.value).toEqual([{ name: 'Coronet Peak', lat: -44.92678, lon: 168.73612 }]);
    expect(storage.map.has('preview-favorite-sites')).toBe(false);
    expect(JSON.parse(storage.map.get(SAVED_PLACES_KEY)!)).toEqual([{ name: 'Coronet Peak', lat: -44.92678, lon: 168.73612 }]);
  });

  it('keeps av.places.v1 when both keys exist and tolerates unreadable JSON', () => {
    const both = memoryStorage({
      [SAVED_PLACES_KEY]: JSON.stringify([{ name: 'New', lat: 46, lon: 7, own: true, wind: 6 }]),
      'preview-favorite-sites': JSON.stringify([{ name: 'Old', lat: 45, lon: 6 }])
    });
    expect(createSavedPlaces(both).list.value).toEqual([{ name: 'New', lat: 46, lon: 7, own: true, wind: 6 }]);
    expect(createSavedPlaces(memoryStorage({ [SAVED_PLACES_KEY]: '{bad' })).list.value).toEqual([]);
    expect(createSavedPlaces(memoryStorage({ [SAVED_PLACES_KEY]: '{}' })).list.value).toEqual([]);
  });

  it('toggles saved places latest-first, rounds to 5 decimals and matches within 5e-6 degrees', () => {
    const storage = memoryStorage();
    const saved = createSavedPlaces(storage);
    expect(saved.toggle({ name: 'First', lat: 45.812344, lon: 6.251234, own: true })).toBe(true);
    expect(saved.toggle({ name: 'Second', lat: -16.0, lon: 180.00001 })).toBe(true);
    expect(saved.list.value).toEqual([
      { name: 'Second', lat: -16, lon: -179.99999 },
      { name: 'First', lat: 45.81234, lon: 6.25123, own: true }
    ]);
    // Raw unrounded click matches rounded stored coordinates, and wraps across ±180°.
    expect(saved.at({ lat: 45.812344, lon: 6.251234 })?.name).toBe('First');
    expect(saved.at({ lat: -16, lon: 180.00001 })?.name).toBe('Second');
    expect(saved.at({ lat: 45.81236, lon: 6.25123 })).toBeNull();
    expect(sameSavedSpot({ lat: 0, lon: 179.999998 }, { lat: 0, lon: -179.999999 })).toBe(true);
    expect(saved.toggle({ name: 'First', lat: 45.812344, lon: 6.251234 })).toBe(false);
    expect(saved.list.value).toHaveLength(1);
  });

  it('renames a saved place, restores coordinates on empty, and stores terrain wind including 0', () => {
    const storage = memoryStorage();
    const saved = createSavedPlaces(storage);
    saved.toggle({ name: defaultName({ lat: 45.81234, lon: 6.25123 }), lat: 45.81234, lon: 6.25123, own: true });
    saved.rename({ lat: 45.81234, lon: 6.25123 }, '  North Ridge  ');
    expect(saved.at({ lat: 45.81234, lon: 6.25123 })?.name).toBe('North Ridge');
    saved.rename({ lat: 45.81234, lon: 6.25123 }, '   ');
    expect(saved.at({ lat: 45.81234, lon: 6.25123 })?.name).toBe('45.812°, 6.251°');
    saved.setWind({ lat: 45.81234, lon: 6.25123 }, 0);
    expect(saved.at({ lat: 45.81234, lon: 6.25123 })?.wind).toBe(0);
    saved.setWind({ lat: 45.81234, lon: 6.25123 }, 1 << 6 | 2 << 8 | 1 << 10);
    expect(saved.at({ lat: 45.81234, lon: 6.25123 })?.wind).toBe(1 << 6 | 2 << 8 | 1 << 10);
    saved.setWind({ lat: 45.81234, lon: 6.25123 }, -1);
    expect(saved.at({ lat: 45.81234, lon: 6.25123 })?.wind).toBe(1 << 6 | 2 << 8 | 1 << 10);
  });

  it('keeps the old key when the new one cannot be stored', () => {
    const storage = memoryStorage({ 'preview-favorite-sites': JSON.stringify([{ name: 'Keep', lat: 45, lon: 6 }]) });
    storage.setItem = () => { throw new Error('quota'); };
    const saved = createSavedPlaces(storage);
    expect(saved.list.value).toEqual([{ name: 'Keep', lat: 45, lon: 6 }]);
    expect(storage.map.get('preview-favorite-sites')).toContain('Keep');
    expect(storage.map.has(SAVED_PLACES_KEY)).toBe(false);
  });

  it('keeps rejected edits across reads, merges the other tab and persists the next write', () => {
    const storage = memoryStorage({ [SAVED_PLACES_KEY]: '[]' });
    const write = storage.setItem;
    const local = createSavedPlaces(storage);
    const first = { name: 'Ridge', lat: 45, lon: 6, own: true as const };
    const second = { name: 'Valley', lat: 46, lon: 7 };
    const remote = { name: 'Tow', lat: 47, lon: 8 };
    storage.setItem = () => { throw new DOMException('quota', 'QuotaExceededError'); };
    local.toggle(first);
    local.toggle(second);
    local.setWind(first, 0);
    local.rename(first, 'West');
    expect(local.sessionOnly).toBe(true);
    expect(local.list.value).toEqual([second, { ...first, name: 'West', wind: 0 }]);
    expect(createSavedPlaces(storage).list.value).toEqual([]);
    write(SAVED_PLACES_KEY, JSON.stringify([remote]));
    local.reload();
    expect(local.at(first)?.name).toBe('West');
    expect(local.at(remote)).toEqual(remote);
    local.toggle(remote);
    local.reload();
    expect(local.at(remote)).toBeNull();
    storage.setItem = write;
    local.rename(second, 'East');
    expect(local.sessionOnly).toBe(false);
    expect(createSavedPlaces(storage).list.value).toEqual([{ ...second, name: 'East' }, { ...first, name: 'West', wind: 0 }]);
  });

  it.each(['event', 'before event', 'missing key'])('forgets a cleared list before the next write (%s)', when => {
    const storage = memoryStorage();
    const saved = createSavedPlaces(storage);
    const write = storage.setItem;
    const first = { name: 'Private', lat: 45, lon: 6 };
    saved.toggle(first);
    storage.setItem = () => { throw new Error('quota'); };
    saved.rename(first, 'Private renamed');
    saved.toggle({ name: 'Pending', lat: 45, lon: 7 });
    storage.setItem = write;
    storage.map.clear();
    if (when !== 'missing key') {
      storage.setItem(WIPE_KEY, 'wipe');
      storage.setItem(SAVED_PLACES_KEY, '[]');
    }
    if (when === 'event') {
      saved.reload({ key: null });
      expect(saved.sessionOnly).toBe(false);
      expect(saved.list.value).toEqual([]);
    }
    const next = { name: 'New', lat: 46, lon: 7 };
    saved.toggle(next);
    if (when === 'before event') saved.reload({ key: null });
    expect(saved.list.value).toEqual([next]);
    expect(createSavedPlaces(storage).list.value).toEqual([next]);
  });

  it('drops pending edits even when the list is empty both before and after a wipe', () => {
    const storage = memoryStorage({ [SAVED_PLACES_KEY]: '[]', [WIPE_KEY]: 'previous' });
    const saved = createSavedPlaces(storage);
    const write = storage.setItem;
    storage.setItem = () => { throw new Error('quota'); };
    saved.toggle({ name: 'Pending', lat: 45, lon: 7 });
    storage.setItem = write;
    storage.setItem(WIPE_KEY, 'next');
    const next = { name: 'New', lat: 46, lon: 7 };
    saved.toggle(next);
    expect(createSavedPlaces(storage).list.value).toEqual([next]);
  });

  it('signals tab-only edits with no storage', () => {
    const local = createSavedPlaces(null);
    local.toggle({ name: 'Winch', lat: 47, lon: 8 });
    expect(local.sessionOnly).toBe(true);
    expect(local.list.value).toHaveLength(1);
  });

  it.each(['legacy', 'blocked'])('warns when an unstar fails over the last readable list (%s)', mode => {
    const first = { name: 'Winch', lat: 45, lon: 6 };
    const storage = memoryStorage({ [mode === 'legacy' ? 'preview-favorite-sites' : SAVED_PLACES_KEY]: JSON.stringify([first]) });
    storage.setItem = () => { throw new Error('quota'); };
    const local = createSavedPlaces(storage);
    const read = storage.getItem;
    if (mode === 'blocked') storage.getItem = () => { throw new Error('blocked'); };
    local.toggle(first);
    expect(local.sessionOnly).toBe(true);
    storage.getItem = read;
    local.reload();
    expect(local.at(first)).toBeNull();
    expect(createSavedPlaces(storage).at(first)).toEqual(first);
  });

  it.each(['rename', 'remove'])('a failed sector estimate yields to another tab’s %s', action => {
    const first = { name: 'Winch', lat: 45, lon: 6, own: true as const };
    const storage = memoryStorage({ [SAVED_PLACES_KEY]: JSON.stringify([first]) });
    const local = createSavedPlaces(storage), other = createSavedPlaces(storage);
    const write = storage.setItem;
    storage.setItem = () => { throw new Error('quota'); };
    local.setWind(first, 3);
    expect(local.at(first)?.wind).toBe(3);
    storage.setItem = write;
    if (action === 'remove') other.toggle(first);
    else other.rename(first, 'Tow');
    local.reload();
    local.toggle({ name: 'Valley', lat: 46, lon: 7 });
    expect(createSavedPlaces(storage).at(first)?.name).toBe(action === 'remove' ? undefined : 'Tow');
  });

  it('does not remove a place another tab saved while this star still showed unsaved', () => {
    const storage = memoryStorage();
    const shown = createSavedPlaces(storage), other = createSavedPlaces(storage);
    other.toggle({ name: 'Theirs', lat: 46, lon: 7, own: true });
    expect(shown.list.value).toEqual([]);
    expect(shown.toggle({ name: 'Theirs', lat: 46, lon: 7, own: true })).toBe(true);
    expect(shown.list.value.map(place => place.name)).toEqual(['Theirs']);
  });

  it('keeps sectors for a place this tab still shows when storage no longer has it', () => {
    const storage = memoryStorage();
    const shown = createSavedPlaces(storage);
    shown.toggle({ name: 'Ridge', lat: 45, lon: 6, own: true });
    const other = createSavedPlaces(storage);
    other.toggle({ name: 'Ridge', lat: 45, lon: 6, own: true });
    shown.setWind({ lat: 45, lon: 6 }, 42);
    expect(shown.at({ lat: 45, lon: 6 })?.wind).toBe(42);
    expect(JSON.parse(storage.map.get(SAVED_PLACES_KEY)!)).toEqual([]);
  });

  it('fills sectors another tab left off the place', () => {
    const storage = memoryStorage();
    const shown = createSavedPlaces(storage), other = createSavedPlaces(storage);
    shown.holdWind({ lat: 45, lon: 6 }, 42);
    other.toggle({ name: 'Ridge', lat: 45, lon: 6, own: true });
    expect(shown.toggle({ name: 'Ridge', lat: 45, lon: 6, own: true })).toBe(true);
    expect(shown.at({ lat: 45, lon: 6 })?.wind).toBe(42);
  });

  it('names a rounded point from the coordinates it stores', () => {
    const saved = createSavedPlaces(memoryStorage());
    const raw = { lat: 45.812495, lon: 6.25123 };
    saved.toggle({ name: defaultName(raw), ...raw, own: true });
    const place = saved.at(raw);
    expect(place).toMatchObject({ lat: 45.8125, lon: 6.25123, name: defaultName({ lat: 45.8125, lon: 6.25123 }) });
  });

  it('replaces an own placeholder with the catalog launch', () => {
    const saved = createSavedPlaces(memoryStorage());
    saved.toggle({ name: defaultName({ lat: 45, lon: 6 }), lat: 45, lon: 6, own: true, wind: 9 });
    saved.adoptLaunch({ lat: 45, lon: 6 }, 'Col de la Forclaz');
    expect(saved.at({ lat: 45, lon: 6 })).toEqual({ name: 'Col de la Forclaz', lat: 45, lon: 6 });
  });

  it('applies sectors that arrived while the place was unsaved', () => {
    const saved = createSavedPlaces(memoryStorage());
    saved.holdWind({ lat: 45.81234, lon: 6.25123 }, 42);
    saved.toggle({ name: 'Ridge', lat: 45.81234, lon: 6.25123, own: true });
    expect(saved.at({ lat: 45.81234, lon: 6.25123 })?.wind).toBe(42);
  });

  it('re-reads storage before writing so another tab\'s saves survive, and keeps working when storage throws', () => {
    const storage = memoryStorage();
    const tabA = createSavedPlaces(storage), tabB = createSavedPlaces(storage);
    tabA.toggle({ name: 'From A', lat: 46, lon: 7, own: true });
    tabB.toggle({ name: 'From B', lat: 47, lon: 8, own: true });
    expect(tabB.list.value.map(place => place.name)).toEqual(['From B', 'From A']);

    const blocked = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); }
    };
    const mem = createSavedPlaces(blocked);
    expect(mem.toggle({ name: 'Memory only', lat: 45, lon: 6, own: true })).toBe(true);
    expect(mem.list.value).toHaveLength(1);
    mem.rename({ lat: 45, lon: 6 }, 'Still works');
    expect(mem.at({ lat: 45, lon: 6 })?.name).toBe('Still works');
  });
});
