import { afterEach, expect, it, vi } from 'vitest';
import type { PinnedBuild } from '@av/client';
import { SiteHazards } from './site-hazards';

const layers = ['star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'cape-jkg'];
const build = { manifest: { buildId: 'b1', layers, descriptors: { maxSampleValues: 256 } } } as unknown as PinnedBuild;
const site = { lat: 46, lon: 7 };
const frame = (id = 'f1', overrides: Record<string, { status: string; value: number | null }> = {}) => ({ id, layers: {
  ...Object.fromEntries(layers.map(layer => [layer, { status: 'valid', value: layer === 'star-rating' ? 5 : 0 }])), ...overrides
} });
const result = (hour = frame()) => ({ points: [{ index: 0, sample: { frames: [hour] } }] });
afterEach(() => vi.useRealTimers());

it('overlays a same-hour hazard, keeps direction separate and marks missing inputs unevaluated', async () => {
  vi.useFakeTimers();
  const samples = vi.fn().mockResolvedValueOnce(result(frame('f1', { 'wind-gust-10m': { status: 'valid', value: 13 } })))
    .mockResolvedValueOnce(result(frame('f2', { 'cape-jkg': { status: 'unavailable', value: null } })))
    .mockResolvedValueOnce(result(frame('f3', { 'star-rating': { status: 'hazard', value: null } })));
  const hazards = new SiteHazards({ samples } as never, vi.fn());
  hazards.update(build, 'f1', [site]);
  expect(hazards.mark(site)).toBe('unknown');
  await vi.advanceTimersByTimeAsync(600);
  expect(hazards.mark(site)).toBe('hazard');
  hazards.update(build, 'f2', [site]);
  expect(hazards.mark(site)).toBe('unknown');
  await vi.advanceTimersByTimeAsync(600);
  expect(hazards.mark(site)).toBe('unknown');
  hazards.update(build, 'f3', [site]); await vi.advanceTimersByTimeAsync(600);
  expect(hazards.mark(site)).toBe('hazard');
  expect(samples.mock.calls[0]![1]).toMatchObject({ points: [site], frames: ['f1'], layers, priority: 'background' });
  hazards.cancel();
});

it('bounds a view batch by published value budgets and leaves unqueried launches unknown', async () => {
  vi.useFakeTimers();
  const samples = vi.fn(async () => result());
  const hazards = new SiteHazards({ samples } as never, vi.fn());
  const sites = Array.from({ length: 100 }, (_, i) => ({ lat: 46 + i / 100, lon: 7 }));
  hazards.update(build, 'f1', sites); await vi.advanceTimersByTimeAsync(600);
  expect((samples.mock.calls[0] as unknown as [unknown, { points: unknown[] }])[1].points).toHaveLength(51);
  expect(hazards.mark(site)).toBe('clear');
  expect(hazards.mark(sites[99]!)).toBe('unknown');
  hazards.cancel();
});

it('rejects late old-build results and cancels requests on disposal', async () => {
  vi.useFakeTimers();
  let finish!: (value: ReturnType<typeof result>) => void;
  const samples = vi.fn(() => new Promise(resolve => { finish = resolve; }));
  const changed = vi.fn(), hazards = new SiteHazards({ samples } as never, changed);
  hazards.update(build, 'f1', [site]); await vi.advanceTimersByTimeAsync(600);
  hazards.update({ ...build, manifest: { ...build.manifest, buildId: 'b2' } }, 'f1', [site]);
  finish(result()); await vi.advanceTimersByTimeAsync(0);
  expect(hazards.mark(site)).toBe('unknown');
  expect(changed).not.toHaveBeenCalled();
  hazards.cancel(); await vi.advanceTimersByTimeAsync(600);
  expect(samples).toHaveBeenCalledTimes(1);
});

it('accumulates evaluated launches across pans and retries transient failures after cooldown', async () => {
  vi.useFakeTimers();
  let now = 1_000;
  const second = { lat: 46.2, lon: 7.2 };
  const samples = vi.fn()
    .mockRejectedValueOnce(new Error('budget busy'))
    .mockResolvedValueOnce(result(frame('f1', { 'wind-gust-10m': { status: 'valid', value: 13 } })))
    .mockResolvedValueOnce(result(frame('f1')));
  const hazards = new SiteHazards({ samples } as never, vi.fn(), () => now);
  hazards.update(build, 'f1', [site]);
  await vi.advanceTimersByTimeAsync(600);
  expect(hazards.mark(site)).toBe('unknown');
  // Suppressed inside the 5 s cooldown, then retried once cooldown passes.
  now += 2_000;
  hazards.update(build, 'f1', [site]);
  await vi.advanceTimersByTimeAsync(600);
  expect(samples).toHaveBeenCalledTimes(1);
  now += 3_500;
  hazards.update(build, 'f1', [site]);
  await vi.advanceTimersByTimeAsync(600);
  expect(samples).toHaveBeenCalledTimes(2);
  expect(hazards.mark(site)).toBe('hazard');

  // Panning to `[site, second]` queries only `second` and preserves `site`.
  hazards.update(build, 'f1', [site, second]);
  await vi.advanceTimersByTimeAsync(600);
  expect(samples).toHaveBeenCalledTimes(3);
  expect((samples.mock.calls[2] as unknown as [unknown, { points: unknown[] }])[1].points).toEqual([second]);
  expect(hazards.mark(site)).toBe('hazard');
  expect(hazards.mark(second)).toBe('clear');
  hazards.cancel();
});
