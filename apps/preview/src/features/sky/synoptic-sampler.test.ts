import { describe, expect, it, onTestFinished, vi } from 'vitest';
import type { ApiClient, PinnedBuild } from '@av/client';
import { fixtureBuild } from '~tests/forecast-fixture';
import { distanceM } from '../map/mercator';
import { buildIsobarGeoJson } from './isobars';
import { pilotHorizonFrameOrder, scaleAdaptiveSampleBox, synopticFieldCoversView, SynopticSampler } from './synoptic-sampler';

const build = { manifest: { buildId: 'b1', layers: ['cloud-cover-total', 'cloud-cover-low'], frames: [], descriptors: { maxSampleValues: 256 } }, expiresAtMs: Date.now() + 60_000 } as unknown as PinnedBuild;

function sampler(cells: (index: number) => Record<string, { status: string; value: number | null }>) {
  const api = {
    samples: async (_build: PinnedBuild, request: { points: unknown[] }) => ({
      points: request.points.map((_p, i) => ({ index: i, sample: { frames: [{ id: 'f0', layers: cells(i) }] } }))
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
        points: request.points.map((_p, index) => ({ index, sample: { frames: [] } }))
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
    const hinted = { ...build, manifest: { ...build.manifest, frames, mapFrameCount: 4, descriptors: { maxSampleValues: 128 } } } as unknown as PinnedBuild;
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
  const hinted = { ...build, manifest: { ...build.manifest, frames, mapFrameCount: 6, descriptors: { maxSampleValues: 128 } } } as unknown as PinnedBuild;
  function held() {
    const calls: { frames: string[]; signal: AbortSignal; resolve: () => void }[] = [];
    const api = {
      samples: (_b: PinnedBuild, request: { points: unknown[]; frames: string[]; signal: AbortSignal }) => new Promise(resolve => calls.push({
        frames: request.frames, signal: request.signal,
        resolve: () => resolve({ points: request.points.map((_p, index) => ({ index, sample: { frames: request.frames.map(id => ({ id, layers: { 'cloud-cover-total': { status: 'valid', value: 50 } } })) } })) })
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
    const paired = { ...hinted, manifest: { ...hinted.manifest, descriptors: { maxSampleValues: 224 } } } as unknown as PinnedBuild;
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
    const paired = { ...hinted, manifest: { ...hinted.manifest, descriptors: { maxSampleValues: 224 } } } as unknown as PinnedBuild;
    subject.preferFrames(['f0', 'f1', 'f2', 'f3', 'f4', 'f5']);
    subject.warmHorizon(paired, 'f0', view, { needClouds: true });
    await tick();
    expect(calls.map(call => call.frames)).toEqual([['f1', 'f2'], ['f3', 'f4'], ['f5']]);
  });

  it('keeps one hour in flight when a wide view needs several requests for it (#1990)', async () => {
    const { calls, subject } = held();
    subject.preferFrames(['f0', 'f1', 'f2', 'f3', 'f4', 'f5']);
    const withPressure = { ...hinted, manifest: { ...hinted.manifest, layers: [...hinted.manifest.layers, 'mslp-hpa'] } } as unknown as PinnedBuild;
    subject.warmHorizon(withPressure, 'f0', { west: -15, south: 42, east: 45, north: 58 }, { needClouds: true, needMslp: true });
    await tick();
    expect(calls.length).toBeGreaterThan(1);
    expect(new Set(calls.map(call => call.frames.join()))).toEqual(new Set(['f1']));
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
      manifest: { ...hinted.manifest, layers: ['cloud-cover-total', 'cloud-cover-low', 'mslp-hpa'], descriptors: { maxSampleValues: 256 } }
    } as unknown as PinnedBuild;
    const calls: { frames: string[]; layers: string[]; signal: AbortSignal; resolve: () => void }[] = [];
    const api = {
      samples: (_b: PinnedBuild, request: { points: unknown[]; frames: string[]; layers: string[]; signal: AbortSignal }) => new Promise(resolve => calls.push({
        frames: request.frames,
        layers: request.layers,
        signal: request.signal,
        resolve: () => resolve({
          points: request.points.map((_p, index) => ({
            index,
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
    expect(replanned.map(c => c.frames)).toEqual([['f2', 'f3', 'f4', 'f5']]);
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

describe('pressure lattice on wide views (#1990)', () => {
  const mslpBuild = { manifest: { buildId: 'b9', layers: ['mslp-hpa'], frames: [], descriptors: { maxSampleValues: 256 } }, expiresAtMs: Date.now() + 60_000 } as unknown as PinnedBuild;
  const km = (a: { lat: number; lon: number }, b: { lat: number; lon: number }) => distanceM(a, b) / 1000;
  /** A low 600 km across at half depth (sigma 255 km), 8 hPa deep, on 1012 hPa: the 1008 isobar rings it only if a point lies within about 300 km of its centre. */
  const lowAt = (centre: { lat: number; lon: number }) => (point: { lat: number; lon: number }) => 1012 - 8 * Math.exp(-(km(point, centre) ** 2) / (2 * 255 ** 2));
  const lattice = (box: { west: number; east: number; south: number; north: number }, cols: number, rows: number) =>
    Array.from({ length: cols * rows }, (_, n) => ({ lat: box.north - (Math.floor(n / cols) / (rows - 1)) * (box.north - box.south), lon: box.west + ((n % cols) / (cols - 1)) * (box.east - box.west) }));

  it('samples a view 5,000 km wide at most 350 km apart in requests of at most 64 points, and keeps one request for a close view', async () => {
    const asked: number[] = [];
    const api = samplesApi(() => ({ 'mslp-hpa': { value: 1012 } }), request => asked.push(request.points.length));
    const subject = new SynopticSampler(api as never);
    const wide = await subject.load(mslpBuild, 'f0', { west: -15, south: 42, east: 45, north: 58 }, { needMslp: true });
    expect(wide!.cols * wide!.rows).toBeLessThanOrEqual(192);
    // Widest row (nearest the equator) and a column.
    expect(km({ lat: wide!.south, lon: wide!.west }, { lat: wide!.south, lon: wide!.west + (wide!.east - wide!.west) / (wide!.cols - 1) })).toBeLessThanOrEqual(350);
    expect(km({ lat: wide!.south, lon: 0 }, { lat: wide!.south + (wide!.north - wide!.south) / (wide!.rows - 1), lon: 0 })).toBeLessThanOrEqual(350);
    expect(asked.length).toBeGreaterThan(1);
    expect(Math.max(...asked)).toBeLessThanOrEqual(64);
    asked.length = 0;
    const close = await subject.load(mslpBuild, 'f0', { west: 7, south: 46, east: 9, north: 47 }, { needMslp: true });
    expect([close!.cols, close!.rows, asked]).toEqual([8, 6, [48]]);
  });

  it('keeps cloud cover alone on one request of 48 points however wide the view', async () => {
    const asked: number[] = [];
    const api = samplesApi(() => ({ 'cloud-cover-total': { value: 50 } }), request => asked.push(request.points.length));
    const both = { ...mslpBuild, manifest: { ...mslpBuild.manifest, layers: ['cloud-cover-total', 'mslp-hpa'] } } as unknown as PinnedBuild;
    const field = await new SynopticSampler(api as never).load(both, 'f0', { west: -15, south: 42, east: 45, north: 58 }, { needClouds: true, needMslp: false });
    expect([field!.cols, field!.rows, asked]).toEqual([8, 6, [48]]);
  });

  it('keeps a wide view\'s field over a pan of two point spacings', () => {
    // Europe at z4.6 on a 1280 x 800 screen; two spacings of 350 km at 42° N, each way.
    const view = { west: -8.6, south: 42, east: 28.6, north: 56.9 }, box = scaleAdaptiveSampleBox(view, true);
    expect(box.cols * box.rows).toBeGreaterThan(64);
    for (const shift of [-8.4, 8.4]) expect(synopticFieldCoversView(box, { ...view, west: view.west + shift, east: view.east + shift })).toBe(true);
  });

  it('closes a ring around a 600 km low between the old points, which the old 8 x 6 lattice missed', async () => {
    // A view 5,000 km wide at its south edge. Before #1990 it was padded 20° and 6° and sampled 8 x 6.
    const view = { west: -15, south: 42, east: 45, north: 58 }, box = scaleAdaptiveSampleBox(view, true);
    const oldBox = { west: -35, east: 65, south: 35.5, north: 64.5 };
    // The worst place for the new lattice (the middle of one of its cells) that is also far from every old point.
    const fresh = lattice(box, box.cols, box.rows), old = lattice(oldBox, 8, 6);
    const centres = fresh.flatMap((p, n) => (n % box.cols < box.cols - 1 && n < fresh.length - box.cols ? [{ lat: (p.lat + fresh[n + box.cols + 1]!.lat) / 2, lon: (p.lon + fresh[n + box.cols + 1]!.lon) / 2 }] : []))
      .filter(c => c.lat > view.south + 5 && c.lat < view.north - 5 && c.lon > view.west + 5 && c.lon < view.east - 5);
    const centre = centres.reduce((best, c) => Math.min(...old.map(p => km(p, c))) > Math.min(...old.map(p => km(p, best))) ? c : best);
    const pressure = lowAt(centre);
    // Every old point reads above the 1008 isobar, so the old lattice could not draw it.
    expect(Math.min(...old.map(pressure))).toBeGreaterThan(1008);
    const api = samplesApi(() => ({}));
    api.samples.mockImplementation(async (_b: unknown, request: SampleRequest) => ({
      points: request.points.map((point, index) => ({ index, sample: { frames: request.frames.map(id => ({ id, layers: { 'mslp-hpa': { value: pressure(point) } } })) } }))
    }));
    const field = (await new SynopticSampler(api as never).load(mslpBuild, 'f0', view, { needMslp: true }))!;
    const rings = buildIsobarGeoJson(field.mslp, field.cols, field.rows, field, 3.8).lines.features.filter(({ properties, geometry: { coordinates: c } }) =>
      properties.hpa === 1008 && c.length > 4 && c[0]![0] === c.at(-1)![0] && c[0]![1] === c.at(-1)![1]
      && Math.min(...c.map(([lon]) => lon)) < centre.lon && Math.max(...c.map(([lon]) => lon)) > centre.lon
      && Math.min(...c.map(([, lat]) => lat)) < centre.lat && Math.max(...c.map(([, lat]) => lat)) > centre.lat);
    expect(rings).toHaveLength(1);
  });
});
