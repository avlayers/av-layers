import { renderedFrames } from '@av/contracts/publication';
import { runPath, seriesPackPath, seriesPath, seriesRun } from '@av/contracts/paths';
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

type Kind = WindSeriesLayout['kinds'][number];
export type SeriesRun = ReturnType<typeof seriesWindows>[number] & { first: number; last: number };
type Run = SeriesRun & { planeBytes: number };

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
        if (!seedPack(source, build, batch, body.bytes)) return;
      } finally { body.release(); }
      const ready: string[] = [];
      for (const run of batch) {
        const key = `${run.kind}:${run.window}`, left = remaining.get(key)! - 1;
        remaining.set(key, left);
        if (left === 0) ready.push(...run.take);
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

/* A copy is addressed by index in the full rendered frame list, even for a sparse download. */
export function seriesMatchesFrames(layout: WindSeriesLayout, expected: readonly { id: string }[]): boolean {
  const kinds = new Set(layout.kinds.map(item => item.kind));
  return !kinds.has('wind') && kinds.size === layout.kinds.length && layout.frames.length === expected.length && layout.frames.every((frame, i) => frame === expected[i]!.id)
    && new Set(layout.frames).size === layout.frames.length;
}

/** One slice per selected window. A chunk holds all its frames, including those the caller skips. */
export function seriesWindows(ids: readonly string[], spec: Kind, wanted: ReadonlySet<string>) {
  const windows = [];
  for (let at = 0; at < ids.length; at += spec.window) {
    const frames = ids.slice(at, at + spec.window), take = frames.filter(id => wanted.has(id));
    if (take.length) windows.push({ kind: spec.kind, window: at / spec.window, at, frames, take,
      bytes: spec.chunkBytes, cellBytes: frames.length * spec.chunkBytes, chunks: spec.chunks });
  }
  return windows;
}

/** The API limits the decoded query and the exact binary response. Callers choose packing order. */
export function seriesRequest(runs: readonly SeriesRun[]) {
  if (!runs.length || runs.length > WIND_PACK_MAX_SPANS) return null;
  let bytes = 0;
  for (const { first, last, chunks, cellBytes } of runs) {
    if (first < 0 || last < first || last >= chunks || last - first >= WIND_INDEX_ENTRIES) return null;
    bytes += (last - first + 1) * cellBytes;
  }
  const names = runs.map(seriesRun).join(',');
  return bytes > WIND_PACK_MAX_BYTES || names.length > 2048 ? null : { runs: names, bytes };
}

async function readLayout(source: SeriesWarmTarget, build: PinnedBuild, key: string, signal: AbortSignal): Promise<WindSeriesLayout | null> {
  const url = seriesPath(source.seriesBase() + runPath(build.manifest));
  const { status, body } = await readSeries(source, url, 'application/json', SERIES_INDEX_LIMIT, signal);
  if (status === 404) { remember(absentUntil, key, Date.now() + ABSENT_MS); return null; }
  if (!body) return null;
  try {
    const parsed = windSeriesLayoutSchema.safeParse(JSON.parse(new TextDecoder().decode(body.bytes)));
    if (!parsed.success || !seriesMatchesFrames(parsed.data, renderedFrames(build.manifest))) {
      remember(absentUntil, key, Date.now() + ABSENT_MS); return null;
    }
    remember(layouts, key, { layout: parsed.data, until: build.expiresAtMs });
    return parsed.data;
  } finally { body.release(); }
}

function packRuns(layout: WindSeriesLayout, tasks: readonly { kind: string; tile: number; bytes: number }[], frames: readonly string[], source: SeriesWarmTarget, build: PinnedBuild): Run[][] {
  const wanted = new Set(frames), groups = new Map<Kind, Set<number>>();
  for (const task of tasks) {
    const spec = layout.kinds.find(kind => kind.kind === task.kind);
    if (!spec || task.bytes !== spec.chunkBytes || task.tile >= spec.chunks) continue;
    let tiles = groups.get(spec);
    if (!tiles) groups.set(spec, tiles = new Set());
    tiles.add(task.tile);
  }
  const runs: Run[] = [];
  for (const [spec, tiles] of groups) {
    const planeBytes = seriesPlaneBytes(spec.kind);
    if (!planeBytes) continue;
    const sorted = [...tiles].sort((a, b) => a - b);
    for (const window of seriesWindows(layout.frames, spec, wanted)) {
      let run: Run | undefined;
      for (const tile of sorted) {
        if (window.take.every(frame => source.hasChunk(build, frame, spec.kind, tile, spec.chunkBytes))) continue;
        if (run && tile === run.last + 1 && tile - run.first < WIND_INDEX_ENTRIES && (tile - run.first + 1) * run.cellBytes <= WIND_PACK_MAX_BYTES) run.last = tile;
        else runs.push(run = { ...window, first: tile, last: tile, planeBytes });
      }
    }
  }
  const batches: Run[][] = [];
  let batch: Run[] = [], bytes = 0;
  for (const run of runs) {
    const runBytes = (run.last - run.first + 1) * run.cellBytes;
    if (batch.length && (batch.length >= WIND_PACK_MAX_SPANS || bytes + runBytes > WIND_PACK_MAX_BYTES)) { batches.push(batch); batch = []; bytes = 0; }
    batch.push(run); bytes += runBytes;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

async function readPack(source: SeriesWarmTarget, build: PinnedBuild, runs: readonly Run[], signal: AbortSignal | undefined) {
  const request = seriesRequest(runs);
  if (!request) return null;
  const path = seriesPackPath(source.seriesBase() + runPath(build.manifest), request.runs, 'plane');
  const { body } = await readSeries(source, path, 'application/octet-stream', request.bytes, signal);
  if (body && body.bytes.length !== request.bytes) { body.release(); return null; }
  return body;
}

/** Owns the background request through body settlement; the caller releases its bounded decode buffer. */
async function readSeries(source: SeriesWarmTarget, url: string, type: string, limit: number, signal: AbortSignal | undefined) {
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

function seedPack(source: SeriesWarmTarget, build: PinnedBuild, runs: readonly Run[], body: Uint8Array): boolean {
  let offset = 0;
  for (const { first, last, cellBytes, frames, planeBytes, kind, bytes } of runs) {
    for (let tile = first; tile <= last; tile++) {
      const major = untransposeSeriesWindow(body.subarray(offset, offset + cellBytes), frames.length, planeBytes);
      offset += cellBytes;
      for (let frame = 0; frame < frames.length; frame++) {
        source.seedChunk(build, frames[frame]!, kind, tile, major.subarray(frame * bytes, (frame + 1) * bytes));
      }
    }
  }
  return offset === body.length;
}
