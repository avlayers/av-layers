import { DAY_MS } from '@av/contracts/time';
import { MAX_TILE_BYTES, ridgeZoom } from '@av/contracts/format';
import { getR2Object, readObjectBytes, type WaitContext } from './resources';
import { edgeRevalidate, finish, response } from './http';
import { fail } from './problem';

const FAR = 365 * DAY_MS; // keeps `ensureLive` satisfied; `response` caps max-age

/** Serve the immutable manifest or one stored response tile (apps/batch/src/ridge/README.md). */
export async function serveRidge(request: Request, bucket: R2Bucket, ctx: WaitContext, build: string, tile?: { z: string; x: string; y: string }): Promise<Response> {
  const zoom = ridgeZoom(build);
  if (!zoom) fail(404, 'unknown-build', 'Unknown ridge build');
  const key = `terrain/ridge/${build}/${tile ? tileKey(zoom, tile) : 'manifest.bin'}`;
  const object = await getR2Object(bucket, key, ctx);
  if (!object) fail(404, tile ? 'no-tile' : 'unknown-build', tile ? 'No ridge tile' : 'Unknown ridge build');
  const bytes = await readObjectBytes(object, MAX_TILE_BYTES, false, ctx, request.signal);
  const expiresAt = new Date(Date.now() + FAR).toISOString();
  return edgeRevalidate(finish(request, response(bytes, 'application/octet-stream', expiresAt, object.etag), expiresAt));
}

function tileKey(zoom: number, { z, x, y }: { z: string; x: string; y: string }): string {
  if (z !== String(zoom) || ![x, y].every(v => /^(0|[1-9]\d{0,3})$/.test(v) && Number(v) < 2 ** zoom)) {
    fail(400, 'invalid-tile', 'Invalid ridge tile address');
  }
  return `${z}/${x}/${y}.ridge`;
}
