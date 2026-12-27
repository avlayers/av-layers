import { sha256Hex, type ManifestV5 } from '@av/contracts';
import { historyKeys } from '@av/contracts/history';
import { LAUNCH_HEAD_BYTES, LAUNCH_ZOOM, launchFileKey, parseLaunchFile, type LaunchFileIndex } from '@av/contracts/launch-file';
import { ensureLive } from './http';
import { fail } from './problem';
import { binaryRead, ByteCache, countCacheHit, getR2Object, ISOLATE_CACHE_BUDGETS, perBucket, readObjectBytes, StorageUnavailableError, type WaitContext } from './resources';

/** A build without a file is asked about again after this long: the file lands minutes after the build publishes. */
const ABSENT_MS = 60_000;
/** An index's parsed header beside its rows. */
const HEADER_BYTES = 8 * 1024;
const indexes = new WeakMap<R2Bucket, ByteCache<string, LaunchFileIndex | 'absent'>>();
const notReady = (): never => fail(404, 'launches-not-ready', 'This run has no launch file yet');
const notKept = (): never => fail(404, 'not-kept', 'This run is not kept');
type Tile = { z: string; x: string; y: string };
type Out = Promise<{ bytes: Uint8Array<ArrayBuffer>; sha256: string }>;

/** One tile of a live build's launch file (`@av/contracts/launch-file`), as stored: `launches-not-ready` without a file, `no-launches` where the tile has none inside the model. */
export async function launchTile(bucket: R2Bucket, m: ManifestV5, tile: Tile, ctx: WaitContext, signal: AbortSignal): Out {
  const out = await readTile(bucket, { key: launchFileKey(m.model, m.buildId), manifest: m, until: Date.parse(m.expiresAt), missing: notReady }, tile, ctx, signal);
  ensureLive(m.expiresAt);
  return out;
}

/** One tile of a kept run's launch file in the launch history; `not-kept` once it is withdrawn. Indexes are held until `until`. */
export function historyTile(bucket: R2Bucket, m: ManifestV5, until: number, tile: Tile, ctx: WaitContext, signal: AbortSignal): Out {
  return readTile(bucket, { key: historyKeys(m.model, m.buildId).file, manifest: m, until, missing: notKept }, tile, ctx, signal);
}

async function readTile(bucket: R2Bucket, { key: file, manifest: m, until, missing }: { key: string; manifest: ManifestV5; until: number; missing: () => never }, { z, x, y }: Tile, ctx: WaitContext, signal: AbortSignal): Out {
  if (z !== String(LAUNCH_ZOOM) || ![x, y].every(v => /^(0|[1-9]\d{0,2})$/.test(v) && Number(v) < 2 ** LAUNCH_ZOOM)) fail(400, 'invalid-tile', 'Invalid launch tile address');
  const cache = perBucket(indexes, bucket, () => new ByteCache(16, ISOLATE_CACHE_BUDGETS.launchIndexes));
  const range = (offset: number, length: number) => binaryRead(bucket, JSON.stringify(['launches', file, offset, length]), async owner => {
    const object = await getR2Object(bucket, file, ctx, { range: { offset, length } });
    if (!object || !('body' in object)) return new Uint8Array(0);
    return readObjectBytes(object, length, true, ctx, owner);
  }, ctx, signal);
  let index = cache.get(file);
  if (index) countCacheHit(ctx);
  else {
    const head = await range(0, LAUNCH_HEAD_BYTES);
    if (!head.length) cache.set(file, index = 'absent', 64, Date.now() + ABSENT_MS);
    else {
      try { index = parseLaunchFile(head); } catch { return fail(503, 'publication-invalid', 'Invalid launch file'); }
      const { header, bytes } = index;
      if (header.model !== m.model || header.buildId !== m.buildId || header.frames.length !== m.frames.length || header.frames.some((id, i) => id !== m.frames[i]!.id)) {
        return fail(503, 'publication-invalid', 'Launch file identity mismatch');
      }
      cache.set(file, index, bytes + HEADER_BYTES, until);
    }
  }
  if (index === 'absent') return missing();
  const tile = index.tile(Number(x), Number(y));
  if (!tile) return fail(404, 'no-launches', `No named launch of site catalogue ${index.header.sites} in this tile is inside the model`);
  // Withdrawn, written anew or damaged since its index was read: the next request reads the index again.
  const bytes = await range(tile.offset, tile.bytes).catch((error: unknown) => { if (error instanceof StorageUnavailableError) cache.delete(file); throw error; });
  if (await sha256Hex(bytes) !== tile.sha256) {
    cache.delete(file);
    return bytes.length ? fail(503, 'publication-invalid', 'Launch tile digest mismatch') : missing();
  }
  signal.throwIfAborted();
  return { bytes: bytes as Uint8Array<ArrayBuffer>, sha256: tile.sha256 };
}
