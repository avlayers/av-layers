import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { AUTO_MODEL_ID, PointSeriesController, zoneClock, type GeoPoint, type PinnedBuild, type PointSeries, type PointSeriesLoader } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import { outlookPointBuild } from '../../../../tests/client-point-fixture';

const auto = vi.hoisted(() => ({ build: null as unknown as PinnedBuild, calls: 0 }));
vi.mock('@av/client', async original => ({
  ...await original<typeof import('@av/client')>(),
  // Auto settles on the regional build in view.
  resolveAutoBuild: async () => { auto.calls++; return { build: auto.build, frame: auto.build.manifest.frames[0]! }; }
}));
const windgram = vi.hoisted(() => ({ frames: [] as Array<string | null> }));
vi.mock('@av/windgram', () => ({
  renderPointWindgram: (_host: unknown, _payload: unknown, _build: unknown, options: { frameId: string | null }) => {
    windgram.frames.push(options.frameId);
    return (frame: string | null) => { windgram.frames.push(frame); };
  },
  disposePointWindgram: () => {}
}));
vi.mock('../features/lazy', async () => ({ createPointSession: (await import('../features/point/point-session')).createPointSession }));
vi.mock('../features/point/point-marker', () => ({ createPointMarker: () => ({ show() {}, sync() {}, clear() {} }) }));
vi.mock('../features/point/point-anchor', () => ({ createPointAnchor: () => ({ show() {}, sync() {}, clear() {} }) }));
vi.mock('../features/point/point-camera', () => ({ easePointIntoClearView: () => false }));

import { createForecastSession } from '../features/forecast/forecast-session';
import { createHistoryController } from '../features/navigation/history-controller';
import { openLinkDay } from '../features/point/outlook-open';
import { createPreviewStore } from '../stores/app-store';
import { createCommands } from './command-handlers';
import type { PreviewContext } from './context';
import type { PreviewOps } from './display-ops';
import { createPointWiring } from './point-wiring';
import { createStartup } from './startup';
import { createUrlWiring } from './url-wiring';

/** GFS with its outlook: 40 map frames (Fri 30 Oct 00Z + 72 h) and 32 tail frames to +168 h. */
const gfs = outlookPointBuild();
/** ICON-EU in Zurich: the same 72 h as map frames only, so its last covered afternoon is Sunday 1 Nov. */
const iconEu: PinnedBuild = { ...gfs, manifest: { ...gfs.manifest, model: 'icon-eu', buildId: `${gfs.manifest.buildId.slice(0, -1)}e`, frames: gfs.manifest.frames.slice(0, 40), mapFrameCount: undefined } };
const ZURICH = { lat: 47.37, lon: 8.54 }, SITE = { lat: 47.3, lon: 8.6 };
/** The link day after Sunday's covered afternoon, and its GFS frame nearest 13:00 CET (f084, Mon 12Z). */
const MONDAY = '2026-11-02', TARGET = gfs.manifest.frames.find(frame => frame.validTime === '2026-11-02T12:00:00.000Z')!.id;
const NOW = Date.parse('2026-10-30T06:00:00Z');

const deferred = <T>() => { let resolve!: (value: T) => void, reject!: (error: unknown) => void; const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; }); return { promise, resolve, reject }; };

interface Options { from?: ModelId; site?: boolean; outside?: boolean; zoom?: number }

function setup({ from = AUTO_MODEL_ID, site = false, outside = false, zoom = 10 }: Options = {}) {
  auto.build = iconEu; auto.calls = 0; windgram.frames.length = 0;
  const location = { search: `?model=${from}&lat=${ZURICH.lat}&lon=${ZURICH.lon}&z=10` };
  const writes: string[] = [];
  vi.stubGlobal('window', { location });
  vi.stubGlobal('document', { querySelectorAll: () => [], querySelector: () => null, activeElement: null, body: null });
  const history = createHistoryController({ pathname: () => '/', search: () => location.search,
    push: url => { writes.push('push'); location.search = new URL(url, 'https://preview.test').search; },
    replace: url => { writes.push('replace'); location.search = new URL(url, 'https://preview.test').search; } }, false);
  const startup = createStartup(location.search, null, false), store = createPreviewStore(startup.initial);
  store.writer.intent({ model: from, pointHorizon: 'day' });
  store.writer.forecast({ mapReady: true, timeZone: 'Europe/Zurich' });
  // Point series: each load waits for `settleAll`; GFS answers outside its mask with `outside`.
  const loads: Array<() => void> = [];
  const loader = (build: PinnedBuild): PointSeriesLoader => ({
    load: (_horizon, _signal, options) => new Promise<PointSeries>(resolve => {
      loads.push(() => {
        const status = outside && build === gfs ? 'outside-domain' : 'valid';
        const payload = { layers: [], frames: build.manifest.frames.map(frame => ({ ...frame, layers: { 'star-rating': { status, value: status === 'valid' ? 2 : null } } })) } as unknown as PointSeries;
        options?.onProgress?.(payload, payload.frames.length, false);
        resolve(payload);
      });
    }),
    dispose() {}
  });
  const series = new PointSeriesController({ pointSeries: loader });
  const latest = vi.fn((model: ModelId) => model === 'gfs' ? gfsLatest.promise : Promise.resolve(iconEu));
  let gfsLatest = deferred<PinnedBuild>();
  const ops = {} as PreviewOps;
  const state = { urlReady: true, pendingSite: null, arriving: false, hourSet: false, routeRun: false, outlook: null } as unknown as PreviewContext['state'];
  const live = { point: null as unknown as ReturnType<typeof createPointWiring>, map: { getCenter: () => ({ lat: ZURICH.lat, lng: ZURICH.lon }), getZoom: () => zoom, jumpTo() {} }, camera: { zoneReady: Promise.resolve() }, sites: null, timeline: null };
  const ctx = {
    store, startup, history, live, state,
    aborted: () => false, mapFailed: () => false,
    build: () => store.view.forecast.value.build, forecast: () => store.view.forecast.value,
    intent: () => store.view.intent.value, selectedFrame: () => store.view.forecast.value.selectedFrame
  } as unknown as PreviewContext;
  ctx.forecastSession = createForecastSession({
    api: { latest, catalog: async () => [], run: vi.fn() } as never, writer: store.writer, intent: ctx.intent,
    center: () => ZURICH, mapFailed: () => false, aborted: () => false, now: () => NOW,
    hooks: {
      onLoading: model => live.point.loading(model),
      onBuild: next => { void live.point.buildChanged(next); },
      onSameBuild() {}, onExpired() {},
      onCleared: () => { void live.point.buildChanged(null); },
      onUrl: mode => ops.writeUrl(mode),
      watchExpiry: () => () => {}, startTimer() {}, stopTimer() {}
    }
  });
  Object.assign(ops, { syncChannels() {}, syncTimeZone() {}, updateTimeUi() {}, updateOverlay() {}, inView: () => true, focusRegion() {}, clearForecast() {} }, createUrlWiring(ctx, ops));
  const commands = createCommands(ctx, ops);
  const hint = vi.spyOn(commands, 'hint');
  const body = { replaceChildren() {}, tabIndex: 0, focus() {} };
  const root = { ownerDocument: {}, querySelector: (selector: string) => selector === '#point-body' ? body : null, querySelectorAll: () => [] } as unknown as HTMLElement;
  const wiring = live.point = createPointWiring({
    root, map: {} as never, store, series, build: ctx.build, selectedFrame: ctx.selectedFrame, mapOffsetMinutes: () => 60, displayedFrame: ctx.selectedFrame,
    wind: () => null, ensureLive: () => true, timeline: () => null, selectFrameById: vi.fn(), setViewMode: () => {},
    setHorizon: async horizon => { store.writer.intent({ pointHorizon: horizon }); await wiring.feature.loadRange(); },
    destroyed: () => false, selectModel: model => { void commands.selectModel(model); },
    siteAt: at => ({ site: site && Math.abs(at.lat - SITE.lat) < 1e-6 ? { name: 'Site', ...SITE } : null, saved: false }),
    siteChanged: () => ops.writeUrl('push'),
    onWindgramExit: () => state.outlook?.exit?.()
  });
  /** Settles every point load asked for so far, and those they start, until none is pending. */
  const settleAll = async () => { for (let i = 0; i < 30; i++) { await new Promise(resolve => setTimeout(resolve, 0)); const pending = loads.splice(0); if (!pending.length && i > 3) return; pending.forEach(load => load()); } };
  const model = () => store.view.intent.value.model, shown = () => store.view.forecast.value.build?.manifest.model;
  const urlModel = () => new URLSearchParams(location.search).get('model');
  /** Shows `from`'s regional build, with a point open as `view` (or none), before the tap. */
  async function start(view?: 'card' | 'expanded', at: GeoPoint = ZURICH) {
    await ctx.forecastSession.load(from);
    if (view) { const opening = wiring.open(at, view); await settleAll(); await opening; }
    writes.length = 0;
  }
  /** Taps the link; GFS's build arrives (or fails) when the test says. */
  async function tap(gfsAnswer: 'ok' | 'fail' = 'ok') {
    const tapped = openLinkDay(ctx, commands, MONDAY);
    await new Promise(resolve => setTimeout(resolve, 0));
    if (gfsAnswer === 'ok') gfsLatest.resolve(gfs); else gfsLatest.reject(new Error('GFS unavailable'));
    await settleAll();
    await tapped;
    await settleAll();
    gfsLatest = deferred<PinnedBuild>();
  }
  return { store, ctx, ops, state, commands, hint, series, wiring, writes, location, latest, model, shown, urlModel, settleAll, start, tap };
}

describe('the regional link to the GFS outlook', () => {
  beforeAll(async () => { await import('@av/windgram'); await import('../features/lazy'); });
  afterEach(() => vi.unstubAllGlobals());

  it('opens a direct Windgram on the link day\'s 13:00 GFS frame, keeps Auto in the URL, and returns to Auto on Back', async () => {
    const t = setup();
    await t.start();
    expect(t.shown()).toBe('icon-eu');
    await t.tap();
    expect([t.model(), t.shown()]).toEqual(['gfs', 'gfs']);
    expect(t.state.outlook?.from).toBe(AUTO_MODEL_ID);
    expect(t.store.view.point.value).toMatchObject({ open: true, expanded: true });
    expect(t.series.frameId).toBe(TARGET);
    expect(zoneClock(Date.parse(t.ctx.build()!.manifest.frames.find(frame => frame.id === TARGET)!.validTime), 'Europe/Zurich')).toEqual({ day: MONDAY, minute: 13 * 60 });
    expect(t.urlModel()).toBe(AUTO_MODEL_ID);
    // In-app Back closes the direct Windgram, and the model returns to Auto on the regional build.
    t.wiring.back();
    await t.settleAll();
    expect(t.store.view.point.value.open).toBe(false);
    expect([t.model(), t.shown(), t.state.outlook]).toEqual([AUTO_MODEL_ID, 'icon-eu', null]);
    expect(t.urlModel()).toBe(AUTO_MODEL_ID);
    expect(t.writes).not.toContain('push');
  });

  it('expands a card on the link day and, on Back, shows the card on the chosen ICON-EU at the rail\'s map hour', async () => {
    const t = setup({ from: 'icon-eu' });
    await t.start('card');
    const mapHour = t.ctx.selectedFrame();
    await t.tap();
    expect(t.shown()).toBe('gfs');
    expect(t.store.view.point.value).toMatchObject({ open: true, expanded: true });
    expect(t.series.frameId).toBe(TARGET);
    expect(windgram.frames.at(-1)).toBe(TARGET);
    expect(t.urlModel()).toBe('icon-eu');
    t.wiring.back();
    await t.settleAll();
    expect([t.model(), t.shown()]).toEqual(['icon-eu', 'icon-eu']);
    expect(t.store.view.point.value).toMatchObject({ open: true, expanded: false });
    expect(t.wiring.feature.current?.build).toBe(t.ctx.build());
    expect(t.series.frameId).toBe(t.ctx.selectedFrame());
    expect(t.ctx.selectedFrame()).toBe(mapHour);
    expect(t.writes).not.toContain('push');
  });

  it('moves an expanded Windgram to the link day and collapses it to the regional card', async () => {
    const t = setup();
    await t.start('expanded');
    await t.tap();
    expect(t.series.frameId).toBe(TARGET);
    expect(t.store.view.point.value.expanded).toBe(true);
    t.wiring.back();
    await t.settleAll();
    expect([t.model(), t.shown()]).toEqual([AUTO_MODEL_ID, 'icon-eu']);
    expect(t.store.view.point.value).toMatchObject({ open: true, expanded: false });
    expect(t.writes).not.toContain('push');
  });

  it('adds no history entry when it snaps to a site, and closing it pushes none either', async () => {
    const t = setup({ site: true });
    await t.start('card', SITE);
    await t.tap();
    expect(t.wiring.site()).toMatchObject(SITE);
    t.wiring.close();
    await t.settleAll();
    expect([t.model(), t.shown()]).toEqual([AUTO_MODEL_ID, 'icon-eu']);
    expect(t.writes).not.toContain('push');
  });

  it.each([
    ['a non-site point stays and reopens on the entry\'s model', false, true],
    ['a site point the entry does not name closes', true, false]
  ])('on browser Back during the view, %s, with no load of the view\'s own', async (_name, site, open) => {
    const t = setup({ site });
    await t.start('card', site ? SITE : ZURICH);
    await t.tap();
    const autoCalls = auto.calls;
    // Back: the entry is the one the view kept, so it names Auto and no site.
    const url = new URLSearchParams(t.location.search);
    url.delete('site');
    t.location.search = `?${url}`;
    const back = t.ops.applyHistory();
    await t.settleAll();
    await back;
    await t.settleAll();
    expect(t.state.outlook).toBeNull();
    expect([t.model(), t.shown()]).toEqual([AUTO_MODEL_ID, 'icon-eu']);
    // One Auto resolve, the entry's: the view itself loads nothing on the way out.
    expect(auto.calls).toBe(autoCalls + 1);
    expect(t.store.view.point.value.open).toBe(open);
    if (open) expect(t.store.view.point.value.expanded).toBe(false);
    if (open) expect(t.wiring.feature.current?.build).toBe(t.ctx.build());
  });

  it('ends the view with no return when another model is picked during it', async () => {
    const t = setup();
    await t.start();
    await t.tap();
    const picked = t.commands.selectModel('icon-eu');
    await t.settleAll();
    await picked;
    expect(t.state.outlook).toBeNull();
    t.wiring.back();
    await t.settleAll();
    expect([t.model(), t.shown()]).toEqual(['icon-eu', 'icon-eu']);
    expect(t.writes.filter(mode => mode === 'push')).toHaveLength(1);
  });

  it('returns at once when GFS fails to load', async () => {
    const t = setup({ from: 'icon-eu' });
    await t.start();
    await t.tap('fail');
    expect([t.model(), t.shown(), t.state.outlook]).toEqual(['icon-eu', 'icon-eu', null]);
    expect(t.writes).not.toContain('push');
  });

  it('says "No GFS outlook here" and returns where GFS leaves the point out', async () => {
    const t = setup({ outside: true });
    await t.start();
    await t.tap();
    expect(t.hint).toHaveBeenCalledWith('No GFS outlook here');
    expect(t.store.view.point.value.open).toBe(false);
    expect([t.model(), t.shown(), t.state.outlook]).toEqual([AUTO_MODEL_ID, 'icon-eu', null]);
  });

  it('returns at once when nothing opens (zoomed out, no place near)', async () => {
    const t = setup({ zoom: 6 });
    await t.start();
    await t.tap();
    expect(t.hint).toHaveBeenCalledWith('Pick a place first, then Mon 2');
    expect([t.model(), t.shown(), t.state.outlook]).toEqual([AUTO_MODEL_ID, 'icon-eu', null]);
  });
});
