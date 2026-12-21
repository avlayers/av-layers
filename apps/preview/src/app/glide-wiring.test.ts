import { signal } from '@preact/signals';
import { expect, it, vi } from 'vitest';
import type { GeoPoint } from '@av/client';
import { fixtureBuild } from '~tests/forecast-fixture';
import { createHistoryController, type PreviewViewState } from '../features/navigation/history-controller';
import { decodeRoute, encodeRoute, MAX_TURNPOINTS } from '../features/route/route-model';
import { createPreviewStore } from '../stores/app-store';
import type { PreviewContext } from './context';
import type { PreviewOps } from './display-ops';
import { createGlideWiring } from './glide-wiring';
import { glideRoute } from '../features/route/glide-route';
import { createStartup } from './startup';
import { installMapWiring } from './map-wiring';
import type { PointWiring } from './point-wiring';
import { createUrlWiring } from './url-wiring';

let lastGlideDeps: {
  close(): void;
  changed?(): void;
  map?: { easeTo?: (options: object, data?: object) => void };
  plan?: (flight: Parameters<typeof glideRoute>[0], routeSpeed: number, current?: () => boolean, height?: (at: GeoPoint) => number, minArrival?: number) => void;
} | null = null;

vi.mock('../features/glide/glide', () => ({
  installGlide: (deps: NonNullable<typeof lastGlideDeps>) => {
    lastGlideDeps = deps;
    const isOpen = signal(false);
    const active = signal(false);
    let current: { from: GeoPoint & { readonly name?: string }; to?: GeoPoint } | null = null;
    return {
      isOpen, active,
      open(from: GeoPoint & { readonly name?: string }, to?: GeoPoint) {
        current = { from, to };
        isOpen.value = true;
        active.value = true;
        // Glide frames itself synchronously on open, with the tag glide.test.ts checks on the real camera calls.
        deps.map?.easeTo?.({}, { previewHistory: true });
      },
      dismiss() {
        current = null;
        isOpen.value = false;
        active.value = false;
      },
      dismissLeg() {},
      escape() {
        if (!isOpen.value) return false;
        current = null;
        isOpen.value = false;
        active.value = false;
        deps.close();
        return true;
      },
      previewHour() {},
      viewState(): PreviewViewState | null {
        if (!current) return null;
        return { kind: 'glide', from: current.from, ...(current.to ? { to: current.to } : {}) };
      }
    };
  }
}));
vi.mock('../features/map/map-controller', () => ({ closeCredits: () => {} }));
vi.mock('../features/route/route-ground', () => ({ groundTile: () => Promise.resolve(null), releaseGround: () => {} }));


it('keeps bends only where terrain breaks clearance across the dateline and within its point budget', () => {
  const flight = { distance: 4000, loss: 500, arrival: 100 };
  const sample = (lon: number, lat: number, altitude = 1000) => ({ xy: [lon, lat], ground: 0, altitude, distance: 0 });
  const path = [sample(179.98, 0, 1000), sample(179.99, 0, 900), sample(180, 0, 800), sample(180.01, 0.01, 700)];
  // Open ground: a bend that clears terrain collapses to 2 turnpoints.
  const open = decodeRoute(encodeRoute(glideRoute({ ...flight, path }, () => 0)));
  expect(open).toEqual([{ lon: 179.98, lat: 0 }, { lon: -179.99, lat: 0.01 }]);
  // Ridge blocking the straight chord across the dateline: keeps the bend around it.
  const ridge = (at: GeoPoint) => at.lat > 0.002 && (at.lon > 179.985 || at.lon < -179.995) ? 950 : 0;
  const bent = decodeRoute(encodeRoute(glideRoute({ ...flight, path }, ridge)));
  expect(bent).toEqual([{ lon: 179.98, lat: 0 }, { lon: -180, lat: 0 }, { lon: -179.99, lat: 0.01 }]);
  // Terrain below flight altitude that still violates minArrival keeps the bend.
  const lowRidge = (at: GeoPoint) => at.lat > 0.002 && (at.lon > 179.985 || at.lon < -179.995) ? 800 : 0;
  expect(glideRoute({ ...flight, path }, lowRidge, 100)).toHaveLength(3);
  // Straight multi-sample glide passing 50 m AGL over a ridge with minArrival = 100 keeps 2 turnpoints.
  const straight = Array.from({ length: 10 }, (_, i) => sample(6.2 + i * 0.002, 45.8, 1200 - i * 50));
  const shallowRidge = (at: GeoPoint) => at.lon > 6.208 && at.lon < 6.212 ? 900 : 0;
  expect(glideRoute({ ...flight, path: straight }, shallowRidge, 100)).toHaveLength(2);
  // Path with many blocked bends stays within MAX_TURNPOINTS.
  const zigzag = Array.from({ length: 80 }, (_, i) => sample(i * 0.001, i % 2 * 0.002, 1000 - i * 5));
  expect(glideRoute({ ...flight, path: zigzag }, () => 9999).length).toBeLessThanOrEqual(MAX_TURNPOINTS);
});

it.each(['gfs', 'auto'])('keeps the PointCard entry under Glide so Back steps Glide, card, map with model=%s', async model => {
  const build = fixtureBuild();
  const launch = { lat: 45.8142, lon: 6.247, name: 'Forclaz' };
  const stack: { search: string; state: unknown }[] = [
    { search: `?model=${model}`, state: { avView: { kind: 'map' } } }
  ];
  let index = 0;
  const location = {
    pathname: '/',
    get search() { return stack[index]!.search; },
    set search(value: string) { stack[index]!.search = value; }
  };
  vi.stubGlobal('window', { location, history: { get state() { return stack[index]!.state; } } });
  vi.stubGlobal('location', location);

  const history = createHistoryController({
    pathname: () => '/',
    search: () => stack[index]!.search,
    state: () => stack[index]!.state,
    push: (url, data) => {
      stack.splice(index + 1);
      stack.push({ search: new URL(url, 'https://preview.test').search, state: data });
      index = stack.length - 1;
    },
    replace: (url, data) => {
      stack[index] = { search: new URL(url, 'https://preview.test').search, state: data };
    }
  }, false);

  const startup = createStartup(location.search, null, false);
  const store = createPreviewStore(startup.initial);
  store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id, mapReady: true });

  const ops = {} as PreviewOps;
  let shownAt: GeoPoint | null = null;
  const point = {
    isOpen: () => shownAt !== null,
    at: () => shownAt,
    site: () => null,
    shownAs: () => 'card' as const,
    open: vi.fn((at: GeoPoint, _mode = 'card', opened?: () => void, openOptions?: { push?: boolean }) => {
      shownAt = at;
      store.writer.point({ open: true, expanded: false, full: false });
      ops.writeUrl(openOptions?.push === false ? 'replace' : 'push');
      opened?.();
      return Promise.resolve();
    }),
    close: vi.fn(() => {
      shownAt = null;
      store.writer.point({ open: false, expanded: false, full: false });
      ops.writeUrl('replace');
    }),
    hold: () => () => {},
    clockPoint: () => null,
    settled: () => Promise.resolve(),
    feature: { followMapFrame() {}, syncSelection() {} }
  };

  const lifecycle = new AbortController();
  let pushCount = 0;
  const origPush = history.write.bind(history);
  const trackPush = vi.spyOn(history, 'write').mockImplementation((...args) => {
    const wrote = origPush(...args);
    if (wrote && args[1] === 'push') pushCount++;
    return wrote;
  });
  // The real map wiring decides which camera moves rewrite the entry or, under Auto, end a restore.
  const handlers: Record<string, ((event: object) => void)[]> = {};
  const move = (_options: object, data: object = {}) => {
    for (const name of ['movestart', 'moveend']) for (const handler of handlers[name] ?? []) handler({ ...data });
  };
  const map = {
    on: (name: string, handler: (event: object) => void) => { (handlers[name] ??= []).push(handler); },
    once() {}, off() {},
    getCenter: () => ({ lat: launch.lat, lng: launch.lon }),
    getZoom: () => 10,
    getBounds: () => ({ getWest: () => 6, getSouth: () => 45, getEast: () => 7, getNorth: () => 46 }),
    jumpTo: move, easeTo: move
  };
  const live = {
    point,
    map,
    camera: { zoneReady: Promise.resolve(), sync: () => ({ center: { lat: launch.lat, lng: launch.lon }, changed: false }) }
  } as unknown as PreviewContext['live'];
  const ctx = {
    store, startup, history, live, lifecycle,
    services: { windCache: {}, forecastScheduler: { request: () => Promise.resolve() }, preparationBudget: {} },
    state: { pendingSite: null, pendingPointView: null, arriving: false, urlReady: true, outlook: null },
    aborted: () => false, mapFailed: () => false,
    build: () => store.view.forecast.value.build, forecast: () => store.view.forecast.value,
    intent: () => store.view.intent.value, selectedFrame: () => store.view.forecast.value.selectedFrame,
    forecastSession: { load: vi.fn(), commitFrame() {}, cancelAuto: vi.fn(), loadAuto: vi.fn(() => Promise.resolve()) }
  } as unknown as PreviewContext;
  const pointWiring = { cancelEase() {}, syncPosition() {} } as unknown as PointWiring;
  Object.assign(ops, {
    syncChannels() {}, syncTimeZone() {}, updateTimeUi() {}, updateOverlay() {}, updateScale() {}, updateWind() {}, refreshSeam() {}, paintMapHorizon() {}
  }, createUrlWiring(ctx, ops));
  installMapWiring(ctx, ops, map as never, pointWiring, () => {}, () => null, () => null);

  const root = { querySelector: () => null } as unknown as HTMLElement;
  const glide = live.glide = createGlideWiring(ctx, root, map as never, launch, () => {}, mode => ops.writeUrl(mode));
  live.openGlide = async (from, to) => glide.open(from, to);
  const pointEntry = { avView: { kind: 'point', at: { lat: launch.lat, lon: launch.lon }, mode: 'card' } };

  // 1. Open PointCard -> pushes { kind: 'point' } onto history stack.
  await point.open({ lat: launch.lat, lon: launch.lon }, 'card');
  expect(stack).toHaveLength(2);
  expect(stack[1]!.state).toEqual(pointEntry);

  // 2. Open Glide from PointCard -> closes point and frames Glide without clobbering stack[1], pushes { kind: 'glide' } once.
  pushCount = 0;
  glide.open(launch);
  expect(point.close).toHaveBeenCalledOnce();
  expect(pushCount).toBe(1);
  expect(stack).toHaveLength(3);
  expect(stack[1]!.state).toEqual(pointEntry);
  expect(stack[2]!.state).toEqual({ avView: { kind: 'glide', from: launch } });

  // 3. Back from Glide -> pops to stack[1] (PointCard), dismisses Glide, reopens PointCard.
  index = 1;
  await ops.applyHistory();
  expect(glide.isOpen.value).toBe(false);
  expect(store.view.point.value).toMatchObject({ open: true, expanded: false, full: false });
  expect(point.at()).toEqual({ lat: launch.lat, lon: launch.lon });

  // 4. Forward reopens Glide on its own entry and adds none.
  index = 2;
  await ops.applyHistory();
  expect(glide.isOpen.value).toBe(true);
  expect(pushCount).toBe(1);
  expect(stack).toHaveLength(3);
  expect(stack[1]!.state).toEqual(pointEntry);

  // 5. Back twice -> card, then the map with the card closed.
  index = 1;
  await ops.applyHistory();
  index = 0;
  await ops.applyHistory();
  expect(glide.isOpen.value).toBe(false);
  expect(point.at()).toBeNull();
  expect(stack).toHaveLength(3);

  trackPush.mockRestore();
  lifecycle.abort();
});

it('hands off Glide to Route with routeSpeedMode set to air (#939)', () => {
  const build = fixtureBuild();
  const launch = { lat: 45.8142, lon: 6.247, name: 'Forclaz' };
  const startup = createStartup('?model=gfs', null, false);
  const store = createPreviewStore(startup.initial);
  store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id, mapReady: true });
  const lifecycle = new AbortController();
  const restore = vi.fn();
  const ctx = {
    store, startup, lifecycle,
    live: { route: { restore, suspend: () => undefined } },
    services: { windCache: {}, forecastScheduler: { request: () => Promise.resolve() }, preparationBudget: {} },
    state: { pendingSite: null, pendingPointView: null, arriving: false, urlReady: true, outlook: null },
    aborted: () => false
  } as unknown as PreviewContext;
  const root = { querySelector: () => null } as unknown as HTMLElement;
  const writeUrl = vi.fn();
  createGlideWiring(ctx, root, {} as never, launch, () => {}, writeUrl);
  lastGlideDeps?.changed?.();
  expect(writeUrl).toHaveBeenCalledExactlyOnceWith('replace');
  const flight = {
    distance: 4000, loss: 500, arrival: 100,
    path: [
      { xy: [6.247, 45.8142], ground: 1200, altitude: 1300, distance: 0 },
      { xy: [6.22, 45.782], ground: 500, altitude: 800, distance: 4000 }
    ]
  };
  const current = () => true;
  const height = () => 500;
  lastGlideDeps?.plan?.(flight, 36, current, height, 0);
  expect(restore).toHaveBeenCalledExactlyOnceWith({ flight, height, minArrival: 0 }, true, { routeSpeed: 36, routeSpeedMode: 'air' }, current);
  lifecycle.abort();
});
