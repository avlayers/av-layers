import { describe, expect, it, vi } from 'vitest';
import { deferred } from '~tests/client-fetch';
import { starHour } from '~tests/hour-fixture';
import { ApiClient } from '../client-api.ts';
import type { PinnedBuild } from '../client-types.ts';
import { readParent, type ParentReading } from './parent.ts';

const raw = { 'wind-gust-10m': 37 / 3.6, 'precip-rate': 0, 'storm-level': 0, 'cape-jkg': 150 };
const wind = starHour('hazard', 'gusts', 0, raw);
const clear = starHour(0, 'climb', 0, { ...raw, 'wind-gust-10m': 2.5 });
const point = { lat: 38.96, lon: -78.28, validMs: Date.parse(wind.validTime) };
const forcing = '2026-07-01T06:00:00Z', cycle = '2026-07-01T09:00:00Z';
const signal = new AbortController().signal;

function build(model: string, time = cycle, forcingModel?: string) {
  return {
    expiresAtMs: Infinity,
    manifest: {
      model, buildId: model + time, cycle: time, source: { forcingModel, forcingCycle: forcing },
      layers: Object.keys(wind.layers), frames: [{ id: wind.id, validTime: wind.validTime }],
      descriptors: {
        bounds: [-180, -90, 180, 90], maxSampleValues: 12,
        layers: { 'star-rating': { methodId: 'native-star-rating-v13' }, 'wind-gust-10m': { timeSupport: 'interval-maximum' } },
      },
    },
  } as unknown as PinnedBuild;
}

function setup(hour = wind, model = 'rrfs') {
  const child = build('wrf-va-1km', cycle, model), current = build(model), exact = build(model, forcing);
  const latest = vi.fn(async () => current), run = vi.fn(async () => exact);
  const sample = vi.fn(async () => ({ frames: [hour] }));
  const samples = vi.fn(async () => ({ points: [1, 0].map(index => ({ index, sample: { frames: [hour] } })) }));
  const api = { latest, sample, samples, run } as unknown as ApiClient;
  const request = { api, child, point, validMs: point.validMs };
  return { latest, sample, samples, run, current, exact, api, child, request };
}

function rollback() {
  const test = setup();
  const { current, exact } = test;
  current.manifest.buildId = 'run00';
  current.manifest.cycle = '2026-07-01T00:00:00Z';
  exact.manifest.buildId = 'run06';
  current.retained = [{ buildId: 'run06', cycle: forcing, manifestKey: 'run06', expiresAt: '2099-01-01T00:00:00Z' }];
  const row = { model: 'rrfs', available: true, latestBuildId: 'run00', rolledBackFrom: ['run06'] };
  const api = Object.assign(new ApiClient({ baseUrl: 'https://api.test', fetchImpl: async () => Response.json({ models: [row] }) }), test.api);
  return { ...test, api, row, request: { ...test.request, api } };
}

describe('readParent', () => {
  it('keeps early warnings across a stalled page and drops them on a later withdrawal', async () => {
    const { api, child, latest, run, samples } = rollback();
    const expiry = new AbortController(), active = new AbortController();
    const timeout = vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(expiry.signal);
    const page = { points: [0, 1].map(index => ({ index, sample: { frames: [wind] } })) };
    const started = deferred(), stalled = deferred<typeof page>();
    samples.mockResolvedValueOnce(page).mockImplementationOnce(() => {
      started.resolve();
      return stalled.promise;
    }).mockImplementationOnce(() => stalled.promise);
    const points = Array.from({ length: 5 }, (_, i) => ({ ...point, lat: point.lat + i }));
    const invalidate = vi.fn(), onIncomplete = vi.fn();
    const pending = readParent(api, child, points, active.signal, invalidate, undefined, onIncomplete);
    await started.promise;
    // All pages start together: the first page's answer lands before the deadline.
    await new Promise(resolve => setTimeout(resolve));
    const io = vi.mocked(api.latest).mock.calls[0]![1]!.signal!;
    expect(timeout).toHaveBeenCalledExactlyOnceWith(3_000);
    expect(latest).toHaveBeenCalledWith('rrfs', expect.objectContaining({ signal: io }));
    expect(run).toHaveBeenCalledWith('rrfs', 'run06', expect.objectContaining({ signal: io }));
    expect(samples).toHaveBeenNthCalledWith(2, expect.anything(), expect.objectContaining({ signal: io }));
    expiry.abort();
    const result = await pending;
    expect(io.aborted).toBe(true);
    expect(active.signal.aborted).toBe(false);
    expect(result.map(r => r.state)).toEqual(['warning', 'warning', 'unknown', 'unknown', 'unknown']);
    expect(onIncomplete).toHaveBeenCalledOnce();
    expect(samples).toHaveBeenCalledTimes(3);
    stalled.resolve(page);
    await api.catalog();
    expect(result[2]?.state).toBe('unknown');
    expect(invalidate).toHaveBeenCalledExactlyOnceWith(points.map(() => expect.objectContaining({ state: 'unknown' })));
    active.abort();
  });

  it.each(['latest', 'run'] as const)('uses the same deadline while waiting for %s and ignores a late result', async stage => {
    const test = rollback();
    const expiry = new AbortController(), started = deferred(), stalled = deferred<PinnedBuild>();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(expiry.signal);
    test[stage].mockImplementationOnce(() => { started.resolve(); return stalled.promise; });
    const onIncomplete = vi.fn();
    const pending = readParent(test.api, test.child, [point], signal, undefined, undefined, onIncomplete);
    await started.promise;
    expiry.abort();
    expect(await pending).toMatchObject([{ state: 'unknown' }]);
    expect(onIncomplete).toHaveBeenCalledOnce();
    stalled.resolve(stage === 'latest' ? test.current : test.exact);
    await stalled.promise;
    expect(test.run).toHaveBeenCalledTimes(stage === 'latest' ? 0 : 1);
    expect(test.samples).not.toHaveBeenCalled();
  });

  it('rejects a caller cancellation without reporting a timeout', async () => {
    const { api, child, samples } = setup();
    const active = new AbortController(), started = deferred();
    samples.mockImplementationOnce(() => { started.resolve(); return new Promise(() => {}); });
    const onIncomplete = vi.fn();
    const pending = readParent(api, child, [point], active.signal, undefined, undefined, onIncomplete);
    await started.promise;
    active.abort();
    await expect(pending).rejects.toBe(active.signal.reason);
    expect(onIncomplete).not.toHaveBeenCalled();
  });

  it('isolates the partial saved-pack result from writes after the deadline', async () => {
    vi.stubGlobal('navigator', { onLine: false });
    const { api, child } = setup();
    const expiry = new AbortController(), started = deferred<ParentReading[]>(), onIncomplete = vi.fn();
    vi.spyOn(AbortSignal, 'timeout').mockReturnValueOnce(expiry.signal);
    const pending = readParent(api, child, [point], signal, undefined, (_, __, readings) => {
      started.resolve(readings);
      return new Promise(() => {});
    }, onIncomplete);
    const writes = await started.promise;
    expiry.abort();
    const result = await pending;
    writes[0] = { ...writes[0]!, state: 'clear' };
    expect(result[0]?.state).toBe('unknown');
    expect(onIncomplete).toHaveBeenCalledOnce();
  });

  it('keeps a failed retry incomplete while distinguishing a valid hour outside coverage', async () => {
    const { api, child, latest } = setup();
    const incomplete = vi.fn();
    latest.mockRejectedValueOnce(new Error('503'));
    const read = () => readParent(api, child, [{ ...point, validMs: 0 }], signal, undefined, undefined, incomplete);
    expect((await read())[0]?.state).toBe('unknown');
    expect(incomplete).toHaveBeenCalledOnce();
    incomplete.mockClear();
    expect((await read())[0]?.state).toBe('unknown');
    expect(incomplete).not.toHaveBeenCalled();
  });

  it('drops earlier route pages when the parent is withdrawn during a batch', async () => {
    const { api, child, samples } = rollback();
    const page = { points: [0, 1].map(index => ({ index, sample: { frames: [clear] } })) };
    // The first four pages learn of the rollback; the fifth is never sent.
    samples.mockImplementation(async () => { await api.catalog(); return page; });
    const points = Array.from({ length: 10 }, (_, i) => ({ ...point, lat: point.lat + i }));
    expect((await readParent(api, child, points, signal)).map(r => r.state)).toEqual(points.map(() => 'unknown'));
    expect(samples).toHaveBeenCalledTimes(4);
  });

  it('reads six slow pages within the deadline, four at a time', async () => {
    vi.useFakeTimers();
    const { api, child, samples } = setup();
    const expiry = new AbortController();
    vi.spyOn(AbortSignal, 'timeout').mockImplementationOnce(ms => { setTimeout(() => expiry.abort(), ms); return expiry.signal; });
    let open = 0, most = 0;
    samples.mockImplementation(((_: PinnedBuild, { points }: { points: unknown[] }) => {
      most = Math.max(most, ++open);
      return new Promise(resolve => setTimeout(() => {
        open--;
        resolve({ points: points.map((_, index) => ({ index, sample: { frames: [wind] } })) });
      }, 600));
    }) as never);
    const points = Array.from({ length: 12 }, (_, i) => ({ ...point, lat: point.lat + i / 10 }));
    const onIncomplete = vi.fn();
    const pending = readParent(api, child, points, signal, undefined, undefined, onIncomplete);
    await vi.advanceTimersByTimeAsync(2_999);
    const result = await Promise.race([pending, []]);
    vi.useRealTimers();
    expect(samples).toHaveBeenCalledTimes(6);
    expect(most).toBe(4);
    expect(result.map(r => r.state)).toEqual(points.map(() => 'warning'));
    expect(onIncomplete).not.toHaveBeenCalled();
  });

  it('deduplicates a route, splits batches at the value limit and keeps failed samples in place', async () => {
    const { api, child, samples, sample, latest } = setup();
    samples.mockImplementationOnce(async () => ({ points: [1, 0].map(index => ({ index, sample: { frames: [wind] } })) })).mockRejectedValueOnce(new Error('missing'));
    const locations = [point, point, { ...point, lat: 39 }, { ...point, lat: 40 }];
    const incomplete = vi.fn();
    const result = await readParent(api, child, locations, signal, undefined, undefined, incomplete);
    expect(incomplete).toHaveBeenCalledOnce();
    expect(result.map(r => r.state)).toEqual(['warning', 'warning', 'warning', 'unknown']);
    expect(samples).toHaveBeenCalledTimes(2);
    expect(latest).toHaveBeenCalledWith('rrfs', expect.objectContaining({ priority: 'foreground' }));
    expect(samples).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ priority: 'foreground' }));
    expect(sample).not.toHaveBeenCalled();
  });

  it('reads saved packs offline only through the caller\'s hook, and keeps the readings when it fails', async () => {
    const { api, child, samples } = setup();
    vi.stubGlobal('navigator', { onLine: false });
    const saved: ParentReading[] = [{ model: 'RRFS', child: 'WRF', forcing, cycle, exactForcing: true, assessment: null, gustType: 'Max gust', state: 'warning' }];
    expect((await readParent(api, child, [point], signal, undefined, async () => saved))[0]?.state).toBe('warning');
    const incomplete = vi.fn();
    expect((await readParent(api, child, [point], signal, undefined, async () => { throw new Error('no pack'); }, incomplete))[0]?.state).toBe('unknown');
    expect(incomplete).toHaveBeenCalledOnce();
    // Without a hook (the server) nothing is read offline and the reading stays unknown.
    expect((await readParent(api, child, [point], signal))[0]?.state).toBe('unknown');
    expect(samples).not.toHaveBeenCalled();
  });
});
