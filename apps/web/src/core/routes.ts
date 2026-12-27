/** Lines of routes, and the saved ones. */
import type { Pos } from '@av/pilot';
import { openPane } from './navigation.ts';
import { assign, S, type SavedRoute } from './state.ts';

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
