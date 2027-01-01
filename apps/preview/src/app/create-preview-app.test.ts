import { routeOpen, packsOpen } from './exclusive-panels';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { effect } from '@preact/signals';
import { h, render } from 'preact';
import { Window } from 'happy-dom';
import { deferred } from '~tests/client-fetch';
import { fixtureBuild, rasterFreeBuild } from '~tests/forecast-fixture';
import { ApiClient, type PreparationBudget } from '@av/client';
import type { ClockOptions } from '../features/timeline/timeline-types';
import type { PointSession, PointSessionOptions } from '../features/point/point-session';
import type { SkyStatus } from '../features/sky/sky-composite';
import { emptyOverlay } from '../stores/app-store';
import { overlayStatus } from '../features/controls/notices-model';
import { pointLaunchHref } from '../features/point/point-card';
import { Toasts } from '../features/controls/toasts';
import { firstVisitArea } from './first-visit';
import { resetNumericDevice } from '../features/forecast/forecast-model';
import { MAP_MAX_ZOOM } from '../features/navigation/query-model';
import { PRESENTED_WAIT_MS } from '../platform/trace';

const showPanel = vi.hoisted(() => vi.fn<PointSession['showPanel']>());
const mocks = vi.hoisted(() => ({ resolveAutoBuild: vi.fn(), reconcileWind: vi.fn(), updateWind: vi.fn(), windRetry: vi.fn(() => false), windRetryable: false, windPrefer: vi.fn(), windShow: vi.fn(), windReady: true, windPublish: null as { status(status: 'loading' | 'ready' | 'unavailable' | 'below-terrain'): void; displayed(displayed: boolean): void; pointWind(): void } | null, budget: null as PreparationBudget | null, pointOptions: null as PointSessionOptions | null, point: null as { frameId: string | null; current: unknown } | null, windInstalled: null as unknown, windStaged: null as unknown, windMemory: vi.fn(() => ({ horizonNumericRemaining: 4096 })), windHorizonRemaining: vi.fn(() => 4096), windDestroy: vi.fn(), overlayDestroy: vi.fn(), windOverlayUpdate: vi.fn(), schedulerDispose: vi.fn(), windClear: vi.fn(), liftClear: vi.fn(), locationReset: vi.fn(), locationPrime: vi.fn(), skySelect: vi.fn(), skyPrepare: vi.fn(), skyRetry: vi.fn(), skyUpdate: vi.fn(), liftSelect: vi.fn(), liftRetry: vi.fn(), liftRetryable: false, liftUpdate: vi.fn(), liftUnavailable: false, siteWanted: null as unknown, launchHidden: false, unnamedLaunch: false, estimateFacing: (() => Promise.resolve(1 << 6 | 2 << 8 | 1 << 10)) as () => Promise<number | null>, liftState: null as ((state: OverlayState) => void) | null, liftKinds: [] as { source: unknown }[], worldLoads: 0, launchAltitude: 1950 as number | undefined, tileLanded: null as (() => void) | null, windgramRedraws: 0, reticleAim: null as { lat: number; lon: number } | null, beforePointSession: null as (() => void) | null, publishPointOpen: false, liftOptions: null as import('../features/lift-map/lift-map-overlay').LiftMapOverlayOptions | null, liftDevice: false, mapError: null as Error | null, startInstallOffer: vi.fn(), packsSupported: false, packSync: vi.fn(async () => {}), packSessionCreated: vi.fn() }));

vi.mock('@av/client', async importOriginal => {
  const actual = await importOriginal<typeof import('@av/client')>();
  return {
    ...actual,
    createForecastRequestScheduler(...args: Parameters<typeof actual.createForecastRequestScheduler>) {
      const scheduler = actual.createForecastRequestScheduler(...args), dispose = scheduler.dispose;
      scheduler.dispose = () => { mocks.schedulerDispose(); dispose(); };
      return scheduler;
    },
    createPreparationBudget(...args: Parameters<typeof actual.createPreparationBudget>) {
      const budget = actual.createPreparationBudget(...args);
      mocks.budget = budget;
      return budget;
    },
    resolveAutoBuild: mocks.resolveAutoBuild,
    watchBuildExpiry: () => () => {}
  };
});
vi.mock('../features/lazy', () => ({
  createPointSession(options: PointSessionOptions) {
    mocks.pointOptions = options;
    const session = {
      frameId: options.getSelectedFrame(), current: null as unknown, pending: false,
      async open(point: Parameters<PointSessionOptions['publish']['open']>[0]) { session.current = { build: options.getBuild(), point }; if (mocks.publishPointOpen) options.publish.open(point); },
      close() { session.current = null; },
      updateSelection() {}, followMapFrame(frame: string | null) { session.frameId = frame; },
      formatWindTime(validMs: number) { return new Date(validMs).toISOString(); },
      renderBuildDetails() {},
      async loadRange() {}, async expand() {}, showPanel, collapse() {}, suspend() {}, dispose() {},
      syncViewMode() { mocks.windgramRedraws++; }
    };
    mocks.point = session;
    mocks.beforePointSession?.();
    return session;
  },
}));
const marker = vi.hoisted(() => ({ show: vi.fn(), sync: vi.fn(), clear: vi.fn(), dispose: vi.fn() }));
vi.mock('../features/point/point-marker', () => ({ createPointMarker: () => marker }));
const focusRegion = vi.hoisted(() => vi.fn());
vi.mock('../features/map/map-controller', () => ({
  createMap: () => { if (mocks.mapError) throw mocks.mapError; return map; }, closeCredits: () => {}, setModelCredit: () => {},
  createMapCamera: () => ({ home: { lat: 40, lng: -100 }, followsPlace: () => false, sync: () => ({ center: map.getCenter(), changed: false }), offsetMinutes: () => 0, scale: () => ({ width: 1, text: '' }), focusRegion }),
  maplibregl: { GPUInitializationError: class extends Error {} }
}));
vi.mock('../features/lift-map/lift-map-overlay', () => ({ LiftMapOverlay: class { constructor(_map: unknown, kinds: { source: unknown }[], onState: (state: OverlayState) => void, options: typeof mocks.liftOptions) { mocks.liftState = onState; mocks.liftKinds = kinds; mocks.liftOptions = options; } get deviceUnavailable() { return mocks.liftDevice; } get retryable() { return mocks.liftRetryable; } draws(layer: string) { return layer.startsWith('usable-lift'); } groupFor(layer: string) { return layer.startsWith('usable-lift') ? 'lift' : null; } unavailable(build: { manifest: { mapData?: unknown } }) { return mocks.liftUnavailable || !build.manifest.mapData; } hold() {} retry() { mocks.liftRetry(); } select(...args: unknown[]) { mocks.liftSelect(...args); } update(view: unknown) { mocks.liftUpdate(view); } isPrepared() { return false; } prepare() {} preferPreviewFrames() {} drawPreview() { return 'pending'; } refresh() {} setOpacity() {} setTheme() {} relievePressure() { return false; } clear() { mocks.liftClear(); } destroy() {} } }));
const convergenceRetry = vi.hoisted(() => vi.fn());
vi.mock('../features/lift-map/convergence-lines-channel', async original => ({ ...await original<object>(), ConvergenceLinesChannel: class { follow() {} update() {} preferFrames() {} clear() {} destroy() {} retry(once?: boolean) { convergenceRetry(once); } } }));
let reportSky: (status: SkyStatus) => void;
const skyPrefer = vi.fn();
vi.mock('../features/sky/sky-composite', () => ({ SkyComposite: class {
  constructor(_map: unknown, _api: unknown, options: { onStatus: typeof reportSky }) { reportSky = options.onStatus; }
  select(...args: unknown[]) { mocks.skySelect(...args); }
  prepare(...args: unknown[]) { mocks.skyPrepare(...args); }
  retry() { mocks.skyRetry(); }
  update(view: unknown) { mocks.skyUpdate(view); } preferFrames = skyPrefer; relievePressure() { return false; } clear() { mocks.liftClear(); } destroy() {}
} }));
const starsRetry = vi.hoisted(() => vi.fn());
vi.mock('./clock-stars', async original => {
  const actual = await original<typeof import('./clock-stars')>();
  return { ...actual, createClockStars: (options: Parameters<typeof actual.createClockStars>[0]) => {
    const stars = actual.createClockStars(options);
    return { ...stars, retry(once?: boolean) { starsRetry(once); stars.retry(once); } };
  } };
});
const sitesRetry = vi.hoisted(() => vi.fn());
vi.mock('../features/sites/sites-layer', () => ({ SitesChannel: class {
  constructor(...args: unknown[]) { mocks.tileLanded = args[4] as () => void; }
  // A launch at 42.5001, -98.2502 that snaps clicks within 0.01° at z8 and above.
  snap(at: { lat: number; lon: number }, zoom: number) { return zoom >= 8 && Math.abs(at.lat - 42.5) < 0.01 ? { lat: 42.5001, lon: -98.2502 } : null; }
  want(at: unknown) { mocks.siteWanted = at; }
  setSaved() {}
  update() {} clear() {} destroy() {} refit() {}
  retry(once?: boolean) { sitesRetry(once); }
} }));
vi.mock('../features/sites/site-catalog', async original => ({ ...await original<object>(), SiteCatalog: class {
  private saved: Array<{ name: string; lat: number; lon: number; own?: true; wind?: number }> = [];
  setSaved(places: Array<{ name: string; lat: number; lon: number; own?: true; wind?: number }>) { this.saved = places; }
  // The launch's tile carries its altitude.
  launchAt(at: { lat: number; lon: number }) {
    if (Math.abs(at.lat - 42.5001) >= 1e-5) return null;
    if (mocks.unnamedLaunch) return { name: '', lat: 42.5001, lon: -98.2502, wind: 6 };
    return mocks.launchHidden ? null : { name: 'Test launch', lat: 42.5001, lon: -98.2502, wind: 6, ref: 77, ...mocks.launchAltitude === undefined ? {} : { altitude: mocks.launchAltitude } };
  }
  at(at: { lat: number; lon: number }) {
    const launch = this.launchAt(at);
    if (launch) return launch;
    const hit = this.saved.find(p => Math.abs(p.lat - at.lat) <= 5.5e-6 && Math.abs(p.lon - at.lon) <= 5.5e-6);
    return hit ? { ...hit, ...(hit.wind ? { windEstimated: true as const } : {}) } : null;
  }
  worldLoaded = false; named() { return []; } places() { return []; } loadWorld() { mocks.worldLoads++; this.worldLoaded = true; return Promise.resolve(); }
} }));
vi.mock('../features/sites/site-facing', () => ({ estimateFacing: () => mocks.estimateFacing() }));
const refreshHover = vi.fn(), refreshReticle = vi.fn();
vi.mock('../features/lift-map/map-readout', () => ({ installMapReadout: () => ({ update() {}, refresh: refreshHover, clear() {}, destroy() {} }), lazyHazardLookup: () => () => null }));
const sampleCentre = vi.fn(() => ({ lat: map.center.lat + 0.1, lon: map.center.lng }));
vi.mock('../features/lift-map/map-reticle', () => ({ installMapReticle: () => ({ refresh: refreshReticle, hold() {}, hide() {}, destroy() {}, get at() { return mocks.reticleAim; }, pick: () => mocks.reticleAim }), visibleCentre: () => sampleCentre() }));
vi.mock('../features/wind/wind-overlay', () => ({ WindOverlay: class { displayMemory = { canvasBytes: 0, glBytes: 0, limited: false }; update(view: unknown) { mocks.windOverlayUpdate(view); } setOptions() {} clear() {} destroy() { mocks.overlayDestroy(); } } }));
vi.mock('../features/wind/wind-session', () => ({ createWindSession: (options: { publish: { status(status: 'loading' | 'ready' | 'unavailable' | 'below-terrain'): void; displayed(displayed: boolean): void; pointWind(): void } }) => { mocks.windPublish = options.publish; return { ready: new Map(), preparation: { limited: false }, resident: false, get retryable() { return mocks.windRetryable; }, get installed() { return mocks.windInstalled; }, get staged() { return mocks.windStaged; }, get memory() { return mocks.windMemory(); }, get horizonNumericRemaining() { return mocks.windHorizonRemaining(); }, clear() { mocks.windClear(); }, destroy() { mocks.windDestroy(); }, update: mocks.updateWind, reconcile: mocks.reconcileWind, retry: mocks.windRetry, preferFrames: mocks.windPrefer, playbackChanged() {}, heightChanged() {}, showHour: mocks.windShow, canShow: () => mocks.windReady }; } }));
vi.mock('../features/install/install-offer', () => ({ startInstallOffer: mocks.startInstallOffer }));
vi.mock('../features/packs/pack-flag', async original => ({ ...await original<typeof import('../features/packs/pack-flag')>(), packsSupported: () => mocks.packsSupported }));
vi.mock('../features/packs/pack-panel', () => ({ createPackSession: ({ opened }: PackSessionDeps) => { mocks.packSessionCreated(); return { toggle() { opened(true); }, escape() { opened(false); return true; }, sync: mocks.packSync, retitle() {}, retry: async () => {}, resume() {} }; } }));
vi.mock('../features/location/location-controller', () => ({ createLocationController: () => ({ locate() {}, prime: mocks.locationPrime, clear() {}, position: async () => null, reset() { mocks.locationReset(); }, dispose() {} }) }));
vi.mock('../shell/clock', () => ({
  createClock(_host: unknown, options: ClockOptions) {
    timelineOptions = options;
    return { update() {}, setMapCenter: clockCentre, setTimeZone() {}, setReadiness() {}, setHighlightedDays() {}, setShowing() {}, setStars() {}, rewarm() {}, destroy() {}, cancelGesture: () => { const result = cancelled; cancelled = null; return result; } };
  }
}));

import { createPreviewApp } from './create-preview-app';
import type { OverlayState } from '../channels/overlay-state';
import { type PackSessionDeps, heldAreas, packsProgress } from './pack-wiring';
import { resetSnowglobeState, snowglobeOpen } from './snowglobe-state';

let timelineOptions: ClockOptions;
let cancelled: { changed: boolean } | null;
const clockCentre = vi.fn();
type CameraMove = (camera: { center: [number, number]; zoom: number }, data?: object) => void;
let map: {
  on(type: string, handler: (...args: never[]) => void): void;
  off(): void;
  once(type: string, handler: (...args: never[]) => void): void;
  getCenter(): { lat: number; lng: number };
  getZoom(): number;
  getMinZoom(): number;
  getMaxZoom(): number;
  zoomIn(options?: { duration?: number }): void;
  zoomOut(options?: { duration?: number }): void;
  getCanvasContainer(): { contains(node: Node): boolean };
  getBounds(): { getWest(): number; getEast(): number; getSouth(): number; getNorth(): number };
  getContainer(): object;
  getLayer(id: string): unknown;
  removeLayer(id: string): void;
  setLayoutProperty(layerId: string, name: string, value: unknown): void;
  getSource(id: string): undefined;
  removeSource(id: string): void;
  getStyle(): object;
  jumpTo: CameraMove;
  flyTo?: CameraMove;
  easeTo?: CameraMove;
  zoom: number;
  remove(): void;
  fire(type: string, event?: unknown): void;
  center: { lat: number; lng: number };
};

async function harness(wind = false, search = '?model=auto&wind=0&lat=40&lon=-100&z=6', settle = true, options?: Parameters<typeof createPreviewApp>[0], startup?: { installHost?: boolean; packsSupported?: boolean; stored?: Record<string, string>; deferStyleLoad?: boolean }) {
  const handlers = new Map<string, ((...args: never[]) => void)[]>();
  const listen = (type: string, handler: (...args: never[]) => void) => { handlers.set(type, [...handlers.get(type) ?? [], handler]); };
  map = {
    center: { lat: 40, lng: -100 }, zoom: 6,
    on: listen, once: listen, off() {},
    getCenter() { return this.center; }, getZoom() { return this.zoom; },
    getMinZoom: () => 0, getMaxZoom: () => MAP_MAX_ZOOM,
    zoomIn: vi.fn(), zoomOut: vi.fn(),
    getCanvasContainer: () => ({ contains: () => false }),
    getBounds: () => ({ getWest: () => -100.2, getEast: () => -99.8, getSouth: () => 39.8, getNorth: () => 40.2 }),
    getContainer: () => ({ getBoundingClientRect: () => ({ left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }) }), getLayer: () => undefined, removeLayer: vi.fn(), setLayoutProperty: vi.fn(), getSource: () => undefined, removeSource: vi.fn(), getStyle: () => ({}), remove: vi.fn(),
    jumpTo(camera) { this.center = { lat: camera.center[1], lng: camera.center[0] }; this.zoom = camera.zoom; this.fire('moveend'); },
    fire(type, event = {}) { for (const handler of handlers.get(type) ?? []) handler(event as never); }
  };
  const location = { pathname: '/', search }, stored = new Map<string, string>(Object.entries(startup?.stored ?? {}));
  const writes: { mode: string; url: string }[] = [];
  const stack = [{ search, state: null as unknown }];
  let stackIndex = 0;
  const setUrl = (mode: 'push' | 'replace', url: string, state: unknown) => {
    writes.push({ mode, url });
    const next = new URL(url, 'https://preview.test').search;
    if (mode === 'push') { stack.splice(stackIndex + 1); stack.push({ search: next, state }); stackIndex = stack.length - 1; }
    else stack[stackIndex] = { search: next, state };
    location.search = next;
  };
  const localStorage = { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => { stored.set(key, value); }, removeItem: (key: string) => { stored.delete(key); } };
  const win = Object.assign(new EventTarget(), {
    location, localStorage,
    history: {
      get state() { const entry = stack[stackIndex]!; return entry.search === location.search ? entry.state : null; },
      pushState: (state: unknown, _: string, url: string) => setUrl('push', url, state),
      replaceState: (state: unknown, _: string, url: string) => setUrl('replace', url, state),
      go(delta = 0) {
        const next = stackIndex + delta;
        if (next < 0 || next >= stack.length) return;
        stackIndex = next;
        location.search = stack[stackIndex]!.search;
        win.dispatchEvent(new Event('popstate'));
      },
      back() { this.go(-1); }
    },
    setInterval: () => 1, clearInterval() {}
  });
  const hosts = new Map<string, object>(['#map', '#clock', ...(startup?.installHost ? ['#install-host'] : [])].map(id => [id, { hidden: false }]));
  const doc = Object.assign(new EventTarget(), { visibilityState: 'visible', querySelector: (selector: string) => hosts.get(selector) ?? null });
  vi.stubGlobal('window', win);
  vi.stubGlobal('localStorage', localStorage);
  vi.stubGlobal('document', doc);
  vi.stubGlobal('navigator', {});
  // No network: a real request fails late on a loaded runner, and its retry can land inside a test's fake timers and stall.
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 404 })));
  const root = { dataset: {}, querySelector: (selector: string) => hosts.get(selector) ?? null, querySelectorAll: () => [], toggleAttribute() {} } as unknown as HTMLElement;
  const build = liveBuild({});
  if (wind) build.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
  const frames = build.manifest.frames;
  const requests: { resolve: (result: unknown) => void; reject: (error: unknown) => void; signal: AbortSignal }[] = [];
  mocks.resolveAutoBuild.mockReset().mockImplementation((_api, options: { signal: AbortSignal }) => new Promise((resolve, reject) => requests.push({ resolve, reject, signal: options.signal })));
  showPanel.mockReset();
  mocks.point = null; mocks.pointOptions = null; mocks.windInstalled = null; mocks.windStaged = null; mocks.windPublish = null; cancelled = null;
  mocks.windMemory.mockClear(); mocks.windHorizonRemaining.mockClear();
  mocks.windDestroy.mockReset(); mocks.overlayDestroy.mockReset(); mocks.windOverlayUpdate.mockReset(); mocks.schedulerDispose.mockReset();
  mocks.windClear.mockReset(); mocks.windRetry.mockReset().mockReturnValue(false); mocks.windRetryable = false; mocks.windShow.mockReset(); mocks.windReady = true; mocks.liftClear.mockReset(); mocks.skySelect.mockReset(); mocks.skyPrepare.mockReset(); mocks.skyRetry.mockReset(); mocks.skyUpdate.mockReset(); mocks.liftSelect.mockReset(); mocks.liftRetry.mockReset(); mocks.liftRetryable = false; mocks.liftUpdate.mockReset(); mocks.liftUnavailable = false; mocks.liftDevice = false; resetNumericDevice(); mocks.liftState = null; mocks.reticleAim = null; mocks.locationReset.mockReset();
  mocks.startInstallOffer.mockReset(); mocks.packsSupported = startup?.packsSupported ?? false; mocks.packSync.mockReset(); mocks.packSessionCreated.mockReset();
  mocks.estimateFacing = () => Promise.resolve(1 << 6 | 2 << 8 | 1 << 10);
  mocks.launchHidden = false; mocks.worldLoads = 0; mocks.launchAltitude = 1950;
  mocks.unnamedLaunch = false; mocks.beforePointSession = null; mocks.publishPointOpen = false;
  const mapError = mocks.mapError; mocks.mapError = null;
  const app = createPreviewApp(options);
  started = app;
  startedApps.push(app);
  mocks.mapError = mapError;
  try { app.start(root); } finally { mocks.mapError = null; }
  if (!startup?.deferStyleLoad) map.fire('style.load');
  if (!settle) return { app, build, frames, requests, writes, location, stored, hosts };
  requests[0]!.resolve({ build, frame: frames[0] });
  await until(() => expect(app.store.view.forecast.value.selectedFrame).toBe(frames[0]!.id));
  map.fire('click', { lngLat: { lat: 40, lng: -100 } });
  await until(() => expect(mocks.point?.current).toBeTruthy());
  writes.length = 0;
  return { app, build, frames, requests, writes, location, stored, hosts };
}

function pointSelect(id: string): void {
  mocks.point!.frameId = id;
  mocks.pointOptions!.selectFrameById(id);
}

let started: ReturnType<typeof createPreviewApp> | null = null;
const startedApps: ReturnType<typeof createPreviewApp>[] = [];
afterEach(() => { for (const app of startedApps.splice(0)) app.dispose(); started = null; });

it.each(['America/Toronto', 'UTC'])('leaves even previously granted location idle on a bare first visit in %s', async zone => {
  mocks.locationPrime.mockClear();
  const { app } = await harness(false, '', false, { firstVisit: firstVisitArea(zone) });
  expect(Boolean(app.Example)).toBe(zone === 'America/Toronto');
  expect(mocks.locationPrime).toHaveBeenCalledWith(false);
});

/** Polls every millisecond: the default 50 ms interval dominated this file's run time. */
const until = (check: () => void) => vi.waitFor(check, { interval: 1 });
const liveBuild = (overrides: Parameters<typeof fixtureBuild>[0]) => fixtureBuild({
  mapFrameCount: 2, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), ...overrides
});

it('refreshes a stationary hover and reticle when storm data arrives after the Field', async () => {
  await harness();
  reportSky({ rain: 'loading' });
  refreshHover.mockClear();
  refreshReticle.mockClear();
  reportSky({ rain: 'ready' });
  expect(refreshHover).toHaveBeenCalledOnce();
  expect(refreshReticle).toHaveBeenCalledOnce();
});

describe.each(['route', 'packs'])('opening %s on first use', panel => {
  it.each(['point', 'Escape', 'Back', 'uninterrupted', 'older Auto site'])('honours the newer choice (%s) while loading', async choice => {
    const ready = deferred();
    const { app, requests, build, frames } = await harness(false, '?model=auto&wind=0', false, {
      routePlanner: async () => {
        await ready.promise;
        return { createRouteSession: (_ctx, _ops, { opened }) => ({
          toggle: () => opened(true), fromPoint() {}, forget: () => true, encoded: () => null, briefing: () => ({}),
          suspend: () => undefined, restore: () => opened(false), escape: () => false, key: () => false
        }) };
      }
    }, { packsSupported: true });
    requests[0]!.resolve({ build, frame: frames[0] });
    await until(() => expect(app.store.view.forecast.value.build).toBe(build));
    mocks.publishPointOpen = true;
    if (choice === 'older Auto site') {
      app.commands.openSite({ name: 'Test launch', lat: 42.5001, lon: -98.2502 });
      await until(() => expect(requests).toHaveLength(2));
    }
    if (panel === 'route') app.commands.toggleRoute(); else app.commands.togglePacks();
    if (choice === 'older Auto site') {
      requests[1]!.resolve({ build, frame: frames[0] });
      await new Promise(resolve => setTimeout(resolve, 0));
    }
    if (choice === 'point') map.fire('click', { lngLat: { lat: 40, lng: -100 } });
    if (choice === 'Escape') document.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' }));
    if (choice === 'Back') window.dispatchEvent(new Event('popstate'));
    ready.resolve();
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(app.store.view.point.value.open).toBe(choice === 'point');
    const opened = choice === 'uninterrupted' || choice === 'older Auto site';
    expect(routeOpen.peek()).toBe(panel === 'route' && opened);
    expect(packsOpen.peek()).toBe(panel === 'packs' && opened);
    if (packsOpen.peek()) document.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' }));
  });
});

it('keeps the open card and its map marker together through a cached navigation', async () => {
  marker.show.mockClear();
  const { app } = await harness();
  mocks.publishPointOpen = true;
  map.fire('click', { lngLat: { lat: 42, lng: -103 } });
  await until(() => expect(app.store.view.point.value.open).toBe(true));
  expect(marker.show).toHaveBeenLastCalledWith(expect.objectContaining({ lat: 42, lon: -103 }));
  marker.clear.mockClear();
  marker.sync.mockClear();
  for (const name of ['pagehide', 'pageshow']) window.dispatchEvent(Object.assign(new Event(name), { persisted: true }));
  map.fire('move');
  expect(app.store.view.point.value.open).toBe(true);
  expect(marker.clear).not.toHaveBeenCalled();
  expect(marker.sync).toHaveBeenCalled();
});

it.each([true, false])('keeps the map within the saved hours while selecting the GFS tail (fromDevice=%s)', async fromDevice => {
  const cycle = '2026-10-30T00:00:00.000Z';
  const time = (hour: number) => new Date(Date.parse(cycle) + hour * 3_600_000).toISOString();
  const frames = [71, 72, 75].map(hour => ({ id: 'f0' + hour, validTime: time(hour), intervalStart: time(hour - 1), intervalEnd: time(hour) }));
  const build = { ...liveBuild({ model: 'gfs', cycle, mapFrameCount: 3, frames }), fromDevice };
  const { app } = await harness(false, '?model=gfs&wind=0&t=' + time(72), false, {
    handoff: { model: 'gfs', result: Promise.resolve(build), controller: new AbortController() }
  });
  const { view } = app.store;
  await until(() => expect(view.forecast.value.selectedFrame).toBe('f072'));
  map.fire('click', { lngLat: { lat: 40, lng: -100 } });
  await until(() => expect(mocks.point?.current).toBeTruthy());
  pointSelect('f075');
  expect(mocks.point?.frameId).toBe('f075');
  expect(view.forecast.value.selectedFrame).toBe(fromDevice ? 'f072' : 'f075');
  expect(view.intent.value.requestedTime).toBe(time(fromDevice ? 72 : 75));
});

it('resumes one freshness timer after a cached navigation and keeps pinned links through failed updates', async () => {
  const build = liveBuild({}), run = build.manifest.buildId;
  const catalog = vi.spyOn(ApiClient.prototype, 'catalog').mockResolvedValue([]);
  const latest = vi.spyOn(ApiClient.prototype, 'latest').mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(build);
  try {
    const { app, location } = await harness(false, `?model=gfs&run=${run}&wind=0`, false, {
      handoff: { model: 'gfs', run, result: Promise.resolve(build), controller: new AbortController() }
    });
    const { view } = app.store;
    await until(() => expect(view.forecast.value.build).toBe(build));
    const fire = (name: string) => window.dispatchEvent(Object.assign(new Event(name), { persisted: true }));
    const stop = vi.spyOn(window, 'clearInterval');
    fire('pagehide');
    expect(stop).toHaveBeenCalledOnce();
    vi.useFakeTimers({ toFake: ['Date', 'setInterval', 'clearInterval'] });
    const start = vi.spyOn(window, 'setInterval').mockImplementation((fn, ms) => setInterval(fn as () => void, ms));
    fire('pageshow');
    fire('pageshow');
    expect(start).toHaveBeenCalledOnce();
    catalog.mockResolvedValue([{ model: 'gfs', available: true, latestBuildId: 'restored', rolledBackFrom: [run] }]);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(view.notices.value.newRun).toBe('Linked GFS run superseded');
    for (let i = 0; i < 2; i++) {
      app.commands.updateRun();
      await until(() => expect(view.notices.value.newRunState).toBe('retry'));
      expect(view.intent.value.requestedRun).toBe(run);
      expect(new URLSearchParams(location.search).get('run')).toBe(run);
      const link = pointLaunchHref({ ...view.point.value, site: { lat: 40, lon: -100 } }, view.forecast.value, view.intent.value);
      expect(link).toContain(`run=${run}`);
    }
    app.dispose();
  } finally {
    vi.useRealTimers(); latest.mockRestore(); catalog.mockRestore();
  }
});

it('shows the GPU alert, disables the map controls and stops loading when the map cannot start', async () => {
  const { maplibregl } = await import('../features/map/map-controller');
  mocks.mapError = new maplibregl.GPUInitializationError({} as never, {} as never);
  const { app } = await harness(false, undefined, false);
  expect(app.store.view.forecast.value.mapFailed).toBe(true);
  expect(app.store.view.notices.value.error).toBe('Map needs WebGL2');
  expect(app.store.view.forecast.value.pendingModel).toBeNull();
  // Anything else is a bug and still throws.
  mocks.mapError = new Error('other');
  const other = createPreviewApp();
  expect(() => other.start({ dataset: {}, querySelector: () => ({}) } as unknown as HTMLElement)).toThrow('other');
  mocks.mapError = null;
  other.dispose();
});

it('links the WebGL2 failure toast to /launches on bare opens and /launches/@lat,lon on deep links', async () => {
  const { maplibregl } = await import('../features/map/map-controller');
  const renderErrorLink = async (search: string, stored?: Record<string, string>) => {
    mocks.mapError = new maplibregl.GPUInitializationError({} as never, {} as never);
    const { app } = await harness(false, search, false, undefined, stored ? { stored } : undefined);
    const win = new Window();
    const prevDoc = globalThis.document;
    globalThis.document = win.document as unknown as Document;
    const host = document.createElement('div');
    document.body.appendChild(host);
    try {
      render(h(Toasts, { view: app.store.view, commands: app.commands }), host);
      const toast = host.querySelector<HTMLElement>('#error');
      const link = toast?.querySelector<HTMLAnchorElement>('a') ?? null;
      link?.focus();
      return {
        role: toast?.getAttribute('role'),
        hidden: toast?.hidden,
        text: toast?.textContent?.trim(),
        href: link?.getAttribute('href'),
        label: link?.textContent,
        tabIndex: link?.tabIndex,
        focused: link !== null && document.activeElement === link
      };
    } finally {
      render(null, host);
      globalThis.document = prevDoc;
      void win.happyDOM.close();
      app.dispose();
    }
  };

  // Bare homepage open: links to /launches and preserves non-default theme, wg, and units.
  const bare = await renderErrorLink('');
  expect(bare).toMatchObject({ role: 'alert', hidden: false, href: '/launches', label: 'Launches', tabIndex: 0, focused: true });
  expect(bare.text).toContain('Map needs WebGL2');

  const bareThemed = await renderErrorLink('?theme=slate&units=imperial', { 'preview-windgram-theme': 'navy' });
  expect(bareThemed).toMatchObject({ role: 'alert', hidden: false, href: '/launches?theme=slate&wg=navy&units=imperial', label: 'Launches', tabIndex: 0, focused: true });

  // Deep link with ?site=... preserves model, run, ref, t, theme, wg, and units.
  const site = await renderErrorLink(
    '?site=40.1,44.5&model=gfs&run=20261215T060000Z-abc&ref=msl&t=2026-12-15T12:00:00Z&theme=slate&units=imperial',
    { 'preview-windgram-theme': 'navy' }
  );
  expect(site).toMatchObject({
    role: 'alert',
    hidden: false,
    href: '/launches/@40.10000,44.50000?model=gfs&run=20261215T060000Z-abc&ref=msl&t=2026-12-15T12%3A00%3A00.000Z&theme=slate&wg=navy&units=imperial',
    label: 'Open forecast',
    tabIndex: 0,
    focused: true
  });

  // Camera deep link within |lat| <= 85 opens the coordinate forecast; |lat| > 85 falls back to /launches.
  const camera = await renderErrorLink('?lat=40.1&lon=44.5&z=7');
  expect(camera).toMatchObject({ role: 'alert', hidden: false, href: '/launches/@40.10000,44.50000', label: 'Open forecast', tabIndex: 0, focused: true });

  const polar = await renderErrorLink('?lat=88&lon=44.5&z=7&theme=chart');
  expect(polar).toMatchObject({ role: 'alert', hidden: false, href: '/launches?theme=chart', label: 'Launches', tabIndex: 0, focused: true });
});

it('reloads after a lost GPU context returns, once online and no pack download runs, at most once a minute', async () => {
  const { app } = await harness();
  const reload = vi.fn(), events = new EventTarget(), stored = new Map<string, string>();
  vi.stubGlobal('location', { reload });
  vi.stubGlobal('addEventListener', events.addEventListener.bind(events));
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) });
  vi.stubGlobal('navigator', { onLine: false });
  packsProgress.value = 0.4;
  map.fire('webglcontextrestored');
  vi.stubGlobal('navigator', { onLine: true });
  events.dispatchEvent(new Event('online'));
  expect(reload).not.toHaveBeenCalled();
  packsProgress.value = null;
  expect(reload).toHaveBeenCalledTimes(1);
  events.dispatchEvent(new Event('online'));
  map.fire('webglcontextrestored');
  expect(reload).toHaveBeenCalledTimes(1);
  app.dispose();

  const next = await harness();
  map.fire('webglcontextrestored');
  expect(reload).toHaveBeenCalledTimes(1);
  expect(next.app.store.view.wind.value).toMatchObject({ status: 'unavailable', displayed: false });
  expect(next.app.store.view.overlay.value).toMatchObject({ displayed: null, replacementFailed: true });
  expect(next.app.store.view.notices.value.gpuLost).toBe(true);
  stored.clear();
  next.app.dispose();
  map.fire('webglcontextrestored');
  expect(reload).toHaveBeenCalledTimes(1);
});

it('sets wind and Field to unavailable with a Reload notice when webglcontextrestored happens offline without a covering saved area', async () => {
  const { app } = await harness();
  const reload = vi.fn(), events = new EventTarget(), stored = new Map<string, string>();
  vi.stubGlobal('location', { reload });
  vi.stubGlobal('addEventListener', events.addEventListener.bind(events));
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) });
  vi.stubGlobal('navigator', { onLine: false });
  heldAreas.value = [];

  const build = app.store.view.forecast.value.build!;
  const frame = app.store.view.forecast.value.selectedFrame!;
  const shown = { build, layer: 'usable-lift-agl' as const, frame };
  mocks.liftState?.({ ...emptyOverlay, displayed: shown, requested: shown, quality: 'detail' });
  mocks.windPublish?.status('ready');
  mocks.windPublish?.displayed(true);
  expect(app.store.view.wind.value.status).toBe('ready');
  expect(overlayStatus(app.store.view)).toContain('Full detail');

  map.fire('webglcontextrestored');
  expect(reload).not.toHaveBeenCalled();
  expect(app.store.view.wind.value).toMatchObject({ status: 'unavailable', displayed: false });
  expect(app.store.view.overlay.value).toMatchObject({ displayed: null, replacementFailed: true });
  expect(overlayStatus(app.store.view)).toBe('Forecast unavailable · No forecast shown');
  expect(app.store.view.notices.value.gpuLost).toBe(true);

  // Subsequent overlay/wind updates cannot overwrite the unavailable state until reload.
  mocks.liftState?.({ ...emptyOverlay, displayed: shown, requested: shown, quality: 'detail' });
  mocks.windPublish?.status('ready');
  mocks.windPublish?.displayed(true);
  expect(app.store.view.wind.value).toMatchObject({ status: 'unavailable', displayed: false });
  expect(app.store.view.overlay.value).toMatchObject({ displayed: null, replacementFailed: true });
  app.dispose();
});

it('reloads offline after webglcontextrestored when a controlling service worker and a saved area cover the view', async () => {
  const { app } = await harness();
  const reload = vi.fn(), events = new EventTarget(), stored = new Map<string, string>();
  vi.stubGlobal('location', { reload });
  vi.stubGlobal('addEventListener', events.addEventListener.bind(events));
  vi.stubGlobal('sessionStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) });
  vi.stubGlobal('navigator', { onLine: false, serviceWorker: { controller: {} } });
  // Map center in harness is (40, -100); area outside it does not reload.
  heldAreas.value = [[5, 45, 10, 48]];
  map.fire('webglcontextrestored');
  expect(reload).not.toHaveBeenCalled();
  // Once a saved area covering the view is reported, reload fires.
  heldAreas.value = [[-105, 38, -95, 42]];
  expect(reload).toHaveBeenCalledTimes(1);
  heldAreas.value = [];
  app.dispose();
});

it('writes the wind height to the URL when the wind column sets it', async () => {
  const test = await harness(true);
  test.app.commands.setWind({ style: 'hybrid', visible: true, paused: false, height: 2000 });
  expect(test.app.store.view.intent.value.windHeight).toBe(2000);
  expect(new URLSearchParams(test.location.search).get('wheight')).toBe('2000');
});

it('destroys the route channel once when its session closes during page disposal', async () => {
  const channel = { update() {}, clear() {}, destroy: vi.fn() };
  const opened = vi.fn();
  const { app } = await harness(false, undefined, true, {
    routePlanner: async () => ({
      createRouteSession({ live }) {
        return {
          toggle() { live.channels.push(channel); opened(); },
          restore(encoded) {
            if (encoded !== null) return;
            live.channels.splice(live.channels.indexOf(channel), 1);
            channel.destroy();
          },
          fromPoint() {}, forget: () => true, escape: () => false, key: () => false,
          encoded: () => null, briefing: () => ({}), suspend: () => undefined
        };
      }
    })
  });
  app.commands.toggleRoute();
  await until(() => expect(opened).toHaveBeenCalledOnce());
  app.dispose();
  expect(channel.destroy).toHaveBeenCalledOnce();
  expect(mocks.overlayDestroy).toHaveBeenCalledOnce();
  expect(map.remove).toHaveBeenCalledOnce();
});

it('finishes application cleanup when wind destruction fails', async () => {
  const test = await harness(), error = new Error('Lost graphics context');
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.windDestroy.mockImplementationOnce(() => { throw error; });
  try {
    expect(() => test.app.dispose()).not.toThrow();
    expect(mocks.overlayDestroy).toHaveBeenCalledTimes(1);
    expect(mocks.schedulerDispose).toHaveBeenCalledTimes(1);
    expect(map.remove).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith('Preview cleanup failed', error);
    test.app.dispose();
    expect(mocks.windDestroy).toHaveBeenCalledTimes(1);
    expect(mocks.schedulerDispose).toHaveBeenCalledTimes(1);
  } finally { report.mockRestore(); }
});

it('suspends outstanding work for BFCache even when clearing graphics fails', async () => {
  const test = await harness(), error = new Error('Lost graphics context');
  map.fire('moveend');
  const request = test.requests.at(-1)!;
  const report = vi.spyOn(console, 'error').mockImplementation(() => {});
  mocks.windClear.mockImplementationOnce(() => { throw error; });
  try {
    expect(() => window.dispatchEvent(Object.assign(new Event('pagehide'), { persisted: true }))).not.toThrow();
    expect(request.signal.aborted).toBe(true);
    expect(mocks.locationReset).toHaveBeenCalled();
    expect(mocks.liftClear).toHaveBeenCalled();
    expect(report).toHaveBeenCalledWith('Preview cleanup failed', error);
    expect(map.remove).not.toHaveBeenCalled();
  } finally { test.app.dispose(); report.mockRestore(); }
});

it('preserves selected response and processing headroom during speculative admission', async () => {
  const test = await harness();
  const budget = mocks.budget!, responsesBytes = 4 * 1024 * 1024, processingBytes = 20 * 1024 * 1024;
  const background = budget.reserve('test-background', budget.limit - budget.used - responsesBytes - processingBytes, 'background');
  const overflow = budget.reserve('test-background-overflow', 1, 'background');
  const responses = budget.reserve('test-selected-response', responsesBytes);
  const processing = budget.reserve('test-selected-processing', processingBytes);
  try {
    expect(background).not.toBeNull();
    expect(overflow).toBeNull();
    expect(responses).not.toBeNull();
    expect(processing).not.toBeNull();
    expect(budget.used).toBe(budget.limit);
  } finally {
    processing?.release(); responses?.release(); overflow?.release(); background?.release(); test.app.dispose();
  }
});

it('checks Field admission without collecting whole-horizon wind diagnostics', async () => {
  const test = await harness();
  Object.assign(test.build.manifest, { mapData: { sha256: 'a', bytes: 1 } });
  mocks.windStaged = { build: test.build, frame: test.frames[0]!.id, height: 'surface' };
  test.app.commands.setWind({ style: 'hybrid', visible: true, paused: false, height: 'surface' });
  mocks.windMemory.mockClear(); mocks.windHorizonRemaining.mockClear();
  for (let index = 0; index < 120; index++) expect(mocks.liftOptions!.protectedBytes!()).toBeGreaterThan(4096);
  expect(mocks.windHorizonRemaining).toHaveBeenCalledTimes(120);
  expect(mocks.windMemory).not.toHaveBeenCalled();
});

it('stores the view each URL write describes, with the model Auto shows there', async () => {
  const test = await harness();
  expect(JSON.parse(test.stored.get('av.view.v1')!)).toEqual({ lat: '40.0000', lon: '-100.0000', z: '6', auto: test.build.manifest.model });
  map.jumpTo({ center: [6.21, 45.86], zoom: 10 });
  expect(JSON.parse(test.stored.get('av.view.v1')!)).toMatchObject({ lat: '45.8600', lon: '6.2100', z: '10' });
});

it('resets a pending tap only for an actual two-finger map gesture', async () => {
  await harness();
  const zoom = { isEnabled: vi.fn(() => true), disable: vi.fn(), enable: vi.fn() };
  Object.assign(map, { doubleClickZoom: zoom });
  const move = (type: string, count = 2) => map.fire('movestart', { originalEvent: { type, touches: Array(count) } });
  move('mousemove');
  move('touchmove', 1);
  move('touchend');
  map.fire('movestart', { terrainCamera: true });
  expect(zoom.disable).not.toHaveBeenCalled();
  move('touchmove');
  expect(zoom.disable).toHaveBeenCalledOnce();
  expect(zoom.enable).toHaveBeenCalledOnce();
  zoom.isEnabled.mockReturnValue(false);
  move('touchmove');
  expect(zoom.enable).toHaveBeenCalledOnce();
});

it('leaves wind alone while the camera moves', async () => {
  await harness();
  mocks.reconcileWind.mockClear();
  map.fire('move');
  expect(mocks.reconcileWind).not.toHaveBeenCalled();
});

it('tells the Clock the map\'s centre when a pan settles, not while it moves', async () => {
  await harness();
  map.fire('moveend');
  clockCentre.mockClear();
  const at = { lat: map.center.lat + 0.3, lng: map.center.lng + 0.3 };
  map.center = at;
  map.fire('move');
  expect(clockCentre).not.toHaveBeenCalled();
  map.fire('moveend');
  expect(clockCentre).toHaveBeenLastCalledWith(at.lat, at.lng);
});

it('leaves wind to Auto\'s resolve when the camera stops', async () => {
  await harness(true, '?model=auto&wind=1&lat=40&lon=-100&z=6');
  mocks.updateWind.mockClear();
  map.fire('moveend');
  expect(mocks.updateWind).not.toHaveBeenCalled();
});

it('keeps Auto through a terrain turn, a pan, then a native turn during the new request', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  const test = await harness();
  Object.assign(map, { getTerrain: () => ({ source: 'mesh' }) });
  const before = test.requests.length;
  const turn = { terrainCamera: true };
  map.fire('movestart', turn); map.fire('move', turn); map.fire('moveend', turn);
  expect(test.requests).toHaveLength(before);
  map.fire('movestart');
  map.center.lat += 1;
  map.fire('move'); map.fire('moveend');
  expect(test.requests).toHaveLength(before + 1);
  const pan = test.requests.at(-1)!;
  expect(sampleCentre).toHaveLastReturnedWith({ lat: 41.1, lon: -100 });
  sampleCentre.mockClear();
  map.fire('movestart'); map.fire('move'); map.fire('moveend');
  expect(sampleCentre).not.toHaveBeenCalled();
  expect(pan.signal.aborted).toBe(false);
  expect(test.requests).toHaveLength(before + 1);
  map.fire('movestart');
  map.zoom += 1;
  map.fire('move'); map.fire('moveend');
  expect(pan.signal.aborted).toBe(true);
  expect(test.requests).toHaveLength(before + 2);
});

it('keeps the hours\' warm-up order when Auto resolves the same build after a pan', async () => {
  const test = await harness();
  mocks.windPrefer.mockClear();
  const before = test.requests.length;
  map.fire('moveend');
  expect(test.requests).toHaveLength(before + 1);
  test.requests.at(-1)!.resolve({ build: test.build, frame: test.frames[0] });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(mocks.windPrefer).not.toHaveBeenCalledWith([]);
});

it.each([1, 0])('preserves a point-only selection when same-build Auto resolves map frame %s', async resultIndex => {
  const test = await harness();
  timelineOptions.onIntent?.(1);
  timelineOptions.onSelect(1, 'none');
  cancelled = { changed: true };
  const previousRequests = test.requests.length;
  pointSelect(test.frames[2]!.id);
  expect(test.requests).toHaveLength(previousRequests + 1);
  const request = test.requests.at(-1)!;
  request.resolve({ build: test.build, frame: test.frames[resultIndex] });
  await new Promise(resolve => setTimeout(resolve, 0));
  await until(() => expect(test.app.store.view.forecast.value.selectedFrame).toBe(test.frames[resultIndex]!.id));
  expect(mocks.point!.frameId).toBe(test.frames[2]!.id);
  expect(test.writes.filter(write => write.mode === 'push')).toHaveLength(0);
});

it('repairs the current URL after an intervening camera write and a drag returned to start', async () => {
  const test = await harness();
  timelineOptions.onIntent?.(1);
  timelineOptions.onSelect(1, 'none');
  map.center = { lat: 41, lng: -100 };
  map.fire('moveend');
  const stale = test.requests.at(-1)!;
  expect(new URLSearchParams(test.location.search).get('t')).toBe(test.frames[1]!.validTime);
  timelineOptions.onIntent?.(0);
  expect(stale.signal.aborted).toBe(true);
  timelineOptions.onSelect(0, 'none');
  cancelled = { changed: true };
  pointSelect(test.frames[2]!.id);
  const params = new URLSearchParams(test.location.search);
  expect(params.get('t')).toBe(test.frames[0]!.validTime);
  expect(params.get('lat')).toBe('41.0000');
  // The camera move replaced its entry; nothing here was a choice.
  expect(test.writes.filter(write => write.mode === 'push')).toHaveLength(0);
  expect(test.writes.at(-1)!.mode).toBe('replace');
  stale.resolve({ build: test.build, frame: test.frames[1] });
  test.requests.at(-1)!.resolve({ build: test.build, frame: test.frames[0] });
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(test.app.store.view.forecast.value.selectedFrame).toBe(test.frames[0]!.id);
  await until(() => expect(mocks.point!.frameId).toBe(test.frames[2]!.id));
});

it('continues following automatic and explicit map selections', async () => {
  const test = await harness();
  map.fire('moveend');
  test.requests.at(-1)!.resolve({ build: test.build, frame: test.frames[1] });
  await until(() => expect(test.app.store.view.forecast.value.selectedFrame).toBe(test.frames[1]!.id));
  expect(mocks.point!.frameId).toBe(test.frames[1]!.id);
  pointSelect(test.frames[2]!.id);
  test.app.commands.selectFrame(0, 'push');
  expect(mocks.point!.frameId).toBe(test.frames[0]!.id);
});

it('closes the point when Auto resolves a new build', async () => {
  const test = await harness();
  pointSelect(test.frames[2]!.id);
  const next = liveBuild({ buildId: '20261030T000000Z-00000000-0000-4000-8000-000000000001' });
  map.fire('moveend');
  test.requests.at(-1)!.resolve({ build: next, frame: next.manifest.frames[0] });
  await until(() => expect(test.app.store.view.forecast.value.build).toBe(next));
  expect(mocks.point!.current).toBeNull();
});

it('keeps the point, as it shows, across a switch to a model that covers it', async () => {
  const test = await harness();
  mocks.pointOptions!.publish.open({ lat: 40, lon: -100 });
  test.app.commands.pointAction('windgram');
  const next = liveBuild({ buildId: '20261030T000000Z-00000000-0000-4000-8000-000000000001' });
  test.app.commands.selectModel('auto' as never);
  test.requests.at(-1)!.resolve({ build: next, frame: next.manifest.frames[0] });
  await until(() => expect(mocks.point!.current).toEqual({ build: next, point: { lat: 40, lon: -100 } }));
  expect(test.app.store.view.point.value).toMatchObject({ open: true, expanded: true });
});

it('opens the Meteogram from the card, keeps it across a model switch, keeps it across a day view, and leaves it for the Windgram action', async () => {
  const test = await harness();
  showPanel.mockImplementation(view => { mocks.pointOptions!.onPanelViewChange?.(view); return true; });
  mocks.pointOptions!.publish.open({ lat: 40, lon: -100 });
  test.app.commands.pointAction('meteogram');
  await until(() => expect(showPanel).toHaveBeenCalledWith('meteogram'));
  // The next model's panel opens on the Meteogram again once it draws.
  const next = liveBuild({ buildId: '20261030T000000Z-00000000-0000-4000-8000-000000000001' });
  test.app.commands.selectModel('auto' as never);
  test.requests.at(-1)!.resolve({ build: next, frame: next.manifest.frames[0] });
  await until(() => expect(mocks.point!.current).toEqual({ build: next, point: { lat: 40, lon: -100 } }));
  mocks.pointOptions!.onPanelViewChange?.('windgram');
  mocks.pointOptions!.publish.busy(false);
  expect(showPanel.mock.calls).toEqual([['meteogram'], ['meteogram']]);
  // A day view keeps the Meteogram. The Windgram action leaves it.
  map.fire('click', { lngLat: { lat: 41, lng: -99 } });
  expect(test.app.store.view.point.value.expanded).toBe(false);
  test.app.commands.setPointViewMode!(test.app.store.view.intent.value.pointViewMode);
  expect(test.app.store.view.point.value.expanded).toBe(true);
  await Promise.resolve();
  expect(showPanel).toHaveBeenCalledTimes(2);
  expect(new URLSearchParams(test.location.search).get('view')).toBe('meteogram');
  test.app.commands.pointAction('windgram');
  expect(showPanel).toHaveBeenLastCalledWith('windgram');
  expect(new URLSearchParams(test.location.search).get('view')).toBe('windgram');
});

it('opens the Sounding from the card once the loading Windgram can show it, and leaves the Windgram on a day without levels', async () => {
  const test = await harness();
  const view = () => new URLSearchParams(test.location.search).get('view');
  mocks.pointOptions!.publish.open({ lat: 40, lon: -100 });
  mocks.pointOptions!.publish.busy(true);
  test.app.commands.pointAction('sounding');
  expect(test.app.store.view.point.value.expanded).toBe(true);
  await until(() => expect(showPanel).toHaveBeenCalledWith('sounding'));
  // Data can arrive before mounting, or while a chart waits for enough data.
  mocks.pointOptions!.publish.busy(false);
  expect(view()).toBe('sounding');
  showPanel.mockReturnValue(false);
  mocks.pointOptions!.publish.busy(true);
  expect(view()).toBe('sounding');
  showPanel.mockImplementation(next => { mocks.pointOptions!.onPanelViewChange?.(next); return true; });
  mocks.pointOptions!.publish.busy(false);
  expect(view()).toBe('sounding');
  showPanel.mockClear();
  mocks.pointOptions!.publish.busy(false);
  expect(showPanel).not.toHaveBeenCalled();

  // Once loaded, a day without levels ends the request on the Windgram.
  test.app.commands.pointAction('windgram');
  showPanel.mockReturnValue(false);
  mocks.pointOptions!.publish.busy(true);
  test.app.commands.pointAction('sounding');
  expect(view()).toBe('sounding');
  mocks.pointOptions!.publish.busy(false);
  expect(view()).toBe('windgram');
  showPanel.mockClear().mockReturnValue(true);
  mocks.pointOptions!.publish.busy(false);
  expect(showPanel).not.toHaveBeenCalled();
});

it('does not reopen Models when a newer Windgram action overtakes the expansion', async () => {
  const test = await harness();
  mocks.pointOptions!.publish.open({ lat: 40, lon: -100 });
  test.app.commands.pointAction('models');
  expect(mocks.pointOptions!.compare?.isOpen()).toBe(true);
  test.app.commands.pointAction('windgram');
  expect(mocks.pointOptions!.compare?.isOpen()).toBe(false);
  test.app.commands.pointAction('meteogram');
  showPanel.mockImplementation(view => { mocks.pointOptions!.onPanelViewChange?.(view); return true; });
  await until(() => expect(showPanel).toHaveBeenCalledWith('meteogram'));
  expect(showPanel).not.toHaveBeenCalledWith('models');
  expect(new URLSearchParams(test.location.search).get('view')).toBe('meteogram');
});

it('closes the point when the new model leaves it out, and when the pilot closes it while the model loads', async () => {
  const test = await harness();
  mocks.pointOptions!.publish.open({ lat: 40, lon: -100 });
  const europe = liveBuild({ model: 'icon-eu', buildId: '20261030T000000Z-00000000-0000-4000-8000-000000000001' });
  test.app.commands.selectModel('auto' as never);
  test.requests.at(-1)!.resolve({ build: europe, frame: europe.manifest.frames[0] });
  await until(() => expect(test.app.store.view.forecast.value.build).toBe(europe));
  expect(mocks.point!.current).toBeNull();

  map.fire('click', { lngLat: { lat: 40, lng: -100 } });
  await until(() => expect(mocks.point!.current).toBeTruthy());
  mocks.pointOptions!.publish.open({ lat: 40, lon: -100 });
  const next = liveBuild({ buildId: '20261030T000000Z-00000000-0000-4000-8000-000000000002' });
  test.app.commands.selectModel('auto' as never);
  test.app.commands.closePoint();
  test.requests.at(-1)!.resolve({ build: next, frame: next.manifest.frames[0] });
  await until(() => expect(test.app.store.view.forecast.value.build).toBe(next));
  expect(mocks.point!.current).toBeNull();
});

describe('keeps the place the pilot picked while a run loads', () => {
  type Built = ReturnType<typeof liveBuild>;
  const later = (model = 'gfs') => liveBuild({ model, buildId: '20261030T000000Z-00000000-0000-4000-8000-000000000001' });
  const tapAt = async (lat: number, lon: number) => {
    map.fire('click', { lngLat: { lat, lng: lon } });
    await until(() => expect(mocks.point!.current).toMatchObject({ point: { lat, lon } }));
    mocks.pointOptions!.publish.open({ lat, lon });
  };
  /** A fixed-model app whose latest-run reads wait for `answer`. */
  const fixed = async () => {
    const reads: ((build: unknown) => void)[] = [];
    vi.spyOn(ApiClient.prototype, 'latest').mockImplementation(() => new Promise(resolve => reads.push(resolve as never)));
    const test = await harness(false, '?model=gfs&wind=0&lat=40&lon=-100&z=6', false);
    reads.shift()!(test.build);
    await until(() => expect(test.app.store.view.forecast.value.build).toBe(test.build));
    await tapAt(40, -100);
    return { ...test, answer: async (build: Built) => { await until(() => expect(reads).not.toHaveLength(0)); reads.shift()!(build); } };
  };
  const auto = async () => {
    const test = await harness();
    mocks.pointOptions!.publish.open({ lat: 40, lon: -100 });
    return { ...test, answer: async (build: Built) => { test.requests.at(-1)!.resolve({ build, frame: build.manifest.frames[0] }); } };
  };
  afterEach(() => { vi.restoreAllMocks(); });

  it.each(['auto', 'gfs'])('opens the place tapped during an Update once the %s run lands', async model => {
    const test = model === 'auto' ? await auto() : await fixed();
    const next = later();
    test.app.commands.updateRun();
    await tapAt(41, -99);
    await test.answer(next);
    await until(() => expect(test.app.store.view.forecast.value.build).toBe(next));
    await until(() => expect(mocks.point!.current).toEqual({ build: next, point: { lat: 41, lon: -99 } }));
    expect(test.app.store.view.point.value.open).toBe(true);
  });

  it.each(['card', 'windgram'] as const)('keeps the %s, and its day wind, open across an Update', async shown => {
    const test = await harness();
    mocks.pointOptions!.publish.open({ lat: 40, lon: -100 });
    if (shown === 'windgram') test.app.commands.pointAction('windgram'); else test.app.store.writer.point({ windOpen: true });
    const next = later();
    // A second tap on Update while the run loads changes nothing.
    test.app.commands.updateRun(); test.app.commands.updateRun();
    test.requests.at(-1)!.resolve({ build: next, frame: next.manifest.frames[0] });
    await until(() => expect(mocks.point!.current).toEqual({ build: next, point: { lat: 40, lon: -100 } }));
    expect(test.app.store.view.point.value).toMatchObject(shown === 'windgram' ? { open: true, expanded: true } : { open: true, expanded: false, windOpen: true });
  });

  it.each(['closePoint', 'Escape'] as const)('keeps the card closed by %s during an Update', async how => {
    const test = await harness();
    mocks.pointOptions!.publish.open({ lat: 40, lon: -100 });
    const next = later();
    test.app.commands.updateRun();
    if (how === 'Escape') document.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' })); else test.app.commands.closePoint();
    // Closing can step back through history, which asks Auto again: the run that lands answers the last ask.
    test.requests.at(-1)!.resolve({ build: next, frame: next.manifest.frames[0] });
    await until(() => expect(test.app.store.view.forecast.value.build).toBe(next));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(mocks.point!.current).toBeNull();
  });

  it('opens the place tapped while a picked model loads', async () => {
    const test = await fixed();
    const next = later('hrrr');
    void test.app.commands.selectModel('hrrr' as never);
    await tapAt(41, -99);
    await test.answer(next);
    await until(() => expect(test.app.store.view.forecast.value.build).toBe(next));
    await until(() => expect(mocks.point!.current).toEqual({ build: next, point: { lat: 41, lon: -99 } }));
  });

  it.each(['finds no run', 'fails'])('drops the Auto hold after an Auto switch that %s, so a later Auto build opens the history entry\'s place afresh', async outcome => {
    const test = await fixed(), before = test.requests.length;
    const switching = test.app.commands.selectModel('auto' as never);
    await until(() => expect(test.requests).toHaveLength(before + 1));
    if (outcome === 'fails') test.requests.at(-1)!.reject(new Error('offline')); else test.requests.at(-1)!.resolve(null);
    await switching;
    expect(test.app.store.view.forecast.value.build).toBe(test.build);
    await tapAt(41, -99);
    test.app.commands.pointAction('windgram');
    // A popstate to an Auto entry takes no hold: no card waits on its build ("Loading forecast…"); the entry's site opens.
    test.location.search = '?model=auto&lat=41&lon=-99&z=6&site=41.00000,-99.00000';
    window.dispatchEvent(new Event('popstate'));
    await until(() => expect(test.requests).toHaveLength(before + 2));
    const next = later();
    test.requests.at(-1)!.resolve({ build: next, frame: next.manifest.frames[0] });
    await until(() => expect(mocks.point!.current).toEqual({ build: next, point: { lat: 41, lon: -99 } }));
    expect(test.app.store.view.point.value).toMatchObject({ open: true, busy: false, expanded: false });
  });

  it.each(['fails', 'finds only an older run'])('lets a later Auto build close the card after an Update that %s', async outcome => {
    const test = await harness();
    mocks.pointOptions!.publish.open({ lat: 40, lon: -100 });
    test.app.commands.updateRun();
    const update = test.requests.at(-1)!, older = liveBuild({ buildId: '20261029T000000Z-00000000-0000-4000-8000-000000000000', cycle: '2026-10-29T00:00:00.000Z' });
    if (outcome === 'fails') update.reject(new Error('offline')); else update.resolve({ build: older, frame: older.manifest.frames[0] });
    await until(() => expect(test.app.store.view.notices.value.newRunState).not.toBe('loading'));
    const next = later();
    map.fire('moveend');
    test.requests.at(-1)!.resolve({ build: next, frame: next.manifest.frames[0] });
    await until(() => expect(test.app.store.view.forecast.value.build).toBe(next));
    expect(mocks.point!.current).toBeNull();
  });
});

describe('shows a model switch as busy, with its name', () => {
  afterEach(() => { vi.restoreAllMocks(); });
  /** A GFS app on screen whose next latest-run reads wait. */
  const onGfs = async () => {
    const reads: { model: string; resolve: (build: unknown) => void }[] = [];
    vi.spyOn(ApiClient.prototype, 'latest').mockImplementation(model => new Promise(resolve => reads.push({ model, resolve: resolve as never })));
    const test = await harness(false, '?model=gfs&wind=0&lat=40&lon=-100&z=6', false);
    reads.shift()!.resolve(test.build);
    await until(() => expect(test.app.store.view.forecast.value.build).toBe(test.build));
    return { ...test, reads };
  };
  const toasts = (app: ReturnType<typeof createPreviewApp>) => {
    const win = new Window(), prevDoc = globalThis.document;
    globalThis.document = win.document as unknown as Document;
    const host = document.createElement('div');
    try {
      render(h(Toasts, { view: app.store.view, commands: app.commands }), host);
      const at = (id: string) => host.querySelector<HTMLElement>(`#${id}`)!;
      return { role: at('model-switch').getAttribute('role'), tone: at('model-switch').dataset.tone, text: at('model-switch').hidden ? '' : at('model-switch').textContent?.trim(), tileError: !at('tile-error').hidden, basemap: at('basemap-down').hidden ? '' : at('basemap-down').textContent?.trim() };
    } finally { render(null, host); globalThis.document = prevDoc; void win.happyDOM.close(); }
  };

  it.each(['gfs', 'auto'] as const)('restores an explicit %s history entry while the opposite choice is staged', async model => {
    const { app, frames, build, requests, location } = model === 'gfs' ? await onGfs() : await harness();
    const { view } = app.store, selected = frames[1]!;
    const manual = deferred<ReturnType<typeof liveBuild>>();
    if (model === 'auto') vi.spyOn(ApiClient.prototype, 'latest').mockReturnValue(manual.promise);
    else app.commands.selectFrame(0, 'replace');
    const choosing = app.commands.selectModel(model === 'gfs' ? 'auto' : 'gfs');
    if (model === 'gfs') await until(() => expect(requests).toHaveLength(1));
    location.search = `?model=${model}&wind=0&lat=40&lon=-100&z=6&t=${selected.validTime}`;
    window.dispatchEvent(new Event('popstate'));
    if (model === 'auto') {
      await until(() => expect(requests).toHaveLength(2));
      requests[1]!.resolve({ build, frame: selected });
    }
    await until(() => expect(view.forecast.value.selectedFrame).toBe(selected.id));
    // Deliver the cancelled response after navigation, even when the transport ignores abort.
    if (model === 'auto') manual.resolve(build);
    else requests[0]!.resolve({ build, frame: frames[0] });
    await choosing;
    expect(view.intent.value).toMatchObject({ model, requestedTime: selected.validTime });
    expect(view.forecast.value).toMatchObject({ selectedFrame: selected.id, autoSwitching: null, pendingModel: null });
    expect(new URLSearchParams(location.search).get('t')).toBe(selected.validTime);
    expect(new URLSearchParams(location.search).get('model')).toBe(model);
  });

  it.each(['region', 'launch', 'town', 'location'])('honours the latest camera choice when a regional model arrives (%s)', async choice => {
    const { app, reads, location } = await onGfs();
    mocks.publishPointOpen = true;
    focusRegion.mockClear();
    const choosing = app.commands.selectModel('icon-eu');
    const at = { lat: 45.8, lon: 6.2 };
    if (choice === 'location') {
      // Locate reports both its first usable fix and a more precise one after moving the camera.
      for (const fix of [{ lat: 45, lon: 7 }, at]) {
        map.jumpTo({ center: [fix.lon, fix.lat], zoom: 10 });
        expect(app.commands.autoAfterJump(fix)).toBe(false);
      }
    } else if (choice !== 'region') app.commands.openSite({ ...at, name: 'Annecy', ...(choice === 'town' ? { place: true as const } : {}) });
    reads[0]!.resolve(liveBuild({ model: 'icon-eu' }));
    await choosing;
    expect(app.store.view.intent.value.model).toBe('icon-eu');
    expect(focusRegion).toHaveBeenCalledTimes(choice === 'region' ? 1 : 0);
    if (choice === 'region') return;
    if (choice === 'launch') await until(() => expect(mocks.point?.current).toMatchObject({ point: at }));
    const query = new URLSearchParams(location.search);
    expect([query.get('lat'), query.get('lon'), query.get('z')]).toEqual(['45.8000', '6.2000', choice === 'location' ? '10' : '11']);
    expect(query.get('site')).toBe(choice === 'launch' ? '45.80000,6.20000' : null);
  });

  it.each(['Auto miss', 'RRFS failure', 'RRFS cancellation'])('opens a searched launch on the retained forecast after %s', async outcome => {
    const model = outcome === 'Auto miss' ? 'auto' : 'rrfs';
    const { app, requests, build, location } = await onGfs();
    mocks.publishPointOpen = true;
    // An animated search resolves Auto at departure. Arrival skips a second probe.
    map.flyTo = map.easeTo = map.jumpTo = ({ center, zoom }, data) => {
      map.fire('movestart', data);
      map.center = { lat: center[1], lng: center[0] };
      map.zoom = zoom;
      map.fire('moveend', data);
    };
    const manual = deferred<ReturnType<typeof liveBuild>>();
    vi.spyOn(ApiClient.prototype, 'latest').mockReturnValueOnce(manual.promise);
    const choosing = app.commands.selectModel(model);
    if (model === 'auto') await until(() => expect(requests).toHaveLength(1));
    app.commands.openSite({ name: 'Test launch', lat: 42.5001, lon: -98.2502 });
    if (model === 'auto') {
      await until(() => expect(requests).toHaveLength(2));
      requests[1]!.resolve(null);
      requests[0]!.resolve(null);
    } else if (outcome === 'RRFS cancellation') {
      await app.commands.selectModel('gfs');
      manual.resolve(liveBuild({ model: 'rrfs' }));
    } else manual.reject(new TypeError('Failed to fetch'));
    await choosing;
    await until(() => expect(app.store.view.point.value.open).toBe(true));
    expect(mocks.point?.current).toMatchObject({ build, point: { lat: 42.5001, lon: -98.2502 } });
    expect(new URLSearchParams(location.search).get('site')).toBe('42.50010,-98.25020');
  });

  const cachedPage = (name: 'pagehide' | 'pageshow') => window.dispatchEvent(Object.assign(new Event(name), { persisted: true }));

  it.each(['auto', 'rrfs'] as const)('keeps a point through a cached navigation while choosing %s', async model => {
    const { app, requests, reads } = await onGfs();
    const { view } = app.store;
    mocks.publishPointOpen = true;
    map.fire('click', { lngLat: { lat: 40, lng: -100 } });
    await until(() => expect(view.point.value.open).toBe(true));
    const choosing = app.commands.selectModel(model);
    await until(() => expect(model === 'auto' ? requests : reads).toHaveLength(1));
    cachedPage('pagehide');
    if (model === 'auto') requests[0]!.resolve(null);
    else reads[0]!.resolve(liveBuild({ model }));
    await new Promise(resolve => setTimeout(resolve, 0));
    cachedPage('pageshow');
    await until(() => expect(model === 'auto' ? requests : reads).toHaveLength(2));
    const next = liveBuild({ model: 'rrfs', buildId: '20261030T000000Z-00000000-0000-4000-8000-000000000111' });
    if (model === 'auto') requests[1]!.resolve({ build: next, frame: next.manifest.frames[0] });
    else reads[1]!.resolve(next);
    await choosing;
    await until(() => expect(view.forecast.value.build).toBe(next));
    expect(mocks.point?.current).toMatchObject({ build: next, point: { lat: 40, lon: -100 } });
  });

  it('repaints the retained map on cached navigation even if a restarted switch fails', async () => {
    const { app, build } = await onGfs();
    const { view } = app.store;
    const switching = app.commands.selectModel('rrfs');
    cachedPage('pagehide');
    mocks.liftSelect.mockClear();
    vi.spyOn(ApiClient.prototype, 'latest').mockRejectedValueOnce(new TypeError('Failed to fetch'));
    cachedPage('pageshow');
    await until(() => expect(view.forecast.value.pendingModel).toBeNull());
    expect(view.forecast.value.build).toBe(build);
    expect(mocks.liftSelect).toHaveBeenCalledWith(build, expect.anything(), view.forecast.value.selectedFrame);
    await switching;
  });

  it('does not let a camera move start Auto over an explicit pending model', async () => {
    const test = await harness();
    const manual = deferred<ReturnType<typeof liveBuild>>();
    const latest = vi.spyOn(ApiClient.prototype, 'latest').mockReturnValue(manual.promise);
    const choosing = test.app.commands.selectModel('gfs');
    map.center = { lat: 41, lng: -99 };
    map.fire('movestart');
    map.fire('moveend');
    const alternate = liveBuild({ model: 'rrfs', buildId: '20261030T000000Z-00000000-0000-4000-8000-000000000111' });
    test.requests[1]?.resolve({ build: alternate, frame: alternate.manifest.frames[0] });
    await new Promise(resolve => setTimeout(resolve, 0));
    const next = liveBuild({ model: 'gfs' });
    manual.resolve(next);
    await choosing;
    expect(test.requests).toHaveLength(1);
    expect(latest.mock.calls[0]![1]?.signal?.aborted).toBe(false);
    expect(test.app.store.view.forecast.value.build).toBe(next);
    expect(test.app.store.view.intent.value.model).toBe('gfs');
    expect(new URLSearchParams(test.location.search).get('model')).toBe('gfs');
  });

  it.each(['old first', 'old last'] as const)('retargets a pending Auto switch to the new hour (%s)', async order => {
    const { app, frames, build, requests, location } = await onGfs();
    const { view } = app.store, selected = frames[1]!;
    app.commands.selectFrame(0, 'replace');
    const choosing = app.commands.selectModel('auto');
    await until(() => expect(requests).toHaveLength(1));
    const stale = () => requests[0]!.resolve({ build, frame: frames[0] });
    const snapshots: (string | null)[][] = [];
    const stop = effect(() => { snapshots.push([view.forecast.value.selectedFrame, view.intent.value.requestedTime]); });
    try {
      app.commands.selectFrame(1, 'replace');
      if (order === 'old first') stale();
      await until(() => expect(requests).toHaveLength(2));
      expect(requests[0]!.signal.aborted).toBe(true);
      expect(mocks.resolveAutoBuild).toHaveBeenLastCalledWith(expect.anything(), expect.objectContaining({ validTimeMs: Date.parse(selected.validTime) }));
      requests[1]!.resolve({ build, frame: selected });
      if (order === 'old last') { await until(() => expect(view.intent.value.model).toBe('auto')); stale(); }
      await choosing;
      expect(view.intent.value.model).toBe('auto');
      expect(view.forecast.value.selectedFrame).toBe(selected.id);
      expect(view.intent.value.requestedTime).toBe(selected.validTime);
      expect(new URLSearchParams(location.search).get('t')).toBe(selected.validTime);
      expect(mocks.liftSelect).toHaveBeenLastCalledWith(build, expect.anything(), selected.id);
      expect(snapshots.every(([frame, time]) => frames.find(item => item.id === frame)?.validTime === time)).toBe(true);
    } finally { stop(); }
  });

  it('names the model loading in a busy status toast and keeps the basemap notice', async () => {
    const test = await onGfs();
    test.app.store.writer.notices({ basemapDown: true });
    void test.app.commands.selectModel('icon' as never);
    expect(toasts(test.app)).toEqual({ role: 'status', tone: 'busy', text: 'Loading ICON…', tileError: false, basemap: 'Map tiles unavailable' });
    await until(() => expect(test.reads).toHaveLength(1));
    test.reads.shift()!.resolve(liveBuild({ model: 'icon' }));
    await until(() => expect(test.app.store.view.forecast.value.build?.manifest.model).toBe('icon'));
    expect(toasts(test.app).text).toBe('');
  });

  it('shows Auto as busy while the model on screen stays, until Auto settles', async () => {
    const test = await onGfs();
    void test.app.commands.selectModel('auto' as never);
    await until(() => expect(toasts(test.app).text).toBe('Loading Auto…'));
    expect(test.app.store.view.forecast.value.pendingModel).toBeNull();
    const next = liveBuild({ model: 'icon' });
    await until(() => expect(test.requests).not.toHaveLength(0));
    test.requests.at(-1)!.resolve({ build: next, frame: next.manifest.frames[0] });
    await until(() => expect(test.app.store.view.forecast.value.build).toBe(next));
    expect(toasts(test.app).text).toBe('');
  });

  it.each(['icon', 'auto'])('goes back to the model on screen, without a read, when it is chosen while %s loads', async model => {
    const test = await onGfs();
    void test.app.commands.selectModel(model as never);
    await until(() => expect(toasts(test.app).text).not.toBe(''));
    await test.app.commands.selectModel('gfs' as never);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect([test.reads.length, test.app.store.view.forecast.value.build, toasts(test.app).text]).toEqual([model === 'icon' ? 1 : 0, test.build, '']);
  });

  it('ends on the second model chosen during a load', async () => {
    const test = await onGfs();
    void test.app.commands.selectModel('icon' as never);
    void test.app.commands.selectModel('rrfs' as never);
    await until(() => expect(test.reads.map(read => read.model)).toEqual(['icon', 'rrfs']));
    expect(toasts(test.app).text).toBe('Loading RRFS…');
    test.reads[1]!.resolve(liveBuild({ model: 'rrfs' }));
    test.reads[0]!.resolve(liveBuild({ model: 'icon' }));
    await until(() => expect(test.app.store.view.forecast.value.build?.manifest.model).toBe('rrfs'));
    await new Promise(resolve => setTimeout(resolve, 0));
    expect([test.app.store.view.intent.value.model, test.app.store.view.forecast.value.build?.manifest.model, toasts(test.app).text]).toEqual(['rrfs', 'rrfs', '']);
  });
});

it('withholds map wind until the displayed Field matches the installed wind frame', async () => {
  const test = await harness();
  const displayed = test.frames[0]!, selected = test.frames[2]!, layer = 'usable-lift-agl' as const;
  const sample = vi.fn(() => ({ u: 1, v: 0, status: 'valid' }));
  mocks.windInstalled = { build: test.build, frame: selected.id, isOverview: false, height: 'surface', source: { sample } };
  pointSelect(selected.id);
  mocks.liftState!({ ...emptyOverlay, requested: { build: test.build, layer, frame: selected.id }, displayed: { build: test.build, layer, frame: displayed.id } });
  mocks.pointOptions!.publish.changed();
  expect(test.app.store.view.point.value.wind).toBe('');
  expect(sample).not.toHaveBeenCalled();
  mocks.liftState!({ ...emptyOverlay, requested: { build: test.build, layer, frame: selected.id }, displayed: { build: test.build, layer, frame: selected.id } });
  expect(test.app.store.view.point.value.wind).toContain('Map wind');
  expect(sample).toHaveBeenCalledTimes(1);
  const other = liveBuild({ buildId: '20261030T000000Z-00000000-0000-4000-8000-000000000001' });
  mocks.windInstalled = { build: other, frame: selected.id, isOverview: false, height: 'surface', source: { sample } };
  mocks.pointOptions!.publish.changed();
  expect(test.app.store.view.point.value.wind).toBe('');
  expect(sample).toHaveBeenCalledTimes(1);
});

it('marks the default world zoom as a globe and a tight view as local', async () => {
  await harness();
  expect(mocks.resolveAutoBuild.mock.calls[0]?.[1]).toMatchObject({ globe: false, lat: 40, lon: -100 });
  map.zoom = 2;
  map.fire('moveend');
  await until(() => expect(mocks.resolveAutoBuild).toHaveBeenCalledTimes(2));
  expect(mocks.resolveAutoBuild.mock.calls[1]?.[1]).toMatchObject({ globe: true, lat: 40, lon: -100 });
});

it('opens the painted reticle point with F and the accessible map command, even during a turn', async () => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  vi.stubGlobal('HTMLElement', class {});
  vi.stubGlobal('Node', class {});
  const { app } = await harness();
  Object.assign(document, { querySelectorAll: () => [] });
  app.commands.closePoint();
  const aim = mocks.reticleAim = sampleCentre();
  map.fire('click', { lngLat: { lat: 40, lng: -100 } });
  await until(() => expect(mocks.point?.current).toMatchObject({ point: aim }));
  app.commands.closePoint();
  map.center.lat += 0.04;
  document.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'F', code: 'KeyF' }));
  await until(() => expect(mocks.point?.current).toBeTruthy());
  expect(mocks.point?.current).toMatchObject({ point: aim });
  app.commands.closePoint();
  app.commands.forecastAtCenter();
  await until(() => expect(mocks.point?.current).toMatchObject({ point: aim }));
});

it.each(['Escape', 'tap', 'grip'])('closes the card after leaving Windgram by %s without another Auto request', async action => {
  const { app, requests } = await harness();
  mocks.pointOptions!.publish.open({ lat: 40, lon: -100 });
  app.commands.pointAction('windgram');
  const count = requests.length;
  if (action === 'Escape') document.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' }));
  else if (action === 'tap') map.fire('click', { lngLat: { lat: 41, lng: -99 } });
  else app.commands.collapsePoint();
  await until(() => expect(app.store.view.point.value).toMatchObject({ open: true, expanded: false }));
  expect(requests).toHaveLength(count);
  app.commands.closePoint();
  await until(() => expect(mocks.point!.current).toBeNull());
  expect(window.history.state).toMatchObject({ avView: { kind: 'map' } });
});

it('moves the card on a map tap, takes an expanded Windgram back to the card, reads the reticle chip\'s point, and ignores a tap that stops the map', async () => {
  const test = await harness();
  expect(mocks.point?.current).toEqual({ build: test.build, point: { lat: 40, lon: -100 } });
  mocks.pointOptions!.publish.open({ lat: 40, lon: -100 });

  // Camera shortcuts never move the point, even on a press too short for a drag.
  for (const originalEvent of [{ ctrlKey: true }, { shiftKey: true }, { metaKey: true }]) {
    map.fire('click', { lngLat: { lat: 42.5, lng: -98.25 }, originalEvent });
    expect(mocks.point?.current).toEqual({ build: test.build, point: { lat: 40, lon: -100 } });
  }
  // A tap elsewhere moves the card there.
  map.fire('click', { lngLat: { lat: 42.5, lng: -98.25 } });
  await until(() => expect(mocks.point?.current).toEqual({ build: test.build, point: { lat: 42.5, lon: -98.25 } }));
  mocks.pointOptions!.publish.open({ lat: 42.5, lon: -98.25 });
  expect(test.app.store.view.point.value.expanded).toBe(false);

  // With the Windgram expanded, a tap goes back to the card at the same point.
  test.app.commands.pointAction('windgram');
  expect(test.app.store.view.point.value.expanded).toBe(true);
  map.fire('click', { lngLat: { lat: 41, lng: -99 } });
  expect(test.app.store.view.point.value.expanded).toBe(false);
  expect(mocks.point?.current).toEqual({ build: test.build, point: { lat: 42.5, lon: -98.25 } });

  // A tap on the touch reticle's chip opens the point the chip reads, not the spot under the finger.
  mocks.reticleAim = { lat: 41.500003, lon: -97.000004 };
  map.fire('click', { lngLat: { lat: 41.2, lng: -97 } });
  await until(() => expect(mocks.point?.current).toEqual({ build: test.build, point: { lat: 41.5, lon: -97 } }));
  mocks.pointOptions!.publish.open({ lat: 41.5, lon: -97 });
  mocks.reticleAim = null;

  // A tap while the map moves, or just after the pilot's move ends, only stops the map.
  map.fire('movestart', {});
  map.fire('click', { lngLat: { lat: 41, lng: -99 } });
  map.fire('moveend', {});
  map.fire('click', { lngLat: { lat: 41, lng: -99 } });
  expect(mocks.point?.current).toEqual({ build: test.build, point: { lat: 41.5, lon: -97 } });
});

it('opens a click near a launch at the launch and names it, and keeps the clicked point on Alt-click or below z8', async () => {
  const test = await harness();
  const reopen = async (event: object, zoom = 10) => {
    test.app.commands.closePoint();
    await until(() => expect(mocks.point?.current).toBeNull());
    // Back restores the previous map camera. Set the zoom of the next click after that traversal.
    map.zoom = zoom;
    map.fire('click', event);
    await until(() => expect(mocks.point?.current).toBeTruthy());
    const { point } = mocks.point!.current as { point: { lat: number; lon: number } };
    // The real session publishes the open once it starts loading.
    mocks.pointOptions!.publish.open(point);
    return point;
  };
  expect(await reopen({ lngLat: { lat: 42.5, lng: -98.25 } })).toEqual({ lat: 42.5001, lon: -98.2502 });
  expect(test.app.store.view.point.value.location).toBe('Test launch');
  await until(() => expect(test.app.store.view.point.value.detailLocation).toBe('Test launch · 42.500°, -98.250° · 1,950 m MSL'));
  expect(await reopen({ lngLat: { lat: 42.500003, lng: -98.249997 }, originalEvent: { altKey: true } })).toEqual({ lat: 42.5, lon: -98.25 });
  expect(test.app.store.view.point.value.location).toBe('42.500°, -98.250°');
  expect(await reopen({ lngLat: { lat: 42.500016, lng: -98.249994 } }, 7)).toEqual({ lat: 42.50002, lon: -98.24999 });
  expect(test.location.search).toContain('site=42.50002,-98.24999');
});

it('reads a launch\'s altitude from its tile, never the search index, and redraws the Windgram when the tile lands late', async () => {
  const test = await harness(), point = () => test.app.store.view.point.value;
  mocks.windgramRedraws = 0;
  map.zoom = 10;
  map.fire('click', { lngLat: { lat: 42.5, lng: -98.25 } });
  await until(() => expect(mocks.point?.current).toBeTruthy());
  const launch = (mocks.point!.current as { point: { lat: number; lon: number } }).point;
  mocks.pointOptions!.publish.open(launch);
  mocks.pointOptions!.publish.elevation?.(1890, 'model');
  expect(mocks.pointOptions!.getLaunch?.()?.altitude).toBe(1950);
  expect(point().site).toMatchObject({ altitude: 1950 });
  expect(point().detailLocation).toBe('Test launch · 42.500°, -98.250° · 1,950 m MSL');
  expect(mocks.windgramRedraws).toBe(0);
  // Opened from a link before its tile: the grid's ground, then the launch's once the tile is in.
  test.app.commands.closePoint();
  mocks.launchHidden = true;
  mocks.pointOptions!.publish.open(launch);
  mocks.pointOptions!.publish.elevation?.(1890, 'model');
  expect(point()).toMatchObject({ site: null, detailLocation: '42.500°, -98.250° · model 1,890 m MSL' });
  mocks.launchHidden = false;
  mocks.tileLanded!();
  expect(point().site).toMatchObject({ altitude: 1950 });
  expect(point().detailLocation).toBe('Test launch · 42.500°, -98.250° · 1,950 m MSL');
  mocks.tileLanded!();
  expect([mocks.worldLoads, mocks.windgramRedraws]).toEqual([0, 1]);
});

it('shows the grid\'s ground for a launch of unknown altitude without reading the search index', async () => {
  const test = await harness();
  mocks.launchAltitude = undefined;
  map.zoom = 10;
  map.fire('click', { lngLat: { lat: 42.5, lng: -98.25 } });
  await until(() => expect(mocks.point?.current).toBeTruthy());
  mocks.pointOptions!.publish.open((mocks.point!.current as { point: { lat: number; lon: number } }).point);
  mocks.pointOptions!.publish.elevation?.(1890, 'model');
  expect(test.app.store.view.point.value.site?.altitude).toBeUndefined();
  expect(test.app.store.view.point.value.detailLocation).toBe('Test launch · 42.500°, -98.250° · model 1,890 m MSL');
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(mocks.worldLoads).toBe(0);
});

it('opens a searched site once Auto has settled on the new view, links it in the URL and drops the link when the point closes', async () => {
  const test = await harness();
  test.app.commands.closePoint();
  await until(() => expect(mocks.point?.current).toBeNull());
  test.app.commands.openSite({ name: 'Test launch', lat: 42.5001, lon: -98.2502, distanceM: 0, bearing: 0 } as never);
  expect(map.center).toEqual({ lat: 42.5001, lng: -98.2502 });
  expect(map.zoom).toBe(11);
  expect(mocks.point?.current).toBeNull();
  test.requests.at(-1)!.resolve({ build: test.build, frame: test.frames[0] });
  await until(() => expect(mocks.point?.current).toMatchObject({ point: { lat: 42.5001, lon: -98.2502 } }));
  mocks.pointOptions!.publish.open({ lat: 42.5001, lon: -98.2502 });
  expect(test.app.store.view.point.value).toMatchObject({ location: 'Test launch', saved: false, site: { wind: 6, ref: 77 } });
  expect(test.location.search).toContain('site=42.50010,-98.25020');
  // Opening a launch is a history entry, so Back closes it.
  expect(test.writes.at(-1)).toMatchObject({ mode: 'push' });
  const launch = { name: 'Test launch', lat: 42.5001, lon: -98.2502 };
  expect(test.app.commands.findSites('')).toMatchObject([{ title: 'Recent', hits: [launch] }]);
  test.app.commands.toggleSaved();
  expect(test.app.store.view.point.value.saved).toBe(true);
  expect(test.app.commands.findSites('').map(group => group.title)).toEqual(['Favourites']);
  test.app.commands.toggleSaved();
  expect(test.app.store.view.point.value.saved).toBe(false);
  expect(test.app.commands.findSites('', { lat: 0, lon: 0 })).toEqual([]);
  mocks.pointOptions!.publish.close();
  expect(test.app.store.view.point.value.site).toBeNull();
  expect(test.location.search).not.toContain('site=');
  expect(test.writes.at(-1)).toMatchObject({ mode: 'replace' });
});

it('stars any map point, estimates its facing sectors, renames it, searches it, and restores its name on re-star before close', async () => {
  const test = await harness();
  mocks.pointOptions!.publish.open({ lat: 45.81234, lon: 6.25123 });
  expect(test.app.store.view.point.value).toMatchObject({ saved: false, site: null });
  expect(test.location.search).toContain('site=45.81234,6.25123');

  test.app.commands.toggleSaved();
  expect(test.app.store.view.point.value).toMatchObject({ location: '45.812°, 6.251°', saved: true, site: { own: true } });
  expect(test.location.search).toContain('site=45.81234,6.25123');
  // Terrain facing resolves asynchronously and updates the open point's sectors.
  await until(() => expect(test.app.store.view.point.value.site).toMatchObject({ wind: 1 << 6 | 2 << 8 | 1 << 10, windEstimated: true, own: true }));

  test.app.commands.renameSaved('My Secret Ridge');
  expect(test.app.store.view.point.value.location).toBe('My Secret Ridge');
  expect(decodeURIComponent(test.location.search)).not.toContain('Secret');
  expect(test.app.commands.findSites('')).toMatchObject([{ title: 'Favourites', hits: [{ name: 'My Secret Ridge', own: true }] }]);
  expect(test.app.commands.findSites('secret')).toMatchObject([{ hits: [{ name: 'My Secret Ridge', own: true }] }]);

  // Unstarring keeps the card open; starring again before close restores the custom name.
  test.app.commands.toggleSaved();
  expect(test.app.store.view.point.value).toMatchObject({ open: true, saved: false, site: null });
  expect(test.location.search).toContain('site=45.81234,6.25123');
  test.app.commands.toggleSaved();
  expect(test.app.store.view.point.value).toMatchObject({ location: 'My Secret Ridge', saved: true, site: { own: true } });
});

it('reopens both tab-only stars over a readable list and clears the warning after recovery', async () => {
  const key = 'av.places.v1', prior = { lat: 47, lon: 6, name: 'Old' };
  const test = await harness(false, undefined, true, undefined, { stored: { [key]: JSON.stringify([prior]) } });
  const write = localStorage.setItem;
  const blocked = vi.spyOn(localStorage, 'setItem').mockImplementation((k, value) => {
    if (k === key) throw new DOMException('quota', 'QuotaExceededError');
    write(k, value);
  });
  const spots = [{ lat: 45, lon: 6 }, { lat: 46, lon: 7 }];
  for (const point of spots) {
    mocks.pointOptions!.publish.open(point);
    test.app.commands.toggleSaved();
    mocks.pointOptions!.publish.close();
  }
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual([prior]);
  expect(test.app.store.view.notices.value.places).toBe('Places · unsaved');
  for (const point of spots) {
    mocks.pointOptions!.publish.open(point);
    expect(test.app.store.view.point.value.saved).toBe(true);
  }
  blocked.mockRestore();
  test.app.commands.renameSaved('New');
  expect(test.app.store.view.notices.value.places).toBe('');
  expect(JSON.parse(localStorage.getItem(key)!)).toMatchObject([{ ...spots[1], name: 'New' }, spots[0], prior]);
});

it('tries terrain facing again after a sample comes back empty', async () => {
  let calls = 0;
  const test = await harness();
  mocks.estimateFacing = () => Promise.resolve(calls++ === 0 ? null : 42);
  mocks.pointOptions!.publish.open({ lat: 45.81234, lon: 6.25123 });
  test.app.commands.toggleSaved();
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(test.app.store.view.point.value.site?.wind).toBeUndefined();
  test.app.commands.renameSaved('Ridge');
  await until(() => expect(test.app.store.view.point.value.site).toMatchObject({ wind: 42, windEstimated: true, own: true }));
  expect(calls).toBe(2);
});

it('replaces a starred placeholder with the launch once the catalog knows it', async () => {
  const test = await harness();
  mocks.launchHidden = true;
  mocks.estimateFacing = () => new Promise(() => {});
  mocks.pointOptions!.publish.open({ lat: 42.5001, lon: -98.2502 });
  test.app.commands.toggleSaved();
  expect(test.app.store.view.point.value).toMatchObject({ saved: true, site: { own: true } });
  expect(mocks.siteWanted).toEqual({ name: '42.500°, -98.250°', lat: 42.5001, lon: -98.2502, own: true });
  mocks.launchHidden = false;
  mocks.tileLanded!();
  await until(() => expect(test.app.store.view.point.value).toMatchObject({ location: 'Test launch', saved: true, site: { wind: 6, ref: 77 } }));
  expect(test.app.store.view.point.value.site).not.toHaveProperty('own');
  expect(mocks.worldLoads).toBe(0);
});

it('asks for the tile of a stored own place at start, not the search index', async () => {
  const place = { lat: 45, lon: 6, name: 'Landing field', own: true };
  await harness(false, undefined, true, undefined, { stored: { 'av.places.v1': JSON.stringify([place]) } });
  expect(mocks.siteWanted).toMatchObject({ lat: 45, lon: 6 });
  expect(mocks.worldLoads).toBe(0);
});

it('keeps a coordinate title when the catalog launch has no name', async () => {
  const test = await harness();
  mocks.unnamedLaunch = true;
  mocks.estimateFacing = () => new Promise(() => {});
  mocks.pointOptions!.publish.open({ lat: 42.5001, lon: -98.2502 });
  test.app.commands.toggleSaved();
  expect(test.app.store.view.point.value).toMatchObject({ location: '42.500°, -98.250°', saved: true, site: { own: true } });
});

it('retries terrain facing when a label arrives while the empty sample is in flight', async () => {
  let calls = 0;
  let finish: (wind: number | null) => void = () => {};
  const test = await harness();
  mocks.estimateFacing = () => {
    calls += 1;
    return calls === 1 ? new Promise(resolve => { finish = resolve; }) : Promise.resolve(42);
  };
  mocks.pointOptions!.publish.open({ lat: 45.81234, lon: 6.25123 });
  test.app.commands.toggleSaved();
  await new Promise(resolve => setTimeout(resolve, 0));
  test.app.commands.renameSaved('Ridge');
  finish(null);
  await until(() => expect(test.app.store.view.point.value.site).toMatchObject({ wind: 42, windEstimated: true, own: true }));
  expect(calls).toBe(2);
});

it('applies facing sectors that finish while the point is unstarred', async () => {
  let finish: (wind: number) => void = () => {};
  let started: () => void = () => {};
  const reading = new Promise<void>(resolve => { started = resolve; });
  const test = await harness();
  mocks.estimateFacing = () => { started(); return new Promise(resolve => { finish = resolve; }); };
  mocks.pointOptions!.publish.open({ lat: 45.81234, lon: 6.25123 });
  test.app.commands.toggleSaved();
  await reading;
  test.app.commands.toggleSaved();
  finish(42);
  // The dynamic import settles on a timer, after the unstar.
  await new Promise(resolve => setTimeout(resolve, 0));
  test.app.commands.toggleSaved();
  expect(test.app.store.view.point.value.site).toMatchObject({ wind: 42, windEstimated: true, own: true });
});

it('opens a linked site on the first build, even when the map moved while Auto was resolving', async () => {
  const test = await harness(false, '?model=auto&lat=42.5&lon=-98.25&z=11&site=42.50010,-98.25020', false);
  expect(mocks.siteWanted).toEqual({ lat: 42.5001, lon: -98.2502 });
  map.fire('movestart', {});
  map.fire('moveend', {});
  expect(test.requests[0]!.signal.aborted).toBe(true);
  test.requests.at(-1)!.resolve({ build: test.build, frame: test.frames[0] });
  await until(() => expect(mocks.point?.current).toMatchObject({ point: { lat: 42.5001, lon: -98.2502 } }));
});

async function failSharedSite(interrupt?: (app: ReturnType<typeof createPreviewApp>) => void) {
  const test = await harness(false, '?model=auto&site=42.50010,-98.25020', false);
  const attempt = vi.fn(() => { interrupt?.(test.app); throw new Error('chunk unavailable'); });
  mocks.beforePointSession = attempt;
  mocks.publishPointOpen = true;
  test.requests[0]!.resolve({ build: test.build, frame: test.frames[0] });
  await until(() => expect(attempt).toHaveBeenCalledOnce());
  mocks.beforePointSession = null;
  return test;
}

it('keeps a failed site link through a URL rewrite and retries it on reconnect', async () => {
  const { app, location } = await failSharedSite();
  expect(app.store.view.point.value).toMatchObject({ open: true, busy: false, failed: true });
  app.commands.selectFrame(1, 'replace');
  expect(new URLSearchParams(location.search).get('site')).toBe('42.50010,-98.25020');
  window.dispatchEvent(new Event('online'));
  await until(() => expect(mocks.point?.current).toMatchObject({ point: { lat: 42.5001, lon: -98.2502 } }));
  expect(app.store.view.point.value.failed).toBe(false);
});

it.each(['Escape', 'Back'])('dismisses the reserved site on %s during a failed import', async action => {
  const { app, location, requests, build, frames } = await failSharedSite(() => {
    if (action === 'Escape') document.dispatchEvent(Object.assign(new Event('keydown', { cancelable: true }), { key: 'Escape' }));
    else {
      window.location.search = '?model=auto';
      window.dispatchEvent(new Event('popstate'));
    }
  });
  if (action === 'Back') requests.at(-1)!.resolve({ build, frame: frames[0] });
  window.dispatchEvent(new Event('online'));
  await new Promise(resolve => setTimeout(resolve, 0));
  expect(app.store.view.point.value).toMatchObject({ open: false, busy: false });
  expect(mocks.point?.current).toBeNull();
  expect(location.search).not.toContain('site=');
});

it('opens the site picked while the linked site import fails', async () => {
  const { app, requests, build, frames } = await failSharedSite(app => app.commands.openSite({ name: 'Other', lat: 45, lon: 7 }));
  requests.at(-1)!.resolve({ build, frame: frames[0] });
  await until(() => expect(mocks.point?.current).toMatchObject({ point: { lat: 45, lon: 7 } }));
  expect(app.store.view.point.value.failed).toBe(false);
});

it('keeps a failing site available for retry when a map tap only collapses the Windgram', async () => {
  const { app, location } = await failSharedSite(app => {
    app.commands.pointAction('windgram');
    map.fire('click', { lngLat: { lat: 45, lng: 7 } });
  });
  expect(app.store.view.point.value).toMatchObject({ open: true, expanded: false, busy: false, failed: true });
  expect(new URLSearchParams(location.search).get('site')).toBe('42.50010,-98.25020');
  window.dispatchEvent(new Event('online'));
  await until(() => expect(mocks.point?.current).toMatchObject({ point: { lat: 42.5001, lon: -98.2502 } }));
});

it('drops the reservation when a map tap shares the failed import', async () => {
  const { app, location } = await failSharedSite(() => map.fire('click', { lngLat: { lat: 45, lng: 7 } }));
  expect(app.store.view.point.value).toMatchObject({ open: false, busy: false });
  expect(location.search).not.toContain('site=');
});

it('follows the flying site of a history entry: closes the one shown and opens the entry\'s', async () => {
  const test = await harness();
  test.app.commands.closePoint();
  await until(() => expect(mocks.point?.current).toBeNull());
  test.location.search = '?model=auto&lat=42.5&lon=-98.25&z=11&site=42.50010,-98.25020';
  window.dispatchEvent(new Event('popstate'));
  await until(() => expect(test.requests.length).toBeGreaterThan(1));
  test.requests.at(-1)!.resolve({ build: test.build, frame: test.frames[0] });
  await until(() => expect(mocks.point?.current).toMatchObject({ point: { lat: 42.5001, lon: -98.2502 } }));
  mocks.pointOptions!.publish.open({ lat: 42.5001, lon: -98.2502 });
  test.location.search = '?model=auto&lat=40&lon=-100&z=6';
  window.dispatchEvent(new Event('popstate'));
  await until(() => expect(mocks.point?.current).toBeNull());
});

it('keeps sky on the hour the Field shows, including a reveal inside select, and follows the selection with lift hidden', async () => {
  const test = await harness();
  const layer = 'usable-lift-agl' as const, [f0, f1] = [test.frames[0]!, test.frames[1]!];
  const shown = (frame: string) => mocks.liftState!({ ...emptyOverlay, requested: { build: test.build, layer, frame }, displayed: { build: test.build, layer, frame } });
  shown(f0.id);
  mocks.skySelect.mockClear(); mocks.skyPrepare.mockClear();

  // Cold frame: the Field keeps f0 on screen, so sky stays on f0 and only warms f1.
  test.app.commands.selectFrame(1, 'push');
  expect(mocks.skySelect).toHaveBeenLastCalledWith(test.build, f0.id);
  expect(mocks.skySelect).not.toHaveBeenCalledWith(test.build, f1.id);
  expect(mocks.skyPrepare).toHaveBeenCalledWith(test.build, f1.id);
  shown(f1.id);
  expect(mocks.skySelect).toHaveBeenLastCalledWith(test.build, f1.id);

  // Warm frame: the Field reveals synchronously inside select, before its displayed state commits.
  mocks.liftSelect.mockImplementation((_build, _layer, frame) => mocks.liftOptions!.beforeReveal!({ build: test.build, layer, frame }));
  test.app.commands.selectFrame(0, 'push');
  expect(mocks.skySelect).toHaveBeenLastCalledWith(test.build, f0.id);
  shown(f0.id);
  expect(mocks.skySelect).toHaveBeenLastCalledWith(test.build, f0.id);

  // Lift hidden: the selection leads, so sky and ready wind show it at once, and the Field is not asked for it.
  mocks.liftSelect.mockReset();
  test.app.commands.toggleWeatherLayer('lift');
  test.app.commands.selectFrame(1, 'push');
  expect(mocks.skySelect).toHaveBeenLastCalledWith(test.build, f1.id);
  expect(mocks.windShow).toHaveBeenLastCalledWith({ build: test.build, frame: f1.id });
  expect(mocks.liftSelect).not.toHaveBeenCalled();
  expect(test.app.store.view.notices.value.error).toBe('');
  expect(overlayStatus(test.app.store.view)).toBe('Field hidden');

  // Shown again before f1 loads, the Field still draws f0: every layer follows it, then the Field asks for f1.
  for (const show of [() => test.app.commands.toggleWeatherLayer('lift'), () => test.app.commands.selectLayer('lift')]) {
    if (test.app.store.view.intent.value.liftVisible) test.app.commands.toggleWeatherLayer('lift');
    mocks.windShow.mockClear();
    show();
    expect(mocks.liftSelect).toHaveBeenLastCalledWith(test.build, layer, f1.id);
    expect(mocks.windShow).toHaveBeenLastCalledWith(expect.objectContaining({ build: test.build, frame: f0.id }));
    expect(mocks.skySelect).toHaveBeenLastCalledWith(test.build, f0.id);
  }
});

it('draws lift layers of map-data builds on the lift map and keeps rain separate', async () => {
  const test = await harness(true);
  const selected = () => mocks.liftSelect.mock.calls.at(-1)?.[1];
  expect(selected()).toMatch(/^usable-lift-/);
  test.app.commands.selectLayer('precip-rate');
  // Rain is a numeric field on every published build: the sky draws it, not image tiles.
  expect(mocks.liftSelect).not.toHaveBeenCalledWith(test.build, 'precip-rate', expect.anything());
  mocks.liftSelect.mockClear();
  test.app.commands.selectLayer('lift');
  expect(mocks.liftSelect).toHaveBeenCalledTimes(1);
  mocks.liftUpdate.mockClear();
  test.app.commands.setTheme('slate');
  test.app.commands.setOpacity(0.4);
  expect(mocks.liftUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ theme: 'slate', opacity: 0.4 }));
  // Each theme keeps its own opacity: Classic opens Lift at its 50% default, and Slate keeps the choice.
  test.app.commands.setTheme('classic');
  expect(mocks.liftUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ theme: 'classic', opacity: 0.5 }));
  test.app.commands.setTheme('slate');
  expect(mocks.liftUpdate).toHaveBeenLastCalledWith(expect.objectContaining({ theme: 'slate', opacity: 0.4 }));
});

it('draws Lift of a build with no raster artifacts from map-data, at either reference,', async () => {
  const test = await harness(false, '?model=auto&wind=0&lat=40&lon=-100&z=6', false);
  const free = rasterFreeBuild({ mapFrameCount: 2, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
  expect(free.templates).toEqual({});
  test.requests[0]!.resolve({ build: free, frame: free.manifest.frames[0] });
  await until(() => expect(test.app.store.view.forecast.value.build).toBe(free));
  expect(test.app.store.view.forecast.value.layers.map(option => option.id)).toContain('lift');
  expect(mocks.liftSelect).toHaveBeenLastCalledWith(free, 'usable-lift-agl', free.manifest.frames[0]!.id);
  test.app.commands.selectReference('msl');
  expect(mocks.liftSelect).toHaveBeenLastCalledWith(free, 'usable-lift-msl', free.manifest.frames[0]!.id);
});

it('stops offering Lift of a build with no raster artifacts once its lift map-data proves unreadable, and only then', async () => {
  const test = await harness(false, '?model=auto&wind=0&lat=40&lon=-100&z=6', false);
  expect(mocks.resolveAutoBuild.mock.calls.at(-1)?.[1]).toMatchObject({ mapDataLift: true });
  const free = rasterFreeBuild({ buildId: '20261030T000000Z-00000000-0000-4000-8000-0000000000ad', mapFrameCount: 2, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
  test.requests[0]!.resolve({ build: free, frame: free.manifest.frames[0] });
  await until(() => expect(test.app.store.view.forecast.value.build).toBe(free));
  const offered = () => test.app.store.view.forecast.value.layers.map(option => option.id);
  expect(offered()).toContain('lift');
  const [lift, field] = mocks.liftKinds.map(kind => (kind.source as { options: { onUnsupported?: (buildId: string) => void } }).options);
  // The Field source failing leaves Lift; the lift source failing removes it.
  field!.onUnsupported!(free.manifest.buildId);
  await Promise.resolve();
  expect(offered()).toContain('lift');
  lift!.onUnsupported!(free.manifest.buildId);
  await until(() => expect(offered()).not.toContain('lift'));
});

it('asks Auto for the chosen Field, picked or linked', async () => {
  const fieldOf = (call = mocks.resolveAutoBuild.mock.calls.at(-1)) => (call?.[1] as { field?: string | null }).field;
  const test = await harness();
  test.app.commands.setTerrainWave(false);
  const calls = mocks.resolveAutoBuild.mock.calls.length;
  test.app.commands.selectLayer('bl-convergence');
  await until(() => expect(mocks.resolveAutoBuild.mock.calls.length).toBeGreaterThan(calls));
  expect(fieldOf()).toBe('bl-convergence');
  started?.dispose();
  await harness(false, '?model=auto&wind=0&lat=40&lon=-100&z=6&layer=bl-convergence', false);
  expect(fieldOf(mocks.resolveAutoBuild.mock.calls[0])).toBe('bl-convergence');
});

it('keeps a Field the model in view lacks chosen: Lift draws, the link and the overlays follow the choice', async () => {
  const test = await harness(true);
  const intent = () => test.app.store.view.intent.value;
  const lift = mocks.liftSelect.mock.calls.at(-1)?.[1];
  test.app.commands.selectLayer('star-rating');
  expect(intent()).toMatchObject({ customLayer: null, requestedLayer: 'star-rating' });
  expect(mocks.liftSelect.mock.calls.at(-1)?.[1]).toBe(lift);
  expect(test.location.search).toContain('layer=star-rating');
  // Stars' own overlays apply (clouds and rain off) while Lift draws in its place.
  expect(intent()).toMatchObject({ cloudsVisible: false, rainVisible: false });
  // AGL / MSL sets the Lift that draws here and keeps Stars chosen; the link leaves Lift's opacity off Stars.
  test.app.commands.setOpacity(0.3);
  test.app.commands.selectReference('msl');
  expect(intent()).toMatchObject({ reference: 'msl', customLayer: null, requestedLayer: 'star-rating' });
  expect(test.location.search).not.toContain('opacity=');
  test.app.commands.selectLayer('lift');
  expect(intent()).toMatchObject({ customLayer: null, requestedLayer: null, cloudsVisible: true });
});

it('chooses CAPE from Layers with its own overlays, leaves it by V or a dock Field, and never reopens on it', async () => {
  const test = await harness(true);
  const intent = () => test.app.store.view.intent.value, stored = () => JSON.parse(window.localStorage.getItem('av.fields.v1') ?? '{}');
  test.app.commands.selectLayer('star-rating');
  test.app.commands.selectLayer('cape-jkg');
  expect(intent()).toMatchObject({ requestedLayer: 'cape-jkg', cloudsVisible: false, rainVisible: true });
  expect(test.location.search).toContain('layer=cape-jkg');
  // A cold open returns to the last saved startup Field.
  expect(stored().last).toBe('star-rating');
  test.app.commands.toggleWeatherLayer('rain');
  expect(stored()).toMatchObject({ last: 'star-rating', sets: { 'cape-jkg': { rain: false } } });
  test.app.commands.selectPreviousField();
  expect(intent().requestedLayer).toBe('star-rating');
  test.app.commands.selectPreviousField();
  expect(intent()).toMatchObject({ requestedLayer: 'cape-jkg', rainVisible: false });
  test.app.commands.selectLayer('lift');
  expect(stored().last).toBe('lift');
});

it('stores the Launches switch in the browser, out of the link, and opens with it', async () => {
  const test = await harness();
  const stored = () => JSON.parse(window.localStorage.getItem('av.fields.v1') ?? '{}').more;
  expect(test.app.store.view.intent.value.sitesVisible).toBe(true);
  test.app.commands.setLaunches(false);
  expect(test.app.store.view.intent.value.sitesVisible).toBe(false);
  expect(stored().launches).toBe(false);
  expect(test.location.search).not.toMatch(/launch|sites/);
  const reopened = await harness(false, undefined, true, undefined, { stored: { 'av.fields.v1': JSON.stringify({ more: { launches: false } }) } });
  expect(reopened.app.store.view.intent.value.sitesVisible).toBe(false);
});

it('keeps the Layers switches for every Field, through Back, and draws Convergence as Terrain and wave says', async () => {
  const test = await harness(true, '?model=auto&wind=0&clouds=1&rain=1&isobars=0&convlines=1&ascent=1&lat=40&lon=-100&z=6');
  const intent = () => test.app.store.view.intent.value, more = () => JSON.parse(window.localStorage.getItem('av.fields.v1') ?? '{}').more;
  const switches = () => [intent().isobarsVisible, intent().convergenceLinesVisible, intent().ascentOnly, intent().terrainWave];
  expect(switches()).toEqual([false, true, true, true]);
  test.app.commands.selectLayer('bl-convergence');
  expect(intent().requestedLayer).toBe('bl-w');
  test.app.commands.toggleWeatherLayer('isobars');
  test.app.commands.setAscentOnly(false);
  const pushes = test.writes.filter(write => write.mode === 'push').length;
  test.app.commands.setTerrainWave(false);
  expect(intent().requestedLayer).toBe('bl-convergence');
  // The switch adds no Back step.
  expect(test.writes.filter(write => write.mode === 'push').length).toBe(pushes);
  for (const field of ['lift', 'thermal-velocity', 'star-rating', 'bl-convergence'] as const) {
    test.app.commands.selectLayer(field);
    expect(switches(), field).toEqual([true, true, false, false]);
  }
  expect(intent().requestedLayer).toBe('bl-convergence');
  expect(more()).toEqual({ isobars: true, convergenceLines: true, terrainWave: false, ascentOnly: false, ridgeHatches: false, airspace: false, launches: true, satellite: false });
  // Back to an entry drawn with terrain and wave brings back its Field, drawn as the switch says now.
  test.location.search = test.location.search.replace(/layer=[^&]+/, 'layer=bl-w').replace('isobars=1', 'isobars=0');
  window.dispatchEvent(new Event('popstate'));
  await until(() => expect(intent().requestedLayer).toBe('bl-convergence'));
  expect(switches()).toEqual([true, true, false, false]);
  // Once Auto settles, the entry says what the view shows.
  test.requests.at(-1)!.resolve({ build: test.build, frame: test.frames[0] });
  await until(() => expect(test.location.search).toMatch(/layer=bl-convergence.*isobars=1/));
  // Switched off Convergence, Terrain and wave waits for it.
  test.app.commands.selectLayer('lift');
  test.app.commands.setTerrainWave(true);
  expect(intent().requestedLayer).toBeNull();
  test.app.commands.selectLayer('bl-convergence');
  expect(intent().requestedLayer).toBe('bl-w');
});

it('leaves a Back entry as it was when a drag takes over before Auto settles', async () => {
  const test = await harness(true);
  test.location.search = '?model=auto&lat=42.5&lon=-98.25&z=11&layer=thermal-velocity';
  window.dispatchEvent(new Event('popstate'));
  await until(() => expect(test.requests.length).toBeGreaterThan(1));
  map.fire('movestart', {});
  test.requests.at(-1)!.resolve({ build: test.build, frame: test.frames[0] });
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(test.writes.filter(write => write.mode === 'replace')).toEqual([]);
});


it.each(['linked hour', 'day selection', 'selected-hour badge'])('keeps a %s when a launch opens', async source => {
  const at = new Date(Date.now() + 86_400_000); at.setUTCHours(20, 0, 0, 0);
  const requested = at.toISOString(), sameHourEarlier = new Date(at.getTime() - 86_400_000).toISOString(), arrival = new Date(at.getTime() - 3_600_000).toISOString();
  const test = await harness(false, `?model=auto&wind=0&lat=40&lon=-100&z=6${source === 'linked hour' ? `&t=${requested}` : ''}`, false);
  const frames = [sameHourEarlier, arrival, requested].map((validTime, index) => ({ id: `f${index}`, validTime, intervalStart: validTime, intervalEnd: validTime }));
  test.build.manifest.frames = frames;
  test.build.manifest.mapFrameCount = frames.length;
  const initial = source === 'day selection' ? frames[0]! : frames[2]!;
  test.requests[0]!.resolve({ build: test.build, frame: initial });
  await until(() => expect(test.app.store.view.forecast.value.selectedFrame).toBe(initial.id));
  if (source === 'day selection') test.app.commands.selectFrame(2, 'push');
  if (source === 'selected-hour badge') test.app.commands.selectFrameId(frames[2]!.id, 'push');
  test.app.commands.openSite({ name: 'Test launch', lat: 42.5001, lon: -98.2502, distanceM: 0, bearing: 0 } as never);
  test.requests.at(-1)!.resolve({ build: test.build, frame: frames[2] });
  await until(() => expect(mocks.point?.current).toBeTruthy());
  expect(test.app.store.view.forecast.value.selectedFrame).toBe(frames[2]!.id);
  expect(test.app.store.view.intent.value.requestedTime).toBe(requested);
});

it.each(['map', 'route'])('records the launch picked from the %s while a restored point loads its lazy session', async source => {
  let openRoutePoint: ((at: { lat: number; lon: number }) => void) | null = null;
  const options: Parameters<typeof createPreviewApp>[0] = source === 'route' ? { routePlanner: async () => ({
    createRouteSession(_ctx, _ops, deps) {
      openRoutePoint = deps.openPoint;
      return { toggle: () => deps.opened(true), fromPoint() {}, forget() { return true; }, escape: () => false, key: () => false, encoded: () => '????', briefing: () => ({}), suspend() { deps.opened(false); return undefined; }, restore: encoded => deps.opened(encoded !== null) };
    }
  }) } : undefined;
  const test = await harness(false, '?model=auto&wind=0&lat=40&lon=-100&z=6', false, options);
  test.requests[0]!.resolve({ build: test.build, frame: test.frames[0] });
  await until(() => expect(test.app.store.view.forecast.value.build).toBe(test.build));
  if (source === 'route') {
    test.app.commands.toggleRoute();
    await until(() => expect(openRoutePoint).not.toBeNull());
  }
  map.zoom = 10;
  test.writes.length = 0;
  test.location.search = `?model=auto&t=${test.frames[0]!.validTime}&site=40,-100${source === 'route' ? '&route=????' : ''}`;
  mocks.publishPointOpen = true;
  mocks.beforePointSession = () => source === 'route' ? openRoutePoint!({ lat: 42.5001, lon: -98.2502 }) : map.fire('click', { lngLat: { lat: 42.5, lng: -98.25 } });
  window.dispatchEvent(new Event('popstate'));
  test.requests.at(-1)!.resolve({ build: test.build, frame: test.frames[0] });
  await until(() => expect(mocks.point?.current).toMatchObject({ point: { lat: 42.5001, lon: -98.2502 } }));
  await until(() => expect(test.location.search).toContain('site=42.50010,-98.25020'));
  expect(test.writes.at(-1)?.mode).toBe('push');
});

it('counts a GPU shader failure as a device fallback and colours Lift on the CPU instead', async () => {
  const test = await harness(false, '?model=auto&wind=0&lat=40&lon=-100&z=6', false);
  test.requests[0]!.resolve({ build: test.build, frame: test.frames[0] });
  await until(() => expect(test.app.store.view.forecast.value.build).toBe(test.build));
  const fetch = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);
  const host = await mocks.liftOptions!.cpuHost!();
  expect(host.show).toBeTypeOf('function');
  expect(fetch).toHaveBeenCalledOnce();
  expect(String((fetch.mock.calls[0] as unknown[])[0])).toMatch(/\/v1\/events\/lift-fallback\?.*scope=device/);
});

it('shows the device notice when neither GPU nor CPU can draw', async () => {
  const notice = "Map can't draw on this device";
  const test = await harness(false, '?model=auto&wind=0&lat=40&lon=-100&z=6', false);
  const build = rasterFreeBuild({ buildId: '20261030T000000Z-00000000-0000-4000-8000-0000000000ae', mapFrameCount: 2, createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
  test.requests[0]!.resolve({ build, frame: build.manifest.frames[0] });
  await until(() => expect(test.app.store.view.forecast.value.build).toBe(build));
  const layer = mocks.liftSelect.mock.calls.at(-1)?.[1] as string;
  const fetch = vi.fn(async () => new Response(null, { status: 204 }));
  vi.stubGlobal('fetch', fetch);
  // As the lift map reports it: no host can draw, so no build can.
  mocks.liftDevice = mocks.liftUnavailable = true;
  mocks.liftState!({ ...emptyOverlay, requested: { build, layer: layer as never, frame: build.manifest.frames[0]!.id }, replacementFailed: true });
  await until(() => expect(test.app.store.view.notices.value.error).toBe(notice));
  expect(fetch.mock.calls.map(call => String((call as unknown[])[0]))).toEqual([expect.stringMatching(/\/v1\/events\/lift-fallback\?.*scope=cpu/)]);
});

it('tracks zoom boundaries on zoomend', async () => {
  const test = await harness();
  expect(test.app.store.view.forecast.value).toMatchObject({ atMinZoom: false, atMaxZoom: false });

  map.zoom = MAP_MAX_ZOOM - 0.00005;
  map.fire('zoomend');
  expect(test.app.store.view.forecast.value).toMatchObject({ atMinZoom: false, atMaxZoom: true });

  map.zoom = 0.00005;
  map.fire('zoomend');
  expect(test.app.store.view.forecast.value).toMatchObject({ atMinZoom: true, atMaxZoom: false });

  map.zoom = MAP_MAX_ZOOM - 0.1;
  map.fire('zoomend');
  expect(test.app.store.view.forecast.value).toMatchObject({ atMinZoom: false, atMaxZoom: false });

  map.zoom = 0.1;
  map.fire('zoomend');
  expect(test.app.store.view.forecast.value).toMatchObject({ atMinZoom: false, atMaxZoom: false });
});

// pack-wiring.test owns the startup wait, its fallback, teardown and the no-pack budget; the app owns when its map is ready.
it.each(['wind-only (field=0)', 'coarse-only field'])('triggers startup pack auto-sync and install offer on %s display, without av:presented', async display => {
  vi.useFakeTimers();
  try {
    const wind = display.startsWith('wind'), stored = { installHost: true, packsSupported: true, stored: { 'av.packs': '1', 'av.packs.network': 'any' } };
    const test = await harness(wind, wind ? '?model=auto&field=0&wind=1&lat=40&lon=-100&z=6' : '?model=auto&wind=0&lat=40&lon=-100&z=6', false, undefined, stored);
    expect(mocks.startInstallOffer).not.toHaveBeenCalled();
    expect(mocks.packSessionCreated).not.toHaveBeenCalled();

    if (wind) { mocks.windPublish!.displayed(true); mocks.windPublish!.pointWind(); }
    else {
      const sel = { build: test.build, layer: 'usable-lift-agl' as const, frame: test.frames[0]!.id };
      mocks.liftState!({ ...emptyOverlay, requested: sel, displayed: sel, quality: 'overview' });
    }
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.startInstallOffer).toHaveBeenCalledTimes(1);
    expect(mocks.packSessionCreated).toHaveBeenCalledTimes(1);
    expect(mocks.packSync).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(4_000);
    expect(mocks.packSync).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it('falls back after PRESENTED_WAIT_MS when the startup forecast fails', async () => {
  vi.useFakeTimers();
  try {
    const test = await harness(false, '?model=auto&wind=0&lat=40&lon=-100&z=6', false, undefined, { installHost: true, packsSupported: true, stored: { 'av.packs': '1', 'av.packs.network': 'any' } });
    test.requests[0]!.reject(new Error('offline'));
    await vi.advanceTimersByTimeAsync(PRESENTED_WAIT_MS - 1);
    expect(mocks.packSessionCreated).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.startInstallOffer).toHaveBeenCalledTimes(1);
    expect(mocks.packSessionCreated).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it('triggers startup pack auto-sync and install offer on a route deep link', async () => {
  vi.useFakeTimers();
  try {
    const restored = vi.fn();
    await harness(true, '?model=auto&field=0&wind=1&route=????', false, {
      routePlanner: async () => ({
        createRouteSession: () => ({ toggle() {}, fromPoint() {}, forget() { return true; }, escape: () => false, key: () => false, encoded: () => '????', briefing: () => ({}), suspend: () => undefined, restore: restored })
      })
    }, { installHost: true, packsSupported: true, stored: { 'av.route.offline': '????', 'av.packs.network': 'any' } });
    await vi.advanceTimersByTimeAsync(0);
    expect(restored).toHaveBeenCalledWith('????', true, expect.objectContaining({ route: '????' }));
    expect(mocks.startInstallOffer).not.toHaveBeenCalled();
    expect(mocks.packSync).not.toHaveBeenCalled();

    mocks.windPublish!.displayed(true);
    mocks.windPublish!.pointWind();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.startInstallOffer).toHaveBeenCalledTimes(1);
    expect(mocks.packSync).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(4_000);
    expect(mocks.packSync).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it('limits sky to nearby hours and keeps the full wind tile plan off Wi-Fi', async () => {
  const { build, frames } = await harness(true, '?model=auto&wind=1&lat=40&lon=-100&z=6');
  build.manifest.mapFrameCount = frames.length;
  const ids = frames.map(frame => frame.id);
  timelineOptions.preview?.prefer?.([0, 6]);
  expect(mocks.windPrefer).toHaveBeenLastCalledWith(expect.arrayContaining([ids[5]]), 4);
  expect(skyPrefer).toHaveBeenLastCalledWith([ids[0], ids[1], ids[2], ids[6]]);

  vi.stubGlobal('navigator', { connection: { type: 'wifi' } });
  timelineOptions.preview?.prefer?.([0, 6]);
  expect(skyPrefer).toHaveBeenLastCalledWith(expect.arrayContaining(ids));

  vi.stubGlobal('navigator', { connection: { saveData: true } });
  timelineOptions.preview?.prefer?.([0, 6]);
  expect(mocks.windPrefer).toHaveBeenLastCalledWith(expect.any(Array), 2);
});

it('starts the terrain fallback timer only once the first forecast is requested', async () => {
  vi.useFakeTimers();
  try {
    const test = await harness(false, '?model=auto&wind=0&lat=40&lon=-100&z=6', false);
    map.getLayer = () => ({});
    // Discovery taking longer than 3 s (e.g. Slow 4G) must not start terrain tiles ahead of forecast chunks.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(map.setLayoutProperty).not.toHaveBeenCalled();

    test.requests[0]!.resolve({ build: test.build, frame: test.frames[0] });
    await vi.advanceTimersByTimeAsync(0);
    expect(map.setLayoutProperty).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(2_999);
    expect(map.setLayoutProperty).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    expect(map.setLayoutProperty).toHaveBeenCalledWith('terrain-relief', 'visibility', 'visible');
  } finally { vi.useRealTimers(); }
});

it('reveals terrain immediately when the first forecast paints or when startup forecast fails', async () => {
  vi.useFakeTimers();
  try {
    const fast = await harness(false, '?model=auto&wind=0&lat=40&lon=-100&z=6', false);
    map.getLayer = () => ({});
    fast.requests[0]!.resolve({ build: fast.build, frame: fast.frames[0] });
    await vi.advanceTimersByTimeAsync(0);
    const sel = { build: fast.build, layer: 'usable-lift-agl' as const, frame: fast.frames[0]!.id };
    mocks.liftState!({ ...emptyOverlay, requested: sel, displayed: sel, quality: 'overview' });
    expect(map.setLayoutProperty).toHaveBeenCalledWith('terrain-relief', 'visibility', 'visible');
    const calls = (map.setLayoutProperty as ReturnType<typeof vi.fn>).mock.calls.length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(map.setLayoutProperty).toHaveBeenCalledTimes(calls);

    const failed = await harness(false, '?model=auto&wind=0&lat=40&lon=-100&z=6', false);
    map.getLayer = () => ({});
    failed.requests[0]!.reject(new Error('offline'));
    await vi.advanceTimersByTimeAsync(0);
    expect(map.setLayoutProperty).toHaveBeenCalledWith('terrain-relief', 'visibility', 'visible');
  } finally { vi.useRealTimers(); }
});

it('reveals terrain when a build expires before style.load or discovery stalls past PRESENTED_WAIT_MS', async () => {
  vi.useFakeTimers();
  try {
    const expired = await harness(false, '?model=auto&wind=0&lat=40&lon=-100&z=6', false, undefined, { deferStyleLoad: true });
    expired.requests[0]!.resolve({ build: expired.build, frame: expired.frames[0] });
    await vi.advanceTimersByTimeAsync(0);
    expect(map.setLayoutProperty).not.toHaveBeenCalled();

    // Build expires before style.load so ensureLive() returns false inside updateOverlay().
    vi.setSystemTime(expired.build.expiresAtMs + 1);
    map.getLayer = (id: string) => id === 'terrain-relief' ? {} : undefined;
    map.fire('style.load');
    expect(map.setLayoutProperty).toHaveBeenCalledWith('terrain-relief', 'visibility', 'visible');

    const stalled = await harness(false, '?model=auto&wind=0&lat=40&lon=-100&z=6', false);
    map.getLayer = () => ({});
    await vi.advanceTimersByTimeAsync(PRESENTED_WAIT_MS - 1);
    expect(map.setLayoutProperty).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(map.setLayoutProperty).toHaveBeenCalledWith('terrain-relief', 'visibility', 'visible');
    stalled.app.dispose();
  } finally { vi.useRealTimers(); }
});

it('retries a stalled hour with 10 s and 30 s backoff while on screen, then stops to avoid request storms', async () => {
  const { createServices } = await import('./services');
  vi.useFakeTimers();
  try {
    const services = createServices();
    const clearFailures = vi.spyOn(services.mapCache, 'clearFailures');
    const clearFailuresFor = vi.spyOn(services.mapCache, 'clearFailuresFor');
    const test = await harness(true, '?model=auto&wind=0&lat=40&lon=-100&z=6', false, { services });
    test.requests[0]!.resolve({ build: test.build, frame: test.frames[0] });
    await vi.advanceTimersByTimeAsync(0);
    const sel = { build: test.build, layer: 'usable-lift-agl' as const, frame: test.frames[0]!.id };

    // Initial transient failure arms a 10 s backoff retry.
    mocks.liftRetryable = true;
    mocks.liftState!({ ...emptyOverlay, requested: sel, replacementFailed: true });
    await vi.advanceTimersByTimeAsync(9_999);
    expect(mocks.liftRetry).not.toHaveBeenCalled();

    // First retry fires at 10 s and clears only the failed build/frame's mapCache cooldowns.
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.liftRetry).toHaveBeenCalledTimes(1);
    expect(mocks.skyRetry).toHaveBeenCalledTimes(1);
    expect(clearFailuresFor).toHaveBeenCalledTimes(1);
    expect(clearFailuresFor).toHaveBeenCalledWith(test.build.manifest.buildId, sel.frame);
    expect(clearFailures).not.toHaveBeenCalled();

    // Retry starts (replacementFailed clears), then fails again -> arms 30 s backoff.
    mocks.liftRetryable = false;
    mocks.liftState!({ ...emptyOverlay, requested: sel, viewLoading: true, replacementFailed: false });
    mocks.liftRetryable = true;
    mocks.liftState!({ ...emptyOverlay, requested: sel, replacementFailed: true });
    await vi.advanceTimersByTimeAsync(29_999);
    expect(mocks.liftRetry).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(mocks.liftRetry).toHaveBeenCalledTimes(2);

    // Second retry fails -> backoff exhausted, no further timer retries.
    mocks.liftRetryable = false;
    mocks.liftState!({ ...emptyOverlay, requested: sel, viewLoading: true, replacementFailed: false });
    mocks.liftRetryable = true;
    mocks.liftState!({ ...emptyOverlay, requested: sel, replacementFailed: true });
    await vi.advanceTimersByTimeAsync(120_000);
    expect(mocks.liftRetry).toHaveBeenCalledTimes(2);
  } finally { vi.useRealTimers(); }
});

it('retries once on the next live 2xx API response, ignoring device cache and avoiding storms', async () => {
  const { createServices } = await import('./services');
  const { DEVICE_HEADER } = await import('@av/packs/reply');
  vi.useFakeTimers();
  try {
    const services = createServices();
    const clearFailures = vi.spyOn(services.mapCache, 'clearFailures');
    const test = await harness(true, '?model=auto&wind=0&lat=40&lon=-100&z=6', false, { services });
    test.requests[0]!.resolve({ build: test.build, frame: test.frames[0] });
    await vi.advanceTimersByTimeAsync(0);
    const sel = { build: test.build, layer: 'usable-lift-agl' as const, frame: test.frames[0]!.id };

    mocks.liftRetryable = true;
    mocks.liftState!({ ...emptyOverlay, requested: sel, replacementFailed: true });

    // A device-cached 200 (discovery or offline-pack tile/point/build) or a 503 does not trigger a retry.
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200, headers: { [DEVICE_HEADER]: '1' } }));
    await services.forecastScheduler.fetch('http://localhost:8787/v1/catalog');
    fetchMock.mockResolvedValueOnce(new Response(new Uint8Array(4), { status: 200, headers: { [DEVICE_HEADER]: '1' } }));
    await services.forecastScheduler.fetch('http://localhost:8787/v1/models/gfs/runs/build-a/data/f000/lift-2/5');
    fetchMock.mockResolvedValueOnce(new Response('', { status: 503 }));
    await services.forecastScheduler.fetch('http://localhost:8787/v1/catalog');
    expect(mocks.liftRetry).not.toHaveBeenCalled();

    // A live 2xx API response triggers an immediate retry with global clearFailures and cancels the pending 10 s timer.
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await services.forecastScheduler.fetch('http://localhost:8787/v1/catalog');
    expect(mocks.liftRetry).toHaveBeenCalledTimes(1);
    expect(clearFailures).toHaveBeenCalledTimes(1);

    // If that retry fails, subsequent live 2xx responses do not loop-retry this selection.
    mocks.liftRetryable = false;
    mocks.liftState!({ ...emptyOverlay, requested: sel, viewLoading: true, replacementFailed: false });
    mocks.liftRetryable = true;
    mocks.liftState!({ ...emptyOverlay, requested: sel, replacementFailed: true });
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await services.forecastScheduler.fetch('http://localhost:8787/v1/catalog');
    expect(mocks.liftRetry).toHaveBeenCalledTimes(1);

    // Switching to another hour cancels the old backoff timer and resets retry state.
    const nextSel = { build: test.build, layer: 'usable-lift-agl' as const, frame: test.frames[1]!.id };
    mocks.liftRetryable = false;
    mocks.liftState!({ ...emptyOverlay, requested: nextSel, viewLoading: true, replacementFailed: false });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.liftRetry).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it('asks the Clock stars again when the link returns and on a live API answer (#2003)', async () => {
  const { createServices } = await import('./services');
  const services = createServices();
  await harness(false, undefined, true, { services });
  starsRetry.mockClear();
  window.dispatchEvent(new Event('online'));
  expect(starsRetry).toHaveBeenCalledWith(undefined);
  vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 200 }));
  await services.forecastScheduler.fetch('http://localhost:8787/v1/catalog');
  expect(starsRetry).toHaveBeenLastCalledWith(true);
});

it('asks the launches again when the link returns and on a live API answer (#2002)', async () => {
  const { createServices } = await import('./services');
  const services = createServices();
  await harness(false, undefined, true, { services });
  sitesRetry.mockClear();
  window.dispatchEvent(new Event('online'));
  expect(sitesRetry).toHaveBeenCalledWith(undefined);
  vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 200 }));
  await services.forecastScheduler.fetch('http://localhost:8787/v1/catalog');
  expect(sitesRetry).toHaveBeenLastCalledWith(true);
});

it('asks the convergence lines again when the link returns and on a live API answer (#2000)', async () => {
  const { createServices } = await import('./services');
  const services = createServices();
  await harness(false, undefined, true, { services });
  convergenceRetry.mockClear();
  window.dispatchEvent(new Event('online'));
  expect(convergenceRetry).toHaveBeenCalledWith(undefined);
  vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 200 }));
  await services.forecastScheduler.fetch('http://localhost:8787/v1/catalog');
  expect(convergenceRetry).toHaveBeenLastCalledWith(true);
});

it('skips automatic retries while hidden, offline, disposed, or when the failure is not retryable', async () => {
  const { createServices } = await import('./services');
  vi.useFakeTimers();
  try {
    const services = createServices();
    const origOnApiSuccess = services.onApiSuccess;
    let stopApiRetrySpy: ReturnType<typeof vi.fn<() => void>> | undefined;
    vi.spyOn(services, 'onApiSuccess').mockImplementation(listener => {
      const unsub = origOnApiSuccess(listener);
      stopApiRetrySpy = vi.fn<() => void>(unsub);
      return stopApiRetrySpy;
    });
    const test = await harness(true, '?model=auto&wind=0&lat=40&lon=-100&z=6', false, { services });
    test.requests[0]!.resolve({ build: test.build, frame: test.frames[0] });
    await vi.advanceTimersByTimeAsync(0);
    const sel = { build: test.build, layer: 'usable-lift-agl' as const, frame: test.frames[0]!.id };

    // Permanent / capacity failure (retryable = false): no timer retry.
    mocks.liftRetryable = false;
    mocks.liftState!({ ...emptyOverlay, requested: sel, replacementFailed: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.liftRetry).not.toHaveBeenCalled();

    // Hidden tab suppresses the backoff timer when it fires.
    mocks.liftState!({ ...emptyOverlay, requested: sel, replacementFailed: false });
    mocks.liftRetryable = true;
    mocks.liftState!({ ...emptyOverlay, requested: sel, replacementFailed: true });
    (document as { visibilityState: string }).visibilityState = 'hidden';
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mocks.liftRetry).not.toHaveBeenCalled();

    // Returning to visible triggers immediate retry via visibilitychange and resets backoff.
    (document as { visibilityState: string }).visibilityState = 'visible';
    document.dispatchEvent(new Event('visibilitychange'));
    expect(mocks.liftRetry).toHaveBeenCalledTimes(1);

    // Offline (navigator.onLine = false) suppresses both backoff timer and onApiSuccess retries.
    vi.stubGlobal('navigator', { onLine: false });
    mocks.liftState!({ ...emptyOverlay, requested: sel, replacementFailed: false });
    mocks.liftRetryable = true;
    mocks.liftState!({ ...emptyOverlay, requested: sel, replacementFailed: true });
    vi.mocked(fetch).mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await services.forecastScheduler.fetch('http://localhost:8787/v1/catalog');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mocks.liftRetry).toHaveBeenCalledTimes(1);
    vi.stubGlobal('navigator', { onLine: true });

    // app.dispose() cancels a pending retry timer and unsubscribes onApiSuccess.
    mocks.liftState!({ ...emptyOverlay, requested: sel, replacementFailed: false });
    mocks.liftRetryable = true;
    mocks.liftState!({ ...emptyOverlay, requested: sel, replacementFailed: true });
    test.app.dispose();
    expect(stopApiRetrySpy).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mocks.liftRetry).toHaveBeenCalledTimes(1);
  } finally {
    vi.stubGlobal('navigator', { onLine: true });
    vi.useRealTimers();
  }
});

it('retries a failed first load with 10 s, 30 s, and ~60 s backoff while visible, keeps failed state stable, and stops once loaded or hidden', async () => {
  const { createServices } = await import('./services');
  vi.useFakeTimers();
  const randomSpy = vi.spyOn(Math, 'random').mockReturnValue(0.5);
  try {
    vi.stubGlobal('navigator', { onLine: true });
    let attempts = 0;
    const services = createServices();
    const startMs = Date.now();
    const onlineAtMs = startMs + 45_000;
    const build = liveBuild({});
    const frames = build.manifest.frames;
    vi.spyOn(services.api, 'latest').mockImplementation(async () => {
      attempts++;
      if (Date.now() < onlineAtMs) throw new TypeError('Failed to fetch');
      return build;
    });
    const test = await harness(true, '?model=gfs&wind=0&lat=40&lon=-100&z=6', false, { services });
    await vi.advanceTimersByTimeAsync(0);
    expect(attempts).toBe(1);
    expect(test.app.store.view.notices.value.error).toBe("Can't reach the forecast server");
    expect(test.app.store.view.forecast.value.pendingModel).toBeNull();
    expect(test.app.store.view.forecast.value.resolving).toBe(false);

    // Track whether the error message or busy state ever flashes during background retries.
    const seenErrors: string[] = [];
    const seenPending: Array<string | null> = [];
    const seenResolving: boolean[] = [];
    const stopWatch = effect(() => {
      seenErrors.push(test.app.store.view.notices.value.error);
      seenPending.push(test.app.store.view.forecast.value.pendingModel);
      seenResolving.push(test.app.store.view.forecast.value.resolving);
    });

    // 1st retry at 10 s fails; error message and settled Clock state stay stable (no flashing).
    await vi.advanceTimersByTimeAsync(9_999);
    expect(attempts).toBe(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toBe(2);
    expect(new Set(seenErrors)).toEqual(new Set(["Can't reach the forecast server"]));
    expect(new Set(seenPending)).toEqual(new Set([null]));
    expect(new Set(seenResolving)).toEqual(new Set([false]));

    // 2nd retry at +30 s (t = 40 s) fails while server is still down (returns at 45 s).
    await vi.advanceTimersByTimeAsync(29_999);
    expect(attempts).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toBe(3);
    expect(test.app.store.view.forecast.value.build).toBeNull();
    expect(new Set(seenErrors)).toEqual(new Set(["Can't reach the forecast server"]));
    expect(new Set(seenPending)).toEqual(new Set([null]));
    expect(new Set(seenResolving)).toEqual(new Set([false]));
    stopWatch();

    // Server comes back at t = 45 s; 3rd retry fires after ~60 s (Math.random() = 0.5 -> 60 s) and loads without any event or tap.
    await vi.advanceTimersByTimeAsync(59_999);
    expect(attempts).toBe(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(attempts).toBe(4);
    expect(test.app.store.view.forecast.value.build).toBe(build);
    expect(test.app.store.view.notices.value.error).toBe('');

    // Once a build is shown, no further retry requests are sent.
    await vi.advanceTimersByTimeAsync(300_000);
    expect(attempts).toBe(4);
    test.app.dispose();

    // Hidden tab sends nothing while failed.
    let hiddenAttempts = 0;
    const servicesHidden = createServices();
    vi.spyOn(servicesHidden.api, 'latest').mockImplementation(async () => {
      hiddenAttempts++;
      throw new TypeError('Failed to fetch');
    });
    const testHidden = await harness(true, '?model=gfs&wind=0&lat=40&lon=-100&z=6', false, { services: servicesHidden });
    await vi.advanceTimersByTimeAsync(0);
    expect(hiddenAttempts).toBe(1);
    (document as { visibilityState: string }).visibilityState = 'hidden';
    await vi.advanceTimersByTimeAsync(180_000);
    expect(hiddenAttempts).toBe(1);
    testHidden.app.dispose();

    // "No forecast available" (server answered) does not retry.
    let noForecastAttempts = 0;
    const servicesEmpty = createServices();
    const testEmpty = await harness(true, '?model=auto&wind=0&lat=40&lon=-100&z=6', false, { services: servicesEmpty });
    testEmpty.requests[0]!.resolve(null);
    await vi.advanceTimersByTimeAsync(0);
    expect(testEmpty.app.store.view.notices.value.error).toBe('No forecast available');
    mocks.resolveAutoBuild.mockImplementation(async () => { noForecastAttempts++; return { build, frame: frames[0] }; });
    await vi.advanceTimersByTimeAsync(180_000);
    expect(noForecastAttempts).toBe(0);
    testEmpty.app.dispose();
  } finally {
    randomSpy.mockRestore();
    vi.stubGlobal('navigator', { onLine: true });
    vi.useRealTimers();
  }
});

it('retries wind on online, visibilitychange, and once per failed hour on live API success', async () => {
  const { createServices } = await import('./services');
  try {
    const services = createServices();
    const clearWindFailures = vi.spyOn(services.windCache, 'clearFailures');
    const test = await harness(true, '?model=auto&wind=1&lat=40&lon=-100&z=6', false, { services });
    test.requests[0]!.resolve({ build: test.build, frame: test.frames[0] });
    await Promise.resolve();
    await Promise.resolve();

    // A live 2xx API response does not clear windCache cooldowns or retry wind when wind has no failure.
    const fetchMock = vi.mocked(fetch);
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await services.forecastScheduler.fetch('http://localhost:8787/v1/catalog');
    expect(clearWindFailures).not.toHaveBeenCalled();
    expect(mocks.windRetry).not.toHaveBeenCalled();

    // Online event clears windCache failures and retries wind.
    mocks.windRetryable = true;
    mocks.windRetry.mockReturnValue(true);
    mocks.windPublish!.status('unavailable');
    window.dispatchEvent(new Event('online'));
    expect(clearWindFailures).toHaveBeenCalledTimes(1);
    expect(mocks.windRetry).toHaveBeenCalledTimes(1);

    // Live 2xx API response retries wind once for this failed hour even when the Field is not failed.
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await services.forecastScheduler.fetch('http://localhost:8787/v1/catalog');
    expect(clearWindFailures).toHaveBeenCalledTimes(2);
    expect(mocks.windRetry).toHaveBeenCalledTimes(2);

    // A second live 2xx API response on the same failed hour does not retry wind again.
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await services.forecastScheduler.fetch('http://localhost:8787/v1/catalog');
    expect(clearWindFailures).toHaveBeenCalledTimes(2);
    expect(mocks.windRetry).toHaveBeenCalledTimes(2);

    // Recovering to 'ready' resets the once-per-hour guard so a later failure on the same hour retries once.
    mocks.windPublish!.status('ready');
    mocks.windPublish!.status('unavailable');
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await services.forecastScheduler.fetch('http://localhost:8787/v1/catalog');
    expect(clearWindFailures).toHaveBeenCalledTimes(3);
    expect(mocks.windRetry).toHaveBeenCalledTimes(3);

    // Switching to another hour resets the once-per-hour API retry guard.
    test.app.commands.selectFrame(1, 'push');
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await services.forecastScheduler.fetch('http://localhost:8787/v1/catalog');
    expect(mocks.windRetry).toHaveBeenCalledTimes(4);

    // Hidden tab and offline state suppress both visibility/online and API-success wind retries.
    (document as { visibilityState: string }).visibilityState = 'hidden';
    window.dispatchEvent(new Event('online'));
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await services.forecastScheduler.fetch('http://localhost:8787/v1/catalog');
    expect(mocks.windRetry).toHaveBeenCalledTimes(4);

    (document as { visibilityState: string }).visibilityState = 'visible';
    vi.stubGlobal('navigator', { onLine: false });
    document.dispatchEvent(new Event('visibilitychange'));
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await services.forecastScheduler.fetch('http://localhost:8787/v1/catalog');
    expect(mocks.windRetry).toHaveBeenCalledTimes(4);

    // Returning online allows visibilitychange to retry wind again.
    vi.stubGlobal('navigator', { onLine: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(mocks.windRetry).toHaveBeenCalledTimes(5);
  } finally {
    vi.stubGlobal('navigator', { onLine: true });
  }
});

it('syncs map channels when Snowglobe opens and closes, and on cold 3D startup', async () => {
  try {
    const test = await harness(true, '?model=auto&wind=1&rain=1&lat=40&lon=-100&z=6', false);
    expect(mocks.windOverlayUpdate.mock.calls.at(-1)?.[0]).toMatchObject({ windPaused: false, rainVisible: true });
    expect((mocks.windOverlayUpdate.mock.calls.at(-1)?.[0] as { occluded?: boolean }).occluded).toBeUndefined();

    mocks.windOverlayUpdate.mockClear();
    mocks.skyUpdate.mockClear();
    snowglobeOpen.value = true;
    expect(mocks.windOverlayUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.skyUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.windOverlayUpdate.mock.calls[0]?.[0]).toMatchObject({ windPaused: true, occluded: true, rainVisible: true });
    expect(mocks.skyUpdate.mock.calls[0]?.[0]).toMatchObject({ occluded: true, rainVisible: true });

    mocks.windOverlayUpdate.mockClear();
    mocks.skyUpdate.mockClear();
    snowglobeOpen.value = false;
    expect(mocks.windOverlayUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.skyUpdate).toHaveBeenCalledTimes(1);
    expect(mocks.windOverlayUpdate.mock.calls[0]?.[0]).toMatchObject({ windPaused: false, rainVisible: true });
    expect((mocks.windOverlayUpdate.mock.calls[0]?.[0] as { occluded?: boolean }).occluded).toBeUndefined();
    expect((mocks.skyUpdate.mock.calls[0]?.[0] as { occluded?: boolean }).occluded).toBeUndefined();

    // Opening Snowglobe via explicit flush hook holds the history layer BEFORE stamping &3d=1 on the URL.
    await Promise.resolve();
    test.writes.length = 0;
    snowglobeOpen.value = true;
    expect(test.location.search).not.toContain('3d=1');
    await Promise.resolve();
    expect(test.location.search).toContain('3d=1');
    const pushIdx = test.writes.findIndex(w => w.mode === 'push');
    const stampIdx = test.writes.findIndex(w => w.mode === 'replace' && w.url.includes('3d=1'));
    expect(pushIdx).toBeGreaterThanOrEqual(0);
    expect(stampIdx).toBeGreaterThan(pushIdx);
    snowglobeOpen.value = false;
    await Promise.resolve();
    test.app.dispose();

    // Cold ?3d=1 startup starts occluded before forecast data loads, and resumes cleanly on close.
    snowglobeOpen.value = true;
    const cold = await harness(true, '?model=auto&wind=1&rain=1&3d=1&lat=40&lon=-100&z=6', false);
    expect(mocks.windOverlayUpdate.mock.calls.at(-1)?.[0]).toMatchObject({ windPaused: true, occluded: true, rainVisible: true });
    expect(mocks.skyUpdate.mock.calls.at(-1)?.[0]).toMatchObject({ occluded: true, rainVisible: true });
    snowglobeOpen.value = false;
    expect(mocks.windOverlayUpdate.mock.calls.at(-1)?.[0]).toMatchObject({ windPaused: false, rainVisible: true });
    expect((mocks.windOverlayUpdate.mock.calls.at(-1)?.[0] as { occluded?: boolean }).occluded).toBeUndefined();

    // Disposing while Snowglobe is open aborts lifecycle first and never fires syncChannels/resume on a doomed app.
    snowglobeOpen.value = true;
    mocks.windOverlayUpdate.mockClear();
    mocks.skyUpdate.mockClear();
    cold.app.dispose();
    expect(snowglobeOpen.peek()).toBe(false);
    expect(mocks.windOverlayUpdate).not.toHaveBeenCalled();
    expect(mocks.skyUpdate).not.toHaveBeenCalled();
  } finally {
    resetSnowglobeState();
  }
});
