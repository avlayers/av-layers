import { renderedFrames, type ManifestV5 } from '@av/contracts';
import {
  parseXcFile, XC_DETAIL_ZOOM, XC_HEAD_BYTES, XC_OVERVIEW_ZOOM, xcFileKey, type XcFileIndex
} from '@av/contracts/xc-file';
import { ensureLive } from './http';
import { fail } from './problem';
import { ByteCache, countCacheHit, ISOLATE_CACHE_BUDGETS, perBucket, type WaitContext } from './resources';
import { ABSENT_MS, tileRanges, validTile, type TileAddress } from './tile-file';

const HEADER_BYTES = 4 * 1024;
const indexes = new WeakMap<R2Bucket, ByteCache<string, XcFileIndex | 'absent'>>();
const notReady = (): never => fail(404, 'xc-not-ready', 'This run has no XC file yet');

/**
 * Serves one tile (`0/0/0` domain overview or `5/{x}/{y}` detail tile) of `xc/v1/{model}/{buildId}.bin` as stored:
 * `404 xc-not-ready` before the post-publish file lands, `404 no-xc` outside the model's covered detail tiles.
 */
export async function xcTile(
  bucket: R2Bucket,
  m: ManifestV5,
  address: TileAddress,
  ctx: WaitContext,
  signal: AbortSignal
): Promise<{ bytes: Uint8Array<ArrayBuffer>; sha256: string }> {
  if (!validTile(address, XC_OVERVIEW_ZOOM) && !validTile(address, XC_DETAIL_ZOOM)) fail(400, 'invalid-tile', 'Invalid XC tile address');
  const file = xcFileKey(m.model, m.buildId);
  const cache = perBucket(indexes, bucket, () => new ByteCache(16, ISOLATE_CACHE_BUDGETS.xcIndexes));
  const { range, verified } = tileRanges(bucket, 'xc', file, ctx, signal);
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
  const tile = index.tile(Number(address.z), Number(address.x), Number(address.y));
  if (!tile) return fail(404, 'no-xc', 'No covered XC cells in this tile');
  const result = await verified(tile, () => cache.delete(file), notReady);
  ensureLive(m.expiresAt);
  signal.throwIfAborted();
  return result;
}
