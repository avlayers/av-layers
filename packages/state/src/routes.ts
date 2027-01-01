/** Lines of routes, XC schedule validity, and the saved ones. */
import type { Run } from '@av/feed';
import type { Pos } from '@av/pilot';
import { MINUTE_MS } from '@av/air/math';
import { openPane } from './navigation.ts';
import { assign, S, type RouteState, type SavedRoute } from './state.ts';

interface ActiveSchedule {
  readonly legSpeeds: readonly number[];
  readonly launchDwellS: number;
  readonly polar: NonNullable<RouteState['scheduledPolar']>;
  readonly model: string;
  readonly cycle: number;
  readonly buildId: string;
}
/** What the timing and the verdict of a route depend on: the open one, or one that the XC finder offers. */
export type ScheduledRoute = Pick<
  RouteState,
  | 'points'
  | 'speed'
  | 'overGround'
  | 'own'
  | 'legSpeeds'
  | 'launchDwellS'
  | 'scheduledStartMs'
  | 'scheduledRun'
  | 'scheduledPolar'
>;
type ScheduleCheck =
  | { readonly kind: 'verified'; readonly schedule: ActiveSchedule }
  | { readonly kind: 'ordinary' | 'pending' | 'unavailable'; readonly schedule: null };
export type RunCheck = Pick<Run, 'model' | 'cycle' | 'buildId' | 'isBehind'>;
/** Only the forecast at departure can confirm a schedule, including one restored from a link. */
export function checkSchedule(
  route: ScheduledRoute,
  startMs: number,
  run: RunCheck | null | undefined,
  selectedModel?: string | null
): ScheduleCheck {
  const {
    legSpeeds,
    launchDwellS,
    overGround,
    points,
    scheduledStartMs: at,
    scheduledRun: origin,
    scheduledPolar: polar
  } = route;
  if (!origin) return { kind: 'ordinary', schedule: null };
  if (
    points.length < 2 ||
    !overGround ||
    legSpeeds?.length !== points.length - 1 ||
    at === null ||
    !(Math.abs(startMs - at) < MINUTE_MS) ||
    !polar ||
    !origin.buildId ||
    (selectedModel && selectedModel !== origin.model)
  )
    return { kind: 'unavailable', schedule: null };
  if (run === undefined) return { kind: 'pending', schedule: null };
  const { buildId, model, cycle } = origin;
  if (run?.buildId !== buildId || run.isBehind || run.model !== model || run.cycle !== cycle)
    return { kind: 'unavailable', schedule: null };
  return { kind: 'verified', schedule: { model, cycle, buildId, polar, legSpeeds, launchDwellS } };
}

export function activeSchedule(
  route: ScheduledRoute,
  startMs: number,
  run?: RunCheck | null,
  selectedModel?: string | null
): ActiveSchedule | null {
  return route.scheduledRun && checkSchedule(route, startMs, run, selectedModel).schedule;
}
/** Speed to use without a verified schedule, including in older link readers. */
export function unscheduledSpeed(route: ScheduledRoute): Pick<RouteState, 'speed' | 'overGround'> {
  if (!route.legSpeeds) return route;
  return route.own ?? { speed: route.speed, overGround: false };
}
/** Timing from an XC task or its link. */
export function scheduled(
  { model, cycle, buildId }: Pick<Run, 'model' | 'cycle' | 'buildId'>,
  scheduledPolar: ActiveSchedule['polar'],
  startMs: number,
  legSpeeds: readonly number[],
  launchDwellS = 0
) {
  return {
    legSpeeds,
    launchDwellS,
    scheduledStartMs: startMs,
    scheduledRun: { model, cycle, buildId },
    scheduledPolar
  };
}

/** Geometry cache keys round to 0.1 units (7 m). They do not identify a launch. */
export const positionKey = ([x, y]: Pos): string => `${x.toFixed(1)},${y.toFixed(1)}`;
export const lineKey = (points: readonly Pos[]): string => points.map(positionKey).join(';');
export const isSameLine = (a: readonly Pos[], b: readonly Pos[]): boolean => lineKey(a) === lineKey(b);
export const CLEARANCE = 'Check clearance';
/** The saved route with this line and warning. */
export const keptRoute = (line: readonly Pos[]): SavedRoute | undefined =>
  S.routes.find(({ points, controlled }) => controlled === S.route.controlled && isSameLine(points, line));
/** Adds a line to the saved routes. */
export function keepRoute(points: readonly Pos[], name: string): void {
  S.routes = [{ id: crypto.randomUUID(), name, points, controlled: S.route.controlled }, ...S.routes];
}

/** The map shows the whole line. */
export const showLine = (): void => {
  /* a start alone keeps the scale, so the goal is in reach */
  S.extent = S.route.points.length
    ? { points: () => S.route.points, pad: 44, max: S.route.points[1] ? 7 : S.map.k }
    : null;
};

/** Selects a turnpoint, or nothing. */
export const selectTurn = (turn: number | null): void => assign(S.route, { selected: turn, along: null });

/** A driver link opens Pickup over the route before its pane has loaded. */
export function openRoute(): void {
  openPane('route');
  selectTurn(null);
  showLine();
}
