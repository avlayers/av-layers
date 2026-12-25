/** Where every rule of the call begins: the last number that is still fine, and the first that is not. */
import { describe, expect, it } from 'vitest';
import { read, windAt, type Hour } from '@av/sky';
import { solarPosition } from '@av/solar';
import { blow, CLEAR, field, noon, say, slope } from '../../test/noon.ts';
import { facts, isDark, isLifting } from '../facts.ts';
import { kmh, PILOT_IDS, PILOTS } from '../limits.ts';
import type { Around } from './index.ts';

const cloudy = (change: Partial<Hour['cover']>): Hour['cover'] => ({ all: 0, low: 0, mid: 0, high: 0, ...change });
const cumulus = (base: number): Hour => noon({ lift: { ...noon().lift, base, clouds: 'cumulus' } });
const ALT = slope().alt;
const FROM_BEHIND = 225;
const FROM_THE_SIDE = 135;

type Said = readonly [before: string, after: string];
const RULES: Readonly<Record<string, readonly [make: (value: number) => Hour, before: number, after: number, Said]>> = {
  'showers, mm/h': [rain => noon({ rain }), 0.15, 0.16, ['ok', 'care showers']],
  'rain, mm/h': [rain => noon({ rain }), 0.99, 1, ['care showers', 'no rain']],
  'wind across, km/h': [speed => noon({ from: FROM_THE_SIDE, speed }), 9.9, 10.1, ['ok', 'no across']],
  'wind from behind while nothing rises, km/h': [
    speed => noon({ from: FROM_BEHIND, speed, lift: { ...noon().lift, climb: 0.1 } }),
    4.9,
    5.1,
    ['ok', 'care behind']
  ],
  'wind from behind while thermals draw it up, km/h': [
    speed => noon({ from: FROM_BEHIND, speed }),
    9.9,
    10.1,
    ['ok', 'no behind']
  ],
  'wind over the ridge from behind, km/h': [
    aloft => noon({ aloftFrom: FROM_BEHIND, aloft }),
    19.9,
    20.1,
    ['ok', 'no lee']
  ],
  'wind above launch, km/h': [aloft => noon({ aloft }), 34.9, 35.1, ['ok', 'care aloft']],
  'a gale above launch, km/h': [aloft => noon({ aloft }), 49.9, 50.1, ['care aloft', 'no aloft']],
  'cumulus this far above launch, m': [
    up => cumulus(ALT + up),
    PILOTS.local.gap,
    PILOTS.local.gap - 1,
    ['ok', 'care cloud-close']
  ],
  'cumulus around the head, m': [up => cumulus(ALT + up), 25, 24, ['care cloud-close', 'no in-cloud']],
  'a few clouds, share of the sky': [
    low => noon({ wet: [[1700, 2100]], cover: cloudy({ low, all: low }) }),
    0.25,
    0.26,
    ['ok', 'care in-cloud']
  ],
  'a broken layer, share of the sky': [
    low => noon({ wet: [[1700, 2100]], cover: cloudy({ low, all: low }) }),
    0.5,
    0.51,
    ['care in-cloud', 'no in-cloud']
  ],
  'low cloud nobody knows the height of, share of the sky': [
    low => noon({ cover: cloudy({ low, all: low }) }),
    0.5,
    0.51,
    ['ok', 'care low-cloud']
  ]
};
it.each(Object.entries(RULES))('%s', (_name, [make, before, after, said]) => {
  expect([say(make(before)), say(make(after))]).toEqual(said);
});
it('wind on the landing field, km/h', () => {
  const landing = (speed: number): string =>
    say(noon(), { around: { ...CLEAR, landing: kmh(speed) } satisfies Around });
  expect([landing(25.4), landing(25.6), landing(33.7), landing(33.8)]).toEqual([
    'ok',
    'care landing',
    'care landing',
    'no landing-far'
  ]);
});
it('wind a tow line has to cross, m/s more at 300 m than at 50 m', () => {
  const crossing = (more: number): string => {
    const still = { u: 0, v: 0 };
    const levels = noon().levels.map(level => ({ ...level, ...(level.z > 1200 ? blow(45, more * 3.6) : still) }));
    return say(noon({ ...still, gust: 0, levels }), { at: field({ alt: 1000 }) });
  };
  expect([crossing(3.9), crossing(5)]).toEqual(['ok', 'care jump']);
});
it('light until the sun is 6° under the horizon', () => {
  const place = slope();
  const evening = Date.UTC(2026, 2, 24, 17);
  const minutes = Array.from({ length: 180 }, (_, i) => evening + i * 60_000);
  const first = minutes.find(at => isDark(place, at))!;
  expect(solarPosition(place.lat, place.lon, first).elevationDeg).toBeCloseTo(-6, 0);
});

describe('what an hour means at a launch', () => {
  it('is the wind over the grass in front of it, where the wings stand', () => {
    const hour = noon();
    const steep = { ...hour, levels: hour.levels.map(level => ({ ...level, ...blow(45, level.z / 100) })) };
    expect(facts(steep, slope()).wind).toEqual(windAt(steep, ALT + 30));
  });
  it('is a wind that suits every open slope, and none with a lee', () => {
    const open = slope({ sectors: Array.from({ length: 8 }, () => 2 as const) });
    const { fit, lee } = facts(noon({ from: FROM_BEHIND, speed: 30, aloft: 60 }), open);
    expect([fit, lee]).toEqual([2, false]);
    const half = slope({ sectors: [2, 2, 2, 2, 2, 2, 2, 1] });
    expect(facts(noon({ from: 315, speed: 14 }), half).fit).toBe(1);
  });
  it('asks an open field for no direction, so it misses none', () => {
    const { fit, lee, jump } = facts(noon({ u: null, v: null, levels: [] }), field());
    expect([fit, lee, jump]).toEqual([2, false, null]);
  });
  it('counts on climbs that carry, up to where the lift ends, and on none beside a storm', () => {
    const lifted = (climb: number, storm: 0 | 3 = 0) =>
      facts(noon({ storm, lift: { ...noon().lift, climb } }), slope());
    expect(lifted(2).top).toBe(read(noon()).lift!.top);
    expect([lifted(2), lifted(0.2), lifted(2, 3)].map(isLifting)).toEqual([true, false, false]);
  });
  it('is the lowest cloud over the place, whichever kind that is', () => {
    const overcast = { wet: [[2400, 2900]] as const, cover: cloudy({ low: 0.9, all: 0.9 }) };
    const base = facts(noon(overcast), slope()).deck!.lo;
    const ceiling = (change: Partial<Hour>): number | null => facts(noon({ ...overcast, ...change }), slope()).ceiling;
    expect(ceiling({})).toBe(base);
    expect(ceiling({ lift: { ...noon().lift, base: 2100, clouds: 'cumulus' } })).toBe(2100);
    expect(ceiling({ lift: { ...noon().lift, base: 2900, clouds: 'cumulus' } })).toBe(base);
    expect(facts(cumulus(2600), slope()).ceiling).toBe(2600);
    expect(facts(noon(), slope()).ceiling).toBeNull();
  });
});
it('allows every kind of pilot at least as much as the one before', () => {
  const kinds = PILOT_IDS.map(id => PILOTS[id]);
  for (const [i, next] of kinds.slice(1).entries()) {
    const before = kinds[i]!;
    for (const what of ['wind', 'gust', 'land', 'climb'] as const)
      expect(next[what], `${PILOT_IDS[i + 1]} ${what}`).toBeGreaterThanOrEqual(before[what]);
    expect(next.gap).toBeLessThanOrEqual(before.gap);
    expect(next.gust).toBeGreaterThan(next.wind);
  }
});
