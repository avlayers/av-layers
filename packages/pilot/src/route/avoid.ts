/** The way around airspace, below it or above it. */
import { by } from '@av/sky/math';
import { isCrossed, limitsOver, worstZone, type AirZone, type Heights } from '../airspace.ts';
import { within, type FlyingHeights } from './heights.ts';
import type { Piece } from './pieces.ts';

/** Least free height between airspaces, m. */
const MIN_FREE = 320;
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
  /** The zone that leaves too little free height. */
  readonly zone: AirZone | null;
}
/** The heights of a wing that stays out of airspace on a piece. `grounds`: heights of the ground there. */
export function avoid(
  { from, to }: Pick<Piece, 'from' | 'to'>,
  grounds: readonly number[],
  heights: FlyingHeights,
  zones: readonly AirZone[]
): Avoiding {
  const { floor, high } = heights;
  const [lowest, highest] = [Math.min(...grounds), Math.max(...grounds)];
  /* a limit above the ground is a height that changes along the way */
  const limitsOf = (zone: AirZone): Heights => [limitsOver(zone, lowest)[0], limitsOver(zone, highest)[1]];
  const met = zones.filter(zone => {
    const [bottom, top] = limitsOf(zone);
    return bottom < high && top > floor && isCrossed(zone, from, to);
  });
  const [bottom, top] = freeBand([floor, high], met.map(limitsOf));
  if (top - bottom < MIN_FREE) return { heights, lid: Infinity, zone: worstZone(met) };
  const free = within(heights, [bottom, top]);
  return { heights: free, lid: top < high ? free.high : Infinity, zone: null };
}
