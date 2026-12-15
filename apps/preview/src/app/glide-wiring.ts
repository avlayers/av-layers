import { computed, effect, untracked } from '@preact/signals';
import { samePoint, type GeoPoint } from '@av/client';
import { WindDataSource } from '@av/client/wind';
import type { Map } from 'maplibre-gl';
import { installGlide } from '../features/glide/glide';
import type { Launch, trace } from '../features/glide/glide-view';
import { closeCredits } from '../features/map/map-controller';
import { lonNear, METRES_PER_DEGREE } from '../features/map/mercator';
import { groundTile, releaseGround } from '../features/route/route-ground';
import { encodeRoute, MAX_TURNPOINTS, simplify } from '../features/route/route-model';
import type { PreviewContext } from './context';
import { packsOpen } from './pack-wiring';
import { routeOpen } from './route-wiring';
import { apiBaseUrl } from './services';

/** Keep major bends and leave room to grab adjacent turnpoints on the planner map. */
export function glideRoute({ path }: NonNullable<ReturnType<typeof trace>>) {
  const scale = Math.cos(path[0]!.xy[1]! * Math.PI / 180);
  const points = path.map(({ xy }) => [xy[0]! * scale, xy[1]!] as const);
  let tolerance = 60 / METRES_PER_DEGREE;
  let route = simplify(points, tolerance);
  while (route.length > MAX_TURNPOINTS) route = simplify(points, tolerance *= 2);
  return route.map(([x, lat]) => ({ lon: lonNear(x / scale, 0), lat }));
}

/** The only bridge from Glide to the map's forecast, point card, planner and shared data sources. */
export function createGlideWiring(ctx: PreviewContext, root: HTMLElement, map: Map, initial: Launch, syncChannels: () => void) {
  const { live, services, store: { view }, lifecycle: { signal } } = ctx;
  const glide = installGlide({
    root, map, signal, groundTile,
    enabled: computed(() => view.forecast.value.mapReady && !view.forecast.value.mapFailed &&
      !routeOpen.value && !packsOpen.value && !view.point.value.open),
    peeking: computed(() => view.intent.value.peeking),
    units: computed(() => view.intent.value.units),
    build: computed(() => view.forecast.value.expired ? null : view.forecast.value.build),
    frame: computed(() => view.forecast.value.selectedFrame),
    resolving: computed(() => !!view.forecast.value.resolving),
    source: priority => new WindDataSource(apiBaseUrl, {
      cache: services.windCache, request: services.forecastScheduler.request, budget: services.preparationBudget, priority
    }),
    forecast(at) { void live.point?.open(at); },
    close(at) {
      void live.point?.open(at, 'card', () => {
        requestAnimationFrame(() => root.querySelector<HTMLElement>('[data-point-action="glide"]')?.focus({ preventScroll: true }));
      });
    },
    plan: live.route ? (flight, routeSpeed, current) => live.route?.restore(encodeRoute(glideRoute(flight)), true, { routeSpeed }, current) : undefined
  }, initial);

  let visible = false;
  const stop = effect(() => {
    if (routeOpen.value) glide.dismissLeg();
    if (visible === glide.active.value) return;
    visible = glide.active.value;
    untracked(() => {
      if (visible) closeCredits(map);
      else releaseGround();
      syncChannels();
    });
  });
  signal.addEventListener('abort', () => { stop(); if (visible) releaseGround(); }, { once: true });
  return {
    ...glide,
    open(from: Launch, to?: GeoPoint) {
      // Closing a point can bring back the route it covered.
      if (live.point?.isOpen()) live.point.close();
      const back = live.route?.suspend();
      const sample = import.meta.env.DEV && !back && location.pathname === '/glide' && samePoint(from, { lat: 45.8142, lon: 6.247 });
      glide.open(from, to ?? (sample ? { lat: 45.782, lon: 6.22 } : undefined), back);
    }
  };
}
