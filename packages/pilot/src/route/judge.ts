/** The checks of a stretch: those for any pilot in the air, and those for progress along a route. */
import type { Wind } from '@av/sky';
import { by } from '@av/sky/math';
import { isCrossed, limitsOver, worstZone, type AirZone, type Heights } from '../airspace.ts';
import { airChecks } from '../call/checks.ts';
import { care, FINE, isFrom, no, settle, unknown, type Judgement, type Settled } from '../call/judge.ts';
import { landingCheck } from '../call/wind.ts';
import { windOnLanding, type AirAt } from '../facts.ts';
import type { Pos } from '../geo.ts';
import { kmh, type Limits } from '../limits.ts';
import type { FlyingHeights } from './heights.ts';

/** Least free height between airspaces, m. */
const MIN_FREE = 320;
/** The greatest free height in one piece between two limits, m. Zones can overlap. */
function freeHeight([low, high]: Heights, taken: readonly Heights[]): number {
  let free = 0;
  let from = low;
  for (const [floor, ceiling] of [...taken].sort(by(heights => heights[0]))) {
    free = Math.max(free, Math.min(floor, high) - from);
    from = Math.max(from, ceiling);
  }
  return Math.max(free, high - from);
}
/** The zone that leaves too little free height on the way between two places. `ground` is the lowest and the highest ground there. */
export function zoneBetween<Z extends AirZone>(
  from: Pos,
  to: Pos,
  [lowest, highest]: Heights,
  { floor, high }: FlyingHeights,
  zones: readonly Z[]
): Z | null {
  /* a limit above the ground is a height that changes along the way */
  const limitsOf = (zone: Z): Heights => [limitsOver(zone, lowest)[0], limitsOver(zone, highest)[1]];
  const met = zones.filter(zone => {
    const [bottom, top] = limitsOf(zone);
    return bottom < high && top > floor && isCrossed(zone, from, to);
  });
  return freeHeight([floor, high], met.map(limitsOf)) < MIN_FREE ? worstZone(met) : null;
}

const HEADWIND = kmh(13);
/** Whether the wind along a route is a headwind that costs time. */
export const isHeadwind = (tailwind: number, limits: Limits): boolean => isFrom(-tailwind, HEADWIND, limits);
function progressCheck(tailwind: number, isStuck: boolean, limits: Limits): Judgement {
  if (isStuck) return no('wind-far');
  return isHeadwind(tailwind, limits) ? care('headwind') : FINE;
}
/** Climb rates that are weak, and too weak for a route, m/s. */
const WEAK = 0.5;
const NONE = 0.25;
/** Height of the lift above the ground that is low, and too low for a route, m. */
const TIGHT = 500;
const CLOSED = 150;
/** Lift for a route: strong enough, and high enough above the ground. */
function liftCheck(climb: number | null, room: number | null, limits: Limits): Judgement {
  if (climb === null) return unknown('missing');
  if (!isFrom(climb, NONE, limits, 'climb')) return no('no-lift');
  if (!isFrom(climb, WEAK, limits, 'climb')) return care('no-lift');
  if (room === null) return unknown('missing');
  if (room >= TIGHT) return FINE;
  return room < CLOSED ? no('low-top') : care('low-top');
}

/** Input of the checks. */
interface StretchInput {
  readonly over: AirAt;
  /** The highest ground, and the least height of the wing, m above the sea. */
  readonly ground: number;
  readonly floor: number;
  /** Top of the lift, m above the sea. */
  readonly top: number | null;
  readonly wind: Wind | null;
  /** Component of the wind along the route, m/s. */
  readonly tailwind: number;
  /** The wind is too strong for any progress. */
  readonly isStuck: boolean;
  /** Undefined while airspace is still loading. */
  readonly airspace: AirZone | null | undefined;
  /** The final glide needs no lift. */
  readonly isFinalGlide: boolean;
  /** Height of the landing, m above the sea; null before the last stretch. */
  readonly landing: number | null;
}
export function judge(
  { over, ground, floor, top, wind, tailwind, isStuck, airspace, isFinalGlide, landing }: StretchInput,
  limits: Limits
): Settled {
  const { hour } = over.air;
  const checks = [
    ...airChecks({ at: over, z: floor, wind, airspace, limits }),
    progressCheck(tailwind, isStuck, limits),
    isFinalGlide ? FINE : liftCheck(hour.lift.climb, top === null ? null : top - ground, limits),
    landing === null ? FINE : landingCheck(windOnLanding(hour, landing)?.speed ?? null, limits)
  ];
  return settle(checks, hour.rough);
}
