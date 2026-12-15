/** Components in m/s, one north-to-south square per AGL level, NaN where missing. */
export interface WindField {
  size: number;
  stepM: number;
  levels: readonly number[];
  east: Float32Array;
  north: Float32Array;
  maxWindMs: number;
}

// Exact rows and columns need no neighbour, which may be missing or past the edge.
function plane(values: Float32Array, i: number, width: number, x: number, y: number) {
  const top = x ? values[i]! * (1 - x) + values[i + 1]! * x : values[i]!;
  if (!y) return top;
  const bottom = x ? values[i + width]! * (1 - x) + values[i + width + 1]! * x : values[i + width]!;
  return top * (1 - y) + bottom * y;
}

/** Interpolate east/south offsets and height above local ground. Hold surface wind down to zero. */
export function sampleWind(field: WindField, xM: number, yM: number, aglM: number, out: { eastMs: number; northMs: number }): boolean {
  const { size, stepM, levels, east, north } = field;
  const middle = (size - 1) / 2, x = xM / stepM + middle, y = yM / stepM + middle;
  if (!(x >= 0 && y >= 0 && x <= size - 1 && y <= size - 1 && aglM >= 0 && aglM <= levels[levels.length - 1]!)) return false;
  const col = Math.floor(x), row = Math.floor(y), fx = x - col, fy = y - row;
  let low = 0;
  while (low + 1 < levels.length && levels[low + 1]! <= aglM) low++;
  const i = (low * size + row) * size + col;
  let u = plane(east, i, size, fx, fy), v = plane(north, i, size, fx, fy);
  if (aglM > levels[low]!) {
    const t = (aglM - levels[low]!) / (levels[low + 1]! - levels[low]!);
    const j = i + size * size;
    u += (plane(east, j, size, fx, fy) - u) * t;
    v += (plane(north, j, size, fx, fy) - v) * t;
  }
  if (!Number.isFinite(u) || !Number.isFinite(v)) return false;
  out.eastMs = u;
  out.northMs = v;
  return true;
}
