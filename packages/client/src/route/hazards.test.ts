import { describe, expect, it, vi } from 'vitest';
import { routeSampleValues, type RouteSampleValues } from '../client-route.ts';
import { STAR_CHECK_GUSTS, STAR_CHECK_HAZARD_INPUT_MISSING, STAR_CHECK_WIND_LOW, STAR_CHECK_WIND_PROFILE_MISSING, STAR_FLAG_WET } from '@av/soaring';
import { starHour } from '~tests/hour-fixture';
import { fixtureBuild } from '~tests/forecast-fixture';
import { RouteForecast } from './forecast.ts';
import { applyHazardSpans, arrivalInterval, collectHazardSpans, traverseRouteHazardCells } from './hazards.ts';
import { flightScore, planFlight, readFlight } from './hours.ts';
import { cumulativeM, planSamples, type RouteFrame } from './model.ts';
import { clearedGround, crux, hazardRuns, integrateRoute, legWinds, verdict, type GroundLine } from './reading.ts';

const HOUR = 3_600_000;
const DEG_LAT_M = 111_194.92664455873;

it('ends trailing fields at the exact boundary and keeps a zero-duration initial snapshot only at its instant', () => {
  const [first, next] = fixtureBuild().manifest.frames;
  const t = Date.parse(first!.validTime);
  expect(arrivalInterval([first!, next!], t, t)).toBe(first);
  expect(arrivalInterval([first!, next!], t + 1, t)).toBe(next);
  const zero = { ...first!, intervalStart: first!.intervalEnd };
  expect(arrivalInterval([zero], t, t)).toBe(zero);
  expect(arrivalInterval([zero], t + 1, t)).toBeUndefined();
});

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
  it.each([0, 5])('scores overlapping ICON-EU hazards and gaps departing at 13:0%i', async minute => {
    const { build, routeFrames, cycleMs } = hourlyBuild('icon-eu', [12, 13, 14, 15]);
    const route = [{ lat: 46.5, lon: 8 }, { lat: 46.56, lon: 8 }], cumulative = cumulativeM(route);
    const length = cumulative.at(-1)!, speed = 20 / 3.6;
    const line = { groundAt: [0, length], ground: [500, 500], cumulative, turnpointGround: [500, 500] };
    const plan = planFlight(build, route, routeFrames, cycleMs + 13 * HOUR + minute * 60_000, speed);
    const clearLayers = {
      'usable-lift-msl': 2500, 'usable-lift-agl': 2000, 'thermal-velocity': 3, 'storm-level': 0,
      'bl-mean-wind-u': 0, 'bl-mean-wind-v': 0, 'precip-rate': 0
    };
    const at = (factor: 'climb' | 'wind-low' | 'rain', checks = 0) => routeSampleValues(starHour(
      factor === 'climb' ? 2 : 'hazard', factor, factor === 'rain' ? STAR_FLAG_WET : 0,
      { ...clearLayers, 'precip-rate': factor === 'rain' ? 2 : 0 }, checks), build);
    const clear = at('climb');
    const check = async (current: RouteSampleValues, next: RouteSampleValues, crossed = current) => {
      const forecast = new RouteForecast({ routePack: vi.fn() });
      vi.spyOn(forecast, 'read').mockImplementation(async (_, samples, _signal, _priority, _progress, _lost, _held, reader) =>
        samples.map(s => s.frame === 'f013' ? reader ? crossed : current : next));
      const flight = await readFlight(forecast, build, route, plan, new AbortController().signal, new Set());
      const columns = applyHazardSpans(flight.samples, flight.values, length, flight.hazardSpans);
      return { ...flightScore(line, flight, speed), columns: [...new Set(columns.map(v => v?.hazard))] };
    };
    // Dropping an expired warning must preserve the missing snapshot checks.
    for (const value of [
      routeSampleValues(starHour('hazard', 'gusts', 0, { ...clearLayers, 'storm-level': null }, STAR_CHECK_GUSTS), build),
      routeSampleValues(starHour(2, null, 0, { ...clearLayers, 'precip-rate': 2 }), build)
    ]) {
      const result = await check(value, clear);
      if (minute === 0) expect(result.shown.kind).toBe('hazard');
      else expect(result).toMatchObject({ shown: { kind: 'unchecked' }, chip: { condition: 'none', hazard: false } });
    }
    const combined = at('wind-low', STAR_CHECK_WIND_LOW | STAR_CHECK_GUSTS);
    expect(await check(clear, combined)).toMatchObject({
      shown: { kind: 'hazard', factor: 'gusts' }, chip: { condition: 'hazard', hazard: true }, columns: ['gusts']
    });
    expect(await check(at('rain', STAR_CHECK_WIND_LOW), clear)).toMatchObject({
      shown: { kind: 'hazard', factor: 'wind-low' }, chip: { condition: 'hazard' }, columns: ['wind-low']
    });
    expect(await check(clear, at('climb', STAR_CHECK_HAZARD_INPUT_MISSING))).toMatchObject({
      shown: { kind: 'unchecked' }, chip: { condition: 'none', hazard: false }
    });
    expect(await check(clear, at('wind-low', STAR_CHECK_WIND_LOW | STAR_CHECK_GUSTS | STAR_CHECK_HAZARD_INPUT_MISSING)))
      .toMatchObject({ shown: { kind: 'hazard', factor: 'gusts' }, chip: { condition: 'hazard' } });
    expect((await check(clear, clear, at('climb', STAR_CHECK_WIND_PROFILE_MISSING))).shown.kind).toBe('unchecked');
    // Only the gust/rain interval of 14:00 is occupied. Its instantaneous wind profile is irrelevant.
    expect((await check(clear, at('climb', STAR_CHECK_WIND_PROFILE_MISSING))).chip.condition).toBe('good');
    // Stripping trailing bilinear rain at a snapshot departure preserves a softened ½★ wind-aloft caution as 'advisory' rather than green 'good'.
    const bilinearRainOnSoftWind = routeSampleValues(starHour(0.5, 'wind-aloft', STAR_FLAG_WET, { ...clearLayers, 'precip-rate': 1.4 }, 4), build);
    const strippedRain = await check(bilinearRainOnSoftWind, clear);
    if (minute === 5) expect(strippedRain).toMatchObject({ chip: { condition: 'advisory', hazard: false }, columns: [null] });
  });

  it('keeps the departure unrated when a headwind hides a missing crossed interval', async () => {
    const { build, routeFrames, cycleMs } = hourlyBuild('icon-eu', [12, 13, 14, 15]);
    const route = [{ lat: 46.5, lon: 8 }, { lat: 46.52, lon: 8 }], cumulative = cumulativeM(route);
    const speed = 20 / 3.6, line = { groundAt: cumulative, ground: [500, 500], cumulative, turnpointGround: [500, 500] };
    const plan = planFlight(build, route, routeFrames, cycleMs + 13 * HOUR + 5 * 60_000, speed);
    const forecast = new RouteForecast({ routePack: vi.fn() });
    vi.spyOn(forecast, 'read').mockImplementation(async (_, samples) =>
      samples.map(s => s.frame === 'f014' ? null : sampleValue({ windMps: 3 })));
    const flight = await readFlight(forecast, build, route, plan, new AbortController().signal, new Set());
    expect(flightScore(line, flight, speed)).toMatchObject({ shown: { kind: 'headwind' }, chip: { condition: 'none' } });
  });

  it.each([[0, 'rain', 'f013'], [5, 'gusts', 'f014']] as const)('limits a 13:0%i snapshot to the interval containing that instant', (minute, hazard, startFrame) => {
    const { build, routeFrames, cycleMs } = hourlyBuild('icon-eu', [13, 14]);
    const route = [{ lat: 46.5, lon: 8 }, { lat: 46.56, lon: 8 }];
    const startMs = cycleMs + 13 * HOUR + minute * 60_000;
    const traversal = traverseRouteHazardCells(build, route, { fixed: true, startMs, speedMps: 20 / 3.6, frames: routeFrames });
    const values = traversal.samples.map(s => sampleValue({ hazard: s.frame === 'f013' ? 'rain' : 'gusts' }));
    expect(collectHazardSpans(traversal, values)).toEqual([{ startM: 0, endM: cumulativeM(route).at(-1), hazard, startFrame }]);
  });

  it('intersects trailing rain intervals on a 20-minute flight from f013, keeping an interval ending at takeoff', () => {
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

    // 2. Reversed: 2 mm/h rain in f013 (12, 13] ends exactly at takeoff (13:00); kept as a takeoff hazard span (#1079).
    const wetPriorValues = traversal.samples.map(s =>
      s.frame === 'f013' ? sampleValue({ hazard: 'rain', precipMmHr: 2.0 }) : sampleValue()
    );
    expect(collectHazardSpans(traversal, wetPriorValues)).toEqual([{ startM: 0, endM: 0, hazard: 'rain', startFrame: 'f013' }]);

    // 3. Departing 5 minutes after f013 ended (13:05): f013 (12, 13] ended before takeoff -> no false warning.
    const laterTraversal = traverseRouteHazardCells(build, route, { startMs: startMs + 5 * 60_000, speedMps, frames: routeFrames });
    const laterPriorValues = laterTraversal.samples.map(s =>
      s.frame === 'f013' ? sampleValue({ hazard: 'rain', precipMmHr: 2.0 }) : sampleValue()
    );
    expect(collectHazardSpans(laterTraversal, laterPriorValues)).toEqual([]);

    // 4. Instantaneous wind hazard on f013 still applies via snapshot selection.
    const windNowValues = traversal.samples.map(s =>
      s.frame === 'f013' ? sampleValue({ hazard: 'wind-aloft' }) : sampleValue()
    );
    const windNowSpans = collectHazardSpans(traversal, windNowValues);
    expect(windNowSpans).toHaveLength(1);
    expect(windNowSpans[0]!.hazard).toBe('wind-aloft');
  });

  it('reads showers on the trailing rain interval, like rain (#1999)', () => {
    const { build, routeFrames } = hourlyBuild('gfs', [12, 13, 14, 15]);
    const startMs = routeFrames.find(f => f.id === 'f013')!.validMs, speedMps = 20 / 3.6;
    const route = [{ lat: 46.5, lon: 8.0 }, { lat: 46.5 + 6_670 / DEG_LAT_M, lon: 8.0 }];
    // 0.6 mm/h stays below the rain hazard, so only the showers rule can raise these spans.
    const showersIn = (traversal: ReturnType<typeof traverseRouteHazardCells>, frame: string) => collectHazardSpans(traversal,
      traversal.samples.map(s => s.frame === frame ? sampleValue({ hazard: 'showers', precipMmHr: 0.6 }) : sampleValue()));
    // Showers in f014 (13, 14] fall during the 13:00-13:20 flight.
    const now = traverseRouteHazardCells(build, route, { startMs, speedMps, frames: routeFrames });
    expect(showersIn(now, 'f014').map(s => s.hazard)).toEqual(['showers']);
    // Showers in f013 (12, 13] end exactly at a 13:00 takeoff: kept as a takeoff span (#1079).
    expect(showersIn(now, 'f013')).toEqual([{ startM: 0, endM: 0, hazard: 'showers', startFrame: 'f013' }]);
    // They ended before a 13:05 takeoff.
    const later = traverseRouteHazardCells(build, route, { startMs: startMs + 5 * 60_000, speedMps, frames: routeFrames });
    expect(showersIn(later, 'f013')).toEqual([]);
  });

  it('intersects trailing max-gust intervals on models with interval-maximum gusts, keeping gusts ending at takeoff', () => {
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

    // Gust hazard in f013 trailing interval (12, 13] ending at takeoff (13:00) is kept (#1079).
    const gustPrior = traversal.samples.map(s =>
      s.frame === 'f013' ? sampleValue({ hazard: 'gusts' }) : sampleValue()
    );
    expect(collectHazardSpans(traversal, gustPrior)).toEqual([{ startM: 0, endM: 0, hazard: 'gusts', startFrame: 'f013' }]);

    // Gust hazard in f013 (12, 13] on a 13:05 departure ended before takeoff -> no false warning.
    const laterTraversal = traverseRouteHazardCells(build, route, { startMs: startMs + 5 * 60_000, speedMps, frames: routeFrames });
    const laterGustPrior = laterTraversal.samples.map(s =>
      s.frame === 'f013' ? sampleValue({ hazard: 'gusts' }) : sampleValue()
    );
    expect(collectHazardSpans(laterTraversal, laterGustPrior)).toEqual([]);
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
      blockedAtM: integrated.blockedAtM
    });
    const causalSpans = collectHazardSpans(causalTrav, causalTrav.samples.map(s => windAt(s.frame)));
    expect(causalSpans).toHaveLength(1);
    expect(causalSpans[0]!.hazard).toBe('storm');
    expect(causalSpans[0]!.startM).toBeCloseTo(4_000, 1);
    expect(causalSpans[0]!.endM).toBeCloseTo(length, 1);
  });

  it('reconciles trailing hazards ending at takeoff vs in-flight end-to-end through readFlight, verdict, hazardRuns, applyHazardSpans, and flightScore', async () => {
    const { build, routeFrames } = hourlyBuild('gfs', [12, 13, 14, 15]);
    const startMs = routeFrames.find(f => f.id === 'f013')!.validMs;
    const speedMps = 20 / 3.6;
    const route = [{ lat: 46.5, lon: 8.0 }, { lat: 46.5 + 6_670 / DEG_LAT_M, lon: 8.0 }];
    const cumulative = cumulativeM(route), length = cumulative.at(-1)!;
    const flatLine: GroundLine = { groundAt: [0, length], ground: [500, 500], cumulative, turnpointGround: [500, 500] };
    const plan = planFlight(build, route, routeFrames, startMs, speedMps);
    const signal = new AbortController().signal;

    // 1. Rain in f013 (12, 13] ends at takeoff (13:00), dry in f014 (13, 14] -> appears in route summary and takeoff sample (#1079).
    const priorForecast = new RouteForecast({ routePack: vi.fn() });
    vi.spyOn(priorForecast, 'read').mockImplementation(async (_, samples) => samples.map(s =>
      s.frame === 'f013'
        ? sampleValue({ hazard: 'rain', advisories: ['wet'], weatherCap: 'rain', precipMmHr: 2.0 })
        : sampleValue()
    ));
    const priorFlight = await readFlight(priorForecast, build, route, plan, signal, new Set());
    expect(priorFlight.hazardSpans).toEqual([{ startM: 0, endM: 0, hazard: 'rain', startFrame: 'f013' }]);
    const priorGround = clearedGround(flatLine, priorFlight.samples.map(s => s.atM));
    const priorVerdict = verdict(
      priorFlight.samples, priorFlight.values, priorGround,
      legWinds(route, priorFlight.samples, priorFlight.values), length, speedMps,
      crux(flatLine, priorFlight.samples, priorFlight.values), priorFlight.hazardSpans
    );
    expect(priorVerdict).toEqual({ kind: 'hazard', factor: 'rain' });
    expect(hazardRuns(priorFlight.samples, priorFlight.values, length, priorFlight.hazardSpans)).toEqual([[0, 0]]);
    const priorApplied = applyHazardSpans(priorFlight.samples, priorFlight.values, length, priorFlight.hazardSpans);
    expect(priorApplied[0]?.hazard).toBe('rain');
    expect(priorApplied.slice(1).every(v => v?.hazard === null)).toBe(true);
    const priorScore = flightScore(flatLine, priorFlight, speedMps);
    expect(priorScore.shown).toEqual({ kind: 'hazard', factor: 'rain' });
    expect(priorScore.chip).toEqual({ condition: 'hazard', hazard: true });

    // 2. Dry f013, 2 mm/h rain in f014 (13, 14] -> full hazard across verdict, hazardRuns, applyHazardSpans, and flightScore.
    const nextForecast = new RouteForecast({ routePack: vi.fn() });
    vi.spyOn(nextForecast, 'read').mockImplementation(async (_, samples) => samples.map(s =>
      s.frame === 'f014'
        ? sampleValue({ hazard: 'rain', advisories: ['wet'], weatherCap: 'rain', precipMmHr: 2.0 })
        : sampleValue()
    ));
    const nextFlight = await readFlight(nextForecast, build, route, plan, signal, new Set());
    expect(nextFlight.hazardSpans.some(s => s.hazard === 'rain')).toBe(true);
    const nextScore = flightScore(flatLine, nextFlight, speedMps);
    expect(nextScore.shown).toEqual({ kind: 'hazard', factor: 'rain' });
    expect(nextScore.chip).toEqual({ condition: 'hazard', hazard: true });
    expect(hazardRuns(nextFlight.samples, nextFlight.values, length, nextFlight.hazardSpans).length).toBeGreaterThan(0);
    expect(applyHazardSpans(nextFlight.samples, nextFlight.values, length, nextFlight.hazardSpans).every(v => v?.hazard === 'rain')).toBe(true);

    // 3. ICON-EU gusts in f013 (12, 13] ending at takeoff (13:00), calm f014 -> appears in route summary (#1079).
    const icon = hourlyBuild('icon-eu', [12, 13, 14, 15]);
    const iconPlan = planFlight(icon.build, route, icon.routeFrames, icon.routeFrames.find(f => f.id === 'f013')!.validMs, speedMps);
    const iconForecast = new RouteForecast({ routePack: vi.fn() });
    vi.spyOn(iconForecast, 'read').mockImplementation(async (_, samples) => samples.map(s =>
      s.frame === 'f013' ? sampleValue({ hazard: 'gusts', weatherCap: 'gusts' }) : sampleValue()
    ));
    const iconFlight = await readFlight(iconForecast, icon.build, route, iconPlan, signal, new Set());
    const iconScore = flightScore(flatLine, iconFlight, speedMps);
    expect(iconScore.shown).toEqual({ kind: 'hazard', factor: 'gusts' });
    expect(iconScore.chip).toEqual({ condition: 'hazard', hazard: true });

    // 4. Departing 5 minutes after f013 ended (13:05): rain in f013 (12, 13] ended before takeoff -> no false warning.
    const laterPlan = planFlight(build, route, routeFrames, startMs + 5 * 60_000, speedMps);
    const laterFlight = await readFlight(priorForecast, build, route, laterPlan, signal, new Set());
    expect(laterFlight.hazardSpans).toEqual([]);
    expect(flightScore(flatLine, laterFlight, speedMps).chip).toEqual({ condition: 'good', hazard: false });
  });

  it('retains trailing checks on the reached prefix when traversal truncates at maxCells', () => {
    const { build, routeFrames } = hourlyBuild('gfs', [12, 13, 14, 15, 16, 17, 18]);
    const startMs = routeFrames.find(f => f.id === 'f013')!.validMs;
    const speedMps = 20 / 3.6;
    // 100 km northbound crosses ~4-5 GFS cells; maxCells=3 truncates mid-route after evaluating cell 0 (both f013 & f014).
    const route = [{ lat: 46.5, lon: 8.0 }, { lat: 46.5 + 100_000 / DEG_LAT_M, lon: 8.0 }];
    const traversal = traverseRouteHazardCells(build, route, { startMs, speedMps, frames: routeFrames, maxCells: 3 });
    expect(traversal.truncated).toBe(true);
    expect(traversal.truncatedFromM).not.toBeNull();
    expect(traversal.truncatedFromM!).toBeGreaterThan(0);
    // Trailing rain in f014 on the reached prefix is still detected alongside hazard-data-missing for the truncated tail.
    const vals = traversal.samples.map(s => s.frame === 'f014' ? sampleValue({ hazard: 'rain', precipMmHr: 2.0 }) : sampleValue());
    const spans = collectHazardSpans(traversal, vals);
    expect(spans.some(s => s.hazard === 'rain')).toBe(true);
    expect(spans.some(s => s.hazard === 'hazard-data-missing' && s.startM <= traversal.truncatedFromM! + 1)).toBe(true);
  });

  it('emits hazard-data-missing when an overlapping trailing frame is unread, uncovered, or missing', () => {
    const { build, routeFrames } = hourlyBuild('gfs', [12, 13, 14, 15]);
    const startMs = routeFrames.find(f => f.id === 'f013')!.validMs;
    const speedMps = 20 / 3.6;
    const route = [{ lat: 46.5, lon: 8.0 }, { lat: 46.5 + 6_670 / DEG_LAT_M, lon: 8.0 }];
    const traversal = traverseRouteHazardCells(build, route, { startMs, speedMps, frames: routeFrames });

    for (const badTrailing of [null, sampleValue({ covered: false }), sampleValue({ hazard: 'hazard-data-missing' })]) {
      const vals = traversal.samples.map(s => s.frame === 'f014' ? badTrailing : sampleValue());
      const spans = collectHazardSpans(traversal, vals);
      expect(spans.some(s => s.hazard === 'hazard-data-missing')).toBe(true);
    }
  });

  it('matches both the trailing interval ending at takeoff (12, 13] and starting at takeoff (13, 14] on a zero-duration takeoff sliver at 13:00', () => {
    const { build, routeFrames } = hourlyBuild('gfs', [12, 13, 14, 15]);
    const startMs = routeFrames.find(f => f.id === 'f013')!.validMs;
    const speedMps = 20 / 3.6;
    const route = [{ lat: 46.5, lon: 8.0 }, { lat: 46.5 + 6_670 / DEG_LAT_M, lon: 8.0 }];
    // blockedAtM: 0 forces the zero-duration reachedEndM === 0 branch at takeoff (13:00).
    const traversal = traverseRouteHazardCells(build, route, { startMs, speedMps, frames: routeFrames, blockedAtM: 0 });
    const wetPrior = traversal.samples.map(s => s.frame === 'f013' ? sampleValue({ hazard: 'rain', precipMmHr: 2.0 }) : sampleValue());
    expect(collectHazardSpans(traversal, wetPrior)).toEqual([{ startM: 0, endM: 0, hazard: 'rain', startFrame: 'f013' }]);

    const wetNext = traversal.samples.map(s => s.frame === 'f014' ? sampleValue({ hazard: 'rain', precipMmHr: 2.0 }) : sampleValue());
    expect(collectHazardSpans(traversal, wetNext).some(s => s.hazard === 'rain')).toBe(true);
  });

  it('emits hazard-data-missing across 3-hour trailing cadence gaps (24, 26] and caps fallback trailing width to 1 h', () => {
    const cycleMs = Date.parse('2026-10-30T00:00:00.000Z');
    const manifestFrames = [
      { id: 'f024', validTime: new Date(cycleMs + 24 * HOUR).toISOString(), intervalStart: new Date(cycleMs + 23 * HOUR).toISOString(), intervalEnd: new Date(cycleMs + 24 * HOUR).toISOString() },
      { id: 'f027', validTime: new Date(cycleMs + 27 * HOUR).toISOString(), intervalStart: new Date(cycleMs + 26 * HOUR).toISOString(), intervalEnd: new Date(cycleMs + 27 * HOUR).toISOString() }
    ];
    const build = fixtureBuild({
      model: 'gfs',
      frames: manifestFrames,
      layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate', 'star-rating', 'star-rating-reason']
    });
    const routeFrames: RouteFrame[] = [
      { id: 'f024', validMs: cycleMs + 24 * HOUR, stepMs: HOUR },
      { id: 'f027', validMs: cycleMs + 27 * HOUR, stepMs: 3 * HOUR }
    ];
    const speedMps = 20 / 3.6;
    // 60 km @ 20 km/h from 24:00 -> 27:00: [0, 40 km] is uncovered trailing gap (24, 26], [40, 60 km] is f027 (26, 27].
    const route = [{ lat: 46.5, lon: 8.0 }, { lat: 46.5 + 60_000 / DEG_LAT_M, lon: 8.0 }];
    const traversal = traverseRouteHazardCells(build, route, { startMs: cycleMs + 24 * HOUR, speedMps, frames: routeFrames });
    const spans = collectHazardSpans(traversal, traversal.samples.map(() => sampleValue()));
    const missing = spans.find(s => s.hazard === 'hazard-data-missing');
    expect(missing).toBeDefined();
    expect(missing!.startM).toBeCloseTo(0, 1);
    expect(missing!.endM).toBeCloseTo(40_000, -2);

    // Fallback when f027 is absent from build.manifest.frames caps trailing width to 1 h (not 3 h), preserving the (24, 26] gap.
    const fallbackBuild = fixtureBuild({
      model: 'gfs',
      frames: [manifestFrames[0]!],
      layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate', 'star-rating', 'star-rating-reason']
    });
    const fallbackTrav = traverseRouteHazardCells(fallbackBuild, route, { startMs: cycleMs + 24 * HOUR, speedMps, frames: routeFrames });
    const fallbackMissing = collectHazardSpans(fallbackTrav, fallbackTrav.samples.map(() => sampleValue())).find(s => s.hazard === 'hazard-data-missing');
    expect(fallbackMissing).toBeDefined();
    expect(fallbackMissing!.endM).toBeCloseTo(40_000, -2);
  });

  it('preserves snapshot rain hazards on zero-duration manifest frames (intervalStart === intervalEnd) without trailing coverage', () => {
    const cycleMs = Date.parse('2026-10-30T00:00:00.000Z');
    const t0 = new Date(cycleMs).toISOString();
    const build = fixtureBuild({
      model: 'gfs',
      frames: [{ id: 'f000', validTime: t0, intervalStart: t0, intervalEnd: t0 }],
      layers: ['usable-lift-msl', 'usable-lift-agl', 'precip-rate', 'star-rating', 'star-rating-reason']
    });
    const routeFrames: RouteFrame[] = [{ id: 'f000', validMs: cycleMs, stepMs: HOUR }];
    const route = [{ lat: 46.5, lon: 8.0 }, { lat: 46.5 + 6_670 / DEG_LAT_M, lon: 8.0 }];
    const traversal = traverseRouteHazardCells(build, route, { startMs: cycleMs, speedMps: 20 / 3.6, frames: routeFrames });
    const spans = collectHazardSpans(traversal, traversal.samples.map(() => sampleValue({ hazard: 'rain', precipMmHr: 2.0 })));
    expect(spans).toHaveLength(1);
    expect(spans[0]!.hazard).toBe('rain');
    expect(spans.some(s => s.hazard === 'hazard-data-missing')).toBe(false);
  });
});
