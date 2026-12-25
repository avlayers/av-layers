import { describe, expect, it } from 'vitest';
import { airWith, hour } from '../../test/make.ts';
import type { Hour } from '../hour.ts';
import { decksOf, heapOf } from './clouds.ts';
import type { Deck } from './model.ts';

const NO_LIFT = { top: null, climb: 0, base: null, cloudTop: null, clouds: 'none' } as const;
/* the ground lies at 600 m, low cloud ends at 2,600 m and middle cloud at 6,600 m */
const under = (cover: Partial<Hour['cover']>): Hour =>
  hour(12, { cover: { all: null, low: null, mid: null, high: null, ...cover }, lift: NO_LIFT });
const about = (height: number): number => expect.closeTo(height, -2) as number;

describe('a layer of cloud', () => {
  const layer = airWith([[1500, 1900]]);
  it('lies where the air is saturated, and covers what the model says for its height', () => {
    expect(decksOf(under({ low: 0.7, all: 1 }), layer, 0)).toEqual([
      { lo: about(1500), hi: about(1900), k: 0.7, cover: 0.7, guess: false, level: 'low', ice: false }
    ]);
    expect(decksOf(under({ low: 0.05, all: 1 }), layer, 0)).toEqual([]);
  });
  it('is a guess where the model gives only the whole cover', () => {
    expect(decksOf(under({ all: 0.6 }), layer, 0)).toMatchObject([{ cover: 0.6, guess: true }]);
  });
  it('is broken where the air is only damp, as long as somebody forecasts cloud there', () => {
    const damp = airWith([[1500, 1900, 2]]);
    expect(decksOf(under({ low: 0.4 }), damp, 0)).toMatchObject([{ lo: about(1500), hi: about(1900), cover: 0.4 }]);
    expect(decksOf(under({ all: 0.4 }), damp, 0)).toEqual([]);
  });
  it('is not the damp top of the mixed air, nor damp air beside a real layer', () => {
    const top = (mixed: number) => decksOf(under({ low: 0.4 }), airWith([[1500, 1900, 2]]), mixed).length;
    expect([top(1700), top(1800)]).toEqual([1, 0]);
    const both = airWith([
      [1500, 1600],
      [2100, 2300, 2]
    ]);
    expect(decksOf(under({ low: 0.7 }), both, 0)).toMatchObject([{ hi: about(1600) }]);
  });
  it('is cut where the bands of the model meet, unless both parts are as full', () => {
    const thick = airWith([[2000, 4000]]);
    expect(decksOf(under({ low: 0.9, mid: 0.4 }), thick, 0)).toMatchObject([
      { hi: 2600, cover: 0.9, level: 'low' },
      { lo: 2600, cover: 0.4, level: 'mid' }
    ]);
    expect(decksOf(under({ low: 0.7, mid: 0.85 }), thick, 0)).toMatchObject([
      { lo: about(2000), hi: about(4000), cover: 0.85, k: 0.85, level: 'low' }
    ]);
    /* a sliver over the border is no layer */
    expect(decksOf(under({ low: 0.9, mid: 0.4 }), airWith([[2000, 2600]]), 0)).toHaveLength(1);
  });
  it('is made of ice where its top is colder than 20 below', () => {
    const icy = (hi: number) => decksOf(under({ mid: 0.8, high: 0.8 }), airWith([[5000, hi]]), 0)[0]!.ice;
    expect([icy(5700), icy(6000)]).toEqual([false, true]);
  });
});

describe('the clouds on the thermals', () => {
  const LIFT = { top: 1500, climb: 1.5, base: 1500, cloudTop: 1900, clouds: 'cumulus' } as const;
  const DRY = airWith([]);
  const heap = (lift: Partial<Hour['lift']>, more: Partial<Hour> = {}, decks: readonly Deck[] = []) =>
    heapOf(hour(12, { lift: { ...LIFT, ...lift }, ...more }), DRY, decks);
  it('stand between their base and their top', () => {
    expect(heap({})).toEqual({ lo: 1500, hi: 1900, k: 0.2, cover: 0.2, kind: 'cumulus', ice: false, suck: false });
    expect(heap({ cloudTop: null })).toMatchObject({ lo: 1500, hi: 1580 });
  });
  it('need thermals, and a base over the ground', () => {
    expect([heap({ climb: 0.19 }), heap({ base: 749 }), heap({ clouds: 'none' }), heap({ clouds: null })]).toEqual([
      null,
      null,
      null,
      null
    ]);
    expect([heap({ climb: 0.2 }), heap({ base: 750 })].every(Boolean)).toBe(true);
  });
  it('cover what the model says, or more the deeper they are', () => {
    const cover = (lift: Partial<Hour['lift']>, low: number | null, all: number | null = null) =>
      heap(lift, { cover: { all, low, mid: 0, high: 0 } })!.cover;
    expect([cover({}, 0.08), cover({}, 0.5), cover({}, 1)]).toEqual([0.1, 0.5, 0.86]);
    expect([cover({}, 0.07), cover({}, null, 0.3), cover({}, null)]).toEqual([
      0.22 + 400 / 3200,
      0.3,
      0.22 + 400 / 3200
    ]);
    expect([cover({ clouds: 'spread' }, 0.2), cover({ clouds: 'spread' }, 0.9)]).toEqual([0.72, 0.9]);
  });
  it('are towers when they are deep, or with a storm in the hour', () => {
    const kind = (cloudTop: number, more: Partial<Hour> = {}) => heap({ cloudTop }, more)!.kind;
    expect([kind(4500), kind(4501), kind(1900, { storm: 1 }), kind(1900, { storm: 2 })]).toEqual([
      'cumulus',
      'tower',
      'cumulus',
      'tower'
    ]);
    expect(heap({ clouds: 'spread' })!.kind).toBe('spread');
  });
  it('pull a glider in when they are deep over a strong climb', () => {
    const pulls = (depth: number, climb: number) => heap({ cloudTop: 1500 + depth, climb })!.suck;
    expect([pulls(1000, 1.8), pulls(999, 1.8), pulls(1000, 1.7)]).toEqual([true, false, false]);
  });
  it('are a storm cloud in a very deep layer with energy under it, even without thermals', () => {
    const deck = (lo: number, hi: number): Deck => ({
      ...{ lo, hi, k: 1, cover: 1 },
      ...{ ice: true, level: 'low', guess: false }
    });
    const none = { climb: 0, clouds: 'none' } as const;
    expect(heap(none, { cape: 400 }, [deck(700, 5300)])).toEqual({
      ...{ lo: 900, hi: 5300, k: 1, cover: 1 },
      ...{ kind: 'tower', ice: false, suck: true }
    });
    expect(heap(none, { cape: 399 }, [deck(700, 5300)])).toBeNull();
    expect(heap(none, { cape: 0, storm: 2 }, [deck(1000, 5600)])).toMatchObject({ lo: 1000, hi: 5600 });
    expect([heap(none, { cape: 900 }, [deck(700, 5200)]), heap(none, { cape: 900 }, [deck(3600, 9000)])]).toEqual([
      null,
      null
    ]);
  });
});
