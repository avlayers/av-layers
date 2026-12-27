/** The start of a glide. */
import { missing, ready, valueOf, type Reading } from '@av/feed';
import {
  boxAround,
  GROUND_CELL,
  isBare,
  isOnlyNamed,
  latLon,
  placeId,
  type Pos,
  type Relief,
  type Spot
} from '@av/pilot';
import { feed } from '../core/feed.ts';
import { S } from '../core/state.ts';
import { launchAt } from '../core/placeat.ts';
import { slopeAt } from '../places/slope.ts';

/** Radius of the ground that is loaded around the start, m. */
export const AROUND = 26_000;
export const reliefAround = (at: Pos): Reading<Relief> => feed().relief(boxAround(at, AROUND), GROUND_CELL);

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
function launchUnder({ at, spot }: NonNullable<typeof S.glide.from>): Reading<Spot | null> {
  if (spot && !isBare(spot)) return ready(spot);
  const found = launchAt(at);
  if (valueOf(found)) return found;
  const id = placeId(latLon(at));
  const closed = S.saved.find(one => one.closed && one.kind === 'launch' && one.id === id);
  if (closed) return ready(closed);
  if (spot && (spot.closed || found.state === 'ready')) return ready(spot);
  return found.state === 'blank' && S.glide.startHeight >= IN_THE_AIR ? ready(null) : found;
}
/** The launch or ground the glide is waiting for; null without a start. */
export function glideGround(): Reading<unknown> | null {
  const { from } = S.glide;
  return from && (missing(launchUnder(from)) ?? reliefAround(from.at));
}
/** The launch or the slope at a place. Null while loading. */
function placeUnder(at: Pos, launch: Spot | null): Spot | null {
  if (launch && !isOnlyNamed(launch)) return launch;
  const relief = valueOf(reliefAround(at));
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
