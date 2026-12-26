/** The heights of a wing along a route, m above the sea. */
import { clamp, mix } from '@av/sky/math';
import type { Heights } from '../airspace.ts';
import { CLEARANCE } from '../glide/search.ts';

/** The range of heights in which the wing can fly on a stretch. */
export interface FlyingHeights {
  /** The least height over the ground. */
  readonly floor: number;
  /** A climb starts at `low` and ends at `high`. Without a climb the wing glides from `high` to `low`. */
  readonly low: number;
  readonly high: number;
}
/** Least height above the ground, m. */
export const LOW = 200;
/** A climb ends this far below the top of the lift, and starts at most this far below its end, m. */
const UNDER_TOP = 100;
const USED = 900;
/** Least height of a climb, m. */
const LEAST = 100;
/** Height above the ground at the launch and at the landing, m. */
export const AT_START = 60;
const AT_END = 20;

/** The end of a climb. */
export const climbTo = (top: number | null): number => (top === null ? -Infinity : top - UNDER_TOP);
/** A wing comes with `arriving` at most, and `sinks` on the stretch if it does not climb. */
export function flyingHeights(ground: number, top: number | null, arriving = -Infinity, sinks = 0): FlyingHeights {
  const floor = ground + LOW;
  const climbed = Math.max(floor + LEAST, climbTo(top));
  const high = Math.max(climbed, arriving);
  return { floor, low: Math.max(floor, high - (arriving > climbed ? sinks : USED)), high };
}
/** The same heights in a free band, below airspace as far as below the top of the lift. */
export function within(heights: FlyingHeights, [bottom, top]: Heights): FlyingHeights {
  const { floor, low, high } = heights;
  if (bottom <= floor && top >= high) return heights;
  const end = top < high ? top - UNDER_TOP : high;
  return { floor: bottom, low: Math.max(bottom, Math.min(low, end - LEAST)), high: end };
}
export const meanHeight = ({ low, high }: FlyingHeights): number => (low + high) / 2;

interface Sinking {
  /** Heights of the ground at equal distances from its beginning to its end; null if they are not known. */
  readonly grounds: readonly number[] | null;
  readonly sinks: number;
}
/** The least height at the beginning of every stretch from which the wing glides to the landing, over all ridges on the way. */
export function heightsNeeded(stretches: readonly Sinking[], landing: number | null): readonly number[] {
  let next = landing === null ? Infinity : landing + CLEARANCE;
  return stretches
    .toReversed()
    .map(({ grounds, sinks }) => {
      const over = grounds?.map((ground, i) => ground + CLEARANCE + (sinks * i) / (grounds.length - 1)) ?? [Infinity];
      next = Math.max(next + sinks, ...over);
      return next;
    })
    .toReversed();
}

/** Metres along the route, and height above the sea. */
export type Way = readonly (readonly [metres: number, z: number])[];
interface Climbing {
  /** Distance of its beginning from the start, and its length, m. */
  readonly metres: number;
  readonly length: number;
  readonly heights: FlyingHeights | null;
  /** The greatest height below airspace; Infinity without any. */
  readonly lid: number;
  readonly sinks: number;
  readonly needs: number;
}
const UNKNOWN = flyingHeights(0, null);
/** The greatest height at the beginning of every stretch from which the wing glides below the airspace ahead. */
function heightsAllowed(stretches: readonly Climbing[]): readonly number[] {
  let next = Infinity;
  return stretches
    .toReversed()
    .map(({ lid, sinks }) => {
      next = Math.min(lid, next + sinks);
      return next;
    })
    .toReversed();
}
/** The heights that are drawn: a climb where the wing gets low, then a glide, and the last glide from where the landing is in reach. */
export function flownWay(
  stretches: readonly Climbing[],
  metres: number,
  [from, to]: readonly [start: number | null, end: number | null]
): Way {
  let z = (from ?? 0) + AT_START;
  let isClimbing = true;
  const way: [metres: number, z: number][] = [[0, z]];
  const allowed = heightsAllowed(stretches);
  for (const [i, { metres: at, length, heights, sinks, needs }] of stretches.entries()) {
    const { floor, low, high } = heights ?? UNKNOWN;
    const isLastGlide = z >= needs;
    if (!isLastGlide && (isClimbing || z < low)) {
      z = Math.min(high, allowed[i]!);
      way.push([at, z]);
    }
    z -= sinks;
    isClimbing = z < low;
    way.push([at + length, isLastGlide ? z : Math.max(z, floor)]);
  }
  way[way.length - 1] = [metres, (to ?? 0) + AT_END];
  return way;
}
/** Sums of the same lengths in another order differ by less than this, m. */
export const SAME = 1;
/** Height at a distance from the start; after a climb there. */
export function heightOn(way: Way, metres: number): number {
  const next = way.findIndex(([at]) => at > metres + SAME);
  if (next < 0) return way.at(-1)![1];
  const [[a, low], [b, high]] = [way[Math.max(0, next - 1)]!, way[next]!];
  return mix(low, high, clamp((metres - a) / (b - a)));
}
