import { describe, expect, it } from 'vitest';
import { KREUZJOCH, NEDER } from '../test/zones.ts';
import { between, boxOf, distance, latLon, lengthOf, WORLD, xNear, xy, type Pos } from './geo.ts';
import { isSendable, MAX_LENGTH_M, MAX_POINTS, routeLine, withoutRepeats } from './line.ts';
import { metresTo, placeOn, stopsOn } from './positions.ts';
import { lineInBox, simplified } from './drawing.ts';
import { decodeLine, encodeLine, encodePoints } from './polyline.ts';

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

describe('a line across the date line', () => {
  const east = [
    { lat: 65.9, lon: 179.9 },
    { lat: 65.9, lon: -179.9 }
  ] as const;
  const west = [
    { lat: 65.9, lon: -179.9 },
    { lat: 65.9, lon: 179.9 }
  ] as const;
  const loop = [east[0], east[1], east[0]] as const;

  it('unwraps both directions and closed loops to continuous world copies with canonical latLon', () => {
    for (const places of [east, west, loop]) {
      const line = routeLine(places);
      expect(line[0]![0]).toBeGreaterThanOrEqual(0);
      expect(line[0]![0]).toBeLessThan(WORLD);
      const [x0, , x1] = boxOf(line);
      expect(x1 - x0).toBeLessThan(300);
      expect(isSendable(line)).toBe(true);
      const expectedM = places.length === 3 ? 18_162 : 9_081;
      expect(Math.abs(lengthOf(line) - expectedM) / expectedM).toBeLessThan(0.01);
      expect(line.map(latLon).map(({ lon }) => lon)).toEqual(places.map(({ lon }) => expect.closeTo(lon, 6) as number));
      for (const { lon } of line.map(latLon)) expect(lon >= -180 && lon < 180).toBe(true);
      expect(encodePoints(line)).toBe(encodeLine(places));
      expect(decodeLine(encodeLine(places))).toEqual(line);
    }
    const closed = routeLine(loop);
    expect(closed[2]).toEqual(closed[0]);
  });

  it('keeps midpoints, stops, and nearest-point lookups continuous across ±180°', () => {
    const line = routeLine(east);
    const mid = placeOn(line, lengthOf(line) / 2);
    expect(Math.abs(latLon(mid).lon)).toBeGreaterThan(179.99);
    const stops = stopsOn(line, 3000);
    expect(stops.length).toBeLessThanOrEqual(5);
    for (const stop of stops) expect(Math.abs(latLon(stop).lon)).toBeGreaterThan(179.89);
    /* metresTo handles a query in the opposite world copy */
    expect(metresTo(line, xy(65.9, -179.9), { metres: 0, within: 0 })).toBeCloseTo(lengthOf(line), 0);
    expect(xNear(xy(65.9, -179.9)[0], line[0]![0])).toBeCloseTo(line[1]![0], 6);
  });

  it('deduplicates +180°/-180° repeats and rejects truly oversized crossings', () => {
    expect(withoutRepeats([xy(65.9, 180), xy(65.9, -180)])).toHaveLength(1);
    expect(
      decodeLine(
        encodeLine([
          { lat: 65.9, lon: 180 },
          { lat: 65.9, lon: -180 }
        ])
      )
    ).toBeNull();
    expect(
      decodeLine(
        encodeLine([
          { lat: 65.9, lon: 179.9 },
          { lat: 65.9, lon: -165 }
        ])
      )
    ).toBeNull();
    const tooMany = Array.from({ length: MAX_POINTS + 1 }, (_, i) => ({
      lat: 65.9,
      lon: i % 2 ? -179.95 : 179.95
    }));
    expect(decodeLine(encodeLine(tooMany))).toBeNull();
  });
});

it('keeps a crossing or boundary touch but misses a diagonal outside the view', () => {
  const box = [0, 0, 10, 10] as const;
  expect(
    lineInBox(
      [
        [-10, 5],
        [5, -10]
      ],
      box
    )
  ).toBe(false);
  expect(
    lineInBox(
      [
        [-10, 10],
        [10, -10]
      ],
      box
    )
  ).toBe(true);
  expect(
    lineInBox(
      [
        [-10, 5],
        [20, 5]
      ],
      box
    )
  ).toBe(true);
  expect(lineInBox([[2, 2]], box)).toBe(true);
  const across = routeLine([xy(47, 179.7), xy(47, -179.7)]);
  const [, y] = across[0]!;
  expect(lineInBox(across, [-80, y - 20, 80, y + 20])).toBe(true);
  expect(lineInBox(across, [WORLD / 2 - 80, y - 20, WORLD / 2 + 80, y + 20])).toBe(false);
});
