import { computed, effect, untracked } from '@preact/signals';
import { samePoint, type GeoPoint } from '@av/client';
import { WindDataSource } from '@av/client/wind';
import type { Map } from 'maplibre-gl';
import { installGlide } from '../features/glide/glide';
import { clearanceM } from '../features/glide/glide-model';
import type { GlideFlight, Launch, Mode, Settings } from '../features/glide/glide-view';
import { closeCredits } from '../features/map/map-controller';
import { lonNear, METRES_PER_DEGREE } from '../features/map/mercator';
import { groundTile, releaseGround } from '../features/route/route-ground';
import { encodeRoute, MAX_TURNPOINTS, simplify } from '../features/route/route-model';
import type { PreviewContext } from './context';
import { glideOpen } from './exclusive-panels';
import { routeOpen } from './route-wiring';
import { apiBaseUrl } from './services';
import { snowglobe3D } from './snowglobe-state';

/** Keep a bend only where the straight leg breaks terrain clearance, within the planner's turnpoint budget. */
export function glideRoute(
  { path }: GlideFlight,
  height?: (point: GeoPoint) => number,
  minArrival = 0
) {
  if (path.length < 2) return path.map(({ xy }) => ({ lon: lonNear(xy[0]!, 0), lat: xy[1]! }));
  const scale = Math.cos(path[0]!.xy[1]! * Math.PI / 180), startAlt = path[0]!.altitude;
  const clear = (first: number, last: number): boolean => {
    if (!height) return true;
    const a = path[first]!, b = path[last]!, [ax, ay] = a.xy, [bx, by] = b.xy;
    const steps = Math.max(2, Math.ceil(Math.hypot((bx! - ax!) * scale, by! - ay!) * METRES_PER_DEGREE / 40));
    for (let k = 1; k < steps; k++) {
      const t = k / steps, alt = a.altitude + (b.altitude - a.altitude) * t;
      const ground = height({ lon: lonNear(ax! + (bx! - ax!) * t, 0), lat: ay! + (by! - ay!) * t });
      if (!Number.isFinite(ground) || alt - ground <= clearanceM(minArrival, startAlt - alt)) return false;
    }
    return true;
  };
  const keep = new Uint8Array(path.length), pts = path.map(({ xy }) => [xy[0]! * scale, xy[1]!] as const);
  keep[0] = keep[path.length - 1] = 1;
  const stack: [number, number][] = [[0, path.length - 1]];
  while (stack.length) {
    const [first, last] = stack.pop()!;
    if (last - first <= 1 || clear(first, last)) continue;
    const [ax, ay] = pts[first]!, [bx, by] = pts[last]!;
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy;
    let worst = -1, worstAt = first + 1;
    for (let i = first + 1; i < last; i++) {
      const [px, py] = pts[i]!;
      const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len2));
      const d = Math.hypot(px - ax - t * dx, py - ay - t * dy);
      if (d > worst) { worst = d; worstAt = i; }
    }
    if (worst < 15 / METRES_PER_DEGREE) continue;
    keep[worstAt] = 1;
    stack.push([first, worstAt], [worstAt, last]);
  }
  let route: (readonly [number, number])[] = pts.filter((_, i) => keep[i]);
  let tolerance = 60 / METRES_PER_DEGREE;
  while (route.length > MAX_TURNPOINTS) route = simplify(route, tolerance *= 2);
  return route.map(([x, lat]) => ({ lon: lonNear(x / scale, 0), lat }));
}

/** The only bridge from Glide to the map's forecast, point card, planner and shared data sources. */
export function createGlideWiring(
  ctx: PreviewContext,
  root: HTMLElement,
  map: Map,
  initial: Launch,
  syncChannels: () => void,
  writeUrl?: (mode: 'push' | 'replace') => void,
  onShare?: () => void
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
    changed() { writeUrl?.('replace'); },
    on3D: snowglobe3D,
    share: onShare,
    plan: live.route ? (flight, routeSpeed, current, height, minArrival) =>
      live.route?.restore(encodeRoute(glideRoute(flight, height, minArrival)), true, { routeSpeed, routeSpeedMode: 'air' }, current) : undefined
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
    open(from: Launch, to?: GeoPoint, openOptions?: { readonly push?: boolean; readonly mode?: Mode; readonly settings?: Settings }) {
      // Suppress URL rewrites during teardown and Glide's initial camera move so the prior view (e.g. PointCard) stays on the history stack underneath Glide.
      const suppressed = ctx.history && !ctx.history.restoring() ? ctx.history.beginRestore() : null;
      try {
        // Closing a point can bring back the route it covered.
        if (live.point?.isOpen()) live.point.close();
        const back = live.route?.suspend(false);
        const sample = import.meta.env.DEV && !back && location.pathname === '/glide' && samePoint(from, { lat: 45.8142, lon: 6.247 });
        glide.open(from, to ?? (sample ? { lat: 45.782, lon: 6.22 } : undefined), back, openOptions);
      } finally {
        if (suppressed !== null) ctx.history.endRestore(suppressed);
      }
      writeUrl?.(openOptions?.push === false ? 'replace' : 'push');
    }
  };
}
