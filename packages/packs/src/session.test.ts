import { deferred } from '~tests/client-fetch';
import { waitFor } from '~tests/wait-for.js';
import 'fake-indexeddb/auto';
import { afterEach, expect, it, vi } from 'vitest';
import { NO_SETTINGS } from '~tests/pack-download-fixture';
import { SITE_TILES } from '@av/client/site-version';
import * as download from './download';
import { createLaunchPacks, createPacks, followsSaved } from './session';
import { ASSET_CACHE, buildCache, hasPoint, markPoint, openPackStore, PackQuotaError, pointKey, readPoint, readTiles, writePoint, writeTiles, type PackBuild, type PackPoint } from './store';
import { launchPack, ROUTE_PACK } from './ids';
import { PACK_CHANNEL } from './reply';

afterEach(async () => { await new Promise(resolve => { indexedDB.deleteDatabase('av-packs').onsuccess = resolve; }); });

/** A device whose API is unreachable: packs are recorded, nothing downloads. */
function device(off = false) {
  const worker = vi.fn(async (_wanted: boolean) => {});
  const caches = { open: async () => ({ keys: async () => [], match: async () => undefined }), keys: async () => [], delete: async () => true } as unknown as CacheStorage;
  const packs = createPacks({ api: 'https://api.test', origin: 'https://app.test', airspaceTag: '', settings: NO_SETTINGS, caches, worker, off: async () => off, fetch: async () => { throw new TypeError('Failed to fetch'); } });
  return { packs, worker };
}
const launch = { lat: 46.2, lon: 7.1, name: 'Verbier' }, other = { lat: 45.9, lon: 6.9, name: 'Planpraz' };

it('cancels active and queued work, releases the lock and waits for an explicit retry', async () => {
  const db = await openPackStore();
  const build = { model: 'gfs', buildId: 'held', cycle: new Date().toISOString(), throughMs: Date.now() + 86_400_000, held: true };
  await db.put('packs', { id: 'area', name: 'A', bounds: [6, 45, 7, 46], detail: [], createdAt: 0, builds: [build] });
  const release = vi.fn(), fetch = vi.fn((_input: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  }));
  const caches = { keys: async () => [], open: async () => ({ keys: async () => [] }) } as unknown as CacheStorage;
  const packs = createPacks({ api: 'https://api.test', origin: 'https://app.test', airspaceTag: '', settings: NO_SETTINGS, caches, fetch, awake: async () => release });
  try {
    const run = packs.sync(undefined, true);
    await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    const queued = packs.sync(undefined, true);
    packs.cancel(true);
    expect(release).not.toHaveBeenCalled();
    packs.cancel();
    await Promise.all([run, queued]);
    expect(release).toHaveBeenCalledTimes(1);
    expect(packs.state()).toMatchObject({ busy: false, active: null, failed: null });
    await packs.sync();
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((await db.get('packs', 'area'))?.builds).toEqual([build]);
    fetch.mockRejectedValueOnce(new Error('offline'));
    await packs.sync(undefined, true, 'area');
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally { db.close(); packs.dispose(); }
});

it.each([false, true])('stops just the removed pack on metered retitle (route %s)', async route => {
  const { packs } = device(), db = await openPackStore(), sync = vi.spyOn(download, 'syncPack');
  const saved = { launches: [launch, other], recent: [], route: [launch, other] };
  const keep = { launches: [other], recent: [], route: null };
  const removed = route ? ROUTE_PACK : launchPack(launch);
  try {
    await packs.retitle(saved);
    sync.mockImplementation(async (_, id, signal) => {
      if (id === removed) await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
      return (await db.get('packs', id))!;
    });
    const run = packs.sync(saved, true, removed);
    await waitFor(() => expect(sync).toHaveBeenCalledTimes(1));
    const signal = sync.mock.calls[0]![2];
    const rename = packs.retitle({ ...saved, launches: [{ ...launch, name: 'New' }, other] });
    expect(signal.aborted).toBe(false);
    const queued = packs.sync(undefined, true);
    const sweep = packs.retitle(keep);
    expect(signal.aborted).toBe(true);
    await Promise.all([run, rename, queued, sweep]);
    expect(sync.mock.calls.map(call => call[1])).toEqual([removed, launchPack(other)]);
    expect(sync.mock.calls[1]![2].aborted).toBe(false);
    expect(packs.state()).toMatchObject({ busy: false, active: null, failed: null, packs: [{ id: launchPack(other) }] });
  } finally { sync.mockRestore(); db.close(); packs.dispose(); }
});

it.each(['open', 'new'])('pauses only requested areas for a peer (%s) when cancelled during registration', async when => {
  const stored = new Map<string, string | null>();
  const settings = { read: (key: string) => stored.get(key) ?? null, write: (key: string, value: string | null) => { stored.set(key, value); } };
  const db = await openPackStore();
  const area = { name: 'Other', bounds: [6, 45, 7, 46] as const };
  await db.put('packs', { ...area, id: 'other', detail: [], createdAt: 0, builds: [] });
  const caches = { keys: async () => [], open: async () => ({ keys: async () => [] }) } as unknown as CacheStorage;
  const fetch = vi.fn(async () => { throw new Error('offline'); });
  const env = { api: 'https://api.test', origin: 'https://app.test', airspaceTag: '', caches, fetch, settings };
  let release!: () => void;
  const worker = vi.fn(() => new Promise<void>(resolve => { release = resolve; }));
  const packs = createPacks({ ...env, worker });
  const peer = when === 'open' ? createPacks(env) : undefined;
  const saved = { launches: [launch], recent: [], route: null };
  const run = packs.sync(saved, true, launchPack(launch));
  await waitFor(() => expect(worker).toHaveBeenCalledWith(true));
  const queued = packs.add({ ...area, id: 'queued' });
  packs.cancel();
  release();
  await Promise.all([run, queued]);
  packs.dispose();
  expect(await db.get('packs', 'queued')).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
  const reloaded = peer ?? createPacks(env);
  try {
    await reloaded.sync(saved);
    expect(fetch).toHaveBeenCalledTimes(1);
    await reloaded.sync(saved, true, launchPack(launch));
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally { reloaded.dispose(); db.close(); }
});

it.each(['standalone launch', 'map launch', 'one pack', 'all packs'])('applies a stop and retry in tap order across a lock (%s)', async mode => {
  const stored = new Map<string, string | null>();
  const settings = { read: (key: string) => stored.get(key) ?? null, write: (key: string, value: string | null) => { stored.set(key, value); } };
  const { caches } = fakeCaches([]);
  const fetch = vi.fn(async () => { throw new Error('offline'); });
  const env = { api: 'https://api.test', origin: 'https://app.test', airspaceTag: '', caches, fetch, settings };
  const saved = { launches: [launch], recent: [], route: null };
  const detail = { site: launch, slug: 'verbier', version: 'test' };
  const id = launchPack(launch);
  for (const stopLast of [true, false]) {
    const registering = deferred(), release = deferred(), waiting = deferred();
    const map = createPacks({ ...env, worker: async () => { registering.resolve(); await release.promise; } });
    const request = async (_name: string, _options: unknown, work: () => Promise<void>) => {
      waiting.resolve();
      await release.promise;
      await work();
    };
    const options = { ...env, locks: { request } as Pick<LockManager, 'request'> };
    const areas = mode === 'standalone launch' ? null : createPacks(options);
    const peer = areas ?? createLaunchPacks(options);
    try {
      const first = map.sync(saved, true);
      await registering.promise;
      if (!stopLast) map.cancel();
      const queued = areas && mode !== 'map launch'
        ? areas.sync(saved, true, mode === 'one pack' ? id : undefined)
        : peer.launch(detail, true);
      await waiting.promise;
      if (stopLast) map.cancel();
      release.resolve();
      await Promise.all([first, queued]);
      expect(fetch).toHaveBeenCalledTimes(stopLast ? 0 : 1);
      await peer.launch(detail, false);
      expect(fetch).toHaveBeenCalledTimes(stopLast ? 0 : 2);
    } finally { release.resolve(); map.dispose(); peer.dispose(); }
  }
});

it('merges independent pauses without locks and resumes only the requested launch across tabs', async () => {
  const stored = new Map<string, string | null>();
  let beforeWrite: (() => void) | undefined;
  const settings = {
    read: (key: string) => stored.get(key) ?? null,
    write(key: string, value: string | null) {
      const run = beforeWrite;
      beforeWrite = undefined;
      run?.();
      stored.set(key, value);
    }
  };
  const { caches } = fakeCaches([]);
  const fetch = vi.fn(async () => { throw new Error('offline'); });
  const env = { api: 'https://api.test', origin: 'https://app.test', airspaceTag: '', caches, fetch, settings };
  const map = createPacks(env), site = createLaunchPacks(env);
  const saved = { launches: [launch, other], recent: [], route: null };
  const detail = { site: other, slug: 'planpraz', version: 'v1' };
  try {
    await map.retitle(saved);
    const both = [map.sync(saved, true, launchPack(launch)), site.launch(detail, true)];
    // Two tabs can write at the same time, each having read the same previous value.
    beforeWrite = () => site.cancel();
    map.cancel();
    await Promise.all(both);
    await map.sync(saved);
    await site.launch(detail, false);
    expect(fetch).not.toHaveBeenCalled();
    await map.sync(saved, true, launchPack(launch));
    await site.launch(detail, false);
    expect(fetch).toHaveBeenCalledTimes(1);
    await site.launch(detail, true);
    expect(fetch).toHaveBeenCalledTimes(2);
    await map.sync(saved);
    expect(fetch).toHaveBeenCalledTimes(4);
  } finally { site.dispose(); map.dispose(); }
});

it('stops another tab already downloading the paused area without Web Locks', async () => {
  const bc = stubBroadcastChannel();
  const stored = new Map<string, string | null>();
  const settings = { read: (key: string) => stored.get(key) ?? null, write: (key: string, value: string | null) => { stored.set(key, value); } };
  const { caches } = fakeCaches([]);
  const fetch = vi.fn((_input: unknown, init?: RequestInit) => new Promise<Response>((_, reject) => {
    init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
  }));
  const env = { api: 'https://api.test', origin: 'https://app.test', airspaceTag: '', caches, fetch, settings };
  const map = createPacks(env), site = createLaunchPacks(env);
  try {
    const active = map.sync({ launches: [launch], recent: [], route: null });
    await waitFor(() => expect(fetch).toHaveBeenCalledOnce());
    const queued = site.launch({ site: launch, slug: 'verbier', version: 'test' }, true);
    site.cancel();
    expect(fetch.mock.calls[0]![1]!.signal!.aborted).toBe(true);
    await Promise.all([active, queued]);
    expect(fetch).toHaveBeenCalledOnce();
    expect(map.state().failed).toBeNull();
  } finally { map.dispose(); site.dispose(); bc.restore(); }
});

it('keeps pauses from the former shared list until the pilot resumes each area', async () => {
  const stored = new Map<string, string | null>([['av.packs.paused', [launch, other].map(launchPack).join('|')]]);
  const settings = { read: (key: string) => stored.get(key) ?? null, write: (key: string, value: string | null) => { stored.set(key, value); } };
  const { caches } = fakeCaches([]);
  const fetch = vi.fn(async () => { throw new Error('offline'); });
  const packs = createPacks({ api: 'https://api.test', origin: 'https://app.test', airspaceTag: '', caches, fetch, settings });
  const saved = { launches: [launch, other], recent: [], route: null };
  try {
    await packs.sync(saved);
    expect(fetch).not.toHaveBeenCalled();
    await packs.sync(saved, true, launchPack(launch));
    await packs.sync(saved);
    expect(fetch).toHaveBeenCalledTimes(2);
    await packs.sync(saved, true);
    expect(fetch).toHaveBeenCalledTimes(4);
  } finally { packs.dispose(); }
});

it('tells its listeners each state, and keeps a mark while the device holds a pack', async () => {
  const stored = new Map<string, string | null>([['av.packs', null]]), caches = { keys: async () => [], delete: async () => true, open: async () => ({ keys: async () => [] }) } as unknown as CacheStorage;
  // The browser's own `fetch` refuses to be called as a method.
  const receivers = new Set<unknown>();
  const request = async function (this: unknown): Promise<Response> { receivers.add(this); throw new TypeError('Failed to fetch'); };
  const packs = createPacks({ api: 'https://api.test', origin: 'https://app.test', airspaceTag: '', caches, fetch: request,
    settings: { read: () => null, write: (key, value) => { stored.set(key, value); } } });
  const seen = vi.fn();
  packs.subscribe(seen);
  await packs.add({ id: 'area', name: 'A', bounds: [6, 45, 7, 46] });
  expect(seen).toHaveBeenCalledWith(expect.objectContaining({ busy: true }));
  expect(seen).toHaveBeenLastCalledWith(packs.state());
  expect(packs.state()).toMatchObject({ busy: false, failed: 'network', packs: [{ id: 'area' }] });
  expect(stored.get('av.packs')).toBe('1');
  expect([...receivers]).toEqual([undefined]);
  await packs.remove('area');
  expect(stored.get('av.packs')).toBeNull();
  packs.dispose();
});

it('keeps a pack for each saved launch and the route, and drops them when they are unsaved', async () => {
  const { packs, worker } = device();
  await packs.sync({ launches: [launch, other], recent: [{ lat: 46.21, lon: 7.12 }], route: [{ lat: 46.2, lon: 7.1 }, { lat: 46.5, lon: 7.6 }] });
  const held = packs.state().packs;
  expect(held.map(pack => pack.name).sort()).toEqual(['Planpraz', 'Route', 'Verbier']);
  expect(held.every(followsSaved)).toBe(true);
  const verbier = held.find(pack => pack.name === 'Verbier')!;
  // Full wind detail close to the launch, and the forecasts of the launches inside the pack.
  expect(verbier.detail).toHaveLength(1);
  const route = held.find(pack => pack.name === 'Route')!;
  expect(route.line).toEqual([{ lat: 46.2, lon: 7.1 }, { lat: 46.5, lon: 7.6 }]);
  expect(route.points!.slice(0, 3)).toEqual([{ lat: 46.2, lon: 7.1 }, { lat: 46.21, lon: 7.12 }, { lat: 46.5, lon: 7.6 }]);
  expect(route.points).toContainEqual({ lat: 46.35, lon: 7.35 });
  expect(new Set(route.points!.map(pointKey)).size).toBe(route.points!.length);
  expect(verbier.bounds[3] - verbier.bounds[1]).toBeCloseTo(0.5);
  expect(verbier.points).toEqual([{ lat: 46.2, lon: 7.1 }, { lat: 46.21, lon: 7.12 }]);
  expect(packs.state().failed).toBe('network');
  expect(worker).toHaveBeenLastCalledWith(true);

  await packs.sync({ launches: [launch], recent: [], route: null });
  expect(packs.state().packs.map(pack => pack.name)).toEqual(['Verbier']);
  await packs.sync({ launches: [], recent: [], route: null });
  expect(packs.state().packs).toEqual([]);
  expect(worker).not.toHaveBeenCalledWith(false);
  packs.dispose();
});

it('renames a saved launch pack without starting another download', async () => {
  const { packs } = device();
  await packs.sync({ launches: [launch], recent: [], route: null });
  const before = packs.state().packs[0];
  await packs.retitle({ launches: [{ ...launch, name: 'Col' }], recent: [], route: null });
  expect(packs.state().packs).toMatchObject([{ id: before?.id, name: 'Col', bounds: before?.bounds }]);
  expect(packs.state().active).toBeNull();
  packs.dispose();
});

it('keeps the packs and reports the failure when the worker cannot register', async () => {
  const { packs, worker } = device(), logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  worker.mockRejectedValue(new DOMException('denied', 'SecurityError'));
  await packs.sync({ launches: [launch], recent: [], route: null });
  expect(packs.state().packs.map(pack => pack.name)).toEqual(['Verbier']);
  expect(logged).toHaveBeenCalledWith('Service worker registration failed', expect.any(DOMException));
  logged.mockRestore();
  packs.dispose();
});

it('keeps the worker when the last pack goes, and removes it when packs are switched off', async () => {
  const { packs, worker } = device();
  await packs.sync({ launches: [launch], recent: [], route: null });
  await packs.sync({ launches: [], recent: [], route: null });
  const id = (await packs.add({ name: 'Area', bounds: [6, 45, 7, 46] }), packs.state().packs[0]!.id);
  await packs.remove(id);
  expect(worker.mock.calls.map(([wanted]) => wanted)).not.toContain(false);
  packs.dispose();
  const off = device(true);
  await off.packs.sync();
  expect(off.worker).toHaveBeenLastCalledWith(false);
  off.packs.dispose();
});

it('leaves a pack the pilot framed alone, and gives it the launches inside it', async () => {
  const { packs } = device();
  await packs.add({ name: 'Valais', bounds: [6.8, 45.8, 7.6, 46.5] });
  await packs.sync({ launches: [], recent: [launch], route: null });
  const [pack] = packs.state().packs;
  expect(pack).toMatchObject({ name: 'Valais', points: [{ lat: 46.2, lon: 7.1 }] });
  // A pack added beside what is saved has its launches before it downloads.
  await packs.add({ id: 'next', name: 'Next', bounds: [6.8, 45.8, 7.6, 46.5] }, { launches: [], recent: [launch], route: null });
  expect(await (await openPackStore()).get('packs', 'next')).toMatchObject({ points: [{ lat: 46.2, lon: 7.1 }] });
  await packs.remove('next');
  expect(followsSaved(pack!)).toBe(false);
  // A route too long for one pack gets none.
  await packs.sync({ launches: [], recent: [], route: [{ lat: 40, lon: 0 }, { lat: 46, lon: 9 }] });
  expect(packs.state().packs.map(item => item.name)).toEqual(['Valais']);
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
  const packs = createPacks({ api: 'https://api.test', origin: 'https://app.test', airspaceTag: '', settings: NO_SETTINGS, caches, locks: { request } as never, off: async () => false, fetch: async () => { throw new TypeError('Failed to fetch'); } });
  release = () => { held = false; for (const next of waiting.splice(0)) next(); };
  await packs.remove('a');
  // Gone from the list; the run another tab may just have recorded is not swept from under it.
  expect(packs.state().packs.map(pack => pack.id)).toEqual(['b']);
  expect(deleted).toEqual([]);
  release();
  await waitFor(() => expect(deleted).toContain('av-build-orphan'));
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
  const pack = packs.state().packs.find(item => item.id === 'route');
  expect(pack).toMatchObject({ moved: true, whole: false, covered: stored!.bounds });
  expect(pack!.bounds).not.toEqual(stored!.bounds);
  packs.dispose();
});

it('packs a route when it is asked for, and at most eight saved launches', async () => {
  const { packs, worker } = device(), route = [{ lat: 46.2, lon: 7.1 }, { lat: 46.5, lon: 7.6 }];
  await packs.sync({ launches: [], recent: [], route });
  expect(packs.state().packs.map(pack => pack.id)).toEqual(['route']);
  expect(worker).toHaveBeenCalledWith(true);
  await packs.sync({ launches: [], recent: [], route: null });
  expect(packs.state().packs).toEqual([]);
  await packs.sync({ launches: Array.from({ length: 10 }, (_, index) => ({ lat: 40 + index, lon: 7, name: `Launch ${index}` })), recent: [], route: null });
  expect(packs.state().packs).toHaveLength(8);
  packs.dispose();
});

it('sweeps a displaced launch only after its replacement finishes with a live held run', async () => {
  const { packs } = device(), db = await openPackStore(), sync = vi.spyOn(download, 'syncPack');
  const launches = Array.from({ length: 9 }, (_, index) => ({ lat: 40 + index, lon: 7, name: `Launch ${index}` }));
  const oldest = launches.at(-1)!, id = launchPack(launches[0]!);
  const saved = { launches, recent: [], route: null };
  const build = { model: 'gfs', buildId: 'held', cycle: new Date().toISOString(), throughMs: Date.now() + 86_400_000, held: true, verified: true };
  const ready = { whole: true, siteVersion: SITE_TILES.version, airspaceTag: '', builds: [build] };
  try {
    await packs.retitle({ ...saved, launches: launches.slice(1) });
    for (const pack of packs.state().packs) await db.put('packs', {
      ...pack, ...ready, ...(pack.id === launchPack(oldest) ? { siteVersion: 'old', airspaceTag: 'old' } : {})
    });
    for (const site of launches.slice(1)) await markPoint(db, build.buildId, site);
    await packs.sync(saved);
    expect(sync).toHaveBeenCalledTimes(8);
    expect(packs.state().failed).toBe('network');
    expect(packs.state().packs.filter(pack => pack.whole)).toHaveLength(8);
    expect(await hasPoint(db, build.buildId, oldest)).toBe(true);

    // A shared terrain repair failed. The displaced launch's live point still covers a failed replacement.
    const reserve = (await db.get('packs', launchPack(oldest)))!;
    await db.put('packs', { ...reserve, checkedAt: Date.now(), whole: false, map: false });
    sync.mockRejectedValueOnce(new PackQuotaError());
    await packs.sync(saved, true, id);
    expect(packs.state().failed).toBe('full');
    expect(await hasPoint(db, build.buildId, oldest)).toBe(true);

    sync.mockImplementationOnce(async (_deps, _id, signal) => {
      packs.cancel();
      throw signal.reason;
    });
    await packs.sync(saved, true, id);
    expect(await hasPoint(db, build.buildId, oldest)).toBe(true);

    // A completed transfer with missing chunks is still partial.
    for (const [whole, marked] of [[false, false], [true, false], [true, true]] as const) {
      sync.mockImplementationOnce(async () => {
        const replacement = { ...(await db.get('packs', id))!, ...ready, whole };
        await db.put('packs', replacement);
        if (marked) await markPoint(db, build.buildId, launches[0]!);
        return replacement;
      });
      await packs.sync(saved, true, id);
      expect(packs.state().packs).toHaveLength(marked ? 8 : 9);
      expect(await hasPoint(db, build.buildId, oldest)).toBe(!marked);
    }
  } finally { sync.mockRestore(); db.close(); packs.dispose(); }
});

it('bounds displaced packs to eight and preserves a launch re-created by another tab', async () => {
  const { packs } = device(), db = await openPackStore(), sync = vi.spyOn(download, 'syncPack');
  const launches = Array.from({ length: 18 }, (_, index) => ({ lat: 40 + index, lon: 7, name: `Launch ${index}` }));
  const saved = { launches, recent: [], route: null };
  const build = { model: 'gfs', buildId: 'held', cycle: new Date().toISOString(), throughMs: Date.now() + 86_400_000, held: true };
  const old = launches.at(-1)!, id = launchPack(old);
  try {
    await packs.retitle({ ...saved, launches: launches.slice(-8) });
    for (const pack of packs.state().packs) await db.put('packs', {
      ...pack, whole: true, builds: [build], siteVersion: 'old', airspaceTag: 'old'
    });
    for (const site of launches.slice(-8)) await markPoint(db, build.buildId, site);
    await packs.retitle({ ...saved, launches: launches.slice(2) });
    await packs.retitle(saved);
    expect(packs.state().packs).toHaveLength(16);
    expect(packs.state().packs.filter(pack => pack.whole)).toHaveLength(8);
    const original = (await db.get('packs', id))!;
    const fresh = { ...original, createdAt: original.createdAt + 1, builds: [], whole: false, launch: { site: old, slug: 'fresh', version: SITE_TILES.version } };
    sync.mockImplementationOnce(async () => {
      await db.delete('packs', id);
      await db.put('packs', fresh);
      throw new Error('offline');
    });
    await packs.sync(saved, true, launchPack(launches[0]!));
    expect(await db.get('packs', id)).toEqual(fresh);
  } finally { sync.mockRestore(); db.close(); packs.dispose(); }
});

it('lists packs where the browser has no storage estimate, and leaves a pack that stopped short not whole', async () => {
  const caches = { open: async () => ({ keys: async () => [], match: async () => undefined }), keys: async () => [], delete: async () => true } as unknown as CacheStorage;
  const packs = createPacks({ api: 'https://api.test', origin: 'https://app.test', airspaceTag: '', settings: NO_SETTINGS, caches, storage: {} as StorageManager, fetch: async () => { throw new TypeError('Failed to fetch'); } });
  await packs.add({ id: 'valais', name: 'Valais', bounds: [6.8, 45.8, 7.6, 46.5] });
  expect(packs.state()).toMatchObject({ busy: false, failed: 'network', usage: null, packs: [{ id: 'valais' }] });
  expect(packs.state().packs[0]!.whole).toBeFalsy();
  expect(packs.progress()).toBeNull();
  packs.dispose();
});

it('stores nothing while packs are switched off', async () => {
  const { packs, worker } = device(true);
  await packs.add({ name: 'Valais', bounds: [6.8, 45.8, 7.6, 46.5] });
  await packs.sync({ launches: [launch], recent: [], route: null });
  expect(packs.state().packs).toEqual([]);
  expect(worker).not.toHaveBeenCalledWith(true);
  packs.dispose();
});

it('includes route turnpoints in pack.points, deduplicated against saved/recent launches and evenly sampled on long routes', async () => {
  const { packs } = device();
  const tp1 = { lat: 46.2, lon: 7.1 }; // matches saved `launch`
  const tp2 = { lat: 46.25, lon: 7.2 };
  const tp3 = { lat: 46.3, lon: 7.3 };
  // Closed loop returning to tp1 + a recent point inside the route box.
  await packs.sync({ launches: [launch], recent: [{ lat: 46.22, lon: 7.15 }], route: [tp1, tp2, tp3, tp1] });
  const routePack = packs.state().packs.find(pack => pack.id === 'route')!;
  expect(routePack.points).toEqual([tp1, { lat: 46.22, lon: 7.15 }, tp2, tp3]);

  // Route with exactly 12 unique in-bounds turnpoints retains all turnpoints in order.
  const twelvePointRoute = Array.from({ length: 12 }, (_, i) => ({ lat: 46 + i * 0.05, lon: 7 + i * 0.05 }));
  await packs.sync({ launches: [], recent: [], route: twelvePointRoute });
  const exact = packs.state().packs.find(pack => pack.id === 'route')!;
  expect(exact.points).toEqual(twelvePointRoute);

  // 20-turnpoint out-and-goal route retains 12 evenly spaced points including start and destination.
  const route20 = Array.from({ length: 20 }, (_, i) => ({ lat: 46 + i * 0.05, lon: 7 + i * 0.05 }));
  await packs.sync({ launches: [], recent: [], route: route20 });
  const capped20 = packs.state().packs.find(pack => pack.id === 'route')!;
  expect(capped20.line).toHaveLength(20);
  expect(capped20.points).toEqual([0, 2, 3, 5, 7, 9, 10, 12, 14, 16, 17, 19].map(i => route20[i]!));
  expect(capped20.points![0]).toEqual(route20[0]);
  expect(capped20.points!.at(-1)).toEqual(route20.at(-1));

  // 30-turnpoint out-and-goal route retains 12 evenly spaced points including start and destination.
  const route30 = Array.from({ length: 30 }, (_, i) => ({ lat: 46 + i * 0.05, lon: 7 + i * 0.05 }));
  await packs.sync({ launches: [], recent: [], route: route30 });
  const capped30 = packs.state().packs.find(pack => pack.id === 'route')!;
  expect(capped30.line).toHaveLength(30);
  expect(capped30.points).toEqual([0, 3, 5, 8, 11, 13, 16, 18, 21, 24, 26, 29].map(i => route30[i]!));
  expect(capped30.points![0]).toEqual(route30[0]);
  expect(capped30.points!.at(-1)).toEqual(route30.at(-1));

  // Closed-loop out-and-return route matching line[0] deduplicates cleanly and retains the far turnaround.
  const outbound = Array.from({ length: 16 }, (_, i) => ({ lat: 46.2 + i * 0.05, lon: 7.1 + i * 0.05 }));
  const farTurnaround = outbound.at(-1)!;
  const outAndReturn = [...outbound, ...outbound.slice(0, -1).reverse()];
  await packs.sync({ launches: [], recent: [], route: outAndReturn });
  const loopPack = packs.state().packs.find(pack => pack.id === 'route')!;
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
  const launchLoopPack = packs.state().packs.find(pack => pack.id === 'route')!;
  expect(launchLoopPack.points).toHaveLength(14); // 2 launches + 12 route candidates
  expect(launchLoopPack.points!.slice(0, 2)).toEqual([{ lat: launch.lat, lon: launch.lon }, recentPoint]);
  expect(launchLoopPack.points!.at(-1)).toEqual(farTurnaround);
  packs.dispose();
});

it('keeps all four extremes and the order of a closed route across the dateline', async () => {
  const { packs } = device();
  const line = Array.from({ length: 20 }, (_, i) => ({ lat: 46 + i / 100, lon: 179.5 + i / 100 }));
  line[1]!.lon = 179.1;
  line[4]!.lon = -179.8;
  line[6]!.lat = 45.7;
  line[8]!.lat = 46.6;
  await packs.retitle({ launches: [], recent: [], route: [...line, line[0]!] });
  const points = packs.state().packs[0]!.points!;
  expect(points).toHaveLength(12);
  expect(points).toEqual(expect.arrayContaining([0, 1, 4, 6, 8, 19].map(i => line[i]!)));
  expect(points).toEqual(line.filter(p => points.some(q => pointKey(q) === pointKey(p))));
  packs.dispose();
});

it('saves a standalone launch without polling the map storage gauge', async () => {
  const estimate = vi.fn(), persist = vi.fn(async () => true);
  const packs = createLaunchPacks({
    api: 'https://api.test', origin: 'https://app.test', airspaceTag: '', settings: NO_SETTINGS, storage: { estimate, persist },
    caches: { keys: async () => [] } as unknown as CacheStorage,
    fetch: async () => { throw new TypeError('offline'); }
  });
  try {
    const detail = { site: launch, slug: 'verbier', version: 'test' };
    await packs.launch(detail, true);
    expect(packs.state().packs).toMatchObject([{ id: launchPack(launch), launch: detail }]);
    expect(persist).toHaveBeenCalledOnce();
    expect(estimate).not.toHaveBeenCalled();
  } finally { packs.dispose(); }
});

it('surfaces storage.persist() and storage.persisted() state and guards Safari < 17 missing storage.estimate', async () => {
  const caches = { open: async () => ({ keys: async () => [], match: async () => undefined }), keys: async () => [], delete: async () => true } as unknown as CacheStorage;
  const persist = vi.fn(async () => true);
  const persisted = vi.fn(async () => false);
  const estimate = vi.fn(async () => ({ usage: 5_000_000, quota: 100_000_000 }));
  const packs = createPacks({
    api: 'https://api.test', origin: 'https://app.test', airspaceTag: '', settings: NO_SETTINGS, caches,
    storage: { estimate, persist, persisted },
    fetch: async () => { throw new TypeError('Failed to fetch'); }
  });
  await waitFor(() => expect(packs.state().persisted).toBe(false));
  expect(packs.state()).toMatchObject({ usage: 5_000_000, quota: 100_000_000, persisted: false });

  persisted.mockResolvedValue(true);
  await packs.add({ id: 'alps', name: 'Alps', bounds: [6.8, 45.8, 7.6, 46.5] });
  expect(persist).toHaveBeenCalledTimes(1);
  expect(packs.state().persisted).toBe(true);
  packs.dispose();

  // Denied persist() without persisted() still surfaces persisted: false.
  const denied = createPacks({
    api: 'https://api.test', origin: 'https://app.test', airspaceTag: '', settings: NO_SETTINGS, caches,
    storage: { persist: vi.fn(async () => false) },
    fetch: async () => { throw new TypeError('Failed to fetch'); }
  });
  await denied.add({ id: 'denied', name: 'Denied', bounds: [6.8, 45.8, 7.6, 46.5] });
  await waitFor(() => expect(denied.state().persisted).toBe(false));
  expect(denied.state()).toMatchObject({ usage: null, quota: null, persisted: false });
  denied.dispose();
});

it('does not block add() or sync() while storage.persist() stays pending, and updates state once it settles', async () => {
  const caches = { open: async () => ({ keys: async () => [], match: async () => undefined }), keys: async () => [], delete: async () => true } as unknown as CacheStorage;
  const worker = vi.fn(async (_wanted: boolean) => {});
  const resolvers: Array<(granted: boolean) => void> = [];
  const persist = vi.fn(() => new Promise<boolean>(resolve => { resolvers.push(resolve); }));
  const packs = createPacks({
    api: 'https://api.test', origin: 'https://app.test', airspaceTag: '', settings: NO_SETTINGS, caches, worker,
    storage: { persist },
    fetch: async () => { throw new TypeError('Failed to fetch'); }
  });

  // Both add() and sync() complete immediately even though persist() never settled.
  await packs.add({ id: 'alps', name: 'Alps', bounds: [6.8, 45.8, 7.6, 46.5] });
  expect(packs.state().packs.map(pack => pack.id)).toEqual(['alps']);
  expect(packs.state().persisted).toBeNull();
  expect(worker).toHaveBeenCalledWith(true);

  await packs.sync({ launches: [launch], recent: [], route: null });
  expect(packs.state().packs.map(pack => pack.name).sort()).toEqual(['Alps', 'Verbier']);
  expect(packs.state().persisted).toBeNull();
  expect(persist).toHaveBeenCalledTimes(2);

  // Once the prompt settles, persisted state updates without needing another sync.
  resolvers[0]!(true);
  await waitFor(() => expect(packs.state().persisted).toBe(true));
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
  const packs = createPacks({ api: 'https://api.test', origin: 'https://app.test', airspaceTag: '', settings: NO_SETTINGS, caches, fetch: fetchImpl });
  const bounds: [number, number, number, number] = [6.8, 45.8, 7.6, 46.5];
  const controller = new AbortController();

  const first = await packs.estimate(bounds, controller.signal);
  expect(first.map).toBeGreaterThan(0);
  expect(first.weather).toBe(0);
  expect(first.headroom).toBe(0);
  expect(first.points).toEqual([]);
  expect(first.builds).toEqual([]);

  // Caching the shared site index reduces the incremental map estimate without any extra network calls.
  const callsBefore = fetchImpl.mock.calls.length;
  const { SITE_TILES } = await import('@av/client/site-version');
  assetUrls.set(`https://app.test/sites/${SITE_TILES.version}/index.json`, new Response('{}'));
  const saved = { launches: [launch], recent: [launch, other, { lat: 47, lon: 6.9 }], route: null };
  const second = await packs.estimate(bounds, controller.signal, saved);
  expect(second.map).toBeLessThan(first.map);
  expect(fetchImpl.mock.calls.length).toBe(callsBefore);
  expect(second.points).toEqual([{ lat: 46.2, lon: 7.1 }, { lat: 45.9, lon: 6.9 }]);
  await packs.add({ id: 'alps', name: 'Alps', bounds }, saved);
  expect(packs.state().packs.find(pack => pack.id === 'alps')?.points).toEqual(second.points);
  packs.dispose();
});

function stubBroadcastChannel() {
  const channels = new Set<FakeBroadcastChannel>();
  const messages: Array<{ name: string; data: unknown }> = [];
  class FakeBroadcastChannel {
    onmessage: ((event: { data: unknown }) => void) | null = null;
    constructor(readonly name: string) { channels.add(this); }
    postMessage(data: unknown) {
      messages.push({ name: this.name, data });
      for (const peer of channels) if (peer !== this && peer.name === this.name) peer.onmessage?.({ data });
    }
    close() { channels.delete(this); }
  }
  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel);
  return { messages, restore: () => vi.unstubAllGlobals() };
}

function fakeCaches(initial: readonly string[]) {
  const held = new Set(initial);
  const caches = {
    open: async (name: string) => {
      held.add(name);
      return { keys: async () => [], match: async () => undefined, put: async () => {}, delete: async () => true };
    },
    keys: async () => [...held],
    delete: async (name: string) => held.delete(name)
  } as unknown as CacheStorage;
  return { caches, held };
}

const samplePointBody = (frameIds: readonly string[]) => ({
  model: 'gfs',
  frames: frameIds.map(id => ({ id, layers: { wind: { speed: 5 } } }))
});

it('sweeps points, tiles, build caches, and assets on retitle when the final saved launch is unstarred, with zero network calls and a PACK_CHANNEL broadcast', async () => {
  const bc = stubBroadcastChannel();
  const now = Date.UTC(2026, 11, 6, 12);
  const buildId = 'gfs-20261206T060000Z';
  const build: PackBuild = { model: 'gfs', buildId, cycle: '2026-12-06T06:00:00.000Z', throughMs: now + 3_600_000, held: true, heldAt: now };
  const frames = ['f000', 'f003'];
  const pt: PackPoint = { lat: launch.lat, lon: launch.lon };

  const db = await openPackStore();
  await db.put('packs', {
    id: launchPack(launch), name: launch.name, bounds: [6.8, 45.95, 7.4, 46.45], detail: [],
    points: [pt], createdAt: now, builds: [build], whole: true, map: true
  });
  await writePoint(db, buildId, 'profile', pt, samplePointBody(frames));
  await writePoint(db, buildId, 'sample', pt, samplePointBody(frames));
  await markPoint(db, buildId, pt);
  await writeTiles(db, buildId, 'f000', 'lift-2', 0, new Uint8Array(64).fill(5), 64);

  const { caches, held } = fakeCaches([ASSET_CACHE, buildCache(buildId)]);
  const fetchSpy = vi.fn(async () => { throw new TypeError('Should not fetch'); });
  const worker = vi.fn(async (_wanted: boolean) => {});
  const packs = createPacks({ api: 'https://api.test', origin: 'https://app.test', airspaceTag: '', settings: NO_SETTINGS, caches, worker, fetch: fetchSpy, now: () => now });

  try {
    await packs.retitle({ launches: [], recent: [], route: null });
    expect(packs.state().packs).toEqual([]);
    expect(packs.state().failed).toBeNull();
    expect(await db.getAllKeys('points')).toEqual([]);
    expect(await db.getAllKeys('tiles')).toEqual([]);
    expect([...held]).toEqual([]);
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(worker).not.toHaveBeenCalled();
    expect(bc.messages.some(msg => msg.name === PACK_CHANNEL && msg.data === 'changed')).toBe(true);
  } finally {
    db.close();
    packs.dispose();
    bc.restore();
  }
});

it('sweeps only the unstarred launch exclusive points on retitle when a surviving pack shares the same build', async () => {
  const bc = stubBroadcastChannel();
  const now = Date.UTC(2026, 11, 6, 12);
  const buildId = 'gfs-20261206T060000Z';
  const build: PackBuild = { model: 'gfs', buildId, cycle: '2026-12-06T06:00:00.000Z', throughMs: now + 3_600_000, held: true, heldAt: now };
  const frames = ['f000', 'f003'];
  const exclusivePt: PackPoint = { lat: launch.lat, lon: launch.lon };
  const survivingPt: PackPoint = { lat: other.lat, lon: other.lon };
  const sharedPt: PackPoint = { lat: 46.05, lon: 7.0 };

  const db = await openPackStore();
  await db.put('packs', {
    id: launchPack(launch), name: launch.name, bounds: [6.7, 45.95, 7.5, 46.45], detail: [],
    points: [exclusivePt, sharedPt], createdAt: now, builds: [build], whole: true, map: true
  });
  await db.put('packs', {
    id: launchPack(other), name: other.name, bounds: [6.5, 45.65, 7.3, 46.15], detail: [],
    points: [survivingPt, sharedPt], createdAt: now, builds: [build], whole: true, map: true
  });
  for (const pt of [exclusivePt, survivingPt, sharedPt]) {
    await writePoint(db, buildId, 'profile', pt, samplePointBody(frames));
    await writePoint(db, buildId, 'sample', pt, samplePointBody(frames));
    await markPoint(db, buildId, pt);
  }
  const tileBytes = new Uint8Array(64).fill(9);
  await writeTiles(db, buildId, 'f000', 'lift-2', 0, tileBytes, 64);

  const { caches, held } = fakeCaches([ASSET_CACHE, buildCache(buildId)]);
  const fetchSpy = vi.fn(async () => { throw new TypeError('Should not fetch'); });
  const packs = createPacks({ api: 'https://api.test', origin: 'https://app.test', airspaceTag: '', settings: NO_SETTINGS, caches, fetch: fetchSpy, now: () => now });

  try {
    await packs.retitle({ launches: [other], recent: [sharedPt], route: null });
    expect(packs.state().packs.map(pack => pack.id)).toEqual([launchPack(other)]);
    expect(packs.state().failed).toBeNull();
    expect(await hasPoint(db, buildId, exclusivePt)).toBe(false);
    expect(await readPoint(db, buildId, 'profile', exclusivePt, frames, ['wind'])).toBeNull();
    expect(await readPoint(db, buildId, 'sample', exclusivePt, frames, ['wind'])).toBeNull();
    expect(await hasPoint(db, buildId, survivingPt)).toBe(true);
    expect(await hasPoint(db, buildId, sharedPt)).toBe(true);
    expect(await readPoint(db, buildId, 'profile', sharedPt, frames, ['wind'])).not.toBeNull();
    expect(await readTiles(db, buildId, 'f000', 'lift-2', 0, 0)).toEqual(tileBytes);
    expect([...held].sort()).toEqual([ASSET_CACHE, buildCache(buildId)].sort());
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(bc.messages.some(msg => msg.name === PACK_CHANNEL && msg.data === 'changed')).toBe(true);
  } finally {
    db.close();
    packs.dispose();
    bc.restore();
  }
});

it('removes and sweeps the route pack via retitle without setting failed: network on surviving whole packs', async () => {
  const bc = stubBroadcastChannel();
  const now = Date.UTC(2026, 11, 6, 12);
  const keepBuildId = 'gfs-keep';
  const routeBuildId = 'icon-route-only';
  const keepBuild: PackBuild = { model: 'gfs', buildId: keepBuildId, cycle: '2026-12-06T06:00:00.000Z', throughMs: now + 3_600_000, held: true, heldAt: now };
  const routeBuild: PackBuild = { model: 'icon', buildId: routeBuildId, cycle: '2026-12-06T06:00:00.000Z', throughMs: now + 3_600_000, held: true, heldAt: now };
  const launchPt: PackPoint = { lat: launch.lat, lon: launch.lon };
  const routePt: PackPoint = { lat: 46.5, lon: 7.6 };
  const frames = ['f000'];

  const { caches, held } = fakeCaches([ASSET_CACHE, buildCache(keepBuildId), buildCache(routeBuildId)]);
  const fetchSpy = vi.fn(async () => { throw new TypeError('Should not fetch'); });
  const packs = createPacks({ api: 'https://api.test', origin: 'https://app.test', airspaceTag: '', settings: NO_SETTINGS, caches, fetch: fetchSpy, now: () => now });
  const db = await openPackStore();

  try {
    await packs.retitle({ launches: [launch], recent: [], route: [launchPt, routePt] });
    const storedLaunch = (await db.get('packs', launchPack(launch)))!;
    const storedRoute = (await db.get('packs', ROUTE_PACK))!;
    await db.put('packs', { ...storedLaunch, builds: [keepBuild], whole: true, map: true });
    await db.put('packs', { ...storedRoute, builds: [routeBuild], whole: true, map: true });
    await writePoint(db, keepBuildId, 'profile', launchPt, samplePointBody(frames));
    await markPoint(db, keepBuildId, launchPt);
    await writePoint(db, routeBuildId, 'profile', routePt, samplePointBody(frames));
    await markPoint(db, routeBuildId, routePt);
    await writeTiles(db, keepBuildId, 'f000', 'lift-2', 0, new Uint8Array(32).fill(1), 32);
    await writeTiles(db, routeBuildId, 'f000', 'lift-2', 0, new Uint8Array(32).fill(2), 32);
    bc.messages.length = 0;

    await packs.retitle({ launches: [launch], recent: [], route: null });
    expect(packs.state().packs).toMatchObject([{ id: launchPack(launch), whole: true }]);
    expect(packs.state().failed).toBeNull();
    expect(await hasPoint(db, routeBuildId, routePt)).toBe(false);
    expect(await hasPoint(db, keepBuildId, launchPt)).toBe(true);
    expect(await readTiles(db, routeBuildId, 'f000', 'lift-2', 0, 0)).toBeNull();
    expect(await readTiles(db, keepBuildId, 'f000', 'lift-2', 0, 0)).not.toBeNull();
    expect([...held].sort()).toEqual([ASSET_CACHE, buildCache(keepBuildId)].sort());
    expect(fetchSpy).not.toHaveBeenCalled();
    expect(bc.messages.some(msg => msg.name === PACK_CHANNEL && msg.data === 'changed')).toBe(true);
  } finally {
    db.close();
    packs.dispose();
    bc.restore();
  }
});

it('defers retitle sweep until LOCK is free when another tab holds the download lock, and broadcasts pack mutations', async () => {
  const bc = stubBroadcastChannel();
  let held = true;
  const waiting: Array<() => void> = [];
  const request = vi.fn(async (_name: string, ...rest: unknown[]) => {
    const work = rest.at(-1) as (lock: object | null) => Promise<unknown>;
    const options = rest.length > 1 ? rest[0] as { ifAvailable?: boolean } : {};
    if (held && options.ifAvailable) return work(null);
    if (held) await new Promise<void>(resolve => waiting.push(resolve));
    return work({});
  });
  const now = Date.UTC(2026, 11, 6, 12);
  const buildId = 'gfs-locked';
  const build: PackBuild = { model: 'gfs', buildId, cycle: '2026-12-06T06:00:00.000Z', throughMs: now + 3_600_000, held: true, heldAt: now };
  const pt: PackPoint = { lat: launch.lat, lon: launch.lon };
  const db = await openPackStore();
  await db.put('packs', {
    id: launchPack(launch), name: launch.name, bounds: [6.8, 45.95, 7.4, 46.45], detail: [],
    points: [pt], createdAt: now, builds: [build], whole: true, map: true
  });
  await writePoint(db, buildId, 'profile', pt, samplePointBody(['f000']));
  await markPoint(db, buildId, pt);
  const { caches, held: cacheNames } = fakeCaches([ASSET_CACHE, buildCache(buildId)]);
  const packs = createPacks({ api: 'https://api.test', origin: 'https://app.test', airspaceTag: '', settings: NO_SETTINGS, caches, locks: { request } as never, fetch: async () => { throw new TypeError('Should not fetch'); }, now: () => now });

  try {
    await packs.retitle({ launches: [], recent: [], route: null });
    // Pack is dropped from the list immediately, broadcast fires, and orphaned data stays until the other tab releases LOCK.
    expect(packs.state().packs).toEqual([]);
    expect(bc.messages.some(msg => msg.name === PACK_CHANNEL && msg.data === 'changed')).toBe(true);
    expect(cacheNames.has(buildCache(buildId))).toBe(true);
    expect(await db.getAllKeys('points')).not.toEqual([]);

    held = false;
    for (const next of waiting.splice(0)) next();
    await waitFor(() => expect([...cacheNames]).toEqual([]));
    expect(await db.getAllKeys('points')).toEqual([]);

    // Verify pointKey import is exercised for non-removal broadcast check too: renaming posts PACK_CHANNEL.
    await db.put('packs', {
      id: launchPack(launch), name: launch.name, bounds: [6.8, 45.95, 7.4, 46.45], detail: [],
      points: [pt], createdAt: now, builds: [build], whole: true, map: true
    });
    bc.messages.length = 0;
    await packs.retitle({ launches: [{ ...launch, name: 'Col' }], recent: [], route: null });
    expect(packs.state().packs[0]?.name).toBe('Col');
    expect(pointKey(packs.state().packs[0]!.points![0]!)).toBe(pointKey(pt));
    expect(bc.messages.some(msg => msg.name === PACK_CHANNEL && msg.data === 'changed')).toBe(true);
  } finally {
    db.close();
    packs.dispose();
    bc.restore();
  }
});
