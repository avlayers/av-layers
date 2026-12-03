import { computed, effect, signal } from '@preact/signals';
import { render } from 'preact';
import { timeZoneOffsetMinutesAt, type PinnedBuild, type UnitSystem } from '@av/client';
import { renderedFrames } from '@av/contracts/publication';
import type { Map } from 'maplibre-gl';
import { RouteEditor, windMarkPlacement } from './route-editor';
import { RouteForecast } from './route-forecast';
import { groundAlong, releaseGround } from './route-ground';
import { cumulativeM, decodeRoute, DEFAULT_SPEED_KMH, encodeRoute, withRecent, MAX_ROUTE_M, MAX_TURNPOINTS, pathBetween, planSamples, pointAlong, type Turnpoint } from './route-model';
import { hourConditions, hourSamples, startHours } from './route-hours';
import { condition, CONDITION_COLOUR, conditionRuns, groundNear, legWinds, verdict as routeVerdict, type Condition } from './route-reading';
import { displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { RouteStrip, type RouteProfile, type Sheet } from './route-strip';
import type { RouteHost, RoutePlanner, RoutePlannerModule } from './route-types';
import './route.css';

const SPEED_KEY = 'av.route.speed', SHEET_KEY = 'av.route.sheet', SAVED_KEY = 'av.route.v1', RECENT_KEY = 'av.route.recent', STEPS = 50;
const GROUND_SAMPLES = 200;
/** The finest DEM zoom asked for; ground lowers it until the route fits in a few tiles, whatever the view's zoom. */
const GROUND_ZOOM = 11;
/** The opening line and the point card's first leg stay this short however far out the map is. */
const FIRST_LEG_MAX_M = 100_000;
/** A view narrower than this opens the planner zoomed out to about the wider width. */
const MIN_VIEW_M = 15_000, OPEN_VIEW_M = 40_000;

const readSpeed = (): number => {
  try { const value = Number(localStorage.getItem(SPEED_KEY)); return value >= 5 && value <= 80 ? value : DEFAULT_SPEED_KMH; } catch { return DEFAULT_SPEED_KMH; }
};

const readRecent = (): string[] => {
  try { const value: unknown = JSON.parse(localStorage.getItem(RECENT_KEY) ?? '[]'); return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []; } catch { return []; }
};

const readSheet = (): Sheet => {
  try { const value = localStorage.getItem(SHEET_KEY); return value === 'peek' || value === 'full' ? value : 'half'; } catch { return 'half'; }
};
/** A leg wind under this shows no arrow. */
const CALM_MPS = 2;
/** Export waits this long for ground heights, then sends the route without them. */
const GROUND_WAIT_MS = 1500;

/** Opens the planner on `points` (at least two), drawing the route on the map and its strip into `host.root`. */
function createRoutePlanner(host: RouteHost, initial: readonly Turnpoint[]): RoutePlanner {
  const points = signal<readonly Turnpoint[]>(initial), speedKmh = signal(readSpeed()), selected = signal<number | null>(null);
  const drawing = signal(false), adding = signal(false), profile = signal<RouteProfile | null>(null), loading = signal(false), sheet = signal<Sheet>(readSheet());
  const undo: (readonly Turnpoint[])[] = [], canUndo = signal(false);
  const forecast = new RouteForecast(host.api);
  const { view } = host.store;
  // Narrow reads: a pan rewrites the forecast state's map centre, which must not reload the profile.
  const build = computed(() => view.forecast.value.build), frame = computed(() => view.forecast.value.selectedFrame);
  const timeZone = computed(() => view.forecast.value.timeZone);
  const unitSystem = computed(() => view.intent.value.units as UnitSystem);
  const runFrames = computed(() => {
    const pinned = build.value;
    return pinned ? renderedFrames(pinned.manifest).flatMap(item => item.id ? [{ id: item.id, validMs: Date.parse(item.validTime) }] : []) : [];
  });
  const hours = computed(() => startHours(runFrames.value, frame.value ?? '', ms => timeZoneOffsetMinutesAt(ms, timeZone.value)));
  /** The worst condition from each start hour, for the hours they were read for. */
  const hourScores = signal<{ frames: string; run: string; conditions: { condition: Condition; hazard: boolean }[] } | null>(null);
  /** The read the hour row is waiting on; the last colours stay, faded, until it lands. */
  const hourWanted = signal('');
  const startKey = computed(() => hours.value.hours.map(item => item.frame).join());
  const verdict = computed(() => {
    const p = profile.value;
    return p ? routeVerdict(p.samples, p.values, p.samples.map(sample => groundNear(p.groundAt, p.ground, sample.atM)), legWinds(p.points, p.samples, p.values), p.cumulative.at(-1) ?? 0, p.speedMps) : null;
  });
  // Send must work on a weak connection: the export code loads with the planner.
  // It loads once the first profile is under way, so it never competes with it.
  const preload = () => void import('./route-export').catch(() => undefined);
  if (typeof requestIdleCallback === 'function') requestIdleCallback(preload, { timeout: 3000 }); else setTimeout(preload, 1500);

  const editor = new RouteEditor({
    map: host.map, theme: view.intent.value.theme, snap: host.snap,
    onEdit: next => commit(next),
    onSelect: index => { selected.value = index; },
    onForecast: at => host.openPoint(at),
    onFull: full,
    onMapTap: host.closePoint
  });
  function full(): void { host.hint(`At most ${MAX_TURNPOINTS} turnpoints`); }
  /** The sheet height add mode stepped down from; null once the pilot sets a height. */
  let stepped: Sheet | null = null;

  function commit(next: readonly Turnpoint[]): void {
    if (next.length < 2) return;
    let kept = next.slice(0, MAX_TURNPOINTS);
    if ((cumulativeM(kept).at(-1) ?? 0) > MAX_ROUTE_M) { host.hint('Routes stop at 500 km'); editor.setPoints(points.value); return; }
    undo.push(points.value); if (undo.length > STEPS) undo.shift(); canUndo.value = true;
    kept = kept.map(point => ({ ...point }));
    points.value = kept;
    host.changed();
  }

  let scrubAt: number | null = null, scrubFrame = 0;
  const actions = {
    undo() { const last = undo.pop(); canUndo.value = undo.length > 0; if (last) { points.value = last; host.changed(); } },
    add() {
      if (adding.value) { editor.aim(false); return; }
      // The aim needs the map: the sheet steps down while adding and comes back after.
      stepped = sheet.value;
      adding.value = true; sheet.value = 'peek';
      editor.aim(true, () => { adding.value = false; if (stepped !== null) sheet.value = stepped; stepped = null; });
    },
    draw() {
      if (drawing.value) { editor.draw(false); return; }
      drawing.value = true;
      editor.draw(true, () => { drawing.value = false; });
    },
    closeLoop() { const p = points.value; if (p.length >= 2) commit([...p, { ...p[0]! }]); },
    reverse() { commit([...points.value].reverse()); },
    reset() { commit(defaultLine(host.map)); },
    recent: host.recent,
    openRecent(route: readonly Turnpoint[]) { commit(route); fitRoute(host.map, route); },
    fit() { fitRoute(host.map, points.value); },
    sheet(next: Sheet) {
      sheet.value = next; stepped = null;
      try { localStorage.setItem(SHEET_KEY, next); } catch { /* this visit only */ }
    },
    remove(index: number) { editor.remove(index); },
    speed(step: number) {
      // One step is one shown unit, so each press changes the figure on screen.
      const unit = view.intent.value.units === 'imperial' ? 1.609344 : 1;
      speedKmh.value = Math.max(5, Math.min(80, Math.round((speedKmh.value + step * unit) * 10) / 10));
      try { localStorage.setItem(SPEED_KEY, String(speedKmh.value)); } catch { /* this visit only */ }
    },
    scrub(atM: number | null) {
      // One map update per frame however fast the finger moves.
      scrubAt = atM;
      if (scrubFrame) return;
      scrubFrame = requestAnimationFrame(() => {
        scrubFrame = 0;
        const p = points.value, made = profile.value?.points === p ? profile.value.cumulative : null;
        editor.setCursor(scrubAt === null || p.length < 2 ? null : pointAlong(p, made ?? cumulativeM(p), scrubAt));
      });
    },
    close() { host.closed(); },
    hint: host.hint,
    link: host.link,
    startAt(id: string) { host.selectFrame(id); },
    async waypoints() {
      const p = points.value, ready = profile.value?.points === p ? profile.value.turnpointGround : null;
      // Ground heights already loaded, or what arrives in time; a slow connection sends the route without them.
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), GROUND_WAIT_MS);
      const ground = ready ?? groundAlong(p, GROUND_ZOOM, controller.signal).catch(() => p.map(() => NaN));
      const [heights, module] = await Promise.all([ground, import('./route-export')]);
      clearTimeout(timer);
      return module.waypoints(p, Array.from(heights));
    }
  };

  // The map follows the route; the profile follows the route, speed, build and start hour.
  const stopEditor = effect(() => { editor.setPoints(points.value); });
  // The line wears the forecast once it matches the route on screen: each stretch's condition and each leg's wind.
  const stopReading = effect(() => {
    const p = profile.value, units = unitSystem.value;
    if (!p || p.points !== points.value) { editor.setReading([]); return; }
    const length = p.cumulative.at(-1) ?? 0, ground = p.samples.map(sample => groundNear(p.groundAt, p.ground, sample.atM));
    const runs = conditionRuns(p.samples, p.values.map((value, i) => condition(value, ground[i]!)), length);
    const features: GeoJSON.Feature[] = runs.flatMap(([start, end, kind]) => kind === 'none' ? [] : [{
      type: 'Feature' as const, properties: { colour: CONDITION_COLOUR[kind], strong: kind === 'hazard' || kind === 'nolift' },
      geometry: { type: 'LineString' as const, coordinates: pathBetween(p.points, p.cumulative, start, end) }
    }]);
    legWinds(p.points, p.samples, p.values).forEach((leg, i) => {
      // Calm legs stay bare; the arrow shows where the wind blows, the figure its speed.
      if (leg.towardDeg === null || leg.speedMps === null || leg.speedMps < CALM_MPS) return;
      const at = pointAlong(p.points, p.cumulative, p.cumulative[i]! + (p.cumulative[i + 1]! - p.cumulative[i]!) / 4);
      features.push({
        type: 'Feature', geometry: { type: 'Point', coordinates: [at.lon, at.lat] },
        properties: { ...windMarkPlacement(p.points[i]!, p.points[i + 1]!, leg.towardDeg), label: `${displayedWindSpeed(leg.speedMps, units) ?? 0} ${windSpeedUnitLabel(units)}` }
      });
    });
    editor.setReading(features);
  });
  let timer: ReturnType<typeof setTimeout> | undefined, controller: AbortController | null = null;
  // An edit reads at once; speed steps and hour taps wait a moment for the next press.
  let readFor = points.peek();
  const stopProfile = effect(() => {
    const p = points.value, speed = speedKmh.value, pinned = build.value, at = frame.value, edited = p !== readFor;
    readFor = p;
    clearTimeout(timer);
    controller?.abort();
    if (!pinned || !at) { profile.value = null; loading.value = false; return; }
    loading.value = true;
    timer = setTimeout(() => { controller = new AbortController(); void load(p, speed, pinned, at, controller.signal); }, edited ? 0 : 250);
  });

  // The hour row reads once the profile (and its ground) is in, and only while the row shows. A new profile for the
  // same route (another start hour) keeps the read in flight.
  let hourController: AbortController | null = null, hourRun = '';
  const stopHours = effect(() => {
    const p = profile.value, open = sheet.value !== 'peek', key = startKey.value, pinned = build.value;
    const run = p && open && pinned && key ? `${key}|${encodeRoute(p.points)}|${p.speedMps}|${pinned.manifest.buildId}` : '';
    if (run === hourRun) return;
    hourRun = run; hourWanted.value = run;
    hourController?.abort();
    if (!run || !p || !pinned) return;
    const controller = hourController = new AbortController(), starts = key.split(',');
    const { samples, byStart } = hourSamples(p.points, starts, runFrames.peek(), p.speedMps);
    forecast.read(pinned, samples, controller.signal, 'background').then(values => {
      hourScores.value = { frames: key, run, conditions: hourConditions(byStart, values, atM => groundNear(p.groundAt, p.ground, atM), samples) };
    }, () => { if (hourController === controller) hourRun = ''; /* this run failed: the next one reads again */ });
  });

  async function load(p: readonly Turnpoint[], speed: number, build: PinnedBuild, frame: string, signal: AbortSignal): Promise<void> {
    const frames = runFrames.peek();
    const start = frames.find(item => item.id === frame);
    if (!start) { loading.value = false; return; }
    const speedMps = speed / 3.6;
    const samples = planSamples(p, { startMs: start.validMs, speedMps, minSpacingM: RouteForecast.minSpacingM(build), perFrame: RouteForecast.perRequest(build), frames });
    const cumulative = cumulativeM(p), length = cumulative.at(-1) ?? 0;
    const groundAt = Array.from({ length: GROUND_SAMPLES }, (_, i) => length * i / (GROUND_SAMPLES - 1));
    const groundPoints = [...groundAt.map(atM => pointAlong(p, cumulative, atM)), ...p];
    try {
      const [values, ground] = await Promise.all([
        forecast.read(build, samples, signal),
        groundAlong(groundPoints, GROUND_ZOOM, signal)
      ]);
      if (signal.aborted) return;
      profile.value = {
        points: p, cumulative, startMs: start.validMs, speedMps, samples, values,
        groundAt, ground: ground.subarray(0, GROUND_SAMPLES), turnpointGround: Array.from(ground.subarray(GROUND_SAMPLES))
      };
    } catch {
      // A failed read leaves the last profile; the next edit or hour tries again.
    } finally {
      if (!signal.aborted) loading.value = false;
    }
  }

  const Strip = () => (
    <RouteStrip
      points={points.value} profile={profile.value} verdict={verdict.value} loading={loading.value} speedKmh={speedKmh.value} sheet={sheet.value}
      units={view.intent.value.units as UnitSystem} reference={view.intent.value.reference} timeZone={timeZone.value}
      drawing={drawing.value} adding={adding.value} canUndo={canUndo.value} actions={actions}
      hours={hours.value} selectedFrame={frame.value} hourConditions={hourScores.value?.frames === startKey.value ? hourScores.value.conditions : null}
      hoursStale={!!hourScores.value && hourScores.value.run !== hourWanted.value}
    />
  );
  render(<Strip />, host.root);

  return {
    points: () => points.value,
    add(point) {
      if (points.value.length >= MAX_TURNPOINTS) { full(); return; }
      commit([...points.value, point]);
    },
    replace(next) {
      if (next.length < 2) return;
      // A link or Back: undo never reaches into another history entry.
      undo.length = 0; canUndo.value = false;
      editor.select(null);
      points.value = next;
    },
    consumes: point => editor.isDrawing || editor.consumes(point),
    escape() {
      if (editor.cancel()) return true;
      if (selected.value !== null) { editor.select(null); return true; }
      return false;
    },
    key(event) {
      if ((event.target as HTMLElement | null)?.matches?.('input, select, textarea, [contenteditable]')) return false;
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z') { actions.undo(); return true; }
      if ((event.key === 'Delete' || event.key === 'Backspace') && selected.value !== null) { editor.remove(selected.value); return true; }
      return false;
    },
    update: viewState => editor.update(viewState),
    clear() {},
    destroy() {
      clearTimeout(timer); controller?.abort(); hourController?.abort(); cancelAnimationFrame(scrubFrame);
      stopEditor(); stopReading(); stopProfile(); stopHours();
      render(null, host.root);
      editor.destroy();
      releaseGround();
    }
  };
}

/** The opening route: across the map left free by the top bar and the strip, a fifth of its width each side of its centre. */
function defaultLine(map: Map, scale = 1): Turnpoint[] {
  const box = map.getContainer().getBoundingClientRect(), free = freeArea(map), y = (free.top + free.bottom) / 2;
  // `scale`: the map is about to zoom out about its centre by this factor; place the line where it will land.
  const cx = box.width / 2, cy = box.height / 2, w = free.right - free.left;
  const [a, b] = [free.left + w * 0.3, free.left + w * 0.7].map(x => { const at = map.unproject([cx + (x - cx) * scale, cy + (y - cy) * scale]).wrap(); return { lat: at.lat, lon: at.lng }; });
  return [a!, shortened(a!, b!)];
}

/** `to`, or the point toward it at most `FIRST_LEG_MAX_M` from `from`, so a zoomed-out map opens a short leg. */
function shortened(from: Turnpoint, to: Turnpoint): Turnpoint {
  const length = cumulativeM([from, to])[1]!;
  if (length <= FIRST_LEG_MAX_M) return to;
  const { lat, lon } = pointAlong([from, to], [0, length], FIRST_LEG_MAX_M);
  return { lat, lon };
}

/**
 * The planner's session: opens it from the Route button, **X**, the point card or a `route=` link, keeps the URL
 * and the saved route in step, and removes its layers, caches and strip when it closes.
 */
export const createRouteSession: RoutePlannerModule['createRouteSession'] = (ctx, ops, deps) => {
  let planner: RoutePlanner | null = null, encodedNow: string | null = null;

  /**
   * Opens on `given`, or on the default line when it is null and `orDefault`; otherwise stays closed.
   * The default line is placed once the strip exists, so it sits clear of it.
   */
  function open(given: readonly Turnpoint[] | null, fit: boolean, orDefault = false): void {
    const map = ctx.live.map, host = deps.root.querySelector<HTMLElement>('#route-host');
    if (!map || !host || planner || ctx.aborted() || (!given && !orDefault)) return;
    const points = given ?? defaultLine(map);
    planner = createRoutePlanner({
      map, root: host, store: ctx.store, api: ctx.services.api, snap: deps.snap, hint: deps.hint,
      changed: () => { remember(planner?.points() ?? points); ops.writeUrl('replace'); },
      selectFrame: deps.selectFrame, openPoint: deps.openPoint, closePoint: deps.closePoint,
      recent: () => readRecent().flatMap(encoded => { const route = decodeRoute(encoded); return route && encoded !== encodedNow ? [route] : []; }),
      closed: () => { close(); ops.writeUrl('push'); deps.root.querySelector<HTMLElement>('#route-button')?.focus(); },
      link: () => window.location.href
    }, points);
    remember(points);
    ctx.live.channels.push(planner);
    planner.update(ctx.intent());
    deps.opened(true);
    // The strip exists now: place the default line clear of it, before the caller writes the URL.
    if (!given) {
      // Zoomed in on a hill, there's no room for a cross-country line: the map steps out, and the line is placed
      // where it lands once the ease ends, so it grows with the map rather than moving.
      const widthM = cumulativeM([map.unproject([0, 0]), map.unproject([map.getContainer().clientWidth, 0])].map(at => ({ lat: at.lat, lon: at.lng }))).at(-1) ?? 0;
      const scale = widthM > 0 && widthM < MIN_VIEW_M ? OPEN_VIEW_M / widthM : 1;
      if (scale > 1) map.easeTo({ zoom: map.getZoom() - Math.log2(scale), bearing: 0, pitch: 0, duration: 450 });
      const line = defaultLine(map, scale); planner.replace(line); remember(line);
    }
    else if (fit) fitRoute(map, points);
  }

  /** The route on screen is the one the URL carries and the Route button reopens. */
  function remember(points: readonly Turnpoint[]): void {
    encodedNow = encodeRoute(points);
    try { localStorage.setItem(SAVED_KEY, encodedNow); } catch { /* kept for this visit */ }
  }

  function close(): void {
    if (!planner) return;
    // The route closing joins the recent ones in ⋯.
    if (encodedNow) try { localStorage.setItem(RECENT_KEY, JSON.stringify(withRecent(readRecent(), encodedNow))); } catch { /* this visit only */ }
    ctx.live.channels.splice(ctx.live.channels.indexOf(planner), 1);
    planner.destroy();
    planner = null; encodedNow = null;
    deps.opened(false);
  }

  const saved = () => { try { return localStorage.getItem(SAVED_KEY); } catch { return null; } };

  return {
    toggle() {
      if (planner) { close(); ops.writeUrl('push'); return; }
      // The last route comes back only where the map already shows it: the button never moves the map.
      const map = ctx.live.map, kept = saved(), last = kept ? decodeRoute(kept) : null;
      open(map && last && inView(map, last) ? last : null, false, true);
      ops.writeUrl('push');
    },
    fromPoint(at) {
      const map = ctx.live.map;
      if (!map) return;
      if (planner && inView(map, planner.points())) { planner.add(at); return; }
      // A route off screen (the map moved to another place) gives way to a new one here.
      if (planner) close();
      const start = map.project([at.lon, at.lat]), end = map.unproject([start.x + map.getContainer().clientWidth * 0.2, start.y]).wrap();
      open([at, shortened(at, { lat: end.lat, lon: end.lng })], false);
      ops.writeUrl('push');
    },
    consumes: point => planner?.consumes(point) ?? false,
    escape: () => planner?.escape() ?? false,
    key: event => planner?.key(event) ?? false,
    encoded: () => encodedNow,
    restore(encoded, fit) {
      if (encoded === encodedNow) return;
      if (encoded === null) { close(); return; }
      const points = decodeRoute(encoded);
      if (!planner) { open(points, fit); return; }
      if (points) { planner.replace(points); remember(points); }
    }
  };
};

/** Whether any turnpoint of `points` is on screen. */
function inView(map: Map, points: readonly Turnpoint[]): boolean {
  const bounds = map.getBounds();
  return points.some(point => bounds.contains([point.lon, point.lat]));
}

/** Fits the route between the top bar and the strip. */
function fitRoute(map: Map, points: readonly Turnpoint[]): void {
  if (points.length < 2) return;
  const lats = points.map(p => p.lat), lons = points.map(p => p.lon);
  const box = map.getContainer().getBoundingClientRect(), free = freeArea(map);
  map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], {
    padding: { top: free.top + 40, bottom: Math.max(60, box.height - free.bottom + 24), left: free.left + 40, right: 72 }, maxZoom: 12, duration: 0
  });
}

/**
 * The map left to the route, in container pixels: below the top bar, and beside the strip where it is a side panel
 * (a phone on its side) or above it where it runs along the bottom.
 */
function freeArea(map: Map): { left: number; top: number; right: number; bottom: number } {
  const box = map.getContainer().getBoundingClientRect(), doc = map.getContainer().ownerDocument;
  const bar = doc.querySelector('#topbar')?.getBoundingClientRect(), strip = doc.querySelector('#route-strip')?.getBoundingClientRect();
  const top = bar && bar.height > 0 ? Math.max(0, bar.bottom - box.top) : 0;
  if (strip && strip.top - box.top < box.height * 0.3 && strip.right < box.left + box.width * 0.6) return { left: strip.right - box.left, top, right: box.width, bottom: box.height };
  return { left: 0, top, right: box.width, bottom: Math.min(box.height, Math.max(top + 120, (strip?.top ?? box.top + box.height * 0.6) - box.top)) };
}
