import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Map as MapLibreMap } from 'maplibre-gl';
import { createPreparationBudget } from '@av/client';
import type { WindDataCache } from '@av/client/wind';
import { renderedFrames } from '@av/contracts/publication';
import { fixtureBuild } from '../../../../tests/forecast-fixture';
import type { LiftSurface } from '../channels/lift-surface';
import type { WindHeight } from '../features/wind/wind-model';
import { createPreviewStore, emptyOverlay } from '../stores/app-store';
import { frameIntent } from './frame-intent';
import { WIND_FRAME_PREPARED_BYTES } from './memory-budget';

const wind = vi.hoisted(() => ({
  loads: [] as string[],
  loadGate: null as ((frame: string) => Promise<void> | null) | null,
  sources: [] as Array<{ frame: string; horizon: number | undefined; signal: AbortSignal | undefined }>
}));

vi.mock('@av/client/wind', async importOriginal => {
  const actual = await importOriginal<typeof import('@av/client/wind')>();
  return {
    ...actual,
    WindDataSource: class {
      readonly isOverview = false;
      readonly overviewStride = null;
      readonly admitted = undefined;
      readonly horizon: number | undefined;
      signal: AbortSignal | undefined;
      frame = '';
      readonly prepared = new Set<WindHeight>();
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
      readonly sample = vi.fn((_lat: number, _lon: number, height: WindHeight) => ({ u: 1, v: 2, status: 'valid' as const, height }));
      readonly prepare = vi.fn((height: WindHeight) => { this.prepared.add(height); return { bounds: [0, 0, 1, 1] as [number, number, number, number], data: new Uint8Array(4), size: 1, height, key: `p:${this.frame}:${height}` }; });
      readonly prepareAsync = async (height: WindHeight) => this.prepare(height);
      readonly hasPrepared = (height: WindHeight) => this.prepared.has(height);
      readonly hasField = (height: WindHeight) => this.prepared.has(height);
      readonly field = (height: WindHeight) => ({ sample: () => ({ u: 1, v: 2, status: 0, height }) });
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

const opened: Array<{ session: { destroy(): void }; destroyControls(): void }> = [];
afterEach(() => {
  for (const wiring of opened.splice(0)) { wiring.destroyControls(); wiring.session.destroy(); }
  wind.loads.length = 0; wind.sources.length = 0; wind.loadGate = null;
  vi.unstubAllGlobals();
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
  const store = createPreviewStore({
    intent: {
      model: 'auto', reference: 'agl', customLayer: null, opacityChoices: {}, units: 'metric',
      windStyle: 'trails', windVisible: true, windPaused: false, windHeight: 'surface', fixedWindHeight: 500,
      pointHorizon: 'day', requestedTime: null
    },
    forecast: { build, selectedFrame: frames[0]!, pendingModel: null, resolving: false, expired: false, mapReady: true, mapFailed: false, layers: [], timeZone: 'UTC', mapCenter: null },
    overlay: emptyOverlay,
    wind: { status: 'unavailable', overview: false, displayed: false, supported: true },
    point: { open: false, location: '', busy: false, status: '', wind: '' },
    location: { message: '', detail: '', busy: false },
    notices: { error: '', horizon: '', hint: '', freshness: '', runAge: '', newRun: '', newRunState: 'offered', skyStatus: {}, cloudNote: '', scaleWidth: 0, scaleText: '', airspaceFar: false, basemapDown: false }
  });
  let shownHour: { build: typeof build; frame: string } | null = { build, frame: frames[0]! };
  const raster = {
    setWindActive: vi.fn(),
    refresh: vi.fn(),
    relievePressure: vi.fn(() => false)
  } as unknown as LiftSurface;
  const map = {
    getZoom: () => 5,
    getBounds: () => ({ getWest: () => 44.27798057856188, getEast: () => 44.72201942143812, getSouth: () => 40.104612670852696, getNorth: () => 40.29538732914732 })
  } as unknown as MapLibreMap;
  const root = { querySelector: () => null } as unknown as HTMLElement;
  const cache = { isBuildUnavailable: () => false, allocatedBytes: 0, clear: vi.fn() } as unknown as WindDataCache;
  const preparationChanged = vi.fn();
  const wiring = createWindWiring({
    root, map, store,
    preferences: { setWind: vi.fn() } as unknown as Parameters<typeof createWindWiring>[0]['preferences'],
    apiBaseUrl: 'https://api.test', lowMemory: false,
    scheduler: { fetch: vi.fn() as unknown as typeof fetch },
    cache, budget: createPreparationBudget(256 * 1024 * 1024),
    raster: () => raster,
    shownHour: () => shownHour,
    selectedPending: vi.fn(),
    syncChannels: vi.fn(),
    preparationChanged,
    pointWindChanged: vi.fn(),
    writeUrl: vi.fn(),
    destroyed: () => false,
    aborted: () => false
  });
  opened.push(wiring);
  return {
    wiring, build, frames, store, raster, preparationChanged,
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

  it('keeps 40-frame protection on 4G and re-evaluates readiness when connection toggles', async () => {
    const connection = stubConnection({ saveData: false, effectiveType: '4g' });
    const { wiring, frames, raster } = harness();
    const intent = frameIntent(frames, frames[0]!, 1, [frames[12]!, frames[24]!], false);
    wiring.session.preferFrames(intent.frames, intent.near);

    // Hold frames 2..39 in-flight so we can inspect intermediate 4G protection and toggle to Save-Data.
    const releases = new Map<string, () => void>();
    wind.loadGate = frame => frame === frames[0] || frame === frames[1] ? null : new Promise<void>(resolve => { releases.set(frame, resolve); });

    wiring.session.update();
    await until(() => expect(wiring.readyFrames()?.size).toBe(2));
    await until(() => expect(releases.size).toBeGreaterThan(0));
    // Under 4G, 38 frames are still missing so protectedBytes is non-zero and allReady has not settled.
    expect(wiring.protectedBytes()).toBeGreaterThan(0);
    expect(raster.refresh).not.toHaveBeenCalled();

    // Entering Save-Data aborts distant in-flight loads and settles allReady() / protectedBytes() against the 2 ready frames.
    connection.saveData = true;
    connection.dispatchEvent(new Event('change'));
    await until(() => expect(wiring.protectedBytes()).toBe(0));
    await until(() => expect(raster.refresh).toHaveBeenCalledTimes(1));
    for (const release of releases.values()) release();

    // Leaving Save-Data resumes full 40-frame warming and settles protectedBytes() once all 40 frames are ready.
    wind.loadGate = null;
    connection.saveData = false;
    connection.dispatchEvent(new Event('change'));
    expect(wiring.protectedBytes()).toBeGreaterThan(0);
    await until(() => expect(wiring.readyFrames()?.size).toBe(40));
    await until(() => expect(wiring.protectedBytes()).toBe(0));
    await until(() => expect(raster.refresh).toHaveBeenCalledTimes(3));
  });
});
