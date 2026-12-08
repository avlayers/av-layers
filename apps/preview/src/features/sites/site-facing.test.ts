import { describe, expect, it } from 'vitest';
import { facingFromHeights, facingSamplePoints, facingSectors, widenSectors } from './site-facing';

describe('site-facing', () => {
  it('detects faced sectors from 16 bearing drops, returning 0 on flat ground or NaN', () => {
    // Bearing 8 is south (180°); drops of 100 m along 6, 7, 8, 9, 10 face S.
    const south = Array.from({ length: 16 }, (_, k) => k === 8 ? 100 : k === 7 || k === 9 ? 60 : 0);
    expect(facingSectors(south)).toBe(2 << 8);
    expect(facingSectors(new Array(16).fill(100))).toBe(0xaaaa);
    expect(facingSectors(new Array(16).fill(20))).toBe(0);
    expect(facingSectors([Number.NaN, ...new Array(15).fill(100)])).toBe(0);
    expect(facingSectors([])).toBe(0);
  });

  it('widens every good sector to give its two compass neighbours at least possible', () => {
    expect(widenSectors(2)).toBe(2 | 1 << 2 | 1 << 14);
    expect(widenSectors(2 << 8)).toBe(1 << 6 | 2 << 8 | 1 << 10);
    expect(widenSectors(1 << 4)).toBe(1 << 4);
    expect(widenSectors(0)).toBe(0);
  });

  it('generates 145 sample points around center and computes widened sectors from their heights', () => {
    const center = { lat: 46, lon: 7 };
    const points = facingSamplePoints(center);
    expect(points).toHaveLength(1 + 16 * 9);
    expect(points[0]).toEqual(center);
    // Ground drops south (lat < center.lat): south-facing widened to SE, S, SW.
    const southSlope = points.map(point => 1000 - Math.max(0, (center.lat - point.lat) * 111_000 * 0.3));
    expect(facingFromHeights(southSlope)).toBe(1 << 6 | 2 << 8 | 1 << 10);
    // Flat ground yields 0 (estimated, no sectors) rather than null.
    expect(facingFromHeights(points.map(() => 500))).toBe(0);
    // Missing terrain height yields null so the caller retries later.
    const missing = [...southSlope]; missing[10] = Number.NaN;
    expect(facingFromHeights(missing)).toBeNull();
    expect(facingFromHeights([Number.NaN, ...southSlope.slice(1)])).toBeNull();
  });
});
