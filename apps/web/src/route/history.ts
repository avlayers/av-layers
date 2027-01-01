/** Undo steps and the route notification that refers to the latest step. */
import { assign, S, type RouteStep } from '@av/state';

const MAX_UNDO = 30;
/** The undo of a message about a route. */
export const UNDO = 'route-undo';
/** Stores the current route for undo. A message that offers to undo the step before it goes. */
export function remember(extra?: Pick<RouteStep, 'removed' | 't'>): void {
  if (S.message?.undo === UNDO) S.message = null;
  const { selected: _s, drawing: _d, isDragged: _i, includeControlled: _ic, history, ...base } = S.route;
  S.route.history = [...history, { ...base, ...extra }].slice(-MAX_UNDO);
}
/** Takes the last step back. */
export function restore(): RouteStep | undefined {
  const { history } = S.route;
  const before = history.at(-1);
  if (before) {
    const { removed: _r, t, ...base } = before;
    assign(S.route, { ...base, history: history.slice(0, -1), selected: null });
    if (t !== undefined) S.t = t;
  }
  return before;
}
