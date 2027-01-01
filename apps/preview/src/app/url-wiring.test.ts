import { waitFor } from '~tests/wait-for.js';
import { expect, it, vi } from 'vitest';
import type { GeoPoint } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import { fixtureBuild } from '~tests/forecast-fixture';
import { createHistoryController } from '../features/navigation/history-controller';
import { keptRequest } from '../features/forecast/forecast-model';
import { committedFrame } from '../features/timeline/timeline-model';
import { pointLaunchHref } from '../features/point/point-card';
import { createPreviewStore } from '../stores/app-store';
import { createCommands } from './command-handlers';
import type { PreviewContext } from './context';
import { createDisplayOps, type PreviewOps } from './display-ops';
import { createStartup } from './startup';
import { createUrlWiring } from './url-wiring';

const site = { lat: 46, lon: 7 };
const deferred = () => { let resolve!: () => void; return { promise: new Promise<void>(done => { resolve = done; }), resolve: () => resolve() }; };

function setup(shown: GeoPoint | null = null, center = site) {
  const build = fixtureBuild(), zone = deferred(), forecast = deferred();
  const location = { search: `?model=gfs&t=${build.manifest.frames[0]!.validTime}&site=46,7&run=new-run` };
  vi.stubGlobal('window', { location });
  const startup = createStartup(location.search, null, false), store = createPreviewStore(startup.initial);
  store.writer.intent({ requestedRun: 'old-run' });
  store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id, mapReady: true });
  const writes: { mode: string; search: string }[] = [];
  const write = (mode: string, url: string) => { location.search = new URL(url, 'https://preview.test').search; writes.push({ mode, search: location.search }); };
  const history = createHistoryController({ pathname: () => '/', search: () => location.search, push: url => write('push', url), replace: url => write('replace', url), go() {} }, false);
  const ops = {} as PreviewOps;
  const point = {
    at: () => shown,
    site: () => shown,
    close: () => { shown = null; },
    open: vi.fn((at: GeoPoint, _mode?: string, opened?: () => void) => {
      shown = at;
      ops.writeUrl('push');
      opened?.();
      return forecast.promise;
    }),
    hold: () => () => {},
    settled: () => Promise.resolve(),
    feature: { followMapFrame() {}, syncSelection() {} }
  };
  const load = vi.fn(async (model: ModelId, _resolved?: unknown, chosen = false) => {
    store.writer.intent({ model, ...(chosen ? { requestedRun: null } : {}) });
    point.close();
    if (chosen) ops.writeUrl('replace');
  });
  const ctx = {
    store, startup, history,
    live: { point, map: { getCenter: () => ({ lat: center.lat, lng: center.lon }), getZoom: () => 10, jumpTo() {} }, camera: { zoneReady: zone.promise } },
    state: { pending: null, urlReady: true },
    aborted: () => false, mapFailed: () => false,
    build: () => store.view.forecast.value.build, forecast: () => store.view.forecast.value,
    intent: () => store.view.intent.value, selectedFrame: () => store.view.forecast.value.selectedFrame,
    forecastSession: { load, commitFrame: (selectedFrame: string, requestedTime: string) => { store.writer.forecast({ selectedFrame }); store.writer.intent({ requestedTime }); } }
  } as unknown as PreviewContext;
  Object.assign(ops, { syncChannels() {}, syncTimeZone() {}, updateTimeUi() {}, updateOverlay() {}, inView: () => true }, createUrlWiring(ctx, ops));
  ops.selectIndex = createDisplayOps(ctx, ops).selectIndex;
  return { build, store, zone, forecast, history, point, load, writes, location, ops, startup, commands: createCommands(ctx, ops) };
}


it('saves only the committed camera when a point opens during a layer pop', () => {
  const test = setup(site);
  const save = vi.spyOn(test.startup.preferences, 'setView');
  test.history.holdLayer();
  test.history.releaseLayer();
  expect(test.ops.writeUrl('push')).toBe(false);
  expect(save).not.toHaveBeenCalled();
  test.history.popped(() => {});
  expect(test.writes.map(write => write.mode)).toEqual(['push', 'replace']);
  expect(save).toHaveBeenCalledOnce();
  expect(save.mock.calls[0]![0].get('z')).toBeTruthy();
  expect(save.mock.calls[0]![0].toString()).toBe(new URLSearchParams(test.location.search).toString());
});

it('shares an unsaved point through a fresh browser and another hour until dismissed', async () => {
  const at = { lat: 34.25912, lon: -118.06946 }, center = { lat: 34.2208, lon: -118.065 };
  const sender = setup(null, center);
  sender.point.site = () => null;
  const pin = { ...at, name: 'Private' };
  sender.point.open(pin);
  expect(sender.location.search).not.toContain('Private');
  expect(createStartup(sender.location.search, null, false).initial.point.at).toEqual(at);

  const recipient = setup(null, center);
  recipient.location.search = sender.location.search;
  recipient.point.site = () => null;
  recipient.zone.resolve();
  await recipient.ops.applyHistory();
  expect(recipient.point.at()).toEqual(at);
  recipient.commands.selectFrame(1, 'push');
  const onward = createStartup(recipient.location.search, null, false);
  expect(onward.initial.point.at).toEqual(at);
  expect(onward.initial.intent.requestedTime).toBe(recipient.build.manifest.frames[1]!.validTime);
  expect(onward.camera?.center).toEqual([center.lon, center.lat]);
  recipient.point.close();
  recipient.ops.writeUrl('replace');
  expect(new URLSearchParams(recipient.location.search).has('site')).toBe(false);
});

it.each(['time', 'model'] as const)('keeps an explicit %s choice after the restored point opens while its forecast still loads', async choice => {
  const test = setup();
  test.zone.resolve();
  await test.ops.applyHistory();
  expect(test.point.open).toHaveBeenCalledOnce();
  expect(test.history.restoring()).toBe(false);
  if (choice === 'time') test.commands.selectFrame(1, 'push');
  else test.commands.selectModel('icon-eu');
  expect(test.writes.at(-1)?.mode).toBe('replace');
  expect(new URLSearchParams(test.location.search).get(choice === 'time' ? 't' : 'model')).toBe(choice === 'time' ? test.build.manifest.frames[1]!.validTime : 'icon-eu');
  test.forecast.resolve();
});

it.each(['time', 'model'] as const)('keeps an explicit %s choice while the restored point waits for its timezone', async choice => {
  const test = setup(), restoring = test.ops.applyHistory();
  await waitFor(() => expect(test.load).toHaveBeenCalledOnce());
  expect(test.history.restoring()).toBe(true);
  if (choice === 'time') test.commands.selectFrame(1, 'push');
  else test.commands.selectModel('icon-eu');
  expect(test.history.restoring()).toBe(false);
  expect(test.writes.at(-1)?.mode).toBe('replace');
  test.zone.resolve();
  await restoring;
  const params = new URLSearchParams(test.location.search);
  expect(params.get(choice === 'time' ? 't' : 'model')).toBe(choice === 'time' ? test.build.manifest.frames[1]!.validTime : 'icon-eu');
  expect(test.writes.map(write => write.mode)).toEqual(['replace', 'push']);
  test.forecast.resolve();
});

it('reopens the same launch when history selects another immutable run', async () => {
  const test = setup(site);
  test.zone.resolve();
  await test.ops.applyHistory();
  expect(test.load).toHaveBeenCalledWith('gfs');
  expect(test.point.open).toHaveBeenCalledWith(site, 'card', expect.any(Function), { push: false });
  expect(test.point.site()).toEqual(site);
  expect(test.store.view.intent.value.requestedRun).toBe('new-run');
  expect(new URLSearchParams(test.location.search).get('site')).toBe('46.00000,7.00000');
  test.forecast.resolve();
});

it('keeps the keyboard point when the restored launch finishes waiting for its timezone', async () => {
  const center = { lat: 45, lon: 8 }, test = setup(null, center), restoring = test.ops.applyHistory();
  await waitFor(() => expect(test.load).toHaveBeenCalledOnce());
  test.commands.forecastAtCenter();
  expect(test.history.restoring()).toBe(false);
  expect(test.point.open).toHaveBeenCalledWith(center, 'windgram', undefined);
  expect(test.writes.at(-1)?.mode).toBe('push');
  test.zone.resolve();
  await restoring;
  expect(test.point.open).toHaveBeenCalledOnce();
  expect(test.point.site()).toEqual(center);
  expect(test.writes).toHaveLength(1);
  test.forecast.resolve();
});

it('drops a restored launch when a model choice moves to another region', async () => {
  const test = setup(), restoring = test.ops.applyHistory();
  await waitFor(() => expect(test.load).toHaveBeenCalledOnce());
  test.ops.inView = () => false;
  test.ops.focusRegion = vi.fn();
  await test.commands.selectModel('icon');
  expect(test.ops.focusRegion).toHaveBeenCalledWith('icon');
  test.zone.resolve();
  await restoring;
  expect(test.point.open).not.toHaveBeenCalled();
  expect(test.point.site()).toBeNull();
  expect(new URLSearchParams(test.location.search).has('site')).toBe(false);
});

it('preserves Auto and unpinned live runs across route history entries without reloading the build on screen', async () => {
  const test = setup();
  test.zone.resolve();
  const buildId = test.build.manifest.buildId, t0 = test.build.manifest.frames[0]!.validTime, t1 = test.build.manifest.frames[1]!.validTime;
  let encoded: string | null = '_p~iF~ps|U_ulLnnqC';
  const loadAuto = vi.fn(async () => true);
  (test.store.writer as { intent: typeof test.store.writer.intent }).intent({ model: 'auto', requestedRun: null, requestedTime: t1 });
  const route = { encoded: () => encoded, briefing: () => ({}), restore: vi.fn((next: string | null) => { encoded = next; }) };
  // Attach route and loadAuto to the test's wired context via history navigation.
  test.location.search = `?model=gfs&run=${buildId}&t=${t0}&route=${encodeURIComponent(encoded)}`;
  // Re-wire with route and loadAuto on the same store/history.
  const ctx = {
    store: test.store, startup: createStartup('', null, false), history: test.history,
    live: { route, point: test.point, map: { getCenter: () => ({ lat: site.lat, lng: site.lon }), getZoom: () => 10, jumpTo() {} }, camera: { zoneReady: Promise.resolve() } },
    state: { pending: null, routeRun: false, urlReady: true },
    aborted: () => false, mapFailed: () => false,
    build: () => test.store.view.forecast.value.build, forecast: () => test.store.view.forecast.value,
    intent: () => test.store.view.intent.value, selectedFrame: () => test.store.view.forecast.value.selectedFrame,
    forecastSession: { load: test.load, loadAuto, commitFrame: (selectedFrame: string, requestedTime: string) => { test.store.writer.forecast({ selectedFrame }); test.store.writer.intent({ requestedTime }); } }
  } as unknown as PreviewContext;
  const ops = Object.assign({ syncChannels() {}, syncTimeZone() {}, updateTimeUi() {}, updateOverlay() {}, inView: () => true } as unknown as PreviewOps);
  Object.assign(ops, createUrlWiring(ctx, ops));

  await ops.applyHistory();
  expect(test.load).not.toHaveBeenCalled();
  expect(loadAuto).not.toHaveBeenCalled();
  expect(test.store.view.intent.value.model).toBe('auto');
  expect(test.store.view.intent.value.requestedRun).toBeNull();
  expect(ctx.state.routeRun).toBe(false);
  expect(test.store.view.forecast.value.selectedFrame).toBe(test.build.manifest.frames[0]!.id);
  expect(new URLSearchParams(test.location.search).get('run')).toBe(buildId);

  // Navigating into a route entry for a different build pins that run as route-owned and loads it.
  test.location.search = `?model=gfs&run=older-build&t=${t0}&route=_p~iF~ps|U_ulLnnqC`;
  await ops.applyHistory();
  expect(test.load).toHaveBeenCalledWith('gfs');
  expect(test.store.view.intent.value.requestedRun).toBe('older-build');
  expect(ctx.state.routeRun).toBe(true);
});

it.each([null, 'metric', 'imperial'])('carries only explicit units (%s) through map URL writes and the point card', units => {
  const test = setup();
  const storage = new Map<string, string>([['av.units', 'imperial']]);
  const startup = createStartup(units ? `?units=${units}` : '', { getItem: k => storage.get(k) ?? null, setItem: (k, v) => { storage.set(k, v); } }, false);
  const store = createPreviewStore(startup.initial);
  store.writer.forecast({ build: test.build, selectedFrame: test.build.manifest.frames[0]!.id, mapReady: true });
  expect(store.view.intent.value.units).toEqual({ system: 'imperial' });
  const ctx = {
    store, startup, history: test.history,
    live: { map: { getCenter: () => ({ lat: site.lat, lng: site.lon }), getZoom: () => 10 } },
    state: { pending: null, urlReady: true },
    aborted: () => false, mapFailed: () => false,
    build: () => store.view.forecast.value.build, forecast: () => store.view.forecast.value,
    intent: () => store.view.intent.value, selectedFrame: () => store.view.forecast.value.selectedFrame,
    forecastSession: { load: test.load, commitFrame() {} }
  } as unknown as PreviewContext;
  const ops = {} as PreviewOps;
  Object.assign(ops, { syncChannels() {}, syncTimeZone() {}, updateTimeUi() {}, updateOverlay() {}, inView: () => true }, createUrlWiring(ctx, ops));

  store.writer.point({ site });
  const checkLinks = (expected: string | null) => {
    expect(new URLSearchParams(test.location.search).get('units')).toBe(expected);
    const href = pointLaunchHref(store.view.point.value, store.view.forecast.value, store.view.intent.value)!;
    expect(new URL(href, 'https://preview.test').searchParams.get('units')).toBe(expected);
  };
  ops.writeUrl('replace');
  checkLinks(units);
  ops.updateScale = vi.fn();
  const display = createDisplayOps(ctx, ops);
  display.setUnits('metric');
  checkLinks(units && 'metric');
  display.setUnits('imperial');
  checkLinks(units && 'imperial');
});

function framesFor(model: ModelId, times: readonly string[]) {
  const build = fixtureBuild();
  build.manifest.model = model;
  build.manifest.frames = times.map((validTime, index) => ({ id: `f${index}`, validTime, intervalStart: validTime, intervalEnd: validTime }));
  build.manifest.mapFrameCount = times.length;
  return build;
}

it('keeps the evaluated UTC instant when opening a launch before manual scrubbing on a fixed model and across model switches', async () => {
  const evaluated = '2026-12-01T06:00:00Z';
  const gfs = framesFor('gfs', [evaluated, '2026-12-01T09:00:00Z', '2026-12-01T12:00:00Z', '2026-12-01T13:00:00Z']);
  const iconEu = framesFor('icon-eu', ['2026-12-01T05:00:00Z', '2026-12-01T08:00:00Z', '2026-12-01T13:00:00Z']);
  const location = { search: '?model=gfs' };
  vi.stubGlobal('window', { location });
  const startup = createStartup(location.search, null, false), store = createPreviewStore(startup.initial);
  store.writer.forecast({ build: gfs, selectedFrame: 'f0', mapReady: true, timeZone: 'UTC' });
  const write = (url: string) => { location.search = new URL(url, 'https://preview.test').search; };
  const history = createHistoryController({ pathname: () => '/', search: () => location.search, push: write, replace: write }, false);
  const ops = {} as PreviewOps;
  let shown: GeoPoint | null = null;
  const point = {
    site: () => shown,
    close: () => { shown = null; },
    open: vi.fn((at: GeoPoint, _mode?: string, opened?: () => void) => { shown = at; ops.writeUrl('push'); opened?.(); return Promise.resolve(); }),
    hold: () => () => {},
    settled: () => Promise.resolve(),
    feature: { followMapFrame() {}, syncSelection() {} }
  };
  const autoSeenTimes: (string | null)[] = [];
  const load = vi.fn(async (model: ModelId) => {
    store.writer.intent({ model });
    if (model === 'auto') {
      autoSeenTimes.push(store.view.intent.value.requestedTime);
      const next = gfs, requested = store.view.intent.value.requestedTime;
      const committed = committedFrame(next, requested, Date.parse('2026-12-01T05:00:00Z'));
      store.writer.forecast({ build: next, selectedFrame: committed.id });
      if (committed.validTime) store.writer.intent({ requestedTime: keptRequest(requested, committed.validTime) });
      ops.writeUrl('push');
      return;
    }
    const next = model === 'icon-eu' ? iconEu : gfs;
    const requested = store.view.intent.value.requestedTime;
    const committed = committedFrame(next, requested, Date.parse('2026-12-01T05:00:00Z'));
    store.writer.forecast({ build: next, selectedFrame: committed.id });
    if (committed.validTime) store.writer.intent({ requestedTime: keptRequest(requested, committed.validTime) });
    ops.writeUrl('push');
  });
  const ctx = {
    store, startup, history,
    live: { point, map: { getCenter: () => ({ lat: site.lat, lng: site.lon }), getZoom: () => 10, jumpTo() {} }, camera: { zoneReady: Promise.resolve() } },
    state: { pending: null, urlReady: true },
    aborted: () => false, mapFailed: () => false,
    build: () => store.view.forecast.value.build, forecast: () => store.view.forecast.value,
    intent: () => store.view.intent.value, selectedFrame: () => store.view.forecast.value.selectedFrame,
    forecastSession: { load, loadAuto: vi.fn(), cancelAuto: vi.fn(), commitFrame: (selectedFrame: string, requestedTime: string) => { store.writer.forecast({ selectedFrame }); store.writer.intent({ requestedTime }); } }
  } as unknown as PreviewContext;
  Object.assign(ops, { syncChannels() {}, syncTimeZone() {}, updateTimeUi() {}, updateOverlay() {}, inView: () => true }, createUrlWiring(ctx, ops));
  ops.selectIndex = createDisplayOps(ctx, ops).selectIndex;
  const commands = createCommands(ctx, ops);

  // Before any manual timeline scrub, requestedTime is unset and the map is evaluated at 06:00Z.
  expect(store.view.intent.value.requestedTime).toBeNull();
  commands.openSite({ name: 'Early launch', lat: site.lat, lon: site.lon });
  await ops.openPendingSite();

  expect(point.open).toHaveBeenCalledWith(site, 'card', expect.any(Function), { push: true });
  expect(store.view.forecast.value.selectedFrame).toBe('f0');
  expect(store.view.intent.value.requestedTime).toBe(evaluated);
  expect(new URLSearchParams(location.search).get('t')).toBe(evaluated);
  expect(new URLSearchParams(location.search).get('site')).toBe('46.00000,7.00000');

  // Switching to a model lacking 06:00Z selects its nearest frame (05:00Z) while keeping requestedTime frozen at 06:00Z.
  await commands.selectModel('icon-eu');
  expect(store.view.forecast.value.selectedFrame).toBe('f0');
  expect(iconEu.manifest.frames[0]!.validTime).toBe('2026-12-01T05:00:00Z');
  expect(store.view.intent.value.requestedTime).toBe(evaluated);

  // Switching to Auto preserves the frozen 06:00Z instant rather than jumping to 13:00Z.
  await commands.selectModel('auto');
  expect(autoSeenTimes).toEqual([evaluated]);
  expect(store.view.forecast.value.selectedFrame).toBe('f0');
  expect(store.view.intent.value.requestedTime).toBe(evaluated);
});

it('freezes the evaluated UTC instant before Auto resolves on openSite and keeps it across Auto/fixed model switches', async () => {
  const evaluated = '2026-12-01T06:00:00Z';
  const initialBuild = framesFor('gfs', [evaluated, '2026-12-01T09:00:00Z', '2026-12-01T13:00:00Z']);
  const regionalBuild = framesFor('icon-eu', ['2026-12-01T05:00:00Z', '2026-12-01T08:00:00Z', '2026-12-01T13:00:00Z']);
  const location = { search: '?model=auto' };
  vi.stubGlobal('window', { location });
  const startup = createStartup(location.search, null, false), store = createPreviewStore(startup.initial);
  store.writer.forecast({ build: initialBuild, selectedFrame: 'f0', mapReady: true, timeZone: 'UTC' });
  const writes: { mode: string; search: string }[] = [];
  const write = (mode: string, url: string) => { location.search = new URL(url, 'https://preview.test').search; writes.push({ mode, search: location.search }); };
  const history = createHistoryController({ pathname: () => '/', search: () => location.search, push: url => write('push', url), replace: url => write('replace', url) }, false);
  const ops = {} as PreviewOps;
  let shown: GeoPoint | null = null;
  let requestedOnJump: string | null = null;
  const point = {
    site: () => shown,
    close: () => { shown = null; },
    open: vi.fn((at: GeoPoint, _mode?: string, opened?: () => void) => { shown = at; ops.writeUrl('push'); opened?.(); return Promise.resolve(); }),
    hold: () => () => {},
    settled: () => Promise.resolve(),
    feature: { followMapFrame() {}, syncSelection() {} }
  };
  const load = vi.fn(async (model: ModelId) => {
    store.writer.intent({ model });
    const next = model === 'gfs' ? initialBuild : regionalBuild;
    const requested = store.view.intent.value.requestedTime;
    const committed = committedFrame(next, requested, Date.parse('2026-12-01T05:00:00Z'));
    store.writer.forecast({ build: next, selectedFrame: committed.id });
    if (committed.validTime) store.writer.intent({ requestedTime: keptRequest(requested, committed.validTime) });
    ops.writeUrl('push');
  });
  const ctx = {
    store, startup, history,
    live: {
      point,
      map: {
        getCenter: () => ({ lat: site.lat, lng: site.lon }),
        getZoom: () => 10,
        jumpTo() { requestedOnJump = store.view.intent.value.requestedTime; }
      },
      camera: { zoneReady: Promise.resolve() }
    },
    state: { pending: null, urlReady: true },
    aborted: () => false, mapFailed: () => false,
    build: () => store.view.forecast.value.build, forecast: () => store.view.forecast.value,
    intent: () => store.view.intent.value, selectedFrame: () => store.view.forecast.value.selectedFrame,
    forecastSession: { load, loadAuto: vi.fn(), cancelAuto: vi.fn(), commitFrame: (selectedFrame: string, requestedTime: string) => { store.writer.forecast({ selectedFrame }); store.writer.intent({ requestedTime }); } }
  } as unknown as PreviewContext;
  Object.assign(ops, { syncChannels() {}, syncTimeZone() {}, updateTimeUi() {}, updateOverlay() {}, inView: () => true }, createUrlWiring(ctx, ops));
  ops.selectIndex = createDisplayOps(ctx, ops).selectIndex;
  const commands = createCommands(ctx, ops);

  commands.openSite({ name: 'Early launch', lat: site.lat, lon: site.lon });
  // Auto's moveend -> loadAuto sees the frozen UTC instant immediately upon jumpTo.
  expect(requestedOnJump).toBe(evaluated);

  // While arriving, Auto's replace write carries t= but leaves site= out so point.open pushes Back.
  const committed = committedFrame(regionalBuild, store.view.intent.value.requestedTime, Date.parse('2026-12-01T05:00:00Z'));
  store.writer.forecast({ build: regionalBuild, selectedFrame: committed.id });
  if (committed.validTime) store.writer.intent({ requestedTime: keptRequest(store.view.intent.value.requestedTime, committed.validTime) });
  ops.writeUrl('replace');
  expect(new URLSearchParams(location.search).has('site')).toBe(false);
  expect(new URLSearchParams(location.search).get('t')).toBe(evaluated);

  await ops.openPendingSite();
  expect(point.open).toHaveBeenCalledWith(site, 'card', expect.any(Function), { push: true });
  expect(store.view.forecast.value.selectedFrame).toBe('f0');
  expect(store.view.intent.value.requestedTime).toBe(evaluated);
  expect(writes.at(-1)?.mode).toBe('push');
  expect(new URLSearchParams(location.search).get('site')).toBe('46.00000,7.00000');
  expect(new URLSearchParams(location.search).get('t')).toBe(evaluated);

  // Switching from Auto to fixed GFS recovers the exact 06:00Z frame without jumping to 13:00Z.
  await commands.selectModel('gfs');
  expect(store.view.forecast.value.selectedFrame).toBe('f0');
  expect(store.view.intent.value.requestedTime).toBe(evaluated);
});

it('steps cleanly through structured view states on Browser Back (Full -> Windgram -> PointCard -> Route -> Map, Glide, Packs, non-launch point)', async () => {
  const build = fixtureBuild();
  const arbitrary = { lat: 45.81234, lon: 6.25123 };
  const routeEncoded = '_p~iF~ps|U_ulLnnqC';
  const location = { search: '?model=gfs' };
  let historyState: unknown = { avView: { kind: 'map' } };
  vi.stubGlobal('window', { location, history: { get state() { return historyState; } } });
  const startup = createStartup(location.search, null, false), store = createPreviewStore(startup.initial);
  store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id, mapReady: true });
  const writes: { mode: string; search: string; state: unknown }[] = [];
  const history = createHistoryController({
    pathname: () => '/', search: () => location.search, state: () => historyState,
    push: (url, data) => { location.search = new URL(url, 'https://preview.test').search; historyState = data; writes.push({ mode: 'push', search: location.search, state: data }); },
    replace: (url, data) => { location.search = new URL(url, 'https://preview.test').search; historyState = data; writes.push({ mode: 'replace', search: location.search, state: data }); }
  }, false);

  let shownAt: GeoPoint | null = null;
  let routeNow: string | null = null;
  const clearAside = vi.fn(), dismissGlide = vi.fn(), openGlide = vi.fn(async () => {}), togglePacks = vi.fn();
  const point = {
    site: () => null, // arbitrary non-launch point
    at: () => shownAt,
    shownAs: () => (store.view.point.value.expanded ? 'expanded' : 'card') as 'card' | 'expanded',
    open: vi.fn((at: GeoPoint, mode: 'card' | 'expanded' | 'windgram' = 'card', opened?: () => void) => {
      shownAt = at;
      store.writer.point({ open: true, expanded: mode !== 'card', full: false });
      opened?.();
      return Promise.resolve();
    }),
    expand: vi.fn(() => store.writer.point({ expanded: true })),
    collapse: vi.fn(() => store.writer.point({ expanded: false, full: false })),
    close: vi.fn(() => { shownAt = null; store.writer.point({ open: false, expanded: false, full: false }); }),
    hold: () => () => {},
    settled: () => Promise.resolve(),
    feature: { followMapFrame() {}, syncSelection() {} }
  };
  const route = {
    encoded: () => routeNow,
    briefing: () => ({}),
    restore: vi.fn((next: string | null) => { routeNow = next; })
  };
  const ctx = {
    store, startup, history,
    live: {
      point, route, clearAside,
      glide: { dismiss: dismissGlide, viewState: () => null },
      openGlide,
      packs: { toggle: togglePacks, escape: () => false },
      map: { getCenter: () => ({ lat: arbitrary.lat, lng: arbitrary.lon }), getZoom: () => 10, jumpTo() {} },
      camera: { zoneReady: Promise.resolve() }
    },
    state: { pending: null, urlReady: true },
    aborted: () => false, mapFailed: () => false,
    build: () => store.view.forecast.value.build, forecast: () => store.view.forecast.value,
    intent: () => store.view.intent.value, selectedFrame: () => store.view.forecast.value.selectedFrame,
    forecastSession: { load: vi.fn(), commitFrame: (selectedFrame: string, requestedTime: string) => { store.writer.forecast({ selectedFrame }); store.writer.intent({ requestedTime }); } }
  } as unknown as PreviewContext;
  const ops = {} as PreviewOps;
  Object.assign(ops, { syncChannels() {}, syncTimeZone() {}, updateTimeUi() {}, updateOverlay() {}, inView: () => true }, createUrlWiring(ctx, ops));

  // Start in full-screen Windgram for an arbitrary non-launch point.
  shownAt = arbitrary;
  store.writer.point({ open: true, expanded: true, full: true });

  // Back 1: Full Windgram -> Windgram (same point, does NOT clear suspended route).
  historyState = { avView: { kind: 'point', at: arbitrary, mode: 'expanded' } };
  await ops.applyHistory();
  expect(store.view.point.value).toMatchObject({ open: true, expanded: true, full: false });
  expect(clearAside).not.toHaveBeenCalled();

  // Back 2: Windgram -> PointCard (same point, collapses in place).
  historyState = { avView: { kind: 'point', at: arbitrary, mode: 'card' } };
  await ops.applyHistory();
  expect(point.collapse).toHaveBeenCalledOnce();
  expect(store.view.point.value).toMatchObject({ open: true, expanded: false, full: false });
  expect(clearAside).not.toHaveBeenCalled();

  // Back 3: PointCard -> Route (closes point, clears aside, restores route).
  historyState = { avView: { kind: 'route', encoded: routeEncoded } };
  location.search = `?model=gfs&route=${encodeURIComponent(routeEncoded)}`;
  await ops.applyHistory();
  expect(clearAside).toHaveBeenCalledTimes(1);
  expect(point.close).toHaveBeenCalledTimes(1);
  expect(routeNow).toBe(routeEncoded);

  // Back 4: Route -> Map (closes route, clears aside).
  historyState = { avView: { kind: 'map' } };
  location.search = '?model=gfs';
  await ops.applyHistory();
  expect(routeNow).toBeNull();
  expect(dismissGlide).toHaveBeenCalled();

  // Forward to Glide -> opens Glide; Back to Map -> dismisses Glide.
  historyState = { avView: { kind: 'glide', from: { lat: 46, lon: 7, name: 'Ridge' } } };
  await ops.applyHistory();
  expect(openGlide).toHaveBeenCalledWith({ lat: 46, lon: 7, name: 'Ridge' }, undefined, { push: false, mode: 'Forecast', settings: { ratio: 8, speedKmh: 36, extraM: 10, extraSinkMs: 0, minArrival: 0 } });

  // Forward to Packs -> opens Packs.
  historyState = { avView: { kind: 'packs' } };
  await ops.applyHistory();
  expect(togglePacks).toHaveBeenCalledOnce();
});

it('keeps current requestedTime, model, layer and reference when popping to an avView entry, and restores them for entries without a view (UX-04)', async () => {
  const build = fixtureBuild();
  const t0 = build.manifest.frames[0]!.validTime;
  const t1 = build.manifest.frames[1]!.validTime;
  const location = { search: `?model=gfs&t=${t0}&ref=agl` };
  let historyState: unknown = { avView: { kind: 'map' } };
  vi.stubGlobal('window', { location, history: { get state() { return historyState; } } });
  const startup = createStartup(location.search, null, false), store = createPreviewStore(startup.initial);
  store.writer.forecast({ build, selectedFrame: build.manifest.frames[1]!.id, mapReady: true });
  store.writer.intent({ model: 'icon-eu', requestedTime: t1, requestedLayer: 'star-rating', customLayer: 'star-rating', reference: 'msl' });

  const history = createHistoryController({
    pathname: () => '/', search: () => location.search, state: () => historyState,
    push: (url, data) => { location.search = new URL(url, 'https://preview.test').search; historyState = data; },
    replace: (url, data) => { location.search = new URL(url, 'https://preview.test').search; historyState = data; }
  }, false);

  const load = vi.fn(async (model: ModelId) => { store.writer.intent({ model }); });
  const point = {
    site: () => null, at: () => null, close: vi.fn(), hold: () => () => {}, settled: () => Promise.resolve(),
    feature: { followMapFrame() {}, syncSelection() {} }
  };
  const ctx = {
    store, startup, history,
    live: { point, map: { getCenter: () => ({ lat: site.lat, lng: site.lon }), getZoom: () => 10, jumpTo() {} }, camera: { zoneReady: Promise.resolve() } },
    state: { pending: null, urlReady: true, outlook: null },
    aborted: () => false, mapFailed: () => false,
    build: () => store.view.forecast.value.build, forecast: () => store.view.forecast.value,
    intent: () => store.view.intent.value, selectedFrame: () => store.view.forecast.value.selectedFrame,
    forecastSession: { load, commitFrame: (selectedFrame: string, requestedTime: string) => { store.writer.forecast({ selectedFrame }); store.writer.intent({ requestedTime }); } }
  } as unknown as PreviewContext;
  const ops = {} as PreviewOps;
  Object.assign(ops, { syncChannels() {}, syncTimeZone() {}, updateTimeUi() {}, updateOverlay() {}, inView: () => true }, createUrlWiring(ctx, ops));

  // Popping to an entry WITH avView keeps current time, model, layer and reference and writes them back to the URL.
  await ops.applyHistory();
  expect(load).not.toHaveBeenCalled();
  expect(store.view.intent.value).toMatchObject({
    model: 'icon-eu',
    requestedTime: t1,
    requestedLayer: 'star-rating',
    reference: 'msl'
  });
  const kept = new URLSearchParams(location.search);
  expect(kept.get('model')).toBe('icon-eu');
  expect(kept.get('t')).toBe(t1);
  expect(kept.get('layer')).toBe('star-rating');
  expect(kept.get('ref')).toBe('msl');

  // Popping to an entry WITHOUT avView (cold / external entry) restores time, model, layer and reference from the URL.
  historyState = null;
  location.search = `?model=gfs&t=${t0}&ref=agl`;
  await ops.applyHistory();
  expect(load).toHaveBeenCalledWith('gfs');
  expect(store.view.intent.value).toMatchObject({
    model: 'gfs',
    requestedTime: t0,
    requestedLayer: null,
    reference: 'agl'
  });
});

it('writes the pending spotCamera destination into the pushed URL entry at frame 0 during openSite', async () => {
  const test = setup(null, { lat: 46, lon: 7 });
  test.zone.resolve();
  const listeners = new Map<string, Set<(event?: unknown) => void>>();
  const emit = (type: string, event?: unknown) => { for (const cb of [...(listeners.get(type) ?? [])]) cb(event); };
  const map = {
    getCenter: () => ({ lat: 46, lng: 7 }),
    getZoom: () => 10,
    getMinZoom: () => 2,
    on: (type: string, cb: (event?: unknown) => void) => {
      let set = listeners.get(type);
      if (!set) listeners.set(type, set = new Set());
      set.add(cb);
    },
    off: (type: string, cb: (event?: unknown) => void) => { listeners.get(type)?.delete(cb); },
    jumpTo: vi.fn(),
    flyTo: vi.fn((_opts: unknown, eventData?: unknown) => { emit('movestart', eventData); }),
    easeTo: vi.fn()
  };
  // Point the existing setup's live.map at our animated mock map via openSite's closure.
  const build = fixtureBuild();
  const location = { search: `?model=gfs&t=${build.manifest.frames[0]!.validTime}` };
  vi.stubGlobal('window', { location });
  const startup = createStartup(location.search, null, false), store = createPreviewStore(startup.initial);
  store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id, mapReady: true });
  const writes: { mode: string; search: string }[] = [];
  const write = (mode: string, url: string) => { location.search = new URL(url, 'https://preview.test').search; writes.push({ mode, search: location.search }); };
  const history = createHistoryController({ pathname: () => '/', search: () => location.search, push: url => write('push', url), replace: url => write('replace', url) }, false);
  const ops = {} as PreviewOps;
  let shown: GeoPoint | null = null;
  const point = {
    site: () => shown,
    close: () => { shown = null; },
    open: vi.fn(async (at: GeoPoint, _mode?: string, opened?: () => void) => {
      shown = at;
      ops.writeUrl('push');
      opened?.();
    }),
    hold: () => () => {},
    settled: () => Promise.resolve(),
    feature: { followMapFrame() {}, syncSelection() {} }
  };
  const ctx = {
    store, startup, history,
    live: { point, map, camera: { zoneReady: Promise.resolve() } },
    state: { pending: null, urlReady: true, outlook: null },
    aborted: () => false, mapFailed: () => false,
    build: () => store.view.forecast.value.build, forecast: () => store.view.forecast.value,
    intent: () => store.view.intent.value, selectedFrame: () => store.view.forecast.value.selectedFrame,
    forecastSession: { load: vi.fn(), commitFrame() {} }
  } as unknown as PreviewContext;
  Object.assign(ops, { syncChannels() {}, syncTimeZone() {}, updateTimeUi() {}, updateOverlay() {}, inView: () => true }, createUrlWiring(ctx, ops));
  const commands = createCommands(ctx, ops);

  // Camera is still at (46, 7, z=10) mid-flight, but the pushed URL entry records destination (45.86, 6.19, z=11).
  commands.openSite({ name: 'Planfait', lat: 45.86, lon: 6.19 });
  await waitFor(() => expect(point.open).toHaveBeenCalledOnce());
  expect(map.flyTo).toHaveBeenCalledOnce();
  expect(writes.at(-1)?.mode).toBe('push');
  const params = new URLSearchParams(writes.at(-1)!.search);
  expect(params.get('lat')).toBe('45.8600');
  expect(params.get('lon')).toBe('6.1900');
  expect(params.get('z')).toBe('11');
  expect(params.get('site')).toBe('45.86000,6.19000');

  test.forecast.resolve();
});

it('shares the hour on the open Windgram and keeps the map hour on the underlying entry', () => {
  const { build, store, ops, location, point } = setup(site);
  Object.assign(location, { pathname: '/', origin: 'https://preview.test', href: 'https://preview.test/' });
  Object.assign(point, { shownAs: () => 'windgram' });
  const mapTime = build.manifest.frames[0]!.validTime;
  const validMs = Date.parse(mapTime) + 86_400_000;
  store.writer.point({ open: true, expanded: true, validMs });
  const link = new URL(ops.shareUrl!()!);
  expect(link.searchParams.get('t')).toBe(new Date(validMs).toISOString());
  expect(link.searchParams.get('run')).toBe('old-run');
  expect(link.searchParams.get('view')).toBe('windgram');
  ops.writeUrl('replace');
  expect(new URLSearchParams(location.search).get('t')).toBe(mapTime);
});

it('builds share URLs with Auto hour stamped, fixed run preserved, and GFS outlook unmasked (#1040)', () => {
  const build = fixtureBuild();
  const t0 = build.manifest.frames[0]!.validTime;
  const location = { pathname: '/', origin: 'https://www.windmark.app', search: '?model=auto', href: 'https://www.windmark.app/?model=auto' };
  vi.stubGlobal('window', { location });
  const startup = createStartup(location.search, null, false), store = createPreviewStore(startup.initial);
  store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id, mapReady: true });
  const history = createHistoryController({ pathname: () => '/', search: () => location.search, push() {}, replace() {} }, false);
  const ops = {} as PreviewOps;
  const map = { getCenter: () => ({ lat: 45.8, lng: 6.2 }), getZoom: () => 11 };
  const ctx = {
    store, startup, history,
    live: { point: null, map, camera: { zoneReady: Promise.resolve() } },
    state: { pending: null, pendingLinkedTime: null, urlReady: true, outlook: null },
    aborted: () => false, mapFailed: () => false,
    build: () => store.view.forecast.value.build, forecast: () => store.view.forecast.value,
    intent: () => store.view.intent.value, selectedFrame: () => store.view.forecast.value.selectedFrame,
    forecastSession: { load: vi.fn(), commitFrame() {} }
  } as unknown as PreviewContext;
  Object.assign(ops, { syncChannels() {}, syncTimeZone() {}, updateTimeUi() {}, updateOverlay() {}, inView: () => true }, createUrlWiring(ctx, ops));

  const autoShare = new URL(ops.shareUrl!()!);
  expect(autoShare.searchParams.get('t')).toBe(t0);
  expect(autoShare.searchParams.get('run')).toBeNull();

  store.writer.intent({ requestedRun: build.manifest.buildId });
  const fixedShare = new URL(ops.shareUrl!()!);
  expect(fixedShare.searchParams.get('run')).toBe(build.manifest.buildId);

  store.writer.intent({ requestedRun: null });
  ctx.state.outlook = { from: 'icon-eu', requestedTime: null, cancel() {} };
  const outlookShare = new URL(ops.shareUrl!()!);
  expect(outlookShare.searchParams.get('model')).toBe(build.manifest.model);
  expect(outlookShare.searchParams.get('t')).toBe(t0);
  expect(outlookShare.searchParams.get('run')).toBeNull();
});

it('restores cold URLs with glide settings', async () => {
  const build = fixtureBuild();
  const location = { pathname: '/', origin: 'https://www.windmark.app', search: '?model=gfs&lat=45.8&lon=6.2&z=11&glide=45.814,6.247&glideTo=45.782,6.22&glideMode=still&glidePolar=6.5,32,200,1.2,120' };
  vi.stubGlobal('window', { location });
  const startup = createStartup(location.search, null, false), store = createPreviewStore(startup.initial);
  store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id, mapReady: true });
  const history = createHistoryController({ pathname: () => '/', search: () => location.search, state: () => null, push() {}, replace() {} }, false);
  const openGlide = vi.fn(async () => {});
  const jumpTo = vi.fn();
  const ops = {} as PreviewOps;
  const ctx = {
    store, startup, history,
    live: {
      point: { at: () => null, site: () => null, isOpen: () => false, close: vi.fn(), open: vi.fn(async () => {}), feature: { followMapFrame() {} } },
      map: { getCenter: () => ({ lat: 45.8, lng: 6.2 }), getZoom: () => 11, jumpTo },
      camera: { zoneReady: Promise.resolve() },
      openGlide
    },
    state: { pending: null, pendingLinkedTime: null, urlReady: true, outlook: null },
    aborted: () => false, mapFailed: () => false,
    build: () => store.view.forecast.value.build, forecast: () => store.view.forecast.value,
    intent: () => store.view.intent.value, selectedFrame: () => store.view.forecast.value.selectedFrame,
    forecastSession: { load: vi.fn(), loadAuto: vi.fn(), commitFrame() {} }
  } as unknown as PreviewContext;
  Object.assign(ops, { syncChannels() {}, syncTimeZone() {}, updateTimeUi() {}, updateOverlay() {}, inView: () => true }, createUrlWiring(ctx, ops));

  await ops.applyHistory();
  expect(jumpTo).toHaveBeenCalledWith({ center: [6.2, 45.8], zoom: 11 }, { previewHistory: true });
  expect(openGlide).toHaveBeenCalledWith(
    { lat: 45.814, lon: 6.247 },
    { lat: 45.782, lon: 6.22 },
    { push: false, mode: 'Still air', settings: { ratio: 6.5, speedKmh: 32, extraM: 200, extraSinkMs: 1.2, minArrival: 120 } }
  );
});
