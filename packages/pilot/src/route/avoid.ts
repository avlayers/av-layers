/** The way around airspace, below it or above it. */
import { by } from '@av/sky/math';
import { isPassed, limitsOn, worstZone, type AirZone, type Heights } from '../airspace.ts';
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
  zones: readonly AirZone[]
): Avoiding {
  const { floor, high } = heights;
  const met = zones.filter(zone => isPassed(zone, { from, to, ground, heights: [floor, high] }));
  const taken = met.map(zone => limitsOn(zone, ground));
  const [bottom, top] = freeBand([floor, high], taken);
  if (top - bottom < MIN_FREE) return { ...NO_LIMITS, heights, zone: worstZone(met) };
  const free = within(heights, [bottom, top]);
  return {
    heights: free,
    lid: top < high ? free.high : Infinity,
    base: bottom > floor ? bottom : -Infinity,
    zone: null
  };
}
