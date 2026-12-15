import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { createPacks, followsSaved } from './packs';
import { openPackStore, packAge, type PackBuild } from './pack-store';

afterEach(async () => { await new Promise(resolve => { indexedDB.deleteDatabase('av-packs').onsuccess = resolve; }); });

/** A device whose API is unreachable: packs are recorded, nothing downloads. */
function device(off = false, keepWorker?: () => boolean) {
  const worker = vi.fn(async (_wanted: boolean) => {});
  const caches = { open: async () => ({ keys: async () => [], match: async () => undefined }), keys: async () => [], delete: async () => true } as unknown as CacheStorage;
  const packs = createPacks({ api: 'https://api.test', origin: 'https://app.test', caches, worker, keepWorker, off: async () => off, fetch: async () => { throw new TypeError('Failed to fetch'); } });
  return { packs, worker };
}
const launch = { lat: 46.2, lon: 7.1, name: 'Verbier' }, other = { lat: 45.9, lon: 6.9, name: 'Planpraz' };

it('keeps a pack for each saved launch and the route, and drops them when they are unsaved', async () => {
  const { packs, worker } = device();
  await packs.sync({ launches: [launch, other], recent: [{ lat: 46.21, lon: 7.12 }], route: [{ lat: 46.2, lon: 7.1 }, { lat: 46.5, lon: 7.6 }] });
  const held = packs.state.value.packs;
  expect(held.map(pack => pack.name).sort()).toEqual(['Planpraz', 'Route', 'Verbier']);
  expect(held.every(followsSaved)).toBe(true);
  const verbier = held.find(pack => pack.name === 'Verbier')!;
  // Full wind detail close to the launch, and the forecasts of the launches inside the pack.
  expect(verbier.detail).toHaveLength(1);
  expect(held.find(pack => pack.name === 'Route')).toMatchObject({
    line: [{ lat: 46.2, lon: 7.1 }, { lat: 46.5, lon: 7.6 }],
    points: [{ lat: 46.2, lon: 7.1 }, { lat: 46.21, lon: 7.12 }, { lat: 46.5, lon: 7.6 }]
  });
  expect(verbier.bounds[3] - verbier.bounds[1]).toBeCloseTo(0.5);
  expect(verbier.points).toEqual([{ lat: 46.2, lon: 7.1 }, { lat: 46.21, lon: 7.12 }]);
  expect(packs.state.value.failed).toBe('network');
  expect(worker).toHaveBeenLastCalledWith(true);

  await packs.sync({ launches: [launch], recent: [], route: null });
  expect(packs.state.value.packs.map(pack => pack.name)).toEqual(['Verbier']);
  await packs.sync({ launches: [], recent: [], route: null });
  expect(packs.state.value.packs).toEqual([]);
  expect(worker).toHaveBeenLastCalledWith(false);
  packs.dispose();
});

it('renames a saved launch pack without starting another download', async () => {
  const { packs } = device();
  await packs.sync({ launches: [launch], recent: [], route: null });
  const before = packs.state.value.packs[0];
  await packs.retitle({ launches: [{ ...launch, name: 'Col' }], recent: [], route: null });
  expect(packs.state.value.packs).toMatchObject([{ id: before?.id, name: 'Col', bounds: before?.bounds }]);
  expect(packs.state.value.active).toBeNull();
  packs.dispose();
});

it('keeps the packs and reports the failure when the worker cannot register', async () => {
  const { packs, worker } = device(), logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  worker.mockRejectedValue(new DOMException('denied', 'SecurityError'));
  await packs.sync({ launches: [launch], recent: [], route: null });
  expect(packs.state.value.packs.map(pack => pack.name)).toEqual(['Verbier']);
  expect(logged).toHaveBeenCalledWith('Service worker registration failed', expect.any(DOMException));
  logged.mockRestore();
  packs.dispose();
});

it('keeps the installed app\'s worker when its last pack goes, and removes it when packs are switched off', async () => {
  const { packs, worker } = device(false, () => true);
  await packs.sync({ launches: [launch], recent: [], route: null });
  await packs.sync({ launches: [], recent: [], route: null });
  const id = (await packs.add({ name: 'Area', bounds: [6, 45, 7, 46] }), packs.state.value.packs[0]!.id);
  await packs.remove(id);
  expect(worker.mock.calls.map(([wanted]) => wanted)).not.toContain(false);
  packs.dispose();
  const off = device(true, () => true);
  await off.packs.sync();
  expect(off.worker).toHaveBeenLastCalledWith(false);
  off.packs.dispose();
});

it('leaves a pack the pilot framed alone, and gives it the launches inside it', async () => {
  const { packs } = device();
  await packs.add({ name: 'Valais', bounds: [6.8, 45.8, 7.6, 46.5] });
  await packs.sync({ launches: [], recent: [launch], route: null });
  const [pack] = packs.state.value.packs;
  expect(pack).toMatchObject({ name: 'Valais', points: [{ lat: 46.2, lon: 7.1 }] });
  // A pack added beside what is saved has its launches before it downloads.
  await packs.add({ id: 'next', name: 'Next', bounds: [6.8, 45.8, 7.6, 46.5] }, { launches: [], recent: [launch], route: null });
  expect(await (await openPackStore()).get('packs', 'next')).toMatchObject({ points: [{ lat: 46.2, lon: 7.1 }] });
  await packs.remove('next');
  expect(followsSaved(pack!)).toBe(false);
  // A route too long for one pack gets none.
  await packs.sync({ launches: [], recent: [], route: [{ lat: 40, lon: 0 }, { lat: 46, lon: 9 }] });
  expect(packs.state.value.packs.map(item => item.name)).toEqual(['Valais']);
  await packs.remove(pack!.id);
  expect(await (await openPackStore()).count('packs')).toBe(0);
  packs.dispose();
});

it('deletes a pack at once but sweeps only when no download holds the lock', async () => {
  // A lock another tab's download holds until `release`.
  let release = () => {}, held = true;
  const waiting: Array<() => void> = [], request = vi.fn(async (_name: string, ...rest: unknown[]) => {
    const work = rest.at(-1) as (lock: object | null) => Promise<unknown>, options = rest.length > 1 ? rest[0] as { ifAvailable?: boolean } : {};
    if (held && options.ifAvailable) return work(null);
    if (held) await new Promise<void>(resolve => waiting.push(resolve));
    return work({});
  });
  const deleted: string[] = [], caches = { open: async () => ({ keys: async () => [], match: async () => undefined }), keys: async () => ['av-build-orphan'], delete: async (name: string) => { deleted.push(name); return true; } } as unknown as CacheStorage;
  const db = await openPackStore();
  await db.put('packs', { id: 'a', name: 'A', bounds: [6.8, 45.8, 7.6, 46.5], detail: [], createdAt: 0, builds: [] });
  await db.put('packs', { id: 'b', name: 'B', bounds: [6.8, 45.8, 7.6, 46.5], detail: [], createdAt: 0, builds: [] });
  const packs = createPacks({ api: 'https://api.test', origin: 'https://app.test', caches, locks: { request } as never, off: async () => false, fetch: async () => { throw new TypeError('Failed to fetch'); } });
  release = () => { held = false; for (const next of waiting.splice(0)) next(); };
  await packs.remove('a');
  // Gone from the list; the run another tab may just have recorded is not swept from under it.
  expect(packs.state.value.packs.map(pack => pack.id)).toEqual(['b']);
  expect(deleted).toEqual([]);
  release();
  await vi.waitFor(() => expect(deleted).toContain('av-build-orphan'));
  // With the lock free the sweep runs before the delete returns.
  deleted.length = 0;
  await packs.remove('b');
  expect(deleted).toContain('av-build-orphan');
  expect(await db.count('packs')).toBe(0);
  db.close();
  packs.dispose();
});

it('keeps the box a moved route still serves when the new download stops', async () => {
  const { packs } = device(), route = [{ lat: 46.2, lon: 7.1 }, { lat: 46.5, lon: 7.6 }];
  await packs.sync({ launches: [], recent: [], route });
  const db = await openPackStore(), stored = await db.get('packs', 'route');
  const run: PackBuild = { model: 'gfs', buildId: 'build-a', cycle: '2026-12-06T06:00:00.000Z', throughMs: Date.now() + 3_600_000, held: true };
  await db.put('packs', { ...stored!, builds: [run], whole: true, map: true });
  db.close();
  await packs.sync({ launches: [], recent: [], route: [{ lat: 46.3, lon: 7.2 }, { lat: 46.6, lon: 7.7 }] });
  const pack = packs.state.value.packs.find(item => item.id === 'route');
  expect(pack).toMatchObject({ moved: true, whole: false, covered: stored!.bounds });
  expect(pack!.bounds).not.toEqual(stored!.bounds);
  packs.dispose();
});

it('packs a route when it is asked for, and at most eight saved launches', async () => {
  const { packs, worker } = device(), route = [{ lat: 46.2, lon: 7.1 }, { lat: 46.5, lon: 7.6 }];
  await packs.sync({ launches: [], recent: [], route });
  expect(packs.state.value.packs.map(pack => pack.id)).toEqual(['route']);
  expect(worker).toHaveBeenCalledWith(true);
  await packs.sync({ launches: [], recent: [], route: null });
  expect(packs.state.value.packs).toEqual([]);
  await packs.sync({ launches: Array.from({ length: 10 }, (_, index) => ({ lat: 40 + index, lon: 7, name: `Launch ${index}` })), recent: [], route: null });
  expect(packs.state.value.packs).toHaveLength(8);
  packs.dispose();
});

it('lists packs where the browser has no storage estimate, and leaves a pack that stopped short not whole', async () => {
  const caches = { open: async () => ({ keys: async () => [], match: async () => undefined }), keys: async () => [], delete: async () => true } as unknown as CacheStorage;
  const packs = createPacks({ api: 'https://api.test', origin: 'https://app.test', caches, storage: {} as StorageManager, fetch: async () => { throw new TypeError('Failed to fetch'); } });
  await packs.add({ id: 'valais', name: 'Valais', bounds: [6.8, 45.8, 7.6, 46.5] });
  expect(packs.state.value).toMatchObject({ busy: false, failed: 'network', usage: null, packs: [{ id: 'valais' }] });
  expect(packs.state.value.packs[0]!.whole).toBeFalsy();
  expect(packs.progress()).toBeNull();
  packs.dispose();
});

it('stores nothing while packs are switched off', async () => {
  const { packs, worker } = device(true);
  await packs.add({ name: 'Valais', bounds: [6.8, 45.8, 7.6, 46.5] });
  await packs.sync({ launches: [launch], recent: [], route: null });
  expect(packs.state.value.packs).toEqual([]);
  expect(worker).not.toHaveBeenCalledWith(true);
  packs.dispose();
});

it('says how old what a pack holds is, from its last sync or else its newest run', () => {
  const at = Date.UTC(2026, 11, 6, 12), run = (heldAt: number, held = true): PackBuild => ({ model: 'gfs', buildId: `b${heldAt}`, cycle: '2026-12-06T06:00:00.000Z', throughMs: at, held, heldAt });
  const ages = [20_000, 60_000, 59 * 60_000 + 59_000, 3_600_000, 47 * 3_600_000, 48 * 3_600_000, 9 * 86_400_000].map(ago => packAge({ createdAt: 0, syncedAt: at - ago, builds: [run(0)] }, at));
  expect(ages).toEqual(['just now', '1 min ago', '59 min ago', '1 h ago', '47 h ago', '2 d ago', '9 d ago']);
  // A pack stored before syncs were timed: its newest held run. One that holds no run has no age, and a clock set back reads as now.
  expect(packAge({ createdAt: 0, builds: [run(at - 7_200_000), run(at - 600_000), run(at - 1_000, false)] }, at)).toBe('10 min ago');
  // A sync that stored a run and then failed: the run is what it holds, however long ago a sync last finished.
  expect(packAge({ createdAt: 0, syncedAt: at - 2 * 86_400_000, builds: [run(at - 300_000)] }, at)).toBe('5 min ago');
  expect(packAge({ createdAt: at - 3 * 86_400_000, builds: [{ ...run(0), heldAt: undefined }] }, at)).toBe('3 d ago');
  expect(packAge({ createdAt: at, syncedAt: at, builds: [run(at, false)] }, at)).toBeNull();
  expect(packAge({ createdAt: at, syncedAt: at + 5_000, builds: [run(at)] }, at)).toBe('just now');
});

it('includes route turnpoints in pack.points, deduplicated against saved/recent launches and evenly sampled on long routes', async () => {
  const { packs } = device();
  const tp1 = { lat: 46.2, lon: 7.1 }; // matches saved `launch`
  const tp2 = { lat: 46.25, lon: 7.2 };
  const tp3 = { lat: 46.3, lon: 7.3 };
  // Closed loop returning to tp1 + a recent point inside the route box.
  await packs.sync({ launches: [launch], recent: [{ lat: 46.22, lon: 7.15 }], route: [tp1, tp2, tp3, tp1] });
  const routePack = packs.state.value.packs.find(pack => pack.id === 'route')!;
  expect(routePack.points).toEqual([tp1, { lat: 46.22, lon: 7.15 }, tp2, tp3]);

  // Route with exactly 12 unique in-bounds turnpoints retains all turnpoints in order.
  const twelvePointRoute = Array.from({ length: 12 }, (_, i) => ({ lat: 46 + i * 0.05, lon: 7 + i * 0.05 }));
  await packs.sync({ launches: [], recent: [], route: twelvePointRoute });
  const exact = packs.state.value.packs.find(pack => pack.id === 'route')!;
  expect(exact.points).toEqual(twelvePointRoute);

  // 20-turnpoint out-and-goal route retains 12 evenly spaced points including start and destination.
  const route20 = Array.from({ length: 20 }, (_, i) => ({ lat: 46 + i * 0.05, lon: 7 + i * 0.05 }));
  await packs.sync({ launches: [], recent: [], route: route20 });
  const capped20 = packs.state.value.packs.find(pack => pack.id === 'route')!;
  expect(capped20.line).toHaveLength(20);
  expect(capped20.points).toEqual([0, 2, 3, 5, 7, 9, 10, 12, 14, 16, 17, 19].map(i => route20[i]!));
  expect(capped20.points![0]).toEqual(route20[0]);
  expect(capped20.points!.at(-1)).toEqual(route20.at(-1));

  // 30-turnpoint out-and-goal route retains 12 evenly spaced points including start and destination.
  const route30 = Array.from({ length: 30 }, (_, i) => ({ lat: 46 + i * 0.05, lon: 7 + i * 0.05 }));
  await packs.sync({ launches: [], recent: [], route: route30 });
  const capped30 = packs.state.value.packs.find(pack => pack.id === 'route')!;
  expect(capped30.line).toHaveLength(30);
  expect(capped30.points).toEqual([0, 3, 5, 8, 11, 13, 16, 18, 21, 24, 26, 29].map(i => route30[i]!));
  expect(capped30.points![0]).toEqual(route30[0]);
  expect(capped30.points!.at(-1)).toEqual(route30.at(-1));

  // Closed-loop out-and-return route matching line[0] deduplicates cleanly and retains the far turnaround.
  const outbound = Array.from({ length: 16 }, (_, i) => ({ lat: 46.2 + i * 0.05, lon: 7.1 + i * 0.05 }));
  const farTurnaround = outbound.at(-1)!;
  const outAndReturn = [...outbound, ...outbound.slice(0, -1).reverse()];
  await packs.sync({ launches: [], recent: [], route: outAndReturn });
  const loopPack = packs.state.value.packs.find(pack => pack.id === 'route')!;
  expect(loopPack.points).toHaveLength(12);
  expect(loopPack.points![0]).toEqual(outbound[0]);
  expect(loopPack.points!.at(-1)).toEqual(farTurnaround);

  // Out-and-return anchored at saved `launch` keeps launches first, deduplicates to 5 decimals, and retains the far turnaround.
  const recentPoint = { lat: 46.22, lon: 7.15 };
  const launchLoop = [
    { lat: launch.lat + 0.000001, lon: launch.lon }, // within 5-decimal pointKey of `launch`
    ...outbound.slice(1),
    { lat: launch.lat, lon: launch.lon }
  ];
  await packs.sync({ launches: [launch], recent: [recentPoint], route: launchLoop });
  const launchLoopPack = packs.state.value.packs.find(pack => pack.id === 'route')!;
  expect(launchLoopPack.points).toHaveLength(14); // 2 launches + 12 route candidates
  expect(launchLoopPack.points!.slice(0, 2)).toEqual([{ lat: launch.lat, lon: launch.lon }, recentPoint]);
  expect(launchLoopPack.points!.at(-1)).toEqual(farTurnaround);
  packs.dispose();
});

it('surfaces storage.persist() and storage.persisted() state and guards Safari < 17 missing storage.estimate', async () => {
  const caches = { open: async () => ({ keys: async () => [], match: async () => undefined }), keys: async () => [], delete: async () => true } as unknown as CacheStorage;
  const persist = vi.fn(async () => true);
  const persisted = vi.fn(async () => false);
  const estimate = vi.fn(async () => ({ usage: 5_000_000, quota: 100_000_000 }));
  const packs = createPacks({
    api: 'https://api.test', origin: 'https://app.test', caches,
    storage: { estimate, persist, persisted },
    fetch: async () => { throw new TypeError('Failed to fetch'); }
  });
  await vi.waitFor(() => expect(packs.state.value.persisted).toBe(false));
  expect(packs.state.value).toMatchObject({ usage: 5_000_000, quota: 100_000_000, persisted: false });

  persisted.mockResolvedValue(true);
  await packs.add({ id: 'alps', name: 'Alps', bounds: [6.8, 45.8, 7.6, 46.5] });
  expect(persist).toHaveBeenCalledTimes(1);
  expect(packs.state.value.persisted).toBe(true);
  packs.dispose();

  // Denied persist() without persisted() still surfaces persisted: false.
  const denied = createPacks({
    api: 'https://api.test', origin: 'https://app.test', caches,
    storage: { persist: vi.fn(async () => false) },
    fetch: async () => { throw new TypeError('Failed to fetch'); }
  });
  await denied.add({ id: 'denied', name: 'Denied', bounds: [6.8, 45.8, 7.6, 46.5] });
  await vi.waitFor(() => expect(denied.state.value.persisted).toBe(false));
  expect(denied.state.value).toMatchObject({ usage: null, quota: null, persisted: false });
  denied.dispose();
});

it('does not block add() or sync() while storage.persist() stays pending, and updates state once it settles', async () => {
  const caches = { open: async () => ({ keys: async () => [], match: async () => undefined }), keys: async () => [], delete: async () => true } as unknown as CacheStorage;
  const worker = vi.fn(async (_wanted: boolean) => {});
  const resolvers: Array<(granted: boolean) => void> = [];
  const persist = vi.fn(() => new Promise<boolean>(resolve => { resolvers.push(resolve); }));
  const packs = createPacks({
    api: 'https://api.test', origin: 'https://app.test', caches, worker,
    storage: { persist },
    fetch: async () => { throw new TypeError('Failed to fetch'); }
  });

  // Both add() and sync() complete immediately even though persist() never settled.
  await packs.add({ id: 'alps', name: 'Alps', bounds: [6.8, 45.8, 7.6, 46.5] });
  expect(packs.state.value.packs.map(pack => pack.id)).toEqual(['alps']);
  expect(packs.state.value.persisted).toBeNull();
  expect(worker).toHaveBeenCalledWith(true);

  await packs.sync({ launches: [launch], recent: [], route: null });
  expect(packs.state.value.packs.map(pack => pack.name).sort()).toEqual(['Alps', 'Verbier']);
  expect(packs.state.value.persisted).toBeNull();
  expect(persist).toHaveBeenCalledTimes(2);

  // Once the prompt settles, persisted state updates without needing another sync.
  resolvers[0]!(true);
  await vi.waitFor(() => expect(packs.state.value.persisted).toBe(true));
  resolvers[1]!(true);
  packs.dispose();
});

it('dedupes cached map assets and returns incremental delta with headroom from packs.estimate', async () => {
  const assetUrls = new Map<string, Response>();
  const caches = {
    open: async (name: string) => ({
      keys: async () => name === 'av-assets-v1' ? [...assetUrls.keys()].map(url => ({ url })) : [],
      match: async (url: string) => name === 'av-assets-v1' ? assetUrls.get(url)?.clone() : undefined
    }),
    keys: async () => assetUrls.size ? ['av-assets-v1'] : [],
    delete: async () => true
  } as unknown as CacheStorage;
  const fetchImpl = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).endsWith('/v1/catalog')) return Response.json({ models: [] });
    return new Response(null, { status: 404 });
  });
  const packs = createPacks({ api: 'https://api.test', origin: 'https://app.test', caches, fetch: fetchImpl });
  const bounds: [number, number, number, number] = [6.8, 45.8, 7.6, 46.5];
  const controller = new AbortController();

  const first = await packs.estimate(bounds, controller.signal);
  expect(first.map).toBeGreaterThan(0);
  expect(first.weather).toBe(0);
  expect(first.headroom).toBe(0);

  // Caching the shared site index reduces the incremental map estimate without any extra network calls.
  const callsBefore = fetchImpl.mock.calls.length;
  const { SITE_TILES } = await import('../sites/site-tiles');
  assetUrls.set(`https://app.test/sites/${SITE_TILES.version}/index.json`, new Response('{}'));
  const second = await packs.estimate(bounds, controller.signal);
  expect(second.map).toBeLessThan(first.map);
  expect(fetchImpl.mock.calls.length).toBe(callsBefore);
  packs.dispose();
});
