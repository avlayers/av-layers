import { expect, it } from 'vitest';
import configuration from '../config/models.json' with { type: 'json' };
import { assertWindFrameLayout, decodeLift, encodeLift, encodeTileMask, liftOverviewLayout, liftOverviewStrides, overviewStrides, parseWindFrame, windFrameParts, windLayout, windOverviewLayout, LIFT_OVERVIEW_TILE_SIZE, WIND_FRAME_LIMIT, WIND_FRAME_MAX_PAGES, WIND_OVERVIEW_CELL_BYTES, WIND_OVERVIEW_TILE_SIZE, type WindFrame } from './wind-data.ts';
import { planWholeDomainGrid } from './whole-domain-grid.ts';
import type { Grid } from './geometry.ts';

const shard = { sha256: 'a'.repeat(64), bytes: 1, indexSha256: 'b'.repeat(64), count: 1 };
type Pages = { pages: number; chunkBytes: number; pageCount(page: number): number };
const shards = (layout: Pages) => Array.from({ length: layout.pages }, (_, page) => ({ ...shard, count: layout.pageCount(page), bytes: layout.pageCount(page) * layout.chunkBytes }));
/** A lift pyramid for `fine`: level 2 stores `fineCount` tiles (the fine mask's), the rest are dense. */
const lift = (fine: { width: number; height: number }, fineCount?: number) => liftOverviewStrides(fine).map(stride => ({ stride, shards: shards(liftOverviewLayout(fine, stride, stride === 2 ? fineCount : undefined)) }));
// GFS: 9 native wind pages, 50 dense fine pages and its dense nine-level lift pyramid.
const frame = { version: 4, frame: 'f001', levels: 21, tileSize: 16, fineTileSize: 64,
  wind: Array(9).fill(shard), fine: Array(50).fill(shard),
  lift: liftOverviewStrides({ width: 14400, height: 7201 }).map(stride => ({ stride, shards: Array(liftOverviewLayout({ width: 14400, height: 7201 }, stride).pages).fill(shard) })) };
const bytes = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

it('stops the overview pyramid at one chunk', () => {
  expect(overviewStrides({ width: 204, height: 174 })).toEqual([2, 4, 8]);
  expect(overviewStrides({ width: 1440, height: 721 })).toEqual([2, 4, 8, 16, 32, 64]);
  expect(overviewStrides({ width: 2, height: 2 })).toEqual([2]);
  for (const grid of [{ width: 204, height: 174 }, { width: 1440, height: 721 }, { width: 1377, height: 657 }, { width: 1799, height: 1059 }]) {
    const strides = overviewStrides(grid);
    const last = windOverviewLayout(grid, strides.at(-1)!);
    expect(Math.max(last.width, last.height)).toBeLessThanOrEqual(WIND_OVERVIEW_TILE_SIZE);
    expect(last.count).toBe(1);
  }
});

it('admits the largest current model frame inventory within the shared byte and structure bounds', () => {
  expect(bytes(frame).length).toBeLessThan(WIND_FRAME_LIMIT);
  expect(parseWindFrame(bytes(frame))).toEqual(frame);
});

it('rejects old target codecs and inventory excess before accepting a frame', () => {
  expect(() => parseWindFrame(bytes({ ...frame, version: 2 }))).toThrow();
  expect(() => parseWindFrame(bytes({ ...frame, version: 3 }))).toThrow();
  expect(() => parseWindFrame(bytes({ ...frame, lift: undefined }))).toThrow();
  expect(() => parseWindFrame(bytes({ ...frame, wind: Array(WIND_FRAME_MAX_PAGES + 1).fill(shard) }))).toThrow();
  expect(() => parseWindFrame(new Uint8Array(WIND_FRAME_LIMIT + 1))).toThrow('byte budget');
});

it('binds full and partial shard pages to both grids before a reader admits ranges', () => {
  const grids = { native: { width: 16 * 513, height: 16 }, fine: { width: 65, height: 65 } };
  const descriptor: WindFrame = { version: 4, frame: 'f001', levels: 3, tileSize: 16, fineTileSize: 64,
    wind: [{ ...shard, count: 512, bytes: 512 * 12300 }, { ...shard, count: 1, bytes: 12300 }],
    fine: [{ ...shard, count: 4, bytes: 4 * 40960 }], lift: lift(grids.fine) };
  expect(() => assertWindFrameLayout(descriptor, grids)).not.toThrow();
  expect(() => assertWindFrameLayout({ ...descriptor, wind: descriptor.wind.slice(0, 1) }, grids)).toThrow('layout mismatch');
  expect(() => assertWindFrameLayout({ ...descriptor, levels: 4 }, grids)).toThrow('shard layout mismatch');
  expect(() => assertWindFrameLayout({ ...descriptor, fine: [{ ...descriptor.fine[0], count: 1 }] }, grids)).toThrow('shard layout mismatch');
  expect(() => assertWindFrameLayout(descriptor, { ...grids, native: { width: 16 * 512, height: 16 } })).toThrow('layout mismatch');
});

it('admits frames without overview levels and validates every overview page against its stride', () => {
  const grids = { native: { width: 64 * 513, height: 64 }, fine: { width: 65, height: 65 } };
  const descriptor: WindFrame = { version: 4, frame: 'f001', levels: 1, tileSize: 16, fineTileSize: 64,
    wind: shards(windLayout(grids.native.width, grids.native.height, 16, 1)), fine: shards(windLayout(65, 65, 64)), lift: lift(grids.fine) };
  expect(() => assertWindFrameLayout(parseWindFrame(bytes(descriptor)), grids)).not.toThrow();
  expect(windFrameParts(descriptor).map(part => part.kind)).toEqual(['wind', 'fine', 'lift-2', 'lift-4']);
  const overview = [2, 4].map(stride => ({ stride, shards: shards(windOverviewLayout(grids.native, stride)) }));
  expect(overview[0].shards.map(part => part.count)).toEqual([512, 1]);
  expect(overview[0].shards[1].bytes).toBe(WIND_OVERVIEW_TILE_SIZE ** 2 * WIND_OVERVIEW_CELL_BYTES);
  descriptor.overview = overview;
  expect(() => assertWindFrameLayout(parseWindFrame(bytes(descriptor)), grids)).not.toThrow();
  expect(windFrameParts(descriptor).map(part => part.kind)).toEqual(['wind', 'fine', 'overview-2', 'overview-4', 'lift-2', 'lift-4']);
  expect(() => assertWindFrameLayout({ ...descriptor, overview: [overview[1]] }, grids)).toThrow('stride mismatch');
  expect(() => assertWindFrameLayout({ ...descriptor, overview: [overview[0], overview[0]] }, grids)).toThrow('stride mismatch');
  expect(() => assertWindFrameLayout({ ...descriptor, overview: [{ ...overview[0], shards: overview[0].shards.slice(0, 1) }] }, grids)).toThrow('layout mismatch');
  expect(() => assertWindFrameLayout({ ...descriptor, overview: [{ ...overview[0], shards: [overview[0].shards[0], { ...overview[0].shards[1], bytes: 1 }] }] }, grids)).toThrow('shard layout mismatch');
});

it('encodes, decodes, and binds sparse windMask and fineMask bitsets', () => {
  const grids = { native: { width: 16 * 10, height: 16 }, fine: { width: 64 * 10, height: 64 } };
  const present = Uint8Array.of(0b0000_0101, 0b0000_0010); // tiles 0, 2, 9 out of 10
  const mask = btoa(String.fromCharCode(...present));
  const sparse: WindFrame = {
    version: 4, frame: 'f001', levels: 2, tileSize: 16, fineTileSize: 64,
    windMask: mask, fineMask: mask, lift: lift(grids.fine, 3),
    wind: [{ ...shard, count: 3, bytes: 3 * (12 + 256 * (9 + 26)) }],
    fine: [{ ...shard, count: 3, bytes: 3 * 40960 }]
  };
  expect(() => assertWindFrameLayout(parseWindFrame(bytes(sparse)), grids)).not.toThrow();
  expect(() => assertWindFrameLayout({ ...sparse, fine: [{ ...shard, count: 2, bytes: 2 * 40960 }] }, grids)).toThrow('shard layout mismatch');
  // Trailing bits outside totalTiles (bit 10 set when totalTiles = 10) must fail.
  const badTrailing = btoa(String.fromCharCode(0b0000_0101, 0b0000_0110));
  expect(() => assertWindFrameLayout({ ...sparse, fineMask: badTrailing }, grids)).toThrow('tile mask');
  // All-ones mask must be omitted rather than sent redundantly.
  const allOnes = btoa(String.fromCharCode(0xff, 0b0000_0011));
  expect(() => assertWindFrameLayout({ ...sparse, fineMask: allOnes, fine: [{ ...shard, count: 10, bytes: 10 * 40960 }] }, grids)).toThrow('tile mask');
});

it('stores lift in metres offset by 1000 and rejects values outside uint16', () => {
  expect(encodeLift(-1000)).toBe(0);
  expect(encodeLift(64535)).toBe(65535);
  expect(decodeLift(encodeLift(1234.4))).toBe(1234);
  expect(() => encodeLift(-1001)).toThrow(RangeError);
  expect(() => encodeLift(64536)).toThrow(RangeError);
  expect(() => encodeLift(Number.NaN)).toThrow(RangeError);
});

it('ends each model lift pyramid at one tile', () => {
  expect(liftOverviewStrides({ width: 14400, height: 7201 })).toEqual([2, 4, 8, 16, 32, 64, 128, 256, 512]);
  expect(liftOverviewStrides({ width: 204, height: 174 })).toEqual([2, 4, 8]);
  for (const model of configuration.models) {
    const { fine } = planWholeDomainGrid(model.grid as Grid, model.terrainSubdivisionFactor);
    const strides = liftOverviewStrides(fine), last = liftOverviewLayout(fine, strides.at(-1)!);
    expect(last.total, model.modelId).toBe(1);
    expect(Math.max(last.width, last.height)).toBeLessThanOrEqual(LIFT_OVERVIEW_TILE_SIZE);
    if (strides.length > 1) expect(Math.max(liftOverviewLayout(fine, strides.at(-2)!).width, liftOverviewLayout(fine, strides.at(-2)!).height)).toBeGreaterThan(LIFT_OVERVIEW_TILE_SIZE);
    expect(liftOverviewLayout(fine, 2).chunkBytes).toBe(6144);
  }
});

it('binds every lift level to its stride, mask and pages', () => {
  const grids = { native: { width: 16, height: 16 }, fine: { width: 64 * 20, height: 64 } };
  const descriptor: WindFrame = { version: 4, frame: 'f001', levels: 1, tileSize: 16, fineTileSize: 64,
    wind: shards(windLayout(16, 16, 16, 1)), fine: shards(windLayout(grids.fine.width, grids.fine.height, 64)), lift: lift(grids.fine) };
  expect(descriptor.lift.map(level => level.stride)).toEqual([2, 4, 8, 16, 32, 64]);
  expect(() => assertWindFrameLayout(parseWindFrame(bytes(descriptor)), grids)).not.toThrow();
  expect(() => assertWindFrameLayout({ ...descriptor, lift: descriptor.lift.slice(1) }, grids)).toThrow('stride mismatch');
  expect(() => assertWindFrameLayout({ ...descriptor, lift: [{ ...descriptor.lift[0]!, stride: 3 }, ...descriptor.lift.slice(1)] }, grids)).toThrow('stride mismatch');
  expect(() => assertWindFrameLayout({ ...descriptor, lift: [{ ...descriptor.lift[0]!, shards: [] }, ...descriptor.lift.slice(1)] }, grids)).toThrow('layout mismatch');
  // Level 2 follows the fine mask and may not carry its own; higher levels carry theirs.
  const present = new Uint8Array(3); present[0] = 0b101;
  const fineMask = encodeTileMask(present, 20)!, two = [{ ...shard, count: 2, bytes: 2 * 6144 }];
  const masked = { ...descriptor, fineMask, fine: [{ ...shard, count: 2, bytes: 2 * 40960 }], lift: [{ stride: 2, shards: two }, ...descriptor.lift.slice(1)] };
  expect(() => assertWindFrameLayout(masked, grids)).not.toThrow();
  expect(() => assertWindFrameLayout({ ...masked, lift: [{ stride: 2, shards: [{ ...shard, count: 3, bytes: 3 * 6144 }] }, ...masked.lift.slice(1)] }, grids)).toThrow('shard layout mismatch');
  expect(() => assertWindFrameLayout({ ...masked, lift: [{ stride: 2, mask: fineMask, shards: two }, ...masked.lift.slice(1)] }, grids)).toThrow('Lift overview mask mismatch');
  const level4Mask = encodeTileMask(Uint8Array.of(0b11, 0), 10)!, level4 = { stride: 4, mask: level4Mask, shards: two };
  expect(liftOverviewLayout(grids.fine, 4).total).toBe(10);
  expect(() => assertWindFrameLayout({ ...masked, lift: [masked.lift[0]!, level4, ...masked.lift.slice(2)] }, grids)).not.toThrow();
  expect(() => assertWindFrameLayout({ ...masked, lift: [masked.lift[0]!, { ...level4, mask: btoa(String.fromCharCode(3, 0xf0)) }, ...masked.lift.slice(2)] }, grids)).toThrow('tile mask');
});
