import { beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { PointSeriesController, type PinnedBuild, type PointSeries, type PointSeriesLoader } from '@av/client';
import { fixtureBuild } from '~tests/forecast-fixture';

const easePointIntoClearView = vi.hoisted(() => vi.fn(() => false));
const lazyState = vi.hoisted(() => ({ failOnce: false }));
const renderPointWindgram = vi.hoisted(() => vi.fn(() => () => {}));
vi.mock('@av/windgram', () => ({
  renderPointWindgram,
  showPointPanel: () => true,
  disposePointWindgram: () => {}
}));
vi.mock('../features/lazy', async () => {
  const { createPointSession } = await import('../features/point/point-session');
  return {
    createPointSession: (...args: Parameters<typeof createPointSession>) => {
      if (lazyState.failOnce) { lazyState.failOnce = false; throw new Error('chunk unavailable'); }
      return createPointSession(...args);
    }
  };
});
vi.mock('../features/point/point-marker', () => ({ createPointMarker: () => ({ show() {}, sync() {}, clear() {} }) }));
vi.mock('../features/point/point-anchor', () => ({ createPointAnchor: () => ({ show() {}, sync() {}, clear() {} }) }));
vi.mock('../features/point/point-camera', () => ({ easePointIntoClearView }));
const groundAlongMock = vi.fn(async () => [1508]);
vi.mock('../features/route/route-ground', () => ({ groundAlong: groundAlongMock }));

import { createHistoryController } from '../features/navigation/history-controller';
import { createPreviewStore } from '../stores/app-store';
import { createCommands } from './command-handlers';
import type { PreviewContext } from './context';
import type { PreviewOps } from './display-ops';
import { createPointWiring } from './point-wiring';
import { createStartup } from './startup';
import { createUrlWiring } from './url-wiring';
import { moveToSpot } from '../features/map/spot-camera';

const LAUNCH = { name: 'Col de la Forclaz', lat: 45.8065, lon: 6.2456 };

describe('point wiring history', () => {
  beforeAll(async () => { await import('@av/windgram'); await import('../features/lazy'); });

  it('pushes a new point history entry when clicking a named launch without overwriting the map entry', async () => {
    const build = fixtureBuild();
    const stack: { search: string; state: unknown }[] = [
      { search: `?model=gfs&lat=45.8&lon=6.2&z=10`, state: { avView: { kind: 'map' } } }
    ];
    let index = 0;
    const location = {
      get search() { return stack[index]!.search; },
      set search(value: string) { stack[index]!.search = value; }
    };
    vi.stubGlobal('window', { location, history: { get state() { return stack[index]!.state; }, get length() { return stack.length; } } });
    vi.stubGlobal('document', { querySelectorAll: () => [], querySelector: () => null, activeElement: null, body: null });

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

    const loader = (pinned: PinnedBuild): PointSeriesLoader => ({
      load: (_horizon, _signal, options) => {
        const payload = { layers: [], frames: pinned.manifest.frames.map(frame => ({ ...frame, layers: {} })) } as unknown as PointSeries;
        options?.onProgress?.(payload, payload.frames.length, false);
        return Promise.resolve(payload);
      },
      dispose() {}
    });
    const series = new PointSeriesController({ pointSeries: loader });
    const ops = {} as PreviewOps;
    const live = {
      point: null as unknown as ReturnType<typeof createPointWiring>,
      map: { getCenter: () => ({ lat: 45.8, lng: 6.2 }), getZoom: () => 10, jumpTo() {} },
      camera: { zoneReady: Promise.resolve() }
    };
    const ctx = {
      store, startup, history, live,
      state: { pending: null, urlReady: true, outlook: null },
      aborted: () => false, mapFailed: () => false,
      build: () => store.view.forecast.value.build, forecast: () => store.view.forecast.value,
      intent: () => store.view.intent.value, selectedFrame: () => store.view.forecast.value.selectedFrame,
      forecastSession: { load: vi.fn(), commitFrame() {} }
    } as unknown as PreviewContext;
    Object.assign(ops, { syncChannels() {}, syncTimeZone() {}, updateTimeUi() {}, updateOverlay() {} }, createUrlWiring(ctx, ops));

    const body = { replaceChildren() {}, tabIndex: 0, focus() {} };
    const root = { ownerDocument: {}, querySelector: (selector: string) => selector === '#point-body' ? body : null, querySelectorAll: () => [] } as unknown as HTMLElement;
    const point = live.point = createPointWiring({
      root, map: {} as never, store, series, build: ctx.build, selectedFrame: ctx.selectedFrame,
      mapOffsetMinutes: () => 60, displayedFrame: ctx.selectedFrame, wind: () => null, ensureLive: () => true,
      timeline: () => null, selectFrameById: () => {}, setViewMode: () => {}, setHorizon: () => {},
      destroyed: () => false, selectModel: () => {},
      siteAt: at => ({ site: Math.abs(at.lat - LAUNCH.lat) < 1e-6 ? LAUNCH : null, saved: false }),
      siteChanged: () => ops.writeUrl('replace'),
      viewChanged: mode => ops.writeUrl(mode),
      pointMoved: () => {}
    });
    onTestFinished(() => point.feature.dispose());

    // Clicking a named launch pushes a new history entry on top of the untouched map entry.
    const show = vi.spyOn(point.marker, 'show'), clear = vi.spyOn(point.marker, 'clear');
    const bailed = point.open(LAUNCH);
    expect(show).toHaveBeenCalledOnce();
    store.writer.forecast({ build: null });
    await bailed;
    expect(clear).toHaveBeenCalledOnce();
    await point.open(LAUNCH);
    expect(show).toHaveBeenCalledOnce();
    clear.mockClear();
    store.writer.forecast({ build });
    const first = point.open({ lat: 45.8, lon: 6.2 });
    const target = { lat: LAUNCH.lat, lon: LAUNCH.lon };
    const opening = point.open(target, 'card');
    expect(show).toHaveBeenLastCalledWith(target);
    expect(point.at()).toBeNull();
    expect(stack).toHaveLength(1);
    await Promise.all([first, opening]);
    expect(clear).not.toHaveBeenCalled();
    expect(stack).toHaveLength(2);
    expect(stack[0]!.state).toEqual({ avView: { kind: 'map' } });
    expect(new URLSearchParams(stack[0]!.search).has('site')).toBe(false);
    expect(stack[1]!.state).toEqual({ avView: { kind: 'point', at: { lat: LAUNCH.lat, lon: LAUNCH.lon }, mode: 'card', pushed: { card: true, expanded: false, full: false } } });
    expect(new URLSearchParams(stack[1]!.search).get('site')).toBe('45.80650,6.24560');
  });

  it('steps back through session-pushed card/Windgram entries on in-app ← and ✕, and replaces otherwise (UX-03)', async () => {
    const build = fixtureBuild();
    const OTHER = { lat: 45.85, lon: 6.29 };
    const stack: { search: string; state: unknown }[] = [
      { search: '?model=gfs&lat=45.8&lon=6.2&z=10', state: { avView: { kind: 'map' } } }
    ];
    let index = 0;
    let blockPush = false;
    const back = vi.fn();
    const go = vi.fn();
    const location = {
      get search() { return stack[index]!.search; },
      set search(value: string) { stack[index]!.search = value; }
    };
    vi.stubGlobal('window', {
      location,
      history: { get state() { return stack[index]!.state; }, get length() { return stack.length; }, back, go }
    });
    vi.stubGlobal('document', { querySelectorAll: () => [], querySelector: () => null, activeElement: null, body: null });

    const history = createHistoryController({
      pathname: () => '/',
      search: () => stack[index]!.search,
      state: () => stack[index]!.state,
      push: (url, data) => {
        if (blockPush) throw new DOMException('limited', 'SecurityError');
        stack.splice(index + 1);
        stack.push({ search: new URL(url, 'https://preview.test').search, state: data });
        index = stack.length - 1;
      },
      replace: (url, data) => {
        stack[index] = { search: new URL(url, 'https://preview.test').search, state: data };
      },
      // In-app steps go through the controller; one step is the browser's back().
      go: delta => { if (delta === -1) back(); else go(delta); }
    }, false);

    const startup = createStartup(location.search, null, false);
    const store = createPreviewStore(startup.initial);
    store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id, mapReady: true });

    const loader = (pinned: PinnedBuild): PointSeriesLoader => ({
      load: (_horizon, _signal, options) => {
        const payload = { layers: [], frames: pinned.manifest.frames.map(frame => ({ ...frame, layers: {} })) } as unknown as PointSeries;
        options?.onProgress?.(payload, payload.frames.length, false);
        return Promise.resolve(payload);
      },
      dispose() {}
    });
    const series = new PointSeriesController({ pointSeries: loader });
    const ops = {} as PreviewOps;
    const live = {
      point: null as unknown as ReturnType<typeof createPointWiring>,
      map: { getCenter: () => ({ lat: 45.8, lng: 6.2 }), getZoom: () => 10, jumpTo() {} },
      camera: { zoneReady: Promise.resolve() }
    };
    const ctx = {
      store, startup, history, live,
      state: { pending: null, urlReady: true, outlook: null as PreviewContext['state']['outlook'] },
      aborted: () => false, mapFailed: () => false,
      build: () => store.view.forecast.value.build, forecast: () => store.view.forecast.value,
      intent: () => store.view.intent.value, selectedFrame: () => store.view.forecast.value.selectedFrame,
      forecastSession: { load: vi.fn(), commitFrame() {} }
    } as unknown as PreviewContext;
    Object.assign(ops, { syncChannels() {}, syncTimeZone() {}, updateTimeUi() {}, updateOverlay() {} }, createUrlWiring(ctx, ops));

    const body = { replaceChildren() {}, tabIndex: 0, focus() {} };
    const root = { ownerDocument: {}, querySelector: (selector: string) => selector === '#point-body' ? body : null, querySelectorAll: () => [] } as unknown as HTMLElement;
    const point = live.point = createPointWiring({
      root, map: {} as never, store, series, build: ctx.build, selectedFrame: ctx.selectedFrame,
      mapOffsetMinutes: () => 60, displayedFrame: ctx.selectedFrame, wind: () => null, ensureLive: () => true,
      timeline: () => null, selectFrameById: () => {}, setViewMode: () => {}, setHorizon: () => {},
      destroyed: () => false, selectModel: () => {},
      siteAt: at => ({ site: Math.abs(at.lat - LAUNCH.lat) < 1e-6 ? LAUNCH : null, saved: false }),
      siteChanged: () => ops.writeUrl('replace'),
      viewChanged: mode => ops.writeUrl(mode),
      pointMoved: () => {}
    });
    const commands = createCommands(ctx, ops);
    onTestFinished(() => point.feature.dispose());

    const pushed = (step: 'card' | 'expanded' | 'full') => {
      const view = history.readView();
      return view?.kind === 'point' && !!view.pushed?.[step];
    };

    renderPointWindgram.mockClear();
    // 1. Open (pushed) -> expand (pushed) -> ← calls history.back(); ✕ on expanded calls history.go(-2).
    await point.open({ lat: LAUNCH.lat, lon: LAUNCH.lon }, 'card');
    expect(pushed('card')).toBe(true);
    expect(pushed('expanded')).toBe(false);
    point.expand();
    expect(pushed('expanded')).toBe(true);

    commands.collapsePoint();
    expect(back).toHaveBeenCalledTimes(1);
    expect(go).not.toHaveBeenCalled();

    commands.closePoint();
    expect(go).toHaveBeenCalledWith(-2);

    // 2. Programmatic close() (e.g. Glide opening) never calls history.back() or history.go(), and clears both flags.
    back.mockClear(); go.mockClear();
    point.close();
    expect(back).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
    expect(pushed('card')).toBe(false);
    expect(pushed('expanded')).toBe(false);

    // 3. ✕ on an unexpanded pushed card calls history.back().
    stack.splice(1); index = 0;
    await point.open({ lat: LAUNCH.lat, lon: LAUNCH.lon }, 'card');
    expect(pushed('card')).toBe(true);
    commands.closePoint();
    expect(back).toHaveBeenCalledTimes(1);
    expect(go).not.toHaveBeenCalled();
    point.close();

    // 4. Deep-linked card (push: false) -> ✕ replaces, never calls history.back() or go().
    back.mockClear(); go.mockClear();
    stack.splice(1); index = 0;
    await point.open({ lat: LAUNCH.lat, lon: LAUNCH.lon }, 'card', undefined, { push: false });
    expect(pushed('card')).toBe(false);
    commands.closePoint();
    expect(back).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
    expect(store.view.point.value.open).toBe(false);

    // 5. Skipped push (controller restoring) -> ✕ replaces.
    back.mockClear(); go.mockClear();
    stack.splice(1); index = 0;
    const gen = history.beginRestore();
    await point.open({ lat: LAUNCH.lat, lon: LAUNCH.lon }, 'card');
    history.endRestore(gen);
    expect(pushed('card')).toBe(false);
    commands.closePoint();
    expect(back).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
    expect(store.view.point.value.open).toBe(false);

    // 6. Second point tapped over an open card -> ✕ replaces so it doesn't bring the first card back.
    back.mockClear(); go.mockClear();
    stack.splice(1); index = 0;
    await point.open({ lat: LAUNCH.lat, lon: LAUNCH.lon }, 'card');
    expect(pushed('card')).toBe(true);
    await point.open(OTHER, 'card');
    expect(pushed('card')).toBe(false);
    commands.closePoint();
    expect(back).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
    expect(store.view.point.value.open).toBe(false);

    // 7. Point opened and expanded in a GFS outlook view -> ← and ✕ both replace.
    back.mockClear(); go.mockClear();
    stack.splice(1); index = 0;
    ctx.state.outlook = { from: 'icon-eu', requestedTime: null, cancel() {} };
    await point.open({ lat: LAUNCH.lat, lon: LAUNCH.lon }, 'card');
    point.expand();
    expect(pushed('card')).toBe(false);
    expect(pushed('expanded')).toBe(false);
    commands.collapsePoint();
    expect(back).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
    expect(store.view.point.value.expanded).toBe(false);
    commands.closePoint();
    expect(back).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
    expect(store.view.point.value.open).toBe(false);
    ctx.state.outlook = null;

    // 8. Full-screen Windgram: card -> expand -> full -> ← calls go(-2), ✕ calls go(-3);
    //    toggling full OFF calls history.back() and restores the previous entry via applyHistory so ← calls back() and ✕ calls go(-2).
    back.mockClear(); go.mockClear();
    stack.splice(1); index = 0;
    await point.open({ lat: LAUNCH.lat, lon: LAUNCH.lon }, 'card');
    point.expand();
    commands.togglePointFull();
    expect(stack).toHaveLength(4);
    expect(pushed('full')).toBe(true);

    // Reload starts with a reserved card and the existing browser entry.
    const reload = createStartup(location.search, null, false);
    const restore = history.beginRestore();
    point.close();
    history.endRestore(restore);
    store.writer.point(reload.initial.point);
    ctx.state.pending = {
      site: reload.query.site!, arriving: false,
      view: { mode: 'expanded', chart: reload.query.view!, full: reload.query.full, span: reload.query.span! }
    };
    await ops.openPendingSite();
    expect(stack).toHaveLength(4);
    expect(store.view.point.value.full).toBe(true);
    expect(new URLSearchParams(location.search).get('full')).toBe('1');
    expect(pushed('full')).toBe(true);

    commands.collapsePoint();
    expect(go).toHaveBeenCalledWith(-2);
    expect(back).not.toHaveBeenCalled();

    go.mockClear();
    commands.closePoint();
    expect(go).toHaveBeenCalledWith(-3);
    expect(back).not.toHaveBeenCalled();

    // Toggling full OFF steps back through history instead of leaving a duplicate expanded entry.
    go.mockClear();
    commands.togglePointFull();
    expect(back).toHaveBeenCalledTimes(1);
    expect(go).not.toHaveBeenCalled();
    // Simulate popstate landing on stack[2] (expanded, full: false).
    index = 2;
    await ops.applyHistory();
    expect(store.view.point.value.full).toBe(false);
    expect(pushed('full')).toBe(false);

    back.mockClear(); go.mockClear();
    commands.collapsePoint();
    expect(back).toHaveBeenCalledTimes(1);
    expect(go).not.toHaveBeenCalled();

    back.mockClear();
    commands.closePoint();
    expect(go).toHaveBeenCalledWith(-2);
    expect(back).not.toHaveBeenCalled();
    point.close();

    // Escape and the grip must leave the same single card entry under the Windgram.
    for (const collapse of [commands.backPoint, commands.collapsePoint]) {
      stack.splice(1); index = 0;
      await point.open(LAUNCH, 'card');
      point.expand();
      back.mockClear();
      collapse();
      if (back.mock.calls.length) { index--; await ops.applyHistory(); }
      expect(store.view.point.value).toMatchObject({ open: true, expanded: false });
      back.mockClear();
      commands.closePoint();
      expect(back).toHaveBeenCalledOnce();
      index--;
      await ops.applyHistory();
      expect(store.view.point.value.open).toBe(false);
    }

    // Forward must restore the same Back steps, even when an entry gets replaced after restoration.
    for (const full of [false, true]) {
      stack.splice(1); index = 0;
      await point.open(LAUNCH, 'card');
      point.expand();
      if (full) commands.togglePointFull();
      // Exercise Forward after the lazy panel has mounted as well as during startup.
      await vi.waitFor(() => expect(renderPointWindgram).toHaveBeenCalled());
      const end = index;
      while (index > (full ? 0 : 1)) { index--; await ops.applyHistory(); }
      while (index < end) { index++; await ops.applyHistory(); }
      expect(store.view.point.value).toMatchObject({ open: true, expanded: true, full });
      ops.writeUrl('replace');
      if (full) {
        back.mockClear();
        commands.backPoint();
        expect(back).toHaveBeenCalledOnce();
        index--; await ops.applyHistory();
        expect(store.view.point.value).toMatchObject({ expanded: true, full: false });
      }
      back.mockClear();
      commands.backPoint();
      expect(back).toHaveBeenCalledOnce();
      index--; await ops.applyHistory();
      expect(store.view.point.value).toMatchObject({ open: true, expanded: false });
      back.mockClear();
      commands.closePoint();
      expect(back).toHaveBeenCalledOnce();
      index--; await ops.applyHistory();
      expect(store.view.point.value.open).toBe(false);
      expect(index).toBe(0);
    }

    // Failed pushes stay local. Neither a shared link nor a failed expansion owns a Back step.
    for (const link of [false, true]) {
      stack.splice(1); index = 0;
      back.mockClear(); go.mockClear();
      blockPush = true;
      await point.open(LAUNCH, 'card', undefined, { push: !link });
      point.expand();
      commands.togglePointFull();
      blockPush = false;
      commands.backPoint();
      commands.backPoint();
      commands.closePoint();
      expect(back).not.toHaveBeenCalled();
      expect(go).not.toHaveBeenCalled();
      expect(store.view.point.value.open).toBe(false);
      expect(stack).toHaveLength(1);
    }

    // 9. A card opened while a layer is closing owns no Back step, even after the browser pops the layer.
    stack.splice(1); index = 0;
    history.holdLayer();
    history.releaseLayer();
    back.mockClear(); go.mockClear();
    await point.open(LAUNCH, 'card');
    index = 0;
    history.popped(() => ops.writeUrl('replace'));
    commands.closePoint();
    expect(back).not.toHaveBeenCalled();
    expect(go).not.toHaveBeenCalled();
    expect(store.view.point.value.open).toBe(false);

    // 10. Browsers can reject history.go as well as pushState.
    back.mockImplementation(() => { throw new DOMException('limited', 'SecurityError'); });
    await point.open(LAUNCH, 'card');
    point.expand();
    commands.togglePointFull();
    expect(pushed('full')).toBe(true);
    commands.togglePointFull();
    expect(store.view.point.value.full).toBe(false);
    expect(pushed('full')).toBe(false);
    commands.collapsePoint();
    expect(store.view.point.value.expanded).toBe(false);
    commands.closePoint();
    expect(store.view.point.value.open).toBe(false);
    expect(back).toHaveBeenCalledTimes(3);
  });

  it('keeps day wind sticky across site taps and steps out of windOpen first on Escape/back()', async () => {
    const build = fixtureBuild();
    const OTHER = { lat: 45.85, lon: 6.29 };
    const stack: { search: string; state: unknown }[] = [
      { search: '?model=gfs&lat=45.8&lon=6.2&z=10', state: { avView: { kind: 'map' } } }
    ];
    let index = 0;
    const location = {
      get search() { return stack[index]!.search; },
      set search(value: string) { stack[index]!.search = value; }
    };
    const roseFocus = vi.fn();
    const roseBtn = { focus: roseFocus };
    const ribbonEl = { contains: () => true };
    const doc = {
      querySelectorAll: () => [],
      querySelector: (sel: string) => sel === '.point-rose-btn' ? roseBtn : null,
      activeElement: { closest: (sel: string) => sel === '#point-wind-ribbon' ? ribbonEl : null },
      body: null
    };
    vi.stubGlobal('window', { location, history: { get state() { return stack[index]!.state; }, get length() { return stack.length; }, back() {}, go() {} } });
    vi.stubGlobal('document', doc);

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

    const loader = (pinned: PinnedBuild): PointSeriesLoader => ({
      load: (_horizon, _signal, options) => {
        const payload = { layers: [], frames: pinned.manifest.frames.map(frame => ({ ...frame, layers: {} })) } as unknown as PointSeries;
        options?.onProgress?.(payload, payload.frames.length, false);
        return Promise.resolve(payload);
      },
      dispose() {}
    });
    const series = new PointSeriesController({ pointSeries: loader });
    const ops = {} as PreviewOps;
    const live = {
      point: null as unknown as ReturnType<typeof createPointWiring>,
      map: { getCenter: () => ({ lat: 45.8, lng: 6.2 }), getZoom: () => 10, jumpTo() {}, easeTo() {} },
      camera: { zoneReady: Promise.resolve() }
    };
    const ctx = {
      store, startup, history, live,
      state: { pending: null, urlReady: true, outlook: null },
      aborted: () => false, mapFailed: () => false,
      build: () => store.view.forecast.value.build, forecast: () => store.view.forecast.value,
      intent: () => store.view.intent.value, selectedFrame: () => store.view.forecast.value.selectedFrame,
      forecastSession: { load: vi.fn(), commitFrame() {} }
    } as unknown as PreviewContext;
    Object.assign(ops, { syncChannels() {}, syncTimeZone() {}, updateTimeUi() {}, updateOverlay() {} }, createUrlWiring(ctx, ops));

    const body = { replaceChildren() {}, tabIndex: 0, focus() {} };
    const root = {
      ownerDocument: doc,
      querySelector: (selector: string) => selector === '#point-body' ? body : selector === '.point-rose-btn' ? roseBtn : selector === '#point-wind-ribbon' ? ribbonEl : null,
      querySelectorAll: () => []
    } as unknown as HTMLElement;
    const point = live.point = createPointWiring({
      root, map: {} as never, store, series, build: ctx.build, selectedFrame: ctx.selectedFrame,
      mapOffsetMinutes: () => 60, displayedFrame: ctx.selectedFrame, wind: () => null, ensureLive: () => true,
      timeline: () => null, selectFrameById: () => {}, setViewMode: () => {}, setHorizon: () => {},
      destroyed: () => false, selectModel: () => {},
      siteAt: at => ({ site: Math.abs(at.lat - LAUNCH.lat) < 1e-6 ? LAUNCH : null, saved: false }),
      siteChanged: () => ops.writeUrl('replace'),
      viewChanged: mode => ops.writeUrl(mode),
      pointMoved: () => {}
    });
    onTestFinished(() => point.feature.dispose());
    const commands = createCommands(ctx, ops);

    await point.open({ lat: LAUNCH.lat, lon: LAUNCH.lon }, 'card');
    expect(store.view.point.value.series).not.toBeNull();
    expect(Boolean(store.view.point.value.windOpen)).toBe(false);

    commands.togglePointWind!();
    expect(store.view.point.value.windOpen).toBe(true);

    // Sticky across point-to-point comparison taps and openSite search selections
    await point.open(OTHER, 'card');
    expect(store.view.point.value.windOpen).toBe(true);

    commands.openSite({ ...LAUNCH, name: LAUNCH.name });
    await ops.openPendingSite();
    expect(store.view.point.value.open).toBe(true);
    expect(store.view.point.value.windOpen).toBe(true);
    expect(new URLSearchParams(location.search).get('ribbon')).toBe('1');

    // First Escape/back() closes day wind and restores focus to .point-rose-btn while keeping card open
    commands.backPoint();
    expect(store.view.point.value.windOpen).toBe(false);
    expect(store.view.point.value.open).toBe(true);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(roseFocus).toHaveBeenCalledOnce();

    // Expanding to full Windgram supersedes quick day wind so Escape collapses cleanly back to resting PointCard
    commands.togglePointWind!(true);
    expect(store.view.point.value.windOpen).toBe(true);
    point.expand('windgram');
    expect(store.view.point.value.expanded).toBe(true);
    expect(store.view.point.value.windOpen).toBe(false);
    commands.backPoint();
    expect(store.view.point.value.expanded).toBe(false);
    expect(store.view.point.value.windOpen).toBe(false);

    // Reopen and verify point.close() resets windOpen
    commands.togglePointWind!(true);
    expect(store.view.point.value.windOpen).toBe(true);
    point.close();
    expect(store.view.point.value.open).toBe(false);
    expect(store.view.point.value.windOpen).toBe(false);

    // Under AUTO_MODEL_ID, openSite stores windOpen in the pending view without stranding windOpen on closed point
    await point.open({ lat: LAUNCH.lat, lon: LAUNCH.lon }, 'card');
    commands.togglePointWind!(true);
    store.writer.intent({ model: 'auto' });
    commands.openSite({ ...OTHER, name: 'Other' });
    expect(store.view.point.value.open).toBe(false);
    expect(store.view.point.value.windOpen).toBe(false);
    await ops.openPendingSite();
    expect(store.view.point.value.open).toBe(true);
    expect(store.view.point.value.windOpen).toBe(true);

    // Direct Windgram ('windgram' mode, F key) closes immediately on back() even if windOpen was true
    await point.open(OTHER, 'windgram');
    expect(store.view.point.value.expanded).toBe(true);
    commands.backPoint();
    expect(store.view.point.value.open).toBe(false);
    expect(store.view.point.value.windOpen).toBe(false);
  });

  it('fetches point data at frame 0 during an active spotCamera transition and defers easePointIntoClearView until spotCamera moveend', async () => {
    easePointIntoClearView.mockClear();
    const build = fixtureBuild();
    vi.stubGlobal('window', { location: { search: '?model=gfs&lat=46&lon=7&z=10' }, history: { state: null, length: 1 } });
    vi.stubGlobal('document', { querySelectorAll: () => [], querySelector: () => null, activeElement: null, body: null });

    const startup = createStartup('?model=gfs&lat=46&lon=7&z=10', null, false);
    const store = createPreviewStore(startup.initial);
    store.writer.forecast({ build, selectedFrame: build.manifest.frames[0]!.id, mapReady: true });

    let loadCalls = 0;
    const loader = (pinned: PinnedBuild): PointSeriesLoader => ({
      load: (_horizon, _signal, options) => {
        loadCalls++;
        const payload = { layers: [], frames: pinned.manifest.frames.map(frame => ({ ...frame, layers: {} })) } as unknown as PointSeries;
        options?.onProgress?.(payload, payload.frames.length, false);
        return Promise.resolve(payload);
      },
      dispose() {}
    });
    const series = new PointSeriesController({ pointSeries: loader });

    let center = { lat: 46, lng: 7 }, zoom = 10;
    const listeners = new Map<string, Set<(event?: unknown) => void>>();
    const emit = (type: string, event?: unknown) => { for (const cb of [...(listeners.get(type) ?? [])]) cb(event); };
    const map = {
      getCenter: () => center,
      getZoom: () => zoom,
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

    const body = { replaceChildren() {}, tabIndex: 0, focus() {} };
    const root = { ownerDocument: {}, querySelector: (selector: string) => selector === '#point-body' ? body : null, querySelectorAll: () => [] } as unknown as HTMLElement;
    const point = createPointWiring({
      root, map: map as never, store, series,
      build: () => store.view.forecast.value.build,
      selectedFrame: () => store.view.forecast.value.selectedFrame,
      mapOffsetMinutes: () => 60,
      displayedFrame: () => store.view.forecast.value.selectedFrame,
      wind: () => null, ensureLive: () => true,
      timeline: () => null, selectFrameById: () => {}, setViewMode: () => {}, setHorizon: () => {},
      destroyed: () => false, selectModel: () => {},
      siteAt: () => ({ site: LAUNCH, saved: false }),
      siteChanged: () => {}, viewChanged: () => false, pointMoved: () => {}
    });
    onTestFinished(() => point.feature.dispose());

    moveToSpot(map, { lat: LAUNCH.lat, lon: LAUNCH.lon, zoom: 11 });
    await point.open({ lat: LAUNCH.lat, lon: LAUNCH.lon }, 'card');

    // Point series fetched immediately at frame 0, while easePointIntoClearView waits for spotCamera moveend.
    expect(loadCalls).toBe(1);
    expect(easePointIntoClearView).not.toHaveBeenCalled();

    center = { lat: LAUNCH.lat, lng: LAUNCH.lon }; zoom = 11;
    emit('moveend', { spotCamera: true });
    expect(easePointIntoClearView).toHaveBeenCalledTimes(1);
    expect(easePointIntoClearView).toHaveBeenCalledWith(map, root, { lat: LAUNCH.lat, lon: LAUNCH.lon });

    // Mid-flight moveend({ spotCamera: true }) cancels the deferred ease so pointCamera does not fight the user.
    easePointIntoClearView.mockClear();
    center = { lat: 46, lng: 7 }; zoom = 10;
    moveToSpot(map, { lat: 45.85, lon: 6.29, zoom: 11 });
    await point.open({ lat: 45.85, lon: 6.29 }, 'card');
    expect(easePointIntoClearView).not.toHaveBeenCalled();
    center = { lat: 45.92, lng: 6.65 }; zoom = 10.5;
    emit('moveend', { spotCamera: true });
    expect(easePointIntoClearView).not.toHaveBeenCalled();
  });

  it('uses map DEM elevation on uncatalogued points without siteTerrain and keeps model fallback when DEM is unloaded', async () => {
    const build = fixtureBuild();
    const frameId = build.manifest.frames[0]!.id;
    const startup = createStartup('', null);
    const store = createPreviewStore(startup.initial);
    store.writer.forecast({ build, selectedFrame: frameId });
    let deferLoad: (() => void) | null = null;
    const loader = (pinned: PinnedBuild): PointSeriesLoader => ({
      load: (_horizon, _signal, options) => {
        const payload = {
          layers: ['usable-lift-msl', 'usable-lift-agl'],
          frames: pinned.manifest.frames.map(frame => ({
            ...frame,
            layers: {
              'usable-lift-msl': { value: 2200, status: 'valid', support: 0, interpolated: false, surfaceId: 'wrf' },
              'usable-lift-agl': { value: 987, status: 'valid', support: 0, interpolated: false, surfaceId: 'wrf' }
            },
            profile: { modelTerrainM: 1213, surfacePressureHpa: 875, status: 'valid', levels: [] }
          }))
        } as unknown as PointSeries;
        if (deferLoad !== null) return new Promise<PointSeries>(resolve => { deferLoad = () => { options?.onProgress?.(payload, payload.frames.length, false); resolve(payload); }; });
        options?.onProgress?.(payload, payload.frames.length, false);
        return Promise.resolve(payload);
      },
      dispose() {}
    });
    const series = new PointSeriesController({ pointSeries: loader });
    let hasDemSource = true;
    groundAlongMock.mockResolvedValue([1508]);
    const map = { getSource: (id: string) => (hasDemSource && id === 'terrain-dem' ? {} : undefined) } as never;
    const root = { ownerDocument: { activeElement: null }, querySelector: () => null, querySelectorAll: () => [] } as unknown as HTMLElement;
    const point = createPointWiring({
      root, map, store, series, build: () => store.view.forecast.value.build, selectedFrame: () => frameId,
      mapOffsetMinutes: () => 0, displayedFrame: () => frameId, wind: () => null, ensureLive: () => true,
      timeline: () => null, selectFrameById: () => {}, setViewMode: () => {}, setHorizon: () => {},
      destroyed: () => false, selectModel: () => {},
      siteAt: () => ({ site: null, saved: false }),
      siteChanged: () => {}, pointMoved: () => {}
    });
    onTestFinished(() => point.feature.dispose());

    await point.open({ lat: -45.008, lon: 168.614 }, 'card');
    await vi.waitFor(() => expect(store.view.point.value.elevationM).toBe(1508));
    expect(store.view.point.value.elevationModel).toBe(false);
    expect(store.view.point.value.detailLocation).toContain('1,508 m MSL');
    expect(store.view.point.value.detailLocation).not.toContain('model ');
    expect(store.view.point.value.card?.liftMslM).toBe(2200);
    expect(store.view.point.value.card?.liftAglM).toBe(987);

    // Without map DEM source loaded, Step 1 model-ground fallback applies.
    hasDemSource = false;
    await point.open({ lat: -45.009, lon: 168.615 }, 'card');
    expect(store.view.point.value.elevationM).toBe(1213);
    expect(store.view.point.value.elevationModel).toBe(true);
    expect(store.view.point.value.detailLocation).toContain('model 1,213 m MSL');

    // Hopping to a new coordinate clears stale `elevationM` and `elevationModel` as soon as the new point identity commits (`opened`), before its series loads.
    deferLoad = () => {};
    let elevWhileLoading: number | null | undefined = 999;
    let modelWhileLoading: boolean | undefined = true;
    const pendingOpen = point.open({ lat: -45.025, lon: 168.64 }, 'card', () => {
      elevWhileLoading = store.view.point.value.elevationM;
      modelWhileLoading = store.view.point.value.elevationModel;
    });
    await vi.waitFor(() => expect(elevWhileLoading).toBeNull());
    expect(modelWhileLoading).toBe(false);
    deferLoad();
    await pendingOpen;
  });

  it('shows the unknown airspace box when airspace-query import fails and recovers on syncAirspace()', async () => {
    vi.resetModules();
    let importFails = true;
    const airspaceAt = vi.fn(async () => []);
    const nearbyAirspaceDistanceM = vi.fn(async () => null);
    vi.doMock('../features/airspace/airspace-release', () => ({ AIRSPACE_TAG: 'test-tag', AIRSPACE_MIN_ZOOM: 7 }));
    vi.doMock('../features/airspace/airspace-query', async () => {
      if (importFails) throw new Error('offline');
      const { limitsFlight, UNKNOWN_AIRSPACE } = await import('@av/windgram/airspace');
      return { airspaceAt, nearbyAirspaceDistanceM, limitsFlight, UNKNOWN_AIRSPACE };
    });
    try {
      const [{ createPointWiring: createWiring }, { createPreviewStore: createStore }, { createStartup: startupFactory }] = await Promise.all([
        import('./point-wiring'),
        import('../stores/app-store'),
        import('./startup')
      ]);
      const build = fixtureBuild();
      const frameId = build.manifest.frames[0]!.id;
      const store = createStore(startupFactory('', null).initial);
      store.writer.forecast({ build, selectedFrame: frameId });
      store.writer.intent({ airspaceVisible: true });
      const loader = (pinned: PinnedBuild): PointSeriesLoader => ({
        load: (_horizon, _signal, options) => {
          const payload = { layers: [], frames: pinned.manifest.frames.map(frame => ({ ...frame, layers: {} })) } as unknown as PointSeries;
          options?.onProgress?.(payload, payload.frames.length, false);
          return Promise.resolve(payload);
        },
        dispose() {}
      });
      const series = new PointSeriesController({ pointSeries: loader });
      const root = { ownerDocument: { activeElement: null }, querySelector: () => null, querySelectorAll: () => [] } as unknown as HTMLElement;
      const point = createWiring({
        root, map: {} as never, store, series, build: () => store.view.forecast.value.build, selectedFrame: () => frameId,
        mapOffsetMinutes: () => 0, displayedFrame: () => frameId, wind: () => null, ensureLive: () => true,
        timeline: () => null, selectFrameById: () => {}, setViewMode: () => {}, setHorizon: () => {},
        destroyed: () => false, selectModel: () => {},
        siteAt: () => ({ site: null, saved: false }),
        siteChanged: () => {}, pointMoved: () => {}
      });
      onTestFinished(() => point.feature.dispose());

      await point.open({ lat: 45.8, lon: 6.2 }, 'card');
      await vi.waitFor(() => expect(store.view.point.value.airspace?.unknown).toBe(true));
      expect(store.view.point.value.airspaceNearby).toBe(false);

      importFails = false;
      point.syncAirspace();
      await vi.waitFor(() => expect(store.view.point.value.airspace).toBeNull());
      expect(airspaceAt).toHaveBeenCalledOnce();
      expect(nearbyAirspaceDistanceM).toHaveBeenCalledOnce();
    } finally {
      vi.doUnmock('../features/airspace/airspace-release');
      vi.doUnmock('../features/airspace/airspace-query');
    }
  });

  it('marks airspaceNearby unknown when a neighbouring tile fails and updates to true once it loads', async () => {
    vi.resetModules();
    let resolveNearby: ((value: number | null | undefined) => void) | null = null;
    const airspaceAt = vi.fn(async () => []);
    const nearbyAirspaceDistanceM = vi.fn<() => Promise<number | null | undefined>>(() => new Promise(resolve => { resolveNearby = resolve; }));
    vi.doMock('../features/airspace/airspace-release', () => ({ AIRSPACE_TAG: 'test-tag', AIRSPACE_MIN_ZOOM: 7 }));
    vi.doMock('../features/airspace/airspace-query', async () => {
      const { limitsFlight, UNKNOWN_AIRSPACE } = await import('@av/windgram/airspace');
      return { airspaceAt, nearbyAirspaceDistanceM, limitsFlight, UNKNOWN_AIRSPACE };
    });
    try {
      const [{ createPointWiring: createWiring }, { createPreviewStore: createStore }, { createStartup: startupFactory }] = await Promise.all([
        import('./point-wiring'),
        import('../stores/app-store'),
        import('./startup')
      ]);
      const build = fixtureBuild();
      const frameId = build.manifest.frames[0]!.id;
      const store = createStore(startupFactory('', null).initial);
      store.writer.forecast({ build, selectedFrame: frameId });
      store.writer.intent({ airspaceVisible: true });
      const loader = (pinned: PinnedBuild): PointSeriesLoader => ({
        load: (_horizon, _signal, options) => {
          const payload = { layers: [], frames: pinned.manifest.frames.map(frame => ({ ...frame, layers: {} })) } as unknown as PointSeries;
          options?.onProgress?.(payload, payload.frames.length, false);
          return Promise.resolve(payload);
        },
        dispose() {}
      });
      const series = new PointSeriesController({ pointSeries: loader });
      const root = { ownerDocument: { activeElement: null }, querySelector: () => null, querySelectorAll: () => [] } as unknown as HTMLElement;
      const point = createWiring({
        root, map: {} as never, store, series, build: () => store.view.forecast.value.build, selectedFrame: () => frameId,
        mapOffsetMinutes: () => 0, displayedFrame: () => frameId, wind: () => null, ensureLive: () => true,
        timeline: () => null, selectFrameById: () => {}, setViewMode: () => {}, setHorizon: () => {},
        destroyed: () => false, selectModel: () => {},
        siteAt: () => ({ site: null, saved: false }),
        siteChanged: () => {}, pointMoved: () => {}
      });
      onTestFinished(() => point.feature.dispose());

      await point.open({ lat: 45.8, lon: 6.2 }, 'card');
      await vi.waitFor(() => expect(resolveNearby).not.toBeNull());
      // Guardrail: do not show `?` while the first read is still running.
      expect(store.view.point.value.airspace).toBeNull();
      expect(store.view.point.value.airspaceNearby).toBeFalsy();

      resolveNearby!(undefined);
      await vi.waitFor(() => expect(store.view.point.value.airspaceNearby).toBe('unknown'));
      expect(store.view.point.value.airspace).toBeNull();

      // Neighbouring tile loads on retry (`syncAirspace()`): badge transitions to `true`.
      nearbyAirspaceDistanceM.mockResolvedValueOnce(2_500);
      point.syncAirspace();
      await vi.waitFor(() => expect(store.view.point.value.airspaceNearby).toBe(true));

      // Once known, subsequent syncAirspace() calls do not re-read tiles.
      point.syncAirspace();
      expect(airspaceAt).toHaveBeenCalledTimes(2);
      expect(nearbyAirspaceDistanceM).toHaveBeenCalledTimes(2);

      // Close -> reopen of the same point when nearby airspace is unknown re-reads and recovers on retry.
      point.close();
      expect(store.view.point.value.airspaceNearby).toBe(false);
      nearbyAirspaceDistanceM.mockResolvedValueOnce(undefined);
      await point.open({ lat: 45.8, lon: 6.2 }, 'card');
      await vi.waitFor(() => expect(store.view.point.value.airspaceNearby).toBe('unknown'));

      // Switching A -> B (while B is in flight) -> A clears A's stale cache so reopening A re-reads and preserves unknown.
      let resolveB: ((value: number | null | undefined) => void) | null = null;
      nearbyAirspaceDistanceM.mockImplementationOnce(() => new Promise(resolve => { resolveB = resolve; }));
      await point.open({ lat: 45.9, lon: 6.3 }, 'card');
      await vi.waitFor(() => expect(resolveB).not.toBeNull());
      expect(store.view.point.value.airspaceNearby).toBe(false);

      nearbyAirspaceDistanceM.mockResolvedValueOnce(undefined);
      await point.open({ lat: 45.8, lon: 6.2 }, 'card');
      // B's stale completion is ignored after switching back to A.
      resolveB!(null);
      await vi.waitFor(() => expect(store.view.point.value.airspaceNearby).toBe('unknown'));

      // Retrying after A->B->A recovers once the neighbouring tile loads.
      nearbyAirspaceDistanceM.mockResolvedValueOnce(2_500);
      point.syncAirspace();
      await vi.waitFor(() => expect(store.view.point.value.airspaceNearby).toBe(true));
    } finally {
      vi.doUnmock('../features/airspace/airspace-release');
      vi.doUnmock('../features/airspace/airspace-query');
    }
  });

  it('shows the retry hint when the lazy point chunk fails to load', async () => {
    const build = fixtureBuild();
    const frameId = build.manifest.frames[0]!.id;
    const store = createPreviewStore(createStartup('', null).initial);
    store.writer.forecast({ build, selectedFrame: frameId });
    const series = new PointSeriesController({ pointSeries: () => ({ load: () => Promise.resolve({ layers: [], frames: [] } as unknown as PointSeries), dispose() {} }) });
    const hint = vi.fn();
    const root = { ownerDocument: { activeElement: null }, querySelector: () => null, querySelectorAll: () => [] } as unknown as HTMLElement;
    const point = createPointWiring({
      root, map: {} as never, store, series, build: () => store.view.forecast.value.build, selectedFrame: () => frameId,
      mapOffsetMinutes: () => 0, displayedFrame: () => frameId, wind: () => null, ensureLive: () => true,
      timeline: () => null, selectFrameById: () => {}, setViewMode: () => {}, setHorizon: () => {},
      destroyed: () => false, selectModel: () => {},
      siteAt: () => ({ site: null, saved: false }),
      siteChanged: () => {}, pointMoved: () => {}, hint
    });
    onTestFinished(() => point.feature.dispose());

    lazyState.failOnce = true;
    await point.open({ lat: LAUNCH.lat, lon: LAUNCH.lon }, 'card');

    expect(hint).toHaveBeenCalledExactlyOnceWith("Couldn't load: try again");
    expect(store.view.point.value.open).toBe(false);
  });

  it('leaves focus on body during loading() when no point is open, and moves focus to the map when closing an open card', async () => {
    const build = fixtureBuild();
    const frameId = build.manifest.frames[0]!.id;
    const store = createPreviewStore(createStartup('', null).initial);
    store.writer.forecast({ build, selectedFrame: frameId });
    const loader = (pinned: PinnedBuild): PointSeriesLoader => ({
      load: (_horizon, _signal, options) => {
        const payload = { layers: [], frames: pinned.manifest.frames.map(frame => ({ ...frame, layers: {} })) } as unknown as PointSeries;
        options?.onProgress?.(payload, payload.frames.length, false);
        return Promise.resolve(payload);
      },
      dispose() {}
    });
    const series = new PointSeriesController({ pointSeries: loader });

    const docBody = { tagName: 'BODY' };
    const doc = {
      body: docBody,
      activeElement: docBody as unknown,
      querySelector: (selector: string) => selector === '#map .maplibregl-canvas' ? canvas : null,
      querySelectorAll: () => []
    };
    const canvas = {
      focus: vi.fn(() => { doc.activeElement = canvas; })
    };
    vi.stubGlobal('document', doc);
    onTestFinished(() => { vi.unstubAllGlobals(); });

    const root = { ownerDocument: doc, querySelector: () => null, querySelectorAll: () => [] } as unknown as HTMLElement;
    const point = createPointWiring({
      root, map: {} as never, store, series, build: () => store.view.forecast.value.build, selectedFrame: () => frameId,
      mapOffsetMinutes: () => 0, displayedFrame: () => frameId, wind: () => null, ensureLive: () => true,
      timeline: () => null, selectFrameById: () => {}, setViewMode: () => {}, setHorizon: () => {},
      destroyed: () => false, selectModel: () => {},
      siteAt: () => ({ site: null, saved: false }),
      siteChanged: () => {}, pointMoved: () => {}
    });
    onTestFinished(() => point.feature.dispose());

    point.loading('gfs');
    expect(doc.activeElement).toBe(docBody);
    expect(canvas.focus).not.toHaveBeenCalled();

    await point.open(LAUNCH, 'card');
    expect(point.isOpen()).toBe(true);
    point.close();
    expect(canvas.focus).toHaveBeenCalledExactlyOnceWith({ preventScroll: true });
    expect(doc.activeElement).toBe(canvas);
  });
});
