import { describe, expect, it, vi } from 'vitest';
import {
  BESIDE,
  blank,
  covers,
  GAPS,
  LOADING,
  mapReading,
  pending,
  reaches,
  ready,
  unserved,
  valueOf,
  type Feed,
  type KeptArea
} from './index.ts';

describe('a reading', () => {
  it('carries its reason through every change', () => {
    expect(mapReading(ready(2), v => v * 2)).toEqual(ready(4));
    for (const reading of [LOADING, blank('offline'), unserved('landings')])
      expect(mapReading(reading, () => 1)).toBe(reading);
    expect([valueOf(ready(0)), valueOf(LOADING)]).toEqual([0, null]);
  });
  it('names every gap in a sentence', () => {
    for (const [id, says] of Object.entries(GAPS)) expect(says.length, id).toBeGreaterThan(20);
  });
});
describe('an area on the phone', () => {
  it('covers its box, or the ground beside its line', () => {
    expect([covers({ box: [0, 0, 10, 10] }, [5, 5]), covers({ box: [0, 0, 10, 10] }, [11, 5])]).toEqual([true, false]);
    const line = {
      line: [
        [0, 0],
        [1000, 0],
        [1000, 1000]
      ] as const
    };
    expect([
      covers(line, [500, BESIDE - 1]),
      covers(line, [500, BESIDE + 1]),
      covers(line, [1000 + BESIDE - 1, 900])
    ]).toEqual([true, false, true]);
  });
  it('shows only the days it holds, and only once it is whole', () => {
    const area: KeptArea = {
      id: 'a',
      name: '',
      extent: { box: [0, 0, 1, 1] },
      bytes: 1,
      made: 1e12,
      days: 2,
      share: 1,
      stopped: false
    };
    expect([
      reaches(area, 1e12 + 86_400_000),
      reaches(area, 1e12 + 3 * 86_400_000),
      reaches({ ...area, share: 0.9 }, 1e12)
    ]).toEqual([true, false, false]);
  });
});
describe('a feed on its way', () => {
  it('says loading at every door, then becomes the real one and tells', async () => {
    let come!: (feed: Feed) => void;
    const feed = pending(
      new Promise(done => {
        come = done;
      }),
      () => 0
    );
    const told = vi.fn();
    const listeners = new Set<() => void>();
    feed.subscribe(told);
    expect([feed.runs({ lat: 0, lon: 0 }), feed.landings([0, 0, 1, 1])]).toEqual([LOADING, LOADING]);
    expect(feed.clock({ lat: 0, lon: 0 }).zone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    come({
      subscribe: (listener: () => void) => {
        listeners.add(listener);
        return () => {};
      },
      runs: () => ready([]),
      finds: ['town']
    } as unknown as Feed);
    await vi.waitFor(() => expect(told).toHaveBeenCalledTimes(1));
    expect([feed.runs({ lat: 0, lon: 0 }), feed.finds]).toEqual([ready([]), ['town']]);
    for (const listener of listeners) listener();
    expect(told).toHaveBeenCalledTimes(2);
  });
});
