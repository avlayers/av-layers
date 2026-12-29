import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { GeographicBounds } from '@av/contracts/geometry';
import { encodeRoutePack, joinRoutePacks, ROUTE_LAYERS, ROUTE_NATIVE_LAYERS, ROUTE_PACK_SIDE, routePackCells, routePackDays, routePackLayout, routePackNativeCells, routePackSurface, type RoutePack } from '@av/contracts/route-pack';
import { ApiClient, InvalidApiResponseError, routePackValues } from '@av/client';
import { packTiles } from '@av/client/pack-plan';
import { routePackReads } from '../../../../../packages/client/src/client-route';
import { renderedFrames } from '@av/contracts/publication';
import { fixturePointBuild, fixturePointSample, fixtureProfileBuild, fixtureProfileResponse, outlookPointBuild } from '~tests/client-point-fixture';
import { fixtureBuild, fixtureLatest, fixtureManifestV5 } from '~tests/forecast-fixture';
import { A, API, BOUNDS, cacheStorage, createPackNetwork, gridsOf, layoutOf, live, manifestOf, manifests, NOW, routePackBytes, sha } from '~tests/pack-download-fixture';
import { fromPack, heldRouteHorizon } from './held-parent';
import { createHeldResponder } from '../../sw/held';
import { MISS_HEADER } from '../../platform/discovery';
import * as assets from './pack-assets';
import { VECTOR_TILEJSON_URL } from '../map/basemap';
import { createPack, deletePack, syncPack, type PackDownloadDeps } from './pack-download';
import { createEstimator } from './pack-estimate';
import { routePackBounds } from './pack-ids';
import { hasValidRoutePack, ROUTE_STORED_RATIO, routePackUrls } from './pack-route';
import { createPacks } from './packs';
import { buildCache, heldBuilds, openPackStore, PackQuotaError, packWhole, type PackStore } from './pack-store';

vi.mock('../../app/services', () => ({ get apiBaseUrl() { return API; } }));
vi.mock('../airspace/airspace-release', () => ({ AIRSPACE_TAG: '', AIRSPACE_MIN_ZOOM: 7 }));

const network = createPackNetwork(VECTOR_TILEJSON_URL);
let db: PackStore;
// Chunks stored raw: deflate belongs to pack-store.test and the resume case in pack-download-forecast.
beforeEach(async () => {
  vi.stubGlobal('CompressionStream', undefined);
  db = await openPackStore();
  // pack-download-assets exercises the basemap and terrain pyramids.
  vi.spyOn(assets, 'packAssets').mockReturnValue([]);
  vi.spyOn(assets, 'packAssetUrls').mockReturnValue([]);
});
afterEach(async () => { db.close(); await new Promise(resolve => { indexedDB.deleteDatabase('av-packs').onsuccess = resolve; }); });
const deps = (fetchImpl: typeof fetch, caches = cacheStorage()): PackDownloadDeps & { caches: ReturnType<typeof cacheStorage> } => ({ api: API, origin: 'https://app.test', store: db, caches, fetch: fetchImpl, now: () => NOW, busyMs: 0 });

async function expectColdRead(caches: CacheStorage, manifest: ReturnType<typeof manifestOf>, at: { lat: number; lon: number }) {
  vi.stubGlobal('caches', caches);
  const clock = vi.spyOn(Date, 'now').mockReturnValue(NOW);
  try {
    const child = { ...fixtureBuild(), manifest: { ...manifest, source: { ...manifest.source, forcingModel: 'gfs' } } };
    const unknown = { model: 'GFS', child: 'WRF', state: 'unknown' as const, cycle: null, forcing: null, exactForcing: false, gustType: '', assessment: null };
    const point = { ...at, validMs: Date.parse(manifest.frames[0]!.validTime) };
    const read = await fromPack(child, [point, { ...point, lat: 46 }, { ...point, validMs: point.validMs + 1 }], [unknown, unknown, unknown], live);
    expect(read[0]?.assessment?.rain.state).toBe('value');
    expect(read.slice(1)).toEqual([unknown, unknown]);
  } finally { clock.mockRestore(); vi.unstubAllGlobals(); }
}

it('asks for the planner\'s data several packs at a time, stores each under its own URL, and one at a time from an API that cannot', async () => {
  const stored = async (caches: ReturnType<typeof cacheStorage>, urls: string[]) => { const cache = await caches.open(buildCache(A)); return Promise.all(urls.map(async url => { const hit = await cache.match(url); return hit ? [...new Uint8Array(await hit.arrayBuffer())] : null; })); };
  const area = { bounds: [2, 41, 11, 50] as GeographicBounds, detail: [] as GeographicBounds[] }, wide = { id: 'wide', name: 'Wide', bounds: area.bounds };
  const net = network({ buildId: A, routePacks: true, area }), env = deps(net.fetchImpl), pack = await createPack(db, wide, NOW);
  expect((await syncPack(env, pack.id, live)).whole).toBe(true);
  const together = net.seen.filter(url => url.includes('/route-packs?')), blocks = together.flatMap(url => { const [, list, day] = /blocks=([\d,;]+)&day=(\d+)(?:&version=2)?$/.exec(url)!; return list!.split(';').map(block => `${API}/v1/models/gfs/runs/${A}/route-pack?block=${block}&day=${day}&version=2`); });
  // Every request for several names at least two, and only the one left over of the run's day is asked for alone.
  expect(together.length).toBeGreaterThan(0);
  expect(blocks.length).toBeGreaterThanOrEqual(together.length * 2);
  const left = net.seen.filter(url => url.includes('/route-pack?'));
  expect(left.length).toBeLessThanOrEqual(1);
  blocks.push(...left);
  expect(new Set(blocks).size).toBe(blocks.length);
  // What the planner asks for by one block and day is what the API answers for it alone.
  const bodies = blocks.map(url => { const [, block, day] = /block=(\d+,\d+)&day=(\d+)(?:&version=2)?$/.exec(url)!; return [...routePackBytes(A, block!, day!)]; });
  expect(await stored(env.caches, blocks)).toEqual(bodies);
  // A second download asks for none of it.
  const again = network({ buildId: A, routePacks: true, area });
  await syncPack({ ...env, fetch: again.fetchImpl }, pack.id, live);
  expect(again.seen.filter(url => url.includes('route-pack'))).toEqual([]);
  await deletePack(env, pack.id);
  // An API without the route is asked once, then for each pack alone: the same packs are stored.
  const old = network({ buildId: A, routePacks: false, area }), older = deps(old.fetchImpl), second = await createPack(db, wide, NOW);
  expect((await syncPack(older, second.id, live)).whole).toBe(true);
  expect(old.seen.filter(url => url.includes('/route-packs?')).length).toBeLessThanOrEqual(16);
  expect(new Set(old.seen.filter(url => url.includes('/route-pack?')))).toEqual(new Set(blocks));
  expect(await stored(older.caches, blocks)).toEqual(bodies);
  // A busy API is not read as one without the route: each request it refused is asked for pack by pack, the next together again.
  await deletePack(older, second.id);
  let refused = 0;
  const busy = network({ buildId: A, routePacks: true, area, status: url => url.includes('/route-packs?') && refused < 4 && ++refused ? 503 : undefined }), busied = deps(busy.fetchImpl), third = await createPack(db, wide, NOW);
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const result = syncPack(busied, third.id, live);
    for (let turn = 0; turn < 60; turn++) await vi.advanceTimersByTimeAsync(1_000);
    expect((await result).whole).toBe(true);
  } finally { vi.useRealTimers(); }
  expect(await stored(busied.caches, blocks)).toEqual(bodies);
  expect(busy.seen.filter(url => url.includes('/route-packs?')).length).toBeGreaterThan(4);
  // An answer whose packs are not the blocks asked for, in their order, is not stored.
  await deletePack(busied, third.id);
  const wrong = network({ buildId: A, routePacks: 'swapped', area }), fourth = await createPack(db, wide, NOW);
  await expect(syncPack(deps(wrong.fetchImpl), fourth.id, live)).rejects.toThrow('Wrong route pack');
}, 30_000);

it('holds the planner\'s data for the map days and a saved place\'s forecast to the last outlook frame', async () => {
  const C = '20261030T000000Z-22222222-2222-4222-8222-222222222222', { frames, mapFrameCount } = outlookPointBuild().manifest;
  const manifest = manifests.set(C, fixtureManifestV5({ buildId: C, mapData: { sha256: sha, bytes: 100 }, frames, mapFrameCount })).get(C)!;
  const net = network({ buildId: C, routePacks: false }), env = deps(net.fetchImpl), launch = { lat: 45.5, lon: 6.5 };
  const pack = await createPack(db, { id: 'outlook', name: 'Outlook', bounds: BOUNDS, points: [launch] }, NOW);
  expect((await syncPack(env, pack.id, live)).whole).toBe(true);
  const grid = routePackSurface(manifest.surfaces)!.grid, days = routePackDays(renderedFrames(manifest), grid);
  expect(days.length).toBeLessThan(routePackDays(manifest.frames, grid).length);
  const asked = new Set(net.seen.filter(url => url.includes('/route-pack?')).map(url => Number(/&day=(\d+)/.exec(url)![1])));
  expect(asked).toEqual(new Set(days.keys()));
  const sampled = new Set(net.seen.filter(url => url.includes('/sample?')).flatMap(url => new URL(url).searchParams.get('frame')!.split(',')));
  expect(sampled).toEqual(new Set(frames.map(frame => frame.id)));
});

it('holds the planner\'s data under a route, and keeps serving a moved pack while its new area downloads', async () => {
  const net = network({ buildId: A }), env = deps(net.fetchImpl), line = [{ lat: 45.2, lon: 6.2 }, { lat: 45.8, lon: 6.8 }];
  const pack = await createPack(db, { id: 'route', name: 'Route', bounds: BOUNDS, line }, NOW);
  await syncPack(env, pack.id, live);
  const build = fixtureBuild({ buildId: A, mapData: { sha256: sha, bytes: 100 } }, API), frame = build.manifest.frames.at(-1)!.id;
  const along = Array.from({ length: 401 }, (_, step) => ({ lat: 45.2 + 0.6 * step / 400, lon: 6.2 + 0.6 * step / 400 }));
  const wanted = routePackReads(build, along.map(point => ({ ...point, frame }))).packs;
  expect(wanted.length).toBeGreaterThan(0);
  for (const { block, day } of wanted) expect(net.seen).toContain(`${API}/v1/models/gfs/runs/${A}/route-pack?block=${block[0]},${block[1]}&day=${day}&version=2`);

  // A route across 180° goes the short way: its blocks are held, not a band around the globe.
  const far = network({ buildId: A }), seam = [{ lat: 10, lon: 179.6 }, { lat: 10.4, lon: -179.6 }];
  const across = await createPack(db, { id: 'seam', name: 'Seam', bounds: [179, 9, -179, 11], line: seam }, NOW);
  await syncPack(deps(far.fetchImpl), across.id, live);
  const crossing = routePackReads(build, Array.from({ length: 401 }, (_, step) => ({ lat: 10 + 0.4 * step / 400, lon: ((179.6 + 0.8 * step / 400 + 180) % 360) - 180, frame }))).packs;
  expect(far.seen.filter(url => url.includes('route-pack')).length).toBeLessThan(20);
  expect(crossing.length).toBeGreaterThan(0);
  for (const { block, day } of crossing) expect(far.seen).toContain(`${API}/v1/models/gfs/runs/${A}/route-pack?block=${block[0]},${block[1]}&day=${day}&version=2`);
  await deletePack(deps(far.fetchImpl), across.id);

  await db.put('packs', { ...(await db.get('packs', pack.id))!, bounds: [6, 45, 8, 46], moved: true, covered: BOUNDS });
  expect([...(await heldBuilds(db, NOW)).builds.keys()]).toEqual([A]);
  const wider = network({ buildId: A }), during: string[][] = [];
  let seen = false;
  const watched = (async (input: RequestInfo | URL, init?: RequestInit) => {
    if (/\/data\/[^/]+\/[a-z0-9-]+\/\d/.test(String(input)) && !seen) { seen = true; during.push([...(await heldBuilds(db, NOW)).builds.keys()]); }
    return wider.fetchImpl(input, init);
  }) as typeof fetch;
  const moved = await syncPack({ ...env, fetch: watched }, pack.id, live);
  expect(during).toEqual([[A]]);
  expect(moved).toMatchObject({ moved: false, builds: [{ buildId: A, held: true }] });
  expect(moved.covered).toBeUndefined();
  expect(wider.seen.some(url => /\/data\/[^/]+\/[a-z0-9-]+\/\d/.test(url))).toBe(true);
});

it('keeps a moved pack moved, on its old box, while the run it holds is of a model the catalog lists as unavailable', async () => {
  const env = deps(network({ buildId: A }).fetchImpl), pack = await createPack(db, { id: 'route', name: 'Route', bounds: BOUNDS }, NOW);
  await syncPack(env, pack.id, live);
  await db.put('packs', { ...(await db.get('packs', pack.id))!, bounds: [12, 45, 13, 46], moved: true, whole: false, covered: BOUNDS });
  const down = network({ buildId: A, catalog: [{ model: 'gfs', available: false, bounds: [-180, -55, 180, 65] }] });
  const after = await syncPack({ ...env, fetch: down.fetchImpl }, pack.id, live);
  expect(after).toMatchObject({ moved: true, whole: false, covered: BOUNDS, builds: [{ buildId: A, held: true }] });
  expect(packWhole(after, NOW)).toBe(false);
  // Back in the catalog: the run is planned for the new area and the move completes.
  const back = await syncPack({ ...env, fetch: network({ buildId: A }).fetchImpl }, pack.id, live);
  expect(back).toMatchObject({ moved: false, whole: true });
  expect(back.covered).toBeUndefined();
});

it('falls back to legacy route-pack URLs when an older API rejects version=2, serves them offline in a new held instance, and skips replacement downloads on resync (#1622)', async () => {
  const net = network({ buildId: A, routePacks: true });
  const legacyApi: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('version=2')) return Response.json({ title: 'invalid-query', detail: 'Unknown query parameter: version' }, { status: 400 });
    return net.fetchImpl(input, init);
  };
  const env = deps(legacyApi), pack = await createPack(db, { id: 'legacy', name: 'Legacy', bounds: BOUNDS }, NOW);
  expect((await syncPack(env, pack.id, live)).whole).toBe(true);

  const root = `${API}/v1/models/gfs/runs/${A}`;
  const planned = routePackUrls(root, manifestOf(A), { bounds: BOUNDS }, NOW).reads;
  expect(planned.length).toBeGreaterThan(0);

  const cacheMap = env.caches.stores.get(buildCache(A))!;
  const keys = [...cacheMap.keys()].filter(key => key.includes('/route-pack'));
  expect(keys.length).toBe(planned.length);
  expect(keys.every(key => !key.includes('version=2') && !key.includes('%2C') && /block=\d+,\d+&day=\d+$/.test(key))).toBe(true);

  // Exercise every real planned v2 URL through a brand-new offline held responder instance.
  const offlineHeld = createHeldResponder({ store: async () => db, caches: env.caches, fetch: async () => { throw new TypeError('Failed to fetch'); }, now: () => NOW });
  for (const read of planned) {
    const response = await offlineHeld.respond(new Request(read.url), new URL(read.url));
    expect(response.status, read.url).toBe(200);
    expect(response.headers.get('x-av-device'), read.url).toBe('1');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(routePackBytes(A, read.block, String(read.day), 1));
  }

  // Repeat sync with valid literal legacy hits requires zero replacement route-pack downloads (even against a v2-capable API).
  const resyncNet = network({ buildId: A, routePacks: true });
  expect((await syncPack({ ...env, fetch: resyncNet.fetchImpl }, pack.id, live)).whole).toBe(true);
  expect(resyncNet.seen.filter(url => url.includes('route-pack'))).toEqual([]);

  // Escaped legacy keys (%2C) stored in cache also satisfy offline reads, repeat sync, and incremental estimation with zero replacement downloads.
  for (const key of keys) {
    const entry = cacheMap.get(key)!;
    cacheMap.delete(key);
    cacheMap.set(key.replace(',', '%2C'), entry);
  }
  const escapedHeld = createHeldResponder({ store: async () => db, caches: env.caches, fetch: async () => { throw new TypeError('Failed to fetch'); }, now: () => NOW });
  for (const read of planned) {
    const response = await escapedHeld.respond(new Request(read.url), new URL(read.url));
    expect(response.status, read.url).toBe(200);
    expect(response.headers.get('x-av-device'), read.url).toBe('1');
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(routePackBytes(A, read.block, String(read.day), 1));
  }
  const escapedResyncNet = network({ buildId: A, routePacks: true });
  expect((await syncPack({ ...env, fetch: escapedResyncNet.fetchImpl }, pack.id, live)).whole).toBe(true);
  expect(escapedResyncNet.seen.filter(url => url.includes('route-pack'))).toEqual([]);

  // Even when holds() returns false and downloadBuild enters routePackWork, cached escaped legacy hits skip re-downloading.
  cacheMap.delete(`${root}/data-layout`);
  const repairNet = network({ buildId: A, routePacks: true });
  expect((await syncPack({ ...env, fetch: repairNet.fetchImpl }, pack.id, live)).whole).toBe(true);
  expect(repairNet.seen.filter(url => url.includes('route-pack'))).toEqual([]);

  const estimate = createEstimator({ api: API, fetch: network({ buildId: A, routePacks: true }).fetchImpl, caches: env.caches, store: db, now: () => NOW });
  expect((await estimate({ bounds: BOUNDS, detail: [] }, live)).route).toBe(0);
});

it('oversized v2 batch 400 falls back to single v2 packs without v1 downgrade', async () => {
  // Wide bounds span multiple route-pack blocks per day so downloadBuild attempts /route-packs batching.
  const wideBounds: GeographicBounds = [2, 41, 11, 50];
  const net = network({ buildId: A, routePacks: true, area: { bounds: wideBounds, detail: [] } });
  const batch400: typeof fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/route-packs?')) {
      net.seen.push(url);
      return Response.json({ title: 'invalid-parameter', detail: 'Route pack batch 552960 exceeds 524288 bytes' }, { status: 400 });
    }
    return net.fetchImpl(input, init);
  };
  const env = deps(batch400), pack = await createPack(db, { id: 'oversized-v2', name: 'Wide', bounds: wideBounds }, NOW);
  expect((await syncPack(env, pack.id, live)).whole).toBe(true);

  const batchRequests = net.seen.filter(url => url.includes('/route-packs?'));
  const singleRequests = net.seen.filter(url => url.includes('/route-pack?'));
  expect(batchRequests.length).toBeGreaterThan(0);
  // Once 400 invalid-parameter sets together = false, subsequent groups stop attempting /route-packs (at most EXTRA_LANES in flight).
  expect(batchRequests.length).toBeLessThanOrEqual(3);
  expect(singleRequests.length).toBeGreaterThan(1);
  // Neither batch nor fallback single requests downgrade version=2 to legacy v1.
  expect(batchRequests.every(url => url.includes('version=2'))).toBe(true);
  expect(singleRequests.every(url => url.includes('version=2'))).toBe(true);
  const keys = [...(env.caches.stores.get(buildCache(A))?.keys() ?? [])].filter(key => key.includes('/route-pack'));
  expect(keys.length).toBe(singleRequests.length);
  expect(keys.every(key => key.includes('version=2'))).toBe(true);
});

it('downloads route turnpoint forecasts so /sample and /profile resolve offline without 404', async () => {
  const pinned = fixtureProfileBuild({ frameHours: [3, 6, 9], layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate'] });
  const buildId = pinned.manifest.buildId, prev = manifests.get(buildId);
  const manifest = manifests.set(buildId, { ...pinned.manifest, mapData: { sha256: sha, bytes: 100 } }).get(buildId)!;
  const root = `${API}/v1/models/gfs/runs/${buildId}`;
  const rawRoute = [{ lat: 45.23456789123, lon: 6.23456789123 }, { lat: 45.51234567891, lon: 6.51234567891 }, { lat: 45.84321098765, lon: 6.84321098765 }];
  const route = rawRoute.map(({ lat, lon }) => ({ lat: Math.round(lat * 1e5) / 1e5, lon: Math.round(lon * 1e5) / 1e5 }));
  const caches = cacheStorage();
  const net = network({ buildId, area: { bounds: [5.5, 44.5, 7.5, 46.5], detail: route.map(({ lat, lon }) => [lon - 0.1, lat - 0.1, lon + 0.1, lat + 0.1]) } });

  const packs = createPacks({ api: API, origin: 'https://app.test', store: async () => db, caches, fetch: net.fetchImpl, now: () => NOW });
  try {
    await packs.sync({ launches: [], recent: [], route });
    const routePack = packs.state.value.packs.find(pack => pack.id === 'route')!;
    expect(routePack.whole).toBe(true);
    expect(routePack.points).toEqual(route);
    await expectColdRead(caches, manifest, route[0]!);

    const sampleAsked = net.seen.find(url => url.includes('/sample?'))!;
    const profileAsked = net.seen.find(url => url.includes('/profile?'))!;
    expect(sampleAsked).toBeDefined();
    expect(profileAsked).toBeDefined();

    const sampleLayers = new URL(sampleAsked).searchParams.get('layers')!.split(',').slice(0, 2);
    const profileLayers = new URL(profileAsked).searchParams.get('layers')!.split(',').slice(0, 2);
    const frames = manifest.frames.slice(0, 2).map(frame => frame.id);

    // Offline: querying at the original unrounded RouteEditor floats resolves both /sample and /profile with 200 (not 404).
    const held = createHeldResponder({ store: async () => db, caches, fetch: async () => { throw new TypeError('Failed to fetch'); }, now: () => NOW });
    for (const [index, tp] of rawRoute.entries()) {
      const storedTp = route[index]!;
      const sampleUrl = `${root}/sample?lat=${tp.lat}&lon=${tp.lon}&frame=${frames.join('%2C')}&layers=${sampleLayers.join('%2C')}`;
      const sampleRes = await held.respond(new Request(sampleUrl), new URL(sampleUrl));
      expect(sampleRes.status).toBe(200);
      const expectedSampleUrl = `${root}/sample?lat=${storedTp.lat}&lon=${storedTp.lon}&frame=${frames.join('%2C')}&layers=${sampleLayers.join('%2C')}`;
      expect(await sampleRes.json()).toEqual(fixturePointSample({ manifest, templates: {}, expiresAtMs: Date.parse(manifest.expiresAt) }, expectedSampleUrl));

      const profileUrl = `${root}/profile?lat=${tp.lat}&lon=${tp.lon}&frame=${frames.join('%2C')}&layers=${profileLayers.join('%2C')}`;
      const profileRes = await held.respond(new Request(profileUrl), new URL(profileUrl));
      expect(profileRes.status).toBe(200);
      const expectedProfileUrl = `${root}/profile?lat=${storedTp.lat}&lon=${storedTp.lon}&frame=${frames.join('%2C')}&layers=${profileLayers.join('%2C')}`;
      expect(await profileRes.json()).toEqual(fixtureProfileResponse({ manifest, templates: {}, expiresAtMs: Date.parse(manifest.expiresAt) }, expectedProfileUrl));
    }
    // An unstored point off the route still returns 404 offline.
    const offRoute = `${root}/sample?lat=45.9&lon=6.9&frame=${frames.join('%2C')}&layers=${sampleLayers.join('%2C')}`;
    expect((await held.respond(new Request(offRoute), new URL(offRoute))).status).toBe(404);
  } finally {
    packs.dispose();
    if (prev) manifests.set(buildId, prev);
    else manifests.delete(buildId);
  }
});

it('withholds whole when route blocks 404 and repairs only missing route blocks on resync', async () => {
  const caches = cacheStorage();
  const line = [{ lat: 45.2, lon: 6.2 }, { lat: 45.8, lon: 6.8 }];
  const missingRouteNet = network({ buildId: A, routePacks: 'none' });
  const pack = await createPack(db, { id: 'route', name: 'Route', bounds: BOUNDS, line }, NOW);
  const incomplete = await syncPack(deps(missingRouteNet.fetchImpl, caches), pack.id, live);

  expect(incomplete.whole).toBe(false);
  expect(packWhole(incomplete, NOW)).toBe(false);
  expect(incomplete.builds[0]!.held).toBe(true);
  expect(incomplete.builds[0]!.missing?.route?.length).toBeGreaterThan(0);
  expect(incomplete.builds[0]!.missing?.lift).toBeUndefined();

  // Re-syncing the same buildId fetches ONLY the missing route blocks (zero tile, /series, or descriptor requests).
  const repairNet = network({ buildId: A, routePacks: true });
  const repaired = await syncPack(deps(repairNet.fetchImpl, caches), pack.id, live);
  expect(repaired.whole).toBe(true);
  expect(packWhole(repaired, NOW)).toBe(true);
  expect(repaired.builds[0]!.missing).toBeUndefined();
  expect(repairNet.seen.some(url => url.includes('/route-pack'))).toBe(true);
  expect(repairNet.seen.some(url => /\/data\/[^/]+/.test(url))).toBe(false);
  expect(repairNet.seen.some(url => url.includes('/series'))).toBe(false);
  await deletePack(deps(repairNet.fetchImpl, caches), pack.id);
});

it('completes 150 km fine-grid boxes with full route horizon across icon-ch1, icon-ch2, rrfs, and wrf-va-1km (#1692)', async () => {
  const cycle = '2026-10-30T00:00:00.000Z', cycleMs = Date.parse(cycle);
  const hourly = (hours: number) => Array.from({ length: hours + 1 }, (_, h) => ({
    id: `f${String(h).padStart(3, '0')}`,
    validTime: new Date(cycleMs + h * 3_600_000).toISOString(),
    intervalStart: new Date(cycleMs + Math.max(0, h - 1) * 3_600_000).toISOString(),
    intervalEnd: new Date(cycleMs + h * 3_600_000).toISOString()
  }));
  const boxKm = (lat: number, lon: number, km: number): GeographicBounds => {
    const halfLat = (km / 2) / 111.32;
    const halfLon = (km / 2) / (111.32 * Math.cos(lat * Math.PI / 180));
    return [lon - halfLon, lat - halfLat, lon + halfLon, lat + halfLat];
  };
  const cases = [
    { model: 'icon-ch1' as const, buildId: '20261030T000000Z-55555555-5555-4555-8555-555555555551', hours: 33, bounds: boxKm(46.5, 8.2, 150) },
    { model: 'icon-ch2' as const, buildId: '20261030T000000Z-55555555-5555-4555-8555-555555555552', hours: 72, bounds: boxKm(46.5, 8.2, 150) },
    { model: 'rrfs' as const, buildId: '20261030T000000Z-55555555-5555-4555-8555-555555555553', hours: 84, bounds: boxKm(38.9, -78.2, 150) },
    { model: 'wrf-va-1km' as const, buildId: '20261030T000000Z-55555555-5555-4555-8555-555555555554', hours: 72, bounds: boxKm(38.9, -78.2, 150) }
  ];
  for (const { model, buildId, hours, bounds } of cases) {
    const manifest = fixtureManifestV5({
      model,
      buildId,
      cycle,
      expiresAt: '2026-11-05T00:00:00.000Z',
      mapData: { sha256: sha, bytes: 100 },
      frames: hourly(hours),
      layers: [...ROUTE_LAYERS]
    });
    const root = `${API}/v1/models/${model}/runs/${buildId}`;
    const plan = routePackUrls(root, manifest, { bounds }, NOW);
    expect(plan.reads.length, model).toBeGreaterThan(0);
    expect(plan.reads.length, model).toBeLessThanOrEqual(512);
    expect(plan.routeDays, model).toBeUndefined();

    // Sync end-to-end and verify whole: true and no routeDays cap.
    const caches = cacheStorage();
    const layout = layoutOf(manifest), grids = gridsOf(manifest), tiles = packTiles(layout, grids, bounds);
    const fetchImpl = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      if (url === `${API}/v1/catalog`) return Response.json({ models: [{ model, available: true, nominalDxMeters: 1_500, bounds, latestBuildId: buildId }] });
      if (url === `${API}/v1/models/${model}/latest?expand=manifest`) return Response.json(fixtureLatest(manifest, API));
      if (url === `${root}/data-layout`) return Response.json(layout);
      const batch = /\/data\/([^/]+)\/pack\?spans=(.+)$/.exec(url);
      if (url.startsWith(root) && batch) {
        const spans = batch[2]!.split(',').map(item => /^([a-z0-9-]+):(\d+)(?:-(\d+))?$/.exec(item)!);
        const total = spans.reduce((sum, item) => sum + (Number(item[3] ?? item[2]) - Number(item[2]) + 1) * tiles.find(t => t.kind === item[1])!.bytes, 0);
        return new Response(new Uint8Array(total).fill(1));
      }
      const chunk = /\/data\/([^/]+)\/([a-z0-9-]+)\/(\d+)(?:-(\d+))?$/.exec(url);
      if (url.startsWith(root) && chunk) {
        const count = Number(chunk[4] ?? chunk[3]) - Number(chunk[3]) + 1;
        return new Response(new Uint8Array(count * tiles.find(t => t.kind === chunk[2])!.bytes).fill(1));
      }
      if (url.startsWith(`${root}/data/`)) return Response.json({ frame: url });
      const alone = /\/route-pack\?block=(\d+,\d+)&day=(\d+)(&version=2)?$/.exec(url);
      if (url.startsWith(root) && alone) return new Response(routePackBytes(buildId, alone[1]!, alone[2]!, alone[3] ? 2 : 1, manifest));
      const together = /\/route-packs\?blocks=([\d,;]+)&day=(\d+)(&version=2)?$/.exec(url);
      if (url.startsWith(root) && together) return new Response(joinRoutePacks(together[1]!.split(';').map(block => routePackBytes(buildId, block, together[2]!, together[3] ? 2 : 1, manifest))));
      if (url === VECTOR_TILEJSON_URL) return Response.json({ tiles: ['https://tiles.test/v1/{z}/{x}/{y}.pbf'], maxzoom: 14 });
      if (url.startsWith(API)) return new Response(null, { status: 404 });
      return new Response('asset');
    }) as unknown as typeof fetch;

    const estimate = createEstimator({ api: API, fetch: fetchImpl, caches, store: db, now: () => NOW });
    const est = await estimate({ bounds, detail: [] }, live);
    expect(est.route, model).toBeGreaterThan(0);
    expect(est.routeDays, model).toBeUndefined();

    const pack = await createPack(db, { id: `box-${model}`, name: model, bounds }, NOW);
    const synced = await syncPack(deps(fetchImpl, caches), pack.id, live);
    expect(synced.whole, model).toBe(true);
    expect(packWhole(synced, NOW), model).toBe(true);
    expect(synced.builds[0]!.held, model).toBe(true);
    expect(synced.builds[0]!.missing, model).toBeUndefined();
    expect(synced.builds[0]!.routeDays, model).toBeUndefined();
    await deletePack(deps(fetchImpl, caches), pack.id);
  }
}, 30_000);

it('compresses stored route packs with deflate-raw and inflates them transparently offline (#1692)', async () => {
  vi.unstubAllGlobals();
  const caches = cacheStorage();
  const net = network({ buildId: A, routePacks: true });
  const pack = await createPack(db, { id: 'compressed-route', name: 'Alps', bounds: BOUNDS }, NOW);
  const synced = await syncPack(deps(net.fetchImpl, caches), pack.id, live);
  expect(synced.whole).toBe(true);

  const cache = caches.stores.get(buildCache(A))!;
  const routeEntry = [...cache.entries()].find(([url]) => url.includes('/route-pack?'))!;
  expect(routeEntry).toBeDefined();
  const [url, stored] = routeEntry;
  expect(stored.headers.get('x-av-enc')).toBe('deflate-raw');
  expect(stored.headers.get('content-encoding')).toBeNull();

  const [, block, day] = /block=(\d+,\d+)&day=(\d+)/.exec(url)!;
  const expected = routePackBytes(A, block!, day!);
  const held = createHeldResponder({ store: async () => db, caches, fetch: async () => { throw new TypeError('Failed to fetch'); }, now: () => NOW });
  const served = await held.respond(new Request(url), new URL(url));
  expect(served.status).toBe(200);
  expect(served.headers.get('x-av-enc')).toBeNull();
  expect(new Uint8Array(await served.arrayBuffer())).toEqual(expected);
  await deletePack(deps(net.fetchImpl, caches), pack.id);
});

it('caps 250 km icon-ch2 cleanly across live 06Z/12Z/18Z/00Z cycles, skips overnight stubs, advances days, heals legacy builds, and still withholds whole on genuine 404s (#1692)', async () => {
  const cycle06 = '2026-10-30T06:00:00.000Z', cycle06Ms = Date.parse(cycle06), now06 = cycle06Ms + 30 * 60_000;
  const cycle12 = '2026-10-30T12:00:00.000Z', cycle12Ms = Date.parse(cycle12);
  const cycle18 = '2026-10-30T18:00:00.000Z', cycle18Ms = Date.parse(cycle18);
  const cycle00 = '2026-10-31T00:00:00.000Z', cycle00Ms = Date.parse(cycle00);
  const hourlyFrom = (baseMs: number, hours: number) => Array.from({ length: hours + 1 }, (_, h) => ({
    id: `f${String(h).padStart(3, '0')}`,
    validTime: new Date(baseMs + h * 3_600_000).toISOString(),
    intervalStart: new Date(baseMs + Math.max(0, h - 1) * 3_600_000).toISOString(),
    intervalEnd: new Date(baseMs + h * 3_600_000).toISOString()
  }));
  const lat = 46.5, lon = 8.2, halfLat = 125 / 111.32, halfLon = 125 / (111.32 * Math.cos(lat * Math.PI / 180));
  const bounds250: GeographicBounds = [lon - halfLon, lat - halfLat, lon + halfLon, lat + halfLat];
  const build06 = '20261030T060000Z-66666666-6666-4666-8666-666666666660';
  const build12 = '20261030T120000Z-66666666-6666-4666-8666-666666666661';
  const build18 = '20261030T180000Z-66666666-6666-4666-8666-666666666662';
  const build00 = '20261031T000000Z-66666666-6666-4666-8666-666666666663';
  const makeManifest = (buildId: string, cycle: string, baseMs: number) => fixtureManifestV5({
    model: 'icon-ch2',
    buildId,
    cycle,
    expiresAt: '2026-11-05T00:00:00.000Z',
    mapData: { sha256: sha, bytes: 100 },
    frames: hourlyFrom(baseMs, 72),
    layers: [...ROUTE_LAYERS]
  });
  const m06 = makeManifest(build06, cycle06, cycle06Ms);
  const m12 = makeManifest(build12, cycle12, cycle12Ms);
  const m18 = makeManifest(build18, cycle18, cycle18Ms);
  const m00 = makeManifest(build00, cycle00, cycle00Ms);

  // Live 06Z cycle holds Day 0 (full morning+afternoon flying day, no overnight skip).
  const plan06 = routePackUrls(`${API}/v1/models/icon-ch2/runs/${build06}`, m06, { bounds: bounds250 }, now06);
  expect(plan06.routeDays).toMatchObject({ held: 1, total: 4 });
  expect(plan06.routeDays!.fromMs).toBeUndefined();
  expect(plan06.routeDays!.throughMs).toBeGreaterThan(now06 + 18 * 3_600_000);
  expect(plan06.reads.length).toBeGreaterThan(240);
  expect(plan06.reads.length).toBeLessThanOrEqual(512);
  expect(new Set(plan06.reads.map(r => r.day))).toEqual(new Set([0]));
  const expectedStoredRouteBytes = plan06.reads.reduce((sum, read) => sum + read.bytes * ROUTE_STORED_RATIO, 0);
  expect(expectedStoredRouteBytes).toBeGreaterThan(15 * 1024 * 1024);
  expect(expectedStoredRouteBytes).toBeLessThanOrEqual(32 * 1024 * 1024);

  // Live 18Z and 00Z cycles skip the <= 9 h overnight stub and hold tomorrow's full flying day (Day 1) with fromMs set.
  for (const [manifest, atMs] of [[m18, cycle18Ms + 30 * 60_000], [m00, cycle00Ms + 30 * 60_000]] as const) {
    const stubPlan = routePackUrls(`${API}/v1/models/icon-ch2/runs/${manifest.buildId}`, manifest, { bounds: bounds250 }, atMs);
    expect(stubPlan.routeDays).toMatchObject({ held: 1, total: 4 });
    expect(stubPlan.routeDays!.fromMs).toBeGreaterThan(atMs);
    expect(stubPlan.routeDays!.throughMs! - stubPlan.routeDays!.fromMs!).toBeGreaterThanOrEqual(20 * 3_600_000);
    expect(new Set(stubPlan.reads.map(r => r.day))).toEqual(new Set([1]));
  }

  const makeFetch = (manifest: ReturnType<typeof makeManifest>, failBlock?: string) => {
    const seen: string[] = [];
    const root = `${API}/v1/models/icon-ch2/runs/${manifest.buildId}`;
    const layout = layoutOf(manifest), grids = gridsOf(manifest), tiles = packTiles(layout, grids, bounds250);
    const fetchImpl = (async (input: RequestInfo | URL): Promise<Response> => {
      const url = String(input);
      seen.push(url);
      if (url === `${API}/v1/catalog`) return Response.json({ models: [{ model: 'icon-ch2', available: true, nominalDxMeters: 2_200, bounds: bounds250, latestBuildId: manifest.buildId }] });
      if (url === `${API}/v1/models/icon-ch2/latest?expand=manifest`) return Response.json(fixtureLatest(manifest, API));
      if (url === `${root}/data-layout`) return Response.json(layout);
      const batch = /\/data\/([^/]+)\/pack\?spans=(.+)$/.exec(url);
      if (url.startsWith(root) && batch) {
        const spans = batch[2]!.split(',').map(item => /^([a-z0-9-]+):(\d+)(?:-(\d+))?$/.exec(item)!);
        const total = spans.reduce((sum, item) => sum + (Number(item[3] ?? item[2]) - Number(item[2]) + 1) * tiles.find(t => t.kind === item[1])!.bytes, 0);
        return new Response(new Uint8Array(total).fill(1));
      }
      const chunk = /\/data\/([^/]+)\/([a-z0-9-]+)\/(\d+)(?:-(\d+))?$/.exec(url);
      if (url.startsWith(root) && chunk) {
        const count = Number(chunk[4] ?? chunk[3]) - Number(chunk[3]) + 1;
        return new Response(new Uint8Array(count * tiles.find(t => t.kind === chunk[2])!.bytes).fill(1));
      }
      if (url.startsWith(`${root}/data/`)) return Response.json({ frame: url });
      const alone = /\/route-pack\?block=(\d+,\d+)&day=(\d+)(&version=2)?$/.exec(url);
      if (url.startsWith(root) && alone) {
        if (failBlock && alone[1] === failBlock) return new Response(null, { status: 404 });
        return new Response(routePackBytes(manifest.buildId, alone[1]!, alone[2]!, alone[3] ? 2 : 1, manifest));
      }
      const together = /\/route-packs\?blocks=([\d,;]+)&day=(\d+)(&version=2)?$/.exec(url);
      if (url.startsWith(root) && together) {
        const list = together[1]!.split(';');
        if (failBlock && list.includes(failBlock)) return new Response(null, { status: 404 });
        return new Response(joinRoutePacks(list.map(block => routePackBytes(manifest.buildId, block, together[2]!, together[3] ? 2 : 1, manifest))));
      }
      if (url === VECTOR_TILEJSON_URL) return Response.json({ tiles: ['https://tiles.test/v1/{z}/{x}/{y}.pbf'], maxzoom: 14 });
      if (url.startsWith(API)) return new Response(null, { status: 404 });
      return new Response('asset');
    }) as typeof fetch;
    return { fetchImpl, seen };
  };

  const caches = cacheStorage();
  const net06 = makeFetch(m06);
  const envAt = (fetchImpl: typeof fetch, atMs = now06) => ({ ...deps(fetchImpl, caches), now: () => atMs });

  // Pre-download estimate counts compressed Day 0 route bytes (never 0) and discloses routeDays.
  const estimate = createEstimator({ api: API, fetch: net06.fetchImpl, caches, store: db, now: () => now06 });
  const freshEst = await estimate({ bounds: bounds250, detail: [] }, live);
  expect(freshEst.route).toBeCloseTo(expectedStoredRouteBytes, 0);
  expect(freshEst.routeDays).toEqual(plan06.routeDays);

  // First sync settles whole: true with Day 0 held and routeDays recorded.
  const pack = await createPack(db, { id: 'alps-250', name: 'Alps 250', bounds: bounds250 }, now06);
  const synced06 = await syncPack(envAt(net06.fetchImpl), pack.id, live);
  expect(synced06.whole).toBe(true);
  expect(packWhole(synced06, now06)).toBe(true);
  expect(synced06.builds).toHaveLength(1);
  expect(synced06.builds[0]).toMatchObject({
    model: 'icon-ch2',
    buildId: build06,
    held: true,
    routeDays: plan06.routeDays
  });
  expect(synced06.builds[0]!.missing).toBeUndefined();

  // heldRouteHorizon: respects capped 250 km box even when a site:* launch pack (partial overlap) or pack.line overlaps,
  // and suppresses only when an uncapped box pack covers every turnpoint.
  const tp0 = { lat, lon }, tp1 = { lat: lat + 0.6, lon: lon + 0.8 };
  const launchPack: Parameters<typeof db.put>[1] = {
    id: 'site:46.5,8.2', name: 'Launch', bounds: [lon - 0.3, lat - 0.25, lon + 0.3, lat + 0.25], detail: [], createdAt: now06,
    whole: true, builds: [{ model: 'icon-ch2', buildId: build06, cycle: cycle06, throughMs: synced06.builds[0]!.throughMs, held: true }]
  };
  const linePack: Parameters<typeof db.put>[1] = {
    id: 'route', name: 'Route', bounds: bounds250, detail: [], line: [tp0, { lat: lat + 0.1, lon: lon + 0.1 }], createdAt: now06,
    whole: true, builds: [{ model: 'icon-ch2', buildId: build06, cycle: cycle06, throughMs: synced06.builds[0]!.throughMs, held: true }]
  };
  await db.put('packs', launchPack);
  await db.put('packs', linePack);
  const day2Ms = plan06.routeDays!.throughMs! + 3_600_000;
  expect(await heldRouteHorizon(build06, [tp0, tp1], day2Ms, day2Ms, now06)).toBe(1);
  expect(await heldRouteHorizon(build06, [tp0], day2Ms, day2Ms, now06)).toBeNull(); // single turnpoint fully inside uncapped site:* launch box
  expect(await heldRouteHorizon(build06, [tp0, tp1], now06, plan06.routeDays!.throughMs!, now06)).toBeNull(); // within Day 0 horizon
  expect(await heldRouteHorizon(build06, [{ lat: 10, lon: 10 }], day2Ms, day2Ms, now06)).toBeNull(); // outside all packs
  await db.delete('packs', launchPack.id);
  await db.delete('packs', linePack.id);

  // Post-sync incremental estimate reports 0 route bytes while still preserving routeDays metadata.
  const cachedEst = await estimate({ bounds: bounds250, detail: [] }, live);
  expect(cachedEst.route).toBe(0);
  expect(cachedEst.routeDays).toEqual(plan06.routeDays);

  // Second sync at same clock sees holds() === true: zero route-pack or tile requests (no infinite resync loop).
  const resync = makeFetch(m06);
  const afterResync = await syncPack(envAt(resync.fetchImpl), pack.id, live);
  expect(afterResync.whole).toBe(true);
  expect(resync.seen.filter(url => url.includes('route-pack') || url.includes('/data/'))).toEqual([]);

  // Legacy IDB v1 build lacking routeDays on a capped box fails holds() and backfills routeDays without refetching cached route packs.
  const legacyPack = (await db.get('packs', pack.id))!;
  const { routeDays: _drop, ...legacyBuild } = legacyPack.builds[0]!;
  await db.put('packs', { ...legacyPack, builds: [legacyBuild] });
  const healNet = makeFetch(m06);
  const healed = await syncPack(envAt(healNet.fetchImpl), pack.id, live);
  expect(healed.whole).toBe(true);
  expect(healed.builds[0]!.routeDays).toEqual(plan06.routeDays);
  expect(healNet.seen.filter(url => url.includes('route-pack'))).toEqual([]);

  // When clock advances past Day 0 on the same buildId, holds() returns false and Day 1 route packs sync without refetching tiles.
  const day1Now = plan06.routeDays!.throughMs! + 2 * 3_600_000;
  const rollNet = makeFetch(m06);
  const rolled = await syncPack(envAt(rollNet.fetchImpl, day1Now), pack.id, live);
  expect(rolled.whole).toBe(true);
  expect(rolled.builds[0]!.routeDays).toMatchObject({ held: 1, total: 3 });
  expect(rolled.builds[0]!.routeDays!.throughMs).toBeGreaterThan(plan06.routeDays!.throughMs!);
  expect(rollNet.seen.some(url => url.includes('route-pack') && url.includes('day=1'))).toBe(true);
  expect(rollNet.seen.some(url => /\/data\/[^/]+\/[a-z0-9-]+/.test(url))).toBe(false);

  // Newer forecast cycle (12Z) promotes cleanly over 06Z without leaking unpromoted builds.
  const net12 = makeFetch(m12);
  const promoted = await syncPack(envAt(net12.fetchImpl, cycle12Ms + 30 * 60_000), pack.id, live);
  expect(promoted.whole).toBe(true);
  expect(packWhole(promoted, cycle12Ms + 30 * 60_000)).toBe(true);
  expect(promoted.builds.map(b => [b.buildId, b.held])).toEqual([[build12, true]]);
  expect(promoted.builds[0]!.routeDays).toMatchObject({ held: 1, total: 4 });
  expect(promoted.builds[0]!.missing).toBeUndefined();

  // Genuine 404 on a planned block on the 18Z cycle STILL populates missing.route and withholds promotion & whole.
  const plan18 = routePackUrls(`${API}/v1/models/icon-ch2/runs/${build18}`, m18, { bounds: bounds250 }, cycle18Ms + 30 * 60_000);
  const missingBlock = plan18.reads[0]!.block;
  const net18Bad = makeFetch(m18, missingBlock);
  const blocked = await syncPack(envAt(net18Bad.fetchImpl, cycle18Ms + 30 * 60_000), pack.id, live);
  expect(blocked.whole).toBe(false);
  expect(packWhole(blocked, cycle18Ms + 30 * 60_000)).toBe(false);
  expect(blocked.builds.find(b => b.buildId === build12)?.held).toBe(true);
  const staged = blocked.builds.find(b => b.buildId === build18)!;
  expect(staged.held).toBe(false);
  expect(staged.missing?.route).toEqual([`${missingBlock}@${plan18.reads[0]!.day}`]);

  await deletePack(envAt(net12.fetchImpl, cycle12Ms + 30 * 60_000), pack.id);
}, 30_000);

it('enforces the 32 MiB compressed byte cap without gap days and handles zero-day cap cleanly (#1692)', () => {
  const cycle = '2026-10-30T06:00:00.000Z', cycleMs = Date.parse(cycle), atMs = cycleMs + 30 * 60_000;
  // 4 local days: Day 0 (21 frames), Day 1 (24 frames), Day 2 (24 frames), tiny Day 3 (2 frames).
  const frames = Array.from({ length: 71 }, (_, i) => ({
    id: `f${String(i).padStart(3, '0')}`,
    validTime: new Date(cycleMs + i * 3_600_000).toISOString(),
    intervalStart: new Date(cycleMs + Math.max(0, i - 1) * 3_600_000).toISOString(),
    intervalEnd: new Date(cycleMs + i * 3_600_000).toISOString()
  }));
  // ~210 blocks/day * 24 frames * ~11.5 KiB * 0.32 ≈ ~18.5 MB/day -> Day 0 fits (~16 MB), Day 1 (~34.5 MB > 32 MiB) truncates,
  // and tiny Day 3 must stay excluded (strictly contiguous days from Day 0, no gap).
  const lat = 46.5, lon = 8.2, halfLat = 100 / 111.32, halfLon = 100 / (111.32 * Math.cos(lat * Math.PI / 180));
  const bounds: GeographicBounds = [lon - halfLon, lat - halfLat, lon + halfLon, lat + halfLat];
  const manifest = fixtureManifestV5({
    model: 'icon-ch1',
    buildId: '20261030T060000Z-77777777-7777-4777-8777-777777777777',
    cycle,
    expiresAt: '2026-11-05T00:00:00.000Z',
    mapData: { sha256: sha, bytes: 100 },
    frames,
    layers: [...ROUTE_LAYERS]
  });
  const plan = routePackUrls(`${API}/v1/models/icon-ch1/runs/byte-cap`, manifest, { bounds }, atMs);
  expect(plan.reads.length).toBeGreaterThan(0);
  expect(plan.reads.length).toBeLessThan(512);
  expect(plan.routeDays).toBeDefined();
  expect(plan.routeDays!.held).toBeLessThan(plan.routeDays!.total);
  const heldDays = [...new Set(plan.reads.map(r => r.day))].sort((a, b) => a - b);
  expect(heldDays).toHaveLength(plan.routeDays!.held);
  for (let i = 1; i < heldDays.length; i++) expect(heldDays[i]).toBe(heldDays[i - 1]! + 1);
  expect(plan.reads.reduce((sum, r) => sum + r.bytes * ROUTE_STORED_RATIO, 0)).toBeLessThanOrEqual(32 * 1024 * 1024);

  // A giant box exceeding 512 blocks on Day 0 alone yields held: 0 with no throughMs and empty reads.
  const huge: GeographicBounds = [2, 43, 15, 49.5];
  const zeroPlan = routePackUrls(`${API}/v1/models/icon-ch1/runs/byte-cap`, manifest, { bounds: huge }, atMs);
  expect(zeroPlan.reads).toEqual([]);
  expect(zeroPlan.routeDays).toEqual({ held: 0, total: 4 });
});

it('downloads route and area packs crossing the antimeridian with route-pack blocks', async () => {
  const route = [{ lat: 10, lon: 179.6 }, { lat: 10.4, lon: -179.6 }];
  const bounds = routePackBounds(route)!;
  expect(bounds).not.toBeNull();
  expect(bounds[0]).toBeGreaterThan(bounds[2]);

  const manifest = manifestOf(A), root = `${API}/v1/models/gfs/runs/${A}`;
  const expectedReads = routePackReads(
    { manifest, templates: {}, expiresAtMs: Date.parse(manifest.expiresAt) },
    route.map(point => ({ ...point, frame: manifest.frames[0]!.id }))
  ).packs;
  expect(expectedReads.length).toBeGreaterThan(0);

  // 1. Area pack (no line) with west > east downloads route-pack blocks instead of skipping them.
  const areaCaches = cacheStorage();
  const areaNet = network({ buildId: A, routePacks: true, area: { bounds, detail: [] } });
  const areaPack = await createPack(db, { id: 'dateline-area', name: 'Dateline', bounds }, NOW);
  const syncedArea = await syncPack(deps(areaNet.fetchImpl, areaCaches), areaPack.id, live);
  expect(syncedArea.whole).toBe(true);
  expect(packWhole(syncedArea, NOW)).toBe(true);
  const areaCache = areaCaches.stores.get(buildCache(A))!;
  for (const { block, day } of expectedReads) {
    expect(areaCache.has(`${root}/route-pack?block=${block[0]},${block[1]}&day=${day}&version=2`)).toBe(true);
  }

  // 2. Saved route pack across the antimeridian syncs whole via createPacks.
  const routeCaches = cacheStorage();
  const routeDetail: GeographicBounds[] = route.map(point => {
    const wide = 0.06 / Math.max(0.2, Math.cos(point.lat * Math.PI / 180));
    const wrap = (lon: number) => lon - 360 * Math.round(lon / 360);
    return [wrap(point.lon - wide), point.lat - 0.06, wrap(point.lon + wide), point.lat + 0.06];
  });
  const routeNet = network({ buildId: A, routePacks: true, area: { bounds, detail: routeDetail } });
  const packs = createPacks({ api: API, origin: 'https://app.test', fetch: routeNet.fetchImpl, caches: routeCaches, store: async () => db, now: () => NOW });
  try {
    await packs.sync({ launches: [], recent: [], route });
    const routePack = packs.state.value.packs.find(pack => pack.id === 'route')!;
    expect(routePack).toBeDefined();
    expect(routePack.bounds).toEqual(bounds);
    expect(routePack.whole).toBe(true);
    expect(routePack.points).toEqual(route);
    const routeCache = routeCaches.stores.get(buildCache(A))!;
    for (const { block, day } of expectedReads) {
      expect(routeCache.has(`${root}/route-pack?block=${block[0]},${block[1]}&day=${day}&version=2`)).toBe(true);
    }
  } finally {
    packs.dispose();
  }
});

it('splits wrapping area route-pack blocks across a +-180 grid seam without fetching the whole globe', async () => {
  const bounds = routePackBounds([{ lat: 10, lon: 179.6 }, { lat: 10.4, lon: -179.6 }])!;
  const base = manifestOf(A);
  // Shift the wrapping grid's seam to +-180 (lon0: -180) so west > east splits across column 0 and width - 1.
  const seamManifest = {
    ...base,
    surfaces: base.surfaces.map(surface => surface.grid.kind === 'regular-latlon'
      ? { ...surface, grid: { ...surface.grid, lon0: -180 } }
      : surface)
  };
  const root = `${API}/v1/models/gfs/runs/${A}`;
  const layout = layoutOf(seamManifest), grids = gridsOf(seamManifest);
  const tiles = packTiles(layout, grids, bounds);
  const frames = seamManifest.frames.map(frame => frame.id);
  const fetchImpl = vi.fn(async (input: RequestInfo | URL): Promise<Response> => {
    const url = String(input);
    if (url === `${API}/v1/catalog`) return Response.json({ models: [{ model: 'gfs', available: true, nominalDxMeters: 27_800, bounds: [-180, -55, 180, 65], latestBuildId: A }] });
    if (url === `${API}/v1/models/gfs/latest?expand=manifest`) return Response.json(fixtureLatest(seamManifest, API));
    if (url === `${root}/data-layout`) return Response.json(layout);
    const pack = /\/data\/([^/]+)\/pack\?spans=(.+)$/.exec(url);
    if (url.startsWith(root) && pack) {
      const spans = pack[2]!.split(',').map(item => /^([a-z0-9-]+):(\d+)(?:-(\d+))?$/.exec(item)!);
      const body = spans.flatMap(item => {
        const bytes = tiles.find(tile => tile.kind === item[1])!.bytes;
        const count = Number(item[3] ?? item[2]) - Number(item[2]) + 1;
        return new Array<number>(count * bytes).fill(1);
      });
      return new Response(Uint8Array.from(body));
    }
    if (url.startsWith(`${root}/data/`)) return Response.json({ frame: url });
    const alone = /\/route-pack\?block=(\d+,\d+)&day=(\d+)(&version=2)?$/.exec(url);
    if (url.startsWith(root) && alone) return new Response(routePackBytes(A, alone[1]!, alone[2]!, alone[3] ? 2 : 1, seamManifest));
    const together = /\/route-packs\?blocks=([\d,;]+)&day=(\d+)(&version=2)?$/.exec(url);
    if (url.startsWith(root) && together) {
      return new Response(joinRoutePacks(together[1]!.split(';').map(block => routePackBytes(A, block, together[2]!, together[3] ? 2 : 1, seamManifest))));
    }
    if (url === VECTOR_TILEJSON_URL) return Response.json({ tiles: ['https://tiles.test/v1/{z}/{x}/{y}.pbf'], maxzoom: 14 });
    return new Response('asset');
  }) as unknown as typeof fetch;

  const caches = cacheStorage();
  const pack = await createPack(db, { id: 'seam-area', name: 'Seam', bounds }, NOW);
  const synced = await syncPack(deps(fetchImpl, caches), pack.id, live);
  expect(synced.whole).toBe(true);

  const routeKeys = [...(caches.stores.get(buildCache(A))?.keys() ?? [])].filter(key => key.includes('/route-pack?'));
  const blockCols = new Set(routeKeys.map(key => Number(/block=(\d+),/.exec(key)![1])));
  const routeGrid = routePackSurface(seamManifest.surfaces)!.grid;
  const maxBlockCol = Math.ceil(routeGrid.width / ROUTE_PACK_SIDE) - 1;
  // Blocks are fetched on both sides of the +-180 seam (col 0 and last col), never across the middle of the globe.
  expect(blockCols.has(0)).toBe(true);
  expect(blockCols.has(maxBlockCol)).toBe(true);
  expect(blockCols.size).toBeLessThanOrEqual(4);
  expect(frames.length).toBeGreaterThan(0);
});

it('estimates incremental weather deltas (tiles, route extras, points, headroom) and dedupes cached data with zero extra network calls on pan', async () => {
  const caches = cacheStorage();
  const net = network({ buildId: A, routePacks: true });
  const pointA = { lat: 45.5, lon: 6.5 };
  const pointB = { lat: 45.6, lon: 6.6 };
  const estimate = createEstimator({ api: API, fetch: net.fetchImpl, caches, store: db, now: () => NOW });

  // Fresh estimate includes map tiles, route extras, deduplicated points, XC tiles, and overlapping-run headroom.
  const fresh = await estimate({ bounds: BOUNDS, detail: [], points: [pointA, pointA] }, live);
  expect(fresh.tiles).toBeGreaterThan(0);
  expect(fresh.route).toBeGreaterThan(0);
  expect(fresh.points).toBeGreaterThan(0);
  expect(fresh.xc).toBe(600_000);
  expect(fresh.weather).toBe(fresh.tiles + fresh.route + fresh.points + fresh.xc);
  expect(fresh.headroom).toBe(fresh.weather);

  // Route line packs also include route extras and points.
  const routeEstimate = await estimate({ bounds: BOUNDS, detail: [], line: [pointA, pointB], points: [pointA, pointB] }, live);
  expect(routeEstimate.route).toBeGreaterThan(0);
  expect(routeEstimate.points).toBe(fresh.points * 2);

  // Panning within the same model makes zero extra network calls.
  const requestsBeforePan = net.seen.length;
  const shiftedBounds: GeographicBounds = [6.1, 45.1, 7.1, 46.1];
  const panned = await estimate({ bounds: shiftedBounds, detail: [] }, live);
  expect(panned.weather).toBeGreaterThan(0);
  expect(net.seen.length).toBe(requestsBeforePan);

  // Sync the pack (tiles, route packs, and pointA) into local storage, then re-estimate.
  const pack = await createPack(db, { id: 'est-alps', name: 'Alps', bounds: BOUNDS, points: [pointA] }, NOW);
  const synced = await syncPack(deps(network({ buildId: A, routePacks: true }).fetchImpl, caches), pack.id, live);
  expect(fresh.builds).toHaveLength(1);
  expect(synced.builds[0]).toMatchObject({ ...fresh.builds[0], held: true });

  // Without cached XC tiles, only the uncached XC estimate remains; once XC tiles are cached, delta drops to 0.
  const afterSync = await estimate({ bounds: BOUNDS, detail: [], points: [pointA] }, live);
  expect(afterSync).toEqual({ builds: fresh.builds, tiles: 0, route: 0, points: 0, xc: fresh.xc, weather: fresh.xc, headroom: fresh.xc });

  const buildStore = await caches.open(buildCache(A));
  await buildStore.put(`${API}/v1/models/gfs/runs/${A}/xc/0/0/0`, new Response(new Uint8Array(1)));
  await buildStore.put(`${API}/v1/models/gfs/runs/${A}/xc/5/16/11`, new Response(new Uint8Array(1)));
  const afterXcCached = await estimate({ bounds: BOUNDS, detail: [], points: [pointA] }, live);
  expect(afterXcCached).toEqual({ builds: fresh.builds, tiles: 0, route: 0, points: 0, xc: 0, weather: 0, headroom: 0 });

  // Adding an uncached point reports only the incremental point delta and its headroom.
  const withNewPoint = await estimate({ bounds: BOUNDS, detail: [], points: [pointA, pointB] }, live);
  expect(withNewPoint.tiles).toBe(0);
  expect(withNewPoint.route).toBe(0);
  expect(withNewPoint.points).toBe(fresh.points);
  expect(withNewPoint.xc).toBe(0);
  expect(withNewPoint.weather).toBe(fresh.points);
  expect(withNewPoint.headroom).toBe(fresh.points);
});

/** GFS 72 h fixture covering blocks 90,45 and 91,45 with equal-length 24-frame day 1 (f003..f026) and day 2 (f027..f050). */
function gfsIdentityFixture(buildId = '20261030T000000Z-88888888-8888-4888-8888-888888888888') {
  const base = fixturePointBuild();
  const manifest = fixtureManifestV5({
    buildId,
    frames: base.manifest.frames,
    mapFrameCount: base.manifest.mapFrameCount,
    layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate', 'star-rating', 'star-rating-reason', 'storm-level'],
    mapData: { sha256: sha, bytes: 100 }
  });
  const layout = routePackLayout(manifest)!;
  const fine = layout.grid;
  const native = manifest.surfaces.find(surface => surface.kind === 'native')!.grid;
  const root = `${API}/v1/models/gfs/runs/${buildId}`;
  const oneBounds: GeographicBounds = [0.2, -1.0, 0.8, -0.4];
  const twoBounds: GeographicBounds = [0.5, -1.0, 2.5, -0.4];

  const encodePack = (
    block: readonly [number, number],
    frames: readonly string[],
    opts: {
      version?: 1 | 2;
      buildId?: string;
      rainByFrame?: Readonly<Record<string, number>>;
      overrides?: Partial<RoutePack>;
    } = {}
  ): Uint8Array<ArrayBuffer> => {
    const version = opts.version ?? 2;
    const [columns, rows] = routePackCells(fine, block);
    const cols = opts.overrides?.columns ?? columns, rs = opts.overrides?.rows ?? rows;
    const cells = cols * rs, frameCells = frames.length * cells;
    if (version === 2) {
      const layers = ['usable-lift-msl', 'usable-lift-agl', 'precip-rate'] as const;
      const values = new Int16Array(layers.length * frameCells);
      const flags = new Uint8Array(layers.length * frameCells);
      values.fill(2000, 0, frameCells);
      values.fill(1500, frameCells, frameCells * 2);
      frames.forEach((id, f) => {
        const rain = Math.round((opts.rainByFrame?.[id] ?? 0) * 10);
        values.fill(rain, frameCells * 2 + f * cells, frameCells * 2 + (f + 1) * cells);
      });
      const nativeCells = routePackNativeCells(fine, native, block);
      const nativeFrameCells = frames.length * nativeCells.length;
      const nativeValues = new Int16Array(ROUTE_NATIVE_LAYERS.length * nativeFrameCells);
      const nativeFlags = new Uint8Array(ROUTE_NATIVE_LAYERS.length * nativeFrameCells);
      nativeValues.fill(4, 0, nativeFrameCells); // star-rating = 4
      // star-rating-reason = 0 (clean lift factor, complete checks), storm-level = 0
      return encodeRoutePack({
        version: 2,
        buildId: opts.buildId ?? buildId,
        block,
        columns: cols,
        rows: rs,
        frames,
        layers: [...layers],
        scales: [1, 1, 10],
        values,
        flags,
        native: { cells: nativeCells, layers: [...ROUTE_NATIVE_LAYERS], scales: [1, 1, 1], values: nativeValues, flags: nativeFlags },
        ...opts.overrides
      }) as Uint8Array<ArrayBuffer>;
    }
    const layers = ['usable-lift-msl', 'usable-lift-agl', 'precip-rate', 'star-rating', 'star-rating-reason'] as const;
    const values = new Int16Array(layers.length * frameCells);
    const flags = new Uint8Array(layers.length * frameCells);
    values.fill(2000, 0, frameCells);
    values.fill(1500, frameCells, frameCells * 2);
    frames.forEach((id, f) => {
      const rain = Math.round((opts.rainByFrame?.[id] ?? 0) * 10);
      values.fill(rain, frameCells * 2 + f * cells, frameCells * 2 + (f + 1) * cells);
    });
    values.fill(4, frameCells * 3, frameCells * 4);
    return encodeRoutePack({
      version: 1,
      buildId: opts.buildId ?? buildId,
      block,
      columns: cols,
      rows: rs,
      frames,
      layers: [...layers],
      scales: [1, 1, 10, 1, 1],
      values,
      flags,
      ...opts.overrides
    }) as Uint8Array<ArrayBuffer>;
  };

  const makeFetch = (
    bounds: GeographicBounds,
    override?: (url: string, init?: RequestInit) => Response | Promise<Response> | undefined
  ) => {
    const seen: string[] = [];
    const dataLayout = layoutOf(manifest), tiles = packTiles(dataLayout, gridsOf(manifest), bounds);
    const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      const url = String(input);
      seen.push(url);
      const custom = override ? await override(url, init) : undefined;
      if (custom) return custom;
      if (url === `${API}/v1/catalog`) return Response.json({ models: [{ model: 'gfs', available: true, nominalDxMeters: 27_800, bounds: [-180, -55, 180, 65], latestBuildId: buildId }] });
      if (url === `${API}/v1/models/gfs/latest?expand=manifest`) return Response.json(fixtureLatest(manifest, API));
      if (url === `${root}/data-layout`) return Response.json(dataLayout);
      const packReq = /\/data\/([^/]+)\/pack\?spans=(.+)$/.exec(url);
      if (url.startsWith(root) && packReq) {
        const spans = packReq[2]!.split(',').map(item => /^([a-z0-9-]+):(\d+)(?:-(\d+))?$/.exec(item)!);
        const total = spans.reduce((sum, item) => sum + (Number(item[3] ?? item[2]) - Number(item[2]) + 1) * tiles.find(t => t.kind === item[1])!.bytes, 0);
        return new Response(new Uint8Array(total).fill(1));
      }
      const chunk = /\/data\/([^/]+)\/([a-z0-9-]+)\/(\d+)(?:-(\d+))?$/.exec(url);
      if (url.startsWith(root) && chunk) {
        const count = Number(chunk[4] ?? chunk[3]) - Number(chunk[3]) + 1;
        return new Response(new Uint8Array(count * tiles.find(t => t.kind === chunk[2])!.bytes).fill(1));
      }
      if (url.startsWith(`${root}/data/`)) return Response.json({ frame: url });
      const alone = /\/route-pack\?block=(\d+,\d+)&day=(\d+)(&version=2)?$/.exec(url);
      if (url.startsWith(root) && alone) {
        const coords = alone[1]!.split(',').map(Number) as [number, number], day = Number(alone[2]);
        const frames = layout.days[day]!;
        const rainByFrame = day === 1 ? { [frames[0]!]: 10 } : {};
        return new Response(encodePack(coords, frames, { version: alone[3] ? 2 : 1, rainByFrame }));
      }
      const together = /\/route-packs\?blocks=([\d,;]+)&day=(\d+)(&version=2)?$/.exec(url);
      if (url.startsWith(root) && together) {
        const day = Number(together[2]), frames = layout.days[day]!, version = together[3] ? 2 : 1;
        const rainByFrame = day === 1 ? { [frames[0]!]: 10 } : {};
        const list = together[1]!.split(';').map(b => encodePack(b.split(',').map(Number) as [number, number], frames, { version, rainByFrame }));
        return new Response(joinRoutePacks(list));
      }
      if (url === VECTOR_TILEJSON_URL) return Response.json({ tiles: ['https://tiles.test/v1/{z}/{x}/{y}.pbf'], maxzoom: 14 });
      if (url.startsWith(API)) return new Response(null, { status: 404 });
      return new Response('asset');
    }) as typeof fetch;
    return { fetchImpl, seen };
  };

  return { buildId, manifest, layout, root, oneBounds, twoBounds, encodePack, makeFetch };
}

it('rejects wrong-day, reordered, truncated, wrong-block/run, wrong-version, corrupt-batch, oversized, and aborted route-pack streams without persisting (#1624)', async () => {
  const fx = gfsIdentityFixture();
  const { buildId, manifest, layout, root, oneBounds, twoBounds, encodePack, makeFetch } = fx;
  const day1 = layout.days[1]!, day2 = layout.days[2]!;
  expect([day1[0], day1.length, day2[0], day2.length]).toEqual(['f003', 24, 'f027', 24]);

  // Confirm planned block sets for 1-block (90,45) and 2-block (90,45 + 91,45) GFS boxes.
  const onePlan = routePackUrls(root, manifest, { bounds: oneBounds }, NOW);
  const twoPlan = routePackUrls(root, manifest, { bounds: twoBounds }, NOW);
  expect([...new Set(onePlan.reads.map(r => r.block))]).toEqual(['90,45']);
  expect([...new Set(twoPlan.reads.map(r => r.block))]).toEqual(['90,45', '91,45']);

  const block0: [number, number] = [90, 45], block1: [number, number] = [91, 45];
  const day1Url0 = `${root}/route-pack?block=90,45&day=1&version=2`;
  const day1Url1 = `${root}/route-pack?block=91,45&day=1&version=2`;
  const validDay1_0 = encodePack(block0, day1, { rainByFrame: { f003: 10 } });
  const validDay1_1 = encodePack(block1, day1, { rainByFrame: { f003: 10 } });
  const wrongDay = encodePack(block0, day2, { rainByFrame: { f027: 0 } });
  expect(wrongDay.byteLength).toBe(validDay1_0.byteLength);
  const reordered = encodePack(block0, [day1[1]!, day1[0]!, ...day1.slice(2)]);
  const truncated = encodePack(block0, day1.slice(0, 23));
  const wrongBlock = encodePack(block1, day1);
  const wrongBuild = encodePack(block0, day1, { buildId: '20261030T060000Z-99999999-9999-4999-8999-999999999999' });
  const networkV1 = encodePack(block0, day1, { version: 1 });

  // 1. Single-block (90,45) invalid payloads are rejected, never cached, and never counted whole.
  const singleCases: Array<[string, Uint8Array<ArrayBuffer>]> = [
    ['wrong day of equal length', wrongDay],
    ['reordered frames', reordered],
    ['truncated frames', truncated],
    ['wrong block', wrongBlock],
    ['wrong run', wrongBuild],
    ['format 1 for version=2 request', networkV1]
  ];
  for (const [label, badBytes] of singleCases) {
    const caches = cacheStorage();
    const net = makeFetch(oneBounds, url => url === day1Url0 ? new Response(badBytes) : undefined);
    const pack = await createPack(db, { id: `single-${label}`, name: label, bounds: oneBounds }, NOW);
    await expect(syncPack(deps(net.fetchImpl, caches), pack.id, live), label).rejects.toThrow();
    const store = caches.stores.get(buildCache(buildId));
    expect(store?.has(day1Url0), label).toBe(false);
    expect(store?.has(`${root}/route-pack?block=90,45&day=1`), label).toBe(false);
    expect(packWhole((await db.get('packs', pack.id))!, NOW), label).toBe(false);
    await deletePack(deps(net.fetchImpl, caches), pack.id);
  }

  // 2. Two-block (90,45 and 91,45) batch invalid payloads (including one corrupt member in a batch):
  //    rejects without persisting any member of the corrupt batch or marking the pack whole.
  const batchUrl = `${root}/route-packs?blocks=90,45;91,45&day=1&version=2`;
  const batchCases: Array<[string, Uint8Array<ArrayBuffer>]> = [
    ['both wrong day of equal length', joinRoutePacks([wrongDay, encodePack(block1, day2)])],
    ['one corrupt member second (valid 90,45 + wrong-day 91,45)', joinRoutePacks([validDay1_0, encodePack(block1, day2)])],
    ['one corrupt member first (reordered 90,45 + valid 91,45)', joinRoutePacks([reordered, validDay1_1])],
    ['one truncated member in batch', joinRoutePacks([validDay1_0, encodePack(block1, day1.slice(0, 23))])],
    ['one wrong-build member in batch', joinRoutePacks([validDay1_0, encodePack(block1, day1, { buildId: 'other-run' })])],
    ['one v1 member in v2 batch', joinRoutePacks([validDay1_0, encodePack(block1, day1, { version: 1 })])],
    ['swapped block order in batch', joinRoutePacks([validDay1_1, validDay1_0])]
  ];
  for (const [label, body] of batchCases) {
    const caches = cacheStorage();
    const net = makeFetch(twoBounds, url => url === batchUrl ? new Response(body) : undefined);
    const pack = await createPack(db, { id: `batch-${label}`, name: label, bounds: twoBounds }, NOW);
    await expect(syncPack(deps(net.fetchImpl, caches), pack.id, live), label).rejects.toThrow();
    const store = caches.stores.get(buildCache(buildId));
    expect(store?.has(day1Url0), `${label}: 90,45`).toBe(false);
    expect(store?.has(day1Url1), `${label}: 91,45`).toBe(false);
    expect(packWhole((await db.get('packs', pack.id))!, NOW), label).toBe(false);
    await deletePack(deps(net.fetchImpl, caches), pack.id);
  }

  // 3. Oversized stream (both single and batch) and oversized Content-Length header:
  //    cancels promptly once the planned ceiling is exceeded and never persists.
  const day1Read0 = onePlan.reads.find(r => r.day === 1)!;
  const day1BatchReads = twoPlan.reads.filter(r => r.day === 1);
  const singleCeiling = day1Read0.bytes + 16 * 1024;
  const batchCeiling = day1BatchReads.reduce((sum, r) => sum + r.bytes, 0) + day1BatchReads.length * (4 + 16 * 1024);
  for (const [label, bounds, targetUrl, ceiling] of [
    ['single oversized stream', oneBounds, day1Url0, singleCeiling],
    ['batch oversized stream', twoBounds, batchUrl, batchCeiling]
  ] as const) {
    const caches = cacheStorage();
    let cancelled = false, chunksSent = 0;
    const chunk = new Uint8Array(16 * 1024).fill(7);
    const net = makeFetch(bounds, url => {
      if (url !== targetUrl) return undefined;
      return new Response(new ReadableStream<Uint8Array>({
        pull(controller) {
          chunksSent++;
          controller.enqueue(chunk);
        },
        cancel() { cancelled = true; }
      }));
    });
    const pack = await createPack(db, { id: `oversized-${label}`, name: label, bounds }, NOW);
    await expect(syncPack(deps(net.fetchImpl, caches), pack.id, live), label).rejects.toThrow();
    expect(cancelled, label).toBe(true);
    // Stops right past the pinned byte ceiling instead of draining toward MAX_ROUTE_PACK_BYTES.
    expect(chunksSent * chunk.byteLength, label).toBeLessThanOrEqual(ceiling + 2 * chunk.byteLength);
    expect(caches.stores.get(buildCache(buildId))?.has(day1Url0), label).toBe(false);
    expect(caches.stores.get(buildCache(buildId))?.has(day1Url1), label).toBe(false);
    await deletePack(deps(net.fetchImpl, caches), pack.id);
  }
  {
    const caches = cacheStorage();
    let pulled = 0, cancelled = false;
    const net = makeFetch(oneBounds, url => url !== day1Url0 ? undefined : new Response(new ReadableStream<Uint8Array>({
      pull(controller) { pulled++; controller.enqueue(new Uint8Array(16)); },
      cancel() { cancelled = true; }
    }), { headers: { 'content-length': String(singleCeiling + 1) } }));
    const pack = await createPack(db, { id: 'oversized-cl', name: 'Oversized Content-Length', bounds: oneBounds }, NOW);
    await expect(syncPack(deps(net.fetchImpl, caches), pack.id, live)).rejects.toThrow();
    expect(pulled).toBeLessThanOrEqual(2);
    expect(cancelled).toBe(true);
    expect(caches.stores.get(buildCache(buildId))?.has(day1Url0)).toBe(false);
    await deletePack(deps(net.fetchImpl, caches), pack.id);
  }

  // 3b. Version negotiation (400 invalid-query mentioning version): rejects wrong-day v1, admits valid v1 under legacy key.
  {
    const caches = cacheStorage();
    const negBadNet = makeFetch(oneBounds, url => {
      if (url.includes('&version=2')) return Response.json({ title: 'invalid-query', detail: 'Unknown query parameter version' }, { status: 400 });
      if (url === `${root}/route-pack?block=90,45&day=1`) return new Response(encodePack(block0, day2, { version: 1 }));
      return undefined;
    });
    const pack = await createPack(db, { id: 'neg-v1-bad', name: 'Negotiated bad v1', bounds: oneBounds }, NOW);
    await expect(syncPack(deps(negBadNet.fetchImpl, caches), pack.id, live)).rejects.toThrow();
    expect(caches.stores.get(buildCache(buildId))?.has(`${root}/route-pack?block=90,45&day=1`)).toBe(false);
    await deletePack(deps(negBadNet.fetchImpl, caches), pack.id);

    const cachesOk = cacheStorage();
    const negOkNet = makeFetch(oneBounds, url => url.includes('&version=2')
      ? Response.json({ title: 'invalid-query', detail: 'Unknown query parameter version' }, { status: 400 })
      : undefined);
    const okPack = await createPack(db, { id: 'neg-v1-ok', name: 'Negotiated valid v1', bounds: oneBounds }, NOW);
    expect((await syncPack(deps(negOkNet.fetchImpl, cachesOk), okPack.id, live)).whole).toBe(true);
    expect(cachesOk.stores.get(buildCache(buildId))?.has(`${root}/route-pack?block=90,45&day=1`)).toBe(true);
    expect(cachesOk.stores.get(buildCache(buildId))?.has(day1Url0)).toBe(false);
    const idleNeg = makeFetch(oneBounds);
    expect((await syncPack(deps(idleNeg.fetchImpl, cachesOk), okPack.id, live)).whole).toBe(true);
    expect(idleNeg.seen.filter(url => url.includes('route-pack'))).toEqual([]);
    await deletePack(deps(idleNeg.fetchImpl, cachesOk), okPack.id);
  }

  // 4. Mid-read abort (both single and batch): cancels the active stream promptly and never persists partial data.
  for (const [label, bounds, targetUrl] of [
    ['single mid-read abort', oneBounds, day1Url0],
    ['batch mid-read abort', twoBounds, batchUrl]
  ] as const) {
    const caches = cacheStorage();
    const controller = new AbortController();
    let cancelled = false;
    const net = makeFetch(bounds, url => {
      if (url !== targetUrl) return undefined;
      return new Response(new ReadableStream<Uint8Array>({
        start(stream) {
          stream.enqueue(validDay1_0.subarray(0, 128));
          queueMicrotask(() => controller.abort(new DOMException('caller cancelled', 'AbortError')));
        },
        cancel() { cancelled = true; }
      }));
    });
    const pack = await createPack(db, { id: `abort-${label}`, name: label, bounds }, NOW);
    await expect(syncPack(deps(net.fetchImpl, caches), pack.id, controller.signal), label).rejects.toMatchObject({ name: 'AbortError' });
    expect(cancelled, label).toBe(true);
    expect(caches.stores.get(buildCache(buildId))?.has(day1Url0), label).toBe(false);
    expect(caches.stores.get(buildCache(buildId))?.has(day1Url1), label).toBe(false);
    await deletePack(deps(net.fetchImpl, caches), pack.id);
  }

  // 5. QuotaExceededError on route-pack persistence still surfaces as PackQuotaError.
  const fullCaches = cacheStorage();
  const baseOpen = fullCaches.open.bind(fullCaches);
  fullCaches.open = async name => {
    const c = await baseOpen(name);
    if (name !== buildCache(buildId)) return c;
    return {
      ...c,
      put: async (url: string, res: Response) => {
        if (url.includes('/route-pack?')) throw new DOMException('full', 'QuotaExceededError');
        return c.put(url, res);
      }
    } as unknown as Cache;
  };
  const quotaPack = await createPack(db, { id: 'route-quota', name: 'Quota', bounds: oneBounds }, NOW);
  await expect(syncPack(deps(makeFetch(oneBounds).fetchImpl, fullCaches), quotaPack.id, live)).rejects.toBeInstanceOf(PackQuotaError);
  await deletePack(deps(makeFetch(oneBounds).fetchImpl, fullCaches), quotaPack.id);
}, 30_000);

it('repairs preseeded bad hits online without discarding good blocks, keeps bad blocks unavailable/retryable offline and after interrupted replacement, and preserves zero-network valid current/legacy hits (#1624)', async () => {
  const fx = gfsIdentityFixture('20261030T000000Z-77777777-7777-4777-8777-777777777770');
  const { buildId, manifest, layout, root, oneBounds, twoBounds, encodePack, makeFetch } = fx;
  const day1 = layout.days[1]!, day2 = layout.days[2]!;
  const block0: [number, number] = [90, 45], block1: [number, number] = [91, 45];
  const day1Url0 = `${root}/route-pack?block=90,45&day=1&version=2`;
  const day1Url1 = `${root}/route-pack?block=91,45&day=1&version=2`;
  const legacyLit0 = `${root}/route-pack?block=90,45&day=1`;
  const legacyEsc1 = `${root}/route-pack?block=91%2C45&day=1`;

  const caches = cacheStorage();
  const initialNet = makeFetch(twoBounds);
  const pack = await createPack(db, { id: 'gfs-two', name: 'Two blocks', bounds: twoBounds }, NOW);
  const initial = await syncPack(deps(initialNet.fetchImpl, caches), pack.id, live);
  expect(initial.whole).toBe(true);
  expect(initialNet.seen.some(url => url.includes('/route-packs?blocks=90,45;91,45&day=1&version=2'))).toBe(true);

  // Valid current v2 hits use zero route-pack or tile network calls on resync.
  const idleNet = makeFetch(twoBounds);
  expect((await syncPack(deps(idleNet.fetchImpl, caches), pack.id, live)).whole).toBe(true);
  expect(idleNet.seen.filter(url => url.includes('route-pack') || url.includes('/data/'))).toEqual([]);

  const buildStore = caches.stores.get(buildCache(buildId))!;
  const wrongDay0 = encodePack(block0, day2, { rainByFrame: { f027: 0 } });
  const goodBlock1Before = new Uint8Array(await buildStore.get(day1Url1)!.clone().arrayBuffer());

  // 1. Preseed a bad hit (day 2 under day 1) on 90,45 while 91,45 remains valid.
  buildStore.set(day1Url0, new Response(wrongDay0, { headers: { 'content-type': 'application/octet-stream' } }));

  // Offline without connectivity: resync fails without discarding 91,45; cold ApiClient + held responder rejects 90,45 and keeps 91,45 usable.
  const offlineFetch: typeof fetch = async () => { throw new TypeError('Failed to fetch'); };
  await expect(syncPack(deps(offlineFetch, caches), pack.id, live)).rejects.toThrow('Failed to fetch');
  expect(new Uint8Array(await buildStore.get(day1Url1)!.clone().arrayBuffer())).toEqual(goodBlock1Before);
  const coldOffline = createHeldResponder({ store: async () => db, caches, fetch: offlineFetch, now: () => NOW });
  const offlineApi = new ApiClient({
    baseUrl: API,
    now: () => NOW,
    retryDelayMs: 0,
    fetchImpl: async (input, init) => { const req = new Request(input, init); return coldOffline.respond(req, new URL(req.url)); }
  });
  const pinned = { manifest, templates: {}, expiresAtMs: Date.parse(manifest.expiresAt) };
  await expect(offlineApi.routePack(pinned, block0, 1)).rejects.toBeInstanceOf(InvalidApiResponseError);
  expect((await offlineApi.routePack(pinned, block1, 1)).frames).toEqual(day1);

  // 2. Interrupted replacement (network drop AND mid-read abort while repairing a preseeded bad hit):
  //    bad entry is evicted, 91,45 stays intact, pack is marked incomplete/retryable, and cold offline read sees 404 for 90,45.
  const dropNet = makeFetch(twoBounds, url => {
    if (url === day1Url0) throw new TypeError('Failed to fetch');
    return undefined;
  });
  await expect(syncPack(deps(dropNet.fetchImpl, caches), pack.id, live)).rejects.toThrow('Failed to fetch');
  expect(buildStore.has(day1Url0)).toBe(false);
  expect(new Uint8Array(await buildStore.get(day1Url1)!.clone().arrayBuffer())).toEqual(goodBlock1Before);
  const afterInterrupted = (await db.get('packs', pack.id))!;
  expect(afterInterrupted.whole).toBe(false);
  expect(packWhole(afterInterrupted, NOW)).toBe(false);
  expect(afterInterrupted.builds[0]!.held).toBe(true);
  expect(afterInterrupted.builds[0]!.missing?.route).toContain('90,45@1');

  const restartedOffline = createHeldResponder({ store: async () => db, caches, fetch: offlineFetch, now: () => NOW });
  const missRes = await restartedOffline.respond(new Request(day1Url0), new URL(day1Url0));
  expect(missRes.status).toBe(404);
  expect(missRes.headers.get(MISS_HEADER)).toBe('1');
  expect((await restartedOffline.respond(new Request(day1Url1), new URL(day1Url1))).status).toBe(200);

  // 3. With connectivity: later resync repairs ONLY 90,45 (1 route-pack fetch, 0 for 91,45, 0 tiles).
  const repairNet = makeFetch(twoBounds);
  const repaired = await syncPack(deps(repairNet.fetchImpl, caches), pack.id, live);
  expect(repaired.whole).toBe(true);
  expect(packWhole(repaired, NOW)).toBe(true);
  expect(repaired.builds[0]!.missing).toBeUndefined();
  expect(repairNet.seen.filter(url => url.includes('route-pack'))).toEqual([day1Url0]);
  expect(repairNet.seen.filter(url => url.includes('/data/'))).toEqual([]);

  // 3b. Mid-read abort during replacement of a preseeded bad hit leaves block unavailable/retryable and 91,45 intact.
  buildStore.set(day1Url0, new Response(wrongDay0, { headers: { 'content-type': 'application/octet-stream' } }));
  const abortRepair = new AbortController();
  let abortedStream = false;
  const abortNet = makeFetch(twoBounds, url => url !== day1Url0 ? undefined : new Response(new ReadableStream<Uint8Array>({
    start(stream) {
      stream.enqueue(new Uint8Array(64));
      queueMicrotask(() => abortRepair.abort(new DOMException('interrupted repair', 'AbortError')));
    },
    cancel() { abortedStream = true; }
  })));
  await expect(syncPack(deps(abortNet.fetchImpl, caches), pack.id, abortRepair.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(abortedStream).toBe(true);
  expect(buildStore.has(day1Url0)).toBe(false);
  expect(new Uint8Array(await buildStore.get(day1Url1)!.clone().arrayBuffer())).toEqual(goodBlock1Before);
  expect((await db.get('packs', pack.id))!.whole).toBe(false);
  expect((await db.get('packs', pack.id))!.builds[0]!.missing?.route).toContain('90,45@1');

  const repairAfterAbort = makeFetch(twoBounds);
  expect((await syncPack(deps(repairAfterAbort.fetchImpl, caches), pack.id, live)).whole).toBe(true);
  expect(repairAfterAbort.seen.filter(url => url.includes('route-pack'))).toEqual([day1Url0]);
  expect(repairAfterAbort.seen.filter(url => url.includes('/data/'))).toEqual([]);

  // 3c. Abort immediately during/after cache.delete of a preseeded bad hit still records damaged and marks shared packs incomplete while keeping disjoint packs whole.
  const disjointBounds: GeographicBounds = [2.2, -1.0, 2.8, -0.4];
  expect([...new Set(routePackUrls(root, manifest, { bounds: disjointBounds }, NOW).reads.map(r => r.block))]).toEqual(['91,45']);
  const sharedPack = await createPack(db, { id: 'gfs-shared-90', name: 'Shared 90,45', bounds: oneBounds }, NOW);
  const disjointPack = await createPack(db, { id: 'gfs-disjoint-91', name: 'Disjoint 91,45', bounds: disjointBounds }, NOW);
  expect((await syncPack(deps(makeFetch(oneBounds).fetchImpl, caches), sharedPack.id, live)).whole).toBe(true);
  expect((await syncPack(deps(makeFetch(disjointBounds).fetchImpl, caches), disjointPack.id, live)).whole).toBe(true);

  buildStore.set(day1Url0, new Response(wrongDay0, { headers: { 'content-type': 'application/octet-stream' } }));
  const abortOnDelete = new AbortController();
  const baseOpen = caches.open.bind(caches);
  const deleteAbortCaches = {
    ...caches,
    open: async (name: string) => {
      const c = await baseOpen(name);
      if (name !== buildCache(buildId)) return c;
      return {
        ...c,
        delete: async (url: string) => {
          const deleted = await c.delete(url);
          if (url === day1Url0) abortOnDelete.abort(new DOMException('aborted right after eviction', 'AbortError'));
          return deleted;
        }
      } as unknown as Cache;
    }
  } as unknown as typeof caches;
  await expect(syncPack(deps(makeFetch(twoBounds).fetchImpl, deleteAbortCaches), pack.id, abortOnDelete.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(buildStore.has(day1Url0)).toBe(false);
  expect(new Uint8Array(await buildStore.get(day1Url1)!.clone().arrayBuffer())).toEqual(goodBlock1Before);
  const packAfterDeleteAbort = (await db.get('packs', pack.id))!;
  expect(packAfterDeleteAbort.whole).toBe(false);
  expect(packWhole(packAfterDeleteAbort, NOW)).toBe(false);
  expect(packAfterDeleteAbort.builds[0]!.missing?.route).toContain('90,45@1');
  const sharedAfterDeleteAbort = (await db.get('packs', sharedPack.id))!;
  expect(sharedAfterDeleteAbort.whole).toBe(false);
  expect(packWhole(sharedAfterDeleteAbort, NOW)).toBe(false);
  expect(sharedAfterDeleteAbort.builds[0]!.missing?.route).toContain('90,45@1');
  const disjointAfterDeleteAbort = (await db.get('packs', disjointPack.id))!;
  expect(disjointAfterDeleteAbort.whole).toBe(true);
  expect(packWhole(disjointAfterDeleteAbort, NOW)).toBe(true);
  expect(disjointAfterDeleteAbort.builds[0]!.missing).toBeUndefined();
  await deletePack(deps(makeFetch(oneBounds).fetchImpl, caches), sharedPack.id, false);
  await deletePack(deps(makeFetch(disjointBounds).fetchImpl, caches), disjointPack.id, false);

  const repairAfterDeleteAbort = makeFetch(twoBounds);
  expect((await syncPack(deps(repairAfterDeleteAbort.fetchImpl, caches), pack.id, live)).whole).toBe(true);
  expect(repairAfterDeleteAbort.seen.filter(url => url.includes('route-pack'))).toEqual([day1Url0]);

  // Cold restart sees the repaired day 1 (f003 wet = 10 mm/h rain hazard, f004 dry = clean null hazard) and v2 flags.
  const coldRepaired = createHeldResponder({ store: async () => db, caches, fetch: offlineFetch, now: () => NOW });
  const repairedApi = new ApiClient({
    baseUrl: API,
    now: () => NOW,
    fetchImpl: async (input, init) => { const req = new Request(input, init); return coldRepaired.respond(req, new URL(req.url)); }
  });
  const read0 = await repairedApi.routePack(pinned, block0, 1);
  const read1 = await repairedApi.routePack(pinned, block1, 1);
  expect(read0.version).toBe(2);
  expect(read0.frames).toEqual(day1);
  expect(read1.frames).toEqual(day1);
  const samplePts = routePackReads(pinned, [{ lat: -0.5, lon: 0.5, frame: 'f003' }, { lat: -0.5, lon: 0.5, frame: 'f004' }]);
  expect(routePackValues(pinned, samplePts.reads[0]!, new Map([['90,45,1', read0]]))).toMatchObject({ covered: true, precipMmHr: 10, hazard: 'rain' });
  expect(routePackValues(pinned, samplePts.reads[1]!, new Map([['90,45,1', read0]]))).toMatchObject({ covered: true, precipMmHr: 0, hazard: null });

  // 4. Preseed a format-1 pack under a v2 key (invalid!) while whole -> direct online resync replaces only 90,45 with valid v2.
  buildStore.set(day1Url0, new Response(encodePack(block0, day1, { version: 1, rainByFrame: { f003: 10 } })));
  const fixV1UnderV2Net = makeFetch(twoBounds);
  expect((await syncPack(deps(fixV1UnderV2Net.fetchImpl, caches), pack.id, live)).whole).toBe(true);
  expect(fixV1UnderV2Net.seen.filter(url => url.includes('route-pack'))).toEqual([day1Url0]);
  expect(new Uint8Array(await buildStore.get(day1Url1)!.clone().arrayBuffer())).toEqual(goodBlock1Before);

  // 5. Supported legacy format-1 storage (literal comma and %2C-escaped) uses zero network,
  //    keeps fine-grid format-1 hazard completeness unknown, and repairs only a corrupted legacy entry.
  buildStore.delete(day1Url0);
  buildStore.delete(day1Url1);
  buildStore.set(legacyLit0, new Response(encodePack(block0, day1, { version: 1, rainByFrame: { f003: 10 } })));
  buildStore.set(legacyEsc1, new Response(encodePack(block1, day1, { version: 1, rainByFrame: { f003: 10 } })));
  const legacyIdleNet = makeFetch(twoBounds);
  expect((await syncPack(deps(legacyIdleNet.fetchImpl, caches), pack.id, live)).whole).toBe(true);
  expect(legacyIdleNet.seen.filter(url => url.includes('route-pack'))).toEqual([]);

  const coldLegacy = createHeldResponder({ store: async () => db, caches, fetch: offlineFetch, now: () => NOW });
  const legacyApi = new ApiClient({
    baseUrl: API,
    now: () => NOW,
    fetchImpl: async (input, init) => { const req = new Request(input, init); return coldLegacy.respond(req, new URL(req.url)); }
  });
  const legacyPack0 = await legacyApi.routePack(pinned, block0, 1);
  expect(legacyPack0.version).toBe(1);
  expect(legacyPack0.frames).toEqual(day1);
  // Format 1 on a fine grid leaves hazard completeness unknown (wet -> 'unknown', dry -> 'hazard-data-missing').
  expect(routePackValues(pinned, samplePts.reads[0]!, new Map([['90,45,1', legacyPack0]]))).toMatchObject({ covered: true, precipMmHr: 10, hazard: 'unknown' });
  expect(routePackValues(pinned, samplePts.reads[1]!, new Map([['90,45,1', legacyPack0]]))).toMatchObject({ covered: true, precipMmHr: 0, hazard: 'hazard-data-missing' });

  // Corrupt v2 entry shadowing a valid legacy v1 entry: holds() rejects it (hasValidRoutePack returns false),
  // resync evicts only the corrupt v2 key, and satisfies the sync from the valid legacy v1 entry with zero network.
  const day1Read0 = routePackUrls(root, manifest, { bounds: oneBounds }, NOW).reads.find(r => r.day === 1)!;
  const buildCacheHandle = await caches.open(buildCache(buildId));
  buildStore.set(day1Url0, new Response(wrongDay0, { headers: { 'content-type': 'application/octet-stream' } }));
  expect(await hasValidRoutePack(buildCacheHandle, manifest, day1Read0, live)).toBe(false);
  const shadowNet = makeFetch(twoBounds);
  const unshadowed = await syncPack(deps(shadowNet.fetchImpl, caches), pack.id, live);
  expect(unshadowed.whole).toBe(true);
  expect(unshadowed.builds[0]!.missing).toBeUndefined();
  expect(shadowNet.seen.filter(url => url.includes('route-pack'))).toEqual([]);
  expect(buildStore.has(day1Url0)).toBe(false);
  expect(buildStore.has(legacyLit0)).toBe(true);
  expect(await hasValidRoutePack(buildCacheHandle, manifest, day1Read0, live)).toBe(true);

  // Preseed a wrong-day legacy hit on 90,45 while 91,45 stays valid legacy -> repairs only 90,45.
  buildStore.set(legacyLit0, new Response(encodePack(block0, day2, { version: 1 })));
  const legacyRepairNet = makeFetch(twoBounds);
  expect((await syncPack(deps(legacyRepairNet.fetchImpl, caches), pack.id, live)).whole).toBe(true);
  expect(legacyRepairNet.seen.filter(url => url.includes('route-pack'))).toEqual([day1Url0]);
  expect(buildStore.has(legacyLit0)).toBe(false);
  expect(buildStore.has(legacyEsc1)).toBe(true);

  // 6. Corrupt and oversized (deflate-bomb) deflate-raw cached entries are bounded, evicted, and repaired without discarding 91,45.
  vi.unstubAllGlobals();
  buildStore.set(day1Url0, new Response(new Uint8Array([1, 2, 3, 4, 5]), {
    headers: { 'content-type': 'application/octet-stream', 'x-av-enc': 'deflate-raw' }
  }));
  const deflateRepairNet = makeFetch(twoBounds);
  expect((await syncPack(deps(deflateRepairNet.fetchImpl, caches), pack.id, live)).whole).toBe(true);
  expect(deflateRepairNet.seen.filter(url => url.includes('route-pack'))).toEqual([day1Url0]);
  expect(buildStore.get(day1Url0)?.headers.get('x-av-enc')).toBe('deflate-raw');

  // Deflate bomb (2 MiB of zeroes compresses to ~2 KiB): bounded inflation rejects and repairs only 90,45.
  const bombBuf = await new Response(new Blob([new Uint8Array(2 * 1024 * 1024)]).stream().pipeThrough(new CompressionStream('deflate-raw'))).arrayBuffer();
  expect(bombBuf.byteLength).toBeLessThan(8 * 1024);
  buildStore.set(day1Url0, new Response(bombBuf, {
    headers: { 'content-type': 'application/octet-stream', 'x-av-enc': 'deflate-raw' }
  }));
  const bombRepairNet = makeFetch(twoBounds);
  expect((await syncPack(deps(bombRepairNet.fetchImpl, caches), pack.id, live)).whole).toBe(true);
  expect(bombRepairNet.seen.filter(url => url.includes('route-pack'))).toEqual([day1Url0]);
  expect(buildStore.has(legacyEsc1)).toBe(true);

  // Valid deflate-raw cached entry passes resync with zero network.
  const deflateIdleNet = makeFetch(twoBounds);
  expect((await syncPack(deps(deflateIdleNet.fetchImpl, caches), pack.id, live)).whole).toBe(true);
  expect(deflateIdleNet.seen.filter(url => url.includes('route-pack'))).toEqual([]);

  await deletePack(deps(deflateIdleNet.fetchImpl, caches), pack.id);
}, 30_000);
