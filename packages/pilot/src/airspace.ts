/** Airspace from a pilot's side: what it asks, where it begins and ends over the ground, and whether a place lies under it. */
import type { Zone } from '@av/sky';
import { boxOf, inRing, type Box, type Pos } from './geo.ts';

/** A limit as it is published, m: above the sea, or above the ground that lies under it. */
export interface Bound {
  readonly metres: number;
  readonly overGround: boolean;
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
/** Most zones are far from most places, and a rectangle says so at once. */
function isInside([x, y]: Pos, ring: readonly Pos[]): boolean {
  const box = boxes.get(ring) ?? boxOf(ring, 0);
  boxes.set(ring, box);
  const [left, top, right, bottom] = box;
  return x >= left && x <= right && y >= top && y <= bottom && inRing([x, y], ring);
}
/** A place in a hole of a zone lies inside of two rings, and outside of the zone. */
export const isUnder = ({ rings }: Pick<AirZone, 'rings'>, at: Pos): boolean =>
  rings.filter(ring => isInside(at, ring)).length % 2 === 1;

/** Asks something of a pilot who flies in; a notice only tells. */
export const binds = ({ kind }: Pick<AirZone, 'kind'>): boolean => kind !== 'notice';
export const isClosed = ({ kind }: Pick<AirZone, 'kind'>): boolean => kind === 'nogo';

const heightOf = ({ metres, overGround }: Bound, ground: number): number => (overGround ? metres + ground : metres);
/** Where a zone begins and ends over ground of a height, m above the sea. */
export const roomOver = (
  { floor, ceiling }: Pick<AirZone, 'floor' | 'ceiling'>,
  ground: number
): readonly [low: number, high: number] => [heightOf(floor, ground), heightOf(ceiling, ground)];
/** A zone that begins this near the ground is entered at take-off, m. */
const AT_GROUND = 150;
/** Whoever takes off or lands on ground of a height is in the zone. */
export function meetsGround(zone: Pick<AirZone, 'floor' | 'ceiling'>, ground: number): boolean {
  const [low, high] = roomOver(zone, ground);
  return low <= ground + AT_GROUND && high > ground;
}
