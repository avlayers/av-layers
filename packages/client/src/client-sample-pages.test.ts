import { describe, expect, it, vi } from 'vitest';
import type { ApiClient, PinnedBuild } from './index.ts';
import { samplePageSize, samplesInPages } from './client-sample-pages.ts';

const build = { manifest: { descriptors: { maxSampleValues: 256 } } } as unknown as PinnedBuild;
const points = Array.from({ length: 150 }, (_, i) => ({ lat: i / 10, lon: 0 }));
const request = { points, frames: ['f'], layers: ['mslp-hpa', 'cloud-cover-total'] as never };

describe('samplesInPages', () => {
  it('splits points evenly under the build limit, sends the pages together and keeps every point\'s own index', async () => {
    expect(samplePageSize(build, 2, 1)).toBe(64);
    expect(samplePageSize(build, 3, 2)).toBe(42);
    const samples = vi.fn(async (_b: PinnedBuild, { points: page }: { points: typeof points }) => ({
      points: page.map((point, index) => ({ index, sample: { lat: point.lat } })).reverse()
    }));
    const answer = await samplesInPages({ samples } as unknown as Pick<ApiClient, 'samples'>, build, request);
    expect(samples.mock.calls.map(([, page]) => page.points.length)).toEqual([50, 50, 50]);
    expect(answer.map(point => (point.sample as unknown as { lat: number }).lat * 10).sort((a, b) => a - b)).toEqual(points.map((_, i) => i));
    for (const point of answer) expect((point.sample as unknown as { lat: number }).lat).toBe(points[point.index]!.lat);
  });

  it('aborts the other pages when one fails, and all of them when the caller aborts', async () => {
    const signals: AbortSignal[] = [];
    const failing = vi.fn((_b: PinnedBuild, { signal }: { signal: AbortSignal }) => {
      signals.push(signal);
      return signals.length === 2 ? Promise.reject(new Error('boom')) : new Promise(() => {});
    });
    await expect(samplesInPages({ samples: failing } as never, build, request)).rejects.toThrow('boom');
    expect(signals.every(signal => signal.aborted)).toBe(true);

    const caller = new AbortController(), held: AbortSignal[] = [];
    const pending = samplesInPages({ samples: (_b: PinnedBuild, { signal }: { signal: AbortSignal }) => (held.push(signal), new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))) } as never, build, { ...request, signal: caller.signal });
    caller.abort(new Error('left'));
    await expect(pending).rejects.toThrow('left');
    expect(held).toHaveLength(3);
    expect(held.every(signal => signal.aborted)).toBe(true);
  });
});
