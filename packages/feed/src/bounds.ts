/** Frames on the map in degrees, as `@av/packs` stores and limits them. Apart from `areas.ts`, which the first paint loads for the shade. */
import type { GeographicBounds } from '@av/contracts/geometry';
import { latLon, xNear, type Box, type Pos } from '@av/pilot';
import { minBy } from '@av/air/math';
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

/** Of the boxes around a launch, map units, the one centred nearest: the areas of launches a few km apart overlap. @internal The feeds' `forLaunch`. */
export function aroundLaunch<T>(items: readonly T[], boxOf: (item: T) => Box, [x, y]: Pos): T | null {
  const away = (item: T): number => {
    const [x0, y0, x1, y1] = boxOf(item);
    const at = xNear(x, (x0 + x1) / 2);
    return at >= x0 && at <= x1 && y >= y0 && y <= y1 ? Math.hypot((x0 + x1) / 2 - at, (y0 + y1) / 2 - y) : Infinity;
  };
  const nearest = minBy(items, away);
  return nearest && away(nearest) < Infinity ? nearest : null;
}
