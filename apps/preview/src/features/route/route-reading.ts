import { isHazard, usableCeilingM, windFromComponents, type RouteSampleValues } from '@av/client';
import { CLIMB_BANDS, pilotCeiling } from '@av/contracts/units';
import type { StarFactor } from '@av/soaring';
import { alongTrackMps, bearingDeg, groundSpeedMps, type RouteSample, type Turnpoint } from './route-model';

/** What a pilot meets at one sample: a hazard, no lift, a ceiling close to the ground, weak lift, workable lift, or no data. */
export type Condition = 'hazard' | 'nolift' | 'low' | 'weak' | 'good' | 'none';

/** A ceiling closer to the ground than this leaves little room to work a thermal. */
const LOW_CLEARANCE_M = 500;
/** Net climb under the Windgram's light band is weak. */
const WEAK_CLIMB_MPS = CLIMB_BANDS[1].minMps;
/** A leg whose mean along-track wind costs more than this share of the cruise speed (at least 8 km/h) is a headwind worth naming. */
const HEADWIND_SHARE = 0.5, HEADWIND_MIN_MPS = 8 / 3.6;

/** The conditions, worst first. */
export const CONDITIONS: readonly Condition[] = ['hazard', 'nolift', 'low', 'weak', 'good', 'none'];

/**
 * Chip colours per condition, as the line and the verdict show them: the app's hazard red and warning yellow, the
 * line's no-lift grey, and the Windgram's climb bands under (weak) and from (good) its light band.
 */
export const CONDITION_COLOUR: Readonly<Record<Exclude<Condition, 'none'>, string>> = {
  hazard: 'var(--av-hazard)', nolift: '#8a94a3', low: 'var(--av-warn)', weak: CLIMB_BANDS[0].color, good: CLIMB_BANDS[1].color
};

/**
 * The condition at one sample whose ceiling must clear `groundM` (m MSL): NaN is ground unknown there, which leaves
 * the clearance unknown; null clears nothing (the goal).
 */
export function condition(value: RouteSampleValues | null | undefined, groundM: number | null): Condition {
  if (isHazard(value)) return 'hazard';
  if (!value?.covered || value.hazard === 'hazard-data-missing') return 'none';
  if (value.noLift) return 'nolift';
  if (groundM !== null && !Number.isFinite(groundM)) return 'none';
  const ceiling = usableCeilingM(value);
  if (ceiling !== null && groundM !== null && ceiling - groundM < LOW_CLEARANCE_M) return 'low';
  // A spreading-out sky shades the ground and kills the thermals, as the Windgram's spread-out cloud shows.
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

/** The ground along a route: the evenly spaced line and the turnpoints (m MSL, NaN unknown). */
export interface GroundLine {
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
 * The least room under the ceiling the chart draws: straight between the samples' usable ceilings, over every known
 * ground point and turnpoint short of the landing. Only where no ground lies under a drawn stretch does a sample
 * beside one without lift hold its own ceiling to halfway.
 */
export function crux(line: GroundLine, samples: readonly RouteSample[], values: readonly (RouteSampleValues | null | undefined)[]): Crux | null {
  const length = line.cumulative.at(-1) ?? 0, tops = values.map(usableCeilingM);
  let least: Crux | null = null, held: Crux | null = null, b = 0;
  const take = (atM: number, groundM: number | undefined) => {
    if (groundM === undefined || !Number.isFinite(groundM) || atM >= length || !samples.length) return;
    while (b < samples.length - 1 && samples[b]!.atM < atM) b++;
    // The stretch over this ground; before the first sample, the first stretch.
    const z = Math.max(b, Math.min(1, samples.length - 1)), a = Math.max(0, z - 1), from = samples[a]!.atM, to = samples[z]!.atM, low = tops[a], high = tops[z], drawn = low != null && high != null && to > from;
    const top = drawn ? low + (high - low) * Math.min(1, Math.max(0, (atM - from) / (to - from))) : atM - from <= to - atM ? low : high;
    if (top == null) return;
    const found = { atM, groundM, clearanceM: top - groundM, drawn };
    if (drawn) { if (!least || found.clearanceM < least.clearanceM) least = found; }
    else if (!held || found.clearanceM < held.clearanceM) held = found;
  };
  line.groundAt.forEach((atM, i) => take(atM, line.ground[i]));
  b = 0;
  line.cumulative.forEach((atM, i) => take(atM, line.turnpointGround[i]));
  return least ?? held;
}

/** One leg's boundary-layer wind: the mean along-track part (positive tailwind) and the mean vector, or nulls without data. */
export interface LegWind {
  readonly along: number | null;
  readonly towardDeg: number | null;
  readonly speedMps: number | null;
}

export function legWinds(points: readonly Turnpoint[], samples: readonly RouteSample[], values: readonly (RouteSampleValues | null)[]): LegWind[] {
  return points.slice(1).map((to, leg) => {
    const course = bearingDeg(points[leg]!, to);
    let sum = 0, n = 0, u = 0, v = 0;
    samples.forEach((sample, i) => {
      const value = values[i];
      if (sample.leg !== leg || value?.windMps == null || value.windFromDeg == null) return;
      sum += alongTrackMps(value.windMps, value.windFromDeg, course); n++;
      u -= value.windMps * Math.sin(value.windFromDeg * Math.PI / 180); v -= value.windMps * Math.cos(value.windFromDeg * Math.PI / 180);
    });
    const mean = windFromComponents(u / n, v / n);
    return n ? { along: sum / n, towardDeg: mean.directionDeg === null ? null : (mean.directionDeg + 180) % 360, speedMps: mean.speedMps } : { along: null, towardDeg: null, speedMps: null };
  });
}

/** Each leg's ground speed at airspeed `speedMps` in the samples' wind; null where it makes no progress. */
export function legSpeeds(points: readonly Turnpoint[], samples: readonly RouteSample[], values: readonly (RouteSampleValues | null)[], speedMps: number): (number | null)[] {
  return legWinds(points, samples, values).map(leg => groundSpeedMps(speedMps, leg.along));
}

/** The one thing the head says about a route, worst first. */
export type Verdict =
  | { readonly kind: 'hazard'; readonly factor: StarFactor | 'unknown' }
  | { readonly kind: 'headwind'; readonly leg: number; readonly mps: number }
  | { readonly kind: 'nolift' | 'weak' | 'none' }
  /** The least room between ceiling and ground, m; negative where the ground stands above the ceiling. */
  | { readonly kind: 'low'; readonly clearanceM: number }
  /** The forecast and ground cover only `coveredM` of the route. */
  | { readonly kind: 'partial'; readonly coveredM: number }
  /** The lowest ceiling; `cloudBase` when cloud base sets it. */
  | { readonly kind: 'ceiling'; readonly m: number; readonly cloudBase: boolean };

/** A no-lift stretch shorter than this share of the route (and 2 km) is a valley or a lake, too short to name. */
const NAMED_SHARE = 0.1, NAMED_MIN_M = 2000;

/**
 * The route's verdict from its samples (each with the ground its ceiling must clear, as `clearedGround` gives it,
 * on a route `lengthM` long), leg winds, cruise speed and `crux`, worst first: a hazard, a long no-lift stretch, a low
 * ceiling anywhere (usually the ridge or pass the route must cross) with the crux's room, a leg with no progress or a
 * strong headwind, a long stretch without forecast or ground, mostly weak lift, else the lowest ceiling.
 */
export function verdict(samples: readonly RouteSample[], values: readonly (RouteSampleValues | null)[], groundM: readonly (number | null)[], legs: readonly LegWind[], lengthM: number, speedMps: number, least: Crux | null): Verdict {
  const hazard = values.find(isHazard)?.hazard;
  if (hazard) return { kind: 'hazard', factor: hazard };
  const span: Record<Condition, number> = { hazard: 0, nolift: 0, low: 0, weak: 0, good: 0, none: 0 };
  for (const [start, end, kind] of conditionRuns(samples, values.map((value, i) => condition(value, groundM[i] === undefined ? NaN : groundM[i]!)), lengthM)) span[kind] += end - start;
  const named = Math.max(NAMED_MIN_M, NAMED_SHARE * lengthM);
  if (span.nolift >= named) return { kind: 'nolift' };
  if (span.low > 0 && least) return { kind: 'low', clearanceM: least.clearanceM };
  const stalled = legs.findIndex(leg => leg.along !== null && groundSpeedMps(speedMps, leg.along) === null);
  if (stalled >= 0) return { kind: 'headwind', leg: stalled, mps: legs[stalled]!.along! };
  const worstLeg = legs.reduce((best, leg, i) => leg.along !== null && leg.along < (legs[best]?.along ?? 0) ? i : best, -1);
  const worstAlong = legs[worstLeg]?.along;
  if (worstAlong != null && worstAlong < -Math.max(HEADWIND_MIN_MPS, HEADWIND_SHARE * speedMps)) return { kind: 'headwind', leg: worstLeg, mps: worstAlong };
  const known = lengthM - span.none;
  if (known <= 0) return { kind: 'none' };
  if (span.none > 0) return { kind: 'partial', coveredM: known };
  if (span.weak * 2 > known) return { kind: 'weak' };
  let lowest: { m: number; cloudBase: boolean } | null = null;
  for (const [i, value] of values.entries()) {
    const ceiling = value ? pilotCeiling(value.liftMslM, value.cloudBaseM) : null;
    if (ceiling && groundM[i] !== null && (!lowest || ceiling.m < lowest.m)) lowest = ceiling;
  }
  return lowest ? { kind: 'ceiling', ...lowest } : { kind: 'weak' };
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
