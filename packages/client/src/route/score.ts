import { scoreRoute as scoreGeoRoute, type XcRouteScore as BaseXcRouteScore } from '@av/contracts/fai';
import { distanceM } from '@av/contracts/geometry';
import type { Turnpoint } from './model.ts';

/**
 * Classifies and scores `points` under World XContest / FAI rules and resolves the active
 * triangle vertices and closing rings for map overlays. Non-triangles emit no overlays.
 */
export function scoreRoute(points: readonly Turnpoint[]): BaseXcRouteScore<Turnpoint> {
  return scoreGeoRoute(points, distanceM);
}
