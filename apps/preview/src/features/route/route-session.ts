import { routeAside, glideOpen } from '../../app/exclusive-panels';
import { decodeRoute, encodeRoute, pointAlong, type Turnpoint } from '@av/client/route/model';
import { ROUTE_CONTROLLED_KEY, ROUTE_KEY, ROUTE_RECENT_KEY, compatibleRoute, routeRecord, storedRoute } from '@av/versions';
import type { Map } from 'maplibre-gl';
import { offlineAfter, offlineRoute, routePackBounds, setOfflineRoute } from '../../app/pack-wiring';
import { clearStoredRoutes } from '../../app/route-wiring';
import { apiBaseUrl } from '../../app/services';
import { readStored, safeStorage, writeStored } from '../../platform/storage';
import { distanceM } from '../map/mercator';
import { createRoutePlanner, type PlannerEdits, type RoutePlanner } from './route-planner';
import { withRecent } from './route-recent';
import type { RouteBriefing, RoutePlannerModule } from './route-types';
import { fitSettled, freeArea, inView } from './route-viewport';
import { RouteWinds } from './route-winds';

/** The opening line and the point card's first leg stay this short however far out the map is. */
const FIRST_LEG_MAX_M = 100_000;
/** A view narrower than this opens the planner zoomed out to about the wider width. */
const MIN_VIEW_M = 15_000, OPEN_VIEW_M = 40_000;
/** A recent route takes the name of a launch this close to its start. */
const RECENT_NAME_M = 3000;

const readRecent = (): string[] => {
  try { const value: unknown = JSON.parse(readStored(ROUTE_RECENT_KEY) ?? '[]'); return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []; } catch { return []; }
};

const sitePoint = (s: { readonly lat: number; readonly lon: number; readonly name?: string | null; readonly altitude?: number | null }): Turnpoint => ({
  lat: s.lat, lon: s.lon,
  ...(s.name ? { name: s.name } : {}),
  ...(s.altitude != null && Number.isFinite(s.altitude) ? { launchAltM: s.altitude } : {})
});

/**
 * The planner's session: opens it from the Route button, **X**, the point card or a `route=` link, keeps the URL
 * and the saved route in step, and removes its layers, caches and strip when it closes.
 */
export const createRouteSession: RoutePlannerModule['createRouteSession'] = (ctx, ops, deps) => {
  let planner: RoutePlanner | null = null, encodedNow: string | null = null, syncQueued = false;
  let suspended: { encoded: string; points: readonly Turnpoint[]; edits: PlannerEdits; briefing: RouteBriefing } | null = null;
  const isSetAside = () => suspended !== null && (routeAside.peek() || glideOpen.peek());
  // The recipient can resume a shared briefing without adopting its speed as a personal preset.
  let closed: { stored: string | null; points: readonly Turnpoint[]; requestedTime: string | null; briefing: RouteBriefing } | null = null;
  // Lines the planner placed itself (the Route button's line, on a launch or not, and Clear's): untouched, they are not stored.
  const placed = new Set<string>();
  // The Recent entry the route on screen wrote when last closed: its edits replace it there.
  let wrote: string | null = null;
  // Stops refitting a route opened from a link: an edit, another route or closing ends it.
  let settling = () => {};
  const scheduleRouteSync = () => {
    if (syncQueued) return;
    syncQueued = true;
    queueMicrotask(() => {
      syncQueued = false;
      // The argument is the screen lock. An edit continues the download the switch started, and keeps the screen on for it.
      if (!ctx.aborted() && offlineRoute() !== null) deps.routeOffline?.(false);
    });
  };

  /**
   * Opens on `given`, or on the default line when it is null and `orDefault`; otherwise stays closed.
   * The default line is placed once the strip exists, so it sits clear of it.
   */
  function open(given: readonly Turnpoint[] | null, { fit, orDefault, briefing = {}, edits, push, autoSuggest }: {
    fit?: boolean; orDefault?: boolean; briefing?: RouteBriefing; edits?: PlannerEdits; push?: boolean; autoSuggest?: boolean
  }): RoutePlanner | null {
    const { map, camera } = ctx.live;
    const host = deps.root.querySelector<HTMLElement>('#route-host');
    if (!map || !host || planner || ctx.aborted() || (!given && !orDefault)) return null;
    suspended = null;
    closed = null;
    const points = given ?? defaultLine(map);
    if (!given) placed.add(encodeRoute(points));
    planner = createRoutePlanner({
      map, root: host, view: ctx.store.view, api: ctx.services.api, request: ctx.services.mapSource?.request,
      snap: deps.snap, launch: deps.launch, hint: deps.hint,
      launchName: at => ctx.live.sites?.launchAt(at)?.name,
      zoneAt: camera ? (lat, lon) => camera.zoneAt(lat, lon) : undefined,
      zoneReady: camera?.zoneReady,
      winds: new RouteWinds(apiBaseUrl, ctx.services.windCache, ctx.services.forecastScheduler.fetch),
      fresh: () => { const line = defaultLine(map), shown = atLaunch(map, line, deps.launch) ?? line; placed.add(encodeRoute(shown)); return shown; },
      changed: (edited = true) => { settling(); remember(planner?.points() ?? points, edited); ops.writeUrl('replace'); },
      setXc(patch, source) {
        ctx.store.writer.intent(patch);
        if (source === 'undo') return;
        const { preferences } = ctx.startup;
        preferences.setFields({ ...preferences.fields(), ...patch });
        ops.writeUrl('replace');
      },
      selectFrame: deps.selectFrame, openPoint: deps.openPoint, openGlide: deps.openGlide, closePoint: deps.closePoint, jumped: deps.jumped,
      shareUrl: deps.shareUrl, share: deps.share,
      recent: () => readRecent().flatMap(item => {
        const [encoded = '', ms, warned] = item.split(' '), route = decodeRoute(encoded);
        if (!route || encoded === encodedNow) return [];
        const savedMs = Number(ms);
        return [{ points: route, routeControlled: warned === '1', name: deps.launch(route[0]!, RECENT_NAME_M)?.name ?? null, savedMs: Number.isFinite(savedMs) && ms ? savedMs : null }];
      }),
      setOffline: on => {
        const shown = planner?.points() ?? points;
        if (on && !routePackBounds(shown)) return;
        if (setOfflineRoute(on ? encodeRoute(shown) : null, deps.hint)) deps.routeOffline?.(on);
      },
      retryOffline: deps.retryPacks,
      closed: () => { close(true); ops.writeUrl('replace'); deps.root.querySelector<HTMLElement>('#route-button')?.focus(); }
    }, points, { fresh: !given, briefing, edits, autoSuggest: autoSuggest ?? !given });
    remember(points);
    ctx.live.channels.push(planner);
    planner.update(ctx.intent());
    deps.opened(true);
    // Push before seeding or fitBounds, whose changed/moveend callbacks replace the current history entry.
    if (push) ops.writeUrl('push');
    if (!given) {
      // Zoomed in on a hill, there's no room for a cross-country line: the map steps out, and the line is placed
      // where it lands once the ease ends, so it grows in place with the map.
      const left = map.unproject([0, 0]), right = map.unproject([map.getContainer().clientWidth, 0]);
      const widthM = distanceM({ lat: left.lat, lon: left.lng }, { lat: right.lat, lon: right.lng });
      const scale = widthM > 0 && widthM < MIN_VIEW_M ? OPEN_VIEW_M / widthM : 1;
      if (scale > 1) map.easeTo({ zoom: map.getZoom() - Math.log2(scale), bearing: 0, pitch: 0, duration: 450 });
      const line = defaultLine(map, scale), launched = atLaunch(map, line, deps.launch, scale);
      for (const shown of [line, launched]) if (shown) placed.add(encodeRoute(shown));
      remember(line);
      // On a launch where one is in view: one Undo puts the plain line back.
      planner.seed(line, launched);
    }
    if (given && fit) settling = fitSettled(map, points, host, !!push);
    return planner;
  }

  /**
   * The route on screen is the one the URL carries and the Route button reopens, unless the planner placed it and it is
   * untouched. A stored route it replaces other than by an edit joins ⋯; the route kept offline follows `offlineAfter`.
   */
  function remember(points: readonly Turnpoint[], edited = false): void {
    const before = encodedNow, stored = storedRoute(readStored(ROUTE_KEY), safeStorage()), kept = offlineRoute();
    encodedNow = encodeRoute(points);
    if (!saveRoute()) return;
    if (stored && stored.line !== encodedNow && !(edited && before === stored.line)) {
      addRecent(stored.line, stored.controlled);
      wrote = null;
    }
    const next = offlineAfter(kept, before, encodedNow, edited, routePackBounds(points) !== null);
    if (next !== kept && setOfflineRoute(next, deps.hint)) {
      // The pack goes with a route past one pack, and follows one edited within it.
      if (next === null) deps.routeOffline?.(false); else scheduleRouteSync();
    }
  }

  function saveRoute(): boolean {
    if (!encodedNow || placed.has(encodedNow)) return false;
    const record = routeRecord(encodedNow, !!planner?.routeControlled);
    if (!writeStored(ROUTE_KEY, compatibleRoute(record, safeStorage()))) {
      deps.hint("Couldn't save route");
      return false;
    }
    writeStored(ROUTE_CONTROLLED_KEY, null);
    return true;
  }

  function addRecent(encoded: string, controlled: boolean, replaces: string | null = null): void {
    writeStored(ROUTE_RECENT_KEY, JSON.stringify(withRecent(readRecent(), encoded, Date.now(), controlled, replaces)));
  }

  /** `record`: the route on screen joins the recent ones in ⋯; one set aside stays stored until a route replaces it. */
  function close(unpin = false, record = unpin): void {
    settling();
    if (!planner) return;
    const own = encodedNow !== null && !placed.has(encodedNow) ? encodedNow : null;
    if (unpin && own) closed = { stored: readStored(ROUTE_KEY), points: planner.points(), requestedTime: ctx.intent().requestedTime, briefing: planner.briefing() };
    if (record && own) { addRecent(own, planner.routeControlled, wrote); wrote = own; }
    ctx.live.channels.splice(ctx.live.channels.indexOf(planner), 1);
    planner.destroy();
    planner = null; encodedNow = null;
    if (unpin && ctx.state.routeRun) {
      ctx.state.routeRun = false;
      if (ctx.intent().requestedRun !== null) ctx.store.writer.intent({ requestedRun: null });
    }
    deps.opened(false);
  }

  return {
    toggle() {
      if (planner) { close(true); ops.writeUrl('replace'); return; }
      // A route set aside behind the card comes back, in sight.
      if (suspended && routeAside.peek()) {
        const { points, briefing, edits } = suspended;
        open(points, { fit: true, briefing, edits, push: true });
        return;
      }
      // The last route comes back only where the map already shows it: the button never moves the map.
      const map = ctx.live.map, kept = readStored(ROUTE_KEY);
      const resume = !kept || kept === closed?.stored ? closed : null;
      const stored = storedRoute(kept, safeStorage());
      const last = resume?.points ?? (stored ? decodeRoute(stored.line) : null);
      const shown = map && last && inView(map, last) ? last : null;
      const briefing = shown && resume
        ? resume.requestedTime === ctx.intent().requestedTime ? resume.briefing : { ...resume.briefing, routeAt: null }
        : shown && stored?.controlled ? { routeControlled: true } : undefined;
      open(shown, { orDefault: true, push: true, briefing });
    },
    fromPoint(at, adds = false) {
      const map = ctx.live.map;
      if (!map) return;
      const point = sitePoint(at);
      // The card said Add: the route takes the point wherever it is.
      if (planner && (adds || inView(map, planner.points()))) { planner.add(point); return; }
      if (!planner && suspended && (adds || inView(map, suspended.points))) {
        const draft = suspended;
        const restored = open(draft.points, { briefing: draft.briefing, edits: draft.edits, push: false });
        restored?.add(point);
        return;
      }
      // A route off screen (the map moved to another place) gives way to a new one here.
      if (planner) close();
      const start = map.project([point.lon, point.lat]), end = map.unproject([start.x + map.getContainer().clientWidth * 0.2, start.y]).wrap();
      // The profile can cover the goal: the map then makes room, at most at this zoom.
      open([point, shortened(point, { lat: end.lat, lon: end.lng })], { fit: true, push: true, autoSuggest: true });
    },
    forget() {
      // Glide suspends the route without setting it aside: its Back brings the route back.
      const keep = !!planner || isSetAside();
      if (!keep) { closed = suspended = null; wrote = null; }
      return clearStoredRoutes(keep);
    },
    escape: () => planner?.escape() ?? false,
    key: event => planner?.key(event) ?? false,
    encoded: () => encodedNow,
    briefing: () => planner?.briefing() ?? {},
    suspend(push = true) {
      if (!planner || !encodedNow) return;
      const draft = { encoded: encodedNow, points: planner.points(), edits: planner.edits(), briefing: planner.briefing() };
      suspended = draft;
      close();
      if (push) ops.writeUrl('push');
      return (fit = true) => {
        // Back or another route may already have taken over.
        if (suspended !== draft || ctx.aborted()) return;
        open(draft.points, { fit, briefing: draft.briefing, edits: draft.edits, push: false });
        ops.writeUrl('replace');
      };
    },
    restore(encoded, fit, briefing = {}, pushIfCurrent) {
      if (pushIfCurrent && !pushIfCurrent()) return;
      const push = !!pushIfCurrent;
      if (encoded === encodedNow && planner) {
        planner.restoreBriefing(briefing);
        saveRoute();
        return;
      }
      // Back records the route; the page's teardown does not.
      if (encoded === null) {
        if (!isSetAside()) suspended = null;
        close(false, !ctx.aborted());
        return;
      }
      if (encoded === suspended?.encoded) {
        const mergedBriefing: RouteBriefing = {
          ...suspended.briefing,
          routeControlled: briefing.routeControlled,
          ...(briefing.routeSpeed != null && { routeSpeedMode: 'air', routeLegSpeeds: null, routeLaunchDwellS: null, routeScheduleBuildId: null }),
          ...briefing
        };
        open(suspended.points, { fit, briefing: mergedBriefing, edits: suspended.edits, push });
        return;
      }
      const points = decodeRoute(encoded);
      if (!planner) { open(points, { fit, briefing, push }); return; }
      if (points) {
        settling();
        planner.restoreBriefing(briefing, points);
        remember(points);
      }
    }
  };
};

/** The opening route: across the map left free by the top bar and the strip, a fifth of its width each side of its centre. */
function defaultLine(map: Map, scale = 1): Turnpoint[] {
  const free = freeArea(map), at = viewPoint(map, scale), y = (free.top + free.bottom) / 2, w = free.right - free.left;
  const a = at(free.left + w * 0.3, y);
  return [a, shortened(a, at(free.left + w * 0.7, y))];
}

/** The map point at container pixel (`x`, `y`) once the map has zoomed out about its centre by `scale`. */
function viewPoint(map: Map, scale: number): (x: number, y: number) => Turnpoint {
  const box = map.getContainer().getBoundingClientRect(), cx = box.width / 2, cy = box.height / 2;
  return (x, y) => { const p = map.unproject([cx + (x - cx) * scale, cy + (y - cy) * scale]).wrap(); return { lat: p.lat, lon: p.lng }; };
}

/**
 * `line` moved to start on the known launch nearest the middle of the free map, with its first leg kept and
 * turned to point back across the view; null when no launch is that close.
 */
function atLaunch(map: Map, line: readonly Turnpoint[], launch: (at: Turnpoint, radiusM: number) => (Turnpoint & { readonly altitude?: number }) | null, scale = 1): Turnpoint[] | null {
  const free = freeArea(map), at = viewPoint(map, scale);
  const mx = (free.left + free.right) / 2, my = (free.top + free.bottom) / 2, reach = Math.min(free.right - free.left, free.bottom - free.top) * 0.4;
  const middle = at(mx, my), radiusM = distanceM(middle, at(mx + reach, my));
  const site = radiusM > 0 ? launch(middle, radiusM) : null;
  if (!site) return null;
  const [a, b] = [line[0]!, line[1]!], toward = site.lon > middle.lon ? -1 : 1, dLon = Math.abs(b.lon - a.lon) * toward;
  return [sitePoint(site), shortened(site, { lat: site.lat + (b.lat - a.lat), lon: site.lon + dLon })];
}

/** `to`, or the point toward it at most `FIRST_LEG_MAX_M` from `from`, so a zoomed-out map opens a short leg. */
function shortened(from: Turnpoint, to: Turnpoint): Turnpoint {
  const length = distanceM(from, to);
  if (length <= FIRST_LEG_MAX_M) return to;
  const { lat, lon } = pointAlong([from, to], [0, length], FIRST_LEG_MAX_M);
  return { lat, lon };
}
