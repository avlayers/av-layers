/** XC readers stay off the startup path. The map and planner load their own decoders. */
import { XC_TILE_BYTES, type XcTile } from '@av/contracts/xc-file';
import type { PinnedBuild } from './client-types.ts';
import { decodeValidatedXcTile, type XcTileRequest } from './xc-tile.ts';
import { fetchBuildBytes, type XcClientOptions } from './client-xc-bytes.ts';

export { XcTileCapacityError } from './xc-tile.ts';
export { fetchRouteEstimate, routeEstimateQuery } from './client-route-estimate.ts';

export async function fetchXcTile(o: XcClientOptions, build: PinnedBuild, r: XcTileRequest): Promise<XcTile> {
  const bytes = await fetchBuildBytes(o, build, r.now, `xc/${r.z}/${r.x}/${r.y}`, 'application/octet-stream', 'raster', XC_TILE_BYTES, r.priority ?? 'foreground', r.signal);
  return decodeValidatedXcTile(bytes, build.manifest, r);
}
