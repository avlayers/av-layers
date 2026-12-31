import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FieldMosaic, FieldViewRequest, PinnedBuild } from '@av/client';
import type { Map } from 'maplibre-gl';
import { fixtureBuild } from '~tests/forecast-fixture';
import { NORTHERN_LAMBERT } from '~tests/lambert-fixtures';
import type { ChannelView } from '../../channels/channel';
import { ConvergenceLinesChannel, convergenceLinesTraceable, type FieldScene } from './convergence-lines-channel';

const view: ChannelView = {
  theme: 'stone', opacity: 0.7, opacityChoices: {}, units: 'metric', peeking: false, customLayer: null, reference: 'agl', liftVisible: true, cloudsVisible: false, rainVisible: false, isobarsVisible: false,
  convergenceLinesVisible: false, ascentOnly: false, airspaceVisible: false, windVisible: false, windStyle: 'trails', windPaused: false
};

beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(Date.parse('2026-10-30T00:00:00Z')); });
afterEach(() => { vi.useRealTimers(); });

/** A build whose native grid is `spacingM` apart, publishing convergence in map-data. */
function build(spacingM = 3000): PinnedBuild {
  const built = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence'] });
  built.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
  const native = built.manifest.surfaces.find(surface => surface.kind === 'native')!;
  Object.assign(native, { grid: { ...NORTHERN_LAMBERT, dxM: spacingM, dyM: spacingM } });
  return built;
}

function fixture(scene: () => FieldScene | null = () => null) {
  const handlers: Record<string, () => void> = {}, at = { west: -118 };
  const map = {
    on: (event: string, handler: () => void) => { handlers[event] = handler; }, off: () => {}, getZoom: () => 8, isMoving: () => false,
    getBounds: () => ({ getWest: () => at.west, getEast: () => at.west + 1, getSouth: () => 32, getNorth: () => 33 }),
    getCenter: () => ({ lng: -117.5, lat: 32.5 })
  };
  const requests: FieldViewRequest[] = [], resolves: ((mosaic: FieldMosaic) => void)[] = [];
  const source = { load: vi.fn((request: FieldViewRequest) => { requests.push(request); return new Promise<FieldMosaic>(resolve => resolves.push(resolve)); }), warm: vi.fn(async (_request: FieldViewRequest) => {}) };
  const lines: unknown[] = [], failed: boolean[] = [];
  const channel = new ConvergenceLinesChannel(map as unknown as Map, source, scene, view, state => failed.push(state), { show: shown => lines.push(shown), destroy: () => {} });
  const mosaic = (frame: string, release = vi.fn()): FieldMosaic => ({ buildId: 'b', frame, layer: 'bl-convergence', stride: 1, originX: 0, originY: 0, width: 2, height: 2, scale: 1000, offset: 32768, values: new Uint16Array(4).fill(33000), flags: new Uint8Array(4), bytes: 12, release });
  return { channel, requests, resolves, lines, failed, mosaic, source, pan: (west: number) => { at.west = west; handlers.moveend!(); } };
}

const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };

it('loads nothing while off, then one detailed hour over another field, and keeps no mosaic', async () => {
  const f = fixture(), b = build(), frame = b.manifest.frames[0]!.id!;
  f.channel.follow({ build: b, layer: 'usable-lift-agl', frame });
  expect(f.requests).toHaveLength(0);
  f.channel.update({ ...view, convergenceLinesVisible: true });
  expect(f.requests.map(request => [request.layer, request.frame, request.coarsen])).toEqual([['bl-convergence', frame, undefined]]);
  const release = vi.fn();
  f.resolves[0]!(f.mosaic(frame, release));
  await settle();
  expect(f.lines.at(-1)).toMatchObject({ layer: 'bl-convergence' });
  expect(release).toHaveBeenCalledOnce();
  // The same hour again traces nothing new.
  f.channel.follow({ build: b, layer: 'usable-lift-agl', frame });
  expect(f.requests).toHaveLength(1);
  f.channel.update({ ...view, convergenceLinesVisible: false });
  expect(f.lines.at(-1)).toBeNull();
});

it('traces the Convergence field\'s own detailed picture and loads nothing', () => {
  const b = build(), frame = b.manifest.frames[0]!.id!, grid = b.manifest.surfaces.find(surface => surface.kind === 'native')!.grid;
  let scene: FieldScene | null = { mosaic: { stride: 1 }, layer: 'bl-convergence', frame, coarse: true, grid, geometry: {} as never };
  const f = fixture(() => scene);
  f.channel.update({ ...view, convergenceLinesVisible: true });
  f.channel.follow({ build: b, layer: 'bl-convergence', frame });
  // A coarse preview shows no lines.
  expect(f.lines.at(-1)).toBeNull();
  scene = { ...scene!, coarse: false };
  f.channel.follow({ build: b, layer: 'bl-convergence', frame });
  expect(f.lines.at(-1)).toMatchObject({ layer: 'bl-convergence', mosaic: scene.mosaic });
  expect(f.requests).toHaveLength(0);
  // A hidden Field still holds the hour: nothing extra loads.
  f.channel.update({ ...view, convergenceLinesVisible: true, liftVisible: false });
  f.channel.follow({ build: b, layer: 'bl-convergence', frame });
  expect(f.lines.at(-1)).toMatchObject({ mosaic: scene.mosaic });
  expect(f.requests).toHaveLength(0);
});

it('clears the last hour\'s lines while a scrub over the Convergence field settles', () => {
  const b = build(), frames = b.manifest.frames.map(frame => frame.id!), grid = b.manifest.surfaces.find(surface => surface.kind === 'native')!.grid;
  let frame = frames[0]!;
  const f = fixture(() => ({ mosaic: { stride: 1 }, layer: 'bl-convergence', frame, coarse: false, grid, geometry: {} as never }));
  f.channel.update({ ...view, convergenceLinesVisible: true });
  f.channel.follow({ build: b, layer: 'bl-convergence', frame });
  expect(f.lines.at(-1)).toMatchObject({ frame: frames[0] });
  vi.advanceTimersByTime(20); frame = frames[1]!;
  f.channel.follow({ build: b, layer: 'bl-convergence', frame });
  expect(f.lines.at(-1)).toBeNull();
  vi.advanceTimersByTime(200);
  expect(f.lines.at(-1)).toMatchObject({ frame: frames[1] });
});

it('does not retry a failed hour until the hour changes', async () => {
  const f = fixture(), b = build(), frames = b.manifest.frames.map(frame => frame.id!);
  f.channel.update({ ...view, convergenceLinesVisible: true });
  f.channel.follow({ build: b, layer: 'usable-lift-agl', frame: frames[0]! });
  f.resolves[0]!('unavailable' as never);
  await settle();
  f.channel.follow({ build: b, layer: 'usable-lift-agl', frame: frames[0]! });
  expect(f.requests).toHaveLength(1);
  vi.advanceTimersByTime(200);
  f.channel.follow({ build: b, layer: 'usable-lift-agl', frame: frames[1]! });
  expect(f.requests).toHaveLength(2);
});

it('loads a failed hour again on its return, on retry, and once per failure on a live answer, and reports the failure (#2000)', async () => {
  const f = fixture(), b = build(), frames = b.manifest.frames.map(frame => frame.id!);
  f.channel.update({ ...view, convergenceLinesVisible: true });
  f.channel.follow({ build: b, layer: 'usable-lift-agl', frame: frames[0]! });
  f.resolves[0]!('unavailable' as never);
  await settle();
  expect(f.failed).toEqual([true]);
  // Another hour, then back: the first hour loads again.
  vi.advanceTimersByTime(200);
  f.channel.follow({ build: b, layer: 'usable-lift-agl', frame: frames[1]! });
  expect(f.failed).toEqual([true, false]);
  f.resolves[1]!(f.mosaic(frames[1]!));
  await settle();
  vi.advanceTimersByTime(200);
  f.channel.follow({ build: b, layer: 'usable-lift-agl', frame: frames[0]! });
  expect(f.requests).toHaveLength(3);
  f.resolves[2]!('unavailable' as never);
  await settle();
  // A live answer asks once; its failure waits for the link's return.
  f.channel.retry(true);
  expect(f.requests).toHaveLength(4);
  f.resolves[3]!('unavailable' as never);
  await settle();
  f.channel.retry(true);
  expect(f.requests).toHaveLength(4);
  expect(f.failed.at(-1)).toBe(true);
  f.channel.retry();
  expect(f.requests).toHaveLength(5);
  f.resolves[4]!(f.mosaic(frames[0]!));
  await settle();
  expect(f.lines.at(-1)).toMatchObject({ layer: 'bl-convergence' });
  expect(f.failed.at(-1)).toBe(false);
  // Nothing failed: no request.
  f.channel.retry(); f.channel.retry(true);
  expect(f.requests).toHaveLength(5);
  // The Convergence Field draws the hour itself: a failure of the lines' own load no longer stands.
  f.pan(-110);
  f.resolves[5]!('unavailable' as never);
  await settle();
  expect(f.failed.at(-1)).toBe(true);
  f.channel.follow({ build: b, layer: 'bl-convergence', frame: frames[0]! });
  expect(f.failed.at(-1)).toBe(false);
});

it('waits for a scrub to settle before loading, and drops a late hour', async () => {
  const f = fixture(), b = build(), frames = b.manifest.frames.map(frame => frame.id!);
  f.channel.update({ ...view, convergenceLinesVisible: true });
  f.channel.follow({ build: b, layer: 'usable-lift-agl', frame: frames[0]! });
  expect(f.requests).toHaveLength(1);
  // Hours a few milliseconds apart are a scrub: nothing loads until the last one holds.
  vi.advanceTimersByTime(20); f.channel.follow({ build: b, layer: 'usable-lift-agl', frame: frames[1]! });
  vi.advanceTimersByTime(20); f.channel.follow({ build: b, layer: 'usable-lift-agl', frame: frames[2]! });
  expect(f.requests).toHaveLength(1);
  expect(f.requests[0]!.signal.aborted).toBe(true);
  vi.advanceTimersByTime(200);
  expect(f.requests.map(request => request.frame)).toEqual([frames[0], frames[2]]);
  const release = vi.fn();
  f.resolves[0]!(f.mosaic(frames[0]!, release));
  await settle();
  expect(release).toHaveBeenCalledOnce();
  expect(f.lines.filter(Boolean)).toHaveLength(0);
});

it('draws no lines on a grid coarser than 12 km', () => {
  const coarse = build(13_900), f = fixture();
  expect(convergenceLinesTraceable(coarse)).toBe(false);
  expect(convergenceLinesTraceable(build(6950))).toBe(true);
  f.channel.update({ ...view, convergenceLinesVisible: true });
  f.channel.follow({ build: coarse, layer: 'usable-lift-agl', frame: coarse.manifest.frames[0]!.id! });
  expect(f.requests).toHaveLength(0);
});

it('keeps the hour\'s lines through a pan until the new view\'s are traced', async () => {
  const f = fixture(), b = build(), frame = b.manifest.frames[0]!.id!;
  f.channel.update({ ...view, convergenceLinesVisible: true });
  f.channel.follow({ build: b, layer: 'usable-lift-agl', frame });
  expect(f.requests[0]!.priority).toBe('foreground');
  f.resolves[0]!(f.mosaic(frame));
  await settle();
  const drawn = f.lines.length;
  f.pan(-110);
  expect(f.requests).toHaveLength(2);
  expect(f.lines).toHaveLength(drawn);
  f.resolves[1]!(f.mosaic(frame));
  await settle();
  expect(f.lines).toHaveLength(drawn + 1);
  expect(f.lines.at(-1)).toMatchObject({ mosaic: { frame } });
});

it('fetches the next few intended hours once the selected hour is traced', async () => {
  const f = fixture(), b = build(), frames = b.manifest.frames.map(frame => frame.id!);
  f.channel.update({ ...view, convergenceLinesVisible: true });
  f.channel.preferFrames(frames);
  f.channel.follow({ build: b, layer: 'usable-lift-agl', frame: frames[0]! });
  expect(f.source.warm).not.toHaveBeenCalled();
  f.resolves[0]!(f.mosaic(frames[0]!));
  await settle(); await settle();
  expect(f.source.warm.mock.calls.map(([request]) => [request.frame, request.priority])).toEqual(frames.slice(1, 4).map(frame => [frame, 'background']));
});
