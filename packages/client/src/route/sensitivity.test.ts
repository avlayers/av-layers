import { describe, expect, it, vi } from 'vitest';
import { routePackHazardValues, routeSampleValues } from '../client-route.ts';
import { decodeRoutePack, encodeRoutePack, routePackCells, routePackDays, routePackSurface } from '@av/contracts/route-pack';
import { northbound, departureBuild, delayedStorm } from '~tests/route-flight-fixture';
import { RouteForecast } from './forecast.ts';
import { startHours, type FlownRoute } from './hours.ts';
import { cumulativeM, type RouteFrame, type RouteSample } from './model.ts';
import { groundArrivalRangeMs, integrateRoute, verdict as routeVerdict } from './reading.ts';
import { evaluateSensitivity } from './sensitivity.ts';

const HOUR = 3_600_000;
const MINUTE = 60_000;

function makeProfile(overrides: Partial<FlownRoute> = {}): FlownRoute {
  const cumulative = cumulativeM(northbound);
  const length = cumulative.at(-1)!;
  return {
    points: northbound,
    cumulative,
    startMs: Date.parse(departureBuild.manifest.frames[0]!.validTime),
    speedMps: 20 / 3.6,
    speedMode: 'air',
    legSpeedMps: [20 / 3.6],
    legs: [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }],
    samples: [],
    values: [],
    groundAt: [0, length],
    ground: Float32Array.of(500, 500),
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
      expect(s.focusFrame).toBe('f1');
    }
    const [d30, d60, slower] = result;
    expect(d30!.available && d30.startMs).toBe(profile.startMs + 30 * MINUTE);
    expect(d60!.available && d60.startMs).toBe(profile.startMs + 60 * MINUTE);
    expect(slower!.available && slower.startMs).toBe(profile.startMs);
    expect(slower!.available && d30!.available && slower.arrivalMs > profile.startMs + 1.1 * HOUR).toBe(true);

    const withDwell = evaluateSensitivity(forecast, departureBuild, makeProfile({
      speedMode: 'ground',
      scheduledLegSpeedsMps: [30 / 3.6],
      launchDwellMs: 30 * MINUTE
    }), frames);
    const noDwell = evaluateSensitivity(forecast, departureBuild, makeProfile({
      speedMode: 'ground',
      scheduledLegSpeedsMps: [30 / 3.6]
    }), frames);
    for (let i = 0; i < withDwell.length; i++) {
      const a = withDwell[i]!, b = noDwell[i]!;
      expect(a.available && b.available).toBe(true);
      if (a.available && b.available) expect(a.arrivalMs - b.arrivalMs).toBeCloseTo(30 * MINUTE, -1);
    }
  });

  it('uses the frame that opened a storm span at a half-hour boundary', () => {
    const forecast = new RouteForecast({ routePack: vi.fn() });
    const frames = departureBuild.manifest.frames.map(f => ({ id: f.id, validMs: Date.parse(f.validTime) }));
    vi.spyOn(forecast, 'readIfLoaded').mockImplementation((_, sample) => ({
      hit: true, value: sample.frame ? { ...delayedStorm(sample)!, windMps: 0, hazard: sample.frame === 'f2' ? 'storm' : null } : null
    }));
    const result = evaluateSensitivity(forecast, departureBuild, makeProfile({ speedMps: 25 / 3.6 }), frames);
    expect(result.map(s => s.available && s.focusFrame)).toEqual(['f2', 'f2', 'f2']);
  });

  it.each(['f1', 'f2'])('maps the rain interval %s touching delayed takeoff', frame => {
    const forecast = new RouteForecast({ routePack: vi.fn() });
    const frames = departureBuild.manifest.frames.map(f => ({ id: f.id, validMs: Date.parse(f.validTime) }));
    vi.spyOn(forecast, 'readIfLoaded').mockImplementation((_, s) => ({
      hit: true, value: s.frame ? { ...delayedStorm(s)!, windMps: 0, hazard: s.frame === frame ? 'rain' : null } : null
    }));
    const [, delayed] = evaluateSensitivity(forecast, departureBuild, makeProfile(), frames);
    expect(delayed).toMatchObject({ available: true, focusAtM: 0, focusFrame: frame });
  });

  it.each([true, false])('keeps a reached warning ahead of a later blocked leg (storm %s)', storm => {
    const forecast = new RouteForecast({ routePack: vi.fn() });
    const frames = departureBuild.manifest.frames.map(f => ({ id: f.id, validMs: Date.parse(f.validTime) }));
    vi.spyOn(forecast, 'readIfLoaded').mockImplementation((_, s) => ({
      hit: true, value: s.frame ? { ...delayedStorm(s)!, windMps: s.atM > 30_000 ? 20 : 0,
        hazard: storm && s.atM < 10_000 ? 'storm' : null } : null
    }));
    const [, delayed] = evaluateSensitivity(forecast, departureBuild, makeProfile(), frames);
    expect(delayed).toMatchObject({ available: true, blocked: true, focusFrame: storm ? 'f1' : 'f2' });
  });

  it('resolves the blocking focusFrame on mid-leg wind-blocked scenarios including launch dwell (#1673)', () => {
    const forecast = new RouteForecast({ routePack: vi.fn() });
    const frames = departureBuild.manifest.frames.map(f => ({ id: f.id, validMs: Date.parse(f.validTime) }));
    vi.spyOn(forecast, 'readIfLoaded').mockImplementation((_, s) => ({
      hit: true,
      value: s.frame ? { ...delayedStorm(s)!, windMps: s.atM > 15_000 ? 20 : 0, hazard: null } : null
    }));

    const base = evaluateSensitivity(forecast, departureBuild, makeProfile(), frames);
    expect(base.map(s => (s.available ? [s.id, s.blocked, s.verdict.kind, s.focusFrame] : null))).toEqual([
      ['delay30', true, 'headwind', 'f1'],
      ['delay60', true, 'headwind', 'f2'],
      ['slower', true, 'headwind', 'f1']
    ]);
    for (const s of base) {
      expect(s.available && s.focusAtM !== null && s.focusAtM > 0 && s.focusAtM < 60_000).toBe(true);
    }

    const withDwell = evaluateSensitivity(forecast, departureBuild, makeProfile({ launchDwellMs: HOUR }), frames);
    expect(withDwell.map(s => (s.available ? [s.id, s.blocked, s.focusFrame] : null))).toEqual([
      ['delay30', true, 'f2'],
      ['delay60', true, 'f3'],
      ['slower', true, 'f2']
    ]);
  });

  it('resolves the entering blocking frame on temporal mid-leg wind cutoffs at a frame boundary (#1673)', () => {
    const forecast = new RouteForecast({ routePack: vi.fn() });
    const frames = departureBuild.manifest.frames.map(f => ({ id: f.id, validMs: Date.parse(f.validTime) }));
    vi.spyOn(forecast, 'readIfLoaded').mockImplementation((_, s) => ({
      hit: true,
      value: s.frame ? { ...delayedStorm(s)!, windMps: s.frame === 'f2' ? 20 : 0, hazard: null } : null
    }));

    // All three scenarios cruise calmly until entering f2 at 07:30Z, where f2's headwind blocks mid-leg.
    const result = evaluateSensitivity(forecast, departureBuild, makeProfile(), frames);
    expect(result.map(s => (s.available ? [s.id, s.blocked, s.verdict.kind, s.focusFrame] : null))).toEqual([
      ['delay30', true, 'headwind', 'f2'],
      ['delay60', true, 'headwind', 'f2'],
      ['slower', true, 'headwind', 'f2']
    ]);
    for (const s of result) {
      expect(s.available && s.focusAtM !== null && s.focusAtM > 0 && s.focusAtM < 60_000).toBe(true);
    }
  });

  it('resolves focusFrame on start-of-leg wind blocks at launch (with dwell) and at TP1 without overriding launch hazards (#1673)', () => {
    const forecast = new RouteForecast({ routePack: vi.fn() });
    const frames = departureBuild.manifest.frames.map(f => ({ id: f.id, validMs: Date.parse(f.validTime) }));

    // 1. Start-of-leg block at launch with launchDwellMs: 1 h shifts cruise start into the blocking frame.
    vi.spyOn(forecast, 'readIfLoaded').mockImplementation((_, s) => ({
      hit: true,
      value: s.frame ? { ...delayedStorm(s)!, windMps: 20, hazard: null } : null
    }));
    const atLaunch = evaluateSensitivity(forecast, departureBuild, makeProfile({ launchDwellMs: HOUR }), frames);
    expect(atLaunch.map(s => (s.available ? [s.id, s.blocked, s.focusAtM, s.limitingLeg, s.focusFrame] : null))).toEqual([
      ['delay30', true, 0, 0, 'f2'],
      ['delay60', true, 0, 0, 'f2'],
      ['slower', true, 0, 0, 'f1']
    ]);

    // A reached launch hazard before launchDwellMs keeps its launch frame rather than the post-dwell blocking frame.
    vi.spyOn(forecast, 'readIfLoaded').mockImplementation((_, s) => ({
      hit: true,
      value: s.frame ? { ...delayedStorm(s)!, windMps: 20, hazard: s.frame === 'f0' ? 'storm' : null } : null
    }));
    const [, , slowerLaunchStorm] = evaluateSensitivity(forecast, departureBuild, makeProfile({ launchDwellMs: HOUR }), frames);
    expect(slowerLaunchStorm).toMatchObject({
      available: true, blocked: true, verdict: { kind: 'hazard', factor: 'storm' }, focusAtM: 0, focusFrame: 'f0'
    });

    // 2. Start-of-leg block at TP1: 20 km/h southerly gives 40 km/h ground speed on northbound leg 0 (~44.5 km -> ~67 min)
    //    and blocks eastbound leg 1 as a pure crosswind right at TP1.
    const points = [{ lat: 40.3065, lon: 44.7 }, { lat: 40.7065, lon: 44.7 }, { lat: 40.7065, lon: 44.94 }];
    const cumulative = cumulativeM(points), length = cumulative.at(-1)!;
    const turned = makeProfile({
      points, cumulative,
      groundAt: [0, length], ground: Float32Array.of(500, 500), turnpointGround: [500, 500, 500]
    });
    vi.spyOn(forecast, 'readIfLoaded').mockImplementation((_, s) => ({
      hit: true,
      value: s.frame ? { ...delayedStorm(s)!, windFromDeg: 180, windMps: 20 / 3.6, hazard: null } : null
    }));
    const atTp1 = evaluateSensitivity(forecast, departureBuild, turned, frames);
    expect(atTp1.map(s => (s.available ? [s.id, s.blocked, s.verdict.kind, s.limitingLeg, s.focusFrame] : null))).toEqual([
      ['delay30', true, 'crosswind', 1, 'f2'],
      ['delay60', true, 'crosswind', 1, 'f2'],
      ['slower', true, 'crosswind', 1, 'f1']
    ]);
    for (const s of atTp1) {
      expect(s.available && s.focusAtM).toBeCloseTo(cumulative[1]!, 3);
    }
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
    // A 30 km/h headwind exceeds the 25 km/h airspeed. Ground mode already includes wind.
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
    expect(air.legSpeedMps[0]).toBeNull(); // blocked in air mode

    const ground = await integrateRoute(points, { startMs, speedMps, frames, speedMode: 'ground' }, { samples: stillSamples, values: stillValues }, again);
    expect(ground.blockedAtM).toBeNull();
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

  it('focuses on shown.factor (storm on leg 2 rather than earlier rain on leg 1) and propagates unforecastM', () => {
    const points = [{ lat: 40.3, lon: 44.7 }, { lat: 40.45, lon: 44.7 }, { lat: 40.6, lon: 44.7 }];
    const cumulative = cumulativeM(points), length = cumulative.at(-1)!;
    const frames: RouteFrame[] = departureBuild.manifest.frames.map(f => ({ id: f.id, validMs: Date.parse(f.validTime) }));
    const profile = makeProfile({
      points, cumulative, speedMps: 36 / 3.6,
      groundAt: [0, length], ground: Float32Array.of(500, 500), turnpointGround: [500, 500, 500]
    });
    const forecast = new RouteForecast({ routePack: vi.fn() });
    const base = { ...routeSampleValues({ layers: {} }), covered: true, liftMslM: 2500, climbMps: 2, windMps: 0, windFromDeg: 0 };
    vi.spyOn(forecast, 'readIfLoaded').mockImplementation((_build, sample) => {
      // Leg 1 has rain; Leg 2 (past turnpoint) has stronger storm + missing wind.
      const onLeg2 = sample.atM > cumulative[1]! + 1000;
      return { hit: true, value: { ...base, hazard: onLeg2 ? 'storm' : 'rain', windMps: onLeg2 ? null : 0 } };
    });

    const [d30] = evaluateSensitivity(forecast, departureBuild, profile, frames);
    expect(d30!.available).toBe(true);
    if (d30!.available) {
      expect(d30.verdict).toEqual({ kind: 'hazard', factor: 'storm' });
      expect(d30.limitingLeg).toBe(1);
      expect(d30.focusAtM).toBeGreaterThanOrEqual(cumulative[1]!);
      expect(d30.unforecastM).toBeGreaterThan(0);
    }
  });

  it('reads real loaded route packs synchronously via readIfLoaded (including hazard reducer) with zero extra fetches', async () => {
    const fine = routePackSurface(departureBuild.manifest.surfaces)!.grid;
    const days = routePackDays(departureBuild.manifest.frames, fine);
    const routePack = vi.fn(async (_b: unknown, block: readonly [number, number], day: number) => {
      const [first, count] = days[day]!;
      const frameIds = departureBuild.manifest.frames.slice(first, first + count).map(f => f.id);
      const [cols, rows] = routePackCells(fine, block), size = cols * rows;
      const layers = ['usable-lift-msl', 'thermal-velocity', 'bl-mean-wind-u', 'bl-mean-wind-v'] as const;
      const values = new Int16Array(layers.length * frameIds.length * size);
      const flags = new Uint8Array(values.length);
      for (let f = 0; f < frameIds.length; f++) {
        for (let i = 0; i < size; i++) {
          values[(0 * frameIds.length + f) * size + i] = 2400;
          values[(1 * frameIds.length + f) * size + i] = 250;
        }
      }
      return decodeRoutePack(encodeRoutePack({
        version: 1, buildId: departureBuild.manifest.buildId, block, columns: cols, rows,
        frames: frameIds, layers: [...layers], scales: [1, 100, 100, 100], values, flags
      }));
    });
    const forecast = new RouteForecast({ routePack });
    const frames: RouteFrame[] = departureBuild.manifest.frames.map(f => ({ id: f.id, validMs: Date.parse(f.validTime) }));
    const profile = makeProfile({ speedMps: 36 / 3.6 });
    const seedSample: RouteSample = { atM: 0, lat: northbound[0]!.lat, lon: northbound[0]!.lon, leg: 0, etaMs: frames[0]!.validMs, frame: 'f0' };
    const endSample: RouteSample = { atM: profile.cumulative[1]!, lat: northbound[1]!.lat, lon: northbound[1]!.lon, leg: 0, etaMs: frames[1]!.validMs, frame: 'f1' };

    // Populate packs once, then assert readIfLoaded & evaluateSensitivity issue zero additional routePack calls.
    await forecast.read(departureBuild, [seedSample, endSample], new AbortController().signal);
    const callsAfterLoad = routePack.mock.calls.length;
    expect(callsAfterLoad).toBeGreaterThan(0);

    const hazardHit = forecast.readIfLoaded(departureBuild, seedSample, undefined, routePackHazardValues);
    expect(hazardHit.hit).toBe(true);
    const result = evaluateSensitivity(forecast, departureBuild, profile, frames);
    expect(routePack).toHaveBeenCalledTimes(callsAfterLoad);
    expect(result.every(s => s.available)).toBe(true);
  });

  it('keeps startHours anchored to departureMs local day at 23:45 instead of flipping to next day', () => {
    const base = Date.parse('2026-03-30T00:00:00Z');
    const frames: RouteFrame[] = Array.from({ length: 48 }, (_, h) => ({ id: `f${h}`, validMs: base + h * HOUR }));
    const at2345 = base + 23 * HOUR + 45 * MINUTE;
    // Nearest frame to 23:45 is f24 (next day 00:00), but anchorMs keeps HourRow on 2026-03-30.
    const anchored = startHours(frames, 'f24', 'UTC', () => true, at2345);
    expect(anchored.day).toBe('2026-03-30');
  });

  it('caps sensitivity scenarios crossing a parent-warned frame while leaving outside scenarios and no-parent profiles unchanged (#931)', () => {
    // ~15 km northbound at 60 km/h (~15 min flight):
    // - slower (55 km/h): 06:00..06:16 -> all samples in f0 (outside warned f1)
    // - delay30 (60 km/h): 06:30..06:45 -> all samples in f1 (crosses warned f1)
    // - delay60 (60 km/h): 07:00..07:15 -> all samples in f1 (crosses warned f1)
    const points = [{ lat: 40.3065, lon: 44.7 }, { lat: 40.4415, lon: 44.7 }];
    const cumulative = cumulativeM(points);
    const length = cumulative.at(-1)!;
    const frames: RouteFrame[] = departureBuild.manifest.frames.map(f => ({ id: f.id, validMs: Date.parse(f.validTime) }));
    const f0Ms = frames[0]!.validMs, f1Ms = frames[1]!.validMs;
    const calmLift = {
      ...routeSampleValues({ layers: {} }),
      covered: true, hazard: null, liftMslM: 2500, liftAglM: 2000, climbMps: 2.0, wStarMps: 2.5, windMps: 0, windFromDeg: 0
    };
    const forecast = new RouteForecast({ routePack: vi.fn() });
    vi.spyOn(forecast, 'readIfLoaded').mockImplementation(() => ({ hit: true, value: calmLift }));

    const baseProfile = makeProfile({
      points, cumulative, startMs: f0Ms, speedMps: 60 / 3.6,
      groundAt: [0, length], ground: Float32Array.of(500, 500), turnpointGround: [500, 500],
      samples: [
        { atM: 0, lat: points[0]!.lat, lon: points[0]!.lon, leg: 0, etaMs: f0Ms, frame: 'f0' },
        { atM: length, lat: points[1]!.lat, lon: points[1]!.lon, leg: 0, etaMs: f1Ms, frame: 'f1' }
      ],
      values: [calmLift, calmLift]
    });

    // Without parent, all three scenarios keep their own ceiling verdict.
    const noParent = evaluateSensitivity(forecast, departureBuild, baseProfile, frames);
    for (const s of noParent) {
      expect(s.available).toBe(true);
      if (s.available) expect(s.verdict.kind).toBe('ceiling');
    }

    const parentBase = {
      model: 'RRFS', child: 'WRF', forcing: '2026-03-30T06:00:00Z', cycle: '2026-03-30T06:00:00Z', exactForcing: true, gustType: 'Max gust'
    };
    const stormParent = {
      ...parentBase, state: 'warning' as const,
      assessment: {
        status: 'hazard' as const, stars: null, factor: 'storm' as const, limit: 'storm' as const,
        hazards: [{ id: 'storm' as const, level: 2 as const }], advisories: [], missing: [], windChecks: 'read' as const, lowCloud: false, boundaryIncomplete: false, hazardInputs: 'read' as const,
        gust: { state: 'value' as const, kmh: 20 }, rain: { state: 'value' as const, mmPerHour: 12 },
        cape: { state: 'value' as const, jkg: 1200 }, stormLevel: { kind: 'level' as const, level: 2 as const }
      }
    };
    const clearParent = { ...parentBase, state: 'clear' as const, assessment: null };

    // With parent storm on f1: delay30 and delay60 cross f1 -> parent-hazard; slower stays in f0 -> ceiling.
    const withStorm = evaluateSensitivity(forecast, departureBuild, { ...baseProfile, parent: [clearParent, stormParent] }, frames);
    const d30 = withStorm.find(s => s.id === 'delay30')!;
    const d60 = withStorm.find(s => s.id === 'delay60')!;
    const slower = withStorm.find(s => s.id === 'slower')!;
    expect(d30.available && d30.verdict).toEqual({ kind: 'parent-hazard', model: 'RRFS', factor: 'storm' });
    expect(d60.available && d60.verdict).toEqual({ kind: 'parent-hazard', model: 'RRFS', factor: 'storm' });
    expect(slower.available && slower.verdict.kind).toBe('ceiling');

    // A hazard-data-missing parent warning must not cap scenarios.
    const missingParent = {
      ...parentBase, state: 'warning' as const,
      assessment: {
        status: 'hazard' as const, stars: null, factor: 'hazard-data-missing' as const, limit: 'hazard-data-missing' as const,
        hazards: [], advisories: [], missing: ['rain' as const], windChecks: 'read' as const, lowCloud: false, boundaryIncomplete: false, hazardInputs: 'missing' as const,
        gust: { state: 'missing' as const }, rain: { state: 'missing' as const },
        cape: { state: 'missing' as const }, stormLevel: { kind: 'unknown' as const }
      }
    };
    const withMissing = evaluateSensitivity(forecast, departureBuild, { ...baseProfile, parent: [clearParent, missingParent] }, frames);
    for (const s of withMissing) {
      expect(s.available).toBe(true);
      if (s.available) expect(s.verdict.kind).toBe('ceiling');
    }
  });
});
