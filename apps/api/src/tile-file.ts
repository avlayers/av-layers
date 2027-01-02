import { sha256Hex, type ManifestV5 } from '@av/contracts';
import type { LaunchFileIndex } from '@av/contracts/launch-file';
import type { XcFileIndex } from '@av/contracts/xc-file';
import { fail, Problem } from './problem';
import { binaryRead, countCacheHit, getR2Object, readObjectBytes, StorageUnavailableError, type ByteCache, type WaitContext } from './resources';

/** A post-publish file can appear minutes after the build lands. */
export const ABSENT_MS = 60_000;
export interface TileAddress { readonly z: string; readonly x: string; readonly y: string }
interface TileRange { readonly offset: number; readonly bytes: number; readonly sha256: string }

export function validTile({ z, x, y }: TileAddress, zoom: number): boolean {
  return z === String(zoom) && [x, y].every(v => /^(0|[1-9]\d{0,2})$/.test(v) && Number(v) < 2 ** zoom);
}

/** Only cache a matching index. A withdrawn or damaged tile invalidates it. */
export async function readTileFile<T extends LaunchFileIndex | XcFileIndex>(
  bucket: R2Bucket, file: string, m: ManifestV5, ctx: WaitContext, signal: AbortSignal,
  options: {
    kind: 'launches' | 'xc'; cache: ByteCache<string, T | 'absent'>; headBytes: number; headerCharge: number;
    parse: (head: Uint8Array) => T; frames: () => ManifestV5['frames']; tile: (index: T) => TileRange;
    until: number; absentUntil?: number; missing: () => never;
  }
) {
  const { kind, cache, missing } = options;
  const range = (offset: number, length: number, exact = false) => binaryRead(bucket, JSON.stringify([kind, file, offset, length, exact]), async owner => {
    const object = await getR2Object(bucket, file, ctx, { range: { offset, length } });
    if (!object || !('body' in object)) return new Uint8Array(0);
    const knownSize = Number.isSafeInteger(object.size) && object.size >= 0;
    if (exact && knownSize && object.size < offset + length) {
      void object.body.cancel().catch(() => {});
      return fail(503, 'publication-invalid', kind === 'xc' ? 'XC tile truncated in storage' : 'Launch tile truncated in storage');
    }
    const expected = exact ? length : knownSize ? Math.min(length, Math.max(0, object.size - offset)) : length;
    return readObjectBytes(object, expected, 'exact', ctx, owner);
  }, ctx, signal);

  let index = cache.get(file);
  if (index) countCacheHit(ctx);
  else {
    const head = await range(0, options.headBytes);
    if (!head.length) cache.set(file, index = 'absent', 64, Math.min(options.absentUntil ?? Infinity, Date.now() + ABSENT_MS));
    else {
      try { index = options.parse(head); } catch { return fail(503, 'publication-invalid', kind === 'xc' ? 'Invalid XC file' : 'Invalid launch file'); }
      const { header, bytes } = index, frames = options.frames();
      if (header.model !== m.model || header.buildId !== m.buildId || header.frames.length !== frames.length
        || header.frames.some((id, i) => id !== frames[i]!.id)) {
        return fail(503, 'publication-invalid', kind === 'xc' ? 'XC file identity mismatch' : 'Launch file identity mismatch');
      }
      cache.set(file, index, bytes + options.headerCharge, options.until);
    }
  }
  if (index === 'absent') return missing();
  const tile = options.tile(index);
  const bytes = await range(tile.offset, tile.bytes, true).catch((error: unknown) => {
    if (error instanceof StorageUnavailableError || error instanceof Problem) cache.delete(file);
    throw error;
  });
  if (!bytes.length || await sha256Hex(bytes) !== tile.sha256) {
    cache.delete(file);
    if (!bytes.length) return missing();
    return fail(503, 'publication-invalid', kind === 'xc' ? 'XC tile digest mismatch' : 'Launch tile digest mismatch');
  }
  return { index, tile: { bytes: bytes as Uint8Array<ArrayBuffer>, sha256: tile.sha256 } };
}
