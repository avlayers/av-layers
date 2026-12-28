/** XC readers stay off the startup path. The map and planner load their own decoders. */
import { XC_POLARS } from '@av/contracts/layers';
import { decodeXcTile, XC_TILE_BYTES, type XcTile } from '@av/contracts/xc-file';
import { InvalidApiResponseError } from './client-api.ts';
import type { RequestPriority } from './client-request-scheduler.ts';
import type { PinnedBuild } from './client-types.ts';
import { fetchBuildBytes, type XcClientOptions } from './client-xc-bytes.ts';

export { fetchRouteEstimate, routeEstimateQuery } from './client-route-estimate.ts';

interface XcTileRequest {
  readonly z: number;
  readonly x: number;
  readonly y: number;
  readonly priority?: RequestPriority;
  readonly signal?: AbortSignal;
  readonly now?: number;
}

export async function fetchXcTile(o: XcClientOptions, build: PinnedBuild, r: XcTileRequest): Promise<XcTile> {
  const bytes = await fetchBuildBytes(o, build, r.now, `xc/${r.z}/${r.x}/${r.y}`, 'application/octet-stream', 'raster', XC_TILE_BYTES, r.priority ?? 'foreground', r.signal);
  const tile = await decodeXcTile(bytes).catch(() => { throw new InvalidApiResponseError('Invalid XC tile'); });
  const m = build.manifest;
  if (tile.model !== m.model || tile.buildId !== m.buildId || tile.z !== r.z || tile.x !== r.x || tile.y !== r.y || !XC_POLARS.every(p => tile.polars.includes(p))) {
    throw new InvalidApiResponseError('XC tile address mismatch');
  }
  return tile;
}
