import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FieldMosaic, LiftMosaic } from '@av/client';
import { STATUS_NO_LIFT, STATUS_UNAVAILABLE, SUPPORT_CLOUD_CAPPED, SUPPORT_OVERDEVELOPED } from '@av/contracts/layers';
import {
  CLOUD_BLUE,
  CLOUD_CUMULUS,
  CLOUD_MAYBE,
  CLOUD_SPREADS,
  CLOUD_TIER_SHIFT,
  WIND_HEIGHTS
} from '@av/contracts/wind-data';
import { call, callText, DEFAULT_LIMITS, facts, kmh, latLon, type Call, type Spot } from '@av/pilot';
import { windAt, type Hour, type Level } from '@av/air';
import { LOOSE } from '../../../../pilot/test/limits.ts';
import { blow, CLEAR, noon, slope } from '../../../../pilot/test/noon.ts';
import { answerOf, evenLift, evenly, mapSourceWith } from '../../../test/mapsource.ts';
import type { Standing } from '../../feed.ts';
import { blank, LOADING, ready, valueOf, type Reading } from '../../reading.ts';
import { standIn } from '../../standin.ts';
import { climbOf } from '../air.ts';
import { nativeGrid } from '../cells.ts';
import type { Column } from './column.ts';
import type { Columns } from './columns.ts';
import { createHours, hourAt, type Readers } from './hours.ts';
import type { MapSource } from './source.ts';
import type { Wind, Winds } from './winds.ts';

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
      ...{ rough: 'nearby', ground: 1200, pressure: null, temp: null, dew: null, u: 2, v: 0 },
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
    const requested: Array<Parameters<MapSource['surfaceWinds']>[1]> = [];
    const { maps } = mapSourceWith({
      ground: 1200,
      wind: height => (height === 'surface' ? [4, 0] : [9, 0]),
      layers: LAYERS,
      lift: evenLift(2600, 1400)
    });
    const surfaceWinds: MapSource['surfaceWinds'] = (view, options, signal, hold) => {
      requested.push(options);
      return maps.surfaceWinds(view, options, signal, hold);
    };
    const hours = createHours({ ...maps, surfaceWinds }, () => NO_COLUMNS);
    const { frame } = valueOf(maps.viewAt(box, 0, { model: null }))!;
    const hour = valueOf(await answerOf(() => hours({ box, step: 0, frame, places: [], repeat() {} })))!(PLACE)!;
    expect(requested).toEqual([{ heights: WIND_HEIGHTS.slice(0, -1), withGround: true, isAveraged: true }]);
    expect(hour).toMatchObject({ ground: 1200, u: 4, rain: 1, cover: { all: null, low: 0.3 } });
    expect(hour.lift).toMatchObject({ top: 2100, base: 2100, clouds: 'cumulus' });
    expect(hour.lift.climb).toBeCloseTo(climbOf(2), 0);
    const heights = WIND_HEIGHTS.slice(0, -1).map(height => 1200 + height);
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
  const heights = WIND_HEIGHTS.slice(0, -1);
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
  const BOX = [195_000, 129_000, 196_000, 130_000] as const;
  const PLACE = latLon([195_400, 129_400]);

  it('has the same verdict as the page of the launch, qualified as approximate from overview tiles', () => {
    const [hour, spot] = [noon(), slope()];
    const mark = (column: Column | null) => callOf(hourAt(tilesOf(hour), hour, spot, column)!, spot);
    expect([mark(columnOf(hour)), callOf(hour, spot), mark(null)]).toMatchObject([
      { verdict: 'ok', soft: true, reason: 'nearby' },
      { verdict: 'ok', soft: false, reason: null },
      { verdict: 'ok', soft: true, reason: 'storm-unchecked' }
    ]);
  });

  it('qualifies spatial averaging reversal and unplaced low cloud while preserving vetoes and missing data (#1912)', () => {
    /* Synthetic control #2: 2×2 terrain block at 1,000 m, NE launch in SW 12 km/h and 3 cells in NE 20 km/h -> mean NE 12 km/h */
    const spot = slope({ lat: PLACE.lat, lon: PLACE.lon, alt: 1000, faces: 45, sectors: [1, 2, 1, 0, 0, 0, 0, 0] });
    const [sw12, ne20] = [blow(225, 12), blow(45, 20)];
    const meanU = (sw12.u + 3 * ne20.u) / 4;
    const meanV = (sw12.v + 3 * ne20.v) / 4;
    const point = noon({ from: 225, speed: 12, aloft: 12, aloftFrom: 225, gust: kmh(24), ground: 1000 });
    const overviewBase = { ...point, u: meanU, v: meanV };
    const meanTiles: Readers = {
      ...tilesOf(overviewBase),
      winds: () => ({
        ground: 1000,
        low: [meanU, meanV],
        levels: WIND_HEIGHTS.slice(0, -1).map(h => level(1000 + h, meanU, meanV))
      })
    };
    const col = columnOf(point);
    const judgeDefault = (h: Hour) => call(facts(h, spot), spot, DEFAULT_LIMITS, CLEAR);

    const averaged = judgeDefault(hourAt(meanTiles, point, spot, col)!);
    expect(averaged).toMatchObject({ verdict: 'ok', soft: true, reason: 'nearby' });
    expect(callText(averaged)).toBe('In limits, Approximate forecast');
    expect(judgeDefault(point)).toMatchObject({ verdict: 'no', soft: false, reason: 'behind' });

    /* unplaced low cloud on overview tiles is Marginal + soft */
    const cloudy = judgeDefault(hourAt({ ...meanTiles, lowCover: () => 0.8 }, point, spot, col)!);
    expect(cloudy).toMatchObject({ verdict: 'care', soft: true, reason: 'low-cloud' });
    expect(callText(cloudy)).toBe('Marginal, Low cloud, incomplete');

    /* definite veto and missing data stay preserved */
    expect(judgeDefault(hourAt({ ...meanTiles, rain: () => 3 }, point, spot, col)!)).toMatchObject({
      verdict: 'no',
      soft: false,
      reason: 'rain'
    });
    expect(judgeDefault(hourAt({ ...meanTiles, rain: () => null }, point, spot, col)!)).toMatchObject({
      verdict: 'unknown',
      reason: 'missing'
    });
  });

  describe('750 m lee wind on wide maps', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    const NE10 = blow(45, 10);
    const windOf = ({ u, v }: { readonly u: number; readonly v: number }): Wind => [u, v];

    function detailHour(
      ground: number,
      aloftAt750: { readonly u: number; readonly v: number },
      bracketing = NE10
    ): Hour {
      const base = noon({ from: 45, speed: 10, ground });
      const levels = WIND_HEIGHTS.slice(0, -1).map(h => {
        let w = NE10;
        if (h === 750) w = aloftAt750;
        else if (h === 500 || h === 1000) w = bracketing;
        return level(ground + h, w.u, w.v);
      });
      return { ...base, levels };
    }

    async function markHour(
      tileGround: number,
      wind: (height: number | 'surface' | 'lift') => Wind | undefined,
      column: Column,
      spot: Spot,
      { layers = {}, lift = evenLift(2900, 1900) }: Pick<Parameters<typeof mapSourceWith>[0], 'layers' | 'lift'> = {}
    ): Promise<Hour> {
      const { maps } = mapSourceWith({
        at: noon().at,
        ground: tileGround,
        wind: height => wind(height),
        layers: {
          'precip-rate': evenly(0),
          'wind-gust-10m': evenly(4),
          'cloud-cover-total': evenly(0),
          'cloud-cover-low': evenly(0),
          'thermal-velocity': evenly(2),
          'surface-lcl-msl': evenly(2900),
          ...layers
        },
        lift
      });
      const hours = createHours(maps, () => ({ at: () => column, lack: null }));
      const { frame } = valueOf(maps.viewAt(BOX, 0, { model: null }))!;
      const at = valueOf(await answerOf(() => hours({ box: BOX, step: 4000, frame, places: [spot], repeat() {} })))!;
      return at(spot)!;
    }

    it('matches the launch page for both 24 km/h (lee veto) and 18 km/h (ok) at +750 m', async () => {
      const spot = slope({ lat: PLACE.lat, lon: PLACE.lon, alt: 1000 });
      const sw24 = blow(225, 24);
      const sw18 = blow(225, 18);
      for (const [at750, bracketing, expectedDetail, expectedMark] of [
        /* 24 km/h at +750 m bracketed by NE 10: omitting +750 m interpolates NE 10 (ok) instead of no lee */
        [sw24, NE10, { verdict: 'no', reason: 'lee', soft: false }, { verdict: 'no', reason: 'lee', soft: false }],
        /* 18 km/h at +750 m bracketed by SW 24: omitting +750 m interpolates SW 24 (no lee) instead of ok */
        [sw18, sw24, { verdict: 'ok', soft: false }, { verdict: 'ok', soft: true, reason: 'nearby' }]
      ] as const) {
        const detail = detailHour(1000, at750, bracketing);
        const windAtHeight = (height: number | 'surface' | 'lift'): Wind => {
          if (height === 750) return windOf(at750);
          if (height === 500 || height === 1000) return windOf(bracketing);
          return windOf(NE10);
        };
        const mark = await markHour(1000, windAtHeight, columnOf(detail), spot);
        expect(mark.levels.map(({ z }) => z)).toContain(1750);
        expect(callOf(detail, spot)).toMatchObject(expectedDetail);
        expect(callOf(mark, spot)).toMatchObject(expectedMark);
      }
    });

    it('keeps tile and model terrain datums distinct for elevated launches and offset terrain', async () => {
      const sw24 = blow(225, 24);
      const col1000 = columnOf(detailHour(1000, NE10));
      const col1250 = columnOf(detailHour(1250, NE10));

      /* elevated launch at 1,250 m over 1,000 m tile & model terrain: target is 2,000 m MSL (tile +1,000 m) */
      const elevated = slope({ lat: PLACE.lat, lon: PLACE.lon, alt: 1250 });
      const leeAt750Only = await markHour(1000, h => windOf(h === 750 ? sw24 : NE10), col1000, elevated);
      expect(callOf(leeAt750Only, elevated)).toMatchObject({ verdict: 'ok', soft: true, reason: 'nearby' });
      const leeAt1000 = await markHour(1000, h => windOf(h === 1000 ? sw24 : NE10), col1000, elevated);
      expect(callOf(leeAt1000, elevated)).toMatchObject({ verdict: 'no', reason: 'lee' });

      /* model ground (1,250 m) above launch & tile ground (1,000 m): target is 2,000 m MSL (tile +1,000 m) */
      const valley = slope({ lat: PLACE.lat, lon: PLACE.lon, alt: 1000 });
      const highModel = await markHour(1000, h => windOf(h === 750 ? sw24 : NE10), col1250, valley);
      expect(callOf(highModel, valley)).toMatchObject({ verdict: 'ok', soft: true, reason: 'nearby' });

      /* tile ground (1,250 m) above model ground (1,000 m), launch at 1,250 m: tile +750 m is 2,000 m MSL */
      const ridge = await markHour(1250, h => windOf(h === 750 ? sw24 : NE10), col1000, elevated);
      expect(ridge.levels.map(({ z }) => z)).toContain(2000);
      expect(callOf(ridge, elevated)).toMatchObject({ verdict: 'no', reason: 'lee' });
    });

    it('keeps a usable mark when 750 m wind is unavailable', async () => {
      const spot = slope({ lat: PLACE.lat, lon: PLACE.lon, alt: 1000 });
      const detail = detailHour(1000, NE10);
      const mark = await markHour(1000, height => (height === 750 ? undefined : windOf(NE10)), columnOf(detail), spot);
      expect(mark.levels.map(({ z }) => z)).toEqual(
        WIND_HEIGHTS.slice(0, -1)
          .filter(h => h !== 750)
          .map(h => 1000 + h)
      );
      expect(callOf(mark, spot)).toMatchObject({ verdict: 'ok', soft: true, reason: 'nearby' });
    });

    describe('with the flags of the thermals', () => {
      const SPOT = slope({ lat: PLACE.lat, lon: PLACE.lon, alt: 1000 });
      const OPEN = { verdict: 'ok', soft: true, reason: 'cloud-unchecked' };
      const FAILED = new Error('503');
      const thermals = (flags: number): FieldMosaic => evenly(2, flags);
      const cloudBase = (tier: number, base = 2900): FieldMosaic => evenly(base, tier << CLOUD_TIER_SHIFT);
      const markOf = (
        velocity: FieldMosaic | Error,
        base: FieldMosaic | Error,
        lift: LiftMosaic | null = evenLift(2900, 1900)
      ) =>
        markHour(1000, () => windOf(NE10), columnOf(detailHour(1000, NE10)), SPOT, {
          layers: { 'thermal-velocity': velocity, 'surface-lcl-msl': base },
          lift
        });
      it.each([
        ['none', CLOUD_BLUE],
        ['possible ones', CLOUD_MAYBE],
        ['ones that do not spread', CLOUD_CUMULUS]
      ])('leaves the cloud check open for spreading cumulus, also if the cloud tile has %s', async (_, tier) => {
        const mark = await markOf(thermals(SUPPORT_OVERDEVELOPED), cloudBase(tier));
        expect(mark.lift.clouds).toBe('spread');
        expect(callOf(mark, SPOT)).toMatchObject(OPEN);
      });
      it('is in the cloud where the base of the tile is not above the launch', async () => {
        const mark = await markOf(thermals(SUPPORT_OVERDEVELOPED), cloudBase(CLOUD_BLUE, 1000));
        expect(callOf(mark, SPOT)).toMatchObject({ verdict: 'no', reason: 'in-cloud' });
      });
      it.each([
        ['no flag', 0],
        ['another flag', SUPPORT_CLOUD_CAPPED]
      ])('has the clouds of the cloud tile with %s', async (_, flags) => {
        const mark = await markOf(thermals(flags), cloudBase(CLOUD_BLUE));
        expect(mark.lift.clouds).toBe('none');
        expect(callOf(mark, SPOT)).toMatchObject({ verdict: 'ok', reason: 'nearby' });
      });
      it('leaves the cloud check closed only if the flag and the cloud base are known, and no cumulus spread', async () => {
        const flags = {
          ...{ set: thermals(SUPPORT_OVERDEVELOPED), none: thermals(0) },
          ...{ unknown: thermals(STATUS_UNAVAILABLE | SUPPORT_OVERDEVELOPED), failed: FAILED }
        };
        const bases = {
          ...{ blue: cloudBase(CLOUD_BLUE), maybe: cloudBase(CLOUD_MAYBE), cumulus: cloudBase(CLOUD_CUMULUS) },
          ...{ spreads: cloudBase(CLOUD_SPREADS), unknown: evenly(2900, STATUS_UNAVAILABLE), failed: FAILED }
        };
        const lifts = { some: evenLift(2900, 1900), none: evenLift(1000, 0, STATUS_NO_LIFT), failed: null };
        const cases = Object.entries(flags).flatMap(([flag, velocity]) =>
          Object.entries(bases).flatMap(([tier, base]) =>
            Object.entries(lifts).map(([top, lift]) => ({ name: `${flag}, ${tier}, ${top}`, velocity, base, lift }))
          )
        );
        const closed = [];
        for (const { name, velocity, base, lift } of cases) {
          const said = callOf(await markOf(velocity, base, lift), SPOT);
          expect(said, name).toMatchObject({ verdict: 'ok' });
          if (said.reason !== 'cloud-unchecked') closed.push(name);
        }
        expect(closed).toEqual(
          ['blue', 'maybe', 'cumulus'].flatMap(tier => Object.keys(lifts).map(top => `none, ${tier}, ${top}`))
        );
      });
    });
  });
});
