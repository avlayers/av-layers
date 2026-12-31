import { waitFor } from '~tests/wait-for.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { Window } from 'happy-dom';
import type { PinnedBuild, PointSeries } from '@av/client';
import { deferred } from '~tests/client-fetch';
import { fixtureBuild, mockDiscovery } from '~tests/forecast-fixture';
import { starHour } from '~tests/hour-fixture';
import { HAZARD_GLYPH } from './features/point/hazard-items';
import type { StorageLike } from './platform/storage';
import { resolveUnits } from './platform/units';

const mocks = vi.hoisted(() => ({
  catalog: vi.fn(),
  latest: vi.fn(),
  run: vi.fn(),
  resolveAutoBuild: vi.fn(),
  seriesLoad: vi.fn(),
  seriesDispose: vi.fn(),
  deckMount: vi.fn(),
  deckRefresh: vi.fn(),
  deckDispose: vi.fn(),
  compareShow: vi.fn(),
  compareRefresh: vi.fn(),
  compareClose: vi.fn()
}));

vi.mock('@av/client', async importOriginal => {
  const actual = await importOriginal<typeof import('@av/client')>();
  class MockForecastClient {
    constructor() { Object.assign(this, mockDiscovery(mocks.catalog, mocks.latest)); }
    run = mocks.run;
  }
  class MockPointSeriesController {
    current: { build: PinnedBuild; point: { lat: number; lon: number } } | null = null;
    open(build: PinnedBuild, point: { lat: number; lon: number }) { this.current = { build, point }; }
    followMapFrame() {}
    load(
      horizon: string,
      frameId: string | null,
      callbacks: {
        onLoading?: () => void;
        onProgress: (series: PointSeries, total: number, loading: boolean) => void;
        onError?: (message: string) => void;
      }
    ) {
      return mocks.seriesLoad(this.current?.build ?? null, frameId, callbacks, horizon);
    }
    dispose() { this.current = null; mocks.seriesDispose(); }
  }
  return {
    ...actual,
    ForecastClient: MockForecastClient,
    PointSeriesController: MockPointSeriesController,
    resolveAutoBuild: mocks.resolveAutoBuild
  };
});

vi.mock('@av/windgram/launch-deck', () => ({
  mountLaunchDeck: (hosts: unknown, data: unknown, build: PinnedBuild, opts: unknown) => {
    mocks.deckMount(hosts, data, build, opts);
    return {
      refresh: mocks.deckRefresh,
      dispose: mocks.deckDispose,
      stepHour: () => {},
      selectDay: () => {},
      snapToTol: () => {}
    };
  }
}));

vi.mock('./features/airspace/airspace-query', () => ({
  airspaceAt: () => Promise.resolve([]),
  UNKNOWN_AIRSPACE: { unknown: true }
}));

vi.mock('./features/point/model-compare', () => ({
  createModelComparison: () => ({
    show: mocks.compareShow,
    refresh: mocks.compareRefresh,
    close: mocks.compareClose
  })
}));

const BASE_TIME_MS = Date.parse('2026-10-30T10:00:00.000Z');
const SITE_INDEX_BODY = {
  regions: [['Haute-Savoie', 'FR']],
  pge: {
    name: ['Col de la Forclaz'],
    lat: [4580600],
    lon: [624600],
    rg: [0],
    alt: [1260]
  }
};

function makeBuild(): PinnedBuild {
  return fixtureBuild({
    model: 'gfs',
    buildId: '20261030T000000Z-00000000-0000-4000-8000-000000000001',
    createdAt: new Date(BASE_TIME_MS - 3_600_000).toISOString(),
    expiresAt: new Date(Date.now() + 6 * 3_600_000).toISOString()
  });
}

function makeSeries(build: PinnedBuild): PointSeries {
  return {
    model: build.manifest.model,
    buildId: build.manifest.buildId,
    point: { lat: 45.806, lon: 6.246 },
    siteTerrain: 1200,
    frames: build.manifest.frames.map(frame => ({
      ...starHour(3.5, 'climb', 0, {
        'usable-lift-agl': 1500,
        'usable-lift-msl': 2700,
        'thermal-velocity': 2.1,
        'wind-speed-10m': 3.5,
        'wind-gust-10m': 5.0
      }),
      id: frame.id,
      validTime: frame.validTime,
      intervalStart: frame.intervalStart,
      intervalEnd: frame.intervalEnd
    }))
  } as unknown as PointSeries;
}

/** The one hostile storage each page boots under: `platform/storage.test` owns the other failure modes. */
function blockStorage(): void {
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    get() { throw new DOMException('The operation is insecure.', 'SecurityError'); }
  });
}

async function flush(turns = 6): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

describe('standalone /launches boot under blocked or missing storage', () => {
  const originalLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  let win: Window | null = null;
  let root: HTMLDivElement | null = null;
  let prevWindow: typeof globalThis.window;
  let prevDocument: typeof globalThis.document;
  let prevNavigator: typeof globalThis.navigator;
  let prevFetch: typeof globalThis.fetch;

  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv('LAUNCHES', 'true');
    vi.clearAllMocks();
    prevWindow = globalThis.window;
    prevDocument = globalThis.document;
    prevNavigator = globalThis.navigator;
    prevFetch = globalThis.fetch;

    const build = makeBuild();
    mocks.catalog.mockResolvedValue([{ model: 'gfs', available: true }]);
    mocks.latest.mockResolvedValue(build);
    mocks.resolveAutoBuild.mockResolvedValue(build);
    mocks.seriesLoad.mockImplementation((loaded: PinnedBuild | null, _frameId: string | null, callbacks: { onProgress: (series: PointSeries, total: number, loading: boolean) => void }) => {
      if (loaded) callbacks.onProgress(makeSeries(loaded), loaded.manifest.frames.length, false);
      return Promise.resolve();
    });
    globalThis.fetch = vi.fn(() => Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve(SITE_INDEX_BODY)
    })) as unknown as typeof globalThis.fetch;
  });

  afterEach(() => {
    vi.doUnmock('./features/launches/launch-page');
    if (root) {
      render(null, root);
      root = null;
    }
    if (originalLocalStorage) {
      Object.defineProperty(globalThis, 'localStorage', originalLocalStorage);
    } else {
      Reflect.deleteProperty(globalThis, 'localStorage');
    }
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    Object.defineProperty(globalThis, 'navigator', { value: prevNavigator, configurable: true });
    globalThis.fetch = prevFetch;
    win?.close();
    win = null;
  });

  async function bootAt(url: string, installStorage: () => void): Promise<HTMLDivElement> {
    win = new Window({ url });
    globalThis.window = win as unknown as typeof globalThis.window;
    const doc = win.document as unknown as Document;
    globalThis.document = doc;
    Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });

    const app = doc.createElement('div');
    app.id = 'app';
    doc.body.appendChild(app);
    root = app;

    installStorage();
    await import('./launches');
    await flush();
    return app;
  }

  async function exerciseThemeAndUnits(app: HTMLDivElement): Promise<void> {
    const themeSelect = app.querySelector<HTMLSelectElement>('select[aria-label="Theme"]');
    expect(themeSelect).not.toBeNull();
    themeSelect!.value = 'slate';
    themeSelect!.dispatchEvent(new win!.Event('change', { bubbles: true }) as unknown as Event);
    await waitFor(() => {
      expect(app.getAttribute('data-chrome')).toBe('dark');
    });

    const chartSelect = app.querySelector<HTMLSelectElement>('select[aria-label="Chart style"]');
    expect(chartSelect).not.toBeNull();
    chartSelect!.value = 'navy';
    chartSelect!.dispatchEvent(new win!.Event('change', { bubbles: true }) as unknown as Event);
    await waitFor(() => {
      expect(app.getAttribute('data-wg-theme')).toBe('navy');
    });

    const unitButtons = [...app.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Units"] button')];
    const kmBtn = unitButtons.find(btn => btn.textContent === 'km · m');
    const miBtn = unitButtons.find(btn => btn.textContent === 'mi · ft');
    expect(kmBtn).toBeDefined();
    expect(miBtn).toBeDefined();
    const target = kmBtn!.getAttribute('aria-pressed') === 'true' ? miBtn! : kmBtn!;
    target.click();
    await waitFor(() => {
      expect(target.getAttribute('aria-pressed')).toBe('true');
    });
  }

  it.each([
    ['named', 1, 1], ['retry', 1, 2], ['changed', 1, 2], ['query', 1, 1],
    ['coordinate', 0, 0], ['offline', 0, 1], ['saved', 0, 1]
  ] as const)('starts only a cold online name beside the page import (%s)', async (mode, early, total) => {
    const requested = deferred();
    const page = deferred<typeof import('./features/launches/launch-page')>();
    vi.doMock('./features/launches/launch-page', () => {
      requested.resolve();
      return page.promise;
    });
    const name = 'fr-haute-savoie-col-de-la-forclaz', slug = mode === 'coordinate' ? '@45.806,6.246' : name;
    let failed = mode === 'retry';
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      if (failed) throw new TypeError('offline');
      return Response.json(String(input).includes('/slug-') ? { [name]: [4580600, 624600, 1260, 'Col de la Forclaz'] } : SITE_INDEX_BODY);
    });
    globalThis.fetch = fetcher;
    const shards = () => fetcher.mock.calls.filter(([url]) => String(url).includes('/slug-')).length;
    const app = await bootAt(`https://windmark.test/launches/${slug}?model=gfs`, () => {
      if (mode === 'offline') Object.defineProperty(win!.navigator, 'onLine', { value: false });
      if (mode === 'saved') {
        win!.localStorage.setItem('av.packs', '1');
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: win!.localStorage });
      } else blockStorage();
    });
    await requested.promise;
    expect(shards()).toBe(early);
    if (mode === 'changed' || mode === 'query') {
      win!.history.pushState(null, '', mode === 'changed' ? '/launches/missing' : '?model=gfs&theme=slate');
      win!.dispatchEvent(new win!.PopStateEvent('popstate'));
      if (mode === 'changed') await waitFor(() => expect(shards()).toBe(2));
      else await waitFor(() => expect(app.getAttribute('data-chrome')).toBe('dark'));
    }
    // Hold the page through the prefetch assertions, then await the actual module before checking the UI.
    page.resolve(await vi.importActual('./features/launches/launch-page'));
    if (failed) {
      await waitFor(() => expect(app.querySelector('h1')?.textContent).toBe('Launch failed to load'));
      expect(shards()).toBe(1);
      failed = false;
      app.querySelector<HTMLButtonElement>('button.launch-btn')!.click();
    }
    await waitFor(() => expect(app.querySelector('h1')?.textContent).toBe(mode === 'changed' ? 'Launch not found' : 'Col de la Forclaz'));
    expect(shards()).toBe(total);
  });

  it('draws every hazard and the missing-data warning with the standalone glyphs', async () => {
    const { glyphHtml } = await import('./ui/glyphs');
    for (const id of [...Object.values(HAZARD_GLYPH), 'warn'] as const) expect(glyphHtml(id), id).toContain('<svg');
    expect(() => glyphHtml('field')).toThrow();
  });

  it('keeps directory maps available on Back while the launch run is pending', async () => {
    const build = makeBuild(), run = build.manifest.buildId, time = build.manifest.frames[0]!.validTime;
    mocks.run.mockReturnValueOnce(new Promise(() => {}));
    const app = await bootAt(`https://windmark.test/launches?country=FR&q=Forclaz&model=gfs&run=${run}&t=${time}`, blockStorage);
    const row = () => app.querySelector<HTMLAnchorElement>('.launch-card-link');
    await waitFor(() => expect(row()).toBeTruthy());
    row()!.click();
    await waitFor(() => expect(mocks.run).toHaveBeenCalledOnce());
    win!.history.back();
    await waitFor(() => expect(row()).toBeTruthy());
    expect(new URLSearchParams(win!.location.search).has('map')).toBe(false);
    for (const link of ['.launch-map-btn', '.launch-card-map']) {
      expect(new URL(app.querySelector<HTMLAnchorElement>(link)!.href).searchParams.get('t')).toBe(time);
    }
  });

  it.each(['Back', 'Launches'])('keeps the comparison, filters and row on %s before the URL debounce', async action => {
    const build = makeBuild(), run = build.manifest.buildId;
    const [first, second] = build.manifest.frames;
    mocks.run.mockResolvedValue(build);
    const app = await bootAt(`https://windmark.test/launches?country=FR&q=Forclaz&model=gfs&run=${run}&t=${first!.validTime}&units=metric&span=1d`, blockStorage);
    const link = (selector: string) => app.querySelector<HTMLAnchorElement>(selector)!;
    await waitFor(() => expect(link('.launch-card-link')).toBeTruthy());
    link('.launch-card-link').click();
    await waitFor(() => expect(mocks.deckMount).toHaveBeenCalled());
    expect(mocks.run).toHaveBeenCalledOnce();
    mocks.deckMount.mock.lastCall![3].onFrame(second!.id);
    app.querySelector<HTMLButtonElement>('[aria-label="Altitude reference"] button:last-child')!.click();
    await flush();
    const forward = { href: win!.location.href, state: win!.history.state };
    const back = vi.spyOn(win!.history, 'back');
    if (action === 'Back') win!.history.back();
    else link('.launch-back').click();
    expect(back).toHaveBeenCalledOnce();
    await waitFor(() => expect(link('.launch-card-link')).toBeTruthy());
    expect(document.activeElement).toBe(link('.launch-card-link'));
    expect(app.querySelector<HTMLInputElement>('input[type="search"]')!.value).toBe('Forclaz');
    expect(new URLSearchParams(win!.location.search).get('t')).toBe(second!.validTime);
    for (const selector of ['.launch-map-btn', '.launch-card-map', '.launch-card-link']) {
      const params = new URL(link(selector).href).searchParams;
      expect(Object.fromEntries(params)).toMatchObject({ model: 'gfs', run, t: second!.validTime, ref: 'msl', units: 'metric' });
      expect(params.has('q')).toBe(false);
    }
    expect(new URL(link('.launch-card-link').href).searchParams.get('span')).toBe('1d');
    // happy-dom drops forward entries on replaceState. Replay the original popstate.
    win!.history.pushState(forward.state, '', forward.href);
    win!.dispatchEvent(new win!.PopStateEvent('popstate', { state: forward.state }));
    await waitFor(() => expect(link('.launch-back')).toBeTruthy());
    expect(Object.fromEntries(new URLSearchParams(win!.location.search))).toMatchObject({
      model: 'gfs', run, t: second!.validTime, ref: 'msl', span: '1d'
    });
  });

  it.each(['SouthTow485', 'Forclaz'])('keeps the edited search %s through Forward and Back with private names in memory', async value => {
    const saved = [
      { name: 'WestTow917', lat: 45.806, lon: 6.246, own: true },
      { name: 'SouthTow485', lat: 45.81, lon: 6.29, own: true }
    ];
    const app = await bootAt('https://windmark.test/launches?country=FR&model=gfs', () => {
      win!.localStorage.setItem('av.places.v1', JSON.stringify(saved));
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: win!.localStorage });
    });
    const search = () => app.querySelector<HTMLInputElement>('.launches-search')!;
    const type = async (query: string) => {
      search().value = query;
      search().dispatchEvent(new win!.Event('input') as unknown as Event);
      await flush();
    };
    const privateNames = () => expect(JSON.stringify([win!.history.state, win!.location.href])).not.toMatch(/WestTow917|SouthTow485/i);
    await type('WestTow917');
    expect(search().value).toBe('WestTow917');
    app.querySelector<HTMLAnchorElement>('.launch-card-link')!.click();
    await waitFor(() => expect(mocks.deckMount).toHaveBeenCalled());
    privateNames();
    const forward = { href: win!.location.href, state: win!.history.state };
    app.querySelector<HTMLButtonElement>('[aria-label="Remove saved place"]')!.click();
    await flush();
    win!.history.back();
    await waitFor(() => expect(search()?.value).toBe('WestTow917'));
    await type('WESTTOW917 ');
    privateNames();
    app.querySelector<HTMLButtonElement>('.launches-search-clear')!.click();
    await flush();
    await type(value);
    // Replay Forward before the directory URL debounce fires.
    win!.history.pushState(forward.state, '', forward.href);
    win!.dispatchEvent(new win!.PopStateEvent('popstate', { state: forward.state }));
    await waitFor(() => expect(app.querySelector('.launch-back')).toBeTruthy());
    privateNames();
    win!.history.back();
    await waitFor(() => expect(search()?.value).toBe(value));
    expect(document.activeElement).not.toBe(app.querySelector('.launch-card-link'));
    await new Promise(resolve => setTimeout(resolve, 320));
    expect(new URLSearchParams(win!.location.search).get('q')).toBe(value === 'Forclaz' ? value : null);
    privateNames();
  });

  it('renders /launches directory and toggles theme/units in-session when the localStorage getter throws', async () => {
    const app = await bootAt('https://windmark.test/launches', blockStorage);

    expect(app.classList.contains('launches-shell')).toBe(true);
    await waitFor(() => {
      expect(app.textContent).toContain('Col de la Forclaz');
    });

    await exerciseThemeAndUnits(app);
  });

  it('renders /launches/<slug> and toggles theme, units, and star in-session when the localStorage getter throws', async () => {
    const app = await bootAt('https://windmark.test/launches/fr-haute-savoie-col-de-la-forclaz?model=gfs', blockStorage);

    expect(app.classList.contains('launches-shell')).toBe(true);
    await waitFor(() => {
      expect(app.textContent).toContain('Col de la Forclaz');
      expect(app.querySelector('button[aria-label="Save place"]')).not.toBeNull();
    }, 4000);

    await exerciseThemeAndUnits(app);

    const starBtn = app.querySelector<HTMLButtonElement>('button[aria-label="Save place"]');
    expect(starBtn).not.toBeNull();
    expect(starBtn!.getAttribute('aria-pressed')).toBe('false');

    starBtn!.click();
    await waitFor(() => {
      const savedBtn = app.querySelector<HTMLButtonElement>('button[aria-label="Remove saved place"]');
      expect(savedBtn).not.toBeNull();
      expect(savedBtn!.getAttribute('aria-pressed')).toBe('true');
      expect(app.querySelector('.launch-sticky-bar [role=status].launch-keep')?.textContent).toContain('Places · unsaved');
    });

    app.querySelector<HTMLButtonElement>('button[aria-label="Remove saved place"]')!.click();
    await waitFor(() => {
      const unsavedBtn = app.querySelector<HTMLButtonElement>('button[aria-label="Save place"]');
      expect(unsavedBtn).not.toBeNull();
      expect(unsavedBtn!.getAttribute('aria-pressed')).toBe('false');
      expect(app.textContent).not.toContain('Places · unsaved');
    });
  });

  it('updates the linked units at launch without resetting the selected reference and span', async () => {
    const app = await bootAt('https://windmark.test/launches/fr-haute-savoie-col-de-la-forclaz?model=gfs&units=metric', blockStorage);
    await waitFor(() => expect(app.textContent).toContain('Col de la Forclaz'));
    const pick = (group: string, label: string) => [...app.querySelectorAll<HTMLButtonElement>(`[aria-label="${group}"] button`)].find(btn => btn.textContent === label)!;
    pick('Altitude reference', 'MSL').click();
    pick('Forecast span', '1d').click();
    await flush();
    pick('Units', 'mi · ft').click();
    const map = () => app.querySelector<HTMLAnchorElement>('a.launch-map-btn')!.href;
    await waitFor(() => expect(map()).toContain('units=imperial'));
    expect(map()).toContain('ref=msl');
    expect(pick('Forecast span', '1d').getAttribute('aria-pressed')).toBe('true');
  });

  it('restores stored/default theme, chart style, and units on popstate back to URLs without overrides', async () => {
    const store = new Map<string, string>([
      ['preview-theme', 'stone'],
      ['preview-windgram-theme', 'window']
    ]);
    const memoryStorage: StorageLike = {
      getItem: key => store.get(key) ?? null,
      setItem: (key, val) => { store.set(key, val); },
      removeItem: key => { store.delete(key); }
    };
    const app = await bootAt(
      'https://windmark.test/launches/fr-haute-savoie-col-de-la-forclaz?model=gfs',
      () => { Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: memoryStorage }); }
    );

    const zone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
    const defaultUnits = resolveUnits(null, memoryStorage, win!.navigator.language ?? '', zone);
    const defaultUnitLabel = defaultUnits.system === 'imperial' ? 'mi · ft' : 'km · m';
    const overrideUnits = defaultUnits.system === 'imperial' ? 'metric' : 'imperial';
    const overrideUnitLabel = overrideUnits === 'imperial' ? 'mi · ft' : 'km · m';

    await waitFor(() => {
      expect(app.textContent).toContain('Col de la Forclaz');
    });
    expect(app.getAttribute('data-chrome')).toBeNull();
    expect(app.getAttribute('data-wg-theme')).toBe('window');
    const unitBtnsInitial = [...app.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Units"] button')];
    expect(unitBtnsInitial.find(b => b.textContent === defaultUnitLabel)?.getAttribute('aria-pressed')).toBe('true');

    // Simulate pushing an entry with URL query overrides (without mutating localStorage) and navigating via popstate
    win!.history.pushState(null, '', `/launches/fr-haute-savoie-col-de-la-forclaz?model=gfs&theme=slate&wg=navy&units=${overrideUnits}`);
    win!.dispatchEvent(new win!.PopStateEvent('popstate'));

    await waitFor(() => {
      expect(app.getAttribute('data-chrome')).toBe('dark');
      expect(app.getAttribute('data-wg-theme')).toBe('navy');
    });
    const unitBtnsOverride = [...app.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Units"] button')];
    expect(unitBtnsOverride.find(b => b.textContent === overrideUnitLabel)?.getAttribute('aria-pressed')).toBe('true');

    // Simulate Back onto the default-themed URL (no theme/wg/units params)
    win!.history.replaceState(null, '', '/launches/fr-haute-savoie-col-de-la-forclaz?model=gfs');
    win!.dispatchEvent(new win!.PopStateEvent('popstate'));

    await waitFor(() => {
      expect(app.getAttribute('data-chrome')).toBeNull();
      expect(app.getAttribute('data-wg-theme')).toBe('window');
    });
    const unitBtnsRestored = [...app.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Units"] button')];
    expect(unitBtnsRestored.find(b => b.textContent === defaultUnitLabel)?.getAttribute('aria-pressed')).toBe('true');
    expect(win!.location.search).toBe('?model=gfs');
  });
});
