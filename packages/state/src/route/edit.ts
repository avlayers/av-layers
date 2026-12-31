/** Edits to the route, including the linked schedule and undo. */
import { isSendable, metresTo, placeOn, withoutRepeats, xNear, type Pos } from '@av/pilot';
import { assign, NO_SCHEDULE, ownSpeed, pickTime, S, type RouteStep, type SavedRoute } from '../state.ts';
import { clockNow, setStartHour } from '../clock.ts';
import { isSameLine } from '../routes.ts';
import { routeSpeedNow } from './flight.ts';

/** Move the wing to the nearest place on the new line. */
function lay(points: readonly Pos[], { points: prev, along }: Pick<RouteStep, 'points' | 'along'>): void {
  const wing =
    along !== null && points.length > 1 ? metresTo(points, placeOn(prev, along), { metres: along, within: 0 }) : null;
  assign(S.route, { points, controlled: undefined, along: wing, given: S.route.given && points.length === 1 });
}
const MAX_UNDO = 30;
/** The undo of a message about a route. */
export const UNDO = 'route-undo';
/** Stores the current route for undo. A message that offers to undo the step before it goes. */
export function remember(extra?: Pick<RouteStep, 'removed' | 'departure'>): void {
  if (S.message?.undo === UNDO) S.message = null;
  const { selected: _s, drawing: _d, isDragged: _i, includeControlled: _ic, history, ...base } = S.route;
  S.route.history = [...history, { ...base, ...extra }].slice(-MAX_UNDO);
}
/** Takes the last step back. */
export function undoRoute(): RouteStep | undefined {
  if (S.route.isDragged) return;
  const { history } = S.route;
  const before = history.at(-1);
  if (before) {
    const { removed: _r, departure, ...base } = before;
    assign(S.route, { ...base, history: history.slice(0, -1), selected: null });
    if (typeof departure === 'number') pickTime(clockNow().t(departure));
    else if (departure) setStartHour(departure.first);
  }
  return before;
}
const hasLinked = (): boolean => !!(S.route.legSpeeds || S.route.suggestedMode);
export function detachSpeed() {
  const { speed, overGround } = routeSpeedNow();
  if (hasLinked()) {
    remember();
    assign(S.route, { speed, overGround, ...NO_SCHEDULE });
  }
  return { speed, overGround };
}
const worldShift = (a: readonly Pos[], b: readonly Pos[]): number =>
  a[0] && b[0] ? xNear(b[0][0], a[0][0]) - b[0][0] : 0;
/** Record one edit for undo. A line outside the route limits leaves the route untouched. */
export function changeLine(
  points: readonly Pos[],
  clear?: boolean,
  controlled?: SavedRoute['controlled']
): 'changed' | 'same' | null {
  const line = withoutRepeats(points);
  if (!isSendable(line)) return null;
  const diff = (clear && controlled !== S.route.controlled) || !isSameLine(line, S.route.points);
  const dirty = S.route.own !== null || hasLinked();
  if (diff || (clear && dirty)) {
    remember();
    if (clear || dirty) assign(S.route, { ...ownSpeed(S), own: null, ...NO_SCHEDULE });
    S.map.x += worldShift(line, points);
    lay(line, S.route);
    if (controlled) S.route.controlled = controlled;
  }
  return diff ? 'changed' : 'same';
}
/** Keep a dragged line in the world copy under the pointer. */
export function pull(points: readonly Pos[]): void {
  if (!S.route.isDragged) remember();
  S.route.isDragged = true;
  const line = withoutRepeats(points);
  const shift = worldShift(points, line);
  lay(shift ? line.map(([x, y]): Pos => [x + shift, y]) : line, S.route.history.at(-1) ?? S.route);
}

/** Commit one drag as one edit. A rejected line leaves the original in place. */
export function releaseRoute(points: readonly Pos[]) {
  if (!S.route.isDragged) return;
  S.route.isDragged = false;
  undoRoute();
  return changeLine(points);
}
