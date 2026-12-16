import { describe, expect, it } from 'vitest';
import type { RouteSampleValues } from '@av/client';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import { collectHazardSpans, traverseRouteHazardCells } from './route-hazards';
import { cumulativeM, planSamples, type RouteFrame } from './route-model';
import { integrateRoute } from './route-reading';

const HOUR = 3_600_000;
const DEG_LAT_M = 111_194.92664455873;

function sampleValue(overrides: Partial<RouteSampleValues> = {}): RouteSampleValues {
  return {
    covered: true,
    noLift: false,
    night: false,
    liftMslM: 2400,
    liftAglM: 1900,
    wStarMps: 2.5,
    climbMps: 2.0,
    cloudBaseM: null,
    overdeveloped: false,
    lowCloud: false,
    thermalTopM: 2400,
    lclM: null,
    windFromDeg: 0,
    windMps: 0,
    hazard: null,
    advisories: [],
    surfaceTempC: null,
    dewPointC: null,
    cloudCoverPercent: null,
    lowCloudPercent: null,
    precipMmHr: 0,
    ...overrides
  };
}

function hourlyBuild(model: 'gfs' | 'icon-eu', hours: readonly number[]) {
  const cycleMs = Date.parse('2026-10-30T00:00:00.000Z');
  const manifestFrames = hours.map(h => {
    const validTime = new Date(cycleMs + h * HOUR).toISOString();
    return {
      id: `f${String(h).padStart(3, '0')}`,
      validTime,
      intervalStart: new Date(cycleMs + (h - 1) * HOUR).toISOString(),
      intervalEnd: validTime
    };
  });
  const build = fixtureBuild({
    model,
    frames: manifestFrames,
    layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate', 'wind-gust-10m', 'star-rating', 'star-rating-reason']
  });
  const routeFrames: RouteFrame[] = manifestFrames.map(f => ({ id: f.id, validMs: Date.parse(f.validTime), stepMs: HOUR }));
  return { build, routeFrames, cycleMs };
}

describe('route-hazards (#863)', () => {
  it('intersects trailing rain intervals on a 20-minute flight from f013 without false-warning on pre-flight rain', () => {
    const { build, routeFrames } = hourlyBuild('gfs', [12, 13, 14, 15]);
    const startMs = routeFrames.find(f => f.id === 'f013')!.validMs;
    const speedMps = 20 / 3.6;
    // 6.67 km northbound leg inside a single GFS cell: 20 minutes from f013 (13:00 -> 13:20).
    const route = [{ lat: 46.5, lon: 8.0 }, { lat: 46.5 + 6_670 / DEG_LAT_M, lon: 8.0 }];
    const length = cumulativeM(route).at(-1)!;

    const traversal = traverseRouteHazardCells(build, route, { startMs, speedMps, frames: routeFrames });
    expect(traversal.samples.some(s => s.frame === 'f013')).toBe(true);
    expect(traversal.samples.some(s => s.frame === 'f014')).toBe(true);

    // 1. Dry f013, 2 mm/h rain in f014 whose trailing accumulation interval (13, 14] overlaps [13:00, 13:20].
    const wetNextValues = traversal.samples.map(s =>
      s.frame === 'f014' ? sampleValue({ hazard: 'rain', precipMmHr: 2.0 }) : sampleValue()
    );
    const wetNextSpans = collectHazardSpans(traversal, wetNextValues);
    expect(wetNextSpans).toHaveLength(1);
    expect(wetNextSpans[0]!.hazard).toBe('rain');
    expect(wetNextSpans[0]!.startM).toBeCloseTo(0, 3);
    expect(wetNextSpans[0]!.endM).toBeCloseTo(length, 1);

    // 2. Reversed: 2 mm/h rain in f013 (12, 13] ended before takeoff; f014 (13, 14] is dry -> no false warning.
    const wetPriorValues = traversal.samples.map(s =>
      s.frame === 'f013' ? sampleValue({ hazard: 'rain', precipMmHr: 2.0 }) : sampleValue()
    );
    expect(collectHazardSpans(traversal, wetPriorValues)).toEqual([]);

    // 3. Instantaneous wind hazard on f013 still applies via snapshot selection.
    const windNowValues = traversal.samples.map(s =>
      s.frame === 'f013' ? sampleValue({ hazard: 'wind-aloft' }) : sampleValue()
    );
    const windNowSpans = collectHazardSpans(traversal, windNowValues);
    expect(windNowSpans).toHaveLength(1);
    expect(windNowSpans[0]!.hazard).toBe('wind-aloft');
  });

  it('intersects trailing max-gust intervals on models with interval-maximum gusts', () => {
    const { build, routeFrames } = hourlyBuild('icon-eu', [12, 13, 14, 15]);
    const startMs = routeFrames.find(f => f.id === 'f013')!.validMs;
    const speedMps = 20 / 3.6;
    const route = [{ lat: 46.5, lon: 8.0 }, { lat: 46.5 + 6_670 / DEG_LAT_M, lon: 8.0 }];

    const traversal = traverseRouteHazardCells(build, route, { startMs, speedMps, frames: routeFrames });

    // Gust hazard in f014 trailing interval (13, 14] is detected.
    const gustNext = traversal.samples.map(s =>
      s.frame === 'f014' ? sampleValue({ hazard: 'gusts' }) : sampleValue()
    );
    expect(collectHazardSpans(traversal, gustNext).some(s => s.hazard === 'gusts')).toBe(true);

    // Gust hazard only in f013 trailing interval (12, 13] before takeoff does not false-warn.
    const gustPrior = traversal.samples.map(s =>
      s.frame === 'f013' ? sampleValue({ hazard: 'gusts' }) : sampleValue()
    );
    expect(collectHazardSpans(traversal, gustPrior)).toEqual([]);
  });

  it('splits at speed-change boundaries first so an 8 km/h -> 18 km/h flight places the storm at 4.000 km', async () => {
    const { build, routeFrames } = hourlyBuild('gfs', [12, 13, 14, 15]);
    const startMs = routeFrames.find(f => f.id === 'f013')!.validMs;
    // 9.99 km northbound leg inside a single GFS cell.
    const route = [{ lat: 46.5, lon: 8.0 }, { lat: 46.5 + 9_990 / DEG_LAT_M, lon: 8.0 }];
    const length = cumulativeM(route).at(-1)!;
    const slowMps = 8 / 3.6;
    const fastMps = 18 / 3.6;

    // 8 km/h for 30 min = 4.000 km, then 18 km/h for the remaining 5.99 km.
    // The f013 -> f014 snapshot boundary at +30 min lands exactly at 4.000 km (not ~5.998 km).
    const speedSpans = [
      { startM: 0, endM: 4_000, speedMps: slowMps },
      { startM: 4_000, endM: length, speedMps: fastMps }
    ];
    const traversal = traverseRouteHazardCells(build, route, {
      startMs,
      speedMps: fastMps,
      frames: routeFrames,
      speedSpans
    });
    const stormValues = traversal.samples.map(s =>
      s.frame === 'f014' ? sampleValue({ hazard: 'storm' }) : sampleValue()
    );
    const spans = collectHazardSpans(traversal, stormValues);
    expect(spans).toHaveLength(1);
    expect(spans[0]!.hazard).toBe('storm');
    expect(spans[0]!.startM).toBeCloseTo(4_000, 1);
    expect(spans[0]!.endM).toBeCloseTo(length, 1);

    // End-to-end with causal departure integration (#819): 18 km/h airspeed against 10 km/h headwind in f013
    // yields 8 km/h for 30 min (4.000 km), switching to calm 18 km/h at f014 (+30 min).
    const plan = { startMs, speedMps: fastMps, minSpacingM: 1_000, perFrame: 20, frames: routeFrames };
    const still = planSamples(route, plan);
    const windAt = (frame: string | null) =>
      frame === 'f013'
        ? sampleValue({ windFromDeg: 0, windMps: 10 / 3.6 })
        : sampleValue({ windFromDeg: 0, windMps: 0, hazard: frame === 'f014' ? 'storm' : null });
    const integrated = await integrateRoute(
      route,
      plan,
      { samples: still, values: still.map(s => windAt(s.frame)) },
      async moved => moved.map(s => windAt(s.frame))
    );
    expect(integrated.speedSpans).toHaveLength(2);
    expect(integrated.speedSpans[0]!.endM).toBeCloseTo(4_000, 1);

    const causalTrav = traverseRouteHazardCells(build, route, {
      startMs,
      speedMps: fastMps,
      frames: routeFrames,
      legSpeedMps: integrated.legSpeedMps,
      speedSpans: integrated.speedSpans,
      stallAtM: integrated.stallAtM
    });
    const causalSpans = collectHazardSpans(causalTrav, causalTrav.samples.map(s => windAt(s.frame)));
    expect(causalSpans).toHaveLength(1);
    expect(causalSpans[0]!.hazard).toBe('storm');
    expect(causalSpans[0]!.startM).toBeCloseTo(4_000, 1);
    expect(causalSpans[0]!.endM).toBeCloseTo(length, 1);
  });
});
