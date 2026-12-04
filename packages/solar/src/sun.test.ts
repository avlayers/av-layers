import { describe, expect, it } from 'vitest';
import { DEFAULT_HORIZON_DEG, createGridDaylightTester, solarFluxFactor, solarPosition } from './index.js';
import { solarEphemeris } from './position.js';

const seattle = [47.6062, -122.3321] as const;

describe('@av/solar', () => {
  it('computes high noon solar elevation and daylight in Seattle on summer solstice', () => {
    const noonUtc = Date.parse('2025-06-21T20:15:00Z'), pos = solarPosition(...seattle, noonUtc);
    expect(pos.elevationDeg).toBeGreaterThan(64);
    expect(pos.elevationDeg).toBeLessThan(67);
    expect(pos.isDaylight).toBe(true);
    expect(solarFluxFactor(...seattle, noonUtc)).toBeGreaterThan(0.85);
  });

  it('computes nighttime elevation and zero solar flux at local midnight', () => {
    const midnightUtc = Date.parse('2025-06-21T08:00:00Z'), pos = solarPosition(...seattle, midnightUtc);
    expect(pos.elevationDeg).toBeLessThan(-15);
    expect(pos.isDaylight).toBe(false);
    expect(solarFluxFactor(...seattle, midnightUtc)).toBe(0);
  });

  it('evaluates regular-latlon and projected grid daylight identically to point solarPosition and rejects out-of-bounds indices', () => {
    const timestamps = [Date.parse('2026-03-29T11:00:00Z'), Date.parse('2026-03-29T12:00:00Z')];
    const width = 4, height = 3, latOf = (row: number) => 60 - row * 30, lonOf = (col: number) => -120 + col * 60;
    const [regular, projected] = [
      { kind: 'regular-latlon' as const, width, height, lat0: 60, lon0: -120, dx: 60, dy: -30 },
      { kind: 'projected' as const, width, height, gridToGeographic: (col: number, row: number) => ({ lat: latOf(row), lon: lonOf(col) }) }
    ].map(grid => createGridDaylightTester(grid, timestamps, DEFAULT_HORIZON_DEG));
    for (let row = 0; row < height; row += 1) for (let col = 0; col < width; col += 1) {
      const index = row * width + col, expected = timestamps.some(ms => solarPosition(latOf(row), lonOf(col), ms).isDaylight);
      expect([regular!(index), projected!(index)]).toEqual([expected, expected]);
    }
    // Out-of-bounds or non-integer indices must never evaluate true even when horizonDeg < 0
    for (const badIndex of [-1, 12, 999, 1.5, NaN]) expect([regular!(badIndex), projected!(badIndex)]).toEqual([false, false]);
    // At 11:00-12:00 UTC on the equator (row 1): col 0 (lon -120, ~03:00 local) is dark; col 2 (lon 0, 11:00 local) is bright.
    expect(regular!(1 * width + 0)).toBe(false);
    expect(regular!(1 * width + 2)).toBe(true);
    expect(solarEphemeris(timestamps[0]!).distanceFactor).toBeGreaterThan(0.95);
  });

  it('guards against non-finite inputs without throwing or returning NaN normal sunrises', () => {
    expect(solarEphemeris(NaN).declinationDeg).toBeNaN();
    expect(solarPosition(NaN, -122, Date.now()).isDaylight).toBe(false);
    expect(solarFluxFactor(NaN, -122, Date.now())).toBe(0);
  });
});
