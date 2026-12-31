import { gridSpacingM, lonNear, METRES_PER_DEGREE, prepareGridGeometry, type Grid, type GridGeometry } from '@av/contracts/geometry';
import { CONVERGENCE_LINE_LEVELS, CONVERGENCE_LINE_MAX_SPACING_M, convergenceScale, STATUS_MASK, STATUS_VALID, type LayerId } from '@av/contracts/layers';
import { contourLines } from './client-contours.ts';
import type { FieldMosaic } from './client-field-map.ts';

/** One Convergence line in lon/lat; `strong` is the bold level. */
type ConvergenceLine = { type: 'Feature'; properties: { strong: boolean }; geometry: { type: 'LineString'; coordinates: [number, number][] } };
export interface ConvergenceLineCollection { type: 'FeatureCollection'; features: ConvergenceLine[] }

const EMPTY: ConvergenceLineCollection = { type: 'FeatureCollection', features: [] };

/** Splits `line` at unmappable points, then shifts longitudes by whole turns so each part stays continuous across the antimeridian, as the lift mesh does. */
function unwrap(line: [number, number][]): [number, number][][] {
  const parts: [number, number][][] = [[]];
  for (const point of line) {
    const part = parts.at(-1)!, previous = part.at(-1);
    if (!Number.isFinite(point[0]) || !Number.isFinite(point[1])) { if (part.length) parts.push([]); continue; }
    if (previous) point[0] = lonNear(point[0], previous[0]);
    part.push(point);
  }
  return parts.filter(part => part.length > 1);
}

/** Texels traced at full resolution; a larger mosaic is traced at half resolution, which keeps tracing off the frame budget. */
const TRACE_TEXELS = 250_000;

/**
 * `values` over 2×2 blocks, each the strongest of its valid texels capped at that texel's strongest valid 8-neighbour; a block with
 * fewer than two valid texels is invalid. A line one texel wide keeps its value at any angle, as the pyramid's own `max` levels
 * keep it, while a lone spike falls to its neighbours. @internal
 */
export function halve(values: ArrayLike<number>, valid: Uint8Array, width: number, height: number) {
  const w = width >> 1, h = height >> 1, peaks = new Float32Array(w * h), ok = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let top = -1, corner = 0, count = 0;
    for (let c = 0; c < 4; c++) {
      const i = (2 * y + (c >> 1)) * width + 2 * x + (c & 1);
      if (!valid[i]) continue;
      count++;
      if (top < 0 || values[i]! > values[top]!) { top = i; corner = c; }
    }
    if (count < 2) continue;
    // Every other valid texel of the block neighbours the top one, so the block's value is the top capped at its strongest neighbour.
    const peak = values[top]!, tx = 2 * x + (corner & 1), ty = 2 * y + (corner >> 1);
    const west = tx > 0 ? -1 : 0, east = tx < width - 1 ? 1 : 0, south = ty < height - 1 ? 1 : 0;
    let neighbour = -Infinity;
    scan: for (let dy = ty > 0 ? -1 : 0; dy <= south; dy++) for (let dx = west; dx <= east; dx++) {
      const n = top + dy * width + dx;
      if (n === top || !valid[n] || values[n]! <= neighbour) continue;
      neighbour = values[n]!;
      if (neighbour >= peak) break scan;
    }
    peaks[y * w + x] = Math.min(peak, neighbour); ok[y * w + x] = 1;
  }
  return { values: peaks, valid: ok, width: w, height: h };
}

/** A drawn contour spans at least this far, in metres and in mosaic texels: a speck or a single small cell is not a line, and a piece of a line between showers still is. */
export const LINE_MIN_EXTENT_M = 6000, LINE_MIN_CELLS = 3;

/** The least and greatest x, then y, of `line`. */
function bounds(line: [number, number][]): [number, number, number, number] {
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (const [x, y] of line) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  return [x0, x1, y0, y1];
}

/** Metres across the diagonal of the bounds of `line` (lon/lat), so a contour cut by the edge of the view never spans more than the whole one. */
export function extentM(line: [number, number][]): number {
  const [west, east, south, north] = bounds(line);
  return Math.hypot((east - west) * METRES_PER_DEGREE * Math.cos((south + north) * Math.PI / 360), (north - south) * METRES_PER_DEGREE);
}

/**
 * A halved contour whose extent is within `BORDERLINE_CELLS` texels of the least drawn one is judged on a full-resolution trace of its
 * texels, as a phone draws it; `BORDERLINE_MAX` of them a trace (about 4 ms), strong level first, the rest on their halved extent.
 */
const BORDERLINE_CELLS = 2, BORDERLINE_MAX = 64, WINDOW_PAD = 3;

/** The stored value of `mosaic` that draws the line at `level`, in swatch units (`CONVERGENCE_LINE_LEVELS`), on a grid of `spacingM`. */
export const lineValue = (mosaic: Pick<FieldMosaic, 'scale' | 'offset'>, spacingM: number, level: number): number => level * (mosaic.scale * convergenceScale(spacingM)) + mosaic.offset;

/** Whether lines can be traced on `grid`: grids coarser than `CONVERGENCE_LINE_MAX_SPACING_M` smear them out. */
export const linesTraceable = (grid: Grid): boolean => gridSpacingM(grid) <= CONVERGENCE_LINE_MAX_SPACING_M;

/**
 * The layer's `lines` levels traced and smoothed in grid space through the valid cells of `mosaic`
 * on `grid`, then mapped to lon/lat, keeping those that span `LINE_MIN_EXTENT_M` and `LINE_MIN_CELLS`; none on grids coarser than `CONVERGENCE_LINE_MAX_SPACING_M`.
 */
export function convergenceLines(mosaic: FieldMosaic, layer: LayerId, grid: Grid, geometry: GridGeometry = prepareGridGeometry(grid)): ConvergenceLineCollection {
  const levels = layer === 'bl-convergence' ? CONVERGENCE_LINE_LEVELS : [], { stride, originX, originY } = mosaic;
  if (!levels.length || !linesTraceable(grid)) return EMPTY;
  const full = { values: mosaic.values, valid: mosaic.flags.map(flags => (flags & STATUS_MASK) === STATUS_VALID ? 1 : 0), width: mosaic.width, height: mosaic.height };
  const coarse = full.width * full.height > TRACE_TEXELS, field = coarse ? halve(full.values, full.valid, full.width, full.height) : full;
  const step = coarse ? 2 : 1, shift = coarse ? 0.5 : 0;
  const cellM = gridSpacingM(grid) * stride, minExtentM = Math.max(LINE_MIN_EXTENT_M, LINE_MIN_CELLS * cellM);
  // Texel nodes sit at the centres of their stride blocks; a halved node at the centre of its 2×2 texels.
  const toGeo = (tx: number, ty: number): [number, number] => {
    const point = geometry.gridToGeographic((originX + tx) * stride + (stride - 1) / 2, (originY + ty) * stride + (stride - 1) / 2);
    return point ? [point.lon, point.lat] : [Number.NaN, Number.NaN];
  };
  /** Whether the texels under the halved `contour`, traced at full resolution, hold a line of its own: one long enough, or one that runs on past them. */
  const lineAtFull = (contour: [number, number][], level: number): boolean => {
    const [west, east, north, south] = bounds(contour);
    const x0 = Math.max(0, Math.floor(2 * west + shift) - WINDOW_PAD), y0 = Math.max(0, Math.floor(2 * north + shift) - WINDOW_PAD);
    const x1 = Math.min(full.width - 1, Math.ceil(2 * east + shift) + WINDOW_PAD), y1 = Math.min(full.height - 1, Math.ceil(2 * south + shift) + WINDOW_PAD);
    const w = x1 - x0 + 1, h = y1 - y0 + 1, values = new Float32Array(w * h), valid = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = (y0 + y) * full.width + x0 + x; values[y * w + x] = full.values[i]!; valid[y * w + x] = full.valid[i]!; }
    // The mosaic's own edge cuts a line here as it does on a phone, so only a side inside the mosaic counts as running on.
    const runsOn = ([x, y]: [number, number]) => (x <= 0 && x0 > 0) || (y <= 0 && y0 > 0) || (x >= w - 1 && x1 < full.width - 1) || (y >= h - 1 && y1 < full.height - 1);
    // Only a piece with a point on the halved contour's own texels speaks for it; a neighbouring line crossing the window does not.
    const bx0 = 2 * west + shift - x0 - 1, bx1 = 2 * east + shift - x0 + 1, by0 = 2 * north + shift - y0 - 1, by1 = 2 * south + shift - y0 + 1;
    const own = (line: [number, number][]) => line.some(([x, y]) => x >= bx0 && x <= bx1 && y >= by0 && y <= by1);
    return contourLines(values, w, h, level, (x, y) => [x, y], { valid }).some(line => own(line) && (
      line.some(runsOn) || unwrap(line.map(([x, y]) => toGeo(x0 + x, y0 + y))).some(part => extentM(part) >= minExtentM)));
  };
  let borderline = 0;
  // The strong level is traced first, so the re-traces go to the bold lines; the features keep level order.
  return { type: 'FeatureCollection', features: [...levels].reverse().map((level, fromStrong) => {
    const at = lineValue(mosaic, gridSpacingM(grid), level);
    return contourLines(field.values, field.width, field.height, at, (x, y) => [x, y], { valid: field.valid })
      .flatMap(contour => unwrap(contour.map(([x, y]) => toGeo(x * step + shift, y * step + shift))).filter(line => {
        const extent = extentM(line);
        return coarse && Math.abs(extent - minExtentM) < BORDERLINE_CELLS * cellM && borderline++ < BORDERLINE_MAX ? lineAtFull(contour, at) : extent >= minExtentM;
      }))
      .map(coordinates => ({ type: 'Feature' as const, properties: { strong: fromStrong === 0 }, geometry: { type: 'LineString' as const, coordinates } }));
  }).reverse().flat() };
}
