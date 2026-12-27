/** Lines of routes, and the saved ones. */
import type { Pos } from '@av/pilot';
import { S, type SavedRoute } from './state.ts';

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
