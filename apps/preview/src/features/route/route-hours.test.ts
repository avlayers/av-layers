import { describe, expect, it, vi } from 'vitest';
import { STATUS_NO_LIFT } from '@av/contracts';
import { thermalVelocityForNetClimb } from '@av/contracts/units';
import { decodeRoutePack, encodeRoutePack, routePackCells, routePackDays, routePackNativeCells, routePackSurface, ROUTE_PACK_NULL } from '@av/contracts/route-pack';
import { frameStepMs, routePackReads, routeSampleValues } from '@av/client';
import { finishStarRating, rateStarColumn, starReasonCode } from '@av/soaring';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import { previewQuery, previewUrl } from '../navigation/url-state';
import { RouteForecast, PER_FRAME } from './route-forecast';
import { departure, frameHalfStepMs, hourConditions, hourHazardSamples, hourLegSpeeds, hourSamples, ownHour, profileStart, startFrame, startHours } from './route-hours';
import { cumulativeM, planSamples, type RouteFrame } from './route-model';
import { arrivalLegs, clearedGround, crux, legSpeed, legWinds, retimed, verdict as routeVerdict, type GroundLine } from './route-reading';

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

  it('reads each start\'s points at their ETA', () => {
    // 36 km at 10 m/s: one hour from start to goal.
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.3238 }];
    const { samples, byStart } = hourSamples(points, ['f10', 'f11'], frames, 10);
    expect(byStart[0]).toHaveLength(3);
    expect(samples.map(sample => sample.frame)).toEqual(['f10', 'f11', 'f11', 'f11', 'f12', 'f12']);
    expect(byStart[1]).toEqual([3, 4, 5]);
    expect(hourSamples(points, ['f10', 'f10'], frames, 10).samples).toHaveLength(3);
    // Each start flies at its own ground speed: a 5 m/s headwind on the 11:00 start doubles its flight.
    const still = hourSamples(points, ['f10', 'f11'], frames, 10), wind = (windFromDeg: number) => ({ covered: true, windMps: 5, windFromDeg }) as never;
    expect(hourLegSpeeds(points, still, still.samples.map((_, i) => wind(still.byStart[0]!.includes(i) ? 270 : 90)), 10).map(legs => legs.map(speed => Math.round(speed!)))).toEqual([[15], [5]]);
    expect(hourSamples(points, ['f10', 'f11'], frames, 10, [[10], [5]]).samples.map(sample => sample.frame)).toEqual(['f10', 'f11', 'f11', 'f11', 'f12', 'f13']);
    const value = { covered: true, noLift: false, night: false, liftMslM: 2000, liftAglM: 1500, climbMps: 2, cloudBaseM: null, overdeveloped: false, lowCloud: false, thermalTopM: null, lclM: null, wStarMps: 2.5, windFromDeg: null, windMps: null, hazard: null, advisories: [], surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null };
    const values = samples.map((_, i) => i === 5 ? { ...value, hazard: 'storm' as const } : value);
    expect(hourConditions(byStart, values, [0, 0, null])).toEqual([{ condition: 'good', hazard: false }, { condition: 'hazard', hazard: true }]);
    // Any missing arrival keeps a favourable departure unknown.
    expect(hourConditions([[0, -1]], values, [0, null])).toEqual([{ condition: 'none', hazard: false }]);
    expect(hourConditions([[0, -1, -1]], values, [0, 0, null])).toEqual([{ condition: 'none', hazard: false }]);
    expect(hourConditions([[0, 1]], [{ ...value, hazard: 'hazard-data-missing' }, value], [0, 0])).toEqual([{ condition: 'none', hazard: false }]);
    // Unknown ground under a point leaves it unknown.
    expect(hourConditions([[0, 1, 2]], values, [NaN, NaN, null])).toEqual([{ condition: 'none', hazard: false }]);
  });

  it('rates a start by the share of route at a condition or worse, each point weighted by its stretch', () => {
    const good = { covered: true, noLift: false, night: false, liftMslM: 2000, liftAglM: 1500, climbMps: 2, cloudBaseM: null, overdeveloped: false, lowCloud: false, thermalTopM: null, lclM: null, wStarMps: 2.5, windFromDeg: null, windMps: null, hazard: null, advisories: [], surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null };
    const values = [{ ...good, noLift: true, liftMslM: null }, { ...good, liftMslM: 400 }, { ...good, climbMps: 0.5 }, good, good];
    // No lift, low, weak, good, good: no class alone reaches a quarter, but low or worse is two fifths.
    expect(hourConditions([[0, 1, 2, 3, 4]], values, [0, 0, 0, 0, 0])).toEqual([{ condition: 'low', hazard: false }]);
    // The same points, the bad ones on a short stretch at the start of a long route: good.
    expect(hourConditions([[0, 1, 2, 3, 4]], values, [0, 0, 0, 0, 0], [], [0, 1000, 2000, 3000, 100_000])).toEqual([{ condition: 'good', hazard: false }]);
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

  it('gives a start that stalls on a leg at least the low ceiling\'s warning, keeping a worse condition and the hazard mark', () => {
    // 36 km against a 9.5 m/s headwind at 10 m/s: no progress, so every point past the start is unknown.
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.3238 }];
    const { samples, byStart } = hourSamples(points, ['f10'], frames, 10, [[null]]);
    expect(byStart).toEqual([[0, -1, -1]]);
    expect(samples).toHaveLength(1);
    const value = { covered: true, noLift: false, night: false, liftMslM: 2000, liftAglM: 1500, climbMps: 2, cloudBaseM: null, overdeveloped: false, lowCloud: false, thermalTopM: null, lclM: null, wStarMps: 2.5, windFromDeg: null, windMps: null, hazard: null, advisories: [], surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null };
    expect(hourConditions(byStart, [value], [0, 0, null], [true])).toEqual([{ condition: 'low', hazard: false }]);
    // Stalling late, with most points known and good, is still no green start.
    expect(hourConditions([[0, 0, -1]], [value], [0, 0, null], [true])).toEqual([{ condition: 'low', hazard: false }]);
    expect(hourConditions([[0, 0, -1]], [{ ...value, hazard: 'storm' as const }], [0, 0, null], [true])).toEqual([{ condition: 'hazard', hazard: true }]);
    expect(hourConditions([[0, 0, -1]], [{ ...value, noLift: true, liftMslM: null }], [0, 0, null], [true])).toEqual([{ condition: 'nolift', hazard: false }]);
    // Stalling with unreached points keeps the yellow stall warning (no unreached hazard promotion).
    expect(hourConditions([[0, -1, -1]], [value], [0, 0, null], [true])).toEqual([{ condition: 'low', hazard: false }]);
    expect(hourConditions([[0, 0, 0, 0, -1]], [value], [0, 0, 0, 0, null], [true])).toEqual([{ condition: 'low', hazard: false }]);
    expect(hourConditions([[0, -1, -1]], [value], [0, 0, null], [false])).toEqual([{ condition: 'none', hazard: false }]);
  });

  it('keeps stalled departure chip parity without flipping yellow to red or leaking pre-stall hazards on 3-leg route', async () => {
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

    // Unselected departure chip preview via hourSamples() + hourConditions().
    const starts = ['f10'];
    const hStill = hourSamples(points, starts, routeFrames, speedMps);
    const hStillValues = hStill.samples.map(s => sampleValue(s.atM, s.frame));
    const hSpeeds = hourLegSpeeds(points, hStill, hStillValues, speedMps);
    expect(hSpeeds[0]![1]).toBeNull();
    const hRetimed = hourSamples(points, starts, routeFrames, speedMps, hSpeeds);
    const hValues = hRetimed.samples.map(s => sampleValue(s.atM, s.frame));
    const hGround = clearedGround(flatLine, hStill.along);
    const unselectedChip = hourConditions(hRetimed.byStart, hValues, hGround, hSpeeds.map(l => l.includes(null)), hStill.along)[0]!;

    // Selected departure chip via planSamples() -> retimed() -> verdict() -> ownHour().
    const plan = { startMs: 10 * HOUR, speedMps, minSpacingM: 5000, perFrame: PER_FRAME, frames: routeFrames };
    const still = planSamples(points, plan), stillValues = still.map(s => sampleValue(s.atM, s.frame));
    const stillLegs = legWinds(points, still, stillValues);
    const pass2 = planSamples(points, { ...plan, legSpeedMps: stillLegs.map(leg => legSpeed(leg, speedMps)) });
    const pass2Values = pass2.map(s => sampleValue(s.atM, s.frame));
    const final = await retimed(
      points, plan, arrivalLegs(stillLegs, legWinds(points, pass2, pass2Values), speedMps),
      pass2, pass2Values, async moved => moved.map(s => sampleValue(s.atM, s.frame)),
      { samples: still, values: stillValues }
    );
    const ground = clearedGround(flatLine, final.samples.map(s => s.atM));
    const shown = routeVerdict(final.samples, final.values, ground, final.legs, length, speedMps, crux(flatLine, final.samples, final.values));
    const selectedChip = ownHour(unselectedChip, shown, final.legSpeedMps.includes(null) || final.stallAtM != null);

    expect(shown).toEqual({ kind: 'headwind', leg: 1, mps: expect.closeTo(-6, 3) });
    expect(unselectedChip).toEqual({ condition: 'low', hazard: false });
    expect(selectedChip).toEqual(unselectedChip);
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
      const starts = ['f006', 'f007'];
      // Unselected hour chip preview via hourSamples().
      const hStill = hourSamples(route, starts, routeFrames, speedMps);
      const hStillValues = await forecast.read(build, hStill.samples, signal, 'background');
      const hSpeeds = hourLegSpeeds(route, hStill, hStillValues, speedMps);
      const hRetimed = hourSamples(route, starts, routeFrames, speedMps, hSpeeds);
      const hValues = await forecast.read(build, hRetimed.samples, signal, 'background');
      const hGround = clearedGround(flatLine, hStill.along);
      const previewChip = hourConditions(hRetimed.byStart, hValues, hGround, hSpeeds.map(l => l.includes(null)), hStill.along)[0]!;

      // Selected profile via planSamples() -> Pass 1 -> Pass 2 -> Pass 3 retimed() -> verdict -> ownHour.
      const still = planSamples(route, plan);
      const stillValues = await forecast.read(build, still, signal, 'foreground');
      const stillLegs = legWinds(route, still, stillValues);
      const pass2 = planSamples(route, { ...plan, legSpeedMps: stillLegs.map(leg => legSpeed(leg, speedMps)) });
      const pass2Values = await forecast.read(build, pass2, signal, 'foreground');
      const final = await retimed(
        route, plan, arrivalLegs(stillLegs, legWinds(route, pass2, pass2Values), speedMps),
        pass2, pass2Values, moved => forecast.read(build, moved, signal, 'foreground'),
        { samples: still, values: stillValues }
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

    // 4. Inverse case: f011 profile-only intervening non-turnpoint hazard missed by 5-point hourSamples() still promotes selected chip.
    const stillSamples = planSamples(route, plan);
    const f011ProfileOnly = stillSamples.find(s => s.frame === 'f011' && !cumulative.includes(s.atM) && Math.abs(s.atM - (cumulative[1]! + cumulative[2]!) / 2) > 5000)!;
    const f011Cell = routePackReads(build, [f011ProfileOnly]).reads[0]!.nativeCell!;
    const inverse = await runSelection({ gustCells: new Set([f011Cell]), gustFrame: 'f011' });
    expect(inverse.previewChip).toEqual({ condition: 'good', hazard: false });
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

  it('scheduled 3h tail preserves custom routeAt and keeps true gaps honest', () => {
    const cycle = '2026-07-10T06:00:00.000Z', cycleMs = Date.parse(cycle);
    const manifest = { model: 'gfs', cycle };
    const leadHours: number[] = [];
    for (let h = 1; h <= 24; h++) leadHours.push(h);
    for (let h = 27; h <= 72; h += 3) leadHours.push(h);
    const gfs: RouteFrame[] = leadHours.map(h => {
      const validMs = cycleMs + h * HOUR;
      const validTime = new Date(validMs).toISOString();
      const intervalStart = new Date(validMs - HOUR).toISOString();
      return { id: `f${String(h).padStart(3, '0')}`, validMs, stepMs: frameStepMs(manifest, { validTime, intervalStart, intervalEnd: validTime }) };
    });
    const atLead = (hours: number) => cycleMs + hours * HOUR;
    const msOf = (list: readonly RouteFrame[], id: string | null) => list.find(f => f.id === id)?.validMs ?? null;

    // Scheduled 3h tail: +24:30 (06:30Z), +25:30 (07:30Z), +25:45 (07:45Z), +27:00 (09:00Z).
    expect(startFrame(gfs, atLead(24.5))).toBe('f024');
    expect(departure(gfs, atLead(24.5))).toEqual({ covered: true, frame: 'f024', ms: atLead(24.5) });
    expect(startFrame(gfs, atLead(25.5))).toBe('f024');
    expect(departure(gfs, atLead(25.5))).toEqual({ covered: true, frame: 'f024', ms: atLead(25.5) });
    expect(startFrame(gfs, atLead(25.75))).toBe('f027');
    expect(departure(gfs, atLead(25.75))).toEqual({ covered: true, frame: 'f027', ms: atLead(25.75) });
    expect(startFrame(gfs, atLead(27))).toBe('f027');
    expect(departure(gfs, atLead(27))).toEqual({ covered: true, frame: 'f027', ms: atLead(27) });

    // Off-chip selection indicator (Option A): on-frame selects chip, custom minute yields null.
    const onFrame = departure(gfs, atLead(27))!;
    const offFrame = departure(gfs, atLead(25.5))!;
    expect(onFrame.covered && msOf(gfs, onFrame.frame) === onFrame.ms ? onFrame.frame : null).toBe('f027');
    expect(offFrame.covered && msOf(gfs, offFrame.frame) === offFrame.ms ? offFrame.frame : null).toBeNull();

    // Missing f027 (09:00Z) outage gap: stays at 09:00Z (not 06:00Z), anchors day hours, leaves start samples unforecast.
    const noF027 = gfs.filter(f => f.id !== 'f027');
    expect(startFrame(noF027, atLead(27))).toBeNull();
    const gapDep = departure(noF027, atLead(27))!;
    expect(gapDep).toEqual({ covered: true, frame: 'f024', ms: atLead(27) });
    expect(gapDep.covered ? startHours(noF027, gapDep.frame, 'UTC', () => true).day : null).toBe('2026-07-11');
    const route = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.9 }];
    const gapSamples = planSamples(route, { startMs: gapDep.covered ? gapDep.ms : 0, speedMps: 20 / 3.6, minSpacingM: 10_000, perFrame: PER_FRAME, frames: noF027 });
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
    const tailOnly = gfs.filter(f => f.validMs >= atLead(27));
    expect(frameHalfStepMs(tailOnly[0]!)).toBe(90 * 60_000);
    expect(departure(tailOnly, atLead(27) - 90 * 60_000)).toEqual({ covered: true, frame: 'f027', ms: atLead(27) - 90 * 60_000 });
    expect(departure(gfs, last.validMs + 90 * 60_000)).toEqual({ covered: true, frame: 'f072', ms: last.validMs + 90 * 60_000 });
    expect(departure(gfs, last.validMs + 91 * 60_000)).toEqual({
      covered: false, askedMs: last.validMs + 91 * 60_000, suggested: { frame: 'f051', ms: last.validMs + 91 * 60_000 - 24 * HOUR }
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

    // URL reload round-trip preserves custom 3h-tail, confirmed, and outage-gap routeAt timestamps.
    for (const [list, ms] of [[gfs, atLead(25.5)], [gfs, atLead(25.75)], [noF027, atLead(27)], [jul13, Date.parse('2026-07-13T10:30:00Z')]] as const) {
      const iso = new Date(ms).toISOString();
      const url = previewUrl('/', { model: 'gfs', reference: 'agl', lat: 46, lon: 7, zoom: 8, route: '??????', routeAt: iso });
      const parsed = previewQuery(url.slice(1), false);
      expect(parsed.routeAt).toBe(iso);
      const resolved = departure(list, Date.parse(parsed.routeAt!));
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
    expect(hourConditions([[0, 1]], [stormRisk, stormRisk], [500, 500])).toEqual([{ condition: 'unstable', hazard: false }]);
    // Partial coverage still surfaces an unstable start rather than hiding it as 'none'.
    expect(hourConditions([[0, -1]], [stormRisk], [500, 500])).toEqual([{ condition: 'unstable', hazard: false }]);
    // A precipitation-supported storm hazard stays 'hazard' with hazard: true.
    expect(hourConditions([[0, 1]], [stormRisk, wetStorm], [500, 500])).toEqual([{ condition: 'hazard', hazard: true }]);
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
    const starts = ['f006', 'f008', 'f010'];
    const hStill = hourSamples(route, starts, routeFrames, speedMps);
    expect(hStill.along).toEqual([0, length / 2, length]);
    const hStillValues = await forecast.read(build, hStill.samples, signal, 'background');
    const hSpeeds = hourLegSpeeds(route, hStill, hStillValues, speedMps);
    const hRetimed = hourSamples(route, starts, routeFrames, speedMps, hSpeeds);
    const hValues = await forecast.read(build, hRetimed.samples, signal, 'background');
    const hGround = clearedGround(flatLine, hStill.along);

    // Sparse 3-point check alone misses the km 8.5-11.5 storm at f008.
    const sparseOnly = hourConditions(hRetimed.byStart, hValues, hGround, hSpeeds.map(l => l.includes(null)), hStill.along);
    expect(sparseOnly[1]!.hazard).toBe(false);

    // Dense intermediate scan reads from already-loaded packs (zero extra network requests) and flags hazard: true before selection.
    const dense = hourHazardSamples(route, starts, routeFrames, speedMps, hSpeeds, minSpacingM);
    const denseValues = forecast.readLoaded(build, dense.samples);
    const withDense = hourConditions(hRetimed.byStart, hValues, hGround, hSpeeds.map(l => l.includes(null)), hStill.along, { byStart: dense.byStart, values: denseValues });
    expect(routePack).toHaveBeenCalledTimes(packsLoadedForProfile);
    expect(withDense[0]).toEqual({ condition: 'good', hazard: false });
    expect(withDense[1]!.hazard).toBe(true);
    expect(withDense[2]).toEqual({ condition: 'good', hazard: false });

    // 3. Selecting f008 agrees via ownHour.
    const f008Plan = { startMs: Date.parse(wrfFrames.find(f => f.id === 'f008')!.validTime), speedMps, minSpacingM, perFrame: PER_FRAME, frames: routeFrames };
    const f008Samples = planSamples(route, f008Plan);
    const f008Values = await forecast.read(build, f008Samples, signal, 'foreground');
    const f008Shown = routeVerdict(f008Samples, f008Values, clearedGround(flatLine, f008Samples.map(s => s.atM)), legWinds(route, f008Samples, f008Values), length, speedMps, crux(flatLine, f008Samples, f008Values));
    expect(f008Shown).toEqual({ kind: 'hazard', factor: 'storm' });
    expect(ownHour(withDense[1]!, f008Shown, false)).toEqual({ condition: 'hazard', hazard: true });
  });

  it('bounds dense hazard scan points on long routes and ignores post-stall unreached hazards (#558)', () => {
    const DEG = 111_194.92664455873;
    // 500 km route stays bounded at <= 64 points per start.
    const longRoute = [{ lat: 0, lon: 0 }, { lat: 0, lon: 500_000 / DEG }];
    const bounded = hourHazardSamples(longRoute, ['f10', 'f11'], frames, 10, undefined, 2000);
    expect(bounded.along.length).toBeLessThanOrEqual(64);

    // 2-leg route where leg 1 stalls: dense scan skips post-stall samples (-1) so unreached hazards never leak.
    const twoLeg = [{ lat: 0, lon: 0 }, { lat: 0, lon: 30_000 / DEG }, { lat: 0, lon: 60_000 / DEG }];
    const stalledDense = hourHazardSamples(twoLeg, ['f10'], frames, 10, [[10, null]], 2000);
    const cumulative = cumulativeM(twoLeg);
    stalledDense.along.forEach((atM, k) => {
      const idx = stalledDense.byStart[0]![k]!;
      if (atM > cumulative[1]!) expect(idx).toBe(-1);
      else expect(idx).toBeGreaterThanOrEqual(0);
    });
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
      'star-rating': cell(dayRating.stars), 'star-rating-reason': cell(starReasonCode(dayRating)!)
    } } as never, build);

    const nightGale = finishStarRating(rateStarColumn({ ...baseColumn, gust10mMps: 15 }, model), 0, 0);
    const nightHazardVal = routeSampleValues({ layers: {
      'usable-lift-msl': cell(2500), 'usable-lift-agl': cell(2000), 'thermal-velocity': cell(wStar),
      'star-rating': cell(null, 'hazard'), 'star-rating-reason': cell(starReasonCode(nightGale)!)
    } } as never, build);

    // Full post-sunset departure and trailing post-sunset segment (< 25% of route) both downgrade to 'nolift' (never 'good').
    expect(hourConditions([[0, 0]], [nightVal], [500, 500])).toEqual([{ condition: 'nolift', hazard: false }]);
    expect(hourConditions([[1, 1, 1, 1, 0]], [nightVal, dayVal], [500, 500, 500, 500, 500], [], [0, 25_000, 50_000, 75_000, 100_000]))
      .toEqual([{ condition: 'nolift', hazard: false }]);

    // Guardrail: underlying hazards outrank night on departure chips.
    expect(hourConditions([[0, 2]], [nightVal, dayVal, nightHazardVal], [500, 500])).toEqual([{ condition: 'hazard', hazard: true }]);
    // Daylight control still rates 'good'.
    expect(hourConditions([[1, 1]], [nightVal, dayVal], [500, 500])).toEqual([{ condition: 'good', hazard: false }]);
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

    expect(hourConditions([[0, 1]], [rainAdvisory, rainAdvisory], [500, 500])).toEqual([{ condition: 'advisory', hazard: false }]);
    expect(hourConditions([[0, 1]], [gustAdvisory, gustAdvisory], [500, 500])).toEqual([{ condition: 'advisory', hazard: false }]);
    // Partial coverage still surfaces an advisory departure rather than hiding it as 'none'.
    expect(hourConditions([[0, -1]], [gustAdvisory], [500, 500])).toEqual([{ condition: 'advisory', hazard: false }]);
    // Direct hazard keeps 'hazard' with hazard: true.
    expect(hourConditions([[0, 1]], [gustAdvisory, gustHazard], [500, 500])).toEqual([{ condition: 'hazard', hazard: true }]);
    // ownHour carries an advisory verdict onto the selected departure chip without marking hazard: true.
    expect(ownHour({ condition: 'good', hazard: false }, { kind: 'advisory', factor: 'rain' }, false)).toEqual({ condition: 'advisory', hazard: false });
    expect(ownHour({ condition: 'good', hazard: false }, { kind: 'advisory', factor: 'gusts' }, false)).toEqual({ condition: 'advisory', hazard: false });
    expect(ownHour({ condition: 'advisory', hazard: false }, { kind: 'hazard', factor: 'gusts' }, false)).toEqual({ condition: 'hazard', hazard: true });
  });
});
