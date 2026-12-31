/**
 * Zero-PNG `Uint32Array` -> `ImageData` WebGL renderer for precomputed 4-polar `XcTile`s (`0/0/0` overview + `5/x/y` detail):
 * - Web Mercator row sampling matching MapLibre `ImageSource` projection across regional and global views.
 * - Progressive coarse-to-fine compositing bounded to 6 detail tiles under `PreparationBudget`, with a 30 s overview retry while not ready or after a network or server failure.
 * - `0` HTTP requests when scrubbing hours or switching `Open / Triangle`, `From hour / Day peak`, or `Club / Sport / Comp / HG`.
 */
import type { ImageSource, Map as MapLibreMap } from 'maplibre-gl';
import { UTC_DAY_MAX_LONGITUDE_DEG } from './xc-settings';
import { computed, effect, untracked, type ReadonlySignal } from '@preact/signals';
import {
  ApiError, formatZoneTime, isUtcZone, zoneDateKey,
  type ForecastRequestHandle, type ForecastRequestSpec, type PinnedBuild, type PreparationBudget, type PreparationLease
} from '@av/client';
import { fetchXcTile, XcTileCapacityError } from '@av/client/xc';
import {
  prepareXcTile as prepareBaseXcTile, sampleXc, solarDayIndices, xcDayOf, xcDaySpanKey, type PreparedXcTile
} from '@av/client/xc-sample';
import { boundsOverlap, type GeographicBounds } from '@av/contracts/geometry';
import {
  XC_DETAIL_ZOOM, XC_OVERVIEW_ZOOM,
  xcTileAddr, xcTileBounds, type XcPolarId, type XcTile
} from '@av/contracts/xc-file';
import { solarDayWindow, type XcDay } from '@av/contracts/xc-day';
import type { XcShapeMode, XcWindowMode } from '@av/contracts/xc-route';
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
const MAX_CONCURRENT_DETAIL_FETCHES = 2;
const OVERVIEW_RETRY_MS = 30_000;
const SPRITE_HALF = 7;

const DETAIL_N = 1 << XC_DETAIL_ZOOM;
const XC_LUT_SIZE = 1024;
const pack32 = (c: readonly [number, number, number, number], a = c[3]) => ((a << 24) | (c[2] << 16) | (c[1] << 8) | c[0]) >>> 0;
const XC_RGBA32_LUT = Uint32Array.from({ length: XC_LUT_SIZE }, (_, i) => pack32(sampleXcRgba(i * 0.25)));
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const spanLon = (w: number, e: number) => (e >= w ? e - w : 360 - w + e);
const RAD = Math.PI / 180;
const GLYPH_HALO_32 = 0xb92a170f, GLYPH_CORE_32 = 0xf2ffffff;

type PreparedTile = PreparedXcTile & {
  pIdx: number;
  aIdx: number | undefined;
};

export function prepareXcTile(tile: XcTile, build: PinnedBuild): PreparedTile {
  return Object.assign(prepareBaseXcTile(tile, build), { pIdx: -2, aIdx: -2 });
}

/** Evaluates `(lat, lon)` over a prepared XC tile without heap allocation: the peak of `day`, else the hour of `frameId`. */
export function evalXcTileAt(
  prep: PreparedTile,
  lat: number,
  lon: number,
  frameId: string,
  day: XcDay | null,
  shape: XcShapeMode,
  polar: XcPolarId,
  needMeta: boolean
) {
  const pIdx = !needMeta && prep.pIdx > -2 ? prep.pIdx : prep.tile.polars.indexOf(polar);
  const time = day
    ? solarDayIndices(prep, lon, day)
    : (!needMeta && prep.aIdx !== -2 ? prep.aIdx : prep.byFrame.get(frameId));
  return sampleXc(prep, lat, lon, time, shape, pIdx, needMeta);
}

interface XcFieldOptions {
  readonly map: MapLibreMap;
  readonly baseUrl: string;
  readonly request?: (spec: ForecastRequestSpec) => ForecastRequestHandle;
  readonly budget?: PreparationBudget;
  readonly relieve?: (bytes: number) => void;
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

export function installXcField(options: XcFieldOptions): (() => void) & { retry(): void } {
  const {
    map, baseUrl, request, budget, relieve, build: buildSig, frame: frameSig, timeZone, active,
    shape: shapeSig, windowMode: windowSig, polar: polarSig, hatches: hatchesSig, theme: themeSig,
    opacity, onDisplay, onFailed, onVisible
  } = options;
  const clientOpts = { baseUrl, ...(request ? { request } : {}) };
  let buildId = '', overview: PreparedTile | null = null, revision = 0, session = 0;
  let targets: number[] = [];
  const detailSet = new Set<number>(), details = new Map<number, PreparedTile>();
  const inflight = new Set<number>(), failed = new Set<number>();
  let refused: { index: number; bytes: number } | undefined;
  let controller: AbortController | null = null;
  let retryTimer: ReturnType<typeof setTimeout> | null = null;
  /** One lease per admitted tile, including concurrent decodes. Address -1 is the overview. */
  const leases = new Map<number, PreparationLease>();
  let scratchImage: ImageData | null = null;
  let cachedPaintKey: string | null = null;
  let uploadedPaintKey: string | null = null;

  const isLive = (sig: AbortSignal, gen: number) => !sig.aborted && gen === session && active.peek();

  const stopRetry = () => { if (retryTimer !== null) { clearTimeout(retryTimer); retryTimer = null; } };

  const removeRaster = () => {
    scratchImage = null; cachedPaintKey = uploadedPaintKey = null;
    onDisplay(null);
    try { removeStyle(map, [SOURCE_ID], [SOURCE_ID]); } catch { /* style transition */ }
  };

  const clearLayer = (dropTiles = false) => {
    stopRetry();
    controller?.abort(); controller = null;
    inflight.clear(); details.clear(); failed.clear(); targets = []; refused = undefined;
    if (dropTiles || budget || !active.peek()) {
      session++; buildId = ''; overview = null; detailSet.clear(); revision = 0;
    } else if (buildId) {
      revision++;
    }
    for (const lease of leases.values()) lease.release();
    leases.clear();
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

  const hasVisibleDetailFailure = (rb: GeographicBounds): boolean =>
    failed.size > 0 && detailSet.size > 0 && map.getZoom() >= DETAIL_VIEW_MIN_ZOOM
    && [...failed].some(a => unwrappedOverlap(rb, detailBounds(a)));

  const paintCurrent = () => {
    if (!active.peek()) { clearLayer(); return; }
    const build = buildSig.peek(), frame = frameSig.peek(), bid = build?.manifest.buildId;
    if (!build || !frame || !bid || buildId !== bid || !overview || !map.getStyle()) return;

    const ov = overview;
    const shape = shapeSig.peek(), windowMode = windowSig.peek(), polar = polarSig.peek(), tz = timeZone.peek();
    const hatches = hatchesSig?.peek() ?? true, theme = themeSig?.peek() ?? DEFAULT_THEME;
    const frameValidMs = Date.parse(build.manifest.frames.find(f => f.id === frame)?.validTime ?? '');
    const rawMs = Number.isFinite(frameValidMs) ? frameValidMs : Date.now();
    const renderBounds = computeRenderBounds();
    const cLon = lonNear((renderBounds[0] + renderBounds[2]) * 0.5, 0);
    const mapDay = (): XcDay => {
      if (!isUtcZone(tz) || Math.abs(cLon) <= UTC_DAY_MAX_LONGITUDE_DEG) return xcDayOf(zoneDateKey(rawMs, tz), tz);
      const { index: date, noonMs } = solarDayWindow(Math.round(cLon / 15) * 15, rawMs);
      return { date, noonMs };
    };
    const day = windowMode === 'day' ? mapDay() : null;
    const paintKey = `${bid}|${revision}|${hatches ? theme : 0}|${renderBounds.map(v => v.toFixed(4))}|${shape}|${polar}|${day ? xcDaySpanKey(renderBounds[0], renderBounds[2], day) : frame}`;

    let src = map.getSource<ImageSource>(SOURCE_ID);
    const op = opacity.peek();
    if (uploadedPaintKey !== paintKey || !src || !map.getLayer(SOURCE_ID)) {
      const paintViewport = (): ImageData | null => {
        if (typeof ImageData === 'undefined') return null;
        const [west, south, east, north] = renderBounds;
        const lonSpan = east - west, latSpan = Math.max(0.05, north - south);
        if (lonSpan <= 0.01) return null;
        const aspect = clamp((lonSpan * Math.max(0.2, Math.cos((north + south) * 0.5 * RAD))) / latSpan, 0.35, 2.8);
        const outW = clamp(Math.round(512 * Math.sqrt(aspect)), 360, 640);
        const outH = clamp(Math.round(outW / aspect), 270, 640);
        const buf = scratchImage && scratchImage.width === outW && scratchImage.height === outH ? scratchImage : new ImageData(outW, outH);
        const out32 = new Uint32Array(buf.data.buffer);
        out32.fill(0);

        const tiles = [ov, ...details.values()];
        for (const t of tiles) {
          t.pIdx = t.tile.polars.indexOf(polar);
          t.aIdx = day ? -2 : t.byFrame.get(frame);
        }

        const yN = mercY(north), ySpan = yN - mercY(south);
        const invW = lonSpan / (outW - 1), invH = ySpan / (outH - 1);
        const v = STAR_FIELD.veil[theme], hazInk = pack32(v), hazWash = pack32(v, Math.round(v[3] * HATCH_WASH));
        const hasDetails = details.size > 0, rowTy = (lat: number) => (hasDetails ? xcTileAddr(lat, -180) & 255 : 0);
        const sampleAt = (lat: number, ty: number, px: number, meta: boolean) => {
          const lon = lonNear(west + px * invW, 0);
          const t = hasDetails ? (details.get((clamp((((lon + 180) / 360) * DETAIL_N) | 0, 0, DETAIL_N - 1) << 8) | ty) ?? ov) : ov;
          return evalXcTileAt(t, lat, lon, frame, day, shape, polar, meta);
        };

        for (let py = 0; py < outH; py++) {
          const rowOff = py * outW, lat = invMercY(yN - py * invH), ty = rowTy(lat);
          for (let px = 0; px < outW; px++) {
            const s = sampleAt(lat, ty, px, false);
            if (s.status === 'hazard' && hatches) out32[rowOff + px] = hatchLine(px, py) ? hazInk : hazWash;
            else if (s.status === 'valid' && s.km >= XC_MIN_KM) out32[rowOff + px] = XC_RGBA32_LUT[Math.min(XC_LUT_SIZE - 1, (s.km * 4 + 0.5) | 0)]!;
          }
        }

        if (shape === 'open') {
          for (let py = 37; py < outH - 11; py += 74) {
            const lat = invMercY(yN - py * invH), ty = rowTy(lat);
            for (let px = 37; px < outW - 11; px += 74) {
              const s = sampleAt(lat, ty, px, true);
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
        return buf;
      };
      let image = cachedPaintKey === paintKey ? scratchImage : null;
      if (!image) {
        image = paintViewport();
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

    const gen = session;
    onFailed(hasVisibleDetailFailure(renderBounds) ? 'coarse' : false);
    onDisplay({
      build,
      frame,
      read(lat: number, lon: number): XcReading | null {
        if (gen !== session) return null;
        const wLon = lonNear(lon, 0), tileSrc = details.get(xcTileAddr(lat, wLon)) ?? ov;
        const s = evalXcTileAt(tileSrc, lat, wLon, frame, day, shape, polar, true);
        const t = day && s.peakMs !== null ? formatZoneTime(s.peakMs, tz, 'local') : '';
        const ok = s.status === 'valid';
        return {
          build, frame, layer: 'xc-distance',
          km: ok ? s.km : null,
          bearingDeg: ok ? s.bearingDeg : null,
          shape, status: s.status,
          ...(tileSrc === ov && detailSet.size > 0 ? { approximate: true } : {}),
          ...(t.length > 5 ? { peakTimeLabel: t.slice(-5) } : {})
        };
      }
    });
    onVisible();
  };

  const release = (addr: number) => {
    leases.get(addr)?.release();
    leases.delete(addr);
  };
  // Use the same center-first ordering for admission and eviction, including the render padding.
  const rank = (addr: number) => {
    const index = targets.indexOf(addr);
    return index < 0 ? MAX_CACHED_DETAIL_TILES : index;
  };
  const limit = (index: number, bytes: number) => {
    if (index < (refused?.index ?? MAX_CACHED_DETAIL_TILES)) refused = { index, bytes };
  };
  // Only completed tiles can yield their leases. Tile sizes vary with daylight coverage.
  const fits = (index: number, bytes: number) => {
    if (!budget) return true;
    let room = budget.backgroundLimit - budget.used;
    for (const addr of details.keys()) if (rank(addr) > index) room += leases.get(addr)!.bytes;
    return room >= bytes;
  };
  const evictAfter = (index: number) => {
    let victim: number | undefined;
    for (const addr of details.keys()) {
      const position = rank(addr);
      if (position > index) { victim = addr; index = position; }
    }
    if (victim === undefined) return false;
    if (budget) limit(index, leases.get(victim)!.bytes);
    details.delete(victim);
    release(victim);
    revision++;
    return true;
  };
  const reserve = (addr: number, bytes: number) => {
    const index = rank(addr);
    // Late offscreen responses may warm free slots, but never displace visible detail.
    if (index === MAX_CACHED_DETAIL_TILES && details.size === MAX_CACHED_DETAIL_TILES) return false;
    if (!budget) return true;
    const priority = addr === -1 ? 'foreground' : 'background';
    let lease = budget.reserve('xc-tiles', bytes, priority);
    if (!lease && addr === -1 && relieve) {
      relieve(bytes);
      lease = budget.reserve('xc-tiles', bytes, priority);
    }
    if (!lease && fits(index, bytes)) {
      while (!lease && evictAfter(index)) lease = budget.reserve('xc-tiles', bytes, priority);
    }
    if (lease) leases.set(addr, lease);
    // Capacity can return before the decoder finishes cancelling the refused stream.
    else limit(index, bytes);
    return !!lease;
  };

  const requestVisibleDetails = (build: PinnedBuild, gen: number, signal: AbortSignal) => {
    if (!overview || !detailSet.size || map.getZoom() < DETAIL_VIEW_MIN_ZOOM) return;
    const vb = computeRenderBounds();
    const centerLat = (vb[1] + vb[3]) * 0.5, centerLon = lonNear((vb[0] + vb[2]) * 0.5, 0);
    const cosLat = Math.max(0.15, Math.cos(centerLat * RAD));

    const candidates: [number, number][] = [];
    for (const addr of detailSet) {
      const tb = detailBounds(addr);
      if (!unwrappedOverlap(vb, tb)) continue;
      const dLon = (lonNear((tb[0] + tb[2]) * 0.5, centerLon) - centerLon) * cosLat;
      const dLat = (tb[1] + tb[3]) * 0.5 - centerLat;
      candidates.push([addr, dLon * dLon + dLat * dLat]);
    }
    const targetAddrs = candidates.sort((a, b) => a[1] - b[1] || a[0] - b[0]).slice(0, MAX_CACHED_DETAIL_TILES).map(c => c[0]);
    if (targetAddrs.length !== targets.length || targetAddrs.some((addr, i) => addr !== targets[i])) {
      targets = targetAddrs;
      refused = undefined;
    }

    if (refused && fits(refused.index, refused.bytes)) refused = undefined;
    let activeDetails = inflight.size - (inflight.has(-1) ? 1 : 0);
    for (const [index, addr] of targetAddrs.entries()) {
      if (refused && index >= refused.index) break;
      const kept = details.get(addr);
      if (kept) { details.delete(addr); details.set(addr, kept); continue; }
      if (inflight.has(addr) || failed.has(addr)) continue;
      if (activeDetails >= MAX_CONCURRENT_DETAIL_FETCHES) break;
      inflight.add(addr);
      activeDetails++;
      void fetchXcTile(clientOpts, build, { z: XC_DETAIL_ZOOM, x: addr >> 8, y: addr & 255, priority: 'background', signal,
        reserve: bytes => isLive(signal, gen) && reserve(addr, bytes) }).then(tile => {
        if (!isLive(signal, gen)) return;
        inflight.delete(addr);
        failed.delete(addr);
        details.set(addr, prepareXcTile(tile, build));
        if (details.size > MAX_CACHED_DETAIL_TILES) evictAfter(-1);
        revision++;
        paintCurrent();
        requestVisibleDetails(build, gen, signal);
      }, error => {
        if (!isLive(signal, gen)) return;
        inflight.delete(addr);
        if (!(error instanceof XcTileCapacityError)) failed.add(addr);
        release(addr);
        paintCurrent();
        requestVisibleDetails(build, gen, signal);
      });
    }
  };

  const syncView = () => {
    if (!active.peek()) { clearLayer(); return; }
    const build = buildSig.peek(), frame = frameSig.peek();
    if (!build || !frame) { clearLayer(true); return; }

    if (buildId !== build.manifest.buildId) {
      clearLayer(true);
      buildId = build.manifest.buildId;
    }
    controller ??= new AbortController();
    const gen = session, sig = controller.signal;
    const refresh = () => { paintCurrent(); requestVisibleDetails(build, gen, sig); };

    if (overview) { refresh(); return; }
    if (inflight.has(-1)) return;
    stopRetry();
    inflight.add(-1);
    void fetchXcTile(clientOpts, build, { z: XC_OVERVIEW_ZOOM, x: 0, y: 0, priority: 'foreground', signal: sig,
      reserve: bytes => isLive(sig, gen) && reserve(-1, bytes) }).then(ov => {
      if (!isLive(sig, gen)) return;
      inflight.delete(-1);
      overview = prepareXcTile(ov, build);
      detailSet.clear();
      for (const a of ov.detailTiles ?? []) detailSet.add(a);
      revision++;
      refresh();
    }, err => {
      if (!isLive(sig, gen)) return;
      inflight.delete(-1);
      release(-1);
      removeRaster();
      const code = err instanceof ApiError && err.status === 404 ? err.code : '';
      const notReady = code === 'xc-not-ready';
      const offlineMiss = code === 'device-miss' || ((!online.peek() || Boolean(build.fromDevice)) && (
        err instanceof TypeError || (err instanceof DOMException && err.name === 'TimeoutError')
      ));
      onFailed(notReady ? 'not-ready' : offlineMiss ? 'offline' : 'failed');
      // Refused for room, a 4xx other than not-ready, or an offline miss: waits for a pan or the link's return.
      if (notReady || !offlineMiss && !(err instanceof XcTileCapacityError) && !(err instanceof ApiError && err.status < 500)) {
        stopRetry();
        retryTimer = setTimeout(() => { retryTimer = null; if (active.peek()) syncView(); }, OVERVIEW_RETRY_MS);
      }
    });
  };

  const onStyleData = () => {
    if (!map.getSource(SOURCE_ID) || !map.getLayer(SOURCE_ID)) {
      uploadedPaintKey = null;
      if (active.peek() && overview) paintCurrent();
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
      if (active.peek() && overview) untracked(paintCurrent);
    }),
    effect(() => {
      const on = online.value;
      if (on && !wasOnline && active.peek()) {
        failed.clear(); refused = undefined;
        untracked(syncView);
      }
      wasOnline = on;
    }),
    effect(() => { setLayerOpacity(opacity.value); })
  ];

  const destroy = () => {
    for (const s of stops) s();
    map.off('styledata', onStyleData);
    clearLayer(true);
  };
  /** Loads an overview waiting on its retry, and failed detail tiles in view, now. */
  const retry = () => {
    if (!active.peek() || retryTimer === null && !failed.size) return;
    failed.clear();
    syncView();
  };
  return Object.assign(destroy, { retry });
}
