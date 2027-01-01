import { signal } from '@preact/signals';
import { drawableFrames, PointSeriesController, type ApiClient, type GeoPoint, type PinnedBuild, type PointHorizon, type PointSeries } from '@av/client';
import type { ForecastBuildCandidate, PreparedBuild } from '../forecast/forecast-controller';

/** Both surfaces can return data at the other's mask edge. */
function outsideDomain(series: PointSeries) {
  return series.frames.length > 0 && series.frames.every(frame => {
    const layers = Object.values(frame.layers);
    return (layers.length > 0 || !!frame.profile) && (!frame.profile || frame.profile.status === 'outside-domain')
      && layers.every(layer => layer.status === 'outside-domain');
  });
}

interface Stream {
  onProgress(series: PointSeries, totalFrames: number, loading: boolean): void;
  onError(message: string): void;
}

/** Buffer progress while the forecast checks expiry and device withdrawals. Only the winning
 * request takes ownership of the loader, even if its stream finished before validation. */
function stageLaunchSeries(
  ctrl: PointSeriesController, horizon: 'day' | 'forecast', frameId: string, signal: AbortSignal, activate: () => Stream
): Promise<PreparedBuild> {
  return new Promise(resolve => {
    let latest: Parameters<Stream['onProgress']> | undefined;
    let stream: Stream | undefined, error: string | undefined;
    let disposed = false, outside = false;
    const discard = () => {
      if (disposed || stream) return;
      disposed = true;
      signal.removeEventListener('abort', discard);
      ctrl.dispose();
      resolve(outside ? 'outside' : { error: error ?? null });
    };
    if (signal.aborted) { discard(); return; }
    signal.addEventListener('abort', discard, { once: true });
    const candidate: PreparedBuild = {
      commit() {
        if (disposed || !latest || error !== undefined) return { error: error ?? null };
        signal.removeEventListener('abort', discard);
        stream = activate();
        stream.onProgress(...latest);
        latest = undefined;
        return 'ok';
      }
    };
    void ctrl.load(horizon, frameId, {
      onLoading() {},
      onProgress(...args) {
        if (disposed) return;
        if (stream) { stream.onProgress(...args); return; }
        if (outsideDomain(args[0])) {
          if (!args[2]) { outside = true; discard(); }
          return;
        }
        latest = args;
        resolve(candidate);
      },
      onError(message) {
        if (disposed) return;
        if (stream) { stream.onError(message); return; }
        error = message;
        if (!latest) discard();
      }
    }).then(() => {
      if (!latest) discard();
    }, discard);
  });
}

export function hasMapFrame(build: PinnedBuild | null, frameId: string | null) {
  return !!build && !!frameId && drawableFrames(build).some(frame => frame.id === frameId);
}

interface Snapshot {
  readonly build: PinnedBuild;
  readonly point: GeoPoint;
  readonly series: PointSeries;
  readonly totalFrames: number;
  readonly loading: boolean;
  readonly error: string | null;
}

interface Load {
  readonly controller: PointSeriesController;
  readonly horizon: PointHorizon;
}

/** A prepared build can replace the displayed stream only after the forecast controller approves it.
 * A switch may interrupt the load while keeping the last usable snapshot for a failed switch. */
export function createLaunchSeries(api: Pick<ApiClient, 'pointSeries'>) {
  const snapshot = signal<Snapshot | null>(null);
  let active: Load | null = null;
  let preparing: AbortController | null = null;

  function release() {
    const previous = active;
    active = null;
    previous?.controller.dispose();
  }

  function reset() {
    preparing?.abort();
    preparing = null;
    release();
    snapshot.value = null;
  }

  function interrupt() {
    const last = snapshot.peek();
    if (!last || (!last.loading && last.error === null)) return;
    release();
    snapshot.value = { ...last, loading: false, error: null };
  }

  function open(build: PinnedBuild, point: GeoPoint) {
    const controller = new PointSeriesController(api);
    controller.open(build, point);
    return controller;
  }

  // Every load, including an extension on the same controller, has its own publication rights.
  function publish(load: Load, build: PinnedBuild, point: GeoPoint): Stream {
    active = load;
    return {
      onProgress(series, totalFrames, loading) {
        if (active === load) snapshot.value = { build, point, series, totalFrames, loading, error: null };
      },
      onError(error) {
        const last = snapshot.peek();
        if (active === load && last) snapshot.value = { ...last, loading: false, error };
      }
    };
  }

  function prepare({ build, frameId }: Pick<ForecastBuildCandidate, 'build' | 'frameId'>, point: GeoPoint | null, request: AbortSignal): Promise<PreparedBuild> {
    preparing?.abort();
    if (!point || !frameId || request.aborted) return Promise.resolve({ error: null });
    preparing = new AbortController();
    const stop = AbortSignal.any([request, preparing.signal]);
    const horizon = hasMapFrame(build, frameId) ? 'day' : 'forecast';
    const controller = open(build, point);
    return stageLaunchSeries(controller, horizon, frameId, stop, () => {
      preparing = null;
      release();
      return publish({ controller, horizon }, build, point);
    });
  }

  function load(frameId: string | null, horizon: PointHorizon, retry = false) {
    const last = snapshot.peek();
    if (!last || (!retry && (last.error !== null || active?.horizon === 'forecast'))) return;
    const controller = active?.controller ?? open(last.build, last.point);
    const callbacks = publish({ controller, horizon }, last.build, last.point);
    snapshot.value = { ...last, loading: true, error: null };
    void controller.load(horizon, frameId ?? controller.frameId, { ...callbacks, onLoading() {} });
  }

  return {
    get snapshot() { return snapshot.value; },
    prepare, reset, interrupt,
    expire() { release(); snapshot.value = null; },
    follow(frameId: string | null) { active?.controller.followMapFrame(frameId); },
    extend(frameId: string | null) { load(frameId, 'forecast'); },
    retry(frameId: string | null) { load(frameId, 'forecast', true); },
    resume(frameId: string | null) {
      if (active) return;
      const last = snapshot.peek();
      if (last) load(frameId, hasMapFrame(last.build, frameId) ? 'day' : 'forecast');
    }
  };
}
