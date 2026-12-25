import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CLOUD_CUMULUS, CLOUD_SPREADS } from '@av/contracts/wind-data';
import { call, facts, latLon, PILOTS, type Call, type Spot } from '@av/pilot';
import { windAt, type Hour, type Level } from '@av/sky';
import { CLEAR, noon, slope } from '../../../../pilot/test/noon.ts';
import { answerOf, evenly, mapSourceWith } from '../../../test/mapsource.ts';
import type { Standing } from '../../feed.ts';
import { valueOf } from '../../reading.ts';
import { climbOf } from '../air.ts';
import { createHours, hourAt, windAtSlope, type Readers } from './hours.ts';

const level = (z: number, u: number, v = 0): Level => ({ z, temp: null, dew: null, u, v, up: null });
describe('wind at a slope below the lowest served height', () => {
  it('is extrapolated from the change above it', () => {
    const { wind, rough } = windAtSlope(1430, level(1844, 12.5), level(1994, 13.9), [1.2, 0]);
    expect(wind[0]).toBeCloseTo(8.6, 1);
    expect(rough).toBe(false);
  });
  it('is at least the 10 m wind if that has the same direction', () => {
    expect(windAtSlope(1000, level(1100, 4), level(1250, 9), [3, 1])).toEqual({ wind: [3, 1], rough: false });
  });
  it('is uncertain above a valley wind of another direction', () => {
    const { wind, rough } = windAtSlope(1530, level(1669, 0.7, 0.4), level(1819, 1.1, 0.6), [-3.8, -0.6]);
    expect([wind[0] > 0, rough]).toEqual([true, true]);
  });
  it('is extrapolated over at most 500 m', () => {
    expect(windAtSlope(0, level(2000, 12), level(2150, 13), [1, 0]).wind[0]).toBe(9);
  });
  it('is the 10 m wind, and uncertain, where the extrapolation turns it round', () => {
    expect(windAtSlope(1330, level(1700, -5), level(1850, -8.3), [-3, 0])).toEqual({ wind: [-3, 0], rough: true });
  });
});

describe('an hour from the tiles', () => {
  /* ground at 1,500 m with 2 m/s from the west, 6 m/s at 100 m above it, and 1 m/s more per 100 m above that */
  const TILES: Readers = {
    ground: () => 1500,
    rise: () => ({ metres: 0, isExact: true }),
    bands: ground => ({ low: ground + 2000, mid: ground + 6000 }),
    wind10m: () => [2, 0],
    winds: [100, 250, 500].map(height => [height, () => [5 + height / 100, 0]] as const),
    gust: () => 7,
    rain: () => 0.2,
    storm: () => 1,
    cover: () => 0.4,
    lowCover: () => 0.3,
    velocity: () => 1.4,
    top: () => 2900,
    isNone: () => false,
    base: () => 2700,
    tier: () => CLOUD_CUMULUS
  };
  const when = { at: 7, hour: 13 };
  const read = (more: Partial<Readers> = {}, place: Partial<Standing> = {}) =>
    hourAt({ ...TILES, ...more }, when, { lat: 47, lon: 11, ...place });
  it('has the values of the tiles, and null for values that they do not have', () => {
    expect(read()).toEqual({
      ...when,
      ...{
        rough: false,
        ground: 1500,
        pressure: null,
        temp: null,
        dew: null,
        u: 2,
        v: 0,
        gust: 7,
        rain: 0.2,
        storm: 1
      },
      ...{ risks: null, cape: null, stars: null, sight: null, cover: { all: 0.4, low: 0.3, mid: null, high: null } },
      bands: { low: 3500, mid: 7500 },
      lift: { top: 2700, climb: climbOf(1.4), base: 2700, cloudTop: null, clouds: 'cumulus' },
      levels: [level(1600, 6), level(1750, 7.5), level(2000, 10)]
    });
  });
  it('is null outside of the forecast', () => {
    expect([read({ ground: () => null }), read({ wind10m: () => null })]).toEqual([null, null]);
    const [ten, twoHundredFifty] = [TILES.winds[0]!, [250, () => null] as const];
    expect(read({ winds: [ten, twoHundredFifty] })!.levels).toEqual([level(1600, 6)]);
  });
  it('has a level for a launch below the lowest wind', () => {
    const { levels, ground, rough } = read({}, { alt: 1400 })!;
    expect([levels[0], levels.length, ground, rough]).toEqual([
      level(1430, expect.closeTo(4.3) as number),
      4,
      1405,
      false
    ]);
    expect(read({}, { alt: 1570 })!.levels).toHaveLength(3);
    expect(read({}, { alt: 1400, flat: true })!.levels).toHaveLength(3);
    /* a valley wind from the opposite direction, so the wind here is uncertain */
    expect(read({ wind10m: () => [-5, 0] }, { alt: 1400 })!.rough).toBe(true);
  });
  it('starts at the ground of the model where that is above the real one', () => {
    const winds = TILES.winds.map(([height, wind]) => [height, height < 500 ? () => null : wind] as const);
    const hour = read({ winds, rise: () => ({ metres: 300, isExact: true }) }, { alt: 1580 })!;
    expect([hour.ground, hour.levels.map(({ z }) => z), hour.rough]).toEqual([1800, [2000], false]);
    /* only the 10 m wind reaches the launch */
    expect(windAt(hour, 1610)).toMatchObject({ speed: 2, from: 270 });
    /* tiles of a wide view do not have its height */
    expect(read({ winds, rise: () => ({ metres: 490, isExact: false }) })).toMatchObject({ ground: 1990, rough: true });
  });
  it('uses the type of cloud from the API', () => {
    const lift = (more: Partial<Readers>) => read(more)!.lift;
    const kinds = [0, CLOUD_CUMULUS, CLOUD_SPREADS, null].map(tier => lift({ tier: () => tier }).clouds);
    expect(kinds).toEqual(['none', 'cumulus', 'spread', null]);
    /* lift ends at the base of cumulus, but not of other clouds */
    expect([lift({ tier: () => 0 }).top, lift({ tier: () => null }).top, lift({ top: () => 2600 }).top]).toEqual([
      2900, 2900, 2600
    ]);
    expect([lift({ base: () => null }), lift({ top: () => null })]).toMatchObject([
      { base: null, top: 2900 },
      { base: 2700, top: null }
    ]);
    /* a cloud on the ground is fog, without any lift */
    expect(lift({ base: () => 1500 })).toMatchObject({ base: 1500, top: 1500, climb: 0 });
  });
  it('has no lift if the model has none', () => {
    expect(read({ isNone: () => true })!.lift).toMatchObject({ top: null, climb: 0 });
    expect(read({ velocity: () => null })!.lift).toMatchObject({ top: 2700, climb: null });
  });
});

describe('the hours of a view', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });
  it('are read from the tiles, with the height of their ground', async () => {
    const box = [195_000, 129_000, 196_000, 130_000] as const;
    const layers = { 'precip-rate': evenly(1), 'cloud-cover-low': evenly(30), 'surface-lcl-msl': evenly(2100) };
    const { maps } = mapSourceWith({ ground: 1200, wind: height => (height === 'surface' ? [4, 0] : [9, 0]), layers });
    const hours = createHours(maps, () => ({ of: () => null, since: {} }));
    const { frame } = valueOf(maps.viewAt(box, 0, { model: null }))!;
    const answer = await answerOf(() => hours({ box, frame, places: [], isFine: false, repeat() {} }));
    const hour = valueOf(answer)!(latLon([195_400, 129_400]));
    expect(hour).toMatchObject({ ground: 1200, u: 4, rain: 1, cover: { all: null, low: 0.3 }, lift: { base: 2100 } });
    expect(hour!.levels.map(({ z, u }) => [z, u])).toEqual([1300, 1450, 1700, 2200, 2700, 3200, 4200].map(z => [z, 9]));
  });
  it('find the ground of the model, above which the winds begin', async () => {
    const hourOver = async (none: number, isWide = false) => {
      const wind = (height: number | string) => {
        if (height === 'surface') return [2, 0] as const;
        return Number(height) > none ? ([9, 0] as const) : null;
      };
      const { maps } = mapSourceWith({ ground: 1200, wind, isWide });
      const hours = createHours(maps, () => ({ of: () => null, since: {} }));
      const box = [195_000, 129_000, 196_000, 130_000] as const;
      const { frame } = valueOf(maps.viewAt(box, 0, { model: null }))!;
      const answer = await answerOf(() => hours({ box, frame, places: [], isFine: false, repeat() {} }));
      return valueOf(answer)!(latLon([195_400, 129_400]));
    };
    expect(await hourOver(0)).toMatchObject({ ground: 1200, rough: false });
    expect(await hourOver(60)).toMatchObject({ ground: expect.closeTo(1251, 0) as number, rough: false });
    expect(await hourOver(620)).toMatchObject({ ground: expect.closeTo(1814, -1) as number, rough: false });
    /* a wide view has only the served heights, here 100, 500 and 1,000 m */
    expect(await hourOver(60, true)).toMatchObject({ ground: 1200, rough: false });
    expect(await hourOver(620, true)).toMatchObject({ ground: 2190, rough: true });
  });
});

/** The values of the tiles for an hour, the same at every place. */
function tilesOf(hour: Hour): Readers {
  const at = (z: number) => {
    const blow = windAt(hour, z);
    const to = ((blow!.from + 180) * Math.PI) / 180;
    return [Math.sin(to) * blow!.speed, Math.cos(to) * blow!.speed] as const;
  };
  return {
    ground: () => hour.ground,
    rise: () => ({ metres: 0, isExact: true }),
    bands: () => hour.bands,
    wind10m: () => [hour.u!, hour.v!],
    winds: [100, 250, 500, 1000, 1500, 2000, 3000].map(height => [height, () => at(hour.ground + height)]),
    gust: () => hour.gust,
    rain: () => hour.rain,
    storm: () => hour.storm,
    cover: () => hour.cover.all,
    lowCover: () => hour.cover.low,
    velocity: () => 1.4,
    top: () => hour.lift.top,
    isNone: () => false,
    base: () => hour.lift.base,
    tier: () => (hour.lift.clouds === 'cumulus' ? CLOUD_CUMULUS : 0)
  };
}
/** The call of a mark, with `?` for a dashed edge. */
const markOf = ({ verdict, soft }: Call): string => verdict + (soft ? '?' : '');
describe('a mark on the map', () => {
  const callOf = (hour: Hour, spot: Spot): string => markOf(call(facts(hour, spot), spot, PILOTS.xc, CLEAR));
  const onMap = (hour: Hour, spot: Spot): string => {
    const own = hourAt(tilesOf(hour), hour, spot)!;
    return callOf({ ...own, risks: hour.risks }, spot);
  };
  it('has the same call as the page of the launch on a calm day', () => {
    expect([onMap(noon(), slope()), callOf(noon(), slope())]).toEqual(['ok', 'ok']);
  });
  it('is unsure for a launch that is in cloud on its page', () => {
    const days = [1100, 1500, 1780, 2200].flatMap(alt =>
      [1050, 1400, 1700, 2100].flatMap(lo =>
        [0.3, 0.55, 0.8, 1].flatMap(cover => [null, 1900, 2600].map(base => ({ alt, lo, cover, base })))
      )
    );
    const wrong = days.filter(({ alt, lo, cover, base }) => {
      const hour = noon({
        wet: [[lo, lo + 350]],
        cover: { all: cover, low: cover, mid: 0, high: 0 },
        lift: { top: 2800, climb: 1.5, base, cloudTop: null, clouds: base === null ? 'none' : 'cumulus' }
      });
      const spot = slope({ alt });
      return callOf(hour, spot).startsWith('no') && onMap(hour, spot) === 'ok';
    });
    expect(wrong).toEqual([]);
  });
});
