import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { FieldMapSource, FieldMosaic, FieldViewRequest } from '@av/client';
import type { Map } from 'maplibre-gl';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import type { ChannelView } from '../../channels/channel';
import { ConvergenceOverlay } from './convergence-overlay';
import type { LiftLayerHost, LiftMapOverlay } from './lift-map-overlay';

vi.mock('../map/map-deck', () => ({ mapDeck: () => { throw new Error('tests use a stub host'); } }));

const view: ChannelView = {
  theme: 'stone', opacity: 0.7, opacityChoices: {}, units: 'metric', peeking: false, liftVisible: true, cloudsVisible: false, rainVisible: false, isobarsVisible: false,
  convergenceVisible: false, ascentOnly: false, windVisible: false, windStyle: 'trails', windPaused: false
};

beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(Date.parse('2026-10-30T00:00:00Z')); });
afterEach(() => { vi.useRealTimers(); });

function fixture(primary: () => ReturnType<LiftMapOverlay['scene']> = () => null) {
  const map = {
    on: () => {}, off: () => {}, getZoom: () => 8, isMoving: () => false,
    getBounds: () => ({ getWest: () => -118, getEast: () => -117, getSouth: () => 32, getNorth: () => 33 }),
    getCenter: () => ({ lng: -117.5, lat: 32.5 })
  };
  const requests: FieldViewRequest[] = [], resolves: ((mosaic: FieldMosaic) => void)[] = [];
  const source = {
    load: vi.fn((request: FieldViewRequest) => { requests.push(request); return new Promise<FieldMosaic>(resolve => resolves.push(resolve)); }),
    warm: vi.fn(async () => {}), unsupported: () => false, dispose: vi.fn()
  };
  const shown: Parameters<LiftLayerHost['show']>[0][] = [];
  const host: LiftLayerHost = { show: props => { shown.push(props); return true; }, destroy: vi.fn() };
  const lines: unknown[] = [];
  const overlay = new ConvergenceOverlay(map as unknown as Map, source as unknown as FieldMapSource, { view, host, primary: () => primary(), lines: { show: scene => lines.push(scene), destroy: () => {} } });
  const build = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence'] }), frame = build.manifest.frames[0]!.id!, later = build.manifest.frames[1]!.id!;
  build.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
  const mosaic = (at = frame): FieldMosaic => ({ buildId: build.manifest.buildId, frame: at, layer: 'bl-convergence', stride: 1, originX: 0, originY: 0, width: 2, height: 2, scale: 1000, offset: 32768, values: new Uint16Array(4).fill(33000), flags: new Uint8Array(4), bytes: 12, release() {} });
  return { overlay, source, requests, resolves, shown, lines, build, frame, later, mosaic };
}

it('loads nothing while hidden and follows the primary hour once shown', () => {
  const f = fixture();
  f.overlay.follow({ build: f.build, layer: 'usable-lift-agl', frame: f.frame });
  expect(f.requests).toHaveLength(0);
  f.overlay.update({ ...view, convergenceVisible: true });
  expect(f.requests.map(request => [request.layer, request.frame])).toContainEqual(['bl-convergence', f.frame]);
});

it('loads nothing while convergence is the primary layer and traces lines through its scene', () => {
  let scene: ReturnType<LiftMapOverlay['scene']> = null;
  const f = fixture(() => scene);
  f.overlay.update({ ...view, convergenceVisible: true });
  f.overlay.follow({ build: f.build, layer: 'bl-convergence', frame: f.frame });
  expect(f.requests).toHaveLength(0);
  expect(f.lines.at(-1)).toBeNull();
  // The primary map draws its mosaic: the next state traces it, even with the overlay toggle off.
  f.overlay.update({ ...view, convergenceVisible: false });
  scene = { mosaic: f.mosaic(), layer: 'bl-convergence', grid: f.build.manifest.surfaces[0]!.grid, geometry: {} as never };
  f.overlay.follow({ build: f.build, layer: 'bl-convergence', frame: f.frame });
  expect(f.lines.at(-1)).toMatchObject({ layer: 'bl-convergence', mosaic: scene.mosaic });
  // Lift hidden: no lines.
  f.overlay.update({ ...view, liftVisible: false });
  expect(f.lines.at(-1)).toBeNull();
});

it('loads the next hours of the primary layer ahead', async () => {
  const f = fixture();
  await drawn(f);
  const before = f.requests.length;
  f.overlay.preferFrames(f.build.manifest.frames.map(frame => frame.id!), 2);
  await settle();
  expect(f.requests.slice(before).map(request => request.frame)).toContain(f.later);
});

it('hides sink when ascent only', async () => {
  const f = fixture();
  f.overlay.update({ ...view, convergenceVisible: true });
  f.overlay.follow({ build: f.build, layer: 'usable-lift-agl', frame: f.frame });
  f.resolves[0]!(f.mosaic());
  for (let i = 0; i < 6; i++) await Promise.resolve();
  expect(f.shown.at(-1)?.picture?.hideNonPositive).toBe(false);
  f.overlay.update({ ...view, convergenceVisible: true, ascentOnly: true });
  expect(f.shown.at(-1)?.picture?.hideNonPositive).toBe(true);
});

it('traces lines through the mosaic on screen while shown', async () => {
  const f = fixture();
  f.overlay.update({ ...view, convergenceVisible: true });
  f.overlay.follow({ build: f.build, layer: 'usable-lift-agl', frame: f.frame });
  const mosaic = f.mosaic();
  f.resolves[0]!(mosaic);
  for (let i = 0; i < 6; i++) await Promise.resolve();
  f.shown.at(-1)?.onDrawn?.(f.shown.at(-1)!.mosaicSerial);
  for (let i = 0; i < 6; i++) await Promise.resolve();
  expect(f.lines.at(-1)).toMatchObject({ mosaic, layer: 'bl-convergence' });
  f.overlay.update({ ...view, convergenceVisible: false });
  expect(f.lines.at(-1)).toBeNull();
});

it('drops its picture when hidden and reloads only for a new hour', async () => {
  const f = fixture();
  f.overlay.update({ ...view, convergenceVisible: true });
  f.overlay.follow({ build: f.build, layer: 'usable-lift-agl', frame: f.frame });
  const loads = f.requests.length;
  f.overlay.follow({ build: f.build, layer: 'usable-lift-agl', frame: f.frame });
  expect(f.requests).toHaveLength(loads);
  f.overlay.update({ ...view, convergenceVisible: false });
  expect(f.shown.at(-1)).toBeNull();
  expect(f.requests.every(request => request.signal.aborted)).toBe(true);
});

const settle = async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); };
/** Shows `frame` and reports its mosaic drawn. */
async function drawn(f: ReturnType<typeof fixture>) {
  f.overlay.update({ ...view, convergenceVisible: true });
  f.overlay.follow({ build: f.build, layer: 'usable-lift-agl', frame: f.frame });
  f.resolves.at(-1)!(f.mosaic());
  await settle();
  f.shown.at(-1)?.onDrawn?.(f.shown.at(-1)!.mosaicSerial);
  await settle();
}

it('never shows, traces or reads an hour other than the primary layer\'s', async () => {
  const f = fixture();
  await drawn(f);
  expect(f.overlay.readAt(32.5, -117.5)).not.toBeNull();
  f.overlay.follow({ build: f.build, layer: 'usable-lift-agl', frame: f.later });
  expect(f.shown.at(-1)).toBeNull();
  expect(f.lines.at(-1)).toBeNull();
  expect(f.overlay.readAt(32.5, -117.5)).toBeNull();
  // Back to the hour on screen before the new one arrives: the scene returns.
  f.overlay.follow({ build: f.build, layer: 'usable-lift-agl', frame: f.frame });
  expect(f.shown.at(-1)?.mosaic).toMatchObject({ frame: f.frame });
  expect(f.lines.at(-1)).toMatchObject({ layer: 'bl-convergence' });
});

it('drops a late result for an hour the primary layer has left', async () => {
  const f = fixture();
  await drawn(f);
  f.overlay.follow({ build: f.build, layer: 'usable-lift-agl', frame: f.later });
  const pending = f.resolves.length - 1;
  f.overlay.follow({ build: f.build, layer: 'usable-lift-agl', frame: f.build.manifest.frames[2]!.id! });
  f.resolves[pending]!(f.mosaic(f.later));
  await settle();
  expect(f.shown.at(-1)).toBeNull();
  expect(f.overlay.readAt(32.5, -117.5)).toBeNull();
});

it('hides the old build\'s scene when the primary layer switches build', async () => {
  const f = fixture();
  await drawn(f);
  const next = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'bl-convergence'] });
  next.manifest.mapData = { sha256: 'b'.repeat(64), bytes: 1 };
  f.overlay.follow({ build: next, layer: 'usable-lift-agl', frame: f.frame });
  expect(f.shown.at(-1)).toBeNull();
  expect(f.lines.at(-1)).toBeNull();
  expect(f.overlay.readAt(32.5, -117.5)).toBeNull();
});

it('stays clear when the primary layer\'s new hour fails to load', async () => {
  const f = fixture();
  await drawn(f);
  f.source.load.mockImplementationOnce(async () => 'unavailable' as never);
  f.overlay.follow({ build: f.build, layer: 'usable-lift-agl', frame: f.later });
  await settle();
  expect(f.shown.at(-1)).toBeNull();
  expect(f.lines.at(-1)).toBeNull();
  expect(f.overlay.readAt(32.5, -117.5)).toBeNull();
});

it('drops a pending hour when hidden and never draws it', async () => {
  const f = fixture();
  await drawn(f);
  f.overlay.follow({ build: f.build, layer: 'usable-lift-agl', frame: f.later });
  const pending = f.requests.at(-1)!;
  f.overlay.update({ ...view, convergenceVisible: false });
  expect(pending.signal.aborted).toBe(true);
  f.resolves.at(-1)!(f.mosaic(f.later));
  await settle();
  expect(f.shown.at(-1)).toBeNull();
  expect(f.overlay.readAt(32.5, -117.5)).toBeNull();
});
