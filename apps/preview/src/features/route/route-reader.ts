import { computed, effect, signal, type ReadonlySignal } from '@preact/signals';
import { KPH_PER_MPS } from '@av/contracts/units';
import type { PinnedBuild, RouteSampleValues } from '@av/client';
import { RouteForecast } from '@av/client/route/forecast';
import { cumulativeM, type SpeedMode, type Turnpoint } from '@av/client/route/model';
import { flightScore, planFlight, profileStart, readFlight } from '@av/client/route/hours';
import { groundNear, legWinds, warnedParentByFrame } from '@av/client/route/reading';
import { evaluateSensitivity } from '@av/client/route/sensitivity';
import { apiBaseUrl } from '../../app/services';
import { snowglobeOpen } from '../../app/snowglobe-state';
import { online } from '../../platform/network';
import { traceRoute as mark } from '../../platform/trace';
import { groundEnvelope, type GroundEnvelope } from './route-ground';
import type { RouteHost, RouteInputs } from './route-types';
import type { Sheet } from './route-strip';
import type { RouteProfile } from './route-profile';
import { knownHazard } from './route-verdict';

/** Wind rows: read every 250 m, up to 1 km above the highest lift. */
const WIND_STEP_M = 250, WIND_ABOVE_M = 1000;
const GROUND_SAMPLES = 200;

/** A profile's ground fields from its envelope read. */
const grounds = ({ high, low, mid, turnpoints, approach }: GroundEnvelope) => ({ approach, ground: high, groundLow: low, groundMid: mid, turnpointGround: Array.from(turnpoints) });

interface ReaderInputs extends RouteInputs {
  readonly host: Pick<RouteHost, 'api' | 'winds'>;
  readonly speedKmh: ReadonlySignal<number>;
  readonly activeSchedule: ReadonlySignal<{
    readonly mode: SpeedMode;
    readonly legSpeeds: readonly number[] | null;
    readonly dwellMs: number;
  }>;
  readonly startKey: ReadonlySignal<string>;
  readonly sheet: ReadonlySignal<Sheet>;
  readonly showScenarios: ReadonlySignal<boolean>;
  resetCursor(): void;
}

/** Own a profile and its dependent reads until the next route, departure or build. */
export function createRouteReader({
  host, ready, points, build, runFrames, departureMs, msOf, speedKmh, activeSchedule, startKey,
  sheet, showScenarios, resetCursor
}: ReaderInputs) {
  let forecast = new RouteForecast(host.api);
  const profile = signal<RouteProfile | null>(null), loading = signal(false);
  /** What the last read lost, and a count the pilot (or the network coming back) bumps to read again. */
  const failed = signal<'forecast' | 'terrain' | null>(null), offlineRouteDays = signal<number | null>(null), retries = signal(0);
  // Terrain still supports task export when the forecast expires offline.
  const taskGround = signal<Pick<RouteProfile, 'points' | 'turnpointGround'> | null>(null);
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
  // Hour chips usually share packs. Recompute scenarios only when their evidence changes.
  const packs = computed(() => { void hourScores.value; return forecast.version; });
  const sensitivity = computed(() => {
    const p = complete.value, pinned = build.value;
    if (!showScenarios.value || sheet.value === 'peek' || !pinned || !p) return null;
    void packs.value;
    const read = evaluateSensitivity(forecast, pinned, p, runFrames.value);
    const scenarios = failed.value ? read.map(s => s.available && !knownHazard(s.verdict) ? { id: s.id, available: false as const } : s) : read;
    if (scenarios.some(s => s.available)) mark('scenarios');
    return scenarios;
  });
  const winds = signal<RouteProfile['winds']>();
  const chart = computed(() => {
    const p = profile.value;
    if (!p || p.points !== points.value) return null;
    return winds.value ? { ...p, winds: winds.value } : p;
  });
  // Edits and hour taps read at once; speed steps wait a moment for the next press.
  let debounce = false;
  const stopProfile = effect(() => {
    if (!ready.value) return;
    const p = points.value, speed = speedKmh.value, sched = activeSchedule.value, pinned = build.value, departure = departureMs.value, slowed = debounce;
    void retries.value;
    debounce = false;
    // Clear the previous route synchronously, including during speed debounce.
    profile.value = null;
    failed.value = null;
    offlineRouteDays.value = null;
    winds.value = undefined;
    resetCursor();
    if (!pinned || departure === null) { loading.value = false; return; }
    loading.value = true;
    mark('edit');
    const controller = new AbortController();
    const run = () => void load(p, speed, sched.mode, sched.legSpeeds, sched.dwellMs, pinned, departure, controller.signal);
    const timer = slowed ? setTimeout(run, 250) : undefined;
    if (!slowed) run();
    return () => { clearTimeout(timer); controller.abort(); };
  });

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
    const reader = forecast, held = new Set<string>(), lost = new Set<string>();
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
          const flight = await readFlight(reader, pinned, p.points, plan, signal, lost, undefined, held);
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
    const release = () => { reader.release(held); held.clear(); };
    void remaining().finally(() => {
      const loaded = reader.version;
      release();
      if (!signal.aborted && loaded !== reader.version) publish();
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
    signal.throwIfAborted();
    const times = new Map(build.manifest.frames.map(frame => [frame.id, Date.parse(frame.validTime)]));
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

  function retry() { if (!loading.peek()) retries.value++; }
  // A read that lost tiles reads again once the network is back or the page is shown again.
  let wasOnline = online.peek();
  function retryMissing() {
    if (failed.peek()) retry();
    else if (hourScores.peek()?.failed) retryHours.value++;
  }
  const stopNetwork = effect(() => { const on = online.value; if (on && !wasOnline) retryMissing(); wasOnline = on; });
  const shown = () => { if (document.visibilityState === 'visible' && navigator.onLine !== false) retryMissing(); };
  document.addEventListener('visibilitychange', shown);

  return {
    profile, loading, failed, offlineRouteDays, taskGround, complete, score, shownHourConditions, chart, sensitivity,
    retry, retryMissing,
    debounceSpeed() { debounce = true; },
    clear() {
      forecast.dispose();
      forecast = new RouteForecast(host.api);
      hourScores.value = null;
    },
    dispose() {
      stopProfile(); stopWinds(); stopHours(); stopNetwork();
      document.removeEventListener('visibilitychange', shown);
      forecast.dispose();
    }
  };
}
