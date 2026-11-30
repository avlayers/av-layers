import type { FieldMosaic } from '@av/client';
import { prepareGridGeometry, type Grid, type GridGeometry } from '@av/contracts/geometry';
import { STATUS_MASK, STATUS_VALID, type LayerId } from '@av/contracts/layers';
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

/** The layer's `lines` levels traced and smoothed in grid space through the valid cells of `mosaic` on `grid`, then mapped to lon/lat. */
export function convergenceLines(mosaic: FieldMosaic, layer: LayerId, grid: Grid, geometry: GridGeometry = prepareGridGeometry(grid)): LineCollection {
  const levels = scalarLayer(layer)?.lines ?? [], { width, height, stride, originX, originY } = mosaic;
  const valid = mosaic.flags.map(flags => (flags & STATUS_MASK) === STATUS_VALID ? 1 : 0), units = mosaic.scale * scalarScale(layer, grid);
  // Texel nodes sit at the centres of their stride blocks.
  const toGeo = (x: number, y: number): [number, number] => {
    const point = geometry.gridToGeographic((originX + x) * stride + (stride - 1) / 2, (originY + y) * stride + (stride - 1) / 2);
    return point ? [point.lon, point.lat] : [Number.NaN, Number.NaN];
  };
  return { type: 'FeatureCollection', features: levels.flatMap((level, index) =>
    contourLines(mosaic.values, width, height, level * units + mosaic.offset, (x, y) => [x, y], { valid })
      .flatMap(line => unwrap(line.map(([x, y]) => toGeo(x, y))))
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
    this.map.addLayer({ id: LINE, type: 'line', source: SOURCE, layout, paint: { 'line-color': '#5b3f8c', 'line-width': ['case', ['get', 'strong'], 2, 1.1] } }, before);
  };
}
