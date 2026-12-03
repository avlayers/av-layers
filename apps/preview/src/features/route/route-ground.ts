import { DEM_MAX_ZOOM, DEM_TILES } from '../map/basemap';

/** Decoded tiles kept between edits; each is 256 KB. Dropped with `releaseGround`. */
const MAX_TILES = 16;
const tiles = new Map<string, Promise<Float32Array | null>>();

/**
 * Ground height (m MSL, NaN where unknown) at each point, from the basemap's Terrarium tiles at the finest
 * zoom up to `viewZoom` (so the URLs match tiles the map already loaded) that needs at most 16 tiles.
 */
export async function groundAlong(points: readonly { lat: number; lon: number }[], viewZoom: number, signal: AbortSignal): Promise<Float32Array> {
  const pixels = groundPixels(points, viewZoom);
  const keys = [...new Set(pixels.map(p => p.key))];
  const decoded = new Map(await Promise.all(keys.map(async key => [key, await tile(key, signal)] as const)));
  const out = new Float32Array(points.length).fill(Number.NaN);
  pixels.forEach((p, i) => { const data = decoded.get(p.key); if (data) out[i] = data[p.y * 256 + p.x]!; });
  return out;
}

/** Each point's terrain pixel, at the finest zoom up to `viewZoom` whose pixels fall in at most `MAX_TILES` tiles. */
export function groundPixels(points: readonly { lat: number; lon: number }[], viewZoom: number): { key: string; x: number; y: number }[] {
  let zoom = Math.max(0, Math.min(DEM_MAX_ZOOM, Math.round(viewZoom)));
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
  const n = 2 ** zoom * 256, sin = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * Math.PI / 180);
  const px = Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360 - Math.floor((lon + 180) / 360)) * n)));
  const py = Math.min(n - 1, Math.max(0, Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n)));
  return { key: `${zoom}/${px >> 8}/${py >> 8}`, x: px & 255, y: py & 255 };
}

function tile(key: string, signal: AbortSignal): Promise<Float32Array | null> {
  const cached = tiles.get(key);
  if (cached) { tiles.delete(key); tiles.set(key, cached); return cached; }
  const [z, x, y] = key.split('/');
  const url = DEM_TILES[0]!.replace('{z}', z!).replace('{x}', x!).replace('{y}', y!);
  // A shared tile outlives the edit that asked for it, so it is not tied to that edit's signal.
  const load = fetch(url, { mode: 'cors', priority: 'low' } as RequestInit).then(async response => {
    if (!response.ok) return null;
    const bitmap = await createImageBitmap(await response.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(256, 256) : Object.assign(document.createElement('canvas'), { width: 256, height: 256 });
    const context = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!context) return null;
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const rgba = context.getImageData(0, 0, 256, 256).data, heights = new Float32Array(256 * 256);
    // The sea floor reads as the sea surface: a pilot's ground is never below 0 m.
    for (let i = 0; i < heights.length; i++) heights[i] = Math.max(0, rgba[i * 4]! * 256 + rgba[i * 4 + 1]! + rgba[i * 4 + 2]! / 256 - 32768);
    return heights;
  }).catch(() => { tiles.delete(key); return null; });
  tiles.set(key, load);
  while (tiles.size > MAX_TILES) tiles.delete(tiles.keys().next().value!);
  if (signal.aborted) return Promise.resolve(null);
  return load;
}
