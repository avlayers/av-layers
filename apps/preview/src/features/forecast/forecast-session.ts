import {
  ApiClient, assertNotExpired, AUTO_MODEL_ID, normalizePoint, resolveAutoBuild,
  type AutoForecastSelection, type GeoPoint, type PinnedBuild
} from '@av/client';
import type { GeographicBounds } from '@av/contracts/geometry';
import type { CatalogModelEntry, ModelId } from '@av/contracts/publication';
import type { PreviewIntent, PreviewWriter } from '../../stores/app-store';
import { committedFrame, LIFT_LAYERS, resumeModelFor } from './forecast-model';
import { traceMark } from '../../platform/trace';
import type { DiscoveryHandoff } from '../../app/discovery-handoff';

const AUTO_METADATA_CACHE_TTL_MS = 15_000;
/** How often an open session asks the catalog whether a newer run of the pinned model exists. */
const NEW_RUN_CHECK_MS = 5 * 60_000;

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
  readonly intent: () => Pick<PreviewIntent, 'model' | 'reference' | 'customLayer' | 'requestedLayer' | 'requestedTime'>;
  readonly center: () => GeoPoint;
  readonly bounds?: () => GeographicBounds | null;
  readonly globe?: () => boolean;
  readonly mapFailed: () => boolean;
  readonly aborted: () => boolean;
  readonly now: () => number;
  readonly hooks: ForecastHooks;
}

interface ForecastSession {
  /** Loads `model`; `chosen` (the pilot picked it) adds a history entry once its build commits. */
  load(model: ModelId, resolved?: AutoForecastSelection, chosen?: boolean): Promise<void>;
  loadAuto(): Promise<void>;
  cancelAuto(): void;
  /** Asks the catalog (at most every few minutes) whether the pinned model has a newer cycle; shows a notice when it does. */
  checkNewRun(): Promise<void>;
  /** Adopts the newest run of the current model or Auto, keeping the requested time where the new run covers it. */
  updateRun(): Promise<void>;
  commitFrame(frameId: string, requestedTime: string): void;
  ensureLive(): boolean;
  expire(): void;
  suspend(): ModelId | null;
  resume(model: ModelId): void;
  dispose(): void;
  readonly build: PinnedBuild | null;
  readonly selectedFrame: string | null;
  readonly pendingModel: ModelId | null;
  readonly expired: boolean;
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
  const { api, writer, intent, hooks } = options;
  let build: PinnedBuild | null = null, selectedFrame: string | null = null, pendingModel: ModelId | null = null, expired = false;
  let buildFromAuto = false, lastRunCheck = Number.NEGATIVE_INFINITY;
  let loadAbort: AbortController | null = null, autoAbort: AbortController | null = null, resumeModel: ModelId | null = null;
  let disposeExpiry = (): void => {}, destroyed = false;
  let cachedCatalog: { models: CatalogModelEntry[]; expiresAtMs: number } | null = null;
  const cachedBuilds = new Map<string, { build: PinnedBuild; cacheExpiresAtMs: number }>();
  let handoff = options.handoff ?? null;
  /** The handed-off request for `model`, once; a different first request aborts it. */
  function takeHandoff(model: ModelId): Promise<PinnedBuild | CatalogModelEntry[]> | null {
    const taken = handoff; handoff = null;
    if (!taken) return null;
    if (taken.model === model) return taken.result;
    taken.controller.abort(); return null;
  }
  /** The handed catalog while in flight: shared by every Auto attempt, cached whoever is waiting. */
  let handedCatalog: Promise<CatalogModelEntry[]> | null = null;
  /** The handed build of the restored view's Auto model, the same way: shared while in flight, then cached. */
  let handedLatest = options.handoff?.latest ?? null;
  if (handedLatest) {
    const handed = handedLatest;
    handed.result.then(fetched => { if (handedLatest === handed) { handedLatest = null; cacheBuild(fetched); } }, () => { if (handedLatest === handed) handedLatest = null; });
  }
  /** Keeps a live build for Auto's next resolutions; nothing is kept once the session expired. */
  function cacheBuild(fetched: PinnedBuild): void {
    const now = options.now();
    if (!expired && !destroyed && fetched.expiresAtMs > now) cachedBuilds.set(fetched.manifest.model, { build: fetched, cacheExpiresAtMs: now + AUTO_METADATA_CACHE_TTL_MS });
  }

  const autoApi: Pick<ApiClient, 'catalog' | 'latest' | 'sample'> = {
    async catalog(reqOptions) {
      const now = options.now();
      if (cachedCatalog && cachedCatalog.expiresAtMs > now) return cachedCatalog.models;
      if (!handedCatalog) {
        const handed = takeHandoff(AUTO_MODEL_ID) as Promise<CatalogModelEntry[]> | null;
        if (handed) {
          const pending: Promise<CatalogModelEntry[]> = handed.then(models => {
            cachedCatalog = { models, expiresAtMs: options.now() + AUTO_METADATA_CACHE_TTL_MS };
            return models;
          }).finally(() => { if (handedCatalog === pending) handedCatalog = null; });
          pending.catch(() => undefined);
          handedCatalog = pending;
        }
      }
      if (handedCatalog) return untilAborted(handedCatalog, reqOptions?.signal);
      const models = await api.catalog(reqOptions);
      if (!reqOptions?.signal?.aborted) {
        cachedCatalog = { models, expiresAtMs: options.now() + AUTO_METADATA_CACHE_TTL_MS };
      }
      return models;
    },
    async latest(model, reqOptions) {
      const now = options.now();
      if (!expired && build?.manifest.model === model && build.expiresAtMs > now) return build;
      const entry = cachedBuilds.get(model);
      if (entry && entry.cacheExpiresAtMs > now && entry.build.expiresAtMs > now) return entry.build;
      if (handedLatest?.model === model) {
        try { return await untilAborted(handedLatest.result, reqOptions?.signal); }
        catch (error) { if (reqOptions?.signal?.aborted) throw error; }
      }
      const fetched = await api.latest(model, reqOptions);
      if (!reqOptions?.signal?.aborted) cacheBuild(fetched);
      return fetched;
    },
    sample(targetBuild, reqOptions) {
      return api.sample(targetBuild, reqOptions);
    }
  };

  function setPending(pending: ModelId | null): void { pendingModel = pending; writer.forecast({ pendingModel: pending }); }
  function commitBuild(next: PinnedBuild, frame: string | null, fromAuto: boolean): void {
    build = next; selectedFrame = frame; expired = false; buildFromAuto = fromAuto;
    const now = options.now();
    if (next.expiresAtMs > now) {
      cachedBuilds.set(next.manifest.model, { build: next, cacheExpiresAtMs: now + AUTO_METADATA_CACHE_TTL_MS });
    }
    writer.forecast({ build: next, selectedFrame: frame, expired: false });
    traceMark('av:metadata-ready', { frame, layer: null, buildId: next.manifest.buildId });
    writer.notices({ newRun: '' }); lastRunCheck = now;
  }
  function clearBuild(): void {
    build = null; selectedFrame = null; buildFromAuto = false;
    writer.forecast({ build: null, selectedFrame: null });
  }

  function commitFrame(frameId: string, requestedTime: string): void {
    selectedFrame = frameId;
    writer.forecast({ selectedFrame: frameId });
    writer.intent({ requestedTime });
  }

  function ensureLive(): boolean {
    if (!build || options.mapFailed()) return false;
    try { assertNotExpired(build.manifest.expiresAt, options.now()); return true; }
    catch { expire(); return false; }
  }

  function expire(): void {
    if (expired || destroyed) return;
    expired = true;
    cachedCatalog = null; handedLatest = null;
    cachedBuilds.clear();
    writer.forecast({ expired: true });
    hooks.stopTimer(); loadAbort?.abort(); disposeExpiry();
    hooks.onExpired();
    if (intent().model === AUTO_MODEL_ID) void loadAuto();
  }

  /** `fresh` resolves without the pinned build, for an explicit update to a newer run. */
  async function loadAuto(fresh = false): Promise<void> {
    if (intent().model !== AUTO_MODEL_ID || options.mapFailed() || options.aborted() || destroyed) return;
    autoAbort?.abort();
    const request = new AbortController(); autoAbort = request;
    const raw = options.center();
    const located = Number.isFinite(raw.lat) && Number.isFinite(raw.lon);
    const viewBounds = options.bounds?.() ?? null;
    const time = Date.parse(intent().requestedTime ?? '');
    const custom = intent().requestedLayer;
    const layers = custom ? [custom, ...LIFT_LAYERS] : intent().reference === 'agl' ? [...LIFT_LAYERS] : [...LIFT_LAYERS].reverse();
    if (!build) { writer.notices({ freshness: 'Finding a forecast for this location…' }); writer.forecast({ resolving: true }); }
    try {
      // A fresh resolution skips the pinned build and asks every model's latest pointer directly.
      const next = await resolveAutoBuild(fresh ? { ...autoApi, latest: (model, reqOptions) => api.latest(model, reqOptions) } : autoApi, {
        ...(located ? normalizePoint(raw.lat, raw.lon) : {}),
        ...(viewBounds ? { bounds: viewBounds } : {}),
        ...(!expired && build && !fresh ? { currentBuild: build } : {}),
        globe: options.globe?.() ?? false,
        now: options.now,
        layers, signal: request.signal, ...(Number.isFinite(time) ? { validTimeMs: time } : {})
      });
      if (destroyed || request.signal.aborted || autoAbort !== request || intent().model !== AUTO_MODEL_ID) return;
      if (next) {
        if (!expired && build?.manifest.model === next.build.manifest.model && build.manifest.buildId === next.build.manifest.buildId) {
          buildFromAuto = true;
          if (fresh) writer.notices({ newRun: '' });
          if (selectedFrame !== null && selectedFrame !== next.frame.id) hooks.onSameBuild(next.frame.id);
          selectedFrame = next.frame.id;
          writer.forecast({ selectedFrame: next.frame.id });
          if (intent().requestedTime !== null && next.frame.validTime) {
            writer.intent({ requestedTime: next.frame.validTime });
          }
          hooks.onBuild(next.build, next.frame.id, true);
          hooks.startTimer();
          hooks.onUrl('replace');
        } else await load(AUTO_MODEL_ID, next);
        return;
      }
      if (!expired && buildFromAuto && build && build.expiresAtMs > options.now()) {
        hooks.onUrl('replace');
        return;
      }
      hooks.stopTimer(); disposeExpiry(); clearBuild();
      hooks.onCleared('No forecast available');
      hooks.onUrl('replace');
    } catch (error) {
      if (!request.signal.aborted) writer.notices({ error: error instanceof Error ? error.message : String(error) });
    } finally { if (autoAbort === request) { autoAbort = null; writer.forecast({ resolving: false }); } }
  }

  async function load(model: ModelId, resolved?: AutoForecastSelection, chosen = false): Promise<void> {
    if (options.mapFailed() || destroyed) return;
    resumeModel = null;
    if (model === AUTO_MODEL_ID && !resolved) {
      loadAbort?.abort(); loadAbort = null;
      if (!buildFromAuto && build !== null) {
        hooks.stopTimer(); disposeExpiry(); clearBuild();
      }
      setPending(null); writer.intent({ model });
      if (chosen) hooks.onUrl('push');
      await loadAuto(); return;
    }
    if (model !== AUTO_MODEL_ID) autoAbort?.abort();
    hooks.stopTimer(); disposeExpiry();
    loadAbort?.abort();
    if (resolved) {
      loadAbort = null;
      writer.intent({ model });
      setPending(null);
      commitBuild(resolved.build, resolved.frame.id, model === AUTO_MODEL_ID);
      if (intent().requestedTime !== null && resolved.frame.validTime) {
        writer.intent({ requestedTime: resolved.frame.validTime });
      }
      hooks.onLoading(model);
      hooks.onBuild(resolved.build, resolved.frame.id, true);
      disposeExpiry = hooks.watchExpiry(resolved.build, expire);
      hooks.startTimer();
      hooks.onUrl(chosen ? 'push' : 'replace');
      return;
    }
    const request = new AbortController(); loadAbort = request;
    writer.intent({ model });
    setPending(model); clearBuild(); writer.forecast({ expired: false });
    hooks.onLoading(model);
    try {
      const handed = takeHandoff(model) as Promise<PinnedBuild> | null;
      // The handed request belongs to this load alone; cancelling the load cancels it.
      if (handed) request.signal.addEventListener('abort', () => options.handoff?.controller.abort(), { once: true });
      const next = await (handed ? untilAborted(handed, request.signal) : api.latest(model, { signal: request.signal }));
      if (destroyed || request.signal.aborted || loadAbort !== request) return;
      const committed = committedFrame(next, intent().requestedTime, options.now());
      commitBuild(next, committed.id, false);
      if (committed.validTime) writer.intent({ requestedTime: committed.validTime });
      hooks.onBuild(next, committed.id, false);
      disposeExpiry = hooks.watchExpiry(next, expire);
      hooks.startTimer();
      setPending(null);
      hooks.onUrl(chosen ? 'push' : 'replace');
    } catch (error) {
      if (request.signal.aborted || loadAbort !== request || (error instanceof DOMException && error.name === 'AbortError')) return;
      clearBuild(); hooks.onCleared(error instanceof Error ? error.message : String(error));
    } finally {
      if (loadAbort === request) { loadAbort = null; setPending(null); }
    }
  }

  async function checkNewRun(): Promise<void> {
    const current = build, now = options.now();
    if (!current || expired || destroyed || now - lastRunCheck < NEW_RUN_CHECK_MS) return;
    lastRunCheck = now;
    try {
      const entry = (await api.catalog()).find(model => model.model === current.manifest.model);
      if (destroyed || build !== current || !entry?.available || !entry.latestBuildId || entry.latestBuildId === current.manifest.buildId) return;
      // A later cycle is a new run; the same or an earlier one is a correction or rollback of this run.
      const newer = entry.cycle !== undefined && Date.parse(entry.cycle) > Date.parse(current.manifest.cycle);
      writer.notices({ newRun: `${newer ? 'New' : 'Updated'} ${current.manifest.model} run` });
    } catch { /* Best effort: the next check retries. */ }
  }

  async function updateRun(): Promise<void> {
    if (destroyed || options.mapFailed()) return;
    cachedCatalog = null; handedLatest = null; cachedBuilds.clear();
    const model = intent().model;
    if (model === AUTO_MODEL_ID) { await loadAuto(true); return; }
    autoAbort?.abort(); loadAbort?.abort();
    const request = new AbortController(); loadAbort = request;
    try {
      const next = await api.latest(model, { signal: request.signal });
      if (destroyed || request.signal.aborted || loadAbort !== request) return;
      // The latest pointer can lag the catalog briefly; keep the pinned build and check again later.
      if (next.manifest.buildId === build?.manifest.buildId) { writer.notices({ newRun: '' }); lastRunCheck = options.now(); return; }
      const frame = committedFrame(next, intent().requestedTime, options.now());
      const resolved = next.manifest.frames.find(item => item.id === frame.id);
      if (resolved) await load(model, { build: next, frame: resolved });
    } catch (error) {
      if (!request.signal.aborted) writer.notices({ error: error instanceof Error ? error.message : String(error) });
    } finally { if (loadAbort === request) loadAbort = null; }
  }

  return {
    load, loadAuto, cancelAuto() { autoAbort?.abort(); }, checkNewRun, updateRun, commitFrame, ensureLive, expire,
    suspend() {
      resumeModel = resumeModelFor(pendingModel, intent().model);
      cachedCatalog = null; cachedBuilds.clear();
      loadAbort?.abort(); autoAbort?.abort(); hooks.stopTimer();
      return resumeModel;
    },
    resume(model) { resumeModel = null; void load(model); },
    dispose() {
      options.handoff?.controller.abort(); handoff = null;
      if (destroyed) return;
      destroyed = true;
      loadAbort?.abort(); autoAbort?.abort(); disposeExpiry(); hooks.stopTimer();
    },
    get build() { return build; },
    get selectedFrame() { return selectedFrame; },
    get pendingModel() { return pendingModel; },
    get expired() { return expired; }
  };
}
