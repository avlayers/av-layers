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
  readonly requestPanel?: () => () => boolean;
}): RouteWiring {
  let session: RouteWiring | null = null, loading: Promise<RoutePlannerModule> | null = null, reserved = false;
  // A link's route while the planner chunk loads: the URL keeps it, so a reload before the route draws still has it.
  let pending: { readonly encoded: string; readonly fit: boolean; readonly briefing?: RouteBriefing; readonly handoff: boolean } | null = null;
  // Glide's hand-off enters the URL only once the planner takes it.
  const linked = () => pending?.handoff ? null : pending;
  let resumeLink: (() => void) | undefined;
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
  // A link may be suspended and resumed before the module arrives. Keep its revision
  // separate from the shell request so a queued Add can follow that same restore.
  let revision = 0;
  const later = async (run: (route: RouteWiring) => void, accept?: () => boolean): Promise<void> => {
    const mine = revision;
    const current = () => (!accept || accept()) && mine === revision && !ctx.aborted();
    let module: RoutePlannerModule;
    try { module = await (loading ??= deps.load().catch((error: unknown) => { loading = null; throw error; })); }
    catch {
      if (current()) { pending = null; reserve(false); deps.hint("Couldn't load the route planner"); }
      return;
    }
    if (!current()) return;
    if (!session) {
      deps.root.style?.removeProperty('--route-strip-foot');
      try {
        session = module.createRouteSession(ctx, ops, { ...deps, opened: open => { reserved = false; routeOpen.value = open; deps.root.toggleAttribute('data-route', open); } });
      } catch {
        pending = null;
        reserve(false);
        deps.hint("Couldn't load the route planner");
        return;
      }
    }
    run(session);
  };
  const wiring: RouteWiring = {
    toggle() {
      if (routeAside.peek() && resumeLink) resumeLink();
      else void later(route => route.toggle(), deps.requestPanel?.());
    },
    fromPoint(at) {
      // Queue a still-loading link before Add. Closing the card will otherwise restore it after the edit.
      const adds = routeAside.peek();
      if (adds) resumeLink?.();
      void later(route => route.fromPoint(at, adds), deps.requestPanel?.());
    },
    forget: () => session ? session.forget() : clearStoredRoutes(routeOpen.peek() || routeAside.peek()),
    escape: () => session?.escape() ?? false,
    key: event => session?.key(event) ?? false,
    encoded: () => linked()?.encoded ?? session?.encoded() ?? null,
    briefing() {
      const source = linked()?.briefing;
      if (!source) return session?.briefing() ?? {};
      // The link's other parameters, especially map time and model, belong to the current view.
      const { routeControlled, routeAt, routeSpeed, routeSpeedMode, routeLegSpeeds, routeLaunchDwellS, routeScheduleBuildId } = source;
      return { routeControlled, routeAt, routeSpeed, routeSpeedMode, routeLegSpeeds, routeLaunchDwellS, routeScheduleBuildId };
    },
    suspend(push) {
      revision++;
      const link = linked();
      if (!link) return session?.suspend(push);
      // A point can open even before the linked planner loads. Withdraw its reservation and resume the same request.
      pending = null;
      reserve(false);
      const resume = () => {
        if (resumeLink !== resume || ctx.aborted()) return;
        void wiring.restore(link.encoded, link.fit, link.briefing);
        ops.writeUrl('replace');
      };
      resumeLink = resume;
      return resume;
    },
    restore(encoded, ...options) {
      revision++;
      if (encoded !== null || !routeAside.peek()) resumeLink = undefined;
      pending = null;
      if (encoded === null) reserve(false);
      if (session || encoded === null) return session?.restore(encoded, ...options);
      const [fit, briefing, current] = options;
      pending = { encoded, fit, briefing, handoff: !!current };
      if (!current) reserve(true);
      return later(route => {
        pending = null;
        route.restore(encoded, ...options);
        if (reserved && !route.encoded()) reserve(false);
      });
    }
  };
  return wiring;
}
