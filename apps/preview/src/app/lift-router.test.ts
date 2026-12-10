import { expect, it, vi } from 'vitest';
import type { PinnedBuild } from '@av/client';
import { fixtureBuild, rasterFreeBuild } from '../../../../tests/forecast-fixture';
import type { LiftSurface } from '../channels/lift-surface';
import type { LiftMapOverlay } from '../features/lift-map/lift-map-overlay';
import type { OverlayState } from '../features/raster/overlay-state';
import { emptyOverlay } from '../stores/app-store';
import { LiftRouter, type SurfaceCallbacks } from './lift-router';


function surface(name: string, log: string[]) {
  let sink: SurfaceCallbacks | null = null;
  const unavailable = new Set<string>();
  const stub = {
    select: vi.fn((build: PinnedBuild, layer: string, frame: string) => log.push(`${name}.select ${layer} ${frame}`)),
    isPrepared: vi.fn(() => false), prepare: vi.fn(), preferPreviewFrames: vi.fn(), drawPreview: vi.fn(() => 'pending' as const),
    refresh: vi.fn(), setOpacity: vi.fn(), setTheme: vi.fn(), setWindActive: vi.fn(), relievePressure: vi.fn(() => false),
    update: vi.fn(), clear: vi.fn(() => log.push(`${name}.clear`)), destroy: vi.fn(), hold: vi.fn(() => log.push(`${name}.hold`)),
    unavailable: (build: PinnedBuild) => unavailable.has(build.manifest.buildId),
    draws: (layer: string) => ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity'].includes(layer),
    groupFor: (layer: string) => layer.startsWith('usable-lift') ? 'lift' : layer === 'thermal-velocity' ? 'field:thermal-velocity' : null,
    lastFailure: null as 'frame' | 'transient' | null
  };
  return { stub, unavailable, bind: (next: SurfaceCallbacks) => { sink = next; return stub; }, emit: (state: Partial<OverlayState>) => sink!.onState({ ...emptyOverlay, ...state }), callbacks: () => sink! };
}

function fixture() {
  const log: string[] = [], states: OverlayState[] = [];
  const lift = surface('lift', log), raster = surface('raster', log);
  const app = { onState: (state: OverlayState) => { states.push(state); }, beforeReveal: vi.fn(), onSelectedPending: vi.fn(), onRasterFallback: vi.fn(), onDeviceUnavailable: vi.fn() };
  const router = new LiftRouter(app, callbacks => lift.bind(callbacks) as unknown as LiftMapOverlay, callbacks => raster.bind(callbacks) as unknown as LiftSurface);
  const v4 = fixtureBuild(); v4.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
  const old = fixtureBuild();
  lift.unavailable.add('none');
  const unavailable = lift.stub.unavailable;
  lift.stub.unavailable = (build: PinnedBuild) => !build.manifest.mapData || unavailable(build);
  return { router, app, lift, raster, log, states, v4, old, frame: v4.manifest.frames[0]!.id };
}

it('sends lift layers of map-data builds to the lift map and everything else to the raster', () => {
  const f = fixture();
  f.router.select(f.v4, 'usable-lift-msl', f.frame);
  f.router.select(f.v4, 'usable-lift-agl', f.frame);
  f.router.select(f.v4, 'precip-rate', f.frame);
  f.router.select(f.old, 'usable-lift-msl', f.frame);
  expect(f.log.filter(line => line.includes('select'))).toEqual([
    `lift.select usable-lift-msl ${f.frame}`, `lift.select usable-lift-agl ${f.frame}`, `raster.select precip-rate ${f.frame}`, `raster.select usable-lift-msl ${f.frame}`
  ]);
});

it('forwards only the active surface state and keeps the previous scene until the new one draws', () => {
  const f = fixture(), shown = { build: f.v4, layer: 'precip-rate' as const, frame: f.frame };
  f.router.select(f.v4, 'precip-rate', f.frame);
  f.raster.emit({ displayed: shown, requested: shown });
  f.router.select(f.v4, 'usable-lift-msl', f.frame);
  f.raster.emit({ displayed: shown, viewLoading: true });
  expect(f.states).toHaveLength(1);
  expect(f.log).not.toContain('raster.clear');
  const wanted = { build: f.v4, layer: 'usable-lift-msl' as const, frame: f.frame };
  f.lift.emit({ displayed: null, requested: wanted });
  expect(f.states.at(-1)).toMatchObject({ displayed: shown, requested: wanted });
  f.lift.emit({ displayed: wanted, requested: wanted });
  expect(f.log.at(-1)).toBe('raster.clear');
  expect(f.states.at(-1)?.displayed).toBe(wanted);
});

it('falls back to the raster for a build the lift map cannot draw, and stays there', () => {
  const f = fixture();
  f.router.select(f.v4, 'usable-lift-msl', f.frame);
  f.lift.unavailable.add(f.v4.manifest.buildId);
  f.lift.emit({ replacementFailed: true, requested: { build: f.v4, layer: 'usable-lift-msl', frame: f.frame } });
  expect(f.states).toHaveLength(0);
  expect(f.log.at(-1)).toBe(`raster.select usable-lift-msl ${f.frame}`);
  f.lift.unavailable.clear();
  f.router.select(f.v4, 'usable-lift-agl', f.frame);
  expect(f.log.at(-1)).toBe(`raster.select usable-lift-agl ${f.frame}`);
});

it('draws a frame the lift map fails to load from the raster, and keeps the lift map for other frames', () => {
  const f = fixture(), other = f.v4.manifest.frames[1]!.id;
  f.router.select(f.v4, 'usable-lift-msl', f.frame);
  f.lift.stub.lastFailure = 'frame';
  f.lift.emit({ replacementFailed: true });
  expect(f.log.at(-1)).toBe(`raster.select usable-lift-msl ${f.frame}`);
  f.router.select(f.v4, 'usable-lift-msl', other);
  expect(f.log.at(-1)).toBe(`lift.select usable-lift-msl ${other}`);
  f.router.select(f.v4, 'usable-lift-agl', f.frame);
  expect(f.log.at(-1)).toBe(`raster.select usable-lift-agl ${f.frame}`);
});

it('reports each frame and build fallback once, and a throwing reporter never blocks the fallback', () => {
  const f = fixture();
  f.app.onRasterFallback.mockImplementation(() => { throw new Error('offline'); });
  f.router.select(f.v4, 'usable-lift-msl', f.frame);
  f.lift.stub.lastFailure = 'frame';
  f.lift.emit({ replacementFailed: true });
  expect(f.log.at(-1)).toBe(`raster.select usable-lift-msl ${f.frame}`);
  f.router.select(f.v4, 'usable-lift-msl', f.v4.manifest.frames[1]!.id);
  f.router.select(f.v4, 'usable-lift-msl', f.frame);
  expect(f.app.onRasterFallback.mock.calls).toEqual([[f.v4, 'usable-lift-msl', 'frame']]);
  f.router.select(f.v4, 'usable-lift-agl', f.v4.manifest.frames[1]!.id);
  f.lift.unavailable.add(f.v4.manifest.buildId);
  f.lift.emit({ replacementFailed: true, requested: { build: f.v4, layer: 'usable-lift-agl', frame: f.v4.manifest.frames[1]!.id } });
  expect(f.app.onRasterFallback.mock.calls.at(-1)).toEqual([f.v4, 'usable-lift-agl', 'build']);
  expect(f.app.onRasterFallback).toHaveBeenCalledTimes(2);
});

it('reports a GPU that cannot run the numeric map once per page, as a device fallback', () => {
  const f = fixture(), stub = f.lift.stub as typeof f.lift.stub & { deviceUnavailable?: boolean };
  f.router.select(f.v4, 'usable-lift-msl', f.frame);
  stub.deviceUnavailable = true;
  f.lift.unavailable.add(f.v4.manifest.buildId);
  f.lift.emit({ replacementFailed: true, requested: { build: f.v4, layer: 'usable-lift-msl', frame: f.frame } });
  expect(f.log.at(-1)).toBe(`raster.select usable-lift-msl ${f.frame}`);
  const next = fixtureBuild(); next.manifest.mapData = { sha256: 'b'.repeat(64), bytes: 1 };
  f.router.select(next, 'usable-lift-msl', f.frame);
  f.lift.unavailable.add(next.manifest.buildId);
  f.lift.emit({ replacementFailed: true, requested: { build: next, layer: 'usable-lift-msl', frame: f.frame } });
  expect(f.app.onRasterFallback.mock.calls).toEqual([[f.v4, 'usable-lift-msl', 'device']]);
  expect(f.app.onDeviceUnavailable).toHaveBeenCalledOnce();
});

it('falls back per mosaic group, so a climb frame that fails leaves lift on the lift map', () => {
  const f = fixture();
  f.v4.templates['thermal-velocity'] = f.v4.templates['usable-lift-msl']!;
  f.router.select(f.v4, 'thermal-velocity', f.frame);
  f.lift.stub.lastFailure = 'frame';
  f.lift.emit({ replacementFailed: true });
  expect(f.log.at(-1)).toBe(`raster.select thermal-velocity ${f.frame}`);
  f.router.select(f.v4, 'usable-lift-msl', f.frame);
  expect(f.log.at(-1)).toBe(`lift.select usable-lift-msl ${f.frame}`);
});

it('sends display changes and memory pressure to both surfaces', () => {
  const f = fixture();
  f.router.setTheme('slate'); f.router.setOpacity(0.4); f.router.setWindActive(true, false);
  f.lift.stub.relievePressure.mockReturnValue(true);
  expect(f.router.relievePressure(10)).toBe(true);
  for (const item of [f.lift.stub, f.raster.stub]) {
    expect(item.setTheme).toHaveBeenCalledWith('slate');
    expect(item.setOpacity).toHaveBeenCalledWith(0.4);
    expect(item.setWindActive).toHaveBeenCalledWith(true, false);
    expect(item.relievePressure).toHaveBeenCalledWith(10);
  }
});

it('settles a switch back to a surface that has nothing new to say', () => {
  const f = fixture(), lifted = { build: f.v4, layer: 'usable-lift-msl' as const, frame: f.frame };
  f.router.select(f.v4, 'usable-lift-msl', f.frame);
  f.lift.emit({ displayed: lifted, requested: lifted });
  f.router.select(f.v4, 'precip-rate', f.frame);
  expect(f.log).toContain('lift.hold');
  // The lift map already shows this selection, so its select emits nothing.
  f.router.select(f.v4, 'usable-lift-msl', f.frame);
  expect(f.log.at(-1)).toBe('raster.clear');
  expect(f.states.at(-1)).toMatchObject({ displayed: lifted, requested: lifted });
});

it('passes reveal and pending callbacks only from the active surface', () => {
  const f = fixture(), rain = { build: f.v4, layer: 'precip-rate' as const, frame: f.frame };
  f.router.select(f.v4, 'usable-lift-msl', f.frame);
  f.lift.callbacks().onSelectedPending(true, null);
  f.router.select(f.v4, 'precip-rate', f.frame);
  f.raster.callbacks().onSelectedPending(true, rain);
  f.lift.callbacks().beforeReveal({ build: f.v4, layer: 'usable-lift-msl', frame: f.frame });
  f.lift.callbacks().onSelectedPending(false, null);
  expect(f.app.beforeReveal).not.toHaveBeenCalled();
  expect(f.app.onSelectedPending.mock.calls.at(-1)).toEqual([true, rain]);
  f.raster.callbacks().beforeReveal(rain);
  expect(f.app.beforeReveal).toHaveBeenCalledWith(rain);
});

it('keeps the lift map after a memory or network failure', () => {
  const f = fixture();
  f.router.select(f.v4, 'usable-lift-msl', f.frame);
  f.lift.stub.lastFailure = 'transient';
  f.lift.emit({ replacementFailed: true });
  expect(f.log.filter(line => line.startsWith('raster.select'))).toEqual([]);
  expect(f.states.at(-1)?.replacementFailed).toBe(true);
  f.router.select(f.v4, 'usable-lift-msl', f.frame);
  expect(f.log.at(-1)).toBe(`lift.select usable-lift-msl ${f.frame}`);
});

it('never falls back or retires on a replayed failure', () => {
  const f = fixture(), rain = { build: f.v4, layer: 'precip-rate' as const, frame: f.frame };
  f.router.select(f.v4, 'usable-lift-msl', f.frame);
  f.lift.stub.lastFailure = 'frame';
  f.lift.emit({ replacementFailed: true });
  f.raster.emit({ displayed: rain, requested: rain });
  f.router.select(f.v4, 'precip-rate', f.frame);
  // Another frame goes back to the lift map, whose latest state is the old failure.
  f.router.select(f.v4, 'usable-lift-msl', f.v4.manifest.frames[1]!.id);
  expect(f.log.at(-1)).toBe(`lift.select usable-lift-msl ${f.v4.manifest.frames[1]!.id}`);
  expect(f.log).not.toContain('raster.clear');
  expect(f.states.at(-1)?.displayed).toBe(rain);
});

it('draws day previews of the selected build from the surface on screen and re-sends the intent on a switch', () => {
  const f = fixture(), other = f.v4.manifest.frames[1]!.id;
  f.router.preferPreviewFrames([other]);
  f.router.select(f.v4, 'usable-lift-msl', f.frame);
  expect(f.lift.stub.preferPreviewFrames).toHaveBeenLastCalledWith([other], 1);
  f.lift.stub.lastFailure = 'frame';
  f.lift.emit({ replacementFailed: true });
  const context = {} as CanvasRenderingContext2D;
  f.router.drawPreview(f.v4, 'usable-lift-msl', other, context, 4, 4);
  expect(f.raster.stub.drawPreview).toHaveBeenCalled();
  expect(f.lift.stub.drawPreview).not.toHaveBeenCalled();
  f.router.select(f.v4, 'usable-lift-msl', other);
  f.router.drawPreview(f.v4, 'usable-lift-msl', f.frame, context, 4, 4);
  expect(f.lift.stub.drawPreview).toHaveBeenCalledTimes(1);
  expect(f.lift.stub.preferPreviewFrames).toHaveBeenLastCalledWith([other], 1);
});

it('gives a lift map coming back from a hold its intent before the select', () => {
  const f = fixture(), other = f.v4.manifest.frames[1]!.id;
  f.lift.stub.preferPreviewFrames.mockImplementation((frames: readonly string[]) => f.log.push(`lift.intent ${frames.join(',')}`));
  f.router.select(f.v4, 'precip-rate', f.frame);
  f.router.preferPreviewFrames([other]);
  f.router.select(f.v4, 'usable-lift-msl', f.frame);
  expect(f.log.slice(-2)).toEqual([`lift.intent ${other}`, `lift.select usable-lift-msl ${f.frame}`]);
});

it('keeps a layer without raster tiles on the numeric map, even when it cannot draw it there', () => {
  const f = fixture(), climb = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity'] });
  climb.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
  const older = fixtureBuild({ layers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity'] });
  expect(climb.templates['thermal-velocity']).toBeUndefined();
  f.router.select(climb, 'thermal-velocity', f.frame);
  expect(f.log.at(-1)).toBe(`lift.select thermal-velocity ${f.frame}`);
  // A frame the numeric map cannot load reports the failure there: the raster has nothing to draw.
  f.lift.stub.lastFailure = 'frame';
  f.lift.emit({ replacementFailed: true, requested: { build: climb, layer: 'thermal-velocity', frame: f.frame } });
  expect(f.states.at(-1)).toMatchObject({ replacementFailed: true });
  expect(f.log.filter(line => line.startsWith('raster.select'))).toEqual([]);
  f.router.select(older, 'thermal-velocity', f.frame);
  expect(f.router.targetFor(older, 'thermal-velocity')).toBe('lift');
  // Lift layers on builds without map-data still draw from the raster.
  expect(f.router.targetFor(older, 'usable-lift-msl')).toBe('raster');
});

it('draws Lift of a build with no raster artifacts on the lift map, and reports its failures there', () => {
  const f = fixture(), free = rasterFreeBuild();
  expect(free.templates).toEqual({});
  for (const layer of ['usable-lift-msl', 'usable-lift-agl'] as const) {
    expect(f.router.targetFor(free, layer)).toBe('lift');
    f.router.select(free, layer, f.frame);
    expect(f.log.at(-1)).toBe(`lift.select ${layer} ${f.frame}`);
  }
  // A frame, the whole build or the device failing leaves the failure on screen: there is no raster to fall back to.
  f.lift.stub.lastFailure = 'frame';
  f.lift.emit({ replacementFailed: true, requested: { build: free, layer: 'usable-lift-agl', frame: f.frame } });
  f.lift.unavailable.add(free.manifest.buildId);
  (f.lift.stub as typeof f.lift.stub & { deviceUnavailable?: boolean }).deviceUnavailable = true;
  expect(() => f.lift.emit({ replacementFailed: true, requested: { build: free, layer: 'usable-lift-agl', frame: f.frame } })).not.toThrow();
  expect(f.states.at(-1)).toMatchObject({ replacementFailed: true });
  expect(f.log.filter(line => line.startsWith('raster.select'))).toEqual([]);
  expect(f.app.onRasterFallback).not.toHaveBeenCalled();
  expect(f.app.onDeviceUnavailable).toHaveBeenCalledOnce();
});

it('loads nothing while the Field is hidden, and selects the latest hour when it shows again', () => {
  const f = fixture(), [f0, f1] = [f.frame, f.v4.manifest.frames[1]!.id], view = (liftVisible: boolean) => ({ liftVisible, peeking: false }) as never;
  const shown = { build: f.v4, layer: 'usable-lift-msl' as const, frame: f0 };
  f.router.select(f.v4, 'usable-lift-msl', f0);
  f.lift.emit({ displayed: shown, requested: shown });
  f.router.update(view(false));
  expect(f.log.at(-1)).toBe('lift.hold');
  expect(f.states.at(-1)).toEqual(emptyOverlay);
  expect(f.app.onSelectedPending).toHaveBeenLastCalledWith(false, null);
  f.log.length = 0; f.lift.stub.preferPreviewFrames.mockClear();
  f.router.select(f.v4, 'usable-lift-msl', f1);
  f.router.prepare('usable-lift-msl', f0);
  f.router.preferPreviewFrames([f1, f0]);
  f.lift.callbacks().beforeReveal(shown);
  f.lift.callbacks().onSelectedPending(true, shown);
  f.lift.emit({ displayed: shown, requested: shown });
  expect(f.log).toEqual([]);
  expect(f.lift.stub.prepare).not.toHaveBeenCalled();
  expect(f.lift.stub.preferPreviewFrames).not.toHaveBeenCalled();
  expect(f.app.beforeReveal).not.toHaveBeenCalled();
  expect(f.app.onSelectedPending).toHaveBeenLastCalledWith(false, null);
  expect(f.states.at(-1)).toEqual(emptyOverlay);
  // Peeking is not hidden.
  f.router.update({ liftVisible: true, peeking: true } as never);
  expect(f.log).toEqual([`lift.select usable-lift-msl ${f1}`]);
  expect(f.app.onSelectedPending).toHaveBeenLastCalledWith(true, shown);
  expect(f.states.at(-1)?.displayed).toBe(shown);
});

it('lets the raster go while the Field is hidden', () => {
  const f = fixture();
  f.router.select(f.v4, 'precip-rate', f.frame);
  f.router.update({ liftVisible: false, peeking: false } as never);
  expect(f.log.at(-1)).toBe('raster.clear');
  f.router.update({ liftVisible: true, peeking: false } as never);
  expect(f.log.at(-1)).toBe(`raster.select precip-rate ${f.frame}`);
});
