import { describe, expect, it } from 'vitest';
import { hour } from '../../test/make.ts';
import { read, type Band } from '../read/index.ts';
import { follow, type Follow } from './follow.ts';

type Seen = Readonly<Record<number, readonly Band[]>>;
const band = (lo: number, hi: number, k = 1): Band => ({ lo, hi, k });
/** Follows layers that are given for each hour. */
const followed = (seen: Seen, more: Partial<Follow<Band>> = {}) =>
  follow(
    Object.keys(seen).map(at => read(hour(Number(at)))),
    'lid',
    { bands: ({ hour: { hour: at } }) => seen[at]!, ...more }
  );
const hoursOf = (seen: Seen, more: Partial<Follow<Band>> = {}) => followed(seen, more).map(({ hours }) => hours);

describe('a thing with a duration', () => {
  it('has a height and a strength for every hour', () => {
    expect(followed({ 9: [band(1000, 1200, 1)], 10: [band(1100, 1400, 3)], 11: [] })).toEqual([
      { kind: 'lid', hours: [9, 10], lo: [1000, 1100], hi: [1200, 1400], k: [1, 3], fact: {} }
    ]);
  });
  it('continues while its layers are close enough to each other', () => {
    const next = (lo: number) => hoursOf({ 9: [band(1000, 1200)], 10: [band(lo, lo + 100)] }, { reach: 200 });
    expect([next(1399), next(1400)]).toEqual([[[9, 10]], [[9], [10]]]);
    expect(hoursOf({ 9: [band(1000, 1200)], 10: [band(1449, 1500)] })).toHaveLength(1);
  });
  it('continues over three-hour steps and ends at a longer gap', () => {
    const lid = [band(1000, 1200)];
    expect(hoursOf({ 6: lid, 9: lid, 12: lid })).toEqual([[6, 9, 12]]);
    expect(hoursOf({ 6: lid, 10: lid })).toEqual([[6], [10]]);
  });
  it('continues with the nearest of several layers, each used once', () => {
    const seen = { 9: [band(1000, 1200, 1), band(1500, 1800, 2)], 10: [band(1350, 1700, 3), band(1400, 1450, 4)] };
    expect(followed(seen).map(({ k }) => k)).toEqual([
      [2, 3],
      [1, 4]
    ]);
  });
  it('keeps the greatest numbers, true once true, and the latest text', () => {
    const facts = { 9: { strength: 2, torn: true, kind: 'cumulus' }, 10: { strength: 1, torn: false, kind: 'spread' } };
    const lid = [band(1000, 1200)];
    const [thing] = followed({ 9: lid, 10: lid }, { fact: (_, air) => facts[air.hour.hour as 9 | 10] });
    expect(thing!.fact).toEqual({ strength: 2, torn: true, kind: 'spread' });
  });
});
