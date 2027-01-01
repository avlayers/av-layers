import { describe, expect, it, vi } from 'vitest';
import { deferred } from '~tests/client-fetch';
import { ApiClient } from '@av/client';
import type { Decisions } from '@av/client/rollback';
import * as parent from '@av/packs/parent';
import { SITE_TILES } from '@av/client/site-version';
import type { Packs, PacksState } from '@av/packs/session';
import type { Pack, PackBuild } from '@av/packs/store';
import { POLICY_KEY } from '@av/versions';
import { latLon } from '@av/pilot';
import { valueOf } from '../../reading.ts';
import { createLiveFeed } from '../index.ts';
import { createLiveAreas, mergeWithdrawals, type OfflineHost } from './index.ts';

const NOW = Date.UTC(2027, 0, 1, 12);
const HOUR = 3_600_000;
const build = (model: string, more: Partial<PackBuild> = {}): PackBuild => ({
  model,
  buildId: `${model}-1`,
  cycle: '2027-01-01T06:00:00Z',
  throughMs: NOW + 48 * HOUR,
  held: true,
  heldAt: NOW - HOUR,
  ...more
});
/** Packs as v1 stores them: an area, the kept route, a starred launch, and one whose refresh stopped. */
const V1: readonly Pack[] = [
  {
    id: 'a1',
    name: 'Stubai',
    bounds: [11, 47, 11.3, 47.2],
    detail: [],
    createdAt: NOW - 24 * HOUR,
    whole: true,
    map: true,
    siteVersion: SITE_TILES.version,
    points: [{ lat: 47.1, lon: 11.1 }],
    builds: [build('icon-d2')]
  },
  {
    id: 'route',
    name: 'Route',
    bounds: [11, 47, 11.5, 47.5],
    detail: [],
    line: [
      { lat: 47.1, lon: 11.1 },
      { lat: 47.4, lon: 11.4 }
    ],
    createdAt: NOW - 24 * HOUR,
    siteVersion: SITE_TILES.version,
    builds: [build('icon-d2', { routeDays: { held: 2, total: 3 } })]
  },
  {
    id: 'site:elfer',
    name: 'Elfer',
    bounds: [11.3, 47.1, 11.4, 47.2],
    detail: [],
    createdAt: NOW - 24 * HOUR,
    siteVersion: SITE_TILES.version,
    builds: [build('icon-d2')]
  },
  {
    id: 'a2',
    name: 'Zillertal',
    bounds: [11.8, 47.1, 12, 47.3],
    detail: [],
    createdAt: NOW - 48 * HOUR,
    map: false,
    whole: false,
    builds: [build('gfs', { buildId: 'gfs-1' })]
  }
];
const idle: PacksState = {
  packs: V1,
  active: null,
  pass: null,
  busy: false,
  failed: null,
  usage: 1e8,
  quota: 2e9,
  persisted: true
};

function session(state = idle) {
  let listener: (next: PacksState) => void = () => {};
  const calls = {
    add: vi.fn(async (..._: unknown[]) => {}),
    remove: vi.fn(async (..._: unknown[]) => {}),
    sync: vi.fn(async (..._: unknown[]) => {}),
    cancel: vi.fn()
  };
  const packs = {
    state: () => state,
    subscribe: (listen: typeof listener) => {
      listener = listen;
    },
    progress: () => (state.active ? state.active.done / state.active.total : null),
    estimate: vi.fn(async () => ({ map: 3e7, weather: 2e7, headroom: 1e7, points: [], builds: [] })),
    dispose: vi.fn(),
    ...calls
  } as unknown as Packs;
  const change = (next: PacksState): void => {
    state = next;
    listener(next);
  };
  return { packs, calls, change };
}
function hostOf(serving = true) {
  const settings = new Map<string, string>();
  let watch = (): void => {};
  const host: OfflineHost = {
    worker: async () => {},
    serving: () => serving,
    watchServing: listen => {
      watch = listen ?? (() => {});
    },
    settings: { read: key => settings.get(key) ?? null, write: (key, value) => void settings.set(key, value ?? '') },
    knowsWifi: true,
    holdReloads: vi.fn(),
    stopWith: () => {}
  };
  const serve = (): void => {
    serving = true;
    watch();
  };
  return { host, settings, serve };
}
const areasOf = (packs: Packs, host: OfflineHost) =>
  createLiveAreas({
    api: 'https://api.test',
    airspaceTag: '',
    host,
    foreground: () => false,
    isOnline: () => true,
    onChange: () => {},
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
  it('holds nothing without a worker, and turns whole once one serves the page', () => {
    const { packs } = session();
    const { host, serve } = hostOf(false);
    const areas = areasOf(packs, host);
    const a1 = () => areas.read().list.find(({ id }) => id === 'a1')!;
    expect([a1().status, a1().heldFor('icon-d2')]).toEqual(['stopped', null]);
    serve();
    expect(a1().status).toBe('whole');
  });
  it('never passes saved places, so the launch packs and points of v1 stay, and never deletes what follows a star or the route', () => {
    const { packs, calls } = session();
    const areas = areasOf(packs, hostOf().host).read();
    const [x, y] = [195_834, 129_502];
    areas.keep('Natters', { box: [x, y, x + 50, y + 50] });
    areas.refresh('a1');
    areas.retry();
    areas.drop('route');
    areas.drop('site:elfer');
    expect(calls.add.mock.calls.map(call => call.length)).toEqual([1]);
    expect(calls.sync.mock.calls.map(call => call[0])).toEqual([undefined, undefined]);
    expect(calls.remove).not.toHaveBeenCalled();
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

it.each([false, true])(
  'bounds a stalled device check and applies late withdrawals only while live (disposed: %s)',
  async disposed => {
    const client = new ApiClient({ baseUrl: 'https://example.test' });
    const deadline = new AbortController();
    const life = new AbortController();
    const held = deferred<ReturnType<Decisions['values']>>();
    const read = vi.spyOn(parent, 'readWithdrawals').mockReturnValueOnce(held.promise);
    const timer = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(deadline.signal);
    try {
      const check = mergeWithdrawals(client, () => NOW, life.signal);
      deadline.abort();
      await expect(check).rejects.toBe(deadline.signal.reason);
      if (disposed) life.abort();
      const decisions: Decisions = new Map([['a', ['a', NOW + HOUR]]]);
      held.resolve(decisions.values());
      await held.promise;
      await Promise.resolve();
      expect(client.isWithdrawn('gfs', 'a')).toBe(!disposed);
    } finally {
      read.mockRestore();
      timer.mockRestore();
    }
  }
);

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
