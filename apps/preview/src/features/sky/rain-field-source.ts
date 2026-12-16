import type { Map as MapLibreMap } from 'maplibre-gl';
import {
  fieldValue, layerMaxZoom, mosaicTexelAt,
  type FieldMapSource, type FieldMosaic, type PinnedBuild, type PreparationBudget, type PreparationLease
} from '@av/client';
import { normalizeLon, prepareGridGeometry, type Grid, type GridGeometry } from '@av/contracts/geometry';
import { planRasterCrop, type RasterCrop } from './raster-crop';
import { stormCandidates } from './storm-bolts';
import { precipFieldFromRates, type PrecipBounds, type PrecipField } from './precip-field';
import { invMercY, MAX_LAT, mercY, METRES_PER_DEGREE } from '../map/mercator';
import { alignedTo } from './lon-window';
import type { ViewportBounds } from './synoptic-sampler';

const RAIN_FIELD_SIZE = 224;

/** Something a decode started that its caller can cancel. */
export interface CancellableLoad { cancel(): void }

/** Whether the build can draw rain: it lists precip-rate and publishes map-data on a native grid that may carry the rain field. */
export function hasRain(build: PinnedBuild): boolean {
  const { manifest } = build;
  return manifest.layers.includes('precip-rate') && manifest.mapData !== undefined && manifest.surfaces?.some(surface => surface.kind === 'native') === true;
}

/**
 * Rain rates on a `cols × rows` Mercator lattice over `bounds`, sampled at each cell centre from
 * the mosaic texel nearest to it. Cells the mosaic does not cover, or whose nearest texel is not
 * valid, are NaN (unknown: smoothing leaves them out and `PrecipField.valid` marks them missing);
 * with no valid texel at all the crop's rain is unknown, and the result is null.
 */
export function ratesFromMosaic(mosaic: FieldMosaic, grid: Grid, geometry: GridGeometry, bounds: PrecipBounds, cols: number, rows: number): Float32Array | null {
  const rates = new Float32Array(cols * rows).fill(Number.NaN), yNorth = mercY(bounds.north), ySouth = mercY(bounds.south), lons = new Float64Array(cols);
  let known = false;
  for (let c = 0; c < cols; c++) lons[c] = normalizeLon(bounds.west + ((c + 0.5) / cols) * (bounds.east - bounds.west));
  for (let r = 0; r < rows; r++) {
    const lat = invMercY(yNorth - ((r + 0.5) / rows) * (yNorth - ySouth));
    for (let c = 0; c < cols; c++) {
      const index = mosaicTexelAt(mosaic, grid, geometry, lat, lons[c]!);
      const value = index < 0 ? null : fieldValue(mosaic, index);
      if (value === null) continue;
      known = true;
      rates[r * cols + c] = value > 0 ? value : 0;
    }
  }
  return known ? rates : null;
}
const MAX_RAIN_FIELD_CACHE = 96;

function planRainCrop(raw: ViewportBounds, mapZoom: number, maxzoom: number): RasterCrop | null {
  const view: [number, number, number, number] = [raw.west, raw.south, raw.east, raw.north];
  const topZ = Math.max(0, Math.min(maxzoom, Math.round(mapZoom)));
  for (let z = topZ; z >= 0; z--) {
    const wide = planRasterCrop(view, z, { marginFractionPerEdge: 0.28, gutterPixelsPerEdge: 1 });
    if (wide && wide.tiles.length <= 6) return wide;
    const tight = planRasterCrop(view, z, { marginFractionPerEdge: 0.14, gutterPixelsPerEdge: 1 });
    if (tight && tight.tiles.length <= 6) return tight;
  }
  return null;
}

/**
 * Checks whether a cached `PrecipField` covers the viewport without over-coarsening relative to
 * the layer's native `maxzoom` (e.g., GFS `precip-rate` `maxzoom = 4..6`, where 1 tile spans 5.6°–22.5°).
 */
export function precipFieldCoversView(field: PrecipBounds, view: ViewportBounds, maxzoom: number): boolean {
  const raw = alignedTo(view, field);
  if (raw.south < field.south || raw.north > field.north) {
    return false;
  }
  const fieldSpanLon = field.east - field.west;
  const fullRevolution = fieldSpanLon >= 359.5;
  if (!fullRevolution && (raw.west < field.west || raw.east > field.east)) {
    return false;
  }
  const viewSpanLon = raw.east - raw.west;
  if (viewSpanLon >= 145) {
    return true;
  }
  const minNativeSpanDeg = (360 / Math.pow(2, Math.max(0, maxzoom))) * 2.25;
  const maxAllowedSpan = Math.max(minNativeSpanDeg, viewSpanLon * 2.75);
  return fieldSpanLon <= maxAllowedSpan;
}

/** A crop's geographic box, with `east` past `west` across the antimeridian. */
function cropBounds(crop: RasterCrop): PrecipBounds {
  const west = crop.coordinates[0][0], north = crop.coordinates[0][1], east = crop.coordinates[1][0], south = crop.coordinates[2][1];
  return { west, south: Math.max(-MAX_LAT, south), east: east > west ? east : east + 360, north: Math.min(MAX_LAT, north) };
}

/** A storm candidate and the GeoJSON bolt the map layer keeps for it; a storm texel's level for the readout. */
const BOLT_BYTES = 256, STORM_TEXEL_BYTES = 64;

function fieldBytes(field: PrecipField): number {
  return field.mmh.byteLength + field.valid.byteLength + (field.cellWeights?.byteLength ?? 0) + field.wetIndices.byteLength + field.wetCdf.byteLength + (field.bolts?.candidates.length ?? 0) * BOLT_BYTES + (field.bolts?.texels ?? 0) * STORM_TEXEL_BYTES;
}

/**
 * Builds a `PrecipField` for a viewport crop from the build's numeric `precip-rate` field, and keeps
 * the last `MAX_RAIN_FIELD_CACHE` fields keyed by build, frame and crop. With a preparation budget,
 * retained fields are charged to it; the oldest fields give way when it is full, and a field that
 * still does not fit is returned for display without being kept.
 */
export class RainFieldSource {
  private readonly fieldCache = new Map<string, PrecipField>();
  private readonly leases = new Map<string, PreparationLease>();
  private readonly budget: PreparationBudget | undefined;
  private readonly fields: FieldMapSource;
  private readonly geometries = new WeakMap<Grid, GridGeometry>();

  constructor(private readonly map: MapLibreMap, options: { fields: FieldMapSource; budget?: PreparationBudget }) {
    this.budget = options.budget;
    this.fields = options.fields;
  }

  /**
   * The extent rain is built over for the viewport, which is also its cache key: the Web Mercator
   * tile span of at most six tiles at the finest zoom up to the field's own resolution; null when none fits.
   */
  planCrop(build: PinnedBuild, raw: ViewportBounds): RasterCrop | null {
    return planRainCrop(raw, this.map.getZoom(), layerMaxZoom(build.manifest, 'precip-rate'));
  }

  /** Returns `active` or a cached field for `frame` that covers `raw`, refreshing its LRU slot. */
  find(build: PinnedBuild, frame: string, raw: ViewportBounds, active: PrecipField | null): PrecipField | null {
    const maxzoom = layerMaxZoom(build.manifest, 'precip-rate');
    const prefix = `${build.manifest.buildId}:${frame}:`;
    if (active?.key.startsWith(prefix) && precipFieldCoversView(active, raw, maxzoom)) {
      return active;
    }
    const crop = planRainCrop(raw, this.map.getZoom(), maxzoom);
    if (crop) {
      const exactKey = `${prefix}${crop.zoom}:${crop.left}:${crop.top}:${crop.right}:${crop.bottom}`;
      const exact = this.fieldCache.get(exactKey);
      if (exact) {
        this.touch(exactKey, exact);
        return exact;
      }
    }
    for (const [key, candidate] of this.fieldCache) {
      if (candidate.key.startsWith(prefix) && precipFieldCoversView(candidate, raw, maxzoom)) {
        this.touch(key, candidate);
        return candidate;
      }
    }
    return null;
  }

  /**
   * Loads `crop` for `frame` from the numeric rain field. A cancellable load is pushed to `handlesOut`;
   * returns null when the build has no rain field, on failure, or once `isCurrent()` turns false.
   */
  async decode(
    build: PinnedBuild,
    frame: string,
    crop: RasterCrop,
    priority: 'foreground' | 'background',
    handlesOut: CancellableLoad[],
    isCurrent: () => boolean
  ): Promise<PrecipField | null> {
    const cacheKey = `${build.manifest.buildId}:${frame}:${crop.zoom}:${crop.left}:${crop.top}:${crop.right}:${crop.bottom}`;
    const existing = this.fieldCache.get(cacheKey);
    if (existing) {
      this.touch(cacheKey, existing);
      return existing;
    }
    const grid = build.manifest.surfaces?.find(surface => surface.kind === 'native')?.grid;
    if (!grid || !build.manifest.mapData) return null;
    const bounds = cropBounds(crop), midLat = (bounds.south + bounds.north) / 2;
    const span = bounds.east - bounds.west, controller = new AbortController();
    handlesOut.push({ cancel: () => controller.abort() });
    const request: [number, number, number, number] = span >= 359.5 ? [-180, bounds.south, 180, bounds.north] : [normalizeLon(bounds.west), bounds.south, normalizeLon(bounds.east), bounds.north];
    const metresPerPixel = span * METRES_PER_DEGREE * Math.cos(midLat * Math.PI / 180) / RAIN_FIELD_SIZE;
    let mosaic: FieldMosaic | 'unavailable';
    try { mosaic = await this.fields.load({ build, frame, layer: 'precip-rate', bounds: request, metresPerPixel, priority, signal: controller.signal }); }
    catch { return null; }
    if (mosaic === 'unavailable') return null;
    try {
      if (!isCurrent()) return null;
      let geometry = this.geometries.get(grid);
      if (!geometry) { geometry = prepareGridGeometry(grid); this.geometries.set(grid, geometry); }
      const rates = ratesFromMosaic(mosaic, grid, geometry, bounds, RAIN_FIELD_SIZE, RAIN_FIELD_SIZE);
      if (!rates) return null;
      const bolts = stormCandidates(mosaic, grid, geometry, bounds);
      const field = { ...precipFieldFromRates(rates, RAIN_FIELD_SIZE, RAIN_FIELD_SIZE, bounds, cacheKey), ...bolts.texels && { bolts } };
      this.retain(cacheKey, field, priority);
      return field;
    } finally { mosaic.release(); }
  }

  /** Evicts offscreen leased rain fields (`key !== keepKey`) in LRU order until `requiredBytes` are freed. */
  relievePressure(requiredBytes = 1, keepKey = ''): number {
    if (requiredBytes <= 0) return 0;
    let freed = 0;
    for (const key of [...this.fieldCache.keys()]) {
      if (freed >= requiredBytes) break;
      if (key === keepKey) continue;
      const bytes = this.leases.get(key)?.bytes ?? 0;
      this.evict(key);
      freed += bytes;
    }
    return freed;
  }

  /** Drops every retained field and its budget lease. */
  release(): void {
    for (const key of [...this.fieldCache.keys()]) this.evict(key);
  }

  dispose(): void {
    this.fields.dispose();
    this.release();
  }

  private retain(key: string, field: PrecipField, priority: 'foreground' | 'background'): void {
    if (this.fieldCache.size >= MAX_RAIN_FIELD_CACHE) this.evictOldest();
    if (this.budget) {
      const bytes = fieldBytes(field);
      let lease = this.budget.reserve('rain-field', bytes, priority);
      while (!lease && this.fieldCache.size) { this.evictOldest(); lease = this.budget.reserve('rain-field', bytes, priority); }
      if (!lease) return;
      this.leases.set(key, lease);
    }
    this.fieldCache.set(key, field);
  }

  private evictOldest(): void {
    const oldest = this.fieldCache.keys().next().value;
    if (oldest !== undefined) this.evict(oldest);
  }

  private evict(key: string): void {
    this.fieldCache.delete(key);
    this.leases.get(key)?.release();
    this.leases.delete(key);
  }

  private touch(key: string, field: PrecipField): void {
    this.fieldCache.delete(key);
    this.fieldCache.set(key, field);
  }
}
