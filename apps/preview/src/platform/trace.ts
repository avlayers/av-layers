/** Readiness marks the preview bench pairs by `detail`; docs/preview-performance.md says how to read them. */
type TraceMark = 'av:requested' | 'av:metadata-ready' | 'av:bytes-ready' | 'av:prepared' | 'av:uploaded' | 'av:painted' | 'av:presented' | 'av:settled' | 'av:cleared' | 'av:launches';

/** `launches`: launches in view with wind sectors, split into final, pending, and unsupported, ms from the new hour, and dev builds' demotions. */
interface TraceDetail { frame: string | null; layer: string | null; buildId: string | null; view?: string; generation?: number; launches?: { visible: number; fitFinal: number; pending: number; unsupported: number; msToFinal: number; demotions?: number } }

const names = new Set<string>();
// Read at load: the app rewrites the URL without the bench parameter. The bench keeps every mark.
const BENCH = new URLSearchParams(globalThis.location?.search ?? '').has('benchObserver');
/** Marks kept outside the bench before the oldest batch is cleared, so long sessions stay bounded. */
const RETAINED_MARKS = 600;
let written = 0, generation = 0;
let requested: TraceDetail | null = null;

export function traceMark(name: TraceMark, detail: TraceDetail): void {
  if (name === 'av:requested') requested = detail = { ...detail, generation: ++generation };
  writeMark(name, detail);
  if (name === 'av:uploaded' && detail.layer !== 'wind' && typeof requestAnimationFrame === 'function') requestAnimationFrame(() => requestAnimationFrame(() => traceMark('av:painted', detail)));
}

type RouteStage = 'suggest' | 'options' | 'edit' | 'hours' | 'scenarios' | 'hazards' | 'terrain' | 'profile'
  | 'incomplete' | 'checked' | 'winds' | 'shell' | 'columns' | 'failed';
let selection = 0, estimate = 0;

export function traceRoute(stage: RouteStage): void {
  if (stage === 'edit') selection++;
  if (stage === 'suggest') estimate++;
  writeMark(`av:route-${stage}`, { selection, estimate });
}

function writeMark(name: string, detail: unknown): void {
  if (typeof performance === 'undefined' || typeof performance.mark !== 'function') return;
  try {
    if (!BENCH && ++written > RETAINED_MARKS && typeof performance.clearMarks === 'function') {
      for (const mark of names) performance.clearMarks(mark);
      written = 1;
    }
    names.add(name);
    performance.mark(name, { detail });
  } catch { /* marks are diagnostics */ }
}

/** Longest wait for the first forecast on screen before deferred startup work proceeds anyway. */
export const PRESENTED_WAIT_MS = 15_000;

/** Resolves once the first forecast is on screen (`av:presented`, marked before or after the call), or after `timeoutMs`; never after `signal` aborts. */
export function whenPresented(signal?: AbortSignal, timeoutMs?: number): Promise<void> {
  return new Promise(resolve => {
    if (signal?.aborted) return;
    const stop = () => { observer.disconnect(); clearTimeout(timer); signal?.removeEventListener('abort', stop); };
    const done = () => { stop(); resolve(); };
    const observer = new PerformanceObserver(list => { if (list.getEntriesByName('av:presented').length) done(); });
    const timer = timeoutMs === undefined ? undefined : setTimeout(done, timeoutMs);
    signal?.addEventListener('abort', stop, { once: true });
    // A browser that does not replay the mark to a late observer is answered from the timeline.
    if (performance.getEntriesByName('av:presented').length) done(); else observer.observe({ type: 'mark', buffered: true });
  });
}

interface TracedSelection { build: { manifest: { buildId: string } }; layer: string; frame: string }

/** Marks each readiness stage once per selection and view; `av:presented` lands on the first `idle()` after `av:uploaded`. */
export class SelectionTrace {
  private key = '';
  private readonly done = new Set<TraceMark>();
  private uploaded: TraceDetail | null = null;

  /** `view` names the loaded area, so the same hour marks again after a pan or zoom reloads it. */
  mark(name: Exclude<TraceMark, 'av:presented' | 'av:painted' | 'av:settled' | 'av:cleared' | 'av:launches'>, selection: TracedSelection, view = ''): void {
    const detail = { frame: selection.frame, layer: selection.layer, buildId: selection.build.manifest.buildId, view,
      generation: requested?.buildId === selection.build.manifest.buildId && requested.frame === selection.frame ? requested.generation : 0 };
    const key = `${detail.buildId}|${detail.layer}|${detail.frame}|${view}|${detail.generation}`;
    if (key !== this.key) { this.key = key; this.done.clear(); this.uploaded = null; }
    // A later upload of the same selection (detail after overview) still presents on the next idle.
    if (name === 'av:uploaded') this.uploaded = detail;
    if (this.done.has(name)) return;
    this.done.add(name); traceMark(name, detail);
  }

  /** The selection is already on screen: it is presented now, even if it was marked before. */
  shown(selection: TracedSelection): void {
    this.key = ''; this.mark('av:uploaded', selection); this.idle();
  }

  /** Wind confirms the upload on the first successful deck draw. */
  painted(visible: boolean): void {
    if (!this.uploaded || this.done.has('av:painted') === visible) return;
    if (visible) this.done.add('av:painted'); else this.done.delete('av:painted');
    traceMark(visible ? 'av:painted' : 'av:cleared', this.uploaded);
  }

  idle(): void {
    if (!this.uploaded) return;
    traceMark('av:presented', this.uploaded); this.uploaded = null;
  }

  clear(): void {
    this.key = ''; this.done.clear(); this.uploaded = null;
  }
}

/** Dev bench only. Sources can decode ahead of a request and the same grid can be installed more than once. */
function windTimings() {
  type Load = { start: number; ready?: number; chunks: Interval[] };
  type Interval = { start: number; ready: number };
  type Draw = { request: TraceDetail; load?: Load; grid?: Interval; install: number; uploadMs: number; prewarmMs: number };
  const loads = new WeakMap<object, Load>(), grids = new WeakMap<object, Interval>(), draws = new WeakMap<object, Draw>();
  const now = () => performance.now();
  return {
    now,
    load(source: object) { loads.set(source, { start: now(), chunks: [] }); },
    decode(source: object, start: number) { loads.get(source)?.chunks.push({ start, ready: now() }); },
    loaded(source: object) { const load = loads.get(source); if (load) load.ready = now(); },
    prepared(grid: object, start: number) { grids.set(grid, { start, ready: now() }); },
    install(job: Omit<TracedSelection, 'layer'> & { source: object }, grid: object) {
      if (requested?.frame !== job.frame || requested.buildId !== job.build.manifest.buildId) return;
      draws.set(grid, { request: requested, load: loads.get(job.source), grid: grids.get(grid), install: now(), uploadMs: 0, prewarmMs: 0 });
    },
    submitted(grid: object, key: 'uploadMs' | 'prewarmMs', start: number) {
      const draw = draws.get(grid);
      if (draw) draw[key] += now() - start;
    },
    draw(grid: object | null) {
      if (!grid) return;
      const draw = draws.get(grid);
      draws.delete(grid);
      if (!draw || draw.request !== requested) return;
      const { request, ...wind } = draw;
      performance.mark('av:wind', { detail: { ...request, layer: 'wind', wind } });
    }
  };
}
export const windBench = import.meta.env.DEV && BENCH ? windTimings() : undefined;
