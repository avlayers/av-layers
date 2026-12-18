import { signal } from '@preact/signals';
import type { RouteBriefing, RoutePlannerModule, RouteSessionDeps, RouteWiring } from '../features/route/route-types';
import type { PreviewContext } from './context';
import type { PreviewOps } from './display-ops';

/** Whether the planner is open, for the Route button. */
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
  // A link's route while the planner chunk loads: the URL keeps it, so a reload before the route draws still has it.
  let pending: { readonly encoded: string; readonly briefing: RouteBriefing } | null = null;
  const ready = (): Promise<RouteWiring> => loading ??= deps.load().then(module => {
    session = module.createRouteSession(ctx, ops, { ...deps, opened: open => { routeOpen.value = open; deps.root.toggleAttribute('data-route', open); } });
    return session;
  }).catch((error: unknown) => { loading = null; throw error; }); // Offline: the next press tries again.
  const later = (run: (route: RouteWiring) => void): Promise<void> => ready().then(route => { if (!ctx.aborted()) run(route); }, () => deps.hint('Couldn\'t load the route planner'));
  return {
    toggle: () => { void later(route => route.toggle()); },
    fromPoint: at => { void later(route => route.fromPoint(at)); },
    escape: () => session?.escape() ?? false,
    key: event => session?.key(event) ?? false,
    encoded: () => session ? session.encoded() : pending?.encoded ?? null,
    briefing: () => session ? session.briefing() : pending?.briefing ?? {},
    suspend: push => session?.suspend(push),
    restore(encoded, ...options) {
      if (session) { session.restore(encoded, ...options); return; }
      if (encoded === null) { pending = null; return; }
      // Glide's hand-off (`pushIfCurrent`) enters the URL only once the planner takes it.
      const [, { routeAt, routeSpeed, routeSpeedMode } = {}, current] = options;
      const mine = pending = current ? null : { encoded, briefing: { routeAt, routeSpeed, routeSpeedMode } };
      const restored = later(route => { if (pending === mine) route.restore(encoded, ...options); });
      // A newer restore or a failed load ends it; once restored, the session owns the route.
      void restored.finally(() => { if (pending === mine) pending = null; });
      return restored;
    }
  };
}
