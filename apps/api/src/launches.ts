import { sha256Hex, type ManifestV5 } from '@av/contracts';
import { LAUNCH_HEAD_BYTES, LAUNCH_ZOOM, launchFileKey, parseLaunchFile, type LaunchFileIndex } from '@av/contracts/launch-weeks';
import { ensureLive } from './http';
import { fail } from './problem';
import { binaryRead, ByteCache, countCacheHit, getR2Object, ISOLATE_CACHE_BUDGETS, perBucket, readObjectBytes, type WaitContext } from './resources';

/** A build without a file is asked about again after this long: the file lands minutes after the build publishes. */
const ABSENT_MS = 60_000;
/** An index's parsed header beside its rows. */
const HEADER_BYTES = 8 * 1024;
const indexes = new WeakMap<R2Bucket, ByteCache<string, LaunchFileIndex | 'absent'>>();
const notReady = (): never => fail(404, 'launches-not-ready', 'This run has no launch file yet');

/** One tile of the build's launch file (`@av/contracts/launch-weeks`), as stored: `launches-not-ready` without a file, `no-launches` where the tile has none. */
export async function launchTile(bucket: R2Bucket, m: ManifestV5, { z, x, y }: { z: string; x: string; y: string }, ctx: WaitContext, signal: AbortSignal): Promise<{ bytes: Uint8Array<ArrayBuffer>; sha256: string }> {
  if (z !== String(LAUNCH_ZOOM) || ![x, y].every(v => /^(0|[1-9]\d{0,2})$/.test(v) && Number(v) < 2 ** LAUNCH_ZOOM)) fail(400, 'invalid-tile', 'Invalid launch tile address');
  const file = launchFileKey(m.model, m.buildId), cache = perBucket(indexes, bucket, () => new ByteCache(16, ISOLATE_CACHE_BUDGETS.launchIndexes));
  const range = (offset: number, length: number, exact: boolean) => binaryRead(bucket, JSON.stringify(['launches', file, offset, length]), async owner => {
    const object = await getR2Object(bucket, file, ctx, { range: { offset, length } });
    if (!object || !('body' in object)) return new Uint8Array(0);
    const bytes = await readObjectBytes(object, length, true, ctx, owner);
    if (exact && bytes.length !== length) fail(503, 'publication-invalid', 'Launch file is cut short');
    return bytes;
  }, ctx, signal);
  let index = cache.get(file);
  if (index) countCacheHit(ctx);
  else {
    const head = await range(0, LAUNCH_HEAD_BYTES, false);
    if (!head.length) cache.set(file, index = 'absent', 64, Date.now() + ABSENT_MS);
    else {
      try { index = parseLaunchFile(head); } catch { return fail(503, 'publication-invalid', 'Invalid launch file'); }
      const { header, bytes } = index;
      if (header.model !== m.model || header.buildId !== m.buildId || header.frames.length !== m.frames.length || header.frames.some((id, i) => id !== m.frames[i]!.id)) {
        return fail(503, 'publication-invalid', 'Launch file identity mismatch');
      }
      cache.set(file, index, bytes + HEADER_BYTES, Date.parse(m.expiresAt));
    }
  }
  if (index === 'absent') return notReady();
  const tile = index.tile(Number(x), Number(y));
  if (!tile) return fail(404, 'no-launches', 'No launches in this tile');
  const bytes = await range(tile.offset, tile.bytes, true);
  // The file was withdrawn after its index was read.
  if (!bytes.length) { cache.delete(file); return notReady(); }
  if (await sha256Hex(bytes) !== tile.sha256) return fail(503, 'publication-invalid', 'Launch tile digest mismatch');
  ensureLive(m.expiresAt);
  signal.throwIfAborted();
  return { bytes: bytes as Uint8Array<ArrayBuffer>, sha256: tile.sha256 };
}
