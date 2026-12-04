import { boundsOverlap, type GeographicBounds } from '@av/contracts/geometry';
import { projectClientManifest } from '@av/contracts/manifest-client';
import { renderedFrames } from '@av/contracts/publication';
import { parseFrameLayout } from '@av/contracts/wind-data';
import { packSpans, packTiles, type PackSpan } from '@av/client/pack-plan';
import { packAssetUrls, PACK_VECTOR_MAX_ZOOM, VECTOR_TILEJSON_URL } from './pack-assets';
import { ASSET_CACHE, buildCache, PACK_CHANNEL, REVALIDATE_HEADER, storedTiles, sweepPackStore, writeTiles, type Pack, type PackBuild, type PackStore } from './pack-store';

/** Models a pack holds: the finest few that reach the area, and a global one behind them. */
const PACK_MODELS = 3;
/** Parallel requests to the API, and to the basemap host (OpenFreeMap asks for four at most). */
const API_LANES = 6, ASSET_LANES = 4;
/** Frames this long past still draw: the timeline opens on the current hour. */
const PAST_FRAME_MS = 3_600_000;
/** Stored bytes per raw chunk byte, measured over five models (docs/preview-performance.md). */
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
}

/** The device has no room for the pack. */
export class PackQuotaError extends Error { override name = 'PackQuotaError'; }

const isGlobal = (bounds: GeographicBounds | undefined): boolean => !bounds || bounds[2] - bounds[0] >= 359;

/** The models a pack of `bounds` holds, finest first: the `PACK_MODELS` finest that reach it, and the finest global model when none of those is global. */
export function packModels(catalog: readonly CatalogEntry[], bounds: GeographicBounds): CatalogEntry[] {
  const reach = catalog.filter(entry => entry.available && entry.latestBuildId && (isGlobal(entry.bounds) || boundsOverlap(entry.bounds, bounds)))
    .sort((a, b) => (a.nominalDxMeters ?? Infinity) - (b.nominalDxMeters ?? Infinity));
  const picked = reach.slice(0, PACK_MODELS), fallback = reach.find(entry => isGlobal(entry.bounds));
  return fallback && !picked.includes(fallback) ? [...picked, fallback] : picked;
}

async function pool<T>(items: readonly T[], lanes: number, signal: AbortSignal, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(lanes, items.length) }, async () => {
    while (next < items.length) { signal.throwIfAborted(); await work(items[next++]!); }
  }));
}

const quota = (error: unknown): never => { throw error instanceof DOMException && error.name === 'QuotaExceededError' ? new PackQuotaError('Storage is full') : error; };

interface BuildPlan {
  readonly build: PackBuild;
  readonly root: string;
  /** Responses the worker replays whole: the model's `latest`, the layout and each frame's descriptor. */
  readonly documents: readonly string[];
  readonly frames: readonly string[];
  readonly spans: readonly PackSpan[];
  readonly latest: Response;
  /** Raw chunk bytes of the whole run. */
  readonly rawBytes: number;
}

/** What holding `entry`'s current run for the pack takes, or null when the run has no map data inside it. */
async function planBuild(deps: Pick<PackDownloadDeps, 'api' | 'fetch' | 'now'>, entry: CatalogEntry, pack: Pick<Pack, 'bounds' | 'detail'>, signal: AbortSignal): Promise<BuildPlan | null> {
  const latestUrl = `${deps.api}/v1/models/${encodeURIComponent(entry.model)}/latest?expand=manifest`;
  const latest = await deps.fetch(latestUrl, { signal });
  if (!latest.ok) throw new Error(`latest ${latest.status}`);
  const { manifest } = projectClientManifest(((await latest.clone().json()) as { manifest: unknown }).manifest);
  const native = manifest.surfaces.find(surface => surface.kind === 'native')?.grid, fine = manifest.surfaces.find(surface => surface.kind === 'fine')?.grid;
  if (!native || !fine || !manifest.mapData) return null;
  const root = `${deps.api}/v1/models/${encodeURIComponent(entry.model)}/runs/${encodeURIComponent(manifest.buildId)}`;
  const layoutResponse = await deps.fetch(`${root}/data-layout`, { signal });
  if (!layoutResponse.ok) return null;
  const tiles = packTiles(parseFrameLayout(new Uint8Array(await layoutResponse.arrayBuffer())), { native, fine }, pack.bounds, { detail: pack.detail });
  if (!tiles.length) return null;
  const from = (deps.now ?? Date.now)() - PAST_FRAME_MS;
  const frames = renderedFrames(manifest).filter(frame => Date.parse(frame.validTime) >= from).map(frame => frame.id);
  if (!frames.length) return null;
  return {
    build: { model: entry.model, buildId: manifest.buildId, cycle: manifest.cycle, expiresAtMs: Date.parse(manifest.expiresAt), held: false },
    root, frames, spans: packSpans(tiles), latest,
    documents: [`${root}/data-layout`, ...frames.map(frame => `${root}/data/${encodeURIComponent(frame)}`)],
    rawBytes: tiles.reduce((sum, tile) => sum + tile.bytes, 0) * frames.length
  };
}

async function catalogOf(deps: Pick<PackDownloadDeps, 'api' | 'fetch'>, signal: AbortSignal): Promise<{ text: string; models: CatalogEntry[] }> {
  const response = await deps.fetch(`${deps.api}/v1/catalog`, { signal });
  if (!response.ok) throw new Error(`catalog ${response.status}`);
  const text = await response.text();
  return { text, models: (JSON.parse(text) as { models: CatalogEntry[] }).models };
}

/** Bytes the forecasts of a pack would store, before download. */
export async function estimateForecastBytes(deps: Pick<PackDownloadDeps, 'api' | 'fetch' | 'now'>, pack: Pick<Pack, 'bounds' | 'detail'>, signal: AbortSignal): Promise<number> {
  const plans = await Promise.all(packModels((await catalogOf(deps, signal)).models, pack.bounds).map(entry => planBuild(deps, entry, pack, signal).catch(() => null)));
  signal.throwIfAborted();
  return plans.reduce((sum, plan) => sum + (plan ? plan.rawBytes * STORED_RATIO : 0), 0);
}

const spanPath = (span: PackSpan): string => `${span.kind}/${span.first}${span.last > span.first ? `-${span.last}` : ''}`;

/** Stores every document and chunk of `plan` not yet stored. */
async function downloadBuild(deps: PackDownloadDeps, plan: BuildPlan, signal: AbortSignal, step: () => void): Promise<void> {
  const cache = await deps.caches.open(buildCache(plan.build.buildId));
  await cache.put(`${deps.api}/v1/models/${encodeURIComponent(plan.build.model)}/latest?expand=manifest`, plan.latest.clone()).catch(quota);
  const work: Array<() => Promise<void>> = plan.documents.map(url => async () => {
    if (await cache.match(url)) return;
    const response = await deps.fetch(url, { signal });
    if (!response.ok) throw new Error(`${response.status} ${url}`);
    await cache.put(url, response).catch(quota);
  });
  for (const frame of plan.frames) for (const span of plan.spans) work.push(async () => {
    const count = span.last - span.first + 1;
    if ((await storedTiles(deps.store, plan.build.buildId, frame, span.kind, span.first, span.last)).size === count) return;
    const response = await deps.fetch(`${plan.root}/data/${encodeURIComponent(frame)}/${spanPath(span)}`, { signal });
    // The run lacks these chunks; the map draws without them.
    if (response.status === 404) return;
    if (!response.ok) throw new Error(`${response.status} ${response.url}`);
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.length !== count * span.bytes) throw new Error(`Short span ${response.url}`);
    await writeTiles(deps.store, plan.build.buildId, frame, span.kind, span.first, bytes, span.bytes).catch(quota);
  });
  await pool(work, API_LANES, signal, async item => { await item(); step(); });
}

/** Stores the basemap, terrain, launch and font files of `packs` that are not yet stored, and drops stored files none of them needs. */
async function syncAssets(deps: PackDownloadDeps, packs: readonly Pack[], signal: AbortSignal, plan: (count: number) => void, step: () => void): Promise<void> {
  const cache = await deps.caches.open(ASSET_CACHE);
  let tileJson: { tiles: string[] };
  try {
    const response = await deps.fetch(VECTOR_TILEJSON_URL, { signal });
    if (!response.ok) throw new Error(`basemap ${response.status}`);
    tileJson = await response.json() as { tiles: string[] };
    // The worker answers with this copy only without a network; the map then overzooms the zooms a pack holds.
    await cache.put(VECTOR_TILEJSON_URL, new Response(JSON.stringify({ ...tileJson, maxzoom: PACK_VECTOR_MAX_ZOOM }), { headers: { 'content-type': 'application/json', [REVALIDATE_HEADER]: '1' } }));
  } catch (error) {
    signal.throwIfAborted();
    const stored = await cache.match(VECTOR_TILEJSON_URL);
    if (!stored) throw error;
    tileJson = await stored.json() as { tiles: string[] };
  }
  const needed = new Set(packs.flatMap(pack => packAssetUrls(pack.bounds, tileJson.tiles[0]!, deps.origin)));
  const stored = new Set((await cache.keys()).map(request => request.url));
  const missing = [...needed].filter(url => !stored.has(url));
  plan(missing.length);
  await pool(missing, ASSET_LANES, signal, async url => {
    const response = await deps.fetch(url, { signal });
    // A tile over open sea or a font range the host lacks is absent, not an error.
    if (response.ok) await cache.put(url, response).catch(quota);
    else if (response.status !== 404 && response.status !== 204) throw new Error(`${response.status} ${url}`);
    step();
  });
  for (const url of stored) if (!needed.has(url) && url !== VECTOR_TILEJSON_URL) await cache.delete(url);
}

const announce = (): void => { if (typeof BroadcastChannel === 'function') { const channel = new BroadcastChannel(PACK_CHANNEL); channel.postMessage('changed'); channel.close(); } };

/**
 * Brings the pack `id` up to date: downloads the current run of each of its models that it does
 * not hold, beside the run it holds; swaps each in once complete; then stores the basemap files.
 * A first download, a resumed one and a refresh are the same call. Chunks already stored are kept,
 * so an interrupted call costs only the request in flight.
 */
export async function syncPack(deps: PackDownloadDeps, id: string, signal: AbortSignal, onProgress: (progress: PackProgress) => void = () => {}): Promise<Pack> {
  const now = deps.now ?? Date.now;
  let pack = await deps.store.get('packs', id);
  if (!pack) throw new Error(`No pack ${id}`);
  const save = async (builds: readonly PackBuild[]) => { pack = { ...pack!, builds }; await deps.store.put('packs', pack).catch(quota); };
  const { text, models } = await catalogOf(deps, signal);
  const wanted = packModels(models, pack.bounds).filter(entry => !pack!.builds.some(build => build.held && build.buildId === entry.latestBuildId && build.expiresAtMs > now()));
  const plans = (await Promise.all(wanted.map(entry => planBuild(deps, entry, pack!, signal))))
    .filter((plan): plan is BuildPlan => plan !== null && !pack!.builds.some(build => build.held && build.buildId === plan.build.buildId));
  let done = 0, total = plans.reduce((sum, plan) => sum + plan.documents.length + plan.frames.length * plan.spans.length, 0);
  const step = () => { done++; onProgress({ done, total }); };
  onProgress({ done, total });
  // Listed before the first chunk lands, so a sweep keeps what an interrupted download stored.
  await save([...pack.builds.filter(build => build.held), ...plans.map(plan => plan.build)]);
  for (const plan of plans) {
    await downloadBuild(deps, plan, signal, step);
    // The new run replaces the model's older one in the same write that makes it servable.
    await save([...pack.builds.filter(build => build.model !== plan.build.model), { ...plan.build, held: true }]);
    await deps.store.put('meta', text, 'catalog');
    announce();
  }
  await syncAssets(deps, await deps.store.getAll('packs'), signal, count => { total += count; onProgress({ done, total }); }, step);
  await sweepPackStore(deps.store, deps.caches, now());
  announce();
  return pack;
}

/** Records a new pack; `syncPack` fills it. */
export async function createPack(store: PackStore, area: Pick<Pack, 'name' | 'bounds'> & Partial<Pick<Pack, 'id' | 'detail'>>, now = Date.now()): Promise<Pack> {
  const pack: Pack = { id: area.id ?? crypto.randomUUID(), name: area.name, bounds: area.bounds, detail: area.detail ?? [], createdAt: now, builds: [] };
  await store.put('packs', pack);
  return pack;
}

/** Removes the pack `id` and everything only it held. */
export async function deletePack(deps: Pick<PackDownloadDeps, 'store' | 'caches' | 'now'>, id: string): Promise<void> {
  await deps.store.delete('packs', id);
  await sweepPackStore(deps.store, deps.caches, (deps.now ?? Date.now)());
  // Files other packs share stay; the next sync drops the rest.
  if (!(await deps.store.count('packs'))) await deps.caches.delete(ASSET_CACHE);
  announce();
}
