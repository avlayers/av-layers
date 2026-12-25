import { describe, expect, it } from 'vitest';
import { bearing, distance, inRing, latLon, metresPerUnit, octant, pointName, step, WORLD, xy } from './geo.ts';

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
});
it('have the eight wind directions', () => {
  expect([0, 44, 46, 181, 359, -90].map(pointName)).toEqual(['N', 'NE', 'NE', 'S', 'N', 'W']);
  expect(octant(337)).toBe(7);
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
