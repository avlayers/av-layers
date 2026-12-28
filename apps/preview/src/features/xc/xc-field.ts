/**
 * Zero-PNG `Uint32Array` -> `ImageData` WebGL renderer for precomputed 4-polar `XcTile`s (`0/0/0` overview + `5/x/y` detail):
 * - Web Mercator row sampling matching MapLibre `ImageSource` projection across regional and global views.
 * - Progressive coarse-to-fine compositing bounded to 6 detail tiles under `PreparationBudget`, with 30 s `not-ready` retry.
 * - `0` HTTP requests when scrubbing hours or switching `Open / Triangle`, `From hour / Day peak`, or `Club / Sport / Comp / HG`.
 */
import type { ImageSource, Map as MapLibreMap } from 'maplibre-gl';
import { computed, effect, untracked, type ReadonlySignal } from '@preact/signals';
import {
  ApiError, formatZoneTime, localMs, nextDay, zoneDateKey,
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
import { solarPosition } from '@av/solar';
import { STAR_FIELD } from '../../layers/bands';
import { online } from '../../platform/network';
import { traceMark } from '../../platform/trace';
import { DEFAULT_THEME, type MapTheme } from '../../themes/registry';
import { HATCH_WASH, hatchLine } from '../lift-map/lift-colour';
import { invMercY, lonNear, mercY } from '../map/mercator';
import { onSettle } from '../map/settle';
import { cameraBounds } from '../map/viewport-policy';
import { removeStyle, ridgeBeforeId } from '../sky/sky-layer-order';
import { sampleXcRgba, XC_MIN_KM, type XcDisplay, type XcFailureState, type XcReading } from './xc-status';

const SOURCE_ID = 'av-xc-distance';
const DETAIL_VIEW_MIN_ZOOM = 5.6;
const MAX_CACHED_DETAIL_TILES = 6;
const NOT_READY_RETRY_MS = 30_000;
const SPRITE_HALF = 7;

const XC_LUT_SIZE = 1024;
const pack32 = (c: readonly [number, number, number, number], a = c[3]) => ((a << 24) | (c[2] << 16) | (c[1] << 8) | c[0]) >>> 0;
const XC_RGBA32_LUT = Uint32Array.from({ length: XC_LUT_SIZE }, (_, i) => pack32(sampleXcRgba(i * 0.25)));
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const spanLon = (w: number, e: number) => (e >= w ? e - w : 360 - w + e);
const RAD = Math.PI / 180;
const GLYPH_HALO_32 = 0xb92a170f, GLYPH_CORE_32 = 0xf2ffffff;

interface PreparedTile {
  readonly tile: XcTile;
  readonly frameToActive: ReadonlyMap<string, number>;
  readonly frameValidMs: Float64Array;
  readonly bytes: number;
  lastDayKey: string;
  lastDayIndices: number[];
  lastDayStepMs: number;
}

function prepareTile(tile: XcTile, build: PinnedBuild): PreparedTile {
  const msById = new Map(build.manifest.frames.map(f => [f.id, Date.parse(f.validTime)]));
  const frameToActive = new Map<string, number>(), frameValidMs = new Float64Array(tile.activeFrames.length);
  const [w, s, e, n] = tile.bounds, { columns, rows, frameFlags } = tile, cells = columns * rows;
  const dLon = spanLon(w, e) / (columns - 1), dLat = (n - s) / (rows - 1);
  tile.activeFrames.forEach((f, a) => {
    const id = tile.frames[f], ms = id !== undefined ? (frameToActive.set(id, a), msById.get(id)) : undefined;
    if (!Number.isFinite(ms)) return;
    frameValidMs[a] = ms!;
    // Strip stale night hazards once at tile load so paints run zero trig per pixel.
    for (let i = 0, aOff = a * cells; i < cells; i++) {
      const ff = frameFlags[aOff + i]!;
      if ((ff & XC_FRAME_HAZARD) && !solarPosition(n - ((i / columns) | 0) * dLat, w + (i % columns) * dLon, ms!).isDaylight) {
        frameFlags[aOff + i] = ff & ~XC_FRAME_DAYLIGHT;
      }
    }
  });
  const bytes = tile.cellFlags.byteLength + tile.frameFlags.byteLength * (1 + tile.polars.length * (tile.dirCodes ? 3 : 2)) + 1024;
  return { tile, frameToActive, frameValidMs, bytes, lastDayKey: '', lastDayIndices: [], lastDayStepMs: 0 };
}

function activeDayIndices(prep: PreparedTile, [dayStart, dayEnd]: readonly [number, number]): number[] {
  const key = `${dayStart}:${dayEnd}`;
  if (prep.lastDayKey !== key) {
    const list: number[] = [];
    let step = Infinity, prev = NaN;
    prep.frameValidMs.forEach((ms, a) => {
      if (ms >= dayStart && ms < dayEnd) {
        if (ms > prev) step = Math.min(step, ms - prev);
        prev = ms;
        list.push(a);
      }
    });
    prep.lastDayKey = key;
    prep.lastDayIndices = list;
    prep.lastDayStepMs = step;
  }
  return prep.lastDayIndices;
}

interface MutablePoint {
  status: 'valid' | 'water' | 'hazard' | 'unavailable' | 'outside';
  km: number;
  bearingDeg: number | null;
  peakMs: number | null;
}

const SCRATCH_PT: MutablePoint = { status: 'outside', km: 0, bearingDeg: null, peakMs: null };
const retPt = (status: MutablePoint['status']) => ((SCRATCH_PT.status = status), SCRATCH_PT);

/** Evaluates `(lat, lon)` into `SCRATCH_PT` without heap allocation. */
function evalTileAt(
  prep: PreparedTile,
  lat: number,
  lon: number,
  frameId: string,
  dayBounds: readonly [number, number],
  shape: XcShapeMode,
  windowMode: XcWindowMode,
  polar: XcPolarId,
  needMeta: boolean
): MutablePoint {
  const out = SCRATCH_PT;
  out.km = 0; out.bearingDeg = null; out.peakMs = null;
  const { tile, frameToActive, frameValidMs } = prep;
  if (!withinGeographicBounds(lat, lon, tile.bounds)) return retPt('outside');
  const [west, south, east, north] = tile.bounds;
  const { columns, rows, cellFlags, frameFlags } = tile, maxC = columns - 1, maxR = rows - 1;
  const lonSpan = spanLon(west, east);
  const fx = lonSpan > 0 ? clamp((spanLon(west, lon) / lonSpan) * maxC, 0, maxC) : 0;
  const fy = north > south ? clamp(((north - lat) / (north - south)) * maxR, 0, maxR) : 0;
  const c0 = fx | 0, c1 = Math.min(maxC, c0 + 1), tx = fx - c0;
  const r0 = fy | 0, r1 = Math.min(maxR, r0 + 1), ty = fy - r0;
  const near = Math.round(fy) * columns + Math.round(fx);

  const cf = cellFlags[near]!;
  if ((cf & XC_CELL_COVERED) === 0) return retPt('outside');
  if ((cf & XC_CELL_LAND) === 0) return retPt('water');

  const pIdx = tile.polars.indexOf(polar);
  if (pIdx < 0) return retPt('unavailable');
  const codes = shape === 'triangle' ? tile.closedCodes[pIdx]! : tile.openCodes[pIdx]!;
  const dirPlane = needMeta ? tile.dirCodes?.[pIdx] : undefined;
  const cells = columns * rows;

  /** Returns `>= 0` valid km, `-1` night, `-2` unavailable, `-3` hazard. */
  const hourKm = (aIdx: number): number => {
    const aOff = aIdx * cells, nf = frameFlags[aOff + near]!;
    if ((nf & XC_FRAME_DAYLIGHT) === 0) return -1;
    if (nf & XC_FRAME_UNAVAILABLE) return -2;
    if (nf & XC_FRAME_HAZARD) return -3;
    let wSum = 0, wTot = 0;
    const r0Off = r0 * columns, r1Off = r1 * columns;
    for (let k = 0; k < 4; k++) {
      const w = (k & 1 ? tx : 1 - tx) * (k & 2 ? ty : 1 - ty);
      if (w <= 0) continue;
      const ci = (k & 2 ? r1Off : r0Off) + (k & 1 ? c1 : c0), cfl = cellFlags[ci]!;
      if ((cfl & XC_CELL_COVERED) === 0) continue;
      const ff = frameFlags[aOff + ci]!;
      if (ff & XC_FRAME_UNAVAILABLE) continue;
      wTot += w;
      if ((cfl & XC_CELL_LAND) && (ff & (XC_FRAME_HAZARD | XC_FRAME_DAYLIGHT)) === XC_FRAME_DAYLIGHT) {
        wSum += w * decodeXcKm(codes[aOff + ci]!);
      }
    }
    return wTot <= 0 ? -2 : wSum / wTot;
  };

  if (windowMode === 'day') {
    const dayIdx = needMeta ? activeDayIndices(prep, dayBounds) : prep.lastDayIndices;
    let validCnt = 0, hazCnt = 0, unavCnt = 0, bestKm = -1, bestAIdx = -1;
    for (let k = 0; k < dayIdx.length; k++) {
      const aIdx = dayIdx[k]!, v = hourKm(aIdx);
      if (v === -3) hazCnt++;
      else if (v === -2) unavCnt++;
      else if (v >= 0) { validCnt++; if (v > bestKm) { bestKm = v; bestAIdx = aIdx; } }
    }
    if (bestKm < XC_MIN_KM && (hazCnt >= 2 || (hazCnt > 0 && (validCnt + hazCnt + unavCnt <= 2 || prep.lastDayStepMs >= 10_800_000)))) {
      return retPt('hazard');
    }
    if (unavCnt > 0 && (bestKm < XC_MIN_KM || unavCnt >= validCnt)) return retPt('unavailable');
    out.km = Math.max(0, bestKm);
    if (needMeta && bestAIdx >= 0) {
      out.bearingDeg = dirPlane ? decodeXcBearing(dirPlane[bestAIdx * cells + near]!) : null;
      out.peakMs = bestKm > 0 ? frameValidMs[bestAIdx]! : null;
    }
    return retPt('valid');
  }

  const aIdx = frameToActive.get(frameId);
  if (aIdx === undefined) return retPt('valid');
  const v = hourKm(aIdx);
  if (v >= 0) {
    out.km = v;
    if (dirPlane) out.bearingDeg = decodeXcBearing(dirPlane[aIdx * cells + near]!);
  }
  return retPt(v === -2 ? 'unavailable' : v === -3 ? 'hazard' : 'valid');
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
  hatches: boolean,
  theme: MapTheme,
  reuse: ImageData | null
): ImageData | null {
  if (typeof ImageData === 'undefined') return null;
  const [west, south, east, north] = viewBounds;
  const lonSpan = east - west, latSpan = Math.max(0.05, north - south);
  if (lonSpan <= 0.01) return null;
  const aspect = clamp((lonSpan * Math.max(0.2, Math.cos((north + south) * 0.5 * RAD))) / latSpan, 0.35, 2.8);
  const outW = clamp(Math.round(512 * Math.sqrt(aspect)), 360, 640);
  const outH = clamp(Math.round(outW / aspect), 270, 640);

  const image = reuse && reuse.width === outW && reuse.height === outH ? reuse : new ImageData(outW, outH);
  const out32 = new Uint32Array(image.data.buffer);
  out32.fill(0);

  if (windowMode === 'day') {
    activeDayIndices(overview, dayBounds);
    for (const d of details.values()) activeDayIndices(d, dayBounds);
  }

  const yN = mercY(north), ySpan = yN - mercY(south);
  const invW = lonSpan / (outW - 1), invH = ySpan / (outH - 1);
  const v = STAR_FIELD.veil[theme], hazInk = pack32(v), hazWash = pack32(v, Math.round(v[3] * HATCH_WASH));
  const sampleAt = (lat: number, px: number, meta: boolean) => {
    const lon = lonNear(west + px * invW, 0);
    return evalTileAt(details.get(xcTileAddr(lat, lon)) ?? overview, lat, lon, frameId, dayBounds, shape, windowMode, polar, meta);
  };

  for (let py = 0; py < outH; py++) {
    const rowOff = py * outW, lat = invMercY(yN - py * invH);
    for (let px = 0; px < outW; px++) {
      const s = sampleAt(lat, px, false);
      if (s.status === 'hazard' && hatches) out32[rowOff + px] = hatchLine(px, py) ? hazInk : hazWash;
      else if (s.status === 'valid' && s.km >= XC_MIN_KM) out32[rowOff + px] = XC_RGBA32_LUT[Math.min(XC_LUT_SIZE - 1, (s.km * 4 + 0.5) | 0)]!;
    }
  }

  if (shape === 'open') {
    for (let py = 37; py < outH - 11; py += 74) {
      const lat = invMercY(yN - py * invH);
      for (let px = 37; px < outW - 11; px += 74) {
        const s = sampleAt(lat, px, true);
        if (s.status !== 'valid' || s.km < 25 || s.bearingDeg === null) continue;
        const rad = ((Math.round(s.bearingDeg / 22.5) & 15) * Math.PI) / 8, cos = Math.cos(rad), sin = Math.sin(rad);
        for (let dy = -SPRITE_HALF; dy <= SPRITE_HALF; dy++) {
          const dstRow = (py + dy) * outW + px;
          for (let dx = -SPRITE_HALF; dx <= SPRITE_HALF; dx++) {
            const lx = Math.abs(dx * cos + dy * sin), ly = -dx * sin + dy * cos;
            const tArm = clamp((lx * 3.7 + (ly + 5.5) * 4) / 29.69, 0, 1);
            const d = Math.min(Math.hypot(lx, ly - clamp(ly, -5.5, 5.2)), Math.hypot(lx - 3.7 * tArm, ly + 5.5 - 4 * tArm));
            if (d <= 0.95) out32[dstRow + dx] = GLYPH_CORE_32;
            else if (d <= 2.05 && out32[dstRow + dx] !== GLYPH_CORE_32) out32[dstRow + dx] = GLYPH_HALO_32;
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
  readonly hatches?: ReadonlySignal<boolean>;
  readonly theme?: ReadonlySignal<MapTheme>;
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
  const {
    map, baseUrl, request, budget, build: buildSig, frame: frameSig, timeZone, active,
    shape: shapeSig, windowMode: windowSig, polar: polarSig, hatches: hatchesSig, theme: themeSig,
    opacity, onDisplay, onFailed, onVisible
  } = options;
  const clientOpts = { baseUrl, ...(request ? { request } : {}) };
  let tileSet: BuildTileSet | null = null;
  let controller: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  let lease: PreparationLease | null = null;
  let scratchImage: ImageData | null = null;
  let cachedPaintKey: string | null = null;
  let uploadedPaintKey: string | null = null;

  const isLive = (sig: AbortSignal, ts: BuildTileSet) => !sig.aborted && tileSet === ts && active.peek();

  const syncLease = (): boolean => {
    if (!budget) return Boolean(tileSet?.overview && active.peek());
    const dropAll = () => {
      lease?.release(); lease = null;
      if (tileSet) { tileSet.details.clear(); tileSet.overview = null; tileSet.revision++; }
      return false;
    };
    if (!tileSet?.overview || !active.peek()) return dropAll();
    while (true) {
      let total = tileSet.overview.bytes;
      for (const d of tileSet.details.values()) total += d.bytes;
      if (lease ? lease.resize(total) : (lease = budget.reserve('xc-tiles', total, 'background'))?.bytes === total) return true;
      const oldest = tileSet.details.keys().next().value;
      if (oldest === undefined) return dropAll();
      tileSet.details.delete(oldest);
      tileSet.budgetCappedDetails.add(oldest);
      tileSet.revision++;
    }
  };

  const stopRetry = () => { if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null; } };

  const removeRaster = () => {
    scratchImage = null; cachedPaintKey = uploadedPaintKey = null;
    onDisplay(null);
    try { removeStyle(map, [SOURCE_ID], [SOURCE_ID]); } catch { /* style transition */ }
  };

  const clearLayer = (dropTiles = false) => {
    stopRetry();
    controller?.abort(); controller = null;
    tileSet?.inflight.clear();
    if (dropTiles || budget || !active.peek()) tileSet = null;
    else if (tileSet) {
      tileSet.details.clear(); tileSet.failedDetails.clear(); tileSet.budgetCappedDetails.clear();
      tileSet.lastTargetSig = ''; tileSet.revision++;
    }
    lease?.release(); lease = null;
    onFailed(false);
    removeRaster();
  };

  const computeRenderBounds = (): GeographicBounds => {
    const [west, south, east, north] = cameraBounds(map), rawSpan = spanLon(west, east);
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

  const detailBounds = (a: number) => xcTileBounds(XC_DETAIL_ZOOM, a >> 8, a & 255);
  const setLayerOpacity = (op: number) => { try { if (map.getLayer(SOURCE_ID)) map.setPaintProperty(SOURCE_ID, 'raster-opacity', op); } catch { /* reload */ } };

  const hasVisibleDetailFailure = (ts: BuildTileSet, rb: GeographicBounds): boolean =>
    ts.failedDetails.size > 0 && ts.detailSet.size > 0 && map.getZoom() >= DETAIL_VIEW_MIN_ZOOM
    && [...ts.failedDetails].some(a => unwrappedOverlap(rb, detailBounds(a)));

  const paintCurrent = () => {
    if (!active.peek()) { clearLayer(); return; }
    const build = buildSig.peek(), frame = frameSig.peek(), bid = build?.manifest.buildId;
    if (!build || !frame || !bid || tileSet?.buildId !== bid || !tileSet.overview || !map.getStyle()) return;

    const { overview, details, detailSet } = tileSet;
    const shape = shapeSig.peek(), windowMode = windowSig.peek(), polar = polarSig.peek(), tz = timeZone.peek();
    const hatches = hatchesSig?.peek() ?? true, theme = themeSig?.peek() ?? DEFAULT_THEME;
    const frameValidMs = Date.parse(build.manifest.frames.find(f => f.id === frame)?.validTime ?? '');
    const refMs = Number.isFinite(frameValidMs) ? frameValidMs : Date.now(), dk = zoneDateKey(refMs, tz);
    const dayBounds: readonly [number, number] = dk ? [localMs(dk, 0, tz), localMs(nextDay(dk), 0, tz)] : [refMs - 43_200_000, refMs + 43_200_000];
    const renderBounds = computeRenderBounds();
    const paintKey = `${bid}|${tileSet.revision}|${hatches ? theme : 0}|${renderBounds.map(v => v.toFixed(4))}|${shape}|${polar}|${windowMode === 'day' ? `d:${dayBounds}` : frame}`;

    let src = map.getSource<ImageSource>(SOURCE_ID);
    const op = opacity.peek();
    if (uploadedPaintKey !== paintKey || !src || !map.getLayer(SOURCE_ID)) {
      let image = cachedPaintKey === paintKey ? scratchImage : null;
      if (!image) {
        image = paintViewportImage(renderBounds, overview, details, frame, dayBounds, shape, windowMode, polar, hatches, theme, scratchImage);
        if (!image) return;
        scratchImage = image;
        cachedPaintKey = paintKey;
      }
      const [w, s, e, n] = renderBounds;
      const coordinates: [[number, number], [number, number], [number, number], [number, number]] = [[w, n], [e, n], [e, s], [w, s]];
      try {
        if (!src) { map.addSource(SOURCE_ID, { type: 'image', coordinates }); src = map.getSource<ImageSource>(SOURCE_ID); }
        if (!map.getLayer(SOURCE_ID)) {
          map.addLayer({ id: SOURCE_ID, type: 'raster', source: SOURCE_ID, paint: { 'raster-opacity': op, 'raster-fade-duration': 0, 'raster-resampling': 'linear' } }, ridgeBeforeId(map));
        }
        src!.updateImage({ image, coordinates });
        uploadedPaintKey = paintKey;
        traceMark('av:uploaded', { buildId: bid, frame, layer: 'xc-distance' });
      } catch {
        return;
      }
    }
    setLayerOpacity(op);

    onFailed(hasVisibleDetailFailure(tileSet, renderBounds) ? 'coarse' : false);
    onDisplay({
      build,
      frame,
      read(lat: number, lon: number): XcReading | null {
        const wLon = lonNear(lon, 0), tileSrc = details.get(xcTileAddr(lat, wLon)) ?? overview;
        const s = evalTileAt(tileSrc, lat, wLon, frame, dayBounds, shape, windowMode, polar, true);
        const t = windowMode === 'day' && s.peakMs !== null ? formatZoneTime(s.peakMs, tz, 'local') : '';
        const ok = s.status === 'valid';
        return {
          build, frame, layer: 'xc-distance',
          km: ok ? s.km : null,
          bearingDeg: ok ? s.bearingDeg : null,
          shape, status: s.status,
          ...(tileSrc === overview && detailSet.size > 0 ? { approximate: true } : {}),
          ...(t.length > 5 ? { peakTimeLabel: t.slice(-5) } : {})
        };
      }
    });
    onVisible();
  };

  const leaseAndPaint = (): boolean => {
    if (!syncLease()) { removeRaster(); onFailed('failed'); return false; }
    paintCurrent();
    return true;
  };

  const requestVisibleDetails = (build: PinnedBuild, ts: BuildTileSet, signal: AbortSignal) => {
    if (!ts.overview || !ts.detailSet.size || map.getZoom() < DETAIL_VIEW_MIN_ZOOM) return;
    const vb = computeRenderBounds();
    const centerLat = (vb[1] + vb[3]) * 0.5, centerLon = lonNear((vb[0] + vb[2]) * 0.5, 0);
    const cosLat = Math.max(0.15, Math.cos(centerLat * RAD));

    const candidates: [number, number][] = [];
    for (const addr of ts.detailSet) {
      const tb = detailBounds(addr);
      if (!unwrappedOverlap(vb, tb)) continue;
      const dLon = (lonNear((tb[0] + tb[2]) * 0.5, centerLon) - centerLon) * cosLat;
      const dLat = (tb[1] + tb[3]) * 0.5 - centerLat;
      candidates.push([addr, dLon * dLon + dLat * dLat]);
    }
    const targetAddrs = candidates.sort((a, b) => a[1] - b[1] || a[0] - b[0]).slice(0, MAX_CACHED_DETAIL_TILES).map(c => c[0]);
    const targetSig = `${targetAddrs}`;
    if (targetSig !== ts.lastTargetSig) { ts.lastTargetSig = targetSig; ts.budgetCappedDetails.clear(); }

    for (const addr of targetAddrs) {
      const kept = ts.details.get(addr);
      if (kept) { ts.details.delete(addr); ts.details.set(addr, kept); continue; }
      if (ts.inflight.has(addr) || ts.failedDetails.has(addr) || ts.budgetCappedDetails.has(addr)) continue;
      ts.inflight.add(addr);
      void fetchXcTile(clientOpts, build, { z: XC_DETAIL_ZOOM, x: addr >> 8, y: addr & 255, priority: 'background', signal }).then(tile => {
        ts.inflight.delete(addr);
        if (!isLive(signal, ts)) return;
        ts.failedDetails.delete(addr);
        while (ts.details.size >= MAX_CACHED_DETAIL_TILES) ts.details.delete(ts.details.keys().next().value!);
        ts.details.set(addr, prepareTile(tile, build));
        ts.revision++;
        leaseAndPaint();
      }, () => {
        ts.inflight.delete(addr);
        if (!isLive(signal, ts)) return;
        ts.failedDetails.add(addr);
        if (hasVisibleDetailFailure(ts, computeRenderBounds())) onFailed('coarse');
      });
    }
  };

  const syncView = () => {
    if (!active.peek()) { clearLayer(); return; }
    const build = buildSig.peek(), frame = frameSig.peek();
    if (!build || !frame) { clearLayer(true); return; }
    if (build.fromDevice) { clearLayer(true); onFailed('offline'); return; }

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
    void fetchXcTile(clientOpts, build, { z: XC_OVERVIEW_ZOOM, x: 0, y: 0, priority: 'foreground', signal: sig }).then(ov => {
      ts.inflight.delete(-1);
      if (!isLive(sig, ts)) return;
      ts.overview = prepareTile(ov, build);
      ts.detailSet = new Set(ov.detailTiles ?? []);
      ts.revision++;
      refresh();
    }, err => {
      ts.inflight.delete(-1);
      if (!isLive(sig, ts)) return;
      removeRaster();
      const notReady = err instanceof ApiError && err.status === 404 && err.code === 'xc-not-ready';
      onFailed(notReady ? 'not-ready' : 'failed');
      if (notReady) {
        stopRetry();
        retryTimer = setTimeout(() => { retryTimer = null; if (active.peek()) syncView(); }, NOT_READY_RETRY_MS);
      }
    });
  };

  const onStyleData = () => {
    if (!map.getSource(SOURCE_ID) || !map.getLayer(SOURCE_ID)) {
      uploadedPaintKey = null;
      if (active.peek() && tileSet?.overview) paintCurrent();
    }
  };
  map.on('styledata', onStyleData);

  let wasOnline = online.peek();
  const hasFrame = computed(() => frameSig.value !== null);
  const stops = [
    onSettle(map, () => { if (active.peek()) syncView(); }),
    effect(() => {
      const b = buildSig.value;
      untracked(!active.value || !b || !hasFrame.value ? () => clearLayer(!b) : syncView);
    }),
    effect(() => {
      void frameSig.value; void shapeSig.value; void windowSig.value; void polarSig.value; void timeZone.value; void hatchesSig?.value; void themeSig?.value;
      if (active.peek() && tileSet?.overview) untracked(paintCurrent);
    }),
    effect(() => {
      const on = online.value;
      if (on && !wasOnline && active.peek()) {
        if (tileSet) { tileSet.failedDetails.clear(); tileSet.budgetCappedDetails.clear(); }
        untracked(syncView);
      }
      wasOnline = on;
    }),
    effect(() => { setLayerOpacity(opacity.value); })
  ];

  return () => {
    for (const s of stops) s();
    map.off('styledata', onStyleData);
    clearLayer(true);
  };
}
