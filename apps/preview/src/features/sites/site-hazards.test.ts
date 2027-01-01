import { afterEach, describe, expect, it, vi } from 'vitest';
import { assessHour, type FrameSample, type GeoPoint, type PinnedBuild } from '@av/client';
import { nativeMethodId } from '@av/contracts/layers';
import { finishStarRating, rateStarColumn, STAR_CHECK_WIND_PROFILE_MISSING, starReasonCode, type StarModel } from '@av/soaring';
import type { LiftView } from '../lift-map/lift-map-overlay';
import { spotKey } from './saved-places';
import { SiteHazards } from './site-hazards';
import { gustReader, type GustLoad } from './launch-gust';

const layers = ['star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'cape-jkg'];
const starBuild = (methodId: string) => ({ manifest: { buildId: 'b1', layers,
  descriptors: { maxSampleValues: 256, layers: { 'star-rating': { methodId } } } } }) as unknown as PinnedBuild;
const build = starBuild(nativeMethodId('star-rating'));
const site = { lat: 46, lon: 7 };
const frame = (id = 'f1', overrides: Record<string, { status: string; value: number | null }> = {}) => ({ id, layers: {
  ...Object.fromEntries(layers.map(layer => [layer, { status: 'valid', value: layer === 'star-rating' ? 5 : 0 }])), ...overrides
} });
const result = (hour = frame()) => ({ points: [{ index: 0, sample: { frames: [hour] } }] });
afterEach(() => vi.useRealTimers());

it.each([
  [50, 0, 'hazard', false], [50.4, 0, 'hazard', false], [0, 1, 'hazard', false], [0, 1.35, 'hazard', false],
  [44, 0, 'clear', true], [35.9, 0.99, 'clear', false]
] as const)('checks a 5-star launch at %f km/h and %f mm/h', async (gust, rain, expected, expectedCaution) => {
  vi.useFakeTimers();
  const hour = frame('f1', { 'wind-gust-10m': { status: 'valid', value: gust / 3.6 }, 'precip-rate': { status: 'valid', value: rain } });
  const hazards = new SiteHazards({ samples: vi.fn().mockResolvedValue(result(hour)) }, vi.fn());
  hazards.update(build, 'f1', [site]);
  await vi.advanceTimersByTimeAsync(600);
  expect(hazards.mark(site)).toBe(expected);
  expect(hazards.caution(site)).toBe(expectedCaution);
  hazards.cancel();
});

it('retains the 44 km/h hard gust hazard on a v18 build', async () => {
  vi.useFakeTimers();
  const v18 = starBuild('native-star-rating-v18');
  const hour = frame('f1', { 'wind-gust-10m': { status: 'valid', value: 44 / 3.6 } });
  const hazards = new SiteHazards({ samples: vi.fn().mockResolvedValue(result(hour)) }, vi.fn());
  hazards.update(v18, 'f1', [site]);
  await vi.advanceTimersByTimeAsync(600);
  expect(hazards.mark(site)).toBe('hazard');
  hazards.cancel();
});

it('overlays a same-hour hazard, keeps direction separate and marks missing inputs unevaluated', async () => {
  vi.useFakeTimers();
  const samples = vi.fn().mockResolvedValueOnce(result(frame('f1', { 'wind-gust-10m': { status: 'valid', value: 14 } })))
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

it('withholds clear with finite samples but incomplete wind checks', async () => {
  vi.useFakeTimers();
  const missing = starReasonCode({ status: 'valid', stars: 5, factor: 'climb', flags: 0, checks: STAR_CHECK_WIND_PROFILE_MISSING });
  for (const [source, reason] of [[starBuild('native-star-rating-v7'), 0], [build, missing]] as const) {
    const hour = frame('f1', { 'star-rating-reason': { status: 'valid', value: reason } });
    const hazards = new SiteHazards({ samples: vi.fn().mockResolvedValue(result(hour)) }, vi.fn());
    hazards.update(source, 'f1', [site]);
    await vi.advanceTimersByTimeAsync(600);
    expect(hazards.gust(site)).toBe(0);
    expect(hazards.mark(site)).toBe('unknown');
    hazards.cancel();
  }
});

it('reads the storm bolt where the build publishes its level, in place of CAPE', async () => {
  vi.useFakeTimers();
  const stormy = { ...build, manifest: { ...build.manifest, layers: [...layers, 'storm-level'] } } as unknown as PinnedBuild;
  const level = (value: number | null, status = 'valid') => frame('f1', { 'storm-level': { status, value } });
  const samples = vi.fn().mockResolvedValueOnce(result(level(2))).mockResolvedValueOnce(result(level(0)));
  const hazards = new SiteHazards({ samples } as never, vi.fn());
  const sites = Array.from({ length: 100 }, (_, i) => ({ lat: 46 + i / 100, lon: 7 }));
  hazards.update(stormy, 'f1', sites); await vi.advanceTimersByTimeAsync(600);
  expect(samples.mock.calls[0]![1]).toMatchObject({ layers: ['star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'storm-level'] });
  expect(samples.mock.calls[0]![1].points).toHaveLength(51);
  expect(hazards.mark(sites[0]!)).toBe('hazard');
  hazards.update({ ...stormy, manifest: { ...stormy.manifest, buildId: 'b2' } }, 'f1', [site]); await vi.advanceTimersByTimeAsync(600);
  expect(hazards.mark(site)).toBe('clear');
  // An unsettled level (rain enough for a bolt, no CAPE in reach) leaves the launch unevaluated.
  samples.mockResolvedValueOnce(result(level(null, 'unavailable')));
  hazards.update({ ...stormy, manifest: { ...stormy.manifest, buildId: 'b3' } }, 'f1', [site]); await vi.advanceTimersByTimeAsync(600);
  expect(hazards.mark(site)).toBe('unknown');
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

it('excludes cached points before batch slicing so uncached launches make progress across passes', async () => {
  vi.useFakeTimers();
  const samples = vi.fn(async (_build: unknown, request: { points: GeoPoint[] }) => ({
    points: request.points.map((_point, index) => ({ index, sample: { frames: [frame('f1')] } }))
  }));
  const hazards = new SiteHazards({ samples } as never, vi.fn());
  const sites = Array.from({ length: 110 }, (_, i) => ({ lat: 46 + i / 1_000, lon: 7 }));

  hazards.update(build, 'f1', sites);
  await vi.advanceTimersByTimeAsync(600);
  expect(samples).toHaveBeenCalledTimes(1);
  expect((samples.mock.calls[0]![1] as { points: GeoPoint[] }).points).toEqual(sites.slice(0, 51));
  expect(hazards.evaluated(sites[50]!)).toBe(true);
  expect(hazards.evaluated(sites[51]!)).toBe(false);

  // Subsequent pass with the same viewport excludes the 51 cached points before slicing.
  hazards.update(build, 'f1', sites);
  await vi.advanceTimersByTimeAsync(600);
  expect(samples).toHaveBeenCalledTimes(2);
  expect((samples.mock.calls[1]![1] as { points: GeoPoint[] }).points).toEqual(sites.slice(51, 102));
  expect(hazards.evaluated(sites[101]!)).toBe(true);
  expect(hazards.evaluated(sites[102]!)).toBe(false);

  // Third pass finishes the remaining 8 uncached points.
  hazards.update(build, 'f1', sites);
  await vi.advanceTimersByTimeAsync(600);
  expect(samples).toHaveBeenCalledTimes(3);
  expect((samples.mock.calls[2]![1] as { points: GeoPoint[] }).points).toEqual(sites.slice(102, 110));
  expect(hazards.evaluated(sites[109]!)).toBe(true);

  // Once all visible launches are cached, no further batch is scheduled.
  hazards.update(build, 'f1', sites);
  await vi.advanceTimersByTimeAsync(600);
  expect(samples).toHaveBeenCalledTimes(3);
  hazards.cancel();
});

it('prioritizes selected and saved launches ahead of nearer sites before batch slicing', async () => {
  vi.useFakeTimers();
  const samples = vi.fn(async (_build: unknown, request: { points: GeoPoint[] }) => ({
    points: request.points.map((_point, index) => ({ index, sample: { frames: [frame('f1')] } }))
  }));
  const hazards = new SiteHazards({ samples } as never, vi.fn());
  const sites = Array.from({ length: 60 }, (_, i) => ({ lat: 46 + i / 1_000, lon: 7 }));
  const selected = sites[59]!;
  const saved = [sites[55]!, sites[58]!];

  hazards.update(build, 'f1', sites, null, { selected, saved });
  await vi.advanceTimersByTimeAsync(600);
  const firstBatch = (samples.mock.calls[0]![1] as { points: GeoPoint[] }).points;
  expect(firstBatch).toHaveLength(51);
  expect(firstBatch.slice(0, 3)).toEqual([selected, sites[55]!, sites[58]!]);
  expect(firstBatch.slice(3)).toEqual(sites.slice(0, 48));
  expect([hazards.evaluated(selected), hazards.evaluated(sites[55]!), hazards.evaluated(sites[58]!)]).toEqual([true, true, true]);
  expect(hazards.evaluated(sites[48]!)).toBe(false);

  // Next pass skips the cached selected/saved/nearest points and finishes the remaining 9.
  hazards.update(build, 'f1', sites, null, { selected, saved });
  await vi.advanceTimersByTimeAsync(600);
  const secondBatch = (samples.mock.calls[1]![1] as { points: GeoPoint[] }).points;
  expect(secondBatch).toEqual([
    ...sites.slice(48, 55),
    sites[56]!,
    sites[57]!
  ]);
  hazards.cancel();
});

it('notifies changed() with samplesPending false on /samples rejection and schedules a re-entrant key change', async () => {
  vi.useFakeTimers();
  const samples = vi.fn()
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce(result(frame('f2')));
  const pendingDuringNotify: boolean[] = [];
  let swapped = false;
  const hazards: SiteHazards = new SiteHazards({ samples } as never, () => {
    pendingDuringNotify.push(hazards.samplesPending);
    if (!swapped) {
      swapped = true;
      // Re-entrant key change during notify must not be suppressed.
      hazards.update(build, 'f2', [site]);
    }
  });
  hazards.update(build, 'f1', [site]);
  expect(hazards.samplesPending).toBe(true);
  await vi.advanceTimersByTimeAsync(600);
  expect(pendingDuringNotify).toEqual([false]);
  expect(hazards.samplesPending).toBe(true);
  await vi.advanceTimersByTimeAsync(600);
  expect(samples).toHaveBeenCalledTimes(2);
  expect(hazards.mark(site)).toBe('clear');
  expect(hazards.samplesPending).toBe(false);
  hazards.cancel();
});

it('caps candidate scanning at 512 unique visible sites so large views do not thrash the LRU cache', async () => {
  vi.useFakeTimers();
  const samples = vi.fn(async (_build: unknown, request: { points: GeoPoint[] }) => ({
    points: request.points.map((_point, index) => ({ index, sample: { frames: [frame('f1')] } }))
  }));
  const hazards = new SiteHazards({ samples } as never, vi.fn());
  const sites = Array.from({ length: 600 }, (_, i) => ({ lat: 46 + i / 10_000, lon: 7 }));

  // 10 batches of 51 (= 510) + 1 batch of 2 (= 512).
  for (let pass = 0; pass < 11; pass++) {
    hazards.update(build, 'f1', sites);
    await vi.advanceTimersByTimeAsync(600);
  }
  expect(samples).toHaveBeenCalledTimes(11);
  expect((samples.mock.calls[10]![1] as { points: GeoPoint[] }).points).toEqual(sites.slice(510, 512));
  expect(hazards.evaluated(sites[0]!)).toBe(true);
  expect(hazards.evaluated(sites[511]!)).toBe(true);
  expect(hazards.evaluated(sites[512]!)).toBe(false);

  // Additional passes do not fetch sites[512..] or evict any of the top 512 cached sites.
  hazards.update(build, 'f1', sites);
  await vi.advanceTimersByTimeAsync(600);
  expect(samples).toHaveBeenCalledTimes(11);
  expect(hazards.evaluated(sites[0]!)).toBe(true);
  expect(hazards.evaluated(sites[511]!)).toBe(true);
  hazards.cancel();
});

it('cancels an in-flight /samples batch when panning to a fully-cached viewport', async () => {
  vi.useFakeTimers();
  const viewA = [{ lat: 46.5, lon: 7.5 }];
  const viewB = [{ lat: 46.0, lon: 7.0 }];
  let viewASignal: AbortSignal | undefined;
  const samples = vi.fn((_build: unknown, request: { points: GeoPoint[]; signal: AbortSignal }) => {
    if (request.points[0] === viewA[0]) {
      viewASignal = request.signal;
      return new Promise(() => {});
    }
    return Promise.resolve(result(frame('f1')));
  });
  const hazards = new SiteHazards({ samples } as never, vi.fn());

  // Populate cache with viewB.
  hazards.update(build, 'f1', viewB);
  await vi.advanceTimersByTimeAsync(600);
  expect(hazards.evaluated(viewB[0]!)).toBe(true);

  // Start an in-flight batch for uncached viewA.
  hazards.update(build, 'f1', viewA);
  await vi.advanceTimersByTimeAsync(600);
  expect(viewASignal?.aborted).toBe(false);
  expect(hazards.samplesPending).toBe(true);

  // Pan back to fully-cached viewB: viewA's in-flight request must be aborted.
  hazards.update(build, 'f1', viewB);
  expect(viewASignal?.aborted).toBe(true);
  expect(hazards.samplesPending).toBe(false);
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
    .mockResolvedValueOnce(result(frame('f1', { 'wind-gust-10m': { status: 'valid', value: 14 } })))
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

it('asks again at once on the same hour and view after retry, and lets each failed batch go once for a live answer (#2002)', async () => {
  vi.useFakeTimers();
  const samples = vi.fn().mockRejectedValueOnce(new Error('offline')).mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(result(frame('f1')));
  const hazards = new SiteHazards({ samples } as never, vi.fn(), () => 1_000);
  expect(hazards.retry()).toBe(false);
  hazards.update(build, 'f1', [site]);
  await vi.advanceTimersByTimeAsync(600);
  expect(hazards.mark(site)).toBe('unknown');
  expect(hazards.retry(true)).toBe(true);
  hazards.update(build, 'f1', [site]);
  await vi.advanceTimersByTimeAsync(600);
  expect(samples).toHaveBeenCalledTimes(2);
  expect(hazards.mark(site)).toBe('unknown');
  expect(hazards.retry(true)).toBe(false);
  expect(hazards.retry()).toBe(true);
  hazards.update(build, 'f1', [site]);
  await vi.advanceTimersByTimeAsync(600);
  expect(samples).toHaveBeenCalledTimes(3);
  expect(hazards.mark(site)).toBe('clear');
  expect(hazards.retry()).toBe(false);
  // The next hour's failure of the same launches gets its own live-answer retry.
  samples.mockRejectedValue(new Error('offline'));
  hazards.update(build, 'f2', [site]);
  await vi.advanceTimersByTimeAsync(600);
  expect(hazards.retry(true)).toBe(true);
  hazards.update(build, 'f2', [site]);
  await vi.advanceTimersByTimeAsync(600);
  hazards.update(build, 'f3', [site]);
  await vi.advanceTimersByTimeAsync(600);
  expect(hazards.retry(true)).toBe(true);
  hazards.cancel();
});

// launch-fit.test owns the 30 and 36 km/h launch thresholds.
it('reads the raw launch gust of instantaneous, 1h-max, and 3h-max products, and marks a hazard from 44 km/h (#554)', async () => {
  vi.useFakeTimers();
  const hour = (id: string, gust: { status: string; value: number | null }, hours = 1) => ({ ...frame(id, { 'wind-gust-10m': gust }),
    intervalStart: '2026-12-10T12:00:00Z', intervalEnd: new Date(Date.parse('2026-12-10T12:00:00Z') + hours * 3_600_000).toISOString() });
  const buildFor = (id: string, timeSupport: string) => ({
    manifest: { ...build.manifest, buildId: id, descriptors: { maxSampleValues: 256, layers: { ...build.manifest.descriptors.layers, 'wind-gust-10m': { timeSupport } } } }
  }) as unknown as PinnedBuild;

  // Undefined with nothing to read (no build, or one without the five layers), null while unread.
  const samples = vi.fn();
  const hazards = new SiteHazards({ samples } as never, vi.fn());
  expect(hazards.gust(site)).toBeUndefined();
  hazards.update({ manifest: { ...build.manifest, layers: ['star-rating'] } } as unknown as PinnedBuild, 'f1', [site]);
  expect(hazards.gust(site)).toBeUndefined();
  hazards.update(build, 'f1', [site]);
  expect(hazards.gust(site)).toBeNull();

  const products = [
    { name: 'instant', build: buildFor('inst', 'valid-time'), hours: 1 },
    { name: '1h-max', build: buildFor('max1h', 'interval-maximum'), hours: 1 },
    { name: '3h-max', build: buildFor('max3h', 'interval-maximum'), hours: 3 },
  ] as const;
  const cases = [[49.9, 'clear'], [50.0, 'hazard']] as const;

  let seq = 0;
  for (const product of products) {
    for (const [gustKmh, expectedHazard] of cases) {
      const frameId = `f-${seq++}`;
      samples.mockResolvedValueOnce(result(hour(frameId, { status: 'valid', value: gustKmh / 3.6 }, product.hours)));
      hazards.update(product.build, frameId, [site]);
      await vi.advanceTimersByTimeAsync(600);
      const readGust = hazards.gust(site);
      expect(readGust, `${product.name} ${gustKmh}`).toBeCloseTo(gustKmh, 9);
      expect(hazards.mark(site), `${product.name} ${gustKmh} hazard`).toBe(expectedHazard);
    }
  }

  samples.mockResolvedValueOnce(result(hour('f-unavail', { status: 'unavailable', value: null }, 1)));
  hazards.update(products[1].build, 'f-unavail', [site]);
  await vi.advanceTimersByTimeAsync(600);
  expect([hazards.gust(site), hazards.mark(site)]).toEqual([null, 'unknown']);
  hazards.cancel();
});

describe('the map gust', () => {
  const view: LiftView = { bounds: [6, 45, 8, 47], padded: [6, 45, 8, 47], visible: [6.5, 45.5, 7.5, 46.5], metresPerPixel: 100, key: 'v' };
  const sites = Array.from({ length: 60 }, (_, i) => ({ lat: 46 + i / 1_000, lon: 7 }));
  const reads = (kmh: number, from: readonly GeoPoint[] = sites) => new Map(from.map(point => [spotKey(point), kmh]));
  const reader = (wind = true, at = view, placed = sites, visible = placed) => ({ view: at, sites: placed, visible, wind });
  function setup(load: GustLoad, samples: ReturnType<typeof vi.fn> = vi.fn(async () => result())) {
    vi.useFakeTimers();
    const changed = vi.fn(), loader = vi.fn(load), hazards = new SiteHazards({ samples } as never, changed, Date.now, async () => gustReader(loader));
    return { hazards, changed, loader, samples };
  }

  it('reads launches past the batch from the map, and /samples wins where it reads', async () => {
    const samples = vi.fn(async (_build: unknown, request: { points: unknown[] }) => ({ points: request.points.map((_point, index) => ({ index, sample: { frames: [frame('f1', { 'wind-gust-10m': { status: 'valid', value: 5 } })] } })) }));
    const { hazards, loader } = setup(async () => reads(20), samples);
    hazards.update(build, 'f1', sites, reader());
    expect([hazards.pending, hazards.gust(sites[59]!)]).toEqual([true, null]);
    await vi.advanceTimersByTimeAsync(250);
    expect(loader).toHaveBeenCalledWith(build, 'f1', view, sites, expect.any(AbortSignal));
    expect([hazards.pending, hazards.gust(sites[59]!), hazards.gust(sites[0]!)]).toEqual([false, 20, 20]);
    await vi.advanceTimersByTimeAsync(350);
    expect(hazards.gust(sites[0]!)).toBeCloseTo(18, 9);
    expect([hazards.gust(sites[59]!), hazards.sampled(sites[0]!), hazards.sampled(sites[59]!), hazards.demotions ?? 0]).toEqual([20, true, false, 0]);
    hazards.cancel();
  });

  it('counts a /samples gust above its map read as a demotion', async () => {
    const samples = vi.fn(async () => result(frame('f1', { 'wind-gust-10m': { status: 'valid', value: 5 } })));
    const { hazards } = setup(async () => reads(17.9, [site]), samples);
    hazards.update(build, 'f1', [site], reader(true, view, [site]));
    await vi.advanceTimersByTimeAsync(600);
    expect([hazards.gust(site), hazards.demotions]).toEqual([18, 1]);
    hazards.cancel();
  });

  it('reads none where the hour has no gust field, and that build\'s later hours do not wait', async () => {
    const { hazards, changed, loader } = setup(async () => 'unavailable');
    hazards.update(build, 'f1', sites, reader());
    await vi.advanceTimersByTimeAsync(250);
    expect([hazards.pending, hazards.gust(sites[59]!)]).toEqual([false, null]);
    expect(changed).toHaveBeenCalledOnce();
    hazards.update(build, 'f2', sites, reader());
    expect(hazards.pending).toBe(false);
    await vi.advanceTimersByTimeAsync(250);
    expect(loader).toHaveBeenCalledTimes(2);
    hazards.cancel();
  });

  it('waits 2.5 s from the hour\'s wind, at most 8 s, and ends at a failed read or chunk', async () => {
    const never = setup(() => new Promise(() => {}));
    never.hazards.update(build, 'f1', sites, reader());
    await vi.advanceTimersByTimeAsync(2_499);
    const refits = never.changed.mock.calls.length;
    expect(never.hazards.pending).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(never.hazards.pending).toBe(false);
    expect(never.changed).toHaveBeenCalledTimes(refits + 1);
    // Without the hour's wind, 8 s.
    never.hazards.update(build, 'f2', sites, reader(false));
    await vi.advanceTimersByTimeAsync(7_999);
    expect(never.hazards.pending).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(never.hazards.pending).toBe(false);
    never.hazards.cancel();
    // A failed read fills launches in view, so its landing's refit does not read again.
    const failing = setup(async () => { throw new Error('busy'); });
    failing.changed.mockImplementation(() => failing.hazards.update(build, 'f1', sites, reader()));
    failing.hazards.update(build, 'f1', sites, reader());
    await vi.advanceTimersByTimeAsync(250);
    expect([failing.hazards.pending, failing.hazards.gust(sites[59]!)]).toEqual([false, null]);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(failing.loader).toHaveBeenCalledOnce();
    failing.hazards.cancel();
    // A chunk that fails to load ends the wait, and the next hour tries it again.
    const chunk = vi.fn().mockRejectedValueOnce(new Error('chunk')).mockResolvedValue(gustReader(async () => reads(20)));
    let hour = 'f1';
    const hazards: SiteHazards = new SiteHazards({ samples: vi.fn(async () => result()) } as never, () => hazards.update(build, hour, sites, reader()), Date.now, chunk);
    hazards.update(build, 'f1', sites, reader());
    await vi.advanceTimersByTimeAsync(1_000);
    expect([hazards.pending, chunk.mock.calls.length]).toEqual([false, 1]);
    hour = 'f2';
    hazards.update(build, 'f2', sites, reader());
    await vi.advanceTimersByTimeAsync(250);
    expect([chunk.mock.calls.length, hazards.gust(sites[59]!)]).toEqual([2, 20]);
    hazards.cancel();
  });

  it('keeps launches waiting for wind that comes after 3 s, then reads them at once', async () => {
    let land!: (value: ReadonlyMap<string, number>) => void;
    const { hazards } = setup(() => new Promise(resolve => { land = resolve; }));
    hazards.update(build, 'f1', sites, reader(false));
    await vi.advanceTimersByTimeAsync(3_000);
    hazards.update(build, 'f1', sites, reader(true));
    await vi.advanceTimersByTimeAsync(2_000);
    expect(hazards.pending).toBe(true);
    land(reads(20)); await vi.advanceTimersByTimeAsync(0);
    expect([hazards.pending, hazards.gust(sites[59]!)]).toEqual([false, 20]);
    hazards.cancel();
  });

  it('aborts the read on a new hour and drops its late result', async () => {
    let land!: (value: ReadonlyMap<string, number>) => void;
    const { hazards, loader } = setup(() => new Promise(resolve => { land = resolve; }));
    hazards.update(build, 'f1', sites, reader());
    await vi.advanceTimersByTimeAsync(250);
    const signal = loader.mock.calls[0]![4];
    hazards.update(build, 'f2', sites, reader());
    expect([signal.aborted, hazards.pending]).toEqual([true, true]);
    land(reads(20)); await vi.advanceTimersByTimeAsync(0);
    expect(hazards.gust(sites[59]!)).toBeNull();
    await vi.advanceTimersByTimeAsync(250);
    hazards.cancel();
    expect([loader.mock.calls.length, loader.mock.calls[1]![4].aborted, hazards.pending]).toEqual([2, true, false]);
  });

  it('waits when the reader starts without reads, rereads for new launches and views, and not for a pan it covers', async () => {
    const { hazards, loader } = setup(async (_build, _frame, _view, placed) => reads(20, placed));
    hazards.update(build, 'f1', sites.slice(0, 10), null);
    await vi.advanceTimersByTimeAsync(250);
    expect([hazards.pending, loader.mock.calls.length]).toEqual([false, 0]);
    // The wind turns on.
    hazards.update(build, 'f1', sites.slice(0, 10), reader(true, view, sites.slice(0, 10)));
    expect(hazards.pending).toBe(true);
    await vi.advanceTimersByTimeAsync(250);
    expect([hazards.pending, hazards.gust(sites[9]!), hazards.gust(sites[10]!)]).toEqual([false, 20, null]);
    hazards.update(build, 'f1', sites.slice(0, 10), reader(true, { ...view, visible: [6.6, 45.6, 7.6, 46.6] }, sites.slice(0, 10)));
    await vi.advanceTimersByTimeAsync(250);
    expect(loader).toHaveBeenCalledOnce();
    // A newly placed launch in view, then a view past the loaded box: read again without waiting.
    hazards.update(build, 'f1', sites.slice(0, 11), reader(true, view, sites.slice(0, 11)));
    expect(hazards.pending).toBe(false);
    await vi.advanceTimersByTimeAsync(250);
    expect([loader.mock.calls.length, hazards.gust(sites[10]!)]).toEqual([2, 20]);
    // Every launch in view has its read: a view past the loaded box reads nothing new.
    hazards.update(build, 'f1', sites.slice(0, 11), reader(true, { ...view, visible: [7.5, 45.5, 8.5, 46.5] }, sites.slice(0, 11)));
    await vi.advanceTimersByTimeAsync(250);
    expect(loader).toHaveBeenCalledTimes(2);
    hazards.cancel();
  });

  it('rereads a zoomed view only where a launch in view reads none', async () => {
    // Launches north of 46.05 (#50 on) read none.
    const { hazards, loader } = setup(async (_build, _frame, _view, placed) => reads(20, placed.filter(point => point.lat < 46.05)));
    const zoom = (metresPerPixel: number, visible = sites.slice(0, 10)) => reader(true, { ...view, metresPerPixel }, sites, visible);
    for (const metresPerPixel of [100, 70, 50, 35, 25]) { hazards.update(build, 'f1', sites.slice(0, 10), zoom(metresPerPixel)); await vi.advanceTimersByTimeAsync(250); }
    expect(loader).toHaveBeenCalledOnce();
    hazards.update(build, 'f1', sites, zoom(25, sites)); await vi.advanceTimersByTimeAsync(250);
    expect([loader.mock.calls.length, hazards.gust(sites[49]!), hazards.gust(sites[59]!)]).toEqual([2, 20, null]);
    hazards.update(build, 'f1', sites, zoom(17, sites)); await vi.advanceTimersByTimeAsync(250);
    expect(loader).toHaveBeenCalledTimes(3);
    hazards.cancel();
  });

  it('reads a launch in view the map gives none once, as its landing refits', async () => {
    const { hazards, changed, loader } = setup(async (_build, _frame, _view, placed) => reads(20, placed.slice(0, 59)));
    changed.mockImplementation(() => hazards.update(build, 'f1', sites, reader()));
    hazards.update(build, 'f1', sites, reader());
    await vi.advanceTimersByTimeAsync(2_000);
    expect([loader.mock.calls.length, hazards.gust(sites[59]!), hazards.gust(sites[58]!)]).toEqual([1, null, 20]);
    hazards.cancel();
  });

  it('refits when a read lands after the wait, and a refit meanwhile does not wait again', async () => {
    let land!: (value: ReadonlyMap<string, number>) => void;
    const { hazards, changed } = setup(() => new Promise(resolve => { land = resolve; }));
    hazards.update(build, 'f1', sites, reader());
    await vi.advanceTimersByTimeAsync(2_500);
    hazards.update(build, 'f1', sites, reader());
    expect(hazards.pending).toBe(false);
    const refits = changed.mock.calls.length;
    land(reads(20)); await vi.advanceTimersByTimeAsync(0);
    expect([changed.mock.calls.length - refits, hazards.gust(sites[59]!)]).toEqual([1, 20]);
    hazards.cancel();
  });

  it('remembers the last builds without a gust field, through a failed read, until one reads', async () => {
    let load: GustLoad = async () => 'unavailable';
    const { hazards } = setup((...args) => load(...args));
    const other = { manifest: { ...build.manifest, buildId: 'b2' } } as unknown as PinnedBuild;
    hazards.update(build, 'f1', sites, reader()); await vi.advanceTimersByTimeAsync(250);
    hazards.update(other, 'f1', sites, reader());
    expect(hazards.pending).toBe(true);
    await vi.advanceTimersByTimeAsync(250);
    load = async () => { throw new Error('busy'); };
    hazards.update(build, 'f2', sites, reader());
    expect(hazards.pending).toBe(false);
    await vi.advanceTimersByTimeAsync(250);
    load = async () => reads(20);
    hazards.update(build, 'f3', sites, reader());
    expect(hazards.pending).toBe(false);
    await vi.advanceTimersByTimeAsync(250);
    hazards.update(build, 'f4', sites, reader());
    expect(hazards.pending).toBe(true);
    hazards.cancel();
  });

  it('reads at once for an hour stepped to after a pause, and 250 ms after a scrub\'s last step', async () => {
    const { hazards, loader } = setup(async () => reads(20));
    hazards.update(build, 'f1', sites, reader()); await vi.advanceTimersByTimeAsync(0);
    expect([hazards.pending, loader.mock.calls.length]).toEqual([false, 1]);
    await vi.advanceTimersByTimeAsync(1_000);
    hazards.update(build, 'f2', sites, reader()); await vi.advanceTimersByTimeAsync(0);
    expect([hazards.pending, loader.mock.calls.length]).toEqual([false, 2]);
    hazards.update(build, 'f3', sites, reader()); await vi.advanceTimersByTimeAsync(249);
    expect([hazards.pending, loader.mock.calls.length]).toEqual([true, 2]);
    await vi.advanceTimersByTimeAsync(1);
    expect([hazards.pending, loader.mock.calls.length]).toEqual([false, 3]);
    hazards.cancel();
  });
});

it('agrees with assessHour on night hazards from star-rating v12', async () => {
  vi.useFakeTimers();
  const v12 = starBuild('native-star-rating-v12');
  const model: StarModel = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 };
  const nightFrame = (id: string, gustMps: number, lowWindMps: number, rainMmHr: number): FrameSample => {
    const rating = finishStarRating(rateStarColumn({
      daylight: false, terrainM: 500, reliefM: 0, ridgeM: 500, thermalTopM: 500, thermalVelocityMps: 0,
      effectiveCloudLimitM: 500, surfaceLclM: 1200, mixedLayerLclM: 1200, saturatedLayerM: null,
      thermalTopRhPercent: 60, surfacePressureHpa: 950, wind10mMps: 3, gust10mMps: gustMps,
      blMeanWindMps: 3, lowWindMps, nearWindMps: 0, clearWindMps: 0,
      capeJkg: 0, lowCloudPercent: 0
    }, model), rainMmHr, 0);
    return frame(id, {
      'star-rating': { status: rating.status, value: rating.status === 'hazard' ? null : rating.stars },
      'star-rating-reason': { status: 'valid', value: starReasonCode(rating) },
      'wind-gust-10m': { status: 'valid', value: gustMps },
      'precip-rate': { status: 'valid', value: rainMmHr },
      'cape-jkg': { status: 'valid', value: 0 }
    }) as unknown as FrameSample;
  };
  const cases = [
    { id: 'calm', frame: nightFrame('calm', 5, 3, 0), mark: 'clear' as const, ids: [] as string[] },
    { id: 'gusts', frame: nightFrame('gusts', 15, 3, 0), mark: 'hazard' as const, ids: ['gusts'] },
    { id: 'low-wind', frame: nightFrame('low-wind', 5, 14, 0), mark: 'hazard' as const, ids: ['wind-low'] },
    { id: 'rain', frame: nightFrame('rain', 5, 3, 2), mark: 'hazard' as const, ids: ['rain'] },
    { id: 'all', frame: nightFrame('all', 15, 14, 2), mark: 'hazard' as const, ids: ['rain', 'wind-low', 'gusts'] }
  ];
  const samples = vi.fn();
  for (const c of cases) samples.mockResolvedValueOnce({ points: [{ index: 0, sample: { frames: [c.frame] } }] });
  const hazards = new SiteHazards({ samples } as never, vi.fn());
  for (const c of cases) {
    const assessed = assessHour(c.frame, v12);
    expect(assessed.hazards.map(h => h.id)).toEqual(c.ids);
    hazards.update(v12, c.id, [site]);
    await vi.advanceTimersByTimeAsync(600);
    expect(hazards.mark(site)).toBe(c.mark);
  }
  hazards.cancel();
});

describe('returning to an hour', () => {
  function setup() {
    vi.useFakeTimers();
    const samples = vi.fn(async (_build: PinnedBuild, { points, frames }: { points: GeoPoint[]; frames: string[] }) => ({
      points: points.map((_, index) => ({ index, sample: { frames: [frame(frames[0]!, {
        'wind-gust-10m': { status: 'valid', value: frames[0] === 'a' ? 11 : 15 }
      })] } }))
    }));
    const isWithdrawn = vi.fn(() => false);
    return { samples, isWithdrawn, hazards: new SiteHazards({ samples, isWithdrawn } as never, vi.fn()) };
  }

  it('restores the raw gust, verdict and caution synchronously and queues only new exact coordinates', async () => {
    const { hazards, samples } = setup();
    const near = { ...site, lat: site.lat + 0.000001 };
    expect(spotKey(site)).toBe(spotKey(near));
    hazards.update(build, 'a', [site]);
    await vi.advanceTimersByTimeAsync(600);
    hazards.update(build, 'b', [site]);
    await vi.advanceTimersByTimeAsync(600);
    expect(hazards.mark(site)).toBe('hazard');
    hazards.update(build, 'a', [{ ...site }]);
    expect([hazards.mark(site), hazards.gust(site), hazards.caution(site)]).toEqual(['clear', 39.6, true]);
    expect(hazards.evaluated(near)).toBe(false);
    expect(hazards.samplesPending).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
    hazards.update(build, 'a', [site, near]);
    await vi.advanceTimersByTimeAsync(599);
    expect(samples).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(samples.mock.calls[2]![1].points).toEqual([near]);
    hazards.cancel();
  });

  it('discards all hours on model, run, layers, withdrawal or expiry changes', async () => {
    const { hazards, samples, isWithdrawn } = setup();
    const pinned = { ...build, expiresAtMs: Date.now() + 10_000 };
    for (const change of [{ model: 'gfs' }, { buildId: 'b2' }, { layers: [...layers, 'storm-level'] }]) {
      hazards.update(pinned, 'a', [site]); await vi.advanceTimersByTimeAsync(600);
      expect(hazards.mark(site)).toBe('clear');
      hazards.update({ ...pinned, manifest: { ...pinned.manifest, ...change } } as PinnedBuild, 'a', [site]);
      expect(hazards.mark(site)).toBe('unknown');
      hazards.update(pinned, 'a', [site]);
      expect(hazards.evaluated(site)).toBe(false);
    }
    await vi.advanceTimersByTimeAsync(600);
    isWithdrawn.mockReturnValue(true);
    hazards.update(pinned, 'a', [site]);
    expect([hazards.evaluated(site), hazards.samplesPending]).toEqual([false, false]);
    isWithdrawn.mockReturnValue(false);
    hazards.update(pinned, 'a', [site]);
    expect(hazards.evaluated(site)).toBe(false);
    await vi.advanceTimersByTimeAsync(600);
    vi.setSystemTime(pinned.expiresAtMs);
    hazards.update(pinned, 'a', [site]);
    expect([hazards.mark(site), hazards.samplesPending]).toEqual(['unknown', false]);
    expect(samples).toHaveBeenCalledTimes(5);
    hazards.cancel();
  });

  it('rejects a late, superseded A even after returning to A, and never reuses a rejection', async () => {
    const { hazards, samples } = setup();
    let finish!: (response: ReturnType<typeof result>) => void;
    samples.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; })).mockRejectedValueOnce(Error('offline'));
    hazards.update(build, 'a', [site]); await vi.advanceTimersByTimeAsync(600);
    hazards.update(build, 'b', [site]); await vi.advanceTimersByTimeAsync(600);
    hazards.update(build, 'a', [site]); await vi.advanceTimersByTimeAsync(600);
    finish(result(frame('a', { 'precip-rate': { status: 'valid', value: 10 } })));
    await vi.advanceTimersByTimeAsync(0);
    expect(hazards.mark(site)).toBe('clear');
    hazards.update(build, 'b', [site]);
    expect([hazards.evaluated(site), hazards.samplesPending]).toEqual([false, true]);
    await vi.advanceTimersByTimeAsync(600);
    expect(hazards.mark(site)).toBe('hazard');
    hazards.cancel();
  });

  it('shares 512 slots across hours and promotes a complete hit before eviction', async () => {
    const { hazards } = setup();
    const sites = Array.from({ length: 510 }, (_, i) => ({ lat: 46 + i / 10_000, lon: 7 }));
    for (const hour of ['a', 'b']) {
      hazards.update(build, hour, [site]); await vi.advanceTimersByTimeAsync(600);
    }
    hazards.update(build, 'a', [site]);
    for (let i = 0; i < 10; i++) {
      hazards.update(build, 'c', sites); await vi.advanceTimersByTimeAsync(600);
    }
    hazards.update(build, 'd', [site]); await vi.advanceTimersByTimeAsync(600);
    hazards.update(build, 'b', [site]);
    expect(hazards.evaluated(site)).toBe(false);
    hazards.update(build, 'a', [site]);
    expect(hazards.evaluated(site)).toBe(true);
    hazards.cancel();
  });
});
