/** Google's encoded polyline: signed integers, five bits a letter, as route links and XCTrack tasks carry them. */

/** One signed integer as polyline letters. */
export function encodeSigned(value: number): string {
  let v = value < 0 ? ~(value << 1) : value << 1,
    out = '';
  while (v >= 0x20) {
    out += String.fromCharCode((0x20 | (v & 0x1f)) + 63);
    v >>= 5;
  }
  return out + String.fromCharCode(v + 63);
}

/** A line as latitude then longitude at 1e5, each a delta from the point before. */
export function encodePolyline(points: readonly { readonly lat: number; readonly lon: number }[]): string {
  let lat = 0,
    lon = 0,
    out = '';
  for (const point of points) {
    const a = Math.round(point.lat * 1e5),
      b = Math.round(point.lon * 1e5);
    out += encodeSigned(a - lat) + encodeSigned(b - lon);
    lat = a;
    lon = b;
  }
  return out;
}

/** The latitudes and longitudes of `encodePolyline` in turn, at 1e5 with the deltas summed; null if the text is malformed or ends inside a number. */
export function decodePolyline(text: string): number[] | null {
  const out: number[] = [];
  let value = 0,
    shift = 0;
  for (let i = 0; i < text.length; i++) {
    const bits = text.charCodeAt(i) - 63;
    if (bits < 0 || bits > 63 || shift > 30) return null;
    value |= (bits & 0x1f) << shift;
    shift += 5;
    if (bits >= 0x20) continue;
    out.push((value & 1 ? ~(value >> 1) : value >> 1) + (out[out.length - 2] ?? 0));
    value = 0;
    shift = 0;
  }
  return shift ? null : out;
}
