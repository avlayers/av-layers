import { waitFor } from '~tests/wait-for.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createForecastRequestScheduler, FieldMapSource, prefetchWindFrame, WindDataCache, type FieldMosaic, type FieldViewRequest, type LiftMapSource, type LiftMosaic, type MosaicBox, type PinnedBuild } from '@av/client';
import type { Map } from 'maplibre-gl';
import { WindCapacityError } from '@av/client/wind';
import { deferred } from '~tests/client-fetch';
import { fixtureBuild } from '~tests/forecast-fixture';
import type { OverlayState } from '../../channels/overlay-state';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { thermalVelocityForNetClimb } from '@av/contracts/units';
import { encodeLift, FIELD_CHUNK_BYTES, fieldLevelOffsets, fieldStrides, liftOverviewLayout, liftOverviewStrides, WIND_FINE_CELL_BYTES, windLayout } from '@av/contracts/wind-data';
import type { Grid } from '@av/contracts/geometry';
import { liftRamp } from './lift-colour';
import { formatReadout } from './map-readout';
import { LIFT_RETAINED_MOSAICS, LiftMapOverlay, liftViewOf, mosaicCrop, viewCovers, type LiftLayerHost, type LiftMapOverlayOptions } from './lift-map-overlay';
import { fieldKind, liftKind } from './numeric-kinds';

vi.mock('../map/map-deck', () => ({ mapDeck: () => { throw new Error('tests use a stub host'); } }));
const terrain = vi.hoisted(() => ({ exit: vi.fn(), create: vi.fn<typeof import('./cpu-lift-host').cpuLiftHost>() }));
vi.mock('../map/terrain-view', () => ({ exitTerrain: terrain.exit }));
vi.mock('./cpu-lift-host', () => ({ cpuLiftHost: terrain.create }));

type LiftViewRequest = FieldViewRequest;
interface Pending { request: LiftViewRequest; resolve: (value: MosaicBox | 'unavailable') => void; reject: (error: unknown) => void }

function mosaic(frame: string, stride = 1, width = 4): LiftMosaic & { released: number } {
  const n = width * width;
  const item = {
    buildId: 'b', frame, stride, originX: 0, originY: 0, width, height: width,
    msl: new Uint16Array(n), agl: new Uint16Array(n), mslFlags: new Uint8Array(n), aglFlags: new Uint8Array(n), bytes: n * 6, released: 0,
    release() { item.released++; }
  };
  return item;
}

/** A climb-strength field mosaic: stored = round(m/s × 100) + 1000. */
function field(frame: string, width = 4): FieldMosaic & { released: number } {
  const n = width * width;
  const item = {
    buildId: 'b', frame, layer: 'thermal-velocity', stride: 1, originX: 0, originY: 0, width, height: width, scale: 100, offset: 1000,
    values: new Uint16Array(n).fill(1250), flags: new Uint8Array(n), bytes: n * 3, released: 0,
    release() { item.released++; }
  };
  return item;
}

/** `holdCoarse` keeps coarse-first loads pending in `coarse`; otherwise they resolve unavailable. */
function fixture(options: LiftMapOverlayOptions = {}, holdCoarse = false, series = false) {
  const handlers = new globalThis.Map<string, Set<() => void>>();
  let bounds = { west: -118, east: -117, south: 32, north: 33 }, zoom = 8, moving = false, raised: boolean | 'level' = false;
  const map = {
    on: (name: string, listener: () => void) => { const set = handlers.get(name) ?? new Set(); set.add(listener); handlers.set(name, set); },
    off: (name: string, listener: () => void) => handlers.get(name)?.delete(listener),
    getBounds: () => ({ getWest: () => bounds.west, getEast: () => bounds.east, getSouth: () => bounds.south, getNorth: () => bounds.north }),
    getZoom: () => zoom,
    getTerrain: () => raised ? { source: 'dem', exaggeration: raised === 'level' ? 0 : 1.25 } : null,
    getCenter: () => ({ lng: (bounds.west + bounds.east) / 2, lat: (bounds.south + bounds.north) / 2 }),
    isMoving: () => moving
  };
  const pending: Pending[] = [], coarse: Pending[] = [], warms: LiftViewRequest[] = [];
  const load = vi.fn((request: LiftViewRequest) => new Promise<MosaicBox | 'unavailable'>((resolve, reject) => { pending.push({ request, resolve, reject }); }));
  const coarseLoad = vi.fn((request: LiftViewRequest) => holdCoarse
    ? new Promise<MosaicBox | 'unavailable'>((resolve, reject) => { coarse.push({ request, resolve, reject }); })
    : Promise.resolve('unavailable' as const));
  // A coarsened foreground load is the coarse-first picture; `source.load` counts the rest.
  const isCoarseFirst = (request: LiftViewRequest) => request.priority === 'foreground' && request.coarsen !== undefined;
  const source = {
    load,
    warm: vi.fn(async (request: LiftViewRequest) => { warms.push(request); }),
    unsupported: vi.fn(() => false),
    dispose: vi.fn(),
    ...(series ? { seriesTasks: vi.fn(async () => []) } : {})
  };
  const shown: Parameters<LiftLayerHost['show']>[0][] = [];
  let hosted = true;
  const host = { show: (props: Parameters<LiftLayerHost['show']>[0]) => { shown.push(props); return hosted || !props?.mosaic; }, settle: vi.fn(), destroy: vi.fn() } satisfies LiftLayerHost;
  const states: OverlayState[] = [];
  const routed = { ...source, load: (request: LiftViewRequest) => isCoarseFirst(request) ? coarseLoad(request) : load(request) };
  // Both kinds load through the one stub; requests name their layer.
  const kinds = [liftKind(routed as unknown as LiftMapSource), fieldKind(routed as unknown as FieldMapSource)];
  const overlay = new LiftMapOverlay(map as unknown as Map, kinds, state => states.push(state), { host, ...options });
  const last = () => shown.at(-1) ?? null;
  /** Reports the layer's current mosaic as drawn, as deck.gl does after the frame. */
  const draw = async () => { const props = last(); if (props?.mosaic) props.onDrawn?.(props.mosaicSerial); await Promise.resolve(); await Promise.resolve(); };
  const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
  const emit = (name: string) => { if (name === 'movestart') moving = true; if (name === 'moveend') moving = false; for (const handler of handlers.get(name) ?? []) handler(); };
  const setTerrain = (on: boolean | 'level') => { raised = on; emit('terrain'); };
  /** The latest load of `frame`. */
  const of = (frame: string | undefined) => pending.findLast(item => item.request.frame === frame)!;
  /** Selects frame 0 of the MSL lift layer and draws a fresh mosaic for it. */
  const start = async () => {
    overlay.select(build, 'usable-lift-msl', frames[0]!);
    const item = mosaic(frames[0]!);
    pending[0]!.resolve(item); await settle(); await draw();
    return item;
  };
  return { of, start, failHost: () => { hosted = false; }, host, overlay, source, pending, coarse, coarseLoad, warms, shown, last, draw, settle, emit, setTerrain, states, state: () => states.at(-1)!, setBounds: (value: typeof bounds) => { bounds = value; }, setZoom: (value: number) => { zoom = value; } };
}

let build: PinnedBuild, frames: string[];
beforeEach(() => {
  terrain.create.mockReset(); terrain.exit.mockReset();
  vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.parse('2026-10-30T00:00:00Z'));
  vi.stubGlobal('navigator', { connection: { type: 'wifi' } });
  build = fixtureBuild(); build.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 }; frames = build.manifest.frames.map(frame => frame.id);
});
afterEach(() => { vi.useRealTimers(); });


/** The reading at the native grid's first cell, which every test mosaic covers. */
function readOrigin(f: { overlay: { readAt(lat: number, lon: number): unknown } }) {
  const point = prepareGridGeometry(build.manifest.surfaces.find(surface => surface.kind === 'native')!.grid).gridToGeographic(0, 0)!;
  return f.overlay.readAt(point.lat, point.lon);
}
it('displays only the last of overlapping selections and releases the superseded mosaics', async () => {
  const f = fixture();
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  f.overlay.select(build, 'usable-lift-msl', frames[1]!);
  f.overlay.select(build, 'usable-lift-msl', frames[2]!);
  expect(f.pending.map(item => item.request.signal.aborted)).toEqual([true, true, false]);
  const a = mosaic(frames[0]!), b = mosaic(frames[1]!), c = mosaic(frames[2]!);
  f.pending[1]!.resolve(b); f.pending[0]!.resolve(a); f.pending[2]!.resolve(c);
  await f.settle(); await f.draw();
  expect(f.state().displayed?.frame).toBe(frames[2]);
  expect(f.last()?.mosaic).toBe(c);
  expect(a.released).toBe(1); expect(b.released).toBe(1); expect(c.released).toBe(0);
});

it('keeps the restarted preview on a fast reversal when the first request returns late', async () => {
  const f = fixture({}, true), frame = frames[0]!;
  f.overlay.select(build, 'usable-lift-msl', frame);
  f.overlay.select(build, 'usable-lift-msl', frames[1]!);
  f.overlay.select(build, 'usable-lift-agl', frame);
  expect(f.coarse.map(item => item.request.signal.aborted)).toEqual([true, true, false]);
  const stale = mosaic(frame, 4), fresh = mosaic(frame, 4);
  f.coarse[0]!.resolve(stale); await f.settle();
  expect(stale.released).toBe(1);
  expect(f.last()).toBeNull();
  f.coarse[2]!.resolve(fresh); await f.settle(); await f.draw();
  expect(f.last()?.mosaic).toBe(fresh);
  expect(f.state()).toMatchObject({ displayed: { layer: 'usable-lift-agl', frame }, quality: 'overview' });
  f.of(frame).resolve(mosaic(frame)); await f.settle(); await f.draw();
  expect(f.state()).toMatchObject({ displayed: { layer: 'usable-lift-agl', frame }, quality: 'detail' });
});

it('calls beforeReveal before the displayed frame changes and marks pending until drawn', async () => {
  const order: string[] = [];
  const f = fixture({
    beforeReveal: selection => order.push(`reveal:${selection.frame}:${f.state()?.displayed?.frame ?? 'none'}`),
    onSelectedPending: (pending, selection) => order.push(`pending:${pending}:${selection?.frame}`)
  });
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  f.pending[0]!.resolve(mosaic(frames[0]!)); await f.settle();
  expect(f.state().displayed).toBeNull();
  expect(order.at(-1)).toBe(`reveal:${frames[0]}:none`);
  await f.draw();
  expect(order).toEqual([`pending:true:${frames[0]}`, `reveal:${frames[0]}:none`, `pending:false:${frames[0]}`]);
  expect(f.state().displayed?.frame).toBe(frames[0]);
});

it('holds background work while a coarse stand-in waits for the selected hour\'s detail', async () => {
  const pending: boolean[] = [];
  const f = fixture({ onSelectedPending: value => pending.push(value) }, true);
  await f.start();
  f.overlay.select(build, 'usable-lift-msl', frames[3]!);
  const loads = f.pending.length;
  f.coarse.findLast(item => item.request.frame === frames[3])!.resolve(mosaic(frames[3]!)); await f.settle(); await f.draw();
  expect(f.state().quality).toBe('overview');
  expect(pending.at(-1)).toBe(true);
  // A new intent while the detail loads starts no horizon loads.
  f.overlay.preferPreviewFrames([frames[4]!, frames[5]!], 2);
  expect(f.pending.length).toBe(loads);
  f.of(frames[3]).resolve(mosaic(frames[3]!)); await f.settle(); await f.draw();
  expect(pending.at(-1)).toBe(false);
  expect(f.pending.length).toBeGreaterThan(loads);
});

it('keeps a scene its own field\'s opacity until the other field draws', async () => {
  const f = fixture();
  await f.start();
  const view = { liftVisible: true, peeking: false, theme: 'classic', opacityChoices: {} } as const;
  f.overlay.update({ ...view, opacity: 0.5 } as never);
  expect(f.last()!.opacity).toBe(0.5);
  // Climb was chosen: the intent's opacity is Climb's 100%, but Lift is still the scene on screen.
  f.overlay.update({ ...view, opacity: 1, opacityChoices: { 'classic:lift': 0.4 } } as never);
  expect(f.last()!.opacity).toBe(0.4);
});

it('caps Lift and numeric Fields at SATELLITE_OPACITY_CAP and follows sat:* overrides and base theme changes under Satellite', async () => {
  const f = fixture();
  await f.start();
  // Satellite active on light base theme 'stone' passes theme 'slate' and opacityTheme 'stone'.
  f.overlay.update({ liftVisible: true, peeking: false, theme: 'slate', opacityTheme: 'stone', satelliteActive: true, opacity: 0.55, opacityChoices: {} } as never);
  expect(f.last()!.opacity).toBe(0.55);
  // Slider / '[' / ']' override written under sat:stone:lift repaints immediately, including above 55%.
  f.overlay.update({ liftVisible: true, peeking: false, theme: 'slate', opacityTheme: 'stone', satelliteActive: true, opacity: 0.35, opacityChoices: { 'sat:stone:lift': 0.35 } } as never);
  expect(f.last()!.opacity).toBe(0.35);
  const choices = { 'sat:stone:lift': 0.75, 'sat:classic:lift': 0.4, 'sat:stone:thermal-velocity': 0.3 };
  f.overlay.update({ liftVisible: true, peeking: false, theme: 'slate', opacityTheme: 'stone', satelliteActive: true, opacity: 0.75, opacityChoices: choices } as never);
  expect(f.last()!.opacity).toBe(0.75);
  // Changing base theme while Satellite stays active repaints using the new opacityTheme even with identical opacity/choices refs.
  f.overlay.update({ liftVisible: true, peeking: false, theme: 'slate', opacityTheme: 'classic', satelliteActive: true, opacity: 0.75, opacityChoices: choices } as never);
  expect(f.last()!.opacity).toBe(0.4);
  // Turning Satellite off restores uncapped non-satellite opacity for the base theme.
  f.overlay.update({ liftVisible: true, peeking: false, theme: 'stone', satelliteActive: false, opacity: 0.9, opacityChoices: choices } as never);
  expect(f.last()!.opacity).toBe(0.9);
  // Numeric Field under Satellite also caps at 55% and follows sat:* overrides.
  f.overlay.select(build, 'thermal-velocity', frames[0]!);
  f.of(frames[0]!).resolve(field(frames[0]!));
  await f.settle(); await f.draw();
  f.overlay.update({ liftVisible: true, peeking: false, theme: 'slate', opacityTheme: 'stone', satelliteActive: true, opacity: 0.55, opacityChoices: {} } as never);
  expect(f.last()!.opacity).toBe(0.55);
  f.overlay.update({ liftVisible: true, peeking: false, theme: 'slate', opacityTheme: 'stone', satelliteActive: true, opacity: 0.3, opacityChoices: choices } as never);
  expect(f.last()!.opacity).toBe(0.3);
});

it('changes theme, opacity and MSL/AGL without loading', async () => {
  const f = fixture();
  const shown = await f.start();
  const before = f.last()!;
  f.overlay.setTheme('slate');
  expect(f.last()!.rampSerial).toBe(before.rampSerial + 1);
  f.overlay.setOpacity(0.3);
  expect(f.last()!.opacity).toBe(0.3);
  f.overlay.select(build, 'usable-lift-agl', frames[0]!);
  expect(f.last()!.picture).toMatchObject({ values: shown.agl, flags: shown.aglFlags, zeroNoLift: true, hideNonPositive: true });
  expect(f.last()!.mosaic).toBe(shown);
  await f.draw();
  expect(f.state().displayed?.layer).toBe('usable-lift-agl');
  expect(f.source.load).toHaveBeenCalledTimes(1);
  expect(f.source.warm).not.toHaveBeenCalled();
});

it('reloads after a camera move past the padded view and keeps the old scene until the new one draws', async () => {
  const f = fixture();
  const old = await f.start();
  // A small pan stays inside the padded box: no reload.
  f.setBounds({ west: -117.9, east: -116.9, south: 32, north: 33 }); f.emit('movestart'); f.emit('moveend');
  expect(f.source.load).toHaveBeenCalledTimes(1);
  f.setBounds({ west: -110, east: -109, south: 32, north: 33 }); f.emit('movestart'); f.emit('moveend');
  expect(f.source.load).toHaveBeenCalledTimes(2);
  expect(f.pending[1]!.request.priority).toBe('foreground');
  expect(f.last()!.mosaic).toBe(old);
  expect(f.state().displayed?.frame).toBe(frames[0]);
  const next = mosaic(frames[0]!);
  f.pending[1]!.resolve(next); await f.settle();
  expect(old.released).toBe(0);
  await f.draw();
  expect(f.last()!.mosaic).toBe(next);
  // The earlier view's mosaics are kept: a pan back shows them with no load.
  expect(old.released).toBe(0);
  f.setBounds({ west: -118, east: -117, south: 32, north: 33 }); f.emit('movestart'); f.emit('moveend');
  expect(f.source.load).toHaveBeenCalledTimes(2);
  expect(f.last()!.mosaic).toBe(old);
  f.overlay.clear();
  expect([old.released, next.released]).toEqual([1, 1]);
});

it('stands an earlier view\'s hour in after a pan until the new view\'s loads, and keeps two earlier views', async () => {
  const f = fixture();
  f.overlay.preferPreviewFrames([frames[1]!]);
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  const first = mosaic(frames[0]!), neighbour = mosaic(frames[1]!);
  f.of(frames[0])!.resolve(first); await f.settle(); await f.draw();
  f.of(frames[1])!.resolve(neighbour); await f.settle();
  // An overlapping pan past the padded box.
  f.setBounds({ west: -117.5, east: -116.5, south: 32, north: 33 }); f.emit('movestart'); f.emit('moveend');
  f.of(frames[0])!.resolve(mosaic(frames[0]!)); await f.settle(); await f.draw();
  f.overlay.select(build, 'usable-lift-msl', frames[1]!);
  expect(f.last()!.mosaic).toBe(neighbour);
  await f.draw();
  expect(f.state()).toMatchObject({ displayed: { frame: frames[1] }, quality: 'overview', viewLoading: true });
  const sharp = mosaic(frames[1]!);
  f.of(frames[1])!.resolve(sharp); await f.settle(); await f.draw();
  expect(f.state().quality).toBe('detail');
  // The first view stays parked behind a third view, and a fourth pushes it out.
  for (const [west, released] of [[-100, 0], [-90, 1]] as const) {
    f.setBounds({ west, east: west + 1, south: 32, north: 33 }); f.emit('movestart'); f.emit('moveend');
    f.of(frames[1])!.resolve(mosaic(frames[1]!)); await f.settle(); await f.draw();
    expect([first.released, neighbour.released]).toEqual([released, released]);
  }
});

it('gives up a parked view when the current view\'s horizon has no room', async () => {
  let room = true;
  const f = fixture({ budget: { canReserve: () => room } as never });
  f.overlay.preferPreviewFrames([frames[1]!]);
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  const parked = mosaic(frames[0]!);
  f.of(frames[0])!.resolve(parked); await f.settle(); await f.draw();
  f.setBounds({ west: -100, east: -99, south: 32, north: 33 }); f.emit('movestart'); f.emit('moveend');
  room = false;
  f.of(frames[0])!.resolve(mosaic(frames[0]!)); await f.settle(); await f.draw();
  expect(parked.released).toBe(1);
  expect(f.state().limited).toBe(true);
});

it('frees a parked view before the current view\'s mosaics under memory pressure', async () => {
  const f = fixture();
  f.overlay.preferPreviewFrames([frames[1]!]);
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  const parked = mosaic(frames[1]!);
  f.of(frames[0])!.resolve(mosaic(frames[0]!)); await f.settle(); await f.draw();
  f.of(frames[1])!.resolve(parked); await f.settle();
  f.setBounds({ west: -100, east: -99, south: 32, north: 33 }); f.emit('movestart'); f.emit('moveend');
  const current = mosaic(frames[1]!);
  f.of(frames[0])!.resolve(mosaic(frames[0]!)); await f.settle(); await f.draw();
  f.of(frames[1])!.resolve(current); await f.settle();
  expect(f.overlay.relievePressure(1)).toBe(true);
  expect([parked.released, current.released]).toEqual([1, 0]);
});

it('loads the selected hour before the series warmer and holds later hours until it finishes', async () => {
  let release!: (tasks: never[]) => void;
  const gate = new Promise<never[]>(resolve => { release = resolve; });
  const f = fixture({}, false, true);
  const tasks = f.source.seriesTasks as ReturnType<typeof vi.fn>;
  tasks.mockImplementation(() => gate);
  f.overlay.preferPreviewFrames([frames[1]!, frames[2]!]);
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  expect(f.pending).toHaveLength(1);
  expect(tasks).not.toHaveBeenCalled();
  f.pending[0]!.resolve(mosaic(frames[0]!));
  await f.settle(); await f.draw();
  await waitFor(() => expect(tasks).toHaveBeenCalled());
  expect(f.pending).toHaveLength(1);
  expect(tasks.mock.calls.map(call => call[0] as { frame: string; coarsen?: number }).some(call => call.coarsen === 1 && call.frame === frames[1])).toBe(true);
  release([]);
  await f.settle();
  expect(f.pending.length).toBeGreaterThan(1);
});

it('drains completed series previews while later windows are pending', async () => {
  const series = await import('@av/client/series');
  let progress: ((frames: readonly string[]) => void) | undefined, finish!: () => void;
  const gate = new Promise<void>(resolve => { finish = resolve; });
  const warmer = vi.spyOn(series, 'warmSeriesWindow').mockImplementation(async request => {
    progress = request.onProgress;
    await gate;
  });
  const f = fixture({}, false, true);
  try {
    f.overlay.preferPreviewFrames(frames.slice(1), 0);
    await f.start();
    await waitFor(() => expect(progress).toBeDefined());
    expect(f.pending).toHaveLength(1);
    progress!(frames.slice(1, 6));
    await f.settle();
    expect(f.pending.slice(1).map(item => item.request.frame)).toEqual(frames.slice(1, 5));
    expect(f.pending[1]!.request.coarsen).toBeGreaterThan(1);
    f.pending[1]!.resolve(mosaic(frames[1]!, 4));
    await f.settle();
    expect(f.pending.slice(1).map(item => item.request.frame)).toEqual(frames.slice(1, 6));
  } finally { f.overlay.destroy(); finish(); warmer.mockRestore(); }
});

it('loads the horizon in intent order, warms the rest and fills the coarse level beside them', async () => {
  const f = fixture();
  f.overlay.preferPreviewFrames([frames[3]!, frames[1]!, frames[4]!, frames[2]!, frames[5]!]);
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  f.pending[0]!.resolve(mosaic(frames[0]!)); await f.settle(); await f.draw();
  // Four at a time: the three mosaics load beside the warms, and the coarse fill of the other frames beside both.
  expect(f.pending.slice(1).filter(item => !item.request.coarsen).map(item => item.request.frame)).toEqual([frames[3], frames[1], frames[4]]);
  expect(f.pending.filter(item => item.request.coarsen)).toHaveLength(4);
  for (const frame of [frames[3], frames[1], frames[4]]) {
    expect(f.of(frame).request.priority).toBe('background');
    f.of(frame).resolve(mosaic(frame!)); await f.settle();
  }
  await f.settle();
  expect(f.warms.map(item => item.frame)).toEqual([frames[2], frames[5]]);
  expect(f.overlay.isPrepared(build, 'usable-lift-agl', frames[1]!)).toBe(true);
  expect(f.overlay.isPrepared(build, 'usable-lift-agl', frames[2]!)).toBe(false);
  expect(f.state().previewReadyFrames).toEqual([frames[0], frames[1], frames[3], frames[4]]);
  expect(f.state().overviewReady).toBe(6);
  // A frame without a mosaic gets the coarse preview level.
  const coarse = f.of(frames[2]).request;
  expect(coarse).toMatchObject({ frame: frames[2], priority: 'background' });
  expect(coarse).toMatchObject({ metresPerPixel: f.pending[0]!.request.metresPerPixel, coarsen: 4 });
  // A retained frame reveals at once.
  f.overlay.select(build, 'usable-lift-msl', frames[3]!);
  expect(f.source.load).toHaveBeenCalledTimes(8);
  await f.draw();
  expect(f.state().displayed?.frame).toBe(frames[3]);
});

it('off Wi-Fi fills the coarse level only for the frame intent', async () => {
  vi.stubGlobal('navigator', { connection: { type: 'cellular' } });
  const f = fixture();
  f.overlay.preferPreviewFrames([frames[0]!, frames[1]!]);
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  f.pending[0]!.resolve(mosaic(frames[0]!)); await f.settle(); await f.draw();
  expect(new Set(f.pending.filter(item => item.request.coarsen).map(item => item.request.frame))).toEqual(new Set([frames[1]]));
});

it('relieves pressure from retained mosaics but never the one on screen', async () => {
  const f = fixture();
  f.overlay.preferPreviewFrames([frames[1]!]);
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  const current = mosaic(frames[0]!), neighbour = mosaic(frames[1]!);
  f.pending[0]!.resolve(current); await f.settle(); await f.draw();
  f.pending[1]!.resolve(neighbour); await f.settle();
  expect(f.overlay.relievePressure(1e9)).toBe(true);
  expect(neighbour.released).toBe(1); expect(current.released).toBe(0);
  expect(f.overlay.relievePressure(1e9)).toBe(false);
  expect(f.last()!.mosaic).toBe(current);
});

it('keeps at most the retained cap of mosaics', async () => {
  const f = fixture();
  await f.start();
  const made: ReturnType<typeof mosaic>[] = [];
  for (const frame of frames.slice(1, LIFT_RETAINED_MOSAICS + 3)) {
    f.overlay.prepare('usable-lift-msl', frame);
    const item = mosaic(frame); made.push(item);
    f.pending.at(-1)!.resolve(item); await f.settle();
  }
  expect(f.state().previewReadyFrames).toHaveLength(LIFT_RETAINED_MOSAICS);
  expect(made.filter(item => item.released).length).toBe(made.length + 1 - LIFT_RETAINED_MOSAICS);
  expect(f.overlay.isPrepared(build, 'usable-lift-msl', frames[0]!)).toBe(true);
});

it('reports a frame it cannot draw as a failed replacement without giving up on the build', async () => {
  const f = fixture();
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  f.pending[0]!.resolve('unavailable'); await f.settle();
  expect(f.state()).toMatchObject({ requested: { frame: frames[0] }, displayed: null, replacementFailed: true });
  expect(f.overlay.unavailable(build, 'usable-lift-msl')).toBe(false);
  expect(f.overlay.unavailable(build, 'sfc-temp-c')).toBe(true);
  f.source.unsupported.mockReturnValue(true);
  expect(f.overlay.unavailable(build, 'usable-lift-msl')).toBe(true);
  expect(f.overlay.unavailable(fixtureBuild(), 'usable-lift-msl')).toBe(true);
});

it('gives up on every build when the map cannot host the layer', async () => {
  const f = fixture();
  f.failHost();
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  f.pending[0]!.resolve(mosaic(frames[0]!)); await f.settle();
  expect(f.state().replacementFailed).toBe(true);
  expect(f.overlay.unavailable(build, 'usable-lift-msl')).toBe(true);
});

/** A CPU host stub: records what it shows, answers `ok`, and reports draws through `onDrawn`. */
function cpuStub(ok = true) {
  const shown: Parameters<LiftLayerHost['show']>[0][] = [];
  const host: LiftLayerHost = { show: props => { shown.push(props); return ok; }, settle: vi.fn(), destroy: vi.fn() };
  return { shown, host, load: vi.fn(async () => host) };
}

it('advances the clock only for the terrain image that reaches the map', async () => {
  const drape = cpuStub(), beforeReveal = vi.fn();
  terrain.create.mockReturnValue(drape.host);
  const f = fixture({ beforeReveal });
  await f.start();
  f.setTerrain(true); await vi.dynamicImportSettled();
  beforeReveal.mockClear();
  f.overlay.select(build, 'usable-lift-msl', frames[1]!);
  f.of(frames[1]).resolve(mosaic(frames[1]!)); await f.settle();
  const skipped = drape.shown.at(-1)!;
  f.overlay.select(build, 'thermal-velocity', frames[2]!);
  f.of(frames[2]).resolve(field(frames[2]!)); await f.settle();
  f.overlay.setTheme('slate');
  skipped.onDrawn!(skipped.mosaicSerial); await f.settle();
  expect(beforeReveal).not.toHaveBeenCalled();
  expect(f.state().displayed?.frame).toBe(frames[0]);
  const latest = drape.shown.at(-1)!;
  latest.onDrawn!(latest.mosaicSerial); await f.settle();
  expect(beforeReveal).toHaveBeenCalledExactlyOnceWith({ build, layer: 'thermal-velocity', frame: frames[2] });
  expect(f.state().displayed?.frame).toBe(frames[2]);
  f.overlay.destroy();
});

it('skips the intervening hour on a scrub back and announces an empty terrain view immediately', async () => {
  const drape = cpuStub(), beforeReveal = vi.fn(), f = fixture({ beforeReveal });
  terrain.create.mockReturnValue(drape.host);
  await f.start();
  f.setTerrain(true); await vi.dynamicImportSettled();
  beforeReveal.mockClear();
  const layer = 'usable-lift-msl';
  f.overlay.select(build, layer, frames[1]!);
  f.of(frames[1]).resolve(mosaic(frames[1]!)); await f.settle();
  f.overlay.select(build, layer, frames[0]!);
  const back = drape.shown.at(-1)!;
  back.onDrawn!(back.mosaicSerial); await f.settle();
  expect(beforeReveal).toHaveBeenCalledExactlyOnceWith({ build, layer, frame: frames[0] });
  f.overlay.select(build, layer, frames[2]!);
  f.of(frames[2]).resolve(mosaic(frames[2]!, 1, 0)); await f.settle();
  expect(beforeReveal).toHaveBeenLastCalledWith({ build, layer, frame: frames[2] });
  expect(f.state().displayed?.frame).toBe(frames[2]);
  f.overlay.destroy();
});

it('keeps a restored Field on deck while the level mesh and the image load together', async () => {
  const f = fixture(), first = await f.start(), drape = cpuStub();
  const view = (liftVisible: boolean) => ({ liftVisible, peeking: false, opacity: 1, theme: 'classic' }) as never;
  terrain.create.mockReturnValue(drape.host);
  f.overlay.update(view(false));
  f.setTerrain('level');
  const entry = f.overlay.prepareTerrain(new AbortController().signal);
  f.overlay.update(view(true));
  await vi.dynamicImportSettled();
  expect(f.last()).toMatchObject({ mosaic: first, opacity: 1 });
  expect(drape.shown[0]).toMatchObject({ mosaic: first, opacity: 1 });
  terrain.create.mock.calls[0]![2]!();
  await entry;
  expect(f.last()).toBeNull();
  f.setTerrain(true);
  expect(terrain.create).toHaveBeenCalledOnce();
  f.overlay.destroy();
});

it('keeps deck visible until every first image and restores the latest hour on cancellation', async () => {
  const beforeReveal = vi.fn(), f = fixture({ beforeReveal }), first = await f.start(), a = cpuStub(), b = cpuStub();
  terrain.create.mockReturnValueOnce(a.host).mockReturnValueOnce(b.host);
  const entry = f.overlay.prepareTerrain(new AbortController().signal);
  await vi.dynamicImportSettled();
  expect(a.shown[0]!.mosaic).toBe(first);
  expect(f.last()!.mosaic).toBe(first);
  terrain.create.mock.calls[0]![2]!();
  await entry;
  f.setTerrain(true);
  expect(f.last()).toBeNull();
  f.setTerrain(false);
  expect(a.host.destroy).toHaveBeenCalledOnce();
  const request = new AbortController(), retry = f.overlay.prepareTerrain(request.signal);
  await vi.dynamicImportSettled();
  expect(b.shown[0]!.mosaic).toBe(first);
  expect(f.last()!.mosaic).toBe(first);
  f.overlay.select(build, 'usable-lift-msl', frames[1]!);
  const second = mosaic(frames[1]!);
  f.of(frames[1]).resolve(second); await f.settle();
  expect(b.shown.at(-1)!.mosaic).toBe(second);
  expect(beforeReveal).toHaveBeenCalledOnce();
  request.abort();
  expect(beforeReveal).toHaveBeenLastCalledWith({ build, layer: 'usable-lift-msl', frame: frames[1] });
  b.shown[0]!.onFailed!();
  await retry;
  expect(f.last()!.mosaic).toBe(second);
  await f.draw();
  expect(beforeReveal).toHaveBeenCalledTimes(2);
  expect(b.host.destroy).toHaveBeenCalledOnce();
  expect(terrain.exit).not.toHaveBeenCalled();
  expect(f.source.load).toHaveBeenCalledTimes(2);
  f.overlay.destroy();
});

it('asks deck for a fresh draw when it already reported a pending selection during entry', async () => {
  const f = fixture(), request = new AbortController(), drape = cpuStub();
  terrain.create.mockReturnValue(drape.host);
  await f.start();
  f.overlay.select(build, 'usable-lift-agl', frames[0]!);
  const queued = f.last()!;
  const entry = f.overlay.prepareTerrain(request.signal);
  await vi.dynamicImportSettled();
  queued.onDrawn!(queued.mosaicSerial);
  await f.settle();
  request.abort();
  await entry;
  expect(f.last()!.mosaicSerial).not.toBe(queued.mosaicSerial);
  await f.draw();
  expect(f.state().displayed?.layer).toBe('usable-lift-agl');
  f.overlay.destroy();
});

it('drapes the same picture, follows the selected Field and returns its latest frame to deck', async () => {
  const drape = cpuStub(), fallback = cpuStub(), f = fixture({ cpuHost: fallback.load });
  terrain.create.mockReturnValue(drape.host);
  const first = await f.start(), flat = f.last()!;
  expect(terrain.create).not.toHaveBeenCalled();
  f.setTerrain(true);
  expect(f.last()).toBeNull();
  f.overlay.setOpacity(0.3);
  await waitFor(() => expect(drape.shown).toHaveLength(1));
  const raised = drape.shown[0]!;
  expect(raised.mosaic).toBe(first);
  expect(raised.ramp).toBe(flat.ramp);
  expect(raised.opacity).toBe(0.3);
  f.emit('moveend');
  expect(drape.host.settle).toHaveBeenCalledOnce();
  f.overlay.select(build, 'thermal-velocity', frames[1]!);
  const next = field(frames[1]!);
  f.of(frames[1]).resolve(next); await f.settle();
  const shown = drape.shown.at(-1)!;
  shown.onDrawn!(shown.mosaicSerial); await f.settle();
  expect(readOrigin(f)).toMatchObject({ layer: 'thermal-velocity', frame: frames[1] });
  f.setTerrain(false);
  expect(drape.host.destroy).toHaveBeenCalledOnce();
  expect(f.last()!.mosaic).toBe(next);
  expect(f.last()!.ramp).toBe(shown.ramp);
  expect(f.last()!.mosaicSerial).toBe(shown.mosaicSerial);
  expect(f.source.load).toHaveBeenCalledTimes(2);
  expect(fallback.load).not.toHaveBeenCalled();
  f.overlay.destroy();
});

it('ignores cancelled imports and late draws and failures across rapid terrain toggles and disposal', async () => {
  const drape = cpuStub(), fallback = cpuStub(), f = fixture({ cpuHost: fallback.load });
  terrain.create.mockReturnValue(drape.host);
  await f.start();
  f.overlay.select(build, 'usable-lift-agl', frames[0]!);
  const pending = f.last()!;
  f.setTerrain(true); f.setTerrain(false);
  pending.onDrawn!(pending.mosaicSerial); pending.onFailed!();
  await f.settle();
  expect(f.state().displayed?.layer).toBe('usable-lift-msl');
  await f.draw();
  expect(f.state().displayed?.layer).toBe('usable-lift-agl');
  f.setTerrain(true);
  await waitFor(() => expect(drape.shown).toHaveLength(1));
  drape.shown[0]!.onFailed!();
  f.setTerrain(false); f.setTerrain(true);
  f.overlay.destroy();
  await vi.dynamicImportSettled();
  expect(terrain.create).toHaveBeenCalledOnce();
  expect(drape.host.destroy).toHaveBeenCalledOnce();
  expect(f.host.destroy).toHaveBeenCalledOnce();
  expect(terrain.exit).not.toHaveBeenCalled();
  expect(fallback.load).not.toHaveBeenCalled();
});

it('returns flat on a failed drape, leaving the permanent CPU fallback for a genuine shader failure', async () => {
  const drape = cpuStub(), fallback = cpuStub(), f = fixture({ cpuHost: fallback.load });
  terrain.exit.mockImplementation(() => f.setTerrain(false));
  terrain.create.mockReturnValue(drape.host);
  const item = await f.start();
  f.setTerrain(true);
  await waitFor(() => expect(drape.shown).toHaveLength(1));
  drape.shown[0]!.onFailed!(); await f.settle();
  expect(terrain.exit).toHaveBeenCalledOnce();
  expect(f.last()!.mosaic).toBe(item);
  expect(fallback.load).not.toHaveBeenCalled();
  f.last()!.onFailed!(); await f.settle();
  f.setTerrain(true); f.setTerrain(false);
  expect(fallback.load).toHaveBeenCalledOnce();
  expect(terrain.create).toHaveBeenCalledOnce();
  expect(fallback.shown.at(-1)!.mosaic).toBe(item);
  expect(f.overlay.deviceUnavailable).toBe(false);
  f.overlay.destroy();
});

it('restores the flat scene after drape initialization fails and disposes both hosts on the next entry', async () => {
  const drape = cpuStub(), f = fixture(), first = await f.start();
  terrain.exit.mockImplementation(() => f.setTerrain(false));
  terrain.create.mockImplementationOnce(() => { throw new Error('image rendering unavailable'); }).mockReturnValue(drape.host);
  f.setTerrain(true);
  await waitFor(() => expect(terrain.exit).toHaveBeenCalledOnce());
  expect(f.last()!.mosaic).toBe(first);
  expect(f.overlay.deviceUnavailable).toBe(false);
  f.setTerrain(true);
  await waitFor(() => expect(drape.shown).toHaveLength(1));
  f.overlay.destroy();
  f.setTerrain(false);
  expect(drape.host.destroy).toHaveBeenCalledOnce();
  expect(f.host.destroy).toHaveBeenCalledOnce();
  expect(first.released).toBe(1);
});

it.each([false, true])('keeps the clock and readings on the CPU host after a shader failure (terrain %s)', async raised => {
  const cpu = cpuStub(), beforeReveal = vi.fn();
  const f = fixture({ cpuHost: cpu.load, beforeReveal });
  const item = await f.start();
  // deck.gl reports the shader link failure from a draw.
  f.last()!.onFailed!();
  await f.settle();
  expect(cpu.load).toHaveBeenCalledOnce();
  expect(cpu.shown.at(-1)?.mosaic).toBe(item);
  // A late failure report from the retired GPU layer changes nothing.
  f.last()!.onFailed!(); await f.settle();
  expect(cpu.load).toHaveBeenCalledOnce();
  if (raised) f.setTerrain(true);
  beforeReveal.mockClear();
  f.overlay.select(build, 'usable-lift-msl', frames[1]!);
  f.of(frames[1]).resolve(mosaic(frames[1]!)); await f.settle();
  const props = cpu.shown.at(-1)!;
  expect(props.mosaic).not.toBe(item);
  expect(beforeReveal).toHaveBeenCalledTimes(raised ? 0 : 1);
  expect(f.state().displayed?.frame).toBe(frames[0]);
  props.onDrawn!(props.mosaicSerial); await f.settle();
  expect(beforeReveal).toHaveBeenCalledExactlyOnceWith({ build, layer: 'usable-lift-msl', frame: frames[1] });
  expect(f.state()).toMatchObject({ replacementFailed: false, displayed: { frame: frames[1] } });
  expect(f.overlay.deviceUnavailable).toBe(false);
  expect(f.overlay.unavailable(build, 'usable-lift-msl')).toBe(false);
  expect(readOrigin(f)).toMatchObject({ frame: frames[1] });
});

it('switches to the CPU host when the map cannot host the deck layer, and gives up only when that fails too', async () => {
  const cpu = cpuStub(false);
  const f = fixture({ cpuHost: cpu.load });
  f.failHost();
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  f.pending[0]!.resolve(mosaic(frames[0]!)); await f.settle();
  expect(cpu.load).toHaveBeenCalledOnce();
  expect(cpu.shown.at(-1)?.mosaic).toBeTruthy();
  expect(f.state().replacementFailed).toBe(true);
  expect(f.overlay.deviceUnavailable).toBe(true);
});

it('gives up when the CPU host cannot load', async () => {
  const f = fixture({ cpuHost: () => Promise.reject(new Error('offline')) });
  await f.start();
  f.last()!.onFailed!(); await f.settle();
  expect(f.overlay.deviceUnavailable).toBe(true);
  expect(f.state().replacementFailed).toBe(true);
});

it('keeps a view reload running when the frame on screen is selected again', async () => {
  const f = fixture();
  await f.start();
  f.setBounds({ west: -110, east: -109, south: 32, north: 33 }); f.emit('movestart'); f.emit('moveend');
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  f.overlay.select(build, 'usable-lift-agl', frames[0]!);
  expect(f.source.load).toHaveBeenCalledTimes(2);
  expect(f.pending[1]!.request.signal.aborted).toBe(false);
  expect(f.state().viewLoading).toBe(true);
  const next = mosaic(frames[0]!);
  f.pending[1]!.resolve(next); await f.settle(); await f.draw();
  expect(f.last()).toMatchObject({ mosaic: next, picture: { values: next.agl } });
});

it('restarts the horizon from a new intent and keeps loading neighbours after many visited frames', async () => {
  const base = fixtureBuild().manifest.frames[0]!, cycle = Date.parse(base.validTime) - 3 * 3_600_000;
  const hourly = Array.from({ length: 16 }, (_, i) => {
    const at = (hour: number) => new Date(cycle + hour * 3_600_000).toISOString();
    return { ...base, id: `f${String(3 * (i + 1)).padStart(3, '0')}`, validTime: at(3 * (i + 1)), intervalStart: at(3 * i), intervalEnd: at(3 * (i + 1)) };
  });
  build = fixtureBuild({ frames: hourly }); build.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 }; frames = hourly.map(frame => frame.id);
  const f = fixture();
  const resolveAll = async () => { for (let i = 0; i < 20; i++) { const open = f.pending.filter(item => !item.request.signal.aborted && !(item as { done?: boolean }).done); if (!open.length) break; for (const item of open) { (item as { done?: boolean }).done = true; item.resolve(mosaic(item.request.frame)); } await f.settle(); await f.draw(); } };
  for (const frame of frames.slice(0, 10)) { f.overlay.select(build, 'usable-lift-msl', frame); await resolveAll(); }
  f.overlay.preferPreviewFrames([frames[11]!, frames[12]!]);
  await f.settle();
  expect(f.of(frames[11]).request).toMatchObject({ frame: frames[11], priority: 'background' });
  // A newer intent aborts the walk and starts from its own front.
  f.overlay.preferPreviewFrames([frames[13]!]);
  expect(f.of(frames[11]).request.signal.aborted).toBe(true);
  expect(f.pending.at(-1)!.request.frame).toBe(frames[13]);
  await resolveAll();
  expect(f.overlay.isPrepared(build, 'usable-lift-msl', frames[13]!)).toBe(true);
  expect(f.state().detailReadyFrames).toHaveLength(LIFT_RETAINED_MOSAICS);
});

it('reveals an empty view at once', async () => {
  const f = fixture();
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  f.pending[0]!.resolve(mosaic(frames[0]!, 1, 0)); await f.settle();
  expect(f.state().displayed?.frame).toBe(frames[0]);
});

it('tells the host of a settle only when no new mosaic is coming for the view', async () => {
  const f = fixture();
  await f.start();
  // Inside the padded box: the host redraws the view from the mosaic it has.
  f.setBounds({ west: -117.9, east: -116.9, south: 32, north: 33 }); f.emit('movestart'); f.emit('moveend');
  expect(f.host.settle).toHaveBeenCalledOnce();
  // Past it: the new view's mosaic redraws it, so the host does not colour the old one first.
  f.setBounds({ west: -110, east: -109, south: 32, north: 33 }); f.emit('movestart'); f.emit('moveend');
  expect(f.source.load).toHaveBeenCalledTimes(2);
  expect(f.host.settle).toHaveBeenCalledOnce();
  // Held: nothing loads, so the host redraws.
  f.overlay.hold();
  f.setBounds({ west: -100, east: -99, south: 32, north: 33 }); f.emit('movestart'); f.emit('moveend');
  expect(f.host.settle).toHaveBeenCalledTimes(2);
});

it('reveals an empty view at once while the CPU host loads after an attach failure', async () => {
  const cpu = cpuStub();
  const f = fixture({ cpuHost: cpu.load });
  f.failHost();
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  f.pending[0]!.resolve(mosaic(frames[0]!, 1, 0)); await f.settle();
  expect(cpu.load).toHaveBeenCalledOnce();
  expect(f.state().displayed?.frame).toBe(frames[0]);
  expect(f.overlay.deviceUnavailable).toBe(false);
});

it('releases everything on clear and disposes the source on destroy', async () => {
  const f = fixture();
  const shown = await f.start();
  f.overlay.clear();
  expect(shown.released).toBe(1);
  expect(f.last()).toBeNull();
  expect(f.state()).toMatchObject({ displayed: null, requested: null });
  f.overlay.destroy();
  expect(f.source.dispose).toHaveBeenCalled();
});

it('pads the camera view and measures metres per pixel at its centre', () => {
  const at = (west: number, east: number, zoom: number) => liftViewOf({
    getBounds: () => ({ getWest: () => west, getEast: () => east, getSouth: () => -10, getNorth: () => 10 }),
    getZoom: () => zoom, getCenter: () => ({ lng: (west + east) / 2, lat: 0 })
  } as never)!;
  const view = at(170, 190, 2);
  // 20% padding (4°), then out to the 2° lattice.
  expect(view.bounds).toEqual([166, -14, -166, 14]);
  expect(at(170.5, 190.5, 2).bounds).toEqual([166, -14, -165, 14]);
  // Rounded to a quarter zoom level.
  expect(Math.abs(Math.log2(view.metresPerPixel / (40075016.686 / 2048)))).toBeLessThanOrEqual(0.125);
  expect(at(170, 190, 2.1).metresPerPixel).toBe(view.metresPerPixel);
  expect(at(-180, 180, 0).bounds).toEqual([-180, -14, 180, 14]);
  expect(viewCovers(view, at(172, 192, 2))).toBe(true);
  expect(viewCovers(view, at(-188, -168, 2))).toBe(true);
  expect(viewCovers(view, at(172, 192, 3))).toBe(false);
  expect(viewCovers(view, at(150, 170, 2))).toBe(false);
});

it('crops the visible box in texel space, across the seam on wrapped grids', () => {
  const grid = { kind: 'regular-latlon' as const, width: 360, height: 181, lon0: -180, lat0: 90, dx: 1, dy: -1, wrapLongitude: true, earthRadiusM: 6371229 };
  const fine = { ...mosaic('f', 1, 40), originX: 340, originY: 70 };
  expect(mosaicCrop(fine, grid, [170, -10, -170, 10])).toEqual({ x: 10.5, y: 10.5, width: 20, height: 20 });
  const coarse = { ...mosaic('f', 2, 20), originX: 170, originY: 35 };
  expect(mosaicCrop(coarse, grid, [170, -10, -170, 10])).toEqual({ x: 5.25, y: 5.25, width: 10, height: 10 });
});

it('holds the scene on screen and stops its loads while another surface takes over', async () => {
  const f = fixture();
  const shown = await f.start();
  f.overlay.select(build, 'usable-lift-msl', frames[1]!);
  f.overlay.hold();
  expect(f.pending[1]!.request.signal.aborted).toBe(true);
  expect(f.last()!.mosaic).toBe(shown);
  expect(f.state()).toMatchObject({ displayed: { frame: frames[0] }, requested: { frame: frames[0] }, viewLoading: false });
});

it('starts nothing while held, even after a pan or a late draw', async () => {
  const f = fixture();
  f.overlay.preferPreviewFrames([frames[2]!]);
  await f.start();
  f.pending[1]!.resolve(mosaic(frames[2]!)); await f.settle();
  // Frame 2 is retained, so it reveals at once; the hold lands before deck reports the draw.
  f.overlay.select(build, 'usable-lift-msl', frames[2]!);
  const calls = f.source.load.mock.calls.length;
  f.overlay.hold();
  await f.draw();
  expect(f.state()).toMatchObject({ displayed: { frame: frames[2] }, requested: { frame: frames[2] } });
  f.setBounds({ west: -110, east: -109, south: 32, north: 33 }); f.emit('movestart'); f.emit('moveend');
  f.overlay.preferPreviewFrames([frames[3]!]);
  await f.settle();
  expect(f.source.load).toHaveBeenCalledTimes(calls);
  // The next select reloads for the new view.
  f.overlay.select(build, 'usable-lift-msl', frames[2]!);
  expect(f.source.load).toHaveBeenCalledTimes(calls + 1);
});

it('keeps the loaded view through a small pan while held, so the next pan past it still reloads', async () => {
  const f = fixture();
  await f.start();
  f.overlay.hold();
  f.setBounds({ west: -117.9, east: -116.9, south: 32, north: 33 }); f.emit('movestart'); f.emit('moveend');
  // Inside the padding of the replaced view, but past the view the mosaic was loaded for.
  f.setBounds({ west: -117.7, east: -116.7, south: 32, north: 33 }); f.emit('movestart'); f.emit('moveend');
  const calls = f.source.load.mock.calls.length;
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  expect(f.source.load).toHaveBeenCalledTimes(calls + 1);
});

it('restarts the horizon when the frame on screen is selected again after a hold', async () => {
  const f = fixture();
  f.overlay.preferPreviewFrames([frames[1]!]);
  await f.start();
  expect(f.pending[1]!.request.frame).toBe(frames[1]);
  f.overlay.hold();
  expect(f.pending[1]!.request.signal.aborted).toBe(true);
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  expect(f.pending.at(-1)!.request).toMatchObject({ frame: frames[1], priority: 'background' });
  expect(f.pending.at(-1)!.request.signal.aborted).toBe(false);
});

it('offers automatic retries only for transient failures within the memory limit', async () => {
  const f = fixture();
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  f.pending[0]!.resolve('unavailable'); await f.settle();
  expect(f.state().replacementFailed).toBe(true);
  expect(f.overlay.retryable).toBe(false);
  f.overlay.select(build, 'usable-lift-msl', frames[1]!);
  expect(f.overlay.retryable).toBe(false);
  f.pending[1]!.reject(new Error('Numeric chunk missing')); await f.settle();
  expect(f.overlay.retryable).toBe(false);
  f.overlay.select(build, 'usable-lift-msl', frames[3]!);
  f.pending.at(-1)!.reject(new DOMException('Numeric request timed out', 'TimeoutError')); await f.settle();
  expect(f.overlay.retryable).toBe(true);
  f.overlay.select(build, 'usable-lift-msl', frames[2]!);
  f.pending.at(-1)!.reject(new WindCapacityError()); await f.settle();
  expect(f.overlay.retryable).toBe(false);
  expect(f.state().limited).toBe(true);
});

it('loads a selected hour again after a passing failure, and only then', async () => {
  const f = fixture();
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  f.pending[0]!.reject(new DOMException('Numeric request timed out', 'TimeoutError')); await f.settle();
  expect(f.overlay.retryable).toBe(true);
  const loads = f.pending.length;
  f.overlay.retry();
  expect(f.overlay.retryable).toBe(false);
  expect(f.pending.length).toBe(loads + 1);
  f.overlay.retry(); // A retry in flight is not doubled.
  expect(f.pending.length).toBe(loads + 1);
  f.pending.at(-1)!.resolve(mosaic(frames[0]!)); await f.settle(); await f.draw();
  expect(f.overlay.retryable).toBe(false);
  expect(f.state()).toMatchObject({ displayed: { frame: frames[0] }, replacementFailed: false });
  f.overlay.select(build, 'usable-lift-msl', frames[1]!);
  f.pending.at(-1)!.resolve('unavailable'); await f.settle();
  expect(f.overlay.retryable).toBe(false);
  const after = f.pending.length;
  f.overlay.retry(); // A frame the build cannot draw stays failed.
  expect(f.pending.length).toBe(after);
});

it('does not retry while held, and clears instead of fetching when the build has expired', async () => {
  const f = fixture();
  await f.start();
  f.overlay.select(build, 'usable-lift-msl', frames[1]!);
  f.pending.at(-1)!.reject(new DOMException('Numeric request timed out', 'TimeoutError')); await f.settle();
  expect(f.overlay.retryable).toBe(true);
  f.overlay.hold();
  expect(f.overlay.retryable).toBe(false);
  const heldLoads = f.pending.length;
  f.overlay.retry();
  expect(f.pending.length).toBe(heldLoads);

  const g = fixture();
  g.overlay.select(build, 'usable-lift-msl', frames[0]!);
  g.pending[0]!.reject(new DOMException('Numeric request timed out', 'TimeoutError')); await g.settle();
  vi.setSystemTime(build.expiresAtMs);
  const expiredLoads = g.pending.length;
  g.overlay.retry();
  expect(g.pending.length).toBe(expiredLoads);
  expect(g.state()).toMatchObject({ requested: null, displayed: null, replacementFailed: false });
});

it('clears a failure once a reload for a new view draws', async () => {
  const f = fixture();
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  f.pending[0]!.reject(new WindCapacityError()); await f.settle();
  expect(f.state().replacementFailed).toBe(true);
  f.setBounds({ west: -110, east: -109, south: 32, north: 33 }); f.emit('movestart'); f.emit('moveend');
  expect(f.state().replacementFailed).toBe(false);
  f.pending.at(-1)!.resolve(mosaic(frames[0]!)); await f.settle(); await f.draw();
  expect(f.state()).toMatchObject({ displayed: { frame: frames[0] }, replacementFailed: false, limited: false });
});

it('loads only the near frames at full detail and the rest at the preview level', async () => {
  const f = fixture();
  f.overlay.preferPreviewFrames(frames.slice(0, 6), 3);
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  const detail = f.pending[0]!.request.metresPerPixel;
  f.pending[0]!.resolve(mosaic(frames[0]!)); await f.settle(); await f.draw();
  for (const frame of [frames[1], frames[2]]) {
    const item = f.of(frame);
    expect(item.request).toMatchObject({ frame, metresPerPixel: detail });
    expect(item.request.coarsen).toBeUndefined();
    item.resolve(mosaic(frame!)); await f.settle();
  }
  expect(f.warms).toEqual([]);
  for (const frame of [frames[3], frames[4], frames[5]]) {
    const item = f.of(frame);
    expect(item.request).toMatchObject({ frame, metresPerPixel: detail, coarsen: 4 });
    item.resolve(mosaic(frame!, 4)); await f.settle();
  }
});

it('shows a distant hour coarse first, as an overview, then swaps in detail', async () => {
  const f = fixture();
  f.overlay.preferPreviewFrames(frames.slice(0, 3), 1);
  await f.start();
  const coarse = mosaic(frames[2]!, 4);
  f.pending.find(item => item.request.frame === frames[1])!.resolve(mosaic(frames[1]!, 4)); await f.settle();
  f.pending.find(item => item.request.frame === frames[2])!.resolve(coarse); await f.settle();
  const before = f.source.load.mock.calls.length;
  f.overlay.select(build, 'usable-lift-agl', frames[2]!);
  expect(f.last()).toMatchObject({ mosaic: coarse, picture: { values: coarse.agl } });
  expect(f.source.load).toHaveBeenCalledTimes(before + 1);
  expect(f.overlay.isPrepared(build, 'usable-lift-agl', frames[2]!)).toBe(false);
  await f.draw();
  expect(f.state()).toMatchObject({ displayed: { frame: frames[2] }, quality: 'overview', viewLoading: true });
  // Selecting it again keeps the detail load.
  f.overlay.select(build, 'usable-lift-msl', frames[2]!);
  expect(f.source.load).toHaveBeenCalledTimes(before + 1);
  const detail = mosaic(frames[2]!);
  f.pending.at(-1)!.resolve(detail); await f.settle(); await f.draw();
  expect(f.last()).toMatchObject({ mosaic: detail, picture: { values: detail.msl } });
  expect(f.state().quality).toBe('detail');
  expect(coarse.released).toBe(0);
});

it('warms nothing while lift is hidden and resumes when it shows again', async () => {
  const f = fixture();
  const view = (liftVisible: boolean) => ({ liftVisible, peeking: false, opacity: 1, theme: 'classic' }) as never;
  f.overlay.update(view(false));
  f.overlay.preferPreviewFrames(frames.slice(0, 3));
  await f.start();
  expect(f.source.load).toHaveBeenCalledTimes(1);
  f.overlay.update(view(true));
  expect(f.of(frames[1]).request).toMatchObject({ frame: frames[1], priority: 'background' });
});

it('skips coarse warming of distant frames on a constrained network', async () => {
  vi.stubGlobal('navigator', { connection: { saveData: true } });
  const f = fixture();
  f.overlay.preferPreviewFrames(frames.slice(0, 3), 2);
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  f.pending[0]!.resolve(mosaic(frames[0]!)); await f.settle(); await f.draw();
  f.pending.at(-1)!.resolve(mosaic(frames[1]!)); await f.settle();
  expect(f.source.load).toHaveBeenCalledTimes(2);
});

it('shows a coarse picture of a new view first when it lands before detail', async () => {
  const f = fixture({}, true);
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  expect(f.coarse).toHaveLength(1);
  const coarse = mosaic(frames[0]!, 4);
  f.coarse[0]!.resolve(coarse); await f.settle();
  expect(f.last()?.mosaic).toBe(coarse);
  await f.draw();
  expect(f.state()).toMatchObject({ displayed: { frame: frames[0] }, quality: 'overview' });
  const detail = mosaic(frames[0]!);
  f.pending[0]!.resolve(detail); await f.settle(); await f.draw();
  expect(f.state().quality).toBe('detail');
  // Detail wins the race on the next hour.
  f.overlay.select(build, 'usable-lift-msl', frames[1]!);
  f.pending.at(-1)!.resolve(mosaic(frames[1]!)); await f.settle(); await f.draw();
  expect(f.coarse.at(-1)!.request.signal.aborted).toBe(true);
  const late = mosaic(frames[1]!, 4);
  f.coarse.at(-1)!.resolve(late); await f.settle();
  expect(late.released).toBe(1);
  expect(f.state()).toMatchObject({ displayed: { frame: frames[1] }, quality: 'detail' });
});

it('keeps the sharper old-view picture of the same hour instead of a coarse one after a pan', async () => {
  const f = fixture({}, true);
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  f.coarse[0]!.resolve('unavailable');
  f.pending[0]!.resolve(mosaic(frames[0]!)); await f.settle(); await f.draw();
  f.setBounds({ west: -110, east: -109, south: 32, north: 33 }); f.emit('movestart'); f.emit('moveend');
  expect(f.coarseLoad).toHaveBeenCalledTimes(1);
  expect(f.state().quality).toBe('detail');
});

it('frees the foreground preview slot for distant frames when detail wins', async () => {
  const f = fixture({}, true);
  f.overlay.preferPreviewFrames(frames, 1);
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  f.pending[0]!.resolve(mosaic(frames[0]!)); await f.settle(); await f.draw();
  expect(f.pending.slice(1, 3).map(item => item.request)).toMatchObject([{ frame: frames[1], priority: 'background', coarsen: 4 }, { frame: frames[2], coarsen: 4 }]);
  expect(f.source.load).toHaveBeenCalledTimes(5);
  f.of(frames[1]).resolve(mosaic(frames[1]!, 4)); await f.settle();
  expect(f.source.load).toHaveBeenCalledTimes(6);
  expect(f.state().previewReadyFrames).toEqual([frames[0], frames[1]]);
});

it('keeps coarse preview warming within the frame intent on Wi-Fi too', async () => {
  vi.stubGlobal('navigator', { connection: { type: 'wifi', effectiveType: '4g', saveData: false } });
  const f = fixture();
  f.overlay.preferPreviewFrames(frames.slice(0, 3), 1);
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  f.pending[0]!.resolve(mosaic(frames[0]!)); await f.settle(); await f.draw();
  for (const item of f.pending.slice(1)) item.resolve(mosaic(item.request.frame, 4));
  await f.settle();
  expect(f.source.load.mock.calls.map(([req]) => req.frame)).toEqual([frames[0], frames[1], frames[2]]);

  // Shifting intent on scrub warms the newly entered frames without touching frames outside intent.
  f.overlay.preferPreviewFrames([frames[2]!, frames[3]!, frames[4]!], 1);
  await f.settle();
  for (const item of f.pending.slice(3)) item.resolve(mosaic(item.request.frame, item.request.coarsen ?? 1));
  await f.settle();
  expect(f.source.load.mock.calls.filter(([req]) => req.coarsen === 4).map(([req]) => req.frame)).toEqual([frames[1], frames[2], frames[3], frames[4]]);
});

it('shows an hour\'s coarse picture when it is selected while the fill is loading it', async () => {
  const f = fixture({}, true);
  f.overlay.preferPreviewFrames(frames.slice(0, 3), 1);
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  f.pending[0]!.resolve(mosaic(frames[0]!)); await f.settle(); await f.draw();
  const filling = f.of(frames[2]);
  expect(filling.request.coarsen).toBe(4);
  f.overlay.select(build, 'usable-lift-msl', frames[2]!);
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  expect(filling.request.signal.aborted).toBe(false);
  f.overlay.select(build, 'usable-lift-msl', frames[2]!);
  const coarse = mosaic(frames[2]!, 4);
  filling.resolve(coarse); await f.settle();
  expect(f.last()!.mosaic).toBe(coarse);
});

it('keeps loading the other near hours when one fails', async () => {
  const f = fixture();
  const warmed: (string | undefined)[] = [];
  f.source.warm.mockImplementation((request: LiftViewRequest) => { warmed.push(request.frame); return new Promise<void>(() => {}); });
  f.overlay.preferPreviewFrames(frames.slice(1, 6), 5);
  f.overlay.select(build, 'usable-lift-msl', frames[0]!);
  f.of(frames[0]).resolve(mosaic(frames[0]!)); await f.settle(); await f.draw();
  // Four walkers hold hours 1 to 4; the one whose hour fails goes on to the fifth.
  expect(warmed).toEqual([frames[4]]);
  f.of(frames[1]).reject(new Error('network')); await f.settle();
  expect(warmed).toEqual([frames[4], frames[5]]);
});

it('stops the coarse fill after memory pressure evicts previews', async () => {
  const f = fixture();
  f.overlay.preferPreviewFrames(frames.slice(0, 4), 1);
  await f.start();
  f.pending.at(-1)!.resolve(mosaic(frames[1]!, 4)); await f.settle();
  const next = f.pending.at(-1)!;
  expect(f.overlay.relievePressure(1)).toBe(true);
  next.resolve(mosaic(frames[2]!, 4)); await f.settle();
  expect(f.pending.at(-1)).toBe(next);
});

it('draws a scalar field layer from its own mosaics on the native grid, with its record ramp', async () => {
  const f = fixture();
  f.overlay.select(build, 'thermal-velocity', frames[0]!);
  expect(f.pending[0]!.request.layer).toBe('thermal-velocity');
  const climb = field(frames[0]!);
  f.pending[0]!.resolve(climb); await f.settle(); await f.draw();
  const native = build.manifest.surfaces.find(surface => surface.kind === 'native')!.grid;
  // Net climb 0 … 5 m/s is w* 0.59 … 3.05 m/s; at scale 100 the ramp starts at stored 1059 and spans 246.
  const w = thermalVelocityForNetClimb;
  expect(f.last()).toMatchObject({ mosaic: climb, grid: native, picture: { values: climb.values, offset: 1000, rampLow: w(0) * 100, rampSpan: (w(5) - w(0)) * 100, zeroNoLift: false, hideNonPositive: false } });
  expect(f.last()!.ramp).not.toBe(liftRamp('stone'));
  expect(f.state().displayed?.layer).toBe('thermal-velocity');
  expect(f.overlay.isPrepared(build, 'thermal-velocity', frames[0]!)).toBe(true);
  expect(f.overlay.isPrepared(build, 'usable-lift-msl', frames[0]!)).toBe(false);
  const serial = f.last()!.rampSerial;
  f.overlay.setTheme('slate');
  expect(f.last()!.rampSerial).toBe(serial + 1);
});

it('loads again on a switch between lift and a scalar field, keeping the old scene until the new one draws', async () => {
  const f = fixture();
  const lift = await f.start();
  f.overlay.select(build, 'thermal-velocity', frames[0]!);
  expect(f.pending).toHaveLength(2);
  expect(f.last()!.mosaic).toBe(lift);
  const climb = field(frames[0]!);
  f.pending[1]!.resolve(climb); await f.settle(); await f.draw();
  expect(f.last()!.mosaic).toBe(climb);
  expect(lift.released).toBe(1);
  f.overlay.select(build, 'usable-lift-agl', frames[0]!);
  expect(f.pending).toHaveLength(3);
  expect(f.pending[2]!.request.layer).toBe('usable-lift-agl');
});

it('clears another layer kept on screen when the newly selected layer cannot load, so its legend never sits over the old picture', async () => {
  const f = fixture();
  const lift = await f.start();
  f.overlay.select(build, 'thermal-velocity', frames[0]!);
  f.pending[1]!.resolve('unavailable'); await f.settle();
  expect(f.last()).toBeNull();
  expect(f.state().displayed).toBeNull();
  expect(lift.released).toBe(1);
  expect(f.overlay.readAt(32.5, -117.5)).toBeNull();
});

it('clears another layer kept on screen when the newly selected layer fails to load', async () => {
  const f = fixture();
  const lift = await f.start();
  f.overlay.select(build, 'thermal-velocity', frames[0]!);
  f.pending[1]!.reject(new TypeError('Failed to fetch')); await f.settle();
  expect(f.last()).toBeNull();
  expect(f.state().displayed).toBeNull();
  expect(lift.released).toBe(1);
});

it('reads the value under a point from the mosaic on screen, without loading', async () => {
  const f = fixture();
  expect(f.overlay.readAt(32.5, -117.5)).toBeNull();
  f.overlay.select(build, 'thermal-velocity', frames[0]!);
  const climb = field(frames[0]!);
  climb.flags[5] = 1;
  f.pending[0]!.resolve(climb); await f.settle(); await f.draw();
  const grid = build.manifest.surfaces.find(surface => surface.kind === 'native')!.grid, geometry = prepareGridGeometry(grid);
  const at = (x: number, y: number) => { const point = geometry.gridToGeographic(x, y)!; return f.overlay.readAt(point.lat, point.lon); };
  const loads = f.source.load.mock.calls.length;
  expect(at(0, 0)).toMatchObject({ layer: 'thermal-velocity', frame: frames[0], value: 2.5, status: 'valid', coarse: false });
  expect(at(1, 1)).toMatchObject({ value: null, status: 'no-lift' });
  // Inside the grid past the mosaic: not drawn, so no reading rather than "outside coverage".
  expect(at(10, 10)).toBeNull();
  expect(f.overlay.readAt(-91, 0)).toMatchObject({ value: null, status: 'outside' });
  // Between texel centres it reads the blend the map draws, not the nearest texel.
  climb.values[2] = 1000; climb.values[3] = 1500;
  expect(at(2.5, 0)!.value).toBeCloseTo(2.5);
  expect(at(2.25, 0)!.value).toBeCloseTo(1.25);
  // A world copy east of the antimeridian reads the same place.
  const point = geometry.gridToGeographic(0, 0)!;
  expect(f.overlay.readAt(point.lat, point.lon + 360)).toMatchObject({ value: 2.5, status: 'valid' });
  expect(f.source.load.mock.calls.length).toBe(loads);
  f.overlay.update({ liftVisible: false, peeking: false, opacity: 1, theme: 'classic' } as never);
  expect(at(0, 0)).toBeNull();
});

it('reads a native star hazard from the nearest cell and flags a hazard beside a rated one', async () => {
  build = fixtureBuild({ layers: [...build.manifest.layers, 'star-rating'] }); build.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
  const f = fixture();
  f.overlay.select(build, 'star-rating', frames[0]!);
  // Stars ×20: 3.70, 3.15 / hazard, 3.90 in the first two rows.
  const stars = { ...field(frames[0]!), layer: 'star-rating', scale: 20, offset: 0, values: new Uint16Array(16).fill(74), flags: new Uint8Array(16) };
  stars.values[1] = 63; stars.values[4] = 0; stars.flags[4] = 1; stars.values[5] = 78;
  f.pending[0]!.resolve(stars); await f.settle(); await f.draw();
  const geometry = prepareGridGeometry(build.manifest.surfaces.find(surface => surface.kind === 'native')!.grid);
  const at = (x: number, y: number) => { const point = geometry.gridToGeographic(x, y)!; return f.overlay.readAt(point.lat, point.lon); };
  expect(at(0.49, 0.51)).toMatchObject({ status: 'no-lift', hazardCell: { key: '0,1' } });
  expect(at(0.51, 0.49)).toMatchObject({ status: 'valid', hazardNearby: true });
  expect(at(1, 0)).not.toHaveProperty('hazardNearby');
});

it('reads native convergence beside an unevaluated cell from the nearest cell, value and status, with no hazard flag', async () => {
  build = fixtureBuild({ layers: [...build.manifest.layers, 'bl-convergence'] }); build.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
  const f = fixture();
  f.overlay.select(build, 'bl-convergence', frames[0]!);
  // m/s ×1000 over 32768: +0.30 everywhere, +0.60 at (1, 0), the cell below it unevaluated.
  const convergence = { ...field(frames[0]!), layer: 'bl-convergence', scale: 1000, offset: 32768, values: new Uint16Array(16).fill(33068), flags: new Uint8Array(16) };
  convergence.values[1] = 33368; convergence.values[5] = 32768; convergence.flags[5] = 1;
  f.pending[0]!.resolve(convergence); await f.settle(); await f.draw();
  const geometry = prepareGridGeometry(build.manifest.surfaces.find(surface => surface.kind === 'native')!.grid);
  const at = (x: number, y: number) => { const point = geometry.gridToGeographic(x, y)!; return f.overlay.readAt(point.lat, point.lon); };
  expect(at(1.2, 0.8)).toMatchObject({ status: 'no-lift', value: null });
  const beside = at(1.2, 0.4)!;
  expect(beside).toMatchObject({ status: 'valid' });
  expect(beside.value).toBeCloseTo(0.6, 3);
  expect(beside).not.toHaveProperty('hazardNearby');
  expect(beside).not.toHaveProperty('peak');
});

it('reads a zoomed-out convergence level as the peak of the block under the point', async () => {
  build = fixtureBuild({ layers: [...build.manifest.layers, 'bl-convergence'] }); build.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
  const f = fixture();
  f.overlay.select(build, 'bl-convergence', frames[0]!);
  // Stride 2: block 0 peaks at +0.30 (native −0.40 under the point), block 1 at +0.90, block 2 unevaluated.
  const level = { ...field(frames[0]!), layer: 'bl-convergence', stride: 2, scale: 1000, offset: 32768, values: new Uint16Array(16).fill(33068), flags: new Uint8Array(16) };
  level.values[1] = 33668; level.values[2] = 32768; level.flags[2] = 1;
  f.pending[0]!.resolve(level); await f.settle(); await f.draw();
  const geometry = prepareGridGeometry(build.manifest.surfaces.find(surface => surface.kind === 'native')!.grid);
  const at = (x: number, y: number) => { const point = geometry.gridToGeographic(x, y)!; return f.overlay.readAt(point.lat, point.lon)!; };
  // Native cell 1 sits in block 0 a quarter texel from block 1: the blend would read +0.45.
  expect(at(1, 0)).toMatchObject({ status: 'valid', peak: true });
  expect(at(1, 0).value).toBeCloseTo(0.3, 3);
  expect(formatReadout(at(1, 0), 'metric')).toBe('≤+0.30 m/s');
  // On the block boundary: the block past it.
  expect(at(1.5, 0).value).toBeCloseTo(0.9, 3);
  // On the veil edge: the unevaluated block holds half the weight, so the reading stays valid and takes the valid block.
  expect(at(3.5, 0)).toMatchObject({ status: 'valid', peak: true });
  expect(at(3.5, 0).value).toBeCloseTo(0.9, 3);
  expect(at(3.6, 0)).toMatchObject({ status: 'no-lift' });
});

it('reads a zoomed-out visibility level as the unblended floor of the block under the point', async () => {
  build = fixtureBuild({ layers: [...build.manifest.layers, 'visibility'] }); build.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
  const f = fixture();
  f.overlay.select(build, 'visibility', frames[0]!);
  // Stride 2: block 0 min is 2400 m, block 1 min is 12000 m, block 2 unavailable.
  const level = { ...field(frames[0]!), layer: 'visibility', stride: 2, scale: 1, offset: 0, values: new Uint16Array(16).fill(2400), flags: new Uint8Array(16) };
  level.values[1] = 12_000; level.values[2] = 0; level.flags[2] = 2;
  f.pending[0]!.resolve(level); await f.settle(); await f.draw();
  const geometry = prepareGridGeometry(build.manifest.surfaces.find(surface => surface.kind === 'native')!.grid);
  const at = (x: number, y: number) => { const point = geometry.gridToGeographic(x, y)!; return f.overlay.readAt(point.lat, point.lon)!; };
  // Native cell 1 sits in block 0 near block 1: unblended floor is 2400 m (floored to ≥2 km, never blended upward).
  expect(at(1, 0)).toMatchObject({ status: 'valid', value: 2400, floor: true });
  expect(formatReadout(at(1, 0), 'metric')).toBe('≥2 km');
  // Block 1 at 12000 m drops the ≥ prefix at the clear-air cap.
  expect(at(1.5, 0)).toMatchObject({ status: 'valid', value: 12_000, floor: true });
  expect(formatReadout(at(1.5, 0), 'metric')).toBe('10+ km');
  // Unavailable block 2 stays unavailable.
  expect(at(4, 0)).toMatchObject({ status: 'unavailable', value: null });
});


it.each([false, true])('suppresses point ceilings on settled and temporary lift overviews (temporary %s)', async temporary => {
  const f = fixture({}, temporary), frame = frames[0]!;
  f.overlay.select(build, 'usable-lift-msl', frame);
  const overview = mosaic(frame, 8);
  overview.msl.fill(encodeLift(1201)); overview.agl.fill(encodeLift(140));
  (temporary ? f.coarse[0]! : f.pending[0]!).resolve(overview);
  await f.settle(); await f.draw();
  const geometry = prepareGridGeometry(build.manifest.surfaces.find(surface => surface.kind === 'fine')!.grid);
  const point = geometry.gridToGeographic(1, 1)!;
  expect(f.last()!.mosaic).toBe(overview);
  expect(f.overlay.readAt(point.lat, point.lon)).toBeNull();
  f.overlay.select(build, 'usable-lift-agl', frame); await f.draw();
  expect(f.overlay.readAt(point.lat, point.lon)).toBeNull();
  if (temporary) {
    const native = mosaic(frame);
    native.msl.fill(encodeLift(1877)); native.agl.fill(encodeLift(0)); native.mslFlags.fill(1); native.aglFlags.fill(1);
    f.pending[0]!.resolve(native); await f.settle(); await f.draw();
    expect(f.overlay.readAt(point.lat, point.lon)).toMatchObject({ status: 'no-lift', value: null });
    f.overlay.select(build, 'usable-lift-msl', frame); await f.draw();
    expect(f.overlay.readAt(point.lat, point.lon)).toMatchObject({ status: 'no-lift', value: null });
  }
});


it('resolves a native 1071 m lift depth after a no-lift overview', async () => {
  const f = fixture({}, true), frame = frames[0]!;
  f.overlay.select(build, 'usable-lift-agl', frame);
  const overview = mosaic(frame, 8);
  overview.msl.fill(encodeLift(1877)); overview.agl.fill(encodeLift(0)); overview.mslFlags.fill(1); overview.aglFlags.fill(1);
  f.coarse[0]!.resolve(overview); await f.settle(); await f.draw();
  const geometry = prepareGridGeometry(build.manifest.surfaces.find(surface => surface.kind === 'fine')!.grid);
  const point = geometry.gridToGeographic(1, 1)!;
  expect(f.overlay.readAt(point.lat, point.lon)).toBeNull();
  const native = mosaic(frame);
  native.msl.fill(encodeLift(3101)); native.agl.fill(encodeLift(1071));
  f.pending[0]!.resolve(native); await f.settle(); await f.draw();
  expect(f.overlay.readAt(point.lat, point.lon)).toMatchObject({ status: 'valid', value: 1071 });
  f.overlay.select(build, 'usable-lift-msl', frame); await f.draw();
  expect(f.overlay.readAt(point.lat, point.lon)).toMatchObject({ status: 'valid', value: 3101 });
});

it('warms the drawn hour of the other Fields once per view, at both levels a switch loads', async () => {
  const f = fixture({ otherLayers: () => ['thermal-velocity', 'star-rating'] });
  const others = () => f.warms.filter(request => request.layer !== 'usable-lift-msl').map(request => [request.layer, request.frame, request.coarsen, request.priority]);
  await f.start();
  expect(others()).toEqual([
    ['thermal-velocity', frames[0], 1, 'background'], ['thermal-velocity', frames[0], 4, 'background'],
    ['star-rating', frames[0], 1, 'background'], ['star-rating', frames[0], 4, 'background']
  ]);
  // Hour steps and a repeat select in the same view warm nothing more.
  f.overlay.select(build, 'usable-lift-msl', frames[1]!);
  f.of(frames[1]).resolve(mosaic(frames[1]!)); await f.settle(); await f.draw();
  f.overlay.select(build, 'usable-lift-msl', frames[1]!); await f.draw();
  expect(others()).toHaveLength(4);
  // A new view warms its drawn hour once.
  f.setBounds({ west: -110, east: -109, south: 32, north: 33 }); f.emit('movestart'); f.emit('moveend');
  f.of(frames[1]).resolve(mosaic(frames[1]!)); await f.settle(); await f.draw();
  expect(others().slice(4).map(([layer, frame]) => `${layer}|${frame}`)).toEqual([`thermal-velocity|${frames[1]}`, `thermal-velocity|${frames[1]}`, `star-rating|${frames[1]}`, `star-rating|${frames[1]}`]);
});

it('warms no other Field while hidden or on a constrained network, nor while the wind horizon needs the budget', async () => {
  const otherLayers = () => ['star-rating' as const];
  const hidden = fixture({ otherLayers });
  hidden.overlay.update({ liftVisible: false, peeking: false, opacity: 1, theme: 'classic' } as never);
  await hidden.start();
  hidden.overlay.prepare('star-rating', frames[0]!);
  expect(hidden.warms).toEqual([]);
  // Showing the Field again warms the drawn hour.
  hidden.overlay.update({ liftVisible: true, peeking: false, opacity: 1, theme: 'classic' } as never);
  expect(hidden.warms.map(request => request.layer)).toEqual(['star-rating', 'star-rating']);
  const budget = { canReserve: vi.fn((bytes: number) => bytes < 1000) } as unknown as LiftMapOverlayOptions['budget'];
  const busy = fixture({ otherLayers, budget, protectedBytes: () => 1000 });
  await busy.start();
  busy.overlay.prepare('star-rating', frames[0]!);
  expect(busy.warms).toEqual([]);
  vi.stubGlobal('navigator', { connection: { effectiveType: '2g' } });
  try {
    const slow = fixture({ otherLayers });
    await slow.start();
    slow.overlay.prepare('star-rating', frames[0]!);
    expect(slow.warms).toEqual([]);
  } finally { vi.unstubAllGlobals(); }
});

it('prepares only the intended preview chunks, leaving the current group and its hour load alone', async () => {
  const f = fixture({}, true), frame = frames[0]!;
  const active = await f.start();
  f.overlay.prepare('usable-lift-agl', frames[1]!);
  const hour = f.of(frames[1]).request;
  const leave = f.overlay.prepare('star-rating', frame);
  f.overlay.prepare('star-rating', frame);
  expect(f.warms).toHaveLength(1);
  expect(f.warms[0]).toMatchObject({ build, layer: 'star-rating', frame, bounds: hour.bounds, metresPerPixel: hour.metresPerPixel, coarsen: 4, priority: 'background' });
  expect(hour.signal.aborted).toBe(false);
  expect(f.overlay.isPrepared(build, 'star-rating', frame)).toBe(false);
  expect(f.last()?.mosaic).toBe(active);
  const release = f.overlay.prepare('thermal-velocity', frame);
  expect(f.warms[0]!.signal.aborted).toBe(true);
  leave?.();
  f.overlay.select(build, 'thermal-velocity', frame);
  release?.();
  expect(f.warms[1]!.signal.aborted).toBe(false);
  expect(f.of(frame).request).toMatchObject({ layer: 'thermal-velocity', priority: 'foreground' });
  expect(f.last()?.mosaic).toBe(active);
  f.of(frame).resolve(field(frame)); await f.settle();
  expect(f.warms[1]!.signal.aborted).toBe(true);
});

it('retires a stalled warmup when detail follows a finished preview', async () => {
  const f = fixture({}, true), frame = frames[0]!, stalled = deferred();
  await f.start();
  f.source.warm.mockImplementationOnce(() => stalled.promise);
  f.overlay.prepare('thermal-velocity', frame);
  const { signal } = f.source.warm.mock.calls[0]![0];
  f.overlay.select(build, 'thermal-velocity', frame);
  f.coarse.at(-1)!.resolve(field(frame)); await f.settle(); await f.draw();
  expect(f.state().quality).toBe('overview');
  f.of(frame).resolve(field(frame)); await f.settle(); await f.draw();
  expect(f.state().quality).toBe('detail');
  expect(signal.aborted).toBe(true);
  stalled.resolve();
});

it('skips Field intent for a device build while online', async () => {
  vi.stubGlobal('navigator', { onLine: true });
  build.fromDevice = true;
  const f = fixture();
  await f.start();
  f.overlay.prepare('star-rating', frames[0]!);
  expect(f.warms).toEqual([]);
});

it('cancels an abandoned preview even after an earlier warmup settles late', async () => {
  const f = fixture(), frame = frames[0]!;
  await f.start();
  f.overlay.prepare('star-rating', frame);
  f.source.warm.mockImplementationOnce(() => new Promise<void>(() => {}));
  const leave = f.overlay.prepare('thermal-velocity', frame);
  await f.settle();
  expect(f.warms[0]!.signal.aborted).toBe(true);
  const next = f.source.warm.mock.calls[1]![0];
  expect(next.signal.aborted).toBe(false);
  leave?.();
  expect(next.signal.aborted).toBe(true);
  expect(f.state().displayed?.layer).toBe('usable-lift-msl');
});

it.each(['hour', 'build', 'camera', 'hold'])('retires a Field preview on %s change', async change => {
  const f = fixture(), frame = frames[0]!;
  await f.start();
  f.overlay.prepare('star-rating', frame);
  const signal = f.warms[0]!.signal;
  expect(signal.aborted).toBe(false);
  if (change === 'hour') f.overlay.select(build, 'usable-lift-msl', frames[1]!);
  if (change === 'build') f.overlay.select({ ...build }, 'star-rating', frame);
  if (change === 'hold') f.overlay.hold();
  if (change === 'camera') {
    f.setBounds({ west: -110, east: -109, south: 32, north: 33 }); f.emit('movestart'); f.emit('moveend');
  }
  expect(signal.aborted).toBe(true);
});

it('skips intent for a different hour, a pending selection or an offline device', async () => {
  const f = fixture(), frame = frames[0]!;
  f.overlay.select(build, 'usable-lift-msl', frame);
  f.overlay.prepare('star-rating', frame);
  f.of(frame).resolve(mosaic(frame)); await f.settle(); await f.draw();
  f.overlay.prepare('star-rating', frames[1]!);
  vi.stubGlobal('navigator', { onLine: false });
  f.overlay.prepare('star-rating', frame);
  expect(f.warms).toEqual([]);
});

function fieldRequests() {
  // Real field source and chunk cache over a 128 × 64 one-degree grid, with thermal and star fields.
  const native: Grid = { kind: 'regular-latlon', width: 128, height: 64, lon0: 0, lat0: 0, dx: 1, dy: 1, earthRadiusM: 6371000, wrapLongitude: false };
  const fine: Grid = { ...native, width: 512, height: 256, dx: 0.25, dy: 0.25 };
  build.expiresAtMs = Date.now() + 60_000; build.manifest.expiresAt = new Date(build.expiresAtMs).toISOString();
  for (const surface of build.manifest.surfaces) surface.grid = surface.kind === 'native' ? native : fine;
  build.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 512 };
  const shards = (count: number, bytes: number) => Array.from({ length: Math.ceil(count / 512) }, (_, page) => {
    const n = Math.min(512, count - page * 512);
    return { sha256: 'b'.repeat(64), indexSha256: 'c'.repeat(64), count: n, bytes: n * bytes };
  });
  const levels = fieldStrides(native).map(stride => ({ stride })), fieldShards = shards(fieldLevelOffsets(native, levels).at(-1)!, FIELD_CHUNK_BYTES);
  const wind = windLayout(native.width, native.height, 16, 1);
  const descriptor = (frame: string) => ({ version: 6, frame, levels: 1, tileSize: 16, fineTileSize: 64,
    wind: shards(wind.count, wind.chunkBytes), fine: shards(windLayout(fine.width, fine.height, 64).count, 64 * 64 * WIND_FINE_CELL_BYTES),
    lift: liftOverviewStrides(fine).map(stride => ({ stride, shards: shards(liftOverviewLayout(fine, stride).total, 6144) })),
    fields: ['thermal-velocity', 'star-rating'].map(layer => ({ layer, scale: 100, offset: 0, levels, shards: fieldShards })) });
  const requests: string[] = [];
  const fetchImpl = vi.fn<typeof fetch>(async input => {
    const url = new URL(String(input)), path = url.pathname;
    requests.push(path + url.search);
    const asked = build.manifest.frames.find(item => path.endsWith(`/data/${item.id}`));
    if (asked) return new Response(JSON.stringify(descriptor(asked.id)), { headers: { 'content-type': 'application/json' } });
    // Spans and packs: zeroed chunks, one per tile asked for.
    const spans = path.endsWith('/pack') ? url.searchParams.get('spans')!.split(',').map(span => span.split(':')[1]!) : [path.split('/').at(-1)!];
    const tiles = spans.reduce((sum, span) => { const [start, end = start] = span.split('-').map(Number) as [number, number?]; return sum + end! - start + 1; }, 0);
    return new Response(new Uint8Array(tiles * FIELD_CHUNK_BYTES), { headers: { 'content-type': 'application/octet-stream' } });
  });
  const handlers = new globalThis.Map<string, () => void>();
  const map = {
    on: (name: string, listener: () => void) => handlers.set(name, listener), off: vi.fn(),
    getBounds: () => ({ getWest: () => 20, getEast: () => 50, getSouth: () => 20, getNorth: () => 40 }),
    getZoom: () => 4, getCenter: () => ({ lng: 35, lat: 30 }), isMoving: () => false, getTerrain: () => null
  };
  return { map: map as unknown as Map, requests, fetchImpl };
}

it('drops superseded chunks behind a shared descriptor and in the scheduler queue', async () => {
  const { map, requests, fetchImpl } = fieldRequests(), gate = deferred();
  const late = frames[0]!, queued = frames[1]!, selected = frames[2]!;
  const scheduler = createForecastRequestScheduler({ maxActive: 1, fetchImpl: async (input, init) => {
    const response = fetchImpl(input, init);
    if (String(input).endsWith('/data/' + late)) await gate.promise;
    return response;
  } });
  const options = { baseUrl: 'https://api.test', cache: new WindDataCache(), fetchImpl: scheduler.fetch, request: scheduler.request, coalesceSpans: true };
  const source = new FieldMapSource(options), reader = new AbortController().signal;
  const overlay = new LiftMapOverlay(map, [fieldKind(source)], () => {}, { host: { show: () => true, destroy() {} } });
  await prefetchWindFrame(options, build, queued, reader);
  const shared = prefetchWindFrame(options, build, late, reader);
  overlay.select(build, 'thermal-velocity', late);
  await waitFor(() => expect(scheduler.stats().active).toBe(1));
  overlay.select(build, 'thermal-velocity', queued);
  await waitFor(() => expect(scheduler.stats().queued).toBeGreaterThan(0));
  overlay.select(build, 'thermal-velocity', selected);
  gate.resolve();
  await shared;
  await waitFor(() => expect(overlay.isPrepared(build, 'thermal-velocity', selected)).toBe(true));
  expect(requests.filter(path => path.includes('/data/' + late + '/') || path.includes('/data/' + queued + '/'))).toEqual([]);
  await prefetchWindFrame(options, build, late, reader);
  expect(requests.filter(path => path.endsWith('/data/' + late))).toHaveLength(1);
  overlay.destroy(); scheduler.dispose();
});

it('promotes the queued Field preview through the group reset without a second fetch', async () => {
  const { map, requests, fetchImpl } = fieldRequests(), frame = frames[1]!;
  const scheduler = createForecastRequestScheduler({ fetchImpl }), request = vi.fn(scheduler.request);
  const source = new FieldMapSource({ baseUrl: 'https://api.test', cache: new WindDataCache(), request, coalesceSpans: true });
  const host: LiftLayerHost = { show(props) { if (props?.mosaic) props.onDrawn?.(props.mosaicSerial); return true; }, destroy() {} };
  const overlay = new LiftMapOverlay(map, [fieldKind(source)], () => {}, { host });
  overlay.select(build, 'thermal-velocity', frame);
  await waitFor(() => expect(overlay.scene()?.coarse).toBe(false));
  expect(request.mock.calls.some(([spec]) => spec.preferBackground)).toBe(false);
  scheduler.setForegroundPending(1, true);
  request.mockClear();
  const release = overlay.prepare('star-rating', frame);
  await waitFor(() => expect(request).toHaveBeenCalledTimes(1));
  const preview = request.mock.calls[0]![0], handle = request.mock.results[0]!.value;
  expect(preview).toMatchObject({ priority: 'background', preferBackground: true });
  expect(handle.started).toBe(false);
  const promote = vi.spyOn(handle, 'promote');
  overlay.select(build, 'star-rating', frame); release?.();
  await waitFor(() => expect(overlay.scene()).toMatchObject({ layer: 'star-rating', frame, coarse: false }));
  expect(promote).toHaveBeenCalledOnce();
  expect(request.mock.calls.filter(([spec]) => spec.preferBackground)).toHaveLength(1);
  expect(request.mock.calls.filter(([spec]) => spec.url === preview.url)).toHaveLength(1);
  expect(requests.filter(path => preview.url.endsWith(path))).toHaveLength(1);
  overlay.destroy(); scheduler.dispose();
});

it('switches to a warmed Field with no new request for the hour, and hour steps fetch only the Field on screen', async () => {
  const { map, requests, fetchImpl } = fieldRequests();
  const shown: Parameters<LiftLayerHost['show']>[0][] = [];
  const host = { show: (props: Parameters<LiftLayerHost['show']>[0]) => { shown.push(props); return true; }, destroy: vi.fn() } satisfies LiftLayerHost;
  const source = new FieldMapSource({ baseUrl: 'https://api.test', cache: new WindDataCache(), fetchImpl, coalesceSpans: true });
  const states: OverlayState[] = [];
  const overlay = new LiftMapOverlay(map, [fieldKind(source)], state => states.push(state), { host, otherLayers: () => ['thermal-velocity', 'star-rating'].filter(layer => layer !== states.at(-1)?.requested?.layer) as never });
  const idle = async () => { for (let i = 0; i < 20; i++) await new Promise(resolve => setTimeout(resolve, 0)); };
  const draw = async () => { await idle(); const props = shown.at(-1); if (props?.mosaic) props.onDrawn?.(props.mosaicSerial); await idle(); };
  const chunks = (layer: string, frame: string) => requests.filter(path => path.includes(`/data/${frame}/`) && path.includes(`field-${layer}`));

  overlay.select(build, 'thermal-velocity', frames[0]!); await draw();
  expect(states.at(-1)).toMatchObject({ displayed: { layer: 'thermal-velocity', frame: frames[0] }, quality: 'detail' });
  // The detail and coarse levels of star-rating's drawn hour, fetched in the background.
  expect(chunks('star-rating', frames[0]!).length).toBeGreaterThanOrEqual(2);
  const before = requests.length;
  overlay.select(build, 'star-rating', frames[0]!); await draw();
  expect(states.at(-1)).toMatchObject({ displayed: { layer: 'star-rating', frame: frames[0] }, quality: 'detail' });
  expect(requests.slice(before)).toEqual([]);
  // An hour step fetches only the Field on screen.
  overlay.select(build, 'star-rating', frames[1]!); await draw();
  expect(states.at(-1)).toMatchObject({ displayed: { layer: 'star-rating', frame: frames[1] } });
  expect(chunks('star-rating', frames[1]!).length).toBeGreaterThan(0);
  expect(chunks('thermal-velocity', frames[1]!)).toEqual([]);
  overlay.destroy();
});
