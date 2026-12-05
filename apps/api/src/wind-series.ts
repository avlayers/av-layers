import { sha256Hex, type ManifestV5, type StoredModelPointer } from '@av/contracts';
import { renderedFrames } from '@av/contracts/publication';
import { WIND_INDEX_ENTRIES, WIND_PACK_MAX_BYTES } from '@av/contracts/wind-data';
import { SERIES_INDEX_LIMIT, seriesPrefix, windSeriesSchema, type WindSeries } from '@av/contracts/wind-series';
import { ensureLive, fail, Problem } from './http';
import { binaryRead, ByteCache, countCacheHit, getR2Object, parseBoundedJson, perBucket, readObjectBytes, type WaitContext } from './resources';
import { hexSlice, verified } from './wind-data';

type Entry = StoredModelPointer['retained'][number];
interface Copy { index: WindSeries; kinds: Map<string, WindSeries['kinds'][number]> }
/** A build without a copy is asked about again after this long: the copy lands minutes after the build publishes. */
const ABSENT_MS = 60_000;
/**
 * The longest range one read covers, as a frame pack's: a range read is charged twice its length against the isolate's
 * read budget, which map loads share. A longer run is read in pieces; a chunk longer than this is one piece.
 */
const SERIES_RANGE_BYTES = 256 * 1024;
/** R2 reads one request keeps in flight, as a frame pack does. */
const SERIES_READS = 6;
const copies = new WeakMap<R2Bucket, ByteCache<string, Copy | { absent: true }>>();
const gone = (): never => fail(404, 'unknown-resource', 'No series copy of this build');

/**
 * The index of the build's series copy (`@av/contracts/wind-series`); 404 when the build has none. Nothing published
 * names the copy, so it is served only when it names the build's own map data and frames.
 */
export async function seriesIndex(bucket: R2Bucket, m: ManifestV5, entry: Entry, ctx: WaitContext, signal: AbortSignal): Promise<Copy> {
  const mapData = entry.mapData;
  if (!mapData) return gone();
  ensureLive(entry.expiresAt);
  const cache = perBucket(copies, bucket, () => new ByteCache(16, 4 * 1024 * 1024)), key = `${m.model}/${m.buildId}/${mapData.sha256}`;
  let copy = cache.get(key);
  if (copy) countCacheHit(ctx);
  else {
    const objectKey = `${seriesPrefix(m.model, m.buildId)}/index.json`;
    const bytes = await binaryRead(bucket, JSON.stringify(['series-index', objectKey]), async ownerSignal => {
      const object = await getR2Object(bucket, objectKey, ctx);
      return object ? readObjectBytes(object, SERIES_INDEX_LIMIT, false, ctx, ownerSignal) : new Uint8Array(0);
    }, ctx, signal);
    if (!bytes.length) cache.set(key, copy = { absent: true }, 64, Date.now() + ABSENT_MS);
    else {
      let index;
      try { index = windSeriesSchema.parse(parseBoundedJson(bytes)); } catch { return fail(503, 'publication-invalid', 'Invalid series index'); }
      const frames = renderedFrames(m).map(frame => frame.id);
      if (index.model !== m.model || index.buildId !== m.buildId || index.mapData.sha256 !== mapData.sha256 || index.mapData.bytes !== mapData.bytes
        || index.frames.length !== frames.length || index.frames.some((id, i) => id !== frames[i])) return fail(503, 'publication-invalid', 'Series index identity mismatch');
      cache.set(key, copy = { index, kinds: new Map(index.kinds.map(kind => [kind.kind, kind])) }, bytes.byteLength * 4, Date.parse(entry.expiresAt));
    }
  }
  return 'absent' in copy ? gone() : copy;
}

/**
 * Runs of chunks, each of a kind and one of its windows, each chunk as its bytes for every frame of that window, joined
 * in the order asked. A run inside one part object is one R2 range read. Every chunk is checked against the copy's
 * digest of it. 404 when the build has no copy, the copy lacks a chunk, or the copy has been removed: the caller reads
 * frame by frame.
 */
export async function seriesChunks(bucket: R2Bucket, m: ManifestV5, entry: Entry, runs: ReadonlyArray<{ kind: string; window: number; start: number; count: number }>, ctx: WaitContext, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  const { index, kinds } = await seriesIndex(bucket, m, entry, ctx, signal), root = seriesPrefix(m.model, m.buildId);
  // Each run in pieces that lie inside one part object, with where its bytes go.
  const pieces: Array<{ layout: WindSeries['kinds'][number]; window: number; cellBytes: number; page: number; part: number; from: number; count: number; at: number }> = [];
  let total = 0;
  for (const run of runs) {
    const layout = kinds.get(run.kind);
    if (!layout) return gone();
    const cellBytes = Math.min(layout.window, index.frames.length - run.window * layout.window) * layout.chunkBytes;
    if (cellBytes < 1) return gone();
    for (let chunk = run.start, end = run.start + run.count; chunk < end;) {
      const page = Math.floor(chunk / WIND_INDEX_ENTRIES), slot = chunk % WIND_INDEX_ENTRIES, stored = layout.pages[page]?.count ?? 0;
      if (slot >= stored) return gone();
      const part = Math.floor(slot / layout.slots), count = Math.min(end - chunk, (part + 1) * layout.slots - slot, stored - slot, Math.max(1, Math.floor(SERIES_RANGE_BYTES / cellBytes)));
      pieces.push({ layout, window: run.window, cellBytes, page, part, from: slot, count, at: total });
      total += count * cellBytes; chunk += count;
      if (total > WIND_PACK_MAX_BYTES) return fail(400, 'invalid-parameter', 'Series request exceeds byte budget');
    }
  }
  const body = new Uint8Array(total), failed = new AbortController(), reads = AbortSignal.any([signal, failed.signal]);
  let next = 0;
  // The first failed read stops the others.
  await Promise.all(Array.from({ length: Math.min(SERIES_READS, pieces.length) }, async () => {
    try {
      while (next < pieces.length) {
        const { layout, window, cellBytes, page, part, from, count, at } = pieces[next++]!, stored = layout.pages[page]!, described = stored.windows[window], ref = described?.parts[part];
        const prefix = `${root}/${layout.kind}/${window}`;
        if (!described || !ref) return fail(503, 'publication-invalid', 'Series index lacks a part');
        const digests = await verified(bucket, `${prefix}/${page}.idx`, { bytes: stored.count * 32, sha256: described.indexSha256 }, WIND_INDEX_ENTRIES * 32, entry.expiresAt, ctx, reads)
          // The copy went when newer builds published.
          .catch((error: unknown) => error instanceof Problem && error.code === 'publication-incomplete' ? gone() : Promise.reject(error));
        const key = `${prefix}/${page}-${part}.bin`, offset = (from - part * layout.slots) * cellBytes, length = count * cellBytes;
        const expected = Array.from({ length: count }, (_, i) => hexSlice(digests, (from + i) * 32, (from + i + 1) * 32));
        body.set(await binaryRead(bucket, JSON.stringify(['series-range', key, ref.sha256, described.indexSha256, offset, length]), async ownerSignal => {
          const object = await getR2Object(bucket, key, ctx, { range: { offset, length } });
          if (!object || !('body' in object)) return gone();
          if (object.size !== ref.bytes || object.customMetadata?.sha256 !== ref.sha256 || !object.range || !('offset' in object.range) || object.range.offset !== offset || !('length' in object.range) || object.range.length !== length) {
            void object.body.cancel().catch(() => {}); return fail(503, 'publication-invalid', 'Series part range mismatch');
          }
          const read = await readObjectBytes(object, length, true, ctx, ownerSignal);
          if (read.length !== length) return fail(503, 'publication-invalid', 'Series chunk digest mismatch');
          for (let i = 0; i < count; i++) if (await sha256Hex(read.subarray(i * cellBytes, (i + 1) * cellBytes)) !== expected[i]) return fail(503, 'publication-invalid', 'Series chunk digest mismatch');
          ownerSignal.throwIfAborted();
          return read;
        }, ctx, reads), at);
      }
    } catch (error) { failed.abort(error); throw error; }
  }));
  ensureLive(entry.expiresAt);
  signal.throwIfAborted();
  return body;
}
