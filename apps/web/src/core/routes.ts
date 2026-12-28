/** Lines of routes, XC schedule validity, and the saved ones. */
import { XC_POLAR_WINGS, type Run } from '@av/feed';
import type { Pos, Wing } from '@av/pilot';
import { openPane } from './navigation.ts';
import { assign, S, type RouteState, type SavedRoute } from './state.ts';

interface ActiveSchedule {
  readonly legSpeeds: readonly number[];
  readonly launchDwellS: number;
  readonly polarWing: Wing;
  readonly polar: NonNullable<RouteState['scheduledPolar']>;
  readonly model: string;
  readonly cycle: number;
  readonly buildId: string;
}
type ScheduledRoute = Pick<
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
/** Only the forecast at departure can confirm a schedule, including one restored from a link. */
export function activeSchedule(
  route: ScheduledRoute,
  startMs: number,
  run?: Pick<Run, 'model' | 'cycle' | 'buildId'> | null,
  selectedModel?: string | null
): ActiveSchedule | null {
  if (!route.overGround || !route.legSpeeds || route.legSpeeds.length !== route.points.length - 1) return null;
  if (route.scheduledStartMs === null || Math.abs(startMs - route.scheduledStartMs) >= 60_000) return null;
  const origin = route.scheduledRun;
  const polar = route.scheduledPolar;
  if (!polar || !origin?.buildId || !run || run.buildId !== origin.buildId) return null;
  if (run.model !== origin.model || run.cycle !== origin.cycle || (selectedModel && selectedModel !== origin.model))
    return null;
  return {
    model: origin.model,
    cycle: origin.cycle,
    buildId: origin.buildId,
    polar,
    legSpeeds: route.legSpeeds,
    launchDwellS: route.launchDwellS,
    polarWing: XC_POLAR_WINGS[polar]
  };
}
/** Effective route speed and wind mode: reverts to `route.own` (or airspeed) when a scheduled XC route is viewed at another time/run. */
export function effectiveRouteSpeed(
  route: ScheduledRoute,
  startMs: number,
  run?: Pick<Run, 'model' | 'cycle' | 'buildId'> | null,
  selectedModel?: string | null
): { readonly speed: number; readonly overGround: boolean; readonly schedule: ActiveSchedule | null } {
  const schedule = activeSchedule(route, startMs, run, selectedModel);
  if (schedule) return { speed: route.speed, overGround: true, schedule };
  if (route.legSpeeds !== null) {
    const fallback = route.own ?? { speed: route.speed, overGround: false };
    return { ...fallback, schedule: null };
  }
  return { speed: route.speed, overGround: route.overGround, schedule: null };
}

export const clearSchedule = (route: RouteState = S.route): void =>
  assign(route, {
    legSpeeds: null,
    launchDwellS: 0,
    scheduledStartMs: null,
    scheduledRun: null,
    scheduledPolar: null,
    suggestedMode: null
  });

/** Detaches a schedule on manual edits while preserving the currently effective speed and wind mode. */
export function detachSchedule(
  startMs: number,
  run?: Pick<Run, 'model' | 'cycle' | 'buildId'> | null,
  selectedModel?: string | null
): void {
  if (S.route.legSpeeds === null && S.route.suggestedMode === null) return;
  const { speed, overGround } = effectiveRouteSpeed(S.route, startMs, run, selectedModel);
  assign(S.route, { speed, overGround });
  clearSchedule(S.route);
}

/** A line as part of a cache key, rounded to 0.1 units (7 m). */
export const lineKey = (points: readonly Pos[]): string => points.map(at => at.map(v => v.toFixed(1)).join()).join(';');
export const isSameLine = (a: readonly Pos[], b: readonly Pos[]): boolean => lineKey(a) === lineKey(b);
/** The saved route with this line. */
export const keptRoute = (line: readonly Pos[]): SavedRoute | undefined =>
  S.routes.find(({ points }) => isSameLine(points, line));
/** Adds a line to the saved routes. */
export function keepRoute(points: readonly Pos[], name: string): void {
  S.routes = [{ id: `r${Date.now().toString(36)}`, name, points }, ...S.routes];
}

/** The map shows the whole line. */
export const showLine = (): void => {
  S.extent = S.route.points.length ? { points: () => S.route.points, pad: 44, max: 7 } : null;
};

/** Selects a turnpoint, or nothing. */
export const selectTurn = (turn: number | null): void => assign(S.route, { selected: turn, along: null });

/** A driver link opens Pickup over the route before its pane has loaded. */
export function openRoute(): void {
  openPane('route');
  selectTurn(null);
  showLine();
}
