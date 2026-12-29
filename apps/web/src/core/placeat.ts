/** Places by their position: the launch there, or the place itself. */
import { LOADING, mapReading, ready, valueOf, whole, type Reading } from '@av/feed';
import { distance, isBare, isOnlyNamed, routeLine, squareAround, xNear, xy, type Pos, type Spot } from '@av/pilot';
import { minBy } from '@av/sky/math';
import { feed } from './feed.ts';
import { S, type RequestedPlace } from './state.ts';

/** Half the side of the box in which launches are searched, units: at least 100 m. */
const AROUND = 2;
/** The nearest launch within some metres; null if there is none. */
function launchWithin(metres: number, at: Pos): Reading<Spot | null> {
  const base = routeLine([at])[0]!;
  const around = feed().launches(squareAround(base, AROUND));
  const away = (spot: Spot): number => distance(spot.at, base);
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
export const isSamePlace = (one: Pos, other: Pos): boolean =>
  distance(one, [xNear(other[0], one[0]), other[1]]) < SAME_M;

/** Keep the listed launch and its restrictions while its terrain loads. Only an unlisted position is a pin. */
export function requestedPlace(place: RequestedPlace): Reading<Spot> {
  const at = xy(place.lat, place.lon);
  const launch = launchAt(at);
  if (launch.state !== 'ready') return launch;
  const listed = launch.value;
  if (!listed) return feed().spot(place, place.name);
  if (!isOnlyNamed(listed)) return ready(listed);
  /* The first draw defers terrain for the list. Ask for the height here, keeping the listed wind checks pending. */
  const ground = feed().spot(listed);
  if (ground.state !== 'ready') return listed.closed ? ready(listed) : ground;
  return ready({ ...listed, alt: ground.value.alt });
}
/** The place of the open pane, or why it is missing. */
export function siteNow(): Reading<Spot> {
  if (S.site) return ready(S.site);
  return S.requested ? requestedPlace(S.requested) : LOADING;
}
