import type { ForecastRequestSpec, GeoPoint } from '@av/client';
import { paraglidingExcludedName, type Site } from '@av/client/sites';
import { setSnowglobeCacheTeardown, SNOWGLOBE_RADIUS_M } from '../../app/snowglobe-state';
import { constrainedNetwork, offWifi } from '../../platform/connection';
import { lruSet } from '../../platform/lru';
import { canDetectWifi, online } from '../../platform/network';
import {
  ensureSatelliteMeta, resolveSatelliteMode, sanitizeAttributionHtml, SATELLITE_CREDIT, SATELLITE_TILES,
  satelliteCreditsForView, satelliteMaxZoom, satelliteTileUrl, type SatelliteChoice
} from '../map/basemap';
import { DEM_TILES } from '@av/packs/sources';
import { TERRAIN_TILE_SIZE as DEM_TILE_SIZE, decodeTerrarium } from '@av/client/terrain';
import { lonNear, METRES_PER_DEGREE, worldY } from '../map/mercator';
import { RIDGE_BUILD, RIDGE_DETAIL_BUILD, RIDGE_MAX_ZOOM } from '../ridge/ridge-release';
import { CLIFF_SLOPE, RELIEF_MIN_M } from '../ridge/ridge-rules';
import {
  decodeDetail, decodeRidgeTile, hasDetail, readRidgeManifest,
  RIDGE_SIZE, RIDGE_ZOOM, type RidgeDetail, type RidgeTile
} from '../ridge/ridge-tile';
import { shortenSiteLabel, tilesFor, type SiteCatalog } from '../sites/site-catalog';

export { SNOWGLOBE_RADIUS_M };
export const SNOWGLOBE_EXAG = 1.24;
export const TERRAIN_GRID = 177;
export const FIELD_TEX_SIDE = 64;

const DEG_TO_RAD = Math.PI / 180;
const MAX_MERCATOR_TILES = 16;
const MAX_CACHED_DEM_TILES = 16;
const SATELLITE_CONCURRENCY = 8;

export interface TileRequestSource {
  readonly baseUrl: string;
  request(spec: ForecastRequestSpec): { readonly response: Promise<Response> };
}

export interface SnowglobeTerrain {
  readonly center: GeoPoint; readonly metresPerLon: number;
  readonly heights: Float32Array; readonly heightTex64: Float32Array;
  readonly minElevM: number; readonly maxElevM: number; readonly centerElevM: number;
  elevAt(eastM: number, northM: number): number;
}

export const lonScale = (lat: number): number => Math.max(1e-3, Math.cos(lat * DEG_TO_RAD)) * METRES_PER_DEGREE;

export function localToLatLon(center: GeoPoint, metresPerLon: number, eastM: number, northM: number): GeoPoint {
  return { lat: Math.max(-85, Math.min(85, center.lat + northM / METRES_PER_DEGREE)), lon: lonNear(center.lon + eastM / metresPerLon, 0) };
}

export function latLonToLocal(center: GeoPoint, metresPerLon: number, pt: GeoPoint): [number, number] {
  return [(lonNear(pt.lon, center.lon) - center.lon) * metresPerLon, (pt.lat - center.lat) * METRES_PER_DEGREE];
}

const mercNorm = (lat: number, lon: number): [number, number] => [(lonNear(lon, 0) + 180) / 360, worldY(lat, 1)];

function mercatorTileCount(westU: number, eastU: number, northV: number, southV: number, zoom: number): number {
  const n = 2 ** zoom;
  const tx0 = Math.floor(westU * n), tx1 = Math.floor((eastU < westU ? eastU + 1 : eastU) * n);
  const ty0 = Math.max(0, Math.floor(northV * n)), ty1 = Math.min(n - 1, Math.floor(southV * n));
  return Math.max(1, (tx1 - tx0 + 1) * (ty1 - ty0 + 1));
}

function pickBoundedZoom(westU: number, eastU: number, northV: number, southV: number, maxZoom: number, minZoom: number): number {
  let z = maxZoom;
  while (z > minZoom && mercatorTileCount(westU, eastU, northV, southV, z) > MAX_MERCATOR_TILES) z--;
  return z;
}

const demTileCache = new Map<string, Promise<Int16Array | null>>();

export function clearSnowglobeTileCaches(): void {
  demTileCache.clear();
  ridgeManifestCache = null;
}

setSnowglobeCacheTeardown(clearSnowglobeTileCaches);

function fetchDemTile(z: number, x: number, y: number): Promise<Int16Array | null> {
  const n = 2 ** z, wx = ((x % n) + n) % n;
  if (y < 0 || y >= n) return Promise.resolve(null);
  const key = `${z}/${wx}/${y}`, hit = demTileCache.get(key);
  if (hit) { lruSet(demTileCache, key, hit, MAX_CACHED_DEM_TILES); return hit; }
  const url = DEM_TILES[0]!.replace('{z}', String(z)).replace('{x}', String(wx)).replace('{y}', String(y));
  const req = fetch(url, { mode: 'cors', signal: AbortSignal.timeout(10_000) })
    .then(res => (res.ok ? res.blob() : null))
    .then(blob => (blob ? decodeTerrarium(blob) : null))
    .then(decoded => { if (!decoded && demTileCache.get(key) === req) demTileCache.delete(key); return decoded; })
    .catch(() => { if (demTileCache.get(key) === req) demTileCache.delete(key); return null; });
  lruSet(demTileCache, key, req, MAX_CACHED_DEM_TILES);
  return req;
}

/** Loads Terrarium `z11` (or `z10` offline) over the 30 km basin, returning `null` when DEM tiles fail. */
export async function loadSnowglobeTerrain(center: GeoPoint, signal: AbortSignal): Promise<SnowglobeTerrain | null> {
  const metresPerLon = lonScale(center.lat), pad = SNOWGLOBE_RADIUS_M + 240;
  const sw = localToLatLon(center, metresPerLon, -pad, -pad), ne = localToLatLon(center, metresPerLon, pad, pad);
  const [u0, v1] = mercNorm(sw.lat, sw.lon), [rawU1, v0] = mercNorm(ne.lat, ne.lon);
  const u1 = rawU1 < u0 ? rawU1 + 1 : rawU1;

  const loadAtZoom = async (zoom: number): Promise<Map<string, Int16Array> | null> => {
    if (signal.aborted) return null;
    const n = 2 ** zoom, tx0 = Math.floor(u0 * n), tx1 = Math.floor(u1 * n);
    const ty0 = Math.max(0, Math.floor(v0 * n)), ty1 = Math.min(n - 1, Math.floor(v1 * n));
    const entries: Array<readonly [string, Promise<Int16Array | null>]> = [];
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) {
      const wx = ((tx % n) + n) % n;
      entries.push([`${wx}/${ty}`, fetchDemTile(zoom, wx, ty)]);
    }
    const settled = await Promise.all(entries.map(async ([k, p]) => [k, await p] as const));
    if (signal.aborted) return null;
    const map = new Map<string, Int16Array>();
    for (const [k, data] of settled) { if (!data) return null; map.set(k, data); }
    return map;
  };

  const isOnline = online.peek() !== false;
  let zoom = pickBoundedZoom(u0, u1, v0, v1, isOnline ? 11 : 10, 5);
  let tiles = await loadAtZoom(zoom);
  if (!tiles && isOnline && zoom > 10 && !signal.aborted) {
    zoom = pickBoundedZoom(u0, u1, v0, v1, 10, 5);
    tiles = await loadAtZoom(zoom);
  }
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');
  if (!tiles) return null;

  const loadedTiles = tiles, totalPx = (2 ** zoom) * DEM_TILE_SIZE;
  const readPx = (px: number, py: number): number => {
    const wpx = ((px % totalPx) + totalPx) % totalPx, cpy = Math.max(0, Math.min(totalPx - 1, py));
    const tx = Math.floor(wpx / DEM_TILE_SIZE), ty = Math.floor(cpy / DEM_TILE_SIZE);
    const tile = loadedTiles.get(`${tx}/${ty}`);
    return tile ? (tile[(cpy - ty * DEM_TILE_SIZE) * DEM_TILE_SIZE + (wpx - tx * DEM_TILE_SIZE)] ?? 0) : 0;
  };
  const sampleMercator = (lat: number, lon: number): number => {
    const [u, v] = mercNorm(lat, lon), gx = u * totalPx - 0.5, gy = v * totalPx - 0.5;
    const x0 = Math.floor(gx), y0 = Math.floor(gy), fx = gx - x0, fy = gy - y0;
    return (readPx(x0, y0) * (1 - fx) + readPx(x0 + 1, y0) * fx) * (1 - fy) + (readPx(x0, y0 + 1) * (1 - fx) + readPx(x0 + 1, y0 + 1) * fx) * fy;
  };

  const heights = new Float32Array(TERRAIN_GRID * TERRAIN_GRID);
  let minElevM = Infinity, maxElevM = -Infinity;
  for (let row = 0; row < TERRAIN_GRID; row++) {
    const northM = ((row / (TERRAIN_GRID - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
    for (let col = 0; col < TERRAIN_GRID; col++) {
      const eastM = ((col / (TERRAIN_GRID - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
      const pt = localToLatLon(center, metresPerLon, eastM, northM);
      const h = sampleMercator(pt.lat, pt.lon);
      heights[row * TERRAIN_GRID + col] = h;
      if (eastM * eastM + northM * northM <= SNOWGLOBE_RADIUS_M * SNOWGLOBE_RADIUS_M) {
        if (h < minElevM) minElevM = h;
        if (h > maxElevM) maxElevM = h;
      }
    }
  }
  if (!Number.isFinite(minElevM)) return null;

  const elevAt = (eastM: number, northM: number): number => {
    const u = Math.max(0, Math.min(1, (eastM / SNOWGLOBE_RADIUS_M + 1) * 0.5)) * (TERRAIN_GRID - 1);
    const v = Math.max(0, Math.min(1, (northM / SNOWGLOBE_RADIUS_M + 1) * 0.5)) * (TERRAIN_GRID - 1);
    const x0 = Math.min(TERRAIN_GRID - 2, Math.floor(u)), y0 = Math.min(TERRAIN_GRID - 2, Math.floor(v));
    const fx = u - x0, fy = v - y0, i00 = y0 * TERRAIN_GRID + x0;
    return (heights[i00]! * (1 - fx) + heights[i00 + 1]! * fx) * (1 - fy) + (heights[i00 + TERRAIN_GRID]! * (1 - fx) + heights[i00 + TERRAIN_GRID + 1]! * fx) * fy;
  };

  const heightTex64 = new Float32Array(FIELD_TEX_SIDE * FIELD_TEX_SIDE);
  for (let r = 0; r < FIELD_TEX_SIDE; r++) {
    const northM = ((r / (FIELD_TEX_SIDE - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
    for (let c = 0; c < FIELD_TEX_SIDE; c++) heightTex64[r * FIELD_TEX_SIDE + c] = elevAt(((c / (FIELD_TEX_SIDE - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M, northM);
  }
  return { center, metresPerLon, heights, heightTex64, minElevM, maxElevM, centerElevM: elevAt(0, 0), elevAt };
}

/** Constrained-safe satellite drape (`<= 16` tiles per pass; single `z11` pass on mobile/cellular, two-pass on desktop Wi-Fi). */
export async function loadSnowglobeSatellite(
  terrain: SnowglobeTerrain,
  satelliteChoice: SatelliteChoice | undefined,
  validTime: string | null,
  isMobile: boolean,
  signal: AbortSignal,
  onUpdate: (canvas: HTMLCanvasElement, credits: readonly string[]) => void,
  tilesUrl = SATELLITE_TILES
): Promise<void> {
  if (signal.aborted || !tilesUrl || online.peek() === false || constrainedNetwork()) return;
  const navConn = (globalThis.navigator as { connection?: { effectiveType?: string } } | undefined)?.connection;
  const singlePass = isMobile || (canDetectWifi() && offWifi()) || navConn?.effectiveType === '3g';
  const sw = localToLatLon(terrain.center, terrain.metresPerLon, -SNOWGLOBE_RADIUS_M, -SNOWGLOBE_RADIUS_M);
  const ne = localToLatLon(terrain.center, terrain.metresPerLon, SNOWGLOBE_RADIUS_M, SNOWGLOBE_RADIUS_M);
  const bounds: readonly [number, number, number, number] = [sw.lon, sw.lat, ne.lon, ne.lat];

  let activeZoom = singlePass ? 11 : 12, canvasReady = false;
  const size = singlePass ? 1024 : 1280, canvas = document.createElement('canvas');
  canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const pending = ensureSatelliteMeta(() => {
    if (canvasReady && !signal.aborted) {
      const refreshed = satelliteCreditsForView(bounds, activeZoom, resolveSatelliteMode(satelliteChoice, validTime, undefined, tilesUrl), tilesUrl);
      onUpdate(canvas, refreshed.length ? refreshed : [sanitizeAttributionHtml(SATELLITE_CREDIT)]);
    }
  }, tilesUrl);
  if (pending) {
    let timer: ReturnType<typeof setTimeout> | undefined, onAbort: (() => void) | undefined;
    try {
      await Promise.race([
        pending,
        new Promise<void>(resolve => {
          timer = setTimeout(resolve, 450);
          onAbort = () => resolve();
          signal.addEventListener('abort', onAbort, { once: true });
        })
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
    if (signal.aborted) return;
  }

  const mode = resolveSatelliteMode(satelliteChoice, validTime, undefined, tilesUrl), maxCatalogZoom = satelliteMaxZoom(mode, tilesUrl);
  const template = satelliteTileUrl(tilesUrl, mode);
  const [uWest, vSouth] = mercNorm(sw.lat, sw.lon), [rawEast, vNorth] = mercNorm(ne.lat, ne.lon);
  const uEast = rawEast < uWest ? rawEast + 1 : rawEast;
  const uSpan = Math.max(1e-6, uEast - uWest), vSpan = Math.max(1e-6, vSouth - vNorth);

  const paintRegion = async (targetCtx: CanvasRenderingContext2D, zoom: number, regWest: number, regEast: number, regNorth: number, regSouth: number, outSize: number): Promise<boolean> => {
    const n = 2 ** zoom, tx0 = Math.floor(regWest * n), tx1 = Math.floor(regEast * n);
    const ty0 = Math.max(0, Math.floor(regNorth * n)), ty1 = Math.min(n - 1, Math.floor(regSouth * n));
    const rUSpan = Math.max(1e-6, regEast - regWest), rVSpan = Math.max(1e-6, regSouth - regNorth);
    const coords: Array<readonly [number, number, number]> = [];
    for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) coords.push([tx, ty, ((tx % n) + n) % n]);
    let painted = false, cursor = 0;
    const lane = async () => {
      while (cursor < coords.length && !signal.aborted) {
        const [tx, ty, wx] = coords[cursor++]!;
        const url = template.replaceAll('{z}', String(zoom)).replaceAll('{x}', String(wx)).replaceAll('{y}', String(ty));
        const tileSignal = typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, AbortSignal.timeout(8_000)]) : signal;
        const ok = await fetch(url, { signal: tileSignal })
          .then(res => (res.ok ? res.blob() : null))
          .then(blob => (blob ? createImageBitmap(blob) : null))
          .then(bmp => {
            if (!bmp || signal.aborted) { bmp?.close(); return false; }
            const x0 = ((tx / n - regWest) / rUSpan) * outSize, x1 = (((tx + 1) / n - regWest) / rUSpan) * outSize;
            const y0 = ((ty / n - regNorth) / rVSpan) * outSize, y1 = (((ty + 1) / n - regNorth) / rVSpan) * outSize;
            targetCtx.drawImage(bmp, x0, y0, x1 - x0 + 0.6, y1 - y0 + 0.6);
            bmp.close();
            return true;
          })
          .catch(() => false);
        if (ok) painted = true;
      }
    };
    await Promise.all(Array.from({ length: Math.min(SATELLITE_CONCURRENCY, coords.length) }, lane));
    return painted;
  };

  const wideZoom = pickBoundedZoom(uWest, uEast, vNorth, vSouth, Math.min(maxCatalogZoom, singlePass ? 11 : 12), 5);
  if (await paintRegion(ctx, wideZoom, uWest, uEast, vNorth, vSouth, size) && !signal.aborted) {
    canvasReady = true; activeZoom = wideZoom;
    const credits = satelliteCreditsForView(bounds, wideZoom, mode, tilesUrl);
    onUpdate(canvas, credits.length ? credits : [sanitizeAttributionHtml(SATELLITE_CREDIT)]);
  }
  if (singlePass || signal.aborted) return;

  const innerR = 7_500;
  const innerSw = localToLatLon(terrain.center, terrain.metresPerLon, -innerR, -innerR);
  const innerNe = localToLatLon(terrain.center, terrain.metresPerLon, innerR, innerR);
  const [rawIuW, ivS] = mercNorm(innerSw.lat, innerSw.lon), [rawIuE, ivN] = mercNorm(innerNe.lat, innerNe.lon);
  const wrap = rawIuW < uWest ? 1 : 0, iuW = rawIuW + wrap, iuE = (rawIuE < rawIuW ? rawIuE + 1 : rawIuE) + wrap;
  const coreZoom = pickBoundedZoom(iuW, iuE, ivN, ivS, Math.min(maxCatalogZoom, 13), wideZoom);
  if (coreZoom <= wideZoom) return;

  const innerSize = 1024, innerCanvas = document.createElement('canvas');
  innerCanvas.width = innerSize; innerCanvas.height = innerSize;
  const innerCtx = innerCanvas.getContext('2d');
  if (innerCtx && await paintRegion(innerCtx, coreZoom, iuW, iuE, ivN, ivS, innerSize) && !signal.aborted) {
    innerCtx.globalCompositeOperation = 'destination-in';
    const half = innerSize * 0.5, grad = innerCtx.createRadialGradient(half, half, half * 0.62, half, half, half * 0.98);
    grad.addColorStop(0, '#000'); grad.addColorStop(1, 'transparent');
    innerCtx.fillStyle = grad; innerCtx.fillRect(0, 0, innerSize, innerSize);
    ctx.drawImage(innerCanvas, ((iuW - uWest) / uSpan) * size, ((ivN - vNorth) / vSpan) * size, ((iuE - iuW) / uSpan) * size, ((ivS - ivN) / vSpan) * size);
    canvasReady = true; activeZoom = coreZoom;
    const credits = satelliteCreditsForView(bounds, coreZoom, mode, tilesUrl);
    onUpdate(canvas, credits.length ? credits : [sanitizeAttributionHtml(SATELLITE_CREDIT)]);
  }
}

async function requestRidgeBytes(tileSource: TileRequestSource | undefined, baseUrl: string, buildId: string, path: string, signal: AbortSignal): Promise<Uint8Array | null> {
  if (!buildId) return null;
  const url = `${baseUrl.replace(/\/+$/, '')}/v1/terrain/ridge/${buildId}/${path}`;
  const reqSignal = typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, AbortSignal.timeout(10_000)]) : signal;
  try {
    const res = tileSource
      ? await tileSource.request({ url, priority: 'foreground', init: { signal: reqSignal }, kind: 'raster', maxResponseBytes: 1 << 20 }).response
      : await fetch(url, { signal: reqSignal });
    if (!res.ok) { await res.body?.cancel(); return null; }
    return new Uint8Array(await res.arrayBuffer());
  } catch { return null; }
}

let ridgeManifestCache: {
  key: string;
  promise: Promise<{ base: Awaited<ReturnType<typeof readRidgeManifest>> | null; detail: Awaited<ReturnType<typeof readRidgeManifest>> | null }>;
} | null = null;

function getRidgeManifests(tileSource: TileRequestSource | undefined, baseUrl: string) {
  const key = `${baseUrl}|${RIDGE_BUILD}|${RIDGE_DETAIL_BUILD}`;
  if (ridgeManifestCache?.key === key) return ridgeManifestCache.promise;
  const timeoutSignal = AbortSignal.timeout(10_000);
  const promise = (async () => {
    if (!RIDGE_BUILD) return { base: null, detail: null };
    const [baseBytes, detailBytes] = await Promise.all([
      requestRidgeBytes(tileSource, baseUrl, RIDGE_BUILD, 'manifest', timeoutSignal),
      RIDGE_DETAIL_BUILD ? requestRidgeBytes(tileSource, baseUrl, RIDGE_DETAIL_BUILD, 'manifest', timeoutSignal) : Promise.resolve(null)
    ]);
    const [base, detail] = await Promise.all([
      baseBytes ? readRidgeManifest(baseBytes, false).catch(() => null) : Promise.resolve(null),
      detailBytes ? readRidgeManifest(detailBytes, true).catch(() => null) : Promise.resolve(null)
    ]);
    if ((!base || (Boolean(RIDGE_DETAIL_BUILD) && !detail)) && ridgeManifestCache?.key === key) ridgeManifestCache = null;
    return { base, detail };
  })();
  ridgeManifestCache = { key, promise };
  return promise;
}

const N10 = 2 ** RIDGE_ZOOM;
const manifestBit = (plane: Uint8Array, x: number, y: number): boolean =>
  x >= 0 && y >= 0 && x < N10 && y < N10 && ((plane[(y * N10 + x) >> 3]! >> (x & 7)) & 1) === 1;

/** Samples 50 m ridge `w/U` east/north response, `rix`, `relief`, and `cliff` status onto a `96 x 96` `RGBA8` grid. */
export async function loadSnowglobeRidge(
  terrain: SnowglobeTerrain,
  tileSource: TileRequestSource | undefined,
  baseUrl: string,
  signal: AbortSignal
): Promise<{ readonly side: number; readonly rgba: Uint8Array; readonly unknown: boolean } | null> {
  if (!RIDGE_BUILD || online.peek() === false) return null;
  const manifests = await getRidgeManifests(tileSource, baseUrl);
  if (signal.aborted || !manifests.base) return null;

  const sw = localToLatLon(terrain.center, terrain.metresPerLon, -SNOWGLOBE_RADIUS_M, -SNOWGLOBE_RADIUS_M);
  const ne = localToLatLon(terrain.center, terrain.metresPerLon, SNOWGLOBE_RADIUS_M, SNOWGLOBE_RADIUS_M);
  const [u0, v1] = mercNorm(sw.lat, sw.lon), [rawU1, v0] = mercNorm(ne.lat, ne.lon);
  const u1 = rawU1 < u0 ? rawU1 + 1 : rawU1;
  if (mercatorTileCount(u0, u1, v0, v1, RIDGE_ZOOM) > MAX_MERCATOR_TILES) return null;

  const wantDetail = Boolean(RIDGE_DETAIL_BUILD && manifests.detail && mercatorTileCount(u0, u1, v0, v1, RIDGE_MAX_ZOOM) <= MAX_MERCATOR_TILES);
  const tx0_10 = Math.floor(u0 * N10), tx1_10 = Math.floor(u1 * N10);
  const ty0_10 = Math.max(0, Math.floor(v0 * N10)), ty1_10 = Math.min(N10 - 1, Math.floor(v1 * N10));

  const decoded10 = new Map<string, RidgeTile>(), pending10 = new Map<string, Promise<RidgeTile | null>>();
  let unknown = false;

  const loadBase10 = (bx: number, by: number): Promise<RidgeTile | null> => {
    const k10 = `${bx}/${by}`, existing = pending10.get(k10);
    if (existing) return existing;
    if (!manifestBit(manifests.base!.built, bx, by) || !manifestBit(manifests.base!.stored, bx, by)) {
      const p = Promise.resolve(null); pending10.set(k10, p); return p;
    }
    const p = requestRidgeBytes(tileSource, baseUrl, RIDGE_BUILD, `${RIDGE_ZOOM}/${bx}/${by}`, signal)
      .then(bytes => (bytes ? decodeRidgeTile(bytes, { x: bx, y: by }).catch(() => null) : null))
      .then(tile => { if (tile) decoded10.set(k10, tile); else if (!signal.aborted) unknown = true; return tile; });
    pending10.set(k10, p);
    return p;
  };

  const jobs: Array<Promise<unknown>> = [];
  for (let ty = ty0_10; ty <= ty1_10; ty++) for (let tx = tx0_10; tx <= tx1_10; tx++) jobs.push(loadBase10(((tx % N10) + N10) % N10, ty));

  const decoded11 = new Map<string, RidgeDetail>();
  if (wantDetail && manifests.detail) {
    const n11 = 2 ** RIDGE_MAX_ZOOM, tx0_11 = Math.floor(u0 * n11), tx1_11 = Math.floor(u1 * n11);
    const ty0_11 = Math.max(0, Math.floor(v0 * n11)), ty1_11 = Math.min(n11 - 1, Math.floor(v1 * n11));
    for (let ty = ty0_11; ty <= ty1_11; ty++) for (let tx = tx0_11; tx <= tx1_11; tx++) {
      const wx = ((tx % n11) + n11) % n11;
      if (!hasDetail(manifests.detail, wx, ty)) continue;
      jobs.push(
        requestRidgeBytes(tileSource, baseUrl, RIDGE_DETAIL_BUILD, `${RIDGE_MAX_ZOOM}/${wx}/${ty}`, signal)
          .then(bytes => (bytes ? decodeDetail(bytes, { x: wx, y: ty }).catch(() => null) : null))
          .then(tile => { if (tile) decoded11.set(`${wx}/${ty}`, tile); })
      );
    }
  }

  await Promise.all(jobs);
  if (signal.aborted) return null;

  const side = 96, rgba = new Uint8Array(side * side * 4), n11 = 2 ** RIDGE_MAX_ZOOM, cliffSq = CLIFF_SLOPE * CLIFF_SLOPE;
  const setNeutral = (idx: number, alpha: number) => { rgba[idx] = 128; rgba[idx + 1] = 128; rgba[idx + 2] = 0; rgba[idx + 3] = alpha; };

  for (let row = 0; row < side; row++) {
    const northM = ((row / (side - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
    for (let col = 0; col < side; col++) {
      const eastM = ((col / (side - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
      const pt = localToLatLon(terrain.center, terrain.metresPerLon, eastM, northM);
      const [u, v] = mercNorm(pt.lat, pt.lon), gx10 = u * N10 * RIDGE_SIZE, gy10 = v * N10 * RIDGE_SIZE;
      const tx10 = ((Math.floor(gx10 / RIDGE_SIZE) % N10) + N10) % N10;
      const ty10 = Math.max(0, Math.min(N10 - 1, Math.floor(gy10 / RIDGE_SIZE))), outIdx = (row * side + col) * 4;

      if (!manifestBit(manifests.base.built, tx10, ty10)) {
        const polar = Math.abs(pt.lat) > 70;
        if (polar) unknown = true;
        setNeutral(outIdx, polar ? 0 : 128);
        continue;
      }
      if (!manifestBit(manifests.base.stored, tx10, ty10)) { setNeutral(outIdx, 128); continue; }
      const tile10 = decoded10.get(`${tx10}/${ty10}`);
      if (!tile10) { setNeutral(outIdx, 0); continue; }

      const lx10 = Math.max(0, Math.min(RIDGE_SIZE - 1, Math.floor(gx10 - Math.floor(gx10 / RIDGE_SIZE) * RIDGE_SIZE)));
      const ly10 = Math.max(0, Math.min(RIDGE_SIZE - 1, Math.floor(gy10 - ty10 * RIDGE_SIZE)));
      if ((tile10.relief[(ly10 >> 2) * 128 + (lx10 >> 2)] ?? 0) < RELIEF_MIN_M) { setNeutral(outIdx, 128); continue; }

      const idx10 = ly10 * RIDGE_SIZE + lx10;
      let eastResp = (tile10.east[idx10] ?? 0) * tile10.step, northResp = (tile10.north[idx10] ?? 0) * tile10.step;
      let cliff = eastResp * eastResp + northResp * northResp > cliffSq;

      if (wantDetail) {
        const gx11 = u * n11 * RIDGE_SIZE, gy11 = v * n11 * RIDGE_SIZE;
        const tx11 = ((Math.floor(gx11 / RIDGE_SIZE) % n11) + n11) % n11;
        const ty11 = Math.max(0, Math.min(n11 - 1, Math.floor(gy11 / RIDGE_SIZE)));
        const tile11 = decoded11.get(`${tx11}/${ty11}`);
        if (tile11) {
          const lx11 = Math.max(0, Math.min(RIDGE_SIZE - 1, Math.floor(gx11 - Math.floor(gx11 / RIDGE_SIZE) * RIDGE_SIZE)));
          const ly11 = Math.max(0, Math.min(RIDGE_SIZE - 1, Math.floor(gy11 - ty11 * RIDGE_SIZE)));
          const idx11 = ly11 * RIDGE_SIZE + lx11;
          const e11 = (tile11.east[idx11] ?? 0) * tile11.step, n11v = (tile11.north[idx11] ?? 0) * tile11.step;
          cliff ||= e11 * e11 + n11v * n11v > cliffSq;
          if (Math.hypot(e11, n11v) < Math.hypot(eastResp, northResp)) { eastResp = e11; northResp = n11v; }
        }
      }

      const rix = tile10.rix[(ly10 >> 4) * 32 + (lx10 >> 4)] ?? 0;
      rgba[outIdx] = cliff ? 128 : Math.max(0, Math.min(255, Math.round(128 + eastResp * 110)));
      rgba[outIdx + 1] = cliff ? 128 : Math.max(0, Math.min(255, Math.round(128 + northResp * 110)));
      rgba[outIdx + 2] = Math.max(0, Math.min(255, Math.round(rix * 255)));
      rgba[outIdx + 3] = cliff ? 0 : 255;
    }
  }
  return { side, rgba, unknown };
}

export interface SnowglobeLaunchPoi {
  readonly name: string; readonly shortName: string; readonly lat: number; readonly lon: number;
  readonly eastM: number; readonly northM: number; readonly elevM: number;
  readonly wind?: number; readonly windEstimated?: boolean; readonly own?: boolean;
}

export interface SnowglobeAirspaceRing {
  readonly points: ReadonlyArray<readonly [number, number]>;
  readonly clipEdge: ReadonlyArray<boolean>;
}

export interface SnowglobeAirspaceVolume {
  readonly id: string; readonly kind: 'ctl' | 'nogo' | 'danger' | 'radio';
  readonly cls: string; readonly label: string;
  readonly floorM: number; readonly ceilingM: number;
  readonly floorAglM: number | null; readonly ceilingAglM: number | null;
  readonly surfaceFloor: boolean; readonly limitsFlight: boolean;
  readonly parts: ReadonlyArray<ReadonlyArray<SnowglobeAirspaceRing>>;
}

/** Loads catalogued (when `sitesVisible` is true) and saved launch POIs inside the 30 km 3D basin via `SiteCatalog`. */
export async function loadSnowglobeLaunchPois(
  terrain: SnowglobeTerrain,
  signal: AbortSignal,
  siteCatalog?: SiteCatalog | null,
  sitesVisible = true
): Promise<readonly SnowglobeLaunchPoi[]> {
  if (!siteCatalog || signal.aborted) return [];
  if (sitesVisible) {
    const sw = localToLatLon(terrain.center, terrain.metresPerLon, -SNOWGLOBE_RADIUS_M, -SNOWGLOBE_RADIUS_M);
    const ne = localToLatLon(terrain.center, terrain.metresPerLon, SNOWGLOBE_RADIUS_M, SNOWGLOBE_RADIUS_M);
    const keys = tilesFor({ west: sw.lon, south: sw.lat, east: ne.lon, north: ne.lat }, terrain.center).slice(0, 4);
    if (keys.length) {
      let timer: ReturnType<typeof setTimeout> | undefined, onAbort: (() => void) | undefined;
      await Promise.race([
        Promise.all(keys.map(k => siteCatalog.loadTile(k))).then(() => undefined),
        new Promise<void>(resolve => {
          timer = setTimeout(resolve, 2_500);
          onAbort = () => resolve();
          signal.addEventListener('abort', onAbort, { once: true });
        })
      ]);
      if (timer !== undefined) clearTimeout(timer);
      if (onAbort) signal.removeEventListener('abort', onAbort);
    }
    if (signal.aborted) return [];
  }

  const sourceSites: Iterable<Site> = sitesVisible ? siteCatalog.sites() : siteCatalog.savedSites();
  const maxR = SNOWGLOBE_RADIUS_M * 0.88;
  const candidates: Array<{ readonly poi: SnowglobeLaunchPoi; readonly distM: number }> = [];
  for (const s of sourceSites) {
    const rawName = s.name?.trim() ?? '';
    if (!rawName || (!s.own && paraglidingExcludedName(rawName))) continue;
    const [eastM, northM] = latLonToLocal(terrain.center, terrain.metresPerLon, s);
    const distM = Math.hypot(eastM, northM);
    if (distM > maxR) continue;
    candidates.push({
      distM,
      poi: {
        name: rawName, shortName: shortenSiteLabel(rawName), lat: s.lat, lon: s.lon,
        eastM, northM, elevM: terrain.elevAt(eastM, northM),
        ...(s.wind ? { wind: s.wind } : {}),
        ...(s.wind && s.windEstimated ? { windEstimated: true } : {}),
        ...(s.own ? { own: true } : {})
      }
    });
  }
  candidates.sort((a, b) => a.distM - b.distM);

  const kept: SnowglobeLaunchPoi[] = [];
  for (const { poi } of candidates) {
    if (kept.length >= 18) break;
    if (kept.some(prev => Math.hypot(prev.eastM - poi.eastM, prev.northM - poi.northM) < 220)) continue;
    kept.push(poi);
  }
  return kept;
}

/** Loads 3D OpenAIP airspace volumes overlapping the 30 km basin via `airspace-query`. */
export async function loadSnowglobeAirspace3D(
  terrain: SnowglobeTerrain,
  levels: readonly { readonly pressureHpa: number | null; readonly heightM: number | null }[] | undefined,
  signal: AbortSignal
): Promise<{ readonly volumes: readonly SnowglobeAirspaceVolume[]; readonly unknown: boolean }> {
  const aq = await import('../airspace/airspace-query').catch(() => null);
  if (!aq || signal.aborted) return { volumes: [], unknown: true };
  const mPerUnit = aq.metresPerTileUnit(terrain.center.lat);
  if (!(mPerUnit > 0)) return { volumes: [], unknown: false };
  const rM = SNOWGLOBE_RADIUS_M * 0.96, rUnits = rM / mPerUnit;
  let loadFailed = false;
  const around = await aq.tilesAround(terrain.center.lat, terrain.center.lon, rM).catch(() => { loadFailed = true; return []; });
  if (signal.aborted) return { volumes: [], unknown: false };
  if (loadFailed || !around.length) return { volumes: [], unknown: loadFailed };

  const extent = aq.TILE_EXTENT;
  const isTileBorder = (ax: number, ay: number, bx: number, by: number): boolean =>
    (ax <= 2 && bx <= 2) || (ax >= extent - 2 && bx >= extent - 2) || (ay <= 2 && by <= 2) || (ay >= extent - 2 && by >= extent - 2);

  let unknown = false;
  const byId = new Map<string, Omit<SnowglobeAirspaceVolume, 'id' | 'parts'> & { parts: Array<Array<SnowglobeAirspaceRing>> }>();

  for (const { cx, cy, parts } of around) {
    if (!parts) { unknown = true; continue; }
    for (const part of parts) {
      const { props, box, rings } = part;
      const k = props.k, hasEquip = props.e === 5 || props.e === 6;
      if (k === 'notice' || (k === 'radio' && !hasEquip)) continue;
      if (cx + rUnits < box[0] || cx - rUnits > box[2] || cy + rUnits < box[1] || cy - rUnits > box[3]) continue;

      let entry = byId.get(props.id);
      if (!entry) {
        const { floor, ceiling } = aq.limits(props);
        const doesLimit = aq.limitsFlight(k, props.c, ceiling.u === 'UNL');
        if (!hasEquip && !doesLimit) continue;
        const surfaceFloor = aq.isSurface(floor);
        const floorAglM = !surfaceFloor && floor.u !== 'UNL' && floor.u !== 'FL' && floor.d === 'GND' ? aq.limitMetres(floor) : null;
        const ceilingAglM = ceiling.u !== 'UNL' && ceiling.u !== 'FL' && ceiling.d === 'GND' ? aq.limitMetres(ceiling) : null;
        const resolveAlt = (lim: typeof floor, isCeil: boolean, aglM: number | null): number => {
          if (lim.u === 'UNL') return terrain.maxElevM + 6_500;
          if (!isCeil && surfaceFloor) return 0;
          if (lim.u === 'FL') return (levels?.length ? aq.flightLevelM(levels, lim.v) : null) ?? (isCeil ? aq.ceilingHighM(lim, 0) : aq.floorLowM(lim));
          return aglM !== null ? terrain.centerElevM + aglM : aq.limitMetres(lim);
        };
        const floorM = resolveAlt(floor, false, floorAglM);
        const ceilingM = Math.max(floorM + 120, resolveAlt(ceiling, true, ceilingAglM));
        const rawTag = aq.tagText(props.s || props.n, props.c, floor, ceiling).trim();
        const equipWord = props.e === 5 ? 'TMZ' : props.e === 6 ? 'RMZ' : '';
        const label = equipWord && !rawTag.toUpperCase().startsWith(equipWord) ? `${equipWord} ${rawTag}`.trim() : rawTag;
        entry = { kind: k, cls: props.c, label, floorM, ceilingM, floorAglM, ceilingAglM, surfaceFloor, limitsFlight: doesLimit, parts: [] };
        byId.set(props.id, entry);
      }

      const partRings: SnowglobeAirspaceRing[] = [];
      for (const ring of rings) {
        const rawPts: Array<{ readonly e: number; readonly n: number; readonly tx: number; readonly ty: number }> = [];
        const decimateSq = ring.length > 10 ? 110 * 110 : 4 * 4;
        let lastE = Infinity, lastN = Infinity;
        for (let idx = 0; idx < ring.length; idx++) {
          const pt = ring[idx]!, eM = (pt.x - cx) * mPerUnit, nM = (cy - pt.y) * mPerUnit;
          if (idx === 0 || idx === ring.length - 1 || (eM - lastE) ** 2 + (nM - lastN) ** 2 >= decimateSq) {
            rawPts.push({ e: eM, n: nM, tx: pt.x, ty: pt.y });
            lastE = eM; lastN = nM;
          }
        }
        if (rawPts.length >= 3) {
          const first = rawPts[0]!, last = rawPts[rawPts.length - 1]!;
          if ((first.e - last.e) ** 2 + (first.n - last.n) ** 2 > 9) rawPts.push(first);
          if (rawPts.length >= 4) {
            const points: Array<readonly [number, number]> = rawPts.map(p => [p.e, p.n]);
            const clipEdge: boolean[] = [];
            for (let i = 0; i + 1 < rawPts.length; i++) clipEdge.push(isTileBorder(rawPts[i]!.tx, rawPts[i]!.ty, rawPts[i + 1]!.tx, rawPts[i + 1]!.ty));
            partRings.push({ points, clipEdge });
          }
        }
      }
      if (partRings.length > 0) entry.parts.push(partRings);
    }
  }

  const volumes = [...byId.entries()].filter(([, v]) => v.parts.length > 0).map(([id, v]) => ({ id, ...v })).sort((a, b) => a.floorM - b.floorM);
  return { volumes, unknown };
}
