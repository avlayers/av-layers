import { afterEach, expect, it, vi } from 'vitest';
import type { GeoPoint } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import { fixtureBuild } from '../../../../tests/forecast-fixture';
import { createHistoryController } from '../features/navigation/history-controller';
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
    state: { pendingSite: null, arriving: false, hourSet: false, urlReady: true },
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
  expect(test.point.open).toHaveBeenCalledWith(center, 'windgram');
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
  test.commands.selectModel('icon');
  expect(test.ops.focusRegion).toHaveBeenCalledWith('icon');
  test.zone.resolve();
  await restoring;
  expect(test.point.open).not.toHaveBeenCalled();
  expect(test.point.site()).toBeNull();
  expect(new URLSearchParams(test.location.search).has('site')).toBe(false);
});
