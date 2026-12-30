import { renderedFrames, type ManifestV5 } from '@av/contracts';
import {
  parseXcFile, XC_DETAIL_ZOOM, XC_HEAD_BYTES, XC_OVERVIEW_ZOOM, xcFileKey, type XcFileIndex
} from '@av/contracts/xc-file';
import { ensureLive } from './http';
import { fail } from './problem';
import { ByteCache, ISOLATE_CACHE_BUDGETS, perBucket, type WaitContext } from './resources';
import { readTileFile, validTile, type TileAddress } from './tile-file';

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
  const until = Date.parse(m.expiresAt);
  const result = await readTileFile(bucket, file, m, ctx, signal, {
    kind: 'xc', cache, headBytes: XC_HEAD_BYTES, headerCharge: 4 * 1024, parse: parseXcFile,
    frames: () => renderedFrames(m), until, absentUntil: until, missing: notReady,
    tile: index => index.tile(Number(address.z), Number(address.x), Number(address.y))
      ?? fail(404, 'no-xc', 'No covered XC cells in this tile')
  });
  ensureLive(m.expiresAt);
  signal.throwIfAborted();
  return result;
}
