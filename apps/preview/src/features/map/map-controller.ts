import * as maplibregl from 'maplibre-gl';
import workerUrl from 'maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url';
import './maplibre.css';
import { baseUnitSystem, formatNumber, type DisplayUnits } from '@av/client';
import { constrainedNetwork } from '../../platform/connection';
import { compositeBasemapStyle, DEM_BASE_ZOOM, SATELLITE_CREDIT, TERRAIN_SOURCE_ID } from './basemap';
import { DEFAULT_THEME, type MapTheme } from '../../themes/registry';
import { lonNear, metresPerPixel } from './mercator';
import { spotCameraTarget } from './spot-camera';
import { MAP_MAX_ZOOM } from '../navigation/query-model';
import { RASTER_PAN_TILES } from '../../app/memory-budget';
import { register } from '../../app/dismiss-stack';

maplibregl.setWorkerUrl(workerUrl);

interface MapOptions {
  readonly container: HTMLElement;
  readonly offlineFixture: boolean;
  readonly camera: { center: [number, number]; zoom: number } | null;
  readonly theme?: MapTheme;
  /** Hide DEM terrain until `showTerrain`, so the first forecast's requests go first. */
  readonly terrainHidden?: boolean;
}

/** How long the map credits stay open after the map is made, unless the map is touched first. */
const CREDITS_OPEN_MS = 5_000;
const closers = new WeakMap<maplibregl.Map, () => void>();
const controls = new WeakMap<maplibregl.Map, maplibregl.AttributionControl>();
const MAPLIBRE_CREDIT = '<a href="https://maplibre.org/" target="_blank">MapLibre</a>';
const CC_BY = '<a href="https://creativecommons.org/licenses/by/4.0/" target="_blank">CC BY 4.0</a>, modified';
const NOAA = 'NOAA', DWD = `DWD (${CC_BY})`, METEOSWISS = `Source: MeteoSwiss (${CC_BY})`;
/** The forecast data credit each model's licence asks for. */
const MODEL_CREDITS: Readonly<Record<string, string>> = {
  gfs: NOAA, rrfs: NOAA, 'icon-eu': DWD, icon: DWD, 'icon-ch1': METEOSWISS, 'icon-ch2': METEOSWISS,
  hrdps: 'ECCC (<a href="https://eccc-msc.github.io/open-data/en/licence/" target="_blank">Data Servers End-use Licence</a>)',
  'av-wrf': `WRF · ${DWD}`, 'wrf-va-1km': `WRF · ${NOAA}`, 'wrf-nz-alps-1p5km': `WRF · ${DWD}`
};

/** Credits `model`'s forecast data (and active satellite imagery sources while visible) in the map credits. */
export function setModelCredit(map: maplibregl.Map, model: string | null, satellite: boolean | string | readonly string[] = false): void {
  const credits = controls.get(map);
  if (!credits) return;
  const modelCredit = model ? MODEL_CREDITS[model] : undefined;
  const satCredits = satellite === true ? [SATELLITE_CREDIT] : typeof satellite === 'string' ? [satellite] : satellite ? satellite : [];
  const parts = [...satCredits, modelCredit, MAPLIBRE_CREDIT].filter((part): part is string => Boolean(part));
  credits.options.customAttribution = parts.length === 1 ? parts[0]! : parts;
  credits._updateAttributions();
}

/** Closes `map`'s credits now: a point card or the route planner takes the corner they cover. */
export const closeCredits = (map: maplibregl.Map): void => closers.get(map)?.();

/**
 * Owns the single MapLibre instance for one preview app lifetime. The credits are MapLibre's compact ⓘ control: open
 * at first, closed 5 s after the map is made, at the first touch, wheel or click on the map, or by `closeCredits`,
 * whichever comes first. Reopened with ⓘ, they close at the next press outside them.
 */
export function createMap(options: MapOptions): maplibregl.Map {
  const map = createMapInstance(options);
  if (!options.offlineFixture) refineTerrain(map);
  const credits = new maplibregl.AttributionControl({ compact: true, customAttribution: MAPLIBRE_CREDIT });
  map.addControl(credits, 'bottom-right');
  controls.set(map, credits);
  const inputs = ['mousedown', 'touchstart', 'wheel'] as const;
  // The control opens itself once the style brings its first attribution; until then a close waits for that.
  const settle = () => {
    credits._updateCompactMinimize();
    if (credits._container?.classList.contains('maplibregl-compact')) map.off('styledata', settle);
  };
  // The first-open window: the timer, the first map input or `closeCredits` ends it with a close.
  let firstOpen = true;
  const endWindow = () => { firstOpen = false; clearTimeout(timer); for (const type of inputs) map.off(type, firstClose); };
  // Reopened credits sit on the dismiss stack, so a press anywhere else closes them, as every popover does.
  let unregister = (): void => {};
  const shown = () => credits._container?.classList.contains('maplibregl-compact-show') ?? false;
  const close = () => {
    unregister(); unregister = () => {};
    if (firstOpen) { endWindow(); map.on('styledata', settle); settle(); } else if (shown()) credits._updateCompactMinimize();
  };
  const firstClose = () => close();
  credits._compactButton?.addEventListener('click', () => {
    if (firstOpen) endWindow();
    unregister(); unregister = shown() ? register(credits._container, close) : () => {};
  });
  const timer = setTimeout(close, CREDITS_OPEN_MS);
  closers.set(map, close);
  for (const type of inputs) map.once(type, firstClose);
  map.once('remove', () => { clearTimeout(timer); map.off('styledata', settle); });
  return map;
}

/** Mapterhorn's finest archives reach z18. Step up only over decoded parents so a miss leaves relief on screen. */
function refineTerrain(map: maplibregl.Map): void {
  let stopped = false;
  const reset = () => {
    stopped = false;
    const source = map.getSource(TERRAIN_SOURCE_ID);
    if (source) source.maxzoom = DEM_BASE_ZOOM;
  };
  map.on('style.load', reset);
  map.on('movestart', reset);
  map.on('idle', () => {
    if (stopped) return;
    const target = Math.min(18, Math.round(map.getZoom()));
    if (target <= DEM_BASE_ZOOM) return;
    const tiles = map.style?.tileManagers[TERRAIN_SOURCE_ID];
    if (!tiles) return;
    const source = tiles.getSource(), ids = tiles.getIds();
    if (!ids.length) return;
    if (ids.some(id => !tiles.getTileByID(id)?.dem)) {
      // An empty success counts as loaded to MapLibre and displaces the decoded parent.
      if (source.maxzoom === DEM_BASE_ZOOM) return;
      stopped = true;
      source.maxzoom--;
    } else {
      if (source.maxzoom >= target) { stopped = true; return; }
      if (!navigator.onLine || constrainedNetwork()) return;
      source.maxzoom++;
    }
    // Recompute the visible tiles without reloading the parents.
    map._update();
  });
}

/**
 * Drawing-buffer density cap. A 3x phone draws 2.25x the pixels of 2x for every layer on every gesture frame,
 * at no visible gain on a map. Screens at or below the cap keep following `devicePixelRatio`.
 */
const MAX_PIXEL_RATIO = 2;

function createMapInstance(options: MapOptions): maplibregl.Map {
  return new maplibregl.Map({
    attributionControl: false,
    pixelRatio: globalThis.devicePixelRatio > MAX_PIXEL_RATIO ? MAX_PIXEL_RATIO : undefined,
    container: options.container,
    center: options.camera?.center ?? [0, 20], zoom: options.camera?.zoom ?? 2,
    maxZoom: MAP_MAX_ZOOM,
    maxTileCacheSize: RASTER_PAN_TILES,
    maxTileCacheZoomLevels: 2,
    style: options.offlineFixture
      ? { version: 8, sources: {}, layers: [{ id: 'neutral-background', type: 'background', paint: { 'background-color': '#d5dde3' } }] }
      : compositeBasemapStyle(options.theme ?? DEFAULT_THEME, options.terrainHidden)
  });
}

export { maplibregl };

interface MapCameraOptions {
  readonly home: { lat: number; lng: number };
  readonly followsPlace: boolean;
  /** Zone the clock uses until the camera follows a place: the browser's. */
  readonly browserTimeZone: string;
  /** Civil zone lookup, a separate chunk so `tz-lookup` stays out of the startup bundle. */
  readonly loadZoneLookup?: () => Promise<(lat: number, lng: number) => string>;
}

export interface MapCamera {
  readonly home: { lat: number; lng: number };
  /** IANA zone of the map centre (the nautical longitude zone offshore), or the browser zone before the camera follows a place. */
  timeZone(): string;
  /** True when the last zone lookup fell back to UTC (e.g. offline `tz-lookup` chunk failure or lookup error). */
  zoneFallback(): boolean;
  /** Resolves the IANA zone for `(lat, lon)`, or null while the zone lookup chunk is still loading. */
  zoneAt(lat: number, lon: number): { readonly timeZone: string; readonly fallback: boolean } | null;
  /** Settles once the zone lookup has loaded (or failed); `sync` then resolves place zones. */
  readonly zoneReady: Promise<void>;
  followsPlace(): boolean;
  sync(settled?: boolean, point?: { lat: number; lon: number }): { changed: boolean; center: { lat: number; lng: number } };
  /** Fits the map to a model's region; undefined (Auto, a global model) leaves it. */
  focusRegion(bounds: readonly [number, number, number, number] | undefined): void;
  scale(units: DisplayUnits): { width: number; text: string };
}

const ZONE_LOOKUP_STEP_DEG = 0.05;

/** Camera-derived clock, regional focus and scale for the preview map. */
export function createMapCamera(map: maplibregl.Map, options: MapCameraOptions): MapCamera {
  let follows = options.followsPlace, zone = options.browserTimeZone, fallback = false;
  let lookup: ((lat: number, lng: number) => string) | null = null, lookedUp: { lat: number; lng: number } | null = null;
  let ready = !options.loadZoneLookup;
  const zoneReady = options.loadZoneLookup?.().then(fn => { lookup = fn; }, () => {}).finally(() => { ready = true; }) ?? Promise.resolve();
  const resolveAt = (lat: number, lon: number): { readonly timeZone: string; readonly fallback: boolean } | null => {
    if (!ready) return null;
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return { timeZone: 'UTC', fallback: true };
    try {
      const found = lookup?.(lat, lon);
      return found ? { timeZone: found, fallback: false } : { timeZone: 'UTC', fallback: true };
    } catch {
      return { timeZone: 'UTC', fallback: true };
    }
  };
  return {
    home: options.home,
    zoneReady,
    timeZone: () => zone,
    zoneFallback: () => fallback,
    zoneAt: resolveAt,
    followsPlace: () => follows,
    sync(settled = false, point) {
      const center = spotCameraTarget(map)?.center ?? map.getCenter(), at = point ? { lat: point.lat, lng: point.lon } : center;
      if (point) follows = true;
      if (!follows) {
        const moved = Math.abs(center.lat - options.home.lat) > 1e-4 || Math.abs(lonNear(center.lng - options.home.lng, 0)) > 1e-4;
        if (moved) follows = true;
      }
      let next = zone, nextFallback = fallback;
      if (!follows) { next = options.browserTimeZone; nextFallback = false; }
      else if (Number.isFinite(at.lat) && Number.isFinite(at.lng)) {
        const stale = settled || !lookedUp || Math.abs(at.lat - lookedUp.lat) >= ZONE_LOOKUP_STEP_DEG || Math.abs(at.lng - lookedUp.lng) >= ZONE_LOOKUP_STEP_DEG;
        // Until the lookup has loaded or failed, the clock keeps its zone; `zoneReady` then resolves it.
        if (stale && ready) {
          const resolved = resolveAt(at.lat, at.lng)!;
          next = resolved.timeZone;
          nextFallback = resolved.fallback;
          lookedUp = { lat: at.lat, lng: at.lng };
        }
      }
      const changed = next !== zone || nextFallback !== fallback;
      zone = next;
      fallback = nextFallback;
      return { changed, center: { lat: center.lat, lng: center.lng } };
    },
    focusRegion(bounds) {
      if (!bounds) return;
      const east = bounds[0] <= bounds[2] ? bounds[2] : bounds[2] + 360;
      map.fitBounds([[bounds[0], bounds[1]], [east, bounds[3]]], { padding: 32, duration: 0 });
    },
    scale(units) {
      const imperial = baseUnitSystem(units) === 'imperial';
      const metres = 80 * metresPerPixel(map.getCenter().lat, map.getZoom());
      const distance = metres / (imperial ? 1609.344 : 1000);
      const magnitude = 10 ** Math.floor(Math.log10(distance)), value = ([10, 5, 2, 1].find(candidate => candidate * magnitude <= distance) ?? 1) * magnitude;
      return { width: Math.max(1, 80 * value / distance), text: `${formatNumber(value, Math.max(0, -Math.log10(magnitude)))} ${imperial ? 'mi' : 'km'}` };
    }
  };
}
