import { expect, it, vi } from 'vitest';
import type { Grid } from '@av/contracts/geometry';
import { STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import { FIELD_CHUNK_BYTES, OVERVIEW_TERRAIN_CREST_SHIFT, STAR_HAZARD_MISSING, WIND_FINE_CELL_BYTES, fieldLevelOffsets, fieldStrides, liftOverviewLayout, liftOverviewStrides, toBytePlanes, windLayout } from '@av/contracts/wind-data';
import { fixtureBuild } from '~tests/forecast-fixture.ts';
import { copyFieldChunk, FieldMapSource, fieldValue, validateFieldChunk } from './client-field-map.ts';
import { WindDataCache } from './client-wind.ts';


const native: Grid = { kind: 'regular-latlon', width: 128, height: 64, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
const fine: Grid = { ...native, width: 512, height: 256, dx: 0.25, dy: 0.25 };

/** Rain at native cell (x, y) is x mm/h, except cell (3, 0), which is unavailable; level 2 node (X, Y) holds 500 + X. */
function mapData(withFields = true) {
  const pinned = fixtureBuild();
  pinned.expiresAtMs = Date.now() + 60_000; pinned.manifest.expiresAt = new Date(pinned.expiresAtMs).toISOString();
  for (const surface of pinned.manifest.surfaces) surface.grid = surface.kind === 'native' ? native : fine;
  pinned.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 512 };
  const frame = pinned.manifest.frames[0]!.id;
  const shards = (count: number, bytes: number) => Array.from({ length: Math.ceil(count / 512) }, (_, page) => {
    const n = Math.min(512, count - page * 512);
    return { sha256: 'b'.repeat(64), indexSha256: 'c'.repeat(64), count: n, bytes: n * bytes };
  });
  const wind = windLayout(native.width, native.height, 16, 1), fineCount = windLayout(fine.width, fine.height, 64).count;
  const levels = fieldStrides(native).map(stride => ({ stride }));
  const descriptor = { version: 6, frame, levels: 1, tileSize: 16, fineTileSize: 64,
    wind: shards(wind.count, wind.chunkBytes), fine: shards(fineCount, 64 * 64 * WIND_FINE_CELL_BYTES),
    lift: liftOverviewStrides(fine).map(stride => ({ stride, shards: shards(liftOverviewLayout(fine, stride).total, 6144) })),
    ...(withFields ? { fields: [{ layer: 'precip-rate', scale: 100, offset: 0, levels, shards: shards(fieldLevelOffsets(native, levels).at(-1)!, FIELD_CHUNK_BYTES) }] } : {}) };
  const chunk = (id: number) => {
    const cells = new Uint8Array(FIELD_CHUNK_BYTES), view = new DataView(cells.buffer), stride = id < 2 ? 1 : 2, tx = id < 2 ? id : 0;
    for (let i = 0; i < 64 * 64; i++) {
      const x = tx * 64 + i % 64, y = Math.floor(i / 64), pos = i * 3;
      if (stride === 2 && (x >= 64 || y >= 32)) { view.setUint8(pos + 2, STATUS_OUTSIDE); continue; }
      if (stride === 1 && x === 3 && y === 0) { view.setUint8(pos + 2, STATUS_UNAVAILABLE); continue; }
      view.setUint16(pos, stride === 1 ? x * 100 : (500 + x) * 100, true);
    }
    return toBytePlanes(cells, 3);
  };
  const requests: string[] = [];
  const fetchImpl = vi.fn<typeof fetch>(async input => {
    const path = new URL(String(input)).pathname;
    requests.push(path);
    const asked = pinned.manifest.frames.find(item => path.endsWith(`/data/${item.id}`));
    if (asked) return new Response(JSON.stringify({ ...descriptor, frame: asked.id }), { headers: { 'content-type': 'application/json' } });
    const [kind, tile] = path.split('/').slice(-2) as [string, string];
    if (kind !== 'field-precip-rate') return new Response(null, { status: 404 });
    const [start, end = start] = tile.split('-').map(Number) as [number, number?];
    const body = new Uint8Array((end! - start + 1) * FIELD_CHUNK_BYTES);
    for (let id = start; id <= end!; id++) body.set(chunk(id), (id - start) * FIELD_CHUNK_BYTES);
    return new Response(body, { headers: { 'content-type': 'application/octet-stream' } });
  });
  return { pinned, frame, fetchImpl, requests };
}

const view = (fixture: ReturnType<typeof mapData>, layer: string, bounds: readonly [number, number, number, number], metresPerPixel: number) =>
  ({ build: fixture.pinned, frame: fixture.frame, layer, bounds, metresPerPixel, priority: 'foreground' as const, signal: new AbortController().signal });

it('distinguishes received outside cells from unread cells at a clipped tile edge', () => {
  const values = new Uint16Array(9), flags = new Uint8Array(9).fill(STATUS_OUTSIDE), read = new Uint8Array(9);
  const mosaic = { buildId: 'b', frame: 'f', layer: 'precip-rate', stride: 1, originX: 63, originY: 63,
    width: 3, height: 3, scale: 100, offset: 0, values, flags, bytes: 27, release() {} };
  const cells = new Uint8Array(FIELD_CHUNK_BYTES);
  cells.set([1, 2, STATUS_VALID | STAR_HAZARD_MISSING, 99, 0, STATUS_OUTSIDE]);
  cells.set([3, 0, STATUS_UNAVAILABLE, 4, 0, STATUS_VALID | (63 << OVERVIEW_TERRAIN_CREST_SHIFT)], 64 * 3);
  const view = validateFieldChunk(toBytePlanes(cells, 3));
  copyFieldChunk(mosaic, { x: 64, y: 64, columns: 2, rows: 2, slot: 1 }, view, read);
  expect([...values]).toEqual([0, 0, 0, 0, 513, 0, 0, 3, 4]);
  expect([...flags.slice(4)]).toEqual([0x40, STATUS_OUTSIDE, STATUS_OUTSIDE, STATUS_UNAVAILABLE, 0xfc]);
  expect([...read]).toEqual([0, 0, 0, 0, 1, 1, 0, 1, 1]);
});

it('reads a scalar field at native cells and at a coarser level, with its own encoding and statuses', async () => {
  const fixture = mapData(), source = new FieldMapSource({ baseUrl: 'https://api.test', cache: new WindDataCache(), fetchImpl: fixture.fetchImpl });
  const fineView = await source.load(view(fixture, 'precip-rate', [1, 1, 100, 30], 50_000));
  if (fineView === 'unavailable') throw new Error('unavailable');
  expect(fineView).toMatchObject({ layer: 'precip-rate', stride: 1, originX: 0, originY: 0, width: 128, height: 64, scale: 100, offset: 0 });
  expect(fieldValue(fineView, 70)).toBe(70);
  expect(fieldValue(fineView, 3)).toBeNull();
  expect(fineView.flags[3]).toBe(STATUS_UNAVAILABLE);
  const coarse = await source.load(view(fixture, 'precip-rate', [0, 0, 128, 64], 1e6));
  if (coarse === 'unavailable') throw new Error('unavailable');
  expect(coarse).toMatchObject({ stride: 2, width: 64, height: 32 });
  expect(fieldValue(coarse, 5)).toBe(505);
  expect(coarse.flags[5]).toBe(STATUS_VALID);
  // Level 2 is chunk 2 of the one field kind: fine tiles first.
  expect(fixture.requests.filter(path => path.includes('/field-precip-rate/')).map(path => path.split('/').pop())).toEqual(['0', '1', '2']);
  // 1 m/px asks for native cells at any zoom (the launch gust's read).
  const cells = await source.load(view(fixture, 'precip-rate', [0, 0, 128, 64], 1));
  if (cells === 'unavailable') throw new Error('unavailable');
  expect(cells.stride).toBe(1);
  fineView.release(); coarse.release(); cells.release();
});

it('keeps the hysteresis of a layer whose load a later load of another layer overtakes', async () => {
  const fixture = mapData(), source = new FieldMapSource({ baseUrl: 'https://api.test', cache: new WindDataCache(), fetchImpl: fixture.fetchImpl });
  const rain = source.load(view(fixture, 'precip-rate', [0, 0, 128, 64], 1e6));
  const other = source.load(view(fixture, 'thermal-velocity', [0, 0, 128, 64], 1e6));
  const [mosaic] = await Promise.all([rain, other]);
  if (mosaic === 'unavailable') throw new Error('unavailable');
  expect((source as unknown as { previousStride: Map<string, number> }).previousStride.get(`${fixture.pinned.manifest.buildId}|precip-rate`)).toBe(mosaic.stride);
  mosaic.release();
});

it('gives unavailable for a layer the build does not publish as a field, and says so once on the first frame', async () => {
  const onFieldMissing = vi.fn(), fixture = mapData(), source = new FieldMapSource({ baseUrl: 'https://api.test', cache: new WindDataCache(), fetchImpl: fixture.fetchImpl, onFieldMissing });
  for (let i = 0; i < 2; i++) expect(await source.load(view(fixture, 'thermal-velocity', [1, 1, 100, 30], 50_000))).toBe('unavailable');
  expect(onFieldMissing).toHaveBeenCalledOnce();
  expect(onFieldMissing).toHaveBeenCalledWith(fixture.pinned.manifest.buildId, 'thermal-velocity');
  expect(await source.load({ ...view(fixture, 'thermal-velocity', [1, 1, 100, 30], 50_000), frame: fixture.pinned.manifest.frames[1]!.id })).toBe('unavailable');
  expect(onFieldMissing).toHaveBeenCalledOnce();
  expect(source.unsupported(fixture.pinned.manifest.buildId)).toBe(false);
  // `cover` mosaics pack mean % in the low byte and peak % in the high byte; `fieldValue` decodes mean % via FIELD_ENCODINGS.
  expect(fieldValue({ layer: 'cloud-cover-total', values: Uint16Array.from([65 | (100 << 8)]), flags: Uint8Array.from([STATUS_VALID | (63 << 2)]), scale: 1, offset: 0 }, 0)).toBe(65);
  expect(fieldValue({ layer: 'cloud-cover-low', values: Uint16Array.from([20 | (95 << 8)]), flags: Uint8Array.from([STATUS_VALID | (47 << 2)]), scale: 1, offset: 0 }, 0)).toBe(20);
  // Non-cover layers preserve the full uint16 value (not masked to 0xff).
  expect(fieldValue({ layer: 'visibility', values: Uint16Array.from([12_500]), flags: Uint8Array.from([STATUS_VALID]), scale: 1, offset: 0 }, 0)).toBe(12_500);
});

it('marks a build without scalar fields unsupported after one frame, without a request per frame', async () => {
  const onUnsupported = vi.fn(), fixture = mapData(false), source = new FieldMapSource({ baseUrl: 'https://api.test', cache: new WindDataCache(), fetchImpl: fixture.fetchImpl, onUnsupported });
  expect(source.unsupported(fixture.pinned.manifest.buildId)).toBe(false);
  expect(await source.load(view(fixture, 'precip-rate', [1, 1, 100, 30], 50_000))).toBe('unavailable');
  expect(source.unsupported(fixture.pinned.manifest.buildId)).toBe(true);
  const requests = fixture.requests.length;
  expect(await source.load(view(fixture, 'precip-rate', [1, 1, 100, 30], 50_000))).toBe('unavailable');
  expect(fixture.requests).toHaveLength(requests);
  expect(onUnsupported).toHaveBeenCalledOnce();
  expect(onUnsupported).toHaveBeenCalledWith(fixture.pinned.manifest.buildId);
});

it('finds the nearest texel of a point on every level', async () => {
  const { prepareGridGeometry } = await import('@av/contracts/geometry');
  const { mosaicTexelAt } = await import('./client-field-map.ts');
  const geometry = prepareGridGeometry(native), release = () => {};
  const level1 = { buildId: 'b', frame: 'f', stride: 1, originX: 64, originY: 0, width: 64, height: 64, bytes: 0, release };
  expect(mosaicTexelAt(level1, native, geometry, 2, 70)).toBe(2 * 64 + 6);
  expect(mosaicTexelAt(level1, native, geometry, 2, 10)).toBe(-1);
  // Level 2 node X centres on native x = 2X + 0.5.
  const level2 = { ...level1, stride: 2, originX: 0, width: 64, height: 32 };
  expect(mosaicTexelAt(level2, native, geometry, 4, 9)).toBe(2 * 64 + 4);
});

it('charges what the caller derives per texel to the mosaic lease, at the same level', async () => {
  const fixture = mapData(), bounds = [1, 1, 100, 30] as const;
  const plain = await new FieldMapSource({ baseUrl: 'https://api.test', cache: new WindDataCache(), fetchImpl: fixture.fetchImpl }).load(view(fixture, 'precip-rate', bounds, 50_000));
  const derived = await new FieldMapSource({ baseUrl: 'https://api.test', cache: new WindDataCache(), fetchImpl: fixture.fetchImpl, derivedTexelBytes: layer => layer === 'precip-rate' ? 8 : 0 }).load(view(fixture, 'precip-rate', bounds, 50_000));
  if (plain === 'unavailable' || derived === 'unavailable') throw new Error('unavailable');
  expect(derived.stride).toBe(plain.stride);
  expect(derived.bytes).toBe(plain.bytes + 8 * plain.width * plain.height);
  plain.release(); derived.release();
});

it('bilinearly samples a field mosaic at overview coordinates with owner fallback', async () => {
  const { prepareGridGeometry } = await import('@av/contracts/geometry');
  const { sampleFieldMosaic } = await import('./client-field-map.ts');
  const geometry = prepareGridGeometry(native), release = () => {};
  const values = new Uint16Array(4 * 4), flags = new Uint8Array(4 * 4).fill(STATUS_VALID);
  // Stride 2 cell centers lie at native x = 0.5, 2.5, 4.5, 6.5 (lon = 0.5, 2.5, 4.5, 6.5).
  values[0] = 1000; values[1] = 2000; values[4] = 3000; values[5] = 4000;
  flags[2] = STATUS_OUTSIDE;
  const mosaic = { buildId: 'b', frame: 'f', layer: 'overview-terrain-m', stride: 2, originX: 0, originY: 0, width: 4, height: 4, scale: 1, offset: 1000, values, flags, bytes: 0, release };
  // Midpoint between (0, 0)=0, (1, 0)=1000, (0, 1)=2000, (1, 1)=3000 -> 1500.
  expect(sampleFieldMosaic(mosaic, native, geometry, 1.5, 1.5)).toBeCloseTo(1500, 6);
  // When a contributing donor is outside (cell (2, 0)), falls back to the valid owner cell (1, 0)=1000.
  expect(sampleFieldMosaic(mosaic, native, geometry, 0.5, 3.0)).toBe(1000);
  // Outside the mosaic returns null.
  expect(sampleFieldMosaic(mosaic, native, geometry, 50, 50)).toBeNull();
});
