import 'fake-indexeddb/auto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Signal } from '@preact/signals';
import { Window } from 'happy-dom';
import type { Site } from '../sites/site-catalog';
import { SITE_TILES } from '@av/client/site-version';
import { markPoint, withPackStore, type Pack } from '@av/packs/store';
import { AIRSPACE_TAG } from '../airspace/airspace-release';
import type { PacksState } from '@av/packs/session';
import { KEEP_TEXT } from './ios-keep';

const IOS_SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.6 Mobile/15E148 Safari/604.1';
const ANDROID_CHROME = 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36';

const SITE: Site = { name: 'Interlaken', lat: 46.686, lon: 7.863, country: 'CH', region: 'Bern', wind: 0 };
const SAMPLE_PACK: Pack = { id: 'site:46.686,7.863', name: 'Interlaken', bounds: [7.5, 46.4, 8.2, 46.9], detail: [], createdAt: 1, builds: [] };

const mocks = vi.hoisted(() => ({
  launchPacks: vi.fn()
}));

vi.mock('./browser-packs', () => ({ launchPacks: mocks.launchPacks }));

describe('LaunchDownload iOS Safari tab keep warning', () => {
  let host: HTMLElement | null = null;
  let dom: Window | null = null;
  let unmount: (() => void) | null = null;

  afterEach(async () => {
    unmount?.();
    unmount = null;
    if (vi.isFakeTimers()) await vi.advanceTimersByTimeAsync(100);
    host = null;
    dom?.close();
    dom = null;
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.resetModules();
  });

  async function mount(options: {
    userAgent?: string;
    maxTouchPoints?: number;
    browserDisplayMode?: boolean;
    standalone?: boolean;
    hasPacks?: boolean;
    initialPacks?: readonly Pack[];
    buildId?: string;
    starred?: boolean;
    syncPolicy?: 'manual' | 'wifi' | 'any';
    launchImpl?: (state: Signal<PacksState>, stored: Map<string, string>) => Promise<void>;
  } = {}) {
    vi.resetModules();
    vi.stubEnv('LAUNCHES', 'true');
    dom = new Window({ url: 'https://app.test/launches/interlaken' });
    const stored = new Map<string, string>();
    if (options.hasPacks) stored.set('av.packs', '1');
    if (options.syncPolicy) stored.set('av.packs.network', options.syncPolicy);
    const localStorage = {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => { stored.set(key, value); },
      removeItem: (key: string) => { stored.delete(key); }
    };
    const sw = Object.assign(new EventTarget(), { controller: null });
    const nav = {
      onLine: true,
      userAgent: options.userAgent ?? IOS_SAFARI,
      maxTouchPoints: options.maxTouchPoints ?? 5,
      ...(options.standalone !== undefined ? { standalone: options.standalone } : {}),
      serviceWorker: sw
    };
    const matchMedia = (query: string) => ({ matches: query === '(display-mode: browser)' ? (options.browserDisplayMode ?? true) : false });
    vi.stubGlobal('window', dom.window);
    vi.stubGlobal('document', dom.document);
    vi.stubGlobal('localStorage', localStorage);
    vi.stubGlobal('navigator', nav);
    vi.stubGlobal('matchMedia', matchMedia);

    const [{ render }, { signal }, { LaunchDownload }] = await Promise.all([
      import('preact'),
      import('@preact/signals'),
      import('./launch-offline')
    ]);
    const state = signal<PacksState>({
      packs: options.initialPacks ?? [],
      active: null,
      pass: null,
      busy: false,
      failed: null,
      usage: null,
      quota: null,
      persisted: null
    });
    const launch = vi.fn(async () => {
      if (options.launchImpl) {
        await options.launchImpl(state, stored);
        return;
      }
      stored.set('av.packs', '1');
      state.value = { ...state.value, packs: [SAMPLE_PACK] };
    });
    const cancel = vi.fn();
    const dispose = vi.fn();
    mocks.launchPacks.mockReturnValue({ state, launch, cancel, dispose });

    const el = dom.document.createElement('div');
    dom.document.body.append(el);
    host = el as unknown as HTMLElement;
    render(<LaunchDownload site={SITE} slug="interlaken" api="https://api.test" starred={options.starred ?? false} buildId={options.buildId} />, host);
    unmount = () => { if (host) render(null, host); };
    await vi.advanceTimersByTimeAsync(100);
    return { host, state, launch, stored, dispose };
  }

  it('keeps Retry available for an incomplete area with a stored Windgram and launch shell', async () => {
    const buildId = 'gfs';
    await withPackStore(db => markPoint(db, buildId, SITE));
    vi.useFakeTimers();
    const { host, state } = await mount({ buildId });
    const key = '/launch.js';
    dom!.document.head.innerHTML = `<meta name="launch-assets" content="${key}">`;
    Object.assign(navigator.serviceWorker, { controller: {} });
    vi.stubGlobal('caches', { open: async () => ({
      match: async () => new Response(key),
      keys: async () => [{ url: new URL(key, 'https://app.test').href }]
    }) });
    const launch: Pack = {
      ...SAMPLE_PACK, siteVersion: SITE_TILES.version, airspaceTag: AIRSPACE_TAG,
      launch: { site: SITE, slug: 'interlaken', version: SITE_TILES.version },
      builds: [{ model: 'gfs', buildId, cycle: new Date().toISOString(), throughMs: Date.now() + 3600000, held: true, verified: true }]
    };
    const button = host.querySelector<HTMLButtonElement>('button.launch-btn')!;
    for (const whole of [true, false]) {
      state.value = { ...state.value, packs: [{ ...launch, whole, map: whole }], failed: whole ? null : 'network' };
      await vi.advanceTimersByTimeAsync(100);
      await vi.waitFor(() => expect(button.textContent).toBe(whole ? 'Offline ✓' : 'Retry'));
      expect(button.disabled).toBe(whole);
    }
  });

  it('releases the one mounted pack session on unmount', async () => {
    vi.useFakeTimers();
    const { dispose } = await mount({ userAgent: IOS_SAFARI, maxTouchPoints: 5, browserDisplayMode: true, hasPacks: false, initialPacks: [], syncPolicy: 'manual' });
    expect(mocks.launchPacks).toHaveBeenCalledOnce();
    expect(dispose).not.toHaveBeenCalled();
    unmount?.();
    expect(dispose).toHaveBeenCalledOnce();
  });

  it('shows a one-time warn toast on first download in an iOS Safari tab and keeps the persistent note while held > 0', async () => {
    vi.useFakeTimers();
    const env = await mount({ userAgent: IOS_SAFARI, maxTouchPoints: 5, browserDisplayMode: true, hasPacks: false, initialPacks: [], syncPolicy: 'manual' });

    // Before download: no toast, no persistent note.
    expect(env.host.querySelector('[role="status"]')).toBeNull();
    expect(env.host.querySelector('[role="note"]')).toBeNull();

    // First download triggers the one-time warn toast and creates the pack.
    env.host.querySelector<HTMLButtonElement>('button.launch-btn')!.click();
    await vi.advanceTimersByTimeAsync(100);

    const toast = env.host.querySelector('[role="status"]');
    expect(toast?.getAttribute('data-tone')).toBe('warn');
    expect(toast?.textContent).toContain(KEEP_TEXT);

    const note = env.host.querySelector('[role="note"]');
    expect(note?.getAttribute('data-tone')).toBe('warn');
    expect(note?.textContent).toContain(KEEP_TEXT);

    // Toast auto-dismisses after 3 s while the persistent KeepNote remains.
    await vi.advanceTimersByTimeAsync(3_100);
    expect(env.host.querySelector('[role="status"]')).toBeNull();
    expect(env.host.querySelector('[role="note"]')?.textContent).toContain(KEEP_TEXT);

    // Pressing download again does not re-fire the toast.
    env.host.querySelector<HTMLButtonElement>('button.launch-btn')!.click();
    await vi.advanceTimersByTimeAsync(100);
    expect(env.host.querySelector('[role="status"]')).toBeNull();
  });

  it('fires the warn toast when auto-downloading on star in an iOS Safari tab', async () => {
    vi.useFakeTimers();
    const env = await mount({ userAgent: IOS_SAFARI, maxTouchPoints: 5, browserDisplayMode: true, hasPacks: false, initialPacks: [], starred: true, syncPolicy: 'any' });
    await vi.advanceTimersByTimeAsync(0);

    expect(env.launch).toHaveBeenCalledTimes(1);
    expect(env.host.querySelector('[role="status"]')?.textContent).toContain(KEEP_TEXT);
    expect(env.host.querySelector('[role="note"]')?.textContent).toContain(KEEP_TEXT);
  });

  it('does not fire or latch the toast when launch download fails or no-ops', async () => {
    vi.useFakeTimers();
    let shouldSucceed = false;
    const env = await mount({
      userAgent: IOS_SAFARI,
      maxTouchPoints: 5,
      browserDisplayMode: true,
      hasPacks: false,
      initialPacks: [],
      syncPolicy: 'manual',
      launchImpl: async (state, stored) => {
        if (!shouldSucceed) throw new Error('offline');
        stored.set('av.packs', '1');
        state.value = { ...state.value, packs: [SAMPLE_PACK] };
      }
    });

    // First click fails before creating a pack: no toast, no persistent note.
    env.host.querySelector<HTMLButtonElement>('button.launch-btn')!.click();
    await vi.advanceTimersByTimeAsync(100);
    expect(env.host.querySelector('[role="status"]')).toBeNull();
    expect(env.host.querySelector('[role="note"]')).toBeNull();

    // Retry succeeds and creates the first pack: warn toast fires once.
    shouldSucceed = true;
    env.host.querySelector<HTMLButtonElement>('button.launch-btn')!.click();
    await vi.advanceTimersByTimeAsync(100);
    await vi.advanceTimersByTimeAsync(100);
    expect(env.host.querySelector('[role="status"]')?.textContent).toContain(KEEP_TEXT);
    expect(env.host.querySelector('[role="note"]')?.textContent).toContain(KEEP_TEXT);
  });

  it('does not toast when packs are already held, in standalone PWA mode, or on non-iOS browsers', async () => {
    vi.useFakeTimers();
    const held = await mount({ userAgent: IOS_SAFARI, maxTouchPoints: 5, browserDisplayMode: true, hasPacks: true, initialPacks: [SAMPLE_PACK], syncPolicy: 'manual' });
    expect(held.host.querySelector('[role="note"]')?.textContent).toContain(KEEP_TEXT);
    held.host.querySelector<HTMLButtonElement>('button.launch-btn')!.click();
    await vi.advanceTimersByTimeAsync(100);
    expect(held.host.querySelector('[role="status"]')).toBeNull();

    unmount?.();
    dom!.close();
    const standalone = await mount({ userAgent: IOS_SAFARI, maxTouchPoints: 5, browserDisplayMode: false, hasPacks: false, initialPacks: [], syncPolicy: 'manual' });
    standalone.host.querySelector<HTMLButtonElement>('button.launch-btn')!.click();
    await vi.advanceTimersByTimeAsync(100);
    expect(standalone.host.querySelector('[role="status"]')).toBeNull();
    expect(standalone.host.querySelector('[role="note"]')).toBeNull();

    unmount?.();
    dom!.close();
    const standaloneLegacy = await mount({ userAgent: IOS_SAFARI, maxTouchPoints: 5, browserDisplayMode: true, standalone: true, hasPacks: false, initialPacks: [], syncPolicy: 'manual' });
    standaloneLegacy.host.querySelector<HTMLButtonElement>('button.launch-btn')!.click();
    await vi.advanceTimersByTimeAsync(100);
    expect(standaloneLegacy.host.querySelector('[role="status"]')).toBeNull();
    expect(standaloneLegacy.host.querySelector('[role="note"]')).toBeNull();

    unmount?.();
    dom!.close();
    const nonIos = await mount({ userAgent: ANDROID_CHROME, maxTouchPoints: 5, browserDisplayMode: true, hasPacks: false, initialPacks: [], syncPolicy: 'manual' });
    nonIos.host.querySelector<HTMLButtonElement>('button.launch-btn')!.click();
    await vi.advanceTimersByTimeAsync(100);
    expect(nonIos.host.querySelector('[role="status"]')).toBeNull();
    expect(nonIos.host.querySelector('[role="note"]')).toBeNull();
  });
});

describe('savedLaunch', () => {
  afterEach(async () => { await new Promise(resolve => { indexedDB.deleteDatabase('av-packs').onsuccess = resolve; }); });

  it('finds a launch saved under an older site catalogue by its named link', async () => {
    const [{ openPackStore }, { savedLaunch }] = await Promise.all([import('@av/packs/store'), import('./launch-offline')]);
    const db = await openPackStore();
    await db.put('packs', { ...SAMPLE_PACK, launch: { slug: 'interlaken', version: 'older', site: SITE } });
    db.close();
    expect(await savedLaunch('Interlaken')).toEqual(SITE);
    expect(await savedLaunch('elsewhere')).toBeNull();
  });
});
