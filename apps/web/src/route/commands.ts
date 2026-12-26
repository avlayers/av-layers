/** Commands of the route pane. */
import { valueOf } from '@av/feed';
import {
  distance,
  isSendable,
  kmh,
  lengthOf,
  MAX_LENGTH_M,
  MAX_POINTS,
  ROUTE_SPEEDS,
  withoutRepeats,
  type Pos
} from '@av/pilot';
import { clamp, minBy, mix } from '@av/sky/math';
import { format } from '../core/format.ts';
import { closeRelief, openPane } from '../core/navigation.ts';
import { act, define, named, positionIn, toast, toastError } from '../core/run.ts';
import { assign, ROUTE_PAGES, S, type Frame, type SavedRoute } from '../core/state.ts';
import { flyTo } from '../map/camera.ts';
import { launchesInView } from '../map/launches.ts';
import { nameAround } from '../map/near.ts';
import { launchOfTurnpoint } from '../places/known.ts';
import { openAt } from '../places/open.ts';
import { forgetDays } from './days.ts';
import { lineKey, reliefOf, routeNow } from './flight.ts';
import { heightOn } from './way.ts';

/** Scale of the map at the start of a glide, px per unit. */
const AT_GLIDE = 1.5;

/* ---- the line ---- */
const MAX_UNDO = 30;
/** Stores the current route for undo. */
export function remember(removed?: SavedRoute): void {
  const { points, name, history } = S.route;
  S.route.history = [...history, { points, name, ...(removed ? { removed } : {}) }].slice(-MAX_UNDO);
}
function undo(): void {
  const { history } = S.route;
  const before = history.at(-1);
  if (!before) return;
  const { points, name, removed } = before;
  assign(S.route, { points, name, history: history.slice(0, -1), selected: null });
  if (removed) S.routes = [removed, ...S.routes];
}
/** Replaces the line, unless the new one is too long to be saved and sent. */
function change(points: readonly Pos[], name = ''): void {
  const line = withoutRepeats(points);
  if (!isSendable(line)) {
    toastError('route', `At most ${MAX_POINTS} turnpoints, ${format().distance(MAX_LENGTH_M)}`);
    return;
  }
  if (lineKey(line) === lineKey(S.route.points)) return;
  remember();
  assign(S.route, { points: line, name });
}
/** Shows a line while it is dragged. */
export function pull(points: readonly Pos[]): void {
  assign(S.route, { points: withoutRepeats(points), name: '' });
}
/** Ends a drag that began with `remember`: one step for undo. */
export function settle(points: readonly Pos[]): void {
  undo();
  change(points);
}
export const halfway = (from: Pos, to: Pos): Pos => [mix(from[0], to[0], 0.5), mix(from[1], to[1], 0.5)];
/** A tap this close to a launch selects the launch, m; less on a closer map. */
const SNAP_M = 700;
function snapped(at: Pos): Pos {
  const nearest = minBy(launchesInView(), ({ spot }) => distance(spot.at, at))?.spot.at;
  return nearest && distance(nearest, at) < SNAP_M / Math.max(1, S.map.k) ? nearest : at;
}
/** Moves the start of a line that was drawn or dragged to the launch it is meant for. */
export const fromLaunch = ([start, ...rest]: readonly Pos[]): readonly Pos[] =>
  start ? [snapped(start), ...rest] : [];
export function addPoint(at: Pos): void {
  change([...S.route.points, snapped(at)]);
  S.route.drawing = false;
}

/* ---- the pane ---- */
const framed = (points: readonly Pos[]): Frame | null =>
  points.length ? { points: () => points, pad: 44, max: 7 } : null;
function openRoute(): void {
  openPane('route');
  S.route.selected = null;
  S.frame = framed(S.route.points);
}
/** The speed of a link ends with its route. */
function endLinked(): void {
  assign(S.route, { ...S.route.own, own: null });
}
function setRoute(points: readonly Pos[], name = ''): void {
  endLinked();
  change(points, name);
  S.route.drawing = false;
  forgetDays();
  openRoute();
}
/** The line in a command: `x,y;x,y`. */
const pointsIn = (line: string): readonly Pos[] =>
  line
    .split(';')
    .map(positionIn)
    .filter(at => at !== null);
/** Height above the ground at a turnpoint of a route that is still loading, m. */
const UNKNOWN_HEIGHT = 400;
/** Height above the ground at a turnpoint, m, and the time there. */
function passing(index: number): { readonly height: number; readonly t: number } {
  const { points } = S.route;
  const flown = routeNow();
  const ground = valueOf(reliefOf(points))?.at(...points[index]!) ?? null;
  if (!flown || ground === null) return { height: UNKNOWN_HEIGHT, t: S.t };
  const z = heightOn(flown.way, lengthOf(points.slice(0, index + 1)));
  return { height: Math.max(0, Math.round(z - ground)), t: flown.times[index]! };
}
function selectedPoint(): { readonly index: number; readonly at: Pos } | null {
  const { points, selected } = S.route;
  const at = selected === null ? undefined : points[selected];
  return at ? { index: selected!, at } : null;
}

define({
  route: openRoute,
  'route-page'(id) {
    S.page = !id || S.page === id ? null : named(ROUTE_PAGES, id);
    if (id) S.route.selected = null;
  },
  'route-set': line => setRoute(pointsIn(line)),
  'route-load'(id) {
    const route = S.routes.find(one => one.id === id);
    if (route) setRoute(route.points, route.name);
  },
  'route-keep'() {
    const { points, name } = S.route;
    if (points.length < 2) return;
    const id = `r${Date.now().toString(36)}`;
    const from = points[0]!;
    const own = name || valueOf(launchOfTurnpoint(from))?.name || nameAround(from);
    S.routes = [{ id, name: own, points }, ...S.routes];
  },
  'route-forget'(id) {
    const route = S.routes.find(one => one.id === id);
    if (!route) return;
    remember(route);
    S.routes = S.routes.filter(one => one !== route);
    toast('trash', `${route.name} removed`, { undo: 'route-undo' });
  },
  /** The pencil needs the flat map. */
  'route-draw'() {
    S.route.drawing = !S.route.drawing;
    if (S.route.drawing) closeRelief();
  },
  'route-undo': undo,
  'route-loop'() {
    const { points } = S.route;
    if (points.length > 2) change([...points, points[0]!]);
  },
  'route-turn': () => change([...S.route.points].reverse()),
  'route-clear'() {
    endLinked();
    change([]);
    S.route.selected = null;
    S.page = null;
  },
  'route-ground'() {
    S.route.overGround = !S.route.overGround;
  },
  'route-speed'(by) {
    S.route.speed = clamp(S.route.speed + kmh(Number(by)), ...ROUTE_SPEEDS);
  },
  'route-pick'(index) {
    const isSame = index === '' || S.route.selected === Number(index);
    S.route.selected = isSame ? null : Number(index);
    if (!isSame) S.page = null;
  },
  /** Adds a turnpoint in the middle of a leg. */
  'route-bend'(leg) {
    const { points } = S.route;
    const next = Number(leg) + 1;
    const [from, to] = [points[next - 1], points[next]];
    if (!from || !to) return;
    change([...points.slice(0, next), halfway(from, to), ...points.slice(next)]);
    S.route.selected = next;
  },
  'route-drop'() {
    const point = selectedPoint();
    if (!point) return;
    change(S.route.points.filter((_, i) => i !== point.index));
    S.route.selected = null;
  },
  'route-glide'() {
    const point = selectedPoint();
    if (!point) return;
    const { height, t } = passing(point.index);
    act(`glide-from:${point.at.join()};${height};${t}`);
    flyTo(point.at, AT_GLIDE);
  },
  /** The forecast at a turnpoint, at the hour of arrival. */
  'route-here'() {
    const point = selectedPoint();
    if (point) openAt(point.at, { over: true, t: routeNow()?.times[point.index] ?? S.t });
  }
});
