import { describe, expect, it } from 'vitest';
import { airWith, hour } from '../../test/make.ts';
import type { Hour } from '../hour.ts';
import { areOneCloud, decksOf, thermalCloudOf } from './clouds.ts';
import type { Deck, ThermalCloud } from './model.ts';

const NO_LIFT = { top: null, climb: 0, base: null, cloudTop: null, clouds: 'none' } as const;
/* ground at 600 m, low cloud up to 2,600 m, medium cloud up to 6,600 m */
const under = (cover: Partial<Hour['cover']>): Hour =>
  hour(12, { cover: { all: null, low: null, mid: null, high: null, ...cover }, lift: NO_LIFT });
const about = (height: number): number => expect.closeTo(height, -2) as number;

describe('a cloud layer', () => {
  const layer = airWith([[1500, 1900]]);
  it('is where the air is saturated, with the cover of the model for its height', () => {
    expect(decksOf(under({ low: 0.7, all: 1 }), layer, 0)).toEqual([
      { lo: about(1500), hi: about(1900), value: 0.7, cover: 0.7, isEstimate: false, level: 'low', ice: false }
    ]);
    expect(decksOf(under({ low: 0.05, all: 1 }), layer, 0)).toEqual([]);
  });
  it('is an estimate if the model has only the total cover', () => {
    expect(decksOf(under({ all: 0.6 }), layer, 0)).toMatchObject([{ cover: 0.6, isEstimate: true }]);
  });
  it('is broken in humid air if the forecast has cloud there', () => {
    const damp = airWith([[1500, 1900, 2]]);
    expect(decksOf(under({ low: 0.4 }), damp, 0)).toMatchObject([{ lo: about(1500), hi: about(1900), cover: 0.4 }]);
    expect(decksOf(under({ all: 0.4 }), damp, 0)).toEqual([]);
  });
  it('is not the humid top of the mixed air, nor humid air beside a real layer', () => {
    const top = (mixed: number) => decksOf(under({ low: 0.4 }), airWith([[1500, 1900, 2]]), mixed).length;
    expect([top(1700), top(1800)]).toEqual([1, 0]);
    const both = airWith([
      [1500, 1600],
      [2100, 2300, 2]
    ]);
    expect(decksOf(under({ low: 0.7 }), both, 0)).toMatchObject([{ hi: about(1600) }]);
  });
  it('is split at the height bands of the model unless both parts have the same cover', () => {
    const thick = airWith([[2000, 4000]]);
    expect(decksOf(under({ low: 0.9, mid: 0.4 }), thick, 0)).toMatchObject([
      { hi: 2600, cover: 0.9, level: 'low' },
      { lo: 2600, cover: 0.4, level: 'mid' }
    ]);
    expect(decksOf(under({ low: 0.7, mid: 0.85 }), thick, 0)).toMatchObject([
      { lo: about(2000), hi: about(4000), cover: 0.85, value: 0.85, level: 'low' }
    ]);
    /* a thin part above the border is not a layer of its own */
    expect(decksOf(under({ low: 0.9, mid: 0.4 }), airWith([[2000, 2600]]), 0)).toHaveLength(1);
  });
  it('consists of ice if its top is colder than −20 °C', () => {
    const icy = (hi: number) => decksOf(under({ mid: 0.8, high: 0.8 }), airWith([[5000, hi]]), 0)[0]!.ice;
    expect([icy(5700), icy(6000)]).toEqual([false, true]);
  });
  it('keeps ice from the upper part when contiguous band parts merge', () => {
    const deep = decksOf(under({ low: 0.8, mid: 0.8 }), airWith([[2000, 6200]]), 0);
    expect(deep).toMatchObject([{ lo: about(2000), hi: about(6200), ice: true }]);
    const warm = decksOf(under({ low: 0.8, mid: 0.8 }), airWith([[2000, 4000]]), 0);
    expect(warm).toMatchObject([{ lo: about(2000), hi: about(4000), ice: false }]);
  });
});

describe('clouds of thermals', () => {
  const LIFT = { top: 1500, climb: 1.5, base: 1500, cloudTop: 1900, clouds: 'cumulus' } as const;
  const DRY = airWith([]);
  const cloudOf = (lift: Partial<Hour['lift']>, more: Partial<Hour> = {}, decks: readonly Deck[] = []) =>
    thermalCloudOf(hour(12, { lift: { ...LIFT, ...lift }, ...more }), DRY, decks);
  it('are between their base and their top', () => {
    expect(cloudOf({})).toEqual({
      lo: 1500,
      hi: 1900,
      value: 0.2,
      cover: 0.2,
      kind: 'cumulus',
      ice: false,
      cloudSuck: false
    });
    expect(cloudOf({ cloudTop: null })).toMatchObject({ lo: 1500, hi: 1580 });
  });
  it('are there if the forecast has them, also over thermals too weak to climb, and from the ground up', () => {
    expect([cloudOf({ clouds: 'none' }), cloudOf({ clouds: null }), cloudOf({ base: null })]).toEqual([
      null,
      null,
      null
    ]);
    expect([cloudOf({ climb: 0 }), cloudOf({ base: 600 })]).toMatchObject([{ lo: 1500 }, { lo: 600 }]);
  });
  it('fill the humid air around their base', () => {
    const topIn = (lo: number, hi: number) => thermalCloudOf(hour(12, { lift: LIFT }), airWith([[lo, hi, 2]]), [])!.hi;
    expect([topIn(1450, 2500), topIn(1650, 2500), topIn(1750, 2500), topIn(1450, 1700)]).toEqual([
      ...[about(2500), about(2500)],
      ...[1900, 1900]
    ]);
  });
  it('have the cover of the model, or more with increasing depth', () => {
    const cover = (lift: Partial<Hour['lift']>, low: number | null, all: number | null = null) =>
      cloudOf(lift, { cover: { all, low, mid: 0, high: 0 } })!.cover;
    expect([cover({}, 0.08), cover({}, 0.5), cover({}, 1)]).toEqual([0.1, 0.5, 0.86]);
    expect([cover({}, 0.07), cover({}, null, 0.3), cover({}, null)]).toEqual([
      0.22 + 400 / 3200,
      0.3,
      0.22 + 400 / 3200
    ]);
    expect([cover({ clouds: 'spread' }, 0.2), cover({ clouds: 'spread' }, 0.9)]).toEqual([0.72, 0.9]);
    /* with a base above the low clouds they are in the total cover, unless a closed layer is */
    expect([cover({}, 0, 0.4), cover({}, 0, 0.61), cover({ clouds: 'spread' }, 0, 1)]).toEqual([
      0.4,
      0.22 + 400 / 3200,
      0.85
    ]);
  });
  it('are storm clouds if they are deep, or with a storm in the hour', () => {
    const kind = (cloudTop: number, more: Partial<Hour> = {}) => cloudOf({ cloudTop }, more)!.kind;
    expect([kind(4500), kind(4501), kind(1900, { storm: 1 }), kind(1900, { storm: 2 })]).toEqual([
      'cumulus',
      'tower',
      'cumulus',
      'tower'
    ]);
    expect(cloudOf({ clouds: 'spread' })!.kind).toBe('spread');
  });
  it('have cloud suck if they are deep above strong lift', () => {
    const pulls = (depth: number, climb: number) => cloudOf({ cloudTop: 1500 + depth, climb })!.cloudSuck;
    expect([pulls(1000, 1.8), pulls(999, 1.8), pulls(1000, 1.7)]).toEqual([true, false, false]);
  });
  it('include a storm cloud in a very deep layer with enough energy, also without thermals', () => {
    const deck = (lo: number, hi: number): Deck => ({
      ...{ lo, hi, value: 1, cover: 1 },
      ...{ ice: true, level: 'low', isEstimate: false }
    });
    const none = { climb: 0, clouds: 'none' } as const;
    expect(cloudOf(none, { cape: 400 }, [deck(700, 5300)])).toEqual({
      ...{ lo: 900, hi: 5300, value: 1, cover: 1 },
      ...{ kind: 'tower', ice: false, cloudSuck: true }
    });
    expect(cloudOf(none, { cape: 399 }, [deck(700, 5300)])).toBeNull();
    expect(cloudOf(none, { cape: 0, storm: 2 }, [deck(1000, 5600)])).toMatchObject({ lo: 1000, hi: 5600 });
    expect([cloudOf(none, { cape: 900 }, [deck(700, 5200)]), cloudOf(none, { cape: 900 }, [deck(3600, 9000)])]).toEqual(
      [null, null]
    );
  });
});
describe('the clouds of two neighbouring hours', () => {
  const cloud = (lo: number, hi: number, kind: ThermalCloud['kind'] = 'cumulus'): ThermalCloud => ({
    ...{ lo, hi, kind, value: 0.4, cover: 0.4 },
    ...{ ice: false, cloudSuck: false }
  });
  it('are one with a height in common, or with half of the shallower one if one of them spreads', () => {
    const next = (lo: number, kind?: ThermalCloud['kind']) => areOneCloud(cloud(1000, 1500), cloud(lo, lo + 500, kind));
    expect([next(1499), next(1500), next(1249, 'spread'), next(1251, 'spread')]).toEqual([true, false, true, false]);
  });
  it('are two if one is suddenly three times as deep and a tower, or spreads', () => {
    const next = (depth: number, times: number, kind?: ThermalCloud['kind']) =>
      areOneCloud(cloud(1000, 1000 + depth / times), cloud(1000, 1000 + depth, kind));
    expect([next(1800, 2.5), next(1800, 3.2), next(900, 3.2), next(900, 3.2, 'spread')]).toEqual([
      true,
      false,
      true,
      false
    ]);
  });
});
