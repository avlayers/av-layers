import { renderedFrames, ResourceLimitError, sameObjectRef, sha256Hex, type ManifestV5, type StoredModelPointer } from '@av/contracts';
import {
  parseRouteWeatherIndex, routeWeatherKey, routeWeatherLayout, routeWeatherPrefix, ROUTE_INDEX_LIMIT, ROUTE_RANGE_LIMIT, type RouteWeatherVersion
} from '@av/contracts/route-weather';
import { runBounded, type RouteWindowReader, type XcFrameMeta } from '@av/xc';
import { ensureLive } from './http';
import { fail } from './problem';
import { binaryRead, ByteCache, countCacheHit, getR2Object, ISOLATE_CACHE_BUDGETS, perBucket, readBoundedStream, readObjectBytes, readVerifiedRange, reserveOptionalAllocation, type WaitContext } from './resources';
import { ABSENT_MS } from './tile-file';

type Entry = StoredModelPointer['retained'][number];
const invalid = (): never => fail(503, 'publication-invalid', 'Invalid route weather');
export class PrunedRouteWeather extends Error {}

const indexes = new WeakMap<R2Bucket, ByteCache<string, Uint8Array>>();
const routeIndexes = (bucket: R2Bucket) => perBucket(indexes, bucket, () => new ByteCache(32, ISOLATE_CACHE_BUDGETS.routeIndexes)); // v4 and v3 per build while v3 drains (#1987)

/** The directory is published last, outside the locked build. Cache its verified bytes apart from the map objects, which it would crowd out. */
async function directory(bucket: R2Bucket, key: string, id: string, m: ManifestV5, entry: Entry, version: RouteWeatherVersion, ctx: WaitContext, signal: AbortSignal) {
  const map = entry.mapData!;
  const cache = routeIndexes(bucket);
  let bytes = cache.get(id);
  if (bytes) countCacheHit(ctx);
  else {
    bytes = await binaryRead(bucket, id, async owner => {
      const object = await getR2Object(bucket, key, ctx);
      if (!object) return new Uint8Array(0);
      const raw = await readObjectBytes(object, ROUTE_INDEX_LIMIT, false, ctx, owner);
      if (!raw.length || await sha256Hex(raw) !== object.customMetadata?.sha256) return invalid();
      return raw;
    }, ctx, signal);
    cache.set(id, bytes, bytes.length || 64, bytes.length ? Date.parse(entry.expiresAt) : Date.now() + ABSENT_MS);
  }
  if (!bytes.length) return;
  try { return parseRouteWeatherIndex(bytes, m, map, version); }
  catch { cache.delete(id); return invalid(); }
}

type Row = { from: number; to: number; length: number };
type RecordRef = ReturnType<ReturnType<typeof parseRouteWeatherIndex>>;

/** Join only touching ranges within the same part. Verify each member separately before decoding it. */
function ranges(tiles: Map<number, Row[]>, index: ReturnType<typeof parseRouteWeatherIndex>, window: number, limit: number) {
  const groups: { first: RecordRef; bytes: number; records: { ref: RecordRef; rows: Row[] }[] }[] = [];
  for (const [slot, rows] of tiles) {
    const ref = index(slot, window), last = groups.at(-1);
    if (last && last.first.part === ref.part && last.first.offset + last.bytes === ref.offset && last.bytes + ref.bytes <= limit) {
      last.records.push({ ref, rows });
      last.bytes += ref.bytes;
    } else groups.push({ first: ref, bytes: ref.bytes, records: [{ ref, rows }] });
  }
  return groups;
}

async function unpack(bytes: Uint8Array, recordBytes: number, signal: AbortSignal) {
  try {
    const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
    return await readBoundedStream(stream, recordBytes, undefined, { exactLength: true, signal });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ResourceLimitError) throw error;
    return invalid();
  }
}

/** Scatter only the selected cells and hours into the existing XC reducer. A pruned copy falls back as a whole. */
export function routeWeather(bucket: R2Bucket, m: ManifestV5, entry: Entry, frames: readonly XcFrameMeta[], ctx: WaitContext, signal: AbortSignal) {
  if (entry.mapData && m.mapData && !sameObjectRef(m.mapData, entry.mapData)) {
    fail(503, 'publication-invalid', 'Wind descriptor identity mismatch');
  }
  const layout = routeWeatherLayout(m);
  if (!layout || !entry.mapData || !frames.length) return;
  const map = entry.mapData;
  const copy = (version: RouteWeatherVersion) => {
    const prefix = routeWeatherPrefix(m.model, m.buildId, version), key = routeWeatherKey(prefix);
    return { version, prefix, key, id: `${key}:${map.sha256}:${map.bytes}` };
  };
  /** Read `v4` where the build has it, else `v3`, asking for both at once so neither waits (#1987). Remove `v3` when its copies expire. */
  const copies = [copy('v4'), copy('v3')] as const;
  const { tile, hours, cellBytes, recordBytes } = layout;
  let release: (() => void) | undefined;

  const read = async (xs: Int32Array, ys: Int32Array) => {
    ensureLive(entry.expiresAt);
    const all = renderedFrames(m);
    const indices = frames.map(f => all.findIndex(frame => frame.id === f.id));
    if (indices.some((h, i) => h < 0 || (i && h <= indices[i - 1]!))) return invalid();
    const frameBytes = xs.length * ys.length * cellBytes;
    const capacity = Math.min(hours, frames.length);
    release = reserveOptionalAllocation(frameBytes * capacity);
    if (!release) return;
    const found = copies.map(c => directory(bucket, c.key, c.id, m, entry, c.version, ctx, signal));
    found[1]!.catch(() => {}); // awaited only where the build has no v4 copy
    let pick = 0, index = await found[0];
    if (!index) index = await found[pick = 1];
    if (!index) { release(); release = undefined; return; }
    const { prefix, id, version } = copies[pick]!;

    // One copy per contiguous tile row. A wrapped or clipped row can start anywhere in the tile.
    const tiles = new Map<number, Row[]>();
    for (let y = 0; y < ys.length; y++) for (let x = 0; x < xs.length;) {
      const col = xs[x]!, row = ys[y]!;
      const slot = Math.floor(row / tile) * layout.columns + Math.floor(col / tile);
      const from = (row % tile * tile + col % tile) * cellBytes;
      const to = (y * xs.length + x) * cellBytes;
      let count = 1;
      while (col % tile + count < tile && xs[x + count] === col + count) count++;
      if (!tiles.has(slot)) tiles.set(slot, []);
      tiles.get(slot)!.push({ from, to, length: count * cellBytes });
      x += count;
    }
    // The reducer consumes frames in order. Reuse the same bounded storage for every time window.
    const result = Array.from({ length: capacity }, () => new Uint8Array(frameBytes));
    let end = 0, start = 0;
    const reader: RouteWindowReader = Object.assign(async (frame: number) => {
      if (frame < end) return result[frame - start]!;
      start = frame;
      const window = Math.floor(indices[frame]! / hours);
      while (end < indices.length && Math.floor(indices[end]! / hours) === window) end++;
      // Drain started ranges before fallback. A missing part must not mask a concurrent integrity error.
      let pruned = false;
      const jobs = ranges(tiles, index, window, layout.spatial ? ROUTE_RANGE_LIMIT : 0);
      await runBounded(jobs, 4, signal, async ({ first, bytes, records }, work) => {
        if (pruned) return;
        const part = routeWeatherKey(prefix, first.part);
        const raw = await binaryRead(bucket, `${part}:${first.stored.sha256}:${first.stored.bytes}:${first.offset}:${bytes}`, owner =>
          readVerifiedRange(bucket, part, first.stored, first.offset, bytes, ctx, owner, () => { throw new PrunedRouteWeather(); }), ctx, work
        ).catch(error => {
          if (!(error instanceof PrunedRouteWeather)) throw error;
          pruned = true;
        });
        if (!raw) return;
        for (const { ref, rows } of records) {
          work.throwIfAborted();
          const offset = ref.offset - first.offset, member = raw.subarray(offset, offset + ref.bytes);
          if (await sha256Hex(member) !== ref.sha256) return invalid();
          const block = await unpack(member, recordBytes, work);
          for (let f = start; f < end; f++) {
            const base = (indices[f]! % hours) * tile * tile * cellBytes;
            for (const { from, to, length } of rows) {
              result[f - start]!.set(block.subarray(base + from, base + from + length), to);
            }
          }
        }
      });
      ensureLive(entry.expiresAt);
      if (pruned) {
        routeIndexes(bucket).set(id, new Uint8Array(0), 64, Date.now() + ABSENT_MS);
        throw new PrunedRouteWeather();
      }
      if (ctx.metrics && end === frames.length) ctx.metrics.routeWeather = true;
      return result[0]!;
    }, { version });
    return reader;
  };
  return { read, release() { release?.(); release = undefined; } };
}
