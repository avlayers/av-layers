import type { Decision } from '@av/client/rollback';
import type { GeoPoint } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import {
  createForecastController,
  type FallbackAutoResolver,
  type ForecastApi,
  type ForecastBuildCandidate,
  type ForecastController,
  type ForecastState
} from './forecast-controller';

interface UseForecastControllerOptions {
  readonly api: ForecastApi;
  readonly now?: () => number;
  readonly enabled: boolean;
  readonly initial?: { readonly model?: ModelId; readonly run?: string | null; readonly requestedTime?: string | null };
  readonly point: () => GeoPoint | null;
  readonly defaultTime?: (nowMs: number) => string | null;
  readonly fallbackAuto?: FallbackAutoResolver;
  readonly readWithdrawals?: () => Promise<Iterable<Decision> | undefined> | undefined;
  readonly prepareBuild?: (candidate: ForecastBuildCandidate, signal: AbortSignal) => Promise<'ok' | 'outside' | { readonly error: string | null }>;
}

/** Thin Preact adapter over headless `createForecastController`. */
export function useForecastController(options: UseForecastControllerOptions): { readonly controller: ForecastController; readonly state: ForecastState } {
  const { api, now, enabled } = options;
  const optRef = useRef(options);
  optRef.current = options;
  const [, setTick] = useState(0);

  const controller = useMemo(() => createForecastController({
    api,
    now,
    initial: optRef.current.initial,
    point: () => optRef.current.point(),
    defaultTime: t => optRef.current.defaultTime?.(t) ?? null,
    fallbackAuto: optRef.current.fallbackAuto ? (p, o) => optRef.current.fallbackAuto!(p, o) : undefined,
    readWithdrawals: optRef.current.readWithdrawals ? () => optRef.current.readWithdrawals!() : undefined,
    prepareBuild: optRef.current.prepareBuild ? (c, s) => optRef.current.prepareBuild!(c, s) : undefined,
    lifecycle: { targets: [document, window], isHidden: () => document.hidden, isOnline: () => navigator.onLine !== false }
  }), [api, now]);

  const state = controller.getState();
  const stateRef = useRef(state);
  stateRef.current = state;

  useLayoutEffect(() => {
    const off = controller.subscribe(() => setTick(n => n + 1));
    if (controller.getState() !== stateRef.current) setTick(n => n + 1);
    return () => { off(); controller.dispose(); };
  }, [controller]);

  useEffect(() => { controller.setPolling(enabled); }, [controller, enabled]);

  return { controller, state };
}
