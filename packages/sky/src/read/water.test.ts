import { describe, expect, it } from 'vitest';
import { airWith, hour, levelsAt } from '../../test/make.ts';
import type { Hour } from '../hour.ts';
import type { Deck, ThermalCloud } from './model.ts';
import { freezingHeight, lowCloudsOf, precipitationOf, warmNoseOf } from './water.ts';

const NO_LIFT = { top: null, climb: 0, base: null, cloudTop: null, clouds: 'none' } as const;
const deckOf = (lo: number, hi: number, cover = 0.9, level: Deck['level'] = 'low'): Deck => ({
  ...{ lo, hi, value: cover, cover },
  ...{ ice: false, level, isEstimate: false }
});

describe('fog', () => {
  /** Ground at 500 m, air saturated up to a height, and a sky with this cover. */
  const morning = (top: number, low: number | null, decks: readonly Deck[] = [], more: Partial<Hour> = {}) =>
    lowCloudsOf(
      hour(7, { ground: 500, cover: { all: low, low, mid: 0, high: 0 }, ...more }),
      airWith([[500, top]]),
      decks
    );
  it('is air saturated from the ground up, below a mostly covered sky', () => {
    expect([morning(800, 0.6).fog, morning(800, 0.5).fog, morning(800, null).fog]).toEqual([800, null, 800]);
    expect([morning(550, 0.9).fog, morning(600, 0.9).fog]).toEqual([null, 600]);
  });
  it('above 1,200 m is a rain cloud with its base just above the ground', () => {
    const cloud = deckOf(500, 1750);
    const deep = morning(1750, 0.9, [cloud]);
    expect([deep.fog, deep.layers, deep.decks]).toEqual([null, [{ ...cloud, lo: 650 }], [{ ...cloud, lo: 650 }]]);
    expect(morning(1700, 0.9).fog).toBe(1700);
  });
  it('is thin with a visibility below 1 km and no fog in the profile', () => {
    const dry = (sight: number | null) => morning(450, 0, [], { sight }).fog;
    expect([dry(900), dry(1000), dry(null)]).toEqual([620, null, null]);
  });
  it('is not drawn as a layer as well, unless the layer continues far above it', () => {
    const [low, high] = [deckOf(500, 1200), deckOf(500, 1201)];
    expect(morning(800, 0.9, [low])).toEqual({ fog: 800, layers: [low], decks: [] });
    expect(morning(800, 0.9, [high]).decks).toEqual([{ ...high, lo: 1000 }]);
    const above = deckOf(2000, 2300);
    expect(morning(800, 0.9, [above]).decks).toEqual([above]);
  });
  it('is not reported for humid air below a clear sky', () => {
    expect(morning(800, 0.3, [deckOf(500, 800, 0.3)])).toEqual({ fog: null, layers: [], decks: [] });
    expect(morning(800, 0.3, [deckOf(560, 800, 0.3)]).layers).toHaveLength(1);
  });
});

describe('freezing level', () => {
  it('is the greatest height with 0 °C', () => {
    expect(freezingHeight(levelsAt([600, 10, 0], [1600, -10, -20]), 600)).toBe(1100);
    const twice = levelsAt([600, 1, 0], [800, -1, -2], [1000, 1, 0], [1400, -3, -4]);
    expect(freezingHeight(twice, 600)).toBe(1100);
  });
  it('is the ground if it is below 0 °C at all heights, and null in warm air or without a profile', () => {
    expect(freezingHeight(levelsAt([600, 0, -5], [1600, -8, -9]), 600)).toBe(600);
    expect([freezingHeight(levelsAt([600, 20, 5], [1600, 12, 3]), 600), freezingHeight([], 600)]).toEqual([null, null]);
  });
});

describe('warm layer above freezing ground', () => {
  const nose = (...temps: readonly [z: number, temp: number][]) =>
    warmNoseOf(levelsAt(...temps.map(([z, temp]) => [z, temp, temp] as const)), 600);
  it('starts where falling snow melts', () => {
    expect(nose([600, -2], [1000, -1], [1500, 2], [2000, 1], [2500, -3])).toEqual({ lo: 1500, hi: 2000, value: 2 });
  });
  it('needs cold air near the ground and warm air close above it', () => {
    expect([nose([600, -0.4], [1500, 2]), nose([600, 1], [2100, -1], [2500, 2])]).toEqual([null, null]);
    expect([nose([600, -2], [1500, 0.5]), nose([600, -2], [4101, 3]), nose([600, -2], [4100, 3])?.value]).toEqual([
      null,
      null,
      3
    ]);
  });
});

describe('precipitation', () => {
  const wet = (more: Partial<Hour>, found: Partial<Parameters<typeof precipitationOf>[2]> = {}) => {
    const now = hour(12, { rain: 1, lift: NO_LIFT, ...more });
    return precipitationOf(now, now.levels, { decks: [], thermalCloud: null, warmNose: null, ...found });
  };
  const NOSE = { lo: 1500, hi: 2000, value: 2 };
  it('starts above 0.1 mm/h', () => {
    expect([wet({ rain: 0.11 })?.rate, wet({ rain: 0.1 }), wet({ rain: null })]).toEqual([0.11, null, null]);
  });
  it('is rain, sleet or snow, depending on the wet-bulb temperature', () => {
    const kind = (temp: number, dew: number | null) => wet({ temp, dew })!.kind;
    expect([kind(10, 5), kind(1.8, 1.8), kind(1.6, 1.6), kind(0.8, 0.8), kind(0.7, 0.7)]).toEqual([
      'rain',
      'rain',
      'sleet',
      'sleet',
      'snow'
    ]);
    /* precipitation cools in dry air */
    expect([kind(3, -4), kind(3, 3), wet({ temp: null })!.kind]).toEqual(['snow', 'rain', 'rain']);
  });
  it('is freezing rain on cold ground below a warm layer', () => {
    const kind = (temp: number) => wet({ temp, dew: temp }, { warmNose: NOSE })!.kind;
    expect([kind(-2), kind(0.5), kind(0.6), kind(3)]).toEqual(['freezing-rain', 'freezing-rain', 'sleet', 'rain']);
  });
  it('melts at a wet-bulb temperature of 0.75 °C', () => {
    const levels = levelsAt([610, 9.25, 9.25], [1000, 6.25, 6.25], [2000, -3.75, -3.75]);
    expect(wet({ temp: 9.5, dew: 9.5, levels })!.melts).toBeCloseTo(1550, -1);
    expect(wet({ temp: 0, dew: 0, levels })).toMatchObject({ kind: 'snow', melts: null });
  });
  it('has melted at the greatest such height, although it can freeze again in dry air below', () => {
    const levels = levelsAt([610, 9, 8], [1000, 4, -20], [1400, 6, 6], [2000, 2, 2], [2400, -4, -4]);
    const { melts } = wet({ temp: 9.5, dew: 8, levels })!;
    expect([melts! > 2000, melts! < 2400]).toEqual([true, true]);
  });
  it('falls from the lowest layer with enough cover, or else from 1,500 m above the ground', () => {
    const from = (found: Parameters<typeof wet>[1], lift: Partial<Hour['lift']> = {}) =>
      wet({ lift: { ...NO_LIFT, ...lift } }, found)!.from;
    expect(from({})).toBe(2100);
    expect(from({ decks: [deckOf(1800, 2400)] })).toBe(1800);
    expect(from({ decks: [deckOf(1200, 1300, 0.4), deckOf(1800, 2400), deckOf(7000, 8000, 1, 'high')] })).toBe(1800);
    expect(from({ decks: [deckOf(1800, 2400)], thermalCloud: { lo: 1400 } as ThermalCloud })).toBe(1400);
    expect([from({}, { base: 1700 }), from({ decks: [deckOf(620, 2400)] })]).toEqual([1700, 750]);
  });
});
