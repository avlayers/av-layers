import { describe, expect, it } from 'vitest';
import { createFixStore, type Fix } from './last-fix';

function storage(initial?: string) {
  const items = new Map<string, string>(initial ? [['av.fix.v1', initial]] : []);
  return { items, getItem: (key: string) => items.get(key) ?? null, setItem: (key: string, value: string) => { items.set(key, value); }, removeItem: (key: string) => { items.delete(key); } };
}
const at = (atMs: number, accuracy = 30, lon = 6, lat = 45): Fix => ({ lon, lat, accuracy, atMs });

describe('last fix', () => {
  it('keeps a fix across visits for 10 minutes, then erases it', () => {
    let nowMs = 0;
    const kept = storage();
    createFixStore(kept, () => nowMs).remember(at(0, 30, 6.123456789, 45.987654321));
    const later = createFixStore(kept, () => nowMs);
    nowMs = 599_000;
    expect(later.recent()).toEqual(at(0, 30, 6.1235, 45.9877));
    nowMs = 600_000;
    expect(later.recent()).toBeNull();
    expect(kept.items.size).toBe(0);
  });

  it('ignores malformed or future entries', () => {
    for (const raw of ['nope', '{"lon":6,"lat":95,"accuracy":1,"atMs":0}', '{"lon":"6","lat":45,"accuracy":1,"atMs":0}', '{"lon":6,"lat":45,"accuracy":1,"atMs":120000}']) {
      expect(createFixStore(storage(raw), () => 0).recent()).toBeNull();
    }
  });

  it('keeps whichever fix places the pilot tighter now', () => {
    let nowMs = 0;
    const store = createFixStore(storage(), () => nowMs);
    store.remember(at(0, 20));
    store.remember(at(0, 40_000, 7));
    expect(store.recent()?.lon).toBe(6);
    nowMs = 240_000;
    store.remember(at(240_000, 100, 8));
    expect(store.recent()?.lon).toBe(8);
  });

  it('keeps working in memory when storage throws', () => {
    const store = createFixStore({ getItem: () => { throw new Error('blocked'); }, setItem: () => { throw new Error('full'); } }, () => 0);
    store.remember(at(0));
    expect(store.recent()).toEqual(at(0));
  });
});
