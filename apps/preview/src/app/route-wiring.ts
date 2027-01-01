import { signal } from '@preact/signals';
import type { RouteBriefing, RoutePlannerModule, RouteSessionDeps, RouteWiring } from '../features/route/route-types';
import type { PreviewContext } from './context';
import type { PreviewOps } from './display-ops';
import { ROUTE_CONTROLLED_KEY, ROUTE_KEY, ROUTE_RECENT_KEY } from '@av/versions';
import { removeStored, safeStorage } from '../platform/storage';
import { offlineRoute } from './pack-wiring';

/** Whether the planner is open, for the Route button. */
export const routeOpen = signal(false);

/** Whether a route waits behind an open forecast: the card then adds to it. */
export const routeAside = signal(false);

/** Clear location data: removes the recent routes and, unless `keep` (a route shows or waits behind a panel), the stored one. */
export function clearStoredRoutes(keep: boolean): boolean {
  const storage = safeStorage();
  const recent = removeStored(storage, ROUTE_RECENT_KEY);
  if (keep) return recent;
  // An older `1` names the stored route as the one kept offline: read it before that goes.
  offlineRoute();
  const route = removeStored(storage, ROUTE_KEY);
  return removeStored(storage, ROUTE_CONTROLLED_KEY) && route && recent;
}

/**
 * The route's handle in the startup bundle. The planner chunk loads on first use (the Route button, **X**, the
 * point card or a `route=` link) and its session does the rest; until then the map's clicks and Escape are its own.
 */
export function createRouteWiring(ctx: PreviewContext, ops: Pick<PreviewOps, 'writeUrl'>, deps: Omit<RouteSessionDeps, 'opened'> & {
  /** Loads the planner chunk; the entry passes it, so the startup graph never reaches the planner's TSX. */
  readonly load: () => Promise<RoutePlannerModule>;
}): RouteWiring {
  let session: RouteWiring | null = null, loading: Promise<RouteWiring> | null = null, reserved = false;
  // A link's route while the planner chunk loads: the URL keeps it, so a reload before the route draws still has it.
  let pending: { readonly encoded: string; readonly briefing: RouteBriefing } | null = null;
  // Reserves the route's foot on a cold `route=` link before the planner chunk lands, so `.sh-float` and `.sh-wind` paint in place.
  const reserve = (on: boolean) => {
    if (reserved === on) return;
    reserved = on;
    routeOpen.value = on;
    deps.root.toggleAttribute?.('data-route', on);
    const style = deps.root.style;
    if (!style) return;
    if (on) {
      const rail = parseFloat(style.getPropertyValue('--rail-clearance')) || 160;
      const profile = Math.max(100, Math.min(200, (deps.root.ownerDocument?.defaultView?.innerHeight ?? 664) - rail - 222));
      style.setProperty('--route-strip-height', `${Math.round(profile + 196)}px`);
      style.setProperty('--route-strip-foot', 'calc(env(safe-area-inset-bottom, 0px) + 6px)');
    } else {
      style.removeProperty('--route-strip-height');
      style.removeProperty('--route-strip-foot');
    }
  };
  const ready = (): Promise<RouteWiring> => loading ??= deps.load().then(module => {
    deps.root.style?.removeProperty('--route-strip-foot');
    session = module.createRouteSession(ctx, ops, { ...deps, opened: open => { reserved = false; routeOpen.value = open; deps.root.toggleAttribute('data-route', open); } });
    return session;
  }).catch((error: unknown) => { loading = null; reserve(false); throw error; }); // Offline: the next press tries again.
  const later = (run: (route: RouteWiring) => void): Promise<void> => ready().then(route => { if (!ctx.aborted()) run(route); }, () => deps.hint('Couldn\'t load the route planner'));
  return {
    toggle: () => { void later(route => route.toggle()); },
    // Read at the press: the card closes next, which brings the route back.
    fromPoint: at => { const adds = routeAside.peek(); void later(route => route.fromPoint(at, adds)); },
    forget: () => session ? session.forget() : clearStoredRoutes(routeOpen.peek() || routeAside.peek()),
    escape: () => session?.escape() ?? false,
    key: event => session?.key(event) ?? false,
    encoded: () => session ? session.encoded() : pending?.encoded ?? null,
    briefing: () => session ? session.briefing() : pending?.briefing ?? {},
    suspend: push => session?.suspend(push),
    restore(encoded, ...options) {
      if (session) { if (encoded === null) reserve(false); session.restore(encoded, ...options); return; }
      if (encoded === null) { pending = null; reserve(false); return; }
      // Glide's hand-off (`pushIfCurrent`) enters the URL only once the planner takes it.
      const [, { routeControlled, routeAt, routeSpeed, routeSpeedMode, routeLegSpeeds, routeLaunchDwellS, routeScheduleBuildId } = {}, current] = options;
      const mine = pending = current ? null : { encoded, briefing: { routeControlled, routeAt, routeSpeed, routeSpeedMode, routeLegSpeeds, routeLaunchDwellS, routeScheduleBuildId } };
      if (!current) reserve(true);
      const restored = later(route => { if (pending === mine) route.restore(encoded, ...options); });
      // A newer restore or a failed load ends it; once restored, the session owns the route.
      void restored.finally(() => { if (pending === mine) pending = null; if (reserved && !session?.encoded()) reserve(false); });
      return restored;
    }
  };
}
