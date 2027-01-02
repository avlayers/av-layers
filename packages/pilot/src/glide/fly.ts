/** Flies along the corners of a path in short steps, measures it, and finds what is in the way. */
import { minBy } from '@av/air/math';
import { GROUND_CELL } from '../relief.ts';
import {
  CLEARANCE,
  clearanceAfter,
  isLeaving,
  LAUNCH_BELOW,
  loss,
  sinkOf,
  STILL_AIR,
  type GlideSetup
} from './search.ts';

/** Metres east and north of the start. */
export type Corner = readonly [east: number, north: number];
/** The end of a short piece of a path, m east and north. */
interface Stride {
  readonly east: number;
  readonly north: number;
  /** Its direction, a unit vector, and its length, m. */
  readonly dx: number;
  readonly dy: number;
  readonly length: number;
}
/** Sample terrain at most one ground cell apart. Ignore sub-metre legs. */
const MIN_LEG_M = 1;
function stridesOf(path: readonly Corner[]): readonly Stride[] {
  return path.slice(1).flatMap(([toEast, toNorth], i) => {
    const [east, north] = path[i]!;
    const [e, n] = [toEast - east, toNorth - north];
    const leg = Math.hypot(e, n);
    if (leg < MIN_LEG_M) return [];
    const count = Math.ceil(leg / GROUND_CELL);
    const way = { dx: e / leg, dy: n / leg, length: leg / count };
    return Array.from({ length: count }, (_, k): Stride => {
      const share = (k + 1) / count;
      return { ...way, east: east + e * share, north: north + n * share };
    });
  });
}

/** Distance flown, height of the wing, height of the ground, position, and time since the start. */
interface Step {
  readonly m: number;
  readonly z: number;
  readonly ground: number;
  readonly east: number;
  readonly north: number;
  readonly minutes: number;
}
type Lowest = Pick<Step, 'm' | 'east' | 'north'> & { readonly height: number };
interface Obstacles {
  /** The least height above the ground on the way, between the launch and the approach to the goal. */
  readonly lowest: Lowest | null;
  /** Passes every ridge at the least height, or at half of it on a path of the search. */
  readonly clears: boolean;
  /** The first contact with the ground before the goal. */
  readonly contact: Pick<Step, 'm' | 'east' | 'north'> | null;
}
/** Contact this close to the goal is the landing, m. */
const LANDING = 60;
/** Lower than this above the goal, the wing is on its approach, where it may be low, m. */
const APPROACH = 2 * CLEARANCE;
/** Share of the least height with which a path of the search is not refused. The search has only the heights of the cells. */
const PATH_SHARE = 0.5;
/** Checks the steps of a path. */
function obstaclesOn(steps: readonly Step[], isFound: boolean): Obstacles {
  const start = steps[0]!;
  const goal = steps.at(-1)!;
  const isLaunch = ({ m, ground }: Step): boolean => isLeaving(m, ground, start.ground);
  const over = ({ z, ground }: Step): number => z - ground;
  /* half of the height since the start, or above the goal, is enough if that is less */
  const least = ({ z }: Step): number => Math.min(clearanceAfter(start.z - z), clearanceAfter(z - goal.ground));
  const share = isFound ? PATH_SHARE : 1;
  const lowest = minBy(
    steps.filter(step => !isLaunch(step) && step.z - goal.ground >= APPROACH),
    over
  );
  const contact = steps.find(
    step =>
      Math.hypot(goal.east - step.east, goal.north - step.north) > LANDING &&
      over(step) < (isLaunch(step) ? -LAUNCH_BELOW : 0)
  );
  return {
    lowest: lowest && { height: over(lowest), m: lowest.m, east: lowest.east, north: lowest.north },
    clears: steps.every(step => isLaunch(step) || over(step) >= least(step) * share),
    contact: contact ?? null
  };
}
interface Flown extends Obstacles {
  readonly steps: readonly Step[];
  /** Distance where the wing can make no further progress, m. */
  readonly stoppedAt: number | null;
  /** Height above the ground on arrival, m; -Infinity without progress. */
  readonly arrivalHeight: number;
  readonly metres: number;
  readonly minutes: number;
  /** The glide ratio that the straight line to the goal needs, and the one of this wing in this air. */
  readonly neededRatio: number;
  readonly wingRatio: number;
  /** Mean wind along the path, m/s, positive from behind. */
  readonly tailwind: number;
  /** The wind is known on the whole path. */
  readonly hasWind: boolean;
}
/** The wind on a step is read at least this far above the ground, and this far below the wing, m. */
const OVER_GROUND = 60;
const BELOW_WING = 40;
/** With almost no usable height, report an unbounded requirement. Bound the measured ratio for short glides. */
const REQUIRED_DROP_M = 5;
const MIN_MEASURED_LOSS_M = 1;
/** Flies along straight legs over ground with this `height`, and measures the path. `isFound`: the path is a result of the search. */
export function fly(
  path: readonly Corner[],
  { alt, wing, wind, goalHeight }: GlideSetup,
  height: (east: number, north: number) => number,
  isFound = true
): Flown {
  const first = path[0]!;
  const steps: Step[] = [{ m: 0, z: alt, ground: height(...first), east: first[0], north: first[1], minutes: 0 }];
  let z = alt;
  let m = 0;
  let minutes = 0;
  let tailwindSum = 0;
  let hasWind = true;
  let stoppedAt: number | null = null;
  let obstacles: Obstacles | undefined;
  for (const { east, north, dx, dy, length } of stridesOf(path)) {
    const ground = height(east, north);
    const blows = wind(east, north, Math.max(ground + OVER_GROUND, z - BELOW_WING));
    hasWind &&= blows !== null;
    const [u, v] = blows ?? STILL_AIR;
    /* Keep sampling the terrain for the profile even where the wing cannot fly. */
    if (stoppedAt === null) {
      const lost = length * loss(wing, u, v, dx, dy);
      if (!Number.isFinite(lost)) {
        stoppedAt = m;
        obstacles = obstaclesOn(steps, isFound);
      } else {
        z -= lost;
        minutes += lost / (sinkOf(wing) || 1) / 60;
      }
    }
    m += length;
    tailwindSum += length * (u * dx + v * dy);
    steps.push({ m, z, ground, east, north, minutes });
  }
  const end = steps.at(-1)!;
  const drop = alt - end.ground - goalHeight;
  return {
    ...(obstacles ?? obstaclesOn(steps, isFound)),
    steps,
    stoppedAt,
    arrivalHeight: stoppedAt === null ? end.z - end.ground : -Infinity,
    metres: m,
    minutes,
    neededRatio: drop > REQUIRED_DROP_M ? m / drop : Infinity,
    wingRatio: stoppedAt === null ? m / Math.max(MIN_MEASURED_LOSS_M, alt - end.z) : 0,
    tailwind: m ? tailwindSum / m : 0,
    hasWind
  };
}
