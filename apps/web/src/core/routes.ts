/** Lines of routes, XC schedule validity, and the saved ones. */
import { XC_POLAR_CAP_MPS, type Run } from '@av/feed';
import type { Pos } from '@av/pilot';
import { openPane } from './navigation.ts';
import { assign, S, type RouteState, type SavedRoute } from './state.ts';

interface ActiveSchedule {
  readonly legSpeeds: readonly number[];
  readonly launchDwellS: number;
  readonly polarSpeed: number | undefined;
}
type ScheduledRoute = Pick<
  RouteState,
  'points' | 'overGround' | 'legSpeeds' | 'launchDwellS' | 'scheduledStartMs' | 'scheduledRun' | 'scheduledPolar'
>;
/** Valid per-leg XC schedule at `startMs` for `run` (or `selectedModel` when `run` is unavailable), else null. */
export function activeSchedule(
  route: ScheduledRoute,
  startMs: number,
  run?: Pick<Run, 'model' | 'cycle'> | null,
  selectedModel?: string | null
): ActiveSchedule | null {
  if (!route.overGround || !route.legSpeeds || route.legSpeeds.length !== route.points.length - 1) return null;
  if (route.scheduledStartMs === null || Math.abs(startMs - route.scheduledStartMs) >= 60_000) return null;
  if (route.scheduledRun) {
    if (run) {
      if (run.model !== route.scheduledRun.model || run.cycle !== route.scheduledRun.cycle) return null;
    } else if (selectedModel && selectedModel !== route.scheduledRun.model) {
      return null;
    }
  }
  return {
    legSpeeds: route.legSpeeds,
    launchDwellS: route.launchDwellS,
    polarSpeed: route.scheduledPolar ? XC_POLAR_CAP_MPS[route.scheduledPolar] : undefined
  };
}
/** Whether ground speed applies now: falls back to wind-affected airspeed when a scheduled XC route is viewed at another time/run. */
export const effectiveOverGround = (
  route: ScheduledRoute,
  startMs: number,
  run?: Pick<Run, 'model' | 'cycle'> | null,
  selectedModel?: string | null
): boolean =>
  route.legSpeeds !== null ? activeSchedule(route, startMs, run, selectedModel) !== null : route.overGround;

export const clearSchedule = (route: RouteState = S.route): void =>
  assign(route, {
    legSpeeds: null,
    launchDwellS: 0,
    scheduledStartMs: null,
    scheduledRun: null,
    scheduledPolar: null,
    suggestedMode: null
  });

/** Detaches a schedule on manual edits while preserving the currently shown wind mode. */
export function detachSchedule(
  startMs: number,
  run?: Pick<Run, 'model' | 'cycle'> | null,
  selectedModel?: string | null
): void {
  if (S.route.legSpeeds === null && S.route.suggestedMode === null) return;
  S.route.overGround = effectiveOverGround(S.route, startMs, run, selectedModel);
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
