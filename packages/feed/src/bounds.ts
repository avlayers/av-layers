/** Frames on the map in degrees, as `@av/packs` stores and limits them. Apart from `areas.ts`, which the first paint loads for the shade. */
import type { GeographicBounds } from '@av/contracts/geometry';
import { latLon, type Box } from '@av/pilot';
import { MAX_SIDE_KM, sideKm } from '@av/packs/cover';
import type { Extent } from './areas.ts';

/** A box on the map as west, south, east and north degrees; east is below west over the antimeridian. */
export function boundsOf([x0, y0, x1, y1]: Box): GeographicBounds {
  const north = latLon([x0, y0]);
  const south = latLon([x1, y1]);
  return [north.lon, south.lat, south.lon, north.lat];
}

/** The longer side of a frame, km rounded up, past the longest that downloads. Null within it, and for a route, which has no such limit. */
export function tooLongKm(extent: Extent): number | null {
  if (!('box' in extent)) return null;
  const side = sideKm(boundsOf(extent.box));
  return side > MAX_SIDE_KM ? Math.ceil(side) : null;
}
