/** XC readers stay off the startup path. The map and planner load their own decoders. */
import { XC_POLARS } from '@av/contracts/layers';
import { renderedFrames } from '@av/contracts/publication';
import { decodeXcTile, XC_TILE_BYTES, type XcTile } from '@av/contracts/xc-file';
import { InvalidApiResponseError } from './client-api.ts';
import type { RequestPriority } from './client-request-scheduler.ts';
import type { PinnedBuild } from './client-types.ts';
import { fetchBuildBytes, type XcClientOptions } from './client-xc-bytes.ts';

export { fetchRouteEstimate, routeEstimateQuery } from './client-route-estimate.ts';

interface XcTileIdentity {
  readonly z: number;
  readonly x: number;
  readonly y: number;
}

interface XcTileRequest extends XcTileIdentity {
  readonly priority?: RequestPriority;
  readonly signal?: AbortSignal;
  readonly now?: number;
}

/** Validates decoded XC tile identity, polars, and rendered frame list against `manifest`. */
export function validateXcTile(
  tile: XcTile,
  manifest: Pick<PinnedBuild['manifest'], 'model' | 'buildId' | 'frames' | 'mapFrameCount'>,
  expected: XcTileIdentity
): XcTile {
  const frames = renderedFrames(manifest);
  if (
    tile.model !== manifest.model
    || tile.buildId !== manifest.buildId
    || tile.z !== expected.z
    || tile.x !== expected.x
    || tile.y !== expected.y
    || !XC_POLARS.every(p => tile.polars.includes(p))
    || tile.frames.length !== frames.length
    || tile.frames.some((id, i) => id !== frames[i]!.id)
  ) {
    throw new InvalidApiResponseError('XC tile address mismatch');
  }
  return tile;
}

/** Decodes and validates a `deflate-raw` XC tile payload against `manifest` and expected `(z, x, y)`. */
export async function decodeValidatedXcTile(
  bytes: Uint8Array,
  manifest: Pick<PinnedBuild['manifest'], 'model' | 'buildId' | 'frames' | 'mapFrameCount'>,
  expected: XcTileIdentity
): Promise<XcTile> {
  if (bytes.length > XC_TILE_BYTES) throw new InvalidApiResponseError('Invalid XC tile');
  const tile = await decodeXcTile(bytes).catch(() => { throw new InvalidApiResponseError('Invalid XC tile'); });
  return validateXcTile(tile, manifest, expected);
}

export async function fetchXcTile(o: XcClientOptions, build: PinnedBuild, r: XcTileRequest): Promise<XcTile> {
  const bytes = await fetchBuildBytes(o, build, r.now, `xc/${r.z}/${r.x}/${r.y}`, 'application/octet-stream', 'raster', XC_TILE_BYTES, r.priority ?? 'foreground', r.signal);
  return decodeValidatedXcTile(bytes, build.manifest, r);
}
