import type { ForecastRequestSpec, GeoPoint } from '@av/client';
import { eachRow, validSection, type SiteIndex } from '@av/client/sites';
import { lruSet } from '../../platform/lru';
import {
  ensureSatelliteMeta,
  resolveSatelliteMode,
  SATELLITE_CREDIT,
  SATELLITE_TILES,
  satelliteCreditsForView,
  satelliteTileUrl,
  type SatelliteChoice
} from '../map/basemap';
import { DEM_TILE_SIZE, DEM_TILES } from '../map/dem';
import { decodeTerrarium } from '../map/dem-decode';
import { RIDGE_BUILD, RIDGE_DETAIL_BUILD, RIDGE_MAX_ZOOM } from '../ridge/ridge-release';
import {
  decodeDetail,
  decodeRidgeTile,
  hasDetail,
  readRidgeManifest,
  RIDGE_SIZE,
  RIDGE_ZOOM,
  type RidgeDetail
} from '../ridge/ridge-tile';
import { paraglidingExcludedName, tilesFor } from '../sites/site-catalog';
import { SITE_TILES } from '../sites/site-tiles';

/** Radius of the circular 3D terrain basin in metres (30.0 km diameter). */
export const SNOWGLOBE_RADIUS_M = 15_000;
/** Vertical relief exaggeration shared across terrain, lift mesh, clouds, transect, and wind vectors. */
export const SNOWGLOBE_EXAG = 1.24;
/** Terrain DEM sampling grid dimension (`TERRAIN_GRID x TERRAIN_GRID`, ~170 m vertex spacing across 30 km). */
export const TERRAIN_GRID = 177;
/** Upsampled lift-mesh / DEM lookup texture side (`64 x 64`). */
export const FIELD_TEX_SIDE = 64;

const METRES_PER_LAT = 111_320;
const DEG_TO_RAD = Math.PI / 180;
const MAX_CACHED_DEM_TILES = 48;

export interface TileRequestSource {
  readonly baseUrl: string;
  request(spec: ForecastRequestSpec): { readonly response: Promise<Response> };
}

export interface SnowglobeTerrain {
  readonly center: GeoPoint;
  readonly metresPerLon: number;
  readonly heights: Float32Array;
  readonly heightTex64: Float32Array;
  readonly minElevM: number;
  readonly maxElevM: number;
  readonly centerElevM: number;
  elevAt(eastM: number, northM: number): number;
}

function lonScale(lat: number): number {
  return Math.max(1e-3, Math.cos(lat * DEG_TO_RAD)) * METRES_PER_LAT;
}

export function localToLatLon(center: GeoPoint, metresPerLon: number, eastM: number, northM: number): GeoPoint {
  const lat = Math.max(-85, Math.min(85, center.lat + northM / METRES_PER_LAT));
  let lon = center.lon + eastM / metresPerLon;
  if (lon > 180) lon -= 360;
  else if (lon < -180) lon += 360;
  return { lat, lon };
}

export function latLonToLocal(center: GeoPoint, metresPerLon: number, pt: GeoPoint): [number, number] {
  let dLon = pt.lon - center.lon;
  if (dLon > 180) dLon -= 360;
  else if (dLon < -180) dLon += 360;
  return [dLon * metresPerLon, (pt.lat - center.lat) * METRES_PER_LAT];
}

function latLonToMercatorNorm(lat: number, lon: number): [number, number] {
  const x = (lon + 180) / 360;
  const sinLat = Math.sin(Math.max(-85.051128, Math.min(85.051128, lat)) * DEG_TO_RAD);
  const y = 0.5 - Math.log((1 + sinLat) / (1 - sinLat)) / (4 * Math.PI);
  return [x, y];
}

const demTileCache = new Map<string, Promise<Int16Array | null>>();

function fetchDemTile(z: number, x: number, y: number): Promise<Int16Array | null> {
  const n = 2 ** z;
  const wx = ((x % n) + n) % n;
  if (y < 0 || y >= n) return Promise.resolve(null);
  const key = `${z}/${wx}/${y}`;
  const hit = demTileCache.get(key);
  if (hit) {
    lruSet(demTileCache, key, hit, MAX_CACHED_DEM_TILES);
    return hit;
  }
  const url = DEM_TILES[0]!.replace('{z}', String(z)).replace('{x}', String(wx)).replace('{y}', String(y));
  const req = fetch(url, { mode: 'cors' })
    .then(res => (res.ok ? res.blob() : null))
    .then(blob => (blob ? decodeTerrarium(blob) : null))
    .then(decoded => {
      if (!decoded && demTileCache.get(key) === req) demTileCache.delete(key);
      return decoded;
    })
    .catch(() => {
      if (demTileCache.get(key) === req) demTileCache.delete(key);
      return null;
    });
  lruSet(demTileCache, key, req, MAX_CACHED_DEM_TILES);
  return req;
}

/** Loads Terrarium `z12` (with `z11` fallback) DEM via `DEM_TILES` over the `12 km` snowglobe disc. */
export async function loadSnowglobeTerrain(center: GeoPoint, signal: AbortSignal): Promise<SnowglobeTerrain> {
  const metresPerLon = lonScale(center.lat);
  const pad = SNOWGLOBE_RADIUS_M + 240;
  const sw = localToLatLon(center, metresPerLon, -pad, -pad);
  const ne = localToLatLon(center, metresPerLon, pad, pad);

  const loadAtZoom = async (zoom: number): Promise<Map<string, Int16Array> | null> => {
    const n = 2 ** zoom;
    const [u0, v1] = latLonToMercatorNorm(sw.lat, sw.lon);
    const [u1, v0] = latLonToMercatorNorm(ne.lat, ne.lon);
    const tx0 = Math.floor(u0 * n);
    let tx1 = Math.floor(u1 * n);
    if (tx1 < tx0) tx1 += n;
    const ty0 = Math.max(0, Math.floor(v0 * n));
    const ty1 = Math.min(n - 1, Math.floor(v1 * n));
    const entries: Array<readonly [string, Promise<Int16Array | null>]> = [];
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const wx = ((tx % n) + n) % n;
        entries.push([`${wx}/${ty}`, fetchDemTile(zoom, wx, ty)]);
      }
    }
    const map = new Map<string, Int16Array>();
    const settled = await Promise.all(entries.map(async ([k, p]) => [k, await p] as const));
    for (const [k, data] of settled) {
      if (!data) return null;
      map.set(k, data);
    }
    return map;
  };

  let zoom = 11;
  let tiles = await loadAtZoom(11);
  if (!tiles && !signal.aborted) {
    zoom = 10;
    tiles = await loadAtZoom(10);
  }
  if (signal.aborted) throw new DOMException('Aborted', 'AbortError');

  const sampleMercator = (lat: number, lon: number): number => {
    if (!tiles) return 0;
    const n = 2 ** zoom;
    const [u, v] = latLonToMercatorNorm(lat, lon);
    const gx = u * n * DEM_TILE_SIZE - 0.5;
    const gy = v * n * DEM_TILE_SIZE - 0.5;
    const readPx = (px: number, py: number): number => {
      const totalPx = n * DEM_TILE_SIZE;
      const wpx = ((px % totalPx) + totalPx) % totalPx;
      const cpy = Math.max(0, Math.min(totalPx - 1, py));
      const tx = Math.floor(wpx / DEM_TILE_SIZE);
      const ty = Math.floor(cpy / DEM_TILE_SIZE);
      const tile = tiles.get(`${tx}/${ty}`);
      if (!tile) return 0;
      const lx = wpx - tx * DEM_TILE_SIZE;
      const ly = cpy - ty * DEM_TILE_SIZE;
      return tile[ly * DEM_TILE_SIZE + lx] ?? 0;
    };
    const x0 = Math.floor(gx), y0 = Math.floor(gy);
    const fx = gx - x0, fy = gy - y0;
    const h00 = readPx(x0, y0), h10 = readPx(x0 + 1, y0);
    const h01 = readPx(x0, y0 + 1), h11 = readPx(x0 + 1, y0 + 1);
    return (h00 * (1 - fx) + h10 * fx) * (1 - fy) + (h01 * (1 - fx) + h11 * fx) * fy;
  };

  const heights = new Float32Array(TERRAIN_GRID * TERRAIN_GRID);
  let minElevM = Infinity;
  let maxElevM = -Infinity;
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
  if (!Number.isFinite(minElevM)) { minElevM = 0; maxElevM = 500; }

  const elevAt = (eastM: number, northM: number): number => {
    const u = Math.max(0, Math.min(1, (eastM / SNOWGLOBE_RADIUS_M + 1) * 0.5)) * (TERRAIN_GRID - 1);
    const v = Math.max(0, Math.min(1, (northM / SNOWGLOBE_RADIUS_M + 1) * 0.5)) * (TERRAIN_GRID - 1);
    const x0 = Math.min(TERRAIN_GRID - 2, Math.floor(u));
    const y0 = Math.min(TERRAIN_GRID - 2, Math.floor(v));
    const fx = u - x0, fy = v - y0;
    const i00 = y0 * TERRAIN_GRID + x0;
    return (heights[i00]! * (1 - fx) + heights[i00 + 1]! * fx) * (1 - fy)
      + (heights[i00 + TERRAIN_GRID]! * (1 - fx) + heights[i00 + TERRAIN_GRID + 1]! * fx) * fy;
  };

  const heightTex64 = new Float32Array(FIELD_TEX_SIDE * FIELD_TEX_SIDE);
  for (let r = 0; r < FIELD_TEX_SIDE; r++) {
    const northM = ((r / (FIELD_TEX_SIDE - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
    for (let c = 0; c < FIELD_TEX_SIDE; c++) {
      const eastM = ((c / (FIELD_TEX_SIDE - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
      heightTex64[r * FIELD_TEX_SIDE + c] = elevAt(eastM, northM);
    }
  }

  const centerElevM = elevAt(0, 0);
  return { center, metresPerLon, heights, heightTex64, minElevM, maxElevM, centerElevM, elevAt };
}

/**
 * Progressive multi-resolution satellite drape via `basemap.ts` (`SATELLITE_TILES`):
 * 1) Fast `z12` panorama across the full `30 km` mountain basin,
 * 2) Radial-feathered `z13`/`z14` high-detail launch core over the inner `7.5 km` radius.
 */
export async function loadSnowglobeSatellite(
  terrain: SnowglobeTerrain,
  satelliteChoice: SatelliteChoice | undefined,
  validTime: string | null,
  isMobile: boolean,
  signal: AbortSignal,
  onUpdate: (canvas: HTMLCanvasElement, credits: readonly string[]) => void
): Promise<void> {
  if (!SATELLITE_TILES) return;
  ensureSatelliteMeta();
  const mode = resolveSatelliteMode(satelliteChoice, validTime);
  const template = satelliteTileUrl(SATELLITE_TILES, mode);
  const sw = localToLatLon(terrain.center, terrain.metresPerLon, -SNOWGLOBE_RADIUS_M, -SNOWGLOBE_RADIUS_M);
  const ne = localToLatLon(terrain.center, terrain.metresPerLon, SNOWGLOBE_RADIUS_M, SNOWGLOBE_RADIUS_M);
  const bounds: readonly [number, number, number, number] = [sw.lon, sw.lat, ne.lon, ne.lat];

  const [uWest, vSouth] = latLonToMercatorNorm(sw.lat, sw.lon);
  const [rawEast, vNorth] = latLonToMercatorNorm(ne.lat, ne.lon);
  const uEast = rawEast < uWest ? rawEast + 1 : rawEast;
  const uSpan = Math.max(1e-6, uEast - uWest);
  const vSpan = Math.max(1e-6, vSouth - vNorth);

  const size = isMobile ? 1280 : 2048;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const paintRegion = async (
    targetCtx: CanvasRenderingContext2D,
    zoom: number,
    regWest: number,
    regEast: number,
    regNorth: number,
    regSouth: number,
    outW: number,
    outH: number
  ): Promise<boolean> => {
    const n = 2 ** zoom;
    const tx0 = Math.floor(regWest * n);
    const tx1 = Math.floor(regEast * n);
    const ty0 = Math.max(0, Math.floor(regNorth * n));
    const ty1 = Math.min(n - 1, Math.floor(regSouth * n));
    const rUSpan = Math.max(1e-6, regEast - regWest);
    const rVSpan = Math.max(1e-6, regSouth - regNorth);
    const jobs: Array<Promise<boolean>> = [];
    for (let ty = ty0; ty <= ty1; ty++) {
      for (let tx = tx0; tx <= tx1; tx++) {
        const wx = ((tx % n) + n) % n;
        const url = template
          .replaceAll('{z}', String(zoom))
          .replaceAll('{x}', String(wx))
          .replaceAll('{y}', String(ty));
        jobs.push(
          fetch(url, { signal })
            .then(res => (res.ok ? res.blob() : null))
            .then(blob => (blob ? createImageBitmap(blob) : null))
            .then(bmp => {
              if (!bmp || signal.aborted) { bmp?.close(); return false; }
              const x0 = ((tx / n - regWest) / rUSpan) * outW;
              const x1 = (((tx + 1) / n - regWest) / rUSpan) * outW;
              const y0 = ((ty / n - regNorth) / rVSpan) * outH;
              const y1 = (((ty + 1) / n - regNorth) / rVSpan) * outH;
              targetCtx.drawImage(bmp, x0, y0, x1 - x0 + 0.6, y1 - y0 + 0.6);
              bmp.close();
              return true;
            })
            .catch(() => false)
        );
      }
    }
    const results = await Promise.all(jobs);
    return results.some(Boolean);
  };

  const wideZoom = isMobile ? 11 : 12;
  const wideOk = await paintRegion(ctx, wideZoom, uWest, uEast, vNorth, vSouth, size, size);
  if (signal.aborted) return;
  if (wideOk) {
    onUpdate(canvas, satelliteCreditsForView(bounds, wideZoom, mode));
  }

  // Sharp inner 7.5 km launch core with radial feather so there is zero square zoom boundary
  const innerR = 7500;
  const innerSw = localToLatLon(terrain.center, terrain.metresPerLon, -innerR, -innerR);
  const innerNe = localToLatLon(terrain.center, terrain.metresPerLon, innerR, innerR);
  const [iuW, ivS] = latLonToMercatorNorm(innerSw.lat, innerSw.lon);
  const [rawIuE, ivN] = latLonToMercatorNorm(innerNe.lat, innerNe.lon);
  const iuE = rawIuE < iuW ? rawIuE + 1 : rawIuE;
  const innerSize = isMobile ? 768 : 1024;
  const innerCanvas = document.createElement('canvas');
  innerCanvas.width = innerSize;
  innerCanvas.height = innerSize;
  const innerCtx = innerCanvas.getContext('2d');
  const coreZoom = mode === 'base' && !isMobile ? 14 : 13;
  if (innerCtx) {
    const coreOk = await paintRegion(innerCtx, coreZoom, iuW, iuE, ivN, ivS, innerSize, innerSize);
    if (!signal.aborted && coreOk) {
      innerCtx.globalCompositeOperation = 'destination-in';
      const half = innerSize * 0.5;
      const grad = innerCtx.createRadialGradient(half, half, half * 0.62, half, half, half * 0.98);
      grad.addColorStop(0, '#000');
      grad.addColorStop(1, 'transparent');
      innerCtx.fillStyle = grad;
      innerCtx.fillRect(0, 0, innerSize, innerSize);

      const dx = ((iuW - uWest) / uSpan) * size;
      const dy = ((ivN - vNorth) / vSpan) * size;
      const dw = ((iuE - iuW) / uSpan) * size;
      const dh = ((ivS - ivN) / vSpan) * size;
      ctx.drawImage(innerCanvas, dx, dy, dw, dh);
      const credits = satelliteCreditsForView(bounds, coreZoom, mode);
      onUpdate(canvas, credits.length ? credits : [SATELLITE_CREDIT]);
      return;
    }
  }
  if (!signal.aborted && wideOk) {
    const credits = satelliteCreditsForView(bounds, wideZoom, mode);
    onUpdate(canvas, credits.length ? credits : [SATELLITE_CREDIT]);
  }
}

async function requestRidgeBytes(
  tileSource: TileRequestSource | undefined,
  baseUrl: string,
  buildId: string,
  path: string,
  signal: AbortSignal
): Promise<Uint8Array | null> {
  if (!buildId) return null;
  const url = `${baseUrl.replace(/\/+$/, '')}/v1/terrain/ridge/${buildId}/${path}`;
  try {
    const res = tileSource
      ? await tileSource.request({ url, priority: 'foreground', init: { signal }, kind: 'raster', maxResponseBytes: 1 << 20 }).response
      : await fetch(url, { signal });
    if (!res.ok) {
      await res.body?.cancel();
      return null;
    }
    return new Uint8Array(await res.arrayBuffer());
  } catch {
    return null;
  }
}

let ridgeManifestCache: {
  key: string;
  promise: Promise<{
    base: Awaited<ReturnType<typeof readRidgeManifest>> | null;
    detail: Awaited<ReturnType<typeof readRidgeManifest>> | null;
  }>;
} | null = null;

function getRidgeManifests(tileSource: TileRequestSource | undefined, baseUrl: string, signal: AbortSignal) {
  const key = `${baseUrl}|${RIDGE_BUILD}|${RIDGE_DETAIL_BUILD}`;
  if (ridgeManifestCache?.key === key) return ridgeManifestCache.promise;
  const promise = (async () => {
    if (!RIDGE_BUILD) return { base: null, detail: null };
    const [baseBytes, detailBytes] = await Promise.all([
      requestRidgeBytes(tileSource, baseUrl, RIDGE_BUILD, 'manifest', signal),
      RIDGE_DETAIL_BUILD ? requestRidgeBytes(tileSource, baseUrl, RIDGE_DETAIL_BUILD, 'manifest', signal) : Promise.resolve(null)
    ]);
    const [base, detail] = await Promise.all([
      baseBytes ? readRidgeManifest(baseBytes, false).catch(() => null) : Promise.resolve(null),
      detailBytes ? readRidgeManifest(detailBytes, true).catch(() => null) : Promise.resolve(null)
    ]);
    if (!base) ridgeManifestCache = null;
    return { base, detail };
  })();
  ridgeManifestCache = { key, promise };
  return promise;
}

/** Samples 50 m ridge `w/U` east/north response via `/v1/terrain/ridge/...` onto a `96 x 96` `RGBA8` texture. */
export async function loadSnowglobeRidge(
  terrain: SnowglobeTerrain,
  tileSource: TileRequestSource | undefined,
  baseUrl: string,
  signal: AbortSignal
): Promise<{ readonly side: number; readonly rgba: Uint8Array } | null> {
  if (!RIDGE_BUILD) return null;
  const manifests = await getRidgeManifests(tileSource, baseUrl, signal);
  if (signal.aborted || !manifests.base) return null;

  const sw = localToLatLon(terrain.center, terrain.metresPerLon, -SNOWGLOBE_RADIUS_M, -SNOWGLOBE_RADIUS_M);
  const ne = localToLatLon(terrain.center, terrain.metresPerLon, SNOWGLOBE_RADIUS_M, SNOWGLOBE_RADIUS_M);

  const useDetail = Boolean(RIDGE_DETAIL_BUILD && manifests.detail);
  const zoom = useDetail ? RIDGE_MAX_ZOOM : RIDGE_ZOOM;
  const n = 2 ** zoom;
  const [u0, v1] = latLonToMercatorNorm(sw.lat, sw.lon);
  const [u1, v0] = latLonToMercatorNorm(ne.lat, ne.lon);
  const tx0 = Math.floor(u0 * n);
  let tx1 = Math.floor(u1 * n);
  if (tx1 < tx0) tx1 += n;
  const ty0 = Math.max(0, Math.floor(v0 * n));
  const ty1 = Math.min(n - 1, Math.floor(v1 * n));

  const decoded = new Map<string, RidgeDetail>();
  const jobs: Array<Promise<void>> = [];
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) {
      const wx = ((tx % n) + n) % n;
      jobs.push((async () => {
        if (useDetail && manifests.detail && hasDetail(manifests.detail, wx, ty)) {
          const bytes = await requestRidgeBytes(tileSource, baseUrl, RIDGE_DETAIL_BUILD, `${RIDGE_MAX_ZOOM}/${wx}/${ty}`, signal);
          if (bytes) {
            const tile = await decodeDetail(bytes, { x: wx, y: ty }).catch(() => null);
            if (tile) { decoded.set(`${RIDGE_MAX_ZOOM}/${wx}/${ty}`, tile); return; }
          }
        }
        const bx = useDetail ? wx >> 1 : wx;
        const by = useDetail ? ty >> 1 : ty;
        const key10 = `${RIDGE_ZOOM}/${bx}/${by}`;
        if (decoded.has(key10)) return;
        const bytes = await requestRidgeBytes(tileSource, baseUrl, RIDGE_BUILD, `${RIDGE_ZOOM}/${bx}/${by}`, signal);
        if (bytes) {
          const tile = await decodeRidgeTile(bytes, { x: bx, y: by }).catch(() => null);
          if (tile) decoded.set(key10, tile);
        }
      })());
    }
  }
  await Promise.all(jobs);
  if (signal.aborted || !decoded.size) return null;

  const side = 96;
  const rgba = new Uint8Array(side * side * 4);
  for (let row = 0; row < side; row++) {
    const northM = ((row / (side - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
    for (let col = 0; col < side; col++) {
      const eastM = ((col / (side - 1)) * 2 - 1) * SNOWGLOBE_RADIUS_M;
      const pt = localToLatLon(terrain.center, terrain.metresPerLon, eastM, northM);
      const [u, v] = latLonToMercatorNorm(pt.lat, pt.lon);
      let eastResp = 0, northResp = 0;
      const sampleZoom = (z: number): boolean => {
        const nz = 2 ** z;
        const gx = u * nz * RIDGE_SIZE;
        const gy = v * nz * RIDGE_SIZE;
        const tx = ((Math.floor(gx / RIDGE_SIZE) % nz) + nz) % nz;
        const ty = Math.max(0, Math.min(nz - 1, Math.floor(gy / RIDGE_SIZE)));
        const tile = decoded.get(`${z}/${tx}/${ty}`);
        if (!tile) return false;
        const lx = Math.max(0, Math.min(RIDGE_SIZE - 1, Math.floor(gx - Math.floor(gx / RIDGE_SIZE) * RIDGE_SIZE)));
        const ly = Math.max(0, Math.min(RIDGE_SIZE - 1, Math.floor(gy - ty * RIDGE_SIZE)));
        const idx = ly * RIDGE_SIZE + lx;
        eastResp = (tile.east[idx] ?? 0) * tile.step;
        northResp = (tile.north[idx] ?? 0) * tile.step;
        return true;
      };
      if (!sampleZoom(RIDGE_MAX_ZOOM)) sampleZoom(RIDGE_ZOOM);
      const outIdx = (row * side + col) * 4;
      rgba[outIdx] = Math.max(0, Math.min(255, Math.round(128 + eastResp * 110)));
      rgba[outIdx + 1] = Math.max(0, Math.min(255, Math.round(128 + northResp * 110)));
      rgba[outIdx + 2] = 0;
      rgba[outIdx + 3] = 255;
    }
  }
  return { side, rgba };
}

export interface SnowglobeLaunchPoi {
  readonly name: string;
  readonly shortName: string;
  readonly lat: number;
  readonly lon: number;
  readonly eastM: number;
  readonly northM: number;
  readonly elevM: number;
  readonly wind?: number;
  readonly windEstimated?: boolean;
}

export interface SnowglobeAirspaceVolume {
  readonly id: string;
  readonly kind: 'ctl' | 'nogo' | 'danger' | 'radio';
  readonly cls: string;
  readonly label: string;
  readonly floorM: number;
  readonly ceilingM: number;
  readonly surfaceFloor: boolean;
  readonly rings: ReadonlyArray<ReadonlyArray<readonly [number, number]>>;
}

const rawSiteTileCache = new Map<number, Promise<ReadonlyArray<{ readonly name: string; readonly lat: number; readonly lon: number; readonly wind: number; readonly est: boolean }>>>();

function shortenLaunchName(name: string): string {
  const dash = name.lastIndexOf(' - ');
  if (dash > 0 && name.length - (dash + 3) >= 3) return name.slice(dash + 3).trim();
  return name.trim();
}

/** Loads catalogued paragliding/hang-gliding launch POIs inside the 30 km 3D basin from published `z6` site tiles. */
export async function loadSnowglobeLaunchPois(
  terrain: SnowglobeTerrain,
  signal: AbortSignal
): Promise<readonly SnowglobeLaunchPoi[]> {
  const sw = localToLatLon(terrain.center, terrain.metresPerLon, -SNOWGLOBE_RADIUS_M, -SNOWGLOBE_RADIUS_M);
  const ne = localToLatLon(terrain.center, terrain.metresPerLon, SNOWGLOBE_RADIUS_M, SNOWGLOBE_RADIUS_M);
  const keys = tilesFor({ west: sw.lon, south: sw.lat, east: ne.lon, north: ne.lat }, terrain.center).slice(0, 4);
  if (!keys.length) return [];

  const loadKey = (key: number) => {
    const cached = rawSiteTileCache.get(key);
    if (cached) return cached;
    const job = fetch(`/sites/${SITE_TILES.version}/${key}.json`)
      .then(res => (res.ok ? (res.json() as Promise<Pick<SiteIndex, 'pge' | 'osm'>>) : null))
      .then(body => {
        if (!body) return [];
        const rows: Array<{ readonly name: string; readonly lat: number; readonly lon: number; readonly wind: number; readonly est: boolean }> = [];
        for (const section of [body.pge, body.osm].filter(validSection)) {
          eachRow(section, (i, lat, lon) => {
            const rawName = section.name[i]?.trim() ?? '';
            if (!rawName || paraglidingExcludedName(rawName)) return;
            rows.push({
              name: rawName,
              lat,
              lon,
              wind: section.wind?.[i] ?? 0,
              est: Boolean(section.est?.[i])
            });
          });
        }
        return rows;
      })
      .catch(() => {
        rawSiteTileCache.delete(key);
        return [];
      });
    rawSiteTileCache.set(key, job);
    return job;
  };

  const lists = await Promise.all(keys.map(loadKey));
  if (signal.aborted) return [];

  const maxR = SNOWGLOBE_RADIUS_M * 0.88;
  const candidates: Array<SnowglobeLaunchPoi & { readonly distM: number }> = [];
  for (const list of lists) {
    for (const s of list) {
      const [eastM, northM] = latLonToLocal(terrain.center, terrain.metresPerLon, s);
      const distM = Math.hypot(eastM, northM);
      if (distM > maxR) continue;
      candidates.push({
        name: s.name,
        shortName: shortenLaunchName(s.name),
        lat: s.lat,
        lon: s.lon,
        eastM,
        northM,
        elevM: terrain.elevAt(eastM, northM),
        ...(s.wind ? { wind: s.wind } : {}),
        ...(s.wind && s.est ? { windEstimated: true } : {}),
        distM
      });
    }
  }
  candidates.sort((a, b) => a.distM - b.distM);

  const kept: SnowglobeLaunchPoi[] = [];
  for (const c of candidates) {
    if (kept.length >= 18) break;
    if (kept.some(prev => Math.hypot(prev.eastM - c.eastM, prev.northM - c.northM) < 220)) continue;
    kept.push({
      name: c.name,
      shortName: c.shortName,
      lat: c.lat,
      lon: c.lon,
      eastM: c.eastM,
      northM: c.northM,
      elevM: c.elevM,
      ...(c.wind ? { wind: c.wind } : {}),
      ...(c.windEstimated ? { windEstimated: true } : {})
    });
  }
  return kept;
}

/**
 * Loads 3D OpenAIP airspace volumes (`ctl`, `nogo`, `danger`, and `TMZ`/`RMZ`) overlapping the 30 km 3D basin
 * via Windmark's lazy `airspace-query` module, resolving floors & ceilings in metres MSL.
 */
export async function loadSnowglobeAirspace3D(
  terrain: SnowglobeTerrain,
  levels: readonly { readonly pressureHpa: number | null; readonly heightM: number | null }[] | undefined,
  signal: AbortSignal
): Promise<readonly SnowglobeAirspaceVolume[]> {
  const aq = await import('../airspace/airspace-query').catch(() => null);
  if (!aq || signal.aborted) return [];
  const mPerUnit = aq.metresPerTileUnit(terrain.center.lat);
  if (!(mPerUnit > 0)) return [];
  const rM = SNOWGLOBE_RADIUS_M * 0.96;
  const rUnits = rM / mPerUnit;
  const around = await aq.tilesAround(terrain.center.lat, terrain.center.lon, rM).catch(() => []);
  if (signal.aborted || !around.length) return [];

  const byId = new Map<string, {
    kind: 'ctl' | 'nogo' | 'danger' | 'radio';
    cls: string;
    label: string;
    floorM: number;
    ceilingM: number;
    surfaceFloor: boolean;
    rings: Array<Array<readonly [number, number]>>;
  }>();

  for (const { cx, cy, parts } of around) {
    if (!parts) continue;
    for (const part of parts) {
      const { props, box, rings } = part;
      const k = props.k;
      const hasEquip = props.e === 5 || props.e === 6;
      if (k === 'notice' || (k === 'radio' && !hasEquip)) continue;
      if (cx + rUnits < box[0] || cx - rUnits > box[2] || cy + rUnits < box[1] || cy - rUnits > box[3]) continue;

      let entry = byId.get(props.id);
      if (!entry) {
        const { floor, ceiling } = aq.limits(props);
        if (!hasEquip && !aq.limitsFlight(k, props.c, ceiling.u === 'UNL')) continue;
        const surfaceFloor = aq.isSurface(floor);
        // Sample representative ground elevation under the part's bounding box inside the basin for GND/AGL shelves
        const midE = Math.max(-rM, Math.min(rM, (((box[0] + box[2]) * 0.5) - cx) * mPerUnit));
        const midN = Math.max(-rM, Math.min(rM, (cy - ((box[1] + box[3]) * 0.5)) * mPerUnit));
        const refGnd = terrain.elevAt(midE, midN);

        const resolveAlt = (lim: typeof floor, isCeil: boolean): number => {
          if (lim.u === 'UNL') return terrain.maxElevM + 6_500;
          if (!isCeil && surfaceFloor) return 0;
          if (lim.u === 'FL') {
            return (levels?.length ? aq.flightLevelM(levels, lim.v) : null)
              ?? (isCeil ? aq.ceilingHighM(lim, 0) : aq.floorLowM(lim));
          }
          if (lim.d === 'GND') return aq.limitMetres(lim) + refGnd;
          return aq.limitMetres(lim);
        };

        const floorM = resolveAlt(floor, false);
        const ceilingM = Math.max(floorM + 120, resolveAlt(ceiling, true));
        const equipPrefix = props.e === 5 ? 'TMZ ' : props.e === 6 ? 'RMZ ' : '';
        const label = `${equipPrefix}${aq.tagText(props.s || props.n, props.c, floor, ceiling)}`.trim();

        entry = {
          kind: k,
          cls: props.c,
          label,
          floorM,
          ceilingM,
          surfaceFloor,
          rings: []
        };
        byId.set(props.id, entry);
      }

      for (const ring of rings) {
        const localRing: Array<readonly [number, number]> = [];
        let lastE = Infinity, lastN = Infinity;
        for (const pt of ring) {
          const eM = (pt.x - cx) * mPerUnit;
          const nM = (cy - pt.y) * mPerUnit;
          if (!localRing.length || (eM - lastE) ** 2 + (nM - lastN) ** 2 >= 140 * 140) {
            localRing.push([eM, nM]);
            lastE = eM;
            lastN = nM;
          }
        }
        if (localRing.length >= 3) {
          // Ensure closed ring
          const first = localRing[0]!, last = localRing[localRing.length - 1]!;
          if ((first[0] - last[0]) ** 2 + (first[1] - last[1]) ** 2 > 25) {
            localRing.push(first);
          }
          entry.rings.push(localRing);
        }
      }
    }
  }

  return [...byId.entries()]
    .filter(([, v]) => v.rings.length > 0)
    .map(([id, v]) => ({ id, ...v }))
    .sort((a, b) => a.floorM - b.floorM);
}
