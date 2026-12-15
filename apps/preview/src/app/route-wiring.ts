import { signal } from '@preact/signals';
import type { RoutePlannerModule, RouteSessionDeps, RouteWiring } from '../features/route/route-types';
import type { PreviewContext } from './context';
import type { PreviewOps } from './display-ops';

/** Whether the planner is open, for the rail button. */
export const routeOpen = signal(false);

/**
 * The route's handle in the startup bundle. The planner chunk loads on first use (the Route button, **X**, the
 * point card or a `route=` link) and its session does the rest; until then the map's clicks and Escape are its own.
 */
export function createRouteWiring(ctx: PreviewContext, ops: Pick<PreviewOps, 'writeUrl'>, deps: Omit<RouteSessionDeps, 'opened'> & {
  /** Loads the planner chunk; the entry passes it, so the startup graph never reaches the planner's TSX. */
  readonly load: () => Promise<RoutePlannerModule>;
}): RouteWiring {
  let session: RouteWiring | null = null, loading: Promise<RouteWiring> | null = null;
  const ready = (): Promise<RouteWiring> => loading ??= deps.load().then(module => {
    session = module.createRouteSession(ctx, ops, { ...deps, opened: open => { routeOpen.value = open; deps.root.toggleAttribute('data-route', open); } });
    return session;
  }).catch((error: unknown) => { loading = null; throw error; }); // Offline: the next press tries again.
  const later = (run: (route: RouteWiring) => void) => { void ready().then(route => { if (!ctx.aborted()) run(route); }, () => deps.hint('Couldn\'t load the route planner')); };
  return {
    toggle: () => later(route => route.toggle()),
    fromPoint: at => later(route => route.fromPoint(at)),
    escape: () => session?.escape() ?? false,
    key: event => session?.key(event) ?? false,
    encoded: () => session?.encoded() ?? null,
    briefing: () => session?.briefing() ?? {},
    suspend: push => session?.suspend(push),
    restore(encoded, fit, briefing, pushIfCurrent) {
      const apply = (route: RouteWiring) => {
        if (pushIfCurrent && !pushIfCurrent()) return;
        route.restore(encoded, fit, briefing);
        if (pushIfCurrent) ops.writeUrl('push');
      };
      if (session) apply(session);
      else if (encoded !== null) later(apply);
    }
  };
}
