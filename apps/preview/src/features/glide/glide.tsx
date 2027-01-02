import { batch, computed, effect, signal, untracked, type ReadonlySignal } from '@preact/signals';
import { render } from 'preact';
import type { Map, MapMouseEvent } from 'maplibre-gl';
import { samePoint, type DisplayUnits, type GeoPoint, type PinnedBuild, type PointSeries, type PointSeriesLoader } from '@av/client';
import { judgeHours, launchHours, markHours, paintHours, type HourJudgement } from './glide-hours';
import { GLIDE_DEFAULT_SETTINGS, DEFAULT_GLIDE_MODE, glideSettings, type GlideMode, type GlideOpenOptions, type GlideSettings } from './glide-settings';
import { lonNear } from '../map/mercator';
import { glideMap } from './glide-map';
import { solveGlide } from './glide-model';
import { GlidePanel } from './glide-panel';
import { createReach } from './glide-reach';
import { loadTerrain, maxRadiusM, radiusM } from './glide-terrain';
import { type GlideFlight, footprint, inspectGlide, windAt, type Launch, type Glide3DPayload, type Wind } from './glide-view';
import type { WindField } from './glide-wind';
import { Guard } from '../../ui/guard';
import './glide.css';

interface GlideHost {
  root: HTMLElement;
  map: Map;
  signal: AbortSignal;
  enabled: ReadonlySignal<boolean>;
  peeking: ReadonlySignal<boolean>;
  units: ReadonlySignal<DisplayUnits>;
  build: ReadonlySignal<PinnedBuild | null>;
  resolving: ReadonlySignal<boolean>;
  frame: ReadonlySignal<string | null>;
  groundTile: Parameters<typeof loadTerrain>[2];
  source: Parameters<typeof launchHours>[0];
  /** The launch's point series, and a release for the caller's claim. Absent offline. */
  series?(build: PinnedBuild, at: GeoPoint): { loader: PointSeriesLoader; release(): void };
  forecast(at: GeoPoint): void;
  close(at: GeoPoint): void;
  changed?(): void;
  on3D?(payload?: Glide3DPayload | null): void;
  share?(): void;
  plan?(flight: GlideFlight, speedKmh: number, current: () => boolean, height?: (point: GeoPoint) => number, minArrival?: number): void;
}

/** Own the pins, map layers and panel. The host owns navigation, sources and the clock. */
export function installGlide(options: GlideHost, initial: Launch) {
  const { root, map, units, peeking, build } = options;
  const host = document.createElement('div');
  root.append(host);
  const overlay = glideMap(map, moveLaunch, moveArrival, reveal, interrupt);
  let returnRoute: (() => void) | undefined;
  const open = signal(false), pinned = signal(false);
  const launch = signal<Launch>(initial), target = signal<GeoPoint | null>(null);
  const mode = signal<GlideMode>(DEFAULT_GLIDE_MODE);
  const settings = glideSettings;
  settings.value = GLIDE_DEFAULT_SETTINGS;
  const minArrival = computed(() => settings.value.minArrival);
  const spanM = signal(radiusM);
  const surface = signal<Awaited<ReturnType<typeof loadTerrain>> | null | undefined>(undefined);
  const field = signal<WindField | null | undefined>(undefined);
  const dragging = signal<GeoPoint | null>(null);
  const aiming = signal<GeoPoint | null>(null);
  const queued = signal<{ readonly from: Launch; readonly to: GeoPoint } | null>(null);
  const cancelPlan = () => { queued.value = null; };
  const wind = computed(() => {
    const current = field.value;
    return current && windAt(current, launch.value, dragging.value ?? launch.value, settings.value.extraM);
  });
  const terrain = computed(() => {
    const loaded = surface.value, at = dragging.value;
    return !loaded ? loaded : at ? loaded.preview(at) : loaded.grid;
  });
  const active = computed(() => open.value && options.enabled.value);
  const visible = computed(() => active.value && !peeking.value);
  const scrub = signal<string | null>(null);
  const frame = computed(() => scrub.value ?? options.frame.value);
  const needsWind = computed(() => mode.value !== 'Still air');

  const stops: (() => void)[] = [];
  const watch = (fn: () => void | (() => void)) => { stops.push(effect(fn)); };
  let dragFrame = 0;
  function cancelDrag() {
    cancelAnimationFrame(dragFrame);
    dragging.value = aiming.value = null;
  }
  function interrupt() {
    if (!visible.peek()) return;
    cancelPlan();
    cancelDrag();
    overlay.launch(launch.peek());
  }
  window.addEventListener('pointerdown', event => {
    if (event.pointerType === 'touch' && !event.isPrimary && overlay.editing()) interrupt();
  }, { capture: true, signal: options.signal });
  for (const type of ['blur', 'touchcancel'] as const) window.addEventListener(type, interrupt, { signal: options.signal });
  watch(() => {
    const at = visible.value ? launch.value : null;
    if (!at) cancelDrag();
    overlay.launch(at);
  });
  watch(() => {
    const at = active.value ? launch.value : null;
    const span = spanM.value;
    root.toggleAttribute('data-glide', !!at);
    surface.value = undefined;
    if (!at) return;
    const controller = new AbortController();
    void loadTerrain(at, controller.signal, options.groundTile, span).then(grid => {
      if (!controller.signal.aborted) surface.value = grid;
    }, () => { if (!controller.signal.aborted) surface.value = null; });
    return () => controller.abort();
  });
  const hours = computed(() => {
    const run = active.value && build.value;
    return run && run.manifest.mapData ? launchHours(options.source, run, launch.value, spanM.value) : null;
  });
  const fetching = signal(false);
  let previous: ReturnType<typeof launchHours> | null = null;
  watch(() => {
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
  watch(() => {
    const source = needsWind.value && hours.value, loaded = surface.value;
    const at = pinned.value && !dragging.value && !aiming.value && target.value;
    if (!source || !loaded || !at) return;
    return markHours(root, source, { surface: loaded, at, settings: settings.value }, frame, () => {
      const hour = frame.value, flow = wind.value;
      return hour && flow && flow.field === source.winds.get(hour) && !pending.value ? inspection.value : null;
    });
  });
  watch(() => {
    const current = hours.value;
    return () => current?.dispose();
  });
  // The launch's hour judgements mark the hour cells in either mode, pinned or not.
  const daySeries = signal<PointSeries | null | undefined>(null);
  const judged = signal<ReadonlyMap<string, HourJudgement> | null>(null);
  watch(() => {
    const run = active.value && build.value, at = launch.value;
    judged.value = null; daySeries.value = null;
    if (!run || !options.series) return;
    daySeries.value = undefined;
    const controller = new AbortController(), { loader, release } = untracked(() => options.series!(run, at));
    const judge = (series: Parameters<typeof judgeHours>[0]) => {
      // One render per load step: the render watch reads both.
      if (!controller.signal.aborted) batch(() => { judged.value = judgeHours(series, run); daySeries.value = series; });
    };
    loader.load('day', controller.signal, { onProgress: judge }).then(judge, () => { if (!controller.signal.aborted) daySeries.value ??= null; });
    return () => { controller.abort(); release(); };
  });
  watch(() => {
    const source = hours.value;
    return source ? paintHours(root, source, judged, minArrival, units) : undefined;
  });

  const solve = (flow: Wind | null | undefined) => terrain.value && flow ? solveGlide({ ...terrain.value, ...settings.value, ...flow }) : null;
  const still = computed(() => solve({ eastMs: 0, northMs: 0 }));
  const request = computed(() => {
    const grid = surface.value?.grid, flow = needsWind.value && !dragging.value && wind.value;
    return grid && flow ? { ground: grid.ground, size: grid.size, stepM: grid.stepM, ...settings.value, ...flow } : null;
  });
  const background = createReach(request, active);
  stops.push(background.stop);
  const preview = signal<ReturnType<typeof footprint> | null>(null);
  const pending = computed(() => fetching.value || background.pending.value || !!preview.value);
  const settling = computed(() => !!aiming.value || !!dragging.value || pending.value || terrain.value === undefined || (needsWind.value && field.value === undefined));
  const forecast = computed(() => dragging.value ? solve(wind.value) : background.reach.value);
  const scene = computed(() => {
    const grid = terrain.value, reach = grid && (needsWind.value ? forecast.value : still.value);
    return reach ? { grid, reach, area: footprint(grid, reach, minArrival.value) } : null;
  });
  const shown = computed(() => visible.value ? scene.value : null);
  const spanOf = (g: { size: number; stepM: number }) => (g.size >> 1) * g.stepM;
  // A coarser grid can lose launch clearance. After shrinking, keep the finer grid's edge limit until the flight changes.
  const sizing = computed(() => [active.value, launch.value, settings.value, needsWind.value && build.value?.manifest.buildId, needsWind.value && frame.value] as const);
  let shrunkFor: typeof sizing.value | undefined;
  const canExpand = (span: number) => span < maxRadiusM && shrunkFor !== sizing.value;
  watch(() => {
    const current = scene.value;
    if (!current || dragging.value || pending.value) return;
    const span = spanM.peek();
    if (spanOf(current.grid) !== span) return;
    const next = current.area.limit && canExpand(span) ? Math.min(maxRadiusM, span * 2)
      : !current.area.limit && span > radiusM && current.area.extentM < span * 0.4 ? Math.max(radiusM, span / 2) : 0;
    if (!next) return;
    if (next < span) shrunkFor = sizing.value;
    batch(() => { preview.value = current.area; spanM.value = next; });
  });
  watch(() => {
    const current = shown.value;
    // Keep the last drag texture mounted until the full grid replaces it or a source fails.
    if (!current && preview.peek() && visible.value && terrain.value !== null &&
        (!needsWind.value || wind.value !== null)) return;
    preview.value = null;
    if (current) overlay.draw(current.grid, current.area, !!dragging.value);
    else overlay.clear();
  });
  const inspection = computed(() => {
    const current = shown.value, at = aiming.value ?? target.value;
    if (!at || !current) return null;
    const flow = needsWind.value ? wind.value : null;
    return inspectGlide(current.grid, current.reach, at, surface.value!.height,
      flow?.field ? { ...settings.value, ...flow } : settings.value);
  });
  watch(() => {
    const hit = inspection.value;
    overlay.status(pending.value, pinned.value);
    if (pending.value && (hit || preview.value)) {
      const arrival = hit ? hours.value?.arrivals.get(frame.value ?? '') : null;
      overlay.inspect(aiming.value ?? target.value, null, units.value, '…', minArrival.value, arrival);
      return;
    }
    overlay.inspect(hit?.at ?? null, hit?.flight ?? null, units.value, hit?.missing ?? '', minArrival.value);
  });

  let fitLaunch: Launch | null = null, checkPins = false;
  function framing() {
    const panel = host.querySelector('.glide-panel')?.getBoundingClientRect();
    if (!panel) return null;
    const { clientWidth: width, clientHeight: height } = root;
    const sheet = panel.width > width * 0.7;
    const bottom = sheet ? panel.top : (root.querySelector('#map-controls')?.getBoundingClientRect().top ?? height);
    // A zoomed phone puts the rail below the model. In landscape it flanks the reach.
    const short = bottom < 400, row = width < 300 && height > 420;
    const pad = { top: row ? 150 : 94, bottom: height - bottom + (short ? 37 : 58),
      left: sheet ? 39 : panel.right + 40, right: row ? 100 : !short ? 80 : sheet ? 132 : 136 + panel.left };
    return { pad, pivot: short && bottom > pad.top ? (bottom - height) / 2 + (row ? 52 : sheet ? 0 : 24) : undefined };
  }
  function fit(pad = framing()?.pad) {
    if (!pad || pad.top + pad.bottom >= root.clientHeight || pad.left + pad.right >= root.clientWidth) return;
    const at = launch.peek(), area = scene.peek()?.area;
    const pin = pinned.peek() ? target.peek() ?? at : at, lon = lonNear(pin.lon, at.lon);
    const sw = area?.sw ?? at, ne = area?.ne ?? at;
    const west = Math.min(sw.lon, lon), east = Math.max(ne.lon, lon);
    const south = Math.min(sw.lat, pin.lat), north = Math.max(ne.lat, pin.lat);
    // Glide frames its own view: under Auto an untagged move would end the history restore that keeps the card's entry below it.
    const view = { previewHistory: true };
    const offset: [number, number] = [(pad.left - pad.right) / 2, (pad.top - pad.bottom) / 2];
    if (west < east || south < north) {
      // The flat padding offset drifts under pitch. Anchor the centre in screen space.
      const centre: [number, number] = [(west + east) / 2, (south + north) / 2];
      map.fitBounds([[west, south], [east, north]], { padding: pad, maxZoom: 14, duration: 0,
        bearing: map.getBearing(), ...map.getTerrain() && { center: centre, offset } }, view);
    } else map.easeTo({ center: [at.lon, at.lat], zoom: 11, offset, duration: 0 }, view);
  }
  function reveal() { requestAnimationFrame(revealPins); }
  function revealPins() {
    const pad = framing()?.pad;
    if (!active.peek() || !pad || dragging.peek() || aiming.peek() || map.isMoving()) return;
    for (const point of [launch.peek(), pinned.peek() && target.peek()]) {
      if (!point) continue;
      const p = map.project([point.lon, point.lat]);
      if (p.x < pad.left - 15 || p.x > root.clientWidth - pad.right + 10 ||
          p.y < pad.top || p.y > root.clientHeight - pad.bottom) { fit(pad); break; }
    }
  }

  function dismiss() {
    cancelPlan();
    returnRoute = undefined;
    open.value = false;
  }
  function close() {
    const back = returnRoute;
    dismiss();
    if (back) back();
    else options.close(launch.peek());
  }
  function handoff(flight: GlideFlight, from: Launch, to: GeoPoint) {
    options.plan!(flight, settings.peek().speedKmh, () => {
      if (!visible.peek() || !pinned.peek() || launch.peek() !== from || target.peek() !== to) return false;
      if (settling.peek()) { queued.value = { from, to }; return false; }
      const latest = inspection.peek()?.flight;
      if (!latest) return false;
      if (latest === flight) return true;
      handoff(latest, from, to);
      return false;
    }, surface.peek()?.height, minArrival.peek());
  }
  function plan() {
    if (!active.peek() || !options.plan) return false;
    if (returnRoute) { close(); return true; }
    const to = pinned.peek() ? target.peek() : null;
    if (!to) return false;
    if (settling.peek()) { queued.value = { from: launch.peek(), to }; return true; }
    const flight = inspection.peek()?.flight;
    if (!flight) return false;
    handoff(flight, launch.peek(), to);
    return true;
  }
  watch(() => {
    const waiting = queued.value;
    if (!waiting || !visible.value || settling.value) return;
    queued.value = null;
    if (!pinned.value || launch.value !== waiting.from || target.value !== waiting.to) return;
    const flight = inspection.value?.flight;
    if (flight) untracked(() => handoff(flight, waiting.from, waiting.to));
  });
  function release() {
    cancelPlan();
    batch(() => { pinned.value = false; target.value = aiming.value = null; });
    options.changed?.();
  }
  function moveLaunch(at: GeoPoint, done: boolean) {
    cancelPlan();
    cancelAnimationFrame(dragFrame);
    if (!visible.peek()) return;
    pinned.value = !!target.peek();
    if (done) {
      checkPins = true;
      batch(() => {
        preview.value = dragging.peek() ? shown.peek()?.area ?? null : null;
        dragging.value = null;
        spanM.value = radiusM;
        launch.value = at;
      });
      options.changed?.();
    } else {
      dragFrame = requestAnimationFrame(() => { if (visible.peek()) dragging.value = at; });
    }
  }
  function moveArrival(at: GeoPoint, done: boolean) {
    cancelPlan();
    if (!done) { aiming.value = at; return; }
    batch(() => {
      aiming.value = null;
      pinned.value = true;
      target.value = at;
    });
    options.changed?.();
  }
  function pick(at: GeoPoint) {
    if (!active.peek()) return false;
    if (peeking.peek()) return true;
    moveArrival(at, true);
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
    if (!visible.peek()) return;
    event.preventDefault();
    // MapLibre emits contextmenu for a stationary press and discards it on rotation.
    moveLaunch({ lat: event.lngLat.lat, lon: lonNear(event.lngLat.lng, 0) }, true);
  }
  // Reframe a hidden pin after the switch ends but before the first flat frame. A newer move wins.
  let move = 0;
  const switched = (event: { terrainCamera?: unknown }) => {
    const id = ++move;
    if (event.terrainCamera === true) queueMicrotask(() => { if (id === move) revealPins(); });
  };
  // Raising an already tilted map has no camera move.
  const raised = ({ terrain }: { terrain: { exaggeration?: number } | null }) => {
    overlay.terrain();
    if (terrain?.exaggeration) switched({ terrainCamera: true });
  };
  const events = [['mousemove', hover], ['move', overlay.separateLabels], ['terrain', raised], ['moveend', switched], ['resize', reveal], ['contextmenu', relocate]] as const;
  for (const [e, fn] of events) map.on(e, fn as () => void);

  let lastArea: ReturnType<typeof footprint> | undefined;
  let lastHit: ReturnType<typeof inspectGlide> | null = null;
  watch(() => {
    if (!active.value) {
      if (open.value) fitLaunch = launch.peek();
      lastArea = undefined;
      lastHit = null;
      render(null, host);
      return;
    }
    const grid = terrain.value, flow = wind.value;
    const currentArea = scene.value?.area ?? preview.value ?? undefined;
    const currentHit = inspection.value;
    const status = preview.value ? null : !grid ? (grid === null ? 'No terrain' : 'Loading terrain')
      : needsWind.value && !flow ? (flow === null && !options.resolving.value ? 'No wind data' : 'Loading wind') : null;
    const noData = status?.startsWith('No ');
    if ((!grid && !preview.value) || noData) { lastArea = undefined; lastHit = null; }
    else {
      if (currentArea) lastArea = currentArea;
      if (!target.value) lastHit = null;
      else if (currentHit) lastHit = currentHit;
    }
    const area = currentArea ?? lastArea;
    const hit = currentHit ?? (target.value ? lastHit : null);
    const at = dragging.value ?? launch.value;
    const ground = grid?.ground[grid.ground.length >> 1] ?? null;
    const busy = pending.value || (!!area && !currentArea);
    overlay.ground(dragging.value ? ground : null, units.value);
    options.on3D?.([
      at,
      ground,
      hit,
      pt => { if (pt) return pick(pt); release(); return true; },
      p => moveLaunch(p, true),
      area ?? null,
      daySeries.value
    ]);
    const panel = <GlidePanel mode={mode.value} units={units.value} settings={settings.value} at={at} ground={ground}
      wind={flow} status={status} pending={busy} judgement={dragging.value ? undefined : judged.value?.get(frame.value ?? '')}
      area={area} hit={hit} pinned={pinned.value} onMode={v => { mode.value = v; options.changed?.(); }}
      onChange={v => { settings.value = v; options.changed?.(); }} onFit={() => fit()} on3D={options.on3D && (() => options.on3D!(null))} onShare={options.share} onClose={close}
      onRoute={returnRoute || !options.plan ? undefined : plan} returning={!!returnRoute}
      onProbe={overlay.probe} onForecast={options.forecast} onRelease={release}
      onRetry={() => { launch.value = { ...launch.peek() }; }} />;
    // A panel that throws closes Glide; deferred, since closing unmounts this root mid-render.
    untracked(() => render(<Guard onFail={() => queueMicrotask(() => { if (open.peek()) close(); })}>{panel}</Guard>, host));
    const settled = scene.value, span = spanM.peek();
    if (settled && currentArea && !busy && at === fitLaunch &&
        spanOf(settled.grid) === span && (!settled.area.limit || !canExpand(span))) {
      fitLaunch = null;
      checkPins = false;
      requestAnimationFrame(() => { if (active.peek() && launch.peek() === at) fit(); });
    } else if (checkPins && !dragging.value && !busy && (currentArea || noData)) {
      checkPins = false;
      reveal();
    }
  });

  options.signal.addEventListener('abort', () => {
    cancelAnimationFrame(dragFrame);
    for (const [e, fn] of events) map.off(e, fn as () => void);
    for (const stop of stops) stop();
    root.removeAttribute('data-glide');
    overlay.clear();
    overlay.launch(null);
    render(null, host);
    host.remove();
  }, { once: true });
  return {
    // Pivot both switches over the exposed map so the tools stay clear of the pins.
    terrainOffset(): [number, number] | undefined {
      if (!visible.peek() || overlay.editing() || dragging.peek() || aiming.peek()) return;
      const y = framing()?.pivot;
      if (y !== undefined) return [0, y];
    },
    previewHour(index: number) {
      const source = hours.peek(), id = source?.frames[index]?.id;
      if (!needsWind.peek() || !id || !source?.winds.has(id)) { scrub.value = null; return; }
      // The timeline commits the map on the next frame. Start cached work under the pointer now.
      scrub.value = id;
      queueMicrotask(() => requestAnimationFrame(() => { if (scrub.peek() === id) scrub.value = null; }));
    },
    active,
    launch,
    isOpen: open,
    viewState(): { readonly kind: 'glide'; readonly from: Launch; readonly to?: GeoPoint; readonly mode: GlideMode; readonly settings: GlideSettings } | null {
      if (!open.peek()) return null;
      const to = pinned.peek() ? target.peek() : null;
      return { kind: 'glide', from: launch.peek(), ...(to && { to }), mode: mode.peek(), settings: settings.peek() };
    },
    dismiss,
    dismissLeg() { if (returnRoute) dismiss(); },
    open(at: Launch, destination?: GeoPoint, back?: () => void, config?: GlideOpenOptions) {
      returnRoute = back ?? returnRoute;
      const to = destination ?? (!back && samePoint(launch.peek(), at) && pinned.peek() ? target.peek() : null);
      cancelPlan();
      fitLaunch = at;
      batch(() => {
        if (config?.mode) mode.value = config.mode;
        if (config?.settings) settings.value = config.settings;
        pinned.value = !!to;
        dragging.value = aiming.value = null;
        target.value = to;
        spanM.value = radiusM;
        launch.value = at;
        open.value = true;
      });
      if (!scene.peek()) fit();
      host.querySelector<HTMLElement>('.glide-panel')?.focus({ preventScroll: true });
    },
    plan,
    pick,
    escape() {
      if (!active.peek()) return false;
      if (pinned.peek()) release();
      else close();
      return true;
    }
  };
}
