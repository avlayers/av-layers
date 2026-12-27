/** Airspace: which zones restrict a pilot, their limits over the ground, and whether a place is below one. */
import type { Zone } from '@av/sky';
import { boxOf, doMeet, inRing, type Box, type Pos } from './geo.ts';

/** A published limit, m above the sea or above the ground. */
export interface Bound {
  readonly metres: number;
  readonly overGround: boolean;
  /** The published flight level, if there is one. Its height changes with the pressure: `metres` is the least one of a floor, the greatest of a ceiling. */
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
export function limitsOver({ floor, ceiling }: Pick<AirZone, 'floor' | 'ceiling'>, ground: number): Heights {
  const low = heightOf(floor, ground);
  return [low <= 0 ? Math.min(low, ground) : low, heightOf(ceiling, ground)];
}
/** From the lower to the higher of two heights, m above the sea. */
export type Heights = readonly [low: number, high: number];
const meets = (zone: Pick<AirZone, 'floor' | 'ceiling'>, ground: number, [from, to]: Heights): boolean => {
  const [low, high] = limitsOver(zone, ground);
  return low <= to && high > from;
};
/** A straight piece of a way: its ends, the lowest and the highest ground below it, and the heights of the wing. */
interface WayPiece {
  readonly from: Pos;
  readonly to: Pos;
  readonly ground: Heights;
  readonly heights: Heights;
}
/** The limits of a zone on a piece. One above the ground is a height that changes along the way: the lowest floor and the highest ceiling count. */
export const limitsOn = (zone: Pick<AirZone, 'floor' | 'ceiling'>, [lowest, highest]: Heights): Heights => [
  limitsOver(zone, lowest)[0],
  limitsOver(zone, highest)[1]
];
/** Whether a wing passes a zone on a piece of its way. */
export function isPassed(zone: AirZone, { from, to, ground, heights: [low, high] }: WayPiece): boolean {
  const [floor, ceiling] = limitsOn(zone, ground);
  return floor < high && ceiling > low && isCrossed(zone, from, to);
}
/** A zone that starts at most this high above the ground affects launch and landing, m. */
const AT_GROUND = 150;
const nearGround = (ground: number): Heights => [ground, ground + AT_GROUND];
/** Whether a launch or a landing at a given height is inside the zone. */
export const meetsGround = (zone: Pick<AirZone, 'floor' | 'ceiling'>, ground: number): boolean =>
  meets(zone, ground, nearGround(ground));

/** The zone that restricts a pilot most. */
export const worstZone = <Z extends AirZone>(zones: readonly Z[]): Z | null =>
  zones.find(isClosed) ?? zones.find(isRestrictive) ?? null;
/** The worst zone over a place that a pilot meets between two heights. */
export const zoneOver = <Z extends AirZone>(at: Pos, ground: number, heights: Heights, zones: readonly Z[]): Z | null =>
  worstZone(zones.filter(zone => meets(zone, ground, heights) && isUnder(zone, at)));
/** The worst zone at a launch or a landing. */
export const zoneOnGround = <Z extends AirZone>(at: Pos, ground: number, zones: readonly Z[]): Z | null =>
  zoneOver(at, ground, nearGround(ground), zones);
