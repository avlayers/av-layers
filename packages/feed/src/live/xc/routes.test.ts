/** Live `/route-estimate` XC task reader tests. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError, createPreparationBudget, type ApiClient } from '@av/client';
import type { fetchRouteEstimate as fetchRouteEstimateFn } from '@av/client/xc';
import type { RouteEstimateResponse } from '@av/contracts/xc-route';
import { between, boxOf, latLon, lengthOf, xy } from '@av/pilot';
import { buildOf, CYCLE, firstHours, HOUR, NO_STORAGE, NOW, PLACE } from '../../../test/served.ts';
import { clockAt } from '../../clock.ts';
import { valueOf } from '../../reading.ts';
import { RequestCache } from '../requests.ts';
import { createRuns } from '../runs/index.ts';
import { createLiveFeed } from '../index.ts';
import { createXcRoutes } from './routes.ts';
import type { XcServer } from './tiles.ts';

const fetchRouteEstimate = vi.fn<typeof fetchRouteEstimateFn>();

beforeEach(() => {
  vi.useFakeTimers();
  fetchRouteEstimate.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

const CLOCK = clockAt('Europe/Vienna', NOW);

const defaultBuild = buildOf({ model: 'icon-d2', id: 'd2-1', cycle: CYCLE, hours: firstHours(48) });

function harness(online = true, build = defaultBuild, fallback = false) {
  const wide = buildOf({ model: 'gfs', id: 'wide', cycle: CYCLE, hours: firstHours(96) });
  const api = {
    catalog: async () =>
      (fallback ? [build, wide] : [build]).map(({ manifest: { model } }) => ({
        model,
        available: true,
        bounds: [-180, -90, 180, 90],
        nominalDxMeters: model === 'gfs' ? 25000 : 2200
      })),
    latest: async (model: string) => (model === 'gfs' ? wide : build),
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
  let isOnline = online;
  const routes = createXcRoutes({
    server,
    requests,
    runs,
    clockOf: () => CLOCK,
    isOnline: () => isOnline,
    fetchEstimate: fetchRouteEstimate
  });
  return {
    build,
    routes,
    requests,
    setOnline: (v: boolean) => {
      isOnline = v;
    }
  };
}

const sampleResponse = (t0: number): RouteEstimateResponse => ({
  version: 1,
  model: 'icon-d2',
  buildId: 'd2-1',
  origin: { lat: PLACE.lat, lon: PLACE.lon, groundM: 1200 },
  localSolarDate: '2026-07-15',
  polar: 'pg-sport',
  trimSpeedKmh: 39,
  routes: [
    {
      mode: 'fai',
      closed: true,
      startFrame: 'f001',
      durationMinutes: 180,
      distanceKm: 72.4,
      xcMultiplier: 1.4,
      xcPoints: 101.4,
      legShares: [0.34, 0.33, 0.33],
      legSpeedsKmh: [21.6, 28.8, 25.2],
      launchDwellSeconds: 600,
      startTime: new Date(t0).toISOString(),
      arrivalTime: new Date(t0 + 3 * HOUR).toISOString(),
      averageSpeedKmh: 24.1,
      cruxClearanceM: 500,
      meanClimbMps: 2.1,
      robustLate30m: true,
      domainClipped: false,
      turnpoints: [
        { lat: PLACE.lat + 0.001, lon: PLACE.lon + 0.001, name: 'Launch' },
        { lat: PLACE.lat + 0.1, lon: PLACE.lon + 0.1 },
        { lat: PLACE.lat + 0.1, lon: PLACE.lon - 0.1 },
        { lat: PLACE.lat + 0.001, lon: PLACE.lon + 0.001, name: 'Launch' }
      ]
    }
  ],
  summary: {
    maxOpenKm: 90,
    maxFaiTriangleKm: 72.4,
    maxFlatTriangleKm: 64,
    maxOutAndReturnKm: 58,
    recommendedMode: 'fai',
    bestStartFrame: 'f001',
    bestBearingDeg: 90,
    unflyableReason: null
  }
});

describe('live XC route estimates', () => {
  it('debounces with DELAY_MS, converts to SI units, and anchors origin/closing turnpoints', async () => {
    const h = harness();
    const t0 = Date.parse(h.build.manifest.frames[0]!.validTime);
    fetchRouteEstimate.mockResolvedValue(sampleResponse(t0));
    const origin = { ...PLACE, alt: 1200 };

    for (let i = 0; i < 3; i++) {
      h.routes(origin, t0, 'pg-sport', { model: null });
      await vi.advanceTimersByTimeAsync(50);
    }
    const est = valueOf(h.routes(origin, t0, 'pg-sport', { model: null }))!;
    expect(fetchRouteEstimate).toHaveBeenCalledTimes(1);
    expect(est.polar).toBe('pg-sport');
    const task = est.routes[0]!;
    expect(task.metres).toBeCloseTo(lengthOf(task.turnpoints.map(tp => tp.at)), 1);
    expect(task.launchDwellS).toBe(600);
    expect(task.legSpeeds?.map(v => Math.round(v * 100) / 100)).toEqual([6, 8, 7]);
    expect(task.turnpoints[0]!.at).toEqual(xy(origin.lat, origin.lon));
    expect(task.turnpoints[3]!.at).toEqual(xy(origin.lat, origin.lon));
    expect(task.windAdvisory).toBeUndefined();
    expect('windAdvisory' in task).toBe(false);

    const windyRes = sampleResponse(t0 + HOUR);
    fetchRouteEstimate.mockResolvedValueOnce({
      ...windyRes,
      routes: [{ ...windyRes.routes[0]!, windAdvisory: true }]
    });
    h.routes(origin, t0 + HOUR, 'pg-sport', { model: null });
    await vi.advanceTimersByTimeAsync(50);
    expect(fetchRouteEstimate).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(400);
    expect(fetchRouteEstimate).toHaveBeenCalledTimes(2);
    expect(valueOf(h.routes(origin, t0 + HOUR, 'pg-sport', { model: null }))!.routes[0]!.windAdvisory).toBe(true);

    const read = vi.spyOn(h.requests, 'read');
    fetchRouteEstimate.mockResolvedValueOnce({ ...sampleResponse(t0), controlled: 'include' });
    const included = () => h.routes(origin, t0, 'pg-sport', { model: null }, 'hour', 'include');
    expect(included().state).toBe('loading');
    await vi.advanceTimersByTimeAsync(500);
    const allowed = included();
    const repeat = read.mock.calls.findLast(([tag]) => tag === 'xc-routes')?.[3]?.repeat;
    expect(repeat?.()).toBe(allowed);
    expect(valueOf(allowed)?.controlled).toBe('include');
    expect(valueOf(h.routes(origin, t0, 'pg-sport', { model: null }))).toBe(est);
    expect(fetchRouteEstimate.mock.calls.at(-1)?.[2].controlled).toBe('include');
  });

  it('maps 404 outside-domain and 409 product-unavailable cleanly and recovers offline on retry', async () => {
    const h = harness(false);
    const t0 = Date.parse(h.build.manifest.frames[0]!.validTime);
    const origin = { ...PLACE, alt: 1200 };

    for (let i = 0; i < 3; i++) {
      h.routes(origin, t0, 'pg-sport', { model: null });
      await vi.advanceTimersByTimeAsync(50);
    }
    await vi.advanceTimersByTimeAsync(500);
    expect(h.routes(origin, t0, 'pg-sport', { model: null })).toEqual({ state: 'blank', why: 'offline' });

    h.setOnline(true);
    fetchRouteEstimate.mockRejectedValueOnce(new ApiError(404, 'outside-domain', 'outside'));
    h.requests.retry();
    h.routes(origin, t0, 'pg-sport', { model: null });
    await vi.advanceTimersByTimeAsync(500);
    expect(h.routes(origin, t0, 'pg-sport', { model: null })).toEqual({ state: 'blank', why: 'outside' });

    fetchRouteEstimate.mockRejectedValueOnce(new ApiError(409, 'product-unavailable', 'no-xc'));
    h.routes(origin, t0 + HOUR, 'pg-sport', { model: null });
    await vi.advanceTimersByTimeAsync(500);
    expect(h.routes(origin, t0 + HOUR, 'pg-sport', { model: null })).toEqual({
      state: 'blank',
      why: 'unserved',
      gap: 'layer'
    });
  });

  it('normalizes wrapped longitudes and drops out-of-range ground elevations before calling /route-estimate', async () => {
    const h = harness();
    const t0 = Date.parse(h.build.manifest.frames[0]!.validTime);
    fetchRouteEstimate.mockResolvedValue(sampleResponse(t0));
    const wrapped = { lat: PLACE.lat, lon: PLACE.lon + 360, alt: 12_000 };

    for (let i = 0; i < 3; i++) {
      h.routes(wrapped, t0, 'pg-sport', { model: null });
      await vi.advanceTimersByTimeAsync(50);
    }
    await vi.advanceTimersByTimeAsync(500);
    expect(fetchRouteEstimate).toHaveBeenCalledTimes(1);
    const req = fetchRouteEstimate.mock.calls[0]![2] as { lon: number; ground?: number };
    expect(req.lon).toBeCloseTo(PLACE.lon, 5);
    expect(req.ground).toBeUndefined();
  });

  it('keeps xcRoutes offline and loads/degrades lazy XC chunk cleanly when offline', async () => {
    vi.useRealTimers();
    const original = Object.getOwnPropertyDescriptor(navigator, 'onLine');
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    const failChunk = vi.fn(async () => {
      throw new Error('chunk not precached');
    });
    const live = createLiveFeed({
      api: 'https://example.test',
      fetch: vi.fn() as unknown as typeof fetch,
      loadXc: failChunk
    });
    try {
      expect(live.xcRoutes({ lat: 47, lon: 12 }, NOW, 'pg-sport', { model: null })).toEqual({
        state: 'blank',
        why: 'offline'
      });
      expect(failChunk).not.toHaveBeenCalled();

      const [cx, cy] = xy(47, 12);
      const box = [cx - 5000, cy - 5000, cx + 5000, cy + 5000] as const;
      expect(live.xc({ shape: 'open', window: 'hour', polar: 'pg-sport' }, NOW, box, { model: null })).toEqual({
        state: 'loading'
      });
      await vi.waitFor(() => {
        expect(live.xc({ shape: 'open', window: 'hour', polar: 'pg-sport' }, NOW, box, { model: null })).toEqual({
          state: 'blank',
          why: 'offline'
        });
      });
      await live.zoned;
    } finally {
      live.dispose();
      if (original) Object.defineProperty(navigator, 'onLine', original);
      else Reflect.deleteProperty(navigator, 'onLine');
    }
  });

  it('prefetches route estimates for a newer run via repeat so renewal does not flash blank', async () => {
    const build1 = buildOf({ model: 'icon-d2', id: 'd2-1', cycle: CYCLE, hours: firstHours(48) });
    const build2 = buildOf({ model: 'icon-d2', id: 'd2-2', cycle: CYCLE + 6 * HOUR, hours: firstHours(48) });
    let current = build1;
    const api = {
      catalog: async () => [
        {
          model: 'icon-d2',
          cycle: current.manifest.cycle,
          latestBuildId: current.manifest.buildId,
          expiresAt: current.manifest.expiresAt,
          available: true,
          bounds: [-180, -90, 180, 90],
          nominalDxMeters: 2200
        }
      ],
      latest: async () => current,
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
    const t0 = Date.parse(build2.manifest.frames[4]!.validTime);
    const origin = { ...PLACE, alt: 1200 };
    fetchRouteEstimate.mockImplementation(async (_opts: unknown, b: typeof build1) => ({
      ...sampleResponse(t0),
      buildId: b.manifest.buildId
    }));

    const draw = () => {
      requests.beginDraw();
      const reading = routes(origin, t0, 'pg-sport', { model: null });
      requests.endDraw();
      return reading;
    };
    for (let i = 0; i < 4; i++) {
      draw();
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(valueOf(draw())?.from.cycle).toBe(CYCLE);

    /* Publish build2: renew() prefetches d2-2 route estimate before switching */
    current = build2;
    const renewing = runs.renew();
    await vi.advanceTimersByTimeAsync(200);
    await renewing;

    /* Immediately ready on the next draw with zero blank flash */
    const after = draw();
    expect(after.state).toBe('ready');
    expect(valueOf(after)!.from.cycle).toBe(CYCLE + 6 * HOUR);
    expect(fetchRouteEstimate).toHaveBeenCalledTimes(2);
  });

  it('keeps date-line-crossing XC tasks continuous with short length, canonical requests, and midpoints near ±180°', async () => {
    const h = harness();
    const t0 = Date.parse(h.build.manifest.frames[0]!.validTime);
    const origin = { lat: 65.9, lon: 179.9, alt: 420 };
    const crossing: RouteEstimateResponse = {
      ...sampleResponse(t0),
      origin: { lat: origin.lat, lon: origin.lon, groundM: 420 },
      routes: [
        {
          ...sampleResponse(t0).routes[0]!,
          mode: 'oar',
          closed: true,
          distanceKm: 18.2,
          legShares: [0.5, 0.5],
          legSpeedsKmh: [21.6, 25.2],
          turnpoints: [
            { lat: 65.9002, lon: 179.9001, name: 'Anadyr', groundM: 420 },
            { lat: 65.9, lon: -179.9, name: 'Far Turn', groundM: 610 },
            { lat: 65.9002, lon: 179.9001, name: 'Anadyr', groundM: 420 }
          ]
        },
        {
          ...sampleResponse(t0).routes[0]!,
          mode: 'open',
          closed: false,
          distanceKm: 22,
          xcMultiplier: 1,
          xcPoints: 22,
          legShares: [1],
          legSpeedsKmh: [26],
          turnpoints: [
            { lat: 65.9, lon: 179.9, name: 'Anadyr' },
            { lat: 65.9, lon: -179.88 }
          ]
        }
      ]
    };
    fetchRouteEstimate.mockResolvedValue(crossing);

    for (let i = 0; i < 3; i++) {
      h.routes({ ...origin, lon: origin.lon + 360 }, t0, 'pg-sport', { model: null });
      await vi.advanceTimersByTimeAsync(50);
    }
    await vi.advanceTimersByTimeAsync(400);
    const est = valueOf(h.routes(origin, t0, 'pg-sport', { model: null }))!;
    const req = fetchRouteEstimate.mock.calls[0]![2] as { lon: number };
    expect(req.lon).toBeCloseTo(179.9, 5);
    const task = est.routes[0]!;
    const pts = task.turnpoints.map(tp => tp.at);
    const [x0, , x1] = boxOf(pts);
    expect(x1 - x0).toBeLessThan(300);
    expect(task.metres).toBeCloseTo(lengthOf(pts), 1);
    expect(task.metres).toBeGreaterThan(17_500);
    expect(task.metres).toBeLessThan(19_000);
    expect(pts[0]).toEqual(xy(origin.lat, origin.lon));
    expect(pts[2]).toEqual(pts[0]);
    expect(task.turnpoints.map(tp => tp.name)).toEqual(['Anadyr', 'Far Turn', 'Anadyr']);
    expect(task.turnpoints.map(tp => tp.groundM)).toEqual([420, 610, 420]);
    expect(task.legSpeeds).toHaveLength(2);
    const mid = latLon(between(pts[0]!, pts[1]!, 0.5));
    expect(Math.abs(mid.lon)).toBeGreaterThan(179.95);
    expect(latLon(pts[1]!).lon).toBeCloseTo(-179.9, 5);
    const openTask = est.routes[1]!;
    expect(openTask.metres).toBeLessThan(15_000);
    expect(openTask.turnpoints[1]!.at[0]).toBeGreaterThan(openTask.turnpoints[0]!.at[0]);
  });

  it.each([false, true])(
    'uses afternoon coverage for Day and exact coverage for Hour (fallback %s)',
    async fallback => {
      const noon = CLOCK.ms(12);
      vi.setSystemTime(CYCLE + 16 * HOUR + 5 * 60000);
      const fine = buildOf({ model: 'icon-eu', id: 'eu', cycle: CYCLE + 12 * HOUR, hours: firstHours(48) });
      const h = harness(true, fine, fallback);
      fetchRouteEstimate.mockResolvedValue(sampleResponse(noon));
      const read = async (at: number, mode: 'day' | 'hour') => {
        const ask = () => h.routes(PLACE, at, 'pg-sport', { model: null }, mode);
        for (let i = 0; i < 5 && ask().state === 'loading'; i++) await vi.advanceTimersByTimeAsync(500);
        return ask();
      };
      expect(valueOf(await read(noon, 'day'))?.from.buildId).toBe('eu');
      await read(noon, 'day');
      expect(valueOf(await read(noon + 24 * HOUR, 'day'))?.from.buildId).toBe('eu');
      const hour = await read(noon, 'hour');
      if (fallback) expect(valueOf(hour)?.from.buildId).toBe('wide');
      else expect(hour).toEqual({ state: 'blank', why: 'outside' });
      expect(fetchRouteEstimate.mock.calls.map(([, b, q]) => [b.manifest.buildId, q.time])).toEqual([
        ['eu', '2026-08-13T16:15:00.000Z'],
        ['eu', '2026-08-14'],
        ...(fallback ? [['wide', '2026-08-13T10:00:00.000Z']] : [])
      ]);
    }
  );
  it.each([
    { hours: [6, 7, 8, 9, 10, 11, 12, 13], shown: 4 },
    { hours: [7, 8, 9, 10, 17, 18], shown: 6 },
    { hours: [13, 14, 15, 16, 17, 18], shown: 2 },
    { hours: [11, 12, 13, 14], shown: 4 },
    { hours: [20, 21, 22, 23], shown: 4 }
  ])('skips unmapped, gapped or night-only coverage $hours', async ({ hours, shown }) => {
    vi.setSystemTime(CYCLE + 16 * HOUR);
    const h = harness(true, buildOf({ model: 'icon-eu', id: 'eu', cycle: CYCLE, hours, shown }), true);
    fetchRouteEstimate.mockResolvedValue(sampleResponse(NOW));
    const ask = () => h.routes(PLACE, CLOCK.ms(12), 'pg-sport', { model: null }, 'day');
    for (let i = 0; i < 5 && ask().state === 'loading'; i++) await vi.advanceTimersByTimeAsync(500);
    expect(valueOf(ask())?.from.buildId).toBe('wide');
    expect(fetchRouteEstimate).toHaveBeenCalledTimes(1);
  });

  it('deduplicates solar-day requests in day mode, scores 5-TP ridge-baseline perimeter, and preserves windAdvisory', async () => {
    const h = harness();
    const t0 = Date.parse(h.build.manifest.frames[0]!.validTime) + 30 * HOUR;
    const expectedDate = new Date(t0).toISOString().slice(0, 10);
    const ridgeRes: RouteEstimateResponse = {
      ...sampleResponse(t0),
      routes: [
        {
          ...sampleResponse(t0).routes[0]!,
          distanceKm: 60,
          xcMultiplier: 1.6,
          xcPoints: 96,
          legSpeedsKmh: [12, 46, 38, 39],
          windAdvisory: true,
          turnpoints: [
            { lat: PLACE.lat, lon: PLACE.lon, name: 'Launch' },
            { lat: PLACE.lat, lon: PLACE.lon + 0.1 },
            { lat: PLACE.lat + 0.18, lon: PLACE.lon },
            { lat: PLACE.lat, lon: PLACE.lon - 0.1 },
            { lat: PLACE.lat, lon: PLACE.lon, name: 'Launch' }
          ]
        }
      ]
    };
    fetchRouteEstimate.mockResolvedValue(ridgeRes);
    const origin = { ...PLACE, alt: 1200 };

    for (let i = 0; i < 3; i++) {
      h.routes(origin, t0, 'pg-sport', { model: null }, 'day');
      await vi.advanceTimersByTimeAsync(50);
    }
    await vi.advanceTimersByTimeAsync(500);
    h.routes(origin, t0 + 3 * HOUR, 'pg-sport', { model: null }, 'day');
    await vi.advanceTimersByTimeAsync(500);
    expect(fetchRouteEstimate).toHaveBeenCalledTimes(1);
    const req = fetchRouteEstimate.mock.calls[0]![2] as { time: string };
    expect(req.time).toBe(expectedDate);

    const est = valueOf(h.routes(origin, t0, 'pg-sport', { model: null }, 'day'))!;
    const task = est.routes[0]!;
    const tri = [task.turnpoints[1]!.at, task.turnpoints[2]!.at, task.turnpoints[3]!.at, task.turnpoints[1]!.at];
    expect(task.metres).toBeCloseTo(lengthOf(tri), 1);
    expect(task.windAdvisory).toBe(true);
  });
});
