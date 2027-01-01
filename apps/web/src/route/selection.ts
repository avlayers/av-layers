/** What the current map and route say about the start of a flight. */
import { LOADING, ready, valueOf, type Reading, type Standing } from '@av/feed';
import {
  boxOf,
  GROUND_CELL,
  lineInBox,
  isOnlyNamed,
  isTowField,
  latLon,
  xNear,
  xy,
  type Pos,
  type Spot
} from '@av/pilot';
import { minBy } from '@av/air/math';
import {
  feed,
  isInView,
  isMapMoving,
  isOnline,
  launchOfTurnpoint,
  S,
  stableOrigin,
  viewBox,
  viewScale,
  wholeBox
} from '@av/state';
import { readLaunches } from '../map/launches.ts';

export const hasSelection = (): boolean => S.route.selected !== null || S.route.along !== null;
/** Greatest distance from map centre within which XC start snaps to a visible launch, px. */
const XC_REACH_PX = 180;

export const isOnScreenLine = (points: readonly Pos[]): boolean =>
  points.some(isInView) || lineInBox(points, wholeBox());

/** A chosen start stays the one of the open route while the pilot looks for the goal off the screen. */
export const inViewRoute = (): boolean =>
  S.route.points.length > 0 &&
  !!(
    S.extent ||
    S.route.beforeDrag !== null ||
    (S.route.given && S.pane === 'route') ||
    isOnScreenLine(S.route.points)
  );

export function xcSpot(): Reading<Spot | null> {
  if (inViewRoute()) return launchOfTurnpoint(stableOrigin(S.route.points)!);
  if (!S.map.launches) return ready(null);
  const res = readLaunches(viewBox());
  if (res.state === 'loading') return LOADING;
  const distPx = ({ at }: Spot): number =>
    isInView(at) ? Math.hypot(xNear(at[0], S.map.x) - S.map.x, at[1] - S.map.y) * viewScale() : Infinity;
  const hit = minBy(valueOf(res) ?? [], distPx);
  return ready(hit && distPx(hit) <= XC_REACH_PX ? hit : null);
}

export type NamedStanding = Standing & { readonly name?: string; readonly isTow?: boolean };

export function xcOrigin(heldOrigin: NamedStanding | null = null): readonly [NamedStanding | null, boolean] {
  if (!isOnline()) return [null, false];
  const inView = inViewRoute();
  if (!inView && isMapMoving()) {
    return [heldOrigin && isInView(xy(heldOrigin.lat, heldOrigin.lon)) ? heldOrigin : null, false];
  }
  const src = xcSpot();
  if (src.state === 'loading') return [null, inView];
  const spot = valueOf(src);
  if (spot && !isOnlyNamed(spot)) return [isTowField(spot) ? { ...spot, isTow: true } : spot, inView];
  const at: Pos = spot?.at ?? (inView ? stableOrigin(S.route.points)! : [S.map.x, S.map.y]);
  const rel = feed().relief(boxOf([at], 60), GROUND_CELL);
  if (rel.state === 'loading') return [null, inView];
  const alt = valueOf(rel)?.at(...at) ?? undefined;
  return [{ ...latLon(at), ...(spot?.name && { name: spot.name }), ...(alt !== undefined && { alt }) }, inView];
}
