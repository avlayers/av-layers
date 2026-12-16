import {
  assertNotExpired,
  AUTO_MODEL_ID,
  failureKind,
  isGoneRun,
  normalizePoint,
  resolveAutoBuild,
  watchBuildExpiry,
  type AutoForecastSelection,
  type ForecastClient,
  type GeoPoint,
  type PinnedBuild
} from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import type { CatalogModelEntry, ModelId } from '@av/contracts/publication';
import { frameIndexFor } from '../timeline/timeline-model';
import { catalogUpdate, laterBuild, NEW_RUN_CHECK_MS } from './run-update';

export type ForecastApi = Pick<ForecastClient, 'catalog' | 'latest' | 'run' | 'sample'>;

interface ForecastPending {
  readonly model: ModelId;
  readonly run: string | null;
  readonly replacing?: string;
}

interface ForecastFailure {
  readonly model: ModelId;
  readonly run: string | null;
  readonly message: string | null;
  readonly unreachable: boolean;
  readonly replacing?: string;
}

interface NewRunOffer {
  readonly kind: 'New' | 'Updated';
  readonly label: string;
  readonly state: 'offered' | 'loading' | 'retry';
}

export type ForecastState =
  | { readonly kind: 'loading'; readonly model: ModelId; readonly run: string | null; readonly requestedTime: string | null; readonly replacing?: string }
  | {
      readonly kind: 'ready';
      readonly model: ModelId;
      readonly run: string | null;
      readonly build: PinnedBuild;
      readonly frameId: string | null;
      readonly requestedTime: string | null;
      readonly offer?: string;
      readonly pending: ForecastPending | null;
      readonly switchError: ForecastFailure | null;
      readonly newRun: NewRunOffer | null;
      readonly runFallbackNotice: string | null;
    }
  | { readonly kind: 'outside'; readonly model: ModelId; readonly run: string | null; readonly requestedTime: string | null }
  | { readonly kind: 'error'; readonly model: ModelId; readonly run: string | null; readonly requestedTime: string | null; readonly message: string | null; readonly unreachable: boolean; readonly replacing?: string }
  | {
      readonly kind: 'expired';
      readonly model: ModelId;
      readonly run: string | null;
      readonly build: PinnedBuild | null;
      readonly frameId: string | null;
      readonly requestedTime: string | null;
      readonly reason: 'expired' | 'withdrawn';
      readonly refreshing: boolean;
      readonly pending: ForecastPending | null;
      readonly switchError: ForecastFailure | null;
    };

export interface ForecastBuildCandidate {
  readonly model: ModelId;
  readonly run: string | null;
  readonly build: PinnedBuild;
  readonly frameId: string | null;
  readonly requestedTime: string | null;
  readonly offer?: string;
  readonly replacing?: string;
  readonly fromAuto: boolean;
}

interface ForecastLoadOptions {
  readonly model: ModelId;
  readonly run?: string | null;
  readonly requestedTime?: string | null;
  readonly replacing?: string;
  readonly resolved?: AutoForecastSelection;
  readonly reset?: boolean;
}

interface ForecastControllerOptions {
  readonly api: ForecastApi;
  readonly now?: () => number;
  readonly initial?: { readonly model?: ModelId; readonly run?: string | null; readonly requestedTime?: string | null };
  readonly point?: () => GeoPoint | null;
  readonly defaultTime?: (nowMs: number) => string | null;
  readonly fallbackAuto?: (
    probes: Pick<ForecastClient, 'catalog' | 'latest' | 'sample'>,
    options: { readonly lat: number; readonly lon: number; readonly validTimeMs: number; readonly now: () => number; readonly signal: AbortSignal }
  ) => Promise<AutoForecastSelection | null>;
  readonly readWithdrawals?: () => Promise<readonly (readonly [string, string | undefined])[] | undefined>;
  readonly prepareBuild?: (candidate: ForecastBuildCandidate, signal: AbortSignal) => Promise<'ok' | 'outside' | { readonly error: string | null }>;
  readonly lifecycle?: {
    readonly targets?: readonly EventTarget[];
    readonly isHidden?: () => boolean;
    readonly isOnline?: () => boolean;
  };
  readonly autoPoll?: boolean;
}

export interface ForecastController {
  getState(): ForecastState;
  subscribe(listener: () => void): () => void;
  load(options: ForecastLoadOptions): Promise<boolean>;
  selectFrame(frameId: string): void;
  acceptOffer(): Promise<boolean>;
  reset(next?: { readonly model?: ModelId; readonly run?: string | null; readonly requestedTime?: string | null }): void;
  retry(): Promise<boolean>;
  checkNewRun(force?: boolean): Promise<boolean>;
  ensureLive(): boolean;
  expire(): void;
  dismissRunFallback(): void;
  setPolling(enabled: boolean): void;
  dispose(): void;
  readonly discover: Pick<ForecastClient, 'catalog' | 'latest' | 'sample'>;
  readonly catalogModels: readonly CatalogModelEntry[];
  readonly withdrawn: ReadonlyMap<string, string | undefined>;
  readonly withdrawnVersion: number;
  readonly build: PinnedBuild | null;
  readonly selectedFrame: string | null;
  readonly expired: boolean;
}

/** A failed first catalog read retries once this soon, so one blip does not hide the outlook link for 5 min. */
export const FIRST_CATALOG_RETRY_MS = 30_000;
export const UNREACHABLE_MESSAGE = "Can't reach the forecast server";
const LIFT_LAYERS: readonly LayerId[] = ['usable-lift-agl', 'usable-lift-msl'];

export function modelDisplayName(id: ModelId): string {
  return id === AUTO_MODEL_ID ? 'Auto' : MODEL_OPTIONS.find(o => o.modelId === id)?.label ?? id.toUpperCase();
}

export function expiryMs(build: PinnedBuild): number {
  const published = Date.parse(build.manifest.expiresAt);
  return Number.isFinite(published) ? published : build.expiresAtMs;
}

/** A request's failure in plain words; `fetched` false means the error came from the app's own code, which keeps its message. */
export function failureText(error: unknown, fetched = true): string {
  const kind = fetched ? failureKind(error) : null;
  if (kind) return { unreachable: UNREACHABLE_MESSAGE, missing: 'Run unavailable', expired: 'Forecast expired' }[kind];
  return error instanceof Error ? error.message : String(error);
}

/** Brief reason shown when a staged switch fails while preserving the active forecast. */
export function switchFailureText(model: ModelId, error: unknown, fetched = true): string {
  const name = modelDisplayName(model), kind = fetched ? failureKind(error) : null;
  if (kind === 'unreachable') return `${name} unavailable — server unreachable`;
  if (kind === 'missing') return `${name} unavailable`;
  if (kind === 'expired') return `${name} forecast expired`;
  const detail = error instanceof Error ? error.message : String(error);
  return detail ? `${name} unavailable — ${detail}` : `${name} unavailable`;
}

export const isUnreachable = (error: unknown): boolean => failureKind(error) === 'unreachable';

/** `promise`, or a rejection with the signal's reason once it aborts first. */
export function untilAborted<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener('abort', abort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

const isAbort = (error: unknown) => error instanceof DOMException && error.name === 'AbortError';

/** Headless, map-free, Preact-free forecast controller owning discriminated state, build/frame alignment, expiry, and new-run checks. */
export function createForecastController(options: ForecastControllerOptions): ForecastController {
  const { api, fallbackAuto, readWithdrawals, prepareBuild } = options;
  const now = options.now ?? Date.now;
  const isOnline = () => options.lifecycle?.isOnline?.() ?? true;
  const isHidden = () => options.lifecycle?.isHidden?.() ?? false;

  let currentModel: ModelId = options.initial?.model ?? AUTO_MODEL_ID;
  let currentRun: string | null = options.initial?.run ?? null;
  let requestedTime: string | null = options.initial?.requestedTime ?? null;
  let state: ForecastState = { kind: 'loading', model: currentModel, run: currentRun, requestedTime };

  let build: PinnedBuild | null = null, selectedFrame: string | null = null;
  let expired = false, expiredReason: 'expired' | 'withdrawn' = 'expired', destroyed = false;
  let fallbackRunModel: ModelId | null = null, runFallbackNotice: string | null = null;
  let lastFailedRequest: ForecastLoadOptions | null = null, activeReplacing: string | undefined;
  let loadAbort: AbortController | null = null, disposeExpiry = () => {};

  let catalogModels: readonly CatalogModelEntry[] = [];
  const withdrawn = new Map<string, string | undefined>(), latestCatalog = new Map<string, CatalogModelEntry>();
  let withdrawnVersion = 0, sharedCatalog: Promise<CatalogModelEntry[]> | null = null;
  let catalogAbort: AbortController | null = null, catalogInUse = false;

  const listeners = new Set<() => void>();
  const notify = () => { for (const fn of listeners) fn(); };
  const setState = (next: ForecastState) => { state = next; notify(); };
  const activeBuildId = () => build?.manifest.buildId ?? activeReplacing ?? currentRun;

  function setExpiredState(reason: 'expired' | 'withdrawn', refreshing: boolean, pending: ForecastPending | null, switchError: ForecastFailure | null, fallbackBuild: PinnedBuild | null = build): void {
    setState({ kind: 'expired', model: currentModel, run: currentRun, build: fallbackBuild, frameId: selectedFrame, requestedTime, reason, refreshing, pending, switchError });
  }

  function applyWithdrawalState(): void {
    const id = activeBuildId();
    if (!id || !withdrawn.has(id)) return;
    if (expired && expiredReason === 'withdrawn') { notify(); return; }
    expired = true; expiredReason = 'withdrawn'; disposeExpiry();
    const pending = state.kind === 'ready' || state.kind === 'expired' ? state.pending : null;
    const switchError = state.kind === 'ready' || state.kind === 'expired' ? state.switchError : null;
    setExpiredState('withdrawn', loadAbort !== null && currentRun !== id, pending, switchError);
  }

  function computeNewRun(target: PinnedBuild): NewRunOffer | null {
    const entry = latestCatalog.get(target.manifest.model);
    if (!entry || (entry.latestBuildId && withdrawn.has(entry.latestBuildId))) return null;
    const kind = catalogUpdate(entry, target.manifest);
    return kind ? { kind, label: `${kind} ${modelDisplayName(target.manifest.model)} run`, state: 'offered' } : null;
  }

  function ingestCatalog(entries: CatalogModelEntry[]): void {
    catalogModels = entries;
    let added = false;
    for (const entry of entries) {
      for (const id of entry.rolledBackFrom ?? []) {
        if (!withdrawn.has(id) || withdrawn.get(id) !== entry.latestBuildId) { withdrawn.set(id, entry.latestBuildId); added = true; }
      }
      const prior = latestCatalog.get(entry.model);
      if (!prior?.cycle || !prior.latestBuildId || withdrawn.has(prior.latestBuildId) || catalogUpdate(entry, { cycle: prior.cycle, buildId: prior.latestBuildId })) {
        latestCatalog.set(entry.model, entry);
      }
    }
    if (added) withdrawnVersion += 1;
    if (build && !expired && state.kind === 'ready') state = { ...state, newRun: computeNewRun(build) };
    const id = activeBuildId();
    if (id && withdrawn.has(id)) applyWithdrawalState();
    else notify();
  }

  function readCatalog(forPoll: boolean): Promise<CatalogModelEntry[]> {
    if (sharedCatalog && catalogAbort) return sharedCatalog;
    catalogAbort?.abort();
    const ac = catalogAbort = new AbortController();
    if (forPoll) catalogInUse = false;
    const stored = readWithdrawals
      ? readWithdrawals().then(ids => {
          if (!ids || ac.signal.aborted || destroyed) return;
          let added = false;
          for (const [id, target] of ids) if (!withdrawn.get(id)) { withdrawn.set(id, target); added = true; }
          if (!added) return;
          withdrawnVersion += 1;
          const id = activeBuildId();
          if (id && withdrawn.has(id)) applyWithdrawalState();
          else notify();
        }).catch(() => undefined)
      : Promise.resolve();
    const pending = api.catalog({ signal: ac.signal }).then(models => {
      if (ac.signal.aborted || destroyed) return models;
      ingestCatalog(models);
      if (!models.some(r => r.available) && sharedCatalog === pending) sharedCatalog = null;
      return models;
    }, (error: unknown) => {
      if (!ac.signal.aborted && sharedCatalog === pending) sharedCatalog = null;
      throw error;
    });
    pending.catch(() => undefined);
    sharedCatalog = pending;
    void Promise.allSettled([stored, pending]).then(() => { if (catalogAbort === ac) catalogAbort = null; });
    return pending;
  }

  const discover: Pick<ForecastClient, 'catalog' | 'latest' | 'sample'> = {
    catalog: () => { const r = sharedCatalog ?? readCatalog(false); catalogInUse = true; return r; },
    latest: (m, o) => api.latest(m, o),
    sample: (b, o) => api.sample(b, o)
  };

  function failTarget(model: ModelId, run: string | null, message: string | null, unreachable: boolean, replacing: string | undefined, keepBuild: boolean): void {
    lastFailedRequest = { model, run, ...(replacing ? { replacing } : {}) };
    if (keepBuild && build && (state.kind === 'ready' || state.kind === 'expired')) {
      const switchError: ForecastFailure = { model, run, message, unreachable, ...(replacing ? { replacing } : {}) };
      setState(state.kind === 'ready' ? { ...state, pending: null, switchError } : { ...state, pending: null, refreshing: false, switchError });
    } else {
      disposeExpiry();
      build = null; selectedFrame = null;
      setState({ kind: 'error', model, run, requestedTime, message, unreachable, ...(replacing ? { replacing } : {}) });
    }
  }

  function expire(): void {
    if ((expired && expiredReason === 'expired') || destroyed) return;
    expired = true; expiredReason = 'expired';
    loadAbort?.abort(); disposeExpiry();
    const prevSwitch = state.kind === 'ready' || state.kind === 'expired' ? state.switchError : null;
    const autoReload = !currentRun && !prevSwitch;
    setExpiredState('expired', autoReload, null, prevSwitch);
    if (autoReload) void load({ model: currentModel, run: null });
  }

  function ensureLive(): boolean {
    if (!build) return false;
    try { assertNotExpired(build.manifest.expiresAt, now()); return true; }
    catch { expire(); return false; }
  }

  async function load(req: ForecastLoadOptions): Promise<boolean> {
    if (destroyed) return false;
    const { model, replacing, resolved } = req;
    if (req.requestedTime !== undefined) requestedTime = req.requestedTime;
    if (req.reset) { disposeExpiry(); build = null; selectedFrame = null; expired = false; expiredReason = 'expired'; }
    if (model !== fallbackRunModel) { fallbackRunModel = null; runFallbackNotice = null; }
    const run = req.run !== undefined ? req.run : currentRun;

    if (!resolved && !replacing && requestedTime && state.kind === 'ready' && state.offer === requestedTime && state.model === model && state.run === run && state.build.expiresAtMs > now()) {
      const frame = state.build.manifest.frames.find(f => f.validTime === requestedTime);
      if (frame) return await load({ model, run, requestedTime, resolved: { build: state.build, frame } });
    }

    loadAbort?.abort();
    const request = loadAbort = new AbortController();
    const staging = Boolean(build && (!expired || state.kind === 'expired') && !run && !resolved);
    activeReplacing = replacing;

    if (!resolved) {
      if (!staging) {
        disposeExpiry();
        currentModel = model; currentRun = run; build = null; selectedFrame = null; expired = false; expiredReason = 'expired';
        setState({ kind: 'loading', model, run, requestedTime, ...(replacing ? { replacing } : {}) });
        const id = activeBuildId();
        if (id && withdrawn.has(id)) applyWithdrawalState();
      } else {
        const pending: ForecastPending = { model, run, ...(replacing ? { replacing } : {}) };
        if (state.kind === 'ready') setState({ ...state, pending, switchError: null });
        else if (state.kind === 'expired') setState({ ...state, pending, refreshing: state.reason !== 'withdrawn' || run !== activeBuildId(), switchError: null });
      }
    }

    const isStale = () => destroyed || request.signal.aborted || loadAbort !== request;
    const nowMs = now();
    const targetIso = requestedTime ?? options.defaultTime?.(nowMs) ?? null;
    const targetMs = targetIso ? Date.parse(targetIso) : nowMs;

    try {
      let nextBuild: PinnedBuild | null = null, preferredFrameId: string | null = null;
      if (resolved) {
        nextBuild = resolved.build; preferredFrameId = resolved.frame.id;
      } else if (model === AUTO_MODEL_ID) {
        const raw = options.point?.() ?? null, located = raw !== null && Number.isFinite(raw.lat) && Number.isFinite(raw.lon);
        let failed = false, netLost = false, passCatalog: Promise<CatalogModelEntry[]> | undefined;
        const passLatest = new Map<string, Promise<PinnedBuild>>();
        const lost = (error: unknown): never => { failed = true; netLost ||= isUnreachable(error); throw error; };
        const probes: Pick<ForecastClient, 'catalog' | 'latest' | 'sample'> = {
          catalog: () => passCatalog ??= discover.catalog().then(rows => { failed ||= !rows.some(r => r.available); return rows; }, lost),
          latest(m, o) { let p = passLatest.get(m); if (!p) passLatest.set(m, p = api.latest(m, o).catch(lost)); return p; },
          sample: (b, o) => api.sample(b, o).catch(lost)
        };
        const resolvePass = (validTimeMs?: number) => resolveAutoBuild(probes, {
          ...(located ? normalizePoint(raw.lat, raw.lon) : {}), now, layers: LIFT_LAYERS, signal: request.signal,
          ...(validTimeMs !== undefined && Number.isFinite(validTimeMs) ? { validTimeMs } : {})
        });
        let picked = await resolvePass(Number.isFinite(targetMs) ? targetMs : undefined);
        if (isStale()) return false;
        if (!picked && fallbackAuto && located) {
          picked = await fallbackAuto(probes, { lat: raw.lat, lon: raw.lon, validTimeMs: Number.isFinite(targetMs) ? targetMs : nowMs, now, signal: request.signal });
          if (isStale()) return false;
        }
        if (picked) {
          nextBuild = picked.build; preferredFrameId = picked.frame.id;
        } else {
          const clamped = await resolvePass(undefined);
          if (isStale()) return false;
          if (clamped) {
            nextBuild = clamped.build;
          } else if (!failed && isOnline()) {
            if (replacing) { failTarget(model, run, 'Run not ready', false, replacing, Boolean(build)); return false; }
            disposeExpiry(); build = null; selectedFrame = null; lastFailedRequest = null;
            setState({ kind: 'outside', model, run, requestedTime });
            return true;
          } else {
            failTarget(model, run, null, !isOnline() || netLost, replacing, Boolean(build && (staging || expired)));
            return false;
          }
        }
      } else if (run) {
        nextBuild = await api.run(model, run, { signal: request.signal });
      } else {
        nextBuild = await api.latest(model, { signal: request.signal });
      }

      if (isStale()) return false;
      if (!nextBuild) { failTarget(model, run, null, false, replacing, Boolean(build && (staging || expired))); return false; }

      if (expiryMs(nextBuild) <= now()) {
        if (!build || (currentModel === model && currentRun === run)) {
          expired = true; expiredReason = 'expired'; currentModel = model; currentRun = run;
          setExpiredState('expired', false, null, { model, run, message: 'Forecast expired', unreachable: false }, build ?? nextBuild);
        } else {
          failTarget(model, run, 'Forecast expired', false, replacing, true);
        }
        return false;
      }

      if (replacing && (withdrawn.has(nextBuild.manifest.buildId) || (build?.manifest.buildId === replacing && build.manifest.model === nextBuild.manifest.model && withdrawn.get(replacing) !== nextBuild.manifest.buildId && !laterBuild(nextBuild, build)))) {
        failTarget(model, run, 'Run not ready', false, replacing, Boolean(build));
        return false;
      }

      const frames = nextBuild.manifest.frames;
      if (!frames.length) { failTarget(model, run, null, false, replacing, Boolean(build && staging)); return false; }
      const dist = (iso: string) => Math.abs(Date.parse(iso) - targetMs);
      const frame = requestedTime
        ? frames.reduce((a, b) => (dist(a.validTime) <= dist(b.validTime) ? a : b))
        : frames.find(f => f.id === preferredFrameId) ?? frames[frameIndexFor(frames, null, targetMs)] ?? frames[0]!;
      const offer = requestedTime && dist(frame.validTime) ? frame.validTime : undefined;
      const pickedFrameId = offer ? null : frame.id;
      const nextTime = requestedTime ?? frame.validTime;

      if (prepareBuild && !offer) {
        const prep = await prepareBuild({ model, run, build: nextBuild, frameId: pickedFrameId, requestedTime: nextTime, ...(replacing ? { replacing } : {}), fromAuto: model === AUTO_MODEL_ID }, request.signal);
        if (isStale()) return false;
        if (prep === 'outside') {
          if (replacing) failTarget(model, run, 'Run not ready', false, replacing, Boolean(build));
          else { disposeExpiry(); build = null; selectedFrame = null; lastFailedRequest = null; setState({ kind: 'outside', model, run, requestedTime }); }
          return false;
        }
        if (prep !== 'ok') { failTarget(model, run, prep.error, false, replacing, Boolean(build && (staging || expired))); return false; }
      }

      build = nextBuild; selectedFrame = pickedFrameId; currentModel = model; currentRun = run; requestedTime = nextTime;
      expired = false; expiredReason = 'expired'; lastFailedRequest = null; activeReplacing = undefined;
      if (fallbackRunModel === nextBuild.manifest.model) {
        fallbackRunModel = null;
        runFallbackNotice = `Linked ${modelDisplayName(nextBuild.manifest.model)} run expired — showing latest`;
      } else {
        runFallbackNotice = null;
      }
      setState({ kind: 'ready', model, run, build: nextBuild, frameId: pickedFrameId, requestedTime: nextTime, ...(offer ? { offer } : {}), pending: null, switchError: null, newRun: computeNewRun(nextBuild), runFallbackNotice });
      disposeExpiry();
      disposeExpiry = watchBuildExpiry(expiryMs(nextBuild), expire, [...(options.lifecycle?.targets ?? [])], now);
      if (withdrawn.has(nextBuild.manifest.buildId)) applyWithdrawalState();
      return true;
    } catch (error) {
      if (isStale() || isAbort(error)) return false;
      if (run && isOnline() && isGoneRun(error)) { fallbackRunModel = model; currentRun = null; return await load({ model, run: null }); }
      const id = activeBuildId();
      if (id && withdrawn.has(id)) { applyWithdrawalState(); return false; }
      const netFail = isUnreachable(error);
      const msg = (staging || expired) && build ? switchFailureText(model, error, true) : failureText(error, true);
      failTarget(model, run, msg, netFail, replacing, Boolean((staging || expired) && build));
      return false;
    } finally {
      if (loadAbort === request) loadAbort = null;
    }
  }

  function checkNewRun(force = false): Promise<boolean> {
    if (destroyed || (!force && isHidden())) return Promise.resolve(false);
    return readCatalog(true).then(() => true, () => false);
  }

  function retry(): Promise<boolean> {
    if (destroyed) return Promise.resolve(false);
    const sw = (state.kind === 'ready' || state.kind === 'expired') ? state.switchError : null;
    if (sw) return load({ model: sw.model, run: sw.run, ...(sw.replacing ? { replacing: sw.replacing } : {}) });
    if (state.kind === 'expired') return load({ model: state.model, run: state.run });
    if (state.kind === 'error') return load(lastFailedRequest ?? { model: state.model, run: state.run });
    return Promise.resolve(false);
  }

  let lifecycleAbort: AbortController | null = null, pollTimer: ReturnType<typeof setInterval> | null = null;
  function setPolling(enabled: boolean): void {
    if (!enabled) {
      lifecycleAbort?.abort(); lifecycleAbort = null;
      if (pollTimer !== null) { clearInterval(pollTimer); pollTimer = null; }
      catalogAbort?.abort(); catalogAbort = null; sharedCatalog = null;
      return;
    }
    if (destroyed || lifecycleAbort || !options.lifecycle?.targets?.length) return;
    const ac = lifecycleAbort = new AbortController();
    const onResume = () => { if (!destroyed && !isHidden()) { ensureLive(); void checkNewRun(true); } };
    const onOnline = () => { if (destroyed) return; if (state.kind === 'error' && state.unreachable) void retry(); if (!isHidden()) void checkNewRun(true); };
    const onHide = () => { if (!catalogAbort || !catalogInUse) { catalogAbort?.abort(); catalogAbort = null; sharedCatalog = null; } };
    for (const t of options.lifecycle.targets) {
      t.addEventListener('visibilitychange', onResume, { signal: ac.signal });
      t.addEventListener('pageshow', onResume, { signal: ac.signal });
      t.addEventListener('online', onOnline, { signal: ac.signal });
      t.addEventListener('pagehide', onHide, { signal: ac.signal });
    }
    pollTimer = setInterval(() => { if (!destroyed && !isHidden()) void checkNewRun(true); }, NEW_RUN_CHECK_MS);
    void checkNewRun(true);
  }
  if (options.autoPoll) setPolling(true);

  return {
    getState: () => state,
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    load,
    selectFrame(frameId) {
      if (!build || expired) return;
      const frame = build.manifest.frames.find(f => f.id === frameId);
      if (!frame) return;
      selectedFrame = frameId; requestedTime = frame.validTime;
      if (state.kind === 'ready') setState({ ...state, frameId, requestedTime });
    },
    acceptOffer: () => (state.kind === 'ready' && state.offer ? load({ model: state.model, run: state.run, requestedTime: state.offer }) : Promise.resolve(false)),
    reset(next) {
      loadAbort?.abort(); disposeExpiry();
      build = null; selectedFrame = null; expired = false; expiredReason = 'expired';
      fallbackRunModel = null; runFallbackNotice = null; lastFailedRequest = null; activeReplacing = undefined;
      if (next?.model !== undefined) currentModel = next.model;
      if (next?.run !== undefined) currentRun = next.run;
      if (next?.requestedTime !== undefined) requestedTime = next.requestedTime;
      setState({ kind: 'loading', model: currentModel, run: currentRun, requestedTime });
    },
    retry, checkNewRun, ensureLive, expire,
    dismissRunFallback() { if (runFallbackNotice !== null) { runFallbackNotice = null; if (state.kind === 'ready') setState({ ...state, runFallbackNotice: null }); } },
    setPolling,
    dispose() {
      if (destroyed) return;
      destroyed = true; setPolling(false); loadAbort?.abort(); disposeExpiry(); listeners.clear();
    },
    discover,
    get catalogModels() { return catalogModels; },
    get withdrawn() { return withdrawn; },
    get withdrawnVersion() { return withdrawnVersion; },
    get build() { return build; },
    get selectedFrame() { return selectedFrame; },
    get expired() { return expired; }
  };
}
