/** Finds places by id, or by a touch on the map. */
import { valueOf, type SavedArea } from '@av/feed';
import { xNear, type Pos, type Spot } from '@av/pilot';
import { Cache } from '@av/air/cache';
import { minBy } from '@av/air/math';
import { update, canSaveAreas, feed, S, viewScale, type RequestedPlace } from '@av/state';
import { launchesInView } from '../map/launches.ts';

/** Places that were opened, for commands with an id. */
const opened = new Cache<string, Spot>(100);
export function register(spot: Spot): Spot {
  opened.put(spot.id, spot);
  return spot;
}
/** Set the pending or resolved side of the selection together. */
export function selectPlace(place: Spot | RequestedPlace): void {
  const known = 'at' in place;
  update(S, { site: known ? register(place) : null, requested: known ? null : place });
}
export const spotById = (id: string): Spot | null =>
  [S.site, ...S.saved, ...launchesInView().map(({ spot }) => spot)].find(spot => spot?.id === id) ??
  opened.get(id) ??
  null;

export const isSaved = ({ id }: Spot): boolean => S.saved.some(one => one.id === id);

/** The area of a starred launch. Only a star reads the areas, whose engine loads on the first read. */
export const launchArea = (spot: Spot): SavedArea | null =>
  (isSaved(spot) && canSaveAreas() && valueOf(feed().areas())?.forLaunch(spot.at)) || null;
/** A saved launch, and whether its area is whole offline. */
export const savedLabel = (spot: Spot): string =>
  launchArea(spot)?.status === 'whole' ? 'Saved for offline use' : 'Saved';

/** A touch this close to a launch selects it, px. */
const TOUCH_PX = 23;
export function launchNear([x, y]: Pos): Spot | null {
  const away = ({ at }: Spot): number => Math.hypot(xNear(at[0], x) - x, at[1] - y);
  const nearest = minBy(
    launchesInView().map(({ spot }) => spot),
    away
  );
  return nearest && away(nearest) < TOUCH_PX / viewScale() ? nearest : null;
}
