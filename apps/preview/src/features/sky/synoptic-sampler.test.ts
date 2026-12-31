import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ApiClient, PinnedBuild } from '@av/client';
import { STATUS_VALID } from '@av/contracts/layers';
import { fixtureBuild } from '~tests/forecast-fixture';
import { distanceM } from '../map/mercator';
import { buildIsobarGeoJson } from './isobars';
import { pilotHorizonFrameOrder, scaleAdaptiveSampleBox, synopticFieldCoversView, SynopticSampler } from './synoptic-sampler';

const build = { manifest: { buildId: 'b1', layers: ['cloud-cover-total', 'cloud-cover-low'], frames: [], descriptors: {} }, expiresAtMs: Date.now() + 60_000 } as unknown as PinnedBuild;

function sampler(cells: (index: number) => Record<string, { status: string; value: number | null }>) {
  const api = {
    samples: async (_build: PinnedBuild, request: { points: unknown[] }) => ({
      points: request.points.map((_p, i) => ({ sample: { frames: [{ id: 'f0', layers: cells(i) }] } }))
    })
  } as unknown as ApiClient;
  return new SynopticSampler(api);
}
const view = { west: 40, south: 35, east: 50, north: 45 };

interface SampleRequest { points: { lat: number; lon: number }[]; frames: readonly string[]; layers: readonly string[] }
/** A samples API answering every point and frame with `layers(request)`. */
function samplesApi(layers: (request: SampleRequest) => Record<string, { value: number | null; status?: string }>, onRequest = (_request: SampleRequest) => {}) {
  return { samples: vi.fn(async (_build: unknown, request: SampleRequest) => (onRequest(request), {
    points: request.points.map((_point, index) => ({ index, sample: { frames: request.frames.map(id => ({ id, layers: layers(request) })) } }))
  })) };
}

describe('SynopticSampler cloud cells', () => {
  it('fetches only visible synoptic channels and upgrades missing mslp-hpa in place without re-fetching clouds', async () => {
    // The fixture build expires at a fixed instant; pin the clock inside its lifetime.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-20T00:00:00Z'));
    onTestFinished(() => { vi.useRealTimers(); });
    const build = fixtureBuild({ mapFrameCount: 6, createdAt: '2026-11-18T00:00:00Z', expiresAt: '2026-11-25T00:00:00Z' });
    for (const layer of ['cloud-cover-total', 'cloud-cover-low', 'mslp-hpa'] as const) if (!build.manifest.layers.includes(layer)) build.manifest.layers.push(layer);
    const calls: { frames: readonly string[]; layers: readonly string[] }[] = [];
    const values = { 'cloud-cover-total': 65, 'cloud-cover-low': 40, 'mslp-hpa': 1016 };
    const sampler = new SynopticSampler(samplesApi(
      request => Object.fromEntries(request.layers.filter(layer => layer in values).map(layer => [layer, { value: values[layer as keyof typeof values] }])),
      request => calls.push({ frames: request.frames, layers: request.layers })) as never);
    const view = { west: 44.0, south: 39.8, east: 45.2, north: 40.8 };
    const frame0 = build.manifest.frames[0]!.id;

    // 1. Default state (Clouds on, Isobars off) requests only cloud layers.
    const cloudOnly = await sampler.load(build, frame0, view, { needClouds: true, needMslp: false });
    expect(cloudOnly).not.toBeNull();
    expect(cloudOnly!.hasClouds).toBe(true);
    expect(cloudOnly!.hasMslp).toBe(false);
    expect(calls[0]!.layers).toEqual(['cloud-cover-total', 'cloud-cover-low']);

    // 2. A local pan inside the padded box hits the cache with no request.
    const pannedView = { west: 44.15, south: 39.88, east: 45.35, north: 40.88 };
    expect(sampler.findCached(build, frame0, pannedView, { needClouds: true, needMslp: false })).toBe(cloudOnly);
    expect(calls).toHaveLength(1);

    // 3. Isobars on upgrades only mslp-hpa and keeps the cloud arrays.
    const upgraded = await sampler.load(build, frame0, view, { needClouds: true, needMslp: true });
    expect(upgraded).not.toBeNull();
    expect(upgraded!.hasClouds).toBe(true);
    expect(upgraded!.hasMslp).toBe(true);
    expect(upgraded!.total[0]).toBeCloseTo(0.65, 3);
    expect(upgraded!.mslp[0]).toBeCloseTo(1016, 3);
    expect(calls[1]!.layers).toEqual(['mslp-hpa']);

    // 4. The horizon warm batches several frames per request.
    sampler.preferFrames(build.manifest.frames.map(frame => frame.id));
    sampler.warmHorizon(build, frame0, view, { needClouds: true, needMslp: false });
    await vi.waitFor(() => expect(calls.length).toBeGreaterThan(2));
    expect(calls[2]!.frames.length).toBeGreaterThanOrEqual(2);
    sampler.dispose();

    // 5. Unavailable cloud cells stay NaN with hasClouds false, apart from a valid 0 % clear sky.
    const cloud = (value: number | null, status: string) => samplesApi(() => ({ 'cloud-cover-total': { value, status }, 'cloud-cover-low': { value, status } }));
    const unavailSampler = new SynopticSampler(cloud(null, 'unavailable') as never);
    const unavailField = await unavailSampler.load(build, frame0, view, { needClouds: true, needMslp: false });
    expect(unavailField).not.toBeNull();
    expect(unavailField!.hasClouds).toBe(false);
    expect(Number.isNaN(unavailField!.total[0]!)).toBe(true);
    expect(Number.isNaN(unavailField!.low[0]!)).toBe(true);
    unavailSampler.dispose();
    const clearSampler = new SynopticSampler(cloud(0, 'valid') as never);
    const clearField = await clearSampler.load(build, frame0, view, { needClouds: true, needMslp: false });
    expect(clearField!.hasClouds).toBe(true);
    expect(clearField!.total[0]).toBe(0);
    expect(clearField!.low[0]).toBe(0);
    clearSampler.dispose();
  });

  it('keeps valid total cloud when low cloud is unavailable, and leaves low unknown', async () => {
    const field = await sampler(() => ({ 'cloud-cover-total': { status: 'valid', value: 80 }, 'cloud-cover-low': { status: 'unavailable', value: null } })).load(build, 'f0', view);
    expect(field!.hasClouds).toBe(true);
    expect([...field!.total].every(v => Math.abs(v - 0.8) < 1e-6)).toBe(true);
    expect([...field!.low].every(Number.isNaN)).toBe(true);
  });

  it('marks unknown total cloud as unknown and the field as evaluated without clouds', async () => {
    const field = await sampler(() => ({ 'cloud-cover-total': { status: 'unavailable', value: null }, 'cloud-cover-low': { status: 'valid', value: 40 } })).load(build, 'f0', view);
    expect(field!.hasClouds).toBe(false);
    expect(field!.cloudsEvaluated).toBe(true);
    expect([...field!.total].every(Number.isNaN)).toBe(true);
  });
});

describe('SynopticSampler eviction', () => {
  it('resolves an evicted foreground load as undefined, never as a failure', async () => {
    const pending: (() => void)[] = [];
    const api = {
      samples: (_b: PinnedBuild, request: { points: unknown[] }) => new Promise(resolve => pending.push(() => resolve({
        points: request.points.map(() => ({ sample: { frames: [] } }))
      })))
    } as unknown as ApiClient;
    const sampler = new SynopticSampler(api);
    const first = sampler.load(build, 'f0', view);
    for (const frame of ['f1', 'f2', 'f3']) void sampler.load(build, frame, view);
    for (const resolve of pending) resolve();
    expect(await first).toBeUndefined();
  });
});

describe('SynopticSampler horizon order', () => {
  it('prioritizes +1..+8h scrub neighbors and multi-day same-hour jumps in pilotHorizonFrameOrder', () => {
    const frames = Array.from({ length: 24 }, (_, idx) => {
      const ts = new Date(Date.parse('2026-11-18T12:00:00Z') + idx * 3 * 3_600_000).toISOString();
      return { id: `f${String(idx).padStart(3, '0')}`, validTime: ts, intervalStart: ts, intervalEnd: ts };
    });
    const artifacts = frames.map(f => ({ frame: f.id, layer: 'usable-lift-agl', tilesKey: `t/${f.id}` }));
    const anchor = frames[0]!.id, order = pilotHorizonFrameOrder({ manifest: { frames, artifacts } } as unknown as PinnedBuild, anchor, false);
    expect(order).not.toContain(anchor);
    expect(order).toHaveLength(frames.length - 1);
    // Immediate scrub neighbors come first.
    expect(order[0]).toBe(frames[1]!.id);
    // Day +2 same-hour frame (index 16 = +48h) is promoted ahead of distant off-hour frames like index 11 (+33h).
    expect(order.indexOf(frames[16]!.id)).toBeLessThan(order.indexOf(frames[11]!.id));
  });

  it('stops after the scrub window and the next day\'s same hour when bounded', () => {
    const frames = Array.from({ length: 72 }, (_, idx) => {
      const ts = new Date(Date.parse('2026-11-18T12:00:00Z') + idx * 3_600_000).toISOString();
      return { id: `f${String(idx).padStart(3, '0')}`, validTime: ts, intervalStart: ts, intervalEnd: ts };
    });
    const order = pilotHorizonFrameOrder({ manifest: { frames, artifacts: [] } } as unknown as PinnedBuild, frames[30]!.id, true);
    expect(order).toEqual([31, 29, 32, 33, 28, 34, 35, 36, 37, 38, 54].map(idx => frames[idx]!.id));
  });

  it('warms frames in the app frame intent when it leads with the anchor', async () => {
    const frames = ['f0', 'f1', 'f2', 'f3'].map((id, hour) => ({ id, validTime: new Date(Date.UTC(2026, 0, 1, hour)).toISOString() }));
    const hinted = { ...build, manifest: { ...build.manifest, frames, mapFrameCount: 4, descriptors: { maxSampleValues: 1 } } } as unknown as PinnedBuild;
    const requested: string[] = [];
    const api = {
      samples: async (_build: PinnedBuild, request: { points: unknown[]; frames: string[] }) => {
        requested.push(...request.frames);
        return { points: request.points.map(() => ({ sample: { frames: request.frames.map(id => ({ id, layers: {} })) } })) };
      }
    } as unknown as ApiClient;
    const subject = new SynopticSampler(api);
    subject.preferFrames(['f0', 'f3', 'f1', 'f2']);
    subject.warmHorizon(hinted, 'f0', view, { needClouds: true });
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(requested).toEqual(['f3', 'f1', 'f2']);
  });
});

describe('SynopticSampler warming', () => {
  const frames = ['f0', 'f1', 'f2', 'f3', 'f4', 'f5'].map((id, hour) => ({ id, validTime: new Date(Date.UTC(2026, 0, 1, hour)).toISOString() }));
  const hinted = { ...build, manifest: { ...build.manifest, frames, mapFrameCount: 6, descriptors: { maxSampleValues: 1 } } } as unknown as PinnedBuild;
  function held() {
    const calls: { frames: string[]; signal: AbortSignal; resolve: () => void }[] = [];
    const api = {
      samples: (_b: PinnedBuild, request: { points: unknown[]; frames: string[]; signal: AbortSignal }) => new Promise(resolve => calls.push({
        frames: request.frames, signal: request.signal,
        resolve: () => resolve({ points: request.points.map(() => ({ sample: { frames: request.frames.map(id => ({ id, layers: { 'cloud-cover-total': { status: 'valid', value: 50 } } })) } })) })
      }))
    } as unknown as ApiClient;
    return { calls, subject: new SynopticSampler(api) };
  }
  const tick = () => new Promise(resolve => setTimeout(resolve, 0));

  it('keeps at most three hours in flight; a foreground miss or a new anchor neither aborts nor repeats them', async () => {
    const { calls, subject } = held();
    subject.preferFrames(['f0', 'f1', 'f2', 'f3', 'f4', 'f5']);
    subject.warmHorizon(hinted, 'f0', view, { needClouds: true });
    await tick();
    expect(calls.map(call => call.frames)).toEqual([['f1'], ['f2'], ['f3']]);
    void subject.load(hinted, 'f1', view, { needClouds: true });
    subject.preferFrames(['f1', 'f2', 'f3', 'f4', 'f5', 'f0']);
    subject.warmHorizon(hinted, 'f1', view, { needClouds: true });
    await tick();
    // The foreground read of f1, and no new warming until one finishes.
    expect(calls.map(call => call.frames)).toEqual([['f1'], ['f2'], ['f3'], ['f1']]);
    calls[0]!.resolve(); calls[3]!.resolve();
    await tick(); await tick();
    // The new plan's next hour; f2 and f3 are still on their way.
    expect(calls.map(call => call.frames).slice(4)).toEqual([['f4']]);
    expect(calls.some(call => call.signal.aborted)).toBe(false);
    for (const call of calls) call.resolve();
    await tick(); await tick();
    expect(calls.map(call => call.frames).slice(5)).toEqual([['f5'], ['f0']]);
    expect(subject.findCached(hinted, 'f3', view, { needClouds: true })?.hasClouds).toBe(true);
  });

  it('waits for the clock to settle instead of warming a stale or fallback horizon', () => {
    const { calls, subject } = held();
    subject.warmHorizon(hinted, 'f2', view, { needClouds: true });
    subject.preferFrames(['f0', 'f1']);
    expect(calls).toHaveLength(0);
    subject.preferFrames(['f2', 'f3']);
    expect(calls.map(c => c.frames)).toEqual([['f3']]);
    subject.preferFrames([]);
    expect(calls[0]!.signal.aborted).toBe(true);
  });

  it('holds nearby reads while stepping and aborts them immediately on a jump outside the window', async () => {
    const { calls, subject } = held();
    subject.preferFrames(['f0', 'f1', 'f2', 'f3', 'f4']);
    subject.warmHorizon(hinted, 'f0', view, { needClouds: true });
    subject.pauseWarming('f1');
    calls[0]!.resolve();
    await tick();
    expect(calls.map(c => c.signal.aborted)).toEqual([false, false, false]);
    subject.pauseWarming('f5');
    expect(calls.map(c => c.signal.aborted)).toEqual([false, true, true]);
  });

  it('drops obsolete batches, keeps overlap and lets only the new plan refill on reversal', async () => {
    const { calls, subject } = held();
    const paired = { ...hinted, manifest: { ...hinted.manifest, descriptors: { maxSampleValues: 192 } } } as unknown as PinnedBuild;
    subject.preferFrames(['f0', 'f1', 'f2', 'f3', 'f4']);
    subject.warmHorizon(paired, 'f0', view, { needClouds: true });
    const load = subject.load(paired, 'f1', view, { needClouds: true });
    subject.preferFrames(['f1', 'f2', 'f0']);
    subject.warmHorizon(paired, 'f1', view, { needClouds: true });
    expect(calls.map(c => c.frames)).toEqual([['f1', 'f2'], ['f3', 'f4'], ['f1'], ['f0']]);
    expect(calls.map(c => c.signal.aborted)).toEqual([false, true, false, false]);
    subject.preferFrames(['f0', 'f3', 'f4']);
    subject.warmHorizon(paired, 'f0', view, { needClouds: true });
    expect(calls.at(-1)!.frames).toEqual(['f3', 'f4']);
    for (const call of calls.slice(0, 4)) call.resolve();
    expect((await load)?.hasClouds).toBe(true);
    await tick();
    expect(subject.findCached(paired, 'f3', view)).toBeNull();
    expect(calls).toHaveLength(5);
    calls[4]!.resolve();
    await tick();
    expect(subject.findCached(paired, 'f3', view)?.hasClouds).toBe(true);
  });

  it('counts requests, not hours, against the limit', async () => {
    const { calls, subject } = held();
    const paired = { ...hinted, manifest: { ...hinted.manifest, descriptors: { maxSampleValues: 192 } } } as unknown as PinnedBuild;
    subject.preferFrames(['f0', 'f1', 'f2', 'f3', 'f4', 'f5']);
    subject.warmHorizon(paired, 'f0', view, { needClouds: true });
    await tick();
    expect(calls.map(call => call.frames)).toEqual([['f1', 'f2'], ['f3', 'f4'], ['f5']]);
  });

  it('does not ask again in one plan for an hour that failed', async () => {
    const asked: string[] = [];
    const api = { samples: async (_b: PinnedBuild, request: { frames: string[] }) => { asked.push(...request.frames); throw new Error('503'); } } as unknown as ApiClient;
    const subject = new SynopticSampler(api);
    subject.preferFrames(['f0', 'f1', 'f2']);
    subject.warmHorizon(hinted, 'f0', view, { needClouds: true });
    await tick(); await tick(); await tick();
    expect(asked).toEqual(['f1', 'f2']);
  });

  it('drops warming in flight when paused, for a moved view or a new build', async () => {
    const { calls, subject } = held();
    subject.preferFrames(['f0', 'f1']);
    subject.warmHorizon(hinted, 'f0', view, { needClouds: true });
    await tick();
    subject.pauseWarming();
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(call => call.signal.aborted)).toBe(true);
  });

  it('replans warming for mslp-hpa alone while retaining already-cached frames', async () => {
    const withMslp = {
      ...hinted,
      manifest: { ...hinted.manifest, layers: ['cloud-cover-total', 'cloud-cover-low', 'mslp-hpa'] }
    } as unknown as PinnedBuild;
    const calls: { frames: string[]; layers: string[]; signal: AbortSignal; resolve: () => void }[] = [];
    const api = {
      samples: (_b: PinnedBuild, request: { points: unknown[]; frames: string[]; layers: string[]; signal: AbortSignal }) => new Promise(resolve => calls.push({
        frames: request.frames,
        layers: request.layers,
        signal: request.signal,
        resolve: () => resolve({
          points: request.points.map(() => ({
            sample: {
              frames: request.frames.map(id => ({
                id,
                layers: {
                  ...(request.layers.includes('cloud-cover-total') ? { 'cloud-cover-total': { status: 'valid', value: 50 } } : {}),
                  ...(request.layers.includes('mslp-hpa') ? { 'mslp-hpa': { status: 'valid', value: 1016 } } : {})
                }
              }))
            }
          }))
        })
      }))
    } as unknown as ApiClient;
    const subject = new SynopticSampler(api);
    subject.preferFrames(['f0', 'f1', 'f2', 'f3', 'f4', 'f5']);
    subject.warmHorizon(withMslp, 'f0', view, { needClouds: true, needMslp: true });
    await tick();
    expect(calls.map(c => c.frames)).toEqual([['f1'], ['f2'], ['f3']]);
    expect(calls[0]!.layers).toEqual(['cloud-cover-total', 'cloud-cover-low', 'mslp-hpa']);

    // Land f1 in cache, then pause and replan for mslp-hpa alone (hiding clouds while isobars stays visible).
    calls[0]!.resolve();
    await tick();
    subject.pauseWarming();
    expect(calls.slice(1).every(c => c.signal.aborted)).toBe(true);
    expect(subject.findCached(withMslp, 'f1', view, { needClouds: false, needMslp: true })?.hasMslp).toBe(true);

    const beforeReplan = calls.length;
    subject.warmHorizon(withMslp, 'f0', view, { needClouds: false, needMslp: true });
    await tick();
    const replanned = calls.slice(beforeReplan);
    // f1 was retained in cache so pressure-only warming starts at f2 and asks only for mslp-hpa.
    expect(replanned.map(c => c.frames)).toEqual([['f2'], ['f3'], ['f4']]);
    expect(replanned.every(c => c.layers.length === 1 && c.layers[0] === 'mslp-hpa')).toBe(true);

    // Calling warmHorizon with no needed channels pauses warming and starts zero new calls.
    const beforeStop = calls.length;
    subject.warmHorizon(withMslp, 'f0', view, { needClouds: false, needMslp: false });
    for (const call of replanned) call.resolve();
    await tick(); await tick();
    expect(calls).toHaveLength(beforeStop);
    expect(replanned.every(c => c.signal.aborted)).toBe(true);
  });
});

describe('SynopticSampler pressure field', () => {
  function setup(published: boolean) {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-20T00:00:00Z'));
    onTestFinished(() => { vi.useRealTimers(); });
    const build = fixtureBuild({ mapFrameCount: 6, createdAt: '2026-11-18T00:00:00Z', expiresAt: '2026-11-25T00:00:00Z' });
    if (!build.manifest.layers.includes('mslp-hpa')) build.manifest.layers.push('mslp-hpa');
    const grid = build.manifest.surfaces.find(surface => surface.kind === 'native')!.grid as { width: number; height: number };
    const calls: SampleRequest[] = [], released: string[] = [];
    const api = samplesApi(() => ({ 'mslp-hpa': { value: 1000 } }), request => calls.push(request));
    const texels = grid.width * grid.height;
    const load = vi.fn(async ({ frame, layer }: { frame: string; layer: string }) => published ? {
      buildId: build.manifest.buildId, frame, layer, stride: 1, originX: 0, originY: 0, width: grid.width, height: grid.height, scale: 10, offset: 0,
      values: new Uint16Array(texels).fill(10132), flags: new Uint8Array(texels).fill(STATUS_VALID),
      bytes: 0, release: () => released.push(frame)
    } : 'unavailable' as const);
    return { build, calls, load, released, subject: new SynopticSampler(api as never, { load } as never) };
  }

  it('reads pressure from the published field and sends no samples request for it', async () => {
    const { build, calls, load, released, subject } = setup(true);
    const frame = build.manifest.frames[0]!.id;
    const field = await subject.load(build, frame, { west: 44, south: 39.8, east: 45.2, north: 40.8 }, { needClouds: false, needMslp: true });
    expect(calls).toHaveLength(0);
    expect(load).toHaveBeenCalledWith(expect.objectContaining({ layer: 'mslp-hpa', frame, priority: 'foreground' }));
    expect(field!.hasMslp).toBe(true);
    expect(field!.mslp.every(value => Math.abs(value - 1013.2) < 1e-3)).toBe(true);
    // The one coarse chunk that finds out whether the build publishes the field, then the read.
    expect(released).toEqual([frame, frame]);
  });

  it('falls back to samples for a build without the field', async () => {
    const { build, calls, subject } = setup(false);
    const field = await subject.load(build, build.manifest.frames[0]!.id, { west: 44, south: 39.8, east: 45.2, north: 40.8 }, { needClouds: false, needMslp: true });
    expect(calls.map(call => call.layers)).toEqual([['mslp-hpa']]);
    expect(field!.mslp[0]).toBe(1000);
  });

  it('falls back to samples where the field read fails, as offline where packs leave it out', async () => {
    const { build, calls, load, subject } = setup(true);
    load.mockRejectedValue(new TypeError('Failed to fetch'));
    const field = await subject.load(build, build.manifest.frames[0]!.id, { west: 44, south: 39.8, east: 45.2, north: 40.8 }, { needClouds: false, needMslp: true });
    expect(calls.map(call => call.layers)).toEqual([['mslp-hpa']]);
    expect(field!.mslp[0]).toBe(1000);
  });

  it('asks samples for pressure with the clouds of a build without a cover field, in one request', async () => {
    const { build, calls, load, subject } = setup(true);
    if (!build.manifest.layers.includes('cloud-cover-total')) build.manifest.layers.push('cloud-cover-total');
    await subject.load(build, build.manifest.frames[0]!.id, { west: 44, south: 39.8, east: 45.2, north: 40.8 }, { needClouds: true, needMslp: true });
    expect(load).not.toHaveBeenCalled();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.layers).toContain('mslp-hpa');
  });
});

describe('pressure lattice on wide views (#1990)', () => {
  const km = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => distanceM(a, b) / 1000;
  /** A low 600 km across at half depth (sigma 255 km), 8 hPa deep, on 1012 hPa: the 1008 isobar rings it only if a point lies within about 300 km of its centre. */
  const lowAt = (centre: { lat: number; lon: number }) => (point: { lat: number; lon: number }) => 1012 - 8 * Math.exp(-(km(point, centre) ** 2) / (2 * 255 ** 2));
  const lattice = (box: { west: number; east: number; south: number; north: number }, cols: number, rows: number) =>
    Array.from({ length: cols * rows }, (_, n) => ({ lat: box.north - (Math.floor(n / cols) / (rows - 1)) * (box.north - box.south), lon: box.west + ((n % cols) / (cols - 1)) * (box.east - box.west) }));
  /** A build on a 1° world grid whose pressure field (or `/samples`, without one) reads `pressure`. */
  function world(pressure: (point: { lat: number; lon: number }) => number, published: boolean) {
    const grid = { kind: 'regular-latlon', width: 360, height: 181, earthRadiusM: 6_371_229, lon0: -180, lat0: 90, dx: 1, dy: -1, wrapLongitude: true };
    const build = { manifest: { buildId: `w${published}`, layers: ['mslp-hpa'], frames: [], surfaces: [{ kind: 'native', grid }], descriptors: { maxSampleValues: 256 } }, expiresAtMs: Date.now() + 60_000 } as unknown as PinnedBuild;
    const values = Uint16Array.from({ length: 360 * 181 }, (_, n) => Math.round(pressure({ lat: 90 - Math.floor(n / 360), lon: -180 + (n % 360) }) * 10));
    const load = vi.fn(async ({ frame, layer }: { frame: string; layer: string }) => published ? {
      buildId: build.manifest.buildId, frame, layer, stride: 1, originX: 0, originY: 0, width: 360, height: 181, scale: 10, offset: 0,
      values, flags: new Uint8Array(values.length).fill(STATUS_VALID), bytes: 0, release: () => {}
    } : 'unavailable' as const);
    const asked: number[] = [];
    const api = samplesApi(() => ({}));
    api.samples.mockImplementation(async (_b: unknown, request: SampleRequest) => (asked.push(request.points.length), {
      points: request.points.map((point, index) => ({ index, sample: { frames: request.frames.map(id => ({ id, layers: { 'mslp-hpa': { value: pressure(point) } } })) } }))
    }));
    return { asked, build, load, subject: new SynopticSampler(api as never, { load } as never) };
  }
  const wideView = { west: -15, south: 42, east: 45, north: 58 };

  it('reads a view 5,000 km wide from the pressure field at most 350 km apart, with no samples request', async () => {
    const { asked, build, subject } = world(() => 1012, true);
    const wide = (await subject.load(build, 'f0', wideView, { needClouds: false, needMslp: true }))!;
    expect(asked).toEqual([]);
    expect(wide.cols * wide.rows).toBeLessThanOrEqual(192);
    // Widest row (nearest the equator) and a column.
    expect(km({ lat: wide.south, lon: wide.west }, { lat: wide.south, lon: wide.west + (wide.east - wide.west) / (wide.cols - 1) })).toBeLessThanOrEqual(350);
    expect(km({ lat: wide.south, lon: 0 }, { lat: wide.south + (wide.north - wide.south) / (wide.rows - 1), lon: 0 })).toBeLessThanOrEqual(350);
  });

  it('keeps one samples request of 48 points on a build without the field, however wide the view', async () => {
    const { asked, build, subject } = world(() => 1012, false);
    const wide = (await subject.load(build, 'f0', wideView, { needClouds: false, needMslp: true }))!;
    expect([wide.cols, wide.rows, asked]).toEqual([8, 6, [48]]);
  });

  it('keeps a wide view\'s field over a pan of two point spacings', () => {
    // Europe at z4.6 on a 1280 x 800 screen; two spacings of 350 km at 42° N, each way.
    const view = { west: -8.6, south: 42, east: 28.6, north: 56.9 }, box = scaleAdaptiveSampleBox(view, true);
    expect(box.cols * box.rows).toBeGreaterThan(64);
    for (const shift of [-8.4, 8.4]) expect(synopticFieldCoversView(box, { ...view, west: view.west + shift, east: view.east + shift })).toBe(true);
  });

  it('closes a ring around a 600 km low between the old points, which the old 8 x 6 lattice missed', async () => {
    // Before #1990 this view was padded 20° and 6° and sampled 8 x 6.
    const box = scaleAdaptiveSampleBox(wideView, true), oldBox = { west: -35, east: 65, south: 35.5, north: 64.5 };
    // The worst place for the new lattice (the middle of one of its cells) that is also far from every old point.
    const fresh = lattice(box, box.cols, box.rows), old = lattice(oldBox, 8, 6);
    const centres = fresh.flatMap((p, n) => (n % box.cols < box.cols - 1 && n < fresh.length - box.cols ? [{ lat: (p.lat + fresh[n + box.cols + 1]!.lat) / 2, lon: (p.lon + fresh[n + box.cols + 1]!.lon) / 2 }] : []))
      .filter(c => c.lat > wideView.south + 5 && c.lat < wideView.north - 5 && c.lon > wideView.west + 5 && c.lon < wideView.east - 5);
    const centre = centres.reduce((best, c) => Math.min(...old.map(p => km(p, c))) > Math.min(...old.map(p => km(p, best))) ? c : best);
    const pressure = lowAt(centre);
    // Every old point reads above the 1008 isobar, so the old lattice could not draw it.
    expect(Math.min(...old.map(pressure))).toBeGreaterThan(1008);
    const { build, subject } = world(pressure, true);
    const field = (await subject.load(build, 'f0', wideView, { needClouds: false, needMslp: true }))!;
    const rings = buildIsobarGeoJson(field.mslp, field.cols, field.rows, field, 3.8).lines.features.filter(({ properties, geometry: { coordinates: c } }) =>
      properties.hpa === 1008 && c.length > 4 && c[0]![0] === c.at(-1)![0] && c[0]![1] === c.at(-1)![1]
      && Math.min(...c.map(([lon]) => lon)) < centre.lon && Math.max(...c.map(([lon]) => lon)) > centre.lon
      && Math.min(...c.map(([, lat]) => lat)) < centre.lat && Math.max(...c.map(([, lat]) => lat)) > centre.lat);
    expect(rings).toHaveLength(1);
  });
});
