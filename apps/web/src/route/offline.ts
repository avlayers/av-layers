/**
 * The route kept offline, in `ROUTE_OFFLINE_KEY` as v1 keeps it: the offline areas follow it. It follows the pilot's edits of that route
 * and their undo, as v1's `offlineAfter`: loading, replacing or clearing the route leaves it, and an edit past one area drops it. While
 * the areas load, an edit keeps its line, which has no area if it is too wide.
 */
import { valueOf, type Areas, type SavedArea } from '@av/feed';
import { decodeLine, encodePoints, type Pos } from '@av/pilot';
import { canSaveAreas, feed } from '@av/state';
import { localStore, read, write } from '@av/state/store';
import { ROUTE_OFFLINE_KEY } from '@av/versions';

/** The areas, where the app saves them. Their engine loads on the first read. */
export const offlineAreas = (): Areas | null => (canSaveAreas() ? valueOf(feed().areas()) : null);
/** Whether `line` is the kept route, compared as v2 encodes it: v1 encodes from degrees. An old `1` from v1 reads as not kept until the areas start and store its route. */
export function isOffline(line: readonly Pos[]): boolean {
  const kept = line.length > 1 ? read(localStore(), ROUTE_OFFLINE_KEY) : null;
  const points = kept === null ? null : decodeLine(kept);
  return !!points && encodePoints(points) === encodePoints(line);
}
/** The area of `line` if it is the kept route. After an edit that the areas have not followed yet, the area still has the old line, and is not this one's. */
export function keptArea(areas: Areas, line: readonly Pos[]): SavedArea | null {
  if (!isOffline(line)) return null;
  const encoded = encodePoints(line);
  return areas.list.find(({ extent }) => 'line' in extent && encodePoints(extent.line) === encoded) ?? null;
}
const keep = (line: readonly Pos[] | null): void =>
  void write(localStore(), ROUTE_OFFLINE_KEY, line && encodePoints(line));
/** After an edit of the route or its undo, which the areas follow at once, as after v1's `route(false)`. A line of one point is no route: it leaves the kept one. */
export function followOffline(before: readonly Pos[], after: readonly Pos[]): void {
  if (after.length < 2 || !isOffline(before) || isOffline(after)) return;
  const areas = offlineAreas();
  if (!areas) return keep(after);
  keep(areas.routeFits(after) ? after : null);
  areas.routeKept(true);
}
/** The pilot keeps `line` offline, or stops. A line past one area keeps nothing, and leaves the kept route. */
export function switchOffline(line: readonly Pos[]): void {
  const areas = offlineAreas();
  const isOn = !isOffline(line);
  if (!areas || (isOn && !areas.routeFits(line))) return;
  keep(isOn ? line : null);
  areas.routeKept();
}
