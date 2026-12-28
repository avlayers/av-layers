import { packModels, type CatalogEntry } from '@av/client/pack-plan';
import { catalogOf, loadRun, planRun, type BuildPlan, type EstimateDeps, type Run } from './pack-download';
import { ROUTE_STORED_RATIO, routePackUrls, summarizeRouteDays } from './pack-route';
import { buildCache, hasPoint, legacyRouteUrl, pointKey, storedTiles, tileKey, type Pack, type PackPoint, type RouteDays } from './pack-store';

/** Stored bytes per raw chunk byte, and mean stored bytes per frame of a point forecast (docs/preview-performance.md). */
const STORED_RATIO = 0.3;
export const POINT_FRAME_BYTES = 5_600;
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
  readonly builds: readonly BuildPlan['build'][];
  readonly routeDays?: RouteDays;
}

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
      return planRun(await run, pack, now(), routePackUrls);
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
          if (!cachedUrls || (!cachedUrls.has(extra.url) && !cachedUrls.has(legacyRouteUrl(extra.url)))) {
            route += extra.bytes * ROUTE_STORED_RATIO;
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
    const builds = plans.map(plan => plan.build);
    const routeDays = summarizeRouteDays(builds);
    const weather = tiles + route + points;
    return { weather, headroom: weather, tiles, route, points, builds, ...(routeDays ? { routeDays } : {}) };
  };
}
