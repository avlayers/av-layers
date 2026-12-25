/** Airspace from a pilot's side: what it asks, where it begins and ends over the ground, and whether a place lies under it. */
import type { Zone } from '@av/sky';
import { boxOf, doMeet, inRing, type Box, type Pos } from './geo.ts';

/** A limit as it is published, m: above the sea, or above the ground that lies under it. */
export interface Bound {
  readonly metres: number;
  readonly overGround: boolean;
  /** The flight level it is published as. That moves with the air; the metres count it where it takes the most room. */
  readonly level?: number;
}
export interface AirZone {
  readonly name: string;
  readonly kind: Zone['kind'];
  readonly floor: Bound;
  readonly ceiling: Bound;
  /** Outlines and the holes in them. */
  readonly rings: readonly (readonly Pos[])[];
}

const boxes = new WeakMap<readonly Pos[], Box>();
/** Most zones are far from most lines, and a rectangle says so at once. */
function isNear(ring: readonly Pos[], from: Pos, to: Pos): boolean {
  const box = boxes.get(ring) ?? boxOf(ring);
  boxes.set(ring, box);
  const [left, top, right, bottom] = box;
  const isBeside = (from[0] < left && to[0] < left) || (from[0] > right && to[0] > right);
  return !isBeside && !(from[1] < top && to[1] < top) && !(from[1] > bottom && to[1] > bottom);
}
/** A place in a hole of a zone lies inside of two rings, and outside of the zone. */
export const isUnder = ({ rings }: Pick<AirZone, 'rings'>, at: Pos): boolean =>
  rings.filter(ring => isNear(ring, at, at) && inRing(at, ring)).length % 2 === 1;
/** Whether the straight line between two places leads through a zone. */
export const isCrossed = (zone: Pick<AirZone, 'rings'>, from: Pos, to: Pos): boolean =>
  isUnder(zone, from) ||
  zone.rings.some(
    ring => isNear(ring, from, to) && ring.some((corner, i) => doMeet(from, to, ring.at(i - 1)!, corner))
  );

/** Asks something of a pilot who flies in; a notice only tells. */
export const binds = ({ kind }: Pick<AirZone, 'kind'>): boolean => kind !== 'notice';
export const isClosed = ({ kind }: Pick<AirZone, 'kind'>): boolean => kind === 'nogo';

const heightOf = ({ metres, overGround }: Bound, ground: number): number => (overGround ? metres + ground : metres);
/** Where a zone begins and ends over ground of a height, m above the sea. One that begins at the sea begins at the ground where that lies lower. */
export function roomOver(
  { floor, ceiling }: Pick<AirZone, 'floor' | 'ceiling'>,
  ground: number
): readonly [low: number, high: number] {
  const low = heightOf(floor, ground);
  return [low <= 0 ? Math.min(low, ground) : low, heightOf(ceiling, ground)];
}
/** A zone that begins this near the ground is entered at take-off, m. */
const AT_GROUND = 150;
/** Whoever takes off or lands on ground of a height is in the zone. */
export function meetsGround(zone: Pick<AirZone, 'floor' | 'ceiling'>, ground: number): boolean {
  const [low, high] = roomOver(zone, ground);
  return low <= ground + AT_GROUND && high > ground;
}
