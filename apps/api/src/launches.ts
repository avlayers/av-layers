import type { ManifestV5 } from '@av/contracts';
import { historyKeys } from '@av/contracts/history';
import { LAUNCH_HEAD_BYTES, LAUNCH_ZOOM, launchFileKey, parseLaunchFile, type LaunchFileIndex } from '@av/contracts/launch-file';
import { ensureLive } from './http';
import { fail } from './problem';
import { ByteCache, ISOLATE_CACHE_BUDGETS, perBucket, type WaitContext } from './resources';
import { readTileFile, validTile, type TileAddress } from './tile-file';

const indexes = new WeakMap<R2Bucket, ByteCache<string, LaunchFileIndex | 'absent'>>();
const notReady = (): never => fail(404, 'launches-not-ready', 'This run has no launch file yet');
const notKept = (): never => fail(404, 'not-kept', 'This run is not kept');
type Out = Promise<{ bytes: Uint8Array<ArrayBuffer>; sha256: string }>;

/** One tile of a live build's launch file (`@av/contracts/launch-file`), as stored: `launches-not-ready` without a file, `no-launches` where the tile has none inside the model. */
export async function launchTile(bucket: R2Bucket, m: ManifestV5, tile: TileAddress, ctx: WaitContext, signal: AbortSignal): Out {
  const out = await readTile(bucket, { key: launchFileKey(m.model, m.buildId), manifest: m, until: Date.parse(m.expiresAt), missing: notReady }, tile, ctx, signal);
  ensureLive(m.expiresAt);
  return out;
}

/** One tile of a kept run's launch file in the launch history; `not-kept` once it is withdrawn. Indexes are held until `until`. */
export function historyTile(bucket: R2Bucket, m: ManifestV5, until: number, tile: TileAddress, ctx: WaitContext, signal: AbortSignal): Out {
  return readTile(bucket, { key: historyKeys(m.model, m.buildId).file, manifest: m, until, missing: notKept }, tile, ctx, signal);
}

async function readTile(bucket: R2Bucket, { key: file, manifest: m, until, missing }: { key: string; manifest: ManifestV5; until: number; missing: () => never }, address: TileAddress, ctx: WaitContext, signal: AbortSignal): Out {
  if (!validTile(address, LAUNCH_ZOOM)) fail(400, 'invalid-tile', 'Invalid launch tile address');
  const cache = perBucket(indexes, bucket, () => new ByteCache(16, ISOLATE_CACHE_BUDGETS.launchIndexes));
  const result = await readTileFile(bucket, file, m, ctx, signal, {
    kind: 'launches', cache, headBytes: LAUNCH_HEAD_BYTES, headerCharge: 8 * 1024, parse: parseLaunchFile,
    frames: () => m.frames, until, missing,
    tile: index => index.tile(Number(address.x), Number(address.y))
      ?? fail(404, 'no-launches', `No named launch of site catalogue ${index.header.sites} in this tile is inside the model`)
  });
  signal.throwIfAborted();
  return result;
}
