import type { ImageSource, Map as MapLibreMap } from 'maplibre-gl';
import { clampOpacity, previewRasterLayer, type PreparationBudget } from '@av/client';
import type { ChannelStyles, CloudStyleId } from '../../themes/theme';
import { BudgetedBitmapCache } from './bitmap-cache';
import { contourLines, type GeoPt } from '@av/client/contours';
import { cloudContourOpacity, CLOUD_CONTOUR_STROKE as STROKE } from './cloud-contour-style';
import {
  CLOUD_RASTER_ID,
  cloudRasterBeforeId,
  removeStyle,
  weatherContourBeforeId
} from './sky-layer-order';
import { SKY_COVER_TIERS } from '@av/contracts/layers';
import { CoverTexels, type CloudCover } from './cloud-cover';
import { cloudFraction, type SynopticField } from './synoptic-sampler';

/** Total cloud cover contours, the same in every theme; themes only restyle them. */
export const CLOUD_CONTOUR_LEVELS = [
  { tier: 'broken', percent: SKY_COVER_TIERS.broken },
  { tier: 'overcast', percent: SKY_COVER_TIERS.overcast }
] as const;
import { invMercY, mercY } from '../map/mercator';
import { lruSet } from '../../platform/lru';
import { messageTasks } from '../../platform/message-tasks';

type Coordinates = [[number, number], [number, number], [number, number], [number, number]];
interface GeoJsonSourceLike {
  setData?: (data: unknown) => void;
}

const CLOUD_SOURCE_ID = CLOUD_RASTER_ID;
const CLOUD_CONTOUR_SOURCE_ID = 'av-cloud-contours';
const CLOUD_CONTOUR_HALO_ID = 'av-cloud-contours-halo';
const CLOUD_CONTOUR_BROKEN_ID = 'av-cloud-contours-broken';
const CLOUD_CONTOUR_OVERCAST_ID = 'av-cloud-contours-overcast';

export const CLOUD_CANVAS_W = 352;
const CLOUD_CANVAS_H = 256;
const CONTOUR_GRID_W = 56;
const CONTOUR_GRID_H = 40;
const MAX_IMAGE_CACHE = 48;
const MAX_CONTOUR_CACHE = 64;
const DEG = Math.PI / 180;

const NOISE_SIZE = 256;
const NOISE_MASK = NOISE_SIZE - 1;
let fbmLut: Float32Array | null = null;

function intHash2(x: number, y: number): number {
  let h = (Math.imul(x & 255, 374761393) + Math.imul(y & 255, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) * (1 / 4294967296);
}

function periodicNoise(px: number, py: number, period: number): number {
  const x0 = Math.floor(px), y0 = Math.floor(py);
  const fx = px - x0, fy = py - y0;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy);
  const ix0 = ((x0 % period) + period) % period;
  const iy0 = ((y0 % period) + period) % period;
  const ix1 = (ix0 + 1) % period;
  const iy1 = (iy0 + 1) % period;
  const a = intHash2(ix0, iy0), b = intHash2(ix1, iy0);
  const c = intHash2(ix0, iy1), d = intHash2(ix1, iy1);
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function getBillowLut(): Float32Array {
  if (fbmLut) return fbmLut;
  const lut = new Float32Array(NOISE_SIZE * NOISE_SIZE);
  for (let y = 0; y < NOISE_SIZE; y++) {
    const ny = y / NOISE_SIZE;
    for (let x = 0; x < NOISE_SIZE; x++) {
      const nx = x / NOISE_SIZE;
      const n1 = periodicNoise(nx * 10, ny * 10, 10);
      const n2 = periodicNoise(nx * 20 + 3.7, ny * 20 + 6.1, 20);
      const n3 = periodicNoise(nx * 40 + 9.2, ny * 40 + 1.9, 40);
      const raw = 0.56 * n1 + 0.30 * n2 + 0.14 * n3;
      lut[y * NOISE_SIZE + x] = Math.min(1, Math.max(0, raw));
    }
  }
  fbmLut = lut;
  return lut;
}

function sampleBillowBilinear(lut: Float32Array, fx: number, fy: number): number {
  const x0 = Math.floor(fx), y0 = Math.floor(fy);
  const tx = fx - x0, ty = fy - y0;
  const ix0 = x0 & NOISE_MASK, iy0 = y0 & NOISE_MASK;
  const ix1 = (ix0 + 1) & NOISE_MASK, iy1 = (iy0 + 1) & NOISE_MASK;
  const a = lut[(iy0 << 8) | ix0]!, b = lut[(iy0 << 8) | ix1]!;
  const c = lut[(iy1 << 8) | ix0]!, d = lut[(iy1 << 8) | ix1]!;
  return (a * (1 - tx) + b * tx) * (1 - ty) + (c * (1 - tx) + d * tx) * ty;
}

function sampleGridSmooth(grid: Float32Array, cols: number, rows: number, u: number, v: number, strict = false): number {
  const gx = Math.max(0, Math.min(cols - 1, u * (cols - 1)));
  const gy = Math.max(0, Math.min(rows - 1, v * (rows - 1)));
  const x0 = gx | 0, y0 = gy | 0;
  const x1 = x0 + 1 < cols ? x0 + 1 : x0;
  const y1 = y0 + 1 < rows ? y0 + 1 : y0;
  const fx = gx - x0, fy = gy - y0;
  const sx = fx * fx * (3 - 2 * fx), sy = fy * fy * (3 - 2 * fy);
  const v00 = grid[y0 * cols + x0]!, v10 = grid[y0 * cols + x1]!;
  const v01 = grid[y1 * cols + x0]!, v11 = grid[y1 * cols + x1]!;
  if (Number.isFinite(v00) && Number.isFinite(v10) && Number.isFinite(v01) && Number.isFinite(v11)) {
    return (v00 * (1 - sx) + v10 * sx) * (1 - sy) + (v01 * (1 - sx) + v11 * sx) * sy;
  }
  if (strict) return Number.NaN;
  const w00 = (1 - sx) * (1 - sy), w10 = sx * (1 - sy), w01 = (1 - sx) * sy, w11 = sx * sy;
  let sum = 0, wSum = 0;
  if (Number.isFinite(v00)) { sum += v00 * w00; wSum += w00; }
  if (Number.isFinite(v10)) { sum += v10 * w10; wSum += w10; }
  if (Number.isFinite(v01)) { sum += v01 * w01; wSum += w01; }
  if (Number.isFinite(v11)) { sum += v11 * w11; wSum += w11; }
  return wSum > 0 ? sum / wSum : Number.NaN;
}

function higherTier(cell: number): boolean {
  const mean = cell & 255, peak = (cell >> 8) & 255;
  return mean < SKY_COVER_TIERS.broken && peak >= SKY_COVER_TIERS.broken ||
    mean < SKY_COVER_TIERS.overcast && peak >= SKY_COVER_TIERS.overcast;
}

interface CoverRequest {
  signal: AbortSignal;
  expiresAtMs: number;
  /** A pan's settle: start in a task of its own, after the work that settled the map, and keep slices short. */
  afterMove?: boolean;
}

/**
 * Longest batch of rows, ms. Each yield can cost a whole frame, so a Clock step paints in one task where it fits
 * below the long-task line, showing with the other layers. A pan's settle keeps the map smooth instead (#2475).
 */
const SLICE_MS = { step: 40, move: 6 };

function finish<T>(work: Generator<void, T>): T {
  for (;;) {
    const next = work.next();
    if (next.done) return next.value;
  }
}

/** Give input and rendering a turn between batches of rows. A cache hit finishes on the first step. */
async function paintInSlices(work: Generator<void>, { signal, expiresAtMs, afterMove = false }: CoverRequest): Promise<void> {
  const slice = afterMove ? SLICE_MS.move : SLICE_MS.step;
  let tasks: ReturnType<typeof messageTasks> | undefined;
  try {
    for (;;) {
      signal.throwIfAborted();
      if (Date.now() >= expiresAtMs) throw new Error('Expired cloud cover');
      // After a pan, start a miss in its own task, after the work that settled the map.
      const until = tasks || !afterMove ? performance.now() + slice : 0;
      do {
        if (work.next().done) return;
      } while (performance.now() < until);
      tasks ??= messageTasks();
      await new Promise<void>(tasks.post);
    }
  } finally {
    tasks?.close();
  }
}

/** Synchronous reference for byte comparisons with sliced cloud paints. @internal */
export function renderSmoothCloudRgba(...args: Parameters<typeof cloudRows>): void {
  finish(cloudRows(...args));
}

function* cloudRows(
  field: SynopticField | CloudCover,
  style: CloudStyleId,
  darkChrome: boolean,
  outData: Uint8ClampedArray,
  w: number,
  h: number,
  texels?: CoverTexels
): Generator<void, void> {
  const lut = getBillowLut();
  const cover = 'sample' in field ? field : null;
  const [readTotal, readLow] = cover && texels ? texels.readers(cover, 'paint', w, h) : [];
  const synoptic = 'sample' in field ? null : field;
  const cols = synoptic ? synoptic.cols : 0, rows = synoptic ? synoptic.rows : 0;
  const totalGrid = synoptic?.total, lowGrid = synoptic?.low;
  const west = field.west, north = field.north;
  const yNorth = mercY(north), ySouth = mercY(field.south);
  const ySpan = yNorth - ySouth;
  const invW = 1 / (w - 1), invH = 1 / (h - 1);
  const invSpanLat = 1 / Math.max(1e-5, north - field.south);
  const spanLon = Math.max(0.04, field.east - west);
  const freq = Math.max(2.2, Math.min(48, 22 / Math.sqrt(spanLon)));
  const isIr = style === 'satellite-ir';
  const isNeph = style === 'nephanalysis';
  const ink = darkChrome ? 250 : 44;
  const nephLum = darkChrome ? 212 : 54;
  const nephScale = darkChrome ? 62 : 52;

  for (let py = 0; py < h; py++) {
    if (py % 4 === 0) yield;
    const my = yNorth - py * invH * ySpan;
    const lat = invMercY(my);
    const v = (north - lat) * invSpanLat;
    const nfy = lat * freq;
    const freqCosLat = freq * Math.max(0.35, Math.cos(lat * DEG));
    const rowOff = py * w * 4;

    for (let px = 0; px < w; px++) {
      const off = rowOff + (px << 2);
      const u = px * invW;
      const lon = west + u * spanLon;
      const packed = readTotal ? readTotal(py * w + px, lat, lon) : cover ? cover.sample(lat, lon) : 0;
      const tot = cover ? (packed ? (packed & 255) / 100 : NaN) : sampleGridSmooth(totalGrid!, cols, rows, u, v);
      if (!Number.isFinite(tot)) {
        outData[off + 3] = 0;
        continue;
      }
      // Texture only: unknown low cloud draws as a typical low share of total cloud.
      const lower = readLow ? readLow(py * w + px, lat, lon) : cover ? cover.sample(lat, lon, true) : 0;
      const sampledLow = cover ? (lower ? (lower & 255) / 100 : NaN) : sampleGridSmooth(lowGrid!, cols, rows, u, v);
      const support = packed ? (packed >> 16) / 63 : 1;
      if ((px + py * 3) % 5 === 0 && (higherTier(packed) || higherTier(lower))) {
        outData[off] = outData[off + 1] = outData[off + 2] = ink;
        outData[off + 3] = 170 * Math.sqrt(support);
        continue;
      }
      const lo = Number.isFinite(sampledLow) ? sampledLow : tot * 0.55;
      const highOnly = Math.max(0, tot - lo);
      // Soaring-weighted optical depth for BL modes; satellite-ir weights upper cold decks directly.
      const opticalCover = isIr
        ? Math.min(1, lo * 0.88 + highOnly * 0.92)
        : Math.min(1, lo + highOnly * 0.42);

      if (opticalCover <= 0.12 && tot <= 0.18) {
        outData[off + 3] = 0;
        continue;
      }

      const nfx = lon * freqCosLat;
      const billow = sampleBillowBilinear(lut, nfx, nfy);
      const billowNW = sampleBillowBilinear(lut, nfx - 0.55, nfy + 0.55);
      const sunRelief = Math.max(-1, Math.min(1, (billow - billowNW) * 2.8));

      const puffMask = Math.max(
        0,
        Math.min(1, (opticalCover - 0.11) * 1.30 + (billow - 0.47) * 0.28 * (1 - opticalCover * 0.45))
      );
      if (puffMask <= 0.02) {
        outData[off + 3] = 0;
        continue;
      }

      if (isNeph) {
        outData[off] = nephLum;
        outData[off + 1] = nephLum + 4;
        outData[off + 2] = nephLum + 10;
        outData[off + 3] = support * Math.round(Math.max(0, opticalCover - 0.22) * nephScale);
        continue;
      }

      if (isIr) {
        const upperShare = tot > 0.05 ? Math.min(1, highOnly / Math.max(0.20, tot * 0.75)) : 0;
        const warmBase = 136 + 24 * billow + 12 * sunRelief;
        const coldTop = 224 + 20 * billow + 10 * sunRelief;
        const lum = Math.min(252, Math.max(124, Math.round(warmBase * (1 - upperShare) + coldTop * upperShare)));
        const coolTint = Math.round(3 + 3 * upperShare);
        outData[off] = Math.max(0, lum - coolTint);
        outData[off + 1] = lum;
        outData[off + 2] = Math.min(255, lum + coolTint + 1);
        const alphaCap = lo < 0.22 ? 80 : 136;
        outData[off + 3] = support * Math.min(alphaCap, Math.round(Math.pow(puffMask, 0.88) * (lo < 0.22 ? 86 : 134)));
        continue;
      }

      const lowOvercast = Math.max(0, (lo - 0.56) / 0.34);
      const deepMultiLayer = Math.max(0, (opticalCover - 0.70) / 0.28) * (lo > 0.28 ? 1 : 0.35);
      const overcastBlend = Math.min(1, Math.max(lowOvercast, deepMultiLayer));

      const cuLit = 245 + 10 * sunRelief;
      const odShade = 66 + 32 * billow + 13 * sunRelief;
      const lum = Math.round(cuLit * (1 - overcastBlend) + odShade * overcastBlend);
      outData[off] = lum;
      outData[off + 1] = Math.min(255, lum + 2);
      outData[off + 2] = Math.min(255, lum + 5);

      const cirrusCap = lo < 0.20 ? 54 : 134;
      const baseAlpha = puffMask * (68 + 64 * overcastBlend);
      outData[off + 3] = support * Math.min(cirrusCap, Math.round(baseAlpha));
    }
  }
}

type CloudContourGeoJson = {
  readonly type: 'FeatureCollection';
  readonly features: Array<{
    readonly type: 'Feature';
    readonly properties: { readonly tier: 'broken' | 'overcast' };
    readonly geometry: { readonly type: 'LineString'; readonly coordinates: GeoPt[] };
  }>;
};

/** Synchronous reference for contour and coverage tests. @internal */
export function buildCloudContourGeoJson(field: SynopticField | CloudCover, texels?: CoverTexels): CloudContourGeoJson {
  return finish(contourRows(field, texels));
}

function* contourRows(field: SynopticField | CloudCover, texels?: CoverTexels): Generator<void, CloudContourGeoJson> {
  const features: CloudContourGeoJson['features'] = [];

  if (!field.hasClouds) return { type: 'FeatureCollection' as const, features };

  const cover = 'sample' in field ? field : null;
  const synoptic = 'sample' in field ? null : field;
  const cols = synoptic ? synoptic.cols : 0, rows = synoptic ? synoptic.rows : 0;
  const totalGrid = synoptic?.total;
  const width = cover ? CLOUD_CANVAS_W / 2 : CONTOUR_GRID_W;
  const height = cover ? CLOUD_CANVAS_H / 2 : CONTOUR_GRID_H;
  const grid = new Float32Array(width * height);
  const [read] = cover && texels ? texels.readers(cover, 'contour', width, height, false) : [];
  const west = field.west, north = field.north, spanLon = field.east - west;
  const yNorth = mercY(north), ySouth = mercY(field.south);
  const ySpan = yNorth - ySouth;
  const invW = 1 / (width - 1), invH = 1 / (height - 1);
  const invSpanLat = 1 / Math.max(1e-5, north - field.south);

  let maxCover = 0;
  for (let y = 0; y < height; y++) {
    if (y % 8 === 0) yield;
    const my = yNorth - y * invH * ySpan;
    const lat = invMercY(my);
    const v = (north - lat) * invSpanLat;
    const rowOff = y * width;
    for (let x = 0; x < width; x++) {
      const u = x * invW;
      let c: number;
      if (cover) {
        const value = read ? read(rowOff + x, lat, west + u * spanLon) : cover.sample(lat, west + u * spanLon);
        c = value ? (value & 255) / 100 : NaN;
      } else {
        c = sampleGridSmooth(totalGrid!, cols, rows, u, v, true);
      }
      grid[rowOff + x] = c;
      if (c > maxCover) maxCover = c;
    }
  }

  const toGeo = (gx: number, gy: number): GeoPt => {
    const lon = west + gx * invW * spanLon;
    const my = yNorth - gy * invH * ySpan;
    return [lon, invMercY(my)];
  };

  for (const { tier, percent } of CLOUD_CONTOUR_LEVELS) {
    const threshold = cloudFraction(percent);
    if (maxCover < threshold) continue;
    yield;
    for (const coordinates of contourLines(grid, width, height, threshold, toGeo, { minVertices: 4 })) {
      features.push({
        type: 'Feature',
        properties: { tier },
        geometry: { type: 'LineString', coordinates }
      });
    }
  }
  return { type: 'FeatureCollection' as const, features };
}

/**
 * Dedicated Cloud Cover renderer combining smooth zoom-adaptive billowy cloud/shadow images
 * with razor-sharp WebGL vector nephanalysis/overcast contours placed strictly below map labels.
 */
export class CloudLayerController {
  private readonly images: BudgetedBitmapCache<{ image: ImageData; coordinates: Coordinates }>;
  private readonly contours = new Map<string, CloudContourGeoJson>();
  private shownBitmapKey = '';
  private shownContourKey = '';
  private lastStyleKey = '';
  /** Over a Field the veil draws lighter (`skyOverField`). */
  private fade = 1;

  private readonly texels: CoverTexels;
  private sampling = 0;

  constructor(private readonly map: MapLibreMap, private readonly supported: boolean, budget?: PreparationBudget) {
    this.images = new BudgetedBitmapCache(MAX_IMAGE_CACHE, 'sky-cloud-bitmap', budget);
    this.texels = new CoverTexels(budget);
  }

  paint(field: SynopticField | CloudCover, styles: ChannelStyles, opacity: number, visible: boolean, request?: CoverRequest): void | Promise<void> {
    const work = this.draw(field, styles, opacity, visible);
    if (!request) return finish(work);
    this.sampling++;
    return paintInSlices(work, request).finally(() => { this.sampling--; });
  }

  private *draw(field: SynopticField | CloudCover, styles: ChannelStyles, opacity: number, visible: boolean): Generator<void, void> {
    // Texel tables serve the numeric cover only.
    if (!('sample' in field)) this.texels.release();
    if (!this.supported || !field.hasClouds) {
      this.syncVisibilityAndStyle(styles, opacity, false);
      return;
    }
    const bmpKey = `${field.id}:${styles.cloudStyle}:${styles.darkChrome ? 'd' : 'l'}`;
    const geo = this.contours.get(field.id) ?? (yield* contourRows(field, this.texels));
    // Hold a cached image only for the final upload. Its lease may be reclaimed between contour batches.
    let entry = this.images.get(bmpKey);
    if (!entry) {
      const image = new ImageData(CLOUD_CANVAS_W, CLOUD_CANVAS_H);
      yield* cloudRows(field, styles.cloudStyle, styles.darkChrome, image.data, CLOUD_CANVAS_W, CLOUD_CANVAS_H, this.texels);
      const coordinates: Coordinates = [[field.west, field.north], [field.east, field.north], [field.east, field.south], [field.west, field.south]];
      entry = { image, coordinates };
      this.images.set(bmpKey, entry, this.shownBitmapKey);
    }
    lruSet(this.contours, field.id, geo, MAX_CONTOUR_CACHE);

    if (!this.map.getSource(CLOUD_SOURCE_ID)) {
      this.shownBitmapKey = '';
      this.lastStyleKey = '';
      this.map.addSource(CLOUD_SOURCE_ID, { type: 'image', coordinates: entry.coordinates });
      const layer = previewRasterLayer(this.effectiveOpacity(opacity, visible));
      this.map.addLayer(
        { ...layer, id: CLOUD_SOURCE_ID, source: CLOUD_SOURCE_ID, paint: { ...layer.paint, 'raster-opacity-transition': { duration: 0, delay: 0 } } },
        cloudRasterBeforeId(this.map)
      );
    }
    if (this.shownBitmapKey !== bmpKey) {
      this.map.getSource<ImageSource>(CLOUD_SOURCE_ID)?.updateImage({ image: entry.image, coordinates: entry.coordinates });
      this.shownBitmapKey = bmpKey;
    }

    this.paintContours(field.id, geo, styles, visible);
    this.syncVisibilityAndStyle(styles, opacity, visible);
  }

  syncVisibilityAndStyle(styles: ChannelStyles, opacity: number, visible: boolean): void {
    const effOpacity = this.effectiveOpacity(opacity, visible);
    const cc = styles.cloudContours;
    const hasRaster = Boolean(this.map.getLayer(CLOUD_SOURCE_ID));
    const hasContours = Boolean(this.map.getLayer(CLOUD_CONTOUR_HALO_ID));
    const sig = `${hasRaster}:${hasContours}:${visible}:${effOpacity.toFixed(3)}:${styles.cloudStyle}:${cc.haloColor}:${cc.brokenColor}:${cc.overcastColor}`;
    if (sig === this.lastStyleKey) return;
    this.lastStyleKey = sig;

    if (hasRaster) {
      this.map.setPaintProperty(CLOUD_SOURCE_ID, 'raster-opacity', effOpacity);
    }
    const vis = visible ? 'visible' : 'none';
    for (const id of [CLOUD_CONTOUR_HALO_ID, CLOUD_CONTOUR_BROKEN_ID, CLOUD_CONTOUR_OVERCAST_ID]) {
      if (this.map.getLayer(id)) this.map.setLayoutProperty(id, 'visibility', vis);
    }
    if (hasContours) {
      this.map.setPaintProperty(CLOUD_CONTOUR_HALO_ID, 'line-color', cc.haloColor);
      this.map.setPaintProperty(CLOUD_CONTOUR_HALO_ID, 'line-opacity', cloudContourOpacity(styles.cloudStyle).halo);
    }
    if (this.map.getLayer(CLOUD_CONTOUR_BROKEN_ID)) {
      this.map.setPaintProperty(CLOUD_CONTOUR_BROKEN_ID, 'line-color', cc.brokenColor);
    }
    if (this.map.getLayer(CLOUD_CONTOUR_OVERCAST_ID)) {
      this.map.setPaintProperty(CLOUD_CONTOUR_OVERCAST_ID, 'line-color', cc.overcastColor);
      this.map.setPaintProperty(CLOUD_CONTOUR_OVERCAST_ID, 'line-opacity', cloudContourOpacity(styles.cloudStyle).overcast);
    }
  }

  /**
   * Evicts offscreen cached cloud bitmaps to free at least `requiredBytes`, keeping the shown bitmap, then the view's
   * texel tables when that is enough.
   */
  relievePressure(requiredBytes = 1): number {
    const freed = this.images.relievePressure(requiredBytes, this.shownBitmapKey);
    // A suspended row reader still holds its table.
    return this.sampling || freed >= requiredBytes || freed + this.texels.bytes < requiredBytes ? freed : freed + this.texels.release();
  }

  clear(): void {
    removeStyle(this.map, [CLOUD_CONTOUR_OVERCAST_ID, CLOUD_CONTOUR_BROKEN_ID, CLOUD_CONTOUR_HALO_ID, CLOUD_SOURCE_ID], [CLOUD_CONTOUR_SOURCE_ID, CLOUD_SOURCE_ID]);
    this.shownBitmapKey = '';
    this.shownContourKey = '';
    this.lastStyleKey = '';
    this.images.clear();
    this.contours.clear();
    this.texels.release();
  }

  setFade(fade: number): void { this.fade = fade; }

  private effectiveOpacity(opacity: number, visible: boolean): number {
    if (!visible) return 0;
    return clampOpacity((0.56 + opacity * 0.44) * this.fade);
  }

  private paintContours(contourKey: string, geo: CloudContourGeoJson, styles: ChannelStyles, visible: boolean): void {
    const src = this.map.getSource(CLOUD_CONTOUR_SOURCE_ID) as GeoJsonSourceLike | undefined;
    if (src?.setData) {
      if (this.shownContourKey !== contourKey) {
        src.setData(geo);
        this.shownContourKey = contourKey;
      }
      return;
    }

    const cc = styles.cloudContours;
    const vis = visible ? 'visible' : 'none';
    const beforeId = weatherContourBeforeId(this.map);
    this.lastStyleKey = '';
    this.shownContourKey = contourKey;

    this.map.addSource(CLOUD_CONTOUR_SOURCE_ID, { type: 'geojson', data: geo });
    this.map.addLayer({
      id: CLOUD_CONTOUR_HALO_ID,
      type: 'line',
      source: CLOUD_CONTOUR_SOURCE_ID,
      layout: { 'line-cap': 'round', 'line-join': 'round', visibility: vis },
      paint: {
        'line-color': cc.haloColor,
        'line-width': ['case', ['==', ['get', 'tier'], 'overcast'], STROKE.overcast.halo, STROKE.broken.halo],
        'line-opacity': cloudContourOpacity(styles.cloudStyle).halo
      }
    }, beforeId);
    this.map.addLayer({
      id: CLOUD_CONTOUR_BROKEN_ID,
      type: 'line',
      source: CLOUD_CONTOUR_SOURCE_ID,
      filter: ['==', ['get', 'tier'], 'broken'],
      layout: { 'line-cap': 'round', 'line-join': 'round', visibility: vis },
      paint: {
        'line-color': cc.brokenColor,
        'line-width': STROKE.broken.width,
        'line-dasharray': [...STROKE.broken.dash]
      }
    }, beforeId);
    this.map.addLayer({
      id: CLOUD_CONTOUR_OVERCAST_ID,
      type: 'line',
      source: CLOUD_CONTOUR_SOURCE_ID,
      filter: ['==', ['get', 'tier'], 'overcast'],
      layout: { 'line-cap': 'round', 'line-join': 'round', visibility: vis },
      paint: {
        'line-color': cc.overcastColor,
        'line-width': STROKE.overcast.width,
        'line-dasharray': [...STROKE.overcast.dash]
      }
    }, beforeId);
  }
}
