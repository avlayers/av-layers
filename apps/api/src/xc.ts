import { renderedFrames, sha256Hex, type ManifestV5 } from '@av/contracts';
import {
  parseXcFile, XC_DETAIL_ZOOM, XC_HEAD_BYTES, XC_OVERVIEW_ZOOM, xcFileKey, type XcFileIndex
} from '@av/contracts/xc-file';
import { ensureLive } from './http';
import { fail } from './problem';
import {
  binaryRead, ByteCache, countCacheHit, getR2Object, ISOLATE_CACHE_BUDGETS,
  perBucket, readObjectBytes, StorageUnavailableError, type WaitContext
} from './resources';

const ABSENT_MS = 60_000;
const HEADER_BYTES = 4 * 1024;
const INT_PARAM = /^(0|[1-9]\d{0,2})$/;
const indexes = new WeakMap<R2Bucket, ByteCache<string, XcFileIndex | 'absent'>>();
const notReady = (): never => fail(404, 'xc-not-ready', 'This run has no XC file yet');

interface TileCoord { readonly z: string; readonly x: string; readonly y: string }

/**
 * Serves one tile (`0/0/0` domain overview or `5/{x}/{y}` detail tile) of `xc/v1/{model}/{buildId}.bin` as stored:
 * `404 xc-not-ready` before the post-publish file lands, `404 no-xc` outside the model's covered detail tiles.
 */
export async function xcTile(
  bucket: R2Bucket,
  m: ManifestV5,
  { z, x, y }: TileCoord,
  ctx: WaitContext,
  signal: AbortSignal
): Promise<{ bytes: Uint8Array<ArrayBuffer>; sha256: string }> {
  if (![z, x, y].every(v => INT_PARAM.test(v))) fail(400, 'invalid-tile', 'Invalid XC tile address');
  const zn = Number(z), xn = Number(x), yn = Number(y);
  const validOverview = zn === XC_OVERVIEW_ZOOM && xn === 0 && yn === 0;
  const validDetail = zn === XC_DETAIL_ZOOM && xn < 2 ** XC_DETAIL_ZOOM && yn < 2 ** XC_DETAIL_ZOOM;
  if (!validOverview && !validDetail) fail(400, 'invalid-tile', 'Invalid XC tile address');

  const file = xcFileKey(m.model, m.buildId);
  const cache = perBucket(indexes, bucket, () => new ByteCache(16, ISOLATE_CACHE_BUDGETS.xcIndexes));
  const range = (offset: number, length: number) => binaryRead(bucket, JSON.stringify(['xc', file, offset, length]), async owner => {
    const object = await getR2Object(bucket, file, ctx, { range: { offset, length } });
    if (!object || !('body' in object)) return new Uint8Array(0);
    return readObjectBytes(object, length, true, ctx, owner);
  }, ctx, signal);

  const until = Date.parse(m.expiresAt);
  let index = cache.get(file);
  if (index) countCacheHit(ctx);
  else {
    const head = await range(0, XC_HEAD_BYTES);
    if (!head.length) cache.set(file, index = 'absent', 64, Math.min(until, Date.now() + ABSENT_MS));
    else {
      try { index = parseXcFile(head); } catch { return fail(503, 'publication-invalid', 'Invalid XC file'); }
      const { header, bytes } = index, mapFrames = renderedFrames(m);
      if (header.model !== m.model || header.buildId !== m.buildId || header.frames.length !== mapFrames.length
        || header.frames.some((id, i) => id !== mapFrames[i]!.id)) {
        return fail(503, 'publication-invalid', 'XC file identity mismatch');
      }
      cache.set(file, index, bytes + HEADER_BYTES, until);
    }
  }
  if (index === 'absent') return notReady();
  const tile = index.tile(zn, xn, yn);
  if (!tile) return fail(404, 'no-xc', 'No covered XC cells in this tile');
  const bytes = await range(tile.offset, tile.bytes).catch((error: unknown) => {
    if (error instanceof StorageUnavailableError) cache.delete(file);
    throw error;
  });
  if (await sha256Hex(bytes) !== tile.sha256) {
    cache.delete(file);
    return bytes.length ? fail(503, 'publication-invalid', 'XC tile digest mismatch') : notReady();
  }
  ensureLive(m.expiresAt);
  signal.throwIfAborted();
  return { bytes: bytes as Uint8Array<ArrayBuffer>, sha256: tile.sha256 };
}
