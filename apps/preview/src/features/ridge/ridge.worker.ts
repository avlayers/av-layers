import { renderRidgeTile, type RidgeTileAt, type RidgeWind } from './ridge-render';
import { decodeRidgeTile, RIDGE_ZOOM, type RidgeTile } from './ridge-tile';

/**
 * One map tile: the response tiles it and its lee margin cover, with their manifest state; `base` is the build's tile
 * URL prefix (`…/v1/terrain/ridge/<build>/10`). The worker fetches and decodes stored tiles itself.
 */
export interface RidgeJob {
  readonly id: number; readonly z: number; readonly x: number; readonly y: number; readonly base: string;
  readonly tiles: readonly { readonly x: number; readonly y: number; readonly state: 'stored' | 'flat' | 'missing' }[];
  readonly wind: RidgeWind; readonly ramp: Uint8Array; readonly rampTopMps: number;
}
/** Drops job `cancel` unless it is already painting. */
export interface RidgeCancel { readonly cancel: number }
/** `partial`: a stored response tile failed and reads unknown. */
export type RidgeReply = { readonly id: number; readonly image?: ImageBitmap; readonly partial?: boolean; readonly error?: string };

/**
 * Decoded tiles, newest last; 0.6 MB each. 64 hold a desktop view at z9.5; a tile still loading is never dropped, and a
 * failed fetch is forgotten so the next job retries it.
 */
const decoded = new Map<string, { tile: Promise<RidgeTile | 'unknown'>; settled: boolean }>(), KEEP = 64, MAX_TILE_BYTES = 1 << 20, N10 = 2 ** RIDGE_ZOOM;
/** Jobs under way, and those of them the page has dropped. */
const running = new Set<number>(), cancelled = new Set<number>();

const load = (base: string, x: number, y: number): Promise<RidgeTile | 'unknown'> => {
  const key = `${base}/${(x + N10) % N10}/${y}`;
  let held = decoded.get(key);
  if (held) decoded.delete(key);
  else {
    const entry: { tile: Promise<RidgeTile | 'unknown'>; settled: boolean } = { tile: null!, settled: false };
    entry.tile = fetch(key).then(async response => {
      const body = response.ok ? await response.arrayBuffer() : null;
      if (!body || body.byteLength > MAX_TILE_BYTES) throw new Error(`Ridge tile ${response.status}`);
      return decodeRidgeTile(new Uint8Array(body));
    }).catch(() => { if (decoded.get(key) === entry) decoded.delete(key); return 'unknown' as const; }).finally(() => { entry.settled = true; });
    held = entry;
  }
  decoded.set(key, held);
  for (const [old, entry] of decoded) {
    if (decoded.size <= KEEP) break;
    if (entry.settled) decoded.delete(old);
  }
  return held.tile;
};

self.onmessage = async ({ data }: MessageEvent<RidgeJob | RidgeCancel>) => {
  if ('cancel' in data) { if (running.has(data.cancel)) cancelled.add(data.cancel); return; }
  running.add(data.id);
  try {
    const x0 = Math.min(...data.tiles.map(t => t.x)), y0 = Math.min(...data.tiles.map(t => t.y)), cols = Math.max(...data.tiles.map(t => t.x)) - x0 + 1;
    const index = new Array<ReturnType<RidgeTileAt>>(cols * (Math.max(...data.tiles.map(t => t.y)) - y0 + 1)).fill(null);
    let partial = false;
    await Promise.all(data.tiles.map(async tile => {
      const got = tile.state === 'stored' ? await load(data.base, tile.x, tile.y) : tile.state === 'flat' ? 'flat' : null;
      if (got === 'unknown') partial = true;
      index[(tile.y - y0) * cols + tile.x - x0] = got;
    }));
    if (cancelled.delete(data.id)) { self.postMessage({ id: data.id } satisfies RidgeReply); return; }
    const tileAt: RidgeTileAt = (x, y) => x < x0 || y < y0 || x >= x0 + cols ? null : index[(y - y0) * cols + x - x0] ?? null;
    const rgba = renderRidgeTile(data.z, data.x, data.y, tileAt, data.wind, data.ramp, data.rampTopMps);
    const image = await createImageBitmap(new ImageData(rgba, 512, 512));
    self.postMessage({ id: data.id, image, partial } satisfies RidgeReply, { transfer: [image] });
  } catch (error) {
    self.postMessage({ id: data.id, error: String(error) } satisfies RidgeReply);
  } finally {
    running.delete(data.id); cancelled.delete(data.id);
  }
};
