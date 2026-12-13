import { DEM_PACK_ZOOM, DEM_TILE_SIZE as SIZE, DEM_TILES } from '../map/dem';
import { lruSet } from '../../platform/lru';

/** Decoded tiles kept between edits; each is 512 KB. Dropped with `releaseGround`. */
const MAX_TILES = 8;
/** A tile the host lacks: open sea, at 0 m. */
const SEA = new Int16Array(0);
const tiles = new Map<string, Promise<Int16Array | null>>();

/**
 * Ground height (m MSL, NaN where unknown) at each point, from Terrarium tiles at the finest zoom a pack holds
 * that needs at most `MAX_TILES` tiles.
 */
export async function groundAlong(points: readonly { lat: number; lon: number }[], signal: AbortSignal): Promise<Float32Array> {
  const pixels = groundPixels(points);
  const keys = [...new Set(pixels.map(p => p.key))];
  const decoded = new Map(await Promise.all(keys.map(async key => [key, await tile(key, signal)] as const)));
  const out = new Float32Array(points.length).fill(Number.NaN);
  pixels.forEach((p, i) => { const data = decoded.get(p.key); if (data) out[i] = data === SEA ? 0 : data[p.y * SIZE + p.x]!; });
  return out;
}

/** Each point's terrain pixel, at the finest zoom whose pixels fall in at most `MAX_TILES` tiles. */
export function groundPixels(points: readonly { lat: number; lon: number }[]): { key: string; x: number; y: number }[] {
  let zoom = DEM_PACK_ZOOM;
  let pixels = points.map(point => pixelAt(point, zoom));
  while (zoom > 0 && new Set(pixels.map(p => p.key)).size > MAX_TILES) {
    zoom -= 1;
    pixels = points.map(point => pixelAt(point, zoom));
  }
  return pixels;
}

/** Frees decoded tiles when the planner closes. */
export function releaseGround(): void {
  tiles.clear();
}

function pixelAt({ lat, lon }: { lat: number; lon: number }, zoom: number) {
  const n = 2 ** zoom * SIZE, sin = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * Math.PI / 180);
  const px = Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360 - Math.floor((lon + 180) / 360)) * n)));
  const py = Math.min(n - 1, Math.max(0, Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n)));
  return { key: `${zoom}/${Math.floor(px / SIZE)}/${Math.floor(py / SIZE)}`, x: px % SIZE, y: py % SIZE };
}

function tile(key: string, signal: AbortSignal): Promise<Int16Array | null> {
  const cached = tiles.get(key);
  if (cached) { lruSet(tiles, key, cached, MAX_TILES); return cached; }
  const [z, x, y] = key.split('/');
  const url = DEM_TILES[0]!.replace('{z}', z!).replace('{x}', x!).replace('{y}', y!);
  // A shared tile outlives the edit that asked for it, so it is not tied to that edit's signal.
  const load = fetch(url, { mode: 'cors', priority: 'low' } as RequestInit).then(async response => {
    // A missing tile is open sea: the host covers all land to zoom 12, and the service worker answers 404 only finer
    // than a pack's zoom, which this never reads. Any other failure is read again on the next edit.
    if (response.status === 404) return SEA;
    if (!response.ok) { tiles.delete(key); return null; }
    const bitmap = await createImageBitmap(await response.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(SIZE, SIZE) : Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE });
    const context = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!context) return null;
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const rgba = context.getImageData(0, 0, SIZE, SIZE).data, heights = new Int16Array(SIZE * SIZE);
    // Whole metres; the sea floor reads as the sea surface: a pilot's ground is never below 0 m.
    for (let i = 0; i < heights.length; i++) heights[i] = Math.max(0, rgba[i * 4]! * 256 + rgba[i * 4 + 1]! - 32768);
    return heights;
  }).catch(() => { tiles.delete(key); return null; });
  lruSet(tiles, key, load, MAX_TILES);
  if (signal.aborted) return Promise.resolve(null);
  return load;
}
