import { STATUS_MASK, STATUS_NO_LIFT, STATUS_OUTSIDE } from '@av/contracts/layers';
import { FINE_CELL, FINE_CELL_OUTPUT, FINE_TOP_BYTES, WIND_FINE_TILE_SIZE, validLiftFlags, fineTerrainSlots, sampleFineTerrain, validFineTerrain, WIND_FINE_CELL_BYTES, WIND_FRAME_LIMIT, WIND_INDEX_ENTRIES, WIND_ROOT_LIMIT, WIND_SPAN_MAX_BYTES, assertWindFrameLayout, decodeTileMask, interleaveBytePlanesInPlace, parseFrameLayout, windFrameParts, windDataSchema, windLayout, parseWindFrame, type WindFrame } from '@av/contracts/wind-data';
import { planPreparedSample } from '@av/contracts/sample-reduction';
import { hexSlice, prepareGridGeometry, sha256Hex, type ManifestV5, type StoredModelPointer } from '@av/contracts';
import { renderedFrames } from '@av/contracts/publication';
import { ensureLive } from './http';
import { fail, UNREADABLE_MAP_DATA } from './problem';
import { optionalMapData, requireMapData } from './publication';
import { binaryRead, ByteCache, ISOLATE_CACHE_BUDGETS, perBucket, countCacheHit, mapBounded, reserveOptionalAllocation, MaterializedReads, MAX_BINARY_READ_WAITERS, parseBoundedJson, readVerifiedObject, readVerifiedRange, type WaitContext } from './resources';
import { matchStorageBytes, storeStorageBytes } from './storage-cache';

type Entry = StoredModelPointer['retained'][number];
type WindRoot = ReturnType<typeof windDataSchema.parse>;
interface ParsedRoot {
  model: string;
  buildId: string;
  frameIds: string[];
  framesById: Map<string, { id: string; bytes: number; sha256: string }>;
  layout: WindRoot['layout'];
}
interface ParsedFrame { descriptor: WindFrame; parts: Map<string, WindFrame['wind']> }
const caches = new WeakMap<R2Bucket, ByteCache<string, Uint8Array>>();
export const windObjects = (bucket: R2Bucket) => perBucket(caches, bucket, () => new ByteCache(128, ISOLATE_CACHE_BUDGETS.windObjects));
const parsedRoots = new WeakMap<R2Bucket, ByteCache<string, ParsedRoot>>();
const parsedFrames = new WeakMap<R2Bucket, ByteCache<string, ParsedFrame>>();
const layouts = new WeakMap<R2Bucket, ByteCache<string, Uint8Array>>();

const objectKey = (key: string, ref: { bytes: number; sha256: string }, limit: number) => JSON.stringify(['wind-object', key, ref.sha256, ref.bytes, limit]);

/** A stored object whole, checked against the size and digest its parent names; 503 when it is missing or differs. */
export async function verified(bucket: R2Bucket, key: string, ref: { bytes: number; sha256: string }, limit: number, expiresAt: string, ctx: WaitContext, signal: AbortSignal): Promise<Uint8Array> {
  signal.throwIfAborted();
  const cache = windObjects(bucket);
  const cacheKey = objectKey(key, ref, limit);
  const hit = cache.get(cacheKey);
  if (hit) { countCacheHit(ctx); return hit; }
  const until = Date.parse(expiresAt), sharedKey = `wind:${key}:${ref.sha256}:${ref.bytes}`;
  // Coalesce each stage separately. Only callers still waiting after a cache miss can start an R2 read.
  if (ctx.cacheOrigin && ctx.responseCacheEnabled !== false) {
    const shared = await binaryRead(bucket, 'cache:' + cacheKey, async ownerSignal => {
      const hit = await matchStorageBytes(sharedKey, limit, ctx, ownerSignal);
      return hit && hit.until === until && hit.bytes.length === ref.bytes ? hit.bytes : new Uint8Array(0);
    }, ctx, signal);
    if (shared.length) {
      cache.set(cacheKey, shared, shared.byteLength, until);
      countCacheHit(ctx);
      return shared;
    }
  }
  return binaryRead(bucket, cacheKey, async ownerSignal => {
    const cached = cache.get(cacheKey);
    if (cached) return cached;
    const bytes = await readVerifiedObject(bucket, key, ref, limit, ctx, ownerSignal, {
      missing: () => fail(503, 'publication-incomplete', 'Wind data object missing'),
      invalid: () => fail(503, 'publication-invalid', 'Wind data digest mismatch')
    });
    cache.set(cacheKey, bytes, bytes.byteLength, until);
    // A stalled optional cache fill would hold a route estimate's read slot indefinitely.
    if (!ctx.limitIO) ctx.waitUntil(storeStorageBytes(sharedKey, { bytes, until, verifiedSha256: ref.sha256 }, ctx));
    return bytes;
  }, ctx, signal);
}

function mapSource(m: ManifestV5, entry: Entry) {
  const mapData = requireMapData(m, entry);
  return { mapData, rootKey: `${m.model}:${m.buildId}:${mapData.sha256}:${mapData.bytes}`, prefix: `builds/${m.model}/${m.buildId}` };
}

function gridsOf(m: ManifestV5) {
  const native = m.surfaces.find(surface => surface.kind === 'native'), fine = m.surfaces.find(surface => surface.kind === 'fine');
  if (!native || !fine) return fail(503, 'publication-invalid', 'Wind grid missing');
  return { native, fine };
}

/** Both the layout and frame readers check the verified root against the requested build, including on a parse cache hit. */
function rootFor(bucket: R2Bucket, rootKey: string, rootBytes: Uint8Array, until: number, m: ManifestV5, expectedFrames: readonly string[]) {
  const rootCache = perBucket(parsedRoots, bucket, () => new ByteCache(32, ISOLATE_CACHE_BUDGETS.windRoots));
  let root = rootCache.get(rootKey);
  if (!root) {
    let parsed;
    try { parsed = windDataSchema.parse(parseBoundedJson(rootBytes)); } catch { return fail(503, 'publication-invalid', UNREADABLE_MAP_DATA.root); }
    root = {
      model: parsed.model, buildId: parsed.buildId, frameIds: parsed.frames.map(item => item.id),
      framesById: new Map(parsed.frames.map(item => [item.id, item])), layout: parsed.layout
    };
    rootCache.set(rootKey, root, rootBytes.byteLength + 256, until);
  }
  if (root.model !== m.model || root.buildId !== m.buildId || root.frameIds.length !== expectedFrames.length || root.frameIds.some((id, i) => id !== expectedFrames[i])) {
    return fail(503, 'publication-invalid', 'Wind descriptor identity mismatch');
  }
  return root;
}

async function loadFrame(bucket: R2Bucket, m: ManifestV5, entry: Entry, frame: string, ctx: WaitContext, signal: AbortSignal) {
  const { mapData, rootKey, prefix } = mapSource(m, entry);
  const expectedFrames = renderedFrames(m).map(item => item.id);
  if (!expectedFrames.includes(frame)) return fail(404, 'unknown-resource', 'Unknown numeric frame');
  ensureLive(entry.expiresAt);
  const until = Date.parse(entry.expiresAt);
  const rootBytes = await verified(bucket, `${prefix}/map-data.json`, mapData, WIND_ROOT_LIMIT, entry.expiresAt, ctx, signal);
  const root = rootFor(bucket, rootKey, rootBytes, until, m, expectedFrames);
  const ref = root.framesById.get(frame)!;
  const bytes = await verified(bucket, `${prefix}/map-data/${frame}.json`, ref, WIND_FRAME_LIMIT, entry.expiresAt, ctx, signal);
  const { native, fine } = gridsOf(m);
  const frameCache = perBucket(parsedFrames, bucket, () => new ByteCache(128, ISOLATE_CACHE_BUDGETS.windFrames));
  const frameKey = `${ref.sha256}:${ref.bytes}:${native.gridHash}:${fine.gridHash}`;
  let parsedFrame = frameCache.get(frameKey);
  if (!parsedFrame) {
    let descriptor;
    try {
      descriptor = parseWindFrame(bytes);
      assertWindFrameLayout(descriptor, { native: native.grid, fine: fine.grid });
    } catch { return fail(503, 'publication-invalid', UNREADABLE_MAP_DATA.frame); }
    if (descriptor.frame !== frame) return fail(503, 'publication-invalid', 'Wind frame identity mismatch');
    parsedFrame = { descriptor, parts: new Map(windFrameParts(descriptor).map(part => [part.kind, part.shards])) };
    frameCache.set(frameKey, parsedFrame, bytes.byteLength + 512, until);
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

/** The build's frame layout, `map-data/layout.json`; 404 when its frames' layouts differ. */
export async function frameLayout(bucket: R2Bucket, m: ManifestV5, entry: Entry, ctx: WaitContext, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  signal.throwIfAborted();
  ensureLive(entry.expiresAt);
  const { mapData, rootKey, prefix } = mapSource(m, entry);
  const { native, fine } = gridsOf(m);
  const expectedFrames = renderedFrames(m).map(item => item.id);
  const key = JSON.stringify([m.model, m.buildId, mapData.sha256, mapData.bytes, native.gridHash, fine.gridHash, expectedFrames]);
  const cache = perBucket(layouts, bucket, () => new ByteCache(32, ISOLATE_CACHE_BUDGETS.windLayouts));
  const hit = cache.get(key), differ = () => fail(404, 'unknown-resource', 'Frame layouts differ in this build');
  // An empty entry records a build whose layouts differ.
  if (hit) { countCacheHit(ctx); return hit.length ? hit.slice() : differ(); }
  const until = Date.parse(entry.expiresAt);
  const rootBytes = await verified(bucket, `${prefix}/map-data.json`, mapData, WIND_ROOT_LIMIT, entry.expiresAt, ctx, signal);
  const { layout } = rootFor(bucket, rootKey, rootBytes, until, m, expectedFrames);
  let bytes: Uint8Array = new Uint8Array(0);
  if (layout !== 'heterogeneous') {
    bytes = await verified(bucket, `${prefix}/map-data/layout.json`, layout, WIND_FRAME_LIMIT, entry.expiresAt, ctx, signal);
    try {
      assertWindFrameLayout(parseFrameLayout(bytes), { native: native.grid, fine: fine.grid });
    } catch { return fail(503, 'publication-invalid', 'Invalid wind layout'); }
  }
  ensureLive(entry.expiresAt);
  signal.throwIfAborted();
  cache.set(key, bytes, bytes.byteLength + 64, until);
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

interface WindSpan {
  readonly kind?: string;
  readonly start: number;
  readonly count: number;
}
interface WindSpanRange<S extends WindSpan> {
  readonly kind: string;
  readonly page: number;
  readonly spans: S[];
  readonly at: number;
  readonly offset: number;
  readonly length: number;
}
interface WindSpanRangeLimits {
  readonly maxRangeBytes: number;
  readonly maxGapBytes?: number;
}

/**
 * Groups ordered chunk spans into shard-local `windSpans` reads while preserving request order and
 * destination offsets (`at`). Starts a new group at any kind, page, or chunk-width change, any
 * overlap or descending span, or when joining exceeds `maxRangeBytes` or `maxGapBytes`. Valid
 * standalone spans wider than `maxRangeBytes` remain single-span groups.
 */
export function windSpanRanges<S extends WindSpan>(
  spans: readonly S[],
  chunkBytes: number | readonly number[],
  limits: WindSpanRangeLimits
): WindSpanRange<S>[] {
  if (typeof chunkBytes !== 'number' && chunkBytes.length !== spans.length) {
    throw new RangeError('Span chunk byte widths must match span count');
  }
  const maxGapBytes = limits.maxGapBytes ?? limits.maxRangeBytes;
  const groups: Array<{ kind: string; page: number; spans: S[]; at: number; offset: number; length: number }> = [];
  let at = 0, curWidth = 0;
  for (let i = 0; i < spans.length; i++) {
    const span = spans[i]!;
    const width = typeof chunkBytes === 'number' ? chunkBytes : chunkBytes[i]!;
    const kind = span.kind ?? '';
    const page = Math.floor(span.start / WIND_INDEX_ENTRIES);
    const group = groups.at(-1), head = group?.spans[0], tail = group?.spans.at(-1);
    const gapTiles = tail ? span.start - (tail.start + tail.count) : -1;
    const combinedBytes = head ? (span.start + span.count - head.start) * width : 0;
    if (group && head && tail && group.kind === kind && group.page === page && curWidth === width
      && gapTiles >= 0 && gapTiles * width <= maxGapBytes && combinedBytes <= limits.maxRangeBytes) {
      group.spans.push(span);
      group.length = combinedBytes;
    } else {
      const base = page * WIND_INDEX_ENTRIES;
      groups.push({ kind, page, spans: [span], at, offset: (span.start - base) * width, length: span.count * width });
      curWidth = width;
    }
    at += span.count * width;
  }
  return groups;
}

/**
 * Compact an authenticated span in its private response buffer. Read all original flags before
 * dropping the terrain and AGL planes. Neither the range cache nor the archive is projected.
 */
export function projectTops(body: Uint8Array, start: number, at: number, count: number): number {
  const cells = WIND_FINE_TILE_SIZE ** 2;
  for (let tile = 0; tile < count; tile++, start += cells * WIND_FINE_CELL_BYTES, at += FINE_TOP_BYTES) {
    const msl = start + FINE_CELL.liftMsl * cells;
    body.copyWithin(at, msl, msl + cells * 2);
    for (let i = 0; i < cells; i++) {
      const packed = body[start + FINE_CELL.packed * cells + i]!, flags = body[start + FINE_CELL.mslFlags * cells + i]!;
      if ((packed & ~(STATUS_MASK | FINE_CELL_OUTPUT)) || (packed & STATUS_MASK) === STATUS_NO_LIFT || body[start + 9 * cells + i] !== 0
        || !validLiftFlags(flags) || !validLiftFlags(body[start + FINE_CELL.aglFlags * cells + i]!))
        fail(503, 'publication-invalid', 'Invalid fine cell');
      body[at + 2 * cells + i] = packed & FINE_CELL_OUTPUT ? flags : STATUS_OUTSIDE;
    }
  }
  return at;
}

export async function windChunk(bucket: R2Bucket, m: ManifestV5, entry: Entry, frame: string, kind: string, tile: number, ctx: WaitContext, signal: AbortSignal, count = 1): Promise<Uint8Array<ArrayBuffer> & { etag?: string }> {
  return windSpans(bucket, m, entry, frame, kind, [{ start: tile, count }], ctx, signal);
}

// Hash once per range owner. Each waiter checks against the authenticated index.
const rangeDigests = new WeakMap<Uint8Array, string[]>();
type WindPair = readonly [Uint8Array, Uint8Array];
const pairs = new WeakMap<R2Bucket, MaterializedReads<WindPair>>();

/** Share a cold pair through the slower of the two reads. Neither read waits inside another binary read slot. */
function coldWind(bucket: R2Bucket, key: string, length: number, index: (abort: AbortSignal) => Promise<Uint8Array>,
  range: (abort: AbortSignal) => Promise<Uint8Array>, ctx: WaitContext, signal: AbortSignal): Promise<WindPair> {
  const reads = perBucket(pairs, bucket, () => MaterializedReads.groups<WindPair>(MAX_BINARY_READ_WAITERS));
  return reads.run(key, async owner => {
    // Leave room for both body readers. With no spare permit, wait for the index as usual.
    const release = reserveOptionalAllocation(length, length + WIND_INDEX_ENTRIES * 32);
    if (!release) return [await index(owner), await range(owner)];
    try { return await Promise.all([index(owner), range(owner)]); }
    finally { release(); }
  }, ctx, signal);
}

/**
 * Chunk spans of one shard, ascending and apart, read from R2 as one range and joined in order. Only the chunks asked
 * for are verified and returned; the bytes between them are read and dropped. With `into`, the chunks are written
 * to `into.body` at `into.at`.
 */
export async function windSpans(bucket: R2Bucket, m: ManifestV5, entry: Entry, frame: string, kind: string, spans: ReadonlyArray<{ start: number; count: number }>, ctx: WaitContext, signal: AbortSignal,
  into?: { body: Uint8Array; at: number }): Promise<Uint8Array<ArrayBuffer> & { etag?: string }> {
  const { parts, prefix } = await loadFrame(bucket, m, entry, frame, ctx, signal);
  const first = spans[0]!, last = spans.at(-1)!, page = Math.floor(first.start / WIND_INDEX_ENTRIES), shard = parts.get(kind)?.[page];
  const base = page * WIND_INDEX_ENTRIES, from = first.start - base, to = last.start + last.count - base;
  if (!shard || to > shard.count || spans.some((span, i) => span.count < 1 || span.start < (i ? spans[i - 1]!.start + spans[i - 1]!.count : base))) return fail(404, 'unknown-resource', 'Unknown wind chunk');
  const chunkBytes = shard.bytes / shard.count, offset = from * chunkBytes, length = (to - from) * chunkBytes;
  if (length > WIND_SPAN_MAX_BYTES) return fail(400, 'invalid-parameter', 'Wind chunk span exceeds byte budget');
  const path = `${prefix}/map-data/${frame}/${kind}-${page}`;
  const indexKey = `${path}.idx`, ref = { bytes: shard.count * 32, sha256: shard.indexSha256 };
  const index = (abort: AbortSignal) => verified(bucket, indexKey, ref, WIND_INDEX_ENTRIES * 32, entry.expiresAt, ctx, abort);
  const wanted = spans.flatMap(span => Array.from({ length: span.count }, (_, k) => span.start - base + k));
  const key = `${path}.bin`;
  const rangeKey = `wind-range:${key}:${shard.sha256}:${shard.bytes}:${shard.indexSha256}:${offset}:${length}:${wanted.join()}`;
  const range = (abort: AbortSignal) => binaryRead(bucket, rangeKey, async ownerSignal => {
    const read = await readVerifiedRange(bucket, key, shard, offset, length, ctx, ownerSignal, () => fail(503, 'publication-incomplete', 'Wind shard missing'));
    // One unbroken span is returned as read; spans apart are copied out of what lies between them.
    const whole = wanted.length === to - from, result = whole ? read : new Uint8Array(wanted.length * chunkBytes);
    const digests = [];
    for (const [k, index] of wanted.entries()) {
      const chunk = read.subarray((index - from) * chunkBytes, (index - from + 1) * chunkBytes);
      digests.push(await sha256Hex(chunk));
      if (!whole) result.set(chunk, k * chunkBytes);
    }
    ownerSignal.throwIfAborted();
    rangeDigests.set(result, digests);
    return result;
  }, ctx, abort);
  // Packs and estimates already fan out. Keep cached indexes on the single-read path.
  const cold = kind === 'wind' && !into && !ctx.limitIO && !windObjects(bucket).get(objectKey(indexKey, ref, WIND_INDEX_ENTRIES * 32));
  const [indexes, bytes] = cold ? await coldWind(bucket, rangeKey, length, index, range, ctx, signal) : [await index(signal), await range(signal)];
  const expected = wanted.map(i => hexSlice(indexes, i * 32, (i + 1) * 32));
  const digests = rangeDigests.get(bytes)!;
  if (expected.some((digest, i) => digest !== digests[i])) return fail(503, 'publication-invalid', 'Wind chunk digest mismatch');
  ensureLive(entry.expiresAt);
  signal.throwIfAborted();
  if (into) {
    into.body.set(bytes, into.at);
    return into.body.subarray(into.at, into.at + bytes.length) as Uint8Array<ArrayBuffer>;
  }
  return Object.assign(bytes.slice(), spans.length === 1 ? { etag: wanted.length === 1 ? expected[0]! : `${shard.sha256}-${first.start}-${last.start + last.count - 1}` } : {});
}

/** Static fine-grid DEM elevation (m MSL) at `(lat, lon)` from the build's numeric fine companion tiles, or null when absent or outside fine DEM coverage. */
export async function readPointFineTerrainM(
  bucket: R2Bucket, m: ManifestV5, entry: Entry, lat: number, lon: number, ctx: WaitContext, signal: AbortSignal, concurrency = 4
): Promise<number | null> {
  const mapData = optionalMapData(m, entry);
  if (!mapData) return null;
  const fine = m.surfaces.find(surface => surface.kind === 'fine');
  const firstFrame = renderedFrames(m)[0]?.id;
  if (!fine || !firstFrame) return null;
  const plan = planPreparedSample(fine.grid, prepareGridGeometry(fine.grid), lat, lon);
  if (!plan) return null;
  const { descriptor } = await loadFrame(bucket, m, entry, firstFrame, ctx, signal);
  if (!descriptor.fine?.length) return null;
  const { fineTileSize } = descriptor;
  const fineTotal = windLayout(fine.grid.width, fine.grid.height, fineTileSize);
  const mask = decodeTileMask(descriptor.fineMask, fineTotal.count);
  const neededSlots = fineTerrainSlots(fine.grid, plan, mask);
  const tileBytes = fineTotal.chunkBytes;
  const chunkCache = windObjects(bucket);
  const until = Date.parse(entry.expiresAt);
  const views = new Map<number, DataView>();
  await mapBounded(neededSlots, concurrency, signal, async (slot, reads) => {
    const chunkKey = JSON.stringify(['fine-terrain-chunk', m.model, m.buildId, mapData.sha256, mapData.bytes, firstFrame, slot]);
    let bytes = chunkCache.get(chunkKey);
    if (bytes) {
      countCacheHit(ctx);
    } else {
      const raw = await windChunk(bucket, m, entry, firstFrame, 'fine', slot, ctx, reads);
      if (raw.byteLength !== tileBytes) fail(503, 'publication-invalid', 'Invalid fine terrain chunk length');
      bytes = interleaveBytePlanesInPlace(raw, WIND_FINE_CELL_BYTES);
      chunkCache.set(chunkKey, bytes, bytes.byteLength, until);
    }
    views.set(slot, new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  });
  const terrain = sampleFineTerrain(fine.grid, plan, mask, views, validFineTerrain);
  if (terrain === 'invalid') fail(503, 'publication-invalid', 'Invalid fine terrain cell');
  return terrain.elevationM;
}
