import { computed, effect, untracked } from '@preact/signals';
import { samePoint, type GeoPoint } from '@av/client';
import { WindDataSource } from '@av/client/wind';
import type { Map } from 'maplibre-gl';
import { installGlide } from '../features/glide/glide';
import type { GlideFlight, Launch } from '../features/glide/glide-view';
import { closeCredits } from '../features/map/map-controller';
import { lonNear, METRES_PER_DEGREE } from '../features/map/mercator';
import { groundTile, releaseGround } from '../features/route/route-ground';
import { encodeRoute, MAX_TURNPOINTS, simplify } from '../features/route/route-model';
import type { PreviewContext } from './context';
import { glideOpen } from './exclusive-panels';
import { routeOpen } from './route-wiring';
import { apiBaseUrl } from './services';

/** Keep major bends and leave room to grab adjacent turnpoints on the planner map. */
export function glideRoute({ path }: GlideFlight) {
  const scale = Math.cos(path[0]!.xy[1]! * Math.PI / 180);
  const points = path.map(({ xy }) => [xy[0]! * scale, xy[1]!] as const);
  let tolerance = 60 / METRES_PER_DEGREE;
  let route = simplify(points, tolerance);
  while (route.length > MAX_TURNPOINTS) route = simplify(points, tolerance *= 2);
  return route.map(([x, lat]) => ({ lon: lonNear(x / scale, 0), lat }));
}

/** The only bridge from Glide to the map's forecast, point card, planner and shared data sources. */
export function createGlideWiring(
  ctx: PreviewContext,
  root: HTMLElement,
  map: Map,
  initial: Launch,
  syncChannels: () => void,
  writeUrl?: (mode: 'push' | 'replace') => void
) {
  const { live, services, store: { view }, lifecycle: { signal } } = ctx;
  const glide = installGlide({
    root, map, signal, groundTile,
    enabled: computed(() => view.forecast.value.mapReady && !view.forecast.value.mapFailed),
    peeking: computed(() => view.intent.value.peeking),
    units: computed(() => view.intent.value.units),
    build: computed(() => view.forecast.value.expired ? null : view.forecast.value.build),
    frame: computed(() => view.forecast.value.selectedFrame),
    resolving: computed(() => !!view.forecast.value.resolving),
    source: priority => new WindDataSource(apiBaseUrl, {
      cache: services.windCache, request: services.forecastScheduler.request, budget: services.preparationBudget, priority
    }),
    series(build, at) {
      const held = services.pointSeries.held(build, at);
      if (held) return { loader: held, release() {} };
      const loader = services.api.pointSeries(build, at);
      return { loader, release: () => loader.dispose() };
    },
    forecast(at) { void live.point?.open(at); },
    close() {
      writeUrl?.('replace');
      root.querySelector<HTMLElement>('#map .maplibregl-canvas')?.focus({ preventScroll: true });
    },
    plan: live.route ? (flight, routeSpeed, current) => live.route?.restore(encodeRoute(glideRoute(flight)), true, { routeSpeed, routeSpeedMode: 'air' }, current) : undefined
  }, initial);

  let visible = false;
  const stop = effect(() => {
    glideOpen.value = glide.isOpen.value;
    if (routeOpen.value) glide.dismissLeg();
    if (visible === glide.active.value) return;
    visible = glide.active.value;
    untracked(() => {
      if (visible) closeCredits(map);
      else releaseGround();
      syncChannels();
    });
  });
  signal.addEventListener('abort', () => { stop(); glideOpen.value = false; if (visible) releaseGround(); }, { once: true });
  return {
    ...glide,
    open(from: Launch, to?: GeoPoint) {
      // Suppress URL rewrites during teardown and Glide's initial camera move so the prior view (e.g. PointCard) stays on the history stack underneath Glide.
      const suppressed = ctx.history && !ctx.history.restoring() ? ctx.history.beginRestore() : null;
      try {
        // Closing a point can bring back the route it covered.
        if (live.point?.isOpen()) live.point.close();
        const back = live.route?.suspend(false);
        const sample = import.meta.env.DEV && !back && location.pathname === '/glide' && samePoint(from, { lat: 45.8142, lon: 6.247 });
        glide.open(from, to ?? (sample ? { lat: 45.782, lon: 6.22 } : undefined), back);
      } finally {
        if (suppressed !== null) ctx.history.endRestore(suppressed);
      }
      writeUrl?.('push');
    }
  };
}
