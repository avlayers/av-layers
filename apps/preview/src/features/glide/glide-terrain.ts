import type { GeoPoint } from '@av/client';
import { DEM_PACK_ZOOM } from '@av/packs/sources';
import { TERRAIN_TILE_SIZE as TILE } from '@av/client/terrain';
import { lonNear, MAX_LAT, metresPerPixel, tileLat, worldY } from '../map/mercator';

export const radiusM = 12000;
export const BASE_STEP_M = 40;
export const maxRadiusM = 48000;
type Sample = (x: number, y: number) => number;
type GroundTile = (key: string, signal: AbortSignal) => Promise<Int16Array | null>;

export interface GlideTerrain {
  /** Metres MSL, north to south, NaN where missing. */
  readonly ground: Float32Array;
  readonly size: number;
  readonly stepM: number;
  at(index: number): GeoPoint;
  /** Nearest cell, or -1 beyond the image. */
  index(point: GeoPoint): number;
  /** Outer image edges clockwise from the north-west. */
  readonly corners: [[number, number], [number, number], [number, number], [number, number]];
}

const finite = Number.isFinite;
const unavailable = () => { throw new Error('Terrain unavailable'); };

/** The full reach and the central half at double resolution each span at most two tiles per axis. */
export async function loadTerrain(origin: GeoPoint, signal: AbortSignal, groundTile: GroundTile, spanM = radiusM) {
  signal.throwIfAborted();
  if (!finite(origin.lon) || !(Math.abs(origin.lat) <= MAX_LAT)) unavailable();
  const radius = spanM / (512 * metresPerPixel(origin.lat, 0));
  const zoom = Math.max(0, Math.min(DEM_PACK_ZOOM, Math.floor(Math.log2((1 - 2 / TILE) / (2 * radius)))));
  const [base, fine] = await Promise.all([
    patch(origin, zoom, radius, signal, groundTile),
    patch(origin, zoom + 1, radius / 2, signal, groundTile)
  ]);
  signal.throwIfAborted();
  const sample: Sample = (x, y) => {
    const high = fine(x, y);
    return finite(high) ? high : base(x, y);
  };
  const height = ({ lat, lon }: GeoPoint) => sample((lonNear(lon, origin.lon) + 180) / 360, worldY(lat, 1));
  if (!finite(height(origin))) unavailable();
  const stepM = BASE_STEP_M * spanM / radiusM;
  return {
    grid: grid(origin, spanM, stepM, sample), height,
    preview(at: GeoPoint) {
      return finite(height(at)) ? grid({ ...at, lon: lonNear(at.lon, origin.lon) }, spanM, stepM * 2, sample) : null;
    }
  };
}

function grid(origin: GeoPoint, spanM: number, stepM: number, sample: Sample): GlideTerrain {
  const size = Math.round(2 * spanM / stepM) + 1;
  const world = 512 * metresPerPixel(origin.lat, 0) / stepM;
  const left = (origin.lon + 180) / 360 * world - size / 2, top = worldY(origin.lat, world) - size / 2;
  const ground = new Float32Array(size * size);
  for (let row = 0; row < size; row++) {
    const y = (top + row + 0.5) / world;
    for (let x = 0; x < size; x++) ground[row * size + x] = sample((left + x + 0.5) / world, y);
  }
  const lonAt = (x: number) => (left + x) / world * 360 - 180;
  const latAt = (y: number) => tileLat(top + y, world);
  return {
    ground, size, stepM,
    at: i => ({ lon: lonAt(i % size + 0.5), lat: latAt(Math.floor(i / size) + 0.5) }),
    index({ lat, lon }) {
      if (Math.abs(lat) > MAX_LAT) return -1;
      const x = Math.floor((lonNear(lon, origin.lon) + 180) / 360 * world - left);
      const y = Math.floor(worldY(lat, world) - top);
      return x >= 0 && y >= 0 && x < size && y < size ? y * size + x : -1;
    },
    corners: [[lonAt(0), latAt(0)], [lonAt(size), latAt(0)], [lonAt(size), latAt(size)], [lonAt(0), latAt(size)]]
  };
}

/** Bilinear heights in normalized Mercator coordinates, including across tile seams. */
async function patch(origin: GeoPoint, zoom: number, radius: number, signal: AbortSignal, groundTile: GroundTile): Promise<Sample> {
  const n = 2 ** zoom, pixels = TILE * n;
  const x = (origin.lon + 180) / 360, y = worldY(origin.lat, 1);
  const first = (v: number) => Math.floor((v - radius) * n - 0.5 / TILE);
  const last = (v: number) => Math.floor((v + radius) * n + 0.5 / TILE);
  const x0 = first(x), y0 = first(y), width = last(x) - x0 + 1, rows = last(y) - y0 + 1;
  const tiles = await Promise.all(Array.from({ length: rows * width }, (_, i) => {
    const tx = x0 + i % width, ty = y0 + Math.floor(i / width);
    return ty < 0 || ty >= n ? null : groundTile(`${zoom}/${(tx % n + n) % n}/${ty}`, signal);
  }));
  const read = (px: number, py: number) => {
    const column = Math.floor(px / TILE) - x0, row = Math.floor(py / TILE) - y0;
    if (column < 0 || column >= width || row < 0 || row >= rows) return NaN;
    const tile = tiles[row * width + column];
    return tile?.[(py & (TILE - 1)) * TILE + (px & (TILE - 1))] ?? NaN;
  };
  return (u, v) => {
    const px = u * pixels - 0.5, py = v * pixels - 0.5;
    const ix = Math.floor(px), iy = Math.floor(py), fx = px - ix, fy = py - iy;
    const top = (1 - fx) * read(ix, iy) + fx * read(ix + 1, iy);
    const bottom = (1 - fx) * read(ix, iy + 1) + fx * read(ix + 1, iy + 1);
    return top * (1 - fy) + bottom * fy;
  };
}
