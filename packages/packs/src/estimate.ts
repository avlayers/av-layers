import { launchTileAt } from '@av/contracts/launch-file';
import { xcTileAddr } from '@av/contracts/xc-file';
import { launchTilePath } from '@av/client';
import { hasSiteTile } from '@av/client/site-inventory';
import { siteTileKey } from '@av/client/sites';
import { packModels, type CatalogEntry } from '@av/client/pack-plan';
import { catalogOf, loadRun, planRun, type BuildPlan, type EstimateDeps, type Run } from './download';
import { ROUTE_STORED_RATIO, routePackUrls, summarizeRouteDays } from './route';
import { pointFrameBytes, storedRatio } from './sizing';
import { buildCache, hasPoint, pointKey, storedTiles, tileKey, type Pack, type RouteDays } from './store';

/** Production upper-bound XC tile sizes (#1663): `xc/0/0/0` overview and each intersecting `xc/5/{x}/{y}` detail tile. */
const XC_OVERVIEW_BYTES = 250_000, XC_DETAIL_BYTES = 350_000;
/** A z8 launch tile of one run under a z6 site tile with launches, flat (docs/research/offline-pack-sizing.md (e)): the densest Alps tile takes 596 KB, most under 60 KB. */
const LAUNCH_TILE_EST_BYTES = 200_000;
/** How long an estimator trusts the catalog it read. */
const ESTIMATE_CATALOG_MS = 60_000;

/** Incremental forecast storage estimate for one pack: uncached tiles, route packs, points, XC tiles, and overlapping-run headroom. */
interface WeatherEstimate {
  /** Incremental forecast bytes to store now: `tiles + route + points + xc + launches`. */
  readonly weather: number;
  /** Overlapping-run headroom reserved while a refresh holds old and new runs side by side. */
  readonly headroom: number;
  readonly tiles: number;
  readonly route: number;
  readonly points: number;
  readonly xc: number;
  readonly launches: number;
  readonly builds: readonly BuildPlan['build'][];
  readonly routeDays?: RouteDays;
}

type EstimatePack = Pick<Pack, 'bounds' | 'detail'> & Partial<Pick<Pack, 'line' | 'points'>>;

/**
 * Estimates the incremental bytes the forecasts of an area would store, deduping tiles, route packs,
 * XC tiles, and point forecasts already held locally. It reads the catalog once a minute and each run once,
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
      return planRun(await run, pack, now(), routePackUrls);
    }))).filter((plan): plan is BuildPlan => plan !== null);
    signal.throwIfAborted();
    const db = typeof deps.store === 'function' ? await deps.store().catch(() => null) : (deps.store ?? null);
    const cacheNames = deps.caches ? new Set(await deps.caches.keys().catch(() => [] as string[])) : new Set<string>();
    const uniquePoints = pack.points ? [...new Map(pack.points.map(p => [pointKey(p), p])).values()] : [];
    const [west, south, east, north] = pack.bounds;
    const nw = xcTileAddr(north, west), se = xcTileAddr(south, east);
    const x0 = nw >> 8, y0 = nw & 255, y1 = se & 255, xCount = Math.min(32, west <= east ? (se >> 8) - x0 + 1 : 32 - x0 + (se >> 8) + 1);
    // z8 launch tiles of the area whose z6 site tile has launches: each z6 tile holds 4 x 4 of them.
    const sw = launchTileAt(south, west), ne = launchTileAt(north, east), launchTiles: Array<[number, number]> = [];
    for (let x = sw.x; x <= ne.x; x++) for (let y = ne.y; y <= sw.y; y++) if (hasSiteTile(siteTileKey(x >> 2, y >> 2))) launchTiles.push([x, y]);
    let tiles = 0, route = 0, points = 0, xc = 0, launches = 0;
    for (const plan of plans) {
      const { buildId } = plan.build;
      const held = db ? await storedTiles(db, buildId) : new Set<string>();
      for (const span of plan.spans) {
        let missing = 0;
        if (!held.size) missing = (span.last - span.first + 1) * plan.frames.length;
        else for (let tile = span.first; tile <= span.last; tile++) for (const frame of plan.frames) if (!held.has(tileKey(frame, span.kind, tile))) missing++;
        tiles += missing * span.bytes * storedRatio(span.kind);
      }
      const cacheName = buildCache(buildId);
      const cachedUrls = deps.caches && cacheNames.has(cacheName)
        ? new Set((await (await deps.caches.open(cacheName)).keys()).map(({ url }) => url))
        : undefined;
      for (const extra of plan.extras) {
        if (!cachedUrls?.has(extra.url)) {
          route += extra.bytes * ROUTE_STORED_RATIO;
        }
      }
      if (!cachedUrls?.has(`${plan.root}/xc/0/0/0`)) xc += XC_OVERVIEW_BYTES;
      for (let i = 0; i < xCount; i++) for (let y = y0; y <= y1; y++) {
        if (!cachedUrls?.has(`${plan.root}/xc/5/${(x0 + i) & 31}/${y}`)) xc += XC_DETAIL_BYTES;
      }
      for (const [x, y] of launchTiles) if (!cachedUrls?.has(launchTilePath(plan.root, x, y))) launches += LAUNCH_TILE_EST_BYTES;
      const perFrame = pointFrameBytes(plan.manifest.surfaces.find(surface => surface.kind === 'native')?.profiles?.levelCount);
      for (const point of uniquePoints) {
        if (!db || !(await hasPoint(db, buildId, point))) points += plan.pointFrames * perFrame;
      }
    }
    signal.throwIfAborted();
    const builds = plans.map(plan => plan.build);
    const routeDays = summarizeRouteDays(builds);
    const weather = tiles + route + points + xc + launches;
    return { weather, headroom: weather, tiles, route, points, xc, launches, builds, ...(routeDays ? { routeDays } : {}) };
  };
}
