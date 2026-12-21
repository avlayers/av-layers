import { expect, it, vi } from 'vitest';
import type { PinnedBuild } from '@av/client';
import { fixtureBuild } from '~tests/forecast-fixture';
import type { LiftMapOverlay } from '../features/lift-map/lift-map-overlay';
import type { OverlayState } from '../channels/overlay-state';
import { emptyOverlay } from '../stores/app-store';
import { LiftRouter, type SurfaceCallbacks } from './lift-router';


function surface(name: string, log: string[]) {
  let sink: SurfaceCallbacks | null = null;
  const stub = {
    select: vi.fn((build: PinnedBuild, layer: string, frame: string) => log.push(`${name}.select ${layer} ${frame}`)),
    isPrepared: vi.fn(() => false), prepare: vi.fn(), preferPreviewFrames: vi.fn(),
    refresh: vi.fn(), setOpacity: vi.fn(), setTheme: vi.fn(), setWindActive: vi.fn(), relievePressure: vi.fn(() => false),
    update: vi.fn(), clear: vi.fn(() => log.push(`${name}.clear`)), destroy: vi.fn(), hold: vi.fn(() => log.push(`${name}.hold`)),
  };
  return { stub, bind: (next: SurfaceCallbacks) => { sink = next; return stub; }, emit: (state: Partial<OverlayState>) => sink!.onState({ ...emptyOverlay, ...state }), callbacks: () => sink! };
}

function fixture() {
  const log: string[] = [], states: OverlayState[] = [];
  const lift = surface('lift', log);
  const app = { onState: (state: OverlayState) => { states.push(state); }, beforeReveal: vi.fn(), onSelectedPending: vi.fn(), onFallback: vi.fn(), onDeviceUnavailable: vi.fn() };
  const router = new LiftRouter(app, callbacks => lift.bind(callbacks) as unknown as LiftMapOverlay);
  const v4 = fixtureBuild(); v4.manifest.mapData = { sha256: 'a'.repeat(64), bytes: 1 };
  return { router, app, lift, log, states, v4, frame: v4.manifest.frames[0]!.id };
}

it('reports a device where neither GPU nor CPU draws the numeric map once per page, with scope cpu', () => {
  const f = fixture(), stub = f.lift.stub as typeof f.lift.stub & { deviceUnavailable?: boolean };
  f.router.select(f.v4, 'usable-lift-msl', f.frame);
  stub.deviceUnavailable = true;
  f.lift.emit({ replacementFailed: true, requested: { build: f.v4, layer: 'usable-lift-msl', frame: f.frame } });
  const next = fixtureBuild(); next.manifest.mapData = { sha256: 'b'.repeat(64), bytes: 1 };
  f.router.select(next, 'usable-lift-msl', f.frame);
  f.lift.emit({ replacementFailed: true, requested: { build: next, layer: 'usable-lift-msl', frame: f.frame } });
  expect(f.app.onFallback.mock.calls).toEqual([[f.v4, 'usable-lift-msl', 'cpu']]);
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
