import { afterEach, describe, expect, it, vi } from 'vitest';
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
    const nav: { onLine: boolean; connection?: { saveData?: boolean; effectiveType?: string; type?: string } } = {
      onLine: options.online ?? true,
      ...(options.connection ? { connection: options.connection } : {})
    };
    vi.stubGlobal('window', win);
    vi.stubGlobal('localStorage', localStorage);
    vi.stubGlobal('document', doc);
    vi.stubGlobal('navigator', nav);
    const { createPackWiring } = await import('./pack-wiring');
    const sync = vi.fn(async () => {});
    const load = vi.fn(async () => ({
      createPackSession: () => ({ toggle() {}, escape: () => false, sync, retitle() {}, retry: async () => {}, resume() {} })
    }));
    const controller = new AbortController();
    const wiring = createPackWiring({
      root: { toggleAttribute() {} } as unknown as HTMLElement,
      map: {} as never,
      launch: () => null,
      launches: () => ({ saved: options.saved ?? [], recent: [] }),
      hint: () => {},
      load,
      signal: controller.signal,
      ...(options.whenReady ? { whenReady: options.whenReady } : {})
    });
    return { wiring, load, sync, controller, win, nav };
  }

  it('bounds the default startup wait to PRESENTED_WAIT_MS when av:presented never fires', async () => {
    vi.useFakeTimers();
    const disconnect = vi.fn();
    vi.stubGlobal('PerformanceObserver', class { observe() {} disconnect = disconnect; });
    vi.stubGlobal('performance', { getEntriesByName: () => [] });
    const { load, sync, controller } = await setup({ hasPacks: true });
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
});
