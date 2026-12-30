import { legacyRoutePackUrls } from '@av/contracts/paths';
import { xcTileAddr } from '@av/contracts/xc-file';
import { packModels, type CatalogEntry } from '@av/client/pack-plan';
import { catalogOf, loadRun, planRun, type BuildPlan, type EstimateDeps, type Run } from './pack-download';
import { ROUTE_STORED_RATIO, routePackUrls, summarizeRouteDays } from './pack-route';
import { buildCache, hasPoint, pointKey, storedTiles, tileKey, type Pack, type RouteDays } from './pack-store';

/** Stored bytes per raw chunk byte, and mean stored bytes per frame of a point forecast (docs/research/offline-pack-sizing.md). */
const STORED_RATIO = 0.3;
export const POINT_FRAME_BYTES = 5_600;
/** Production upper-bound XC tile sizes (#1663): `xc/0/0/0` overview and each intersecting `xc/5/{x}/{y}` detail tile. */
const XC_OVERVIEW_BYTES = 250_000, XC_DETAIL_BYTES = 350_000;
/** How long an estimator trusts the catalog it read. */
const ESTIMATE_CATALOG_MS = 60_000;

/** Incremental forecast storage estimate for one pack: uncached tiles, route packs, points, XC tiles, and overlapping-run headroom. */
interface WeatherEstimate {
  /** Incremental forecast bytes to store now: `tiles + route + points + xc`. */
  readonly weather: number;
  /** Overlapping-run headroom reserved while a refresh holds old and new runs side by side. */
  readonly headroom: number;
  readonly tiles: number;
  readonly route: number;
  readonly points: number;
  readonly xc: number;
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
    let tiles = 0, route = 0, points = 0, xc = 0;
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
      const cacheName = buildCache(buildId);
      const cachedUrls = deps.caches && cacheNames.has(cacheName)
        ? new Set((await (await deps.caches.open(cacheName)).keys()).map(({ url }) => url))
        : undefined;
      for (const extra of plan.extras) {
        if (!cachedUrls || (!cachedUrls.has(extra.url) && !legacyRoutePackUrls(extra.url).some(key => cachedUrls.has(key)))) {
          route += extra.bytes * ROUTE_STORED_RATIO;
        }
      }
      if (!cachedUrls?.has(`${plan.root}/xc/0/0/0`)) xc += XC_OVERVIEW_BYTES;
      for (let i = 0; i < xCount; i++) for (let y = y0; y <= y1; y++) {
        if (!cachedUrls?.has(`${plan.root}/xc/5/${(x0 + i) & 31}/${y}`)) xc += XC_DETAIL_BYTES;
      }
      for (const point of uniquePoints) {
        if (!db || !(await hasPoint(db, buildId, point))) points += plan.pointFrames * POINT_FRAME_BYTES;
      }
    }
    signal.throwIfAborted();
    const builds = plans.map(plan => plan.build);
    const routeDays = summarizeRouteDays(builds);
    const weather = tiles + route + points + xc;
    return { weather, headroom: weather, tiles, route, points, xc, builds, ...(routeDays ? { routeDays } : {}) };
  };
}
