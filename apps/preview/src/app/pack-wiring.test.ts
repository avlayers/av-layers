import { waitFor } from '~tests/wait-for.js';
import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { NO_SETTINGS } from '~tests/pack-download-fixture';
import { AIRSPACE_TAG } from '../features/airspace/airspace-release';
import { SITE_TILES } from '@av/client/site-version';
import { createPacks } from '@av/packs/session';
import { openPackStore, hasPoint, markPoint, clearPackStore } from '@av/packs/store';
import { offlineAfter, type PackSessionDeps } from './pack-wiring';
import { PRESENTED_WAIT_MS } from '../platform/trace';

it('moves the route kept offline only with the pilot\'s edits of it', () => {
  // An edit of the offline route on screen: it follows, or goes past one pack.
  expect(offlineAfter('a', 'a', 'b', true, true)).toBe('b');
  expect(offlineAfter('a', 'a', 'b', true, false)).toBeNull();
  // A link, Back, Clear or a recent route; an edit of another route; nothing kept.
  expect(offlineAfter('a', 'a', 'b', false, true)).toBe('a');
  expect(offlineAfter('a', 'c', 'b', true, true)).toBe('a');
  expect(offlineAfter(null, 'a', 'b', true, true)).toBeNull();
});

describe('createPackWiring startup gating', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.resetModules();
  });

  async function setup(options: {
    hasPacks?: boolean;
    saved?: Array<{ lat: number; lon: number; name: string }>;
    offlineRoute?: string | null;
    whenReady?: (signal: AbortSignal) => Promise<void>;
    connection?: { saveData?: boolean; effectiveType?: string; type?: string };
    online?: boolean;
    userAgent?: string;
    maxTouchPoints?: number;
    browserDisplayMode?: boolean;
    standalone?: boolean;
  } = {}) {
    vi.resetModules();
    const stored = new Map<string, string>();
    if (options.hasPacks) stored.set('av.packs', '1');
    if (options.offlineRoute) stored.set('av.route.offline', options.offlineRoute);
    const localStorage = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value); },
      removeItem: (key: string) => { stored.delete(key); }
    };
    const win = Object.assign(new EventTarget(), { localStorage });
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    const nav: {
      onLine: boolean;
      userAgent: string;
      maxTouchPoints: number;
      standalone?: boolean;
      connection?: { saveData?: boolean; effectiveType?: string; type?: string };
    } = {
      onLine: options.online ?? true,
      userAgent: options.userAgent ?? 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36',
      maxTouchPoints: options.maxTouchPoints ?? 0,
      ...(options.standalone !== undefined ? { standalone: options.standalone } : {}),
      ...(options.connection ? { connection: options.connection } : {})
    };
    const matchMedia = (query: string) => ({ matches: query === '(display-mode: browser)' ? (options.browserDisplayMode ?? true) : false });
    vi.stubGlobal('window', win);
    vi.stubGlobal('localStorage', localStorage);
    vi.stubGlobal('document', doc);
    vi.stubGlobal('navigator', nav);
    vi.stubGlobal('matchMedia', matchMedia);
    const { createPackWiring } = await import('./pack-wiring');
    const sync = vi.fn(async () => {});
    const retitle = vi.fn();
    const resume = vi.fn();
    const hint = vi.fn();
    let reportProgress: PackSessionDeps['progress'] | null = null;
    const load = vi.fn(async () => ({
      createPackSession: vi.fn((sessionDeps: PackSessionDeps) => {
        reportProgress = sessionDeps.progress;
        return { toggle() {}, escape: () => false, sync, retitle, retry: async () => {}, resume };
      })
    }));
    const emitPacks = (ids: string[]) => {
      reportProgress?.(null, false, ids.length > 0, new Map(ids.map(id => [id, { status: 'whole' as const }])), new Set());
    };
    const emitProgress = (fraction: number | null) => {
      reportProgress?.(fraction, false, fraction === null, new Map(), new Set());
    };
    const controller = new AbortController();
    const wiring = createPackWiring({
      root: { toggleAttribute() {} } as unknown as HTMLElement,
      map: {} as never,
      launch: () => null,
      launches: () => ({ saved: options.saved ?? [], recent: [] }),
      hint,
      load,
      signal: controller.signal,
      ...(options.whenReady ? { whenReady: options.whenReady } : {})
    });
    return { wiring, load, sync, retitle, resume, hint, emitPacks, emitProgress, controller, win, doc, nav, stored };
  }

  it('updates a held route even when its status is unchanged and observes other tabs', async () => {
    const { wiring, controller, win, stored, load } = await setup({ offlineRoute: 'starting' });
    const { routeDownload, ROUTE_PACK } = await import('./pack-wiring');
    expect(routeDownload('starting').offline).toBe(true);
    await wiring.toggle();
    const module = await load.mock.results[0]!.value;
    const progress = module.createPackSession.mock.calls[0]![0].progress;
    for (const route of ['A', 'B']) {
      stored.set('av.route.offline', route);
      win.dispatchEvent(Object.assign(new Event('storage'), { key: 'av.route.offline' }));
      expect(routeDownload(route)).toEqual({ offline: true, offlinePack: null });
      progress(null, false, true, new Map([[ROUTE_PACK, { status: 'whole', route }]]), new Set());
      expect(routeDownload(route).offlinePack?.route).toBe(route);
      progress(null, false, true, new Map([[ROUTE_PACK, { status: 'whole', route, noRoute: true }]]), new Set());
      expect(routeDownload(route).offlinePack?.noRoute).toBe(true);
    }
    controller.abort();
  });

  it('allows another attempt after pack session initialization throws', async () => {
    const { wiring, controller, load, hint, retitle } = await setup();
    load.mockResolvedValueOnce({ createPackSession: vi.fn(() => { throw new Error('unavailable'); }) });
    await wiring.toggle();
    expect(hint).toHaveBeenCalledOnce();
    await wiring.toggle();
    expect(load).toHaveBeenCalledTimes(2);
    wiring.retitle();
    await waitFor(() => expect(retitle).toHaveBeenCalledOnce());
    controller.abort();
  });

  it('does not create a pack session if the app was removed during import', async () => {
    const { wiring, controller, load, hint } = await setup({});
    const opened = wiring.toggle();
    controller.abort();
    const module = await load.mock.results[0]!.value;
    await opened;
    expect(module.createPackSession).not.toHaveBeenCalled();
    expect(hint).not.toHaveBeenCalled();
  });

  it('bounds the default startup wait to PRESENTED_WAIT_MS when av:presented never fires', async () => {
    vi.useFakeTimers();
    const disconnect = vi.fn();
    vi.stubGlobal('PerformanceObserver', class { observe() {} disconnect = disconnect; });
    vi.stubGlobal('performance', { getEntriesByName: () => [] });
    const { load, sync, controller } = await setup({ hasPacks: true, connection: { type: 'wifi' } });
    try {
      await vi.advanceTimersByTimeAsync(PRESENTED_WAIT_MS - 1);
      expect(load).not.toHaveBeenCalled();
      expect(sync).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(1);
      expect(load).toHaveBeenCalledTimes(1);
      expect(sync).not.toHaveBeenCalled();

      await vi.advanceTimersByTimeAsync(4_000);
      expect(sync).toHaveBeenCalledTimes(1);
      expect(disconnect).toHaveBeenCalled();
    } finally { controller.abort(); }
  });

  it('preserves metered-network and online checks at execution time', async () => {
    vi.useFakeTimers();
    let ready!: () => void;
    const metered = await setup({ hasPacks: true, whenReady: () => new Promise(resolve => { ready = resolve; }) });
    try {
      ready();
      await vi.advanceTimersByTimeAsync(0);
      expect(metered.load).toHaveBeenCalledTimes(1);
      // Network becomes metered before SYNC_DELAY_MS fires.
      metered.nav.connection = { type: 'cellular' };
      await vi.advanceTimersByTimeAsync(4_000);
      expect(metered.sync).not.toHaveBeenCalled();
    } finally { metered.controller.abort(); }

    let readyOffline!: () => void;
    const offline = await setup({ hasPacks: true, whenReady: () => new Promise(resolve => { readyOffline = resolve; }) });
    try {
      readyOffline();
      await vi.advanceTimersByTimeAsync(0);
      offline.nav.onLine = false;
      offline.win.dispatchEvent(new Event('offline'));
      await vi.advanceTimersByTimeAsync(4_000);
      expect(offline.sync).not.toHaveBeenCalled();
    } finally { offline.controller.abort(); }
  });

  it('keeps ADR 0006 no-pack startup budget when nothing is tracked', async () => {
    vi.useFakeTimers();
    const whenReady = vi.fn(() => Promise.resolve());
    const { load, sync, controller } = await setup({ hasPacks: false, saved: [], offlineRoute: null, whenReady });
    try {
      await vi.advanceTimersByTimeAsync(30_000);
      expect(whenReady).not.toHaveBeenCalled();
      expect(load).not.toHaveBeenCalled();
      expect(sync).not.toHaveBeenCalled();
    } finally { controller.abort(); }
  });

  it('cancels startup wait and delayed sync on AbortSignal teardown', async () => {
    vi.useFakeTimers();
    let ready!: () => void;
    const before = await setup({ hasPacks: true, whenReady: () => new Promise(resolve => { ready = resolve; }) });
    before.controller.abort();
    ready();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(before.load).not.toHaveBeenCalled();
    expect(before.sync).not.toHaveBeenCalled();

    let readyDuring!: () => void;
    const during = await setup({ hasPacks: true, whenReady: () => new Promise(resolve => { readyDuring = resolve; }) });
    readyDuring();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(during.load).toHaveBeenCalledTimes(1);
    during.controller.abort();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(during.sync).not.toHaveBeenCalled();
  });

  it('syncs saved launches on Wi-Fi and only retitles them offline or on cellular', async () => {
    for (const options of [{ online: false }, { connection: { type: 'cellular' } }, { connection: { type: 'wifi' } }]) {
      const env = await setup({ ...options, hasPacks: true });
      try {
        env.wiring.saved();
        const wifi = options.connection?.type === 'wifi';
        await waitFor(() => expect(wifi ? env.sync : env.retitle).toHaveBeenCalledOnce());
        expect(wifi ? env.retitle : env.sync).not.toHaveBeenCalled();
      } finally { env.controller.abort(); }
    }
  });

  it.each([{ online: false }, { connection: { type: 'cellular' } }])('retains eight held launches on a ninth star and sweeps an explicit unstar locally %o', async options => {
    const saved = Array.from({ length: 8 }, (_, index) => ({ lat: 40 + index, lon: 7, name: `Launch ${index}` }));
    const env = await setup({ ...options, saved, hasPacks: true });
    const db = await openPackStore(), fetch = vi.fn();
    const caches = { keys: async () => [], open: async () => ({ match: async () => undefined }) } as unknown as CacheStorage;
    const packs = createPacks({ api: 'https://api.test', origin: 'https://app.test', airspaceTag: AIRSPACE_TAG, settings: NO_SETTINGS, caches, fetch });
    const local = () => packs.retitle({ launches: saved, recent: [], route: null });
    env.retitle.mockImplementation(local);
    const build = { model: 'gfs', buildId: 'held', cycle: new Date().toISOString(), throughMs: Date.now() + 86_400_000, held: true, verified: true };
    const oldest = saved.at(-1)!;
    try {
      await local();
      for (const pack of packs.state().packs) await db.put('packs', {
        ...pack, whole: true, siteVersion: SITE_TILES.version, airspaceTag: AIRSPACE_TAG, builds: [build]
      });
      for (const site of saved) await markPoint(db, build.buildId, site);
      saved.unshift({ lat: 39, lon: 7, name: 'New' });
      env.wiring.saved();
      await waitFor(() => expect(packs.state().packs).toHaveLength(9));
      expect(packs.state().packs.filter(pack => pack.whole)).toHaveLength(8);
      expect(await hasPoint(db, build.buildId, oldest)).toBe(true);
      saved.pop();
      env.wiring.saved();
      await waitFor(() => expect(packs.state().packs).toHaveLength(8));
      expect(await hasPoint(db, build.buildId, oldest)).toBe(false);
      expect(fetch).not.toHaveBeenCalled();
      expect(env.sync).not.toHaveBeenCalled();
    } finally { env.controller.abort(); packs.dispose(); await clearPackStore(db); db.close(); }
  });

  it('waits on unknown links and distinguishes an edit from the Offline switch', async () => {
    const env = await setup({ hasPacks: true, offlineRoute: 'kept' });
    try {
      env.wiring.saved();
      env.wiring.route(false);
      await waitFor(() => expect(env.retitle).toHaveBeenCalledTimes(2));
      expect(env.sync).not.toHaveBeenCalled();
      env.stored.set('av.packs.network', 'any');
      env.wiring.saved();
      await waitFor(() => expect(env.sync).toHaveBeenCalledWith(false));
    } finally { env.controller.abort(); }
  });

  it('allows cellular sync only for an explicit switch to offline', async () => {
    for (const online of [false, true]) for (const enabled of [false, true]) {
      const env = await setup({
        hasPacks: true, offlineRoute: enabled ? 'route-encoded' : null, online,
        connection: { type: online ? 'cellular' : 'wifi' }
      });
      try {
        env.wiring.route(enabled);
        if (online && enabled) {
          await waitFor(() => expect(env.sync).toHaveBeenCalledWith(true));
          expect(env.retitle).not.toHaveBeenCalled();
        } else {
          await waitFor(() => expect(env.retitle).toHaveBeenCalledOnce());
          expect(env.sync).not.toHaveBeenCalled();
        }
      } finally { env.controller.abort(); }
    }
  });

  it('calls session.resume() on visibilitychange after REFRESH_MS when autoSync does not run (offline, metered, constrained)', async () => {
    vi.useFakeTimers();
    const pastRefreshMs = 31 * 60_000;
    const withinRefreshMs = 10 * 60_000;

    for (const scenario of [
      { label: 'offline', opts: { online: false } },
      { label: 'metered', opts: { online: true, connection: { type: 'cellular' } } },
      { label: 'constrained', opts: { online: true, connection: { saveData: true } } }
    ]) {
      const env = await setup({ hasPacks: true, whenReady: () => Promise.resolve(), ...scenario.opts });
      try {
        await vi.advanceTimersByTimeAsync(0);
        expect(env.load).toHaveBeenCalledTimes(1);

        // Hidden transition does nothing.
        env.doc.visibilityState = 'hidden';
        env.doc.dispatchEvent(new Event('visibilitychange'));
        expect(env.resume).not.toHaveBeenCalled();
        expect(env.sync).not.toHaveBeenCalled();

        // Returning visible within REFRESH_MS calls session.resume() without sync.
        await vi.advanceTimersByTimeAsync(withinRefreshMs);
        env.doc.visibilityState = 'visible';
        env.doc.dispatchEvent(new Event('visibilitychange'));
        expect(env.resume, scenario.label).toHaveBeenCalledTimes(1);
        expect(env.sync, scenario.label).not.toHaveBeenCalled();

        // Returning visible after REFRESH_MS still calls session.resume() because autoSync() is skipped.
        await vi.advanceTimersByTimeAsync(pastRefreshMs);
        env.doc.dispatchEvent(new Event('visibilitychange'));
        expect(env.resume, scenario.label).toHaveBeenCalledTimes(2);
        expect(env.sync, scenario.label).not.toHaveBeenCalled();
      } finally { env.controller.abort(); }
    }

    // Online and unmetered after REFRESH_MS starts autoSync() instead of calling session.resume().
    const online = await setup({ hasPacks: true, online: true, connection: { type: 'wifi' }, whenReady: () => Promise.resolve() });
    try {
      await vi.advanceTimersByTimeAsync(0);
      expect(online.load).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(pastRefreshMs);
      online.sync.mockClear();
      online.resume.mockClear();
      online.doc.visibilityState = 'visible';
      online.doc.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
      expect(online.sync).toHaveBeenCalledTimes(1);
      expect(online.resume).not.toHaveBeenCalled();
    } finally { online.controller.abort(); }
  });

  it('retries the delayed area check after a running download ends without aborting it', async () => {
    vi.useFakeTimers();
    const saved = [{ lat: 46.5, lon: 7.9, name: 'My secret hill' }];
    const env = await setup({ saved, connection: { type: 'wifi' }, whenReady: () => Promise.resolve() });
    try {
      await vi.advanceTimersByTimeAsync(0);
      await env.wiring.toggle();
      env.emitProgress(0.4);

      await vi.advanceTimersByTimeAsync(4_000);
      expect(env.sync).not.toHaveBeenCalled();

      env.emitProgress(0.7);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(env.sync).not.toHaveBeenCalled();

      env.emitProgress(null);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(env.sync).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(10_000);
      expect(env.sync).toHaveBeenCalledTimes(1);
    } finally { env.controller.abort(); }
  });

  it('keeps the delayed area check due when a route-only pass starts before it fires', async () => {
    vi.useFakeTimers();
    const saved = [{ lat: 46.5, lon: 7.9, name: 'My secret hill' }];
    const env = await setup({ saved, offlineRoute: 'route-encoded', connection: { type: 'wifi' }, whenReady: () => Promise.resolve() });
    try {
      let finishRoute!: () => void;
      env.sync.mockImplementationOnce(() => new Promise<void>(resolve => { finishRoute = resolve; }));
      await vi.advanceTimersByTimeAsync(0);
      env.wiring.route(true);
      await vi.advanceTimersByTimeAsync(4_000);
      expect(env.sync).toHaveBeenCalledTimes(1);
      expect(env.sync).toHaveBeenLastCalledWith(true);

      finishRoute();
      await vi.advanceTimersByTimeAsync(4_000);
      expect(env.sync).toHaveBeenCalledTimes(2);
      expect(env.sync).toHaveBeenLastCalledWith(false);
    } finally { env.controller.abort(); }
  });

  it('cancels a pending startup area check when a direct sync starts before it fires', async () => {
    vi.useFakeTimers();
    const saved = [{ lat: 46.5, lon: 7.9, name: 'My secret hill' }];
    const env = await setup({ saved, connection: { type: 'wifi' }, whenReady: () => Promise.resolve() });
    let finishSync!: () => void;
    env.sync.mockImplementation(() => new Promise<void>(resolve => { finishSync = resolve; }));
    try {
      await vi.advanceTimersByTimeAsync(0);
      env.wiring.saved();
      await vi.advanceTimersByTimeAsync(4_000);
      expect(env.sync).toHaveBeenCalledTimes(1);

      finishSync();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(env.sync).toHaveBeenCalledTimes(1);
    } finally { env.controller.abort(); }
  });

  describe('iOS Safari tab first-pack keep warning', () => {
    const iosSafari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';
    const launch = { lat: 46.5, lon: 7.9, name: 'Interlaken' };

    const tab = { userAgent: iosSafari, maxTouchPoints: 5 };

    it.each(['star', 'route'])('warns once on first successful %s download, even after a failed attempt', async source => {
      const route = source === 'route';
      const env = await setup({ ...tab, saved: route ? [] : [launch], offlineRoute: route ? 'route' : null });
      try {
        const start = () => route ? env.wiring.route(true) : env.wiring.saved();
        start();
        await waitFor(() => expect(env.load).toHaveBeenCalledOnce());
        env.emitPacks([]);
        expect(env.hint).not.toHaveBeenCalled();

        start();
        env.emitPacks([route ? 'route' : 'site:46.5,7.9']);
        expect(env.hint).toHaveBeenCalledWith('Add to Home Screen, download there', 'warn');

        env.wiring.saved();
        env.stored.set('av.route.offline', 'encoded-route');
        env.wiring.route(!route);
        await env.wiring.toggle();
        env.emitPacks(['site:46.5,7.9', 'route', 'manual-1']);
        expect(env.hint).toHaveBeenCalledOnce();
      } finally { env.controller.abort(); }
    });

    it('stays quiet with held packs, a standalone PWA or a non-iOS browser', async () => {
      for (const options of [{ ...tab, hasPacks: true }, { ...tab, browserDisplayMode: false }, { ...tab, standalone: true }, {}]) {
        const env = await setup({ ...options, saved: [launch], offlineRoute: 'encoded-route' });
        try {
          env.wiring.saved();
          env.wiring.route(true);
          await waitFor(() => expect(env.load).toHaveBeenCalledOnce());
          env.emitPacks([]);
          env.emitPacks(['site:46.5,7.9', 'route']);
          expect(env.hint).not.toHaveBeenCalled();
        } finally { env.controller.abort(); }
      }
    });

    it('does not warn on unstar or disable', async () => {
      const env = await setup(tab);
      try {
        await env.wiring.toggle();
        env.wiring.saved();
        env.wiring.route(false);
        env.emitPacks([]);
        expect(env.hint).not.toHaveBeenCalled();
      } finally { env.controller.abort(); }
    });
  });
});
