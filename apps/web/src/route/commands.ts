/** What a pilot can do with the line of a route. */
import { distance, kmh, lengthOf, type Pos } from '@av/pilot';
import { clamp, leastBy } from '@av/sky/math';
import { toMap } from '../core/cover.ts';
import { act, define } from '../core/run.ts';
import { S, type Frame, type RoutePage } from '../core/state.ts';
import { U } from '../core/world.ts';
import { flyTo } from '../map/camera.ts';
import { launchesInView } from '../map/launches.ts';
import { forgetDays } from './days.ts';

/** How slow and how fast a route can be flown, m/s. */
const SLOWEST = kmh(8);
const FASTEST = kmh(60);
/** How close the map comes to the start of a glide, pixels per unit. */
const AT_GLIDE = 1.5;

/* ---- the line ---- */
const MOST_UNDO = 30;
/** Keeps the line as it is now, for undo. */
export function remember(): void {
  const { points, past } = S.route;
  S.route.past = [...past, points].slice(-MOST_UNDO);
}
/** A line that was changed is no longer the one it was called after. */
export function change(points: readonly Pos[]): void {
  Object.assign(S.route, { points, name: '' });
}
/** A tap this close to a launch means the launch, m; the closer the map, the closer the tap has to be. */
const SNAP_M = 700;
function snapped(at: Pos): Pos {
  const nearest = leastBy(launchesInView(), ({ spot }) => distance(spot.at, at))?.spot.at;
  return nearest && distance(nearest, at) < SNAP_M / Math.max(1, S.map.k) ? nearest : at;
}
export function addPoint(at: Pos): void {
  remember();
  change([...S.route.points, snapped(at)]);
}

/* ---- the pane ---- */
const framed = (points: readonly Pos[]): Frame | null => (points.length ? { points, pad: 44, most: 7 } : null);
function openRoute(): void {
  S.pane = 'route';
  S.page = null;
  S.week = false;
  S.tall = false;
  S.route.selected = null;
  toMap();
  S.frame = framed(S.route.points);
}
/** A route from a link, from the list or from a glide takes the place of the one on the map. */
function setRoute(points: readonly Pos[], name = ''): void {
  Object.assign(S.route, { points, name, past: [], drawing: false });
  S.map.layer = 'call';
  forgetDays();
  openRoute();
}
/** `x,y;x,y`: what a command says about a line. */
const pointsIn = (line: string): readonly Pos[] =>
  line
    .split(';')
    .map(at => at.split(',').map(Number))
    .flatMap(([x = NaN, y = NaN, ...more]): readonly Pos[] =>
      Number.isFinite(x) && Number.isFinite(y) && !more.length ? [[x, y]] : []
    );
/** The turnpoint that is picked. */
function picked(): { readonly index: number; readonly at: Pos } | null {
  const { points, selected } = S.route;
  const at = selected === null ? undefined : points[selected];
  return at ? { index: selected!, at } : null;
}

define({
  route: openRoute,
  'route-page'(id) {
    S.page = !id || S.page === id ? null : (id as RoutePage);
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
    S.routes = S.routes.filter(route => route.id !== id);
  },
  'route-draw'() {
    S.route.drawing = !S.route.drawing;
  },
  'route-undo'() {
    const { past } = S.route;
    const before = past.at(-1);
    if (before) Object.assign(S.route, { points: before, past: past.slice(0, -1), selected: null });
  },
  'route-loop'() {
    const { points } = S.route;
    if (points.length < 3) return;
    remember();
    change([...points, points[0]!]);
  },
  'route-turn'() {
    remember();
    change([...S.route.points].reverse());
  },
  'route-clear'() {
    remember();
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
  'route-drop'() {
    const point = picked();
    if (!point) return;
    remember();
    change(S.route.points.filter((_, i) => i !== point.index));
    S.route.selected = null;
  },
  'route-glide'() {
    const point = picked();
    if (!point) return;
    act('glide');
    S.glide.from = { kind: 'turn', index: point.index };
    S.glide.back = 'route';
    S.site = null;
    flyTo(point.at, AT_GLIDE);
  },
  'route-here'() {
    const point = picked();
    if (point) act(`here:${point.at.join()}`);
  }
});
