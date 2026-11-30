import type { Map as MapLibreMap } from 'maplibre-gl';
import {
  createSourceRasterTileProtocol, fieldValue, frameTileUrl, layerMaxZoom, mosaicTexelAt,
  type FieldMapSource, type FieldMosaic, type ForecastRequestHandle, type ForecastRequestSpec, type PinnedBuild, type PreparationBudget, type PreparationLease, type RasterTileSourceProtocol
} from '@av/client';
import { RASTER_TILE_SIZE } from '@av/contracts/format';
import { normalizeLon, prepareGridGeometry, type Grid, type GridGeometry } from '@av/contracts/geometry';
import { planRasterCrop, type RasterCrop } from '../raster/raster-crop';
import { decodePrecipRgbaToField, precipFieldFromRates, type PrecipBounds, type PrecipField } from './precip-field';
import { invMercY, MAX_LAT, mercY } from './mercator';
import { alignedTo } from './lon-window';
import type { ViewportBounds } from './synoptic-sampler';

const RAIN_FIELD_SIZE = 224;
const METRES_PER_DEGREE = 111_320;

/** Something a decode started that its caller can cancel. */
export interface CancellableLoad { cancel(): void }

/** Whether the build can draw rain at all: numeric rain from map-data, or the rain image tiles. */
export function hasRain(build: PinnedBuild): boolean {
  return build.templates['precip-rate'] !== undefined || (build.manifest.mapData !== undefined && build.manifest.surfaces?.some(surface => surface.kind === 'native') === true);
}

/**
 * Rain rates on a `cols × rows` Mercator lattice over `bounds`, sampled at each cell centre from
 * the mosaic texel nearest to it. Cells the mosaic does not cover, or whose nearest texel is not
 * valid, are dry.
 */
export function ratesFromMosaic(mosaic: FieldMosaic, grid: Grid, geometry: GridGeometry, bounds: PrecipBounds, cols: number, rows: number): Float32Array {
  const rates = new Float32Array(cols * rows), yNorth = mercY(bounds.north), ySouth = mercY(bounds.south), lons = new Float64Array(cols);
  for (let c = 0; c < cols; c++) lons[c] = normalizeLon(bounds.west + ((c + 0.5) / cols) * (bounds.east - bounds.west));
  for (let r = 0; r < rows; r++) {
    const lat = invMercY(yNorth - ((r + 0.5) / rows) * (yNorth - ySouth));
    for (let c = 0; c < cols; c++) {
      const index = mosaicTexelAt(mosaic, grid, geometry, lat, lons[c]!);
      const value = index < 0 ? null : fieldValue(mosaic, index);
      if (value !== null && value > 0) rates[r * cols + c] = value;
    }
  }
  return rates;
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
function precipFieldCoversView(field: PrecipField, view: ViewportBounds, maxzoom: number): boolean {
  const raw = alignedTo(view, field);
  const viewSpanLon = raw.east - raw.west;
  if (viewSpanLon >= 145) return field.east - field.west >= 320;
  if (raw.west < field.west || raw.east > field.east || raw.south < field.south || raw.north > field.north) {
    return false;
  }
  const minNativeSpanDeg = (360 / Math.pow(2, Math.max(0, maxzoom))) * 2.25;
  const maxAllowedSpan = Math.max(minNativeSpanDeg, viewSpanLon * 2.75);
  return (field.east - field.west) <= maxAllowedSpan;
}

/** A crop's geographic box, with `east` past `west` across the antimeridian. */
function cropBounds(crop: RasterCrop): PrecipBounds {
  const west = crop.coordinates[0][0], north = crop.coordinates[0][1], east = crop.coordinates[1][0], south = crop.coordinates[2][1];
  return { west, south: Math.max(-MAX_LAT, south), east: east > west ? east : east + 360, north: Math.min(MAX_LAT, north) };
}

function fieldBytes(field: PrecipField): number {
  return field.mmh.byteLength + (field.cellWeights?.byteLength ?? 0) + field.wetIndices.byteLength + field.wetCdf.byteLength;
}

/**
 * Fetches `precip-rate` tiles for a viewport crop, decodes them into a `PrecipField`, and keeps
 * the last `MAX_RAIN_FIELD_CACHE` fields keyed by build, frame and crop. With a preparation budget,
 * tiles and retained fields are charged to it; the oldest fields give way when it is full, and a
 * field that still does not fit is returned for display without being kept.
 */
export class RainFieldSource {
  private readonly decodeCanvas = new OffscreenCanvas(RAIN_FIELD_SIZE, RAIN_FIELD_SIZE);
  private readonly protocol: RasterTileSourceProtocol;
  private readonly fieldCache = new Map<string, PrecipField>();
  private readonly leases = new Map<string, PreparationLease>();
  private readonly budget: PreparationBudget | undefined;
  private readonly fields: FieldMapSource | undefined;
  private readonly geometries = new WeakMap<Grid, GridGeometry>();

  constructor(
    private readonly map: MapLibreMap,
    baseUrl: string,
    options: { fetchImpl?: typeof fetch; request?: (spec: ForecastRequestSpec) => ForecastRequestHandle; budget?: PreparationBudget; fields?: FieldMapSource }
  ) {
    this.budget = options.budget;
    this.fields = options.fields;
    this.protocol = createSourceRasterTileProtocol(baseUrl, {
      maxSources: 2,
      budget: options.budget,
      fetchImpl: options.fetchImpl,
      request: options.request,
      maxActive: 8,
      maxPrefetchActive: 6
    });
  }

  /** Tile crop for the viewport at the current map zoom; null when no zoom fits six tiles. */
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
   * Loads and decodes `crop` for `frame`. Tile handles are pushed to `handlesOut` so the caller can
   * cancel them; returns null on failure or once `isCurrent()` turns false.
   */
  async decode(
    build: PinnedBuild,
    frame: string,
    crop: RasterCrop,
    priority: 'foreground' | 'background',
    handlesOut: CancellableLoad[],
    isCurrent: () => boolean
  ): Promise<PrecipField | null> {
    const buildId = build.manifest.buildId;
    const cacheKey = `${buildId}:${frame}:${crop.zoom}:${crop.left}:${crop.top}:${crop.right}:${crop.bottom}`;
    const existing = this.fieldCache.get(cacheKey);
    if (existing) {
      this.touch(cacheKey, existing);
      return existing;
    }
    if (this.fields) {
      const numeric = await this.decodeNumeric(this.fields, build, frame, crop, cacheKey, priority, handlesOut, isCurrent);
      if (numeric !== 'unavailable') return numeric;
    }
    const template = build.templates['precip-rate'];
    if (!template) return null;

    const protocol = this.protocol;
    protocol.setBuildExpiry(buildId, build.expiresAtMs);

    const settled = await Promise.allSettled(crop.tiles.map(async tile => {
      const url = frameTileUrl(template, frame)
        .replaceAll('{z}', String(tile.z))
        .replaceAll('{x}', String(tile.canonicalX))
        .replaceAll('{y}', String(tile.y));
      let data: ArrayBuffer;
      let release: (() => void) | undefined;
      if (typeof protocol.requestTile === 'function') {
        const handle = protocol.requestTile(url, { priority });
        handlesOut.push(handle);
        const res = await handle.response;
        data = res.data;
        release = res.release;
      } else {
        const res = await protocol.load({ url }, new AbortController());
        data = res.data;
      }
      try {
        if (!isCurrent() || data.byteLength <= 48) return null;
        const bmp = await createImageBitmap(new Blob([data], { type: 'image/webp' }));
        return { tile, bmp };
      } finally {
        release?.();
      }
    }));
    const tileBitmaps = settled.map(result => result.status === 'fulfilled' ? result.value : null);
    try {
      if (!isCurrent() || settled.some(result => result.status === 'rejected')) return null;
      const scaleX = RAIN_FIELD_SIZE / crop.width;
      const scaleY = RAIN_FIELD_SIZE / crop.height;
      const ctx = this.decodeCanvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.clearRect(0, 0, RAIN_FIELD_SIZE, RAIN_FIELD_SIZE);
      for (const item of tileBitmaps) {
        if (!item) continue;
        ctx.drawImage(
          item.bmp,
          item.tile.drawX * scaleX,
          item.tile.drawY * scaleY,
          RASTER_TILE_SIZE * scaleX,
          RASTER_TILE_SIZE * scaleY
        );
      }

      const pixels = ctx.getImageData(0, 0, RAIN_FIELD_SIZE, RAIN_FIELD_SIZE).data;
      const field = decodePrecipRgbaToField(pixels, RAIN_FIELD_SIZE, RAIN_FIELD_SIZE, cropBounds(crop), cacheKey);

      this.retain(cacheKey, field, priority);
      return field;
    } catch {
      return null;
    } finally {
      // Settled, so no sibling can finish later: every bitmap this decode made closes here.
      for (const item of tileBitmaps) item?.bmp.close();
    }
  }

  /** Rain from the build's numeric `precip-rate` field; `'unavailable'` when the build does not publish one. */
  private async decodeNumeric(fields: FieldMapSource, build: PinnedBuild, frame: string, crop: RasterCrop, cacheKey: string, priority: 'foreground' | 'background', handlesOut: CancellableLoad[], isCurrent: () => boolean): Promise<PrecipField | null | 'unavailable'> {
    const grid = build.manifest.surfaces?.find(surface => surface.kind === 'native')?.grid;
    if (!grid || !build.manifest.mapData) return 'unavailable';
    const bounds = cropBounds(crop), midLat = (bounds.south + bounds.north) / 2;
    const span = bounds.east - bounds.west, controller = new AbortController();
    handlesOut.push({ cancel: () => controller.abort() });
    const request: [number, number, number, number] = span >= 359.5 ? [-180, bounds.south, 180, bounds.north] : [normalizeLon(bounds.west), bounds.south, normalizeLon(bounds.east), bounds.north];
    const metresPerPixel = span * METRES_PER_DEGREE * Math.cos(midLat * Math.PI / 180) / RAIN_FIELD_SIZE;
    let mosaic: FieldMosaic | 'unavailable';
    try { mosaic = await fields.load({ build, frame, layer: 'precip-rate', bounds: request, metresPerPixel, priority, signal: controller.signal }); }
    // A refused lease or a failed chunk read leaves the image tiles to try; a cancelled load wants nothing.
    catch { return controller.signal.aborted || !isCurrent() ? null : 'unavailable'; }
    if (mosaic === 'unavailable') return 'unavailable';
    try {
      if (!isCurrent()) return null;
      let geometry = this.geometries.get(grid);
      if (!geometry) { geometry = prepareGridGeometry(grid); this.geometries.set(grid, geometry); }
      const field = precipFieldFromRates(ratesFromMosaic(mosaic, grid, geometry, bounds, RAIN_FIELD_SIZE, RAIN_FIELD_SIZE), RAIN_FIELD_SIZE, RAIN_FIELD_SIZE, bounds, cacheKey);
      this.retain(cacheKey, field, priority);
      return field;
    } finally { mosaic.release(); }
  }

  /** Drops every retained field and its budget lease; tiles cached by the protocol stay charged to the budget. */
  release(): void {
    for (const key of [...this.fieldCache.keys()]) this.evict(key);
  }

  dispose(): void {
    this.protocol.dispose();
    this.fields?.dispose();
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
