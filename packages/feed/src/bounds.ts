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

/** The longer side of a frame, km. Null for a route, which has no such limit. */
export const sideOf = (extent: Extent): number | null => ('box' in extent ? sideKm(boundsOf(extent.box)) : null);
/** Whether a frame is within the longest side that downloads. */
export const fitsSide = (extent: Extent): boolean => (sideOf(extent) ?? 0) <= MAX_SIDE_KM;
