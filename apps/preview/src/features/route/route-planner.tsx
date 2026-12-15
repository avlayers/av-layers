import { computed, effect, signal } from '@preact/signals';
import { render } from 'preact';
import { frameStepMs, type PinnedBuild, type RouteSampleValues, type UnitSystem } from '@av/client';
import { renderedFrames } from '@av/contracts/publication';
import { solarPosition } from '@av/solar';
import type { Map } from 'maplibre-gl';
import { barbImage, RouteEditor, windMarkPlacement } from './route-editor';
import { PER_FRAME, RouteForecast } from './route-forecast';
import { RouteWinds } from './route-winds';
import { offlineAfter, offlineRoute, packStates, ROUTE_PACK, routeOffline, routeOfflineEnabled, routePackBounds, setOfflineRoute } from '../../app/pack-wiring';
import { packsSupported } from '../packs/pack-flag';
import { apiBaseUrl } from '../../app/services';
import { groundAlong, groundEnvelope, releaseGround, type GroundEnvelope } from './route-ground';
import { ROUTE_KEY } from './route-key';
import { answers, cumulativeM, decodeRoute, distanceAt, etaAt, nearestFrame, DEFAULT_SPEED_KMH, encodeRoute, withRecent, MAX_ROUTE_M, MAX_TURNPOINTS, pathBetween, planSamples, pointAlong, unwrapped, type RouteSample, type Turnpoint } from './route-model';
import { hourConditions, hourHazardSamples, hourLegSpeeds, hourSamples, ownHour, profileStart, departure, startHours } from './route-hours';
import { collectHazardSpans, traverseRouteHazardCells } from './route-hazards';
import { condition, CONDITION_COLOUR, clearedGround, conditionRuns, crux, groundNear, hazardRuns, integrateRoute, legWinds, segmentColour, verdict as routeVerdict, type Condition } from './route-reading';
import { displayedWindSpeed, KNOTS_PER_MPS, quantizedBarbSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { RouteStrip, type RouteActions, type Sheet } from './route-strip';
import { loadSection, type RouteProfile } from './route-profile';
import type { RouteBriefing, RouteHost, RoutePlanner, RoutePlannerModule } from './route-types';
import './route.css';
import { readStored, writeStored } from '../../platform/storage';
import { distanceM } from '../map/mercator';
import { online } from '../../platform/network';
import { AIRSPACE_TAG } from '../airspace/airspace-release';

/** Wind rows: read every 250 m, up to 1 km above the highest lift. */
const WIND_STEP_M = 250, WIND_ABOVE_M = 1000;
const SPEED_KEY = 'av.route.speed', SHEET_KEY = 'av.route.sheet', SAVED_KEY = ROUTE_KEY, RECENT_KEY = 'av.route.recent', STEPS = 50;
const GROUND_SAMPLES = 200;
/** The opening line and the point card's first leg stay this short however far out the map is. */
const FIRST_LEG_MAX_M = 100_000;
/** A view narrower than this opens the planner zoomed out to about the wider width. */
const MIN_VIEW_M = 15_000, OPEN_VIEW_M = 40_000;
/** A recent route takes the name of a launch this close to its start. */
const RECENT_NAME_M = 3000;

/** Performance-timeline marks for the route's loads. */
const mark = (name: 'av:route-profile' | 'av:route-hours' | 'av:route-winds') => { try { performance.mark(name); } catch { /* no timeline */ } };


const readSpeed = (): number => { const value = Number(readStored(SPEED_KEY)); return value >= 5 && value <= 80 ? value : DEFAULT_SPEED_KMH; };

const readRecent = (): string[] => {
  try { const value: unknown = JSON.parse(readStored(RECENT_KEY) ?? '[]'); return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []; } catch { return []; }
};

const readSheet = (): Sheet => { const value = readStored(SHEET_KEY); return value === 'peek' || value === 'full' ? value : 'half'; };
/** A leg wind under this shows no arrow. */
const CALM_MPS = 2;
/**
 * Export waits this long from the tap for ground heights: GPX and KML then go without them, while a task (.xctsk,
 * its QR code, CUP) carries every turnpoint's height or does not go.
 */
const GROUND_WAIT_MS = 1500, TASK_GROUND_WAIT_MS = 8000;

interface Edits {
  undo: (readonly Turnpoint[])[];
  sheet: Sheet;
}

/** Opens the planner on `points` (at least two), drawing the route on the map and its strip into `host.root`. */
function createRoutePlanner(host: RouteHost, initial: readonly Turnpoint[], fresh = false, briefing: RouteBriefing = {}, edits?: Edits): RoutePlanner & { edits(): Edits } {
  const points = signal<readonly Turnpoint[]>(initial), speedKmh = signal(briefing.routeSpeed ?? readSpeed()), selected = signal<number | null>(null);
  const drawing = signal(false), adding = signal(false), profile = signal<RouteProfile | null>(null), loading = signal(false);
  /** What the last read lost, and a count the pilot (or the network coming back) bumps to read again. */
  const failed = signal<'forecast' | 'terrain' | null>(null), retries = signal(0);
  /** The route whose turnpoint heights a task last waited for in vain: tasks stay off until a profile brings them. */
  const heightless = signal<readonly Turnpoint[] | null>(null);
  const taskBlocked = computed(() => {
    const p = profile.value;
    return heightless.value === points.value && !(p?.points === points.value && p.turnpointGround.every(Number.isFinite));
  });
  // A new route opens as the slim bar, leaving the map to the line; the size button brings up the profile.
  const sheet = signal<Sheet>(edits?.sheet ?? (fresh ? 'peek' : readSheet()));
  void loadSection();
  const undo = edits?.undo ?? [], canUndo = signal(undo.length > 0);
  const forecast = new RouteForecast(host.api);
  const { view } = host.store;
  // Narrow reads: a pan rewrites the forecast state's map centre, which must not reload the profile.
  const build = computed(() => view.forecast.value.build), frame = computed(() => view.forecast.value.selectedFrame);
  // Anchor route time formatting to the route start coordinate's TZ rather than map.getCenter().
  const zoneLoaded = signal(0);
  let disposed = false;
  void host.zoneReady?.then(() => { if (!disposed) zoneLoaded.value++; });
  const routeZone = computed(() => {
    void zoneLoaded.value;
    const first = points.value[0];
    if (first && host.zoneAt) {
      const resolved = host.zoneAt(first.lat, first.lon);
      if (resolved) return resolved;
    }
    return { timeZone: view.forecast.value.timeZone, fallback: view.forecast.value.timeZoneFallback ?? false };
  });
  const timeZone = computed(() => routeZone.value.timeZone);
  const timeZoneFallback = computed(() => routeZone.value.fallback);
  const unitSystem = computed(() => view.intent.value.units as UnitSystem);
  const chartTheme = computed(() => view.intent.value.windgramTheme);
  const airspaceShown = computed(() => AIRSPACE_TAG !== '' && view.intent.value.airspaceVisible);
  const runFrames = computed(() => {
    const pinned = build.value;
    return pinned ? renderedFrames(pinned.manifest).flatMap(item => item.id ? [{ id: item.id, validMs: Date.parse(item.validTime), stepMs: frameStepMs(pinned.manifest, item) }] : []) : [];
  });
  const msOf = (id: string | null) => runFrames.peek().find(item => item.id === id)?.validMs ?? null;
  // The route's start time; frame ids are lead hours, so a new run gives the same time another id. The app's time
  // follows a scrub along the profile; a time picked elsewhere inside the flight moves the cursor there, and one
  // outside it starts the route then.
  const startMs = signal(briefing.routeAt ? Date.parse(briefing.routeAt) : msOf(frame.peek()));
  // An out-of-horizon start stays unshifted so switching back to a longer-horizon model restores it;
  // the strip flags it outside coverage and offers an explicit dated action to switch dates.
  const flown = computed(() => startMs.value === null ? null : departure(runFrames.value, startMs.value, timeZone.value));
  const start = computed(() => flown.value?.covered ? flown.value.frame : null);
  const departureMs = computed(() => flown.value?.covered ? flown.value.ms : null);
  const outOfHorizon = computed(() => flown.value && !flown.value.covered ? { askedMs: flown.value.askedMs, suggested: flown.value.suggested } : null);
  // A linked departure stays fixed until the pilot selects another start.
  let followedMs: number | null = null, shownMs = msOf(frame.peek()), shownBuild = build.peek()?.manifest.buildId, shownRequested = briefing.validTime ?? view.intent.peek().requestedTime;
  // The first turnpoint sets daylight for all departures.
  const origin = computed(() => { const first = points.value[0]; return first ? `${first.lat},${first.lon}` : ''; });
  const hours = computed(() => {
    const [lat = 0, lon = 0] = origin.value.split(',').map(Number);
    return startHours(runFrames.value, start.value ?? '', timeZone.value, ms => solarPosition(lat, lon, ms).isDaylight);
  });
  /** The worst condition from each start hour, for the hours they were read for. */
  const hourScores = signal<{ frames: string; run: string; conditions: { condition: Condition; hazard: boolean }[] } | null>(null);
  /** The read the hour row is waiting on; the last colours stay, faded, until it lands. */
  const hourWanted = signal('');
  const startKey = computed(() => hours.value.hours.map(item => item.frame).join());
  const verdict = computed(() => {
    const p = profile.value;
    return p && !p.pending ? routeVerdict(p.samples, p.values, clearedGround(p, p.samples.map(sample => sample.atM)), p.legs, p.cumulative.at(-1) ?? 0, p.speedMps, crux(p, p.samples, p.values), p.hazardSpans) : null;
  });
  // The profile answers the route, start, speed and build on screen; until a new read lands the head clears.
  const current = computed(() => {
    const p = profile.value, startAt = departureMs.value, pinned = build.value;
    return !!p && startAt !== null && !!pinned && answers(p, { points: points.value, startMs: startAt, speedMps: speedKmh.value / 3.6, buildId: pinned.manifest.buildId });
  });
  const stepHours = computed(() => {
    const p = profile.value, frames = runFrames.value;
    const max = p && current.value ? Math.max(3_600_000, ...p.samples.map(s => frames.find(f => f.id === s.frame)?.stepMs ?? 0)) : 3_600_000;
    return max > 3_600_000 ? Math.round(max / 3_600_000) : undefined;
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
    onGlide: host.openGlide,
    onFull: full,
    onMapTap: host.closePoint
  });
  function full(): void { host.hint(`At most ${MAX_TURNPOINTS} turnpoints`); }
  /** The sheet height add mode stepped down from; null once the pilot sets a height. */
  let stepped: Sheet | null = null;

  function commit(next: readonly Turnpoint[], edited = true): void {
    if (next.length < 2) return;
    const kept = next.slice(0, MAX_TURNPOINTS);
    if ((cumulativeM(kept).at(-1) ?? 0) > MAX_ROUTE_M) { host.hint('Routes stop at 500 km'); editor.setPoints(points.value); return; }
    undo.push(points.value); if (undo.length > STEPS) undo.shift(); canUndo.value = true;
    points.value = kept;
    host.changed(edited);
  }

  let scrubAt: number | null = null, scrubFrame = 0;
  const actions: RouteActions = {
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
      // The way out sits over the profile: it must show.
      if (sheet.value === 'peek') sheet.value = 'half';
      drawing.value = true;
      editor.draw(true, () => { drawing.value = false; });
    },
    closeLoop() { const p = points.value; if (p.length >= MAX_TURNPOINTS) full(); else if (p.length >= 2) commit([...p, p[0]!]); },
    reverse() { commit([...points.value].reverse()); },
    clear() { editor.cancel(); commit(host.fresh(), false); },
    recent: host.recent,
    openRecent(route: readonly Turnpoint[]) { commit(route, false); fitRoute(host.map, route); },
    fit() { fitRoute(host.map, points.value); },
    sheet(next: Sheet) {
      sheet.value = next; stepped = null;
      writeStored(SHEET_KEY, next);
    },
    speed(kmh: number) {
      speedKmh.value = Math.max(5, Math.min(80, Math.round(kmh * 10) / 10));
      writeStored(SPEED_KEY, String(speedKmh.value));
      host.changed();
    },
    scrub(atM: number | null) {
      // One map update per frame however fast the finger moves.
      scrubAt = atM;
      if (scrubFrame) return;
      scrubFrame = requestAnimationFrame(() => {
        scrubFrame = 0;
        const p = points.value, ready = profile.value?.points === p && !profile.value.pending ? profile.value : null;
        editor.setCursor(scrubAt === null || p.length < 2 ? null : pointAlong(p, ready?.cumulative ?? cumulativeM(p), scrubAt));
        // The app's time follows the pilot along the route.
        const eta = scrubAt === null || !ready ? null : etaAt(ready.samples, scrubAt), at = eta === null ? null : nearestFrame(runFrames.peek(), eta);
        if (at && at !== frame.peek()) { followedMs = msOf(at); host.selectFrame(at); }
      });
    },
    close() { host.closed(); },
    retry() { if (!loading.peek()) retries.value++; },
    hint: host.hint,
    setOffline(on: boolean) { host.setOffline?.(on); },
    retryOffline() { host.retryOffline?.(); },
    // The new start's own frame: the cursor stays off until the pilot scrubs.
    startAt(id: string) { startMs.value = msOf(id); host.selectFrame(id); host.changed(); },
    // Explicit pilot confirmation of a date shift when the asked start is outside the selected model's horizon.
    shiftDeparture(ms: number, id: string) { startMs.value = ms; followedMs = msOf(id); host.selectFrame(id); host.changed(); },
    async waypoints(task) {
      const p = points.value, held = profile.value?.points === p ? profile.value.turnpointGround : null;
      const module = import('./route-export');
      let heights: readonly number[] | null = held;
      // Ground heights already loaded, else (or for a task, any still missing) what a fresh read brings in time.
      if (!heights || (task && !heights.every(Number.isFinite))) {
        const waitMs = task && online.peek() ? TASK_GROUND_WAIT_MS : GROUND_WAIT_MS;
        const read = await Promise.race([
          groundAlong(p, AbortSignal.timeout(waitMs)).catch(() => null),
          new Promise<null>(resolve => setTimeout(resolve, waitMs, null))
        ]);
        heights = p.map((_, i) => Number.isFinite(held?.[i]) ? held![i]! : read?.[i] ?? NaN);
      }
      const out = (await module).waypoints(p, heights, heights.every(Number.isFinite) ? undefined : { launch: host.launch });
      if (task && out.some(point => point.altM === null)) { heightless.value = p; return null; }
      return out;
    }
  };

  // The map follows the route; the profile follows the route, speed, build and start hour.
  const stopEditor = effect(() => { editor.setPoints(points.value); });
  // The line wears the forecast once it matches the route on screen: each stretch's condition and each leg's wind.
  const stopReading = effect(() => {
    const p = profile.value, units = unitSystem.value;
    if (!p || !current.value) { editor.setReading([]); return; }
    const length = p.cumulative.at(-1) ?? 0, ground = clearedGround(p, p.samples.map(sample => sample.atM));
    // The line in the Windgram's climb colours; no lift a grey dash, a hazard red dashes over the climb. Climb needs no
    // ground: a covered stretch keeps its colour where the ground is unknown.
    const climb = conditionRuns(p.samples, p.values.map((value, i) => segmentColour(value, condition(value, ground[i]!))), length);
    const hazard = hazardRuns(p.samples, p.values, length, p.hazardSpans, p.parent);
    const line = (start: number, end: number) => ({ type: 'LineString' as const, coordinates: pathBetween(p.points, p.cumulative, start, end) });
    const features: GeoJSON.Feature[] = [
      ...climb.flatMap(([start, end, colour]) => colour === 'none' ? [] : [{ type: 'Feature' as const, properties: { colour, dash: colour === CONDITION_COLOUR.nolift }, geometry: line(start, end) }]),
      ...hazard.map(([start, end]) => ({ type: 'Feature' as const, properties: { dash: true, over: true }, geometry: line(start, end) }))
    ];
    p.legs.forEach((leg, i) => {
      // Calm legs stay bare; the arrow shows where the wind blows, the figure its speed.
      if (leg.towardDeg === null || leg.speedMps === null || leg.speedMps < CALM_MPS) return;
      const at = pointAlong(p.points, p.cumulative, p.cumulative[i]! + (p.cumulative[i + 1]! - p.cumulative[i]!) / 4);
      features.push({
        type: 'Feature', geometry: { type: 'Point', coordinates: [at.lon, at.lat] },
        properties: { ...windMarkPlacement(p.points[i]!, p.points[i + 1]!, leg.towardDeg), label: `${displayedWindSpeed(leg.speedMps, units) ?? 0} ${windSpeedUnitLabel(units)}` }
      });
    });
    // Barbs at the samples, every few where they crowd; the map thins them further as it zooms out.
    p.samples.forEach((sample, i) => {
      const value = p.values[i], kt = value?.windMps == null ? NaN : quantizedBarbSpeed(value.windMps * KNOTS_PER_MPS), south = sample.lat < 0;
      if (!value || value.windFromDeg === null || !(kt > 0)) return;
      features.push({ type: 'Feature', geometry: { type: 'Point', coordinates: [sample.lon, sample.lat] }, properties: { barb: barbImage(kt, south), kt, south, from: value.windFromDeg } });
    });
    editor.setReading(features);
  });
  let timer: ReturnType<typeof setTimeout> | undefined, controller: AbortController | null = null;
  // Edits and hour taps read at once; speed steps wait a moment for the next press.
  let speedFor = speedKmh.peek();
  const stopFollow = effect(() => {
    const validMs = msOf(frame.value), id = build.value?.manifest.buildId, requested = view.intent.value.requestedTime;
    if (id !== shownBuild) {
      shownBuild = id; shownMs = validMs; shownRequested = requested;
      if (startMs.peek() === null) startMs.value = validMs;
      return;
    }
    if (requested === shownRequested) return;
    shownRequested = requested;
    // A new run's id for the same hour moves nothing.
    if (validMs === null || validMs === shownMs) return;
    shownMs = validMs;
    if (validMs === followedMs || validMs === departureMs.peek()) return;
    followedMs = null;
    const p = profile.peek(), along = p && p.points === points.peek() ? distanceAt(p.samples, validMs) : null;
    if (along === null || startMs.peek() === null) { startMs.value = validMs; host.changed(); return; }
    editor.setCursor(pointAlong(p!.points, p!.cumulative, along));
  });
  const stopProfile = effect(() => {
    const p = points.value, speed = speedKmh.value, pinned = build.value, at = start.value, departure = departureMs.value, slowed = speed !== speedFor;
    void retries.value;
    speedFor = speed;
    failed.value = null;
    clearTimeout(timer);
    controller?.abort();
    if (!pinned || !at || departure === null) { profile.value = null; loading.value = false; return; }
    loading.value = true;
    const run = () => { controller = new AbortController(); void load(p, speed, pinned, departure, controller.signal); };
    if (slowed) timer = setTimeout(run, 250); else run();
  });

  // The hour row reads once the profile (and its ground) is in, and only while the row shows. Each start flies at its
  // own ground speed: its legs' wind from a still-air read, then a second read, mostly from packs in memory. The
  // profile's own start (the one it was read for, not the one selected since) flies the profile's leg speeds, so its
  // cell agrees with the head; another start hour reads the row again.
  let hourController: AbortController | null = null, hourRun = '';
  const stopHours = effect(() => {
    const p = profile.value, open = sheet.value !== 'peek', key = startKey.value, pinned = build.value;
    const run = p && !p.pending && open && pinned && key ? `${key}|${encodeRoute(p.points)}|${p.speedMps}|${p.startMs}|${pinned.manifest.buildId}` : '';
    if (run === hourRun) return;
    hourRun = run; hourWanted.value = run;
    hourController?.abort();
    if (!run || !p || !pinned) return;
    const controller = hourController = new AbortController(), starts = key.split(','), frames = runFrames.peek();
    const read = (samples: RouteSample[]) => forecast.read(pinned, samples, controller.signal, 'background');
    const still = hourSamples(p.points, starts, frames, p.speedMps), ground = clearedGround(p, still.along);
    read(still.samples).then(async stillValues => {
      const own = profileStart(frames, starts, p.startMs), speeds = hourLegSpeeds(p.points, still, stillValues, p.speedMps).map((legs, s) => s === own ? p.legSpeedMps : legs);
      const { samples, byStart } = hourSamples(p.points, starts, frames, p.speedMps, speeds), values = await read(samples);
      if (controller.signal.aborted) return;
      const dense = hourHazardSamples(pinned, p.points, starts, frames, p.speedMps, speeds);
      const denseValues = await read(dense.samples);
      if (controller.signal.aborted) return;
      const conditions = hourConditions(byStart, values, ground, speeds.map(legs => legs.includes(null)), still.along, { byStart: dense.byStart, values: denseValues, truncated: dense.truncated });
      // The profile's own start says what the head says.
      if (own >= 0) conditions[own] = ownHour(conditions[own]!, routeVerdict(p.samples, p.values, clearedGround(p, p.samples.map(sample => sample.atM)), p.legs, p.cumulative.at(-1) ?? 0, p.speedMps, crux(p, p.samples, p.values), p.hazardSpans), p.legSpeedMps.includes(null) || p.stallAtM != null);
      hourScores.value = { frames: key, run, conditions };
      mark('av:route-hours');
    }).catch(() => { if (hourController === controller) hourRun = ''; /* this run failed: the next one reads again */ });
  });

  async function load(p: readonly Turnpoint[], speed: number, build: PinnedBuild, departure: number, signal: AbortSignal): Promise<void> {
    const frames = runFrames.peek();
    const speedMps = speed / 3.6;
    const plan = { startMs: departure, speedMps, minSpacingM: RouteForecast.minSpacingM(build), perFrame: PER_FRAME, frames };
    const cumulative = cumulativeM(p), length = cumulative.at(-1) ?? 0;
    const groundAt = Array.from({ length: GROUND_SAMPLES }, (_, i) => length * (i / (GROUND_SAMPLES - 1)));
    const base = { points: p, cumulative, startMs: departure, speedMps, buildId: build.manifest.buildId, groundAt };
    // The pilot flies causally forward from the start across sample spans and frame support boundaries.
    // The initial still-air read loads the day's packs; shifted frames on loaded days read synchronously from memory,
    // fetching through `forecast.read` only when causal ETA crosses into an unloaded solar-day pack.
    // Packs that failed to load for this read: their columns read as no data.
    const still = planSamples(p, plan), lost = new Set<string>();
    const groundSpeed = async (part: (values: readonly (RouteSampleValues | null)[], done: ReadonlySet<number>) => void) => {
      const stillValues = await forecast.read(build, still, signal, 'foreground', part, lost);
      const done = await integrateRoute(
        p, plan, { samples: still, values: stillValues },
        moved => forecast.read(build, moved, signal, 'foreground', undefined, lost),
        sample => forecast.readIfLoaded(build, sample, lost)
      );
      const traversal = traverseRouteHazardCells(build, p, {
        startMs: departure, speedMps, frames,
        legSpeedMps: done.legSpeedMps,
        speedSpans: done.speedSpans,
        stallAtM: done.stallAtM
      });
      const hazardValues = traversal.samples.length ? await forecast.read(build, traversal.samples, signal, 'foreground', undefined, lost) : [];
      return { ...done, hazardSpans: collectHazardSpans(traversal, hazardValues) };
    };
    let ground: GroundEnvelope | null = null, part: { values: readonly (RouteSampleValues | null)[]; done: ReadonlySet<number> } | null = null;
    // A route with nothing on screen yet shows its ground at once and fills in as each pack lands.
    const fill = () => {
      const shown = profile.peek();
      if (signal.aborted || !ground || (shown && !shown.pending)) return;
      // The ground alone already draws the chart: every column shimmers until its hour lands.
      const done = part?.done ?? new Set<number>();
      profile.value = {
        ...base, legSpeedMps: [], legs: legWinds(p, still, part?.values ?? []), samples: still, values: part?.values ?? still.map(() => null), ...grounds(ground), pending: new Set(still.map((_, i) => i).filter(i => !done.has(i)))
      };
    };
    try {
      const [read, groundRead] = await Promise.all([
        groundSpeed((values, done) => { part = { values, done }; fill(); }),
        groundEnvelope(p, cumulative, groundAt, signal).then(heights => { ground = heights; fill(); return heights; })
      ]);
      if (signal.aborted) return;
      const made: RouteProfile = { ...base, ...read, ...grounds(groundRead) };
      failed.value = lost.size ? 'forecast' : groundRead.failed ? 'terrain' : null;
      profile.value = made;
      mark('av:route-profile');
      void readWinds(made, build, signal);
      if (build.manifest.source?.forcingModel) {
        requestAnimationFrame(() => { if (!signal.aborted) void readWarnings(made, build, signal).catch(() => {}); });
      }
    } catch {
      // A failed read leaves the last profile; the next edit or hour tries again.
    } finally {
      if (!signal.aborted) loading.value = false;
    }
  }

  async function readWarnings(made: RouteProfile, build: PinnedBuild, signal: AbortSignal) {
    const { readParent } = await import('./route-parents');
    const times = new globalThis.Map(build.manifest.frames.map(frame => [frame.id, Date.parse(frame.validTime)]));
    const points = made.samples.map(({ lat, lon, frame, etaMs }) =>
      ({ lat, lon, validMs: frame && Number.isFinite(etaMs) ? times.get(frame) ?? NaN : NaN }));
    const parent = await readParent(host.api, build, points, signal);
    const current = profile.peek();
    if (!signal.aborted && current?.samples === made.samples && parent.length) profile.value = { ...current, parent };
  }

  /** Wind by height along `made`, every `WIND_STEP_M` from the lowest ground to above the highest lift; the chart thins it. */
  async function readWinds(made: RouteProfile, build: PinnedBuild, signal: AbortSignal): Promise<void> {
    let low = Infinity, high = -Infinity;
    // Winds pick their model level by height above the ground under each column, not the highest ground near it.
    for (const m of made.groundMid) if (Number.isFinite(m)) { low = Math.min(low, m); high = Math.max(high, m); }
    for (const value of made.values) for (const m of [value?.liftMslM, value?.cloudBaseM, value?.thermalTopM]) if (m != null) high = Math.max(high, m);
    if (!Number.isFinite(low)) return;
    const heights: number[] = [];
    for (let m = Math.ceil(low / WIND_STEP_M) * WIND_STEP_M; m <= high + WIND_ABOVE_M; m += WIND_STEP_M) heights.push(m);
    try {
      const winds = await host.winds.read(build, made.samples, atM => groundNear(made.groundAt, made.groundMid, atM), heights, signal);
      const current = profile.peek();
      if (!signal.aborted && current?.samples === made.samples && winds.length) { profile.value = { ...current, winds }; mark('av:route-winds'); }
    } catch { /* the chart keeps its boundary-layer barbs */ }
  }

  const offlineSupported = packsSupported();
  const Strip = () => {
    const offline = routeOffline.value;
    return (
      <RouteStrip
        points={points.value} profile={profile.value} verdict={verdict.value} current={current.value} taskBlocked={taskBlocked.value} loading={loading.value} speedKmh={speedKmh.value} sheet={sheet.value}
        units={unitSystem.value} theme={chartTheme.value} airspace={airspaceShown.value} timeZone={timeZone.value} timeZoneFallback={timeZoneFallback.value}
        drawing={drawing.value} adding={adding.value} canUndo={canUndo.value} actions={actions}
        hours={hours.value} selectedFrame={msOf(start.value) === departureMs.value ? start.value : null} hourConditions={hourScores.value?.frames === startKey.value ? hourScores.value.conditions : null}
        hoursStale={!current.value || (!!hourScores.value && hourScores.value.run !== hourWanted.value)}
        outOfHorizon={outOfHorizon.value}
        offline={offline} offlineSupported={offlineSupported} packable={routePackBounds(points.value) !== null}
        offlinePack={offline ? packStates.value.get(ROUTE_PACK) ?? null : null} failed={failed.value} stepHours={stepHours.value}
      />
    );
  };
  render(<Strip />, host.root);
  const stopHintPlace = placeHint(host.root);
  // A read that lost tiles reads again once the network is back or the page is shown again.
  let wasOnline = online.peek();
  const stopNetwork = effect(() => { const on = online.value; if (on && !wasOnline && failed.peek()) actions.retry(); wasOnline = on; });
  const shown = () => { if (document.visibilityState === 'visible' && navigator.onLine !== false && failed.peek()) actions.retry(); };
  document.addEventListener('visibilitychange', shown);

  return {
    points: () => points.value,
    edits: () => ({ undo, sheet: stepped ?? sheet.peek() }),
    briefing: () => {
      const at = startMs.peek();
      return { routeAt: at === null ? null : new Date(at).toISOString(), routeSpeed: speedKmh.peek() };
    },
    restoreBriefing(briefing) {
      shownMs = msOf(frame.peek()); shownBuild = build.peek()?.manifest.buildId; shownRequested = briefing.validTime ?? view.intent.peek().requestedTime;
      if (briefing.routeAt) startMs.value = Date.parse(briefing.routeAt);
      if (briefing.routeSpeed != null) speedKmh.value = briefing.routeSpeed;
    },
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
    edit: next => commit(next),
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
      disposed = true;
      clearTimeout(timer); controller?.abort(); hourController?.abort(); cancelAnimationFrame(scrubFrame);
      stopEditor(); stopReading(); stopFollow(); stopProfile(); stopHours(); stopHintPlace(); stopNetwork();
      document.removeEventListener('visibilitychange', shown);
      render(null, host.root);
      editor.destroy();
      forecast.dispose();
      releaseGround();
    }
  };
}

/** A profile's ground fields from its envelope read. */
const grounds = ({ high, low, mid, turnpoints, approach }: GroundEnvelope) => ({ approach, ground: high, groundLow: low, groundMid: mid, turnpointGround: Array.from(turnpoints) });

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
  return [{
    lat: site.lat, lon: site.lon,
    ...(site.name ? { name: site.name } : {}),
    ...(site.altitude !== undefined && Number.isFinite(site.altitude) ? { launchAltM: site.altitude } : {})
  }, shortened(site, { lat: site.lat + (b.lat - a.lat), lon: site.lon + dLon })];
}

/** `to`, or the point toward it at most `FIRST_LEG_MAX_M` from `from`, so a zoomed-out map opens a short leg. */
function shortened(from: Turnpoint, to: Turnpoint): Turnpoint {
  const length = distanceM(from, to);
  if (length <= FIRST_LEG_MAX_M) return to;
  const { lat, lon } = pointAlong([from, to], [0, length], FIRST_LEG_MAX_M);
  return { lat, lon };
}

/**
 * The planner's session: opens it from the Route button, **X**, the point card or a `route=` link, keeps the URL
 * and the saved route in step, and removes its layers, caches and strip when it closes.
 */
export const createRouteSession: RoutePlannerModule['createRouteSession'] = (ctx, ops, deps) => {
  let planner: ReturnType<typeof createRoutePlanner> | null = null, encodedNow: string | null = null, syncQueued = false;
  let suspended: { encoded: string; points: readonly Turnpoint[]; edits: Edits; briefing: RouteBriefing } | null = null;
  // Stops refitting a route opened from a link: an edit, another route or closing ends it.
  let settling = () => {};
  const scheduleRouteSync = () => {
    if (syncQueued) return;
    syncQueued = true;
    queueMicrotask(() => {
      syncQueued = false;
      // The argument is the screen lock. An edit continues the download the switch started, and keeps the screen on for it.
      if (!ctx.aborted() && routeOfflineEnabled()) deps.routeOffline?.(false);
    });
  };

  /**
   * Opens on `given`, or on the default line when it is null and `orDefault`; otherwise stays closed.
   * The default line is placed once the strip exists, so it sits clear of it.
   */
  function open(given: readonly Turnpoint[] | null, { fit, orDefault, briefing = {}, edits, push }: {
    fit?: boolean; orDefault?: boolean; briefing?: RouteBriefing; edits?: Edits; push?: boolean
  }): void {
    const map = ctx.live.map, host = deps.root.querySelector<HTMLElement>('#route-host');
    if (!map || !host || planner || ctx.aborted() || (!given && !orDefault)) return;
    suspended = null;
    const points = given ?? defaultLine(map);
    planner = createRoutePlanner({
      map, root: host, store: ctx.store, api: ctx.services.api, snap: deps.snap, launch: deps.launch, hint: deps.hint,
      zoneAt: ctx.live.camera ? (lat, lon) => ctx.live.camera!.zoneAt(lat, lon) : undefined,
      zoneReady: ctx.live.camera?.zoneReady,
      winds: new RouteWinds(apiBaseUrl, ctx.services.windCache, ctx.services.forecastScheduler.fetch),
      fresh: () => { const line = defaultLine(map); return atLaunch(map, line, deps.launch) ?? line; },
      changed: (edited = true) => { settling(); remember(planner?.points() ?? points, edited); ops.writeUrl('replace'); },
      selectFrame: deps.selectFrame, openPoint: deps.openPoint, openGlide: deps.openGlide, closePoint: deps.closePoint,
      recent: () => readRecent().flatMap(item => {
        const [encoded = '', ms] = item.split(' '), route = decodeRoute(encoded);
        if (!route || encoded === encodedNow) return [];
        const savedMs = Number(ms);
        return [{ points: route, name: deps.launch(route[0]!, RECENT_NAME_M)?.name ?? null, savedMs: Number.isFinite(savedMs) && ms ? savedMs : null }];
      }),
      setOffline: on => {
        const shown = planner?.points() ?? points;
        if (on && !routePackBounds(shown)) return;
        setOfflineRoute(on ? encodeRoute(shown) : null); routeOffline.value = on; deps.routeOffline?.(on);
      },
      retryOffline: () => deps.retryPacks?.(),
      closed: () => { close(true); ops.writeUrl('push'); deps.root.querySelector<HTMLElement>('#route-button')?.focus(); }
    }, points, !given, briefing, edits);
    remember(points);
    ctx.live.channels.push(planner);
    planner.update(ctx.intent());
    deps.opened(true);
    // The strip exists now: place the default line clear of it, before the caller writes the URL.
    if (!given) {
      // Zoomed in on a hill, there's no room for a cross-country line: the map steps out, and the line is placed
      // where it lands once the ease ends, so it grows with the map rather than moving.
      const [left, right] = [0, map.getContainer().clientWidth].map(x => map.unproject([x, 0])), widthM = distanceM({ lat: left!.lat, lon: left!.lng }, { lat: right!.lat, lon: right!.lng });
      const scale = widthM > 0 && widthM < MIN_VIEW_M ? OPEN_VIEW_M / widthM : 1;
      if (scale > 1) map.easeTo({ zoom: map.getZoom() - Math.log2(scale), bearing: 0, pitch: 0, duration: 450 });
      const line = defaultLine(map, scale); planner.replace(line); remember(line);
      // On a launch where one is in view: one Undo puts the plain line back.
      const launched = atLaunch(map, line, deps.launch, scale);
      if (launched) planner.edit(launched);
    }
    // fitBounds fires moveend synchronously and replaces the current history entry.
    if (push) ops.writeUrl('push');
    if (given && fit) settling = fitSettled(map, points, host);
  }

  /** The route on screen is the one the URL carries and the Route button reopens; the route kept offline follows `offlineAfter`. */
  function remember(points: readonly Turnpoint[], edited = false): void {
    const prev = readStored(SAVED_KEY), kept = offlineRoute();
    encodedNow = encodeRoute(points);
    writeStored(SAVED_KEY, encodedNow);
    const next = offlineAfter(kept, prev, encodedNow, edited, routePackBounds(points) !== null);
    if (next !== kept) {
      setOfflineRoute(next);
      // The pack goes with a route past one pack, and follows one edited within it.
      if (next === null) deps.routeOffline?.(false); else scheduleRouteSync();
    }
    routeOffline.value = next === encodedNow;
  }

  function close(unpin = false): void {
    settling();
    if (!planner) return;
    // The route closing joins the recent ones in ⋯.
    if (encodedNow) writeStored(RECENT_KEY, JSON.stringify(withRecent(readRecent(), encodedNow, Date.now())));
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
      if (planner) { close(true); ops.writeUrl('push'); return; }
      // The last route comes back only where the map already shows it: the button never moves the map.
      const map = ctx.live.map, kept = readStored(SAVED_KEY), last = kept ? decodeRoute(kept) : null;
      open(map && last && inView(map, last) ? last : null, { orDefault: true, push: true });
    },
    fromPoint(at) {
      const map = ctx.live.map;
      if (!map) return;
      const point: Turnpoint = {
        lat: at.lat, lon: at.lon,
        ...(at.name ? { name: at.name } : {}),
        ...(at.altitude !== undefined && Number.isFinite(at.altitude) ? { launchAltM: at.altitude } : {})
      };
      if (planner && inView(map, planner.points())) { planner.add(point); return; }
      // A route off screen (the map moved to another place) gives way to a new one here.
      if (planner) close();
      const start = map.project([point.lon, point.lat]), end = map.unproject([start.x + map.getContainer().clientWidth * 0.2, start.y]).wrap();
      open([point, shortened(point, { lat: end.lat, lon: end.lng })], { push: true });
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
      if (!push) return;
      ops.writeUrl('push');
      return () => {
        // Back or another route may already have taken over.
        if (suspended !== draft || ctx.aborted()) return;
        open(draft.points, { fit: true, briefing: draft.briefing, edits: draft.edits, push: true });
      };
    },
    restore(encoded, fit, briefing = {}, pushIfCurrent) {
      if (pushIfCurrent && !pushIfCurrent()) return;
      const push = !!pushIfCurrent;
      if (encoded === encodedNow) { planner?.restoreBriefing(briefing); return; }
      if (encoded === null) { close(); return; }
      if (encoded === suspended?.encoded) {
        open(suspended.points, { fit, briefing: { ...suspended.briefing, ...briefing }, edits: suspended.edits, push });
        return;
      }
      const points = decodeRoute(encoded);
      if (!planner) { open(points, { fit, briefing, push }); return; }
      if (points) { settling(); planner.replace(points); planner.restoreBriefing(briefing); remember(points); }
    }
  };
};

/** Whether any turnpoint of `points` is on screen. */
function inView(map: Map, points: readonly Turnpoint[]): boolean {
  const bounds = map.getBounds();
  return points.some(point => bounds.contains([point.lon, point.lat]));
}

/** Keeps `--route-strip-height` on the app, so a phone shows a tap's hint just above the strip (`app-layout.css`). */
function placeHint(root: HTMLElement): () => void {
  const strip = root.querySelector<HTMLElement>('.route-strip'), app = root.closest<HTMLElement>('.app');
  if (!strip || !app || typeof ResizeObserver !== 'function') return () => {};
  const observer = new ResizeObserver(() => app.style.setProperty('--route-strip-height', `${Math.round(strip.getBoundingClientRect().height)}px`));
  observer.observe(strip);
  return () => { observer.disconnect(); app.style.removeProperty('--route-strip-height'); };
}

/** How long a route opened from a link keeps refitting while the strip fills in. */
const SETTLE_MS = 4000;

/**
 * Fits the route now and again each time the strip changes height in the next few seconds (hour chips and the
 * profile arrive after the first fit), until the pilot moves the map or `stop` runs.
 */
function fitSettled(map: Map, points: readonly Turnpoint[], host: HTMLElement): () => void {
  fitRoute(map, points);
  if (typeof ResizeObserver !== 'function') return () => {};
  let height = host.getBoundingClientRect().height;
  const observer = new ResizeObserver(() => {
    const next = host.getBoundingClientRect().height;
    if (Math.abs(next - height) < 1) return;
    height = next; fitRoute(map, points);
  });
  const stop = () => { observer.disconnect(); clearTimeout(timer); map.off('movestart', moved); };
  const moved = (event: { originalEvent?: unknown }) => { if (event.originalEvent) stop(); };
  const timer = setTimeout(stop, SETTLE_MS);
  observer.observe(host);
  map.on('movestart', moved);
  return stop;
}

/** Fits the route between the top bar and the strip. */
function fitRoute(map: Map, points: readonly Turnpoint[]): void {
  if (points.length < 2) return;
  const lats = points.map(p => p.lat), lons = unwrapped(points).map(p => p.lon);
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
