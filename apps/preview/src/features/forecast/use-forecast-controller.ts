import {
  lateRun,
  rankCatalogModels,
  selectAutoFrame,
  type AutoForecastSelection,
  type ForecastClient,
  type GeoPoint
} from '@av/client';
import { locateSampleCell, withinGeographicBounds } from '@av/contracts/geometry';
import { MODEL_OPTIONS } from '@av/contracts/model-options';
import type { CatalogModelEntry, ModelId } from '@av/contracts/publication';
import { useEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  createForecastController,
  expiryMs,
  type ForecastApi,
  type ForecastBuildCandidate,
  type ForecastController,
  type ForecastState
} from './forecast-controller';

const USABLE_PROBE_STATUSES = new Set(['valid', 'no-usable-lift', 'not-evaluated', 'hazard']);

/**
 * Fallback for Auto on LaunchPage when `resolveAutoBuild` finds no map-horizon model covering `validTimeMs`.
 * Ranks covering catalog models by freshness and native spacing, then checks full `manifest.frames`
 * and native (`star-rating`) point coverage.
 */
async function resolvePointHorizonBuild(
  api: Pick<ForecastClient, 'catalog' | 'latest' | 'sample'>,
  options: {
    readonly lat: number;
    readonly lon: number;
    readonly validTimeMs: number;
    readonly now: () => number;
    readonly signal: AbortSignal;
  }
): Promise<AutoForecastSelection | null> {
  const { lat, lon, validTimeMs, now, signal } = options;
  let models: CatalogModelEntry[];
  try {
    models = await api.catalog({ signal });
    signal.throwIfAborted();
  } catch {
    signal.throwIfAborted();
    models = MODEL_OPTIONS.map(({ modelId }) => ({ model: modelId, available: true }));
  }
  const candidates = rankCatalogModels({ models, lat, lon, validTimeMs, nowMs: now(), clampTime: true });
  let bestLate: { selection: AutoForecastSelection; spacing: number } | null = null;
  let fallback: { selection: AutoForecastSelection; late: boolean; spacing: number } | null = null;
  for (const { model: { model, freshness }, spacing } of candidates) {
    if (freshness?.earliestValidTime && validTimeMs < Date.parse(freshness.earliestValidTime)) continue;
    signal.throwIfAborted();
    try {
      const build = await api.latest(model, { signal });
      signal.throwIfAborted();
      const checkNow = now();
      const expiresAtMs = expiryMs(build);
      if (expiresAtMs <= checkNow) continue;
      if (!withinGeographicBounds(lat, lon, build.manifest.descriptors.bounds)) continue;
      const frame = selectAutoFrame(build.manifest.frames, validTimeMs);
      if (!frame) continue;
      const native = build.manifest.surfaces.find(surface => surface.kind === 'native');
      if (!native || locateSampleCell(native.grid, lat, lon) === null) continue;
      const actualLate = lateRun(model, build.manifest.cycle, checkNow);
      const probeLayer = native.layers.includes('star-rating') ? 'star-rating' : native.layers[0];
      if (probeLayer) {
        let status: string | undefined;
        try {
          const sample = await api.sample(build, { lat, lon, layers: [probeLayer], frames: [frame.id], signal });
          status = sample.frames[0]?.layers[probeLayer]?.status;
        } catch {
          signal.throwIfAborted();
          if (expiresAtMs > now() && (!fallback || Number(actualLate) < Number(fallback.late) || (actualLate === fallback.late && spacing < fallback.spacing))) {
            fallback = { selection: { build, frame }, late: actualLate, spacing };
          }
          continue;
        }
        signal.throwIfAborted();
        if (expiresAtMs <= now()) continue;
        if (!status || !USABLE_PROBE_STATUSES.has(status)) continue;
      }
      const selection: AutoForecastSelection = { build, frame };
      if (!actualLate) return selection;
      if (!bestLate || spacing < bestLate.spacing) bestLate = { selection, spacing };
    } catch {
      signal.throwIfAborted();
    }
  }
  signal.throwIfAborted();
  return bestLate?.selection ?? fallback?.selection ?? null;
}

interface UseForecastControllerOptions {
  readonly api: ForecastApi;
  readonly now?: () => number;
  readonly enabled: boolean;
  readonly initial?: {
    readonly model?: ModelId;
    readonly run?: string | null;
    readonly requestedTime?: string | null;
  };
  readonly point: () => GeoPoint | null;
  readonly defaultTime?: (nowMs: number) => string | null;
  readonly readWithdrawals?: () => Promise<readonly (readonly [string, string | undefined])[] | undefined>;
  readonly prepareBuild?: (candidate: ForecastBuildCandidate, signal: AbortSignal) => Promise<'ok' | 'outside' | { readonly error: string | null }>;
}

interface UseForecastControllerResult {
  readonly controller: ForecastController;
  readonly state: ForecastState;
}

/** Thin Preact adapter over headless `createForecastController`. */
export function useForecastController(options: UseForecastControllerOptions): UseForecastControllerResult {
  const { api, now, enabled } = options;
  const pointRef = useRef(options.point);
  pointRef.current = options.point;
  const defaultTimeRef = useRef(options.defaultTime);
  defaultTimeRef.current = options.defaultTime;
  const readWithdrawalsRef = useRef(options.readWithdrawals);
  readWithdrawalsRef.current = options.readWithdrawals;
  const prepareBuildRef = useRef(options.prepareBuild);
  prepareBuildRef.current = options.prepareBuild;
  const initialRef = useRef(options.initial);

  const [, setTick] = useState(0);

  const controller = useMemo(() => createForecastController({
    api,
    now,
    initial: initialRef.current,
    fallbackAuto: resolvePointHorizonBuild,
    point: () => pointRef.current(),
    defaultTime: nowMs => defaultTimeRef.current?.(nowMs) ?? null,
    readWithdrawals: () => readWithdrawalsRef.current?.() ?? Promise.resolve(undefined),
    prepareBuild: (candidate, signal) =>
      prepareBuildRef.current ? prepareBuildRef.current(candidate, signal) : Promise.resolve('ok'),
    lifecycle: typeof window !== 'undefined' && typeof document !== 'undefined'
      ? {
          targets: [document, window],
          isHidden: () => document.hidden,
          isOnline: () => navigator.onLine !== false
        }
      : undefined
  }), [api, now]);

  useEffect(() => {
    controller.setPolling(enabled);
  }, [controller, enabled]);

  useEffect(() => {
    const unsubscribe = controller.subscribe(() => setTick(n => n + 1));
    return () => {
      unsubscribe();
      controller.dispose();
    };
  }, [controller]);

  return { controller, state: controller.getState() };
}
