import { signal, type ReadonlySignal } from '@preact/signals';
import { withinGeographicBounds, type GeographicBounds } from '@av/contracts/geometry';
import { airspaceIndexUrl, estimateAssetBytes, type AssetEstimateOptions } from './pack-assets';
import { readStored, writeStored } from '../../platform/storage';
import { flagPacks } from './pack-flag';
import { launchPack, ROUTE_PACK, routePackBounds } from './pack-ids';
import { downloadPoints } from './pack-points';
import { heldFrames, MAX_EXTRA_POINTS, servedRuns } from './point-inventory';
import { POINT_FRAME_BYTES, createEstimator, createPack, deletePack, syncPack, type PackDownloadDeps } from './pack-download';
import { ASSET_CACHE, assetKey, hasPoint, clearPackStore, openPackStore, PackQuotaError, pointKey, sweepPackStore, type Pack, type PackPoint, type PackStore } from './pack-store';
import { PACK_CHANNEL } from '../../platform/discovery';
import { VECTOR_TILEJSON_URL } from '../map/basemap';
import { lonNear } from '../map/mercator';

/** How often the stored bytes are measured while a download runs, and how often its progress is redrawn. */
const USAGE_MS = 2_000, PROGRESS_MS = 100;
/** One tab downloads at a time. */
const LOCK = 'av-packs';

interface PacksState {
  readonly packs: readonly Pack[];
  /** The pack downloading now, and how far along it is; `total` is 0 until its plan is read. */
  readonly active: { readonly id: string; readonly done: number; readonly total: number } | null;
  /** Where the running pass over several packs stands: packs finished, of how many. */
  readonly pass: { readonly index: number; readonly count: number } | null;
  /** Whether a download runs or waits its turn: a pack that is neither whole nor active is then waiting, and stopped otherwise. */
  readonly busy: boolean;
  /** Why the last download stopped short: the device is full, or a request failed. */
  readonly failed: 'full' | 'network' | null;
  /** Bytes the app stores on the device, and the browser's limit; null where the browser does not say. */
  readonly usage: number | null;
  readonly quota: number | null;
  /** Whether the browser granted persistent storage; null when unknown or unsupported. */
  readonly persisted: boolean | null;
}

/** Incremental storage estimate for downloading an area. */
export interface PackEstimate {
  /** Incremental map, terrain, site, airspace, font, and sprite bytes not yet cached. */
  readonly map: number;
  /** Incremental forecast bytes not yet cached: map tiles, route packs, and point forecasts. */
  readonly weather: number;
  /** Overlapping-run headroom reserved while old and new runs coexist during refresh. */
  readonly headroom: number;
}

/** What the pilot saved: each saved launch and the route get a pack of their own, kept as long as they stay saved. */
export interface SavedPlaces {
  readonly launches: ReadonlyArray<PackPoint & { readonly name: string }>;
  /** Launches opened lately: their forecasts join the packs they lie in. */
  readonly recent: readonly PackPoint[];
  /** The route the planner holds, when the pilot switched Offline on for it. */
  readonly route: readonly PackPoint[] | null;
}

/** Half the side of a saved launch's pack, and of the area inside it that holds full wind detail, in degrees of latitude. */
const LAUNCH_HALF = 0.25, DETAIL_HALF = 0.06;
/** Saved launches that get a pack, the last saved first: eight launch packs stay near the basemap host's limit for one download (pack-assets.ts). */
const MAX_LAUNCH_PACKS = 8;
/** At most this many unique route turnpoints join a route pack's point forecasts, so long routes stay within storage quota. */
const MAX_ROUTE_POINTS = 12;
/** Whether the pack follows something saved, so it is not the pilot's to delete here. */
export const followsSaved = (pack: Pick<Pack, 'id'>): boolean => pack.id === ROUTE_PACK || pack.id.startsWith('site:');

const around = (lat: number, lon: number, half: number): GeographicBounds => {
  const wide = half / Math.max(0.2, Math.cos(lat * Math.PI / 180));
  return [lonNear(lon - wide, 0), Math.max(-85, lat - half), lonNear(lon + wide, 0), Math.min(85, lat + half)];
};

type SavedPack = Pick<Pack, 'id' | 'name' | 'bounds' | 'detail' | 'line'>;

/**
 * The packs `saved` asks for. When `saved.route` is set, the route gets a pack with full wind detail at
 * its turnpoints; a route longer than `ROUTE_MAX` gets none.
 */
function savedPacks(saved: SavedPlaces): SavedPack[] {
  const packs: SavedPack[] = saved.launches.filter(({ lat }) => Math.abs(lat) < 84).slice(0, MAX_LAUNCH_PACKS).map(launch =>
    ({ id: launchPack(launch), name: launch.name, bounds: around(launch.lat, launch.lon, LAUNCH_HALF), detail: [around(launch.lat, launch.lon, DETAIL_HALF)] }));
  const bounds = saved.route ? routePackBounds(saved.route) : null;
  if (bounds && saved.route) {
    const line = saved.route.map(({ lat, lon }) => ({ lat, lon }));
    packs.push({ id: ROUTE_PACK, name: 'Route', bounds, detail: line.map(point => around(point.lat, point.lon, DETAIL_HALF)), line });
  }
  return packs;
}

function pointsInBounds(bounds: GeographicBounds, launches: readonly PackPoint[], line?: readonly PackPoint[]): PackPoint[] {
  const seen = new Set<string>(), points: PackPoint[] = [];
  const add = ({ lat, lon }: PackPoint, target: PackPoint[] = points): boolean => {
    const key = pointKey({ lat, lon });
    if (seen.has(key)) return false;
    seen.add(key);
    target.push({ lat, lon });
    return true;
  };
  for (const point of launches) if (withinGeographicBounds(point.lat, point.lon, bounds)) add(point);
  const candidates: PackPoint[] = [];
  for (const point of line ?? []) if (withinGeographicBounds(point.lat, point.lon, bounds)) add(point, candidates);
  if (candidates.length <= MAX_ROUTE_POINTS) {
    points.push(...candidates);
  } else {
    const last = candidates.length - 1;
    for (let i = 0; i < MAX_ROUTE_POINTS; i++) {
      points.push(candidates[Math.round(i * last / (MAX_ROUTE_POINTS - 1))]!);
    }
  }
  return points;
}

export interface Packs {
  readonly state: ReadonlySignal<PacksState>;
  /** Incremental bytes a download takes: uncached map assets, uncached forecasts, and overlapping-run headroom. */
  estimate(area: GeographicBounds | (Pick<Pack, 'bounds'> & Partial<Pick<Pack, 'detail' | 'line' | 'points'>>), signal: AbortSignal, saved?: SavedPlaces): Promise<PackEstimate>;
  /** Records and downloads only the area the pilot picked. */
  add(area: Pick<Pack, 'name' | 'bounds'> & Partial<Pick<Pack, 'id'>>, saved?: SavedPlaces): Promise<void>;
  /** Download a standalone launch without reconciling unrelated map and route packs. */
  launch(detail: NonNullable<Pack['launch']>, explicit: boolean): Promise<void>;
  /** The fraction of the running work done, across the packs of a pass; null when nothing runs. */
  progress(): number | null;
  remove(id: string): Promise<void>;
  pointSize(pack: Pack, point: PackPoint): Promise<number | null>;
  addPoint(id: string, point: PackPoint, replace?: string): Promise<void>;
  /**
   * Brings every pack up to date: resumes what stopped, fetches new runs. With `saved`, first makes the packs of
   * saved launches and the saved route follow it. `state.failed` says whether any stopped short.
   */
  sync(saved?: SavedPlaces, explicit?: boolean, only?: string): Promise<void>;
  /** Stop queued and active transfers. A policy change pauses only automatic work. */
  cancel(automaticOnly?: boolean): void;
  /** Updates saved packs from `saved` without starting a download, sweeping removed packs and points locally. */
  retitle(saved: SavedPlaces): Promise<void>;
  dispose(): void;
}

type Environment = Pick<PackDownloadDeps, 'api' | 'origin' | 'fetch' | 'caches' | 'now'> & {
  readonly store?: () => Promise<PackStore>;
  readonly locks?: Pick<LockManager, 'request'>;
  readonly storage?: Partial<Pick<StorageManager, 'estimate' | 'persist' | 'persisted'>>;
  /** Keeps the screen on while a download the pilot started runs; resolves to its release. */
  readonly awake?: () => Promise<() => void>;
  /** Called when the device holds its first pack, and when it holds none again. */
  readonly worker?: (wanted: boolean) => Promise<void>;
  /** Whether the worker stays without packs: the installed app starts offline from it. */
  readonly keepWorker?: () => boolean;
  /** Whether packs are switched off (`/sw-off.json`): the device then stores none. */
  readonly off?: () => Promise<boolean>;
};

/** The device's packs: the list, and the one download that runs at a time. */
export function createPacks(env: Environment): Packs {
  const { packs, open, serial, patch, switchedOff, room, broadcast } = session(env);
  const estimate = createEstimator({ ...env, store: open });
  /** Local asset cache state used for deduping static asset estimates without network calls. */
  async function cachedAssets(): Promise<AssetEstimateOptions> {
    const names = await env.caches.keys().catch(() => [] as string[]);
    if (!names.includes(ASSET_CACHE)) return { origin: env.origin };
    const cache = await env.caches.open(ASSET_CACHE);
    const keys = await cache.keys();
    const cached = new Set(keys.map(({ url }) => assetKey(url)));
    const tileJson = await (await cache.match(VECTOR_TILEJSON_URL))?.json().catch(() => undefined) as { tiles?: string[] } | undefined;
    const indexUrl = airspaceIndexUrl(env.origin);
    const airspaceRaw = indexUrl ? await (await cache.match(assetKey(indexUrl)))?.json().catch(() => undefined) : undefined;
    const airspaceTiles = Array.isArray(airspaceRaw) && airspaceRaw.every(item => typeof item === 'number' && Number.isInteger(item))
      ? new Set<number>(airspaceRaw)
      : undefined;
    return {
      cached,
      vectorTemplate: tileJson?.tiles?.[0],
      origin: env.origin,
      ...(airspaceTiles ? { airspaceTiles } : {})
    };
  }
  async function pointSize(pack: Pack, point: PackPoint): Promise<number | null> {
    const db = await open(), runs = servedRuns(pack, packs.state.peek().packs, (env.now ?? Date.now)());
    if (!runs.length) return null;
    let bytes = 0;
    for (const run of runs) {
      if (await hasPoint(db, run.buildId, point)) continue;
      const frames = await heldFrames(env.caches, env.api, run);
      if (!frames.length) return null;
      bytes += frames.length * POINT_FRAME_BYTES;
    }
    return bytes;
  }

  return {
    ...packs,
    pointSize,
    addPoint(id, point, replace) {
      return serial(async (signal, targets) => {
        const db = await open();
        if (await switchedOff(db) || signal.aborted) return;
        const pack = await db.get('packs', id);
        if (!pack || !withinGeographicBounds(point.lat, point.lon, pack.bounds) || pack.points?.some(item => pointKey(item) === pointKey(point))) return;
        const keep = (item: PackPoint) => pointKey(item) !== replace;
        const added = (pack.added ?? []).filter(keep);
        if (added.length >= MAX_EXTRA_POINTS || (replace && added.length === (pack.added?.length ?? 0))) return;
        const { usage, quota } = await room(), bytes = await pointSize(pack, point).catch(() => null);
        if (bytes === null) { patch({ failed: 'network' }); return; }
        if (quota !== null && usage !== null && bytes >= quota - usage) { patch({ failed: 'full' }); return; }
        const runs = servedRuns(pack, packs.state.peek().packs, (env.now ?? Date.now)());
        if (!runs.length) return;
        const total = runs.length;
        let done = 0;
        patch({ failed: null, active: { id, done, total } });
        try {
          for (const run of runs) {
            if (!await downloadPoints({ ...env, store: db }, run, [point], signal, () => patch({ active: { id, done: ++done, total } }))) throw new Error('Point unavailable');
          }
          const tx = db.transaction('packs', 'readwrite'), current = await tx.store.get(id);
          if (!signal.aborted && current && JSON.stringify(current) === JSON.stringify(pack)) {
            await tx.store.put({ ...current, added: [...added, point], points: [...(current.points ?? []).filter(keep), point] });
          }
          await tx.done;
          broadcast();
          targets.delete(id);
        } catch (error) {
          if (!signal.aborted) patch({ failed: error instanceof PackQuotaError || (error instanceof DOMException && error.name === 'QuotaExceededError') ? 'full' : 'network' });
        } finally { await sweepPackStore(db, env.caches, (env.now ?? Date.now)()); }
      }, true, id);
    },
    async estimate(area, signal, saved) {
      const target = 'bounds' in area ? area : { bounds: area };
      const points = target.points ?? (saved ? pointsInBounds(target.bounds, [...saved.launches, ...saved.recent], target.line) : []);
      const [assetOptions, forecast] = await Promise.all([
        cachedAssets(),
        estimate({
          bounds: target.bounds,
          detail: target.detail ?? [],
          ...(target.line ? { line: target.line } : {}),
          ...(points.length ? { points } : {})
        }, signal)
      ]);
      return { map: estimateAssetBytes(target.bounds, assetOptions), weather: forecast.weather, headroom: forecast.headroom };
    }
  };
}

/** Standalone pages download one named launch and need no map-area estimator. */
export function createLaunchPacks(env: Environment): Pick<Packs, 'state' | 'launch' | 'cancel' | 'remove' | 'dispose'> {
  return session(env).packs;
}

function session(env: Environment) {
  const state = signal<PacksState>({ packs: [], active: null, pass: null, busy: false, failed: null, usage: null, quota: null, persisted: null });
  const jobs = new Map<AbortController, { explicit: boolean; targets: Set<string> }>();
  const paused = new Set(readStored('av.packs.paused')?.split('|').filter(Boolean));
  const persist = () => writeStored('av.packs.paused', [...paused].join('|') || null);
  let measured = 0, persistedState: boolean | null = null;
  const patch = (next: Partial<PacksState>) => { state.value = { ...state.value, ...next }; };
  let store: Promise<PackStore> | undefined, wanted: SavedPlaces | undefined, current: AbortController | null = null, queue: Promise<void> = Promise.resolve();
  const open = () => store ??= env.store ? env.store() : openPackStore(() => { store = undefined; });
  /** Registers or removes the worker; a failure leaves the packs stored and no area checked (pack-panel.tsx). */
  const worker = (wanted: boolean): Promise<void> => env.worker?.(wanted).catch((error: unknown) => { console.error('Service worker registration failed', error); }) ?? Promise.resolve();
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(PACK_CHANNEL) : null;

  async function list(): Promise<void> {
    const packs = (await (await open()).getAll('packs')).sort((a, b) => b.createdAt - a.createdAt);
    flagPacks(packs.length > 0);
    patch({ packs, ...await room() });
  }
  /** Bytes stored, the browser's limit, and persistence status; Safari before 17 has no estimate. */
  async function room(): Promise<Pick<PacksState, 'usage' | 'quota' | 'persisted'>> {
    measured = (env.now ?? Date.now)();
    const [{ usage = null, quota = null }, persisted] = await Promise.all([
      env.storage?.estimate?.().catch(() => ({} as StorageEstimate)) ?? Promise.resolve({} as StorageEstimate),
      env.storage?.persisted ? env.storage.persisted().then(Boolean, () => null) : Promise.resolve(persistedState)
    ]);
    if (persisted !== null) persistedState = persisted;
    return { usage, quota, persisted: persistedState };
  }
  /** Asks the browser for persistent storage and records whether it granted it. */
  async function requestPersistence(): Promise<void> {
    if (!env.storage?.persist) return;
    const granted = await env.storage.persist().then(Boolean, () => null);
    if (granted !== null) { persistedState = granted; patch({ persisted: granted }); }
  }
  if (channel) channel.onmessage = () => { void list(); };

  /** Runs `work` after the work before it, in this tab and in others; `explicit` keeps the screen on meanwhile. */
  const serial = (work: (signal: AbortSignal, targets: Set<string>) => Promise<void>, explicit: boolean, only?: string): Promise<void> => {
    const controller = new AbortController(), { signal } = controller;
    const targets = new Set(only ? [only] : state.peek().packs.map(pack => pack.id));
    if (!only && wanted) for (const pack of savedPacks(wanted)) targets.add(pack.id);
    jobs.set(controller, { explicit, targets });
    patch({ busy: true });
    return queue = queue.catch(() => {}).then(async () => {
      const run = async () => {
        if (signal.aborted) return;
        const release = explicit ? await env.awake?.().catch(() => undefined) : undefined;
        try { if (!signal.aborted) await work(signal, targets); }
        finally { release?.(); }
      };
      try {
        if (!signal.aborted) await (env.locks ? env.locks.request(LOCK, { signal }, run) : run());
      } catch (error) {
        if (!signal.aborted) throw error;
      } finally {
        jobs.delete(controller);
        patch({ active: null, pass: null, busy: jobs.size > 0 });
        await list().catch(() => {});
      }
    });
  };
  function cancel(automaticOnly = false): void {
    for (const [controller, { explicit, targets }] of jobs) {
      if (controller.signal.aborted || (automaticOnly && explicit)) continue;
      if (!automaticOnly) for (const id of targets) paused.add(id);
      controller.abort();
    }
    if (!automaticOnly) persist();
  }

  /** Syncs the pack `id`; false when it stopped short. A pack deleted meanwhile, here or in another tab, is not a failure. */
  async function syncOne(id: string, outer: AbortSignal): Promise<boolean> {
    const deps = { ...env, store: await open() }, controller = current = new AbortController(), signal = AbortSignal.any([outer, controller.signal]);
    patch({ active: { id, done: 0, total: 0 } });
    try {
      let shown = 0;
      await syncPack(deps, id, signal, ({ done, total }) => {
        const at = (env.now ?? Date.now)();
        // Ten redraws a second, and the last step.
        if (signal.aborted || (done < total && at - shown < PROGRESS_MS)) return;
        shown = at;
        patch({ active: { id, done, total } });
        // The storage line follows the download.
        if ((env.now ?? Date.now)() - measured > USAGE_MS) void room().then(patch, () => {});
      });
    }
    catch (error) {
      if (signal.aborted || (error instanceof Error && error.name === 'PackChangedError')) return true;
      patch({ failed: error instanceof PackQuotaError ? 'full' : 'network' });
      return false;
    } finally { current = null; }
    return true;
  }

  /** Whether packs are switched off; the device then forgets the ones it holds. */
  async function switchedOff(db: PackStore): Promise<boolean> {
    if (!(await env.off?.().catch(() => false))) return false;
    await clearPackStore(db);
    await sweepPackStore(db, env.caches, (env.now ?? Date.now)());
    await worker(false);
    await list();
    return true;
  }

  const broadcast = () => { try { channel?.postMessage('changed'); } catch {} };

  /** Makes the stored packs follow `saved`, in one transaction: adds and moves the packs of saved launches and the route, drops those no longer saved, and lists each pack's launches. */
  async function follow(db: PackStore, saved: SavedPlaces, download = false): Promise<{ changed: boolean; removed: boolean }> {
    const launches = [...saved.launches, ...saved.recent], tx = db.transaction('packs', 'readwrite'), stored = await tx.store.getAll();
    const wanted = new Map(savedPacks(saved).map(pack => [pack.id, pack]));
    const next = stored.filter(pack => !followsSaved(pack) || wanted.has(pack.id)).map(pack => {
      const area = wanted.get(pack.id);
      // A pack that moved keeps serving what it holds (`covered`); the next sync fills the new area and drops that box.
      return area && JSON.stringify([pack.bounds, pack.detail, pack.line]) !== JSON.stringify([area.bounds, area.detail, area.line]) ? { ...pack, ...area, moved: true, whole: false, map: false, covered: pack.covered ?? pack.bounds } : area ? { ...pack, name: area.name } : pack;
    });
    for (const area of wanted.values()) if (!stored.some(pack => pack.id === area.id)) next.push({ ...area, points: [], createdAt: (env.now ?? Date.now)(), builds: [], whole: false, map: false });
    let changed = false, removed = false;
    for (const pack of stored) if (!next.some(kept => kept.id === pack.id)) { if (paused.delete(pack.id)) persist(); await tx.store.delete(pack.id); changed = removed = true; }
    const keptPoints = new Set<string>();
    for (const pack of next) {
      const points = pointsInBounds(pack.bounds, [...(pack.added ?? []), ...launches], pack.line);
      for (const point of points) keptPoints.add(pointKey(point));
      const kept = { ...pack, points };
      if (JSON.stringify(kept) !== JSON.stringify(stored.find(old => old.id === pack.id))) { await tx.store.put(kept); changed = true; }
    }
    if (!removed) {
      for (const pack of stored) {
        for (const point of pack.points ?? []) if (!keptPoints.has(pointKey(point))) { removed = true; break; }
        if (removed) break;
      }
    }
    await tx.done;
    if (next.length && download && next.some(pack => !paused.has(pack.id))) { void requestPersistence(); await worker(true); }
    else if (!next.length && !env.keepWorker?.()) await worker(false);
    return { changed, removed };
  }

  async function refresh(db: PackStore, signal: AbortSignal, targets: Set<string>, saved?: SavedPlaces, explicit = false, only?: string): Promise<void> {
    if (signal.aborted) return;
    if (explicit) {
      if (only) paused.delete(only);
      else paused.clear();
      persist();
    }
    if (saved) await follow(db, saved, true);
    if (signal.aborted) return;
    await sweepPackStore(db, env.caches, (env.now ?? Date.now)());
    await list();
    if (signal.aborted) return;
    const ids = state.peek().packs.map(pack => pack.id).filter(id => (!only || only === id) && (explicit || !paused.has(id)));
    targets.clear();
    for (const id of ids) targets.add(id);
    for (const [index, id] of ids.entries()) {
      if (signal.aborted || state.value.failed === 'full') break;
      patch({ pass: { index, count: ids.length } });
      await syncOne(id, signal);
      targets.delete(id);
    }
    await sweepPackStore(db, env.caches, (env.now ?? Date.now)());
  }

  void list().catch(() => {});
  const packs: Omit<Packs, 'estimate' | 'pointSize' | 'addPoint'> = {
    state,
    async add(area, saved) {
      // A pass that waits behind this download follows what is saved now.
      if (saved) wanted = saved;
      const id = area.id ?? crypto.randomUUID();
      return serial(async (signal, targets) => {
        const db = await open();
        if (await switchedOff(db) || signal.aborted) return;
        await createPack(db, { ...area, id }, (env.now ?? Date.now)());
        if (signal.aborted) return;
        patch({ failed: null });
        if (!saved) { void requestPersistence(); await worker(true); }
        await refresh(db, signal, targets, saved && (wanted ?? saved), true, id);
      }, true, id);
    },
    launch(detail, explicit) {
      const { site } = detail, id = launchPack(site);
      const [area] = savedPacks({ launches: [site], route: null, recent: [] });
      if (!area || (!explicit && paused.has(id))) return Promise.resolve();
      return serial(async (signal, targets) => {
        const db = await open();
        if (await switchedOff(db) || signal.aborted) return;
        const pack = await db.get('packs', id) ?? await createPack(db, { ...area, points: [{ lat: site.lat, lon: site.lon }] }, (env.now ?? Date.now)());
        if (signal.aborted) return;
        await db.put('packs', { ...pack, launch: detail });
        patch({ failed: null });
        void requestPersistence();
        await worker(true);
        await refresh(db, signal, targets, undefined, explicit, id);
      }, explicit, id);
    },
    async remove(id) {
      if (paused.delete(id)) persist();
      // Only the pack's own download stops; a pack another tab is downloading stops when its next write finds it gone.
      if (state.value.active?.id === id) current?.abort();
      const db = await open(), deps = { ...env, store: db };
      // The sweep drops every run no pack lists, so it must not run beside a download that is recording one: with a
      // download running, here or in another tab, the pack goes from the list now and what it held once that download ends.
      if (!env.locks) await deletePack(deps, id);
      else if (!await env.locks.request(LOCK, { ifAvailable: true }, async lock => { if (lock) await deletePack(deps, id); return Boolean(lock); })) {
        await deletePack(deps, id, false);
        void env.locks.request(LOCK, () => deletePack(deps)).then(list).catch(() => {});
      }
      if (!(await db.count('packs')) && !env.keepWorker?.()) await worker(false);
      await list();
    },
    progress() {
      const { active, pass } = state.value, part = active?.total ? active.done / active.total : 0;
      return !active ? null : pass ? (pass.index + part) / Math.max(1, pass.count) : part;
    },
    retitle(next) {
      wanted = next;
      // After the download in progress, so its writes are not replaced mid-pass. Idle, this is the next turn of the queue.
      return queue = queue.catch(() => {}).then(async () => {
        const db = await open(), deps = { ...env, store: db }, target = wanted ?? next;
        const apply = async (sweep: boolean) => {
          const { changed, removed } = await follow(db, target);
          if (removed && sweep) await deletePack(deps);
          else if (changed) broadcast();
          return removed;
        };
        if (!env.locks) await apply(true);
        else if (!await env.locks.request(LOCK, { ifAvailable: true }, async lock => { if (lock) await apply(true); return Boolean(lock); })) {
          if (await apply(false)) void env.locks.request(LOCK, () => deletePack(deps)).then(list).catch(() => {});
        }
        await list();
      });
    },
    cancel,
    sync(saved, explicit = false, only) {
      if (saved) { cancel(true); wanted = saved; }
      return serial(async (signal, targets) => {
        const db = await open();
        if (await switchedOff(db) || signal.aborted) return;
        patch({ failed: null });
        await refresh(db, signal, targets, saved && (wanted ?? saved), explicit, only);
      }, explicit, only);
    },
    dispose() {
      for (const controller of jobs.keys()) controller.abort();
      channel?.close();
      void queue.finally(() => store?.then(db => db.close())).catch(() => {});
    }
  };
  return { packs, open, serial, patch, switchedOff, room, broadcast };
}
