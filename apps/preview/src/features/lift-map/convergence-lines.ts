import type { FieldMosaic } from '@av/client';
import { convergenceLines, type ConvergenceLineCollection } from '@av/client/convergence-lines';
import type { Grid, GridGeometry } from '@av/contracts/geometry';
import type { LayerId } from '@av/contracts/layers';
import type { Map } from 'maplibre-gl';
import { weatherContourBeforeId } from '../sky/sky-layer-order';

const SOURCE = 'av-convergence-lines', HALO = 'av-convergence-halo', LINE = 'av-convergence-line';
const EMPTY: ConvergenceLineCollection = { type: 'FeatureCollection', features: [] };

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
