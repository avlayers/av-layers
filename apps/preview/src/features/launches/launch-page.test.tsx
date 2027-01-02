import 'fake-indexeddb/auto';
import { createLaunchPacks } from '@av/packs/session';
import { signal } from '@preact/signals';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render } from 'preact';
import { Window } from 'happy-dom';
import { ExpiredBuildError, pointCardValues, type PinnedBuild, type PointFrame, type PointSeries, type StarFactor } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import { thermalVelocityForNetClimb } from '@av/contracts/units';
import { STAR_CHECK_BOUNDARY_INCOMPLETE, STAR_FLAG_STORM } from '@av/soaring';
import type { ChartAirspace } from '@av/windgram/airspace';
import { fixtureBuild, mockDiscovery } from '~tests/forecast-fixture';
import { deferred } from '~tests/client-fetch';
import { cacheStorage } from '~tests/pack-download-fixture';
import { starHour } from '~tests/hour-fixture';
import { createStartup } from '../../app/startup';
import { createPreviewStore } from '../../stores/app-store';
import { bandSwatches, starSwatch } from '../../layers/bands';
import { PointCard } from '../point/point-card';
import { cardCommands } from '../../../test/point-card';
import { assessedHourPresentation } from '../point/point-widgets';
import type { Site } from '../sites/site-catalog';
import { LaunchCatalog } from '../sites/launch-catalog';
import { slugFile, type SlugRow } from '../sites/site-slug';
import { siteTileAt } from '@av/client/sites';
import { savedLaunch as readSaved } from '../packs/launch-offline';
import { LaunchDirectory } from './launch-directory';
import { LaunchPage, type LaunchPageProps } from './launch-page';
import { parseLaunchRoute, type LaunchRoute } from './launch-route';
import { searchSites } from '../sites/site-search';

const mocks = vi.hoisted(() => ({
  catalog: vi.fn(),
  hasPacks: vi.fn(() => false),
  launchPacks: vi.fn(),
  savedLaunch: vi.fn<(slug: string) => Promise<Site | null>>(),
  deviceWithdrawals: vi.fn(),
  latest: vi.fn(),
  run: vi.fn(),
  sample: vi.fn(),
  pointSeries: vi.fn(),
  resolveAutoBuild: vi.fn(),
  seriesDispose: vi.fn(),
  seriesLoad: vi.fn(),
  deckMount: vi.fn(),
  deckStep: vi.fn(),
  deckDispose: vi.fn(),
  deckRefresh: vi.fn(),
  comparison: vi.fn(),
  compareClose: vi.fn(),
  compareShow: vi.fn(),
  compareRefresh: vi.fn(),
  airspaceAt: vi.fn<(lat: number, lon: number) => Promise<ChartAirspace[]>>(async () => []),
  resetAirspacePresence: vi.fn(),
  useRealSlugIndex: false,
  airspaceTag: '',
  downloadFails: false,
  setOnline: (_: boolean) => {}
}));

vi.mock('../packs/pack-flag', () => ({ hasPacks: mocks.hasPacks, packsSupported: () => true, deviceWithdrawals: mocks.deviceWithdrawals }));
vi.mock('../packs/browser-packs', () => ({ launchPacks: mocks.launchPacks }));
vi.mock('../packs/launch-offline', async original => {
  const actual = await original<typeof import('../packs/launch-offline')>();
  return {
    ...actual,
    savedLaunch: mocks.savedLaunch,
    // Reading the component is where the page's load fails, as a lost chunk would.
    get LaunchDownload() {
      if (mocks.downloadFails) throw new TypeError('Failed to fetch dynamically imported module');
      return actual.LaunchDownload;
    }
  };
});
vi.mock('../../platform/network', async original => {
  const { signal: make } = await import('@preact/signals');
  const online = make(true);
  mocks.setOnline = value => { online.value = value; };
  return { ...await original<typeof import('../../platform/network')>(), online };
});

vi.mock('@av/client', async importOriginal => {
  const actual = await importOriginal<typeof import('@av/client')>();
  class MockForecastClient {
    constructor() { Object.assign(this, mockDiscovery(mocks.catalog, mocks.latest)); }
    run = mocks.run;
    sample = mocks.sample;
    pointSeries = mocks.pointSeries;
  }
  class MockPointSeriesController {
    readonly api: { pointSeries: (build: PinnedBuild, point: { lat: number; lon: number }) => unknown };
    current: { build: PinnedBuild; point: { lat: number; lon: number } } | null = null;
    frameId: string | null = null;
    constructor(api: { pointSeries: (build: PinnedBuild, point: { lat: number; lon: number }) => unknown }) { this.api = api; }
    open(build: PinnedBuild, point: { lat: number; lon: number }) {
      this.current = { build, point };
      this.api.pointSeries(build, point);
    }
    followMapFrame(frameId: string | null) { this.frameId = frameId; }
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
  mountLaunchDeck: (
    hosts: unknown,
    data: { frames: PointSeries['frames']; siteTerrain: number | null },
    build: PinnedBuild,
    opts: unknown
  ) => {
    mocks.deckMount(hosts, data, build, opts);
    return {
      refresh: (nextData: { frames: PointSeries['frames']; siteTerrain: number | null }, nextOpts: unknown) =>
        mocks.deckRefresh(nextData, nextOpts),
      dispose: mocks.deckDispose,
      stepHour: mocks.deckStep,
      selectDay: () => {},
    };
  }
}));

vi.mock('../airspace/airspace-query', () => ({
  airspaceAt: (lat: number, lon: number) => mocks.airspaceAt(lat, lon),
  UNKNOWN_AIRSPACE: { tag: '?', kind: 'ctl', cls: '', floor: null, ceiling: null, unknown: true }
}));

vi.mock('../airspace/airspace-tiles', () => ({
  resetAirspacePresence: () => mocks.resetAirspacePresence()
}));

vi.mock('../airspace/airspace-release', () => ({
  get AIRSPACE_TAG() {
    return mocks.airspaceTag;
  },
  AIRSPACE_MIN_ZOOM: 7
}));

vi.mock('../point/model-compare', () => ({
  createModelComparison: ({ api }: { api: unknown }) => {
    mocks.comparison(api);
    return { show: mocks.compareShow, refresh: mocks.compareRefresh, close: mocks.compareClose };
  }
}));

vi.mock('../sites/site-slug', async importOriginal => {
  const actual = await importOriginal<typeof import('../sites/site-slug')>();
  return {
    ...actual,
    catalogSlugIndex: (catalog: LaunchCatalog) => (
      mocks.useRealSlugIndex
        ? actual.catalogSlugIndex(catalog)
        : {
          find: () => SITE,
          slugFor: () => 'annecy'
        }
    )
  };
});

const SITE: Site = {
  name: 'Col de la Forclaz',
  country: 'France',
  region: 'Haute-Savoie',
  lat: 45.806,
  lon: 6.246,
  altitude: 1260
};

const BASE_TIME_MS = Date.parse('2026-10-30T10:00:00.000Z');

function makeBuild(buildId = '20261030T000000Z-00000000-0000-4000-8000-000000000001', expiresAtMs = BASE_TIME_MS + 300_000, model: ModelId = 'gfs'): PinnedBuild {
  return fixtureBuild({
    model,
    buildId,
    createdAt: new Date(BASE_TIME_MS - 3_600_000).toISOString(),
    expiresAt: new Date(expiresAtMs).toISOString()
  });
}

function makeSeries(
  build: PinnedBuild,
  metrics: { stars?: number; liftAglM?: number; liftMslM?: number; climbMps?: number; windMps?: number; gustMps?: number } = {}
): PointSeries {
  const {
    stars = 3.5,
    liftAglM = 1500,
    liftMslM = 2700,
    climbMps = 2.1,
    windMps = 3.5,
    gustMps = 5.0
  } = metrics;
  return {
    model: build.manifest.model,
    buildId: build.manifest.buildId,
    point: { lat: SITE.lat, lon: SITE.lon },
    siteTerrain: 1200,
    frames: build.manifest.frames.map(frame => ({
      ...starHour(stars, 'climb', 0, {
        'usable-lift-agl': liftAglM,
        'usable-lift-msl': liftMslM,
        'thermal-velocity': climbMps,
        'wind-speed-10m': windMps,
        'wind-gust-10m': gustMps
      }),
      id: frame.id,
      validTime: frame.validTime,
      intervalStart: frame.intervalStart,
      intervalEnd: frame.intervalEnd
    }))
  } as unknown as PointSeries;
}

function makeCatalog(): LaunchCatalog {
  let loaded = false;
  return {
    worldLoaded: true,
    resolveSlug: async () => SITE,
    loadWorld: () => Promise.resolve(),
    loadTile: () => { loaded = true; return Promise.resolve([SITE]); },
    hasLoadedTile: () => loaded,
    hasDirections: () => loaded,
    at: () => SITE,
    launchAt: () => SITE,
    named: () => [SITE]
  } as unknown as LaunchCatalog;
}

function makeRoute(overrides: Partial<LaunchRoute> = {}): LaunchRoute {
  return {
    kind: 'launch',
    slug: 'annecy',
    spot: null,
    country: null,
    region: null,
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

async function flushEffects(turns = 4): Promise<void> {
  for (let i = 0; i < turns; i++) {
    await vi.advanceTimersByTimeAsync(100);
    await Promise.resolve();
  }
}

let win: Window;
let host: HTMLDivElement;
const clipboardWrite = vi.fn(async (_url: string) => {});

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(BASE_TIME_MS);
  vi.resetAllMocks();
  mocks.airspaceTag = '';
  mocks.useRealSlugIndex = false;
  mocks.catalog.mockResolvedValue([{ model: 'gfs', available: true }]);
  mocks.seriesLoad.mockImplementation(async (build: PinnedBuild | null, _, { onProgress }) => {
    if (build) onProgress(makeSeries(build), build.manifest.frames.length, false);
  });

  win = new Window({ url: 'https://windmark.test/launches/annecy?model=gfs' });
  win.setTimeout = globalThis.setTimeout.bind(globalThis) as typeof win.setTimeout;
  win.clearTimeout = globalThis.clearTimeout.bind(globalThis) as typeof win.clearTimeout;
  Object.defineProperty(win.navigator, 'clipboard', { value: { writeText: clipboardWrite }, configurable: true });
  vi.stubGlobal('window', win);
  vi.stubGlobal('navigator', win.navigator);
  vi.stubGlobal('document', win.document);
  host = document.createElement('div');
  document.body.appendChild(host);
});

afterEach(async () => {
  render(null, host);
  // Runs Preact's queued effects on the fake clock: a queue left waiting blocks every later test's effects.
  await vi.advanceTimersByTimeAsync(100);
  win.close();
  vi.useRealTimers();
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

describe('launch parent while reading the day strip', () => {
  const raw = { 'wind-gust-10m': 3, 'precip-rate': 0, 'cape-jkg': 100, 'storm-level': 0 };
  const clear = starHour(2, 'climb', 0, raw);
  const gust = starHour('hazard', 'gusts', 0, { ...raw, 'wind-gust-10m': 12 });
  const edge = () => !!host.querySelector('.launch-summary .point-edge');
  const badge = () => host.querySelector('.parent-check')?.getAttribute('aria-label');

  async function openStrip() {
    const child = makeBuild(undefined, undefined, 'wrf-nz-alps-1p5km');
    const icon = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000002', undefined, 'icon');
    const site = { ...SITE, lat: -44.6202, lon: 169.218 };
    for (const build of [child, icon]) for (const frame of build.manifest.frames) {
      frame.validTime = new Date(Date.parse(frame.validTime) + 12 * 3_600_000).toISOString();
    }
    Object.assign(child.manifest.source, { forcingModel: 'icon', forcingCycle: icon.manifest.cycle });
    mocks.catalog.mockResolvedValue([child, icon].map(b => ({ model: b.manifest.model, available: true })));
    mocks.latest.mockImplementation(async model => model === 'icon' ? icon : child);
    mocks.seriesLoad.mockImplementation(async (_, __, { onProgress }) => {
      const frames = child.manifest.frames.map(frame => ({ ...starHour(2, 'climb', 0, raw, STAR_CHECK_BOUNDARY_INCOMPLETE), ...frame }));
      onProgress({ ...makeSeries(child), frames }, frames.length, false);
    });
    mocks.sample.mockImplementation(async (_, { frames: [id] }) => ({ frames: [{ ...clear, id }] }));
    mountPage({ catalog: Object.assign(makeCatalog(), { resolveSlug: async () => site, launchAt: () => site }), route: makeRoute({ model: child.manifest.model, validTime: child.manifest.frames[1]!.validTime }) });
    await flushEffects();
    await vi.dynamicImportSettled();
    await flushEffects();
    expect(mocks.sample).toHaveBeenCalledWith(icon, expect.objectContaining({ frames: ['f006'] }));
    expect(edge()).toBe(false);
    mocks.sample.mockClear();
    const strip = host.querySelector<HTMLElement>('.point-day')!;
    strip.getBoundingClientRect = () => new win.DOMRect(0, 0, 160, 20) as DOMRect;
    const pointer = async (type: string, lead = 15, pointerId = 7) => {
      // f006 is 07:00 NZDT. The first cell is 06:00.
      strip.dispatchEvent(new win.PointerEvent(type, { pointerId, clientX: (lead + 1 - 6) * 10 + 5, bubbles: true }) as unknown as PointerEvent);
      await vi.advanceTimersByTimeAsync(35);
    };
    return { pointer, strip, icon };
  }

  it.each(['pointerup', 'pointercancel', 'lostpointercapture'])('reads only the final hour on %s, including a cached repeat', async end => {
    const { pointer, strip, icon } = await openStrip();
    const slow = deferred<{ frames: typeof gust[] }>();
    mocks.sample.mockReturnValueOnce(slow.promise);
    await pointer('pointerdown', 9);
    expect(edge()).toBe(true);
    await pointer('pointermove', 12);
    await pointer('pointermove', 15);
    expect(strip.getAttribute('aria-valuetext')).toBe('16:00');
    expect(mocks.sample).not.toHaveBeenCalled();
    await pointer(end);
    await vi.advanceTimersByTimeAsync(70);
    expect(mocks.sample).toHaveBeenCalledExactlyOnceWith(icon, expect.objectContaining({ frames: ['f015'] }));
    expect(edge()).toBe(true);
    slow.resolve({ frames: [{ ...gust, id: 'f015' }] });
    await flushEffects();
    expect(badge()).toContain('ICON');
    expect(edge()).toBe(true);
    const warning = badge();
    await pointer('pointerdown', 6);
    await vi.advanceTimersByTimeAsync(80);
    expect(edge()).toBe(false);
    expect(badge()).toBeUndefined();
    await pointer('pointermove', 15);
    await vi.advanceTimersByTimeAsync(80);
    expect(badge()).toBe(warning);
    await pointer('pointerup');
    await flushEffects();
    expect(mocks.sample).toHaveBeenCalledOnce();
  });

  it('ignores a second pointer and checks a keyboard step or tap immediately', async () => {
    const { pointer, strip, icon } = await openStrip();
    await pointer('pointerdown', 9);
    await pointer('pointerdown', 15, 8);
    await pointer('pointerup', 15, 8);
    expect(strip.getAttribute('aria-valuetext')).toBe('10:00');
    expect(mocks.sample).not.toHaveBeenCalled();
    strip.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }) as unknown as KeyboardEvent);
    await vi.advanceTimersByTimeAsync(120);
    expect(mocks.sample).toHaveBeenCalledExactlyOnceWith(icon, expect.objectContaining({ frames: ['f012'] }));
    await pointer('pointerup', 9);
    await pointer('pointerdown', 15);
    await pointer('pointerup', 15);
    await vi.advanceTimersByTimeAsync(70);
    expect(mocks.sample).toHaveBeenLastCalledWith(icon, expect.objectContaining({ frames: ['f015'] }));
    expect(mocks.sample).toHaveBeenCalledTimes(2);
  });

  it('does not restart a slow check when releasing on the held hour', async () => {
    const { pointer } = await openStrip();
    const slow = deferred<{ frames: typeof clear[] }>();
    mocks.sample.mockReturnValueOnce(slow.promise);
    await pointer('pointerdown', 9);
    await flushEffects();
    expect(mocks.sample).toHaveBeenCalledOnce();
    await pointer('pointerup', 9);
    await flushEffects();
    expect(mocks.sample).toHaveBeenCalledOnce();
    expect(mocks.sample.mock.calls[0]![1].signal.aborted).toBe(false);
    slow.resolve({ frames: [{ ...clear, id: 'f009' }] });
    await flushEffects();
    expect(edge()).toBe(false);
  });

  it('keeps the warning after a held hour returns late and compares an unknown hour on the keyboard', async () => {
    const { pointer, strip } = await openStrip();
    const slow = deferred<{ frames: typeof clear[] }>();
    mocks.sample.mockReturnValueOnce(slow.promise).mockResolvedValueOnce({ frames: [{ ...gust, id: 'f012' }] }).mockResolvedValueOnce({ frames: [] });
    await pointer('pointerdown', 9);
    await flushEffects();
    expect(mocks.sample).toHaveBeenCalledOnce();
    const { signal } = mocks.sample.mock.calls[0]![1];
    await pointer('pointermove', 12);
    await pointer('pointerup', 12);
    await flushEffects();
    expect(signal.aborted).toBe(true);
    const warning = badge();
    expect(warning).toContain('ICON');
    slow.resolve({ frames: [{ ...clear, id: 'f009' }] });
    await flushEffects();
    expect(badge()).toBe(warning);
    expect(edge()).toBe(true);
    strip.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }) as unknown as KeyboardEvent);
    await vi.advanceTimersByTimeAsync(120);
    expect(mocks.sample).toHaveBeenCalledTimes(3);
    expect(host.querySelector('.parent-check')?.textContent).toContain('?');
    expect(edge()).toBe(true);
  });
});

function copyButton(): HTMLButtonElement {
  return host.querySelector<HTMLButtonElement>('button[aria-label="Copy link"], button[aria-label="Link copied"], button[aria-label="Forecast expired"]')!;
}

function mapLink(): HTMLAnchorElement {
  return host.querySelector<HTMLAnchorElement>('a.launch-map-btn')!;
}

describe('LaunchPage build expiry', () => {
  it.each([
    { ground: 900, crest: 11, lee: true },
    { ground: 500, crest: 11, lee: false },
    { ground: 900, crest: null, lee: false }
  ])('checks lee over $ground m ground with $crest m/s crest wind and keeps the surface speed', async ({ ground, crest, lee }) => {
    const build = makeBuild(run00, BASE_TIME_MS + 60_000);
    const site = { ...SITE, wind: 2, altitude: ground };
    mocks.latest.mockResolvedValue(build);
    mocks.seriesLoad.mockImplementation(async (_build, _id, { onProgress }) => {
      const frames = build.manifest.frames.map(f => ({
        ...starHour(3, 'climb', 0, { 'wind-10m-u': 0, 'wind-10m-v': -3 }), ...f,
        profile: { status: 'valid', modelTerrainM: 500, surfacePressureHpa: 950, levels: [
          { pressureHpa: 880, heightM: 1250, temperatureC: 10, dewPointC: 2, uWindMps: 0, vWindMps: crest === null ? 11 : -5, omegaPaS: null },
          { pressureHpa: 830, heightM: 1650, temperatureC: 6, dewPointC: 2, uWindMps: 0, vWindMps: crest, omegaPaS: null }
        ] }
      }));
      onProgress({ frames, layers: [], siteTerrain: { status: 'valid', elevationM: ground } }, frames.length, false);
    });
    mountPage({ catalog: Object.assign(makeCatalog(), { resolveSlug: async () => site, launchAt: () => site }) });
    await flushEffects();
    const rose = host.querySelector('.launch-summary .point-rose')!;
    expect(rose.hasAttribute('data-lee')).toBe(lee);
    expect(rose.querySelector('.rose-num')?.textContent).toBe('11');
  });

  it('honors the single-character preference for launch span while retaining hour keys', async () => {
    vi.stubGlobal('localStorage', win.localStorage);
    win.localStorage.setItem('preview-single-keys', '0');
    mocks.latest.mockResolvedValueOnce(makeBuild(run00, BASE_TIME_MS + 60_000));
    mountPage({ route: makeRoute({ span: '1d' }) });
    await flushEffects(8);
    const press = (key: string) => win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key }));
    const one = host.querySelector<HTMLButtonElement>('.launch-seg-btn[aria-pressed="true"]')!;
    expect(host.querySelector('[aria-keyshortcuts="3"]')).toBeNull();
    press('3');
    press('ArrowRight');
    await flushEffects();
    expect(one.getAttribute('aria-pressed')).toBe('true');
    expect(mocks.deckStep).toHaveBeenCalledWith(1);
    win.localStorage.setItem('preview-single-keys', '1');
    press('3');
    await flushEffects();
    expect(host.querySelector('[aria-keyshortcuts="3"]')?.getAttribute('aria-pressed')).toBe('true');
  });

  it('switches altitude on the page and its map link without reloading the forecast', async () => {
    mocks.latest.mockResolvedValueOnce(makeBuild(run00, BASE_TIME_MS + 60_000));
    mountPage({ route: makeRoute({ reference: 'msl' }) });
    await flushEffects(8);
    const [agl, msl] = host.querySelectorAll<HTMLButtonElement>('[aria-label="Altitude reference"] button');
    expect(msl!.getAttribute('aria-pressed')).toBe('true');
    expect(new URL(win.location.href).searchParams.get('ref')).toBe('msl');
    agl!.click();
    await flushEffects(8);
    expect(agl!.getAttribute('aria-pressed')).toBe('true');
    expect(msl!.getAttribute('aria-pressed')).toBe('false');
    expect(new URL(win.location.href).searchParams.has('ref')).toBe(false);
    expect(new URL(mapLink().href).searchParams.get('ref')).toBe('agl');
    expect(mocks.latest).toHaveBeenCalledOnce();
    expect(mocks.seriesLoad).toHaveBeenCalledOnce();
  });

  it('shares one height switch with the charts', async () => {
    mocks.latest.mockResolvedValueOnce(makeBuild(run00, BASE_TIME_MS + 60_000));
    mountPage({ route: makeRoute({ reference: 'msl' }) });
    await flushEffects(8);
    const [agl, msl] = host.querySelectorAll<HTMLButtonElement>('[aria-label="Altitude reference"] button');
    const above = () => (mocks.deckRefresh.mock.lastCall?.[1] ?? mocks.deckMount.mock.lastCall![3]).above;
    expect(above()).toBe(false);
    agl!.click();
    await flushEffects();
    expect(above()).toBe(true);
    // A tap on the chart's scale sets the page's switch.
    mocks.deckMount.mock.lastCall![3].onAboveChange(false);
    await flushEffects();
    expect(msl!.getAttribute('aria-pressed')).toBe('true');
    expect(above()).toBe(false);
    expect(new URL(win.location.href).searchParams.get('ref')).toBe('msl');
  });

  it('shares the active catalog with comparison across cancellation and resume', async () => {
    const first = deferred<{ model: string; available: boolean }[]>();
    const models = [{ model: 'gfs', available: true }];
    mocks.catalog.mockReturnValueOnce(first.promise);
    mocks.latest.mockResolvedValueOnce(makeBuild(run00, BASE_TIME_MS + 600_000));
    mountPage();
    await flushEffects();
    const [api] = mocks.comparison.mock.lastCall!;
    const controller = new AbortController();
    void api.catalog({ signal: controller.signal });
    controller.abort();
    expect(mocks.catalog.mock.calls[0]![0].signal.aborted).toBe(false);
    first.resolve(models);
    await flushEffects();
    expect(await api.catalog()).toBe(models);
    expect(mocks.catalog).toHaveBeenCalledOnce();
    const next = [{ model: 'icon', available: true }];
    mocks.catalog.mockResolvedValueOnce(next);
    win.dispatchEvent(new win.Event('pageshow'));
    await flushEffects();
    expect(await api.catalog()).toBe(next);
    expect(mocks.catalog).toHaveBeenCalledTimes(2);
  });

  it('shares a fresh comparison read after a failed poll', async () => {
    mocks.catalog.mockRejectedValueOnce(new TypeError('offline'));
    mocks.latest.mockResolvedValueOnce(makeBuild(run00, BASE_TIME_MS + 600_000));
    mountPage();
    await flushEffects();
    const [api] = mocks.comparison.mock.lastCall!;
    const retry = api.catalog();
    expect(api.catalog()).toBe(retry);
    await retry;
    expect(mocks.catalog).toHaveBeenCalledTimes(2);
  });

  it('keeps the time bar outside the focusable chart scroller', async () => {
    mocks.latest.mockResolvedValueOnce(makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000001', BASE_TIME_MS + 60_000));
    mountPage({ now: () => BASE_TIME_MS });
    await flushEffects();
    const charts = host.querySelector<HTMLElement>('.launch-forecast > main')!;
    expect(charts.tabIndex).toBe(0);
    expect(charts.nextElementSibling?.classList.contains('launch-time-dock')).toBe(true);
    expect(charts.querySelectorAll('.launch-wg-panel, .launch-mg-panel, .launch-snd-panel, .launch-models-panel')).toHaveLength(4);
  });

  it('compares the models once their panel nears the screen (#2092)', async () => {
    const seen: IntersectionObserverCallback[] = [];
    vi.stubGlobal('IntersectionObserver', class {
      constructor(callback: IntersectionObserverCallback) { seen.push(callback); }
      observe() {}
      disconnect() {}
    });
    mocks.latest.mockResolvedValueOnce(makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000001', BASE_TIME_MS + 60_000));
    mountPage({ now: () => BASE_TIME_MS });
    await flushEffects();
    mocks.deckMount.mock.calls[0]![3].onVisibleDaysChange(['2026-10-30']);
    await flushEffects();
    expect(mocks.compareShow).not.toHaveBeenCalled();
    seen.at(-1)!([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    await flushEffects();
    expect(mocks.compareShow).toHaveBeenCalledOnce();
  });

  it.each([false, true])('loads the hill after the forecast, at idle, unless Save-Data (%s) (#2291)', async saveData => {
    vi.stubGlobal('navigator', Object.assign(Object.create(win.navigator), { connection: { saveData } }));
    mocks.latest.mockResolvedValueOnce(makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000001', BASE_TIME_MS + 60_000));
    mountPage({ now: () => BASE_TIME_MS });
    await flushEffects(8);
    expect(mocks.deckMount).toHaveBeenCalledOnce();
    expect(mocks.deckMount.mock.lastCall![3].groundAlong).toBeUndefined();
    expect(typeof mocks.deckRefresh.mock.lastCall?.[1].groundAlong).toBe(saveData ? 'undefined' : 'function');
  });

  it('holds the hill back while the forecast is still loading (#2291)', async () => {
    let finish = () => {};
    mocks.seriesLoad.mockImplementation(async (build: PinnedBuild | null, _, { onProgress }) => {
      if (!build) return;
      onProgress(makeSeries(build), build.manifest.frames.length, true);
      finish = () => onProgress(makeSeries(build), build.manifest.frames.length, false);
    });
    mocks.latest.mockResolvedValueOnce(makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000001', BASE_TIME_MS + 60_000));
    mountPage({ now: () => BASE_TIME_MS });
    await flushEffects(8);
    const given = () => [...mocks.deckMount.mock.calls.map(call => call[3]), ...mocks.deckRefresh.mock.calls.map(call => call[1])].some(opts => opts.groundAlong);
    expect(mocks.deckMount).toHaveBeenCalledOnce();
    expect(given()).toBe(false);
    finish();
    await flushEffects(8);
    expect(given()).toBe(true);
  });

  it('saves a scroll before navigation, even without scrollend', async () => {
    mocks.latest.mockResolvedValueOnce(makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000001', BASE_TIME_MS + 60_000));
    const onNavigate = vi.fn(() => window.history.state?.launchScroll);
    mountPage({ now: () => BASE_TIME_MS, onNavigate });
    await flushEffects();
    mocks.deckMount.mock.calls[0]![3].onVisibleDaysChange(['2026-10-30']);
    await flushEffects();
    const main = host.querySelector('main')!;
    main.scrollTop = 450;
    main.dispatchEvent(new win.Event('scroll') as unknown as Event);
    await flushEffects();
    expect(window.history.state?.launchScroll).toBe(450);
    main.scrollTop = 800;
    host.querySelector<HTMLElement>('.launch-back')!.click();
    expect(onNavigate).toHaveReturnedWith(800);
  });

  it('restores the last row as models arrive', async () => {
    let resize!: () => void;
    const disconnect = vi.fn();
    vi.stubGlobal('ResizeObserver', class {
      constructor(callback: () => void) { resize = callback; }
      observe() {}
      disconnect = disconnect;
    });
    win.history.replaceState({ launchScroll: 850 }, '');
    mocks.latest.mockResolvedValueOnce(makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000001', BASE_TIME_MS + 60_000));
    mountPage({ now: () => BASE_TIME_MS });
    await flushEffects();
    const main = host.querySelector('main')!;
    let height = 600, top = 0;
    Object.defineProperty(main, 'scrollTop', { get: () => top, set: (value: number) => { top = Math.min(height, value); } });
    mocks.deckMount.mock.calls[0]![3].onVisibleDaysChange(['2026-10-30']);
    await flushEffects();
    expect(top).toBe(600);
    height = 900;
    resize();
    expect(top).toBe(850);
    expect(disconnect).toHaveBeenCalled();
  });

  const run00 = '20261030T000000Z-00000000-0000-4000-8000-000000000001';
  const run06 = '20261030T060000Z-00000000-0000-4000-8000-000000000002';

  it.each(['outside', 'fine', 'native', 'offline', 'catalog error', 'publication error', 'latest error'] as const)('distinguishes %s coverage during Auto discovery', async result => {
    const { resolveAutoBuild } = await vi.importActual<typeof import('@av/client')>('@av/client');
    mocks.resolveAutoBuild.mockImplementation(resolveAutoBuild);
    const site = { name: 'Baimachang', lat: 25.9018, lon: 99.9092 };
    const build = fixtureBuild({ layers: ['usable-lift-agl', 'usable-lift-msl', 'star-rating'] });
    const validTime = build.manifest.frames[3]!.validTime;
    const layer = (id: string) => (id === 'star-rating' ? 'native' : 'fine') === result
      ? { value: 2, status: 'valid' } : { value: null, status: 'outside-domain' };
    if (result === 'offline') Object.defineProperty(win.navigator, 'onLine', { value: false });
    if (result === 'catalog error') mocks.catalog.mockRejectedValue(new TypeError('offline'));
    if (result === 'publication error') mocks.catalog.mockResolvedValue([{ model: 'gfs', available: false, error: 'publication-unavailable' }]);
    if (result === 'latest error') mocks.latest.mockRejectedValue(new Error('HTTP 503'));
    else mocks.latest.mockResolvedValue(build);
    mocks.sample.mockImplementation(async (_build, { layers: [id] }) => ({ frames: [{ layers: { [id]: layer(id) } }] }));
    mocks.seriesLoad.mockImplementation(async (_build, _id, { onProgress }) => {
      const frames = build.manifest.frames;
      onProgress({ frames: [{ ...frames[0], layers: { 'star-rating': { status: 'outside-domain' } } }] }, frames.length, true);
      const layers = { 'star-rating': layer('star-rating'), 'usable-lift-agl': layer('usable-lift-agl') };
      onProgress({ frames: frames.map(frame => ({ ...frame, layers })) }, frames.length, false);
    });
    mountPage({
      route: makeRoute({ slug: '@25.9018,99.9092', spot: site, model: 'auto', validTime }),
      catalog: Object.assign(makeCatalog(), { at: () => site })
    });
    await flushEffects(8);
    expect(mocks.catalog).toHaveBeenCalledOnce();
    if (result === 'offline' || result.endsWith('error')) {
      expect(host.querySelector('[role="alert"]')?.textContent).toContain('Forecast unavailable');
      expect(host.querySelector('[role="alert"] button')?.textContent).toBe('Retry');
    } else if (result === 'outside') {
      expect(mocks.sample).toHaveBeenCalledWith(build, expect.objectContaining({ lat: site.lat, lon: site.lon }));
      expect(mocks.latest).toHaveBeenCalledOnce();
      expect(host.textContent).toContain('No forecast available');
      expect(host.textContent).not.toContain('Retry');
      const select = host.querySelector<HTMLSelectElement>('select[aria-label="Forecast model"]')!;
      select.value = 'gfs';
      select.dispatchEvent(new win.Event('change', { bubbles: true }) as unknown as Event);
      await flushEffects();
      expect(mocks.seriesLoad).toHaveBeenCalledOnce();
      expect(host.textContent).toContain('No forecast available');
      expect(host.textContent).not.toContain('Retry');
      expect(host.querySelector('.launch-summary, .launch-chart-host:not([hidden]), .launch-time-dock')).toBeNull();
      expect(mocks.deckMount).not.toHaveBeenCalled();
    } else {
      expect(host.textContent).not.toContain('No forecast available');
      expect(mocks.deckMount).toHaveBeenCalledOnce();
      expect(host.querySelector('.launch-time-dock')).not.toBeNull();
    }
  });

  it.each(['visibilitychange', 'pagehide'])('keeps discovery alive on %s during Auto', async event => {
    const { resolveAutoBuild } = await vi.importActual<typeof import('@av/client')>('@av/client');
    mocks.resolveAutoBuild.mockImplementation(resolveAutoBuild);
    const pending = deferred<{ model: string; available: boolean }[]>();
    mocks.catalog.mockImplementationOnce(({ signal }) => {
      signal.addEventListener('abort', () => pending.reject(signal.reason));
      return pending.promise;
    });
    mountPage({ route: makeRoute({ model: 'auto' }) });
    await flushEffects();
    Object.defineProperty(win.document, 'hidden', { configurable: true, value: true });
    (event === 'pagehide' ? win : win.document).dispatchEvent(new win.Event(event));
    Object.defineProperty(win.document, 'hidden', { configurable: true, value: false });
    win.dispatchEvent(new win.Event('pageshow'));
    expect(mocks.catalog).toHaveBeenCalledOnce();
    expect(mocks.catalog.mock.calls[0]![0].signal.aborted).toBe(false);
    pending.resolve([{ model: 'gfs', available: false }]);
    await flushEffects();
    expect(mocks.latest).not.toHaveBeenCalled();
  });

  it('refreshes comparison only when a new withdrawal arrives', async () => {
    mocks.latest.mockResolvedValueOnce(makeBuild(run00, BASE_TIME_MS + 600_000));
    mountPage();
    await flushEffects();
    mocks.compareRefresh.mockClear();
    mocks.catalog.mockResolvedValue([{ model: 'icon', available: true, latestBuildId: run00, rolledBackFrom: [run06] }]);
    win.dispatchEvent(new win.Event('pageshow'));
    await flushEffects();
    expect(mocks.compareRefresh).toHaveBeenCalledOnce();
    win.dispatchEvent(new win.Event('pageshow'));
    await flushEffects();
    expect(mocks.compareRefresh).toHaveBeenCalledOnce();
  });

  it('drops a pending catalog on pagehide before checking the restored page', async () => {
    const stale = deferred<never[]>();
    mocks.catalog.mockReturnValueOnce(stale.promise)
      .mockResolvedValueOnce([{ model: 'gfs', available: true, latestBuildId: run00, rolledBackFrom: [run06] }]);
    mocks.run.mockResolvedValueOnce(makeBuild(run06, BASE_TIME_MS + 3_600_000));
    mountPage({ route: makeRoute({ run: run06 }) });
    await flushEffects();
    win.dispatchEvent(new win.Event('pagehide'));
    win.dispatchEvent(new win.Event('pageshow'));
    await flushEffects();
    expect(mocks.catalog.mock.calls[0]![0].signal.aborted).toBe(true);
    stale.resolve([]);
    await flushEffects();
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Forecast withdrawn"]')?.disabled).toBe(true);
  });

  it('blocks a withdrawn pin while its first request is pending or unreachable', async () => {
    const pending = deferred<PinnedBuild>();
    mocks.run.mockReturnValueOnce(pending.promise);
    mocks.catalog.mockResolvedValueOnce([{ model: 'gfs', available: true, latestBuildId: run00, rolledBackFrom: [run06] }]);
    mountPage({ route: makeRoute({ run: run06 }) });
    await flushEffects();
    const alert = () => host.querySelector('[role="alert"]')!;
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Forecast withdrawn"]')?.disabled).toBe(true);
    expect(mapLink().hasAttribute('href')).toBe(false);
    expect(alert().querySelector('button')?.disabled).toBe(false);
    pending.reject(new TypeError('offline'));
    await flushEffects();
    expect(alert().textContent).toContain('Forecast withdrawn');
    mocks.latest.mockResolvedValueOnce(makeBuild(run06, BASE_TIME_MS + 3_600_000))
      .mockResolvedValueOnce(makeBuild(run00, BASE_TIME_MS + 3_600_000));
    alert().querySelector('button')!.click();
    await flushEffects();
    expect(alert().textContent).toContain('Run not ready');
    alert().querySelector('button')!.click();
    await flushEffects();
    expect(alert()).toBeNull();
    expect(copyButton().disabled).toBe(false);
  });

  it.each([true, false])('finds another tab’s withdrawal offline, with a stored restoration: %s', async complete => {
    const displaced = makeBuild(run06, BASE_TIME_MS + 3_600_000);
    mocks.latest.mockResolvedValueOnce(displaced);
    mountPage();
    await flushEffects();
    expect(copyButton().disabled).toBe(false);
    Object.defineProperty(win.document, 'hidden', { configurable: true, value: true });
    win.document.dispatchEvent(new win.Event('visibilitychange'));
    mocks.deviceWithdrawals.mockResolvedValueOnce([[run06, displaced.expiresAtMs, 'gfs', undefined, complete ? run00 : undefined]]);
    if (complete) mocks.catalog.mockResolvedValueOnce([{ model: 'gfs', available: true, latestBuildId: run00 }]);
    else mocks.catalog.mockRejectedValueOnce(new TypeError('offline'));
    Object.defineProperty(win.document, 'hidden', { configurable: true, value: false });
    win.dispatchEvent(new win.Event('pageshow'));
    await vi.dynamicImportSettled();
    await flushEffects();
    expect(host.querySelector('section.launch-summary')).toBeNull();
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Forecast withdrawn"]')?.disabled).toBe(true);
    mocks.latest.mockResolvedValueOnce(makeBuild(run00, displaced.expiresAtMs));
    host.querySelector<HTMLButtonElement>('[role="alert"] button')!.click();
    await flushEffects();
    if (complete) expect(copyButton().disabled).toBe(false);
    else expect(host.querySelector('[role="alert"]')?.textContent).toContain('Run not ready');
  });

  it('withdraws an unexpired linked run on resume, even after stale catalog and latest responses', async () => {
    const displaced = makeBuild(run06, BASE_TIME_MS + 3_600_000);
    // The device's cached latest omits rollback provenance.
    const restored = makeBuild(run00, displaced.expiresAtMs);
    win.history.replaceState(null, '', `?model=gfs&run=${run06}`);
    mocks.run.mockResolvedValueOnce(displaced);
    mocks.latest.mockResolvedValueOnce(displaced).mockResolvedValueOnce(restored);
    mountPage({ route: makeRoute({ run: run06 }) });
    await flushEffects();
    expect(copyButton().disabled).toBe(false);

    mocks.catalog.mockResolvedValueOnce([{ model: 'gfs', available: true, latestBuildId: run00, rolledBackFrom: [run06] }]);
    win.dispatchEvent(new win.Event('pageshow'));
    await flushEffects();
    win.document.dispatchEvent(new win.Event('visibilitychange'));
    await flushEffects();
    const alert = () => host.querySelector('[role="alert"]');
    expect(alert()?.textContent).toContain('Forecast withdrawn');
    expect(host.querySelector('section.launch-summary')).toBeNull();
    expect(mapLink().hasAttribute('href')).toBe(false);
    const copy = host.querySelector<HTMLButtonElement>('button[aria-label="Forecast withdrawn"]')!;
    expect(copy.disabled).toBe(true);
    copy.click();
    expect(clipboardWrite).not.toHaveBeenCalled();

    alert()!.querySelector('button')!.click();
    await flushEffects();
    expect(alert()?.textContent).toContain('Run not ready');
    expect(win.location.search).toContain(`run=${run06}`);
    alert()!.querySelector('button')!.click();
    await flushEffects();
    expect(alert()).toBeNull();
    expect(host.querySelector('section.launch-summary')).not.toBeNull();
    expect(copyButton().disabled).toBe(false);
    expect(mapLink().getAttribute('href')).not.toContain('run=');

    // A lagging catalog cannot offer the displaced build again.
    mocks.catalog.mockResolvedValueOnce([{ model: 'gfs', available: true, cycle: displaced.manifest.cycle, latestBuildId: run06 }]);
    win.document.dispatchEvent(new win.Event('visibilitychange'));
    await flushEffects();
    expect(host.querySelector('.launches-notice-row')).toBeNull();
    expect(copyButton().disabled).toBe(false);

    // An update to a new publication must also reject the displaced intermediate pointer.
    const run12 = '20261030T120000Z-00000000-0000-4000-8000-000000000003';
    mocks.catalog.mockResolvedValueOnce([{ model: 'gfs', available: true, cycle: displaced.manifest.cycle, latestBuildId: run12 }]);
    mocks.latest.mockResolvedValueOnce(displaced);
    win.dispatchEvent(new win.Event('online'));
    await flushEffects();
    host.querySelector<HTMLButtonElement>('.launches-notice-row button')!.click();
    await flushEffects();
    expect(alert()?.textContent).toContain('Run not ready');
    expect(host.querySelector('section.launch-summary')).not.toBeNull();
    expect(mapLink().getAttribute('aria-disabled')).toBeNull();
  });

  async function updateRun({ model = 'gfs', missing = false, wind = false }: { model?: ModelId; missing?: boolean; wind?: boolean } = {}) {
    const first = makeBuild(run00, BASE_TIME_MS + 15_000);
    const next = fixtureBuild({ model, buildId: run06, cycle: '2026-10-30T06:00:00.000Z' });
    const frame = first.manifest.frames[3]!;
    mocks.catalog.mockResolvedValue([{ model: 'gfs', available: true, cycle: next.manifest.cycle, latestBuildId: run06 }]);
    mocks.seriesLoad.mockImplementation(async (build, _id, { onProgress }) => {
      const before = build === first;
      const frames = build.manifest.frames.map((f: PointFrame) => ({
        ...starHour(3, 'climb', 0, {
          'wind-10m-u': 0, 'wind-10m-v': -4, 'wind-gust-10m': before ? missing ? null : 8.3 : 9.1,
          'usable-lift-msl': before ? 2215 : 2245, 'usable-lift-agl': before ? 1015 : 1045,
          'thermal-velocity': thermalVelocityForNetClimb(before ? 3.1 : 3.2)
        }), ...f
      }));
      onProgress({ frames, layers: [] }, frames.length, false);
    });
    if (model === 'gfs') {
      mocks.run.mockResolvedValueOnce(first);
      mocks.latest.mockResolvedValueOnce(next);
    } else {
      mocks.resolveAutoBuild.mockResolvedValueOnce({ build: first, frame })
        .mockResolvedValueOnce({ build: next, frame: next.manifest.frames[3] });
    }
    mountPage({ route: makeRoute({ model: model === 'gfs' ? 'gfs' : 'auto', run: model === 'gfs' ? run00 : null, validTime: frame.validTime, reference: 'msl' }) });
    await flushEffects();
    if (wind) {
      host.querySelector<HTMLButtonElement>('#point-rose')!.click();
      await flushEffects();
      host.querySelector('main')!.scrollTop = 230;
    }
    host.querySelector<HTMLButtonElement>('.launches-notice-row button')!.click();
    await flushEffects();
    return next;
  }

  it('pairs the previous and current hour on Update, follows the reference and clears on an hour change', async () => {
    const next = await updateRun();
    const previous = () => host.querySelector('.launch-previous')?.textContent;
    expect(previous()).toContain('Previous');
    expect(previous()).toContain('00Z');
    expect(previous()).toContain('N 14 G30 km/h');
    expect(previous()).toContain('2,215 m MSL');
    expect(previous()).toContain('3.1 m/s');
    expect(host.querySelector('.launch-previous button')).toBeNull();
    expect(host.querySelector('.launch-kpi-grid')?.textContent).toContain('G33');
    expect(host.querySelector('.launch-kpi-grid')?.textContent).toContain('2,245 m MSL');
    expect(mocks.run).toHaveBeenCalledOnce();
    expect(mocks.latest).toHaveBeenCalledOnce();
    expect(mocks.seriesLoad).toHaveBeenCalledTimes(2);
    host.querySelector<HTMLButtonElement>('[aria-label="Altitude reference"] button')!.click();
    await flushEffects();
    expect(previous()).toContain('955 m ↑ Launch');
    mocks.deckMount.mock.lastCall![3].onFrame(next.manifest.frames[4]!.id);
    await flushEffects();
    expect(previous()).toBeUndefined();
  });

  it('keeps the site above the updated wind hours after scrolling down to Update', async () => {
    await updateRun({ wind: true });
    expect(host.querySelector('main')!.scrollTop).toBe(0);
    expect(host.querySelector('.launch-previous strong')?.textContent).toContain('13:00 · Previous');
    expect(host.querySelector('.launch-wind-hours')?.textContent).toContain('G33');
    expect(host.querySelector('.launch-previous')?.textContent).toContain('G30');
  });

  it('compares the same hour after retrying a failed Update', async () => {
    mocks.latest.mockRejectedValueOnce(new TypeError('offline'));
    await updateRun();
    const alert = host.querySelector('[role="alert"]')!;
    expect(alert.textContent).toContain('GFS unavailable');
    expect(host.querySelector('.launch-previous')).toBeNull();
    alert.querySelector('button')!.click();
    await flushEffects();
    expect(host.querySelector('.launch-previous')?.textContent).toContain('G30');
    expect(host.querySelector('.launch-kpi-grid')?.textContent).toContain('G33');
    expect(mocks.latest).toHaveBeenCalledTimes(2);
  });

  it('keeps missing previous gusts absent and retires the row at the earlier expiry', async () => {
    await updateRun({ missing: true });
    const previous = host.querySelector('.launch-previous');
    expect(previous?.textContent).toContain('N 14 km/h');
    expect(previous?.textContent).not.toContain('G33');
    await vi.advanceTimersByTimeAsync(15_000);
    expect(host.querySelector('.launch-previous')).toBeNull();
    expect(host.querySelector('.launch-kpi-grid')?.textContent).toContain('G33');
  });

  it('clears the comparison if the previous run is withdrawn on resume', async () => {
    await updateRun();
    expect(host.querySelector('.launch-previous')).not.toBeNull();
    mocks.catalog.mockResolvedValue([{ model: 'gfs', available: true, latestBuildId: run06, rolledBackFrom: [run00] }]);
    win.dispatchEvent(new win.Event('pageshow'));
    await flushEffects();
    expect(host.querySelector('.launch-previous')).toBeNull();
    expect(host.querySelector('.launch-kpi-grid')?.textContent).toContain('G33');
  });

  it('omits a comparison when Auto switches models on Update', async () => {
    await updateRun({ model: 'icon' });
    expect(host.querySelector('.launch-meta')?.textContent).toContain('ICON');
    expect(host.querySelector('.launch-previous')).toBeNull();
  });

  it('notices an Auto replacement on the five-minute poll and stops polling after unmount', async () => {
    const shown = makeBuild(run00, BASE_TIME_MS + 3_600_000), next = makeBuild(run06, shown.expiresAtMs);
    mocks.resolveAutoBuild.mockResolvedValueOnce({ build: shown, frame: shown.manifest.frames[0] })
      .mockResolvedValueOnce({ build: next, frame: next.manifest.frames[0] });
    mountPage({ route: makeRoute({ model: 'auto' }) });
    await flushEffects();
    mocks.catalog.mockResolvedValue([{ model: 'gfs', available: true, cycle: next.manifest.cycle, latestBuildId: run06 }]);
    await vi.advanceTimersByTimeAsync(300_000);
    await flushEffects();
    expect(host.querySelector('.launches-notice-row')?.textContent).toContain('Updated GFS run');
    mocks.catalog.mockResolvedValueOnce([{ model: 'gfs', available: true, cycle: shown.manifest.cycle, latestBuildId: run00 }]);
    win.dispatchEvent(new win.Event('pageshow'));
    await flushEffects();
    expect(host.querySelector<HTMLButtonElement>('button[aria-label="Run superseded"]')?.disabled).toBe(true);
    host.querySelector<HTMLButtonElement>('.launches-notice-row button')!.click();
    await flushEffects();
    expect(host.querySelector('.launches-notice-row')).toBeNull();
    expect(copyButton().disabled).toBe(false);
    render(null, host);
    win.dispatchEvent(new win.Event('pageshow'));
    await vi.advanceTimersByTimeAsync(300_000);
    expect(mocks.catalog).toHaveBeenCalledTimes(3);
  });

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

describe('LaunchPage model switching', () => {
  const METRICS = {
    gfs: { stars: 3.5, liftAglM: 1500, liftMslM: 2700, climbMps: 2.1, windMps: 3.5, gustMps: 5.0 },
    'icon-eu': { stars: 4, liftAglM: 2400, liftMslM: 3600, climbMps: 3.2, windMps: 4.5, gustMps: 6.5 },
    icon: { stars: 2, liftAglM: 900, liftMslM: 2100, climbMps: 1.2, windMps: 2.5, gustMps: 4.0 }
  } as const;

  beforeEach(() => {
    mocks.catalog.mockResolvedValue([
      { model: 'gfs', available: true },
      { model: 'icon-eu', available: true },
      { model: 'icon', available: true }
    ]);
    mocks.seriesLoad.mockImplementation((build: PinnedBuild | null, _frameId: string | null, callbacks: { onProgress: (series: PointSeries, total: number, loading: boolean) => void }) => {
      if (build) {
        const model = build.manifest.model as keyof typeof METRICS;
        callbacks.onProgress(makeSeries(build, METRICS[model]), build.manifest.frames.length, false);
      }
      return Promise.resolve();
    });
  });

  function modelSelect(): HTMLSelectElement {
    return host.querySelector<HTMLSelectElement>('select[aria-label="Forecast model"]')!;
  }

  function switchModel(model: ModelId) {
    const select = modelSelect();
    select.value = model;
    select.dispatchEvent(new win.Event('change', { bubbles: true }) as unknown as Event);
  }

  function lastMountedChart(): { model: ModelId; buildId: string; liftAglM: number } {
    const mountCall = mocks.deckMount.mock.calls.at(-1);
    expect(mountCall).toBeDefined();
    const [, mountData, mountBuild] = mountCall as [unknown, { frames: PointSeries['frames'] }, PinnedBuild];
    const refreshCall = mocks.deckRefresh.mock.calls.at(-1);
    const activeFrames = refreshCall && mocks.deckRefresh.mock.invocationCallOrder.at(-1)! > mocks.deckMount.mock.invocationCallOrder.at(-1)!
      ? (refreshCall[0] as { frames: PointSeries['frames'] }).frames
      : mountData.frames;
    return {
      model: mountBuild.manifest.model,
      buildId: mountBuild.manifest.buildId,
      liftAglM: activeFrames[0]!.layers['usable-lift-agl']!.value!
    };
  }

  function expectCommittedView(expected: { model: ModelId; label: string; stars: string; ceiling: string; liftAglM: number }) {
    expect(modelSelect().value).toBe(expected.model);
    expect(host.querySelector('.launch-meta')?.textContent).toContain(expected.label);
    const summary = host.querySelector('section.launch-summary')!;
    expect(summary.hasAttribute('data-stale')).toBe(false);
    expect(summary.textContent).toContain(expected.stars);
    expect(summary.textContent).toContain(expected.ceiling);
    expect(host.querySelector('.launch-wg-panel .launch-chart-host')?.hasAttribute('data-stale')).toBe(false);
    const chart = lastMountedChart();
    expect(chart.model).toBe(expected.model);
    expect(chart.liftAglM).toBe(expected.liftAglM);
  }

  it('labels Auto with its resolved model only while Auto is active', async () => {
    const wrf = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000002', BASE_TIME_MS + 300_000, 'wrf-va-1km');
    const resolved = { build: wrf, frame: wrf.manifest.frames[0] };
    const next = deferred<typeof resolved>();
    mocks.resolveAutoBuild.mockResolvedValueOnce(resolved).mockReturnValueOnce(next.promise);
    mocks.latest.mockResolvedValueOnce(makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000001', BASE_TIME_MS + 300_000));
    const label = () => modelSelect().querySelector('option[value="auto"]')?.textContent;

    mountPage({ route: makeRoute({ model: null }) });
    await flushEffects();
    expect(label()).toBe('Auto (WRF-NOVA)');
    switchModel('gfs');
    await flushEffects();
    expect(modelSelect().value).toBe('gfs');
    expect(label()).toBe('Auto');
    expect(mocks.latest).toHaveBeenCalledTimes(1);
    expect(mocks.resolveAutoBuild).toHaveBeenCalledTimes(1);

    switchModel('auto');
    await flushEffects();
    expect(label()).toBe('Auto');
    next.resolve(resolved);
    await flushEffects();
    expect(label()).toBe('Auto (WRF-NOVA)');
  });

  it('A -> B (fail): marks A stale and suppresses verdict while loading, reverts selector to A on failure, and retries B', async () => {
    const buildA = makeBuild();
    const buildB = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000002', BASE_TIME_MS + 300_000, 'icon-eu');
    const pendingB = deferred<PinnedBuild>();
    const retryB = deferred<PinnedBuild>();

    mocks.latest.mockImplementation((model: ModelId) => {
      if (model === 'gfs') return Promise.resolve(buildA);
      if (model === 'icon-eu') {
        const iconEuCalls = mocks.latest.mock.calls.filter(([m]) => m === 'icon-eu').length;
        return iconEuCalls === 1 ? pendingB.promise : retryB.promise;
      }
      return Promise.reject(new Error(`unexpected model ${model}`));
    });

    mountPage();
    await flushEffects();

    expectCommittedView({ model: 'gfs', label: 'GFS', stars: '3½★', ceiling: '1,440 m ↑ Launch', liftAglM: 1500 });

    // Switch A -> B while B is still in flight
    switchModel('icon-eu');
    await flushEffects();

    expect(host.querySelector('section.launch-summary')?.hasAttribute('data-stale')).toBe(true);
    expect(host.querySelector('section.launch-summary .point-stars')).toBeNull();
    expect(host.querySelector('.launch-summary-hour svg[data-sky]')).toBeNull();
    expect(host.querySelector('aside.launch-time-dock')?.hasAttribute('data-stale')).toBe(true);
    expect(host.querySelector('aside.launch-time-dock .point-stars')).toBeNull();
    expect(host.querySelector('.launch-wg-panel .launch-chart-host')?.hasAttribute('data-stale')).toBe(true);
    expect(host.querySelector('.launch-meta')?.textContent).toContain('GFS');
    expect(lastMountedChart().model).toBe('gfs');

    // B fails -> selector reverts to A, A's summary/verdict/charts all agree, Retry banner stays visible
    pendingB.reject(new TypeError('Failed to fetch'));
    await flushEffects();

    expectCommittedView({ model: 'gfs', label: 'GFS', stars: '3½★', ceiling: '1,440 m ↑ Launch', liftAglM: 1500 });
    const summaryHour = host.querySelector('.launch-summary-hour')!;
    const summaryIcon = summaryHour.querySelector('svg[data-sky]')!;
    expect(summaryIcon).not.toBeNull();
    expect(summaryHour.firstElementChild?.tagName).toBe('SPAN');
    expect(summaryHour.children[1]).toBe(summaryIcon);
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('ICON-EU unavailable');
    const retryBtn = alert?.querySelector<HTMLButtonElement>('button.launch-chip');
    expect(retryBtn?.textContent).toBe('Retry');

    // Retry re-requests B (not A), marks A stale again, and commits B atomically on success
    retryBtn!.click();
    await flushEffects();

    expect(mocks.latest.mock.calls.filter(([m]) => m === 'icon-eu')).toHaveLength(2);
    expect(host.querySelector('section.launch-summary')?.hasAttribute('data-stale')).toBe(true);
    expect(host.querySelector('section.launch-summary .point-stars')).toBeNull();

    retryB.resolve(buildB);
    await flushEffects();

    expect(host.querySelector('[role="alert"]')).toBeNull();
    expectCommittedView({ model: 'icon-eu', label: 'ICON-EU', stars: '4★', ceiling: '2,340 m ↑ Launch', liftAglM: 2400 });
  });

  it('renders nuanced selected-hour weather symbols (High clouds, Dry lightning) in .launch-summary-hour', async () => {
    const buildA = makeBuild();
    mocks.latest.mockResolvedValue(buildA);
    mocks.seriesLoad.mockImplementation((build: PinnedBuild | null, _frameId: string | null, callbacks: { onProgress: (series: PointSeries, total: number, loading: boolean) => void }) => {
      if (!build) return;
      const base = makeSeries(build, { stars: 4, liftAglM: 1800 });
      const frames = base.frames.map((f, i) => ({
        ...f,
        layers: {
          ...f.layers,
          'precip-rate': { value: 0, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-native' },
          'cloud-cover-total': { value: i === 0 ? 80 : 30, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-native' },
          'cloud-cover-low': { value: 5, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-native' },
          'cloud-cover-mid': { value: 10, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-native' },
          'cloud-cover-high': { value: i === 0 ? 80 : 10, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-native' },
          'storm-level': { value: i === 1 ? 1 : 0, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-native' },
        },
      }));
      callbacks.onProgress({ ...base, frames }, frames.length, false);
    });

    mountPage({ route: makeRoute({ validTime: buildA.manifest.frames[0]!.validTime }) });
    await flushEffects();
    const firstIcon = host.querySelector('.launch-summary-hour svg[data-sky]')!;
    expect(firstIcon.getAttribute('data-sky')).toBe('high');
    expect(firstIcon.getAttribute('aria-label')).toBe('High clouds');

    mountPage({ route: makeRoute({ validTime: buildA.manifest.frames[1]!.validTime }) });
    await flushEffects();
    const stormIcon = host.querySelector('.launch-summary-hour svg[data-sky]')!;
    expect(stormIcon.getAttribute('data-sky')).toBe('dry-storm');
    expect(stormIcon.getAttribute('aria-label')).toBe('Dry lightning');
  });

  it('3d full-horizon failure does not enter an infinite loadFullHorizon retry loop and recovers on Retry', async () => {
    const buildA = makeBuild();
    mocks.latest.mockResolvedValue(buildA);
    let forecastHorizonAttempts = 0;
    let shouldFailFullHorizon = true;
    mocks.seriesLoad.mockImplementation((
      build: PinnedBuild | null,
      _frameId: string | null,
      callbacks: { onLoading?: () => void; onProgress: (series: PointSeries, total: number, loading: boolean) => void; onError?: (msg: string) => void },
      horizon: string
    ) => {
      if (!build) return Promise.resolve();
      if (horizon === 'forecast') {
        forecastHorizonAttempts++;
        callbacks.onLoading?.();
        if (shouldFailFullHorizon) {
          callbacks.onError?.('Full horizon unavailable');
          return Promise.resolve();
        }
      }
      callbacks.onProgress(makeSeries(build, METRICS.gfs), build.manifest.frames.length, false);
      return Promise.resolve();
    });

    mountPage({ route: makeRoute({ model: 'gfs', span: '3d' }) });
    await flushEffects();
    await flushEffects();

    expect(forecastHorizonAttempts).toBe(1);
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Full horizon unavailable');

    shouldFailFullHorizon = false;
    alert?.querySelector<HTMLButtonElement>('button.launch-chip')?.click();
    await flushEffects();

    expect(forecastHorizonAttempts).toBe(2);
    expect(host.querySelector('[role="alert"]')).toBeNull();
  });

  it('A -> B (series fail): does not partially commit B build when B series fails, reverts to A, and preserves retry', async () => {
    const buildA = makeBuild();
    const buildB = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000002', BASE_TIME_MS + 300_000, 'icon-eu');
    mocks.latest.mockImplementation((model: ModelId) => Promise.resolve(model === 'gfs' ? buildA : buildB));

    let failIconEuSeries = true;
    mocks.seriesLoad.mockImplementation((build: PinnedBuild | null, _frameId: string | null, callbacks: { onProgress: (series: PointSeries, total: number, loading: boolean) => void; onError?: (msg: string) => void }) => {
      if (!build) return Promise.resolve();
      if (build.manifest.model === 'icon-eu' && failIconEuSeries) {
        callbacks.onError?.('Series unavailable');
        return Promise.resolve();
      }
      const model = build.manifest.model as keyof typeof METRICS;
      callbacks.onProgress(makeSeries(build, METRICS[model]), build.manifest.frames.length, false);
      return Promise.resolve();
    });

    mountPage();
    await flushEffects();
    expectCommittedView({ model: 'gfs', label: 'GFS', stars: '3½★', ceiling: '1,440 m ↑ Launch', liftAglM: 1500 });

    switchModel('icon-eu');
    await flushEffects();

    // B's build resolved, but series failed -> selector, header, hero, and charts all remain on A
    expectCommittedView({ model: 'gfs', label: 'GFS', stars: '3½★', ceiling: '1,440 m ↑ Launch', liftAglM: 1500 });
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Series unavailable');

    failIconEuSeries = false;
    alert!.querySelector<HTMLButtonElement>('button.launch-chip')!.click();
    await flushEffects();

    expect(host.querySelector('[role="alert"]')).toBeNull();
    expectCommittedView({ model: 'icon-eu', label: 'ICON-EU', stars: '4★', ceiling: '2,340 m ↑ Launch', liftAglM: 2400 });
  });

  it.each(['expiry', 'superseded'])('holds A through late B validation and discards the losing series on %s', async reason => {
    const a = makeBuild();
    const b = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000002', BASE_TIME_MS + 60_000, 'icon-eu');
    const pending = deferred<never[]>();
    let clock = BASE_TIME_MS;
    mocks.latest.mockResolvedValueOnce(a).mockResolvedValueOnce(b).mockRejectedValueOnce(new Error('unavailable'));
    mountPage({ now: () => clock });
    await flushEffects();
    const original = { model: 'gfs', label: 'GFS', stars: '3½★', ceiling: '1,440 m ↑ Launch', liftAglM: 1500 } as const;
    expectCommittedView(original);
    mocks.seriesDispose.mockClear();
    mocks.deviceWithdrawals.mockReturnValueOnce(pending.promise);
    switchModel('icon-eu');
    await flushEffects();
    expect(mocks.seriesLoad.mock.calls.at(-1)?.[0]).toBe(b);
    expect(mocks.seriesDispose).not.toHaveBeenCalled();
    if (reason === 'expiry') clock += 61_000;
    else { switchModel('icon'); await flushEffects(); }
    pending.resolve([]);
    await flushEffects();
    expect(mocks.seriesDispose).toHaveBeenCalledOnce();
    expectCommittedView(original);
  });

  it('A -> B -> C: aborts B, ignores late B response, and commits C atomically', async () => {
    const buildA = makeBuild();
    const buildB = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000002', BASE_TIME_MS + 300_000, 'icon-eu');
    const buildC = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000003', BASE_TIME_MS + 300_000, 'icon');
    const pendingB = deferred<PinnedBuild>();
    const pendingC = deferred<PinnedBuild>();
    let signalB: AbortSignal | undefined;

    mocks.latest.mockImplementation((model: ModelId, opts?: { signal?: AbortSignal }) => {
      if (model === 'gfs') return Promise.resolve(buildA);
      if (model === 'icon-eu') {
        signalB = opts?.signal;
        return pendingB.promise;
      }
      if (model === 'icon') return pendingC.promise;
      return Promise.reject(new Error(`unexpected model ${model}`));
    });

    mountPage();
    await flushEffects();
    expectCommittedView({ model: 'gfs', label: 'GFS', stars: '3½★', ceiling: '1,440 m ↑ Launch', liftAglM: 1500 });

    // A -> B
    switchModel('icon-eu');
    await flushEffects();
    expect(signalB?.aborted).toBe(false);

    // B -> C before B settles
    switchModel('icon');
    await flushEffects();
    expect(signalB?.aborted).toBe(true);

    // Late B resolves after C started -> must be ignored
    pendingB.resolve(buildB);
    await flushEffects();
    expect(modelSelect().value).toBe('icon');
    expect(host.querySelector('.launch-meta')?.textContent).toContain('GFS');
    expect(host.querySelector('section.launch-summary')?.hasAttribute('data-stale')).toBe(true);
    expect(host.querySelector('section.launch-summary .point-stars')).toBeNull();
    expect(lastMountedChart().model).toBe('gfs');

    // C resolves -> selector, header, hero, and charts all agree on C
    pendingC.resolve(buildC);
    await flushEffects();
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expectCommittedView({ model: 'icon', label: 'ICON', stars: '2★', ceiling: '840 m ↑ Launch', liftAglM: 900 });
  });

  it('ignores delayed series callbacks from A arriving after switching to B', async () => {
    const buildA = makeBuild();
    const buildB = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000002', BASE_TIME_MS + 300_000, 'icon-eu');
    const pendingB = deferred<PinnedBuild>();

    let capturedACallbacks: { onProgress: (series: PointSeries, total: number, loading: boolean) => void; onError?: (msg: string) => void } | null = null;
    mocks.latest.mockImplementation((model: ModelId) => (model === 'gfs' ? Promise.resolve(buildA) : pendingB.promise));
    mocks.seriesLoad.mockImplementation((build: PinnedBuild | null, _frameId: string | null, callbacks: { onProgress: (series: PointSeries, total: number, loading: boolean) => void; onError?: (msg: string) => void }) => {
      if (!build) return Promise.resolve();
      if (build.manifest.model === 'gfs') {
        capturedACallbacks = callbacks;
        callbacks.onProgress(makeSeries(build, METRICS.gfs), build.manifest.frames.length, true);
        return new Promise<void>(() => {});
      }
      callbacks.onProgress(makeSeries(build, METRICS['icon-eu']), build.manifest.frames.length, false);
      return Promise.resolve();
    });

    mountPage();
    await flushEffects();
    expect(capturedACallbacks).not.toBeNull();
    expectCommittedView({ model: 'gfs', label: 'GFS', stars: '3½★', ceiling: '1,440 m ↑ Launch', liftAglM: 1500 });

    // Switch A -> B
    switchModel('icon-eu');
    await flushEffects();
    expect(mocks.seriesDispose).toHaveBeenCalled();

    // Delayed A series update arrives while B is still loading -> ignored
    const delayedSeriesA = makeSeries(buildA, { stars: 1, liftAglM: 600, liftMslM: 1800, climbMps: 0.8, windMps: 2.0, gustMps: 3.0 });
    capturedACallbacks!.onProgress(delayedSeriesA, buildA.manifest.frames.length, false);
    await flushEffects();
    expect(host.querySelector('section.launch-summary')?.hasAttribute('data-stale')).toBe(true);
    expect(host.querySelector('section.launch-summary')?.textContent).toContain('1,440 m ↑ Launch');
    expect(host.querySelector('section.launch-summary')?.textContent).not.toContain('540 m ↑ Launch');

    // B commits
    pendingB.resolve(buildB);
    await flushEffects();
    expectCommittedView({ model: 'icon-eu', label: 'ICON-EU', stars: '4★', ceiling: '2,340 m ↑ Launch', liftAglM: 2400 });

    // Delayed A series progress and error arrive AFTER B is committed -> ignored
    capturedACallbacks!.onProgress(delayedSeriesA, buildA.manifest.frames.length, false);
    capturedACallbacks!.onError?.('Late GFS failure');
    await flushEffects();

    expect(host.querySelector('[role="alert"]')).toBeNull();
    expectCommittedView({ model: 'icon-eu', label: 'ICON-EU', stars: '4★', ceiling: '2,340 m ↑ Launch', liftAglM: 2400 });
  });

  it('resumes an interrupted day after the new manifest fails and ignores late progress from the discarded loader', async () => {
    const build = makeBuild(), series = makeSeries(build, METRICS.gfs);
    const old = deferred<void>();
    mocks.latest.mockResolvedValueOnce(build).mockRejectedValueOnce(new Error('unavailable'));
    mocks.seriesLoad.mockImplementationOnce(async (_build, _frame, callbacks) => {
      const partial = { ...series, frames: series.frames.slice(0, 1) };
      callbacks.onProgress(partial, series.frames.length, true);
      await old.promise;
      callbacks.onProgress(partial, series.frames.length, false);
    });
    mountPage({ route: makeRoute({ span: '1d' }) });
    await flushEffects();
    switchModel('icon-eu');
    await flushEffects();
    old.resolve();
    await flushEffects();
    expect(modelSelect().value).toBe('gfs');
    expect(mocks.seriesLoad.mock.calls.map(([b, , , horizon]) => [b.manifest.model, horizon])).toEqual([['gfs', 'day'], ['gfs', 'day']]);
    expect(mocks.deckRefresh.mock.lastCall?.[0].frames).toHaveLength(series.frames.length);
    expect(mocks.deckRefresh.mock.lastCall?.[1].loading).toBe(false);
  });

  it('1d -> A -> B (fail) -> 3d: restores full-horizon loading for reverted A without committing under B', async () => {
    const buildA = makeBuild();
    const buildB = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000002', BASE_TIME_MS + 300_000, 'icon-eu');
    let failB = true;

    mocks.latest.mockImplementation((model: ModelId) => {
      if (model === 'gfs') return Promise.resolve(buildA);
      if (model === 'icon-eu') return failB ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(buildB);
      return Promise.reject(new Error(`unexpected model ${model}`));
    });
    mocks.seriesLoad.mockImplementation((build: PinnedBuild | null, _frameId: string | null, callbacks: { onProgress: (series: PointSeries, total: number, loading: boolean) => void }, horizon: string) => {
      if (!build) return Promise.resolve();
      const model = build.manifest.model as keyof typeof METRICS;
      const metrics = model === 'gfs' && horizon === 'forecast'
        ? { ...METRICS.gfs, liftAglM: 1650 }
        : METRICS[model];
      callbacks.onProgress(makeSeries(build, metrics), build.manifest.frames.length, false);
      return Promise.resolve();
    });

    mountPage({ route: makeRoute({ model: 'gfs', span: '1d' }) });
    await flushEffects();
    expectCommittedView({ model: 'gfs', label: 'GFS', stars: '3½★', ceiling: '1,440 m ↑ Launch', liftAglM: 1500 });

    // Switch A -> B (fail) -> reverts to A
    switchModel('icon-eu');
    await flushEffects();
    expectCommittedView({ model: 'gfs', label: 'GFS', stars: '3½★', ceiling: '1,440 m ↑ Launch', liftAglM: 1500 });

    // Switch reverted A from 1d to 3d -> must load full horizon for A and stay under model A (not B)
    host.querySelector<HTMLButtonElement>('button[aria-keyshortcuts="3"]')!.click();
    await flushEffects();

    const forecastCalls = mocks.seriesLoad.mock.calls.filter(([, , , horizon]) => horizon === 'forecast');
    expect(forecastCalls).toHaveLength(1);
    expect((forecastCalls[0]![0] as PinnedBuild).manifest.model).toBe('gfs');
    expectCommittedView({ model: 'gfs', label: 'GFS', stars: '3½★', ceiling: '1,440 m ↑ Launch', liftAglM: 1650 });

    // Retry still targets failed model B and commits B on success
    failB = false;
    const retryBtn = host.querySelector<HTMLButtonElement>('[role="alert"] button.launch-chip');
    expect(retryBtn?.textContent).toBe('Retry');
    retryBtn!.click();
    await flushEffects();

    expect(host.querySelector('[role="alert"]')).toBeNull();
    expectCommittedView({ model: 'icon-eu', label: 'ICON-EU', stars: '4★', ceiling: '2,340 m ↑ Launch', liftAglM: 2400 });
  });

  it('A (expired) -> B (fail): reverts selector to A so selector and expired header agree, and Retry retries B', async () => {
    let clock = BASE_TIME_MS;
    const pinnedId = '20261030T000000Z-00000000-0000-4000-8000-000000000001';
    const buildA = makeBuild(pinnedId, BASE_TIME_MS + 60_000, 'gfs');
    const buildB = makeBuild('20261030T060000Z-00000000-0000-4000-8000-000000000002', BASE_TIME_MS + 300_000, 'icon-eu');
    let failB = true;

    mocks.run.mockResolvedValueOnce(buildA);
    mocks.latest.mockImplementation((model: ModelId) => {
      if (model === 'icon-eu') return failB ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(buildB);
      return Promise.reject(new Error(`unexpected model ${model}`));
    });

    mountPage({ route: makeRoute({ model: 'gfs', run: pinnedId, span: '1d' }), now: () => clock });
    await flushEffects();
    expectCommittedView({ model: 'gfs', label: 'GFS', stars: '3½★', ceiling: '1,440 m ↑ Launch', liftAglM: 1500 });

    // Expire pinned A
    clock = BASE_TIME_MS + 120_000;
    vi.setSystemTime(clock);
    win.dispatchEvent(new win.Event('pageshow'));
    await flushEffects();

    expect(host.querySelector('.launch-meta')?.textContent).toContain('GFS · Expired');
    expect(modelSelect().value).toBe('gfs');

    // Switch expired A -> B (fail): selector must revert to gfs to agree with GFS · Expired header
    switchModel('icon-eu');
    await flushEffects();

    expect(modelSelect().value).toBe('gfs');
    expect(host.querySelector('.launch-meta')?.textContent).toContain('GFS · Expired');
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Forecast expired');
    expect(alert?.textContent).toContain('ICON-EU unavailable');
    const retryBtn = alert?.querySelector<HTMLButtonElement>('button.launch-chip');
    expect(retryBtn?.textContent).toBe('Retry');

    // Clicking Retry retries B and restores live ICON-EU view
    failB = false;
    retryBtn!.click();
    await flushEffects();

    expect(host.querySelector('[role="alert"]')).toBeNull();
    expectCommittedView({ model: 'icon-eu', label: 'ICON-EU', stars: '4★', ceiling: '2,340 m ↑ Launch', liftAglM: 2400 });
  });
});

describe('LaunchPage and PointCard WindRose alignment (#551)', () => {
  let cardHost: HTMLDivElement;
  beforeEach(() => {
    cardHost = document.createElement('div');
    document.body.appendChild(cardHost);
  });
  afterEach(() => render(null, cardHost));

  function makeAssessedFrame(
    manifestFrame: PinnedBuild['manifest']['frames'][number],
    spec: {
      readonly stars: number | 'hazard' | null;
      readonly factor?: StarFactor | null;
      readonly flags?: number;
      readonly wind?: boolean;
    }
  ): PointFrame {
    const extra: Record<string, number> = {
      'usable-lift-agl': 1500,
      'usable-lift-msl': 2700,
      'thermal-velocity': 2.1,
      ...(spec.wind === false ? {} : { 'wind-10m-u': 5, 'wind-10m-v': 0, 'wind-gust-10m': 9 })
    };
    const base = spec.stars === null
      ? {
        id: manifestFrame.id,
        validTime: manifestFrame.validTime,
        layers: Object.fromEntries(Object.entries(extra).map(([layer, value]) => [layer, { status: 'valid', value, surfaceId: 'gfs-native' }]))
      }
      : starHour(spec.stars, spec.factor ?? 'climb', spec.flags ?? 0, extra);
    return {
      ...base,
      id: manifestFrame.id,
      validTime: manifestFrame.validTime,
      intervalStart: manifestFrame.intervalStart,
      intervalEnd: manifestFrame.intervalEnd
    } as unknown as PointFrame;
  }

  function readSurface(container: HTMLElement) {
    const rose = container.querySelector<SVGElement>('.point-rose');
    const ring = rose?.querySelector<SVGElement>('.rose-ring');
    const starsEl = container.querySelector<HTMLElement>('.point-stars');
    const hazardEl = container.querySelector<HTMLElement>('.point-hazard');
    return {
      ringHazard: ring?.hasAttribute('data-hazard') ?? false,
      ariaLabel: rose?.closest('button')?.getAttribute('aria-label')?.replace(/\. Day wind$/, '') ?? rose?.getAttribute('aria-label') ?? null,
      starsText: starsEl?.textContent ?? null,
      verdictHazard: hazardEl?.hasAttribute('data-hazard') ?? false,
      verdictLabel: hazardEl?.getAttribute('aria-label') ?? null
    };
  }

  const cases = [
    {
      name: 'valid + storm-ring',
      spec: { stars: 2.5 as const, factor: 'climb' as const, flags: STAR_FLAG_STORM, wind: true },
      expected: {
        status: 'valid' as const,
        ringHazard: true,
        ariaLabel: 'Wind from the west, 18 km/h, gusts 33 (instant)',
        starsText: '2½★',
        verdictHazard: false,
        verdictLabel: 'Storm nearby'
      }
    },
    {
      name: 'valid + missing wind',
      spec: { stars: 3.5 as const, factor: 'climb' as const, flags: 0, wind: false },
      expected: {
        status: 'valid' as const,
        ringHazard: false,
        ariaLabel: 'Ground wind unavailable',
        starsText: '3½★',
        verdictHazard: false,
        verdictLabel: 'Incomplete checks'
      }
    },
    {
      name: 'hazard',
      spec: { stars: 'hazard' as const, factor: 'gusts' as const, flags: 0, wind: true },
      expected: {
        status: 'hazard' as const,
        ringHazard: true,
        ariaLabel: 'Wind from the west, 18 km/h, gusts 33 (instant)',
        starsText: null,
        verdictHazard: true,
        verdictLabel: 'Gusts'
      }
    },
    {
      name: 'null assessment',
      spec: { stars: null, wind: true },
      expected: {
        status: null,
        ringHazard: false,
        ariaLabel: 'Wind from the west, 18 km/h, gusts 33 (instant)',
        starsText: null,
        verdictHazard: false,
        verdictLabel: null
      }
    }
  ] as const;

  it('shows the consecutive launch samples in local time without an extra read, retaining holes and warnings', async () => {
    const build = makeBuild(), frames = build.manifest.frames;
    mocks.latest.mockResolvedValue(build);
    mocks.seriesLoad.mockImplementation(async (_, __, { onProgress }) => {
      const selected = makeAssessedFrame(frames[2]!, { stars: 3 });
      const hazard = makeAssessedFrame(frames[4]!, { stars: 'hazard', factor: 'gusts' });
      const unchecked = makeAssessedFrame(frames[5]!, { stars: null, wind: false });
      onProgress({ frames: [selected, hazard, unchecked] }, frames.length, true);
    });
    mountPage({ route: makeRoute({ validTime: frames[2]!.validTime }) });
    await flushEffects();
    const toggle = host.querySelector<HTMLButtonElement>('#point-rose')!;
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(toggle.getAttribute('aria-label')).toContain('Day wind');
    toggle.click();
    await flushEffects();
    expect(toggle.getAttribute('aria-expanded')).toBe('true');
    expect(toggle.getAttribute('aria-controls')).toBe('point-wind-ribbon');
    const rows = () => [...host.querySelectorAll('#point-wind-ribbon tbody tr')];
    expect(rows().map(row => row.querySelector('th')!.textContent!.slice(0, 5))).toEqual(['10:00', '13:00', '16:00']);
    expect(rows()[0]!.textContent).toContain('W 18 G33 km/h');
    expect(rows()[0]!.textContent).toContain('m/s');
    expect(rows()[1]!.textContent).toContain('?');
    expect(rows()[2]!.querySelector('[aria-label="Gusts"][data-hazard]')).toBeTruthy();
    expect(mocks.seriesLoad).toHaveBeenCalledTimes(1);
    mocks.deckMount.mock.lastCall![3].onFrame(frames[4]!.id);
    await flushEffects();
    expect(rows()[0]!.querySelector('th')!.textContent).toContain('16:00');
    expect(rows()[1]!.textContent).toContain('?');
    expect(rows()[1]!.textContent).not.toContain('G33');
    toggle.click();
    await flushEffects();
    expect(rows()).toHaveLength(0);
  });

  it('requests visibility and shows low visibility and rough aloft in the summary and Day wind rows (#1937)', async () => {
    const build = makeBuild(), frames = build.manifest.frames;
    const valid = (value: number) => ({ value, status: 'valid' as const, support: 0, interpolated: false, surfaceId: 'gfs-native' });
    const site: Site = { ...SITE, wind: 2 << 12 }; // West-facing launch (sector 6)
    const aloftProfile = (u: number, v = 0) => ({
      status: 'valid' as const,
      modelTerrainM: site.altitude!,
      surfacePressureHpa: 880,
      levels: [
        { pressureHpa: 860, heightM: site.altitude! + 200, temperatureC: 12, dewPointC: 5, uWindMps: 4, vWindMps: 0, omegaPaS: null },
        { pressureHpa: 800, heightM: site.altitude! + 750, temperatureC: 10, dewPointC: 5, uWindMps: u, vWindMps: v, omegaPaS: null }
      ]
    });
    const checkedFrame = (manifestFrame: PinnedBuild['manifest']['frames'][number], stars: number, factor: StarFactor = 'climb', extra: Record<string, number> = {}): PointFrame => ({
      ...starHour(stars, factor, 0, {
        'usable-lift-agl': 1500,
        'usable-lift-msl': 2700,
        'thermal-velocity': 2.1,
        'wind-10m-u': 5,
        'wind-10m-v': 0,
        'wind-gust-10m': 9,
        'precip-rate': 0,
        'cape-jkg': 0,
        'storm-level': 0,
        ...extra
      }),
      ...manifestFrame
    });

    // 1. Visibility 200 m shows "Surface visibility 200 m" in the summary and in its Day wind row.
    mocks.latest.mockResolvedValue(build);
    mocks.seriesLoad.mockImplementation(async (_, __, { onProgress }) => {
      const foggy = checkedFrame(frames[2]!, 0, 'climb');
      foggy.layers.visibility = valid(200);
      const clear = checkedFrame(frames[3]!, 3);
      clear.layers.visibility = valid(10_000);
      onProgress({ frames: [foggy, clear] }, frames.length, false);
    });
    mountPage({ route: makeRoute({ validTime: frames[2]!.validTime }), lookup: Promise.resolve(site) });
    await flushEffects();

    expect(mocks.pointSeries).toHaveBeenCalledWith(build, { lat: site.lat, lon: site.lon }, { visibility: true });
    const summaryBadge = host.querySelector<HTMLElement>('.launch-summary summary.point-hazard')!;
    expect(summaryBadge.getAttribute('aria-label')).toBe('Caution: Surface visibility 200 m');
    expect(host.querySelector('.launch-summary .point-cue')?.textContent).toContain('Surface visibility 200 m');

    host.querySelector<HTMLButtonElement>('#point-rose')!.click();
    await flushEffects();
    const fogRows = [...host.querySelectorAll('#point-wind-ribbon tbody tr')];
    expect(fogRows[0]!.querySelector('.point-hazard')?.getAttribute('aria-label')).toBe('Caution: Surface visibility 200 m');
    expect(fogRows[1]!.querySelector('.point-hazard')).toBeNull();

    // 2. Build without visibility layer (ICON-EU) shows nothing new and no "?".
    render(null, host);
    const iconBuild = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000009', BASE_TIME_MS + 300_000, 'icon-eu');
    mocks.latest.mockResolvedValue(iconBuild);
    mocks.seriesLoad.mockImplementation(async (_, __, { onProgress }) => {
      onProgress({ frames: [checkedFrame(iconBuild.manifest.frames[2]!, 3)] }, iconBuild.manifest.frames.length, false);
    });
    mountPage({ route: makeRoute({ model: 'icon-eu', validTime: iconBuild.manifest.frames[2]!.validTime }), lookup: Promise.resolve(site) });
    await flushEffects();
    expect(host.querySelector('.launch-summary .point-hazard')).toBeNull();
    host.querySelector<HTMLButtonElement>('#point-rose')!.click();
    await flushEffects();
    const iconRow = host.querySelector('#point-wind-ribbon tbody tr')!;
    expect(iconRow.querySelector('.point-hazard')).toBeNull();
    expect(iconRow.textContent).not.toContain('?');

    // 3. With 45 km/h (12.5 m/s) at 750 m AGL each Day wind row carries "Rough aloft", while LEE and "!" rows stay as they are.
    render(null, host);
    mocks.latest.mockResolvedValue(build);
    mocks.seriesLoad.mockImplementation(async (_, __, { onProgress }) => {
      const roughFrames = [2, 3, 4].map(i => ({
        ...checkedFrame(frames[i]!, 3),
        profile: aloftProfile(45 / 3.6)
      }));
      onProgress({ frames: roughFrames }, frames.length, false);
    });
    mountPage({ route: makeRoute({ validTime: frames[2]!.validTime }), lookup: Promise.resolve(site) });
    await flushEffects();
    expect(host.querySelector('.launch-summary')?.textContent).toContain('Rough aloft');
    host.querySelector<HTMLButtonElement>('#point-rose')!.click();
    await flushEffects();
    const roughRows = [...host.querySelectorAll('#point-wind-ribbon tbody tr')];
    expect(roughRows).toHaveLength(3);
    for (const row of roughRows) expect(row.textContent).toContain('Rough aloft');

    // LEE (east aloft over west launch) and "!" (strong surface wind) stay LEE and "!".
    render(null, host);
    mocks.seriesLoad.mockImplementation(async (_, __, { onProgress }) => {
      const leeFrame = {
        ...checkedFrame(frames[2]!, 3),
        profile: aloftProfile(-45 / 3.6)
      };
      const offFrame = checkedFrame(frames[3]!, 3, 'climb', { 'wind-10m-u': 10, 'wind-10m-v': 0 });
      onProgress({ frames: [leeFrame, offFrame] }, frames.length, false);
    });
    mountPage({ route: makeRoute({ validTime: frames[2]!.validTime }), lookup: Promise.resolve(site) });
    await flushEffects();
    host.querySelector<HTMLButtonElement>('#point-rose')!.click();
    await flushEffects();
    const specialRows = [...host.querySelectorAll('#point-wind-ribbon tbody tr')];
    expect(specialRows[0]!.textContent).toContain('LEE');
    expect(specialRows[0]!.textContent).not.toContain('Rough aloft');
    expect(specialRows[1]!.querySelector('[aria-label="Wind off"]')?.textContent).toBe('!');
  });

  it('returns to the map at the searched launch and hour after a failed switch, sleep and retry', async () => {
    let clock = BASE_TIME_MS;
    const gfs = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000001', clock + 60_000);
    const icon = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000002', clock + 300_000, 'icon');
    const { validTime, id } = gfs.manifest.frames[3]!;
    const run = gfs.manifest.buildId;
    const site = searchSites([SITE], [], 'forclaz', { lat: 46, lon: 6 })[0]!.hits[0]!;
    const spot = { lat: site.lat, lon: site.lon };
    function frames(build: PinnedBuild) {
      const hour = build === gfs
        ? starHour(2.5, 'climb', STAR_FLAG_STORM, { 'wind-10m-u': 5, 'wind-10m-v': 0, 'wind-gust-10m': 9 })
        : starHour(4, 'climb', 0, { 'wind-10m-u': -5, 'wind-10m-v': 0, 'wind-gust-10m': 9 });
      return build.manifest.frames.map(frame => ({ ...(frame.id === id ? hour : starHour(1, 'climb')), ...frame }));
    }
    function openCard(search: string) {
      const { initial, query } = createStartup(search, null);
      const build = initial.intent.model === 'gfs' ? gfs : icon;
      const store = createPreviewStore(initial);
      const frame = frames(build).find(item => item.validTime === initial.intent.requestedTime)!;
      store.writer.forecast({ build, selectedFrame: frame.id });
      store.writer.point({ open: true, location: site.name, site: query.site ?? site, validMs: Date.parse(frame.validTime), card: pointCardValues(frame, build) });
      render(<PointCard view={store.view} commands={cardCommands} />, cardHost);
      const name = cardHost.querySelector<HTMLAnchorElement>('a.point-place-edit')!;
      expect(name.getAttribute('aria-label')).toBe(`${site.name}, open launch page`);
      expect(name.target).toBe('_blank');
      expect(cardHost.querySelectorAll('a[href^="/launches/"]')).toHaveLength(1);
      return parseLaunchRoute(name.pathname, name.search);
    }
    function expectWind(host: HTMLElement, build: PinnedBuild) {
      const east = build === icon;
      expect(host.querySelector('.rose-wedge')?.getAttribute('transform')).toBe(`rotate(${east ? 90 : 270}.0 32 32)`);
      expect(readSurface(host).ariaLabel).toBe(east ? 'Wind from the east, 18 km/h, gusts 33 (3h max)' : 'Wind from the west, 18 km/h, gusts 33 (instant)');
    }

    const route = openCard(`?model=gfs&run=${run}&t=${validTime}&units=metric`);
    expect(route).toMatchObject({ spot, model: 'gfs', run, validTime });
    expectWind(cardHost, gfs);
    const storm = readSurface(cardHost);
    expect(storm).toMatchObject({ ringHazard: true, starsText: '2½★', verdictLabel: 'Storm nearby' });
    render(null, cardHost);

    const pending = deferred<PinnedBuild>();
    mocks.catalog.mockResolvedValue(['gfs', 'icon'].map(model => ({ model, available: true })));
    mocks.run.mockResolvedValue(gfs);
    mocks.latest.mockReturnValue(pending.promise);
    mocks.seriesLoad.mockImplementation(async (build: PinnedBuild, _frame, { onProgress }) => {
      onProgress({ frames: frames(build) }, build.manifest.frames.length, false);
    });
    mountPage({ route, now: () => clock });
    await flushEffects();
    const map = () => host.querySelector<HTMLAnchorElement>('a.launch-map-btn')!;
    function expectRun(build: PinnedBuild, pinned: string | null) {
      expect(mocks.seriesLoad).toHaveBeenCalledWith(build, id, expect.anything(), 'day');
      expect(mocks.deckMount.mock.lastCall?.[2]).toBe(build);
      expect(map().pathname).toBe('/');
      expect(createStartup(map().search, null).query).toMatchObject({ site: spot, model: build.manifest.model, run: pinned, validTime });
      expectWind(host, build);
    }
    expect(mocks.run).toHaveBeenCalledWith('gfs', run, expect.anything());
    expectRun(gfs, run);
    expect(readSurface(host)).toEqual(storm);
    host.querySelector<HTMLButtonElement>('#point-rose')!.click();
    await flushEffects();
    expect(host.querySelector('#point-wind-ribbon')).not.toBeNull();

    const select = host.querySelector<HTMLSelectElement>('select[aria-label="Forecast model"]')!;
    select.value = 'icon';
    select.dispatchEvent(new win.Event('change', { bubbles: true }) as unknown as Event);
    await flushEffects();
    expectRun(gfs, run);
    expect(host.querySelector('.launch-summary[data-stale]')).not.toBeNull();
    expect(readSurface(host)).toMatchObject({ ringHazard: false, starsText: null, verdictLabel: null });
    expect(host.querySelector('#point-wind-ribbon')).toBeNull();
    pending.reject(new TypeError('offline'));
    await flushEffects();
    const alert = () => host.querySelector('[role="alert"]')!;
    expect(alert().textContent).toContain('ICON unavailable');
    expectRun(gfs, run);
    expect(readSurface(host)).toEqual(storm);

    clock += 120_000;
    vi.setSystemTime(clock);
    win.dispatchEvent(new win.Event('pageshow'));
    await flushEffects();
    expect(alert().textContent).toContain('Forecast expired');
    expect(host.querySelector('.point-rose, .point-hazard, .launch-time-dock, #point-wind-ribbon')).toBeNull();
    expect(map().hasAttribute('href')).toBe(false);
    expect(map().getAttribute('aria-disabled')).toBe('true');

    const retry = alert().querySelector('button')!;
    expect(retry.textContent).toBe('Retry');
    mocks.latest.mockResolvedValue(icon);
    retry.click();
    await flushEffects();
    expect(mocks.latest).toHaveBeenLastCalledWith('icon', expect.anything());
    expectRun(icon, null);
    const recovered = readSurface(host);
    expect(recovered).toMatchObject({ ringHazard: false, starsText: '4★', verdictLabel: 'Incomplete checks' });
    expect(openCard(map().search)).toMatchObject({ spot, model: 'icon', run: null, validTime });
    expectWind(cardHost, icon);
    expect(readSurface(cardHost)).toEqual(recovered);
  });

  it.each(cases)('matches data-hazard, aria-label, and status across LaunchPage and PointCard for $name', async ({ spec, expected }) => {
    const build = makeBuild();
    const frames = build.manifest.frames.map(manifestFrame => makeAssessedFrame(manifestFrame, spec));
    const values = pointCardValues(frames[0]!, build);

    const presentation = assessedHourPresentation({
      values,
      units: 'metric',
      sectors: SITE.wind,
      sectorsEstimated: SITE.windEstimated
    });
    expect(presentation.status).toBe(expected.status);
    expect(presentation.hazard).toBe(expected.ringHazard);
    expect(presentation.ariaLabel).toBe(expected.ariaLabel);

    const series: PointSeries = {
      model: build.manifest.model,
      buildId: build.manifest.buildId,
      point: { lat: SITE.lat, lon: SITE.lon },
      siteTerrain: 1200,
      frames
    } as unknown as PointSeries;

    mocks.latest.mockResolvedValue(build);
    mocks.seriesLoad.mockImplementation((_b: PinnedBuild | null, _fid: string | null, callbacks: { onProgress: (s: PointSeries, total: number, loading: boolean) => void }) => {
      callbacks.onProgress(series, frames.length, false);
      return Promise.resolve();
    });

    mountPage({ now: () => BASE_TIME_MS });
    await flushEffects();

    const store = createPreviewStore(createStartup('', null).initial);
    store.writer.point({
      open: true,
      location: SITE.name,
      elevationM: SITE.altitude,
      site: { lat: SITE.lat, lon: SITE.lon, altitude: SITE.altitude, wind: SITE.wind, windEstimated: SITE.windEstimated },
      card: values
    });
    render(<PointCard view={store.view} commands={cardCommands} />, cardHost);

    const launchSummary = host.querySelector<HTMLElement>('.launch-summary')!;
    const launchSurface = readSurface(launchSummary);
    const cardSurface = readSurface(cardHost);

    if (expected.verdictHazard) {
      const dock = host.querySelector<HTMLElement>('.launch-time-dock')!;
      for (const panel of [launchSummary, dock]) {
        const badge = panel.querySelector<HTMLElement>('summary.point-hazard')!;
        const cue = panel.querySelector<HTMLElement>('.point-cue')!;
        cue.scrollIntoView = vi.fn();
        badge.click();
        await flushEffects();
        expect(panel.querySelector('details[open] .point-cue')?.textContent).toContain('Gusts 33 km/h');
        if (panel === launchSummary) expect(cue.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
        else expect(cue.scrollIntoView).not.toHaveBeenCalled();
        badge.click();
        expect(panel.querySelector('details[open] .point-cue')).toBeNull();
      }
    }
    expect(launchSurface).toEqual(cardSurface);
    expect(launchSurface).toEqual({
      ringHazard: expected.ringHazard,
      ariaLabel: expected.ariaLabel,
      starsText: expected.starsText,
      verdictHazard: expected.verdictHazard,
      verdictLabel: expected.verdictLabel
    });
  });

  it('suppresses assessment status and hazard when suppressAssessment is true', () => {
    const build = makeBuild();
    const values = pointCardValues(makeAssessedFrame(build.manifest.frames[0]!, { stars: 2.5, factor: 'climb', flags: STAR_FLAG_STORM, wind: true }), build);

    const suppressed = assessedHourPresentation({
      values,
      units: 'metric',
      sectors: SITE.wind,
      sectorsEstimated: SITE.windEstimated,
      suppressAssessment: true
    });
    expect(suppressed.stars).toBeNull();
    expect(suppressed.status).toBeNull();
    expect(suppressed.hazard).toBe(false);
    expect(suppressed.ariaLabel).toBe('Wind from the west, 18 km/h, gusts 33 (instant)');
  });
});

describe('LaunchPage shared horizon timestamps (#687)', () => {
  const CYCLE_ISO = '2026-10-30T00:00:00.000Z';
  const CYCLE_MS = Date.parse(CYCLE_ISO);

  function buildFrames(hours: readonly number[]) {
    return hours.map((hour, index) => {
      const prevHour = index > 0 ? hours[index - 1]! : Math.max(0, hour - 1);
      return {
        id: `f${String(hour).padStart(3, '0')}`,
        validTime: new Date(CYCLE_MS + hour * 3_600_000).toISOString(),
        intervalStart: new Date(CYCLE_MS + prevHour * 3_600_000).toISOString(),
        intervalEnd: new Date(CYCLE_MS + hour * 3_600_000).toISOString()
      };
    });
  }

  // 40 map frames (1..24 hourly + 27..72 3-hourly) plus 3-hourly outlook tail through f168 (7 days).
  const GFS_HOURS = [
    ...Array.from({ length: 24 }, (_, i) => i + 1),
    ...Array.from({ length: 48 }, (_, i) => 27 + i * 3)
  ];
  const SHORT_HOURS = [
    ...Array.from({ length: 24 }, (_, i) => i + 1),
    ...Array.from({ length: 16 }, (_, i) => 27 + i * 3)
  ];

  function makeOutlookBuild(model: ModelId, hours: readonly number[], mapFrameCount: number): PinnedBuild {
    return fixtureBuild({
      model,
      buildId: `20261030T000000Z-00000000-0000-4000-8000-000000000${model === 'gfs' ? '101' : '102'}`,
      cycle: CYCLE_ISO,
      createdAt: new Date(BASE_TIME_MS - 3_600_000).toISOString(),
      expiresAt: new Date(BASE_TIME_MS + 3_600_000).toISOString(),
      frames: buildFrames(hours),
      mapFrameCount,
      layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate', 'star-rating']
    });
  }

  beforeEach(() => {
    win.history.replaceState(null, '', '/launches/annecy');
    mocks.sample.mockResolvedValue({
      frames: [{ layers: { 'star-rating': { status: 'valid', value: 3.5 } } }]
    });
  });

  const catalog = makeCatalog();
  catalog.named = () => [SITE, { ...SITE, name: 'Nearby', lat: SITE.lat + 0.01 }];
  const now = () => BASE_TIME_MS;
  const openHorizon = (route: LaunchRoute) => mountPage({ route, catalog, now });

  it('reveals the selected date locally and preserves a deliberate scroll within that day', async () => {
    const build = makeOutlookBuild('gfs', GFS_HOURS, 40);
    mocks.latest.mockResolvedValue(build);
    openHorizon(makeRoute({ validTime: build.manifest.frames[8]!.validTime }));
    await flushEffects();
    const strip = host.querySelector<HTMLElement>('.launch-dock-days')!;
    Object.defineProperties(strip, { scrollWidth: { value: 480 }, clientWidth: { value: 300 } });
    strip.getBoundingClientRect = () => new win.DOMRect(10, 0, 300, 40);
    strip.querySelectorAll('button').forEach((button, i) => {
      button.getBoundingClientRect = () => new win.DOMRect(10 + i * 60 - strip.scrollLeft, 0, 60, 40);
    });
    const frame = mocks.deckMount.mock.lastCall![3].onFrame;
    frame('f150');
    await flushEffects();
    expect(strip.scrollLeft).toBe(120);
    strip.scrollLeft = 45;
    frame('f153');
    await flushEffects();
    expect(strip.scrollLeft).toBe(45);
    frame('f009');
    await flushEffects();
    expect(strip.scrollLeft).toBe(0);
  });

  it('shows three consecutive local hours in imperial and stops at midnight', async () => {
    const build = makeOutlookBuild('gfs', GFS_HOURS, 40);
    mocks.latest.mockResolvedValue(build);
    mountPage({ route: makeRoute({ validTime: build.manifest.frames[8]!.validTime }), units: 'imperial' });
    await flushEffects();
    host.querySelector<HTMLButtonElement>('#point-rose')!.click();
    await flushEffects();
    const hours = () => [...host.querySelectorAll('.launch-wind-hours tbody th')].map(th => th.textContent!.slice(0, 5));
    expect(hours()).toEqual(['10:00', '11:00', '12:00']);
    expect(host.querySelector('.launch-wind-hours')!.textContent).toContain('– G12 mph');
    expect(host.querySelector('.launch-wind-hours')!.textContent).toContain('ft/min');
    mocks.deckMount.mock.lastCall![3].onFrame('f022');
    await flushEffects();
    expect(hours()).toEqual(['23:00']);
  });

  it.each([true, false])('keeps the GFS chart tail but only offers a live map link (fromDevice=%s)', async fromDevice => {
    const build = { ...makeOutlookBuild('gfs', GFS_HOURS, GFS_HOURS.length), fromDevice };
    const frame = build.manifest.frames.find(item => item.id === 'f132')!;
    mocks.catalog.mockResolvedValue([{ model: 'gfs', available: true }]);
    mocks.latest.mockResolvedValue(build);
    openHorizon(makeRoute({ model: 'gfs', validTime: frame.validTime, span: '3d' }));
    await flushEffects(6);
    expect(mocks.seriesLoad.mock.calls[0]![1]).toBe(frame.id);
    const link = host.querySelector('.launch-map-btn');
    expect(link).not.toBeNull();
    expect(link?.hasAttribute('href')).toBe(!fromDevice);
  });

  it('selects f132 beyond mapFrameCount = 40 for concrete ?model=gfs&t=<day-6-iso>, loads forecast horizon once, and keeps ?t= after 300 ms URL sync', async () => {
    const gfsBuild = makeOutlookBuild('gfs', GFS_HOURS, 40);
    const day6Frame = gfsBuild.manifest.frames.find(f => f.id === 'f132')!;
    expect(day6Frame).toBeDefined();

    win.history.replaceState(null, '', `/launches/annecy?model=gfs&t=${encodeURIComponent(day6Frame.validTime)}`);
    mocks.catalog.mockResolvedValue([{ model: 'gfs', available: true }]);
    mocks.latest.mockResolvedValue(gfsBuild);

    openHorizon(makeRoute({ model: 'gfs', validTime: day6Frame.validTime, span: '3d' }));
    await flushEffects(6);

    expect(mocks.seriesLoad).toHaveBeenCalledTimes(1);
    const [loadedBuild, loadedFrameId, , loadedHorizon] = mocks.seriesLoad.mock.calls[0]!;
    expect((loadedBuild as PinnedBuild).manifest.model).toBe('gfs');
    expect(loadedFrameId).toBe('f132');
    expect(loadedHorizon).toBe('forecast');
    expect(unavailableMap()).not.toBeNull();
    expect(host.querySelector('[role="alert"]')).toBeNull();

    // Advance past the 300 ms debounced URL sync and verify ?t= is preserved.
    await vi.advanceTimersByTimeAsync(400);
    expect(new URL(win.location.href).searchParams.get('t')).toBe(day6Frame.validTime);
  });

  it('resolves a covering 7-day point model in Auto (?t=<day-5-iso>, model omitted) when map-horizon Auto returns null', async () => {
    const iconEuBuild = makeOutlookBuild('icon-eu', SHORT_HOURS, 40);
    const gfsBuild = makeOutlookBuild('gfs', GFS_HOURS, 40);
    const day5Frame = gfsBuild.manifest.frames.find(f => f.id === 'f120')!;
    expect(day5Frame).toBeDefined();

    win.history.replaceState(null, '', `/launches/annecy?t=${encodeURIComponent(day5Frame.validTime)}`);
    mocks.catalog.mockResolvedValue([
      { model: 'icon-eu', available: true },
      { model: 'gfs', available: true }
    ]);
    mocks.resolveAutoBuild.mockResolvedValue(null);
    mocks.latest.mockImplementation((model: ModelId) => {
      if (model === 'icon-eu') return Promise.resolve(iconEuBuild);
      if (model === 'gfs') return Promise.resolve(gfsBuild);
      return Promise.reject(new Error(`unexpected model ${model}`));
    });

    openHorizon(makeRoute({ model: null, validTime: day5Frame.validTime, span: '3d' }));
    await flushEffects(6);

    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.textContent).not.toContain('Forecast unavailable');
    expect(mocks.sample).toHaveBeenCalledWith(
      gfsBuild,
      expect.objectContaining({
        lat: SITE.lat,
        lon: SITE.lon,
        layers: ['star-rating'],
        frames: ['f120']
      })
    );
    expect(mocks.seriesLoad).toHaveBeenCalledTimes(1);
    const [loadedBuild, loadedFrameId, , loadedHorizon] = mocks.seriesLoad.mock.calls[0]!;
    expect((loadedBuild as PinnedBuild).manifest.model).toBe('gfs');
    expect(loadedFrameId).toBe('f120');
    expect(loadedHorizon).toBe('forecast');

    await vi.advanceTimersByTimeAsync(400);
    expect(new URL(win.location.href).searchParams.get('t')).toBe(day5Frame.validTime);
  });

  it('skips a finer model whose native star-rating probe returns outside-domain in Auto point-horizon fallback', async () => {
    const iconEuBuild = makeOutlookBuild('icon-eu', GFS_HOURS, 40);
    const gfsBuild = makeOutlookBuild('gfs', GFS_HOURS, 40);
    const day5Frame = gfsBuild.manifest.frames.find(f => f.id === 'f120')!;

    mocks.catalog.mockResolvedValue([
      { model: 'icon-eu', available: true },
      { model: 'gfs', available: true }
    ]);
    mocks.resolveAutoBuild.mockResolvedValue(null);
    mocks.latest.mockImplementation((model: ModelId) => (
      model === 'icon-eu' ? Promise.resolve(iconEuBuild) : Promise.resolve(gfsBuild)
    ));
    mocks.sample.mockImplementation((build: PinnedBuild) => Promise.resolve({
      frames: [{
        layers: {
          'star-rating': {
            status: build.manifest.model === 'icon-eu' ? 'outside-domain' : 'valid',
            value: build.manifest.model === 'icon-eu' ? null : 3.5
          }
        }
      }]
    }));

    openHorizon(makeRoute({ model: null, validTime: day5Frame.validTime, span: '3d' }));
    await flushEffects(6);

    expect(host.querySelector('[role="alert"]')).toBeNull();
    const [loadedBuild, loadedFrameId, , loadedHorizon] = mocks.seriesLoad.mock.calls[0]!;
    expect((loadedBuild as PinnedBuild).manifest.model).toBe('gfs');
    expect(loadedFrameId).toBe('f120');
    expect(loadedHorizon).toBe('forecast');
  });

  const instant = (hour: number) => new Date(CYCLE_MS + hour * 3_600_000).toISOString();
  const offered = () => host.querySelector<HTMLButtonElement>('.launches-error-row button')!;
  const link = (selector: string) => new URL(host.querySelector<HTMLAnchorElement>(selector)!.href);
  const unavailableMap = () => host.querySelector('.launch-map-btn[aria-disabled="true"]:not([href])');

  it.each(['gfs', 'auto'])('keeps the %s outlook selected until the pilot returns to a mapped hour', async model => {
    const build = makeOutlookBuild('gfs', GFS_HOURS, 40);
    mocks.catalog.mockResolvedValue([{ model: 'gfs', available: true }]);
    mocks.latest.mockResolvedValue(build);
    mocks.resolveAutoBuild.mockResolvedValue({ build, frame: build.manifest.frames[39] });
    openHorizon(makeRoute({ model, validTime: instant(72) }));
    await flushEffects(8);
    const select = mocks.deckMount.mock.lastCall![3].onFrame;
    expect(link('.launch-map-btn').searchParams.get('t')).toBe(instant(72));
    for (const hour of [75, 132, 168]) {
      select(`f${String(hour).padStart(3, '0')}`);
      await flushEffects();
      expect(unavailableMap()).not.toBeNull();
      expect(link('.launch-nearby-chip').searchParams.get('t')).toBe(instant(hour));
      expect(link('.launch-back').searchParams.get('t')).toBe(instant(hour));
      expect(link('.launch-back').searchParams.get('map')).toBe('off');
      expect(host.querySelector('.launch-summary')).not.toBeNull();
    }
    select('f072');
    await flushEffects();
    expect(link('.launch-map-btn').searchParams.get('t')).toBe(instant(72));
    expect(link('.launch-back').searchParams.has('map')).toBe(false);
  });

  it.each(['gfs', null] as const)('offers the last hour on an out-of-range %s link and waits for consent', async model => {
    const build = makeOutlookBuild('gfs', GFS_HOURS, 40);
    const validTime = instant(216);
    win.history.replaceState(null, '', `/launches/annecy?${model ? 'model=gfs&' : ''}t=${validTime}`);
    mocks.catalog.mockResolvedValue([{ model: 'gfs', available: true }]);
    mocks.latest.mockResolvedValue(build);
    mocks.resolveAutoBuild.mockImplementation(async (_api, opts) => opts.validTimeMs === undefined ? { build, frame: build.manifest.frames[0] } : null);

    openHorizon(makeRoute({ model, validTime }));
    await flushEffects(8);
    expect(offered().textContent).toContain('-48 h');
    expect(host.querySelector('.launch-summary')).toBeNull();
    expect(host.querySelector('.launch-meta')?.textContent).not.toContain('☀');
    expect(mocks.seriesLoad).not.toHaveBeenCalled();
    expect(new URL(win.location.href).searchParams.get('t')).toBe(validTime);
    offered().click();
    await flushEffects(7);
    expect(mocks.seriesLoad.mock.calls[0]?.[1]).toBe('f168');
    expect(new URL(win.location.href).searchParams.get('t')).toBe(instant(168));
  });

  it.each([120, 10])('keeps requested f%s on GFS → regional → GFS and every share destination', async hour => {
    const validTime = instant(hour), gfs = makeOutlookBuild('gfs', GFS_HOURS, 40);
    const regional = makeOutlookBuild('icon-eu', [1, 8, 14, 72], 4);
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(win.navigator, 'clipboard', { value: { writeText }, configurable: true });
    mocks.catalog.mockResolvedValue([{ model: 'gfs', available: true }, { model: 'icon-eu', available: true }]);
    const pending = deferred<PinnedBuild>();
    mocks.latest.mockImplementation(async model => model === 'gfs' ? gfs : pending.promise);
    openHorizon(makeRoute({ model: 'gfs', validTime }));
    await flushEffects(8);
    const picker = host.querySelector<HTMLSelectElement>('[aria-label="Forecast model"]')!;
    const choose = (model: string) => {
      picker.value = model;
      picker.dispatchEvent(new win.Event('change') as unknown as Event);
      return flushEffects(7);
    };
    const before = win.location.href;
    await choose('icon-eu');
    expect(host.querySelector('.launch-time-dock')!.hasAttribute('inert')).toBe(true);
    win.document.dispatchEvent(new win.KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    expect(mocks.deckStep).not.toHaveBeenCalled();
    mocks.deckMount.mock.calls[0]![3].onFrame('f001');
    await flushEffects();
    if (hour === 120) expect(unavailableMap()).not.toBeNull();
    else expect(link('.launch-map-btn').searchParams.get('t')).toBe(validTime);
    mocks.compareClose.mockClear();
    mocks.compareRefresh.mockClear();
    pending.resolve(regional);
    await flushEffects();
    expect(mocks.compareClose).toHaveBeenCalled();
    expect(mocks.compareRefresh).not.toHaveBeenCalled();
    expect(offered().textContent).toContain(hour === 120 ? '-48 h' : '-2 h');
    host.querySelector<HTMLButtonElement>('[aria-label="Copy link"]')!.click();
    expect(unavailableMap()).not.toBeNull();
    for (const url of [link('.launch-nearby-chip'), new URL(writeText.mock.calls[0]![0])]) {
      expect(url.searchParams.get('t')).toBe(validTime);
      expect(url.searchParams.get('model')).toBe('icon-eu');
    }
    expect(win.location.href).toBe(before);
    await choose('gfs');
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(mocks.seriesLoad.mock.calls.at(-1)?.[1]).toBe(hour === 120 ? 'f120' : 'f010');
  });

  it.each([120, 216])('drops the previous forecast or offer at f%s on Back, including a failed request and Retry', async hour => {
    const pending = deferred<PinnedBuild>();
    const build = makeOutlookBuild('gfs', GFS_HOURS, 40);
    mocks.catalog.mockResolvedValue([{ model: 'gfs', available: true }]);
    mocks.latest.mockResolvedValueOnce(build).mockReturnValueOnce(pending.promise).mockResolvedValueOnce(build);
    openHorizon(makeRoute({ validTime: instant(hour) }));
    await flushEffects(7);
    expect(host.querySelector(hour === 120 ? '.launch-time-dock' : '.launches-error-row')).not.toBeNull();
    win.history.replaceState(null, '', `/launches/annecy?model=gfs&t=${instant(10)}`);
    openHorizon(makeRoute({ validTime: instant(10) }));
    await flushEffects(7);
    expect(host.querySelector('.launch-time-dock, .point-stars, [role="alert"]')).toBeNull();
    expect(link('.launch-nearby-chip').searchParams.get('t')).toBe(instant(10));
    pending.reject(new TypeError('Failed to fetch'));
    await flushEffects();
    expect(host.querySelector('.launch-time-dock, .point-stars')).toBeNull();
    expect(offered().textContent).toBe('Retry');
    offered().click();
    await flushEffects(7);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(mocks.seriesLoad.mock.calls.at(-1)?.[1]).toBe('f010');
    expect(link('.launch-map-btn').searchParams.get('t')).toBe(instant(10));
  });

  it('offers a later hour before a pinned run starts and reuses the pinned build', async () => {
    const build = makeOutlookBuild('gfs', SHORT_HOURS, 40);
    mocks.catalog.mockResolvedValue([{ model: 'gfs', available: true }]);
    mocks.run.mockResolvedValue(build);
    openHorizon(makeRoute({ run: 'pinned', validTime: instant(-1) }));
    await flushEffects(7);
    expect(offered().textContent).toContain('+2 h');
    offered().click();
    await flushEffects(7);
    expect(mocks.run).toHaveBeenCalledTimes(1);
    expect(mocks.latest).not.toHaveBeenCalled();
    expect(mocks.seriesLoad.mock.calls[0]?.[1]).toBe('f001');
    expect(link('.launch-map-btn').searchParams.get('run')).toBe('pinned');
  });

  it('keeps the expired-run notice alongside the closest available hour', async () => {
    mocks.catalog.mockResolvedValue([{ model: 'gfs', available: true }]);
    mocks.run.mockRejectedValueOnce(new ExpiredBuildError(CYCLE_ISO));
    mocks.latest.mockResolvedValue(makeOutlookBuild('gfs', SHORT_HOURS, 40));
    openHorizon(makeRoute({ run: 'old', validTime: instant(120) }));
    await flushEffects(7);
    const fallback = host.querySelector('.launch-meta .launch-fallback')!;
    expect(fallback.textContent).toBe('Linked run expired');
    expect(fallback.hasAttribute('title')).toBe(false);
    host.querySelector<HTMLButtonElement>('.launch-fallback button')!.click();
    await flushEffects();
    expect(host.querySelector('.launch-fallback')).toBeNull();
    expect(offered().textContent).toContain('-48 h');
    expect(unavailableMap()).not.toBeNull();
    expect(link('.launch-nearby-chip').searchParams.has('run')).toBe(false);
    expect(link('.launch-nearby-chip').searchParams.get('t')).toBe(instant(120));
  });
});

describe('LaunchPage site lookup', () => {
  it.each(['found', 'missing', 'failed', 'offline'])('opens a stored launch before the online lookup (%s)', async outcome => {
    const stored = { ...SITE, name: 'Stored launch' };
    mocks.hasPacks.mockReturnValue(true);
    mocks.savedLaunch.mockResolvedValue(stored);
    mocks.latest.mockResolvedValue(makeBuild());
    const catalog = makeCatalog();
    const result = deferred<Site | null | undefined>();
    const resolve = vi.spyOn(catalog, 'resolveSlug').mockReturnValue(result.promise);
    if (outcome === 'offline') Object.defineProperty(win.navigator, 'onLine', { value: false });
    mountPage({ catalog });
    await flushEffects();
    expect(readSaved).toHaveBeenCalledWith('annecy');
    expect(host.querySelector('h1')?.textContent).toBe(stored.name);
    expect(mocks.seriesLoad).toHaveBeenCalledOnce();
    if (outcome === 'offline') {
      expect(resolve).not.toHaveBeenCalled();
      return;
    }
    expect(resolve).toHaveBeenCalledWith('annecy');
    expect(mocks.savedLaunch).toHaveBeenCalledBefore(resolve);
    result.resolve(outcome === 'found' ? SITE : outcome === 'missing' ? null : undefined);
    await flushEffects();
    expect(host.querySelector('h1')?.textContent).toBe(outcome === 'found' ? SITE.name : stored.name);
    expect(mocks.seriesLoad).toHaveBeenCalledOnce();
  });

  it('ignores a late tile from the previous launch', async () => {
    const first = { ...SITE, name: 'First', lat: SITE.lat + 1 };
    const tile = deferred<readonly Site[]>();
    const catalog = makeCatalog();
    vi.spyOn(catalog, 'resolveSlug').mockResolvedValueOnce(first);
    vi.spyOn(catalog, 'loadTile').mockReturnValueOnce(tile.promise);
    vi.spyOn(catalog, 'launchAt').mockImplementation(point => point.lat === first.lat ? first : SITE);
    mocks.latest.mockResolvedValue(makeBuild());
    mountPage({ catalog, route: makeRoute({ slug: 'first' }) });
    await flushEffects();
    expect(host.querySelector('h1')?.textContent).toBe(first.name);
    expect(mocks.seriesLoad).toHaveBeenCalledOnce();
    mountPage({ catalog });
    await flushEffects();
    expect(host.querySelector('h1')?.textContent).toBe(SITE.name);
    tile.resolve([first]);
    await flushEffects();
    expect(host.querySelector('h1')?.textContent).toBe(SITE.name);
    expect(mocks.seriesLoad).toHaveBeenCalledTimes(2);
  });

  it('drops the opening lookup on unmount without requesting the tile or forecast', async () => {
    const lookup = deferred<Site>();
    const catalog = makeCatalog();
    const resolve = vi.spyOn(catalog, 'resolveSlug');
    const tile = vi.spyOn(catalog, 'loadTile');
    mountPage({ catalog, lookup: lookup.promise });
    await flushEffects();
    mountPage({ catalog, lookup: null });
    await flushEffects();
    expect(host.textContent).toContain('Loading launch');
    render(null, host);
    lookup.resolve(SITE);
    await flushEffects();
    expect(resolve).not.toHaveBeenCalled();
    expect(tile).not.toHaveBeenCalled();
    expect(mocks.latest).not.toHaveBeenCalled();
  });
});

describe('LaunchPage index load failure and retry (#688)', () => {
  const WOODSTOCK_WORLD = {
    regions: [['Virginia', 'US']],
    places: { name: [], lat: [], lon: [] },
    pge: {
      name: ['Woodstock'],
      lat: [Math.round(38.878 * 1e5)],
      lon: [Math.round(-78.445 * 1e5)],
      rg: [0],
      alt: [560]
    }
  };

  beforeEach(() => {
    mocks.useRealSlugIndex = true;
    win.history.replaceState(null, '', '/launches/us-virginia-woodstock');
  });

  const openSlug = (route: LaunchRoute, catalog: LaunchCatalog) => mountPage({ route, catalog, now: () => BASE_TIME_MS });

  it('shows the airspace box only while the map\'s airspace switch is on', async () => {
    mocks.airspaceAt.mockResolvedValue([{ tag: '?', kind: 'ctl', cls: '', floor: null, ceiling: null, unknown: true }]);
    mocks.latest.mockResolvedValue(makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000001', BASE_TIME_MS + 300_000));
    const open = async (fields: string | null) => {
      render(null, host);
      vi.stubGlobal('localStorage', win.localStorage);
      if (fields) win.localStorage.setItem('av.fields.v1', fields); else win.localStorage.clear();
      openSlug(makeRoute({ slug: 'us-virginia-woodstock', model: 'gfs', span: '1d' }), new LaunchCatalog(async () => WOODSTOCK_WORLD));
      await flushEffects();
      return host.querySelector('.point-airspace-badge');
    };
    expect(await open(null)).toBeNull();
    expect(mocks.airspaceAt).not.toHaveBeenCalled();
    expect(await open('{"more":{"airspace":true}}')).not.toBeNull();
    expect(mocks.airspaceAt).toHaveBeenCalledWith(38.878, -78.445);
  });

  it('starts Woodstock weather, tile and airspace from one shard before the world index arrives', async () => {
    vi.stubGlobal('localStorage', win.localStorage);
    win.localStorage.setItem('av.fields.v1', '{"more":{"airspace":true}}');
    const world = deferred<typeof WOODSTOCK_WORLD>();
    const slug = 'us-virginia-woodstock';
    const fetcher = vi.fn(async (url: string) => {
      if (url.endsWith('index.json')) return world.promise;
      if (url.includes('/slug-')) return { [slug]: [3887800, -7844500, 560, 'Woodstock', 'Virginia', 'US'] };
      return { pge: { ...WOODSTOCK_WORLD.pge, ref: [123], wind: [5] } };
    });
    const catalog = new LaunchCatalog(fetcher);
    mocks.latest.mockResolvedValue(makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000001', BASE_TIME_MS + 300_000));
    openSlug(makeRoute({ slug, model: 'gfs', span: '1d' }), catalog);
    await flushEffects();
    expect(fetcher.mock.calls.filter(([url]) => url.includes('/slug-'))).toHaveLength(1);
    expect(catalog.worldLoaded).toBe(false);
    expect(catalog.launchAt({ lat: 38.878, lon: -78.445 })?.ref).toBe(123);
    expect(mocks.catalog).toHaveBeenCalled();
    expect(mocks.airspaceAt).toHaveBeenCalledWith(38.878, -78.445);
    expect(mocks.seriesLoad).toHaveBeenCalledTimes(1);
    expect(host.querySelector('h1')?.textContent).toContain('Woodstock');
    // The tile's link joins the place line, so arriving after the slug moves no row under it.
    expect(host.querySelector<HTMLAnchorElement>('.launch-sub a')?.href).toBe('https://www.paraglidingearth.com/?site=123');
    expect(host.querySelector('.launch-meta a')).toBeNull();
    world.resolve(WOODSTOCK_WORLD);
    await flushEffects();
    expect(catalog.worldLoaded).toBe(true);
    expect(mocks.seriesLoad).toHaveBeenCalledTimes(1);
  });

  it('renders "Launch failed to load" with Retry when index.json fails, then resolves Woodstock on Retry with ?model=, ?run=, and ?t= intact', async () => {
    const pinnedRunId = '20261030T000000Z-00000000-0000-4000-8000-000000000001';
    const build = makeBuild(pinnedRunId, BASE_TIME_MS + 300_000, 'gfs');
    const targetFrame = build.manifest.frames[2]!;
    expect(targetFrame).toBeDefined();

    win.history.replaceState(
      null,
      '',
      `/launches/us-virginia-woodstock?model=gfs&run=${encodeURIComponent(pinnedRunId)}&t=${encodeURIComponent(targetFrame.validTime)}`
    );
    mocks.run.mockResolvedValue(build);

    let failIndex = true;
    const fetcher = vi.fn((url: string) => {
      if (url.endsWith('/index.json')) {
        return failIndex ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(WOODSTOCK_WORLD);
      }
      return Promise.reject(new Error('404'));
    });
    const catalog = new LaunchCatalog(fetcher);

    openSlug(
      makeRoute({
        slug: 'us-virginia-woodstock',
        model: 'gfs',
        run: pinnedRunId,
        validTime: targetFrame.validTime,
        span: '1d'
      }),
      catalog
    );
    await flushEffects();

    expect(catalog.worldLoaded).toBe(false);
    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Launch failed to load');
    expect(host.textContent).not.toContain('Launch not found');
    const retryBtn = alert?.querySelector<HTMLButtonElement>('button.launch-btn');
    expect(retryBtn?.textContent).toBe('Retry');
    expect(mocks.run).not.toHaveBeenCalled();

    // Allow the next index fetch to succeed and click Retry.
    failIndex = false;
    retryBtn!.click();
    await flushEffects(6);

    expect(catalog.worldLoaded).toBe(true);
    expect(host.querySelector('h1')?.textContent).toContain('Woodstock');
    expect(host.textContent).not.toContain('Launch failed to load');
    expect(host.textContent).not.toContain('Launch not found');
    expect(mocks.run).toHaveBeenCalledWith('gfs', pinnedRunId, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(mocks.seriesLoad).toHaveBeenCalledTimes(1);
    expect(mocks.seriesLoad.mock.calls[0]![1]).toBe(targetFrame.id);

    // Advance past the 300 ms debounced URL sync and confirm ?model=, ?run=, and ?t= are all preserved.
    await vi.advanceTimersByTimeAsync(400);
    const params = new URL(win.location.href).searchParams;
    expect(params.get('model')).toBe('gfs');
    expect(params.get('run')).toBe(pinnedRunId);
    expect(params.get('t')).toBe(targetFrame.validTime);
  });

  it('retries index resolution automatically when the browser fires online', async () => {
    const build = makeBuild();
    mocks.latest.mockResolvedValue(build);

    let failIndex = true;
    const catalog = new LaunchCatalog(url => {
      if (url.endsWith('/index.json')) {
        return failIndex ? Promise.reject(new TypeError('Failed to fetch')) : Promise.resolve(WOODSTOCK_WORLD);
      }
      return Promise.reject(new Error('404'));
    });

    openSlug(makeRoute({ slug: 'us-virginia-woodstock', model: 'gfs', span: '1d' }), catalog);
    await flushEffects();

    expect(catalog.worldLoaded).toBe(false);
    expect(host.textContent).toContain('Launch failed to load');

    failIndex = false;
    win.dispatchEvent(new win.Event('online'));
    await flushEffects(6);

    expect(catalog.worldLoaded).toBe(true);
    expect(host.querySelector('h1')?.textContent).toContain('Woodstock');
    expect(host.textContent).not.toContain('Launch failed to load');
  });

  it('keeps genuine unknown slugs rendering "Launch not found" when world index loads', async () => {
    const catalog = new LaunchCatalog(url => (
      url.endsWith('/index.json') ? Promise.resolve(WOODSTOCK_WORLD) : Promise.reject(new Error('404'))
    ));

    openSlug(makeRoute({ slug: 'us-virginia-does-not-exist', model: 'gfs', span: '1d' }), catalog);
    await flushEffects();

    expect(catalog.worldLoaded).toBe(true);
    expect(host.querySelector('h1')?.textContent).toBe('Launch not found');
    expect(host.textContent).not.toContain('Launch failed to load');
    expect(host.querySelector('a.launch-btn')?.textContent).toBe('Browse launches');
  });

  it('preserves /launches/@lat,lon coordinate resolution even when index.json fails', async () => {
    const build = makeBuild();
    mocks.latest.mockResolvedValue(build);

    const catalog = new LaunchCatalog(() => Promise.reject(new TypeError('Failed to fetch')));

    openSlug(
      makeRoute({
        slug: '@38.87800,-78.44500',
        spot: { lat: 38.878, lon: -78.445 },
        model: 'gfs',
        span: '1d'
      }),
      catalog
    );
    await flushEffects();

    expect(catalog.worldLoaded).toBe(false);
    expect(host.textContent).not.toContain('Launch failed to load');
    expect(host.textContent).not.toContain('Launch not found');
    expect(host.querySelector('section.launch-summary')).not.toBeNull();
  });

  it('exposes full data credits, Source, and Notices on /launches/<slug> including OSM sites without site.ref', async () => {
    mocks.airspaceTag = 'airspace-2026-12-14-7';
    const build = makeBuild();
    mocks.latest.mockResolvedValue(build);

    const osmWorld = {
      regions: [['Virginia', 'US']],
      places: { name: [], lat: [], lon: [] },
      osm: {
        name: ['Ridge Launch'],
        lat: [Math.round(38.878 * 1e5)],
        lon: [Math.round(-78.445 * 1e5)],
        rg: [0],
        alt: [560]
      }
    };
    const catalog = new LaunchCatalog(url => (
      url.endsWith('/index.json') ? Promise.resolve(osmWorld) : Promise.reject(new Error('404'))
    ));

    openSlug(makeRoute({ slug: 'us-virginia-ridge-launch', model: 'gfs', span: '1d' }), catalog);
    await flushEffects();

    expect(host.querySelector('h1')?.textContent).toContain('Ridge Launch');
    const credits = host.querySelector('.launch-display-credits');
    expect(credits).not.toBeNull();
    const text = credits!.textContent ?? '';
    expect(text).toContain('NOAA');
    expect(text).toContain('DWD (CC BY 4.0, modified)');
    expect(text).toContain('ECCC');
    expect(text).toContain('WRF');
    expect(text).toContain('Copernicus DEM GLO-90/30');
    expect(text).toContain('ParaglidingEarth (CC BY-SA 3.0)');
    expect(text).toContain('© OpenStreetMap contributors');
    expect(text).toContain('openAIP (CC BY-NC 4.0), 2026-12-14');

    const hrefs = Array.from(credits!.querySelectorAll<HTMLAnchorElement>('a')).map(a => a.getAttribute('href'));
    expect(hrefs).toEqual(expect.arrayContaining([
      'https://www.noaa.gov/',
      'https://opendata.dwd.de/',
      'https://creativecommons.org/licenses/by/4.0/',
      'https://eccc-msc.github.io/open-data/',
      'https://www2.mmm.ucar.edu/wrf/users/',
      'https://dataspace.copernicus.eu/explore-data/data-collections/copernicus-contributing-missions/collections-description/COP-DEM',
      'https://www.paragliding.earth/',
      'https://www.openstreetmap.org/copyright',
      'https://www.openaip.net/',
      'https://github.com/avlayers/av-layers',
      '/THIRD_PARTY_NOTICES.txt'
    ]));
  });

  it('exposes full data credits, Source, and Notices on /launches/@lat,lon', async () => {
    mocks.airspaceTag = 'airspace-2026-12-14-7';
    const build = makeBuild();
    mocks.latest.mockResolvedValue(build);

    const catalog = new LaunchCatalog(() => Promise.reject(new TypeError('Failed to fetch')));
    openSlug(
      makeRoute({
        slug: '@38.87800,-78.44500',
        spot: { lat: 38.878, lon: -78.445 },
        model: 'gfs',
        span: '1d'
      }),
      catalog
    );
    await flushEffects();

    const credits = host.querySelector('.launch-display-credits');
    expect(credits).not.toBeNull();
    const text = credits!.textContent ?? '';
    expect(text).toContain('DWD (CC BY 4.0, modified)');
    expect(text).toContain('ParaglidingEarth (CC BY-SA 3.0)');
    expect(text).toContain('© OpenStreetMap contributors');
    expect(text).toContain('openAIP (CC BY-NC 4.0), 2026-12-14');
    expect(text).toContain('Copernicus DEM GLO-90/30');
    expect(credits!.querySelector('a[href="https://github.com/avlayers/av-layers"]')).not.toBeNull();
    expect(credits!.querySelector('a[href="/THIRD_PARTY_NOTICES.txt"]')).not.toBeNull();
  });
});

describe('LaunchPage Copy link canonical URL (#694)', () => {
  async function flushMicrotasks(turns = 6): Promise<void> {
    for (let i = 0; i < turns; i++) await Promise.resolve();
  }

  function latestOnFrame(): (id: string) => void {
    const refreshCall = mocks.deckRefresh.mock.calls.at(-1);
    const mountCall = mocks.deckMount.mock.calls.at(-1);
    const opts = (refreshCall
      ? refreshCall[1]
      : mountCall?.[3]) as { onFrame: (id: string) => void } | undefined;
    expect(opts?.onFrame).toBeTypeOf('function');
    return opts!.onFrame;
  }

  it.each(['denied', 'missing'])('offers the selected link and restores focus when clipboard access is %s', async reason => {
    const build = makeBuild(), validTime = build.manifest.frames[1]!.validTime;
    mocks.latest.mockResolvedValue(build);
    mountPage({ route: makeRoute({ model: 'gfs', span: '1d', validTime }) });
    await flushEffects(6);
    if (reason === 'missing') Object.defineProperty(win.navigator, 'clipboard', { value: undefined, configurable: true });
    else clipboardWrite.mockRejectedValueOnce(new Error('Denied'));
    copyButton().click();
    await flushMicrotasks();
    const input = host.querySelector<HTMLInputElement>('.launch-copy input')!;
    expect(host.querySelector('.launch-copy')?.textContent).toContain("Couldn't copy");
    expect(new URL(input.value).searchParams.get('t')).toBe(validTime);
    expect(document.activeElement).toBe(input);
    copyButton().focus();
    copyButton().click();
    await flushMicrotasks();
    if (reason === 'denied') {
      expect(host.querySelector('[aria-label="Link copied"]')).toBeTruthy();
      expect(host.querySelector('.launch-copy')).toBeNull();
      return;
    }
    expect(document.activeElement).toBe(input);
    host.querySelector<HTMLButtonElement>('.launch-copy button')!.click();
    await flushMicrotasks();
    expect(document.activeElement).toBe(copyButton());
    expect(host.querySelector('.launch-copy')).toBeNull();
  });

  it('ignores a late clipboard denial for a previous hour and keeps the deck mounted', async () => {
    const build = makeBuild();
    const [before, after] = build.manifest.frames;
    const copy = deferred<void>();
    clipboardWrite.mockReturnValueOnce(copy.promise);
    mocks.latest.mockResolvedValue(build);
    mountPage({ route: makeRoute({ model: 'gfs', span: '1d', validTime: before!.validTime }) });
    await flushEffects(6);
    copyButton().click();
    expect(clipboardWrite).toHaveBeenCalledOnce();
    latestOnFrame()(after!.id);
    await flushMicrotasks();
    copy.reject(new Error('Denied'));
    await flushMicrotasks();
    expect(host.querySelector('.launch-copy')).toBeNull();
    expect(mocks.deckMount).toHaveBeenCalledOnce();
    expect(mocks.deckDispose).not.toHaveBeenCalled();
    render(null, host);
    await flushEffects();
    expect(mocks.deckDispose).toHaveBeenCalledOnce();
  });

  it('copies the newly displayed hour canonical URL matching mapHref at 0 ms and 100 ms before the 300 ms debounce fires, and flushes replaceState', async () => {
    const build = makeBuild();
    const [frame0, frame1, frame2] = build.manifest.frames;
    expect(frame0).toBeDefined();
    expect(frame1).toBeDefined();
    expect(frame2).toBeDefined();

    mocks.latest.mockResolvedValue(build);
    mountPage({ route: makeRoute({ model: 'gfs', span: '1d', validTime: frame0!.validTime }) });
    await flushEffects(6);

    expect(new URL(win.location.href).searchParams.get('t')).toBe(frame0!.validTime);

    const replaceSpy = vi.spyOn(win.history, 'replaceState');

    // Select frame1 via onFrame and click Copy link immediately at 0 ms (before the 300 ms debounce timer fires).
    latestOnFrame()(frame1!.id);
    await flushMicrotasks();

    expect(replaceSpy).not.toHaveBeenCalled();
    expect(new URL(win.location.href).searchParams.get('t')).toBe(frame0!.validTime);

    const mapT1 = new URL(mapLink().getAttribute('href')!, win.location.origin).searchParams.get('t');
    expect(mapT1).toBe(frame1!.validTime);

    copyButton().click();
    await flushMicrotasks();

    expect(clipboardWrite).toHaveBeenCalledTimes(1);
    const copied1 = new URL(clipboardWrite.mock.calls[0]![0]);
    expect(copied1.origin).toBe(win.location.origin);
    expect(copied1.pathname).toBe('/launches/annecy');
    expect(copied1.searchParams.get('t')).toBe(frame1!.validTime);
    expect(copied1.searchParams.get('t')).toBe(mapT1);
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(new URL(win.location.href).searchParams.get('t')).toBe(frame1!.validTime);

    // Select frame2 via onFrame, advance 100 ms (< 300 ms debounce), and click Copy link.
    replaceSpy.mockClear();
    latestOnFrame()(frame2!.id);
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(100);

    expect(replaceSpy).not.toHaveBeenCalled();
    expect(new URL(win.location.href).searchParams.get('t')).toBe(frame1!.validTime);

    const mapT2 = new URL(mapLink().getAttribute('href')!, win.location.origin).searchParams.get('t');
    expect(mapT2).toBe(frame2!.validTime);

    copyButton().click();
    await flushMicrotasks();

    expect(clipboardWrite).toHaveBeenCalledTimes(2);
    const copied2 = new URL(clipboardWrite.mock.calls[1]![0]);
    expect(copied2.origin).toBe(win.location.origin);
    expect(copied2.pathname).toBe('/launches/annecy');
    expect(copied2.searchParams.get('t')).toBe(frame2!.validTime);
    expect(copied2.searchParams.get('t')).toBe(mapT2);
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(new URL(win.location.href).searchParams.get('t')).toBe(frame2!.validTime);

    // Letting the 300 ms timer fire afterwards is a no-op since location is already in sync.
    await vi.advanceTimersByTimeAsync(300);
    expect(replaceSpy).toHaveBeenCalledTimes(1);
  });

  it('still copies the newly displayed hour canonical URL matching mapHref when history.replaceState throws', async () => {
    const build = makeBuild();
    const [frame0, frame1] = build.manifest.frames;
    expect(frame0).toBeDefined();
    expect(frame1).toBeDefined();

    mocks.latest.mockResolvedValue(build);
    mountPage({ route: makeRoute({ model: 'gfs', span: '1d', validTime: frame0!.validTime }) });
    await flushEffects(6);

    expect(new URL(win.location.href).searchParams.get('t')).toBe(frame0!.validTime);

    const replaceSpy = vi.spyOn(win.history, 'replaceState').mockImplementation(() => {
      throw new Error('Safari replaceState rate limit');
    });

    latestOnFrame()(frame1!.id);
    await flushMicrotasks();

    const mapT1 = new URL(mapLink().getAttribute('href')!, win.location.origin).searchParams.get('t');
    expect(mapT1).toBe(frame1!.validTime);

    copyButton().click();
    await flushMicrotasks();

    // replaceState threw so window.location.href stays stale, but clipboard receives the canonical URL.
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(new URL(win.location.href).searchParams.get('t')).toBe(frame0!.validTime);
    expect(clipboardWrite).toHaveBeenCalledTimes(1);
    const copied = new URL(clipboardWrite.mock.calls[0]![0]);
    expect(copied.origin).toBe(win.location.origin);
    expect(copied.pathname).toBe('/launches/annecy');
    expect(copied.searchParams.get('t')).toBe(frame1!.validTime);
    expect(copied.searchParams.get('t')).toBe(mapT1);

    // Flush pending Preact effects and debounce timer (still throwing) cleanly before unmount.
    await vi.advanceTimersByTimeAsync(400);
    expect(new URL(win.location.href).searchParams.get('t')).toBe(frame0!.validTime);
  });

  it('preserves the 300 ms debounce on window.history.replaceState when scrubbing hours', async () => {
    const build = makeBuild();
    const [frame0, frame1, frame2] = build.manifest.frames;
    mocks.latest.mockResolvedValue(build);
    mountPage({ route: makeRoute({ model: 'gfs', span: '1d', validTime: frame0!.validTime }) });
    await flushEffects(6);

    const replaceSpy = vi.spyOn(win.history, 'replaceState');

    latestOnFrame()(frame1!.id);
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(150);
    expect(replaceSpy).not.toHaveBeenCalled();

    latestOnFrame()(frame2!.id);
    await flushMicrotasks();
    await vi.advanceTimersByTimeAsync(200);
    expect(replaceSpy).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(200);
    expect(replaceSpy).toHaveBeenCalledTimes(1);
    expect(new URL(win.location.href).searchParams.get('t')).toBe(frame2!.validTime);
  });
});

describe('Launch titles and links', () => {
  beforeEach(() => { win.history.replaceState(null, '', '/launches/annecy?model=gfs&units=imperial'); });

  it('titles the launch and keeps imperial units out of its links', async () => {
    const build = makeBuild();
    mocks.latest.mockResolvedValue(build);

    mountPage({ units: 'imperial' });

    await flushEffects();
    await vi.advanceTimersByTimeAsync(400);

    expect(document.title).toBe(`${SITE.name} · AV Layers`);
    expect(new URL(win.location.href).searchParams.has('units')).toBe(false);
    expect(host.querySelector<HTMLAnchorElement>('a.launch-map-btn')?.getAttribute('href')).not.toContain('units=');
    expect(host.querySelector<HTMLAnchorElement>('a.launch-back')?.getAttribute('href')).not.toContain('units=');
  });

  it('matches the directory title to the shell and keeps imperial units out of its links', async () => {
    win.history.replaceState(null, '', '/launches?country=FR&units=imperial');
    const catalog = {
      worldLoaded: true,
      resolveSlug: async () => SITE,
      loadWorld: () => Promise.resolve(),
      loadTile: () => Promise.resolve(),
      at: () => SITE,
      launchAt: () => SITE,
      named: () => [{ ...SITE, country: 'FR' }],
      places: () => []
    } as unknown as LaunchCatalog;

    render(
      <LaunchDirectory
        catalog={catalog}
        savedPlaces={[]}
        route={parseLaunchRoute('/launches', '?country=FR')}
        theme="classic"
        wgTheme="navy"
        units="imperial"
        onThemeChange={() => {}}
        onWgThemeChange={() => {}}
        onUnitsChange={() => {}}
        onNavigate={() => {}}
      />,
      host
    );

    await flushEffects();
    await vi.advanceTimersByTimeAsync(350);

    expect(document.title).toBe('Launches · AV Layers');
    expect(new URL(win.location.href).searchParams.has('units')).toBe(false);
    expect(host.querySelector<HTMLAnchorElement>('a.launch-map-btn')?.getAttribute('href')).not.toContain('units=');
    expect(host.querySelector<HTMLAnchorElement>('a.launch-card-link')?.getAttribute('href')).not.toContain('units=');
    expect(host.querySelector<HTMLAnchorElement>('a.launch-card-map')?.getAttribute('href')).not.toContain('units=');
  });
});

describe('LaunchPage Peak shortcut', () => {
  function makeSeriesFromStars(
    build: PinnedBuild,
    starForFrame: (frameId: string) => number | 'hazard' | 'unavailable'
  ): PointSeries {
    return {
      model: build.manifest.model,
      buildId: build.manifest.buildId,
      point: { lat: SITE.lat, lon: SITE.lon },
      siteTerrain: 1200,
      frames: build.manifest.frames.map(frame => {
        const stars = starForFrame(frame.id);
        return {
          ...starHour(
            stars,
            stars === 'hazard' ? 'gusts' : stars === 'unavailable' ? null : 'climb',
            0,
            {
              'usable-lift-agl': stars === 'unavailable' ? null : 1200,
              'usable-lift-msl': stars === 'unavailable' ? null : 2400,
              'thermal-velocity': typeof stars === 'number' && stars >= 0.5 ? 1.5 : 0,
              'wind-speed-10m': 3.5,
              'wind-gust-10m': stars === 'hazard' ? 15 : 5.0
            }
          ),
          id: frame.id,
          validTime: frame.validTime,
          intervalStart: frame.intervalStart,
          intervalEnd: frame.intervalEnd
        };
      })
    } as unknown as PointSeries;
  }

  function mountWithSeries(build: PinnedBuild, series: PointSeries, validTime: string) {
    mocks.latest.mockResolvedValue(build);
    mocks.seriesLoad.mockImplementation(async (_, _id, { onProgress }) => onProgress(series, build.manifest.frames.length, false));
    mountPage({ route: makeRoute({ validTime }) });
  }

  it('keeps the hazard dot swatch on the day chip while omitting Peak when all 06..21 frames are hazard', async () => {
    const build = makeBuild();
    const middayFrame = build.manifest.frames.find(f => f.id === 'f012')!;
    const series = makeSeriesFromStars(build, () => 'hazard');

    mountWithSeries(build, series, middayFrame.validTime);
    await flushEffects();

    const activeDayBtn = host.querySelector<HTMLButtonElement>('button.launch-day-btn[aria-pressed="true"]');
    expect(activeDayBtn).not.toBeNull();
    const dot = activeDayBtn?.querySelector<HTMLElement>('.launch-day-dot');
    expect(dot).not.toBeNull();
    expect(dot?.style.getPropertyValue('--swatch-bg')).toBe(starSwatch('hazard', bandSwatches('stone')));
    expect(activeDayBtn?.querySelector('.launch-day-stars')).toBeNull();
    expect(host.querySelector('button.launch-peak-btn')).toBeNull();
  });

  it.each([
    ['all zero-star', () => 0 as const],
    ['all null-star', () => 'unavailable' as const],
    ['mixed zero and null', (id: string) => (id === 'f006' || id === 'f012' ? 0 : 'unavailable')]
  ] as const)('omits Peak when all 06..21 frames have %s ratings', async (_label, starForFrame) => {
    const build = makeBuild();
    const middayFrame = build.manifest.frames.find(f => f.id === 'f012')!;
    const series = makeSeriesFromStars(build, starForFrame);

    mountWithSeries(build, series, middayFrame.validTime);
    await flushEffects();

    expect(host.querySelector('button.launch-day-btn[aria-pressed="true"]')).not.toBeNull();
    expect(host.querySelector('button.launch-peak-btn')).toBeNull();
  });

  it('jumps to the 1★ hour when clicking Peak on a day with one 1★ hour alongside hazard hours', async () => {
    const build = makeBuild();
    const morningFrame = build.manifest.frames.find(f => f.id === 'f009')!;
    const ratedFrame = build.manifest.frames.find(f => f.id === 'f015')!;
    const series = makeSeriesFromStars(build, id => (id === ratedFrame.id ? 1 : 'hazard'));

    mountWithSeries(build, series, morningFrame.validTime);
    await flushEffects();

    const peakBtn = host.querySelector<HTMLButtonElement>('button.launch-peak-btn');
    expect(peakBtn).not.toBeNull();
    expect(peakBtn?.textContent).toBe('Peak');

    peakBtn!.click();
    await flushEffects();

    const mapHref = host.querySelector<HTMLAnchorElement>('a.launch-map-btn')?.getAttribute('href');
    expect(new URL(mapHref!, win.location.origin).searchParams.get('t')).toBe(ratedFrame.validTime);
    expect(host.querySelector('section.launch-summary')?.textContent).toContain('1★');
    expect(host.querySelector('button.launch-peak-btn')).toBeNull();
  });

  it('excludes unchecked hours from DayStrip windows and prefers checked hours for Peak (#577)', async () => {
    const build = makeBuild();
    const morningFrame = build.manifest.frames.find(f => f.id === 'f009')!;
    const uncheckedNoon = build.manifest.frames.find(f => f.id === 'f012')!;
    const checkedAfternoon = build.manifest.frames.find(f => f.id === 'f015')!;
    const completeRaw = { 'wind-gust-10m': 4, 'precip-rate': 0, 'cape-jkg': 100, 'storm-level': 0 };
    const frames = build.manifest.frames.map(f => {
      if (f.id === uncheckedNoon.id) {
        // 3★ hour with missing wind-profile check bit (STAR_CHECK_WIND_PROFILE_MISSING = 8 << 8 = 2048): unchecked!
        const base = starHour(3, 'climb', 0, completeRaw);
        return { ...base, id: f.id, validTime: f.validTime, intervalStart: f.intervalStart, intervalEnd: f.intervalEnd,
          layers: { ...base.layers, 'star-rating-reason': { status: 'valid', value: (base.layers['star-rating-reason']!.value as number) | (8 << 8), support: 0, interpolated: false, surfaceId: 'gfs-native' } } };
      }
      if (f.id === checkedAfternoon.id) {
        const base = starHour(2, 'climb', 0, completeRaw);
        return { ...base, id: f.id, validTime: f.validTime, intervalStart: f.intervalStart, intervalEnd: f.intervalEnd };
      }
      const base = starHour(1, 'climb', 0, completeRaw);
      return { ...base, id: f.id, validTime: f.validTime, intervalStart: f.intervalStart, intervalEnd: f.intervalEnd };
    });
    const series: PointSeries = { model: 'gfs', buildId: build.manifest.buildId, point: { lat: SITE.lat, lon: SITE.lon }, siteTerrain: 1200, frames } as unknown as PointSeries;

    mountWithSeries(build, series, morningFrame.validTime);
    await flushEffects();

    // Unchecked 3★ noon must NOT create a green DayStrip window.
    expect(host.querySelectorAll('.point-day-window')).toHaveLength(0);
    // Peak prefers checked 2★ afternoon over unchecked 3★ noon.
    const peakBtn = host.querySelector<HTMLButtonElement>('button.launch-peak-btn')!;
    expect(peakBtn.hasAttribute('data-unchecked')).toBe(false);
    peakBtn.click();
    await flushEffects();
    const mapHref = host.querySelector<HTMLAnchorElement>('a.launch-map-btn')?.getAttribute('href');
    expect(new URL(mapHref!, win.location.origin).searchParams.get('t')).toBe(checkedAfternoon.validTime);
  });

  it('excludes 1★ storm-ring hours from uncheckedPeak and Peak while keeping the 1★ DayStrip swatch (#935)', async () => {
    const build = makeBuild();
    const morningFrame = build.manifest.frames.find(f => f.id === 'f009')!;
    const ringFrame = build.manifest.frames.find(f => f.id === 'f012')!;
    const hazardFrame = build.manifest.frames.find(f => f.id === 'f015')!;
    const completeRaw = { 'wind-gust-10m': 4, 'precip-rate': 0, 'cape-jkg': 100, 'storm-level': 0 };
    const frames = build.manifest.frames.map(f => {
      const base = f.id === ringFrame.id
        ? starHour(1, 'storm-nearby', STAR_FLAG_STORM, completeRaw)
        : f.id === hazardFrame.id
          ? starHour('hazard', 'storm', 0, { ...completeRaw, 'storm-level': 3 })
          : starHour(0, 'climb', 0, completeRaw);
      return { ...base, id: f.id, validTime: f.validTime, intervalStart: f.intervalStart, intervalEnd: f.intervalEnd };
    });
    const series: PointSeries = { model: 'gfs', buildId: build.manifest.buildId, point: { lat: SITE.lat, lon: SITE.lon }, siteTerrain: 1200, frames } as unknown as PointSeries;

    mountWithSeries(build, series, morningFrame.validTime);
    await flushEffects();

    // Day chip shows no `1★?` and Peak does not appear to jump to the storm-ring hour.
    const activeDayBtn = host.querySelector<HTMLButtonElement>('button.launch-day-btn[aria-pressed="true"]');
    expect(activeDayBtn).not.toBeNull();
    expect(activeDayBtn?.querySelector('.launch-day-stars')).toBeNull();
    expect(activeDayBtn?.hasAttribute('data-unchecked')).toBe(false);
    expect(host.querySelector('button.launch-peak-btn')).toBeNull();

    // DayStrip still draws the 1★ swatch at the storm-ring hour (12Z = 13:00 CET -> cell index 13 - 6 = 7).
    const cells = host.querySelectorAll<HTMLElement>('.point-day-cell');
    expect(cells[7]?.style.getPropertyValue('--swatch-bg')).toBe(starSwatch(1, bandSwatches('stone')));
  });

  it('reads a day with only storm-ring and hazard hours as hazard without 1★? or Peak (#935)', async () => {
    const build = makeBuild();
    const middayFrame = build.manifest.frames.find(f => f.id === 'f012')!;
    const completeRaw = { 'wind-gust-10m': 4, 'precip-rate': 0, 'cape-jkg': 100, 'storm-level': 0 };
    const frames = build.manifest.frames.map(f => {
      const base = f.id === middayFrame.id
        ? starHour(1, 'storm-nearby', STAR_FLAG_STORM, completeRaw)
        : starHour('hazard', 'storm', 0, { ...completeRaw, 'storm-level': 3 });
      return { ...base, id: f.id, validTime: f.validTime, intervalStart: f.intervalStart, intervalEnd: f.intervalEnd };
    });
    const series: PointSeries = { model: 'gfs', buildId: build.manifest.buildId, point: { lat: SITE.lat, lon: SITE.lon }, siteTerrain: 1200, frames } as unknown as PointSeries;

    mountWithSeries(build, series, middayFrame.validTime);
    await flushEffects();

    const activeDayBtn = host.querySelector<HTMLButtonElement>('button.launch-day-btn[aria-pressed="true"]');
    expect(activeDayBtn?.querySelector('.launch-day-stars')).toBeNull();
    expect(activeDayBtn?.querySelector<HTMLElement>('.launch-day-dot')?.style.getPropertyValue('--swatch-bg')).toBe(starSwatch('hazard', bandSwatches('stone')));
    expect(host.querySelector('button.launch-peak-btn')).toBeNull();
  });

  it('marks mixed hazard days on the day chip: hatched dot when peak is below ½★, stars plus warn glyph otherwise (#1938)', async () => {
    const build = makeBuild();
    const morningFrame = build.manifest.frames.find(f => f.id === 'f009')!;
    const ratedFrame = build.manifest.frames.find(f => f.id === 'f012')!;
    const hazardSwatch = starSwatch('hazard', bandSwatches('stone'));

    // Hazard + clean 0★ -> hatched dot, no stars, no warn glyph, spoken hazard.
    mountWithSeries(build, makeSeriesFromStars(build, id => (id === ratedFrame.id ? 0 : 'hazard')), morningFrame.validTime);
    await flushEffects();
    let activeDayBtn = host.querySelector<HTMLButtonElement>('button.launch-day-btn[aria-pressed="true"]')!;
    expect(activeDayBtn.hasAttribute('data-hazard')).toBe(true);
    expect(activeDayBtn.querySelector<HTMLElement>('.launch-day-dot')?.style.getPropertyValue('--swatch-bg')).toBe(hazardSwatch);
    expect(activeDayBtn.querySelector('.launch-day-stars')).toBeNull();
    expect(activeDayBtn.querySelector('.launch-day-hazard')).toBeNull();
    expect(activeDayBtn.querySelector('.sr-only')?.textContent).toBe(', hazard');
    expect(host.querySelector('button.launch-peak-btn')).toBeNull();

    // Hazard + clean 3★ -> 3★ dot + 3★ text + warn glyph + spoken hazard; Peak still targets the 3★ hour.
    const completeRaw = { 'wind-gust-10m': 4, 'precip-rate': 0, 'cape-jkg': 100, 'storm-level': 0 };
    const cleanMixedSeries: PointSeries = {
      model: 'gfs', buildId: build.manifest.buildId, point: { lat: SITE.lat, lon: SITE.lon }, siteTerrain: 1200,
      frames: build.manifest.frames.map(f => {
        const base = f.id === ratedFrame.id
          ? starHour(3, 'climb', 0, completeRaw)
          : starHour('hazard', 'storm', 0, { ...completeRaw, 'storm-level': 3 });
        return { ...base, id: f.id, validTime: f.validTime, intervalStart: f.intervalStart, intervalEnd: f.intervalEnd };
      })
    } as unknown as PointSeries;
    render(null, host);
    mountWithSeries(build, cleanMixedSeries, morningFrame.validTime);
    await flushEffects();
    activeDayBtn = host.querySelector<HTMLButtonElement>('button.launch-day-btn[aria-pressed="true"]')!;
    expect(activeDayBtn.hasAttribute('data-hazard')).toBe(true);
    expect(activeDayBtn.querySelector<HTMLElement>('.launch-day-dot')?.style.getPropertyValue('--swatch-bg')).toBe(starSwatch(3, bandSwatches('stone')));
    expect(activeDayBtn.querySelector('.launch-day-stars [aria-hidden="true"]')?.textContent).toBe('3★');
    expect(activeDayBtn.querySelector('.launch-day-stars .sr-only')?.textContent).toBe(', 3 stars, hazard');
    expect(activeDayBtn.querySelector('.launch-day-hazard')).not.toBeNull();
    expect(host.querySelector('button.launch-peak-btn')).not.toBeNull();

    // All clean 0★ -> no dot, no stars, no warn glyph, no data-hazard.
    render(null, host);
    mountWithSeries(build, makeSeriesFromStars(build, () => 0), morningFrame.validTime);
    await flushEffects();
    activeDayBtn = host.querySelector<HTMLButtonElement>('button.launch-day-btn[aria-pressed="true"]')!;
    expect(activeDayBtn.hasAttribute('data-hazard')).toBe(false);
    expect(activeDayBtn.querySelector('.launch-day-dot')).toBeNull();
    expect(activeDayBtn.querySelector('.launch-day-stars')).toBeNull();
    expect(activeDayBtn.querySelector('.launch-day-hazard')).toBeNull();
  });
});

describe('LaunchPage selected hour', () => {
  const TMA_D: ChartAirspace = {
    tag: 'TMA GENEVE D FL065–FL115',
    kind: 'ctl',
    cls: 'D',
    floor: { m: 1981, fl: 65, text: 'FL065' },
    ceiling: { m: 3505, fl: 115, text: 'FL115' }
  };

  const RADIO_RMZ: ChartAirspace = {
    tag: 'RMZ ANNECY SFC–3500',
    kind: 'radio',
    cls: '',
    floor: null,
    ceiling: { m: 1067, text: '3500' }
  };

  beforeEach(() => {
    win.localStorage.setItem('av.fields.v1', '{"more":{"airspace":true}}');
    vi.stubGlobal('localStorage', win.localStorage);
    mocks.seriesLoad.mockImplementation((build: PinnedBuild | null, _frameId: string | null, callbacks: { onProgress: (series: PointSeries, total: number, loading: boolean) => void }) => {
      if (build) {
        callbacks.onProgress(
          { ...makeSeries(build), siteTerrain: { status: 'valid', elevationM: 1200, source: 'dem' } } as unknown as PointSeries,
          build.manifest.frames.length,
          false
        );
      }
      return Promise.resolve();
    });
  });

  it('reveals terrain above the time dock on open and when model ground arrives', async () => {
    const build = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000001', BASE_TIME_MS + 300_000);
    mocks.latest.mockResolvedValue(build);
    mountPage();
    await flushEffects();

    const panel = host.querySelector<HTMLElement>('#launch-terrain')!;
    panel.scrollIntoView = vi.fn();
    const details = panel.closest('details')!;
    details.open = true;
    await flushEffects();
    expect(panel.scrollIntoView).toHaveBeenCalledWith({ block: 'nearest' });
    expect(panel.textContent).not.toContain('Model ground');

    const series = makeSeries(build);
    const profile = { modelTerrainM: 1100, surfacePressureHpa: null, status: 'unavailable', levels: [] };
    mocks.seriesLoad.mock.calls[0]![2].onProgress({
      ...series, siteTerrain: { status: 'valid', elevationM: 1200, source: 'dem' },
      frames: series.frames.map(frame => ({ ...frame, profile }))
    }, series.frames.length, false);
    await flushEffects();
    expect(panel.textContent).toContain('Model ground');
    expect(panel.scrollIntoView).toHaveBeenCalledTimes(2);
    details.open = false;
    await flushEffects();
    expect(panel.scrollIntoView).toHaveBeenCalledTimes(2);
  });

  it('renders ? badge on LaunchPage summary when airspaceAt rejects, then retries on online and updates summary', async () => {
    const build = makeBuild();
    mocks.latest.mockResolvedValue(build);
    mocks.airspaceAt
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce([TMA_D]);

    mountPage();
    await flushEffects();

    const unknownBadge = host.querySelector('.launch-summary .point-airspace');
    expect(unknownBadge).not.toBeNull();
    expect(unknownBadge?.textContent?.trim()).toBe('?');
    expect(unknownBadge?.getAttribute('aria-label')).toBe("Airspace didn't load");
    expect(mocks.airspaceAt).toHaveBeenCalledTimes(1);
    expect(mocks.resetAirspacePresence).not.toHaveBeenCalled();

    win.dispatchEvent(new win.Event('online'));
    await flushEffects();

    expect(mocks.resetAirspacePresence).toHaveBeenCalledTimes(1);
    expect(mocks.airspaceAt).toHaveBeenCalledTimes(2);
    expect(mocks.airspaceAt).toHaveBeenLastCalledWith(SITE.lat, SITE.lon);

    const resolvedBadge = host.querySelector('.launch-summary .point-airspace');
    expect(resolvedBadge).not.toBeNull();
    expect(resolvedBadge?.textContent).toContain('D');
    expect(resolvedBadge?.textContent).toContain('FL115');
    expect(resolvedBadge?.textContent).toContain('FL065');
    expect(resolvedBadge?.getAttribute('aria-label')).toContain('TMA GENEVE D FL065–FL115');

    // Once resolved, subsequent online/visibilitychange events do not re-fetch airspace.
    win.dispatchEvent(new win.Event('online'));
    win.document.dispatchEvent(new win.Event('visibilitychange'));
    await flushEffects();
    expect(mocks.airspaceAt).toHaveBeenCalledTimes(2);
  });

  it('retries failed airspaceAt on visibilitychange when visible and online, clearing badge for uncontrolled sky', async () => {
    const build = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000002', BASE_TIME_MS + 300_000, 'gfs');
    mocks.latest.mockResolvedValue(build);
    mocks.airspaceAt
      .mockRejectedValueOnce(new Error('network error'))
      .mockResolvedValueOnce([]);

    mountPage();
    await flushEffects();

    expect(host.querySelector('.launch-summary .point-airspace')?.textContent?.trim()).toBe('?');
    expect(host.querySelector('.launch-summary .point-airspace')?.getAttribute('aria-label')).toBe("Airspace didn't load");

    // Hidden tab does not trigger retry.
    Object.defineProperty(win.document, 'visibilityState', { value: 'hidden', configurable: true });
    win.document.dispatchEvent(new win.Event('visibilitychange'));
    await flushEffects();
    expect(mocks.airspaceAt).toHaveBeenCalledTimes(1);
    expect(mocks.resetAirspacePresence).not.toHaveBeenCalled();

    // Visible but offline does not trigger retry.
    Object.defineProperty(win.document, 'visibilityState', { value: 'visible', configurable: true });
    Object.defineProperty(win.navigator, 'onLine', { value: false, configurable: true });
    win.document.dispatchEvent(new win.Event('visibilitychange'));
    await flushEffects();
    expect(mocks.airspaceAt).toHaveBeenCalledTimes(1);

    // Visible and online retries and clears the badge when uncontrolled sky loads cleanly.
    Object.defineProperty(win.navigator, 'onLine', { value: true, configurable: true });
    win.document.dispatchEvent(new win.Event('visibilitychange'));
    await flushEffects();

    expect(mocks.resetAirspacePresence).toHaveBeenCalledTimes(1);
    expect(mocks.airspaceAt).toHaveBeenCalledTimes(2);
    expect(host.querySelector('.launch-summary .point-airspace')).toBeNull();
  });

  it('keeps summary badge hidden when airspace loads cleanly with no counting zone', async () => {
    const build = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000003', BASE_TIME_MS + 300_000, 'gfs');
    mocks.latest.mockResolvedValue(build);
    mocks.airspaceAt.mockResolvedValueOnce([RADIO_RMZ]);

    mountPage();
    await flushEffects();

    expect(host.querySelector('.launch-summary .point-airspace')).toBeNull();
    win.dispatchEvent(new win.Event('online'));
    win.document.dispatchEvent(new win.Event('visibilitychange'));
    await flushEffects();
    expect(mocks.airspaceAt).toHaveBeenCalledTimes(1);
    expect(mocks.resetAirspacePresence).not.toHaveBeenCalled();
  });
});

describe('LaunchPage audit cleanups (#943)', () => {
  beforeEach(() => { win.history.replaceState(null, '', '/launches/annecy?model=gfs&units=imperial'); });

  it('shows Sheared badge on LaunchPage when the selected hour has sheared dry lift (LP-4)', async () => {
    const build = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000010', BASE_TIME_MS + 300_000, 'gfs');
    mocks.latest.mockResolvedValue(build);
    mocks.seriesLoad.mockImplementationOnce((b: PinnedBuild | null, _fid: string | null, cb: { onProgress: (s: PointSeries, t: number, l: boolean) => void }) => {
      if (b) {
        const series = makeSeries(b);
        const shearedSeries = {
          ...series,
          frames: series.frames.map(f => ({ ...f, derived: { buoyancyShearRatio: 0.3 } }))
        } as unknown as PointSeries;
        cb.onProgress(shearedSeries, b.manifest.frames.length, false);
      }
      return Promise.resolve();
    });
    mountPage();
    await flushEffects();
    expect(host.querySelector('.launch-summary .point-sheared[aria-label="Sheared lift"] svg')).toBeTruthy();

    render(null, host);
    mountPage();
    await flushEffects();
    expect(host.querySelector('.launch-summary .point-sheared')).toBeNull();
  });

  it.each([1260, undefined])('shows a coordinate launch\'s altitude (%s) from its tile and reads the search index only after the forecast', async altitude => {
    const build = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000013', BASE_TIME_MS + 300_000);
    const pending = deferred<PinnedBuild>();
    mocks.latest.mockReturnValueOnce(pending.promise);
    const catalog = makeCatalog();
    const loadWorld = vi.fn(async () => { Object.assign(catalog, { worldLoaded: true }); });
    Object.assign(catalog, { worldLoaded: false, loadWorld, at: () => ({ ...SITE, altitude }) });
    mountPage({ catalog, route: makeRoute({ slug: '@45.806,6.246', spot: { lat: SITE.lat, lon: SITE.lon } }) });
    await flushEffects();
    expect(host.querySelector('h1')?.textContent).toBe(SITE.name);
    expect(/1.?260 m/.test(host.querySelector('.launch-sub')?.textContent ?? '')).toBe(altitude !== undefined);
    expect(loadWorld).not.toHaveBeenCalled();
    pending.resolve(build);
    await flushEffects();
    expect(loadWorld).toHaveBeenCalledOnce();
  });

  it.each(['ready', 'failed', 'stalled'] as const)('waits for weather before Nearby on a %s launch forecast', async outcome => {
    const build = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000011', BASE_TIME_MS + 300_000);
    const pending = deferred<PinnedBuild>();
    mocks.latest.mockReturnValueOnce(pending.promise);
    const catalog = makeCatalog();
    const loadWorld = vi.fn(async () => { Object.assign(catalog, { worldLoaded: true }); });
    Object.assign(catalog, { worldLoaded: false, loadWorld, named: () => [SITE, { ...SITE, lat: 45.8, name: 'Neighbour' }] });
    vi.stubGlobal('requestIdleCallback', (run: () => void) => setTimeout(run, 1));
    vi.stubGlobal('cancelIdleCallback', clearTimeout);
    mountPage({ catalog });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(host.querySelector('h1')?.textContent).toBe(SITE.name);
    expect(mocks.latest).toHaveBeenCalledTimes(1);
    expect(loadWorld).not.toHaveBeenCalled();

    if (outcome === 'ready') {
      const hour = deferred<void>();
      mocks.seriesLoad.mockImplementationOnce(async (_build, _frame, callbacks) => {
        await hour.promise;
        callbacks.onProgress(makeSeries(build), build.manifest.frames.length, false);
      });
      pending.resolve(build);
      await flushEffects();
      expect(mocks.seriesLoad).toHaveBeenCalledTimes(1);
      expect(loadWorld).not.toHaveBeenCalled();
      hour.resolve();
    } else if (outcome === 'failed') pending.reject(new Error('HTTP 503'));
    else await vi.advanceTimersByTimeAsync(7_000);
    await flushEffects();
    expect(host.querySelector('.launch-nearby-name')?.textContent).toBe('Neighbour');
    if (outcome === 'stalled') pending.resolve(build);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(loadWorld).toHaveBeenCalledTimes(1);
  });

  it('preserves ?units= from a shared link on canonicalisation and Map links (LP-11)', async () => {
    const build = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000012', BASE_TIME_MS + 300_000, 'gfs');
    mocks.latest.mockResolvedValue(build);
    mountPage({ route: makeRoute({ units: { system: 'imperial' } }), units: 'imperial' });
    await flushEffects(6);
    expect(new URL(win.location.href).searchParams.get('units')).toBe('imperial');
    const mapHref = host.querySelector<HTMLAnchorElement>('a.launch-map-btn')?.getAttribute('href') ?? '';
    expect(new URL(mapHref, win.location.origin).searchParams.get('units')).toBe('imperial');
  });

  it('shows instant vs interval-max gust qualifiers on LaunchPage and omits them when gust is absent (#999)', async () => {
    mocks.catalog.mockResolvedValue(['av-wrf', 'icon-eu', 'icon'].map(model => ({ model, available: true })));
    const windText = () => host.querySelector('.launch-kpi .launch-kpi-val')?.textContent;
    const windQual = () => host.querySelector('.launch-kpi .launch-kpi-qual')?.textContent ?? null;
    const dialWindow = () => host.querySelector('.rose-gust-window')?.textContent ?? null;
    const windSeries = (b: PinnedBuild, gustMps: number | null) => ({
      model: b.manifest.model,
      buildId: b.manifest.buildId,
      point: { lat: SITE.lat, lon: SITE.lon },
      siteTerrain: 1200,
      frames: b.manifest.frames.map(frame => ({
        ...starHour(3.5, 'climb', 0, {
          'wind-10m-u': 5,
          'wind-10m-v': 0,
          ...(gustMps !== null ? { 'wind-gust-10m': gustMps } : {})
        }),
        id: frame.id,
        validTime: frame.validTime,
        intervalStart: frame.intervalStart,
        intervalEnd: frame.intervalEnd
      }))
    }) as unknown as PointSeries;

    const mountModel = async (build: PinnedBuild, gustMps: number | null) => {
      render(null, host);
      mocks.latest.mockResolvedValue(build);
      mocks.seriesLoad.mockImplementationOnce((b: PinnedBuild | null, _fid: string | null, cb: { onProgress: (s: PointSeries, t: number, l: boolean) => void }) => {
        if (b) cb.onProgress(windSeries(b, gustMps), b.manifest.frames.length, false);
        return Promise.resolve();
      });
      mountPage({ route: makeRoute({ model: build.manifest.model }) });
      await flushEffects();
    };

    // Instantaneous / parameterized gust model (av-wrf: valid-time -> gustWindowH === 0).
    const wrf = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000013', BASE_TIME_MS + 300_000, 'av-wrf');
    await mountModel(wrf, 9);
    expect(windText()).toBe('W 18 G33 km/h');
    expect(windQual()).toBe('instant');
    expect(dialWindow()).toBe('instant');

    // 1h interval-maximum gust model (icon-eu hourly).
    const iconEuBase = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000014', BASE_TIME_MS + 300_000, 'icon-eu');
    const iconEu: PinnedBuild = {
      ...iconEuBase,
      manifest: {
        ...iconEuBase.manifest,
        frames: iconEuBase.manifest.frames.map(f => ({
          ...f,
          intervalStart: new Date(Date.parse(f.validTime) - 3_600_000).toISOString(),
          intervalEnd: f.validTime
        }))
      }
    };
    await mountModel(iconEu, 9);
    expect(windText()).toBe('W 18 G33 km/h');
    expect(windQual()).toBe('1h max');
    expect(dialWindow()).toBe('1h max');

    // 3h interval-maximum gust model (icon 3-hourly).
    const icon = makeBuild('20261030T000000Z-00000000-0000-4000-8000-000000000015', BASE_TIME_MS + 300_000, 'icon');
    await mountModel(icon, 9);
    expect(windText()).toBe('W 18 G33 km/h');
    expect(windQual()).toBe('3h max');
    expect(dialWindow()).toBe('3h max');

    // Absent gust omits both G… and any qualifier.
    await mountModel(wrf, null);
    expect(windText()).toBe('W 18 km/h');
    expect(windQual()).toBeNull();
    expect(dialWindow()).toBeNull();

    // Caution-only daylight peak marks the day button and Peak jump button with data-caution and spoken caution labels (#1022).
    const cautionSeries = (b: PinnedBuild): PointSeries => ({
      point: { lat: SITE.lat, lon: SITE.lon },
      siteTerrain: 1200,
      frames: b.manifest.frames.map((frame, idx) => ({
        ...starHour(idx === 0 ? 0 : 0.5, idx === 0 ? 'no-thermals' : 'gusts', 0, {
          'wind-10m-u': 5,
          'wind-10m-v': 0,
          'wind-gust-10m': idx === 0 ? 4 : 46 / 3.6,
          'precip-rate': 0,
          'cape-jkg': 0,
          'storm-level': 0
        }, idx === 0 ? 0 : 2),
        id: frame.id,
        validTime: frame.validTime,
        intervalStart: frame.intervalStart,
        intervalEnd: frame.intervalEnd
      }))
    }) as unknown as PointSeries;
    render(null, host);
    mocks.latest.mockResolvedValue(wrf);
    mocks.seriesLoad.mockImplementationOnce((b: PinnedBuild | null, _fid: string | null, cb: { onProgress: (s: PointSeries, t: number, l: boolean) => void }) => {
      if (b) cb.onProgress(cautionSeries(b), b.manifest.frames.length, false);
      return Promise.resolve();
    });
    mountPage({ route: makeRoute({ model: 'av-wrf', validTime: wrf.manifest.frames[0]!.validTime }) });
    await flushEffects();
    const dayBtn = host.querySelector('.launch-day-btn[data-caution]');
    expect(dayBtn).not.toBeNull();
    expect(dayBtn?.querySelector('.launch-day-stars [aria-hidden="true"]')?.textContent).toBe('½★!');
    expect(dayBtn?.querySelector('.launch-day-stars .sr-only')?.textContent).toContain('½ stars, caution');
    const peakBtn = host.querySelector('.launch-peak-btn[data-caution]');
    expect(peakBtn).not.toBeNull();
    expect(peakBtn?.getAttribute('aria-label')).toBe('Jump to peak hour with caution');
  });
});

describe('LaunchPage missing launch directions (#1936)', () => {
  const SLUG = 'fr-auvergne-rhone-alpes-planfait';
  const TILE_KEY = siteTileAt(SITE.lat, SITE.lon);
  // South-facing launch (sector 4 = S, good = 2): northerly wind is both tailwind and lee aloft.
  const SOUTH_WIND = 2 << 8;
  const TILE_BODY = {
    pge: {
      name: [SITE.name],
      lat: [Math.round(SITE.lat * 1e5)],
      lon: [Math.round(SITE.lon * 1e5)],
      alt: [SITE.altitude ?? 960],
      wind: [SOUTH_WIND],
      ref: [1234]
    }
  };
  const LEGACY_SHARD: Record<string, SlugRow> = {
    [SLUG]: [Math.round(SITE.lat * 1e5), Math.round(SITE.lon * 1e5), SITE.altitude ?? 960, SITE.name, SITE.region ?? '', SITE.country ?? '']
  };

  function makeTailwindLeeSeries(build: PinnedBuild): PointSeries {
    return {
      point: { lat: SITE.lat, lon: SITE.lon },
      siteTerrain: { status: 'valid', elevationM: 960 },
      frames: build.manifest.frames.map(frame => ({
        ...starHour(3, 'climb', 0, {
          'wind-10m-u': 0,
          'wind-10m-v': -4.8,
          'wind-gust-10m': 5.6, 'precip-rate': 0, 'cape-jkg': 100, 'storm-level': 0
        }),
        profile: {
          status: 'valid',
          modelTerrainM: 960,
          levels: [
            { pressureHpa: 850, heightM: 1710, temperatureC: 8, dewPointC: 2, uWindMps: 0, vWindMps: -9.2, omegaPaS: null },
            { pressureHpa: 800, heightM: 2100, temperatureC: 5, dewPointC: 0, uWindMps: 0, vWindMps: -9.2, omegaPaS: null }
          ]
        },
        id: frame.id,
        validTime: frame.validTime,
        intervalStart: frame.intervalStart,
        intervalEnd: frame.intervalEnd
      }))
    } as unknown as PointSeries;
  }

  function setupForecast() {
    const build = makeBuild();
    mocks.latest.mockResolvedValue(build);
    mocks.seriesLoad.mockImplementation((b: PinnedBuild | null, _fid: string | null, cb: { onProgress: (s: PointSeries, t: number, l: boolean) => void }) => {
      if (b) cb.onProgress(makeTailwindLeeSeries(b), b.manifest.frames.length, false);
      return Promise.resolve();
    });
    return build;
  }

  it('recovers the hazard ring and every Day wind row after an interrupted launch download from the directory', async () => {
    // IndexedDB delivers events on the real setImmediate queue.
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    vi.setSystemTime(BASE_TIME_MS);
    setupForecast();
    mocks.useRealSlugIndex = true;
    Object.defineProperty(win.navigator, 'serviceWorker', { value: new EventTarget() });
    const { savedLaunch } = await vi.importActual<typeof import('../packs/launch-offline')>('../packs/launch-offline');
    const settings = new Map<string, string | null>();
    const packs = createLaunchPacks({
      api: 'https://api.test', origin: win.location.origin, airspaceTag: '',
      settings: { read: key => settings.get(key) ?? null, write: (key, value) => { settings.set(key, value); } },
      caches: cacheStorage(),
      fetch: async () => { throw new TypeError('interrupted'); }
    });
    const launch = vi.fn(packs.launch);
    mocks.launchPacks.mockReturnValue({ ...packs, launch, state: signal(packs.state()) });
    mocks.savedLaunch.mockImplementation(savedLaunch);
    mocks.hasPacks.mockImplementation(() => settings.get('av.packs') === '1');
    const slug = 'col-de-la-forclaz', route = makeRoute({ slug });
    const fromDirectory = async (tile: boolean, saved: boolean) => {
      const catalog = new LaunchCatalog(async url => {
        if (url.endsWith('index.json') || (tile && url.endsWith(`/${TILE_KEY}.json`))) return TILE_BODY;
        throw new Error('missing tile');
      });
      await catalog.loadWorld();
      expect((await catalog.resolveSlug(slug))?.wind).toBeUndefined();
      mountPage({ catalog, route, saved: () => saved });
      await flushEffects(8);
      await vi.dynamicImportSettled();
      await flushEffects(4);
    };
    await fromDirectory(false, true);
    expect(host.querySelector('.rose-unknown')?.textContent).toBe('?');
    host.querySelector<HTMLButtonElement>('.launch-primary-controls .launch-btn')!.click();
    expect(launch).toHaveBeenCalledOnce();
    await launch.mock.results[0]!.value;
    expect(await savedLaunch(slug)).toMatchObject({ name: SITE.name });
    expect((await savedLaunch(slug))?.wind).toBeUndefined();
    render(null, host);
    await fromDirectory(true, false);
    expect(mocks.savedLaunch).toHaveBeenCalledWith(slug);
    expect(host.querySelector('.rose-lee')?.textContent).toBe('LEE');
    expect(host.querySelector('.rose-ring')?.hasAttribute('data-hazard')).toBe(true);
    host.querySelector<HTMLButtonElement>('#point-rose')!.click();
    await flushEffects();
    const rows = [...host.querySelectorAll('.launch-wind-hours tbody tr')];
    expect(rows).toHaveLength(3);
    for (const row of rows) expect(row.textContent).toContain('LEE');
  });

  it.each(['', ' (no PG)'])('drops downloaded wind on a current zero-direction record%s', async suffix => {
    setupForecast();
    mocks.hasPacks.mockReturnValue(true);
    mocks.savedLaunch.mockResolvedValue({ ...SITE, wind: 2, windEstimated: true });
    const current = { [SLUG]: [Math.round(SITE.lat * 1e5), Math.round(SITE.lon * 1e5), 1260, SITE.name + suffix, '', '', '', '', 0] };
    const catalog = new LaunchCatalog(async url => url.endsWith(slugFile(SLUG)) ? current : null);
    mountPage({ catalog, route: makeRoute({ slug: SLUG }) });
    await flushEffects();
    expect(host.querySelector('h1')?.textContent).toBe(SITE.name + suffix);
    expect(host.querySelector('#point-rose')?.getAttribute('aria-label')).not.toContain('Good wind');
    expect(host.querySelector('.rose-unknown')).toBeNull();
  });

  it('shows a preloaded directory restriction over a saved coordinate and its old translation offline', async () => {
    setupForecast();
    mocks.hasPacks.mockReturnValue(true);
    mocks.savedLaunch.mockResolvedValue({ ...SITE, english: 'Old English name', wind: 2 });
    const name = SITE.name + ' (no PG)';
    const { lat, lon } = TILE_BODY.pge;
    const fetch = vi.fn(async () => ({ pge: { lat, lon, name: [name] } }));
    const catalog = new LaunchCatalog(fetch);
    await catalog.loadWorld();
    Object.defineProperty(win.navigator, 'onLine', { value: false, configurable: true });
    const spot = { lat: SITE.lat, lon: SITE.lon };
    mountPage({ catalog, route: makeRoute({ slug: '@45.80600,6.24600', spot }) });
    await flushEffects();
    expect(fetch).toHaveBeenCalledOnce();
    expect(catalog.hasLoadedTile(TILE_KEY)).toBe(false);
    expect(host.querySelector('#point-rose')?.getAttribute('aria-label')).not.toContain('Good wind');
    expect(host.querySelector('.rose-unknown')).toBeNull();
    expect(host.querySelector('h1')?.textContent).toBe(name);
    expect(document.title).toContain(name);
  });

  it('honors the saved exclusion while offline even when an old pack still carries sectors', async () => {
    setupForecast();
    mocks.hasPacks.mockReturnValue(true);
    const name = SITE.name + ' (no PG)';
    mocks.savedLaunch.mockResolvedValue({ ...SITE, name, english: 'Old English name', wind: 2, windEstimated: true });
    Object.defineProperty(win.navigator, 'onLine', { value: false, configurable: true });
    mountPage({ catalog: new LaunchCatalog(async () => null), route: makeRoute({ slug: SLUG }) });
    await flushEffects();
    expect(host.querySelector('h1')?.textContent).toBe(name);
    expect(host.querySelector('#point-rose')?.getAttribute('aria-label')).not.toContain('Good wind');
    expect(host.querySelector('.rose-unknown')).toBeNull();
  });

  it('uses a known tile while offline instead of the incomplete saved launch', async () => {
    setupForecast();
    mocks.hasPacks.mockReturnValue(true);
    mocks.savedLaunch.mockResolvedValue(SITE);
    const catalog = new LaunchCatalog(async () => TILE_BODY);
    await catalog.loadTile(TILE_KEY);
    Object.defineProperty(win.navigator, 'onLine', { value: false, configurable: true });
    mountPage({ catalog, route: makeRoute({ slug: SLUG }) });
    await flushEffects();
    expect(host.querySelector('.rose-lee')?.textContent).toBe('LEE');
  });

  it('shows unknown directions offline and retries a saved launch on reconnect', async () => {
    setupForecast();
    mocks.hasPacks.mockReturnValue(true);
    mocks.savedLaunch.mockResolvedValue(SITE);
    Object.defineProperty(win.navigator, 'onLine', { value: false, configurable: true });
    const catalog = new LaunchCatalog(async url => url.endsWith(slugFile(SLUG)) ? LEGACY_SHARD : TILE_BODY);
    mountPage({ catalog, route: makeRoute({ slug: SLUG }) });
    await flushEffects();
    expect(host.querySelector('.rose-unknown')?.textContent).toBe('?');
    Object.defineProperty(win.navigator, 'onLine', { value: true });
    win.dispatchEvent(new win.Event('online'));
    await flushEffects();
    expect(host.querySelector('.rose-lee')?.textContent).toBe('LEE');
    expect(mocks.seriesLoad).toHaveBeenCalledOnce();
  });

  it('shows the unknown mark when a site tile fails and recovers tailwind/lee on resume', async () => {
    setupForecast();
    let tileFails = true;
    const requested: string[] = [];
    const catalog = new LaunchCatalog(async url => {
      requested.push(url);
      if (url.endsWith(slugFile(SLUG))) return LEGACY_SHARD;
      if (url.endsWith(`/${TILE_KEY}.json`)) {
        if (tileFails) throw new Error('offline');
        return TILE_BODY;
      }
      throw new Error(`unexpected ${url}`);
    });

    mountPage({ catalog, route: makeRoute({ slug: SLUG }) });
    await flushEffects();

    const rose = () => host.querySelector<SVGElement>('.point-rose');
    const roseBtn = () => host.querySelector<HTMLButtonElement>('#point-rose');
    expect(rose()?.hasAttribute('data-sectors-unknown')).toBe(true);
    expect(rose()?.querySelector('.rose-unknown')?.textContent).toBe('?');
    expect(roseBtn()?.getAttribute('aria-label')).toContain('Launch directions unknown');
    expect(rose()?.hasAttribute('data-lee')).toBe(false);

    // Tile recovers on resume without waiting for the 60 s tile retry backoff.
    tileFails = false;
    win.dispatchEvent(new win.Event('online'));
    await flushEffects();

    expect(requested.filter(url => url.endsWith(`/${TILE_KEY}.json`)).length).toBeGreaterThanOrEqual(2);
    expect(rose()?.hasAttribute('data-sectors-unknown')).toBe(false);
    expect(rose()?.querySelector('.rose-unknown')).toBeNull();
    expect(rose()?.hasAttribute('data-lee')).toBe(true);
    expect(roseBtn()?.getAttribute('aria-label')).toContain('Tailwind');
    expect(roseBtn()?.getAttribute('aria-label')).toContain('Lee aloft');
  });

  it('shows the unknown mark while a site tile stalls and never shows a clean dial', async () => {
    setupForecast();
    const stalled = deferred<unknown>();
    const catalog = new LaunchCatalog(async url => {
      if (url.endsWith(slugFile(SLUG))) return LEGACY_SHARD;
      if (url.endsWith(`/${TILE_KEY}.json`)) return stalled.promise;
      throw new Error(`unexpected ${url}`);
    });

    mountPage({ catalog, route: makeRoute({ slug: SLUG }) });
    await flushEffects();

    expect(host.querySelector('.point-rose')?.hasAttribute('data-sectors-unknown')).toBe(true);
    expect(host.querySelector('.rose-unknown')?.textContent).toBe('?');
    expect(host.querySelector('#point-rose')?.getAttribute('aria-label')).toContain('Launch directions unknown');

    stalled.resolve(TILE_BODY);
    await flushEffects();

    expect(host.querySelector('.point-rose')?.hasAttribute('data-sectors-unknown')).toBe(false);
    expect(host.querySelector('.point-rose')?.hasAttribute('data-lee')).toBe(true);
  });

  it('keeps a launch with no published directions clean without "?" and skips the tile fetch when the shard carries directions', async () => {
    setupForecast();
    const requested: string[] = [];
    const shardWithNoWind: Record<string, SlugRow> = {
      [SLUG]: [Math.round(SITE.lat * 1e5), Math.round(SITE.lon * 1e5), SITE.altitude ?? 960, SITE.name, SITE.region ?? '', SITE.country ?? '', '', '', 0]
    };
    const catalog = new LaunchCatalog(async url => {
      requested.push(url);
      if (url.endsWith(slugFile(SLUG))) return shardWithNoWind;
      throw new Error(`unexpected ${url}`);
    });

    mountPage({ catalog, route: makeRoute({ slug: SLUG }) });
    await flushEffects();

    expect(requested.some(url => url.endsWith(`/${TILE_KEY}.json`))).toBe(false);
    expect(host.querySelector('.point-rose')?.hasAttribute('data-sectors-unknown')).toBe(false);
    expect(host.querySelector('.rose-unknown')).toBeNull();
    expect(host.querySelector('#point-rose')?.getAttribute('aria-label')).not.toContain('Launch directions unknown');
  });

  it('preserves a downloaded launch record directions when online and the site tile fails', async () => {
    setupForecast();
    mocks.hasPacks.mockReturnValue(true);
    mocks.savedLaunch.mockResolvedValue({ ...SITE, wind: SOUTH_WIND, ref: 1234 });
    const catalog = new LaunchCatalog(async url => {
      if (url.endsWith(slugFile(SLUG))) return LEGACY_SHARD;
      throw new Error('tile failed');
    });

    mountPage({ catalog, route: makeRoute({ slug: SLUG }) });
    await flushEffects();

    const rose = host.querySelector<SVGElement>('.point-rose');
    const label = host.querySelector<HTMLButtonElement>('#point-rose')?.getAttribute('aria-label') ?? '';
    expect(rose?.hasAttribute('data-sectors-unknown')).toBe(false);
    expect(rose?.hasAttribute('data-lee')).toBe(true);
    expect(label).toContain('Tailwind');
    expect(label).toContain('Lee aloft');
  });

  it.each(['failed', 'preloaded'])('replaces a starred coordinate’s estimated sectors when a stalled tile reports a restriction (%s directory)', async directory => {
    setupForecast();
    const spot = { lat: SITE.lat, lon: SITE.lon };
    const stalled = deferred<unknown>();
    const catalog = new LaunchCatalog(async url => {
      if (url.endsWith(`/${TILE_KEY}.json`)) return stalled.promise;
      if (directory === 'preloaded' && url.endsWith('index.json')) return {};
      throw new Error('Directory unavailable');
    });
    if (directory === 'preloaded') await catalog.loadWorld();
    catalog.setSaved([{ ...spot, name: 'Hill', own: true, wind: 2 }]);
    mountPage({ catalog, route: makeRoute({ slug: '@45.80600,6.24600', spot }) });
    await flushEffects(2);
    await vi.advanceTimersByTimeAsync(8_000);
    await flushEffects();
    const label = () => host.querySelector('#point-rose')?.getAttribute('aria-label');
    expect(label()).toContain('Good wind N (from terrain)');

    const name = 'Hill (no PG)';
    stalled.resolve({ pge: { ...TILE_BODY.pge, name: [name] } });
    await flushEffects();
    expect(host.querySelector('h1')?.textContent).toBe(name);
    expect(label()).not.toContain('Good wind');
    expect(host.querySelector('.rose-unknown')).toBeNull();
    expect(mocks.seriesLoad).toHaveBeenCalledOnce();
  });

  it('reaches the forecast within 8 s on a coordinate link with a stalled tile, shows "?", and recovers when the tile arrives', async () => {
    setupForecast();
    const stalled = deferred<unknown>();
    const catalog = new LaunchCatalog(async url => {
      if (url.endsWith(`/${TILE_KEY}.json`)) return stalled.promise;
      throw new Error(`unexpected ${url}`);
    });

    const spotSlug = `@${SITE.lat.toFixed(5)},${SITE.lon.toFixed(5)}`;
    mountPage({
      catalog,
      route: makeRoute({ slug: spotSlug, spot: { lat: SITE.lat, lon: SITE.lon } })
    });
    await flushEffects(2);
    expect(host.textContent).toContain('Loading launch');
    expect(mocks.latest).not.toHaveBeenCalled();

    // Advancing to the 8 s site-tile timeout unblocks the forecast and marks directions unknown.
    await vi.advanceTimersByTimeAsync(8_000);
    await flushEffects();

    expect(mocks.latest).toHaveBeenCalled();
    expect(host.querySelector('.point-rose')?.hasAttribute('data-sectors-unknown')).toBe(true);
    expect(host.querySelector('.rose-unknown')?.textContent).toBe('?');
    expect(host.querySelector('#point-rose')?.getAttribute('aria-label')).toContain('Launch directions unknown');

    // Late tile arrival clears "?" and restores the launch name, tailwind, and lee.
    stalled.resolve(TILE_BODY);
    await flushEffects();

    expect(host.querySelector('h1')?.textContent).toBe(SITE.name);
    expect(host.querySelector('.point-rose')?.hasAttribute('data-sectors-unknown')).toBe(false);
    expect(host.querySelector('.point-rose')?.hasAttribute('data-lee')).toBe(true);
    expect(host.querySelector('#point-rose')?.getAttribute('aria-label')).toContain('Tailwind');
  });
});

describe('LaunchPage default hour address hygiene (#1951)', () => {
  const NEARBY: Site = {
    name: 'Planfait',
    country: 'France',
    region: 'Haute-Savoie',
    lat: 45.838,
    lon: 6.235,
    altitude: 960
  };

  function buildForDay(buildId: string, cycle: string, hours: readonly string[], model: ModelId = 'gfs', expiresAtMs = Date.parse(hours.at(-1)!) + 3_600_000): PinnedBuild {
    const base = makeBuild(buildId, expiresAtMs, model);
    const frames = hours.map((iso, i) => ({
      id: `f${String(i).padStart(3, '0')}`,
      validTime: iso,
      intervalStart: iso,
      intervalEnd: iso
    }));
    return {
      ...base,
      expiresAtMs,
      manifest: {
        ...base.manifest,
        cycle,
        expiresAt: new Date(expiresAtMs).toISOString(),
        frames,
        mapFrameCount: frames.length
      }
    };
  }

  function latestDeckOnFrame(): (frameId: string) => void {
    // The newer of the last refresh and the last mount: a new build mounts a new deck.
    const refreshed = (mocks.deckRefresh.mock.invocationCallOrder.at(-1) ?? -1) > mocks.deckMount.mock.invocationCallOrder.at(-1)!;
    return ((refreshed ? mocks.deckRefresh.mock.lastCall![1] : mocks.deckMount.mock.lastCall![3]) as { onFrame: (id: string) => void }).onFrame;
  }

  it('keeps the plain address after 300 ms when opened without t=, keeps t= on Copy link / Map / Nearby / model switch, and adds t= when picking an hour', async () => {
    const day1 = [
      '2026-10-30T10:00:00.000Z',
      '2026-10-30T11:00:00.000Z',
      '2026-10-30T12:00:00.000Z',
      '2026-10-30T13:00:00.000Z'
    ];
    const gfsBuild = buildForDay('20261030T000000Z-00000000-0000-4000-8000-000000000011', '2026-10-30T00:00:00Z', day1, 'gfs');
    const iconBuild = buildForDay('20261030T000000Z-00000000-0000-4000-8000-000000000012', '2026-10-30T00:00:00Z', day1, 'icon-eu');
    mocks.catalog.mockResolvedValue([
      { model: 'gfs', available: true },
      { model: 'icon-eu', available: true }
    ]);
    mocks.latest.mockImplementation(async (model: ModelId) => (model === 'icon-eu' ? iconBuild : gfsBuild));
    win.history.replaceState(null, '', '/launches/annecy?model=gfs');

    const catalog = Object.assign(makeCatalog(), { named: () => [SITE, NEARBY] });
    mountPage({ catalog, route: makeRoute({ model: 'gfs', span: '1d', validTime: null }) });
    await flushEffects(6);

    // Default hour is picked (11:00Z for Annecy in CET at 10:00Z), but address bar stays without ?t= after > 300 ms.
    const shownTime = new URL(mapLink().getAttribute('href')!, win.location.origin).searchParams.get('t');
    expect(shownTime).toBeTruthy();
    expect(day1).toContain(shownTime);
    expect(new URL(win.location.href).searchParams.has('t')).toBe(false);

    // Nearby link carries the shown hour.
    const nearbyHref = host.querySelector<HTMLAnchorElement>('.launch-nearby-chip')!.getAttribute('href')!;
    expect(new URL(nearbyHref, win.location.origin).searchParams.get('t')).toBe(shownTime);

    // Copy link copies the URL with ?t=<shown hour>, without adding ?t= to the address bar.
    copyButton().click();
    await flushEffects(2);
    expect(clipboardWrite).toHaveBeenCalledTimes(1);
    expect(new URL(clipboardWrite.mock.calls[0]![0]).searchParams.get('t')).toBe(shownTime);
    expect(new URL(win.location.href).searchParams.has('t')).toBe(false);

    // Switching model keeps comparing the same shown hour and still leaves ?t= out of the address bar.
    const picker = host.querySelector<HTMLSelectElement>('[aria-label="Forecast model"]')!;
    picker.value = 'icon-eu';
    picker.dispatchEvent(new win.Event('change') as unknown as Event);
    await flushEffects(6);
    expect(new URL(mapLink().getAttribute('href')!, win.location.origin).searchParams.get('t')).toBe(shownTime);
    expect(new URL(win.location.href).searchParams.has('t')).toBe(false);

    // Picking an hour explicitly adds ?t= to the address bar after 300 ms.
    const picked = iconBuild.manifest.frames[3]!;
    latestDeckOnFrame()(picked.id);
    await flushEffects(5);
    expect(new URL(win.location.href).searchParams.get('t')).toBe(picked.validTime);
  });

  it('shows a forecast at the new default hour when a page opened without t= is updated overnight', async () => {
    const day1Hours = [
      '2026-10-30T10:00:00.000Z',
      '2026-10-30T11:00:00.000Z',
      '2026-10-30T12:00:00.000Z',
      '2026-10-30T13:00:00.000Z'
    ];
    const day2Hours = [
      '2026-10-31T02:00:00.000Z',
      '2026-10-31T10:00:00.000Z',
      '2026-10-31T11:00:00.000Z',
      '2026-10-31T12:00:00.000Z'
    ];
    const day1Build = buildForDay('20261030T000000Z-00000000-0000-4000-8000-000000000021', '2026-10-30T00:00:00Z', day1Hours, 'gfs', Date.parse('2026-11-01T00:00:00Z'));
    const day2Build = buildForDay('20261031T000000Z-00000000-0000-4000-8000-000000000022', '2026-10-31T00:00:00Z', day2Hours, 'gfs', Date.parse('2026-11-02T00:00:00Z'));

    let currentCatalog = [{ model: 'gfs', available: true, cycle: '2026-10-30T00:00:00Z', latestBuildId: day1Build.manifest.buildId }];
    let currentBuild = day1Build;
    mocks.catalog.mockImplementation(async () => currentCatalog);
    mocks.latest.mockImplementation(async () => currentBuild);
    win.history.replaceState(null, '', '/launches/annecy?model=gfs');

    mountPage({ route: makeRoute({ model: 'gfs', span: '1d', validTime: null }) });
    await flushEffects(6);
    expect(host.querySelector('.launch-summary')).not.toBeNull();
    expect(new URL(win.location.href).searchParams.has('t')).toBe(false);

    // Advance overnight to the next morning; a newer run arrives without yesterday's hours.
    vi.setSystemTime(Date.parse('2026-10-31T07:00:00.000Z'));
    currentCatalog = [{ model: 'gfs', available: true, cycle: '2026-10-31T00:00:00Z', latestBuildId: day2Build.manifest.buildId }];
    currentBuild = day2Build;
    win.document.dispatchEvent(new win.Event('visibilitychange'));
    await flushEffects(4);

    const updateBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Update');
    expect(updateBtn).toBeDefined();
    updateBtn!.click();
    await flushEffects(6);

    // Forecast renders at Day 2's default hour (not "unavailable"), and address bar stays plain.
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(host.querySelector('.launch-summary')).not.toBeNull();
    expect(host.querySelector('.launch-time-dock')).not.toBeNull();
    const mapT = new URL(mapLink().getAttribute('href')!, win.location.origin).searchParams.get('t');
    expect(day2Hours).toContain(mapT);
    expect(mapT).not.toBe(day2Hours[0]); // not stuck on 02:00Z night hour
    expect(new URL(win.location.href).searchParams.has('t')).toBe(false);
  });

  it('keeps the #754 unavailable row and consent button when opened with an explicit t= and updated overnight', async () => {
    const day1Hours = ['2026-10-30T10:00:00.000Z', '2026-10-30T12:00:00.000Z'];
    const day2Hours = ['2026-10-31T02:00:00.000Z', '2026-10-31T12:00:00.000Z'];
    const day1Build = buildForDay('20261030T000000Z-00000000-0000-4000-8000-000000000021', '2026-10-30T00:00:00Z', day1Hours, 'gfs', Date.parse('2026-11-01T00:00:00Z'));
    const day2Build = buildForDay('20261031T000000Z-00000000-0000-4000-8000-000000000022', '2026-10-31T00:00:00Z', day2Hours, 'gfs', Date.parse('2026-11-02T00:00:00Z'));

    let currentCatalog = [{ model: 'gfs', available: true, cycle: '2026-10-30T00:00:00Z', latestBuildId: day1Build.manifest.buildId }];
    let currentBuild = day1Build;
    mocks.catalog.mockImplementation(async () => currentCatalog);
    mocks.latest.mockImplementation(async () => currentBuild);
    win.history.replaceState(null, '', `/launches/annecy?model=gfs&t=${encodeURIComponent(day1Hours[1]!)}`);

    mountPage({ route: makeRoute({ model: 'gfs', span: '1d', validTime: day1Hours[1]! }) });
    await flushEffects(6);
    expect(new URL(win.location.href).searchParams.get('t')).toBe(day1Hours[1]);

    vi.setSystemTime(Date.parse('2026-10-31T07:00:00.000Z'));
    currentCatalog = [{ model: 'gfs', available: true, cycle: '2026-10-31T00:00:00Z', latestBuildId: day2Build.manifest.buildId }];
    currentBuild = day2Build;
    win.document.dispatchEvent(new win.Event('visibilitychange'));
    await flushEffects(4);

    const updateBtn = [...host.querySelectorAll<HTMLButtonElement>('button')].find(b => b.textContent === 'Update');
    expect(updateBtn).toBeDefined();
    updateBtn!.click();
    await flushEffects(6);

    const alert = host.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('unavailable');
    const useBtn = alert?.querySelector<HTMLButtonElement>('button');
    expect(useBtn?.textContent).toContain('Use');

    // Accepting the consent button commits the offered hour and updates ?t=.
    useBtn!.click();
    await flushEffects(6);
    expect(host.querySelector('[role="alert"]')).toBeNull();
    expect(new URL(win.location.href).searchParams.get('t')).toBe(day2Hours[0]);
  });
});

describe('LaunchPage Download on a saved launch', () => {
  it('loads offline, and after a failed load retries once the connection returns', async () => {
    Object.defineProperty(win.navigator, 'serviceWorker', { value: new EventTarget() });
    const state = signal({ packs: [], active: null, pass: null, busy: false, failed: null, usage: null, quota: null, persisted: null });
    mocks.launchPacks.mockReturnValue({ state, launch: vi.fn(async () => {}), cancel: vi.fn(), dispose: vi.fn() });
    const download = () => host.querySelector('.launch-primary-controls .launch-btn')?.textContent;
    try {
      mocks.setOnline(false);
      mountPage({ saved: () => true });
      await flushEffects();
      expect(download()).toBe('Download');
      render(null, host);
      await flushEffects();
      mocks.setOnline(true);
      mocks.downloadFails = true;
      mountPage({ saved: () => true });
      await flushEffects();
      expect(download()).toBeUndefined();
      mocks.downloadFails = false;
      mocks.setOnline(false);
      await flushEffects();
      expect(download()).toBeUndefined();
      mocks.setOnline(true);
      await flushEffects();
      expect(download()).toBe('Download');
    } finally {
      mocks.downloadFails = false;
      mocks.setOnline(true);
    }
  });
});

describe('LaunchPage unsave', () => {
  it('lets a failed delete of the launch\'s offline pack reach the reporter', async () => {
    if (!('serviceWorker' in win.navigator)) Object.defineProperty(win.navigator, 'serviceWorker', { value: new EventTarget() });
    const broken = new DOMException('The database connection is closing.', 'InvalidStateError');
    const state = signal({ packs: [], active: null, pass: null, busy: false, failed: null, usage: null, quota: null, persisted: null });
    // A plain function: a spy would handle the promise it returns.
    mocks.launchPacks.mockReturnValue({ state, launch: vi.fn(async () => {}), remove: async () => Promise.reject(broken), cancel: vi.fn(), dispose: vi.fn() });
    mountPage({ saved: () => true });
    await flushEffects();
    const seen: unknown[] = [], vitest = process.listeners('unhandledRejection');
    process.removeAllListeners('unhandledRejection').on('unhandledRejection', reason => void seen.push(reason));
    try {
      host.querySelector<HTMLButtonElement>('[aria-label="Remove saved place"]')!.click();
      await flushEffects();
      await vi.waitFor(() => expect(seen).toEqual([broken]), { timeout: 1000 });
    } finally {
      process.removeAllListeners('unhandledRejection');
      for (const listener of vitest) process.on('unhandledRejection', listener);
    }
  });
});
