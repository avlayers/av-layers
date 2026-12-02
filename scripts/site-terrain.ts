// Launch terrain for `pnpm sites:build`: altitude and the sectors a launch faces, from Copernicus GLO-30.
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { fromUrl } from 'geotiff';
import pRetry from 'p-retry';

const ORIGIN = 'https://copernicus-dem-30m.s3.amazonaws.com';
/** Ground sampled around a launch, metres. */
const WINDOW_M = 600;
/** Ground the facing test averages, metres out from the launch. */
const FACING_FROM_M = 100, FACING_TO_M = 500, FACING_STEP_M = 50;
/** A launch faces a sector whose ground falls at least this far on average (about a 13% slope) … */
const FACING_MIN_DROP_M = 40;
/** … and at least this share of the steepest sector's fall. */
const FACING_SHARE = 0.8;

/** A launch's ground: altitude in metres above EGM2008 (0 where unknown) and two bits per sector it faces, 2 good. */
export interface LaunchTerrain { readonly altitudeM: number; readonly wind: number }

/** A patch of elevations (row-major from the north-west) around a point at column `x`, row `y`, cells `dxM` by `dyM` metres. */
export interface TerrainPatch { readonly z: ArrayLike<number>; readonly width: number; readonly height: number; readonly x: number; readonly y: number; readonly dxM: number; readonly dyM: number }

function bilinear(patch: TerrainPatch, x: number, y: number): number {
  const { z, width, height } = patch, cx = Math.min(Math.max(x, 0), width - 1.001), cy = Math.min(Math.max(y, 0), height - 1.001);
  const i = Math.floor(cx), j = Math.floor(cy), fx = cx - i, fy = cy - j, at = (dx: number, dy: number) => z[(j + dy) * width + i + dx]!;
  return at(0, 0) * (1 - fx) * (1 - fy) + at(1, 0) * fx * (1 - fy) + at(0, 1) * (1 - fx) * fy + at(1, 1) * fx * fy;
}

/**
 * The patch's elevation at the launch, and the sectors it faces: for 16 bearings, the mean fall from the launch to the
 * ground 100–500 m out; each compass sector weighs its centre bearing half and its two edges a quarter. Wind from a
 * faced sector blows up the slope. A patch that stops short of 500 m on any side (a launch by a tile edge) gives no sectors.
 */
export function launchGround(patch: TerrainPatch): LaunchTerrain {
  const { x, y, width, height } = patch, z0 = bilinear(patch, x, y), falls: number[] = [];
  const rx = FACING_TO_M / patch.dxM, ry = FACING_TO_M / patch.dyM;
  if (x < rx || y < ry || x + rx > width - 1 || y + ry > height - 1) return { altitudeM: Math.round(z0), wind: 0 };
  for (let k = 0; k < 16; k++) {
    const bearing = k * Math.PI / 8;
    let sum = 0, count = 0;
    for (let r = FACING_FROM_M; r <= FACING_TO_M; r += FACING_STEP_M, count++) sum += bilinear(patch, x + r * Math.sin(bearing) / patch.dxM, y - r * Math.cos(bearing) / patch.dyM);
    falls.push(z0 - sum / count);
  }
  const sectors = Array.from({ length: 8 }, (_, s) => falls[(2 * s + 15) % 16]! / 4 + falls[2 * s]! / 2 + falls[2 * s + 1]! / 4);
  const steepest = Math.max(...sectors), floor = Math.max(FACING_MIN_DROP_M, FACING_SHARE * steepest);
  const wind = steepest < FACING_MIN_DROP_M ? 0 : sectors.reduce((code, fall, s) => fall >= floor ? code | 2 << (2 * s) : code, 0);
  return { altitudeM: Math.round(z0), wind };
}

const tileId = (lat: number, lon: number) => {
  const south = Math.floor(lat), west = Math.floor(lon);
  return `Copernicus_DSM_COG_10_${south < 0 ? 'S' : 'N'}${String(Math.abs(south)).padStart(2, '0')}_00_${west < 0 ? 'W' : 'E'}${String(Math.abs(west)).padStart(3, '0')}_00_DEM`;
};
const pointKey = (lat: number, lon: number) => `${lat.toFixed(5)},${lon.toFixed(5)}`;

/**
 * Terrain under each point, keyed `lat,lon` to five decimals; points at sea or off the dataset are left out. `cachePath`
 * keeps earlier results, also from a run that fails part way, since a full read takes minutes. GLO-30 pixels are
 * points, so the origin is a pixel centre.
 */
export async function launchTerrain(points: readonly { lat: number; lon: number }[], cachePath: string, concurrency = 24): Promise<Map<string, LaunchTerrain>> {
  const cache: Record<string, LaunchTerrain | null> = existsSync(cachePath) ? JSON.parse(await readFile(cachePath, 'utf8')) : {};
  const missing = points.filter(point => !(pointKey(point.lat, point.lon) in cache));
  const available = missing.length ? new Set((await (await fetch(`${ORIGIN}/tileList.txt`)).text()).split('\n').map(line => line.trim())) : new Set();
  const byTile = new Map<string, { lat: number; lon: number }[]>();
  for (const point of missing) {
    const id = tileId(point.lat, point.lon);
    if (!available.has(id)) { cache[pointKey(point.lat, point.lon)] = null; continue; }
    byTile.set(id, [...byTile.get(id) ?? [], point]);
  }
  const read = (id: string, list: readonly { lat: number; lon: number }[]) => pRetry(async () => {
    const image = await (await fromUrl(`${ORIGIN}/${id}/${id}.tif`)).getImage();
    const [west, north] = image.getOrigin(), [dx, dy] = image.getResolution(), width = image.getWidth(), height = image.getHeight();
    for (const { lat, lon } of list) {
      const dxM = 111320 * Math.cos(lat * Math.PI / 180) * Math.abs(dx), dyM = 110540 * Math.abs(dy);
      const cx = (lon - west!) / dx!, cy = (lat - north!) / dy!, hx = Math.ceil(WINDOW_M / dxM), hy = Math.ceil(WINDOW_M / dyM);
      const box = [Math.max(0, Math.floor(cx) - hx), Math.max(0, Math.floor(cy) - hy), Math.min(width, Math.floor(cx) + hx + 1), Math.min(height, Math.floor(cy) + hy + 1)] as const;
      const [z] = await image.readRasters({ window: [...box] }) as unknown as [ArrayLike<number>];
      cache[pointKey(lat, lon)] = launchGround({ z, width: box[2] - box[0], height: box[3] - box[1], x: cx - box[0], y: cy - box[1], dxM, dyM });
    }
  }, { retries: 4 });
  const queue = [...byTile];
  try {
    await Promise.all(Array.from({ length: concurrency }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) await read(...next);
    }));
  } finally {
    await writeFile(cachePath, JSON.stringify(cache));
  }
  return new Map(Object.entries(cache).filter((entry): entry is [string, LaunchTerrain] => entry[1] !== null));
}
