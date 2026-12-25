import { describe, expect, it } from 'vitest';
import { CLOUD_CUMULUS, CLOUD_SPREADS } from '@av/contracts/wind-data';
import { call, facts, PILOTS, type Call, type Spot } from '@av/pilot';
import { windAt, type Hour, type Level } from '@av/sky';
import { CLEAR, noon, slope } from '../../../../pilot/test/noon.ts';
import type { Standing } from '../../feed.ts';
import { climbOf } from '../air.ts';
import { hourAt, windDown, type Readers } from './hours.ts';

const level = (z: number, u: number, v = 0): Level => ({ z, temp: null, dew: null, u, v, up: null });
describe('the wind on a slope below the lowest served height', () => {
  it('goes on as it changes just above', () => {
    const { wind, rough } = windDown(1430, level(1844, 12.5), level(1994, 13.9), [1.2, 0]);
    expect(wind[0]).toBeCloseTo(8.6, 1);
    expect(rough).toBe(false);
  });
  it('is never calmer than a 10 m wind that blows the same way', () => {
    expect(windDown(1000, level(1100, 4), level(1250, 9), [3, 1])).toEqual({ wind: [3, 1], rough: false });
  });
  it('is a guess over a valley wind that blows another way', () => {
    const { wind, rough } = windDown(1530, level(1669, 0.7, 0.4), level(1819, 1.1, 0.6), [-3.8, -0.6]);
    expect([wind[0] > 0, rough]).toEqual([true, true]);
  });
  it('does not guess further than half a kilometre', () => {
    expect(windDown(0, level(2000, 12), level(2150, 13), [1, 0]).wind[0]).toBe(9);
  });
});

describe('an hour out of the tiles', () => {
  /* land at 1,500 m, 2 m/s from the west on it, 6 m/s 100 m up and 1 m/s more every 100 m */
  const TILES: Readers = {
    ground: () => 1500,
    ten: () => [2, 0],
    stack: [100, 250, 500].map(height => [height, () => [5 + height / 100, 0]] as const),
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
  it('has what they say, and a gap for what they never hold', () => {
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
  it('is none outside the forecast', () => {
    expect([read({ ground: () => null }), read({ ten: () => null })]).toEqual([null, null]);
    const [ten, twoHundredFifty] = [TILES.stack[0]!, [250, () => null] as const];
    expect(read({ stack: [ten, twoHundredFifty] })!.levels).toEqual([level(1600, 6)]);
  });
  it('gives a launch under the lowest wind a level of its own, and ground under that', () => {
    const { levels, ground, rough } = read({}, { alt: 1400 })!;
    expect([levels[0], levels.length, ground, rough]).toEqual([
      level(1430, expect.closeTo(4.3) as number),
      4,
      1405,
      false
    ]);
    expect(read({}, { alt: 1570 })!.levels).toHaveLength(3);
    expect(read({}, { alt: 1400, flat: true })!.levels).toHaveLength(3);
    /* a valley wind from the other side: which one blows here is a guess */
    expect(read({ ten: () => [-5, 0] }, { alt: 1400 })!.rough).toBe(true);
  });
  it('knows its clouds by the kind the server gives them', () => {
    const lift = (more: Partial<Readers>) => read(more)!.lift;
    const kinds = [0, CLOUD_CUMULUS, CLOUD_SPREADS, null].map(tier => lift({ tier: () => tier }).clouds);
    expect(kinds).toEqual(['none', 'cumulus', 'spread', null]);
    /* lift ends at the base of cumulus, and only of those */
    expect([lift({ tier: () => 0 }).top, lift({ tier: () => null }).top, lift({ top: () => 2600 }).top]).toEqual([
      2900, 2900, 2600
    ]);
    expect([lift({ base: () => null }), lift({ top: () => null })]).toMatchObject([
      { base: null, top: 2900 },
      { base: 2700, top: null }
    ]);
    /* a cloud on the ground is fog, and nobody climbs in it */
    expect(lift({ base: () => 1500 })).toMatchObject({ base: 1500, top: 1500, climb: 0 });
  });
  it('has no lift where the model says that none carries, whatever the thermals are', () => {
    expect(read({ isNone: () => true })!.lift).toMatchObject({ top: null, climb: 0 });
    expect(read({ velocity: () => null })!.lift).toMatchObject({ top: 2700, climb: null });
  });
  it('is rough under more low cloud than cumulus make: it may hang at the launch', () => {
    const isRough = (low: number | null, base: number | null = 2700) =>
      read({ lowCover: () => low, base: () => base })!.rough;
    expect([isRough(0.51), isRough(0.5), isRough(null), isRough(0.9, null)]).toEqual([true, false, false, false]);
  });
});

/** What the tiles keep of an hour, read at any place. */
function tilesOf(hour: Hour): Readers {
  const at = (z: number) => {
    const blow = windAt(hour, z);
    const to = ((blow!.from + 180) * Math.PI) / 180;
    return [Math.sin(to) * blow!.speed, Math.cos(to) * blow!.speed] as const;
  };
  return {
    ground: () => hour.ground,
    ten: () => [hour.u!, hour.v!],
    stack: [100, 250, 500, 1000, 1500, 2000, 3000].map(height => [height, () => at(hour.ground + height)]),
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
/** A call as a mark shows it: `?` for a dashed edge. */
const markOf = ({ verdict, soft }: Call): string => verdict + (soft ? '?' : '');
describe('a mark on the map', () => {
  const callOf = (hour: Hour, spot: Spot): string => markOf(call(facts(hour, spot), spot, PILOTS.xc, CLEAR));
  const onMap = (hour: Hour, spot: Spot): string => {
    const own = hourAt(tilesOf(hour), hour, spot)!;
    return callOf({ ...own, risks: hour.risks }, spot);
  };
  it('says the same as the page of the launch on a quiet day', () => {
    expect([onMap(noon(), slope()), callOf(noon(), slope())]).toEqual(['ok', 'ok']);
  });
  it('is never sure of a launch that its page calls into cloud', () => {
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
