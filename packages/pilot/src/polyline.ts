/** Google's encoded polyline: how a link, and an XCTrack code, carry numbers in few letters. */
import { distance, latLon, xy, type LatLon, type Pos } from './geo.ts';

export const MOST_POINTS = 30;
export const LONGEST_M = 500_000;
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
/** Whole numbers one after another, as XCTrack's turnpoints use them. */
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

/** Whole numbers out of letters, or null when the text is no such thing. */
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
/** The points of a link, or null when it is broken, has fewer than 2 or more than 30, or runs past 500 km. */
export function decodeLine(text: string): readonly Pos[] | null {
  const steps = decodeNumbers(text);
  if (!steps || steps.length % 2 || steps.length < 4 || steps.length > MOST_POINTS * 2) return null;
  const points: Pos[] = [];
  let lat = 0;
  let lon = 0;
  let metres = 0;
  for (let i = 0; i < steps.length; i += 2) {
    lat += steps[i]!;
    lon += steps[i + 1]!;
    if (Math.abs(lat) > 90 * SCALE || Math.abs(lon) > 180 * SCALE) return null;
    const at = xy(lat / SCALE, lon / SCALE);
    const before = points.at(-1);
    if (before) metres += distance(before, at);
    points.push(at);
  }
  return metres <= LONGEST_M ? points : null;
}
export const encodePoints = (points: readonly Pos[]): string => encodeLine(points.map(latLon));
