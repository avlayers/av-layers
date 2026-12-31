/** The wind relative to a slope. */
import { angleBetween, octant } from './math.ts';

/** How well a wind direction suits a launch: 2 good, 1 possible, 0 no. */
export type Fit = 0 | 1 | 2;
export interface Slope {
  /** Its direction, degrees; null on flat ground. */
  readonly faces: number | null;
  /** The fit of the eight wind directions from north. A slope without a launch has none. */
  readonly sectors?: readonly Fit[];
}
/** Where a wind at launch comes from: up the slope, across it, or over the ridge. */
export type Side = 'front' | 'side' | 'behind';
/** Angles to the direction of the slope from which a wind is across, and from which it comes from behind, degrees. */
const ACROSS = 60;
/** Rounded acos(-0.2) in degrees, replacing the original downslope component test in d7e5e0921 (#1542). */
const BEHIND = 101.5;
function sideOfSlope(from: number, faces: number | null): Side {
  const angle = faces === null ? 0 : angleBetween(from, faces);
  if (angle > BEHIND) return 'behind';
  return angle < ACROSS ? 'front' : 'side';
}
/** The sides that a fit allows. A launch can have several slopes, and a good wind blows up one of them. */
const SIDES: Readonly<Record<Fit, Readonly<Record<Side, Side>>>> = {
  2: { front: 'front', side: 'front', behind: 'front' },
  1: { front: 'front', side: 'side', behind: 'side' },
  0: { front: 'side', side: 'side', behind: 'behind' }
};
export function sideOf(from: number, { faces, sectors }: Slope): Side {
  const side = sideOfSlope(from, faces);
  const fit = sectors?.[octant(from)];
  return fit === undefined ? side : SIDES[fit][side];
}
