import { boundsOverlap, prepareGridGeometry, type GeographicBounds, type Grid } from '@av/contracts/geometry';
import { projectClientManifest } from '@av/contracts/manifest-client';
import { renderedFrames } from '@av/contracts/publication';
import { routePackHeader, ROUTE_LAYERS, ROUTE_NATIVE_LAYERS, ROUTE_PACK_SIDE, ROUTE_PACKS_MAX, ROUTE_PACKS_MAX_BYTES, routePackCells, routePackDataBytes, routePackDays, routePackNativeCells, routePackSurface, splitRoutePacks } from '@av/contracts/route-pack';
import { parseFrameLayout, WIND_INDEX_ENTRIES, WIND_PACK_MAX_BYTES, type FrameLayout } from '@av/contracts/wind-data';
import { selectHostFrame } from '@av/client';
import { packSpans, packTiles, type PackSpan } from '@av/client/pack-plan';
import { retryDelayMs, waitForRetry } from '@av/client/retry';
import { pool } from './pack-pool';
import { downloadPoints } from './pack-points';
import { VECTOR_TILEJSON_URL } from '../map/basemap';
import { isTerrain } from '../map/dem';
import { AIRSPACE_TAG } from '../airspace/airspace-release';
import { SITE_TILES } from '../sites/site-tiles';
import { airspaceIndexUrl, packAssets, packAssetUrls, vectorMaxZoom, type PackAsset } from './pack-assets';
import { PACK_CHANNEL } from '../../platform/discovery';
import { ASSET_CACHE, assetKey, buildCache, buildMissing, fromApi, hasPoint, keptUntil, packAssetsCurrent, packMap, PackQuotaError, pointKey, REVALIDATE_HEADER, storedTiles, sweepPackStore, tileKey, trimPacks, withdrawn, writeFrame, writeTiles, type Pack, type PackBuild, type PackBuildMissing, type PackPoint, type PackStore } from './pack-store';
import { lonNear } from '../map/mercator';

/** Models a pack holds: the finest few that reach the area, and a global one behind them. */
const PACK_MODELS = 3;
/**
 * Parallel requests to the API, beside the map's own: as many as the connection turns into throughput. It starts where
 * production answers a fresh download three times as fast as at six, and a connection that slows narrows it to six
 * (docs/preview-performance.md). The basemap host gets four: OpenFreeMap asks for no more.
 */
/** The planner's data takes few lanes beside the forecast's, which matter more. OpenFreeMap's terms allow an offline download four requests at a time (https://openfreemap.org/tos/). */
const API_LANES = { min: 6, start: 12, max: 16 }, EXTRA_LANES = 3, ASSET_LANES = 4, ASSET_TRIES = 3;
/** Frames this long past still draw: the timeline opens on the current hour. */
const PAST_FRAME_MS = 3_600_000;
/** Stored bytes per raw chunk byte, and mean stored bytes per frame of a point forecast (docs/preview-performance.md). */
const STORED_RATIO = 0.3;
export const POINT_FRAME_BYTES = 5_600;

interface CatalogEntry { readonly model: string; readonly available: boolean; readonly nominalDxMeters?: number; readonly bounds?: GeographicBounds; readonly latestBuildId?: string; readonly rolledBackFrom?: readonly string[] }

interface PackProgress { readonly done: number; readonly total: number }

export interface PackDownloadDeps {
  readonly api: string;
  /** The app's own origin, which serves launches. */
  readonly origin: string;
  readonly store: PackStore;
  readonly caches: CacheStorage;
  readonly fetch: typeof fetch;
  readonly now?: () => number;
}

const isGlobal = (bounds: GeographicBounds | undefined): boolean => !bounds || bounds[2] - bounds[0] >= 359;

/** The models a pack of `bounds` holds, finest first: the `PACK_MODELS` finest that reach it, and the finest global model when none of those is global. */
function packModels(catalog: readonly CatalogEntry[], bounds: GeographicBounds): CatalogEntry[] {
  const reach = catalog.filter(entry => entry.available && entry.latestBuildId && (isGlobal(entry.bounds) || boundsOverlap(entry.bounds, bounds)))
    .sort((a, b) => (a.nominalDxMeters ?? Infinity) - (b.nominalDxMeters ?? Infinity));
  const picked = reach.slice(0, PACK_MODELS), fallback = reach.find(entry => isGlobal(entry.bounds));
  return fallback && !picked.includes(fallback) ? [...picked, fallback] : picked;
}

/** A map host's refusal of a file, which asking again will not change. */
class PackAssetError extends Error {}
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
  readonly extras: readonly RoutePackRead[];
  /** Route block keys (`block@day`) omitted because the run exceeded `MAX_ROUTE_PACKS`. */
  readonly omittedRouteBlocks: readonly string[];
  readonly frames: readonly string[];
  readonly pointFrames: number;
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

/** A corrupt or mismatched device listing falls through to a fresh API read. */
async function storedManifest(response: Response | undefined, buildId: string | undefined) {
  if (!response?.ok) return;
  try {
    const body = await response.json() as { manifest: unknown; pointer: { latestBuildId: string } };
    if (body.pointer.latestBuildId !== buildId) return;
    const { manifest } = projectClientManifest(body.manifest);
    if (manifest.buildId === buildId) return manifest;
  } catch { /* refetch */ }
}

async function loadRun(deps: EstimateDeps, entry: CatalogEntry, signal: AbortSignal): Promise<Run> {
  const latestUrl = `${deps.api}/v1/models/${encodeURIComponent(entry.model)}/latest?expand=manifest`;
  const cached = deps.caches && entry.latestBuildId ? await deps.caches.open(buildCache(entry.latestBuildId)) : null;
  let latest = await cached?.match(latestUrl);
  let manifest = await storedManifest(latest?.clone(), entry.latestBuildId);
  if (!latest || !manifest) {
    latest = await ask(deps, latestUrl, signal);
    if (!latest.ok) throw new Error(`latest ${latest.status}`);
    const body = await latest.clone().json() as { manifest: unknown; pointer?: Pick<CatalogEntry, 'rolledBackFrom'> };
    await recordWithdrawals(deps, body.pointer?.rolledBackFrom);
    manifest = projectClientManifest(body.manifest).manifest;
  }
  const root = `${deps.api}/v1/models/${encodeURIComponent(entry.model)}/runs/${encodeURIComponent(manifest.buildId)}`;
  if (!manifest.mapData) return { entry, root, latestUrl, latest, manifest, layout: null };
  const layoutUrl = `${root}/data-layout`;
  const storedLayout = cached && manifest.buildId === entry.latestBuildId ? await cached.match(layoutUrl) : undefined;
  if (storedLayout?.ok) {
    try { return { entry, root, latestUrl, latest, manifest, layout: parseFrameLayout(new Uint8Array(await storedLayout.arrayBuffer())) }; }
    catch { /* corrupt cached layout: re-fetch */ }
  }
  const response = await ask(deps, layoutUrl, signal);
  // A run without a shared layout holds no map data to pack; any other failure is the network's.
  if (response.status !== 404 && !response.ok) throw new Error(`layout ${response.status}`);
  return { entry, root, latestUrl, latest, manifest, layout: response.ok ? parseFrameLayout(new Uint8Array(await response.arrayBuffer())) : null };
}

/** The most route packs one run stores (a pack is at most 1 MiB, and tens of kilobytes over land): days past the limit are left to the network. */
const MAX_ROUTE_PACKS = 240;
/** Steps a box side and a grid cell of route are sampled at to find the grid blocks under them. */
const BOX_STEPS = 8, LINE_STEPS_PER_CELL = 2;

/** A route pack the planner reads: the URL it is stored under, its block and day, and its value and flag bytes. */
interface RoutePackRead { readonly url: string; readonly block: string; readonly day: number; readonly bytes: number }
interface RoutePackPlan { readonly reads: RoutePackRead[]; readonly omitted: string[] }
const routeBlockKey = (block: string, day: number): string => `${block}@${day}`;
/**
 * The route packs the planner reads inside the pack, for each local day of the run that has not ended:
 * the grid blocks along the pack's route, or every block its area touches. Days past `MAX_ROUTE_PACKS`
 * are recorded in `omitted` so the pack is never marked whole without them.
 */
function routePackUrls(root: string, manifest: Run['manifest'], pack: Pick<Pack, 'bounds' | 'line'>, now: number): RoutePackPlan {
  const grid: Grid | undefined = routePackSurface(manifest.surfaces)?.grid;
  if (!grid) return { reads: [], omitted: [] };
  try {
    const geometry = prepareGridGeometry(grid), [west, south, east, north] = pack.bounds, columns = Math.ceil(grid.width / ROUTE_PACK_SIDE), rows = Math.ceil(grid.height / ROUTE_PACK_SIDE);
    const blocks = new Set<string>();
    /** The blocks of the four cells around a point: the planner interpolates between them. */
    const cell = (lat: number, lon: number): [number, number] | null => {
      const at = geometry.geographicToGrid(lat, lon);
      if (!at) return null; // Off the projection.
      const x = grid.wrapLongitude ? ((at.x % grid.width) + grid.width) % grid.width : at.x;
      return Number.isFinite(x) && Number.isFinite(at.y) ? [x, at.y] : null;
    };
    const add = (x0: number, x1: number, y0: number, y1: number) => {
      const block = (value: number, count: number) => Math.max(0, Math.min(count - 1, Math.floor(value / ROUTE_PACK_SIDE)));
      for (let y = block(y0, rows); y <= block(y1 + 1, rows); y++) for (let x = block(x0, columns); x <= block(x1 + 1, columns); x++) blocks.add(`${x},${y}`);
      // On a grid that wraps, the cell east of the last column is the first: the planner reads it.
      if (grid.wrapLongitude && x1 + 1 >= grid.width) for (let y = block(y0, rows); y <= block(y1 + 1, rows); y++) blocks.add(`0,${y}`);
    };
    if (pack.line?.length) {
      pack.line.forEach((from, index) => {
        const to = pack.line![index + 1] ?? from, start = geometry.geographicToGrid(from.lat, from.lon), end = geometry.geographicToGrid(to.lat, to.lon);
        // Across the seam of a grid that wraps, the columns between the two ends are the few the short way, not the grid's width.
        const across = start && end ? (grid.wrapLongitude ? ((end.x - start.x + 1.5 * grid.width) % grid.width) - grid.width / 2 : end.x - start.x) : 0;
        const steps = start && end ? Math.max(1, Math.ceil(Math.hypot(across, end.y - start.y) * LINE_STEPS_PER_CELL) || 1) : 1;
        // The rectangle between consecutive samples: a leg that passes a block corner reads the block diagonal to both.
        // A leg across 180° goes the short way.
        let last: [number, number] | null = null;
        const east = lonNear(to.lon - from.lon, 0);
        for (let step = 0; step <= steps; step++) {
          const at = cell(from.lat + (to.lat - from.lat) * step / steps, from.lon + east * step / steps);
          if (last && at && Math.abs(at[0] - last[0]) > grid.width / 2) {
            // Either side of the seam: the rows between the two samples, up to the last column and from the first.
            const y0 = Math.min(at[1], last[1]), y1 = Math.max(at[1], last[1]);
            add(Math.max(at[0], last[0]), grid.width - 1, y0, y1); add(0, Math.min(at[0], last[0]), y0, y1);
            last = null;
          }
          if (at) add(Math.min(at[0], last?.[0] ?? at[0]), Math.max(at[0], last?.[0] ?? at[0]), Math.min(at[1], last?.[1] ?? at[1]), Math.max(at[1], last?.[1] ?? at[1]));
          last = at;
        }
      });
    } else {
      const span = west <= east ? east - west : east + 360 - west;
      const cells: Array<[number, number]> = [];
      for (let i = 0; i <= BOX_STEPS; i++) for (let j = 0; j <= BOX_STEPS; j++) {
        const at = cell(south + (north - south) * j / BOX_STEPS, lonNear(west + span * i / BOX_STEPS, 0));
        if (at) cells.push(at);
      }
      if (!cells.length) return { reads: [], omitted: [] };
      const xs = cells.map(at => at[0]), ys = cells.map(at => at[1]);
      const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys);
      if (span <= 180 && grid.wrapLongitude && maxX - minX > grid.width / 2) {
        add(0, Math.max(...xs.filter(x => x < grid.width / 2)), minY, maxY);
        add(Math.min(...xs.filter(x => x >= grid.width / 2)), grid.width - 1, minY, maxY);
      } else {
        add(minX, maxX, minY, maxY);
      }
    }
    const reads: RoutePackRead[] = [], omitted: string[] = [], layers = ROUTE_LAYERS.filter(layer => manifest.layers.includes(layer)).length;
    const native = routePackSurface(manifest.surfaces)?.kind === 'fine' ? manifest.surfaces.find(surface => surface.kind === 'native') : undefined;
    const categorical = native ? ROUTE_NATIVE_LAYERS.filter(layer => manifest.layers.includes(layer)).length : 0;
    const bytesPerFrame = new Map([...blocks].map(block => {
      const at = block.split(',').map(Number) as [number, number], [across, down] = routePackCells(grid, at);
      return [block, routePackDataBytes(layers - categorical, 1, across * down) + (native && categorical ? routePackDataBytes(categorical, 1, routePackNativeCells(grid, native.grid, at).length) : 0)];
    }));
    const frames = renderedFrames(manifest), host = selectHostFrame(frames, now), hostIndex = host ? frames.indexOf(host) : -1;
    routePackDays(frames, grid).forEach(([first, count], day) => {
      const hasHost = hostIndex >= first && hostIndex < first + count;
      if (!hasHost && Date.parse(frames[first + count - 1]!.validTime) < now - PAST_FRAME_MS) return;
      if (reads.length + blocks.size > MAX_ROUTE_PACKS) {
        for (const block of blocks) omitted.push(routeBlockKey(block, day));
        return;
      }
      for (const block of blocks) {
        reads.push({ url: `${root}/route-pack?block=${block}&day=${day}&version=2`, block, day, bytes: bytesPerFrame.get(block)! * count });
      }
    });
    return { reads, omitted };
  } catch { return { reads: [], omitted: [] }; }
}

function plannedFrames(manifest: Run['manifest'], at: number): ReturnType<typeof renderedFrames> {
  const allFrames = renderedFrames(manifest), upcoming = allFrames.filter(frame => Date.parse(frame.validTime) >= at - PAST_FRAME_MS);
  if (!upcoming.length) return [];
  const host = selectHostFrame(allFrames, at);
  return host && !upcoming.includes(host) ? allFrames.filter(frame => frame === host || Date.parse(frame.validTime) >= at - PAST_FRAME_MS) : upcoming;
}

type TileMissingClass = Exclude<keyof PackBuildMissing, 'route' | 'points'>;
const tileMissingClass = (kind: string): TileMissingClass | null =>
  kind.startsWith('lift-') ? 'lift'
  : kind === 'fine' ? 'fine'
  : kind.startsWith('overview-') ? 'overview'
  : kind.startsWith('field-') ? 'field'
  : kind === 'wind' ? 'wind'
  : null;

/**
 * Checks planned tile completeness per forecast hour and tile kind.
 * Sparse individual 404 chunks are valid when another planned chunk of that kind exists for the same hour;
 * a forecast hour with zero stored chunks of any planned kind is recorded as missing.
 */
function missingTileClasses(frames: readonly string[], spans: readonly PackSpan[], held: ReadonlySet<string>): Partial<Record<TileMissingClass, string[]>> {
  const byKind = new Map<string, PackSpan[]>();
  for (const span of spans) {
    const list = byKind.get(span.kind);
    if (list) list.push(span); else byKind.set(span.kind, [span]);
  }
  const result: Partial<Record<TileMissingClass, string[]>> = {};
  for (const frame of frames) {
    for (const [kind, kindSpans] of byKind) {
      const cls = tileMissingClass(kind);
      if (!cls) continue;
      let planned = 0, stored = 0;
      const absent: string[] = [];
      for (const span of kindSpans) {
        for (let tile = span.first; tile <= span.last; tile++) {
          planned++;
          const key = tileKey(frame, kind, tile);
          if (held.has(key)) stored++;
          else absent.push(key);
        }
      }
      if (planned > 0 && stored === 0) (result[cls] ??= []).push(...absent);
    }
  }
  return result;
}

/** What holding `run` for the pack takes, or null when the run has no map data inside it. */
function planRun(run: Run, pack: Pick<Pack, 'bounds' | 'detail' | 'line'>, now: number): BuildPlan | null {
  const { manifest, root, layout } = run;
  const native = manifest.surfaces.find(surface => surface.kind === 'native')?.grid, fine = manifest.surfaces.find(surface => surface.kind === 'fine')?.grid;
  if (!native || !fine || !layout) return null;
  const tiles = packTiles(layout, { native, fine }, pack.bounds, { detail: pack.detail });
  const shown = plannedFrames(manifest, now);
  if (!tiles.length || !shown.length) return null;
  const frames = shown.map(frame => frame.id);
  const route = routePackUrls(root, manifest, pack, now);
  return {
    build: { model: run.entry.model, buildId: manifest.buildId, cycle: manifest.cycle, throughMs: Date.parse(shown.at(-1)!.validTime), held: false },
    root, frames, pointFrames: manifest.frames.length, spans: packSpans(tiles), latest: run.latest, latestUrl: run.latestUrl,
    documents: [`${root}/data-layout`, ...frames.map(frame => `${root}/data/${encodeURIComponent(frame)}`)],
    extras: route.reads,
    omittedRouteBlocks: route.omitted,
    rawBytes: tiles.reduce((sum, tile) => sum + tile.bytes, 0) * frames.length
  };
}

async function recordWithdrawals(deps: EstimateDeps, ids?: readonly string[]) {
  if (!ids?.length || !deps.store) return;
  const db = typeof deps.store === 'function' ? await deps.store() : deps.store;
  await trimPacks(db, (deps.now ?? Date.now)(), ids).catch(quota);
  announce();
}

async function catalogOf(deps: EstimateDeps, signal: AbortSignal): Promise<{ text: string; models: CatalogEntry[] }> {
  const response = await ask(deps, `${deps.api}/v1/catalog`, signal);
  if (!response.ok) throw new Error(`catalog ${response.status}`);
  const text = await response.text();
  const { models } = JSON.parse(text) as { models: CatalogEntry[] };
  await recordWithdrawals(deps, models.flatMap(model => model.rolledBackFrom ?? []));
  return { text, models };
}

/** How long an estimator trusts the catalog it read. */
const ESTIMATE_CATALOG_MS = 60_000;

/** Incremental forecast storage estimate for one pack: uncached tiles, route packs, points, and overlapping-run headroom. */
interface WeatherEstimate {
  /** Incremental forecast bytes to store now: `tiles + route + points`. */
  readonly weather: number;
  /** Overlapping-run headroom reserved while a refresh holds old and new runs side by side. */
  readonly headroom: number;
  readonly tiles: number;
  readonly route: number;
  readonly points: number;
}

type EstimateDeps = ApiDeps & {
  readonly caches?: CacheStorage;
  readonly store?: PackStore | (() => Promise<PackStore>);
};

type EstimatePack = Pick<Pack, 'bounds' | 'detail'> & Partial<Pick<Pack, 'line' | 'points'>>;

/**
 * Estimates the incremental bytes the forecasts of an area would store, deduping tiles, route packs,
 * and point forecasts already held locally. It reads the catalog once a minute and each run once,
 * so dragging the frame costs no network request.
 */
export function createEstimator(deps: EstimateDeps): (pack: EstimatePack, signal: AbortSignal) => Promise<WeatherEstimate> {
  const now = deps.now ?? Date.now, never = new AbortController().signal, runs = new Map<string, Promise<Run>>();
  let catalog: { at: number; models: Promise<CatalogEntry[]> } | undefined;
  return async (pack, signal) => {
    if (!catalog || now() - catalog.at > ESTIMATE_CATALOG_MS) {
      const read = catalog = { at: now(), models: catalogOf(deps, never).then(body => body.models) };
      read.models.catch(() => { if (catalog === read) catalog = undefined; });
    }
    const plans = (await Promise.all(packModels(await catalog.models, pack.bounds).map(async entry => {
      const key = `${entry.model} ${entry.latestBuildId}`;
      let run = runs.get(key);
      if (!run) { runs.set(key, run = loadRun(deps, entry, never)); run.catch(() => runs.delete(key)); }
      return planRun(await run, pack, now());
    }))).filter((plan): plan is BuildPlan => plan !== null);
    signal.throwIfAborted();
    const db = typeof deps.store === 'function' ? await deps.store().catch(() => null) : (deps.store ?? null);
    const cacheNames = deps.caches ? new Set(await deps.caches.keys().catch(() => [] as string[])) : new Set<string>();
    const uniquePoints: PackPoint[] = [];
    if (pack.points?.length) {
      const seen = new Set<string>();
      for (const point of pack.points) {
        const key = pointKey(point);
        if (!seen.has(key)) { seen.add(key); uniquePoints.push(point); }
      }
    }
    let tiles = 0, route = 0, points = 0;
    for (const plan of plans) {
      const { buildId } = plan.build;
      let missingRawBytes = plan.rawBytes;
      if (db) {
        const held = await storedTiles(db, buildId);
        if (held.size > 0) {
          missingRawBytes = 0;
          for (const frame of plan.frames) {
            for (const span of plan.spans) {
              for (let tile = span.first; tile <= span.last; tile++) {
                if (!held.has(tileKey(frame, span.kind, tile))) missingRawBytes += span.bytes;
              }
            }
          }
        }
      }
      tiles += missingRawBytes * STORED_RATIO;
      if (plan.extras.length) {
        const cacheName = buildCache(buildId);
        let cachedUrls: Set<string> | undefined;
        if (deps.caches && cacheNames.has(cacheName)) {
          const cache = await deps.caches.open(cacheName);
          cachedUrls = new Set((await cache.keys()).map(({ url }) => url));
        }
        for (const extra of plan.extras) {
          if (!cachedUrls || (!cachedUrls.has(extra.url) && !cachedUrls.has(extra.url.replace('&version=2', '')))) {
            route += extra.bytes;
          }
        }
      }
      if (uniquePoints.length) {
        for (const point of uniquePoints) {
          if (!db || !(await hasPoint(db, buildId, point))) points += plan.pointFrames * POINT_FRAME_BYTES;
        }
      }
    }
    signal.throwIfAborted();
    const weather = tiles + route + points;
    return { weather, headroom: weather, tiles, route, points };
  };
}

const spanBytes = (span: PackSpan): number => (span.last - span.first + 1) * span.bytes;
/**
 * What one frame-pack request asks for: spans under the API's `WIND_PACK_MAX_SPANS`, bytes at half its `WIND_PACK_MAX_BYTES`
 * (the API holds each response several times over, and every lane asks at once), and a query its 2,048-character limit takes.
 */
const PACK_SPANS = 24, PACK_BYTES = WIND_PACK_MAX_BYTES / 2, PACK_QUERY = 1_800;
/**
 * What one request to the series copy asks for: all the API allows. Its time is the storage read's wait, not its length:
 * production sent the same fresh chunks 1.7 times as fast two fine cells a request as one (docs/preview-performance.md).
 * The API holds a response only while the edge takes it, so sixteen lanes of these met no busy answer there; one that
 * does is asked again, then read frame by frame.
 */
const SERIES_BYTES = WIND_PACK_MAX_BYTES;
/** A busy API (503, 429) is asked again after this long, then four times as long, `BUSY_TRIES` times in all. */
const BUSY_MS = 400, BUSY_TRIES = 4;

const pause = (ms: number, signal: AbortSignal, retryAfter: string | null = null) => waitForRetry(retryDelayMs(retryAfter, ms) + ms * Math.random(), signal);

/** A request that brings no byte for this long has stalled. */
const STALL_MS = 30_000;
/**
 * `fetch` that fails once the answer or its body stalls for `STALL_MS`: on a weak signal a request can hang for good,
 * and its download with it. A slow answer that keeps arriving is never cut.
 */
async function reach(deps: ApiDeps, url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
  const stop = new AbortController(), end = () => stop.abort(signal.reason), stalled = () => stop.abort(new DOMException('Request stalled', 'TimeoutError'));
  let timer = setTimeout(stalled, STALL_MS);
  const done = () => { clearTimeout(timer); signal.removeEventListener('abort', end); };
  signal.addEventListener('abort', end);
  if (signal.aborted) end();
  try {
    const response = await deps.fetch(url, { ...init, signal: stop.signal });
    if (!response.body) { done(); return response; }
    // Each chunk of the body puts the stall off; its end, or the reader giving it up, ends the watch.
    const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({ transform(chunk, controller) { clearTimeout(timer); timer = setTimeout(stalled, STALL_MS); controller.enqueue(chunk); }, flush: done }));
    return Object.defineProperty(new Response(body, response), 'url', { value: response.url });
  } catch (error) { done(); throw error; }
}

/** Fetches from the API past the worker, asking again while it answers that it is busy. */
async function ask(deps: ApiDeps, url: string, signal: AbortSignal): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const response = fromApi(await reach(deps, url, FRESH, signal));
    if ((response.status !== 503 && response.status !== 429) || attempt === BUSY_TRIES) return response;
    void response.body?.cancel().catch(() => {});
    await pause(BUSY_MS * 4 ** (attempt - 1), signal, response.headers.get('retry-after'));
  }
}
/** What `GET …/series` answers: the frames in the copy's order, and each kind's chunk size and frames a window. */
interface SeriesLayout { frames: string[]; kinds: Array<{ kind: string; chunkBytes: number; window: number }> }
const spanPath = (span: PackSpan): string => `${span.kind}/${span.first}${span.last > span.first ? `-${span.last}` : ''}`;

/** Stores every document and chunk of `plan` not yet stored, returning any unresolved required chunk or route-block keys. */
async function downloadBuild(deps: PackDownloadDeps, plan: BuildPlan, signal: AbortSignal, step: () => void): Promise<PackBuildMissing | undefined> {
  const cache = await deps.caches.open(buildCache(plan.build.buildId)), { buildId } = plan.build;
  const work: Array<{ steps: number; run(signal: AbortSignal): Promise<void> }> = plan.documents.map(url => ({ steps: 1, run: async lane => {
    if (await cache.match(url)) return;
    const response = await ask(deps, url, lane);
    if (!response.ok) throw new Error(`${response.status} ${url}`);
    await cache.put(url, response).catch(quota);
  } }));
  // The planner's data: small stored objects, so it downloads beside the forecast hours, not ahead of them. A request
  // waits on its storage reads however many packs it names, so the packs of a day go as many together as the API takes.
  const beside: typeof work = [], missingRoute = new Set<string>(plan.omittedRouteBlocks);
  let legacyPacks = false;
  const hasPack = async (url: string) => Boolean(await cache.match(url) || await cache.match(url.replace('&version=2', '')));
  const routeRequest = async (url: string, lane: AbortSignal): Promise<{ response: Response; legacy: boolean }> => {
    if (legacyPacks) return { response: await ask(deps, url.replace('&version=2', ''), lane), legacy: true };
    const response = await ask(deps, url, lane);
    if (response.status !== 400) return { response, legacy: false };
    const problem = await response.clone().json().catch(() => null) as { title?: string; detail?: string } | null;
    if (problem?.title !== 'invalid-query' || !problem.detail?.includes('version')) return { response, legacy: false };
    void response.body?.cancel().catch(() => {});
    legacyPacks = true;
    return { response: await ask(deps, url.replace('&version=2', ''), lane), legacy: true };
  };
  const alone = async (pack: RoutePackRead, lane: AbortSignal) => {
    if (await hasPack(pack.url)) return;
    const { response, legacy } = await routeRequest(pack.url, lane);
    if (response.ok) await cache.put(legacy ? pack.url.replace('&version=2', '') : pack.url, response).catch(quota);
    else if (response.status >= 500 || response.status === 429) throw new Error(`${response.status} ${pack.url}`);
    else {
      void response.body?.cancel().catch(() => {});
      missingRoute.add(routeBlockKey(pack.block, pack.day));
    }
  };
  let together = true;
  for (let from = 0; from < plan.extras.length;) {
    let to = from, bytes = 0;
    while (to < plan.extras.length && to - from < ROUTE_PACKS_MAX && plan.extras[to]!.day === plan.extras[from]!.day && (to === from || bytes + plan.extras[to]!.bytes <= ROUTE_PACKS_MAX_BYTES)) bytes += plan.extras[to++]!.bytes;
    const group = plan.extras.slice(from, to);
    from = to;
    beside.push({ steps: group.length, run: async lane => {
      const missing: RoutePackRead[] = [];
      for (const pack of group) if (!await hasPack(pack.url)) missing.push(pack);
      if (missing.length > 1 && together) {
        const { response, legacy } = await routeRequest(`${plan.root}/route-packs?blocks=${missing.map(pack => pack.block).join(';')}&day=${missing[0]!.day}&version=2`, lane);
        if (response.ok) {
          const packs = splitRoutePacks(new Uint8Array(await response.arrayBuffer()), missing.length);
          // Each pack is stored under the URL the planner asks for it by: it must be that block's, of this run.
          for (const [index, pack] of missing.entries()) {
            const { buildId: of, block } = routePackHeader(packs[index]!);
            if (of !== buildId || block.join() !== pack.block) throw new Error(`Wrong route pack ${response.url}`);
            await cache.put(legacy ? pack.url.replace('&version=2', '') : pack.url, new Response(packs[index] as Uint8Array<ArrayBuffer>, { headers: { 'content-type': 'application/octet-stream' } })).catch(quota);
          }
          return;
        }
        void response.body?.cancel().catch(() => {});
        // An API without the route, or one that will not take these together: one pack a request from here on. A busy
        // one says nothing of the route: these packs are asked for alone, each with its own tries.
        if (response.status < 500 && response.status !== 429) together = false;
      }
      for (const pack of missing) await alone(pack, lane);
    } });
  }
  /** Whether the API answered a chunk absent, and whether any chunk was stored: a run with chunks absent and none on the device is gone. */
  let absent = false, wrote = false;
  const held = await storedTiles(deps.store, buildId);
  const recordStored = (frame: string, kind: string, first: number, last: number) => {
    for (let tile = first; tile <= last; tile++) held.add(tileKey(frame, kind, tile));
  };
  /** Fetches and stores the chunks `first`…`last`; false when the API has none of them under that URL. */
  const store = async (frame: string, span: PackSpan, lane: AbortSignal): Promise<boolean> => {
    const response = await ask(deps, `${plan.root}/data/${encodeURIComponent(frame)}/${spanPath(span)}`, lane);
    if (response.status === 404) { absent = true; return false; }
    if (!response.ok) throw new Error(`${response.status} ${response.url}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== (span.last - span.first + 1) * span.bytes) throw new Error(`Short span ${response.url}`);
    await writeTiles(deps.store, buildId, frame, span.kind, span.first, bytes, span.bytes).catch(quota);
    recordStored(frame, span.kind, span.first, span.last);
    wrote = true;
    return true;
  };
  /** A span's chunks one request at a time when the span itself is refused: it answers 404 when any chunk of it is absent. */
  const single = async (frame: string, span: PackSpan, lane: AbortSignal): Promise<void> => {
    if (await store(frame, span, lane)) return;
    for (let tile = span.first; tile <= span.last && span.first !== span.last; tile++) if (!held.has(tileKey(frame, span.kind, tile))) await store(frame, { ...span, first: tile, last: tile }, lane);
  };
  // An API without frame packs does not know the route: the rest of the run then asks span by span.
  let packed = true;
  /** The requests that store `spans` of `frame`: one reads several spans together, up to the API's limits. */
  const packs = (frame: string, spans: readonly PackSpan[], weights?: ReadonlyMap<PackSpan, number>): typeof work => {
    const items: typeof work = [];
    for (let from = 0; from < spans.length;) {
      let to = from, bytes = 0, query = 0;
      while (to < spans.length && to - from < PACK_SPANS && (bytes += spanBytes(spans[to]!)) <= PACK_BYTES && (query += spanPath(spans[to]!).length + 1) <= PACK_QUERY) to++;
      const batch = spans.slice(from, Math.max(to, from + 1));
      from += batch.length;
      items.push({ steps: weights ? batch.reduce((sum, span) => sum + (weights.get(span) ?? 1), 0) : batch.length, run: async lane => {
        if (packed && batch.length > 1) {
          const response = await ask(deps, `${plan.root}/data/${encodeURIComponent(frame)}/pack?spans=${batch.map(span => spanPath(span).replace('/', ':')).join()}`, lane);
          if (response.ok) {
            const all = new Uint8Array(await response.arrayBuffer());
            if (all.length !== batch.reduce((sum, span) => sum + spanBytes(span), 0)) throw new Error(`Short pack ${response.url}`);
            let offset = 0;
            await writeFrame(deps.store, buildId, frame, batch.map(span => ({ kind: span.kind, first: span.first, span: all.subarray(offset, offset += spanBytes(span)), tileBytes: span.bytes }))).catch(quota);
            for (const span of batch) recordStored(frame, span.kind, span.first, span.last);
            wrote = true;
            return;
          }
          if (response.status !== 404 && response.status !== 400) throw new Error(`${response.status} ${response.url}`);
          // `not-found` is the route itself; any other refusal is this frame's, which lacks a chunk.
          if (await response.json().then((problem: { title?: unknown }) => problem.title === 'not-found', () => false)) packed = false;
        }
        for (const span of batch) await single(frame, span, lane);
      } });
    }
    return items;
  };
  const lacks = (frame: string, kind: string, tile: number): boolean => !held.has(tileKey(frame, kind, tile));
  const needsTiles = plan.frames.some(frame => plan.spans.some(span => { for (let tile = span.first; tile <= span.last; tile++) if (lacks(frame, span.kind, tile)) return true; return false; }));
  if (!needsTiles) {
    if (plan.frames.length && plan.spans.length) work.push({ steps: plan.frames.length * plan.spans.length, run: async () => {} });
  } else {
    // A run with a series copy gives a chunk's forecast hours in one stored range: its kinds are read window by window,
    // and only what it lacks (native wind, or all of a run without a copy) frame by frame.
    // Asked once, without waiting on a busy API; any answer but a copy of these frames leaves the run to frame packs.
    const order = new Map<string, number>(), wanted = new Set(plan.frames);
    let kinds: SeriesLayout['kinds'] = [], copied: string[] = [];
    try {
      const layout = await reach(deps, `${plan.root}/series`, FRESH, signal).then(response => fromApi(response).ok ? response.json() as Promise<SeriesLayout> : null);
      for (const id of copied = layout?.frames ?? []) order.set(id, order.size);
      if (order.size === copied.length && plan.frames.every(frame => order.has(frame))) kinds = layout!.kinds.filter((kind, index, list) => Number.isInteger(kind.window) && kind.window > 0 && kind.chunkBytes > 0 && list.findIndex(item => item.kind === kind.kind) === index);
    } catch { kinds = []; }
    if (!kinds.length) order.clear();
    /** A request for chunks of the copy: runs of one kind and window each, and the frames each run's chunks hold. */
    interface Batch { at: number; steps: number; bytes: number; runs: Array<PackSpan & { window: number; frames: string[] }> }
    let copy = true;
    const timed: Array<typeof work[number] & { at: number }> = [], batches: Batch[] = [];
    // The largest cells first, each run then joining the first request of its window with room: a request fills, and neighbours stay one run.
    for (const { kind, chunkBytes, window } of [...kinds].sort((a, b) => b.chunkBytes * b.window - a.chunkBytes * a.window)) {
      const spans = plan.spans.filter(span => span.kind === kind && span.bytes === chunkBytes);
      for (let at = 0; spans.length && at < order.size; at += window) {
        const frames = copied.slice(at, at + window), take = frames.filter(frame => wanted.has(frame)), cell = frames.length * chunkBytes;
        let free = 0;
        for (const span of take.length ? spans : []) {
          let last: Batch | undefined;
          for (let tile = span.first; tile <= span.last; tile++) {
            if (!take.some(frame => lacks(frame, kind, tile))) continue;
            const fits = (batch: Batch) => batch.at === at && batch.bytes + cell <= SERIES_BYTES, joins = (batch: Batch) => { const run = batch.runs.at(-1)!; return run.kind === kind && run.last + 1 === tile && tile % WIND_INDEX_ENTRIES > 0; };
            last = last && fits(last) && joins(last) ? last : batches.find(batch => fits(batch) && (joins(batch) || batch.runs.length < PACK_SPANS));
            if (!last) batches.push(last = { at, steps: 0, bytes: 0, runs: [] });
            if (last.runs.length && joins(last)) last.runs[last.runs.length - 1] = { ...last.runs.at(-1)!, last: tile };
            else last.runs.push({ kind, first: tile, last: tile, bytes: chunkBytes, window: at / window, frames });
            last.bytes += cell;
          }
          // A span's steps go with its last chunk.
          if (last) last.steps += take.length; else free += take.length;
        }
        if (free) timed.push({ at, steps: free, run: async () => {} });
      }
    }
    for (const { at, steps, runs } of batches) timed.push({ at, steps, run: async lane => {
      const response = copy ? await ask(deps, `${plan.root}/series/pack?runs=${runs.map(run => `${run.kind}:${run.window}:${spanPath(run).slice(run.kind.length + 1)}`).join()}`, lane) : null;
      if (response?.ok) {
        const all = new Uint8Array(await response.arrayBuffer());
        if (all.length !== runs.reduce((sum, run) => sum + spanBytes(run) * run.frames.length, 0)) throw new Error(`Short series ${response.url}`);
        // Each chunk is its bytes for every frame of its window in order: the wanted frames are stored, each under its own.
        const tiles: Parameters<typeof writeFrame>[3][number][] = [];
        let offset = 0;
        for (const run of runs) for (let tile = run.first; tile <= run.last; tile++) for (const frame of run.frames) {
          if (wanted.has(frame)) tiles.push({ kind: run.kind, first: tile, frame, tileBytes: run.bytes, span: all.subarray(offset, offset + run.bytes) });
          offset += run.bytes;
        }
        await writeFrame(deps.store, buildId, '', tiles).catch(quota);
        for (const tile of tiles) held.add(tileKey(tile.frame!, tile.kind, tile.first));
        wrote = true;
        return;
      }
      // The copy went or is not what its index says: these chunks, and those of every request after, frame by frame.
      // An API still busy after `ask`'s tries says nothing of the copy: only these chunks go frame by frame.
      void response?.body?.cancel().catch(() => {});
      if (response?.status !== 503 && response?.status !== 429) copy = false;
      for (const frame of plan.frames) for (const item of packs(frame, runs.filter(run => run.frames.includes(frame)))) await item.run(lane);
    } });
    const rest = plan.spans.filter(span => !kinds.some(kind => kind.kind === span.kind && kind.chunkBytes === span.bytes));
    for (const [index, frame] of plan.frames.entries()) {
      const lacking: PackSpan[] = [], weights = new Map<PackSpan, number>(), at = order.get(frame) ?? index;
      let doneSpans = 0;
      for (const span of rest) {
        let start = -1, firstPart = true;
        for (let tile = span.first; tile <= span.last; tile++) {
          if (lacks(frame, span.kind, tile)) { if (start < 0) start = tile; }
          else if (start >= 0) {
            const part: PackSpan = { ...span, first: start, last: tile - 1 };
            lacking.push(part); weights.set(part, firstPart ? 1 : 0); firstPart = false; start = -1;
          }
        }
        if (start >= 0) {
          const part: PackSpan = start === span.first ? span : { ...span, first: start, last: span.last };
          lacking.push(part); weights.set(part, firstPart ? 1 : 0); firstPart = false;
        }
        if (firstPart) doneSpans++;
      }
      if (doneSpans) timed.push({ at, steps: doneSpans, run: async () => {} });
      for (const item of packs(frame, lacking, weights)) timed.push({ at, ...item });
    }
    // Forecast hours arrive in order, whatever their kind.
    work.push(...timed.sort((a, b) => a.at - b.at));
  }
  // The first failure of either stops both at once, and is the one thrown.
  const failed = new AbortController(), both = AbortSignal.any([signal, failed.signal]), taken = new Set<unknown>();
  let failure: { error: unknown } | undefined;
  const run = async (item: typeof work[number], lane: AbortSignal) => {
    // The planner's data is offered to two pools: each piece runs once.
    if (taken.has(item)) return;
    taken.add(item);
    try { await item.run(lane); } catch (error) { failure ??= { error }; failed.abort(); throw error; }
    for (let count = item.steps; count > 0; count--) step();
  };
  const lanes = { ...API_LANES, ...(deps.now ? { now: deps.now } : {}) };
  // Once the forecast hours are stored their lanes take what is left of the planner's data, so it never holds a run back.
  await Promise.allSettled([pool(work, lanes, both, run).then(() => pool(beside, lanes, both, run)), pool(beside, EXTRA_LANES, both, run)]);
  signal.throwIfAborted();
  if (failure) throw failure.error;
  // A run deleted under the download answers every chunk absent: never held, so the next sync asks the API again.
  if (absent && !wrote && !held.size) throw new Error(`No chunk of ${buildId}`);
  const missing: Partial<Record<keyof PackBuildMissing, readonly string[]>> = missingTileClasses(plan.frames, plan.spans, held);
  if (missingRoute.size) missing.route = [...missingRoute];
  return Object.keys(missing).length ? missing : undefined;
}

/** An area or asset update still in progress needs the old generation until its replacement is complete. */
async function dropAssets(cache: Cache, packs: readonly Pack[], origin: string, tiles?: string, airspace?: ReadonlySet<number>) {
  if (!tiles || packs.some(pack => pack.moved || (packMap(pack) && !packAssetsCurrent(pack)))) return;
  const needed = new Set(packs.flatMap(pack => packAssetUrls(pack.bounds, tiles, origin, airspace)).map(assetKey));
  await Promise.all((await cache.keys()).map(({ url }) => needed.has(assetKey(url)) || url === VECTOR_TILEJSON_URL ? undefined : cache.delete(url)));
}

/** How long the basemap document may take before the stored copy stands in, and how long after a timeout the stored copy answers first. */
const TILEJSON_MS = 10_000, TILEJSON_DOWN_MS = 60_000;
let tileJsonDown = 0;

/** Reads the release's airspace tile index from cache or network, caching a fresh copy. Returns undefined when this build has no airspace release. */
async function loadAirspaceTiles(deps: PackDownloadDeps, cache: Cache, signal: AbortSignal): Promise<ReadonlySet<number> | undefined> {
  const indexUrl = airspaceIndexUrl(deps.origin);
  if (!indexUrl) return undefined;
  const parse = (value: unknown): ReadonlySet<number> => {
    if (!Array.isArray(value) || !value.every(item => typeof item === 'number' && Number.isInteger(item))) {
      throw new PackAssetError(`invalid ${indexUrl}`);
    }
    return new Set(value);
  };
  const key = assetKey(indexUrl);
  const stored = await cache.match(key);
  if (stored?.ok) {
    try { return parse(await stored.json()); } catch { /* corrupt cached copy: re-fetch */ }
  }
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await reach(deps, indexUrl, {}, signal);
      if (response.status === 404 || response.status === 204) {
        void response.body?.cancel().catch(() => {});
        throw new PackAssetError(`${response.status} ${indexUrl}`);
      }
      if (response.ok) {
        const keys = parse(await response.clone().json());
        await cache.put(key, response).catch(quota);
        return keys;
      }
      void response.body?.cancel().catch(() => {});
      if ((response.status < 500 && response.status !== 429) || attempt === ASSET_TRIES) throw new PackAssetError(`${response.status} ${indexUrl}`);
    } catch (error) {
      if (signal.aborted || attempt === ASSET_TRIES || error instanceof PackQuotaError || error instanceof PackAssetError) throw error;
    }
    await pause(BUSY_MS * 2 ** attempt, signal);
  }
}

/**
 * Lists the basemap, terrain, launch and font files `pack` needs that are not stored. `basemap` stores
 * all but the terrain, then the basemap document that names the tiles: small files from other hosts than
 * the forecasts', so it runs beside them. `terrain` stores the terrain and drops stored files no pack needs.
 */
async function planAssets(deps: PackDownloadDeps, pack: Pack, packs: readonly Pack[], signal: AbortSignal): Promise<{ count: number; basemap(step: () => void, signal: AbortSignal): Promise<void>; terrain(step: () => void): Promise<void>; prune(): Promise<void> }> {
  const cache = await deps.caches.open(ASSET_CACHE);
  let tileJson: { tiles: string[]; maxzoom?: number }, fresh = false;
  try {
    if ((deps.now ?? Date.now)() < tileJsonDown && await cache.match(VECTOR_TILEJSON_URL)) throw new Error('basemap down');
    const response = await deps.fetch(VECTOR_TILEJSON_URL, { ...FRESH, signal: AbortSignal.any([signal, AbortSignal.timeout(TILEJSON_MS)]) });
    if (!response.ok) throw new Error(`basemap ${response.status}`);
    tileJson = await response.json() as { tiles: string[] };
    fresh = true;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof DOMException && error.name === 'TimeoutError') tileJsonDown = (deps.now ?? Date.now)() + TILEJSON_DOWN_MS;
    const stored = await cache.match(VECTOR_TILEJSON_URL);
    if (!stored) throw error;
    tileJson = await stored.json() as { tiles: string[] };
  }
  const airspaceTiles = await loadAirspaceTiles(deps, cache, signal);
  // Stored under `assetKey`: a tile the device holds is not fetched again when the basemap host dates a new version.
  // This pack's files only: OpenFreeMap takes each area as its own download (pack-assets.ts). Other packs fetch theirs on their own turn.
  const needed = new Map(packAssets(pack.bounds, tileJson.tiles[0]!, deps.origin, airspaceTiles).map(asset => [assetKey(asset.url), asset]));
  // By key, the address each file is stored under: a build before keys stored tiles under their dated one, and they stay there.
  const stored = new Map((await cache.keys()).map(({ url }) => [assetKey(url), url]));
  const missing = [...needed].filter(([key]) => !stored.has(key));
  const download = (files: ReadonlyArray<[string, PackAsset]>, step: () => void, signal: AbortSignal) => pool(files, ASSET_LANES, signal, async ([key, asset], lane) => {
    const { url } = asset;
    // A host that fails once is asked again, and a file that stalls part way read again: one tile in two thousand must not fail the area.
    for (let attempt = 1; ; attempt++) {
      try {
        const response = await reach(deps, url, {}, lane);
        // Open-sea tiles and sparse font ranges legitimately answer 404 or 204; known-required static and index-listed assets must not.
        if (response.status === 404 || response.status === 204) {
          void response.body?.cancel().catch(() => {});
          if (!asset.required) break;
          throw new PackAssetError(`${response.status} ${url}`);
        }
        if (response.ok) { await cache.put(key, response).catch(quota); break; }
        void response.body?.cancel().catch(() => {});
        if ((response.status < 500 && response.status !== 429) || attempt === ASSET_TRIES) throw new PackAssetError(`${response.status} ${url}`);
      } catch (error) { if (lane.aborted || attempt === ASSET_TRIES || error instanceof PackQuotaError || error instanceof PackAssetError) throw error; }
      await pause(BUSY_MS * 2 ** attempt, lane);
    }
    step();
  });
  return {
    count: missing.length,
    async basemap(step, signal) {
      await download(missing.filter(([, asset]) => !isTerrain(asset.url)), step, signal);
      // Written after the tiles, so the stored document never names tiles that are not stored. The worker answers
      // with it only without a network; the map then overzooms from the deepest zoom every pack holds.
      const maxzoom = vectorZoom(packs, pack);
      if (fresh || tileJson.maxzoom !== maxzoom) await putTileJson(cache, tileJson, maxzoom).catch(quota);
    },
    async terrain(step) {
      await download(missing.filter(([, asset]) => isTerrain(asset.url)), step, signal);
    },
    async prune() {
      await dropAssets(cache, await deps.store.getAll('packs'), deps.origin, tileJson.tiles[0], airspaceTiles);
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
  /** Rewrites the pack's runs in one transaction, unless another tab deleted or moved the pack meanwhile; `patch` records how far the area is filled. */
  const save = async (builds: (current: readonly PackBuild[]) => readonly PackBuild[], patch: Pick<Pack, 'moved' | 'whole' | 'map' | 'airspaceTag' | 'siteVersion' | 'syncedAt' | 'checkedAt'> = {}) => {
    const tx = deps.store.transaction(['packs', 'meta'], 'readwrite'), store = tx.objectStore('packs');
    const [current, text] = await Promise.all([store.get(id), tx.objectStore('meta').get('withdrawn')]);
    signal.throwIfAborted();
    const next = current && builds(current.builds);
    const blocked = withdrawn(text);
    if (!current || !next || current.bounds.join() !== first.bounds.join() || JSON.stringify(current.detail) !== JSON.stringify(first.detail)
      || next.some(b => blocked.has(b.buildId))) throw new PackChangedError(`Pack ${id} changed`);
    pack = { ...current, builds: next, ...patch };
    await Promise.all([store.put(pack), tx.done]).catch(quota);
  };
  const { text, models } = await catalogOf(deps, signal);
  const wanted = packModels(models, pack.bounds);
  // A moved pack's runs lack the new area: each is planned again, and only its missing chunks download.
  const holds = async (model: string, buildId?: string): Promise<boolean> => {
    if (first.moved || !buildId) return false;
    const heldBuild = pack.builds.find(build => build.held && build.buildId === buildId && keptUntil(build) > now());
    if (!heldBuild || buildMissing(heldBuild)) return false;
    const cache = await deps.caches.open(buildCache(buildId));
    const stored = await cache.match(`${deps.api}/v1/models/${encodeURIComponent(model)}/latest?expand=manifest`);
    const resolved = await storedManifest(stored, buildId);
    if (!resolved) return false;
    const root = `${deps.api}/v1/models/${encodeURIComponent(model)}/runs/${encodeURIComponent(buildId)}`;
    const cachedUrls = new Set((await cache.keys()).map(({ url }) => url));
    const frames = plannedFrames(resolved, now()).map(frame => frame.id);
    for (const frame of frames) if (!cachedUrls.has(`${root}/data/${encodeURIComponent(frame)}`)) return false;
    if (resolved.mapData) {
      const layoutRes = await cache.match(`${root}/data-layout`);
      if (!layoutRes?.ok) return false;
      if (frames.length) {
        let layout: FrameLayout;
        try { layout = parseFrameLayout(new Uint8Array(await layoutRes.arrayBuffer())); } catch { return false; }
        const native = resolved.surfaces.find(surface => surface.kind === 'native')?.grid;
        const fine = resolved.surfaces.find(surface => surface.kind === 'fine')?.grid;
        if (native && fine) {
          const tiles = packTiles(layout, { native, fine }, pack.bounds, { detail: pack.detail });
          if (tiles.length) {
            const tileMissing = missingTileClasses(frames, packSpans(tiles), await storedTiles(deps.store, buildId));
            if (Object.keys(tileMissing).length) return false;
          }
        }
      }
    }
    const route = routePackUrls(root, resolved, pack, now());
    if (route.omitted.length) return false;
    for (const item of route.reads) {
      if (!cachedUrls.has(item.url) && !cachedUrls.has(item.url.replace('&version=2', ''))) return false;
    }
    return true;
  };
  const missing = (await Promise.all(wanted.map(async entry => await holds(entry.model, entry.latestBuildId) ? null : entry))).filter((entry): entry is CatalogEntry => entry !== null);
  const runs = await Promise.all(missing.map(entry => loadRun(deps, entry, signal)));
  const plans = (await Promise.all(runs.map(async run => {
    const plan = planRun(run, pack, now());
    // A lagging catalog may have sent us to a different run, already complete on this device.
    return plan && (run.entry.latestBuildId === plan.build.buildId || !await holds(run.entry.model, plan.build.buildId)) ? plan : null;
  }))).filter((plan): plan is BuildPlan => plan !== null);
  // Listed before the first chunk lands, so a sweep keeps what an interrupted download stored. The first run a model began stays
  // where it is, served, until a run of the model is whole: a download resumed on a newer run does not blank what the last one stored.
  await save(current => {
    // A begun run of a model that holds a whole one is never served nor resumed: it goes, so a refresh that stops twice does not store three runs.
    const kept = current.filter((build, index) => build.held || (!current.some(other => other.held && other.model === build.model && keptUntil(other) > now()) && current.findIndex(other => !other.held && other.model === build.model) === index));
    return [...kept, ...plans.map(plan => plan.build).filter(build => !kept.some(other => other.buildId === build.buildId))];
  });
  try {
    // The worker serves a begun run to a model with no whole one: it needs the catalog and each run's listing from the start.
    if (plans.length) await deps.store.put('meta', text, 'catalog').catch(quota);
    for (const plan of plans) await (await deps.caches.open(buildCache(plan.build.buildId))).put(plan.latestUrl, plan.latest.clone()).catch(quota);
    announce();
    const points = pack.points ?? [];
    // A basemap host that does not answer costs only the map under the forecasts: they download, then the failure is thrown.
    let basemapFailure: unknown;
    const assets = await planAssets(deps, pack, await deps.store.getAll('packs'), signal).catch((error: unknown) => { signal.throwIfAborted(); basemapFailure = error; return null; });
    let pointSteps = points.length * wanted.length, done = 0;
    const total = plans.reduce((sum, plan) => sum + plan.documents.length + plan.extras.length + plan.frames.length * plan.spans.length, (assets?.count ?? 0) + pointSteps);
    const step = () => { done++; onProgress({ done, total }); };
    onProgress({ done, total });
    // The basemap downloads beside the forecasts: its failure waits until they are stored, and theirs stops it.
    const beside = new AbortController();
    let pointsMissed = false, stale = false;
    const basemap = assets?.basemap(step, AbortSignal.any([signal, beside.signal])).then(() => undefined, (error: unknown) => error);
    const checkedPoints = new Set<string>(), unpromoted = new Set<string>();
    const hasFallback = (builds: readonly PackBuild[], model: string, excludeBuildId: string, at: number): boolean =>
      builds.some(build => build.model === model && build.buildId !== excludeBuildId && build.held && keptUntil(build) > at && !buildMissing(build));
    const fetchPoints = (build: PackBuild): Promise<boolean> =>
      downloadPoints(deps, build, points, signal, () => { if (pointSteps-- > 0) step(); }).catch((error: unknown) => {
        signal.throwIfAborted();
        if (error instanceof PackQuotaError) throw error;
        return false;
      });
    try {
      for (const plan of plans) {
        const buildMissingKeys = await downloadBuild(deps, plan, signal, step);
        const fallbackNow = hasFallback(pack.builds, plan.build.model, plan.build.buildId, now());
        let buildPointsMissed = false;
        if (points.length && (!fallbackNow || !buildMissingKeys)) {
          checkedPoints.add(plan.build.buildId);
          buildPointsMissed = !(await fetchPoints(plan.build));
          if (buildPointsMissed) pointsMissed = true;
        }
        const stagedMissing: PackBuildMissing | undefined = buildMissingKeys || buildPointsMissed
          ? { ...buildMissingKeys, ...(buildPointsMissed ? { points: points.map(pointKey) } : {}) }
          : undefined;
        // Promote once required hourly chunks and points pass; keep a complete eligible fallback active otherwise.
        await save(current => {
          const fallback = hasFallback(current, plan.build.model, plan.build.buildId, now());
          if (fallback && (buildMissingKeys || buildPointsMissed)) {
            unpromoted.add(plan.build.buildId);
            return [
              ...current.filter(build => build.buildId !== plan.build.buildId),
              { ...plan.build, held: false, ...(stagedMissing ? { missing: stagedMissing } : {}) }
            ];
          }
          return [
            ...current.filter(build => build.held ? build.buildId !== plan.build.buildId : build.model !== plan.build.model),
            { ...plan.build, held: true, heldAt: now(), ...(buildMissingKeys ? { missing: buildMissingKeys } : {}) }
          ];
        });
        announce();
      }
      // Every planned run is whole: the area is filled. Runs of models the pack no longer takes go; a model the catalog lists as unavailable keeps the run the device holds.
      const takes = (build: PackBuild) => wanted.some(entry => entry.model === build.model), kept = (build: PackBuild) => takes(build) || !models.some(entry => entry.model === build.model && entry.available);
      const markRetained = (build: PackBuild): PackBuild => {
        if (takes(build)) {
          if (!build.retained) return build;
          const { retained: _retained, ...fresh } = build;
          return fresh;
        }
        return build.held ? { ...build, retained: true } : build;
      };
      // A moved pack that keeps such a run stays moved: that run holds the old area, which it goes on serving (`covered`).
      stale = Boolean(first.moved) && (unpromoted.size > 0 || pack.builds.some(build => kept(build) && !takes(build) && build.held && keptUntil(build) > now()));
      await save(current => current.filter(kept).map(markRetained), { moved: stale });
      // The launches' forecasts, for every remaining held run the pack holds: a launch saved since the last sync joins here. Only a model's latest run can leave the pack short.
      for (const build of pack.builds) if (build.held && points.length && !checkedPoints.has(build.buildId)) pointsMissed = !(await fetchPoints(build)) && wanted.some(entry => entry.latestBuildId === build.buildId) || pointsMissed;
      while (pointSteps-- > 0) step();
      if (!assets) throw basemapFailure;
      const failure = await basemap;
      signal.throwIfAborted();
      if (failure) throw failure;
      await assets.terrain(step);
      signal.throwIfAborted();
    } catch (error) {
      beside.abort();
      // A full device is the failure to show, whichever download met it.
      const held = await basemap;
      throw held instanceof PackQuotaError && !signal.aborted ? held : error;
    }
    // A launch forecast that failed, a moved pack waiting on a model, an unpromoted replacement, or missing chunks/route blocks on a model's newest live build leaves the pack short of whole.
    const checked = now();
    const latestByModel = new Map<string, PackBuild>();
    for (const build of pack.builds) if (build.held && keptUntil(build) > checked) latestByModel.set(build.model, build);
    const incomplete = unpromoted.size > 0 || [...latestByModel.values()].some(build => buildMissing(build));
    const hasRetained = [...latestByModel.values()].some(build => Boolean(build.retained));
    await save(current => current, {
      whole: !pointsMissed && !stale && !incomplete,
      map: true,
      airspaceTag: AIRSPACE_TAG,
      siteVersion: SITE_TILES.version,
      checkedAt: checked,
      ...(hasRetained || unpromoted.size > 0 ? {} : { syncedAt: checked })
    });
    await assets.prune();
    const all = await sweepPackStore(deps.store, deps.caches, now());
    return all.find(item => item.id === id) ?? pack;
  } finally { announce(); }
}

/** Save launch details on the latest stored row. A new pack starts empty until sync fills it. */
export async function createPack(store: PackStore, area: Pick<Pack, 'name' | 'bounds'> & Partial<Pick<Pack, 'id' | 'detail' | 'points' | 'line' | 'launch'>>, now = Date.now()): Promise<Pack> {
  const tx = store.transaction('packs', 'readwrite'), id = area.id ?? crypto.randomUUID();
  const current = area.launch && await tx.store.get(id);
  const pack: Pack = current ? { ...current, launch: area.launch } : {
    ...area, id, detail: area.detail ?? [], points: area.points ?? [], createdAt: now, builds: [], whole: false, map: false
  };
  await Promise.all([tx.store.put(pack), tx.done]);
  return pack;
}

const vectorZoom = (packs: readonly Pack[], extra?: Pack) => Math.min(
  ...(extra ? [vectorMaxZoom(extra.bounds)] : []),
  ...packs.flatMap(item => item.id === extra?.id ? [] : [
    ...(packMap(item) ? [vectorMaxZoom(item.bounds)] : []),
    ...(item.moved && item.covered && item.builds.some(b => b.held) ? [vectorMaxZoom(item.covered)] : [])
  ])
);

const putTileJson = (cache: Cache, tileJson: { tiles?: string[]; maxzoom?: number }, maxzoom: number) =>
  cache.put(VECTOR_TILEJSON_URL, new Response(JSON.stringify({ ...tileJson, maxzoom }), { headers: { 'content-type': 'application/json', [REVALIDATE_HEADER]: '1' } }));

/**
 * Removes the pack `id`, and with `sweep` everything only it held. The sweep drops every run no pack lists, so beside a
 * download that is recording one it waits: the pack goes first, and the sweep, without an `id`, once the download ends.
 */
export async function deletePack(deps: Pick<PackDownloadDeps, 'store' | 'caches' | 'now' | 'origin'>, id?: string, sweep = true): Promise<void> {
  if (id) await deps.store.delete('packs', id);
  try {
    if (!sweep) return;
    const packs = await sweepPackStore(deps.store, deps.caches, (deps.now ?? Date.now)());
    // The map files only this pack needed go now, so its space is free at once; those other packs share stay.
    // A moved pack still draws from its old area's files until a sync fills the new one, so nothing goes while one waits.
    // Without the stored basemap document the tiles cannot be named. Either way, and if the browser refuses, the next sync drops them.
    const cache = packs.length ? await deps.caches.open(ASSET_CACHE) : undefined;
    const tileJson = await (await cache?.match(VECTOR_TILEJSON_URL))?.json().catch(() => undefined) as { tiles?: string[]; maxzoom?: number } | undefined;
    if (cache && tileJson) {
      const maxzoom = vectorZoom(packs);
      if (Number.isFinite(maxzoom) && tileJson.maxzoom !== maxzoom) await putTileJson(cache, tileJson, maxzoom).catch(() => {});
      const tiles = tileJson.tiles?.[0];
      await dropAssets(cache, packs, deps.origin, tiles).catch(() => {});
    }
  } finally { announce(); }
}
