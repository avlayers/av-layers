import { describe, expect, it } from 'vitest';
import { createFixStore, formatFixAge, MAX_FIX_AGE_MS, type Fix } from './last-fix';

function storage(initial?: string) {
  const items = new Map<string, string>(initial ? [['av.fix.v1', initial]] : []);
  return { items, getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, value); }, removeItem: (key: string) => { items.delete(key); } };
}
const at = (atMs: number, accuracy = 30, lon = 6, lat = 45): Fix => ({ lon, lat, accuracy, atMs });

describe('last fix', () => {
  it('keeps the last known fix across visits, rounded to ~11 m, until forgotten', () => {
    const kept = storage();
    createFixStore(kept, () => 0).remember(at(0, 30, 6.123456789, 45.987654321));
    const later = createFixStore(kept, () => 60_000);
    expect(later.last()).toEqual(at(0, 30, 6.1235, 45.9877));
    later.forget();
    expect(kept.items.size).toBe(0);
  });

  it('ignores malformed entries and ones stamped ahead of the clock', () => {
    for (const raw of ['nope', '{"lon":6,"lat":95,"accuracy":1,"atMs":0}', '{"lon":"6","lat":45,"accuracy":1,"atMs":0}', '{"lon":6,"lat":45,"accuracy":1,"atMs":120000}']) {
      expect(createFixStore(storage(raw), () => 0).last()).toBeNull();
    }
  });

  it('expires fixes older than the max-age TTL on read and removes them from storage', () => {
    let nowMs = 1_000_000;
    const kept = storage();
    const store = createFixStore(kept, () => nowMs);
    store.remember(at(nowMs, 30, 6, 45));

    // At the TTL boundary the fix is still valid.
    nowMs += MAX_FIX_AGE_MS;
    expect(store.last()).toEqual(at(1_000_000, 30, 6, 45));

    // Past the TTL the in-memory fix expires and is purged from storage.
    nowMs += 1;
    expect(store.last()).toBeNull();
    expect(kept.items.size).toBe(0);

    // A months-old entry read cold from storage is also rejected and removed.
    const monthsOld = storage(JSON.stringify(at(1_000_000, 30, 6, 45)));
    expect(createFixStore(monthsOld, () => 1_000_000 + 60 * 86_400_000).last()).toBeNull();
    expect(monthsOld.items.size).toBe(0);

    // Refuses to store an already-expired fix.
    store.remember(at(1_000_000, 30, 6, 45));
    expect(store.last()).toBeNull();
    expect(kept.items.size).toBe(0);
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

  it('formats fix ages tersely', () => {
    const base = 10_000_000;
    const ages = [20_000, 60_000, 59 * 60_000 + 59_000, 3_600_000, 23 * 3_600_000, 48 * 3_600_000]
      .map(age => formatFixAge(at(base - age), base));
    expect(ages).toEqual(['just now', '1 min ago', '59 min ago', '1 h ago', '23 h ago', '2 d ago']);
  });

  it('keeps working in memory when storage throws', () => {
    const store = createFixStore({ getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); } }, () => 0);
    store.remember(at(0));
    expect(store.last()).toEqual(at(0));
  });
});
