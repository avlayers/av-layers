import { describe, expect, it } from 'vitest';
import {
  BESIDE,
  blank,
  covers,
  GAPS,
  LOADING,
  mapReading,
  reaches,
  ready,
  unserved,
  valueOf,
  waitingFeed,
  type SavedArea
} from './index.ts';

describe('a reading', () => {
  it('keeps its reason through every transformation', () => {
    expect(mapReading(ready(2), v => v * 2)).toEqual(ready(4));
    for (const reading of [LOADING, blank('offline'), unserved('landings')])
      expect(mapReading(reading, () => 1)).toBe(reading);
    expect([valueOf(ready(0)), valueOf(LOADING)]).toEqual([0, null]);
  });
  it('has a sentence for every gap', () => {
    for (const [id, says] of Object.entries(GAPS)) expect(says.length, id).toBeGreaterThan(20);
  });
});
describe('a saved area', () => {
  it('covers its box, or the surroundings of its line', () => {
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
  it('is used only for its days, and only when it is complete', () => {
    const area: SavedArea = {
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
describe('the feed before the live one has loaded', () => {
  it('returns loading for everything, uses the clock of the device, and is not a sample', () => {
    const feed = waitingFeed(() => 0);
    const { subscribe, beginDraw, retry, online, clock, finds, invented, ...doors } = feed;
    const ask = Object.values(doors) as unknown as readonly (() => unknown)[];
    expect(ask.map(source => source())).toEqual(ask.map(() => LOADING));
    expect(clock({ lat: 0, lon: 0 }).zone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect([online, finds, invented]).toEqual([true, ['launch'], undefined]);
    expect([subscribe(() => {})(), beginDraw(), retry()]).toEqual([undefined, undefined, undefined]);
  });
});
