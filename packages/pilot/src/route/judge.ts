/** The checks of a stretch: those for any pilot in the air, and those for progress along a route. */
import { rises, type Wind } from '@av/sky';
import type { AirZone } from '../airspace.ts';
import { airChecks, goalChecks } from '../call/checks.ts';
import { care, FINE, MISSING, no, settle, type Judgement, type Settled } from '../call/judge.ts';
import type { AirAt } from '../facts.ts';
import { kmh, type Limits } from '../limits.ts';

const HEADWIND = kmh(13);
/** Whether the wind along a route is a headwind that costs time. */
export const isHeadwind = (tailwind: number): boolean => -tailwind >= HEADWIND;
function progressCheck(tailwind: number, isStuck: boolean): Judgement {
  if (isStuck) return no('slow-ground');
  return isHeadwind(tailwind) ? care('headwind') : FINE;
}
/** A climb rate that is weak for a route, m/s. */
const WEAK = 0.5;
/** Height of the lift above the ground that is low, and too low for a route, m. */
const TIGHT = 500;
const CLOSED = 150;
/** Lift for a route: strong enough, and high enough above the ground. */
function liftCheck(climb: number | null, room: number | null): Judgement {
  if (climb === null) return MISSING;
  if (!rises(climb)) return no('no-lift');
  if (room === null) return MISSING;
  if (room < CLOSED) return no('low-top');
  if (climb < WEAK) return care('weak-lift');
  return room < TIGHT ? care('low-top') : FINE;
}

/** Input of the checks. */
interface StretchInput {
  readonly over: AirAt;
  /** The highest ground, and the least height of the wing, m above the sea. */
  readonly ground: number;
  readonly floor: number;
  /** Top of the lift, m above the sea. Null if it is not known. */
  readonly top: number | null;
  readonly wind: Wind | null;
  /** Component of the wind along the route, m/s. */
  readonly tailwind: number;
  /** The wind is too strong for any progress. */
  readonly isStuck: boolean;
  /** Undefined while airspace is still loading. */
  readonly airspace: AirZone | null | undefined;
  /** The wing reaches the goal without another climb. */
  readonly isLastGlide: boolean;
  /** Height of the goal, m above the sea; null before the last stretch. */
  readonly goal: number | null;
}
export function judge(
  { over, ground, floor, top, wind, tailwind, isStuck, airspace, isLastGlide, goal }: StretchInput,
  limits: Limits
): Settled {
  const { hour } = over.air;
  const checks = [
    ...airChecks({ at: over, z: floor, wind, airspace, limits }),
    progressCheck(tailwind, isStuck),
    isLastGlide ? FINE : liftCheck(hour.lift.climb, top === null ? null : top - ground),
    ...(goal === null ? [] : goalChecks(over, goal, limits))
  ];
  return settle(checks, hour.rough);
}
