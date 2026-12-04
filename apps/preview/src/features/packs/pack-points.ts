import { ApiClient } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import { buildCache, hasPoint, markPoint, writePoint, type PackBuild, type PackPoint, type PackStore, type PointRoute } from './pack-store';

const POINT_URL = /\/runs\/[^/]+\/(sample|profile)\?/;

/**
 * Stores the point forecast of each of `points` for the held run `build`: the app's own point loader
 * runs over the whole forecast, and every response it reads is kept by frame, so the worker can
 * answer whichever pages the Windgram later asks for. A point that fails is left for the next sync.
 */
export async function downloadPoints(deps: { api: string; store: PackStore; caches: CacheStorage; fetch: typeof fetch; now?: () => number }, build: PackBuild, points: readonly PackPoint[], signal: AbortSignal, step: () => void): Promise<void> {
  const latestUrl = `${deps.api}/v1/models/${encodeURIComponent(build.model)}/latest?expand=manifest`;
  const latest = await (await deps.caches.open(buildCache(build.buildId))).match(latestUrl);
  if (!latest) return;
  let writes: Promise<void>[] = [];
  const api = new ApiClient({
    baseUrl: deps.api, ...(deps.now ? { now: deps.now } : {}),
    fetchImpl: async (input, init) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === latestUrl) return latest.clone();
      const response = await deps.fetch(input, init), route = POINT_URL.exec(url)?.[1] as PointRoute | undefined;
      if (route && response.ok) {
        const query = new URL(url).searchParams, point = { lat: Number(query.get('lat')), lon: Number(query.get('lon')) };
        writes.push(response.clone().json().then((body: { frames: Array<{ id: string }> }) => writePoint(deps.store, build.buildId, route, point, body)));
      }
      return response;
    }
  });
  const pinned = await api.latest(build.model as ModelId, { signal });
  for (const point of points) {
    signal.throwIfAborted();
    if (!(await hasPoint(deps.store, build.buildId, point))) {
      const loader = api.pointSeries(pinned, point);
      try {
        await loader.load('forecast', signal);
        await Promise.all(writes);
        await markPoint(deps.store, build.buildId, point);
      } catch { signal.throwIfAborted(); await Promise.allSettled(writes); }
      finally { loader.dispose(); writes = []; }
    }
    step();
  }
}
