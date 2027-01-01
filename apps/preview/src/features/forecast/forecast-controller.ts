/**
 * Forecast controller used by `LaunchPage`. The map view (`forecast-session.ts`) keeps its own
 * `resolveAutoBuild`, `isGoneRun`, and `catalogUpdate` orchestration until its lifecycle is next touched.
 */
import {
  AUTO_MODEL_ID,
  LIFT_LAYERS,
  failureKind,
  isGoneRun,
  resolveAutoBuild,
  selectHostFrame,
  watchBuildExpiry,
  type AutoForecastSelection,
  type ForecastClient,
  type GeoPoint,
  type PinnedBuild
} from '@av/client';
import type { Decision } from '@av/client/rollback';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import type { CatalogModelEntry, ModelId } from '@av/contracts/publication';
import { catalogUpdate, laterBuild, NEW_RUN_CHECK_MS } from './run-update';

export type ForecastApi = Pick<ForecastClient, 'catalog' | 'latest' | 'run' | 'sample' | 'rollbacks'>;

interface ForecastPending {
  readonly model: ModelId;
  readonly run: string | null;
  readonly replacing?: string | undefined;
}

interface ForecastFailure {
  readonly model: ModelId;
  readonly run: string | null;
  readonly message: string | null;
  readonly unreachable: boolean;
  readonly replacing?: string | undefined;
}

export type ForecastState =
  | { readonly kind: 'loading'; readonly model: ModelId; readonly run: string | null; readonly requestedTime: string | null; readonly timeRequested: boolean; readonly replacing?: string | undefined }
  | {
      readonly kind: 'ready';
      readonly model: ModelId;
      readonly run: string | null;
      readonly build: PinnedBuild;
      readonly frameId: string | null;
      readonly requestedTime: string | null;
      readonly timeRequested: boolean;
      readonly offer?: string | undefined;
      readonly pending: ForecastPending | null;
      readonly switchError: ForecastFailure | null;
      readonly newRun: 'New' | 'Updated' | null;
      readonly runFallbackNotice: string | null;
    }
  | { readonly kind: 'outside'; readonly model: ModelId; readonly run: string | null; readonly requestedTime: string | null; readonly timeRequested: boolean }
  | { readonly kind: 'error'; readonly model: ModelId; readonly run: string | null; readonly requestedTime: string | null; readonly timeRequested: boolean; readonly message: string | null; readonly unreachable: boolean; readonly replacing?: string | undefined }
  | {
      readonly kind: 'expired';
      readonly model: ModelId;
      readonly run: string | null;
      readonly build: PinnedBuild | null;
      readonly frameId: string | null;
      readonly requestedTime: string | null;
      readonly timeRequested: boolean;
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
  readonly offer?: string | undefined;
  readonly replacing?: string | undefined;
  readonly fromAuto: boolean;
}

type PreparationFailure = { readonly error: string | null };
/** Keep staged data private until final validation. Uncommitted loads are aborted on every exit. */
interface StagedBuild { commit(): 'ok' | PreparationFailure }
export type PreparedBuild = 'ok' | 'outside' | PreparationFailure | StagedBuild;

export type FallbackAutoResolver = (
  probes: Pick<ForecastClient, 'catalog' | 'latest' | 'sample'>,
  options: { readonly lat: number; readonly lon: number; readonly validTimeMs: number; readonly now: () => number; readonly signal: AbortSignal }
) => Promise<AutoForecastSelection | null>;

interface ForecastLoadOptions {
  readonly model: ModelId;
  readonly run?: string | null | undefined;
  readonly requestedTime?: string | null | undefined;
  readonly replacing?: string | undefined;
  readonly reset?: boolean | undefined;
}

interface ForecastControllerOptions {
  readonly api: ForecastApi;
  readonly now?: (() => number) | undefined;
  readonly initial?: { readonly model?: ModelId; readonly run?: string | null; readonly requestedTime?: string | null } | undefined;
  readonly point?: (() => GeoPoint | null) | undefined;
  readonly defaultTime?: ((nowMs: number) => string | null) | undefined;
  readonly fallbackAuto?: FallbackAutoResolver | undefined;
  readonly readWithdrawals?: (() => Promise<Iterable<Decision> | undefined> | undefined) | undefined;
  readonly prepareBuild?: ((candidate: ForecastBuildCandidate, signal: AbortSignal) => Promise<PreparedBuild>) | undefined;
  readonly lifecycle?: {
    readonly targets?: readonly EventTarget[];
    readonly isHidden?: () => boolean;
    readonly isOnline?: () => boolean;
  } | undefined;
}

export interface ForecastController {
  getState(): ForecastState;
  subscribe(listener: () => void): () => void;
  load(options: ForecastLoadOptions): Promise<boolean>;
  selectFrame(frameId: string): void;
  reset(next?: { readonly model?: ModelId; readonly run?: string | null; readonly requestedTime?: string | null }): void;
  retry(): Promise<boolean>;
  checkNewRun(force?: boolean): Promise<boolean>;
  dismissRunFallback(): void;
  setPolling(enabled: boolean): void;
  dispose(): void;
  readonly discover: Pick<ForecastClient, 'catalog' | 'latest' | 'sample' | 'rollbacks'>;
  readonly catalogModels: readonly CatalogModelEntry[];
  readonly withdrawn: ReadonlyMap<string, string | undefined>;
}

export function modelDisplayName(id: ModelId): string {
  return id === AUTO_MODEL_ID ? 'Auto' : MODEL_OPTIONS.find(o => o.modelId === id)?.label ?? id.toUpperCase();
}

export function expiryMs(build: PinnedBuild): number {
  const published = Date.parse(build.manifest.expiresAt);
  return Number.isFinite(published) ? published : build.expiresAtMs;
}

export const isUnreachable = (error: unknown): boolean => failureKind(error) === 'unreachable';

/** Headless, map-free, Preact-free forecast controller owning discriminated state, build/frame alignment, expiry, and new-run checks. */
export function createForecastController(options: ForecastControllerOptions): ForecastController {
  const { api, fallbackAuto, readWithdrawals, prepareBuild } = options;
  const now = options.now ?? Date.now;
  const isOnline = () => options.lifecycle?.isOnline?.() ?? true;
  const isHidden = () => options.lifecycle?.isHidden?.() ?? false;

  let state: ForecastState = {
    kind: 'loading',
    model: options.initial?.model ?? AUTO_MODEL_ID,
    run: options.initial?.run ?? null,
    requestedTime: options.initial?.requestedTime ?? null,
    timeRequested: Boolean(options.initial?.requestedTime)
  };
  let destroyed = false, fallbackModel: ModelId | null = null;
  let lastFailed: ForecastLoadOptions | null = null, activeReplacing: string | undefined;
  let loadAbort: AbortController | null = null, disposeExpiry = () => {};
  let catalogModels: readonly CatalogModelEntry[] = [];
  const { withdrawn } = api.rollbacks, latestCatalog = new Map<string, CatalogModelEntry>();
  let sharedCatalog: Promise<CatalogModelEntry[]> | null = null, catalogAbort: AbortController | null = null, catalogInUse = false;

  const listeners = new Set<() => void>();
  const notify = () => { for (const fn of listeners) fn(); };
  const setState = (next: ForecastState) => { state = next; notify(); };
  const withBuild = () => (state.kind === 'ready' || state.kind === 'expired' ? state : null);
  const activeId = () => withBuild()?.build?.manifest.buildId ?? activeReplacing ?? state.run;

  function toExpired(reason: 'expired' | 'withdrawn', refreshing: boolean, switchError: ForecastFailure | null, b = withBuild()?.build ?? null, model = state.model, run = state.run): void {
    disposeExpiry();
    const s = withBuild();
    setState({ kind: 'expired', model, run, build: b, frameId: s?.frameId ?? null, requestedTime: state.requestedTime, timeRequested: state.timeRequested, reason, refreshing, pending: reason === 'withdrawn' && !switchError ? (s?.pending ?? null) : null, switchError });
  }

  function syncWithdrawal(): void {
    const id = activeId();
    if (id && withdrawn.has(id) && !(state.kind === 'expired' && state.reason === 'withdrawn')) {
      toExpired('withdrawn', loadAbort !== null && state.run !== id, withBuild()?.switchError ?? null);
    } else {
      notify();
    }
  }

  function newRunFor(target: PinnedBuild): 'New' | 'Updated' | null {
    const e = latestCatalog.get(target.manifest.model);
    return e && (!e.latestBuildId || !withdrawn.has(e.latestBuildId)) ? catalogUpdate(e, target.manifest) : null;
  }

  function readDevice(signal: AbortSignal) {
    if (signal.aborted || destroyed) return;
    return readWithdrawals?.()?.then(ids => {
      if (ids && !signal.aborted && !destroyed) api.rollbacks.merge(ids, now());
    }).catch(() => undefined);
  }

  function readCatalog(forPoll: boolean): Promise<CatalogModelEntry[]> {
    if (sharedCatalog && catalogAbort) return sharedCatalog;
    catalogAbort?.abort();
    const ac = catalogAbort = new AbortController();
    if (forPoll) catalogInUse = false;
    const pending = api.catalog({ signal: ac.signal }).finally(() => readDevice(ac.signal)).then(entries => {
      if (ac.signal.aborted || destroyed) return entries;
      catalogModels = entries;
      for (const e of entries) {
        if (e.latestBuildId && withdrawn.has(e.latestBuildId)) continue;
        const prior = latestCatalog.get(e.model);
        if (!prior?.cycle || !prior.latestBuildId || withdrawn.has(prior.latestBuildId) || catalogUpdate(e, { cycle: prior.cycle, buildId: prior.latestBuildId })) latestCatalog.set(e.model, e);
      }
      if (state.kind === 'ready') state = { ...state, newRun: newRunFor(state.build) };
      syncWithdrawal();
      if (!entries.some(r => r.available) && sharedCatalog === pending) sharedCatalog = null;
      return entries;
    }, (error: unknown) => {
      if (!ac.signal.aborted && sharedCatalog === pending) { sharedCatalog = null; syncWithdrawal(); }
      throw error;
    }).finally(() => { if (catalogAbort === ac) catalogAbort = null; });
    pending.catch(() => undefined);
    sharedCatalog = pending;
    return pending;
  }

  const discover: ForecastController['discover'] = {
    rollbacks: api.rollbacks,
    catalog: () => { const r = sharedCatalog ?? readCatalog(false); catalogInUse = true; return r; },
    latest: (m, o) => api.latest(m, o),
    sample: (b, o) => api.sample(b, o)
  };

  function expire(): void {
    if (destroyed || (state.kind === 'expired' && state.reason === 'expired')) return;
    loadAbort?.abort();
    const autoReload = !state.run;
    toExpired('expired', autoReload, autoReload ? null : (withBuild()?.switchError ?? null));
    if (autoReload) void load({ model: state.model, run: null });
  }

  async function load(req: ForecastLoadOptions): Promise<boolean> {
    if (destroyed) return false;
    const { model, replacing } = req;
    const reqTime = req.requestedTime !== undefined ? req.requestedTime : state.requestedTime;
    const timeRequested = req.requestedTime !== undefined ? Boolean(req.requestedTime) : state.timeRequested;
    const run = req.run !== undefined ? req.run : state.run;
    if (model !== fallbackModel) fallbackModel = null;

    const reusedBuild = !replacing && reqTime && state.kind === 'ready' && state.offer === reqTime && state.model === model && state.run === run && state.build.expiresAtMs > now()
      ? state.build : null;

    loadAbort?.abort();
    const request = loadAbort = new AbortController();
    const staging = Boolean(!req.reset && !reusedBuild && withBuild()?.build && !run);
    activeReplacing = replacing;

    if (!reusedBuild) {
      if (!staging) {
        disposeExpiry();
        setState({ kind: 'loading', model, run, requestedTime: reqTime, timeRequested, replacing });
        const id = activeId();
        if (id && withdrawn.has(id)) syncWithdrawal();
      } else {
        const pending: ForecastPending = { model, run, replacing };
        if (state.kind === 'ready') setState({ ...state, pending, switchError: null });
        else if (state.kind === 'expired') setState({ ...state, pending, refreshing: state.reason !== 'withdrawn' || run !== activeId(), switchError: null });
      }
    }

    const stale = () => destroyed || request.signal.aborted || loadAbort !== request;
    const nowMs = now(), defaultIso = options.defaultTime?.(nowMs) ?? null, defaultMs = defaultIso ? Date.parse(defaultIso) : nowMs;
    const targetIso = reqTime ?? defaultIso, targetMs = targetIso ? Date.parse(targetIso) : nowMs;
    const failLoad = (message: string | null = null, unreachable = false, keep = Boolean(withBuild()?.build && (staging || state.kind === 'expired'))): false => {
      activeReplacing = undefined;
      lastFailed = { model, run, replacing };
      const s = withBuild();
      if (keep && s?.build) {
        const switchError: ForecastFailure = { model, run, message, unreachable, replacing };
        if (withdrawn.has(s.build.manifest.buildId)) toExpired('withdrawn', false, switchError);
        else setState(s.kind === 'ready' ? { ...s, pending: null, switchError } : { ...s, pending: null, refreshing: false, switchError });
      } else {
        disposeExpiry();
        setState({ kind: 'error', model, run, requestedTime: state.requestedTime, timeRequested: state.timeRequested, message, unreachable, replacing });
      }
      return false;
    };
    const failOutside = (): false => {
      if (replacing) return failLoad('Run not ready', false, Boolean(withBuild()?.build));
      disposeExpiry(); lastFailed = null; activeReplacing = undefined;
      setState({ kind: 'outside', model, run, requestedTime: reqTime, timeRequested });
      return false;
    };
    const checkCandidate = (next: PinnedBuild): boolean => {
      const shown = withBuild()?.build ?? null;
      if (expiryMs(next) <= now()) {
        activeReplacing = undefined;
        if (!shown || (state.model === model && state.run === run)) toExpired('expired', false, { model, run, message: 'Forecast expired', unreachable: false }, shown ?? next, model, run);
        else failLoad('Forecast expired', false, true);
        return false;
      }
      const id = next.manifest.buildId;
      const restored = state.kind === 'expired' && state.reason === 'withdrawn' && id === replacing;
      if (replacing && (withdrawn.has(id) || (shown?.manifest.buildId === replacing && shown.manifest.model === next.manifest.model
        && !restored && withdrawn.get(replacing) !== id && !laterBuild(next, shown)))) {
        return failLoad('Run not ready', false, Boolean(shown));
      }
      return true;
    };

    let staged: StagedBuild | undefined;
    try {
      let nextBuild: PinnedBuild | null = reusedBuild, preferredId: string | null = null;
      if (!nextBuild && model === AUTO_MODEL_ID) {
        const raw = options.point?.() ?? null, located = raw !== null && Number.isFinite(raw.lat) && Number.isFinite(raw.lon);
        let failed = false, netLost = false, passCat: Promise<CatalogModelEntry[]> | undefined;
        const passLatest = new Map<string, Promise<PinnedBuild>>();
        const lost = (e: unknown): never => { failed = true; netLost ||= isUnreachable(e); throw e; };
        const probes: Pick<ForecastClient, 'catalog' | 'latest' | 'sample'> = {
          catalog: () => passCat ??= discover.catalog().then(rows => { failed ||= !rows.some(r => r.available); return rows; }, lost),
          latest(m, o) { let p = passLatest.get(m); if (!p) passLatest.set(m, p = api.latest(m, o).catch(lost)); return p; },
          sample: (b, o) => api.sample(b, o).catch(lost)
        };
        const pass = (validTimeMs?: number) => resolveAutoBuild(probes, {
          ...(located ? { lat: raw.lat, lon: raw.lon } : {}), now, layers: LIFT_LAYERS, signal: request.signal,
          ...(validTimeMs !== undefined && Number.isFinite(validTimeMs) ? { validTimeMs } : {})
        });
        let picked = await pass(Number.isFinite(targetMs) ? targetMs : undefined);
        if (stale()) return false;
        if (!picked && fallbackAuto && located) {
          picked = await fallbackAuto(probes, { lat: raw.lat, lon: raw.lon, validTimeMs: Number.isFinite(targetMs) ? targetMs : nowMs, now, signal: request.signal });
          if (stale()) return false;
        }
        if (picked) { nextBuild = picked.build; preferredId = picked.frame.id; }
        else {
          const clamped = await pass(!timeRequested && Number.isFinite(defaultMs) ? defaultMs : undefined)
            ?? (!timeRequested && Number.isFinite(defaultMs) ? await pass(undefined) : null);
          if (stale()) return false;
          if (clamped) { nextBuild = clamped.build; if (!timeRequested) preferredId = clamped.frame.id; }
          else return !failed && isOnline() ? failOutside() : failLoad(null, !isOnline() || netLost);
        }
      } else if (!nextBuild) {
        nextBuild = await (run ? api.run(model, run, { signal: request.signal }) : api.latest(model, { signal: request.signal }));
      }

      if (stale()) return false;
      if (!nextBuild) return failLoad();
      if (replacing && withdrawn.has(nextBuild.manifest.buildId)) await readDevice(request.signal);
      if (stale() || !checkCandidate(nextBuild)) return false;

      const frames = nextBuild.manifest.frames;
      if (!frames.length) return failLoad(null, false, Boolean(withBuild()?.build && staging));
      const dist = (iso: string) => Math.abs(Date.parse(iso) - targetMs);
      const exact = reqTime ? frames.find(f => dist(f.validTime) === 0) : undefined;
      const frame = exact
        ?? (reqTime && timeRequested
          ? frames.reduce((a, b) => (dist(a.validTime) <= dist(b.validTime) ? a : b))
          : frames.find(f => f.id === preferredId) ?? selectHostFrame(frames, defaultMs) ?? frames[0]!);
      const offer = reqTime && timeRequested && !exact ? frame.validTime : undefined;
      const pickedId = offer ? null : frame.id, nextTime = timeRequested ? reqTime! : frame.validTime;

      if (prepareBuild && !offer) {
        const prep = await prepareBuild({ model, run, build: nextBuild, frameId: pickedId, requestedTime: nextTime, replacing, fromAuto: model === AUTO_MODEL_ID }, request.signal);
        if (stale()) return false;
        if (prep === 'outside') return failOutside();
        if (prep !== 'ok') {
          if ('error' in prep) return failLoad(prep.error);
          staged = prep;
        }
      }
      await readDevice(request.signal);
      if (stale() || !checkCandidate(nextBuild)) return false;

      lastFailed = null; activeReplacing = undefined;
      const notice = fallbackModel === nextBuild.manifest.model ? (fallbackModel = null, `Linked ${modelDisplayName(nextBuild.manifest.model)} run expired — showing latest`) : null;
      if (withdrawn.has(nextBuild.manifest.buildId)) { toExpired('withdrawn', false, null, nextBuild, model, run); return false; }
      if (staged) {
        const committed = staged.commit();
        if (committed !== 'ok') return failLoad(committed.error);
        staged = undefined;
      }
      setState({ kind: 'ready', model, run, build: nextBuild, frameId: pickedId, requestedTime: nextTime, timeRequested, offer, pending: null, switchError: null, newRun: newRunFor(nextBuild), runFallbackNotice: notice });
      disposeExpiry();
      disposeExpiry = watchBuildExpiry(expiryMs(nextBuild), expire, [...(options.lifecycle?.targets ?? [])], now);
      return true;
    } catch (error) {
      if (stale()) return false;
      if (run && isOnline() && isGoneRun(error)) { fallbackModel = model; return await load({ model, run: null, reset: true }); }
      const id = activeId();
      if (!staging && id && withdrawn.has(id)) { syncWithdrawal(); return false; }
      return failLoad(null, isUnreachable(error));
    } finally {
      if (staged) request.abort();
      if (loadAbort === request) { loadAbort = null; activeReplacing = undefined; }
    }
  }

  const checkNewRun = (force = false): Promise<boolean> =>
    destroyed || (!force && isHidden()) ? Promise.resolve(false) : readCatalog(true).then(() => true, () => false);

  function retry(): Promise<boolean> {
    if (destroyed) return Promise.resolve(false);
    const sw = withBuild()?.switchError;
    if (sw) return load({ model: sw.model, run: sw.run, replacing: sw.replacing });
    if (state.kind === 'expired') return load({ model: state.model, run: state.run });
    return state.kind === 'error' ? load(lastFailed ?? { model: state.model, run: state.run }) : Promise.resolve(false);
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
    const ac = lifecycleAbort = new AbortController(), opt = { signal: ac.signal };
    const onResume = () => {
      if (destroyed || isHidden()) return;
      // A live run that expired while its reload failed tries again, repeating what Retry would.
      if (state.kind === 'expired' && state.reason === 'expired' && !state.run && !loadAbort) void retry();
      void checkNewRun(true);
    };
    const onOnline = () => {
      if (destroyed) return;
      if (state.kind === 'error' && state.unreachable) void retry();
      onResume();
    };
    const onHide = () => { if (!catalogAbort || !catalogInUse) { catalogAbort?.abort(); catalogAbort = null; sharedCatalog = null; } };
    for (const t of options.lifecycle.targets) {
      t.addEventListener('visibilitychange', onResume, opt);
      t.addEventListener('pageshow', onResume, opt);
      t.addEventListener('online', onOnline, opt);
      t.addEventListener('pagehide', onHide, opt);
    }
    pollTimer = setInterval(onResume, NEW_RUN_CHECK_MS);
    void checkNewRun(true);
  }

  return {
    getState: () => state,
    subscribe(fn) { listeners.add(fn); return () => { listeners.delete(fn); }; },
    load,
    selectFrame(id) {
      const frame = state.kind === 'ready' ? state.build.manifest.frames.find(f => f.id === id) : undefined;
      if (frame && state.kind === 'ready') setState({ ...state, frameId: id, requestedTime: frame.validTime, timeRequested: true });
    },
    reset(next) {
      loadAbort?.abort(); disposeExpiry();
      fallbackModel = null; lastFailed = null; activeReplacing = undefined;
      const requestedTime = next?.requestedTime !== undefined ? next.requestedTime : state.requestedTime;
      const timeRequested = next?.requestedTime !== undefined ? Boolean(next.requestedTime) : state.timeRequested;
      setState({ kind: 'loading', model: next?.model ?? state.model, run: next?.run !== undefined ? next.run : state.run, requestedTime, timeRequested });
    },
    retry, checkNewRun,
    dismissRunFallback() { if (state.kind === 'ready' && state.runFallbackNotice !== null) setState({ ...state, runFallbackNotice: null }); },
    setPolling,
    dispose() { if (!destroyed) { destroyed = true; setPolling(false); loadAbort?.abort(); disposeExpiry(); listeners.clear(); } },
    discover,
    get catalogModels() { return catalogModels; },
    get withdrawn() { return withdrawn; }
  };
}
