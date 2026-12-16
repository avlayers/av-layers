import { afterEach, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';
import { PointSeriesController, type PinnedBuild, type PointSeries, type PointSeriesLoader } from '@av/client';
import { fixtureBuild } from '../../../../tests/forecast-fixture';

vi.mock('@av/windgram', () => ({
  renderPointWindgram: () => () => {},
  disposePointWindgram: () => {}
}));
vi.mock('../features/lazy', async () => ({ createPointSession: (await import('../features/point/point-session')).createPointSession }));
vi.mock('../features/point/point-marker', () => ({ createPointMarker: () => ({ show() {}, sync() {}, clear() {} }) }));
vi.mock('../features/point/point-anchor', () => ({ createPointAnchor: () => ({ show() {}, sync() {}, clear() {} }) }));
vi.mock('../features/point/point-camera', () => ({ easePointIntoClearView: () => false }));

import { createHistoryController } from '../features/navigation/history-controller';
import { createPreviewStore } from '../stores/app-store';
import type { PreviewContext } from './context';
import type { PreviewOps } from './display-ops';
import { createPointWiring } from './point-wiring';
import { createStartup } from './startup';
import { createUrlWiring } from './url-wiring';

const LAUNCH = { name: 'Col de la Forclaz', lat: 45.8065, lon: 6.2456 };

describe('point wiring history', () => {
  beforeAll(async () => { await import('@av/windgram'); await import('../features/lazy'); });
  afterEach(() => vi.unstubAllGlobals());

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
      load: () => Promise.resolve({ layers: [], frames: pinned.manifest.frames.map(frame => ({ ...frame, layers: {} })) } as unknown as PointSeries),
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
      state: { pendingSite: null, pendingPointView: null, arriving: false, urlReady: true, outlook: null },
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
    await point.open({ lat: LAUNCH.lat, lon: LAUNCH.lon }, 'card');
    expect(stack).toHaveLength(2);
    expect(stack[0]!.state).toEqual({ avView: { kind: 'map' } });
    expect(new URLSearchParams(stack[0]!.search).has('site')).toBe(false);
    expect(stack[1]!.state).toEqual({ avView: { kind: 'point', at: { lat: LAUNCH.lat, lon: LAUNCH.lon }, mode: 'card' } });
    expect(new URLSearchParams(stack[1]!.search).get('site')).toBe('45.80650,6.24560');
  });
});
