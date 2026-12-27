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
  /** The least height above airspace; -Infinity without any. */
  readonly base: number;
  readonly sinks: number;
}
/** The least height at the beginning of every stretch from which the wing glides to the landing, over all ridges and all airspace on the way. */
export function heightsNeeded(stretches: readonly Sinking[], landing: number | null): readonly number[] {
  let next = landing === null ? Infinity : landing + CLEARANCE;
  return stretches
    .toReversed()
    .map(({ grounds, base, sinks }) => {
      if (!Number.isFinite(sinks)) {
        next = Infinity;
        return next;
      }
      const over = grounds?.map((ground, i) => ground + CLEARANCE + (sinks * i) / (grounds.length - 1)) ?? [Infinity];
      next = Math.max(Math.max(next, base) + sinks, ...over);
      return next;
    })
    .toReversed();
}

interface Climbing {
  readonly heights: FlyingHeights | null;
  /** Top of the lift; null without any. */
  readonly top: number | null;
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
/** The heights of the wing on a stretch: as it comes, after a climb there, and at the end. */
export interface Passage {
  readonly comes: number;
  readonly climbs: number;
  readonly ends: number;
}
/**
 * A climb where the wing gets low, then a glide, and the last glide from where the landing is in reach. Without lift there is no climb: the
 * way then only stays above the ground.
 */
export function passagesOn(
  stretches: readonly Climbing[],
  [from, to]: readonly [start: number | null, end: number | null]
): readonly Passage[] {
  let z = (from ?? 0) + AT_START;
  let isClimbing = true;
  const allowed = heightsAllowed(stretches);
  return stretches.map(({ heights, top, sinks, needs }, i) => {
    const { floor, low, high } = heights ?? UNKNOWN;
    const comes = z;
    const isLastGlide = z >= needs;
    if (!isLastGlide && (isClimbing || z < low || z - sinks < floor)) {
      /* The minimum band for sampling wind may extend above the lift. Do not climb to its top there. */
      const reachable = top === null ? high : Math.max(floor, comes, climbTo(top));
      z = Math.min(high, reachable, allowed[i]!);
    }
    const climbs = top === null ? Math.min(comes, z) : z;
    isClimbing = z - sinks < low;
    z = isLastGlide ? z - sinks : Math.max(z - sinks, floor);
    return { comes, climbs, ends: i === stretches.length - 1 ? (to ?? 0) + AT_END : z };
  });
}
/** Metres along the route, and height above the sea. */
export type Way = readonly (readonly [metres: number, z: number])[];
/** The heights that are drawn. */
export const wayOf = (
  stretches: readonly { readonly metres: number; readonly length: number }[],
  passages: readonly Passage[]
): Way => [
  [0, passages[0]!.comes],
  ...stretches.flatMap(({ metres, length }, i): Way => {
    const { comes, climbs, ends } = passages[i]!;
    const end = [metres + length, ends] as const;
    return climbs === comes ? [end] : [[metres, climbs], end];
  })
];
/** Sums of the same lengths in another order differ by less than this, m. */
export const SAME = 1;
/** Height at a distance from the start; after a climb there. */
export function heightOn(way: Way, metres: number): number {
  const next = way.findIndex(([at]) => at > metres + SAME);
  if (next < 0) return way.at(-1)![1];
  const [[a, low], [b, high]] = [way[Math.max(0, next - 1)]!, way[next]!];
  return mix(low, high, clamp((metres - a) / (b - a)));
}
