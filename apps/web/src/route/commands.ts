/** What a pilot can do with the line of a route. */
import { apart, distance, isSendable, kmh, lengthOf, type Pos } from '@av/pilot';
import { clamp, leastBy, mix } from '@av/sky/math';
import { openPane } from '../core/cover.ts';
import { act, define, named, positionIn, sorry, tell } from '../core/run.ts';
import { ROUTE_PAGES, S, type Frame, type SavedRoute } from '../core/state.ts';
import { U } from '../core/world.ts';
import { flyTo } from '../map/camera.ts';
import { launchesInView } from '../map/launches.ts';
import { forgetDays } from './days.ts';
import { lineKey, routeNow } from './flight.ts';

/** How slow and how fast a route can be flown, m/s. */
const SLOWEST = kmh(8);
const FASTEST = kmh(60);
/** How close the map comes to the start of a glide, pixels per unit. */
const AT_GLIDE = 1.5;

/* ---- the line ---- */
const MOST_UNDO = 30;
/** Keeps the route as it is now, for undo. */
export function remember(removed?: SavedRoute): void {
  const { points, name, past } = S.route;
  S.route.past = [...past, { points, name, ...(removed ? { removed } : {}) }].slice(-MOST_UNDO);
}
function undo(): void {
  const { past } = S.route;
  const before = past.at(-1);
  if (!before) return;
  const { points, name, removed } = before;
  Object.assign(S.route, { points, name, past: past.slice(0, -1), selected: null });
  if (removed) S.routes = [removed, ...S.routes];
}
/** A new line in the place of the one on the map. What nobody could keep or send any more is not taken. */
function change(points: readonly Pos[], name = ''): void {
  const line = apart(points);
  if (!isSendable(line)) {
    sorry('route', 'A route has no more than 30 turnpoints and 500 kilometres');
    return;
  }
  if (lineKey(line) === lineKey(S.route.points)) return;
  remember();
  Object.assign(S.route, { points: line, name });
}
/** Shows a line while a finger pulls it. */
export function pull(points: readonly Pos[]): void {
  Object.assign(S.route, { points: apart(points), name: '' });
}
/** The finger lets go of a line that was remembered when it took it. */
export function settle(points: readonly Pos[]): void {
  undo();
  change(points);
}
export const halfway = (from: Pos, to: Pos): Pos => [mix(from[0], to[0], 0.5), mix(from[1], to[1], 0.5)];
/** A tap this close to a launch means the launch, m; the closer the map, the closer the tap has to be. */
const SNAP_M = 700;
function snapped(at: Pos): Pos {
  const nearest = leastBy(launchesInView(), ({ spot }) => distance(spot.at, at))?.spot.at;
  return nearest && distance(nearest, at) < SNAP_M / Math.max(1, S.map.k) ? nearest : at;
}
/** A point that is tapped, and not drawn, puts the pencil away. */
export function addPoint(at: Pos): void {
  change([...S.route.points, snapped(at)]);
  S.route.drawing = false;
}

/* ---- the pane ---- */
const framed = (points: readonly Pos[]): Frame | null =>
  points.length ? { points: () => points, pad: 44, most: 7 } : null;
function openRoute(): void {
  openPane('route');
  S.route.selected = null;
  S.frame = framed(S.route.points);
}
/** A route from a link, from the list or from a glide takes the place of the one on the map. */
function setRoute(points: readonly Pos[], name = ''): void {
  change(points, name);
  S.route.drawing = false;
  forgetDays();
  openRoute();
}
/** `x,y;x,y`: what a command says about a line. */
const pointsIn = (line: string): readonly Pos[] =>
  line
    .split(';')
    .map(positionIn)
    .filter(at => at !== null);
/** From a turnpoint you leave this far under the top of the lift, and between these two heights above the ground, m. */
const UNDER_TOP = 200;
const OVER_TURN = { least: 400, most: 1200 };
/** Height over the ground that a flight along the route has at a turnpoint, m. */
function heightAt(index: number): number {
  const { ground = null, top = null } = routeNow()?.stretches.findLast(({ leg }) => leg <= Math.max(1, index)) ?? {};
  return clamp((top ?? 0) - UNDER_TOP - (ground ?? 0), OVER_TURN.least, OVER_TURN.most);
}
/** The turnpoint that is picked. */
function picked(): { readonly index: number; readonly at: Pos } | null {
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
    S.routes = [{ id, name: name || U().distance(lengthOf(points)), points }, ...S.routes];
  },
  'route-forget'(id) {
    const route = S.routes.find(one => one.id === id);
    if (!route) return;
    remember(route);
    S.routes = S.routes.filter(one => one !== route);
    tell('trash', `${route.name} is removed`, { undo: 'route-undo' });
  },
  'route-draw'() {
    S.route.drawing = !S.route.drawing;
  },
  'route-undo': undo,
  'route-loop'() {
    const { points } = S.route;
    if (points.length > 2) change([...points, points[0]!]);
  },
  'route-turn': () => change([...S.route.points].reverse()),
  'route-clear'() {
    change([]);
    S.route.selected = null;
    S.page = null;
  },
  'route-ground'() {
    S.route.overGround = !S.route.overGround;
  },
  'route-speed'(by) {
    S.route.speed = clamp(S.route.speed + kmh(Number(by)), SLOWEST, FASTEST);
  },
  'route-pick'(index) {
    const isSame = index === '' || S.route.selected === Number(index);
    S.route.selected = isSame ? null : Number(index);
    if (!isSame) S.page = null;
  },
  /** One more turnpoint, in the middle of a leg. */
  'route-bend'(leg) {
    const { points } = S.route;
    const next = Number(leg) + 1;
    const [from, to] = [points[next - 1], points[next]];
    if (!from || !to) return;
    change([...points.slice(0, next), halfway(from, to), ...points.slice(next)]);
    S.route.selected = next;
  },
  'route-drop'() {
    const point = picked();
    if (!point) return;
    change(S.route.points.filter((_, i) => i !== point.index));
    S.route.selected = null;
  },
  'route-glide'() {
    const point = picked();
    if (!point) return;
    act('glide');
    Object.assign(S.glide, { from: { kind: 'spot', at: point.at }, extra: heightAt(point.index), back: 'route' });
    S.site = null;
    flyTo(point.at, AT_GLIDE);
  },
  'route-here'() {
    const point = picked();
    if (point) act(`here:${point.at.join()}`);
  }
});
