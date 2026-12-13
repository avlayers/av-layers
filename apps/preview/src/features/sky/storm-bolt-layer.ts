import type { Map as MapLibreMap } from 'maplibre-gl';
import type { PrecipField } from './precip-field';
import { BOLT_FILL, BOLT_POINTS, BOLT_RIM } from './bolt-shape';
import { BOLT_ZOOMED_M, type StormBolts, type StormCandidate } from './storm-bolts';
import { removeStyle, stormBoltBeforeId } from './sky-layer-order';

const SOURCE_ID = 'av-storm-bolts', LAYER_ID = 'av-storm-bolts', IMAGE_ID = 'av-storm-bolt';
const BOLT_PX = 18, PIXEL_RATIO = 4, BOLT_CELL_PX = 64, BOLT_MIN_ZOOM = 3, BOLT_MAX_ZOOM = 12, BOLT_FILL_ZOOM = 9, EARTH_M = 40_075_016;

/**
 * Bolts as GeoJSON points, each with the zoom it first shows at. From zoom 3 to 12 the rain-ranked candidates (then by
 * node id) take one 512-px-world cell of `BOLT_CELL_PX` each and keep three quarters of that cell, or of the ground floor
 * at their latitude when larger, from every bolt already placed; a bolt once placed stays at higher zooms. The floor is
 * `floorM` below `BOLT_FILL_ZOOM`, then `BOLT_ZOOMED_M` or `floorM` when smaller, so a zoomed-in phone screen over a coarse
 * model's storm finds a bolt.
 */
export function boltFeatures(bolts: StormBolts): GeoJSON.Feature<GeoJSON.Point, { minZoom: number }>[] {
  const order = [...bolts.candidates].sort((a, b) => b.rate - a.rate || a.id - b.id), shown = new Map<StormCandidate, number>();
  const at = order.map(c => {
    const lat = Math.max(-85, Math.min(85, c.lat)) * Math.PI / 180, s = Math.sin(lat);
    // Mercator x, y and world units per ground metre.
    return [(c.lon + 180) / 360, 0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI), 1 / (EARTH_M * Math.cos(lat))] as const;
  });
  const scales = at.map(p => p[2]), widest = Math.max(0, ...scales), narrowest = Math.min(Infinity, ...scales);
  const groundM = (zoom: number) => zoom < BOLT_FILL_ZOOM ? bolts.floorM : Math.min(bolts.floorM, BOLT_ZOOMED_M);
  for (let zoom = BOLT_MIN_ZOOM; zoom <= BOLT_MAX_ZOOM; zoom++) {
    const cell = BOLT_CELL_PX / (512 * 2 ** zoom), floorM = groundM(zoom);
    // Once the last zoom's cell (even across) fit inside every ground gap at this floor, no more bolts can come.
    if (zoom > BOLT_FILL_ZOOM && 2 * cell * Math.SQRT2 <= 0.75 * floorM * narrowest) break;
    const reach = Math.max(cell, floorM * widest), taken = new Set<string>(), near = new Map<string, number[]>();
    const bucket = (i: number, size: number) => [Math.floor(at[i]![0] / size), Math.floor(at[i]![1] / size)] as const;
    const place = (i: number) => {
      const [cx, cy] = bucket(i, cell), [rx, ry] = bucket(i, reach), k = `${rx}:${ry}`;
      taken.add(`${cx}:${cy}`);
      const list = near.get(k);
      if (list) list.push(i); else near.set(k, [i]);
    };
    const free = (i: number) => {
      const [x, y, scale] = at[i]!, [cx, cy] = bucket(i, cell), [rx, ry] = bucket(i, reach), gap = (0.75 * Math.max(cell, floorM * scale)) ** 2;
      if (taken.has(`${cx}:${cy}`)) return false;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        for (const j of near.get(`${rx + dx}:${ry + dy}`) ?? []) if ((at[j]![0] - x) ** 2 + (at[j]![1] - y) ** 2 < gap) return false;
      }
      return true;
    };
    // Bolts already shown keep their place, so zooming in only adds bolts.
    order.forEach((c, i) => { if (shown.has(c)) place(i); });
    order.forEach((c, i) => { if (!shown.has(c) && free(i)) { place(i); shown.set(c, zoom); } });
  }
  return [...shown].map(([c, minZoom]) => ({ type: 'Feature', geometry: { type: 'Point', coordinates: [c.lon, c.lat] }, properties: { minZoom } }));
}

/** An 18 px yellow bolt with a dark rim, drawn at 4×. */
function boltImage(): ImageData {
  const size = BOLT_PX * PIXEL_RATIO, inset = 3, span = size - 2 * inset;
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(size, size) : Object.assign(document.createElement('canvas'), { width: size, height: size });
  const context = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  context.beginPath();
  BOLT_POINTS.forEach(([x, y], i) => context[i ? 'lineTo' : 'moveTo'](inset + x * span, inset + y * span));
  context.closePath();
  context.lineJoin = 'round'; context.lineWidth = 7; context.strokeStyle = BOLT_RIM; context.stroke();
  context.fillStyle = BOLT_FILL; context.fill();
  return context.getImageData(0, 0, size, size);
}

/** Owns the `av-storm-bolts` symbols: a rain field's storms (`PrecipField.bolts`), above the rain lines and below the sites. */
export class StormBoltLayer {
  private readonly features = new WeakMap<PrecipField, GeoJSON.FeatureCollection>();
  private shown: PrecipField | null = null;

  constructor(private readonly map: MapLibreMap) {}

  paint(field: PrecipField, visible: boolean): void {
    if (!field.bolts && !this.shown) return;
    let data = this.features.get(field);
    if (!data) this.features.set(field, data = { type: 'FeatureCollection', features: field.bolts ? boltFeatures(field.bolts) : [] });
    const source = this.map.getSource(SOURCE_ID) as { setData(data: GeoJSON.FeatureCollection): void } | undefined;
    if (source) { if (this.shown !== field) source.setData(data); }
    else {
      if (!this.map.hasImage(IMAGE_ID)) this.map.addImage(IMAGE_ID, boltImage(), { pixelRatio: PIXEL_RATIO });
      this.map.addSource(SOURCE_ID, { type: 'geojson', data, maxzoom: 14 });
      this.map.addLayer({
        id: LAYER_ID, type: 'symbol', source: SOURCE_ID, filter: ['>=', ['zoom'], ['get', 'minZoom']],
        layout: { 'icon-image': IMAGE_ID, 'icon-allow-overlap': true, 'icon-ignore-placement': true, visibility: visible ? 'visible' : 'none' }
      }, stormBoltBeforeId(this.map));
    }
    this.shown = field;
    this.setVisible(visible);
  }

  setVisible(visible: boolean): void {
    if (this.map.getLayer(LAYER_ID)) this.map.setLayoutProperty(LAYER_ID, 'visibility', visible ? 'visible' : 'none');
  }

  clear(): void {
    this.shown = null;
    removeStyle(this.map, [LAYER_ID], [SOURCE_ID]);
  }
}
