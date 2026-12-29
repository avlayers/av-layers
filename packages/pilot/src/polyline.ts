/** Encoded polylines (Google's algorithm) for links and XCTrack codes. */
import { latLon, validPosition, type LatLon, type Pos } from './geo.ts';
import { isSendable, MAX_POINTS, routeLine, withoutRepeats } from './line.ts';

const SCALE = 1e5;

function letters(value: number): string {
  let v = value < 0 ? ~(value << 1) : value << 1;
  let out = '';
  while (v >= 0x20) {
    out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
    v >>= 5;
  }
  return out + String.fromCharCode(v + 63);
}
/** Encodes whole numbers one after another, as in XCTrack's turnpoints. */
export const encodeNumbers = (values: readonly number[]): string =>
  values.map(value => letters(Math.round(value))).join('');

export function encodeLine(places: readonly LatLon[]): string {
  let lat = 0;
  let lon = 0;
  let out = '';
  for (const place of places) {
    const a = Math.round(place.lat * SCALE);
    const b = Math.round(place.lon * SCALE);
    out += letters(a - lat) + letters(b - lon);
    lat = a;
    lon = b;
  }
  return out;
}

/** Decodes whole numbers; null if the text is not valid. */
function decodeNumbers(text: string): number[] | null {
  const numbers: number[] = [];
  let value = 0;
  let shift = 0;
  for (let i = 0; i < text.length; i++) {
    const bits = text.charCodeAt(i) - 63;
    if (bits < 0 || bits > 63 || shift > 30) return null;
    value |= (bits & 0x1f) << shift;
    shift += 5;
    if (bits >= 0x20) continue;
    numbers.push(value & 1 ? ~(value >> 1) : value >> 1);
    value = 0;
    shift = 0;
  }
  return shift ? null : numbers;
}
/** The points of a route link; null if it is not valid, has fewer than 2 or more than 30 points, or is longer than 500 km. */
export function decodeLine(text: string): readonly Pos[] | null {
  const steps = decodeNumbers(text);
  if (!steps || steps.length % 2 || steps.length < 4 || steps.length > MAX_POINTS * 2) return null;
  const places: LatLon[] = [];
  let lat = 0;
  let lon = 0;
  for (let i = 0; i < steps.length; i += 2) {
    lat += steps[i]!;
    lon += steps[i + 1]!;
    const place = validPosition(lat / SCALE, lon / SCALE);
    if (!place) return null;
    places.push(place);
  }
  const line = withoutRepeats(routeLine(places));
  return line.length > 1 && isSendable(line) ? line : null;
}
export const encodePoints = (points: readonly Pos[]): string => encodeLine(points.map(latLon));
