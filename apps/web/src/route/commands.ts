/** Commands of the route pane. */
import { valueOf } from '@av/feed';
import {
  between,
  distance,
  isSendable,
  latLon,
  MAX_LENGTH_M,
  MAX_POINTS,
  metresTo,
  placeOn,
  ROUTE_SPEEDS,
  routeLine,
  withoutRepeats,
  WORLD,
  xNear,
  type Pos
} from '@av/pilot';
import { clamp, minBy, stepped } from '@av/sky/math';
import { representative } from '../core/bars.ts';
import { format } from '../core/format.ts';
import { closeRelief } from '../core/navigation.ts';
import { isSamePlace } from '../core/placeat.ts';
import { isSameLine, keepRoute, keptRoute, openRoute, selectTurn, showLine } from '../core/routes.ts';
import { act, define, named, positionIn, toast } from '../core/run.ts';
import { isWide } from '../core/size.ts';
import {
  assign,
  NO_SCHEDULE,
  openPlace,
  ownSpeed,
  ROUTE_PAGES,
  S,
  type RouteStep,
  type SavedRoute
} from '../core/state.ts';
import { flyTo, inSight } from '../map/camera.ts';
import { launchesInView } from '../map/launches.ts';
import { nameOfLine } from '../map/near.ts';
import { requestPlace } from '../places/open.ts';
import { forgetDays } from './days.ts';
import { reliefOf, routeSpeedNow, selectedPlace, speedNow, wingNow } from './flight.ts';
import { moveWing } from './wing.ts';

/** Scale of the map at the start of a glide, px per unit. */
const AT_GLIDE = 1.5;

/* ---- the line ---- */
/** Replaces the line `from`. The wing goes to the nearest place on the new one. */
function lay(points: readonly Pos[], from: Pick<RouteStep, 'points' | 'along'>): void {
  const { along } = from;
  const hasWing = along !== null && points.length > 1;
  const wing = hasWing ? metresTo(points, placeOn(from.points, along), { metres: along, within: 0 }) : null;
  assign(S.route, { points, controlled: undefined, along: wing });
}
const MAX_UNDO = 30;
/** The undo of a message about a route. */
const UNDO = 'route-undo';
const STEP_KEYS = [
  'points',
  'controlled',
  'along',
  'speed',
  'overGround',
  'own',
  'legSpeeds',
  'launchDwellS',
  'scheduledStartMs',
  'scheduledRun',
  'scheduledPolar',
  'suggestedMode'
] as const;
const pickStep = (src: Pick<RouteStep, (typeof STEP_KEYS)[number]>) =>
  Object.fromEntries(STEP_KEYS.map(k => [k, src[k]])) as Pick<RouteStep, (typeof STEP_KEYS)[number]>;
/** Stores the current route for undo. A message that offers to undo the step before it goes. */
export function remember(removed?: SavedRoute, extra?: Pick<RouteStep, 't'>): void {
  if (S.message?.undo === UNDO) S.message = null;
  const step: RouteStep = {
    ...pickStep(S.route),
    ...(extra?.t !== undefined && { t: extra.t }),
    ...(removed && { removed })
  };
  S.route.history = [...S.route.history, step].slice(-MAX_UNDO);
}
export function beginTask(points: readonly Pos[]): boolean {
  if (!checkSendable(points)) return false;
  remember(undefined, { t: S.t });
  forgetDays();
  return true;
}
/** Takes the last step back. */
function restore(): RouteStep | undefined {
  const { history } = S.route;
  const before = history.at(-1);
  if (before) {
    assign(S.route, {
      ...pickStep(before),
      history: history.slice(0, -1),
      selected: null
    });
    if (before.t !== undefined) S.t = before.t;
  }
  return before;
}
const hasLinked = (): boolean => S.route.legSpeeds !== null || S.route.suggestedMode !== null;
function detachNow(): void {
  if (!hasLinked()) return;
  remember();
  const { speed, overGround } = routeSpeedNow();
  assign(S.route, { speed, overGround, ...NO_SCHEDULE });
}
function clearLinked(): void {
  assign(S.route, { ...ownSpeed(S), own: null, ...NO_SCHEDULE });
}
function checkSendable(line: readonly Pos[]): boolean {
  if (isSendable(line)) return true;
  toast('route', `At most ${MAX_POINTS} turnpoints, ${format().distance(MAX_LENGTH_M)}`);
  return false;
}
function undo(): void {
  if (S.route.isDragged) return;
  const { removed } = restore() ?? {};
  if (removed) S.routes = [removed, ...S.routes];
  else if (!S.route.points.every(inSight)) showLine();
}
function shiftMapFor(from: readonly Pos[], to: readonly Pos[]): void {
  if (!from.length || !to.length) return;
  const shift = Math.round((to[0]![0] - from[0]![0]) / WORLD);
  if (shift) S.map.x += shift * WORLD;
}
/** Replaces the line, unless the new one is too long to be saved and sent. */
function change(points: readonly Pos[]): void {
  const line = withoutRepeats(points);
  if (!checkSendable(line) || isSameLine(line, S.route.points)) return;
  remember();
  if (hasLinked()) clearLinked();
  shiftMapFor(points, line);
  lay(line, S.route);
}
/** Shows a line while it is dragged, keeping it in the drag's world copy until `settle`. */
export function pull(points: readonly Pos[]): void {
  const line = withoutRepeats(points);
  const shift = points.length && line.length ? Math.round((points[0]![0] - line[0]![0]) / WORLD) * WORLD : 0;
  const shown = shift ? line.map(([x, y]): Pos => [x + shift, y]) : line;
  lay(shown, S.route.history.at(-1) ?? S.route);
}
/** Ends a drag that began with `remember`: one step for undo. */
export function settle(points: readonly Pos[]): void {
  restore();
  change(points);
}
/** A tap this close to a launch selects the launch, m; less on a closer map. */
const SNAP_M = 700;
export function snapped(at: Pos): Pos {
  const away = (pos: Pos): number => distance([xNear(pos[0], at[0]), pos[1]], at);
  const nearest = minBy(launchesInView(), ({ spot }) => away(spot.at))?.spot.at;
  return nearest && away(nearest) < SNAP_M / Math.max(1, S.map.k) ? [xNear(nearest[0], at[0]), nearest[1]] : at;
}
/** Moves the start of a line that was drawn or dragged to the launch it is meant for. */
export const fromLaunch = ([start, ...rest]: readonly Pos[]): readonly Pos[] =>
  start ? [snapped(start), ...rest] : [];
export function addPoint(at: Pos, reset = false): void {
  change(reset ? [snapped(at)] : [...S.route.points, snapped(at)]);
  S.route.drawing = false;
}
/** Makes a place a turnpoint: on the leg of the wing, or else at the end. */
export function addPlace(at: Pos): void {
  const { points } = S.route;
  const leg = wingNow()?.stretch.leg ?? points.length;
  change([...points.slice(0, leg), at, ...points.slice(leg)]);
}

/* ---- the selected place ---- */
export const hasSelection = (): boolean => S.route.selected !== null || S.route.along !== null;
/** Height of a glide from a place where the height of the wing or of the ground is not known, m above the ground. */
const UNKNOWN_HEIGHT = 400;
function heightAt(at: Pos, z: number | null): number {
  const ground = valueOf(reliefOf(S.route.points))?.at(...at) ?? null;
  return z === null || ground === null ? UNKNOWN_HEIGHT : Math.max(0, Math.round(z - ground));
}

/* ---- the pane ---- */
function setRoute(points: readonly Pos[], controlled?: SavedRoute['controlled']): void {
  const line = withoutRepeats(points);
  if (!checkSendable(line)) return;
  const prev = S.route.points;
  const diff = controlled !== S.route.controlled || !isSameLine(line, prev);
  const isLost = prev.length > 1 && !keptRoute(prev) && diff;
  if (diff || S.route.own || hasLinked()) {
    remember();
    clearLinked();
    lay(line, S.route);
    S.route.controlled = controlled;
  }
  if (isLost) toast('route', 'Route replaced', UNDO);
  S.route.drawing = false;
  forgetDays();
  openRoute();
}
export function changeSpeed(steps: number): void {
  const current = speedNow();
  detachNow();
  S.route.speed = clamp(stepped(current, format().turns.wind, steps), ...ROUTE_SPEEDS);
}
/** The line in a command: `x,y;x,y`. */
const pointsIn = (line: string): readonly Pos[] =>
  line
    .split(';')
    .map(positionIn)
    .filter(at => at !== null);

define({
  route: openRoute,
  'route-from'(text) {
    const start = snapped(positionIn(text) ?? (openPlace(S) ?? representative())?.at ?? [S.map.x, S.map.y]);
    if (S.route.points.length > 1 && isSamePlace(S.route.points[0]!, start)) openRoute();
    else {
      setRoute([start]);
      S.page = 'xc';
    }
  },
  'route-page'(id) {
    S.page = !id || S.page === id ? null : named(ROUTE_PAGES, id);
  },
  'route-set': line => setRoute(pointsIn(line)),
  'route-load'(id) {
    const route = S.routes.find(one => one.id === id);
    if (!route) return;
    const { page } = S;
    setRoute(route.points, route.controlled);
    /* the wide layout has room for the list too, so the next one is a click away */
    if (isWide()) S.page = page;
  },
  'route-keep'() {
    const { points } = S.route;
    if (points.length > 1) keepRoute(points, nameOfLine(points));
  },
  'route-forget'(id) {
    const route = S.routes.find(one => one.id === id);
    if (!route) return;
    remember(route);
    S.routes = S.routes.filter(one => one !== route);
    toast('trash', 'Route removed', UNDO);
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
    if (S.route.points.length || S.route.own || hasLinked()) {
      remember();
      clearLinked();
      lay([], S.route);
    }
    selectTurn(null);
    S.page = null;
  },
  'route-ground'() {
    const next = !routeSpeedNow().overGround;
    detachNow();
    S.route.overGround = next;
  },
  'route-speed': by => changeSpeed(Number(by)),
  'route-pick'(index) {
    const isSame = index === '' || S.route.selected === Number(index);
    selectTurn(isSame ? null : Number(index));
    if (!isSame) S.page = null;
  },
  /** Adds a turnpoint in the middle of a leg. */
  'route-bend'(leg) {
    const { points } = S.route;
    const next = Number(leg) + 1;
    const [from, to] = [points[next - 1], points[next]];
    if (!from || !to) return;
    change([...points.slice(0, next), between(from, to, 0.5), ...points.slice(next)]);
    selectTurn(next);
  },
  'route-drop'() {
    const { points, selected } = S.route;
    if (selected === null) return;
    change(points.filter((_, i) => i !== selected));
    selectTurn(null);
  },
  'route-glide'() {
    const place = selectedPlace();
    if (!place) return;
    const { at, t, z } = place;
    const base = routeLine([at])[0]!;
    act(`glide-from:${base.join()};${heightAt(at, z)};${t}`);
    flyTo(base, AT_GLIDE);
  },
  /** Moves the wing to a distance from the start, m. */
  'route-at': metres => moveWing(Number(metres)),
  /** The windgram at the selected place, at the hour and the height of the wing there. */
  'route-here'() {
    const place = selectedPlace();
    if (!place) return;
    const { at, t, z } = place;
    requestPlace(latLon(at), { t, page: 'windgram', ...(z === null ? {} : { aloft: z }) });
  }
});
