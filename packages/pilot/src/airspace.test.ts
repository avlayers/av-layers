import { expect, it } from 'vitest';
import { isCrossed, isUnder, limitsOver, meetsGround } from './airspace.ts';
import type { Pos } from './geo.ts';
import { areasOf } from './zoneparts.ts';

const square = (from: number, to: number): readonly Pos[] => [
  [from, from],
  [to, from],
  [to, to],
  [from, to]
];
it('has holes', () => {
  const zone = { rings: [square(0, 10), square(4, 6)] };
  expect([isUnder(zone, [1, 1]), isUnder(zone, [5, 5]), isUnder(zone, [11, 5])]).toEqual([true, false, false]);
});
it('has parts, each with its own holes', () => {
  const [near, hole, island, far] = [square(0, 10), square(2, 8), square(4, 6), square(20, 30)];
  expect(areasOf({ rings: [near, hole, island, far] })).toEqual([[near, hole], [island], [far]]);
  expect(areasOf({ rings: [hole, near] })).toEqual([[near, hole]]);
  expect(areasOf({ rings: [] })).toEqual([]);
});
it('covers the area inside its line, not the box around it', () => {
  const triangle: readonly Pos[] = [
    [0, 0],
    [10, 0],
    [0, 10]
  ];
  expect([isUnder({ rings: [triangle] }, [2, 2]), isUnder({ rings: [triangle] }, [9, 9])]).toEqual([true, false]);
});
it('is crossed by a line through a corner, and by one that stays inside', () => {
  const zone = { rings: [square(0, 10), square(4, 6)] };
  const lines: readonly (readonly [Pos, Pos, boolean])[] = [
    [[-1, 1], [1, -1], true],
    [[-1, 0.5], [11, 0.5], true],
    [[1, 1], [2, 2], true],
    [[5, 5], [5, 12], true],
    [[4.5, 4.5], [5.5, 5.5], false],
    [[-1, 0.9], [0.9, -1], false],
    [[-1, 20], [20, -1], true],
    [[-2, 3], [-1, 12], false],
    [[12, 12], [20, 20], false]
  ];
  for (const [from, to, is] of lines) {
    expect(isCrossed(zone, from, to), JSON.stringify([from, to])).toBe(is);
    expect(isCrossed(zone, to, from), JSON.stringify([to, from])).toBe(is);
  }
});
it('has limits relative to the ground of the place if they are published that way', () => {
  const [sea, ground] = [3000, 300].map((metres, i) => ({ metres, overGround: i === 1 }));
  expect(limitsOver({ floor: ground!, ceiling: sea! }, 1800)).toEqual([2100, 3000]);
  expect(limitsOver({ floor: ground!, ceiling: { metres: Infinity, overGround: false } }, 0)).toEqual([300, Infinity]);
});
it('starts at the ground if its floor is at sea level, also below sea level', () => {
  const zone = { floor: { metres: 0, overGround: false }, ceiling: { metres: 900, overGround: false } };
  expect([limitsOver(zone, -390), limitsOver(zone, 500)]).toEqual([
    [-390, 900],
    [0, 900]
  ]);
  expect([meetsGround(zone, -390), meetsGround(zone, 500)]).toEqual([true, true]);
});
it('affects a launch if it starts close to the ground', () => {
  const zone = (low: number, high: number) => ({
    floor: { metres: low, overGround: true },
    ceiling: { metres: high, overGround: true }
  });
  expect([meetsGround(zone(0, 300), 1800), meetsGround(zone(150, 300), 1800)]).toEqual([true, true]);
  expect(meetsGround(zone(160, 300), 1800)).toBe(false);
  expect(meetsGround({ ...zone(0, 0), ceiling: { metres: 1700, overGround: false } }, 1800)).toBe(false);
});
