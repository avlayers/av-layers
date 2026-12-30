/** Live `/route-estimate` unflyableDetail SI conversion and legacy omission tests (#1803). */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createPreparationBudget, type ApiClient } from '@av/client';
import type { fetchRouteEstimate as fetchRouteEstimateFn } from '@av/client/xc';
import type { RouteEstimateResponse } from '@av/contracts/xc-route';
import { buildOf, CYCLE, firstHours, HOUR, NO_STORAGE, NOW, PLACE } from '../../../test/served.ts';
import { clockAt } from '../../clock.ts';
import { valueOf } from '../../reading.ts';
import { RequestCache } from '../requests.ts';
import { createRuns } from '../runs/index.ts';
import { createXcRoutes } from './routes.ts';
import type { XcServer } from './tiles.ts';

const fetchRouteEstimate = vi.fn<typeof fetchRouteEstimateFn>();
const CLOCK = clockAt('Europe/Vienna', NOW);

beforeEach(() => {
  vi.useFakeTimers();
  fetchRouteEstimate.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

function setup() {
  const build = buildOf({ model: 'icon-d2', id: 'd2-1', cycle: CYCLE, hours: firstHours(48) });
  const api = {
    catalog: async () => [{ model: 'icon-d2', available: true, bounds: [-180, -90, 180, 90], nominalDxMeters: 2200 }],
    latest: async () => build,
    sample: async () => ({ frames: [{ layers: { 'sfc-temp-c': { status: 'ok', value: 20 } } }] }),
    isWithdrawn: () => false
  } as unknown as ApiClient;
  const requests = new RequestCache();
  const runs = createRuns(api, requests, () => NOW, NO_STORAGE);
  const server: XcServer = {
    baseUrl: 'https://example.test',
    request: vi.fn() as unknown as XcServer['request'],
    budget: createPreparationBudget(16 * 1024 * 1024),
    now: () => Date.now(),
    requestTimeoutMs: 10_000
  };
  const routes = createXcRoutes({
    server,
    requests,
    runs,
    clockOf: () => CLOCK,
    isOnline: () => true,
    fetchEstimate: fetchRouteEstimate
  });
  return { build, routes };
}

describe('live XC unflyableDetail conversion', () => {
  it('converts windKmh to SI windMps, preserves airspace fields, and omits unflyableDetail when absent', async () => {
    const { build, routes } = setup();
    const t0 = Date.parse(build.manifest.frames[0]!.validTime);
    const origin = { ...PLACE, alt: 1200 };
    const base: RouteEstimateResponse = {
      version: 1,
      model: 'icon-d2',
      buildId: 'd2-1',
      origin: { lat: PLACE.lat, lon: PLACE.lon, groundM: 1200 },
      localSolarDate: '2026-07-15',
      polar: 'pg-sport',
      trimSpeedKmh: 39,
      routes: [],
      summary: {
        maxOpenKm: 0,
        maxFaiTriangleKm: 0,
        maxFlatTriangleKm: 0,
        maxOutAndReturnKm: 0,
        recommendedMode: null,
        bestStartFrame: null,
        bestBearingDeg: null,
        unflyableReason: 'hazard'
      }
    };

    const readOne = async (
      ms: number,
      unflyableReason: RouteEstimateResponse['summary']['unflyableReason'],
      unflyableDetail?: RouteEstimateResponse['summary']['unflyableDetail']
    ) => {
      fetchRouteEstimate.mockResolvedValueOnce({
        ...base,
        summary: { ...base.summary, unflyableReason, ...(unflyableDetail && { unflyableDetail }) }
      });
      for (let i = 0; i < 3; i++) {
        routes(origin, ms, 'pg-sport', { model: null });
        await vi.advanceTimersByTimeAsync(500);
      }
      return valueOf(routes(origin, ms, 'pg-sport', { model: null }))!;
    };

    const gusts = await readOne(t0, 'hazard', {
      cause: 'gusts',
      scope: 'start',
      windKmh: 63,
      validTime: '2026-07-15T14:00:00.000Z'
    });
    expect(gusts.unflyableReason).toBe('hazard');
    expect(gusts.unflyableDetail).toEqual({
      cause: 'gusts',
      scope: 'start',
      windMps: 63 / 3.6,
      validTime: '2026-07-15T14:00:00.000Z'
    });

    const air = await readOne(t0 + HOUR, 'hazard', {
      cause: 'airspace-ceiling',
      scope: 'start',
      ceilingM: 1981,
      ceilingDatum: 'MSL'
    });
    expect(air.unflyableDetail).toEqual({
      cause: 'airspace-ceiling',
      scope: 'start',
      ceilingM: 1981,
      ceilingDatum: 'MSL'
    });

    const fl = await readOne(t0 + 2 * HOUR, 'hazard', {
      cause: 'airspace-ceiling',
      scope: 'start',
      flightLevel: 75
    });
    expect(fl.unflyableDetail).toEqual({ cause: 'airspace-ceiling', scope: 'start', flightLevel: 75 });

    const legacy = await readOne(t0 + 3 * HOUR, 'no-lift');
    expect([legacy.unflyableReason, legacy.unflyableDetail, 'unflyableDetail' in legacy]).toEqual([
      'no-lift',
      undefined,
      false
    ]);
  });
});
