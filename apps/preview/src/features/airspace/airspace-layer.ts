import { addProtocol, type ExpressionSpecification, type FilterSpecification, type Map as MapLibreMap, type SymbolLayerSpecification } from 'maplibre-gl';
import { themeOption, type MapTheme } from '../../themes/registry';
import { AIRSPACE_BAND_ID, airspaceBeforeId, airspaceLabelBeforeId, removeStyle } from '../sky/sky-layer-order';
import { limitKey, tileKey, TILE_ZOOM } from './airspace-format';
import { AIRSPACE_TAG } from './airspace-release';

const SCHEME = 'av-airspace', SOURCE = 'av-airspace';
const BAND = AIRSPACE_BAND_ID, BAND_QUIET = 'av-airspace-band-quiet', EDGE = 'av-airspace-edge', DASH = 'av-airspace-dash', LINE_LABEL = 'av-airspace-line-label', POINT_LABEL = 'av-airspace-point-label';
const LAYERS = [BAND, BAND_QUIET, EDGE, DASH, LINE_LABEL, POINT_LABEL];
/** Nothing draws below z8; labels from z10. */
const MIN_ZOOM = 8, LABEL_ZOOM = 10;
/** Floors above this are subdued: a faint edge, no band, no label (plan §4.3). */
const STRONG_FLOOR_M = 3500;
/** Metres per CSS pixel at the equator on MapLibre's 512 px world at z0. */
const EQUATOR_M_PER_PX = 40_075_016.7 / 512;

const kind = ['get', 'k'] as ExpressionSpecification;
const strong = ['<=', ['get', 'lo'], STRONG_FLOOR_M] as ExpressionSpecification;
const loud = ['match', kind, ['nogo', 'danger'], true, false] as ExpressionSpecification;
/** Floors at the surface (`isSurface`), as the floor's `limitKey`. */
const surfaces = (['ft', 'm'] as const).flatMap(u => (['GND', 'MSL'] as const).map(d => limitKey({ v: 0, u, d })));
const fromGround = ['in', ['get', 'f'], ['literal', surfaces]] as ExpressionSpecification;
const area = (filter: FilterSpecification) => ['all', ['==', ['geometry-type'], 'Polygon'], filter] as FilterSpecification;

/**
 * `scale` times the band width at each zoom, the width capped at half the area's inscribed radius so the band stays inside
 * small areas. The equator's scale under-reads, so the cap errs small.
 */
function band(scale: number): ExpressionSpecification {
  const stops = [8, 9, 10, 11, 12, 13, 14].flatMap(zoom => [zoom, ['*', scale, ['min', bandPx(zoom), ['*', ['get', 'r'], 2 ** zoom / EQUATOR_M_PER_PX / 2]]]]);
  return ['interpolate', ['exponential', 2], ['zoom'], ...stops] as ExpressionSpecification;
}
const bandPx = (zoom: number) => Math.min(9, 3 + 1.5 * (zoom - MIN_ZOOM));

function colours(theme: MapTheme) {
  const { airspaceControl, airspaceNoGo, textHalo } = themeOption(theme).basemap;
  return { hue: ['match', kind, ['nogo', 'danger'], airspaceNoGo, airspaceControl] as ExpressionSpecification, halo: textHalo };
}

let presence: Promise<ReadonlySet<number>> | null = null;
/** Tiles the release holds (`tiles.json`, x * 128 + y); a tile it lacks is empty sea. A failed read is retried after 30 s. */
const held = () => presence ??= fetch(`/airspace/${AIRSPACE_TAG}/tiles.json`).then(response => {
  if (!response.ok) throw new Error(`airspace tiles.json ${response.status}`);
  return response.json() as Promise<number[]>;
}).then(keys => new Set(keys), error => { setTimeout(() => { presence = null; }, 30_000); throw error; });

addProtocol(SCHEME, async ({ url }, controller) => {
  const [x, y] = url.slice(SCHEME.length + 3).split('/').slice(1).map(Number) as [number, number];
  if (!(await held()).has(tileKey(x, y))) return { data: new ArrayBuffer(0) };
  const response = await fetch(`/airspace/${AIRSPACE_TAG}/${TILE_ZOOM}/${x}/${y}.pbf`, { signal: controller.signal });
  if (!response.ok) throw new Error(`airspace tile ${response.status}`);
  return { data: await response.arrayBuffer() };
});

/**
 * Airspace from the deployed openAIP release (see README): edges from z8, a tint band inside strong areas, and floor labels
 * from z10. Installed on the first show and after each style load; hidden while off or peeking, when MapLibre loads none of its tiles.
 */
export class AirspaceLayer {
  private shown = false;

  constructor(private readonly map: MapLibreMap, private theme: MapTheme) {
    map.on('style.load', this.install);
    this.install();
  }

  show(on: boolean): void {
    if (on === this.shown) return;
    this.shown = on;
    for (const id of LAYERS) if (this.map.getLayer(id)) this.map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  }

  setTheme(theme: MapTheme): void {
    if (theme === this.theme) return;
    this.theme = theme;
    if (!this.map.getLayer(EDGE)) return;
    const { hue, halo } = colours(theme);
    for (const id of [BAND, BAND_QUIET, EDGE, DASH]) this.map.setPaintProperty(id, 'line-color', hue);
    for (const id of [LINE_LABEL, POINT_LABEL]) { this.map.setPaintProperty(id, 'text-color', hue); this.map.setPaintProperty(id, 'text-halo-color', halo); }
  }

  destroy(): void {
    this.map.off('style.load', this.install);
    try { removeStyle(this.map, [...LAYERS].reverse(), [SOURCE]); } catch { /* map already removed */ }
  }

  private readonly install = (): void => {
    const map = this.map;
    if (map.getSource(SOURCE)) return;
    const { hue, halo } = colours(this.theme), visibility = this.shown ? 'visible' : 'none', before = airspaceBeforeId(map);
    // Before the style has loaded this throws; `style.load` installs then.
    try {
      map.addSource(SOURCE, {
        type: 'vector', tiles: [`${SCHEME}://{z}/{x}/{y}`], minzoom: TILE_ZOOM, maxzoom: TILE_ZOOM,
        attribution: `© <a href="https://www.openaip.net" target="_blank">openAIP</a> (CC BY-NC 4.0), ${AIRSPACE_TAG.slice('airspace-'.length, 'airspace-'.length + 10)}`
      });
    } catch { return; }
    // MATZ (notice) and high floors: a thin edge.
    const width = (strongPx: ExpressionSpecification | number) => ['case', ['all', strong, ['!=', kind, 'notice']], strongPx, 0.8] as ExpressionSpecification;
    const edgeWidth = ['interpolate', ['linear'], ['zoom'], MIN_ZOOM, width(['case', loud, 1.2, 0.9]), 12, width(1.6)] as ExpressionSpecification;
    const edgeOpacity = ['case', strong, ['match', kind, 'notice', 0.7, 1], 0.35] as ExpressionSpecification;
    // Inside the edge: MVT rings wind clockwise on screen, so a positive offset is inward for outer rings and holes alike.
    // No-go, caution and ground-up areas carry it from z8; the rest from z10, with the labels.
    // MATZ (notice) carries none.
    const banded = ['any', loud, fromGround] as ExpressionSpecification, tinted = ['all', strong, ['!=', kind, 'notice']] as ExpressionSpecification;
    const bandPaint = { 'line-color': hue, 'line-width': band(1), 'line-offset': band(0.5), 'line-opacity': 0.22 };
    map.addLayer({
      id: BAND, type: 'line', source: SOURCE, 'source-layer': 'area', minzoom: MIN_ZOOM, filter: area(['all', tinted, banded]),
      layout: { visibility, 'line-join': 'round' }, paint: bandPaint
    }, before);
    map.addLayer({
      id: BAND_QUIET, type: 'line', source: SOURCE, 'source-layer': 'area', minzoom: LABEL_ZOOM, filter: area(['all', tinted, ['!', banded]]),
      layout: { visibility, 'line-join': 'round' }, paint: bandPaint
    }, before);
    map.addLayer({
      id: EDGE, type: 'line', source: SOURCE, 'source-layer': 'area', minzoom: MIN_ZOOM, filter: area(['match', kind, ['ctl', 'nogo'], true, false]),
      layout: { visibility, 'line-join': 'round' }, paint: { 'line-color': hue, 'line-width': edgeWidth, 'line-opacity': edgeOpacity }
    }, before);
    map.addLayer({
      id: DASH, type: 'line', source: SOURCE, 'source-layer': 'area', minzoom: MIN_ZOOM, filter: area(['match', kind, ['radio', 'danger', 'notice'], true, false]),
      layout: { visibility }, paint: { 'line-color': hue, 'line-width': edgeWidth, 'line-opacity': edgeOpacity, 'line-dasharray': [3, 2] }
    }, before);
    const text: SymbolLayerSpecification['layout'] = {
      visibility, 'text-field': ['get', 'lab'], 'text-font': ['Noto Sans Regular'], 'text-size': ['interpolate', ['linear'], ['zoom'], LABEL_ZOOM, 10.5, 14, 12],
      'symbol-sort-key': ['get', 'pri']
    };
    const paint = { 'text-color': hue, 'text-halo-color': halo, 'text-halo-width': 1.5 };
    map.addLayer({
      id: LINE_LABEL, type: 'symbol', source: SOURCE, 'source-layer': 'label', minzoom: LABEL_ZOOM,
      filter: ['all', ['==', ['geometry-type'], 'LineString'], strong],
      layout: { ...text, 'symbol-placement': 'line', 'symbol-spacing': 400, 'text-max-angle': 30 }, paint
    }, before);
    // Above basemap labels, so a village name can't hide the only label on a small R circle. Over a launch the text sits above its icon.
    map.addLayer({
      id: POINT_LABEL, type: 'symbol', source: SOURCE, 'source-layer': 'label', minzoom: LABEL_ZOOM,
      filter: ['all', ['==', ['geometry-type'], 'Point'], strong],
      layout: {
        ...text, 'text-anchor': ['case', ['has', 'up'], 'bottom', 'center'],
        // Clears the launch disc and hazard ring, which grow with zoom (`sites-layer.ts`).
        'text-offset': ['interpolate', ['linear'], ['zoom'], LABEL_ZOOM, ['case', ['has', 'up'], ['literal', [0, -1.3]], ['literal', [0, 0]]], 13, ['case', ['has', 'up'], ['literal', [0, -2.1]], ['literal', [0, 0]]]]
      }, paint
    }, airspaceLabelBeforeId(map));
  };
}
