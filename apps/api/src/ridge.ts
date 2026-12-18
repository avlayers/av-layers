import { getR2Object, readObjectBytes, type WaitContext } from './resources';
import { edgeRevalidate, finish, response } from './http';
import { fail } from './problem';

/**
 * Ridge response tiles and their manifest (formats: apps/batch/src/ridge/README.md), one R2 object each under
 * `terrain/ridge/<build>/`. A build never changes after its manifest is written, so answers cache as immutable.
 */
const BUILD = /^ridge-v2-[0-9a-f]{8}-[0-9]{8}T[0-9]{4}Z$/;
const ZOOM = 10;
const MAX_BYTES = 1 << 20;
const FAR = 365 * 86400_000; // keeps `ensureLive` satisfied; `response` caps max-age

/** The manifest when `tile` is absent, else tile `10/x/y`; 404 for an unknown build or a tile the build did not store. */
export async function serveRidge(request: Request, bucket: R2Bucket, ctx: WaitContext, build: string, tile?: { z: string; x: string; y: string }): Promise<Response> {
  if (!BUILD.test(build)) fail(404, 'unknown-build', 'Unknown ridge build');
  const key = tile ? tileKey(build, tile) : `terrain/ridge/${build}/manifest.bin`;
  const object = await getR2Object(bucket, key, ctx);
  if (!object) fail(404, tile ? 'no-tile' : 'unknown-build', tile ? 'No ridge tile' : 'Unknown ridge build');
  const bytes = await readObjectBytes(object, MAX_BYTES, false, ctx, request.signal);
  const expiresAt = new Date(Date.now() + FAR).toISOString();
  return edgeRevalidate(finish(request, response(bytes, 'application/octet-stream', expiresAt, object.etag), expiresAt));
}

function tileKey(build: string, { z, x, y }: { z: string; x: string; y: string }): string {
  const [col, row] = [x, y].map(v => /^(0|[1-9][0-9]{0,3})$/.test(v) ? Number(v) : -1);
  if (z !== String(ZOOM) || col < 0 || row < 0 || col >= 2 ** ZOOM || row >= 2 ** ZOOM) fail(400, 'invalid-tile', 'Invalid ridge tile address');
  return `terrain/ridge/${build}/${ZOOM}/${col}/${row}.ridge`;
}
