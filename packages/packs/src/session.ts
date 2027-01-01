import { lonNear, withinGeographicBounds, type GeographicBounds } from '@av/contracts/geometry';
import { airspaceIndexUrl, estimateAssetBytes, type AssetEstimateOptions } from './assets';
import { launchPack, ROUTE_PACK, routePackBounds } from './ids';
import { downloadPoints } from './points';
import { finishPointRepair, heldFrames, MAX_EXTRA_POINTS, servedRuns, withPointCoverage, type ListedPack } from './inventory';
import { createPack, deletePack, syncLaunchPack, syncPack, type PackDownloadDeps } from './download';
import { createEstimator } from './estimate';
import { pointFrameBytes } from './sizing';
import { ASSET_CACHE, assetKey, hasPoint, clearPackStore, openPackStore, PackQuotaError, storageFull, packBasemap, packHeld, packWhole, pointKey, readPacks, servedBuilds, sweepPackStore, withdrawn, type Pack, type PackBuild, type PackPoint, type PackStore, type RouteDays } from './store';
import { PACK_CHANNEL } from './reply';
import { VECTOR_TILEJSON_URL } from './sources';
import { PACKS_KEY } from '@av/versions';

/** How often the stored bytes are measured while a download runs, and how often its progress is redrawn. */
const USAGE_MS = 2_000, PROGRESS_MS = 100;
/** One tab downloads at a time. */
const LOCK = 'av-packs';

export interface PacksState {
  readonly packs: readonly ListedPack[];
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
  readonly points: readonly PackPoint[];
  readonly builds: readonly Pick<PackBuild, 'model' | 'throughMs' | 'routeDays'>[];
  /** Capped route-pack day horizon across planned runs; omitted when every run holds its full horizon. */
  readonly routeDays?: RouteDays;
}

/** Places and route used to reconcile the device’s packs. */
export interface SavedPlaces {
  readonly launches: ReadonlyArray<PackPoint & { readonly name: string }>;
  /** Launches opened lately: their forecasts join the packs they lie in. */
  readonly recent: readonly PackPoint[];
  /** The route the planner holds, when the pilot switched Offline on for it. */
  readonly route: readonly PackPoint[] | null;
}

/** Half the side of a saved launch's pack, and of the area inside it that holds full wind detail, in degrees of latitude. */
const LAUNCH_HALF = 0.25, DETAIL_HALF = 0.06;
/** Saved launches that get a pack, the last saved first: eight launch packs stay near the basemap host's limit for one download (assets.ts). */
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

/** Whether a saved launch can have an area: the map ends before the poles. */
export const inRange = (site: PackPoint): boolean => Math.abs(site.lat) < 84;
const launchArea = (launch: SavedPlaces['launches'][number]): SavedPack =>
  ({ id: launchPack(launch), name: launch.name, bounds: around(launch.lat, launch.lon, LAUNCH_HALF), detail: [around(launch.lat, launch.lon, DETAIL_HALF)] });

/** Up to `MAX_LAUNCH_PACKS` recent saves and a route when `routePackBounds` can cover it. */
function savedPacks(launches: SavedPlaces['launches'], route: SavedPlaces['route']): SavedPack[] {
  const packs = launches.slice(0, MAX_LAUNCH_PACKS).map(launchArea);
  const bounds = route ? routePackBounds(route) : null;
  if (bounds && route) {
    const line = route.map(({ lat, lon }) => ({ lat, lon }));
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
  return points.concat(routePoints(candidates));
}

/** Keep the stride except where it would skip the end of a leg at the edge of the route. */
function routePoints(line: PackPoint[]): PackPoint[] {
  if (line.length <= MAX_ROUTE_POINTS) return line;
  const last = line.length - 1, pinned = new Set([0, last]);
  for (const values of [line.map(p => p.lat), line.map(p => lonNear(p.lon, line[0]!.lon))]) {
    pinned.add(values.indexOf(Math.min(...values)));
    pinned.add(values.indexOf(Math.max(...values)));
  }
  const chosen = new Set(Array.from({ length: MAX_ROUTE_POINTS }, (_, i) => Math.round(i * last / (MAX_ROUTE_POINTS - 1))));
  for (const pin of pinned) {
    if (chosen.has(pin)) continue;
    let nearest = Infinity;
    for (const i of chosen) if (!pinned.has(i) && Math.abs(i - pin) < Math.abs(nearest - pin)) nearest = i;
    chosen.delete(nearest);
    chosen.add(pin);
  }
  return line.filter((_, i) => chosen.has(i));
}

export interface Packs {
  state(): PacksState;
  /** Calls `listener` with every new state. */
  subscribe(listener: (state: PacksState) => void): void;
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

type Environment = Pick<PackDownloadDeps, 'api' | 'origin' | 'airspaceTag' | 'fetch' | 'caches' | 'now'> & {
  readonly store?: () => Promise<PackStore>;
  readonly locks?: Pick<LockManager, 'request'>;
  /** Small values kept across reloads: which areas the pilot paused, and `PACKS_KEY` while the device holds a pack. */
  readonly settings: { read(key: string): string | null; write(key: string, value: string | null): void };
  readonly storage?: Partial<Pick<StorageManager, 'estimate' | 'persist' | 'persisted'>>;
  /** Keeps the screen on while a download the pilot started runs; resolves to its release. */
  readonly awake?: () => Promise<() => void>;
  /** Called when the device holds its first pack, and when packs are switched off. */
  readonly worker?: (wanted: boolean) => Promise<void>;
  /** Whether packs are switched off (`/sw-off.json`): the device then stores none. */
  readonly off?: () => Promise<boolean>;
};

const PAUSED_KEY = 'av.packs.paused';

/** The device's packs: the list, and the one download that runs at a time. */
function areaSession(env: Environment) {
  const base = baseSession(env, room);
  const { state, subscribe, open, paused, unpause, patch, list, requestPersistence, worker, serial, syncOne, switchedOff, broadcast, activeAbort, enqueue } = base;
  let measured = 0, wanted: SavedPlan | undefined;
  /** Bytes stored, the browser's limit, and persistence status; Safari before 17 has no estimate. */
  async function room(): Promise<StorageUsage> {
    const [{ usage = null, quota = null }, persisted] = await Promise.all([
      env.storage?.estimate?.().catch(() => ({} as StorageEstimate)) ?? Promise.resolve({} as StorageEstimate),
      env.storage?.persisted ? env.storage.persisted().then(Boolean, () => null) : null
    ]);
    measured = (env.now ?? Date.now)();
    return { usage, quota, persisted: persisted ?? state().persisted };
  }

  async function follow(db: PackStore, saved: SavedPlan, download = false) {
    const { next, changed, removed } = await saved.reconcile(db, (env.now ?? Date.now)(), unpause);
    if (download && next.some(pack => !paused(pack.id))) { void requestPersistence(); await worker(true); }
    return { changed, removed };
  }

  async function refresh(db: PackStore, signal: AbortSignal, targets: Set<string>, saved?: SavedPlan, explicit = false, only?: string): Promise<void> {
    if (signal.aborted) return;
    if (explicit) {
      if (only) unpause(only);
      else {
        const ids = await db.getAllKeys('packs');
        if (signal.aborted) return;
        for (const id of new Set([...ids, ...targets])) unpause(id);
      }
    }
    if (saved) await follow(db, saved, true);
    if (signal.aborted) return;
    await sweepPackStore(db, env.caches, (env.now ?? Date.now)());
    await list();
    if (signal.aborted) return;
    const ids = state().packs.map(pack => pack.id).filter(id => (only ? only === id : !saved?.reserve.has(id)) && !paused(id));
    targets.clear();
    for (const id of ids) targets.add(id);
    for (const [index, id] of ids.entries()) {
      if (signal.aborted || state().failed === 'full') break;
      if ((wanted !== saved && wanted?.dropped(id)) || paused(id)) continue;
      patch({ pass: { index, count: ids.length } });
      await syncOne(db, id, signal, syncPack, at => {
        if (at - measured > USAGE_MS) { measured = at; void room().then(patch, () => {}); }
      });
      targets.delete(id);
    }
    if (saved?.reserve.size && saved === wanted) return saved.finish(db, env, unpause);
    await sweepPackStore(db, env.caches, (env.now ?? Date.now)());
  }

  // Stop the removed pack now. Serialize the sweep behind any surviving downloads.
  function schedule(saved: SavedPlan, apply: (target: SavedPlan) => Promise<void>) {
    wanted = saved;
    const active = state().active;
    if (active && saved.dropped(active.id)) activeAbort();
    return enqueue(() => apply(wanted ?? saved));
  }

  function transfer(explicit: boolean, only?: string, saved?: SavedPlan, area?: Parameters<typeof createPack>[1]) {
    // A queued download follows the latest saved places.
    if (saved) wanted = saved;
    return serial(async (signal, targets) => {
      const db = await open();
      if (await switchedOff(db) || signal.aborted) return;
      if (area) await createPack(db, area, (env.now ?? Date.now)());
      if (signal.aborted) return;
      patch({ failed: null });
      if (area && !saved) { void requestPersistence(); await worker(true); }
      await refresh(db, signal, targets, saved && wanted, explicit, only);
    }, explicit, only, () => wanted ? wanted.areas.keys() : []);
  }

  const estimate = createEstimator({ ...env, store: open });
  /** Local asset cache state used for deduping static asset estimates without network calls. */
  async function cachedAssets(): Promise<AssetEstimateOptions> {
    const names = await env.caches.keys().catch(() => [] as string[]);
    if (!names.includes(ASSET_CACHE)) return {};
    const cache = await env.caches.open(ASSET_CACHE);
    const keys = await cache.keys();
    const cached = new Set(keys.map(({ url }) => assetKey(url)));
    const tileJson = await (await cache.match(VECTOR_TILEJSON_URL))?.json().catch(() => undefined) as { tiles?: string[] } | undefined;
    const indexUrl = airspaceIndexUrl(env);
    const airspaceRaw = indexUrl ? await (await cache.match(assetKey(indexUrl)))?.json().catch(() => undefined) : undefined;
    const airspaceTiles = Array.isArray(airspaceRaw) && airspaceRaw.every(item => typeof item === 'number' && Number.isInteger(item))
      ? new Set<number>(airspaceRaw)
      : undefined;
    return {
      cached,
      vectorTemplate: tileJson?.tiles?.[0],
      ...(airspaceTiles ? { airspaceTiles } : {})
    };
  }
  const areas: AreaPacks = {
    state,
    subscribe,
    cancel: base.cancel,
    remove: base.remove,
    dispose: base.dispose,
    launch(detail, explicit) {
      const { site } = detail, id = launchPack(site);
      if (!inRange(site) || (!explicit && paused(id))) return Promise.resolve();
      return transfer(explicit, id, undefined, { ...launchArea(site), launch: detail, points: [{ lat: site.lat, lon: site.lon }] });
    },
    add(area, saved) {
      const id = area.id ?? crypto.randomUUID();
      return transfer(true, id, saved && savedPlan(saved, env.airspaceTag), { ...area, id });
    },
    sync(saved, explicit = false, only) {
      if (saved) base.cancel(true);
      return transfer(explicit, only, saved && savedPlan(saved, env.airspaceTag));
    },
    retitle(next) {
      return schedule(savedPlan(next, env.airspaceTag), async target => {
        const db = await open(), deps = { ...env, store: db };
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
    progress() {
      const { active, pass } = state(), part = active?.total ? active.done / active.total : 0;
      return !active ? null : pass ? (pass.index + part) / Math.max(1, pass.count) : part;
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
      return {
        map: estimateAssetBytes(target.bounds, env, assetOptions),
        weather: forecast.weather,
        headroom: forecast.headroom,
        points,
        builds: forecast.builds,
        ...(forecast.routeDays ? { routeDays: forecast.routeDays } : {})
      };
    }
  };
  return { areas, base, broadcast, room };
}

/** Area and saved-place downloads. Only the point editor needs to size and repair individual windgrams. */
export type AreaPacks = Omit<Packs, 'pointSize' | 'addPoint'>;
export function createAreaPacks(env: Environment): AreaPacks {
  return areaSession(env).areas;
}

export function createPacks(env: Environment): Packs {
  const { areas, base, broadcast, room } = areaSession(env);
  const { state, open, serial, patch, switchedOff } = base;
  async function pointSize(pack: Pack, point: PackPoint): Promise<number | null> {
    const db = await open(), runs = servedRuns(pack, state().packs, (env.now ?? Date.now)());
    if (!runs.length) return null;
    let bytes = 0;
    for (const run of runs) {
      if (await hasPoint(db, run.buildId, point)) continue;
      const frames = await heldFrames(env.caches, env.api, run);
      if (!frames.length) return null;
      bytes += frames.length * pointFrameBytes();
    }
    return bytes;
  }

  return {
    ...areas,
    pointSize,
    addPoint(id, point, replace) {
      return serial(async (signal, targets) => {
        const db = await open();
        if (await switchedOff(db) || signal.aborted) return;
        const pack = await db.get('packs', id);
        if (!pack || !withinGeographicBounds(point.lat, point.lon, pack.bounds)) return;
        const planned = pack.points?.some(item => pointKey(item) === pointKey(point));
        const keep = (item: PackPoint) => pointKey(item) !== replace;
        const added = (pack.added ?? []).filter(keep);
        if (!planned && (added.length >= MAX_EXTRA_POINTS || (replace && added.length === (pack.added?.length ?? 0)))) return;
        const { usage, quota } = await room(), bytes = await pointSize(pack, point).catch(() => null);
        if (planned && bytes === 0 && !pack.pointTopUp && !pack.builds.some(run => run.missing?.points?.length)) return;
        if (bytes === null) { patch({ failed: 'network' }); return; }
        if (bytes > 0 && quota !== null && usage !== null && bytes >= quota - usage) { patch({ failed: 'full' }); return; }
        const runs = servedRuns(pack, state().packs, (env.now ?? Date.now)());
        if (!runs.length) return;
        const total = runs.length;
        let done = 0;
        patch({ failed: null, active: { id, done, total } });
        try {
          for (const run of runs) {
            if (!await downloadPoints({ ...env, store: db }, run, [point], signal, () => patch({ active: { id, done: ++done, total } }))) throw new Error('Point unavailable');
          }
          // Repairing a planned point neither consumes a manual slot nor rewrites a plan another tab changed.
          if (planned) await finishPointRepair(db, pack, env.airspaceTag, (env.now ?? Date.now)(), signal);
          else {
            const tx = db.transaction('packs', 'readwrite'), current = await tx.store.get(id);
            if (!signal.aborted && current && JSON.stringify(current) === JSON.stringify(pack)) {
              await tx.store.put({ ...current, added: [...added, point], points: [...(current.points ?? []).filter(keep), point] });
            }
            await tx.done;
          }
          broadcast();
          targets.delete(id);
        } catch (error) {
          if (!signal.aborted) patch({ failed: error instanceof PackQuotaError || storageFull(error) ? 'full' : 'network' });
        } finally { await sweepPackStore(db, env.caches, (env.now ?? Date.now)()); }
      }, true, id);
    }
  };
}

/** Standalone pages download one named launch and need no map-area estimator or saved-place reconciliation. */
export function createLaunchPacks(env: Environment): Pick<Packs, 'state' | 'subscribe' | 'launch' | 'cancel' | 'remove' | 'dispose'> {
  const { state, subscribe, open, paused, unpause, patch, list, requestPersistence, worker, serial, syncOne, switchedOff, cancel, remove, dispose } = baseSession(env);
  return {
    state,
    subscribe,
    launch(detail, explicit) {
      const { site } = detail, id = launchPack(site);
      if (!inRange(site)) return Promise.resolve();
      return serial(async (signal, targets) => {
        const db = await open();
        if (await switchedOff(db) || signal.aborted) return;
        if (explicit) unpause(id);
        else if (paused(id)) return;
        await createPack(db, { ...launchArea(site), launch: detail, points: [{ lat: site.lat, lon: site.lon }] }, (env.now ?? Date.now)());
        if (signal.aborted) return;
        patch({ failed: null });
        void requestPersistence();
        await worker(true);
        if (signal.aborted) return;
        await sweepPackStore(db, env.caches, (env.now ?? Date.now)());
        await list();
        if (signal.aborted) return;
        if (state().packs.some(pack => pack.id === id) && !paused(id)) {
          await syncOne(db, id, signal, syncLaunchPack);
          targets.delete(id);
        }
        await sweepPackStore(db, env.caches, (env.now ?? Date.now)());
      }, explicit, id);
    },
    cancel,
    remove,
    dispose
  };
}

/** Makes the stored packs follow `saved`, in one transaction: adds and moves the packs of saved launches and the route, drops those no longer saved, and lists each pack's launches. */
function savedPlan(saved: SavedPlaces, airspaceTag: string) {
  const ranked = saved.launches.filter(inRange);
  const wanted = new Map(savedPacks(ranked, saved.route).map(pack => [pack.id, pack]));
  const older = ranked.slice(MAX_LAUNCH_PACKS).map(launchPack);
  const reserve = new Map<string, number>(), launches = [...saved.launches, ...saved.recent];
  const planned = (pack: Pack) => ({ ...pack, points: pointsInBounds(pack.bounds, [...(pack.added ?? []), ...launches], pack.line) });
  // Count the runs the device would serve after eviction. A stopped refresh can leave different cycles on each pack.
  async function openPlan(db: PackStore, now: number) {
    const tx = db.transaction(['packs', 'points', 'meta'], 'readwrite'), store = tx.objectStore('packs');
    const stored = await store.getAll();
    if (!older.length) return { tx, store, stored, keep: [] };
    const active = stored.filter(pack => !followsSaved(pack) || wanted.has(pack.id));
    const replacements = active.filter(pack => wanted.has(pack.id) && pack.id !== ROUTE_PACK).map(planned);
    const [checked, blocked] = await Promise.all([
      withPointCoverage(tx.objectStore('points'), replacements, now),
      tx.objectStore('meta').get('withdrawn').then(withdrawn)
    ]);
    const served = servedBuilds(active, now, blocked);
    const ready = checked.filter(pack => packWhole(pack, airspaceTag, now, served));
    // A missing terrain tile does not cost the displaced launch its live point forecast.
    const held = new Map(stored.filter(pack => packHeld(
      pack.map === false && packBasemap(pack) ? { ...pack, whole: true } : pack, now
    )).map(pack => [pack.id, pack]));
    const keep = older.flatMap(id => held.get(id) ?? []).slice(0, MAX_LAUNCH_PACKS - ready.length);
    return { tx, store, stored, keep };
  }

  async function finish(db: PackStore, env: Environment, unpause: (id: string) => void) {
    const { tx, store, stored, keep } = await openPlan(db, (env.now ?? Date.now)());
    // Another tab can unstar and recreate the same launch during this transfer.
    for (const pack of stored) if (reserve.get(pack.id) === pack.createdAt && !keep.includes(pack)) {
      await store.delete(pack.id);
      unpause(pack.id);
    }
    await tx.done;
    await deletePack({ ...env, store: db });
  }

  async function reconcile(db: PackStore, now: number, unpause: (id: string) => void) {
    const { tx, store, stored, keep } = await openPlan(db, now);
    reserve.clear();
    for (const pack of keep) reserve.set(pack.id, pack.createdAt);
    const next = stored.filter(pack => !followsSaved(pack) || wanted.has(pack.id) || reserve.has(pack.id)).map(pack => {
      const area = wanted.get(pack.id);
      // A pack that moved keeps serving what it holds (`covered`); the next sync fills the new area and drops that box.
      return area && JSON.stringify([pack.bounds, pack.detail, pack.line]) !== JSON.stringify([area.bounds, area.detail, area.line]) ? { ...pack, ...area, moved: true, whole: false, map: false, covered: pack.covered ?? pack.bounds } : area ? { ...pack, name: area.name } : pack;
    });
    for (const area of wanted.values()) if (!stored.some(pack => pack.id === area.id)) next.push({ ...area, points: [], createdAt: now, builds: [], whole: false, map: false });
    let changed = false, removed = false;
    for (const pack of stored) if (!next.some(kept => kept.id === pack.id)) { unpause(pack.id); await store.delete(pack.id); changed = removed = true; }
    const keptPoints = new Set<string>();
    for (const pack of next) {
      const kept = planned(pack);
      for (const point of kept.points) keptPoints.add(pointKey(point));
      if (JSON.stringify(kept) !== JSON.stringify(stored.find(old => old.id === pack.id))) { await store.put(kept); changed = true; }
    }
    if (!removed) {
      for (const pack of stored) {
        for (const point of pack.points ?? []) if (!keptPoints.has(pointKey(point))) { removed = true; break; }
        if (removed) break;
      }
    }
    await tx.done;
    return { changed, removed, next };
  }
  const dropped = (id: string) => followsSaved({ id }) && !wanted.has(id);
  return { areas: wanted, dropped, reconcile, reserve, finish };
}

type SavedPlan = ReturnType<typeof savedPlan>;
type StorageUsage = Pick<PacksState, 'usage' | 'quota' | 'persisted'>;

function baseSession(env: Environment, room?: () => Promise<StorageUsage>) {
  let current: PacksState = { packs: [], active: null, pass: null, busy: false, failed: null, usage: null, quota: null, persisted: null };
  const listeners: ((state: PacksState) => void)[] = [], state = () => current;
  const subscribe = (listener: (state: PacksState) => void) => { listeners.push(listener); };
  const jobs = new Map<AbortController, { explicit: boolean; targets: Set<string> }>();
  // Each pack has its own flag so concurrent stops in two tabs cannot overwrite one another.
  // A zero overrides the old shared list. Retain a local stop if storage is unavailable.
  const { read, write } = env.settings;
  const local = new Set<string>();
  const key = (id: string) => PAUSED_KEY + ':' + id;
  const listed = (id: string) => read(PAUSED_KEY)?.split('|').includes(id);
  const paused = (id: string) => local.has(id) || (read(key(id)) ?? (listed(id) ? '1' : null)) === '1';
  const unpause = (id: string) => {
    local.delete(id);
    write(key(id), listed(id) ? '0' : null);
  };
  const patch = (next: Partial<PacksState>) => { current = { ...current, ...next }; for (const listener of listeners) listener(current); };
  let store: Promise<PackStore> | undefined, running: AbortController | null = null, queue: Promise<void> = Promise.resolve();
  const open = () => store ??= env.store ? env.store() : openPackStore(() => { store = undefined; });
  /** Registers or removes the worker; a failure leaves the packs stored and no area checked. */
  const worker = (wanted: boolean): Promise<void> => env.worker?.(wanted).catch((error: unknown) => { console.error('Service worker registration failed', error); }) ?? Promise.resolve();
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel(PACK_CHANNEL) : null;
  const broadcast = () => { try { channel?.postMessage('changed'); } catch {} };

  async function list(): Promise<void> {
    const db = await open();
    const stored = await readPacks(db);
    const packs = await withPointCoverage(db.transaction('points').store, stored, (env.now ?? Date.now)());
    env.settings.write(PACKS_KEY, packs.length ? '1' : null);
    patch({ packs: packs.toSorted((a, b) => b.createdAt - a.createdAt) });
    if (room) patch(await room());
  }
  /** Asks the browser for persistent storage and records whether it granted it. */
  async function requestPersistence(): Promise<void> {
    if (!env.storage?.persist) return;
    const granted = await env.storage.persist().then(Boolean, () => null);
    if (granted !== null) patch({ persisted: granted });
  }
  // The session can close its database during a background read from another tab's broadcast.
  if (channel) channel.onmessage = () => {
    if (current.active && paused(current.active.id)) running?.abort();
    void list().catch(() => {});
  };

  /** Runs `work` after the work before it, in this tab and in others; `explicit` keeps the screen on meanwhile. */
  const serial = (work: (signal: AbortSignal, targets: Set<string>) => Promise<void>, explicit: boolean, only?: string, extraTargets?: () => Iterable<string>): Promise<void> => {
    const controller = new AbortController(), { signal } = controller;
    const targets = new Set(only ? [only] : state().packs.map(pack => pack.id));
    if (!only && extraTargets) for (const id of extraTargets()) targets.add(id);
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
      if (!automaticOnly) for (const id of targets) {
        write(key(id), '1');
        if (!paused(id)) local.add(id);
      }
      controller.abort();
    }
    if (!automaticOnly && jobs.size) broadcast();
  }

  /** A pack deleted here or in another tab ends its own transfer quietly. */
  async function syncOne(store: PackStore, id: string, outer: AbortSignal, runSync: typeof syncPack, onTick?: (at: number) => void): Promise<void> {
    const deps = { ...env, store }, controller = running = new AbortController(), signal = AbortSignal.any([outer, controller.signal]);
    patch({ active: { id, done: 0, total: 0 } });
    try {
      let shown = 0;
      await runSync(deps, id, signal, ({ done, total }) => {
        const at = (env.now ?? Date.now)();
        // Ten redraws a second, and the last step.
        if (signal.aborted || (done < total && at - shown < PROGRESS_MS)) return;
        shown = at;
        patch({ active: { id, done, total } });
        onTick?.(at);
      });
    }
    catch (error) {
      if (signal.aborted || (error instanceof Error && error.name === 'PackChangedError')) return;
      patch({ failed: error instanceof PackQuotaError ? 'full' : 'network' });
    } finally { running = null; }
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

  const activeAbort = () => { running?.abort(); };
  const enqueue = (work: () => Promise<void>) => queue = queue.catch(() => {}).then(work);

  async function remove(id: string): Promise<void> {
    unpause(id);
    // Only the pack's own download stops; a pack another tab is downloading stops when its next write finds it gone.
    if (state().active?.id === id) running?.abort();
    const db = await open(), deps = { ...env, store: db };
    // The sweep drops every run no pack lists, so it must not run beside a download that is recording one: with a
    // download running, here or in another tab, the pack goes from the list now and what it held once that download ends.
    if (!env.locks) await deletePack(deps, id);
    else if (!await env.locks.request(LOCK, { ifAvailable: true }, async lock => { if (lock) await deletePack(deps, id); return Boolean(lock); })) {
      await deletePack(deps, id, false);
      void env.locks.request(LOCK, () => deletePack(deps)).then(list).catch(() => {});
    }
    await list();
  }

  function dispose(): void {
    for (const controller of jobs.keys()) controller.abort();
    channel?.close();
    void queue.finally(() => store?.then(db => db.close())).catch(() => {});
  }

  void list().catch(() => {});
  return { state, subscribe, open, paused, unpause, patch, list, requestPersistence, worker, serial, syncOne, switchedOff, broadcast, activeAbort, enqueue, cancel, remove, dispose };
}
