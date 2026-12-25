/** The one connection to the forecast API: how much is asked for at once, and how much is held. */
import {
  ApiClient,
  createForecastRequestScheduler,
  createPreparationBudget,
  WindDataCache,
  type ForecastRequestSpec
} from '@av/client';

const MB = 1024 * 1024;
const MOST_REQUESTS = 24;
/** Requests that are kept free for what is on the screen, and memory that is. */
const FREE_REQUESTS = 4;
const FREE_BYTES = 24 * MB;
const WIND_CACHE = { bytes: 24 * MB, entries: 512 };
/** Time for a request, which may wait behind others before it leaves, ms. */
const LONGEST_MS = 30_000;
/** Map data held at once, by the memory of the device in gigabytes. */
function budgetFor(memory: number): number {
  if (memory <= 2) return 64 * MB;
  return memory <= 4 ? 112 * MB : 160 * MB;
}

interface ServerOptions {
  readonly baseUrl: string;
  readonly fetchImpl: typeof fetch;
  readonly now: () => number;
  /** Gigabytes. */
  readonly memory: number;
}
export function connectServer({ baseUrl, fetchImpl: outside, now, memory }: ServerOptions) {
  const budget = createPreparationBudget(budgetFor(memory), { foregroundReserveBytes: FREE_BYTES });
  const requests = createForecastRequestScheduler({
    fetchImpl: outside,
    budget,
    maxActive: MOST_REQUESTS,
    maxInFlightBytes: MOST_REQUESTS * MB,
    maxBackgroundActive: MOST_REQUESTS - FREE_REQUESTS,
    maxBackgroundBytes: (MOST_REQUESTS - FREE_REQUESTS) * MB
  });
  const { fetch: fetchImpl } = requests;
  const cache = new WindDataCache(WIND_CACHE.bytes, WIND_CACHE.entries, budget);
  return {
    api: new ApiClient({ baseUrl, fetchImpl, budget, now, requestTimeoutMs: LONGEST_MS }),
    /** For single questions. */
    door: { baseUrl, fetchImpl, now },
    /** For the tiles of the map. */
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
