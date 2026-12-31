/** The connection to the forecast API: the number of simultaneous requests, and the memory for map data. */
import {
  ApiClient,
  ApiError,
  createForecastRequestScheduler,
  createPreparationBudget,
  launchTilePath,
  readLaunchTile,
  WindDataCache,
  type ForecastRequestSpec,
  type PinnedBuild
} from '@av/client';
import { runPath } from '@av/contracts/paths';
import type { LaunchTile } from '@av/contracts/launch-file';

const MB = 1024 * 1024;
/** Simultaneous requests, as many as the client allows. The first look at a map has about 50 small ones. */
const AT_ONCE = 32;
/** Timeout of a request, including its time in the queue, ms. One that gets no bytes ends earlier (timeout.ts). */
const LONGEST_MS = 120_000;
interface Room {
  readonly all: number;
  /** The part of it for tiles. An hour of a wide view with two models takes 4 MB in 400 tiles. */
  readonly tiles: number;
}
/** Memory for map data, by the memory of the device in GB. */
function roomFor(memory: number): Room {
  if (memory <= 2) return { all: 64 * MB, tiles: 24 * MB };
  return { all: memory <= 4 ? 112 * MB : 160 * MB, tiles: 48 * MB };
}

/** The client of the forecast API, with the launch files. */
export class ForecastClient extends ApiClient {
  /** All hours of the launches of a tile. Undefined while the file is being published, null for a missing tile. */
  async launchTile(
    { manifest }: PinnedBuild,
    x: number,
    y: number,
    signal: AbortSignal
  ): Promise<LaunchTile | null | undefined> {
    const path = launchTilePath(runPath(manifest), x, y);
    try {
      return await this.get('launches', path, signal, 'application/octet-stream', readLaunchTile, 'foreground');
    } catch (error) {
      if (error instanceof ApiError && error.status === 404)
        return error.code === 'launches-not-ready' ? undefined : null;
      throw error;
    }
  }
}

interface ServerOptions {
  readonly baseUrl: string;
  readonly fetchImpl: typeof fetch;
  readonly now: () => number;
  /** GB. */
  readonly memory: number;
}
export function connectServer({ baseUrl, fetchImpl: outside, now, memory }: ServerOptions) {
  const room = roomFor(memory);
  const budget = createPreparationBudget(room.all);
  const requests = createForecastRequestScheduler({ fetchImpl: outside, budget, maxActive: AT_ONCE });
  const { fetch: fetchImpl } = requests;
  const cache = new WindDataCache(room.tiles, undefined, budget);
  return {
    api: new ForecastClient({ baseUrl, fetchImpl, budget, now, requestTimeoutMs: LONGEST_MS }),
    /** For single requests. */
    source: { baseUrl, fetchImpl, now },
    /** For XC tiles and route estimates: preserves caller foreground/background priority and shares the budget. */
    xc: {
      baseUrl,
      budget,
      now,
      requestTimeoutMs: LONGEST_MS,
      request: (spec: ForecastRequestSpec) => requests.request(spec),
      evictCache: () => {
        cache.evictUnreferenced();
      }
    },
    /** For map tiles. */
    tiles: {
      baseUrl,
      cache,
      budget,
      fetchImpl,
      /* the client asks for the ground of the winds in the background, but the marks wait for it */
      request: (spec: ForecastRequestSpec) => requests.request({ ...spec, priority: 'foreground' }),
      coalesceSpans: true
    },
    dispose() {
      requests.dispose();
      cache.clear();
    }
  };
}
