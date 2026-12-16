import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AIRSPACE_TAG } from '../features/airspace/airspace-release';
import { SITE_TILES } from '../features/sites/site-tiles';
import { createPacks } from '../features/packs/packs';
import { openPackStore, hasPoint, markPoint, clearPackStore } from '../features/packs/pack-store';
import { offlineAfter } from './pack-wiring';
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
    vi.unstubAllGlobals();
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
    let reportProgress: Parameters<Parameters<typeof createPackWiring>[0]['load'] extends () => Promise<infer M> ? M extends { createPackSession(d: infer D): unknown } ? (d: D) => void : never : never>[0]['progress'] | null = null;
    const load = vi.fn(async () => ({
      createPackSession: (sessionDeps: { progress: NonNullable<typeof reportProgress> }) => {
        reportProgress = sessionDeps.progress;
        return { toggle() {}, escape: () => false, sync, retitle, retry: async () => {}, resume };
      }
    }));
    const emitPacks = (ids: string[]) => {
      reportProgress?.(null, false, ids.length > 0, new Map(ids.map(id => [id, { status: 'whole' as const }])), new Set());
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
    return { wiring, load, sync, retitle, resume, hint, emitPacks, controller, win, doc, nav, stored };
  }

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

  it('routes saved() to retitle() instead of sync() when metered or offline', async () => {
    const metered = await setup({ hasPacks: true, connection: { type: 'cellular' } });
    try {
      metered.wiring.saved();
      await vi.waitFor(() => expect(metered.retitle).toHaveBeenCalledTimes(1));
      expect(metered.sync).not.toHaveBeenCalled();
    } finally { metered.controller.abort(); }

    const offline = await setup({ hasPacks: true, online: false });
    try {
      offline.wiring.saved();
      await vi.waitFor(() => expect(offline.retitle).toHaveBeenCalledTimes(1));
      expect(offline.sync).not.toHaveBeenCalled();
    } finally { offline.controller.abort(); }

    const onlineUnmetered = await setup({ hasPacks: true, connection: { type: 'wifi' } });
    try {
      onlineUnmetered.wiring.saved();
      await vi.waitFor(() => expect(onlineUnmetered.sync).toHaveBeenCalledTimes(1));
      expect(onlineUnmetered.retitle).not.toHaveBeenCalled();
    } finally { onlineUnmetered.controller.abort(); }
  });

  it.each([{ online: false }, { connection: { type: 'cellular' } }])('retains eight held launches on a ninth star and sweeps an explicit unstar locally %o', async options => {
    const saved = Array.from({ length: 8 }, (_, index) => ({ lat: 40 + index, lon: 7, name: `Launch ${index}` }));
    const env = await setup({ ...options, saved, hasPacks: true });
    const db = await openPackStore(), fetch = vi.fn();
    const caches = { keys: async () => [], open: async () => ({ match: async () => undefined }) } as unknown as CacheStorage;
    const packs = createPacks({ api: 'https://api.test', origin: 'https://app.test', caches, fetch });
    const local = () => packs.retitle({ launches: saved, recent: [], route: null });
    env.retitle.mockImplementation(local);
    const build = { model: 'gfs', buildId: 'held', cycle: new Date().toISOString(), throughMs: Date.now() + 86_400_000, held: true };
    const oldest = saved.at(-1)!;
    try {
      await local();
      for (const pack of packs.state.value.packs) await db.put('packs', {
        ...pack, whole: true, siteVersion: SITE_TILES.version, airspaceTag: AIRSPACE_TAG, builds: [build]
      });
      await markPoint(db, build.buildId, oldest);
      saved.unshift({ lat: 39, lon: 7, name: 'New' });
      env.wiring.saved();
      await vi.waitFor(() => expect(packs.state.value.packs).toHaveLength(9));
      expect(packs.state.value.packs.filter(pack => pack.whole)).toHaveLength(8);
      expect(await hasPoint(db, build.buildId, oldest)).toBe(true);
      saved.pop();
      env.wiring.saved();
      await vi.waitFor(() => expect(packs.state.value.packs).toHaveLength(8));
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
      await vi.waitFor(() => expect(env.retitle).toHaveBeenCalledTimes(2));
      expect(env.sync).not.toHaveBeenCalled();
      env.stored.set('av.packs.network', 'any');
      env.wiring.saved();
      await vi.waitFor(() => expect(env.sync).toHaveBeenCalledWith(false));
    } finally { env.controller.abort(); }
  });

  it('routes route() to retitle() when offline or when disabling routeOffline on a metered link', async () => {
    // Disabling routeOffline on a metered link sweeps locally via retitle() without starting a sync.
    const meteredOff = await setup({ hasPacks: true, offlineRoute: null, connection: { type: 'cellular' } });
    try {
      meteredOff.wiring.route(false);
      await vi.waitFor(() => expect(meteredOff.retitle).toHaveBeenCalledTimes(1));
      expect(meteredOff.sync).not.toHaveBeenCalled();
    } finally { meteredOff.controller.abort(); }

    // Disabling routeOffline while offline on an unmetered link sweeps locally via retitle() without failing surviving packs.
    const offlineOff = await setup({ hasPacks: true, offlineRoute: null, online: false });
    try {
      offlineOff.wiring.route(false);
      await vi.waitFor(() => expect(offlineOff.retitle).toHaveBeenCalledTimes(1));
      expect(offlineOff.sync).not.toHaveBeenCalled();
    } finally { offlineOff.controller.abort(); }

    // Enabling routeOffline while offline lists the pack locally via retitle() without failing network syncs.
    const offlineOn = await setup({ hasPacks: true, offlineRoute: 'route-encoded', online: false });
    try {
      offlineOn.wiring.route(true);
      await vi.waitFor(() => expect(offlineOn.retitle).toHaveBeenCalledTimes(1));
      expect(offlineOn.sync).not.toHaveBeenCalled();
    } finally { offlineOn.controller.abort(); }

    // Explicitly enabling routeOffline while online on a metered link still syncs.
    const meteredOn = await setup({ hasPacks: true, offlineRoute: 'route-encoded', connection: { type: 'cellular' } });
    try {
      meteredOn.wiring.route(true);
      await vi.waitFor(() => expect(meteredOn.sync).toHaveBeenCalledWith(true));
      expect(meteredOn.retitle).not.toHaveBeenCalled();
    } finally { meteredOn.controller.abort(); }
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

  describe('iOS Safari tab first-pack keep warning', () => {
    const iosSafari = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';
    const launch = { lat: 46.5, lon: 7.9, name: 'Interlaken' };

    it('warns once on first star pack creation in an iOS Safari tab and does not repeat', async () => {
      const env = await setup({ hasPacks: false, saved: [launch], userAgent: iosSafari, maxTouchPoints: 5, browserDisplayMode: true });
      try {
        env.wiring.saved();
        await vi.waitFor(() => expect(env.load).toHaveBeenCalledTimes(1));
        // Before a pack is actually stored, no warning fires.
        env.emitPacks([]);
        expect(env.hint).not.toHaveBeenCalled();

        // When the pack is created (0 -> 1), the warn toast fires once.
        env.emitPacks(['site:46.5,7.9']);
        expect(env.hint).toHaveBeenCalledTimes(1);
        expect(env.hint).toHaveBeenCalledWith('Add to Home Screen, download there', 'warn');

        // A second star, enabling route offline, or manual download does not nag again.
        env.wiring.saved();
        env.stored.set('av.route.offline', 'encoded-route');
        env.wiring.route(true);
        await env.wiring.toggle();
        env.emitPacks(['site:46.5,7.9', 'route', 'manual-1']);
        expect(env.hint).toHaveBeenCalledTimes(1);
      } finally { env.controller.abort(); }
    });

    it('warns once on first route offline pack creation in an iOS Safari tab and does not repeat', async () => {
      const env = await setup({ hasPacks: false, offlineRoute: 'encoded-route', userAgent: iosSafari, maxTouchPoints: 5, browserDisplayMode: true });
      try {
        env.wiring.route(true);
        await vi.waitFor(() => expect(env.load).toHaveBeenCalledTimes(1));
        env.emitPacks(['route']);
        expect(env.hint).toHaveBeenCalledTimes(1);
        expect(env.hint).toHaveBeenCalledWith('Add to Home Screen, download there', 'warn');

        env.wiring.route(false);
        env.emitPacks(['route']);
        expect(env.hint).toHaveBeenCalledTimes(1);
      } finally { env.controller.abort(); }
    });

    it('does not fire or latch the warning when a pack creation attempt fails or no-ops', async () => {
      const env = await setup({ hasPacks: false, offlineRoute: 'too-long-route', userAgent: iosSafari, maxTouchPoints: 5, browserDisplayMode: true });
      try {
        // First attempt creates no pack (e.g. too-long route or failed sync).
        env.wiring.route(true);
        await vi.waitFor(() => expect(env.load).toHaveBeenCalledTimes(1));
        env.emitPacks([]);
        expect(env.hint).not.toHaveBeenCalled();

        // A later successful pack creation still fires the one-time warning.
        env.wiring.route(true);
        env.emitPacks(['route']);
        expect(env.hint).toHaveBeenCalledTimes(1);
        expect(env.hint).toHaveBeenCalledWith('Add to Home Screen, download there', 'warn');
      } finally { env.controller.abort(); }
    });

    it('does not nag when packs are already held, in standalone PWA mode, on non-iOS browsers, or on unstar/disable', async () => {
      const alreadyHeld = await setup({ hasPacks: true, saved: [launch], offlineRoute: 'encoded-route', userAgent: iosSafari, maxTouchPoints: 5, browserDisplayMode: true });
      try {
        alreadyHeld.wiring.saved();
        alreadyHeld.wiring.route(true);
        await vi.waitFor(() => expect(alreadyHeld.load).toHaveBeenCalledTimes(1));
        alreadyHeld.emitPacks([]);
        alreadyHeld.emitPacks(['site:46.5,7.9', 'route']);
        expect(alreadyHeld.hint).not.toHaveBeenCalled();
      } finally { alreadyHeld.controller.abort(); }

      const standaloneMedia = await setup({ hasPacks: false, saved: [launch], offlineRoute: 'encoded-route', userAgent: iosSafari, maxTouchPoints: 5, browserDisplayMode: false });
      try {
        standaloneMedia.wiring.saved();
        standaloneMedia.wiring.route(true);
        await vi.waitFor(() => expect(standaloneMedia.load).toHaveBeenCalledTimes(1));
        standaloneMedia.emitPacks(['site:46.5,7.9']);
        expect(standaloneMedia.hint).not.toHaveBeenCalled();
      } finally { standaloneMedia.controller.abort(); }

      const standaloneLegacy = await setup({ hasPacks: false, saved: [launch], offlineRoute: 'encoded-route', userAgent: iosSafari, maxTouchPoints: 5, browserDisplayMode: true, standalone: true });
      try {
        standaloneLegacy.wiring.saved();
        await vi.waitFor(() => expect(standaloneLegacy.load).toHaveBeenCalledTimes(1));
        standaloneLegacy.emitPacks(['site:46.5,7.9']);
        expect(standaloneLegacy.hint).not.toHaveBeenCalled();
      } finally { standaloneLegacy.controller.abort(); }

      const nonIos = await setup({ hasPacks: false, saved: [launch], offlineRoute: 'encoded-route', browserDisplayMode: true });
      try {
        nonIos.wiring.saved();
        nonIos.wiring.route(true);
        await vi.waitFor(() => expect(nonIos.load).toHaveBeenCalledTimes(1));
        nonIos.emitPacks(['site:46.5,7.9']);
        expect(nonIos.hint).not.toHaveBeenCalled();
      } finally { nonIos.controller.abort(); }

      // Load session first so saved() / route() reach their creation guards instead of returning early.
      const unstarAndDisable = await setup({ hasPacks: false, saved: [], offlineRoute: null, userAgent: iosSafari, maxTouchPoints: 5, browserDisplayMode: true });
      try {
        await unstarAndDisable.wiring.toggle();
        unstarAndDisable.wiring.saved();
        unstarAndDisable.wiring.route(false);
        unstarAndDisable.emitPacks([]);
        expect(unstarAndDisable.hint).not.toHaveBeenCalled();
      } finally { unstarAndDisable.controller.abort(); }
    });
  });
});
