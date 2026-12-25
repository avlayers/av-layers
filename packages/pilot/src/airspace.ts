/** Airspace: which zones restrict a pilot, their limits over the ground, and whether a place is below one. */
import type { Zone } from '@av/sky';
import { boxOf, doMeet, inRing, type Box, type Pos } from './geo.ts';

/** A published limit, m above the sea or above the ground. */
export interface Bound {
  readonly metres: number;
  readonly overGround: boolean;
  /** The published flight level, if there is one. `metres` is then the least height it can have. */
  readonly level?: number;
}
export interface AirZone {
  readonly name: string;
  readonly kind: Zone['kind'];
  readonly floor: Bound;
  readonly ceiling: Bound;
  /** Outlines, and the holes in them. */
  readonly rings: readonly (readonly Pos[])[];
}

const boxes = new WeakMap<readonly Pos[], Box>();
/** A bounding box for a quick first test. */
function isNear(ring: readonly Pos[], from: Pos, to: Pos): boolean {
  const box = boxes.get(ring) ?? boxOf(ring);
  boxes.set(ring, box);
  const [left, top, right, bottom] = box;
  const isBeside = (from[0] < left && to[0] < left) || (from[0] > right && to[0] > right);
  return !isBeside && !(from[1] < top && to[1] < top) && !(from[1] > bottom && to[1] > bottom);
}
/** A place inside of a hole is in two rings, so an odd number of rings means inside. */
export const isUnder = ({ rings }: Pick<AirZone, 'rings'>, at: Pos): boolean =>
  rings.filter(ring => isNear(ring, at, at) && inRing(at, ring)).length % 2 === 1;
/** Whether the straight line between two places crosses a zone. */
export const isCrossed = (zone: Pick<AirZone, 'rings'>, from: Pos, to: Pos): boolean =>
  isUnder(zone, from) ||
  zone.rings.some(
    ring => isNear(ring, from, to) && ring.some((corner, i) => doMeet(from, to, ring.at(i - 1)!, corner))
  );

/** Whether a zone restricts a pilot. Notices do not. */
export const isRestrictive = ({ kind }: Pick<AirZone, 'kind'>): boolean => kind !== 'notice';
export const isClosed = ({ kind }: Pick<AirZone, 'kind'>): boolean => kind === 'nogo';

const heightOf = ({ metres, overGround }: Bound, ground: number): number => (overGround ? metres + ground : metres);
/** The limits of a zone over ground of a given height, m above the sea. A zone from sea level includes ground below the sea. */
export function limitsOver(
  { floor, ceiling }: Pick<AirZone, 'floor' | 'ceiling'>,
  ground: number
): readonly [low: number, high: number] {
  const low = heightOf(floor, ground);
  return [low <= 0 ? Math.min(low, ground) : low, heightOf(ceiling, ground)];
}
/** A zone that starts at most this high above the ground affects launch and landing, m. */
const AT_GROUND = 150;
/** Whether a launch or a landing at a given height is inside the zone. */
export function meetsGround(zone: Pick<AirZone, 'floor' | 'ceiling'>, ground: number): boolean {
  const [low, high] = limitsOver(zone, ground);
  return low <= ground + AT_GROUND && high > ground;
}
