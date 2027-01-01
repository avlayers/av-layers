/** Lines on the map: route limits and the shape of a route. */
import { lonNear } from '@av/contracts/longitude';
import { MAX_ROUTE_M, MAX_TURNPOINTS } from '@av/contracts/route-limits';
import { UNITS_PER_DEGREE, distance, lengthOf, WORLD, xNear, xy, type LatLon, type Pos } from './geo.ts';

/** The greatest number of points and length of a link, the same as in v1. */
export const MAX_POINTS = MAX_TURNPOINTS;
export const MAX_LENGTH_M = MAX_ROUTE_M;
/** Two points this close together count as one, m. */
const SAME_POINT_M = 1;

const isPos = (point: Pos | LatLon): point is Pos => Array.isArray(point);

/** Converts geographic or world turnpoints into one continuous line across ±180°, starting in the canonical world copy. */
export function routeLine(points: readonly (Pos | LatLon)[]): readonly Pos[] {
  if (!points.length) return [];
  let near = WORLD / 2;
  return points.map(point => {
    if (isPos(point)) {
      const x = xNear(point[0], near);
      near = x;
      return x === point[0] ? point : [x, point[1]];
    }
    const lon = lonNear(point.lon, near / UNITS_PER_DEGREE - 180);
    const pos = xy(point.lat, lon);
    near = pos[0];
    return pos;
  });
}

/** Removes points that are at the same place as the one before. */
export function withoutRepeats(points: readonly Pos[]): readonly Pos[] {
  const line: Pos[] = [];
  for (const at of routeLine(points)) {
    const before = line.at(-1);
    if (!before || distance(before, at) >= SAME_POINT_M) line.push(at);
  }
  return line;
}
/** Whether a line is short enough to be saved and shared. */
export const isSendable = (points: readonly Pos[]): boolean =>
  points.length <= MAX_POINTS && lengthOf(points) <= MAX_LENGTH_M;
