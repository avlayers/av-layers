import { RollbackHistory } from '@av/client/rollback';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { AUTO_MODEL_ID, PointSeriesController, zoneClock, type GeoPoint, type PinnedBuild, type PointSeries, type PointSeriesLoader } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import { outlookPointBuild } from '~tests/client-point-fixture';

const auto = vi.hoisted(() => ({ build: null as unknown as PinnedBuild, calls: 0, at: undefined as number | undefined }));
vi.mock('@av/client', async original => ({
  ...await original<typeof import('@av/client')>(),
  // Auto settles on the regional build in view.
  resolveAutoBuild: async (_api: unknown, options: { validTimeMs?: number }) => { auto.calls++; auto.at = options.validTimeMs; return { build: auto.build, frame: auto.build.manifest.frames[0]! }; }
}));
const windgram = vi.hoisted(() => ({ frames: [] as Array<string | null>, onFrame: null as ((id: string) => void) | null }));
vi.mock('@av/windgram', () => ({
  renderPointWindgram: (_host: unknown, _payload: unknown, _build: unknown, options: { frameId: string | null; onFrame?(id: string): void }) => {
    windgram.frames.push(options.frameId);
    windgram.onFrame = options.onFrame ?? null;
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
import { openLinkDay, openNextDay } from '../features/point/outlook-open';
import { createPreviewStore } from '../stores/app-store';
import { createCommands } from './command-handlers';
import type { PreviewContext } from './context';
import { createDisplayOps, type PreviewOps } from './display-ops';
import { createPointWiring } from './point-wiring';
import { createStartup } from './startup';
import { createUrlWiring } from './url-wiring';

/** Earlier GFS run with its outlook: 40 map frames (Fri 30 Oct 00Z + 72 h) and 32 tail frames to +168 h. */
const gfs = outlookPointBuild();
/** ICON-EU in Zurich: the same 72 h as map frames only, so its last covered afternoon is Sunday 1 Nov. */
const iconEu: PinnedBuild = { ...gfs, manifest: { ...gfs.manifest, model: 'icon-eu', buildId: `${gfs.manifest.buildId.slice(0, -1)}e`, frames: gfs.manifest.frames.slice(0, 40), mapFrameCount: undefined } };
const ZURICH = { lat: 47.37, lon: 8.54 }, SITE = { lat: 47.3, lon: 8.6 };
/** The link day after Sunday's covered afternoon, and its GFS frame nearest 13:00 CET (f084, Mon 12Z). */
const MONDAY = '2026-11-02', TARGET = gfs.manifest.frames.find(frame => frame.validTime === '2026-11-02T12:00:00.000Z')!.id;
const NOW = Date.parse('2026-10-30T06:00:00Z');

const deferred = <T>() => { let resolve!: (value: T) => void, reject!: (error: unknown) => void; const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; }); return { promise, resolve, reject }; };

interface Options { from?: ModelId; site?: boolean; outside?: boolean; zoom?: number; route?: boolean }

function setup({ from = AUTO_MODEL_ID, site = false, outside = false, zoom = 10, route = false }: Options = {}) {
  auto.build = iconEu; auto.calls = 0; windgram.frames.length = 0; windgram.onFrame = null;
  const location = new URL(`https://preview.test/?model=${from}&lat=${ZURICH.lat}&lon=${ZURICH.lon}&z=10`);
  let historyState: unknown = { avView: { kind: 'map' } };
  const writes: string[] = [];
  vi.stubGlobal('window', { location, history: { get state() { return historyState; } } });
  vi.stubGlobal('document', { querySelectorAll: () => [], querySelector: () => null, activeElement: null, body: null });
  const history = createHistoryController({ pathname: () => '/', search: () => location.search, state: () => historyState,
    push: (url, data) => { writes.push('push'); historyState = data; location.search = new URL(url, 'https://preview.test').search; },
    replace: (url, data) => { writes.push('replace'); historyState = data; location.search = new URL(url, 'https://preview.test').search; } }, false);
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
  const state = { urlReady: true, pending: null, routeRun: false, outlook: null } as unknown as PreviewContext['state'];
  const live = { point: null as unknown as ReturnType<typeof createPointWiring>, map: { getCenter: () => ({ lat: ZURICH.lat, lng: ZURICH.lon }), getZoom: () => zoom, jumpTo() {} }, camera: { zoneReady: Promise.resolve() }, sites: null, timeline: null,
    route: route ? { encoded: () => '_p~iF~ps|U', briefing: () => ({}) } : null };
  const ctx = {
    store, startup, history, live, state, get forecastSession() { return session; },
    aborted: () => false, mapFailed: () => false,
    build: () => store.view.forecast.value.build, forecast: () => store.view.forecast.value,
    intent: () => store.view.intent.value, selectedFrame: () => store.view.forecast.value.selectedFrame
  } as unknown as PreviewContext;
  const session = createForecastSession({
    api: { rollbacks: new RollbackHistory(), latest, catalog: async () => [], run: vi.fn() } as never, writer: store.writer, intent: ctx.intent, forecast: ctx.forecast,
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
  // The Windgram's hour taps take the app's own path: `selectFrameById`, then `selectIndex`, which commits the hour and writes the URL.
  const display = createDisplayOps(ctx, () => ops.writeUrl('replace'));
  display.updateTimeUi = display.updateOverlay = () => {};
  display.syncChannels = display.syncTimeZone = () => {};
  const ops: PreviewOps = { ...display, ...createUrlWiring(ctx, display), inView: () => true, focusRegion() {}, clearForecast() {} };
  const commands = createCommands(ctx, ops);
  const hint = vi.spyOn(commands, 'hint');
  const body = { replaceChildren() {}, tabIndex: 0, focus() {} };
  const root = { ownerDocument: {}, querySelector: (selector: string) => selector === '#point-body' ? body : null, querySelectorAll: () => [] } as unknown as HTMLElement;
  const wiring = live.point = createPointWiring({
    root, map: {} as never, store, series, build: ctx.build, selectedFrame: ctx.selectedFrame, mapOffsetMinutes: () => 60, displayedFrame: ctx.selectedFrame,
    wind: () => null, ensureLive: () => true, timeline: () => null, selectFrameById: id => ops.selectFrameById(id), setViewMode: () => {},
    setHorizon: async horizon => { store.writer.intent({ pointHorizon: horizon }); await wiring.feature.loadRange(); },
    destroyed: () => false, selectModel: model => { void commands.selectModel(model); },
    siteAt: at => ({ site: site && Math.abs(at.lat - SITE.lat) < 1e-6 ? { name: 'Site', ...SITE } : null, saved: false }),
    siteChanged: () => ops.writeUrl('replace'),
    viewChanged: mode => ops.writeUrl(mode),
    pointMoved: () => {},
    onPointIntent: action => state.outlook?.exit?.(action)
  });
  onTestFinished(() => { wiring.feature.dispose(); ctx.forecastSession.dispose(); });
  const flush = async () => {
    await vi.advanceTimersByTimeAsync(0);
    // Cold imports (including Windgram's stylesheet) run outside the fake timer queue.
    await vi.dynamicImportSettled();
  };
  /** Settles every point load asked for so far, and those they start, until none is pending. */
  const settleAll = async () => {
    let idle = 0;
    for (let i = 0; i < 40; i++) {
      await flush();
      const pending = loads.splice(0);
      if (pending.length) { idle = 0; pending.forEach(load => load()); continue; }
      if (ctx.forecast().pendingModel === null && !wiring.feature.pending && ++idle >= 2) return;
    }
    throw new Error(`settleAll did not reach quiescence (loads=${loads.length}, pendingModel=${ctx.forecast().pendingModel}, pointPending=${wiring.feature.pending})`);
  };
  /** Drives queued loads until `task` settles, then drains any follow-up work it started. */
  const settleUntil = async (task: Promise<unknown>) => {
    let done = false;
    const settled = task.finally(() => { done = true; });
    settled.catch(() => {});
    for (let i = 0; i < 40 && !done; i++) {
      await flush();
      loads.splice(0).forEach(load => load());
    }
    if (!done) throw new Error(`settleUntil did not complete (loads=${loads.length})`);
    await settled;
    await settleAll();
  };
  const model = () => store.view.intent.value.model, shown = () => store.view.forecast.value.build?.manifest.model;
  const urlModel = () => new URLSearchParams(location.search).get('model'), url = (name: string) => new URLSearchParams(location.search).get(name);
  /** Shows `from`'s regional build, with a point open as `view` (or none), before the tap. */
  async function start(view?: 'card' | 'expanded', at: GeoPoint = ZURICH) {
    await ctx.forecastSession.load(from);
    if (view) await settleUntil(wiring.open(at, view));
    writes.length = 0;
  }
  /** Taps the link; GFS's build arrives (or fails) when the test says. */
  async function tap(gfsAnswer: 'ok' | 'fail' = 'ok') {
    const tapped = openLinkDay(ctx, commands, MONDAY);
    await flush();
    if (gfsAnswer === 'ok') gfsLatest.resolve(gfs); else gfsLatest.reject(new Error('GFS unavailable'));
    await settleUntil(tapped);
    gfsLatest = deferred<PinnedBuild>();
  }
  /** Taps Auto's link chip; GFS's build arrives at once if Auto stays on the model shown. */
  async function tapNext() {
    const tapped = openNextDay(ctx, commands, MONDAY);
    await flush();
    gfsLatest.resolve(gfs);
    await settleUntil(tapped);
    gfsLatest = deferred<PinnedBuild>();
  }
  return { tapNext, store, ctx, ops, state, commands, hint, series, wiring, writes, location, setHistoryState: (next: unknown) => { historyState = next; }, latest, model, shown, urlModel, url, flush, settleAll, settleUntil, start, tap, resolveGfs: () => gfsLatest.resolve(gfs) };
}

describe('the regional link to the GFS outlook', () => {
  beforeEach(() => vi.useFakeTimers({ now: NOW }));
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

  it.each(['close', 'another point', 'Back', 'model'])('respects %s while the GFS outlook is loading', async action => {
    const t = setup({ from: 'icon-eu' });
    await t.start();
    await t.settleUntil(t.wiring.open(SITE, 'card', undefined, { push: false }));
    const pending = openLinkDay(t.ctx, t.commands, MONDAY);
    await t.flush();
    expect(t.state.outlook?.from).toBe('icon-eu');
    if (action === 'close') t.commands.closePoint();
    const picked = action === 'another point' ? t.wiring.open(ZURICH) : undefined;
    if (action === 'model') await t.commands.selectModel('icon-eu');
    if (action === 'Back') {
      t.setHistoryState({ avView: { kind: 'map' } });
      await t.ops.applyHistory();
    }
    t.resolveGfs();
    await t.settleUntil(Promise.all([pending, picked]));
    expect(t.wiring.at()).toEqual(action === 'another point' ? ZURICH : action === 'model' ? SITE : null);
    if (action === 'close' || action === 'Back') {
      expect(t.url('site')).toBeNull();
      const share = t.ops.shareUrl?.();
      expect(share).toBeTruthy();
      expect(new URL(share!).searchParams.has('site')).toBe(false);
    }
    expect(t.store.view.point.value.expanded).toBe(false);
    expect([t.model(), t.shown(), t.urlModel(), t.state.outlook]).toEqual(['icon-eu', 'icon-eu', 'icon-eu', null]);
  });

  it('keeps the collapsed card in the URL when leaving a pending GFS switch', async () => {
    const t = setup({ from: 'icon-eu' });
    await t.start();
    await t.settleUntil(t.wiring.open(SITE, 'expanded', undefined, { push: false }));
    expect(t.url('view')).toBe('windgram');
    const pending = openLinkDay(t.ctx, t.commands, MONDAY);
    await t.flush();
    t.commands.collapsePoint();
    t.resolveGfs();
    await t.settleUntil(pending);
    expect(t.store.view.point.value).toMatchObject({ open: true, expanded: false });
    expect(t.url('site')).toBe('47.30000,8.60000');
    expect(t.url('view')).toBeNull();
  });

  it('keeps the first point picked while the map waits for GFS', async () => {
    const t = setup({ from: 'icon-eu' });
    await t.start();
    const pending = openLinkDay(t.ctx, t.commands, MONDAY);
    await t.flush();
    const picked = t.wiring.open(SITE);
    await t.flush();
    t.resolveGfs();
    await t.settleUntil(Promise.all([pending, picked]));
    expect(t.wiring.at()).toEqual(SITE);
    expect(t.store.view.point.value.expanded).toBe(false);
    expect([t.shown(), t.urlModel(), t.state.outlook]).toEqual(['icon-eu', 'icon-eu', null]);
  });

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
    t.commands.backPoint();
    await t.settleAll();
    expect(t.store.view.point.value.open).toBe(false);
    expect([t.model(), t.shown(), t.state.outlook]).toEqual([AUTO_MODEL_ID, 'icon-eu', null]);
    expect(t.urlModel()).toBe(AUTO_MODEL_ID);
    expect(t.writes).not.toContain('push');
  });

  it('expands a card on the link day and, on Back, shows the card on the chosen ICON-EU at the Clock\'s map hour', async () => {
    const t = setup({ from: 'icon-eu' });
    await t.start('card');
    const mapHour = t.ctx.selectedFrame();
    await t.tap();
    expect(t.shown()).toBe('gfs');
    expect(t.store.view.point.value).toMatchObject({ open: true, expanded: true });
    expect(t.series.frameId).toBe(TARGET);
    expect(windgram.frames.at(-1)).toBe(TARGET);
    expect(t.urlModel()).toBe('icon-eu');
    t.commands.backPoint();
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
    t.commands.backPoint();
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
    t.setHistoryState(null);
    await t.settleUntil(t.ops.applyHistory());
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
    await t.settleUntil(t.commands.selectModel('icon-eu'));
    expect(t.state.outlook).toBeNull();
    t.commands.backPoint();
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

  it('keeps a GFS hour picked in the view out of the regional model, and out of the URL', async () => {
    const t = setup({ from: 'icon-eu' });
    await t.start('card');
    const mapHour = t.ctx.selectedFrame(), requested = t.ctx.intent().requestedTime, urlTime = t.url('t');
    await t.tap();
    // A tap on a GFS map hour in the Windgram: the real `selectFrameById` commits it as GFS's requested hour.
    const picked = t.ctx.build()!.manifest.frames[30]!;
    expect(picked.id).not.toBe(mapHour);
    windgram.onFrame!(picked.id);
    await t.settleAll();
    expect([t.ctx.selectedFrame(), t.ctx.intent().requestedTime]).toEqual([picked.id, picked.validTime]);
    expect([t.urlModel(), t.url('t'), t.url('run')]).toEqual(['icon-eu', urlTime, null]);
    t.commands.backPoint();
    await t.settleAll();
    expect([t.model(), t.shown()]).toEqual(['icon-eu', 'icon-eu']);
    expect([t.ctx.selectedFrame(), t.ctx.intent().requestedTime]).toEqual([mapHour, requested]);
    expect(t.writes).not.toContain('push');
  });

  it('writes neither GFS nor its run into the URL while a route is drawn', async () => {
    const t = setup({ from: 'icon-eu', route: true });
    await t.start('card');
    t.ops.writeUrl('replace');
    expect([t.urlModel(), t.url('run')]).toEqual(['icon-eu', iconEu.manifest.buildId]);
    await t.tap();
    expect(t.shown()).toBe('gfs');
    t.ops.writeUrl('push');
    expect([t.urlModel(), t.url('run'), t.url('route')]).toEqual(['icon-eu', null, '_p~iF~ps|U']);
    expect(t.writes).not.toContain('push');
  });

  it('returns to the model it left on browser Back to an entry that names no model', async () => {
    const t = setup({ from: 'icon-eu' });
    await t.start('card');
    await t.tap();
    const url = new URLSearchParams(t.location.search);
    url.delete('model');
    t.location.search = `?${url}`;
    t.setHistoryState(null);
    await t.settleUntil(t.ops.applyHistory());
    expect([t.model(), t.shown(), t.state.outlook]).toEqual(['icon-eu', 'icon-eu', null]);
  });

  it('does not overwrite the popped target entry with model=gfs on browser Back from GFS outlook', async () => {
    const t = setup({ from: 'icon-eu' });
    await t.start('card');
    await t.tap();
    expect([t.model(), t.shown()]).toEqual(['gfs', 'gfs']);
    // Simulate Browser Back popping to the prior Map entry on icon-eu.
    t.location.search = `?model=icon-eu&lat=${ZURICH.lat}&lon=${ZURICH.lon}&z=10`;
    t.setHistoryState({ avView: { kind: 'map' } });
    await t.settleUntil(t.ops.applyHistory());
    expect([t.model(), t.shown(), t.state.outlook]).toEqual(['icon-eu', 'icon-eu', null]);
    expect(t.urlModel()).toBe('icon-eu');
    expect(t.store.view.point.value.open).toBe(false);
  });

  it('settles a temporary model switch only once the held point has reopened on GFS', async () => {
    const t = setup({ from: 'icon-eu' });
    await t.start('card');
    let reopened: unknown = 'pending';
    const switching = t.commands.selectModel('gfs', true).then(() => { reopened = [t.wiring.feature.current?.build.manifest.model, t.store.view.point.value.busy]; });
    await t.flush();
    t.resolveGfs();
    await t.settleUntil(switching);
    // Its series has loaded, so `openDay` moves a card that is there.
    expect(reopened).toEqual(['gfs', false]);
  });

  it('moves Auto to the next model of the chain on the link day, with no outlook view and no history entry', async () => {
    const t = setup();
    await t.start();
    const ch2: PinnedBuild = { ...iconEu, manifest: { ...iconEu.manifest, model: 'icon-ch2', buildId: `${iconEu.manifest.buildId.slice(0, -1)}c` } };
    auto.build = ch2;
    await t.tapNext();
    // Monday 13:00 CET, after the map's last frame.
    expect(auto.at).toBe(Date.parse('2026-11-02T12:00:00Z'));
    expect([t.model(), t.shown(), t.state.outlook]).toEqual([AUTO_MODEL_ID, 'icon-ch2', null]);
    expect(t.writes).not.toContain('push');
  });

  it('opens the GFS outlook from Auto\'s link chip when Auto stays on the build shown, and returns to the hour it left', async () => {
    const t = setup();
    await t.start();
    const frame = t.ctx.selectedFrame();
    await t.tapNext();
    expect([t.model(), t.shown(), t.state.outlook?.from]).toEqual(['gfs', 'gfs', AUTO_MODEL_ID]);
    // The hour it left, pinned as the Clock had it.
    expect(t.state.outlook?.requestedTime).toBe(iconEu.manifest.frames.find(item => item.id === frame)!.validTime);
  });

  it('stops naming the next model on Auto\'s link chip when Auto loads another one there', async () => {
    const t = setup();
    await t.start();
    vi.spyOn(t.ctx.forecastSession, 'autoNext').mockReturnValue('icon-ch2');
    const refuse = vi.spyOn(t.ctx.forecastSession, 'refuseNext');
    auto.build = gfs;
    await t.tapNext();
    expect(refuse).toHaveBeenCalledWith('icon-ch2', iconEu.manifest.buildId);
    expect([t.model(), t.shown(), t.state.outlook]).toEqual([AUTO_MODEL_ID, 'gfs', null]);
  });
});
