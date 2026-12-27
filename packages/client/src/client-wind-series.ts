import type { PinnedBuild } from './client-types.ts';
import type { MosaicViewRequest, SeriesWarmTarget } from './client-numeric-mosaic.ts';
import { DEFAULT_REQUEST_TIMEOUT_MS } from '@av/contracts/format';
import { readBoundedBody } from './client-body.ts';
import { ForecastCapacityError, schedulerFetchBudget } from './client-request-scheduler.ts';
import { WIND_INDEX_ENTRIES, WIND_PACK_MAX_BYTES, WIND_PACK_MAX_SPANS } from '@av/contracts/wind-data';
import { SERIES_INDEX_LIMIT, seriesPlaneBytes, untransposeSeriesWindow, windSeriesLayoutSchema, type WindSeriesLayout } from '@av/contracts/wind-series';

/** How long a build with no series copy stays unasked. Matches the API's absence cache. */
const ABSENT_MS = 60_000;
const layouts = new Map<string, { layout: WindSeriesLayout; until: number }>();
const absentUntil = new Map<string, number>();
interface PendingLayout {
  promise: Promise<WindSeriesLayout | null>;
  controller: AbortController;
  waiters: number;
  settled: boolean;
}
const pending = new Map<string, PendingLayout>();

/** @internal */
export function resetSeriesWarmCache(): void {
  layouts.clear();
  absentUntil.clear();
  for (const entry of pending.values()) entry.controller.abort();
  pending.clear();
}

interface SeriesWarmRequest {
  source: SeriesWarmTarget;
  build: PinnedBuild;
  frames: readonly string[];
  bounds: MosaicViewRequest['bounds'];
  metresPerPixel: number;
  coarsen?: number;
  layer?: string;
  signal?: AbortSignal;
  /** Requested frames whose series windows are filled. */
  onProgress?: (frames: readonly string[]) => void;
}

interface Run { kind: string; window: number; start: number; count: number; chunkBytes: number; planeBytes: number; frames: number }

function remember<T>(map: Map<string, T>, key: string, value: T): void {
  if (!map.has(key) && map.size >= 64) {
    const oldest = map.keys().next().value;
    if (oldest !== undefined) map.delete(oldest);
  }
  map.delete(key);
  map.set(key, value);
}

/**
 * Fills the shared chunk cache from plane-major series windows within one request deadline.
 * Completed windows stay cached; missing or unfinished chunks load frame by frame.
 */
export async function warmSeriesWindow(request: SeriesWarmRequest): Promise<void> {
  const { source, build, frames } = request;
  const timeout = new AbortController(), timer = setTimeout(() => timeout.abort(new DOMException('Series fill timed out', 'TimeoutError')), DEFAULT_REQUEST_TIMEOUT_MS);
  const signal = request.signal ? AbortSignal.any([request.signal, timeout.signal]) : timeout.signal;
  const buildId = build.manifest.buildId, key = `${build.manifest.model}/${buildId}`;
  try {
    signal.throwIfAborted();
    if ((absentUntil.get(key) ?? 0) > Date.now() || frames.length === 0) return;
    const tasks = await source.seriesTasks({
      build, frame: frames[0]!, bounds: request.bounds, metresPerPixel: request.metresPerPixel,
      priority: 'background', signal,
      ...(request.coarsen ? { coarsen: request.coarsen } : {}), ...(request.layer ? { layer: request.layer } : {})
    });
    if (!tasks?.length) return;
    const layout = await seriesLayout(source, build, key, signal);
    if (!layout) return;
    const batches = packRuns(layout, tasks, frames, source, build), remaining = new Map<string, number>();
    for (const batch of batches) for (const run of batch) remaining.set(`${run.kind}:${run.window}`, (remaining.get(`${run.kind}:${run.window}`) ?? 0) + 1);
    for (const batch of batches) {
      signal.throwIfAborted();
      const body = await readPack(source, build, batch, signal);
      if (!body) return;
      try {
        signal.throwIfAborted();
        if (!seedPack(source, build, layout, batch, body.bytes)) return;
      } finally { body.release(); }
      const ready: string[] = [];
      for (const run of batch) {
        const key = `${run.kind}:${run.window}`, left = remaining.get(key)! - 1;
        remaining.set(key, left);
        if (left === 0) {
          const size = layout.kinds.find(kind => kind.kind === run.kind)!.window;
          ready.push(...layout.frames.slice(run.window * size, run.window * size + run.frames).filter(frame => frames.includes(frame)));
        }
      }
      if (ready.length) request.onProgress?.(ready);
    }
  } catch { /* the hour loads from its own frame */ }
  finally { clearTimeout(timer); }
}

/** Shares one in-flight `/series` read per build; cancels it only once every caller aborts. */
async function seriesLayout(source: SeriesWarmTarget, build: PinnedBuild, key: string, signal: AbortSignal): Promise<WindSeriesLayout | null> {
  signal.throwIfAborted();
  if ((absentUntil.get(key) ?? 0) > Date.now()) return null;
  const cached = layouts.get(key);
  if (cached && cached.until > Date.now()) return cached.layout;
  let entry = pending.get(key);
  if (!entry) {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(new DOMException('Series layout timed out', 'TimeoutError')), DEFAULT_REQUEST_TIMEOUT_MS);
    const created: PendingLayout = {
      controller,
      waiters: 0,
      settled: false,
      promise: null as unknown as Promise<WindSeriesLayout | null>
    };
    created.promise = readLayout(source, build, key, controller.signal).finally(() => {
      created.settled = true;
      clearTimeout(timer);
      if (pending.get(key) === created) pending.delete(key);
    });
    // Prevent an unhandled rejection if all callers abort before the shared read rejects.
    created.promise.catch(() => {});
    pending.set(key, entry = created);
  }
  const shared = entry;
  shared.waiters++;
  return new Promise<WindSeriesLayout | null>((resolve, reject) => {
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      signal.removeEventListener('abort', abort);
      if (--shared.waiters > 0 || shared.settled) return;
      // A warm that starts after this must not join the cancelled read.
      if (pending.get(key) === shared) pending.delete(key);
      shared.controller.abort();
    };
    const abort = () => { release(); reject(signal.reason); };
    signal.addEventListener('abort', abort, { once: true });
    shared.promise.then(
      value => { release(); resolve(value); },
      error => { release(); reject(error); }
    );
  });
}

/** Whether a series copy holds exactly the build's map frames, in order. */
export function seriesMatchesBuild(layout: Pick<WindSeriesLayout, 'frames'>, build: PinnedBuild): boolean {
  const expected = build.manifest.frames.slice(0, build.manifest.mapFrameCount ?? build.manifest.frames.length);
  return layout.frames.length === expected.length && layout.frames.every((frame, i) => frame === expected[i]?.id);
}

async function readLayout(source: SeriesWarmTarget, build: PinnedBuild, key: string, signal: AbortSignal): Promise<WindSeriesLayout | null> {
  const { model, buildId } = build.manifest;
  const url = `${source.seriesBase()}/v1/models/${encodeURIComponent(model)}/runs/${encodeURIComponent(buildId)}/series`;
  const { status, body } = await readSeries(source, url, 'application/json', SERIES_INDEX_LIMIT, signal);
  if (status === 404) { remember(absentUntil, key, Date.now() + ABSENT_MS); return null; }
  if (!body) return null;
  try {
    const parsed = windSeriesLayoutSchema.safeParse(JSON.parse(new TextDecoder().decode(body.bytes)));
    if (!parsed.success || !seriesMatchesBuild(parsed.data, build)) {
      remember(absentUntil, key, Date.now() + ABSENT_MS); return null;
    }
    remember(layouts, key, { layout: parsed.data, until: build.expiresAtMs });
    return parsed.data;
  } finally { body.release(); }
}

function packRuns(layout: WindSeriesLayout, tasks: readonly { kind: string; tile: number; bytes: number }[], frames: readonly string[], source: SeriesWarmTarget, build: PinnedBuild): Run[][] {
  const wanted = new Set(frames), tiles = new Map<string, { spec: WindSeriesLayout['kinds'][number]; window: number; frames: number; planeBytes: number; tiles: number[] }>();
  for (const task of tasks) {
    const spec = layout.kinds.find(kind => kind.kind === task.kind), planeBytes = seriesPlaneBytes(task.kind);
    if (!spec || planeBytes === 0 || task.bytes !== spec.chunkBytes) continue;
    for (let index = 0; index < layout.frames.length; index++) {
      if (!wanted.has(layout.frames[index]!)) continue;
      const window = Math.floor(index / spec.window), count = Math.min(spec.window, layout.frames.length - window * spec.window);
      const held = layout.frames.slice(window * spec.window, window * spec.window + count);
      if (held.every(frame => !wanted.has(frame) || source.hasChunk(build, frame, task.kind, task.tile, task.bytes))) continue;
      const id = `${task.kind}:${window}`;
      const group = tiles.get(id) ?? { spec, window, frames: count, planeBytes, tiles: [] };
      if (!group.tiles.includes(task.tile)) group.tiles.push(task.tile);
      tiles.set(id, group);
    }
  }
  const runs: Run[] = [];
  for (const group of tiles.values()) {
    const sorted = group.tiles.sort((a, b) => a - b);
    let start = sorted[0]!, previous = start, count = 1;
    const push = () => runs.push({ kind: group.spec.kind, window: group.window, start, count, chunkBytes: group.spec.chunkBytes, planeBytes: group.planeBytes, frames: group.frames });
    for (const tile of sorted.slice(1)) {
      const bytes = (count + 1) * group.frames * group.spec.chunkBytes;
      if (tile === previous + 1 && count < WIND_INDEX_ENTRIES && bytes <= WIND_PACK_MAX_BYTES) { count++; previous = tile; continue; }
      push(); start = previous = tile; count = 1;
    }
    if (sorted.length) push();
  }
  const batches: Run[][] = [];
  let batch: Run[] = [], bytes = 0;
  for (const run of runs) {
    const runBytes = run.count * run.frames * run.chunkBytes;
    if (batch.length && (batch.length >= WIND_PACK_MAX_SPANS || bytes + runBytes > WIND_PACK_MAX_BYTES)) { batches.push(batch); batch = []; bytes = 0; }
    batch.push(run); bytes += runBytes;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

async function readPack(source: SeriesWarmTarget, build: PinnedBuild, runs: readonly Run[], signal: AbortSignal | undefined) {
  const { model, buildId } = build.manifest;
  const url = new URL(`${source.seriesBase()}/v1/models/${encodeURIComponent(model)}/runs/${encodeURIComponent(buildId)}/series/pack`);
  url.searchParams.set('runs', runs.map(run => `${run.kind}:${run.window}:${run.count === 1 ? run.start : `${run.start}-${run.start + run.count - 1}`}`).join(','));
  url.searchParams.set('order', 'plane');
  const expected = runs.reduce((sum, run) => sum + run.count * run.frames * run.chunkBytes, 0);
  if (expected > WIND_PACK_MAX_BYTES) return null;
  const { body } = await readSeries(source, url, 'application/octet-stream', expected, signal);
  if (body && body.bytes.length !== expected) { body.release(); return null; }
  return body;
}

/** Owns the background request through body settlement; the caller releases its bounded decode buffer. */
async function readSeries(source: SeriesWarmTarget, url: string | URL, type: string, limit: number, signal: AbortSignal | undefined) {
  const fetchImpl = source.seriesFetch(), budget = schedulerFetchBudget(fetchImpl);
  let response: Response | undefined;
  try {
    response = await fetchImpl(url, { signal, redirect: 'error', priority: 'low', headers: { accept: type } } as RequestInit);
    if (!response.ok || response.headers.get('content-type')?.split(';')[0] !== type) return { status: response.status, body: null };
    const body = await readBoundedBody(response, limit, signal, size => {
      // JSON parsing or one transposed chunk stays charged beside the response buffer.
      const lease = budget?.reserve('series-buffer', size * (type === 'application/json' ? 20 : 2), 'background');
      if (budget && !lease) throw new ForecastCapacityError('capacity', 'Series decode exceeds preparation budget');
      return lease ?? undefined;
    });
    return { status: response.status, body };
  } finally {
    await response?.body?.cancel().catch(() => {});
  }
}

function seedPack(source: SeriesWarmTarget, build: PinnedBuild, layout: WindSeriesLayout, runs: readonly Run[], body: Uint8Array): boolean {
  let offset = 0;
  for (const run of runs) {
    const spec = layout.kinds.find(kind => kind.kind === run.kind);
    if (!spec) return false;
    const windowFrames = layout.frames.slice(run.window * spec.window, run.window * spec.window + run.frames);
    for (let tile = run.start; tile < run.start + run.count; tile++) {
      const cellBytes = run.frames * run.chunkBytes;
      const major = untransposeSeriesWindow(body.subarray(offset, offset + cellBytes), run.frames, run.planeBytes);
      offset += cellBytes;
      for (let frame = 0; frame < windowFrames.length; frame++) {
        source.seedChunk(build, windowFrames[frame]!, run.kind, tile, major.subarray(frame * run.chunkBytes, (frame + 1) * run.chunkBytes));
      }
    }
  }
  return offset === body.length;
}
