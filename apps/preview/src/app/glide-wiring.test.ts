import { signal } from '@preact/signals';
import { afterEach, expect, it, vi } from 'vitest';
import type { GeoPoint } from '@av/client';
import { fixtureBuild } from '../../../../tests/forecast-fixture';
import { createHistoryController, type PreviewViewState } from '../features/navigation/history-controller';
import { decodeRoute, encodeRoute, MAX_TURNPOINTS } from '../features/route/route-model';
import { createPreviewStore } from '../stores/app-store';
import type { PreviewContext } from './context';
import type { PreviewOps } from './display-ops';
import { createGlideWiring, glideRoute } from './glide-wiring';
import { createStartup } from './startup';
import { createUrlWiring } from './url-wiring';

let lastGlideDeps: {
  close(): void;
  map?: { jumpTo?: () => void };
  plan?: (flight: Parameters<typeof glideRoute>[0], routeSpeed: number, current?: () => boolean) => void;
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
        // Glide moves the camera synchronously on open, firing moveend -> writeUrl('replace').
        deps.map?.jumpTo?.();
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

afterEach(() => vi.unstubAllGlobals());

it('hands off the endpoints and bends to Route across the dateline within its point budget', () => {
  const flight = { distance: 4000, loss: 500, arrival: 100 };
  const sample = (lon: number, lat: number) => ({ xy: [lon, lat], ground: 0, altitude: 100, distance: 0 });
  const path = [sample(179.98, 0), sample(179.99, 0), sample(180, 0), sample(180.01, 0.01)];
  const mapped = decodeRoute(encodeRoute(glideRoute({ ...flight, path })));
  expect(mapped).toEqual([{ lon: 179.98, lat: 0 }, { lon: -180, lat: 0 }, { lon: -179.99, lat: 0.01 }]);
  const zigzag = Array.from({ length: 80 }, (_, i) => sample(i * 0.001, i % 2 * 0.002));
  expect(glideRoute({ ...flight, path: zigzag }).length).toBeLessThanOrEqual(MAX_TURNPOINTS);
});

it('preserves the PointCard history entry when opening Glide so Browser Back returns to PointCard', async () => {
  const build = fixtureBuild();
  const launch = { lat: 45.8142, lon: 6.247, name: 'Forclaz' };
  const stack: { search: string; state: unknown }[] = [
    { search: '?model=gfs', state: { avView: { kind: 'map' } } }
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
  const map = {
    getCenter: () => ({ lat: launch.lat, lng: launch.lon }),
    getZoom: () => 10,
    // Simulates map-wiring.ts moveend listener writing a replace when not restoring.
    jumpTo() { if (!history.restoring()) ops.writeUrl('replace'); }
  };
  const live = {
    point,
    map,
    camera: { zoneReady: Promise.resolve() }
  } as unknown as PreviewContext['live'];
  const ctx = {
    store, startup, history, live, lifecycle,
    services: { windCache: {}, forecastScheduler: { request: () => Promise.resolve() }, preparationBudget: {} },
    state: { pendingSite: null, pendingPointView: null, arriving: false, urlReady: true, outlook: null },
    aborted: () => false, mapFailed: () => false,
    build: () => store.view.forecast.value.build, forecast: () => store.view.forecast.value,
    intent: () => store.view.intent.value, selectedFrame: () => store.view.forecast.value.selectedFrame,
    forecastSession: { load: vi.fn(), commitFrame() {} }
  } as unknown as PreviewContext;
  Object.assign(ops, { syncChannels() {}, syncTimeZone() {}, updateTimeUi() {}, updateOverlay() {} }, createUrlWiring(ctx, ops));

  const root = { querySelector: () => null } as unknown as HTMLElement;
  const glide = live.glide = createGlideWiring(ctx, root, map as never, launch, () => {}, mode => ops.writeUrl(mode));

  // 1. Open PointCard -> pushes { kind: 'point' } onto history stack.
  await point.open({ lat: launch.lat, lon: launch.lon }, 'card');
  expect(stack).toHaveLength(2);
  expect(stack[1]!.state).toEqual({ avView: { kind: 'point', at: { lat: launch.lat, lon: launch.lon }, mode: 'card' } });

  // 2. Open Glide from PointCard -> closes point and moves camera without clobbering stack[1], pushes { kind: 'glide' } once.
  pushCount = 0;
  glide.open(launch);
  expect(point.close).toHaveBeenCalledOnce();
  expect(pushCount).toBe(1);
  expect(stack).toHaveLength(3);
  expect(stack[1]!.state).toEqual({ avView: { kind: 'point', at: { lat: launch.lat, lon: launch.lon }, mode: 'card' } });
  expect(stack[2]!.state).toEqual({ avView: { kind: 'glide', from: launch } });

  // 3. Browser Back from Glide -> pops to stack[1] (PointCard), dismisses Glide, reopens PointCard.
  index = 1;
  await ops.applyHistory();
  expect(glide.isOpen.value).toBe(false);
  expect(store.view.point.value).toMatchObject({ open: true, expanded: false, full: false });
  expect(point.at()).toEqual({ lat: launch.lat, lon: launch.lon });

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
  createGlideWiring(ctx, root, {} as never, launch, () => {});
  const flight = {
    distance: 4000, loss: 500, arrival: 100,
    path: [
      { xy: [6.247, 45.8142], ground: 1200, altitude: 1300, distance: 0 },
      { xy: [6.22, 45.782], ground: 500, altitude: 800, distance: 4000 }
    ]
  };
  const current = () => true;
  lastGlideDeps?.plan?.(flight, 36, current);
  expect(restore).toHaveBeenCalledExactlyOnceWith(encodeRoute(glideRoute(flight)), true, { routeSpeed: 36, routeSpeedMode: 'air' }, current);
  lifecycle.abort();
});
