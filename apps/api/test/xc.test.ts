import { createHash } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PRODUCTS } from '@av/contracts/models';
import deployment from '../wrangler.json' with { type: 'json' };
import { gridToGeographic, LAYER_IDS, layerSurface, renderedFrames, STATUS_VALID, type LayerId, type ManifestV5 } from '@av/contracts';
import {
  encodeLift, encodeOverviewMode, FIELD_CELL_BYTES, FIELD_CHUNK_BYTES, FIELD_ENCODINGS,
  FIELD_TILE_SIZE, FINE_CELL, FINE_CELL_OUTPUT, fieldKind, fieldLevelOffsets, fieldStrides, LIFT_OVERVIEW_CELL_BYTES,
  liftOverviewLayout, liftOverviewStrides, OVERVIEW_TERRAIN_ENCODING, OVERVIEW_TERRAIN_FIELD,
  overviewStrides, toBytePlanes, WIND_FINE_CELL_BYTES, WIND_FINE_TILE_SIZE, WIND_OVERVIEW_MODES, WIND_SPAN_MAX_BYTES, windLayout, windOverviewLayout
} from '@av/contracts/wind-data';
import { decodeXcKm, XC_OVERVIEW_ZOOM, XC_POLARS, xcFileKey } from '@av/contracts/xc-file';
import { MAX_XC_RESPONSE_BYTES, routeEstimateResponseSchema, type RouteEstimateResponse } from '@av/contracts/xc-route';
import { parseRouteWeatherIndex, routeWeatherKey, routeWeatherPrefix } from '@av/contracts/route-weather';
import { seriesPrefix } from '@av/contracts/wind-series';
import { taggedJson } from '../src/http';
import { inFlightAllocationBytes, reserveAllocation, reserveOptionalAllocation, ResourceLimitError } from '../src/resources';
import { ABSENT_MS } from '../src/tile-file';
import { airspaceTilesAround, suggestXcRoutes, type XcLattice } from '@av/xc';
import { batchPageSpans } from '../src/xc-estimate';
import { frameLayout } from '../src/wind-data';
import { seriesChunks, seriesIndex } from '../src/wind-series';
import { routeWeather } from '../src/xc-weather';
import { fetchRouteEstimate, fetchXcTile } from '@av/client/xc';
import type { PinnedBuild } from '@av/client';
import { attachNativeProfiles, createV5Fixture, finePoint, NOW } from './v5-fixture';
import { apiRequest, fetchApi, gate, limiter, MemoryCache, storeManifest, storeMapData, waitContext, workerEnv } from './api-env';

// `steps` lengthens the next solves to that many without changing their answers. `heldBytes` is what the last one had reserved.
const solver = vi.hoisted(() => ({ steps: 0, heldBytes: 0 }));
vi.mock('@av/xc', async load => {
  const actual = await load<typeof import('@av/xc')>();
  const suggest: typeof actual.suggestXcRoutes = (lattice, origin, options) => {
    solver.heldBytes = inFlightAllocationBytes();
    let steps = 0;
    const checkpoint = () => { steps++; options?.checkpoint?.(); };
    const answer = actual.suggestXcRoutes(lattice, origin, { ...options, checkpoint });
    while (steps < solver.steps) checkpoint();
    return answer;
  };
  return { ...actual, suggestXcRoutes: suggest };
});

const writerPath = '../../archive/src/xc-file.js';
type Range = { offset: number; length: number };
type Store = {
  get(key: string, range?: Range): Promise<{ bytes: Uint8Array; etag: string } | null>;
  head(key: string): Promise<{ size: number; etag: string } | null>;
};
const { buildXcFile } = await import(writerPath) as {
  buildXcFile(
    store: Store,
    manifest: ManifestV5,
    mapData: { bytes: number; sha256: string }
  ): Promise<{ bytes: Uint8Array; tiles: number; detailTiles: number; frames: number; largestTile: number }>;
};

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(NOW); });
afterEach(() => { vi.useRealTimers(); });

const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const encJson = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));

const nativeLayers = LAYER_IDS.filter(l => layerSurface(l) === 'native');
function nativeValue(layer: LayerId, frame: number, x: number, y: number): number | null {
  switch (layer) {
    case 'thermal-velocity': return 2.4;
    case 'surface-lcl-msl': return 2900;
    case 'bl-mean-wind-u': return 5.5;
    case 'bl-mean-wind-v': return 0.5;
    case 'wind-gust-10m': return 7.0;
    case 'precip-rate': return 0;
    case 'star-rating': return 4.5;
    case 'star-rating-reason': return 0;
    case 'storm-level': return 0;
    default: return 300 + x + y + frame;
  }
}

function makeFixtureWithMapData(opts?: { readonly nativeWidth?: number; readonly nativeHeight?: number; model?: Parameters<typeof createV5Fixture>[0] }) {
  const f = createV5Fixture({
    nativeLayers,
    nativeValue,
    frameHours: [10, 12, 14, 16, 18],
    mapFrameCount: 5,
    ...opts?.model
  });
  if (opts?.nativeWidth || opts?.nativeHeight) {
    f.manifest = {
      ...f.manifest,
      surfaces: f.manifest.surfaces.map(s => s.kind === 'native'
        ? { ...s, grid: { ...s.grid, width: opts.nativeWidth ?? s.grid.width, height: opts.nativeHeight ?? s.grid.height } }
        : s.kind === 'fine'
          ? { ...s, grid: { ...s.grid, width: (opts.nativeWidth ?? 32) * 2, height: (opts.nativeHeight ?? 18) * 2 } }
          : s)
    };
  }
  const native = f.manifest.surfaces.find(s => s.kind === 'native')!;
  const fine = f.manifest.surfaces.find(s => s.kind === 'fine')!;
  const prefix = `builds/${f.manifest.model}/${f.buildId}`;
  const mapFrames = renderedFrames(f.manifest);

  const lStrides = liftOverviewStrides(fine.grid);
  const oStrides = overviewStrides(native.grid);
  const fStrides = fieldStrides(native.grid);
  const fLevels = fStrides.map(s => ({ stride: s }));
  const fChunkTotal = fieldLevelOffsets(native.grid, fLevels).at(-1)!;
  const wLay = windLayout(native.grid.width, native.grid.height, 16, 1);

  // Weather is uniform across chunks and frames. Hash one chunk and build one shard per field.
  const shards = new Map<string, { bytes: Uint8Array; digest: string }>();
  const putShard = (key: string, count: number, chunk: Uint8Array) => {
    const bytes = new Uint8Array(count * chunk.length), index = new Uint8Array(count * 32);
    const digest = createHash('sha256').update(chunk).digest();
    for (let i = 0; i < count; i++) {
      bytes.set(chunk, i * chunk.length);
      index.set(digest, i * 32);
    }
    const sha256 = sha(bytes), indexSha256 = sha(index);
    shards.set(key + '.bin', { bytes, digest: sha256 });
    shards.set(key + '.idx', { bytes: index, digest: indexSha256 });
    return [{ sha256, bytes: bytes.length, indexSha256, count }];
  };
  const wind = putShard('wind-0', wLay.count, new Uint8Array(wLay.chunkBytes));
  const fineCount = Math.ceil(fine.grid.width / 64) * Math.ceil(fine.grid.height / 64);
  const fineShards = putShard('fine-0', fineCount, new Uint8Array(64 * 64 * WIND_FINE_CELL_BYTES));

  const rawLift = new Uint8Array(32 * 32 * LIFT_OVERVIEW_CELL_BYTES), view = new DataView(rawLift.buffer);
  for (let p = 0; p < rawLift.length; p += LIFT_OVERVIEW_CELL_BYTES) {
    view.setUint16(p, encodeLift(2700), true);
    view.setUint16(p + 2, encodeLift(2100), true);
    view.setUint8(p + 4, STATUS_VALID);
    view.setUint8(p + 5, STATUS_VALID);
  }
  const liftChunk = toBytePlanes(rawLift, LIFT_OVERVIEW_CELL_BYTES);
  const lift = lStrides.map(stride => ({
    stride, shards: putShard(`lift-${stride}-0`, liftOverviewLayout(fine.grid, stride).total, liftChunk)
  }));
  const modeChunk = encodeOverviewMode(new Float32Array(1024).fill(5.5), new Float32Array(1024).fill(0.5), new Uint8Array(1024).fill(STATUS_VALID));
  const overview = oStrides.map(stride => ({
    stride, shards: putShard(`overview-${stride}-0`, windOverviewLayout(native.grid, stride).tiles * WIND_OVERVIEW_MODES, modeChunk)
  }));

  const makeField = (layer: string, { scale, offset }: { scale: number; offset: number }, val: number) => {
    const stored = Math.round(val * scale) + offset;
    const raw = new Uint8Array(FIELD_CHUNK_BYTES), dv = new DataView(raw.buffer);
    for (let i = 0; i < FIELD_TILE_SIZE ** 2; i++) {
      dv.setUint16(i * FIELD_CELL_BYTES, stored, true);
      dv.setUint8(i * FIELD_CELL_BYTES + 2, STATUS_VALID);
    }
    return { layer, scale, offset, levels: fLevels, shards: putShard(`${fieldKind(layer)}-0`, fChunkTotal, toBytePlanes(raw, FIELD_CELL_BYTES)) };
  };
  const fields = [
    makeField(OVERVIEW_TERRAIN_FIELD, OVERVIEW_TERRAIN_ENCODING, 600),
    makeField('thermal-velocity', FIELD_ENCODINGS['thermal-velocity']!, 2.4),
    makeField('surface-lcl-msl', FIELD_ENCODINGS['surface-lcl-msl']!, 2900),
    makeField('star-rating', FIELD_ENCODINGS['star-rating']!, 4.5),
    makeField('precip-rate', FIELD_ENCODINGS['precip-rate']!, 0),
    makeField('wind-gust-10m', FIELD_ENCODINGS['wind-gust-10m']!, 7),
    makeField('cape-jkg', FIELD_ENCODINGS['cape-jkg']!, 450)
  ];
  const frameRefs = mapFrames.map(fr => {
    const dir = `${prefix}/map-data/${fr.id}`;
    for (const [file, { bytes, digest }] of shards) {
      // Corruption of any one frame must leave the others intact.
      f.objects.set(`${dir}/${file}`, bytes.slice());
      f.shardSha.set(`${dir}/${file}`, digest);
    }
    const descBytes = encJson({ version: 6, frame: fr.id, levels: 1, tileSize: 16, fineTileSize: 64, wind, fine: fineShards, overview, lift, fields });
    f.objects.set(`${dir}.json`, descBytes);
    f.shardSha.set(`${dir}.json`, sha(descBytes));
    return { id: fr.id, sha256: sha(descBytes), bytes: descBytes.length };
  });

  const mapDataRef = storeMapData(f, frameRefs);
  const ptrKey = `catalog/${f.manifest.model}/latest.json`;
  const ptr = JSON.parse(new TextDecoder().decode(f.objects.get(ptrKey)!)) as { retained: Array<Record<string, unknown>> };
  ptr.retained[0]!.mapData = mapDataRef;
  const ptrBytes = encJson(ptr);
  f.objects.set(ptrKey, ptrBytes);
  f.shardSha.set(ptrKey, sha(ptrBytes));
  return { f, mapDataRef };
}

function estimateBucket(f: ReturnType<typeof makeFixtureWithMapData>['f']) {
  return {
    get: async (key: string, opts?: { range?: Range }) => {
      const whole = f.objects.get(key);
      if (!whole) return null;
      const part = opts?.range ? whole.slice(opts.range.offset, opts.range.offset + opts.range.length) : whole;
      return { size: whole.length, ...(opts?.range ? { range: opts.range } : {}), customMetadata: { sha256: f.shardSha.get(key) }, body: new Blob([part as Uint8Array<ArrayBuffer>]).stream() };
    },
    head: async (key: string) => f.objects.has(key) ? { size: f.objects.get(key)!.length } : null
  };
}

async function publishRoutes(f: ReturnType<typeof makeFixtureWithMapData>['f']) {
  const storePath = '../../../tests/memory-storage.js', publishPath = '../../../scripts/xc-file.js';
  type CopyStore = { set(key: string, value: Uint8Array): void; objects: Map<string, { bytes: Uint8Array; metadata?: Record<string, string> }> };
  const { MemoryStorage } = await import(storePath) as { MemoryStorage: new () => CopyStore };
  const { writeXcFile } = await import(publishPath) as {
    writeXcFile(store: CopyStore, model: string, options: { allowNoAirspace: boolean }): Promise<{ routeWeather?: { objects: number } }>
  };
  const store = new MemoryStorage();
  for (const [key, bytes] of f.objects) store.set(key, bytes);
  const model = f.manifest.model, prefix = routeWeatherPrefix(model, f.buildId);
  const publication = await writeXcFile(store, model, { allowNoAirspace: true });
  expect(publication.routeWeather?.objects).toBeGreaterThan(1);
  for (const [key, obj] of store.objects) if (key.startsWith(prefix + '/')) {
    f.objects.set(key, obj.bytes);
    f.shardSha.set(key, obj.metadata!.sha256!);
  }
}

describe('GET /v1/models/:model/runs/:buildId/xc/:z/:x/:y and /route-estimate', () => {
  it('builds a 4-polar XC file, serves verified overview tiles with ETag caching, and handles missing/invalid states', async () => {
    const { f, mapDataRef } = makeFixtureWithMapData();
    const store: Store = {
      get: async (key, range) => {
        const b = f.objects.get(key);
        return b ? { bytes: range ? b.subarray(range.offset, range.offset + range.length) : b, etag: sha(b) } : null;
      },
      head: async key => f.objects.has(key) ? { size: f.objects.get(key)!.length, etag: sha(f.objects.get(key)!) } : null
    };

    const xcOffsets: number[] = [];
    const bucket = {
      get: async (key: string, opts?: { range?: Range }) => {
        if (key.startsWith('xc/')) xcOffsets.push(opts?.range?.offset ?? 0);
        const whole = f.objects.get(key);
        if (!whole) return null;
        const part = opts?.range ? whole.slice(opts.range.offset, opts.range.offset + opts.range.length) : whole;
        return { size: whole.length, ...(opts?.range ? { range: opts.range } : {}), customMetadata: { sha256: f.shardSha.get(key) }, body: new Blob([part as Uint8Array<ArrayBuffer>]).stream() };
      },
      head: async (key: string) => f.objects.has(key) ? { size: f.objects.get(key)!.length } : null
    };
    const env = workerEnv(bucket, { NUMERIC_RATE_LIMITER: limiter(), SAMPLE_RATE_LIMITER: limiter() });
    const req = (path: string, headers?: HeadersInit) => fetchApi(f.app, path, env, headers ? { init: { headers } } : undefined);
    const runPath = `/v1/models/${f.manifest.model}/runs/${f.buildId}`;

    // Before XC file is written: 404 xc-not-ready
    const before = await req(`${runPath}/xc/0/0/0`);
    expect(before.status).toBe(404);
    expect((await before.json() as { title: string }).title).toBe('xc-not-ready');

    // Invalid tile addresses: 400 invalid-tile
    expect((await req(`${runPath}/xc/0/1/0`)).status).toBe(400);
    expect((await req(`${runPath}/xc/4/0/0`)).status).toBe(400);
    expect((await req(`${runPath}/xc/5/32/0`)).status).toBe(400);

    // Advance past 60s absent-cache TTL and write the real 4-polar XC file
    vi.setSystemTime(NOW + 61_000);
    const built = await buildXcFile(store, f.manifest, mapDataRef);
    expect(built.tiles).toBeGreaterThanOrEqual(1);
    f.objects.set(xcFileKey(f.manifest.model, f.buildId), built.bytes);

    xcOffsets.length = 0;
    const pinned = { manifest: f.manifest, publication: f.manifest, expiresAtMs: Date.parse(f.manifest.expiresAt) } as unknown as PinnedBuild;
    const tile = await fetchXcTile({
      baseUrl: 'https://api.test',
      now: () => Date.now(),
      fetchImpl: (input, init) => fetchApi(f.app, new URL(String(input)).pathname, env, { init })
    }, pinned, { z: XC_OVERVIEW_ZOOM, x: 0, y: 0 });

    expect(tile.polars).toEqual(XC_POLARS);
    expect(tile.activeFrames.length).toBeGreaterThan(0);
    // Hang glider (polar 3) achieves higher open distance than Club PG (polar 0) in positive thermals + wind
    const maxClub = Math.max(...Array.from(tile.openCodes[0]!, decodeXcKm));
    const maxHg = Math.max(...Array.from(tile.openCodes[3]!, decodeXcKm));
    expect(maxClub).toBeGreaterThan(20);
    expect(maxHg).toBeGreaterThan(maxClub);
    // Index read (offset 0) + 1 tile range read = 2 R2 reads on cold fetch
    expect(xcOffsets).toHaveLength(2);

    // ETag revalidation returns 304
    const rawRes = await req(`${runPath}/xc/0/0/0`);
    expect(rawRes.status).toBe(200);
    const etag = rawRes.headers.get('etag')!;
    expect(etag).toBeTruthy();
    const notMod = await req(`${runPath}/xc/0/0/0`, { 'if-none-match': etag });
    expect(notMod.status).toBe(304);

    // Uncovered z5 detail tile returns 404 no-xc using cached index (0 extra index reads!)
    const prevReads = xcOffsets.length;
    const miss = await req(`${runPath}/xc/5/31/31`);
    expect(miss.status).toBe(404);
    expect((await miss.json() as { title: string }).title).toBe('no-xc');
    expect(xcOffsets.length).toBe(prevReads);

    // Tampered tile bytes trigger 503 publication-invalid when bypassing response cache
    const corrupted = built.bytes.slice();
    corrupted[corrupted.length - 1] ^= 0xff;
    f.objects.set(xcFileKey(f.manifest.model, f.buildId), corrupted);
    const uncachedEnv = workerEnv({ ...bucket }, { NUMERIC_RATE_LIMITER: limiter(), SAMPLE_RATE_LIMITER: limiter(), AV_RESPONSE_CACHE: 'off' });
    const badRes = await fetchApi(f.app, `${runPath}/xc/0/0/0`, uncachedEnv);
    expect(badRes.status).toBe(503);
    expect(await badRes.json()).toMatchObject({ title: 'publication-invalid', detail: 'XC tile digest mismatch' });
    f.objects.set(xcFileKey(f.manifest.model, f.buildId), built.bytes);
    xcOffsets.length = 0;
    expect((await fetchApi(f.app, `${runPath}/xc/0/0/0`, uncachedEnv)).status).toBe(200);
    expect(xcOffsets).toHaveLength(2);
    expect(xcOffsets[0]).toBe(0);
    expect(xcOffsets[1]).toBeGreaterThan(0);
  });

  it.each(PRODUCTS)('serves compact $modelId inputs with the original ordered answer', async product => {
    // Crop each configured projection and keep its native spacing. Nine hours cross a regional record boundary.
    const grid = { ...product.grid, width: 35, height: 21, wrapLongitude: false as const,
      ...product.grid.wrapLongitude && { lat0: 12, lon0: 0 } };
    const { lat, lon } = gridToGeographic(grid, 17, 10)!;
    const start = Math.round(8 - lon / 15 + 24);
    const frameHours = Array.from({ length: 9 }, (_, i) => start + i);
    const { f, mapDataRef } = makeFixtureWithMapData({ model: { product, grid, bounds: [-180, -90, 180, 90], frameHours, mapFrameCount: frameHours.length, sampleGroupFrames: 3 } });
    const path = `/v1/models/${product.modelId}/runs/${f.buildId}/route-estimate?lat=${lat.toFixed(5)}&lon=${lon.toFixed(5)}&time=${f.manifest.frames[4]!.id}`;
    const read = (weather: string, storage = estimateBucket(f)) => fetchApi(f.app, path,
      workerEnv(storage, { AV_RESPONSE_CACHE: 'off', AV_ROUTE_WEATHER: weather }));
    const baseline = await read('off');
    expect(baseline.status).toBe(200);
    const expected = await baseline.text();
    await publishRoutes(f);
    const enabled = deployment.env.production.vars.AV_ROUTE_WEATHER;
    expect(deployment.env.staging.vars.AV_ROUTE_WEATHER).toBe(enabled);
    const fast = await read(enabled);
    expect(fast.headers.get('server-timing')).toContain('route-weather');
    expect(await fast.text()).toBe(expected);
    expect(Number(fast.headers.get('x-av-r2-reads'))).toBeLessThan(Number(baseline.headers.get('x-av-r2-reads')));
    // The second tile in a joined range still needs its own digest check.
    if (product.modelId === 'icon-eu') {
      const source = estimateBucket(f), prefix = routeWeatherPrefix(product.modelId, f.buildId);
      const second = parseRouteWeatherIndex(f.objects.get(routeWeatherKey(prefix))!, f.manifest, mapDataRef)(1, 0);
      const part = routeWeatherKey(prefix, second.part), bytes = f.objects.get(part)!;
      bytes[second.offset] = bytes[second.offset]! ^ 1;
      const bad = await read(enabled, { ...source, async get(key, options) {
        if (key === part) expect(options?.range).toEqual({ offset: 0, length: second.offset + second.bytes });
        return source.get(key, options);
      } });
      expect(bad.status).toBe(503);
      expect(await bad.json()).toMatchObject({ title: 'publication-invalid' });
    }
    // Drop the second time window after the first has been folded into the lattice.
    if (product.modelId === 'icon-ch1') {
      const source = estimateBucket(f);
      let ranges = 0;
      const fallback = await read(enabled, { ...source, async get(key, options) {
        if (key.startsWith(routeWeatherPrefix(product.modelId, f.buildId)) && options?.range && ++ranges === 2) return null;
        return source.get(key, options);
      } });
      expect(ranges).toBe(2);
      expect(fallback.headers.get('server-timing')).not.toContain('route-weather');
      expect(await fallback.text()).toBe(expected);
    }
    expect(inFlightAllocationBytes()).toBe(0);
  });

  it('serves the same canonical answers from published route inputs, including pruning and pressure', async () => {
    const { f } = makeFixtureWithMapData();
    const model = f.manifest.model, prefix = routeWeatherPrefix(model, f.buildId);
    expect(prefix).toBe(`route-weather/v3/${model}/${f.buildId}`);
    // Ignores stale legacy route-weather/v1 and route-weather/v2 objects.
    for (const ver of ['v1', 'v2'] as const) for (const name of ['index.bin', '0.bin']) {
      const stale = `route-weather/${ver}/${model}/${f.buildId}/${name}`;
      f.objects.set(stale, Uint8Array.of(0xff, 0x00, 0xfe));
      f.shardSha.set(stale, 'f'.repeat(64));
    }
    const bucket = estimateBucket(f);
    const read = (weather: string, storage = bucket) => fetchApi(f.app, `/v1/models/${model}/runs/${f.buildId}/route-estimate?lat=9&lon=0`,
      workerEnv(storage, { AV_RESPONSE_CACHE: 'off', AV_ROUTE_WEATHER: weather }));
    const baseline = await read('off');
    expect(baseline.status).toBe(200);
    const expected = await baseline.text();
    expect(await (await read(model)).text()).toBe(expected);
    await publishRoutes(f);
    const before = await read(model);
    expect(before.headers.get('server-timing')).not.toContain('route-weather');
    expect(await before.text()).toBe(expected);
    vi.setSystemTime(NOW + 61_000);
    const fast = await read(model);
    expect(await fast.text()).toBe(expected);
    expect(fast.headers.get('server-timing')).toContain('route-weather');
    expect(Number(fast.headers.get('x-av-r2-reads'))).toBeLessThan(Number(baseline.headers.get('x-av-r2-reads')) / 2);
    expect(inFlightAllocationBytes()).toBe(0);
    const release = reserveOptionalAllocation(8 * 1024 * 1024)!;
    try {
      const fallback = await read(model);
      expect(fallback.headers.get('server-timing')).not.toContain('route-weather');
      expect(await fallback.text()).toBe(expected);
    } finally { release(); }

    // The first missing range must not mask a concurrent publication error.
    let ranges = 0;
    const mixed = await read(model, { ...bucket, async get(key, options) {
      if (!key.startsWith(prefix + '/') || !options?.range) return bucket.get(key, options);
      if (++ranges === 1) return null;
      await new Promise(resolve => setTimeout(resolve, 5));
      return { ...(await bucket.get(key, options))!, customMetadata: { sha256: 'wrong' } };
    } });
    expect(ranges).toBeGreaterThan(1);
    expect(mixed.status).toBe(503);
    expect(await mixed.json()).toMatchObject({ title: 'publication-invalid' });

    for (const name of ['0.bin', 'index.bin']) {
      const key = `${prefix}/${name}`, original = f.objects.get(key)!;
      const bad = new Uint8Array(original);
      bad[0] = bad[0]! ^ 1;
      f.objects.set(key, bad);
      const invalid = await read(model, estimateBucket(f));
      expect(invalid.status).toBe(503);
      expect(invalid.headers.get('cache-control')).toContain('no-store');
      expect(await invalid.json()).toMatchObject({ title: 'publication-invalid' });
      f.objects.delete(key);
      const pruning = estimateBucket(f);
      const pruned = await read(model, pruning);
      expect(pruned.headers.get('server-timing')).not.toContain('route-weather');
      expect(await pruned.text()).toBe(expected);
      f.objects.set(key, original);
      expect((await read(model, pruning)).headers.get('server-timing')).not.toContain('route-weather');
      expect(inFlightAllocationBytes()).toBe(0);
    }

    // A build with a v4 copy reads it, not v3 (#1987): a corrupt v4 index fails rather than falling back.
    const v4Index = routeWeatherKey(routeWeatherPrefix(model, f.buildId, 'v4')), junk = Uint8Array.of(1, 2, 3);
    f.objects.set(v4Index, junk);
    f.shardSha.set(v4Index, sha(junk));
    const v4First = await read(model, estimateBucket(f));
    expect(v4First.status).toBe(503);
    expect(await v4First.json()).toMatchObject({ title: 'publication-invalid' });
    expect(inFlightAllocationBytes()).toBe(0);
    // A valid v4 index is decoded as v4: these v3 cells then fail its checks, so the version reaches the cells.
    const v4Prefix = routeWeatherPrefix(model, f.buildId, 'v4');
    for (const [key, bytes] of [...f.objects]) if (key.startsWith(prefix + '/')) {
      const copy = bytes.slice(), at = key.endsWith('/index.bin') ? Buffer.from(copy).indexOf('route-weather/v3') : -1;
      if (at >= 0) copy.set(new TextEncoder().encode('route-weather/v4'), at);
      f.objects.set(v4Prefix + key.slice(prefix.length), copy);
      f.shardSha.set(v4Prefix + key.slice(prefix.length), at >= 0 ? sha(copy) : f.shardSha.get(key)!);
    }
    const asV4 = await read(model, estimateBucket(f));
    expect(asV4.status).toBe(503);
    expect(inFlightAllocationBytes()).toBe(0);
    for (const key of [...f.objects.keys()]) if (key.startsWith(v4Prefix + '/')) f.objects.delete(key);
    const v3Again = await read(model, estimateBucket(f));
    expect(v3Again.headers.get('server-timing')).toContain('route-weather');
    expect(await v3Again.text()).toBe(expected);
  });

  it('shares verified hours, matches the original ordered tasks and falls back on a pruned copy', async () => {
    const { f } = makeFixtureWithMapData();
    const storePath = '../../../tests/memory-storage.js', seriesPath = '../../batch/src/wind-series.js';
    type Store = { set(key: string, value: Uint8Array): void; objects: Map<string, { bytes: Uint8Array }> };
    const { MemoryStorage } = await import(storePath) as { MemoryStorage: new () => Store };
    const { writeWindSeries } = await import(seriesPath) as { writeWindSeries(store: Store, model: string): Promise<{ status: string }> };
    const store = new MemoryStorage();
    for (const [key, bytes] of f.objects) store.set(key, bytes);
    expect(await writeWindSeries(store, f.manifest.model)).toMatchObject({ status: 'written' });
    const read = (series: string) => fetchApi(f.app, `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=0`,
      workerEnv(estimateBucket(f), { AV_RESPONSE_CACHE: 'off', AV_ROUTE_SERIES: series }));
    const baseline = await read('off');
    expect(baseline.status).toBe(200);
    const task = await baseline.text();
    const absent = await read(f.manifest.model);
    expect(await absent.text()).toBe(task);
    for (const [key, { bytes }] of store.objects) if (key.startsWith('series/')) {
      f.objects.set(key, bytes);
      f.shardSha.set(key, sha(bytes));
    }
    const fast = await read(f.manifest.model);
    expect(await fast.text()).toBe(task);
    expect(fast.headers.get('server-timing')).toContain('series');
    expect(Number(fast.headers.get('x-av-r2-reads'))).toBeLessThan(Number(baseline.headers.get('x-av-r2-reads')) / 2);
    const key = [...f.objects.keys()].find(k => k.startsWith('series/') && k.includes('/lift-2/') && k.endsWith('.bin'))!;
    const changed = f.objects.get(key)!.slice();
    changed.fill(0);
    f.objects.set(key, changed);
    const invalid = await read(f.manifest.model);
    expect(invalid.status).toBe(503);
    expect(await invalid.json()).toMatchObject({ title: 'publication-invalid' });
    f.objects.delete(key);
    const pruned = await read(f.manifest.model);
    expect(await pruned.text()).toBe(task);
  });

  it('surfaces empty or malformed series indexes as 503 on eligible /route-estimate without negative caching, matching compact route-weather control', async () => {
    const { f } = makeFixtureWithMapData();
    const model = f.manifest.model, path = `/v1/models/${model}/runs/${f.buildId}/route-estimate?lat=9&lon=0`;
    const seriesIndexKey = `${seriesPrefix(model, f.buildId)}/index.json`;
    const compactIndexKey = routeWeatherKey(routeWeatherPrefix(model, f.buildId));

    const storePath = '../../../tests/memory-storage.js', seriesPath = '../../batch/src/wind-series.js';
    type CopyStore = { set(key: string, value: Uint8Array): void; objects: Map<string, { bytes: Uint8Array }> };
    const { MemoryStorage } = await import(storePath) as { MemoryStorage: new () => CopyStore };
    const { writeWindSeries } = await import(seriesPath) as { writeWindSeries(store: CopyStore, model: string): Promise<{ status: string }> };
    const store = new MemoryStorage();
    for (const [key, bytes] of f.objects) store.set(key, bytes);
    expect(await writeWindSeries(store, model)).toMatchObject({ status: 'written' });
    for (const [key, { bytes }] of store.objects) if (key.startsWith('series/')) {
      f.objects.set(key, bytes);
      f.shardSha.set(key, sha(bytes));
    }
    const validSeriesIndex = f.objects.get(seriesIndexKey)!;

    const baselineRes = await fetchApi(f.app, path, workerEnv(estimateBucket(f), { AV_RESPONSE_CACHE: 'off', AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' }));
    expect(baselineRes.status).toBe(200);
    const baseline = await baselineRes.text();

    const makeSeriesEnv = (opts: { failIndex?: () => boolean; blockIndex?: () => Promise<void> } = {}) => {
      const base = estimateBucket(f);
      let indexReads = 0;
      const bucket = {
        ...base,
        async get(key: string, options?: { range?: Range }) {
          if (key === seriesIndexKey) {
            indexReads++;
            if (opts.failIndex?.()) throw new Error('r2 transient series index error');
            if (opts.blockIndex) await opts.blockIndex();
          }
          return base.get(key, options);
        }
      };
      const env = workerEnv(bucket, { AV_RESPONSE_CACHE: 'off', AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: model });
      return {
        env,
        reads: () => indexReads,
        call: (init?: RequestInit) => fetchApi(f.app, path, env, init ? { init } : undefined)
      };
    };

    // 1. Present zero-byte series index -> 503 publication-invalid (never masked as fallback, never negatively cached).
    {
      const api = makeSeriesEnv();
      f.objects.set(seriesIndexKey, new Uint8Array(0));
      for (const attempt of [1, 2]) {
        const res = await api.call();
        expect(res.status, `empty attempt ${attempt}`).toBe(503);
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(res.headers.get('retry-after')).toBeNull();
        expect(await res.json()).toMatchObject({ title: 'publication-invalid' });
        expect(api.reads()).toBe(attempt);
      }
      f.objects.set(seriesIndexKey, validSeriesIndex);
      const recovered = await api.call();
      expect(recovered.status).toBe(200);
      expect(recovered.headers.get('server-timing')).toContain('series');
      expect(await recovered.text()).toBe(baseline);
      expect(api.reads()).toBe(3);
    }

    // 2. Malformed nonempty series index -> 503 publication-invalid, immediate recovery on valid replacement.
    {
      const api = makeSeriesEnv();
      for (const [i, bad] of ([new TextEncoder().encode('{'), encJson({ version: 1 })] as const).entries()) {
        f.objects.set(seriesIndexKey, bad);
        const res = await api.call();
        expect(res.status).toBe(503);
        expect(res.headers.get('cache-control')).toBe('no-store');
        expect(await res.json()).toMatchObject({ title: 'publication-invalid' });
        expect(api.reads()).toBe(i + 1);
      }
      f.objects.set(seriesIndexKey, validSeriesIndex);
      const recovered = await api.call();
      expect(recovered.status).toBe(200);
      expect(recovered.headers.get('server-timing')).toContain('series');
      expect(await recovered.text()).toBe(baseline);
      expect(api.reads()).toBe(3);
    }

    // 3. Transient storage error on series index -> retryable 503 publication-unavailable, not masked or negatively cached.
    {
      let failing = true;
      const api = makeSeriesEnv({ failIndex: () => failing });
      const failed = await api.call();
      expect(failed.status).toBe(503);
      expect(failed.headers.get('cache-control')).toBe('no-store');
      expect(failed.headers.get('retry-after')).toBe('1');
      expect(await failed.json()).toMatchObject({ title: 'publication-unavailable' });
      expect(api.reads()).toBe(1);
      failing = false;
      const recovered = await api.call();
      expect(recovered.status).toBe(200);
      expect(recovered.headers.get('server-timing')).toContain('series');
      expect(await recovered.text()).toBe(baseline);
      expect(api.reads()).toBe(2);
    }

    // 4. Aborted /route-estimate while series index is in flight -> 499 immediately, does not negatively cache absence.
    {
      const blocked = gate();
      let block = true;
      const api = makeSeriesEnv({
        blockIndex: async () => {
          if (!block) return;
          block = false;
          blocked.open();
          await blocked.released;
        }
      });
      const ctrl = new AbortController(), ctx = waitContext();
      const pending = f.app.fetch(apiRequest(path, { signal: ctrl.signal }), api.env, ctx.ctx as never);
      await blocked.opened;
      ctrl.abort(new Error('client-aborted'));
      const aborted = await pending;
      expect(aborted.status).toBe(499);
      expect(aborted.headers.get('cache-control')).toBe('no-store');
      blocked.release();
      await ctx.settle();
      const ok = await api.call();
      expect(ok.status).toBe(200);
      expect(ok.headers.get('server-timing')).toContain('series');
      expect(await ok.text()).toBe(baseline);
    }

    // 5. Actual missing series index (object === null) -> clean fallback, bounded negative cache for ABSENT_MS, then recovery.
    {
      const api = makeSeriesEnv();
      f.objects.delete(seriesIndexKey);
      const miss = await api.call();
      expect(miss.status).toBe(200);
      expect(miss.headers.get('server-timing')).not.toContain('series');
      expect(await miss.text()).toBe(baseline);
      expect(api.reads()).toBe(1);

      f.objects.set(seriesIndexKey, validSeriesIndex);
      vi.setSystemTime(NOW + ABSENT_MS - 1_000);
      const cachedAbsent = await api.call();
      expect(cachedAbsent.status).toBe(200);
      expect(cachedAbsent.headers.get('server-timing')).not.toContain('series');
      expect(await cachedAbsent.text()).toBe(baseline);
      expect(api.reads()).toBe(1);

      vi.setSystemTime(NOW + ABSENT_MS + 1);
      const recovered = await api.call();
      expect(recovered.status).toBe(200);
      expect(recovered.headers.get('server-timing')).toContain('series');
      expect(await recovered.text()).toBe(baseline);
      expect(api.reads()).toBe(2);
    }

    // 6. Control: compact route-weather directory (`xc-weather.ts`) has the same semantics for zero-byte, malformed, and absent.
    vi.setSystemTime(NOW);
    await publishRoutes(f);
    const validCompactIndex = f.objects.get(compactIndexKey)!, validCompactSha = f.shardSha.get(compactIndexKey)!;
    const makeCompactEnv = () => {
      const base = estimateBucket(f);
      let indexReads = 0;
      const bucket = {
        ...base,
        async get(key: string, options?: { range?: Range }) {
          if (key === compactIndexKey) indexReads++;
          return base.get(key, options);
        }
      };
      const env = workerEnv(bucket, { AV_RESPONSE_CACHE: 'off', AV_ROUTE_WEATHER: model, AV_ROUTE_SERIES: 'off' });
      return { reads: () => indexReads, call: () => fetchApi(f.app, path, env) };
    };

    {
      const api = makeCompactEnv();
      // Present zero-byte compact directory (even with matching sha256 metadata) -> 503 publication-invalid, not negatively cached.
      const empty = new Uint8Array(0);
      f.objects.set(compactIndexKey, empty);
      f.shardSha.set(compactIndexKey, sha(empty));
      const emptyRes = await api.call();
      expect(emptyRes.status).toBe(503);
      expect(emptyRes.headers.get('cache-control')).toBe('no-store');
      expect(await emptyRes.json()).toMatchObject({ title: 'publication-invalid' });
      expect(api.reads()).toBe(1);

      // Malformed nonempty compact directory (with matching sha256 metadata) -> 503 publication-invalid, not cached.
      const malformed = new Uint8Array([1, 2, 3, 4]);
      f.objects.set(compactIndexKey, malformed);
      f.shardSha.set(compactIndexKey, sha(malformed));
      const badRes = await api.call();
      expect(badRes.status).toBe(503);
      expect(badRes.headers.get('cache-control')).toBe('no-store');
      expect(await badRes.json()).toMatchObject({ title: 'publication-invalid' });
      expect(api.reads()).toBe(2);

      // Immediate recovery without restarting isolate or advancing time.
      f.objects.set(compactIndexKey, validCompactIndex);
      f.shardSha.set(compactIndexKey, validCompactSha);
      const ok = await api.call();
      expect(ok.status).toBe(200);
      expect(ok.headers.get('server-timing')).toContain('route-weather');
      expect(await ok.text()).toBe(baseline);
      expect(api.reads()).toBe(3);
    }

    {
      const api = makeCompactEnv();
      f.objects.delete(compactIndexKey);
      const miss = await api.call();
      expect(miss.status).toBe(200);
      expect(miss.headers.get('server-timing')).not.toContain('route-weather');
      expect(await miss.text()).toBe(baseline);
      expect(api.reads()).toBe(1);

      f.objects.set(compactIndexKey, validCompactIndex);
      f.shardSha.set(compactIndexKey, validCompactSha);
      vi.setSystemTime(NOW + ABSENT_MS - 1_000);
      const cachedAbsent = await api.call();
      expect(cachedAbsent.status).toBe(200);
      expect(cachedAbsent.headers.get('server-timing')).not.toContain('route-weather');
      expect(api.reads()).toBe(1);

      vi.setSystemTime(NOW + ABSENT_MS + 1);
      const recovered = await api.call();
      expect(recovered.status).toBe(200);
      expect(recovered.headers.get('server-timing')).toContain('route-weather');
      expect(await recovered.text()).toBe(baseline);
      expect(api.reads()).toBe(2);
    }

    expect(inFlightAllocationBytes()).toBe(0);
  });

  it('limits the estimate to usable departure frames and rejects out-of-domain coordinates before reading weather', async () => {
    const { f } = makeFixtureWithMapData({ model: { frameHours: [4, 8, 10, 12, 14, 16, 18], mapFrameCount: 7 } });
    const check = async (hhmm: string, lat = 9) => {
      const bucket = estimateBucket(f), frames = new Set<string>();
      const env = workerEnv({ ...bucket, async get(key: string, options?: { range?: Range }) {
        const match = /map-data\/(h\d+)/.exec(key);
        if (match) frames.add(match[1]!);
        return bucket.get(key, options);
      } }, { AV_RESPONSE_CACHE: 'off', AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' });
      const res = await fetchApi(f.app, `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=${lat}&lon=0&time=2026-11-01T${hhmm}:00Z`, env);
      expect(res.status).toBe(lat === 85 ? 404 : 200);
      if (lat === 85) expect(await res.json()).toMatchObject({ title: 'outside-domain' });
      else await res.arrayBuffer();
      return [...frames].sort();
    };
    expect(await check('14:00')).toEqual(['h014', 'h016', 'h018']);
    expect(await check('13:30')).toEqual(['h012', 'h014', 'h016', 'h018']);
    expect(await check('04:00')).toEqual(['h008', 'h010', 'h012', 'h014', 'h016', 'h018']);
    expect(await check('14:00', 85)).toEqual([]);
  });

  it('keys a start time by the first frame it loads and the first it may start from', async () => {
    const { f } = makeFixtureWithMapData({ model: { frameHours: [8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18], mapFrameCount: 11 } });
    const memCache = new MemoryCache();
    vi.stubGlobal('caches', { default: memCache });
    try {
      const env = workerEnv(estimateBucket(f), { NUMERIC_RATE_LIMITER: limiter(), SAMPLE_RATE_LIMITER: limiter() });
      const puts = async (time: string) => {
        const res = await fetchApi(f.app, `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=0&time=${time}`, env);
        expect(res.status).toBe(200);
        await res.arrayBuffer();
        return memCache.puts;
      };
      expect(await puts('2026-11-01T10:01:00Z')).toBe(1);
      expect(await puts('2026-11-01T10:59:00Z')).toBe(1);
      expect(await puts('2026-11-01T11:00:00Z')).toBe(2);
      expect(await puts('2026-11-01T11:01:00Z')).toBe(3);
      expect(await puts('2026-11-01')).toBe(4);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('joins ICON-CH1 field rows within the 1 MiB page budget', () => {
    // An 11 by 8 tile window with six skipped tiles per row. Four full-resolution fields over 18 frames.
    const rows = Array.from({ length: 8 }, (_, y) => ({ start: y * 17, count: 11 }));
    const batches = batchPageSpans(rows, FIELD_CHUNK_BYTES);
    expect(batches).toHaveLength(2);
    expect(batches.flat()).toEqual(rows);
    const full = (batches.length + 1) * 4;
    // Two coarser fields, lift and two wind levels including each index. Plus descriptors, terrain and 16 airspace tiles.
    const reads = 18 * (full + 2 * 5 + 1) + 1 + (batches.length + 1) + 17;
    expect(reads).toBeLessThan(500);
  });

  it('checks cancellation before solving', () => {
    const checkpoint = () => { throw new Error('deadline'); };
    expect(() => suggestXcRoutes({} as XcLattice, { lat: 9, lon: 0 }, { checkpoint })).toThrow('deadline');
  });

  it('serves camera-invariant GET /route-estimate with valid turnpoints and parameter validation', async () => {
    const { f } = makeFixtureWithMapData();
    const bucket = estimateBucket(f);
    const env = workerEnv(bucket, { NUMERIC_RATE_LIMITER: limiter(), SAMPLE_RATE_LIMITER: limiter() });
    const pinned = { manifest: f.manifest, publication: f.manifest, expiresAtMs: Date.parse(f.manifest.expiresAt) } as unknown as PinnedBuild;

    const est = await fetchRouteEstimate({
      baseUrl: 'https://api.test',
      now: () => Date.now(),
      fetchImpl: (input, init) => {
        const u = new URL(String(input));
        return fetchApi(f.app, `${u.pathname}${u.search}`, env, { init });
      }
    }, pinned, { lat: 9, lon: 0, polar: 'hang-glider', name: 'Test Launch' });

    expect(est.model).toBe(f.manifest.model);
    expect(est.buildId).toBe(f.buildId);
    expect(est.polar).toBe('hang-glider');
    expect(est.origin.name).toBe('Test Launch');
    expect(est.routes.length).toBeGreaterThan(0);
    expect(est.summary.maxOpenKm).toBeGreaterThan(15);
    // Point route-estimate responses never opt into edge front caching
    const rawEst = await fetchApi(f.app, `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=0&polar=hang-glider`, env);
    expect(rawEst.status).toBe(200);
    expect(rawEst.headers.get('cloudflare-cdn-cache-control')).toBe('no-store');

    // Out-of-horizon ISO date is rejected with 400
    const outOfHorizon = await fetchApi(
      f.app,
      `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=0&time=2028-02-01T12:00:00.000Z`,
      env
    );
    expect(outOfHorizon.status).toBe(400);

    const bad = await fetchApi(f.app, `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=999&lon=0`, env);
    expect(bad.status).toBe(400);

    // Empty `?time=` and V8 parenthesized-comment timestamps are rejected with 400
    expect((await fetchApi(f.app, `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=0&time=`, env)).status).toBe(400);
    expect((await fetchApi(f.app, `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=0&time=2026-03-30T12:00:00Z%20(buster)`, env)).status).toBe(400);

    // Antimeridian `lon=180` and `lon=-180` select the identical local solar day
    const antiPos = await fetchApi(f.app, `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=180`, env);
    const antiNeg = await fetchApi(f.app, `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=-180`, env);
    expect(antiPos.status).toBe(200);
    expect(antiNeg.status).toBe(200);
    expect((await antiPos.json() as { localSolarDate: string }).localSolarDate)
      .toBe((await antiNeg.json() as { localSolarDate: string }).localSolarDate);

    // Cache API canonicalization coalesces `?name=` and `?polar=pg-sport&speed=...` vs `?speed=39` without extra R2 reads
    let r2Gets = 0;
    const countingBucket = {
      get: async (key: string, opts?: { range?: Range }) => {
        r2Gets++;
        return bucket.get(key, opts);
      },
      head: bucket.head
    };
    const memCache = new MemoryCache();
    vi.stubGlobal('caches', { default: memCache });
    try {
      const cachedEnv = workerEnv(countingBucket, { NUMERIC_RATE_LIMITER: limiter(), SAMPLE_RATE_LIMITER: limiter() });
      const c1 = await fetchApi(f.app, `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=0&polar=pg-sport&speed=20&name=LaunchOne`, cachedEnv);
      expect(c1.status).toBe(200);
      const named = routeEstimateResponseSchema.parse(await c1.json());
      expect(named.origin.name).toBe('LaunchOne');
      expect([...named.routes, ...named.alternatives!].every(r => r.turnpoints[0]!.name === 'LaunchOne')).toBe(true);
      expect(memCache.puts).toBe(1);
      const [v25Key] = memCache.entries.keys();
      expect(v25Key).toBeDefined();
      expect(new URL(v25Key!).searchParams.get('__representation')).toMatch(/^route-estimate-v25-none:map-v1:/);
      expect([...memCache.internal.keys()].some(url => decodeURIComponent(url).includes('/wind:'))).toBe(false);
      const readsAfterFirst = r2Gets;
      const c2 = await fetchApi(f.app, `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=0&speed=39&name=LaunchTwo`, cachedEnv);
      expect(c2.status).toBe(200);
      expect((await c2.json() as { origin: { name?: string } }).origin.name).toBe('LaunchTwo');
      expect(r2Gets).toBe(readsAfterFirst);

      // A stale pre-bump route-estimate-v24 Cache API entry never satisfies v25 requests.
      const v25Entry = memCache.entries.get(v25Key!)!;
      memCache.entries.clear();
      memCache.entries.set(v25Key!.replace('route-estimate-v25-', 'route-estimate-v24-'), {
        ...v25Entry,
        bytes: encJson({ poisoned: true })
      });
      const c3 = await fetchApi(f.app, `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=0`, cachedEnv);
      expect(c3.status).toBe(200);
      expect(c3.headers.get('x-av-response-cache')).toBe('miss');
      expect(await c3.json()).not.toHaveProperty('poisoned');
      expect(memCache.puts).toBe(2);
      expect(memCache.entries.has(v25Key!)).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('rejects partial-range corruption during archive XC publication', async () => {
    // Use a 128x64 native grid so `fieldStrides` has `[1, 2]` (3 chunks total), forcing `buildXcFile` to read
    // partial 2-chunk `stride = 1` slices (`whole === false`) and genuinely execute `.idx` chunk SHA-256 verification.
    const multi = makeFixtureWithMapData({ nativeWidth: 128, nativeHeight: 64 });
    const gustKey = [...multi.f.objects.keys()].find(k => k.endsWith('/field-wind-gust-10m-0.bin'))!;
    let partialGustReads = 0;
    const partialOnlyStore: Store = {
      get: async (key, range) => {
        const b = multi.f.objects.get(key);
        if (!b) return null;
        if (key === gustKey) {
          if (!range || (range.offset === 0 && range.length === b.byteLength)) {
            throw new Error('expected partial range read on multi-level gust shard');
          }
          partialGustReads++;
        }
        return { bytes: range ? b.subarray(range.offset, range.offset + range.length) : b, etag: sha(b) };
      },
      head: async key => multi.f.objects.has(key) ? { size: multi.f.objects.get(key)!.length, etag: sha(multi.f.objects.get(key)!) } : null
    };
    const untampered = await buildXcFile(partialOnlyStore, multi.f.manifest, multi.mapDataRef);
    expect(untampered.tiles).toBeGreaterThanOrEqual(1);
    expect(partialGustReads).toBeGreaterThan(0);

    const tampered = multi.f.objects.get(gustKey)!.slice();
    tampered[0] ^= 0xff;
    multi.f.objects.set(gustKey, tampered);
    await expect(buildXcFile(partialOnlyStore, multi.f.manifest, multi.mapDataRef)).rejects.toThrow(/Map-data chunk digest mismatch/);
  });

  it('requires complete configured airspace and rechecks restrictions on a release change', async () => {
    const { f } = makeFixtureWithMapData();
    const storage = estimateBucket(f);
    let active = 0, peak = 0, air = 0, peakAir = 0;
    async function overlap(tile = false) {
      peak = Math.max(peak, ++active);
      if (tile) peakAir = Math.max(peakAir, ++air);
      await new Promise(resolve => setTimeout(resolve, 1));
      if (tile) air--;
      active--;
    }
    const bucket = { ...storage, async get(...args: Parameters<typeof storage.get>) {
      await overlap();
      return storage.get(...args);
    } };
    const pushV = (out: number[], v: number) => { let n = v >>> 0; while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n >>>= 7; } out.push(n); };
    const wrapMsg = (tag: number, body: readonly number[]) => { const o: number[] = []; pushV(o, tag); pushV(o, body.length); o.push(...body); return o; };
    const encS = (s: string) => [...new TextEncoder().encode(s)];
    const zz = (n: number) => ((n << 1) ^ (n >> 31)) >>> 0;
    const ctrTiles = airspaceTilesAround(9, 0, 40_000);
    const makeCtrPbf = (tx: number, ty: number) => {
      const pt = (lat: number, lon: number) => {
        const sin = Math.sin((lat * Math.PI) / 180);
        return [
          Math.round((((lon + 180) / 360) * 128 - tx) * 8192),
          Math.round(((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 128 - ty) * 8192)
        ] as const;
      };
      const [x0, y0] = pt(9.25, -0.25), [x1, y1] = pt(8.75, 0.25);
      const geom: number[] = [];
      pushV(geom, 9); pushV(geom, zz(x0)); pushV(geom, zz(y0));
      pushV(geom, 26); pushV(geom, zz(x1 - x0)); pushV(geom, 0); pushV(geom, 0); pushV(geom, zz(y1 - y0)); pushV(geom, zz(x0 - x1)); pushV(geom, 0);
      pushV(geom, 15);
      const feat = [...wrapMsg(18, [0, 0, 1, 1, 2, 2, 3, 3, 4, 4]), 24, 3, ...wrapMsg(34, geom)];
      const layer = [
        120, 2, ...wrapMsg(10, encS('area')), 40, 128, 64,
        ...['k', 'c', 'n', 'f', 't'].flatMap(k => wrapMsg(26, encS(k))),
        ...['ctl', 'C', 'TEST AIRPORT CTR', '0 ft GND', '7500 ft MSL'].flatMap(v => wrapMsg(34, wrapMsg(10, encS(v)))),
        ...wrapMsg(18, feat)
      ];
      return Uint8Array.from(wrapMsg(26, layer));
    };
    const origFetch = globalThis.fetch;
    const cache = new MemoryCache();
    vi.stubGlobal('caches', { default: cache });
    let fault = '';
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (u === 'https://next.test/tiles.json') return new Response(JSON.stringify([1]));
      if (u === 'https://airspace.test/tiles.json') {
        if (fault === 'index') return new Response(null, { status: 503 });
        if (fault === 'keys') return new Response('[3,null]');
        return new Response(JSON.stringify(ctrTiles.map(t => t.key)), { headers: { 'content-encoding': 'br', 'content-length': '1' } });
      }
      const m = /^https:\/\/airspace\.test\/7\/(\d+)\/(\d+)\.pbf$/.exec(u);
      if (m) {
        await overlap(true);
        if (fault === 'tile') return new Response(null, { status: 404 });
        const bytes = makeCtrPbf(Number(m[1]), Number(m[2]));
        if (fault === 'truncated') return new Response(bytes.slice(0, -1));
        if (fault === 'empty') return new Response('');
        const size = fault === 'short' ? bytes.length + 1 : fault === 'over' ? bytes.length - 1 : fault === 'limit' ? 524289 : bytes.length;
        return new Response(bytes, { headers: { 'content-length': String(size) } });
      }
      return origFetch(input, init);
    });
    try {
      const airEnv = workerEnv(bucket, {
        NUMERIC_RATE_LIMITER: limiter(), SAMPLE_RATE_LIMITER: limiter(), AV_AIRSPACE_URL: 'https://airspace.test'
      });
      const path = `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=0`;
      const inside = () => fetchApi(f.app, path, airEnv);
      const included = (env = airEnv) => fetchApi(f.app, path + '&controlled=include', env);
      expect((await fetchApi(f.app, path + '&controlled=ignore', airEnv)).status).toBe(400);
      expect((await included({ ...airEnv, AV_AIRSPACE_URL: ' ' })).status).toBe(503);
      for (fault of ['index', 'keys', 'tile', 'truncated', 'empty', 'short', 'over', 'limit']) {
        const failed = await inside();
        expect(failed.status, fault).toBe(503);
        expect(failed.headers.get('cache-control')).toContain('no-store');
        expect(await failed.json()).toMatchObject({ title: 'airspace-unavailable' });
      }
      fault = 'tile';
      expect((await included()).status).toBe(503);
      fault = '';
      // Cold airspace must fit beside two large weather windows.
      const release = reserveAllocation(30 * 1024 * 1024);
      const insideCtr = await inside().finally(release);
      expect(insideCtr.headers.get('x-av-response-cache')).toBe('miss');
      expect(insideCtr.headers.get('cache-control')).toBe('no-store');
      expect(insideCtr.status).toBe(200);
      expect(peakAir).toBe(2);
      expect(peak).toBeLessThanOrEqual(8);
      const insideBody = await insideCtr.json() as { routes: unknown[]; summary: { unflyableReason: string | null } };
      expect(insideBody.routes).toHaveLength(0);
      expect(insideBody.summary.unflyableReason).toBe('hazard');
      expect(insideBody).not.toHaveProperty('controlled');
      const optIn = await included();
      expect(optIn.headers.get('x-av-response-cache')).toBe('miss');
      const optInBody = await optIn.json() as RouteEstimateResponse;
      expect(optInBody.controlled).toBe('include');
      expect(optInBody.routes.length).toBeGreaterThan(0);
      expect((await included()).headers.get('x-av-response-cache')).toBe('hit');
      const repeat = await inside();
      expect(repeat.headers.get('x-av-response-cache')).toBe('hit');
      expect(await repeat.json()).toEqual(insideBody);

      const next = await fetchApi(f.app, path, { ...airEnv, AV_AIRSPACE_URL: 'https://next.test' });
      expect(next.headers.get('x-av-response-cache')).toBe('miss');
      expect((await next.json() as { routes: unknown[] }).routes.length).toBeGreaterThan(0);

      const outsideCtr = await fetchApi(f.app, `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=11.25`, airEnv);
      expect(outsideCtr.status).toBe(200);
      const outsideBody = await outsideCtr.json() as { routes: unknown[] };
      expect(outsideBody.routes.length).toBeGreaterThan(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('never caches airspace-blind responses on 404/500/corrupt fetches and hashes full normalized AV_AIRSPACE_URL into cache keys', async () => {
    const { f } = makeFixtureWithMapData();
    const bucket = estimateBucket(f);
    const pushV = (out: number[], v: number) => { let n = v >>> 0; while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n >>>= 7; } out.push(n); };
    const wrapMsg = (tag: number, body: readonly number[]) => { const o: number[] = []; pushV(o, tag); pushV(o, body.length); o.push(...body); return o; };
    const encS = (s: string) => [...new TextEncoder().encode(s)];
    const zz = (n: number) => ((n << 1) ^ (n >> 31)) >>> 0;
    const prohTiles = airspaceTilesAround(9, 0, 40_000);
    const makeProhibitedPbf = (tx: number, ty: number) => {
      const pt = (lat: number, lon: number) => {
        const sin = Math.sin((lat * Math.PI) / 180);
        return [
          Math.round((((lon + 180) / 360) * 128 - tx) * 8192),
          Math.round(((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 128 - ty) * 8192)
        ] as const;
      };
      const [x0, y0] = pt(9.25, -0.25), [x1, y1] = pt(8.75, 0.25);
      const geom: number[] = [];
      pushV(geom, 9); pushV(geom, zz(x0)); pushV(geom, zz(y0));
      pushV(geom, 26); pushV(geom, zz(x1 - x0)); pushV(geom, 0); pushV(geom, 0); pushV(geom, zz(y1 - y0)); pushV(geom, zz(x0 - x1)); pushV(geom, 0);
      pushV(geom, 15);
      const feat = [...wrapMsg(18, [0, 0, 1, 1, 2, 2, 3, 3, 4, 4]), 24, 3, ...wrapMsg(34, geom)];
      const layer = [
        120, 2, ...wrapMsg(10, encS('area')), 40, 128, 64,
        ...['k', 'c', 'n', 'f', 't'].flatMap(k => wrapMsg(26, encS(k))),
        ...['nogo', 'P', 'TEST PROHIBITED ZONE', '0 ft GND', 'UNL'].flatMap(v => wrapMsg(34, wrapMsg(10, encS(v)))),
        ...wrapMsg(18, feat)
      ];
      return Uint8Array.from(wrapMsg(26, layer));
    };

    const origFetch = globalThis.fetch;
    const cache = new MemoryCache();
    vi.stubGlobal('caches', { default: cache });
    const modes = new Map<string, '404-index' | '500-tile' | 'corrupt-tile' | 'prohibited' | 'clear'>([
      ['https://origin-a.test/airspace/shared-tag', '404-index'],
      ['https://origin-b.test/airspace/shared-tag', '500-tile'],
      ['https://origin-a.test/staging/shared-tag', 'corrupt-tile'],
      ['https://origin-clear.test/airspace/shared-tag', 'clear']
    ]);
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      for (const [base, mode] of modes) {
        if (u === `${base}/tiles.json`) {
          if (mode === '404-index') return new Response(null, { status: 404 });
          if (mode === 'clear') return new Response(JSON.stringify([1]));
          return new Response(JSON.stringify(prohTiles.map(t => t.key)));
        }
        const m = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/7/(\\d+)/(\\d+)\\.pbf$`).exec(u);
        if (m) {
          if (mode === '500-tile') return new Response(null, { status: 500 });
          if (mode === 'corrupt-tile') return new Response(Uint8Array.of(0xff, 0xff, 0xff));
          return new Response(makeProhibitedPbf(Number(m[1]), Number(m[2])));
        }
      }
      return origFetch(input, init);
    });
    try {
      const path = `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=0`;
      const call = (airspaceUrl: string, query = '') => fetchApi(f.app, path + query, workerEnv(bucket, {
        NUMERIC_RATE_LIMITER: limiter(), SAMPLE_RATE_LIMITER: limiter(), AV_AIRSPACE_URL: airspaceUrl
      }));

      // Request 1 fails with 404 tiles.json, 500 tile, corrupt tile bytes, and slash-only URL: all must return uncached 503 and never poison Cache API.
      for (const base of [
        'https://origin-a.test/airspace/shared-tag',
        'https://origin-b.test/airspace/shared-tag',
        'https://origin-a.test/staging/shared-tag',
        '///'
      ]) {
        const failed = await call(base);
        expect(failed.status, base).toBe(503);
        expect(failed.headers.get('cache-control')).toBe('no-store');
        expect(failed.headers.get('retry-after')).toBe('1');
        expect(await failed.json()).toMatchObject({ title: 'airspace-unavailable' });
      }
      expect(cache.puts).toBe(0);

      // Request 2 after airspace recovers with a PROHIBITED polygon: must block the route (no stale cache entry).
      for (const base of [
        'https://origin-a.test/airspace/shared-tag',
        'https://origin-b.test/airspace/shared-tag',
        'https://origin-a.test/staging/shared-tag'
      ]) {
        modes.set(base, 'prohibited');
        const blocked = await call(base);
        expect(blocked.status, base).toBe(200);
        expect(blocked.headers.get('x-av-response-cache')).toBe('miss');
        const body = await blocked.json() as { routes: unknown[]; summary: { unflyableReason: string | null } };
        expect(body.routes).toHaveLength(0);
        expect(body.summary.unflyableReason).toBe('hazard');
      }
      expect(cache.puts).toBe(3);

      // Same final path segment (`shared-tag`) on a different origin without PROHIBITED airspace must NOT collide in Cache API.
      const clearRes = await call('https://origin-clear.test/airspace/shared-tag');
      expect(clearRes.status).toBe(200);
      expect(clearRes.headers.get('x-av-response-cache')).toBe('miss');
      expect((await clearRes.json() as { routes: unknown[] }).routes.length).toBeGreaterThan(0);
      expect(cache.puts).toBe(4);

      // Trailing slash and origin casing normalize to the same hashed cache representation.
      const normalizedHit = await call('HTTPS://ORIGIN-CLEAR.TEST/airspace/shared-tag/');
      expect(normalizedHit.status).toBe(200);
      expect(normalizedHit.headers.get('x-av-response-cache')).toBe('hit');
      expect(cache.puts).toBe(4);
      const included = await call('https://origin-a.test/airspace/shared-tag', '&controlled=include');
      expect(await included.json()).toMatchObject({ controlled: 'include', routes: [], summary: { unflyableReason: 'hazard' } });
      // Cache representation uses a hash rather than leaking raw URL or final segment only.
      for (const key of cache.internal.keys()) {
        expect(key).not.toContain('shared-tag');
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('expires isolate airspace caches after 1 h TTL and streams compressed tiles without full-limit reservations', async () => {
    const { f } = makeFixtureWithMapData();
    const bucket = estimateBucket(f);
    const pushV = (out: number[], v: number) => { let n = v >>> 0; while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n >>>= 7; } out.push(n); };
    const wrapMsg = (tag: number, body: readonly number[]) => { const o: number[] = []; pushV(o, tag); pushV(o, body.length); o.push(...body); return o; };
    const encS = (s: string) => [...new TextEncoder().encode(s)];
    const zz = (n: number) => ((n << 1) ^ (n >> 31)) >>> 0;
    const ctrTiles = airspaceTilesAround(9, 0, 40_000);
    const makeTilePbf = (tx: number, ty: number, blocked: boolean) => {
      const pt = (lat: number, lon: number) => {
        const sin = Math.sin((lat * Math.PI) / 180);
        return [
          Math.round((((lon + 180) / 360) * 128 - tx) * 8192),
          Math.round(((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * 128 - ty) * 8192)
        ] as const;
      };
      const [x0, y0] = pt(9.25, -0.25), [x1, y1] = pt(8.75, 0.25);
      const geom: number[] = [];
      pushV(geom, 9); pushV(geom, zz(x0)); pushV(geom, zz(y0));
      pushV(geom, 26); pushV(geom, zz(x1 - x0)); pushV(geom, 0); pushV(geom, 0); pushV(geom, zz(y1 - y0)); pushV(geom, zz(x0 - x1)); pushV(geom, 0);
      pushV(geom, 15);
      const feat = [...wrapMsg(18, [0, 0, 1, 1, 2, 2, 3, 3, 4, 4]), 24, 3, ...wrapMsg(34, geom)];
      const layer = [
        120, 2, ...wrapMsg(10, encS('area')), 40, 128, 64,
        ...['k', 'c', 'n', 'f', 't'].flatMap(k => wrapMsg(26, encS(k))),
        ...(blocked
          ? ['nogo', 'P', 'TTL PROHIBITED', '0 ft GND', 'UNL']
          : ['notice', 'G', 'TTL CLEAR', '0 ft GND', '100 ft MSL']).flatMap(v => wrapMsg(34, wrapMsg(10, encS(v)))),
        ...wrapMsg(18, feat)
      ];
      return Uint8Array.from(wrapMsg(26, layer));
    };

    const origFetch = globalThis.fetch;
    let indexFetches = 0, tileFetches = 0, blocked = false;
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      if (u === 'https://ttl-airspace.test/tiles.json') {
        indexFetches++;
        return new Response(JSON.stringify(ctrTiles.map(t => t.key)), { headers: { 'content-encoding': 'br' } });
      }
      const m = /^https:\/\/ttl-airspace\.test\/7\/(\d+)\/(\d+)\.pbf$/.exec(u);
      if (m) {
        tileFetches++;
        return new Response(makeTilePbf(Number(m[1]), Number(m[2]), blocked), { headers: { 'content-encoding': 'br' } });
      }
      return origFetch(input, init);
    });
    try {
      const env = workerEnv(bucket, {
        AV_RESPONSE_CACHE: 'off',
        AV_AIRSPACE_URL: 'https://ttl-airspace.test'
      });
      const path = `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=0`;

      // Hold 31.25 MiB (leaving 768 KiB): two concurrent compressed 512 KiB-limit tiles would fail if reserving 512 KiB upfront,
      // but growing from 16 KiB succeeds alongside lattice + weather reads.
      const release = reserveAllocation(31 * 1024 * 1024 + 256 * 1024);
      const first = await fetchApi(f.app, path, env).finally(release);
      expect(first.status).toBe(200);
      expect((await first.json() as { routes: unknown[] }).routes.length).toBeGreaterThan(0);
      expect(indexFetches).toBe(1);
      expect(tileFetches).toBe(ctrTiles.length);
      expect(inFlightAllocationBytes()).toBe(0);

      // Within 1 h TTL: isolate caches reuse tiles.json and decoded tiles without upstream fetches.
      blocked = true;
      vi.setSystemTime(NOW + 3_599_000);
      const warm = await fetchApi(f.app, path, env);
      expect(warm.status).toBe(200);
      expect((await warm.json() as { routes: unknown[] }).routes.length).toBeGreaterThan(0);
      expect(indexFetches).toBe(1);
      expect(tileFetches).toBe(ctrTiles.length);

      // Past 1 h TTL: isolate caches expire and pick up the updated PROHIBITED airspace.
      vi.setSystemTime(NOW + 3_600_000);
      const refreshed = await fetchApi(f.app, path, env);
      expect(refreshed.status).toBe(200);
      const refreshedBody = await refreshed.json() as { routes: unknown[]; summary: { unflyableReason: string | null } };
      expect(refreshedBody.routes).toHaveLength(0);
      expect(refreshedBody.summary.unflyableReason).toBe('hazard');
      expect(indexFetches).toBe(2);
      expect(tileFetches).toBe(ctrTiles.length * 2);
      // Decoded tiles count while a search holds them.
      const withAirspace = solver.heldBytes;
      expect((await fetchApi(f.app, path, { ...env, AV_AIRSPACE_URL: undefined })).status).toBe(200);
      expect(withAirspace - solver.heldBytes).toBeGreaterThan(1000);
      expect(inFlightAllocationBytes()).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('reuses a 5,450-key airspace index and 36 real-sized tiles without re-fetching, while preserving 1 h TTL and release isolation (#2052)', async () => {
    const grid = {
      kind: 'regular-latlon' as const, width: 32, height: 18, lon0: -180, lat0: 55, dx: 11.25, dy: -1, wrapLongitude: true, earthRadiusM: 6371229
    };
    const { f } = makeFixtureWithMapData({ model: { grid, bounds: [-180, 38, 180, 56] } });
    const bucket = estimateBucket(f);
    const pushV = (out: number[], v: number) => { let n = v >>> 0; while (n >= 0x80) { out.push((n & 0x7f) | 0x80); n >>>= 7; } out.push(n); };
    const wrapMsg = (tag: number, body: readonly number[]) => { const o: number[] = []; pushV(o, tag); pushV(o, body.length); o.push(...body); return o; };
    const encS = (s: string) => [...new TextEncoder().encode(s)];
    const zz = (n: number) => ((n << 1) ^ (n >> 31)) >>> 0;
    const makeSizedTilePbf = (targetBytes: number, blocked: boolean): Uint8Array => {
      // Build a valid MVT tile whose encoded size is at least `targetBytes` (24–84 kB) using multi-vertex rings.
      const ringVerts = 256;
      const geom: number[] = [];
      const cx = 4096, cy = 4096, r = 1200;
      let px = cx + r, py = cy;
      pushV(geom, 9); pushV(geom, zz(px)); pushV(geom, zz(py));
      pushV(geom, (ringVerts << 3) | 2);
      for (let i = 1; i <= ringVerts; i++) {
        const a = (i / ringVerts) * Math.PI * 2;
        const nx = Math.round(cx + Math.cos(a) * r), ny = Math.round(cy + Math.sin(a) * r);
        pushV(geom, zz(nx - px)); pushV(geom, zz(ny - py));
        px = nx; py = ny;
      }
      pushV(geom, 15);
      const feat = wrapMsg(18, [...wrapMsg(18, [0, 0, 1, 1, 2, 2, 3, 3, 4, 4]), 24, 3, ...wrapMsg(34, geom)]);
      const count = Math.max(1, Math.ceil(targetBytes / feat.length));
      const features: number[] = [];
      for (let i = 0; i < count; i++) features.push(...feat);
      const layer = [
        120, 2, ...wrapMsg(10, encS('area')), 40, 128, 64,
        ...['k', 'c', 'n', 'f', 't'].flatMap(k => wrapMsg(26, encS(k))),
        ...(blocked
          ? ['nogo', 'P', 'PROHIBITED ZONE', '0 ft GND', 'UNL']
          : ['notice', 'G', 'CLEAR ZONE', '0 ft GND', '100 ft MSL']).flatMap(v => wrapMsg(34, wrapMsg(10, encS(v)))),
        ...features
      ];
      return Uint8Array.from(wrapMsg(26, layer));
    };

    // 5,450 keys including every tile in the 450 km GFS window around the Alps (47° N, 8° E -> 36+ tiles).
    const windowTiles = airspaceTilesAround(47, 8, 450_000);
    const keySet = new Set<number>(windowTiles.map(t => t.key));
    for (let k = 0; keySet.size < 5450; k++) keySet.add(k);
    const indexJson = JSON.stringify([...keySet]);
    expect(keySet.size).toBe(5450);

    // Pre-build 7 real-sized tile variants spanning 24 kB to 84 kB.
    const sizes = [24_000, 34_000, 44_000, 54_000, 64_000, 74_000, 84_000];
    const clearPbfs = sizes.map(s => makeSizedTilePbf(s, false));
    const blockedPbfs = sizes.map(s => makeSizedTilePbf(s, true));
    for (let i = 0; i < sizes.length; i++) {
      expect(clearPbfs[i]!.byteLength).toBeGreaterThanOrEqual(24_000);
      expect(clearPbfs[i]!.byteLength).toBeLessThanOrEqual(90_000);
    }

    const origFetch = globalThis.fetch;
    const cache = new MemoryCache();
    vi.stubGlobal('caches', { default: cache });
    const fetches = new Map<string, { index: number; tiles: number }>();
    let blocked = false;
    let inFlight = 0, maxInFlight = 0;
    const record = (base: string) => {
      let c = fetches.get(base);
      if (!c) { c = { index: 0, tiles: 0 }; fetches.set(base, c); }
      return c;
    };
    vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
      const u = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      for (const base of ['https://real-airspace.test/rel-1', 'https://real-airspace.test/rel-2']) {
        if (u === `${base}/tiles.json`) {
          record(base).index++;
          return new Response(indexJson);
        }
        const m = new RegExp(`^${base.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}/7/(\\d+)/(\\d+)\\.pbf$`).exec(u);
        if (m) {
          inFlight++;
          maxInFlight = Math.max(maxInFlight, inFlight);
          try {
            record(base).tiles++;
            const idx = (Number(m[1]) + Number(m[2])) % sizes.length;
            await Promise.resolve();
            return new Response((blocked ? blockedPbfs : clearPbfs)[idx]!);
          } finally {
            inFlight--;
          }
        }
      }
      return origFetch(input, init);
    });
    try {
      const call = (airspaceUrl: string, speed: number) => fetchApi(
        f.app,
        `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=47&lon=8&speed=${speed}`,
        workerEnv(bucket, { NUMERIC_RATE_LIMITER: limiter(), SAMPLE_RATE_LIMITER: limiter(), AV_AIRSPACE_URL: airspaceUrl })
      );

      // First estimate populates index bit set + Cache API raw tiles (36+ tiles).
      const r1 = await call('https://real-airspace.test/rel-1', 38);
      expect(r1.status).toBe(200);
      expect(r1.headers.get('x-av-response-cache')).toBe('miss');
      expect((await r1.json() as { routes: unknown[] }).routes.length).toBeGreaterThan(0);
      const rel1 = record('https://real-airspace.test/rel-1');
      expect(rel1.index).toBe(1);
      expect(rel1.tiles).toBeGreaterThanOrEqual(36);
      const firstTileCount = rel1.tiles;
      expect(maxInFlight).toBeLessThanOrEqual(8);

      // Second estimate at the same launch (different speed misses response cache) fetches nothing from airspace.
      vi.setSystemTime(NOW + 3_000_000);
      blocked = true;
      const r2 = await call('https://real-airspace.test/rel-1', 42);
      expect(r2.status).toBe(200);
      expect(r2.headers.get('x-av-response-cache')).toBe('miss');
      expect((await r2.json() as { routes: unknown[] }).routes.length).toBeGreaterThan(0);
      expect(rel1.index).toBe(1);
      expect(rel1.tiles).toBe(firstTileCount);

      // Past 1 h from the first estimate (only 10 min after r2): decoded copies must not extend TTL to 2 h.
      vi.setSystemTime(NOW + 3_600_000);
      const r3 = await call('https://real-airspace.test/rel-1', 44);
      expect(r3.status).toBe(200);
      expect(rel1.index).toBe(2);
      expect(rel1.tiles).toBe(firstTileCount * 2);

      // A new airspace release must not read old tiles.
      const r4 = await call('https://real-airspace.test/rel-2', 46);
      expect(r4.status).toBe(200);
      const rel2 = record('https://real-airspace.test/rel-2');
      expect(rel2.index).toBe(1);
      expect(rel2.tiles).toBe(firstTileCount);

      // Hashed keys never leak raw release URLs into Cache API.
      for (const key of cache.internal.keys()) {
        expect(key).not.toContain('rel-1');
        expect(key).not.toContain('rel-2');
      }
      expect(inFlightAllocationBytes()).toBe(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('halts /route-estimate promptly when the request signal aborts or solver deadline is exceeded', async () => {
    const { f } = makeFixtureWithMapData();
    const bucket = estimateBucket(f);
    const env = workerEnv(bucket, { AV_RESPONSE_CACHE: 'off', AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' });
    const path = `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=0`;

    const aborted = new AbortController();
    aborted.abort(new Error('client-aborted'));
    const abortedRes = await fetchApi(f.app, path, env, { init: { signal: aborted.signal } });
    expect(abortedRes.status).toBe(499);
    expect(abortedRes.headers.get('x-av-r2-reads')).toBe('0');

    // Simulated deadline overrun right before suggestXcRoutes trips checkpoint and returns uncached 503 resource-limit.
    let clock = 0;
    const slowBucket = {
      ...bucket,
      async get(key: string, opts?: { range?: Range }) {
        const res = await bucket.get(key, opts);
        if (key.includes('map-data/')) clock = 20_000;
        return res;
      }
    };
    const perfSpy = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    try {
      const timedOut = await fetchApi(f.app, path, workerEnv(slowBucket, { AV_RESPONSE_CACHE: 'off', AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' }));
      expect(timedOut.status).toBe(503);
      expect(timedOut.headers.get('cache-control')).toContain('no-store');
      expect(await timedOut.json()).toMatchObject({ title: 'resource-limit' });
    } finally {
      perfSpy.mockRestore();
    }
    expect(inFlightAllocationBytes()).toBe(0);
  });

  // The deadline falls due during the longer solve.
  it.each([[5_000, 5_000], [13_000, 12_000]])('returns the route of a %i ms solve and reports %i ms', async (solve, reported) => {
    const { f } = makeFixtureWithMapData();
    // A Worker clock: it stands still until the lookup after the solve, then every timer fires at its own time.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'performance'], now: NOW });
    vi.stubGlobal('caches', { default: {
      async match(request: Request) { if (request.url.includes('/route-estimate')) await vi.advanceTimersByTimeAsync(solve); }
    } });
    try {
      const res = await fetchApi(f.app, `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=0`,
        workerEnv(estimateBucket(f), { AV_RESPONSE_CACHE: 'off', AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' }));
      expect(res.status).toBe(200);
      expect(res.headers.get('server-timing')).toContain(`solve;dur=${reported}.00`);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('builds four estimates at a time, refusing more with a retryable 503 while other reads and cached answers go on', async () => {
    const { f } = makeFixtureWithMapData(), held = gate(), bucket = estimateBucket(f);
    let hold = false;
    const slow = { ...bucket, async get(key: string, opts?: { range?: Range }) { if (hold && key.includes('map-data/')) await held.released; return bucket.get(key, opts); } };
    vi.stubGlobal('caches', { default: new MemoryCache() });
    const env = workerEnv(slow, { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' });
    const run = `/v1/models/${f.manifest.model}/runs/${f.buildId}`;
    const estimate = (lon: number) => fetchApi(f.app, `${run}/route-estimate?lat=9&lon=${lon}`, env);
    try {
      expect((await estimate(0)).status).toBe(200);
      hold = true;
      const refused: Response[] = [];
      const burst = Array.from({ length: 12 }, (_, i) => estimate(20 + i * 10).then(res => { if (res.status !== 200) refused.push(res); return res.status; }));
      await vi.waitFor(() => { expect(refused).toHaveLength(8); });
      for (const res of refused) {
        expect([res.status, res.headers.get('retry-after'), res.headers.get('x-av-r2-reads')]).toEqual([503, '1', '0']);
        expect(await res.json()).toMatchObject({ title: 'resource-limit' });
      }
      expect((await estimate(0)).headers.get('x-av-response-cache')).toBe('hit');
      expect((await fetchApi(f.app, `${run}/sample?lat=${finePoint(2, 2).lat}&lon=${finePoint(2, 2).lon}`, env)).status).toBe(200);
      held.release();
      expect((await Promise.all(burst)).filter(status => status === 200)).toHaveLength(4);
      expect((await estimate(-20)).status).toBe(200);
    } finally {
      held.release();
      vi.setSystemTime(NOW);
      vi.unstubAllGlobals();
    }
    expect(inFlightAllocationBytes()).toBe(0);
  });

  it('counts new estimates of all callers together and still serves cached ones past the limit', async () => {
    const { f } = makeFixtureWithMapData(), total = limiter(), samples = limiter();
    vi.stubGlobal('caches', { default: new MemoryCache() });
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = workerEnv(estimateBucket(f), { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off', SAMPLE_RATE_LIMITER: samples, ESTIMATE_RATE_LIMITER: total });
    const run = `/v1/models/${f.manifest.model}/runs/${f.buildId}`;
    const estimate = (lon: number, ip: string) => fetchApi(f.app, `${run}/route-estimate?lat=9&lon=${lon}`, env, { ip });
    try {
      expect((await estimate(0, '192.0.2.1')).status).toBe(200);
      expect((await estimate(0, '192.0.2.2')).headers.get('x-av-response-cache')).toBe('hit');
      expect((await estimate(20, '2001:db8::1')).status).toBe(200);
      expect(total.limit.mock.calls).toEqual([[{ key: 'all' }], [{ key: 'all' }]]);
      expect(samples.limit.mock.calls.map(([{ key }]) => key)).toEqual(['192.0.2.1', '192.0.2.2', '2001:db8::1']);

      total.limit.mockResolvedValue({ success: false });
      const refused = await estimate(40, '192.0.2.3');
      expect([refused.status, refused.headers.get('retry-after')]).toEqual([429, '10']);
      expect(await refused.json()).toMatchObject({ title: 'rate-limit-exceeded' });
      expect((await estimate(0, '192.0.2.3')).status).toBe(200);
      expect((await fetchApi(f.app, `${run}/sample?lat=${finePoint(2, 2).lat}&lon=${finePoint(2, 2).lon}`, env)).status).toBe(200);

      total.limit.mockRejectedValue(new Error('limiter fault'));
      expect((await estimate(60, '192.0.2.3')).status).toBe(200);
      expect(logged).toHaveBeenCalledWith('Estimate rate limiter failed', 'Error: limiter fault');
    } finally {
      logged.mockRestore();
      vi.unstubAllGlobals();
    }
    expect(inFlightAllocationBytes()).toBe(0);
  });

  it('gives a place back when the caller leaves during the location count', async () => {
    const { f } = makeFixtureWithMapData(), total = limiter(), left = new AbortController();
    const env = workerEnv(estimateBucket(f), { AV_RESPONSE_CACHE: 'off', AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off', ESTIMATE_RATE_LIMITER: total });
    const estimate = (lon: number, init?: RequestInit) => fetchApi(f.app, `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=${lon}`, env, { init });
    total.limit.mockImplementation(() => new Promise(() => {}));
    const stalled = Array.from({ length: 4 }, (_, i) => estimate(i * 10, { signal: left.signal }).catch(() => undefined));
    await vi.waitFor(() => { expect(total.limit).toHaveBeenCalledTimes(4); });
    expect((await estimate(50)).status).toBe(503);
    left.abort();
    await Promise.all(stalled);
    total.limit.mockResolvedValue({ success: true });
    expect((await estimate(50)).status).toBe(200);
  });

  it('gives a place and its memory back when its estimate never ends', async () => {
    const { f } = makeFixtureWithMapData(), held = gate(), bucket = estimateBucket(f);
    let hold = true, refused = 0;
    const slow = { ...bucket, async get(key: string, opts?: { range?: Range }) { if (hold && key.includes('map-data/')) await held.released; return bucket.get(key, opts); } };
    const env = workerEnv(slow, { AV_RESPONSE_CACHE: 'off', AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' });
    const estimate = (app: typeof f, bindings: typeof env, lon: number) => fetchApi(app.app, `/v1/models/${app.manifest.model}/runs/${app.buildId}/route-estimate?lat=9&lon=${lon}`, bindings);
    const stuck = Array.from({ length: 5 }, (_, i) => estimate(f, env, i * 10).then(res => { if (res.status === 503) refused++; }));
    const { f: other } = makeFixtureWithMapData(), free = workerEnv(estimateBucket(other), { AV_RESPONSE_CACHE: 'off', AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' });
    try {
      await vi.waitFor(() => { expect(refused).toBe(1); });
      expect((await estimate(other, free, 0)).status).toBe(503);
      expect(inFlightAllocationBytes()).toBeGreaterThan(0);
      vi.setSystemTime(NOW + 60_000);
      expect((await estimate(other, free, 0)).status).toBe(200);
      expect(inFlightAllocationBytes()).toBe(0);
    } finally {
      hold = false;
      held.release();
      await Promise.all(stuck);
      vi.setSystemTime(NOW);
    }
    expect(inFlightAllocationBytes()).toBe(0);
  });

  it('answers the longest measured solve and ends a longer one', async () => {
    const { f } = makeFixtureWithMapData();
    const env = workerEnv(estimateBucket(f), { AV_RESPONSE_CACHE: 'off', AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' });
    const solve = async (steps: number) => {
      solver.steps = steps;
      try { return (await fetchApi(f.app, `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=0`, env)).status; }
      finally { solver.steps = 0; }
    };
    expect(await solve(32_000)).toBe(200);
    expect(await solve(40_001)).toBe(503);
    expect(inFlightAllocationBytes()).toBe(0);
  });

  it('matches bare-date ?time=YYYY-MM-DD on 12Z Day-0 eastern-longitude runs and rejects truly out-of-horizon bare dates', async () => {
    const { f } = makeFixtureWithMapData({ model: { frameHours: [12, 13, 14, 15, 16, 17, 18], mapFrameCount: 7 } });
    const env = workerEnv(estimateBucket(f), { AV_RESPONSE_CACHE: 'off', AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' });
    const base = `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate`;

    // Eastern longitude (11.25°E): local solar noon on 2026-11-01 is 11:15Z < frames[0] (12:00Z),
    // yet afternoon frames (12Z..18Z) belong to local solar date 2026-11-01.
    const day0 = await fetchApi(f.app, `${base}?lat=9&lon=11.25&time=2026-11-01`, env);
    expect(day0.status).toBe(200);
    const body = await day0.json() as RouteEstimateResponse;
    expect(body.localSolarDate).toBe('2026-11-01');
    expect(body.routes.length).toBeGreaterThan(0);

    // Far-eastern longitude (169.2°E, NZ): frames 12Z..15Z still belong to solar date 2026-11-01.
    const nz = await fetchApi(f.app, `${base}?lat=9&lon=169.2&time=2026-11-01`, env);
    expect(nz.status).toBe(200);
    expect((await nz.json() as RouteEstimateResponse).localSolarDate).toBe('2026-11-01');

    // Truly out-of-horizon bare dates (zero mapped frames on that local solar day) still return 400.
    for (const date of ['2026-10-31', '2026-11-05']) {
      const ooh = await fetchApi(f.app, `${base}?lat=9&lon=11.25&time=${date}`, env);
      expect(ooh.status, date).toBe(400);
    }
  });

  it('enforces strict decimal parsing, calendar round-trip, query maxLength, OpenAPI 409, and symmetric MAX_XC_RESPONSE_BYTES cap', async () => {
    const { f } = makeFixtureWithMapData();
    let r2Calls = 0;
    const rawBucket = estimateBucket(f);
    const bucket = {
      ...rawBucket,
      get: async (key: string, opts?: { range?: Range }) => { r2Calls++; return rawBucket.get(key, opts); }
    };
    const env = workerEnv(bucket, { AV_RESPONSE_CACHE: 'off', AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' });
    const base = `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate`;

    // Non-decimal numeric query params (hex, octal, binary, whitespace, scientific, trailing dot) return 400.
    for (const q of [
      'lat=0x8&lon=0',
      'lat=9&lon=0o0',
      'lat=9&lon=0b1',
      'lat=%209&lon=0',
      'lat=9%20&lon=0',
      'lat=1e1&lon=0',
      'lat=9.&lon=0',
      'lat=9&lon=0&speed=0x28',
      'lat=9&lon=0&ground=1e3',
      'lat=9&lon=0&ground=%20100'
    ]) {
      const res = await fetchApi(f.app, `${base}?${q}`, env);
      expect(res.status, q).toBe(400);
    }

    // Rolled-over calendar dates (bare date and ISO-8601 with Z or offset) return 400.
    for (const badTime of [
      '2026-02-31',
      '2026-02-29',
      '2026-04-31',
      '2026-02-31T12:00:00Z',
      '2026-02-29T12:00:00Z',
      '2026-02-31T01:00:00+02:00',
      '2026-11-01T24:00:00Z',
      '2026-11-01T12:00:00+25:00'
    ]) {
      const res = await fetchApi(f.app, `${base}?lat=9&lon=0&time=${encodeURIComponent(badTime)}`, env);
      expect(res.status, badTime).toBe(400);
    }

    // Valid offset-adjusted ISO timestamps crossing UTC midnight succeed.
    for (const validTime of ['2026-11-01T14:00:00+02:00', '2026-10-31T23:00:00-13:00', '2026-11-02T00:00:00+12:00']) {
      const res = await fetchApi(f.app, `${base}?lat=9&lon=0&time=${encodeURIComponent(validTime)}`, env);
      expect(res.status, validTime).toBe(200);
    }

    // Valid signed decimals still succeed.
    expect((await fetchApi(f.app, `${base}?lat=%2B9.0&lon=-0.5&speed=39&ground=500`, env)).status).toBe(200);

    // Query maxLength bounds reject overlong inputs before touching R2.
    r2Calls = 0;
    for (const q of [
      `lat=${'9'.repeat(33)}&lon=0`,
      `lat=9&lon=${'0'.repeat(33)}`,
      `lat=9&lon=0&time=${'a'.repeat(129)}`,
      `lat=9&lon=0&speed=${'1'.repeat(33)}`,
      `lat=9&lon=0&ground=${'1'.repeat(33)}`,
      `lat=9&lon=0&name=${'x'.repeat(129)}`
    ]) {
      const res = await fetchApi(f.app, `${base}?${q}`, env);
      expect(res.status, q).toBe(400);
    }
    expect(r2Calls).toBe(0);

    // OpenAPI documents 409 and query maxLength bounds on /route-estimate.
    const spec = await (await fetchApi(f.app, '/openapi.json', env)).json() as {
      paths: Record<string, { get: { responses: Record<string, unknown>; parameters: Array<{ name: string; schema: { maxLength?: number } }> } }>;
    };
    const op = spec.paths['/v1/models/{model}/runs/{buildId}/route-estimate']!.get;
    expect(op.responses['409']).toEqual({ $ref: '#/components/responses/409' });
    const maxLenByName = Object.fromEntries(op.parameters.map(p => [p.name, p.schema.maxLength]));
    expect(maxLenByName).toMatchObject({ lat: 32, lon: 32, time: 128, speed: 32, name: 128, ground: 32 });

    // Missing mapData returns 409 product-unavailable as documented.
    const ptrKey = `catalog/${f.manifest.model}/latest.json`;
    const ptr = JSON.parse(new TextDecoder().decode(f.objects.get(ptrKey)!)) as { retained: Array<Record<string, unknown>> };
    const savedMapData = ptr.retained[0]!.mapData;
    delete ptr.retained[0]!.mapData;
    const noMapObjects = new Map(f.objects).set(ptrKey, encJson(ptr));
    const noMapBucket = {
      get: async (key: string, opts?: { range?: Range }) => {
        const whole = noMapObjects.get(key);
        if (!whole) return null;
        const part = opts?.range ? whole.slice(opts.range.offset, opts.range.offset + opts.range.length) : whole;
        return { size: whole.length, ...(opts?.range ? { range: opts.range } : {}), customMetadata: { sha256: f.shardSha.get(key) }, body: new Blob([part as Uint8Array<ArrayBuffer>]).stream() };
      },
      head: async (key: string) => noMapObjects.has(key) ? { size: noMapObjects.get(key)!.length } : null
    };
    const noMapRes = await fetchApi(f.app, `${base}?lat=9&lon=0`, workerEnv(noMapBucket, { AV_RESPONSE_CACHE: 'off' }));
    expect(noMapRes.status).toBe(409);
    expect(await noMapRes.json()).toMatchObject({ title: 'product-unavailable' });
    ptr.retained[0]!.mapData = savedMapData;

    // Symmetric MAX_XC_RESPONSE_BYTES enforcement on both unnamed and named responses.
    await expect(taggedJson({ pad: 'a'.repeat(MAX_XC_RESPONSE_BYTES) }, f.manifest.expiresAt, MAX_XC_RESPONSE_BYTES))
      .rejects.toBeInstanceOf(ResourceLimitError);

    const memCache = new MemoryCache();
    vi.stubGlobal('caches', { default: memCache });
    try {
      const cachedEnv = workerEnv(estimateBucket(f), { AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' });
      const first = await fetchApi(f.app, `${base}?lat=9&lon=0`, cachedEnv);
      expect(first.status).toBe(200);
      const sampleEst = await first.json() as RouteEstimateResponse;
      const cacheKey = [...memCache.entries.keys()][0]!;
      const entry = memCache.entries.get(cacheKey)!;

      // Case 1: oversized cached response (> MAX_XC_RESPONSE_BYTES) fails on BOTH unnamed and named requests.
      const overBytes = new Uint8Array(MAX_XC_RESPONSE_BYTES + 1);
      memCache.entries.set(cacheKey, {
        ...entry,
        bytes: overBytes,
        headers: new Headers({ 'content-type': 'application/json; charset=utf-8', 'content-length': String(overBytes.byteLength), 'cache-control': 'public, max-age=3600' })
      });
      const overUnnamed = await fetchApi(f.app, `${base}?lat=9&lon=0`, cachedEnv);
      expect(overUnnamed.status).toBe(503);
      expect(await overUnnamed.json()).toMatchObject({ title: 'resource-limit' });
      const overNamed = await fetchApi(f.app, `${base}?lat=9&lon=0&name=BigLaunch`, cachedEnv);
      expect(overNamed.status).toBe(503);
      expect(await overNamed.json()).toMatchObject({ title: 'resource-limit' });

      // Case 1b: oversized cached response where Cache API stripped `content-length` (retaining `x-av-cached-bytes`)
      // also fails with 503 resource-limit on BOTH unnamed and named requests.
      memCache.entries.set(cacheKey, {
        ...entry,
        bytes: overBytes,
        headers: new Headers({ 'content-type': 'application/json; charset=utf-8', 'x-av-cached-bytes': String(overBytes.byteLength), 'x-av-cached-exact': '1', 'cache-control': 'public, max-age=3600' })
      });
      const strippedUnnamed = await fetchApi(f.app, `${base}?lat=9&lon=0`, cachedEnv);
      expect(strippedUnnamed.status).toBe(503);
      expect(await strippedUnnamed.json()).toMatchObject({ title: 'resource-limit' });
      const strippedNamed = await fetchApi(f.app, `${base}?lat=9&lon=0&name=BigLaunch`, cachedEnv);
      expect(strippedNamed.status).toBe(503);
      expect(await strippedNamed.json()).toMatchObject({ title: 'resource-limit' });

      // Case 2: near-cap unnamed response succeeds, while attaching ?name= pushes it over MAX_XC_RESPONSE_BYTES -> 503.
      const templateRoute = sampleEst.routes[0]!;
      const routeBytes = new TextEncoder().encode(JSON.stringify(templateRoute)).byteLength + 1;
      const baseOverhead = new TextEncoder().encode(JSON.stringify({ ...sampleEst, routes: [] })).byteLength;
      const count = Math.floor((MAX_XC_RESPONSE_BYTES - baseOverhead - 10) / routeBytes);
      const nearCap: RouteEstimateResponse = { ...sampleEst, routes: Array.from({ length: count }, () => templateRoute) };
      const nearBytes = new TextEncoder().encode(JSON.stringify(nearCap));
      expect(nearBytes.byteLength).toBeLessThanOrEqual(MAX_XC_RESPONSE_BYTES);
      memCache.entries.set(cacheKey, {
        ...entry,
        bytes: nearBytes,
        headers: new Headers({ 'content-type': 'application/json; charset=utf-8', 'content-length': String(nearBytes.byteLength), 'cache-control': 'public, max-age=3600' })
      });
      const okUnnamed = await fetchApi(f.app, `${base}?lat=9&lon=0`, cachedEnv);
      expect(okUnnamed.status).toBe(200);
      await okUnnamed.arrayBuffer();
      const overflowNamed = await fetchApi(f.app, `${base}?lat=9&lon=0&name=${'L'.repeat(64)}`, cachedEnv);
      expect(overflowNamed.status).toBe(503);
      expect(await overflowNamed.json()).toMatchObject({ title: 'resource-limit' });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(inFlightAllocationBytes()).toBe(0);
  });

  it('returns retryable 503 publication-unavailable with Retry-After: 1 on truncated R2 XC range reads', async () => {
    const { f, mapDataRef } = makeFixtureWithMapData();
    const store: Store = {
      get: async (key, range) => {
        const b = f.objects.get(key);
        return b ? { bytes: range ? b.subarray(range.offset, range.offset + range.length) : b, etag: sha(b) } : null;
      },
      head: async key => f.objects.has(key) ? { size: f.objects.get(key)!.length, etag: sha(f.objects.get(key)!) } : null
    };
    const built = await buildXcFile(store, f.manifest, mapDataRef);
    const key = xcFileKey(f.manifest.model, f.buildId);
    f.objects.set(key, built.bytes);

    let mode: 'truncate-head' | 'truncate-tile' | 'normal' = 'truncate-head';
    const bucket = {
      get: async (k: string, opts?: { range?: Range }) => {
        const whole = f.objects.get(k);
        if (!whole) return null;
        let part = opts?.range ? whole.slice(opts.range.offset, opts.range.offset + opts.range.length) : whole;
        if (k === key && opts?.range) {
          if (mode === 'truncate-head' && opts.range.offset === 0) part = part.slice(0, Math.max(1, part.length - 8));
          if (mode === 'truncate-tile' && opts.range.offset > 0) part = part.slice(0, Math.max(1, part.length - 8));
        }
        return { size: whole.length, ...(opts?.range ? { range: opts.range } : {}), customMetadata: { sha256: f.shardSha.get(k) }, body: new Blob([part as Uint8Array<ArrayBuffer>]).stream() };
      },
      head: async (k: string) => f.objects.has(k) ? { size: f.objects.get(k)!.length } : null
    };
    const env = workerEnv(bucket, { NUMERIC_RATE_LIMITER: limiter(), AV_RESPONSE_CACHE: 'off' });
    const path = `/v1/models/${f.manifest.model}/runs/${f.buildId}/xc/0/0/0`;

    // Truncated header/index range read -> retryable 503 publication-unavailable with Retry-After: 1
    const shortHead = await fetchApi(f.app, path, env);
    expect(shortHead.status).toBe(503);
    expect(shortHead.headers.get('retry-after')).toBe('1');
    expect(await shortHead.json()).toMatchObject({ title: 'publication-unavailable' });

    // Truncated tile range read -> retryable 503 publication-unavailable with Retry-After: 1 (and evicts cached index)
    mode = 'truncate-tile';
    const shortTile = await fetchApi(f.app, path, env);
    expect(shortTile.status).toBe(503);
    expect(shortTile.headers.get('retry-after')).toBe('1');
    expect(await shortTile.json()).toMatchObject({ title: 'publication-unavailable' });

    // Subsequent normal read succeeds
    mode = 'normal';
    const recovered = await fetchApi(f.app, path, env);
    expect(recovered.status).toBe(200);
    await recovered.arrayBuffer();
    expect(inFlightAllocationBytes()).toBe(0);
  });

  it('rejects independent digest and byte-length conflicts in archive buildXcFile while preserving legacy manifests', async () => {
    const { f, mapDataRef } = makeFixtureWithMapData();
    const store: Store = {
      get: async (key, range) => {
        const b = f.objects.get(key);
        return b ? { bytes: range ? b.subarray(range.offset, range.offset + range.length) : b, etag: sha(b) } : null;
      },
      head: async key => f.objects.has(key) ? { size: f.objects.get(key)!.length, etag: sha(f.objects.get(key)!) } : null
    };
    const withMap = { ...f.manifest, mapData: mapDataRef };
    await expect(buildXcFile(store, { ...withMap, mapData: { ...mapDataRef, sha256: 'f'.repeat(64) } }, mapDataRef))
      .rejects.toThrow('Manifest mapData reference mismatch');
    await expect(buildXcFile(store, { ...withMap, mapData: { ...mapDataRef, bytes: mapDataRef.bytes + 1 } }, mapDataRef))
      .rejects.toThrow('Manifest mapData reference mismatch');
    // Matching manifest.mapData succeeds, and legacy omitted manifest.mapData succeeds.
    expect((await buildXcFile(store, withMap, mapDataRef)).bytes.byteLength).toBeGreaterThan(0);
    expect((await buildXcFile(store, { ...f.manifest, mapData: undefined }, mapDataRef)).bytes.byteLength).toBeGreaterThan(0);
  });

  it('binds cached and uncached map-dependent answers, directories, and profile fine terrain to the retained map reference', async () => {
    const storePath = '../../../tests/memory-storage.js', seriesPath = '../../batch/src/wind-series.js';
    type CopyStore = { set(key: string, value: Uint8Array, entry?: { metadata?: Record<string, string> }): void; objects: Map<string, { bytes: Uint8Array; metadata?: Record<string, string> }> };
    const { MemoryStorage } = await import(storePath) as { MemoryStorage: new () => CopyStore };
    const { writeWindSeries } = await import(seriesPath) as { writeWindSeries(store: CopyStore, model: string): Promise<{ status: string }> };

    /** Build a complete fixture with map-data (with fine DEM valley cell), native profiles, published wind series, and published route weather. */
    async function buildFullFixture(includeManifestMapData = true) {
      const { f: base } = makeFixtureWithMapData();
      const f = attachNativeProfiles(base, {
        levels: 2,
        profile: () => ({
          modelTerrainM: 2000, surfacePressureHpa: 800, status: 'valid',
          levels: [
            { pressureHpa: 750, heightM: 2500, temperatureC: 10, dewPointC: 4, uWindMps: 3, vWindMps: 4, omegaPaS: null },
            { pressureHpa: 650, heightM: 3600, temperatureC: 2, dewPointC: -4, uWindMps: 5, vWindMps: 6, omegaPaS: null }
          ]
        })
      });
      // Populate fine DEM chunks with valley cell (12, 16) at 999 m (2000 - 999 > 1000 -> belowGroundBridgeExceeded: true).
      const fine = f.manifest.surfaces.find(s => s.kind === 'fine')!;
      const prefix = `builds/${f.manifest.model}/${f.buildId}`;
      const fineLay = windLayout(fine.grid.width, fine.grid.height, WIND_FINE_TILE_SIZE);
      const fineTilesAcross = Math.ceil(fine.grid.width / WIND_FINE_TILE_SIZE);
      const fineChunks = Array.from({ length: fineLay.count }, () => new Uint8Array(fineLay.chunkBytes));
      const setFine = (col: number, row: number, elevM: number) => {
        const tile = Math.floor(row / WIND_FINE_TILE_SIZE) * fineTilesAcross + Math.floor(col / WIND_FINE_TILE_SIZE);
        const pos = ((row % WIND_FINE_TILE_SIZE) * WIND_FINE_TILE_SIZE + (col % WIND_FINE_TILE_SIZE)) * WIND_FINE_CELL_BYTES;
        const view = new DataView(fineChunks[tile]!.buffer);
        view.setInt16(pos + FINE_CELL.terrain, elevM, true);
        view.setUint8(pos + FINE_CELL.mslFlags, STATUS_VALID);
        view.setUint8(pos + FINE_CELL.aglFlags, STATUS_VALID);
        view.setUint8(pos + FINE_CELL.packed, STATUS_VALID | FINE_CELL_OUTPUT);
      };
      for (let r = 0; r < fine.grid.height; r++) for (let c = 0; c < fine.grid.width; c++) setFine(c, r, 2000);
      setFine(12, 16, 999);
      const finePlanes = fineChunks.map(chunk => toBytePlanes(chunk, WIND_FINE_CELL_BYTES));
      const fineBin = new Uint8Array(finePlanes.reduce((sum, c) => sum + c.byteLength, 0));
      const fineIdx = new Uint8Array(finePlanes.length * 32);
      for (let i = 0, off = 0; i < finePlanes.length; i++) {
        fineBin.set(finePlanes[i]!, off);
        off += finePlanes[i]!.byteLength;
        fineIdx.set(createHash('sha256').update(finePlanes[i]!).digest(), i * 32);
      }
      const fineBinSha = sha(fineBin), fineIdxSha = sha(fineIdx);

      const frameRefs = renderedFrames(f.manifest).map(fr => {
        const dir = `${prefix}/map-data/${fr.id}`;
        f.objects.set(`${dir}/fine-0.bin`, fineBin);
        f.objects.set(`${dir}/fine-0.idx`, fineIdx);
        f.shardSha.set(`${dir}/fine-0.bin`, fineBinSha);
        f.shardSha.set(`${dir}/fine-0.idx`, fineIdxSha);
        const desc = JSON.parse(new TextDecoder().decode(f.objects.get(`${dir}.json`)!)) as Record<string, unknown>;
        desc.fine = [{ sha256: fineBinSha, bytes: fineBin.byteLength, indexSha256: fineIdxSha, count: fineLay.count }];
        const descBytes = encJson(desc);
        f.objects.set(`${dir}.json`, descBytes);
        f.shardSha.set(`${dir}.json`, sha(descBytes));
        return { id: fr.id, sha256: sha(descBytes), bytes: descBytes.byteLength };
      });
      const mapDataRef = storeMapData(f, frameRefs);
      if (includeManifestMapData) f.manifest.mapData = mapDataRef; else delete f.manifest.mapData;
      storeManifest(f);

      const ptrKey = `catalog/${f.manifest.model}/latest.json`;
      const setPointer = (mutate: (entry: Record<string, unknown>) => void) => {
        const ptr = JSON.parse(new TextDecoder().decode(f.objects.get(ptrKey)!)) as { retained: Array<Record<string, unknown>> };
        mutate(ptr.retained[0]!);
        const bytes = encJson(ptr);
        f.objects.set(ptrKey, bytes);
        f.shardSha.set(ptrKey, sha(bytes));
      };
      setPointer(row => { row.mapData = mapDataRef; });

      // Publish series copy and route weather into the same object map.
      const seriesStore = new MemoryStorage();
      for (const [k, bytes] of f.objects) seriesStore.set(k, bytes, f.shardSha.has(k) ? { metadata: { sha256: f.shardSha.get(k)! } } : undefined);
      expect(await writeWindSeries(seriesStore, f.manifest.model)).toMatchObject({ status: 'written' });
      for (const [k, obj] of seriesStore.objects) if (k.startsWith('series/')) {
        f.objects.set(k, obj.bytes);
        if (obj.metadata?.sha256) f.shardSha.set(k, obj.metadata.sha256);
      }
      await publishRoutes(f);

      const reads: string[] = [];
      const bucket = {
        get: async (key: string, opts?: { range?: Range }) => {
          reads.push(key);
          const whole = f.objects.get(key);
          if (!whole) return null;
          const part = opts?.range ? whole.slice(opts.range.offset, opts.range.offset + opts.range.length) : whole;
          return { size: whole.length, ...(opts?.range ? { range: opts.range } : {}), customMetadata: { sha256: f.shardSha.get(key) }, body: new Blob([part as Uint8Array<ArrayBuffer>]).stream() };
        },
        head: async (key: string) => f.objects.has(key) ? { size: f.objects.get(key)!.length } : null
      } as unknown as R2Bucket;

      const basePath = `/v1/models/${f.manifest.model}/runs/${f.buildId}`;
      const valley = finePoint(12, 16);
      const routes = {
        layout: `${basePath}/data-layout`,
        frame: `${basePath}/data/h010`,
        chunk: `${basePath}/data/h010/fine/0`,
        pack: `${basePath}/data/h010/pack?spans=fine:0`,
        series: `${basePath}/series`,
        seriesPack: `${basePath}/series/pack?runs=fine:0:0`,
        estimate: `${basePath}/route-estimate?lat=9&lon=0`,
        profile: `${basePath}/profile?lat=${valley.lat}&lon=${valley.lon}&frame=h010`,
        sample: `${basePath}/sample?lat=${valley.lat}&lon=${valley.lon}&frame=h010&layers=thermal-velocity`
      } as const;
      return { f, mapDataRef, bucket, reads, ptrKey, setPointer, routes };
    }

    const payloadReads = (reads: readonly string[], ptrKey: string) =>
      reads.filter(key => key !== ptrKey && !key.endsWith('/manifest.json'));

    // 1. Cold conflict (manifest digest and byte-length independently) on both cached and cache-disabled paths.
    for (const responseCache of ['on', 'off'] as const) {
      for (const mode of ['digest', 'bytes'] as const) {
        const memCache = new MemoryCache();
        vi.stubGlobal('caches', { default: memCache });
        try {
          const { f, mapDataRef, bucket, reads, ptrKey, routes } = await buildFullFixture(true);
          f.manifest.mapData = mode === 'digest'
            ? { ...mapDataRef, sha256: 'e'.repeat(64) }
            : { ...mapDataRef, bytes: mapDataRef.bytes + 1 };
          storeManifest(f);
          const env = workerEnv(bucket, {
            NUMERIC_RATE_LIMITER: limiter(), AV_ROUTE_WEATHER: '*', AV_ROUTE_SERIES: 'gfs', AV_RESPONSE_CACHE: responseCache
          });
          for (const key of ['layout', 'frame', 'chunk', 'pack', 'series', 'seriesPack', 'estimate', 'profile'] as const) {
            const res = await fetchApi(f.app, routes[key], env);
            expect(res.status, `cold ${responseCache} ${mode} ${key}`).toBe(503);
            expect(res.headers.get('cache-control')).toBe('no-store');
            expect(await res.json()).toMatchObject({ title: 'publication-invalid' });
          }
          expect(payloadReads(reads, ptrKey)).toHaveLength(0);
          expect(memCache.puts).toBe(0);
          const sampleRes = await fetchApi(f.app, routes.sample, env);
          expect(sampleRes.status).toBe(200);
          await sampleRes.arrayBuffer();
        } finally {
          vi.unstubAllGlobals();
        }
      }
    }

    // 2. Prime all 8 + sample on cached (MemoryCache) and cache-disabled paths, verify 0 warm payload reads,
    //    then mutate retained digest / bytes / remove retained / expire pointer + advance clock 61 s.
    for (const responseCache of ['on', 'off'] as const) {
      const memCache = new MemoryCache();
      vi.stubGlobal('caches', { default: memCache });
      try {
        const { f, mapDataRef, bucket, reads, ptrKey, setPointer, routes } = await buildFullFixture(true);
        const env = workerEnv(bucket, {
          NUMERIC_RATE_LIMITER: limiter(), AV_ROUTE_WEATHER: '*', AV_ROUTE_SERIES: 'gfs', AV_RESPONSE_CACHE: responseCache
        });

        // Cold prime
        for (const key of ['layout', 'frame', 'chunk', 'pack', 'series', 'seriesPack', 'estimate', 'profile', 'sample'] as const) {
          const res = await fetchApi(f.app, routes[key], env);
          expect(res.status, `prime ${responseCache} ${key}`).toBe(200);
          if (key === 'profile') {
            const body = await res.json() as { frames: Array<{ derived: { belowGroundBridgeExceeded?: boolean } }> };
            expect(body.frames[0]!.derived.belowGroundBridgeExceeded).toBe(true);
          } else {
            await res.arrayBuffer();
          }
        }

        // Stable warm calls add ZERO payload reads when response cache is enabled;
        // when cache-disabled, metadata/layout/series-index/profile still hit isolate caches with 0 reads.
        reads.length = 0;
        for (const key of ['layout', 'frame', 'series', 'profile'] as const) {
          const res = await fetchApi(f.app, routes[key], env);
          expect(res.status, `warm ${responseCache} ${key}`).toBe(200);
          if (responseCache === 'on') expect(res.headers.get('x-av-response-cache'), key).toBe('hit');
          await res.arrayBuffer();
        }
        expect(payloadReads(reads, ptrKey)).toHaveLength(0);
        for (const key of ['chunk', 'pack', 'seriesPack', 'estimate', 'sample'] as const) {
          const res = await fetchApi(f.app, routes[key], env);
          expect(res.status, `warm ${responseCache} ${key}`).toBe(200);
          if (responseCache === 'on') expect(res.headers.get('x-av-response-cache'), key).toBe('hit');
          await res.arrayBuffer();
        }
        if (responseCache === 'on') expect(reads).toHaveLength(0);

        // Mutate retained digest and byte-length independently, advance clock 61 s, verify fresh pointer read & uncached 503.
        for (const bad of [{ ...mapDataRef, sha256: 'd'.repeat(64) }, { ...mapDataRef, bytes: mapDataRef.bytes + 1 }]) {
          setPointer(row => { row.mapData = bad; });
          vi.advanceTimersByTime(61_000);
          reads.length = 0;
          const putsBefore = memCache.puts;
          for (const key of ['layout', 'frame', 'chunk', 'pack', 'series', 'seriesPack', 'estimate', 'profile'] as const) {
            const res = await fetchApi(f.app, routes[key], env);
            expect(res.status, `warm-conflict ${responseCache} ${key}`).toBe(503);
            expect(res.headers.get('cache-control')).toBe('no-store');
            expect(await res.json()).toMatchObject({ title: 'publication-invalid' });
          }
          expect(reads.filter(k => k === ptrKey)).toHaveLength(1);
          expect(payloadReads(reads, ptrKey)).toHaveLength(0);
          expect(memCache.puts).toBe(putsBefore);
          const sampleRes = await fetchApi(f.app, routes.sample, env);
          expect(sampleRes.status).toBe(200);
          await sampleRes.arrayBuffer();
        }

        // Remove retained mapData, advance clock 61 s: 409 for wind/estimate, 404 for series, null terrain on profile (0 donor reads), 200 on sample.
        setPointer(row => { delete row.mapData; });
        vi.advanceTimersByTime(61_000);
        reads.length = 0;
        for (const key of ['layout', 'frame', 'chunk', 'pack', 'estimate'] as const) {
          const res = await fetchApi(f.app, routes[key], env);
          expect(res.status, `removed ${responseCache} ${key}`).toBe(409);
          expect(res.headers.get('cache-control')).toBe('no-store');
          expect(await res.json()).toMatchObject({ title: 'product-unavailable' });
        }
        for (const key of ['series', 'seriesPack'] as const) {
          const res = await fetchApi(f.app, routes[key], env);
          expect(res.status, `removed ${responseCache} ${key}`).toBe(404);
          expect(res.headers.get('cache-control')).toBe('no-store');
          expect(await res.json()).toMatchObject({ title: 'unknown-resource' });
        }
        const profileRemoved = await fetchApi(f.app, routes.profile, env);
        expect(profileRemoved.status).toBe(200);
        const profileRemovedText = await profileRemoved.text();
        expect(profileRemovedText).not.toContain('belowGroundBridgeExceeded');
        expect(reads.filter(k => k.includes('/profiles/') || k.includes('/samples/'))).toHaveLength(0);
        const sampleAfterRemove = await fetchApi(f.app, routes.sample, env);
        expect(sampleAfterRemove.status).toBe(200);
        await sampleAfterRemove.arrayBuffer();

        // Restore matching ref, then expire pointer: all routes return uncached 404 not-retained.
        setPointer(row => { row.mapData = mapDataRef; });
        vi.advanceTimersByTime(61_000);
        const restored = await fetchApi(f.app, routes.layout, env);
        expect(restored.status).toBe(200);
        await restored.arrayBuffer();

        vi.setSystemTime(Date.parse(f.manifest.expiresAt) + 61_000);
        for (const key of ['layout', 'frame', 'chunk', 'pack', 'series', 'seriesPack', 'estimate', 'profile', 'sample'] as const) {
          const res = await fetchApi(f.app, routes[key], env);
          expect(res.status, `expired ${responseCache} ${key}`).toBe(404);
          expect(res.headers.get('cache-control')).toBe('no-store');
          expect(await res.json()).toMatchObject({ title: 'not-retained' });
        }
      } finally {
        vi.setSystemTime(NOW);
        vi.unstubAllGlobals();
      }
    }

    // 3. Omitted manifest mapData (authorized legacy): warm hits succeed, then changing ONLY retained length + 61 s
    //    must invalidate all 7 map-dependent routes (layout, frame, chunk, pack, series, seriesPack, estimate) on cached and cache-disabled paths.
    for (const responseCache of ['on', 'off'] as const) {
      const memCache = new MemoryCache();
      vi.stubGlobal('caches', { default: memCache });
      try {
        const { f, mapDataRef, bucket, reads, ptrKey, setPointer, routes } = await buildFullFixture(false);
        const env = workerEnv(bucket, {
          NUMERIC_RATE_LIMITER: limiter(), AV_ROUTE_WEATHER: '*', AV_ROUTE_SERIES: 'gfs', AV_RESPONSE_CACHE: responseCache
        });

        for (const key of ['layout', 'frame', 'chunk', 'pack', 'series', 'seriesPack', 'estimate'] as const) {
          const res = await fetchApi(f.app, routes[key], env);
          expect(res.status, `legacy-prime ${responseCache} ${key}`).toBe(200);
          await res.arrayBuffer();
        }
        const legacyProfile = await fetchApi(f.app, routes.profile, env);
        expect(legacyProfile.status).toBe(200);
        expect(await legacyProfile.text()).not.toContain('belowGroundBridgeExceeded');

        reads.length = 0;
        for (const key of ['layout', 'frame', 'series', 'profile'] as const) {
          const res = await fetchApi(f.app, routes[key], env);
          expect(res.status, `legacy-warm ${responseCache} ${key}`).toBe(200);
          await res.arrayBuffer();
        }
        expect(payloadReads(reads, ptrKey)).toHaveLength(0);
        for (const key of ['chunk', 'pack', 'seriesPack', 'estimate'] as const) {
          const res = await fetchApi(f.app, routes[key], env);
          expect(res.status, `legacy-warm ${responseCache} ${key}`).toBe(200);
          await res.arrayBuffer();
        }
        if (responseCache === 'on') expect(payloadReads(reads, ptrKey)).toHaveLength(0);

        setPointer(row => { row.mapData = { ...mapDataRef, bytes: mapDataRef.bytes + 1 }; });
        vi.advanceTimersByTime(61_000);
        reads.length = 0;
        for (const key of ['layout', 'frame', 'chunk', 'pack', 'series', 'seriesPack', 'estimate'] as const) {
          const res = await fetchApi(f.app, routes[key], env);
          expect(res.status, `legacy-len-change ${responseCache} ${key}`).toBe(503);
          expect(res.headers.get('cache-control')).toBe('no-store');
          expect(await res.json()).toMatchObject({ title: 'publication-invalid' });
        }
        expect(reads.filter(k => k === ptrKey)).toHaveLength(1);
        const legacyProfileAfter = await fetchApi(f.app, routes.profile, env);
        expect(legacyProfileAfter.status).toBe(200);
        expect(await legacyProfileAfter.text()).not.toContain('belowGroundBridgeExceeded');
        const legacySample = await fetchApi(f.app, routes.sample, env);
        expect(legacySample.status).toBe(200);
        await legacySample.arrayBuffer();
      } finally {
        vi.setSystemTime(NOW);
        vi.unstubAllGlobals();
      }
    }

    // 4. Direct directory checks reject reordered rendered frame IDs even after warming isolate caches.
    {
      const { f, mapDataRef, bucket } = await buildFullFixture(true);
      const entry = { buildId: f.buildId, manifestKey: `builds/${f.manifest.model}/${f.buildId}/manifest.json`, cycle: f.manifest.cycle, expiresAt: f.manifest.expiresAt, mapData: mapDataRef };
      const ctx = { waitUntil() {} }, signal = new AbortController().signal;
      // Warm isolate caches with valid manifest.
      expect((await frameLayout(bucket, f.manifest, entry, ctx, signal)).byteLength).toBeGreaterThan(0);
      const copy = await seriesIndex(bucket, f.manifest, entry, ctx, signal);
      expect(copy.index.frames).toEqual(renderedFrames(f.manifest).map(fr => fr.id));
      const reordered = { ...f.manifest, frames: [...f.manifest.frames].reverse() };
      await expect(frameLayout(bucket, reordered, entry, ctx, signal)).rejects.toMatchObject({ status: 503, code: 'publication-invalid' });
      await expect(seriesIndex(bucket, reordered, entry, ctx, signal)).rejects.toMatchObject({ status: 503, code: 'publication-invalid' });
      await expect(seriesChunks(bucket, reordered, entry, [{ kind: 'fine', window: 0, start: 0, count: 1 }], ctx, signal, 'frame', { copy, concurrency: 1 }))
        .rejects.toMatchObject({ status: 503, code: 'publication-invalid' });
      expect(() => routeWeather(bucket, { ...f.manifest, mapData: { ...mapDataRef, bytes: mapDataRef.bytes + 1 } }, entry, [], ctx, signal))
        .toThrow('Wind descriptor identity mismatch');
    }
    expect(inFlightAllocationBytes()).toBe(0);
  });

  it('reads bounded XC map-data spans without extra reads and handles checksum failure, abort, and cold fallback', async () => {
    const { f } = makeFixtureWithMapData();
    const path = `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=0`;

    // 1. Direct map-data baseline with range-read instrumentation.
    const measure = async (envOverrides: Record<string, string>) => {
      const base = estimateBucket(f);
      const binRanges: Array<{ key: string; offset: number; length: number }> = [];
      const bucket = {
        ...base,
        async get(key: string, options?: { range?: Range }) {
          if (key.endsWith('.bin') && options?.range) {
            binRanges.push({ key, offset: options.range.offset, length: options.range.length });
          }
          return base.get(key, options);
        }
      };
      const res = await fetchApi(f.app, path, workerEnv(bucket, { AV_RESPONSE_CACHE: 'off', ...envOverrides }));
      expect(res.status).toBe(200);
      return { text: await res.text(), binRanges };
    };

    const direct = await measure({ AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' });
    expect(direct.binRanges).toHaveLength(41);
    expect(direct.binRanges.every(r => r.length > 0 && r.length <= WIND_SPAN_MAX_BYTES)).toBe(true);

    // 2. Cold fallback when both route-weather and series copies are enabled but absent in storage:
    //    exact same ordered JSON response and exact same `.bin` range reads with zero extra reads.
    const fallback = await measure({ AV_ROUTE_WEATHER: f.manifest.model, AV_ROUTE_SERIES: f.manifest.model });
    expect(fallback.text).toBe(direct.text);
    const sortRanges = (list: typeof direct.binRanges) =>
      [...list].sort((a, b) => a.key.localeCompare(b.key) || a.offset - b.offset || a.length - b.length);
    expect(sortRanges(fallback.binRanges)).toEqual(sortRanges(direct.binRanges));

    // 3. Checksum failure on a `.bin` range read: 503 publication-invalid, uncached, and clean recovery.
    {
      const base = estimateBucket(f);
      let corrupt = true;
      const targetKey = direct.binRanges[0]!.key;
      const bucket = {
        ...base,
        async get(key: string, options?: { range?: Range }) {
          const obj = await base.get(key, options);
          if (obj && corrupt && key === targetKey && options?.range) {
            const raw = new Uint8Array(await new Response(obj.body).arrayBuffer());
            raw[0] ^= 1;
            return { ...obj, body: new Blob([raw]).stream() };
          }
          return obj;
        }
      };
      const env = workerEnv(bucket, { AV_RESPONSE_CACHE: 'off', AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' });
      const failed = await fetchApi(f.app, path, env);
      expect(failed.status).toBe(503);
      expect(failed.headers.get('cache-control')).toBe('no-store');
      expect(await failed.json()).toMatchObject({ title: 'publication-invalid' });
      corrupt = false;
      const recovered = await fetchApi(f.app, path, env);
      expect(recovered.status).toBe(200);
      expect(await recovered.text()).toBe(direct.text);
    }

    // 4. Abort mid-`.bin` range read: 499 immediately, releases allocations, and clean follow-up succeeds.
    {
      const base = estimateBucket(f);
      const held = gate();
      let hold = true;
      const bucket = {
        ...base,
        async get(key: string, options?: { range?: Range }) {
          const obj = await base.get(key, options);
          if (obj && hold && key.endsWith('.bin') && options?.range) {
            hold = false;
            held.open();
            const raw = new Uint8Array(await new Response(obj.body).arrayBuffer());
            return {
              ...obj,
              body: new ReadableStream<Uint8Array>({
                async start(controller) {
                  await held.released;
                  controller.enqueue(raw);
                  controller.close();
                }
              })
            };
          }
          return obj;
        }
      };
      const env = workerEnv(bucket, { AV_RESPONSE_CACHE: 'off', AV_ROUTE_WEATHER: 'off', AV_ROUTE_SERIES: 'off' });
      const ctrl = new AbortController(), wait = waitContext();
      const pending = f.app.fetch(apiRequest(path, { signal: ctrl.signal }), env, wait.ctx as never);
      await held.opened;
      ctrl.abort(new Error('xc-range-aborted'));
      const aborted = await pending;
      expect(aborted.status).toBe(499);
      expect(aborted.headers.get('cache-control')).toBe('no-store');
      held.release();
      await wait.settle();
      const ok = await fetchApi(f.app, path, env);
      expect(ok.status).toBe(200);
      expect(await ok.text()).toBe(direct.text);
    }

    expect(inFlightAllocationBytes()).toBe(0);
  });

  it('validates unflyableDetail schema invariants and returns schema-valid detail on empty /route-estimate responses (#1803)', async () => {
    const { f } = makeFixtureWithMapData();
    const path = `/v1/models/${f.manifest.model}/runs/${f.buildId}/route-estimate?lat=9&lon=0`;
    const okRes = await fetchApi(f.app, path, workerEnv(estimateBucket(f), { AV_RESPONSE_CACHE: 'off' }));
    expect(okRes.status).toBe(200);
    const populated = await okRes.json() as RouteEstimateResponse;
    expect(routeEstimateResponseSchema.safeParse(populated).success).toBe(true);
    expect(populated.summary.unflyableDetail).toBeUndefined();

    // Cross-field schema invariants: routes.length > 0 forbids unflyableReason and unflyableDetail; unflyableDetail requires unflyableReason.
    expect(populated.routes.length).toBeGreaterThan(0);
    expect(routeEstimateResponseSchema.safeParse({
      ...populated,
      summary: { ...populated.summary, unflyableReason: 'hazard' }
    }).success).toBe(false);
    expect(routeEstimateResponseSchema.safeParse({
      ...populated,
      summary: { ...populated.summary, unflyableDetail: { cause: 'storm', scope: 'start' } }
    }).success).toBe(false);
    const emptyBase: RouteEstimateResponse = {
      ...populated,
      routes: [],
      summary: { ...populated.summary, recommendedMode: null, bestStartFrame: null, bestBearingDeg: null, unflyableReason: null }
    };
    expect(routeEstimateResponseSchema.safeParse({
      ...emptyBase,
      summary: { ...emptyBase.summary, unflyableDetail: { cause: 'no-lift', scope: 'start' } }
    }).success).toBe(false);
    expect(routeEstimateResponseSchema.safeParse({
      ...emptyBase,
      summary: { ...emptyBase.summary, unflyableReason: 'hazard', unflyableDetail: { cause: 'airspace-ceiling', scope: 'start', ceilingM: -278, ceilingDatum: 'MSL' } }
    }).success).toBe(true);
    expect(routeEstimateResponseSchema.safeParse({
      ...emptyBase,
      summary: { ...emptyBase.summary, unflyableReason: 'hazard', unflyableDetail: { cause: 'airspace-ceiling', scope: 'start', flightLevel: 75 } }
    }).success).toBe(true);

    // Real empty /route-estimate response (in-horizon night run) unconditionally returns 200 with schema-valid unflyableDetail.
    const { f: nightFix } = makeFixtureWithMapData({ model: { frameHours: [21, 22, 23], mapFrameCount: 3 } });
    const nightFrame = nightFix.manifest.frames[0]!;
    const nightRes = await fetchApi(
      nightFix.app,
      `/v1/models/${nightFix.manifest.model}/runs/${nightFix.buildId}/route-estimate?lat=9&lon=0&time=${nightFrame.validTime}`,
      workerEnv(estimateBucket(nightFix), { AV_RESPONSE_CACHE: 'off' })
    );
    expect(nightRes.status).toBe(200);
    const nightBody = await nightRes.json() as RouteEstimateResponse;
    expect(routeEstimateResponseSchema.safeParse(nightBody).success).toBe(true);
    expect(nightBody.routes).toHaveLength(0);
    expect(nightBody.summary.unflyableReason).toBe('no-daylight');
    expect(nightBody.summary.unflyableDetail).toEqual({ cause: 'no-daylight' });
  });
});
