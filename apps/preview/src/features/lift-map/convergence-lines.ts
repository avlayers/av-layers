import type { FieldMosaic } from '@av/client';
import { gridSpacingM, prepareGridGeometry, type Grid, type GridGeometry } from '@av/contracts/geometry';
import { CONVERGENCE_LINE_MAX_SPACING_M, STATUS_MASK, STATUS_VALID, type LayerId } from '@av/contracts/layers';
import type { Map } from 'maplibre-gl';
import { scalarLayer, scalarScale } from '../../layers/registry';
import { contourLines } from '../sky/contours';
import { weatherContourBeforeId } from '../sky/sky-layer-order';
import { lonNear, METRES_PER_DEGREE } from '../map/mercator';

type Line = { type: 'Feature'; properties: { strong: boolean }; geometry: { type: 'LineString'; coordinates: [number, number][] } };
interface LineCollection { type: 'FeatureCollection'; features: Line[] }

const SOURCE = 'av-convergence-lines', HALO = 'av-convergence-halo', LINE = 'av-convergence-line';
const EMPTY: LineCollection = { type: 'FeatureCollection', features: [] };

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
const LINE_MIN_EXTENT_M = 6000, LINE_MIN_CELLS = 3;

/** Whether the contour `line` (lon/lat) spans `minExtentM` across the diagonal of its bounds, so a contour cut by the edge of the view never passes where the whole one would not. */
function longEnough(line: [number, number][], minExtentM: number): boolean {
  let west = Infinity, east = -Infinity, south = Infinity, north = -Infinity;
  for (const [lon, lat] of line) { west = Math.min(west, lon); east = Math.max(east, lon); south = Math.min(south, lat); north = Math.max(north, lat); }
  return Math.hypot((east - west) * METRES_PER_DEGREE * Math.cos((south + north) * Math.PI / 360), (north - south) * METRES_PER_DEGREE) >= minExtentM;
}

/** Whether lines can be traced on `grid`: grids coarser than `CONVERGENCE_LINE_MAX_SPACING_M` smear them out. */
export const linesTraceable = (grid: Grid): boolean => gridSpacingM(grid) <= CONVERGENCE_LINE_MAX_SPACING_M;

/**
 * The layer's `lines` levels traced and smoothed in grid space through the valid cells of `mosaic`
 * on `grid`, then mapped to lon/lat, keeping those long enough (`longEnough`); none on grids coarser than `CONVERGENCE_LINE_MAX_SPACING_M`.
 */
export function convergenceLines(mosaic: FieldMosaic, layer: LayerId, grid: Grid, geometry: GridGeometry = prepareGridGeometry(grid)): LineCollection {
  const levels = scalarLayer(layer)?.lines ?? [], { stride, originX, originY } = mosaic;
  if (!levels.length || !linesTraceable(grid)) return EMPTY;
  const full = { values: mosaic.values, valid: mosaic.flags.map(flags => (flags & STATUS_MASK) === STATUS_VALID ? 1 : 0), width: mosaic.width, height: mosaic.height };
  const coarse = full.width * full.height > TRACE_TEXELS, field = coarse ? halve(full.values, full.valid, full.width, full.height) : full;
  const units = mosaic.scale * scalarScale(layer, grid), step = coarse ? 2 : 1, shift = coarse ? 0.5 : 0;
  const minExtentM = Math.max(LINE_MIN_EXTENT_M, LINE_MIN_CELLS * gridSpacingM(grid) * stride);
  // Texel nodes sit at the centres of their stride blocks; a halved node at the centre of its 2×2 texels.
  const toGeo = (x: number, y: number): [number, number] => {
    const tx = x * step + shift, ty = y * step + shift;
    const point = geometry.gridToGeographic((originX + tx) * stride + (stride - 1) / 2, (originY + ty) * stride + (stride - 1) / 2);
    return point ? [point.lon, point.lat] : [Number.NaN, Number.NaN];
  };
  return { type: 'FeatureCollection', features: levels.flatMap((level, index) =>
    contourLines(field.values, field.width, field.height, level * units + mosaic.offset, (x, y) => [x, y], { valid: field.valid })
      .flatMap(line => unwrap(line.map(([x, y]) => toGeo(x, y)))).filter(line => longEnough(line, minExtentM))
      .map(coordinates => ({ type: 'Feature' as const, properties: { strong: index === levels.length - 1 }, geometry: { type: 'LineString' as const, coordinates } }))) };
}

/** Draws convergence lines as MapLibre vectors under place labels, re-adding them after a style change. */
export class ConvergenceLineLayer {
  private data = EMPTY;
  private shown: FieldMosaic | null = null;

  constructor(private readonly map: Map) { map.on('style.load', this.install); }

  /** Lines through `scene`'s mosaic, or none. */
  show(scene: { mosaic: FieldMosaic; layer: LayerId; grid: Grid; geometry: GridGeometry } | null): void {
    if ((scene?.mosaic ?? null) === this.shown) return;
    this.shown = scene?.mosaic ?? null;
    this.data = scene ? convergenceLines(scene.mosaic, scene.layer, scene.grid, scene.geometry) : EMPTY;
    this.install();
  }

  destroy(): void {
    this.map.off('style.load', this.install);
    try { for (const id of [LINE, HALO]) if (this.map.getLayer(id)) this.map.removeLayer(id); if (this.map.getSource(SOURCE)) this.map.removeSource(SOURCE); } catch { /* map already removed */ }
  }

  private readonly install = (): void => {
    const source = this.map.getSource(SOURCE) as { setData(data: unknown): void } | undefined;
    if (source) { source.setData(this.data); return; }
    if (!this.data.features.length) return;
    const before = weatherContourBeforeId(this.map), layout = { 'line-cap': 'round', 'line-join': 'round' } as const;
    this.map.addSource(SOURCE, { type: 'geojson', data: this.data });
    this.map.addLayer({ id: HALO, type: 'line', source: SOURCE, layout, paint: { 'line-color': '#ffffff', 'line-opacity': 0.75, 'line-width': ['case', ['get', 'strong'], 4, 2.6] } }, before);
    this.map.addLayer({ id: LINE, type: 'line', source: SOURCE, layout, paint: { 'line-color': '#3a0716', 'line-width': ['case', ['get', 'strong'], 2, 1.1] } }, before);
  };
}
