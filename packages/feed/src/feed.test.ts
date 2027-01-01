import { deflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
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
import { wingFromSpeedKmh, XC_POLAR_PRESETS } from '@av/xc';
import {
  BESIDE,
  blank,
  covers,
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
  type SavedArea
} from './index.ts';

describe('a reading', () => {
  it('keeps its reason through every transformation', () => {
    expect(mapReading(ready(2), v => v * 2)).toEqual(ready(4));
    for (const reading of [LOADING, blank('offline'), unserved('wave')])
      expect(mapReading(reading, () => 1)).toBe(reading);
    expect([valueOf(ready(0)), valueOf(LOADING)]).toEqual([0, null]);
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
    const feed = waitingFeed();
    const {
      subscribe,
      beginDraw,
      endDraw,
      ahead,
      aheadLost,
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
    expect([online, finds, savesAreas, invented]).toEqual([true, ['launch'], true, undefined]);
    expect([subscribe(() => {})(), beginDraw(), endDraw(), retry()]).toEqual(Array(4).fill(undefined));
    expect([ahead(() => 1, 0), aheadLost]).toEqual([1, { any: 0, room: 0 }]);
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
