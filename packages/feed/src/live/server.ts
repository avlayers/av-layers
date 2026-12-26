/** The connection to the forecast API: the number of simultaneous requests, and the memory for map data. */
import {
  ApiClient,
  createForecastRequestScheduler,
  createPreparationBudget,
  WindDataCache,
  type ForecastRequestSpec
} from '@av/client';

const MB = 1024 * 1024;
const MAX_REQUESTS = 24;
/** Requests and memory reserved for visible data. */
const FREE_REQUESTS = 4;
const FREE_BYTES = 24 * MB;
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

interface ServerOptions {
  readonly baseUrl: string;
  readonly fetchImpl: typeof fetch;
  readonly now: () => number;
  /** GB. */
  readonly memory: number;
}
export function connectServer({ baseUrl, fetchImpl: outside, now, memory }: ServerOptions) {
  const room = roomFor(memory);
  const budget = createPreparationBudget(room.all, { foregroundReserveBytes: FREE_BYTES });
  const requests = createForecastRequestScheduler({
    fetchImpl: outside,
    budget,
    maxActive: MAX_REQUESTS,
    maxInFlightBytes: MAX_REQUESTS * MB,
    maxBackgroundActive: MAX_REQUESTS - FREE_REQUESTS,
    maxBackgroundBytes: (MAX_REQUESTS - FREE_REQUESTS) * MB
  });
  const { fetch: fetchImpl } = requests;
  const cache = new WindDataCache(room.tiles, undefined, budget);
  return {
    api: new ApiClient({ baseUrl, fetchImpl, budget, now, requestTimeoutMs: LONGEST_MS }),
    /** For single requests. */
    source: { baseUrl, fetchImpl, now },
    /** For map tiles. */
    tiles: {
      baseUrl,
      cache,
      budget,
      fetchImpl,
      request: (spec: ForecastRequestSpec) => requests.request(spec),
      coalesceSpans: true
    },
    dispose() {
      requests.dispose();
      cache.clear();
    }
  };
}
