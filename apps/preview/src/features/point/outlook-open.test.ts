import { beforeAll, describe, expect, it, vi } from 'vitest';
import { PointSeriesController, type GeoPoint, type PointHorizon, type PointSeries, type PointSeriesLoader } from '@av/client';
import { outlookPointBuild } from '../../../../../tests/client-point-fixture';

const windgram = vi.hoisted(() => ({ frames: [] as Array<string | null>, previous: [] as unknown[] }));
vi.mock('@av/windgram', () => ({
  renderPointWindgram: (_host: unknown, _payload: unknown, _build: unknown, options: { frameId: string | null; previous?: unknown }) => {
    windgram.frames.push(options.frameId);
    windgram.previous.push(options.previous);
    return (frame: string | null) => { windgram.frames.push(frame); };
  },
  disposePointWindgram: () => {}
}));
vi.mock('../lazy', async () => ({ createPointSession: (await import('./point-session')).createPointSession }));
vi.mock('./point-marker', () => ({ createPointMarker: () => ({ show() {}, sync() {}, clear() {} }) }));
vi.mock('./point-anchor', () => ({ createPointAnchor: () => ({ show() {}, sync() {}, clear() {} }) }));
vi.mock('./point-camera', () => ({ easePointIntoClearView: () => false }));

import { createPointWiring } from '../../app/point-wiring';
import { createPreviewStore, emptyOverlay } from '../../stores/app-store';
import type { PreviewContext } from '../../app/context';
import type { PreviewCommands } from '../../app/preview-commands';
import { openDay } from './outlook-open';
import type { PointSessionOptions } from './point-session';

const build = outlookPointBuild(), frames = build.manifest.frames;
/**
 * The map's hour: the first map frame. Tuesday 3 Nov is an outlook day; at the centre (America/Chicago, the zone its
 * Windgram draws days in) its frame nearest 13:00 is 12:00 CST.
 */
const MAP_FRAME = frames[0]!.id, SATURDAY = '2026-11-03', TARGET = frames.find(frame => frame.validTime === '2026-11-03T18:00:00.000Z')!.id;
const MONDAY = '2026-11-02', MONDAY_FRAME = frames.find(frame => frame.validTime === '2026-11-02T18:00:00.000Z')!.id;
const CENTRE = { lat: 40, lng: -100 };

function setup(places: { saved?: GeoPoint; launch?: GeoPoint; recent?: GeoPoint; zoom?: number } = {}, previous?: PointSessionOptions['previous']) {
  const store = createPreviewStore({
    intent: { model: 'gfs', reference: 'agl', customLayer: null, opacityChoices: {}, units: 'metric', windStyle: 'trails', windVisible: false, windPaused: false, windHeight: 'surface', fixedWindHeight: 0, pointHorizon: 'day', requestedTime: null },
    forecast: { build, selectedFrame: MAP_FRAME, pendingModel: null, resolving: false, expired: false, mapReady: true, mapFailed: false, layers: [], timeZone: 'UTC', mapCenter: null },
    overlay: emptyOverlay,
    wind: { status: 'unavailable', overview: false, displayed: false, supported: false },
    point: { open: false, location: '', busy: false, status: '', wind: '' },
    location: { message: '', detail: '', busy: false },
    notices: { error: '', horizon: '', hint: '', freshness: '', runAge: '', newRun: '', newRunState: 'offered', skyStatus: {}, cloudNote: '', scaleWidth: 1, scaleText: '', airspaceFar: false, basemapDown: false }
  });
  // Each load waits for `settle`, so the tap's steps run against a deferred open.
  const loads: Array<{ horizon: PointHorizon; frameId: string | null; settle(): void }> = [];
  const loader = (): PointSeriesLoader => ({
    load: (horizon, _signal, options) => new Promise<PointSeries>(resolve => {
      loads.push({ horizon, frameId: options?.frameId ?? null, settle: () => {
        const payload = { layers: [], frames: frames.map(frame => ({ ...frame, layers: {} })) } as unknown as PointSeries;
        options?.onProgress?.(payload, frames.length, false);
        resolve(payload);
      } });
    }),
    dispose() {}
  });
  const series = new PointSeriesController({ pointSeries: loader });
  const pointMoved = vi.fn(() => { opened.push(store.view.point.value.open); }), opened: boolean[] = [];
  const body = { replaceChildren() {}, tabIndex: 0, focus() {} };
  const root = { ownerDocument: {}, querySelector: (selector: string) => selector === '#point-body' ? body : null, querySelectorAll: () => [] } as unknown as HTMLElement;
  const wiring = createPointWiring({
    root, map: {} as never, store, series, build: () => build, selectedFrame: () => MAP_FRAME, mapOffsetMinutes: () => 0, displayedFrame: () => MAP_FRAME,
    wind: () => null, ensureLive: () => true, timeline: () => null, selectFrameById: vi.fn(), setViewMode: () => {},
    setHorizon: async horizon => { store.writer.intent({ pointHorizon: horizon }); await wiring.feature.loadRange(); },
    destroyed: () => false, selectModel: () => {}, siteAt: () => ({ site: null, saved: false }), siteChanged: () => {}, pointMoved, previous
  });
  const near = (at: GeoPoint | undefined) => (point: GeoPoint, radius: number) => at && Math.hypot(at.lat - point.lat, at.lon - point.lon) * 111_000 <= radius ? { name: 'x', ...at } : null;
  const ctx = {
    live: { point: wiring, map: { getCenter: () => CENTRE, getZoom: () => places.zoom ?? 10 }, sites: { nearestSaved: near(places.saved), nearest: near(places.launch ?? places.saved) } },
    build: () => build, startup: { preferences: { recentSites: () => places.recent ? [{ name: 'r', ...places.recent }] : [] } }
  } as unknown as PreviewContext;
  const hint = vi.fn();
  const commands = { openWindgramAt: (at: GeoPoint, opened?: () => void) => wiring.open(at, 'windgram', opened), hint } as unknown as PreviewCommands;
  /** Settles every load asked for so far, and those they start, until none is pending. */
  const settleAll = async () => { for (let i = 0; i < 20; i++) { await new Promise(resolve => setTimeout(resolve, 0)); const pending = loads.splice(0); if (!pending.length) return; pending.forEach(load => load.settle()); } };
  return { store, series, wiring, ctx, commands, hint, loads, settleAll, pointMoved, opened };
}

describe('openDay from an outlook chip', () => {
  // The lazy chunks resolve before the first tap, as they do once the app has idled.
  beforeAll(async () => { await import('@av/windgram'); await import('../lazy'); });

  it.each([
    ['a recent site nearer than a saved place, within 15 km', { recent: { lat: 40.05, lon: -100 }, saved: { lat: 40.1, lon: -100 } }, { lat: 40.05, lon: -100 }],
    ['a saved place nearer than a recent site', { recent: { lat: 40.1, lon: -100 }, saved: { lat: 40.01, lon: -100 } }, { lat: 40.01, lon: -100 }],
    ['a recent site before a nearer launch', { recent: { lat: 40.1, lon: -100 }, launch: { lat: 40.01, lon: -100 } }, { lat: 40.1, lon: -100 }],
    ['a saved place within 15 km', { saved: { lat: 40.05, lon: -100 } }, { lat: 40.05, lon: -100 }],
    ['a launch within 15 km', { launch: { lat: 39.95, lon: -100.05 } }, { lat: 39.95, lon: -100.05 }],
    ['the map centre', { saved: { lat: 41, lon: -100 } }, { lat: 40, lon: -100 }],
    ['the map centre past a recent site 500 km away', { recent: { lat: 44.5, lon: -100 } }, { lat: 40, lon: -100 }]
  ])('opens a direct Windgram at %s on the day, after the deferred open settles', async (_name, places, at) => {
    const t = setup(places);
    const opening = openDay(t.ctx, t.commands, SATURDAY);
    await t.settleAll();
    await opening;
    expect(t.wiring.at()!.lat).toBeCloseTo(at.lat, 9);
    expect(t.wiring.at()!.lon).toBeCloseTo(at.lon, 9);
    expect(t.series.frameId).toBe(TARGET);
    expect(t.store.view.intent.value.pointHorizon).toBe('forecast');
    expect(windgram.frames.at(-1)).toBe(TARGET);
    expect(t.store.view.point.value.expanded).toBe(true);
    // The map clock follows the point once the store shows it open.
    expect(t.pointMoved.mock.calls).toEqual([[t.wiring.at()]]);
    // Direct: Back closes the point, and the clock goes back to the map.
    t.wiring.back();
    expect(t.store.view.point.value.open).toBe(false);
    expect(t.pointMoved.mock.lastCall).toEqual([null]);
    expect(t.opened).toEqual([true, false]);
  });

  it('opens a marked chip where the rail read its change, past a place near the centre, and draws that change', async () => {
    // The rail read its mark off the centre (a phone's sheet moves the visible centre); a saved place lies near the centre.
    const sampled = { lat: 39.8, lon: -100 }, stars = { now: build, build, stars: new Map() };
    const source = { at: (_build: unknown, at: GeoPoint) => at.lat === sampled.lat && at.lon === sampled.lon ? stars : null, subscribe: () => () => {} } as never;
    const t = setup({ saved: { lat: 40.05, lon: -100 }, zoom: 6 }, () => Promise.resolve(source));
    windgram.previous.length = 0;
    const opening = openDay(t.ctx, t.commands, SATURDAY, sampled);
    await t.settleAll();
    await opening;
    expect(t.wiring.at()).toEqual(sampled);
    expect(t.series.frameId).toBe(TARGET);
    await vi.waitFor(() => expect(windgram.previous.at(-1)).toBe(stars), { interval: 1 });
    t.wiring.back();
  });

  it('asks for a place instead of opening the centre when zoomed out with none near it', async () => {
    const t = setup({ saved: { lat: 41, lon: -100 }, zoom: 6 });
    await openDay(t.ctx, t.commands, SATURDAY);
    expect(t.hint).toHaveBeenCalledWith('Pick a place first, then Tue 3');
    expect(t.wiring.at()).toBeNull();
    expect(t.loads).toHaveLength(0);
  });

  it('expands an open card before it moves to the day, so the card never shows an outlook hour, and returns it to the map hour', async () => {
    const t = setup();
    const opening = t.wiring.open({ lat: 40, lon: -100 }, 'card');
    await t.settleAll();
    await opening;
    expect(t.series.frameId).toBe(MAP_FRAME);
    const shown: Array<{ validMs: number | null | undefined; expanded: boolean | undefined }> = [];
    const stop = t.store.view.point.subscribe(({ validMs, expanded }) => shown.push({ validMs, expanded }));
    const tapped = openDay(t.ctx, t.commands, SATURDAY);
    // While the 'forecast' load is pending, the Windgram already covers the card.
    expect(t.loads.length).toBeGreaterThan(0);
    expect(t.store.view.point.value.expanded).toBe(true);
    await t.settleAll();
    await tapped;
    stop();
    const outlookMs = Date.parse('2026-11-03T18:00:00.000Z');
    expect(shown.some(state => state.validMs === outlookMs)).toBe(true);
    expect(shown.filter(state => state.validMs === outlookMs).every(state => state.expanded)).toBe(true);
    expect(t.series.frameId).toBe(TARGET);
    t.wiring.back();
    expect(t.store.view.point.value.expanded).toBe(false);
    expect(t.store.view.point.value.open).toBe(true);
    expect(t.series.frameId).toBe(MAP_FRAME);
  });

  it('moves an expanded Windgram to the day', async () => {
    const t = setup();
    t.store.writer.intent({ pointHorizon: 'forecast' });
    const opening = t.wiring.open({ lat: 40, lon: -100 }, 'expanded');
    await t.settleAll();
    await opening;
    await openDay(t.ctx, t.commands, SATURDAY);
    expect(t.series.frameId).toBe(TARGET);
    expect(windgram.frames.at(-1)).toBe(TARGET);
    expect(t.loads).toHaveLength(0);
  });

  it('lets the last of two quick taps win', async () => {
    const t = setup();
    // The 3-day view's horizon: the first tap's open waits on the whole series.
    t.store.writer.intent({ pointHorizon: 'forecast' });
    const first = openDay(t.ctx, t.commands, SATURDAY);
    // The first tap's point is open and its load pending when the second tap lands.
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(t.wiring.at()).not.toBeNull();
    const second = openDay(t.ctx, t.commands, MONDAY);
    await t.settleAll();
    await Promise.all([first, second]);
    expect(t.series.frameId).toBe(MONDAY_FRAME);
    expect(windgram.frames.at(-1)).toBe(MONDAY_FRAME);
  });

  it('leaves a point opened during the load alone', async () => {
    const t = setup();
    const opening = openDay(t.ctx, t.commands, SATURDAY);
    await new Promise(resolve => setTimeout(resolve, 0));
    const other = t.wiring.open({ lat: 45, lon: 7 }, 'card');
    await t.settleAll();
    await Promise.all([opening, other]);
    expect(t.wiring.at()).toMatchObject({ lat: 45, lon: 7 });
    expect(t.store.view.point.value.expanded).toBe(false);
    expect(t.series.frameId).not.toBe(TARGET);
    expect(t.store.view.point.value.validMs).toBe(Date.parse(frames[0]!.validTime));
  });
});
