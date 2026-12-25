/** Which place an id or a position means. */
import { mapReading, ready, valueOf, whole, type Reading } from '@av/feed';
import { distance, squareAround, type Pos, type Spot } from '@av/pilot';
import { leastBy } from '@av/sky/math';
import { S } from '../core/state.ts';
import { feed } from '../core/world.ts';
import { launchesInView } from '../map/launches.ts';

/** Every place the app has met, so a command can name it by id. */
const met = new Map<string, Spot>();
export function meet(spot: Spot): Spot {
  met.set(spot.id, spot);
  return spot;
}
export const spotById = (id: string): Spot | null =>
  [S.site, ...S.saved, ...launchesInView().map(({ spot }) => spot)].find(spot => spot?.id === id) ??
  met.get(id) ??
  null;

export const isSaved = ({ id }: Spot): boolean => S.saved.some(one => one.id === id);

/** A launch this close to a finger wins over the bare ground beside it, px. */
const FINGER_PX = 23;
export function launchNear([x, y]: Pos): Spot | null {
  const away = ({ at }: Spot): number => Math.hypot(at[0] - x, at[1] - y);
  const nearest = leastBy(
    launchesInView().map(({ spot }) => spot),
    away
  );
  return nearest && away(nearest) < FINGER_PX / S.map.k ? nearest : null;
}

/** Launches are looked up in a box this far around a position, units, and are the same place this close to it, m: links round to one. */
const AROUND = 1;
const SAME_M = 2;
/** The launch at exactly this place. null once it is certain that there is none; another one a few steps away works in other winds. */
export function launchAt(at: Pos): Reading<Spot | null> {
  const around = feed().launches(squareAround(at, AROUND));
  const away = (spot: Spot): number => distance(spot.at, at);
  const nearest = leastBy(valueOf(around) ?? [], away);
  return nearest && away(nearest) < SAME_M ? ready(nearest) : mapReading(whole(around), () => null);
}
