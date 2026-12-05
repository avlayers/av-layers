import { WIND_FRAME_LIMIT, WIND_INDEX_ENTRIES, WIND_ROOT_LIMIT, WIND_SPAN_MAX_BYTES, assertWindFrameLayout, windFrameLayout, windFrameParts, windDataSchema, parseWindFrame, type WindFrame } from '@av/contracts/wind-data';
import { sha256Hex, type ManifestV5, type StoredModelPointer } from '@av/contracts';
import { renderedFrames } from '@av/contracts/publication';
import { ensureLive, fail } from './http';
import { binaryRead, ByteCache, perBucket, countCacheHit, getR2Object, parseBoundedJson, readObjectBytes, type WaitContext } from './resources';
import { matchStorageBytes, storeStorageBytes } from './storage-cache';

const HEX = Array.from({ length: 256 }, (_, b) => b.toString(16).padStart(2, '0'));
export const hexSlice = (bytes: Uint8Array, start: number, end: number): string => {
  let out = '';
  for (let i = start; i < end; i++) out += HEX[bytes[i]!];
  return out;
};
type Entry = StoredModelPointer['retained'][number];
interface ParsedRoot { model: string; buildId: string; frameIds: string[]; framesById: Map<string, { id: string; bytes: number; sha256: string }> }
interface ParsedFrame { descriptor: WindFrame; parts: Map<string, WindFrame['wind']> }
const caches = new WeakMap<R2Bucket, ByteCache<string, Uint8Array>>();
const parsedRoots = new WeakMap<R2Bucket, ByteCache<string, ParsedRoot>>();
const parsedFrames = new WeakMap<R2Bucket, ByteCache<string, ParsedFrame>>();
const layouts = new WeakMap<R2Bucket, ByteCache<string, Uint8Array>>();
const LAYOUT_READS = 8;

/** A stored object whole, checked against the size and digest its parent names; 503 when it is missing or differs. */
export async function verified(bucket: R2Bucket, key: string, ref: { bytes: number; sha256: string }, limit: number, expiresAt: string, ctx: WaitContext, signal: AbortSignal, remember = true): Promise<Uint8Array> {
  signal.throwIfAborted();
  const cache = perBucket(caches, bucket, () => new ByteCache(128, 4 * 1024 * 1024));
  const cacheKey = JSON.stringify(['wind-object', key, ref.sha256, ref.bytes, limit]);
  const hit = cache.get(cacheKey);
  if (hit) { countCacheHit(ctx); return hit; }
  const bytes = await binaryRead(bucket, cacheKey, async ownerSignal => {
    const cached = cache.get(cacheKey);
    if (cached) return cached;
    const until = Date.parse(expiresAt), sharedKey = `wind:${key}:${ref.sha256}:${ref.bytes}`;
    const shared = await matchStorageBytes(sharedKey, limit, ctx, ownerSignal);
    if (shared && shared.until === until && shared.bytes.length === ref.bytes) {
      if (remember) cache.set(cacheKey, shared.bytes, shared.bytes.byteLength, until);
      countCacheHit(ctx);
      return shared.bytes;
    }
    const object = await getR2Object(bucket, key, ctx);
    if (!object) return fail(503, 'publication-incomplete', 'Wind data object missing');
    const bytes = await readObjectBytes(object, limit, false, ctx, ownerSignal);
    if (bytes.length !== ref.bytes || await sha256Hex(bytes) !== ref.sha256) return fail(503, 'publication-invalid', 'Wind data digest mismatch');
    ownerSignal.throwIfAborted();
    if (remember) cache.set(cacheKey, bytes, bytes.byteLength, until);
    ctx.waitUntil(storeStorageBytes(sharedKey, { bytes, until }, ctx));
    return bytes;
  }, ctx, signal);
  // A remembering caller may have joined a read a layout build started.
  if (remember && !cache.get(cacheKey)) cache.set(cacheKey, bytes, bytes.byteLength, Date.parse(expiresAt));
  return bytes;
}

/** `remember` false reads and checks a frame without filling the isolate caches chunk reads rely on. */
async function loadFrame(bucket: R2Bucket, m: ManifestV5, entry: Entry, frame: string, ctx: WaitContext, signal: AbortSignal, remember = true) {
  const mapData = entry.mapData;
  if (!mapData) return fail(409, 'product-unavailable', 'Numeric wind is unavailable for this build');
  if (m.mapData && (m.mapData.sha256 !== mapData.sha256 || m.mapData.bytes !== mapData.bytes)) {
    return fail(503, 'publication-invalid', 'Wind descriptor identity mismatch');
  }
  const expectedFrames = renderedFrames(m).map(item => item.id);
  if (!expectedFrames.includes(frame)) return fail(404, 'unknown-resource', 'Unknown numeric frame');
  ensureLive(entry.expiresAt);
  const until = Date.parse(entry.expiresAt), prefix = `builds/${m.model}/${m.buildId}`;
  const rootBytes = await verified(bucket, `${prefix}/map-data.json`, mapData, WIND_ROOT_LIMIT, entry.expiresAt, ctx, signal);
  const rootCache = perBucket(parsedRoots, bucket, () => new ByteCache(32, 512 * 1024));
  const rootKey = `${mapData.sha256}:${mapData.bytes}`;
  let root = rootCache.get(rootKey);
  if (!root) {
    let parsed;
    try { parsed = windDataSchema.parse(parseBoundedJson(rootBytes)); } catch { return fail(503, 'publication-invalid', 'Invalid wind descriptor'); }
    root = { model: parsed.model, buildId: parsed.buildId, frameIds: parsed.frames.map(item => item.id), framesById: new Map(parsed.frames.map(item => [item.id, item])) };
    rootCache.set(rootKey, root, rootBytes.byteLength + 256, until);
  }
  if (root.model !== m.model || root.buildId !== m.buildId || root.frameIds.length !== expectedFrames.length || root.frameIds.some((id, i) => id !== expectedFrames[i])) {
    return fail(503, 'publication-invalid', 'Wind descriptor identity mismatch');
  }
  const ref = root.framesById.get(frame)!;
  const bytes = await verified(bucket, `${prefix}/map-data/${frame}.json`, ref, WIND_FRAME_LIMIT, entry.expiresAt, ctx, signal, remember);
  const native = m.surfaces.find(surface => surface.kind === 'native'), fine = m.surfaces.find(surface => surface.kind === 'fine');
  if (!native || !fine) return fail(503, 'publication-invalid', 'Wind grid missing');
  const frameCache = perBucket(parsedFrames, bucket, () => new ByteCache(128, 1024 * 1024));
  const frameKey = `${ref.sha256}:${ref.bytes}:${native.gridHash}:${fine.gridHash}`;
  let parsedFrame = frameCache.get(frameKey);
  if (!parsedFrame) {
    let descriptor;
    try {
      descriptor = parseWindFrame(bytes);
      assertWindFrameLayout(descriptor, { native: native.grid, fine: fine.grid });
    } catch { return fail(503, 'publication-invalid', 'Invalid wind frame descriptor'); }
    if (descriptor.frame !== frame) return fail(503, 'publication-invalid', 'Wind frame identity mismatch');
    parsedFrame = { descriptor, parts: new Map(windFrameParts(descriptor).map(part => [part.kind, part.shards])) };
    if (remember) frameCache.set(frameKey, parsedFrame, bytes.byteLength + 512, until);
  } else if (parsedFrame.descriptor.frame !== frame) {
    return fail(503, 'publication-invalid', 'Wind frame identity mismatch');
  }
  ensureLive(entry.expiresAt);
  signal.throwIfAborted();
  return { descriptor: parsedFrame.descriptor, parts: parsedFrame.parts, bytes, sha256: ref.sha256, prefix };
}

export async function windFrame(bucket: R2Bucket, m: ManifestV5, entry: Entry, frame: string, ctx: WaitContext, signal: AbortSignal) {
  const result = await loadFrame(bucket, m, entry, frame, ctx, signal);
  return { descriptor: result.descriptor, bytes: result.bytes.slice(), sha256: result.sha256, prefix: result.prefix };
}

/** The build's frame layout. Reads every map frame once per isolate without caching the frames. */
export async function frameLayout(bucket: R2Bucket, m: ManifestV5, entry: Entry, ctx: WaitContext, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  const cache = perBucket(layouts, bucket, () => new ByteCache(32, 512 * 1024));
  const key = `${entry.mapData?.sha256}:${entry.mapData?.bytes}`, hit = cache.get(key), differ = () => fail(404, 'unknown-resource', 'Frame layouts differ in this build');
  // An empty entry records a build whose layouts differ.
  if (hit) { countCacheHit(ctx); return hit.length ? hit.slice() : differ(); }
  const frames = renderedFrames(m).map(item => item.id);
  const texts: string[] = new Array(frames.length);
  // The first failed read stops the others.
  const failed = new AbortController(), reads = AbortSignal.any([signal, failed.signal]);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(LAYOUT_READS, frames.length) }, async () => {
    try {
      while (next < frames.length) {
        const i = next++;
        texts[i] = JSON.stringify(windFrameLayout((await loadFrame(bucket, m, entry, frames[i]!, ctx, reads, false)).descriptor));
      }
    } catch (error) { failed.abort(error); throw error; }
  }));
  const bytes = texts.every(text => text === texts[0]) ? new TextEncoder().encode(texts[0]) : new Uint8Array(0);
  cache.set(key, bytes, bytes.byteLength + 64, Date.parse(entry.expiresAt));
  return bytes.length ? bytes.slice() : differ();
}

/** The bytes the chunk spans of one frame hold together and each span's chunk size, from the frame's descriptor alone; 404 for a span the frame lacks. */
export async function windSpanBytes(bucket: R2Bucket, m: ManifestV5, entry: Entry, frame: string, spans: ReadonlyArray<{ kind: string; start: number; count: number }>, ctx: WaitContext, signal: AbortSignal): Promise<{ bytes: number; chunkBytes: number[] }> {
  const { parts } = await loadFrame(bucket, m, entry, frame, ctx, signal), chunkBytes: number[] = [];
  let bytes = 0;
  for (const { kind, start, count } of spans) {
    const shard = parts.get(kind)?.[Math.floor(start / WIND_INDEX_ENTRIES)];
    if (!shard || start % WIND_INDEX_ENTRIES + count > shard.count) return fail(404, 'unknown-resource', 'Unknown wind chunk');
    chunkBytes.push(shard.bytes / shard.count);
    bytes += count * chunkBytes.at(-1)!;
  }
  return { bytes, chunkBytes };
}

export async function windChunk(bucket: R2Bucket, m: ManifestV5, entry: Entry, frame: string, kind: string, tile: number, ctx: WaitContext, signal: AbortSignal, count = 1): Promise<Uint8Array<ArrayBuffer> & { etag?: string }> {
  return windSpans(bucket, m, entry, frame, kind, [{ start: tile, count }], ctx, signal);
}

/**
 * Chunk spans of one shard, ascending and apart, read from R2 as one range and joined in order. Only the chunks asked
 * for are verified and returned; the bytes between them are read and dropped.
 */
export async function windSpans(bucket: R2Bucket, m: ManifestV5, entry: Entry, frame: string, kind: string, spans: ReadonlyArray<{ start: number; count: number }>, ctx: WaitContext, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer> & { etag?: string }> {
  const { parts, prefix } = await loadFrame(bucket, m, entry, frame, ctx, signal);
  const first = spans[0]!, last = spans.at(-1)!, page = Math.floor(first.start / WIND_INDEX_ENTRIES), shard = parts.get(kind)?.[page];
  const base = page * WIND_INDEX_ENTRIES, from = first.start - base, to = last.start + last.count - base;
  if (!shard || to > shard.count || spans.some((span, i) => span.count < 1 || span.start < (i ? spans[i - 1]!.start + spans[i - 1]!.count : base))) return fail(404, 'unknown-resource', 'Unknown wind chunk');
  const chunkBytes = shard.bytes / shard.count, offset = from * chunkBytes, length = (to - from) * chunkBytes;
  if (length > WIND_SPAN_MAX_BYTES) return fail(400, 'invalid-parameter', 'Wind chunk span exceeds byte budget');
  const indexes = await verified(bucket, `${prefix}/map-data/${frame}/${kind}-${page}.idx`, { bytes: shard.count * 32, sha256: shard.indexSha256 }, WIND_INDEX_ENTRIES * 32, entry.expiresAt, ctx, signal);
  const wanted = spans.flatMap(span => Array.from({ length: span.count }, (_, k) => span.start - base + k));
  const expected = wanted.map(index => hexSlice(indexes, index * 32, (index + 1) * 32));
  const key = `${prefix}/map-data/${frame}/${kind}-${page}.bin`;
  const bytes = await binaryRead(bucket, JSON.stringify(['wind-range', key, shard.sha256, shard.bytes, offset, length, wanted, expected]), async ownerSignal => {
    const object = await getR2Object(bucket, key, ctx, { range: { offset, length } });
    if (!object || !('body' in object)) return fail(503, 'publication-incomplete', 'Wind shard missing');
    if (object.size !== shard.bytes || object.customMetadata?.sha256 !== shard.sha256 || !object.range || !('offset' in object.range) || object.range.offset !== offset || !('length' in object.range) || object.range.length !== length) {
      void object.body.cancel().catch(() => {}); return fail(503, 'publication-invalid', 'Wind shard range mismatch');
    }
    const read = await readObjectBytes(object, length, true, ctx, ownerSignal);
    if (read.length !== length) return fail(503, 'publication-invalid', 'Wind chunk digest mismatch');
    // One unbroken span is returned as read; spans apart are copied out of what lies between them.
    const whole = wanted.length === to - from, result = whole ? read : new Uint8Array(wanted.length * chunkBytes);
    for (const [k, index] of wanted.entries()) {
      const chunk = read.subarray((index - from) * chunkBytes, (index - from + 1) * chunkBytes);
      if (await sha256Hex(chunk) !== expected[k]) return fail(503, 'publication-invalid', 'Wind chunk digest mismatch');
      if (!whole) result.set(chunk, k * chunkBytes);
    }
    ownerSignal.throwIfAborted();
    return result;
  }, ctx, signal);
  ensureLive(entry.expiresAt);
  signal.throwIfAborted();
  return Object.assign(bytes.slice(), spans.length === 1 ? { etag: wanted.length === 1 ? expected[0]! : `${shard.sha256}-${first.start}-${last.start + last.count - 1}` } : {});
}
