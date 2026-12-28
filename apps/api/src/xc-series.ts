import type { ManifestV5, StoredModelPointer } from '@av/contracts';
import { fieldKind, OVERVIEW_TERRAIN_FIELD } from '@av/contracts/wind-data';
import type { ChunkSpan, XcFrameMeta } from '@av/xc';
import { Problem } from './problem';
import { mapBounded, reserveOptionalAllocation, type WaitContext } from './resources';
import { SERIES_RANGE_BYTES, seriesChunks, seriesIndex } from './wind-series';

/** The optional series copy can be pruned between its directory and any range. Only absence permits raw fallback. */
function absent(error: unknown): undefined {
  if (error instanceof Problem && error.status === 404 && error.code === 'unknown-resource') return;
  throw error;
}

/** Share exact tile runs across the daylight frames of one estimate. Hold no weather after the lattice is built. */
export function estimateSeries(
  bucket: R2Bucket, manifest: ManifestV5, entry: StoredModelPointer['retained'][number],
  frames: readonly XcFrameMeta[], ctx: WaitContext, signal: AbortSignal, concurrency: number
) {
  const index = () => seriesIndex(bucket, manifest, entry, ctx, signal).catch(absent);
  let directory: ReturnType<typeof index> | undefined;
  const releases: (() => void)[] = [];
  const windows = new Map<string, Promise<{ start: number; bytes: Uint8Array }[] | undefined>>();

  async function read(frame: string, kind: string, chunkBytes: number, spans: readonly ChunkSpan[], work: AbortSignal) {
    if (frames.length < 3 || kind === fieldKind(OVERVIEW_TERRAIN_FIELD)) return;
    const copy = await (directory ??= index());
    const layout = copy?.kinds.get(kind);
    if (!copy || !layout || layout.chunkBytes !== chunkBytes) return;
    const ids = copy.index.frames, at = ids.indexOf(frame);
    const window = Math.floor(at / layout.window), first = window * layout.window;
    const count = Math.min(layout.window, ids.length - first), stride = count * chunkBytes;
    // Keep sparse selections on frame reads. A retained window must cover at least a third of its hours.
    const selected = Math.min(first + count, ids.indexOf(frames.at(-1)!.id) + 1) - Math.max(first, ids.indexOf(frames[0]!.id));
    const perRange = Math.floor(SERIES_RANGE_BYTES / stride);
    if (!perRange || at < 0 || selected < 3 || selected * 3 < count) return;
    // Edge-sensitive hazard fields can switch between native and coarse slots within one window.
    const key = JSON.stringify([kind, window, spans]);
    let pending = windows.get(key);
    if (!pending) {
      const release = reserveOptionalAllocation(spans.reduce((sum, span) => sum + span.count * stride, 0));
      if (!release) return;
      releases.push(release);
      const runs = spans.flatMap(({ start, count }) => Array.from({ length: Math.ceil(count / perRange) }, (_, i) =>
        ({ kind, window, start: start + i * perRange, count: Math.min(perRange, count - i * perRange) })));
      pending = mapBounded(runs, concurrency, work, async (run, sig) => ({
        start: run.start,
        bytes: await seriesChunks(bucket, manifest, entry, [run], ctx, sig, 'frame', { copy, concurrency: 1 })
      })).catch(absent);
      windows.set(key, pending);
    }
    const parts = await pending;
    if (!parts) return;
    const chunks = new Map<number, Uint8Array>();
    for (const { start, bytes } of parts) {
      for (let j = 0; j * stride < bytes.length; j++) {
        const offset = j * stride + (at - first) * chunkBytes;
        chunks.set(start + j, bytes.subarray(offset, offset + chunkBytes));
      }
    }
    return chunks;
  }

  return { read, release() { windows.clear(); for (const release of releases) release(); } };
}
