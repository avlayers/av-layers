import type { GeoPoint } from '@av/client';
import type { GeoJSONSource, Map } from 'maplibre-gl';
import type { ChannelView, MapChannel } from '../../channels/channel';
import { themeOption, type MapTheme } from '../../themes/registry';
import { sitesBeforeId } from '../sky/sky-layer-order';
import { tilesFor, type Site, type SiteCatalog } from './site-catalog';

const SOURCE = 'av-sites', DOT = 'av-sites-dot', LABEL = 'av-sites-label';
/** Dots draw, and clicks snap to them, from z8; tiles load from z5 so they are ready on the way in. */
const SITES_MIN_ZOOM = 8, LOAD_MIN_ZOOM = 5;
const SNAP_MAX_M = 2_000, LABEL_CHARS = 28;
const ATTRIBUTION = 'Sites: <a href="https://www.paragliding.earth/" target="_blank">ParaglidingEarth</a> (CC BY-SA 3.0), '
  + '<a href="https://www.openstreetmap.org/copyright" target="_blank">© OpenStreetMap contributors</a>';

/** Snap radius in metres: `px` CSS pixels at `lat` and `zoom` on MapLibre's 512 px world, at most 2 km, or 0 below z8. */
export function snapRadius(lat: number, zoom: number, px: number): number {
  if (zoom < SITES_MIN_ZOOM) return 0;
  return Math.min(px * 40_075_016.686 * Math.cos(lat * Math.PI / 180) / (512 * 2 ** zoom), SNAP_MAX_M);
}

function paint(theme: MapTheme) {
  const { poiText, textHalo } = themeOption(theme).basemap;
  return { dot: { 'circle-color': poiText, 'circle-stroke-color': textHalo }, label: { 'text-color': poiText, 'text-halo-color': textHalo } };
}

/**
 * Flying-site launches as map POIs (see README). At start and after each move at z5 or closer it loads the
 * site tiles around the view and adds their launches to the map; `snap` finds the launch a click lands on.
 */
export class SitesChannel implements MapChannel {
  private theme: MapTheme;
  private peeking: boolean;
  private destroyed = false;
  private nextId = 0;

  /** `snapPx` is the click radius in CSS pixels: wider for touch. */
  constructor(private readonly map: Map, view: ChannelView, private readonly catalog: SiteCatalog, private readonly snapPx = 24) {
    this.theme = view.theme;
    this.peeking = view.peeking;
    map.on('moveend', this.load);
    map.on('style.load', this.install);
    this.load();
  }

  /** The loaded launch a click at `point` and `zoom` lands on, or null. */
  snap(point: GeoPoint, zoom: number): Site | null {
    const radius = this.peeking ? 0 : snapRadius(point.lat, zoom, this.snapPx);
    return radius > 0 ? this.catalog.nearest(point, radius) : null;
  }

  /** The name of the loaded launch at exactly `point`, or null. */
  nameAt(point: GeoPoint): string | null {
    return this.catalog.at(point)?.name || null;
  }

  update(view: ChannelView): void {
    if (view.theme === this.theme && view.peeking === this.peeking) return;
    const repaint = view.theme !== this.theme;
    this.theme = view.theme; this.peeking = view.peeking;
    if (!this.map.getLayer(DOT)) return;
    if (repaint) {
      const { dot, label } = paint(this.theme);
      this.map.setPaintProperty(DOT, 'circle-color', dot['circle-color']);
      this.map.setPaintProperty(DOT, 'circle-stroke-color', dot['circle-stroke-color']);
      this.map.setPaintProperty(LABEL, 'text-color', label['text-color']);
      this.map.setPaintProperty(LABEL, 'text-halo-color', label['text-halo-color']);
    }
    for (const id of [DOT, LABEL]) this.map.setLayoutProperty(id, 'visibility', this.peeking ? 'none' : 'visible');
  }

  /** Sites are static: they stay on the map through suspension. */
  clear(): void {}

  destroy(): void {
    this.destroyed = true;
    this.map.off('moveend', this.load);
    this.map.off('style.load', this.install);
    this.map.off('mouseenter', DOT, this.pointer);
    this.map.off('mouseleave', DOT, this.plain);
    try { for (const id of [LABEL, DOT]) if (this.map.getLayer(id)) this.map.removeLayer(id); if (this.map.getSource(SOURCE)) this.map.removeSource(SOURCE); } catch { /* map already removed */ }
  }

  private readonly pointer = (): void => { this.map.getCanvas().style.cursor = 'pointer'; };
  private readonly plain = (): void => { this.map.getCanvas().style.cursor = ''; };

  private feature(site: Site) {
    const { name } = site;
    return {
      type: 'Feature' as const, id: this.nextId++,
      properties: name ? { n: name.length > LABEL_CHARS ? `${name.slice(0, LABEL_CHARS - 1).trimEnd()}…` : name } : {},
      geometry: { type: 'Point' as const, coordinates: [site.lon, site.lat] }
    };
  }

  private readonly load = (): void => {
    if (this.map.getZoom() < LOAD_MIN_ZOOM) return;
    const bounds = this.map.getBounds(), center = this.map.getCenter();
    const keys = tilesFor({ west: bounds.getWest(), south: bounds.getSouth(), east: bounds.getEast(), north: bounds.getNorth() }, { lat: center.lat, lon: center.lng });
    void this.catalog.want(keys).then(sites => {
      if (this.destroyed || !sites.length) return;
      const source = this.map.getSource<GeoJSONSource>(SOURCE);
      if (source) source.updateData({ add: sites.map(site => this.feature(site)) });
      else this.install();
    });
  };

  private readonly install = (): void => {
    if (this.map.getLayer(DOT)) return;
    const features = [...this.catalog.sites()].map(site => this.feature(site));
    if (!features.length) return;
    const before = sitesBeforeId(this.map), colours = paint(this.theme), visibility = this.peeking ? 'none' : 'visible';
    // Before the style has loaded this throws; `style.load` installs then.
    try { this.map.addSource(SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features }, maxzoom: 12, buffer: 32, attribution: ATTRIBUTION }); } catch { return; }
    this.map.addLayer({
      id: DOT, type: 'circle', source: SOURCE, minzoom: SITES_MIN_ZOOM, layout: { visibility },
      paint: { ...colours.dot, 'circle-radius': ['interpolate', ['linear'], ['zoom'], SITES_MIN_ZOOM, 2, 12, 4], 'circle-stroke-width': 1, 'circle-opacity': 0.85 }
    }, before);
    this.map.addLayer({
      id: LABEL, type: 'symbol', source: SOURCE, minzoom: 11, filter: ['has', 'n'],
      layout: {
        visibility, 'text-field': ['get', 'n'], 'text-font': ['Noto Sans Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 11, 10, 14, 11], 'text-anchor': 'top', 'text-offset': [0, 0.5]
      },
      paint: { ...colours.label, 'text-halo-width': 1.5 }
    }, before);
    this.map.on('mouseenter', DOT, this.pointer);
    this.map.on('mouseleave', DOT, this.plain);
  };
}
