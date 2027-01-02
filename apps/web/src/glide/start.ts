/** The start of a glide. */
import { blank, missing, ready, valueOf, type Reading } from '@av/feed';
import {
  boxAround,
  distance,
  GROUND_CELL,
  isBare,
  isOnlyNamed,
  latLon,
  placeId,
  reachesPast,
  searchRadius,
  type GlideMap,
  type Pos,
  type Relief,
  type Spot
} from '@av/pilot';
import { Cache, perObject } from '@av/air/cache';
import { feed, launchAt, positionKey, S } from '@av/state';
import { slopeAt } from '../places/slope.ts';

/** Radius of the ground that is loaded around the start, m. */
const AROUND = 26_000;
/** Distance between two heights of the ground beyond it, about half the cells of the searches that read it, m. */
const FAR_CELL = 300;
/** Starts whose range reached past the ground around them. A start stays far while it is remembered, also at another height or wind. */
const farStarts = new Cache<string, true>(8);
/** From now on the glide from this start reads its ground, wind and airspace as far as a search goes. */
export const goFar = (at: Pos): void => void farStarts.put(positionKey(at), true);
const isFar = (at: Pos): boolean =>
  !!farStarts.get(positionKey(at)) || (S.glide.goal !== null && distance(S.glide.goal, at) > AROUND);
/** Whether a search ended at the edge of the ground around its start. It scans every cell, and a frame asks it many times. */
const endsAtEdge = perObject((map: GlideMap): boolean => reachesPast(map, AROUND));
/** Whether a search ended at the edge of the ground around its start, which it did not read beyond. */
export const reachesOut = (map: GlideMap): boolean => !isFar(map.at) && endsAtEdge(map);
/** Radius of the ground, wind and airspace of the glide, m: around the start, or as far as a search goes. */
export const radiusOf = (at: Pos): number => (isFar(at) ? searchRadius(at) : AROUND);
const nearGround = (at: Pos): Reading<Relief> => feed().relief(boxAround(at, AROUND), GROUND_CELL);
/** The fine ground, and where its tiles end outside the box around the start, the coarser one. Unknown ground in the box stays unknown. */
const joinedGround = new Cache<string, Relief>(4);
function nearAndFar(at: Pos, near: Relief, far: Relief): Relief {
  const box = boxAround(at, AROUND);
  const [x0, y0, x1, y1] = box;
  const make = (): Relief => ({
    at: (x, y) => (x >= x0 && x <= x1 && y >= y0 && y <= y1 ? near.at(x, y) : (near.at(x, y) ?? far.at(x, y)))
  });
  return joinedGround.of(box.join(), make, [near, far]);
}
/** The ground of the glide. Unknown ground beyond is a wall if the coarser ground fails. */
export function reliefAround(at: Pos): Reading<Relief> {
  const near = nearGround(at);
  if (!isFar(at) || near.state !== 'ready') return near;
  const far = feed().relief(boxAround(at, searchRadius(at)), FAR_CELL);
  if (far.state === 'loading') return far;
  const known = valueOf(far);
  return known ? ready(nearAndFar(at, near.value, known), near.rest) : near;
}

export interface Start {
  readonly at: Pos;
  /** Height at the start, and of the ground there, m above the sea. */
  readonly alt: number;
  readonly ground: number;
  /** The launch or the slope; null in the air over a place that is no launch. */
  readonly spot: Spot | null;
  /** Too high above the ground for a launch. */
  readonly isInAir: boolean;
}
/** From this height above the ground the start is in the air, m. */
const IN_THE_AIR = 100;
/** A saved name can warn of a closure. A pilot may have renamed it, so it cannot rule one out. */
export function savedClosure(at: Pos): Spot | undefined {
  const id = placeId(latLon(at));
  return S.saved.find(one => one.closed && one.kind === 'launch' && one.id === id);
}
function launchUnder({ at, spot }: NonNullable<typeof S.glide.from>): Reading<Spot | null> {
  if (spot && !isBare(spot)) return ready(spot);
  const found = launchAt(at);
  if (valueOf(found)) return found;
  const closed = savedClosure(at);
  if (closed) return ready(closed);
  if (spot && (spot.closed || found.state === 'ready')) return ready(spot);
  return found.state === 'blank' && S.glide.startHeight >= IN_THE_AIR ? ready(null) : found;
}
/** The launch or ground the glide is waiting for; null without a start. */
export function glideGround(): Reading<unknown> | null {
  const { from } = S.glide;
  if (!from) return null;
  const ground = missing(launchUnder(from)) ?? reliefAround(from.at);
  // Surrounding tiles can be ready while the start itself is missing.
  if (ground.state === 'ready' && ground.value.at(...from.at) === null) return ground.rest ?? blank('failed');
  return ground;
}
/** The launch or the slope at a place. Null while loading. */
function placeUnder(at: Pos, launch: Spot | null): Spot | null {
  if (launch && !isOnlyNamed(launch)) return launch;
  const relief = valueOf(nearGround(at));
  const slope = relief && slopeAt(at, relief);
  return launch && slope ? { ...launch, alt: slope.alt } : slope;
}
export function glideStart(): Start | null {
  const { from, startHeight } = S.glide;
  if (!from) return null;
  const { at } = from;
  const launch = launchUnder(from);
  if (launch.state !== 'ready') return null;
  const place = placeUnder(at, launch.value);
  if (!place || isOnlyNamed(place)) return null;
  const { alt: ground, kind } = place;
  const isInAir = startHeight >= IN_THE_AIR;
  return { at, alt: ground + startHeight, ground, spot: isInAir && kind !== 'launch' ? null : place, isInAir };
}
