/** The XC tasks from the start: the search, the rows of its list, and opening one as the route. */
import {
  valueOf,
  XC_MODES_LIST,
  type Clock,
  type Reading,
  type Standing,
  type XcEstimate,
  type XcMode,
  type XcTask,
  type XcWindow
} from '@av/feed';
import { bearing, distance, NO_CALL, pointName, ROUTE_SPEEDS, routeLine, WAITING, type Settled } from '@av/pilot';
import { clamp, MINUTE_MS, minBy } from '@av/air/math';
import {
  activeSchedule,
  assign,
  chosen,
  clockNow,
  dayOf,
  define,
  exactHour,
  feed,
  isOnBar,
  isSameLine,
  isWide,
  keptRoute,
  msOf,
  named,
  NO_SCHEDULE,
  ownSpeed,
  pickTime,
  routeRun,
  S,
  scheduled,
  showLine,
  toast
} from '@av/state';
import { verdictOffered } from '@av/state/route';
import { beginTask, xcOrigin } from './commands.ts';

let aOrigin = '';
let aMode: XcWindow | '' = '';
let qMs = 0;
let appMs = 0;

const near60s = (a: number, b: number): boolean => Math.abs(a - b) < MINUTE_MS;

export function xcEstimate(origin: Standing): Reading<XcEstimate> {
  const originKey = `${origin.lat.toFixed(4)},${origin.lon.toFixed(4)}`;
  const startMode = S.xc.start;
  const date = clockNow().date(dayOf(S.t));
  const oClock = feed().clock(origin);
  let nowMs = msOf(S.t);
  if (startMode === 'day') {
    nowMs = oClock.lack
      ? Date.parse(date) + 432e5 - Math.round(origin.lon * 24e4)
      : oClock.ms(oClock.day(date) * 24 + 12);
  }
  const sameTime =
    aMode === startMode &&
    (near60s(nowMs, qMs) || (startMode !== 'day' && S.route.suggestedMode !== null && near60s(nowMs, appMs)));
  if (aOrigin !== originKey || !sameTime) {
    qMs = nowMs;
    appMs = 0;
    aOrigin = originKey;
    aMode = startMode;
  }
  return feed().xcRoutes(origin, qMs, S.xc.polar, chosen(), startMode, S.route.includeControlled);
}

/** The route of a task as a tap opens it, and its start. */
function planOf(estimate: XcEstimate, task: XcTask) {
  const points = routeLine(task.turnpoints.map(tp => tp.at));
  const { legSpeeds, startMs, launchDwellS } = task;
  const schedule =
    estimate.from.buildId && legSpeeds?.length === points.length - 1 && legSpeeds.every(v => v > 0)
      ? scheduled(estimate.from, estimate.polar, startMs, legSpeeds, launchDwellS)
      : NO_SCHEDULE;
  const clock = clockNow();
  const t = clock.t(startMs);
  return {
    route: {
      points,
      own: ownSpeed(S),
      speed: clamp(task.averageSpeedMps, ...ROUTE_SPEEDS),
      overGround: true,
      ...schedule
    },
    start: isOnBar(t) ? t : exactHour(clock, startMs)
  };
}
/** The verdict that the planner gives a task. The weather of a whole list is several MB, too much for a data saver. */
export function callOf(estimate: XcEstimate, task: XcTask, isLoaded: boolean | undefined): Settled {
  if (isLoaded === undefined) return NO_CALL;
  if (!isLoaded) return WAITING;
  const { route, start } = planOf(estimate, task);
  return verdictOffered(route, start);
}
function applyTask(estimate: XcEstimate, task: XcTask): void {
  const { route, start } = planOf(estimate, task);
  const { points } = route;
  const cur = S.route;
  if (!beginTask(points)) return;
  const { points: prev, suggestedMode } = cur;
  const isLost = prev.length > 1 && !suggestedMode && !keptRoute(prev) && !isSameLine(points, prev);
  assign(cur, {
    ...route,
    along: null,
    selected: null,
    drawing: false,
    given: false,
    controlled: estimate.controlled,
    suggestedMode: task.mode
  });
  pickTime(start);
  appMs = task.startMs;
  showLine();
  if (isLost) toast('route', 'Route replaced', 'route-undo');
  if (!isWide()) S.page = null;
}

define({
  'xc-controlled'() {
    S.route.includeControlled = S.route.includeControlled ? undefined : 'include';
  },
  'route-xc'(raw) {
    const [mode, rank = '0'] = raw.split('.');
    const [origin] = xcOrigin();
    const estimate = origin && valueOf(xcEstimate(origin));
    const task = estimate && choicesOf(estimate, named(XC_MODES_LIST, mode!))[Number(rank)];
    if (estimate && task) applyTask(estimate, task);
  }
});

/** The best route of one type, then its alternatives. */
const choicesOf = ({ routes, alternatives = [] }: XcEstimate, mode: XcMode): readonly XcTask[] =>
  [...routes, ...alternatives].filter(t => t.mode === mode);
/** The rows of the list: the best route of each type, then all alternatives. */
export function rowsOf(
  estimate: XcEstimate
): readonly (readonly [mode: XcMode, rank: number, task?: XcTask | undefined])[] {
  const all = XC_MODES_LIST.map(m => choicesOf(estimate, m).map((task, i) => [m, i, task] as const));
  return [...all.map(([best], i) => best ?? ([XC_MODES_LIST[i]!, 0] as const)), ...all.flatMap(own => own.slice(1))];
}
/** Compass point of the turnpoint farthest from launch. */
export function heading({ turnpoints }: XcTask): string {
  const [from, ...rest] = turnpoints.map(tp => tp.at);
  return pointName(
    bearing(
      from!,
      minBy(rest, at => -distance(from!, at))!
    )
  );
}

export function isActiveEstimate({ from, polar, controlled }: XcEstimate): boolean {
  const s = activeSchedule(S.route, msOf(S.t), routeRun(), S.model);
  return (
    !!s &&
    controlled === S.route.controlled &&
    s.polar === polar &&
    s.model === from.model &&
    s.cycle === from.cycle &&
    s.buildId === from.buildId
  );
}

/** The clock at the start of the tasks. */
export const startClock = (origin: Standing | null): Clock => (origin ? feed().clock(origin) : clockNow());
