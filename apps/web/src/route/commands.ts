/** Commands of the route pane. */
import { LOADING, ready, valueOf, type Reading, type Standing } from '@av/feed';
import {
  between,
  boxOf,
  distance,
  GROUND_CELL,
  lineInBox,
  isOnlyNamed,
  isSendable,
  isTowField,
  latLon,
  MAX_LENGTH_M,
  MAX_POINTS,
  metresTo,
  placeOn,
  ROUTE_SPEEDS,
  routeLine,
  withoutRepeats,
  xNear,
  xy,
  type Pos,
  type Spot
} from '@av/pilot';
import { clamp, minBy, stepped } from '@av/air/math';
import {
  act,
  assign,
  beforeDraw,
  closeRelief,
  define,
  feed,
  format,
  hasRouteBelow,
  isInView,
  isMapMoving,
  isOnline,
  isSameLine,
  isSamePlace,
  isWide,
  keepRoute,
  keptRoute,
  launchOfTurnpoint,
  middle,
  named,
  NO_SCHEDULE,
  openRoute,
  ownSpeed,
  placeText,
  positionIn,
  render,
  ROUTE_PAGES,
  S,
  selectTurn,
  showLine,
  stableOrigin,
  timeOf,
  toast,
  viewBox,
  viewScale,
  wholeBox,
  type Extent,
  type RouteStep,
  type SavedRoute
} from '@av/state';
import { DIAL_PX, inSteps, slider } from '../dom/touch.ts';
import { flyTo, inSight, isFlying } from '../map/camera.ts';
import { launchesInView, readLaunches } from '../map/launches.ts';
import { nameOfLine } from '../map/near.ts';
import { hidesMap } from '../parts/pane/index.ts';
import { requestPlace } from '../places/open.ts';
import { forgetDays } from './days.ts';
import { reliefOf, routeSpeedNow, selectedPlace, wingNow } from './flight.ts';
import { moveWing } from './wing.ts';

/** Scale of the map at the start of a glide, px per unit. */
const AT_GLIDE = 1.5;
/** Greatest distance from map centre within which XC start snaps to a visible launch, px. */
const XC_REACH_PX = 180;

const isOnScreenLine = (points: readonly Pos[]): boolean => points.some(isInView) || lineInBox(points, wholeBox());

type View = { readonly x: number; readonly y: number; readonly k: number };
let settledExtent: Extent | null = null;
let routeUnder: {
  readonly route: typeof S.route;
  readonly pane: typeof S.pane;
  readonly site: Spot | null;
  readonly depth: number;
  readonly views: readonly View[];
} | null = null;
let resumedUnder = false;
const sameView = (a: View, b: View): boolean => Math.hypot(a.x - b.x, a.y - b.y) < 1e-3 && Math.abs(a.k - b.k) < 1e-3;
const matchesViews = (views: readonly View[]): boolean => views.some(v => sameView(S.map, v));
const isSameUnder = (u: NonNullable<typeof routeUnder>): boolean =>
  u.route === S.route &&
  S.pane === u.pane &&
  S.site === u.site &&
  S.requested === null &&
  S.paneHistory.length === u.depth;
beforeDraw(() => {
  if (S.pane === 'route') {
    const top = S.paneHistory.at(-1);
    routeUnder = top
      ? { route: S.route, pane: top.pane, site: top.shown.site, depth: S.paneHistory.length - 1, views: [top.view] }
      : null;
    resumedUnder = false;
  } else if (
    routeUnder &&
    isSameUnder(routeUnder) &&
    (S.returnsTo !== null || isFlying() || matchesViews(routeUnder.views))
  ) {
    if (S.returnsTo) {
      routeUnder = { ...routeUnder, views: [S.returnsTo, { x: S.map.x, y: S.map.y, k: S.map.k }] };
    }
    resumedUnder = true;
  } else {
    routeUnder = null;
    resumedUnder = false;
  }
  if (S.pane !== 'route' || S.page !== 'xc') heldOrigin = null;
  if (S.pane !== 'route' || !S.extent) settledExtent = null;
  else if (!isFlying() && !hidesMap()) {
    if (S.extent === settledExtent && !isOnScreenLine(S.route.points)) S.extent = null;
    settledExtent = S.extent;
  }
});

/** A chosen start stays the one of the open route while the pilot looks for the goal off the screen. */
export const inViewRoute = (): boolean =>
  S.route.points.length > 0 &&
  !!(S.extent || S.route.isDragged || (S.route.given && S.pane === 'route') || isOnScreenLine(S.route.points));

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
let heldOrigin: NamedStanding | null = null;

export function xcOrigin(): readonly [NamedStanding | null, boolean] {
  if (!isOnline()) return [null, false];
  const inView = inViewRoute();
  const src = xcSpot();
  if (!inView && isMapMoving()) {
    return [heldOrigin && isInView(xy(heldOrigin.lat, heldOrigin.lon)) ? heldOrigin : null, false];
  }
  if (inView) heldOrigin = null;
  if (src.state === 'loading') return [null, inView];
  const spot = valueOf(src);
  const save = (s: NamedStanding): readonly [NamedStanding, boolean] => {
    if (!inView) heldOrigin = s;
    return [s, inView];
  };
  if (spot && !isOnlyNamed(spot)) return save(isTowField(spot) ? { ...spot, isTow: true } : spot);
  const at: Pos = spot?.at ?? (inView ? stableOrigin(S.route.points)! : [S.map.x, S.map.y]);
  const rel = feed().relief(boxOf([at], 60), GROUND_CELL);
  if (rel.state === 'loading') return [null, inView];
  const alt = valueOf(rel)?.at(...at) ?? undefined;
  return save({ ...latLon(at), ...(spot?.name && { name: spot.name }), ...(alt !== undefined && { alt }) });
}

/* ---- the line ---- */
/** Replaces the line `from`. The wing goes to the nearest place on the new one. */
function lay(points: readonly Pos[], { points: prev, along }: Pick<RouteStep, 'points' | 'along'>): void {
  const wing =
    along !== null && points.length > 1 ? metresTo(points, placeOn(prev, along), { metres: along, within: 0 }) : null;
  assign(S.route, { points, controlled: undefined, along: wing, given: S.route.given && points.length === 1 });
}
const MAX_UNDO = 30;
/** The undo of a message about a route. */
const UNDO = 'route-undo';
/** Stores the current route for undo. A message that offers to undo the step before it goes. */
export function remember(extra?: Pick<RouteStep, 'removed' | 't'>): void {
  if (S.message?.undo === UNDO) S.message = null;
  const { selected: _s, drawing: _d, isDragged: _i, includeControlled: _ic, history, ...base } = S.route;
  S.route.history = [...history, { ...base, ...extra }].slice(-MAX_UNDO);
}
function checkSendable(line: readonly Pos[]): boolean {
  if (isSendable(line)) return true;
  toast('route', `At most ${MAX_POINTS} turnpoints, ${format().distance(MAX_LENGTH_M)}`);
  return false;
}
export function beginTask(points: readonly Pos[]): boolean {
  if (!checkSendable(points)) return false;
  remember({ t: S.t });
  forgetDays();
  return true;
}
/** Takes the last step back. */
function restore(): RouteStep | undefined {
  const { history } = S.route;
  const before = history.at(-1);
  if (before) {
    const { removed: _r, t, ...base } = before;
    assign(S.route, { ...base, history: history.slice(0, -1), selected: null });
    if (t !== undefined) S.t = t;
  }
  return before;
}
const hasLinked = (): boolean => !!(S.route.legSpeeds || S.route.suggestedMode);
function detachNow() {
  const { speed, overGround } = routeSpeedNow();
  if (hasLinked()) {
    remember();
    assign(S.route, { speed, overGround, ...NO_SCHEDULE });
  }
  return { speed, overGround };
}
const worldShift = (a: readonly Pos[], b: readonly Pos[]): number =>
  a[0] && b[0] ? xNear(b[0][0], a[0][0]) - b[0][0] : 0;
function applyLine(points: readonly Pos[], clear?: boolean, controlled?: SavedRoute['controlled']): 0 | 1 | 2 {
  const line = withoutRepeats(points);
  if (!checkSendable(line)) return 0;
  const diff = (clear && controlled !== S.route.controlled) || !isSameLine(line, S.route.points);
  const dirty = S.route.own !== null || hasLinked();
  if (diff || (clear && dirty)) {
    remember();
    if (clear || dirty) assign(S.route, { ...ownSpeed(S), own: null, ...NO_SCHEDULE });
    S.map.x += worldShift(line, points);
    lay(line, S.route);
    if (controlled) S.route.controlled = controlled;
  }
  return diff ? 2 : 1;
}
/** Shows a line while it is dragged, keeping it in the drag's world copy until `settle`. */
export function pull(points: readonly Pos[]): void {
  const line = withoutRepeats(points);
  const shift = worldShift(points, line);
  lay(shift ? line.map(([x, y]): Pos => [x + shift, y]) : line, S.route.history.at(-1) ?? S.route);
}
/** Ends a drag that began with `remember`: one step for undo. */
export function settle(points: readonly Pos[]): void {
  restore();
  applyLine(points);
}
/** A tap this close to a launch selects the launch, m; less on a closer map. */
const SNAP_M = 700;
export function snapped(at: Pos): Pos {
  const near = ([x, y]: Pos): Pos => [xNear(x, at[0]), y];
  const hit = minBy(launchesInView(), ({ spot }) => distance(near(spot.at), at))?.spot.at;
  const pos = hit && near(hit);
  return pos && distance(pos, at) < SNAP_M / Math.max(1, S.map.k) ? pos : at;
}
/** Moves the start of a line that was drawn or dragged to the launch it is meant for. */
export const fromLaunch = ([start, ...rest]: readonly Pos[]): readonly Pos[] =>
  start ? [snapped(start), ...rest] : [];
function replaceRoute(points: readonly Pos[], fit?: boolean, controlled?: SavedRoute['controlled']): void {
  const { points: prev, suggestedMode } = S.route;
  const unsaved = prev.length > 1 && !suggestedMode && !keptRoute(prev);
  const res = applyLine(points, true, controlled);
  if (!res) return;
  S.route.drawing = false;
  forgetDays();
  if (fit) openRoute();
  else {
    selectTurn(null);
    S.extent = null;
  }
  if (res > 1 && unsaved) toast('route', 'Route replaced', UNDO);
}
function resetOffScreenRoute(): void {
  if (S.route.points.length && !inViewRoute()) replaceRoute([]);
}

export function addPoint(at: Pos, reset?: boolean): void {
  const pt = snapped(at);
  if (reset) replaceRoute([pt]);
  else if (applyLine([...S.route.points, pt])) S.route.drawing = false;
}
/** Makes a place a turnpoint: on the leg of the wing, or else at the end. */
export function addPlace(at: Pos): void {
  const { points } = S.route;
  const leg = wingNow()?.stretch.leg ?? points.length;
  applyLine([...points.slice(0, leg), at, ...points.slice(leg)]);
}

/* ---- the selected place ---- */
export const hasSelection = (): boolean => S.route.selected !== null || S.route.along !== null;
/** Ends the selection for a step back. False if there is none. */
export function deselect(): boolean {
  if (!hasSelection()) return false;
  selectTurn(null);
  return true;
}
/** Height of a glide from a place where the height of the wing or of the ground is not known, m above the ground. */
const UNKNOWN_HEIGHT = 400;

/* ---- the pane ---- */
const changeSpeed = (steps: number): void => {
  S.route.speed = clamp(stepped(detachNow().speed, format().turns.wind, steps), ...ROUTE_SPEEDS);
};
const savedById = (id: string) => S.routes.find(one => one.id === id);

define({
  route() {
    const resumes = resumedUnder && routeUnder?.route === S.route && (isFlying() || matchesViews(routeUnder.views));
    if (resumes || (hasRouteBelow() && S.route.points.length)) openRoute();
    else if (S.pane === 'launch') act('route-from');
    else {
      resetOffScreenRoute();
      openRoute();
    }
  },
  'route-from'() {
    /* the open place, also while its forecast is loading */
    const { lat, lon } = middle();
    const start = xy(lat, lon);
    if (S.route.points.length > 1 && isSamePlace(S.route.points[0]!, start)) openRoute();
    else {
      replaceRoute([start], true);
      S.route.given = true;
      S.page = 'xc';
    }
  },
  'route-page'(id) {
    const next = !id || S.page === id ? null : named(ROUTE_PAGES, id);
    if (next === 'xc' && S.page !== 'xc') resetOffScreenRoute();
    S.page = next;
  },
  'route-set': line =>
    replaceRoute(
      line
        .split(';')
        .map(positionIn)
        .filter(at => at !== null),
      true
    ),
  'route-load'(id) {
    const route = savedById(id);
    if (!route) return;
    const { page } = S;
    replaceRoute(route.points, true, route.controlled);
    /* the wide layout has room for the list too, so the next one is a click away */
    if (isWide()) S.page = page;
  },
  'route-keep'() {
    const { points } = S.route;
    if (points.length > 1) keepRoute(points, nameOfLine(points));
  },
  'route-forget'(id) {
    const route = savedById(id);
    if (!route) return;
    remember({ removed: route });
    S.routes = S.routes.filter(one => one !== route);
    toast('trash', 'Route removed', UNDO);
  },
  /** The pencil needs the flat map. */
  'route-draw'() {
    S.route.drawing = !S.route.drawing;
    if (S.route.drawing) closeRelief();
  },
  'route-undo'() {
    if (S.route.isDragged) return;
    if (S.message?.undo === UNDO) S.message = null;
    const { removed } = restore() ?? {};
    if (removed) {
      const exists = S.routes.some(
        r => r.id === removed.id || (r.controlled === removed.controlled && isSameLine(r.points, removed.points))
      );
      if (!exists) S.routes = [removed, ...S.routes];
    } else if (!S.route.points.every(inSight)) showLine();
  },
  'route-loop'() {
    const { points } = S.route;
    if (points.length > 2) applyLine([...points, points[0]!]);
  },
  'route-turn': () => applyLine([...S.route.points].reverse()),
  'route-clear'() {
    applyLine([], true);
    selectTurn(null);
    S.page = null;
  },
  'route-ground'() {
    S.route.overGround = !detachNow().overGround;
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
    const from = points[next - 1];
    const to = points[next];
    if (!from || !to) return;
    applyLine([...points.slice(0, next), between(from, to, 0.5), ...points.slice(next)]);
    selectTurn(next);
  },
  'route-drop'() {
    const { points, selected } = S.route;
    if (selected === null) return;
    applyLine(points.filter((_, i) => i !== selected));
    selectTurn(null);
  },
  'route-glide'() {
    const place = selectedPlace();
    if (!place) return;
    const { at, z } = place;
    const t = place.t ?? timeOf('route');
    const base = routeLine([at])[0]!;
    const ground = valueOf(reliefOf(S.route.points))?.at(...at) ?? null;
    const h = z === null || ground === null ? UNKNOWN_HEIGHT : Math.max(0, Math.round(z - ground));
    act(`glide-from:${placeText(base)};${h};${t}`);
    flyTo(base, AT_GLIDE);
  },
  /** Moves the wing to a distance from the start, m. */
  'route-at': metres => moveWing(Number(metres)),
  /** The windgram at the selected place, at the hour and the height of the wing there. */
  'route-here'() {
    const place = selectedPlace();
    if (!place) return;
    const { at, z } = place;
    const t = place.t ?? timeOf('route');
    requestPlace(latLon(at), { t, page: 'windgram', ...(z !== null && { aloft: z }) });
  }
});
/** A tap changes the kind of the speed, a drag sideways the speed. */
slider('route-speed', {
  sideways: true,
  pullOnly: true,
  ...inSteps(DIAL_PX, steps => {
    changeSpeed(steps);
    render();
  })
});
