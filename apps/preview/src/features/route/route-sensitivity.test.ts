import { describe, expect, it, vi } from 'vitest';
import { routeSampleValues } from '@av/client';
import { northbound, departureBuild, delayedStorm } from '../../../../../tests/route-flight-fixture';
import { RouteForecast } from './route-forecast';
import { cumulativeM, type RouteFrame, type RouteSample } from './route-model';
import type { RouteProfile } from './route-profile';
import { groundArrivalRangeMs, integrateRoute, verdict as routeVerdict } from './route-reading';
import { evaluateSensitivity } from './route-sensitivity';

const HOUR = 3_600_000;
const MINUTE = 60_000;

function makeProfile(overrides: Partial<RouteProfile> = {}): RouteProfile {
  const cumulative = cumulativeM(northbound);
  const length = cumulative.at(-1)!;
  return {
    points: northbound,
    cumulative,
    startMs: Date.parse(departureBuild.manifest.frames[0]!.validTime),
    speedMps: 20 / 3.6,
    speedMode: 'air',
    buildId: departureBuild.manifest.buildId,
    legSpeedMps: [20 / 3.6],
    legs: [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }],
    samples: [],
    values: [],
    groundAt: [0, length],
    ground: Float32Array.of(500, 500),
    groundLow: Float32Array.of(500, 500),
    groundMid: Float32Array.of(500, 500),
    turnpointGround: [500, 500],
    ...overrides
  };
}

describe('route sensitivity & ground-average speed', () => {
  it('evaluates +30m, +60m and −5 km/h synchronously via readIfLoaded with zero network requests', () => {
    const routePack = vi.fn();
    const forecast = new RouteForecast({ routePack });
    const frames: RouteFrame[] = departureBuild.manifest.frames.map(f => ({ id: f.id, validMs: Date.parse(f.validTime) }));
    const profile = makeProfile();

    const readSpy = vi.spyOn(forecast, 'readIfLoaded').mockImplementation((_build, sample) => ({
      hit: true,
      value: delayedStorm(sample)
    }));

    const result = evaluateSensitivity(forecast, departureBuild, profile, frames);

    expect(routePack).not.toHaveBeenCalled();
    expect(readSpy).toHaveBeenCalled();
    expect(result.map(s => s.id)).toEqual(['delay30', 'delay60', 'slower']);
    for (const s of result) {
      expect(s.available).toBe(true);
      if (!s.available) continue;
      expect(s.verdict.kind).toBe('hazard');
      expect(s.limitingLeg).toBe(0);
      expect(s.focusAtM).not.toBeNull();
    }
    const [d30, d60, slower] = result;
    expect(d30!.available && d30.startMs).toBe(profile.startMs + 30 * MINUTE);
    expect(d60!.available && d60.startMs).toBe(profile.startMs + 60 * MINUTE);
    expect(slower!.available && slower.startMs).toBe(profile.startMs);
    expect(slower!.available && d30!.available && slower.arrivalMs > profile.startMs + 1.1 * HOUR).toBe(true);
  });

  it('returns unavailable (muted —) when a shifted scenario crosses an unloaded pack boundary, without fetching', () => {
    const routePack = vi.fn();
    const forecast = new RouteForecast({ routePack });
    const frames: RouteFrame[] = departureBuild.manifest.frames.map(f => ({ id: f.id, validMs: Date.parse(f.validTime) }));
    // At 45 km/h on ~60 km (~1h20 flight): +30m (finishes 07:50) and −5 km/h (finishes 07:30) stay in f0..f2, while +60m (finishes 08:20) crosses into unloaded f3.
    const profile = makeProfile({ speedMps: 45 / 3.6 });

    vi.spyOn(forecast, 'readIfLoaded').mockImplementation((_build, sample) => {
      if (sample.frame === 'f3') return { hit: false };
      return { hit: true, value: delayedStorm(sample) };
    });

    const result = evaluateSensitivity(forecast, departureBuild, profile, frames);
    expect(routePack).not.toHaveBeenCalled();
    expect(result.find(s => s.id === 'delay30')?.available).toBe(true);
    expect(result.find(s => s.id === 'delay60')?.available).toBe(false);
    expect(result.find(s => s.id === 'slower')?.available).toBe(true);
  });

  it('marks −5 km/h unavailable at the 5 km/h minimum speed and reports stepHours > 1 on 3-hourly frames', () => {
    const forecast = new RouteForecast({ routePack: vi.fn() });
    const frames: RouteFrame[] = departureBuild.manifest.frames.map(f => ({
      id: f.id, validMs: Date.parse(f.validTime), stepMs: 3 * HOUR
    }));
    const profile = makeProfile({ speedMps: 5 / 3.6 });

    vi.spyOn(forecast, 'readIfLoaded').mockImplementation((_build, sample) => ({
      hit: true,
      value: delayedStorm(sample)
    }));

    const result = evaluateSensitivity(forecast, departureBuild, profile, frames);
    expect(result.find(s => s.id === 'slower')?.available).toBe(false);
    const d30 = result.find(s => s.id === 'delay30')!;
    expect(d30.available).toBe(true);
    if (d30.available) expect(d30.stepHours).toBe(3);
  });

  it('treats Ground speed as achieved ground average without wind vector subtraction or double wind correction', async () => {
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.45 }]; // ~50 km eastbound
    const cumulative = cumulativeM(points);
    const length = cumulative.at(-1)!;
    const startMs = Date.parse('2026-12-08T12:00:00Z');
    const frames: RouteFrame[] = Array.from({ length: 6 }, (_, i) => ({ id: `f${i}`, validMs: startMs + i * HOUR }));
    const speedMps = 25 / 3.6; // 25 km/h
    // Strong 30 km/h headwind (from east = 90°): would stall 25 km/h airspeed, but Ground mode must not subtract wind again.
    const strongHeadwind = {
      ...routeSampleValues({ layers: {} }),
      covered: true, hazard: null, liftMslM: 2200, liftAglM: 1700, climbMps: 2, wStarMps: 2.5,
      windMps: 30 / 3.6, windFromDeg: 90
    };
    const stillSamples = [0, length / 2, length].map(atM => ({
      atM, lat: 0, lon: atM / length * 0.45, leg: 0, etaMs: startMs + atM / speedMps * 1000, frame: 'f0'
    }));
    const stillValues = stillSamples.map(() => strongHeadwind);
    const again = vi.fn(async (moved: readonly RouteSample[]) => moved.map(() => strongHeadwind));

    const air = await integrateRoute(points, { startMs, speedMps, frames, speedMode: 'air' }, { samples: stillSamples, values: stillValues }, again);
    expect(air.legSpeedMps[0]).toBeNull(); // stalled in air mode

    const ground = await integrateRoute(points, { startMs, speedMps, frames, speedMode: 'ground' }, { samples: stillSamples, values: stillValues }, again);
    expect(ground.stallAtM).toBeNull();
    expect(ground.legSpeedMps[0]).toBeCloseTo(speedMps, 4);
    // Leg wind vectors are still collected from the forecast.
    expect(ground.legs[0]!.along).toBeCloseTo(-30 / 3.6, 2);

    // Verdict skips the airspeed headwind slowdown in Ground mode (no second wind correction).
    const airVerdict = routeVerdict(air.samples, air.values, [500, 500, null], air.legs, length, speedMps, null, undefined, undefined, 'air');
    expect(airVerdict.kind).toBe('headwind');
    const groundVerdict = routeVerdict(ground.samples, ground.values, [500, 500, null], ground.legs, length, speedMps, null, undefined, undefined, 'ground');
    expect(groundVerdict.kind).toBe('ceiling');

    // Early/late arrival range around 2 h duration (±20% pace band -> 1h40 to 2h30).
    const [earlyMs, lateMs] = groundArrivalRangeMs(startMs, 2 * HOUR);
    expect(earlyMs).toBeCloseTo(startMs + 100 * MINUTE, -1);
    expect(lateMs).toBeCloseTo(startMs + 150 * MINUTE, -1);
  });
});
