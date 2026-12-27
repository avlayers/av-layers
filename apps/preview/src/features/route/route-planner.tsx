import { computed, effect, signal } from '@preact/signals';
import { render } from 'preact';
import { frameStepMs, hasNativeProfiles, type DisplayUnits, type PinnedBuild, type RouteSampleValues } from '@av/client';
import type { XcPolarId } from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';
import type { RouteEstimateResponse, SuggestedXcRoute, XcRouteMode } from '@av/contracts/xc-route';
import { solarPosition } from '@av/solar';
import type { Map } from 'maplibre-gl';
import { barbImage, RouteEditor, windMarkPlacement } from './route-editor';
import { RouteForecast } from '@av/client/route/forecast';
import { answers, cumulativeM, decodeRoute, distanceAt, etaAt, nearestFrame, DEFAULT_SPEED_KMH, encodeRoute, MAX_ROUTE_M, MAX_TURNPOINTS, pathBetween, pointAlong, unwrapped, type SpeedMode, type Turnpoint } from '@av/client/route/model';
import { withRecent } from './route-recent';
import { departure, flightScore, planFlight, profileStart, readFlight, startHours } from '@av/client/route/hours';
import { evaluateSensitivity } from '@av/client/route/sensitivity';
import { applyHazardSpans } from '@av/client/route/hazards';
import { condition, clearedGround, conditionRuns, groundNear, hazardRuns, legWinds, warnedParentByFrame } from '@av/client/route/reading';
import { CONDITION_COLOUR, segmentColour } from './route-colour';
import { RouteWinds } from './route-winds';
import { offlineAfter, offlineRoute, packStates, ROUTE_PACK, routeOffline, routeOfflineEnabled, routePackBounds, setOfflineRoute } from '../../app/pack-wiring';
import { packsSupported } from '../packs/pack-flag';
import { apiBaseUrl, offlineFixture } from '../../app/services';
import { groundAlong, groundEnvelope, releaseGround, type GroundEnvelope } from './route-ground';
import { ROUTE_KEY } from './route-key';
import { displayedWindSpeed, KNOTS_PER_MPS, quantizedBarbSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { RouteStrip, type RouteActions, type RouteMode, type Sheet } from './route-strip';
import { arrivalCoverage, loadSection, type RouteProfile } from './route-profile';
import type { RouteBriefing, RouteHost, RoutePlanner, RoutePlannerModule } from './route-types';
import './route.css';
import { readStored, writeStored } from '../../platform/storage';
import { distanceM } from '../map/mercator';
import { online } from '../../platform/network';
import { AIRSPACE_TAG } from '../airspace/airspace-release';

/** Wind rows: read every 250 m, up to 1 km above the highest lift. */
const WIND_STEP_M = 250, WIND_ABOVE_M = 1000;
const SPEED_KEY = 'av.route.speed', SPEED_MODE_KEY = 'av.route.speedMode', EDITED_KEY = 'av.route.edited', SHEET_KEY = 'av.route.sheet', SAVED_KEY = ROUTE_KEY, RECENT_KEY = 'av.route.recent', STEPS = 50;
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
const readSpeedMode = (): SpeedMode => readStored(SPEED_MODE_KEY) === 'ground' ? 'ground' : 'air';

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

interface UndoSnapshot {
  readonly points: readonly Turnpoint[];
  readonly speedKmh?: number;
  readonly speedMode?: SpeedMode;
  readonly xcPolar?: XcPolarId;
  readonly scheduledLegSpeedsMps?: readonly number[] | null;
  readonly scheduledLaunchDwellS?: number;
  readonly scheduledBuildId?: string | null;
  readonly startMs?: number | null;
  readonly frameId?: string | null;
  readonly suggestedMode?: XcRouteMode | null;
}

interface Edits {
  undo: UndoSnapshot[];
  sheet: Sheet;
  firstRun?: boolean;
}

const originCoordKey = (pt?: Turnpoint) => pt ? `${pt.lat.toFixed(4)},${pt.lon.toFixed(4)}|${pt.launchAltM ?? ''}` : '';
const legSpeedsFromBriefing = (pts: readonly Turnpoint[], b: RouteBriefing) =>
  b.routeSpeedMode === 'ground' && b.routeLegSpeeds?.length === pts.length - 1 ? b.routeLegSpeeds.map(v => Math.max(0.5, v / 3.6)) : null;
const dwellFromBriefing = (b: RouteBriefing) =>
  b.routeSpeedMode === 'ground' && (b.routeLaunchDwellS ?? 0) > 0 ? Math.round(b.routeLaunchDwellS!) : 0;

/** Opens the planner on `points` (at least two), drawing the route on the map and its strip into `host.root`. */
function createRoutePlanner(host: RouteHost, initial: readonly Turnpoint[], fresh = false, briefing: RouteBriefing = {}, edits?: Edits, autoSuggestOnOpen = false): RoutePlanner & { edits(): Edits; seed(points: readonly Turnpoint[], asEdit?: boolean): void } {
  const { view } = host.store;
  const points = signal<readonly Turnpoint[]>(initial), speedKmh = signal(briefing.routeSpeed ?? readSpeed()), speedMode = signal<SpeedMode>(briefing.routeSpeed != null ? (briefing.routeSpeedMode ?? 'air') : readSpeedMode()), selected = signal<number | null>(null);
  const initLegs = legSpeedsFromBriefing(initial, briefing), initDwell = dwellFromBriefing(briefing);
  const scheduledLegSpeedsMps = signal<readonly number[] | null>(initLegs);
  const scheduledLaunchDwellS = signal<number>(initDwell);
  const scheduledBuildId = signal<string | null>(briefing.routeScheduleBuildId ?? (initLegs || initDwell ? view.intent.peek().requestedRun ?? null : null));
  const firstRun = signal(edits?.firstRun ?? (fresh && readStored(EDITED_KEY) !== '1'));
  const drawing = signal(false), adding = signal(false), profile = signal<RouteProfile | null>(null), loading = signal(false);
  const estimate = signal<RouteEstimateResponse | null>(null), suggesting = signal(false), explicitSuggesting = signal(false), suggestedMode = signal<XcRouteMode | null>(null);
  const suggestEnabled = signal(autoSuggestOnOpen);
  // Automatic route selection on open is held: background estimates populate SuggestBar pills without mutating the pilot's route or clock.
  let pendingAutoApply = false, pendingExplicitHint = false;
  let estimateOriginKey: string | null = null;
  let settledQueryKey: string | null = null;
  const mode = signal<RouteMode>('xc');
  /** What the last read lost, and a count the pilot (or the network coming back) bumps to read again. */
  const failed = signal<'forecast' | 'terrain' | null>(null), retries = signal(0);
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
  void loadSection();
  const undo = edits?.undo ?? [], canUndo = signal(undo.length > 0);
  let forecast = new RouteForecast(host.api);
  // Narrow reads: a pan rewrites the forecast state's map centre, which must not reload the profile.
  const expired = computed(() => view.forecast.value.expired);
  const build = computed(() => expired.value ? null : view.forecast.value.build), frame = computed(() => view.forecast.value.selectedFrame);
  const waveAvailable = computed(() => { const b = build.value; return !!b && hasNativeProfiles(b); });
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
  const unitSystem = computed<DisplayUnits>(() => view.intent.value.units);
  const chartTheme = computed(() => view.intent.value.windgramTheme);
  const xcPolar = computed(() => view.intent.value.xcPolar ?? 'pg-sport');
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
    const pinned = build.value, sBuild = scheduledBuildId.value;
    const matches = !sBuild || !pinned || sBuild === pinned.manifest.buildId;
    const rawLegs = scheduledLegSpeedsMps.value, rawDwellS = scheduledLaunchDwellS.value;
    return {
      matches,
      legSpeeds: matches ? rawLegs : null,
      dwellMs: matches && rawDwellS > 0 ? rawDwellS * 1000 : 0,
      mode: (!matches && (rawLegs !== null || rawDwellS > 0) ? 'air' : speedMode.value) as SpeedMode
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
    return p && !p.pending ? flightScore(p, p, p.speedMps, p.speedMode ?? 'air') : null;
  });
  const shownHourConditions = computed(() => {
    const hs = hourScores.value;
    if (!hs || hs.run !== hourRun.value) return null;
    const s = score.value, p = profile.value;
    if (!s || !p || !current.value) return hs.conditions;
    const own = profileStart(runFrames.value, hs.run.key.split(','), p.startMs);
    const warned = warnedParentByFrame(p.samples, p.parent);
    let next: ReturnType<typeof flightScore>['chip'][] | null = null;
    if (own >= 0) {
      const prev = hs.conditions[own];
      if (!prev || prev.condition !== s.chip.condition || prev.hazard !== s.chip.hazard) {
        next = hs.conditions.slice();
        next[own] = s.chip;
      }
    }
    if (warned.size) {
      for (let i = 0; i < hs.conditions.length; i++) {
        if (i === own) continue;
        const chip = hs.conditions[i];
        if (!chip || (chip.condition === 'hazard' && chip.hazard)) continue;
        const frames = hs.frames[i];
        if (!frames || !frames.some(id => warned.has(id))) continue;
        next ??= hs.conditions.slice();
        next[i] = { condition: 'hazard', hazard: true };
      }
    }
    return next ?? hs.conditions;
  });
  // The profile answers the route, start, speed, speed mode, leg schedule and build on screen; until a new read lands the head clears.
  const current = computed(() => {
    const p = profile.value, startAt = departureMs.value, pinned = build.value, sched = activeSchedule.value;
    return !!p && startAt !== null && !!pinned && answers(p, {
      points: points.value, startMs: startAt, speedMps: speedKmh.value / 3.6, speedMode: sched.mode,
      scheduledLegSpeedsMps: sched.legSpeeds ?? undefined,
      launchDwellMs: sched.dwellMs || undefined,
      buildId: pinned.manifest.buildId
    });
  });
  const stepHours = computed(() => {
    const p = profile.value, frames = runFrames.value;
    const max = p && current.value ? Math.max(3_600_000, ...p.samples.map(s => frames.find(f => f.id === s.frame)?.stepMs ?? 0)) : 3_600_000;
    return max > 3_600_000 ? Math.round(max / 3_600_000) : undefined;
  });
  const canStep = (deltaMin: number) => {
    const at = departureMs.value;
    return at !== null && !!departure(runFrames.value, at + deltaMin * 60_000, timeZone.value)?.covered;
  };
  const canStepEarlier = computed(() => canStep(-15));
  const canStepLater = computed(() => canStep(15));
  const sensitivity = computed(() => {
    // Re-evaluate synchronously as background hour packs settle, without issuing any network requests.
    void hourScores.value;
    const p = profile.value, pinned = build.value;
    if ((mode.value === 'wave' && waveAvailable.value) || sheet.value === 'peek' || !pinned || !p || p.pending || !current.value) return null;
    return evaluateSensitivity(forecast, pinned, p, runFrames.value);
  });
  // Send must work on a weak connection: the export code loads with the planner.
  // It loads once the first profile is under way, so it never competes with it.
  const preload = () => void import('./route-export').catch(() => undefined);
  if (typeof requestIdleCallback === 'function') requestIdleCallback(preload, { timeout: 3000 }); else setTimeout(preload, 1500);

  const editor = new RouteEditor({
    map: host.map, theme: view.intent.value.theme, snap: host.snap,
    onEdit: next => commit(next),
    onSelect: index => { if (index !== null) pendingAutoApply = false; selected.value = index; },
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

  function currentOriginIdentity(): string | null {
    const pinned = build.peek(), first = points.peek()[0];
    return pinned && first ? `${pinned.manifest.buildId}|${originCoordKey(first)}` : null;
  }

  function resetEstimateData(): void {
    estimate.value = null;
    estimateOriginKey = null;
    settledQueryKey = null;
    suggestedMode.value = null;
  }

  function clearStaleEstimate(): void {
    estimateCtrl?.abort();
    resetEstimateData();
    suggesting.value = false;
    explicitSuggesting.value = false;
  }

  function clearSchedule(): void {
    scheduledLegSpeedsMps.value = null;
    scheduledLaunchDwellS.value = 0;
    scheduledBuildId.value = null;
    suggestedMode.value = null;
  }

  const baseUndo = (): UndoSnapshot => ({
    points: points.peek(),
    scheduledLegSpeedsMps: scheduledLegSpeedsMps.peek(),
    scheduledLaunchDwellS: scheduledLaunchDwellS.peek(),
    scheduledBuildId: scheduledBuildId.peek(),
    suggestedMode: suggestedMode.peek()
  });

  function pushUndo(snap: UndoSnapshot): void {
    undo.push(snap);
    if (undo.length > STEPS) undo.shift();
    canUndo.value = true;
  }

  function commit(next: readonly Turnpoint[], edited = true, seed = false): void {
    if (next.length < 2) return;
    const kept = next.slice(0, MAX_TURNPOINTS);
    if ((cumulativeM(kept).at(-1) ?? 0) > MAX_ROUTE_M) { host.hint('Routes stop at 500 km'); editor.setPoints(points.value); return; }
    const originMoved = originCoordKey(kept[0]) !== originCoordKey(points.peek()[0]);
    pushUndo(baseUndo());
    if (!seed) {
      pendingAutoApply = false;
      clearSchedule();
      if (originMoved) clearStaleEstimate();
      if (firstRun.peek()) writeStored(EDITED_KEY, '1');
      firstRun.value = false;
    }
    points.value = kept;
    host.changed(edited);
  }

  let applyingSuggestion = false;
  let unpackRoute: typeof import('../xc/xc-install').unpackSuggestedRoute | null = null;
  function applySuggested(route: SuggestedXcRoute): void {
    const startOrigin = points.peek()[0];
    if (!startOrigin || !unpackRoute) return;
    const expectedOriginKey = currentOriginIdentity();
    if (!expectedOriginKey || estimateOriginKey !== expectedOriginKey) return;
    const { points: nextPts, taskSpeed, legSpeeds, dwellS, startMs: nextMs } = unpackRoute(route, startOrigin);
    if ((cumulativeM(nextPts).at(-1) ?? 0) > MAX_ROUTE_M) {
      host.hint('Routes stop at 500 km');
      return;
    }
    pushUndo({
      ...baseUndo(),
      speedKmh: speedKmh.peek(),
      speedMode: speedMode.peek(),
      xcPolar: xcPolar.peek(),
      startMs: startMs.peek(),
      frameId: frame.peek()
    });
    suggestedMode.value = route.mode;
    applyingSuggestion = true;
    try {
      speedFor = taskSpeed;
      speedKmh.value = taskSpeed;
      speedMode.value = 'ground';
      scheduledLegSpeedsMps.value = legSpeeds;
      scheduledLaunchDwellS.value = dwellS;
      scheduledBuildId.value = build.peek()?.manifest.buildId ?? null;
      if (Number.isFinite(nextMs)) {
        startMs.value = nextMs;
        followedMs = msOf(route.startFrame);
        host.selectFrame(route.startFrame);
      }
      points.value = nextPts;
    } finally {
      applyingSuggestion = false;
    }
    fitRoute(host.map, nextPts);
    host.changed(true);
  }

  /** The flag and the profile use the same flight clock, before opening a point suspends the planner. */
  function followArrival(atM: number | undefined, scenario?: string | null): boolean {
    const p = profile.peek();
    if (!p || atM === undefined || !complete.peek() || (mode.peek() === 'wave' && waveAvailable.peek())) return false;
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
      pendingAutoApply = false;
      const last = undo.pop();
      canUndo.value = undo.length > 0;
      if (!last) return;
      const originMoved = originCoordKey(last.points[0]) !== originCoordKey(points.peek()[0]);
      applyingSuggestion = true;
      try {
        if (last.speedKmh !== undefined) speedFor = speedKmh.value = last.speedKmh;
        if (last.speedMode !== undefined) speedMode.value = last.speedMode;
        if (last.xcPolar && last.xcPolar !== xcPolar.peek()) host.store.writer.intent({ xcPolar: last.xcPolar });
        scheduledLegSpeedsMps.value = last.scheduledLegSpeedsMps ?? null;
        scheduledLaunchDwellS.value = last.scheduledLaunchDwellS ?? 0;
        scheduledBuildId.value = last.scheduledBuildId ?? null;
        suggestedMode.value = last.suggestedMode ?? null;
        if (last.startMs !== undefined) startMs.value = last.startMs;
        if (last.frameId && (last.startMs !== undefined || last.frameId !== frame.peek())) {
          followedMs = msOf(last.frameId);
          host.selectFrame(last.frameId);
        }
        points.value = last.points;
      } finally {
        applyingSuggestion = false;
      }
      if (originMoved) clearStaleEstimate();
      else if (suggestEnabled.peek()) suggestTrigger.value++;
      host.changed();
    },
    add() {
      pendingAutoApply = false;
      if (adding.value) { editor.aim(false); return; }
      // The aim needs the map: the sheet steps down while adding and comes back after.
      stepped = sheet.value;
      adding.value = true; sheet.value = 'peek';
      editor.aim(true, () => { adding.value = false; if (stepped !== null) sheet.value = stepped; stepped = null; });
    },
    draw() {
      pendingAutoApply = false;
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
    openRecent(route: readonly Turnpoint[]) { commit(route, false); fitRoute(host.map, route); if (route.length > 1) host.jumped?.(route[0]!); },
    fit() { fitRoute(host.map, points.value); },
    sheet(next: Sheet) {
      sheet.value = next; stepped = null;
      writeStored(SHEET_KEY, next);
    },
    mode(next: RouteMode) {
      mode.value = next;
      if (next === 'wave' && sheet.peek() === 'peek') { sheet.value = 'half'; stepped = null; writeStored(SHEET_KEY, 'half'); }
    },
    speed(kmh: number) {
      pendingAutoApply = false;
      const clamped = Math.max(5, Math.min(80, Math.round(kmh * 10) / 10));
      clearSchedule();
      speedKmh.value = clamped;
      writeStored(SPEED_KEY, String(clamped));
      host.changed();
    },
    polar(id: XcPolarId) {
      pendingAutoApply = false;
      if (id === xcPolar.peek()) return;
      suggestEnabled.value = true;
      host.store.writer.intent({ xcPolar: id });
    },
    speedMode(nextMode: SpeedMode) {
      if (nextMode === speedMode.peek() && scheduledLegSpeedsMps.peek() === null && scheduledLaunchDwellS.peek() === 0) return;
      clearSchedule();
      speedMode.value = nextMode;
      writeStored(SPEED_MODE_KEY, nextMode);
      host.changed();
    },
    scrub(atM, selected) {
      // One map update per frame however fast the finger moves.
      scrubAt = atM; scenarioFrame = selected;
      if (scrubFrame) return;
      scrubFrame = requestAnimationFrame(() => {
        scrubFrame = 0;
        const p = points.value, ready = profile.value?.points === p && !profile.value.pending ? profile.value : null;
        editor.setCursor(scrubAt === null || p.length < 2 ? null : pointAlong(p, ready?.cumulative ?? cumulativeM(p), scrubAt));
        if (scrubAt !== null) followArrival(scrubAt, scenarioFrame);
      });
    },
    close() { host.closed(); },
    retry() { if (!loading.peek()) retries.value++; },
    hint: host.hint,
    shareUrl: host.shareUrl,
    share: host.share,
    setOffline(on: boolean) { host.setOffline?.(on); },
    retryOffline() { host.retryOffline?.(); },
    // The new start's own frame: the cursor stays off until the pilot scrubs.
    startAt(id: string) {
      pendingAutoApply = false;
      const ms = msOf(id);
      if (ms === null) return;
      if (ms === startMs.peek()) retryMissing();
      else { clearSchedule(); startMs.value = ms; }
      host.selectFrame(id); host.changed();
    },
    stepStart(deltaMin: number) {
      pendingAutoApply = false;
      const currentMs = departureMs.peek() ?? startMs.peek();
      if (currentMs === null) return;
      const next = departure(runFrames.peek(), currentMs + deltaMin * 60_000, timeZone.peek());
      if (!next?.covered) return;
      if (next.ms !== startMs.peek()) clearSchedule();
      startMs.value = next.ms;
      followedMs = msOf(next.frame);
      host.selectFrame(next.frame);
      host.changed();
    },
    // Explicit pilot confirmation of a date shift when the asked start is outside the selected model's horizon.
    shiftDeparture(ms: number, id: string) {
      pendingAutoApply = false;
      if (!build.peek()) return;
      if (ms !== startMs.peek()) clearSchedule();
      startMs.value = ms; followedMs = msOf(id); host.selectFrame(id); host.changed();
    },
    pickSuggested(modeId: XcRouteMode) {
      pendingAutoApply = false;
      const curId = currentOriginIdentity();
      if (!curId || estimateOriginKey !== curId) return;
      const found = estimate.peek()?.routes.find(r => r.mode === modeId);
      if (found) applySuggested(found);
    },
    suggestNow() {
      pendingAutoApply = true;
      pendingExplicitHint = true;
      explicitSuggesting.value = true;
      suggestEnabled.value = true;
      suggestTrigger.value++;
    },
    async waypoints(task) {
      const p = points.peek(), saved = taskGround.peek();
      const held = saved?.points === p ? saved.turnpointGround : null;
      const waitMs = task && online.peek() ? TASK_GROUND_WAIT_MS : GROUND_WAIT_MS;
      const [module, read] = await Promise.all([
        import('./route-export'),
        held && (!task || held.every(Number.isFinite)) ? null : Promise.race([
          groundAlong(p, AbortSignal.timeout(waitMs)).catch(() => null),
          new Promise<null>(resolve => setTimeout(resolve, waitMs, null))
        ])
      ]);
      if (points.peek() !== p) return undefined;
      const latest = taskGround.peek();
      const ground = latest?.points === p ? latest.turnpointGround : held;
      const heights = p.map((_, i) => Number.isFinite(ground?.[i]) ? ground![i]! : read?.[i] ?? NaN);
      const out = module.waypoints(p, heights, { launch: host.launch, launchName: host.launchName });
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
    const lineValues = p.pending ? p.values : applyHazardSpans(p.samples, p.values, length, p.hazardSpans);
    const climb = conditionRuns(p.samples, lineValues.map((value, i) => segmentColour(value, condition(value, ground[i]!))), length);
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
    const p = profile.peek(), along = p && p.points === points.peek() ? distanceAt(p.samples, validMs, p.speedSpans, p.startMs, p.launchDwellMs) : null;
    if (mode.peek() === 'wave' || along === null || startMs.peek() === null) { startMs.value = validMs; host.changed(); return; }
    editor.setCursor(pointAlong(p!.points, p!.cumulative, along));
  });
  const stopProfile = effect(() => {
    const p = points.value, speed = speedKmh.value, sched = activeSchedule.value, pinned = build.value, at = start.value, departure = departureMs.value, slowed = speed !== speedFor;
    void retries.value;
    speedFor = speed;
    failed.value = null;
    clearTimeout(timer);
    controller?.abort();
    if (!pinned || !at || departure === null) { profile.value = null; loading.value = false; return; }
    loading.value = true;
    const run = () => { controller = new AbortController(); void load(p, speed, sched.mode, sched.legSpeeds, sched.dwellMs, pinned, departure, controller.signal); };
    if (slowed) timer = setTimeout(run, 250); else run();
  });

  // Wait for the selected flight and its terrain. Wind and parent overlays keep the same samples.
  const complete = computed(() => current.value && !loading.value && !profile.value?.pending ? profile.value?.samples : null);
  const stopHours = effect(() => {
    const run = hourRun.value, { build: pinned, key } = run;
    if (!pinned || !key || sheet.value === 'peek' || !complete.value) return;
    const p = profile.peek()!, starts = key.split(','), frames = runFrames.peek();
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
      if (own >= 0 && profile.peek()?.samples === p.samples) {
        const latest = score.peek();
        if (latest) conditions[own] = latest.chip;
      }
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
      mark('av:route-hours');
    };
    // Animation frames can stay suspended after the row closes.
    const release = () => { forecast.release(held); held.clear(); };
    void remaining().finally(release);
    return () => { hourController.abort(); release(); };
  });

  async function load(p: readonly Turnpoint[], speed: number, mode: SpeedMode, legSpeeds: readonly number[] | null, dwellMs: number, build: PinnedBuild, departure: number, signal: AbortSignal): Promise<void> {
    const frames = runFrames.peek();
    const speedMps = speed / 3.6;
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
    let ground: ReturnType<typeof grounds> | null = null, part: { values: readonly (RouteSampleValues | null)[]; done: ReadonlySet<number> } | null = null;
    // A route with nothing on screen yet shows its ground at once and fills in as each pack lands.
    const fill = () => {
      const shown = profile.peek();
      if (signal.aborted || !ground || (shown && !shown.pending)) return;
      // The ground alone already draws the chart: every column shimmers until its hour lands.
      const done = part?.done ?? new Set<number>();
      profile.value = {
        ...base, legSpeedMps: [], legs: legWinds(p, still, part?.values ?? []), samples: still, values: part?.values ?? still.map(() => null), ...ground, pending: new Set(still.map((_, i) => i).filter(i => !done.has(i)))
      };
    };
    try {
      const [read, groundRead] = await Promise.all([
        readFlight(forecast, build, p, plan, signal, lost, (values, done) => { part = { values, done }; fill(); }),
        groundEnvelope(p, cumulative, groundAt, signal).then(heights => {
          signal.throwIfAborted();
          ground = grounds(heights);
          taskGround.value = { points: p, turnpointGround: ground.turnpointGround };
          fill();
          return { fields: ground, failed: heights.failed };
        })
      ]);
      if (signal.aborted) return;
      const made: RouteProfile = { ...base, ...read, ...groundRead.fields };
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
    const { readParent } = await import('@av/client/route/parent');
    const times = new globalThis.Map(build.manifest.frames.map(frame => [frame.id, Date.parse(frame.validTime)]));
    const points = made.samples.map(({ lat, lon, frame, etaMs }) =>
      ({ lat, lon, validMs: frame && Number.isFinite(etaMs) ? times.get(frame) ?? NaN : NaN }));
    const parent = await readParent(host.api, build, points, signal, remaining => {
      showParents(made, remaining, signal);
      void readWarnings(made, build, signal).catch(() => {});
    }, (...held) => import('../packs/held-parent').then(m => m.fromPack(...held)));
    showParents(made, parent, signal);
  }

  function showParents(made: RouteProfile, parent: NonNullable<RouteProfile['parent']>, signal: AbortSignal) {
    const current = profile.peek();
    if (!signal.aborted && current?.samples === made.samples && parent.length) {
      const updated = { ...current, parent };
      profile.value = updated;
      const hs = hourScores.peek(), run = hourRun.peek();
      if (hs && hs.run === run) {
        const own = profileStart(runFrames.peek(), run.key.split(','), updated.startMs);
        if (own >= 0) {
          const chip = flightScore(updated, updated, updated.speedMps, updated.speedMode ?? 'air').chip;
          const prev = hs.conditions[own];
          if (!prev || prev.condition !== chip.condition || prev.hazard !== chip.hazard) {
            const conditions = hs.conditions.slice();
            conditions[own] = chip;
            hourScores.value = { ...hs, conditions };
          }
        }
      }
    }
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

  const suggestTrigger = signal(0);
  let estimateCtrl: AbortController | null = null;
  const SUGGEST_FAIL = 'Couldn\'t suggest a route';
  const stopSuggest = effect(() => {
    const enabled = suggestEnabled.value, isOnline = online.value, pinned = build.value, origKey = origin.value;
    const depMs = departureMs.value, polar = xcPolar.value;
    void hours.value.day; void suggestTrigger.value;
    if (applyingSuggestion) return;
    if (!enabled || !isOnline || !pinned || pinned.fromDevice || !origKey || offlineFixture) {
      clearStaleEstimate();
      const wasExplicit = pendingExplicitHint;
      pendingAutoApply = pendingExplicitHint = false;
      if (wasExplicit) host.hint(!isOnline || pinned?.fromDevice ? `Offline: c${SUGGEST_FAIL.slice(1)}` : SUGGEST_FAIL);
      return;
    }
    const first = points.peek()[0];
    if (!first) return;
    const queryDepMs = depMs ?? msOf(frame.peek());
    const reqOriginKey = `${pinned.manifest.buildId}|${originCoordKey(first)}`;
    const reqQueryKey = `${reqOriginKey}|${queryDepMs ?? ''}|${polar}`;
    const isExplicit = pendingExplicitHint;
    if (!isExplicit && settledQueryKey === reqQueryKey && estimateOriginKey === reqOriginKey && estimate.peek() !== null) return;
    estimateCtrl?.abort();
    if (estimateOriginKey !== reqOriginKey) resetEstimateData();
    const ctrl = estimateCtrl = new AbortController();
    suggesting.value = true;
    void import('../xc/xc-install').then(({ requestOriginEstimate, unpackSuggestedRoute }) => {
      unpackRoute = unpackSuggestedRoute;
      return requestOriginEstimate(apiBaseUrl, host.request, pinned, first, queryDepMs, polar, isExplicit, ctrl.signal);
    }).then(res => {
      if (ctrl.signal.aborted || currentOriginIdentity() !== reqOriginKey) return;
      estimateOriginKey = reqOriginKey;
      settledQueryKey = reqQueryKey;
      estimate.value = res;
      suggesting.value = explicitSuggesting.value = false;
      const autoNow = pendingAutoApply, explicitNow = pendingExplicitHint;
      pendingAutoApply = pendingExplicitHint = false;
      if (autoNow) {
        const best = res.routes[0];
        if (best) applySuggested(best);
        else if (explicitNow) host.hint(res.summary.unflyableReason === 'hazard' ? 'Hazard at start' : 'No XC task found');
      }
    }, () => {
      if (ctrl.signal.aborted) return;
      clearStaleEstimate();
      const explicitNow = pendingExplicitHint;
      pendingAutoApply = pendingExplicitHint = false;
      if (explicitNow) host.hint(SUGGEST_FAIL);
    });
  });

  const offlineSupported = packsSupported();
  const Strip = () => {
    const offline = routeOffline.value;
    return (
      <RouteStrip
        points={points.value} profile={profile.value} verdict={score.value?.shown ?? null} current={current.value} taskBlocked={taskBlocked.value} loading={loading.value} speedKmh={speedKmh.value} speedMode={activeSchedule.value.mode} sheet={sheet.value}
        units={unitSystem.value} theme={chartTheme.value} airspace={airspaceShown.value} timeZone={timeZone.value} timeZoneFallback={timeZoneFallback.value}
        drawing={drawing.value} adding={adding.value} firstRun={firstRun.value} canUndo={canUndo.value} actions={actions}
        estimate={estimate.value} suggesting={suggesting.value} showSuggestBar={Boolean(estimate.value?.routes.length) || explicitSuggesting.value} suggestedMode={suggestedMode.value} xcPolar={xcPolar.value}
        taskHeights={taskGround.value?.points === points.value ? taskGround.value.turnpointGround : undefined}
        hours={hours.value} selectedFrame={msOf(start.value) === departureMs.value ? start.value : null} hourConditions={shownHourConditions.value}
        sensitivity={sensitivity.value} canStepEarlier={canStepEarlier.value} canStepLater={canStepLater.value}
        hoursStale={!current.value || loading.value} expired={expired.value}
        outOfHorizon={outOfHorizon.value}
        mode={waveAvailable.value ? mode.value : 'xc'} waveAvailable={waveAvailable.value}
        wave={waveAvailable.value ? { build: build.value, frameId: frame.value ?? start.value, baseUrl: apiBaseUrl } : undefined}
        offline={offline} offlineSupported={offlineSupported} packable={routePackBounds(points.value) !== null}
        offlinePack={offline ? packStates.value.get(ROUTE_PACK) ?? null : null} failed={failed.value} stepHours={stepHours.value}
      />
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

  return {
    points: () => points.value,
    edits: () => ({ undo, sheet: stepped ?? sheet.peek(), firstRun: firstRun.peek() }),
    seed(next, asEdit = false) {
      if (asEdit) { commit(next, true, true); return; }
      if (next.length < 2) return;
      const originMoved = originCoordKey(next[0]) !== originCoordKey(points.peek()[0]);
      undo.length = 0; canUndo.value = false;
      clearSchedule();
      if (originMoved) clearStaleEstimate();
      editor.select(null);
      points.value = next;
    },
    briefing: () => {
      const at = startMs.peek(), spd = speedKmh.peek(), sched = activeSchedule.peek(), sBuild = scheduledBuildId.peek();
      const legs = sched.mode === 'ground' ? sched.legSpeeds : null, dwellS = sched.mode === 'ground' ? Math.round(sched.dwellMs / 1000) : 0;
      const hasLegs = legs?.length === points.peek().length - 1 && (dwellS > 0 || legs.some(v => Math.abs(v * 3.6 - spd) > 0.05));
      return {
        routeAt: at === null ? null : new Date(at).toISOString(),
        routeSpeed: spd,
        routeSpeedMode: sched.mode,
        ...(hasLegs ? { routeLegSpeeds: legs!.map(v => Math.round(v * 360) / 100) } : {}),
        ...(dwellS > 0 ? { routeLaunchDwellS: dwellS } : {}),
        ...(sched.matches && sBuild && (hasLegs || dwellS > 0) ? { routeScheduleBuildId: sBuild } : {})
      };
    },
    restoreBriefing(briefing) {
      shownMs = msOf(frame.peek()); shownBuild = build.peek()?.manifest.buildId; shownRequested = briefing.validTime ?? view.intent.peek().requestedTime;
      if (briefing.routeAt) startMs.value = Date.parse(briefing.routeAt);
      if (briefing.routeSpeed != null) {
        speedKmh.value = briefing.routeSpeed;
        speedMode.value = briefing.routeSpeedMode ?? 'air';
      }
      const legs = legSpeedsFromBriefing(points.peek(), briefing), dwell = dwellFromBriefing(briefing);
      scheduledLegSpeedsMps.value = legs;
      scheduledLaunchDwellS.value = dwell;
      scheduledBuildId.value = briefing.routeScheduleBuildId ?? (legs || dwell ? view.intent.peek().requestedRun ?? null : null);
    },
    add(point) {
      if (points.value.length >= MAX_TURNPOINTS) { full(); return; }
      commit([...points.value, point]);
    },
    replace(next) {
      if (next.length < 2) return;
      const originMoved = originCoordKey(next[0]) !== originCoordKey(points.peek()[0]);
      pendingAutoApply = false;
      clearSchedule();
      if (originMoved) clearStaleEstimate();
      // A link or Back: undo never reaches into another history entry.
      undo.length = 0; canUndo.value = false;
      firstRun.value = false;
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
    clear() {
      if (!expired.peek()) return;
      forecast.dispose();
      forecast = new RouteForecast(host.api);
      hourScores.value = null;
    },
    destroy() {
      disposed = true;
      clearTimeout(timer); controller?.abort(); estimateCtrl?.abort(); cancelAnimationFrame(scrubFrame);
      stopEditor(); stopReading(); stopFollow(); stopProfile(); stopHours(); stopSuggest(); stopStripHeight(); stopNetwork();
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
  // The recipient can resume a shared briefing without adopting its speed as a personal preset.
  let closed: { stored: string | null; points: readonly Turnpoint[]; requestedTime: string | null; briefing: RouteBriefing } | null = null;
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
  function open(given: readonly Turnpoint[] | null, { fit, orDefault, briefing = {}, edits, push, autoSuggest }: {
    fit?: boolean; orDefault?: boolean; briefing?: RouteBriefing; edits?: Edits; push?: boolean; autoSuggest?: boolean
  }): ReturnType<typeof createRoutePlanner> | null {
    const map = ctx.live.map, host = deps.root.querySelector<HTMLElement>('#route-host');
    if (!map || !host || planner || ctx.aborted() || (!given && !orDefault)) return null;
    suspended = null;
    closed = null;
    const points = given ?? defaultLine(map);
    planner = createRoutePlanner({
      map, root: host, store: ctx.store, api: ctx.services.api, request: ctx.services.mapSource?.request,
      snap: deps.snap, launch: deps.launch, hint: deps.hint,
      launchName: at => ctx.live.sites?.launchAt(at)?.name,
      zoneAt: ctx.live.camera ? (lat, lon) => ctx.live.camera!.zoneAt(lat, lon) : undefined,
      zoneReady: ctx.live.camera?.zoneReady,
      winds: new RouteWinds(apiBaseUrl, ctx.services.windCache, ctx.services.forecastScheduler.fetch),
      fresh: () => { const line = defaultLine(map); return atLaunch(map, line, deps.launch) ?? line; },
      changed: (edited = true) => { settling(); remember(planner?.points() ?? points, edited); ops.writeUrl('replace'); },
      selectFrame: deps.selectFrame, openPoint: deps.openPoint, openGlide: deps.openGlide, closePoint: deps.closePoint, jumped: deps.jumped,
      shareUrl: deps.shareUrl, share: deps.share,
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
      // where it lands once the ease ends, so it grows with the map rather than moving.
      const [left, right] = [0, map.getContainer().clientWidth].map(x => map.unproject([x, 0])), widthM = distanceM({ lat: left!.lat, lon: left!.lng }, { lat: right!.lat, lon: right!.lng });
      const scale = widthM > 0 && widthM < MIN_VIEW_M ? OPEN_VIEW_M / widthM : 1;
      if (scale > 1) map.easeTo({ zoom: map.getZoom() - Math.log2(scale), bearing: 0, pitch: 0, duration: 450 });
      const line = defaultLine(map, scale); planner.seed(line); remember(line);
      // On a launch where one is in view: one Undo puts the plain line back.
      const launched = atLaunch(map, line, deps.launch, scale);
      if (launched) planner.seed(launched, true);
    }
    if (given && fit) settling = fitSettled(map, points, host, !!push);
    return planner;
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
    if (unpin && encodedNow) closed = { stored: readStored(SAVED_KEY), points: planner.points(), requestedTime: ctx.intent().requestedTime, briefing: planner.briefing() };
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
      if (planner) { close(true); ops.writeUrl('replace'); return; }
      // The last route comes back only where the map already shows it: the button never moves the map.
      const map = ctx.live.map, kept = readStored(SAVED_KEY);
      const resume = !kept || kept === closed?.stored ? closed : null;
      const last = resume?.points ?? (kept ? decodeRoute(kept) : null);
      const shown = map && last && inView(map, last) ? last : null;
      const briefing = shown && resume
        ? resume.requestedTime === ctx.intent().requestedTime ? resume.briefing : { ...resume.briefing, routeAt: null }
        : undefined;
      open(shown, { orDefault: true, push: true, briefing });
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
      if (!planner && suspended && inView(map, suspended.points)) {
        const draft = suspended;
        const restored = open(draft.points, { briefing: draft.briefing, edits: draft.edits, push: false });
        restored?.add(point);
        return;
      }
      // A route off screen (the map moved to another place) gives way to a new one here.
      if (planner) close();
      const start = map.project([point.lon, point.lat]), end = map.unproject([start.x + map.getContainer().clientWidth * 0.2, start.y]).wrap();
      open([point, shortened(point, { lat: end.lat, lon: end.lng })], { push: true, autoSuggest: true });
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
      if (encoded === encodedNow) { planner?.restoreBriefing(briefing); return; }
      if (encoded === null) { close(); return; }
      if (encoded === suspended?.encoded) {
        const mergedBriefing: RouteBriefing = {
          ...suspended.briefing,
          ...briefing,
          ...(briefing.routeSpeed != null ? {
            routeSpeedMode: briefing.routeSpeedMode ?? 'air',
            routeLegSpeeds: briefing.routeLegSpeeds ?? null,
            routeLaunchDwellS: briefing.routeLaunchDwellS ?? null
          } : {})
        };
        open(suspended.points, { fit, briefing: mergedBriefing, edits: suspended.edits, push });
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

/** Whether every turnpoint of `points` already sits inside the padded free area. */
function inFreeArea(map: Map, points: readonly Turnpoint[]): boolean {
  if (!inView(map, points)) return false;
  const box = map.getContainer().getBoundingClientRect(), free = freeArea(map);
  const left = free.left + 40, top = free.top + 40, right = Math.min(free.right - 40, box.width - 72), bottom = Math.min(free.bottom - 24, box.height - 60);
  if (left >= right || top >= bottom) return false;
  return points.every(point => {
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
  const box = map.getContainer().getBoundingClientRect(), free = freeArea(map);
  map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], {
    padding: { top: free.top + 40, bottom: Math.max(60, box.height - free.bottom + 24), left: free.left + 40, right: Math.max(72, box.width - free.right + 40) },
    maxZoom, duration: 0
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
