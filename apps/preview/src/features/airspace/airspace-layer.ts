import { addProtocol, type ExpressionSpecification, type FilterSpecification, type Map as MapLibreMap, type SymbolLayerSpecification } from 'maplibre-gl';
import { constrainedNetwork } from '../../platform/connection';
import { themeOption, type MapTheme } from '../../themes/registry';
import { TERRAIN_RELIEF_ID } from '../map/basemap';
import { drawnHeight } from '../map/terrain-view';
import { DEM_TILES } from '@av/packs/sources';
import { TERRAIN_TILE_SIZE as DEM_TILE_SIZE, decodeTerrarium } from '@av/client/terrain';
import { AIRSPACE_BAND_ID, airspaceBeforeId, airspaceLabelBeforeId, removeStyle } from '../sky/sky-layer-order';
import { limitKey, TILE_ZOOM } from '@av/contracts/airspace';
import { mapAirspaceTile, resetAirspacePresence } from './airspace-tiles';
import { AIRSPACE_MIN_ZOOM, AIRSPACE_TAG } from './airspace-release';

const SCHEME = 'av-airspace', SOURCE = 'av-airspace';
const BAND = AIRSPACE_BAND_ID, BAND_QUIET = 'av-airspace-band-quiet', HALO = 'av-airspace-halo', EDGE = 'av-airspace-edge', DASH = 'av-airspace-dash', LINE_LABEL = 'av-airspace-line-label', POINT_LABEL = 'av-airspace-point-label';
const LAYERS = [BAND, BAND_QUIET, HALO, EDGE, DASH, LINE_LABEL, POINT_LABEL];
/** Nothing draws below z7; z7 shows strong non-notice overview, z8 adds full edges, z10 adds quiet bands and floor labels. */
const MIN_ZOOM = AIRSPACE_MIN_ZOOM, FULL_ZOOM = 8, LABEL_ZOOM = 10;
/** Floors above this height above local terrain (or sea level when unknown) are subdued: a faint edge, no band, no label. */
const STRONG_FLOOR_AGL_M = 3500;
/** Quantisation step and hysteresis deadband for viewport terrain elevation so pans near a midpoint don't flicker. */
const FLOOR_STEP_M = 250, FLOOR_HYSTERESIS_M = 150;
/** Coarse DEM zoom (~625 km/tile, in every offline pack) and tiny dedicated cache so panning never thrashes route-ground. */
const AIRSPACE_DEM_ZOOM = 6, DEM_CACHE_LIMIT = 2;
const GRID_FRACS = [0.1, 0.3, 0.5, 0.7, 0.9] as const;
/** Metres per CSS pixel at the equator on MapLibre's 512 px world at z0. */
const EQUATOR_M_PER_PX = 40_075_016.7 / 512;

const kind = ['get', 'k'] as ExpressionSpecification;
const loud = ['==', kind, 'nogo'] as ExpressionSpecification;
/** Floors at the surface (`isSurface`), as the floor's `limitKey`. */
const surfaces = (['ft', 'm'] as const).flatMap(u => (['GND', 'MSL'] as const).map(d => limitKey({ v: 0, u, d })));
const fromGround = ['in', ['get', 'f'], ['literal', surfaces]] as ExpressionSpecification;
const banded = ['any', loud, fromGround] as ExpressionSpecification;
const name = ['upcase', ['to-string', ['get', 'n']]] as ExpressionSpecification;
const legacyNz = (c: 'A' | 'B', p: 'NZB' | 'NZC', t: 'MBZ' | 'CFZ') =>
  ['all', ['==', kind, 'ctl'], ['==', ['get', 'c'], c], ['==', ['slice', name, 0, 3], p], ['in', t, name]] as ExpressionSpecification;
const legacyNzCfz = legacyNz('B', 'NZC', 'CFZ'), legacyNzMbz = legacyNz('A', 'NZB', 'MBZ');
const area = (filter: FilterSpecification) => ['all', ['==', ['geometry-type'], 'Polygon'], ['!', legacyNzCfz], filter] as FilterSpecification;

/** Strong-floor threshold (m MSL) for a viewport whose highest terrain is `groundM` (m MSL), with hysteresis around `currentM`. */
export function strongFloorM(groundM: number | null | undefined, currentM?: number): number {
  const clamped = groundM != null && Number.isFinite(groundM) && groundM > 0 ? groundM : 0;
  const raw = STRONG_FLOOR_AGL_M + clamped;
  if (currentM !== undefined && Math.abs(raw - currentM) < FLOOR_HYSTERESIS_M) return currentM;
  return STRONG_FLOOR_AGL_M + Math.round(clamped / FLOOR_STEP_M) * FLOOR_STEP_M;
}

function strongStyle(floorM: number) {
  const strong = ['<=', ['get', 'lo'], floorM] as ExpressionSpecification;
  const tinted = ['all', strong, ['!=', kind, 'notice']] as ExpressionSpecification;
  // Notice areas (MATZ, gliding, free-flight) and high floors: suppressed below z8, then a thin edge.
  const width = (strongPx: ExpressionSpecification | number) => ['case', tinted, strongPx, 0.8] as ExpressionSpecification;
  const haloW = (strongPx: ExpressionSpecification | number) => ['case', tinted, strongPx, 1.8] as ExpressionSpecification;
  return {
    bandFilter: area(['all', tinted, banded]),
    bandQuietFilter: area(['all', tinted, ['!', banded]]),
    lineLabelFilter: ['all', ['==', ['geometry-type'], 'LineString'], strong] as FilterSpecification,
    pointLabelFilter: ['all', ['==', ['geometry-type'], 'Point'], strong] as FilterSpecification,
    edgeWidth: ['interpolate', ['linear'], ['zoom'], MIN_ZOOM, width(['match', kind, ['nogo', 'danger'], 1.0, 0.75]), FULL_ZOOM, width(['match', kind, 'nogo', 1.2, 'danger', 1.1, 0.9]), 12, width(1.6)] as ExpressionSpecification,
    haloWidth: ['interpolate', ['linear'], ['zoom'], MIN_ZOOM, haloW(['match', kind, ['nogo', 'danger'], 2.4, 2.0]), FULL_ZOOM, haloW(['match', kind, 'nogo', 2.8, 'danger', 2.6, 2.2]), 12, haloW(3.2)] as ExpressionSpecification,
    edgeOpacity: ['step', ['zoom'], ['case', tinted, 1, 0], FULL_ZOOM, ['case', strong, ['match', kind, 'notice', 0.7, 1], 0.35]] as ExpressionSpecification
  };
}

/** Keep the drawn world copy across the antimeridian. Only demPixel wraps tile coordinates. */
function viewportSamples(bounds: { getWest(): number; getSouth(): number; getEast(): number; getNorth(): number }): readonly { lat: number; lon: number }[] {
  const s = bounds.getSouth(), n = bounds.getNorth(), w = bounds.getWest(), e = bounds.getEast();
  const span = e >= w ? e - w : e + 360 - w;
  const out: { lat: number; lon: number }[] = [];
  for (const fy of GRID_FRACS) {
    const lat = s + (n - s) * fy;
    for (const fx of GRID_FRACS) out.push({ lat, lon: w + span * fx });
  }
  return out;
}

function demPixel({ lat, lon }: { lat: number; lon: number }, zoom: number) {
  const n = 2 ** zoom * DEM_TILE_SIZE, sin = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * Math.PI / 180);
  const px = Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360 - Math.floor((lon + 180) / 360)) * n)));
  const py = Math.min(n - 1, Math.max(0, Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n)));
  return { key: `${zoom}/${Math.floor(px / DEM_TILE_SIZE)}/${Math.floor(py / DEM_TILE_SIZE)}`, x: px % DEM_TILE_SIZE, y: py % DEM_TILE_SIZE };
}

/**
 * `scale` times the band width at each zoom, the width capped at half the area's inscribed radius so the band stays inside
 * small areas. The equator's scale under-reads, so the cap errs small.
 */
function band(scale: number): ExpressionSpecification {
  const stops = [7, 8, 9, 10, 11, 12, 13, 14].flatMap(zoom => [zoom, ['*', scale, ['min', bandPx(zoom), ['*', ['get', 'r'], 2 ** zoom / EQUATOR_M_PER_PX / 2]]]]);
  return ['interpolate', ['exponential', 2], ['zoom'], ...stops] as ExpressionSpecification;
}
const bandPx = (zoom: number) => zoom < FULL_ZOOM ? 2 : Math.min(9, 3 + 1.5 * (zoom - FULL_ZOOM));

function colours(theme: MapTheme) {
  const { airspaceControl, airspaceNoGo, airspaceCaution, textHalo } = themeOption(theme).basemap;
  return { hue: ['match', kind, 'nogo', airspaceNoGo, 'danger', airspaceCaution, airspaceControl] as ExpressionSpecification, halo: textHalo };
}

/** z7 tiles whose last load failed (not those dropped as they left the view), and who to tell when that changes. */
const failed = new Set<string>(), watchers = new Set<() => void>();
const failedChanged = (key: string, now: boolean) => {
  if (failed.has(key) === now) return;
  if (now) failed.add(key); else failed.delete(key);
  for (const watcher of watchers) watcher();
};

addProtocol(SCHEME, async ({ url }, controller) => {
  const [x, y] = url.slice(SCHEME.length + 3).split('/').slice(1).map(Number) as [number, number];
  try {
    const { data, stale } = await mapAirspaceTile(x, y, controller.signal);
    if (!controller.signal.aborted) failedChanged(`${x}/${y}`, stale);
    return { data: data ?? new ArrayBuffer(0) };
  } catch (error) {
    if (!controller.signal.aborted) failedChanged(`${x}/${y}`, true);
    throw error;
  }
});

/** Whether a z7 tile over `bounds` (degrees, west may exceed east across ±180°) failed to load. */
export function airspaceFailedIn({ west, south, east, north }: { west: number; south: number; east: number; north: number }): boolean {
  if (!failed.size) return false;
  const n = 2 ** TILE_ZOOM, tileY = (lat: number) => {
    const sin = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * Math.PI / 180);
    return Math.min(n - 1, Math.max(0, Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n)));
  };
  const x0 = Math.floor((west + 180) / 360 * n), x1 = Math.floor((east + 180) / 360 * n), wide = east < west ? x1 + n : x1;
  for (let x = x0; x <= Math.min(wide, x0 + n - 1); x++) {
    for (let y = tileY(north); y <= tileY(south); y++) if (failed.has(`${((x % n) + n) % n}/${y}`)) return true;
  }
  return false;
}

/**
 * Airspace from the deployed openAIP release (see README): strong non-notice overview from z7, full edges from z8, a tint
 * band inside strong areas, and quiet bands with floor labels from z10. Installed on the first show and after each style
 * load; hidden while off or peeking, when MapLibre loads none of its tiles.
 */
export class AirspaceLayer {
  private shown = false;
  private destroyed = false;
  private floorM = STRONG_FLOOR_AGL_M;
  private floorAbort: AbortController | null = null;
  private waitingForTerrain = false;
  private readonly demCache = new Map<string, Int16Array>();

  constructor(private readonly map: MapLibreMap, private theme: MapTheme) {
    map.on('style.load', this.install);
    map.on('moveend', this.refreshFloor);
    map.on('terrain', this.onTerrain);
    this.install();
  }

  show(on: boolean): void {
    if (on === this.shown) return;
    this.shown = on;
    for (const id of LAYERS) if (this.map.getLayer(id)) this.map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
    if (on) this.refreshFloor();
    else {
      this.floorAbort?.abort();
      this.floorAbort = null;
      this.clearTerrainWait();
      this.demCache.clear();
    }
  }

  /** Calls `onChange` when the tiles that failed change; returns the unsubscribe. */
  watchFailed(onChange: () => void): () => void {
    watchers.add(onChange);
    return () => watchers.delete(onChange);
  }

  /** Loads the tiles that failed again (the network is back); a no-op when none did. */
  retry(): void {
    const view = this.map.getBounds();
    if (this.map.getZoom() < AIRSPACE_MIN_ZOOM || !airspaceFailedIn({ west: view.getWest(), south: view.getSouth(), east: view.getEast(), north: view.getNorth() })) return;
    resetAirspacePresence();
    const source = this.map.getSource(SOURCE) as { setTiles?: (tiles: string[]) => void } | undefined;
    source?.setTiles?.([`${SCHEME}://{z}/{x}/{y}`]);
  }

  setTheme(theme: MapTheme): void {
    if (theme === this.theme) return;
    this.theme = theme;
    if (!this.map.getLayer(EDGE)) return;
    const { hue, halo } = colours(theme);
    for (const id of [BAND, BAND_QUIET, EDGE, DASH]) this.map.setPaintProperty(id, 'line-color', hue);
    this.map.setPaintProperty(HALO, 'line-color', halo);
    for (const id of [LINE_LABEL, POINT_LABEL]) { this.map.setPaintProperty(id, 'text-color', hue); this.map.setPaintProperty(id, 'text-halo-color', halo); }
  }

  destroy(): void {
    this.destroyed = true;
    this.floorAbort?.abort();
    this.floorAbort = null;
    this.clearTerrainWait();
    this.demCache.clear();
    this.map.off('style.load', this.install);
    this.map.off('moveend', this.refreshFloor);
    this.map.off('terrain', this.onTerrain);
    this.map.off('render', this.onRaisedFrame);
    try { removeStyle(this.map, [...LAYERS].reverse(), [SOURCE]); } catch { /* map already removed */ }
  }

  private clearTerrainWait(): void {
    if (!this.waitingForTerrain) return;
    this.waitingForTerrain = false;
    this.map.off('styledata', this.onStyleData);
  }

  private readonly onStyleData = (): void => {
    if (this.terrainHidden()) return;
    this.clearTerrainWait();
    this.refreshFloor();
  };

  private terrainHidden(): boolean {
    return Boolean(this.map.getLayer(TERRAIN_RELIEF_ID) && this.map.getLayoutProperty?.(TERRAIN_RELIEF_ID, 'visibility') === 'none');
  }

  private applyFloor(groundM: number): void {
    const next = strongFloorM(groundM, this.floorM);
    if (next === this.floorM) return;
    this.floorM = next;
    if (!this.map.getLayer(EDGE)) return;
    const style = strongStyle(next);
    this.map.setFilter(BAND, style.bandFilter);
    this.map.setFilter(BAND_QUIET, style.bandQuietFilter);
    this.map.setFilter(LINE_LABEL, style.lineLabelFilter);
    this.map.setFilter(POINT_LABEL, style.pointLabelFilter);
    this.map.setPaintProperty(HALO, 'line-width', style.haloWidth);
    this.map.setPaintProperty(HALO, 'line-opacity', style.edgeOpacity);
    for (const id of [EDGE, DASH]) {
      this.map.setPaintProperty(id, 'line-width', style.edgeWidth);
      this.map.setPaintProperty(id, 'line-opacity', style.edgeOpacity);
    }
  }

  private async readDemTile(key: string, signal: AbortSignal): Promise<Int16Array | null> {
    const cached = this.demCache.get(key);
    if (cached) { this.demCache.delete(key); this.demCache.set(key, cached); return cached; }
    if (signal.aborted || constrainedNetwork()) return null;
    const [z, x, y] = key.split('/');
    const url = DEM_TILES[0]!.replace('{z}', z!).replace('{x}', x!).replace('{y}', y!);
    try {
      const response = await fetch(url, { mode: 'cors', priority: 'low', signal } as RequestInit);
      if (!response.ok || signal.aborted) return null;
      const heights = await decodeTerrarium(await response.blob());
      if (!heights || signal.aborted || this.destroyed || !this.shown) return null;
      this.demCache.delete(key);
      if (this.demCache.size >= DEM_CACHE_LIMIT) this.demCache.delete(this.demCache.keys().next().value!);
      this.demCache.set(key, heights);
      return heights;
    } catch {
      return null;
    }
  }

  // An already tilted map can raise the ground without moving. During a render,
  // MapLibre dispatches new once listeners immediately, before the new mesh draws.
  private readonly onTerrain = (): void => {
    this.map.off('render', this.onRaisedFrame);
    if (this.shown && this.map.terrain?.exaggeration) {
      this.floorAbort?.abort();
      this.map.on('render', this.onRaisedFrame);
    }
  };

  private readonly onRaisedFrame = (): void => {
    this.map.off('render', this.onRaisedFrame);
    if (!this.map.isMoving()) this.refreshFloor();
  };

  private readonly refreshFloor = (): void => {
    if (this.destroyed || !this.shown || !this.map.getLayer(EDGE)) return;
    const zoom = this.map.getZoom?.(), bounds = this.map.getBounds?.();
    if (zoom == null || zoom < MIN_ZOOM || !bounds) {
      this.floorAbort?.abort();
      this.floorAbort = null;
      return;
    }
    const points = viewportSamples(bounds);
    let syncMax: number | null = null;
    // The level staging mesh has no physical height. Use the same fallback as 2D.
    const scale = this.map.terrain?.exaggeration;
    if (scale && scale > 0) {
      for (const p of points) {
        const height = drawnHeight(this.map, p.lon, p.lat);
        if (height === undefined || !Number.isFinite(height)) continue;
        const m = height / scale;
        syncMax = syncMax === null ? m : Math.max(syncMax, m);
      }
    }
    if (syncMax !== null) {
      this.floorAbort?.abort();
      this.floorAbort = null;
      this.clearTerrainWait();
      this.applyFloor(syncMax);
      return;
    }
    if (this.terrainHidden()) {
      if (!this.waitingForTerrain) {
        this.waitingForTerrain = true;
        this.map.on('styledata', this.onStyleData);
      }
      return;
    }
    this.floorAbort?.abort();
    const controller = this.floorAbort = new AbortController();
    const pixels = points.map(p => demPixel(p, AIRSPACE_DEM_ZOOM));
    const keys = [...new Set(pixels.map(p => p.key))];
    void Promise.all(keys.map(async key => [key, await this.readDemTile(key, controller.signal)] as const)).then(entries => {
      if (this.destroyed || controller.signal.aborted || !this.shown) return;
      const decoded = new Map(entries);
      let maxM: number | null = null;
      for (const p of pixels) {
        const data = decoded.get(p.key);
        if (!data) continue;
        const m = data[p.y * DEM_TILE_SIZE + p.x]!;
        if (Number.isFinite(m)) maxM = maxM === null ? m : Math.max(maxM, m);
      }
      if (maxM !== null) this.applyFloor(maxM);
    });
  };

  private readonly install = (): void => {
    const map = this.map;
    if (map.getSource(SOURCE)) return;
    const { hue, halo } = colours(this.theme), visibility = this.shown ? 'visible' : 'none', before = airspaceBeforeId(map);
    // Before the style has loaded this throws; `style.load` installs then.
    try {
      map.addSource(SOURCE, {
        type: 'vector', tiles: [`${SCHEME}://{z}/{x}/{y}`], minzoom: TILE_ZOOM, maxzoom: TILE_ZOOM,
        attribution: `© <a href="https://www.openaip.net" target="_blank" rel="noopener noreferrer">openAIP</a> (CC BY-NC 4.0), ${AIRSPACE_TAG.slice('airspace-'.length, 'airspace-'.length + 10)}`
      });
    } catch { return; }
    const { bandFilter, bandQuietFilter, lineLabelFilter, pointLabelFilter, edgeWidth, haloWidth, edgeOpacity } = strongStyle(this.floorM);
    // Inside the edge: MVT rings wind clockwise on screen, so a positive offset is inward for outer rings and holes alike.
    // No-go and ground-up areas carry it from z7; the rest (including aloft caution) from z10, with the labels.
    // Caution areas draw at half opacity so they stay airy; notice areas (MATZ, gliding, free-flight) carry none.
    const bandPaint = { 'line-color': hue, 'line-width': band(1), 'line-offset': band(0.5), 'line-opacity': ['match', kind, 'danger', 0.11, 0.22] as ExpressionSpecification };
    map.addLayer({
      id: BAND, type: 'line', source: SOURCE, 'source-layer': 'area', minzoom: MIN_ZOOM, filter: bandFilter,
      layout: { visibility, 'line-join': 'round' }, paint: bandPaint
    }, before);
    map.addLayer({
      id: BAND_QUIET, type: 'line', source: SOURCE, 'source-layer': 'area', minzoom: LABEL_ZOOM, filter: bandQuietFilter,
      layout: { visibility, 'line-join': 'round' }, paint: bandPaint
    }, before);
    map.addLayer({
      id: HALO, type: 'line', source: SOURCE, 'source-layer': 'area', minzoom: MIN_ZOOM, filter: area(['match', kind, ['ctl', 'nogo', 'radio', 'danger', 'notice'], true, false]),
      layout: { visibility, 'line-join': 'round' }, paint: { 'line-color': halo, 'line-width': haloWidth, 'line-opacity': edgeOpacity }
    }, before);
    map.addLayer({
      id: EDGE, type: 'line', source: SOURCE, 'source-layer': 'area', minzoom: MIN_ZOOM, filter: area(['all', ['match', kind, ['ctl', 'nogo'], true, false], ['!', legacyNzMbz]]),
      layout: { visibility, 'line-join': 'round' }, paint: { 'line-color': hue, 'line-width': edgeWidth, 'line-opacity': edgeOpacity }
    }, before);
    map.addLayer({
      id: DASH, type: 'line', source: SOURCE, 'source-layer': 'area', minzoom: MIN_ZOOM, filter: area(['any', ['match', kind, ['radio', 'danger', 'notice'], true, false], legacyNzMbz]),
      layout: { visibility }, paint: { 'line-color': hue, 'line-width': edgeWidth, 'line-opacity': edgeOpacity, 'line-dasharray': ['match', kind, 'danger', ['literal', [5, 3]], ['literal', [3, 2]]] as ExpressionSpecification }
    }, before);
    const text: SymbolLayerSpecification['layout'] = {
      visibility, 'text-field': ['get', 'lab'], 'text-font': ['Noto Sans Regular'], 'text-size': ['interpolate', ['linear'], ['zoom'], LABEL_ZOOM, 10.5, 14, 12],
      'symbol-sort-key': ['get', 'pri']
    };
    const paint = { 'text-color': hue, 'text-halo-color': halo, 'text-halo-width': 1.5 };
    map.addLayer({
      id: LINE_LABEL, type: 'symbol', source: SOURCE, 'source-layer': 'label', minzoom: LABEL_ZOOM,
      filter: lineLabelFilter,
      layout: { ...text, 'symbol-placement': 'line', 'symbol-spacing': 400, 'text-max-angle': 30 }, paint
    }, before);
    // Above basemap labels, so a village name can't hide the only label on a small R circle. Over a launch the text sits above its icon.
    map.addLayer({
      id: POINT_LABEL, type: 'symbol', source: SOURCE, 'source-layer': 'label', minzoom: LABEL_ZOOM,
      filter: pointLabelFilter,
      layout: {
        ...text, 'text-anchor': ['case', ['has', 'up'], 'bottom', 'center'],
        // Clears the launch disc and hazard ring, which grow with zoom (`sites-layer.ts`).
        'text-offset': ['interpolate', ['linear'], ['zoom'], LABEL_ZOOM, ['case', ['has', 'up'], ['literal', [0, -1.3]], ['literal', [0, 0]]], 13, ['case', ['has', 'up'], ['literal', [0, -2.1]], ['literal', [0, 0]]]]
      }, paint
    }, airspaceLabelBeforeId(map));
    if (this.shown) this.refreshFloor();
  };
}
