import { describe, expect, it } from 'vitest';
import { KREUZJOCH, NEDER } from '../test/zones.ts';
import { between, distance, type Pos } from './geo.ts';
import { isSendable, MAX_LENGTH_M, MAX_POINTS, metresTo, placeOn, simplified, withoutRepeats } from './line.ts';

const [ax, ay] = KREUZJOCH;
describe('a line', () => {
  it('has no two equal points in a row', () => {
    expect(withoutRepeats([KREUZJOCH, KREUZJOCH, [ax + 0.001, ay], NEDER, KREUZJOCH])).toEqual([
      KREUZJOCH,
      NEDER,
      KREUZJOCH
    ]);
    expect(withoutRepeats([])).toEqual([]);
  });
  it('is limited to the length of a link in v1 and v2', () => {
    const zigzag = (count: number): Pos[] => Array.from({ length: count }, (_, i) => [ax + (i % 2), ay + i]);
    expect([isSendable(zigzag(30)), isSendable(zigzag(31))]).toEqual([true, false]);
    expect(isSendable([KREUZJOCH, [ax + 7000, ay]])).toBe(false);
    expect([MAX_POINTS, MAX_LENGTH_M]).toEqual([30, 500_000]);
  });
  it('has the nearest place to any other, on the way back the next one to the last', () => {
    const [start, turn, end]: readonly Pos[] = [KREUZJOCH, [ax + 100, ay], [ax, ay + 2]];
    const line = [start!, turn!, end!];
    const out = distance(start!, turn!);
    const near = (x: number, y: number, metres: number) =>
      metresTo(line, [ax + x, ay + y], { metres, within: 4 }) / out;
    expect([near(-50, -9, 0), near(30, -9, 0), near(100, 40, 0)]).toEqual(
      [0, 0.3, 1].map(one => expect.closeTo(one, 2))
    );
    expect([near(60, 1, out * 0.5), near(60, 1, out * 1.5)]).toEqual([0.6, 1.4].map(one => expect.closeTo(one, 1)));
  });
  it('places points cleanly at zero, negative, and past-end distances even with coincident points', () => {
    const leg = distance(KREUZJOCH, NEDER);
    const withDupes: readonly Pos[] = [KREUZJOCH, KREUZJOCH, NEDER, NEDER, [ax + 20, ay]];
    expect(placeOn(withDupes, 0)).toEqual(KREUZJOCH);
    expect(placeOn(withDupes, -50)).toEqual(KREUZJOCH);
    const mid = placeOn(withDupes, leg / 2);
    expect(mid.every(Number.isFinite)).toBe(true);
    expect(mid).toEqual(between(KREUZJOCH, NEDER, 0.5));
    const afterMidDupe = placeOn(withDupes, leg + 100);
    expect(afterMidDupe.every(Number.isFinite)).toBe(true);
    expect(distance(NEDER, afterMidDupe)).toBeCloseTo(100, -1);
    expect(placeOn([KREUZJOCH, KREUZJOCH], 100)).toEqual(KREUZJOCH);
    expect(placeOn(withDupes, 1e9)).toEqual([ax + 20, ay]);
  });
});
describe('a line drawn by hand', () => {
  it('keeps its corners', () => {
    const drawn: Pos[] = Array.from({ length: 80 }, (_, i) => (i < 40 ? [ax + i, ay] : [ax + 40, ay + i - 40]));
    expect(simplified(drawn, 1)).toEqual([drawn[0], [ax + 40, ay], drawn.at(-1)]);
  });
  it('is simplified more if it has too many points', () => {
    const wild: Pos[] = Array.from({ length: 200 }, (_, i) => [ax + i, ay + 20 * Math.sin(i / 2)]);
    const line = simplified(wild, 0.01);
    expect(line.length).toBeLessThanOrEqual(MAX_POINTS);
    expect([line[0], line.at(-1)]).toEqual([wild[0], wild.at(-1)]);
  });
  it('terminates when tolerance is zero, negative, or NaN', () => {
    const wild: Pos[] = Array.from({ length: 200 }, (_, i) => [ax + i, ay + 20 * Math.sin(i / 2)]);
    for (const off of [0, -1, Number.NaN]) {
      const line = simplified(wild, off);
      expect(line.length).toBeLessThanOrEqual(MAX_POINTS);
      expect([line[0], line.at(-1)]).toEqual([wild[0], wild.at(-1)]);
    }
    const collinear: readonly Pos[] = [
      [0, 0],
      [1, 0],
      [2, 0]
    ];
    expect(simplified(collinear, -1)).toEqual([collinear[0], collinear.at(-1)]);
  });
});
