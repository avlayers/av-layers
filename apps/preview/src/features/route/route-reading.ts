import type { RouteSampleValues } from '@av/client';
import type { StarFactor } from '@av/soaring';
import { alongTrackMps, bearingDeg, type RouteSample, type Turnpoint } from './route-model';

/** What a pilot meets at one sample: a hazard, no lift, a ceiling close to the ground, weak lift, workable lift, or no data. */
export type Condition = 'hazard' | 'nolift' | 'low' | 'weak' | 'good' | 'none';

/** A ceiling closer to the ground than this leaves little room to work a thermal. */
const LOW_CLEARANCE_M = 500;
/** Net climb under this (the Windgram's light band) is weak. */
const WEAK_CLIMB_MPS = 1;
/** A leg whose mean along-track wind costs more than this share of the cruise speed (at least 8 km/h) is a headwind worth naming. */
const HEADWIND_SHARE = 0.5, HEADWIND_MIN_MPS = 8 / 3.6;

/** The conditions, worst first. */
export const CONDITIONS: readonly Condition[] = ['hazard', 'nolift', 'low', 'weak', 'good', 'none'];

/** Line and chip colours per condition; `none` keeps the route's own ink. */
export const CONDITION_COLOUR: Readonly<Record<Exclude<Condition, 'none'>, string>> = {
  hazard: '#e5484d', nolift: '#8a94a3', low: '#f58220', weak: '#f2c12e', good: '#2bb673'
};

/** Missing storm data is no data, not a hazard. */
export const isHazard = (value: RouteSampleValues | null | undefined): boolean => !!value?.hazard && value.hazard !== 'hazard-data-missing';

/** The usable ceiling in m MSL: the top of lift, held under cloud base. */
export function ceilingM(value: RouteSampleValues | null | undefined): number | null {
  if (value?.liftMslM == null) return null;
  return value.cloudBaseM !== null ? Math.min(value.liftMslM, value.cloudBaseM) : value.liftMslM;
}

/** The condition at one sample over ground `groundM` (m MSL, NaN unknown). */
export function condition(value: RouteSampleValues | null | undefined, groundM: number): Condition {
  if (isHazard(value)) return 'hazard';
  if (!value?.covered) return 'none';
  if (value.noLift) return 'nolift';
  const ceiling = ceilingM(value);
  if (ceiling !== null && Number.isFinite(groundM) && ceiling - groundM < LOW_CLEARANCE_M) return 'low';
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

/** One leg's boundary-layer wind: the mean along-track part (positive tailwind) and the mean vector, or nulls without data. */
interface LegWind {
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
    return n ? { along: sum / n, towardDeg: (Math.atan2(u, v) * 180 / Math.PI + 360) % 360, speedMps: Math.hypot(u / n, v / n) } : { along: null, towardDeg: null, speedMps: null };
  });
}

/** The one thing the head says about a route, worst first. */
export type Verdict =
  | { readonly kind: 'hazard'; readonly factor: StarFactor }
  | { readonly kind: 'headwind'; readonly leg: number; readonly mps: number }
  | { readonly kind: 'nolift' | 'weak' | 'none' }
  | { readonly kind: 'low'; readonly clearanceM: number }
  | { readonly kind: 'ceiling'; readonly m: number };

/** A no-lift stretch shorter than this share of the route (and 2 km) is a valley or a lake, too short to name. */
const NAMED_SHARE = 0.1, NAMED_MIN_M = 2000;

/**
 * The route's verdict from its samples (with ground under each, `lengthM` long), leg winds and cruise speed, worst first:
 * a hazard, a long no-lift stretch, a low ceiling anywhere (usually the ridge or pass the route must cross), a headwind,
 * mostly weak lift, else the lowest ceiling.
 */
export function verdict(samples: readonly RouteSample[], values: readonly (RouteSampleValues | null)[], groundM: readonly number[], legs: readonly LegWind[], lengthM: number, speedMps: number): Verdict {
  const hazard = values.find(isHazard)?.hazard;
  if (hazard) return { kind: 'hazard', factor: hazard };
  const span: Record<Condition, number> = { hazard: 0, nolift: 0, low: 0, weak: 0, good: 0, none: 0 };
  for (const [start, end, kind] of conditionRuns(samples, values.map((value, i) => condition(value, groundM[i] ?? NaN)), lengthM)) span[kind] += end - start;
  if (span.nolift >= Math.max(NAMED_MIN_M, NAMED_SHARE * lengthM)) return { kind: 'nolift' };
  if (span.low > 0) {
    let clearance = Infinity;
    values.forEach((value, i) => { const ceiling = ceilingM(value); if (ceiling !== null && Number.isFinite(groundM[i]!)) clearance = Math.min(clearance, ceiling - groundM[i]!); });
    return { kind: 'low', clearanceM: Math.max(0, clearance) };
  }
  const worstLeg = legs.reduce((best, leg, i) => leg.along !== null && leg.along < (legs[best]?.along ?? 0) ? i : best, -1);
  const worstAlong = legs[worstLeg]?.along;
  if (worstAlong != null && worstAlong < -Math.max(HEADWIND_MIN_MPS, HEADWIND_SHARE * speedMps)) return { kind: 'headwind', leg: worstLeg, mps: worstAlong };
  const known = lengthM - span.none;
  if (known <= 0) return { kind: 'none' };
  if (span.weak * 2 > known) return { kind: 'weak' };
  let lowest = Infinity;
  for (const value of values) { const ceiling = ceilingM(value); if (ceiling !== null) lowest = Math.min(lowest, ceiling); }
  return Number.isFinite(lowest) ? { kind: 'ceiling', m: lowest } : { kind: 'weak' };
}

/** The route split into runs of one condition, as `[startM, endM, condition]`: each sample owns the span halfway to its neighbours. */
export function conditionRuns<T extends string = Condition>(samples: readonly RouteSample[], conditions: readonly (T | undefined)[], lengthM: number, none = 'none' as T): [number, number, T][] {
  const runs: [number, number, T][] = [];
  samples.forEach((sample, i) => {
    const start = i === 0 ? 0 : (samples[i - 1]!.atM + sample.atM) / 2, end = i === samples.length - 1 ? lengthM : (sample.atM + samples[i + 1]!.atM) / 2;
    const last = runs.at(-1), value = conditions[i] ?? none;
    if (last && last[2] === value) last[1] = end; else runs.push([start, end, value]);
  });
  return runs;
}
