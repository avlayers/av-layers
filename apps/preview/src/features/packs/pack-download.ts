import { boundsOverlap, prepareGridGeometry, type GeographicBounds, type Grid } from '@av/contracts/geometry';
import { projectClientManifest } from '@av/contracts/manifest-client';
import { renderedFrames } from '@av/contracts/publication';
import { ROUTE_PACK_SIDE, routePackDays, routePackSurface } from '@av/contracts/route-pack';
import { parseFrameLayout, type FrameLayout } from '@av/contracts/wind-data';
import { packSpans, packTiles, type PackSpan } from '@av/client/pack-plan';
import { downloadPoints } from './pack-points';
import { VECTOR_TILEJSON_URL } from '../map/basemap';
import { packAssetUrls, vectorMaxZoom } from './pack-assets';
import { ASSET_CACHE, buildCache, PACK_CHANNEL, PackQuotaError, REVALIDATE_HEADER, storedTiles, sweepPackStore, writeTiles, type Pack, type PackBuild, type PackStore } from './pack-store';

/** Models a pack holds: the finest few that reach the area, and a global one behind them. */
const PACK_MODELS = 3;
/** Parallel requests to the API, beside the map's own, and to the basemap host (OpenFreeMap asks for four at most). */
const API_LANES = 4, ASSET_LANES = 4;
/** Frames this long past still draw: the timeline opens on the current hour. */
const PAST_FRAME_MS = 3_600_000;
/** Stored bytes per raw chunk byte (docs/preview-performance.md). */
const STORED_RATIO = 0.3;

interface CatalogEntry { readonly model: string; readonly available: boolean; readonly nominalDxMeters?: number; readonly bounds?: GeographicBounds; readonly latestBuildId?: string }

interface PackProgress { readonly done: number; readonly total: number }

export interface PackDownloadDeps {
  readonly api: string;
  /** The app's own origin, which serves launches. */
  readonly origin: string;
  readonly store: PackStore;
  readonly caches: CacheStorage;
  readonly fetch: typeof fetch;
  readonly now?: () => number;
  /** Bytes the device has left; a run that needs far more is not started. */
  readonly room?: () => Promise<number | null>;
}

const isGlobal = (bounds: GeographicBounds | undefined): boolean => !bounds || bounds[2] - bounds[0] >= 359;

/** The models a pack of `bounds` holds, finest first: the `PACK_MODELS` finest that reach it, and the finest global model when none of those is global. */
function packModels(catalog: readonly CatalogEntry[], bounds: GeographicBounds): CatalogEntry[] {
  const reach = catalog.filter(entry => entry.available && entry.latestBuildId && (isGlobal(entry.bounds) || boundsOverlap(entry.bounds, bounds)))
    .sort((a, b) => (a.nominalDxMeters ?? Infinity) - (b.nominalDxMeters ?? Infinity));
  const picked = reach.slice(0, PACK_MODELS), fallback = reach.find(entry => isGlobal(entry.bounds));
  return fallback && !picked.includes(fallback) ? [...picked, fallback] : picked;
}

/** Runs `work` over `items` in `lanes` lanes. The first failure stops the other lanes, and is thrown once they have all stopped. */
async function pool<T>(items: readonly T[], lanes: number, signal: AbortSignal, work: (item: T, signal: AbortSignal) => Promise<void>): Promise<void> {
  const stop = new AbortController(), abort = () => stop.abort(signal.reason);
  signal.addEventListener('abort', abort, { once: true });
  if (signal.aborted) abort();
  let next = 0, failure: { error: unknown } | undefined;
  try {
    await Promise.all(Array.from({ length: Math.min(lanes, items.length) }, async () => {
      while (next < items.length && !stop.signal.aborted) {
        try { await work(items[next++]!, stop.signal); }
        catch (error) { failure ??= { error }; stop.abort(); }
      }
    }));
  } finally { signal.removeEventListener('abort', abort); }
  signal.throwIfAborted();
  if (failure) throw failure.error;
}

const quota = (error: unknown): never => { throw error instanceof DOMException && error.name === 'QuotaExceededError' ? new PackQuotaError('Storage is full') : error; };

/** One model's current run as the API describes it: what a plan for any area starts from. */
interface Run {
  readonly entry: CatalogEntry;
  readonly root: string;
  readonly latestUrl: string;
  readonly latest: Response;
  readonly manifest: ReturnType<typeof projectClientManifest>['manifest'];
  /** Null when the run publishes no map data. */
  readonly layout: FrameLayout | null;
}

interface BuildPlan {
  readonly build: PackBuild;
  readonly root: string;
  readonly latestUrl: string;
  /** Responses the worker replays whole: the layout and each frame's descriptor. */
  readonly documents: readonly string[];
  /** Responses a run may lack: the route planner's packs for the grid blocks the area touches. */
  readonly extras: readonly string[];
  readonly frames: readonly string[];
  readonly spans: readonly PackSpan[];
  readonly latest: Response;
  /** Raw chunk bytes of the whole run. */
  readonly rawBytes: number;
}

type ApiDeps = Pick<PackDownloadDeps, 'api' | 'fetch' | 'now'>;
/**
 * `no-store` reads past the worker (sw/held.ts): a refresh sees the run the API has now, and a chunk the
 * network failed to deliver is a failure, never the worker's 404 for a chunk the device lacks.
 */
const FRESH: RequestInit = { cache: 'no-store' };

async function loadRun(deps: ApiDeps, entry: CatalogEntry, signal: AbortSignal): Promise<Run> {
  const latestUrl = `${deps.api}/v1/models/${encodeURIComponent(entry.model)}/latest?expand=manifest`;
  const latest = await deps.fetch(latestUrl, { ...FRESH, signal });
  if (!latest.ok) throw new Error(`latest ${latest.status}`);
  const { manifest } = projectClientManifest(((await latest.clone().json()) as { manifest: unknown }).manifest);
  const root = `${deps.api}/v1/models/${encodeURIComponent(entry.model)}/runs/${encodeURIComponent(manifest.buildId)}`;
  if (!manifest.mapData) return { entry, root, latestUrl, latest, manifest, layout: null };
  const response = await deps.fetch(`${root}/data-layout`, { ...FRESH, signal });
  // A run without a shared layout holds no map data to pack; any other failure is the network's.
  if (response.status !== 404 && !response.ok) throw new Error(`layout ${response.status}`);
  return { entry, root, latestUrl, latest, manifest, layout: response.ok ? parseFrameLayout(new Uint8Array(await response.arrayBuffer())) : null };
}

/** The most route packs one run stores (a pack is at most 1 MiB, and tens of kilobytes over land): days past the limit are left to the network. */
const MAX_ROUTE_PACKS = 240;
/** Steps a box side and a degree of route are sampled at to find the grid blocks under them. */
const BOX_STEPS = 8, LINE_STEPS_PER_DEGREE = 50;

/**
 * The route-pack URLs the planner reads inside the pack, for each local day of the run that has not ended:
 * the grid blocks along the pack's route, or every block its area touches.
 */
function routePackUrls(root: string, manifest: Run['manifest'], pack: Pick<Pack, 'bounds' | 'line'>, now: number): string[] {
  const grid: Grid | undefined = routePackSurface(manifest.surfaces)?.grid;
  if (!grid) return [];
  try {
    const geometry = prepareGridGeometry(grid), [west, south, east, north] = pack.bounds, columns = Math.ceil(grid.width / ROUTE_PACK_SIDE), rows = Math.ceil(grid.height / ROUTE_PACK_SIDE);
    const blocks = new Set<string>();
    /** The blocks of the four cells around a point: the planner interpolates between them. */
    const cell = (lat: number, lon: number): [number, number] | null => {
      const at = geometry.geographicToGrid(lat, lon), x = grid.wrapLongitude ? ((at.x % grid.width) + grid.width) % grid.width : at.x;
      return Number.isFinite(x) && Number.isFinite(at.y) ? [x, at.y] : null;
    };
    const add = (x0: number, x1: number, y0: number, y1: number) => {
      const block = (value: number, count: number) => Math.max(0, Math.min(count - 1, Math.floor(value / ROUTE_PACK_SIDE)));
      for (let y = block(y0, rows); y <= block(y1 + 1, rows); y++) for (let x = block(x0, columns); x <= block(x1 + 1, columns); x++) blocks.add(`${x},${y}`);
    };
    if (pack.line?.length) {
      pack.line.forEach((from, index) => {
        const to = pack.line![index + 1] ?? from, steps = Math.max(1, Math.ceil(Math.hypot(to.lat - from.lat, to.lon - from.lon) * LINE_STEPS_PER_DEGREE));
        for (let step = 0; step <= steps; step++) { const at = cell(from.lat + (to.lat - from.lat) * step / steps, from.lon + (to.lon - from.lon) * step / steps); if (at) add(at[0], at[0], at[1], at[1]); }
      });
    } else {
      // A box across the antimeridian is left to the network: its columns do not form one range.
      if (west > east) return [];
      const cells: Array<[number, number]> = [];
      for (let i = 0; i <= BOX_STEPS; i++) for (let j = 0; j <= BOX_STEPS; j++) { const at = cell(south + (north - south) * j / BOX_STEPS, west + (east - west) * i / BOX_STEPS); if (at) cells.push(at); }
      if (!cells.length) return [];
      const xs = cells.map(at => at[0]), ys = cells.map(at => at[1]);
      add(Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys));
    }
    const urls: string[] = [];
    routePackDays(manifest.frames, grid).forEach(([first, count], day) => {
      if (Date.parse(manifest.frames[first + count - 1]!.validTime) < now - PAST_FRAME_MS || urls.length + blocks.size > MAX_ROUTE_PACKS) return;
      for (const block of blocks) urls.push(`${root}/route-pack?block=${block}&day=${day}`);
    });
    return urls;
  } catch { return []; }
}

/** What holding `run` for the pack takes, or null when the run has no map data inside it. */
function planRun(run: Run, pack: Pick<Pack, 'bounds' | 'detail' | 'line'>, now: number): BuildPlan | null {
  const { manifest, root, layout } = run;
  const native = manifest.surfaces.find(surface => surface.kind === 'native')?.grid, fine = manifest.surfaces.find(surface => surface.kind === 'fine')?.grid;
  if (!native || !fine || !layout) return null;
  const tiles = packTiles(layout, { native, fine }, pack.bounds, { detail: pack.detail });
  const shown = renderedFrames(manifest).filter(frame => Date.parse(frame.validTime) >= now - PAST_FRAME_MS);
  if (!tiles.length || !shown.length) return null;
  const frames = shown.map(frame => frame.id);
  return {
    build: { model: run.entry.model, buildId: manifest.buildId, cycle: manifest.cycle, expiresAtMs: Date.parse(manifest.expiresAt), throughMs: Date.parse(shown.at(-1)!.validTime), held: false },
    root, frames, spans: packSpans(tiles), latest: run.latest, latestUrl: run.latestUrl,
    documents: [`${root}/data-layout`, ...frames.map(frame => `${root}/data/${encodeURIComponent(frame)}`)],
    extras: routePackUrls(root, manifest, pack, now),
    rawBytes: tiles.reduce((sum, tile) => sum + tile.bytes, 0) * frames.length
  };
}

async function catalogOf(deps: ApiDeps, signal: AbortSignal): Promise<{ text: string; models: CatalogEntry[] }> {
  const response = await deps.fetch(`${deps.api}/v1/catalog`, { ...FRESH, signal });
  if (!response.ok) throw new Error(`catalog ${response.status}`);
  const text = await response.text();
  return { text, models: (JSON.parse(text) as { models: CatalogEntry[] }).models };
}

/** How long an estimator trusts the catalog it read. */
const ESTIMATE_CATALOG_MS = 60_000;

/**
 * Estimates the bytes the forecasts of an area would store. It reads the catalog once a minute and
 * each run once, so dragging the frame costs no request.
 */
export function createEstimator(deps: ApiDeps): (pack: Pick<Pack, 'bounds' | 'detail'>, signal: AbortSignal) => Promise<number> {
  const now = deps.now ?? Date.now, never = new AbortController().signal, runs = new Map<string, Promise<Run>>();
  let catalog: { at: number; models: Promise<CatalogEntry[]> } | undefined;
  return async (pack, signal) => {
    if (!catalog || now() - catalog.at > ESTIMATE_CATALOG_MS) {
      const read = catalog = { at: now(), models: catalogOf(deps, never).then(body => body.models) };
      read.models.catch(() => { if (catalog === read) catalog = undefined; });
    }
    const plans = await Promise.all(packModels(await catalog.models, pack.bounds).map(async entry => {
      const key = `${entry.model} ${entry.latestBuildId}`;
      let run = runs.get(key);
      if (!run) { runs.set(key, run = loadRun(deps, entry, never)); run.catch(() => runs.delete(key)); }
      return planRun(await run, pack, now());
    }));
    signal.throwIfAborted();
    return plans.reduce((sum, plan) => sum + (plan ? plan.rawBytes * STORED_RATIO : 0), 0);
  };
}

const spanPath = (span: PackSpan): string => `${span.kind}/${span.first}${span.last > span.first ? `-${span.last}` : ''}`;

/** Stores every document and chunk of `plan` not yet stored. */
async function downloadBuild(deps: PackDownloadDeps, plan: BuildPlan, signal: AbortSignal, step: () => void): Promise<void> {
  const cache = await deps.caches.open(buildCache(plan.build.buildId)), { buildId } = plan.build;
  await cache.put(plan.latestUrl, plan.latest.clone()).catch(quota);
  const work: Array<(signal: AbortSignal) => Promise<void>> = plan.documents.map(url => async lane => {
    if (await cache.match(url)) return;
    const response = await deps.fetch(url, { ...FRESH, signal: lane });
    if (!response.ok) throw new Error(`${response.status} ${url}`);
    await cache.put(url, response).catch(quota);
  });
  for (const url of plan.extras) work.push(async lane => {
    if (await cache.match(url)) return;
    const response = await deps.fetch(url, { ...FRESH, signal: lane });
    if (response.ok) await cache.put(url, response).catch(quota);
    else if (response.status >= 500 || response.status === 429) throw new Error(`${response.status} ${url}`);
  });
  /** Fetches and stores the chunks `first`…`last`; false when the API has none of them under that URL. */
  const store = async (frame: string, span: PackSpan, lane: AbortSignal): Promise<boolean> => {
    const response = await deps.fetch(`${plan.root}/data/${encodeURIComponent(frame)}/${spanPath(span)}`, { ...FRESH, signal: lane });
    if (response.status === 404) return false;
    if (!response.ok) throw new Error(`${response.status} ${response.url}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== (span.last - span.first + 1) * span.bytes) throw new Error(`Short span ${response.url}`);
    await writeTiles(deps.store, buildId, frame, span.kind, span.first, bytes, span.bytes).catch(quota);
    return true;
  };
  for (const frame of plan.frames) for (const span of plan.spans) work.push(async lane => {
    const held = await storedTiles(deps.store, buildId, frame, span.kind, span.first, span.last);
    if (held.size === span.last - span.first + 1 || await store(frame, span, lane) || span.first === span.last) return;
    // A span answers 404 when any chunk of it is absent: the rest come one by one, as the map fetches them.
    for (let tile = span.first; tile <= span.last; tile++) if (!held.has(tile)) await store(frame, { ...span, first: tile, last: tile }, lane);
  });
  await pool(work, API_LANES, signal, async (item, lane) => { await item(lane); step(); });
}

/**
 * Lists the basemap, terrain, launch and font files `packs` need that are not stored. `download`
 * stores them, then the basemap document that names them, and drops stored files no pack needs.
 */
async function planAssets(deps: PackDownloadDeps, packs: readonly Pack[], signal: AbortSignal): Promise<{ count: number; download(step: () => void): Promise<void> }> {
  const cache = await deps.caches.open(ASSET_CACHE);
  let tileJson: { tiles: string[] }, fresh = false;
  try {
    const response = await deps.fetch(VECTOR_TILEJSON_URL, { ...FRESH, signal });
    if (!response.ok) throw new Error(`basemap ${response.status}`);
    tileJson = await response.json() as { tiles: string[] };
    fresh = true;
  } catch (error) {
    signal.throwIfAborted();
    const stored = await cache.match(VECTOR_TILEJSON_URL);
    if (!stored) throw error;
    tileJson = await stored.json() as { tiles: string[] };
  }
  const needed = new Set(packs.flatMap(pack => packAssetUrls(pack.bounds, tileJson.tiles[0]!, deps.origin)));
  const stored = new Set((await cache.keys()).map(request => request.url));
  const missing = [...needed].filter(url => !stored.has(url));
  return {
    count: missing.length,
    async download(step) {
      await pool(missing, ASSET_LANES, signal, async (url, lane) => {
        const response = await deps.fetch(url, { signal: lane });
        // A tile over open sea or a font range the host lacks is absent: the host answers 404 or 204 for it.
        if (response.ok) await cache.put(url, response).catch(quota);
        else if (response.status !== 404 && response.status !== 204) throw new Error(`${response.status} ${url}`);
        step();
      });
      // Written last, so the stored document never names tiles that are not stored. The worker answers
      // with it only without a network; the map then overzooms from the deepest zoom every pack holds.
      if (fresh) await cache.put(VECTOR_TILEJSON_URL, new Response(JSON.stringify({ ...tileJson, maxzoom: Math.min(...packs.map(pack => vectorMaxZoom(pack.bounds))) }), { headers: { 'content-type': 'application/json', [REVALIDATE_HEADER]: '1' } })).catch(quota);
      for (const url of stored) if (!needed.has(url) && url !== VECTOR_TILEJSON_URL) await cache.delete(url);
    }
  };
}

const announce = (): void => { if (typeof BroadcastChannel === 'function') { const channel = new BroadcastChannel(PACK_CHANNEL); channel.postMessage('changed'); channel.close(); } };

/** The pack was deleted, or its area changed, while it downloaded. */
class PackChangedError extends Error { override name = 'PackChangedError'; }

/**
 * Brings the pack `id` up to date: downloads the current run of each of its models that it does
 * not hold, beside the runs it holds; marks each held once complete; then stores the launches'
 * forecasts and the basemap files. A first download, a resumed one and a refresh are the same call.
 * Chunks already stored are kept, so an interrupted call costs only the requests in flight.
 */
export async function syncPack(deps: PackDownloadDeps, id: string, signal: AbortSignal, onProgress: (progress: PackProgress) => void = () => {}): Promise<Pack> {
  const now = deps.now ?? Date.now;
  const first = await deps.store.get('packs', id);
  if (!first) throw new PackChangedError(`No pack ${id}`);
  let pack = first;
  /** Rewrites the pack's runs in one transaction, unless another tab deleted or moved the pack meanwhile. `whole` records that the area is filled. */
  const save = async (builds: (current: readonly PackBuild[]) => readonly PackBuild[], whole = false) => {
    const tx = deps.store.transaction('packs', 'readwrite'), current = await tx.store.get(id);
    if (!current || current.bounds.join() !== first.bounds.join() || JSON.stringify(current.detail) !== JSON.stringify(first.detail)) { tx.abort(); await tx.done.catch(() => {}); throw new PackChangedError(`Pack ${id} changed`); }
    pack = { ...current, builds: builds(current.builds), ...(whole ? { moved: false } : {}) };
    await Promise.all([tx.store.put(pack), tx.done]).catch(quota);
  };
  const { text, models } = await catalogOf(deps, signal);
  const wanted = packModels(models, pack.bounds);
  // A moved pack's runs lack the new area: each is planned again, and only its missing chunks download.
  const holds = (buildId: string | undefined) => !first.moved && pack.builds.some(build => build.held && build.buildId === buildId && build.expiresAtMs > now());
  const runs = await Promise.all(wanted.filter(entry => !holds(entry.latestBuildId)).map(entry => loadRun(deps, entry, signal)));
  const plans = runs.map(run => planRun(run, pack, now())).filter((plan): plan is BuildPlan => plan !== null && !holds(plan.build.buildId));
  const room = await deps.room?.().catch(() => null) ?? null;
  if (room !== null && plans.reduce((sum, plan) => sum + plan.rawBytes * STORED_RATIO, 0) > room * 2) throw new PackQuotaError('Storage is full');
  // Listed before the first chunk lands, so a sweep keeps what an interrupted download stored.
  await save(current => [...current.filter(build => build.held), ...plans.map(plan => plan.build).filter(build => !current.some(held => held.held && held.buildId === build.buildId))]);
  try {
    const points = pack.points ?? [];
    // A basemap host that does not answer costs only the map under the forecasts: they download, then the failure is thrown.
    let basemapFailure: unknown;
    const assets = await planAssets(deps, await deps.store.getAll('packs'), signal).catch((error: unknown) => { signal.throwIfAborted(); basemapFailure = error; return null; });
    let pointSteps = points.length * wanted.length, done = 0;
    const total = plans.reduce((sum, plan) => sum + plan.documents.length + plan.extras.length + plan.frames.length * plan.spans.length, (assets?.count ?? 0) + pointSteps);
    const step = () => { done++; onProgress({ done, total }); };
    onProgress({ done, total });
    for (const plan of plans) {
      await downloadBuild(deps, plan, signal, step);
      await save(current => [...current.filter(build => build.buildId !== plan.build.buildId), { ...plan.build, held: true }]);
      await deps.store.put('meta', text, 'catalog');
      announce();
    }
    // Every planned run is whole: the area is filled, and runs of models the pack no longer takes go.
    await save(current => current.filter(build => wanted.some(entry => entry.model === build.model)), true);
    // The launches' forecasts, for every run the pack holds: a launch saved since the last sync joins here.
    for (const build of pack.builds) if (build.held && points.length) await downloadPoints(deps, build, points, signal, () => { if (pointSteps-- > 0) step(); }).catch((error: unknown) => { signal.throwIfAborted(); if (error instanceof PackQuotaError) throw error; });
    while (pointSteps-- > 0) step();
    if (!assets) throw basemapFailure;
    await assets.download(step);
    signal.throwIfAborted();
    await sweepPackStore(deps.store, deps.caches, now());
    return pack;
  } catch (error) {
    // A full device keeps the runs it holds whole; the one that did not fit is given up, and its chunks swept.
    if (error instanceof PackQuotaError) {
      await save(current => current.filter(build => build.held)).catch(() => {});
      await sweepPackStore(deps.store, deps.caches, now()).catch(() => {});
    }
    throw error;
  } finally { announce(); }
}

/** Records a new pack; `syncPack` fills it. */
export async function createPack(store: PackStore, area: Pick<Pack, 'name' | 'bounds'> & Partial<Pick<Pack, 'id' | 'detail' | 'points' | 'line'>>, now = Date.now()): Promise<Pack> {
  const pack: Pack = { id: area.id ?? crypto.randomUUID(), name: area.name, bounds: area.bounds, detail: area.detail ?? [], points: area.points ?? [], ...(area.line ? { line: area.line } : {}), createdAt: now, builds: [] };
  await store.put('packs', pack);
  return pack;
}

/** Removes the pack `id` and everything only it held. */
export async function deletePack(deps: Pick<PackDownloadDeps, 'store' | 'caches' | 'now'>, id: string): Promise<void> {
  await deps.store.delete('packs', id);
  // Basemap files other packs share stay; the next sync drops the rest.
  await sweepPackStore(deps.store, deps.caches, (deps.now ?? Date.now)());
  announce();
}
