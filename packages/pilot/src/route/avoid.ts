/** The way around airspace, below it or above it. */
import { by } from '@av/sky/math';
import { isCrossed, isPassed, limitsOn, limitsOver, worstZone, type AirZone, type Heights } from '../airspace.ts';
import { climbTo, LOW, within, type FlyingHeights } from './heights.ts';
import type { Piece } from './pieces.ts';

/** Least free height between airspaces, m. */
const MIN_FREE = 320;
export const roomBelow = (zone: AirZone, ground: number): boolean =>
  limitsOver(zone, ground)[0] >= ground + LOW + MIN_FREE;

/** The greatest free height in one piece between two limits. Zones can overlap. */
function freeBand([low, high]: Heights, taken: readonly Heights[]): Heights {
  let best: Heights = [low, low];
  let from = low;
  const keep = (to: number): void => {
    if (to - from > best[1] - best[0]) best = [from, to];
  };
  for (const [floor, ceiling] of [...taken].sort(by(heights => heights[0]))) {
    keep(Math.min(floor, high));
    from = Math.max(from, ceiling);
  }
  keep(high);
  return best;
}
interface Avoiding {
  readonly heights: FlyingHeights;
  /** The greatest height below airspace, m above the sea; Infinity without any above the wing. */
  readonly lid: number;
  /** The least height above airspace, m above the sea; -Infinity without any below the wing. */
  readonly base: number;
  /** The zone that leaves too little free height. */
  readonly zone: AirZone | null;
}
/** Without airspace that a wing has to avoid. */
export const NO_LIMITS = { lid: Infinity, base: -Infinity, zone: null };
/** The heights of a wing that stays out of airspace on a piece. `ground`: the lowest and the highest there. */
export function avoid(
  { from, to }: Pick<Piece, 'from' | 'to'>,
  ground: Heights,
  heights: FlyingHeights,
  zones: readonly AirZone[],
  below?: ReadonlySet<AirZone>
): Avoiding {
  const { floor, high } = heights;
  // The space below a shelf is fixed even where the top of lift changes.
  let shelf = Infinity;
  const met = zones.filter(zone => {
    if (!below?.has(zone)) return isPassed(zone, { from, to, ground, heights: [floor, high] });
    if (!isCrossed(zone, from, to)) return false;
    shelf = Math.min(shelf, limitsOn(zone, ground)[0]);
    return true;
  });
  const taken = met.map(zone => limitsOn(zone, ground));
  const [bottom, top] = freeBand([floor, shelf === Infinity ? high : shelf], taken);
  if (top - bottom < MIN_FREE) return { ...NO_LIMITS, heights, zone: worstZone(met) };
  const lid = climbTo(top < high ? top : shelf);
  const free = within(heights, [bottom, lid]);
  return {
    heights: free,
    lid,
    base: bottom > floor ? bottom : -Infinity,
    zone: null
  };
}
