import type { PinnedBuild } from './client-types.ts';
import type { MosaicViewRequest, SeriesWarmTarget } from './client-numeric-mosaic.ts';
import { WIND_INDEX_ENTRIES, WIND_PACK_MAX_BYTES, WIND_PACK_MAX_SPANS } from '@av/contracts/wind-data';
import { seriesPlaneBytes, untransposeSeriesWindow, windSeriesLayoutSchema, type WindSeriesLayout } from '@av/contracts/wind-series';

/** How long a build with no series copy stays unasked. Matches the API's absence cache. */
const ABSENT_MS = 60_000;
const layouts = new Map<string, { layout: WindSeriesLayout; until: number }>();
const absentUntil = new Map<string, number>();

/** @internal */
export function resetSeriesWarmCache(): void {
  layouts.clear();
  absentUntil.clear();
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
 * Fills the shared chunk cache for `frames` from one series window, plane-major on the wire.
 * A missing copy, a bad response, or an abort leaves the cache as it was; callers then read frame by frame.
 */
export async function warmSeriesWindow(request: SeriesWarmRequest): Promise<void> {
  const { source, build, frames, signal } = request;
  const buildId = build.manifest.buildId, key = `${build.manifest.model}/${buildId}`;
  try {
    signal?.throwIfAborted();
    if ((absentUntil.get(key) ?? 0) > Date.now() || frames.length === 0) return;
    const tasks = await source.seriesTasks({
      build, frame: frames[0]!, bounds: request.bounds, metresPerPixel: request.metresPerPixel,
      priority: 'background', signal: signal ?? new AbortController().signal,
      ...(request.coarsen ? { coarsen: request.coarsen } : {}), ...(request.layer ? { layer: request.layer } : {})
    });
    if (!tasks?.length) return;
    const layout = await seriesLayout(source, build, key, signal);
    if (!layout) return;
    for (const batch of packRuns(layout, tasks, frames, source, build)) {
      signal?.throwIfAborted();
      const body = await readPack(source, build, batch, signal);
      if (!body) return;
      if (!seedPack(source, build, layout, batch, body)) return;
    }
  } catch { /* the hour loads from its own frame */ }
}

async function seriesLayout(source: SeriesWarmTarget, build: PinnedBuild, key: string, signal: AbortSignal | undefined): Promise<WindSeriesLayout | null> {
  const cached = layouts.get(key);
  if (cached && cached.until > Date.now()) return cached.layout;
  const { model, buildId } = build.manifest;
  const url = `${source.seriesBase()}/v1/models/${encodeURIComponent(model)}/runs/${encodeURIComponent(buildId)}/series`;
  const response = await source.seriesFetch()(url, { signal, headers: { accept: 'application/json' } });
  if (response.status === 404) { remember(absentUntil, key, Date.now() + ABSENT_MS); return null; }
  if (!response.ok) return null;
  const parsed = windSeriesLayoutSchema.safeParse(await response.json());
  if (!parsed.success) { remember(absentUntil, key, Date.now() + ABSENT_MS); return null; }
  remember(layouts, key, { layout: parsed.data, until: build.expiresAtMs });
  return parsed.data;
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

async function readPack(source: SeriesWarmTarget, build: PinnedBuild, runs: readonly Run[], signal: AbortSignal | undefined): Promise<Uint8Array | null> {
  const { model, buildId } = build.manifest;
  const url = new URL(`${source.seriesBase()}/v1/models/${encodeURIComponent(model)}/runs/${encodeURIComponent(buildId)}/series/pack`);
  url.searchParams.set('runs', runs.map(run => `${run.kind}:${run.window}:${run.count === 1 ? run.start : `${run.start}-${run.start + run.count - 1}`}`).join(','));
  url.searchParams.set('order', 'plane');
  const response = await source.seriesFetch()(url, { signal, headers: { accept: 'application/octet-stream' } });
  if (!response.ok) return null;
  const body = new Uint8Array(await response.arrayBuffer());
  const expected = runs.reduce((sum, run) => sum + run.count * run.frames * run.chunkBytes, 0);
  return body.length === expected ? body : null;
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
