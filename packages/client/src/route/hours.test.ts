import { describe, expect, it, vi } from 'vitest';
import { STATUS_NO_LIFT } from '@av/contracts';
import { prepareGridGeometry } from '@av/contracts/geometry';
import { thermalVelocityForNetClimb } from '@av/contracts/units';
import { decodeRoutePack, encodeRoutePack, routePackCells, routePackDays, routePackNativeCells, routePackSurface, ROUTE_PACK_NULL } from '@av/contracts/route-pack';
import { frameStepMs } from '../client-time.ts';
import { routePackReads, routeSampleValues } from '../client-route.ts';
import { finishStarRating, rateStarColumn, starReasonCode } from '@av/soaring';
import { northbound, departureBuild, delayedStorm } from '~tests/route-flight-fixture';
import { fixtureBuild } from '~tests/forecast-fixture';
import { deferred } from '~tests/client-fetch';
import { RouteForecast, PER_FRAME } from './forecast.ts';
import { applyHazardSpans, collectHazardSpans, MAX_HAZARD_CELLS, traverseRouteHazardCells } from './hazards.ts';
import { departure, frameHalfStepMs, flightScore, hourCondition, planFlight, readFlight, ownHour, profileStart, startFrame, startHours } from './hours.ts';
import { cumulativeM, planSamples, type RouteFrame } from './model.ts';
import { clearedGround, crux, hazardRuns, integrateRoute, legWinds, verdict as routeVerdict, type GroundLine } from './reading.ts';

const HOUR = 3_600_000;
// Two days of hourly frames from midnight UTC; the map's clock is UTC.
const frames = Array.from({ length: 48 }, (_, h) => ({ id: `f${h}`, validMs: h * HOUR }));

describe('route start hours', () => {
  it('lists the days and the selected day\'s hours with the sun up', () => {
    const daylight = (ms: number) => ms % (24 * HOUR) >= 8 * HOUR && ms % (24 * HOUR) < 17 * HOUR;
    const { day, days, hours } = startHours(frames, 'f13', 'UTC', daylight);
    expect(day).toBe('1970-01-01');
    expect(days).toEqual([{ key: '1970-01-01', weekday: 4, frame: 'f13' }, { key: '1970-01-02', weekday: 5, frame: 'f37' }]);
    expect(hours.map(item => item.hour)).toEqual([8, 9, 10, 11, 12, 13, 14, 15, 16]);
    expect(startHours(frames, 'missing', 'UTC', daylight).hours).toEqual([]);
  });

  it('finds the start time in a new run, by time', () => {
    expect(startFrame(frames, frames[2]!.validMs + 600_000)).toBe(frames[2]!.id);
    expect(startFrame(frames, frames[0]!.validMs - 7_200_000)).toBeNull();
    expect(startFrame(frames, frames.at(-1)!.validMs + 7_200_000)).toBeNull();
  });

  it('flies the profile\'s leg speeds only from the start the profile departs at', () => {
    expect(profileStart(frames, ['f10', 'f11', 'f12'], frames[11]!.validMs)).toBe(1);
    // A linked departure off the hour: no start flies from it, so each keeps its own reads.
    expect(profileStart(frames, ['f10', 'f11', 'f12'], frames[11]!.validMs + 600_000)).toBe(-1);
    expect(profileStart(frames, ['f10', 'f12'], frames[11]!.validMs)).toBe(-1);
  });

  it('keeps the minutes of a zone off the hour', () => {
    expect(startHours(frames, 'f9', 'Asia/Kolkata', () => true).hours.find(item => item.frame === 'f9')).toEqual({ frame: 'f9', hour: 14, minute: 30 });
  });

  it('withholds a favourable score for missing forecast or ground', () => {
    const value = { covered: true, noLift: false, night: false, liftMslM: 2000, liftAglM: 1500, climbMps: 2, cloudBaseM: null, overdeveloped: false, lowCloud: false, thermalTopM: null, lclM: null, wStarMps: 2.5, windFromDeg: null, windMps: null, hazard: null, advisories: [], surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null };
    expect(hourCondition([value, null], [0, null])).toEqual({ condition: 'none', hazard: false });
    expect(hourCondition([{ ...value, hazard: 'hazard-data-missing' }, value], [0, 0]).condition).toBe('none');
    expect(hourCondition([value, value, value], [NaN, NaN, null]).condition).toBe('none');
  });

  it('rates a start by the share of route at a condition or worse, each point weighted by its stretch', () => {
    const good = { covered: true, noLift: false, night: false, liftMslM: 2000, liftAglM: 1500, climbMps: 2, cloudBaseM: null, overdeveloped: false, lowCloud: false, thermalTopM: null, lclM: null, wStarMps: 2.5, windFromDeg: null, windMps: null, hazard: null, advisories: [], surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null };
    const values = [{ ...good, noLift: true, liftMslM: null }, { ...good, liftMslM: 400 }, { ...good, climbMps: 0.5 }, good, good];
    // No lift, low, weak, good, good: no class alone reaches a quarter, but low or worse is two fifths.
    expect(hourCondition(values, [0, 0, 0, 0, 0])).toEqual({ condition: 'low', hazard: false });
    // The same points, the bad ones on a short stretch at the start of a long route: good.
    expect(hourCondition(values, [0, 0, 0, 0, 0], [0, 1000, 2000, 3000, 100_000])).toEqual({ condition: 'good', hazard: false });
  });

  it('flies the asked start where the run has it, and marks out-of-horizon starts with a whole-day suggestion', () => {
    // Frames from 00:00 day 0 to 23:00 day 1.
    expect(departure(frames, 13 * HOUR + 20 * 60_000)).toEqual({ covered: true, frame: 'f13', ms: 13 * HOUR + 20 * 60_000 });
    expect(departure(frames, 13 * HOUR - 3 * 24 * HOUR)).toEqual({ covered: false, askedMs: 13 * HOUR - 3 * 24 * HOUR, suggested: { frame: 'f13', ms: 13 * HOUR } });
    expect(departure(frames, 13 * HOUR + 5 * 24 * HOUR)).toEqual({ covered: false, askedMs: 13 * HOUR + 5 * 24 * HOUR, suggested: { frame: 'f37', ms: 37 * HOUR } });
    // An interior outage gap (1h cadence without stepMs) stays at the asked time, anchored to the nearest frame.
    expect(departure([{ id: 'a', validMs: 0 }, { id: 'b', validMs: 3 * HOUR }], 2 * HOUR)).toEqual({ covered: true, frame: 'b', ms: 2 * HOUR });
    // Out-of-horizon suggestion preserves a supported custom minute offset.
    expect(departure(frames, 13 * HOUR + 30 * 60_000 - 3 * 24 * HOUR)).toEqual({
      covered: false, askedMs: 13 * HOUR + 30 * 60_000 - 3 * 24 * HOUR, suggested: { frame: 'f13', ms: 13 * HOUR + 30 * 60_000 }
    });
    expect(departure([], 0)).toBeNull();
  });

  it('keeps an out-of-horizon date unshifted when switching to a shorter-horizon model, restores it on switch-back, and preserves DST clock on explicit shift', () => {
    const run = (fromIso: string, hours: number) => Array.from({ length: hours }, (_, h) => ({ id: `h${h}`, validMs: Date.parse(fromIso) + h * HOUR }));
    // Longer-horizon model (Mar 30 .. Apr 4) -> shorter-horizon model (Mar 30 .. Mar 31) -> back to longer-horizon.
    const longHorizon = run('2026-03-30T00:00:00Z', 6 * 24);
    const shortHorizon = run('2026-03-30T00:00:00Z', 48);
    const apr3 = Date.parse('2026-04-03T09:00:00Z'); // Apr 3 11:00 CEST (Europe/Paris)
    expect(departure(longHorizon, apr3, 'Europe/Paris')).toEqual({ covered: true, frame: 'h105', ms: apr3 });
    const onShort = departure(shortHorizon, apr3, 'Europe/Paris');
    expect(onShort).toEqual({ covered: false, askedMs: apr3, suggested: { frame: 'h33', ms: Date.parse('2026-03-31T09:00:00Z') } });
    // Switching back to the longer-horizon model restores Apr 3 untouched.
    expect(departure(longHorizon, apr3, 'Europe/Paris')).toEqual({ covered: true, frame: 'h105', ms: apr3 });
    // Explicitly accepting the suggested shift lands on Mar 31 11:00 CEST as a covered departure.
    expect(onShort && !onShort.covered ? departure(shortHorizon, onShort.suggested.ms, 'Europe/Paris') : null)
      .toEqual({ covered: true, frame: 'h33', ms: Date.parse('2026-03-31T09:00:00Z') });

    // DST transitions: suggestions move by whole days on the local clock so accepting keeps wall-clock time.
    // Paris goes to summer time on 29 March 2026: 11:00 CET on the 27th is 10:00Z, 11:00 CEST on the 30th is 09:00Z.
    const spring = run('2026-03-30T00:00:00Z', 48);
    const springDep = departure(spring, Date.parse('2026-03-27T10:00:00Z'), 'Europe/Paris');
    expect(springDep).toEqual({ covered: false, askedMs: Date.parse('2026-03-27T10:00:00Z'), suggested: { frame: 'h9', ms: Date.parse('2026-03-30T09:00:00Z') } });
    expect(springDep && !springDep.covered ? departure(spring, springDep.suggested.ms, 'Europe/Paris') : null)
      .toEqual({ covered: true, frame: 'h9', ms: Date.parse('2026-03-30T09:00:00Z') });
    // Backward across spring-forward (Apr 3 11:00 CEST -> Mar 28 11:00 CET = 10:00Z).
    const preSpring = run('2026-03-27T00:00:00Z', 48);
    expect(departure(preSpring, apr3, 'Europe/Paris')).toEqual({
      covered: false, askedMs: apr3, suggested: { frame: 'h34', ms: Date.parse('2026-03-28T10:00:00Z') }
    });
    // And back on 25 October: 11:00 CEST on the 23rd is 09:00Z, 11:00 CET on the 26th is 10:00Z.
    const autumn = run('2026-10-26T00:00:00Z', 48);
    expect(departure(autumn, Date.parse('2026-10-23T09:00:00Z'), 'Europe/Paris')).toEqual({
      covered: false, askedMs: Date.parse('2026-10-23T09:00:00Z'), suggested: { frame: 'h10', ms: Date.parse('2026-10-26T10:00:00Z') }
    });
    // Sydney leaves summer time on 5 April 2026: 11:00 AEDT on the 3rd is 00:00Z, 11:00 AEST on the 6th is 01:00Z.
    const sydney = run('2026-04-05T12:00:00Z', 48);
    expect(departure(sydney, Date.parse('2026-04-03T00:00:00Z'), 'Australia/Sydney')).toEqual({
      covered: false, askedMs: Date.parse('2026-04-03T00:00:00Z'), suggested: { frame: 'h13', ms: Date.parse('2026-04-06T01:00:00Z') }
    });
    // UTC and an asked time the run holds are never shifted.
    expect(departure(spring, Date.parse('2026-03-27T10:00:00Z'), 'UTC')).toEqual({
      covered: false, askedMs: Date.parse('2026-03-27T10:00:00Z'), suggested: { frame: 'h10', ms: Date.parse('2026-03-30T10:00:00Z') }
    });
    expect(departure(spring, Date.parse('2026-03-30T09:20:00Z'), 'Europe/Paris')).toEqual({
      covered: true, frame: 'h9', ms: Date.parse('2026-03-30T09:20:00Z')
    });
  });

  it('gives the profile\'s own start the head\'s word', () => {
    const good = { condition: 'good' as const, hazard: false }, low = { condition: 'low' as const, hazard: false };
    expect(ownHour(good, { kind: 'low', clearanceM: 300 }, false)).toEqual(low);
    expect(ownHour(good, { kind: 'hazard', factor: 'storm' }, false)).toEqual({ condition: 'hazard', hazard: true });
    expect(ownHour(good, { kind: 'headwind', leg: 0, mps: -9 }, true)).toEqual(low);
    expect(ownHour(good, { kind: 'weak' }, false)).toEqual({ condition: 'weak', hazard: false });
    // A head that names nothing keeps the hour row's colour, never worse than weak.
    expect(ownHour(good, { kind: 'ceiling', m: 1800, cloudBase: false }, false)).toEqual(good);
    expect(ownHour({ condition: 'nolift', hazard: false }, { kind: 'ceiling', m: 1800, cloudBase: false }, false)).toEqual({ condition: 'weak', hazard: false });
    expect(ownHour(low, { kind: 'headwind', leg: 0, mps: -6 }, false)).toEqual({ condition: 'weak', hazard: false });
  });

  it('rates a blocked leg at least as severely as low ceiling and keeps hazard marks', () => {
    const value = { covered: true, noLift: false, night: false, liftMslM: 2000, liftAglM: 1500, climbMps: 2, cloudBaseM: null, overdeveloped: false, lowCloud: false, thermalTopM: null, lclM: null, wStarMps: 2.5, windFromDeg: null, windMps: null, hazard: null, advisories: [], surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null };
    const blocked = (first: typeof value | null = null) => hourCondition([first, value, null], [0, 0, null], undefined, true);
    expect(blocked()).toEqual({ condition: 'low', hazard: false });
    expect(blocked(value)).toEqual({ condition: 'low', hazard: false });
    expect(hourCondition([{ ...value, hazard: 'storm' }, null], [0, null], undefined, true)).toEqual({ condition: 'hazard', hazard: true });
    expect(hourCondition([{ ...value, noLift: true }, null], [0, null], undefined, true)).toEqual({ condition: 'nolift', hazard: false });
    expect(hourCondition([value, null, null], [0, 0, null]).condition).toBe('none');
  });

  it.each([false, true])('matches the selected causal scan past a wind change, blocked %s', async blocked => {
    const forecast = new RouteForecast({ routePack: vi.fn() }), signal = new AbortController().signal;
    const frames = departureBuild.manifest.frames.map(frame => ({ id: frame.id, validMs: Date.parse(frame.validTime) }));
    const cumulative = cumulativeM(northbound), speedMps = 20 / 3.6;
    const line = { cumulative, groundAt: cumulative, ground: [500, 500], turnpointGround: [500, 500] };
    const plan = planFlight(departureBuild, northbound, frames, frames[0]!.validMs, speedMps);
    vi.spyOn(forecast, 'read').mockImplementation(async (_, samples) => samples.map(sample => {
      const value = delayedStorm(sample);
      return blocked && value && sample.frame === 'f1' ? { ...value, windMps: 8 } : value;
    }));
    const background = await readFlight(forecast, departureBuild, northbound, plan, signal, new Set());
    const selected = await readFlight(forecast, departureBuild, northbound, plan, signal, new Set(), vi.fn());
    const score = flightScore(line, background, speedMps);
    expect(score).toEqual(flightScore(line, selected, speedMps));
    if (blocked) {
      expect(background.blockedAtM).toBeCloseTo(5000);
      expect(score.chip).toEqual({ condition: 'low', hazard: false });
    } else {
      expect(background.hazardSpans.some(span => span.hazard === 'storm')).toBe(true);
      expect(score.chip).toEqual({ condition: 'hazard', hazard: true });
    }
  });

  it('keeps the departure warning at low before and after selecting a route blocked by wind', async () => {
    const DEG = 111_194.92664455873;
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 40_000 / DEG }, { lat: 0, lon: 50_000 / DEG }, { lat: 0, lon: 80_000 / DEG }];
    const cumulative = cumulativeM(points), length = cumulative.at(-1)!, speedMps = 20 / 3.6;
    const routeFrames: RouteFrame[] = Array.from({ length: 12 }, (_, i) => ({ id: `f${10 + i}`, validMs: (10 + i) * HOUR }));
    const flatLine: GroundLine = { groundAt: [0, length], ground: [500, 500], cumulative, turnpointGround: [500, 500, 500, 500] };
    const base = { covered: true, noLift: false, night: false, liftMslM: 2000, liftAglM: 1500, climbMps: 2, cloudBaseM: null, overdeveloped: false, lowCloud: false, thermalTopM: null, lclM: null, wStarMps: 2.5, windFromDeg: 90, windMps: 0, hazard: null as 'rain' | 'storm' | null, advisories: [], surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null };

    const sampleValue = (atM: number, frame: string | null) => {
      if (!frame) return null;
      const h = Number(frame.slice(1));
      if (atM <= cumulative[1]!) return { ...base, windMps: 3.535 };
      if (atM <= cumulative[2]!) return { ...base, windMps: 6 };
      return { ...base, hazard: h >= 12 && h <= 14 ? 'rain' as const : h >= 16 && h <= 18 ? 'storm' as const : null };
    };

    // Selected departure chip via planSamples() -> integrateRoute() -> verdict() -> ownHour().
    const plan = { startMs: 10 * HOUR, speedMps, minSpacingM: 5000, perFrame: PER_FRAME, frames: routeFrames };
    const still = planSamples(points, plan), stillValues = still.map(s => sampleValue(s.atM, s.frame));
    const final = await integrateRoute(
      points, plan, { samples: still, values: stillValues },
      async moved => moved.map(s => sampleValue(s.atM, s.frame))
    );
    const ground = clearedGround(flatLine, final.samples.map(s => s.atM));
    const shown = routeVerdict(final.samples, final.values, ground, final.legs, length, speedMps, crux(flatLine, final.samples, final.values));
    const unselectedChip = flightScore(flatLine, final, speedMps).chip;
    const selectedChip = ownHour(unselectedChip, shown, final.legSpeedMps.includes(null) || final.blockedAtM != null);

    expect(shown).toEqual({ kind: 'headwind', leg: 1, mps: expect.closeTo(-6, 3) });
    expect(unselectedChip).toEqual({ condition: 'low', hazard: false });
    expect(selectedChip).toEqual(unselectedChip);
  });

  it.each(['air', 'ground'] as const)('overlaps only known Ground hazard packs across a day change, %s', async mode => {
    const start = Date.parse('2026-10-30T00:00:00Z');
    const iso = (hour: number) => new Date(start + hour * HOUR).toISOString();
    const frames = Array.from({ length: 8 }, (_, i) => ({
      id: `f00${i + 1}`, validTime: iso(i + 1), intervalStart: iso(i), intervalEnd: iso(i + 1)
    }));
    const build = fixtureBuild({ model: 'icon-ch1', frames });
    const points = [{ lat: 46.5, lon: 8 }, { lat: 46.62, lon: 8.19 }];
    const run = frames.map(f => ({ id: f.id, validMs: Date.parse(f.validTime), stepMs: HOUR }));
    const plan = planFlight(build, points, run, start + 2 * HOUR, 9, mode, mode === 'ground' ? [10] : undefined, 120_000);
    const initial = routePackReads(build, plan.samples).packs;
    expect(new Set(initial.map(p => p.day))).toEqual(new Set([0, 1]));
    const all = new Set([...initial, ...routePackReads(build, traverseRouteHazardCells(build, points, plan).samples).packs].map(p => p.key));
    expect(all.size).toBeGreaterThan(initial.length);
    const gate = deferred<null>();
    const routePack = vi.fn().mockReturnValueOnce(gate.promise).mockReturnValueOnce(gate.promise)
      .mockRejectedValueOnce(new Error('offline')).mockResolvedValue(null);
    const lost = new Set<string>(), forecast = new RouteForecast({ routePack });
    const flight = readFlight(forecast, build, points, plan, new AbortController().signal, lost);
    const calls = () => routePack.mock.calls.map(([, block, day]) => [...block, day].join());
    expect(calls()).toEqual(mode === 'ground' ? [...all] : initial.map(p => p.key));
    expect(routePack.mock.calls[0]![4]).toMatchObject({ priority: 'foreground' });
    gate.resolve(null);
    const result = await flight;
    expect(result.crossedChecksIncomplete).toBe(true);
    expect(lost).toEqual(new Set([calls()[2]!]));
    // Air first needs the failed key in the causal pass and retries it in the hazard pass.
    expect(calls().filter(k => lost.has(k))).toHaveLength(mode === 'air' ? 2 : 1);
    const successes = calls().filter(k => !lost.has(k));
    expect(new Set(successes).size).toBe(successes.length);
  });

  it('same-time turnpoint gust survives selection', async () => {
    // 2-leg 119.979 km out-and-return in Armenia (av-wrf): 10:00 AMT (06:00Z = f006) reaches 59.99 km turnpoint at f009.
    const route = [{ lat: 40.3, lon: 44.7 }, { lat: 40.8395, lon: 44.7 }, { lat: 40.3, lon: 44.7 }];
    const cumulative = cumulativeM(route), length = cumulative.at(-1)!, speedMps = 20 / 3.6;
    const cycleMs = Date.parse('2026-10-30T00:00:00.000Z');
    const wrfFrames = Array.from({ length: 12 }, (_, i) => {
      const h = i + 5;
      const validTime = new Date(cycleMs + h * HOUR).toISOString();
      return { id: `f${String(h).padStart(3, '0')}`, validTime, intervalStart: new Date(cycleMs + (h - 1) * HOUR).toISOString(), intervalEnd: validTime };
    });
    const build = fixtureBuild({
      model: 'av-wrf',
      frames: wrfFrames,
      layers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'bl-mean-wind-u', 'bl-mean-wind-v', 'star-rating', 'star-rating-reason']
    });
    const routeFrames: RouteFrame[] = wrfFrames.map(f => ({ id: f.id, validMs: Date.parse(f.validTime) }));
    const fine = routePackSurface(build.manifest.surfaces)!.grid;
    const native = build.manifest.surfaces.find(s => s.kind === 'native')!.grid;
    const days = routePackDays(build.manifest.frames, fine);
    const gustReason = starReasonCode({ status: 'hazard', stars: 0, factor: 'gusts', checks: 0, flags: 0 })!;
    const climbReason = starReasonCode({ status: 'valid', stars: 4, factor: 'climb', checks: 0, flags: 0 })!;
    const TURNPOINT_CELL = 22547;

    // Verify the exact turnpoint maps to native cell 22547 on av-wrf.
    expect(routePackReads(build, [{ lat: 40.8395, lon: 44.7, frame: 'f009' }]).reads[0]!.nativeCell).toBe(TURNPOINT_CELL);

    const makePack = (
      block: readonly [number, number],
      day: number,
      opts: { gustCells?: ReadonlySet<number>; gustFrame?: string; windVMps?: number; missingCells?: ReadonlySet<number> } = {}
    ) => {
      const [first, count] = days[day]!;
      const frameIds = build.manifest.frames.slice(first, first + count).map(f => f.id);
      const [columns, rows] = routePackCells(fine, block), size = columns * rows;
      const layers = ['usable-lift-msl', 'thermal-velocity', 'bl-mean-wind-u', 'bl-mean-wind-v'] as const;
      const scales = [1, 100, 100, 100];
      const values = new Int16Array(layers.length * frameIds.length * size);
      const flags = new Uint8Array(values.length);
      const windV = Math.round((opts.windVMps ?? 0) * 100);
      for (let f = 0; f < frameIds.length; f++) {
        for (let idx = 0; idx < size; idx++) {
          values[(0 * frameIds.length + f) * size + idx] = 2400; // usable-lift-msl
          values[(1 * frameIds.length + f) * size + idx] = 250; // thermal-velocity 2.5 m/s
          values[(2 * frameIds.length + f) * size + idx] = 0; // bl-mean-wind-u
          values[(3 * frameIds.length + f) * size + idx] = windV; // bl-mean-wind-v
        }
      }
      const cells = routePackNativeCells(fine, native, block);
      const nLayers = ['star-rating', 'star-rating-reason'] as const;
      const nValues = new Int16Array(nLayers.length * frameIds.length * cells.length);
      const nFlags = new Uint8Array(nValues.length);
      for (let f = 0; f < frameIds.length; f++) {
        const frameId = frameIds[f]!;
        for (let c = 0; c < cells.length; c++) {
          const cellId = cells[c]!;
          const starIdx = (0 * frameIds.length + f) * cells.length + c;
          const reasonIdx = (1 * frameIds.length + f) * cells.length + c;
          if (opts.missingCells?.has(cellId) && frameId === (opts.gustFrame ?? 'f009')) {
            nValues[starIdx] = ROUTE_PACK_NULL;
            nValues[reasonIdx] = 0;
          } else if (opts.gustCells?.has(cellId) && frameId === (opts.gustFrame ?? 'f009')) {
            nValues[starIdx] = 0;
            nFlags[starIdx] = STATUS_NO_LIFT; // hazard on star-rating
            nValues[reasonIdx] = gustReason * 100;
          } else {
            nValues[starIdx] = 400;
            nValues[reasonIdx] = climbReason * 100;
          }
        }
      }
      return decodeRoutePack(encodeRoutePack({
        version: 2, buildId: build.manifest.buildId, block: [block[0], block[1]], columns, rows, frames: frameIds,
        layers: [...layers], scales, values, flags,
        native: { cells, layers: [...nLayers], scales: [100, 100], values: nValues, flags: nFlags }
      }));
    };

    const flatLine: GroundLine = { groundAt: [0, length], ground: [500, 500], cumulative, turnpointGround: [500, 500, 500] };
    const startMs = Date.parse(wrfFrames.find(f => f.id === 'f006')!.validTime);
    const plan = { startMs, speedMps, minSpacingM: RouteForecast.minSpacingM(build), perFrame: PER_FRAME, frames: routeFrames };

    const runSelection = async (opts: Parameters<typeof makePack>[2]) => {
      const forecast = new RouteForecast({ routePack: async (_b, block, day) => makePack(block, day, opts) });
      const signal = new AbortController().signal;
      const preview = await readFlight(forecast, build, route, planFlight(build, route, routeFrames, startMs, speedMps), signal, new Set());
      const previewChip = flightScore(flatLine, preview, speedMps).chip;

      // Selected profile via planSamples() -> integrateRoute() -> verdict -> ownHour.
      const still = planSamples(route, plan);
      const stillValues = await forecast.read(build, still, signal, 'foreground');
      const final = await integrateRoute(
        route, plan, { samples: still, values: stillValues },
        moved => forecast.read(build, moved, signal, 'foreground'),
        sample => forecast.readIfLoaded(build, sample)
      );
      const ground = clearedGround(flatLine, final.samples.map(s => s.atM));
      const shown = routeVerdict(final.samples, final.values, ground, final.legs, length, speedMps, crux(flatLine, final.samples, final.values));
      const selectedChip = ownHour(previewChip, shown, final.legSpeedMps.includes(null));
      return { previewChip, shown, selectedChip, final };
    };

    // 1. Single localized native cell 22547 gust at f009 survives selection across preview, verdict, and ownHour.
    const localized = await runSelection({ gustCells: new Set([TURNPOINT_CELL]), gustFrame: 'f009' });
    expect(localized.previewChip).toEqual({ condition: 'hazard', hazard: true });
    expect(localized.shown).toEqual({ kind: 'hazard', factor: 'gusts' });
    expect(localized.selectedChip).toEqual({ condition: 'hazard', hazard: true });

    // 2. Wider control patch around cell 22547 behaves identically.
    const wider = await runSelection({ gustCells: new Set([TURNPOINT_CELL - 1, TURNPOINT_CELL, TURNPOINT_CELL + 1, TURNPOINT_CELL - native.width, TURNPOINT_CELL + native.width]), gustFrame: 'f009' });
    expect(wider.previewChip).toEqual({ condition: 'hazard', hazard: true });
    expect(wider.shown).toEqual({ kind: 'hazard', factor: 'gusts' });
    expect(wider.selectedChip).toEqual({ condition: 'hazard', hazard: true });

    // 3. Retimed-ETA shift counterexample: a northerly wind (v = -1.4 m/s, headwind on leg 0) delays turnpoint off f009 to f010 where cell 22547 is clean.
    const shifted = await runSelection({ gustCells: new Set([TURNPOINT_CELL]), gustFrame: 'f009', windVMps: -1.4 });
    const turnpointSample = shifted.final.samples.find(s => s.atM === cumulative[1]!)!;
    expect(turnpointSample.frame).toBe('f010');
    expect(shifted.shown.kind).not.toBe('hazard');
    expect(shifted.selectedChip.hazard).toBe(false);

    // 4. A gust away from the turnpoints is visible before selection too.
    const stillSamples = planSamples(route, plan);
    const f011ProfileOnly = stillSamples.find(s => s.frame === 'f011' && !cumulative.includes(s.atM) && Math.abs(s.atM - (cumulative[1]! + cumulative[2]!) / 2) > 5000)!;
    const f011Cell = routePackReads(build, [f011ProfileOnly]).reads[0]!.nativeCell!;
    const inverse = await runSelection({ gustCells: new Set([f011Cell]), gustFrame: 'f011' });
    expect(inverse.previewChip).toEqual({ condition: 'hazard', hazard: true });
    expect(inverse.shown).toEqual({ kind: 'hazard', factor: 'gusts' });
    expect(inverse.selectedChip).toEqual({ condition: 'hazard', hazard: true });

    // 5. Stale out-of-order async response arriving last is aborted and never contaminates the active read.
    const staleBuild = fixtureBuild({
      model: 'av-wrf',
      buildId: '20261030T000000Z-11111111-1111-4000-8000-000000000000',
      frames: wrfFrames,
      layers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'bl-mean-wind-u', 'bl-mean-wind-v', 'star-rating', 'star-rating-reason']
    });
    let resolveStale!: (pack: ReturnType<typeof makePack>) => void;
    const staleForecast = new RouteForecast({
      routePack: (b, block, day) => {
        if (b.manifest.buildId === staleBuild.manifest.buildId) return new Promise(resolve => { resolveStale = resolve; });
        return Promise.resolve(makePack(block, day, {}));
      }
    });
    const staleController = new AbortController(), freshController = new AbortController();
    const tpSample = { lat: 40.8395, lon: 44.7, atM: cumulative[1]!, leg: 0, etaMs: startMs + 3 * HOUR, frame: 'f009' };
    const staleError = staleForecast.read(staleBuild, [tpSample], staleController.signal, 'foreground').catch((err: unknown) => err);
    staleController.abort();
    const freshValues = await staleForecast.read(build, [tpSample], freshController.signal, 'foreground');
    resolveStale(makePack(routePackReads(build, [tpSample]).packs[0]!.block, 0, { gustCells: new Set([TURNPOINT_CELL]), gustFrame: 'f009' }));
    expect(await staleError).toMatchObject({ name: 'AbortError' });
    expect(freshValues[0]!.hazard).toBeNull();
  });

  // GFS's 3 h tail past 72 h as a fixture for steps over 1 h; the live planner stops at mapEndHour.
  it('scheduled 3h tail (GFS tail schedule) preserves custom routeAt and keeps true gaps honest', () => {
    const cycle = '2026-07-10T06:00:00.000Z', cycleMs = Date.parse(cycle);
    const manifest = { model: 'gfs', cycle };
    const leadHours: number[] = [];
    for (let h = 1; h <= 72; h++) leadHours.push(h);
    for (let h = 75; h <= 120; h += 3) leadHours.push(h);
    const gfs: RouteFrame[] = leadHours.map(h => {
      const validMs = cycleMs + h * HOUR;
      const validTime = new Date(validMs).toISOString();
      const intervalStart = new Date(validMs - HOUR).toISOString();
      return { id: `f${String(h).padStart(3, '0')}`, validMs, stepMs: frameStepMs(manifest, { validTime, intervalStart, intervalEnd: validTime }) };
    });
    const atLead = (hours: number) => cycleMs + hours * HOUR;
    const msOf = (list: readonly RouteFrame[], id: string | null) => list.find(f => f.id === id)?.validMs ?? null;

    // Scheduled 3h tail: +72:30 (06:30Z), +73:30 (07:30Z), +73:45 (07:45Z), +75:00 (09:00Z).
    expect(startFrame(gfs, atLead(72.5))).toBe('f072');
    expect(departure(gfs, atLead(72.5))).toEqual({ covered: true, frame: 'f072', ms: atLead(72.5) });
    expect(startFrame(gfs, atLead(73.5))).toBe('f072');
    expect(departure(gfs, atLead(73.5))).toEqual({ covered: true, frame: 'f072', ms: atLead(73.5) });
    expect(startFrame(gfs, atLead(73.75))).toBe('f075');
    expect(departure(gfs, atLead(73.75))).toEqual({ covered: true, frame: 'f075', ms: atLead(73.75) });
    expect(startFrame(gfs, atLead(75))).toBe('f075');
    expect(departure(gfs, atLead(75))).toEqual({ covered: true, frame: 'f075', ms: atLead(75) });

    // Off-chip selection indicator (Option A): on-frame selects chip, custom minute yields null.
    const onFrame = departure(gfs, atLead(75))!;
    const offFrame = departure(gfs, atLead(73.5))!;
    expect(onFrame.covered && msOf(gfs, onFrame.frame) === onFrame.ms ? onFrame.frame : null).toBe('f075');
    expect(offFrame.covered && msOf(gfs, offFrame.frame) === offFrame.ms ? offFrame.frame : null).toBeNull();

    // Missing f075 (09:00Z) outage gap: stays at 09:00Z (not 06:00Z), anchors day hours, leaves start samples unforecast.
    const noF075 = gfs.filter(f => f.id !== 'f075');
    expect(startFrame(noF075, atLead(75))).toBeNull();
    const gapDep = departure(noF075, atLead(75))!;
    expect(gapDep).toEqual({ covered: true, frame: 'f072', ms: atLead(75) });
    expect(gapDep.covered ? startHours(noF075, gapDep.frame, 'UTC', () => true).day : null).toBe('2026-07-13');
    const route = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.9 }];
    const gapSamples = planSamples(route, { startMs: gapDep.covered ? gapDep.ms : 0, speedMps: 20 / 3.6, minSpacingM: 10_000, perFrame: PER_FRAME, frames: noF075 });
    expect(gapSamples[0]!.frame).toBeNull();

    // Default 1h outage gap (missing f010): stays at asked time with unforecast start sample.
    const noF010 = gfs.filter(f => f.id !== 'f010');
    expect(startFrame(noF010, atLead(10))).toBeNull();
    const hourlyGap = departure(noF010, atLead(10))!;
    expect(hourlyGap).toEqual({ covered: true, frame: 'f009', ms: atLead(10) });
    expect(planSamples(route, { startMs: hourlyGap.covered ? hourlyGap.ms : 0, speedMps: 20 / 3.6, minSpacingM: 10_000, perFrame: PER_FRAME, frames: noF010 })[0]!.frame).toBeNull();

    // Run start/end boundaries: 1h first frame (±30m), 3h first/last frame (±90m).
    const first = gfs[0]!, last = gfs.at(-1)!;
    expect(frameHalfStepMs(first)).toBe(30 * 60_000);
    expect(frameHalfStepMs(last)).toBe(90 * 60_000);
    expect(departure(gfs, first.validMs - 30 * 60_000)).toEqual({ covered: true, frame: 'f001', ms: first.validMs - 30 * 60_000 });
    expect(departure(gfs, first.validMs - 31 * 60_000)).toEqual({
      covered: false, askedMs: first.validMs - 31 * 60_000, suggested: { frame: 'f024', ms: first.validMs - 31 * 60_000 + 24 * HOUR }
    });
    const tailOnly = gfs.filter(f => f.validMs >= atLead(75));
    expect(frameHalfStepMs(tailOnly[0]!)).toBe(90 * 60_000);
    expect(departure(tailOnly, atLead(75) - 90 * 60_000)).toEqual({ covered: true, frame: 'f075', ms: atLead(75) - 90 * 60_000 });
    expect(departure(gfs, last.validMs + 90 * 60_000)).toEqual({ covered: true, frame: 'f120', ms: last.validMs + 90 * 60_000 });
    expect(departure(gfs, last.validMs + 91 * 60_000)).toEqual({
      covered: false, askedMs: last.validMs + 91 * 60_000, suggested: { frame: 'f099', ms: last.validMs + 91 * 60_000 - 24 * HOUR }
    });

    // Out-of-horizon suggestion preserves supported custom minute offsets (:30, :15) and falls back when rolled outside run.
    const jul13 = Array.from({ length: 48 }, (_, h) => ({ id: `h${h}`, validMs: Date.parse('2026-07-13T00:00:00Z') + h * HOUR }));
    expect(departure(jul13, Date.parse('2026-07-11T10:30:00Z'))).toEqual({
      covered: false, askedMs: Date.parse('2026-07-11T10:30:00Z'), suggested: { frame: 'h10', ms: Date.parse('2026-07-13T10:30:00Z') }
    });
    expect(departure(jul13, Date.parse('2026-07-11T10:15:00Z'))).toEqual({
      covered: false, askedMs: Date.parse('2026-07-11T10:15:00Z'), suggested: { frame: 'h10', ms: Date.parse('2026-07-13T10:15:00Z') }
    });
    const shortRun = Array.from({ length: 7 }, (_, h) => ({ id: `h${12 + h}`, validMs: Date.parse('2026-07-13T12:00:00Z') + h * HOUR }));
    expect(departure(shortRun, Date.parse('2026-07-11T10:30:00Z'))).toEqual({
      covered: false, askedMs: Date.parse('2026-07-11T10:30:00Z'), suggested: { frame: 'h18', ms: Date.parse('2026-07-13T18:00:00Z') }
    });

    // DST transitions preserve custom minute offsets in the explicit shift suggestion.
    const spring = Array.from({ length: 48 }, (_, h) => ({ id: `h${h}`, validMs: Date.parse('2026-03-30T00:00:00Z') + h * HOUR }));
    expect(departure(spring, Date.parse('2026-03-27T10:30:00Z'), 'Europe/Paris')).toEqual({
      covered: false, askedMs: Date.parse('2026-03-27T10:30:00Z'), suggested: { frame: 'h9', ms: Date.parse('2026-03-30T09:30:00Z') }
    });
    const autumn = Array.from({ length: 48 }, (_, h) => ({ id: `h${h}`, validMs: Date.parse('2026-10-26T00:00:00Z') + h * HOUR }));
    expect(departure(autumn, Date.parse('2026-10-23T09:15:00Z'), 'Europe/Paris')).toEqual({
      covered: false, askedMs: Date.parse('2026-10-23T09:15:00Z'), suggested: { frame: 'h10', ms: Date.parse('2026-10-26T10:15:00Z') }
    });

    // A reloaded custom 3h-tail, confirmed or outage-gap start (its routeAt) resolves to the same instant.
    for (const [list, ms] of [[gfs, atLead(73.5)], [gfs, atLead(73.75)], [noF075, atLead(75)], [jul13, Date.parse('2026-07-13T10:30:00Z')]] as const) {
      const resolved = departure(list, ms);
      expect(resolved?.covered ? resolved.ms : null).toBe(ms);
    }
  });

  it('surfaces instability advisories on hour chips without conflating them with hazards (#557)', () => {
    const base = {
      covered: true, noLift: false, night: false, liftMslM: 2600, liftAglM: 2100, climbMps: 2.6, cloudBaseM: null, overdeveloped: false, lowCloud: false,
      thermalTopM: null, lclM: null, wStarMps: 3.1, windFromDeg: null, windMps: null, hazard: null as 'storm' | null,
      advisories: [] as ('unstable' | 'storm-risk' | 'wet')[], surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: 0
    };
    const stormRisk = { ...base, advisories: ['unstable', 'storm-risk'] as ('unstable' | 'storm-risk')[] };
    const wetStorm = { ...stormRisk, hazard: 'storm' as const, precipMmHr: 0.5 };

    // Zero-rain storm-risk cells rate 'unstable' with hazard: false (never unqualified 'good').
    expect(hourCondition([stormRisk, stormRisk], [500, 500])).toEqual({ condition: 'unstable', hazard: false });
    // Partial coverage still surfaces an unstable start rather than hiding it as 'none'.
    expect(hourCondition([stormRisk, null], [500, 500])).toEqual({ condition: 'unstable', hazard: false });
    // A precipitation-supported storm hazard stays 'hazard' with hazard: true.
    expect(hourCondition([stormRisk, wetStorm], [500, 500])).toEqual({ condition: 'hazard', hazard: true });
    // ownHour carries an unstable head verdict onto the profile's start chip without setting hazard: true.
    expect(ownHour({ condition: 'good', hazard: false }, { kind: 'unstable', advisory: 'storm-risk' }, false)).toEqual({ condition: 'unstable', hazard: false });
    expect(ownHour({ condition: 'unstable', hazard: false }, { kind: 'hazard', factor: 'storm' }, false)).toEqual({ condition: 'hazard', hazard: true });
  });

  it('flags intermediate storm at km 8.5-11.5 on a 60 km leg before selection using in-memory packs (#558)', async () => {
    // 60 km north-south leg inside av-wrf (Armenia): 40.3 -> 40.8396 N along 44.7 E.
    const route = [{ lat: 40.3, lon: 44.7 }, { lat: 40.8396, lon: 44.7 }];
    const cumulative = cumulativeM(route), length = cumulative.at(-1)!, speedMps = 20 / 3.6;
    expect(length).toBeGreaterThan(59_500);
    expect(length).toBeLessThan(60_500);

    const cycleMs = Date.parse('2026-10-30T00:00:00.000Z');
    const wrfFrames = Array.from({ length: 12 }, (_, i) => {
      const h = i + 5;
      const validTime = new Date(cycleMs + h * HOUR).toISOString();
      return { id: `f${String(h).padStart(3, '0')}`, validTime, intervalStart: new Date(cycleMs + (h - 1) * HOUR).toISOString(), intervalEnd: validTime };
    });
    const build = fixtureBuild({
      model: 'av-wrf',
      frames: wrfFrames,
      layers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'bl-mean-wind-u', 'bl-mean-wind-v', 'star-rating', 'star-rating-reason']
    });
    const routeFrames: RouteFrame[] = wrfFrames.map(f => ({ id: f.id, validMs: Date.parse(f.validTime) }));
    const fine = routePackSurface(build.manifest.surfaces)!.grid;
    const native = build.manifest.surfaces.find(s => s.kind === 'native')!.grid;
    const days = routePackDays(build.manifest.frames, fine);
    const stormReason = starReasonCode({ status: 'hazard', stars: 0, factor: 'storm', checks: 0, flags: 0 })!;
    const climbReason = starReasonCode({ status: 'valid', stars: 4, factor: 'climb', checks: 0, flags: 0 })!;

    // Collect every native cell intersected by km 8.5-11.5 along the 60 km leg.
    const stormCells = new Set<number>();
    for (let m = 8_500; m <= 11_500; m += 250) {
      const lat = route[0]!.lat + (route[1]!.lat - route[0]!.lat) * (m / length);
      const cell = routePackReads(build, [{ lat, lon: 44.7, frame: 'f007' }]).reads[0]?.nativeCell;
      if (cell != null) stormCells.add(cell);
    }
    expect(stormCells.size).toBeGreaterThan(0);

    // Storm sits at km 8.5-11.5 during f007 (reached ~30 min after f006 departure, or at departure+30m from f007).
    // Departure at f006 (selected) is clean at f006/km 0..10? At 20 km/h, km 10 is reached at +30 min -> f006/f007 boundary;
    // put the storm in f008 so f006 (selected) is clean, f008 (unselected, reaches km 10 at +30m = f008) hits it, and f010 is clean.
    const makePack = (block: readonly [number, number], day: number) => {
      const [first, count] = days[day]!;
      const frameIds = build.manifest.frames.slice(first, first + count).map(f => f.id);
      const [columns, rows] = routePackCells(fine, block), size = columns * rows;
      const layers = ['usable-lift-msl', 'thermal-velocity', 'bl-mean-wind-u', 'bl-mean-wind-v'] as const;
      const scales = [1, 100, 100, 100];
      const values = new Int16Array(layers.length * frameIds.length * size);
      const flags = new Uint8Array(values.length);
      for (let f = 0; f < frameIds.length; f++) {
        for (let idx = 0; idx < size; idx++) {
          values[(0 * frameIds.length + f) * size + idx] = 2400;
          values[(1 * frameIds.length + f) * size + idx] = 250;
        }
      }
      const cells = routePackNativeCells(fine, native, block);
      const nLayers = ['star-rating', 'star-rating-reason'] as const;
      const nValues = new Int16Array(nLayers.length * frameIds.length * cells.length);
      const nFlags = new Uint8Array(nValues.length);
      for (let f = 0; f < frameIds.length; f++) {
        const frameId = frameIds[f]!;
        for (let c = 0; c < cells.length; c++) {
          const starIdx = (0 * frameIds.length + f) * cells.length + c;
          const reasonIdx = (1 * frameIds.length + f) * cells.length + c;
          if (frameId === 'f008' && stormCells.has(cells[c]!)) {
            nValues[starIdx] = 0;
            nFlags[starIdx] = STATUS_NO_LIFT;
            nValues[reasonIdx] = stormReason * 100;
          } else {
            nValues[starIdx] = 400;
            nValues[reasonIdx] = climbReason * 100;
          }
        }
      }
      return decodeRoutePack(encodeRoutePack({
        version: 2, buildId: build.manifest.buildId, block: [block[0], block[1]], columns, rows, frames: frameIds,
        layers: [...layers], scales, values, flags,
        native: { cells, layers: [...nLayers], scales: [100, 100], values: nValues, flags: nFlags }
      }));
    };

    const routePack = vi.fn(async (_b: typeof build, block: readonly [number, number], day: number) => makePack(block, day));
    const forecast = new RouteForecast({ routePack });
    const signal = new AbortController().signal;
    const flatLine: GroundLine = { groundAt: [0, length], ground: [500, 500], cumulative, turnpointGround: [500, 500] };

    // 1. Load the selected profile at f006 first (populates in-memory route packs along the 60 km leg).
    const minSpacingM = RouteForecast.minSpacingM(build);
    const selectedPlan = { startMs: Date.parse(wrfFrames.find(f => f.id === 'f006')!.validTime), speedMps, minSpacingM, perFrame: PER_FRAME, frames: routeFrames };
    const selectedSamples = planSamples(route, selectedPlan);
    await forecast.read(build, selectedSamples, signal, 'foreground');
    const packsLoadedForProfile = routePack.mock.calls.length;
    expect(packsLoadedForProfile).toBeGreaterThan(0);

    // 2. Evaluate unselected departure chips (f006, f008, f010) before selecting f008.
    const withDense = [];
    for (const id of ['f006', 'f008', 'f010']) {
      const plan = planFlight(build, route, routeFrames, routeFrames.find(frame => frame.id === id)!.validMs, speedMps);
      const flight = await readFlight(forecast, build, route, plan, signal, new Set());
      withDense.push(flightScore(flatLine, flight, speedMps).chip);
    }
    expect(routePack).toHaveBeenCalledTimes(packsLoadedForProfile);
    // Packed route inputs omit gust/CAPE checks (#862), so clean hours stay unchecked ('none') rather than unqualified 'good'.
    expect(withDense[0]).toEqual({ condition: 'none', hazard: false });
    expect(withDense[1]!.hazard).toBe(true);
    expect(withDense[2]).toEqual({ condition: 'none', hazard: false });

    // 3. Selecting f008 agrees via verdict, hazardRuns, and ownHour even when coarse profile columns step over the storm.
    const f008StartMs = Date.parse(wrfFrames.find(f => f.id === 'f008')!.validTime);
    const f008Plan = { startMs: f008StartMs, speedMps, minSpacingM, perFrame: PER_FRAME, frames: routeFrames };
    const f008Samples = planSamples(route, f008Plan);
    const f008Values = await forecast.read(build, f008Samples, signal, 'foreground');
    const f008Trav = traverseRouteHazardCells(build, route, { startMs: f008StartMs, speedMps, frames: routeFrames });
    const f008HazardValues = await forecast.read(build, f008Trav.samples, signal, 'foreground');
    const f008HazardSpans = collectHazardSpans(f008Trav, f008HazardValues);
    const f008Shown = routeVerdict(f008Samples, f008Values, clearedGround(flatLine, f008Samples.map(s => s.atM)), legWinds(route, f008Samples, f008Values), length, speedMps, crux(flatLine, f008Samples, f008Values), f008HazardSpans);
    expect(f008Shown).toEqual({ kind: 'hazard', factor: 'storm' });
    expect(hazardRuns(f008Samples, f008Values, length, f008HazardSpans).length).toBeGreaterThan(0);
    expect(ownHour(withDense[1]!, f008Shown, false)).toEqual({ condition: 'hazard', hazard: true });
  });

  it('bounds native-cell checks on long routes and skips hazards beyond the blocked leg (#558, #696)', () => {
    const DEG = 111_194.92664455873;
    const gfsBuild = fixtureBuild({
      model: 'gfs',
      frames: frames.slice(0, 24).map(f => ({
        id: f.id, validTime: new Date(f.validMs).toISOString(),
        intervalStart: new Date(f.validMs - HOUR).toISOString(), intervalEnd: new Date(f.validMs).toISOString()
      })),
      layers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'bl-mean-wind-u', 'bl-mean-wind-v', 'star-rating', 'star-rating-reason']
    });
    // 500 km route stays within MAX_HAZARD_CELLS per departure without truncating.
    const longRoute = [{ lat: 40, lon: 0 }, { lat: 40, lon: 500_000 / (DEG * Math.cos(40 * Math.PI / 180)) }];
    for (const startMs of [10 * HOUR, 11 * HOUR]) {
      const bounded = traverseRouteHazardCells(gfsBuild, longRoute, { startMs, speedMps: 10, frames });
      expect(bounded.samples.length).toBeLessThanOrEqual(MAX_HAZARD_CELLS);
      expect(bounded.truncated).toBe(false);
    }

    // The wind blocks the second leg at cumulative[1].
    const twoLeg = [{ lat: 40, lon: 0 }, { lat: 40, lon: 30_000 / (DEG * Math.cos(40 * Math.PI / 180)) }, { lat: 40, lon: 60_000 / (DEG * Math.cos(40 * Math.PI / 180)) }];
    const cumulative = cumulativeM(twoLeg);
    const blocked = traverseRouteHazardCells(gfsBuild, twoLeg, { startMs: frames[10]!.validMs, speedMps: 10, frames, legSpeedMps: [10, null] });
    expect(blocked.reachedEndM).toBeCloseTo(cumulative[1]!, 6);
    expect(blocked.spans.every(span => span.endM <= cumulative[1]! + 1e-6)).toBe(true);
    // The same cutoff applies partway through a leg.
    const midLegCutoff = traverseRouteHazardCells(gfsBuild, twoLeg, { startMs: frames[10]!.validMs, speedMps: 10, frames, blockedAtM: 15_000 });
    expect(midLegCutoff.reachedEndM).toBe(15_000);
    expect(midLegCutoff.spans.every(span => span.endM <= 15_000 + 1e-6)).toBe(true);
  });

  it('builds k=1 WRF fixtures matching models.json and detects every crossed native cell, diagonal, reversed, block-seam, and cross-hour hazard (#696)', async () => {
    for (const model of ['av-wrf', 'wrf-va-1km', 'wrf-nz-alps-1p5km'] as const) {
      const b = fixtureBuild({ model, layers: ['usable-lift-msl', 'usable-lift-agl', 'star-rating', 'star-rating-reason'] });
      const native = b.manifest.surfaces.find(s => s.kind === 'native')!.grid;
      const fine = b.manifest.surfaces.find(s => s.kind === 'fine')!.grid;
      expect(fine.width).toBe(native.width);
      expect(fine.height).toBe(native.height);
    }

    const cycleMs = Date.parse('2026-10-30T00:00:00.000Z');
    const wrfFrames = Array.from({ length: 12 }, (_, i) => {
      const h = i + 5;
      const validTime = new Date(cycleMs + h * HOUR).toISOString();
      return { id: `f${String(h).padStart(3, '0')}`, validTime, intervalStart: new Date(cycleMs + (h - 1) * HOUR).toISOString(), intervalEnd: validTime };
    });
    const build = fixtureBuild({
      model: 'av-wrf',
      frames: wrfFrames,
      layers: ['usable-lift-msl', 'usable-lift-agl', 'thermal-velocity', 'bl-mean-wind-u', 'bl-mean-wind-v', 'star-rating', 'star-rating-reason']
    });
    const routeFrames: RouteFrame[] = wrfFrames.map(f => ({ id: f.id, validMs: Date.parse(f.validTime) }));
    const fine = routePackSurface(build.manifest.surfaces)!.grid;
    const native = build.manifest.surfaces.find(s => s.kind === 'native')!.grid;
    const nativeGeo = prepareGridGeometry(native);
    const days = routePackDays(build.manifest.frames, fine);
    const gustReason = starReasonCode({ status: 'hazard', stars: 0, factor: 'gusts', checks: 0, flags: 0 })!;
    const climbReason = starReasonCode({ status: 'valid', stars: 4, factor: 'climb', checks: 0, flags: 0 })!;
    const minSpacingM = RouteForecast.minSpacingM(build);
    expect(minSpacingM).toBe(6000);

    const makePackFactory = (hazardAt: (frameId: string, cell: number) => boolean, failBlock?: (block: readonly [number, number]) => boolean) =>
      async (_b: typeof build, block: readonly [number, number], day: number) => {
        if (failBlock?.(block)) throw new Error('block unavailable');
        const [first, count] = days[day]!;
        const frameIds = build.manifest.frames.slice(first, first + count).map(f => f.id);
        const [columns, rows] = routePackCells(fine, block), size = columns * rows;
        const layers = ['usable-lift-msl', 'thermal-velocity', 'bl-mean-wind-u', 'bl-mean-wind-v'] as const;
        const scales = [1, 100, 100, 100];
        const values = new Int16Array(layers.length * frameIds.length * size);
        const flags = new Uint8Array(values.length);
        for (let f = 0; f < frameIds.length; f++) {
          for (let idx = 0; idx < size; idx++) {
            values[(0 * frameIds.length + f) * size + idx] = 2400;
            values[(1 * frameIds.length + f) * size + idx] = 250;
          }
        }
        const cells = routePackNativeCells(fine, native, block);
        const nLayers = ['star-rating', 'star-rating-reason'] as const;
        const nValues = new Int16Array(nLayers.length * frameIds.length * cells.length);
        const nFlags = new Uint8Array(nValues.length);
        for (let f = 0; f < frameIds.length; f++) {
          const frameId = frameIds[f]!;
          for (let c = 0; c < cells.length; c++) {
            const starIdx = (0 * frameIds.length + f) * cells.length + c;
            const reasonIdx = (1 * frameIds.length + f) * cells.length + c;
            if (hazardAt(frameId, cells[c]!)) {
              nValues[starIdx] = 0;
              nFlags[starIdx] = STATUS_NO_LIFT;
              nValues[reasonIdx] = gustReason * 100;
            } else {
              nValues[starIdx] = 400;
              nFlags[starIdx] = 0;
              nValues[reasonIdx] = climbReason * 100;
            }
          }
        }
        return decodeRoutePack(encodeRoutePack({
          version: 2, buildId: build.manifest.buildId, block: [block[0], block[1]], columns, rows, frames: frameIds,
          layers: [...layers], scales, values, flags,
          native: { cells, layers: [...nLayers], scales: [100, 100], values: nValues, flags: nFlags }
        }));
      };

    // 1. 60 km northbound av-wrf leg: verify all 21 crossed native donor cells (including cell 18671 at km 3).
    const route = [{ lat: 40.3, lon: 44.7 }, { lat: 40.8396, lon: 44.7 }];
    const cumulative = cumulativeM(route), length = cumulative.at(-1)!, speedMps = 20 / 3.6;
    const flatLine: GroundLine = { groundAt: [0, length], ground: [500, 500], cumulative, turnpointGround: [500, 500] };
    const startMs = Date.parse(wrfFrames.find(f => f.id === 'f006')!.validTime);
    const signal = new AbortController().signal;

    // Ground-truth crossed native donor cells along the 60 km leg via fine 25 m sweep.
    const expectedCells = new Set<number>();
    for (let m = 0; m <= length; m += 25) {
      const lat = route[0]!.lat + (route[1]!.lat - route[0]!.lat) * (m / length);
      const cell = routePackReads(build, [{ lat, lon: 44.7, frame: 'f006' }]).reads[0]?.nativeCell;
      if (cell != null) expectedCells.add(cell);
    }
    expect(expectedCells.size).toBe(21);
    expect(expectedCells.has(18671)).toBe(true);

    // Coarse profile columns stay bounded (11 columns) and step over cell 18671 on their own.
    const profileSamples = planSamples(route, { startMs, speedMps, minSpacingM, perFrame: PER_FRAME, frames: routeFrames });
    expect(profileSamples.length).toBe(11);
    const profileCells = new Set(routePackReads(build, profileSamples).reads.map(r => r?.nativeCell));
    expect(profileCells.has(18671)).toBe(false);

    // Every single one of the 21 crossed native donor cells (injected at all frames) is caught on BOTH
    // unselected departure chips AND selected profile (verdict, ownHour, hazardRuns, chart columns).
    for (const targetCell of expectedCells) {
      const forecast = new RouteForecast({ routePack: makePackFactory((_f, c) => c === targetCell) });
      // Selected profile at f006
      const pValues = await forecast.read(build, profileSamples, signal, 'foreground');
      const trav = traverseRouteHazardCells(build, route, { startMs, speedMps, frames: routeFrames });
      const hValues = await forecast.read(build, trav.samples, signal, 'foreground');
      const hSpans = collectHazardSpans(trav, hValues);
      const shown = routeVerdict(profileSamples, pValues, clearedGround(flatLine, profileSamples.map(s => s.atM)), legWinds(route, profileSamples, pValues), length, speedMps, crux(flatLine, profileSamples, pValues), hSpans);
      expect(shown, `selected verdict for cell ${targetCell}`).toEqual({ kind: 'hazard', factor: 'gusts' });
      const runs = hazardRuns(profileSamples, pValues, length, hSpans);
      expect(runs.length, `hazardRuns for cell ${targetCell}`).toBeGreaterThan(0);
      const chartCols = applyHazardSpans(profileSamples, pValues, length, hSpans);
      expect(chartCols.some(c => c?.hazard === 'gusts'), `chart column hazard for cell ${targetCell}`).toBe(true);
      expect(ownHour({ condition: 'good', hazard: false }, shown, false)).toEqual({ condition: 'hazard', hazard: true });

      // Unselected departure chips (f006, f008)
      const chips = [];
      for (const ms of [startMs, startMs + 2 * HOUR]) {
        const plan = planFlight(build, route, routeFrames, ms, speedMps);
        const flight = await readFlight(forecast, build, route, plan, signal, new Set());
        chips.push(flightScore(flatLine, flight, speedMps).chip);
      }
      expect(chips[0]!.hazard, `chip f006 hazard for cell ${targetCell}`).toBe(true);
      expect(chips[1]!.hazard, `chip f008 hazard for cell ${targetCell}`).toBe(true);
    }

    // 2. Reversed direction visits the exact same 21 native donor cells.
    const reversed = [route[1]!, route[0]!];
    const revTrav = traverseRouteHazardCells(build, reversed, { startMs, speedMps, frames: routeFrames });
    const revCells = new Set(routePackReads(build, revTrav.samples).reads.map(r => r?.nativeCell));
    expect(revCells).toEqual(expectedCells);

    // 3. Diagonal corner crossing: leg passing diagonally across native cells catches corner-clipped cells.
    const diagStart = nativeGeo.gridToGeographic(100.2, 80.22)!;
    const diagEnd = nativeGeo.gridToGeographic(103.8, 83.78)!;
    const diagRoute = [diagStart, diagEnd];
    const diagLen = cumulativeM(diagRoute).at(-1)!;
    const diagExpected = new Set<number>();
    for (let m = 0; m <= diagLen; m += 20) {
      const t = m / diagLen;
      const cell = routePackReads(build, [{ lat: diagStart.lat + (diagEnd.lat - diagStart.lat) * t, lon: diagStart.lon + (diagEnd.lon - diagStart.lon) * t, frame: 'f006' }]).reads[0]?.nativeCell;
      if (cell != null) diagExpected.add(cell);
    }
    const diagTrav = traverseRouteHazardCells(build, diagRoute, { startMs, speedMps, frames: routeFrames });
    const diagCells = new Set(routePackReads(build, diagTrav.samples).reads.map(r => r?.nativeCell));
    for (const c of diagExpected) expect(diagCells.has(c), `diagonal cell ${c}`).toBe(true);

    // 4. Block-seam crossing (col 15 -> 16 in ROUTE_PACK_SIDE=16 blocks): single-cell hazard on either side is caught.
    const seamA = nativeGeo.gridToGeographic(14.2, 80.2)!;
    const seamB = nativeGeo.gridToGeographic(17.8, 80.2)!;
    const seamRoute = [seamA, seamB];
    const seamLeftCell = 80 * native.width + 15, seamRightCell = 80 * native.width + 16;
    for (const seamCell of [seamLeftCell, seamRightCell]) {
      const forecast = new RouteForecast({ routePack: makePackFactory((_f, c) => c === seamCell) });
      const trav = traverseRouteHazardCells(build, seamRoute, { startMs, speedMps, frames: routeFrames });
      const vals = await forecast.read(build, trav.samples, signal, 'foreground');
      const spans = collectHazardSpans(trav, vals);
      expect(spans.some(s => s.hazard === 'gusts'), `seam cell ${seamCell}`).toBe(true);
    }

    // 5. Cross-hour valid-frame transition inside a single cell: at 20 km/h, km 10 is reached at +30 min (f006 -> f007).
    const cellAtKm10 = routePackReads(build, [{ lat: route[0]!.lat + (route[1]!.lat - route[0]!.lat) * (10_000 / length), lon: 44.7, frame: 'f006' }]).reads[0]!.nativeCell!;
    for (const targetFrame of ['f006', 'f007'] as const) {
      const forecast = new RouteForecast({ routePack: makePackFactory((f, c) => f === targetFrame && c === cellAtKm10) });
      const trav = traverseRouteHazardCells(build, route, { startMs, speedMps, frames: routeFrames });
      const vals = await forecast.read(build, trav.samples, signal, 'foreground');
      const spans = collectHazardSpans(trav, vals);
      expect(spans.some(s => s.hazard === 'gusts'), `cross-hour transition frame ${targetFrame} in cell ${cellAtKm10}`).toBe(true);
    }

    // 6. Missing/unloaded block withholds 'good' and reports 'none' on chips and 'partial' on verdict / 'none' on ownHour.
    const seamPacks = routePackReads(build, [
      { ...seamA, frame: 'f006' }, { ...seamB, frame: 'f006' }
    ]).packs;
    expect(seamPacks.length).toBeGreaterThanOrEqual(2);
    const missingBlock = seamPacks[1]!.block;
    const missingForecast = new RouteForecast({ routePack: makePackFactory(() => false, block => block[0] === missingBlock[0] && block[1] === missingBlock[1]) });
    const seamCum = cumulativeM(seamRoute), seamLen = seamCum.at(-1)!;
    const seamLine: GroundLine = { groundAt: [0, seamLen], ground: [500, 500], cumulative: seamCum, turnpointGround: [500, 500] };
    const seamProfileSamples = planSamples(seamRoute, { startMs, speedMps, minSpacingM, perFrame: PER_FRAME, frames: routeFrames });
    const seamProfileVals = await missingForecast.read(build, seamProfileSamples, signal, 'foreground');
    const seamTrav = traverseRouteHazardCells(build, seamRoute, { startMs, speedMps, frames: routeFrames });
    const seamTravVals = await missingForecast.read(build, seamTrav.samples, signal, 'foreground');
    const seamSpans = collectHazardSpans(seamTrav, seamTravVals);
    const seamVerdict = routeVerdict(seamProfileSamples, seamProfileVals, clearedGround(seamLine, seamProfileSamples.map(s => s.atM)), legWinds(seamRoute, seamProfileSamples, seamProfileVals), seamLen, speedMps, crux(seamLine, seamProfileSamples, seamProfileVals), seamSpans);
    expect(seamVerdict.kind).toBe('partial');
    expect(ownHour({ condition: 'good', hazard: false }, seamVerdict, false)).toEqual({ condition: 'none', hazard: false });
    const seamPlan = planFlight(build, seamRoute, routeFrames, startMs, speedMps);
    const seamFlight = await readFlight(missingForecast, build, seamRoute, seamPlan, signal, new Set());
    expect(flightScore(seamLine, seamFlight, speedMps).chip).toEqual({ condition: 'none', hazard: false });

    // 7. Intermediate cell 18671 (stepped over by coarse profile columns) with hazard-data-missing withholds 'good'
    // on verdict ('partial'), ownHour ('none'), chart column hazard state, and unselected departure chips ('none').
    const missingCellForecast = new RouteForecast({
      routePack: async (_b, block, day) => {
        const pack = await makePackFactory(() => false)(_b, block, day);
        const idx = pack.native?.cells.indexOf(18671) ?? -1;
        if (idx >= 0 && pack.native) {
          const nFrames = pack.frames.length, nCells = pack.native.cells.length;
          for (let f = 0; f < nFrames; f++) {
            pack.native.values[(0 * nFrames + f) * nCells + idx] = ROUTE_PACK_NULL;
            pack.native.values[(1 * nFrames + f) * nCells + idx] = ROUTE_PACK_NULL;
          }
        }
        return pack;
      }
    });
    const mcProfileVals = await missingCellForecast.read(build, profileSamples, signal, 'foreground');
    // All coarse profile columns themselves are clean and covered.
    expect(mcProfileVals.every(v => v?.covered && v.hazard === null)).toBe(true);
    const mcTrav = traverseRouteHazardCells(build, route, { startMs, speedMps, frames: routeFrames });
    const mcTravVals = await missingCellForecast.read(build, mcTrav.samples, signal, 'foreground');
    const mcSpans = collectHazardSpans(mcTrav, mcTravVals);
    expect(mcSpans.some(s => s.hazard === 'hazard-data-missing')).toBe(true);
    const mcVerdict = routeVerdict(profileSamples, mcProfileVals, clearedGround(flatLine, profileSamples.map(s => s.atM)), legWinds(route, profileSamples, mcProfileVals), length, speedMps, crux(flatLine, profileSamples, mcProfileVals), mcSpans);
    expect(mcVerdict.kind).toBe('partial');
    expect(ownHour({ condition: 'good', hazard: false }, mcVerdict, false)).toEqual({ condition: 'none', hazard: false });
    expect(applyHazardSpans(profileSamples, mcProfileVals, length, mcSpans).some(c => c?.hazard === 'hazard-data-missing')).toBe(true);
    const departurePlan = planFlight(build, route, routeFrames, startMs, speedMps);
    const missingFlight = await readFlight(missingCellForecast, build, route, departurePlan, signal, new Set());
    expect(flightScore(flatLine, missingFlight, speedMps).chip).toEqual({ condition: 'none', hazard: false });

    // 8. Budget-capped traverse withholds 'good': reports 'partial' on verdict, 'none' on ownHour and departure chips.
    const cleanForecast = new RouteForecast({ routePack: makePackFactory(() => false) });
    const cleanProfileVals = await cleanForecast.read(build, profileSamples, signal, 'foreground');
    const cappedTrav = traverseRouteHazardCells(build, route, { startMs, speedMps, frames: routeFrames, maxCells: 5 });
    expect(cappedTrav.truncated).toBe(true);
    const cappedVals = await cleanForecast.read(build, cappedTrav.samples, signal, 'foreground');
    const cappedSpans = collectHazardSpans(cappedTrav, cappedVals);
    const cappedVerdict = routeVerdict(profileSamples, cleanProfileVals, clearedGround(flatLine, profileSamples.map(s => s.atM)), legWinds(route, profileSamples, cleanProfileVals), length, speedMps, crux(flatLine, profileSamples, cleanProfileVals), cappedSpans);
    expect(cappedVerdict.kind).toBe('partial');
    expect(ownHour({ condition: 'good', hazard: false }, cappedVerdict, false)).toEqual({ condition: 'none', hazard: false });
    const cleanFlight = await readFlight(cleanForecast, build, route, departurePlan, signal, new Set());
    expect(flightScore(flatLine, { ...cleanFlight, hazardSpans: cappedSpans }, speedMps).chip).toEqual({ condition: 'none', hazard: false });

    // 9. A mid-leg cutoff preserves every reached cell up to blockedAtM.
    // A null speed span also limits reachedEndM.
    const pass3Plan = { startMs, speedMps, minSpacingM, perFrame: PER_FRAME, frames: routeFrames };
    const pass3Still = planSamples(route, pass3Plan);
    // The headwind increases from 2.5 m/s in f009 to 5 m/s in f010, blocking progress.
    const cleanVal = (windMps: number, hazard: 'gusts' | null = null) => ({
      covered: true, noLift: false, night: false, liftMslM: 2400, liftAglM: 1900, climbMps: 2,
      cloudBaseM: null, overdeveloped: false, lowCloud: false, thermalTopM: 2400, lclM: null,
      wStarMps: 2.5, windFromDeg: 0, windMps, hazard, advisories: [],
      surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null
    });
    const windForFrame = (frame: string | null) => cleanVal(frame === 'f010' ? 5 : 2.5);
    const p3StillVals = pass3Still.map(s => windForFrame(s.frame));
    const p3Done = await integrateRoute(
      route, pass3Plan, { samples: pass3Still, values: p3StillVals },
      async moved => moved.map(s => windForFrame(s.frame))
    );
    expect(p3Done.blockedAtM).not.toBeNull();
    expect(p3Done.blockedAtM!).toBeGreaterThan(20_000);
    expect(p3Done.blockedAtM!).toBeLessThan(length);
    // Using causal speedSpans (as route-planner.tsx does) reaches all the way to blockedAtM without premature abort.
    const p3Trav = traverseRouteHazardCells(build, route, {
      startMs, speedMps, frames: routeFrames,
      legSpeedMps: p3Done.legSpeedMps,
      speedSpans: p3Done.speedSpans,
      blockedAtM: p3Done.blockedAtM
    });
    expect(p3Trav.reachedEndM).toBeCloseTo(p3Done.blockedAtM!, 6);
    expect(p3Trav.spans.at(-1)?.endM).toBeCloseTo(p3Done.blockedAtM!, 3);
    // Only the cell just before blockedAtM lies within the reached stretch.
    const reachedM = p3Done.blockedAtM! - 1500;
    const reachedCell = routePackReads(build, [{ lat: route[0]!.lat + (route[1]!.lat - route[0]!.lat) * (reachedM / length), lon: 44.7, frame: 'f006' }]).reads[0]!.nativeCell!;
    const unreachedM = Math.min(length - 500, p3Done.blockedAtM! + 6000);
    const unreachedCell = routePackReads(build, [{ lat: route[0]!.lat + (route[1]!.lat - route[0]!.lat) * (unreachedM / length), lon: 44.7, frame: 'f006' }]).reads[0]!.nativeCell!;
    const p3TravCells = new Set(routePackReads(build, p3Trav.samples).reads.map(r => r?.nativeCell));
    expect(p3TravCells.has(reachedCell)).toBe(true);
    expect(p3TravCells.has(unreachedCell)).toBe(false);
    // Direct null span in speedSpans also caps reachedEndM cleanly at span.startM.
    const nullSpanTrav = traverseRouteHazardCells(build, route, {
      startMs, speedMps, frames: routeFrames,
      speedSpans: [{ startM: 0, endM: 18_000, speedMps }, { startM: 18_000, endM: length, speedMps: null }]
    });
    expect(nullSpanTrav.reachedEndM).toBe(18_000);
    expect(nullSpanTrav.spans.at(-1)?.endM).toBeCloseTo(18_000, 3);

    // 10. Grid-boundary grazing segment (c0 === c1 < 1 - EPS) still emits the trailing off-grid span as missing.
    const cornerIn = nativeGeo.gridToGeographic(0, 10)!;
    const outsideWest = nativeGeo.gridToGeographic(-2, 10)!;
    const grazeRoute = [cornerIn, outsideWest];
    const grazeLen = cumulativeM(grazeRoute).at(-1)!;
    const grazeTrav = traverseRouteHazardCells(build, grazeRoute, { startMs, speedMps, frames: routeFrames });
    expect(grazeTrav.spans.some(s => s.sampleIndex === -1 && s.endM >= grazeLen - 1)).toBe(true);
    const grazeSpans = collectHazardSpans(grazeTrav, grazeTrav.samples.map(() => cleanVal(0)));
    expect(grazeSpans.some(s => s.hazard === 'hazard-data-missing' && s.endM >= grazeLen - 1)).toBe(true);
  });

  it('downgrades departure chips when final daylight interval rates night with positive w* (#562)', () => {
    const build = fixtureBuild();
    const cell = (value: number | null, status: 'valid' | 'hazard' = 'valid') => ({ value, status, support: 0, interpolated: false, surfaceId: 'gfs-native' });
    const model = { convectionResolving: false, climbScale: 1, capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 };
    const wStar = thermalVelocityForNetClimb(2.0);
    const baseColumn = {
      daylight: false, terrainM: 500, reliefM: 0, ridgeM: 500, thermalTopM: 2500, thermalVelocityMps: wStar,
      effectiveCloudLimitM: 2500, surfaceLclM: 2500, mixedLayerLclM: 2700, saturatedLayerM: 0, thermalTopRhPercent: 45,
      surfacePressureHpa: 950, wind10mMps: 2, gust10mMps: 4, blMeanWindMps: 3, crestWindMps: 4, lowWindMps: 3,
      nearWindMps: 2, clearWindMps: 4, clearHazardWindMps: 4, windProfileMissing: false, capeJkg: 50, lowCloudPercent: 10
    };

    const nightRating = finishStarRating(rateStarColumn(baseColumn, model), 0, 0);
    expect(nightRating).toMatchObject({ status: 'valid', stars: 0, factor: 'night' });
    const nightVal = routeSampleValues({ layers: {
      'usable-lift-msl': cell(2500), 'usable-lift-agl': cell(2000), 'thermal-velocity': cell(wStar),
      'star-rating': cell(nightRating.stars), 'star-rating-reason': cell(starReasonCode(nightRating)!)
    } } as never, build);

    const dayRating = finishStarRating(rateStarColumn({ ...baseColumn, daylight: true }, model), 0, 0);
    const dayVal = routeSampleValues({ layers: {
      'usable-lift-msl': cell(2500), 'usable-lift-agl': cell(2000), 'thermal-velocity': cell(wStar),
      'wind-gust-10m': cell(4), 'cape-jkg': cell(50), 'precip-rate': cell(0), 'storm-level': cell(0),
      'star-rating': cell(dayRating.stars), 'star-rating-reason': cell(starReasonCode(dayRating)!)
    } } as never, build);

    const nightGale = finishStarRating(rateStarColumn({ ...baseColumn, gust10mMps: 15 }, model), 0, 0);
    const nightHazardVal = routeSampleValues({ layers: {
      'usable-lift-msl': cell(2500), 'usable-lift-agl': cell(2000), 'thermal-velocity': cell(wStar),
      'star-rating': cell(null, 'hazard'), 'star-rating-reason': cell(starReasonCode(nightGale)!)
    } } as never, build);

    // Full post-sunset departure and trailing post-sunset segment (< 25% of route) both downgrade to 'nolift' (never 'good').
    expect(hourCondition([nightVal, nightVal], [500, 500])).toEqual({ condition: 'nolift', hazard: false });
    expect(hourCondition([dayVal, dayVal, dayVal, dayVal, nightVal], [500, 500, 500, 500, 500], [0, 25_000, 50_000, 75_000, 100_000]))
      .toEqual({ condition: 'nolift', hazard: false });

    // Guardrail: underlying hazards outrank night on departure chips.
    expect(hourCondition([nightVal, nightHazardVal], [500, 500])).toEqual({ condition: 'hazard', hazard: true });
    // Daylight control still rates 'good'.
    expect(hourCondition([dayVal, dayVal], [500, 500])).toEqual({ condition: 'good', hazard: false });
    // ownHour never rates a post-sunset departure 'good'.
    expect(ownHour({ condition: 'nolift', hazard: false }, { kind: 'nolift' }, false)).toEqual({ condition: 'nolift', hazard: false });
    expect(ownHour({ condition: 'nolift', hazard: false }, { kind: 'ceiling', m: 2500, cloudBase: false }, false)).toEqual({ condition: 'weak', hazard: false });
  });

  it('surfaces rain and sub-hazard wind/gust star-cap advisories on departure chips without conflating hazards (#697)', () => {
    const base = {
      covered: true, noLift: false, night: false, liftMslM: 2000, liftAglM: 1500, climbMps: 2.2, cloudBaseM: null, overdeveloped: false, lowCloud: false,
      thermalTopM: null, lclM: null, wStarMps: 2.8, windFromDeg: null, windMps: null, hazard: null as 'rain' | 'gusts' | null,
      advisories: [] as ('unstable' | 'storm-risk' | 'wet')[], weatherCap: null as 'rain' | 'gusts' | 'wind-low' | 'wind-aloft' | null,
      surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: 0
    };
    const rainAdvisory = { ...base, advisories: ['wet'] as ('wet')[], weatherCap: 'rain' as const, precipMmHr: 0.8 };
    const gustAdvisory = { ...base, weatherCap: 'gusts' as const };
    const gustHazard = { ...base, hazard: 'gusts' as const };

    expect(hourCondition([rainAdvisory, rainAdvisory], [500, 500])).toEqual({ condition: 'advisory', hazard: false });
    expect(hourCondition([gustAdvisory, gustAdvisory], [500, 500])).toEqual({ condition: 'advisory', hazard: false });
    // Partial coverage still surfaces an advisory departure rather than hiding it as 'none'.
    expect(hourCondition([gustAdvisory, null], [500, 500])).toEqual({ condition: 'advisory', hazard: false });
    // Direct hazard keeps 'hazard' with hazard: true.
    expect(hourCondition([gustAdvisory, gustHazard], [500, 500])).toEqual({ condition: 'hazard', hazard: true });
    // ownHour carries an advisory verdict onto the selected departure chip without marking hazard: true.
    expect(ownHour({ condition: 'good', hazard: false }, { kind: 'advisory', factor: 'rain' }, false)).toEqual({ condition: 'advisory', hazard: false });
    expect(ownHour({ condition: 'good', hazard: false }, { kind: 'advisory', factor: 'gusts' }, false)).toEqual({ condition: 'advisory', hazard: false });
    expect(ownHour({ condition: 'advisory', hazard: false }, { kind: 'hazard', factor: 'gusts' }, false)).toEqual({ condition: 'hazard', hazard: true });
  });

  it('withholds a good chip when wind allows progress but hazard checks are incomplete (#862)', () => {
    const incomplete = {
      covered: true, noLift: false, night: false, liftMslM: 2200, liftAglM: 1700, climbMps: 2.2, cloudBaseM: null,
      overdeveloped: false, lowCloud: false, thermalTopM: null, lclM: null, wStarMps: 2.8, windFromDeg: 90, windMps: 4,
      hazard: null, advisories: [], hazardChecksIncomplete: true,
      surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: 0
    };
    const samples = [
      { atM: 0, lat: 0, lon: 0, leg: 0, etaMs: 0, frame: 'f0' },
      { atM: 10_000, lat: 0, lon: 0.09, leg: 0, etaMs: 1000, frame: 'f0' }
    ];
    const line: GroundLine = { groundAt: [0, 10_000], ground: [500, 500], cumulative: [0, 10_000], turnpointGround: [500, 500] };
    const headwind = { along: -4, cross: 0, towardDeg: 270, speedMps: 4 };
    const scored = flightScore(line, { samples, values: [incomplete, incomplete], legs: [headwind], legSpeedMps: [20 / 3.6 - 4] }, 20 / 3.6);
    expect(scored.shown).toEqual({ kind: 'headwind', leg: 0, mps: -4 });
    expect(scored.chip).toEqual({ condition: 'none', hazard: false });
    expect(hourCondition([incomplete, incomplete], [500, 500])).toEqual({ condition: 'none', hazard: false });
    expect(ownHour({ condition: 'good', hazard: false }, { kind: 'headwind', leg: 0, mps: -4 }, false, true)).toEqual({ condition: 'none', hazard: false });
    expect(ownHour({ condition: 'good', hazard: false }, { kind: 'crosswind', leg: 0, mps: 4 }, false, true)).toEqual({ condition: 'none', hazard: false });
  });
});
