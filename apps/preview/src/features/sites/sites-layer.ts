import { gustWindowHours, type GeoPoint, type PinnedBuild } from '@av/client';
import { KPH_PER_MPS } from '@av/contracts/units';
import type { ExpressionSpecification, GeoJSONSource, Map as MapLibreMap } from 'maplibre-gl';
import type { ChannelView, MapChannel } from '../../channels/channel';
import { themeOption, type MapTheme } from '../../themes/registry';
import { removeStyle, sitesBeforeId, SITE_DOT_LAYER_ID } from '../sky/sky-layer-order';
import { paraglidingExcludedName, siteTileAt as tileKey } from '@av/client/sites';
import { shortenSiteLabel, tilesFor, type Site, type SiteCatalog } from './site-catalog';
import { hazardDotIcon, starIcon, weatherIcon, wingIcon } from './site-icon';
import { ALOFT_M, FIT_CROSS, FIT_OFF, FIT_ON, FIT_PLAIN, LAUNCH_GREEN, LAUNCH_INK, UNKNOWN_RING, launchFit, siteMarksVersion, type LaunchFit, type LaunchWind } from './launch-fit';
import { metresPerPixel } from '../map/mercator';
import { spotKey, type SavedPlace } from './saved-places';
import type { SearchWind } from './site-search';
import { SiteHazards, type GustReader, type LaunchHazard, type SiteSampleApi } from './site-hazards';
import { liftViewOf } from '../lift-map/lift-map-overlay';

const SOURCE = 'av-sites', DOT = SITE_DOT_LAYER_ID, DISC = 'av-sites-disc', ICON = 'av-sites-icon', ICON_ON = 'av-sites-icon-on';
const HAZARD = 'av-sites-hazard', HAZARD_DOT = 'av-sites-hazard-dot', UNKNOWN = 'av-sites-unknown', WEATHER_HALO = 'av-sites-weather-halo', WEATHER_DOT = 'av-sites-weather-dot';
const WEATHER = ['coalesce', ['feature-state', 'hazard'], 'clear'] as ExpressionSpecification;
const clear = (opacity: ExpressionSpecification) => ['case', ['==', WEATHER, 'clear'], opacity, 0] as ExpressionSpecification;
const STAR = 'av-sites-star', STAR_ON = 'av-sites-star-on', BADGE = 'av-sites-badge', LABEL = 'av-sites-label';
const WING = 'av-site-wing', WING_ON = 'av-site-wing-on', STAR_IMG = 'av-site-star', STAR_IMG_ON = 'av-site-star-on';
/** Opacity of a launch the wind does not suit. */
const OFF_OPACITY = 0.4;
const FIT = ['coalesce', ['feature-state', 'fit'], FIT_PLAIN] as ExpressionSpecification;
const byFit = (on: unknown, cross: unknown, off: unknown, plain: unknown) => ['match', FIT, FIT_ON, on, FIT_CROSS, cross, FIT_OFF, off, plain] as ExpressionSpecification;
const byZoom = (...stops: unknown[]) => ['interpolate', ['linear'], ['zoom'], ...stops] as ExpressionSpecification;
const ICON_OVERLAP = { 'icon-allow-overlap': true, 'icon-ignore-placement': true } as const;
/** Dots draw, and show the wind's fit, from z6; clicks snap to launches from z8; wing icons replace the dots at z10. Tiles load from z5 so they are ready on the way in. */
const DOT_MIN_ZOOM = 6, SITES_MIN_ZOOM = 8, ICON_MIN_ZOOM = 10, LOAD_MIN_ZOOM = 5;
/** Dots and low-zoom saved launch stars fade out over this much zoom past z10, covering the icons' fade-in. */
const DOT_FADE = 0.3;
const LAYERS = [DOT, DISC, ICON, ICON_ON, STAR, STAR_ON, WEATHER_HALO, WEATHER_DOT, HAZARD, UNKNOWN, BADGE, LABEL];
const POINTER_LAYERS = [DOT, ICON, STAR];
const SAVED = ['==', ['get', 's'], true] as ExpressionSpecification, OWN_OFF = ['!=', ['get', 'o'], true] as ExpressionSpecification;
/** Layers that draw saved places only. */
const SAVED_LAYERS = [STAR, STAR_ON, BADGE];
/** Filters of the other layers; with launches off they draw saved places only too. */
const FILTERS: Partial<Record<string, ExpressionSpecification>> = {
  // Below z10 discs draw only the ring around a saved launch's star.
  [DOT]: ['!=', ['get', 's'], true], [DISC]: ['any', SAVED, ['>=', ['zoom'], ICON_MIN_ZOOM]], [ICON]: OWN_OFF, [ICON_ON]: OWN_OFF, [LABEL]: ['has', 'n']
};
const SWITCHED = LAYERS.filter(id => !SAVED_LAYERS.includes(id));
function filterOf(id: string, launches: boolean): ExpressionSpecification | null {
  if (SAVED_LAYERS.includes(id)) return SAVED;
  const own = FILTERS[id] ?? null;
  return launches ? own : own ? ['all', own, SAVED] : SAVED;
}
const SNAP_MAX_M = 2_000;
const shortenLabel = shortenSiteLabel;
const ATTRIBUTION = 'Sites: <a href="https://www.paragliding.earth/" target="_blank">ParaglidingEarth</a> (CC BY-SA 3.0), '
  + '<a href="https://www.openstreetmap.org/copyright" target="_blank">© OpenStreetMap contributors</a>';

/** Snap radius in metres: `px` CSS pixels at `lat` and `zoom` on MapLibre's 512 px world, at most 2 km, or 0 below z8. */
export function snapRadius(lat: number, zoom: number, px: number): number {
  if (zoom < SITES_MIN_ZOOM) return 0;
  return Math.min(px * metresPerPixel(lat, zoom), SNAP_MAX_M);
}

const dotColour = (marker: string) => byFit(LAUNCH_GREEN, marker, marker, marker);
/** Stroke of dots and discs: a green ring, a little wider, on cross launches at every zoom. */
const ringColour = (halo: string) => byFit(halo, LAUNCH_GREEN, halo, halo);
const discColour = (halo: string) => byFit(LAUNCH_GREEN, halo, halo, halo);

function colours(theme: MapTheme) {
  const { siteMarker, placeText, textHalo } = themeOption(theme).basemap;
  return { marker: siteMarker, text: placeText, halo: textHalo };
}

type ScalarBounds = { readonly west: number; readonly east: number; readonly south: number; readonly north: number };

function scalarBounds(bounds: { getWest(): number; getEast(): number; getSouth(): number; getNorth(): number }): ScalarBounds {
  return { west: bounds.getWest(), east: bounds.getEast(), south: bounds.getSouth(), north: bounds.getNorth() };
}

/** Matches MapLibre `LngLatBounds.contains` without allocating `[lon, lat]` tuples or `LngLat` objects. */
export function inBounds(bounds: ScalarBounds, lon: number, lat: number): boolean {
  return bounds.south <= lat && lat <= bounds.north
    && (bounds.west > bounds.east
      ? bounds.west >= lon && lon >= bounds.east
      : bounds.west <= lon && lon <= bounds.east);
}

/**
 * Flying-site launches and saved places as map POIs (see README). At start and after each move at z5 or closer it loads the
 * site tiles around the view and adds their launches to the map; `snap` finds the saved place or launch a click lands on.
 */
export class SitesChannel implements MapChannel {
  private theme: MapTheme;
  private peeking: boolean;
  /** Catalog launches draw and snap; saved places draw either way. */
  private launches: boolean;
  private destroyed = false;
  private windVisible: boolean;
  private readonly hazards: SiteHazards | null;
  private readonly stopWithdrawals?: () => void;
  private readonly hazardStates = new Map<number, LaunchHazard>();
  private hazardFrame: { build: PinnedBuild; frame: string } | null = null;
  /** Feature id per site, by 5-decimal coordinates, so ids and fits survive a style reload. */
  private readonly ids = new Map<string, number>();
  private readonly placed: (Site | null)[] = [];
  /** Feature ids that came from a loaded catalog tile (kept when unstarred). */
  private readonly fromTile = new Set<number>();
  private savedKeys = new Map<string, SavedPlace>();
  /** Fits drawn for `fitFor`'s hour, by feature id. */
  private fits = new Map<number, LaunchFit>();
  private fitFor: LaunchWind | null = null;
  /** Launches in `fits` classified without the wind aloft or the launch gust. */
  private readonly partial = new Set<number>();
  private readonly deliveredTiles = new Set<number>();
  private readonly inFlightTiles = new Set<number>();
  /** Failed tiles a live answer already retried. */
  private readonly answered = new Set<number>();

  /**
   * `snapPx` is the click radius in CSS pixels: wider for touch. `onSites` runs after each tile's launches arrive. `wind` is
   * the map's wind for the hour on screen, or null; launches show how they suit it while the wind layer is on. `weather.gust`
   * loads the map's launch gust reader.
   */
  constructor(private readonly map: MapLibreMap, view: ChannelView, private readonly catalog: SiteCatalog, private readonly snapPx = 24, private readonly onSites: () => void = () => {},
    private readonly wind: () => LaunchWind | null = () => null,
    private readonly weather?: { api: SiteSampleApi; current(): { build: PinnedBuild; frame: string } | null; gust?: () => Promise<GustReader>; selected?: () => GeoPoint | null }) {
    this.hazards = weather ? new SiteHazards(weather.api, () => {
      this.refit();
      // A sampled gust can arrive without changing the mark on a saved pin.
      if (this.savedKeys.size) siteMarksVersion.value++;
    }, Date.now, weather.gust) : null;
    this.stopWithdrawals = weather?.api.onWithdrawal?.(this.refit);
    this.theme = view.theme;
    this.peeking = view.peeking;
    this.launches = view.sitesVisible !== false;
    this.windVisible = view.windVisible;
    map.on('moveend', this.load); map.on('moveend', this.refit);
    map.on('style.load', this.install);
    this.load();
  }

  /** The saved place or loaded launch a click at `point` and `zoom` lands on, or null. Saved places snap at every zoom within `snapPx` and 2 km. */
  snap(point: GeoPoint, zoom: number): Site | null {
    if (this.peeking) return null;
    const radius = this.launches ? snapRadius(point.lat, zoom, this.snapPx) : 0;
    if (radius > 0) {
      const hit = this.catalog.nearest(point, radius);
      if (hit) return hit;
    }
    return this.catalog.nearestSaved(point, Math.min(this.snapPx * metresPerPixel(point.lat, zoom), SNAP_MAX_M));
  }

  /** The loaded launch (while launches draw) or saved place nearest `point` within `radiusM` metres, or null: where a fresh route starts. */
  launch(point: GeoPoint, radiusM: number): Site | null {
    return this.launches ? this.catalog.nearest(point, radiusM) : this.catalog.nearestSaved(point, radiusM);
  }

  /** Syncs saved places onto the map: adds stars, updates names/badges/wind, and removes unstarred points. */
  setSaved(places: readonly SavedPlace[]): void {
    if (this.destroyed) return;
    const prev = this.savedKeys;
    const next = new Map(places.map(place => [spotKey(place), place]));
    this.savedKeys = next;
    const source = this.map.getSource<GeoJSONSource>(SOURCE);
    if (!source) {
      if (next.size) this.install();
      this.refit();
      return;
    }
    const add = [], update = [], remove: number[] = [];
    for (const key of prev.keys()) {
      if (next.has(key)) continue;
      const id = this.ids.get(key);
      if (id === undefined) continue;
      if (this.fromTile.has(id)) {
        const site = this.placed[id];
        if (site) update.push(this.diff(site, id));
      } else {
        this.ids.delete(key);
        this.placed[id] = null;
        this.fits.delete(id);
        this.partial.delete(id); this.hazardStates.delete(id);
        remove.push(id);
      }
    }
    for (const [key, place] of next) {
      const site: Site = this.catalog.at(place) ?? {
        name: place.name, lat: place.lat, lon: place.lon,
        ...(place.wind && !paraglidingExcludedName(place.name) ? { wind: place.wind, windEstimated: true as const } : {}),
        ...(place.own ? { own: true as const } : {})
      };
      const id = this.ids.get(key);
      if (id === undefined) {
        add.push(this.feature(site, this.idOf(site)));
      } else {
        const before = this.placed[id], prevPlace = prev.get(key), namedLaunch = Boolean(this.catalog.launchAt(place));
        const windChanged = (!this.fromTile.has(id) || !namedLaunch) && (before?.wind ?? 0) !== (site.wind ?? 0);
        if (!this.fromTile.has(id)) this.placed[id] = site;
        else if (!namedLaunch && this.placed[id]) this.placed[id] = {
          ...this.placed[id]!, name: site.name, ...(site.own ? { own: true as const } : {}),
          ...(site.wind !== undefined ? { wind: site.wind, ...(site.windEstimated ? { windEstimated: true as const } : {}) } : {})
        };
        if (!prevPlace || prevPlace.name !== place.name || windChanged) {
          if (windChanged) { this.fits.delete(id); this.partial.delete(id); }
          update.push(this.diff(this.placed[id]!, id));
        }
      }
    }
    if (add.length || update.length || remove.length) {
      source.updateData({ ...(add.length ? { add } : {}), ...(update.length ? { update } : {}), ...(remove.length ? { remove } : {}) });
    }
    this.refit();
  }

  update(view: ChannelView): void {
    this.windVisible = view.windVisible;
    const nextTheme: MapTheme = view.theme, launches = view.sitesVisible !== false;
    if (launches !== this.launches) {
      this.launches = launches;
      if (this.map.getLayer(DOT)) for (const id of SWITCHED) this.map.setFilter(id, filterOf(id, launches));
    }
    if (nextTheme === this.theme && view.peeking === this.peeking) { this.refit(); return; }
    const repaint = nextTheme !== this.theme;
    this.theme = nextTheme; this.peeking = view.peeking;
    this.refit();
    if (!this.map.getLayer(DOT)) return;
    if (repaint) {
      const { marker, text, halo } = colours(this.theme);
      for (const [layer, prop, value] of [
        [DOT, 'circle-color', dotColour(marker)], [DOT, 'circle-stroke-color', ringColour(halo)],
        [DISC, 'circle-color', discColour(halo)], [DISC, 'circle-stroke-color', ringColour(halo)],
        [WEATHER_HALO, 'circle-stroke-color', halo],
        [LABEL, 'text-color', text], [LABEL, 'text-halo-color', halo]
      ] as const) this.map.setPaintProperty(layer, prop, value);
      this.map.updateImage(WING, wingIcon(marker, halo));
      this.map.updateImage(STAR_IMG, starIcon(marker, halo));
    }
    for (const id of LAYERS) this.map.setLayoutProperty(id, 'visibility', this.peeking ? 'none' : 'visible');
  }

  /** Sites are static: they stay on the map through suspension. */
  clear(): void { this.refit(); }

  destroy(): void {
    this.destroyed = true;
    this.stopWithdrawals?.();
    this.hazards?.cancel();
    this.map.off('moveend', this.load); this.map.off('moveend', this.refit);
    this.map.off('style.load', this.install);
    this.map.off('mouseenter', POINTER_LAYERS, this.pointer); this.map.off('mouseleave', POINTER_LAYERS, this.plain);
    try {
      removeStyle(this.map, [...LAYERS].reverse(), [SOURCE]);
      for (const image of [WING, WING_ON, STAR_IMG, STAR_IMG_ON, HAZARD, HAZARD_DOT, UNKNOWN]) if (this.map.hasImage(image)) this.map.removeImage(image);
    } catch { /* map already removed */ }
  }

  private readonly pointer = (): void => { this.map.getCanvas().style.cursor = 'pointer'; };
  private readonly plain = (): void => { this.map.getCanvas().style.cursor = ''; };

  private filter(id: string): { filter?: ExpressionSpecification } {
    const filter = filterOf(id, this.launches);
    return filter ? { filter } : {};
  }

  private idOf(site: Site): number {
    const key = spotKey(site);
    let id = this.ids.get(key);
    if (id === undefined) { id = this.placed.push(site) - 1; this.ids.set(key, id); }
    return id;
  }

  private props(site: Site): Record<string, string | boolean> {
    const saved = this.savedKeys.has(spotKey(site)), label = shortenLabel(site.name);
    return {
      ...(label ? { n: label } : {}),
      ...(saved ? { s: true } : {}),
      ...(site.own ? { o: true } : {})
    };
  }

  private diff(site: Site, id: number) {
    return {
      id,
      removeAllProperties: true,
      addOrUpdateProperties: Object.entries(this.props(site)).map(([key, value]) => ({ key, value }))
    };
  }

  /** Features for `sites`, one per site position. */
  private features(sites: Iterable<Site>) {
    const out = [], seen = new Set<number>();
    for (const site of sites) {
      const id = this.idOf(site);
      if (seen.has(id)) continue;
      seen.add(id);
      // applyTileSites already marked every launch of an arrived tile; look up only the rest (saved places).
      if (!this.fromTile.has(id) && this.catalog.hasLoadedTile(tileKey(site.lat, site.lon)) && this.catalog.launchAt(site)) this.fromTile.add(id);
      out.push(this.feature(site, id));
    }
    return out;
  }

  private feature(site: Site, id: number) {
    return {
      type: 'Feature' as const, id,
      properties: this.props(site),
      geometry: { type: 'Point' as const, coordinates: [site.lon, site.lat] }
    };
  }

  /** Loads the tile holding `point`, wherever the view is. */
  want(point: GeoPoint): void {
    this.request(tilesFor({ west: point.lon, south: point.lat, east: point.lon, north: point.lat }, point));
  }

  /** Asks again for the launch tiles and checks that failed; `once` asks once per failure, for a live API answer. */
  retry(once = false): void {
    if (this.destroyed) return;
    const tiles = this.catalog.failedTiles().filter(key => !(once && this.answered.has(key)));
    for (const key of tiles) if (once) this.answered.add(key); else this.answered.delete(key);
    if (tiles.length) this.request(tiles, true);
    if (this.hazards?.retry(once)) this.refit();
  }

  private readonly load = (): void => {
    if (this.map.getZoom() < LOAD_MIN_ZOOM) return;
    const bounds = this.map.getBounds(), center = this.map.getCenter();
    this.request(tilesFor({ west: bounds.getWest(), south: bounds.getSouth(), east: bounds.getEast(), north: bounds.getNorth() }, { lat: center.lat, lon: center.lng }));
  };

  private request(keys: readonly number[], force = false): void {
    for (const key of keys) {
      if (this.deliveredTiles.has(key) || this.inFlightTiles.has(key)) continue;
      this.inFlightTiles.add(key);
      void this.catalog.loadTile(key, force).then(sites => {
        this.inFlightTiles.delete(key);
        if (this.destroyed || !this.catalog.hasLoadedTile(key) || this.deliveredTiles.has(key)) return;
        this.deliveredTiles.add(key);
        this.answered.delete(key);
        this.applyTileSites(sites);
      });
    }
  }

  private applyTileSites(sites: readonly Site[]): void {
    const source = this.map.getSource<GeoJSONSource>(SOURCE);
    if (source) {
      const add = [], update = [], seen = new Set<number>();
      for (const site of sites) {
        const key = spotKey(site), existing = this.ids.get(key);
        if (existing !== undefined) {
          if (seen.has(existing)) continue;
          seen.add(existing);
          const wasTile = this.fromTile.has(existing);
          this.fromTile.add(existing);
          if (!wasTile) {
            // Upgrade a saved placeholder with the tile's launch data. A row with no name keeps the saved title.
            const prior = this.placed[existing];
            const keptWind = !site.wind && prior?.wind !== undefined ? { wind: prior.wind, ...(prior.windEstimated ? { windEstimated: true as const } : {}) } : {};
            const next = site.name || !prior?.name ? site : { ...site, name: prior.name, ...(prior.own ? { own: true as const } : {}), ...keptWind };
            this.placed[existing] = next;
            this.fits.delete(existing);
            this.partial.delete(existing);
            update.push(this.diff(next, existing));
          }
        } else {
          const id = this.idOf(site);
          seen.add(id);
          this.fromTile.add(id);
          add.push(this.feature(site, id));
        }
      }
      if (add.length || update.length) source.updateData({ ...(add.length ? { add } : {}), ...(update.length ? { update } : {}) });
    } else {
      for (const site of sites) {
        const id = this.idOf(site);
        this.fromTile.add(id);
        this.placed[id] = site;
      }
      this.install();
    }
    this.refit();
    this.onSites();
  }

  private writeStates(): void {
    if (!this.map.getSource(SOURCE)) return;
    for (const [id, fit] of this.fits) this.map.setFeatureState({ source: SOURCE, id }, { fit });
    for (const [id, hazard] of this.hazardStates) this.map.setFeatureState({ source: SOURCE, id }, { hazard });
  }

  private readonly install = (): void => {
    if (this.map.getLayer(DOT)) { this.writeStates(); return; }
    const features = this.features(this.catalog.sites());
    if (!features.length) return;
    const before = sitesBeforeId(this.map), { marker, text, halo } = colours(this.theme), visibility = this.peeking ? 'none' : 'visible';
    // Before the style has loaded this throws; `style.load` installs then.
    try { this.map.addSource(SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features }, maxzoom: 12, buffer: 32, attribution: ATTRIBUTION }); } catch { return; }
    for (const [id, img] of [[WING, wingIcon(marker, halo)], [WING_ON, wingIcon(LAUNCH_INK, LAUNCH_GREEN)], [STAR_IMG, starIcon(marker, halo)], [STAR_IMG_ON, starIcon(LAUNCH_INK, LAUNCH_GREEN)]] as const) this.map.addImage(id, img, { pixelRatio: 4 });
    const shown = clear(byFit(1, 1, OFF_OPACITY, 1));
    this.map.addLayer({
      id: DOT, type: 'circle', source: SOURCE, minzoom: DOT_MIN_ZOOM, maxzoom: ICON_MIN_ZOOM + 1, ...this.filter(DOT), layout: { visibility },
      paint: {
        'circle-color': dotColour(marker), 'circle-stroke-color': ringColour(halo),
        'circle-radius': byZoom(DOT_MIN_ZOOM, 2, SITES_MIN_ZOOM, 3, ICON_MIN_ZOOM, 3.75),
        'circle-stroke-width': byZoom(DOT_MIN_ZOOM, byFit(1, 1.75, 1, 1), SITES_MIN_ZOOM, byFit(1.25, 2.25, 1.25, 1.25)),
        'circle-opacity': byZoom(ICON_MIN_ZOOM, shown, ICON_MIN_ZOOM + DOT_FADE, 0),
        'circle-stroke-opacity': byZoom(ICON_MIN_ZOOM, shown, ICON_MIN_ZOOM + DOT_FADE, 0)
      }
    }, before);
    // On: a green disc behind a white wing or star. Cross: a green ring around the plain icon, and below z10 around a saved
    // launch's star, which has no dot.
    const savedRing = clear(['case', SAVED, byFit(0, 1, 0, 0), 0] as ExpressionSpecification);
    this.map.addLayer({
      id: DISC, type: 'circle', source: SOURCE, minzoom: DOT_MIN_ZOOM, ...this.filter(DISC), layout: { visibility },
      paint: {
        'circle-radius': byZoom(DOT_MIN_ZOOM, 6, 9.99, 8.5, ICON_MIN_ZOOM, 10.5, 13, 15.5),
        'circle-color': discColour(halo), 'circle-opacity': ['step', ['zoom'], 0, ICON_MIN_ZOOM, byFit(1, 1, 0, 0)],
        'circle-stroke-color': ringColour(halo),
        'circle-stroke-width': ['step', ['zoom'], 1.75, ICON_MIN_ZOOM, byFit(1.5, 2.5, 0, 0)],
        'circle-stroke-opacity': ['step', ['zoom'], savedRing, ICON_MIN_ZOOM, byFit(1, 1, 0, 0)]
      }
    }, before);
    const iconSize = byZoom(ICON_MIN_ZOOM, 1.15, 13, 1.6);
    this.map.addLayer({
      id: ICON, type: 'symbol', source: SOURCE, minzoom: ICON_MIN_ZOOM, ...this.filter(ICON),
      layout: { visibility, 'icon-image': WING, 'icon-size': iconSize, ...ICON_OVERLAP },
      paint: { 'icon-opacity': clear(byFit(0, 1, OFF_OPACITY, 1)) }
    }, before);
    this.map.addLayer({
      id: ICON_ON, type: 'symbol', source: SOURCE, minzoom: ICON_MIN_ZOOM, ...this.filter(ICON_ON),
      layout: { visibility, 'icon-image': WING_ON, 'icon-size': iconSize, ...ICON_OVERLAP },
      paint: { 'icon-opacity': byFit(1, 0, 0, 0) }
    }, before);
    const starSize = byZoom(0, 0.65, DOT_MIN_ZOOM, 0.75, ICON_MIN_ZOOM, 1.1, 13, 1.5);
    const starShown = clear(byFit(0, 1, OFF_OPACITY, 1)), starOn = byFit(1, 0, 0, 0);
    // Own points keep the star; a saved launch's star fades out as its wing fades in, then the corner badge takes over.
    const starKeep = (opacity: ExpressionSpecification) => byZoom(ICON_MIN_ZOOM, opacity, ICON_MIN_ZOOM + DOT_FADE,
      ['case', ['==', ['get', 'o'], true], opacity, 0]);
    this.map.addLayer({
      id: STAR, type: 'symbol', source: SOURCE, ...this.filter(STAR),
      layout: { visibility, 'icon-image': STAR_IMG, 'icon-size': starSize, ...ICON_OVERLAP },
      paint: { 'icon-opacity': starKeep(starShown) }
    }, before);
    this.map.addLayer({
      id: STAR_ON, type: 'symbol', source: SOURCE, ...this.filter(STAR_ON),
      layout: { visibility, 'icon-image': STAR_IMG_ON, 'icon-size': starSize, ...ICON_OVERLAP },
      paint: { 'icon-opacity': starKeep(starOn) }
    }, before);
    this.map.addLayer({
      id: WEATHER_HALO, type: 'circle', source: SOURCE, minzoom: DOT_MIN_ZOOM, maxzoom: ICON_MIN_ZOOM, ...this.filter(WEATHER_HALO), layout: { visibility },
      paint: {
        'circle-radius': byZoom(DOT_MIN_ZOOM, 3, ICON_MIN_ZOOM, 5),
        'circle-opacity': 0,
        'circle-stroke-width': 3.2, 'circle-stroke-color': halo,
        'circle-stroke-opacity': ['case', ['==', WEATHER, 'unknown'], 0.85, 0]
      }
    }, before);
    this.map.addLayer({
      id: WEATHER_DOT, type: 'circle', source: SOURCE, minzoom: DOT_MIN_ZOOM, maxzoom: ICON_MIN_ZOOM, ...this.filter(WEATHER_DOT), layout: { visibility },
      paint: {
        'circle-radius': byZoom(DOT_MIN_ZOOM, 3, ICON_MIN_ZOOM, 5),
        'circle-opacity': 0,
        'circle-stroke-width': 1.5, 'circle-stroke-color': UNKNOWN_RING,
        'circle-stroke-opacity': ['case', ['==', WEATHER, 'unknown'], 1, 0]
      }
    }, before);
    this.map.addImage(HAZARD_DOT, hazardDotIcon(), { pixelRatio: 4 });
    const weatherSize = byZoom(DOT_MIN_ZOOM, 0.7, 9.99, 1.05, ICON_MIN_ZOOM, 1.5, 13, 2);
    for (const [id, state] of [[HAZARD, 'hazard'], [UNKNOWN, 'unknown']] as const) {
      const hazard = state === 'hazard';
      this.map.addImage(id, weatherIcon(hazard), { pixelRatio: 4 });
      this.map.addLayer({
        id, type: 'symbol', source: SOURCE, minzoom: hazard ? DOT_MIN_ZOOM : ICON_MIN_ZOOM, ...this.filter(id),
        layout: {
          visibility,
          'icon-image': hazard ? ['step', ['zoom'], HAZARD_DOT, ICON_MIN_ZOOM, id] : id,
          'icon-size': weatherSize,
          ...ICON_OVERLAP
        },
        paint: { 'icon-opacity': ['case', ['==', WEATHER, state], 1, 0] }
      }, before);
    }
    this.map.addLayer({
      id: BADGE, type: 'symbol', source: SOURCE, minzoom: DOT_MIN_ZOOM, ...this.filter(BADGE),
      layout: {
        visibility, 'icon-image': STAR_IMG, 'icon-size': byZoom(ICON_MIN_ZOOM, 0.58, 13, 0.8),
        'icon-offset': [11, -11], ...ICON_OVERLAP
      },
      paint: { 'icon-opacity': byZoom(ICON_MIN_ZOOM, ['case', ['==', WEATHER, 'clear'], 0, 1],
        ICON_MIN_ZOOM + DOT_FADE, ['case', ['all', ['==', WEATHER, 'clear'], ['==', ['get', 'o'], true]], 0, byFit(1, 1, OFF_OPACITY, 1)]) }
    }, before);
    this.map.addLayer({
      id: LABEL, type: 'symbol', source: SOURCE, minzoom: 11, ...this.filter(LABEL),
      layout: {
        visibility, 'text-field': ['get', 'n'], 'text-font': ['Noto Sans Regular'],
        'text-size': byZoom(11, 10, 14, 11), 'text-anchor': 'top', 'text-offset': [0, 1.3]
      },
      paint: { 'text-color': text, 'text-halo-color': halo, 'text-halo-width': 1.5, 'text-opacity': byFit(1, 1, 0.5, 1) }
    }, before);
    this.map.on('mouseenter', POINTER_LAYERS, this.pointer); this.map.on('mouseleave', POINTER_LAYERS, this.plain);
    this.writeStates();
  };

  /**
   * Classifies the launches and saved points in view against the map's wind for the hour on screen, writing each change as feature-state.
   * A new hour replaces every mark at once; a site without a verdict for it is plain, as is one without a `/samples` gust
   * while the hour's map gust is pending. With the wind layer off, while peeking or below z6, every site is plain.
   */
  readonly refit = (): void => {
    const shown = this.weather?.current(), available = this.windVisible && !this.peeking && this.map.getZoom() >= DOT_MIN_ZOOM ? this.wind() : null;
    const wind = !this.weather || shown && available?.frame === shown.frame && available.buildId === shown.build.manifest.buildId ? available : null;
    const fresh = !wind || wind.key !== this.fitFor?.key || wind.frame !== this.fitFor.frame || wind.overview !== this.fitFor.overview, fits = fresh ? new Map<number, LaunchFit>() : this.fits;
    const bounds = scalarBounds(this.map.getBounds());
    this.refitHazards(!!wind, bounds);
    if (fresh) this.partial.clear();
    let changed = false;
    const pending = this.hazards?.pending;
    for (let id = 0; wind && id < this.placed.length; id++) {
      const site = this.placed[id];
      if (!site || fits.has(id) && !this.partial.has(id) || !site.wind || !inBounds(bounds, site.lon, site.lat) || pending && !this.hazards!.sampled(site)) continue;
      const ground = wind.sample(site.lat, site.lon, 'surface'), aloft = wind.sample(site.lat, site.lon, ALOFT_M), gust = this.hazards?.gust(site);
      const rawFit = this.hazards && this.hazardStates.get(id) !== 'clear' ? FIT_PLAIN : ground && launchFit(site, ground, aloft, gust);
      const fit = rawFit === FIT_ON && this.hazards?.caution(site) ? FIT_CROSS : rawFit;
      // Within an hour only a changed fit is written; a fresh hour writes them all below.
      if (fit !== null && fits.get(id) !== fit) { fits.set(id, fit); if (!fresh) { this.write(id, fit); changed = true; } }
      if (ground && (!aloft || gust === null) || this.hazards?.supported && !this.hazards.evaluated(site)) this.partial.add(id); else this.partial.delete(id);
    }
    if (changed) siteMarksVersion.value++;
    if (fresh) {
      for (const [id, fit] of this.fits) if (fit && !fits.has(id)) this.write(id, FIT_PLAIN);
      const marked = this.fitFor || fits.size || wind && this.savedKeys.size;
      this.fits = fits; this.fitFor = wind;
      if (marked) siteMarksVersion.value++;
      for (const [id, fit] of fits) this.write(id, fit);
    }
    if (wind && !pending && !this.hazards?.samplesPending) {
      this.hazards?.reader?.report(this.hazards, wind, site => inBounds(bounds, site.lon, site.lat), this.placed, (id, site) => this.fitState(id, site));
    }
  };

  private fitState(id: number, site: GeoPoint): 'final' | 'pending' | 'unsupported' {
    if (!this.hazards) return this.fits.has(id) && !this.partial.has(id) ? 'final' : 'pending';
    if (!this.hazards.supported) return 'unsupported';
    if (!this.hazards.evaluated(site)) return 'pending';
    const hazard = this.hazardStates.get(id);
    if (hazard === 'unknown') return 'unsupported';
    if (hazard === 'hazard') return 'final';
    return this.fits.has(id) && !this.partial.has(id) ? 'final' : 'pending';
  }

  /**
   * The marks the map shows: when their hour is valid (NaN without marks) and, per site, its green mark
   * (`FIT_ON`, `FIT_CROSS`), faded off (`FIT_OFF`) or plain. Launch search shows the same, so the list never disagrees with the map.
   */
  marksFor() {
    const { fits, ids, fitFor, hazardFrame, hazards } = this;
    const frame = hazardFrame?.build.manifest.frames.find(item => item.id === hazardFrame.frame);
    return {
      validMs: hazardFrame ? Date.parse(frame?.validTime ?? '') : fitFor?.validMs ?? NaN,
      gustWindowH: hazardFrame && frame ? gustWindowHours(hazardFrame.build, frame) : null,
      wind: (site: GeoPoint): SearchWind | null => {
        if (fitFor !== this.fitFor || hazardFrame?.frame !== this.hazardFrame?.frame || hazardFrame?.build !== this.hazardFrame?.build) return null;
        // Overview vectors are area averages and the map gust is an upper bound for fit.
        const ground = fitFor && !fitFor.overview ? fitFor.sample(site.lat, site.lon, 'surface') : null;
        const gust = hazards?.sampled(site) ? hazards.gust(site) : null;
        const gustMps = gust != null && gust >= 0 ? Math.max(ground?.mps ?? 0, gust / KPH_PER_MPS) : null;
        return ground || gustMps !== null ? { mps: ground?.mps ?? null, fromDeg: ground?.fromDeg ?? null, gustMps } : null;
      },
      hazard: (site: GeoPoint): LaunchHazard | null => hazardFrame ? this.hazardStates.get(ids.get(spotKey(site)) ?? -1) ?? 'unknown' : null,
      mark(site: GeoPoint) {
        return fits.get(ids.get(spotKey(site)) ?? -1) ?? FIT_PLAIN;
      }
    };
  }

  /** `wind`: whether the map holds the wind of the hour on screen. */
  private refitHazards(wind: boolean, bounds: ScalarBounds): void {
    if (!this.hazards) return;
    const current = !this.peeking && this.map.getZoom() >= DOT_MIN_ZOOM ? this.weather?.current() ?? null : null;
    const center = this.map.getCenter();
    const visible = this.placed.filter((site): site is Site => !!site && inBounds(bounds, site.lon, site.lat));
    visible.sort((a, b) => (a.lat - center.lat) ** 2 + (a.lon - center.lng) ** 2 - (b.lat - center.lat) ** 2 - (b.lon - center.lng) ** 2);
    const view = this.windVisible && current && liftViewOf(this.map);
    this.hazards.update(current?.build ?? null, current?.frame ?? null, visible,
      view ? { view, wind, sites: this.placed.filter((site): site is Site => !!site?.wind), visible: visible.filter(site => site.wind) } : null,
      { selected: this.weather?.selected?.() ?? null, saved: this.savedKeys });
    let changed = current?.build !== this.hazardFrame?.build || current?.frame !== this.hazardFrame?.frame;
    this.hazardFrame = current;
    for (let id = 0; id < this.placed.length; id++) {
      const site = this.placed[id], mark = current && site ? this.hazards.mark(site) : 'clear';
      const hazard = mark === 'unknown' && this.hazards.pending && site && !this.hazards.sampled(site) ? 'clear' : mark;
      if (this.hazardStates.get(id) === hazard) continue;
      this.hazardStates.set(id, hazard); changed = true;
      if (this.fits.delete(id)) this.write(id, FIT_PLAIN);
      if (this.map.getSource(SOURCE)) this.map.setFeatureState({ source: SOURCE, id }, { hazard });
    }
    if (changed) siteMarksVersion.value++;
  }

  private write(id: number, fit: LaunchFit): void {
    if (this.map.getSource(SOURCE) && this.map.getFeatureState({ source: SOURCE, id }).fit !== fit) this.map.setFeatureState({ source: SOURCE, id }, { fit });
  }
}
