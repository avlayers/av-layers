import { afterEach, expect, it, vi } from 'vitest';
import type { GeoPoint } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import { fixtureBuild } from '../../../../tests/forecast-fixture';
import { createHistoryController } from '../features/navigation/history-controller';
import { committedFrame, keptRequest } from '../features/forecast/forecast-model';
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
  const history = createHistoryController({ pathname: () => '/', search: () => location.search, push: url => write('push', url), replace: url => write('replace', url) }, false);
  const ops = {} as PreviewOps;
  const point = {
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
    if (chosen) ops.writeUrl('push');
  });
  const ctx = {
    store, startup, history,
    live: { point, map: { getCenter: () => ({ lat: center.lat, lng: center.lon }), getZoom: () => 10, jumpTo() {} }, camera: { zoneReady: zone.promise } },
    state: { pendingSite: null, arriving: false, urlReady: true },
    aborted: () => false, mapFailed: () => false,
    build: () => store.view.forecast.value.build, forecast: () => store.view.forecast.value,
    intent: () => store.view.intent.value, selectedFrame: () => store.view.forecast.value.selectedFrame,
    forecastSession: { load, commitFrame: (selectedFrame: string, requestedTime: string) => { store.writer.forecast({ selectedFrame }); store.writer.intent({ requestedTime }); } }
  } as unknown as PreviewContext;
  Object.assign(ops, { syncChannels() {}, syncTimeZone() {}, updateTimeUi() {}, updateOverlay() {}, inView: () => true }, createUrlWiring(ctx, ops));
  ops.selectIndex = createDisplayOps(ctx, ops).selectIndex;
  return { build, store, zone, forecast, history, point, load, writes, location, ops, commands: createCommands(ctx, ops) };
}

afterEach(() => vi.unstubAllGlobals());

it.each(['time', 'model'] as const)('keeps an explicit %s choice after the restored point opens while its forecast still loads', async choice => {
  const test = setup();
  test.zone.resolve();
  await test.ops.applyHistory();
  expect(test.point.open).toHaveBeenCalledOnce();
  expect(test.history.restoring()).toBe(false);
  if (choice === 'time') test.commands.selectFrame(1, 'push');
  else test.commands.selectModel('icon-eu');
  expect(test.writes.at(-1)?.mode).toBe('push');
  expect(new URLSearchParams(test.location.search).get(choice === 'time' ? 't' : 'model')).toBe(choice === 'time' ? test.build.manifest.frames[1]!.validTime : 'icon-eu');
  test.forecast.resolve();
});

it.each(['time', 'model'] as const)('keeps an explicit %s choice while the restored point waits for its timezone', async choice => {
  const test = setup(), restoring = test.ops.applyHistory();
  await vi.waitFor(() => expect(test.load).toHaveBeenCalledOnce());
  expect(test.history.restoring()).toBe(true);
  if (choice === 'time') test.commands.selectFrame(1, 'push');
  else test.commands.selectModel('icon-eu');
  expect(test.history.restoring()).toBe(false);
  expect(test.writes.at(-1)?.mode).toBe('push');
  test.zone.resolve();
  await restoring;
  const params = new URLSearchParams(test.location.search);
  expect(params.get(choice === 'time' ? 't' : 'model')).toBe(choice === 'time' ? test.build.manifest.frames[1]!.validTime : 'icon-eu');
  expect(test.writes.every(write => write.mode === 'push')).toBe(true);
  test.forecast.resolve();
});

it('reopens the same launch when history selects another immutable run', async () => {
  const test = setup(site);
  test.zone.resolve();
  await test.ops.applyHistory();
  expect(test.load).toHaveBeenCalledWith('gfs');
  expect(test.point.open).toHaveBeenCalledWith(site, 'card', expect.any(Function));
  expect(test.point.site()).toEqual(site);
  expect(test.store.view.intent.value.requestedRun).toBe('new-run');
  expect(new URLSearchParams(test.location.search).get('site')).toBe('46.00000,7.00000');
  test.forecast.resolve();
});

it('keeps the keyboard point when the restored launch finishes waiting for its timezone', async () => {
  const center = { lat: 45, lon: 8 }, test = setup(null, center), restoring = test.ops.applyHistory();
  await vi.waitFor(() => expect(test.load).toHaveBeenCalledOnce());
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
  await vi.waitFor(() => expect(test.load).toHaveBeenCalledOnce());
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
    state: { pendingSite: null, arriving: false, routeRun: false, urlReady: true },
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

it('omits units= from default shared URLs even after the sender toggles or saves units', () => {
  const test = setup();
  const storage = new Map<string, string>([['av.units', 'imperial']]);
  const startup = createStartup('', { getItem: k => storage.get(k) ?? null, setItem: (k, v) => { storage.set(k, v); } }, false);
  const store = createPreviewStore(startup.initial);
  store.writer.forecast({ build: test.build, selectedFrame: test.build.manifest.frames[0]!.id, mapReady: true });
  store.writer.intent({ units: 'imperial' });
  const ctx = {
    store, startup, history: test.history,
    live: { point: test.point, map: { getCenter: () => ({ lat: site.lat, lng: site.lon }), getZoom: () => 10, jumpTo() {} }, camera: { zoneReady: Promise.resolve() } },
    state: { pendingSite: null, arriving: false, urlReady: true },
    aborted: () => false, mapFailed: () => false,
    build: () => store.view.forecast.value.build, forecast: () => store.view.forecast.value,
    intent: () => store.view.intent.value, selectedFrame: () => store.view.forecast.value.selectedFrame,
    forecastSession: { load: test.load, commitFrame() {} }
  } as unknown as PreviewContext;
  const ops = {} as PreviewOps;
  Object.assign(ops, { syncChannels() {}, syncTimeZone() {}, updateTimeUi() {}, updateOverlay() {}, inView: () => true }, createUrlWiring(ctx, ops));

  ops.writeUrl('replace');
  expect(new URLSearchParams(test.location.search).has('units')).toBe(false);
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
    state: { pendingSite: null, arriving: false, urlReady: true },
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

  expect(point.open).toHaveBeenCalledWith(site, 'card', expect.any(Function));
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
    state: { pendingSite: null, arriving: false, urlReady: true },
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
  expect(point.open).toHaveBeenCalledWith(site, 'card', expect.any(Function));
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
