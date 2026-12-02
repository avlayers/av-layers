import { describe, expect, it } from 'vitest';
import type { ApiClient, PinnedBuild } from '@av/client';
import { SynopticSampler } from './synoptic-sampler';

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

describe('SynopticSampler cloud cells', () => {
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

  it('keeps three hours in flight, and neither a foreground miss nor a new anchor aborts or repeats them', async () => {
    const { calls, subject } = held();
    subject.preferFrames(['f0', 'f1', 'f2', 'f3', 'f4', 'f5']);
    subject.warmHorizon(hinted, 'f0', view, { needClouds: true });
    await tick();
    expect(calls.map(call => call.frames)).toEqual([['f1'], ['f2'], ['f3']]);
    void subject.load(hinted, 'f1', view, { needClouds: true });
    subject.preferFrames(['f1', 'f2', 'f3', 'f4', 'f5', 'f0']);
    subject.warmHorizon(hinted, 'f1', view, { needClouds: true });
    await tick();
    expect(calls.map(call => call.frames)).toEqual([['f1'], ['f2'], ['f3'], ['f1'], ['f4'], ['f5'], ['f0']]);
    expect(calls.some(call => call.signal.aborted)).toBe(false);
    for (const call of calls) call.resolve();
    await tick();
    expect(subject.findCached(hinted, 'f3', view, { needClouds: true })?.hasClouds).toBe(true);
  });

  it('drops warming in flight when paused, for a moved view or a new build', async () => {
    const { calls, subject } = held();
    subject.warmHorizon(hinted, 'f0', view, { needClouds: true });
    await tick();
    subject.pauseWarming();
    expect(calls.length).toBeGreaterThan(0);
    expect(calls.every(call => call.signal.aborted)).toBe(true);
  });
});
