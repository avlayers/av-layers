import { describe, expect, it } from 'vitest';
import { KREUZJOCH, NEDER } from '../test/zones.ts';
import type { Pos } from './geo.ts';
import { apart, isSendable, LONGEST_M, MOST_POINTS, straightened } from './line.ts';

const [ax, ay] = KREUZJOCH;
describe('a line', () => {
  it('has no two equal points in a row', () => {
    expect(apart([KREUZJOCH, KREUZJOCH, [ax + 0.001, ay], NEDER, KREUZJOCH])).toEqual([KREUZJOCH, NEDER, KREUZJOCH]);
    expect(apart([])).toEqual([]);
  });
  it('is limited to the length of a link in v1 and v2', () => {
    const zigzag = (count: number): Pos[] => Array.from({ length: count }, (_, i) => [ax + (i % 2), ay + i]);
    expect([isSendable(zigzag(30)), isSendable(zigzag(31))]).toEqual([true, false]);
    expect(isSendable([KREUZJOCH, [ax + 7000, ay]])).toBe(false);
    expect([MOST_POINTS, LONGEST_M]).toEqual([30, 500_000]);
  });
});
describe('a line drawn by hand', () => {
  it('keeps its corners', () => {
    const drawn: Pos[] = Array.from({ length: 80 }, (_, i) => (i < 40 ? [ax + i, ay] : [ax + 40, ay + i - 40]));
    expect(straightened(drawn, 1)).toEqual([drawn[0], [ax + 40, ay], drawn.at(-1)]);
  });
  it('is simplified more if it has too many points', () => {
    const wild: Pos[] = Array.from({ length: 200 }, (_, i) => [ax + i, ay + 20 * Math.sin(i / 2)]);
    const line = straightened(wild, 0.01);
    expect(line.length).toBeLessThanOrEqual(MOST_POINTS);
    expect([line[0], line.at(-1)]).toEqual([wild[0], wild.at(-1)]);
  });
});
