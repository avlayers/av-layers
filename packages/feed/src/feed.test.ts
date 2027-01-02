import { deflateRawSync } from 'node:zlib';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { DEFAULT_XC_POLAR, XC_POLARS, XC_ROUTE_MODES } from '@av/contracts/layers';
import {
  decodeXcTile,
  encodeXcKm,
  encodeXcTile,
  XC_CELL_COVERED,
  XC_CELL_LAND,
  XC_FRAME_DAYLIGHT,
  XC_OVERVIEW_ZOOM,
  XC_POLAR_SPEEDS_KMH
} from '@av/contracts/xc-file';
import type { SyncPolicy as PackPolicy } from '@av/packs/policy';
import type { PackStatus } from '@av/packs/status';
import { xy, type Box } from '@av/pilot';
import { wingFromSpeedKmh, XC_POLAR_PRESETS } from '@av/xc';
import {
  BESIDE,
  blank,
  boundsOf,
  hasFailed,
  preparing,
  tooLongKm,
  LOADING,
  mapReading,
  reaches,
  ready,
  unserved,
  valueOf,
  waitingFeed,
  XC_MODES_LIST,
  XC_POLAR_WINGS,
  XC_POLARS_LIST,
  type AreaStatus,
  type SavedArea,
  type SyncPolicy
} from './index.ts';

describe('a reading', () => {
  it('keeps its reason through every transformation', () => {
    expect(mapReading(ready(2), v => v * 2)).toEqual(ready(4));
    for (const reading of [LOADING, blank('offline'), unserved('wave')])
      expect(mapReading(reading, () => 1)).toBe(reading);
    expect([valueOf(ready(0)), valueOf(LOADING)]).toEqual([0, null]);
  });
  it('that is preparing is its own reason, not a failure', () => {
    expect(preparing()).toEqual({ state: 'blank', why: 'preparing' });
    expect([hasFailed(preparing()), hasFailed(ready(1, preparing())), hasFailed(blank('failed'))]).toEqual([
      false,
      false,
      true
    ]);
    // @ts-expect-error only preparing() makes one
    blank('preparing');
  });
});
describe('a saved area', () => {
  it('has the statuses and update settings of `@av/packs`', () => {
    expectTypeOf<AreaStatus>().toEqualTypeOf<PackStatus>();
    expectTypeOf<SyncPolicy>().toEqualTypeOf<PackPolicy>();
  });
  const DAY = 86_400_000;
  const area = (extent: SavedArea['extent'], box: Box | null = [0, 0, 1000, 1000], models = ['gfs']): SavedArea => ({
    id: 'a',
    name: '',
    extent,
    status: 'whole',
    progress: null,
    heldFor: model => (box && (model === null || models.includes(model)) ? { box } : null),
    made: 1e12,
    until: 1e12 + 2 * DAY,
    cycle: null,
    retained: false,
    map: true,
    windgrams: 0,
    routeDays: null,
    follows: null
  });
  it('reaches the held box, or beside the line inside it, for its days', () => {
    const box = area({ box: [0, 0, 10, 10] });
    const line = area({
      line: [
        [0, 0],
        [1000, 0],
        [1000, 1000]
      ]
    });
    expect([
      reaches(box, 'gfs', [5, 5], 1e12),
      reaches(box, 'gfs', [1001, 5], 1e12),
      reaches(line, 'gfs', [500, BESIDE - 1], 1e12),
      reaches(line, 'gfs', [500, BESIDE + 1], 1e12),
      reaches(line, 'gfs', [1000 - BESIDE + 1, 900], 1e12)
    ]).toEqual([true, false, true, false, true]);
    expect(
      [1e12 - DAY, 1e12 - DAY - 1, 1e12 + 2 * DAY - 1, 1e12 + 2 * DAY].map(ms => reaches(box, null, [5, 5], ms))
    ).toEqual([true, false, true, false]);
  });
  it('reaches nothing for a model it does not hold, or without a held box', () => {
    expect([
      reaches(area({ box: [0, 0, 10, 10] }), 'icon-eu', [5, 5], 1e12),
      reaches(area({ box: [0, 0, 10, 10] }, null), null, [5, 5], 1e12),
      reaches({ ...area({ box: [0, 0, 10, 10] }), made: null }, null, [5, 5], 1e12)
    ]).toEqual([false, false, false]);
  });
  it('draws the old box while a moved area refills', () => {
    const moved = area({ box: [500, 500, 600, 600] }, [0, 0, 10, 10]);
    expect([reaches(moved, 'gfs', [5, 5], 1e12), reaches(moved, 'gfs', [550, 550], 1e12)]).toEqual([true, false]);
  });
  it('has its bounds in degrees, east below west over the antimeridian', () => {
    const [x, y] = xy(0, 180);
    const [west, south, east, north] = boundsOf([x - 10, y - 10, x + 10, y + 10]);
    expect([west, east]).toEqual([expect.closeTo(179.99, 2), expect.closeTo(-179.99, 2)]);
    expect(south).toBeLessThan(0);
    expect(north).toBeGreaterThan(0);
    expect(tooLongKm({ box: [x - 10, y - 10, x + 10, y + 10] })).toBeNull();
  });
  it('downloads a frame up to 250 km on its longer side, rounding a longer one up, and any route', () => {
    const frame = (degrees: number): SavedArea['extent'] => {
      const [x0, y0] = xy(46 + degrees / 2, 11);
      const [x1, y1] = xy(46 - degrees / 2, 11.1);
      return { box: [x0, y0, x1, y1] };
    };
    expect([
      tooLongKm(frame(2.2)),
      tooLongKm(frame(2.3)),
      tooLongKm({
        line: [
          [0, 0],
          [1e6, 0]
        ]
      })
    ]).toEqual([null, 256, null]);
  });
});
describe('the feed before the live one has loaded', () => {
  it('returns loading for everything, uses the clock of the device, and is not a sample', () => {
    const feed = waitingFeed();
    const {
      subscribe,
      beginDraw,
      endDraw,
      ahead,
      aheadLost,
      canCompare,
      canPrime,
      retry,
      online,
      clock,
      finds,
      savesAreas,
      invented,
      ...doors
    } = feed;
    const ask = Object.values(doors) as unknown as readonly (() => unknown)[];
    expect(ask.map(source => source())).toEqual(ask.map(() => LOADING));
    expect(clock({ lat: 0, lon: 0 }).zone).toBe(Intl.DateTimeFormat().resolvedOptions().timeZone);
    expect([online, finds, savesAreas, invented]).toEqual([true, ['launch'], false, undefined]);
    expect([subscribe(() => {})(), beginDraw(), endDraw(), retry()]).toEqual(Array(4).fill(undefined));
    expect([ahead(() => 1, 0), aheadLost, canCompare, canPrime]).toEqual([1, { any: 0, room: 0 }, true, true]);
  });
});
describe('XC polar presets parity', () => {
  it('derives feed polars and full-bar wings from contracts in lockstep with the solver', async () => {
    expect(XC_POLARS_LIST).toEqual(['pg-club', 'pg-sport', 'pg-comp', 'hang-glider']);
    expect(XC_POLARS_LIST).toBe(XC_POLARS);
    expect(DEFAULT_XC_POLAR).toBe('pg-sport');
    expect(XC_POLARS_LIST[1]).toBe(DEFAULT_XC_POLAR);
    expect(XC_MODES_LIST).toBe(XC_ROUTE_MODES);
    expect(Object.keys(XC_POLAR_WINGS)).toEqual([...XC_POLARS]);

    for (const id of XC_POLARS) {
      const solver = XC_POLAR_PRESETS[id];
      const wing = XC_POLAR_WINGS[id];
      expect(solver.trimSpeedKmh).toBe(XC_POLAR_SPEEDS_KMH[id]);
      expect(wingFromSpeedKmh(XC_POLAR_SPEEDS_KMH[id])).toEqual(solver);
      expect(solver.cruiseCapMps).toBeCloseTo(solver.maxSpeedKmh / 3.6, 12);
      expect(wing.speed).toBeCloseTo(solver.maxSpeedKmh / 3.6, 12);
      expect(wing.speed / wing.ratio + wing.sink).toBeCloseTo(solver.maxSpeedSinkMps, 12);
    }

    const openCodes = XC_POLARS_LIST.map((_, p) => new Uint8Array(4).fill(encodeXcKm(40 + p * 20)));
    const closedCodes = XC_POLARS_LIST.map((_, p) => new Uint8Array(4).fill(encodeXcKm(20 + p * 15)));
    const raw = encodeXcTile({
      model: 'gfs',
      buildId: '20261227T060000Z-parity',
      z: XC_OVERVIEW_ZOOM,
      x: 0,
      y: 0,
      bounds: [-10, 40, 10, 50],
      columns: 2,
      rows: 2,
      frames: ['f001'],
      activeFrames: [0],
      polars: XC_POLARS_LIST,
      cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND),
      frameFlags: new Uint8Array(4).fill(XC_FRAME_DAYLIGHT),
      openCodes,
      closedCodes
    });
    const decoded = await decodeXcTile(deflateRawSync(raw));
    expect(decoded.polars).toEqual(XC_POLARS_LIST);
    expect(decoded.polars[1]).toBe(DEFAULT_XC_POLAR);
    expect(decoded.openCodes.map(plane => [...plane])).toEqual(openCodes.map(plane => [...plane]));
    expect(decoded.closedCodes.map(plane => [...plane])).toEqual(closedCodes.map(plane => [...plane]));
  });
});
