import { reportPanel } from './exclusive-panels';
import { expect, it, vi } from 'vitest';
import { createRouteWiring } from './route-wiring';
import { ROUTE_CONTROLLED_KEY, ROUTE_KEY, ROUTE_RECENT_KEY } from '@av/versions';

import { zoneDateKey } from '@av/client';
import { fixtureBuild } from '~tests/forecast-fixture';
import type { ChannelView } from '../channels/channel';
import { createHistoryController } from '../features/navigation/history-controller';
import { createPreviewStore } from '../stores/app-store';
import { createCommands, pointCoordsText } from './command-handlers';
import type { PreviewContext } from './context';
import { createDisplayOps, type PreviewOps } from './display-ops';
import { installMapWiring } from './map-wiring';
import { createStartup } from './startup';
import { createUrlWiring } from './url-wiring';
import { onSpotCameraSettle, spotCameraTarget } from '../features/map/spot-camera';
import type { WindWiring } from './wind-wiring';

vi.mock('../features/ridge/ridge-release', () => ({ RIDGE_BUILD: 'ridge-v2-test', RIDGE_VISIBLE_ZOOM: 8.5 }));

function memoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() { return map.size; },
    clear() { map.clear(); },
    key(index: number) { return [...map.keys()][index] ?? null; },
    getItem(key: string) { return map.get(key) ?? null; },
    setItem(key: string, value: string) { map.set(key, value); },
    removeItem(key: string) { map.delete(key); }
  };
}

function setupFieldSwitch() {
  const build = fixtureBuild();
  const location = { search: `?model=gfs&t=${build.manifest.frames[0]!.validTime}&wind=1&clouds=1&rain=1` };
  vi.stubGlobal('window', { location });
  const storage = memoryStorage();
  const startup = createStartup(location.search, storage, false);
  const store = createPreviewStore(startup.initial);
  store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id, mapReady: true });
  store.writer.wind({ supported: true });

  const writes: { mode: 'push' | 'replace'; search: string }[] = [];
  const write = (mode: 'push' | 'replace', url: string) => {
    location.search = new URL(url, 'https://preview.test').search;
    writes.push({ mode, search: location.search });
  };
  const history = createHistoryController({
    pathname: () => '/',
    search: () => location.search,
    push: url => write('push', url),
    replace: url => write('replace', url)
  }, false);
  const cancelRestore = vi.spyOn(history, 'cancelRestore');

  const skyUpdates: ChannelView[] = [];
  const windControlStates: unknown[] = [];

  const windSet = vi.fn((state: Parameters<WindWiring['set']>[0], commit: boolean | 'defer' = true) => {
    const fixedWindHeight = typeof state.height === 'number' ? state.height : store.view.intent.value.fixedWindHeight;
    if (commit !== 'defer') {
      store.writer.intent({
        windStyle: state.style, windVisible: state.visible, windPaused: state.paused, windHeight: state.height, fixedWindHeight,
        ...(commit && state.visible ? { peeking: false } : {})
      });
    }
    if (commit) {
      windControlStates.push(state);
      startup.preferences.setWind(state, fixedWindHeight);
    }
    if (commit !== 'defer') ops.syncChannels();
    if (commit === true) ops.writeUrl('replace');
  });

  const mapZoomIn = vi.fn(), mapZoomOut = vi.fn(), mapJumpTo = vi.fn(), locationClear = vi.fn(() => true);
  const pointClose = vi.fn(), pointOpen = vi.fn(async (_at, _mode, done?: () => void) => { done?.(); });
  const ctx = {
    store, startup, history,
    live: {
      map: { getCenter: () => ({ lat: 46, lng: 7 }), getZoom: () => 10, zoomIn: mapZoomIn, zoomOut: mapZoomOut, jumpTo: mapJumpTo },
      point: { close: pointClose, open: pointOpen, hold: vi.fn(() => () => {}), settled: vi.fn(async () => {}), site: () => null, at: () => null, openSession: () => 1 },
      camera: { zoneReady: Promise.resolve() },
      channels: [{ update: (view: ChannelView) => { skyUpdates.push(view); }, clear() {}, destroy() {} }],
      sky: { select: vi.fn(), prepare: vi.fn() },
      wind: { set: windSet, session: { update: vi.fn() } },
      timeline: { cancelGesture: vi.fn(), update: vi.fn() },
      locationController: { clear: locationClear }
    },
    state: { pending: null, urlReady: true, selectingOverlay: false, previousField: null, outlook: null },
    aborted: () => false, mapFailed: () => false,
    build: () => store.view.forecast.value.build,
    forecast: () => store.view.forecast.value,
    intent: () => store.view.intent.value,
    selectedFrame: () => store.view.forecast.value.selectedFrame,
    forecastSession: { load: vi.fn(async () => true), loadAuto: vi.fn(), outlook: vi.fn(() => false), autoNext: vi.fn(() => null) }
  } as unknown as PreviewContext;

  const display = createDisplayOps(ctx, () => ops.writeUrl('replace'));
  const syncChannels = vi.spyOn(display, 'syncChannels');
  const focusRegion = vi.fn();
  const inView = vi.fn(() => true);
  display.updateOverlay = vi.fn();
  const ops: PreviewOps = { ...display, ...createUrlWiring(ctx, display), focusRegion, inView };

  return {
    ctx, ops, store, startup, storage, writes, location, skyUpdates, windSet, windControlStates, syncChannels, focusRegion, inView, cancelRestore, mapZoomIn, mapZoomOut, mapJumpTo, pointClose, pointOpen, locationClear,
    commands: createCommands(ctx, ops)
  };
}


it('copies coordinates as decimal degrees, latitude first, the way other map apps paste them', () => {
  expect(pointCoordsText({ lat: -45.031214, lon: 168.662699 })).toBe('-45.03121, 168.66270');
  // A longitude past the dateline wraps into -180 … 180.
  expect(pointCoordsText({ lat: 10, lon: 190 })).toBe('10.00000, -170.00000');
});

it('persists each XC choice and keeps it out of Ridge links', () => {
  const { commands, store, startup, writes, location } = setupFieldSwitch();
  commands.selectXcDistance();
  commands.setXcShape('triangle');
  commands.setXcWindow('day');
  commands.setXcPolar('pg-club');
  commands.setXcHatches(false);
  const choices = { xcShape: 'triangle', xcWindow: 'day', xcPolar: 'pg-club', xcHatches: false };
  expect(store.view.intent.peek()).toMatchObject({ ...choices, xcDistance: true, ridge: false });
  expect(startup.preferences.fields()).toMatchObject(choices);
  expect(writes.slice(-4).map(w => w.mode)).toEqual(['replace', 'replace', 'replace', 'replace']);
  expect(Object.fromEntries(new URLSearchParams(location.search))).toMatchObject({
    xc: '1', xcShape: 'triangle', xcWin: 'day', xcWing: 'pg-club', xcHaz: '0'
  });
  commands.selectRidge();
  expect(store.view.intent.peek()).toMatchObject({ ...choices, xcDistance: false, ridge: true });
  expect(location.search).not.toContain('xc');
});

it('syncs field overlays atomically on lift -> star-rating -> lift when wind is unchanged', () => {
  const test = setupFieldSwitch();
  const params = () => new URLSearchParams(test.location.search);

  expect(test.store.view.intent.value).toMatchObject({ requestedLayer: null, cloudsVisible: true, rainVisible: true, windVisible: true });

  // lift -> star-rating: clouds/rain turn off atomically before syncChannels and pushState.
  test.commands.selectLayer('star-rating');
  expect(test.store.view.intent.value).toMatchObject({ requestedLayer: 'star-rating', cloudsVisible: false, rainVisible: false, windVisible: true });
  expect(test.skyUpdates.at(-1)).toMatchObject({ requestedLayer: 'star-rating', cloudsVisible: false, rainVisible: false, windVisible: true });
  expect(params().get('layer')).toBe('star-rating');
  expect(params().get('clouds')).toBe('0');
  expect(params().get('rain')).toBe('0');
  expect(params().get('wind')).toBe('1');
  expect(test.syncChannels).toHaveBeenCalledTimes(1);
  expect(test.writes.map(w => w.mode)).toEqual(['replace']);
  expect(test.cancelRestore).toHaveBeenCalledTimes(1);
  expect(test.windSet).not.toHaveBeenCalled();
  expect(test.startup.preferences.fields().sets.lift).toEqual({ wind: true, clouds: true, rain: true });

  // star-rating -> lift: clouds/rain turn back on atomically in one syncChannels and one replaceState.
  test.commands.selectLayer('lift');
  expect(test.store.view.intent.value).toMatchObject({ requestedLayer: null, cloudsVisible: true, rainVisible: true, windVisible: true });
  expect(test.skyUpdates.at(-1)).toMatchObject({ requestedLayer: null, cloudsVisible: true, rainVisible: true, windVisible: true });
  expect(params().get('layer')).toBeNull();
  expect(params().get('clouds')).toBe('1');
  expect(params().get('rain')).toBe('1');
  expect(params().get('wind')).toBe('1');
  expect(test.syncChannels).toHaveBeenCalledTimes(2);
  expect(test.writes.map(w => w.mode)).toEqual(['replace', 'replace']);
  expect(test.cancelRestore).toHaveBeenCalledTimes(2);
  expect(test.windSet).not.toHaveBeenCalled();
});

it('draws Ridge in the chosen Field\'s place until a Field is picked, and links it', () => {
  const test = setupFieldSwitch();
  const params = () => new URLSearchParams(test.location.search);
  test.commands.selectLayer('star-rating');
  test.commands.selectRidge();
  expect(test.store.view.intent.value).toMatchObject({ ridge: true, requestedLayer: 'star-rating', liftVisible: true });
  expect(params().get('ridge')).toBe('1');
  expect(params().get('hatches')).toBe('0');
  test.commands.setRidgeHatches(true);
  expect(params().get('hatches')).toBe('1');
  expect(createStartup(test.location.search, memoryStorage(), false).initial.intent.ridgeHatches).toBe(true);
  expect(createStartup('?ridge=1', test.storage, false).initial.intent.ridgeHatches).toBe(true);
  expect(createStartup('?ridge=1&hatches=0', test.storage, false).initial.intent.ridgeHatches).toBe(false);
  test.commands.selectLayer('star-rating');
  expect(test.store.view.intent.value).toMatchObject({ ridge: false, requestedLayer: 'star-rating' });
  expect(params().get('ridge')).toBeNull();
  expect(params().get('hatches')).toBeNull();
});

it('syncs wind and sky overlays atomically without a spurious replaceState when wind differs across fields', () => {
  const test = setupFieldSwitch();
  const params = () => new URLSearchParams(test.location.search);

  // lift -> star-rating
  test.commands.selectLayer('star-rating');
  expect(test.writes.map(w => w.mode)).toEqual(['replace']);
  expect(test.syncChannels).toHaveBeenCalledTimes(1);

  // Toggle wind OFF on star-rating (writes replaceState and remembers wind: false for star-rating).
  test.commands.toggleWeatherLayer('wind');
  expect(test.store.view.intent.value.windVisible).toBe(false);
  expect(params().get('wind')).toBe('0');
  expect(test.writes.map(w => w.mode)).toEqual(['replace', 'replace']);
  expect(test.syncChannels).toHaveBeenCalledTimes(2);
  expect(test.startup.preferences.fields().sets['star-rating']).toEqual({ wind: false, clouds: false, rain: false });

  // star-rating -> lift: wind turns back ON, clouds/rain turn ON, single syncChannels and single replace.
  test.syncChannels.mockClear();
  test.writes.length = 0;
  test.windSet.mockClear();
  test.commands.selectLayer('lift');
  expect(test.store.view.intent.value).toMatchObject({ requestedLayer: null, cloudsVisible: true, rainVisible: true, windVisible: true });
  expect(test.skyUpdates.at(-1)).toMatchObject({ requestedLayer: null, cloudsVisible: true, rainVisible: true, windVisible: true });
  expect(params().get('layer')).toBeNull();
  expect(params().get('clouds')).toBe('1');
  expect(params().get('rain')).toBe('1');
  expect(params().get('wind')).toBe('1');
  expect(test.windSet).toHaveBeenCalledTimes(1);
  expect(test.windSet).toHaveBeenCalledWith(expect.objectContaining({ visible: true }), 'defer');
  expect(test.windControlStates.at(-1)).toMatchObject({ visible: true });
  expect(test.syncChannels).toHaveBeenCalledTimes(1);
  expect(test.writes.map(w => w.mode)).toEqual(['replace']);

  // lift -> star-rating: wind turns OFF again, clouds/rain turn OFF, single syncChannels and single replace.
  test.syncChannels.mockClear();
  test.writes.length = 0;
  test.windSet.mockClear();
  test.commands.selectLayer('star-rating');
  expect(test.store.view.intent.value).toMatchObject({ requestedLayer: 'star-rating', cloudsVisible: false, rainVisible: false, windVisible: false });
  expect(test.skyUpdates.at(-1)).toMatchObject({ requestedLayer: 'star-rating', cloudsVisible: false, rainVisible: false, windVisible: false });
  expect(params().get('layer')).toBe('star-rating');
  expect(params().get('clouds')).toBe('0');
  expect(params().get('rain')).toBe('0');
  expect(params().get('wind')).toBe('0');
  expect(test.windSet).toHaveBeenCalledTimes(1);
  expect(test.windSet).toHaveBeenCalledWith(expect.objectContaining({ visible: false }), 'defer');
  expect(test.windControlStates.at(-1)).toMatchObject({ visible: false });
  expect(test.syncChannels).toHaveBeenCalledTimes(1);
  expect(test.writes.map(w => w.mode)).toEqual(['replace']);
});

it('zooms the map in and out, skipping animation when reduced motion is preferred', () => {
  const test = setupFieldSwitch();
  let reduced = false;
  vi.stubGlobal('window', {
    location: test.location,
    matchMedia: (query: string) => ({ matches: reduced && query === '(prefers-reduced-motion: reduce)' })
  });

  test.commands.zoomIn();
  test.commands.zoomOut();
  expect(test.mapZoomIn).toHaveBeenLastCalledWith(undefined);
  expect(test.mapZoomOut).toHaveBeenLastCalledWith(undefined);

  reduced = true;
  test.commands.zoomIn();
  test.commands.zoomOut();
  expect(test.mapZoomIn).toHaveBeenLastCalledWith({ duration: 0 });
  expect(test.mapZoomOut).toHaveBeenLastCalledWith({ duration: 0 });
});

/** The startup route handle with the planner chunk never loading. */
const idleRoute = (ctx: PreviewContext, ops: PreviewOps) => createRouteWiring(ctx, ops, { root: {} as HTMLElement, load: () => new Promise(() => {}) } as unknown as Parameters<typeof createRouteWiring>[2]);

it('clearLocationData clears saved location, camera, recent places and routes without deleting offline packs, also without a map', () => {
  const test = setupFieldSwitch();
  vi.stubGlobal('localStorage', test.storage);
  try {
    // The address carries the camera, as once the map has loaded.
    test.ops.writeUrl('replace');
    test.storage.setItem('av.view.v1', JSON.stringify({ lat: '45.8600', lon: '6.2100', z: '10' }));
    test.storage.setItem('preview-recent-sites', JSON.stringify([{ name: 'Annecy', lat: 45.86, lon: 6.21 }]));
    test.storage.setItem(ROUTE_RECENT_KEY, JSON.stringify(['route-a 1', 'route-b 2']));
    test.storage.setItem(ROUTE_KEY, 'route-b');
    test.storage.setItem(ROUTE_CONTROLLED_KEY, 'route-b');
    test.storage.setItem('av.packs', '1');
    // An older app's `1`: the stored route is the one kept offline.
    test.storage.setItem('av.route.offline', '1');
    test.storage.setItem('av.places.v1', JSON.stringify([{ name: 'Home', lat: 45.86, lon: 6.21 }]));
    test.storage.setItem('av.units', 'imperial');

    // No route handle: the map failed to start.
    test.commands.clearLocationData();
    // An hour change writes the address, and with it the view.
    test.store.writer.forecast({ selectedFrame: test.store.view.forecast.value.build!.manifest.frames[1]!.id });
    test.ops.writeUrl('replace');

    expect(test.locationClear).toHaveBeenCalledTimes(1);
    for (const key of ['av.view.v1', 'preview-recent-sites', ROUTE_RECENT_KEY, ROUTE_KEY, ROUTE_CONTROLLED_KEY]) expect(test.storage.getItem(key)).toBeNull();
    expect(test.startup.preferences.recentSites()).toEqual([]);
    // Offline packs, the route kept offline, starred places, and display preferences stay intact.
    expect(test.storage.getItem('av.packs')).toBe('1');
    expect(test.storage.getItem('av.route.offline')).toBe('route-b');
    expect(test.storage.getItem('av.places.v1')).not.toBeNull();
    expect(test.storage.getItem('av.units')).toBe('imperial');
    expect(test.store.view.notices.value.hint).toBe('Location data cleared');

    // Once the map moves, the new view is stored.
    Object.assign(test.ctx.live.map!, { getCenter: () => ({ lat: 46.5, lng: 7.5 }) });
    test.ops.writeUrl('replace');
    expect(JSON.parse(test.storage.getItem('av.view.v1')!)).toMatchObject({ lat: '46.5000', lon: '7.5000' });
  } finally {
    vi.unstubAllGlobals();
  }
});

it('suppresses late site resolution until the next point visit and reports incomplete clears', () => {
  const test = setupFieldSwitch();
  vi.stubGlobal('localStorage', test.storage);
  const site = { name: 'Annecy', lat: 45.86, lon: 6.21 };
  const prefs = test.startup.preferences;
  try {
    test.commands.clearLocationData();
    prefs.rememberSite(1, site);
    expect(prefs.recentSites()).toEqual([]);
    prefs.rememberSite(2, site);
    expect(prefs.recentSites()).toEqual([site]);
    const remove = test.storage.removeItem;
    test.storage.removeItem = key => {
      if (key === 'preview-recent-sites') throw new Error('blocked');
      remove(key);
    };
    test.storage.setItem(ROUTE_RECENT_KEY, 'old');
    test.commands.clearLocationData();
    expect(test.store.view.notices.value.hint).toBe('Couldn\'t clear all location data');
    expect(test.storage.getItem(ROUTE_RECENT_KEY)).toBeNull();
    expect(prefs.recentSites()).toEqual([site]);
  } finally { vi.unstubAllGlobals(); }
});

it('clearLocationData keeps a route opening from a link and one set aside before the planner loads', () => {
  const test = setupFieldSwitch();
  vi.stubGlobal('localStorage', test.storage);
  test.ctx.live.route = idleRoute(test.ctx, test.ops);
  try {
    for (const panel of ['route', 'aside'] as const) {
      test.storage.setItem(ROUTE_KEY, 'route-a');
      test.storage.setItem(ROUTE_RECENT_KEY, JSON.stringify(['route-b 1']));
      reportPanel(panel, true);
      test.commands.clearLocationData();
      reportPanel(panel, false);
      expect([test.storage.getItem(ROUTE_KEY), test.storage.getItem(ROUTE_RECENT_KEY)]).toEqual(['route-a', null]);
    }
    test.commands.clearLocationData();
    expect(test.storage.getItem(ROUTE_KEY)).toBeNull();
  } finally {
    reportPanel('route', false); reportPanel('aside', false);
    vi.unstubAllGlobals();
  }
});

it('stages focusRegion on regional model switches so a failed load keeps camera and pending site intact', async () => {
  const test = setupFieldSwitch();
  const committed = test.store.view.forecast.value.build;
  test.inView.mockReturnValue(false);
  const shared = { site: { lat: -45.03, lon: 168.66 }, view: { mode: 'expanded', chart: 'meteogram' }, arriving: true } as const;
  test.ctx.state.pending = shared;

  // Failed switch: camera never moves, pending site and its chart stay (#2076), committed build and model stay intact.
  const load = vi.spyOn(test.ctx.forecastSession, 'load').mockResolvedValueOnce(false);
  await test.commands.selectModel('icon-eu');
  expect(load).toHaveBeenCalledWith('icon-eu', undefined, true);
  expect(test.focusRegion).not.toHaveBeenCalled();
  expect(test.ctx.state.pending).toBe(shared);
  expect(test.store.view.forecast.value.build).toBe(committed);
  expect(test.store.view.intent.value.model).toBe('gfs');

  // Successful switch: focusRegion waits until load resolves, then pans to the target model's region.
  let finishLoad!: (committed: boolean) => void;
  load.mockImplementationOnce(() => new Promise<boolean>(resolve => { finishLoad = resolve; }));
  const switching = test.commands.selectModel('icon-eu');
  await Promise.resolve();
  expect(test.focusRegion).not.toHaveBeenCalled();

  finishLoad(true);
  await switching;
  expect(test.focusRegion).toHaveBeenCalledTimes(1);
  expect(test.focusRegion).toHaveBeenCalledWith('icon-eu');
  expect(test.ctx.state.pending?.site).toBeUndefined();
});

it('keeps a waiting site set aside when a second away switch replaces the first', async () => {
  const test = setupFieldSwitch();
  test.inView.mockReturnValue(false);
  test.ctx.state.pending = { site: { lat: -45.03, lon: 168.66 }, view: null, arriving: false };
  const finish: ((committed: boolean) => void)[] = [];
  vi.spyOn(test.ctx.forecastSession, 'load').mockImplementation(() => new Promise<boolean>(resolve => { finish.push(resolve); }));
  const first = test.commands.selectModel('icon-eu'), second = test.commands.selectModel('av-wrf');
  // The second choice cancels the first: that load ends uncommitted while the second still loads.
  finish[0]!(false);
  await first;
  expect(test.ctx.state.pending?.site).toBeUndefined();
  finish[1]!(true);
  await second;
  expect(test.ctx.state.pending?.site).toBeUndefined();
  expect(test.focusRegion).toHaveBeenCalledWith('av-wrf');
});

it.each(['pickPoint', 'closePoint', 'openWindgramAt'] as const)('a %s during a failed away switch stays: no site, chart or glide comes back (#2275)', async how => {
  const test = setupFieldSwitch();
  Object.assign(test.ctx.live, { camera: { zoneReady: Promise.resolve(), sync: () => ({ changed: false }) } });
  Object.assign(test.ctx.live.point!, { open: vi.fn(async () => {}), feature: { current: null } });
  test.inView.mockReturnValue(false);
  test.ctx.state.pending = { site: { lat: -45.03, lon: 168.66 }, view: { mode: 'expanded', chart: 'meteogram' }, arriving: true };
  let fail!: (committed: boolean) => void;
  vi.spyOn(test.ctx.forecastSession, 'load').mockImplementationOnce(() => new Promise<boolean>(resolve => { fail = resolve; }));
  const switching = test.commands.selectModel('icon-eu');
  if (how === 'closePoint') test.commands.closePoint(); else void test.commands[how]!({ lat: 46, lon: 7 });
  const picked = test.ctx.state.pending;
  fail(false);
  await switching;
  expect(test.ctx.state.pending).toBe(picked);
  expect(test.ctx.state.pending?.site).not.toEqual({ lat: -45.03, lon: 168.66 });
  test.ops.writeUrl('replace');
  expect(test.location.search).not.toContain('site=-45.03');
});

it('brings a glide a link still has to open back after a failed away switch (#2275)', async () => {
  const test = setupFieldSwitch();
  test.inView.mockReturnValue(false);
  const glide = { glide: { from: { lat: 40, lon: -100 } } };
  test.ctx.state.pending = glide;
  vi.spyOn(test.ctx.forecastSession, 'load').mockResolvedValueOnce(false);
  await test.commands.selectModel('icon-eu');
  expect(test.ctx.state.pending).toBe(glide);
});

it('opens the next model on the hour Auto shows when no hour was asked (#985)', async () => {
  const test = setupFieldSwitch();
  const frames = test.store.view.forecast.value.build!.manifest.frames, shown = frames[2]!;
  // Auto following the clock: no hour asked, the hour it opened on still on screen.
  test.store.writer.intent({ model: 'auto', requestedTime: null });
  test.store.writer.forecast({ selectedFrame: shown.id });
  const asked: (string | null)[] = [];
  const load = vi.spyOn(test.ctx.forecastSession, 'load').mockImplementation(async () => { asked.push(test.store.view.intent.value.requestedTime); return true; });

  await test.commands.selectModel('icon-eu');
  expect(load).toHaveBeenCalledWith('icon-eu', undefined, true);
  expect(asked).toEqual([shown.validTime]);

  // An hour already asked stays, and picking Auto keeps it following the clock.
  test.store.writer.intent({ requestedTime: frames[0]!.validTime });
  await test.commands.selectModel('gfs');
  test.store.writer.intent({ requestedTime: null });
  await test.commands.selectModel('auto');
  expect(asked).toEqual([shown.validTime, frames[0]!.validTime, null]);
});

it('keeps the instant when a New Zealand visitor searches for an Armenian town', () => {
  const test = setupFieldSwitch(), frame = test.ctx.build()!.manifest.frames[4]!;
  test.store.writer.forecast({ selectedFrame: frame.id, timeZone: 'Pacific/Auckland' });
  test.store.writer.intent({ model: 'auto', requestedTime: null });
  test.commands.openSite({ name: 'Yerevan', lat: 40.18, lon: 44.51, place: true });
  expect(test.mapJumpTo).toHaveBeenCalledWith({ center: [44.51, 40.18], zoom: 11 });
  const selected = test.store.view.intent.value.requestedTime;
  expect(selected).toBe(frame.validTime);
  expect(zoneDateKey(Date.parse(selected!), 'Pacific/Auckland')).toBe('2026-10-31');
  expect(zoneDateKey(Date.parse(selected!), 'Asia/Yerevan')).toBe('2026-10-30');
});

it('openSite frames broad places without opening PointCard, while coordinates jump and open PointCard (respecting packsOpen)', async () => {
  const test = setupFieldSwitch();
  const openPending = vi.spyOn(test.ops, 'openPendingSite');

  // Broad place/town: instant jumpTo at town zoom, closes any open card, does not open PointCard.
  test.ctx.state.pending = { site: { lat: 46, lon: 7 }, view: null, arriving: true };
  test.commands.openSite({ name: 'Annecy', lat: 45.9, lon: 6.117, country: 'FR', place: true });
  expect(test.mapJumpTo).toHaveBeenLastCalledWith({ center: [6.117, 45.9], zoom: 11 });
  expect(test.pointClose).toHaveBeenCalledTimes(1);
  expect(test.ctx.state.pending).toBeNull();
  expect(openPending).not.toHaveBeenCalled();

  // Pasted coordinates: jumps AND opens PointCard at that point.
  test.commands.openSite({ name: '', lat: 45.8142, lon: 6.247 });
  expect(test.mapJumpTo).toHaveBeenLastCalledWith({ center: [6.247, 45.8142], zoom: 11 });
  expect(openPending).toHaveBeenCalledTimes(1);

  // When zoomed in past SITE_ZOOM (14), broad places zoom out to SITE_ZOOM (11) while coordinates preserve zoom 14.
  const getZoomSpy = vi.spyOn(test.ctx.live.map!, 'getZoom').mockReturnValue(14);
  test.commands.openSite({ name: 'Annecy', lat: 45.9, lon: 6.117, country: 'FR', place: true });
  expect(test.mapJumpTo).toHaveBeenLastCalledWith({ center: [6.117, 45.9], zoom: 11 });
  test.commands.openSite({ name: '', lat: 45.8142, lon: 6.247 });
  expect(test.mapJumpTo).toHaveBeenLastCalledWith({ center: [6.247, 45.8142], zoom: 14 });
  getZoomSpy.mockRestore();

  // Offline download view (packsOpen): frames the point without opening PointCard.
  openPending.mockClear();
  test.pointClose.mockClear();
  reportPanel('packs', true);
  try {
    test.commands.openSite({ name: '', lat: 46.5, lon: 7.9 });
    expect(test.mapJumpTo).toHaveBeenLastCalledWith({ center: [7.9, 46.5], zoom: 11 });
    expect(test.pointClose).not.toHaveBeenCalled();
    expect(openPending).not.toHaveBeenCalled();
  } finally {
    reportPanel('packs', false);
  }
});

it('a search pick or a place ends the glide a link still had to open, in the app and its address (#2076)', async () => {
  for (const site of [{ name: 'Planfait', lat: 45.86, lon: 6.19 }, { name: 'Annecy', lat: 45.9, lon: 6.117, place: true as const }]) {
    const test = setupFieldSwitch(), openGlide = vi.fn(async () => {});
    Object.assign(test.ctx.live, { openGlide, camera: { zoneReady: Promise.resolve(), sync: () => ({ changed: false }) } });
    test.ctx.state.pending = { glide: { from: { lat: 40, lon: -100 } } };
    test.ops.writeUrl('replace');
    expect(test.location.search).toContain('glide=');
    test.commands.openSite(site);
    await test.ops.openPendingSite();
    await test.ops.openPendingGlide!();
    test.ops.writeUrl('replace');
    expect(openGlide).not.toHaveBeenCalled();
    expect(test.location.search).not.toContain('glide');
  }
});

it('a search jump outside the chosen regional model switches to Auto; the site opens once that settles, on Auto or, if it failed, on the old model', async () => {
  const test = setupFieldSwitch();
  const openPending = vi.spyOn(test.ops, 'openPendingSite');
  const loads: (() => void)[] = [];
  const select = vi.spyOn(test.commands, 'selectModel').mockImplementation(() => new Promise<void>(resolve => { loads.push(resolve); }));
  const settle = async (index: number) => { loads[index]!(); await Promise.resolve(); await Promise.resolve(); };
  const annecy = { name: 'Planfait', lat: 45.86, lon: 6.19 }, whistler = { name: 'Blackcomb', lat: 50.1, lon: -122.9 };

  // HRDPS stops at 52° W: Annecy is outside, so Auto loads and the card waits for it.
  test.store.writer.intent({ model: 'hrdps' });
  test.commands.openSite(annecy);
  expect(test.mapJumpTo).toHaveBeenLastCalledWith({ center: [6.19, 45.86], zoom: 11 });
  expect(select).toHaveBeenCalledWith('auto');
  expect(test.ctx.state.pending?.site).toEqual({ lat: 45.86, lon: 6.19 });
  expect(openPending).not.toHaveBeenCalled();

  // A second jump before Auto commits resolves Auto again for the new view, even inside HRDPS; only the latest opens the site.
  test.commands.openSite(whistler);
  expect(select).toHaveBeenCalledTimes(2);
  expect(openPending).not.toHaveBeenCalled();
  await settle(0);
  expect(openPending).not.toHaveBeenCalled();
  await settle(1);
  expect(openPending).toHaveBeenCalledTimes(1);

  // Once settled, a jump ICON-EU covers keeps the model and opens the card at once.
  select.mockClear(); openPending.mockClear();
  test.store.writer.intent({ model: 'icon-eu' });
  test.commands.openSite(annecy);
  expect(select).not.toHaveBeenCalled();
  expect(openPending).toHaveBeenCalledTimes(1);

  // A model still loading decides, so a pick just before the jump counts.
  openPending.mockClear();
  test.store.writer.intent({ model: 'gfs' });
  test.store.writer.forecast({ pendingModel: 'hrdps' });
  test.commands.openSite(annecy);
  expect(select).toHaveBeenCalledTimes(1);
  expect(openPending).not.toHaveBeenCalled();
  await settle(2);
  expect(openPending).toHaveBeenCalledTimes(1);
  test.store.writer.forecast({ pendingModel: null });

  // Under the GFS outlook view, the model it returns to decides: closing the card exits the view and starts loading it.
  test.store.writer.intent({ model: 'gfs' });
  test.ctx.state.outlook = { from: 'wrf-nz-alps-1p5km', requestedTime: null, cancel() {} };
  test.pointClose.mockImplementationOnce(() => { test.ctx.state.outlook = null; test.store.writer.forecast({ pendingModel: 'wrf-nz-alps-1p5km' }); });
  test.commands.openSite(annecy);
  expect(select).toHaveBeenLastCalledWith('auto');
  await settle(3);
  test.store.writer.forecast({ pendingModel: null });
  // While GFS still loads, before the view can exit, the outlook's model decides.
  test.ctx.state.outlook = { from: 'wrf-nz-alps-1p5km', requestedTime: null, cancel() {} };
  expect(test.commands.autoAfterJump({ lat: 45.9, lon: 6.117 })).toBe(true);
  await settle(4);
  test.ctx.state.outlook = null;
  select.mockClear();

  // Global GFS and Auto never switch.
  for (const model of ['gfs', 'auto'] as const) {
    test.store.writer.intent({ model });
    expect(test.commands.autoAfterJump({ lat: 70, lon: 20 })).toBe(false);
  }
  // A longitude past the dateline is read wrapped: 210° E is 150° W, inside HRDPS's west edge.
  test.store.writer.intent({ model: 'hrdps' });
  expect(test.commands.autoAfterJump({ lat: 50, lon: 210 })).toBe(false);
  expect(select).not.toHaveBeenCalled();
});

it('translates wind height across local terrain on selectReference, round-trips paired stops, and preserves wind-only visibility', () => {
  const test = setupFieldSwitch();
  let ground: number | null = 1400;
  const setReference = vi.fn();
  Object.assign(test.ctx.live.wind!, { setReference, groundAt: () => ground });

  // 20 m AGL over 1400 m ground -> 1420 m MSL -> snaps to 1500 m MSL, then round-trips back to 20 m AGL when ground is unchanged.
  test.store.writer.intent({ windHeight: 20, fixedWindHeight: 20, liftVisible: false, windVisible: true });
  test.commands.selectReference('msl');
  expect(test.store.view.intent.value).toMatchObject({ reference: 'msl', windHeight: 1500, fixedMslWindHeight: 1500, liftVisible: false });
  expect(setReference).toHaveBeenLastCalledWith('msl', 'agl', 1500);
  expect(new URLSearchParams(test.location.search).get('ref')).toBe('msl');
  expect(new URLSearchParams(test.location.search).get('wheight')).toBe('1500');

  test.commands.selectReference('agl');
  expect(test.store.view.intent.value).toMatchObject({ reference: 'agl', windHeight: 20, fixedWindHeight: 20, liftVisible: false });

  // Panning to sea level (ground = 0) invalidates the 1400 m paired stop instead of jumping back to 20 m AGL from 1500 m MSL.
  test.commands.selectReference('msl');
  expect(test.store.view.intent.value.windHeight).toBe(1500);
  ground = 0;
  test.commands.selectReference('agl');
  expect(test.store.view.intent.value.windHeight).toBe(1500);

  // A closed PointCard with stale elevationM (2800 m) is ignored; an open launch card with site.altitude (1800 m) is used,
  // and toggling AGL -> MSL on Ground replaces a coastal fixedMslWindHeight (250 m <= 1800 m) with 1800 + fixedWindHeight.
  test.store.writer.point({ open: false, elevationM: 2800 });
  ground = 100;
  test.store.writer.intent({ windHeight: 250, fixedWindHeight: 250, fixedMslWindHeight: 250 });
  test.commands.selectReference('msl');
  expect(test.store.view.intent.value.windHeight).toBe(250);

  test.commands.selectReference('agl');
  test.store.writer.point({ open: true, elevationM: null, site: { lat: 46, lon: 7, altitude: 1800 } });
  test.store.writer.intent({ windHeight: 'surface', fixedWindHeight: 250, fixedMslWindHeight: 250 });
  test.commands.selectReference('msl');
  expect(test.store.view.intent.value).toMatchObject({ reference: 'msl', windHeight: 'surface', fixedMslWindHeight: 2000 });
});

it('closes and collapses a pushed card by stepping through history, so a pop under way runs first', () => {
  const test = setupFieldSwitch();
  const traverse = vi.spyOn(test.ctx.history, 'traverse').mockImplementation(() => {});
  const point = test.ctx.live.point as unknown as Record<string, unknown>;
  const collapse = vi.fn();
  const at = { lat: 46, lon: 7 };
  Object.assign(point, { collapse, at: () => at });
  const read = vi.spyOn(test.ctx.history, 'readView').mockReturnValue({
    kind: 'point', at, mode: 'expanded', full: true, pushed: { card: true, expanded: true, full: true }
  });
  test.commands.closePoint!();
  expect(traverse).toHaveBeenLastCalledWith(-3, test.pointClose);
  test.commands.collapsePoint!();
  expect(traverse).toHaveBeenLastCalledWith(-2, collapse);
  read.mockReturnValue({ kind: 'point', at, mode: 'card', pushed: { card: true, expanded: false, full: false } });
  test.commands.closePoint!();
  expect(traverse).toHaveBeenLastCalledWith(-1, test.pointClose);
  expect(collapse).not.toHaveBeenCalled();
  expect(test.pointClose).not.toHaveBeenCalled();
});

it('openSite starts Auto resolution at frame 0, skips duplicate loadAuto on spotCamera moveend, and cancels on user movestart', () => {
  const test = setupFieldSwitch();
  let center = { lat: 46, lng: 7 }, zoom = 10;
  const listeners = new Map<string, Set<(event?: unknown) => void>>();
  const emit = (type: string, event?: unknown) => { for (const cb of [...(listeners.get(type) ?? [])]) cb(event); };
  const map = {
    getCenter: () => center,
    getZoom: () => zoom,
    getMinZoom: () => 2,
    getMaxZoom: () => 18,
    getBounds: () => ({ getWest: () => center.lng - 1, getSouth: () => center.lat - 1, getEast: () => center.lng + 1, getNorth: () => center.lat + 1 }),
    on: (type: string, cb: (event?: unknown) => void) => {
      let set = listeners.get(type);
      if (!set) listeners.set(type, set = new Set());
      set.add(cb);
    },
    off: (type: string, cb: (event?: unknown) => void) => { listeners.get(type)?.delete(cb); },
    once: () => {},
    stop: vi.fn(() => { emit('moveend', { spotCamera: true }); }),
    jumpTo: vi.fn((opts: { center: [number, number]; zoom: number }, eventData?: unknown) => {
      emit('movestart', eventData);
      center = { lng: opts.center[0], lat: opts.center[1] };
      zoom = opts.zoom;
      emit('moveend', eventData);
    }),
    flyTo: vi.fn((_opts: { center: [number, number]; zoom: number }, eventData?: unknown) => {
      emit('movestart', eventData);
    }),
    easeTo: vi.fn((_opts: { center: [number, number]; zoom: number }, eventData?: unknown) => {
      emit('movestart', eventData);
    })
  };
  const cancelAuto = vi.fn();
  const loadAuto = vi.fn(async () => true);
  const lifecycle = new AbortController();
  test.ctx.live.map = map as never;
  test.ctx.live.camera = { zoneReady: Promise.resolve(), sync: () => ({ changed: false, center }) } as never;
  test.ctx.live.timeline = { cancelGesture: vi.fn(), setMapCenter: vi.fn(), setTimeZone: vi.fn() } as never;
  (test.ctx as { lifecycle?: AbortController }).lifecycle = lifecycle;
  Object.assign(test.ctx.forecastSession, { load: vi.fn(async () => true), loadAuto, cancelAuto });
  test.ops.updateScale = vi.fn();
  test.ops.updateWind = vi.fn();
  test.ops.updateTimeUi = vi.fn();
  test.ops.refreshSeam = vi.fn();
  const point = {
    ...test.ctx.live.point!,
    syncPosition: vi.fn(),
    cancelEase: vi.fn(),
    clockPoint: () => null,
    collapse: vi.fn(),
    feature: { syncSelection: vi.fn() }
  };
  test.ctx.live.point = point as never;
  installMapWiring(test.ctx, test.ops, map as never, point as never, () => {}, { snap: () => null, reticlePick: () => null, held: () => false, collapse() {} });
  try {
    // Under Auto, short-range openSite triggers loadAuto once at frame 0 (movestart) and skips duplicate on spotCamera moveend.
    test.store.writer.intent({ model: 'auto' });
    test.commands.openSite({ name: 'Planfait', lat: 45.86, lon: 6.19 });
    expect(map.flyTo).toHaveBeenCalledOnce();
    expect(loadAuto).toHaveBeenCalledTimes(1);
    expect(cancelAuto).not.toHaveBeenCalled();
    expect(spotCameraTarget(map)).toEqual({ center: { lat: 45.86, lng: 6.19 }, zoom: 11 });

    center = { lat: 45.86, lng: 6.19 }; zoom = 11;
    emit('moveend', { spotCamera: true });
    expect(loadAuto).toHaveBeenCalledTimes(1);
    expect(spotCameraTarget(map)).toBeNull();

    // Long-range (> 150 km) jumpTo + easeTo also triggers loadAuto exactly once at frame 0 and skips staging/final moveend.
    loadAuto.mockClear();
    test.commands.openSite({ name: 'Queenstown', lat: -45.03, lon: 168.66 });
    expect(map.jumpTo).toHaveBeenCalledOnce();
    expect(map.easeTo).toHaveBeenCalledOnce();
    expect(loadAuto).toHaveBeenCalledTimes(1);
    expect(cancelAuto).not.toHaveBeenCalled();
    expect(spotCameraTarget(map)).toEqual({ center: { lat: -45.03, lng: 168.66 }, zoom: 11 });

    // Untagged user movestart mid-flight clears pending spotCamera target and cancels unsettled Auto resolve.
    emit('movestart', {});
    expect(spotCameraTarget(map)).toBeNull();
    expect(cancelAuto).toHaveBeenCalledTimes(1);

    // Mid-flight moveend({ spotCamera: true }) (MapLibre _camera.stop(true) on gesture interruption)
    // drops onSpotCameraSettle callbacks and runs loadAuto() for the stopped viewport.
    loadAuto.mockClear();
    center = { lat: 45.8, lng: 6.2 }; zoom = 10;
    test.commands.openSite({ name: 'Planfait', lat: 46.2, lon: 6.8 });
    expect(loadAuto).toHaveBeenCalledTimes(1);
    const onSettleCb = vi.fn();
    onSpotCameraSettle(map, onSettleCb);
    center = { lat: 46.0, lng: 6.5 }; zoom = 10.4;
    emit('moveend', { spotCamera: true });
    expect(spotCameraTarget(map)).toBeNull();
    expect(onSettleCb).not.toHaveBeenCalled();
    expect(loadAuto).toHaveBeenCalledTimes(2);

    // Non-Auto model during a > 150 km jump skips updateWind on the staging jumpTo and runs it once on final arrival.
    (test.ops.updateWind as ReturnType<typeof vi.fn>).mockClear();
    test.store.writer.intent({ model: 'gfs' });
    test.commands.openSite({ name: 'Queenstown', lat: -45.03, lon: 168.66 });
    expect(test.ops.updateWind).not.toHaveBeenCalled();
    center = { lat: -45.03, lng: 168.66 }; zoom = 11;
    emit('moveend', { spotCamera: true });
    expect(test.ops.updateWind).toHaveBeenCalledTimes(1);

    // 3D `pickPoint` inside the current build's geographic bounds under Auto tags `jumpTo` with `{ pointCamera: true }`
    // so `map-wiring` skips a redundant `loadAuto()` catalog/probe cycle and opens the new point directly without aborting it.
    loadAuto.mockClear();
    const openSpy = vi.fn(async () => {});
    (point as { open?: unknown }).open = openSpy;
    test.store.writer.intent({ model: 'auto' });
    test.commands.pickPoint?.({ lat: 46.1, lon: 7.2 }, 'Verbier');
    expect(loadAuto).not.toHaveBeenCalled();
    expect(openSpy).toHaveBeenCalledTimes(1);

    // Out-of-bounds `pickPoint` under Auto closes the prior open point, omits `pointCamera` so `map-wiring` triggers `loadAuto()`, and defers open via the pending site.
    openSpy.mockClear();
    test.pointClose.mockClear();
    const baseBuild = test.ctx.build()!;
    test.ctx.build = () => ({
      ...baseBuild,
      manifest: { ...baseBuild.manifest, descriptors: { ...baseBuild.manifest.descriptors, bounds: [5, 45, 11, 48] } }
    });
    test.commands.pickPoint?.({ lat: 37.5, lon: -122.25 });
    expect(test.pointClose).toHaveBeenCalledTimes(1);
    expect(loadAuto).toHaveBeenCalledTimes(1);
    expect(openSpy).not.toHaveBeenCalled();
    expect(test.ctx.state.pending?.site).toEqual({ lat: 37.5, lon: -122.25 });

    // In-bounds `pickPoint` while Auto is still resolving (`resolving: true`) or while a model switch is pending (`pendingModel !== null`) defers via the pending site.
    loadAuto.mockClear();
    openSpy.mockClear();
    test.pointClose.mockClear();
    test.store.writer.forecast({ resolving: true });
    test.commands.pickPoint?.({ lat: 46.2, lon: 7.5 }, 'Sion');
    expect(test.pointClose).toHaveBeenCalledTimes(1);
    expect(loadAuto).toHaveBeenCalledTimes(1);
    expect(openSpy).not.toHaveBeenCalled();
    expect(test.ctx.state.pending?.site).toEqual({ lat: 46.2, lon: 7.5, name: 'Sion' });

    test.store.writer.intent({ model: 'gfs' });
    test.store.writer.forecast({ resolving: false, pendingModel: 'gfs' });
    test.pointClose.mockClear();
    test.commands.pickPoint?.({ lat: 46.25, lon: 7.5 }, 'Sierre');
    expect(test.pointClose).toHaveBeenCalledTimes(1);
    expect(openSpy).not.toHaveBeenCalled();
    expect(test.ctx.state.pending?.site).toEqual({ lat: 46.25, lon: 7.5, name: 'Sierre' });
  } finally {
    lifecycle.abort();
  }
});

it('toggleRoute never falls through to route.toggle() while Glide is open (#1090)', () => {
  const test = setupFieldSwitch();
  const routeToggle = vi.fn(), glidePlan = vi.fn(() => false);
  let open = true, pinned = false;
  test.ctx.live.route = { toggle: routeToggle } as never;
  test.ctx.live.glide = {
    isOpen: { peek: () => open },
    plan: glidePlan,
    viewState: () => open ? { kind: 'glide', from: { lat: 46, lon: 7 }, ...(pinned ? { to: { lat: 46.1, lon: 7.1 } } : {}) } : null
  } as never;

  // Glide open, unpinned -> plan() returns false -> hint shown, route.toggle() not called.
  test.commands.toggleRoute();
  expect(glidePlan).toHaveBeenCalledOnce();
  expect(routeToggle).not.toHaveBeenCalled();
  expect(test.store.view.notices.value.hint).toBe('Pin an arrival first');

  // Glide open, pinned but out of reach -> plan() returns false -> out-of-reach hint, route.toggle() not called.
  pinned = true;
  test.commands.toggleRoute();
  expect(routeToggle).not.toHaveBeenCalled();
  expect(test.store.view.notices.value.hint).toBe('Arrival out of reach');

  // Glide open, pinned -> plan() returns true -> no route.toggle().
  glidePlan.mockReturnValueOnce(true);
  test.commands.toggleRoute();
  expect(routeToggle).not.toHaveBeenCalled();

  // Glide closed -> route.toggle() runs as normal.
  open = false;
  test.commands.toggleRoute();
  expect(routeToggle).toHaveBeenCalledOnce();
});

it('toggleRoute starts at the open point, and brings back a route set aside behind it', () => {
  const test = setupFieldSwitch(), at = { lat: 46, lon: 7 }, toggle = vi.fn(), fromPoint = vi.fn();
  test.ctx.live.route = { toggle, fromPoint } as never;
  test.ctx.live.point = { at: () => at, close: vi.fn() } as never;
  test.store.writer.point({ open: true });
  test.commands.toggleRoute();
  expect(fromPoint).toHaveBeenCalledExactlyOnceWith(at);
  expect(toggle).not.toHaveBeenCalled();
  reportPanel('aside', true);
  test.commands.toggleRoute();
  expect(toggle).toHaveBeenCalledOnce();
  reportPanel('aside', false);
});

it('keeps Clouds allowed over Ridge or hidden Cloud cover and clamps clouds=0 when Cloud cover draws again', () => {
  const test = setupFieldSwitch();
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate', 'cloud-cover-total'] });
  test.store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id, mapReady: true });
  const params = () => new URLSearchParams(test.location.search);

  test.commands.selectLayer('cloud-cover-total');
  expect(params().get('clouds')).toBe('0');

  // Ridge over Cloud cover permits Clouds in both the URL and startup restore.
  test.commands.selectRidge();
  test.commands.toggleWeatherLayer('clouds');
  expect(params().get('ridge')).toBe('1');
  expect(params().get('clouds')).toBe('1');
  expect(createStartup(test.location.search, memoryStorage(), false).initial.intent).toMatchObject({ ridge: true, cloudsVisible: true });

  // Returning from Ridge directly to Cloud cover clamps Clouds off in intent and URL.
  test.commands.selectLayer('cloud-cover-total');
  expect(test.store.view.intent.value).toMatchObject({ ridge: false, customLayer: 'cloud-cover-total', cloudsVisible: false });
  expect(params().get('clouds')).toBe('0');

  // Hiding the Field allows Clouds, and un-hiding Cloud cover suppresses clouds=1 in the URL.
  test.commands.toggleWeatherLayer('lift');
  test.commands.toggleWeatherLayer('clouds');
  expect(params().get('field')).toBe('0');
  expect(params().get('clouds')).toBe('1');
  test.commands.toggleWeatherLayer('lift');
  expect(params().get('clouds')).toBe('0');
  expect(test.skyUpdates.at(-1)).toMatchObject({ cloudsVisible: false });
});

it('refreshes Clock link UI immediately on layer switch', () => {
  const test = setupFieldSwitch();
  const updateTimeUi = vi.spyOn(test.ops, 'updateTimeUi');
  test.commands.selectLayer('visibility');
  expect(updateTimeUi).toHaveBeenCalledTimes(1);
  test.commands.selectLayer('lift');
  expect(updateTimeUi).toHaveBeenCalledTimes(2);
});
