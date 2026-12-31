import { ApiClient, AUTO_MODEL_ID, createForecastRequestScheduler, createPreparationBudget, createStallTimeout, MAX_REQUEST_MS, PointSeriesController, WindDataCache, type ForecastRequestSpec } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import { withoutPackWorker } from '../features/packs/pack-flag';
import { discoveryFetch } from '../platform/discovery';
import { DEVICE_HEADER, MISS_HEADER } from '@av/packs/reply';
import { GUST_CACHE_BYTES, GUST_CACHE_ENTRIES, MAP_CACHE_CAPACITY_BYTES, NUMERIC_CACHE_ENTRIES, preparationBudgetBytes, WIND_CACHE_CAPACITY_BYTES } from './memory-budget';

export const offlineFixture = import.meta.env.VITE_OFFLINE_FIXTURE === 'true';
export const apiBaseUrl = import.meta.env.AV_API_BASE ?? 'http://localhost:8787';
const fixtureModel = (import.meta.env.VITE_MODEL ?? 'gfs') as ModelId;
/** The offline fixture's model, or null when the app reads the API. */
export const fixture: ModelId | null = offlineFixture ? fixtureModel : null;

/** The model a page load opens: the URL's valid `model`, else the offline fixture model or Auto. */
export const initialModel = (queryModel: ModelId | null, offline = offlineFixture): ModelId => queryModel ?? (offline ? fixtureModel : AUTO_MODEL_ID);

/** Request scheduling, memory budget, API and caches: everything the app builds before the map. Loads before the map bundle. */
export function createServices() {
  const deviceMemory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const preparationBudget = createPreparationBudget(preparationBudgetBytes(deviceMemory), { foregroundReserveBytes: 24 * 1024 * 1024 });
  const maxActive = Number(import.meta.env.VITE_FORECAST_REQUESTS ?? 24);
  if (![16, 24, 32].includes(maxActive)) throw new Error('Invalid forecast request profile');
  const requestLimits = { maxActive, maxPrefetchActive: maxActive - 4 };
  const apiListeners = new Set<() => void>();
  const trackedFetch: typeof fetch = (input, init) => discoveryFetch(input, init).then(response => {
    if (response.ok && !response.headers.has(DEVICE_HEADER) && !response.headers.has(MISS_HEADER)) {
      for (const listener of apiListeners) listener();
    }
    return response;
  });
  const forecastScheduler = createForecastRequestScheduler({
    // Each discovery answer says whether the API or the device's stored copy gave it: the model chip shows which.
    fetchImpl: createStallTimeout()(trackedFetch),
    budget: preparationBudget, maxActive, maxBackgroundActive: requestLimits.maxPrefetchActive,
    maxInFlightBytes: maxActive * 1024 * 1024, maxBackgroundBytes: requestLimits.maxPrefetchActive * 1024 * 1024
  });
  const api = new ApiClient({ baseUrl: apiBaseUrl, fetchImpl: forecastScheduler.fetch, budget: preparationBudget, requestTimeoutMs: MAX_REQUEST_MS });
  const windCache = new WindDataCache(WIND_CACHE_CAPACITY_BYTES, NUMERIC_CACHE_ENTRIES, preparationBudget);
  const mapCache = new WindDataCache(MAP_CACHE_CAPACITY_BYTES, NUMERIC_CACHE_ENTRIES, preparationBudget);
  mapCache.shareFineWith(windCache, withoutPackWorker);
  const gustCache = new WindDataCache(GUST_CACHE_BYTES, GUST_CACHE_ENTRIES, preparationBudget);
  return {
    preparationBudget, requestLimits, forecastScheduler, api, windCache, mapCache, gustCache,
    /** Where lift and Field map-data loads read: the overlay's sources and the entry's early descriptor request share it. */
    mapSource: { baseUrl: apiBaseUrl, cache: mapCache, budget: preparationBudget, fetchImpl: forecastScheduler.fetch, request: (spec: ForecastRequestSpec) => forecastScheduler.request(spec), coalesceSpans: true },
    pointSeries: new PointSeriesController({ pointSeries: (build, point) => api.pointSeries(build, point, { visibility: true }) }),
    /** Calls `listener` after a live 2xx API response; returns an unsubscribe function. */
    onApiSuccess: (listener: () => void): (() => void) => { apiListeners.add(listener); return () => { apiListeners.delete(listener); }; },
    /** Empties the wind, map and launch gust chunk caches. */
    clearCaches: () => { windCache.clear(); mapCache.clear(); gustCache.clear(); }
  };
}
export type Services = ReturnType<typeof createServices>;
