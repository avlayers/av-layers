/** Finds places by id or by position. */
import { mapReading, ready, valueOf, whole, type Reading } from '@av/feed';
import { distance, latLon, spotOn, squareAround, type Pos, type Relief, type Spot } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { minBy } from '@av/sky/math';
import { feed } from '../core/feed.ts';
import { S } from '../core/state.ts';
import { launchesInView } from '../map/launches.ts';

/** Places that were opened, for commands with an id. */
const opened = new Map<string, Spot>();
export function register(spot: Spot): Spot {
  opened.set(spot.id, spot);
  return spot;
}
export const spotById = (id: string): Spot | null =>
  [S.site, ...S.saved, ...launchesInView().map(({ spot }) => spot)].find(spot => spot?.id === id) ??
  opened.get(id) ??
  null;

export const isSaved = ({ id }: Spot): boolean => S.saved.some(one => one.id === id);

/** A touch this close to a launch selects it, px. */
const TOUCH_PX = 23;
export function launchNear([x, y]: Pos): Spot | null {
  const away = ({ at }: Spot): number => Math.hypot(at[0] - x, at[1] - y);
  const nearest = minBy(
    launchesInView().map(({ spot }) => spot),
    away
  );
  return nearest && away(nearest) < TOUCH_PX / S.map.k ? nearest : null;
}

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
const SAME_M = 2;
export const launchAt = (at: Pos): Reading<Spot | null> => launchWithin(SAME_M, at);
/** A turnpoint this close to a launch is that launch, m. */
const TURNPOINT_M = 80;
export const launchOfTurnpoint = (at: Pos): Reading<Spot | null> => launchWithin(TURNPOINT_M, at);

const slopes = new Cache<string, Spot>(8);
/** The slope at a place as a launch. Null if its ground is not known. */
export function slopeAt(at: Pos, relief: Relief): Spot | null {
  const place = { ...latLon(at), id: `slope ${at.join()}`, name: '', area: '', kind: 'pin' } as const;
  return slopes.of(place.id, () => spotOn(relief, place), [relief]);
}
