/** Which place an id or a position means. */
import { valueOf } from '@av/feed';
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

/** Launches are looked up in a box this far around a position, units, and count as standing there this close, m. */
const AROUND = 4;
const SAME_M = 80;
/** The launch that stands at a place. undefined while the launches there are on their way. */
export function launchAt(at: Pos): Spot | null | undefined {
  const launches = valueOf(feed().launches(squareAround(at, AROUND)));
  return launches ? (launches.find(spot => distance(spot.at, at) < SAME_M) ?? null) : undefined;
}
