/** The start of a glide. */
import { valueOf, type Reading } from '@av/feed';
import { boxAround, GROUND_CELL, isBare, isOnlyNamed, type Pos, type Relief, type Spot } from '@av/pilot';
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
/** The ground around the start; null without a start. */
export function glideGround(): Reading<unknown> | null {
  const { from } = S.glide;
  return from && reliefAround(from.at);
}
/** The launch or the slope at a place. Null while loading. */
function placeUnder(at: Pos, opened: Spot | null): Spot | null {
  if (opened && !isBare(opened)) return opened;
  const found = launchAt(at);
  if (!opened && found.state === 'loading') return null;
  const launch = valueOf(found) ?? opened;
  if (launch && !isOnlyNamed(launch)) return launch;
  const relief = valueOf(reliefAround(at));
  const slope = relief && slopeAt(at, relief);
  return launch && slope ? { ...launch, alt: slope.alt } : slope;
}
/** From this height above the ground the start is in the air, m. */
const IN_THE_AIR = 100;
export function glideStart(): Start | null {
  const { from, startHeight } = S.glide;
  if (!from) return null;
  const { at, spot } = from;
  const place = placeUnder(at, spot);
  if (!place || isOnlyNamed(place)) return null;
  const { alt: ground, kind } = place;
  const isInAir = startHeight >= IN_THE_AIR;
  return { at, alt: ground + startHeight, ground, spot: isInAir && kind !== 'launch' ? null : place, isInAir };
}
