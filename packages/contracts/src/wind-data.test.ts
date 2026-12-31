import { expect, it } from 'vitest';
import configuration from '../config/models.json' with { type: 'json' };
import { assertWindFrameLayout, boltLevel, stormCode, PRECIP_STORM_SHIFT, decodeLift, encodeLift, encodeWindByte, encodeTileMask, liftOverviewLayout, liftOverviewStrides, overviewStrides, parseWindFrame, windFrameParts, windLayout, windOverviewLayout, LIFT_OVERVIEW_TILE_SIZE, WIND_FRAME_LIMIT, WIND_FRAME_MAX_PAGES, WIND_LIFT_MODE, WIND_MSL_HEIGHTS, WIND_OVERVIEW_CHUNK_BYTES, WIND_OVERVIEW_MODES, WIND_OVERVIEW_TILE_SIZE, encodeOverviewMode, overviewChunkId, overviewMode, overviewStatus, overviewU, overviewV, validateOverviewMode, type WindFrame } from './wind-data.ts';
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
  expect([[204, 174], [1440, 721], [2, 2]].map(([width, height]) => overviewStrides({ width: width!, height: height! })))
    .toEqual([[2, 4, 8], [2, 4, 8, 16, 32, 64], [2]]);
  for (const grid of [{ width: 204, height: 174 }, { width: 1440, height: 721 }, { width: 1377, height: 657 }, { width: 1799, height: 1059 }]) {
    const strides = overviewStrides(grid);
    const last = windOverviewLayout(grid, strides.at(-1)!);
    expect(Math.max(last.width, last.height)).toBeLessThanOrEqual(WIND_OVERVIEW_TILE_SIZE);
    expect(last.tiles).toBe(1);
  }
});

it('admits the largest current model frame inventory within the shared byte and structure bounds', () => {
  expect(bytes(frame).length).toBeLessThan(WIND_FRAME_LIMIT);
  expect(parseWindFrame(bytes(frame))).toEqual(frame);
});

it('rejects old target codecs and inventory excess before accepting a frame', () => {
  for (const version of [2, 3, 7]) expect(() => parseWindFrame(bytes({ ...frame, version }))).toThrow();
  for (const version of [5, 6]) expect(parseWindFrame(bytes({ ...frame, version })).version).toBe(version);
  const fields = [{ layer: 'precip-rate', scale: 100, offset: 0, levels: [{ stride: 1 }], shards: [shard] }];
  expect(parseWindFrame(bytes({ ...frame, version: 5, fields })).fields).toEqual(fields);
  expect(() => parseWindFrame(bytes({ ...frame, version: 4, fields }))).toThrow('version 5');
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
  const overview = [2, 4].map(stride => ({ stride, shards: shards(windOverviewLayout(grids.native, stride, 4)) }));
  // 513 tiles, published once per mode (12 modes in versions 4–5, 24 modes in version 6).
  expect(overview[0].shards.map(part => part.count)).toEqual([...Array<number>(12).fill(512), 513 * 12 - 12 * 512]);
  expect(overview[0].shards[12].bytes).toBe(12 * WIND_OVERVIEW_CHUNK_BYTES);
  descriptor.overview = overview;
  expect(() => assertWindFrameLayout(parseWindFrame(bytes(descriptor)), grids)).not.toThrow();
  expect(() => assertWindFrameLayout({ ...descriptor, version: 6 }, grids)).toThrow('layout mismatch');
  const overviewV6 = [2, 4].map(stride => ({ stride, shards: shards(windOverviewLayout(grids.native, stride, 6)) }));
  expect(overviewV6[0].shards.map(part => part.count)).toEqual([...Array<number>(24).fill(512), 513 * WIND_OVERVIEW_MODES - 24 * 512]);
  expect(() => assertWindFrameLayout(parseWindFrame(bytes({ ...descriptor, version: 6, overview: overviewV6 })), grids)).not.toThrow();
  expect(() => assertWindFrameLayout({ ...descriptor, version: 5, overview: overviewV6 }, grids)).toThrow('layout mismatch');
  expect(windFrameParts(descriptor).map(part => part.kind)).toEqual(['wind', 'fine', 'overview-2', 'overview-4', 'lift-2', 'lift-4']);
  expect(() => assertWindFrameLayout({ ...descriptor, overview: [overview[1]] }, grids)).toThrow('stride mismatch');
  expect(() => assertWindFrameLayout({ ...descriptor, overview: [overview[0], overview[0]] }, grids)).toThrow('stride mismatch');
  expect(() => assertWindFrameLayout({ ...descriptor, overview: [{ ...overview[0], shards: overview[0].shards.slice(0, 1) }] }, grids)).toThrow('layout mismatch');
  expect(() => assertWindFrameLayout({ ...descriptor, overview: [{ ...overview[0], shards: [...overview[0].shards.slice(0, -1), { ...overview[0].shards.at(-1)!, bytes: 1 }] }] }, grids)).toThrow('shard layout mismatch');
});

it('encodes, decodes, and binds sparse windMask and fineMask bitsets', () => {
  const grids = { native: { width: 16 * 10, height: 16 }, fine: { width: 64 * 10, height: 64 } };
  const present = Uint8Array.of(0b0000_0101, 0b0000_0010); // tiles 0, 2, 9 out of 10
  const mask = btoa(String.fromCharCode(...present));
  const sparse: WindFrame = { version: 4, frame: 'f001', levels: 2, tileSize: 16, fineTileSize: 64, windMask: mask, fineMask: mask, lift: lift(grids.fine, 3),
    wind: [{ ...shard, count: 3, bytes: 3 * (12 + 256 * (9 + 26)) }], fine: [{ ...shard, count: 3, bytes: 3 * 40960 }] };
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
  expect([encodeLift(-1000), encodeLift(64535), decodeLift(encodeLift(1234.4))]).toEqual([0, 65535, 1234]);
  for (const metres of [-1001, 64536, Number.NaN]) expect(() => encodeLift(metres)).toThrow(RangeError);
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

it('stores one overview height per chunk as int16 planes at 0.01 m/s', () => {
  expect(WIND_OVERVIEW_CHUNK_BYTES).toBe(5120);
  const u = Float32Array.from({ length: 1024 }, (_, cell) => cell / 10 - 50), v = Float32Array.from({ length: 1024 }, (_, cell) => 30 - cell / 20), status = new Uint8Array(1024);
  status[5] = 1; status[6] = 2; status[7] = 3;
  u[8] = 400; v[9] = -327.68; u[10] = 327.67; v[10] = -327.67; u[11] = Number.NaN;
  const view = validateOverviewMode(encodeOverviewMode(u, v, status));
  for (const cell of [0, 1, 4, 10, 512, 1023]) {
    expect(overviewStatus(view, cell)).toBe(0);
    expect(Math.abs(overviewU(view, cell) - u[cell]!)).toBeLessThanOrEqual(0.005 + 1e-6);
    expect(Math.abs(overviewV(view, cell) - v[cell]!)).toBeLessThanOrEqual(0.005 + 1e-6);
  }
  for (const cell of [5, 6, 7]) expect([overviewStatus(view, cell), overviewU(view, cell), overviewV(view, cell)]).toEqual([status[cell], 0, 0]);
  // A valid wind the int16 cannot hold is stored as unavailable, never clamped.
  for (const cell of [8, 9, 11]) expect([overviewStatus(view, cell), overviewU(view, cell), overviewV(view, cell)]).toEqual([2, 0, 0]);
  expect(() => encodeOverviewMode(u.subarray(1), v, status)).toThrow('Invalid overview mode size');
  expect(() => encodeOverviewMode(u, v, Uint8Array.from(status, (value, cell) => cell === 0 ? 4 : value))).toThrow('Invalid overview status');
});

it('rejects malformed overview chunks', () => {
  const good = encodeOverviewMode(new Float32Array(1024).fill(1), new Float32Array(1024).fill(2), new Uint8Array(1024));
  expect(() => validateOverviewMode(good.subarray(1))).toThrow('Invalid numeric overview size');
  const bad = (edit: (bytes: Uint8Array, view: DataView) => void) => { const copy = good.slice(); edit(copy, new DataView(copy.buffer)); return () => validateOverviewMode(copy); };
  expect(bad(bytes => { bytes[4096] = 4; })).toThrow('Invalid numeric overview');
  // A cell that is not valid carries no vector.
  expect(bad(bytes => { bytes[4096 + 3] = 2; })).toThrow('Invalid numeric overview');
  expect(bad((_, view) => { view.setInt16(2, -32768, true); })).toThrow('Invalid numeric overview');
  // An odd byte offset is read through the view, not a typed array.
  const shifted = new Uint8Array(good.length + 1); shifted.set(good, 1);
  expect(overviewV(validateOverviewMode(shifted.subarray(1)), 9)).toBe(2);
});

it('maps wind heights to modes and gives each mode a consecutive run of chunk ids', () => {
  expect((['surface', 20, 4000, 'lift', 123] as const).map(height => overviewMode(height))).toEqual([0, 1, 10, WIND_LIFT_MODE, -1]);
  expect(WIND_MSL_HEIGHTS.map(height => overviewMode(height, 'msl'))).toEqual([12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23]);
  expect([overviewMode('surface', 'msl', 5), overviewMode('lift', 'msl', 5), overviewMode(1500, 'msl', 5), overviewMode(100, 'msl', 6), overviewMode(1500, 'msl', 6), overviewMode(4000, 'msl', 6), overviewMode(20, 'msl', 6)]).toEqual([0, WIND_LIFT_MODE, -1, 12, 17, -1, -1]);
  const ids = new Set<number>();
  for (let mode = 0; mode < WIND_OVERVIEW_MODES; mode++) for (let tile = 0; tile < 3; tile++) ids.add(overviewChunkId(mode, tile, 3));
  expect([...ids]).toEqual(Array.from({ length: 3 * WIND_OVERVIEW_MODES }, (_, id) => id));
  expect(windOverviewLayout({ width: 259, height: 2 }, 4, 5)).toMatchObject({ tiles: 3, modes: 12, count: 36, chunkBytes: 5120, pages: 1 });
  expect(windOverviewLayout({ width: 259, height: 2 }, 4)).toMatchObject({ tiles: 3, modes: 24, count: 72, chunkBytes: 5120, pages: 1 });
});

it('stores cells as byte planes and reads them back unchanged', async () => {
  const { fromBytePlanes, toBytePlanes } = await import('./wind-data.ts');
  const cells = Uint8Array.from({ length: 18 }, (_, i) => i);
  const planes = toBytePlanes(cells, 6);
  expect([...planes.subarray(0, 3)]).toEqual([0, 6, 12]);
  expect([...planes.subarray(15)]).toEqual([5, 11, 17]);
  expect(fromBytePlanes(planes, 6)).toEqual(cells);
  expect(() => toBytePlanes(new Uint8Array(7), 6)).toThrow(RangeError);
});

it('encodes calm wind as exactly zero and keeps the rendered range within half a step', () => {
  const decodeWindByte = (byte: number) => (byte - 128) / 127 * 100;
  expect([decodeWindByte(encodeWindByte(0)), decodeWindByte(encodeWindByte(-0.2))]).toEqual([0, 0]);
  for (const v of [-100, -37.3, -0.5, 0.5, 12.25, 100]) expect(Math.abs(decodeWindByte(encodeWindByte(v)) - v)).toBeLessThanOrEqual(50 / 127);
  expect([encodeWindByte(-500), encodeWindByte(500)]).toEqual([1, 255]);
});

it('keeps a point storm code at each level until it reaches the next', () => {
  expect([null, undefined, 0.99, 1, 1.99, 2, 2.99, 3].map(stormCode)).toEqual([0, 0, 0, 1, 1, 2, 2, 3]);
});

it('reads a storm bolt as the map draws it', () => {
  const flags = (level: number, status = 0) => (level << PRECIP_STORM_SHIFT) | status;
  expect(boltLevel(flags(0), 5, 1)).toBe(0);
  // A native wet bolt needs rain of its own; dry lightning and coarse cells need none.
  expect(boltLevel(flags(2), 0.1, 1)).toBe(0);
  expect(boltLevel(flags(2), 0.15, 1)).toBe(2);
  expect(boltLevel(flags(3), null, 1)).toBe(0);
  expect(boltLevel(flags(1), null, 1)).toBe(1);
  expect(boltLevel(flags(2), null, 4)).toBe(2);
  // Unavailable rain keeps a coarse cell's bolt.
  expect(boltLevel(flags(3, 2), null, 8)).toBe(3);
});
