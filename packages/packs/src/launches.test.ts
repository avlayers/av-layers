import 'fake-indexeddb/auto';
import { deflateRawSync } from 'node:zlib';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { encodeLaunchTile, launchTileAt } from '@av/contracts/launch-file';
import { SITE_TILES } from '@av/client/site-version';
import { siteTileAt } from '@av/client/sites';
import { A, API, cacheStorage, createPackNetwork, live, manifestOf, NOW } from '~tests/pack-download-fixture';
import { readLaunchTile } from '@av/client';
import * as assets from './assets';
import { createHeldResponder } from './worker';
import { VECTOR_TILEJSON_URL } from './sources';
import { createPack, syncPack, type PackDownloadDeps } from './download';
import { syncBuildLaunches } from './launches';
import type { OptionalSyncContext } from './optional';
import { ASSET_CACHE, buildCache, openPackStore, type PackStore } from './store';

const ORIGIN = 'https://app.test', ROOT = `${API}/v1/models/gfs/runs/${A}`;
/** Two launches sharing a z8 tile, one in the next tile, one outside the area, all in the area's first populated z6 site tile. */
const LAUNCHES: Array<[number, number]> = [[45.5, 6.5], [45.51, 6.51], [45.5, 7.1], [46.3, 6.5]];
const AREA: [number, number, number, number] = [6, 45, 7.5, 46.2];
const tileOf = ([lat, lon]: [number, number]) => { const { x, y } = launchTileAt(lat, lon); return x << 8 | y; };
const pathOf = (a: number) => `${ROOT}/launches/8/${a >> 8}/${a & 255}`;
const inside = [...new Set(LAUNCHES.slice(0, 3).map(tileOf))];

/** A site tile as `pnpm sites:build` writes it: 1e-5° integers, each the difference from the previous row. */
function siteRecord(points: ReadonlyArray<[number, number]>) {
  const e5 = points.map(([lat, lon]) => [Math.round(lat * 1e5), Math.round(lon * 1e5)] as const);
  return { pge: { name: points.map((_, i) => `Launch ${i}`), lat: e5.map(([lat], i) => lat - (e5[i - 1]?.[0] ?? 0)), lon: e5.map(([, lon], i) => lon - (e5[i - 1]?.[1] ?? 0)) } };
}

function tileBytes(a: number, opts: { buildId?: string; sites?: string; frames?: readonly string[]; stray?: boolean } = {}): Uint8Array<ArrayBuffer> {
  const manifest = manifestOf(A), frames = opts.frames ?? manifest.frames.map(frame => frame.id);
  const points = LAUNCHES.filter(point => tileOf(point) === a);
  if (opts.stray) points.push(LAUNCHES[3]!);
  const n = points.length, hours = n * frames.length;
  const raw = encodeLaunchTile({
    model: manifest.model, buildId: opts.buildId ?? A, sites: opts.sites ?? SITE_TILES.version, frames, layers: ['precip-rate'], pge: n, osm: 0,
    latE5: Int32Array.from(points, ([lat]) => Math.round(lat * 1e5)), lonE5: Int32Array.from(points, ([, lon]) => Math.round(lon * 1e5)),
    groundM: new Float32Array(n), aloftMps: new Float32Array(hours), aloftFromDeg: new Float32Array(hours),
    values: [new Float32Array(hours).fill(3)], states: [new Uint8Array(hours)], marks: [new Uint8Array(hours).fill(1)]
  });
  const out = deflateRawSync(raw);
  return new Uint8Array(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength));
}

/** The area's site tiles, as the basemap stores them. */
async function storeSites(caches: ReturnType<typeof cacheStorage>) {
  const store = await caches.open(ASSET_CACHE);
  for (const key of assets.siteKeys(AREA)) await store.put(assets.siteUrl(ORIGIN, key), Response.json(siteRecord(LAUNCHES.filter(([lat, lon]) => siteTileAt(lat, lon) === key))));
}

async function context(answer: (url: string) => Response | Promise<Response>, records = true) {
  const caches = cacheStorage(), seen: string[] = [];
  let inFlight = 0, most = 0;
  if (records) await storeSites(caches);
  const ctx: OptionalSyncContext = {
    cache: await caches.open(buildCache(A)), assets: () => caches.open(ASSET_CACHE), origin: ORIGIN, root: ROOT,
    manifest: manifestOf(A) as unknown as OptionalSyncContext['manifest'], bounds: AREA,
    ask: async url => {
      seen.push(url); most = Math.max(most, ++inFlight);
      await new Promise(resolve => setTimeout(resolve, 5));
      try { return await answer(url); } finally { inFlight--; }
    }
  };
  return { ctx, caches, seen, most: () => most };
}

const serve = (url: string) => {
  const a = inside.find(tile => pathOf(tile) === url);
  return a === undefined ? Response.json({ title: 'no-launches' }, { status: 404 }) : new Response(tileBytes(a));
};

it('stores the z8 tiles of the area\'s launches inside the model, two at a time, and asks for none again', async () => {
  expect(inside.length).toBe(2);
  const { ctx, seen, most } = await context(serve);
  expect(await syncBuildLaunches({ ...ctx, modelBounds: [-180, -55, 180, 65] }, live)).toBe(true);
  expect(seen.sort()).toEqual(inside.map(pathOf).sort());
  expect(most()).toBeLessThanOrEqual(2);
  for (const a of inside) expect((await ctx.cache.match(pathOf(a)))?.headers.get('content-type')).toBe('application/octet-stream');
  seen.length = 0;
  expect(await syncBuildLaunches(ctx, live)).toBe(true);
  expect(seen).toEqual([]);
});

it('asks only for the tiles of launches inside the model', async () => {
  const { ctx, seen } = await context(serve);
  expect(await syncBuildLaunches({ ...ctx, modelBounds: [6, 45, 6.7, 46] }, live)).toBe(true);
  expect(seen).toEqual([pathOf(tileOf(LAUNCHES[0]!))]);
});

it('asks for nothing while the area\'s site tiles are not stored, and stays due', async () => {
  const { ctx, seen } = await context(serve, false);
  expect(await syncBuildLaunches(ctx, live)).toBe(false);
  expect(seen).toEqual([]);
});

it.each([
  ['another build', { buildId: 'other' }],
  ['other frames', { frames: ['f000'] }],
  ['a launch of another tile', { stray: true }]
])('keeps a tile of %s out of the cache without asking for it again within the run', async (_, opts) => {
  const { ctx } = await context(url => url === pathOf(inside[0]!) ? new Response(tileBytes(inside[0]!, opts)) : serve(url));
  expect(await syncBuildLaunches(ctx, live)).toBe(true);
  expect(await ctx.cache.match(pathOf(inside[0]!))).toBeUndefined();
  expect(await ctx.cache.match(pathOf(inside[1]!))).toBeDefined();
});

it('keeps bytes that do not decode out of the cache and stays due', async () => {
  const { ctx } = await context(url => url === pathOf(inside[0]!) ? new Response(Uint8Array.of(1, 2, 3)) : serve(url));
  expect(await syncBuildLaunches(ctx, live)).toBe(false);
  expect(await ctx.cache.match(pathOf(inside[0]!))).toBeUndefined();
});

it('leaves a tile of another site catalogue unstored without keeping the run due', async () => {
  const { ctx } = await context(url => new Response(tileBytes(inside.find(a => pathOf(a) === url)!, { sites: 'other' })));
  expect(await syncBuildLaunches(ctx, live)).toBe(true);
  expect(await ctx.cache.keys()).toEqual([]);
});

it('stops at the first launches-not-ready and stays due; a tile without launches is done', async () => {
  const notReady = await context(() => Response.json({ title: 'launches-not-ready' }, { status: 404 }));
  expect(await syncBuildLaunches(notReady.ctx, live)).toBe(false);
  // Two lanes: the first answer stops the other lane's next request.
  expect(notReady.seen.length).toBeLessThanOrEqual(2);
  const none = await context(() => Response.json({ title: 'no-launches' }, { status: 404 }));
  expect(await syncBuildLaunches(none.ctx, live)).toBe(true);
  const failed = await context(() => new Response(null, { status: 503 }));
  expect(await syncBuildLaunches(failed.ctx, live)).toBe(false);
});

it('stops when the device is full and stays due', async () => {
  const { ctx, seen } = await context(serve);
  const full = { ...ctx, cache: { ...ctx.cache, match: ctx.cache.match.bind(ctx.cache), put: () => Promise.reject(new DOMException('full', 'QuotaExceededError')) } as unknown as Cache };
  expect(await syncBuildLaunches(full, live)).toBe(false);
  expect(seen.length).toBeLessThanOrEqual(2);
});

describe('syncPack', () => {
  const network = createPackNetwork(VECTOR_TILEJSON_URL);
  let db: PackStore;
  beforeEach(async () => {
    vi.stubGlobal('CompressionStream', undefined);
    db = await openPackStore();
    vi.spyOn(assets, 'packAssets').mockReturnValue([]);
    // The basemap is mocked away, but the site tiles stay listed, so pruning keeps them as it does a real basemap's.
    vi.spyOn(assets, 'packAssetUrls').mockReturnValue(assets.siteKeys(AREA).map(key => assets.siteUrl(ORIGIN, key)));
  });
  afterEach(async () => {
    db.close();
    vi.restoreAllMocks();
    await new Promise(resolve => { indexedDB.deleteDatabase('av-packs').onsuccess = resolve; });
  });
  const deps = (fetchImpl: typeof fetch, caches: ReturnType<typeof cacheStorage>): PackDownloadDeps =>
    ({ api: API, origin: ORIGIN, airspaceTag: '', store: db, caches, fetch: fetchImpl, now: () => NOW, busyMs: 0 });

  it('keeps launch tiles and XC tiles due on their own, and tops each up without fetching the forecast again', async () => {
    const caches = cacheStorage();
    await storeSites(caches);
    let launchesReady = false, xcReady = false;
    const net = network({ buildId: A, area: { bounds: AREA, detail: [] } });
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/launches/8/')) return launchesReady ? serve(url) : Response.json({ title: 'launches-not-ready' }, { status: 404 });
      if (url.includes('/xc/')) return Response.json({ title: xcReady ? 'no-xc' : 'xc-not-ready' }, { status: 404 });
      return net.fetchImpl(input, init);
    };
    const pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: AREA }, NOW);
    const sync = () => syncPack(deps(fetchImpl, caches), pack.id, live);
    const first = await sync();
    expect(first).toMatchObject({ whole: true, builds: [{ buildId: A, held: true, pendingOptional: { xc: true, launches: true } }] });

    xcReady = true;
    const forecast = net.seen.length;
    const second = await sync();
    expect(second.builds[0]!.pendingOptional).toEqual({ launches: true });
    expect(second.whole).toBe(true);

    launchesReady = true;
    const third = await sync();
    expect(third.builds[0]!.pendingOptional).toBeUndefined();
    expect(net.seen.slice(forecast).filter(url => url.includes('/data/'))).toEqual([]);
    // Offline, the service worker answers the stored tiles, which read as the run's launches.
    const held = createHeldResponder({ store: async () => db, caches, fetch: async () => { throw new TypeError('Failed to fetch'); }, now: () => NOW });
    for (const a of inside) {
      const res = await held.respond(new Request(pathOf(a)), new URL(pathOf(a)));
      expect(res.status).toBe(200);
      const tile = await readLaunchTile(res, live);
      expect(tile.latE5.length).toBe(LAUNCHES.filter(point => tileOf(point) === a).length);
    }
  });

  it('keeps the area whole when the sync stops while launch tiles download', async () => {
    const caches = cacheStorage(), stop = new AbortController();
    await storeSites(caches);
    const net = network({ buildId: A, area: { bounds: AREA, detail: [] } });
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/launches/8/')) {
        stop.abort();
        return Promise.reject(new DOMException('stopped', 'AbortError'));
      }
      return net.fetchImpl(input, init);
    };
    const pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: AREA }, NOW);
    await expect(syncPack(deps(fetchImpl, caches), pack.id, stop.signal)).rejects.toThrow();
    expect(await db.get('packs', pack.id)).toMatchObject({ whole: true, map: true, builds: [{ buildId: A, held: true, pendingOptional: { launches: true } }] });
  });

  it('clears launch tiles first while XC stays due', async () => {
    const caches = cacheStorage();
    await storeSites(caches);
    const net = network({ buildId: A, area: { bounds: AREA, detail: [] } });
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/launches/8/')) return serve(url);
      if (url.includes('/xc/')) return Response.json({ title: 'xc-not-ready' }, { status: 404 });
      return net.fetchImpl(input, init);
    };
    const pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: AREA }, NOW);
    const synced = await syncPack(deps(fetchImpl, caches), pack.id, live);
    expect(synced.builds[0]!.pendingOptional).toEqual({ xc: true });
  });

  it('ends the progress only once the launch tiles are stored', async () => {
    const caches = cacheStorage(), progress: number[] = [], during: number[] = [];
    await storeSites(caches);
    const net = network({ buildId: A, area: { bounds: AREA, detail: [] } });
    const fetchImpl: typeof fetch = async (input, init) => {
      const url = String(input);
      if (url.includes('/launches/8/')) { during.push(progress.at(-1)!); return serve(url); }
      return net.fetchImpl(input, init);
    };
    const pack = await createPack(db, { id: 'alps', name: 'Alps', bounds: AREA }, NOW);
    await syncPack(deps(fetchImpl, caches), pack.id, live, ({ done, total }) => progress.push(done / total));
    expect(during).toHaveLength(inside.length);
    for (const fraction of during) expect(fraction).toBeLessThan(1);
    expect(progress.at(-1)).toBe(1);
  });
});
