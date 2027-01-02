import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { SITE_TILES } from '@av/client/site-version';
import { NO_SETTINGS } from '~tests/pack-download-fixture';
import { createPacks } from './session';
import { heldFrames, inventory, nearestHeld } from './inventory';
import { downloadPoints } from './points';
import { buildCache, hasPoint, markPoint, openPackStore, packWhole, servedBuilds, writePoint, type Pack } from './store';
import { fixtureBuild, fixtureLatest } from '~tests/forecast-fixture';
import { fixturePointSample } from '~tests/client-point-fixture';

const here = { lat: 0, lon: 179.99 }, near = { lat: 0, lon: -179.99 }, far = { lat: 0, lon: 179.9 };
const run = { model: 'gfs', buildId: 'held', cycle: '2026-12-16T12:00:00Z', held: true, verified: true, throughMs: 3_600_000 };
const area: Pack = { id: 'area', name: 'Area', bounds: [179, -1, -179, 1], detail: [], createdAt: 0, builds: [run], points: [here, near, far] };

afterEach(async () => { await new Promise(resolve => { indexedDB.deleteDatabase('av-packs').onsuccess = resolve; }); });

it('keeps additions on refresh, deduplicates five-decimal keys and preserves the old set at quota', async () => {
  const db = await openPackStore();
  const old = { ...area, added: [here], points: [here] };
  await db.put('packs', old);
  await markPoint(db, run.buildId, here);
  const caches = {
    open: async () => ({ match: async () => Response.json({ manifest: { frames: [{ id: 'f001' }] } }) }),
    keys: async () => []
  } as unknown as CacheStorage;
  const fetch = vi.fn(async () => { throw new Error('unexpected'); });
  const packs = createPacks({ caches, api: 'https://api.test', origin: 'https://test', airspaceTag: '', settings: NO_SETTINGS, now: () => 0,
    storage: { estimate: async () => ({ usage: 100, quota: 100 }) }, fetch });
  try {
    await packs.retitle({ launches: [], recent: [], route: null });
    expect(packs.state().packs[0]?.points).toEqual([here]);
    await packs.addPoint(area.id, { ...here, lon: here.lon + 0.000001 });
    await packs.addPoint(area.id, { lat: 0, lon: 0 });
    expect(packs.state().failed).toBeNull();
    await packs.addPoint(area.id, near, '0,179.99');
    expect(packs.state().failed).toBe('full');
    expect((await db.get('packs', area.id))?.added).toEqual([here]);
    expect(fetch).not.toHaveBeenCalled();
  } finally { packs.dispose(); db.close(); }
});

it('checks the active run and exact frame, skips a rounded self match and crosses the date line', async () => {
  const db = await openPackStore();
  await db.put('packs', area);
  const response = { frames: [{ id: 'f001' }] };
  for (const point of [here, near, far]) {
    await writePoint(db, 'held', 'sample', point, response);
    if (point !== near) await writePoint(db, 'held', 'profile', point, response);
    await markPoint(db, 'held', point);
  }
  const pin = { ...here, lon: here.lon + 0.000001 };
  const find = () => nearestHeld(pin, 'gfs', 'held', 'f001', 0);
  expect((await find())?.point).toEqual(far);
  await writePoint(db, 'held', 'profile', near, response);
  db.close();
  const manifest = { frames: [{ id: 'f001', validTime: run.cycle }] };
  vi.stubGlobal('caches', { open: async () => ({ match: async () => Response.json({ manifest }) }) });
  try {
    const rows = await inventory(area, [area], new Date(run.cycle).toISOString(), 0, 'https://api.test');
    expect(rows[0]?.models[0]?.status).toBe('Ready');
  } finally { vi.unstubAllGlobals(); }
  expect((await find())?.point).toEqual(near);
  expect((await find())?.metres).toBeCloseTo(2224, -1);
  expect(await nearestHeld(pin, 'gfs', 'held', 'f002', 0)).toBeNull();
  expect(await nearestHeld(pin, 'gfs', 'old', 'f001', 0)).toBeNull();
  expect(await nearestHeld(pin, 'gfs', 'held', 'f001', 7_200_000)).toBeNull();
  const store = await openPackStore();
  await store.put('meta', JSON.stringify([['held', run.throughMs]]), 'withdrawn');
  store.close();
  expect(await find()).toBeNull();
});

it('resolves heldFrames, inventory and downloadPoints for a workers.dev-cached build under api.windmark.app', async () => {
  const oldApi = 'https://windy-av-api-production.jdorrance.workers.dev';
  const newApi = 'https://api.windmark.app';
  const pinned = fixtureBuild(), { manifest } = pinned;
  const frame = manifest.frames[0]!;
  const latestPayload = JSON.stringify(fixtureLatest(manifest, oldApi));
  const now = Date.parse(manifest.cycle);
  const heldRun = { model: manifest.model, buildId: manifest.buildId, cycle: manifest.cycle, held: true, verified: true, throughMs: now + 3_600_000 };
  const preCutoverArea: Pack = { id: 'pre-cutover', name: 'Pre-cutover', bounds: [0, 0, 10, 50], detail: [], createdAt: 0, builds: [heldRun], points: [here] };
  const cacheMap: Record<string, string> = {
    [`${oldApi}/v1/models/${manifest.model}/latest?expand=manifest`]: latestPayload
  };
  const caches = {
    open: async (name: string) => ({
      match: async (url: string) => name === buildCache(manifest.buildId) && cacheMap[url] !== undefined
        ? new Response(cacheMap[url], { headers: { 'content-type': 'application/json' } })
        : undefined,
      put: async (url: string, res: Response) => { cacheMap[url] = await res.text(); }
    }),
    keys: async () => [buildCache(manifest.buildId)]
  } as unknown as CacheStorage;

  const db = await openPackStore();
  await db.put('packs', preCutoverArea);
  const response = { frames: [{ id: frame.id }] };
  await writePoint(db, manifest.buildId, 'sample', here, response);
  await writePoint(db, manifest.buildId, 'profile', here, response);
  await markPoint(db, manifest.buildId, here);

  vi.stubGlobal('caches', caches);
  try {
    expect(await heldFrames(caches, newApi, heldRun)).toHaveLength(manifest.frames.length);
    const rows = await inventory(preCutoverArea, [preCutoverArea], frame.validTime, now, newApi);
    expect(rows[0]?.models[0]?.status).toBe('Ready');

    const added = { lat: 45, lon: 6 };
    let steps = 0;
    const ok = await downloadPoints(
      {
        api: newApi,
        store: db,
        caches,
        now: () => now,
        fetch: async input => Response.json(fixturePointSample(pinned, String(input)))
      },
      heldRun,
      [added],
      new AbortController().signal,
      () => { steps++; }
    );
    expect(ok).toBe(true);
    expect(steps).toBe(1);
    expect(await hasPoint(db, manifest.buildId, added)).toBe(true);
  } finally {
    vi.unstubAllGlobals();
    db.close();
  }
});

it('reads a complete download Ready past the map forecast, shows nothing at an hour without a frame and Partial without the profile or the done mark', async () => {
  const db = await openPackStore();
  const pack = { ...area, points: [here, near, far] };
  await db.put('packs', pack);
  // A download stopped before its done mark: the profile alone is not Ready.
  await writePoint(db, 'held', 'profile', far, { frames: [{ id: 'f001' }, { id: 'f002' }] });
  await writePoint(db, 'held', 'sample', here, { frames: [{ id: 'f001' }] });
  await writePoint(db, 'held', 'profile', here, { frames: [{ id: 'f001' }, { id: 'f002' }] });
  await markPoint(db, 'held', here);
  await writePoint(db, 'held', 'sample', near, { frames: [{ id: 'f001' }, { id: 'f002' }] });
  await markPoint(db, 'held', near);
  db.close();
  const at = (hours: number) => new Date(Date.parse(run.cycle) + hours * 3_600_000).toISOString();
  const manifest = { frames: [{ id: 'f001', validTime: at(0) }, { id: 'f002', validTime: at(3) }] };
  vi.stubGlobal('caches', { open: async () => ({ match: async () => Response.json({ manifest }) }) });
  try {
    const status = async (hours: number) => (await inventory(pack, [pack], at(hours), 0, 'https://api.test')).map(row => row.models[0]?.status);
    expect(await status(0)).toEqual(['Ready', 'Partial', 'Partial']);
    expect(await status(3)).toEqual(['Ready', 'Partial', 'Partial']);
    expect(await status(1)).toEqual([null, null, 'Partial']);
    expect(await nearestHeld({ lat: 0, lon: -179.98 }, 'gfs', 'held', 'f002', 0)).toMatchObject({ point: here });
  } finally { vi.unstubAllGlobals(); }
});

it('rechecks a changed offline target, repairs only its Windgram and leaves the manual slots alone', async () => {
  const db = await openPackStore();
  const pinned = fixtureBuild(), { manifest } = pinned;
  const api = 'https://api.test', now = Date.parse(manifest.cycle);
  const held = { ...run, buildId: manifest.buildId, model: manifest.model, cycle: manifest.cycle, throughMs: now + 3600000 };
  const previous = { lat: 45.2, lon: 6.1 }, point = { lat: 45, lon: 6 };
  const pack: Pack = {
    ...area, bounds: [5, 44, 7, 46], siteVersion: SITE_TILES.version, airspaceTag: '',
    whole: true, map: true, builds: [held], points: [previous]
  };
  await db.put('packs', pack);
  await markPoint(db, held.buildId, previous);
  const caches = {
    open: async () => ({
      keys: async () => [],
      match: async (url: string) => url.startsWith(api) ? Response.json(fixtureLatest(manifest, api)) : undefined
    }),
    keys: async () => []
  } as unknown as CacheStorage;
  vi.stubGlobal('caches', caches);
  let online = false;
  const fetch = vi.fn(async (url: RequestInfo | URL) => {
    if (!online) throw new TypeError('offline');
    return Response.json(fixturePointSample(pinned, String(url)));
  });
  const packs = createPacks({ api, origin: 'https://app.test', airspaceTag: '', caches, settings: NO_SETTINGS, now: () => now, fetch });
  const listed = () => packs.state().packs[0]!;
  const whole = () => packWhole(listed(), '', now, servedBuilds(packs.state().packs, now));
  const status = async () => (await inventory(listed(), packs.state().packs, null, now, api))[0]?.models[0]?.status;
  try {
    await packs.retitle({ launches: [], recent: [previous], route: null });
    expect(whole()).toBe(true);
    await packs.retitle({ launches: [], recent: [point], route: null });
    expect(fetch).not.toHaveBeenCalled();
    expect(await status()).toBe('Queued');
    expect(whole()).toBe(false);
    expect(await hasPoint(db, held.buildId, previous)).toBe(false);
    online = true;
    await packs.addPoint(pack.id, point);
    expect(fetch).toHaveBeenCalled();
    expect(await hasPoint(db, held.buildId, point)).toBe(true);
    expect(await status()).toBeNull();
    expect(whole()).toBe(true);
    expect(listed().points).toEqual([point]);
    expect(listed().added).toBeUndefined();
    fetch.mockClear();
    await packs.addPoint(pack.id, point);
    expect(fetch).not.toHaveBeenCalled();
  } finally { packs.dispose(); db.close(); }
});

it('does not credit point rows to a different build if a cached manifest is wrong', async () => {
  const db = await openPackStore();
  const { manifest } = fixtureBuild();
  const caches = { open: async () => ({ match: async () => Response.json(fixtureLatest(manifest)) }) } as unknown as CacheStorage;
  const fetch = vi.fn(async () => { throw new Error('unexpected'); });
  try {
    expect(await downloadPoints({
      api: 'https://api.test', store: db, caches, fetch, now: () => Date.parse(manifest.cycle)
    }, run, [here], new AbortController().signal, () => {})).toBe(false);
    expect(await hasPoint(db, run.buildId, here)).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  } finally { db.close(); }
});
