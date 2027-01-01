import { HOUR_MS, MINUTE_MS } from '@av/contracts/time';
import { scheduleKmh } from '@av/versions/schedule';
import { batch, computed, effect, signal } from '@preact/signals';
import { render } from 'preact';
import { frameStepMs, hasNativeProfiles, outlineMeetsView, type DisplayUnits, type PinnedBuild, type RouteSampleValues } from '@av/client';
import { DEFAULT_XC_POLAR, type XcPolarId } from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';
import type { RouteEstimateResponse, SuggestedXcRoute, XcRouteMode, XcWindowMode } from '@av/contracts/xc-route';
import { solarPosition } from '@av/solar';
import type { Map } from 'maplibre-gl';
import { barbImage, createRouteEditor, windMarkPlacement } from './route-editor';
import { RouteForecast } from '@av/client/route/forecast';
import { MIN_LEG_SPEED_MPS } from '@av/contracts/route-limits';
import { cumulativeM, decodeRoute, distanceAt, etaAt, exactLaunchAltitude, nearestFrame, DEFAULT_SPEED_KMH, MIN_SPEED_KMH, MAX_SPEED_KMH, encodeRoute, MAX_ROUTE_M, MAX_TURNPOINTS, pathBetween, pointAlong, unwrapped, type SpeedMode, type Turnpoint } from '@av/client/route/model';
import { withRecent } from './route-recent';
import { departure, flightScore, planFlight, profileStart, readFlight, startHours } from '@av/client/route/hours';
import { evaluateSensitivity } from '@av/client/route/sensitivity';
import { applyHazardSpans } from '@av/client/route/hazards';
import { condition, clearedGround, conditionRuns, groundNear, hazardRuns, legWinds, warnedParentByFrame } from '@av/client/route/reading';
import { CONDITION_COLOUR, segmentColour } from './route-colour';
import { RouteWinds } from './route-winds';
import { offlineAfter, offlineRoute, routeDownload, routePackBounds, setOfflineRoute } from '../../app/pack-wiring';
import { clearStoredRoutes, routeAside } from '../../app/route-wiring';
import { glideOpen } from '../../app/exclusive-panels';
import { packsSupported } from '../packs/pack-flag';
import { apiBaseUrl, offlineFixture } from '../../app/services';
import { groundAlong, groundEnvelope, releaseGround, type GroundEnvelope } from './route-ground';
import { ROUTE_CONTROLLED_KEY, ROUTE_KEY, ROUTE_MODE_KEY, ROUTE_RECENT_KEY, ROUTE_SPEED_KEY } from '@av/versions';
import { KPH_PER_MPS, displayedWindSpeed, KNOTS_PER_MPS, quantizedBarbSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { knownHazard } from './route-verdict';
import { RouteStrip, type RouteActions, type RouteMode, type Sheet } from './route-strip';
import { arrivalCoverage, loadSection, type RouteProfile } from './route-profile';
import type { RouteBriefing, RouteHost, RoutePlanner, RoutePlannerModule } from './route-types';
import './route.css';
import { traceRoute as mark } from '../../platform/trace';
import { readStored, writeStored } from '../../platform/storage';
import { distanceM } from '../map/mercator';
import { openRouteSnowglobe, snowglobeOpen, syncRouteSnowglobe, type SnowglobeRouteState } from '../../app/snowglobe-state';
import { effectiveMapTheme } from '../map/basemap';
import { online } from '../../platform/network';
import { AIRSPACE_TAG } from '../airspace/airspace-release';

/** Wind rows: read every 250 m, up to 1 km above the highest lift. */
const WIND_STEP_M = 250, WIND_ABOVE_M = 1000;
const EDITED_KEY = 'av.route.edited', SHEET_KEY = 'av.route.sheet', STEPS = 50;
const GROUND_SAMPLES = 200;
/** The opening line and the point card's first leg stay this short however far out the map is. */
const FIRST_LEG_MAX_M = 100_000;
/** A view narrower than this opens the planner zoomed out to about the wider width. */
const MIN_VIEW_M = 15_000, OPEN_VIEW_M = 40_000;
/** A recent route takes the name of a launch this close to its start. */
const RECENT_NAME_M = 3000;

const readSpeed = (): number => { const value = Number(readStored(ROUTE_SPEED_KEY)); return value >= MIN_SPEED_KMH && value <= MAX_SPEED_KMH ? value : DEFAULT_SPEED_KMH; };
const readSpeedMode = (): SpeedMode => readStored(ROUTE_MODE_KEY) === 'ground' ? 'ground' : 'air';

const readRecent = (): string[] => {
  try { const value: unknown = JSON.parse(readStored(ROUTE_RECENT_KEY) ?? '[]'); return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []; } catch { return []; }
};

const readSheet = (): Sheet => { const value = readStored(SHEET_KEY); return value === 'peek' || value === 'full' ? value : 'half'; };
/** A leg wind under this shows no arrow. */
const CALM_MPS = 2;
/**
 * Export waits this long from the tap for ground heights: GPX and KML then go without them, while a task (.xctsk,
 * its QR code, CUP) carries every turnpoint's height or does not go.
 */
const GROUND_WAIT_MS = 1500, TASK_GROUND_WAIT_MS = 8000;

interface UndoSnapshot {
  readonly routeControlled: boolean;
  readonly points: readonly Turnpoint[];
  readonly speedKmh?: number;
  readonly speedMode?: SpeedMode;
  readonly xcPolar?: XcPolarId;
  readonly schedule: ReturnType<typeof parseSchedule>;
  readonly startMs?: number | null;
  readonly frameId?: string | null;
  readonly pick: { mode: XcRouteMode | null; source: string; applied: string | null } | null;
}

interface Edits {
  undo: UndoSnapshot[];
  sheet: Sheet;
  firstRun?: boolean;
}

const originCoordKey = (pt?: Turnpoint) => pt ? `${pt.lat},${pt.lon}|${pt.launchAltM ?? ''}` : '';
const sitePoint = (s: { readonly lat: number; readonly lon: number; readonly name?: string | null; readonly altitude?: number | null }): Turnpoint => ({
  lat: s.lat, lon: s.lon,
  ...(s.name ? { name: s.name } : {}),
  ...(s.altitude != null && Number.isFinite(s.altitude) ? { launchAltM: s.altitude } : {})
});
const parseSchedule = (pts: readonly Turnpoint[], b: RouteBriefing, fallbackRun: string | null) => {
  const legs = b.routeSpeedMode === 'ground' && b.routeLegSpeeds?.length === pts.length - 1 ? b.routeLegSpeeds.map(v => Math.max(MIN_LEG_SPEED_MPS, v / KPH_PER_MPS)) : null;
  const dwell = b.routeSpeedMode === 'ground' && (b.routeLaunchDwellS ?? 0) > 0 ? Math.round(b.routeLaunchDwellS!) : 0;
  return legs || dwell ? { legs, dwell, buildId: b.routeScheduleBuildId ?? (b.run !== undefined ? b.run : fallbackRun) } : null;
};

/** Opens the planner on `points` (at least two), drawing the route on the map and its strip into `host.root`. */
function createRoutePlanner(host: RouteHost, initial: readonly Turnpoint[], fresh = false, briefing: RouteBriefing = {}, edits?: Edits, autoSuggestOnOpen = false): RoutePlanner & { readonly routeControlled: boolean; edits(): Edits; seed(line: readonly Turnpoint[], launched: readonly Turnpoint[] | null): void } {
  const { view } = host;
  const points = signal<readonly Turnpoint[]>(initial), previewPoints = signal<readonly Turnpoint[] | null>(null), xcOpen = signal(false), speedKmh = signal(briefing.routeSpeed ?? readSpeed()), speedMode = signal<SpeedMode>(briefing.routeSpeed != null ? (briefing.routeSpeedMode ?? 'air') : readSpeedMode());
  // The search option belongs to this planner. Only the warning follows the chosen route.
  const controlled = signal<RouteEstimateResponse['controlled']>(undefined), routeControlled = signal(!!briefing.routeControlled);
  const schedule = signal(parseSchedule(initial, briefing, view.intent.peek().requestedRun ?? null));
  const firstRun = signal(edits?.firstRun ?? (fresh && readStored(EDITED_KEY) !== '1'));
  const drawing = signal(false), adding = signal(false), profile = signal<RouteProfile | null>(null), loading = signal(false);
  const ready = signal(!fresh);
  const settled = signal<{ key: string; result: RouteEstimateResponse } | null>(null);
  const suggesting = signal(false), pick = signal<UndoSnapshot['pick']>(null);
  const suggestEnabled = signal(autoSuggestOnOpen), suggestTrigger = signal(0);
  const reseedOrigin = signal<Turnpoint | null>(null);
  let pendingAutoApply = false;
  const cancelReseed = () => { pendingAutoApply = false; reseedOrigin.value = null; };
  const dropReseed = () => batch(() => { cancelReseed(); settled.value = null; suggesting.value = false; });
  const mode = signal<RouteMode>('xc');
  /** What the last read lost, and a count the pilot (or the network coming back) bumps to read again. */
  const failed = signal<'forecast' | 'terrain' | null>(null), offlineRouteDays = signal<number | null>(null), retries = signal(0);
  /** The route whose turnpoint heights a task last waited for in vain: tasks stay off until a profile brings them. */
  const heightless = signal<readonly Turnpoint[] | null>(null);
  // Terrain still supports task export when the forecast expires offline.
  const taskGround = signal<Pick<RouteProfile, 'points' | 'turnpointGround'> | null>(null);
  const taskBlocked = computed(() => {
    const p = taskGround.value;
    return heightless.value === points.value && !(p?.points === points.value && p.turnpointGround.every(Number.isFinite));
  });
  // A new route opens as the slim bar, leaving the map to the line; the grip brings up the profile.
  const sheet = signal<Sheet>(edits?.sheet ?? (fresh ? 'peek' : readSheet()));
  void loadSection().catch(() => {});
  const undo = edits?.undo ?? [], canUndo = signal(undo.length > 0);
  let forecast = new RouteForecast(host.api);
  // Narrow reads: a pan rewrites the forecast state's map centre, which must not reload the profile.
  const build = computed(() => view.forecast.value.expired ? null : view.forecast.value.build), frame = computed(() => view.forecast.value.selectedFrame);
  const waveAvailable = computed(() => { const b = build.value; return !!b && hasNativeProfiles(b); });
  // Anchor route time formatting to the route start coordinate's time zone.
  const zoneLoaded = signal(0);
  let disposed = false;
  void host.zoneReady?.then(() => { if (!disposed) zoneLoaded.value++; });
  const zoneFor = (tp: Turnpoint | undefined) => {
    void zoneLoaded.value;
    return (tp && host.zoneAt?.(tp.lat, tp.lon)) ?? { timeZone: view.forecast.value.timeZone, fallback: view.forecast.value.timeZoneFallback ?? false };
  };
  const routeKey = computed(() => encodeRoute(points.value));
  const routeZone = computed(() => zoneFor(points.value[0]));
  const timeZone = computed(() => routeZone.value.timeZone);
  const unitSystem = computed<DisplayUnits>(() => view.intent.value.units);
  const xcPolar = computed(() => view.intent.value.xcPolar ?? DEFAULT_XC_POLAR);
  const xcStart = computed<XcWindowMode>(() => view.intent.value.xcStart ?? 'day');
  const estimateCache = new globalThis.Map<string, RouteEstimateResponse>();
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
  // A linked departure stays fixed until the pilot selects another start.
  let followedMs: number | null = null, shownMs = msOf(frame.peek()), shownBuild = build.peek()?.manifest.buildId, shownRequested = briefing.validTime ?? view.intent.peek().requestedTime;
  // The first turnpoint sets daylight and XC suggestion origin identity.
  const origin = computed(() => originCoordKey(points.value[0]));
  const hours = computed(() => {
    void origin.value;
    const first = points.peek()[0];
    const lat = first?.lat ?? 0, lon = first?.lon ?? 0;
    return startHours(runFrames.value, start.value ?? '', timeZone.value, ms => solarPosition(lat, lon, ms).isDaylight, departureMs.value);
  });
  const startKey = computed(() => hours.value.hours.map(item => item.frame).join());
  const activeSchedule = computed(() => {
    const pinned = build.value, requested = schedule.value;
    const matches = !requested || (!!requested.buildId && (!pinned || requested.buildId === pinned.manifest.buildId));
    const active = matches ? requested : null;
    return {
      buildId: active?.buildId,
      legSpeeds: active?.legs ?? null,
      dwellMs: (active?.dwell ?? 0) * 1000,
      mode: matches ? speedMode.value : 'air' as const
    };
  });
  // A different selection on the same row can reuse finished flights.
  const hourRun = computed(() => ({
    key: startKey.value, points: points.value, speed: speedKmh.value,
    sched: activeSchedule.value, build: build.value, retry: retries.value
  }));
  const retryHours = signal(0);
  const hourScores = signal<{
    failed: boolean;
    run: ReturnType<typeof hourRun.peek>;
    conditions: ReturnType<typeof flightScore>['chip'][];
    frames: (readonly string[] | undefined)[];
  } | null>(null);
  const score = computed(() => {
    const p = profile.value;
    return p && (!p.pending || p.hazardSpans) ? flightScore(p, p, p.speedMps, p.speedMode ?? 'air') : null;
  });
  const shownHourConditions = computed(() => {
    const hs = hourScores.value;
    if (!hs || hs.run !== hourRun.value) return null;
    const p = profile.value, incomplete = failed.value;
    if (!p) return null;
    const warned = warnedParentByFrame(p.samples, p.parent);
    if (!warned.size && !incomplete) return hs.conditions;
    const own = profileStart(runFrames.value, hs.run.key.split(','), p.startMs);
    return hs.conditions.map((chip, i) =>
      i !== own && hs.frames[i]?.some(id => warned.has(id)) ? { condition: 'hazard' as const, hazard: true }
        : incomplete && !chip.hazard ? { condition: 'none' as const, hazard: false } : chip);
  });
  // A read owns the profile until its signal aborts. Only finished checks can drive
  // the clock, wind rows, alternative departures and sensitivity previews.
  const complete = computed(() => loading.value ? null : profile.value);
  const stepHours = computed(() => {
    const p = profile.value, frames = runFrames.value;
    const max = p ? Math.max(HOUR_MS, ...p.samples.map(s => frames.find(f => f.id === s.frame)?.stepMs ?? 0)) : HOUR_MS;
    return max > HOUR_MS ? Math.round(max / HOUR_MS) : undefined;
  });
  const canStep = (deltaMin: number) => {
    const at = departureMs.value;
    return at !== null && !!departure(runFrames.value, at + deltaMin * MINUTE_MS, timeZone.value)?.covered;
  };
  // Hour chips usually share packs. Recompute scenarios only when their evidence changes.
  const packs = computed(() => { void hourScores.value; return forecast.version; });
  const sensitivity = computed(() => {
    const p = complete.value, pinned = build.value;
    if ((mode.value === 'wave' && waveAvailable.value) || sheet.value === 'peek' || !pinned || !p) return null;
    void packs.value;
    const read = evaluateSensitivity(forecast, pinned, p, runFrames.value);
    const scenarios = failed.value ? read.map(s => s.available && !knownHazard(s.verdict) ? { id: s.id, available: false as const } : s) : read;
    if (scenarios.some(s => s.available)) mark('scenarios');
    return scenarios;
  });
  // Send must work on a weak connection: the export code loads with the planner.
  // It loads once the first profile is under way, so it never competes with it.
  const preload = () => void import('./route-export').catch(() => undefined);
  if (typeof requestIdleCallback === 'function') requestIdleCallback(preload, { timeout: 3000 }); else setTimeout(preload, 1500);

  const init = view.intent.value;
  const editor = createRouteEditor({
    map: host.map, theme: effectiveMapTheme(init.theme, init.satelliteActive), snap: host.snap,
    onPickup: () => { cancelReseed(); },
    onEdit: next => commit(next),
    onPreview: next => { previewPoints.value = next; },
    onForecast(index) {
      const point = points.peek()[index];
      if (!point) return;
      if (!followArrival(profile.peek()?.cumulative[index])) host.hint('Map time');
      host.openPoint(point);
    },
    onGlide: host.openGlide,
    onFull: full,
    onMapTap: host.closePoint
  });
  function full(): void { host.hint(`At most ${MAX_TURNPOINTS} turnpoints`); }
  /** The sheet height add mode stepped down from; null once the pilot sets a height. */
  let stepped: Sheet | null = null;

  function clearSchedule(): void {
    const last = pick.peek();
    if (last?.mode) pick.value = { ...last, mode: null };
    schedule.value = null;
  }

  function pushUndo(withTiming = false): void {
    const currentSchedule = schedule.peek();
    undo.push({
      points: points.peek(),
      schedule: currentSchedule,
      routeControlled: routeControlled.peek(),
      pick: pick.peek(),
      ...(withTiming || currentSchedule ? {
        speedKmh: speedKmh.peek(),
        speedMode: speedMode.peek(),
        xcPolar: xcPolar.peek(),
        startMs: startMs.peek(),
        frameId: frame.peek()
      } : {})
    });
    if (undo.length > STEPS) undo.shift();
    canUndo.value = true;
  }

  const stepDown = (flag: typeof drawing, run: (done: () => void) => void) => {
    if (adding.value) editor.aim(false);
    if (drawing.value) editor.draw(false);
    stepped = sheet.value;
    flag.value = true; sheet.value = 'peek';
    run(() => { flag.value = false; if (stepped !== null) sheet.value = stepped; stepped = null; });
  };
  function commit(next: readonly Turnpoint[], { edited = true, seed = false, warned = false } = {}): void {
    if (next.length < 2) return;
    const kept = next.slice(0, MAX_TURNPOINTS);
    if ((cumulativeM(kept).at(-1) ?? 0) > MAX_ROUTE_M) { host.hint(`Routes stop at ${MAX_ROUTE_M / 1000} km`); editor.setPoints(points.value); return; }
    batch(() => {
      pushUndo();
      if (!seed) {
        cancelReseed();
        clearSchedule();
        if (firstRun.peek()) writeStored(EDITED_KEY, '1');
        firstRun.value = false;
      }
      routeControlled.value = warned || (edited && routeControlled.peek() && encodeRoute(kept) === encodeRoute(points.peek()));
      points.value = kept;
    });
    host.changed(edited);
  }

  const raiseFromPeek = () => {
    if (sheet.peek() !== 'peek') return;
    const saved = readSheet();
    actions.sheet(saved === 'peek' ? 'half' : saved);
  };
  const suggestions = signal<typeof import('./route-suggestions').routeSuggestions | null>(null);
  const loadSuggestions = async () => suggestions.peek() ?? (suggestions.value = (await import('./route-suggestions')).routeSuggestions);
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
    return xc.buildSuggestQuery(pinned, ground === tp.launchAltM ? tp : { ...tp, launchAltM: ground }, ms, xcStart.value, reseed ? zoneFor(reseed) : routeZone.value, runFrames.value, xcPolar.value, controlled.value);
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
    if (!startOrigin || !xc || !saved) return;
    if (Date.parse(build.peek()!.manifest.expiresAt) <= Date.now()) { dropReseed(); return; }
    const { points: nextPts, taskSpeed, legSpeeds, dwellS, startMs: nextMs } = xc.unpackSuggestedRoute(route, startOrigin);
    if ((cumulativeM(nextPts).at(-1) ?? 0) > MAX_ROUTE_M) {
      if (reseedOrigin.peek()) dropReseed();
      host.hint(`Routes stop at ${MAX_ROUTE_M / 1000} km`);
      return;
    }
    batch(() => {
      pushUndo(true);
      speedFor = taskSpeed;
      speedKmh.value = taskSpeed;
      speedMode.value = 'ground';
      schedule.value = legSpeeds || dwellS ? { legs: legSpeeds, dwell: dwellS, buildId: build.peek()?.manifest.buildId ?? null } : null;
      if (Number.isFinite(nextMs)) {
        startMs.value = nextMs;
        followedMs = msOf(route.startFrame);
        host.selectFrame(route.startFrame);
      }
      points.value = nextPts;
      routeControlled.value = !!saved.result.controlled;
      reseedOrigin.value = null;
      pick.value = { mode: route.mode, source: saved.key, applied: queryKey.peek() };
      raiseFromPeek();
    });
    fitRoute(host.map, nextPts);
    host.changed(true);
  }

  /** The flag and the profile use the same flight clock, before opening a point suspends the planner. */
  function followArrival(atM: number | undefined, scenario?: string | null): boolean {
    const p = complete.peek();
    if (!p || atM === undefined || (mode.peek() === 'wave' && waveAvailable.peek())) return false;
    let at = scenario;
    if (at === undefined) {
      if (atM > 0 && arrivalCoverage(p, failed.peek() === 'forecast').unknownEnd) return false;
      const eta = atM === 0 ? p.startMs : etaAt(p.samples, atM, p.speedSpans, p.startMs, p.blockedAtM, p.launchDwellMs);
      at = eta === null ? null : nearestFrame(runFrames.peek(), eta);
    }
    if (!at) return false;
    if (at !== frame.peek()) { followedMs = msOf(at); host.selectFrame(at); }
    return true;
  }

  let scrubAt: number | null = null, scenarioFrame: string | null | undefined, scrubFrame = 0;
  const actions: RouteActions = {
    undo() {
      cancelReseed();
      const last = undo.pop();
      if (!last) { canUndo.value = false; return; }
      batch(() => {
        canUndo.value = undo.length > 0;
        if (last.speedKmh !== undefined) speedFor = speedKmh.value = last.speedKmh;
        if (last.speedMode !== undefined) speedMode.value = last.speedMode;
        if (last.xcPolar && last.xcPolar !== xcPolar.peek()) host.setXc({ xcPolar: last.xcPolar }, 'undo');
        schedule.value = last.schedule;
        routeControlled.value = last.routeControlled;
        pick.value = last.pick;
        if (last.startMs !== undefined) startMs.value = last.startMs;
        if (last.frameId) {
          followedMs = msOf(last.frameId);
          host.selectFrame(last.frameId);
        }
        points.value = last.points;
      });
      host.changed();
    },
    add() {
      cancelReseed();
      if (adding.value) { editor.aim(false); return; }
      // The aim needs the map: the sheet steps down while adding and comes back after.
      stepDown(adding, done => editor.aim(true, done));
    },
    draw() {
      cancelReseed();
      if (drawing.value) { editor.draw(false); return; }
      // Drawing needs the map: collapse the sheet and XC card while drawing and restore the sheet once done.
      xcOpen.value = false;
      stepDown(drawing, done => editor.draw(true, done));
    },
    closeLoop() { const p = points.value; if (p.length >= MAX_TURNPOINTS) full(); else if (p.length >= 2) commit([...p, p[0]!]); },
    reverse() { commit([...points.value].reverse()); },
    clear() { editor.cancel(); commit(host.fresh(), { edited: false }); },
    recent: host.recent,
    openRecent({ points: route, routeControlled: warned }) {
      commit(route, { edited: false, warned });
      fitRoute(host.map, route);
      host.jumped?.(route[0]!);
    },
    fit() { cancelReseed(); fitRoute(host.map, points.value); },
    sheet(next: Sheet) {
      sheet.value = next; stepped = null;
      writeStored(SHEET_KEY, next);
    },
    mode(next: RouteMode) {
      const openNow = sheet.peek() !== 'peek', same = mode.peek() === next;
      mode.value = next;
      if (!openNow) raiseFromPeek();
      else if (same) actions.sheet('peek');
    },
    speed(kmh: number) {
      cancelReseed();
      const clamped = Math.max(MIN_SPEED_KMH, Math.min(MAX_SPEED_KMH, Math.round(kmh * 10) / 10));
      batch(() => { clearSchedule(); speedKmh.value = clamped; });
      writeStored(ROUTE_SPEED_KEY, String(clamped));
      host.changed();
    },
    polar(id: XcPolarId) {
      cancelReseed();
      if (id === xcPolar.peek()) return;
      batch(() => { clearSchedule(); suggestEnabled.value = true; host.setXc({ xcPolar: id }); });
    },
    xcStart(next: XcWindowMode) {
      cancelReseed();
      if (next === xcStart.peek()) return;
      batch(() => { clearSchedule(); suggestEnabled.value = true; host.setXc({ xcStart: next }); });
    },
    toggleControlled() {
      cancelReseed();
      batch(() => {
        controlled.value = controlled.peek() ? undefined : 'include';
        suggestEnabled.value = true;
        pick.value = null;
      });
    },
    speedMode(nextMode: SpeedMode) {
      if (nextMode === speedMode.peek() && !schedule.peek()) return;
      cancelReseed();
      batch(() => { clearSchedule(); speedMode.value = nextMode; });
      writeStored(ROUTE_MODE_KEY, nextMode);
      host.changed();
    },
    scrub(atM, selected) {
      // One map update per frame however fast the finger moves.
      scrubAt = atM; scenarioFrame = selected;
      if (scrubFrame) return;
      scrubFrame = requestAnimationFrame(() => {
        scrubFrame = 0;
        const p = points.value, ready = complete.peek();
        if (!snowglobeOpen.peek()) editor.setCursor(scrubAt === null || p.length < 2 ? null : pointAlong(p, ready?.cumulative ?? cumulativeM(p), scrubAt));
        if (scrubAt !== null) followArrival(scrubAt, scenarioFrame);
      });
    },
    close() { host.closed(); },
    retry() { if (!loading.peek()) retries.value++; },
    hint: host.hint,
    shareUrl: host.shareUrl,
    share: host.share,
    setOffline: host.setOffline,
    retryOffline: host.retryOffline,
    // The new start's own frame: the cursor stays off until the pilot scrubs.
    startAt(id: string) {
      cancelReseed();
      const ms = msOf(id);
      if (ms === null) return;
      if (ms === startMs.peek()) retryMissing();
      else batch(() => { clearSchedule(); startMs.value = ms; });
      host.selectFrame(id); host.changed();
    },
    stepStart(deltaMin: number) {
      cancelReseed();
      const currentMs = departureMs.peek() ?? startMs.peek();
      if (currentMs === null) return;
      const next = departure(runFrames.peek(), currentMs + deltaMin * MINUTE_MS, timeZone.peek());
      if (!next?.covered) return;
      batch(() => { if (next.ms !== startMs.peek()) clearSchedule(); startMs.value = next.ms; });
      followedMs = msOf(next.frame);
      host.selectFrame(next.frame);
      host.changed();
    },
    // Explicit pilot confirmation of a date shift when the asked start is outside the selected model's horizon.
    shiftDeparture(ms: number, id: string) {
      cancelReseed();
      if (!build.peek()) return;
      batch(() => { if (ms !== startMs.peek()) clearSchedule(); startMs.value = ms; });
      followedMs = msOf(id); host.selectFrame(id); host.changed();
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
    async waypoints(task) {
      const p = points.peek(), saved = taskGround.peek();
      const held = saved?.points === p ? saved.turnpointGround : null;
      const waitMs = task && online.peek() ? TASK_GROUND_WAIT_MS : GROUND_WAIT_MS;
      const [{ waypoints }, read] = await Promise.all([
        import('./route-export'),
        held && (!task || held.every(Number.isFinite)) ? null : groundAlong(p, AbortSignal.timeout(waitMs)).catch(() => null)
      ]);
      if (points.peek() !== p) return undefined;
      const latest = taskGround.peek();
      const ground = latest?.points === p ? latest.turnpointGround : held;
      const heights = p.map((_, i) => Number.isFinite(ground?.[i]) ? ground![i]! : read?.[i] ?? NaN);
      const out = waypoints(p, heights, { launch: host.launch, launchName: host.launchName });
      if (task && out.some(point => point.altM === null)) { heightless.value = p; return null; }
      return out;
    }
  };

  // The map follows the route; the profile follows the route, speed, build and start hour.
  const stopEditor = effect(() => { editor.setPoints(points.value); });
  // The line wears the forecast once it matches the route on screen: each stretch's condition and each leg's wind.
  const stopReading = effect(() => {
    const p = profile.value, units = unitSystem.value;
    if (!p) { editor.setReading([]); return; }
    const length = p.cumulative.at(-1) ?? 0, ground = clearedGround(p, p.samples.map(sample => sample.atM));
    // The line in the Windgram's climb colours; no lift a grey dash, a hazard red dashes over the climb. Climb needs no
    // ground: a covered stretch keeps its colour where the ground is unknown.
    const lineValues = applyHazardSpans(p.samples, p.values, length, p.hazardSpans);
    const climb = conditionRuns(p.samples, lineValues.map((value, i) => segmentColour(value, condition(value, ground[i]!))), length);
    const hazard = hazardRuns(p.samples, p.values, length, p.hazardSpans, p.parent);
    const lineFeat = (s: number, e: number, properties: GeoJSON.GeoJsonProperties): GeoJSON.Feature => ({
      type: 'Feature', properties, geometry: { type: 'LineString', coordinates: pathBetween(p.points, p.cumulative, s, e) }
    });
    const ptFeat = (lon: number, lat: number, properties: GeoJSON.GeoJsonProperties): GeoJSON.Feature => ({
      type: 'Feature', properties, geometry: { type: 'Point', coordinates: [lon, lat] }
    });
    const features: GeoJSON.Feature[] = [
      ...climb.flatMap(([start, end, colour]) => colour === 'none' ? [] : [lineFeat(start, end, { colour, dash: colour === CONDITION_COLOUR.nolift })]),
      ...hazard.map(([start, end]) => lineFeat(start, end, { dash: true, over: true }))
    ];
    p.legs.forEach((leg, i) => {
      if (leg.towardDeg === null || leg.speedMps === null || leg.speedMps < CALM_MPS) return;
      const at = pointAlong(p.points, p.cumulative, p.cumulative[i]! + (p.cumulative[i + 1]! - p.cumulative[i]!) / 4);
      features.push(ptFeat(at.lon, at.lat, { ...windMarkPlacement(p.points[i]!, p.points[i + 1]!, leg.towardDeg), label: `${displayedWindSpeed(leg.speedMps, units) ?? 0} ${windSpeedUnitLabel(units)}` }));
    });
    p.samples.forEach((sample, i) => {
      const value = p.values[i], kt = value?.windMps == null ? NaN : quantizedBarbSpeed(value.windMps * KNOTS_PER_MPS), south = sample.lat < 0;
      if (!value || value.windFromDeg === null || !(kt > 0)) return;
      features.push(ptFeat(sample.lon, sample.lat, { barb: barbImage(kt, south), kt, south, from: value.windFromDeg }));
    });
    editor.setReading(features);
  });
  const winds = signal<RouteProfile['winds']>();
  const chart = computed(() => {
    const p = profile.value;
    if (!p || p.points !== points.value) return null;
    return winds.value ? { ...p, winds: winds.value } : p;
  });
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
    const p = complete.peek(), along = p ? distanceAt(p.samples, validMs, p.speedSpans, p.startMs, p.launchDwellMs) : null;
    if (mode.peek() === 'wave' || along === null || startMs.peek() === null) {
      cancelReseed();
      batch(() => {
        if (validMs !== startMs.peek()) clearSchedule();
        startMs.value = validMs;
      });
      host.changed();
      return;
    }
    editor.setCursor(pointAlong(p!.points, p!.cumulative, along));
  });
  const stopProfile = effect(() => {
    if (!ready.value) return;
    const p = points.value, speed = speedKmh.value, sched = activeSchedule.value, pinned = build.value, at = start.value, departure = departureMs.value, slowed = speed !== speedFor;
    void retries.value;
    speedFor = speed;
    // Clear the previous route synchronously, including during speed debounce.
    profile.value = null;
    failed.value = null;
    offlineRouteDays.value = null;
    winds.value = undefined;
    scrubAt = null;
    editor.setCursor(null);
    if (!pinned || !at || departure === null) { loading.value = false; return; }
    loading.value = true;
    mark('edit');
    const controller = new AbortController();
    const run = () => void load(p, speed, sched.mode, sched.legSpeeds, sched.dwellMs, pinned, departure, controller.signal);
    const timer = slowed ? setTimeout(run, 250) : undefined;
    if (!slowed) run();
    return () => { clearTimeout(timer); controller.abort(); };
  });

  // A running 3D view keeps its last complete route during a recheck.
  const globe = computed<SnowglobeRouteState | null>(() => {
    if (offlineFixture || loading.value) return null;
    const line = points.value, p = chart.value;
    if (line.length < 2 || p?.pending || (!p && profile.value)) return null;
    return {
      points: line, cumulative: p?.cumulative, startMs: p?.startMs, speedMps: p?.speedMps ?? speedKmh.value / KPH_PER_MPS,
      profile: p, timeZone: timeZone.value, failed: failed.value,
      scrub: (atM, timeMs) => actions.scrub(atM, timeMs == null ? timeMs : nearestFrame(runFrames.peek(), timeMs))
    };
  });
  const stopGlobe = effect(() => { if (globe.value) syncRouteSnowglobe(globe.value); });
  const open3D = () => {
    const route = globe.peek();
    if (route) openRouteSnowglobe(route);
  };

  const stopWinds = effect(() => {
    const p = complete.value;
    // The 3D view draws the winds aloft, whatever the sheet shows.
    if (!p || (sheet.value === 'peek' && !snowglobeOpen.value) || winds.peek()) return;
    const ctrl = new AbortController();
    void readWinds(p, build.peek()!, ctrl.signal);
    return () => ctrl.abort();
  });
  const stopHours = effect(() => {
    const p = complete.value;
    if (!p || sheet.value === 'peek') return;
    const run = hourRun.value, { build: pinned, key } = run;
    if (!pinned || !key) return;
    const starts = key.split(','), frames = runFrames.peek();
    void retryHours.value;
    let incomplete = !!failed.peek();
    const previous = hourScores.peek(), reuse = previous?.run === run && !previous.failed && !incomplete;
    const conditions = reuse ? previous.conditions.slice() : [];
    const flightFrames = reuse ? previous.frames.slice() : [];
    const sampleFrames = (samples: readonly { readonly frame: string | null; readonly etaMs: number }[]) =>
      [...new Set(samples.flatMap(s => (s.frame && Number.isFinite(s.etaMs) ? [s.frame] : [])))];
    const own = profileStart(frames, starts, p.startMs);
    if (own >= 0) {
      conditions[own] = score.peek()!.chip;
      flightFrames[own] = sampleFrames(p.samples);
    }
    const held = new Set<string>(), lost = new Set<string>();
    const publish = () => {
      hourScores.value = { run, conditions: conditions.slice(), frames: flightFrames.slice(), failed: incomplete || lost.size > 0 };
    };
    publish();
    const hourController = new AbortController(), { signal } = hourController;
    // One background flight at a time, sharing loaded packs across the day.
    const remaining = async () => {
      for (const [i, id] of starts.entries()) {
        if (conditions[i]) continue;
        await new Promise(requestAnimationFrame);
        if (signal.aborted) return;
        try {
          const mode = p.speedMode ?? 'air';
          const plan = planFlight(pinned, p.points, frames, msOf(id)!, p.speedMps, mode, p.scheduledLegSpeedsMps, p.launchDwellMs);
          const flight = await readFlight(forecast, pinned, p.points, plan, signal, lost, undefined, held);
          if (signal.aborted) return;
          conditions[i] = flightScore(p, flight, p.speedMps, mode).chip;
          flightFrames[i] = sampleFrames(flight.samples);
        } catch {
          if (signal.aborted) return;
          incomplete = true;
          conditions[i] = { condition: 'none', hazard: false };
        }
        publish();
      }
      mark('hours');
    };
    // Animation frames can stay suspended after the row closes.
    const release = () => { forecast.release(held); held.clear(); };
    void remaining().finally(() => {
      const loaded = forecast.version;
      release();
      if (!signal.aborted && loaded !== forecast.version) publish();
    });
    return () => { hourController.abort(); release(); };
  });

  async function load(p: readonly Turnpoint[], speed: number, mode: SpeedMode, legSpeeds: readonly number[] | null, dwellMs: number, build: PinnedBuild, departure: number, signal: AbortSignal): Promise<void> {
    const frames = runFrames.peek();
    const speedMps = speed / KPH_PER_MPS;
    const plan = planFlight(build, p, frames, departure, speedMps, mode, legSpeeds ?? undefined, dwellMs || undefined);
    const cumulative = cumulativeM(p), length = cumulative.at(-1) ?? 0;
    const groundAt = Array.from({ length: GROUND_SAMPLES }, (_, i) => length * (i / (GROUND_SAMPLES - 1)));
    const base = {
      points: p, cumulative, startMs: departure, speedMps, speedMode: mode,
      ...(legSpeeds ? { scheduledLegSpeedsMps: legSpeeds } : {}),
      ...(dwellMs > 0 ? { launchDwellMs: dwellMs } : {}),
      buildId: build.manifest.buildId, groundAt
    };
    const still = plan.samples, lost = new Set<string>();
    // Paint the latest columns once a frame. Unknown terrain never supplies a clearance or ETA.
    const empty = new Float32Array(groundAt.length).fill(NaN);
    let terrain: ReturnType<typeof grounds> = { approach: undefined, ground: empty, groundLow: empty, groundMid: empty, turnpointGround: p.map(() => NaN) };
    let flight: Awaited<ReturnType<typeof readFlight>> | undefined;
    let values: readonly (RouteSampleValues | null)[] = still.map(() => null), done: ReadonlySet<number> = new Set();
    let queued = false, partial = true;
    const fill = () => {
      if (queued || !partial) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        if (!partial || signal.aborted) return;
        const pending = new Set(flight ? [] : still.map((_, i) => i).filter(i => !done.has(i)));
        const columns = flight ?? { samples: still, values, legs: legWinds(p, still, values), legSpeedMps: [] };
        profile.value = { ...base, ...columns, ...terrain, pending };
      });
    };
    try {
      fill();
      const [read, heights] = await Promise.all([
        readFlight(forecast, build, p, plan, signal, lost, (part, settled) => {
          values = part;
          done = settled;
          fill();
        }).then(result => {
          signal.throwIfAborted();
          flight = result;
          mark('hazards');
          fill();
          return result;
        }),
        groundEnvelope(p, cumulative, groundAt, signal).then(heights => {
          signal.throwIfAborted();
          terrain = grounds(heights);
          taskGround.value = { points: p, turnpointGround: terrain.turnpointGround };
          mark('terrain');
          fill();
          return heights;
        })
      ]);
      if (signal.aborted) return;
      partial = false;
      const made: RouteProfile = { ...base, ...read, ...terrain };
      failed.value = lost.size ? 'forecast' : heights.failed ? 'terrain' : null;
      profile.value = made;
      mark('profile');
      if (lost.size && (!online.peek() || build.fromDevice)) {
        const endMs = Math.max(departure, ...read.samples.map(s => Number.isFinite(s.etaMs) ? s.etaMs : 0));
        const d = await import('@av/packs/parent').then(m => m.heldRouteHorizon(build.manifest.buildId, p, departure, endMs)).catch(() => null);
        if (!signal.aborted && d !== null) offlineRouteDays.value = d;
      }
      if (build.manifest.source?.forcingModel) await readWarnings(made, build, signal);
      if (!signal.aborted) mark(failed.peek() || read.crossedChecksIncomplete || profile.peek()?.parent?.some(r => r.state === 'unknown') ? 'incomplete' : 'checked');
    } catch {
      if (!signal.aborted) {
        failed.value = 'forecast';
        mark('incomplete');
        if (profile.peek()?.pending) profile.value = null;
      }
    } finally {
      partial = false;
      if (!signal.aborted) loading.value = false;
    }
  }

  async function readWarnings(made: RouteProfile, build: PinnedBuild, signal: AbortSignal) {
    const { readParent } = await import('@av/client/route/parent');
    const times = new globalThis.Map(build.manifest.frames.map(frame => [frame.id, Date.parse(frame.validTime)]));
    const points = made.samples.map(({ lat, lon, frame, etaMs }) =>
      ({ lat, lon, validMs: frame && Number.isFinite(etaMs) ? times.get(frame) ?? NaN : NaN }));
    const show = (parent: NonNullable<RouteProfile['parent']>) => {
      if (!signal.aborted && parent.length) profile.value = { ...made, parent };
    };
    const retry = () => { if (!signal.aborted) failed.value = 'forecast'; };
    const parent = await readParent(host.api, build, points, signal, remaining => {
      if (signal.aborted) return;
      loading.value = true;
      show(remaining);
      void readWarnings(made, build, signal)
        .catch(retry)
        .finally(() => { if (!signal.aborted) loading.value = false; });
    }, (...held) => import('@av/packs/parent').then(m => m.fromPack(apiBaseUrl)(...held)), retry);
    show(parent);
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
      const rows = await host.winds.read(build, made.samples, atM => groundNear(made.groundAt, made.groundMid, atM), heights, signal);
      if (!signal.aborted && rows.length) { winds.value = rows; mark('winds'); }
    } catch { /* the chart keeps its boundary-layer barbs */ }
  }

  let requested = 0;
  const SUGGEST_FAIL = "Couldn't suggest a route";
  const stopSuggest = effect(() => {
    const xc = suggestions.value, trigger = suggestTrigger.value;
    if (!xc && suggestOrigin.value) {
      suggesting.value = true;
      void loadSuggestions().catch(() => {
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
        estimateCache.delete(reqKey); estimateCache.set(reqKey, cached);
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
      estimateCache.delete(reqKey); estimateCache.set(reqKey, result);
      if (estimateCache.size > 12) estimateCache.delete(estimateCache.keys().next().value!);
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
  const fai = signal<ReturnType<typeof import('./route-xc-card').installXc> | null>(null);
  void import('./route-xc-card').then(mod => {
    if (!disposed) fai.value = mod.installXc(editor, points, previewPoints, complete, failed, view, flown, loading, speedKmh, stepHours, xcOpen, etaAt, arrivalCoverage);
  }, () => {});

  const Strip = () => {
    const intent = view.intent.value, Xc = fai.value;
    return (
      <>
        <RouteStrip
          points={points.value} profile={chart.value} verdict={score.value?.shown ?? null} taskBlocked={taskBlocked.value} loading={loading.value} speedKmh={speedKmh.value} speedMode={activeSchedule.value.mode} sheet={sheet.value}
          units={unitSystem.value} theme={intent.windgramTheme} airspace={AIRSPACE_TAG !== '' && intent.airspaceVisible} timeZone={timeZone.value} timeZoneFallback={routeZone.value.fallback}
          drawing={drawing.value} adding={adding.value} firstRun={firstRun.value} canUndo={canUndo.value} actions={actions}
          on3D={offlineFixture ? undefined : globe.value && open3D}
          controlled={!!controlled.value} routeControlled={routeControlled.value}
          xc={suggestions.value} estimate={estimate.value} suggesting={suggesting.value}
          suggestedMode={pick.value?.applied === queryKey.value ? pick.value?.mode : null} xcPolar={xcPolar.value} xcStart={xcStart.value}
          taskHeights={taskGround.value?.points === points.value ? taskGround.value.turnpointGround : undefined}
          hours={hours.value} selectedFrame={msOf(start.value) === departureMs.value ? start.value : null} hourConditions={shownHourConditions.value}
          sensitivity={sensitivity.value} canStepEarlier={canStep(-15)} canStepLater={canStep(15)}
          hoursStale={!complete.value} expired={view.forecast.value.expired}
          outOfHorizon={flown.value && !flown.value.covered ? flown.value : null}
          mode={waveAvailable.value ? mode.value : 'xc'} waveAvailable={waveAvailable.value}
          wave={waveAvailable.value ? { build: build.value, frameId: frame.value ?? start.value, baseUrl: apiBaseUrl } : undefined}
          {...routeDownload(routeKey.value)} offlineSupported={packsSupported()} packable={routePackBounds(points.value) !== null} failed={failed.value}
          fromDevice={!!build.value?.fromDevice} offlineRouteDays={offlineRouteDays.value} stepHours={stepHours.value}
        />
        {Xc ? <Xc /> : null}
      </>
    );
  };
  render(<Strip />, host.root);
  const stopStripHeight = publishStripHeight(host.root);
  // A read that lost tiles reads again once the network is back or the page is shown again.
  let wasOnline = online.peek();
  function retryMissing() {
    if (failed.peek()) actions.retry();
    else if (hourScores.peek()?.failed) retryHours.value++;
  }
  const stopNetwork = effect(() => { const on = online.value; if (on && !wasOnline) retryMissing(); wasOnline = on; });
  const shown = () => { if (document.visibilityState === 'visible' && navigator.onLine !== false) retryMissing(); };
  document.addEventListener('visibilitychange', shown);
  const onMoveEnd = () => { if (reseedOrigin.peek() && inView(host.map, points.peek())) cancelReseed(); };
  host.map.on('moveend', onMoveEnd);

  const resetPoints = (next: readonly Turnpoint[], clearFirstRun: boolean) => {
    if (next.length < 2) return;
    cancelReseed();
    undo.length = 0; canUndo.value = false;
    if (clearFirstRun) firstRun.value = false;
    clearSchedule();
    editor.select(null);
    points.value = next;
  };
  return {
    points: () => points.value,
    get routeControlled() { return routeControlled.peek(); },
    edits: () => ({ undo, sheet: stepped ?? sheet.peek(), firstRun: firstRun.peek() }),
    seed(line, launched) {
      batch(() => {
        resetPoints(line, false);
        if (launched) commit(launched, { seed: true });
        ready.value = true;
      });
    },
    briefing: () => {
      const at = startMs.peek(), spd = speedKmh.peek(), sched = activeSchedule.peek();
      const legs = sched.mode === 'ground' ? sched.legSpeeds : null, dwellS = sched.mode === 'ground' ? Math.round(sched.dwellMs / 1000) : 0;
      const hasLegs = legs?.length === points.peek().length - 1 && (dwellS > 0 || legs.some(v => Math.abs(v * KPH_PER_MPS - spd) > 0.05));
      return {
        ...(routeControlled.peek() ? { routeControlled: true } : {}),
        routeAt: at === null ? null : new Date(at).toISOString(),
        routeSpeed: spd,
        routeSpeedMode: sched.mode,
        ...(hasLegs ? { routeLegSpeeds: legs!.map(scheduleKmh) } : {}),
        ...(dwellS > 0 ? { routeLaunchDwellS: dwellS } : {}),
        ...(sched.buildId && (hasLegs || dwellS > 0) ? { routeScheduleBuildId: sched.buildId } : {})
      };
    },
    restoreBriefing(briefing) {
      cancelReseed();
      shownMs = msOf(frame.peek()); shownBuild = build.peek()?.manifest.buildId; shownRequested = briefing.validTime ?? view.intent.peek().requestedTime;
      batch(() => {
        controlled.value = undefined;
        pick.value = null;
        routeControlled.value = !!briefing.routeControlled;
        if (briefing.routeAt) startMs.value = Date.parse(briefing.routeAt);
        if (briefing.routeSpeed != null) {
          speedFor = speedKmh.value = briefing.routeSpeed;
          speedMode.value = briefing.routeSpeedMode ?? 'air';
        }
        schedule.value = parseSchedule(points.peek(), briefing, view.intent.peek().requestedRun ?? null);
      });
    },
    add(point) {
      if (points.value.length >= MAX_TURNPOINTS) { full(); return; }
      commit([...points.value, point]);
    },
    replace(next) { resetPoints(next, true); },
    edit: next => commit(next),
    escape() {
      if (editor.cancel()) return true;
      if (editor.selected !== null) { editor.select(null); return true; }
      if (xcOpen.value) { xcOpen.value = false; return true; }
      return false;
    },
    key(event) {
      if ((event.target as HTMLElement | null)?.matches?.('input, select, textarea, [contenteditable]')) return false;
      if ((event.ctrlKey || event.metaKey) && !event.shiftKey && event.key.toLowerCase() === 'z') { actions.undo(); return true; }
      if ((event.key === 'Delete' || event.key === 'Backspace') && editor.selected !== null) { editor.remove(editor.selected); return true; }
      return false;
    },
    update: viewState => editor.update(viewState),
    clear() {
      if (!view.forecast.peek().expired) return;
      forecast.dispose();
      forecast = new RouteForecast(host.api);
      hourScores.value = null;
    },
    destroy() {
      disposed = true;
      cancelAnimationFrame(scrubFrame);
      stopGlobe(); syncRouteSnowglobe(null);
      stopEditor(); stopReading(); stopFollow(); stopProfile(); stopWinds(); stopHours(); stopSuggest(); stopStripHeight(); stopNetwork();
      document.removeEventListener('visibilitychange', shown);
      host.map.off('moveend', onMoveEnd);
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
  return [sitePoint(site), shortened(site, { lat: site.lat + (b.lat - a.lat), lon: site.lon + dLon })];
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
    fit?: boolean; orDefault?: boolean; briefing?: RouteBriefing; edits?: Edits; push?: boolean; autoSuggest?: boolean
  }): ReturnType<typeof createRoutePlanner> | null {
    const map = ctx.live.map, host = deps.root.querySelector<HTMLElement>('#route-host');
    if (!map || !host || planner || ctx.aborted() || (!given && !orDefault)) return null;
    suspended = null;
    closed = null;
    const points = given ?? defaultLine(map);
    if (!given) placed.add(encodeRoute(points));
    planner = createRoutePlanner({
      map, root: host, view: ctx.store.view, api: ctx.services.api, request: ctx.services.mapSource?.request,
      snap: deps.snap, launch: deps.launch, hint: deps.hint,
      launchName: at => ctx.live.sites?.launchAt(at)?.name,
      zoneAt: ctx.live.camera ? (lat, lon) => ctx.live.camera!.zoneAt(lat, lon) : undefined,
      zoneReady: ctx.live.camera?.zoneReady,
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
      retryOffline: () => deps.retryPacks?.(),
      closed: () => { close(true); ops.writeUrl('replace'); deps.root.querySelector<HTMLElement>('#route-button')?.focus(); }
    }, points, !given, briefing, edits, autoSuggest ?? !given);
    remember(points);
    ctx.live.channels.push(planner);
    planner.update(ctx.intent());
    deps.opened(true);
    // Push before seeding or fitBounds, whose changed/moveend callbacks replace the current history entry.
    if (push) ops.writeUrl('push');
    if (!given) {
      // Zoomed in on a hill, there's no room for a cross-country line: the map steps out, and the line is placed
      // where it lands once the ease ends, so it grows in place with the map.
      const [left, right] = [0, map.getContainer().clientWidth].map(x => map.unproject([x, 0])), widthM = distanceM({ lat: left!.lat, lon: left!.lng }, { lat: right!.lat, lon: right!.lng });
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
    const before = encodedNow, stored = readStored(ROUTE_KEY), kept = offlineRoute();
    encodedNow = encodeRoute(points);
    if (placed.has(encodedNow)) return;
    if (stored && stored !== encodedNow && !(edited && before === stored)) {
      addRecent(stored, readStored(ROUTE_CONTROLLED_KEY) === stored);
      wrote = null;
    }
    rememberWarning();
    writeStored(ROUTE_KEY, encodedNow);
    const next = offlineAfter(kept, before, encodedNow, edited, routePackBounds(points) !== null);
    if (next !== kept && setOfflineRoute(next, deps.hint)) {
      // The pack goes with a route past one pack, and follows one edited within it.
      if (next === null) deps.routeOffline?.(false); else scheduleRouteSync();
    }
  }

  function rememberWarning(): void {
    if (encodedNow && !placed.has(encodedNow)) writeStored(ROUTE_CONTROLLED_KEY, planner?.routeControlled ? encodedNow : null);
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
      const last = resume?.points ?? (kept ? decodeRoute(kept) : null);
      const shown = map && last && inView(map, last) ? last : null;
      const briefing = shown && resume
        ? resume.requestedTime === ctx.intent().requestedTime ? resume.briefing : { ...resume.briefing, routeAt: null }
        : shown && kept && readStored(ROUTE_CONTROLLED_KEY) === kept ? { routeControlled: true } : undefined;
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
      const keep = !!planner || (suspended !== null && (routeAside.peek() || glideOpen.peek()));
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
      return () => {
        // Back or another route may already have taken over.
        if (suspended !== draft || ctx.aborted()) return;
        open(draft.points, { fit: true, briefing: draft.briefing, edits: draft.edits, push: false });
        ops.writeUrl('replace');
      };
    },
    restore(encoded, fit, briefing = {}, pushIfCurrent) {
      if (pushIfCurrent && !pushIfCurrent()) return;
      const push = !!pushIfCurrent;
      if (encoded === encodedNow && planner) {
        planner.restoreBriefing(briefing);
        rememberWarning();
        return;
      }
      // Back records the route; the page's teardown does not.
      if (encoded === null) { close(false, !ctx.aborted()); return; }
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
      if (points) { settling(); batch(() => { planner!.replace(points); planner!.restoreBriefing(briefing); }); remember(points); }
    }
  };
};

/** Whether any part of the drawn route is on screen, on any world copy. */
function inView(map: Map, points: readonly Turnpoint[]): boolean {
  const b = map.getBounds();
  return outlineMeetsView([unwrapped(points)], { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() });
}

/** Keeps `--route-strip-height` on the app, so the map tools and the wind column stand just above the sheet (`shell.css`). */
function publishStripHeight(root: HTMLElement): () => void {
  const strip = root.querySelector<HTMLElement>('.route-strip'), app = root.closest<HTMLElement>('.app');
  if (!strip || !app || typeof ResizeObserver !== 'function') return () => {};
  const observer = new ResizeObserver(() => app.style.setProperty('--route-strip-height', `${Math.round(strip.getBoundingClientRect().height)}px`));
  observer.observe(strip);
  return () => { observer.disconnect(); app.style.removeProperty('--route-strip-height'); };
}

/** How long a route opened from a link keeps refitting while the strip fills in. */
const SETTLE_MS = 4000;

function routePad(map: Map) {
  const box = map.getContainer().getBoundingClientRect(), f = freeArea(map);
  return { box, top: f.top + 40, left: f.left + 40, bottom: Math.max(60, box.height - f.bottom + 24), right: Math.max(72, box.width - f.right + 40) };
}

/** Whether every turnpoint of `points` already sits inside the padded free area. */
function inFreeArea(map: Map, points: readonly Turnpoint[]): boolean {
  if (!inView(map, points)) return false;
  const { box, left, top, right: padR, bottom: padB } = routePad(map);
  const right = box.width - padR, bottom = box.height - padB;
  return left < right && top < bottom && points.every(point => {
    const p = map.project([point.lon, point.lat]);
    return p.x >= left && p.x <= right && p.y >= top && p.y <= bottom;
  });
}

/**
 * Fits the route now and again each time the strip changes height in the next few seconds (hour chips and the
 * profile arrive after the first fit), until the pilot moves the map or `stop` runs.
 */
function fitSettled(map: Map, points: readonly Turnpoint[], host: HTMLElement, handoff = false): () => void {
  const maxZoom = handoff ? map.getZoom() : 12;
  const ensure = () => { if (!handoff || !inFreeArea(map, points)) fitRoute(map, points, maxZoom); };
  ensure();
  if (typeof ResizeObserver !== 'function') return () => {};
  let height = host.getBoundingClientRect().height;
  const observer = new ResizeObserver(() => {
    const next = host.getBoundingClientRect().height;
    if (Math.abs(next - height) < 1) return;
    height = next; ensure();
  });
  const stop = () => { observer.disconnect(); clearTimeout(timer); map.off('movestart', moved); };
  const moved = (event: { originalEvent?: unknown }) => { if (event.originalEvent) stop(); };
  const timer = setTimeout(stop, SETTLE_MS);
  observer.observe(host);
  map.on('movestart', moved);
  return stop;
}

/** Fits the route between the top bar, right rail and strip. */
function fitRoute(map: Map, points: readonly Turnpoint[], maxZoom = 12): void {
  if (points.length < 2) return;
  const lats = points.map(p => p.lat), lons = unwrapped(points).map(p => p.lon);
  const { top, bottom, left, right } = routePad(map);
  map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], {
    padding: { top, bottom, left, right }, maxZoom, duration: 0
  });
}

/**
 * The map left to the route, in container pixels: below the top bar, left of the right rail, and beside the strip
 * where it is a side panel (a phone on its side) or above it where it runs along the bottom.
 */
function freeArea(map: Map): { left: number; top: number; right: number; bottom: number } {
  const box = map.getContainer().getBoundingClientRect(), doc = map.getContainer().ownerDocument;
  const bar = doc.querySelector('#topbar')?.getBoundingClientRect(), strip = doc.querySelector('#route-strip')?.getBoundingClientRect();
  const top = bar && bar.height > 0 ? Math.max(0, bar.bottom - box.top) : 0;
  let right = box.width;
  for (const selector of ['#right-rail', '.sh-wind']) {
    const rail = doc.querySelector(selector)?.getBoundingClientRect();
    if (rail && rail.width > 0 && rail.left > box.left + box.width * 0.5) right = Math.min(right, rail.left - box.left);
  }
  if (strip && strip.top - box.top < box.height * 0.3 && strip.right < box.left + box.width * 0.6) return { left: strip.right - box.left, top, right, bottom: box.height };
  return { left: 0, top, right, bottom: Math.min(box.height, Math.max(top + 120, (strip?.top ?? box.top + box.height * 0.6) - box.top)) };
}
