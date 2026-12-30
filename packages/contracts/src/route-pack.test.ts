import { describe, expect, it } from 'vitest';
import { gridSchema } from './grid-schema.js';
import { decodeRoutePack, encodeRoutePack, routePackCells, routePackDays, routePackHeader, routePackLayout, routePackMatches, routePackScale, type RoutePack } from './route-pack.js';

const hourly = (count: number, first: string, stepMs = 3_600_000) => Array.from({ length: count }, (_, i) => ({
  id: `f${String(i).padStart(3, '0')}`,
  validTime: new Date(Date.parse(first) + i * stepMs).toISOString()
}));
const grid = (lon0: number, wrapLongitude = false, width = wrapLongitude ? 360 : 21, height = 11) =>
  gridSchema.parse({ kind: 'regular-latlon', width, height, lon0, lat0: -40, dx: 1, dy: -1, wrapLongitude, earthRadiusM: 6371229 });

it('rejects a negative cell count even when native cells balance the payload length or both sides are negative', () => {
  const empty = { values: new Int16Array(), flags: new Uint8Array() };
  const bytes = encodeRoutePack({
    version: 2, buildId: 'b', block: [0, 0], columns: -1, rows: 1, frames: ['f0'],
    layers: ['star-rating'], scales: [1], ...empty,
    native: { cells: [0], layers: ['star-rating-reason'], scales: [1], ...empty }
  });
  expect(() => routePackHeader(bytes)).toThrow(RangeError);
  expect(() => decodeRoutePack(bytes)).toThrow(RangeError);
  const bothNegative = encodeRoutePack({
    version: 2, buildId: 'b', block: [0, 0], columns: -1, rows: -1, frames: ['f0'],
    layers: ['star-rating'], scales: [1], values: new Int16Array(1), flags: new Uint8Array(1)
  });
  expect(() => routePackHeader(bothNegative)).toThrow(RangeError);
  expect(() => decodeRoutePack(bothNegative)).toThrow(RangeError);
});

it('rejects malformed wire headers with RangeError from both routePackHeader and decodeRoutePack', () => {
  const wire = (rawHeader: unknown) => {
    const json = new TextEncoder().encode(JSON.stringify(rawHeader));
    const pad = json.length % 2;
    const out = new Uint8Array(8 + json.length + pad);
    const view = new DataView(out.buffer);
    view.setUint32(0, 0x50525641, true);
    view.setUint32(4, json.length, true);
    out.set(json, 8);
    return out;
  };
  const valid = { version: 2, buildId: 'b', block: [0, 0], columns: 1, rows: 1, frames: ['f0'], layers: [], scales: [] };
  expect(routePackHeader(wire(valid))).toEqual(valid);
  for (const bad of [
    null,
    42,
    'not-an-object',
    { ...valid, buildId: 123 },
    { ...valid, columns: 0 },
    { ...valid, rows: 0 },
    { ...valid, columns: 1.5 },
    { ...valid, rows: 1.5 },
    { ...valid, block: null },
    { ...valid, block: [0] },
    { ...valid, block: [0, -1] },
    { ...valid, block: [0.5, 0] },
    { ...valid, block: { 0: 0, 1: 0, length: 2 } },
    { ...valid, frames: null },
    { ...valid, frames: { length: 0 } },
    { ...valid, layers: { length: 0 } },
    { ...valid, scales: { length: 0 } },
    { ...valid, native: null },
    { ...valid, native: false },
    { ...valid, native: {} },
    { ...valid, native: { layers: { length: 0 }, cells: [], scales: [] } }
  ]) {
    const bytes = wire(bad);
    expect(() => routePackHeader(bytes)).toThrow(RangeError);
    expect(() => decodeRoutePack(bytes)).toThrow(RangeError);
  }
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

describe('routePackLayout and routePackMatches', () => {
  const manifestFor = (surfaceGrid: ReturnType<typeof grid>, frames = hourly(72, '2026-10-30T01:00:00Z'), mapFrameCount = 52) => ({
    buildId: 'build-1',
    surfaces: [{ kind: 'native', grid: surfaceGrid }],
    frames,
    mapFrameCount
  }) as unknown as Parameters<typeof routePackLayout>[0];

  const packOf = (overrides: Partial<RoutePack> = {}): RoutePack => ({
    version: 2, buildId: 'build-1', block: [0, 0], columns: 16, rows: 11, frames: [],
    layers: [], scales: [], values: new Int16Array(), flags: new Uint8Array(), ...overrides
  });

  it('derives ordered day ids and inverse slots once and reuses the same plan on warm calls', () => {
    // Centre 170°E: local midnight is 12:40 UTC, local 03:00 rollover is 15:40 UTC.
    const regional = grid(160, false, 21, 11);
    const manifest = manifestFor(regional, hourly(36, '2026-12-03T12:00:00Z'), 30);
    const first = routePackLayout(manifest);
    expect(first).not.toBeNull();
    expect(routePackLayout(manifest)).toBe(first);
    expect(first!.isNative).toBe(true);
    // 12:00Z..15:00Z cross local midnight (23:20..02:20 local) and stay in day 0; 16:00Z (03:20 local) starts day 1.
    expect(first!.days).toEqual([
      ['f000', 'f001', 'f002', 'f003'],
      Array.from({ length: 24 }, (_, i) => `f${String(i + 4).padStart(3, '0')}`),
      ['f028', 'f029']
    ]);
    expect(first!.slots.get('f003')).toEqual({ day: 0, frame: 3 });
    expect(first!.slots.get('f004')).toEqual({ day: 1, frame: 0 });
    expect(first!.slots.has('f030')).toBe(false);
  });

  it('checks headers and decoded packs against clipped block dimensions, exact ordered frames, and bounds', () => {
    const manifest = manifestFor(grid(10, false, 21, 19), hourly(52, '2026-10-30T01:00:00Z'), 52);
    const layout = routePackLayout(manifest)!;
    // Centre 20°E (+1h20m): 01:00Z is 02:20 local (day 0), 02:00Z is 03:20 local (day 1, 24 frames), day 2 has 24 frames.
    expect(layout.days[1]).toHaveLength(24);
    expect(layout.days[2]).toHaveLength(24);
    const edgeBlock: [number, number] = [1, 1];
    expect(routePackCells(layout.grid, edgeBlock)).toEqual([5, 3]);
    const valid = packOf({ block: edgeBlock, columns: 5, rows: 3, frames: layout.days[1]! });
    const bytes = encodeRoutePack(valid);
    expect(routePackMatches(routePackHeader(bytes), manifest, edgeBlock, 1)).toBe(true);
    expect(routePackMatches(decodeRoutePack(bytes), manifest, edgeBlock, 1)).toBe(true);

    const swapped = [...layout.days[1]!];
    [swapped[0], swapped[1]] = [swapped[1]!, swapped[0]!];
    const shifted = [...layout.days[1]!.slice(1), layout.days[2]![0]!];
    for (const bad of [
      packOf({ ...valid, frames: layout.days[2]! }),
      packOf({ ...valid, frames: shifted }),
      packOf({ ...valid, frames: swapped }),
      packOf({ ...valid, buildId: 'other' }),
      packOf({ ...valid, block: [0, 1] }),
      packOf({ ...valid, columns: 16 }),
      packOf({ ...valid, rows: 16 })
    ]) {
      const encoded = encodeRoutePack(bad);
      expect(routePackMatches(routePackHeader(encoded), manifest, edgeBlock, 1)).toBe(false);
      expect(routePackMatches(decodeRoutePack(encoded), manifest, edgeBlock, 1)).toBe(false);
    }
    expect(routePackMatches(valid, manifest, edgeBlock, -1)).toBe(false);
    expect(routePackMatches(valid, manifest, edgeBlock, layout.days.length)).toBe(false);
    expect(routePackMatches(valid, manifest, edgeBlock, 1.5)).toBe(false);
    expect(routePackMatches(valid, manifest, [2, 0], 1)).toBe(false);
    expect(routePackMatches(valid, manifest, [-1, 0], 1)).toBe(false);
    // Malformed untrusted headers, unsupported versions, sparse frame lists, and non-array blocks return false without throwing.
    const sparseFrames = new Array<string>(layout.days[1]!.length);
    for (const badHeader of [
      null,
      undefined,
      42,
      'bad',
      { ...valid, version: 0 },
      { ...valid, version: 3 },
      { ...valid, frames: sparseFrames },
      { ...valid, block: null },
      { ...valid, block: [1, 1, 0] },
      { ...valid, frames: null }
    ]) {
      expect(routePackMatches(badHeader as unknown as RoutePack, manifest, edgeBlock, 1)).toBe(false);
    }
    expect(routePackMatches(valid, manifest, null as unknown as [number, number], 1)).toBe(false);
    expect(routePackMatches(valid, manifest, { 0: 1, 1: 1, length: 2 } as unknown as [number, number], 1)).toBe(false);
    const sparseBlock = new Array<number>(2) as unknown as [number, number];
    const halfSparseBlock = new Array<number>(2);
    halfSparseBlock[0] = 0;
    expect(routePackMatches(valid, manifest, sparseBlock, 1)).toBe(false);
    expect(routePackMatches({ ...valid, block: sparseBlock }, manifest, sparseBlock, 1)).toBe(false);
    expect(routePackMatches({ ...valid, block: halfSparseBlock as unknown as [number, number] }, manifest, halfSparseBlock as unknown as [number, number], 1)).toBe(false);
    expect(routePackMatches({ ...valid, block: sparseBlock }, null as unknown as Parameters<typeof routePackLayout>[0], sparseBlock, 1)).toBe(false);
    expect(routePackMatches({ ...valid, block: halfSparseBlock as unknown as [number, number] }, null as unknown as Parameters<typeof routePackLayout>[0], halfSparseBlock as unknown as [number, number], 1)).toBe(false);
  });
});
