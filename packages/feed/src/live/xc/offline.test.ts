/** Offline V2 XC tile rendering, device-miss degradation, and network lostInARow isolation. */
import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createPreparationBudget, type ApiClient, type PinnedBuild } from '@av/client';
import {
  encodeXcBearing,
  encodeXcKm,
  encodeXcTile,
  XC_CELL_COVERED,
  XC_CELL_LAND,
  XC_DETAIL_ZOOM,
  XC_FRAME_DAYLIGHT,
  XC_POLARS,
  xcTileAddr,
  xcTileBounds
} from '@av/contracts/xc-file';
import { xy, type Box } from '@av/pilot';
import { buildOf, CYCLE, firstHours, NO_STORAGE, NOW } from '../../../test/served.ts';
import { utcDay } from '../../../test/xc.ts';
import { clockAt } from '../../clock.ts';
import { valueOf } from '../../reading.ts';
import { connectNetwork, NoResponse } from '../network.ts';
import { RequestCache } from '../requests.ts';
import { createRuns } from '../runs/index.ts';
import { createXcTiles, type XcServer } from './tiles.ts';

const API = 'https://example.test';
const CLOCK = clockAt('Europe/Vienna', NOW);
const DEFAULT_OPTS = { shape: 'open', window: 'hour', polar: 'pg-sport' } as const;

function boxAround(lat: number, lon: number, degSpan: number): Box {
  const [cx, cy] = xy(lat, lon);
  const half = (degSpan / 2) * 1024;
  return [cx - half, cy - half, cx + half, cy + half];
}

function encodedTile(
  build: PinnedBuild,
  {
    z = 0,
    x = 0,
    y = 0,
    km = 70,
    detailTiles
  }: { z?: number; x?: number; y?: number; km?: number; detailTiles?: readonly number[] } = {}
): Uint8Array<ArrayBuffer> {
  const frames = build.manifest.frames.map(f => f.id);
  const raw = encodeXcTile({
    model: build.manifest.model,
    buildId: build.manifest.buildId,
    z,
    x,
    y,
    bounds: z === 0 ? [-180, -60, 180, 60] : xcTileBounds(z, x, y),
    columns: 2,
    rows: 2,
    frames,
    activeFrames: [0],
    polars: [...XC_POLARS],
    ...(detailTiles ? { detailTiles: [...detailTiles] } : {}),
    cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND),
    frameFlags: new Uint8Array(4).fill(XC_FRAME_DAYLIGHT),
    openCodes: XC_POLARS.map(() => new Uint8Array(4).fill(encodeXcKm(km))),
    closedCodes: XC_POLARS.map(() => new Uint8Array(4).fill(encodeXcKm(km))),
    dirCodes: XC_POLARS.map(() => new Uint8Array(4).fill(encodeXcBearing(90)))
  });
  const compressed = deflateRawSync(raw);
  return new Uint8Array(compressed.buffer.slice(compressed.byteOffset, compressed.byteOffset + compressed.byteLength));
}

function storedBuild(): PinnedBuild {
  return {
    ...buildOf({ model: 'icon-d2', id: 'd2-stored', cycle: CYCLE, hours: firstHours(48) }),
    fromDevice: true
  } as PinnedBuild;
}

function harness(build: PinnedBuild, fetchImpl: typeof fetch, online = false) {
  const network = connectNetwork({ fetchImpl, api: API, onChange: vi.fn() });
  network.setStored(build.manifest.buildId, true);
  const api = {
    catalog: async () => [{ model: 'icon-d2', available: true, bounds: [-180, -90, 180, 90], nominalDxMeters: 2200 }],
    latest: async () => build,
    sample: async () => ({ frames: [{ layers: { 'sfc-temp-c': { status: 'ok', value: 20 } } }] }),
    isWithdrawn: () => false
  } as unknown as ApiClient;
  const requests = new RequestCache(() => online && network.isOnline());
  const runs = createRuns(api, requests, () => NOW, NO_STORAGE);
  const server: XcServer = {
    baseUrl: API,
    request: spec => ({
      response: network.fetch(spec.url, spec.init),
      settled: Promise.resolve(),
      promote: vi.fn(),
      cancel: vi.fn()
    }),
    budget: createPreparationBudget(16 * 1024 * 1024),
    now: () => NOW,
    requestTimeoutMs: 10_000
  };
  const tiles = createXcTiles({
    server,
    requests,
    runs,
    clockOf: () => CLOCK,
    isOnline: () => online && network.isOnline()
  });
  return { build, network, tiles };
}

describe('offline V2 XC tiles', () => {
  beforeEach(() => {
    vi.useRealTimers();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('renders stored overview and detail tiles offline from an isStored run', async () => {
    const build = storedBuild();
    const addr = xcTileAddr(47, 12);
    const x = addr >> 8;
    const y = addr & 255;
    const ovBytes = encodedTile(build, { km: 70, detailTiles: [addr] });
    const detBytes = encodedTile(build, { z: XC_DETAIL_ZOOM, x, y, km: 135 });
    const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/xc/0/0/0')) return new Response(ovBytes.slice(), { headers: { 'x-av-device': '1' } });
      if (url.endsWith(`/xc/5/${x}/${y}`)) return new Response(detBytes.slice(), { headers: { 'x-av-device': '1' } });
      return new Response(null, { status: 404, headers: { 'x-av-miss': '1' } });
    }) as typeof fetch;

    const h = harness(build, fetchImpl, false);
    const t0 = Date.parse(h.build.manifest.frames[0]!.validTime);

    const reading = await vi.waitFor(() => {
      const r = h.tiles(DEFAULT_OPTS, t0, boxAround(47, 12, 10), { model: null }, utcDay(t0));
      expect(r.state === 'ready' && !r.rest).toBe(true);
      return r;
    });
    expect(valueOf(reading)!.at(...xy(47, 12))).toBeCloseTo(135_000, -2);
    expect(valueOf(reading)!.bearingAt?.(...xy(47, 12))).toBe(90);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('degrades missing detail tiles to coarse overview without tripping lostInARow and maps missing overview to offline', async () => {
    /* 4 adjacent z5 detail tiles missing on device must never trip MAX_LOST = 3 */
    const build = storedBuild();
    const addrs: number[] = [];
    for (const tx of [16, 17]) for (const ty of [10, 11]) addrs.push((tx << 8) | ty);
    const ovBytes = encodedTile(build, { km: 80, detailTiles: addrs });
    const missFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/xc/0/0/0')) return new Response(ovBytes.slice(), { headers: { 'x-av-device': '1' } });
      return new Response(null, { status: 404, headers: { 'x-av-miss': '1' } });
    }) as typeof fetch;

    const hCoarse = harness(build, missFetch, true);
    const t0 = Date.parse(hCoarse.build.manifest.frames[0]!.validTime);
    const coarse = await vi.waitFor(() => {
      const r = hCoarse.tiles(DEFAULT_OPTS, t0, boxAround(48, 11, 20), { model: null }, utcDay(t0));
      expect(r.state === 'ready' && r.rest?.state === 'blank').toBe(true);
      return r;
    });
    expect(coarse.state === 'ready' && coarse.value.approximate).toBe(true);
    expect(coarse.state === 'ready' && coarse.rest).toEqual({ state: 'blank', why: 'offline' });
    expect(hCoarse.network.isOnline()).toBe(true);
    /* Each missing detail tile was asked once (zero retries on x-av-miss) */
    expect(missFetch).toHaveBeenCalledTimes(1 + addrs.length);

    /* Missing overview (x-av-miss or NoResponse) maps cleanly to blank('offline') */
    for (const answer of [
      () => Promise.resolve(new Response(null, { status: 404, headers: { 'x-av-miss': '1' } })),
      () => Promise.reject(new NoResponse('Not on the phone')),
      () => Promise.reject(new ApiError(404, 'device-miss', 'Not held'))
    ]) {
      const hMiss = harness(storedBuild(), vi.fn(answer) as typeof fetch, false);
      const miss = await vi.waitFor(() => {
        const r = hMiss.tiles(DEFAULT_OPTS, t0, boxAround(47, 12, 80), { model: null }, utcDay(t0));
        expect(r.state).toBe('blank');
        return r;
      });
      expect(miss).toEqual({ state: 'blank', why: 'offline' });
    }
  });
});
