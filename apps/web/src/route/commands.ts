/** Commands of the route pane. */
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
  withoutRepeats,
  xNear,
  type Pos,
  type Spot
} from '@av/pilot';
import { clamp, minBy, stepped } from '@av/air/math';
import {
  act,
  update,
  beforeDraw,
  cancelRouteDrag,
  closeRelief,
  define,
  showSection,
  format,
  hasRouteBelow,
  inPane,
  isSameLine,
  isSamePlace,
  isWide,
  keepRoute,
  keptRoute,
  flightOrigin,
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
  stopPlay,
  toast,
  type Extent,
  type SavedRoute
} from '@av/state';
import { DIAL_PX, inSteps, rollback, slider } from '../dom/touch.ts';
import { inSight, isFlying } from '../map/camera.ts';
import { launchesInView } from '../map/launches.ts';
import { nameOfLine } from '../map/near.ts';
import { hidesMap } from '../parts/pane/index.ts';
import { requestPlace } from '../places/open.ts';
import { hasSelection, inViewRoute, isOnScreenLine } from './selection.ts';
import { forgetDays } from './days.ts';
import { lineNow, rememberLine, rememberTiming, removeSaved, restore, UNDO } from './history.ts';
import { flightKey, routeSpeedNow, selectedTools, wingNow } from './flight.ts';
import { moveWing } from './wing.ts';
import { followOffline, switchOffline } from './offline.ts';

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
  if (S.route.beforeDrag && inPane() !== 'route') cancelRouteDrag();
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
  if (S.pane !== 'route' || !S.extent) settledExtent = null;
  else if (!isFlying() && !hidesMap()) {
    if (S.extent === settledExtent && !isOnScreenLine(S.route.points)) update(S, { extent: null });
    settledExtent = S.extent;
  }
});

/* ---- the line ---- */
/** Replaces the line `from`. The wing goes to the nearest place on the new one. */
function lay(points: readonly Pos[], { points: prev, along }: Pick<typeof S.route, 'points' | 'along'>): void {
  const wing =
    along !== null && points.length > 1 ? metresTo(points, placeOn(prev, along), { metres: along, within: 0 }) : null;
  update(S.route, { points, controlled: undefined, along: wing, given: S.route.given && points.length === 1 });
}
function checkSendable(line: readonly Pos[]): boolean {
  if (isSendable(line)) return true;
  toast('route', `At most ${MAX_POINTS} turnpoints, ${format().distance(MAX_LENGTH_M)}`);
  return false;
}
export function beginTask(points: readonly Pos[]): boolean {
  if (!checkSendable(points)) return false;
  cancelRouteDrag();
  rememberLine('task');
  forgetDays();
  return true;
}
const hasLinked = (): boolean => !!(S.route.legSpeeds || S.route.suggestedMode);
function detachNow() {
  const { speed, overGround } = routeSpeedNow();
  if (hasLinked()) {
    rememberTiming();
    update(S.route, { speed, overGround, ...NO_SCHEDULE });
  }
  return { speed, overGround };
}
const worldShift = (a: readonly Pos[], b: readonly Pos[]): number =>
  a[0] && b[0] ? xNear(b[0][0], a[0][0]) - b[0][0] : 0;
function applyLine(points: readonly Pos[], clear?: boolean, controlled?: SavedRoute['controlled']): 0 | 1 | 2 {
  const line = withoutRepeats(points);
  cancelRouteDrag();
  if (!checkSendable(line)) return 0;
  const diff = (clear && controlled !== S.route.controlled) || !isSameLine(line, S.route.points);
  const dirty = S.route.own !== null || hasLinked();
  if (diff || (clear && dirty)) {
    if (!clear) followOffline(S.route.points, line);
    rememberLine(dirty ? 'plan' : 'line');
    if (clear || dirty) update(S.route, { ...ownSpeed(S), own: null, ...NO_SCHEDULE });
    update(S.map, { x: S.map.x + worldShift(line, points) });
    lay(line, S.route);
    if (controlled) update(S.route, { controlled });
  }
  return diff ? 2 : 1;
}
/** Shows a line while it is dragged, keeping it in the drag's world copy until `settle`. */
export function pull(points: readonly Pos[]): void {
  const line = withoutRepeats(points);
  const before = S.route.beforeDrag ?? lineNow();
  if (!S.route.beforeDrag) update(S.route, { beforeDrag: before });
  const shift = worldShift(points, line);
  lay(shift ? line.map(([x, y]): Pos => [x + shift, y]) : line, before);
}
/** Reapply the final line to the committed route as one ordinary edit. */
export function settle(points: readonly Pos[]): void {
  if (applyLine(points)) update(S.route, { selected: null });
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
  update(S.route, { drawing: false });
  forgetDays();
  if (fit) openRoute();
  else {
    selectTurn(null);
    update(S, { extent: null });
  }
  if (res > 1 && unsaved) toast('route', 'Route replaced', UNDO);
}
function resetOffScreenRoute(): void {
  if (S.route.points.length && !inViewRoute()) replaceRoute([]);
}

export function addPoint(at: Pos, reset?: boolean): void {
  const pt = snapped(at);
  if (reset) replaceRoute([pt]);
  else if (applyLine([...S.route.points, pt])) update(S.route, { drawing: false });
}
/** Makes a place a turnpoint: on the leg of the wing, or else at the end. */
export function addPlace(at: Pos): void {
  const { points } = S.route;
  const leg = wingNow()?.stretch.leg ?? points.length;
  applyLine([...points.slice(0, leg), at, ...points.slice(leg)]);
}

/* ---- the selected place ---- */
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
  update(S.route, { speed: clamp(stepped(detachNow().speed, format().turns.wind, steps), ...ROUTE_SPEEDS) });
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
    const start = flightOrigin();
    if (S.route.points.length > 1 && isSamePlace(S.route.points[0]!, start)) openRoute();
    else {
      replaceRoute([start], true);
      update(S.route, { given: true });
      showSection('xc');
    }
  },
  'route-page'(id) {
    const next = !id || S.page === id ? null : named(ROUTE_PAGES, id);
    if (next === 'xc' && S.page !== 'xc') resetOffScreenRoute();
    showSection(next);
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
    if (isWide()) showSection(page);
  },
  'route-keep'() {
    const { points } = S.route;
    if (points.length > 1) keepRoute(points, nameOfLine(points));
  },
  'route-forget'(id) {
    if (removeSaved(id)) toast('trash', 'Route removed', UNDO);
  },
  /** The pencil needs the flat map. */
  'route-draw'() {
    update(S.route, { drawing: !S.route.drawing });
    if (S.route.drawing) closeRelief();
  },
  'route-undo'() {
    const before = S.route.points;
    if (restore() !== 'line') return;
    followOffline(before, S.route.points);
    if (!S.route.points.every(inSight)) showLine();
  },
  'route-offline': () => switchOffline(S.route.points),
  'route-loop'() {
    const { points } = S.route;
    if (points.length > 2) applyLine([...points, points[0]!]);
  },
  'route-turn': () => applyLine([...S.route.points].reverse()),
  'route-clear'() {
    applyLine([], true);
    selectTurn(null);
    showSection(null);
  },
  'route-ground'() {
    update(S.route, { overGround: !detachNow().overGround });
  },
  'route-speed': by => changeSpeed(Number(by)),
  'route-pick'(index) {
    const isSame = index === '' || S.route.selected === Number(index);
    selectTurn(isSame ? null : Number(index));
    if (!isSame) showSection(null);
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
    const { glide } = selectedTools();
    if (!glide) return;
    stopPlay();
    const { t, route } = S;
    const { along } = route;
    const flight = flightKey(route.points);
    act(
      `glide-from:${placeText(glide.at)};${glide.height ?? UNKNOWN_HEIGHT};${glide.ms}`,
      () => S.t === t && S.route.along === along && flightKey(S.route.points) === flight
    );
  },
  /** Moves the wing to a distance from the start, m. */
  'route-at': metres => moveWing(Number(metres)),
  /** The windgram at the selected place, at the hour and the height of the wing there. */
  'route-here'() {
    const { forecast } = selectedTools();
    if (!forecast) return;
    const { at, z, ms } = forecast;
    const place = latLon(at);
    const arrival = { place, ms };
    requestPlace(place, { arrival, page: 'windgram', ...(z !== null && { aloft: z }) });
  }
});
/** A tap changes the kind of the speed, a drag sideways the speed. */
slider('route-speed', {
  snapshot: () =>
    rollback(S.route, 'speed', 'overGround', 'history', ...(Object.keys(NO_SCHEDULE) as (keyof typeof NO_SCHEDULE)[])),
  sideways: true,
  pullOnly: true,
  ...inSteps(DIAL_PX, steps => {
    changeSpeed(steps);
    render();
  })
});
