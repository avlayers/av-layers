/** Encoded polylines (Google's algorithm) for links; the codec is @av/contracts/polyline, the limits are v2's own. */
import { decodePolyline, encodePolyline } from '@av/contracts/polyline';
import { latLon, validPosition, type LatLon, type Pos } from './geo.ts';
import { isSendable, MAX_POINTS, routeLine, withoutRepeats } from './line.ts';

const SCALE = 1e5;

export const encodeLine = (places: readonly LatLon[]): string => encodePolyline(places);

/** The points of a route link; null if it is not valid, has fewer than 2 or more than 30 points, or is longer than 500 km. */
export function decodeLine(text: string): readonly Pos[] | null {
  const sums = decodePolyline(text);
  if (!sums || sums.length % 2 || sums.length < 4 || sums.length > MAX_POINTS * 2) return null;
  const places: LatLon[] = [];
  for (let i = 0; i < sums.length; i += 2) {
    const place = validPosition(sums[i]! / SCALE, sums[i + 1]! / SCALE);
    if (!place) return null;
    places.push(place);
  }
  const line = withoutRepeats(routeLine(places));
  return line.length > 1 && isSendable(line) ? line : null;
}
export const encodePoints = (points: readonly Pos[]): string => encodeLine(points.map(latLon));
