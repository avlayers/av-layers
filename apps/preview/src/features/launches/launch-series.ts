import type { PointSeries, PointSeriesController } from '@av/client';
import type { PreparedBuild } from '../forecast/forecast-controller';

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
export function stageLaunchSeries(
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
