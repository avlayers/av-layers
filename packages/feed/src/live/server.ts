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
const WIND_CACHE = { bytes: 24 * MB, entries: 512 };
/** Timeout of a request, including its time in the queue, ms. One that gets no bytes ends earlier (timeout.ts). */
const LONGEST_MS = 120_000;
/** Memory for map data, by the memory of the device in GB. */
function budgetFor(memory: number): number {
  if (memory <= 2) return 64 * MB;
  return memory <= 4 ? 112 * MB : 160 * MB;
}

interface ServerOptions {
  readonly baseUrl: string;
  readonly fetchImpl: typeof fetch;
  readonly now: () => number;
  /** GB. */
  readonly memory: number;
}
export function connectServer({ baseUrl, fetchImpl: outside, now, memory }: ServerOptions) {
  const budget = createPreparationBudget(budgetFor(memory), { foregroundReserveBytes: FREE_BYTES });
  const requests = createForecastRequestScheduler({
    fetchImpl: outside,
    budget,
    maxActive: MAX_REQUESTS,
    maxInFlightBytes: MAX_REQUESTS * MB,
    maxBackgroundActive: MAX_REQUESTS - FREE_REQUESTS,
    maxBackgroundBytes: (MAX_REQUESTS - FREE_REQUESTS) * MB
  });
  const { fetch: fetchImpl } = requests;
  const cache = new WindDataCache(WIND_CACHE.bytes, WIND_CACHE.entries, budget);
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
