import { installExclusivePanels, routeOpen, routeAside, reportPanel } from '../../app/exclusive-panels';
import { resetSnowglobeState, snowglobeRoute } from '../../app/snowglobe-state';
import { signal } from '@preact/signals';
import { createRouteWiring } from '../../app/route-wiring';
import { waitFor } from '~tests/wait-for.js';
import { deferred } from '~tests/client-fetch';
import { PointSeriesController, routeSampleValues, type ForecastRequestSpec, type RouteSampleValues } from '@av/client';
import type { RouteEstimateResponse } from '@av/contracts/xc-route';
import { SUPPORT_CUMULUS } from '@av/contracts/layers';
import { CLIMB_BANDS, climbBandForNet, thermalVelocityForNetClimb } from '@av/contracts/units';
import { starReasonCode } from '@av/soaring';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { ROUTE_CONTROLLED_KEY, ROUTE_KEY, ROUTE_MODE_KEY, ROUTE_RECENT_KEY, ROUTE_SPEED_KEY, storedRoute } from '@av/versions';
import { offlineRoute, packStates, ROUTE_PACK, setOfflineRoute } from '../../app/pack-wiring';
import { northbound, departureBuild, delayedStorm } from '~tests/route-flight-fixture';
import { mockMap, viewBounds } from '~tests/route-map-fixture';
import { fixtureBuild } from '~tests/forecast-fixture';
import { createStartup } from '../../app/startup';
import { createUrlWiring } from '../../app/url-wiring';
import type { PreviewOps } from '../../app/display-ops';
import { createHistoryController } from '../navigation/history-controller';
import { SiteCatalog } from '../sites/site-catalog';
import { siteTileAt } from '@av/client/sites';
import { createPointWiring } from '../../app/point-wiring';
import { createPreviewStore } from '../../stores/app-store';
import type { PreviewContext } from '../../app/context';
import { cumulativeM, decodeRoute, distanceAt, encodeRoute, etaAt, planSamples } from '@av/client/route/model';
import { traverseRouteHazardCells } from '@av/client/route/hazards';
import * as sensitivity from '@av/client/route/sensitivity';
import * as chart from './route-profile';
import { RouteForecast } from '@av/client/route/forecast';
import { CONDITION_COLOUR } from './route-colour';
import * as routeExport from './route-export';
import * as routeGround from './route-ground';
import * as routeParents from '@av/client/route/parent';
import { integrateRoute } from '@av/client/route/reading';
import type { RoutePlanner } from './route-planner';
import { createRouteSession } from './route-session';
import type { RouteHost } from './route-types';

// Any dependency on the Field renderer would prevent Route controls and estimates from loading.
vi.mock('../xc/xc-field', () => { throw new Error('XC Field imported by Route'); });

const HOUR = 3_600_000;
let win: Window;
const stored = () => storedRoute(win.localStorage.getItem(ROUTE_KEY), win.localStorage);
let root: HTMLDivElement;
let host: HTMLDivElement;
beforeEach(() => {
  win = new Window();
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('window', win);
  vi.stubGlobal('navigator', win.navigator);
  vi.stubGlobal('matchMedia', win.matchMedia.bind(win));
  vi.stubGlobal('Node', win.Node);
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0));
  vi.stubGlobal('cancelAnimationFrame', clearTimeout);
  root = document.createElement('div');
  host = document.createElement('div');
  host.id = 'route-host';
  root.appendChild(host);
  document.body.appendChild(root);
});
afterEach(() => win.happyDOM.close());

function routeContext(store: ReturnType<typeof createPreviewStore>, map: object, request?: RouteHost['request']) {
  return {
    store, startup: createStartup('', win.localStorage, false), aborted: () => false, intent: () => store.view.intent.peek(), state: { routeRun: false },
    services: { api: { routePack: () => new Promise(() => {}) }, mapSource: { request }, windCache: {}, forecastScheduler: { fetch: () => new Promise(() => {}) } },
    live: { map, channels: [], camera: { zoneAt: () => ({ timeZone: 'Europe/Paris', fallback: false }) } }
  } as unknown as PreviewContext;
}

function makeBuild(model: 'gfs' | 'icon-eu', fromIso: string, hours: number, buildId: string) {
  const start = Date.parse(fromIso);
  const frames = Array.from({ length: hours }, (_, h) => {
    const validTime = new Date(start + h * HOUR).toISOString();
    return { id: `h${h}`, validTime, intervalStart: new Date(start + (h - 1) * HOUR).toISOString(), intervalEnd: validTime };
  });
  return fixtureBuild({ model, buildId, frames, layers: ['usable-lift-msl'] });
}

it('links only the selected finish to Maps and follows a moved pin', () => {
  const store = createPreviewStore(createStartup('', null, false).initial);
  Object.defineProperties(root, { clientWidth: { value: 390 }, clientHeight: { value: 844 } });
  const map = { ...mockMap(root), getCenter: () => ({ lng: 8 }), on: vi.fn() };
  const ctx = routeContext(store, map);
  const openPoint = vi.fn();
  const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null, selectFrame: vi.fn(), openPoint, closePoint: vi.fn(), opened: vi.fn()
  });
  const touch = (type: string, x: number) => root.dispatchEvent(new win.PointerEvent(type, {
    pointerType: 'touch', bubbles: true, clientX: x, clientY: 450
  }) as unknown as Event);
  const link = () => root.querySelector<HTMLAnchorElement>('.route-bubble a[aria-label="Google Maps"]');
  try {
    session.restore(encodeRoute([{ lat: 45, lon: 8 }, { lat: 45, lon: 12 }]), false);
    touch('pointerdown', 80); touch('pointerup', 80);
    expect(root.querySelector('.route-bubble')).toBeTruthy();
    expect(link()).toBeNull();
    touch('pointerdown', 120); touch('pointerup', 120);
    expect(link()?.href).toBe('https://www.google.com/maps/search/?api=1&query=45.00000%2C12.00000');
    expect(link()?.target).toBe('_blank');
    expect(link()?.rel).toBe('noopener noreferrer');
    const move = map.on.mock.calls.find(([event]) => event === 'move')![1];
    const project = vi.spyOn(map, 'project');
    for (const [x, y] of [[120, -1], [-1, 450], [400, 450], [120, 850]] as const) {
      project.mockReturnValueOnce({ x, y });
      move();
      expect(link()?.parentElement?.style.visibility).toBe('hidden');
    }
    move();
    expect(link()?.parentElement?.style.visibility).toBe('');
    touch('pointerdown', 120); touch('pointermove', 130); touch('pointerup', 130);
    expect(link()?.href).toBe('https://www.google.com/maps/search/?api=1&query=45.00000%2C13.00000');
    expect(openPoint).not.toHaveBeenCalled();
  } finally {
    session.restore(null, false);
  }
});

it('inspects the incoming leg at a repeated goal and restores editing only to the suspended route', () => {
  const store = createPreviewStore(createStartup('', null, false).initial);
  const ctx = {
    store, aborted: () => false, intent: () => store.view.intent.peek(), state: { routeRun: false },
    services: { api: {}, windCache: {}, forecastScheduler: {} },
    live: { map: mockMap(root), channels: [] }
  } as unknown as PreviewContext;
  const writeUrl = vi.fn(), openGlide = vi.fn();
  const session = createRouteSession(ctx, { writeUrl }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null, openGlide,
    selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
  });
  try {
    const a = { lat: 45, lon: 8 }, b = { lat: 45.5, lon: 8.5 };
    const start = encodeRoute([a, b]), loop = encodeRoute([a, b, a]);
    const briefing = { routeAt: '2026-03-30T09:30:00.000Z', routeSpeed: 33 };
    const fit = vi.spyOn(ctx.live.map!, 'fitBounds');
    session.restore(start, true, briefing, () => false);
    expect(session.encoded()).toBeNull();
    expect(writeUrl).not.toHaveBeenCalled();
    // A pending terrain request keeps isStyleLoaded() false even with the base style in place.
    Object.assign(ctx.live.map!, { getLayersOrder: () => ['terrain-relief'], isStyleLoaded: () => false, getCenter: () => ({ lat: 45, lng: 8 }) });
    const addLayer = vi.spyOn(ctx.live.map!, 'addLayer');
    session.restore(start, true, briefing, () => true);
    expect(addLayer).toHaveBeenCalledWith(expect.objectContaining({ id: 'av-route-line' }));
    expect(writeUrl).toHaveBeenCalledExactlyOnceWith('push');
    expect(writeUrl).toHaveBeenCalledBefore(fit);
    session.fromPoint({ ...a, name: 'Ridge', altitude: 1400 });
    const inspect = () => {
      for (const type of ['pointerdown', 'pointerup']) {
        root.dispatchEvent(new win.PointerEvent(type, { pointerType: 'touch', bubbles: true, clientX: 80, clientY: 450 }) as unknown as Event);
      }
      root.querySelector<HTMLButtonElement>('[data-act="glide"]')!.click();
      expect(openGlide).toHaveBeenCalledWith(b, { ...a, name: 'Ridge', launchAltM: 1400 });
      openGlide.mockClear();
    };
    inspect();
    const back = session.suspend()!;
    expect(writeUrl).toHaveBeenLastCalledWith('push');
    expect(ctx.live.channels).toHaveLength(0);
    expect(session.encoded()).toBeNull();
    back();
    expect(session.encoded()).toBe(loop);
    expect(session.briefing()).toEqual({ ...briefing, routeSpeedMode: 'air' });
    inspect();
    const undo = () => root.querySelector<HTMLButtonElement>('[aria-label="Undo"]')!;
    undo().click();
    expect(session.encoded()).toBe(start);
    back();
    expect(session.encoded()).toBe(start);
    session.fromPoint(a);
    const stale = session.suspend()!;
    session.restore(loop, false, { routeSpeed: 24 });
    expect(session.briefing().routeSpeed).toBe(24);
    undo().click();
    expect(session.encoded()).toBe(start);
    stale();
    expect(session.encoded()).toBe(start);
    session.fromPoint(a);
    writeUrl.mockClear();
    session.suspend(false);
    expect(writeUrl).not.toHaveBeenCalled();
    session.restore(start, false);
    session.restore(loop, false);
    expect(undo().disabled).toBe(true);
  } finally {
    session.restore(null, false);
  }
});

it('appends to a suspended in-view route on fromPoint instead of wiping it, and closes with replace instead of push', async () => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const store = createPreviewStore(createStartup('', null, false).initial);
  const ctx = {
    store, aborted: () => false, intent: () => store.view.intent.value,
    build: () => null, selectedFrame: () => null, state: { routeRun: false },
    services: { api: {}, windCache: {}, forecastScheduler: {} },
    live: { map: mockMap(root), channels: [] }
  } as unknown as PreviewContext;
  const writeUrl = vi.fn();
  const session = createRouteSession(ctx, { writeUrl }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null,
    selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
  });
  try {
    const a = { lat: 45, lon: 8 }, b = { lat: 45.5, lon: 8.5 }, c = { lat: 45.7, lon: 8.7 };
    const initial = encodeRoute([a, b]);
    const appended = encodeRoute([a, b, c]);
    session.restore(initial, false);
    session.suspend(false);
    expect(session.encoded()).toBeNull();

    writeUrl.mockClear();
    session.fromPoint({ ...c, name: 'Peak' });
    expect(session.encoded()).toBe(appended);

    // Undo removes the appended turnpoint, proving the suspended route was restored with its turnpoints intact.
    const undo = () => root.querySelector<HTMLButtonElement>('[aria-label="Undo"]')!;
    await waitFor(() => expect(undo().disabled).toBe(false));
    undo().click();
    expect(session.encoded()).toBe(initial);

    // Closing via toggle uses replace (never pushes a closed entry).
    writeUrl.mockClear();
    session.toggle();
    expect(session.encoded()).toBeNull();
    expect(writeUrl).toHaveBeenCalledExactlyOnceWith('replace');
  } finally {
    session.restore(null, false);
  }
});

it('starts a fresh line from the next point after Back abandons a suspended route', () => {
  const store = createPreviewStore(createStartup('', null, false).initial);
  const session = createRouteSession(routeContext(store, mockMap(root)), { writeUrl: vi.fn() }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null,
    selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
  });
  const start = { lat: 41, lon: 44.7 };
  try {
    session.restore(encodeRoute(northbound), false);
    const resume = session.suspend(false);
    session.restore(null, false);
    resume?.();
    expect(session.encoded()).toBeNull();
    session.fromPoint(start);
    expect(decodeRoute(session.encoded()!)?.[0]).toEqual(start);
  } finally {
    session.restore(null, false);
  }
});

it('counts a leg across the screen as the route in view, and an empty corner of an L-shaped route as out of view', () => {
  const store = createPreviewStore(createStartup('', null, false).initial), map = mockMap(root);
  const session = createRouteSession(routeContext(store, map), { writeUrl: vi.fn() }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null, selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
  });
  const route = [{ lat: 46, lon: 7.9 }, { lat: 46, lon: 9.1 }, { lat: 46.5, lon: 9.1 }], hill = { lat: 46.01, lon: 8.5 };
  const longer = encodeRoute([...route, hill]);
  try {
    session.restore(encodeRoute(route), false);
    // Zoomed in on the middle of the first leg: no turnpoint on screen.
    map.getBounds = () => viewBounds(8, 45.75, 9, 46.25);
    session.fromPoint(hill);
    expect(session.encoded()).toBe(longer);
    session.restore(encodeRoute(route), false);
    session.toggle();
    session.toggle();
    expect(session.encoded()).toBe(encodeRoute(route));
    session.restore(encodeRoute(route), false);
    map.getBounds = () => viewBounds(7.6, 46.3, 8.2, 46.7);
    const corner = { lat: 46.5, lon: 7.9 };
    session.fromPoint(corner);
    const fresh = decodeRoute(session.encoded()!)!;
    expect([fresh.length, fresh[0]]).toEqual([2, corner]);
  } finally {
    session.restore(null, false);
  }
});

it('adds a point to a route set aside off the screen, and brings that route back with the Route button', async () => {
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1; });
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  const store = createPreviewStore(createStartup('', null, false).initial), map = mockMap(root);
  const ctx = {
    store, aborted: () => false, intent: () => store.view.intent.value,
    build: () => null, selectedFrame: () => null, state: { routeRun: false },
    services: { api: {}, windCache: {}, forecastScheduler: {} },
    live: { map, channels: [] }
  } as unknown as PreviewContext;
  const route = createRouteWiring(ctx, { writeUrl: () => false }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null,
    selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), load: () => Promise.resolve({ createRouteSession })
  } as unknown as Parameters<typeof createRouteWiring>[2]);
  const point = signal({ open: false }), close = () => { point.value = { open: false }; }, stop = new AbortController();
  installExclusivePanels({ view: { point } }, { close }, route, null, stop.signal);
  const a = { lat: 45, lon: 8 }, b = { lat: 45.5, lon: 8.5 }, far = { lat: 46, lon: 9 };
  try {
    await route.restore(encodeRoute([a, b]), false);
    map.getBounds = () => viewBounds(0, 0, 1, 1);
    point.value = { open: true };
    expect([route.encoded(), routeAside.value]).toEqual([null, true]);
    // Clear location data keeps the route behind the card.
    route.forget();
    route.toggle();
    await waitFor(() => expect(route.encoded()).toBe(encodeRoute([a, b])));
    expect(point.value.open).toBe(false);

    // As the card's Add: the point closes at once, before the planner takes it.
    point.value = { open: true };
    route.fromPoint(far); close();
    await waitFor(() => expect(route.encoded()).toBe(encodeRoute([a, b, far])));
  } finally {
    stop.abort();
    void route.restore(null, false);
  }
});

it.each(['loaded', 'pending', 'early return', 'another link', 'Add', 'Back after Add', 'point after Add'] as const)('sets a linked briefing aside behind a forecast (%s)', async scenario => {
  const store = createPreviewStore(createStartup('', null, false).initial), ctx = routeContext(store, mockMap(root));
  const gate = deferred(), writeUrl = vi.fn();
  const route = createRouteWiring(ctx, { writeUrl }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null,
    selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), load: () => gate.promise.then(() => ({ createRouteSession }))
  });
  const point = signal({ open: false }), close = () => { point.value = { open: false }; }, stop = new AbortController();
  const panels = installExclusivePanels({ view: { point } }, { close }, route, null, stop.signal);
  const encoded = encodeRoute(northbound), other = encodeRoute([...northbound].reverse());
  const briefing = { routeAt: '2026-03-30T12:15:00.000Z', routeSpeed: 55, routeSpeedMode: 'ground' as const, routeControlled: true };
  const extra = { lat: 41, lon: 44.7 };
  try {
    const pending = route.restore(encoded, false, briefing);
    if (scenario === 'loaded') { gate.resolve(); await pending; }
    point.value = { open: true };
    expect([route.encoded(), routeOpen.value, routeAside.value]).toEqual([null, false, true]);
    if (scenario === 'another link') {
      panels.clearAside();
      close();
      const next = route.restore(other, false);
      gate.resolve();
      await next;
      expect(route.encoded()).toBe(other);
      expect(route.briefing().routeControlled).toBeUndefined();
      return;
    }
    if (scenario === 'pending') {
      gate.resolve();
      await pending;
      expect([route.encoded(), routeOpen.value, ctx.live.channels.length]).toEqual([null, false, 0]);
    }
    if (scenario.endsWith('Add')) route.fromPoint(extra);
    close();
    if (scenario === 'Back after Add' || scenario === 'point after Add') {
      if (scenario === 'Back after Add') {
        panels.clearAside();
        route.restore(null, false);
      } else point.value = { open: true };
      writeUrl.mockClear();
      gate.resolve();
      await pending;
      await vi.dynamicImportSettled();
      expect([route.encoded(), routeOpen.value, ctx.live.channels.length]).toEqual([null, false, 0]);
      expect(writeUrl).not.toHaveBeenCalled();
      return;
    }
    gate.resolve();
    await pending;
    await waitFor(() => expect(route.encoded()).toBe(scenario === 'Add' ? encodeRoute([...northbound, extra]) : encoded));
    expect([routeOpen.value, routeAside.value, ctx.live.channels.length]).toEqual([true, false, 1]);
    if (scenario !== 'Add') {
      expect(route.briefing()).toEqual(briefing);
      expect(writeUrl).toHaveBeenCalledExactlyOnceWith('replace');
    }
  } finally {
    gate.resolve();
    stop.abort();
    route.restore(null, false);
  }
});

describe('route planner model switch and date shift', () => {
  it('keeps out-of-horizon departure unshifted across model switch, restores on switch-back, and binds strip and URL on explicit shift', async () => {
    const flush = () => new Promise<void>(resolve => setTimeout(resolve, 0));
    const longBuild = makeBuild('gfs', '2026-03-30T00:00:00Z', 6 * 24, '20260330T000000Z-00000000-0000-4000-8000-000000000001');
    const shortBuild = makeBuild('icon-eu', '2026-03-30T00:00:00Z', 48, '20260330T000000Z-00000000-0000-4000-8000-000000000002');
    const startup = createStartup('', null, false);
    const store = createPreviewStore(startup.initial);
    const apr3Iso = '2026-04-03T09:00:00.000Z'; // Apr 3 11:00 CEST (Europe/Paris)
    store.writer.forecast({ build: longBuild, selectedFrame: 'h105', timeZone: 'Europe/Paris' });
    store.writer.intent({ requestedTime: apr3Iso });

    const map = mockMap(root);
    const writeUrl = vi.fn();
    const selectFrame = vi.fn((id: string) => {
      const currentBuild = store.view.forecast.peek().build!;
      const frame = currentBuild.manifest.frames.find(f => f.id === id);
      store.writer.forecast({ selectedFrame: id });
      if (frame) store.writer.intent({ requestedTime: frame.validTime });
    });

    const ctx = routeContext(store, map);
    const session = createRouteSession(ctx, { writeUrl }, {
      root, hint: vi.fn(), snap: () => null, launch: () => null,
      selectFrame, openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });

    const points = [{ lat: 46.41, lon: 8.13 }, { lat: 46.55, lon: 8.35 }];
    const encoded = encodeRoute(points);
    session.restore(encoded, false, { routeAt: apr3Iso, validTime: apr3Iso });

    expect(session.encoded()).toBe(encoded);
    expect(session.briefing().routeAt).toBe(apr3Iso);
    expect(host.querySelector('.route-shift')).toBeNull();

    // Switch to shorter-horizon model (Mar 30-31): departure stays unshifted, geometry intact, explicit dated action offered.
    store.writer.forecast({ build: shortBuild, selectedFrame: 'h33', timeZone: 'Europe/Paris' });
    await flush();
    expect(session.encoded()).toBe(encoded);
    expect(session.briefing().routeAt).toBe(apr3Iso);
    expect(host.querySelector('.route-shift')?.textContent).toBe('→ Mar 31 11:00');
    expect(host.querySelector('.route-ooh-action')?.textContent).toContain('Switch to Mar 31 11:00');
    expect(host.querySelector('.route-times')).toBeNull();

    // Switch back to longer-horizon model: original Apr 3 departure is restored and out-of-horizon state clears.
    store.writer.forecast({ build: longBuild, selectedFrame: 'h105', timeZone: 'Europe/Paris' });
    await flush();
    expect(session.encoded()).toBe(encoded);
    expect(session.briefing().routeAt).toBe(apr3Iso);
    expect(host.querySelector('.route-shift')).toBeNull();

    // Switch to shorter-horizon model again and explicitly accept the dated shift.
    store.writer.forecast({ build: shortBuild, selectedFrame: 'h12', timeZone: 'Europe/Paris' });
    await flush();
    writeUrl.mockClear();
    selectFrame.mockClear();
    host.querySelector<HTMLButtonElement>('.route-shift')!.click();
    await flush();

    const mar31Iso = '2026-03-31T09:00:00.000Z';
    expect(selectFrame).toHaveBeenCalledWith('h33');
    expect(writeUrl).toHaveBeenCalledWith('replace');
    expect(session.briefing().routeAt).toBe(mar31Iso);
    expect(host.querySelector('.route-shift')).toBeNull();
    expect(session.encoded()).toBe(encoded);

    // DST transition with custom minute offset: Mar 27 11:30 CET (10:30Z) -> Mar 30 11:30 CEST (09:30Z).
    // Accepting keeps the :30 offset even when selectFrame updates the map to the whole-hour frame h9 (09:00Z).
    session.restore(encoded, false, { routeAt: '2026-03-27T10:30:00.000Z' });
    await flush();
    expect(session.briefing().routeAt).toBe('2026-03-27T10:30:00.000Z');
    expect(host.querySelector('.route-shift')?.textContent).toBe('→ Mar 30 11:30');
    selectFrame.mockClear();
    host.querySelector<HTMLButtonElement>('.route-shift')!.click();
    await flush();
    expect(selectFrame).toHaveBeenCalledWith('h9');
    expect(session.briefing().routeAt).toBe('2026-03-30T09:30:00.000Z');
    expect(host.querySelector('.route-shift')).toBeNull();

    session.restore(null, false);
  });
});

it.each([
  ['metric', 'air', '55', 55, 56],
  ['imperial', 'ground', '34', 54.7, 56.3]
] as const)('sets hang glider speed in %s and steps one shown unit', async (units, routeSpeedMode, label, preset, faster) => {
  const store = createPreviewStore(createStartup(`?units=${units}`, null, false).initial);
  const session = createRouteSession(routeContext(store, mockMap(root)), { writeUrl: vi.fn() }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null,
    selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
  });
  const routeAt = '2026-12-22T02:45:00.000Z';
  try {
    session.restore(encodeRoute([{ lat: 45, lon: 8 }, { lat: 45.5, lon: 8.5 }]), false, { routeAt, routeSpeed: 40, routeSpeedMode });
    const button = [...host.querySelectorAll<HTMLButtonElement>('.route-chips button')].find(b => b.textContent === label)!;
    button.click();
    expect(session.briefing()).toEqual({ routeAt, routeSpeed: preset, routeSpeedMode });
    await waitFor(() => expect(button.getAttribute('aria-pressed')).toBe('true'));
    host.querySelector<HTMLButtonElement>('[aria-label="Faster"]')!.click();
    expect(session.briefing().routeSpeed).toBe(faster);
    await waitFor(() => expect(button.getAttribute('aria-pressed')).toBe('false'));
  } finally {
    session.restore(null, false);
  }
});

it('restores a different link in the open planner, replacing both the briefing and the Undo history', async () => {
  const store = createPreviewStore(createStartup('', null, false).initial);
  const writeUrl = vi.fn(), opened = vi.fn();
  const session = createRouteSession(routeContext(store, mockMap(root)), { writeUrl }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null,
    selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened
  });
  const undo = () => host.querySelector<HTMLButtonElement>('[aria-label="Undo"]')!;
  try {
    session.restore(encodeRoute(northbound), false);
    session.fromPoint({ lat: 41, lon: 44.7 }, true);
    await waitFor(() => expect(undo().disabled).toBe(false));
    writeUrl.mockClear();
    const next = encodeRoute([...northbound].reverse());
    const briefing = { routeAt: '2026-03-30T12:15:00.000Z', routeSpeed: 55, routeSpeedMode: 'ground' as const };
    session.restore(next, false, briefing);
    expect(session.encoded()).toBe(next);
    expect(session.briefing()).toEqual(briefing);
    await waitFor(() => expect(undo().disabled).toBe(true));
    expect(opened).toHaveBeenCalledExactlyOnceWith(true);
    expect(writeUrl).not.toHaveBeenCalled();
  } finally {
    session.restore(null, false);
  }
});

it('keeps partial edits on the same line but starts a different one from the current hour and saved speed', () => {
  vi.stubGlobal('localStorage', win.localStorage);
  win.localStorage.setItem(ROUTE_SPEED_KEY, '37');
  win.localStorage.setItem(ROUTE_MODE_KEY, 'ground');
  const store = createPreviewStore(createStartup('', null, false).initial);
  const build = makeBuild('gfs', '2026-03-30T00:00:00Z', 24, '20260330T000000Z-00000000-0000-4000-8000-000000000003');
  store.writer.forecast({ build, selectedFrame: 'h12' });
  const session = createRouteSession(routeContext(store, mockMap(root)), { writeUrl: vi.fn() }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null,
    selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
  });
  const first = encodeRoute(northbound), next = encodeRoute([...northbound].reverse());
  const routeAt = '2026-03-30T12:15:00.000Z';
  try {
    session.restore(first, false, { routeAt, routeSpeed: 55, routeSpeedMode: 'ground', routeLaunchDwellS: 900, routeScheduleBuildId: build.manifest.buildId });
    expect(session.briefing().routeLaunchDwellS).toBe(900);
    session.restore(first, false, { routeSpeed: 33 });
    expect(session.briefing()).toEqual({ routeAt, routeSpeed: 33, routeSpeedMode: 'air' });
    session.restore(next, false, { routeAt: null, routeSpeed: null });
    expect(session.briefing()).toEqual({ routeAt: build.manifest.frames[12]!.validTime, routeSpeed: 37, routeSpeedMode: 'ground' });
  } finally {
    session.restore(null, false);
  }
});

it.each(['available', 'blocked', 'full'])('resumes an unchanged shared briefing until another departure or route, storage %s', storage => {
  vi.stubGlobal('localStorage', win.localStorage);
  if (storage === 'full') vi.stubGlobal('localStorage', {
    getItem: (key: string) => key === ROUTE_KEY ? encodeRoute([...northbound].reverse()) : null,
    setItem: () => { throw new Error('Quota exceeded'); }
  });
  if (storage === 'blocked') Object.defineProperty(globalThis, 'localStorage', { configurable: true, get: () => { throw new Error('Blocked'); } });
  const store = createPreviewStore(createStartup('', null, false).initial);
  const build = makeBuild('gfs', '2026-03-30T00:00:00Z', 24, '20260330T000000Z-00000000-0000-4000-8000-000000000003');
  store.writer.forecast({ build, selectedFrame: 'h12' });
  const session = createRouteSession(routeContext(store, mockMap(root)), { writeUrl: vi.fn() }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null,
    selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
  });
  const briefing = { routeAt: '2026-03-30T12:15:00.000Z', routeSpeed: 55, routeSpeedMode: 'ground' as const };
  try {
    session.restore(encodeRoute(northbound), false, briefing);
    host.querySelector<HTMLButtonElement>('[aria-label="Close the route"]')!.click();
    session.toggle();
    expect(session.encoded()).toBe(encodeRoute(northbound));
    expect(session.briefing()).toEqual(briefing);
    session.toggle();
    const validTime = build.manifest.frames[14]!.validTime;
    store.writer.forecast({ selectedFrame: 'h14' });
    store.writer.intent({ requestedTime: validTime });
    session.toggle();
    expect(session.briefing()).toEqual({ ...briefing, routeAt: validTime });
    session.toggle();
    session.restore(encodeRoute([...northbound].reverse()), false);
    expect(session.briefing()).toEqual({ routeAt: validTime, routeSpeed: 20, routeSpeedMode: 'air' });
  } finally {
    session.restore(null, false);
    vi.unstubAllGlobals();
  }
});

it('forgets the closed route on Clear location data, so the Route button opens a new line', () => {
  vi.stubGlobal('localStorage', win.localStorage);
  const store = createPreviewStore(createStartup('', null, false).initial);
  const session = createRouteSession(routeContext(store, mockMap(root)), { writeUrl: vi.fn() }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null,
    selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: open => { reportPanel('route', open); }
  });
  const route = encodeRoute(northbound);
  try {
    session.restore(route, false);
    session.forget();
    expect([stored()?.line, session.encoded()]).toEqual([route, route]);
    session.toggle();
    expect(win.localStorage.getItem(ROUTE_RECENT_KEY)).not.toBeNull();
    session.forget();
    expect([ROUTE_KEY, ROUTE_CONTROLLED_KEY, ROUTE_RECENT_KEY].map(key => win.localStorage.getItem(key))).toEqual([null, null, null]);
    session.toggle();
    expect(session.encoded()).not.toBeNull();
    expect(session.encoded()).not.toBe(route);
    // Glide over the route: its Back still brings the route back.
    session.restore(route, false);
    reportPanel('glide', true);
    const back = session.suspend(false)!;
    session.forget();
    reportPanel('glide', false);
    back();
    expect([stored()?.line, session.encoded()]).toEqual([route, route]);
  } finally {
    reportPanel('glide', false);
    session.restore(null, false);
    win.localStorage.clear();
    vi.unstubAllGlobals();
  }
});

describe('Recent routes (#2014)', () => {
  const line = (i: number) => encodeRoute([{ lat: 45 + i / 10, lon: 8 }, { lat: 45 + i / 10, lon: 8.5 }]);
  const recent = () => (JSON.parse(win.localStorage.getItem(ROUTE_RECENT_KEY) ?? '[]') as string[]).map(item => item.split(' ')[0]);
  function recentSession() {
    vi.stubGlobal('localStorage', win.localStorage);
    Object.defineProperties(root, { clientWidth: { value: 400 }, clientHeight: { value: 400 } });
    root.getBoundingClientRect = () => ({ width: 400, height: 400, top: 0, left: 0, right: 400, bottom: 400 }) as DOMRect;
    // The view is one degree across, centred on `at`.
    const at = { lat: 45, lon: 8.25 };
    const map = {
      ...mockMap(root),
      getBounds: () => viewBounds(at.lon - 0.5, at.lat - 0.5, at.lon + 0.5, at.lat + 0.5),
      project: ([lon, lat]: [number, number]) => ({ x: 200 + (lon - at.lon) * 400, y: 200 - (lat - at.lat) * 400 }),
      unproject: ([x, y]: [number, number]) => {
        const p = { lat: at.lat - (y - 200) / 400, lng: at.lon + (x - 200) / 400 };
        return { ...p, wrap: () => p };
      }
    };
    let torn = false;
    const ctx = { ...routeContext(createPreviewStore(createStartup('', null, false).initial), map), aborted: () => torn };
    const hint = vi.fn();
    const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
      root, hint, snap: () => null, launch: () => null,
      selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });
    const elsewhere = (i: number) => { at.lat = 10 + i * 5; at.lon = 20 + i * 5; };
    const home = () => { at.lat = 45; at.lon = 8.25; };
    // Route on and off where the stored route is out of sight: the untouched default line.
    const look = () => { session.toggle(); expect(session.encoded()).not.toBeNull(); session.toggle(); };
    const edit = () => session.fromPoint({ lat: at.lat + 0.1, lon: at.lon }, true);
    const tearDown = () => { torn = true; session.restore(null, false); torn = false; };
    return { session, elsewhere, home, look, edit, tearDown, hint };
  }
  afterEach(() => { win.localStorage.clear(); vi.unstubAllGlobals(); });

  it.each([0, 1])('reopens only a whole route and clearance warning with room for a line plus %i characters', async spare => {
    const { session, hint, tearDown } = recentSession();
    const setItem = win.localStorage.setItem.bind(win.localStorage);
    const write = vi.spyOn(win.localStorage, 'setItem').mockImplementation((key, value) => {
      if (key.length + value.length > ROUTE_KEY.length + line(0).length + spare) throw new Error('quota');
      setItem(key, value);
    });
    try {
      session.restore(line(0), false, { routeControlled: true });
      await waitFor(() => expect(host.textContent).toContain('Check clearance'));
      if (!spare) expect(hint).toHaveBeenCalledWith("Couldn't save route");
    } finally { tearDown(); write.mockRestore(); }
    const fresh = recentSession();
    try {
      fresh.session.toggle();
      if (!spare) expect(fresh.session.encoded()).not.toBe(line(0));
      else {
        expect(fresh.session.encoded()).toBe(line(0));
        await waitFor(() => expect(host.textContent).toContain('Check clearance'));
      }
    } finally { fresh.tearDown(); }
  });

  it('reports a failed coordinate copy when the browser has no clipboard', async () => {
    const { session, hint } = recentSession();
    Object.defineProperty(win.navigator, 'clipboard', { value: undefined });
    try {
      session.restore(line(0), false);
      await vi.waitFor(() => expect(root.querySelector('[title="Copy coordinates"]')).toBeTruthy());
      root.querySelector<HTMLButtonElement>('[title="Copy coordinates"]')!.click();
      expect(hint).toHaveBeenCalledWith('Couldn\'t copy');
    } finally { session.restore(null, false); }
  });

  it('shows Downloaded only for the selected route and keeps a failed storage write unchecked', async () => {
    const { session } = recentSession();
    vi.stubEnv('PROD', true);
    vi.stubGlobal('indexedDB', {});
    vi.stubGlobal('caches', {});
    Object.defineProperty(win.navigator, 'serviceWorker', { value: { controller: {} } });
    const pack = (route: string) => { packStates.value = new Map([[ROUTE_PACK, { status: 'whole', route }]]); };
    const toggle = () => root.querySelector<HTMLButtonElement>('#route-offline')!;
    const downloaded = () => toggle().querySelector('[aria-label="Downloaded"]');
    try {
      setOfflineRoute(line(0));
      session.restore(line(0), false);
      pack(line(0));
      await vi.waitFor(() => expect(downloaded()).toBeTruthy());
      pack(line(1));
      await vi.waitFor(() => expect(downloaded()).toBeNull());
      session.restore(line(1), false);
      await vi.waitFor(() => expect(toggle().getAttribute('aria-checked')).toBe('false'));
      const write = vi.spyOn(win.localStorage, 'setItem').mockImplementation(() => { throw new Error('quota'); });
      toggle().click();
      await Promise.resolve();
      expect(write).toHaveBeenCalled();
      expect(toggle().getAttribute('aria-checked')).toBe('false');
      expect(downloaded()).toBeNull();
      write.mockRestore();
    } finally {
      session.restore(null, false);
      vi.unstubAllEnvs();
      packStates.value = new Map();
    }
  });

  it('keeps five planned routes through five looks elsewhere, and one entry for a route edited around point cards', () => {
    const { session, elsewhere, home, look, edit, tearDown } = recentSession();
    try {
      for (let i = 0; i < 5; i++) { session.restore(line(i), false); session.toggle(); }
      const planned = [4, 3, 2, 1, 0].map(line);
      expect(recent()).toEqual(planned);
      for (let i = 0; i < 5; i++) { elsewhere(i); look(); }
      expect(recent()).toEqual(planned);
      expect(stored()?.line).toBe(line(4));

      home();
      session.restore(line(9), false);
      for (let i = 0; i < 5; i++) { session.suspend(false)!(); edit(); }
      const edited = session.encoded()!;
      expect(decodeRoute(edited)).toHaveLength(7);
      session.toggle();
      expect(recent()).toEqual([edited, ...planned.slice(0, 4)]);
      // Hidden with Route or Back and edited again: still one entry.
      for (let i = 0; i < 5; i++) { session.toggle(); edit(); session.toggle(); }
      session.toggle(); edit(); session.restore(null, false);
      expect(recent()).toEqual([stored()?.line, ...planned.slice(0, 4)]);
      const kept = recent();
      session.toggle(); edit(); tearDown();
      expect(recent()).toEqual(kept);
    } finally { session.restore(null, false); }
  });

  it('records the stored route when a link, a new line or a recent route replaces it', async () => {
    const { session, elsewhere, home, look, edit } = recentSession();
    try {
      for (const key of [ROUTE_KEY, ROUTE_CONTROLLED_KEY]) win.localStorage.setItem(key, line(0));
      session.restore(line(1), false);
      session.toggle();
      expect(recent()).toEqual([line(1), line(0)]);
      expect(JSON.parse(win.localStorage.getItem(ROUTE_RECENT_KEY)!)[1]).toMatch(/ 1$/);

      win.localStorage.clear();
      win.localStorage.setItem(ROUTE_KEY, line(0));
      elsewhere(0);
      look();
      expect([win.localStorage.getItem(ROUTE_KEY), win.localStorage.getItem(ROUTE_RECENT_KEY)]).toEqual([line(0), null]);
      session.toggle();
      edit();
      const drawn = session.encoded();
      session.toggle();
      expect(recent()).toEqual([drawn, line(0)]);

      win.localStorage.clear();
      win.localStorage.setItem(ROUTE_KEY, line(0));
      win.localStorage.setItem(ROUTE_RECENT_KEY, JSON.stringify([`${line(1)} 1`]));
      home();
      session.toggle();
      expect(session.encoded()).toBe(line(0));
      const menu = host.querySelector<HTMLDetailsElement>('#route-more')!;
      menu.open = true;
      menu.dispatchEvent(new win.Event('toggle') as unknown as Event);
      await waitFor(() => expect(host.querySelector('.route-recent button')).not.toBeNull());
      host.querySelector<HTMLButtonElement>('.route-recent button')!.click();
      expect(session.encoded()).toBe(line(1));
      session.toggle();
      expect(recent()).toEqual([line(1), line(0)]);
    } finally { session.restore(null, false); }
  });

  it('leaves the route kept offline and its clearance warning with the stored route', () => {
    const { session, elsewhere, home, look, edit } = recentSession();
    try {
      for (const key of [ROUTE_KEY, ROUTE_CONTROLLED_KEY]) win.localStorage.setItem(key, line(0));
      setOfflineRoute(line(0));
      elsewhere(0);
      look();
      session.toggle();
      session.restore(session.encoded(), false);
      session.toggle();
      expect(win.localStorage.getItem(ROUTE_CONTROLLED_KEY)).toBe(line(0));
      home();
      session.toggle();
      expect([session.encoded(), session.briefing().routeControlled]).toEqual([line(0), true]);
      session.toggle();

      elsewhere(1);
      session.toggle();
      edit();
      expect(offlineRoute()).toBe(line(0));
      session.toggle();
      expect(recent()).toContain(line(0));
    } finally { session.restore(null, false); }
  });
});

it('discards cancelled or two-finger strokes while keeping the route and Undo', async () => {
  const store = createPreviewStore(createStartup('', null, false).initial);
  const map = mockMap(root);
  const enable = vi.fn();
  map.dragPan = { ...map.dragPan, isEnabled: () => true, enable };
  const session = createRouteSession(routeContext(store, map), { writeUrl: vi.fn() }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null,
    selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
  });
  const touch = (type: string, x: number, pointerId = 1) => root.dispatchEvent(new win.PointerEvent(type, {
    pointerType: 'touch', pointerId, bubbles: true, clientX: x, clientY: 450
  }) as unknown as Event);
  const initial = encodeRoute(northbound);
  try {
    session.restore(initial, false);
    host.querySelector<HTMLButtonElement>('button[aria-label="Draw"]')!.click();
    touch('pointerdown', 80); touch('pointermove', 120); touch('pointercancel', 120);
    touch('pointerdown', 80); touch('pointermove', 120); touch('pointerdown', 90, 2);
    touch('pointerup', 120); touch('pointerup', 90, 2);
    expect(session.encoded()).toBe(initial);
    expect(root.querySelector('.route-draw path')!.hasAttribute('d')).toBe(false);
    touch('pointerdown', 80); touch('pointermove', 120); touch('pointerup', 120);
    expect(session.encoded()).toBe(encodeRoute([{ lat: 45, lon: 8 }, { lat: 45, lon: 12 }]));
    expect(enable).toHaveBeenCalledOnce();
    const undo = host.querySelector<HTMLButtonElement>('[aria-label="Undo"]')!;
    await waitFor(() => expect(undo.disabled).toBe(false));
    undo.click();
    expect(session.encoded()).toBe(initial);
    await waitFor(() => expect(undo.disabled).toBe(true));

    // Starting Draw collapses the sheet to peek with a Stop drawing affordance, and cancelling restores the sheet.
    const strip = host.querySelector('.route-strip')!;
    expect(strip.getAttribute('data-sheet')).toBe('half');
    host.querySelector<HTMLButtonElement>('[aria-label="Draw"]')!.click();
    await waitFor(() => expect(strip.getAttribute('data-sheet')).toBe('peek'));
    const stopBtn = host.querySelector<HTMLButtonElement>('[aria-label="Stop drawing"]')!;
    expect(stopBtn.getAttribute('aria-pressed')).toBe('true');
    stopBtn.click();
    await waitFor(() => expect(strip.getAttribute('data-sheet')).toBe('half'));
    expect(enable).toHaveBeenCalledTimes(2);
    // Escape also exits Draw and restores the sheet.
    host.querySelector<HTMLButtonElement>('[aria-label="Draw"]')!.click();
    await waitFor(() => expect(strip.getAttribute('data-sheet')).toBe('peek'));
    expect(session.escape()).toBe(true);
    await waitFor(() => expect(strip.getAttribute('data-sheet')).toBe('half'));
    expect(enable).toHaveBeenCalledTimes(3);

    // A history entry wins over a stroke that started on the preceding route.
    host.querySelector<HTMLButtonElement>('[aria-label="Draw"]')!.click();
    touch('pointerdown', 80); touch('pointermove', 120);
    const replacement = encodeRoute([...northbound].reverse());
    session.restore(replacement, false);
    touch('pointerup', 120);
    expect(session.encoded()).toBe(replacement);
    expect(root.querySelector('.route-draw')).toBeNull();
    expect(enable).toHaveBeenCalledTimes(4);
  } finally {
    session.restore(null, false);
  }
});

it('fits a copied or scanned briefing while keeping the original camera for navigation', async () => {
  const route = encodeRoute([{ lat: 45, lon: 8 }, { lat: 45.5, lon: 8.5 }]);
  const url = new URL('https://www.windmark.app/?lat=45&lon=8&z=11&model=gfs&units=metric&routeSpeed=55&routeControlled=1');
  url.searchParams.set('route', route);
  const link = url.href, writeText = vi.fn().mockResolvedValue(undefined);
  vi.stubGlobal('location', url);
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  const startup = createStartup(url.search, null, false);
  const ctx = routeContext(createPreviewStore(startup.initial), mockMap(root));
  const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null,
    selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
  });
  try {
    session.restore(route, false, startup.query);
    expect(session.briefing().routeControlled).toBe(true);
    session.suspend(false)?.();
    expect(session.briefing().routeControlled).toBe(true);
    session.suspend(false);
    session.restore(route, false);
    expect(session.briefing().routeControlled).toBeUndefined();
    session.suspend(false);
    session.restore(route, false, startup.query);
    expect(session.briefing().routeControlled).toBe(true);
    const menu = host.querySelector('summary[aria-label="Download or share"]')!.parentElement as HTMLDetailsElement;
    menu.open = true;
    menu.dispatchEvent(new win.Event('toggle') as unknown as Event);
    await waitFor(() => expect(menu.querySelector('.route-qr')).not.toBeNull());
    [...menu.querySelectorAll('button')].find(b => b.textContent?.includes('Share'))!.click();
    const copied = new URL(writeText.mock.calls[0]![0]);
    expect(decodeURIComponent(menu.querySelector('img')!.src)).toContain(routeExport.qrSvg(copied.href));
    expect(createStartup(copied.search, null, false).query).toEqual({ ...startup.query, fitRoute: true });
    expect(startup.query.fitRoute).toBe(false);
    expect(location.href).toBe(link);
  } finally {
    session.restore(null, false);
    vi.unstubAllGlobals();
  }
});

describe('route planner export elevation provenance', () => {
  it('clears busy and retries Download and Send after the export chunk fails', async () => {
    vi.stubGlobal('location', new URL('https://www.windmark.app/'));
    const hint = vi.fn();
    const session = createRouteSession(routeContext(createPreviewStore(createStartup('', null, false).initial), mockMap(root)), { writeUrl: vi.fn() }, {
      root, hint, snap: () => null, launch: () => null, selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });
    const read = vi.spyOn(routeGround, 'groundAlong').mockResolvedValue(Float32Array.of(900, 1500));
    const download = vi.spyOn(routeExport, 'download').mockImplementation(() => {});
    try {
      session.restore(encodeRoute(northbound), false);
      await waitFor(() => expect(host.querySelector('.route-wing-choices')).not.toBeNull());
      vi.doMock('./route-export', () => { throw new Error('Lost signal'); });
      const button = host.querySelector<HTMLElement>('summary[aria-label="Download or share"]')!;
      const menu = button.parentElement as HTMLDetailsElement;
      menu.open = true;
      menu.dispatchEvent(new win.Event('toggle') as unknown as Event);
      const failed = async () => {
        await waitFor(() => expect(hint).toHaveBeenCalledWith('Export unavailable'));
        expect(hint).not.toHaveBeenCalledWith('No ground heights');
        hint.mockClear();
      };
      await failed();
      const file = menu.querySelector<HTMLButtonElement>('[title="Download .xctsk"]')!;
      file.click();
      await failed();
      expect(button.getAttribute('aria-busy')).toBe('false');
      expect(download).not.toHaveBeenCalled();
      const send = menu.querySelector<HTMLButtonElement>('.route-send')!;
      send.click();
      await failed();
      expect(send.getAttribute('aria-busy')).toBe('false');
      expect(send.getAttribute('aria-expanded')).toBe('false');
      vi.doUnmock('./route-export');
      file.click();
      await waitFor(() => expect(download).toHaveBeenCalledOnce());
      send.click();
      await waitFor(() => expect(menu.querySelector('.route-xctrack')).not.toBeNull());
    } finally {
      vi.doUnmock('./route-export');
      session.restore(null, false);
      read.mockRestore();
      download.mockRestore();
    }
  });

  it('keeps the XCTrack QR and link on the current edit when an older read settles', async () => {
    vi.stubGlobal('location', new URL('https://www.windmark.app/'));
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    const ctx = routeContext(createPreviewStore(createStartup('', null, false).initial), mockMap(root));
    const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
      root, hint: vi.fn(), snap: () => null, launch: () => null,
      selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });
    const points = [{ lat: 45, lon: 8 }, { lat: 45.5, lon: 8.5 }];
    const heights = [900, 1500];
    const ground = vi.spyOn(routeGround, 'groundAlong').mockImplementation(async p => Float32Array.from(p.map(at => at.lat === 45 ? 900 : 1500)));
    const check = async (reverse: boolean) => {
      const expected = reverse ? routeExport.waypoints([...points].reverse(), [...heights].reverse()) : routeExport.waypoints(points, heights);
      const img = () => host.querySelector<HTMLImageElement>('.route-xctrack img');
      await waitFor(() => expect(host.querySelector<HTMLAnchorElement>('.route-xctrack a')?.href).toBe(routeExport.xctrackLink(expected)));
      if (!img()) [...host.querySelectorAll('button')].find(b => b.textContent === 'QR code')!.click();
      const svg = routeExport.qrSvg(routeExport.xctrackCode(expected)!)!;
      await waitFor(() => expect(decodeURIComponent(img()?.src ?? '')).toContain(svg));
    };
    try {
      session.restore(encodeRoute(points), false);
      const menu = host.querySelector('summary[aria-label="Download or share"]')!.parentElement as HTMLDetailsElement;
      const toggle = (open: boolean) => {
        menu.open = open;
        menu.dispatchEvent(new win.Event('toggle') as unknown as Event);
      };
      const send = () => menu.querySelector<HTMLButtonElement>('.route-send');
      toggle(true);
      await waitFor(() => expect(send()).not.toBeNull());
      send()!.click();
      await check(false);
      toggle(false);
      await waitFor(() => expect(send()).toBeNull());
      [...host.querySelectorAll('button')].find(b => b.textContent === 'Reverse')!.click();
      toggle(true);
      await waitFor(() => expect(send()?.getAttribute('aria-expanded')).toBe('false'));
      expect(menu.querySelector('.route-xctrack')).toBeNull();
      send()!.click();
      await check(true);
      let resolve!: (heights: Float32Array) => void;
      ground.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
      host.querySelector<HTMLButtonElement>('[aria-label="Undo"]')!.click();
      await waitFor(() => expect(ground).toHaveBeenCalledTimes(3));
      expect(menu.querySelector('.route-xctrack')).toBeNull();
      [...host.querySelectorAll('button')].find(b => b.textContent === 'Reverse')!.click();
      await check(true);
      resolve(Float32Array.from(heights));
      await new Promise(done => setTimeout(done, 0));
      await check(true);
    } finally {
      session.restore(null, false);
      ground.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('blocks task export and omits elevation for a valley waypoint 300 m from a cliff launch when DEM is missing, while keeping exact launches', async () => {
    const groundSpy = vi.spyOn(routeGround, 'groundAlong').mockImplementation(async points => new Float32Array(points.length).fill(Number.NaN));
    const downloadSpy = vi.spyOn(routeExport, 'download').mockImplementation(() => {});
    try {
      const build = makeBuild('gfs', '2026-03-30T00:00:00Z', 24, '20260330T000000Z-00000000-0000-4000-8000-000000000003');
      const startup = createStartup('', null, false);
      const store = createPreviewStore(startup.initial);
      store.writer.forecast({ build, selectedFrame: 'h12', timeZone: 'Europe/Paris' });

      const map = mockMap(root);
      const hint = vi.fn();
      const cliffLaunch = { lat: 45.8427, lon: 6.23, name: 'Cliff Launch', altitude: 1570 };
      const goalLaunch = { lat: 45.9, lon: 6.3, name: 'Goal Launch', altitude: 900 };
      const launch = vi.fn((at: { lat: number; lon: number }, radiusM: number) => {
        const dLat = (cliffLaunch.lat - at.lat) * 111_320;
        const dLon = (cliffLaunch.lon - at.lon) * 111_320 * Math.cos(at.lat * Math.PI / 180);
        if (Math.hypot(dLat, dLon) <= radiusM) return cliffLaunch;
        const gLat = (goalLaunch.lat - at.lat) * 111_320;
        const gLon = (goalLaunch.lon - at.lon) * 111_320 * Math.cos(at.lat * Math.PI / 180);
        if (Math.hypot(gLat, gLon) <= radiusM) return goalLaunch;
        return null;
      });

      const ctx = routeContext(store, map);
      const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
        root, hint, snap: () => null, launch,
        selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
      });

      // Valley waypoint ~300 m south of cliffLaunch, plus goalLaunch; DEM missing.
      const valleyRoute = encodeRoute([{ lat: 45.84, lon: 6.23 }, { lat: goalLaunch.lat, lon: goalLaunch.lon }]);
      session.restore(valleyRoute, false);
      const button = (label: string) => [...host.querySelectorAll('button')].find(el => el.textContent === label) as HTMLButtonElement;
      await waitFor(() => expect(button('.xctsk')).toBeDefined());

      // Task export (.xctsk) must block (#526) instead of substituting the 300 m cliff launch's 1570 m altitude.
      button('.xctsk').click();
      await waitFor(() => expect(hint).toHaveBeenCalledWith('No ground heights'));
      expect(downloadSpy).not.toHaveBeenCalled();
      expect(button('.xctsk').disabled).toBe(true);

      // GPX export proceeds without fabricating <ele>1570</ele> for the valley waypoint.
      button('.gpx').click();
      await waitFor(() => expect(downloadSpy).toHaveBeenCalledOnce());
      const gpxText = downloadSpy.mock.calls[0]![0].text;
      expect(gpxText).toContain('<wpt lat="45.840000" lon="6.230000"><name>TP01</name></wpt>');
      expect(gpxText).not.toContain('<ele>1570</ele>');
      expect(gpxText).toContain('<ele>900</ele>');

      // Exact-launch turnpoints explicitly selected still export task heights when DEM is missing.
      downloadSpy.mockClear();
      hint.mockClear();
      session.restore(encodeRoute([{ lat: cliffLaunch.lat, lon: cliffLaunch.lon }, { lat: goalLaunch.lat, lon: goalLaunch.lon }]), false);
      await waitFor(() => expect(button('.xctsk').disabled).toBe(false));
      button('.xctsk').click();
      await waitFor(() => expect(downloadSpy).toHaveBeenCalledOnce());
      expect(hint).not.toHaveBeenCalledWith('No ground heights');
      const xctsk = JSON.parse(downloadSpy.mock.calls[0]![0].text);
      expect(xctsk.turnpoints.map((tp: { waypoint: { altSmoothed?: number } }) => tp.waypoint.altSmoothed)).toEqual([1570, 900]);

      // An incoming route carries coordinates alone. Recover only public catalogue labels, even with full DEM.
      const catalog = new SiteCatalog(async () => ({
        pge: { name: [cliffLaunch.name], lat: [4584270], lon: [623000], alt: [cliffLaunch.altitude] }
      }));
      await catalog.loadWorld();
      ctx.live.sites = catalog;
      const own = { lat: 45.86, lon: 6.24, name: 'Private field', own: true as const };
      catalog.setSaved([own]);
      groundSpy.mockImplementation(async points => new Float32Array(points.length).fill(761));
      downloadSpy.mockClear();
      session.restore(encodeRoute([cliffLaunch, { ...cliffLaunch, lat: cliffLaunch.lat + 0.00001 }, own, cliffLaunch]), false);
      button('.xctsk').click();
      await waitFor(() => expect(downloadSpy).toHaveBeenCalledOnce());
      const loop = JSON.parse(downloadSpy.mock.calls[0]![0].text);
      expect(loop.turnpoints).toMatchObject(['Cliff Launch', 'TP02', 'TP03', 'Cliff Launch']
        .map(name => ({ radius: 400, waypoint: { name, altSmoothed: 761 } })));

      session.restore(null, false);
    } finally {
      groundSpy.mockRestore();
      downloadSpy.mockRestore();
    }
  });
});

describe('route planner map line subcloud climb colouring (#695)', () => {
  it('colours route map segments from accessible subcloud climb, preserves missing-DEM climb colour, and keeps hazard overlays', async () => {
    const baseValue = (over: Partial<RouteSampleValues> = {}): RouteSampleValues => ({
      covered: true, noLift: false, night: false, liftMslM: 2400, liftAglM: 2000, climbMps: 2.0, cloudBaseM: null,
      overdeveloped: false, lowCloud: false, thermalTopM: null, lclM: null, wStarMps: 2.25, windFromDeg: null, windMps: null,
      hazard: null, advisories: [], surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null, ...over
    });
    const cell = (v: number, support = 0) => ({ value: v, status: 'valid' as const, support, interpolated: false, surfaceId: 'gfs-native' });
    const zeroStarCloudLow = starReasonCode({ status: 'valid', stars: 0, factor: 'cloud-too-low', checks: 0, flags: 0 })!;
    const cloudOnGround = routeSampleValues({ layers: {
      'usable-lift-msl': cell(2400), 'usable-lift-agl': cell(2000),
      'thermal-velocity': cell(2.25, SUPPORT_CUMULUS),
      'surface-lcl-msl': cell(400),
      'star-rating': cell(0), 'star-rating-reason': cell(zeroStarCloudLow)
    } } as never);
    const shallowCap = baseValue({ wStarMps: thermalVelocityForNetClimb(2.94), climbMps: 0.40, cloudBaseM: 700 });
    const missingHazard = baseValue({ covered: true, hazard: 'hazard-data-missing', climbMps: 2.5 });
    const uncoveredHazard = baseValue({ covered: false, hazard: 'unknown', climbMps: null });
    const goodClimb = baseValue({ climbMps: 2.0 });

    let currentSamples: (RouteSampleValues | null)[] = [];
    let currentGround = 400;
    const readSpy = vi.spyOn(RouteForecast.prototype, 'read').mockImplementation(async (_build, samples) =>
      samples.map((_, i) => currentSamples[Math.min(i, currentSamples.length - 1)] ?? null));
    const groundSpy = vi.spyOn(routeGround, 'groundEnvelope').mockImplementation(async (points, _cumulative, groundAt) => ({
      high: new Float32Array(groundAt.length).fill(currentGround),
      low: new Float32Array(groundAt.length).fill(currentGround),
      mid: new Float32Array(groundAt.length).fill(currentGround),
      turnpoints: new Float32Array(points.length).fill(currentGround),
      failed: false
    }));

    try {
      const build = makeBuild('gfs', '2026-03-30T00:00:00Z', 24, '20260330T000000Z-00000000-0000-4000-8000-000000000004');
      const startup = createStartup('', null, false);
      const store = createPreviewStore(startup.initial);
      store.writer.forecast({ build, selectedFrame: 'h12', timeZone: 'Europe/Paris' });

      let latestReading: GeoJSON.Feature[] = [];
      const readingSource = { setData: vi.fn((fc: GeoJSON.FeatureCollection) => { latestReading = fc.features; }) };
      const map = {
        ...mockMap(root),
        getSource: (id: string) => id === 'av-route-reading' ? readingSource : undefined
      };
      const ctx = routeContext(store, map);
      const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
        root, hint: vi.fn(), snap: () => null, launch: () => null,
        selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
      });

      const lineFeatures = () => latestReading.filter(f => f.geometry.type === 'LineString').map(f => f.properties);

      // Case 1: Cloud base meets terrain -> dashed grey nolift (never Good #f58220 or Zero-sink #3b82c4).
      currentSamples = [cloudOnGround];
      currentGround = 400;
      session.restore(encodeRoute([{ lat: 46.0, lon: 8.0 }, { lat: 46.0, lon: 8.05 }]), false);
      await waitFor(() => expect(lineFeatures()).toEqual([{ colour: CONDITION_COLOUR.nolift, dash: true }]));

      // Case 2: Shallow subcloud cap (climbMps = 0.40 under 2.94 m/s dry peak) -> solid Zero-sink (#3b82c4).
      currentSamples = [shallowCap];
      session.restore(encodeRoute([{ lat: 46.0, lon: 8.0 }, { lat: 46.0, lon: 8.06 }]), false);
      await waitFor(() => expect(lineFeatures()).toEqual([{ colour: CLIMB_BANDS[0].color, dash: false }]));

      // Case 3: hazard-data-missing emits no climb segment; uncovered hazard emits only red overlay dashes.
      currentSamples = [missingHazard, uncoveredHazard];
      session.restore(encodeRoute([{ lat: 46.0, lon: 8.0 }, { lat: 46.0, lon: 8.07 }]), false);
      await waitFor(() => expect(lineFeatures()).toEqual([{ dash: true, over: true }]));

      // Case 4: Unknown DEM (NaN) on a valid covered stretch retains climbBandForNet(value.climbMps).
      currentSamples = [goodClimb];
      currentGround = Number.NaN;
      session.restore(encodeRoute([{ lat: 46.0, lon: 8.0 }, { lat: 46.0, lon: 8.08 }]), false);
      await waitFor(() => expect(lineFeatures()).toEqual([{ colour: climbBandForNet(2.0)!.color, dash: false }]));

      session.restore(null, false);
    } finally {
      readSpy.mockRestore();
      groundSpy.mockRestore();
    }
  });
});

it.each(['flown', 'blocked', 'blocked origin', 'missing wind', 'past horizon', 'pending', 'expired', 'speed change'] as const)('opens a turnpoint at its committed hour or identifies map time (%s)', async scenario => {
  vi.stubGlobal('localStorage', win.localStorage);
  const store = createPreviewStore(createStartup('', null, false).initial);
  store.writer.forecast({ build: departureBuild, selectedFrame: 'f2', timeZone: 'UTC' });
  const ctx = routeContext(store, { ...mockMap(root), getCenter: () => ({ lng: 44.7 }) });
  const hint = vi.fn(), openPoint = vi.fn(), selectFrame = vi.fn((id: string) => {
    store.writer.forecast({ selectedFrame: id });
    store.writer.intent({ requestedTime: departureBuild.manifest.frames.find(f => f.id === id)!.validTime });
  });
  const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
    root, hint, snap: () => null, launch: () => null, selectFrame, openPoint, closePoint: vi.fn(), opened: vi.fn()
  });
  const blocked = scenario === 'blocked' || scenario === 'blocked origin';
  const read = vi.spyOn(RouteForecast.prototype, 'read').mockImplementation(async (_, samples) => samples.map(sample => {
    const value = delayedStorm(sample);
    return value && { ...value, windMps: scenario === 'missing wind' ? null : blocked ? 20 : 0 };
  }));
  const ground = vi.spyOn(routeGround, 'groundEnvelope').mockImplementation(async (points, _, groundAt) => {
    const high = new Float32Array(groundAt.length).fill(500);
    return { high, low: high, mid: high, turnpoints: new Float32Array(points.length).fill(500), failed: false };
  });
  const pin = northbound[0]!, route = encodeRoute(scenario === 'blocked origin' ? northbound : [...northbound, pin]);
  // The late departure reaches the goal after the last frame with most of the flight still covered.
  const routeAt = scenario === 'past horizon' ? '2026-03-30T11:45:00.000Z' : '2026-03-30T06:45:00.000Z';
  try {
    session.restore(route, false, { routeAt, routeSpeed: 40 });
    if (scenario !== 'pending') {
      const end = scenario === 'past horizon' ? '≈16:45' : blocked || scenario === 'missing wind' ? '—' : '11:45';
      await waitFor(() => expect(root.querySelector('.route-times')?.textContent).toContain(`→ ${end}`));
    }
    if (scenario === 'expired') store.writer.forecast({ expired: true });
    if (scenario === 'speed change') session.restore(route, false, { routeSpeed: 60 });
    for (const type of ['pointerdown', 'pointerup']) {
      root.dispatchEvent(new win.PointerEvent(type, { pointerType: 'touch', bubbles: true, clientX: pin.lon * 10, clientY: pin.lat * 10 }) as unknown as Event);
    }
    root.querySelector<HTMLButtonElement>('[data-act="forecast"]')!.click();
    expect(openPoint).toHaveBeenCalledExactlyOnceWith(pin);
    if (scenario === 'flown' || scenario === 'blocked origin') {
      expect(selectFrame).toHaveBeenCalledExactlyOnceWith(scenario === 'flown' ? 'f4' : 'f1');
      expect(selectFrame).toHaveBeenCalledBefore(openPoint);
      expect(hint).not.toHaveBeenCalled();
    } else {
      expect(selectFrame).not.toHaveBeenCalled();
      expect(hint).toHaveBeenCalledWith('Map time');
    }
    expect(session.briefing().routeAt).toBe(routeAt);
    expect(session.encoded()).toBe(route);
  } finally {
    session.restore(null, false);
    read.mockRestore(); ground.mockRestore();
  }
});

it('keeps a complete route in 3D during a recheck, then replaces it and clears it on close', async () => {
  vi.stubGlobal('HTMLElement', win.HTMLElement);
  const store = createPreviewStore(createStartup('', null, false).initial);
  const session = createRouteSession(routeContext(store, mockMap(root)), { writeUrl: vi.fn() }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null, selectFrame: vi.fn(),
    openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
  });
  try {
    session.restore(encodeRoute(northbound), false);
    const button = host.querySelector<HTMLButtonElement>('.route-3d')!;
    button.click();
    const opened = snowglobeRoute.peek();
    expect(opened?.points).toEqual(northbound);
    store.writer.forecast({ build: departureBuild, selectedFrame: 'f2' });
    await waitFor(() => expect(button.disabled).toBe(true));
    expect(snowglobeRoute.peek()).toBe(opened);
    store.writer.forecast({ build: null, selectedFrame: null });
    session.fromPoint({ lat: 41, lon: 44.7 });
    await waitFor(() => expect(button.disabled).toBe(false));
    expect(snowglobeRoute.peek()?.points).toHaveLength(northbound.length + 1);
    session.restore(null, false);
    expect(snowglobeRoute.peek()).toBeNull();
  } finally {
    session.restore(null, false);
    resetSnowglobeState();
  }
});

it('streams the edited line before terrain and keeps checks busy after the last column arrives', async () => {
  const store = createPreviewStore(createStartup('', null, false).initial);
  store.writer.forecast({ build: departureBuild, selectedFrame: 'f2', timeZone: 'UTC' });
  const cursor = { setData: vi.fn<(fc: GeoJSON.FeatureCollection) => void>() };
  const map = { ...mockMap(root), getSource: (id: string) => id === 'av-route-cursor' ? cursor : undefined };
  const session = createRouteSession(routeContext(store, map), { writeUrl: vi.fn() }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null, selectFrame: vi.fn(),
    openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
  });
  const draw = vi.spyOn(chart, 'RouteProfileChart');
  const latest = () => draw.mock.calls.at(-1)?.[0];
  let release!: () => void, finish!: () => void;
  const terrain = new Promise<void>(resolve => { release = resolve; });
  const checks = new Promise<void>(resolve => { finish = resolve; });
  let edited = false;
  const read = vi.spyOn(RouteForecast.prototype, 'read').mockImplementation(async (_, samples, signal, priority, part) => {
    const values = samples.map(delayedStorm);
    if (edited && part) {
      part(values, new Set(values.keys()));
      await checks;
      signal.throwIfAborted();
    }
    return values;
  });
  const ground = vi.spyOn(routeGround, 'groundEnvelope').mockImplementation(async (points, _, groundAt) => {
    if (edited) await terrain;
    const high = new Float32Array(groundAt.length).fill(500);
    return { high, low: high, mid: high, turnpoints: new Float32Array(points.length).fill(500), failed: false };
  });
  try {
    session.restore(encodeRoute(northbound), false);
    await waitFor(() => expect(latest()?.loading).toBe(false));
    const previous = latest()!.profile.points;
    // A timeline change puts a cursor on the map without a chart scrub.
    store.writer.forecast({ selectedFrame: 'f3' });
    store.writer.intent({ requestedTime: departureBuild.manifest.frames[3]!.validTime });
    expect(cursor.setData.mock.lastCall?.[0].features).toHaveLength(1);
    edited = true;
    session.fromPoint({ lat: 41, lon: 44.7 });
    expect(cursor.setData.mock.lastCall?.[0].features).toHaveLength(0);
    await waitFor(() => {
      const current = latest()!.profile;
      expect(current.points).not.toBe(previous);
      expect(current.values.some(Boolean)).toBe(true);
      expect(current.pending?.size).toBe(0);
      expect(current.ground.every(Number.isNaN)).toBe(true);
      expect(root.querySelector('.route-profile')?.getAttribute('aria-busy')).toBe('true');
      expect(root.querySelector('.route-progress')).not.toBeNull();
      expect(root.querySelector<HTMLButtonElement>('[aria-label="3D view"]')?.disabled).toBe(true);
      expect(root.querySelector('.route-times')?.textContent).toContain('…');
      expect(root.querySelector('.route-verdict')).toBeNull();
    });
    finish();
    await waitFor(() => expect(latest()?.profile.hazardSpans).toBeDefined());
    expect(latest()?.loading).toBe(true);
    release();
    await waitFor(() => expect(latest()?.loading).toBe(false));
    expect(latest()?.profile.ground.every(Number.isFinite)).toBe(true);
    expect(root.querySelector<HTMLButtonElement>('[aria-label="3D view"]')?.disabled).toBe(false);
    expect(root.querySelector('.route-profile')?.getAttribute('aria-busy')).toBe('false');
  } finally {
    finish(); release();
    session.restore(null, false);
    draw.mockRestore(); read.mockRestore(); ground.mockRestore();
  }
});

it('keeps the new profile when an older terrain read finishes and styling changes', async () => {
  const store = createPreviewStore(createStartup('', null, false).initial);
  store.writer.forecast({ build: departureBuild, selectedFrame: 'f2', timeZone: 'UTC' });
  const session = createRouteSession(routeContext(store, mockMap(root)), { writeUrl: vi.fn() }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null, selectFrame: vi.fn(),
    openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
  });
  const draw = vi.spyOn(chart, 'RouteProfileChart');
  const first = deferred<void>();
  const read = vi.spyOn(RouteForecast.prototype, 'read').mockImplementation(async (_, samples) => samples.map(delayedStorm));
  const terrain = vi.spyOn(routeGround, 'groundEnvelope').mockImplementation(async (points, _, groundAt) => {
    const older = points.length === northbound.length;
    if (older) await first.promise; // The terrain source ignores abort.
    const high = new Float32Array(groundAt.length).fill(older ? 100 : 500);
    return { high, low: high, mid: high, turnpoints: new Float32Array(points.length), failed: false };
  });
  try {
    session.restore(encodeRoute(northbound), false);
    await waitFor(() => expect(terrain).toHaveBeenCalledOnce());
    session.fromPoint({ lat: 41, lon: 44.7 });
    expect(terrain.mock.calls[0]![3].aborted).toBe(true);
    await waitFor(() => expect(draw.mock.lastCall?.[0].loading).toBe(false));
    const current = draw.mock.lastCall![0].profile.points;
    expect(current).toHaveLength(northbound.length + 1);
    const foreground = () => read.mock.calls.filter(call => call[4]).length;
    const started = foreground();
    expect(started).toBeGreaterThan(0);
    draw.mockClear();
    first.resolve();
    await terrain.mock.results[0]!.value;
    store.writer.intent({ units: { system: 'imperial' }, theme: 'slate' });
    await waitFor(() => expect(draw.mock.lastCall?.[0].units).toEqual({ system: 'imperial' }));
    for (const [{ profile }] of draw.mock.calls) {
      expect(profile.points).toBe(current);
      expect(profile.ground[0]).toBe(500);
    }
    expect(foreground()).toBe(started);
    expect(terrain).toHaveBeenCalledTimes(2);
  } finally {
    first.resolve();
    session.restore(null, false);
    draw.mockRestore(); read.mockRestore(); terrain.mockRestore();
  }
});

it('maps the latest scenario tap at its storm hour without moving departure', async () => {
  const selectFrame = vi.fn();
  const store = createPreviewStore(createStartup('', null, false).initial);
  store.writer.forecast({ build: departureBuild, selectedFrame: 'f2', timeZone: 'UTC' });
  const ctx = {
    store, aborted: () => false, intent: () => store.view.intent.peek(), state: { routeRun: false },
    services: { api: {}, windCache: {}, forecastScheduler: { fetch: () => new Promise(() => {}) } },
    live: { map: mockMap(root), channels: [], camera: { zoneAt: () => ({ timeZone: 'UTC', fallback: false }) } }
  } as unknown as PreviewContext;
  const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null, selectFrame,
    openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
  });
  const calm = (sample: Parameters<typeof delayedStorm>[0]) => {
    const value = delayedStorm(sample);
    return value && { ...value, windMps: 0 };
  };
  const read = vi.spyOn(RouteForecast.prototype, 'read').mockImplementation(async (_, samples) => samples.map(calm));
  const cached = vi.spyOn(RouteForecast.prototype, 'readIfLoaded').mockImplementation((_, s) => ({ hit: true, value: calm(s) }));
  const ground = vi.spyOn(routeGround, 'groundEnvelope').mockImplementation(async (points, _, groundAt) => {
    const high = new Float32Array(groundAt.length).fill(500);
    return { high, low: high, mid: high, turnpoints: new Float32Array(points.length).fill(500), failed: false };
  });
  try {
    session.restore(encodeRoute(northbound), false, { routeSpeed: 25, routeAt: departureBuild.manifest.frames[0]!.validTime });
    const button = (delay: number) => root.querySelector<HTMLButtonElement>(`[data-scenario=delay${delay}]`)!;
    await waitFor(() => expect(button(60)?.getAttribute('aria-label')).toContain('Storm'));
    selectFrame.mockClear();
    button(30).click();
    button(60).click();
    await waitFor(() => expect(selectFrame).toHaveBeenCalledExactlyOnceWith('f1'));
    expect(root.querySelector('.route-hour-chip')?.getAttribute('aria-pressed')).toBe('true');
  } finally {
    session.restore(null, false);
    read.mockRestore(); cached.mockRestore(); ground.mockRestore();
    vi.unstubAllGlobals();
  }
});

it.each([
  ['suspends an open flight offline at expiry, keeping the route, departure and export until a fresh run', 'expiry'],
  ['waits for the causal scan at km 7 and keeps its storm when selected', 'scan'],
  ['recovers background packs when shown without reloading the selected flight', 'pack'],
  ['recomputes the row after terrain recovers on another departure', 'terrain']
])('%s', async (_, scenario) => {
  const store = createPreviewStore(createStartup('', null, false).initial);
  store.writer.forecast({ build: departureBuild, selectedFrame: 'f2', timeZone: 'UTC' });
  const ctx = {
    store, aborted: () => false, intent: () => store.view.intent.peek(), state: { routeRun: false },
    services: { api: {}, windCache: {}, forecastScheduler: { fetch: () => new Promise(() => {}) } },
    live: { map: mockMap(root), channels: [], camera: { zoneAt: () => ({ timeZone: 'UTC', fallback: false }) } }
  } as unknown as PreviewContext;
  const writeUrl = vi.fn(), selectFrame = vi.fn();
  const session = createRouteSession(ctx, { writeUrl }, {
    root, hint: vi.fn(), snap: () => null, launch: () => null, selectFrame,
    openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
  });
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  let waiting = false, missing = scenario === 'terrain' || scenario === 'pack';
  const read = vi.spyOn(RouteForecast.prototype, 'read').mockImplementation(async (_, samples, signal, priority, _part, lost) => {
    if (scenario === 'pack' && missing && priority === 'background') {
      lost!.add('lost');
      return samples.map(() => null);
    }
    if ((scenario === 'scan' || scenario === 'expiry') && priority === 'background' && samples.length > 1 && samples[0]!.atM > 0) {
      waiting = true;
      await gate;
      if (scenario !== 'expiry') signal.throwIfAborted();
    }
    return samples.map(delayedStorm);
  });
  const terrain = vi.spyOn(routeGround, 'groundEnvelope').mockImplementation(async (points, _, groundAt) => {
    const failed = scenario === 'terrain' && missing;
    const high = new Float32Array(groundAt.length).fill(failed ? NaN : 500);
    return { high, low: high, mid: high, turnpoints: new Float32Array(points.length).fill(500), failed };
  });
  const first = () => root.querySelector<HTMLButtonElement>('.route-hour-chip')!;
  try {
    session.restore(encodeRoute(northbound), false);
    if (missing) {
      const other = () => root.querySelectorAll<HTMLButtonElement>('.route-hour-chip')[3]!;
      await waitFor(() => expect(other().dataset.condition).toBe('none'));
      missing = false;
      if (scenario === 'terrain') first().click();
      else document.dispatchEvent(new win.Event('visibilitychange') as unknown as Event);
      await waitFor(() => expect(other().dataset.condition).toBe('good'));
      expect(terrain).toHaveBeenCalledTimes(scenario === 'terrain' ? 2 : 1);
      return;
    }
    await waitFor(() => expect(waiting).toBe(true));
    expect(first().getAttribute('aria-busy')).toBe('true');
    expect(first().hasAttribute('data-condition')).toBe(false);
    if (scenario === 'expiry') {
      const briefing = session.briefing(), chip = first(), calls = read.mock.calls.length;
      const download = vi.spyOn(routeExport, 'download').mockImplementation(() => {});
      const ground = vi.spyOn(routeGround, 'groundAlong').mockRejectedValue(new Error('offline'));
      try {
        expect(root.querySelector('.route-times')).not.toBeNull();
        Object.defineProperty(win.navigator, 'onLine', { value: false });
        store.writer.forecast({ expired: true });
        ctx.live.channels[0]!.clear();
        chip.click();
        document.dispatchEvent(new win.Event('visibilitychange') as unknown as Event);
        resume();
        expect(read.mock.calls.at(-1)![2].aborted).toBe(true);
        await waitFor(() => expect(root.querySelector('.route-times,.route-verdict,.route-hour-chip,.route-sensitivity,.route-progress')).toBeNull());
        expect(selectFrame).not.toHaveBeenCalled();
        expect(writeUrl).not.toHaveBeenCalled();
        expect(session.briefing()).toEqual(briefing);
        expect(session.encoded()).toBe(encodeRoute(northbound));
        [...root.querySelectorAll('button')].find(button => button.textContent === '.xctsk')!.click();
        await waitFor(() => expect(download).toHaveBeenCalledOnce());
        expect(JSON.parse(download.mock.calls[0]![0].text).turnpoints).toMatchObject(northbound.map(() => ({ waypoint: { altSmoothed: 500 } })));
        expect(ground).not.toHaveBeenCalled();
        session.fromPoint({ lat: 41, lon: 44.7 });
        expect(session.encoded()).not.toBe(encodeRoute(northbound));
        await waitFor(() => expect(root.querySelector<HTMLButtonElement>('[aria-label="Undo"]')!.disabled).toBe(false));
        root.querySelector<HTMLButtonElement>('[aria-label="Undo"]')!.click();
        expect(session.encoded()).toBe(encodeRoute(northbound));
        expect(read).toHaveBeenCalledTimes(calls);
        const build = { ...departureBuild, manifest: { ...departureBuild.manifest, buildId: 'fresh' } };
        store.writer.forecast({ build, selectedFrame: 'f3', expired: false });
        await waitFor(() => expect(root.querySelector('.route-times')).not.toBeNull());
        expect(read.mock.calls.at(-1)![0]).toBe(build);
        expect(session.briefing()).toEqual(briefing);
      } finally { download.mockRestore(); ground.mockRestore(); }
      return;
    }
    resume();
    await waitFor(() => expect(first().dataset.condition).toBe('hazard'));
    expect(first().getAttribute('aria-pressed')).toBe('false');
    first().click();
    await waitFor(() => {
      expect(first().getAttribute('aria-pressed')).toBe('true');
      expect(first().dataset.condition).toBe('hazard');
    });
  } finally {
    resume();
    session.restore(null, false);
    read.mockRestore();
    terrain.mockRestore();
  }
});

describe('route planner parent warnings and known hazards across pack failures (#862)', () => {
  it('suppresses workable-lift badge/chip when parent gust warning arrives while keeping child climb inspectable, and preserves child storm headline on pack failure', async () => {

    const baseValue = (over: Partial<RouteSampleValues> = {}): RouteSampleValues => ({
      covered: true, noLift: false, night: false, liftMslM: 2400, liftAglM: 1900, climbMps: 2.0, cloudBaseM: null,
      overdeveloped: false, lowCloud: false, thermalTopM: null, lclM: null, wStarMps: 2.5, windFromDeg: null, windMps: null,
      hazard: null, advisories: [], surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null, ...over
    });

    const start = Date.parse('2026-03-30T10:00:00Z');
    const frames = Array.from({ length: 6 }, (_, h) => {
      const validTime = new Date(start + h * HOUR).toISOString();
      return { id: `f${h}`, validTime, intervalStart: new Date(start + (h - 1) * HOUR).toISOString(), intervalEnd: validTime };
    });
    const wrfBuild = fixtureBuild({ model: 'av-wrf', buildId: '20260330T060000Z-00000000-0000-4000-8000-000000000862', frames, layers: ['usable-lift-msl'] });
    wrfBuild.manifest.source = { ...wrfBuild.manifest.source, forcingModel: 'rrfs', forcingCycle: '2026-03-30T06:00:00Z' };

    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build: wrfBuild, selectedFrame: 'f2', timeZone: 'UTC' });

    let latestReading: GeoJSON.Feature[] = [];
    const readingSource = { setData: vi.fn((fc: GeoJSON.FeatureCollection) => { latestReading = fc.features; }) };
    const map = {
      ...mockMap(root),
      getSource: (id: string) => id === 'av-route-reading' ? readingSource : undefined
    };
    const ctx = {
      store, aborted: () => false, intent: () => store.view.intent.peek(), state: { routeRun: false },
      services: { api: { routePack: () => new Promise(() => {}) }, windCache: {}, forecastScheduler: { fetch: () => new Promise(() => {}) } },
      live: { map, channels: [], camera: { zoneAt: () => ({ timeZone: 'UTC', fallback: false }) } }
    } as unknown as PreviewContext;

    const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
      root, hint: vi.fn(), snap: () => null, launch: () => null, selectFrame: vi.fn(),
      openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });

    let scenario: 'parent-gust' | 'storm-pack-fail' = 'parent-gust';
    let timedOut = false;
    const readSpy = vi.spyOn(RouteForecast.prototype, 'read').mockImplementation(async (_build, samples, _signal, _priority, _part, lost) => {
      if (scenario === 'storm-pack-fail') {
        lost?.add('unrelated-pack');
        return samples.map((_, i) => i === 0 ? baseValue({ hazard: 'storm' }) : null);
      }
      return samples.map(() => baseValue());
    });
    const groundSpy = vi.spyOn(routeGround, 'groundEnvelope').mockImplementation(async (points, _cumulative, groundAt) => ({
      high: new Float32Array(groundAt.length).fill(500),
      low: new Float32Array(groundAt.length).fill(500),
      mid: new Float32Array(groundAt.length).fill(500),
      turnpoints: new Float32Array(points.length).fill(500),
      failed: false
    }));
    const parentSpy = vi.spyOn(routeParents, 'readParent').mockImplementation(async (_api, _child, locations, _signal, _invalidate, _pack, onTimeout) => {
      if (scenario !== 'parent-gust') return [];
      if (timedOut) onTimeout?.();
      const f2Ms = Date.parse(frames[2]!.validTime);
      return locations.map(loc => loc.validMs === f2Ms ? ({
        model: 'RRFS', child: 'WRF', forcing: '2026-03-30T06:00:00Z', cycle: '2026-03-30T06:00:00Z', exactForcing: true,
        gustType: 'Max gust', state: 'warning' as const,
        assessment: {
          status: 'hazard' as const, stars: null, factor: 'gusts' as const, limit: 'gusts' as const,
          hazards: [{ id: 'gusts' as const }], advisories: [], missing: [], windChecks: 'read' as const, lowCloud: false, boundaryIncomplete: false, hazardInputs: 'read' as const,
          gust: { state: 'value' as const, kmh: 37 }, rain: { state: 'value' as const, mmPerHour: 0 },
          cape: { state: 'value' as const, jkg: 50 }, stormLevel: { kind: 'level' as const, level: 0 as const }
        }
      }) : ({
        model: 'RRFS', child: 'WRF', forcing: '2026-03-30T06:00:00Z', cycle: '2026-03-30T06:00:00Z', exactForcing: true,
        gustType: 'Max gust', state: 'clear' as const, assessment: null
      }));
    });

    try {
      // 1. Calm nested WRF child + exact-hour RRFS parent gust warning -> hazard badge & chip, child climb kept on map.
      session.restore(encodeRoute([{ lat: 40.4, lon: 44.7 }, { lat: 40.5, lon: 44.7 }]), false);
      await waitFor(() => {
        const badge = root.querySelector<HTMLElement>('.route-verdict');
        expect(badge?.dataset.tone).toBe('hazard');
        expect(badge?.getAttribute('title')).toBe('RRFS Gusts');
      });
      await waitFor(() => {
        const selectedChip = root.querySelector<HTMLButtonElement>('.route-hour-chip[aria-pressed="true"]');
        expect(selectedChip?.dataset.condition).toBe('hazard');
        expect(selectedChip?.getAttribute('aria-label')).not.toContain('workable lift');
      });
      const lineProps = latestReading.filter(f => f.geometry.type === 'LineString').map(f => f.properties);
      expect(lineProps).toEqual([
        { colour: climbBandForNet(2.0)!.color, dash: false },
        { dash: true, over: true }
      ]);

      // Switching to the next departure hour (f3, clear parent) must preserve f2's confirmed parent-hazard chip.
      const chips = () => [...root.querySelectorAll<HTMLButtonElement>('.route-hour-chip')];
      const f2Index = chips().findIndex(c => c.getAttribute('aria-pressed') === 'true');
      expect(f2Index).toBeGreaterThanOrEqual(0);
      chips()[f2Index + 1]!.click();
      await waitFor(() => {
        expect(chips()[f2Index + 1]!.getAttribute('aria-pressed')).toBe('true');
        expect(chips()[f2Index + 1]!.dataset.condition).toBe('good');
        expect(chips()[f2Index]!.dataset.condition).toBe('hazard');
      });

      // A late parent page cannot erase the warning from an earlier page. A retry can recover it.
      timedOut = true;
      chips()[f2Index]!.click();
      await waitFor(() => {
        expect(root.querySelector('.route-verdict')?.getAttribute('title')).toBe('RRFS Gusts');
        expect(chips()[f2Index]!.dataset.condition).toBe('hazard');
        expect(root.querySelector('.route-retry')).not.toBeNull();
      });
      timedOut = false;
      root.querySelector<HTMLButtonElement>('.route-retry')!.click();
      await waitFor(() => {
        expect(root.querySelector('.route-retry')).toBeNull();
        expect(root.querySelector('.route-verdict')?.getAttribute('title')).toBe('RRFS Gusts');
      });

      // 2. Known child storm + unrelated failed pack -> Storm headline survives alongside retry button.
      scenario = 'storm-pack-fail';
      session.restore(encodeRoute([{ lat: 40.4, lon: 44.7 }, { lat: 40.55, lon: 44.7 }]), false);
      await waitFor(() => {
        const badge = root.querySelector<HTMLElement>('.route-verdict');
        expect(badge?.dataset.tone).toBe('hazard');
        expect(badge?.getAttribute('title')).toBe('Storm');
        expect(root.querySelector('.route-retry')).not.toBeNull();
      });
    } finally {
      session.restore(null, false);
      readSpy.mockRestore();
      groundSpy.mockRestore();
      parentSpy.mockRestore();
    }
  });

  it('highlights + Add tool on first-run seed line (sheet: peek) until first edit, and steps departure by ±15m', async () => {
    vi.stubGlobal('localStorage', win.localStorage);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1; });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    const build = makeBuild('gfs', '2026-03-30T08:00:00Z', 12, '20260330T080000Z-00000000-0000-4000-8000-000000000010');
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build, selectedFrame: 'h4', timeZone: 'UTC' });
    const routePack = vi.fn(() => new Promise<never>(() => {}));
    const readSpy = vi.spyOn(RouteForecast.prototype, 'read').mockImplementation(async (_b, samples) =>
      samples.map(() => ({ ...routeSampleValues({ layers: {} }), covered: true, hazard: null, liftMslM: 2200, liftAglM: 1700, climbMps: 2, wStarMps: 2.5 })));
    const groundSpy = vi.spyOn(routeGround, 'groundEnvelope').mockImplementation(async (pts, _cum, groundAt) => ({
      high: new Float32Array(groundAt.length).fill(500),
      low: new Float32Array(groundAt.length).fill(500),
      mid: new Float32Array(groundAt.length).fill(500),
      turnpoints: new Float32Array(pts.length).fill(500),
      failed: false
    }));

    const ctx = {
      store, aborted: () => false, intent: () => store.view.intent.peek(), state: { routeRun: false },
      services: { api: { routePack }, windCache: {}, forecastScheduler: { fetch: () => new Promise(() => {}) } },
      live: { map: mockMap(root), channels: [], camera: { zoneAt: () => ({ timeZone: 'UTC', fallback: false }) } }
    } as unknown as PreviewContext;
    const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
      root, hint: vi.fn(), snap: () => null, launch: () => ({ lat: 45, lon: 8, name: 'Seed Launch' }),
      selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });

    try {
      // First run opens with 2-point seed line, sheet="peek", and + Add tool highlighted.
      session.toggle();
      expect(root.querySelector<HTMLElement>('#route-strip')?.dataset.sheet).toBe('peek');
      const addBtn = () => root.querySelector<HTMLButtonElement>('[aria-label="Add turnpoints"]')!;
      expect(addBtn().hasAttribute('data-highlight')).toBe(true);

      // Expand sheet to half and wait for profile to settle, then step start time +15m.
      root.querySelector<HTMLButtonElement>('.route-summary')!.click();
      await waitFor(() => expect(root.querySelector<HTMLButtonElement>('[aria-label="15 minutes later"]')).not.toBeNull());
      const beforeAt = Date.parse(session.briefing().routeAt!);
      root.querySelector<HTMLButtonElement>('[aria-label="15 minutes later"]')!.click();
      expect(Date.parse(session.briefing().routeAt!)).toBe(beforeAt + 15 * 60_000);
      expect(routePack).not.toHaveBeenCalled();

      // First edit clears the + highlight and persists av.route.edited so a subsequent fresh route doesn't re-highlight.
      session.fromPoint({ lat: 0.1, lon: 0.1 });
      await waitFor(() => expect(addBtn().hasAttribute('data-highlight')).toBe(false));
      session.toggle();
      win.localStorage.removeItem('av.route.saved');
      session.toggle();
      expect(addBtn().hasAttribute('data-highlight')).toBe(false);
    } finally {
      session.restore(null, false);
      readSpy.mockRestore();
      groundSpy.mockRestore();
    }
  });

  it('withholds favorable chips while parent checks run, then caps only those crossing the warning (#931)', async () => {

    const baseValue = (over: Partial<RouteSampleValues> = {}): RouteSampleValues => ({
      covered: true, noLift: false, night: false, liftMslM: 2400, liftAglM: 1900, climbMps: 2.0, cloudBaseM: null,
      overdeveloped: false, lowCloud: false, thermalTopM: null, lclM: null, wStarMps: 2.5, windFromDeg: null, windMps: null,
      hazard: null, advisories: [], surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null, ...over
    });

    // 6 daylight UTC frames (08:00..13:00Z) inside the fixture grid at (40.4, 44.7); ~11 km route at 20 km/h (~33 min flight).
    // Selected f2 (10:00Z) crosses f2 and f3 (11:00Z). Background f3 starts in f3; earlier f0 (08:00Z) stays in f0..f1.
    const start = Date.parse('2026-03-30T08:00:00Z');
    const frames = Array.from({ length: 6 }, (_, h) => {
      const validTime = new Date(start + h * HOUR).toISOString();
      return { id: `f${h}`, validTime, intervalStart: new Date(start + (h - 1) * HOUR).toISOString(), intervalEnd: validTime };
    });
    const wrfBuild = fixtureBuild({ model: 'av-wrf', buildId: '20260330T060000Z-00000000-0000-4000-8000-000000000931', frames, layers: ['usable-lift-msl'] });
    wrfBuild.manifest.source = { ...wrfBuild.manifest.source, forcingModel: 'rrfs', forcingCycle: '2026-03-30T06:00:00Z' };

    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build: wrfBuild, selectedFrame: 'f2', timeZone: 'UTC' });

    const ctx = {
      store, aborted: () => false, intent: () => store.view.intent.peek(), state: { routeRun: false },
      services: { api: { routePack: () => new Promise(() => {}) }, windCache: {}, forecastScheduler: { fetch: () => new Promise(() => {}) } },
      live: { map: mockMap(root), channels: [], camera: { zoneAt: () => ({ timeZone: 'UTC', fallback: false }) } }
    } as unknown as PreviewContext;

    const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
      root, hint: vi.fn(), snap: () => null, launch: () => null, selectFrame: vi.fn(),
      openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });

    const readSpy = vi.spyOn(RouteForecast.prototype, 'read').mockImplementation(async (_build, samples) => samples.map(() => baseValue()));
    const readIfLoadedSpy = vi.spyOn(RouteForecast.prototype, 'readIfLoaded').mockImplementation(() => ({ hit: true, value: baseValue() }));
    const groundSpy = vi.spyOn(routeGround, 'groundEnvelope').mockImplementation(async (points, _cumulative, groundAt) => ({
      high: new Float32Array(groundAt.length).fill(500),
      low: new Float32Array(groundAt.length).fill(500),
      mid: new Float32Array(groundAt.length).fill(500),
      turnpoints: new Float32Array(points.length).fill(500),
      failed: false
    }));

    type ParentLocations = Parameters<typeof routeParents.readParent>[2];
    let resolveParent: ((locations: ParentLocations) => void) | null = null;
    const parentSpy = vi.spyOn(routeParents, 'readParent').mockImplementation((_api, _child, locations) =>
      new Promise(resolve => {
        resolveParent = () => {
          const f3Ms = Date.parse(frames[3]!.validTime);
          resolve(locations.map(loc => loc.validMs === f3Ms ? ({
            model: 'RRFS', child: 'WRF', forcing: '2026-03-30T06:00:00Z', cycle: '2026-03-30T06:00:00Z', exactForcing: true,
            gustType: 'Max gust', state: 'warning' as const,
            assessment: {
              status: 'hazard' as const, stars: null, factor: 'storm' as const, limit: 'storm' as const,
              hazards: [{ id: 'storm' as const, level: 2 as const }], advisories: [], missing: [], windChecks: 'read' as const, lowCloud: false, boundaryIncomplete: false, hazardInputs: 'read' as const,
              gust: { state: 'value' as const, kmh: 25 }, rain: { state: 'value' as const, mmPerHour: 15 },
              cape: { state: 'value' as const, jkg: 1200 }, stormLevel: { kind: 'level' as const, level: 2 as const }
            }
          }) : ({
            model: 'RRFS', child: 'WRF', forcing: '2026-03-30T06:00:00Z', cycle: '2026-03-30T06:00:00Z', exactForcing: true,
            gustType: 'Max gust', state: 'clear' as const, assessment: null
          })));
        };
      })
    );

    parentSpy.mockImplementationOnce((_api, _child, _locations, _signal, _invalidate, _pack, onTimeout) =>
      new Promise(resolve => {
        resolveParent = () => { onTimeout?.(); resolve([]); };
      }));
    try {
      session.restore(encodeRoute([{ lat: 40.4, lon: 44.7 }, { lat: 40.5, lon: 44.7 }]), false);
      const chips = () => [...root.querySelectorAll<HTMLButtonElement>('.route-hour-chip')];

      // A child-only answer cannot declare a good hour while a parent warning is outstanding.
      await waitFor(() => {
        expect(root.querySelector('.route-profile')?.getAttribute('aria-busy')).toBe('true');
        expect(root.querySelector('.route-verdict')).toBeNull();
        expect(chips().every(c => !c.dataset.condition)).toBe(true);
        expect(resolveParent).not.toBeNull();
      });

      // A timeout still cannot turn a child-only reading into a favorable chip or preview.
      resolveParent!([]);
      await waitFor(() => {
        expect(root.querySelector('.route-retry')).not.toBeNull();
        expect(root.querySelector('.route-verdict')).toBeNull();
        expect(chips()[2]!.dataset.condition).toBe('none');
        expect(chips()[3]!.dataset.condition).toBe('none');
        expect(root.querySelector<HTMLButtonElement>('[data-scenario="delay30"]')?.disabled).toBe(true);
      });
      // Retry finds a storm on f3 (11:00Z).
      resolveParent = null;
      root.querySelector<HTMLButtonElement>('.route-retry')!.click();
      await waitFor(() => expect(resolveParent).not.toBeNull());
      resolveParent!([]);

      // 3. Selected f2 chip, background f3 chip (crosses f3), and +30m pill turn hazard; earlier f0 chip stays good.
      await waitFor(() => {
        expect(root.querySelector('.route-profile')?.getAttribute('aria-busy')).toBe('false');
        expect(chips()[2]!.getAttribute('aria-pressed')).toBe('true');
        expect(chips()[2]!.dataset.condition).toBe('hazard');
        expect(chips()[3]!.dataset.condition).toBe('hazard');
        expect(chips()[3]!.getAttribute('aria-label')).toContain('hazard');
        expect(chips()[0]!.dataset.condition).toBe('good');
        const delay30 = root.querySelector<HTMLButtonElement>('.route-sens-pill[data-scenario="delay30"]');
        expect(delay30?.dataset.tone).toBe('hazard');
        expect(delay30?.getAttribute('aria-label')).toBe('Preview +30m: RRFS Storm');
      });
    } finally {
      session.restore(null, false);
      readSpy.mockRestore();
      readIfLoadedSpy.mockRestore();
      groundSpy.mockRestore();
      parentSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('pushes exactly one history entry on first toggle() with no saved route (UX-01)', () => {
    const stack: { search: string; state: unknown }[] = [
      { search: '?model=gfs', state: { avView: { kind: 'map' } } }
    ];
    let index = 0;
    let pushCount = 0;
    const location = {
      pathname: '/',
      get search() { return stack[index]!.search; },
      set search(value: string) { stack[index]!.search = value; }
    };
    vi.stubGlobal('window', { location, history: { get state() { return stack[index]!.state; } } });
    vi.stubGlobal('localStorage', win.localStorage);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1; });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    const build = makeBuild('gfs', '2026-03-30T08:00:00Z', 12, '20260330T080000Z-00000000-0000-4000-8000-000000000933');
    const startup = createStartup(location.search, null, false);
    const store = createPreviewStore(startup.initial);
    store.writer.forecast({ build, selectedFrame: 'h4', timeZone: 'UTC', mapReady: true });

    const history = createHistoryController({
      pathname: () => '/',
      search: () => stack[index]!.search,
      state: () => stack[index]!.state,
      push: (url, data) => {
        pushCount++;
        stack.splice(index + 1);
        stack.push({ search: new URL(url, 'https://preview.test').search, state: data });
        index = stack.length - 1;
      },
      replace: (url, data) => {
        stack[index] = { search: new URL(url, 'https://preview.test').search, state: data };
      }
    }, false);

    const readSpy = vi.spyOn(RouteForecast.prototype, 'read').mockImplementation(() => new Promise(() => {}));
    const groundSpy = vi.spyOn(routeGround, 'groundEnvelope').mockImplementation(() => new Promise(() => {}));

    const map = { ...mockMap(root), getCenter: () => ({ lat: 45, lng: 8 }) };
    const live: Record<string, unknown> = {
      map, channels: [], camera: { zoneAt: () => ({ timeZone: 'UTC', fallback: false }) }
    };
    const ctx = {
      store, startup, history, live,
      aborted: () => false,
      build: () => store.view.forecast.peek().build,
      forecast: () => store.view.forecast.peek(),
      intent: () => store.view.intent.peek(),
      selectedFrame: () => store.view.forecast.peek().selectedFrame,
      state: { routeRun: false, urlReady: true, pending: null, outlook: null },
      services: { api: { routePack: () => new Promise(() => {}) }, windCache: {}, forecastScheduler: { fetch: () => new Promise(() => {}) } }
    } as unknown as PreviewContext;
    const ops = {} as PreviewOps;
    Object.assign(ops, createUrlWiring(ctx, ops));

    const session = createRouteSession(ctx, ops, {
      root, hint: vi.fn(), snap: () => null, launch: () => ({ lat: 45, lon: 8, name: 'Seed Launch' }),
      selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });
    live.route = session;

    try {
      session.toggle();
      expect(pushCount).toBe(1);
      expect(stack).toHaveLength(2);
      expect(stack[0]!.state).toEqual({ avView: { kind: 'map' } });
      expect(new URLSearchParams(stack[0]!.search).has('route')).toBe(false);
      expect(stack[1]!.state).toEqual({ avView: { kind: 'route', encoded: session.encoded() } });
      expect(new URLSearchParams(stack[1]!.search).get('route')).toBe(session.encoded());
    } finally {
      session.restore(null, false);
      readSpy.mockRestore();
      groundSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('carries speed mode through first restore, restoreBriefing and URL updates without clobbering stored Ground (#939)', () => {
    win.localStorage.setItem('av.route.speedMode', 'ground');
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
    vi.stubGlobal('localStorage', win.localStorage);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1; });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    const build = makeBuild('gfs', '2026-03-30T08:00:00Z', 12, '20260330T080000Z-00000000-0000-4000-8000-000000000939');
    const startup = createStartup(location.search, null, false);
    const store = createPreviewStore(startup.initial);
    store.writer.forecast({ build, selectedFrame: 'h4', timeZone: 'UTC', mapReady: true });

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

    const readSpy = vi.spyOn(RouteForecast.prototype, 'read').mockImplementation(() => new Promise(() => {}));
    const groundSpy = vi.spyOn(routeGround, 'groundEnvelope').mockImplementation(() => new Promise(() => {}));

    const map = { ...mockMap(root), getCenter: () => ({ lat: 45, lng: 8 }) };
    const live: Record<string, unknown> = {
      map, channels: [], camera: { zoneAt: () => ({ timeZone: 'UTC', fallback: false }) }
    };
    const ctx = {
      store, startup, history, live,
      aborted: () => false,
      build: () => store.view.forecast.peek().build,
      forecast: () => store.view.forecast.peek(),
      intent: () => store.view.intent.peek(),
      selectedFrame: () => store.view.forecast.peek().selectedFrame,
      state: { routeRun: false, urlReady: true, pending: null, outlook: null },
      services: { api: { routePack: () => new Promise(() => {}) }, windCache: {}, forecastScheduler: { fetch: () => new Promise(() => {}) } }
    } as unknown as PreviewContext;
    const ops = {} as PreviewOps;
    Object.assign(ops, createUrlWiring(ctx, ops));

    const session = createRouteSession(ctx, ops, {
      root, hint: vi.fn(), snap: () => null, launch: () => null,
      selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });
    live.route = session;

    const encoded = encodeRoute([{ lat: 45, lon: 8 }, { lat: 45.3, lon: 8.3 }]);
    const modeButton = (label: 'Air' | 'Ground') =>
      [...root.querySelectorAll<HTMLButtonElement>('.route-speed-mode button')].find(b => b.textContent === label)!;

    try {
      // 1. First restore() with stored Ground and an air briefing sets air without overwriting localStorage.
      session.restore(encoded, false, { routeSpeed: 36, routeSpeedMode: 'air' });
      expect(session.briefing()).toMatchObject({ routeSpeed: 36, routeSpeedMode: 'air' });
      expect(modeButton('Air').getAttribute('aria-pressed')).toBe('true');
      expect(win.localStorage.getItem('av.route.speedMode')).toBe('ground');

      // 2. Switching to Ground with no other edit writes a URL with routeMode=ground.
      modeButton('Ground').click();
      expect(session.briefing().routeSpeedMode).toBe('ground');
      expect(win.localStorage.getItem('av.route.speedMode')).toBe('ground');
      expect(new URLSearchParams(stack[index]!.search).get('routeMode')).toBe('ground');

      // 3. restoreBriefing() (same encoded route) with air sets air and leaves stored Ground intact.
      session.restore(encoded, false, { routeSpeed: 36, routeSpeedMode: 'air' });
      expect(session.briefing()).toMatchObject({ routeSpeed: 36, routeSpeedMode: 'air' });
      expect(modeButton('Air').getAttribute('aria-pressed')).toBe('true');
      expect(win.localStorage.getItem('av.route.speedMode')).toBe('ground');

      // 4. Closing and restoring a briefing without routeSpeed keeps the stored Ground mode.
      session.restore(null, false);
      session.restore(encoded, false, {});
      expect(session.briefing().routeSpeedMode).toBe('ground');
      expect(modeButton('Ground').getAttribute('aria-pressed')).toBe('true');

      // 5. Restoring a briefing with routeSpeed but no routeSpeedMode reads as air and leaves stored Ground intact.
      session.restore(encoded, false, { routeSpeed: 28 });
      expect(session.briefing()).toMatchObject({ routeSpeed: 28, routeSpeedMode: 'air' });
      expect(win.localStorage.getItem('av.route.speedMode')).toBe('ground');
    } finally {
      session.restore(null, false);
      readSpy.mockRestore();
      groundSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('skips sensitivity evaluation in Wave mode when waveAvailable, but keeps it when falling back to XC (RT-10)', async () => {
    win.localStorage.setItem('av.route.sheet', 'half');
    vi.stubGlobal('localStorage', win.localStorage);
    vi.stubGlobal('Node', win.Node);
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(0); return 1; });
    vi.stubGlobal('cancelAnimationFrame', vi.fn());

    const baseBuild = makeBuild('icon-eu', '2026-03-30T08:00:00Z', 8, '20260330T080000Z-00000000-0000-4000-8000-000000000945');
    const waveBuild: typeof baseBuild = {
      ...baseBuild,
      manifest: {
        ...baseBuild.manifest,
        surfaces: [
          {
            ...baseBuild.manifest.surfaces[0]!,
            kind: 'native',
            profiles: { format: 'native-column-profile-v1', blockSize: 16, levelCount: 40, recordBytes: 568, coverageHash: '0', blockCount: 1, storedCells: 1, groups: [] }
          }
        ]
      }
    };
    const plainBuild = makeBuild('gfs', '2026-03-30T08:00:00Z', 8, '20260330T080000Z-00000000-0000-4000-8000-000000000946');

    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build: waveBuild, selectedFrame: 'h2', timeZone: 'UTC', mapReady: true });

    const sampleValue: RouteSampleValues = {
      covered: true, noLift: false, night: false, liftMslM: 2400, liftAglM: 1400, climbMps: 2.0, cloudBaseM: null,
      overdeveloped: false, lowCloud: false, thermalTopM: null, lclM: null, wStarMps: 2.5, windFromDeg: 270, windMps: 3,
      hazard: null, advisories: [], surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null
    };
    const readSpy = vi.spyOn(RouteForecast.prototype, 'read').mockImplementation(async (_build, samples) => samples.map(() => sampleValue));
    // Integration also consults readIfLoaded. Count scenario work independently.
    const scenarios = vi.spyOn(sensitivity, 'evaluateSensitivity');
    const readIfLoadedSpy = vi.spyOn(RouteForecast.prototype, 'readIfLoaded').mockImplementation(() => ({ hit: true, value: sampleValue }));
    const groundSpy = vi.spyOn(routeGround, 'groundEnvelope').mockImplementation(async (pts, _cum, groundAt) => ({
      high: new Float32Array(groundAt.length).fill(1000),
      low: new Float32Array(groundAt.length).fill(1000),
      mid: new Float32Array(groundAt.length).fill(1000),
      turnpoints: new Float32Array(pts.length).fill(1000),
      failed: false
    }));

    const map = { ...mockMap(root), getCenter: () => ({ lat: 45, lng: 8 }) };
    const ctx = {
      store, aborted: () => false, intent: () => store.view.intent.peek(), state: { routeRun: false },
      services: { api: {}, windCache: {}, forecastScheduler: { fetch: () => new Promise(() => {}) } },
      live: { map, channels: [], camera: { zoneAt: () => ({ timeZone: 'UTC', fallback: false }) } }
    } as unknown as PreviewContext;
    const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
      root, hint: vi.fn(), snap: () => null, launch: () => null,
      selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });

    const encoded = encodeRoute([{ lat: 45, lon: 8 }, { lat: 45.2, lon: 8.2 }]);
    try {
      session.restore(encoded, false, {});
      await waitFor(() => expect(scenarios).toHaveBeenCalled());

      // Switch to Wave mode on a native-profile build: sensitivity must stop evaluating on hour/profile updates.
      const waveBtn = [...root.querySelectorAll<HTMLButtonElement>('.route-mode button')].find(b => b.textContent === 'Wave')!;
      waveBtn.click();
      scenarios.mockClear();

      // Trigger a new profile + hourScores publish while in Wave mode.
      const beforeReads = readSpy.mock.calls.length;
      const chip = root.querySelectorAll<HTMLButtonElement>('.route-hour-chip')[3];
      chip?.click();
      await waitFor(() => expect(readSpy.mock.calls.length).toBeGreaterThan(beforeReads));
      expect(scenarios).not.toHaveBeenCalled();

      // Switch to a build without native profiles: mode is still 'wave', but waveAvailable is false so strip falls back to XC and evaluates sensitivity.
      store.writer.forecast({ build: plainBuild, selectedFrame: 'h2' });
      await waitFor(() => expect(scenarios).toHaveBeenCalled());
      expect(root.querySelector('.route-sensitivity')).not.toBeNull();
    } finally {
      session.restore(null, false);
      scenarios.mockRestore();
      readIfLoadedSpy.mockRestore();
      readSpy.mockRestore();
      groundSpy.mockRestore();
      vi.unstubAllGlobals();
    }
  });

  it('skips fitBounds on hand-off when all turnpoints sit inside the free area and pads for the right rail otherwise (#1090)', () => {
    vi.stubGlobal('Node', win.Node);
    vi.stubGlobal('requestAnimationFrame', win.requestAnimationFrame.bind(win));
    vi.stubGlobal('cancelAnimationFrame', win.cancelAnimationFrame.bind(win));
    root.innerHTML = '<div id="topbar"></div><aside id="right-rail"></aside><div id="route-host"></div>';
    root.getBoundingClientRect = () => ({ left: 0, top: 0, right: 390, bottom: 844, width: 390, height: 844, x: 0, y: 0, toJSON: () => ({}) });
    root.querySelector('#topbar')!.getBoundingClientRect = () => ({ left: 0, top: 0, right: 390, bottom: 56, width: 390, height: 56, x: 0, y: 0, toJSON: () => ({}) });
    root.querySelector('#right-rail')!.getBoundingClientRect = () => ({ left: 326, top: 60, right: 378, bottom: 260, width: 52, height: 200, x: 326, y: 60, toJSON: () => ({}) });
    const store = createPreviewStore(createStartup('', null, false).initial);
    const fit = vi.fn();
    const map = {
      ...mockMap(root),
      fitBounds: fit,
      getZoom: () => 10,
      project: ([lon, lat]: [number, number]) => ({ x: (lon - 6) * 2000, y: (46 - lat) * 2000 })
    };
    const ctx = {
      store, aborted: () => false, intent: () => store.view.intent.peek(), state: { routeRun: false },
      services: { api: {}, windCache: {}, forecastScheduler: {} },
      live: { map, channels: [] }
    } as unknown as PreviewContext;
    const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
      root, hint: vi.fn(), snap: () => null, launch: () => null,
      selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });
    try {
      // Both points project to (120, 200) and (220, 260): well inside freeArea (left:40, top:96, right:286, bottom:482).
      const inside = encodeRoute([{ lat: 45.9, lon: 6.06 }, { lat: 45.87, lon: 6.11 }]);
      session.restore(inside, true, { routeSpeed: 36, routeSpeedMode: 'air' }, () => true);
      expect(fit).not.toHaveBeenCalled();
      session.restore(null, false);

      // Start point projects to x=310, inside the right rail's padded margin (> 326 - 40 = 286).
      const clipped = encodeRoute([{ lat: 45.9, lon: 6.155 }, { lat: 45.87, lon: 6.06 }]);
      session.restore(clipped, true, { routeSpeed: 36, routeSpeedMode: 'air' }, () => true);
      expect(fit).toHaveBeenCalledOnce();
      expect(fit.mock.calls[0]![1]).toMatchObject({
        maxZoom: 10,
        padding: expect.objectContaining({ right: 104 })
      });
    } finally {
      session.restore(null, false);
      vi.unstubAllGlobals();
    }
  });
});

describe('XC route suggestions', () => {
  function openEstimate(buildId: string, distanceKm = 111): RouteEstimateResponse {
    const origin = { lat: 45, lon: 8, name: 'A', groundM: 600 };
    const startTime = '2026-03-30T10:00:00.000Z', durationMinutes = Math.round(distanceKm / 28 * 60);
    return {
      version: 1, model: 'gfs', buildId, localSolarDate: '2026-03-30', origin,
      polar: 'pg-sport', trimSpeedKmh: 39,
      routes: [{
        mode: 'open', turnpoints: [origin, { lat: 45 + distanceKm / 111, lon: 8, groundM: 600 }],
        closed: false, distanceKm, xcMultiplier: 1, xcPoints: distanceKm,
        legShares: [1], legSpeedsKmh: [28],
        startFrame: 'h10', startTime, durationMinutes, arrivalTime: new Date(Date.parse(startTime) + durationMinutes * 60_000).toISOString(),
        averageSpeedKmh: 28, cruxClearanceM: 1200, meanClimbMps: 1.8,
        robustLate30m: true, domainClipped: false
      }],
      summary: {
        recommendedMode: 'open', bestStartFrame: 'h10', bestBearingDeg: 0, unflyableReason: null,
        maxOpenKm: distanceKm, maxFaiTriangleKm: 0, maxFlatTriangleKm: 0, maxOutAndReturnKm: 0
      }
    };
  }

  function suggestionSession(fromDevice = false) {
    const build = makeBuild('gfs', '2026-03-30T00:00:00Z', 24, '20260330T000000Z-00000000-0000-4000-8000-000000000001');
    build.manifest.expiresAt = '2099-01-01T00:00:00.000Z';
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build: { ...build, fromDevice }, selectedFrame: 'h15', timeZone: 'Europe/Paris' });
    const map = { ...mockMap(root), getCenter: () => ({ lat: 45, lng: 8 }) };
    let respond!: (r: Response) => void;
    const pending = new Promise<Response>(resolve => { respond = resolve; });
    // Every estimate goes in the foreground: the first one asked after a press of Suggest (the bar's
    // `.route-suggest-btn`, or the strip's button before the bar loads) waits for `respond`.
    const asked: ForecastRequestSpec[] = [];
    let pressed = false;
    host.addEventListener('click', event => { if ((event.target as Element).closest?.('.route-suggest-btn, [title="Suggest XC route"]')) pressed = true; }, true);
    const request = vi.fn((spec: ForecastRequestSpec) => {
      const url = new URL(spec.url);
      const original = url.pathname.includes(build.manifest.buildId) && url.searchParams.get('lon') === '8.00000' && url.searchParams.get('ground') === '0';
      const explicit = original && pressed;
      if (explicit) { pressed = false; asked.push(spec); }
      const response = !original ? Promise.resolve(new Response(null, { status: 404 }))
        : explicit ? pending : Promise.resolve(Response.json(url.searchParams.get('controlled') === 'include'
          ? { ...openEstimate(build.manifest.buildId, 120), controlled: 'include' }
          : openEstimate(build.manifest.buildId)));
      return { response, settled: response.then(() => {}), promote() {}, cancel() {} };
    });
    const ctx = routeContext(store, map, request);
    const selectFrame = vi.fn(), hint = vi.fn();
    const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
      root, hint, snap: () => null, launch: () => null,
      selectFrame, openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });
    session.fromPoint({ lat: 45, lon: 8, name: 'A', altitude: 0 });
    const planner = ctx.live.channels[0] as RoutePlanner;
    const button = (selector: string) => host.querySelector<HTMLButtonElement>(selector)!;
    const settled = (km: number) => waitFor(() => {
      expect(button('.route-suggest-pill[data-mode=open]')?.textContent).toContain(`${km} km`);
      expect(host.querySelector('.route-suggest-bar')?.hasAttribute('aria-busy')).toBe(false);
      expect(button('[title="Suggest XC route"]').disabled).toBe(false);
    });
    const suggest = async () => {
      await settled(111);
      button('.route-suggest-btn').click();
      await waitFor(() => expect(host.querySelector('.route-suggest-bar[aria-busy=true]')).not.toBeNull());
      const spec = await waitFor(() => asked[0] ?? expect.fail('no estimate after Suggest'));
      expect(spec.url).toContain(`/runs/${build.manifest.buildId}/route-estimate?`);
      expect(Object.fromEntries(new URL(spec.url).searchParams)).toEqual({
        lat: '45.00000', lon: '8.00000', time: '2026-03-30', polar: 'pg-sport', ground: '0'
      });
      return spec.init!.signal!;
    };
    const finish = () => respond(Response.json(openEstimate(build.manifest.buildId, 222)));
    return { build, store, map, session, planner, selectFrame, hint, request, asked, button, settled, suggest, respond, finish };
  }

  const include = () => [...host.querySelectorAll('button')].find(b => b.textContent === 'Include controlled airspace')!;

  it('suggests from the first turnpoint while only a leg is on screen', async () => {
    const { session, planner, map, suggest } = suggestionSession();
    try {
      planner.add({ lat: 45, lon: 9 });
      expect(planner.points().at(-1)).toEqual({ lat: 45, lon: 9 });
      map.getBounds = () => viewBounds(8.2, 44.9, 8.8, 45.1);
      map.getCenter = () => ({ lat: 45, lng: 8.5 });
      await suggest();
    } finally { session.restore(null, false); }
  });

  it('keeps one estimate across nonlaunch edits', async () => {
    const { session, planner, request, build, settled } = suggestionSession();
    const { promise: response, resolve } = deferred<Response>();
    request.mockImplementationOnce(() => ({ response, settled: response.then(() => {}), promote() {}, cancel() {} }));
    try {
      await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      const [spec] = request.mock.calls[0]!;
      expect(spec.priority).toBe('foreground');
      for (let i = 0; i < 5; i++) planner.add({ lat: 45.1 + i * 0.12, lon: 8.1 });
      expect(request).toHaveBeenCalledTimes(1);
      expect(spec.init!.signal!.aborted).toBe(false);
      resolve(Response.json(openEstimate(build.manifest.buildId)));
      await settled(111);
      expect(planner.points()).toHaveLength(7);
    } finally { session.restore(null, false); }
  });

  it.each(['turnpoint', 'map time'] as const)('refreshes day choices without replacing a newer %s', async which => {
    const { session, planner, store, suggest, request, finish, settled, selectFrame } = suggestionSession();
    try {
      const signal = await suggest();
      if (which === 'turnpoint') planner.add({ lat: 45.1, lon: 8.1 });
      else {
        store.writer.forecast({ selectedFrame: 'h18' });
        store.writer.intent({ requestedTime: '2026-03-30T18:00:00.000Z' });
        expect(session.briefing().routeAt).toBe('2026-03-30T18:00:00.000Z');
      }
      const edited = planner.points(), before = session.briefing();
      expect(signal.aborted).toBe(false);
      finish();
      await settled(222);
      expect(request).toHaveBeenCalledTimes(2);
      expect(planner.points()).toBe(edited);
      expect(session.briefing()).toEqual(before);
      expect(selectFrame).not.toHaveBeenCalled();
    } finally { session.restore(null, false); }
  });

  it('keeps a departure selected while Suggest controls load', async () => {
    const controls = await import('./route-suggestions'), gate = deferred();
    vi.doMock('./route-suggestions', () => gate.promise.then(() => controls));
    const { session, button, store, request, finish, settled, selectFrame } = suggestionSession();
    try {
      session.suspend(false)!();
      const before = session.encoded();
      button('[title="Suggest XC route"]').click();
      store.writer.forecast({ selectedFrame: 'h18' });
      store.writer.intent({ requestedTime: '2026-03-30T18:00:00.000Z' });
      expect(request).not.toHaveBeenCalled();
      gate.resolve();
      finish();
      await settled(222);
      expect(request).toHaveBeenCalledTimes(1);
      expect(session.encoded()).toBe(before);
      expect(session.briefing().routeAt).toBe('2026-03-30T18:00:00.000Z');
      expect(selectFrame).not.toHaveBeenCalled();
    } finally {
      gate.resolve();
      session.restore(null, false);
      vi.doUnmock('./route-suggestions');
    }
  });

  it('requires a pick for controlled airspace and keeps the warning with an unscheduled route through undo and reopen', async () => {
    vi.stubGlobal('localStorage', win.localStorage);
    const { session, planner, button, settled, build, respond } = suggestionSession();
    const task = () => button('.route-suggest-pill[data-mode=open]');
    try {
      await settled(111);
      const initial = session.encoded();
      expect(include().getAttribute('aria-pressed')).toBe('false');
      include().click();
      await settled(120);
      expect(task().textContent).toContain('Check clearance');
      button('.route-suggest-btn').click();
      const estimate = openEstimate(build.manifest.buildId, 133);
      respond(Response.json({ ...estimate, controlled: 'include', routes: [{ ...estimate.routes[0], windAdvisory: true, dangerAirspace: true }] }));
      await settled(133);
      expect(session.encoded()).toBe(initial);
      expect(task().getAttribute('aria-label')).toContain('Check clearance, Danger, Windy');
      task().click();
      const picked = session.encoded();
      expect(session.briefing().routeLegSpeeds).toBeUndefined();
      expect(session.briefing().routeControlled).toBe(true);
      expect(stored()).toEqual({ line: picked, controlled: true });

      include().click();
      await settled(111);
      expect(task().getAttribute('aria-pressed')).toBe('false');
      expect(task().textContent).not.toContain('Check clearance');
      button('[aria-label="Faster"]').click();
      button('.route-summary').click();
      await waitFor(() => expect(host.querySelector('[data-sheet=peek] > [role=status]')?.textContent).toBe('Check clearance'));
      planner.edit([...planner.points()]);
      expect(session.briefing().routeControlled).toBe(true);
      planner.edit([...planner.points()].reverse());
      expect(session.briefing().routeControlled).toBeUndefined();
      expect(stored()?.controlled).toBe(false);
      button('[aria-label="Undo"]').click();
      expect(session.briefing().routeControlled).toBe(true);

      session.restore(null, false);
      session.toggle();
      expect(session.encoded()).toEqual(picked);
      expect(session.briefing().routeControlled).toBe(true);
      expect(include().getAttribute('aria-pressed')).toBe('false');
      session.restore(initial, false);
      expect(session.briefing().routeControlled).toBeUndefined();
      const menu = host.querySelector<HTMLDetailsElement>('#route-more')!;
      menu.open = true;
      menu.dispatchEvent(new win.Event('toggle') as unknown as Event);
      await waitFor(() => expect(button('.route-recent button')).not.toBeNull());
      button('.route-recent button').click();
      expect(session.encoded()).toBe(picked);
      expect(session.briefing().routeControlled).toBe(true);
    } finally { session.restore(null, false); vi.unstubAllGlobals(); }
  });

  it('cancels a controlled search on opt-out and never enables it from a route link', async () => {
    const { session, button, settled, build, asked, respond } = suggestionSession();
    try {
      await settled(111);
      include().click();
      await settled(120);
      button('.route-suggest-btn').click();
      const spec = await waitFor(() => asked[0] ?? expect.fail('no estimate after Suggest'));
      expect(new URL(spec.url).searchParams.get('controlled')).toBe('include');
      include().click();
      respond(Response.json({ ...openEstimate(build.manifest.buildId, 140), controlled: 'include' }));
      await settled(111);
      expect(spec.init!.signal!.aborted).toBe(true);
      const route = session.encoded();
      session.restore(route, false, { routeControlled: true });
      expect(session.briefing().routeControlled).toBe(true);
      expect(include().getAttribute('aria-pressed')).toBe('false');
      session.restore(route, false);
      expect(session.briefing().routeControlled).toBeUndefined();
    } finally { session.restore(null, false); }
  });

  it.each([
    ['Air', {}], ['Ground', { routeLegSpeeds: [18] }], ['Ground', { routeLaunchDwellS: 1800 }]
  ] as const)('keeps an effective %s edit during a delayed Suggest with %j, then allows a manual pick and Undo', async (mode, schedule) => {
    const { session, planner, selectFrame, button, settled, suggest, finish } = suggestionSession();
    const routeAt = '2026-03-30T15:00:00.000Z', routeSpeed = 33;
    try {
      session.restore(session.encoded(), false, { routeAt, routeSpeed, routeSpeedMode: 'ground', ...schedule });
      const before = planner.points();
      const signal = await suggest();
      button(`[aria-label="Speed mode"] button:${mode === 'Air' ? 'first' : 'last'}-child`).click();
      const edited = { routeAt, routeSpeed, routeSpeedMode: mode.toLowerCase() };
      expect(session.briefing()).toEqual(edited);
      expect(signal.aborted).toBe(false);
      finish();
      await settled(222);
      expect(session.briefing()).toEqual(edited);
      expect(planner.points()).toEqual(before);
      expect(selectFrame).not.toHaveBeenCalled();
      expect(host.querySelector('#route-strip')?.getAttribute('data-sheet')).toBe('half');
      expect(button('[aria-label="Undo"]').disabled).toBe(true);

      button('.route-suggest-pill[data-mode=open]').click();
      expect(planner.points().at(-1)).toMatchObject({ lat: 47, lon: 8 });
      expect(selectFrame).toHaveBeenCalledWith('h10');
      await waitFor(() => expect(button('[aria-label="Undo"]').disabled).toBe(false));
      button('[aria-label="Undo"]').click();
      expect(session.briefing()).toEqual(edited);
      expect(planner.points()).toEqual(before);
      expect(selectFrame).toHaveBeenLastCalledWith('h15');
    } finally { session.restore(null, false); }
  });

  it('lets a picked-up handle keep the route when a pending explicit Suggest replies before first movement', async () => {
    const { planner, session, suggest, finish, settled, selectFrame } = suggestionSession();
    const drag = (type: string, x: number) => root.dispatchEvent(new win.PointerEvent(type, {
      pointerType: 'mouse', bubbles: true, clientX: x, clientY: 450
    }) as unknown as Event);
    try {
      planner.edit([planner.points()[0]!, ...[9, 10, 11].map(lon => ({ lat: 45, lon }))]);
      const before = planner.points();
      await suggest();
      drag('pointerdown', 110);
      expect(root.style.cursor).toBe('grabbing');
      finish();
      await settled(222);
      expect(planner.points()).toBe(before);
      expect(selectFrame).not.toHaveBeenCalled();
      drag('pointermove', 120);
      drag('pointerup', 120);
      expect(planner.points()).toEqual([...before.slice(0, -1), { lat: 45, lon: 12 }]);
    } finally { session.restore(null, false); }
  });

  it.each(['departure', 'wing'] as const)('rejects stale choices and aborts even when returning to the held %s', async which => {
    const { planner, session, store, button, settled, request, build } = suggestionSession();
    try {
      if (which === 'departure') store.writer.intent({ xcStart: 'hour' });
      await settled(111);
      const initial = planner.points();
      let reply!: (r: Response) => void;
      const response = new Promise<Response>(accept => { reply = accept; });
      request.mockImplementationOnce(() => ({ response, settled: response.then(() => {}), promote() {}, cancel() {} }));
      const change = (back: boolean) => {
        if (which === 'wing') store.writer.intent({ xcPolar: back ? 'pg-sport' : 'hang-glider' });
        else planner.restoreBriefing({ routeAt: `2026-03-30T${back ? 15 : 16}:00:00.000Z` });
      };
      const count = request.mock.calls.length;
      const option = button('.route-suggest-pill[data-mode=open]');
      change(false);
      // A click before the next render must fail even if the old button has not yet been disabled.
      option.click();
      expect(planner.points()).toBe(initial);
      await waitFor(() => {
        expect(request).toHaveBeenCalledTimes(count + 1);
        expect(button('.route-suggest-pill[data-mode=open]').disabled).toBe(true);
      });
      const late = request.mock.calls.at(-1)![0].init!.signal!;
      change(true);
      expect(late.aborted).toBe(true);
      reply(Response.json(openEstimate(build.manifest.buildId, 222)));
      await settled(111);
      expect(request).toHaveBeenCalledTimes(count + 1);
      expect(planner.points()).toBe(initial);
    } finally { session.restore(null, false); }
  });

  it('accepts a second choice from the original recommendation set after moving the start and stops at expiry', async () => {
    const { session, planner, button, settled, suggest, request, respond, build, selectFrame } = suggestionSession();
    try {
      await suggest();
      const answer = openEstimate(build.manifest.buildId, 222);
      const first = answer.routes[0]!;
      const other = { ...first, mode: 'oar', turnpoints: [answer.origin, openEstimate(build.manifest.buildId).routes[0]!.turnpoints[1], answer.origin],
        legShares: [0.5, 0.5], legSpeedsKmh: [25, 30], closed: true };
      respond(Response.json({ ...answer, routes: [first, other], summary: { ...answer.summary, maxOutAndReturnKm: 222 } }));
      await settled(222);
      expect(selectFrame).toHaveBeenCalledWith('h10');
      const count = request.mock.calls.length;
      button('[aria-label="Faster"]').click();
      await waitFor(() => expect(button('.route-suggest-pill[data-mode=open]').getAttribute('aria-pressed')).toBe('false'));
      button('.route-suggest-pill[data-mode=oar]').click();
      expect(planner.points()).toHaveLength(3);
      await waitFor(() => expect(button('.route-suggest-pill[data-mode=oar]').getAttribute('aria-pressed')).toBe('true'));
      expect(request).toHaveBeenCalledTimes(count);
      const before = planner.points();
      build.manifest.expiresAt = '2000-01-01T00:00:00Z';
      button('.route-suggest-pill[data-mode=open]').click();
      expect(planner.points()).toBe(before);
      await waitFor(() => expect(host.querySelector('.route-suggest-pill')).toBeNull());
    } finally { session.restore(null, false); }
  });

  it('starts exactly one profile for each pick, Undo and scheduled speed burst', async () => {
    const { session, button, settled } = suggestionSession();
    const starts = vi.spyOn(routeGround, 'groundEnvelope');
    try {
      await settled(111);
      starts.mockClear();
      button('.route-suggest-pill[data-mode=open]').click();
      expect(starts).toHaveBeenCalledTimes(1);
      await waitFor(() => expect(button('[aria-label="Undo"]').disabled).toBe(false));
      button('[aria-label="Undo"]').click();
      expect(starts).toHaveBeenCalledTimes(2);
      await settled(111);
      button('.route-suggest-pill[data-mode=open]').click();
      expect(starts).toHaveBeenCalledTimes(3);
      button('[aria-label="Faster"]').click();
      button('[aria-label="Faster"]').click();
      expect(starts).toHaveBeenCalledTimes(3);
      await waitFor(() => expect(starts).toHaveBeenCalledTimes(4));
    } finally { session.restore(null, false); starts.mockRestore(); }
  });

  it('keeps the explicit Suggest pending when Ground is already selected without a schedule', async () => {
    const { session, planner, selectFrame, button, settled, suggest, finish } = suggestionSession();
    try {
      session.restore(session.encoded(), false, { routeSpeed: 33, routeSpeedMode: 'ground' });
      await suggest();
      button('[aria-label="Speed mode"] button:last-child').click();
      finish();
      await settled(222);
      expect(planner.points().at(-1)).toMatchObject({ lat: 47, lon: 8 });
      expect(selectFrame).toHaveBeenCalledWith('h10');
    } finally { session.restore(null, false); }
  });

  it('does not issue a late suggestion error after leaving the planner', async () => {
    let hold = false;
    const pending = deferred<void>();
    vi.doMock('./route-suggestions', async () => {
      if (hold) await pending.promise;
      throw new Error('Lost signal');
    });
    const { session, button, hint } = suggestionSession();
    try {
      await waitFor(() => expect(button('[title="Suggest XC route"]').disabled).toBe(false));
      hold = true;
      button('[title="Suggest XC route"]').click();
      await waitFor(() => expect(button('[title="Suggest XC route"]').disabled).toBe(true));
      session.restore(null, false);
      pending.resolve();
      await vi.dynamicImportSettled();
      expect(hint).not.toHaveBeenCalledWith("Couldn't suggest a route");
    } finally {
      pending.resolve();
      session.restore(null, false);
      vi.doUnmock('./route-suggestions');
      await import('./route-suggestions');
    }
  });

  it('does not apply an invisible task when the controls fail to load', async () => {
    vi.doMock('./route-suggestions', () => { throw new Error('Lost signal'); });
    const { session, planner, request, button, hint, selectFrame } = suggestionSession();
    try {
      const before = planner.points();
      await waitFor(() => expect(button('[title="Suggest XC route"]').disabled).toBe(false));
      button('[title="Suggest XC route"]').click();
      await waitFor(() => expect(hint).toHaveBeenCalledWith("Couldn't suggest a route"));
      expect(planner.points()).toEqual(before);
      expect(selectFrame).not.toHaveBeenCalled();
      expect(request).not.toHaveBeenCalled();
    } finally {
      session.restore(null, false);
      vi.doUnmock('./route-suggestions');
      await import('./route-suggestions');
    }
  });

  it.each([
    ['hazard', undefined, 'Hazard at start'],
    ['no-lift', undefined, 'No lift'],
    ['outside-domain', undefined, 'Outside coverage'],
    ['hazard', { cause: 'gusts', scope: 'start', windKmh: 60 }, 'Gusts 60 km/h']
  ] as const)(
    'shows an explicit %s result after a mode edit without replacing the route', async (unflyableReason, unflyableDetail, message) => {
      const { session, planner, build, button, suggest, respond, hint, selectFrame } = suggestionSession();
      try {
        session.restore(session.encoded(), false, { routeSpeed: 33, routeSpeedMode: 'ground' });
        expect(session.briefing().routeSpeedMode).toBe('ground');
        const before = planner.points();
        await suggest();
        button('[aria-label="Speed mode"] button:first-child').click();
        const estimate = openEstimate(build.manifest.buildId, 0);
        respond(Response.json({
          ...estimate, routes: [],
          summary: {
            ...estimate.summary, recommendedMode: null, bestStartFrame: null, bestBearingDeg: null, unflyableReason,
            ...(unflyableDetail ? { unflyableDetail } : {})
          }
        }));
        await waitFor(() => expect(hint).toHaveBeenCalledWith(message));
        expect(session.briefing().routeSpeedMode).toBe('air');
        expect(planner.points()).toEqual(before);
        expect(selectFrame).not.toHaveBeenCalled();
      } finally { session.restore(null, false); }
    }
  );

  it('keeps the explicit failure hint after a mode edit', async () => {
    const { session, button, suggest, respond, hint, selectFrame } = suggestionSession();
    try {
      await suggest();
      button('[aria-label="Speed mode"] button:last-child').click();
      respond(new Response(null, { status: 404 }));
      await waitFor(() => expect(hint).toHaveBeenCalledWith("Couldn't suggest a route"));
      expect(button('[title="Suggest XC route"]').disabled).toBe(false);
      expect(host.querySelector('.route-suggest-bar')).toBeNull();
      expect(selectFrame).not.toHaveBeenCalled();
      expect(session.briefing().routeSpeedMode).toBe('ground');
    } finally { session.restore(null, false); }
  });

  it.each(['close', 'move', 'height', 'build', 'model'] as const)('discards the old foreground response on %s', async change => {
    const { session, planner, store, build, suggest, finish, selectFrame, button } = suggestionSession();
    try {
      const signal = await suggest();
      if (change === 'close') session.restore(null, false);
      else if (change === 'build' || change === 'model') {
        const next = makeBuild(change === 'build' ? 'gfs' : 'icon-eu', '2026-03-30T00:00:00Z', 24, '20260330T000000Z-00000000-0000-4000-8000-000000000002');
        next.manifest.expiresAt = build.manifest.expiresAt;
        store.writer.forecast({ build: next });
      } else {
        const [launch, finish] = planner.points();
        planner.edit([{ ...launch!, ...(change === 'move' ? { lon: 8.1 } : { launchAltM: 456 }) }, finish!]);
      }
      const edited = planner.points();
      expect(signal.aborted).toBe(true);
      finish();
      if (change !== 'close') await waitFor(() => expect(button('[title="Suggest XC route"]').disabled).toBe(false));
      expect(planner.points()).toEqual(edited);
      expect(selectFrame).not.toHaveBeenCalled();
      expect(host.querySelector('.route-suggest-pill')).toBeNull();
    } finally { session.restore(null, false); }
  });

  it('never sends an estimate for a device build, including explicit Suggest', async () => {
    const { session, request, button, hint } = suggestionSession(true);
    try {
      await waitFor(() => expect(host.querySelector('.route-wing-choices')).not.toBeNull());
      button('[title="Suggest XC route"]').click();
      expect(hint).toHaveBeenCalledWith("Offline: couldn't suggest a route");
      expect(request).not.toHaveBeenCalled();
    } finally { session.restore(null, false); }
  });

  it('keeps the precise launch and closed goal, including a zero altitude, and floors slow legs', async () => {
    const { unpackSuggestedRoute } = (await import('./route-suggestions')).routeSuggestions;
    const launch = { name: 'Launch', lat: 45.000004, lon: 8.000003, launchAltM: 0 };
    const route = openEstimate('test').routes[0]!;
    const restored = unpackSuggestedRoute({
      ...route, closed: true, mode: 'oar',
      turnpoints: [{ lat: 45, lon: 8 }, { lat: 45.1, lon: 8, name: 'Peak' }, { lat: 45, lon: 8, name: 'Goal' }],
      legSpeedsKmh: [1, 18], launchDwellSeconds: 1800
    }, launch);
    expect(restored.points).toEqual([launch, { lat: 45.1, lon: 8, name: 'Peak' }, { ...launch, name: 'Goal' }]);
    expect(restored.legSpeeds).toEqual([0.5, 5]);
    expect(restored.dwellS).toBe(1800);
  });

  it('holds auto-apply on open, clears stale suggestions on launch move, isolates wing vs speed overrides, and restores full state on Undo', async () => {
    const initial = makeBuild('gfs', '2026-03-30T00:00:00Z', 24, '20260330T000000Z-00000000-0000-4000-8000-000000000001');
    initial.manifest.expiresAt = '2099-01-01T00:00:00.000Z';
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build: initial, selectedFrame: 'h15', timeZone: 'Europe/Paris' });
    const map = { ...mockMap(root), getCenter: () => ({ lat: 45, lng: 8 }) };
    const ctx = routeContext(store, map);
    const selectFrame = vi.fn(), hint = vi.fn();
    const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
      root, hint, snap: () => null, launch: () => null,
      selectFrame, openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });
    const A = { lat: 45, lon: 8, name: 'A' }, B = { lat: 45, lon: 10, name: 'B' }, finish = { lat: 46, lon: 8 };
    const api = vi.spyOn((await import('./route-suggestions')).routeSuggestions, 'fetchRouteEstimate').mockImplementation(async (_opts, _b, q) => {
      if (q.lon === 8) return openEstimate(initial.manifest.buildId);
      throw new Error('unavailable');
    });

    try {
      session.fromPoint(A);
      await waitFor(() => expect(host.querySelector('.route-suggest-pill[data-mode=open]')).not.toBeNull());
      // Opening from a point populates SuggestBar pills while holding automatic route/clock mutation
      expect(session.briefing()).toEqual({ routeAt: '2026-03-30T15:00:00.000Z', routeSpeed: 20, routeSpeedMode: 'air' });
      expect(selectFrame).not.toHaveBeenCalled();

      // Route timing speed (`Slower`) edits routeSpeed without downgrading `/route-estimate`'s wing polar;
      // selecting Hang glider in `⋯ -> Wing` updates `xcPolar` and fetches `polar: 'hang-glider'`
      const callsBeforeSpeed = api.mock.calls.length;
      host.querySelector<HTMLButtonElement>('[aria-label="Slower"]')!.click();
      expect(session.briefing().routeSpeed).toBe(19);
      expect(api.mock.calls.length).toBe(callsBeforeSpeed);
      host.querySelector<HTMLButtonElement>('.route-wing-choices button[aria-label="HG: Hang glider"]')!.click();
      await waitFor(() => expect(api.mock.calls.at(-1)?.[2]).toMatchObject({ polar: 'hang-glider' }));
      expect(api.mock.calls.at(-1)?.[2].speed).toBeUndefined();

      // Theme and wind overlay toggles trigger zero extra /route-estimate calls
      const callsBeforeTheme = api.mock.calls.length;
      store.writer.intent({ theme: 'slate', windVisible: false });
      await new Promise(resolve => setTimeout(resolve, 25));
      expect(api.mock.calls.length).toBe(callsBeforeTheme);

      // Mode button folds the sheet to peek and raises it back; picking a suggested task while collapsed also auto-raises the sheet
      const modeBtn = host.querySelector<HTMLButtonElement>('.route-mode button')!;
      expect(host.querySelector('#route-strip')?.getAttribute('data-sheet')).toBe('half');
      modeBtn.click();
      await waitFor(() => expect(host.querySelector('#route-strip')?.getAttribute('data-sheet')).toBe('peek'));
      modeBtn.click();
      await waitFor(() => expect(host.querySelector('#route-strip')?.getAttribute('data-sheet')).toBe('half'));
      modeBtn.click();
      await waitFor(() => expect(host.querySelector('#route-strip')?.getAttribute('data-sheet')).toBe('peek'));

      host.querySelector<HTMLButtonElement>('.route-suggest-pill[data-mode=open]')!.click();
      await waitFor(() => expect(host.querySelector('#route-strip')?.getAttribute('data-sheet')).toBe('half'));
      expect(session.briefing()).toEqual({ routeAt: '2026-03-30T10:00:00.000Z', routeSpeed: 28, routeSpeedMode: 'ground' });
      expect(selectFrame).toHaveBeenCalledWith('h10');

      await waitFor(() => expect(host.querySelector<HTMLButtonElement>('[aria-label="Undo"]')?.disabled).toBe(false));
      host.querySelector<HTMLButtonElement>('[aria-label="Undo"]')!.click();
      expect(session.briefing()).toEqual({ routeAt: '2026-03-30T15:00:00.000Z', routeSpeed: 19, routeSpeedMode: 'air' });
      expect(selectFrame).toHaveBeenLastCalledWith('h15');

      // Moving launch to B and failing B's estimate clears A's stale suggestion immediately
      const planner = ctx.live.channels[0] as RoutePlanner;
      planner.edit([B, { lat: 45, lon: 10.1 }]);
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(host.querySelector('.route-suggest-pill[data-mode=open]')).toBeNull();
      expect(planner.points()[0]).toMatchObject({ lat: 45, lon: 10, name: 'B' });
      expect(planner.points()[1]).not.toMatchObject(finish);
    } finally {
      api.mockRestore();
      session.restore(null, false);
    }
  });

  it('Preserves multi-leg `routeLegSpeeds` across suspend/resume, close/toggle, and URL restore, and clears them on manual start change', async () => {
    const initial = makeBuild('gfs', '2026-03-30T00:00:00Z', 24, '20260330T000000Z-00000000-0000-4000-8000-000000000003');
    initial.manifest.expiresAt = '2099-01-01T00:00:00.000Z';
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build: initial, selectedFrame: 'h10', timeZone: 'UTC' });
    const map = { ...mockMap(root), getCenter: () => ({ lat: 45, lng: 8 }) };
    const ctx = routeContext(store, map);
    const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
      root, hint: vi.fn(), snap: () => null, launch: () => null,
      selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });
    const A = { lat: 45, lon: 8, name: 'A' }, TP1 = { lat: 45, lon: 8.64 };
    const api = vi.spyOn((await import('./route-suggestions')).routeSuggestions, 'fetchRouteEstimate').mockResolvedValue({
      version: 1,
      model: 'gfs', buildId: initial.manifest.buildId, localSolarDate: '2026-03-30',
      origin: { lat: 45, lon: 8, name: 'A', groundM: 600 },
      polar: 'pg-sport', trimSpeedKmh: 39,
      routes: [{
        mode: 'oar', turnpoints: [{ lat: 45, lon: 8, name: 'A', groundM: 600 }, { lat: 45, lon: 8.64, groundM: 600 }, { lat: 45, lon: 8, name: 'A', groundM: 600 }],
        closed: true, distanceKm: 100, xcMultiplier: 1, xcPoints: 100,
        legShares: [0.5, 0.5], legSpeedsKmh: [45, 18], launchDwellSeconds: 1800,
        startFrame: 'h10', startTime: '2026-03-30T10:00:00.000Z',
        arrivalTime: '2026-03-30T14:23:00.000Z', durationMinutes: 263,
        averageSpeedKmh: 26, cruxClearanceM: 1100, meanClimbMps: 1.8,
        robustLate30m: true, domainClipped: false
      }],
      summary: {
        recommendedMode: 'oar', bestStartFrame: 'h10', bestBearingDeg: 90, unflyableReason: null,
        maxOpenKm: 0, maxFaiTriangleKm: 0, maxFlatTriangleKm: 0, maxOutAndReturnKm: 100
      }
    });

    const readSpy = vi.spyOn(RouteForecast.prototype, 'read').mockImplementation(async (_, samples) => samples.map(() => ({
      covered: true, noLift: false, night: false, liftMslM: 2600, liftAglM: 2000, climbMps: 1.8,
      cloudBaseM: null, overdeveloped: false, lowCloud: false, thermalTopM: null, lclM: null,
      wStarMps: 2.1, windFromDeg: 270, windMps: 5, hazard: null, advisories: [],
      surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null
    })));
    const groundSpy = vi.spyOn(routeGround, 'groundEnvelope').mockImplementation(async (points, _, groundAt) => {
      const high = new Float32Array(groundAt.length).fill(600);
      return { high, low: high, mid: high, turnpoints: new Float32Array(points.length).fill(600), failed: false };
    });

    try {
      session.fromPoint(A);
      await waitFor(() => expect(host.querySelector('.route-suggest-pill[data-mode=oar]')).not.toBeNull());
      host.querySelector<HTMLButtonElement>('.route-suggest-pill[data-mode=oar]')!.click();
      expect(session.briefing()).toEqual({
        routeAt: '2026-03-30T10:00:00.000Z',
        routeSpeed: 26,
        routeSpeedMode: 'ground',
        routeLegSpeeds: [45, 18],
        routeLaunchDwellS: 1800,
        routeScheduleBuildId: initial.manifest.buildId
      });
      // `current.value === true` settles `.route-times` with the 30-min launch dwell included (3h 55m cruise + 30m dwell = 4h 25m -> ~15:41–17:31 Paris ±20% range)
      await waitFor(() => {
        const txt = host.querySelector('.route-times')?.textContent ?? '';
        expect(txt).toContain('–17:');
        expect(txt).not.toContain('…');
      });

      // Switching to a newer forecast run invalidates the prior run's schedule until re-applied, settles cleanly (`current.value === true`) in air mode, and switching back restores it
      const nextRun = makeBuild('gfs', '2026-03-30T00:00:00Z', 24, '20260330T000000Z-00000000-0000-4000-8000-000000000004');
      store.writer.forecast({ build: nextRun, selectedFrame: 'h10', timeZone: 'UTC' });
      expect(session.briefing()).toEqual({
        routeAt: '2026-03-30T10:00:00.000Z',
        routeSpeed: 26,
        routeSpeedMode: 'air'
      });
      await waitFor(() => {
        const txt = host.querySelector('.route-times')?.textContent ?? '';
        expect(txt).toContain('→');
        expect(txt).not.toContain('–');
        expect(txt).not.toContain('…');
      });
      store.writer.forecast({ build: initial, selectedFrame: 'h10', timeZone: 'UTC' });

      // 1. `suspend()` -> resume closure preserves `routeLegSpeeds` and `routeLaunchDwellS`
      const resume = session.suspend(false);
      expect(resume).toBeTypeOf('function');
      resume!();
      expect(session.briefing().routeLegSpeeds).toEqual([45, 18]);
      expect(session.briefing().routeLaunchDwellS).toBe(1800);

      // 2. `toggle()` close -> `toggle()` reopen preserves `routeLegSpeeds` and `routeLaunchDwellS`
      session.toggle();
      session.toggle();
      expect(session.briefing().routeLegSpeeds).toEqual([45, 18]);
      expect(session.briefing().routeLaunchDwellS).toBe(1800);

      // 3. Direct URL `restore()` with `routeLegSpeeds` and `routeLaunchDwellS` preserves schedule
      const enc = encodeRoute([A, TP1, A]);
      session.restore(null, false);
      store.writer.intent({ requestedRun: initial.manifest.buildId });
      session.restore(enc, false, {
        routeAt: '2026-03-30T10:00:00.000Z',
        routeSpeed: 26,
        routeSpeedMode: 'ground',
        routeLegSpeeds: [45, 18],
        routeLaunchDwellS: 1800
      });
      expect(session.briefing().routeLegSpeeds).toEqual([45, 18]);
      expect(session.briefing().routeLaunchDwellS).toBe(1800);
      expect(session.briefing().routeScheduleBuildId).toBe(initial.manifest.buildId);
      const schedule = session.briefing();
      const planner = ctx.live.channels[0] as RoutePlanner;
      planner.edit([A, TP1]);
      expect(session.briefing().routeScheduleBuildId).toBeUndefined();
      await waitFor(() => expect(host.querySelector<HTMLButtonElement>('[aria-label="Undo"]')?.disabled).toBe(false));
      host.querySelector<HTMLButtonElement>('[aria-label="Undo"]')!.click();
      expect(session.briefing()).toEqual(schedule);
      await waitFor(() => {
        expect(host.querySelector('.route-times')?.textContent).toContain('–17:');
        expect(host.querySelector<HTMLButtonElement>('[aria-label="15 minutes later"]')?.disabled).toBe(false);
      });
      host.querySelector<HTMLButtonElement>('[aria-label="15 minutes later"]')!.click();
      expect(session.briefing()).toEqual({ routeAt: '2026-03-30T10:15:00.000Z', routeSpeed: 26, routeSpeedMode: 'ground' });
    } finally {
      readSpy.mockRestore();
      groundSpy.mockRestore();
      api.mockRestore();
      session.restore(null, false);
    }
  });

  it('clears suggestedMode and schedule on wing change and timeline jump, and ignores unbound URL leg speeds', async () => {
    const initial = makeBuild('gfs', '2026-03-30T00:00:00Z', 24, '20260330T000000Z-00000000-0000-4000-8000-000000000005');
    initial.manifest.expiresAt = '2099-01-01T00:00:00.000Z';
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build: initial, selectedFrame: 'h10', timeZone: 'UTC' });
    const map = { ...mockMap(root), getCenter: () => ({ lat: 45, lng: 8 }) };
    const ctx = routeContext(store, map);
    const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
      root, hint: vi.fn(), snap: () => null, launch: () => null,
      selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });
    const A = { lat: 45, lon: 8, name: 'A' }, TP1 = { lat: 45, lon: 8.64 };
    const api = vi.spyOn((await import('./route-suggestions')).routeSuggestions, 'fetchRouteEstimate').mockImplementation(async (_o, b, q) => ({
      version: 1,
      model: b.manifest.model, buildId: b.manifest.buildId, localSolarDate: '2026-03-30',
      origin: { lat: 45, lon: 8, name: 'A', groundM: 600 },
      polar: q.polar ?? 'pg-sport', trimSpeedKmh: 39,
      routes: [{
        mode: 'oar', turnpoints: [{ lat: 45, lon: 8, name: 'A', groundM: 600 }, { lat: 45, lon: 8.64, groundM: 600 }, { lat: 45, lon: 8, name: 'A', groundM: 600 }],
        closed: true, distanceKm: 100, xcMultiplier: 1, xcPoints: 100,
        legShares: [0.5, 0.5], legSpeedsKmh: [45, 18], launchDwellSeconds: 1800,
        startFrame: 'h10', startTime: '2026-03-30T10:00:00.000Z',
        arrivalTime: '2026-03-30T14:23:00.000Z', durationMinutes: 263,
        averageSpeedKmh: 26, cruxClearanceM: 1100, meanClimbMps: 1.8,
        robustLate30m: true, domainClipped: false
      }],
      summary: {
        recommendedMode: 'oar', bestStartFrame: 'h10', bestBearingDeg: 90, unflyableReason: null,
        maxOpenKm: 0, maxFaiTriangleKm: 0, maxFlatTriangleKm: 0, maxOutAndReturnKm: 100
      }
    }));

    try {
      session.fromPoint(A);
      await waitFor(() => expect(host.querySelector('.route-suggest-pill[data-mode=oar]')).not.toBeNull());
      host.querySelector<HTMLButtonElement>('.route-suggest-pill[data-mode=oar]')!.click();
      await waitFor(() => expect(host.querySelector('.route-suggest-pill[data-mode=oar]')?.getAttribute('aria-pressed')).toBe('true'));
      expect(session.briefing().routeLegSpeeds).toEqual([45, 18]);

      // Wing change via polar() clears suggestedMode and stale schedule immediately.
      host.querySelector<HTMLButtonElement>('.route-wing-choices button[aria-label="HG: Hang glider"]')!.click();
      expect(session.briefing()).toEqual({ routeAt: '2026-03-30T10:00:00.000Z', routeSpeed: 26, routeSpeedMode: 'ground' });
      await waitFor(() => expect(host.querySelector('.route-suggest-pill[data-mode=oar]')?.getAttribute('aria-pressed')).toBe('false'));

      // Re-apply, then jump the map timeline outside the flight via stopFollow: clears stale schedule.
      host.querySelector<HTMLButtonElement>('.route-suggest-pill[data-mode=oar]')!.click();
      expect(session.briefing().routeLegSpeeds).toEqual([45, 18]);
      store.writer.forecast({ selectedFrame: 'h18' });
      store.writer.intent({ requestedTime: '2026-03-30T18:00:00.000Z' });
      expect(session.briefing()).toEqual({ routeAt: '2026-03-30T18:00:00.000Z', routeSpeed: 26, routeSpeedMode: 'ground' });

      // URL-restored leg speeds without a matching run/buildId do not silently bind to an unrelated build,
      // even when an explicit `run: null` arrives before `requestedRun` is cleared on history navigation.
      const enc = encodeRoute([A, TP1, A]);
      session.restore(null, false);
      store.writer.intent({ requestedRun: initial.manifest.buildId });
      session.restore(enc, false, {
        run: null,
        routeAt: '2026-03-30T10:00:00.000Z',
        routeSpeed: 26,
        routeSpeedMode: 'ground',
        routeLegSpeeds: [45, 18],
        routeLaunchDwellS: 1800
      });
      expect(session.briefing()).toEqual({ routeAt: '2026-03-30T10:00:00.000Z', routeSpeed: 26, routeSpeedMode: 'air' });

      store.writer.intent({ requestedRun: null });
      session.restore(null, false);
      session.restore(enc, false, {
        routeAt: '2026-03-30T10:00:00.000Z',
        routeSpeed: 26,
        routeSpeedMode: 'ground',
        routeLegSpeeds: [45, 18],
        routeLaunchDwellS: 1800
      });
      expect(session.briefing()).toEqual({ routeAt: '2026-03-30T10:00:00.000Z', routeSpeed: 26, routeSpeedMode: 'air' });

      // URL-restored leg speeds WITH matching run= bind to that build and invalidate on model switch.
      session.restore(null, false);
      session.restore(enc, false, {
        run: initial.manifest.buildId,
        routeAt: '2026-03-30T10:00:00.000Z',
        routeSpeed: 26,
        routeSpeedMode: 'ground',
        routeLegSpeeds: [45, 18],
        routeLaunchDwellS: 1800
      });
      expect(session.briefing().routeLegSpeeds).toEqual([45, 18]);
      const otherModel = makeBuild('icon-eu', '2026-03-30T00:00:00Z', 24, '20260330T000000Z-00000000-0000-4000-8000-000000000006');
      store.writer.forecast({ build: otherModel, selectedFrame: 'h10', timeZone: 'UTC' });
      expect(session.briefing()).toEqual({ routeAt: '2026-03-30T10:00:00.000Z', routeSpeed: 26, routeSpeedMode: 'air' });
    } finally {
      api.mockRestore();
      session.restore(null, false);
    }
  });

  it('batches applySuggested, Undo, and restoreBriefing to at most one profile recompute and zero extra suggestion fetches', async () => {
    const { session, planner, build, button, settled, request } = suggestionSession();
    const readSpy = vi.spyOn(RouteForecast.prototype, 'read').mockImplementation(async (_, samples) => samples.map(() => null));
    try {
      await settled(111);
      const fetchesAfterSettled = request.mock.calls.length;
      readSpy.mockClear();

      button('.route-suggest-pill[data-mode=open]').click();
      await waitFor(() => expect(readSpy).toHaveBeenCalledTimes(1));
      expect(request).toHaveBeenCalledTimes(fetchesAfterSettled);

      await waitFor(() => expect(button('[aria-label="Undo"]').disabled).toBe(false));
      readSpy.mockClear();
      button('[aria-label="Undo"]').click();
      await waitFor(() => expect(readSpy).toHaveBeenCalledTimes(1));
      expect(request).toHaveBeenCalledTimes(fetchesAfterSettled);

      readSpy.mockClear();
      planner.restoreBriefing({
        run: build.manifest.buildId,
        routeAt: '2026-03-30T15:00:00.000Z',
        routeSpeed: 31,
        routeSpeedMode: 'ground',
        routeLegSpeeds: [31],
        routeLaunchDwellS: 900
      });
      await waitFor(() => expect(readSpy).toHaveBeenCalledTimes(1));
      expect(request).toHaveBeenCalledTimes(fetchesAfterSettled);
    } finally {
      readSpy.mockRestore();
      session.restore(null, false);
    }
  });

  it.each([
    ['hazard', undefined, 'Hazard at start', 'hazard'],
    ['no-lift', undefined, 'No lift', 'muted'],
    ['outside-domain', undefined, 'Outside coverage', 'muted'],
    ['no-daylight', undefined, 'Night', 'muted'],
    ['unavailable', undefined, 'No forecast', 'muted'],
    [null, undefined, 'No forecast', 'muted'],
    ['hazard', { cause: 'airspace-ceiling', scope: 'start', ceilingM: 1981, ceilingDatum: 'MSL' }, 'Airspace 1,980 m', 'hazard'],
    ['no-lift', { cause: 'no-route', scope: 'corridor' }, 'No XC route', 'muted']
  ] as const)('surfaces terse %s status in the suggest bar when routes is empty', async (unflyableReason, unflyableDetail, label, tone) => {
    const { session, build, suggest, respond } = suggestionSession();
    try {
      await suggest();
      const empty = openEstimate(build.manifest.buildId, 0);
      respond(Response.json({
        ...empty,
        routes: [],
        summary: {
          ...empty.summary, recommendedMode: null, bestStartFrame: null, bestBearingDeg: null, unflyableReason,
          ...(unflyableDetail ? { unflyableDetail } : {})
        }
      }));
      await waitFor(() => expect(host.querySelector('.route-suggest-empty')?.textContent).toBe(label));
      const status = host.querySelector('.route-suggest-empty')!;
      expect(status.getAttribute('role')).toBe('status');
      expect(status.getAttribute('data-tone')).toBe(tone);
      expect(host.querySelector('.route-suggest-pill')).toBeNull();
    } finally { session.restore(null, false); }
  });

  it('reseeds off-screen suggestNow() at the panned view in target timezone, aborts on moveend back in view, cleans up 0-route replies, and restores in 1 Undo', async () => {
    const build = makeBuild('gfs', '2026-03-30T00:00:00Z', 36, '20260330T000000Z-00000000-0000-4000-8000-000000000099');
    build.manifest.expiresAt = '2099-01-01T00:00:00.000Z';
    const store = createPreviewStore(createStartup('', null, false).initial);
    // h15 = 2026-03-30T15:00Z -> 2026-03-30 in Europe/Paris, 2026-03-31 (04:00 NZDT) in Pacific/Auckland.
    store.writer.forecast({ build, selectedFrame: 'h15', timeZone: 'Europe/Paris' });

    let pannedToNz = false;
    Object.defineProperties(root, { clientWidth: { value: 400 }, clientHeight: { value: 600 } });
    root.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 600, width: 400, height: 600, x: 0, y: 0, toJSON: () => ({}) });
    const listeners = new Map<string, Set<() => void>>();
    const baseMap = mockMap(root);
    const map = {
      ...baseMap,
      on: vi.fn((ev: string, fn: () => void) => {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev)!.add(fn);
      }),
      off: vi.fn((ev: string, fn: () => void) => { listeners.get(ev)?.delete(fn); }),
      fitBounds: vi.fn(),
      getCenter: () => pannedToNz ? { lat: -43.985, lng: 170.465 } : { lat: 45, lng: 8 },
      getBounds: () => pannedToNz ? viewBounds(160, -90, 200, 90) : viewBounds(-180, -90, 20, 90),
      unproject: ([x, y]: [number, number]) => {
        const pt = pannedToNz
          ? { lat: -43.985 + (y - 300) * 0.001, lng: 170.465 + (x - 200) * 0.001 }
          : { lat: 45 + (y - 300) * 0.001, lng: 8 + (x - 200) * 0.001 };
        return { ...pt, wrap: () => pt };
      }
    };

    const pendingQueue: { spec: ForecastRequestSpec; resolve: (r: Response) => void }[] = [];
    const request = vi.fn((spec: ForecastRequestSpec) => {
      const url = new URL(spec.url);
      if (url.searchParams.get('lon') === '8.00000') {
        const est = openEstimate(build.manifest.buildId, 111);
        const body = url.searchParams.get('controlled') === 'include' ? { ...est, controlled: 'include' as const } : est;
        const response = Promise.resolve(Response.json(body));
        return { response, settled: response.then(() => {}), promote() {}, cancel() {} };
      }
      let resolve!: (r: Response) => void;
      const response = new Promise<Response>(r => { resolve = r; });
      pendingQueue.push({ spec, resolve });
      return { response, settled: response.then(() => {}), promote() {}, cancel() {} };
    });

    const ctx = routeContext(store, map, request);
    ctx.live.camera = {
      zoneAt: (_lat: number, lon: number) => lon > 160
        ? { timeZone: 'Pacific/Auckland', fallback: false }
        : { timeZone: 'Europe/Paris', fallback: false }
    } as never;
    const hint = vi.fn(), selectFrame = vi.fn();
    const mtJohn = { lat: -43.98504, lon: 170.46503, name: 'Mt John', altitude: 1020 };
    const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
      root, hint, snap: () => null,
      launch: at => at.lon > 160 ? mtJohn : null,
      selectFrame, openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });

    try {
      session.fromPoint({ lat: 45, lon: 8, name: 'Annecy', altitude: 600 });
      const planner = ctx.live.channels[0] as RoutePlanner;
      const button = (sel: string) => host.querySelector<HTMLButtonElement>(sel)!;
      await waitFor(() => expect(button('.route-suggest-pill[data-mode=open]')?.textContent).toContain('111 km'));
      const alpsPts = planner.points();
      const alpsBriefing = session.briefing();

      // 1. Pan to NZ (Alps route now off-screen) and click Suggest -> queries Mt John with Pacific/Auckland solar date (2026-03-31).
      pannedToNz = true;
      button('.route-suggest-btn').click();
      const firstNz = await waitFor(() => {
        expect(pendingQueue.length).toBe(1);
        return pendingQueue.shift()!;
      });
      expect(Object.fromEntries(new URL(firstNz.spec.url).searchParams)).toEqual({
        lat: '-43.98504', lon: '170.46503', time: '2026-03-31', polar: 'pg-sport', ground: '1020'
      });

      // Pan back to Alps before NZ reply arrives -> moveend cancels reseedOrigin and aborts the NZ request.
      pannedToNz = false;
      for (const fn of listeners.get('moveend') ?? []) fn();
      expect(firstNz.spec.init!.signal!.aborted).toBe(true);
      expect(planner.points()).toEqual(alpsPts);
      await waitFor(() => expect(button('.route-suggest-pill[data-mode=open]')?.textContent).toContain('111 km'));

      // 2. Pan to NZ again and receive a 0-route ('hazard') reply -> clears reseedOrigin, formats hint in target Pacific/Auckland timezone, keeps Alps route intact.
      pannedToNz = true;
      button('.route-suggest-btn').click();
      const emptyNz = await waitFor(() => {
        expect(pendingQueue.length).toBe(1);
        return pendingQueue.shift()!;
      });
      const emptyEst = openEstimate(build.manifest.buildId, 0);
      emptyNz.resolve(Response.json({
        ...emptyEst,
        origin: { lat: -43.985, lon: 170.465, name: 'Mt John', groundM: 1020 },
        routes: [],
        summary: {
          ...emptyEst.summary, recommendedMode: null, bestStartFrame: null, bestBearingDeg: null,
          unflyableReason: 'hazard',
          unflyableDetail: { cause: 'gusts', scope: 'start', windKmh: 62, validTime: '2026-03-31T01:00:00.000Z' }
        }
      }));
      await waitFor(() => expect(hint).toHaveBeenCalledWith('Gusts 62 km/h · 14:00'));
      expect(planner.points()).toEqual(alpsPts);
      expect(host.querySelector('.route-suggest-empty')).toBeNull();

      // 3. Click Suggest at NZ again and receive a closed O&R task -> unpacks onto Mt John reseedOrigin with zero extra fetches, and 1 Undo restores Alps!
      button('.route-suggest-btn').click();
      const okNz = await waitFor(() => {
        expect(pendingQueue.length).toBe(1);
        return pendingQueue.shift()!;
      });
      const nzStart = build.manifest.frames[23]!.validTime; // h23 = 2026-03-30T23:00Z (12:00 NZDT)
      const nzOrigin = { lat: -43.985, lon: 170.465, groundM: 1020 };
      const nzTurn = { lat: -44.45, lon: 170.12, name: 'Omarama', groundM: 430 };
      okNz.resolve(Response.json({
        version: 1, model: 'gfs', buildId: build.manifest.buildId, localSolarDate: '2026-03-31',
        origin: nzOrigin, polar: 'pg-sport', trimSpeedKmh: 39,
        routes: [{
          mode: 'oar', turnpoints: [nzOrigin, nzTurn, { ...nzOrigin, name: 'Goal' }],
          closed: true, distanceKm: 105, xcMultiplier: 1, xcPoints: 105,
          legShares: [0.5, 0.5], legSpeedsKmh: [32, 26], launchDwellSeconds: 900,
          startFrame: 'h23', startTime: nzStart,
          arrivalTime: new Date(Date.parse(nzStart) + 220 * 60_000).toISOString(), durationMinutes: 220,
          averageSpeedKmh: 29, cruxClearanceM: 900, meanClimbMps: 2.1,
          robustLate30m: true, domainClipped: false
        }],
        summary: {
          recommendedMode: 'oar', bestStartFrame: 'h23', bestBearingDeg: 210, unflyableReason: null,
          maxOpenKm: 0, maxFaiTriangleKm: 0, maxFlatTriangleKm: 0, maxOutAndReturnKm: 105
        }
      }));

      await waitFor(() => expect(button('.route-suggest-pill[data-mode=oar]')?.getAttribute('aria-pressed')).toBe('true'));
      expect(pendingQueue.length).toBe(0);
      expect(planner.points()).toEqual([
        { lat: mtJohn.lat, lon: mtJohn.lon, name: 'Mt John', launchAltM: 1020 },
        { lat: nzTurn.lat, lon: nzTurn.lon, name: 'Omarama' },
        { lat: mtJohn.lat, lon: mtJohn.lon, name: 'Goal', launchAltM: 1020 }
      ]);
      expect(selectFrame).toHaveBeenCalledWith('h23');
      expect(map.fitBounds).toHaveBeenCalled();

      // Single Undo step restores the entire Alps route and briefing.
      await waitFor(() => expect(button('[aria-label="Undo"]').disabled).toBe(false));
      button('[aria-label="Undo"]').click();
      expect(planner.points()).toEqual(alpsPts);
      expect(session.briefing()).toEqual(alpsBriefing);
      expect(selectFrame).toHaveBeenLastCalledWith('h15');

      // 4. Off-screen Suggest with Include controlled airspace withholds auto-apply, shows Windy + Model edge together, and applies on pill pick!
      include().click();
      await waitFor(() => expect(button('.route-suggest-pill[data-mode=open]')?.textContent).toContain('Check clearance'));
      button('.route-suggest-btn').click();
      const ctlNz = await waitFor(() => {
        expect(pendingQueue.length).toBe(1);
        return pendingQueue.shift()!;
      });
      expect(new URL(ctlNz.spec.url).searchParams.get('controlled')).toBe('include');
      ctlNz.resolve(Response.json({
        version: 1, model: 'gfs', buildId: build.manifest.buildId, localSolarDate: '2026-03-31',
        origin: nzOrigin, polar: 'pg-sport', trimSpeedKmh: 39, controlled: 'include',
        routes: [{
          mode: 'oar', turnpoints: [nzOrigin, nzTurn, { ...nzOrigin, name: 'Goal' }],
          closed: true, distanceKm: 105, xcMultiplier: 1, xcPoints: 105,
          legShares: [0.5, 0.5], legSpeedsKmh: [32, 26], launchDwellSeconds: 900,
          startFrame: 'h23', startTime: nzStart,
          arrivalTime: new Date(Date.parse(nzStart) + 220 * 60_000).toISOString(), durationMinutes: 220,
          averageSpeedKmh: 29, cruxClearanceM: 900, meanClimbMps: 2.1,
          robustLate30m: true, domainClipped: true, windAdvisory: true
        }],
        summary: {
          recommendedMode: 'oar', bestStartFrame: 'h23', bestBearingDeg: 210, unflyableReason: null,
          maxOpenKm: 0, maxFaiTriangleKm: 0, maxFlatTriangleKm: 0, maxOutAndReturnKm: 105
        }
      }));
      await waitFor(() => {
        const pill = button('.route-suggest-pill[data-mode=oar]');
        expect(pill.disabled).toBe(false);
        expect(pill.getAttribute('aria-label')).toContain('Check clearance, Windy, Model edge');
      });
      expect(planner.points()).toEqual(alpsPts); // withheld until explicit confirmation!
      button('.route-suggest-pill[data-mode=oar]').click();
      await waitFor(() => expect(button('.route-suggest-pill[data-mode=oar]').getAttribute('aria-pressed')).toBe('true'));
      expect(planner.points()[0]).toEqual({ lat: mtJohn.lat, lon: mtJohn.lon, name: 'Mt John', launchAltM: 1020 });
      expect(session.briefing().routeControlled).toBe(true);
    } finally {
      session.restore(null, false);
    }
  });

  it('integrates per-leg suggested ground speeds without double-applying wind or blocking upwind O&R legs', async () => {
    const pts = [{ lat: 45, lon: 8 }, { lat: 45, lon: 8.86 }, { lat: 45, lon: 8 }];
    const frames = Array.from({ length: 8 }, (_, h) => ({
      id: `h${10 + h}`,
      validMs: Date.parse('2026-07-15T10:00:00Z') + h * HOUR
    }));
    const build = fixtureBuild({ frames: frames.map(({ id, validMs }) => ({
      id, validTime: new Date(validMs).toISOString(),
      intervalStart: new Date(validMs - HOUR).toISOString(), intervalEnd: new Date(validMs).toISOString()
    })) });
    const legSpeedsMps = [45 / 3.6, 18 / 3.6], startMs = frames[0]!.validMs, launchDwellMs = 1800 * 1000;
    const plan = { startMs, speedMps: 26 / 3.6, speedMode: 'ground' as const, frames, legSpeedsMps, launchDwellMs };
    const stillSamples = planSamples(pts, {
      ...plan, minSpacingM: 10_000, perFrame: 4, legSpeedMps: legSpeedsMps
    });
    const windyVal: RouteSampleValues = {
      covered: true, noLift: false, night: false, liftMslM: 2600, liftAglM: 2000, climbMps: 2.0,
      cloudBaseM: null, overdeveloped: false, lowCloud: false, thermalTopM: null, lclM: null,
      wStarMps: 2.25, windFromDeg: 270, windMps: 5, hazard: null, advisories: [],
      surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null
    };
    const res = await integrateRoute(
      pts,
      plan,
      { samples: stillSamples, values: stillSamples.map(() => windyVal) },
      async s => s.map(() => windyVal)
    );
    expect(res.blockedAtM).toBeNull();
    expect(res.legSpeedMps[0]).toBeCloseTo(12.5, 4);
    expect(res.legSpeedMps[1]).toBeCloseTo(5, 4);
    const cumulative = cumulativeM(pts), leg = cumulative[1]!, end = cumulative[2]!;
    const expected = startMs + HOUR / 2 + (leg / 12.5 + (end - leg) / 5) * 1000;
    expect(etaAt(res.samples, end, res.speedSpans, startMs, null, launchDwellMs)).toBeCloseTo(expected, -1);
    expect(distanceAt(res.samples, startMs + HOUR / 4, res.speedSpans, startMs, launchDwellMs)).toBe(0);
    expect(distanceAt(res.samples, startMs + HOUR, res.speedSpans, startMs, launchDwellMs)).toBeCloseTo(22_500, 2);
    const hazards = traverseRouteHazardCells(build, pts, { ...plan, ...res });
    expect(hazards.samples.some(s => s.frame === 'h16' && s.leg === 1)).toBe(true);
    const [later] = sensitivity.evaluateSensitivity({ readIfLoaded: (_, sample) => ({
      hit: true, value: sample.frame === 'h16' ? { ...windyVal, hazard: 'storm' } : windyVal
    }) }, build, {
      ...plan, ...res, points: pts, cumulative, scheduledLegSpeedsMps: legSpeedsMps,
      groundAt: cumulative, ground: Float32Array.of(600, 600, 600), turnpointGround: [600, 600, 600]
    }, frames);
    expect(later).toMatchObject({ available: true, focusFrame: 'h16', limitingLeg: 1, verdict: { kind: 'hazard' } });
    expect(later?.available && later.arrivalMs).toBeCloseTo(expected + HOUR / 2, -1);
  });

  it('initializes RouteEditor with slate dark-chrome colours when Satellite is active on a light base theme', () => {
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.intent({ theme: 'stone', satelliteVisible: true, satelliteActive: true });
    const layers = new Map<string, { paint?: Record<string, unknown> }>();
    const sources = new Set<string>();
    const map = {
      ...mockMap(root),
      getCenter: () => ({ lat: 45, lng: 8 }),
      getLayersOrder: () => ['terrain-relief'],
      getSource: (id: string) => sources.has(id) ? { setData: vi.fn() } : undefined,
      addSource: (id: string) => { sources.add(id); },
      removeSource: (id: string) => { sources.delete(id); },
      getLayer: (id: string) => layers.get(id),
      addLayer: (spec: { id: string; paint?: Record<string, unknown> }) => { layers.set(spec.id, spec); },
      removeLayer: (id: string) => { layers.delete(id); },
      listImages: () => []
    };
    const ctx = routeContext(store, map);
    const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
      root, hint: vi.fn(), snap: () => null, launch: () => null, selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });
    try {
      session.restore(encodeRoute([{ lat: 45, lon: 8 }, { lat: 45.5, lon: 8.5 }]), false);
      expect(layers.get('av-route-line')?.paint?.['line-color']).toBe('#f8fafc');
      expect(layers.get('av-route-casing')?.paint?.['line-color']).toBe('#0b1b28');
      ctx.live.channels[0]!.update({ ...store.view.intent.peek(), theme: 'stone', satelliteActive: false });
      expect(layers.get('av-route-line')?.paint?.['line-color']).toBe('#16324f');
      expect(layers.get('av-route-casing')?.paint?.['line-color']).toBe('#ffffff');
    } finally {
      session.restore(null, false);
    }
  });

  it.each([
    ['Air', () => [...host.querySelectorAll<HTMLButtonElement>('.route-speed-mode button')].find(b => b.textContent === 'Air')!],
    ['Faster', () => host.querySelector<HTMLButtonElement>('[aria-label="Faster"]')!],
    ['+15m', () => host.querySelector<HTMLButtonElement>('[aria-label="15 minutes later"]')!],
    ['another wing', () => host.querySelector<HTMLButtonElement>('.route-wing-choices button[aria-label="HG: Hang glider"]')!]
  ] as const)('restores speed, mode, wing, start, leg speeds and arrival on Undo after adding a turnpoint and pressing %s', async (label, button) => {
    const initial = makeBuild('gfs', '2026-03-30T00:00:00Z', 24, '20260330T000000Z-00000000-0000-4000-8000-000000000019');
    initial.manifest.expiresAt = '2099-01-01T00:00:00.000Z';
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build: initial, selectedFrame: 'h10', timeZone: 'UTC' });
    const map = { ...mockMap(root), getCenter: () => ({ lat: 45, lng: 8 }) };
    const ctx = routeContext(store, map);
    const selectFrame = vi.fn((id: string) => store.writer.forecast({ selectedFrame: id }));
    const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
      root, hint: vi.fn(), snap: () => null, launch: () => null,
      selectFrame, openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });
    const A = { lat: 45, lon: 8, name: 'A' };
    const api = vi.spyOn((await import('./route-suggestions')).routeSuggestions, 'fetchRouteEstimate').mockImplementation(async (_o, b, q) => ({
      version: 1,
      model: b.manifest.model, buildId: b.manifest.buildId, localSolarDate: '2026-03-30',
      origin: { lat: 45, lon: 8, name: 'A', groundM: 600 },
      polar: q.polar ?? 'pg-sport', trimSpeedKmh: 39,
      routes: [{
        mode: 'oar', turnpoints: [{ lat: 45, lon: 8, name: 'A', groundM: 600 }, { lat: 45, lon: 8.64, groundM: 600 }, { lat: 45, lon: 8, name: 'A', groundM: 600 }],
        closed: true, distanceKm: q.polar === 'hang-glider' ? 120 : 100, xcMultiplier: 1, xcPoints: 100,
        legShares: [0.5, 0.5], legSpeedsKmh: [45, 18], launchDwellSeconds: 1800,
        startFrame: 'h10', startTime: '2026-03-30T10:00:00.000Z',
        arrivalTime: '2026-03-30T14:23:00.000Z', durationMinutes: 263,
        averageSpeedKmh: 26, cruxClearanceM: 1100, meanClimbMps: 1.8,
        robustLate30m: true, domainClipped: false
      }],
      summary: {
        recommendedMode: 'oar', bestStartFrame: 'h10', bestBearingDeg: 90, unflyableReason: null,
        maxOpenKm: 0, maxFaiTriangleKm: 0, maxFlatTriangleKm: 0, maxOutAndReturnKm: 100
      }
    }));
    const readSpy = vi.spyOn(RouteForecast.prototype, 'read').mockImplementation(async (_, samples) => samples.map(() => ({
      covered: true, noLift: false, night: false, liftMslM: 2600, liftAglM: 2000, climbMps: 1.8,
      cloudBaseM: null, overdeveloped: false, lowCloud: false, thermalTopM: null, lclM: null,
      wStarMps: 2.1, windFromDeg: 270, windMps: 5, hazard: null, advisories: [],
      surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null
    })));
    const groundSpy = vi.spyOn(routeGround, 'groundEnvelope').mockImplementation(async (points, _, groundAt) => {
      const high = new Float32Array(groundAt.length).fill(600);
      return { high, low: high, mid: high, turnpoints: new Float32Array(points.length).fill(600), failed: false };
    });

    try {
      session.fromPoint(A);
      await waitFor(() => expect(host.querySelector('.route-suggest-pill[data-mode=oar]')).not.toBeNull());
      host.querySelector<HTMLButtonElement>('.route-suggest-pill[data-mode=oar]')!.click();
      await waitFor(() => {
        const txt = host.querySelector('.route-times')?.textContent ?? '';
        expect(txt).toContain('–');
        expect(txt).not.toContain('…');
      });

      const pickedBriefing = session.briefing();
      const pickedWing = store.view.intent.peek().xcPolar ?? 'pg-sport';
      const pickedArrival = host.querySelector('.route-times')?.textContent ?? '';

      const planner = ctx.live.channels[0] as RoutePlanner;
      groundSpy.mockClear();
      planner.edit([...planner.points(), { lat: 45.2, lon: 8.3 }]);
      await waitFor(() => {
        expect(groundSpy).toHaveBeenCalledTimes(1);
        expect(host.querySelector<HTMLButtonElement>('[aria-label="Undo"]')?.disabled).toBe(false);
        const txt = host.querySelector('.route-times')?.textContent ?? '';
        expect(txt).not.toBe(pickedArrival);
        expect(txt).not.toContain('…');
        expect(button()?.disabled).toBe(false);
      });

      button().click();
      if (label === 'another wing') {
        await waitFor(() => {
          expect(api.mock.calls.at(-1)?.[2].polar).toBe('hang-glider');
          expect(host.querySelector('.route-suggest-pill[data-mode=oar]')?.textContent).toContain('120');
        });
      }

      groundSpy.mockClear();
      host.querySelector<HTMLButtonElement>('[aria-label="Undo"]')!.click();

      expect(session.briefing()).toEqual(pickedBriefing);
      expect(store.view.intent.peek().xcPolar ?? 'pg-sport').toBe(pickedWing);
      if (label === 'another wing') expect(ctx.startup.preferences.fields().xcPolar).toBe('hang-glider');
      await waitFor(() => {
        expect(host.querySelector('.route-times')?.textContent).toBe(pickedArrival);
        expect(host.querySelector('.route-suggest-pill[data-mode=oar]')?.getAttribute('aria-pressed')).toBe('true');
      });
      expect(groundSpy).toHaveBeenCalledTimes(1);
    } finally {
      readSpy.mockRestore();
      groundSpy.mockRestore();
      api.mockRestore();
      session.restore(null, false);
    }
  });

  it('keeps speed and start unchanged on plain Undo of a turnpoint edit without a task schedule', async () => {
    const initial = makeBuild('gfs', '2026-03-30T00:00:00Z', 24, '20260330T000000Z-00000000-0000-4000-8000-000000000020');
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build: initial, selectedFrame: 'h10', timeZone: 'UTC' });
    const map = { ...mockMap(root), getCenter: () => ({ lat: 45, lng: 8 }) };
    const ctx = routeContext(store, map);
    const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
      root, hint: vi.fn(), snap: () => null, launch: () => null,
      selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });
    const A = { lat: 45, lon: 8 }, B = { lat: 45.2, lon: 8.2 }, C = { lat: 45.3, lon: 8.4 };
    const readSpy = vi.spyOn(RouteForecast.prototype, 'read').mockImplementation(async (_, samples) => samples.map(() => ({
      covered: true, noLift: false, night: false, liftMslM: 2600, liftAglM: 2000, climbMps: 1.8,
      cloudBaseM: null, overdeveloped: false, lowCloud: false, thermalTopM: null, lclM: null,
      wStarMps: 2.1, windFromDeg: 270, windMps: 5, hazard: null, advisories: [],
      surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null
    })));
    const groundSpy = vi.spyOn(routeGround, 'groundEnvelope').mockImplementation(async (points, _, groundAt) => {
      const high = new Float32Array(groundAt.length).fill(600);
      return { high, low: high, mid: high, turnpoints: new Float32Array(points.length).fill(600), failed: false };
    });

    try {
      session.restore(encodeRoute([A, B]), false, { routeAt: '2026-03-30T10:00:00.000Z', routeSpeed: 20, routeSpeedMode: 'air' });
      const planner = ctx.live.channels[0] as RoutePlanner;
      groundSpy.mockClear();
      planner.edit([A, B, C]);
      await waitFor(() => {
        expect(groundSpy).toHaveBeenCalledTimes(1);
        expect(host.querySelector<HTMLButtonElement>('[aria-label="Undo"]')?.disabled).toBe(false);
        expect(host.querySelector<HTMLButtonElement>('[aria-label="15 minutes later"]')?.disabled).toBe(false);
      });

      host.querySelector<HTMLButtonElement>('[aria-label="Faster"]')!.click();
      host.querySelector<HTMLButtonElement>('[aria-label="15 minutes later"]')!.click();
      expect(session.briefing()).toEqual({ routeAt: '2026-03-30T10:15:00.000Z', routeSpeed: 21, routeSpeedMode: 'air' });

      host.querySelector<HTMLButtonElement>('[aria-label="Undo"]')!.click();
      expect(planner.points()).toHaveLength(2);
      expect(session.briefing()).toEqual({ routeAt: '2026-03-30T10:15:00.000Z', routeSpeed: 21, routeSpeedMode: 'air' });
    } finally {
      readSpy.mockRestore();
      groundSpy.mockRestore();
      session.restore(null, false);
    }
  });

  it('sends the launch tile altitude as ground for card Route, link restore, and snapped start, and omits it for plain, alt-0, and saved own points', async () => {
    const coronet = { lat: -44.9289, lon: 168.735, alt: 1130 };
    const zeroAlt = { lat: -44.95, lon: 168.72, alt: 0 };
    const ownSpot = { name: 'My Ridge', lat: -44.98, lon: 168.71, own: true as const };
    const plain = { lat: -44.99, lon: 168.70 };
    const goal = { lat: -44.85, lon: 168.85 };
    const tileKey = siteTileAt(coronet.lat, coronet.lon);
    const toDelta = (vals: number[]) => vals.map((v, i) => Math.round(v * 1e5) - (i ? Math.round(vals[i - 1]! * 1e5) : 0));
    const catalog = new SiteCatalog(url => url.endsWith(`/${tileKey}.json`) ? Promise.resolve({
      pge: {
        name: ['Coronet Peak', 'Flat Launch'],
        lat: toDelta([coronet.lat, zeroAlt.lat]),
        lon: toDelta([coronet.lon, zeroAlt.lon]),
        alt: [coronet.alt, zeroAlt.alt]
      }
    }) : Promise.reject(new Error('404')));
    catalog.want([tileKey], () => {});
    await new Promise(resolve => setTimeout(resolve));
    catalog.setSaved([ownSpot]);

    const build = makeBuild('gfs', '2026-03-30T00:00:00Z', 24, '20260330T000000Z-00000000-0000-4000-8000-000000000009');
    build.manifest.expiresAt = '2099-01-01T00:00:00.000Z';
    const store = createPreviewStore(createStartup('', null, false).initial);
    store.writer.forecast({ build, selectedFrame: 'h02', timeZone: 'Pacific/Auckland' });

    const seenGround: (string | null)[] = [];
    const request = vi.fn((spec: ForecastRequestSpec) => {
      const url = new URL(spec.url);
      if (url.pathname.endsWith('/route-estimate')) seenGround.push(url.searchParams.get('ground'));
      const response = Promise.resolve(Response.json(openEstimate(build.manifest.buildId)));
      return { response, settled: response.then(() => {}), promote() {}, cancel() {} };
    });

    Object.defineProperties(root, { clientWidth: { value: 400 }, clientHeight: { value: 800 } });
    root.getBoundingClientRect = () => ({ left: 0, top: 0, right: 400, bottom: 800, width: 400, height: 800, x: 0, y: 0, toJSON() {} });
    const map = {
      ...mockMap(root),
      getCenter: () => ({ lat: coronet.lat, lng: coronet.lon }),
      project: ([lon, lat]: [number, number]) => ({ x: 200 + (lon - coronet.lon) * 2000, y: 400 - (lat - coronet.lat) * 2000 }),
      unproject: ([x, y]: [number, number]) => ({
        lat: coronet.lat - (y - 400) / 2000, lng: coronet.lon + (x - 200) / 2000,
        wrap() { return { lat: this.lat, lng: this.lng }; }
      })
    };
    const ctx = routeContext(store, map, request);
    ctx.live.camera = { zoneAt: () => ({ timeZone: 'Pacific/Auckland', fallback: false }) } as never;

    const series = new PointSeriesController({
      pointSeries: () => ({ load: () => Promise.resolve({ layers: [], frames: [] }), dispose() {} })
    });
    const point = createPointWiring({
      root, map: map as never, store, series,
      build: () => store.view.forecast.value.build,
      selectedFrame: () => store.view.forecast.value.selectedFrame,
      mapOffsetMinutes: () => 0,
      displayedFrame: () => store.view.forecast.value.selectedFrame,
      wind: () => null, ensureLive: () => true, timeline: () => null,
      selectFrameById: () => {}, setViewMode: () => {}, setHorizon: () => {},
      destroyed: () => false, selectModel: () => {},
      siteAt: at => ({ site: catalog.at(at), saved: false }),
      siteChanged: () => {}, pointMoved: () => {}
    });

    const session = createRouteSession(ctx, { writeUrl: vi.fn() }, {
      root, hint: vi.fn(),
      snap: at => catalog.nearest(at, 500),
      launch: (at, radiusM) => catalog.nearest(at, radiusM),
      selectFrame: vi.fn(), openPoint: vi.fn(), closePoint: vi.fn(), opened: vi.fn()
    });

    const nextGround = async (trigger: () => void | Promise<void>) => {
      const before = seenGround.length;
      await trigger();
      await waitFor(() => expect(seenGround.length).toBeGreaterThan(before));
      return seenGround[before]!;
    };

    try {
      // 1. Open a launch in the point card and press Route: carries ground=1130.
      await point.open({ lat: coronet.lat, lon: coronet.lon }, 'card');
      const cardAt = point.at();
      expect(cardAt).toEqual({ lat: coronet.lat, lon: coronet.lon, name: 'Coronet Peak', altitude: 1130 });
      expect(await nextGround(() => { session.fromPoint(cardAt!); point.close(); })).toBe('1130');
      session.restore(null, false);

      // 2. Route opened from a link starting on a launch (coordinates only): carries ground=1130.
      session.restore(encodeRoute([{ lat: coronet.lat, lon: coronet.lon }, goal]), false);
      await waitFor(() => expect(host.querySelector<HTMLButtonElement>('[title="Suggest XC route"]')).not.toBeNull());
      expect(await nextGround(() => host.querySelector<HTMLButtonElement>('[title="Suggest XC route"]')!.click())).toBe('1130');
      session.restore(null, false);

      // 3. Fresh route starting on the in-view launch (atLaunch -> catalog.nearest): carries ground=1130.
      win.localStorage.removeItem(ROUTE_KEY);
      expect(await nextGround(() => session.toggle())).toBe('1130');
      session.restore(null, false);

      // 4. Plain point sends no ground; dragging TP0 onto the launch (RouteEditor snap -> catalog.nearest) carries ground=1130.
      expect(await nextGround(() => session.fromPoint(plain))).toBeNull();
      const plainPx = map.project([plain.lon, plain.lat]);
      const coronetPx = map.project([coronet.lon, coronet.lat]);
      expect(await nextGround(() => {
        root.dispatchEvent(new win.PointerEvent('pointerdown', { pointerId: 1, pointerType: 'mouse', button: 0, bubbles: true, clientX: plainPx.x, clientY: plainPx.y }) as unknown as Event);
        win.dispatchEvent(new win.PointerEvent('pointermove', { pointerId: 1, pointerType: 'mouse', bubbles: true, clientX: coronetPx.x, clientY: coronetPx.y }));
        win.dispatchEvent(new win.PointerEvent('pointerup', { pointerId: 1, pointerType: 'mouse', bubbles: true, clientX: coronetPx.x, clientY: coronetPx.y }));
      })).toBe('1130');
      session.restore(null, false);

      // 5. Launch with alt 0 in tile fixture sends no ground.
      await point.open({ lat: zeroAlt.lat, lon: zeroAlt.lon }, 'card');
      const zeroAt = point.at();
      expect(zeroAt).toEqual({ lat: zeroAlt.lat, lon: zeroAlt.lon, name: 'Flat Launch' });
      expect(await nextGround(() => { session.fromPoint(zeroAt!); point.close(); })).toBeNull();
      session.restore(null, false);

      // 6. Saved own place sends no ground.
      await point.open({ lat: ownSpot.lat, lon: ownSpot.lon }, 'card');
      const ownAt = point.at();
      expect(ownAt).toEqual({ lat: ownSpot.lat, lon: ownSpot.lon, name: ownSpot.name });
      expect(await nextGround(() => { session.fromPoint(ownAt!); point.close(); })).toBeNull();
      session.restore(null, false);
    } finally {
      point.feature.dispose();
      session.restore(null, false);
    }
  });
});
