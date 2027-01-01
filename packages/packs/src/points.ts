import { latestManifestPath } from '@av/contracts/paths';
import { ForecastClient } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import { buildCache, fromApi, matchApiCache, PackQuotaError, storageFull, hasPoint, markPoint, writePoint, writeTiles, type PackBuild, type PackPoint, type PackStore, type PointRoute } from './store';

const POINT_URL = /\/runs\/[^/]+\/(sample|profile)\?/, DATA_URL = /\/runs\/[^/]+\/data\/([^/?]+)(?:\/([a-z0-9-]+)\/(\d+))?$/;

/**
 * Stores the point forecast of each of `points` for the held run `build`: the app's own point loader
 * runs over the whole forecast, and every response it reads is kept by frame, so the worker can
 * answer whichever pages the Windgram later asks for. The terrain chunks the loader reads under the
 * point are kept too. Returns whether every point is stored: one that fails is left for the next sync. A full device throws `PackQuotaError`.
 */
export async function downloadPoints(deps: { api: string; store: PackStore; caches: CacheStorage; fetch: typeof fetch; now?: () => number }, build: PackBuild, points: readonly PackPoint[], signal: AbortSignal, step: () => void): Promise<boolean> {
  const baseUrl = deps.api.replace(/\/+$/, ''), latestUrl = `${baseUrl}${latestManifestPath(build.model)}`;
  const cache = await deps.caches.open(buildCache(build.buildId)), latest = await matchApiCache(cache, latestUrl);
  if (!latest) return false;
  let whole = true;
  let writes: Promise<unknown>[] = [];
  const { fetch } = deps, api = new ForecastClient({
    baseUrl, ...(deps.now ? { now: deps.now } : {}),
    fetchImpl: async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === latestUrl) return latest.clone();
      // Past the worker, as every download reads (download.ts).
      const response = fromApi(await fetch(input, { ...init, cache: 'no-store' })), route = POINT_URL.exec(url)?.[1] as PointRoute | undefined, data = DATA_URL.exec(url);
      if (!response.ok || (!route && !data)) return response;
      // Read whole before the client sees it: the client aborts the request once it has read its own copy, and that cuts a copy still being read.
      const bytes = await response.arrayBuffer(), copy = () => new Response(bytes, response);
      if (route) {
        const query = new URL(url).searchParams, point = { lat: Number(query.get('lat')), lon: Number(query.get('lon')) };
        writes.push(copy().json().then((body: { frames: Array<{ id: string }> }) => writePoint(deps.store, build.buildId, route, point, body)));
      } else {
        const [, frame, kind, tile] = data!;
        writes.push(kind === undefined ? cache.put(url, copy())
          : writeTiles(deps.store, build.buildId, decodeURIComponent(frame!), kind, Number(tile), new Uint8Array(bytes.slice(0)), bytes.byteLength));
      }
      return copy();
    }
  });
  const pinned = await api.latest(build.model as ModelId, { signal });
  if (pinned.manifest.buildId !== build.buildId) return false;
  for (const point of points) {
    signal.throwIfAborted();
    if (!(await hasPoint(deps.store, build.buildId, point))) {
      const loader = api.pointSeries(pinned, point, { visibility: true });
      try {
        await loader.load('forecast', signal);
        await Promise.all(writes);
        await markPoint(deps.store, build.buildId, point);
      } catch (error) {
        signal.throwIfAborted();
        await Promise.allSettled(writes);
        if (storageFull(error)) throw new PackQuotaError('Storage is full');
        whole = false;
      }
      finally { loader.dispose(); writes = []; }
    }
    step();
  }
  return whole;
}
