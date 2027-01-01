/** Two tabs use one worker. Only the other tab receives the server's rollback. */
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { createLiveFeed } from '@av/feed/live';
import { valueOf } from '@av/feed';
import { PACK_CHANNEL } from '@av/packs/reply';
import { buildCache, openPackStore } from '@av/packs/store';
import { createHeldResponder } from '@av/packs/worker';
import { fixtureLatest, fixtureManifestV5, FIXTURE_BUILD_ID } from './forecast-fixture';
import { waitFor } from './wait-for.js';

const api = 'https://api.test';
const a = FIXTURE_BUILD_ID, b = a.slice(0, -1) + '1';
const builds = [a, b].map(buildId => fixtureLatest(fixtureManifestV5({ buildId, layers: ['sfc-temp-c'] })));
const row = { model: 'gfs', available: true, nominalDxMeters: 25000, bounds: [-180, -90, 180, 90] };


afterEach(async () => { await new Promise(resolve => { indexedDB.deleteDatabase('av-packs').onsuccess = resolve; }); });

it.each(['broadcast', 'wake', 'retry', 'renewal', 'no replacement'])('withdraws a stored run in a warm feed on %s', async mode => {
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
  const worker = createHeldResponder({
    store: async () => db, caches, now,
    ...mode === 'broadcast' ? { channel } : {},
    fetch: async () => {
      if (!connected) throw new TypeError('offline');
      return Response.json({ models: [{ ...row, latestBuildId: b, rolledBackFrom: [a], activation: [1, 2] }] });
    }
  });
  const fetchImpl: typeof fetch = async (to, init) => {
    const req = new Request(to, init);
    return worker.respond(req, new URL(req.url));
  };
  const feed = createLiveFeed({ api, fetch: fetchImpl, now, offline: async () => { throw new Error('must stay lazy'); } });
  const read = () => {
    feed.beginDraw();
    const first = valueOf(feed.runs({ lat: 47.3, lon: 11.4 }))?.[0];
    feed.endDraw();
    return first;
  };
  try {
    await db.put('meta', JSON.stringify({ models: [{ ...row, latestBuildId: a }] }), 'catalog');
    for (const [i, { manifest: { buildId, cycle, model } }] of builds.entries()) {
      if (mode === 'no replacement' && i) continue;
      await db.put('packs', {
        id: 'p' + i, name: 'p', bounds: [11, 47, 12, 48], detail: [], createdAt: 0, airspaceTag: '',
        builds: [{ buildId, cycle, model, throughMs: now() + 3600000, held: true, heldAt: now() - i * 20000 }]
      });
    }
    await worker.refresh();
    await waitFor(() => expect(read()?.buildId).toBe(a));
    elapsed += 120000;
    connected = true;
    expect((await fetchImpl(api + '/v1/catalog')).headers.has('x-av-device')).toBe(false);
    connected = false;
    if (mode === 'retry') feed.retry();
    if (mode === 'renewal') elapsed += 600000;
    if (mode !== 'broadcast' && mode !== 'retry') feed.renew();
    if (mode === 'no replacement') {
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

it('never opens a pack database for a clean profile on wake or reconnect', async () => {
  const open = vi.spyOn(indexedDB, 'open');
  const fetch = vi.fn(async () => Response.json({ models: [] }));
  const feed = createLiveFeed({ api, fetch });
  try {
    feed.renew();
    feed.retry();
    await waitFor(() => expect(fetch).toHaveBeenCalled());
    expect(open).not.toHaveBeenCalled();
  } finally { feed.dispose(); }
});
