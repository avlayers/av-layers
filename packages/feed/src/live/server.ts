/** The connection to the forecast API: the number of simultaneous requests, and the memory for map data. */
import {
  ApiClient,
  ApiError,
  assertNotExpired,
  createForecastRequestScheduler,
  createPreparationBudget,
  launchTilePath,
  MAX_REQUEST_MS,
  readLaunchHours,
  readLaunchTile,
  WindDataCache,
  type PinnedBuild,
  type RequestDemand
} from '@av/client';
import { SITE_TILES } from '@av/client/site-version';
import { launchHoursPath, runPath } from '@av/contracts/paths';
import { MINUTE_MS } from '@av/air/math';
import { perObject } from '@av/air/cache';
import type { LaunchTile } from '@av/contracts/launch-file';

/** A map tile is optional. Give it two slow mobile round trips before yielding to the point routes. */
const LAUNCH_WAIT_MS = 1500;
const MB = 1024 * 1024;
/** Simultaneous requests, as many as the client allows. The first look at a map has about 50 small ones. */
const AT_ONCE = 32;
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
  /** Only a missing route or a structurally absent tile applies across hours. The request cache retries each pending hour. */
  readonly #availability = perObject<PinnedBuild, { retryAt: number; missing: Set<string> }>(() => ({
    retryAt: 0,
    missing: new Set()
  }));

  /** A failed optional read leaves the ordinary profile and sample requests in charge of this hour. */
  async launchHours(
    build: PinnedBuild,
    frame: string,
    x: number,
    y: number,
    signal: AbortSignal,
    priority: RequestDemand
  ) {
    const available = this.#availability(build);
    const tile = `${x}|${y}`;
    if (available.retryAt > this.now() || available.missing.has(tile)) return null;
    const { manifest } = build;
    const path = launchHoursPath(runPath(manifest), SITE_TILES.version, frame, x, y);
    try {
      assertNotExpired(manifest.expiresAt, this.now());
      const rows = await this.getJson(
        'launches',
        path,
        AbortSignal.any([signal, AbortSignal.timeout(LAUNCH_WAIT_MS)]),
        value => readLaunchHours(value, build, frame, SITE_TILES.version),
        priority
      );
      assertNotExpired(manifest.expiresAt, this.now());
      return rows;
    } catch (error) {
      /* A refused optional fetch yields to the point reader without restarting its deadline. */
      if (signal.aborted) throw error;
      if (error instanceof ApiError && error.status === 404) {
        if (error.code === 'no-launches') available.missing.add(tile);
        else if (error.code === 'not-found') available.retryAt = this.now() + MINUTE_MS;
      }
      return null;
    }
  }

  /** All hours of the launches of a tile. Undefined while the file is being published, null for a missing tile. */
  async launchTile(
    { manifest }: PinnedBuild,
    x: number,
    y: number,
    signal: AbortSignal,
    priority: RequestDemand
  ): Promise<LaunchTile | null | undefined> {
    const path = launchTilePath(runPath(manifest), x, y);
    try {
      return await this.get('launches', path, signal, 'application/octet-stream', readLaunchTile, priority);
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
  /* Leave space for one wide foreground hour even during a mobile comparison. */
  const wide = 4 * MB;
  const budget = createPreparationBudget(room.all, { foregroundReserveBytes: wide });
  const requests = createForecastRequestScheduler({ fetchImpl: outside, budget, maxActive: AT_ONCE });
  const { fetch: fetchImpl } = requests;
  const cache = new WindDataCache(room.tiles, undefined, budget);
  return {
    api: new ForecastClient({ baseUrl, fetchImpl, budget, now, requestTimeoutMs: MAX_REQUEST_MS }),
    /** Leave room for both neighbours before starting the mobile comparison. */
    get canCompare() {
      return cache.allocatedBytes <= wide && this.canPrime;
    },
    get canPrime() {
      return budget.canReserve(2 * wide, 'background');
    },
    /** For single requests. */
    source: { baseUrl, fetchImpl, now },
    /** For XC tiles and route estimates: preserves caller foreground/background priority and shares the budget. */
    xc: {
      baseUrl,
      budget,
      now,
      requestTimeoutMs: MAX_REQUEST_MS,
      request: requests.request,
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
      request: requests.request,
      coalesceSpans: true
    },
    dispose() {
      requests.dispose();
      cache.clear();
    }
  };
}
