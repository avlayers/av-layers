import { normalizeLon } from '@av/contracts/geometry';
import { drawableFrames, type ForecastRequestHandle, type ForecastRequestSpec, type PinnedBuild, type PreparationBudget } from '@av/client';
import { renderedFrames } from '@av/contracts/publication';
import { type WindDataCache, type WindPreparedGrid, type WindReference, WindCapacityError, WindDataSource, preparedBounds } from '@av/client/wind';
import { STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID } from '@av/contracts/layers';
import type { MapBoundsPort, Bounds } from '../map/viewport-policy';
import { cameraBounds, coversBounds, windBounds } from '../map/viewport-policy';
import type { WindField, WindOverlay } from './wind-overlay';
import { isMslStopBelowGround, lowestAboveGroundMslStop, windStopsFor, type WindHeight, type WindStatus } from './wind-model';
import { SelectionTrace, traceMark, windBench } from '../../platform/trace';
import { constrainedNetwork, offWifi } from '../../platform/connection';
import { meteredNetwork, onNetworkChange } from '../../platform/network';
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
  readonly map: MapBoundsPort & { getCenter(): { lat: number; lng: number } };
  readonly lowMemory: boolean;
  readonly scheduler: WindSchedulerPort;
  readonly cache: WindCachePort;
  readonly budget?: PreparationBudget;
  readonly selectedPending?: (pending: boolean) => void;
  readonly relieveDisplay?: () => boolean;
  readonly field: Partial<Pick<WindOverlay, 'renderState' | 'onDraw'>> & {
    install?(field: WindField, prepared: WindPreparedGrid | null, mode: 'replace' | 'swap', frame?: string | null): void;
    setField(field: WindField, mode: 'replace' | 'swap', frame?: string | null): void;
    setPrepared(prepared: WindPreparedGrid | null, frame?: string | null): void;
    clear(): void;
  };
  readonly publish: {
    status(status: WindStatus): void;
    quality(overview: boolean): void;
    displayed(displayed: boolean): void;
    reservation(): void;
    pointWind(): void;
    groundM?(groundM: number | null): void;
    autoStep?(height: number): void;
  };
  readonly state: () => {
    build: PinnedBuild | null; selectedFrame: string | null; height: WindHeight; reference?: WindReference; visible: boolean;
    /** The ladder height that leaving Surface or Top of lift returns to. */
    fixedHeight?: number;
    mapReady: boolean; expired: boolean; mapFailed: boolean; aborted: boolean;
  };
  /** The hour on screen (`PresentationClock.displayed`); wind installs only for it. */
  readonly shownHour: () => { build: PinnedBuild; frame: string } | null;
  readonly replacementFailed: () => boolean;
}

interface WindView { zoom: number; build: PinnedBuild; frame: string; bounds: Bounds; source: WindDataSource }
interface WindJob extends WindView {
  speculative: boolean;
  controller: AbortController;
  status: 'loading' | 'ready';
  heights: Set<string>;
  done: Promise<void>;
  aloftFailed?: boolean;
  terrainWarmed?: boolean;
}
interface Failure { attempts: number; retryAt: number | null }
/** How long the pilot stays on an hour and height before its neighbouring heights warm. */
const WARM_DWELL_MS = 600;
/** Let a metered comparison (about 1.6 s between keys) settle before retrying a pruned neighbour. */
const PREFETCH_REST_MS = 2_000;
/** Maximum frames acquired/prepared in the background on Save-Data / 2G connections. */
const CONSTRAINED_HORIZON_FRAMES = 2;
/** Expected off-Wi-Fi window size before `preferFrames` arrives (`±6h` + selected + tomorrow), so `selected` and neighbours admit with the same horizon. */
const OFF_WIFI_HORIZON_FRAMES = 15;
/** Maximum frames acquired/prepared in the background on Wi-Fi, matching `frameIntent`'s Wi-Fi cap so 72–104 h builds keep detail in the 32 MiB cache across pans. */
const WIFI_HORIZON_FRAMES = 32;
interface WindPreparation { job: WindJob; height: WindHeight; reference: WindReference; controller: AbortController }
interface WindUpgrade { job: WindJob; source: WindDataSource; controller: AbortController; view: string; height: WindHeight; reference: WindReference }

export interface WindSession {
  update(): void;
  reconcile(): void;
  clear(): void;
  /** True when the session is active and has a failed frame, display, or wind-aloft load to retry. */
  readonly retryable: boolean;
  /** Retries failed frames, a failed display, or failed wind-aloft loading; returns true when any failure was cleared. */
  retry(): boolean;
  heightChanged(previous: WindHeight, previousReference?: WindReference): void;
  /** Shows `target`'s wind, or none when its field is not ready. */
  showHour(target: { build: PinnedBuild; frame: string }): void;
  /** Whether `target` can show now: wind is off, or its field is ready at this height and view. */
  canShow(target: { build: PinnedBuild; frame: string }): boolean;
  /** The app's frame intent (selected first); horizon warming follows it while it leads with the selected frame. */
  preferFrames(frames: readonly string[], near?: number): void;
  /** Frames in the active warming and readiness window. */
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
  readonly installed: { build: PinnedBuild; frame: string; source: WindDataSource; height: WindHeight; reference: WindReference; isOverview: boolean } | null;
  destroy(): void;
}

const slotKey = (height: WindHeight, reference: WindReference): string =>
  typeof height === 'number' ? `${reference}:${height}` : height;
const slotHeight = (slot: string, reference: WindReference): WindHeight | null => {
  if (slot === 'surface' || slot === 'lift') return slot;
  const prefix = `${reference}:`;
  return slot.startsWith(prefix) ? Number(slot.slice(prefix.length)) : null;
};

/**
 * Heights to ready next to `height`, most likely switch first: one stop either side and the Top of lift and Surface
 * buttons (or, from a button, the ladder height a tap returns to, the other button, and that height's neighbours; a
 * drag passes through the stops on its way). Four, so with the grid on screen they fit the prepared-grid store.
 */
function warmOrder(height: WindHeight, fixedHeight: number | undefined, reference: WindReference = 'agl'): WindHeight[] {
  const stops = windStopsFor(reference);
  const stop = (index: number) => stops[index], at = typeof height === 'number' ? stops.indexOf(height) : -1;
  const fixed = fixedHeight !== undefined && stops.includes(fixedHeight) ? stops.indexOf(fixedHeight) : -1;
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
  const interrupted = new Set<string>();
  let resumeAfter = 0;
  let build: PinnedBuild | null = null, installed: WindJob | null = null, installedHeight: WindHeight = 'surface', installedReference: WindReference = 'agl';
  let displayFailure: { job: WindJob; key: string } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null, timerAt = 0, preparationTimer: ReturnType<typeof setTimeout> | null = null, expiryTimer: ReturnType<typeof setTimeout> | null = null, upgradeTimer: ReturnType<typeof setTimeout> | null = null;
  let warmTimer: ReturnType<typeof setTimeout> | null = null, warm: { job: WindJob; key: string | null; controller: AbortController } | null = null;
  let destroyed = false, numericBlocked = false, acquisitionBlocked = false, preparationBlocked = false, direction = 1, lastFrame: string | null = null, viewKey = '';
  let settledGroundM: number | null = null;
  let preferred: readonly string[] = [];
  let preferredNear: number | null = null;
  let blockedNumericBytes = 0, blockedSharedBytes = 0, pending: boolean | undefined, upgradeKey = '';
  let preparing: WindPreparation | null = null, upgrade: WindUpgrade | null = null;
  let upgradeBlocked: { resource: 'numeric' | 'preparation'; bytes: number } | null = null;
  const narrowPlans = new Set<string>(), trace = new SelectionTrace();
  const isCapacity = (error: unknown) => error instanceof WindCapacityError || (error instanceof Error && ('code' in error && (error.code === 'capacity' || error.code === 'queue-full') || error instanceof RangeError && /byte budget/.test(error.message)));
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
  const refOf = (s = state()): WindReference => s.reference === 'msl' ? 'msl' : 'agl';
  const syncGroundM = (job: WindJob | null | undefined = selected() ?? installed): void => {
    let next: number | null = null;
    if (refOf() === 'msl' && job?.source.groundAt) {
      // The bounds midpoint moves across ridges on a tilt or turn. MSL follows the camera centre.
      const centre = map.getCenter(), v = job.source.groundAt(centre.lat, normalizeLon(centre.lng));
      if (v !== null && Number.isFinite(v)) next = v;
    }
    if (settledGroundM !== next) { settledGroundM = next; publish.groundM?.(next); }
  };
  const coversJob = (job: WindJob, camera = cameraBounds(map)) => job.build === state().build && coversBounds(job.bounds, camera);
  const trimHistory = () => {
    const s = state(), ref = refOf(s);
    for (const job of [...jobs.values(), ...parked.values()]) {
      if (job !== installed) job.terrainWarmed = false;
      job.source.trimHeights?.(s.height, job === installed && map.getZoom() >= 6 ? ALOFT_M : undefined, ref, 'agl', job === installed);
    }
    upgrade?.source.trimHeights(s.height, undefined, ref);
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
      const distant = [...ordered()].reverse().map(key => jobs.get(key)).find(job => job && job.frame !== frame && job.frame !== state().selectedFrame && job !== installed && job.status === 'ready');
      // The field on screen goes last: until the new view's field installs it is the only wind shown.
      const offscreen = [...parked].find(([, job]) => job !== installed);
      const victim = offscreen?.[1] ?? distant ?? prior?.[1];
      if (victim) {
        if (victim === distant) jobs.delete(victim.frame); else parked.delete(victim.frame);
        dispose(victim);
      }
    }
    options.cache.evictUnreferenced?.();
    const numericFreed = options.cache.allocatedBytes < beforeNumeric;
    const sharedFreed = sharedBytes() < beforeShared;
    if (phase === 'preparation') {
      const displayRelieved = !sharedFreed && frame === state().selectedFrame && !!options.relieveDisplay?.();
      preparationBlocked = !(sharedFreed || displayRelieved);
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
  const readyAt = (job: WindJob | undefined, height: WindHeight, ref = refOf()) => !!job && job.status === 'ready'
    && job.heights.has(slotKey(height, ref))
    && (typeof job.source.hasPrepared !== 'function' || job.source.hasPrepared(height, undefined, ref))
    && (typeof job.source.hasField !== 'function' || job.source.hasField(height, ref));
  /** A job of the live build. One that no longer covers the camera stays installed until its replacement is ready. */
  const live = (job: WindJob | undefined): job is WindJob => {
    const s = state();
    return !!job && !!s.build && !s.expired && job.build === s.build && s.build.expiresAtMs > Date.now();
  };
  const usableAt = (job: WindJob | undefined, height?: WindHeight, ref = refOf()): boolean => {
    return live(job) && (height === undefined || readyAt(job, height, ref)) && coversBounds(job.bounds, cameraBounds(map));
  };
  const cameraBelowTerrain = (job: WindJob | undefined, height: WindHeight, ref: WindReference): boolean => {
    if (!job || ref !== 'msl' || typeof height !== 'number' || typeof job.source.prepare !== 'function' || typeof job.source.sample !== 'function') return false;
    const grid = job.source.prepare(height, undefined, ref);
    if (!grid) return false;
    const [rawWest, south, rawEast, north] = preparedBounds(cameraBounds(map));
    const [gWest, gSouth, gEast, gNorth] = grid.bounds, gSpanX = gEast - gWest, gSpanY = gNorth - gSouth;
    if (gSpanX <= 0 || gSpanY <= 0) return false;
    const shift = gSpanX >= 359 ? 0 : Math.round((((gWest + gEast) - (rawWest + rawEast)) * 0.5) / 360) * 360;
    const west = rawWest + shift, east = rawEast + shift;
    const y0 = Math.max(0, Math.floor(((south - gSouth) / gSpanY) * grid.size));
    const y1 = Math.min(grid.size - 1, Math.ceil(((north - gSouth) / gSpanY) * grid.size));
    if (gSpanX >= 359) {
      const rx0 = Math.floor(((west - gWest) / gSpanX) * grid.size);
      const rx1 = Math.min(rx0 + grid.size - 1, Math.ceil(((east - gWest) / gSpanX) * grid.size));
      for (let y = y0; y <= y1; y++) for (let rx = rx0; rx <= rx1; rx++) {
        const x = ((rx % grid.size) + grid.size) % grid.size;
        if (grid.data[(y * grid.size + x) * 4 + 3] !== 0) return false;
      }
    } else {
      const x0 = Math.max(0, Math.floor(((west - gWest) / gSpanX) * grid.size));
      const x1 = Math.min(grid.size - 1, Math.ceil(((east - gWest) / gSpanX) * grid.size));
      for (let y = y0; y <= y1; y++) for (let x = x0; x <= x1; x++) {
        if (grid.data[(y * grid.size + x) * 4 + 3] !== 0) return false;
      }
    }
    let sawNoLift = false;
    for (const fy of [0.125, 0.375, 0.625, 0.875] as const) {
      for (const fx of [0.125, 0.375, 0.625, 0.875] as const) {
        const s = job.source.sample(south + (north - south) * fy, normalizeLon(rawWest + (rawEast - rawWest) * fx), height, 'msl');
        if (s.status === 'valid') return false;
        if (s.status === 'no-lift') sawNoLift = true;
      }
    }
    return sawNoLift;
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
    installed = null; trace.clear();
    // A field replaced in the same task never left the screen.
    if (cleared) queueMicrotask(() => { if (!installed) traceMark('av:cleared', { frame: cleared.frame, layer: 'wind', buildId: cleared.build.manifest.buildId }); });
    try { field.clear(); }
    finally { publish.displayed(false); publish.quality(false); publish.pointWind(); }
  }
  function clearPresentation(job: WindJob | undefined, height: WindHeight, ref = refOf()): void {
    try { clearField(); }
    catch { if (job) displayFailure = { job, key: slotKey(height, ref) }; }
  }
  function dispose(job: WindJob): void {
    if (displayFailure?.job === job) displayFailure = null;
    if (preparing?.job === job) cancelPreparation();
    if (upgrade?.job === job) cancelUpgrade();
    if (warm?.job === job) cancelWarm();
    try { if (installed === job) clearPresentation(job, installedHeight, installedReference); }
    finally { job.controller.abort(); job.source.dispose(); }
  }
  function cancelWarm(): void {
    if (warmTimer !== null) clearTimeout(warmTimer);
    warmTimer = null; warm?.controller.abort(); warm = null;
  }
  /** When launches are active (`z >= 6`), prefetch and retain `ALOFT_M` (750 m AGL) on overview sources alongside surface so lee rotors are detected; also warm coarse overview terrain on the shown overview hour so zoomed-out AGL <-> MSL toggles resolve local ground elevation. */
  function ensureAloft(): void {
    const job = installed;
    if (destroyed || !active() || blocked() || !job?.source.isOverview) return;
    if (!job.terrainWarmed && typeof job.source.warmTerrain === 'function') {
      job.terrainWarmed = true;
      void job.source.warmTerrain().then(() => { if (!destroyed && installed === job) { if (refOf() === 'msl') { syncGroundM(job); reconcile(); } publish.pointWind(); } }, () => {});
    }
    if (!job.aloftFailed && map.getZoom() >= 6 && job.source.hasHeight?.('surface') && !job.source.hasHeight(ALOFT_M, 'agl')) {
      void job.source.loadHeight?.(ALOFT_M, undefined, false, 'agl').then(() => { if (!destroyed && installed === job) publish.pointWind(); }, () => { job.aloftFailed = true; });
    }
  }
  /** Once the hour on screen shows at this height and the pilot dwells, ready the heights next to it so a switch is instant. */
  function scheduleWarm(): void {
    const s = state(), ref = refOf(s), key = slotKey(s.height, ref), job = selected();
    if (destroyed || warmTimer !== null || options.lowMemory || blocked() || !job || installed !== job || slotKey(installedHeight, installedReference) !== key || warm?.job === job && warm.key === key) return;
    warmTimer = setTimeout(() => { warmTimer = null; void runWarm(); }, WARM_DWELL_MS);
  }
  async function runWarm(): Promise<void> {
    const s = state(), ref = refOf(s), key = slotKey(s.height, ref), job = selected();
    if (destroyed || !active() || blocked() || !job || installed !== job || slotKey(installedHeight, installedReference) !== key || upgrade || upgradeTimer !== null
      || constrainedNetwork() || globalThis.document?.hidden) return;
    if (warm && warm.job !== job) cancelWarm();
    // A height change keeps chunk fetches in flight (aborting one would make a quick switch back wait for it to drain);
    // zoomed in, the switch's own preparation cancels a grid fill.
    const controller = warm?.controller ?? new AbortController(), current = warm = { job, key, controller };
    const heights = warmOrder(s.height, s.fixedHeight, ref);
    job.source.keepHeights?.(heights, ref);
    for (const height of heights) {
      if (controller.signal.aborted || warm !== current || selected() !== job) return;
      // A pending reload may replace the job: stop, and let the upgrade's end start warming again if it is not adopted.
      if (upgrade || upgradeTimer !== null) { warm = { ...current, key: null }; return; }
      await job.source.warmHeight?.(height, controller.signal, ref);
    }
  }
  function reset(): void {
    cancelTimers(); cancelPreparation(); cancelUpgrade(); cancelWarm();
    try { clearField(); }
    finally {
      for (const job of jobs.values()) dispose(job);
      for (const job of parked.values()) dispose(job);
      cancelTimers();
      parked.clear(); narrowPlans.clear(); interrupted.clear();
      displayFailure = null;
      jobs.clear(); failures.clear(); releaseLimit(); build = null; lastFrame = null; viewKey = '';
      syncGroundM(null);
      setPending(false); publish.status('unavailable'); publish.reservation();
    }
  }
  function hintedFrames(frames: readonly string[]): string[] {
    const s = state();
    if (!s.selectedFrame || preferred[0] !== s.selectedFrame) return [];
    const known = new Set(frames), seen = new Set<string>(), out: string[] = [];
    for (const frame of preferred) {
      if (known.has(frame) && !seen.has(frame)) { seen.add(frame); out.push(frame); }
    }
    return out;
  }
  function ordered(): string[] {
    const s = state();
    if (!s.build || !s.selectedFrame) return [];
    const frames = drawableFrames(s.build).map(frame => frame.id);
    const frameIndex = new Map<string, number>();
    for (let i = 0; i < frames.length; i++) if (!frameIndex.has(frames[i]!)) frameIndex.set(frames[i]!, i);
    const index = frameIndex.get(s.selectedFrame) ?? -1;
    if (index < 0) return [];
    const byDistance = frames.slice().sort((a, b) => {
      const da = frameIndex.get(a)! - index, db = frameIndex.get(b)! - index;
      return Math.abs(da) - Math.abs(db) || (db * direction - da * direction);
    });
    const hinted = hintedFrames(frames);
    if (hinted.length === frames.length) return hinted;
    // A bounded intent leads the warm order; remaining frames stay ordered by distance for eviction.
    if (hinted.length) { const head = new Set(hinted); return [...hinted, ...byDistance.filter(frame => !head.has(frame))]; }
    return byDistance;
  }
  function horizonLimit(frames: readonly string[]): number {
    const total = frames.length;
    if (total <= 0) return 0;
    if (!constrainedNetwork()) {
      const hinted = hintedFrames(frames);
      // Off Wi-Fi, warm scrub neighbours and the next day chip once the Clock rests.
      if (offWifi()) return Math.min(hinted.length, preferredNear ?? hinted.length) || 1;
      return Math.min(total, hinted.length ? Math.min(hinted.length, WIFI_HORIZON_FRAMES) : WIFI_HORIZON_FRAMES);
    }
    const cap = preferredNear !== null && preferredNear > 0 ? Math.min(preferredNear, CONSTRAINED_HORIZON_FRAMES) : CONSTRAINED_HORIZON_FRAMES;
    return Math.max(1, Math.min(total, cap));
  }
  function allowedFrames(): string[] {
    const frames = ordered();
    return frames.slice(0, horizonLimit(frames));
  }
  function horizonWindow(): string[] {
    const s = state();
    if (!s.build) return [];
    const frames = s.selectedFrame ? ordered() : drawableFrames(s.build).map(frame => frame.id);
    return frames.slice(0, horizonLimit(frames));
  }
  function cancelOutOfWindowPreparation(): void {
    if (!preparing || preparing.job.frame === state().selectedFrame) return;
    if (!new Set(allowedFrames()).has(preparing.job.frame)) cancelPreparation();
  }
  function sourceHorizon(target: PinnedBuild): number {
    const total = drawableFrames(target).length;
    if (total <= 1) return 1;
    if (constrainedNetwork()) return Math.max(1, target === state().build ? allowedFrames().length : Math.min(total, CONSTRAINED_HORIZON_FRAMES));
    if (target === state().build) {
      const hinted = hintedFrames(drawableFrames(target).map(frame => frame.id));
      // The full intent prices tile padding. A shorter horizon can more than double bytes per hour.
      if (hinted.length) return offWifi() ? hinted.length : Math.min(hinted.length, WIFI_HORIZON_FRAMES);
    }
    return Math.max(1, Math.min(total, offWifi() ? OFF_WIFI_HORIZON_FRAMES : WIFI_HORIZON_FRAMES));
  }
  const backgroundLimit = () => meteredNetwork() ? 1 : 6;
  function pruneLoading(): void {
    const kept = new Set<string>();
    const s = state();
    if (s.selectedFrame) kept.add(s.selectedFrame);
    let room = backgroundLimit();
    for (const frame of allowedFrames()) {
      if (!room) break;
      if (frame === s.selectedFrame || narrowPlans.size && narrowPlans.has(planToken(frame))) continue;
      kept.add(frame);
      const job = jobs.get(frame);
      if (job?.status === 'loading' || !job && !failures.has(frame)) room--;
    }
    if (kept.size) for (const [frame, job] of [...jobs]) if (job.status === 'loading' && job !== installed && !kept.has(frame)) {
      if (job.speculative && meteredNetwork() && !job.build.fromDevice && globalThis.navigator?.onLine !== false) {
        interrupted.add(frame);
        resumeAfter = Date.now() + PREFETCH_REST_MS;
      }
      jobs.delete(frame); dispose(job);
    }
  }
  function prepare(job: WindJob, height: WindHeight, ref = refOf()): boolean {
    if (!usableAt(job)) return false;
    if (readyAt(job, height, ref)) return true;
    const key = slotKey(height, ref);
    const complete = (prepared: WindPreparedGrid | null | undefined) => {
      if (!prepared) {
        if (jobs.get(job.frame) === job) { jobs.delete(job.frame); dispose(job); recordFailure(job.frame); }
        return false;
      }
      job.source.field?.(height, ref);
      job.heights.add(key);
      failures.delete(job.frame);
      return true;
    };
    const failed = (error: unknown) => {
      if (isCapacity(error)) { capacity(job.frame, error, 'preparation'); return false; }
      if (jobs.get(job.frame) === job) { jobs.delete(job.frame); dispose(job); recordFailure(job.frame); }
      return false;
    };
    if (job.source.hasPrepared?.(height, undefined, ref)) {
      try { return complete(job.source.prepare(height, undefined, ref)); } catch (error) { return failed(error); }
    }
    if (preparing?.job === job && slotKey(preparing.height, preparing.reference) === key) return false;
    if (preparing) {
      if (job !== selected() && slotKey(preparing.height, preparing.reference) === key) return false;
      cancelPreparation();
    }
    const task: WindPreparation = { job, height, reference: ref, controller: new AbortController() };
    preparing = task;
    let completed = false;
    const current = () => preparing === task && !destroyed && !task.controller.signal.aborted
      && jobs.get(job.frame) === job && slotKey(state().height, refOf()) === key && usableAt(job);
    const started = windBench?.now();
    void job.source.prepareAsync(height, { signal: task.controller.signal, reference: ref }).then(prepared => {
      if (current()) {
        if (prepared) windBench?.prepared(prepared, started!);
        completed = true; complete(prepared);
      }
    }).catch(error => { if (current()) { completed = true; failed(error); } }).finally(() => {
      if (preparing !== task && !completed) return;
      if (preparing === task) preparing = null;
      if (destroyed || build !== job.build || !active()) return;
      reconcile(); schedule(); schedulePreparation();
    });
    return false;
  }
  function drawStatus(draw = field.renderState): WindStatus {
    if (!draw) return 'ready';
    if (draw.failed || draw.empty) return 'unavailable';
    return draw.frame === installed?.frame && draw.generation > 0 && draw.generation === draw.installedGeneration ? 'ready' : 'loading';
  }
  function publishDraw(): void {
    if (!installed || destroyed) return;
    const displayed = drawStatus() === 'ready';
    if (field.onDraw && (!displayed || active() && selected() === installed && options.shownHour()?.frame === installed.frame)) trace.painted(displayed);
    publish.displayed(displayed); publish.quality(displayed && installed.source.isOverview === true); publish.pointWind();
  }
  function install(job: WindJob, height: WindHeight, ref = refOf()): boolean {
    const key = slotKey(height, ref);
    const current = () => !destroyed && build === job.build && selected() === job && slotKey(state().height, refOf()) === key;
    if (!current() || !readyAt(job, height, ref) || displayFailure?.job === job && displayFailure.key === key) return false;
    try {
      const prepared = job.source.prepare(height, undefined, ref);
      if (!prepared) return false;
      const sampler = typeof job.source.field === 'function' ? job.source.field(height, ref) : {
        sample: (lat: number, lon: number) => {
          const sample = job.source.sample(lat, normalizeLon(lon), height, ref);
          const status = sample.status === 'valid' ? STATUS_VALID : sample.status === 'no-lift' ? STATUS_NO_LIFT : sample.status === 'outside' ? STATUS_OUTSIDE : STATUS_UNAVAILABLE;
          return { ...sample, status };
        }
      };
      windBench?.install(job, prepared);
      if (field.install) field.install(sampler, prepared, 'replace', job.frame);
      else {
        field.setField(sampler, 'replace', job.frame);
        if (!current()) return false;
        field.setPrepared(prepared, job.frame);
      }
      if (!current()) return false;
      installed = job; installedHeight = height; installedReference = ref;
      displayFailure = null;
      trace.mark('av:uploaded', { build: job.build, layer: 'wind', frame: job.frame }, job.bounds.join());
      publishDraw();
      ensureAloft();
      return true;
    } catch (error) {
      if (!current()) return false;
      if (isCapacity(error)) capacity(job.frame, error, 'preparation');
      else {
        displayFailure = { job, key };
        try { clearField(); } catch { /* Keep failed presentation detached while healthy data stays retained. */ }
      }
      return false;
    }
  }
  function reconcile(): void {
    if (destroyed) return;
    const s = state(), ref = refOf(s), key = slotKey(s.height, ref), shown = options.shownHour(), job = selected();
    if (ref !== 'msl') syncGroundM(null);
    else {
      if (settledGroundM === null && (job || installed)) syncGroundM(job ?? installed);
      if (typeof s.height === 'number' && publish.autoStep && isMslStopBelowGround(s.height, settledGroundM)) {
        const next = lowestAboveGroundMslStop(settledGroundM);
        if (next !== undefined && next !== s.height) { publish.autoStep(next); return; }
      }
    }
    if (installed && (slotKey(installedHeight, installedReference) !== key || !live(installed))) clearPresentation(job, s.height, ref);
    const matches = !!shown && shown.build === s.build && shown.frame === s.selectedFrame;
    if (matches && usableAt(job, s.height, ref) && job && (installed !== job || slotKey(installedHeight, installedReference) !== key)) {
      if (installed) clearPresentation(job, s.height, ref);
      install(job, s.height, ref);
    }
    if (destroyed || build !== s.build) return;
    const available = usableAt(job, s.height, ref);
    const failure = s.selectedFrame ? failures.get(s.selectedFrame) : undefined;
    const draw = field.renderState;
    const displayFailed = draw?.failed || displayFailure?.job === job && displayFailure?.key === key;
    setPending(active() && !available && !blocked() && (!failure || job?.status === 'loading'));
    publish.status(options.replacementFailed() || failure || displayFailed ? 'unavailable'
      : available && (!draw || installed === job) ? (cameraBelowTerrain(job, s.height, ref) ? 'below-terrain' : drawStatus(draw))
      : active() ? 'loading' : 'unavailable');
    publish.reservation();
    ensureAloft();
    scheduleWarm();
  }
  function schedulePreparation(): void {
    if (destroyed || !build || preparationTimer !== null || preparationBlocked || preparing) return;
    preparationTimer = setTimeout(() => {
      preparationTimer = null;
      if (!active()) return;
      const s = state(), ref = refOf(s);
      const job = allowedFrames().map(frame => jobs.get(frame)).find(value => value?.status === 'ready' && !readyAt(value, s.height, ref));
      if (!job) return;
      if (prepare(job, s.height, ref)) { reconcile(); schedulePreparation(); }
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
      request: options.scheduler.request,
      ...(import.meta.env.DEV && windBench && { onDecode: windBench.decode }),
      cache: options.cache as WindDataCache, budget: options.budget, priority: foreground ? 'foreground' : 'background',
      horizon: sourceHorizon(target), overviewForHorizon: true, coalesceSpans: true
    });
  }
  function start(frame: string, foreground: boolean): void {
    const s = state();
    if (!s.build || inflight.size >= 8) return;
    const token = planToken(frame);
    if (narrowPlans.has(token)) return;
    const bounds = windBounds(map, options.lowMemory), core = cameraBounds(map), controller = new AbortController();
    const source = makeSource(s.build, foreground);
    const job: WindJob = { zoom: map.getZoom(), build: s.build, frame, bounds, controller, source, speculative: !foreground, status: 'loading', heights: new Set(), done: Promise.resolve() };
    jobs.set(frame, job); inflight.add(job);
    // Every pan restarts the background hours: offline, away from saved launches, each would ask for detail the device lacks first.
    const overview = !foreground && windDetailMissed(s.build.manifest.buildId);
    windBench?.load(source);
    job.done = source.load({ build: job.build, frame, bounds, core, height: s.height, reference: refOf(s), signal: controller.signal, overview }).then(status => {
      if (jobs.get(frame) !== job || controller.signal.aborted || destroyed) return;
      if (status === 'ready') {
        if (source.admitted) job.bounds = [...source.admitted] as Bounds;
        if (!coversBounds(job.bounds, cameraBounds(map))) {
          if (jobs.get(frame) === job) jobs.delete(frame);
          source.dispose(); narrowPlans.add(token); return;
        }
        windBench?.loaded(source);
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
      const current = selected(), cur = state();
      if (!preparationBlocked && current?.status === 'ready') prepare(current, cur.height, refOf(cur));
      reconcile(); schedule(); schedulePreparation();
    });
  }
  function scheduleUpgrade(): void {
    if (upgradeTimer !== null || upgrade || destroyed || admissionBlocked() || constrainedNetwork()) return;
    const job = selected(), stride = job?.status === 'ready' ? job.source.overviewStride : null;
    if (!job || typeof stride !== 'number') return;
    const key = `${job.build.manifest.buildId}:${job.frame}:${stride}:${cameraBounds(map).join(',')}`;
    if (key === upgradeKey) return;
    upgradeTimer = setTimeout(() => {
      upgradeTimer = null;
      if (destroyed || !active() || admissionBlocked() || constrainedNetwork() || selected() !== job) return;
      const current = selected();
      if (!current || current.source !== job.source) return;
      upgradeKey = key;
      const bounds = windBounds(map, options.lowMemory), core = cameraBounds(map);
      const source = makeSource(job.build, false, false), cur = state(), curRef = refOf(cur);
      const attempt: WindUpgrade = { job, source, controller: new AbortController(), view: viewKey, height: cur.height, reference: curRef };
      upgrade = attempt;
      const relevant = () => upgrade === attempt && !destroyed && !attempt.controller.signal.aborted
        && selected() === job && viewKey === attempt.view && slotKey(state().height, refOf()) === slotKey(attempt.height, attempt.reference);
      void (async () => {
        let adopted = false, failure: 'numeric' | 'preparation' | null = null;
        try {
          windBench?.load(source);
          const status = await source.load({ build: job.build, frame: job.frame, bounds, core, finerThan: stride, height: attempt.height, reference: attempt.reference, signal: attempt.controller.signal });
          if (!relevant()) return;
          const admitted = source.admitted, camera = cameraBounds(map);
          const finer = status === 'ready' && !!admitted && coversBounds(admitted, camera)
            && !(source.isOverview && (source.overviewStride == null || source.overviewStride >= stride));
          if (!finer) return;
          windBench?.loaded(source);
          const started = windBench?.now();
          const prepared = await source.prepareAsync(attempt.height, { signal: attempt.controller.signal, reference: attempt.reference });
          if (!relevant() || !prepared || !coversBounds(admitted, cameraBounds(map)) || !source.field(attempt.height, attempt.reference)) return;
          windBench?.prepared(prepared, started!);
          const replacement: WindJob = { zoom: map.getZoom(), build: job.build, frame: job.frame, bounds: [...admitted] as Bounds, controller: attempt.controller, source, speculative: false, status: 'ready', heights: new Set([slotKey(attempt.height, attempt.reference)]), done: Promise.resolve() };
          source.promote();
          jobs.set(job.frame, replacement); upgrade = null; adopted = true; upgradeBlocked = null;
          dispose(job);
          reconcile(); schedule(); schedulePreparation();
        } catch (error) {
          if (relevant() && isCapacity(error)) failure = error instanceof WindCapacityError && error.resource === 'numeric' ? 'numeric' : 'preparation';
        } finally {
          if (upgrade === attempt) upgrade = null;
          if (!adopted) { source.dispose(); scheduleWarm(); }
          if (failure) {
            // A pan back reuses the previous view's tiles. Release distant hours first, then the rest if detail still cannot fit.
            const idle = [...parked].filter(([, stale]) => stale !== installed);
            if (idle.length) {
              const near = new Set(allowedFrames());
              const distant = idle.filter(([frame]) => !near.has(frame));
              for (const [frame, stale] of distant.length ? distant : idle) { parked.delete(frame); dispose(stale); }
              options.cache.evictUnreferenced?.();
              upgradeKey = ''; upgradeBlocked = null;
              schedule();
            } else {
              upgradeBlocked = { resource: failure, bytes: failure === 'numeric' ? options.cache.allocatedBytes : sharedBytes() };
            }
          }
        }
      })();
    }, 150);
  }
  function pump(): void {
    if (build !== state().build || !active()) { setPending(false); return; }
    const s = state(), ref = refOf(s), frames = allowedFrames(), current = selected();
    if (current) current.speculative = false;
    if (interrupted.size && Date.now() >= resumeAfter) interrupted.clear();
    if (!current && s.selectedFrame) {
      const failure = failures.get(s.selectedFrame);
      if (!admissionBlocked() && (!failure || failure.retryAt !== null && failure.retryAt <= Date.now())) start(s.selectedFrame, true);
    }
    const selectedJob = selected();
    if (!preparationBlocked && selectedJob?.status === 'ready' && !readyAt(selectedJob, s.height, ref)) prepare(selectedJob, s.height, ref);
    reconcile();
    const selectedFailure = s.selectedFrame ? failures.get(s.selectedFrame) : undefined;
    if (!admissionBlocked() && (readyAt(selected(), s.height, ref) || !selected() && selectedFailure && (selectedFailure.retryAt === null || selectedFailure.retryAt > Date.now()))) {
      const limit = backgroundLimit();
      let background = [...jobs.values()].filter(job => job.status === 'loading' && job.frame !== s.selectedFrame).length;
      for (const frame of frames) {
        if (background >= limit) break;
        const failure = failures.get(frame);
        if (jobs.has(frame) || failure && (failure.retryAt === null || failure.retryAt > Date.now())) continue;
        // Keep the single slot for the next useful hour instead of warming a more distant one.
        if (interrupted.has(frame)) { schedule(resumeAfter - Date.now()); break; }
        start(frame, false);
        if (jobs.has(frame)) background++;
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
      interrupted.clear();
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
        // The field on screen keeps its slot until the new view's field installs; a newer, never-shown job is dropped.
        if (previous === installed) dispose(job);
        else {
          if (previous && previous !== job) dispose(previous);
          parked.set(frame, job);
        }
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
      const keepAloft = map.getZoom() >= 6 ? ALOFT_M : undefined, ref = refOf(s);
      for (const left of lastFrame ? [jobs.get(lastFrame), parked.get(lastFrame)] : []) {
        if (left) left.terrainWarmed = false;
        const previousSource = left?.source as (WindDataSource & { setPriority?: (priority: 'foreground' | 'background') => void }) | undefined;
        previousSource?.setPriority?.('background');
        previousSource?.trimHeights?.(s.height, keepAloft, ref, 'agl');
      }
      cancelWarm();
      const frames = renderedFrames(s.build.manifest).map(frame => frame.id), previous = lastFrame ? frames.indexOf(lastFrame) : -1, next = frames.indexOf(s.selectedFrame);
      const priorDirection = direction;
      if (previous >= 0 && next >= 0 && previous !== next) direction = next > previous ? 1 : -1;
      if (direction === priorDirection || Date.now() >= resumeAfter) interrupted.clear();
      else if (interrupted.size) resumeAfter = Date.now() + PREFETCH_REST_MS;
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
    syncGroundM(selected() ?? installed);
    pump();
  }
  const released = () => {
    if (destroyed) return;
    if (upgradeBlocked && (upgradeBlocked.resource === 'numeric' ? options.cache.allocatedBytes : sharedBytes()) < upgradeBlocked.bytes) {
      upgradeBlocked = null; upgradeKey = ''; schedule();
    }
    if (!blocked()) return;
    options.cache.evictUnreferenced?.();
    let wakeAdmission = false, wakePreparation = false;
    if (numericBlocked && options.cache.allocatedBytes < blockedNumericBytes) {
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
  const unsubscribeDraw = field.onDraw?.(() => { if (installed) { publishDraw(); reconcile(); } });
  const unsubscribeNetwork = onNetworkChange(() => {
    if (destroyed) return;
    interrupted.clear();
    if (constrainedNetwork()) { cancelWarm(); cancelUpgrade(); }
    pruneLoading();
    cancelOutOfWindowPreparation();
    if (!active()) return;
    reconcile(); schedule(); schedulePreparation();
  });
  const hasRetryableFailure = (): boolean =>
    failures.size > 0 || displayFailure !== null || Boolean(installed?.aloftFailed) || [...jobs.values()].some(job => job.aloftFailed);
  return {
    update, reconcile, clear: reset,
    get retryable() { return active() && hasRetryableFailure(); },
    retry() {
      if (destroyed || !active()) return false;
      const cleared = hasRetryableFailure();
      failures.clear();
      displayFailure = null;
      for (const job of jobs.values()) job.aloftFailed = false;
      for (const job of parked.values()) job.aloftFailed = false;
      if (!cleared) return false;
      if (timer !== null) { clearTimeout(timer); timer = null; }
      pump();
      return true;
    },
    heightChanged(previous, previousReference) {
      const s = state(), ref = refOf(s), prevRef = previousReference ?? ref;
      if (slotKey(previous, prevRef) === slotKey(s.height, ref) || destroyed) return;
      // The dwell starts again at the new height; warm fills already in flight finish.
      if (warmTimer !== null) { clearTimeout(warmTimer); warmTimer = null; }
      // The old height's loop stops at its next step; a warm restarts even on a return to that height.
      if (warm) warm = { ...warm, key: null };
      displayFailure = null;
      if (preparationTimer !== null) { clearTimeout(preparationTimer); preparationTimer = null; }
      cancelPreparation(); cancelUpgrade();
      failures.clear(); releaseLimit();
      const job = selected();
      if (prevRef === 'msl' && (ref !== 'msl' || typeof s.height !== 'number')) {
        const keepAloft = map.getZoom() >= 6 ? ALOFT_M : undefined;
        for (const other of [...jobs.values(), ...parked.values()]) {
          if (other === job) continue;
          other.terrainWarmed = false;
          other.source.trimHeights?.(s.height, keepAloft, ref, 'agl');
        }
      }
      if (installed && slotKey(installedHeight, installedReference) !== slotKey(s.height, ref)) clearPresentation(job, s.height, ref);
      if (job?.status === 'ready') prepare(job, s.height, ref);
      reconcile(); schedule(); schedulePreparation();
    },
    canShow(target) {
      const s = state(), ref = refOf(s);
      return destroyed || !active() || (target.build === s.build && target.frame === s.selectedFrame && usableAt(selected(), s.height, ref));
    },
    showHour(target) {
      if (destroyed) return;
      const s = state(), ref = refOf(s), job = selected();
      const fresh = active() && target.build === s.build && target.frame === s.selectedFrame && !!job && usableAt(job, s.height, ref);
      // This hour's field from the previous view stays until the current view's is ready.
      if (installed && installed.build === target.build && installed.frame === target.frame && slotKey(installedHeight, installedReference) === slotKey(s.height, ref) && (!fresh || installed === job)) return;
      clearPresentation(job, s.height, ref);
      if (fresh) install(job!, s.height, ref);
    },
    preferFrames(frames, near) {
      const nextNear = typeof near === 'number' && Number.isFinite(near) ? Math.max(0, Math.floor(near)) : null;
      if (destroyed) return;
      if (nextNear === preferredNear && frames.join() === preferred.join()) {
        // A jump and return can leave an abandoned hour in the only background slot.
        if (inflight.size && offWifi()) { pruneLoading(); schedule(); }
        return;
      }
      preferred = [...frames];
      preferredNear = nextNear;
      upgradeKey = '';
      pruneLoading();
      cancelOutOfWindowPreparation();
      if (active()) publish.reservation();
      if (preferred.length) { schedule(); schedulePreparation(); }
    },
    get horizonFrames() { return horizonWindow(); },
    get ready() {
      const ref = refOf();
      return new Map([...jobs].filter(([, job]) => job.status === 'ready' && usableAt(job)).map(([frame, job]) => {
        const heights = new Set<WindHeight>();
        for (const slot of job.heights) {
          const h = slotHeight(slot, ref);
          if (h !== null && usableAt(job, h, ref)) heights.add(h);
        }
        return [frame, heights] as const;
      }));
    },
    get staged() { const s = state(), ref = refOf(s), job = selected(); return job && usableAt(job, s.height, ref) ? { build: job.build, frame: job.frame, height: s.height } : null; },
    get failed() { return new Map(failures); },
    get horizonNumericRemaining() { return selected()?.source.memoryUsage?.(Math.max(1, horizonWindow().length)).horizonNumericRemaining ?? null; },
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
        horizonNumericRemaining: selected()?.source.memoryUsage?.(Math.max(1, horizonWindow().length)).horizonNumericRemaining ?? null,
        budgetUsed: options.budget?.used ?? options.cache.allocatedBytes, budgetLimit: options.budget?.limit ?? null };
    },
    get displayed() { return !!installed && drawStatus() === 'ready'; },
    get resident() { return jobs.size + parked.size > 0; },
    get preparation() {
      const promised = horizonWindow().length, s = state(), ref = refOf(s);
      return { promised, admitted: jobs.size, ready: [...jobs.values()].filter(job => usableAt(job, s.height, ref)).length, limited: blocked() };
    },
    get current() { const job = selected(); return job?.status === 'ready' && usableAt(job) ? job : null; },
    get installed() { return installed ? { build: installed.build, frame: installed.frame, source: installed.source, height: installedHeight, reference: installedReference, isOverview: installed.source.isOverview === true } : null; },
    destroy() {
      if (destroyed) return;
      try { reset(); }
      finally {
        destroyed = true; unsubscribe?.(); unsubscribeDraw?.(); unsubscribeNetwork();
        if ('onRelease' in options.cache) options.cache.onRelease = null;
      }
    }
  };
}
