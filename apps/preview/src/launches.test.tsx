import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { Window } from 'happy-dom';
import type { PinnedBuild, PointSeries } from '@av/client';
import { fixtureBuild } from '../../../tests/forecast-fixture';
import { starHour } from '../../../tests/hour-fixture';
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
  class MockApiClient {
    catalog = mocks.catalog;
    latest = mocks.latest;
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
    ApiClient: MockApiClient,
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
    expiresAt: new Date(BASE_TIME_MS + 6 * 3_600_000).toISOString()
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

type StorageScenario = {
  readonly label: string;
  readonly install: () => void;
};

function storageScenarios(): readonly StorageScenario[] {
  const throwingStorage = (name: 'SecurityError' | 'QuotaExceededError'): StorageLike => ({
    getItem: () => { throw new DOMException('blocked', name); },
    setItem: () => { throw new DOMException('blocked', name); },
    removeItem: () => { throw new DOMException('blocked', name); }
  });
  return [
    {
      label: 'localStorage getter throwing SecurityError',
      install: () => {
        Object.defineProperty(globalThis, 'localStorage', {
          configurable: true,
          get() { throw new DOMException('The operation is insecure.', 'SecurityError'); }
        });
      }
    },
    {
      label: 'localStorage undefined',
      install: () => {
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: undefined });
      }
    },
    {
      label: 'localStorage null',
      install: () => {
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: null });
      }
    },
    {
      label: 'getItem/setItem throwing SecurityError',
      install: () => {
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: throwingStorage('SecurityError') });
      }
    },
    {
      label: 'getItem/setItem throwing QuotaExceededError',
      install: () => {
        Object.defineProperty(globalThis, 'localStorage', { configurable: true, writable: true, value: throwingStorage('QuotaExceededError') });
      }
    }
  ];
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
    await vi.waitFor(() => {
      expect(app.getAttribute('data-chrome')).toBe('dark');
    });

    const chartSelect = app.querySelector<HTMLSelectElement>('select[aria-label="Chart style"]');
    expect(chartSelect).not.toBeNull();
    chartSelect!.value = 'navy';
    chartSelect!.dispatchEvent(new win!.Event('change', { bubbles: true }) as unknown as Event);
    await vi.waitFor(() => {
      expect(app.getAttribute('data-wg-theme')).toBe('navy');
    });

    const unitButtons = [...app.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Units"] button')];
    const kmBtn = unitButtons.find(btn => btn.textContent === 'km');
    const miBtn = unitButtons.find(btn => btn.textContent === 'mi');
    expect(kmBtn).toBeDefined();
    expect(miBtn).toBeDefined();
    const target = kmBtn!.getAttribute('aria-pressed') === 'true' ? miBtn! : kmBtn!;
    target.click();
    await vi.waitFor(() => {
      expect(target.getAttribute('aria-pressed')).toBe('true');
    });
  }

  for (const scenario of storageScenarios()) {
    it(`renders /launches directory and toggles theme/units in-session under ${scenario.label}`, async () => {
      const app = await bootAt('https://windmark.test/launches', scenario.install);

      expect(app.classList.contains('launches-shell')).toBe(true);
      await vi.waitFor(() => {
        expect(app.textContent).toContain('Col de la Forclaz');
      });

      await exerciseThemeAndUnits(app);
    });

    it(`renders /launches/<slug> and toggles theme, units, and star in-session under ${scenario.label}`, async () => {
      const app = await bootAt('https://windmark.test/launches/fr-haute-savoie-col-de-la-forclaz?model=gfs', scenario.install);

      expect(app.classList.contains('launches-shell')).toBe(true);
      await vi.waitFor(() => {
        expect(app.textContent).toContain('Col de la Forclaz');
        expect(app.querySelector('button[aria-label="Save place"]')).not.toBeNull();
      }, { timeout: 4000 });

      await exerciseThemeAndUnits(app);

      const starBtn = app.querySelector<HTMLButtonElement>('button[aria-label="Save place"]');
      expect(starBtn).not.toBeNull();
      expect(starBtn!.getAttribute('aria-pressed')).toBe('false');

      starBtn!.click();
      await vi.waitFor(() => {
        const savedBtn = app.querySelector<HTMLButtonElement>('button[aria-label="Remove saved place"]');
        expect(savedBtn).not.toBeNull();
        expect(savedBtn!.getAttribute('aria-pressed')).toBe('true');
      });

      app.querySelector<HTMLButtonElement>('button[aria-label="Remove saved place"]')!.click();
      await vi.waitFor(() => {
        const unsavedBtn = app.querySelector<HTMLButtonElement>('button[aria-label="Save place"]');
        expect(unsavedBtn).not.toBeNull();
        expect(unsavedBtn!.getAttribute('aria-pressed')).toBe('false');
      });
    });
  }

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
    const defaultUnitLabel = defaultUnits === 'imperial' ? 'mi' : 'km';
    const overrideUnits = defaultUnits === 'imperial' ? 'metric' : 'imperial';
    const overrideUnitLabel = overrideUnits === 'imperial' ? 'mi' : 'km';

    await vi.waitFor(() => {
      expect(app.textContent).toContain('Col de la Forclaz');
    });
    expect(app.getAttribute('data-chrome')).toBeNull();
    expect(app.getAttribute('data-wg-theme')).toBe('window');
    const unitBtnsInitial = [...app.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Units"] button')];
    expect(unitBtnsInitial.find(b => b.textContent === defaultUnitLabel)?.getAttribute('aria-pressed')).toBe('true');

    // Simulate pushing an entry with URL query overrides (without mutating localStorage) and navigating via popstate
    win!.history.pushState(null, '', `/launches/fr-haute-savoie-col-de-la-forclaz?model=gfs&theme=slate&wg=navy&units=${overrideUnits}`);
    win!.dispatchEvent(new win!.PopStateEvent('popstate'));

    await vi.waitFor(() => {
      expect(app.getAttribute('data-chrome')).toBe('dark');
      expect(app.getAttribute('data-wg-theme')).toBe('navy');
    });
    const unitBtnsOverride = [...app.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Units"] button')];
    expect(unitBtnsOverride.find(b => b.textContent === overrideUnitLabel)?.getAttribute('aria-pressed')).toBe('true');

    // Simulate Back onto the default-themed URL (no theme/wg/units params)
    win!.history.replaceState(null, '', '/launches/fr-haute-savoie-col-de-la-forclaz?model=gfs');
    win!.dispatchEvent(new win!.PopStateEvent('popstate'));

    await vi.waitFor(() => {
      expect(app.getAttribute('data-chrome')).toBeNull();
      expect(app.getAttribute('data-wg-theme')).toBe('window');
    });
    const unitBtnsRestored = [...app.querySelectorAll<HTMLButtonElement>('[role="group"][aria-label="Units"] button')];
    expect(unitBtnsRestored.find(b => b.textContent === defaultUnitLabel)?.getAttribute('aria-pressed')).toBe('true');
    expect(win!.location.search).toBe('?model=gfs');
  });
});
