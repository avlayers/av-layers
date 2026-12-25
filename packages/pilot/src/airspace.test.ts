import { expect, it } from 'vitest';
import { isUnder, meetsGround, roomOver } from './airspace.ts';
import type { Pos } from './geo.ts';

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
it('begins and ends over the ground of the place where its limits do', () => {
  const [sea, ground] = [3000, 300].map((metres, i) => ({ metres, overGround: i === 1 }));
  expect(roomOver({ floor: ground!, ceiling: sea! }, 1800)).toEqual([2100, 3000]);
  expect(roomOver({ floor: ground!, ceiling: { metres: Infinity, overGround: false } }, 0)).toEqual([300, Infinity]);
});
it('is entered at take-off when it begins near the ground', () => {
  const zone = (low: number, high: number) => ({
    floor: { metres: low, overGround: true },
    ceiling: { metres: high, overGround: true }
  });
  expect([meetsGround(zone(0, 300), 1800), meetsGround(zone(150, 300), 1800)]).toEqual([true, true]);
  expect(meetsGround(zone(160, 300), 1800)).toBe(false);
  expect(meetsGround({ ...zone(0, 0), ceiling: { metres: 1700, overGround: false } }, 1800)).toBe(false);
});
