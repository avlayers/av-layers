import { describe, expect, it } from 'vitest';
import { createFixStore, type Fix } from './last-fix';

function storage(initial?: string) {
  const items = new Map<string, string>(initial ? [['av.fix.v1', initial]] : []);
  return { items, getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, value); }, removeItem: (key: string) => { items.delete(key); } };
}
const at = (atMs: number, accuracy = 30, lon = 6, lat = 45): Fix => ({ lon, lat, accuracy, atMs });

describe('last fix', () => {
  it('keeps the last known fix across visits, rounded to ~11 m, until forgotten', () => {
    const kept = storage();
    createFixStore(kept).remember(at(0, 30, 6.123456789, 45.987654321));
    const later = createFixStore(kept);
    expect(later.last()).toEqual(at(0, 30, 6.1235, 45.9877));
    later.forget();
    expect(kept.items.size).toBe(0);
  });

  it('ignores malformed entries and ones stamped ahead of the clock', () => {
    for (const raw of ['nope', '{"lon":6,"lat":95,"accuracy":1,"atMs":0}', '{"lon":"6","lat":45,"accuracy":1,"atMs":0}', '{"lon":6,"lat":45,"accuracy":1,"atMs":120000}']) {
      expect(createFixStore(storage(raw), () => 0).last()).toBeNull();
    }
  });

  it('keeps a newer fix, unless it is wide where the held one is on screen', () => {
    const store = createFixStore(storage(), () => 10_000);
    store.remember(at(1_000, 20));
    store.remember(at(0, 10, 7));
    expect(store.last()?.lon).toBe(6);
    store.remember(at(2_000, 40_000, 6.1));
    expect(store.last()?.lon).toBe(6);
    // A wide fix 300 km away means the pilot moved.
    store.remember(at(2_500, 40_000, 10));
    expect(store.last()?.lon).toBe(10);
    store.remember(at(3_000, 500, 8));
    expect(store.last()?.lon).toBe(8);
  });

  it('keeps working in memory when storage throws', () => {
    const store = createFixStore({ getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); } });
    store.remember(at(0));
    expect(store.last()).toEqual(at(0));
  });
});
