import { signal } from '@preact/signals';
import type { RoutePlannerModule, RouteWiring } from '../features/route/route-types';
import type { PreviewContext } from './context';
import type { PreviewOps } from './display-ops';

/** Whether the planner is open, for the rail button. */
export const routeOpen = signal(false);

/**
 * The route's handle in the startup bundle. The planner chunk loads on first use (the Route button, **X**, the
 * point card or a `route=` link) and its session does the rest; until then the map's clicks and Escape are its own.
 */
export function createRouteWiring(ctx: PreviewContext, ops: Pick<PreviewOps, 'writeUrl'>, deps: {
  readonly root: HTMLElement;
  readonly hint: (text: string) => void;
  readonly snap: (at: { lat: number; lon: number }, zoom: number) => { lat: number; lon: number; name?: string } | null;
  readonly launch: (at: { lat: number; lon: number }, radiusM: number) => { lat: number; lon: number; name?: string } | null;
  readonly selectFrame: (id: string) => void;
  readonly openPoint: (at: { lat: number; lon: number }) => void;
  readonly closePoint: () => void;
  /** Loads the planner chunk; the entry passes it, so the startup graph never reaches the planner's TSX. */
  readonly load: () => Promise<RoutePlannerModule>;
}): RouteWiring {
  let session: RouteWiring | null = null, loading: Promise<RouteWiring> | null = null;
  const ready = (): Promise<RouteWiring> => loading ??= deps.load().then(module => {
    session = module.createRouteSession(ctx, ops, { ...deps, opened: open => { routeOpen.value = open; deps.root.toggleAttribute('data-route', open); } });
    return session;
  }, (error: unknown) => { loading = null; throw error; }); // Offline: the next press tries again.
  const later = (run: (route: RouteWiring) => void) => { void ready().then(route => { if (!ctx.aborted()) run(route); }, () => deps.hint('Couldn\'t load the route planner')); };
  return {
    toggle: () => later(route => route.toggle()),
    fromPoint: at => later(route => route.fromPoint(at)),
    consumes: point => session?.consumes(point) ?? false,
    escape: () => session?.escape() ?? false,
    key: event => session?.key(event) ?? false,
    encoded: () => session?.encoded() ?? null,
    restore(encoded, fit) {
      if (session) session.restore(encoded, fit);
      else if (encoded !== null) later(route => route.restore(encoded, fit));
    }
  };
}
