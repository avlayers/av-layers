import { describe, expect, it, vi } from 'vitest';
import type { Grid } from '@av/contracts/geometry';
import { STATUS_VALID } from '@av/contracts/layers';
import {
  FINE_CELL,
  LIFT_OVERVIEW_CELL_BYTES,
  WIND_FINE_CELL_BYTES,
  encodeLift,
  liftOverviewLayout,
  liftOverviewStrides,
  toBytePlanes,
  windLayout
} from '@av/contracts/wind-data';
import { fixtureBuild, fixtureLatest, fixtureManifestV5 } from '~tests/forecast-fixture.ts';
import { fixturePointSample } from '~tests/client-point-fixture.ts';
import { bytesResponse, jsonResponse } from '~tests/client-fetch.ts';
import { ApiClient } from './client-api.ts';
import { LiftMapSource } from './client-lift-map.ts';
import { createPreparationBudget, type PreparationBudget } from './client-preparation-budget.ts';
import { createForecastRequestScheduler, ForecastCapacityError } from './client-request-scheduler.ts';
import { WindDataCache } from './client-wind-cache.ts';

const MiB = 1024 * 1024;
const KiB = 1024;
const created = '2026-10-30T00:00:00.000Z';
const expiresAt = '2026-10-31T00:00:00.000Z';

function manifest() {
  return fixtureManifestV5({ createdAt: created, expiresAt });
}

/** A valid `latest` JSON body padded with harmless whitespace to `targetBytes`. */
function paddedLatestJson(targetBytes: number): Uint8Array {
  const base = JSON.stringify(fixtureLatest(manifest()));
  const pad = Math.max(0, targetBytes - base.length);
  return new TextEncoder().encode(base + ' '.repeat(pad));
}

function streamedJsonResponse(bytes: Uint8Array, { compressed = false }: { compressed?: boolean } = {}): Response {
  const chunkSize = 16 * KiB;
  let offset = 0;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (offset >= bytes.length) {
        controller.close();
        return;
      }
      controller.enqueue(bytes.subarray(offset, Math.min(bytes.length, offset + chunkSize)));
      offset += chunkSize;
    }
  });
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (compressed) {
    // Compressed responses carry the wire length (smaller than decompressed) and non-identity encoding.
    headers['content-encoding'] = 'gzip';
    headers['content-length'] = String(Math.min(bytes.length, 32 * KiB));
  } else {
    headers['content-encoding'] = 'identity';
    headers['content-length'] = String(bytes.length);
  }
  return new Response(body, { status: 200, headers });
}

let nextIdle = 0;

/** Fills `budget` with `pinnedBytes` of non-evictable leases and idle `WindDataCache` tiles leaving `freeBytes` free. */
function fillWithIdleTiles(
  budget: PreparationBudget,
  cache: WindDataCache,
  pinnedBytes: number,
  freeBytes: number,
  tileBytes = 128 * KiB
) {
  const pinned = pinnedBytes > 0 ? budget.reserve('xc-tiles', pinnedBytes)! : null;
  const idleTarget = budget.limit - budget.used - freeBytes;
  const future = Date.now() + 60_000;
  let seeded = 0;
  while (idleTarget - seeded >= tileBytes) {
    expect(cache.seedReady(`https://api.test/idle/${nextIdle++}`, new Uint8Array(tileBytes), future)).toBe(true);
    seeded += tileBytes;
  }
  const remainder = idleTarget - seeded;
  if (remainder > 0) {
    expect(cache.seedReady(`https://api.test/idle/${nextIdle++}`, new Uint8Array(remainder), future)).toBe(true);
    seeded += remainder;
  }
  expect(budget.limit - budget.used).toBe(freeBytes);
  return { pinned, seeded };
}

function loaded<T>(result: T | 'unavailable'): T {
  expect(result).not.toBe('unavailable');
  if (result === 'unavailable') throw new Error('expected mosaic');
  return result;
}

function cachedLiftFixture() {
  const fine: Grid = {
    kind: 'regular-latlon',
    width: 128,
    height: 128,
    lon0: 0,
    lat0: 0,
    dx: 0.25,
    dy: 0.25,
    earthRadiusM: 6371000,
    wrapLongitude: false
  };
  const pinned = fixtureBuild();
  pinned.expiresAtMs = Date.now() + 60_000;
  pinned.manifest.expiresAt = new Date(pinned.expiresAtMs).toISOString();
  const native = { ...fine, width: 32, height: 32, dx: 1, dy: 1 } as Grid;
  for (const surface of pinned.manifest.surfaces) surface.grid = surface.kind === 'native' ? native : fine;
  pinned.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 512 };
  const frame = pinned.manifest.frames[0]!.id;
  const wind = windLayout(native.width, native.height, 16, 1);
  const shards = (count: number, bytes: number) => [
    { sha256: 'b'.repeat(64), indexSha256: 'c'.repeat(64), count, bytes: count * bytes }
  ];
  const descriptor = {
    version: 6,
    frame,
    levels: 1,
    tileSize: 16,
    fineTileSize: 64,
    wind: shards(wind.count, wind.chunkBytes),
    fine: shards(4, 64 * 64 * WIND_FINE_CELL_BYTES),
    lift: liftOverviewStrides(fine).map(stride => {
      const layout = liftOverviewLayout(fine, stride);
      return { stride, shards: shards(layout.total, 6144) };
    })
  };
  const fineChunk = new Uint8Array(64 * 64 * WIND_FINE_CELL_BYTES);
  const fineView = new DataView(fineChunk.buffer);
  for (let i = 0; i < 64 * 64; i++) {
    const pos = i * WIND_FINE_CELL_BYTES;
    fineView.setUint16(pos + FINE_CELL.liftMsl, encodeLift(1500), true);
    fineView.setUint16(pos + FINE_CELL.liftAgl, encodeLift(800), true);
    fineView.setUint8(pos + FINE_CELL.packed, 16 | STATUS_VALID);
  }
  const liftChunk = new Uint8Array(6144);
  const liftView = new DataView(liftChunk.buffer);
  for (let i = 0; i < 32 * 32; i++) {
    const pos = i * LIFT_OVERVIEW_CELL_BYTES;
    liftView.setUint16(pos, encodeLift(1500), true);
    liftView.setUint16(pos + 2, encodeLift(800), true);
  }
  const fetchImpl = vi.fn<typeof fetch>(async input => {
    const url = String(input);
    if (url.endsWith(`/${frame}`)) return jsonResponse(descriptor);
    if (url.includes('/fine/')) return bytesResponse(toBytePlanes(fineChunk, WIND_FINE_CELL_BYTES));
    if (url.includes('/lift')) return bytesResponse(toBytePlanes(liftChunk, LIFT_OVERVIEW_CELL_BYTES));
    return new Response(null, { status: 404 });
  });
  const view = {
    build: pinned,
    frame,
    bounds: [2, 2, 14, 14] as [number, number, number, number],
    metresPerPixel: 4000,
    priority: 'foreground' as const,
    signal: new AbortController().signal
  };
  return { pinned, frame, fetchImpl, view };
}

describe('PreparationBudget idle-tile reclamation', () => {
  it('evicts only what ApiClient.latest() needs from unreferenced WindDataCache entries', async () => {
    const budget = createPreparationBudget(16 * MiB);
    const cache = new WindDataCache(16 * MiB, undefined, budget);
    const body = paddedLatestJson(217 * KiB);
    const { seeded } = fillWithIdleTiles(budget, cache, 0, 0, 256 * KiB);
    const scheduler = createForecastRequestScheduler({
      budget,
      fetchImpl: async () => streamedJsonResponse(body)
    });
    const client = new ApiClient({
      baseUrl: 'https://api.test',
      fetchImpl: scheduler.fetch,
      budget,
      now: () => Date.parse(created),
      requestTimeoutMs: 300
    });
    try {
      const build = await client.latest('gfs');
      expect(build.manifest.buildId).toBe(manifest().buildId);
      // Cache shrank to make room for the 217 kB JSON decode peak, leaving the rest intact.
      expect(cache.allocatedBytes).toBeLessThan(seeded);
      expect(cache.allocatedBytes).toBeGreaterThan(seeded / 2);
    } finally {
      scheduler.dispose();
    }
  });

  it('never evicts referenced WindDataCache entries', async () => {
    const budget = createPreparationBudget(4 * MiB);
    const cache = new WindDataCache(4 * MiB, undefined, budget);
    const held = cache.take('https://api.test/pinned/0', 4 * MiB, Date.now() + 60_000);
    const body = paddedLatestJson(217 * KiB);
    const client = new ApiClient({
      baseUrl: 'https://api.test',
      fetchImpl: async () => streamedJsonResponse(body),
      budget,
      now: () => Date.parse(created),
      requestTimeoutMs: 500
    });
    await expect(client.latest('gfs')).rejects.toBeInstanceOf(ForecastCapacityError);
    expect(cache.allocatedBytes).toBe(4 * MiB);
    cache.release(held);
  });

  it.each([
    { label: '64 MiB, 0 B free', limit: 64 * MiB, pinned: 46 * MiB, free: 0, compressed: false },
    { label: '64 MiB, 40 kB free, compressed', limit: 64 * MiB, pinned: 46 * MiB, free: 40 * KiB, compressed: true },
    { label: '112 MiB, 0 B free', limit: 112 * MiB, pinned: 68 * MiB, free: 0, compressed: false },
    { label: '112 MiB, 40 kB free, compressed', limit: 112 * MiB, pinned: 68 * MiB, free: 40 * KiB, compressed: true }
  ])('succeeds for latest(), point read, and cached map layer under $label', async ({ limit, pinned, free, compressed }) => {
    const budget = createPreparationBudget(limit);
    const tileLimit = limit === 64 * MiB ? 24 * MiB : 48 * MiB;
    const cache = new WindDataCache(tileLimit, undefined, budget);
    const latestBytes = paddedLatestJson(217 * KiB);
    const lift = cachedLiftFixture();
    const liftSource = new LiftMapSource({
      baseUrl: 'https://api.test',
      cache,
      budget,
      fetchImpl: lift.fetchImpl,
      coalesceSpans: false
    });
    // Warm lift tiles into the cache, then release the mosaic so only cached tiles remain.
    const warmed = loaded(await liftSource.load(lift.view));
    warmed.release();
    lift.fetchImpl.mockClear();

    const { pinned: xcLease } = fillWithIdleTiles(budget, cache, pinned, free, 256 * KiB);
    let pinnedBuild: Awaited<ReturnType<ApiClient['latest']>> | undefined;
    const scheduler = createForecastRequestScheduler({
      budget,
      fetchImpl: async input => {
        const url = String(input);
        if (url.includes('/latest')) return streamedJsonResponse(latestBytes, { compressed });
        if (url.includes('/sample') && pinnedBuild) {
          const sampleBytes = new TextEncoder().encode(JSON.stringify(fixturePointSample(pinnedBuild, url)));
          return streamedJsonResponse(sampleBytes, { compressed });
        }
        return new Response(null, { status: 404 });
      }
    });
    const client = new ApiClient({
      baseUrl: 'https://api.test',
      fetchImpl: scheduler.fetch,
      budget,
      now: () => Date.parse(created),
      requestTimeoutMs: 300
    });
    try {
      const build = (pinnedBuild = await client.latest('gfs'));
      expect(build.manifest.buildId).toBe(manifest().buildId);

      // Refill to exact free headroom before the point read.
      fillWithIdleTiles(budget, cache, 0, free, 256 * KiB);
      const point = await client.sample(build, {
        lat: 46.5,
        lon: 11.2,
        frames: [build.manifest.frames[0]!.id],
        layers: build.manifest.layers,
        now: Date.parse(created)
      });
      expect(point.buildId).toBe(build.manifest.buildId);

      // Refill to exact free headroom before reading the map layer whose tiles are cached.
      // Warm lift tiles into the MRU position so idle wind tiles are evicted first.
      const rewarmed = loaded(await liftSource.load(lift.view));
      rewarmed.release();
      lift.fetchImpl.mockClear();
      fillWithIdleTiles(budget, cache, 0, free, 256 * KiB);
      const mosaic = loaded(await liftSource.load(lift.view));
      expect(mosaic.bytes).toBeGreaterThan(0);
      expect(lift.fetchImpl).not.toHaveBeenCalled();
      mosaic.release();
    } finally {
      xcLease?.release();
      scheduler.dispose();
    }
  });
});
