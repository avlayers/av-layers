import { describe, expect, it } from 'vitest';
import { airWith, hour, levelsAt } from '../../test/make.ts';
import type { Hour } from '../hour.ts';
import { read } from './index.ts';

/* ground at 600 m, mixed air and cumulus up to 2,100 m, two tenths of low cloud */
const COVER = { all: 0.2, low: 0.2, mid: 0, high: 0 };
const LIFT = { top: 2100, climb: 1.8, base: 2100, cloudTop: 2500, clouds: 'cumulus' } as const;
const NO_LIFT = { top: null, climb: 0, base: null, cloudTop: null, clouds: 'none' } as const;

describe('lift', () => {
  const lift = (more: Partial<Hour>) => read(hour(12, more)).lift;
  it('has a top, with and without a cloud', () => {
    const calm = { top: 2100, climb: 1.8, torn: false };
    expect([lift({ lift: LIFT }), lift({ lift: { ...LIFT, clouds: 'none' } })]).toMatchObject([calm, calm]);
  });
  it('is null if it is too weak, unknown, or in a storm', () => {
    const weak = [
      { ...LIFT, climb: 0.34 },
      { ...LIFT, top: null },
      { ...LIFT, climb: null }
    ];
    expect(weak.map(one => lift({ lift: one }))).toEqual([null, null, null]);
    expect([lift({ lift: LIFT, storm: 3 }), lift({ lift: LIFT, storm: 2 })?.top]).toEqual([null, 2100]);
    expect(lift({ lift: { ...LIFT, climb: 0.35 } })!.climb).toBe(0.35);
  });
  it('ends below a layer that covers half of the sky, but not below fog', () => {
    const top = (low: number, layer: readonly [number, number]) =>
      lift({ lift: { ...LIFT, clouds: 'none' }, cover: { ...COVER, low }, levels: airWith([layer]) })!.top;
    expect([top(0.6, [1500, 1900]), top(0.49, [1500, 1900]), top(0.6, [700, 900])]).toEqual([
      expect.closeTo(1500, -2),
      2100,
      2100
    ]);
  });
  it('is torn by strong shear, or by weaker shear through most of it', () => {
    const torn = (change: number, from: number, to: number) => {
      const wind = (z: number): number => (Math.min(Math.max(z, from), to) - from) * (change / 1000);
      const heights = Array.from({ length: 16 }, (_, i) => 700 + i * 100);
      return lift({ lift: LIFT, u: 0, v: 0, levels: levelsAt(...heights.map(z => [z, 10, 0, wind(z)] as const)) })!
        .torn;
    };
    expect([torn(9.7, 1000, 1200), torn(9.5, 1000, 1200)]).toEqual([true, false]);
    /* 45 % of 1,500 m */
    expect([torn(7, 1000, 1700), torn(7, 1000, 1600)]).toEqual([true, false]);
  });
});

describe('cumulus and layers', () => {
  const both = (lift: Partial<Hour['lift']>, low: number, layer: readonly [number, number]) => {
    const { thermalCloud, decks } = read(
      hour(12, { lift: { ...LIFT, ...lift }, cover: { ...COVER, low }, levels: airWith([layer]) })
    );
    return [thermalCloud?.kind ?? null, decks.length];
  };
  it('are the cumulus if a broken layer is at their height', () => {
    expect(both({}, 0.7, [2150, 2400])).toEqual(['cumulus', 0]);
    expect(both({}, 0.7, [1500, 1900])).toEqual(['cumulus', 1]);
  });
  it('are the layer if it is closed', () => {
    expect(both({}, 0.9, [2150, 2500])).toEqual([null, 1]);
    /* a thin layer is drawn beside them */
    expect(both({}, 0.9, [2150, 2300])).toEqual(['cumulus', 1]);
  });
  it('are the storm cloud if there is one', () => {
    expect(both({ cloudTop: 5200 }, 0.9, [2150, 2500])).toEqual(['tower', 0]);
  });
  it('are both there if the layer starts lower, as for the verdict', () => {
    expect([both({}, 0.7, [1700, 2400]), both({ cloudTop: 5200 }, 0.7, [1700, 2400])]).toEqual([
      ['cumulus', 1],
      ['tower', 1]
    ]);
  });
  it('have one base where the humidity rises to it', () => {
    /* 2° between temperature and dew point: humid, but not saturated */
    const HUMID = 2;
    const basesOf = (low: number, layer: readonly [number, number, number?]) => {
      const { layers, cloudBase } = read(hour(12, { lift: LIFT, cover: { ...COVER, low }, levels: airWith([layer]) }));
      return [layers[0]!.lo, cloudBase].map(height => Math.round(height! / 50) * 50);
    };
    expect(basesOf(0.5, [1950, 2400])).toEqual([2100, 2100]);
    expect(basesOf(0.5, [1800, 2400])).toEqual([1800, 1800]);
    expect(basesOf(0.5, [1750, 2400, HUMID])).toEqual([2100, 2100]);
    expect(basesOf(0.5, [1600, 2400, HUMID])).toEqual([1600, 1600]);
    /* its upper edge may be a little below the base */
    expect(basesOf(0.5, [1950, 2050])).toEqual([2100, 2100]);
    /* a closed layer keeps its own */
    expect(basesOf(0.9, [1950, 2300])).toEqual([1950, 1950]);
  });
});

describe('low cloud of the forecast', () => {
  const unplaced = (layers: Parameters<typeof airWith>[0], sight: number | null = null) =>
    read(hour(7, { lift: NO_LIFT, cover: { ...COVER, all: 1, low: 1 }, sight, levels: airWith(layers) })).unplaced;
  it('has no height if no level shows it', () => {
    expect(unplaced([])).toEqual([{ cover: 1, from: -Infinity, canBeHigh: false }]);
  });
  it('is the layer of the levels, or the fog of a low visibility', () => {
    expect([unplaced([[1500, 1900]]), unplaced([], 400)]).toEqual([[], []]);
  });
});

describe('other parts of the air', () => {
  const veil = (cover: Partial<Hour['cover']>, levels = airWith([], 5000)) =>
    read(hour(12, { lift: NO_LIFT, cover: { all: null, low: null, mid: null, high: null, ...cover }, levels }))
      .highCloud;
  it('high cloud from its field, unless the levels show it', () => {
    expect([veil({ high: 0.6 }), veil({ high: 1.2 })]).toEqual([0.6, 1]);
    expect([veil({ high: 0.6 }, airWith([[7000, 7600]])), veil({ high: 0.6 }, airWith([[7000, 7600]], 7500))]).toEqual([
      0, 0.6
    ]);
  });
  it('high cloud without a field, from the total cover above dry air', () => {
    expect([veil({ all: 0.6, low: 0.2 }), veil({ all: 0.34, low: 0 })]).toEqual([0.6, 0]);
    expect([
      veil({ all: 0.6, low: 0.25 }),
      veil({ all: 0.6 }),
      veil({ all: 0.6, low: 0 }, airWith([[3000, 3100, 2]], 5000))
    ]).toEqual([0, 0, 0]);
  });
  it('haze, denser with less visibility up to 10 km', () => {
    const haze = (sight: number | null) => read(hour(12, { sight })).haze;
    expect([haze(2500), haze(10_000), haze(40_000), haze(null)]).toEqual([0.75, 0, 0, 0]);
  });
  it('cumulus base of the forecast', () => {
    const base = (clouds: Hour['lift']['clouds']) => read(hour(12, { lift: { ...LIFT, base: 700, clouds } })).cumulus;
    expect([base('cumulus'), base('spread'), base('none'), base(null)]).toEqual([700, 700, null, null]);
  });
  it('inversions up to 2,500 m above the mixed air', () => {
    const count = (height: number, lift: Partial<Hour['lift']> = LIFT) => {
      const levels = levelsAt([800, 14, 2], [height, 0, -10], [height + 100, 3, -12]);
      return read(hour(12, { lift: { ...LIFT, ...lift }, levels })).inversions.length;
    };
    expect([count(4500), count(4700)]).toEqual([1, 0]);
    expect([count(3600, NO_LIFT), count(3800, NO_LIFT)]).toEqual([1, 0]);
  });
});

it('a list of all missing values', () => {
  const missing = (more: Partial<Hour>) => [...read(hour(12, more)).missing];
  expect(missing({})).toEqual([]);
  const cases: readonly (readonly [string, Partial<Hour>])[] = [
    ['wind', { u: null }],
    ['wind', { v: null }],
    ['gust', { gust: null }],
    ['cloud', { cover: { ...COVER, all: null } }],
    ['rain', { rain: null }],
    ['storm', { storm: null }],
    ['levels', { levels: levelsAt([900, 10, 5], [1200, 8, 4]) }],
    ['lift', { lift: { ...LIFT, climb: null } }]
  ];
  for (const [input, more] of cases) expect(missing(more), input).toEqual([input]);
  expect(missing({ levels: levelsAt([900, 10, 5], [1200, 8, 4], [1500, 6, 2]) })).toEqual([]);
});
