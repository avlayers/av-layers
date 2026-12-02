import type { FieldMosaic } from '@av/client';
import { gridSpacingM, prepareGridGeometry, type Grid, type GridGeometry } from '@av/contracts/geometry';
import { CONVERGENCE_LINE_MAX_SPACING_M, STATUS_MASK, STATUS_VALID, type LayerId } from '@av/contracts/layers';
import type { Map } from 'maplibre-gl';
import { scalarLayer, scalarScale } from '../../layers/registry';
import { contourLines } from '../sky/contours';
import { weatherContourBeforeId } from '../sky/sky-layer-order';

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
    if (previous) point[0] -= 360 * Math.round((point[0] - previous[0]) / 360);
    part.push(point);
  }
  return parts.filter(part => part.length > 1);
}

/** Texels traced at full resolution; a larger mosaic is traced at half resolution, which keeps tracing off the frame budget. */
const TRACE_TEXELS = 250_000;

/** The highest of each 2×2 block of `values`, as map-data overviews keep it, so a line one texel wide survives; a block with fewer than two valid texels is invalid. */
function halve(values: ArrayLike<number>, valid: Uint8Array, width: number, height: number) {
  const w = width >> 1, h = height >> 1, sums = new Float32Array(w * h), ok = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let highest = -Infinity, count = 0;
    for (const i of [2 * y * width + 2 * x, 2 * y * width + 2 * x + 1, (2 * y + 1) * width + 2 * x, (2 * y + 1) * width + 2 * x + 1]) if (valid[i]) { highest = Math.max(highest, values[i]!); count++; }
    if (count >= 2) { sums[y * w + x] = highest; ok[y * w + x] = 1; }
  }
  return { values: sums, valid: ok, width: w, height: h };
}

/** A drawn line is at least this long and, where its contour closes, this many times longer than wide: a round cell or a speck is not a line. */
const LINE_MIN_LENGTH_M = 10_000, LINE_MIN_CELLS = 3, LINE_MIN_ASPECT = 2.5;
const METRES_PER_DEGREE = 111_195;

/** Whether the contour `line` (lon/lat) outlines something line-shaped: a closed one by its half perimeter and its perimeter² over area, an open one by its length. */
function lineShaped(line: [number, number][], minLengthM: number): boolean {
  const east = METRES_PER_DEGREE * Math.cos(line[0]![1] * Math.PI / 180);
  let perimeter = 0, area = 0;
  for (let i = 1; i < line.length; i++) {
    const ax = (line[i - 1]![0] - line[0]![0]) * east, ay = (line[i - 1]![1] - line[0]![1]) * METRES_PER_DEGREE;
    const bx = (line[i]![0] - line[0]![0]) * east, by = (line[i]![1] - line[0]![1]) * METRES_PER_DEGREE;
    perimeter += Math.hypot(bx - ax, by - ay);
    area += (ax * by - bx * ay) / 2;
  }
  const first = line[0]!, last = line.at(-1)!;
  if (Math.hypot(first[0] - last[0], first[1] - last[1]) > 1e-9) return perimeter >= minLengthM;
  // A rectangle `LINE_MIN_ASPECT` times longer than wide has perimeter² / area = 4 (aspect + 1)² / aspect.
  return perimeter / 2 >= minLengthM && perimeter * perimeter >= 4 * (LINE_MIN_ASPECT + 1) ** 2 / LINE_MIN_ASPECT * Math.abs(area);
}

/**
 * The layer's `lines` levels traced and smoothed in grid space through the valid cells of `mosaic`
 * on `grid`, then mapped to lon/lat, keeping the line-shaped ones (`lineShaped`); none on grids coarser than `CONVERGENCE_LINE_MAX_SPACING_M`.
 */
export function convergenceLines(mosaic: FieldMosaic, layer: LayerId, grid: Grid, geometry: GridGeometry = prepareGridGeometry(grid)): LineCollection {
  const levels = scalarLayer(layer)?.lines ?? [], { stride, originX, originY } = mosaic;
  if (!levels.length || gridSpacingM(grid) > CONVERGENCE_LINE_MAX_SPACING_M) return EMPTY;
  const full = { values: mosaic.values, valid: mosaic.flags.map(flags => (flags & STATUS_MASK) === STATUS_VALID ? 1 : 0), width: mosaic.width, height: mosaic.height };
  const coarse = full.width * full.height > TRACE_TEXELS, field = coarse ? halve(full.values, full.valid, full.width, full.height) : full;
  const units = mosaic.scale * scalarScale(layer, grid), step = coarse ? 2 : 1, shift = coarse ? 0.5 : 0;
  const minLengthM = Math.max(LINE_MIN_LENGTH_M, LINE_MIN_CELLS * gridSpacingM(grid) * stride * step);
  // Texel nodes sit at the centres of their stride blocks; a halved node at the centre of its 2×2 texels.
  const toGeo = (x: number, y: number): [number, number] => {
    const tx = x * step + shift, ty = y * step + shift;
    const point = geometry.gridToGeographic((originX + tx) * stride + (stride - 1) / 2, (originY + ty) * stride + (stride - 1) / 2);
    return point ? [point.lon, point.lat] : [Number.NaN, Number.NaN];
  };
  return { type: 'FeatureCollection', features: levels.flatMap((level, index) =>
    contourLines(field.values, field.width, field.height, level * units + mosaic.offset, (x, y) => [x, y], { valid: field.valid })
      .flatMap(line => unwrap(line.map(([x, y]) => toGeo(x, y)))).filter(line => lineShaped(line, minLengthM))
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
