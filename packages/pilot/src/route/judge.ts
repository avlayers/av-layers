/** The checks of a stretch: those for any pilot in the air, and those for progress along a route. */
import { by } from '@av/sky/math';
import { isClosed, isCrossed, isUnder, limitsOver, meetsGround, type AirZone } from '../airspace.ts';
import { airChecks } from '../call/checks.ts';
import { care, FINE, no, settle, unknown, type Judgement, type Settled } from '../call/judge.ts';
import { landingCheck } from '../call/wind.ts';
import { zoneCheck } from '../call/zone.ts';
import { windOnLanding, type AirAt, type Wind } from '../facts.ts';
import type { Pos } from '../geo.ts';
import { kmh, type Limits } from '../limits.ts';

/** The air and the ground at a point of a route, at the hour it is flown. */
export interface RouteAir extends AirAt {
  /** m above the sea. */
  readonly ground: number;
}

/** The height range in which a wing flies: least height above the ground, and distance below the top of the lift, m. */
export const LOW = 200;
const UNDER_TOP = 100;
/** Least free height between airspaces, m. */
const MIN_FREE = 320;
type HeightRange = ReturnType<typeof limitsOver>;
/** The greatest free height between two limits, m. Zones can overlap. */
function freeHeight([low, high]: HeightRange, taken: readonly HeightRange[]): number {
  let free = 0;
  let from = low;
  for (const [floor, ceiling] of [...taken].sort(by(room => room[0]))) {
    free += Math.max(0, Math.min(floor, high) - from);
    from = Math.max(from, ceiling);
  }
  return free + Math.max(0, high - from);
}
/** Closed zones come first. */
const worstZone = (zones: readonly AirZone[]): AirZone | null => zones.find(isClosed) ?? zones[0] ?? null;
/** The zone that leaves too little free height on the way between two places. */
export function zoneBetween(from: Pos, to: Pos, ground: number, top: number, zones: readonly AirZone[]) {
  const low = ground + LOW;
  const high = Math.max(top - UNDER_TOP, low + 100);
  const met = zones.filter(zone => {
    const [floor, ceiling] = limitsOver(zone, ground);
    return floor < high && ceiling > low && isCrossed(zone, from, to);
  });
  const free = freeHeight(
    [low, high],
    met.map(zone => limitsOver(zone, ground))
  );
  return free < MIN_FREE ? worstZone(met) : null;
}
/** The zone at a launch or landing. */
export const zoneOnGround = (at: Pos, ground: number, zones: readonly AirZone[]): AirZone | null =>
  worstZone(zones.filter(zone => meetsGround(zone, ground) && isUnder(zone, at)));

const HEADWIND = kmh(13);
/** Whether the wind along a route is a headwind that costs time. */
export const isHeadwind = (tailwind: number): boolean => tailwind < -HEADWIND;
/** Climb rates that are weak, and too weak for a route, m/s. */
const WEAK = 0.5;
const NONE = 0.25;
/** Height of the lift above the ground that is low, and too low for a route, m. */
const TIGHT = 500;
const CLOSED = 150;
/** Lift for a route: strong enough, and high enough above the ground. */
function liftCheck(climb: number | null, room: number | null): Judgement {
  if (climb === null) return unknown('missing');
  if (climb < WEAK) return climb < NONE ? no('no-lift') : care('no-lift');
  if (room === null) return unknown('missing');
  if (room >= TIGHT) return FINE;
  return room < CLOSED ? no('low-top') : care('low-top');
}

/** Input of the checks. */
interface StretchInput {
  readonly over: RouteAir;
  readonly wind: Wind | null;
  /** Component of the wind along the route, m/s. */
  readonly tailwind: number;
  /** Undefined while airspace is still loading. */
  readonly zone: AirZone | null | undefined;
  /** Top of the lift, m above the sea. */
  readonly top: number | null;
  /** The final glide needs no lift. */
  readonly isFinalGlide: boolean;
  /** Height of the landing, m above the sea; null before the last stretch. */
  readonly landing: number | null;
}
export function judge(
  { over, wind, tailwind, zone, top, isFinalGlide, landing }: StretchInput,
  limits: Limits
): Settled {
  const { ground } = over;
  const { hour } = over.air;
  const checks = [
    ...airChecks({ at: over, z: ground + LOW, wind, limits }),
    zoneCheck(zone),
    isHeadwind(tailwind) ? care('headwind') : FINE,
    isFinalGlide ? FINE : liftCheck(hour.lift.climb, top === null ? null : top - ground),
    landing === null ? FINE : landingCheck(windOnLanding(hour, landing)?.speed ?? null, limits)
  ];
  return settle(checks, hour.rough);
}
