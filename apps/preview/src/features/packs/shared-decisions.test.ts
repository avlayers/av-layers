import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Pack } from '@av/packs/store';
import type { PacksState } from '@av/packs/session';
import { createSavedPlaces } from '../sites/saved-places';
import { createStartup } from '../../app/startup';
import { offlineRoute } from '../../app/pack-wiring';
import { hasRoom } from '@av/packs/sizing';
import { frameBounds, statusOf } from './pack-panel';

// v1's outputs recorded before the decisions both apps share moved to `@av/packs` (#2456): the move must not change one.

const memory = (entries: Record<string, string> = {}, writable = true) => {
  const map = new Map(Object.entries(entries));
  return {
    map,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { if (!writable) throw new Error('quota'); map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); }
  };
};

afterEach(() => { vi.unstubAllGlobals(); });

describe('v1 pack decisions', () => {
  it('shapes saved places: rounds, wraps, renames a coordinate title on a rounding boundary, drops duplicates and bad entries', () => {
    const pin = memory({ 'av.places.v1': JSON.stringify([
      { name: 'Pin', lat: 45.812344, lon: 186.251234, own: true, wind: 6 },
      { name: '45.000°, 6.000°', lat: 45.0004999996, lon: 6.0004999996, own: true },
      { name: 'Dup', lat: 45.812341, lon: -173.748766 },
      { name: 'Far', lat: 86, lon: 0 }, { name: '  ', lat: 1, lon: 1 }, { name: 'Bad wind', lat: 2, lon: 2, wind: -1 }
    ]) });
    expect(createSavedPlaces(pin).list.peek()).toEqual([
      { name: 'Pin', lat: 45.81234, lon: -173.74877, own: true, wind: 6 },
      { name: '45.001°, 6.000°', lat: 45.0005, lon: 6.0005, own: true },
      { name: 'Bad wind', lat: 2, lon: 2 }
    ]);
    const legacy = memory({ 'preview-favorite-sites': JSON.stringify([{ name: 'Coronet Peak', lat: -44.926784, lon: 168.736123 }]) });
    expect(createSavedPlaces(legacy).list.peek()).toEqual([{ name: 'Coronet Peak', lat: -44.92678, lon: 168.73612 }]);
    expect([...legacy.map]).toEqual([['av.places.v1', '[{"name":"Coronet Peak","lat":-44.92678,"lon":168.73612}]']]);
    expect(createSavedPlaces(memory({ 'av.places.v1': '{bad' })).list.peek()).toEqual([]);
    const session = createSavedPlaces(memory({}, false));
    session.toggle({ name: 'Star', lat: 46.000004, lon: 7.000006 });
    expect(session.list.peek()).toEqual([{ name: 'Star', lat: 46, lon: 7.00001 }]);
    expect(session.sessionOnly).toBe(true);
  });

  it('reads recent sites as name and coordinates, unrounded, and nothing from bad JSON', () => {
    const recent = (raw: string) => createStartup('', memory({ 'preview-recent-sites': raw }), undefined, { reducedMotion: false, zone: 'UTC' }).preferences.recentSites();
    expect(recent(JSON.stringify([
      { name: 'A', lat: 1.234567, lon: 2, wind: 3 }, { name: '', lat: 1, lon: 1 }, { name: 'North', lat: 86, lon: 0 },
      { name: 'Text', lat: '1', lon: 2 }, { name: 'Edge', lat: -85, lon: 180 }, { name: 'Past', lat: 0, lon: 180.5 }, null
    ]))).toEqual([{ name: 'A', lat: 1.234567, lon: 2 }, { name: 'Edge', lat: -85, lon: 180 }]);
    expect(recent('{bad')).toEqual([]);
    expect(recent('{}')).toEqual([]);
  });

  it('migrates a kept route of 1 to the stored route once, by writing it', () => {
    const store = memory({ 'av.route.offline': '1', 'av.route.v1': 'enc' });
    vi.stubGlobal('localStorage', store);
    expect(offlineRoute()).toBe('enc');
    store.map.set('av.route.v1', 'new');
    expect(offlineRoute()).toBe('enc');
    expect([...store.map]).toEqual([['av.route.offline', 'enc'], ['av.route.v1', 'new']]);
    const empty = memory({ 'av.route.offline': '1' });
    vi.stubGlobal('localStorage', empty);
    expect(offlineRoute()).toBeNull();
    expect([...empty.map]).toEqual([]);
  });

  it('reads a pack active, waiting or stopped without a serving worker, and room as strictly less than free', () => {
    const pack = (id: string): Pack => ({ id, name: id, bounds: [0, 0, 1, 1], detail: [], createdAt: 0, builds: [] });
    const state = (patch: Partial<PacksState>): PacksState => ({ packs: [pack('a'), pack('b')], active: null, pass: null, busy: false, failed: null, usage: null, quota: null, persisted: null, ...patch });
    const running = state({ active: { id: 'a', done: 1, total: 2 }, busy: true });
    expect([statusOf(pack('a'), running), statusOf(pack('b'), running), statusOf(pack('b'), state({}))]).toEqual(['active', 'waiting', 'stopped']);
    const size = { map: 30, weather: 20, headroom: 10 };
    expect([hasRoom(size, 40, 100), hasRoom(size, 40, 99), hasRoom(size, 39, 100), hasRoom(size, null, 100), hasRoom(size, 40, null), hasRoom(null, 100, 100)])
      .toEqual([false, false, true, true, true, true]);
  });

  it('bounds a frame up to 250 km a side, across the antimeridian', () => {
    const at = (width: number, height: number, degPerPx: number, lon0 = 0) => {
      const map = { getContainer: () => ({ getBoundingClientRect: () => ({ left: 10, top: 20 }) }), unproject: ([x, y]: [number, number]) => ({ lng: lon0 + x * degPerPx, lat: (height / 2 - y) * degPerPx }) };
      const frame = { getBoundingClientRect: () => ({ left: 10, top: 20, right: 10 + width, bottom: 20 + height, width }) };
      return frameBounds(map as never, frame as never);
    };
    const km = 6_371_008.8 * Math.PI / 180 / 1000;
    expect(at(50, 100, 250 / km / 100)).toEqual([0, -1.1241504546556724, 1.1241504546556724, 1.1241504546556724]);
    expect(at(50, 100, 250.001 / km / 100)).toBeNull();
    expect(at(0.5, 100, 0.01)).toBeNull();
    expect(at(80, 60, 0.01, 179.7)).toEqual([179.7, -0.3, -179.5, 0.3]);
  });
});
