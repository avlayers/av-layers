import { isHazard, usableCeilingM, type RouteSampleValues, type RouteWeatherCap } from '../client-route.ts';
import { windFromComponents } from '../client-view.ts';
import { KPH_PER_MPS, CLIMB_BANDS, pilotCeiling } from '@av/contracts/units';
import type { StarFactor } from '@av/soaring';
import { StrongestHazard } from './hazards.ts';
import { alongTrackMps, bearingDeg, cumulativeM, frameIntervals, nearestFrame, SPAN_EPS_M, TIME_EPS_MS, type FrameInterval, type RouteFrame, type RouteSample, type SpeedMode, type SpeedSpan, type Turnpoint } from './model.ts';
import type { RouteHazardSpan } from './hazards.ts';
import type { ParentReading } from './parent.ts';

/** What a pilot meets at one sample: a hazard, no lift, a ceiling close to the ground, unstable air, a rain/wind advisory, weak lift, workable lift, or no data. */
export type Condition = 'hazard' | 'nolift' | 'low' | 'unstable' | 'advisory' | 'weak' | 'good' | 'none';

/** A ceiling closer to the ground than this leaves little room to work a thermal. */
const LOW_CLEARANCE_M = 500;
/** Net climb under the Windgram's light band is weak. */
const WEAK_CLIMB_MPS = CLIMB_BANDS[1].minMps;
/** A leg whose wind costs more than this share of the cruise speed (at least 8 km/h) is worth naming. */
const SLOW_SHARE = 0.5, SLOW_MIN_MPS = 8 / KPH_PER_MPS;

const RAD = Math.PI / 180;

/** The conditions, worst first. */
export const CONDITIONS: readonly Condition[] = ['hazard', 'nolift', 'low', 'unstable', 'advisory', 'weak', 'good', 'none'];

/** Whether a sample carries an instability advisory (`storm-risk` or `unstable`, distinct from a direct hazard). */
const hasInstabilityAdvisory = (value: RouteSampleValues | null | undefined): boolean =>
  !!value?.advisories?.some(advisory => advisory === 'storm-risk' || advisory === 'unstable');

/** Sub-hazard weather, wind, or corroborated low-cloud advisory factor surfaced on a route. */
type RouteAdvisoryFactor = RouteWeatherCap | 'low-cloud';

/** Sub-hazard rain, wind/gust, or low-cloud advisory on a sample (`rain` / `wet` before wind caps, then `low-cloud`), or null. */
const weatherAdvisory = (value: RouteSampleValues | null | undefined): RouteAdvisoryFactor | null => {
  if (!value) return null;
  if (value.weatherCap === 'rain' || value.advisories?.includes('wet')) return 'rain';
  if (value.weatherCap) return value.weatherCap;
  return value.lowCloud ? 'low-cloud' : null;
};

const WEATHER_ADVISORY_ORDER: readonly RouteAdvisoryFactor[] = ['rain', 'gusts', 'wind-low', 'wind-aloft', 'low-cloud'];

/**
 * The condition at one sample whose ceiling must clear `groundM` (m MSL): NaN is ground unknown there, which leaves
 * the clearance unknown; null clears nothing (the goal).
 */
export function condition(value: RouteSampleValues | null | undefined, groundM: number | null): Condition {
  if (isHazard(value)) return 'hazard';
  if (!value?.covered || value.hazard === 'hazard-data-missing') return 'none';
  if (value.noLift || value.night) return 'nolift';
  if (groundM !== null && !Number.isFinite(groundM)) return 'none';
  const ceiling = usableCeilingM(value);
  if (ceiling !== null && groundM !== null && ceiling - groundM < LOW_CLEARANCE_M) return 'low';
  if (hasInstabilityAdvisory(value)) return 'unstable';
  if (weatherAdvisory(value) !== null) return 'advisory';
  // A spreading-out sky shades the ground and weakens thermals.
  if (value.overdeveloped) return 'weak';
  return value.climbMps === null || value.climbMps < WEAK_CLIMB_MPS ? 'weak' : 'good';
}

/** Ground (m MSL, NaN unknown) nearest `atM` on a profile's ground line. */
export function groundNear(groundAt: readonly number[], ground: ArrayLike<number>, atM: number): number {
  const length = groundAt.at(-1) ?? 0;
  if (!groundAt.length) return NaN;
  const i = Math.min(groundAt.length - 1, Math.max(0, Math.round(atM / (length || 1) * (groundAt.length - 1))));
  return ground[i] ?? NaN;
}

/** One height of ground (m MSL, NaN unknown) from `fromM` to `toM` metres along a route. */
export interface GroundStretch { readonly fromM: number; readonly toM: number; readonly m: number }

/** The ground along a route: the evenly spaced line and the turnpoints (m MSL, NaN unknown). */
export interface GroundLine {
  /** The ground crossed in the final half-spacing before the landing, in order (m MSL, NaN unknown). */
  readonly approach?: readonly GroundStretch[];
  readonly groundAt: readonly number[];
  readonly ground: ArrayLike<number>;
  readonly cumulative: readonly number[];
  readonly turnpointGround: readonly number[];
}

/**
 * Highest ground (m MSL) over the span and its bounding samples; NaN when any required height is missing.
 * `landingM` exempts only the landing point.
 */
export function groundOver(line: GroundLine, startM: number, endM: number, landingM?: number): number {
  const { groundAt, ground } = line, last = groundAt.length - 1, step = (groundAt.at(-1) ?? 0) / Math.max(1, last);
  let high = -Infinity, complete = last >= 0;
  const take = (m: number | undefined, atM: number) => {
    if (landingM !== undefined && atM >= landingM) return;
    if (m === undefined || !Number.isFinite(m)) complete = false; else high = Math.max(high, m);
  };
  if (last >= 0) for (let i = Math.max(0, Math.floor(startM / (step || 1))); i <= Math.min(last, Math.ceil(endM / (step || 1))); i++) take(ground[i], groundAt[i]!);
  for (const { fromM, toM, m } of line.approach ?? []) if (toM >= startM && fromM <= endM) take(m, fromM);
  line.cumulative.forEach((atM, i) => { if (atM >= startM && atM <= endM) take(line.turnpointGround[i], atM); });
  return !complete || high === -Infinity ? NaN : high;
}

/** Each sample's span: halfway to its neighbours, the ends running to the route's. */
function sampleSpans(atM: readonly number[], lengthM: number): [number, number][] {
  return atM.map((at, i) => [i === 0 ? 0 : (atM[i - 1]! + at) / 2, i === atM.length - 1 ? lengthM : (at + atM[i + 1]!) / 2]);
}

/**
 * Ground each sample's ceiling must clear over its full span, with only the landing point exempt.
 */
export function clearedGround(line: GroundLine, atM: readonly number[]): (number | null)[] {
  const length = line.cumulative.at(-1) ?? 0;
  return sampleSpans(atM, length).map(([start, end]) => start === end && end === length ? null : groundOver(line, start, end, length));
}

/** Where the ceiling comes closest to the ground: the place, its ground (m MSL), the room (negative where the ground stands above the ceiling) and whether the chart draws a ceiling line there. */
interface Crux { readonly atM: number; readonly groundM: number; readonly clearanceM: number; readonly drawn: boolean }

/**
 * The least room under the ceiling over every known ground point and turnpoint short of the landing: the line the
 * chart draws, straight between the samples' usable ceilings, and beside a sample without lift, where no line is
 * drawn, the neighbour's ceiling held to halfway.
 */
export function crux(line: GroundLine, samples: readonly RouteSample[], values: readonly (RouteSampleValues | null | undefined)[]): Crux | null {
  // Suppress verified clear-air clearance on corroborated low-cloud columns.
  const length = line.cumulative.at(-1) ?? 0, tops = values.map(value => value?.lowCloud ? null : usableCeilingM(value));
  let least: Crux | null = null, b = 0;
  const take = (atM: number, groundM: number | undefined) => {
    if (groundM === undefined || !Number.isFinite(groundM) || atM >= length || !samples.length) return;
    while (b < samples.length - 1 && samples[b]!.atM < atM) b++;
    // The stretch over this ground; before the first sample, the first stretch.
    let z = Math.max(b, Math.min(1, samples.length - 1));
    // On a sample where the line starts, the stretch after it.
    if (z < samples.length - 1 && samples[z]!.atM === atM && tops[z - 1] == null) z++;
    const a = Math.max(0, z - 1), from = samples[a]!.atM, to = samples[z]!.atM, low = tops[a], high = tops[z], drawn = low != null && high != null && to > from;
    const top = drawn ? low + (high - low) * Math.min(1, Math.max(0, (atM - from) / (to - from))) : atM - from <= to - atM ? low : high;
    if (top != null && (!least || top - groundM < least.clearanceM)) least = { atM, groundM, clearanceM: top - groundM, drawn };
  };
  line.groundAt.forEach((atM, i) => take(atM, line.ground[i]));
  b = 0;
  for (const { fromM, toM, m } of line.approach ?? []) { take(fromM, m); take(toM, m); }
  b = 0;
  line.cumulative.forEach((atM, i) => take(atM, line.turnpointGround[i]));
  return least;
}

/**
 * One leg's boundary-layer wind, each sample weighted by the distance its span covers on the leg: the mean along-track
 * part (positive tailwind), the root-mean-square cross-track part (unsigned, so winds from either side do not cancel),
 * the mean vector (the map's arrow), or nulls without data. `parts` holds each sample's along and cross parts and its
 * distance (m); without them the leg's wind is taken as uniform at `along` and `cross`.
 */
export interface LegWind {
  readonly along: number | null;
  readonly cross: number | null;
  readonly towardDeg: number | null;
  readonly speedMps: number | null;
  readonly parts?: readonly (readonly [alongMps: number, crossMps: number, m: number])[];
  /** Route-distance bounds `[startM, endM]` for each entry in `parts` when built from samples. */
  readonly partBounds?: readonly (readonly [startM: number, endM: number])[];
}

function windOnCourse(value: RouteSampleValues | null | undefined, course: number) {
  const speed = value?.windMps;
  if (speed == null) return null;
  if (!speed) return { along: 0, cross: 0, u: 0, v: 0 };
  const from = value?.windFromDeg;
  if (from == null) return null;
  return {
    along: alongTrackMps(speed, from, course), cross: -speed * Math.sin((from - course) * RAD),
    u: -speed * Math.sin(from * RAD), v: -speed * Math.cos(from * RAD)
  };
}

const emptyLeg = () => ({
  parts: [] as [number, number, number][], partBounds: [] as [number, number][],
  along: 0, cross: 0, total: 0, u: 0, v: 0, dtSec: 0, distM: 0
});

function addWind(stat: ReturnType<typeof emptyLeg>, wind: NonNullable<ReturnType<typeof windOnCourse>>, start: number, end: number, m = end - start) {
  stat.parts.push([wind.along, wind.cross, m]);
  stat.partBounds.push([start, end]);
  stat.along += wind.along * m;
  stat.cross += wind.cross * wind.cross * m;
  stat.u += wind.u * m;
  stat.v += wind.v * m;
  stat.total += m;
}

function legWind({ total, u, v, along, cross, parts, partBounds }: ReturnType<typeof emptyLeg>): LegWind {
  if (!total) return { along: null, cross: null, towardDeg: null, speedMps: null };
  const mean = windFromComponents(u / total, v / total);
  return {
    along: along / total, cross: Math.sqrt(cross / total),
    towardDeg: mean.directionDeg === null ? null : (mean.directionDeg + 180) % 360,
    speedMps: mean.speedMps, parts, partBounds
  };
}

export function legWinds(points: readonly Turnpoint[], samples: readonly RouteSample[], values: readonly (RouteSampleValues | null)[]): LegWind[] {
  const cumulative = cumulativeM(points), spans = sampleSpans(samples.map(sample => sample.atM), cumulative.at(-1) ?? 0);
  return points.slice(1).map((to, leg) => {
    const course = bearingDeg(points[leg]!, to), stat = emptyLeg();
    spans.forEach(([start, end], i) => {
      const from = Math.max(start, cumulative[leg]!), until = Math.min(end, cumulative[leg + 1]!);
      if (until <= from) return;
      const wind = windOnCourse(values[i], course);
      if (wind) addWind(stat, wind, from, until);
    });
    return legWind(stat);
  });
}

/** The planner treats ground speeds at or below this threshold (m/s) as no forward progress. */
const NO_PROGRESS_MPS = 1;

/**
 * Ground speed by the wind triangle: the pilot crabs into the crosswind, keeping `√(S² − Vc²)` of the airspeed on
 * the course, and the wind along it adds to that. The planner returns null when the crosswind magnitude
 * reaches the airspeed or along-track ground speed falls to `NO_PROGRESS_MPS` or less.
 */
export function groundSpeedMps(speedMps: number, alongMps: number | null, crossMps: number | null = null): number | null {
  const cross = crossMps ?? 0;
  if (Math.abs(cross) >= speedMps) return null;
  const speed = Math.sqrt(speedMps * speedMps - cross * cross) + (alongMps ?? 0);
  return speed > NO_PROGRESS_MPS ? speed : null;
}

/** A leg's parts; without samples, its wind taken as uniform. */
const partsOf = (leg: LegWind): NonNullable<LegWind['parts']> => leg.parts ?? [[leg.along ?? 0, leg.cross ?? 0, 1]];

/**
 * A leg's ground speed at airspeed `speedMps` in its wind; null where it makes no progress. Each sample's stretch is
 * flown at its own ground speed, so the leg's is their distance-weighted harmonic mean (its length over its time),
 * and one stretch with no progress stops the leg.
 */
export function legSpeed(leg: LegWind, speedMps: number): number | null {
  let m = 0, s = 0;
  for (const [along, cross, length] of partsOf(leg)) {
    const speed = groundSpeedMps(speedMps, along, cross);
    if (speed === null) return null;
    m += length; s += length / speed;
  }
  return m / s;
}

const CAUSAL_EPS = 1e-9;
/** Cap on async pack fetches during causal integration so crossing into unloaded solar-day packs stays bounded. */
const MAX_CAUSAL_PACK_FETCHES = 32;

const GROUND_PACE_SPREAD = 0.2;
/** Early and late arrival instants (ms) around a ground-average duration (±20% pace band). */
export function groundArrivalRangeMs(startMs: number, durationMs: number): [number, number] {
  return [startMs + durationMs / (1 + GROUND_PACE_SPREAD), startMs + durationMs / (1 - GROUND_PACE_SPREAD)];
}

/** Active frame support interval `(t, endMs]` for forward causal integration at instant `t`. */
function activeInterval(intervals: readonly FrameInterval[], t: number): { readonly frame: string | null; readonly endMs: number } {
  for (const iv of intervals) {
    if (iv.endMs <= t + TIME_EPS_MS) continue;
    if (t < iv.startMs - TIME_EPS_MS) return { frame: null, endMs: iv.startMs };
    return { frame: iv.id, endMs: iv.endMs };
  }
  return { frame: null, endMs: Infinity };
}

/** Result of causally integrating a route forward from `(atM = 0, etaMs = startMs)` to `length`. */
interface CausalRouteResult {
  readonly unforecastM: number;
  /** From here on a computed airspeed ETA relies on at least one assumed wind. */
  readonly unforecastFromM: number | null;
  readonly legs: LegWind[];
  readonly legSpeedMps: (number | null)[];
  readonly speedSpans: SpeedSpan[];
  readonly blockedAtM: number | null;
  readonly blockedFrame: string | null;
  readonly samples: RouteSample[];
  readonly values: (RouteSampleValues | null)[];
  readonly unreached: (RouteSampleValues | null)[];
}

interface SpatialSegment { readonly startM: number; readonly endM: number; readonly sampleIndex: number; readonly leg: number }

function createCausalState(
  points: readonly Turnpoint[],
  plan: FlightPlan,
  stillSamples: readonly RouteSample[]
) {
  const cumulative = cumulativeM(points), length = cumulative.at(-1) ?? 0;
  const spans = sampleSpans(stillSamples.map(sample => sample.atM), length);
  const courses = points.slice(1).map((to, leg) => bearingDeg(points[leg]!, to));
  const intervals = frameIntervals(plan.frames);
  const segments: SpatialSegment[] = [];
  for (let leg = 0; leg < courses.length; leg++) {
    const legStart = cumulative[leg]!, legEnd = cumulative[leg + 1]!;
    if (legEnd <= legStart + CAUSAL_EPS) continue;
    for (let i = 0; i < spans.length; i++) {
      const [s0, s1] = spans[i]!;
      const startM = Math.max(s0, legStart), endM = Math.min(s1, legEnd);
      if (endM > startM + CAUSAL_EPS) segments.push({ startM, endM, sampleIndex: i, leg });
    }
  }
  const speedSpans: SpeedSpan[] = [];
  const pushSpan = (startM: number, endM: number, speedMps: number | null) => {
    if (endM <= startM + CAUSAL_EPS) return;
    const last = speedSpans.at(-1);
    if (last && last.speedMps === speedMps && Math.abs(last.endM - startM) <= CAUSAL_EPS) {
      speedSpans[speedSpans.length - 1] = { startM: last.startM, endM, speedMps };
    } else {
      speedSpans.push({ startM, endM, speedMps });
    }
  };
  return {
    cumulative, length, courses, intervals, segments, groundMode: plan.speedMode === 'ground',
    legStats: courses.map(emptyLeg),
    samples: stillSamples.map(sample => ({ ...sample, etaMs: Infinity, frame: null as string | null })),
    values: stillSamples.map((): RouteSampleValues | null => null),
    speedSpans, pushSpan,
    x: 0, elapsedMs: Math.max(0, plan.launchDwellMs ?? 0), nextSample: 1, unforecastM: 0, unforecastFromM: null as number | null,
    blocked: false, blockedX: Infinity, blockedMs: Infinity, blockedFrame: null as string | null, blockedLeg: -1,
    maxSteps: (segments.length + intervals.length + 2) * 4, steps: 0
  };
}

type CausalState = ReturnType<typeof createCausalState>;

function stepCausal(
  state: CausalState,
  plan: { readonly startMs: number; readonly speedMps: number; readonly legSpeedsMps?: readonly number[] },
  seg: SpatialSegment,
  wind: ReturnType<typeof windOnCourse>,
  frame: string | null,
  endMs: number
): { readonly blocked: true } | { readonly blocked: false; readonly v: number; readonly x1: number; readonly nextElapsedMs: number } {
  const t = plan.startMs + state.elapsedMs, stat = state.legStats[seg.leg]!;
  const legV = plan.legSpeedsMps?.[seg.leg];
  const v = legV !== undefined && Number.isFinite(legV) && legV > 0
    ? legV
    : state.groundMode ? plan.speedMps : wind ? groundSpeedMps(plan.speedMps, wind.along, wind.cross) : plan.speedMps;
  if (v === null) {
    addWind(stat, wind!, state.x, seg.endM, Math.max(1, seg.endM - state.x));
    state.blocked = true; state.blockedX = state.x; state.blockedMs = t; state.blockedFrame = frame; state.blockedLeg = seg.leg;
    state.pushSpan(state.x, state.cumulative[seg.leg + 1]!, null);
    for (let k = seg.leg + 1; k < state.courses.length; k++) state.pushSpan(state.cumulative[k]!, state.cumulative[k + 1]!, null);
    return { blocked: true };
  }
  const distToSegEnd = seg.endM - state.x, dtRemainMs = endMs - t;
  const distToFrameEnd = Number.isFinite(dtRemainMs) ? (dtRemainMs / 1000) * v : Infinity;
  let dx: number, dtSec: number, x1: number, nextElapsedMs: number;
  if (distToSegEnd <= distToFrameEnd + CAUSAL_EPS) {
    dx = distToSegEnd; dtSec = dx / v; x1 = seg.endM; nextElapsedMs = state.elapsedMs + dtSec * 1000;
  } else {
    dx = distToFrameEnd; dtSec = dtRemainMs / 1000; x1 = state.x + dx; nextElapsedMs = endMs - plan.startMs;
  }
  state.pushSpan(state.x, x1, v);
  stat.distM += dx; stat.dtSec += dtSec;
  if (wind) addWind(stat, wind, state.x, x1, dx);
  else {
    state.unforecastFromM ??= state.x;
    state.unforecastM += dx;
  }
  return { blocked: false, v, x1, nextElapsedMs };
}

function finishCausal(state: CausalState, speedMps: number, unreached: (RouteSampleValues | null)[]): CausalRouteResult {
  const legs = state.legStats.map(legWind);
  const wholeLegBlocked = state.blocked && state.blockedX <= state.cumulative[state.blockedLeg]! + CAUSAL_EPS;
  const legSpeedMps: (number | null)[] = state.legStats.map((stat, leg) => {
    if (state.blocked && leg > state.blockedLeg) return null;
    if (state.blocked && leg === state.blockedLeg) return wholeLegBlocked ? null : stat.dtSec > 0 ? stat.distM / stat.dtSec : null;
    return stat.dtSec > 0 ? stat.distM / stat.dtSec : speedMps;
  });
  return {
    legs, legSpeedMps, unforecastFromM: state.unforecastFromM, speedSpans: state.speedSpans, blockedAtM: state.blocked && !wholeLegBlocked ? state.blockedX : null,
    blockedFrame: state.blocked ? state.blockedFrame : null,
    samples: state.samples, values: state.values, unreached, unforecastM: state.unforecastM
  };
}

const EMPTY_CAUSAL: CausalRouteResult = { unforecastM: 0, unforecastFromM: null, legs: [], legSpeedMps: [], speedSpans: [], blockedAtM: null, blockedFrame: null, samples: [], values: [], unreached: [] };

type CausalQuery = readonly [index: number, frame: string | null, etaMs: number];

function* marchCausal(
  state: CausalState,
  plan: FlightPlan,
  stillSamples: readonly RouteSample[]
): Generator<CausalQuery, void, RouteSampleValues | null> {
  const frame0 = nearestFrame(plan.frames, plan.startMs);
  state.samples[0] = { ...stillSamples[0]!, etaMs: plan.startMs, frame: frame0 };
  state.values[0] = yield [0, frame0, plan.startMs];
  for (const seg of state.segments) {
    if (state.x < seg.startM - CAUSAL_EPS) state.x = seg.startM;
    while (state.x < seg.endM - CAUSAL_EPS && state.steps++ < state.maxSteps) {
      const t = plan.startMs + state.elapsedMs, { frame, endMs } = activeInterval(state.intervals, t);
      const step = stepCausal(state, plan, seg, windOnCourse(yield [seg.sampleIndex, frame, t], state.courses[seg.leg]!), frame, endMs);
      if (step.blocked) return;
      while (state.nextSample < stillSamples.length && stillSamples[state.nextSample]!.atM <= step.x1 + CAUSAL_EPS) {
        const atM = stillSamples[state.nextSample]!.atM;
        const etaMs = plan.startMs + state.elapsedMs + Math.max(0, atM - state.x) / step.v * 1000;
        const sFrame = nearestFrame(plan.frames, etaMs);
        state.samples[state.nextSample] = { ...stillSamples[state.nextSample]!, etaMs, frame: sFrame };
        state.values[state.nextSample] = yield [state.nextSample, sFrame, etaMs];
        state.nextSample++;
      }
      state.x = step.x1; state.elapsedMs = step.nextElapsedMs;
    }
  }
}

type FlightPlan = {
  readonly startMs: number;
  readonly speedMps: number;
  readonly frames: readonly RouteFrame[];
  readonly speedMode?: SpeedMode;
  readonly legSpeedsMps?: readonly number[];
  readonly launchDwellMs?: number;
};

type Column = RouteSampleValues | null;
type CachedReading = (sample: RouteSample) => { readonly hit: true; readonly value: Column } | { readonly hit: false };

/** Walk cached columns synchronously. Yield only missing packs, in the order the wind makes them necessary. */
function* fly(
  points: readonly Turnpoint[], plan: FlightPlan, samples: readonly RouteSample[], readSync?: CachedReading, initial?: readonly Column[]
): Generator<RouteSample[], CausalRouteResult, readonly Column[]> {
  if (points.length < 2 || !samples.length) return EMPTY_CAUSAL;
  const state = createCausalState(points, plan, samples);
  if (state.length <= 0) return EMPTY_CAUSAL;

  const cache = new Map<string, Column>();
  if (initial) samples.forEach((s, i) => { if (s.frame) cache.set(`${i}|${s.frame}`, initial[i] ?? null); });
  let remaining = readSync ? MAX_CAUSAL_PACK_FETCHES : samples.length + state.intervals.length + 16;
  const lookup = (i: number, frame: string | null, etaMs: number) => {
    if (!frame) return null;
    const key = `${i}|${frame}`;
    const cached = cache.get(key);
    if (cached !== undefined) return cached;
    const sample = { ...samples[i]!, etaMs, frame };
    const hit = readSync?.(sample);
    if (!hit?.hit) return { key, sample };
    cache.set(key, hit.value);
    return hit.value;
  };

  const march = marchCausal(state, plan, samples);
  let next = march.next();
  while (!next.done) {
    const found = lookup(...next.value);
    if (found && 'sample' in found) {
      const [value = null] = remaining-- > 0 ? yield [found.sample] : [];
      cache.set(found.key, value);
      next = march.next(value);
    } else next = march.next(found);
  }

  // The selected flight also draws unreached columns at their still-air times.
  const unreached: Column[] = samples.map(() => null);
  if (initial && state.blocked) {
    const indices: number[] = [], missing: RouteSample[] = [];
    for (const [i, sample] of samples.entries()) {
      if (Number.isFinite(state.samples[i]!.etaMs)) continue;
      const raw = state.blockedMs + Math.max(0, sample.atM - state.blockedX) / plan.speedMps * 1000;
      const eta = Math.abs(raw - sample.etaMs) < 1 ? sample.etaMs : raw;
      const found = lookup(i, nearestFrame(plan.frames, eta), eta);
      if (found && 'sample' in found) { indices.push(i); missing.push(found.sample); }
      else unreached[i] = found;
    }
    if (missing.length && remaining > 0) {
      const fresh = yield missing;
      indices.forEach((i, k) => { unreached[i] = fresh[k] ?? null; });
    }
  }
  return finishCausal(state, plan.speedMps, unreached);
}

/** Integrate across sample, turnpoint and frame boundaries, fetching only unloaded shifted frames. */
export async function integrateRoute(
  points: readonly Turnpoint[], plan: FlightPlan, still: { readonly samples: readonly RouteSample[]; readonly values: readonly Column[] },
  again: (samples: RouteSample[]) => Promise<readonly Column[]>, readSync?: CachedReading
): Promise<CausalRouteResult> {
  const flight = fly(points, plan, still.samples, readSync, still.values);
  let next = flight.next();
  while (!next.done) next = flight.next(await again(next.value));
  return next.value;
}

/** A sensitivity preview stops at the first missing pack. */
export function integrateRouteSync(
  points: readonly Turnpoint[], plan: FlightPlan, stillSamples: readonly RouteSample[], readSync: CachedReading
): CausalRouteResult | null {
  const next = fly(points, plan, stillSamples, readSync).next();
  return next.done ? next.value : null;
}

/** The one thing the head says about a route, worst first. */
export type Verdict =
  | { readonly kind: 'hazard'; readonly factor: StarFactor | 'unknown' }
  /** Active hazard warning on the forcing parent model along a reached stretch of the route. */
  | { readonly kind: 'parent-hazard'; readonly model: string; readonly factor: StarFactor | 'unknown' }
  /**
   * Negative along-track wind (m/s) where the pilot loses the most time against still air.
   * A stretch where wind blocks progress takes precedence.
   */
  | { readonly kind: 'headwind'; readonly leg: number; readonly mps: number }
  /**
   * Total wind speed (m/s) on the costliest stretch when crabbing accounts for most of the delay.
   */
  | { readonly kind: 'crosswind'; readonly leg: number; readonly mps: number }
  /** Zero-rain convective instability (`storm-risk` or `unstable` advisory), distinct from a direct storm hazard. */
  | { readonly kind: 'unstable'; readonly advisory: 'storm-risk' | 'unstable' }
  /** Sub-hazard rain, wind/gust, or low-cloud advisory, distinct from a direct hazard. */
  | { readonly kind: 'advisory'; readonly factor: RouteAdvisoryFactor }
  | { readonly kind: 'nolift' | 'weak' | 'none' }
  /**
   * The least room between ceiling and ground, m (negative where the ground stands above the ceiling), as the chart's
   * crux shows it; null where the crux keeps the usual room and only a stretch's own ceiling comes close.
   */
  | { readonly kind: 'low'; readonly clearanceM: number | null }
  /** The forecast and ground cover only `coveredM` of the route. */
  | { readonly kind: 'partial'; readonly coveredM: number }
  /** Covered lift where `checkedHour` is not `'clear'` (e.g. packed inputs omitting gust/CAPE). */
  | { readonly kind: 'unchecked'; readonly m: number | null }
  /** The lowest ceiling; `cloudBase` when cloud base sets it. */
  | { readonly kind: 'ceiling'; readonly m: number; readonly cloudBase: boolean };

/** Strongest hazard factor carried by an active parent-model warning, or null when not warning. */
export function parentHazard(reading: Pick<ParentReading, 'state' | 'assessment'> | undefined): StarFactor | 'unknown' | null {
  if (!reading || reading.state !== 'warning') return null;
  const hour = reading.assessment;
  if (!hour) return 'unknown';
  const first = hour.hazards[0]?.id;
  if (first) return first === 'storm-ring' ? 'storm-nearby' : first;
  return hour.status === 'hazard' ? hour.factor ?? 'unknown' : 'unknown';
}

/** Strongest active parent-model warning per forecast frame (excluding `hazard-data-missing`). */
export function warnedParentByFrame(
  samples: readonly RouteSample[],
  parent?: readonly (ParentReading | undefined)[]
): Map<string, ParentReading> {
  const byFrame = new Map<string, ParentReading>();
  if (!parent?.length) return byFrame;
  const bestByFrame = new Map<string, StrongestHazard>();
  samples.forEach((sample, i) => {
    if (!sample.frame || !Number.isFinite(sample.etaMs)) return;
    const reading = parent[i];
    const factor = parentHazard(reading);
    if (!factor || factor === 'hazard-data-missing') return;
    let best = bestByFrame.get(sample.frame);
    if (!best) { best = new StrongestHazard(); bestByFrame.set(sample.frame, best); }
    const prev = best.hazard;
    best.add(factor, sample.atM);
    if (best.hazard !== prev || !byFrame.has(sample.frame)) byFrame.set(sample.frame, reading!);
  });
  return byFrame;
}

/** A no-lift stretch shorter than this share of the route (and 2 km) is a valley or a lake, too short to name. */
const NAMED_SHARE = 0.1, NAMED_MIN_M = 2000;

/**
 * Pick one verdict for the route. A known hazard in a reached sample, crossed cell or parent model
 * takes priority over gaps elsewhere. `groundM` is the terrain each sample must clear (`clearedGround`).
 * A null line evaluates weather alone and leaves terrain clearance unassessed.
 */
export function verdict(
  samples: readonly RouteSample[],
  values: readonly (RouteSampleValues | null)[],
  groundM: readonly (number | null)[] | null,
  legs: readonly LegWind[],
  lengthM: number,
  speedMps: number,
  least: Crux | null,
  hazardSpans?: readonly RouteHazardSpan[],
  parent?: readonly (Pick<ParentReading, 'model' | 'state' | 'assessment'> | undefined)[],
  speedMode: SpeedMode = 'air',
  crossedChecksIncomplete = false
): Verdict {
  const best = new StrongestHazard();
  samples.forEach((sample, i) => {
    if (Number.isFinite(sample.etaMs)) best.add(values[i]?.hazard, sample.atM);
  });
  for (const item of hazardSpans ?? []) best.add(item.hazard, item.startM);
  if (best.hazard && best.hazard !== 'hazard-data-missing') return { kind: 'hazard', factor: best.hazard };
  if (parent?.length) {
    const parentBest = new StrongestHazard();
    let parentModel = '';
    samples.forEach((sample, i) => {
      if (!Number.isFinite(sample.etaMs)) return;
      const reading = parent[i];
      const factor = parentHazard(reading);
      if (!factor) return;
      const prev = parentBest.hazard;
      parentBest.add(factor, sample.atM);
      if (parentBest.hazard !== prev || !parentModel) parentModel = reading!.model;
    });
    if (parentBest.hazard && parentBest.hazard !== 'hazard-data-missing') {
      return { kind: 'parent-hazard', model: parentModel, factor: parentBest.hazard };
    }
  }
  const span: Record<Condition, number> = { hazard: 0, nolift: 0, low: 0, unstable: 0, advisory: 0, weak: 0, good: 0, none: 0 };
  const sampleConditions = values.map((value, i) => condition(value, groundM === null ? null : groundM[i] === undefined ? NaN : groundM[i]!));
  const runs = conditionRuns(samples, sampleConditions, lengthM);
  for (const [start, end, kind] of runs) span[kind] += end - start;
  const named = Math.max(NAMED_MIN_M, NAMED_SHARE * lengthM), trailing = runs.at(-1);
  if (span.nolift >= named || (trailing?.[2] === 'nolift' && trailing[1] - trailing[0] >= NAMED_MIN_M)) return { kind: 'nolift' };
  if (span.low > 0 || (least?.drawn && least.clearanceM < LOW_CLEARANCE_M)) {
    return { kind: 'low', clearanceM: least && least.clearanceM < LOW_CLEARANCE_M ? least.clearanceM : null };
  }
  // In airspeed mode, name the slowest leg when wind costs enough of the still-air speed; ground-average mode skips a second wind correction.
  if (speedMode !== 'ground') {
    let worst = -1, worstMps = Infinity;
    legs.forEach((leg, i) => {
      const ground = leg.along === null ? Infinity : legSpeed(leg, speedMps) ?? -Infinity;
      if (ground < worstMps) { worst = i; worstMps = ground; }
    });
    if (worst >= 0 && speedMps - worstMps > Math.max(SLOW_MIN_MPS, SLOW_SHARE * speedMps)) {
      // A blocked stretch loses infinite time. Attribute the delay to headwind or the airspeed spent crabbing.
      const lost = ([along, cross, m]: readonly number[]) => m! / (groundSpeedMps(speedMps, along!, cross) ?? 0) - m! / speedMps;
      const [along, cross] = partsOf(legs[worst]!).reduce((a, b) => lost(b) > lost(a) ? b : a);
      return -along >= speedMps - (Math.sqrt(speedMps * speedMps - cross * cross) || 0) ? { kind: 'headwind', leg: worst, mps: along } : { kind: 'crosswind', leg: worst, mps: Math.hypot(along, cross) };
    }
  }
  // Any evaluated native hazard already won the verdict.
  const missingM = hazardSpans?.length
    ? mergeIntervals(runs, hazardSpans, 'none').reduce((sum, [start, end]) => sum + Math.max(0, end - start), 0)
    : span.none;
  const known = Math.max(0, lengthM - missingM);
  if (known <= 0) return { kind: 'none' };
  if (span.unstable > 0) {
    const risk = sampleConditions.some((kind, i) => kind === 'unstable' && values[i]?.advisories.includes('storm-risk'));
    return { kind: 'unstable', advisory: risk ? 'storm-risk' : 'unstable' };
  }
  let advisoryRank = WEATHER_ADVISORY_ORDER.length;
  samples.forEach((sample, i) => {
    if (!Number.isFinite(sample.etaMs) || sampleConditions[i] === 'none') return;
    const adv = weatherAdvisory(values[i]);
    if (adv !== null) advisoryRank = Math.min(advisoryRank, WEATHER_ADVISORY_ORDER.indexOf(adv));
  });
  if (advisoryRank < WEATHER_ADVISORY_ORDER.length) {
    return { kind: 'advisory', factor: WEATHER_ADVISORY_ORDER[advisoryRank] ?? 'rain' };
  }
  if (missingM > 0 || hazardSpans?.length) return { kind: 'partial', coveredM: known };
  if (span.weak * 2 > known) return { kind: 'weak' };
  let lowest: { m: number; cloudBase: boolean } | null = null;
  for (const [i, value] of values.entries()) {
    const ceiling = value ? pilotCeiling(value.liftMslM, value.cloudBaseM) : null;
    if (ceiling && groundM?.[i] !== null && (!lowest || ceiling.m < lowest.m)) lowest = ceiling;
  }
  if (crossedChecksIncomplete || samples.some((sample, i) => Number.isFinite(sample.etaMs) && !!values[i]?.hazardChecksIncomplete)) return { kind: 'unchecked', m: lowest?.m ?? null };
  return lowest ? { kind: 'ceiling', ...lowest } : { kind: 'weak' };
}

/** Coalesce profile runs and native spans in a fresh interval list. */
function mergeIntervals(runs: readonly [number, number, Condition][], spans: readonly RouteHazardSpan[] | undefined, kind: 'hazard' | 'none'): [number, number][] {
  const intervals: [number, number][] = [];
  for (const span of spans ?? []) {
    if ((span.hazard === 'hazard-data-missing') === (kind === 'none')) intervals.push([span.startM, span.endM]);
  }
  const nativeCount = intervals.length;
  for (const [start, end, condition] of runs) if (condition === kind) intervals.push([start, end]);
  if (!nativeCount) return intervals;

  const merged: [number, number][] = [];
  for (const interval of intervals.sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && interval[0] <= last[1] + SPAN_EPS_M) last[1] = Math.max(last[1], interval[1]);
    else merged.push(interval);
  }
  return merged;
}

/** Stretches of the route with a reached hazard. */
export function hazardRuns(samples: readonly RouteSample[], values: readonly (RouteSampleValues | null)[], lengthM: number, hazardSpans?: readonly RouteHazardSpan[], parent?: readonly { state: string }[]): [number, number][] {
  const runs = conditionRuns(samples, values.map((value, i) => Number.isFinite(samples[i]?.etaMs) && (isHazard(value) || parent?.[i]?.state === 'warning') ? 'hazard' : 'none'), lengthM);
  return mergeIntervals(runs, hazardSpans, 'hazard');
}

/** The route split into runs of one condition, as `[startM, endM, condition]`: each sample owns the span halfway to its neighbours. */
export function conditionRuns<T extends string = Condition>(samples: readonly RouteSample[], conditions: readonly (T | undefined)[], lengthM: number, none = 'none' as T): [number, number, T][] {
  const runs: [number, number, T][] = [];
  sampleSpans(samples.map(sample => sample.atM), lengthM).forEach(([start, end], i) => {
    const last = runs.at(-1), value = conditions[i] ?? none;
    if (last && last[2] === value) last[1] = end; else runs.push([start, end, value]);
  });
  return runs;
}

/**
 * Reached distance (m) beyond the forecast or without wind data. Excludes stretches after wind blocks progress.
 */
export function unforecastM(samples: readonly RouteSample[], values: readonly (RouteSampleValues | null)[], lengthM: number): number {
  return sampleSpans(samples.map(sample => sample.atM), lengthM).reduce((sum, [start, end], i) =>
    Number.isFinite(samples[i]!.etaMs) && (!samples[i]!.frame || values[i]?.windMps == null) ? sum + end - start : sum, 0);
}

const ROUGH_SHARE = 0.05, ROUGH_MIN_M = 2000, ROUGH_MAX_M = 10_000;
/** Whether `unforecastM` of a route `lengthM` long is enough to mark its arrival as rough: 2 km, or 5 % of it up to 10 km. */
export const roughArrival = (unforecast: number, lengthM: number): boolean => unforecast > 0 && unforecast >= Math.max(ROUGH_MIN_M, Math.min(ROUGH_SHARE * lengthM, ROUGH_MAX_M));
