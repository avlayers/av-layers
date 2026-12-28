import { renderedFrames, ResourceLimitError, sha256Hex, type ManifestV5, type StoredModelPointer } from '@av/contracts';
import {
  parseRouteWeatherIndex, routeWeatherKey, routeWeatherLayout, routeWeatherPrefix, ROUTE_CELL_BYTES, ROUTE_HOURS, ROUTE_INDEX_LIMIT, ROUTE_RECORD_BYTES, ROUTE_TILE
} from '@av/contracts/route-weather';
import { runBounded, type XcFrameMeta } from '@av/xc';
import { ensureLive } from './http';
import { fail } from './problem';
import { binaryRead, countCacheHit, getR2Object, readBoundedStream, readObjectBytes, readVerifiedRange, reserveOptionalAllocation, type WaitContext } from './resources';
import { ABSENT_MS } from './tile-file';
import { windObjects } from './wind-data';

type Entry = StoredModelPointer['retained'][number];
const invalid = (): never => fail(503, 'publication-invalid', 'Invalid route weather');
class Pruned extends Error {}

/** The directory is published last, outside the locked build. Cache its verified bytes with the other map objects. */
async function directory(bucket: R2Bucket, key: string, id: string, m: ManifestV5, entry: Entry, ctx: WaitContext, signal: AbortSignal) {
  const map = entry.mapData!;
  const cache = windObjects(bucket);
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
  try { return parseRouteWeatherIndex(bytes, m, map); }
  catch { cache.delete(id); return invalid(); }
}

/** Scatter only the selected cells and hours into the existing XC reducer. A pruned copy falls back as a whole. */
export function routeWeather(bucket: R2Bucket, m: ManifestV5, entry: Entry, frames: readonly XcFrameMeta[], ctx: WaitContext, signal: AbortSignal) {
  const layout = routeWeatherLayout(m);
  if (!layout || !entry.mapData || frames.length < 3) return;
  const prefix = routeWeatherPrefix(m.model, m.buildId);
  const key = routeWeatherKey(prefix), id = `${key}:${entry.mapData.sha256}`;
  let release: (() => void) | undefined;
  const read = async (xs: Int32Array, ys: Int32Array) => {
    ensureLive(entry.expiresAt);
    const frameBytes = xs.length * ys.length * ROUTE_CELL_BYTES;
    release = reserveOptionalAllocation(frameBytes * frames.length);
    if (!release) return;
    let complete = false;
    try {
      const index = await directory(bucket, key, id, m, entry, ctx, signal);
      if (!index) return;
      const tiles = new Map<number, number[]>(), windows = new Map<number, number[]>();
      const all = renderedFrames(m);
      const indices = frames.map(f => all.findIndex(frame => frame.id === f.id));
      for (let f = 0; f < frames.length; f++) {
        const hour = indices[f]!;
        if (hour < 0) return invalid();
        const window = Math.floor(hour / ROUTE_HOURS);
        if (!windows.has(window)) windows.set(window, []);
        windows.get(window)!.push(f);
      }
      for (let y = 0; y < ys.length; y++) for (let x = 0; x < xs.length; x++) {
        const tile = Math.floor(ys[y]! / ROUTE_TILE) * layout.columns + Math.floor(xs[x]! / ROUTE_TILE);
        if (!tiles.has(tile)) tiles.set(tile, []);
        tiles.get(tile)!.push(y * xs.length + x);
      }
      const result = frames.map(() => new Uint8Array(frameBytes));
      const jobs = [...tiles].flatMap(([tile, cells]) => [...windows].map(([window, hours]) => ({ ref: index(tile, window), cells, hours })));
      // Drain started ranges before fallback. A missing part must not mask a concurrent integrity error.
      let pruned = false;
      await runBounded(jobs, 4, signal, async ({ ref, cells, hours }, work) => {
        if (pruned) return;
        const part = routeWeatherKey(prefix, ref.part);
        const bytes = await binaryRead(bucket, `${part}:${ref.offset}:${ref.sha256}`, async owner => {
          const raw = await readVerifiedRange(bucket, part, ref.stored, ref.offset, ref.bytes, ctx, owner, () => { throw new Pruned(); });
          if (await sha256Hex(raw) !== ref.sha256) return invalid();
          return raw;
        }, ctx, work).catch(error => {
          if (!(error instanceof Pruned)) throw error;
          pruned = true;
        });
        if (!bytes) return;
        let block;
        try {
          const stream = new Blob([bytes as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('gzip'));
          block = await readBoundedStream(stream, ROUTE_RECORD_BYTES, undefined, { exactLength: true, signal: work });
        } catch (error) {
          work.throwIfAborted();
          if (error instanceof ResourceLimitError) throw error;
          return invalid();
        }
        for (const f of hours) {
          const h = indices[f]! % ROUTE_HOURS;
          for (const cell of cells) {
            const row = ys[Math.floor(cell / xs.length)]! % ROUTE_TILE, col = xs[cell % xs.length]! % ROUTE_TILE;
            const from = ((h * ROUTE_TILE + row) * ROUTE_TILE + col) * ROUTE_CELL_BYTES;
            result[f]!.set(block.subarray(from, from + ROUTE_CELL_BYTES), cell * ROUTE_CELL_BYTES);
          }
        }
      });
      ensureLive(entry.expiresAt);
      if (pruned) {
        windObjects(bucket).set(id, new Uint8Array(0), 64, Date.now() + ABSENT_MS);
        return;
      }
      if (ctx.metrics) ctx.metrics.routeWeather = true;
      complete = true;
      return result;
    } finally {
      if (!complete) { release(); release = undefined; }
    }
  };
  return { read, release() { release?.(); } };
}
