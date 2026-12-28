import { describe, expect, it } from 'vitest';
import { gridSchema } from './grid-schema.js';
import { decodeRoutePack, encodeRoutePack, routePackDays, routePackHeader, routePackScale } from './route-pack.js';

const hourly = (count: number, first: string, stepMs = 3_600_000) => Array.from({ length: count }, (_, i) => ({ validTime: new Date(Date.parse(first) + i * stepMs).toISOString() }));
const grid = (lon0: number, wrapLongitude = false) => gridSchema.parse({ kind: 'regular-latlon', width: wrapLongitude ? 360 : 21, height: 11, lon0, lat0: -40, dx: 1, dy: -1, wrapLongitude, earthRadiusM: 6371229 });

it('rejects a negative cell count even when native cells balance the payload length', () => {
  const empty = { values: new Int16Array(), flags: new Uint8Array() };
  const bytes = encodeRoutePack({
    version: 2, buildId: 'b', block: [0, 0], columns: -1, rows: 1, frames: ['f0'],
    layers: ['star-rating'], scales: [1], ...empty,
    native: { cells: [0], layers: ['star-rating-reason'], scales: [1], ...empty }
  });
  expect(() => routePackHeader(bytes)).toThrow(RangeError);
  expect(() => decodeRoutePack(bytes)).toThrow(RangeError);
});

describe('routePackDays', () => {
  it('keeps every star reason code (4080: all checks and flags, the last factor) exact in 16 bits', () => {
    const scale = routePackScale([4080, 12]);
    expect([4080, 12].map(code => Math.round(code * scale) / scale)).toEqual([4080, 12]);
    expect(4080 * scale).toBeLessThanOrEqual(32767);
  });
  it('ends a pack where solar time at the grid centre passes 03:00', () => {
    // Centre 170°E runs 11 h 20 min ahead of UTC: 03:00 there is 15:40 UTC.
    expect(routePackDays(hourly(48, '2026-12-03T13:00:00Z'), grid(160))).toEqual([[0, 3], [3, 24], [27, 21]]);
  });

  it('takes UTC on a grid that wraps the globe', () => {
    expect(routePackDays(hourly(30, '2026-12-03T01:00:00Z'), grid(-180, true))).toEqual([[0, 2], [2, 24], [26, 4]]);
  });

  it('keeps the persisted split at the grid centre or UTC across year end', () => {
    expect(routePackDays(hourly(3, '2026-12-31T15:43:11.999Z', 1), grid(159.2))).toEqual([[0, 1], [1, 2]]);
    expect(routePackDays(hourly(3, '2027-01-01T02:59:59.999Z', 1), grid(-180, true))).toEqual([[0, 1], [1, 2]]);
  });

  it('caps a pack at 24 frames', () => {
    expect(routePackDays(hourly(60, '2026-12-03T03:00:00Z', 1_800_000), grid(-180, true))).toEqual([[0, 24], [24, 24], [48, 12]]);
  });
});
