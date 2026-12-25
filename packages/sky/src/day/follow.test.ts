import { describe, expect, it } from 'vitest';
import { hour } from '../../test/make.ts';
import { read, type Band } from '../read/index.ts';
import { follow, type Follow } from './follow.ts';

type Seen = Readonly<Record<number, readonly Band[]>>;
const band = (lo: number, hi: number, value = 1): Band => ({ lo, hi, value });
/** Follows layers that are given for each hour. */
const followed = (seen: Seen, reach?: number) =>
  follow(
    Object.keys(seen).map(at => read(hour(Number(at)))),
    'shear',
    { layers: ({ hour: { hour: at } }) => seen[at]!, ...(reach === undefined ? {} : { reach }) }
  );
const hoursOf = (seen: Seen, reach?: number) => followed(seen, reach).map(({ hours }) => hours);

describe('a feature with a duration', () => {
  it('has the layer of every hour, and their heights and values', () => {
    const layers = [band(1000, 1200, 1), band(1100, 1400, 3)];
    expect(followed({ 9: [layers[0]!], 10: [layers[1]!], 11: [] })).toEqual([
      { kind: 'shear', hours: [9, 10], layers, lo: [1000, 1100], hi: [1200, 1400], values: [1, 3] }
    ]);
  });
  it('continues while its layers are close enough to each other', () => {
    const next = (lo: number) => hoursOf({ 9: [band(1000, 1200)], 10: [band(lo, lo + 100)] }, 200);
    expect([next(1399), next(1400)]).toEqual([[[9, 10]], [[9], [10]]]);
    expect(hoursOf({ 9: [band(1000, 1200)], 10: [band(1449, 1500)] })).toHaveLength(1);
  });
  it('continues over three-hour steps and ends at a longer gap', () => {
    const shear = [band(1000, 1200)];
    expect(hoursOf({ 6: shear, 9: shear, 12: shear })).toEqual([[6, 9, 12]]);
    expect(hoursOf({ 6: shear, 10: shear })).toEqual([[6], [10]]);
  });
  it('continues with the nearest of several layers, each used once', () => {
    const seen = { 9: [band(1000, 1200, 1), band(1500, 1800, 2)], 10: [band(1350, 1700, 3), band(1400, 1450, 4)] };
    expect(followed(seen).map(({ values }) => values)).toEqual([
      [2, 3],
      [1, 4]
    ]);
  });
});
