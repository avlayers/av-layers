import type { GeoPoint } from '@av/client';
import type { Map } from 'maplibre-gl';
import type { ChannelView, MapChannel } from '../../channels/channel';
import { themeOption, type MapTheme } from '../../themes/registry';
import { sitesBeforeId } from '../sky/sky-layer-order';
import { nearestSite, siteAt, type SiteCatalog } from './site-catalog';

const SOURCE = 'av-sites', DOT = 'av-sites-dot', LABEL = 'av-sites-label';
/** Dots draw, and clicks snap to them, from this zoom; the catalog loads one zoom earlier. */
const SITES_MIN_ZOOM = 8;
const SNAP_MAX_M = 2_000, LABEL_CHARS = 28;
const ATTRIBUTION = 'Sites: <a href="https://www.paragliding.earth/" target="_blank">ParaglidingEarth</a> (CC BY-SA 3.0), '
  + '<a href="https://www.openstreetmap.org/copyright" target="_blank">© OpenStreetMap contributors</a>';

/** Snap radius in metres: `px` CSS pixels at `lat` and `zoom` on MapLibre's 512 px world, at most 2 km, or 0 below z8. */
export function snapRadius(lat: number, zoom: number, px: number): number {
  if (zoom < SITES_MIN_ZOOM) return 0;
  return Math.min(px * 40_075_016.686 * Math.cos(lat * Math.PI / 180) / (512 * 2 ** zoom), SNAP_MAX_M);
}

function features(catalog: SiteCatalog) {
  const out = [];
  for (let i = 0; i < catalog.size; i++) {
    const name = catalog.name[i]!;
    out.push({
      type: 'Feature' as const,
      properties: name ? { n: name.length > LABEL_CHARS ? `${name.slice(0, LABEL_CHARS - 1).trimEnd()}…` : name } : {},
      geometry: { type: 'Point' as const, coordinates: [catalog.lon[i]!, catalog.lat[i]!] }
    });
  }
  return { type: 'FeatureCollection' as const, features: out };
}

function paint(theme: MapTheme) {
  const { poiText, textHalo } = themeOption(theme).basemap;
  return { dot: { 'circle-color': poiText, 'circle-stroke-color': textHalo }, label: { 'text-color': poiText, 'text-halo-color': textHalo } };
}

/**
 * Flying-site launches as map POIs (see README). Loads the catalog the first time the map
 * rests at z7 or closer; `snap` finds the launch a click lands on.
 */
export class SitesChannel implements MapChannel {
  private catalog: SiteCatalog | null = null;
  private theme: MapTheme;
  private peeking: boolean;
  private readonly abort = new AbortController();

  /** `snapPx` is the click radius in CSS pixels: wider for touch. */
  constructor(private readonly map: Map, view: ChannelView, load: (signal: AbortSignal) => Promise<SiteCatalog>, private readonly snapPx = 24) {
    this.theme = view.theme;
    this.peeking = view.peeking;
    const start = (): void => {
      if (map.getZoom() < SITES_MIN_ZOOM - 1) return;
      map.off('idle', start);
      load(this.abort.signal).then(catalog => {
        if (this.abort.signal.aborted || !catalog.size) return;
        this.catalog = catalog;
        this.install();
      }, () => { /* Without sites, clicks open the point as clicked. */ });
    };
    map.on('idle', start);
    this.stopLoading = () => map.off('idle', start);
    map.on('style.load', this.install);
  }

  /** The launch a click at `point` and `zoom` lands on, at the catalog's coordinates, or null. */
  snap(point: GeoPoint, zoom: number): GeoPoint | null {
    const radius = this.catalog && !this.peeking ? snapRadius(point.lat, zoom, this.snapPx) : 0;
    const row = radius > 0 ? nearestSite(this.catalog!, point, radius) : -1;
    return row < 0 ? null : { lat: this.catalog!.lat[row]!, lon: this.catalog!.lon[row]! };
  }

  /** The name of the launch at exactly `point`, or null. */
  nameAt(point: GeoPoint): string | null {
    const row = this.catalog ? siteAt(this.catalog, point) : -1;
    return row < 0 ? null : this.catalog!.name[row] || null;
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
    this.abort.abort();
    this.stopLoading();
    this.map.off('style.load', this.install);
    this.map.off('mouseenter', DOT, this.pointer);
    this.map.off('mouseleave', DOT, this.plain);
    try { for (const id of [LABEL, DOT]) if (this.map.getLayer(id)) this.map.removeLayer(id); if (this.map.getSource(SOURCE)) this.map.removeSource(SOURCE); } catch { /* map already removed */ }
  }

  private readonly stopLoading: () => void;
  private readonly pointer = (): void => { this.map.getCanvas().style.cursor = 'pointer'; };
  private readonly plain = (): void => { this.map.getCanvas().style.cursor = ''; };

  private readonly install = (): void => {
    if (!this.catalog || this.map.getLayer(DOT)) return;
    const before = sitesBeforeId(this.map), colours = paint(this.theme), visibility = this.peeking ? 'none' : 'visible';
    this.map.addSource(SOURCE, { type: 'geojson', data: features(this.catalog), maxzoom: 12, buffer: 32, attribution: ATTRIBUTION });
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
