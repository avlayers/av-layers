import 'fake-indexeddb/auto';
import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GeographicBounds } from '@av/contracts/geometry';
import { renderedFrames } from '@av/contracts/publication';
import {
  encodeXcKm, encodeXcTile, XC_CELL_COVERED, XC_CELL_LAND, XC_DETAIL_ZOOM,
  XC_FRAME_DAYLIGHT, XC_POLARS, xcTileAddr, xcTileBounds
} from '@av/contracts/xc-file';
import { fetchXcTile } from '@av/client/xc';
import type { PinnedBuild } from '@av/client';
import { A, API, BOUNDS, cacheStorage, createPackNetwork, live, manifestOf, NOW } from '~tests/pack-download-fixture';
import { createHeldResponder } from '../../sw/held';
import * as assets from './pack-assets';
import { VECTOR_TILEJSON_URL } from '../map/basemap';
import { createPack, syncLaunchPack, syncPack, type PackDownloadDeps } from './pack-download';
import { createEstimator } from './pack-estimate';
import { buildCache, openPackStore, packWhole, type PackStore } from './pack-store';

vi.mock('../../app/services', () => ({ get apiBaseUrl() { return API; } }));
vi.mock('../airspace/airspace-release', () => ({ AIRSPACE_TAG: '', AIRSPACE_MIN_ZOOM: 7 }));

const network = createPackNetwork(VECTOR_TILEJSON_URL);
let db: PackStore;

beforeEach(async () => {
  vi.stubGlobal('CompressionStream', undefined);
  db = await openPackStore();
  vi.spyOn(assets, 'packAssets').mockReturnValue([]);
  vi.spyOn(assets, 'packAssetUrls').mockReturnValue([]);
});
afterEach(async () => {
  db.close();
  await new Promise(resolve => { indexedDB.deleteDatabase('av-packs').onsuccess = resolve; });
});

const deps = (fetchImpl: typeof fetch, caches = cacheStorage()): PackDownloadDeps & { caches: ReturnType<typeof cacheStorage> } =>
  ({ api: API, origin: 'https://app.test', store: db, caches, fetch: fetchImpl, now: () => NOW, busyMs: 0 });

function xcBytes(
  buildId: string,
  z: number,
  x: number,
  y: number,
  opts: {
    detailTiles?: readonly number[];
    km?: number;
    model?: string;
    tileBuildId?: string;
    frames?: readonly string[];
  } = {}
): Uint8Array<ArrayBuffer> {
  const manifest = manifestOf(buildId);
  const frames = opts.frames ?? renderedFrames(manifest).map(f => f.id);
  const code = encodeXcKm(opts.km ?? 95);
  const raw = encodeXcTile({
    model: opts.model ?? manifest.model,
    buildId: opts.tileBuildId ?? buildId,
    z, x, y,
    bounds: z === 0 ? [-180, -60, 180, 60] : xcTileBounds(z, x, y),
    columns: 2,
    rows: 2,
    frames,
    activeFrames: [0],
    polars: [...XC_POLARS],
    ...(opts.detailTiles ? { detailTiles: [...opts.detailTiles] } : {}),
    cellFlags: new Uint8Array(4).fill(XC_CELL_COVERED | XC_CELL_LAND),
    frameFlags: new Uint8Array(4).fill(XC_FRAME_DAYLIGHT),
    openCodes: XC_POLARS.map(() => new Uint8Array(4).fill(code)),
    closedCodes: XC_POLARS.map(() => new Uint8Array(4).fill(code))
  });
  const compressed = deflateRawSync(raw);
  return new Uint8Array(compressed.buffer.slice(compressed.byteOffset, compressed.byteOffset + compressed.byteLength));
}

it('downloads xc/0/0/0 + intersecting z5 detail tiles at <= 2 concurrency, dedupes on resync, and serves offline via sw/held', async () => {
  // Compact 150 km box straddling a 4-tile z5 corner (x=16..17, y=10..11) plus 1 unrelated distant tile in overview.detailTiles
  const cornerBounds: GeographicBounds = [10.5, 48.2, 12.0, 49.6];
  const expectedAddrs: number[] = [];
  for (let x = 16; x <= 17; x++) for (let y = 10; y <= 11; y++) expectedAddrs.push((x << 8) | y);
  const distantAddr = xcTileAddr(-35, 170);
  const ovBytes = xcBytes(A, 0, 0, 0, { detailTiles: [...expectedAddrs, distantAddr], km: 75 });
  const detailByPath = new Map(expectedAddrs.map(addr => {
    const x = addr >> 8, y = addr & 255;
    return [`/xc/5/${x}/${y}`, xcBytes(A, XC_DETAIL_ZOOM, x, y, { km: 140 })];
  }));

  const net = network({ buildId: A, area: { bounds: cornerBounds, detail: [] } });
  let inFlight = 0, maxInFlight = 0;
  const xcSeen: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    const xcMatch = /\/xc\/(\d+)\/(\d+)\/(\d+)$/.exec(url);
    if (xcMatch) {
      xcSeen.push(xcMatch[0]);
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await new Promise(resolve => setTimeout(resolve, 10));
      try {
        if (xcMatch[0] === '/xc/0/0/0') return new Response(ovBytes.slice(), { status: 200 });
        const body = detailByPath.get(xcMatch[0]);
        if (body) return new Response(body.slice(), { status: 200 });
        return Response.json({ title: 'no-xc' }, { status: 404 });
      } finally {
        inFlight--;
      }
    }
    return net.fetchImpl(input, init);
  };

  const caches = cacheStorage();
  const pack = await createPack(db, { id: 'xc-corner', name: 'Corner', bounds: cornerBounds }, NOW);
  const synced = await syncPack(deps(fetchImpl, caches), pack.id, live);
  expect(synced.whole).toBe(true);
  expect(packWhole(synced, NOW)).toBe(true);
  expect(synced.builds[0]!.pendingOptional).toBeUndefined();

  // Overview first, then only intersecting z5 tiles, strictly <= 2 concurrent fetches.
  expect(xcSeen[0]).toBe('/xc/0/0/0');
  expect(maxInFlight).toBeLessThanOrEqual(2);
  expect(xcSeen.slice(1).sort()).toEqual([...detailByPath.keys()].sort());
  expect(xcSeen).not.toContain(`/xc/5/${distantAddr >> 8}/${distantAddr & 255}`);

  // Resyncing an already-synced pack makes zero XC requests.
  const idleNet = network({ buildId: A, area: { bounds: cornerBounds, detail: [] } });
  await syncPack(deps(idleNet.fetchImpl, caches), pack.id, live);
  expect(idleNet.seen.filter(u => u.includes('/xc/'))).toEqual([]);

  // A second pack sharing build A reuses cached xc/0/0/0 and cached z5 tiles without re-fetching them.
  const overlapBounds: GeographicBounds = [10.6, 48.3, 11.1, 48.8];
  const secondSeen: string[] = [];
  const secondNet = network({ buildId: A, area: { bounds: overlapBounds, detail: [] } });
  const secondFetch: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/xc/')) secondSeen.push(url);
    return secondNet.fetchImpl(input, init);
  };
  const second = await createPack(db, { id: 'xc-alps', name: 'Alps', bounds: overlapBounds }, NOW);
  await syncPack(deps(secondFetch, caches), second.id, live);
  expect(secondSeen).toEqual([]);

  // Offline sw/held responder serves stored overview + detail tiles with x-av-device: 1 and 404 x-av-miss on uncached tile.
  const held = createHeldResponder({
    store: async () => db,
    caches,
    fetch: async () => { throw new TypeError('Failed to fetch'); },
    now: () => NOW
  });
  const manifest = manifestOf(A);
  const pinned: PinnedBuild = { manifest, templates: {}, expiresAtMs: Date.parse(manifest.expiresAt), fromDevice: true };
  const offlineFetch: typeof fetch = async (input) => {
    const req = input instanceof Request ? input : new Request(String(input));
    return held.respond(req, new URL(req.url));
  };
  const decodedOv = await fetchXcTile({ baseUrl: API, fetchImpl: offlineFetch, now: () => NOW }, pinned, { z: 0, x: 0, y: 0 });
  expect(decodedOv.detailTiles).toEqual([...expectedAddrs, distantAddr]);
  const decodedDetail = await fetchXcTile(
    { baseUrl: API, fetchImpl: offlineFetch, now: () => NOW },
    pinned,
    { z: 5, x: 16, y: 11 }
  );
  expect(decodedDetail.x).toBe(16);
  await expect(fetchXcTile(
    { baseUrl: API, fetchImpl: offlineFetch, now: () => NOW },
    pinned,
    { z: 5, x: distantAddr >> 8, y: distantAddr & 255 }
  )).rejects.toMatchObject({ status: 404, code: 'device-miss' });
});

it('rejects mismatched XC tiles via shared validateXcTile without storing corrupt bytes or blocking promotion', async () => {
  const caches = cacheStorage();
  const net = network({ buildId: A });
  // Return a tile whose frames do not match renderedFrames(manifest)
  const badBytes = xcBytes(A, 0, 0, 0, { frames: ['f999'] });
  const seenXc: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/xc/')) {
      seenXc.push(url);
      return new Response(badBytes.slice(), { status: 200 });
    }
    return net.fetchImpl(input, init);
  };
  const pack = await createPack(db, { id: 'bad-xc', name: 'Alps', bounds: BOUNDS }, NOW);
  const synced = await syncPack(deps(fetchImpl, caches), pack.id, live);

  expect(synced.whole).toBe(true);
  expect(packWhole(synced, NOW)).toBe(true);
  expect(synced.builds[0]).toMatchObject({ buildId: A, held: true, pendingOptional: { xc: true } });
  expect(seenXc).toHaveLength(1);
  // Corrupt/mismatched bytes must NOT be stored in buildCache.
  expect(await (await caches.open(buildCache(A))).match(`${API}/v1/models/gfs/runs/${A}/xc/0/0/0`)).toBeUndefined();
});

it('stops immediately on 404 xc-not-ready and 404 no-xc, keeps whole/promotion unblocked, and repairs via pendingOptional.xc top-up', async () => {
  const caches = cacheStorage();
  const detailAddr = xcTileAddr(45.5, 6.5);
  const detailPath = `/xc/5/${detailAddr >> 8}/${detailAddr & 255}`;

  // 1. First sync hits 404 xc-not-ready: stops before any xc/5/*, promotes held: true & whole: true, sets pendingOptional.xc.
  const net1 = network({ buildId: A });
  const xcCalls1: string[] = [];
  const fetch1: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/xc/')) {
      xcCalls1.push(url);
      return Response.json({ title: 'xc-not-ready' }, { status: 404 });
    }
    return net1.fetchImpl(input, init);
  };
  const pack = await createPack(db, { id: 'topup', name: 'Alps', bounds: BOUNDS }, NOW);
  const afterNotReady = await syncPack(deps(fetch1, caches), pack.id, live);
  expect(afterNotReady.whole).toBe(true);
  expect(packWhole(afterNotReady, NOW)).toBe(true);
  expect(afterNotReady.builds[0]).toMatchObject({ buildId: A, held: true, pendingOptional: { xc: true } });
  expect(xcCalls1).toEqual([`${API}/v1/models/gfs/runs/${A}/xc/0/0/0`]);

  // 2. Later online sync sees holds() === true + pendingOptional.xc === true: runs optional-only top-up (zero forecast/route re-fetches!).
  const net2 = network({ buildId: A });
  const ovBytes = xcBytes(A, 0, 0, 0, { detailTiles: [detailAddr] });
  const detBytes = xcBytes(A, XC_DETAIL_ZOOM, detailAddr >> 8, detailAddr & 255);
  const fetch2: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith('/xc/0/0/0')) { net2.seen.push(url); return new Response(ovBytes.slice(), { status: 200 }); }
    if (url.endsWith(detailPath)) { net2.seen.push(url); return new Response(detBytes.slice(), { status: 200 }); }
    return net2.fetchImpl(input, init);
  };
  const repaired = await syncPack(deps(fetch2, caches), pack.id, live);
  expect(repaired.whole).toBe(true);
  expect(repaired.builds[0]!.pendingOptional).toBeUndefined();
  expect(net2.seen.some(u => u.includes('/data/') || u.includes('/route-pack'))).toBe(false);
  expect(net2.seen.filter(u => u.includes('/xc/'))).toEqual([
    `${API}/v1/models/gfs/runs/${A}/xc/0/0/0`,
    `${API}/v1/models/gfs/runs/${A}${detailPath}`
  ]);

  // 3. Subsequent idle sync makes zero /xc/ requests.
  const idle = network({ buildId: A });
  await syncPack(deps(idle.fetchImpl, caches), pack.id, live);
  expect(idle.seen).toEqual([`${API}/v1/catalog`, VECTOR_TILEJSON_URL]);

  // 4. 404 no-xc stops immediately without setting pendingOptional.xc.
  const cachesNoXc = cacheStorage();
  const netNoXc = network({ buildId: A });
  const noXcCalls: string[] = [];
  const fetchNoXc: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/xc/')) {
      noXcCalls.push(url);
      return Response.json({ title: 'no-xc' }, { status: 404 });
    }
    return netNoXc.fetchImpl(input, init);
  };
  const pack2 = await createPack(db, { id: 'no-xc-pack', name: 'Alps 2', bounds: BOUNDS }, NOW);
  const noXcResult = await syncPack(deps(fetchNoXc, cachesNoXc), pack2.id, live);
  expect(noXcResult.whole).toBe(true);
  expect(noXcResult.builds[0]!.pendingOptional).toBeUndefined();
  expect(noXcCalls).toEqual([`${API}/v1/models/gfs/runs/${A}/xc/0/0/0`]);

  // 5. Estimator dedupes XC tiles cleanly (250 KB overview + 350 KB/z5 tile -> 0 once cached).
  const est = createEstimator({ api: API, fetch: network({ buildId: A }).fetchImpl, caches: cachesNoXc, store: db, now: () => NOW });
  expect((await est({ bounds: BOUNDS, detail: [] }, live)).xc).toBe(600_000);
  const estCached = createEstimator({ api: API, fetch: network({ buildId: A }).fetchImpl, caches, store: db, now: () => NOW });
  expect((await estCached({ bounds: BOUNDS, detail: [] }, live)).xc).toBe(0);
});

it('omits XC tile fetches in syncLaunchPack so standalone launch downloads stay lean', async () => {
  const net = network({ buildId: A });
  const pack = await createPack(db, { id: 'site:45.5,6.5', name: 'Launch', bounds: BOUNDS }, NOW);
  const synced = await syncLaunchPack(deps(net.fetchImpl), pack.id, live);
  expect(synced.whole).toBe(true);
  expect(net.seen.filter(u => u.includes('/xc/'))).toEqual([]);
});
