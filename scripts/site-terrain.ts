// Launch terrain for `pnpm sites:build`: altitude, the sectors a launch faces and its ridge faces, from Copernicus GLO-30.
import { existsSync } from 'node:fs';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { fromUrl } from 'geotiff';
import pRetry from 'p-retry';
import { demFaces, RIDGE_OFFSETS_M, type DemFace } from './ridge-terrain';
import { FACING_FROM_M, FACING_MIN_DROP_M, FACING_SHARE, FACING_STEP_M, FACING_TO_M, facingSectors } from '../apps/preview/src/features/sites/site-facing';

const ORIGIN = 'https://copernicus-dem-30m.s3.amazonaws.com';
/** Ground sampled around a launch, metres: the ridge descriptor's outer ring (1 km) and a cell. */
const WINDOW_M = 1050;
/** Ground lower than this (m) is no sea for the ridge faces. */
const BELOW_SEA_M = -10;
/** Tags the cache file, so one from other settings is read again; bump the leading number when `launchGround`, `patchWindow` or `demFaces` logic changes. */
const CACHE_VERSION = `4:${WINDOW_M}:${FACING_FROM_M}-${FACING_TO_M}/${FACING_STEP_M}:${FACING_MIN_DROP_M}:${FACING_SHARE}`;

/**
 * A launch's ground: altitude in metres above EGM2008 (0 where unknown), two bits per sector it faces (2 good) and,
 * where it stands on one, the ridge's faces before the launch's sectors (`ridgeFor`).
 */
export interface LaunchTerrain { readonly altitudeM: number; readonly wind: number; readonly ridge?: readonly DemFace[] }

/**
 * A patch of elevations (row-major from the north-west) around a point at column `x`, row `y`, cells `dxM` by `dyM` metres;
 * `noData` marks cells without ground.
 */
interface TerrainPatch { readonly z: ArrayLike<number>; readonly width: number; readonly height: number; readonly x: number; readonly y: number; readonly dxM: number; readonly dyM: number; readonly noData?: number | null }

/** The patch's elevation at (`x`, `y`), or NaN where any cell it blends has no ground. */
function bilinear(patch: TerrainPatch, x: number, y: number): number {
  const { z, width, height, noData } = patch, cx = Math.min(Math.max(x, 0), width - 1.001), cy = Math.min(Math.max(y, 0), height - 1.001);
  const i = Math.floor(cx), j = Math.floor(cy), fx = cx - i, fy = cy - j, at = (dx: number, dy: number) => {
    const value = z[(j + dy) * width + i + dx]!;
    return Number.isFinite(value) && value !== noData ? value : NaN;
  };
  return at(0, 0) * (1 - fx) * (1 - fy) + at(1, 0) * fx * (1 - fy) + at(0, 1) * (1 - fx) * fy + at(1, 1) * fx * fy;
}

/**
 * The patch's elevation at the launch, and the sectors it faces: for 16 bearings, the mean fall from the launch to the
 * ground 100–500 m out; each compass sector weighs its centre bearing half and its two edges a quarter. Wind from a
 * faced sector blows up the slope. A patch that stops short of 500 m on any side (a launch by a tile edge), or with no
 * ground anywhere it reads, gives no sectors; no ground at the launch also gives no altitude.
 */
export function launchGround(patch: TerrainPatch): LaunchTerrain {
  const { x, y, width, height } = patch, z0 = bilinear(patch, x, y), falls: number[] = [];
  if (Number.isNaN(z0)) return { altitudeM: 0, wind: 0 };
  // Sea reads 0 m. Unread: a sample off the patch (past the DEM tile's edge), and land far below sea level (the Dead Sea
  // rift), which would read as sea.
  const ridge = demFaces(RIDGE_OFFSETS_M.map(([east, north]) => {
    const px = x + east / patch.dxM, py = y - north / patch.dyM, z = px >= 0 && py >= 0 && px <= width - 1 && py <= height - 1 ? bilinear(patch, px, py) : Number.NaN;
    return z >= BELOW_SEA_M ? Math.max(0, z) : Number.NaN;
  }));
  const ground = { altitudeM: Math.round(z0), ...(ridge.length ? { ridge } : {}) };
  const rx = FACING_TO_M / patch.dxM, ry = FACING_TO_M / patch.dyM;
  if (x < rx || y < ry || x + rx > width - 1 || y + ry > height - 1) return { ...ground, wind: 0 };
  for (let k = 0; k < 16; k++) {
    const bearing = k * Math.PI / 8;
    let sum = 0, count = 0;
    for (let r = FACING_FROM_M; r <= FACING_TO_M; r += FACING_STEP_M, count++) sum += bilinear(patch, x + r * Math.sin(bearing) / patch.dxM, y - r * Math.cos(bearing) / patch.dyM);
    falls.push(z0 - sum / count);
  }
  return { ...ground, wind: facingSectors(falls) };
}

const tileId = (lat: number, lon: number) => {
  const south = Math.floor(lat), west = Math.floor(lon);
  return `Copernicus_DSM_COG_10_${south < 0 ? 'S' : 'N'}${String(Math.abs(south)).padStart(2, '0')}_00_${west < 0 ? 'W' : 'E'}${String(Math.abs(west)).padStart(3, '0')}_00_DEM`;
};
const pointKey = (lat: number, lon: number) => `${lat.toFixed(5)},${lon.toFixed(5)}`;

/** A raster's grid: the first pixel's centre (GLO-30 pixels are points) and the step per pixel, in degrees. */
interface RasterGrid { readonly west: number; readonly north: number; readonly dx: number; readonly dy: number; readonly width: number; readonly height: number }

/** The pixel window `[x0, y0, x1, y1)` to read around a point, and the point's place in it. */
export function patchWindow(grid: RasterGrid, lat: number, lon: number): { box: readonly [number, number, number, number]; x: number; y: number; dxM: number; dyM: number } {
  const dxM = 111320 * Math.cos(lat * Math.PI / 180) * Math.abs(grid.dx), dyM = 110540 * Math.abs(grid.dy);
  const cx = (lon - grid.west) / grid.dx, cy = (lat - grid.north) / grid.dy, hx = Math.ceil(WINDOW_M / dxM), hy = Math.ceil(WINDOW_M / dyM);
  const box = [Math.max(0, Math.floor(cx) - hx), Math.max(0, Math.floor(cy) - hy), Math.min(grid.width, Math.floor(cx) + hx + 1), Math.min(grid.height, Math.floor(cy) + hy + 1)] as const;
  return { box, x: cx - box[0], y: cy - box[1], dxM, dyM };
}

/**
 * Terrain under each point, looked up by the same coordinates; points at sea or off the dataset have none. `cachePath`
 * keeps earlier results, also from a run that fails part way, since a full read takes minutes.
 */
export async function launchTerrain(points: readonly { lat: number; lon: number }[], cachePath: string, concurrency = 24): Promise<(lat: number, lon: number) => LaunchTerrain | undefined> {
  const file = existsSync(cachePath) ? JSON.parse(await readFile(cachePath, 'utf8')) as { version?: string; points?: Record<string, LaunchTerrain | null> } : {};
  const cache = file.version === CACHE_VERSION && file.points ? file.points : {};
  const missing = points.filter(point => !(pointKey(point.lat, point.lon) in cache));
  const tileList = () => pRetry(async () => {
    const response = await fetch(`${ORIGIN}/tileList.txt`);
    const ids = response.ok ? (await response.text()).split('\n').map(line => line.trim()).filter(Boolean) : [];
    // The list names about 26,000 tiles; a failed or cut-off one would mark launches as off the dataset for good.
    if (ids.length < 20_000) throw new Error(`Terrain tile list: HTTP ${response.status}, ${ids.length} tiles`);
    return new Set(ids);
  }, { retries: 4 });
  const available = missing.length ? await tileList() : new Set<string>();
  const byTile = new Map<string, { lat: number; lon: number }[]>();
  for (const point of missing) {
    const id = tileId(point.lat, point.lon);
    if (!available.has(id)) { cache[pointKey(point.lat, point.lon)] = null; continue; }
    byTile.set(id, [...byTile.get(id) ?? [], point]);
  }
  const read = (id: string, list: readonly { lat: number; lon: number }[]) => pRetry(async () => {
    const image = await (await fromUrl(`${ORIGIN}/${id}/${id}.tif`)).getImage();
    const [west, north] = image.getOrigin(), [dx, dy] = image.getResolution();
    const grid = { west: west!, north: north!, dx: dx!, dy: dy!, width: image.getWidth(), height: image.getHeight() }, noData = image.getGDALNoData();
    for (const { lat, lon } of list) {
      const { box, x, y, dxM, dyM } = patchWindow(grid, lat, lon);
      const [z] = await image.readRasters({ window: [...box] }) as unknown as [ArrayLike<number>];
      cache[pointKey(lat, lon)] = launchGround({ z, width: box[2] - box[0], height: box[3] - box[1], x, y, dxM, dyM, noData });
    }
  }, { retries: 4 });
  const queue = [...byTile];
  try {
    await Promise.all(Array.from({ length: concurrency }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) await read(...next);
    }));
  } finally {
    // Written aside and renamed, so a run stopped mid-write keeps the previous cache whole.
    await writeFile(`${cachePath}.tmp`, JSON.stringify({ version: CACHE_VERSION, points: cache }));
    await rename(`${cachePath}.tmp`, cachePath);
  }
  return (lat, lon) => cache[pointKey(lat, lon)] ?? undefined;
}
