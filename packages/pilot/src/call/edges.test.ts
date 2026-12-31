/** The threshold of every rule of the call: the last value within it, and the first beyond it. */
import { describe, expect, it } from 'vitest';
import { read, windAt, type Hour } from '@av/air';
import { SURFACE_VISIBILITY_BANDS_M } from '@av/soaring';
import { DEFAULT_HORIZON_DEG, solarPosition } from '@av/solar';
import { blow, field, GROUND, judge, noon, say, slope } from '../../test/noon.ts';
import { facts, isDark, isLifting, lightAt, TWILIGHT_DEG, windOnGround } from '../facts.ts';
import { checkOf, SIGHT } from './index.ts';

const cloudy = (change: Partial<Hour['cover']>): Hour['cover'] => ({ all: 0, low: 0, mid: 0, high: 0, ...change });
const cumulus = (base: number): Hour => noon({ lift: { ...noon().lift, base, clouds: 'cumulus' } });
const ALT = slope().alt;
const FROM_BEHIND = 225;
const FROM_THE_SIDE = 135;

type Said = readonly [before: string, after: string];
const RULES: Readonly<Record<string, readonly [make: (value: number) => Hour, before: number, after: number, Said]>> = {
  'showers, mm/h': [rain => noon({ rain }), 0.1, 0.11, ['ok', 'care light-rain']],
  /* 0.95 is shown as 1.0, and 34.5 km/h as 35 */
  'rain, mm/h': [rain => noon({ rain }), 0.94, 0.96, ['care light-rain', 'no rain']],
  /* these are not on the screen, so they are the same in every unit */
  'light wind across, km/h': [speed => noon({ from: FROM_THE_SIDE, speed }), 4.9, 5.1, ['ok', 'care across']],
  'wind across, km/h': [speed => noon({ from: FROM_THE_SIDE, speed }), 9.9, 10.1, ['care across', 'no across']],
  'light wind from behind, km/h': [speed => noon({ from: FROM_BEHIND, speed }), 4.9, 5.1, ['ok', 'care behind']],
  'wind from behind, km/h': [speed => noon({ from: FROM_BEHIND, speed }), 9.9, 10.1, ['care behind', 'no behind']],
  'wind over the ridge from behind, km/h': [
    aloft => noon({ aloftFrom: FROM_BEHIND, aloft }),
    19.9,
    20.1,
    ['ok', 'no lee']
  ],
  'wind above launch, km/h': [aloft => noon({ aloft }), 34.4, 34.6, ['ok', 'care aloft']],
  'a gale above launch, km/h': [aloft => noon({ aloft }), 49.4, 49.6, ['care aloft', 'no aloft']],
  'cumulus this far above launch, m': [up => cumulus(ALT + up), 150, 149, ['ok', 'care cloud-close']],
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
  'a few low clouds of unknown height, share of the sky': [
    low => noon({ cover: cloudy({ low, all: low }) }),
    0.25,
    0.26,
    ['ok', 'ok? cloud-unchecked']
  ],
  'low cloud of unknown height, share of the sky': [
    low => noon({ cover: cloudy({ low, all: low }) }),
    0.5,
    0.51,
    ['ok? cloud-unchecked', 'care low-cloud']
  ]
};
it.each(Object.entries(RULES))('%s', (_name, [make, before, after, said]) => {
  expect([say(make(before)), say(make(after))]).toEqual(said);
});
it('change in wind along a tow line between 50 and 300 m, m/s', () => {
  const crossing = (more: number): string => {
    const still = { u: 0, v: 0 };
    const levels = noon().levels.map(level => ({ ...level, ...(level.z > 1200 ? blow(45, more * 3.6) : still) }));
    return say(noon({ ...still, gust: 0, levels }), { at: field({ alt: 1000 }) });
  };
  /* 3.9 m/s is shown as 14 km/h, like the threshold in the guide */
  expect([crossing(3.7), crossing(3.9)]).toEqual(['ok', 'care jump']);
});
it('visibility near the ground, m', () => {
  expect(SIGHT).toEqual({
    care: SURFACE_VISIBILITY_BANDS_M.reduced,
    no: SURFACE_VISIBILITY_BANDS_M.veryLow,
    near: 300
  });
  const said = (sight: number | null, alt = GROUND + 200): string => say(noon({ sight }), { at: slope({ alt }) });
  const sightCheckAt = (sight: number | null, up: number) =>
    checkOf(judge(noon({ sight }), { at: slope({ alt: GROUND + up }) }), ['sight'])!;
  const table: readonly (readonly [
    sight: number | null,
    at300: { readonly verdict: string; readonly said: string },
    at301: { readonly verdict: string; readonly said: string }
  ])[] = [
    [0, { verdict: 'no', said: 'no sight' }, { verdict: 'care', said: 'care over-cloud' }],
    [1480, { verdict: 'no', said: 'no sight' }, { verdict: 'care', said: 'care sight' }],
    [1486, { verdict: 'no', said: 'no sight' }, { verdict: 'care', said: 'care sight' }],
    [1499, { verdict: 'no', said: 'no sight' }, { verdict: 'care', said: 'care sight' }],
    [1500, { verdict: 'care', said: 'care sight' }, { verdict: 'care', said: 'care sight' }],
    [4951, { verdict: 'care', said: 'care sight' }, { verdict: 'care', said: 'care sight' }],
    [4999, { verdict: 'care', said: 'care sight' }, { verdict: 'care', said: 'care sight' }],
    [5000, { verdict: 'ok', said: 'ok' }, { verdict: 'ok', said: 'ok' }],
    [null, { verdict: 'ok', said: 'ok' }, { verdict: 'ok', said: 'ok' }]
  ];
  for (const [sight, at300, at301] of table) {
    for (const [up, expected] of [
      [300, at300],
      [301, at301]
    ] as const) {
      const check = sightCheckAt(sight, up);
      expect(check.verdict, `sight=${sight} up=${up}`).toBe(expected.verdict);
      expect(check.value, `sight=${sight} up=${up}`).toBe(sight === null ? undefined : sight);
      expect(said(sight, GROUND + up), `sight=${sight} up=${up}`).toBe(expected.said);
    }
  }
  expect([300, 301].map(up => said(999, GROUND + up))).toEqual(['no sight', 'care over-cloud']);
  /* high above it the pilot can see farther, and fog below 1,000 m is cloud */
  expect([said(1480, ALT), said(900, GROUND + 100), said(900, ALT), said(null)]).toEqual([
    'care sight',
    'no in-cloud',
    'care over-cloud',
    'ok'
  ]);
});
it('in limits until sunset, dusk in civil twilight to -6°, dark after it, mirrored at dawn', () => {
  const place = slope();
  const evening = Array.from({ length: 180 }, (_, i) => Date.UTC(2026, 2, 24, 17) + i * 60_000);
  const firstDusk = evening.find(at => lightAt(place, at) === 'dusk')!;
  const firstDark = evening.find(at => isDark(place, at))!;
  expect(solarPosition(place.lat, place.lon, firstDusk).elevationDeg).toBeCloseTo(DEFAULT_HORIZON_DEG, 0);
  expect(solarPosition(place.lat, place.lon, firstDark).elevationDeg).toBeCloseTo(TWILIGHT_DEG, 0);
  expect([firstDusk - 60_000, firstDusk, firstDark - 60_000, firstDark].map(at => say(noon({ at })))).toEqual([
    'ok',
    'care dusk',
    'care dusk',
    'no dark'
  ]);
  const morning = Array.from({ length: 180 }, (_, i) => Date.UTC(2026, 2, 24, 4) + i * 60_000);
  const firstDawn = morning.find(at => lightAt(place, at) === 'dusk')!;
  const firstDay = morning.find(at => lightAt(place, at) === 'day')!;
  expect(solarPosition(place.lat, place.lon, firstDawn).elevationDeg).toBeCloseTo(TWILIGHT_DEG, 0);
  expect(solarPosition(place.lat, place.lon, firstDay).elevationDeg).toBeCloseTo(DEFAULT_HORIZON_DEG, 0);
  expect([firstDawn - 60_000, firstDawn, firstDay - 60_000, firstDay].map(at => say(noon({ at })))).toEqual([
    'no dark',
    'care dusk',
    'care dusk',
    'ok'
  ]);
});

describe('values of an hour at a launch', () => {
  it('have the wind above the slope in front of it', () => {
    const hour = noon();
    const steep = { ...hour, levels: hour.levels.map(level => ({ ...level, ...blow(45, level.z / 100) })) };
    expect(facts(steep, slope()).wind).toEqual(windAt(steep, ALT + 30));
    expect(windOnGround(steep, 1200)).toEqual(windAt(steep, 1240));
  });
  it('have the suitability of the directions at launch and above it', () => {
    const half = slope({ sectors: [2, 2, 2, 2, 2, 0, 2, 1] });
    const { fit, aloftFit } = facts(noon({ from: 315, speed: 14, aloftFrom: FROM_BEHIND }), half);
    expect([fit, aloftFit]).toEqual([1, 0]);
    const calm = facts(noon({ u: null, v: null, levels: [] }), field());
    expect([calm.fit, calm.aloftFit, calm.jump]).toEqual([null, null, null]);
  });
  it('have usable lift up to its top, and none near a storm', () => {
    const lifted = (climb: number, storm: 0 | 3 = 0) =>
      facts(noon({ storm, lift: { ...noon().lift, climb } }), slope());
    expect(lifted(2).top).toBe(read(noon()).lift!.top);
    expect([lifted(2), lifted(0.2), lifted(2, 3)].map(isLifting)).toEqual([true, false, false]);
  });
  it('have the lowest cloud of any kind', () => {
    const overcast = { wet: [[2400, 2900]] as const, cover: cloudy({ low: 0.9, all: 0.9 }) };
    const base = facts(noon(overcast), slope()).deck!.lo;
    const baseIn = (hour: Hour): number | null => facts(hour, slope()).air.cloudBase;
    const under = (change: Partial<Hour>): number | null => baseIn(noon({ ...overcast, ...change }));
    expect(under({})).toBe(base);
    expect(under({ lift: { ...noon().lift, base: 2100, clouds: 'cumulus' } })).toBe(2100);
    expect(under({ lift: { ...noon().lift, base: 2900, clouds: 'cumulus' } })).toBe(base);
    expect([baseIn(cumulus(2600)), baseIn(noon())]).toEqual([2600, null]);
    /* a few clouds are less than two eighths */
    expect(under({ cover: cloudy({ low: 0.25, all: 0.25 }) })).toBeNull();
    expect(under({ cover: cloudy({ low: 0.3, all: 0.3 }) })).toBe(base);
  });
});
