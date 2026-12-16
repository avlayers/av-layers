import { formatAltitude, routePackReads, routeSampleValues, usableCeilingM, type RouteSampleValues } from '@av/client';
import { STATUS_NO_LIFT, SUPPORT_CUMULUS } from '@av/contracts';
import { decodeRoutePack, encodeRoutePack, routePackCells, routePackDays, routePackNativeCells, routePackSurface, ROUTE_PACK_NULL } from '@av/contracts/route-pack';
import { CLIMB_BANDS, climbBandForNet, shownClearanceM, thermalVelocityForNetClimb } from '@av/contracts/units';
import { starReasonCode } from '@av/soaring';
import { describe, expect, it } from 'vitest';
import { fixtureBuild } from '../../../../../tests/forecast-fixture';
import { METRES_PER_DEGREE } from '../map/mercator';
import { PER_FRAME, RouteForecast } from './route-forecast';
import { clearedGround, CONDITION_COLOUR, condition, conditionRuns, crux, groundOver, groundSpeedMps, hazardRuns, integrateRoute, legSpeed, legWinds, roughArrival, segmentColour, unforecastM, verdict as routeVerdict, type GroundLine, type LegWind } from './route-reading';
import { applyHazardSpans, type RouteHazardSpan } from './route-hazards';
import { cumulativeM, flightMs, planSamples, type RouteFrame, type RouteSample } from './route-model';

const value = (over: Partial<RouteSampleValues> = {}): RouteSampleValues => ({
  covered: true, noLift: false, night: false, liftMslM: 2000, liftAglM: 1500, climbMps: 2, cloudBaseM: null, overdeveloped: false, lowCloud: false, thermalTopM: null, lclM: null, wStarMps: 2.5, windFromDeg: null, windMps: null, hazard: null, advisories: [], surfaceTempC: null, dewPointC: null, cloudCoverPercent: null, lowCloudPercent: null, precipMmHr: null, ...over
});
const legSpeeds = (points: Parameters<typeof legWinds>[0], samples: RouteSample[], values: RouteSampleValues[], speedMps: number) =>
  legWinds(points, samples, values).map(leg => legSpeed(leg, speedMps));
const sample = (atM: number, leg = 0): RouteSample => ({ atM, lat: 0, lon: atM / 111_000, leg, etaMs: 0, frame: 'f' });
/** The verdict over `line`, or over one ground height per sample. */
const verdict = (samples: readonly RouteSample[], values: readonly (RouteSampleValues | null)[], groundM: readonly (number | null)[], legs: readonly LegWind[], lengthM: number, speedMps: number, line?: GroundLine) =>
  routeVerdict(samples, values, groundM, legs, lengthM, speedMps, crux(line ?? { groundAt: samples.map(item => item.atM), ground: groundM.map(m => m ?? NaN), cumulative: [0, lengthM + 1], turnpointGround: [] }, samples, values));

describe('route reading', () => {
  it('holds the ceiling under cloud base', () => {
    expect(usableCeilingM(value({ cloudBaseM: 1800 }))).toBe(1800);
    expect(usableCeilingM(value())).toBe(2000);
    expect(usableCeilingM(null)).toBeNull();
  });

  it('classifies a sample, worst first', () => {
    expect(condition(value({ hazard: 'storm' }), 500)).toBe('hazard');
    expect(condition(value({ hazard: 'hazard-data-missing' }), 500)).toBe('none');
    expect(condition(value({ covered: false }), 500)).toBe('none');
    expect(condition(value({ noLift: true, liftMslM: null }), 500)).toBe('nolift');
    expect(condition(value(), 1700)).toBe('low');
    expect(condition(value({ climbMps: 0.5 }), 500)).toBe('weak');
    expect(condition(value({ climbMps: 0.8 }), 500)).toBe('good');
    // Unknown ground leaves the clearance unknown; the goal clears none.
    expect(condition(value(), Number.NaN)).toBe('none');
    expect(condition(value({ hazard: 'storm' }), Number.NaN)).toBe('hazard');
    expect(condition(value({ noLift: true, liftMslM: null }), Number.NaN)).toBe('nolift');
    expect(condition(value(), null)).toBe('good');
  });

  it('names the worst thing on the route', () => {
    const calm = [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }];
    const two = [sample(0), sample(10_000)], three = [sample(0), sample(5000), sample(10_000)];
    expect(verdict(two, [value(), value({ hazard: 'gusts' })], [500, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'hazard', factor: 'gusts' });
    // A hazard whose reason is unreadable is still a hazard, of unknown cause.
    expect(verdict(two, [value(), value({ hazard: 'unknown' })], [500, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'hazard', factor: 'unknown' });
    expect(verdict(two, [value(), value()], [500, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'ceiling', m: 2000, cloudBase: false });
    expect(verdict(two, [value(), value()], [500, 500], [calm[0]!, { along: -6, cross: 0, towardDeg: 270, speedMps: 6 }], 10_000, 20 / 3.6)).toEqual({ kind: 'headwind', leg: 1, mps: -6 });
    expect(verdict(two, [value({ cloudBaseM: 1600 }), value()], [500, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'ceiling', m: 1600, cloudBase: true });
    // The goal sample also owns the approach span.
    expect(verdict(two, [value(), value({ cloudBaseM: 1600 })], [500, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'ceiling', m: 1600, cloudBase: true });
    expect(verdict(three, [value({ climbMps: 0.4 }), value({ climbMps: 0.4 }), value()], [0, 0, 0], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'weak' });
    expect(verdict(two, [null, null], [0, 0], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'none' });
    expect(verdict(two, [value({ noLift: true, liftMslM: null }), value()], [0, 0], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'nolift' });
    expect(verdict(two, [value(), value()], [1700, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'low', clearanceM: 300 });
    // The same headwind is named at 20 km/h cruise and not at 40, where it costs less than half.
    const slow = [calm[0]!, { along: -4, cross: 0, towardDeg: 270, speedMps: 4 }];
    expect(verdict(two, [value(), value()], [500, 500], slow, 10_000, 20 / 3.6).kind).toBe('headwind');
    expect(verdict(two, [value(), value()], [500, 500], slow, 10_000, 40 / 3.6).kind).toBe('ceiling');
  });

  it('reads a spreading-out sky as weak lift, and a short low pass as low', () => {
    expect(condition(value({ overdeveloped: true }), 0)).toBe('weak');
    const many = Array.from({ length: 41 }, (_, i) => sample(i * 1000));
    const values = many.map(() => value());
    expect(verdict(many, values, many.map((_, i) => i === 20 ? 1800 : 0), [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }], 40_000, 20 / 3.6).kind).toBe('low');
  });

  it('ignores a stretch too short to matter', () => {
    const many = Array.from({ length: 41 }, (_, i) => sample(i * 1000));
    const values = many.map((_, i) => i === 20 ? value({ noLift: true, liftMslM: null }) : value());
    expect(verdict(many, values, many.map(() => 0), [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }], 40_000, 20 / 3.6).kind).toBe('ceiling');
  });

  it('averages each leg\'s wind along its course', () => {
    // A west wind over an eastbound leg is a tailwind.
    const legs = legWinds([{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }], [sample(0), sample(50_000)], [value({ windFromDeg: 270, windMps: 5 }), value({ windFromDeg: 270, windMps: 5 })]);
    expect(legs[0]!.along).toBeCloseTo(5);
    expect(legs[0]!.cross).toBeCloseTo(0);
    expect(legs[0]!.towardDeg).toBeCloseTo(90);
    // A south wind across an eastbound leg blows from its right.
    const across = legWinds([{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }], [sample(0), sample(50_000)], [value({ windFromDeg: 180, windMps: 5 }), value({ windFromDeg: 180, windMps: 5 })]);
    expect(across[0]!.along).toBeCloseTo(0);
    expect(across[0]!.parts!.map(([, cross]) => cross)).toEqual([expect.closeTo(-5), expect.closeTo(-5)]);
    // The cross part is root-mean-square: from the left on one half and the right on the other, it does not cancel.
    const north = value({ windFromDeg: 0, windMps: 5 }), south = value({ windFromDeg: 180, windMps: 5 });
    const flipped = legWinds([{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }], [sample(0), sample(111_195)], [north, south])[0]!;
    expect(flipped.parts!.map(([, cross]) => Math.sign(cross))).toEqual([1, -1]);
    expect(flipped.cross).toBeCloseTo(5);
    expect(flipped.speedMps).toBeCloseTo(0);
    // Root-mean-square, not the mean size: 3 and 6 across read 4.74, not 4.5.
    expect(legWinds([{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }], [sample(0), sample(111_195)], [3, 6].map(windMps => value({ windFromDeg: 0, windMps })))[0]!.cross).toBeCloseTo(Math.sqrt(22.5), 3);
  });

  it('gives a leg no sample lands on the wind of the samples whose spans cross it', () => {
    // Three legs along the equator, samples only at the ends: the middle leg takes both halves' headwind.
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.03 }, { lat: 0, lon: 0.05 }, { lat: 0, lon: 0.16 }], along = cumulativeM(points);
    const ends = [sample(0, 0), { ...sample(along[3]!, 2), lon: 0.16 }], east = [value({ windFromDeg: 90, windMps: 2 }), value({ windFromDeg: 90, windMps: 2 })];
    const legs = legWinds(points, ends, east);
    expect(legs.map(leg => leg.along)).toEqual([expect.closeTo(-2, 6), expect.closeTo(-2, 6), expect.closeTo(-2, 6)]);
    expect(legSpeeds(points, ends, east, 20 / 3.6).every(speed => Math.abs(speed! - (20 / 3.6 - 2)) < 1e-6)).toBe(true);
  });

  it('names a low ceiling without a figure when only a stretch\'s own ceiling comes close, not the drawn crux', () => {
    // The audit's case: the 8 km sample's 1,800 m ceiling over its 4-12 km stretch meets 1,740 m ground at 4 km, where the drawn line stands 810 m up.
    const samples = [sample(0), sample(8000), sample(16_000)], values = [3300, 1800, 2500].map(liftMslM => value({ liftMslM }));
    const line: GroundLine = { groundAt: [0, 4000, 8000, 12_000, 16_000], ground: [1000, 1740, 1100, 1000, 1000], cumulative: [0, 16_000], turnpointGround: [1000, 1000] };
    const ground = clearedGround(line, samples.map(item => item.atM));
    expect(verdict(samples, values, ground, [], 16_000, 10, line)).toEqual({ kind: 'low', clearanceM: null });
    // A crux under 500 m keeps its figure.
    const lower = [3300, 1800, 1000].map(liftMslM => value({ liftMslM }));
    expect(verdict(samples, lower, clearedGround(line, samples.map(item => item.atM)), [], 16_000, 10, line)).toEqual({ kind: 'low', clearanceM: expect.closeTo(400, 6) });
  });

  it('flies a straight leg in the same time when a turnpoint splits it', () => {
    // A meridian, so the split keeps the course exactly.
    const whole = [{ lat: 0, lon: 0 }, { lat: 1, lon: 0 }], split = [{ lat: 0, lon: 0 }, { lat: 0.37, lon: 0 }, { lat: 1, lon: 0 }], speedMps = 20 / 3.6;
    const plan = { startMs: 0, speedMps, minSpacingM: 30_000, perFrame: 32, frames: [{ id: 'f', validMs: 0 }] };
    const sharedSamples = planSamples(whole, plan).map(item => ({ ...item, frame: 'f' }));
    const time = (points: typeof whole, samples = planSamples(points, plan).map(item => ({ ...item, frame: 'f' }))) => {
      const along = cumulativeM(points);
      // A northerly that strengthens northward, so each stretch's weight on each leg counts.
      return flightMs(along, along.at(-1)!, speedMps, legSpeeds(points, samples, samples.map(item => value({ windFromDeg: 0, windMps: 1 + 3 * item.lat })), speedMps));
    };
    // Exact split-invariance on the same sample set; with the added interior turnpoint sample, the time stays within 0.2%.
    expect(time(split, sharedSamples)).toBeCloseTo(time(whole, sharedSamples), 0);
    expect(Math.abs(time(split) - time(whole)) / time(whole)).toBeLessThan(0.002);
  });

  it('flies a leg whose crosswind changes sides at each stretch\'s own ground speed', () => {
    // 20 km/h from the left on the first half and from the right on the second, at 25 km/h: 15 km/h on both halves,
    // where a mean cross part (0) would read the full 25 km/h.
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.2 }], length = cumulativeM(points)[1]!, four = [0, 1, 2, 3].map(i => sample(length * i / 3));
    const north = value({ windFromDeg: 0, windMps: 20 / 3.6 }), south = value({ windFromDeg: 180, windMps: 20 / 3.6 });
    expect(legSpeeds(points, four, [north, north, south, south], 25 / 3.6)[0]! * 3.6).toBeCloseTo(15, 5);
    // A tailwind half and a headwind half: the leg's time, not its mean wind, sets the speed (2·12·28 / 40 = 16.8 km/h).
    const west = value({ windFromDeg: 270, windMps: 8 / 3.6 }), east = value({ windFromDeg: 90, windMps: 8 / 3.6 });
    expect(legSpeeds(points, four, [west, west, east, east], 20 / 3.6)[0]! * 3.6).toBeCloseTo(16.8, 1);
    // Each sample stands for its stretch: at 0 and halfway, the first stands for a quarter of the leg, the second for
    // three quarters. 20 km/h across then calm, at 25 km/h: 1 / (¼ / 15 + ¾ / 25) = 21.4 km/h.
    const halfway = [sample(0), sample(length / 2)];
    expect(legSpeeds(points, halfway, [north, value({ windFromDeg: 0, windMps: 0 })], 25 / 3.6)[0]! * 3.6).toBeCloseTo(21.43, 2);
    // 20 km/h across on a quarter, then 18 on three quarters, at 21 km/h: the 18 loses more time (0.034 h a km of
    // leg against 0.027), so it is named, not the slower 20 nor the leg's mean (18.5 km/h).
    const across = legWinds(points, halfway, [north, value({ windFromDeg: 0, windMps: 18 / 3.6 })]);
    expect(verdict(halfway, [value(), value()], [500, 500], across, length, 21 / 3.6)).toEqual({ kind: 'crosswind', leg: 0, mps: expect.closeTo(18 / 3.6) });
    // A valley flow, 22 km/h against on one half and with on the other at 20 km/h, stalls on the first half: named
    // −22, not by the mean along part (about 0). 4 with, then 18 against, names −18, not −7.
    const flow = (...kmh: number[]) => legWinds(points, four, kmh.map(kmh => value({ windFromDeg: kmh > 0 ? 90 : 270, windMps: Math.abs(kmh) / 3.6 })));
    expect(verdict(four, four.map(() => value()), [500, 500, 500, 500], flow(22, 22, -22, -22), length, 20 / 3.6)).toEqual({ kind: 'headwind', leg: 0, mps: expect.closeTo(-22 / 3.6) });
    expect(verdict(four, four.map(() => value()), [500, 500, 500, 500], flow(-4, -4, 18, 18), length, 20 / 3.6)).toEqual({ kind: 'headwind', leg: 0, mps: expect.closeTo(-18 / 3.6) });
    // One stretch with no progress stops the leg.
    expect(legSpeeds(points, four, [north, north, south, value({ windFromDeg: 180, windMps: 25 / 3.6 })], 25 / 3.6)[0]).toBeNull();
    // Its crosswind verdict names the total wind at the samples, not the mean vector (which cancels to nothing).
    const legs = legWinds(points, four, [north, north, south, south]);
    expect(verdict(four, four.map(() => value()), [500, 500, 500, 500], legs, length, 22 / 3.6)).toEqual({ kind: 'crosswind', leg: 0, mps: expect.closeTo(20 / 3.6) });
  });

  it('flies each leg by the wind triangle, and makes no progress at 1 m/s or under', () => {
    // Head and tail winds as before.
    expect(groundSpeedMps(10, 3)).toBe(13);
    expect(groundSpeedMps(10, null)).toBe(10);
    expect(groundSpeedMps(10, -8.5)).toBe(1.5);
    expect(groundSpeedMps(10, -9)).toBeNull();
    expect(groundSpeedMps(10, -20)).toBeNull();
    expect(groundSpeedMps(10, 3, 0)).toBe(13);
    // A crosswind equal to the airspeed, either side, leaves nothing to fly the course with.
    expect(groundSpeedMps(25 / 3.6, 0, 25 / 3.6)).toBeNull();
    expect(groundSpeedMps(25 / 3.6, 0, -25 / 3.6)).toBeNull();
    expect(groundSpeedMps(10, 5, 12)).toBeNull();
    // 18 km/h across at 25 km/h: √(25² − 18²) = 17.3 km/h.
    expect(groundSpeedMps(25 / 3.6, 0, 18 / 3.6)! * 3.6).toBeCloseTo(17.35, 2);
    expect(groundSpeedMps(25 / 3.6, 0, -18 / 3.6)! * 3.6).toBeCloseTo(17.35, 2);
    // Crabbing and a headwind together.
    expect(groundSpeedMps(10, -3, 6)).toBeCloseTo(5);
    // The planner's leg speeds take the crosswind: 5 m/s across a 10 m/s eastbound leg.
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 1 }], two = [sample(0), sample(50_000)];
    expect(legSpeeds(points, two, two.map(() => value({ windFromDeg: 0, windMps: 6 })), 10)[0]).toBeCloseTo(8);
    expect(legSpeeds(points, two, two.map(() => value({ windFromDeg: 0, windMps: 10 })), 10)[0]).toBeNull();
    // A crosswind equal to the airspeed makes no progress even with a tailwind.
    expect(groundSpeedMps(10, 3, 10)).toBeNull();
  });

  it('names the slowest leg, as a headwind or a crosswind', () => {
    const two = [sample(0), sample(10_000)], calm = { along: 0, cross: 0, towardDeg: 0, speedMps: 0 }, speed = 25 / 3.6;
    const leg = (along: number, cross: number) => ({ along, cross, towardDeg: 0, speedMps: Math.hypot(along, cross) });
    // A crosswind as strong as the airspeed stalls the leg: named with the wind speed, not as a headwind.
    expect(verdict(two, [value(), value()], [500, 500], [calm, leg(0, speed)], 10_000, speed)).toEqual({ kind: 'crosswind', leg: 1, mps: speed });
    // 18 km/h across at 25 km/h costs 7.7 km/h, under the 12.5 km/h a leg must lose to be named.
    expect(verdict(two, [value(), value()], [500, 500], [calm, leg(0, 18 / 3.6)], 10_000, speed).kind).toBe('ceiling');
    // 23 km/h across costs 15.2 km/h: named.
    expect(verdict(two, [value(), value()], [500, 500], [calm, leg(0, 23 / 3.6)], 10_000, speed)).toEqual({ kind: 'crosswind', leg: 1, mps: 23 / 3.6 });
    // The slowest leg is named, not the one with the strongest headwind.
    expect(verdict(two, [value(), value()], [500, 500], [leg(-3.6, 0), leg(0, 6.6)], 10_000, speed)).toEqual({ kind: 'crosswind', leg: 1, mps: 6.6 });
    // A headwind stall still reads as a headwind, ahead of a slower crosswind leg after it.
    expect(verdict(two, [value(), value()], [500, 500], [leg(-7, 0), leg(0, speed)], 10_000, speed)).toEqual({ kind: 'headwind', leg: 0, mps: -7 });
    // A headwind costing more than crabbing does reads as a headwind.
    expect(verdict(two, [value(), value()], [500, 500], [calm, leg(-4, 3)], 10_000, speed)).toEqual({ kind: 'headwind', leg: 1, mps: -4 });
    // A crosswind with some headwind still names the wind speed, not the cross part.
    expect(verdict(two, [value(), value()], [500, 500], [calm, leg(-1, 6.5)], 10_000, speed)).toEqual({ kind: 'crosswind', leg: 1, mps: Math.hypot(1, 6.5) });
    // At 30 km/h, 90% of the leg against 15 km/h and 10% across 28 km/h: the headwind costs the time, so it is named,
    // not the slower crosswind stretch. A short stall still wins.
    const mixed = (...parts: [number, number, number][]) => ({ ...leg(0, 0), parts: parts.map(([a, c, m]) => [a / 3.6, c / 3.6, m] as const) });
    expect(verdict(two, [value(), value()], [500, 500], [calm, mixed([-15, 0, 9000], [0, 28, 1000])], 10_000, 30 / 3.6)).toEqual({ kind: 'headwind', leg: 1, mps: -15 / 3.6 });
    expect(verdict(two, [value(), value()], [500, 500], [calm, mixed([-15, 0, 9900], [0, 30, 100])], 10_000, 30 / 3.6)).toEqual({ kind: 'crosswind', leg: 1, mps: 30 / 3.6 });
    // The time lost, not the time taken: 8 km against 10 km/h takes longer than 2 km against 24, but loses less.
    expect(verdict(two, [value(), value()], [500, 500], [calm, mixed([-10, 0, 8000], [-24, 0, 2000])], 10_000, 30 / 3.6)).toEqual({ kind: 'headwind', leg: 1, mps: -24 / 3.6 });
    // A leg without wind data is never the slow one.
    const none = { along: null, cross: null, towardDeg: null, speedMps: null };
    expect(verdict(two, [value(), value()], [500, 500], [leg(-7, 0), none], 10_000, speed)).toEqual({ kind: 'headwind', leg: 0, mps: -7 });
    expect(verdict(two, [value(), value()], [500, 500], [none, leg(0, 3)], 10_000, speed).kind).toBe('ceiling');
    // At 12 km/h a leg must lose 8 km/h, not half the speed: 11 km/h across costs about 7.
    expect(verdict(two, [value(), value()], [500, 500], [calm, leg(0, 11 / 3.6)], 10_000, 12 / 3.6).kind).toBe('ceiling');
    expect(verdict(two, [value(), value()], [500, 500], [calm, leg(0, 11.5 / 3.6)], 10_000, 12 / 3.6).kind).toBe('crosswind');
    // A crosswind beyond the airspeed with a headwind as strong: crabbing costs at most the airspeed, so a headwind.
    expect(verdict(two, [value(), value()], [500, 500], [calm, leg(-30 / 3.6, 30 / 3.6)], 10_000, speed)).toEqual({ kind: 'headwind', leg: 1, mps: -30 / 3.6 });
  });

  it('shows the legs\' times from the same winds the verdict reads', async () => {
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }, { lat: 0, lon: 0.2 }], cumulative = cumulativeM(points);
    const plan = { startMs: 0, speedMps: 10, minSpacingM: 2000, perFrame: 20, frames: Array.from({ length: 9 }, (_, h) => ({ id: `h${h}`, validMs: h * 3_600_000 })) };
    const still = planSamples(points, plan);
    // Leg 0 has 5 m/s headwind (gs 5 m/s), leg 1 calm (gs 10 m/s): endpoint ETA matches flightMs(legSpeedMps).
    const twoSpeedAt = (s: RouteSample) => value({ windFromDeg: 90, windMps: s.atM <= cumulative[1]! ? 5 : 0 });
    const twoSpeed = await integrateRoute(points, plan, { samples: still, values: still.map(twoSpeedAt) }, async moved => moved.map(twoSpeedAt));
    expect(twoSpeed.legSpeedMps[0]).toBeCloseTo(5, 6);
    expect(twoSpeed.samples.at(-1)!.etaMs).toBeCloseTo(flightMs(cumulative, cumulative[2]!, 10, twoSpeed.legSpeedMps), 3);
    // Leg 1 turns north into a 10 m/s west crosswind (tailwind on eastbound leg 0): whole-leg stall at TP1.
    const turned = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }, { lat: 0.1, lon: 0.1 }], turnedCum = cumulativeM(turned);
    const turnedStill = planSamples(turned, plan);
    const crossAt = (i: number) => value({ windFromDeg: 270, windMps: 10, climbMps: 10 + i });
    const cut = await integrateRoute(
      turned, plan, { samples: turnedStill, values: turnedStill.map((_, i) => crossAt(i)) },
      async moved => moved.map(s => crossAt(turnedStill.findIndex(st => st.atM === s.atM)))
    );
    expect(cut.legSpeedMps[0]).toBeCloseTo(20, 6);
    expect(cut.legSpeedMps[1]).toBeNull();
    expect(cut.stallAtM).toBeNull();
    expect(routeVerdict(cut.samples, cut.values, cut.samples.map(() => 500), cut.legs, turnedCum[2]!, 10, null)).toEqual({ kind: 'crosswind', leg: 1, mps: 10 });
    expect(cut.values.map(item => condition(item, 0))).toEqual(cut.samples.map(item => item.atM <= turnedCum[1]! ? 'good' : 'none'));
    expect(cut.samples.map(item => item.etaMs)).toContain(Infinity);
    expect(cut.unreached.map(item => item?.climbMps ?? null)).toEqual(cut.samples.map((item, i) => item.etaMs === Infinity ? 10 + i : null));
    // A stall on leg 0 stops at launch: unreached columns reuse the still-air read with no extra fetches.
    const blockedAt = (_s: RouteSample, i: number) => value({ windFromDeg: 90, windMps: 12, climbMps: 10 + i });
    let blockedCalls = 0;
    const held = await integrateRoute(points, plan, { samples: still, values: still.map(blockedAt) }, async moved => { blockedCalls++; return moved.map(() => value()); });
    expect(blockedCalls).toBe(0);
    expect(held.legSpeedMps).toEqual([null, null]);
    expect(held.values.slice(1).every(item => item === null)).toBe(true);
    expect(held.unreached.map(item => item?.climbMps ?? null)).toEqual(held.samples.map((_, i) => i ? 10 + i : null));
  });

  it('shows each column the forecast of the hour it names', async () => {
    // Slowed on leg 0, columns cross into later hours: those are read at their new frames, the rest keep theirs.
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.1 }, { lat: 0, lon: 0.2 }], cumulative = cumulativeM(points);
    const plan = { startMs: 0, speedMps: 10, minSpacingM: 2000, perFrame: 20, frames: Array.from({ length: 9 }, (_, h) => ({ id: `h${h}`, validMs: h * 3_600_000 })) };
    const still = planSamples(points, plan), asked: string[] = [];
    const sampleVal = (sample: RouteSample) => value({
      windFromDeg: 90,
      windMps: sample.atM <= cumulative[1]! ? 6 : 0,
      climbMps: Number(sample.frame!.slice(1))
    });
    const shown = await integrateRoute(
      points, plan, { samples: still, values: still.map(sampleVal) },
      async moved => moved.map(sample => (asked.push(sample.frame!), sampleVal(sample)))
    );
    expect(asked.length).toBeGreaterThan(0);
    expect(shown.values.map(item => item!.climbMps)).toEqual(shown.samples.map(sample => Number(sample.frame!.slice(1))));
  });

  it('merges neighbouring samples into runs', () => {
    expect(conditionRuns([sample(0), sample(1000), sample(2000)], ['good', 'good', 'hazard'], 2000)).toEqual([[0, 1500, 'good'], [1500, 2000, 'hazard']]);
  });

  it('clears the crest 145 m before goal even when the landing is higher', () => {
    const length = 99_500, groundAt = Array.from({ length: 200 }, (_, i) => i * 500);
    const line = { groundAt, ground: groundAt.map(at => at === length ? 1900 : 950), cumulative: [0, length], turnpointGround: [950, 1900] };
    const samples = [sample(0), sample(length)], values = samples.map(() => value({ liftMslM: 1500 }));
    const approach = { atM: length - 145, m: 1160 };
    const ridge = { ...line, approach };
    const heights = clearedGround(ridge, [0, length]);
    expect(heights).toEqual([950, 1160]);
    expect(clearedGround({ ...line, approach: { ...approach, m: NaN } }, [0, length])[1]).toBeNaN();
    expect(crux(ridge, samples, values)).toMatchObject({ atM: approach.atM, clearanceM: 340 });
    expect(verdict(samples, values, heights, [], length, 10, ridge)).toEqual({ kind: 'low', clearanceM: 340 });
    expect(crux(line, samples, values)?.clearanceM).toBe(550);
  });

  it('clears the final approach while exempting the landing point', () => {
    for (let lengthM = 1000.3; lengthM < 200_000; lengthM *= 1.37) {
      const groundAt = Array.from({ length: 200 }, (_, i) => lengthM * i / 199);
      const line: GroundLine = { groundAt, ground: groundAt.map((_, i) => i === 199 ? 4000 : 500), cumulative: [0, lengthM], turnpointGround: [500, 4000] };
      expect(clearedGround(line, [0, lengthM / 2, lengthM])).toEqual([500, 500, 500]);
    }
  });

  it('clears the highest ground over each sample\'s stretch, turnpoints included', () => {
    // 40 km, ground every 2 km at 500 m with a 1200 m ridge from 12 to 14 km, and a turnpoint on a 1600 m top at 30 km.
    const groundAt = Array.from({ length: 21 }, (_, i) => i * 2000), ground = groundAt.map(atM => atM === 12_000 || atM === 14_000 ? 1200 : 500);
    const line: GroundLine = { groundAt, ground, cumulative: [0, 30_000, 40_000], turnpointGround: [500, 1600, 500] };
    expect(groundOver(line, 12_500, 13_500)).toBe(1200);
    expect(clearedGround(line, [0, 10_000, 20_000, 30_000, 40_000])).toEqual([500, 1200, 1200, 1600, 500]);
    // Every required pixel must be known.
    expect(groundOver({ ...line, ground: ground.map((m, i) => i === 5 ? NaN : m) }, 8500, 9500)).toBeNaN();
    expect(groundOver({ ...line, ground: ground.map(() => NaN), turnpointGround: [NaN, NaN, NaN] }, 8500, 9500)).toBeNaN();
    // A ridge between samples makes the route low where the sample's own ground would not.
    const samples = [0, 10_000, 20_000, 30_000, 40_000].map(atM => sample(atM));
    const values = samples.map(() => value({ liftMslM: 1600 }));
    expect(verdict(samples, values, clearedGround(line, samples.map(item => item.atM)), [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }], 40_000, 20 / 3.6, line)).toEqual({ kind: 'low', clearanceM: 0 });
  });

  it('reports a crest above the ceiling as a negative clearance', () => {
    // The audit's constructed crest: a 1810 m top at the 30 km turnpoint under a 1600 m ceiling.
    const groundAt = Array.from({ length: 21 }, (_, i) => i * 2000);
    const line: GroundLine = { groundAt, ground: groundAt.map(() => 500), cumulative: [0, 30_000, 40_000], turnpointGround: [500, 1810, 500] };
    const samples = [0, 10_000, 20_000, 30_000, 40_000].map(atM => sample(atM));
    expect(verdict(samples, samples.map(() => value({ liftMslM: 1600 })), clearedGround(line, samples.map(item => item.atM)), [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }], 40_000, 20 / 3.6, line)).toEqual({ kind: 'low', clearanceM: -210 });
  });

  it('reads the room under the ceiling line the chart draws, where a ceiling follows a steep slope', () => {
    // 12 km up a flank: ground every 500 m from 1700 m at 190 m/km, the ceiling 300 m over it at the start and closing at 167 m/km.
    const groundAt = Array.from({ length: 25 }, (_, i) => i * 500), ground = groundAt.map(atM => 1700 + atM * 0.19);
    const line: GroundLine = { groundAt, ground, cumulative: [0, 12_000], turnpointGround: [1700, 3980] };
    const samples = [0, 6000, 12_000].map(atM => sample(atM)), values = [2000, 3000, 4000].map(liftMslM => value({ liftMslM }));
    const cleared = clearedGround(line, samples.map(item => item.atM)), least = crux(line, samples, values)!;
    // The middle sample's ceiling held over its stretch stands under the stretch's highest ground; the drawn line clears every ground point.
    expect(3000 - cleared[1]!).toBeLessThan(-400);
    expect(least).toEqual({ atM: 11_500, groundM: 3885, clearanceM: expect.closeTo(2000 + 11_500 / 6 - 3885, 6), drawn: true });
    expect(least.clearanceM).toBeGreaterThan(0);
    expect(Math.min(...groundAt.slice(0, -1).map(atM => 2000 + atM / 6 - (1700 + atM * 0.19)))).toBeCloseTo(least.clearanceM, 6);
    expect(verdict(samples, values, cleared, [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }], 12_000, 20 / 3.6, line)).toEqual({ kind: 'low', clearanceM: least.clearanceM });
    // A sample without lift draws no line: with no drawn stretch its neighbour holds its ceiling to halfway, and the rest has no figure.
    expect(crux(line, samples, [values[0]!, value({ liftMslM: null }), null])).toEqual({ atM: 3000, groundM: 2270, clearanceM: -270, drawn: false });
    // The tightest stretch gives the figure even where the chart has no line to mark it.
    expect(crux(line, samples, [values[0]!, values[1]!, null])).toEqual({ atM: 9000, groundM: 3410, clearanceM: -410, drawn: false });
    // A turnpoint on the sample where the line starts is under that line.
    expect(crux({ groundAt: [], ground: [], cumulative: [0, 6000, 12_000], turnpointGround: [NaN, 2840, 0] }, samples, [null, values[1]!, values[2]!])).toEqual({ atM: 6000, groundM: 2840, clearanceM: 160, drawn: true });
    expect(crux(line, samples, [null, null, null])).toBeNull();
    // Cloud base under the top of lift is the ceiling; the landing point and unknown ground are exempt.
    expect(crux(line, samples, values.map(item => ({ ...item, cloudBaseM: 1900 })))!.clearanceM).toBeCloseTo(1900 - 3885, 6);
    expect(crux({ ...line, ground: ground.map((m, i) => i === 23 ? NaN : m) }, samples, values)!.atM).toBe(11_000);
  });

  it('keeps the ridge immediately before the goal and missing hazard inputs', () => {
    const groundAt = [0, 2000, 4000, 6000, 8000, 10000];
    const line = { groundAt, ground: [500, 500, 500, 500, 1900, 0], cumulative: [0, 10000], turnpointGround: [500, 0] };
    const samples = [0, 5000, 10000].map(at => sample(at));
    const calm = [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }];
    expect(verdict(samples, samples.map(() => value()), clearedGround(line, [0, 5000, 10000]), calm, 10000, 10, line)).toEqual({ kind: 'low', clearanceM: 100 });
    expect(verdict(samples, [value(), value({ hazard: 'hazard-data-missing' }), value()], [500, 500, 500], calm, 10000, 10)).toEqual({ kind: 'partial', coveredM: 5000 });
  });

  it('names a route mostly without forecast or ground as partial, with the distance covered', () => {
    const calm = [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }];
    const many = Array.from({ length: 41 }, (_, i) => sample(i * 1000));
    // One good sample out of 41: never a green ceiling.
    const one = many.map((_, i) => i === 3 ? value() : null);
    expect(verdict(many, one, many.map(() => 0), calm, 40_000, 20 / 3.6)).toEqual({ kind: 'partial', coveredM: 1000 });
    // Forecast everywhere but ground unknown on half the route.
    const half = many.map((_, i) => i < 20 ? 0 : NaN);
    expect(verdict(many, many.map(() => value()), half, calm, 40_000, 20 / 3.6)).toEqual({ kind: 'partial', coveredM: 19_500 });
    // A short unknown span still leaves the route incomplete.
    expect(verdict(many, many.map((_, i) => i === 20 ? null : value()), [...many.slice(1).map(() => 0), null], calm, 40_000, 20 / 3.6).kind).toBe('partial');
    // A known hazard, a low ceiling and a headwind outrank it.
    expect(verdict(many, one.map((item, i) => i === 3 ? value({ hazard: 'rain' }) : item), many.map(() => 0), calm, 40_000, 20 / 3.6).kind).toBe('hazard');
    expect(verdict(many, one, many.map(() => 1800), calm, 40_000, 20 / 3.6).kind).toBe('low');
    expect(verdict(many, one, many.map(() => 0), [{ along: -6, cross: 0, towardDeg: 270, speedMps: 6 }], 40_000, 20 / 3.6).kind).toBe('headwind');
  });

  it('names a leg with no progress as the headwind, ahead of the forecast it never reaches', () => {
    const many = Array.from({ length: 41 }, (_, i) => sample(i * 1000, i < 20 ? 0 : 1));
    const values = many.map((_, i) => i <= 20 ? value() : null);
    // Leg 2 against 22 km/h at 20 km/h cruise: the still-air read's wind names it, though the leg has no reads.
    const legs = [{ along: 2, cross: 0, towardDeg: 90, speedMps: 2 }, { along: -6.1, cross: 0, towardDeg: 270, speedMps: 6.1 }];
    expect(verdict(many, values, many.map(() => 0), legs, 40_000, 20 / 3.6)).toEqual({ kind: 'headwind', leg: 1, mps: -6.1 });
    // At 5 km/h cruise a 1 m/s headwind stalls, under the usual headwind threshold.
    expect(verdict(many, many.map(() => value()), many.map(() => 0), [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }, { along: -0.5, cross: 0, towardDeg: 270, speedMps: 0.5 }], 40_000, 5 / 3.6)).toEqual({ kind: 'headwind', leg: 1, mps: -0.5 });
  });

  it.each([
    [81_200, 'wind-low', 36_000, 'storm', 'storm'],
    [36_000, 'wind-low', 81_200, 'storm', 'storm'],
    [81_200, 'gusts', 36_000, 'wind-aloft', 'wind-aloft'],
    [36_000, 'gusts', 81_200, 'wind-aloft', 'gusts'],
    [36_000, 'wind-low', 81_200, 'storm-nearby', 'storm-nearby'],
    [36_000, 'rain', 81_200, 'wind-low', 'wind-low'],
    [36_000, 'unknown', 81_200, 'rain', 'rain'],
    [36_000, 'unknown', 81_200, 'hazard-data-missing', 'unknown']
  ] as const)('ranks profile %i m %s and native %i m %s by severity then distance', (atM, hazard, startM, native, factor) => {
    const samples = [sample(atM)], values = [value({ hazard })];
    const spans = [{ startM, endM: startM + 500, hazard: native }];
    expect(routeVerdict(samples, values, [0], [], 90_000, 6, null, spans)).toEqual({ kind: 'hazard', factor });
    expect(applyHazardSpans(samples, values, 90_000, spans)[0]?.hazard).toBe(factor);
  });

  it('considers each crossed hazard, leaving missing spans and unreached columns distinct', () => {
    const samples = [sample(0), sample(1000), { ...sample(2000), etaMs: Infinity, frame: null }];
    const values = [value(), value({ hazard: 'rain' }), value({ hazard: 'storm' })];
    const spans: RouteHazardSpan[] = [
      { startM: 0, endM: 100, hazard: 'hazard-data-missing' },
      { startM: 500, endM: 750, hazard: 'gusts' },
      { startM: 750, endM: 1300, hazard: 'storm-nearby' }
    ];
    expect(routeVerdict(samples, values, [0, 0, 0], [], 2000, 6, null, spans)).toEqual({ kind: 'hazard', factor: 'storm-nearby' });
    const columns = applyHazardSpans(samples, values, 2000, spans);
    expect(columns.map(v => v?.hazard)).toEqual(['hazard-data-missing', 'storm-nearby', 'storm']);
    expect(columns[2]).toBe(values[2]);
  });

  it('merges native and sampled intervals once for hazard bands and missing coverage', () => {
    const samples = [sample(0), sample(1000), sample(2000)];
    const spans = (hazard: RouteHazardSpan['hazard']) => Object.freeze([
      Object.freeze({ startM: 1650.0000005, endM: 1800, hazard }),
      Object.freeze({ startM: 1250, endM: 1650, hazard }),
      Object.freeze({ startM: 100, endM: 750, hazard })
    ]);
    const values = [value(), value({ hazard: 'storm' }), value()];
    const gap = { startM: 1800, endM: 2000, hazard: 'hazard-data-missing' } as const;
    expect(hazardRuns(samples, values, 2000, [...spans('gusts'), gap])).toEqual([[100, 1800]]);
    const coverage = (middle: RouteSampleValues | null, missing: readonly RouteHazardSpan[]) =>
      routeVerdict(samples, [value(), middle, value()], [0, 0, 0], [], 2000, 6, null, missing);
    expect(coverage(null, spans('hazard-data-missing'))).toEqual({ kind: 'partial', coveredM: 300 });
    const point = { ...gap, endM: gap.startM };
    expect(coverage(value(), [point, point])).toEqual({ kind: 'partial', coveredM: 2000 });
  });

  it('keeps proven headwind stall primary over unreached downstream storms while reached hazards still win', () => {
    const many = Array.from({ length: 41 }, (_, i) => sample(i * 1000, i < 20 ? 0 : 1));
    // Leg 0 stalls against headwind, so Leg 1 values are nulled.
    const values = many.map((_, i) => i <= 20 ? value() : null);
    const legs = [{ along: -6.1, cross: 0, towardDeg: 270, speedMps: 6.1 }, { along: 0, cross: 0, towardDeg: 0, speedMps: 0 }];
    expect(routeVerdict(many, values, many.map(() => 0), legs, 40_000, 20 / 3.6, null)).toEqual({ kind: 'headwind', leg: 0, mps: -6.1 });
    expect(hazardRuns(many, values, 40_000)).toEqual([]);
    // A reached hazard on Leg 0 still takes highest priority over the stall.
    const reachedHazard = values.map((v, i) => i === 10 ? value({ hazard: 'storm' }) : v);
    expect(routeVerdict(many, reachedHazard, many.map(() => 0), legs, 40_000, 20 / 3.6, null)).toEqual({ kind: 'hazard', factor: 'storm' });
    expect(hazardRuns(many, reachedHazard, 40_000)).toEqual([[9500, 10_500]]);
  });

  it('never evaluates unreached legs before stallMs and keeps stall primary on 3-leg slow-Leg-0 + stalled-Leg-1 route', async () => {
    const HOUR = 3_600_000;
    const DEG = 111_194.92664455873;
    // 3 eastbound legs: Leg 0 = 40 km (still-air 2 h), Leg 1 = 10 km (still-air 0.5 h), Leg 2 = 30 km (still-air 1.5 h).
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 40_000 / DEG }, { lat: 0, lon: 50_000 / DEG }, { lat: 0, lon: 80_000 / DEG }];
    const cumulative = cumulativeM(points), length = cumulative.at(-1)!, speedMps = 20 / 3.6;
    const frames: RouteFrame[] = Array.from({ length: 12 }, (_, i) => ({ id: `h${10 + i}`, validMs: (10 + i) * HOUR }));
    const plan = { startMs: 10 * HOUR, speedMps, minSpacingM: 5000, perFrame: 20, frames };
    const flatLine: GroundLine = { groundAt: [0, length], ground: [500, 500], cumulative, turnpointGround: [500, 500, 500, 500] };

    // Leg 0: 3.535 m/s east headwind -> ground speed ~2.02 m/s -> 5.5 h (reaches TP1 at 15:30).
    // Leg 1: 6 m/s east headwind -> stalls at TP1 (stallMs = 15:30).
    // Leg 2: morning rain at h12..h14 (Pass-1 still-air 12:30-14:00), afternoon storm at h16..h18 (post-stall).
    const forecastAt = (s: RouteSample, reachedHazardOnLeg0 = false): RouteSampleValues | null => {
      if (!s.frame) return null;
      const h = Number(s.frame.slice(1));
      if (reachedHazardOnLeg0 && s.atM > 10_000 && s.atM < 20_000) return value({ windFromDeg: 90, windMps: 3.535, hazard: 'gusts', climbMps: h });
      if (s.atM <= cumulative[1]!) return value({ windFromDeg: 90, windMps: 3.535, climbMps: h });
      if (s.atM <= cumulative[2]!) return value({ windFromDeg: 90, windMps: 6, climbMps: h });
      const hazard = h >= 12 && h <= 14 ? 'rain' as const : h >= 16 && h <= 18 ? 'storm' as const : null;
      return value({ windFromDeg: 90, windMps: 0, hazard, climbMps: h });
    };

    const run = async (reachedHazardOnLeg0 = false) => {
      const read = (list: readonly RouteSample[]) => list.map(s => forecastAt(s, reachedHazardOnLeg0));
      const still = planSamples(points, plan), stillValues = read(still);
      const final = await integrateRoute(
        points, plan, { samples: still, values: stillValues },
        async moved => read(moved)
      );
      const ground = clearedGround(flatLine, final.samples.map(s => s.atM));
      const shown = routeVerdict(final.samples, final.values, ground, final.legs, length, speedMps, crux(flatLine, final.samples, final.values));
      const runs = hazardRuns(final.samples, final.values, length);
      return { final, shown, runs };
    };

    const stalled = await run(false);
    const tp1 = stalled.final.samples.find(s => Math.abs(s.atM - cumulative[1]!) < 1)!;
    expect(tp1.etaMs).toBeGreaterThan(15 * HOUR);
    expect(stalled.final.legSpeedMps[1] === null || (stalled.final.stallAtM !== null && stalled.final.stallAtM >= cumulative[1]! && stalled.final.stallAtM < cumulative[2]!)).toBe(true);
    // Leg 2 unreached samples must never leak the pre-stall h12..h14 morning rain; they evaluate at >= stallMs (h16+ storm).
    const leg2Indices = stalled.final.samples.map((s, i) => s.atM > cumulative[2]! ? i : -1).filter(i => i >= 0);
    expect(leg2Indices.length).toBeGreaterThan(0);
    for (const i of leg2Indices) {
      expect(stalled.final.samples[i]!.etaMs).toBe(Infinity);
      expect(stalled.final.values[i]).toBeNull();
      expect(stalled.final.unreached[i]?.hazard).not.toBe('rain');
      expect(stalled.final.unreached[i]?.climbMps).toBeGreaterThanOrEqual(16);
    }
    expect(leg2Indices.some(i => stalled.final.unreached[i]?.hazard === 'storm')).toBe(true);
    // Proven headwind stall on Leg 1 owns verdict() and map hazardRuns() stays empty without an actual ETA.
    expect(stalled.shown).toEqual({ kind: 'headwind', leg: 1, mps: expect.closeTo(-6, 3) });
    expect(stalled.runs).toEqual([]);

    // Reached hazard on Leg 0 still takes highest priority over the Leg 1 stall.
    const reached = await run(true);
    expect(reached.shown).toEqual({ kind: 'hazard', factor: 'gusts' });
    expect(reached.runs.length).toBeGreaterThan(0);
  });

  it('flags trailing dead air to goal while keeping NAMED_SHARE tolerance for interior valley crossings', () => {
    const calm = [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }];
    // 150 km route sampled every 1 km.
    const many = Array.from({ length: 151 }, (_, i) => sample(i * 1000));
    const ground = many.map(() => 0);
    // 13.5 km trailing noLift (samples 137..150 own [136.5 km, 150 km] = 13.5 km < 10% of 150 km): must not return a ceiling verdict.
    const trailingDead = many.map((_, i) => i >= 137 ? value({ noLift: true, liftMslM: null }) : value());
    expect(verdict(many, trailingDead, ground, calm, 150_000, 25 / 3.6)).toEqual({ kind: 'nolift' });
    // 10 km interior valley crossing (samples 71..80 own [70.5 km, 80.5 km] = 10 km < 10% of 150 km): still passes.
    const interiorValley = many.map((_, i) => i >= 71 && i <= 80 ? value({ noLift: true, liftMslM: null }) : value());
    expect(verdict(many, interiorValley, ground, calm, 150_000, 25 / 3.6).kind).toBe('ceiling');
    // A tiny < 2 km landing-field gap at the very end stays tolerated.
    const tinyLanding = many.map((_, i) => i === 150 ? value({ noLift: true, liftMslM: null }) : value());
    expect(verdict(many, tinyLanding, ground, calm, 150_000, 25 / 3.6).kind).toBe('ceiling');
  });

  it('drawn crux below 500 m triggers low summary even when nearest spans clear', () => {
    const calm = [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }];
    const groundAt = Array.from({ length: 11 }, (_, i) => i * 1000);
    const flat = groundAt.map(() => 1500);
    const two = [sample(0), sample(10_000)];
    const ceilings = [value({ liftMslM: 4200 }), value({ liftMslM: 2200 })];
    const lineWithRidge = (atM: number, ridgeM: number): GroundLine => ({
      groundAt, ground: flat, cumulative: [0, atM, 10_000], turnpointGround: [1500, ridgeM, 1500]
    });

    // Interpolated ceiling at 3,819.1 m is 3,436.18 m over a 3,500 m ridge (-63.82 m clearance), while both nearest spans keep +700 m margin.
    const collisionLine = lineWithRidge(3819.1, 3500);
    const collisionGround = clearedGround(collisionLine, [0, 10_000]);
    expect(ceilings.map((v, i) => condition(v, collisionGround[i]!))).toEqual(['good', 'good']);
    const collisionVerdict = verdict(two, ceilings, collisionGround, calm, 10_000, 25 / 3.6, collisionLine);
    expect(collisionVerdict).toEqual({ kind: 'low', clearanceM: expect.closeTo(-63.82, 6) });

    // Drawn clearance of 499 m (3,400 m interpolated ceiling at 4,000 m over 2,901 m ridge) triggers low; 500 m clears to ceiling.
    const tightLine = lineWithRidge(4000, 2901);
    const tightGround = clearedGround(tightLine, [0, 10_000]);
    expect(ceilings.map((v, i) => condition(v, tightGround[i]!))).toEqual(['good', 'good']);
    const tightVerdict = verdict(two, ceilings, tightGround, calm, 10_000, 25 / 3.6, tightLine);
    expect(tightVerdict).toEqual({ kind: 'low', clearanceM: expect.closeTo(499, 6) });

    const clearLine = lineWithRidge(4000, 2900);
    const clearGround = clearedGround(clearLine, [0, 10_000]);
    expect(ceilings.map((v, i) => condition(v, clearGround[i]!))).toEqual(['good', 'good']);
    expect(verdict(two, ceilings, clearGround, calm, 10_000, 25 / 3.6, clearLine)).toEqual({ kind: 'ceiling', m: 2200, cloudBase: false });

    // Metric and imperial clearance formatting matches shownClearanceM rounding.
    const shownText = (clearanceM: number, units: 'metric' | 'imperial') => formatAltitude(shownClearanceM(clearanceM, units), units).replace('-', '−');
    expect(shownText((collisionVerdict as { clearanceM: number }).clearanceM, 'metric')).toBe('−100 m');
    expect(shownText((collisionVerdict as { clearanceM: number }).clearanceM, 'imperial')).toBe('−300 ft');
    expect(shownText((tightVerdict as { clearanceM: number }).clearanceM, 'metric')).toBe('450 m');
    expect(shownText((tightVerdict as { clearanceM: number }).clearanceM, 'imperial')).toBe('1,600 ft');

    // Converse: span.low > 0 with drawn crux >= 500 m still returns low with null clearanceM.
    const spanOnlySamples = [sample(0), sample(8000), sample(16_000)];
    const spanOnlyValues = [3300, 1800, 2500].map(liftMslM => value({ liftMslM }));
    const spanOnlyLine: GroundLine = { groundAt: [0, 4000, 8000, 12_000, 16_000], ground: [1000, 1740, 1100, 1000, 1000], cumulative: [0, 16_000], turnpointGround: [1000, 1000] };
    expect(crux(spanOnlyLine, spanOnlySamples, spanOnlyValues)!.clearanceM).toBeGreaterThanOrEqual(500);
    expect(verdict(spanOnlySamples, spanOnlyValues, clearedGround(spanOnlyLine, [0, 8000, 16_000]), calm, 16_000, 25 / 3.6, spanOnlyLine)).toEqual({ kind: 'low', clearanceM: null });

    // Missing DEM (NaN) at the ridge leaves clearance unknown rather than fabricating a low verdict.
    const missingRidgeLine = lineWithRidge(3819.1, Number.NaN);
    expect(verdict(two, ceilings, clearedGround(missingRidgeLine, [0, 10_000]), calm, 10_000, 25 / 3.6, missingRidgeLine)).toEqual({ kind: 'partial', coveredM: 5000 });
    const allMissingLine: GroundLine = { groundAt, ground: groundAt.map(() => Number.NaN), cumulative: [0, 10_000], turnpointGround: [Number.NaN, Number.NaN] };
    expect(verdict(two, ceilings, clearedGround(allMissingLine, [0, 10_000]), calm, 10_000, 25 / 3.6, allMissingLine)).toEqual({ kind: 'none' });

    // Final landing ridge at atM === length stays exempt from both crux and clearedGround.
    const landingRidgeLine: GroundLine = { groundAt, ground: groundAt.map((_, i) => i === 10 ? 3500 : 1500), cumulative: [0, 10_000], turnpointGround: [1500, 3500] };
    expect(verdict(two, ceilings, clearedGround(landingRidgeLine, [0, 10_000]), calm, 10_000, 25 / 3.6, landingRidgeLine)).toEqual({ kind: 'ceiling', m: 2200, cloudBase: false });

    // Higher-priority hazard and prolonged noLift still outrank a low drawn crux.
    expect(verdict(two, [ceilings[0]!, value({ liftMslM: 2200, hazard: 'storm' })], collisionGround, calm, 10_000, 25 / 3.6, collisionLine)).toEqual({ kind: 'hazard', factor: 'storm' });
    const three = [sample(0), sample(10_000), sample(20_000)];
    const noLiftLine: GroundLine = {
      groundAt: Array.from({ length: 21 }, (_, i) => i * 1000),
      ground: Array.from({ length: 21 }, () => 1500),
      cumulative: [0, 3819.1, 20_000],
      turnpointGround: [1500, 3500, 1500]
    };
    const noLiftValues = [value({ liftMslM: 4200 }), value({ liftMslM: 2200 }), value({ noLift: true, liftMslM: null })];
    expect(verdict(three, noLiftValues, clearedGround(noLiftLine, [0, 10_000, 20_000]), calm, 20_000, 25 / 3.6, noLiftLine)).toEqual({ kind: 'nolift' });
  });

  it('peek mode evaluates interior turnpoint hazard', async () => {
    // Fresh routes open in peek mode without stopHours/hourSamples: planSamples() alone must catch interior turnpoints.
    const HOUR = 3_600_000;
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
          values[(0 * frameIds.length + f) * size + idx] = 2400;
          values[(1 * frameIds.length + f) * size + idx] = 250;
          values[(2 * frameIds.length + f) * size + idx] = 0;
          values[(3 * frameIds.length + f) * size + idx] = windV;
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
            nFlags[starIdx] = STATUS_NO_LIFT;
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

    const readPeek = async (opts: Parameters<typeof makePack>[2]) => {
      let fetches = 0;
      const forecast = new RouteForecast({ routePack: async (_b, block, day) => { fetches++; return makePack(block, day, opts); } });
      const signal = new AbortController().signal;
      const still = planSamples(route, plan);
      const stillValues = await forecast.read(build, still, signal, 'foreground');
      const final = await integrateRoute(
        route, plan, { samples: still, values: stillValues },
        moved => forecast.read(build, moved, signal, 'foreground'),
        sample => forecast.readIfLoaded(build, sample)
      );
      const ground = clearedGround(flatLine, final.samples.map(s => s.atM));
      const shown = routeVerdict(final.samples, final.values, ground, final.legs, length, speedMps, crux(flatLine, final.samples, final.values));
      const runs = hazardRuns(final.samples, final.values, length);
      return { final, shown, runs, fetches };
    };

    // 1. Single localized native cell 22547 gust at f009 surfaces in peek mode with a non-zero Voronoi hazard run across the turnpoint.
    const localized = await readPeek({ gustCells: new Set([TURNPOINT_CELL]), gustFrame: 'f009' });
    const tpIdx = localized.final.samples.findIndex(s => s.atM === cumulative[1]!);
    expect(tpIdx).toBeGreaterThan(0);
    expect(localized.final.values[tpIdx]!.hazard).toBe('gusts');
    expect(localized.shown).toEqual({ kind: 'hazard', factor: 'gusts' });
    expect(localized.runs).toHaveLength(1);
    expect(localized.runs[0]![0]).toBeLessThan(cumulative[1]!);
    expect(localized.runs[0]![1]).toBeGreaterThan(cumulative[1]!);

    // 2. Wider control patch around cell 22547 also surfaces as hazard with at least as wide a Voronoi span.
    const wider = await readPeek({ gustCells: new Set([TURNPOINT_CELL - 1, TURNPOINT_CELL, TURNPOINT_CELL + 1, TURNPOINT_CELL - native.width, TURNPOINT_CELL + native.width]), gustFrame: 'f009' });
    expect(wider.shown).toEqual({ kind: 'hazard', factor: 'gusts' });
    expect(wider.runs[0]![1] - wider.runs[0]![0]).toBeGreaterThanOrEqual(localized.runs[0]![1] - localized.runs[0]![0]);

    // 3. Missing turnpoint hazard data stays unknown (partial / hazard-data-missing), never favorable.
    const missing = await readPeek({ missingCells: new Set([TURNPOINT_CELL]), gustFrame: 'f009' });
    expect(missing.final.values[tpIdx]!.hazard).toBe('hazard-data-missing');
    expect(missing.shown.kind).toBe('partial');

    // 4. Retimed-ETA shift counterexample: northerly headwind on leg 0 moves turnpoint off f009 to f010 where cell 22547 is clean.
    const shifted = await readPeek({ gustCells: new Set([TURNPOINT_CELL]), gustFrame: 'f009', windVMps: -1.4 });
    expect(shifted.final.samples[tpIdx]!.frame).toBe('f010');
    expect(shifted.final.values[tpIdx]!.hazard).toBeNull();
    expect(shifted.shown.kind).not.toBe('hazard');
    expect(shifted.runs).toEqual([]);

    // 5. Intervening f011 non-turnpoint hazard is caught in peek mode too.
    const f011Sample = localized.final.samples.find(s => s.frame === 'f011' && !cumulative.includes(s.atM))!;
    const f011Cell = routePackReads(build, [f011Sample]).reads[0]!.nativeCell!;
    const intervening = await readPeek({ gustCells: new Set([f011Cell]), gustFrame: 'f011' });
    expect(intervening.shown).toEqual({ kind: 'hazard', factor: 'gusts' });
    expect(intervening.runs.some(([start, end]) => start <= f011Sample.atM && end >= f011Sample.atM)).toBe(true);
  });

  it('terminal retime detects later headwind stall', async () => {
    // 119.979 km out-and-return (10:30 AMT = 06:30Z start, 20 km/h = 5.556 m/s airspeed) with northward wind
    // strengthening 0.1 m/s (<= f009) -> 1 m/s (f010..f012) -> 4 m/s (f013) -> 5 m/s (f014+).
    const HOUR = 3_600_000;
    const route = [{ lat: 40.3, lon: 44.7 }, { lat: 40.8395, lon: 44.7 }, { lat: 40.3, lon: 44.7 }];
    const cumulative = cumulativeM(route), length = cumulative.at(-1)!;
    const cycleMs = Date.parse('2026-10-30T00:00:00.000Z');
    const startMs = Date.parse('2026-10-30T06:30:00.000Z'); // 10:30 AMT (Asia/Yerevan, UTC+4)
    const frames: RouteFrame[] = Array.from({ length: 12 }, (_, i) => {
      const h = i + 6;
      return { id: `f${String(h).padStart(3, '0')}`, validMs: cycleMs + h * HOUR };
    });
    const flatLine: GroundLine = { groundAt: [0, length], ground: [500, 500], cumulative, turnpointGround: [500, 500, 500] };

    type WindProfile = (frame: string | null, sample: RouteSample) => RouteSampleValues | null;
    const runCausal = async (speedKmh: number, sampleValue: WindProfile, useFrames = frames) => {
      const speedMps = speedKmh / 3.6;
      const plan = { startMs, speedMps, minSpacingM: 3000, perFrame: PER_FRAME, frames: useFrames };
      const read = (list: readonly RouteSample[]) => list.map(s => sampleValue(s.frame, s));
      const still = planSamples(route, plan), stillValues = read(still);
      const final = await integrateRoute(
        route, plan, { samples: still, values: stillValues },
        async moved => read(moved)
      );
      const ground = clearedGround(flatLine, final.samples.map(s => s.atM));
      const shown = routeVerdict(final.samples, final.values, ground, final.legs, length, speedMps, crux(flatLine, final.samples, final.values));
      return { final, shown, speedMps };
    };

    const strengthening: WindProfile = frame => {
      if (!frame) return null;
      const h = Number(frame.slice(1));
      const windMps = h <= 9 ? 0.1 : h <= 12 ? 1 : h === 13 ? 4 : 5;
      return value({ windFromDeg: 180, windMps });
    };

    // 1. Strengthening 0.1 / 1 / 4 / 5 m/s profile: causal march enters f014 (5 m/s headwind) mid-leg on leg 1,
    // stalling cleanly at stallAtM while keeping upstream ETAs and dome values intact.
    const stalled = await runCausal(20, strengthening);
    expect(stalled.final.legSpeedMps[0]).not.toBeNull();
    expect(stalled.final.legSpeedMps[1]).not.toBeNull();
    expect(stalled.final.stallAtM).not.toBeNull();
    expect(stalled.final.stallAtM!).toBeGreaterThan(cumulative[1]!);
    expect(stalled.final.stallAtM!).toBeLessThanOrEqual(length);
    const stallIdx = stalled.final.samples.findIndex(s => !Number.isFinite(s.etaMs));
    expect(stallIdx).toBeGreaterThan(0);
    // Upstream samples before stallIdx keep proven finite ETAs and dome values.
    expect(stalled.final.samples.slice(0, stallIdx).every(s => Number.isFinite(s.etaMs) && s.frame !== null)).toBe(true);
    expect(stalled.final.values.slice(0, stallIdx).every(v => v !== null)).toBe(true);
    // Samples from stallIdx onward are cut off (etaMs Infinity, frame null, values null) with post-stall unreached preserved.
    expect(stalled.final.samples.slice(stallIdx).every(s => s.etaMs === Infinity && s.frame === null)).toBe(true);
    expect(stalled.final.values.slice(stallIdx).every(v => v === null)).toBe(true);
    expect(stalled.final.unreached.slice(stallIdx).every(v => v !== null)).toBe(true);
    expect(stalled.shown).toEqual({ kind: 'headwind', leg: 1, mps: expect.closeTo(-5, 3) });

    // 2. Reachable upstream hazard takes precedence in verdict() over the downstream mid-leg stall.
    const withUpstreamHazard = await runCausal(20, (frame, s) => {
      const base = strengthening(frame, s);
      return base && s.atM > 20_000 && s.atM < 30_000 ? { ...base, hazard: 'storm' } : base;
    });
    expect(withUpstreamHazard.final.stallAtM).not.toBeNull();
    expect(withUpstreamHazard.shown).toEqual({ kind: 'hazard', factor: 'storm' });

    // 3. Steady calm control: no stall, full arrival preserved.
    const calm = await runCausal(20, frame => frame ? value({ windFromDeg: 180, windMps: 0.1 }) : null);
    expect(calm.final.stallAtM).toBeNull();
    expect(calm.final.samples.every(s => Number.isFinite(s.etaMs))).toBe(true);
    expect(calm.shown).toEqual({ kind: 'ceiling', m: 2000, cloudBase: false });

    // 4. Earlier f009+ stall at TP1: whole-leg stall on leg 1 (legSpeedMps[1] === null, stallAtM === null).
    const wholeLegStall = await runCausal(20, frame => {
      if (!frame) return null;
      const h = Number(frame.slice(1));
      return value({ windFromDeg: 180, windMps: h <= 8 ? 0.1 : 5 });
    });
    expect(wholeLegStall.final.legSpeedMps[0]).not.toBeNull();
    expect(wholeLegStall.final.legSpeedMps[1]).toBeNull();
    expect(wholeLegStall.final.stallAtM).toBeNull();
    expect(wholeLegStall.shown).toEqual({ kind: 'headwind', leg: 1, mps: expect.closeTo(-5, 3) });

    // 5. Brief sub-cutoff gust (4.5 m/s headwind -> 1.056 m/s > 1 m/s NO_PROGRESS_MPS) clears without stalling.
    const subCutoff = await runCausal(20, frame => {
      if (!frame) return null;
      const h = Number(frame.slice(1));
      const windMps = h <= 9 ? 0.1 : h <= 12 ? 1 : h === 13 ? 4 : h === 14 ? 4.5 : 1;
      return value({ windFromDeg: 180, windMps });
    });
    expect(subCutoff.final.stallAtM).toBeNull();
    expect(subCutoff.final.samples.every(s => Number.isFinite(s.etaMs))).toBe(true);

    // 6. Missing final frame (null wind / run ends before f014): does not fabricate a stall.
    const truncated = await runCausal(20, strengthening, frames.filter(f => Number(f.id.slice(1)) <= 13));
    expect(truncated.final.stallAtM).toBeNull();
    expect(truncated.final.legSpeedMps[1]).not.toBeNull();
    expect(truncated.final.samples.every(s => Number.isFinite(s.etaMs))).toBe(true);
    const nullWind = await runCausal(20, frame => {
      if (!frame) return null;
      const h = Number(frame.slice(1));
      if (h >= 14) return value({ windFromDeg: null, windMps: null });
      return strengthening(frame, sample(0));
    });
    expect(nullWind.final.stallAtM).toBeNull();
    expect(nullWind.final.samples.every(s => Number.isFinite(s.etaMs))).toBe(true);

    // 7. Airspeed edit: 20 -> 25 km/h restores arrival cleanly; 20 -> 15 km/h stalls earlier with no stale ETA carryover.
    const faster = await runCausal(25, strengthening);
    expect(faster.final.stallAtM).toBeNull();
    expect(faster.final.legSpeedMps.every(s => s !== null)).toBe(true);
    expect(faster.final.samples.every(s => Number.isFinite(s.etaMs))).toBe(true);
    const slower = await runCausal(15, strengthening);
    expect(slower.final.legSpeedMps[1] === null || (slower.final.stallAtM ?? Infinity) < stalled.final.stallAtM!).toBe(true);
    expect(slower.final.samples.at(-1)!.etaMs).toBe(Infinity);
  });

  it('mixed calm and headwind leg preserves calm span weight', () => {
    // 120 km eastbound leg: 56.83 km true calm (windMps: 0, windFromDeg: null) followed by 3 m/s headwind.
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 120_000 / 111_194.92664455873 }];
    const cumulative = cumulativeM(points), length = cumulative[1]!, calmM = 56_830, headM = length - calmM;
    const samples = [sample(0), sample(2 * calmM)];
    const calm = value({ windMps: 0, windFromDeg: null }), headwind = value({ windMps: 3, windFromDeg: 90 });
    const speedMps = 25 / 3.6;

    const leg = legWinds(points, samples, [calm, headwind])[0]!;
    const control = legWinds(points, samples, [value({ windMps: 0, windFromDeg: 270 }), headwind])[0]!;
    expect(leg.parts).toEqual([[0, 0, expect.closeTo(calmM, 6)], [expect.closeTo(-3, 6), expect.closeTo(0, 6), expect.closeTo(headM, 6)]]);
    expect(leg.along).toBeCloseTo((-3 * headM) / length, 6);
    expect(leg.speedMps).toBeCloseTo((3 * headM) / length, 6);
    expect(leg.towardDeg).toBeCloseTo(270, 6);
    expect(leg.along).toBeCloseTo(control.along!, 6);

    const expectedSpeed = length / (calmM / speedMps + headM / (speedMps - 3));
    const speed = legSpeed(leg, speedMps)!;
    expect(speed).toBeCloseTo(expectedSpeed, 6);
    expect(flightMs(cumulative, length, speedMps, [speed])).toBeCloseTo((calmM / speedMps + headM / (speedMps - 3)) * 1000, 1);
    expect(flightMs(cumulative, length, speedMps, [speed])).toBeLessThan((length / (speedMps - 3)) * 1000);
  });

  it('all-calm evening leg flies at full airspeed instead of falling back to daytime headwind', async () => {
    const HOUR = 3_600_000;
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.5 }], length = cumulativeM(points)[1]!;
    const speedMps = 25 / 3.6;
    const frames: RouteFrame[] = Array.from({ length: 6 }, (_, h) => ({ id: `h${h}`, validMs: h * HOUR }));
    const plan = { startMs: 0, speedMps, minSpacingM: 10_000, perFrame: 10, frames };
    const still = planSamples(points, plan);

    // All-calm air (windMps: 0, windFromDeg: null) yields zero wind and full airspeed.
    const calmAt = () => value({ windMps: 0, windFromDeg: null });
    const calm = await integrateRoute(points, plan, { samples: still, values: still.map(calmAt) }, async moved => moved.map(calmAt));
    expect(calm.legs[0]!.along).toBe(0);
    expect(calm.legs[0]!.cross).toBe(0);
    expect(calm.legs[0]!.speedMps).toBe(0);
    expect(calm.legs[0]!.towardDeg).toBeNull();
    expect(calm.legSpeedMps[0]).toBeCloseTo(speedMps, 6);

    // Genuine missing wind (windMps: null) yields along: null, flies at still air, and counts as unforecastM / roughArrival.
    const missingAt = () => value({ windMps: null, windFromDeg: null });
    const missing = await integrateRoute(points, plan, { samples: still, values: still.map(missingAt) }, async moved => moved.map(missingAt));
    expect(missing.legs[0]).toEqual({ along: null, cross: null, towardDeg: null, speedMps: null });
    expect(missing.legSpeedMps[0]).toBeCloseTo(speedMps, 6);
    expect(unforecastM(missing.samples, missing.values, length)).toBeCloseTo(length, 3);
    expect(roughArrival(unforecastM(missing.samples, missing.values, length), length)).toBe(true);
  });

  it('nonzero wind with null direction remains excluded as missing', () => {
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 0.5 }], length = cumulativeM(points)[1]!;
    const samples = [sample(0), sample(length)];
    const invalid = value({ windMps: 5, windFromDeg: null });

    expect(legWinds(points, samples, [invalid, invalid])[0]).toEqual({ along: null, cross: null, towardDeg: null, speedMps: null });

    const mixed = legWinds(points, samples, [value({ windMps: 3, windFromDeg: 270 }), invalid])[0]!;
    expect(mixed.parts).toHaveLength(1);
    expect(mixed.along).toBeCloseTo(3, 6);
    expect(mixed.speedMps).toBeCloseTo(3, 6);
    expect(mixed.towardDeg).toBeCloseTo(90, 6);
  });

  it('rates low-cloud columns as advisory and suppresses verified crux clearance (#474, #576)', () => {
    const calm = [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }];
    const two = [sample(0), sample(10_000)];
    const flatLine = { groundAt: [0, 5_000, 10_000], ground: [350, 350, 350], cumulative: [0, 10_000], turnpointGround: [350, 350] };

    // Trapped stratus column (lowCloud: true, 2,600 m dry top, +2.6 m/s) rates 'advisory' ('low-cloud') and suppresses verified crux clearance.
    const stratus = value({ liftMslM: 2600, liftAglM: 2250, climbMps: 2.6, cloudBaseM: null, lowCloud: true });
    expect(usableCeilingM(stratus)).toBe(2600);
    expect(condition(stratus, 350)).toBe('advisory');
    expect(crux(flatLine, two, [stratus, stratus])).toBeNull();
    expect(verdict(two, [stratus, stratus], [350, 350], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'advisory', factor: 'low-cloud' });

    // All-lowCloud route with < 500 m clearance still returns low-ceiling verdict (never falls through to green ceiling when crux is null).
    const lowStratus = value({ liftMslM: 800, liftAglM: 450, climbMps: 2.6, cloudBaseM: null, lowCloud: true });
    const lowCrux = crux(flatLine, two, [lowStratus, lowStratus]);
    expect(lowCrux).toBeNull();
    expect(condition(lowStratus, 350)).toBe('low');
    expect(verdict(two, [lowStratus, lowStratus], [350, 350], calm, 10_000, 20 / 3.6, flatLine)).toEqual({ kind: 'low', clearanceM: null });

    // Precedence: hazard > none (uncovered / hazard-data-missing / NaN ground) > nolift > terrain low (< 500 m) outrank lowCloud.
    expect(condition(value({ ...stratus, hazard: 'gusts' }), 350)).toBe('hazard');
    expect(condition(value({ ...stratus, covered: false }), 350)).toBe('none');
    expect(condition(value({ ...stratus, hazard: 'hazard-data-missing' }), 350)).toBe('none');
    expect(condition(stratus, Number.NaN)).toBe('none');
    expect(condition(value({ ...stratus, noLift: true, liftMslM: null }), 350)).toBe('nolift');
    expect(condition(stratus, 2200)).toBe('low');

    // Controls: blue-thermal (4★), near-saturation low LCL (204 m MSL), and overdeveloped behave unchanged.
    const blue = value({ liftMslM: 2600, liftAglM: 2250, climbMps: 2.6, cloudBaseM: null, lowCloud: false });
    expect(condition(blue, 350)).toBe('good');
    expect(verdict(two, [blue, blue], [350, 350], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'ceiling', m: 2600, cloudBase: false });
    const lowLcl = value({ liftMslM: 204, liftAglM: 104, cloudBaseM: 204, climbMps: 1.5, lowCloud: false });
    expect(condition(lowLcl, 100)).toBe('low');
    expect(condition(value({ ...lowLcl, lowCloud: true }), 100)).toBe('low');
    expect(condition(value({ liftMslM: 2600, climbMps: 2.6, overdeveloped: true, lowCloud: false }), 350)).toBe('weak');
  });

  it('surfaces storm-risk and unstable advisories as unstable while keeping hazards distinct (#557)', () => {
    const calm = [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }];
    const two = [sample(0), sample(10_000)];

    // Zero-rain high-CAPE storms-limited cell never rates unqualified 'good'.
    const stormRisk = value({ liftMslM: 2600, liftAglM: 2100, climbMps: 2.6, precipMmHr: 0, advisories: ['unstable', 'storm-risk'] });
    expect(condition(stormRisk, 500)).toBe('unstable');
    expect(verdict(two, [stormRisk, stormRisk], [500, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'unstable', advisory: 'storm-risk' });
    expect(verdict(two, [value(), stormRisk], [500, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'unstable', advisory: 'storm-risk' });

    // Unstable-only advisory surfaces 'unstable' without claiming 'storm-risk'; storm-risk takes precedence over unstable.
    const unstableOnly = value({ liftMslM: 2600, liftAglM: 2100, climbMps: 2.6, precipMmHr: 0, advisories: ['unstable'] });
    expect(condition(unstableOnly, 500)).toBe('unstable');
    expect(verdict(two, [unstableOnly, unstableOnly], [500, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'unstable', advisory: 'unstable' });
    expect(verdict(two, [unstableOnly, stormRisk], [500, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'unstable', advisory: 'storm-risk' });

    // Guardrail: precipitation-supported storm hazards stay 'hazard' and are never downgraded.
    const wetStorm = value({ ...stormRisk, hazard: 'storm', precipMmHr: 0.5 });
    expect(condition(wetStorm, 500)).toBe('hazard');
    expect(verdict(two, [stormRisk, wetStorm], [500, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'hazard', factor: 'storm' });

    // Precedence: none / nolift / low outrank unstable; unstable outranks advisory/overdeveloped/lowCloud/weak; wet surfaces warn-tier advisory.
    expect(condition(value({ ...stormRisk, covered: false }), 500)).toBe('none');
    expect(condition(value({ ...stormRisk, hazard: 'hazard-data-missing' }), 500)).toBe('none');
    expect(condition(stormRisk, Number.NaN)).toBe('none');
    expect(condition(value({ ...stormRisk, noLift: true, liftMslM: null }), 500)).toBe('nolift');
    expect(condition(stormRisk, 2200)).toBe('low');
    expect(condition(value({ ...stormRisk, overdeveloped: true, lowCloud: true, climbMps: 0.3 }), 500)).toBe('unstable');
    expect(condition(value({ advisories: ['wet'] }), 500)).toBe('advisory');

    // Excluded ('none') and short 'nolift' samples carrying 'storm-risk' must not elevate an 'unstable'-only verdict.
    expect(verdict(two, [unstableOnly, value({ ...stormRisk, covered: false })], [500, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'unstable', advisory: 'unstable' });
    expect(verdict(two, [unstableOnly, value({ ...stormRisk, hazard: 'hazard-data-missing' })], [500, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'unstable', advisory: 'unstable' });
    expect(verdict(two, [unstableOnly, stormRisk], [500, Number.NaN], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'unstable', advisory: 'unstable' });
    const many = Array.from({ length: 41 }, (_, i) => sample(i * 1000));
    const shortNoLift = many.map((_, i) => i === 20 ? value({ ...stormRisk, noLift: true, liftMslM: null }) : unstableOnly);
    expect(verdict(many, shortNoLift, many.map(() => 500), calm, 40_000, 20 / 3.6)).toEqual({ kind: 'unstable', advisory: 'unstable' });
  });

  it('downgrades post-sunset night samples with positive lift to nolift while preserving hazard precedence (#562)', () => {
    const calm = [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }];
    const two = [sample(0), sample(10_000)];

    // Final daylight flux interval ending after sunset: factor === 'night' with positive w* and climb never rates 'good'.
    const postSunset = value({ night: true, liftMslM: 2500, liftAglM: 2000, wStarMps: 2.5, climbMps: 2.0 });
    expect(condition(postSunset, 500)).toBe('nolift');
    expect(condition(postSunset, null)).toBe('nolift');
    expect(condition(postSunset, Number.NaN)).toBe('nolift');
    expect(verdict(two, [postSunset, postSunset], [500, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'nolift' });
    expect(verdict(two, [value(), postSunset], [500, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'nolift' });

    // Guardrail: underlying hazards always outrank night/nolift.
    expect(condition(value({ ...postSunset, hazard: 'storm' }), 500)).toBe('hazard');
    expect(condition(value({ ...postSunset, hazard: 'storm-nearby' }), 500)).toBe('hazard');
    expect(condition(value({ ...postSunset, hazard: 'gusts' }), 500)).toBe('hazard');
    expect(verdict(two, [postSunset, value({ ...postSunset, hazard: 'storm' })], [500, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'hazard', factor: 'storm' });

    // Uncovered / missing hazard data still rates 'none' ahead of night.
    expect(condition(value({ ...postSunset, covered: false }), 500)).toBe('none');
    expect(condition(value({ ...postSunset, hazard: 'hazard-data-missing' }), 500)).toBe('none');

    // Daylight control rates 'good'.
    expect(condition(value({ night: false, liftMslM: 2500, liftAglM: 2000, wStarMps: 2.5, climbMps: 2.0 }), 500)).toBe('good');
  });

  it('accumulates per-span travel times on a 40 km split-wind leg and re-reads moved frames (#559)', async () => {
    const HOUR = 3_600_000;
    const MIN = 60_000;
    const DEG = 111_194.92664455873;
    const points = [{ lat: 0, lon: 0 }, { lat: 0, lon: 40_000 / DEG }];
    const cumulative = cumulativeM(points), length = cumulative[1]!;
    const speedMps = 20 / 3.6;
    const frames: RouteFrame[] = Array.from({ length: 6 }, (_, h) => ({ id: `h${h}`, validMs: h * HOUR }));
    const plan = { startMs: 0, speedMps, minSpacingM: 5000, perFrame: 16, frames };

    // 1. Exact 20 km +10 km/h headwind then 20 km +10 km/h tailwind at 20 km/h airspeed:
    //    ground speeds 10 km/h then 30 km/h -> midpoint ETA 120 min (h2), endpoint ETA 160 min (h3),
    //    unlike harmonic mean 15 km/h which mis-times the midpoint at 80 min (h1).
    const splitPlan = { ...plan, minSpacingM: length / 7 };
    const splitEven = planSamples(points, splitPlan);
    const forecastAt = (s: RouteSample) => value({
      windFromDeg: s.atM < length / 2 ? 90 : 270,
      windMps: 10 / 3.6,
      climbMps: s.frame ? Number(s.frame.slice(1)) + 1 : null
    });
    const shown = await integrateRoute(
      points, splitPlan, { samples: splitEven, values: splitEven.map(forecastAt) },
      async moved => moved.map(forecastAt)
    );
    expect(flightMs(cumulative, length / 2, speedMps, shown.legSpeedMps, shown.speedSpans) / MIN).toBeCloseTo(120, 3);
    expect(shown.samples.at(-1)!.etaMs / MIN).toBeCloseTo(160, 3);
    expect(shown.samples.at(-1)!.frame).toBe('h3');
    // Sample just past the 20 km boundary arrives in h2 (not h1) and reads h2's climb value.
    const pastMidIdx = shown.samples.findIndex(s => s.atM > length / 2);
    expect(shown.samples[pastMidIdx]!.frame).toBe('h2');
    expect(shown.values[pastMidIdx]!.climbMps).toBe(3);

    // 2. Opposing frame winds at midpoint: causal march advances monotonically without frame-boundary oscillation.
    const still = planSamples(points, plan);
    const splitPoints = [{ lat: 0, lon: 0 }, { lat: 0, lon: 20_000 / DEG }, { lat: 0, lon: 40_000 / DEG }];
    const splitStill = planSamples(splitPoints, plan);
    const splitMidIdx = splitStill.findIndex(s => Math.abs(s.atM - length / 2) < 1);
    const oscillatingAt = (s: RouteSample) => {
      const h = s.frame ? Number(s.frame.slice(1)) : 0;
      const head = s.atM < length / 2;
      const windFromDeg = head && h < 2 ? 90 : head ? 90 : 270;
      return value({ windFromDeg, windMps: 10 / 3.6, climbMps: h + 1 });
    };
    const final = await integrateRoute(
      splitPoints, plan, { samples: splitStill, values: splitStill.map(oscillatingAt) },
      async moved => moved.map(oscillatingAt)
    );
    expect(final.samples[splitMidIdx]!.frame).toBe('h2');
    expect(final.values[splitMidIdx]!.climbMps).toBe(3);
    expect(final.stallAtM).toBeNull();

    // 3. Missing-wind interior span flies at still air while known spans keep their own speeds,
    //    preserving exact leg-end ETA equality between speedSpans and legSpeedMps.
    const gappedAt = (s: RouteSample) => {
      if (Math.abs(s.atM - length / 2) < 1) return value({ windFromDeg: null, windMps: null });
      return value({ windFromDeg: s.atM < length / 2 ? 90 : 270, windMps: 10 / 3.6 });
    };
    const gapped = await integrateRoute(
      points, plan, { samples: still, values: still.map(gappedAt) },
      async moved => moved.map(gappedAt)
    );
    expect(flightMs(cumulative, length, speedMps, gapped.legSpeedMps, gapped.speedSpans))
      .toBeCloseTo(flightMs(cumulative, length, speedMps, gapped.legSpeedMps), 6);
    expect(gapped.samples.at(-1)!.etaMs)
      .toBeCloseTo(flightMs(cumulative, length, speedMps, gapped.legSpeedMps), 6);
    expect(unforecastM(gapped.samples, gapped.values, length)).toBeGreaterThan(0);
  });

  it('counts still-air distance within a sample span, stopping at the first stall', async () => {
    const length = 30_100, points = [{ lat: 0, lon: 0 }, { lat: length / METRES_PER_DEGREE, lon: 0 }];
    const frames = [0, 1, 2].map(h => ({ id: 'h' + h, validMs: h * 3_600_000 }));
    const run = (kmh: number, wind: (s: RouteSample) => RouteSampleValues | null, hours = frames) => {
      const plan = { startMs: 0, speedMps: kmh / 3.6, minSpacingM: 6000, perFrame: 20, frames: hours };
      const samples = planSamples(points, plan);
      return integrateRoute(points, plan, { samples, values: samples.map(wind) }, async moved => moved.map(wind));
    };
    const calm = value({ windMps: 0 });
    // The goal sample owns 27.09–30.1 km. Its arrival has wind but the first 2.91 km of its span do not.
    const gap = await run(20, s => s.atM > 30_000 && s.frame === 'h1' ? null : calm);
    expect(gap.values.every(v => v?.windMps === 0)).toBe(true);
    expect(gap.unforecastM).toBeCloseTo(2910);
    expect(roughArrival(gap.unforecastM, length)).toBe(true);
    expect((await run(20, () => calm, frames.slice(0, 2))).unforecastM).toBeCloseTo(100);
    const blocked = await run(5, s => s.frame === 'h1' ? null : s.frame === 'h2' ? value({ windMps: 10, windFromDeg: 0 }) : calm);
    expect(blocked.stallAtM).toBeCloseTo(7500);
    expect(blocked.unforecastM).toBeCloseTo(5000);
  });

  it('integrates WM-TIME 60 km northbound 20 km/h cases causally across frame boundaries (#701)', async () => {
    const HOUR = 3_600_000;
    const DEG = 111_194.92664455873;
    const points = [{ lat: 0, lon: 0 }, { lat: 60_000 / DEG, lon: 0 }];
    const cumulative = cumulativeM(points), length = cumulative[1]!;
    const speedMps = 20 / 3.6;
    const frames: RouteFrame[] = Array.from({ length: 10 }, (_, h) => ({ id: `h${h}`, validMs: h * HOUR }));
    const plan = { startMs: 0, speedMps, minSpacingM: 3000, perFrame: 20, frames };
    const still = planSamples(points, plan);

    const runCase = async (alongKmhByHour: readonly number[]) => {
      const valueFor = (s: RouteSample): RouteSampleValues | null => {
        if (!s.frame) return null;
        const h = Number(s.frame.slice(1));
        const alongKmh = alongKmhByHour[Math.min(h, alongKmhByHour.length - 1)]!;
        // Northbound course (0°): negative along-track = headwind from north (0°), positive = tailwind from south (180°).
        return value({
          windMps: Math.abs(alongKmh) / 3.6,
          windFromDeg: alongKmh === 0 ? null : alongKmh < 0 ? 0 : 180,
          climbMps: h + 1
        });
      };
      let asyncFetches = 0;
      const done = await integrateRoute(
        points, plan, { samples: still, values: still.map(valueFor) },
        async moved => { asyncFetches++; return moved.map(valueFor); },
        // Single-day in-memory pack hit: zero extra async fetches.
        sample => ({ hit: true, value: valueFor(sample) })
      );
      expect(asyncFetches).toBe(0);
      expect(unforecastM(done.samples, done.values, length)).toBe(0);
      expect(done.stallAtM).toBeNull();
      // Elapsed travel time from samples, speedSpans, and legSpeedMps all agree.
      const endMs = done.samples.at(-1)!.etaMs;
      expect(flightMs(cumulative, length, speedMps, done.legSpeedMps, done.speedSpans)).toBeCloseTo(endMs, 3);
      expect(flightMs(cumulative, length, speedMps, done.legSpeedMps)).toBeCloseTo(endMs, 3);
      // Every sample's value matches the forecast of its causal arrival frame.
      done.samples.forEach((s, i) => {
        expect(done.values[i]!.climbMps).toBe(Number(s.frame!.slice(1)) + 1);
      });
      return { done, hours: endMs / HOUR };
    };

    // 1. Still air [0] -> 3h00 (3.00 h).
    const c1 = await runCase([0]);
    expect(c1.hours).toBeCloseTo(3.0, 4);

    // 2. Steady -10 km/h headwind [-10] -> 6h00 (6.00 h).
    const c2 = await runCase([-10]);
    expect(c2.hours).toBeCloseTo(6.0, 4);

    // 3. Reversing [-15, -15, -10, -5, 0, 5, 10, 15] -> 4h48 (4.80 h), not Pass-2's 3h56.
    const c3 = await runCase([-15, -15, -10, -5, 0, 5, 10, 15]);
    expect(c3.hours).toBeCloseTo(4.8, 4);
    // Leg arrow reflects the traversed headwind mean (-4.17 km/h, blowing south toward 180°), agreeing with sample barbs.
    expect(c3.done.legs[0]!.along! * 3.6).toBeCloseTo(-250 / 60, 2);
    expect(c3.done.legs[0]!.towardDeg).toBeCloseTo(180, 1);

    // 4. Symmetric headwind trough [0, -5, -10, -15, -15, -10, -5, 0] -> 5h50 (5.8333... h).
    const c4 = await runCase([0, -5, -10, -15, -15, -10, -5, 0]);
    expect(c4.hours).toBeCloseTo(5 + 5 / 6, 4);

    // 5. Crossing into an unloaded solar-day pack fetches through `again` once per unloaded day and caches synchronously after.
    const loadedDays = new Set<number>([0]);
    let packFetches = 0;
    const dayOf = (frame: string | null) => frame && Number(frame.slice(1)) >= 4 ? 1 : 0;
    const revValue = (s: RouteSample) => {
      const h = Number(s.frame!.slice(1));
      const alongKmh = [-15, -15, -10, -5, 0, 5, 10, 15][Math.min(h, 7)]!;
      return value({ windMps: Math.abs(alongKmh) / 3.6, windFromDeg: alongKmh === 0 ? null : alongKmh < 0 ? 0 : 180 });
    };
    const multiDay = await integrateRoute(
      points, plan, { samples: still, values: still.map(revValue) },
      async moved => {
        packFetches++;
        for (const m of moved) loadedDays.add(dayOf(m.frame));
        return moved.map(revValue);
      },
      sample => loadedDays.has(dayOf(sample.frame)) ? { hit: true, value: revValue(sample) } : { hit: false }
    );
    expect(packFetches).toBe(1);
    expect(multiDay.samples.at(-1)!.etaMs / HOUR).toBeCloseTo(4.8, 4);

    // 6. Real Unix epoch startMs: multiple segments reaching an exact half-hour boundary cleanly advance into
    //    the entering frame (calm) without tripping a false stall on the expired frame's headwind.
    const epochStart = Date.parse('2026-06-15T12:00:00.000Z');
    const epochPoints = [{ lat: 0, lon: 0 }, { lat: 20_000 / DEG, lon: 0 }];
    const epochLen = cumulativeM(epochPoints)[1]!;
    const epochSpeed = epochLen / 3600;
    const epochFrames: RouteFrame[] = Array.from({ length: 4 }, (_, h) => ({ id: `h${h}`, validMs: epochStart + h * HOUR }));
    // 8 evenly spaced samples -> span boundary between sample 3 and sample 4 sits at exactly epochLen / 2 (= 0.5 h).
    const epochPlan = { startMs: epochStart, speedMps: epochSpeed, minSpacingM: epochLen / 7, perFrame: 16, frames: epochFrames };
    const epochStill = planSamples(epochPoints, epochPlan);
    const epochVal = (s: RouteSample): RouteSampleValues | null => {
      if (!s.frame) return null;
      // Expired h0 has a stalling headwind past midpoint; entering h1 is calm everywhere.
      const stallOnExpired = s.frame === 'h0' && s.atM > epochLen / 2;
      return value({ windMps: stallOnExpired ? epochSpeed : 0, windFromDeg: stallOnExpired ? 0 : null });
    };
    const epochDone = await integrateRoute(
      epochPoints, epochPlan, { samples: epochStill, values: epochStill.map(epochVal) },
      async moved => moved.map(epochVal),
      sample => ({ hit: true, value: epochVal(sample) })
    );
    expect(epochDone.stallAtM).toBeNull();
    expect(epochDone.legSpeedMps[0]).toBeCloseTo(epochSpeed, 6);
    expect(epochDone.samples.at(-1)!.etaMs - epochStart).toBeCloseTo(HOUR, 3);
    expect(epochDone.speedSpans).toHaveLength(1);
  });

  it('colours route map segments from accessible subcloud climb while keeping missing-DEM and hazard overlays (#695)', () => {
    const cell = (v: number, support = 0) => ({ value: v, status: 'valid' as const, support, interpolated: false, surfaceId: 'gfs-native' });
    const zeroStarCloudLow = starReasonCode({ status: 'valid', stars: 0, factor: 'cloud-too-low', checks: 0, flags: 0 })!;

    // 1. Cloud base meets terrain: ground 400 m, dry top 2,400 m, SUPPORT_CUMULUS surface-lcl-msl = 400 m, w* = 2.25 m/s.
    const cloudOnGround = routeSampleValues({ layers: {
      'usable-lift-msl': cell(2400), 'usable-lift-agl': cell(2000),
      'thermal-velocity': cell(2.25, SUPPORT_CUMULUS),
      'surface-lcl-msl': cell(400),
      'star-rating': cell(0), 'star-rating-reason': cell(zeroStarCloudLow)
    } } as never);
    expect(cloudOnGround).toMatchObject({ covered: true, noLift: false, cloudBaseM: 400, wStarMps: 2.25, climbMps: null, hazard: null });
    expect(condition(cloudOnGround, 400)).toBe('low');
    expect(segmentColour(cloudOnGround, condition(cloudOnGround, 400))).toBe(CONDITION_COLOUR.nolift);
    expect(segmentColour(cloudOnGround, condition(cloudOnGround, 400))).not.toBe(CLIMB_BANDS[3].color);
    expect(segmentColour(cloudOnGround, condition(cloudOnGround, 400))).not.toBe(CLIMB_BANDS[0].color);

    // 2. Shallow subcloud cap: climbMps = 0.40 m/s under w* with 2.94 m/s dry peak colours as Zero-sink (#3b82c4).
    const shallowCap = value({ wStarMps: thermalVelocityForNetClimb(2.94), climbMps: 0.40, cloudBaseM: 700 });
    expect(segmentColour(shallowCap, condition(shallowCap, 400))).toBe(CLIMB_BANDS[0].color);
    expect(segmentColour(shallowCap, condition(shallowCap, 400))).toBe(climbBandForNet(0.40)!.color);

    // 3. Missing coverage / hazard-data-missing emit 'none'; unknown DEM (NaN) retains climbBandForNet; night/nolift dashes grey.
    expect(segmentColour(null, 'none')).toBe('none');
    expect(segmentColour(value({ covered: false }), 'none')).toBe('none');
    expect(segmentColour(value({ covered: true, hazard: 'hazard-data-missing', climbMps: 2.5 }), 'none')).toBe('none');
    const goodClimb = value({ climbMps: 2.0 });
    expect(condition(goodClimb, Number.NaN)).toBe('none');
    expect(segmentColour(goodClimb, condition(goodClimb, Number.NaN))).toBe(climbBandForNet(2.0)!.color);
    const postSunset = value({ night: true, climbMps: 2.0 });
    expect(segmentColour(postSunset, condition(postSunset, 400))).toBe(CONDITION_COLOUR.nolift);
    // Nighttime hazard with residual positive climbMps still renders dashed nolift under the red hazard overlay.
    const nightStorm = value({ night: true, hazard: 'storm', climbMps: 2.0 });
    expect(condition(nightStorm, 400)).toBe('hazard');
    expect(segmentColour(nightStorm, condition(nightStorm, 400))).toBe(CONDITION_COLOUR.nolift);
    expect(segmentColour(value({ climbMps: 0 }), 'weak')).toBe(CONDITION_COLOUR.nolift);

    // 4. Uncovered hazard emits 'none' for base climb while hazardRuns still emits its red overlay stretch.
    const uncoveredHazard = value({ covered: false, hazard: 'unknown', climbMps: null });
    expect(segmentColour(uncoveredHazard, condition(uncoveredHazard, 400))).toBe('none');
    expect(hazardRuns([sample(0), sample(10_000)], [goodClimb, uncoveredHazard], 10_000)).toEqual([[5000, 10_000]]);
  });

  it('surfaces sub-hazard rain and wind/gust star-cap advisories in warn tier and preserves monotonicity and precedence (#697)', () => {
    const calm = [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }];
    const two = [sample(0), sample(10_000)];
    expect(CONDITION_COLOUR.advisory).toBe('var(--av-warn)');

    // 1. Rain + low-cloud monotonicity: low-cloud alone rates 'advisory' ('low-cloud'); adding sub-hazard rain transitions to 'advisory' ('rain').
    const lowCloudOnly = value({ liftMslM: 1254, liftAglM: 904, climbMps: 2.0, lowCloud: true });
    expect(condition(lowCloudOnly, 350)).toBe('advisory');
    expect(verdict(two, [lowCloudOnly, lowCloudOnly], [350, 350], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'advisory', factor: 'low-cloud' });

    const rainAlone = value({ liftMslM: 1254, liftAglM: 904, climbMps: 2.0, advisories: ['wet'], weatherCap: 'rain', precipMmHr: 0.8 });
    expect(condition(rainAlone, 350)).toBe('advisory');
    expect(verdict(two, [rainAlone, rainAlone], [350, 350], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'advisory', factor: 'rain' });

    const rainOverLowCloud = value({ ...lowCloudOnly, advisories: ['wet'], weatherCap: 'rain', precipMmHr: 0.8 });
    expect(condition(rainOverLowCloud, 350)).toBe('advisory');
    expect(verdict(two, [rainOverLowCloud, rainOverLowCloud], [350, 350], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'advisory', factor: 'rain' });

    // Retained v12-style sample where rain overwrote factor === 'low-cloud' (lowCloud: false) still rates 'advisory', never 'good'.
    const v12RainOverwrite = value({ liftMslM: 1254, liftAglM: 904, climbMps: 2.0, lowCloud: false, advisories: ['wet'], weatherCap: 'rain', precipMmHr: 0.8 });
    expect(condition(v12RainOverwrite, 350)).toBe('advisory');
    expect(verdict(two, [v12RainOverwrite, v12RainOverwrite], [350, 350], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'advisory', factor: 'rain' });

    // 2. Sub-hazard wind/gust star caps (<= 2★) surface 'advisory' with matching factor.
    for (const factor of ['gusts', 'wind-low', 'wind-aloft'] as const) {
      const capped = value({ liftMslM: 2200, liftAglM: 1700, climbMps: 2.2, weatherCap: factor });
      expect(condition(capped, 500)).toBe('advisory');
      expect(verdict(two, [value(), capped], [500, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'advisory', factor });
    }

    // 3. Precedence: direct hazards > none / nolift / low > unstable (storm-risk / unstable) > advisory (rain > gusts > wind-low > wind-aloft) > weak > good.
    expect(condition(value({ ...rainAlone, hazard: 'rain' }), 350)).toBe('hazard');
    expect(condition(value({ ...rainAlone, hazard: 'gusts' }), 350)).toBe('hazard');
    expect(condition(value({ ...rainAlone, covered: false }), 350)).toBe('none');
    expect(condition(value({ ...rainAlone, hazard: 'hazard-data-missing' }), 350)).toBe('none');
    expect(condition(rainAlone, Number.NaN)).toBe('none');
    expect(condition(value({ ...rainAlone, noLift: true, liftMslM: null }), 350)).toBe('nolift');
    expect(condition(rainAlone, 900)).toBe('low');
    expect(condition(value({ ...rainAlone, advisories: ['unstable', 'storm-risk', 'wet'] }), 350)).toBe('unstable');
    expect(verdict(two, [rainAlone, value({ advisories: ['unstable', 'storm-risk'] })], [350, 350], calm, 10_000, 20 / 3.6))
      .toEqual({ kind: 'unstable', advisory: 'storm-risk' });
    expect(verdict(two, [value({ weatherCap: 'wind-aloft' }), value({ weatherCap: 'gusts' })], [350, 350], calm, 10_000, 20 / 3.6))
      .toEqual({ kind: 'advisory', factor: 'gusts' });
    expect(verdict(two, [value({ weatherCap: 'gusts' }), rainAlone], [350, 350], calm, 10_000, 20 / 3.6))
      .toEqual({ kind: 'advisory', factor: 'rain' });

    // Excluded ('none') sample carrying rain must not elevate a gusts-only advisory verdict.
    expect(verdict(two, [value({ weatherCap: 'gusts' }), value({ ...rainAlone, covered: false })], [350, 350], calm, 10_000, 20 / 3.6))
      .toEqual({ kind: 'advisory', factor: 'gusts' });

    // 4. Spreading-out (overdeveloped: true) surfaces 'weak'.
    expect(condition(value({ liftMslM: 2200, climbMps: 2.2, overdeveloped: true }), 500)).toBe('weak');
  });

  it('feeds active parent-model hazard warnings and incomplete hazard checks into route verdicts (#862)', () => {
    const calm = [{ along: 0, cross: 0, towardDeg: 0, speedMps: 0 }];
    const two = [sample(0), sample(10_000)];
    const flatLine: GroundLine = { groundAt: [0, 10_000], ground: [500, 500], cumulative: [0, 10_000], turnpointGround: [500, 500] };
    const clearVals = [value(), value()];
    const gustAssessment = {
      status: 'hazard' as const, stars: null, factor: 'gusts' as const, limit: 'gusts' as const,
      hazards: [{ id: 'gusts' as const }], advisories: [], missing: [], windChecks: 'read' as const, lowCloud: false, boundaryIncomplete: false, hazardInputs: 'read' as const,
      gust: { state: 'value' as const, kmh: 37 }, rain: { state: 'value' as const, mmPerHour: 0 },
      cape: { state: 'value' as const, jkg: 50 }, stormLevel: { kind: 'level' as const, level: 0 as const }
    };
    const parentWarn = { model: 'RRFS', state: 'warning' as const, assessment: gustAssessment };
    const parentClear = { model: 'RRFS', state: 'clear' as const, assessment: null };
    const parentUnknown = { model: 'RRFS', state: 'unknown' as const, assessment: null };

    // Active parent gust warning overrides calm child ceiling with a parent-hazard verdict.
    expect(routeVerdict(two, clearVals, [500, 500], calm, 10_000, 20 / 3.6, crux(flatLine, two, clearVals), undefined, [parentClear, parentWarn]))
      .toEqual({ kind: 'parent-hazard', model: 'RRFS', factor: 'gusts' });
    // Child hazard still outranks parent warning.
    expect(routeVerdict(two, [value({ hazard: 'storm' }), value()], [500, 500], calm, 10_000, 20 / 3.6, crux(flatLine, two, clearVals), undefined, [parentWarn, parentWarn]))
      .toEqual({ kind: 'hazard', factor: 'storm' });
    // Clear or unknown parent readings leave a fully checked child ceiling intact.
    expect(routeVerdict(two, clearVals, [500, 500], calm, 10_000, 20 / 3.6, crux(flatLine, two, clearVals), undefined, [parentClear, parentUnknown]))
      .toEqual({ kind: 'ceiling', m: 2000, cloudBase: false });
    // Unreached parent warnings (etaMs: Infinity) do not override the reached route or paint hazardRuns.
    const stalled = [sample(0), { ...sample(10_000), etaMs: Infinity }];
    expect(routeVerdict(stalled, clearVals, [500, 500], calm, 10_000, 20 / 3.6, crux(flatLine, stalled, clearVals), undefined, [parentClear, parentWarn]))
      .toEqual({ kind: 'ceiling', m: 2000, cloudBase: false });
    expect(hazardRuns(stalled, clearVals, 10_000, undefined, [parentClear, parentWarn])).toEqual([]);
    expect(hazardRuns(two, clearVals, 10_000, undefined, [parentClear, parentWarn])).toEqual([[5000, 10_000]]);

    // Partial/unchecked hazard inputs (e.g. packed inputs omitting gust/CAPE) never produce an unqualified ceiling verdict.
    const packed = [value({ hazardChecksIncomplete: true }), value({ hazardChecksIncomplete: true })];
    expect(verdict(two, packed, [500, 500], calm, 10_000, 20 / 3.6)).toEqual({ kind: 'unchecked', m: 2000 });
    // Direct hazards, advisories, and weak lift still surface ahead of unchecked.
    expect(verdict(two, [value({ hazardChecksIncomplete: true }), value({ hazard: 'storm' })], [500, 500], calm, 10_000, 20 / 3.6))
      .toEqual({ kind: 'hazard', factor: 'storm' });
    expect(verdict(two, [value({ hazardChecksIncomplete: true, weatherCap: 'rain' }), value({ hazardChecksIncomplete: true })], [500, 500], calm, 10_000, 20 / 3.6))
      .toEqual({ kind: 'advisory', factor: 'rain' });
  });
});
