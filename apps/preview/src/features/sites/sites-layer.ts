import type { GeoPoint } from '@av/client';
import type { ExpressionSpecification, GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import type { ChannelView, MapChannel } from '../../channels/channel';
import { themeOption, type MapTheme } from '../../themes/registry';
import { removeStyle, sitesBeforeId } from '../sky/sky-layer-order';
import { tilesFor, type Site, type SiteCatalog } from './site-catalog';
import { wingIcon } from './site-icon';
import { ALOFT_M, FIT_CROSS, FIT_OFF, FIT_ON, FIT_PLAIN, LAUNCH_GREEN, LAUNCH_INK, launchFit, siteMarksVersion, type LaunchFit, type LaunchWind } from './launch-fit';
import { metresPerPixel } from '../map/mercator';

const SOURCE = 'av-sites', DOT = 'av-sites-dot', DISC = 'av-sites-disc', ICON = 'av-sites-icon', ICON_ON = 'av-sites-icon-on', LABEL = 'av-sites-label';
const WING = 'av-site-wing', WING_ON = 'av-site-wing-on';
/** Opacity of a launch the wind does not suit. */
const OFF_OPACITY = 0.4;
const FIT = ['coalesce', ['feature-state', 'fit'], FIT_PLAIN] as ExpressionSpecification;
const byFit = (on: unknown, cross: unknown, off: unknown, plain: unknown) => ['match', FIT, FIT_ON, on, FIT_CROSS, cross, FIT_OFF, off, plain] as ExpressionSpecification;
/** Dots draw, and clicks snap to them, from z8; wing icons replace the dots at z10. Tiles load from z5 so they are ready on the way in. */
const SITES_MIN_ZOOM = 8, ICON_MIN_ZOOM = 10, LOAD_MIN_ZOOM = 5;
/** Dots fade out over this much zoom past z10, covering the icons' fade-in. */
const DOT_FADE = 0.3;
const LAYERS = [DOT, DISC, ICON, ICON_ON, LABEL];
const SNAP_MAX_M = 2_000, LABEL_CHARS = 28;
const ATTRIBUTION = 'Sites: <a href="https://www.paragliding.earth/" target="_blank">ParaglidingEarth</a> (CC BY-SA 3.0), '
  + '<a href="https://www.openstreetmap.org/copyright" target="_blank">© OpenStreetMap contributors</a>';

/** Snap radius in metres: `px` CSS pixels at `lat` and `zoom` on MapLibre's 512 px world, at most 2 km, or 0 below z8. */
export function snapRadius(lat: number, zoom: number, px: number): number {
  if (zoom < SITES_MIN_ZOOM) return 0;
  return Math.min(px * metresPerPixel(lat, zoom), SNAP_MAX_M);
}

const dotColour = (marker: string) => byFit(LAUNCH_GREEN, marker, marker, marker);
/** Stroke of dots and discs: a green ring on cross launches. */
const ringColour = (halo: string) => byFit(halo, LAUNCH_GREEN, halo, halo);
const discColour = (halo: string) => byFit(LAUNCH_GREEN, halo, halo, halo);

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
  private windVisible: boolean;
  /** Feature id per launch, by coordinates, so ids and fits survive a style reload. */
  private readonly ids = new Map<string, number>();
  private readonly placed: Site[] = [];
  /** Fits drawn for `fitFor`'s hour, by feature id. */
  private fits = new Map<number, LaunchFit>();
  private fitFor: { key: object; frame: string; validMs: number } | null = null;
  /** Launches in `fits` classified without the wind aloft. */
  private readonly partial = new Set<number>();

  /**
   * `snapPx` is the click radius in CSS pixels: wider for touch. `onSites` runs after each tile's launches arrive. `wind` is
   * the map's wind for the hour on screen, or null; launches show how they suit it while the wind layer is on.
   */
  constructor(private readonly map: MapLibreMap, view: ChannelView, private readonly catalog: SiteCatalog, private readonly snapPx = 24, private readonly onSites: () => void = () => {},
    private readonly wind: () => LaunchWind | null = () => null) {
    this.theme = view.theme;
    this.peeking = view.peeking;
    this.windVisible = view.windVisible;
    map.on('moveend', this.load); map.on('moveend', this.refit);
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
    this.windVisible = view.windVisible;
    if (view.theme === this.theme && view.peeking === this.peeking) { this.refit(); return; }
    const repaint = view.theme !== this.theme;
    this.theme = view.theme; this.peeking = view.peeking;
    this.refit();
    if (!this.map.getLayer(DOT)) return;
    if (repaint) {
      const { marker, text, halo } = colours(this.theme);
      this.map.setPaintProperty(DOT, 'circle-color', dotColour(marker));
      this.map.setPaintProperty(DOT, 'circle-stroke-color', halo);
      this.map.setPaintProperty(DISC, 'circle-color', discColour(halo));
      this.map.setPaintProperty(DISC, 'circle-stroke-color', ringColour(halo));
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
    this.map.off('moveend', this.load); this.map.off('moveend', this.refit);
    this.map.off('style.load', this.install);
    this.map.off('mouseenter', [DOT, ICON], this.pointer); this.map.off('mouseleave', [DOT, ICON], this.plain);
    try {
      removeStyle(this.map, [...LAYERS].reverse(), [SOURCE]);
      for (const image of [WING, WING_ON]) if (this.map.hasImage(image)) this.map.removeImage(image);
    } catch { /* map already removed */ }
  }

  private readonly pointer = (): void => { this.map.getCanvas().style.cursor = 'pointer'; };
  private readonly plain = (): void => { this.map.getCanvas().style.cursor = ''; };

  private idOf(site: Site): number {
    const key = `${site.lat},${site.lon}`;
    let id = this.ids.get(key);
    if (id === undefined) { id = this.placed.push(site) - 1; this.ids.set(key, id); }
    return id;
  }

  /** Features for `sites`, one per launch position; with `fresh`, only positions not drawn yet. */
  private features(sites: Iterable<Site>, fresh: boolean) {
    const out = [], seen = new Set<number>();
    for (const site of sites) {
      const known = this.placed.length, id = this.idOf(site);
      if (seen.has(id) || fresh && id < known) continue;
      seen.add(id); out.push(this.feature(site, id));
    }
    return out;
  }

  private feature(site: Site, id: number) {
    const { name } = site;
    return {
      type: 'Feature' as const, id,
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
      if (source) source.updateData({ add: this.features(sites, true) });
      else this.install();
      this.refit();
      this.onSites();
    });
  }

  private readonly install = (): void => {
    if (this.map.getLayer(DOT)) return;
    const features = this.features(this.catalog.sites(), false);
    if (!features.length) return;
    const before = sitesBeforeId(this.map), { marker, text, halo } = colours(this.theme), visibility = this.peeking ? 'none' : 'visible';
    // Before the style has loaded this throws; `style.load` installs then.
    try { this.map.addSource(SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features }, maxzoom: 12, buffer: 32, attribution: ATTRIBUTION }); } catch { return; }
    this.map.addImage(WING, wingIcon(marker, halo), { pixelRatio: 8 });
    this.map.addImage(WING_ON, wingIcon(LAUNCH_INK, LAUNCH_GREEN), { pixelRatio: 8 });
    const shown = byFit(1, 1, OFF_OPACITY, 1);
    this.map.addLayer({
      id: DOT, type: 'circle', source: SOURCE, minzoom: SITES_MIN_ZOOM, maxzoom: ICON_MIN_ZOOM + 1, layout: { visibility },
      paint: {
        'circle-color': dotColour(marker), 'circle-stroke-color': halo,
        'circle-radius': ['interpolate', ['linear'], ['zoom'], SITES_MIN_ZOOM, 2.5, ICON_MIN_ZOOM, 3.5],
        'circle-stroke-width': 1.25,
        'circle-opacity': ['interpolate', ['linear'], ['zoom'], ICON_MIN_ZOOM, shown, ICON_MIN_ZOOM + DOT_FADE, 0],
        'circle-stroke-opacity': ['interpolate', ['linear'], ['zoom'], ICON_MIN_ZOOM, shown, ICON_MIN_ZOOM + DOT_FADE, 0]
      }
    }, before);
    // A disc under every wing so launches stand out from the terrain: green behind a white wing when on, ringed green when cross, the halo colour otherwise.
    this.map.addLayer({
      id: DISC, type: 'circle', source: SOURCE, minzoom: ICON_MIN_ZOOM, layout: { visibility },
      paint: {
        'circle-radius': ['interpolate', ['linear'], ['zoom'], ICON_MIN_ZOOM, 10.5, 12, 16.5, 15, 23],
        'circle-color': discColour(halo), 'circle-opacity': byFit(1, 1, OFF_OPACITY, 1),
        'circle-stroke-color': ringColour(halo), 'circle-stroke-width': byFit(1.5, 2.5, 0, 0), 'circle-stroke-opacity': byFit(1, 1, 0, 0)
      }
    }, before);
    // Icons keep growing as the map zooms in, where launches are far apart: 18 px at z10, 38 px at z15.
    const iconSize = ['interpolate', ['linear'], ['zoom'], ICON_MIN_ZOOM, 1.15, 12, 1.75, 15, 2.4] as ExpressionSpecification;
    this.map.addLayer({
      id: ICON, type: 'symbol', source: SOURCE, minzoom: ICON_MIN_ZOOM,
      layout: { visibility, 'icon-image': WING, 'icon-size': iconSize, 'icon-allow-overlap': true, 'icon-ignore-placement': true },
      paint: { 'icon-opacity': byFit(0, 1, OFF_OPACITY, 1) }
    }, before);
    this.map.addLayer({
      id: ICON_ON, type: 'symbol', source: SOURCE, minzoom: ICON_MIN_ZOOM,
      layout: { visibility, 'icon-image': WING_ON, 'icon-size': iconSize, 'icon-allow-overlap': true, 'icon-ignore-placement': true },
      paint: { 'icon-opacity': byFit(1, 0, 0, 0) }
    }, before);
    this.map.addLayer({
      id: LABEL, type: 'symbol', source: SOURCE, minzoom: 11, filter: ['has', 'n'],
      layout: {
        visibility, 'text-field': ['get', 'n'], 'text-font': ['Noto Sans Regular'],
        'text-size': ['interpolate', ['linear'], ['zoom'], 11, 11, 13, 12, 16, 14], 'text-anchor': 'top',
        // Names sit just below the disc as it grows.
        'text-offset': ['interpolate', ['linear'], ['zoom'], 11, ['literal', [0, 1.4]], 12, ['literal', [0, 1.55]], 15, ['literal', [0, 1.9]]]
      },
      paint: { 'text-color': text, 'text-halo-color': halo, 'text-halo-width': 1.5, 'text-opacity': byFit(1, 1, 0.5, 1) }
    }, before);
    this.map.on('mouseenter', [DOT, ICON], this.pointer); this.map.on('mouseleave', [DOT, ICON], this.plain);
    for (const [id, fit] of this.fits) this.map.setFeatureState({ source: SOURCE, id }, { fit });
  };

  /**
   * Classifies the launches in view against the map's wind for the hour on screen, writing each change as feature-state.
   * A new hour keeps the previous marks until its wind gives a verdict; with the wind layer off, while peeking or below
   * z8, every launch returns to plain.
   */
  readonly refit = (): void => {
    const wind = this.windVisible && !this.peeking && this.map.getZoom() >= SITES_MIN_ZOOM ? this.wind() : null;
    const fresh = !wind || wind.key !== this.fitFor?.key || wind.frame !== this.fitFor.frame, fits = fresh ? new Map<number, LaunchFit>() : this.fits;
    const bounds = this.map.getBounds();
    let changed = false;
    for (let id = 0; wind && id < this.placed.length; id++) {
      const site = this.placed[id]!;
      if (fits.has(id) && !this.partial.has(id) || !site.wind || !bounds.contains([site.lon, site.lat])) continue;
      const ground = wind.sample(site.lat, site.lon, 'surface'), aloft = wind.sample(site.lat, site.lon, ALOFT_M);
      // Unsampled launches, and those without the wind aloft, are tried again on the next refit.
      const fit = ground && launchFit(site, ground, aloft);
      // Within an hour only a changed fit is written; a fresh hour writes them all below.
      if (fit !== null && fits.get(id) !== fit) { fits.set(id, fit); if (!fresh) { this.write(id, fit); changed = true; } }
      if (ground && !aloft) this.partial.add(id); else this.partial.delete(id);
    }
    if (changed) siteMarksVersion.value++;
    if (!fresh || wind && !fits.size) return;
    for (const [id, fit] of this.fits) if (fit && !fits.has(id)) this.write(id, FIT_PLAIN);
    const marked = this.fitFor || fits.size;
    this.fits = fits; this.fitFor = wind && { key: wind.key, frame: wind.frame, validMs: wind.validMs };
    if (marked) siteMarksVersion.value++;
    for (const [id, fit] of fits) this.write(id, fit);
  };

  /**
   * The marks the map shows: when their hour is valid (NaN without marks) and, per launch, its green mark
   * (`FIT_ON`, `FIT_CROSS`) or plain. Launch search shows the same, so the list never disagrees with the map.
   */
  marksFor(): { readonly validMs: number; mark(site: GeoPoint): LaunchFit } {
    const { fits, ids } = this;
    return {
      validMs: this.fitFor?.validMs ?? NaN,
      mark(site) {
        const fit = fits.get(ids.get(`${site.lat},${site.lon}`) ?? -1);
        return fit === FIT_ON || fit === FIT_CROSS ? fit : FIT_PLAIN;
      }
    };
  }

  private write(id: number, fit: LaunchFit): void {
    if (this.map.getSource(SOURCE) && this.map.getFeatureState({ source: SOURCE, id }).fit !== fit) this.map.setFeatureState({ source: SOURCE, id }, { fit });
  }
}
