import { addProtocol, type ExpressionSpecification, type FilterSpecification, type Map as MapLibreMap, type SymbolLayerSpecification } from 'maplibre-gl';
import { themeOption, type MapTheme } from '../../themes/registry';
import { AIRSPACE_BAND_ID, airspaceBeforeId, airspaceLabelBeforeId, removeStyle } from '../sky/sky-layer-order';
import { TILE_ZOOM } from './airspace-format';
import { AIRSPACE_TAG } from './airspace-release';

const SCHEME = 'av-airspace', SOURCE = 'av-airspace';
const BAND = AIRSPACE_BAND_ID, EDGE = 'av-airspace-edge', DASH = 'av-airspace-dash', LINE_LABEL = 'av-airspace-line-label', POINT_LABEL = 'av-airspace-point-label';
const LAYERS = [BAND, EDGE, DASH, LINE_LABEL, POINT_LABEL];
/** Nothing draws below z8; the tint band shows on every strong area from z10, with the labels. */
const MIN_ZOOM = 8, LABEL_ZOOM = 10;
/** Floors above this are subdued: a faint edge, no band, no label (plan §4.3). */
const STRONG_FLOOR_M = 3500;
/** Metres per CSS pixel at the equator on MapLibre's 512 px world at z0. */
const EQUATOR_M_PER_PX = 40_075_016.7 / 512;

const kind = ['get', 'k'] as ExpressionSpecification;
const strong = ['<=', ['get', 'lo'], STRONG_FLOOR_M] as ExpressionSpecification;
const loud = ['match', kind, ['nogo', 'danger'], true, false] as ExpressionSpecification;
/** Floors at zero: `limitKey` of a ground or sea-level floor. */
const fromGround = ['==', ['slice', ['get', 'f'], 0, 2], '0 '] as ExpressionSpecification;
const area = (filter: FilterSpecification) => ['all', ['==', ['geometry-type'], 'Polygon'], filter] as FilterSpecification;

/** `px` at each zoom, capped at half the area's inscribed radius so the band never crosses the area (the equator's scale under-reads, so it errs small). */
function capped(px: (zoom: number) => number): ExpressionSpecification {
  const stops = [8, 9, 10, 11, 12, 13, 14].flatMap(zoom => [zoom, ['min', px(zoom), ['*', ['get', 'r'], 2 ** zoom / EQUATOR_M_PER_PX / 2]]]);
  return ['interpolate', ['exponential', 2], ['zoom'], ...stops] as ExpressionSpecification;
}
const bandPx = (zoom: number) => Math.min(9, 3 + 1.5 * (zoom - MIN_ZOOM));

function colours(theme: MapTheme) {
  const { airspaceControl, airspaceNoGo, textHalo } = themeOption(theme).basemap;
  return { hue: ['match', kind, ['nogo', 'danger'], airspaceNoGo, airspaceControl] as ExpressionSpecification, halo: textHalo };
}

let presence: Promise<ReadonlySet<number>> | null = null;
/** Tiles the release holds (`tiles.json`, x * 128 + y); a missing one is empty sea, not an error. */
const held = () => presence ??= fetch(`/airspace/${AIRSPACE_TAG}/tiles.json`).then(response => {
  if (!response.ok) throw new Error(`airspace tiles.json ${response.status}`);
  return response.json() as Promise<number[]>;
}).then(keys => new Set(keys), error => { presence = null; throw error; });

addProtocol(SCHEME, async ({ url }, controller) => {
  const [x, y] = url.slice(SCHEME.length + 3).split('/').slice(1).map(Number) as [number, number];
  if (!(await held()).has(x * 2 ** TILE_ZOOM + y)) return { data: new ArrayBuffer(0) };
  const response = await fetch(`/airspace/${AIRSPACE_TAG}/${TILE_ZOOM}/${x}/${y}.pbf`, { signal: controller.signal });
  if (!response.ok) throw new Error(`airspace tile ${response.status}`);
  return { data: await response.arrayBuffer() };
});

/**
 * Airspace from the deployed openAIP release (see README): edges from z8, a tint band inside strong areas, and floor labels
 * from z10. Installed on the first show and after each style load; hidden, not removed, while off or peeking.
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
    for (const id of [BAND, EDGE, DASH]) this.map.setPaintProperty(id, 'line-color', hue);
    for (const id of [LINE_LABEL, POINT_LABEL]) { this.map.setPaintProperty(id, 'text-color', hue); this.map.setPaintProperty(id, 'text-halo-color', halo); }
  }

  destroy(): void {
    this.map.off('style.load', this.install);
    try { removeStyle(this.map, [...LAYERS].reverse(), [SOURCE]); } catch { /* map already removed */ }
  }

  private readonly install = (): void => {
    const map = this.map;
    // Before the style has loaded this throws; `style.load` installs then.
    try { if (map.getSource(SOURCE)) return; } catch { return; }
    const { hue, halo } = colours(this.theme), visibility = this.shown ? 'visible' : 'none', before = airspaceBeforeId(map);
    map.addSource(SOURCE, {
      type: 'vector', tiles: [`${SCHEME}://{z}/{x}/{y}`], minzoom: TILE_ZOOM, maxzoom: TILE_ZOOM,
      attribution: `© <a href="https://www.openaip.net" target="_blank">openAIP</a> (CC BY-NC 4.0) ${AIRSPACE_TAG.slice('airspace-'.length, 'airspace-'.length + 10)}`
    });
    const width = (strongPx: ExpressionSpecification | number) => ['case', strong, strongPx, 0.8] as ExpressionSpecification;
    const edgeWidth = ['interpolate', ['linear'], ['zoom'], MIN_ZOOM, width(['case', loud, 1.2, 0.9]), 12, width(1.6)] as ExpressionSpecification;
    const edgeOpacity = ['case', strong, ['match', kind, 'notice', 0.7, 1], 0.35] as ExpressionSpecification;
    const band = capped(bandPx), offset = capped(zoom => bandPx(zoom) / 2);
    // Inside the edge: MVT rings wind clockwise on screen, so a positive offset is inward for outer rings and holes alike.
    map.addLayer({
      id: BAND, type: 'line', source: SOURCE, 'source-layer': 'area', minzoom: MIN_ZOOM, filter: area(['all', strong, ['!=', kind, 'notice']]),
      layout: { visibility, 'line-join': 'round' },
      paint: {
        'line-color': hue, 'line-width': band, 'line-offset': offset,
        'line-opacity': ['interpolate', ['linear'], ['zoom'], LABEL_ZOOM - 0.5, ['case', ['any', loud, fromGround], 0.22, 0], LABEL_ZOOM, 0.22]
      }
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
        'text-offset': ['case', ['has', 'up'], ['literal', [0, -1.4]], ['literal', [0, 0]]]
      }, paint
    }, airspaceLabelBeforeId(map));
  };
}
