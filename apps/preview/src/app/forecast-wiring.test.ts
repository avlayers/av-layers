import { RollbackHistory } from '@av/client/rollback';
import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { effect } from '@preact/signals';
import { PointSeriesController, type ApiClient, type PinnedBuild, type PointSeries, type PointSeriesLoader } from '@av/client';
import { hourlyOutlookPointBuild } from '~tests/client-point-fixture';
import { fixtureBuild } from '~tests/forecast-fixture';

const mocks = vi.hoisted(() => ({ resolveAutoBuild: vi.fn() }));
vi.mock('@av/client', async importOriginal => {
  const actual = await importOriginal<typeof import('@av/client')>();
  return { ...actual, resolveAutoBuild: mocks.resolveAutoBuild };
});
vi.mock('@av/windgram', () => ({
  renderPointWindgram: () => () => {},
  disposePointWindgram: () => {}
}));
vi.mock('../features/lazy', async () => ({ createPointSession: (await import('../features/point/point-session')).createPointSession }));
vi.mock('../features/point/point-marker', () => ({ createPointMarker: () => ({ show() {}, sync() {}, clear() {} }) }));
vi.mock('../features/point/point-anchor', () => ({ createPointAnchor: () => ({ show() {}, sync() {}, clear() {} }) }));
vi.mock('../features/point/point-camera', () => ({ easePointIntoClearView: () => false }));

import { createHistoryController } from '../features/navigation/history-controller';
import { createPreviewStore } from '../stores/app-store';
import type { PreviewContext } from './context';
import { createDisplayOps, type PreviewOps } from './display-ops';
import { createForecastWiring } from './forecast-wiring';
import { createPointWiring } from './point-wiring';
import { createStartup } from './startup';
import { createUrlWiring } from './url-wiring';

function setupColdSite(search: string, build: PinnedBuild = fixtureBuild({
    expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    createdAt: new Date().toISOString()
  })) {
  const location = { search };
  const addEventListener = vi.fn();
  const removeEventListener = vi.fn();
  vi.stubGlobal('window', {
    location,
    history: { state: null, length: 1 },
    setInterval: () => 1,
    clearInterval: () => {},
    addEventListener,
    removeEventListener
  });
  vi.stubGlobal('document', {
    querySelectorAll: () => [],
    querySelector: () => null,
    activeElement: null,
    body: null,
    addEventListener,
    removeEventListener
  });

  const startup = createStartup(search, null, false);
  const store = createPreviewStore(startup.initial);
  store.writer.forecast({ mapReady: true });

  const history = createHistoryController({
    pathname: () => '/',
    search: () => location.search,
    push: url => { location.search = new URL(url, 'https://preview.test').search; },
    replace: url => { location.search = new URL(url, 'https://preview.test').search; }
  }, false);

  const loader = (pinned: PinnedBuild): PointSeriesLoader => ({
    load: (_horizon, _signal, options) => {
      const payload = { layers: [], frames: pinned.manifest.frames.map(frame => ({ ...frame, layers: {} })) } as unknown as PointSeries;
      options?.onProgress?.(payload, payload.frames.length, false);
      return Promise.resolve(payload);
    },
    dispose() {}
  });
  const series = new PointSeriesController({ pointSeries: loader });

  const latest = vi.fn(async () => build);
  const run = vi.fn(async () => build);
  const catalog = vi.fn(async () => []);
  const sample = vi.fn(async () => ({ frames: [] }));
  const api = { rollbacks: new RollbackHistory(), latest, run, catalog, sample } as unknown as ApiClient;

  const ops = {} as PreviewOps;
  const live = {
    point: null as unknown as ReturnType<typeof createPointWiring>,
    map: {
      getCenter: () => ({ lat: 46.696, lng: 7.807 }),
      getZoom: () => 10,
      getBounds: () => ({ getWest: () => 5, getSouth: () => 45, getEast: () => 10, getNorth: () => 48 }),
      getStyle: () => ({}),
      getLayer: () => undefined,
      getSource: () => undefined,
      jumpTo() {}
    },
    camera: { zoneReady: Promise.resolve(), sync: () => ({ changed: false }), timeZone: () => 'UTC', zoneFallback: () => false },
    channels: [],
    overlay: { select() {}, refresh() {}, prepare() {}, preferPreviewFrames() {} }
  };

  const ctx = {
    store,
    startup,
    history,
    live,
    services: {
      api,
      pointSeries: series,
      clearCaches() {},
      forecastScheduler: { setForegroundPending() {} }
    },
    state: {
      pending: startup.query.site ? { site: startup.query.site, view: startup.query.view ? { mode: 'expanded', chart: startup.query.view } : null, arriving: false } : null,
      pendingLinkedTime: startup.query.validTime,
      urlReady: false,
      outlook: null,
      selectingOverlay: false,
      targetFrames: [],
      admissionEpoch: 0,
      rasterPending: false,
      windPending: false,
      scrubDirection: 1,
      routeRun: false
    },
    aborted: () => false,
    mapFailed: () => false,
    build: () => store.view.forecast.value.build,
    forecast: () => store.view.forecast.value,
    intent: () => store.view.intent.value,
    selectedFrame: () => store.view.forecast.value.selectedFrame,
    layer: () => null,
    forecastSession: null as unknown as ReturnType<typeof createForecastWiring>
  } as unknown as PreviewContext;

  Object.assign(ops, createDisplayOps(ctx, ops), createUrlWiring(ctx, ops));

  const body = { replaceChildren() {}, tabIndex: 0, focus() {} };
  const root = {
    ownerDocument: {},
    querySelector: (selector: string) => selector === '#point-body' ? body : null,
    querySelectorAll: () => []
  } as unknown as HTMLElement;

  const point = live.point = createPointWiring({
    root,
    map: {} as never,
    store,
    series,
    build: ctx.build,
    selectedFrame: ctx.selectedFrame,
    mapOffsetMinutes: () => 60,
    displayedFrame: ctx.selectedFrame,
    wind: () => null,
    ensureLive: () => true,
    timeline: () => null,
    selectFrameById: () => {},
    setViewMode: () => {},
    setHorizon: () => {},
    destroyed: () => false,
    selectModel: () => {},
    siteAt: () => ({ site: null, saved: false }),
    siteChanged: () => ops.writeUrl('replace'),
    viewChanged: mode => ops.writeUrl(mode),
    pointMoved: () => {}
  });

  const session = ctx.forecastSession = createForecastWiring(ctx, ops);
  onTestFinished(() => {
    session.dispose();
    point.feature.dispose();
  });

  return { build, store, startup, ctx, ops, point, session, latest };
}

describe('cold ?site= forecast wiring', () => {
  beforeAll(async () => {
    await import('@av/windgram');
    await import('../features/lazy');
  });

  it.each([
    ['auto', '?site=46.696,7.807'],
    ['explicit model', '?model=gfs&site=46.696,7.807']
  ] as const)('keeps the reserved glance sheet open through onLoading -> onBuild -> onUrl -> openPendingSite (%s)', async (_label, search) => {
    const test = setupColdSite(search);
    mocks.resolveAutoBuild.mockReset().mockResolvedValue({
      build: test.build,
      frame: test.build.manifest.frames[0]!
    });

    const openStates: boolean[] = [];
    const dispose = effect(() => { openStates.push(test.store.view.point.value.open); });
    onTestFinished(dispose);

    expect(test.store.view.point.value.open).toBe(true);
    expect(test.store.view.point.value.busy).toBe(true);
    expect(test.point.at()).toBeNull();

    await test.session.load(test.startup.initial.intent.model);
    await test.ops.openPendingSite();

    expect(openStates).not.toContain(false);
    expect(test.store.view.point.value.open).toBe(true);
    expect(test.point.at()).toEqual({ lat: 46.696, lon: 7.807 });
    expect(test.ctx.state.pending).toBeNull();
  });

  it('opens an exact shared hour beyond the last map frame on a cold Windgram', async () => {
    const build = { ...hourlyOutlookPointBuild(), expiresAtMs: Date.now() + 86_400_000 };
    const hour = build.manifest.frames.at(-1)!;
    const test = setupColdSite(`?model=gfs&site=46.696,7.807&view=windgram&span=3d&t=${hour.validTime}`, build);
    test.ops.showHint = vi.fn();
    await test.session.load('gfs');
    await test.ops.openPendingSite();
    expect(test.point.feature.frameId).toBe(hour.id);
    await vi.waitFor(() => expect(test.store.view.point.peek().validMs).toBe(Date.parse(hour.validTime)));
    expect(test.ctx.selectedFrame()).toBe(build.manifest.frames[71]!.id);
    expect(test.ops.showHint).not.toHaveBeenCalled();
  });

  it('closes the reserved glance sheet and clears busy when loadAuto throws with no active build', async () => {
    const test = setupColdSite('?site=46.696,7.807');
    mocks.resolveAutoBuild.mockReset().mockRejectedValue(new Error('catalog down'));

    expect(test.store.view.point.value.open).toBe(true);
    expect(test.store.view.point.value.busy).toBe(true);

    await test.session.load('auto');

    expect(test.store.view.point.value.open).toBe(false);
    expect(test.store.view.point.value.busy).toBe(false);
    expect(test.store.view.notices.value.freshness).toBe('No forecast');
    expect(test.store.view.notices.value.error).toContain('catalog down');
  });
});
