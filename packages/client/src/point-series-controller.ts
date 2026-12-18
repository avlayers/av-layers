import type { ApiClient } from './client-api.ts';
import { pointSeriesSelection } from './client-point.ts';
import type { GeoPoint, PinnedBuild, PointHorizon, PointSeries, PointSeriesLoader } from './client-types.ts';

export interface PointSeriesContext {
  readonly build: PinnedBuild;
  readonly point: Readonly<GeoPoint>;
}

interface PointSeriesView {
  onLoading(): void;
  onProgress(series: PointSeries, totalFrames: number, loading: boolean): void;
  onError(message: string): void;
  canRender?(): boolean;
  prepare?(): Promise<void>;
}

function selectPointFrame(frames: readonly string[], preferred: string | null, fallback: string | null): string | null {
  if (preferred !== null && frames.includes(preferred)) return preferred;
  if (fallback !== null && frames.includes(fallback)) return fallback;
  return frames[0] ?? null;
}

const RECENT_LOADERS = 3;
const loaderKey = (build: PinnedBuild, point: GeoPoint) => `${build.manifest.buildId}|${point.lat.toFixed(5)}|${point.lon.toFixed(5)}`;

/** Own one open point's pinned loader, horizon, and selected hour; the last three closed loaders stay for reopening. */
export class PointSeriesController {
  private opened: { context: PointSeriesContext; loader: PointSeriesLoader; key: string } | null = null;
  private recent: Array<{ key: string; context: PointSeriesContext; loader: PointSeriesLoader }> = [];
  private request: AbortController | null = null;
  private frames: readonly string[] = [];
  private selected: string | null = null;

  constructor(private readonly api: Pick<ApiClient, 'pointSeries'>) {}

  get current(): PointSeriesContext | null { return this.opened?.context ?? null; }
  get frameId(): string | null { return this.selected; }
  get pending(): boolean { return this.request !== null; }

  open(build: PinnedBuild, point: GeoPoint): void {
    this.close();
    const key = loaderKey(build, point);
    this.retainBuild(build.manifest.buildId);
    const index = this.recent.findIndex(entry => entry.key === key);
    // A reused loader keeps the point it sampled, which may differ from this one below the key's rounding.
    const reused = index >= 0 ? this.recent.splice(index, 1)[0]! : null;
    const context = reused ? { build, point: reused.context.point } : { build, point: { ...point } };
    this.opened = { context, loader: reused?.loader ?? this.api.pointSeries(build, context.point), key };
  }

  close(): void {
    const opened = this.opened, request = this.request;
    this.opened = null;
    this.request = null;
    this.frames = [];
    this.selected = null;
    request?.abort();
    if (!opened) return;
    this.recent.push({ key: opened.key, context: opened.context, loader: opened.loader });
    while (this.recent.length > RECENT_LOADERS) this.recent.shift()!.loader.dispose();
  }

  /** The open or a retained loader for this build and point, for a reader that leaves its disposal here; null when none is held. */
  held(build: PinnedBuild, point: GeoPoint): PointSeriesLoader | null {
    const key = loaderKey(build, point);
    return this.opened?.key === key ? this.opened.loader : this.recent.find(entry => entry.key === key)?.loader ?? null;
  }

  /** Disposes retained loaders of any other build (or all of them for `null`); the open point is untouched. */
  retainBuild(buildId: string | null): void {
    for (const stale of this.recent.filter(entry => entry.context.build.manifest.buildId !== buildId)) stale.loader.dispose();
    this.recent = this.recent.filter(entry => entry.context.build.manifest.buildId === buildId);
  }

  /** Closes the open point and disposes every retained loader. */
  dispose(): void {
    this.close();
    for (const entry of this.recent) entry.loader.dispose();
    this.recent = [];
  }

  followMapFrame(id: string | null): void {
    this.selected = selectPointFrame(this.frames, id, this.selected);
  }

  /** Selects `id` before its horizon has loaded: the next `load` keeps it once its frames hold it. */
  focus(id: string): void {
    if (this.opened) this.selected = id;
  }

  selectFrame(context: PointSeriesContext, id: string): boolean {
    if (this.current !== context || !this.frames.includes(id)) return false;
    this.selected = id;
    return true;
  }

  async load(horizon: PointHorizon, mapFrameId: string | null, view: PointSeriesView): Promise<void> {
    const opened = this.opened;
    if (!opened) return;
    this.request?.abort();
    const request = new AbortController();
    this.request = request;
    this.frames = pointSeriesSelection(opened.context.build, horizon).frames;
    this.selected = selectPointFrame(this.frames, this.selected, mapFrameId);
    const current = () => this.request === request && !request.signal.aborted && (view.canRender?.() ?? true);
    let ready = !view.prepare;
    let buffered: Parameters<PointSeriesView['onProgress']> | undefined;
    try {
      if (!current()) return;
      view.onLoading();
      if (this.request !== request) return;
      const preparation = view.prepare ? Promise.race([
        view.prepare(),
        new Promise<never>((_, reject) => {
          request.signal.addEventListener('abort', () => reject(request.signal.reason), { once: true });
        })
      ]).then(() => {
        ready = true;
        if (buffered && current()) view.onProgress(...buffered);
        buffered = undefined;
      }) : undefined;
      const loading = opened.loader.load(horizon, request.signal, {
        frameId: this.selected,
        onProgress(series, totalFrames, loading) {
          if (!current()) return;
          if (ready) view.onProgress(series, totalFrames, loading);
          else buffered = [series, totalFrames, loading];
        }
      });
      if (preparation) {
        await Promise.all([preparation, loading.catch(async error => { await preparation; throw error; })]);
      } else await loading;
    } catch (error) {
      if (!current()) return;
      request.abort();
      view.onError(error instanceof Error ? error.message : String(error));
    } finally {
      buffered = undefined;
      if (this.request === request) this.request = null;
    }
  }
}
