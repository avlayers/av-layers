import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { WindDataSource } from '@av/client/wind';
import type { PinnedBuild } from '@av/client';
import { WIND_OVERVIEW_MODES, assertWindFrameLayout, parseWindFrame, windLayout, windOverviewLayout } from '@av/contracts/wind-data';
import { fixtureProfileBuild } from '../tests/client-point-fixture';
import { fixtureBuild } from '../tests/forecast-fixture';
import { configureGfsWindGrid, configureRrfsWindGrid, previewWindFixture } from './preview-wind';
import { measureWindCall } from './preview-observe';
import { WindPreparedGrids, finishPreparation, type WindPreparationTask } from '../packages/client/src/client-wind-preparation.ts';
import golden from './fixtures/gfs-wind-layout.json' with { type: 'json' };

type Fixture = ReturnType<typeof previewWindFixture>;
interface Serve {
  descriptor?: (frame: string) => unknown;
  chunk?: (frame: string, kind: string, index: number) => Uint8Array | null;
  seen?: (frame: string, kind: string, indices: number[]) => void;
}

/** Serves the fixture's descriptors and chunk ranges over the API's map-data paths. */
function serve(fixture: Fixture, { descriptor = fixture.descriptor, chunk = fixture.chunk, seen }: Serve = {}): typeof fetch {
  return async url => {
    const parts = new URL(String(url)).pathname.split('/'), data = parts.indexOf('data'), frame = parts[data + 1]!, kind = parts[data + 2];
    if (!kind) return Response.json(descriptor(frame));
    const [first, last = first] = parts[data + 3]!.split('-').map(Number) as [number, number?];
    const indices = Array.from({ length: last - first + 1 }, (_, index) => first + index);
    seen?.(frame, kind, indices);
    const chunks = indices.map(index => chunk(frame, kind, index));
    if (chunks.some(item => !item)) return new Response(null, { status: 404 });
    return new Response(Uint8Array.from(Buffer.concat(chunks as Uint8Array[])), { headers: { 'content-type': 'application/octet-stream' } });
  };
}

function live<T extends PinnedBuild>(build: T, ms = 60_000): T {
  build.expiresAtMs = Date.now() + ms;
  build.manifest.expiresAt = new Date(build.expiresAtMs).toISOString();
  return build;
}

const grids = (build: PinnedBuild) => ({
  native: build.manifest.surfaces.find(surface => surface.kind === 'native')!.grid,
  fine: build.manifest.surfaces.find(surface => surface.kind === 'fine')!.grid
});
const descriptorOf = (fixture: Fixture, frame: string) => parseWindFrame(new TextEncoder().encode(JSON.stringify(fixture.descriptor(frame))));
const liftLevels = (descriptor: ReturnType<typeof parseWindFrame>) =>
  descriptor.lift.map(level => [level.stride, level.shards.reduce((total, shard) => total + shard.count, 0), Boolean(level.mask)]);

/** Bounds of a 1394 × 1032 px viewport at zoom 8.17 centred on the point. */
function viewport(lat: number, lon: number): [number, number, number, number] {
  const world = 512 * 2 ** 8.17, y = (1 - Math.asinh(Math.tan(lat * Math.PI / 180)) / Math.PI) / 2;
  const latitude = (value: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * value))) * 180 / Math.PI;
  return [lon - 1394 / (2 * world) * 360, latitude(y + 1032 / (2 * world)), lon + 1394 / (2 * world) * 360, latitude(y - 1032 / (2 * world))];
}

it('serves all 48 AV-WRF frames with the pilot Lambert geometry and 41 vertical levels', async () => {
  const hours = Array.from({ length: 48 }, (_, index) => index < 36 ? index + 1 : 39 + (index - 36) * 3);
  const frames = fixtureProfileBuild({ frameHours: hours, mapFrameCount: 48 }).manifest.frames;
  const build = live(fixtureBuild({ model: 'av-wrf', frames, mapFrameCount: 48 }));
  const fixture = previewWindFixture(build.manifest, 'av-wrf'), { native, fine } = grids(build);
  expect(native.kind).toBe('lambert-conformal');
  expect([native.width, native.height, fine.width, fine.height]).toEqual([204, 174, 407, 347]);
  expect(frames.at(-1)?.id).toBe('f072');
  for (const frame of frames) {
    const descriptor = descriptorOf(fixture, frame.id);
    expect(descriptor.levels).toBe(41);
    expect(descriptor.windMask).toBeUndefined();
    expect(() => assertWindFrameLayout(descriptor, { native, fine })).not.toThrow();
  }
  const source = new WindDataSource('https://api.test', { fetchImpl: serve(fixture) });
  for (const frame of ['f001', 'f072']) {
    expect(await source.load({ build, frame, bounds: [45, 40.4, 45.2, 40.6] })).toBe('ready');
    const sample = source.sample(40.4895, 45.1123, 1500);
    expect(sample.status).toBe('valid');
    expect(sample.u).toBeCloseTo(fixture.expected(frame, 40.4895, 45.1123, 1500)!.u, 4);
    expect(await source.prepareAsync(1500)).not.toBeNull();
  }
  source.dispose();
});

it('serves valid frame-specific wind for native and overview sampling', async () => {
  const build = live(fixtureProfileBuild({ frameHours: [1, 2], mapFrameCount: 2 }));
  const fixture = previewWindFixture(build.manifest), frames = build.manifest.frames.map(frame => frame.id);
  expect(() => assertWindFrameLayout(descriptorOf(fixture, frames[0]!), grids(build))).not.toThrow();
  expect(fixture.chunk('unknown', 'wind', 0)).toBeNull();
  expect(fixture.chunk(frames[0]!, 'wind', -1)).toBeNull();
  const requested: string[] = [], fetchImpl = serve(fixture, { seen: (_frame, kind) => requested.push(kind) });
  const source = new WindDataSource('https://api.test', { fetchImpl });
  const samples = [];
  for (const frame of frames) {
    expect(await source.load({ build, frame, bounds: [-101, 39, -99, 41] })).toBe('ready');
    samples.push(source.sample(40, -100, 1500));
  }
  expect(samples.map(sample => sample.status)).toEqual(['valid', 'valid']);
  expect(samples[1]!.u! - samples[0]!.u!).toBeCloseTo(0.2, 5);
  expect(samples[1]!.v! - samples[0]!.v!).toBeCloseTo(0.1, 5);
  const expected = fixture.expected(frames[0]!, 40, -100, 1500)!;
  expect(samples[0]!.u).toBeCloseTo(expected.u, 4);
  expect(samples[0]!.v).toBeCloseTo(expected.v, 4);
  const state = () => [source.hasPrepared(1500), source.hasField(1500), source.hasPrepared(2000), source.hasField(2000)];
  expect(state()).toEqual([false, false, false, false]);
  expect(source.prepare(1500)).not.toBeNull();
  source.field(1500);
  expect(state()).toEqual([true, true, false, false]);
  source.dispose();
  expect(state()).toEqual([false, false, false, false]);
  expect(source.sample(40, -100, 1500).status).toBe('unavailable');
  const overview = new WindDataSource('https://api.test', { fetchImpl });
  expect(await overview.load({ build, frame: frames[0]!, bounds: [-180, -60, 180, 80], height: 1500 })).toBe('ready');
  expect(requested.some(kind => kind.startsWith('overview-'))).toBe(true);
  const coarse = overview.sample(40, -100, 1500);
  expect(coarse.status).toBe('valid');
  // Overview values are stored at 0.01 m/s.
  expect(coarse.u).toBeCloseTo(expected.u, 2);
  expect(coarse.v).toBeCloseTo(expected.v, 2);
  overview.dispose();
});

it('models the published RRFS layout and computes viewport tiles using the client planner', async () => {
  const frames = fixtureProfileBuild({ frameHours: Array.from({ length: 40 }, (_, i) => i + 1), mapFrameCount: 40 }).manifest.frames;
  const build = live(fixtureBuild({ model: 'rrfs', frames, mapFrameCount: 40 }));
  configureRrfsWindGrid(build.manifest);
  const fixture = previewWindFixture(build.manifest, 'rrfs'), { native, fine } = grids(build);
  expect([native.width, native.height, fine.width, fine.height]).toEqual([1799, 1059, 3597, 2117]);
  expect(windLayout(native.width, native.height, 16, 26).chunkBytes).toBe(88844);
  expect(windLayout(fine.width, fine.height, 64).chunkBytes).toBe(40960);
  for (const frame of frames) {
    const json = JSON.stringify(fixture.descriptor(frame.id));
    expect(Buffer.byteLength(json)).toBe(10226);
    const descriptor = parseWindFrame(new TextEncoder().encode(json));
    expect(() => assertWindFrameLayout(descriptor, { native, fine })).not.toThrow();
    expect(descriptor.wind.reduce((total, shard) => total + shard.count, 0)).toBe(5624);
    expect(descriptor.fine.reduce((total, shard) => total + shard.count, 0)).toBe(1476);
    expect(descriptor.overview?.map(level => [level.stride, level.shards.reduce((total, shard) => total + shard.count, 0) / WIND_OVERVIEW_MODES]))
      .toEqual([[2, 493], [4, 135], [8, 40], [16, 12], [32, 4], [64, 1]]);
    expect(liftLevels(descriptor)).toEqual([[2, 1476, false], [4, 387, true], [8, 112, true], [16, 38, true], [32, 12, false], [64, 4, false], [128, 1, false]]);
    expect(descriptor.lift[0]!.mask).toBeUndefined();
  }
  const lat = 40, lon = -100, requested: Record<string, number[]> = {};
  const fetchImpl = serve(fixture, { seen: (_frame, kind, indices) => (requested[kind] ??= []).push(...indices) });
  const source = new WindDataSource('https://api.test', { fetchImpl });
  expect(await source.load({ build, frame: 'f001', bounds: viewport(lat, lon), height: 1500 })).toBe('ready');
  expect(Object.keys(requested)).toEqual(['overview-2']);
  expect(requested['overview-2']!.length).toBe(4);
  expect(source.sample(lat, lon, 1500).status).toBe('valid');
  expect(source.sample(lat, lon, 1500).u).toBeCloseTo(fixture.expected('f001', lat, lon, 1500)!.u, 2);
  source.dispose();
});

it('matches the published GFS layout and plans the supplied viewport through the real client', async () => {
  const hours = Array.from({ length: 40 }, (_, i) => i < 24 ? i + 1 : 27 + (i - 24) * 3);
  const build = live(fixtureProfileBuild({ frameHours: hours, mapFrameCount: 40 }));
  configureGfsWindGrid(build.manifest);
  const fixture = previewWindFixture(build.manifest, true);
  const first = fixture.descriptor('f001')!, second = fixture.descriptor('f002')!;
  const identity = first.wind[0].sha256;
  expect(identity).toMatch(/^[a-f0-9]{64}$/);
  expect(fixture.descriptor('f001')!.wind[0].sha256).toBe(identity);
  expect(second.wind[0].sha256).not.toBe(identity);
  expect(first.wind[1].sha256).not.toBe(identity);
  expect(first.fine[0].sha256).not.toBe(identity);
  expect(first.overview[0].shards[0].sha256).not.toBe(second.overview[0].shards[0].sha256);
  expect(first.overview[0].shards[0].sha256).not.toBe(identity);
  expect(first.wind[0].indexSha256).not.toBe(identity);
  const sha = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
  expect(sha(fixture.chunk('f001', 'wind', 0)!)).not.toBe(identity);
  expect(new URL('/v1/models/gfs/runs/test/data/f001/wind/0', 'https://api.test').pathname)
    .not.toBe(new URL('/v1/models/gfs/runs/test/data/f002/wind/0', 'https://api.test').pathname);
  const { native, fine } = grids(build);
  expect(sha(golden.windMask)).toBe('1d7dd866ed146a3168021393682575d76b9e4813c08e326b80d8add147940285');
  expect(sha(fixture.descriptor('f004')!.fineMask!)).toBe('df9425cfaeac03507836d909d3b0111d6aa8fe6c9bbda2dffd1f1cfa533e5b62');
  expect([native.width, native.height, fine.width, fine.height]).toEqual([1440, 721, 14400, 7201]);
  expect(windLayout(native.width, native.height, 16, 22).chunkBytes).toBe(75532);
  expect(windLayout(fine.width, fine.height, 64).chunkBytes).toBe(40960);
  for (const frame of build.manifest.frames) {
    const json = JSON.stringify(fixture.descriptor(frame.id));
    expect(Buffer.byteLength(json)).toBe(15349);
    const descriptor = parseWindFrame(new TextEncoder().encode(json));
    expect(() => assertWindFrameLayout(descriptor, { native, fine })).not.toThrow();
    expect(descriptor.wind.map(shard => shard.count)).toEqual([512, 503]);
    expect(descriptor.fine.map(shard => shard.count)).toEqual([...Array(9).fill(512), 59]);
    expect(liftLevels(descriptor))
      .toEqual([[2, 4667, false], [4, 1429, true], [8, 488, true], [16, 185, true], [32, 70, true], [64, 24, true], [128, 8, false], [256, 2, false], [512, 1, false]]);
    expect(descriptor.lift[0]!.mask).toBeUndefined();
    expect(descriptor.overview?.map(level => [level.stride, level.shards.reduce((total, shard) => total + shard.count, 0) / WIND_OVERVIEW_MODES,
      windOverviewLayout(native, level.stride).chunkBytes])).toEqual([[2, 276, 5120], [4, 72, 5120], [8, 18, 5120], [16, 6, 5120], [32, 2, 5120], [64, 1, 5120]]);
  }
  const lat = 40.4895, lon = 45.1123, bounds = viewport(lat, lon);
  const requests: Record<string, number[]> = {}, byFrame: Record<string, Record<string, number[]>> = {};
  const source = new WindDataSource('https://api.test', { fetchImpl: serve(fixture, { seen: (frame, kind, indices) => {
    (requests[kind] ??= []).push(...indices);
    ((byFrame[frame] ??= {})[kind] ??= []).push(...indices);
  } }) });
  expect(await source.load({ build, frame: 'f004', bounds })).toBe('ready');
  expect(requests.wind).toHaveLength(2);
  expect(requests.fine).toHaveLength(6);
  expect(32768 + requests.wind!.length * 75532 + requests.fine!.length * 40960).toBe(429592);
  expect(source.sample(lat, lon, 1500).status).toBe('valid');
  expect(source.sample(lat, lon, 1500).u).toBeCloseTo(fixture.expected('f004', lat, lon, 1500)!.u, 4);
  expect(source.sample(lat, lon, 450).status).toBe('valid');
  const outcomeMetrics: string[] = [], record = (name: string) => { outcomeMetrics.push(name); };
  expect(() => measureWindCall('grid', false, () => source.prepare(-1), () => false, record)).toThrow();
  for (const { id } of build.manifest.frames.filter(frame => frame.id !== 'f004')) {
    expect(await source.load({ build, frame: id, bounds })).toBe('ready');
    expect(byFrame[id]!.wind).toHaveLength(2);
    expect(byFrame[id]!.fine).toHaveLength(6);
    expect(source.sample(lat, lon, 1500).status).toBe('valid');
    expect(source.sample(lat, lon, 1500).u).toBeCloseTo(fixture.expected(id, lat, lon, 1500)!.u, 4);
  }
  source.dispose();
  expect(measureWindCall('grid', false, () => source.prepare(1500), () => source.hasPrepared(1500), record)).toBeNull();
  expect(outcomeMetrics).toEqual(['wind-grid-uncached-failed', 'wind-grid-uncached-null']);
  for (const cap of [2, 4, 8]) {
    const overviewTiles: number[] = [];
    const overview = new WindDataSource('https://api.test', { fetchImpl: serve(fixture, {
      descriptor: frame => { const descriptor = fixture.descriptor(frame)!; return { ...descriptor, overview: descriptor.overview.filter(level => level.stride <= cap) }; },
      chunk: (frame, kind, index) => kind === 'wind' ? null : fixture.chunk(frame, kind, index),
      seen: (_frame, kind, indices) => { if (kind === 'overview-2') overviewTiles.push(...indices); }
    }) });
    expect(await overview.load({ build, frame: 'f004', bounds, height: 1500 })).toBe('ready');
    expect([overview.isOverview, overview.overviewStride, overviewTiles.length]).toEqual([true, 2, 4]);
    expect(overview.sample(lat, lon, 1500).status).toBe('valid');
    expect(overview.sample(lat, lon, 450).status).toBe('unavailable');
    overview.dispose();
  }
});

it('prepares a regular-grid overview by rows with the bytes point sampling gives', async () => {
  const build = live(fixtureProfileBuild({ frameHours: [1, 2], mapFrameCount: 2 }), 600_000);
  configureGfsWindGrid(build.manifest);
  const fixture = previewWindFixture(build.manifest, true), frame = build.manifest.frames[0]!.id;
  // Some cells unavailable, so the owner fallback and skipped cells are compared too.
  const fetchImpl = serve(fixture, { chunk: (id, kind, index) => {
    const chunk = fixture.chunk(id, kind, index);
    if (chunk && kind.startsWith('overview-')) for (let cell = 0; cell < 1024; cell += 37) {
      chunk[4096 + cell] = 2;
      chunk.fill(0, cell * 2, cell * 2 + 2);
      chunk.fill(0, 2048 + cell * 2, 2048 + cell * 2 + 2);
    }
    return chunk;
  } });
  const views: [number, number, number, number][] = [[-180, -60, 180, 80], [-130, 20, -60, 55], [150, -50, -150, 10], [-180, -90, 180, 90], [-12.3, 33.1, 41.7, 71.9]];
  for (const bounds of views) for (const height of ['surface', 1500, 'lift'] as const) {
    const source = new WindDataSource('https://api.test', { fetchImpl });
    expect(await source.load({ build, frame, bounds, height })).toBe('ready');
    expect(source.isOverview).toBe(true);
    const fast = source.prepare(height)!;
    const task = new WindPreparedGrids().begin('generic', height, fast.size, bounds, 'foreground', (lat, lon) => source.sample(lat, lon, height), () => true);
    const generic = finishPreparation(task as WindPreparationTask);
    expect(generic.bounds).toEqual(fast.bounds);
    expect(fast.data.some(byte => byte !== 0)).toBe(true);
    expect(Buffer.compare(fast.data, generic.data)).toBe(0);
    source.dispose();
  }
});
