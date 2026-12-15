import { isHazard, usableCeilingM, windFromComponents, type RouteSampleValues, type RouteWeatherCap } from '@av/client';
import { CLIMB_BANDS, climbBandForNet, pilotCeiling } from '@av/contracts/units';
import type { StarFactor } from '@av/soaring';
import { alongTrackMps, bearingDeg, cumulativeM, frameIntervals, nearestFrame, type FrameInterval, type RouteFrame, type RouteSample, type SpeedSpan, type Turnpoint } from './route-model';
import type { GroundEnvelope } from './route-ground';
import type { RouteHazardSpan } from './route-hazards';

/** What a pilot meets at one sample: a hazard, no lift, a ceiling close to the ground, unstable air, a rain/wind advisory, weak lift, workable lift, or no data. */
export type Condition = 'hazard' | 'nolift' | 'low' | 'unstable' | 'advisory' | 'weak' | 'good' | 'none';

/** A ceiling closer to the ground than this leaves little room to work a thermal. */
const LOW_CLEARANCE_M = 500;
/** Net climb under the Windgram's light band is weak. */
const WEAK_CLIMB_MPS = CLIMB_BANDS[1].minMps;
/** A leg whose wind costs more than this share of the cruise speed (at least 8 km/h) is worth naming. */
const SLOW_SHARE = 0.5, SLOW_MIN_MPS = 8 / 3.6;

const RAD = Math.PI / 180;

/** The conditions, worst first. */
export const CONDITIONS: readonly Condition[] = ['hazard', 'nolift', 'low', 'unstable', 'advisory', 'weak', 'good', 'none'];

/**
 * Chip colours per condition, as the line and the verdict show them: the app's hazard red and warning yellow, the
 * line's no-lift grey, and the Windgram's climb bands under (weak) and from (good) its light band.
 */
export const CONDITION_COLOUR: Readonly<Record<Exclude<Condition, 'none'>, string>> = {
  hazard: 'var(--av-hazard)', nolift: '#8a94a3', low: 'var(--av-warn)', unstable: 'var(--av-warn)', advisory: 'var(--av-warn)', weak: CLIMB_BANDS[0].color, good: CLIMB_BANDS[1].color
};

/** Whether a sample carries an instability advisory (`storm-risk` or `unstable`, distinct from a direct hazard). */
const hasInstabilityAdvisory = (value: RouteSampleValues | null | undefined): boolean =>
  !!value?.advisories?.some(advisory => advisory === 'storm-risk' || advisory === 'unstable');

/** Highest-severity instability advisory across samples rated `'unstable'` (`storm-risk` before `unstable`), or null. */
function instabilityAdvisory(values: readonly (RouteSampleValues | null | undefined)[], sampleConditions: readonly Condition[]): 'storm-risk' | 'unstable' | null {
  let found: 'storm-risk' | 'unstable' | null = null;
  for (let i = 0; i < values.length; i++) {
    if (sampleConditions[i] !== 'unstable') continue;
    const advisories = values[i]?.advisories;
    if (!advisories?.length) continue;
    if (advisories.includes('storm-risk')) return 'storm-risk';
    if (advisories.includes('unstable')) found = 'unstable';
  }
  return found;
}

/** Sub-hazard rain or wind/gust advisory on a sample (`rain` / `wet` before wind caps), or null. */
const weatherAdvisory = (value: RouteSampleValues | null | undefined): RouteWeatherCap | null => {
  if (!value) return null;
  if (value.weatherCap === 'rain' || value.advisories?.includes('wet')) return 'rain';
  return value.weatherCap ?? null;
};

const WEATHER_ADVISORY_ORDER: readonly RouteWeatherCap[] = ['rain', 'gusts', 'wind-low', 'wind-aloft'];

/** Highest-severity rain or wind/gust advisory across samples rated `'advisory'`, or null. */
function routeWeatherAdvisory(values: readonly (RouteSampleValues | null | undefined)[], sampleConditions: readonly Condition[]): RouteWeatherCap | null {
  let best = WEATHER_ADVISORY_ORDER.length;
  for (let i = 0; i < values.length; i++) {
    if (sampleConditions[i] !== 'advisory') continue;
    const factor = weatherAdvisory(values[i]);
    if (!factor) continue;
    const rank = WEATHER_ADVISORY_ORDER.indexOf(factor);
    if (rank >= 0 && rank < best) best = rank;
    if (best === 0) return WEATHER_ADVISORY_ORDER[0]!;
  }
  return best < WEATHER_ADVISORY_ORDER.length ? WEATHER_ADVISORY_ORDER[best]! : null;
}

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
  // A spreading-out sky or corroborated low cloud deck shades the ground and weakens thermals.
  if (value.overdeveloped || value.lowCloud) return 'weak';
  return value.climbMps === null || value.climbMps < WEAK_CLIMB_MPS ? 'weak' : 'good';
}

/**
 * Map line colour for one route sample from its accessible subcloud net climb: `'none'` where forecast or hazard data
 * is missing, `CONDITION_COLOUR.nolift` (dashed) when there is no lift or no positive subcloud climb, else the Windgram
 * band of `value.climbMps`. Covered, hazard-checked stretches keep their climb colour when ground is unknown (`NaN`).
 */
export function segmentColour(value: RouteSampleValues | null | undefined, kind: Condition): string {
  if (!value?.covered || value.hazard === 'hazard-data-missing') return 'none';
  if (kind === 'nolift' || value.noLift || value.night || value.climbMps === null) return CONDITION_COLOUR.nolift;
  return climbBandForNet(value.climbMps)?.color ?? CONDITION_COLOUR.nolift;
}

/** Ground (m MSL, NaN unknown) nearest `atM` on a profile's ground line. */
export function groundNear(groundAt: readonly number[], ground: ArrayLike<number>, atM: number): number {
  const length = groundAt.at(-1) ?? 0;
  if (!groundAt.length) return NaN;
  const i = Math.min(groundAt.length - 1, Math.max(0, Math.round(atM / (length || 1) * (groundAt.length - 1))));
  return ground[i] ?? NaN;
}

/** The ground along a route: the evenly spaced line and the turnpoints (m MSL, NaN unknown). */
export interface GroundLine extends Pick<GroundEnvelope, 'approach'> {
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
  const crest = line.approach;
  if (crest && crest.atM >= startM && crest.atM <= endM) take(crest.m, crest.atM);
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
  const length = line.cumulative.at(-1) ?? 0, tops = values.map(usableCeilingM);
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
  if (line.approach) take(line.approach.atM, line.approach.m);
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

export function legWinds(points: readonly Turnpoint[], samples: readonly RouteSample[], values: readonly (RouteSampleValues | null)[]): LegWind[] {
  const cumulative = cumulativeM(points), spans = sampleSpans(samples.map(sample => sample.atM), cumulative.at(-1) ?? 0);
  return points.slice(1).map((to, leg) => {
    const course = bearingDeg(points[leg]!, to), parts: [number, number, number][] = [], partBounds: [number, number][] = [];
    let along = 0, cross = 0, total = 0, u = 0, v = 0;
    samples.forEach((_, i) => {
      // Each sample stands for its span on every leg the span crosses, so a leg between two samples takes their wind.
      const value = values[i], [start, end] = spans[i]!;
      const spanStart = Math.max(start, cumulative[leg]!), spanEnd = Math.min(end, cumulative[leg + 1]!), m = spanEnd - spanStart;
      if (m <= 0 || value?.windMps == null) return;
      if (value.windMps === 0) { parts.push([0, 0, m]); partBounds.push([spanStart, spanEnd]); total += m; return; }
      if (value.windFromDeg == null) return;
      const a = alongTrackMps(value.windMps, value.windFromDeg, course), c = -value.windMps * Math.sin((value.windFromDeg - course) * RAD);
      parts.push([a, c, m]); partBounds.push([spanStart, spanEnd]); along += a * m; cross += c * c * m; total += m;
      u -= m * value.windMps * Math.sin(value.windFromDeg * RAD); v -= m * value.windMps * Math.cos(value.windFromDeg * RAD);
    });
    const mean = windFromComponents(u / total, v / total);
    return total ? { along: along / total, cross: Math.sqrt(cross / total), towardDeg: mean.directionDeg === null ? null : (mean.directionDeg + 180) % 360, speedMps: mean.speedMps, parts, partBounds } : { along: null, cross: null, towardDeg: null, speedMps: null };
  });
}

/** Ground speed at or under this (m/s) is no progress. */
const NO_PROGRESS_MPS = 1;

/**
 * Ground speed by the wind triangle: the pilot crabs into the crosswind, keeping `√(S² − Vc²)` of the airspeed on
 * the course, and the wind along it adds to that. Null when that makes no progress: a crosswind at least the
 * airspeed, or a ground speed at most `NO_PROGRESS_MPS`.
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
/** 1 µs time tolerance (~4× 1 ULP at Unix epoch ms) so frame boundary guards remain effective at epoch timestamps. */
const TIME_EPS_MS = 1e-3;
/** Cap on async pack fetches during causal integration so crossing into unloaded solar-day packs stays bounded. */
const MAX_CAUSAL_PACK_FETCHES = 32;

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
  readonly legs: LegWind[];
  readonly legSpeedMps: (number | null)[];
  readonly speedSpans: SpeedSpan[];
  readonly stallAtM: number | null;
  readonly samples: RouteSample[];
  readonly values: (RouteSampleValues | null)[];
  readonly unreached: (RouteSampleValues | null)[];
}

/**
 * Integrates a route causally forward from `(atM = 0, etaMs = startMs)` to `length`, marching monotonically across
 * sample span boundaries, leg turnpoints, and forecast frame support boundaries (`validMs ± frameHalfStepMs`).
 * Each `(span, frame)` sub-interval advances `dx = min(spanEnd - x, (frameEndMs - t) * v)` using that interval's wind,
 * stopping at the first `groundSpeedMps === null` stall (`stallAtM` mid-leg, or `legSpeedMps[leg] = null` at a leg start).
 * Shifted frames read synchronously via `readSync` when their packs are already in memory, issuing `again` only for
 * unloaded solar-day packs (bounded). `legs`, `legSpeedMps`, and `speedSpans` derive directly from the settled traverse.
 */
export async function integrateRoute(
  points: readonly Turnpoint[],
  plan: { readonly startMs: number; readonly speedMps: number; readonly frames: readonly RouteFrame[] },
  still: { readonly samples: readonly RouteSample[]; readonly values: readonly (RouteSampleValues | null)[] },
  again: (samples: RouteSample[]) => Promise<readonly (RouteSampleValues | null)[]>,
  readSync?: (sample: RouteSample) => { readonly hit: true; readonly value: RouteSampleValues | null } | { readonly hit: false }
): Promise<CausalRouteResult> {
  const cumulative = cumulativeM(points), length = cumulative.at(-1) ?? 0;
  if (points.length < 2 || length <= 0 || !still.samples.length) {
    return { legs: [], legSpeedMps: [], speedSpans: [], stallAtM: null, samples: [], values: [], unreached: [] };
  }
  const spans = sampleSpans(still.samples.map(sample => sample.atM), length);
  const courses = points.slice(1).map((to, leg) => bearingDeg(points[leg]!, to));
  const intervals = frameIntervals(plan.frames);

  const cache = new Map<string, RouteSampleValues | null>();
  still.samples.forEach((sample, i) => {
    if (sample.frame) cache.set(`${i}|${sample.frame}`, still.values[i] ?? null);
  });
  let fetches = 0;
  const maxFetches = readSync ? MAX_CAUSAL_PACK_FETCHES : still.samples.length + intervals.length + 16;

  const valueAt = async (i: number, frame: string | null, etaMs: number): Promise<RouteSampleValues | null> => {
    if (!frame) return null;
    const key = `${i}|${frame}`;
    if (cache.has(key)) return cache.get(key) ?? null;
    const candidate: RouteSample = { ...still.samples[i]!, etaMs, frame };
    if (readSync) {
      const hit = readSync(candidate);
      if (hit.hit) { cache.set(key, hit.value); return hit.value; }
    }
    if (fetches >= maxFetches) { cache.set(key, null); return null; }
    fetches++;
    const [val = null] = await again([candidate]);
    cache.set(key, val);
    return val;
  };

  interface SpatialSegment { readonly startM: number; readonly endM: number; readonly sampleIndex: number; readonly leg: number }
  const segments: SpatialSegment[] = [];
  for (let leg = 0; leg < courses.length; leg++) {
    const legStart = cumulative[leg]!, legEnd = cumulative[leg + 1]!;
    if (legEnd <= legStart + CAUSAL_EPS) continue;
    for (let i = 0; i < still.samples.length; i++) {
      const [s0, s1] = spans[i]!;
      const startM = Math.max(s0, legStart), endM = Math.min(s1, legEnd);
      if (endM > startM + CAUSAL_EPS) segments.push({ startM, endM, sampleIndex: i, leg });
    }
  }

  const legStats = courses.map(() => ({
    parts: [] as [number, number, number][],
    partBounds: [] as [number, number][],
    along: 0, cross: 0, total: 0, u: 0, v: 0, dtSec: 0, distM: 0
  }));

  const samples: RouteSample[] = still.samples.map(sample => ({ ...sample, etaMs: Infinity, frame: null }));
  const values: (RouteSampleValues | null)[] = still.samples.map(() => null);
  const frame0 = nearestFrame(plan.frames, plan.startMs);
  samples[0] = { ...still.samples[0]!, etaMs: plan.startMs, frame: frame0 };
  values[0] = await valueAt(0, frame0, plan.startMs);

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

  let x = 0, elapsedMs = 0, nextSample = 1;
  let stalled = false, stallX = Infinity, stallMs = Infinity, stallLeg = -1;
  const maxSteps = (segments.length + intervals.length + 2) * 4;
  let steps = 0;

  march: for (const seg of segments) {
    if (x < seg.startM - CAUSAL_EPS) x = seg.startM;
    const course = courses[seg.leg]!, stat = legStats[seg.leg]!;
    while (x < seg.endM - CAUSAL_EPS && steps++ < maxSteps) {
      const t = plan.startMs + elapsedMs;
      const { frame, endMs } = activeInterval(intervals, t);
      const val = await valueAt(seg.sampleIndex, frame, t);
      let v: number | null = plan.speedMps;
      let hasWind = false, along = 0, cross = 0, windMps = 0, windFromDeg: number | null = null;
      if (val?.windMps != null && (val.windMps === 0 || val.windFromDeg != null)) {
        hasWind = true;
        windMps = val.windMps;
        windFromDeg = val.windFromDeg;
        if (windMps > 0) {
          along = alongTrackMps(windMps, windFromDeg!, course);
          cross = -windMps * Math.sin((windFromDeg! - course) * RAD);
        }
        v = groundSpeedMps(plan.speedMps, along, cross);
      }
      if (v === null) {
        const weight = Math.max(1, seg.endM - x);
        stat.parts.push([along, cross, weight]);
        stat.partBounds.push([x, seg.endM]);
        stat.along += along * weight;
        stat.cross += cross * cross * weight;
        stat.total += weight;
        if (windMps > 0 && windFromDeg != null) {
          stat.u -= weight * windMps * Math.sin(windFromDeg * RAD);
          stat.v -= weight * windMps * Math.cos(windFromDeg * RAD);
        }
        stalled = true;
        stallX = x;
        stallMs = t;
        stallLeg = seg.leg;
        pushSpan(x, cumulative[seg.leg + 1]!, null);
        for (let k = seg.leg + 1; k < courses.length; k++) pushSpan(cumulative[k]!, cumulative[k + 1]!, null);
        break march;
      }
      const distToSegEnd = seg.endM - x;
      const dtRemainMs = endMs - t;
      const distToFrameEnd = Number.isFinite(dtRemainMs) ? (dtRemainMs / 1000) * v : Infinity;
      let dx: number, dtSec: number, x1: number, nextElapsedMs: number;
      if (distToSegEnd <= distToFrameEnd + CAUSAL_EPS) {
        dx = distToSegEnd;
        dtSec = dx / v;
        x1 = seg.endM;
        nextElapsedMs = elapsedMs + dtSec * 1000;
      } else {
        dx = distToFrameEnd;
        dtSec = dtRemainMs / 1000;
        x1 = x + dx;
        nextElapsedMs = endMs - plan.startMs;
      }
      pushSpan(x, x1, v);
      stat.distM += dx;
      stat.dtSec += dtSec;
      if (hasWind) {
        stat.parts.push([along, cross, dx]);
        stat.partBounds.push([x, x1]);
        stat.along += along * dx;
        stat.cross += cross * cross * dx;
        stat.total += dx;
        if (windMps > 0 && windFromDeg != null) {
          stat.u -= dx * windMps * Math.sin(windFromDeg * RAD);
          stat.v -= dx * windMps * Math.cos(windFromDeg * RAD);
        }
      }
      while (nextSample < still.samples.length && still.samples[nextSample]!.atM <= x1 + CAUSAL_EPS) {
        const atM = still.samples[nextSample]!.atM;
        const etaMs = plan.startMs + elapsedMs + Math.max(0, atM - x) / v * 1000;
        const sFrame = nearestFrame(plan.frames, etaMs);
        samples[nextSample] = { ...still.samples[nextSample]!, etaMs, frame: sFrame };
        values[nextSample] = await valueAt(nextSample, sFrame, etaMs);
        nextSample++;
      }
      x = x1;
      elapsedMs = nextElapsedMs;
    }
  }

  const legs: LegWind[] = legStats.map(stat => {
    if (!stat.total) return { along: null, cross: null, towardDeg: null, speedMps: null };
    const mean = windFromComponents(stat.u / stat.total, stat.v / stat.total);
    return {
      along: stat.along / stat.total,
      cross: Math.sqrt(stat.cross / stat.total),
      towardDeg: mean.directionDeg === null ? null : (mean.directionDeg + 180) % 360,
      speedMps: mean.speedMps,
      parts: stat.parts,
      partBounds: stat.partBounds
    };
  });

  const wholeLegStall = stalled && stallX <= cumulative[stallLeg]! + CAUSAL_EPS;
  const legSpeedMps: (number | null)[] = legStats.map((stat, leg) => {
    if (stalled && leg > stallLeg) return null;
    if (stalled && leg === stallLeg) return wholeLegStall ? null : stat.dtSec > 0 ? stat.distM / stat.dtSec : null;
    return stat.dtSec > 0 ? stat.distM / stat.dtSec : plan.speedMps;
  });
  const stallAtM = stalled && !wholeLegStall ? stallX : null;

  const unreached: (RouteSampleValues | null)[] = samples.map(() => null);
  if (stalled) {
    const missingIdx: number[] = [];
    const missingSamples: RouteSample[] = [];
    for (let i = 0; i < samples.length; i++) {
      if (Number.isFinite(samples[i]!.etaMs)) continue;
      const rawEtaMs = stallMs + Math.max(0, still.samples[i]!.atM - stallX) / plan.speedMps * 1000;
      const stillEta = still.samples[i]!.etaMs;
      const etaMs = Math.abs(rawEtaMs - stillEta) < 1 ? stillEta : rawEtaMs;
      const frame = nearestFrame(plan.frames, etaMs);
      if (!frame) continue;
      const key = `${i}|${frame}`;
      if (cache.has(key)) { unreached[i] = cache.get(key) ?? null; continue; }
      const candidate: RouteSample = { ...still.samples[i]!, etaMs, frame };
      if (readSync) {
        const hit = readSync(candidate);
        if (hit.hit) { cache.set(key, hit.value); unreached[i] = hit.value; continue; }
      }
      missingIdx.push(i);
      missingSamples.push(candidate);
    }
    if (missingSamples.length && fetches < maxFetches) {
      fetches++;
      const fresh = await again(missingSamples);
      missingIdx.forEach((idx, k) => {
        const val = fresh[k] ?? null;
        cache.set(`${idx}|${missingSamples[k]!.frame}`, val);
        unreached[idx] = val;
      });
    }
  }

  return { legs, legSpeedMps, speedSpans, stallAtM, samples, values, unreached };
}

/** Each leg's ground speed at airspeed `speedMps` in the samples' wind; null where it makes no progress. */
export function legSpeeds(points: readonly Turnpoint[], samples: readonly RouteSample[], values: readonly (RouteSampleValues | null)[], speedMps: number): (number | null)[] {
  return legWinds(points, samples, values).map(leg => legSpeed(leg, speedMps));
}

/** The one thing the head says about a route, worst first. */
export type Verdict =
  | { readonly kind: 'hazard'; readonly factor: StarFactor | 'unknown' }
  /**
   * A slow leg, mostly against the wind: `mps` is the along-track wind (negative) on its costliest stretch (the one
   * that loses the most time against still air, a stall first), the head's `−N`. The two wind figures differ on
   * purpose: a headwind names the part of the wind that costs the time. Both come from that stretch, not the leg's
   * mean, so a stall on one stretch is never named with a diluted wind.
   */
  | { readonly kind: 'headwind'; readonly leg: number; readonly mps: number }
  /**
   * A slow leg, mostly across the wind: `mps` is the total wind speed on its costliest stretch (not the cross part),
   * the head's plain `N`: crabbing costs more than the cross part alone suggests, and pilots read the whole wind.
   */
  | { readonly kind: 'crosswind'; readonly leg: number; readonly mps: number }
  /** Zero-rain convective instability (`storm-risk` or `unstable` advisory), distinct from a direct storm hazard. */
  | { readonly kind: 'unstable'; readonly advisory: 'storm-risk' | 'unstable' }
  /** Sub-hazard rain or wind/gust star cap (`<= 2★`), distinct from a direct hazard. */
  | { readonly kind: 'advisory'; readonly factor: RouteWeatherCap }
  | { readonly kind: 'nolift' | 'weak' | 'none' }
  /**
   * The least room between ceiling and ground, m (negative where the ground stands above the ceiling), as the chart's
   * crux shows it; null where the crux keeps the usual room and only a stretch's own ceiling comes close.
   */
  | { readonly kind: 'low'; readonly clearanceM: number | null }
  /** The forecast and ground cover only `coveredM` of the route. */
  | { readonly kind: 'partial'; readonly coveredM: number }
  /** The lowest ceiling; `cloudBase` when cloud base sets it. */
  | { readonly kind: 'ceiling'; readonly m: number; readonly cloudBase: boolean };

/** A no-lift stretch shorter than this share of the route (and 2 km) is a valley or a lake, too short to name. */
const NAMED_SHARE = 0.1, NAMED_MIN_M = 2000;

/**
 * The route's verdict from its samples (each with the ground its ceiling must clear, as `clearedGround` gives it,
 * on a route `lengthM` long), leg winds, cruise speed and `crux`, worst first: a hazard, a long no-lift stretch, a low
 * ceiling anywhere (usually the ridge or pass the route must cross) with the crux's room, the slowest leg by ground
 * speed when it makes no progress or its wind costs much of the airspeed (a headwind or a crosswind), a long stretch
 * without forecast or ground, mostly weak lift, else the lowest ceiling.
 */
export function verdict(
  samples: readonly RouteSample[],
  values: readonly (RouteSampleValues | null)[],
  groundM: readonly (number | null)[],
  legs: readonly LegWind[],
  lengthM: number,
  speedMps: number,
  least: Crux | null,
  hazardSpans?: readonly RouteHazardSpan[]
): Verdict {
  const hazard = values.find(isHazard)?.hazard ?? hazardSpans?.find(span => span.hazard !== 'hazard-data-missing')?.hazard;
  if (hazard) return { kind: 'hazard', factor: hazard };
  const span: Record<Condition, number> = { hazard: 0, nolift: 0, low: 0, unstable: 0, advisory: 0, weak: 0, good: 0, none: 0 };
  const sampleConditions = values.map((value, i) => condition(value, groundM[i] === undefined ? NaN : groundM[i]!));
  const runs = conditionRuns(samples, sampleConditions, lengthM);
  for (const [start, end, kind] of runs) span[kind] += end - start;
  const named = Math.max(NAMED_MIN_M, NAMED_SHARE * lengthM), trailing = runs.at(-1);
  if (span.nolift >= named || (trailing?.[2] === 'nolift' && trailing[1] - trailing[0] >= NAMED_MIN_M)) return { kind: 'nolift' };
  if (least && (span.low > 0 || (least.drawn && least.clearanceM < LOW_CLEARANCE_M))) return { kind: 'low', clearanceM: least.clearanceM < LOW_CLEARANCE_M ? least.clearanceM : null };
  // The slowest leg with wind, a leg with no progress first, named when its wind costs enough.
  let worst = -1, worstMps = Infinity;
  legs.forEach((leg, i) => {
    const ground = leg.along === null ? Infinity : legSpeed(leg, speedMps) ?? -Infinity;
    if (ground < worstMps) { worst = i; worstMps = ground; }
  });
  if (worst >= 0 && speedMps - worstMps > Math.max(SLOW_MIN_MPS, SLOW_SHARE * speedMps)) {
    // Read on the leg's stretch that loses the most time against still air (a stall first), so one stretch is not
    // named with a diluted mean, nor a short slow one on a leg mostly flown against another wind: as the part that
    // costs more, the wind against it or the airspeed spent crabbing across it (at most the airspeed: NaN past it).
    const lost = ([along, cross, m]: readonly number[]) => m! / (groundSpeedMps(speedMps, along!, cross) ?? 0) - m! / speedMps;
    const [along, cross] = partsOf(legs[worst]!).reduce((a, b) => lost(b) > lost(a) ? b : a);
    return -along >= speedMps - (Math.sqrt(speedMps * speedMps - cross * cross) || 0) ? { kind: 'headwind', leg: worst, mps: along } : { kind: 'crosswind', leg: worst, mps: Math.hypot(along, cross) };
  }
  const missingSpans = hazardSpans?.filter(item => item.hazard === 'hazard-data-missing') ?? [];
  const missingM = missingSpans.length
    ? mergeIntervals([
        ...runs.filter(([, , kind]) => kind === 'none').map(([start, end]): [number, number] => [start, end]),
        ...missingSpans.map((item): [number, number] => [item.startM, item.endM])
      ]).reduce((sum, [start, end]) => sum + Math.max(0, end - start), 0)
    : span.none;
  const known = Math.max(0, lengthM - missingM);
  if (known <= 0) return { kind: 'none' };
  if (span.unstable > 0) return { kind: 'unstable', advisory: instabilityAdvisory(values, sampleConditions) ?? 'unstable' };
  if (span.advisory > 0) return { kind: 'advisory', factor: routeWeatherAdvisory(values, sampleConditions) ?? 'rain' };
  if (missingM > 0 || missingSpans.length > 0) return { kind: 'partial', coveredM: known };
  if (span.weak * 2 > known) return { kind: 'weak' };
  let lowest: { m: number; cloudBase: boolean } | null = null;
  for (const [i, value] of values.entries()) {
    const ceiling = value ? pilotCeiling(value.liftMslM, value.cloudBaseM) : null;
    if (ceiling && groundM[i] !== null && (!lowest || ceiling.m < lowest.m)) lowest = ceiling;
  }
  return lowest ? { kind: 'ceiling', ...lowest } : { kind: 'weak' };
}

/** Sorts and coalesces overlapping or adjacent `[startM, endM]` intervals. */
function mergeIntervals(intervals: readonly (readonly [number, number])[]): [number, number][] {
  if (!intervals.length) return [];
  const sorted = intervals.map(([start, end]): [number, number] => [start, end]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const out: [number, number][] = [sorted[0]!];
  for (let i = 1; i < sorted.length; i++) {
    const [start, end] = sorted[i]!, last = out.at(-1)!;
    if (start <= last[1] + 1e-6) last[1] = Math.max(last[1], end);
    else out.push([start, end]);
  }
  return out;
}

/** Stretches of the route with a reached hazard. */
export function hazardRuns(samples: readonly RouteSample[], values: readonly (RouteSampleValues | null)[], lengthM: number, hazardSpans?: readonly RouteHazardSpan[], parent?: readonly { state: string }[]): [number, number][] {
  const fromSamples = conditionRuns(samples, values.map((value, i) => isHazard(value) || parent?.[i]?.state === 'warning' ? 'hazard' : 'none'), lengthM)
    .filter(([, , kind]) => kind === 'hazard').map(([start, end]): [number, number] => [start, end]);
  const fromNative = hazardSpans?.filter(span => span.hazard !== 'hazard-data-missing').map((span): [number, number] => [span.startM, span.endM]) ?? [];
  return fromNative.length ? mergeIntervals([...fromSamples, ...fromNative]) : fromSamples;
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
 * Distance the arrival is timed over without a forecast (past the run's last frame, or a column with no wind), m:
 * those stretches fly on the wind of the rest of their leg, or still air. Stretches past a stall are not timed at all.
 */
export function unforecastM(samples: readonly RouteSample[], values: readonly (RouteSampleValues | null)[], lengthM: number): number {
  return sampleSpans(samples.map(sample => sample.atM), lengthM).reduce((sum, [start, end], i) =>
    Number.isFinite(samples[i]!.etaMs) && (!samples[i]!.frame || values[i]?.windMps == null) ? sum + end - start : sum, 0);
}

/** Whether `unforecastM` of a route `lengthM` long is enough to mark its arrival as rough: 2 km, or 5 % of it up to 10 km. */
export const roughArrival = (unforecast: number, lengthM: number): boolean => unforecast > 0 && unforecast >= Math.max(2000, Math.min(0.05 * lengthM, 10_000));
