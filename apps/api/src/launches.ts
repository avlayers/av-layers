import { MAX_POINT_RESPONSE_BYTES, renderedFrames, type ManifestV5 } from '@av/contracts';
import { historyKeys } from '@av/contracts/history';
import { LAUNCH_HEAD_BYTES, LAUNCH_ZOOM, launchFileKey, launchHourKey, parseLaunchFile, type LaunchFileIndex } from '@av/contracts/launch-file';
import { readLaunchHour } from '@av/records/launch-hour';
import { deriveProfile, usesStoredCloudFlags } from './profile';
import { ensureLive, taggedJson } from './http';
import { fail } from './problem';
import { ByteCache, ISOLATE_CACHE_BUDGETS, perBucket, reserveAllocation, type WaitContext } from './resources';
import { readTileFile, validTile, type TileAddress } from './tile-file';

const indexes = new WeakMap<R2Bucket, ByteCache<string, LaunchFileIndex | 'absent'>>();
const notReady = (): never => fail(404, 'launches-not-ready', 'This run has no launch file yet');
const notKept = (): never => fail(404, 'not-kept', 'This run is not kept');
type Out = Promise<{ bytes: Uint8Array<ArrayBuffer>; sha256: string }>;

/** One tile of a live build's launch file (`@av/contracts/launch-file`), as stored: `launches-not-ready` without a file, `no-launches` where the tile has none inside the model. */
export async function launchTile(bucket: R2Bucket, m: ManifestV5, tile: TileAddress, ctx: WaitContext, signal: AbortSignal): Out {
  const out = await readTile(bucket, { key: launchFileKey(m.model, m.buildId), manifest: m, until: Date.parse(m.expiresAt), missing: notReady }, tile, ctx, signal);
  ensureLive(m.expiresAt);
  return out.tile;
}

/** One tile of a kept run's launch file in the launch history; `not-kept` once it is withdrawn. Indexes are held until `until`. */
export async function historyTile(bucket: R2Bucket, m: ManifestV5, until: number, tile: TileAddress, ctx: WaitContext, signal: AbortSignal): Out {
  return (await readTile(bucket, { key: historyKeys(m.model, m.buildId).file, manifest: m, until, missing: notKept }, tile, ctx, signal)).tile;
}

async function readTile(bucket: R2Bucket,
  { key: file, manifest: m, until, missing, frame }: { key: string; manifest: ManifestV5; until: number; missing: () => never; frame?: ManifestV5['frames'][number] },
  address: TileAddress, ctx: WaitContext, signal: AbortSignal) {
  if (!validTile(address, LAUNCH_ZOOM)) fail(400, 'invalid-tile', 'Invalid launch tile address');
  const cache = perBucket(indexes, bucket, () => new ByteCache(16, ISOLATE_CACHE_BUDGETS.launchIndexes));
  const result = await readTileFile(bucket, file, m, ctx, signal, {
    kind: 'launches', cache, headBytes: LAUNCH_HEAD_BYTES, headerCharge: 8 * 1024, parse: head => parseLaunchFile(head, frame ? 'hour' : 'run'),
    frames: () => frame ? [frame] : m.frames, until, missing,
    tile: index => index.tile(Number(address.x), Number(address.y))
      ?? fail(404, 'no-launches', `No launch tile for site catalogue ${index.header.sites}`)
  });
  signal.throwIfAborted();
  return result;
}

/** A map frame as the launch marks read it. Leave coverage exclusions to the ordinary point fallback. */
export async function launchHours(bucket: R2Bucket, m: ManifestV5, sites: string, id: string, x: string, y: string, ctx: WaitContext, signal: AbortSignal): Promise<Response> {
  const frame = renderedFrames(m).find(f => f.id === id);
  if (!frame) fail(404, 'unknown-frame', 'Unknown map frame');
  const { index, tile } = await readTile(bucket, {
    key: launchHourKey(m.model, m.buildId, sites, id), manifest: m, until: Date.parse(m.expiresAt), missing: notReady, frame
  }, { z: String(LAUNCH_ZOOM), x, y }, ctx, signal);
  if (index.header.sites !== sites) fail(503, 'publication-invalid', 'Launch catalogue mismatch');
  const release = reserveAllocation(MAX_POINT_RESPONSE_BYTES);
  try {
    let decoded;
    try { decoded = readLaunchHour(m, tile.bytes); }
    catch { return fail(503, 'publication-invalid', 'Invalid launch hour'); }
    const stored = usesStoredCloudFlags(m), outside = (fields: Record<string, { status: string }>) =>
      Object.values(fields).every(value => value.status === 'outside-domain');
    let pge = 0;
    const rows = decoded.rows.flatMap((row, i) => {
      if (!row) return [];
      const { lat, lon, cell, place, profile } = row;
      if (profile.status === 'outside-domain' || outside(cell) || outside(place)) return [];
      if (i < decoded.pge) pge++;
      return [{ lat, lon, point: { ...frame, layers: { ...cell, ...place }, profile, derived: deriveProfile(profile, cell, stored) } }];
    });
    if (!rows.length) fail(404, 'launches-not-ready', 'No launch rows for this hour');
    return await taggedJson({ model: m.model, buildId: m.buildId, sites, frame: id, pge, rows }, m.expiresAt, MAX_POINT_RESPONSE_BYTES);
  } finally { release(); }
}
