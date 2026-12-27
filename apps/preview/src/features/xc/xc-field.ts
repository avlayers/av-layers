/**
 * Zero-PNG `Uint32Array` -> `ImageData` WebGL renderer for precomputed 4-polar `XcTile`s (`0/0/0` overview + `5/x/y` detail):
 * - Web Mercator row sampling matching MapLibre `ImageSource` projection across regional and global views.
 * - Progressive coarse-to-fine compositing bounded to 6 detail tiles under `PreparationBudget`, with 30 s `not-ready` retry.
 * - `0` HTTP requests when scrubbing hours or switching `Open / Triangle`, `From hour / Day peak`, or `Club / Sport / Comp / HG`.
 */
import type { ImageSource, Map as MapLibreMap } from 'maplibre-gl';
import { computed, effect, untracked, type ReadonlySignal } from '@preact/signals';
import {
  ApiError, localMs, nextDay, zoneClock, zoneDateKey,
  type ForecastRequestHandle, type ForecastRequestSpec, type PinnedBuild, type PreparationBudget, type PreparationLease
} from '@av/client';
import { fetchXcTile } from '@av/client/xc';
import { boundsOverlap, withinGeographicBounds, type GeographicBounds } from '@av/contracts/geometry';
import {
  decodeXcBearing, decodeXcKm, XC_CELL_COVERED, XC_CELL_LAND, XC_DETAIL_ZOOM,
  XC_FRAME_DAYLIGHT, XC_FRAME_HAZARD, XC_FRAME_UNAVAILABLE, XC_OVERVIEW_ZOOM,
  xcTileAddr, xcTileBounds, type XcPolarId, type XcTile
} from '@av/contracts/xc-file';
import type { XcShapeMode, XcWindowMode } from '@av/contracts/xc-route';
import { online } from '../../platform/network';
import { traceMark } from '../../platform/trace';
import { invMercY, lonNear, mercY } from '../map/mercator';
import { onSettle } from '../map/settle';
import { cameraBounds } from '../map/viewport-policy';
import { removeStyle, ridgeBeforeId } from '../sky/sky-layer-order';
import { sampleXcRgba, XC_MIN_KM, type XcDisplay, type XcFailureState, type XcReading } from './xc-status';

const SOURCE_ID = 'av-xc-distance';
const DETAIL_VIEW_MIN_ZOOM = 5.6;
const MAX_CACHED_DETAIL_TILES = 6;
const NOT_READY_RETRY_MS = 30_000;
const SPRITE_SIDE = 15;
const SPRITE_HALF = SPRITE_SIDE >> 1;

const XC_LUT_SIZE = 1024;
const XC_RGBA32_LUT = (() => {
  const bytes = new Uint8Array(XC_LUT_SIZE * 4);
  for (let i = 0; i < XC_LUT_SIZE; i++) bytes.set(sampleXcRgba(i * 0.25), i * 4);
  return new Uint32Array(bytes.buffer);
})();
const pack32 = (r: number, g: number, b: number, a: number) => new Uint32Array(new Uint8Array([r, g, b, a]).buffer)[0]!;
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const XC_HAZARD_CORE_32 = pack32(220, 38, 38, 224), XC_HAZARD_HALO_32 = pack32(255, 255, 255, 175);
const GLYPH_HALO_32 = pack32(15, 23, 42, 185), GLYPH_CORE_32 = pack32(255, 255, 255, 242);

const CHEVRON_SPRITES: readonly Uint8Array[] = Array.from({ length: 16 }, (_, dir) => {
  const mask = new Uint8Array(SPRITE_SIDE * SPRITE_SIDE);
  const rad = (dir * Math.PI) / 8, cos = Math.cos(rad), sin = Math.sin(rad);
  for (let sy = 0; sy < SPRITE_SIDE; sy++) {
    for (let sx = 0; sx < SPRITE_SIDE; sx++) {
      const dx = sx - SPRITE_HALF, dy = sy - SPRITE_HALF;
      const lx = Math.abs(dx * cos + dy * sin), ly = -dx * sin + dy * cos;
      const dStem = Math.hypot(lx, ly - clamp(ly, -5.5, 5.2));
      const tArm = clamp(((lx * 3.7 + (ly + 5.5) * 4) / 29.69), 0, 1);
      const d = Math.min(dStem, Math.hypot(lx - 3.7 * tArm, ly + 5.5 - 4 * tArm));
      mask[sy * SPRITE_SIDE + sx] = d <= 0.95 ? 2 : d <= 2.05 ? 1 : 0;
    }
  }
  return mask;
});

interface PreparedTile {
  readonly tile: XcTile;
  readonly frameToActive: ReadonlyMap<string, number>;
  readonly frameValidMs: Float64Array;
  readonly bytes: number;
  lastDayKey: string;
  lastDayIndices: Int32Array;
}

function prepareTile(tile: XcTile, build: PinnedBuild): PreparedTile {
  const frameToActive = new Map(tile.activeFrames.flatMap((f, a) => (tile.frames[f] !== undefined ? [[tile.frames[f]!, a] as const] : [])));
  const msById = new Map(build.manifest.frames.map(f => [f.id, Date.parse(f.validTime)]));
  const frameValidMs = Float64Array.from(tile.activeFrames, f => msById.get(tile.frames[f]!) ?? 0);
  const bytes = tile.cellFlags.byteLength + tile.frameFlags.byteLength * (1 + tile.polars.length * (tile.dirCodes ? 3 : 2)) + 1024;
  return { tile, frameToActive, frameValidMs, bytes, lastDayKey: '', lastDayIndices: new Int32Array(0) };
}

function activeDayIndices(prep: PreparedTile, [dayStart, dayEnd]: readonly [number, number]): Int32Array {
  const key = `${dayStart}:${dayEnd}`;
  if (prep.lastDayKey !== key) {
    const list: number[] = [];
    prep.frameValidMs.forEach((ms, a) => { if (ms >= dayStart && ms < dayEnd) list.push(a); });
    prep.lastDayKey = key;
    prep.lastDayIndices = Int32Array.from(list);
  }
  return prep.lastDayIndices;
}

function dayWindowMs(refMs: number, tz: string): readonly [number, number] {
  const d = zoneDateKey(refMs, tz);
  return d ? [localMs(d, 0, tz), localMs(nextDay(d), 0, tz)] : [refMs - 43_200_000, refMs + 43_200_000];
}

interface MutablePoint {
  status: 'valid' | 'water' | 'hazard' | 'unavailable' | 'outside';
  km: number;
  bearingDeg: number | null;
  peakMs: number | null;
}

const SCRATCH_PT: MutablePoint = { status: 'outside', km: 0, bearingDeg: null, peakMs: null };

/** Zero-allocation scalar hour evaluator: returns `>= 0` valid km, `-1` night, `-2` unavailable, `-3` hazard. */
function sampleTileHourKm(
  tile: XcTile,
  codes: Uint8Array,
  aIdx: number,
  c0: number,
  c1: number,
  r0: number,
  r1: number,
  tx: number,
  ty: number,
  near: number
): number {
  const { columns, cellFlags, frameFlags } = tile;
  const aOff = aIdx * columns * tile.rows;
  const nf = frameFlags[aOff + near]!;
  if ((nf & XC_FRAME_DAYLIGHT) === 0) return -1;
  if (nf & XC_FRAME_UNAVAILABLE) return -2;
  if (nf & XC_FRAME_HAZARD) return -3;

  const i00 = r0 * columns + c0, i10 = r0 * columns + c1, i01 = r1 * columns + c0, i11 = r1 * columns + c1;
  let wSum = 0, wTot = 0;
  const acc = (ci: number, w: number) => {
    if (w <= 0) return;
    const cf = cellFlags[ci]!;
    if ((cf & XC_CELL_COVERED) === 0) return;
    const ff = frameFlags[aOff + ci]!;
    if (ff & XC_FRAME_UNAVAILABLE) return;
    wTot += w;
    if ((cf & XC_CELL_LAND) !== 0 && (ff & XC_FRAME_HAZARD) === 0 && (ff & XC_FRAME_DAYLIGHT) !== 0) {
      wSum += w * decodeXcKm(codes[aOff + ci]!);
    }
  };
  acc(i00, (1 - tx) * (1 - ty));
  acc(i10, tx * (1 - ty));
  acc(i01, (1 - tx) * ty);
  acc(i11, tx * ty);
  return wTot <= 0 ? -2 : wSum / wTot;
}

/** Evaluates `(lat, lon)` into `out` without heap allocation; sets `needMeta = false` during raster pixel fills. */
function evalTileAt(
  prep: PreparedTile,
  lat: number,
  lon: number,
  frameId: string,
  dayBounds: readonly [number, number],
  shape: XcShapeMode,
  windowMode: XcWindowMode,
  polar: XcPolarId,
  needMeta: boolean,
  out: MutablePoint
): MutablePoint {
  out.km = 0; out.bearingDeg = null; out.peakMs = null;
  const { tile, frameToActive, frameValidMs } = prep;
  if (!withinGeographicBounds(lat, lon, tile.bounds)) { out.status = 'outside'; return out; }
  const [west, south, east, north] = tile.bounds;
  const { columns, rows, cellFlags } = tile;
  const lonSpan = east >= west ? east - west : 360 - west + east;
  const relLon = lon - west + (east < west && lon < west ? 360 : 0);
  const fx = lonSpan > 0 ? clamp((relLon / lonSpan) * (columns - 1), 0, columns - 1) : 0;
  const fy = north > south ? clamp(((north - lat) / (north - south)) * (rows - 1), 0, rows - 1) : 0;
  const c0 = fx | 0, c1 = Math.min(columns - 1, c0 + 1), tx = fx - c0;
  const r0 = fy | 0, r1 = Math.min(rows - 1, r0 + 1), ty = fy - r0;
  const near = (ty < 0.5 ? r0 : r1) * columns + (tx < 0.5 ? c0 : c1);

  const cf = cellFlags[near]!;
  if ((cf & XC_CELL_COVERED) === 0) { out.status = 'outside'; return out; }
  if ((cf & XC_CELL_LAND) === 0) { out.status = 'water'; return out; }

  const pIdx = tile.polars.indexOf(polar);
  if (pIdx < 0) { out.status = 'unavailable'; return out; }
  const codes = shape === 'triangle' ? tile.closedCodes[pIdx]! : tile.openCodes[pIdx]!;
  const dirPlane = needMeta ? tile.dirCodes?.[pIdx] : undefined;
  const cells = columns * rows;

  if (windowMode === 'day') {
    const dayIdx = needMeta ? activeDayIndices(prep, dayBounds) : prep.lastDayIndices;
    let validCnt = 0, hazCnt = 0, unavCnt = 0, bestKm = -1, bestAIdx = -1;
    for (let k = 0; k < dayIdx.length; k++) {
      const aIdx = dayIdx[k]!;
      const v = sampleTileHourKm(tile, codes, aIdx, c0, c1, r0, r1, tx, ty, near);
      if (v === -3) hazCnt++;
      else if (v === -2) unavCnt++;
      else if (v >= 0) { validCnt++; if (v > bestKm) { bestKm = v; bestAIdx = aIdx; } }
    }
    if (bestKm < XC_MIN_KM && (hazCnt > 0 || unavCnt > 0)) {
      out.status = hazCnt > 0 ? 'hazard' : 'unavailable';
      return out;
    }
    if (validCnt === 0 || (unavCnt > 0 && unavCnt >= validCnt)) {
      out.status = unavCnt > 0 ? 'unavailable' : hazCnt > 0 ? 'hazard' : 'valid';
      return out;
    }
    out.status = 'valid';
    out.km = Math.max(0, bestKm);
    if (needMeta && bestAIdx >= 0) {
      out.bearingDeg = dirPlane ? decodeXcBearing(dirPlane[bestAIdx * cells + near]!) : null;
      out.peakMs = bestKm > 0 ? frameValidMs[bestAIdx]! : null;
    }
    return out;
  }

  const aIdx = frameToActive.get(frameId);
  if (aIdx === undefined) { out.status = 'valid'; return out; }
  const v = sampleTileHourKm(tile, codes, aIdx, c0, c1, r0, r1, tx, ty, near);
  if (v === -2) { out.status = 'unavailable'; return out; }
  if (v === -3) { out.status = 'hazard'; return out; }
  out.status = 'valid';
  if (v >= 0) {
    out.km = v;
    if (dirPlane) out.bearingDeg = decodeXcBearing(dirPlane[aIdx * cells + near]!);
  }
  return out;
}

function paintViewportImage(
  viewBounds: GeographicBounds,
  overview: PreparedTile,
  details: ReadonlyMap<number, PreparedTile>,
  frameId: string,
  dayBounds: readonly [number, number],
  shape: XcShapeMode,
  windowMode: XcWindowMode,
  polar: XcPolarId,
  reuse: ImageData | null
): ImageData | null {
  if (typeof ImageData === 'undefined') return null;
  const [west, south, east, north] = viewBounds;
  const lonSpan = east - west, latSpan = Math.max(0.05, north - south);
  if (lonSpan <= 0.01) return null;
  const midLatRad = ((north + south) * 0.5 * Math.PI) / 180;
  const aspect = clamp((lonSpan * Math.max(0.2, Math.cos(midLatRad))) / latSpan, 0.35, 2.8);
  const outW = clamp(Math.round(512 * Math.sqrt(aspect)), 360, 640);
  const outH = clamp(Math.round(outW / aspect), 270, 640);

  const image = reuse && reuse.width === outW && reuse.height === outH ? reuse : new ImageData(outW, outH);
  const out32 = new Uint32Array(image.data.buffer);
  out32.fill(0);

  if (windowMode === 'day') {
    activeDayIndices(overview, dayBounds);
    for (const d of details.values()) activeDayIndices(d, dayBounds);
  }

  const yN = mercY(north), yS = mercY(south), ySpan = yN - yS;
  const invW = lonSpan / (outW - 1), invH = ySpan / (outH - 1);
  const evalPx = (px: number, py: number, meta: boolean) => {
    const lat = invMercY(yN - py * invH), lon = lonNear(west + px * invW, 0);
    return evalTileAt(details.get(xcTileAddr(lat, lon)) ?? overview, lat, lon, frameId, dayBounds, shape, windowMode, polar, meta, SCRATCH_PT);
  };

  for (let py = 0; py < outH; py++) {
    const rowOff = py * outW;
    for (let px = 0; px < outW; px++) {
      const s = evalPx(px, py, false);
      if (s.status === 'hazard') {
        const d1 = (px + py) & 7, d2 = (px - py + 8192) & 7;
        if (d1 < 2 || d2 < 2) out32[rowOff + px] = XC_HAZARD_CORE_32;
        else if (d1 === 2 || d2 === 2) out32[rowOff + px] = XC_HAZARD_HALO_32;
      } else if (s.status === 'valid' && s.km >= XC_MIN_KM) {
        out32[rowOff + px] = XC_RGBA32_LUT[Math.min(XC_LUT_SIZE - 1, (s.km * 4 + 0.5) | 0)]!;
      }
    }
  }

  if (shape === 'open') {
    const stepPx = 74;
    for (let py = stepPx >> 1; py < outH - SPRITE_HALF - 4; py += stepPx) {
      for (let px = stepPx >> 1; px < outW - SPRITE_HALF - 4; px += stepPx) {
        const s = evalPx(px, py, true);
        if (s.status !== 'valid' || s.km < 25 || s.bearingDeg === null) continue;
        const sprite = CHEVRON_SPRITES[Math.round(s.bearingDeg / 22.5) & 15]!;
        for (let sy = 0; sy < SPRITE_SIDE; sy++) {
          const dstRow = (py + sy - SPRITE_HALF) * outW + (px - SPRITE_HALF), srcRow = sy * SPRITE_SIDE;
          for (let sx = 0; sx < SPRITE_SIDE; sx++) {
            const code = sprite[srcRow + sx]!;
            if (code === 2) out32[dstRow + sx] = GLYPH_CORE_32;
            else if (code === 1 && out32[dstRow + sx] !== GLYPH_CORE_32) out32[dstRow + sx] = GLYPH_HALO_32;
          }
        }
      }
    }
  }

  return image;
}

interface XcFieldOptions {
  readonly map: MapLibreMap;
  readonly baseUrl: string;
  readonly request?: (spec: ForecastRequestSpec) => ForecastRequestHandle;
  readonly budget?: PreparationBudget;
  readonly build: ReadonlySignal<PinnedBuild | null>;
  readonly frame: ReadonlySignal<string | null>;
  readonly timeZone: ReadonlySignal<string>;
  readonly active: ReadonlySignal<boolean>;
  readonly shape: ReadonlySignal<XcShapeMode>;
  readonly windowMode: ReadonlySignal<XcWindowMode>;
  readonly polar: ReadonlySignal<XcPolarId>;
  readonly opacity: ReadonlySignal<number>;
  readonly onDisplay: (display: XcDisplay | null) => void;
  readonly onFailed: (state: XcFailureState) => void;
  readonly onVisible: () => void;
}

interface BuildTileSet {
  readonly buildId: string;
  overview: PreparedTile | null;
  detailSet: Set<number>;
  readonly details: Map<number, PreparedTile>;
  readonly inflight: Set<number>;
  readonly failedDetails: Set<number>;
  readonly budgetCappedDetails: Set<number>;
  lastTargetSig: string;
  revision: number;
}

export function installXcField(options: XcFieldOptions): () => void {
  const { map, baseUrl, request, budget } = options;
  const clientOpts = { baseUrl, ...(request ? { request } : {}) };
  let tileSet: BuildTileSet | null = null;
  let controller: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let lease: PreparationLease | null = null;
  let scratchImage: ImageData | null = null;
  let cachedPaintKey: string | null = null;
  let uploadedPaintKey: string | null = null;

  const syncLease = (): boolean => {
    if (!budget) return Boolean(tileSet?.overview && options.active.peek());
    const dropAll = () => {
      lease?.release(); lease = null;
      if (tileSet) { tileSet.details.clear(); tileSet.overview = null; tileSet.revision++; }
      return false;
    };
    if (!tileSet?.overview || !options.active.peek()) return dropAll();
    while (true) {
      let total = tileSet.overview.bytes;
      for (const d of tileSet.details.values()) total += d.bytes;
      if (!lease) lease = budget.reserve('xc-tiles', total, 'background');
      else if (lease.resize(total)) return true;
      if (lease?.bytes === total) return true;
      const oldest = tileSet.details.keys().next().value;
      if (oldest === undefined) return dropAll();
      tileSet.details.delete(oldest);
      tileSet.budgetCappedDetails.add(oldest);
      tileSet.revision++;
    }
  };

  const stopRetry = () => {
    if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null; }
  };

  const removeRaster = () => {
    scratchImage = null; cachedPaintKey = uploadedPaintKey = null;
    options.onDisplay(null);
    try { removeStyle(map, [SOURCE_ID], [SOURCE_ID]); } catch { /* style transition */ }
  };

  const clearLayer = (dropTiles = false) => {
    stopRetry();
    controller?.abort(); controller = null;
    tileSet?.inflight.clear();
    if (dropTiles || budget || !options.active.peek()) tileSet = null;
    else if (tileSet) {
      tileSet.details.clear(); tileSet.failedDetails.clear(); tileSet.budgetCappedDetails.clear();
      tileSet.lastTargetSig = ''; tileSet.revision++;
    }
    lease?.release(); lease = null;
    options.onFailed(false);
    removeRaster();
  };

  const computeRenderBounds = (): GeographicBounds => {
    const [west, south, east, north] = cameraBounds(map);
    const rawSpan = east >= west ? east - west : east + 360 - west;
    if (rawSpan >= 170) return [-180, Math.max(-84, south), 180, Math.min(84, north)];
    const padLon = Math.max(0.15, rawSpan * 0.12), padLat = Math.max(0.15, (north - south) * 0.12);
    const s = Math.max(-84, south - padLat), n = Math.min(84, north + padLat);
    return east < west
      ? [west - padLon, s, west + rawSpan + padLon, n]
      : [Math.max(-180, west - padLon), s, Math.min(180, east + padLon), n];
  };

  const unwrappedOverlap = (view: GeographicBounds, tile: GeographicBounds): boolean =>
    view[2] <= 180 ? boundsOverlap(view, tile)
      : boundsOverlap([view[0], view[1], 180, view[3]], tile) || boundsOverlap([-180, view[1], view[2] - 360, view[3]], tile);

  const hasVisibleDetailFailure = (ts: BuildTileSet, rb: GeographicBounds): boolean =>
    ts.failedDetails.size > 0 && ts.detailSet.size > 0 && map.getZoom() >= DETAIL_VIEW_MIN_ZOOM
    && [...ts.failedDetails].some(a => unwrappedOverlap(rb, xcTileBounds(XC_DETAIL_ZOOM, a >> 8, a & 255)));

  const paintCurrent = () => {
    if (!options.active.peek()) { clearLayer(); return; }
    const build = options.build.peek(), frame = options.frame.peek();
    if (!build || !frame || tileSet?.buildId !== build.manifest.buildId || !tileSet.overview || !map.getStyle()) return;

    const { overview, details, detailSet } = tileSet;
    const shape = options.shape.peek(), windowMode = options.windowMode.peek(), polar = options.polar.peek(), tz = options.timeZone.peek();
    const frameMeta = build.manifest.frames.find(f => f.id === frame);
    const dayBounds = dayWindowMs(frameMeta ? Date.parse(frameMeta.validTime) : Date.now(), tz);
    const renderBounds = computeRenderBounds();
    const paintKey = `${build.manifest.buildId}|${tileSet.revision}|${renderBounds.map(v => v.toFixed(4)).join()}|${shape}|${polar}|${windowMode === 'day' ? `d:${dayBounds[0]}:${dayBounds[1]}` : frame}`;

    const hasLayer = Boolean(map.getSource(SOURCE_ID) && map.getLayer(SOURCE_ID));
    const op = options.opacity.peek();
    if (uploadedPaintKey !== paintKey || !hasLayer) {
      let image = cachedPaintKey === paintKey ? scratchImage : null;
      if (!image) {
        image = paintViewportImage(renderBounds, overview, details, frame, dayBounds, shape, windowMode, polar, scratchImage);
        if (!image) return;
        scratchImage = image;
        cachedPaintKey = paintKey;
      }
      const [west, south, east, north] = renderBounds;
      const coordinates: [[number, number], [number, number], [number, number], [number, number]] = [
        [west, north], [east, north], [east, south], [west, south]
      ];
      try {
        if (!map.getSource(SOURCE_ID)) map.addSource(SOURCE_ID, { type: 'image', coordinates });
        if (!map.getLayer(SOURCE_ID)) {
          map.addLayer({
            id: SOURCE_ID, type: 'raster', source: SOURCE_ID,
            paint: { 'raster-opacity': op, 'raster-fade-duration': 0, 'raster-resampling': 'linear' }
          }, ridgeBeforeId(map));
        } else {
          map.setPaintProperty(SOURCE_ID, 'raster-opacity', op);
        }
        map.getSource<ImageSource>(SOURCE_ID)!.updateImage({ image, coordinates });
        uploadedPaintKey = paintKey;
        traceMark('av:uploaded', { buildId: build.manifest.buildId, frame, layer: 'xc-distance' });
      } catch {
        return;
      }
    } else {
      try { map.setPaintProperty(SOURCE_ID, 'raster-opacity', op); } catch { /* style transition */ }
    }

    const showingCoarse = hasVisibleDetailFailure(tileSet, renderBounds);
    options.onFailed(showingCoarse ? 'coarse' : false);
    options.onDisplay({
      build,
      frame,
      read(lat: number, lon: number): XcReading | null {
        const wLon = lonNear(lon, 0);
        const src = details.get(xcTileAddr(lat, wLon)) ?? overview;
        const s = evalTileAt(src, lat, wLon, frame, dayBounds, shape, windowMode, polar, true, SCRATCH_PT);
        const m = windowMode === 'day' && s.peakMs !== null ? zoneClock(s.peakMs, tz)?.minute : undefined;
        const pad2 = (n: number) => String(n).padStart(2, '0');
        const peakTimeLabel = m !== undefined ? `${pad2((m / 60) | 0)}:${pad2(m % 60)}` : null;
        return {
          build, frame, layer: 'xc-distance',
          km: s.status === 'valid' ? s.km : null,
          bearingDeg: s.status === 'valid' ? s.bearingDeg : null,
          shape, status: s.status,
          ...(src === overview && detailSet.size > 0 ? { approximate: true } : {}),
          ...(peakTimeLabel ? { peakTimeLabel } : {})
        };
      }
    });
    options.onVisible();
  };

  const leaseAndPaint = (): boolean => {
    if (!syncLease()) { removeRaster(); options.onFailed('failed'); return false; }
    paintCurrent();
    return true;
  };

  const requestVisibleDetails = (build: PinnedBuild, ts: BuildTileSet, signal: AbortSignal) => {
    if (!ts.overview || !ts.detailSet.size || map.getZoom() < DETAIL_VIEW_MIN_ZOOM) return;
    const vb = computeRenderBounds();
    const centerLat = (vb[1] + vb[3]) * 0.5;
    const centerLon = lonNear((vb[0] + vb[2]) * 0.5, 0);
    const cosLat = Math.max(0.15, Math.cos((centerLat * Math.PI) / 180));

    const candidates: [number, number][] = [];
    for (const addr of ts.detailSet) {
      const tb = xcTileBounds(XC_DETAIL_ZOOM, addr >> 8, addr & 255);
      if (!unwrappedOverlap(vb, tb)) continue;
      const dLon = (lonNear((tb[0] + tb[2]) * 0.5, centerLon) - centerLon) * cosLat;
      const dLat = (tb[1] + tb[3]) * 0.5 - centerLat;
      candidates.push([addr, dLon * dLon + dLat * dLat]);
    }
    const targetAddrs = candidates.sort((a, b) => a[1] - b[1] || a[0] - b[0]).slice(0, MAX_CACHED_DETAIL_TILES).map(c => c[0]);
    const targetSig = targetAddrs.join(',');
    if (targetSig !== ts.lastTargetSig) {
      ts.lastTargetSig = targetSig;
      ts.budgetCappedDetails.clear();
    }

    for (const addr of targetAddrs) {
      if (ts.details.has(addr)) {
        const kept = ts.details.get(addr)!;
        ts.details.delete(addr);
        ts.details.set(addr, kept);
        continue;
      }
      if (ts.inflight.has(addr) || ts.failedDetails.has(addr) || ts.budgetCappedDetails.has(addr)) continue;
      ts.inflight.add(addr);
      const live = () => !signal.aborted && tileSet === ts && options.active.peek();
      void fetchXcTile(clientOpts, build, { z: XC_DETAIL_ZOOM, x: addr >> 8, y: addr & 255, priority: 'background', signal }).then(tile => {
        ts.inflight.delete(addr);
        if (!live()) return;
        ts.failedDetails.delete(addr);
        while (ts.details.size >= MAX_CACHED_DETAIL_TILES) ts.details.delete(ts.details.keys().next().value!);
        ts.details.set(addr, prepareTile(tile, build));
        ts.revision++;
        leaseAndPaint();
      }, () => {
        ts.inflight.delete(addr);
        if (!live()) return;
        ts.failedDetails.add(addr);
        if (hasVisibleDetailFailure(ts, computeRenderBounds())) options.onFailed('coarse');
      });
    }
  };

  const syncView = () => {
    if (!options.active.peek()) { clearLayer(); return; }
    const build = options.build.peek(), frame = options.frame.peek();
    if (!build || !frame) { clearLayer(true); return; }
    if (build.fromDevice) { clearLayer(true); options.onFailed('offline'); return; }

    if (tileSet?.buildId !== build.manifest.buildId) {
      clearLayer(true);
      tileSet = {
        buildId: build.manifest.buildId, overview: null, detailSet: new Set(),
        details: new Map(), inflight: new Set(), failedDetails: new Set(),
        budgetCappedDetails: new Set(), lastTargetSig: '', revision: 0
      };
    }
    controller ??= new AbortController();
    const ts = tileSet, sig = controller.signal;
    const refresh = () => { if (leaseAndPaint()) requestVisibleDetails(build, ts, sig); };

    if (ts.overview) { refresh(); return; }
    if (ts.inflight.has(-1)) return;
    stopRetry();
    ts.inflight.add(-1);
    const live = () => !sig.aborted && tileSet === ts && options.active.peek();
    void fetchXcTile(clientOpts, build, { z: XC_OVERVIEW_ZOOM, x: 0, y: 0, priority: 'foreground', signal: sig }).then(ov => {
      ts.inflight.delete(-1);
      if (!live()) return;
      ts.overview = prepareTile(ov, build);
      ts.detailSet = new Set(ov.detailTiles ?? []);
      ts.revision++;
      refresh();
    }, err => {
      ts.inflight.delete(-1);
      if (!live()) return;
      removeRaster();
      const notReady = err instanceof ApiError && err.status === 404 && err.code === 'xc-not-ready';
      options.onFailed(notReady ? 'not-ready' : 'failed');
      if (notReady) {
        stopRetry();
        retryTimer = setTimeout(() => { retryTimer = null; if (options.active.peek()) syncView(); }, NOT_READY_RETRY_MS);
      }
    });
  };

  const onStyleData = () => {
    if (!map.getSource(SOURCE_ID) || !map.getLayer(SOURCE_ID)) {
      uploadedPaintKey = null;
      if (options.active.peek() && tileSet?.overview) paintCurrent();
    }
  };
  map.on('styledata', onStyleData);

  let wasOnline = online.peek();
  const hasFrame = computed(() => options.frame.value !== null);
  const stops = [
    onSettle(map, () => { if (options.active.peek()) syncView(); }),
    effect(() => {
      const b = options.build.value;
      if (!options.active.value || !b || !hasFrame.value) { untracked(() => clearLayer(!b)); return; }
      untracked(syncView);
    }),
    effect(() => {
      void options.frame.value; void options.shape.value; void options.windowMode.value;
      void options.polar.value; void options.timeZone.value;
      if (options.active.peek() && tileSet?.overview) untracked(paintCurrent);
    }),
    effect(() => {
      const on = online.value;
      if (on && !wasOnline && options.active.peek()) {
        if (tileSet) { tileSet.failedDetails.clear(); tileSet.budgetCappedDetails.clear(); }
        untracked(syncView);
      }
      wasOnline = on;
    }),
    effect(() => {
      const op = options.opacity.value;
      try { if (map.getLayer(SOURCE_ID)) map.setPaintProperty(SOURCE_ID, 'raster-opacity', op); } catch { /* reload */ }
    })
  ];

  return () => {
    for (const s of stops) s();
    map.off('styledata', onStyleData);
    clearLayer(true);
  };
}
