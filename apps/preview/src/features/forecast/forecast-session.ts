import { batch } from '@preact/signals';
import {
  ApiClient, assertNotExpired, AUTO_MODEL_ID, LIFT_LAYERS, failureKind, isGoneRun, normalizePoint, rankCatalogModels, resolveAutoBuild,
  type AutoForecastSelection, type GeoPoint, type PinnedBuild
} from '@av/client';
import type { GeographicBounds } from '@av/contracts/geometry';
import type { CatalogModelEntry, ModelId } from '@av/contracts/publication';
import type { PreviewIntent, PreviewWriter } from '../../stores/app-store';
import { isUnreachable as unreachable, modelDisplayName } from './forecast-controller';
import { deviceWithdrawals } from '../packs/pack-flag';
import { keptRequest, numericAvailable, requestedModel, resumeModelFor, type ForecastSelection } from './forecast-model';
import { committedFrame } from '../timeline/timeline-model';
import { catalogUpdate, laterBuild, NEW_RUN_CHECK_MS } from './run-update';
import { traceMark } from '../../platform/trace';
import { modelLabel } from '../controls/topbar-model';
import type { DiscoveryHandoff } from '../../app/discovery-handoff';

const AUTO_METADATA_CACHE_TTL_MS = 15_000;
/** A failed first catalog read retries once this soon, so one blip does not hide the outlook link for 5 min. */
const FIRST_CATALOG_RETRY_MS = 30_000;
const UNREACHABLE = "Can't reach the forecast server";

/** A request's failure in plain words; `fetched` false means the error came from the app's own code, which keeps its message. */
function failureText(error: unknown, fetched = true): string {
  const kind = fetched ? failureKind(error) : null;
  if (kind) return { unreachable: UNREACHABLE, missing: 'Run unavailable', expired: 'Forecast expired' }[kind];
  return error instanceof Error ? error.message : String(error);
}

/** Brief reason shown when a staged switch fails while preserving the active forecast. */
function switchFailureText(model: ModelId, error: unknown, fetched = true): string {
  const name = modelDisplayName(model), kind = fetched ? failureKind(error) : null;
  if (kind === 'unreachable') return `${name} unavailable — server unreachable`;
  if (kind === 'missing') return `${name} unavailable`;
  if (kind === 'expired') return `${name} forecast expired`;
  const detail = error instanceof Error ? error.message : String(error);
  return detail ? `${name} unavailable — ${detail}` : `${name} unavailable`;
}

interface ForecastHooks {
  readonly onLoading: (model: ModelId) => void;
  readonly onBuild: (build: PinnedBuild, frame: string | null, resolved: boolean) => void;
  readonly onSameBuild: (frame: string) => void;
  readonly onCleared: (message: string) => void;
  readonly onExpired: () => void;
  readonly onUrl: (mode: 'push' | 'replace') => void;
  readonly watchExpiry: (build: PinnedBuild, expire: () => void) => () => void;
  readonly startTimer: () => void;
  readonly stopTimer: () => void;
}

interface ForecastSessionOptions {
  readonly api: ApiClient;
  /** The first discovery requests, already in flight; consumed once when the model matches. */
  readonly handoff?: DiscoveryHandoff | null;
  readonly writer: Pick<PreviewWriter, 'forecast' | 'intent' | 'notices'>;
  readonly forecast: () => ForecastSelection;
  readonly intent: () => Pick<PreviewIntent, 'model' | 'reference' | 'customLayer' | 'requestedLayer' | 'requestedTime' | 'requestedRun'>;
  readonly center: () => GeoPoint;
  readonly bounds?: () => GeographicBounds | null;
  readonly globe?: () => boolean;
  readonly mapFailed: () => boolean;
  readonly aborted: () => boolean;
  readonly now: () => number;
  readonly hooks: ForecastHooks;
}

interface ForecastSession {
  /** Loads `model`; `chosen` (the pilot picked it) adds a history entry once its build commits. Resolves true once committed. */
  load(model: ModelId, resolved?: AutoForecastSelection, chosen?: boolean): Promise<boolean>;
  /** Resolves true once settled, false when cancelled. */
  loadAuto(): Promise<boolean>;
  cancelSwitch(): void;
  cancelAuto(source?: 'clock' | 'camera'): void;
  /**
   * Asks the catalog (at once with none read yet, then at most every few minutes) whether the pinned model has a newer
   * cycle; shows a notice when it does. Resolves true when it read the catalog.
   */
  checkNewRun(): Promise<boolean>;
  /** Whether the last catalog read lists frames past `model`'s map (`outlookFrames`): GFS publishes its outlook. */
  outlook(model: ModelId): boolean;
  /** The model the last catalog read ranks first for Auto's view at `atMs` (`rankCatalogModels`), unless it is the one shown or refused. */
  autoNext(atMs: number): ModelId | null;
  /** Leaves `model` out of `autoNext` while build `buildId` is shown: Auto found no usable answer from it here. */
  refuseNext(model: ModelId, buildId: string): void;
  /** Adopts the newest run of the current model or Auto, keeping the requested time where the new run covers it; never steps back to an older run. */
  updateRun(): Promise<void>;
  commitFrame(frameId: string, requestedTime: string): void;
  ensureLive(): boolean;
  expire(): void;
  /** Loads again when the last load could not reach the server and left no forecast; otherwise null. */
  retry(): Promise<boolean> | null;
  suspend(): void;
  /** Restarts freshness checks and resumes discovery. True when the current build needs repainting. */
  resume(): boolean;
  dispose(): void;
  readonly build: PinnedBuild | null;
  readonly selectedFrame: string | null;
  readonly pendingModel: ModelId | null;
  readonly expired: boolean;
  /** True when the last load could not reach the server and left no forecast. */
  readonly retryable: boolean;
}

/** `promise`, or a rejection with the signal's reason once it aborts first. */
function untilAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

/** Forecast discovery, selection commitment, cancellation and expiry for the preview. */
export function createForecastSession(options: ForecastSessionOptions): ForecastSession {
  const { api, writer, intent, forecast, hooks } = options;
  const requested = () => requestedModel(intent().model, forecast());
  let lastRunCheck = Number.NEGATIVE_INFINITY;
  /** The run the notice offers, such as `New GFS run`, and whether Update is loading it. */
  let offered: string | null = null, updating = false;
  /** The model whose pinned `run=` returned 410 and fell back to latest; cleared once its fallback build commits. */
  let fallbackRunModel: ModelId | null = null, hintTimer: ReturnType<typeof setTimeout> | null = null;
  const clearHintTimer = () => { if (hintTimer !== null) { clearTimeout(hintTimer); hintTimer = null; } };
  function showHint(text: string, durationMs = 5000): void {
    clearHintTimer();
    writer.notices({ hint: text });
    hintTimer = setTimeout(() => { hintTimer = null; if (!destroyed) writer.notices({ hint: '' }); }, durationMs);
  }
  let loadAbort: AbortController | null = null, autoAbort: AbortController | null = null;
  let chosenRequest: AbortController | null = null, resumeLoad: (() => Promise<boolean>) | null = null;
  // The choice (and any held point) outlives probes interrupted by panning, scrubbing or a cached navigation.
  let settleSwitch: ((committed: boolean) => void) | null = null;
  function finishSwitch(committed: boolean): void {
    settleSwitch?.(committed);
    settleSwitch = null;
    if (forecast().autoSwitching) writer.forecast({ autoSwitching: null });
  }
  // A search may have moved the camera while the switch held its card and URL.
  function keepBuild(failure?: string): boolean {
    cancelSwitch();
    if (failure) showHint(failure);
    hooks.onUrl('replace');
    return failure === undefined;
  }
  let disposeExpiry = (): void => {}, destroyed = false;
  /** The last load could not reach the server and left no forecast; `retry` loads again. */
  let failed = false;
  const reportFailure = (message: string) => hooks.onCleared(failed && globalThis.navigator?.onLine === false ? 'Offline' : message);
  let cachedCatalog: { models: CatalogModelEntry[]; expiresAtMs: number } | null = null, catalog: CatalogModelEntry[] | null = null;
  /** The models `autoNext` leaves out while build `buildId` is shown (`refuseNext`). */
  let refused: { buildId: string; models: Set<ModelId> } | null = null;
  const cachedBuilds = new Map<string, { build: PinnedBuild; cacheExpiresAtMs: number }>();
  let handoff = options.handoff ?? null;
  /** The handed-off request for `model`, once; a different first request aborts it. */
  function takeHandoff(model: ModelId, run?: string): Promise<PinnedBuild | CatalogModelEntry[]> | null {
    const taken = handoff; handoff = null;
    if (!taken) return null;
    if (taken.model === model && taken.run === run) return taken.result;
    taken.controller.abort(); return null;
  }
  /** The catalog request in flight (handed off or fetched): shared by every Auto attempt, cached whoever is waiting. */
  let sharedCatalog: Promise<CatalogModelEntry[]> | null = null, catalogAbort: AbortController | null = null;
  let poll: AbortController | null = null;
  function cancelPoll() { poll?.abort(); poll = null; }
  /** Forgets the shared catalog request, so a late answer caches nothing; the next fetch cancels a fetched one. */
  function dropCatalog(): void { cancelPoll(); cachedCatalog = null; sharedCatalog = null; }
  /** Early Auto requests stay shared while in flight, then join the ordinary live-build cache. */
  const handedLatest = options.handoff?.latest;
  if (handedLatest) for (const [model, result] of handedLatest) {
    result.then(fetched => { if (handedLatest.delete(model)) cacheBuild(fetched); }, () => handedLatest.delete(model));
  }
  function buildCacheKey(model: ModelId, buildId: string): string { return `${model}\0${buildId}`; }
  function matchesCatalogEntry(candidate: PinnedBuild, entry: CatalogModelEntry | undefined): boolean {
    if (!entry) return true;
    if (entry.latestBuildId !== undefined) return candidate.manifest.buildId === entry.latestBuildId;
    if (entry.cycle !== undefined) return candidate.manifest.cycle === entry.cycle || Date.parse(candidate.manifest.cycle) === Date.parse(entry.cycle);
    return true;
  }
  function withdrawn({ manifest }: PinnedBuild): boolean {
    return api.rollbacks.isWithdrawn(manifest.model, manifest.buildId);
  }
  // Another tab can commit a newer rollback while the network or Auto probe is pending.
  function readDevice() {
    return deviceWithdrawals(() => import('@av/packs/parent').then(m => m.readWithdrawals()))?.then(rows => api.rollbacks.merge(rows, options.now())).catch(() => {});
  }
  /** Keeps a live build for Auto's next resolutions; nothing is kept once the session expired. */
  function cacheBuild(fetched: PinnedBuild, expectedBuildId?: string): void {
    const now = options.now();
    for (const [key, entry] of cachedBuilds) {
      if (entry.cacheExpiresAtMs <= now || entry.build.expiresAtMs <= now) cachedBuilds.delete(key);
    }
    if (forecast().expired || destroyed || fetched.expiresAtMs <= now || withdrawn(fetched)) return;
    const entry = { build: fetched, cacheExpiresAtMs: now + AUTO_METADATA_CACHE_TTL_MS };
    cachedBuilds.set(buildCacheKey(fetched.manifest.model, fetched.manifest.buildId), entry);
    if (expectedBuildId !== undefined && expectedBuildId !== fetched.manifest.buildId) {
      cachedBuilds.set(buildCacheKey(fetched.manifest.model, expectedBuildId), entry);
    }
  }
  function cachedBuildFor(model: ModelId, catalogEntry: CatalogModelEntry | undefined, now: number): PinnedBuild | null {
    const { build, expired } = forecast();
    if (!expired && build?.manifest.model === model && build.expiresAtMs > now && matchesCatalogEntry(build, catalogEntry)) return build;
    if (catalogEntry?.latestBuildId !== undefined) {
      const id = catalogEntry.latestBuildId;
      const entry = cachedBuilds.get(buildCacheKey(model, api.rollbacks.withdrawn.get(id) ?? id));
      return entry && entry.cacheExpiresAtMs > now && entry.build.expiresAtMs > now ? entry.build : null;
    }
    let best: { build: PinnedBuild; cacheExpiresAtMs: number } | null = null;
    for (const entry of cachedBuilds.values()) {
      if (entry.build.manifest.model !== model || entry.cacheExpiresAtMs <= now || entry.build.expiresAtMs <= now) continue;
      if (!matchesCatalogEntry(entry.build, catalogEntry)) continue;
      if (!best || entry.cacheExpiresAtMs > best.cacheExpiresAtMs) best = entry;
    }
    return best?.build ?? null;
  }
  async function autoCatalog(reqOptions?: { signal?: AbortSignal }): Promise<CatalogModelEntry[]> {
    const now = options.now();
    if (cachedCatalog && cachedCatalog.expiresAtMs > now) return cachedCatalog.models;
    if (!sharedCatalog) {
      // Scrubbing aborts each Auto attempt; the next one joins the request still in flight instead of starting another.
      // A stalled request holds the attempts until its own timeout and retry.
      catalogAbort?.abort(); catalogAbort = new AbortController();
      const source = (takeHandoff(AUTO_MODEL_ID) as Promise<CatalogModelEntry[]> | null) ?? api.catalog({ signal: catalogAbort.signal });
      const pending: Promise<CatalogModelEntry[]> = source.finally(readDevice).then(models => {
        if (sharedCatalog === pending) cachedCatalog = { models: catalog = models, expiresAtMs: options.now() + AUTO_METADATA_CACHE_TTL_MS };
        return models;
      }).finally(() => { if (sharedCatalog === pending) sharedCatalog = null; });
      pending.catch(() => undefined);
      sharedCatalog = pending;
    }
    return untilAborted(sharedCatalog, reqOptions?.signal);
  }
  async function latestForAuto(model: ModelId, resolvedCatalog: readonly CatalogModelEntry[] | null, fresh: boolean, reqOptions?: { signal?: AbortSignal }): Promise<PinnedBuild | null> {
    const now = options.now();
    const models = resolvedCatalog ?? (cachedCatalog && cachedCatalog.expiresAtMs > now ? cachedCatalog.models : null);
    const catalogEntry = models?.find(entry => entry.model === model);
    const cached = !fresh && cachedBuildFor(model, catalogEntry, now);
    if (cached && !withdrawn(cached)) return cached;
    const pending = !fresh && handedLatest?.get(model);
    if (pending) {
      try {
        const handed = await untilAborted(pending, reqOptions?.signal);
        if (handed.expiresAtMs > options.now() && !withdrawn(handed)) {
          if (!reqOptions?.signal?.aborted) cacheBuild(handed, catalogEntry?.latestBuildId);
          return handed;
        }
      } catch (error) { if (reqOptions?.signal?.aborted) throw error; }
    }
    const fetched = await api.latest(model, reqOptions);
    if (withdrawn(fetched)) return null;
    if (!fresh && !reqOptions?.signal?.aborted) cacheBuild(fetched, catalogEntry?.latestBuildId);
    return fetched;
  }

  function setPending(pending: ModelId | null): void { writer.forecast({ pendingModel: pending }); }
  function commitBuild(next: PinnedBuild, frame: string | null): void {
    cancelPoll();
    failed = false;
    const now = options.now();
    writer.forecast({ build: next, selectedFrame: frame, expired: false, pendingModel: null, autoSwitching: null, resolving: false });
    finishSwitch(true);
    cacheBuild(next);
    traceMark('av:metadata-ready', { frame, layer: null, buildId: next.manifest.buildId });
    offered = null; writer.notices({ newRun: '', newRunState: 'offered' });
    lastRunCheck = intent().requestedRun ? Number.NEGATIVE_INFINITY : now;
    if (fallbackRunModel === next.manifest.model) {
      fallbackRunModel = null;
      showHint(`Linked ${modelLabel(next.manifest.model)} run expired — showing latest`, 6000);
    } else if (hintTimer !== null) {
      clearHintTimer();
      writer.notices({ hint: '' });
    }
  }
  function clearBuild(): void {
    writer.forecast({ build: null, selectedFrame: null });
  }

  function commitFrame(frameId: string, requestedTime: string): void {
    if (requestedTime !== intent().requestedTime) autoAbort?.abort();
    batch(() => {
      writer.forecast({ selectedFrame: frameId });
      writer.intent({ requestedTime });
    });
  }

  function ensureLive(): boolean {
    const { build } = forecast();
    if (!build || options.mapFailed()) return false;
    try { assertNotExpired(build.manifest.expiresAt, options.now()); return true; }
    catch { expire(); return false; }
  }

  function expire(): void {
    if (forecast().expired || destroyed) return;
    const { pendingModel, autoSwitching } = forecast();
    dropCatalog(); handedLatest?.clear();
    cachedBuilds.clear();
    writer.forecast({ expired: true });
    hooks.stopTimer(); disposeExpiry();
    hooks.onExpired();
    // A switch already owns the replacement. Otherwise refresh only an unpinned run.
    if (!pendingModel && !autoSwitching && !intent().requestedRun) void load(intent().model);
  }

  /** A view, time or Field change follows the pending choice, even while the previous model is displayed. */
  async function loadAuto(fresh = false, quiet = false): Promise<boolean> {
    if (requested() !== AUTO_MODEL_ID || options.mapFailed() || options.aborted() || destroyed) return false;
    const { build, autoSwitching } = forecast();
    const staging = !!autoSwitching, chosen = autoSwitching === 'chosen';
    const { requestedTime, reference, requestedLayer } = intent();
    autoAbort?.abort();
    const request = new AbortController(); autoAbort = request;
    if (!quiet && !staging) failed = false;
    const prepare = handoff?.prepare;
    let descriptor: Promise<void> | undefined;
    let preparing: PinnedBuild | undefined, preparedFrame: string | undefined;
    const raw = options.center();
    const located = Number.isFinite(raw.lat) && Number.isFinite(raw.lon);
    const viewBounds = options.bounds?.() ?? null;
    const time = Date.parse(requestedTime ?? '');
    const layers = reference === 'agl' ? [...LIFT_LAYERS] : [...LIFT_LAYERS].reverse();
    if (!build && !quiet) { writer.notices({ freshness: 'Finding a forecast for this location…', error: '' }); writer.forecast({ resolving: true }); }
    // No run answered and one failed in transit: that reads as no network, not as no coverage here.
    let reached = false, lost = false, requestError: unknown;
    const failedRequest = (error: unknown): never => { requestError = error; throw error; };
    // A deliberate switch ranks the manual run only if the same discovery still allows it.
    const switchCatalog = staging && chosen ? autoCatalog({ signal: request.signal }) : null;
    let resolvedCatalog: readonly CatalogModelEntry[] | null = null;
    // Both time passes share a withdrawn answer. A new selection can retry.
    let rejected: Set<ModelId> | undefined;
    const tracked: Pick<ApiClient, 'catalog' | 'latest' | 'sample'> = {
      catalog: reqOptions => (switchCatalog ?? autoCatalog(reqOptions)).then(models => { resolvedCatalog = models; return models; }, failedRequest),
      latest: async (model, reqOptions) => {
        const next = rejected?.has(model) ? null : await latestForAuto(model, resolvedCatalog, fresh, reqOptions)
          .catch((error: unknown) => { lost ||= unreachable(error); return failedRequest(error); });
        if (!next) {
          (rejected ??= new Set()).add(model);
          return failedRequest(new Error('Run unavailable'));
        }
        reached = true;
        return next;
      },
      sample: (targetBuild, reqOptions) => {
        const frame = reqOptions.frames?.[0];
        if (prepare && !descriptor && frame && !targetBuild.fromDevice && numericAvailable()) {
          preparing = targetBuild; preparedFrame = frame;
          descriptor = prepare(targetBuild, frame, request.signal);
        }
        return api.sample(targetBuild, reqOptions);
      }
    };
    try {
      if (switchCatalog) resolvedCatalog = await switchCatalog.catch(() => { request.signal.throwIfAborted(); return null; });
      // A fresh resolution skips the pinned build and asks every model's latest pointer directly.
      const next = await resolveAutoBuild(tracked, {
        ...(located ? normalizePoint(raw.lat, raw.lon) : {}),
        ...(viewBounds ? { bounds: viewBounds } : {}),
        ...(!forecast().expired && build && !fresh && !(switchCatalog && withdrawn(build)) ? { currentBuild: build } : {}),
        globe: options.globe?.() ?? false, mapStartup: !build && !fresh && !staging,
        now: options.now,
        layers, field: requestedLayer, mapDataLift: numericAvailable(), signal: request.signal, ...(Number.isFinite(time) ? { validTimeMs: time } : {})
      });
      if (next && (switchCatalog || next.build !== build) && !request.signal.aborted) await readDevice();
      if (destroyed || request.signal.aborted || autoAbort !== request || requested() !== AUTO_MODEL_ID) return false;
      const { expired, selectedFrame } = forecast();
      // A poll can withdraw a candidate during its probe. Panning keeps the open run.
      if (next && ((!switchCatalog && next.build === build) || !withdrawn(next.build))) {
        if (next.build === preparing && next.frame.id === preparedFrame) preparing = undefined;
        const sameModel = !expired && build?.manifest.model === next.build.manifest.model;
        if (sameModel && build!.manifest.buildId === next.build.manifest.buildId) {
          if (selectedFrame !== null && selectedFrame !== next.frame.id) hooks.onSameBuild(next.frame.id);
          batch(() => {
            if (staging) writer.intent({ model: AUTO_MODEL_ID, ...(chosen ? { requestedRun: null } : {}) });
            writer.forecast({ selectedFrame: next.frame.id, autoSwitching: null });
            finishSwitch(true);
            if (requestedTime !== null && next.frame.validTime) writer.intent({ requestedTime: keptRequest(requestedTime, next.frame.validTime) });
          });
          hooks.onBuild(next.build, next.frame.id, true);
          hooks.startTimer();
          hooks.onUrl(staging && chosen ? 'push' : 'replace');
        } else if (fresh && sameModel && !laterBuild(next.build, build!)) {
          // An older run of the model shown, such as one held on the device: Update keeps the run on screen.
        } else return await load(AUTO_MODEL_ID, next, staging && chosen);
        return true;
      }
      if (staging && !forecast().expired && build) {
        return keepBuild(lost && !reached ? 'Auto unavailable — server unreachable' : 'Auto unavailable here');
      }
      if (!expired && intent().model === AUTO_MODEL_ID && build && build.expiresAtMs > options.now()) {
        hooks.onUrl('replace');
        return true;
      }
      hooks.stopTimer(); disposeExpiry(); clearBuild();
      failed = lost && !reached;
      reportFailure(failed ? UNREACHABLE : 'No forecast available');
      hooks.onUrl('replace');
      return true;
    } catch (error) {
      if (request.signal.aborted) return false;
      const fetched = error === requestError;
      if (staging && !forecast().expired && build) {
        return keepBuild(switchFailureText(AUTO_MODEL_ID, error, fetched));
      }
      failed = fetched && !build && unreachable(error);
      if (!build) {
        hooks.stopTimer(); disposeExpiry(); clearBuild();
        reportFailure(failureText(error, fetched));
      } else {
        writer.notices({ error: failureText(error, fetched) });
      }
      return true;
    } finally {
      if (staging && autoAbort === request && !request.signal.aborted) finishSwitch(false);
      if (preparing) request.abort();
      if (autoAbort === request) {
        // Keep a winning read cancellable through suspend or a pan until the map takes over.
        if (descriptor && !request.signal.aborted) void descriptor.then(() => { if (autoAbort === request) autoAbort = null; });
        else autoAbort = null;
        writer.forecast({ resolving: false });
      }
    }
  }

  function cancelSwitch() {
    resumeLoad = null;
    loadAbort?.abort(); loadAbort = null;
    autoAbort?.abort();
    batch(() => { finishSwitch(false); setPending(null); });
  }

  async function load(model: ModelId, resolved?: AutoForecastSelection, chosen = false, quiet = false): Promise<boolean> {
    if (options.mapFailed() || options.aborted() || destroyed) return false;
    resumeLoad = null;
    const { build, expired, pendingModel, autoSwitching } = forecast();
    if (!resolved && build && !expired && !intent().requestedRun && model === intent().model && model === build.manifest.model
      && (pendingModel || autoAbort || autoSwitching)) {
      // Returning to the model on screen cancels the switch without a new read.
      return keepBuild();
    }
    if (!resolved) finishSwitch(false);
    if (!resolved && build && !expired && model !== intent().model && (chosen || !intent().requestedRun)) {
      return new Promise<boolean>((resolve, reject) => {
        settleSwitch = resolve;
        void attempt(model, undefined, chosen).catch(reject);
      });
    }
    return attempt(model, resolved, chosen, quiet);
  }

  async function attempt(model: ModelId, resolved?: AutoForecastSelection, chosen = false, quiet = false): Promise<boolean> {
    const { build, expired } = forecast();
    if (chosen || model !== fallbackRunModel) fallbackRunModel = null;
    if (model === AUTO_MODEL_ID && intent().requestedRun && !chosen) {
      loadAbort?.abort(); autoAbort?.abort(); clearBuild(); setPending(null); hooks.onCleared('Run unavailable'); return false;
    }
    if (model === AUTO_MODEL_ID && !resolved) {
      loadAbort?.abort(); loadAbort = null;
      if (intent().model !== AUTO_MODEL_ID && build && !expired) {
        // Masking readings with pendingModel would blank the manual picture.
        writer.forecast({ pendingModel: null, autoSwitching: chosen ? 'chosen' : 'restore' });
        return loadAuto();
      }
      batch(() => {
        setPending(null);
        writer.intent({ model, ...(chosen ? { requestedRun: null } : {}) });
      });
      if (chosen) hooks.onUrl('push');
      return await loadAuto();
    }
    if (model !== AUTO_MODEL_ID) autoAbort?.abort();
    loadAbort?.abort();
    if (resolved) {
      hooks.stopTimer(); disposeExpiry();
      loadAbort = null;
      batch(() => {
        const requested = intent().requestedTime;
        writer.intent({ model, requestedRun: null, ...(requested !== null && resolved.frame.validTime ? { requestedTime: keptRequest(requested, resolved.frame.validTime) } : {}) });
        commitBuild(resolved.build, resolved.frame.id);
      });
      hooks.onLoading(model);
      hooks.onBuild(resolved.build, resolved.frame.id, true);
      disposeExpiry = hooks.watchExpiry(resolved.build, expire);
      hooks.startTimer();
      hooks.onUrl(chosen ? 'push' : 'replace');
      return true;
    }
    const request = new AbortController(); loadAbort = request;
    if (chosen) chosenRequest = request;
    let answered = false;
    const run = chosen ? null : intent().requestedRun;
    const staging = Boolean(build && !expired && !run);
    if (!staging && !quiet) {
      failed = false;
      hooks.stopTimer(); disposeExpiry();
      batch(() => {
        writer.intent({ model, ...(chosen ? { requestedRun: null } : {}) });
        writer.forecast({ pendingModel: model, build: null, selectedFrame: null, resolving: false });
      });
      hooks.onLoading(model);
    } else if (staging) {
      setPending(model);
    }
    try {
      const handed = takeHandoff(model, run ?? undefined) as Promise<PinnedBuild> | null;
      // The handed request belongs to this load alone; cancelling the load cancels it.
      if (handed) request.signal.addEventListener('abort', () => options.handoff?.controller.abort(), { once: true });
      const next = await (handed ? untilAborted(handed, request.signal) : run ? api.run(model, run, { signal: request.signal }) : api.latest(model, { signal: request.signal })).finally(readDevice);
      answered = true;
      if (destroyed || request.signal.aborted || loadAbort !== request) return false;
      if ((!run || next.fromDevice) && withdrawn(next)) throw new Error('Run unavailable');
      if (staging) { hooks.stopTimer(); disposeExpiry(); }
      const requested = intent().requestedTime, committed = committedFrame(next, requested, options.now());
      batch(() => {
        writer.intent({ model, ...(chosen ? { requestedRun: null } : {}), ...(committed.validTime ? { requestedTime: keptRequest(requested, committed.validTime) } : {}) });
        commitBuild(next, committed.id);
      });
      if (staging || quiet) hooks.onLoading(model);
      hooks.onBuild(next, committed.id, false);
      disposeExpiry = hooks.watchExpiry(next, expire);
      hooks.startTimer();
      hooks.onUrl(chosen ? 'push' : 'replace');
      return true;
    } catch (error) {
      if (request.signal.aborted || loadAbort !== request || (error instanceof DOMException && error.name === 'AbortError')) return false;
      // A linked run that has gone opens the model's latest; the link's route and hour stay.
      if (run && isGoneRun(error)) { fallbackRunModel = model; writer.intent({ requestedRun: null }); return await load(model); }
      if (staging && build && !forecast().expired) {
        return keepBuild(switchFailureText(model, error, !answered));
      }
      failed = !answered && unreachable(error);
      clearBuild(); reportFailure(failureText(error, !answered));
      return false;
    } finally {
      if (chosenRequest === request) chosenRequest = null;
      if (loadAbort === request) {
        loadAbort = null;
        if (forecast().pendingModel !== null) setPending(null);
        finishSwitch(false);
      }
    }
  }

  async function checkNewRun(): Promise<boolean> {
    const { build: current, expired } = forecast(), now = options.now();
    if (!current || expired || destroyed || updating || poll || catalog && now - lastRunCheck < NEW_RUN_CHECK_MS) return false;
    const request = poll = new AbortController();
    lastRunCheck = now;
    try {
      const models = await api.catalog({ signal: request.signal }).finally(readDevice);
      if (request !== poll || forecast().build !== current || updating) return false;
      catalog = models;
      const entry = catalog.find(model => model.model === current.manifest.model);
      // Only a later run or an active rollback displacing the shown build is offered: lagging or device responses stay quiet.
      const kind = entry?.latestBuildId && api.rollbacks.isWithdrawn(entry.model, entry.latestBuildId) ? null : catalogUpdate(entry, current.manifest);
      offered = kind && (intent().requestedRun ? `Linked ${modelLabel(current.manifest.model)} run superseded` : `${kind} ${modelLabel(current.manifest.model)} run`);
      writer.notices({ newRun: offered ?? '', newRunState: 'offered' });
      return true;
    } catch {
      // Best effort: a failed first read retries once after 30 s, then on the usual schedule.
      if (request === poll && !catalog) { catalog = []; lastRunCheck = now - NEW_RUN_CHECK_MS + FIRST_CATALOG_RETRY_MS; }
      return false;
    } finally { if (poll === request) poll = null; }
  }

  /** Loads the latest run of `model`, the fixed model shown; true once settled, false when cancelled. */
  async function loadLatest(model: ModelId, shown: PinnedBuild): Promise<boolean> {
    autoAbort?.abort(); loadAbort?.abort();
    const request = new AbortController(); loadAbort = request;
    try {
      const next = await api.latest(model, { signal: request.signal }).finally(readDevice);
      if (destroyed || request.signal.aborted || loadAbort !== request) return false;
      // The latest pointer can lag the catalog, or answer from the device offline: keep the run on screen.
      if (withdrawn(next) || !laterBuild(next, shown)) return true;
      const frame = committedFrame(next, intent().requestedTime, options.now());
      const resolved = next.manifest.frames.find(item => item.id === frame.id);
      if (resolved) await load(model, { build: next, frame: resolved });
      return true;
    } catch (error) {
      if (request.signal.aborted) return false;
      writer.notices({ error: failureText(error) });
      return true;
    } finally { if (loadAbort === request) loadAbort = null; }
  }

  async function updateRun(): Promise<void> {
    const { build: shown, pendingModel, autoSwitching } = forecast(), label = offered;
    if (destroyed || options.mapFailed() || !shown || updating || pendingModel || autoSwitching) return;
    updating = true;
    writer.notices({ newRunState: 'loading' });
    dropCatalog(); handedLatest?.clear(); cachedBuilds.clear();
    const model = intent().model;
    let settled = false;
    try { settled = model === AUTO_MODEL_ID ? await loadAuto(true) : await loadLatest(model, shown); }
    finally {
      updating = false;
      // A loaded run clears the notice; one that did not load marks it and offers Update again.
      if (!destroyed && forecast().build === shown) writer.notices(settled && label ? { newRun: `${label} not ready`, newRunState: 'retry' } : { newRun: label ?? '', newRunState: 'offered' });
    }
  }

  return {
    load, loadAuto, cancelSwitch,
    cancelAuto(source) {
      // Clock intent can be a tap on the current hour, with no subsequent selection.
      // Keep a pending switch alive until commitFrame actually changes the hour.
      if (source !== 'clock' || !forecast().autoSwitching) autoAbort?.abort();
    },
    checkNewRun, outlook: model => !!catalog?.find(entry => entry.model === model)?.outlookFrames,
    autoNext(atMs) {
      const { build } = forecast();
      const raw = options.center(), point = Number.isFinite(raw.lat) && Number.isFinite(raw.lon) ? normalizePoint(raw.lat, raw.lon) : {};
      const skip = refused?.buildId === build?.manifest.buildId ? refused!.models : null;
      const next = catalog && build && rankCatalogModels({ models: catalog, ...point, bounds: options.bounds?.() ?? null, validTimeMs: atMs, nowMs: options.now(), globe: options.globe?.() ?? false, field: intent().requestedLayer })
        .find(candidate => !skip?.has(candidate.model.model))?.model.model;
      return next && next !== build!.manifest.model ? next : null;
    },
    refuseNext(model, buildId) {
      if (refused?.buildId !== buildId) refused = { buildId, models: new Set() };
      refused.models.add(model);
    },
    updateRun, commitFrame, ensureLive, expire,
    retry() {
      const { build, pendingModel } = forecast();
      if (!failed || destroyed || build || pendingModel !== null || loadAbort || autoAbort) return null;
      return intent().model === AUTO_MODEL_ID ? loadAuto(false, true) : load(intent().model, undefined, false, true);
    },
    suspend() {
      const { pendingModel, autoSwitching } = forecast();
      const chosen = autoSwitching === 'chosen' || !!chosenRequest && !chosenRequest.signal.aborted && chosenRequest === loadAbort;
      const model = chosen ? pendingModel ?? AUTO_MODEL_ID : resumeModelFor(pendingModel, requested());
      resumeLoad = model === null ? null : autoSwitching ? loadAuto : () => attempt(model, undefined, chosen);
      loadAbort?.abort(); loadAbort = null;
      autoAbort?.abort(); dropCatalog(); catalogAbort?.abort(); cachedBuilds.clear(); hooks.stopTimer();
    },
    resume() {
      if (destroyed) return false;
      const { build, expired } = forecast();
      if (build && !expired) hooks.startTimer();
      if (resumeLoad) { const restart = resumeLoad; resumeLoad = null; void restart(); }
      return ensureLive();
    },
    dispose() {
      options.handoff?.controller.abort(); handoff = null;
      if (destroyed) return;
      destroyed = true;
      clearHintTimer();
      finishSwitch(false);
      loadAbort?.abort(); autoAbort?.abort(); dropCatalog(); catalogAbort?.abort(); cachedBuilds.clear(); disposeExpiry(); hooks.stopTimer();
    },
    get build() { return forecast().build; },
    get selectedFrame() { return forecast().selectedFrame; },
    get pendingModel() { return forecast().pendingModel; },
    get expired() { return forecast().expired; },
    get retryable() { return failed && !forecast().build; }
  };
}
