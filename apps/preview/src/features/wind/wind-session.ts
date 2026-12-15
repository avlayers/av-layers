import { normalizeLon } from '@av/contracts/geometry';
import type { ForecastRequestHandle, ForecastRequestSpec, PinnedBuild, PreparationBudget } from '@av/client';
import { renderedFrames } from '@av/contracts/publication';
import { type WindDataCache, type WindPreparedGrid, WindCapacityError, WindDataSource } from '@av/client/wind';
import { STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import type { MapBoundsPort, Bounds } from '../map/viewport-policy';
import { cameraBounds, coversBounds, windBounds } from '../map/viewport-policy';
import type { WindField } from './wind-overlay';
import { WIND_STOPS, type WindHeight, type WindStatus } from './wind-model';
import { SelectionTrace, traceMark } from '../../platform/trace';
import { constrainedNetwork, onNetworkChange } from '../../platform/network';
import { windDetailMissed } from '../../platform/discovery';
import { ALOFT_M } from '../sites/launch-fit';

interface WindSchedulerPort {
  fetch: typeof fetch;
  request?: (spec: ForecastRequestSpec) => ForecastRequestHandle;
}
interface WindCachePort {
  isBuildUnavailable(buildId: string): boolean;
  readonly allocatedBytes: number;
  clear(): void;
  onRelease?: (() => void) | null;
  evictUnreferenced?: () => number;
}

interface WindSessionOptions {
  readonly apiBaseUrl: string;
  readonly map: MapBoundsPort;
  readonly lowMemory: boolean;
  readonly scheduler: WindSchedulerPort;
  readonly cache: WindCachePort;
  readonly budget?: PreparationBudget;
  readonly selectedPending?: (pending: boolean) => void;
  readonly relieveDisplay?: () => boolean;
  readonly overlay: { setWindActive(active: boolean, resident: boolean): void };
  readonly field: { install?(field: WindField, prepared: WindPreparedGrid | null, mode: 'replace' | 'swap', frame?: string | null): void; setField(field: WindField, mode: 'replace' | 'swap', frame?: string | null): void; setPrepared(prepared: WindPreparedGrid | null, frame?: string | null): void; clear(): void };
  readonly publish: {
    status(status: WindStatus): void;
    quality(overview: boolean): void;
    displayed(displayed: boolean): void;
    reservation(): void;
    pointWind(): void;
  };
  readonly state: () => {
    build: PinnedBuild | null; selectedFrame: string | null; height: WindHeight; visible: boolean;
    /** The slider height that leaving Ground or Top of lift returns to. */
    fixedHeight?: number;
    mapReady: boolean; expired: boolean; mapFailed: boolean; aborted: boolean;
  };
  /** The hour on screen (`PresentationClock.displayed`); wind installs only for it. */
  readonly shownHour: () => { build: PinnedBuild; frame: string } | null;
  readonly replacementFailed: () => boolean;
}

interface WindView { zoom: number; build: PinnedBuild; frame: string; bounds: Bounds; source: WindDataSource }
interface WindJob extends WindView {
  controller: AbortController;
  status: 'loading' | 'ready';
  heights: Set<WindHeight>;
  done: Promise<void>;
  aloftFailed?: boolean;
}
interface Failure { attempts: number; retryAt: number | null }
/** How long the pilot stays on an hour and height before its neighbouring heights warm. */
const WARM_DWELL_MS = 600;
/** Maximum frames acquired/prepared in the background on Save-Data / 2G connections. */
const CONSTRAINED_HORIZON_FRAMES = 2;
interface WindPreparation { job: WindJob; height: WindHeight; controller: AbortController }
interface WindUpgrade { job: WindJob; source: WindDataSource; controller: AbortController; view: string; height: WindHeight }

export interface WindSession {
  update(): void;
  reconcile(): void;
  clear(): void;
  heightChanged(previous: WindHeight): void;
  /** Shows `target`'s wind, or none when its field is not ready. */
  showHour(target: { build: PinnedBuild; frame: string }): void;
  /** Whether `target` can show now: wind is off, or its field is ready at this height and view. */
  canShow(target: { build: PinnedBuild; frame: string }): boolean;
  /** The app's frame intent (selected first); horizon warming follows it while it leads with the selected frame. */
  preferFrames(frames: readonly string[], near?: number): void;
  /** Frames in the active warming/readiness window (full `ordered()` when unconstrained, capped to `near` on Save-Data / 2G). */
  readonly horizonFrames: readonly string[];
  readonly ready: ReadonlyMap<string, ReadonlySet<WindHeight>>;
  readonly staged: { build: PinnedBuild; frame: string; height: WindHeight } | null;
  readonly failed: ReadonlyMap<string, { attempts: number; retryAt: number | null }>;
  readonly horizonNumericRemaining: number | null;
  readonly memory: { numericBytes: number; preparedBytes: number; fieldSamplerBytes: number; horizonNumericRemaining: number | null; budgetUsed: number; budgetLimit: number | null };
  readonly displayed: boolean;
  readonly resident: boolean;
  readonly preparation: { promised: number; admitted: number; ready: number; limited: boolean };
  readonly current: { build: PinnedBuild; frame: string; source: WindDataSource } | null;
  readonly installed: { build: PinnedBuild; frame: string; source: WindDataSource; height: WindHeight; isOverview: boolean } | null;
  destroy(): void;
}

/**
 * Heights to ready next to `height`, most likely switch first: one stop either side and the Top of lift and Ground
 * buttons (or, from a button, the slider height a tap returns to, the other button, and that height's neighbours; a
 * drag passes through the stops on its way). Four, so with the grid on screen they fit the prepared-grid store.
 */
export function warmOrder(height: WindHeight, fixedHeight: number | undefined): WindHeight[] {
  const stop = (index: number) => WIND_STOPS[index], at = typeof height === 'number' ? WIND_STOPS.indexOf(height) : -1;
  const fixed = fixedHeight !== undefined && WIND_STOPS.includes(fixedHeight) ? WIND_STOPS.indexOf(fixedHeight) : -1;
  const order = typeof height === 'number'
    ? [stop(at + 1), stop(at - 1), 'lift', 'surface']
    : [stop(fixed), height === 'lift' ? 'surface' : 'lift', fixed < 0 ? undefined : stop(fixed + 1), fixed < 0 ? undefined : stop(fixed - 1)];
  return [...new Set(order.filter((item): item is WindHeight => item !== undefined && item !== height))];
}

export function createWindSession(options: WindSessionOptions): WindSession {
  const { map, publish, field, state } = options;
  const jobs = new Map<string, WindJob>(), failures = new Map<string, Failure>();
  const parked = new Map<string, WindJob>();
  const inflight = new Set<WindJob>();
  let build: PinnedBuild | null = null, installed: WindJob | null = null, installedHeight: WindHeight = 'surface';
  let displayFailure: { job: WindJob; height: WindHeight } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null, timerAt = 0, preparationTimer: ReturnType<typeof setTimeout> | null = null, expiryTimer: ReturnType<typeof setTimeout> | null = null, upgradeTimer: ReturnType<typeof setTimeout> | null = null;
  let warmTimer: ReturnType<typeof setTimeout> | null = null, warm: { job: WindJob; height: WindHeight | null; controller: AbortController } | null = null;
  let destroyed = false, numericBlocked = false, acquisitionBlocked = false, preparationBlocked = false, direction = 1, lastFrame: string | null = null, viewKey = '';
  let preferred: readonly string[] = [];
  let preferredNear: number | null = null;
  let blockedNumericBytes = 0, blockedSharedBytes = 0, pending: boolean | undefined, upgradeKey = '';
  let preparing: WindPreparation | null = null, upgrade: WindUpgrade | null = null;
  let upgradeBlocked: { resource: 'numeric' | 'preparation'; bytes: number } | null = null;
  const narrowPlans = new Set<string>(), trace = new SelectionTrace();
  const isCapacity = (error: unknown) => error instanceof WindCapacityError || (error instanceof Error && ('code' in error && error.code === 'capacity' || error instanceof RangeError && /byte budget/.test(error.message)));
  const sharedBytes = () => options.budget?.used ?? options.cache.allocatedBytes;
  const admissionBlocked = () => numericBlocked || acquisitionBlocked;
  const blocked = () => admissionBlocked() || preparationBlocked;
  const releaseAdmission = () => { numericBlocked = false; acquisitionBlocked = false; blockedNumericBytes = 0; upgradeKey = ''; };
  const releasePreparation = () => { preparationBlocked = false; blockedSharedBytes = 0; };
  const releaseLimit = () => { releaseAdmission(); releasePreparation(); };
  const planToken = (frame: string) => {
    const camera = cameraBounds(map), padded = windBounds(map, options.lowMemory);
    return `${frame}:${camera.join(',')}:${padded.join(',')}`;
  };
  const coversJob = (job: WindJob, camera = cameraBounds(map)) => job.build === state().build && coversBounds(job.bounds, camera);
  const trimHistory = () => {
    const height = state().height;
    for (const job of [...jobs.values(), ...parked.values()]) job.source.trimHeights?.(height);
    upgrade?.source.trimHeights(height);
  };
  const capacity = (frame: string, error: unknown, phase: 'acquisition' | 'preparation') => {
    const numeric = phase === 'acquisition' && error instanceof WindCapacityError && error.resource === 'numeric';
    cancelWarm();
    const beforeNumeric = options.cache.allocatedBytes, beforeShared = sharedBytes();
    options.cache.evictUnreferenced?.();
    if (!numeric) trimHistory();
    const prior = parked.entries().next().value;
    const selectedReady = usableAt(selected());
    if (sharedBytes() >= beforeShared && (prior || frame === state().selectedFrame || !selectedReady)) {
      const distant = [...ordered()].reverse().map(key => jobs.get(key)).find(job => job && job.frame !== frame && job !== installed && job.status === 'ready');
      const victim = prior?.[1] ?? distant;
      if (victim) {
        if (prior) parked.delete(prior[0]); else jobs.delete(victim.frame);
        dispose(victim);
      }
    }
    options.cache.evictUnreferenced?.();
    const numericFreed = options.cache.allocatedBytes < beforeNumeric;
    const sharedFreed = sharedBytes() < beforeShared;
    if (phase === 'preparation') {
      preparationBlocked = !sharedFreed;
      blockedSharedBytes = sharedBytes();
      if (!preparationBlocked) schedulePreparation();
      return;
    }
    const displayCanHelp = frame === state().selectedFrame && !numeric && !!options.relieveDisplay?.();
    if (numeric) {
      numericBlocked = !numericFreed;
      blockedNumericBytes = options.cache.allocatedBytes;
      if (!numericBlocked) { upgradeKey = ''; narrowPlans.clear(); }
    } else {
      acquisitionBlocked = !(sharedFreed || numericFreed || displayCanHelp);
      blockedSharedBytes = sharedBytes();
      if (!acquisitionBlocked) { upgradeKey = ''; narrowPlans.clear(); }
    }
    if (!admissionBlocked()) schedule();
    if (!preparationBlocked) schedulePreparation();
  };
  const active = () => {
    const s = state();
    return !destroyed && s.visible && s.mapReady && !s.expired && !s.mapFailed && !s.aborted && !!s.build?.manifest.mapData && s.build.expiresAtMs > Date.now() && !!s.selectedFrame;
  };
  const selected = () => { const s = state(); return s.selectedFrame ? jobs.get(s.selectedFrame) : undefined; };
  const readyAt = (job: WindJob | undefined, height: WindHeight) => !!job && job.status === 'ready' && job.heights.has(height) && (typeof job.source.hasPrepared !== 'function' || job.source.hasPrepared(height)) && (typeof job.source.hasField !== 'function' || job.source.hasField(height));
  /** A job of the live build. One that no longer covers the camera stays installed until its replacement is ready. */
  const live = (job: WindJob | undefined): job is WindJob => {
    const s = state();
    return !!job && !!s.build && !s.expired && job.build === s.build && s.build.expiresAtMs > Date.now();
  };
  const usableAt = (job: WindJob | undefined, height?: WindHeight): boolean => {
    return live(job) && (height === undefined || readyAt(job, height)) && coversBounds(job.bounds, cameraBounds(map));
  };
  function setPending(value: boolean): void {
    if (pending === value) return;
    pending = value; options.selectedPending?.(value);
  }
  function schedule(delay = 0): void {
    const at = Date.now() + Math.max(0, delay);
    if (destroyed || !build || timer !== null && timerAt <= at) return;
    if (timer !== null) clearTimeout(timer);
    timerAt = at;
    timer = setTimeout(() => { timer = null; pump(); }, Math.max(0, delay));
  }
  function cancelTimers(): void {
    for (const id of [timer, preparationTimer, expiryTimer, upgradeTimer]) if (id !== null) clearTimeout(id);
    timer = preparationTimer = expiryTimer = upgradeTimer = null;
  }
  function cancelPreparation(): void {
    const previous = preparing; preparing = null;
    previous?.controller.abort();
  }
  function cancelUpgrade(): void {
    if (upgradeTimer !== null) { clearTimeout(upgradeTimer); upgradeTimer = null; }
    const previous = upgrade; upgrade = null;
    previous?.controller.abort(); previous?.source.dispose();
    upgradeKey = ''; upgradeBlocked = null;
  }
  function clearField(): void {
    const cleared = installed;
    installed = null;
    // A field replaced in the same task never left the screen.
    if (cleared) queueMicrotask(() => { if (!installed) traceMark('av:cleared', { frame: cleared.frame, layer: 'wind', buildId: cleared.build.manifest.buildId }); });
    try { field.clear(); }
    finally { publish.displayed(false); publish.quality(false); publish.pointWind(); }
  }
  function clearPresentation(job: WindJob | undefined, height: WindHeight): void {
    try { clearField(); }
    catch { if (job) displayFailure = { job, height }; }
  }
  function dispose(job: WindJob): void {
    if (displayFailure?.job === job) displayFailure = null;
    if (preparing?.job === job) cancelPreparation();
    if (upgrade?.job === job) cancelUpgrade();
    if (warm?.job === job) cancelWarm();
    try { if (installed === job) clearPresentation(job, installedHeight); }
    finally { job.controller.abort(); job.source.dispose(); }
  }
  function cancelWarm(): void {
    if (warmTimer !== null) clearTimeout(warmTimer);
    warmTimer = null; warm?.controller.abort(); warm = null;
  }
  /** When launches are active (`z >= 6`), prefetch and retain `ALOFT_M` (750 m) on overview sources alongside surface so lee rotors are detected. */
  function ensureAloft(): void {
    const job = installed;
    if (!destroyed && active() && !blocked() && job?.source.isOverview && !job.aloftFailed && map.getZoom() >= 6 && job.source.hasHeight?.('surface') && !job.source.hasHeight(ALOFT_M)) {
      void job.source.loadHeight?.(ALOFT_M, undefined, false).then(() => { if (!destroyed && installed === job) publish.pointWind(); }, () => { job.aloftFailed = true; });
    }
  }
  /** Once the hour on screen shows at this height and the pilot dwells, ready the heights next to it so a switch is instant. */
  function scheduleWarm(): void {
    const s = state(), job = selected();
    if (destroyed || warmTimer !== null || options.lowMemory || blocked() || !job || installed !== job || installedHeight !== s.height || warm?.job === job && warm.height === s.height) return;
    warmTimer = setTimeout(() => { warmTimer = null; void runWarm(); }, WARM_DWELL_MS);
  }
  async function runWarm(): Promise<void> {
    const s = state(), job = selected();
    if (destroyed || !active() || blocked() || !job || installed !== job || installedHeight !== s.height || upgrade || upgradeTimer !== null
      || constrainedNetwork() || globalThis.document?.hidden) return;
    if (warm && warm.job !== job) cancelWarm();
    // A height change keeps chunk fetches in flight (aborting one would make a quick switch back wait for it to drain);
    // zoomed in, the switch's own preparation cancels a grid fill.
    const controller = warm?.controller ?? new AbortController(), current = warm = { job, height: s.height, controller };
    const heights = warmOrder(s.height, s.fixedHeight);
    job.source.keepHeights?.(heights);
    for (const height of heights) {
      if (controller.signal.aborted || warm !== current || selected() !== job) return;
      // A pending reload may replace the job: stop, and let the upgrade's end start warming again if it is not adopted.
      if (upgrade || upgradeTimer !== null) { warm = { ...current, height: null }; return; }
      await job.source.warmHeight?.(height, controller.signal);
    }
  }
  function reset(): void {
    cancelTimers(); cancelPreparation(); cancelUpgrade(); cancelWarm();
    try { clearField(); }
    finally {
      for (const job of jobs.values()) dispose(job);
      for (const job of parked.values()) dispose(job);
      cancelTimers();
      parked.clear(); narrowPlans.clear();
      displayFailure = null;
      jobs.clear(); failures.clear(); releaseLimit(); build = null; lastFrame = null; viewKey = '';
      setPending(false); options.overlay.setWindActive(false, false); publish.status('unavailable'); publish.reservation();
    }
  }
  function ordered(): string[] {
    const s = state();
    if (!s.build || !s.selectedFrame) return [];
    const frames = renderedFrames(s.build.manifest).map(frame => frame.id), index = frames.indexOf(s.selectedFrame);
    if (index < 0) return [];
    if (preferred[0] === s.selectedFrame) {
      const known = new Set(frames), hinted = preferred.filter(frame => known.has(frame));
      if (hinted.length === frames.length) return [...hinted];
    }
    return frames.slice().sort((a, b) => {
      const da = frames.indexOf(a) - index, db = frames.indexOf(b) - index;
      return Math.abs(da) - Math.abs(db) || (db * direction - da * direction);
    });
  }
  function horizonLimit(total: number): number {
    if (total <= 0) return 0;
    if (!constrainedNetwork()) return total;
    const cap = preferredNear !== null && preferredNear > 0 ? Math.min(preferredNear, CONSTRAINED_HORIZON_FRAMES) : CONSTRAINED_HORIZON_FRAMES;
    return Math.max(1, Math.min(total, cap));
  }
  function allowedFrames(): string[] {
    const frames = ordered();
    return frames.slice(0, horizonLimit(frames.length));
  }
  function horizonWindow(): string[] {
    const s = state();
    if (!s.build) return [];
    const frames = s.selectedFrame ? ordered() : renderedFrames(s.build.manifest).map(frame => frame.id);
    return frames.slice(0, horizonLimit(frames.length));
  }
  function pruneLoading(): void {
    // Loading hours past the active window and the six that pump() would load next stop, so they free their requests.
    const kept = new Set<string>();
    const s = state();
    if (s.selectedFrame) kept.add(s.selectedFrame);
    let room = 7;
    for (const frame of allowedFrames()) {
      if (!room) break;
      kept.add(frame);
      if (jobs.get(frame)?.status !== 'ready' && !failures.has(frame)) room--;
    }
    if (kept.size) for (const [frame, job] of [...jobs]) if (job.status === 'loading' && job !== installed && !kept.has(frame)) { jobs.delete(frame); dispose(job); }
  }
  function prepare(job: WindJob, height: WindHeight): boolean {
    if (!usableAt(job)) return false;
    if (readyAt(job, height)) return true;
    const complete = (prepared: WindPreparedGrid | null | undefined) => {
      if (!prepared) {
        if (jobs.get(job.frame) === job) { jobs.delete(job.frame); dispose(job); recordFailure(job.frame); }
        return false;
      }
      job.source.field?.(height);
      job.heights.add(height);
      failures.delete(job.frame);
      return true;
    };
    const failed = (error: unknown) => {
      if (isCapacity(error)) { capacity(job.frame, error, 'preparation'); return false; }
      if (jobs.get(job.frame) === job) { jobs.delete(job.frame); dispose(job); recordFailure(job.frame); }
      return false;
    };
    if (job.source.hasPrepared?.(height)) {
      try { return complete(job.source.prepare(height)); } catch (error) { return failed(error); }
    }
    if (preparing?.job === job && preparing.height === height) return false;
    if (preparing) {
      if (job !== selected() && preparing.height === height) return false;
      cancelPreparation();
    }
    const task: WindPreparation = { job, height, controller: new AbortController() };
    preparing = task;
    let completed = false;
    const current = () => preparing === task && !destroyed && !task.controller.signal.aborted
      && jobs.get(job.frame) === job && state().height === height && usableAt(job);
    void job.source.prepareAsync(height, { signal: task.controller.signal }).then(prepared => {
      if (current()) { completed = true; complete(prepared); }
    }).catch(error => { if (current()) { completed = true; failed(error); } }).finally(() => {
      if (preparing !== task && !completed) return;
      if (preparing === task) preparing = null;
      if (destroyed || build !== job.build || !active()) return;
      reconcile(); schedule(); schedulePreparation();
    });
    return false;
  }
  function install(job: WindJob, height: WindHeight): boolean {
    const current = () => !destroyed && build === job.build && selected() === job && state().height === height;
    if (!current() || !readyAt(job, height) || displayFailure?.job === job && displayFailure.height === height) return false;
    try {
      const prepared = job.source.prepare(height);
      if (!prepared) return false;
      const sampler = typeof job.source.field === 'function' ? job.source.field(height) : {
        sample: (lat: number, lon: number) => {
          const sample = job.source.sample(lat, normalizeLon(lon), height);
          const status = sample.status === 'valid' ? STATUS_VALID : sample.status === 'no-lift' ? STATUS_NO_LIFT : sample.status === 'outside' ? STATUS_OUTSIDE : STATUS_UNAVAILABLE;
          return { ...sample, status };
        }
      };
      if (field.install) field.install(sampler, prepared, 'replace', job.frame);
      else {
        field.setField(sampler, 'replace', job.frame);
        if (!current()) return false;
        field.setPrepared(prepared, job.frame);
      }
      if (!current()) return false;
      installed = job; installedHeight = height;
      displayFailure = null;
      trace.mark('av:uploaded', { build: job.build, layer: 'wind', frame: job.frame }, job.bounds.join());
      publish.displayed(true); publish.quality(job.source.isOverview === true); publish.pointWind();
      ensureAloft();
      return true;
    } catch (error) {
      if (!current()) return false;
      if (isCapacity(error)) capacity(job.frame, error, 'preparation');
      else {
        displayFailure = { job, height };
        try { clearField(); } catch { /* Keep failed presentation detached while healthy data stays retained. */ }
      }
      return false;
    }
  }
  function reconcile(): void {
    if (destroyed) return;
    const s = state(), shown = options.shownHour(), job = selected();
    if (installed && (installedHeight !== s.height || !live(installed))) clearPresentation(job, s.height);
    const matches = !!shown && shown.build === s.build && shown.frame === s.selectedFrame;
    if (matches && usableAt(job, s.height) && job && (installed !== job || installedHeight !== s.height)) {
      if (installed) clearPresentation(job, s.height);
      install(job, s.height);
    }
    if (destroyed || build !== s.build) return;
    const available = usableAt(job, s.height);
    const failure = s.selectedFrame ? failures.get(s.selectedFrame) : undefined;
    const displayFailed = displayFailure?.job === job && displayFailure?.height === s.height;
    setPending(active() && !available && !blocked() && (!failure || job?.status === 'loading'));
    publish.status(options.replacementFailed() || failure || displayFailed ? 'unavailable' : available ? 'ready' : active() ? 'loading' : 'unavailable');
    options.overlay.setWindActive(active(), jobs.size > 0);
    publish.reservation();
    ensureAloft();
    scheduleWarm();
  }
  function schedulePreparation(): void {
    if (destroyed || !build || preparationTimer !== null || preparationBlocked || preparing) return;
    preparationTimer = setTimeout(() => {
      preparationTimer = null;
      if (!active()) return;
      const height = state().height;
      const job = allowedFrames().map(frame => jobs.get(frame)).find(value => value?.status === 'ready' && !readyAt(value, height));
      if (!job) return;
      if (prepare(job, height)) { reconcile(); schedulePreparation(); }
    }, 0);
  }
  function recordFailure(frame: string): void {
    const attempts = (failures.get(frame)?.attempts ?? 0) + 1;
    const retryAt = attempts >= 4 ? null : Date.now() + 30_000;
    failures.set(frame, { attempts, retryAt });
    if (retryAt !== null) schedule(retryAt - Date.now());
  }
  function makeSource(target: PinnedBuild, foreground: boolean, lowFetch = !foreground): WindDataSource {
    return new WindDataSource(options.apiBaseUrl, {
      fetchImpl: lowFetch ? (input, init) => options.scheduler.fetch(input, { ...init, priority: 'low' } as RequestInit) : options.scheduler.fetch,
      ...(options.scheduler.request ? { request: options.scheduler.request } : {}),
      cache: options.cache as WindDataCache, budget: options.budget, priority: foreground ? 'foreground' : 'background',
      horizon: Math.max(1, horizonLimit(renderedFrames(target.manifest).length)), overviewForHorizon: true, coalesceSpans: true
    });
  }
  function start(frame: string, foreground: boolean): void {
    const s = state();
    if (!s.build || inflight.size >= 8) return;
    const token = planToken(frame);
    if (narrowPlans.has(token)) return;
    const bounds = windBounds(map, options.lowMemory), core = cameraBounds(map), controller = new AbortController();
    const source = makeSource(s.build, foreground);
    const job: WindJob = { zoom: map.getZoom(), build: s.build, frame, bounds, controller, source, status: 'loading', heights: new Set(), done: Promise.resolve() };
    jobs.set(frame, job); inflight.add(job);
    // Every pan restarts the background hours: offline, away from saved launches, each would ask for detail the device lacks first.
    const overview = !foreground && windDetailMissed(s.build.manifest.buildId);
    job.done = source.load({ build: job.build, frame, bounds, core, height: state().height, signal: controller.signal, overview }).then(status => {
      if (jobs.get(frame) !== job || controller.signal.aborted || destroyed) return;
      if (status === 'ready') {
        if (source.admitted) job.bounds = [...source.admitted] as Bounds;
        if (!coversBounds(job.bounds, cameraBounds(map))) {
          if (jobs.get(frame) === job) jobs.delete(frame);
          source.dispose(); narrowPlans.add(token); return;
        }
        narrowPlans.delete(token); job.status = 'ready';
      } else {
        jobs.delete(frame); source.dispose(); recordFailure(frame);
      }
    }, error => {
      if (jobs.get(frame) !== job || controller.signal.aborted || destroyed) return;
      jobs.delete(frame); source.dispose();
      if (isCapacity(error)) capacity(frame, error, 'acquisition');
      else recordFailure(frame);
    }).finally(() => {
      inflight.delete(job);
      if (destroyed || build !== job.build || !active()) return;
      if (controller.signal.aborted) { schedule(); return; }
      const current = selected();
      if (!preparationBlocked && current?.status === 'ready') prepare(current, state().height);
      reconcile(); schedule(); schedulePreparation();
    });
  }
  function scheduleUpgrade(): void {
    if (upgradeTimer !== null || upgrade || destroyed || admissionBlocked()) return;
    const job = selected(), stride = job?.status === 'ready' ? job.source.overviewStride : null;
    if (!job || typeof stride !== 'number') return;
    const key = `${job.build.manifest.buildId}:${job.frame}:${stride}:${cameraBounds(map).join(',')}`;
    if (key === upgradeKey) return;
    upgradeTimer = setTimeout(() => {
      upgradeTimer = null;
      if (destroyed || !active() || admissionBlocked() || selected() !== job) return;
      const current = selected();
      if (!current || current.source !== job.source) return;
      upgradeKey = key;
      const bounds = windBounds(map, options.lowMemory), core = cameraBounds(map);
      const source = makeSource(job.build, false, false);
      const attempt: WindUpgrade = { job, source, controller: new AbortController(), view: viewKey, height: state().height };
      upgrade = attempt;
      const relevant = () => upgrade === attempt && !destroyed && !attempt.controller.signal.aborted
        && selected() === job && viewKey === attempt.view && state().height === attempt.height;
      void (async () => {
        let adopted = false, failure: 'numeric' | 'preparation' | null = null;
        try {
          const status = await source.load({ build: job.build, frame: job.frame, bounds, core, finerThan: stride, height: attempt.height, signal: attempt.controller.signal });
          if (!relevant()) return;
          const admitted = source.admitted, camera = cameraBounds(map);
          const finer = status === 'ready' && !!admitted && coversBounds(admitted, camera)
            && !(source.isOverview && (source.overviewStride == null || source.overviewStride >= stride));
          if (!finer) return;
          const prepared = await source.prepareAsync(attempt.height, { signal: attempt.controller.signal });
          if (!relevant() || !prepared || !coversBounds(admitted, cameraBounds(map)) || !source.field(attempt.height)) return;
          const replacement: WindJob = { zoom: map.getZoom(), build: job.build, frame: job.frame, bounds: [...admitted] as Bounds, controller: attempt.controller, source, status: 'ready', heights: new Set([attempt.height]), done: Promise.resolve() };
          source.promote();
          jobs.set(job.frame, replacement); upgrade = null; adopted = true; upgradeBlocked = null;
          dispose(job);
          reconcile(); schedule(); schedulePreparation();
        } catch (error) {
          if (relevant() && isCapacity(error)) failure = error instanceof WindCapacityError && error.resource === 'numeric' ? 'numeric' : 'preparation';
        } finally {
          if (upgrade === attempt) upgrade = null;
          if (!adopted) { source.dispose(); scheduleWarm(); }
          if (failure) upgradeBlocked = { resource: failure, bytes: failure === 'numeric' ? options.cache.allocatedBytes : sharedBytes() };
        }
      })();
    }, 150);
  }
  function pump(): void {
    if (build !== state().build || !active()) { setPending(false); return; }
    const s = state(), frames = allowedFrames(), current = selected();
    if (!current && s.selectedFrame) {
      const failure = failures.get(s.selectedFrame);
      if (!admissionBlocked() && (!failure || failure.retryAt !== null && failure.retryAt <= Date.now())) start(s.selectedFrame, true);
    }
    const selectedJob = selected();
    if (!preparationBlocked && selectedJob?.status === 'ready' && !readyAt(selectedJob, s.height)) prepare(selectedJob, s.height);
    reconcile();
    const selectedFailure = s.selectedFrame ? failures.get(s.selectedFrame) : undefined;
    if (!admissionBlocked() && (readyAt(selected(), s.height) || !selected() && selectedFailure && (selectedFailure.retryAt === null || selectedFailure.retryAt > Date.now()))) {
      let background = [...jobs.values()].filter(job => job.status === 'loading' && job.frame !== s.selectedFrame).length;
      for (const frame of frames) {
        if (background >= 6) break;
        const failure = failures.get(frame);
        if (jobs.has(frame) || failure && (failure.retryAt === null || failure.retryAt > Date.now())) continue;
        start(frame, false); background++;
      }
    }
    schedulePreparation();
    const allowed = new Set(frames);
    const deadlines = [...failures].flatMap(([frame, failure]) => (frame === s.selectedFrame || allowed.has(frame)) && failure.retryAt !== null && failure.retryAt > Date.now() ? [failure.retryAt] : []);
    if (deadlines.length && !admissionBlocked()) schedule(Math.min(...deadlines) - Date.now());
    scheduleUpgrade();
  }
  function update(): void {
    if (destroyed) return;
    displayFailure = null;
    const s = state();
    if (!active() || !s.build || !s.selectedFrame) { reset(); return; }
    const camera = cameraBounds(map);
    if (build && build !== s.build) reset();
    if (!build) {
      const selectedBuild = s.build;
      const expire = () => {
        if (build !== selectedBuild) return;
        const remaining = selectedBuild.expiresAtMs - Date.now();
        if (remaining <= 0) reset();
        else expiryTimer = setTimeout(expire, Math.min(2_147_483_647, remaining));
      };
      expiryTimer = setTimeout(expire, Math.min(2_147_483_647, selectedBuild.expiresAtMs - Date.now()));
    }
    build = s.build;
    const nextView = `${map.getZoom()}:${camera.join(',')}`;
    if (viewKey && viewKey !== nextView) {
      cancelUpgrade();
      failures.clear();
      if (narrowPlans.size > 32) narrowPlans.clear();
      if (![...jobs.values(), ...parked.values()].some(job => coversJob(job, camera))) releaseAdmission();
    }
    viewKey = nextView;
    const covers = (job: WindJob) => coversJob(job, camera);
    const restored = new Map<string, WindJob>();
    for (const [frame, job] of parked) if (covers(job)) restored.set(frame, job);
    for (const [frame, job] of [...parked]) if (job !== installed && !restored.has(frame) && !covers(job) && [...jobs.values()].some(item => !covers(item))) { parked.delete(frame); dispose(job); }
    for (const [frame, job] of [...jobs]) {
      if (covers(job)) continue;
      jobs.delete(frame);
      if (preparing?.job === job) cancelPreparation();
      if (job.status === 'ready' && job.build === s.build && !restored.has(frame)) {
        const previous = parked.get(frame);
        if (previous && previous !== job) dispose(previous);
        parked.set(frame, job);
      } else dispose(job);
    }
    for (const [frame, job] of restored) {
      const current = jobs.get(frame);
      if (current && covers(current)) { if (current !== job) parked.set(frame, job); continue; }
      if (current && current !== job) dispose(current);
      parked.delete(frame); jobs.set(frame, job);
    }
    // A warm for a job no longer selected (parked by a pan or zoom) stops; a small pan keeps the job and its fills.
    if (warm && warm.job !== selected()) cancelWarm();
    // A selected hour restored from parked by a pan back is foreground again.
    if (restored.has(s.selectedFrame)) selected()?.source.promote?.();
    if (lastFrame !== s.selectedFrame) {
      cancelUpgrade();
      // The hour left behind, live or parked by a pan, goes to the background and gives its warmed heights back to the cache.
      const keepAloft = map.getZoom() >= 6 ? ALOFT_M : undefined;
      for (const left of lastFrame ? [jobs.get(lastFrame), parked.get(lastFrame)] : []) {
        const previousSource = left?.source as (WindDataSource & { setPriority?: (priority: 'foreground' | 'background') => void }) | undefined;
        previousSource?.setPriority?.('background');
        previousSource?.trimHeights?.(s.height, keepAloft);
      }
      cancelWarm();
      const frames = renderedFrames(s.build.manifest).map(frame => frame.id), previous = lastFrame ? frames.indexOf(lastFrame) : -1, next = frames.indexOf(s.selectedFrame);
      if (previous >= 0 && next >= 0 && previous !== next) direction = next > previous ? 1 : -1;
      lastFrame = s.selectedFrame;
      if (!selected()) {
        const loading = [...jobs.values()].filter(job => job.status === 'loading');
        if (loading.length > 6) {
          const victim = [...ordered()].reverse().map(frame => jobs.get(frame)).find(job => job?.status === 'loading' && job !== installed);
          if (victim) { jobs.delete(victim.frame); dispose(victim); }
        }
      }
      if (!selected()) releaseAdmission();
      if (constrainedNetwork()) pruneLoading();
      selected()?.source.promote?.();
    }
    if (timer !== null) { clearTimeout(timer); timer = null; }
    pump();
  }
  const released = () => {
    if (destroyed) return;
    if (upgradeBlocked && (upgradeBlocked.resource === 'numeric' ? options.cache.allocatedBytes : sharedBytes()) < upgradeBlocked.bytes) {
      upgradeBlocked = null; upgradeKey = ''; schedule();
    }
    if (!blocked()) return;
    const evicted = options.cache.evictUnreferenced?.() ?? 0;
    let wakeAdmission = false, wakePreparation = false;
    if (numericBlocked && options.cache.allocatedBytes < blockedNumericBytes && (evicted > 0 || options.cache.allocatedBytes < blockedNumericBytes)) {
      numericBlocked = false; wakeAdmission = true;
    }
    if ((acquisitionBlocked || preparationBlocked) && sharedBytes() < blockedSharedBytes) {
      if (acquisitionBlocked) { acquisitionBlocked = false; wakeAdmission = true; }
      if (preparationBlocked) { preparationBlocked = false; wakePreparation = true; }
    }
    if (wakeAdmission) { upgradeKey = ''; narrowPlans.clear(); schedule(); }
    if (wakePreparation) schedulePreparation();
  };
  if ('onRelease' in options.cache) options.cache.onRelease = released;
  const unsubscribe = options.budget?.onRelease(released);
  const unsubscribeNetwork = onNetworkChange(() => {
    if (destroyed) return;
    if (constrainedNetwork()) {
      cancelWarm();
      pruneLoading();
      const allowed = new Set(allowedFrames());
      if (preparing && preparing.job.frame !== state().selectedFrame && !allowed.has(preparing.job.frame)) cancelPreparation();
    }
    if (!active()) return;
    reconcile(); schedule(); schedulePreparation();
  });
  return {
    update, reconcile, clear: reset,
    heightChanged(previous) {
      const s = state();
      if (previous === s.height || destroyed) return;
      // The dwell starts again at the new height; warm fills already in flight finish.
      if (warmTimer !== null) { clearTimeout(warmTimer); warmTimer = null; }
      // The old height's loop stops at its next step; a warm restarts even on a return to that height.
      if (warm) warm = { ...warm, height: null };
      displayFailure = null;
      if (preparationTimer !== null) { clearTimeout(preparationTimer); preparationTimer = null; }
      cancelPreparation(); cancelUpgrade();
      failures.clear(); releaseLimit();
      const job = selected();
      if (installed && installedHeight !== s.height) clearPresentation(job, s.height);
      if (job?.status === 'ready') prepare(job, s.height);
      reconcile(); schedule(); schedulePreparation();
    },
    canShow(target) {
      const s = state();
      return destroyed || !active() || (target.build === s.build && target.frame === s.selectedFrame && usableAt(selected(), s.height));
    },
    showHour(target) {
      if (destroyed) return;
      const s = state(), job = selected();
      const fresh = active() && target.build === s.build && target.frame === s.selectedFrame && !!job && usableAt(job, s.height);
      // This hour's field from the previous view stays until the current view's is ready.
      if (installed && installed.build === target.build && installed.frame === target.frame && installedHeight === s.height && (!fresh || installed === job)) return;
      clearPresentation(job, s.height);
      if (fresh) install(job!, s.height);
    },
    preferFrames(frames, near) {
      const nextNear = typeof near === 'number' && Number.isFinite(near) ? Math.max(0, Math.floor(near)) : null;
      if (destroyed || frames.join() === preferred.join() && nextNear === preferredNear) return;
      preferred = [...frames];
      preferredNear = nextNear;
      pruneLoading();
      if (constrainedNetwork()) {
        const allowed = new Set(allowedFrames());
        if (preparing && preparing.job.frame !== state().selectedFrame && !allowed.has(preparing.job.frame)) cancelPreparation();
      }
      if (active()) publish.reservation();
      if (preferred.length) { schedule(); schedulePreparation(); }
    },
    get horizonFrames() { return horizonWindow(); },
    get ready() {
      return new Map([...jobs].filter(([, job]) => job.status === 'ready' && usableAt(job)).map(([frame, job]) => [frame, new Set([...job.heights].filter(height => usableAt(job, height)))]));
    },
    get staged() { const s = state(), job = selected(); return job && usableAt(job, s.height) ? { build: job.build, frame: job.frame, height: s.height } : null; },
    get failed() { return new Map(failures); },
    get horizonNumericRemaining() { return selected()?.source.memoryUsage?.().horizonNumericRemaining ?? null; },
    get memory() {
      let preparedBytes = 0, fieldSamplerBytes = 0;
      for (const job of [...jobs.values(), ...parked.values()]) {
        const memory = job.source.memoryUsage?.();
        preparedBytes += memory?.preparedBytes ?? 0; fieldSamplerBytes += memory?.fieldSamplerBytes ?? 0;
      }
      const snapshot = options.budget?.snapshot();
      return { numericBytes: options.cache.allocatedBytes,
        preparedBytes: snapshot?.['wind-prepared'] ?? preparedBytes,
        fieldSamplerBytes: snapshot?.['wind-sampler'] ?? fieldSamplerBytes,
        horizonNumericRemaining: selected()?.source.memoryUsage?.().horizonNumericRemaining ?? null,
        budgetUsed: options.budget?.used ?? options.cache.allocatedBytes, budgetLimit: options.budget?.limit ?? null };
    },
    get displayed() { return !!installed; },
    get resident() { return jobs.size + parked.size > 0; },
    get preparation() {
      const promised = horizonWindow().length, height = state().height;
      return { promised, admitted: jobs.size, ready: [...jobs.values()].filter(job => usableAt(job, height)).length, limited: blocked() };
    },
    get current() { const job = selected(); return job?.status === 'ready' && usableAt(job) ? job : null; },
    get installed() { return installed ? { build: installed.build, frame: installed.frame, source: installed.source, height: installedHeight, isOverview: installed.source.isOverview === true } : null; },
    destroy() {
      if (destroyed) return;
      try { reset(); }
      finally {
        destroyed = true; unsubscribe?.(); unsubscribeNetwork();
        if ('onRelease' in options.cache) options.cache.onRelease = null;
      }
    }
  };
}
