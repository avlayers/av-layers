import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { peakNetClimbMps } from '@av/contracts/units';
import { CLOUD_CUMULUS, CLOUD_TIER_SHIFT } from '@av/contracts/wind-data';
import { call, facts, latLon, type Call, type Spot } from '@av/pilot';
import { windAt, type Hour, type Level } from '@av/sky';
import { LOOSE } from '../../../../pilot/test/limits.ts';
import { CLEAR, noon, slope } from '../../../../pilot/test/noon.ts';
import { answerOf, evenLift, evenly, mapSourceWith } from '../../../test/mapsource.ts';
import type { Standing } from '../../feed.ts';
import { blank, LOADING, ready, valueOf, type Reading } from '../../reading.ts';
import { standIn } from '../../standin.ts';
import { nativeGrid } from '../cells.ts';
import type { Column } from './column.ts';
import type { Columns } from './columns.ts';
import { createHours, hourAt, type Readers } from './hours.ts';
import type { MapSource } from './source.ts';
import type { Winds } from './winds.ts';

const level = (z: number, u: number, v = 0): Level => ({ z, temp: null, dew: null, u, v, up: null });
const LIFT: Hour['lift'] = { top: 2700, climb: 2, base: 2700, cloudTop: null, clouds: 'cumulus' };

describe('an hour from the tiles', () => {
  /* a slope at 1,500 m, over ground of the model at 1,200 m */
  const WINDS: Winds = { ground: 1500, low: [2, 0], levels: [level(1520, 4), level(1600, 6), level(1750, 7.5)] };
  const TILES: Readers = {
    winds: () => WINDS,
    bands: ground => ({ low: ground + 2000, mid: ground + 6000 }),
    gust: () => 7,
    rain: () => 0.2,
    storm: () => 1,
    cover: () => 0.4,
    lowCover: () => 0.3,
    lift: () => LIFT
  };
  const COLUMN: Column = { ground: 1200, sight: 9000, mid: 0.6, checks: () => ({ risks: null, stars: 3 }) };
  const when = { at: 7, hour: 13, validAt: 6 };
  const read = (more: Partial<Readers> = {}, place: Partial<Standing> = {}, column: Column | null = COLUMN) =>
    hourAt({ ...TILES, ...more }, when, { lat: 47, lon: 11, ...place }, column)!;
  it('has the values of the tiles and of the column, and null for values that they do not have', () => {
    expect(read()).toEqual({
      ...when,
      ...{ rough: null, ground: 1200, pressure: null, temp: null, dew: null, u: 2, v: 0 },
      ...{ gust: 7, rain: 0.2, storm: 1, risks: null, cape: null, stars: 3, sight: 9000 },
      cover: { all: 0.4, low: 0.3, mid: 0.6, high: null },
      bands: { low: 3200, mid: 7200 },
      lift: LIFT,
      levels: WINDS.levels
    });
    expect(read({ winds: () => null })).toBeNull();
  });
  it('gives the rain and the gusts at the place to the checks of the forecast', () => {
    const checks = vi.fn(COLUMN.checks);
    read({}, {}, { ...COLUMN, checks });
    expect(checks.mock.calls).toEqual([[{ rain: 0.2, gust: 7 }]]);
  });
  it('has the 10 m wind near the ground of the model, also above the real one', () => {
    const over = (ground: number) => read({}, {}, { ...COLUMN, ground });
    expect(windAt(over(1200), 1202)).toMatchObject({ speed: 2, from: 270 });
    /* no level is added below those of the tiles */
    expect(read({}, { alt: 1400 }).levels).toEqual(WINDS.levels);
    /* the first wind of the tiles is above the ground of the model */
    const winds = { ...WINDS, levels: [level(2000, 10)] };
    expect(windAt(read({ winds: () => winds }, {}, { ...COLUMN, ground: 1800 }), 1530)).toMatchObject({ speed: 2 });
  });
  it('has the stronger wind below the winds of the tiles if the ground of the model is not known', () => {
    const at = (alt: number, low = WINDS.low) =>
      windAt(read({ winds: () => ({ ...WINDS, low }) }, { alt }, null), alt + 30)!.speed;
    expect([at(1500), at(1400), at(1400, [-9, 0])]).toEqual([expect.closeTo(4.25), 4, 9]);
  });
  it('has a cloud base at the ground of the model or above it', () => {
    const lift = { ...LIFT, base: 1100 };
    const base = (column: Column | null) => read({ lift: () => lift }, {}, column).lift.base;
    expect([base(COLUMN), base(null)]).toEqual([1200, 1100]);
  });
});

describe('the hours of a view', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  const box = [195_000, 129_000, 196_000, 130_000] as const;
  const PLACE = latLon([195_400, 129_400]);
  const LAYERS = {
    'precip-rate': evenly(1),
    'cloud-cover-low': evenly(30),
    'thermal-velocity': evenly(2),
    'surface-lcl-msl': evenly(2100, CLOUD_CUMULUS << CLOUD_TIER_SHIFT)
  };
  const NO_COLUMNS: ReturnType<Columns> = { at: () => null, lack: null };
  const answered = (more: Parameters<typeof mapSourceWith>[0] = {}, columns = NO_COLUMNS) => {
    const { maps } = mapSourceWith({
      ground: 1200,
      wind: height => (height === 'surface' ? [4, 0] : [9, 0]),
      layers: LAYERS,
      lift: evenLift(2600, 1400),
      ...more
    });
    const hours = createHours(maps, () => columns);
    const { frame } = valueOf(maps.viewAt(box, 0, { model: null }))!;
    return answerOf(() => hours({ box, step: 0, frame, places: [], repeat() {} }));
  };
  it('are read from the tiles', async () => {
    const hour = valueOf(await answered())!(PLACE)!;
    expect(hour).toMatchObject({ ground: 1200, u: 4, rain: 1, cover: { all: null, low: 0.3 } });
    expect(hour.lift).toMatchObject({ top: 2100, base: 2100, clouds: 'cumulus' });
    expect(hour.lift.climb).toBeCloseTo(peakNetClimbMps(2)!, 0);
    const heights = [1220, 1300, 1450, 1700, 2200, 2700, 3200, 4200];
    expect(hour.levels.map(({ z, u }) => [z, u])).toEqual(heights.map(z => [z, 9]));
  });
  it('checks the tile run before a partial hour stands in', async () => {
    const { maps } = mapSourceWith({ layers: LAYERS, ground: 1200, wind: () => [4, 0] });
    const { frame } = valueOf(maps.viewAt(box, 0, { model: null }))!;
    const isWithdrawn = vi.fn(() => false);
    const source = { ...frame, run: { ...frame.run, isWithdrawn } };
    const hours = createHours(maps, () => ({ ...NO_COLUMNS, lack: LOADING }));
    const found = await answerOf(() => hours({ box, step: 0, frame: source, places: [], repeat() {} }));
    const hour = valueOf(found)!(PLACE);
    expect(standIn(hour)?.u).toBe(4);
    isWithdrawn.mockReturnValue(true);
    expect(standIn(hour)).toBeUndefined();
  });
  it('of a wide map are read from its coarse tiles', async () => {
    const { maps } = mapSourceWith({ layers: LAYERS, lift: evenLift(2600, 1400) });
    const { frame } = valueOf(maps.viewAt(box, 0, { model: null }))!;
    const resolutionAt = async (step: number): Promise<number> => {
      const seen: number[] = [];
      const layer: MapSource['layer'] = (id, at, ...how) => {
        seen.push(at.view.metresPerPixel(nativeGrid(frame.run.build)!));
        return maps.layer(id, at, ...how);
      };
      const hours = createHours({ ...maps, layer }, () => NO_COLUMNS);
      await answerOf(() => hours({ box, step, frame, places: [], repeat() {} }));
      return seen[0]!;
    };
    const [fine, coarse] = [await resolutionAt(0), await resolutionAt(4000)];
    expect(coarse / fine).toBeGreaterThanOrEqual(2);
  });
  it('do not know the values of a layer that failed, and request it again', async () => {
    const failed = { ...LAYERS, 'precip-rate': new Error('503'), 'surface-lcl-msl': new Error('503') };
    const answer = await answered({ layers: failed });
    expect(answer).toMatchObject({ state: 'ready', rest: blank('failed') });
    expect(valueOf(answer)!(PLACE)).toMatchObject({ rain: null, storm: null, u: 4, lift: { clouds: null } });
    /* not the same as no lift */
    expect(valueOf(await answered({ lift: null }))!(PLACE)!.lift).toMatchObject({ top: null, climb: null });
  });
  it('tell what is missing in the columns', async () => {
    expect(await answered({}, { ...NO_COLUMNS, lack: blank('failed') })).toMatchObject({ rest: blank('failed') });
  });
  it('are still loading at places outside of the view that is shown in the meantime', () => {
    const { maps } = mapSourceWith({});
    const { frame } = valueOf(maps.viewAt(box, 0, { model: null }))!;
    const at = (rest: Reading<never>) => {
      const read = (() => ready({ winds: () => null }, rest)) as unknown as MapSource['read'];
      const hours = createHours({ ...maps, read, hourOf: () => 13 }, () => NO_COLUMNS);
      return valueOf(hours({ box, step: 0, frame, places: [], repeat() {} }))!(PLACE);
    };
    expect([at(LOADING), at(blank('failed'))]).toEqual([undefined, null]);
  });
  it('fail without winds', async () => {
    expect(await answered({ state: 'unavailable' })).toEqual(blank('failed'));
  });
});

/** The values of the tiles for an hour, the same at every place, and its column. */
function tilesOf(hour: Hour): Readers {
  const heights = [20, 100, 250, 500, 1000, 1500, 2000, 3000];
  const levels = heights.map(height => {
    const z = hour.ground + height;
    const { u, v } = windAt(hour, z)!;
    return level(z, u, v);
  });
  const { base, clouds, top, climb } = hour.lift;
  return {
    winds: () => ({ ground: hour.ground, low: [hour.u!, hour.v!], levels }),
    bands: () => hour.bands,
    gust: () => hour.gust,
    rain: () => hour.rain,
    storm: () => hour.storm,
    cover: () => hour.cover.all,
    lowCover: () => hour.cover.low,
    lift: () => ({ base, clouds, climb, cloudTop: null, top })
  };
}
const columnOf = ({ ground, sight, cover, risks, stars }: Hour): Column => ({
  ...{ ground, sight, mid: cover.mid },
  checks: () => ({ risks, stars })
});
describe('a mark on the map', () => {
  const callOf = (hour: Hour, spot: Spot): Call => call(facts(hour, spot), spot, LOOSE, CLEAR);
  it('has the same verdict as the page of the launch, and is not complete without the column of the model', () => {
    const [hour, spot] = [noon(), slope()];
    const mark = (column: Column | null) => callOf(hourAt(tilesOf(hour), hour, spot, column)!, spot);
    expect([mark(columnOf(hour)), callOf(hour, spot), mark(null)]).toMatchObject([
      { verdict: 'ok', soft: false },
      { verdict: 'ok', soft: false },
      { verdict: 'ok', soft: true }
    ]);
  });
});
