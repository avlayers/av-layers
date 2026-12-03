import type { GeoPoint } from '@av/client';
import type { ExpressionSpecification, GeoJSONSource, Map } from 'maplibre-gl';
import type { ChannelView, MapChannel } from '../../channels/channel';
import { themeOption, type MapTheme } from '../../themes/registry';
import { sitesBeforeId } from '../sky/sky-layer-order';
import { tilesFor, type Site, type SiteCatalog } from './site-catalog';
import { wingIcon } from './site-icon';

const SOURCE = 'av-sites', DOT = 'av-sites-dot', ICON = 'av-sites-icon', LABEL = 'av-sites-label', WING = 'av-site-wing';
/** Dots draw, and clicks snap to them, from z8; wing icons replace the dots at z10. Tiles load from z5 so they are ready on the way in. */
const SITES_MIN_ZOOM = 8, ICON_MIN_ZOOM = 10, LOAD_MIN_ZOOM = 5;
/** Dots fade out over this much zoom past z10, covering the icons' fade-in. */
const DOT_FADE = 0.3;
const LAYERS = [DOT, ICON, LABEL];
const SNAP_MAX_M = 2_000, LABEL_CHARS = 28;
const ATTRIBUTION = 'Sites: <a href="https://www.paragliding.earth/" target="_blank">ParaglidingEarth</a> (CC BY-SA 3.0), '
  + '<a href="https://www.openstreetmap.org/copyright" target="_blank">© OpenStreetMap contributors</a>';

/** Snap radius in metres: `px` CSS pixels at `lat` and `zoom` on MapLibre's 512 px world, at most 2 km, or 0 below z8. */
export function snapRadius(lat: number, zoom: number, px: number): number {
  if (zoom < SITES_MIN_ZOOM) return 0;
  return Math.min(px * 40_075_016.686 * Math.cos(lat * Math.PI / 180) / (512 * 2 ** zoom), SNAP_MAX_M);
}

function colours(theme: MapTheme) {
  const { siteMarker, placeText, textHalo } = themeOption(theme).basemap;
  return { marker: siteMarker, text: placeText, halo: textHalo };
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

  /** `snapPx` is the click radius in CSS pixels: wider for touch. `onSites` runs after each tile's launches arrive. */
  constructor(private readonly map: Map, view: ChannelView, private readonly catalog: SiteCatalog, private readonly snapPx = 24, private readonly onSites: () => void = () => {}) {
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

  /** The loaded launch nearest `point` within `radiusM` metres, or null: where a fresh route starts. */
  launch(point: GeoPoint, radiusM: number): Site | null {
    return this.catalog.nearest(point, radiusM);
  }

  update(view: ChannelView): void {
    if (view.theme === this.theme && view.peeking === this.peeking) return;
    const repaint = view.theme !== this.theme;
    this.theme = view.theme; this.peeking = view.peeking;
    if (!this.map.getLayer(DOT)) return;
    if (repaint) {
      const { marker, text, halo } = colours(this.theme);
      this.map.setPaintProperty(DOT, 'circle-color', marker);
      this.map.setPaintProperty(DOT, 'circle-stroke-color', halo);
      this.map.setPaintProperty(LABEL, 'text-color', text);
      this.map.setPaintProperty(LABEL, 'text-halo-color', halo);
      this.map.updateImage(WING, wingIcon(marker, halo));
    }
    for (const id of LAYERS) this.map.setLayoutProperty(id, 'visibility', this.peeking ? 'none' : 'visible');
  }

  /** Sites are static: they stay on the map through suspension. */
  clear(): void {}

  destroy(): void {
    this.destroyed = true;
    this.map.off('moveend', this.load);
    this.map.off('style.load', this.install);
    this.map.off('mouseenter', [DOT, ICON], this.pointer); this.map.off('mouseleave', [DOT, ICON], this.plain);
    try {
      for (const id of [...LAYERS].reverse()) if (this.map.getLayer(id)) this.map.removeLayer(id);
      if (this.map.getSource(SOURCE)) this.map.removeSource(SOURCE);
      if (this.map.hasImage(WING)) this.map.removeImage(WING);
    } catch { /* map already removed */ }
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

  /** Loads the tile holding `point`, wherever the view is. */
  want(point: GeoPoint): void {
    this.request(tilesFor({ west: point.lon, south: point.lat, east: point.lon, north: point.lat }, point));
  }

  private readonly load = (): void => {
    if (this.map.getZoom() < LOAD_MIN_ZOOM) return;
    const bounds = this.map.getBounds(), center = this.map.getCenter();
    this.request(tilesFor({ west: bounds.getWest(), south: bounds.getSouth(), east: bounds.getEast(), north: bounds.getNorth() }, { lat: center.lat, lon: center.lng }));
  };

  private request(keys: readonly number[]): void {
    this.catalog.want(keys, sites => {
      if (this.destroyed) return;
      const source = this.map.getSource<GeoJSONSource>(SOURCE);
      if (source) source.updateData({ add: sites.map(site => this.feature(site)) });
      else this.install();
      this.onSites();
    });
  }

  private readonly install = (): void => {
    if (this.map.getLayer(DOT)) return;
    const features = [...this.catalog.sites()].map(site => this.feature(site));
    if (!features.length) return;
    const before = sitesBeforeId(this.map), { marker, text, halo } = colours(this.theme), visibility = this.peeking ? 'none' : 'visible';
    // Before the style has loaded this throws; `style.load` installs then.
    try { this.map.addSource(SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features }, maxzoom: 12, buffer: 32, attribution: ATTRIBUTION }); } catch { return; }
    this.map.addImage(WING, wingIcon(marker, halo), { pixelRatio: 4 });
    const fade = ['interpolate', ['linear'], ['zoom'], ICON_MIN_ZOOM, 1, ICON_MIN_ZOOM + DOT_FADE, 0] as ExpressionSpecification;
    this.map.addLayer({
      id: DOT, type: 'circle', source: SOURCE, minzoom: SITES_MIN_ZOOM, maxzoom: ICON_MIN_ZOOM + 1, layout: { visibility },
      paint: {
        'circle-color': marker, 'circle-stroke-color': halo, 'circle-radius': ['interpolate', ['linear'], ['zoom'], SITES_MIN_ZOOM, 2.5, ICON_MIN_ZOOM, 3.5],
        'circle-stroke-width': 1.25, 'circle-opacity': fade, 'circle-stroke-opacity': fade
      }
    }, before);
    this.map.addLayer({
      id: ICON, type: 'symbol', source: SOURCE, minzoom: ICON_MIN_ZOOM,
      layout: { visibility, 'icon-image': WING, 'icon-size': ['interpolate', ['linear'], ['zoom'], ICON_MIN_ZOOM, 0.95, 13, 1.25], 'icon-allow-overlap': true, 'icon-ignore-placement': true }
    }, before);
    this.map.addLayer({
      id: LABEL, type: 'symbol', source: SOURCE, minzoom: 11, filter: ['has', 'n'],
      layout: {
        visibility, 'text-field': ['get', 'n'], 'text-font': ['Noto Sans Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 11, 10, 14, 11], 'text-anchor': 'top', 'text-offset': [0, 0.9]
      },
      paint: { 'text-color': text, 'text-halo-color': halo, 'text-halo-width': 1.5 }
    }, before);
    this.map.on('mouseenter', [DOT, ICON], this.pointer); this.map.on('mouseleave', [DOT, ICON], this.plain);
  };
}
