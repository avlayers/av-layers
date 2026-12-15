import { batch, computed, effect, signal, untracked } from '@preact/signals';
import { render } from 'preact';
import type { Map, MapMouseEvent } from 'maplibre-gl';
import { samePoint, type GeoPoint } from '@av/client';
import type { PreviewContext } from '../../app/context';
import { launchHours, markHours } from './glide-hours';
import { routeOpen } from '../../app/route-wiring';
import { packsOpen } from '../../app/pack-wiring';
import { closeCredits } from '../map/map-controller';
import { distanceM, lonNear } from '../map/mercator';
import { decodeRoute, encodeRoute } from '../route/route-model';
import type { RouteBriefing } from '../route/route-types';
import { releaseGround } from '../route/route-ground';
import { glideMap } from './glide-map';
import { solveGlide } from './glide-model';
import { GlidePanel } from './glide-panel';
import type { ReachJob } from './glide-reach.worker';
import { loadTerrain } from './glide-terrain';
import { examples, footprint, glideRoute, inspectGlide, windAt, type Launch, type Mode, type Settings, type Wind } from './glide-view';
import type { WindField } from './glide-wind';
import './glide.css';

/** The dev-only /glide view borrows the map, forecast clock and launch picker. */
export function installGlide(ctx: PreviewContext, root: HTMLElement, map: Map) {
  const { view } = ctx.store;
  const host = document.createElement('div');
  root.append(host);
  const overlay = glideMap(map, moveLaunch, moveArrival, reveal);
  let returnRoute: { encoded: string; briefing: RouteBriefing } | null = null;
  const open = signal(false), pinned = signal(false);
  const launch = signal<Launch>(examples[0]!), target = signal<GeoPoint | null>(null);
  const mode = signal<Mode>('Forecast');
  const settings = signal<Settings>({ ratio: 8, speedKmh: 36, extraM: 10, extraSinkMs: 0 });
  const minArrival = signal(0);
  const surface = signal<Awaited<ReturnType<typeof loadTerrain>> | null | undefined>(undefined);
  const field = signal<WindField | null | undefined>(undefined);
  const dragging = signal<GeoPoint | null>(null);
  const wind = computed(() => {
    const current = field.value;
    return current && windAt(current, launch.value, dragging.value ?? launch.value, settings.value.extraM);
  });
  const terrain = computed(() => {
    const loaded = surface.value, at = dragging.value;
    return !loaded ? loaded : at ? loaded.preview(at) : loaded.grid;
  });
  const ready = computed(() => view.forecast.value.mapReady && !view.forecast.value.mapFailed);
  const active = computed(() => open.value && ready.value && !routeOpen.value && !packsOpen.value && !view.point.value.open);
  const peeking = computed(() => view.intent.value.peeking);
  const units = computed(() => view.intent.value.units);
  const build = computed(() => view.forecast.value.expired ? null : view.forecast.value.build);
  const scrub = signal<string | null>(null);
  const frame = computed(() => scrub.value ?? view.forecast.value.selectedFrame);
  const needsWind = computed(() => mode.value !== 'Still air');

  const stopTerrain = effect(() => {
    const at = active.value ? launch.value : null;
    root.toggleAttribute('data-glide', !!at);
    surface.value = undefined;
    overlay.launch(at);
    if (!at) { releaseGround(); return; }
    closeCredits(map);
    const controller = new AbortController();
    void loadTerrain(at, controller.signal).then(grid => {
      if (!controller.signal.aborted) surface.value = grid;
    }, () => { if (!controller.signal.aborted) surface.value = null; });
    return () => controller.abort();
  });
  const hours = computed(() => {
    const run = active.value && build.value;
    return run && run.manifest.mapData ? launchHours(ctx.services, run, launch.value) : null;
  });
  const fetching = signal(false);
  let previous: ReturnType<typeof launchHours> | null = null;
  const stopWind = effect(() => {
    const source = needsWind.value ? hours.value : null, hour = frame.value;
    if (source !== previous) { previous = source; field.value = undefined; }
    fetching.value = false;
    if (!source || !hour) { field.value = null; return; }
    const warmed = source.winds.get(hour);
    if (warmed) { field.value = warmed; return; }
    const controller = new AbortController();
    fetching.value = !!field.peek();
    void source.read(hour, controller.signal, 'foreground').then(next => {
      if (!controller.signal.aborted) batch(() => { field.value = next; fetching.value = false; });
    });
    return () => controller.abort();
  });
  const stopHours = effect(() => {
    const source = needsWind.value && hours.value, loaded = surface.value;
    const at = pinned.value && !dragging.value && target.value;
    if (!source || !loaded || !at) return;
    return markHours(root, source, { surface: loaded, at, settings: settings.value }, frame, minArrival, units);
  });

  const solve = (flow: Wind | null | undefined) => {
    const grid = terrain.value;
    if (!grid || !flow) return null;
    return solveGlide({ ...grid, ...settings.value, ...flow });
  };
  const still = computed(() => solve({ eastMs: 0, northMs: 0 }));
  const request = computed(() => {
    const grid = surface.value?.grid, flow = needsWind.value && !dragging.value && wind.value;
    if (!grid || !flow) return null;
    const { ground, size, stepM } = grid;
    return { ground, size, stepM, ...settings.value, ...flow };
  });
  const computedReach = signal<ReturnType<typeof solveGlide> | null>(null);
  const useWorker = signal(typeof Worker !== 'undefined');
  const solving = signal(false);
  const preview = signal<ReturnType<typeof footprint> | null>(null);
  const pending = computed(() => fetching.value || solving.value || !!preview.value);
  // One solve in flight. A scrub replaces the queued hour, even when it jumps to another day.
  const stopSolve = effect(() => {
    if (!active.value || !useWorker.value) return;
    const worker = new Worker(new URL('./glide-reach.worker.ts', import.meta.url), { type: 'module' });
    worker.onerror = () => { useWorker.value = false; };
    let terrainSent: Float32Array | undefined, busy = false;
    function send() {
      const job = request.peek();
      if (!job || busy) return;
      busy = true;
      worker.onmessage = ({ data }: MessageEvent<ReturnType<typeof solveGlide>>) => {
        busy = false;
        if (request.peek() !== job) { send(); return; }
        batch(() => { computedReach.value = data; solving.value = false; });
      };
      worker.postMessage((terrainSent === job.ground ? { ...job, ground: undefined } : job) satisfies ReachJob);
      terrainSent = job.ground;
    }
    const stop = effect(() => {
      const job = request.value;
      solving.value = !!job;
      if (!job || job.ground !== terrainSent) computedReach.value = null;
      if (job) send();
    });
    return () => {
      stop();
      worker.terminate();
      computedReach.value = null;
      solving.value = false;
    };
  });
  const forecast = computed(() => dragging.value || !useWorker.value ? solve(wind.value) : computedReach.value);
  const scene = computed(() => {
    const grid = terrain.value;
    if (!grid) return null;
    const reach = needsWind.value ? forecast.value : still.value;
    if (!reach) return null;
    const baseline = mode.value === 'Compare' ? still.value ?? undefined : undefined;
    return { grid, reach, baseline, area: footprint(grid, reach, minArrival.value, baseline) };
  });
  const shown = computed(() => active.value && !peeking.value ? scene.value : null);
  const stopDrawing = effect(() => {
    const current = shown.value;
    // Keep the last drag texture mounted until the full grid replaces it or a source fails.
    if (!current && preview.peek() && active.value && !peeking.value && terrain.value !== null &&
        (!needsWind.value || wind.value !== null)) return;
    preview.value = null;
    if (current) overlay.draw(current.grid, current.area, !!dragging.value);
    else overlay.clear();
  });
  const inspection = computed(() => {
    const current = shown.value, at = target.value;
    if (!at || !current) return null;
    return inspectGlide(current.grid, current.reach, at, surface.value!.height, current.baseline);
  });
  const stopPath = effect(() => {
    const hit = inspection.value;
    overlay.pending(pending.value);
    if (pending.value && (hit || preview.value)) {
      const arrival = hit ? hours.value?.arrivals.get(frame.value ?? '') : null;
      overlay.inspect(target.value, null, units.value, '…', minArrival.value, arrival);
      return;
    }
    overlay.inspect(hit?.at ?? null, hit?.flight ?? null, units.value, hit?.missing ?? '', minArrival.value);
  });

  let fitLaunch: Launch | null = null, checkPins = false;
  function padding() {
    const panel = host.querySelector('.glide-panel')?.getBoundingClientRect();
    if (!panel) return null;
    const sheet = panel.width > root.clientWidth * 0.7;
    const bottom = sheet ? panel.top : root.querySelector('#map-controls')!.getBoundingClientRect().top;
    const short = bottom < 400;
    return { top: short ? 73 : 94, bottom: root.clientHeight - bottom + (short ? 37 : 58),
      left: sheet ? 39 : panel.right + 40, right: 80 };
  }
  function fit() {
    const pad = padding();
    if (!pad || pad.top + pad.bottom >= root.clientHeight || pad.left + pad.right >= root.clientWidth) return;
    const at = launch.peek(), area = scene.peek()?.area;
    const pin = pinned.peek() ? target.peek() ?? at : at, lon = lonNear(pin.lon, at.lon);
    const sw = area?.sw ?? at, ne = area?.ne ?? at;
    const west = Math.min(sw.lon, lon), east = Math.max(ne.lon, lon);
    const south = Math.min(sw.lat, pin.lat), north = Math.max(ne.lat, pin.lat);
    if (west < east || south < north) {
      map.fitBounds([[west, south], [east, north]], { padding: pad, maxZoom: 14, duration: 0 });
    } else map.easeTo({ center: [at.lon, at.lat], zoom: 11, offset: [(pad.left - pad.right) / 2, (pad.top - pad.bottom) / 2], duration: 0 });
  }
  function reveal() {
    requestAnimationFrame(() => {
      const pad = padding();
      if (!active.peek() || !pad || dragging.peek()) return;
      for (const point of [launch.peek(), pinned.peek() && target.peek()]) {
        if (!point) continue;
        const p = map.project([point.lon, point.lat]);
        if (p.x < pad.left - 15 || p.x > root.clientWidth - pad.right + 10 ||
            p.y < pad.top - 16 || p.y > root.clientHeight - pad.bottom + 10) { fit(); break; }
      }
    });
  }

  function choose(at: Launch, destination: GeoPoint | null = null) {
    fitLaunch = at;
    batch(() => {
      ctx.live.point?.close();
      pinned.value = !!destination;
      dragging.value = null;
      target.value = destination;
      launch.value = at;
      open.value = true;
    });
    if (!scene.peek()) fit();
  }
  function close() {
    open.value = false;
    if (returnRoute) {
      ctx.live.route?.restore(returnRoute.encoded, true, returnRoute.briefing, true);
      returnRoute = null;
      return;
    }
    void ctx.live.point?.open(launch.peek(), 'card', () => {
      requestAnimationFrame(() => root.querySelector<HTMLElement>('[data-point-action="glide"]')?.focus({ preventScroll: true }));
    });
  }
  function plan() {
    if (!active.peek() || !ctx.live.route) return false;
    if (returnRoute) { close(); return true; }
    if (pending.peek()) return false;
    const flight = pinned.peek() && inspection.peek()?.flight;
    if (!flight) return false;
    ctx.live.route.restore(encodeRoute(glideRoute(flight)), true, { routeSpeed: settings.peek().speedKmh }, true);
    return true;
  }
  let dragFrame = 0;
  function moveLaunch(at: GeoPoint, done: boolean) {
    cancelAnimationFrame(dragFrame);
    if (!active.peek()) return;
    pinned.value = !!target.peek();
    if (done) {
      checkPins = true;
      batch(() => {
        preview.value = dragging.peek() ? shown.peek()?.area ?? null : null;
        dragging.value = null;
        launch.value = at;
      });
    } else {
      dragFrame = requestAnimationFrame(() => { if (active.peek()) dragging.value = at; });
    }
  }
  function moveArrival(at: GeoPoint) {
    batch(() => {
      pinned.value = true;
      target.value = at;
    });
  }
  function pick(at: GeoPoint) {
    if (!active.peek()) return false;
    moveArrival(at);
    reveal();
    map.getCanvas().blur();
    return true;
  }
  function hover(event: MapMouseEvent) {
    if (pinned.peek() || dragging.peek() || map.isMoving() || event.originalEvent.buttons) return;
    if ((event.originalEvent.target as Element)?.closest?.('.glide-origin')) return;
    const current = shown.peek();
    if (!current) return;
    const next = { lat: event.lngLat.lat, lon: event.lngLat.lng }, i = current.grid.index(next);
    const previous = target.peek();
    if (i !== current.grid.ground.length >> 1 && current.area.image.data[i * 4 + 3] && (!previous || i !== current.grid.index(previous))) target.value = next;
  }
  function relocate(event: MapMouseEvent) {
    if (!active.peek()) return;
    event.preventDefault();
    moveLaunch({ lat: event.lngLat.lat, lon: lonNear(event.lngLat.lng, 0) }, true);
  }
  map.on('mousemove', hover);
  map.on('move', overlay.separateLabels);
  map.on('resize', reveal);
  map.on('contextmenu', relocate);

  const stopPanel = effect(() => {
    if (!active.value) {
      if (open.value) fitLaunch = launch.peek();
      render(null, host);
      return;
    }
    const grid = terrain.value, flow = wind.value;
    const status = preview.value ? null : !grid ? (grid === null ? 'No terrain' : 'Loading terrain')
      : needsWind.value && !flow ? (flow === null && !view.forecast.value.resolving ? 'No wind data' : 'Loading wind') : null;
    const props = {
      mode: mode.value, units: units.value, settings: settings.value, minArrival: minArrival.value, at: dragging.value ?? launch.value,
      ground: grid?.ground[grid.ground.length >> 1] ?? null, wind: flow, status, pending: pending.value,
      area: scene.value?.area ?? preview.value ?? undefined, hit: inspection.value, pinned: pinned.value
    };
    overlay.ground(dragging.value ? props.ground : null, props.units);
    untracked(() => render(<GlidePanel {...props} onMode={value => { mode.value = value; }}
      onChange={next => { settings.value = next; }} onFit={fit} onClose={close}
      onRoute={returnRoute ? undefined : plan} returning={!!returnRoute}
      onProbe={overlay.probe}
      onForecast={at => { void ctx.live.point?.open(at); }}
      onMinimum={value => { minArrival.value = value; }}
      onRelease={() => { pinned.value = false; target.value = null; }}
      onExample={index => { const example = examples[index]!; choose(example, example.target); }}
      onRetry={() => { launch.value = { ...launch.peek() }; }} />, host));
    if (props.area && props.at === fitLaunch) {
      fitLaunch = null;
      checkPins = false;
      requestAnimationFrame(() => { if (active.peek() && launch.peek() === props.at) fit(); });
    } else if (checkPins && !dragging.value && !props.pending && (props.area || status?.startsWith('No '))) {
      checkPins = false;
      reveal();
    }
  });

  ctx.lifecycle.signal.addEventListener('abort', () => {
    cancelAnimationFrame(dragFrame);
    map.off('mousemove', hover);
    map.off('move', overlay.separateLabels);
    map.off('resize', reveal);
    map.off('contextmenu', relocate);
    for (const stop of [stopPanel, stopPath, stopDrawing, stopHours, stopSolve, stopTerrain, stopWind]) stop();
    releaseGround();
    overlay.clear();
    overlay.launch(null);
    render(null, host);
    host.remove();
  }, { once: true });
  return {
    previewHour(index: number) {
      const source = hours.peek(), id = source?.frames[index]?.id;
      if (!needsWind.peek() || !id || !source?.winds.has(id)) { scrub.value = null; return; }
      // The timeline commits the map on the next frame. Start cached work under the pointer now.
      scrub.value = id;
      queueMicrotask(() => requestAnimationFrame(() => { if (scrub.peek() === id) scrub.value = null; }));
    },
    open(at: Launch) {
      const example = examples.find(item => samePoint(item, at));
      const route = ctx.live.route, encoded = route?.encoded();
      if (route && encoded) {
        const points = decodeRoute(encoded) ?? [];
        const i = points.findIndex(p => distanceM(p, at) < 2);
        const leg = Math.min(i, points.length - 2);
        const from = leg >= 0 && leg !== i ? points[leg]! : example ?? at;
        returnRoute = { encoded, briefing: route.briefing() };
        batch(() => {
          route.restore(null, false, undefined, true);
          choose(from, leg >= 0 ? points[leg + 1] : null);
        });
      } else if (samePoint(launch.peek(), at) && (pinned.peek() || open.peek())) {
        choose(launch.peek(), pinned.peek() ? target.peek() : null);
      } else choose(example ?? at, example?.target);
      host.querySelector<HTMLElement>('.glide-panel')?.focus({ preventScroll: true });
    },
    plan,
    pick,
    escape() {
      if (!active.peek()) return false;
      if (pinned.peek()) { pinned.value = false; target.value = null; }
      else close();
      return true;
    }
  };
}
