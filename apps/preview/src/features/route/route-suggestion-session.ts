import { batch, computed, effect, signal, type ReadonlySignal } from '@preact/signals';
import type { DisplayUnits } from '@av/client';
import { cumulativeM, exactLaunchAltitude, MAX_ROUTE_M, type Turnpoint } from '@av/client/route/model';
import type { unpackSuggestedRoute } from '@av/client/route/suggestion';
import type { XcPolarId } from '@av/contracts/layers';
import type { RouteEstimateResponse, SuggestedXcRoute, XcRouteMode, XcWindowMode } from '@av/contracts/xc-route';
import { apiBaseUrl, offlineFixture } from '../../app/services';
import { online } from '../../platform/network';
import { traceRoute as mark } from '../../platform/trace';
import type { RouteHost, RouteInputs } from './route-types';
import { fitRoute, inView } from './route-viewport';

export interface SuggestionPick {
  readonly mode: XcRouteMode | null;
  readonly source: string;
  readonly applied: string | null;
}

interface SuggestionInputs extends RouteInputs {
  readonly host: Pick<RouteHost, 'map' | 'fresh' | 'launch' | 'request' | 'hint' | 'changed'>;
  readonly autoSuggest: boolean;
  readonly origin: ReadonlySignal<string>;
  readonly frame: ReadonlySignal<string | null>;
  readonly xcPolar: ReadonlySignal<XcPolarId>;
  readonly xcStart: ReadonlySignal<XcWindowMode>;
  readonly unitSystem: ReadonlySignal<DisplayUnits>;
  zoneFor(point: Turnpoint): { readonly timeZone: string; readonly fallback: boolean };
  apply(task: ReturnType<typeof unpackSuggestedRoute>, frame: string, controlled: boolean): void;
}

export const originCoordKey = (pt?: Turnpoint) => pt ? `${pt.lat},${pt.lon}|${pt.launchAltM ?? ''}` : '';

/** One search session per planner. Only an explicit Suggest may change the route when it resolves. */
export function createSuggestionSession({
  host, ready, points, build, runFrames, departureMs, msOf, autoSuggest, origin, frame,
  xcPolar, xcStart, unitSystem, zoneFor, apply
}: SuggestionInputs) {
  let disposed = false;
  const controlled = signal<RouteEstimateResponse['controlled']>(undefined);
  const settled = signal<{ key: string; result: RouteEstimateResponse } | null>(null);
  const suggesting = signal(false), pick = signal<SuggestionPick | null>(null);
  const suggestEnabled = signal(autoSuggest), suggestTrigger = signal(0);
  const reseedOrigin = signal<Turnpoint | null>(null);
  let pendingAutoApply = false;
  const cancelReseed = () => { pendingAutoApply = false; reseedOrigin.value = null; };
  const dropReseed = () => batch(() => { cancelReseed(); settled.value = null; suggesting.value = false; });
  const estimateCache = new Map<string, RouteEstimateResponse>();
  function remember(key: string, result: RouteEstimateResponse) {
    estimateCache.delete(key);
    estimateCache.set(key, result);
    if (estimateCache.size > 12) estimateCache.delete(estimateCache.keys().next().value!);
  }
  const suggestions = signal<typeof import('./route-suggestions').routeSuggestions | null>(null);
  async function loadSuggestions() {
    const { routeSuggestions } = await import('./route-suggestions');
    if (!disposed) suggestions.value = routeSuggestions;
  }
  const canSuggest = () => { const b = build.value; return online.value && !!b && !b.fromDevice && !offlineFixture; };
  const suggestOrigin = computed(() => {
    const reseed = reseedOrigin.value;
    return ready.value && suggestEnabled.value && canSuggest() ? (reseed ? originCoordKey(reseed) : origin.value) : '';
  });
  const query = computed(() => {
    const pinned = build.value, xc = suggestions.value;
    if (!suggestOrigin.value || !pinned || !xc) return null;
    const reseed = reseedOrigin.value, tp = reseed ?? points.peek()[0];
    if (!tp) return null;
    const ms = reseed ? (msOf(frame.value) ?? departureMs.value) : (departureMs.value ?? msOf(frame.value));
    const ground = tp.launchAltM ?? exactLaunchAltitude(tp, host.launch);
    return xc.buildSuggestQuery(pinned, ground === tp.launchAltM ? tp : { ...tp, launchAltM: ground }, ms, xcStart.value, zoneFor(tp), runFrames.value, xcPolar.value, controlled.value);
  });
  const queryKey = computed(() => query.value?.key ?? null);
  // Picking one alternative changes the departure. The others still belong to the original search.
  const estimate = computed(() => {
    const key = queryKey.value, saved = settled.value, chosen = pick.value;
    return saved && key && (saved.key === key || (chosen?.applied === key && chosen.source === saved.key)) ? saved.result : null;
  });
  function applySuggested(route: SuggestedXcRoute): void {
    const startOrigin = reseedOrigin.peek() ?? points.peek()[0], xc = suggestions.peek();
    const saved = settled.peek();
    const pinned = build.peek();
    if (!startOrigin || !xc || !saved || !pinned) return;
    if (Date.parse(pinned.manifest.expiresAt) <= Date.now()) { dropReseed(); return; }
    const task = xc.unpackSuggestedRoute(route, startOrigin);
    const nextPts = task.points;
    if ((cumulativeM(nextPts).at(-1) ?? 0) > MAX_ROUTE_M) {
      if (reseedOrigin.peek()) dropReseed();
      host.hint(`Routes stop at ${MAX_ROUTE_M / 1000} km`);
      return;
    }
    batch(() => {
      apply(task, route.startFrame, !!saved.result.controlled);
      reseedOrigin.value = null;
      pick.value = { mode: route.mode, source: saved.key, applied: queryKey.peek() };
    });
    fitRoute(host.map, nextPts);
    host.changed(true);
  }

  let requested = 0;
  const SUGGEST_FAIL = "Couldn't suggest a route";
  const stopSuggest = effect(() => {
    const xc = suggestions.value, trigger = suggestTrigger.value;
    if (!xc && suggestOrigin.value) {
      suggesting.value = true;
      void loadSuggestions().catch(() => {
        if (disposed) return;
        batch(() => { cancelReseed(); suggesting.value = false; });
        if (suggestTrigger.peek() !== requested) { requested = suggestTrigger.peek(); host.hint(SUGGEST_FAIL); }
      });
      return;
    }
    const explicit = trigger !== requested;
    requested = trigger;
    if (!explicit) cancelReseed();
    // Same-day edits can rebuild the parameters while the request stays current.
    const reqKey = queryKey.value, q = query.peek();
    if (!q || !xc) {
      cancelReseed();
      settled.value = pick.value = null;
      suggesting.value = false;
      if (explicit) host.hint(!online.peek() || build.peek()?.fromDevice ? `Offline: c${SUGGEST_FAIL.slice(1)}` : SUGGEST_FAIL);
      return;
    }
    if (!reqKey) { suggesting.value = false; return; }
    if (!explicit) {
      if (estimate.peek()) { suggesting.value = false; return; }
      const cached = estimateCache.get(reqKey);
      if (cached) {
        remember(reqKey, cached);
        if (pick.peek()?.source !== reqKey && pick.peek()?.applied !== reqKey) pick.value = null;
        settled.value = { key: reqKey, result: cached }; suggesting.value = false;
        return;
      }
    } else {
      settled.value = pick.value = null;
    }
    const ctrl = new AbortController();
    suggesting.value = true;
    mark('suggest');
    void xc.fetchRouteEstimate({ baseUrl: apiBaseUrl, request: host.request }, q.pinned, {
      ...q.params, priority: 'foreground', signal: ctrl.signal
    }).then(result => {
      if (ctrl.signal.aborted) return;
      const reseeding = reseedOrigin.peek() !== null;
      if (!pendingAutoApply && reseeding) { cancelReseed(); suggesting.value = false; mark('options'); return; }
      remember(reqKey, result);
      const best = result.routes[0];
      batch(() => {
        suggesting.value = false;
        pick.value = null;
        if (!best && reseeding) { cancelReseed(); settled.value = null; }
        else settled.value = { key: reqKey, result };
      });
      mark('options');
      if (best && pendingAutoApply) {
        pendingAutoApply = false;
        if (!result.controlled) applySuggested(best);
      } else if (!best) {
        pendingAutoApply = false;
        if (explicit) host.hint(xc.formatUnflyable(result.summary, unitSystem.peek(), q.timeZone).text);
      }
    }, () => {
      if (ctrl.signal.aborted) return;
      dropReseed();
      mark('failed');
      if (explicit || q.params.controlled) host.hint(SUGGEST_FAIL);
    });
    // Cancel even when the next selection returns to a settled result.
    return () => ctrl.abort();
  });

  // A restored route still offers Wing before its first estimate.
  if (!suggesting.peek()) void loadSuggestions().catch(() => {});
  const onMoveEnd = () => { if (reseedOrigin.peek() && inView(host.map, points.peek())) cancelReseed(); };
  host.map.on('moveend', onMoveEnd);

  return {
    controlled, suggestions, estimate, suggesting,
    mode: computed(() => pick.value?.applied === queryKey.value ? pick.value?.mode : null),
    cancelReseed,
    enable() { suggestEnabled.value = true; },
    selection: () => pick.peek(),
    restore(value: SuggestionPick | null) { pick.value = value; },
    reset() { controlled.value = undefined; pick.value = null; },
    clearMode() {
      const last = pick.peek();
      if (last?.mode) pick.value = { ...last, mode: null };
    },
    toggleControlled() {
      cancelReseed();
      batch(() => {
        controlled.value = controlled.peek() ? undefined : 'include';
        suggestEnabled.value = true;
        pick.value = null;
      });
    },
    pickSuggested(modeId: XcRouteMode) {
      pendingAutoApply = false;
      const found = estimate.peek()?.routes.find(r => r.mode === modeId);
      if (found) applySuggested(found);
      else cancelReseed();
    },
    suggestNow() {
      pendingAutoApply = true;
      batch(() => {
        reseedOrigin.value = !inView(host.map, points.peek()) && canSuggest() ? (host.fresh()[0] ?? null) : null;
        suggestEnabled.value = true;
        suggestTrigger.value++;
      });
    },
    dispose() {
      disposed = true;
      stopSuggest();
      host.map.off('moveend', onMoveEnd);
    }
  };
}
