import { TILE_FORMAT } from '@av/contracts/airspace';
import { frameChunkPath, frameLayoutPath, framePackPath, framePath, latestManifestPath, runPath, seriesPackPath, seriesPath } from '@av/contracts/paths';
import { projectClientManifest } from '@av/contracts/manifest-client';
import { renderedFrames } from '@av/contracts/publication';
import { parseFrameLayout, validFrameSpan, WIND_PACK_MAX_BYTES, type FrameLayout } from '@av/contracts/wind-data';
import { windSeriesLayoutSchema, type WindSeriesLayout } from '@av/contracts/wind-series';
import { seriesMatchesFrames, seriesRequest, seriesWindows, type SeriesRun } from '@av/client/series';
import { createStallTimeout, hourlyFrameCount, selectHostFrame } from '@av/client';
import { latestPointer, rollbackDecisions, type Rollback } from '@av/client/rollback';
import { batchFrameSpans, PACK_SPANS, packModels, packSpan, packSpans, packTiles, spanBytes, type CatalogEntry, type PackSpan } from '@av/client/pack-plan';
import { retryDelayMs, waitForRetry } from '@av/client/retry';
import { pool } from './pool';
import { downloadPoints } from './points';
import { boxRoutePackUrls, PAST_FRAME_MS, drop, hasValidRoutePack, routeKey, routePackUrls, routePackWork, type RoutePackPlanner, type RoutePackRead } from './route';
import { syncBuildXc } from './xc';
import { syncBuildLaunches } from './launches';
import { isTerrain, SEA_HEADER, VECTOR_TILEJSON_URL } from './sources';
import { decodeAirspaceParts } from '@av/client/route/airspace';
import { validateTerrarium } from '@av/client/terrain';
import { SITE_TILES } from '@av/client/site-version';
import { airspaceIndexUrl, packAssets, packAssetUrls, parseAirspaceIndex, terrainUrls, verifyTerrain, vectorMaxZoom, type PackAsset, type PackSite } from './assets';
import { DEVICE_HEADER, PACK_CHANNEL } from './reply';
import { ASSET_CACHE, assetKey, buildCache, buildMissing, fromApi, keptUntil, packAssetsCurrent, packBasemap, PackQuotaError, pointKey, quota, readPacks, REVALIDATE_HEADER, storedTiles, sweepPackStore, tileKey, trimPacks, withdrawn, writeFrame, type Pack, type PackBuild, type PackBuildMissing, type PackOptionalPending, type PackStore } from './store';

/**
 * Parallel requests to the API, beside the map's own: as many as the connection turns into throughput. It starts where
 * production answers a fresh download three times as fast as at six, and a connection that slows narrows it to six
 * (docs/research/offline-pack-sizing.md). The basemap host gets four: OpenFreeMap asks for no more.
 */
/** The planner's data takes few lanes beside the forecast's, which matter more. OpenFreeMap's terms allow an offline download four requests at a time (https://openfreemap.org/tos/). */
const API_LANES = { min: 6, start: 12, max: 16 }, EXTRA_LANES = 3, ASSET_LANES = 4, ASSET_TRIES = 3;

interface PackProgress { readonly done: number; readonly total: number }

export interface PackDownloadDeps extends PackSite {
  readonly api: string;
  readonly store: PackStore;
  readonly caches: CacheStorage;
  readonly fetch: typeof fetch;
  readonly now?: () => number;
  /** First retry backoff, `BUSY_MS` by default. */
  readonly busyMs?: number;
}

/** A map host's refusal of a file, which asking again will not change. */
class PackAssetError extends Error {}
const nowOf = (deps: { readonly now?: () => number }) => (deps.now ?? Date.now)();
const bytesOf = async (response: Response) => new Uint8Array(await response.arrayBuffer());
async function markPacks(store: PackStore, patch: (area: Pack) => Pack | undefined): Promise<void> {
  const tx = store.transaction('packs', 'readwrite');
  const areas = await tx.store.getAll();
  await Promise.all([tx.done, ...areas.map(area => { const next = patch(area); return next && tx.store.put(next); })]);
}

/** One model's current run as the API describes it: what a plan for any area starts from. */
export interface Run {
  readonly entry: CatalogEntry;
  /** Both the latest pointer and layout decoded from this build’s cache. */
  readonly cached?: boolean;
  readonly root: string;
  readonly latestUrl: string;
  readonly latest: Response;
  readonly manifest: ReturnType<typeof projectClientManifest>['manifest'];
  /** Null when the run publishes no map data. */
  readonly layout: FrameLayout | null;
}

export interface BuildPlan extends Run {
  readonly build: PackBuild;
  /** The validated layout used to plan these frames. */
  readonly layout: FrameLayout;
  /** Responses a run may lack: the route planner's packs for the grid blocks the area touches. */
  readonly extras: readonly RoutePackRead[];
  readonly rendered: readonly { id: string }[];
  readonly frames: readonly string[];
  readonly spans: readonly PackSpan[];
}

type ApiDeps = Pick<PackDownloadDeps, 'api' | 'fetch' | 'now' | 'busyMs'>;
/**
 * `no-store` reads past the worker (worker.ts): a refresh sees the run the API has now, and a chunk the
 * network failed to deliver is a failure, never the worker's 404 for a chunk the device lacks.
 */
const FRESH: RequestInit = { cache: 'no-store' };

/** A corrupt or mismatched device listing falls through to a fresh API read. */
async function storedManifest(response: Response | undefined, model: string, buildId: string | undefined) {
  if (!response?.ok) return;
  try {
    const body = await response.json() as { manifest: unknown; pointer: { latestBuildId: string } };
    if (latestPointer(body, model)?.latestBuildId !== buildId) return;
    const { manifest } = projectClientManifest(body.manifest);
    if (manifest.buildId === buildId) return manifest;
  } catch { /* refetch */ }
}

const readLayout = async (response: Response) => parseFrameLayout(await bytesOf(response));

function cachedLayout(response?: Response) {
  return response?.ok ? readLayout(response).catch(() => null) : null;
}

/** A failed repair of shared data must not leave a second area advertising the same gap as ready. */
function invalidateBuild(db: PackStore, buildId: string, affected = (_area: Pack) => true) {
  return markPacks(db, area => area.builds.some(b => b.verified && b.buildId === buildId) && affected(area)
    ? { ...area, whole: false, builds: area.builds.map(b => b.buildId === buildId ? { ...b, verified: false } : b) } : undefined).then(announce);
}

export async function loadRun(deps: EstimateDeps, entry: CatalogEntry, signal: AbortSignal, stored?: readonly Pack[]): Promise<Run> {
  const latestUrl = `${deps.api}${latestManifestPath(entry.model)}`;
  const cached = deps.caches && entry.latestBuildId ? await deps.caches.open(buildCache(entry.latestBuildId)) : null;
  let latest = await cached?.match(latestUrl);
  let manifest = await storedManifest(latest?.clone(), entry.model, entry.latestBuildId);
  const db = typeof deps.store === 'function' ? await deps.store() : deps.store;
  const listed = stored ?? (manifest && db ? await readPacks(db) : undefined);
  const match = (b: PackBuild) => b.model === entry.model && b.buildId === entry.latestBuildId;
  if (listed && !listed.some(p => p.builds.some(match))) manifest = undefined;
  const held = stored?.some(p => p.builds.some(b => b.held && match(b)));
  const reused = !!manifest;
  if (!latest || !manifest) {
    if (held) await invalidateBuild(db!, entry.latestBuildId!);
    latest = await ask(deps, latestUrl, signal);
    if (!latest.ok) throw new Error(`latest ${latest.status}`);
    const body = await latest.clone().json() as { manifest: unknown };
    const pointer = latestPointer(body, entry.model);
    if (!pointer) throw new Error('Invalid latest');
    manifest = projectClientManifest(body.manifest).manifest;
    if (!latest.headers.has(DEVICE_HEADER)) await recordWithdrawals(deps, [pointer]);
    if (db && withdrawn(await db.get('meta', 'withdrawn')).has(manifest.buildId)) throw new PackChangedError('Run withdrawn');
  }
  const root = `${deps.api}${runPath({ model: entry.model, buildId: manifest.buildId })}`;
  const run = { entry, root, latestUrl, latest, manifest };
  if (!manifest.mapData) return { ...run, layout: null };
  const layoutUrl = frameLayoutPath(root);
  if (cached && manifest.buildId === entry.latestBuildId) {
    const layout = await cachedLayout(await cached.match(layoutUrl));
    if (layout) return { ...run, layout, cached: reused };
  }
  const repairing = held && manifest.buildId === entry.latestBuildId;
  if (repairing && reused) await invalidateBuild(db!, manifest.buildId);
  const response = await ask(deps, layoutUrl, signal);
  // A run without a shared layout holds no map data to pack; any other failure is the network's.
  if (!response.ok && (repairing || response.status !== 404)) throw new Error(`layout ${response.status}`);
  return { ...run, layout: response.ok ? await readLayout(response) : null };
}

/** A pack holds the hourly map (`hourlyFrameCount`), not the less certain outlook a longer map goes on to. */
const packFrames = (manifest: Parameters<typeof hourlyFrameCount>[0]) => manifest.frames.slice(0, hourlyFrameCount(manifest));

function plannedFrames(allFrames: ReturnType<typeof renderedFrames>, at: number) {
  const upcoming = allFrames.filter(frame => Date.parse(frame.validTime) >= at - PAST_FRAME_MS);
  if (!upcoming.length) return [];
  const host = selectHostFrame(allFrames, at);
  return host && !upcoming.includes(host) ? [host, ...upcoming] : upcoming;
}

type TileMissingClass = Exclude<keyof PackBuildMissing, 'route' | 'points'>;
/** The planner already excludes masked cells. Every planned chunk, including each wind height, is required. */
function missingTileClasses(frames: readonly string[], spans: readonly PackSpan[], held: ReadonlySet<string>): Partial<Record<TileMissingClass, string[]>> {
  const result: Partial<Record<TileMissingClass, string[]>> = {};
  for (const { kind, first, last } of spans) {
    // packTiles names these fine, wind, lift-*, overview-* and field-*.
    const cls = kind.split('-')[0] as TileMissingClass;
    for (const frame of frames) for (let tile = first; tile <= last; tile++) {
      const key = tileKey(frame, kind, tile);
      if (!held.has(key)) (result[cls] ??= []).push(key);
    }
  }
  return result;
}
const surfaceGrid = (manifest: Run['manifest'], kind: 'native' | 'fine') => manifest.surfaces.find(surface => surface.kind === kind)?.grid;
function areaTiles(manifest: Run['manifest'], layout: FrameLayout | null, pack: Pick<Pack, 'bounds' | 'detail'>) {
  const native = surfaceGrid(manifest, 'native'), fine = surfaceGrid(manifest, 'fine');
  return native && fine && layout ? packTiles(layout, { native, fine }, pack.bounds, { detail: pack.detail }) : [];
}

/** What holding `run` for the pack takes, or null when the run has no map data inside it. */
export function planRun(run: Run, pack: Pick<Pack, 'bounds' | 'detail' | 'line'>, now: number, planRoute: RoutePackPlanner): BuildPlan | null {
  const { manifest, root, layout } = run;
  const tiles = areaTiles(manifest, layout, pack);
  const rendered = renderedFrames(manifest), shown = plannedFrames(packFrames(manifest), now);
  if (!layout || !tiles.length || !shown.length) return null;
  const frames = shown.map(frame => frame.id);
  const route = planRoute(root, manifest, pack, now);
  return {
    build: { model: run.entry.model, buildId: manifest.buildId, cycle: manifest.cycle, throughMs: Date.parse(shown.at(-1)!.validTime), held: false, ...(route.routeDays ? { routeDays: route.routeDays } : {}) },
    ...run, layout, frames, rendered, spans: packSpans(tiles),
    extras: route.reads
  };
}

async function recordWithdrawals(deps: EstimateDeps, rows: readonly Rollback[]) {
  if (!deps.store) return;
  const now = nowOf(deps);
  const changes = rows.flatMap(row => rollbackDecisions(row, now));
  if (!changes.length) return;
  const db = typeof deps.store === 'function' ? await deps.store() : deps.store;
  await trimPacks(db, now, changes, announce).catch(quota);
}

export async function catalogOf(deps: EstimateDeps, signal: AbortSignal): Promise<{ text: string; models: CatalogEntry[] }> {
  const response = await ask(deps, `${deps.api}/v1/catalog`, signal);
  if (!response.ok) throw new Error(`catalog ${response.status}`);
  const text = await response.text();
  const { models } = JSON.parse(text) as { models: CatalogEntry[] };
  if (!response.headers.has(DEVICE_HEADER)) await recordWithdrawals(deps, models.filter(m => m.available === true));
  return { text, models };
}

export type EstimateDeps = ApiDeps & {
  readonly caches?: CacheStorage;
  readonly store?: PackStore | (() => Promise<PackStore>);
};

async function packBytes(response: Response, expected: number): Promise<Uint8Array> {
  const bytes = await bytesOf(response);
  if (bytes.length !== expected) throw new Error(`Short pack ${response.url}`);
  return bytes;
}

/**
 * What one request to the series copy asks for: all the API allows. Its time is the storage read's wait, not its length:
 * production sent the same fresh chunks 1.7 times as fast two fine cells a request as one (docs/research/offline-pack-sizing.md).
 * The API holds a response only while the edge takes it, so sixteen lanes of these met no busy answer there; one that
 * does is asked again, then read frame by frame.
 */
const SERIES_BYTES = WIND_PACK_MAX_BYTES;
/** A busy API (503, 429) is asked again after this long, then four times as long, `BUSY_TRIES` times in all. */
const BUSY_MS = 400, BUSY_TRIES = 4;

const pause = (deps: ApiDeps, scale: number, signal: AbortSignal, retryAfter: string | null = null) => {
  const ms = (deps.busyMs ?? BUSY_MS) * scale;
  return waitForRetry(retryDelayMs(retryAfter, ms) + ms * Math.random(), signal);
};

/** A request that brings no byte for this long has stalled. */
const PACK_STALL_MS = 30_000;
const timedFetch = new WeakMap<ApiDeps, typeof fetch>();
/**
 * `fetch` that fails once the answer or its body stalls for `PACK_STALL_MS`: on a weak signal a request can hang for good,
 * and its download with it. A slow answer that keeps arriving is never cut.
 */
function reach(deps: ApiDeps, url: string, init: RequestInit, signal: AbortSignal): Promise<Response> {
  let load = timedFetch.get(deps);
  if (!load) {
    load = createStallTimeout({ stallMs: PACK_STALL_MS, maxMs: Infinity })(deps.fetch);
    timedFetch.set(deps, load);
  }
  return load(url, { ...init, signal });
}

/** Fetches from the API past the worker, asking again while it answers that it is busy. */
async function ask(deps: ApiDeps, url: string, signal: AbortSignal): Promise<Response> {
  for (let attempt = 1; ; attempt++) {
    const response = fromApi(await reach(deps, url, FRESH, signal));
    if ((response.status !== 503 && response.status !== 429) || attempt === BUSY_TRIES) return response;
    drop(response);
    await pause(deps, 4 ** (attempt - 1), signal, response.headers.get('retry-after'));
  }
}

/** Stores every document and chunk of `plan` not yet stored, returning any unresolved required chunk or route-block keys. */
async function downloadBuild(
  deps: PackDownloadDeps,
  plan: BuildPlan,
  signal: AbortSignal,
  step: () => void,
  planRoute: RoutePackPlanner
): Promise<PackBuildMissing | undefined> {
  const cache = await deps.caches.open(buildCache(plan.build.buildId)), { buildId } = plan.build;
  const work: Array<{ steps: number; run(signal: AbortSignal): Promise<void> }> = plan.frames.map(frame => ({ steps: 1, run: async lane => {
    const url = framePath(plan.root, frame);
    if (await cache.match(url)) return;
    const response = await ask(deps, url, lane);
    if (!response.ok) throw new Error(`${response.status} ${url}`);
    await cache.put(url, response).catch(quota);
  } }));
  // The planner's data: small stored objects, so it downloads beside the forecast hours, not ahead of them. A request
  // waits on its storage reads however many packs it names, so the packs of a day go as many together as the API takes.
  const { items: beside, missing: missingRoute, damaged: damagedRoute } = routePackWork(cache, plan.root, plan.manifest, plan.extras, (url, lane) => ask(deps, url, lane));
  /** Whether the API answered a chunk absent, and whether any chunk was stored: a run with chunks absent and none on the device is gone. */
  let absent = false;
  const held = await storedTiles(deps.store, buildId);
  const commit = (frame: string, spans: Parameters<typeof writeFrame>[3]) =>
    writeFrame(deps.store, buildId, frame, spans, held).catch(quota);
  /** Fetches and stores the chunks `first`…`last`; false when the API has none of them under that URL. */
  const store = async (frame: string, span: PackSpan, lane: AbortSignal): Promise<boolean> => {
    const response = await ask(deps, frameChunkPath(framePath(plan.root, frame), span.kind, span.first, span.last), lane);
    if (response.status === 404) { absent = true; return false; }
    if (!response.ok) throw new Error(`${response.status} ${response.url}`);
    const bytes = await packBytes(response, spanBytes(span));
    await commit(frame, [{ kind: span.kind, first: span.first, span: bytes, tileBytes: span.bytes }]);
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
  type Part = PackSpan & { steps?: number };
  const packs = (frame: string, spans: readonly Part[]): typeof work => batchFrameSpans(spans).map(batch => ({
    steps: batch.reduce((sum, span) => sum + (span.steps ?? 1), 0),
    run: async lane => {
      if (packed && batch.length > 1) {
        const response = await ask(deps, framePackPath(framePath(plan.root, frame), batch.map(packSpan)), lane);
        if (response.ok) {
          const all = await packBytes(response, batch.reduce((sum, span) => sum + spanBytes(span), 0));
          let offset = 0;
          await commit(frame, batch.map(span => ({ kind: span.kind, first: span.first, span: all.subarray(offset, offset += spanBytes(span)), tileBytes: span.bytes })));
          return;
        }
        if (response.status !== 404 && response.status !== 400) throw new Error(`${response.status} ${response.url}`);
        // `not-found` is the route itself; any other refusal is this frame's, which lacks a chunk.
        if (await response.json().then((problem: { title?: unknown }) => problem.title === 'not-found', () => false)) packed = false;
      }
      for (const span of batch) await single(frame, span, lane);
    }
  }));
  const lacks = (frame: string, kind: string, tile: number): boolean => !held.has(tileKey(frame, kind, tile));
  const needsTiles = plan.frames.some(frame => plan.spans.some(span => { for (let tile = span.first; tile <= span.last; tile++) if (lacks(frame, span.kind, tile)) return true; return false; }));
  if (!needsTiles) {
    if (plan.frames.length && plan.spans.length) work.push({ steps: plan.frames.length * plan.spans.length, run: async () => {} });
  } else {
    // A run with a series copy gives a chunk's forecast hours in one stored range: its kinds are read window by window,
    // and only what it lacks (native wind, or all of a run without a copy) frame by frame.
    // Asked once, without waiting on a busy API; any answer but a copy of these frames leaves the run to frame packs.
    const wanted = new Set(plan.frames);
    let series: WindSeriesLayout | undefined;
    try {
      const response = fromApi(await reach(deps, seriesPath(plan.root), FRESH, signal));
      if (response.ok) {
        const layout = windSeriesLayoutSchema.parse(await response.json());
        if (seriesMatchesFrames(layout, plan.rendered)) series = layout;
      } else drop(response);
    } catch { signal.throwIfAborted(); }
    const { kinds, frames: ids } = series ?? { kinds: [], frames: [] };
    interface Batch { at: number; steps: number; bytes: number; runs: SeriesRun[] }
    let copy = true;
    const timed: Array<typeof work[number] & { at: number }> = [], batches: Batch[] = [];
    // The largest cells first, each run then joining the first request of its window with room: a request fills, and neighbours stay one run.
    for (const spec of [...kinds].sort((a, b) => b.chunkBytes * b.window - a.chunkBytes * a.window)) {
      const { kind, chunkBytes } = spec, spans = plan.spans.filter(span => span.kind === kind && span.bytes === chunkBytes);
      if (!spans.length) continue;
      for (const window of seriesWindows(ids, spec, wanted)) {
        const { at, take, cellBytes: cell } = window;
        let free = 0;
        for (const span of spans) {
          let last: Batch | undefined;
          for (let tile = span.first; tile <= span.last; tile++) {
            if (!take.some(frame => lacks(frame, kind, tile))) continue;
            const fits = (batch: Batch) => batch.at === at && batch.bytes + cell <= SERIES_BYTES;
            // Each run must also be a legal frame span if the copy disappears.
            const joins = (batch: Batch) => {
              const run = batch.runs.at(-1);
              return run?.kind === kind && run.last + 1 === tile && validFrameSpan(run.first, tile);
            };
            last = last && fits(last) && joins(last) ? last : batches.find(batch => fits(batch) && (batch.runs.length < PACK_SPANS || joins(batch)));
            if (!last) batches.push(last = { at, steps: 0, bytes: 0, runs: [] });
            if (joins(last)) last.runs.at(-1)!.last = tile;
            else last.runs.push({ ...window, first: tile, last: tile });
            last.bytes += cell;
          }
          // A span's steps go with its last chunk.
          if (last) last.steps += take.length; else free += take.length;
        }
        if (free) timed.push({ at, steps: free, run: async () => {} });
      }
    }
    for (const { at, steps, runs } of batches) timed.push({ at, steps, run: async lane => {
      const request = copy && seriesRequest(runs);
      const response = request ? await ask(deps, seriesPackPath(plan.root, request.runs, 'frame'), lane) : null;
      if (request && response?.ok) {
        const all = await packBytes(response, request.bytes);
        // Each chunk is its bytes for every frame of its window in order: the wanted frames are stored, each under its own.
        const tiles: Parameters<typeof writeFrame>[3][number][] = [];
        let offset = 0;
        for (const run of runs) for (let tile = run.first; tile <= run.last; tile++) for (const frame of run.frames) {
          if (wanted.has(frame)) tiles.push({ kind: run.kind, first: tile, frame, tileBytes: run.bytes, span: all.subarray(offset, offset + run.bytes) });
          offset += run.bytes;
        }
        await commit('', tiles);
        return;
      }
      // The copy went or is not what its index says: these chunks, and those of every request after, frame by frame.
      // An API still busy after `ask`'s tries says nothing of the copy: only these chunks go frame by frame.
      drop(response);
      if (response?.status !== 503 && response?.status !== 429) copy = false;
      for (const frame of plan.frames) for (const item of packs(frame, runs.filter(run => run.take.includes(frame)))) await item.run(lane);
    } });
    const rest = plan.spans.filter(span => !kinds.some(kind => kind.kind === span.kind && kind.chunkBytes === span.bytes));
    for (const [at, { id: frame }] of plan.rendered.entries()) {
      if (!wanted.has(frame)) continue;
      const lacking: Part[] = [];
      let doneSpans = 0;
      for (const span of rest) {
        // Count a split span once, on its first missing part.
        let steps = 1;
        for (let tile = span.first; tile <= span.last;) {
          if (!lacks(frame, span.kind, tile)) { tile++; continue; }
          const first = tile++;
          while (tile <= span.last && lacks(frame, span.kind, tile)) tile++;
          lacking.push({ ...span, first, last: tile - 1, steps });
          steps = 0;
        }
        doneSpans += steps;
      }
      if (doneSpans) timed.push({ at, steps: doneSpans, run: async () => {} });
      for (const item of packs(frame, lacking)) timed.push({ at, ...item });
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
  // An evicted invalid route pack that was not replaced before stopping leaves every held area needing it incomplete and retryable.
  if (damagedRoute.size) await markPacks(deps.store, area => {
    const b = area.builds.find(x => x.buildId === buildId && x.held);
    const keys = b ? planRoute(plan.root, plan.manifest, area, nowOf(deps)).reads.map(routeKey).filter(k => damagedRoute.has(k)) : [];
    if (!keys.length) return;
    const route = [...new Set([...(b!.missing?.route ?? []), ...keys])];
    return { ...area, whole: false, builds: area.builds.map(x => x === b ? { ...x, missing: { ...x.missing, route } } : x) };
  }).catch(() => {});
  signal.throwIfAborted();
  if (failure) throw failure.error;
  // A run deleted under the download answers every chunk absent: never held, so the next sync asks the API again.
  if (absent && !held.size) throw new Error(`No chunk of ${buildId}`);
  const missing: Partial<Record<keyof PackBuildMissing, readonly string[]>> = missingTileClasses(plan.frames, plan.spans, held);
  if (missingRoute.size) missing.route = [...missingRoute];
  return Object.keys(missing).length ? missing : undefined;
}

/** An area or asset update still in progress needs the old generation until its replacement is complete. */
async function dropAssets(cache: Cache, packs: readonly Pack[], site: PackSite, tiles?: string, airspace?: ReadonlySet<number>) {
  if (!tiles || packs.some(pack => pack.covered || pack.moved || (packBasemap(pack) && !packAssetsCurrent(pack, site.airspaceTag)))) return;
  const needed = new Set(packs.flatMap(pack => packAssetUrls(pack.bounds, tiles, site, airspace)).map(assetKey));
  await Promise.all((await cache.keys()).map(({ url }) => needed.has(assetKey(url)) || url === VECTOR_TILEJSON_URL ? undefined : cache.delete(url)));
}

/** How long the basemap document may take before the stored copy stands in, and how long after a timeout the stored copy answers first. */
const TILEJSON_MS = 10_000, TILEJSON_DOWN_MS = 60_000;
let tileJsonDown = 0;

// A device failure (e.g. no canvas) cannot diagnose damaged terrain. Repeating that request cannot help.
async function validateAsset(key: string, response: Response | undefined) {
  if (response?.status !== 200) return false;
  if (!isTerrain(key)) {
    try {
      if (key.endsWith('.json')) return parseAirspaceIndex(await response.json());
      decodeAirspaceParts(await response.arrayBuffer());
      return true;
    }
    catch { return false; }
  }
  const blob = await response.blob().catch(() => null);
  try { return blob ? await validateTerrarium(blob) : false; }
  catch { throw new PackAssetError('Terrain unavailable'); }
}

/** Retry a failed host or interrupted read. Store only a validated file under its canonical key. */
async function fetchAsset(deps: PackDownloadDeps, cache: Cache, url: string, required: boolean, signal: AbortSignal,
  damaged?: Set<string>, cached?: Set<string>) {
  const key = assetKey(url);
  if (damaged && (!cached || cached.has(key))) {
    const stored = await cache.match(key, { ignoreVary: true });
    if (!stored) cached?.delete(key);
    else {
      if (stored.status === 204 && isTerrain(key) && stored.headers.get(SEA_HEADER) === '1') return null;
      const valid = await validateAsset(key, stored);
      if (valid) return valid;
      damaged.add(key);
    }
  }
  for (let attempt = 1; ; attempt++) {
    try {
      signal.throwIfAborted();
      if (attempt > 1) await pause(deps, 2 ** (attempt - 1), signal);
      // Workers may see a normal request even with no-store. Only a repair needs a distinct lookup key.
      const repair = damaged?.has(key);
      const bypass = repair || /\/(sites|airspace)\//.test(url);
      const response = fromApi(await reach(deps, repair ? `${url}?repair` : url, bypass ? FRESH : {}, signal));
      if (response.headers.has(DEVICE_HEADER)) { drop(response); throw new TypeError('Failed to fetch'); }
      if (response.ok && response.status !== 204) {
        const valid = !damaged || await validateAsset(key, response.clone());
        if (!valid) {
          damaged?.add(key);
          throw new Error(`invalid ${url}`);
        }
        signal.throwIfAborted();
        await cache.put(key, response).catch(quota);
        damaged?.delete(key);
        return valid;
      }
      drop(response);
      // Open-sea tiles and sparse font ranges can answer 404 or 204. A known bad tile still needs a replacement.
      if (!required && !repair && (response.status === 404 || response.status === 204)) return null;
      if ((response.status < 500 && response.status !== 429) || attempt === ASSET_TRIES) throw new PackAssetError(`${response.status} ${url}`);
    } catch (error) {
      if (signal.aborted || attempt === ASSET_TRIES || error instanceof PackQuotaError || error instanceof PackAssetError) {
        damaged?.add(key);
        throw error;
      }
    }
  }
}

/** Basemap files download beside forecasts. Terrain follows, checking even a held tile before counting it complete. */
async function planAssets(deps: PackDownloadDeps, pack: Pack, packs: readonly Pack[], signal: AbortSignal) {
  const cache = await deps.caches.open(ASSET_CACHE);
  let tileJson: { tiles: string[]; maxzoom?: number }, fresh = false;
  try {
    if (nowOf(deps) < tileJsonDown && await cache.match(VECTOR_TILEJSON_URL)) throw new Error('basemap down');
    const { fetch } = deps, response = await fetch(VECTOR_TILEJSON_URL, { ...FRESH, signal: AbortSignal.any([signal, AbortSignal.timeout(TILEJSON_MS)]) });
    if (!response.ok) throw new Error(`basemap ${response.status}`);
    tileJson = await response.json() as { tiles: string[] };
    fresh = true;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof DOMException && error.name === 'TimeoutError') tileJsonDown = nowOf(deps) + TILEJSON_DOWN_MS;
    const stored = await cache.match(VECTOR_TILEJSON_URL);
    if (!stored) throw error;
    tileJson = await stored.json() as { tiles: string[] };
  }
  const damaged = new Set<string>(), absent = new Set<string>();
  const invalidate = () => markPacks(deps.store, area => {
    const site = { origin: deps.origin, airspaceTag: area.airspaceTag ?? '' };
    if (packAssetUrls(area.bounds, tileJson.tiles[0]!, site).some(key => damaged.has(key))) return { ...area, whole: false, map: false };
  }).catch(quota);
  const index = airspaceIndexUrl(deps);
  const tiles = index && await fetchAsset(deps, cache, index, true, signal, damaged).catch(async (error: unknown) => {
    await invalidate();
    throw error;
  });
  const airspaceTiles = tiles instanceof Set ? tiles : undefined;
  // Older builds stored vector tiles under dated URLs. They stay there.
  const stored = new Set((await cache.keys()).map(({ url }) => assetKey(url)));
  const basemap: PackAsset[] = [], terrain: PackAsset[] = [];
  for (const asset of packAssets(pack.bounds, tileJson.tiles[0]!, deps, airspaceTiles)) {
    if (isTerrain(asset.url)) terrain.push(asset);
    else if (asset.airspace || !stored.has(assetKey(asset.url))) basemap.push(asset);
  }
  const download = async (files: PackAsset[], step: () => void, signal: AbortSignal) => {
    try {
      await pool(files, ASSET_LANES, signal, async ({ url, required, airspace }, lane) => {
        const valid = await fetchAsset(deps, cache, url, required, lane, isTerrain(url) || airspace ? damaged : undefined, stored);
        if (!valid && isTerrain(url)) absent.add(url);
        step();
      });
      if (absent.size) {
        await verifyTerrain(pack.bounds, cache, absent, stored, damaged, signal);
        if (damaged.size) throw new PackAssetError('Terrain unavailable');
      }
    } catch (error) {
      // A sparse reply can precede cancellation. Only a saved sea marker resolves it.
      if (absent.size) for (const url of terrainUrls(pack.bounds, true)) if (absent.has(url) && !stored.has(url)) damaged.add(url);
      throw error;
    } finally {
      // The pool has drained, even on cancellation. A failed repair affects every area still needing the same file.
      if (damaged.size) await invalidate();
    }
  };
  return {
    count: basemap.length + terrain.length,
    async basemap(step: () => void, signal: AbortSignal) {
      await download(basemap, step, signal);
      // Written after the tiles, so the stored document never names tiles that are not stored. The worker answers
      // with it only without a network; the map then overzooms from the deepest zoom every pack holds.
      const maxzoom = vectorZoom(packs, pack);
      if (fresh || tileJson.maxzoom !== maxzoom) await putTileJson(cache, tileJson, maxzoom).catch(quota);
    },
    terrain: (step: () => void) => download(terrain, step, signal),
    async prune() {
      await dropAssets(cache, await deps.store.getAll('packs'), deps, tileJson.tiles[0], airspaceTiles);
    }
  };
}

const announce = (): void => { if (typeof BroadcastChannel === 'function') { const channel = new BroadcastChannel(PACK_CHANNEL); channel.postMessage('changed'); channel.close(); } };

/** The pack was deleted, or its area changed, while it downloaded. */
class PackChangedError extends Error { override name = 'PackChangedError'; }

/** Shared top-up for XC and launches. Standalone launches need neither this inventory nor either reader. */
async function topUp(deps: PackDownloadDeps, pack: Pack, runs: Map<string, BuildPlan>, key: keyof PackOptionalPending, signal: AbortSignal) {
  const cleared = new Set<string>();
  const sync = key === 'xc' ? syncBuildXc : syncBuildLaunches;
  for (const { buildId, model, held, pendingOptional } of pack.builds) {
    const run = runs.get(model);
    if (!held || !pendingOptional?.[key] || run?.build.buildId !== buildId) continue;
    try {
      if (await sync({ cache: await deps.caches.open(buildCache(buildId)), assets: () => deps.caches.open(ASSET_CACHE), origin: deps.origin,
        root: run.root, manifest: run.manifest, bounds: pack.bounds, modelBounds: run.entry.bounds, ask: (url, lane) => ask(deps, url, lane) }, signal)) cleared.add(buildId);
    } catch { signal.throwIfAborted(); }
  }
  if (cleared.size) return (build: PackBuild): PackBuild => {
    if (!cleared.has(build.buildId)) return build;
    const { pendingOptional, ...rest } = build;
    const { [key]: _done, ...due } = pendingOptional ?? {};
    return Object.keys(due).length ? { ...rest, pendingOptional: due } : rest;
  };
}

async function syncPackWith(deps: PackDownloadDeps, id: string, signal: AbortSignal, onProgress: (progress: PackProgress) => void, planRoute: RoutePackPlanner, optional?: typeof topUp): Promise<Pack> {
  const now = deps.now ?? Date.now;
  const first = await deps.store.get('packs', id);
  if (!first) throw new PackChangedError(`No pack ${id}`);
  let pack = first;
  const required = new Set<string>();
  /** Only a usable plan for the model can replace a prior box or supply optional tiles. */
  const planned = new Map<string, BuildPlan>();
  /** Rewrites the pack's runs in one transaction, unless another tab deleted or moved the pack meanwhile; `patch` records how far the area is filled. */
  const save = async (builds: (current: readonly PackBuild[]) => readonly PackBuild[], patch: Pick<Pack, 'moved' | 'whole' | 'pointTopUp' | 'map' | 'airspaceTag' | 'airspaceFormat' | 'siteVersion' | 'syncedAt' | 'checkedAt'> = {}) => {
    const tx = deps.store.transaction(['packs', 'meta'], 'readwrite'), store = tx.objectStore('packs');
    const [current, text] = await Promise.all([store.get(id), tx.objectStore('meta').get('withdrawn')]);
    signal.throwIfAborted();
    const blocked = withdrawn(text);
    const next = current && builds(current.builds.filter(b => !blocked.has(b.buildId)));
    if (!current || !next || current.bounds.join() !== first.bounds.join() || JSON.stringify(current.detail) !== JSON.stringify(first.detail)
      || next.some(b => blocked.has(b.buildId)) || [...required].some(id => !next.some(b => b.buildId === id && b.held))) throw new PackChangedError(`Pack ${id} changed`);
    pack = { ...current, builds: next, ...patch };
    await Promise.all([store.put(pack), tx.done]).catch(quota);
  };
  const { text, models } = await catalogOf(deps, signal);
  const wanted = packModels(models, pack.bounds);
  // Use the same masked cells, heights, hours and route blocks for a held run as for a fresh download.
  const holds = async ({ build: { buildId, routeDays }, root, manifest, layout, frames, spans, extras }: BuildPlan): Promise<boolean> => {
    const prior = first.builds.find(b => b.buildId === buildId && b.held && keptUntil(b) > now());
    if (!prior || prior.previous || buildMissing(prior) || JSON.stringify(prior.routeDays) !== JSON.stringify(routeDays)) return false;
    const cache = await deps.caches.open(buildCache(buildId));
    const urls = new Set((await cache.keys()).map(({ url }) => url));
    const held = await storedTiles(deps.store, buildId);
    const missing = (parts: readonly PackSpan[]) => Object.keys(missingTileClasses(frames, parts, held)).length > 0;
    const shared = frames.some(frame => !urls.has(framePath(root, frame)));
    if (shared || missing(spans)) {
      await invalidateBuild(deps.store, buildId, area => shared || missing(packSpans(areaTiles(manifest, layout, area))));
      return false;
    }
    for (const item of extras) if (!await hasValidRoutePack(cache, manifest, item, signal)) return false;
    required.add(buildId);
    return true;
  };
  const stored = await readPacks(deps.store);
  const plans = (await Promise.all(wanted.map(async entry => {
    const run = await loadRun(deps, entry, signal, stored);
    const plan = planRun(run, first, now(), planRoute);
    if (!plan) return null;
    planned.set(entry.model, plan);
    return run.cached && !first.moved && await holds(plan) ? null : plan;
  }))).filter((plan): plan is BuildPlan => plan !== null);
  // A checked run with missing keys must stay incomplete if the repair is interrupted.
  const repairing = plans.some(plan => first.builds.some(build => build.held && build.buildId === plan.build.buildId));
  // Listed before the first chunk lands, so a sweep keeps what an interrupted download stored. The first run a model began stays
  // where it is, served, until a run of the model is whole: a download resumed on a newer run does not blank what the last one stored.
  await save(current => {
    // A begun run of a model that holds a whole one is never served nor resumed: it goes, so a refresh that stops twice does not store three runs.
    const kept = current.filter((build, index) => build.held || (!current.some(other => other.held && other.model === build.model && keptUntil(other) > now()) && current.findIndex(other => !other.held && other.model === build.model) === index));
    return [...kept, ...plans.map(plan => plan.build).filter(build => !kept.some(other => other.buildId === build.buildId))];
  }, repairing ? { whole: false } : {});
  try {
    // The worker serves a begun run to a model with no whole one: it needs the catalog and each run's listing from the start.
    if (plans.length) await deps.store.put('meta', text, 'catalog').catch(quota);
    for (const plan of plans) {
      const cache = await deps.caches.open(buildCache(plan.build.buildId));
      await cache.put(frameLayoutPath(plan.root), Response.json(plan.layout)).catch(quota);
      await cache.put(plan.latestUrl, plan.latest.clone()).catch(quota);
    }
    announce();
    const points = pack.points ?? [];
    // A basemap host that does not answer costs only the map under the forecasts: they download, then the failure is thrown.
    let basemapFailure: unknown;
    const assets = await planAssets(deps, pack, await deps.store.getAll('packs'), signal).catch((error: unknown) => { signal.throwIfAborted(); basemapFailure = error; return null; });
    let pointSteps = points.length * wanted.length, done = 0;
    // One step more for the launch tiles, fetched last: the bar ends once they are stored or left due.
    const total = plans.reduce((sum, plan) => sum + plan.frames.length + plan.extras.length + plan.frames.length * plan.spans.length, (assets?.count ?? 0) + pointSteps + 1);
    const step = () => { done++; onProgress({ done, total }); };
    onProgress({ done, total });
    // The basemap downloads beside the forecasts: its failure waits until they are stored, and theirs stops it.
    const beside = new AbortController();
    let retained = false, stale = false, unpromoted = false;
    let pointTopUp: boolean | undefined;
    const basemap = assets?.basemap(step, AbortSignal.any([signal, beside.signal])).then(() => undefined, (error: unknown) => error);
    const checkedPoints = new Set<string>();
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
        let missing = await downloadBuild(deps, plan, signal, step, planRoute);
        const fallbackNow = hasFallback(pack.builds, plan.build.model, plan.build.buildId, now());
        if (points.length && (!missing || !fallbackNow)) {
          checkedPoints.add(plan.build.buildId);
          if (!await fetchPoints(plan.build)) missing = { ...missing, points: points.map(pointKey) };
        }
        const staged = missing ? { ...plan.build, missing } : plan.build;
        // Promote once required hourly chunks and points pass; keep a complete eligible fallback active otherwise.
        await save(current => {
          if (!current.some(b => b.buildId === plan.build.buildId)) throw new PackChangedError(`Pack ${id} changed`);
          const fallback = hasFallback(current, plan.build.model, plan.build.buildId, now());
          if (fallback && missing) {
            unpromoted = true;
            return [
              ...current.filter(build => build.buildId !== plan.build.buildId),
              staged
            ];
          }
          required.add(plan.build.buildId);
          return [
            ...current.filter(build => build.held ? build.buildId !== plan.build.buildId : build.model !== plan.build.model),
            { ...staged, held: true, heldAt: now(), previous: first.moved ? false : undefined, pendingOptional: optional && { xc: true, launches: true } }
          ];
        });
        announce();
      }
      // Best-effort top-up for held builds whose optional XC tiles were not ready on an earlier sync.
      const clearXc = await optional?.(deps, pack, planned, 'xc', signal);
      // A catalog entry without a usable plan (e.g. differing frame layouts) cannot replace the previous box.
      const takes = (build: PackBuild) => planned.has(build.model);
      const kept = (build: PackBuild) => wanted.some(entry => entry.model === build.model) || !models.some(entry => entry.model === build.model && entry.available);
      const markRetained = (build: PackBuild): PackBuild => {
        if (!build.held) return build;
        const next = clearXc?.(build) ?? build;
        return { ...next, retained: !takes(build) || undefined, previous: build.previous ?? (first.moved || undefined) };
      };
      // A moved pack that keeps such a run stays moved: that run holds the old area, which it goes on serving (`covered`).
      retained = pack.builds.some(build => kept(build) && !takes(build) && build.held && keptUntil(build) > now());
      stale = Boolean(first.moved) && (!planned.size || unpromoted || retained);
      await save(current => current.filter(kept).map(markRetained), { moved: stale });
      // The launches' forecasts, for every remaining held run the pack holds: a launch saved since the last sync joins here. Only a model's latest run can leave the pack short.
      for (const build of pack.builds) {
        if (!build.held || !points.length || checkedPoints.has(build.buildId)) continue;
        if (!await fetchPoints(build) && wanted.some(entry => entry.latestBuildId === build.buildId)) pointTopUp = true;
      }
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
    const incomplete = pack.builds.some(b => (required.has(b.buildId) || (b.retained && keptUntil(b) > checked)) && buildMissing(b));
    await save(current => current.map(b => required.has(b.buildId) ? { ...b, verified: true } : b), {
      whole: !unpromoted && !pointTopUp && !stale && !incomplete,
      pointTopUp,
      map: true,
      airspaceTag: deps.airspaceTag,
      airspaceFormat: deps.airspaceTag ? TILE_FORMAT : undefined,
      siteVersion: SITE_TILES.version,
      checkedAt: checked,
      ...(retained || unpromoted || stale ? {} : { syncedAt: checked })
    });
    const swept = (await sweepPackStore(deps.store, deps.caches, now())).find(item => item.id === id) ?? pack;
    await assets.prune();
    // Launch tiles need the site tiles. Once the area is whole, stopping leaves only the optional files due.
    const clearLaunches = await optional?.(deps, swept, planned, 'launches', signal);
    step();
    if (!clearLaunches) return swept;
    await save(current => current.map(clearLaunches));
    return pack;
  } finally { announce(); }
}

/**
 * Downloads or refreshes an area, reusing stored chunks. Basemap files load alongside forecasts.
 * A replacement missing required chunks, route blocks or point forecasts keeps a complete fallback in service.
 */
export function syncPack(deps: PackDownloadDeps, id: string, signal: AbortSignal, onProgress: (progress: PackProgress) => void = () => {}): Promise<Pack> {
  return syncPackWith(deps, id, signal, onProgress, routePackUrls, topUp);
}

/** Standalone launch sync: uses box-only route planning and omits the optional syncs so `launches.html` drops route polyline sampling, `decodeXcTile` and `decodeLaunchTile`. */
export function syncLaunchPack(deps: PackDownloadDeps, id: string, signal: AbortSignal, onProgress: (progress: PackProgress) => void = () => {}): Promise<Pack> {
  return syncPackWith(deps, id, signal, onProgress, boxRoutePackUrls);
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
    ...(packBasemap(item) ? [vectorMaxZoom(item.bounds)] : []),
    ...(item.covered && item.builds.some(b => b.held) ? [vectorMaxZoom(item.covered)] : [])
  ])
);

const putTileJson = (cache: Cache, tileJson: { tiles?: string[]; maxzoom?: number }, maxzoom: number) =>
  cache.put(VECTOR_TILEJSON_URL, new Response(JSON.stringify({ ...tileJson, maxzoom }), { headers: { 'content-type': 'application/json', [REVALIDATE_HEADER]: '1' } }));

/**
 * Removes the pack `id`, and with `sweep` everything only it held. The sweep drops every run no pack lists, so beside a
 * download that is recording one it waits: the pack goes first, and the sweep, without an `id`, once the download ends.
 */
export async function deletePack(deps: Pick<PackDownloadDeps, 'store' | 'caches' | 'now' | keyof PackSite>, id?: string, sweep = true): Promise<void> {
  if (id) await deps.store.delete('packs', id);
  try {
    if (!sweep) return;
    const packs = await sweepPackStore(deps.store, deps.caches, nowOf(deps));
    // The map files only this pack needed go now, so its space is free at once; those other packs share stay.
    // A moved pack still draws from its old area's files until a sync fills the new one, so nothing goes while one waits.
    // Without the stored basemap document the tiles cannot be named. Either way, and if the browser refuses, the next sync drops them.
    const cache = packs.length ? await deps.caches.open(ASSET_CACHE) : undefined;
    const tileJson = await (await cache?.match(VECTOR_TILEJSON_URL))?.json().catch(() => undefined) as { tiles?: string[]; maxzoom?: number } | undefined;
    if (cache && tileJson) {
      const maxzoom = vectorZoom(packs);
      if (Number.isFinite(maxzoom) && tileJson.maxzoom !== maxzoom) await putTileJson(cache, tileJson, maxzoom).catch(() => {});
      const tiles = tileJson.tiles?.[0];
      await dropAssets(cache, packs, deps, tiles).catch(() => {});
    }
  } finally { announce(); }
}
