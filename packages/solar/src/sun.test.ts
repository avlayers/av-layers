import { describe, expect, it } from 'vitest';
import { DEFAULT_HORIZON_DEG, createGridDaylightTester, isDaylightAtTimestamps, solarEphemeris, solarFluxFactor, solarPosition, sunriseSunset } from './index.js';

const seattle = [47.6062, -122.3321] as const, tromso = [69.6492, 18.9553] as const;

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

  it('computes normal, polar-day, and polar-night sunrise/sunset regimes', () => {
    const summer = Date.parse('2025-06-21T00:00:00Z');
    const normal = sunriseSunset(...seattle, summer);
    expect(normal.kind).toBe('normal');
    expect(normal.dayLengthHours).toBeGreaterThan(15.5);
    expect(normal.dayLengthHours).toBeLessThan(16.2);
    expect(normal.sunriseMs).not.toBeNull();
    expect(normal.sunsetMs).not.toBeNull();
    expect(normal.sunsetMs! - normal.sunriseMs!).toBeGreaterThan(15 * 3_600_000);
    expect(sunriseSunset(...tromso, summer)).toMatchObject({ kind: 'polar-day', dayLengthHours: 24, sunriseMs: null, sunsetMs: null });
    expect(sunriseSunset(...tromso, Date.parse('2025-12-21T00:00:00Z')))
      .toMatchObject({ kind: 'polar-night', dayLengthHours: 0, sunriseMs: null, sunsetMs: null });
  });

  it('evaluates regular-latlon and projected grid daylight identically to point solarPosition and rejects out-of-bounds indices', () => {
    const timestamps = [Date.parse('2026-03-29T11:00:00Z'), Date.parse('2026-03-29T12:00:00Z')];
    const width = 4, height = 3, latOf = (row: number) => 60 - row * 30, lonOf = (col: number) => -120 + col * 60;
    const [regular, contracts, projected] = [
      { kind: 'regular-latlon' as const, width, height, north: 60, west: -120, dLat: 30, dLon: 60 },
      { kind: 'regular-latlon' as const, width, height, lat0: 60, lon0: -120, dx: 60, dy: -30 },
      { kind: 'projected' as const, width, height, gridToGeographic: (col: number, row: number) => ({ lat: latOf(row), lon: lonOf(col) }) }
    ].map(grid => createGridDaylightTester(grid, timestamps, DEFAULT_HORIZON_DEG));
    for (let row = 0; row < height; row += 1) for (let col = 0; col < width; col += 1) {
      const index = row * width + col, expected = isDaylightAtTimestamps(latOf(row), lonOf(col), timestamps, DEFAULT_HORIZON_DEG);
      expect([regular!(index), contracts!(index), projected!(index)]).toEqual([expected, expected, expected]);
    }
    // Out-of-bounds or non-integer indices must never evaluate true even when horizonDeg < 0
    for (const badIndex of [-1, 12, 999, 1.5, NaN]) expect([regular!(badIndex), contracts!(badIndex), projected!(badIndex)]).toEqual([false, false, false]);
    // At 11:00-12:00 UTC on the equator (row 1): col 0 (lon -120, ~03:00 local) is dark; col 2 (lon 0, 11:00 local) is bright.
    expect(regular!(1 * width + 0)).toBe(false);
    expect(regular!(1 * width + 2)).toBe(true);
    expect(solarEphemeris(timestamps[0]!).distanceFactor).toBeGreaterThan(0.95);
  });

  it('guards against non-finite inputs without throwing or returning NaN normal sunrises', () => {
    expect(solarEphemeris(NaN).declinationDeg).toBeNaN();
    expect(solarPosition(NaN, -122, Date.now()).isDaylight).toBe(false);
    expect(solarFluxFactor(NaN, -122, Date.now())).toBe(0);
    expect(sunriseSunset(NaN, -122, Date.now())).toEqual({ kind: 'polar-night', solarNoonMs: NaN, sunriseMs: null, sunsetMs: null, dayLengthHours: 0 });
  });
});
