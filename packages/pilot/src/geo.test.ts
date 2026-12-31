import { describe, expect, it } from 'vitest';
import { destinationPoint, distanceM } from '@av/contracts/geometry';
import {
  bearing,
  distance,
  doMeet,
  inRing,
  latLon,
  metresPerUnit,
  pointName,
  scaleOf,
  step,
  WORLD,
  xy,
  zoomOf
} from './geo.ts';

describe('world units', () => {
  it('convert to degrees and back', () => {
    for (const [lat, lon] of [
      [47.0986, 11.3243],
      [-44.5, 169],
      [0, 0],
      [65, -170]
    ] as const) {
      const back = latLon(xy(lat, lon));
      expect(back.lat).toBeCloseTo(lat, 9);
      expect(back.lon).toBeCloseTo(lon, 9);
    }
    expect(xy(0, 0)).toEqual([WORLD / 2, WORLD / 2]);
    expect(zoomOf(scaleOf(9.4))).toBeCloseTo(9.4, 9);
  });
  it('have the right distances', () => {
    /* Innsbruck to Munich, 99.6 km on the great circle */
    expect(distance(xy(47.2692, 11.4041), xy(48.1351, 11.582)) / 1000).toBeCloseTo(97.2, 0);
    expect(metresPerUnit(xy(47, 11)[1])).toBeCloseTo(74.1, 0);
  });
  it('move in a direction and back', () => {
    const from = xy(47, 11);
    for (const degrees of [0, 45, 90, 200, 315]) {
      const to = step(from, degrees, 5000);
      expect(distance(from, to)).toBeCloseTo(5000, -1);
      expect(bearing(from, to)).toBeCloseTo(degrees, 0);
    }
  });
  it('matches great-circle distance within 0.02 % on legs up to 50 km across latitudes', () => {
    for (const lat of [-45, 0, 30, 47, 61]) {
      const a = { lat, lon: 11 };
      for (const metres of [5_000, 50_000]) {
        for (const deg of [0, 45, 90, 210]) {
          const b = destinationPoint(a, deg, metres);
          const got = distance(xy(a.lat, a.lon), xy(b.lat, b.lon));
          const want = distanceM(a, b);
          expect(Math.abs(got - want) / want, `lat=${lat} m=${metres} deg=${deg}`).toBeLessThan(0.0002);
        }
      }
    }
  });
});
it('have the eight wind directions', () => {
  expect([0, 44, 46, 181, 337, 359, -90].map(pointName)).toEqual(['N', 'NE', 'NE', 'S', 'NW', 'N', 'W']);
});
it('detect points inside of a ring', () => {
  const ring = [
    [0, 0],
    [10, 0],
    [10, 10],
    [5, 4],
    [0, 10]
  ] as const;
  expect([inRing([2, 2], ring), inRing([5, 8], ring), inRing([-1, 5], ring)]).toEqual([true, false, false]);
});
describe('segment intersection', () => {
  it('rejects collinear disjoint segments on horizontal, vertical, and diagonal lines', () => {
    expect(doMeet([0, 0], [2, 0], [3, 0], [5, 0])).toBe(false);
    expect(doMeet([3, 0], [5, 0], [0, 0], [2, 0])).toBe(false);
    expect(doMeet([0, 0], [0, 2], [0, 3], [0, 5])).toBe(false);
    expect(doMeet([0, 0], [2, 2], [4, 4], [6, 6])).toBe(false);
    expect(doMeet([2, 2], [0, 0], [6, 6], [4, 4])).toBe(false);
  });
  it('detects collinear overlapping segments and endpoint touches', () => {
    expect(doMeet([0, 0], [4, 0], [2, 0], [6, 0])).toBe(true);
    expect(doMeet([0, 0], [6, 0], [2, 0], [4, 0])).toBe(true);
    expect(doMeet([0, 0], [2, 0], [2, 0], [5, 0])).toBe(true);
    expect(doMeet([0, 0], [0, 4], [0, 2], [0, 6])).toBe(true);
    expect(doMeet([0, 0], [4, 4], [2, 2], [6, 6])).toBe(true);
    expect(doMeet([0, 0], [2, 2], [2, 2], [4, 4])).toBe(true);
  });
  it('handles crossing, T-junction, and degenerate zero-length segments', () => {
    expect(doMeet([0, 0], [4, 4], [0, 4], [4, 0])).toBe(true);
    expect(doMeet([0, 0], [4, 0], [2, 0], [2, 4])).toBe(true);
    expect(doMeet([0, 0], [4, 0], [5, 0], [5, 4])).toBe(false);
    expect(doMeet([2, 0], [2, 0], [0, 0], [4, 0])).toBe(true);
    expect(doMeet([5, 0], [5, 0], [0, 0], [4, 0])).toBe(false);
  });
});
