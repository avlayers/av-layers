import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { Window } from 'happy-dom';
import type { PinnedBuild, PointSeries } from '@av/client';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import { starHour } from '../../../../../tests/hour-fixture';
import type { Site, SiteCatalog } from '../sites/site-catalog';
import { LaunchPage, type LaunchPageProps } from './launch-page';
import type { LaunchRoute } from './launch-route';

const mocks = vi.hoisted(() => ({
  catalog: vi.fn(),
  latest: vi.fn(),
  run: vi.fn(),
  resolveAutoBuild: vi.fn(),
  seriesDispose: vi.fn(),
  seriesLoad: vi.fn(),
  deckDispose: vi.fn(),
  deckRefresh: vi.fn(),
  compareClose: vi.fn(),
  compareShow: vi.fn(),
  compareRefresh: vi.fn()
}));

vi.mock('@av/client', async importOriginal => {
  const actual = await importOriginal<typeof import('@av/client')>();
  class MockApiClient {
    catalog = mocks.catalog;
    latest = mocks.latest;
    run = mocks.run;
  }
  class MockPointSeriesController {
    current: PinnedBuild | null = null;
    frameId: string | null = null;
    open(build: PinnedBuild) { this.current = build; }
    followMapFrame(frameId: string | null) { this.frameId = frameId; }
    load(_horizon: string, frameId: string | null, callbacks: { onProgress: (series: PointSeries, total: number, loading: boolean) => void }) {
      return mocks.seriesLoad(this.current, frameId, callbacks);
    }
    dispose() { mocks.seriesDispose(); }
  }
  return {
    ...actual,
    ApiClient: MockApiClient,
    PointSeriesController: MockPointSeriesController,
    resolveAutoBuild: mocks.resolveAutoBuild
  };
});

vi.mock('@av/windgram/launch-deck', () => ({
  mountLaunchDeck: () => ({
    refresh: mocks.deckRefresh,
    dispose: mocks.deckDispose,
    stepHour: () => {},
    selectDay: () => {},
    snapToTol: () => {}
  })
}));

vi.mock('../airspace/airspace-query', () => ({
  airspaceAt: () => Promise.resolve([]),
  UNKNOWN_AIRSPACE: { unknown: true }
}));

vi.mock('../point/model-compare', () => ({
  createModelComparison: () => ({
    show: mocks.compareShow,
    refresh: mocks.compareRefresh,
    close: mocks.compareClose
  })
}));

vi.mock('../sites/site-slug', () => ({
  catalogSlugIndex: () => ({
    find: () => SITE,
    slugFor: () => 'annecy'
  })
}));

const SITE: Site = {
  name: 'Col de la Forclaz',
  country: 'France',
  region: 'Haute-Savoie',
  lat: 45.806,
  lon: 6.246,
  altitude: 1260
};

const BASE_TIME_MS = Date.parse('2026-10-30T10:00:00.000Z');

function makeBuild(buildId: string, expiresAtMs: number): PinnedBuild {
  return fixtureBuild({
    buildId,
    createdAt: new Date(BASE_TIME_MS - 3_600_000).toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString()
  });
}

function makeSeries(build: PinnedBuild): PointSeries {
  return {
    model: build.manifest.model,
    buildId: build.manifest.buildId,
    point: { lat: SITE.lat, lon: SITE.lon },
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

function makeCatalog(): SiteCatalog {
  return {
    worldLoaded: true,
    loadWorld: () => Promise.resolve(),
    loadTile: () => Promise.resolve(),
    at: () => SITE,
    launchAt: () => SITE,
    named: () => [SITE]
  } as unknown as SiteCatalog;
}

function makeRoute(overrides: Partial<LaunchRoute> = {}): LaunchRoute {
  return {
    kind: 'launch',
    slug: 'annecy',
    spot: null,
    country: null,
    query: '',
    model: 'gfs',
    run: null,
    reference: 'agl',
    validTime: null,
    span: '1d',
    theme: null,
    wgTheme: null,
    units: null,
    ...overrides
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return { promise, resolve, reject };
}

async function flushEffects(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await vi.advanceTimersByTimeAsync(100);
    await Promise.resolve();
  }
}

describe('LaunchPage build expiry', () => {
  let win: Window;
  let host: HTMLDivElement;
  let prevWindow: typeof globalThis.window;
  let prevDocument: typeof globalThis.document;
  let prevNavigator: typeof globalThis.navigator;
  let clipboardWrite: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(BASE_TIME_MS);
    vi.clearAllMocks();

    win = new Window({ url: 'https://windmark.test/launches/annecy?model=gfs' });
    prevWindow = globalThis.window;
    prevDocument = globalThis.document;
    prevNavigator = globalThis.navigator;
    clipboardWrite = vi.fn(() => Promise.resolve());
    Object.defineProperty(win.navigator, 'clipboard', {
      value: { writeText: clipboardWrite },
      configurable: true
    });
    globalThis.window = win as unknown as typeof globalThis.window;
    const doc = win.document as unknown as Document;
    globalThis.document = doc;
    Object.defineProperty(globalThis, 'navigator', { value: win.navigator, configurable: true });

    host = doc.createElement('div');
    doc.body.appendChild(host);

    mocks.catalog.mockResolvedValue([{ model: 'gfs', available: true }]);
    mocks.seriesLoad.mockImplementation((build: PinnedBuild | null, _frameId: string | null, callbacks: { onProgress: (series: PointSeries, total: number, loading: boolean) => void }) => {
      if (build) callbacks.onProgress(makeSeries(build), build.manifest.frames.length, false);
      return Promise.resolve();
    });
  });

  afterEach(() => {
    render(null, host);
    vi.useRealTimers();
    globalThis.window = prevWindow;
    globalThis.document = prevDocument;
    Object.defineProperty(globalThis, 'navigator', { value: prevNavigator, configurable: true });
    win.close();
  });

  function mountPage(props: Partial<LaunchPageProps> = {}) {
    const fullProps: LaunchPageProps = {
      route: makeRoute(),
      apiBaseUrl: 'https://api.test',
      catalog: makeCatalog(),
      savedList: [],
      saved: () => false,
      onToggleSaved: () => {},
      theme: 'stone',
      wgTheme: 'paper',
      units: 'metric',
      onThemeChange: () => {},
      onWgThemeChange: () => {},
      onUnitsChange: () => {},
      onNavigate: () => {},
      ...props
    };
    render(<LaunchPage {...fullProps} />, host);
  }

  function copyButton(): HTMLButtonElement {
    return host.querySelector<HTMLButtonElement>('button[aria-label="Copy link"], button[aria-label="Link copied"], button[aria-label="Forecast expired"]')!;
  }

  function mapLink(): HTMLAnchorElement {
    return host.querySelector<HTMLAnchorElement>('a.launch-map-btn')!;
  }

  it('expires a live build when its timer fires, suppresses summary/sharing while refreshing, and restores on fresh build', async () => {
    let clock = BASE_TIME_MS;
    const first = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000001', BASE_TIME_MS + 60_000);
    const second = makeBuild('20261030T060000Z-00000000-0000-4000-8000-000000000002', BASE_TIME_MS + 240_000);
    const reload = deferred<PinnedBuild>();
    mocks.latest.mockResolvedValueOnce(first).mockImplementationOnce(() => reload.promise);

    mountPage({ now: () => clock });
    await flushEffects();

    expect(host.querySelector('section.launch-summary')?.textContent).toContain('3½★');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(copyButton().disabled).toBe(false);
    expect(mapLink().getAttribute('href')).toContain('lat=45.8060');
    expect(mapLink().getAttribute('aria-disabled')).toBeNull();

    // Advance to expiry deadline so the expiry timer fires.
    clock = BASE_TIME_MS + 60_000;
    vi.advanceTimersByTime(60_000);
    await flushEffects();

    // While live reload is in flight: expired alert is shown, hero summary and sharing are suppressed.
    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Forecast expired');
    expect(host.querySelector('section.launch-summary')).toBeNull();
    expect(host.querySelector('aside.launch-time-dock')).toBeNull();
    expect(copyButton().disabled).toBe(true);
    copyButton().click();
    expect(clipboardWrite).not.toHaveBeenCalled();
    expect(mapLink().getAttribute('href')).toBeNull();
    expect(mapLink().getAttribute('aria-disabled')).toBe('true');
    expect(mocks.latest).toHaveBeenCalledTimes(2);

    // Complete refresh with a fresh build -> live summary and sharing return.
    reload.resolve(second);
    await flushEffects();

    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('section.launch-summary')).not.toBeNull();
    expect(copyButton().disabled).toBe(false);
    expect(mapLink().getAttribute('href')).toContain('lat=45.8060');
    expect(mapLink().getAttribute('aria-disabled')).toBeNull();
  });

  it.each(['visibilitychange', 'pageshow'] as const)('expires on %s resume after background suspension past expiresAt and refreshes live view', async eventName => {
    let clock = BASE_TIME_MS;
    const first = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000001', BASE_TIME_MS + 60_000);
    const second = makeBuild('20261030T060000Z-00000000-0000-4000-8000-000000000002', BASE_TIME_MS + 300_000);
    const reload = deferred<PinnedBuild>();
    mocks.latest.mockResolvedValueOnce(first).mockImplementationOnce(() => reload.promise);

    mountPage({ now: () => clock });
    await flushEffects();

    expect(host.querySelector('section.launch-summary')).not.toBeNull();
    expect(mocks.latest).toHaveBeenCalledTimes(1);

    // Simulate background tab suspension: wall clock advances past expiresAt without timers firing.
    clock = BASE_TIME_MS + 120_000;
    vi.setSystemTime(clock);
    expect(host.querySelector('[role="alert"]')).toBeNull();

    // Tab resumes via visibilitychange (document) or pageshow (window).
    const target = eventName === 'visibilitychange' ? win.document : win;
    target.dispatchEvent(new win.Event(eventName));
    await flushEffects();

    expect(host.querySelector('[role="alert"]')?.textContent).toContain('Forecast expired');
    expect(host.querySelector('section.launch-summary')).toBeNull();
    expect(copyButton().disabled).toBe(true);
    expect(mapLink().getAttribute('aria-disabled')).toBe('true');
    expect(mocks.latest).toHaveBeenCalledTimes(2);

    reload.resolve(second);
    await flushEffects();

    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('section.launch-summary')).not.toBeNull();
    expect(copyButton().disabled).toBe(false);
    expect(mapLink().getAttribute('href')).toContain('lat=45.8060');
  });

  it('keeps expired state with a Reload action when live refresh fails, then recovers on manual reload', async () => {
    let clock = BASE_TIME_MS;
    const first = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000001', BASE_TIME_MS + 60_000);
    const second = makeBuild('20261030T060000Z-00000000-0000-4000-8000-000000000002', BASE_TIME_MS + 300_000);
    mocks.latest
      .mockResolvedValueOnce(first)
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(second);

    mountPage({ now: () => clock });
    await flushEffects();

    clock = BASE_TIME_MS + 90_000;
    vi.setSystemTime(clock);
    win.document.dispatchEvent(new win.Event('visibilitychange'));
    await flushEffects();

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Forecast expired');
    const reloadBtn = alert?.querySelector<HTMLButtonElement>('button.launch-chip');
    expect(reloadBtn?.textContent).toBe('Reload');
    expect(host.querySelector('section.launch-summary')).toBeNull();
    expect(copyButton().disabled).toBe(true);

    reloadBtn!.click();
    await flushEffects();

    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('section.launch-summary')).not.toBeNull();
    expect(copyButton().disabled).toBe(false);
  });

  it('preserves a pinned ?run= historical view on expiry without auto-reloading until Latest is clicked', async () => {
    let clock = BASE_TIME_MS;
    const pinnedId = '20261030T000000Z-00000000-0000-4000-8000-000000000001';
    const pinned = makeBuild(pinnedId, BASE_TIME_MS + 60_000);
    const latest = makeBuild('20261030T060000Z-00000000-0000-4000-8000-000000000002', BASE_TIME_MS + 300_000);
    mocks.run.mockResolvedValueOnce(pinned);
    mocks.latest.mockResolvedValueOnce(latest);

    mountPage({ route: makeRoute({ model: 'gfs', run: pinnedId }), now: () => clock });
    await flushEffects();

    expect(mocks.run).toHaveBeenCalledWith('gfs', pinnedId, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(mocks.latest).not.toHaveBeenCalled();
    expect(host.querySelector('section.launch-summary')).not.toBeNull();

    // Simulate background suspension past expiresAt and resume.
    clock = BASE_TIME_MS + 120_000;
    vi.setSystemTime(clock);
    win.dispatchEvent(new win.Event('pageshow'));
    await flushEffects();

    // Pinned run stays expired without automatically replacing it with latest.
    expect(mocks.run).toHaveBeenCalledTimes(1);
    expect(mocks.latest).not.toHaveBeenCalled();
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Forecast expired');
    expect(host.querySelector('section.launch-summary')).toBeNull();
    expect(copyButton().disabled).toBe(true);
    expect(mapLink().getAttribute('aria-disabled')).toBe('true');

    // User can explicitly leave the pinned run via Latest.
    const latestBtn = alert?.querySelector<HTMLButtonElement>('button.launch-chip');
    expect(latestBtn?.textContent).toBe('Latest');
    latestBtn!.click();
    await flushEffects();

    expect(mocks.latest).toHaveBeenCalledTimes(1);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('section.launch-summary')).not.toBeNull();
    expect(copyButton().disabled).toBe(false);
  });
});
