/** Finds places by id or by position. */
import { mapReading, ready, valueOf, whole, type Reading } from '@av/feed';
import { distance, squareAround, type Pos, type Spot } from '@av/pilot';
import { leastBy } from '@av/sky/math';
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
  const nearest = leastBy(
    launchesInView().map(({ spot }) => spot),
    away
  );
  return nearest && away(nearest) < TOUCH_PX / S.map.k ? nearest : null;
}

/** Half the side of the box in which launches are searched, units, and the precision of positions in links, m. */
const AROUND = 1;
const SAME_M = 2;
/** The launch at a position, or null if there is none. A launch a few metres away is another one, with other wind directions. */
export function launchAt(at: Pos): Reading<Spot | null> {
  const around = feed().launches(squareAround(at, AROUND));
  const away = (spot: Spot): number => distance(spot.at, at);
  const nearest = leastBy(valueOf(around) ?? [], away);
  return nearest && away(nearest) < SAME_M ? ready(nearest) : mapReading(whole(around), () => null);
}
