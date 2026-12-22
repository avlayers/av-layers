import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { createPreparationBudget } from '@av/client';
import type { WindDataCache } from '@av/client/wind';
import { renderedFrames } from '@av/contracts/publication';
import { fixtureBuild } from '~tests/forecast-fixture';
import type { LiftSurface } from '../channels/lift-surface';
import type { WindHeight } from '../features/wind/wind-model';
import { createPreviewStore } from '../stores/app-store';
import { createStartup } from './startup';
import { frameIntent } from './frame-intent';
import { WIND_FRAME_PREPARED_BYTES } from './memory-budget';

const wind = vi.hoisted(() => ({
  loads: [] as string[],
  loadGate: null as ((frame: string) => Promise<void> | null) | null,
  sources: [] as Array<{ isOverview: boolean; frame: string; horizon: number | undefined; signal: AbortSignal | undefined; hasHeight: ReturnType<typeof vi.fn>; sample: ReturnType<typeof vi.fn>; groundAt: ReturnType<typeof vi.fn> }>
}));

vi.mock('@av/client/wind', async importOriginal => {
  const actual = await importOriginal<typeof import('@av/client/wind')>();
  type WindRef = import('@av/client/wind').WindReference;
  const key = (height: WindHeight, ref: WindRef = 'agl') => typeof height === 'number' ? `${ref}:${height}` : String(height);
  return {
    ...actual,
    WindDataSource: class {
      isOverview = false;
      readonly overviewStride = null;
      readonly admitted = undefined;
      readonly horizon: number | undefined;
      signal: AbortSignal | undefined;
      frame = '';
      readonly prepared = new Set<string>();
      constructor(_baseUrl?: string, options?: { horizon?: number }) { this.horizon = options?.horizon; wind.sources.push(this); }
      readonly load = vi.fn(async (request?: { frame?: string; signal?: AbortSignal }) => {
        this.frame = request?.frame ?? '';
        this.signal = request?.signal;
        wind.loads.push(this.frame);
        const gate = wind.loadGate?.(this.frame);
        if (gate) await gate;
        return 'ready' as const;
      });
      readonly dispose = vi.fn();
      readonly groundAt = vi.fn(() => 620);
      readonly hasHeight = vi.fn(() => true);
      readonly sample = vi.fn((_lat: number, _lon: number, height: WindHeight, reference: WindRef = 'agl') => ({
        u: reference === 'msl' ? 10 : 3,
        v: reference === 'msl' ? 0 : 4,
        status: 'valid' as const,
        height,
        reference
      }));
      readonly sampleRender = vi.fn((lat: number, lon: number, height: WindHeight, reference: WindRef = 'agl') => this.sample(lat, lon, height, reference));
      readonly prepare = vi.fn((height: WindHeight, _size?: number, reference: WindRef = 'agl') => {
        const k = key(height, reference);
        this.prepared.add(k);
        return { bounds: [0, 0, 1, 1] as [number, number, number, number], data: new Uint8Array(4), size: 1, height, key: `p:${this.frame}:${k}` };
      });
      readonly prepareAsync = async (height: WindHeight, options?: { reference?: WindRef }) => this.prepare(height, undefined, options?.reference ?? 'agl');
      readonly hasPrepared = (height: WindHeight, _size?: number, reference: WindRef = 'agl') => this.prepared.has(key(height, reference));
      readonly hasField = (height: WindHeight, reference: WindRef = 'agl') => this.prepared.has(key(height, reference));
      readonly field = (height: WindHeight, reference: WindRef = 'agl') => ({ sample: () => ({ u: 1, v: 2, status: 0, height, reference }) });
      readonly memoryUsage = () => ({ preparedBytes: 0, fieldSamplerBytes: 0, numericBytes: 0, horizonNumericRemaining: 0 });
    }
  };
});

vi.mock('../features/wind/wind-overlay', () => ({
  WindOverlay: class {
    install = vi.fn();
    setField = vi.fn();
    setPrepared = vi.fn();
    clear = vi.fn();
    relievePressure = vi.fn(() => false);
    destroy = vi.fn();
  }
}));

import { createWindWiring } from './wind-wiring';

const opened: Array<{ session: { destroy(): void } }> = [];
afterEach(() => {
  for (const wiring of opened.splice(0)) { wiring.session.destroy(); }
  wind.loads.length = 0; wind.sources.length = 0; wind.loadGate = null;
});

const until = (check: () => void) => vi.waitFor(check, { interval: 1, timeout: 5_000 });

function fortyFrameBuild() {
  const build = fixtureBuild({ buildId: `20260101T000000Z-${'a'.repeat(36)}` });
  (build as { expiresAtMs: number }).expiresAtMs = Date.now() + 86_400_000;
  (build.manifest as unknown as { mapData: { sha256: string; bytes: number } }).mapData = { sha256: 'a', bytes: 1 };
  const first = build.manifest.frames[0]!;
  while (build.manifest.frames.length < 40) {
    const index = build.manifest.frames.length;
    build.manifest.frames.push({ ...first, id: `horizon-${index}`, validTime: new Date(Date.parse(first.validTime) + index * 3_600_000).toISOString() });
  }
  return build;
}

function harness() {
  const build = fortyFrameBuild();
  const frames = renderedFrames(build.manifest).map(frame => frame.id);
  const base = createStartup('', null).initial;
  const store = createPreviewStore({
    ...base, intent: { ...base.intent, fixedWindHeight: 500 }, wind: { ...base.wind, supported: true },
    forecast: { ...base.forecast, build, selectedFrame: frames[0]!, mapReady: true }
  });
  let shownHour: { build: typeof build; frame: string } | null = { build, frame: frames[0]! };
  const raster = {
    setWindActive: vi.fn(),
    refresh: vi.fn(),
    relievePressure: vi.fn(() => false)
  } as unknown as LiftSurface;
  const map = {
    getCenter: () => ({ lat: 40.2, lng: 44.5 }), getZoom: () => 5,
    getBounds: () => ({ getWest: () => 44.27798057856188, getEast: () => 44.72201942143812, getSouth: () => 40.104612670852696, getNorth: () => 40.29538732914732 })
  } as unknown as MapLibreMap;
  const cache = { isBuildUnavailable: () => false, allocatedBytes: 0, clear: vi.fn() } as unknown as WindDataCache;
  const preparationChanged = vi.fn(), saved = vi.fn(), writeUrl = vi.fn();
  const wiring = createWindWiring({
    map, store,
    preferences: { setWind: saved } as unknown as Parameters<typeof createWindWiring>[0]['preferences'],
    apiBaseUrl: 'https://api.test', lowMemory: false,
    scheduler: { fetch: vi.fn() as unknown as typeof fetch },
    cache, budget: createPreparationBudget(256 * 1024 * 1024),
    raster: () => raster,
    shownHour: () => shownHour,
    selectedPending: vi.fn(),
    syncChannels: vi.fn(),
    preparationChanged,
    pointWindChanged: vi.fn(),
    writeUrl,
    destroyed: () => false,
    aborted: () => false
  });
  opened.push(wiring);
  return {
    wiring, build, frames, store, raster, preparationChanged, saved, writeUrl,
    selectFrame(frame: string) {
      store.writer.forecast({ selectedFrame: frame });
      shownHour = { build, frame };
    }
  };
}

const stubConnection = (init: { saveData?: boolean; effectiveType?: string }) => {
  const connection = Object.assign(new EventTarget(), { saveData: false, effectiveType: '4g', ...init });
  vi.stubGlobal('navigator', { connection });
  return connection;
};

describe('wind wiring horizon readiness and protected bytes', () => {
  it.each([
    { label: 'Save-Data', init: { saveData: true, effectiveType: '4g' } },
    { label: '2G', init: { saveData: false, effectiveType: '2g' } }
  ])('settles allReady() and protectedBytes() against the 2-frame window on $label and loads frame 25 immediately on jump', async ({ init }) => {
    stubConnection(init);
    const { wiring, frames, raster, selectFrame } = harness();
    const intent = frameIntent(frames, frames[0]!, 1, [frames[12]!, frames[24]!], true);
    wiring.session.preferFrames(intent.frames, intent.near);

    // Before frames load, protectedBytes reflects only 2 frames (not 40).
    expect(wiring.protectedBytes()).toBeLessThan(32 * 1024 * 1024 + 4 * WIND_FRAME_PREPARED_BYTES);

    wiring.session.update();
    await until(() => expect(wiring.readyFrames()?.size).toBe(2));
    await until(() => expect(wiring.protectedBytes()).toBe(0));
    await until(() => expect(raster.refresh).toHaveBeenCalledTimes(1));
    expect(new Set(wind.loads)).toEqual(new Set(frames.slice(0, 2)));

    // Jumping directly to frame 25 loads and displays frame 25 immediately and settles against [25, 26].
    selectFrame(frames[25]!);
    const jumpIntent = frameIntent(frames, frames[25]!, 1, [], true);
    wiring.session.preferFrames(jumpIntent.frames, jumpIntent.near);
    wiring.session.update();
    await until(() => expect(wiring.session.installed).toMatchObject({ frame: frames[25]!, height: 'surface' }));
    await until(() => expect(wiring.protectedBytes()).toBe(0));
    expect(wiring.readyFrames()?.has(frames[25]!)).toBe(true);
    expect(wiring.readyFrames()?.has(frames[26]!)).toBe(true);
    expect(wind.loads).not.toContain(frames[27]!);
  });

  it('follows a drag live and saves the height and writes the URL once, at its end', () => {
    const f = harness(), state = { style: 'trails', visible: true, paused: false } as const;
    for (const height of [500, 1000, 1500]) f.wiring.set({ ...state, height }, 'live');
    expect(f.store.view.intent.value.windHeight).toBe(1500);
    expect([f.saved.mock.calls.length, f.writeUrl.mock.calls.length]).toEqual([0, 0]);
    f.wiring.set({ ...state, height: 1500 });
    expect([f.saved.mock.calls.length, f.writeUrl.mock.calls.length]).toEqual([1, 1]);
  });

  it('keeps bounded intent protection on 4G and re-evaluates readiness when connection toggles', async () => {
    const connection = stubConnection({ saveData: false, effectiveType: '4g' });
    const { wiring, frames, raster } = harness();
    const intent = frameIntent(frames, frames[0]!, 1, [frames[12]!, frames[24]!], false, true);
    const expectedCount = intent.near;
    wiring.session.preferFrames(intent.frames, intent.near);

    // Hold frames beyond the first two in-flight so we can inspect intermediate 4G protection and toggle to Save-Data.
    const releases = new Map<string, () => void>();
    wind.loadGate = frame => frame === frames[0] || frame === frames[1] ? null : new Promise<void>(resolve => { releases.set(frame, resolve); });

    wiring.session.update();
    await until(() => expect(wiring.readyFrames()?.size).toBe(2));
    await until(() => expect(releases.size).toBeGreaterThan(0));
    // Under 4G, remaining intent frames are still missing so protectedBytes is non-zero and allReady has not settled.
    expect(wiring.protectedBytes()).toBeGreaterThan(0);
    expect(raster.refresh).not.toHaveBeenCalled();

    // Entering Save-Data aborts distant in-flight loads and settles allReady() / protectedBytes() against the 2 ready frames.
    connection.saveData = true;
    connection.dispatchEvent(new Event('change'));
    await until(() => expect(wiring.protectedBytes()).toBe(0));
    await until(() => expect(raster.refresh).toHaveBeenCalledTimes(1));
    for (const release of releases.values()) release();

    // Leaving Save-Data resumes bounded intent warming and settles protectedBytes() once all intent frames are ready.
    wind.loadGate = null;
    connection.saveData = false;
    connection.dispatchEvent(new Event('change'));
    expect(wiring.protectedBytes()).toBeGreaterThan(0);
    await until(() => expect(wiring.readyFrames()?.size).toBe(expectedCount));
    await until(() => expect(wiring.protectedBytes()).toBe(0));
    await until(() => expect(raster.refresh).toHaveBeenCalledTimes(3));
  });

  it('pins lee-rotor aloft sampling (750 m) strictly to AGL even when map wind reference is MSL', async () => {
    stubConnection({ saveData: true, effectiveType: '4g' });
    const { wiring, store, frames } = harness();
    const intent = frameIntent(frames, frames[0]!, 1, [], true);
    wiring.session.preferFrames(intent.frames, intent.near);
    store.writer.intent({ reference: 'msl', windHeight: 2500, fixedMslWindHeight: 2500 });
    wiring.setReference('msl', 'agl', 2500);
    await until(() => expect(wiring.session.installed).toMatchObject({ frame: frames[0]!, height: 2500, reference: 'msl' }));

    expect(wiring.groundAt(40.2, 44.5)).toBe(620);

    const point = wiring.pointWind()!;
    expect(point.sample(40.2, 44.5)).toMatchObject({ u: 10, v: 0, height: 2500, reference: 'msl' });
    // Lee-rotor aloft wind MUST read 750 m AGL (u=3, v=4 -> 5 m/s), never 750 m MSL!
    expect(point.aloft?.(40.2, 44.5)).toMatchObject({ mps: 5 });

    const launch = wiring.launchWind()!;
    expect(launch.sample(40.2, 44.5, 'surface')).toMatchObject({ mps: 5 });
    expect(launch.sample(40.2, 44.5, 750)).toMatchObject({ mps: 5 });
    expect(wind.sources[0]!.sample).toHaveBeenCalledWith(40.2, 44.5, 750, 'agl');
  });

  it('omits pointWind().aloft until 750 m AGL is loaded, then returns sampled wind or null on invalid sample', async () => {
    stubConnection({ saveData: true, effectiveType: '4g' });
    const { wiring, frames } = harness();
    const intent = frameIntent(frames, frames[0]!, 1, [], true);
    wiring.session.preferFrames(intent.frames, intent.near);
    wiring.session.update();
    await until(() => expect(wiring.session.installed).toMatchObject({ frame: frames[0]!, height: 'surface' }));

    const source = wind.sources[0]!;
    // (a) 750 m AGL not loaded yet -> pointWind().aloft is undefined so point-session falls back to frame.profile.
    source.hasHeight.mockReturnValue(false);
    expect(wiring.pointWind()?.aloft).toBeUndefined();

    // (b) 750 m AGL loaded -> fresh pointWind().aloft returns the sampled bilinear wind.
    source.hasHeight.mockReturnValue(true);
    const loaded = wiring.pointWind()!;
    expect(loaded.aloft?.(40.2, 44.5)).toEqual({ mps: 5, fromDeg: expect.any(Number) });

    // (c) 750 m AGL loaded but sample is non-valid -> aloft() returns null.
    source.sample.mockReturnValueOnce({ u: null, v: null, status: 'unavailable' });
    expect(loaded.aloft?.(40.2, 44.5)).toBeNull();

    // (d) Overview source withholds pointWind().aloft (area average) while launchWind() still samples 750 m AGL for map marks.
    source.isOverview = true;
    expect(wiring.pointWind()?.aloft).toBeUndefined();
    expect(wiring.launchWind()?.sample(40.2, 44.5, 750)).toMatchObject({ mps: 5 });
  });
});
