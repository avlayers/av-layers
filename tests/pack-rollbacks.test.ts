/** Two tabs use one worker. Only the other tab receives the server's rollback. */
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { createLiveFeed } from '@av/feed/live';
import { valueOf } from '@av/feed';
import { PACK_CHANNEL } from '@av/packs/reply';
import { buildCache, openPackStore, sweepPackStore } from '@av/packs/store';
import { createHeldResponder } from '@av/packs/worker';
import { fixtureLatest, fixtureManifestV5, FIXTURE_BUILD_ID } from './forecast-fixture';
import { waitFor } from './wait-for.js';

const api = 'https://api.test';
const a = FIXTURE_BUILD_ID, b = a.slice(0, -1) + '1';
const builds = [a, b].map(buildId => fixtureLatest(fixtureManifestV5({ buildId, layers: ['sfc-temp-c'] })));
const row = { model: 'gfs', available: true, nominalDxMeters: 25000, bounds: [-180, -90, 180, 90] };

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await new Promise(resolve => { indexedDB.deleteDatabase('av-packs').onsuccess = resolve; });
});

const checks = ['broadcast', 'wake', 'retry', 'renewal'];
it.each([
  ...checks.map(mode => ({ mode, source: 'device', replacement: true })),
  // The list came from the network, then connectivity dropped before the latest pointer.
  ...checks.map(mode => ({ mode, source: 'mixed', replacement: false })),
  { mode: 'wake', source: 'device', replacement: false },
  // The tab loaded online. The first saved response may only come after a wake or retry.
  ...checks.map(mode => ({ mode, source: 'network', replacement: false })),
  ...checks.map(mode => ({ mode, source: 'network', replacement: true })),
  { mode: 'cold', source: 'network', replacement: false },
  { mode: 'cold without marker', source: 'network', replacement: false },
  { mode: 'cold without marker', source: 'network', replacement: true },
  { mode: 'cold before worker control', source: 'network', replacement: false },
  { mode: 'cold after last area deleted', source: 'network', replacement: false },
  { mode: 'cold transient probe', source: 'network', replacement: false },
  { mode: 'cold transient read', source: 'network', replacement: false }
])('withdraws $source runs on $mode (replacement: $replacement)', async ({ mode, source, replacement }) => {
  let networkList = source === 'mixed', lagging = source === 'network';
  vi.stubGlobal('localStorage', {
    getItem: () => mode === 'cold' || mode === 'cold transient read' ? '1' : null,
    setItem: () => { throw new DOMException('Quota', 'QuotaExceededError'); }
  });
  let elapsed = 1000;
  const now = () => Date.parse(builds[0]!.manifest.createdAt) + elapsed;
  const db = await openPackStore();
  const channel = new BroadcastChannel(PACK_CHANNEL);
  let connected = false;
  const caches = {
    open: async (name: string) => ({
      keys: async () => [],
      match: async () => {
        const entry = builds.find(build => buildCache(build.manifest.buildId) === name);
        return entry && Response.json(entry);
      }
    }) as unknown as Cache
  };
  const network: typeof fetch = async request => {
    const url = request instanceof Request ? request.url : String(request);
    if (lagging && url.includes('/latest')) return Response.json(builds[0]);
    if ((lagging || networkList) && url.endsWith('catalog')) {
      networkList = false;
      return Response.json({ models: [{ ...row, latestBuildId: a }] });
    }
    if (!connected) throw new TypeError('offline');
    return Response.json({ models: [{ ...row, latestBuildId: b, rolledBackFrom: [a], activation: [1, 2] }] });
  };
  const worker = createHeldResponder({
    store: async () => db, caches, now,
    ...mode === 'broadcast' ? { channel } : {},
    fetch: network
  });
  const fetchImpl: typeof fetch = async (to, init) => {
    const req = new Request(to, init);
    const url = new URL(req.url);
    return worker.handles(url) ? worker.respond(req, url) : network(req);
  };
  const start = (fetch = fetchImpl) => createLiveFeed({ api, fetch, now, offline: async () => { throw new Error('must stay lazy'); } });
  let feed = start();
  const read = () => {
    feed.beginDraw();
    const first = valueOf(feed.runs({ lat: 47.3, lon: 11.4 }))?.[0];
    feed.endDraw();
    return first;
  };
  try {
    await db.put('meta', JSON.stringify({ models: [{ ...row, latestBuildId: a }] }), 'catalog');
    for (const [i, { manifest: { buildId, cycle, model } }] of builds.entries()) {
      if (!replacement && i) continue;
      await db.put('packs', {
        id: 'p' + i, name: 'p', bounds: [11, 47, 12, 48], detail: [], createdAt: 0, airspaceTag: '',
        builds: [{ buildId, cycle, model, throughMs: now() + 3600000, held: true, heldAt: now() - i * 20000 }]
      });
    }
    await worker.refresh();
    await waitFor(() => expect(read()?.buildId).toBe(a));
    lagging = false;
    elapsed += 120000;
    connected = true;
    expect((await fetchImpl(api + '/v1/catalog')).headers.has('x-av-device')).toBe(false);
    connected = false;
    if (mode.startsWith('cold')) {
      // This new tab missed the broadcast. The edge still serves A on both endpoints.
      feed.dispose();
      lagging = true;
      // A tab with the marker also checks the registry before the worker takes control.
      if (mode.startsWith('cold transient')) vi.spyOn(indexedDB, 'open').mockImplementationOnce(() => {
        throw new DOMException('Transient failure', 'UnknownError');
      });
      if (mode === 'cold after last area deleted') {
        await db.delete('packs', 'p0');
        await sweepPackStore(db, { keys: async () => [], delete: async () => true }, now());
        await worker.refresh();
      }
      const controlled = mode === 'cold without marker' || mode === 'cold after last area deleted';
      feed = start(controlled ? fetchImpl : network);
      const seen = new Set<string>();
      await waitFor(() => {
        const result = feed.runs({ lat: 47.3, lon: 11.4 });
        for (const run of valueOf(result) ?? []) if (run.buildId) seen.add(run.buildId);
        if (replacement) expect(valueOf(result)?.[0]?.buildId).toBe(b);
        else expect(result.state).toBe('blank');
      });
      expect([...seen]).toEqual(replacement ? [b] : []);
      return;
    }
    if (mode === 'retry') feed.retry();
    if (mode === 'renewal') elapsed += 600000;
    if (mode === 'wake' || mode === 'renewal') feed.renew();
    if (!replacement) {
      await waitFor(() => expect(read()?.buildId).toBeUndefined());
      feed.retry();
      await waitFor(() => expect(feed.runs({ lat: 47.3, lon: 11.4 }).state).toBe('blank'));
    }
    else await waitFor(() => expect(read()?.buildId).toBe(b));
  } finally {
    feed.dispose();
    channel.close();
    db.close();
  }
});

it.each(['empty', 'blocked'])('renews a clean profile without opening storage when the database list is %s', async mode => {
  const open = vi.spyOn(indexedDB, 'open');
  const list = vi.spyOn(indexedDB, 'databases');
  if (mode === 'blocked') list.mockReturnValue(new Promise(() => {}));
  const fetch = vi.fn(async () => Response.json({ models: [] }));
  const feed = createLiveFeed({ api, fetch });
  try {
    feed.renew();
    feed.retry();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(open).not.toHaveBeenCalled();
  } finally { feed.dispose(); }
});

it('starts discovery alongside the network and bounds the wait for a blocked registry', async () => {
  vi.spyOn(indexedDB, 'databases').mockReturnValue(new Promise(() => {}));
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ models: [row] })).mockResolvedValueOnce(Response.json(builds[0]));
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  const feed = createLiveFeed({ api, fetch, now: () => Date.parse(builds[0]!.manifest.createdAt) });
  const read = () => feed.runs({ lat: 47.3, lon: 11.4 });
  try {
    read();
    await vi.advanceTimersByTimeAsync(0);
    read();
    await vi.advanceTimersByTimeAsync(0);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(read().state).toBe('loading');
    await vi.advanceTimersByTimeAsync(1000);
    expect(valueOf(read())?.[0]?.buildId).toBe(a);
  } finally {
    feed.dispose();
    vi.useRealTimers();
  }
});
