/** Places by their position: the launch there, or the place itself. */
import { LOADING, mapReading, ready, valueOf, whole, type Reading } from '@av/feed';
import { distance, isBare, squareAround, xy, type Pos, type Spot } from '@av/pilot';
import { minBy } from '@av/sky/math';
import { feed } from './feed.ts';
import { S, type RequestedPlace } from './state.ts';

/** Half the side of the box in which launches are searched, units: at least 100 m. */
const AROUND = 2;
/** The nearest launch within some metres; null if there is none. */
function launchWithin(metres: number, at: Pos): Reading<Spot | null> {
  const around = feed().launches(squareAround(at, AROUND));
  const away = (spot: Spot): number => distance(spot.at, at);
  const nearest = minBy(valueOf(around) ?? [], away);
  return nearest && away(nearest) < metres ? ready(nearest) : mapReading(whole(around), () => null);
}
/** The precision of positions in links, m. A launch a few metres away is another one, with other wind directions. */
const LINK_M = 2;
export const launchAt = (at: Pos): Reading<Spot | null> => launchWithin(LINK_M, at);
/** The launch at a position with its ground; null while that is loading too. */
export function completeAt(at: Pos): Spot | null {
  const launch = valueOf(launchAt(at));
  return launch && !isBare(launch) ? launch : null;
}
/** A turnpoint this close to a launch is that launch, m. */
const TURNPOINT_M = 80;
export const launchOfTurnpoint = (at: Pos): Reading<Spot | null> => launchWithin(TURNPOINT_M, at);

/** Two positions this close together are the same place for the app, m. */
const SAME_M = 20;
export const isSamePlace = (one: Pos, other: Pos): boolean => distance(one, other) < SAME_M;

/** The launch at a requested place, or the place itself. A launch without its ground has the state of that. */
export function requestedPlace(place: RequestedPlace): Reading<Spot> {
  const at = xy(place.lat, place.lon);
  const launch = launchAt(at);
  if (launch.state === 'loading') return launch;
  const known = completeAt(at);
  return known ? ready(known) : feed().spot(place, place.name);
}
/** The place of the open pane, or why it is missing. */
export function siteNow(): Reading<Spot> {
  if (S.site) return ready(S.site);
  return S.requested ? requestedPlace(S.requested) : LOADING;
}
