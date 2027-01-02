import { describe, expect, it, vi } from 'vitest';
import { deferred } from '~tests/client-fetch';
import { ApiClient } from '@av/client';
import type { Decisions } from '@av/client/rollback';
import * as parent from '@av/packs/parent';
import type { Packs, PacksState } from '@av/packs/session';
import { POLICY_KEY } from '@av/versions';
import { latLon, WORLD, xy } from '@av/pilot';
import { heldAt, reaches } from '../../areas.ts';
import { valueOf } from '../../reading.ts';
import { createLiveFeed } from '../index.ts';
import { hostOf, idle, NOW, session, V1 } from '../../../test/areas.ts';
import { createLiveAreas, mergeWithdrawals, type OfflineHost } from './index.ts';

const HOUR = 3_600_000;

const areasOf = (packs: Packs, host: OfflineHost) =>
  createLiveAreas({
    api: 'https://api.test',
    airspaceTag: '',
    host,
    foreground: () => false,
    isOnline: () => true,
    onChange: () => {},
    shown: Promise.resolve(),
    now: () => NOW,
    packs
  });

describe('offline areas from @av/packs', () => {
  it("lists v1's areas with their state, held box and what they follow", () => {
    const { packs } = session();
    const list = areasOf(packs, hostOf().host).read().list;
    expect(list.map(({ id, status, follows, map }) => [id, status, follows, map])).toEqual([
      ['a2', 'stopped', null, false],
      ['a1', 'whole', null, true],
      ['route', 'whole', 'route', true],
      ['site:elfer', 'whole', 'launch', true]
    ]);
    const [x0, y0, x1, y1] = list[1]!.heldFor('icon-d2')!.box;
    expect([latLon([x0, y0]), latLon([x1, y1])].map(({ lat, lon }) => [lat.toFixed(2), lon.toFixed(2)])).toEqual([
      ['47.20', '11.00'],
      ['47.00', '11.30']
    ]);
    expect([list[1]!.heldFor('gfs'), list[1]!.windgrams, list[2]!.routeDays]).toEqual([null, 1, { held: 2, total: 3 }]);
  });
  it('shades the route the active model serves while the list shows the edited route', () => {
    const route = V1[1]!;
    const run = route.builds[0]!;
    const coveredLine = [
      { lat: 45, lon: 6 },
      { lat: 45.5, lon: 6.5 }
    ];
    const moved = {
      ...route,
      moved: true,
      covered: [5.9, 44.9, 6.6, 45.6],
      coveredLine,
      builds: [
        { ...run, previous: true },
        { ...V1[3]!.builds[0]!, previous: false }
      ]
    } as const;
    const { packs } = session({ ...idle, packs: [moved] });
    const area = areasOf(packs, hostOf().host).read().list[0]!;
    expect(area.status).toBe('stopped');
    expect(area.routeDays).toBeNull();
    expect(area.extent).toEqual({ line: [xy(47.1, 11.1), xy(47.4, 11.4)] });
    expect(heldAt(area, 'icon-d2', NOW)?.extent).toEqual({ line: [xy(45, 6), xy(45.5, 6.5)] });
    expect(heldAt(area, 'gfs', NOW)?.extent).toEqual(area.extent);
    expect(reaches(area, 'icon-d2', xy(45, 6), NOW)).toBe(true);
    expect(reaches(area, 'icon-d2', xy(45.5, 6), NOW)).toBe(false);
    expect(reaches(area, 'gfs', xy(47.1, 11.1), NOW)).toBe(true);
  });
  it('finds the area of the nearest starred launch where two overlap', () => {
    const near = { ...V1[2]!, id: 'site:near', name: 'Near', bounds: [11.32, 47.12, 11.42, 47.22] } as const;
    const { packs } = session({ ...idle, packs: [...V1, near] });
    const areas = areasOf(packs, hostOf().host).read();
    const at = (lat: number, lon: number) => areas.forLaunch(xy(lat, lon))?.id ?? null;
    expect([at(47.15, 11.35), at(47.17, 11.37), at(47.5, 11.35)]).toEqual(['site:elfer', 'site:near', null]);
    /* a world copy of the point, or a launch over the antimeridian */
    const [x, y] = xy(47.15, 11.35);
    expect([areas.forLaunch([x + WORLD, y])?.id, areas.forLaunch([x + WORLD, xy(47.5, 11.35)[1]])]).toEqual([
      'site:elfer',
      null
    ]);
    const east = { ...V1[2]!, id: 'site:east', bounds: [179.95, -17.1, -179.95, -17] } as const;
    const dateline = areasOf(session({ ...idle, packs: [east] }).packs, hostOf().host).read();
    expect([179.99, -179.99].map(lon => dateline.forLaunch(xy(-17.05, lon))?.id)).toEqual(['site:east', 'site:east']);
  });
  it('holds nothing without a worker, and turns whole once one serves the page', () => {
    const { packs } = session();
    const { host, serve } = hostOf(false);
    const areas = areasOf(packs, host);
    const a1 = () => areas.read().list.find(({ id }) => id === 'a1')!;
    expect([a1().status, a1().heldFor('icon-d2')]).toEqual(['stopped', null]);
    serve();
    expect(a1().status).toBe('whole');
  });
  it('passes the saved places to every download, so the launch packs and points of v1 stay, and never deletes what follows', () => {
    const { packs, calls } = session();
    const { host } = hostOf();
    const areas = areasOf(packs, host).read();
    const [x, y] = [195_834, 129_502];
    areas.keep('Natters', { box: [x, y, x + 50, y + 50] });
    areas.refresh('a1');
    areas.retry();
    areas.drop('route');
    areas.drop('site:elfer');
    const saved = host.saved();
    expect([...calls.add.mock.calls.map(call => call[1]), ...calls.sync.mock.calls.map(call => call[0])]).toEqual([
      saved,
      saved,
      saved
    ]);
    expect(calls.remove).not.toHaveBeenCalled();
  });
  it('lets a failed download, update, retry or delete reach the page, which reports it', async () => {
    const broken = new DOMException('The database connection is closing.', 'InvalidStateError');
    /* plain functions: a spy would handle the promise it returns */
    const fails = async (): Promise<void> => Promise.reject(broken);
    const areas = areasOf({ ...session().packs, add: fails, sync: fails, remove: fails }, hostOf().host).read();
    const [x, y] = [195_834, 129_502];
    const reported = await unhandled(() => {
      areas.keep('Natters', { box: [x, y, x + 50, y + 50] });
      areas.refresh('a1');
      areas.retry();
      areas.drop('a2');
    });
    expect(reported).toEqual([broken, broken, broken, broken]);
  });
  it('lists a kept frame as waiting until its area lists, and holds reloads while it downloads', () => {
    const { packs, change } = session();
    const { host } = hostOf();
    const areas = areasOf(packs, host);
    const [x, y] = [195_834, 129_502];
    const frame = { box: [x, y, x + 50, y + 50] } as const;
    areas.read().keep('Natters', frame);
    expect([areas.read().list[0]!.status, areas.read().covering(frame), areas.read().busy]).toEqual([
      'waiting',
      'waiting',
      true
    ]);
    change({ ...idle, busy: true });
    expect(host.holdReloads).toHaveBeenLastCalledWith(true);
  });
  it('deletes an area pressed before it lists once it lists, and downloads nothing more of it', async () => {
    const { packs, calls, change } = session();
    let added = (): void => {};
    calls.add.mockImplementation(
      () =>
        new Promise<void>(done => {
          added = done;
        })
    );
    const areas = areasOf(packs, hostOf().host);
    const [x, y] = [195_834, 129_502];
    areas.read().keep('Natters', { box: [x, y, x + 50, y + 50] });
    const id = areas.read().list[0]!.id;
    areas.read().drop(id);
    expect([areas.read().list.some(area => area.id === id), calls.remove.mock.calls.length]).toEqual([false, 0]);
    change({ ...idle, packs: [{ ...V1[0]!, id }] });
    expect(calls.remove).toHaveBeenCalledWith(id);
    expect(areas.read().list.some(area => area.id === id)).toBe(false);
    expect(areas.read().covering({ box: [x, y, x + 50, y + 50] })).not.toBe('whole');
    added();
    await vi.waitFor(() => expect(calls.remove).toHaveBeenCalledTimes(1));
  });
  it('sizes a frame once while a download reports its progress, and stops the size of a frame left', async () => {
    const { packs, change } = session();
    const estimate = vi.mocked(packs.estimate);
    const areas = areasOf(packs, hostOf().host);
    const [x, y] = [195_834, 129_502];
    const first = { box: [x, y, x + 50, y + 50] } as const;
    areas.read().weigh(first);
    change({ ...idle, busy: true, active: { id: 'a1', done: 1, total: 9 } as PacksState['active'] });
    areas.read().weigh(first);
    change({ ...idle, busy: true, usage: 2e8 });
    areas.read().weigh(first);
    expect(estimate).toHaveBeenCalledTimes(1);
    areas.read().weigh({ box: [x + 10, y, x + 60, y + 50] });
    expect([estimate.mock.calls.length, estimate.mock.calls[0]![1]!.aborted]).toEqual([2, true]);
    await vi.waitFor(() => expect(areas.read().weigh({ box: [x + 10, y, x + 60, y + 50] }).state).toBe('ready'));
  });
  it('sizes a frame again once the link is back', async () => {
    const { packs } = session();
    const estimate = vi.mocked(packs.estimate);
    estimate.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    let online = false;
    const areas = createLiveAreas({
      api: 'https://api.test',
      airspaceTag: '',
      host: hostOf().host,
      foreground: () => false,
      isOnline: () => online,
      onChange: () => {},
      shown: Promise.resolve(),
      now: () => NOW,
      packs
    });
    const [x, y] = [195_834, 129_502];
    const frame = { box: [x, y, x + 50, y + 50] } as const;
    areas.read().weigh(frame);
    await vi.waitFor(() => expect(areas.read().weigh(frame)).toMatchObject({ state: 'blank', why: 'offline' }));
    online = true;
    areas.read().weigh(frame);
    expect(estimate).toHaveBeenCalledTimes(2);
  });
  it('lets reloads go and stops listening once it is gone', () => {
    const { packs } = session();
    const { host } = hostOf();
    const watch = vi.spyOn(host, 'watchServing');
    areasOf(packs, host).dispose();
    expect([
      vi.mocked(host.holdReloads).mock.lastCall,
      watch.mock.lastCall,
      vi.mocked(packs.dispose).mock.calls.length
    ]).toEqual([[false], [null], 1]);
  });
  it('keeps the update setting where v1 reads it', () => {
    const { packs } = session();
    const { host, settings } = hostOf();
    const areas = areasOf(packs, host);
    areas.read().choose('any');
    expect([settings.get(POLICY_KEY), areas.read().policy]).toEqual(['any', 'any']);
  });
});

it.each([false, true])('applies late withdrawals only while live (disposed: %s)', async disposed => {
  const client = new ApiClient({ baseUrl: 'https://example.test' });
  const life = new AbortController();
  const held = deferred<ReturnType<Decisions['values']>>();
  const read = vi.spyOn(parent, 'readWithdrawals').mockReturnValueOnce(held.promise);
  try {
    const check = mergeWithdrawals(client, () => NOW, life.signal);
    if (disposed) life.abort();
    const decisions: Decisions = new Map([['a', ['a', NOW + HOUR]]]);
    held.resolve(decisions.values());
    await check;
    expect(client.isWithdrawn('gfs', 'a')).toBe(!disposed);
  } finally {
    read.mockRestore();
  }
});

describe('the engine chunk', () => {
  const live = (loadAreas: () => Promise<typeof import('./index.ts')>, online = true) => {
    const fetch = async (): Promise<Response> =>
      online ? new Response('[]') : Promise.reject(new TypeError('offline'));
    return createLiveFeed({ api: 'https://example.test', fetch, offline: async () => hostOf().host, loadAreas });
  };
  it('loads on the first read of the areas', async () => {
    const load = vi.fn(async () => ({ createLiveAreas: () => ({ read: () => 'areas', dispose() {} }) }) as never);
    const offline = vi.fn(async () => hostOf().host);
    const feed = createLiveFeed({
      api: 'https://example.test',
      fetch: async () => new Response('[]'),
      offline,
      loadAreas: load
    });
    try {
      expect([load.mock.calls.length, offline.mock.calls.length]).toEqual([0, 0]);
      expect(feed.areas().state).toBe('loading');
      await vi.waitFor(() => expect(valueOf(feed.areas())).toBe('areas'));
    } finally {
      feed.dispose();
    }
  });
  it('makes no engine for a feed that is gone before its chunk loads', async () => {
    const make = vi.fn();
    let loaded = (): void => {};
    const feed = live(
      () =>
        new Promise(done => {
          loaded = () => done({ createLiveAreas: make } as never);
        })
    );
    feed.areas();
    feed.dispose();
    loaded();
    await new Promise(done => setTimeout(done, 10));
    expect(make).not.toHaveBeenCalled();
  });
  it('reads failed when the engine cannot start, instead of loading for ever', async () => {
    const feed = live(
      async () =>
        ({
          createLiveAreas: () => {
            throw new TypeError('no caches');
          }
        }) as never
    );
    try {
      feed.areas();
      await vi.waitFor(() => expect(feed.areas()).toMatchObject({ state: 'blank', why: 'failed' }));
    } finally {
      feed.dispose();
    }
  });
  it('reads offline when its chunk does not load offline', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const feed = live(async () => Promise.reject(new TypeError('Failed to fetch dynamically imported module')));
    try {
      feed.areas();
      await vi.waitFor(() => expect(feed.areas()).toMatchObject({ state: 'blank', why: 'offline' }));
    } finally {
      feed.dispose();
      vi.unstubAllGlobals();
    }
  });
  it('reads failed when its chunk does not load, and loads again on retry', async () => {
    let fails = true;
    const load = vi.fn(async () => {
      if (fails) throw new TypeError('Failed to fetch dynamically imported module');
      return { createLiveAreas: () => ({ read: () => 'areas', dispose() {} }) } as never;
    });
    const feed = live(load);
    try {
      feed.areas();
      await vi.waitFor(() => expect(feed.areas()).toMatchObject({ state: 'blank', why: 'failed' }));
      fails = false;
      feed.retry();
      feed.areas();
      await vi.waitFor(() => expect(valueOf(feed.areas())).toBe('areas'));
    } finally {
      feed.dispose();
    }
  });
});

/** The rejections nobody handles while `run` and what it starts settle: what the page's reporter receives. */
async function unhandled(run: () => void): Promise<unknown[]> {
  const seen: unknown[] = [];
  const vitest = process.listeners('unhandledRejection');
  const see = (reason: unknown): void => void seen.push(reason);
  process.removeAllListeners('unhandledRejection').on('unhandledRejection', see);
  try {
    run();
    await new Promise(settle => setTimeout(settle, 10));
  } finally {
    process.off('unhandledRejection', see);
    for (const listener of vitest) process.on('unhandledRejection', listener);
  }
  return seen;
}
