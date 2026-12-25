import { describe, expect, it } from 'vitest';
import { airWith, hour, levelsAt } from '../../test/make.ts';
import type { Hour } from '../hour.ts';
import type { Deck, ThermalCloud } from './model.ts';
import { icingOf, inversionsOf, shearOf, waveAndSink } from './motion.ts';

describe('inversion', () => {
  /** Air at 600 m, and a layer from 1,500 to 1,600 m that is warmer at its top by `gain`. */
  const over = (gain: number, ceiling = 4000) =>
    inversionsOf(levelsAt([600, 20, 5], [1500, 11, 5], [1600, 11 + gain, 5], [3000, 0, -10]), 600, ceiling);
  it('starts at an increase of half a degree', () => {
    expect(over(2)).toEqual([
      { lo: 1500, hi: 1600, value: expect.closeTo(20) as number, gain: 2, strength: 0.5, onGround: false }
    ]);
    expect([over(0.4), over(-1), over(2, 1500)]).toEqual([[], [], []]);
  });
  it('gets stronger up to an increase of four degrees, and always has a visible strength', () => {
    expect([over(0.5), over(3), over(6)].map(([inversion]) => inversion!.strength)).toEqual([0.25, 0.75, 1]);
  });
  it('is on the ground after a cold night', () => {
    const [inversion] = inversionsOf(levelsAt([602, 4, 3], [800, 7, 0], [1500, 1, -4]), 600, 4000);
    expect(inversion).toMatchObject({ lo: 602, hi: 800, gain: 3, onGround: true });
  });
});

describe('vertical motion without thermals', () => {
  type Shape = Partial<Pick<Hour, 'storm' | 'rain'>> & {
    readonly up?: number;
    readonly wind?: number;
    readonly cools?: number;
  };
  /** Levels every 500 m from 2,000 m on, above air that is mixed up to 1,700 m. */
  const read = ({ up = 0.8, wind = 9, cools = 6, ...more }: Shape, mixed = 1700) => {
    const heights = [2000, 2500, 3000];
    const levels = levelsAt(...heights.map(z => [z, 10 - ((z - 2000) * cools) / 1000, -5, wind, 0, up] as const));
    return waveAndSink(hour(12, more), levels, mixed);
  };
  const WAVE = [{ lo: 2000, hi: 3000, value: 0.8 }];
  it('is a wave if it rises in wind above the mixed air', () => {
    expect(read({})).toEqual({ wave: WAVE, sink: [] });
    expect([read({ up: 0.59 }).wave, read({ wind: 6.1 }).wave, read({ cools: 8 }).wave]).toEqual([[], [], []]);
    expect(read({}, 1980).wave).toEqual([{ ...WAVE[0], lo: 2500 }]);
  });
  it('is subsidence if it sinks, in any wind', () => {
    expect(read({ up: -0.4, wind: 2 })).toEqual({ wave: [], sink: [{ lo: 2000, hi: 3000, value: 0.4 }] });
    expect(read({ up: -0.3 }).sink).toEqual([]);
  });
  it('is ignored in rain and storms', () => {
    const nothing = { wave: [], sink: [] };
    expect([read({ rain: 0.5 }), read({ storm: 2 })]).toEqual([nothing, nothing]);
    expect([read({ rain: 0.4 }).wave, read({ storm: 1 }).wave]).toEqual([WAVE, WAVE]);
  });
});

describe('wind shear', () => {
  /** Wind that increases by this much per km between 1,000 and 1,200 m, above ground at 600 m. */
  const over = (change: number, mixed = 2000, ground = 600) =>
    shearOf(
      hour(12, { ground }),
      levelsAt(
        [1000, 0, 0, 3, 4],
        [1200, 0, 0, 3 + change * 0.12, 4 + change * 0.16],
        [2000, 0, 0, 3 + change * 0.12, 4 + change * 0.16]
      ),
      mixed
    );
  it('starts at a change of 6 m/s per km', () => {
    expect(over(6.1)).toEqual([{ lo: 1000, hi: 1200, value: expect.closeTo(6.1) as number }]);
    expect(over(5.9)).toEqual([]);
  });
  it('counts only in the range of thermals', () => {
    expect([over(9, 1000), over(9, 999), over(9, 2000, 940), over(9, 2000, 941)].map(({ length }) => length)).toEqual([
      1, 0, 1, 0
    ]);
  });
});

describe('icing', () => {
  /* 0 °C at 2,800 m, −20 °C at 5,880 m */
  const wet = airWith([[1000, 7000]]);
  const cumulus = (lo: number, hi: number) => ({ lo, hi }) as ThermalCloud;
  const deck = (cover: number) => [{ lo: 1000, hi: 4000, cover }] as unknown as Deck[];
  it('is cloud between 0 and −20 °C', () => {
    const [ice, ...more] = icingOf(wet, [], cumulus(1000, 7000));
    expect(more).toEqual([]);
    expect(ice).toMatchObject({ lo: expect.closeTo(2800, -2), hi: expect.closeTo(5880, -2) });
    expect(icingOf(wet, [], cumulus(1000, 3500))).toMatchObject([{ hi: expect.closeTo(3500, -2) }]);
    expect(icingOf(wet, [], null)).toEqual([]);
  });
  it('needs a layer with enough cover and liquid water', () => {
    expect([icingOf(wet, deck(0.41), null).length, icingOf(wet, deck(0.4), null).length]).toEqual([1, 0]);
    expect(icingOf(airWith([[1000, 7000, 2]]), [], cumulus(1000, 7000))).toEqual([]);
  });
});
