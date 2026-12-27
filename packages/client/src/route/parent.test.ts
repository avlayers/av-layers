import { describe, expect, it, vi } from 'vitest';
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
  it('drops earlier route pages when the parent is withdrawn during a batch', async () => {
    const { api, child, samples } = rollback();
    const page = { points: [0, 1].map(index => ({ index, sample: { frames: [clear] } })) };
    samples.mockResolvedValueOnce(page).mockImplementationOnce(async () => { await api.catalog(); return page; });
    const points = Array.from({ length: 5 }, (_, i) => ({ ...point, lat: point.lat + i }));
    expect((await readParent(api, child, points, signal)).map(r => r.state)).toEqual(points.map(() => 'unknown'));
    expect(samples).toHaveBeenCalledTimes(2);
  });

  it('deduplicates a route, splits batches at the value limit and keeps failed samples in place', async () => {
    const { api, child, samples, sample } = setup();
    samples.mockImplementationOnce(async () => ({ points: [1, 0].map(index => ({ index, sample: { frames: [wind] } })) })).mockRejectedValueOnce(new Error('missing'));
    const locations = [point, point, { ...point, lat: 39 }, { ...point, lat: 40 }];
    const result = await readParent(api, child, locations, signal);
    expect(result.map(r => r.state)).toEqual(['warning', 'warning', 'warning', 'unknown']);
    expect(samples).toHaveBeenCalledTimes(2);
    expect(sample).not.toHaveBeenCalled();
  });

  it('reads saved packs offline only through the caller\'s hook, and keeps the readings when it fails', async () => {
    const { api, child, samples } = setup();
    vi.stubGlobal('navigator', { onLine: false });
    const saved: ParentReading[] = [{ model: 'RRFS', child: 'WRF', forcing, cycle, exactForcing: true, assessment: null, gustType: 'Max gust', state: 'warning' }];
    expect((await readParent(api, child, [point], signal, undefined, async () => saved))[0]?.state).toBe('warning');
    expect((await readParent(api, child, [point], signal, undefined, async () => { throw new Error('no pack'); }))[0]?.state).toBe('unknown');
    // Without a hook (the server) nothing is read offline and the reading stays unknown.
    expect((await readParent(api, child, [point], signal))[0]?.state).toBe('unknown');
    expect(samples).not.toHaveBeenCalled();
  });
});
