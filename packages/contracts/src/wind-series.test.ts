import { gzipSync } from 'node:zlib';
import { expect, it } from 'vitest';
import { encodeBoundedJson, MAX_METADATA_JSON_TOKENS, parseBoundedJson } from './json.ts';
import { FIELD_CHUNK_BYTES, FIELD_ENCODINGS, fieldLayout, fieldStrides, LIFT_OVERVIEW_CELL_BYTES, LIFT_OVERVIEW_TILE_SIZE, liftOverviewLayout, liftOverviewStrides, OVERVIEW_TERRAIN_FIELD, overviewStrides, WIND_FINE_CELL_BYTES, WIND_OVERVIEW_CHUNK_BYTES, windLayout, windOverviewLayout } from './wind-data.ts';
import { SERIES_INDEX_JSON_TOKENS, SERIES_INDEX_LIMIT, seriesPartSlots, seriesPlaneBytes, seriesWindow, transposeSeriesWindow, untransposeSeriesWindow, windSeriesSchema, type WindSeries } from './wind-series.ts';

it('sizes windows to half a frame pack and parts to 32 MiB of whole chunks', () => {
  // Fine, field, lift and overview chunks as published, then the largest chunk a frame may hold.
  expect([40_960, 12_288, 6_144, 5_120, 256 * 1024].map(seriesWindow)).toEqual([6, 12, 12, 12, 1]);
  expect([40_960, 12_288, 6_144, 5_120, 256 * 1024].map(seriesPartSlots)).toEqual([136, 227, 455, 512, 128]);
  for (const bytes of [40_960, 12_288, 256 * 1024]) expect(seriesPartSlots(bytes) * seriesWindow(bytes) * bytes).toBeLessThanOrEqual(32 * 1024 * 1024);
});

it('names the plane count of fine, lift and field chunks', () => {
  expect(seriesPlaneBytes('fine')).toBe(10);
  expect(seriesPlaneBytes('lift-2')).toBe(6);
  expect(seriesPlaneBytes('lift-16')).toBe(6);
  expect(seriesPlaneBytes('field-cloud')).toBe(3);
  expect(seriesPlaneBytes('overview-2')).toBe(0);
  expect(seriesPlaneBytes('wind')).toBe(0);
});

/** A planar window whose frames share a plane: cell `i` of plane `p` is a gradient plus the frame index. */
function planarWindow(frames: number, cells: number, planeBytes: number): Uint8Array {
  const chunk = planeBytes * cells, bytes = new Uint8Array(frames * chunk);
  for (let frame = 0; frame < frames; frame++) for (let plane = 0; plane < planeBytes; plane++) {
    const at = frame * chunk + plane * cells;
    for (let cell = 0; cell < cells; cell++) bytes[at + cell] = (plane * 40 + (cell % 64) + frame) & 255;
  }
  return bytes;
}

it('round-trips plane order and gzip of fine, lift and field windows shrinks', () => {
  const cells = 4096;
  for (const [kind, frames] of [['fine', 6], ['lift-2', 12], ['field-cloud', 12]] as const) {
    const planeBytes = seriesPlaneBytes(kind), stored = planarWindow(frames, cells, planeBytes);
    const plane = transposeSeriesWindow(stored, frames, planeBytes);
    expect(Buffer.compare(untransposeSeriesWindow(plane, frames, planeBytes), stored)).toBe(0);
    expect(gzipSync(plane).length).toBeLessThan(gzipSync(stored).length * 0.7);
  }
  const one = planarWindow(1, 32, 10);
  expect(transposeSeriesWindow(one, 1, 10)).toBe(one);
  expect(transposeSeriesWindow(one, 6, 0)).toBe(one);
  expect(() => transposeSeriesWindow(new Uint8Array(10), 2, 10)).toThrow(RangeError);
});

it('admits an 84-frame v6 RRFS series index under SERIES_INDEX_JSON_TOKENS', () => {
  const sha256 = 'a'.repeat(64), native = { width: 1799, height: 1059 }, fine = { width: 5397, height: 3177 }, frameCount = 84;
  const kindOf = (kind: string, chunkBytes: number, layout: { pages: number; pageCount(page: number): number }): WindSeries['kinds'][number] => {
    const window = seriesWindow(chunkBytes), slots = seriesPartSlots(chunkBytes), winCount = Math.ceil(frameCount / window);
    return {
      kind, chunkBytes, window, slots,
      pages: Array.from({ length: layout.pages }, (_, page) => {
        const count = layout.pageCount(page), partCount = Math.ceil(count / slots);
        return { count, windows: Array.from({ length: winCount }, () => ({ indexSha256: sha256, parts: Array.from({ length: partCount }, () => ({ sha256, bytes: 4096 })) })) };
      })
    };
  };
  const fieldTotal = fieldStrides(native).reduce((sum, stride) => sum + fieldLayout(native, stride).total, 0);
  const fieldPages = windLayout(1, 1, 1, undefined, fieldTotal);
  const series: WindSeries = {
    version: 1, model: 'rrfs', buildId: '20261215T000000Z-rrfs',
    mapData: { sha256, bytes: 4096 },
    frames: Array.from({ length: frameCount }, (_, i) => `f${String(i).padStart(3, '0')}`),
    kinds: [
      kindOf('fine', 64 * 64 * WIND_FINE_CELL_BYTES, windLayout(fine.width, fine.height, 64)),
      ...overviewStrides(native).map(stride => kindOf(`overview-${stride}`, WIND_OVERVIEW_CHUNK_BYTES, windOverviewLayout(native, stride))),
      ...liftOverviewStrides(fine).map(stride => kindOf(`lift-${stride}`, LIFT_OVERVIEW_TILE_SIZE ** 2 * LIFT_OVERVIEW_CELL_BYTES, liftOverviewLayout(fine, stride))),
      ...[...Object.keys(FIELD_ENCODINGS), OVERVIEW_TERRAIN_FIELD].map(layer => kindOf(`field-${layer}`, FIELD_CHUNK_BYTES, fieldPages))
    ]
  };
  expect(() => encodeBoundedJson(series, SERIES_INDEX_LIMIT, MAX_METADATA_JSON_TOKENS)).toThrow('exceeds object budget');
  const encoded = encodeBoundedJson(windSeriesSchema.parse(series), SERIES_INDEX_LIMIT, SERIES_INDEX_JSON_TOKENS);
  expect(windSeriesSchema.parse(parseBoundedJson(encoded, SERIES_INDEX_JSON_TOKENS))).toEqual(series);
});
