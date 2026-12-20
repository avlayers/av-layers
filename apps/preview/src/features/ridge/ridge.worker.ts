/** One transferable image per camera and hour. Only decoded terrain survives a render. */
import type { RidgeImage } from './ridge-rules';
import { renderRidgeTile, type RidgeTileAt, type RidgeWind } from './ridge-render';
import { decodeRidgeTile, readRidgeManifest, responseTiles, RIDGE_ZOOM, type RidgeTile } from './ridge-tile';

interface Tile {
  readonly x: number; readonly y: number; readonly drawX: number; readonly drawY: number; readonly wind: RidgeWind;
}
export interface RidgeJob {
  readonly id: number; readonly z: number; readonly tiles: readonly Tile[];
  readonly width: number; readonly height: number;
  readonly ramp: Uint8Array; readonly rampTopMps: number;
  readonly sampleIndex?: number;
  /** Extra terrain slots for a warm hour. Foreground hours may evict old terrain. */
  readonly spare?: number;
}
export type RidgeReply = { id: number; image?: RidgeImage; partial?: boolean; terrainReady?: boolean; read?: string };
export type RidgeBytes = { id: number; path: string; bytes?: ArrayBuffer; keep?: number };

const count = 2 ** RIDGE_ZOOM, decoded = new Map<number, RidgeTile>();
const tileKey = (x: number, y: number) => y * count + (x + count) % count;
const pending = new Map<string, (value?: ArrayBuffer) => void>();
let manifest: Awaited<ReturnType<typeof readRidgeManifest>> | undefined, current = -1, keep = 0;

async function read(id: number, path: string) {
  const bytes = await new Promise<ArrayBuffer | undefined>(resolve => {
    pending.set(path, resolve);
    self.postMessage({ id, read: path } satisfies RidgeReply);
  });
  if (!bytes || current !== id) throw new Error('Terrain unavailable');
  return new Uint8Array(bytes);
}

async function load({ id, spare }: RidgeJob, key: number, failed: Set<number>) {
  let tile = decoded.get(key);
  if (tile) decoded.delete(key);
  else {
    const x = key % count, y = Math.floor(key / count);
    try { tile = await decodeRidgeTile(await read(id, `${RIDGE_ZOOM}/${x}/${y}`), { x, y }); }
    catch { failed.add(key); return 'unknown' as const; }
    if (current !== id) return 'unknown' as const;
    // Another layer may have taken the spare memory during the read.
    if (spare !== undefined && decoded.size >= keep) { failed.add(key); return 'unknown' as const; }
    if (!keep) return tile;
    if (decoded.size >= keep) decoded.delete(decoded.keys().next().value!);
  }
  decoded.set(key, tile);
  return tile;
}

async function paint(job: RidgeJob) {
  const { id, z, width, height } = job;
  const skip = () => self.postMessage({ id, terrainReady: false } satisfies RidgeReply);
  if (job.spare !== undefined && !manifest) return skip();
  const built = manifest ?? await readRidgeManifest(await read(id, 'manifest'));
  if (current !== id) return;
  manifest = built;
  // Share overlapping upwind rings. A z9 tile and its margins can span 16 response tiles.
  const plans = job.tiles.map(tile => ({ tile, tiles: responseTiles(built, z, tile.x, tile.y, tile.wind) }));
  const required = new Set<number>();
  for (const { tiles } of plans) for (const { x, y, state } of tiles) if (state === 'stored') required.add(tileKey(x, y));
  if (job.spare !== undefined) {
    let remaining = job.spare;
    for (const key of required) if (!decoded.has(key) && --remaining < 0) return skip();
  }
  const sample = job.sampleIndex === undefined ? undefined : { index: job.sampleIndex, mps: null };
  const image = { width, height, data: new Uint8ClampedArray(width * height), sample };
  const failed = new Set<number>();
  for (let i = 0; i < plans.length;) {
    const reads = new Map<number, ReturnType<typeof load>>();
    const group = [];
    while (i < plans.length) {
      const { tile, tiles } = plans[i]!;
      if (reads.size && reads.size + tiles.length > 24) break;
      i++;
      const index = Promise.all(tiles.map(({ x, y, state }) => {
        if (state !== 'stored') return state === 'flat' ? 'flat' as const : null;
        const key = tileKey(x, y);
        if (failed.has(key)) return 'unknown' as const;
        if (!reads.has(key)) reads.set(key, load(job, key, failed));
        return reads.get(key)!;
      }));
      group.push({ tile, tiles, index });
    }
    for (const part of group) {
      const index = await part.index;
      if (current !== id) return;
      const { tile: { x, y, drawX, drawY, wind }, tiles } = part;
      const x0 = tiles[0]!.x, y0 = tiles[0]!.y, cols = tiles.at(-1)!.x - x0 + 1;
      const tileAt: RidgeTileAt = (tx, ty) => tx < x0 || ty < y0 || tx >= x0 + cols ? null : index[(ty - y0) * cols + tx - x0] ?? null;
      renderRidgeTile(z, x, y, tileAt, wind, job.ramp, job.rampTopMps, undefined, { image, drawX, drawY });
      // Check for a newer selection between CPU-bound tiles, including all-cache hits.
      if (part.tile !== job.tiles.at(-1)) await new Promise(resolve => setTimeout(resolve, 0));
      if (current !== id) return;
    }
  }
  const terrainReady = required.size <= decoded.size && [...required].every(key => decoded.has(key));
  self.postMessage({ id, image, partial: failed.size > 0, terrainReady } satisfies RidgeReply, { transfer: [image.data.buffer] });
}

self.onmessage = ({ data }: MessageEvent<RidgeJob | RidgeBytes | null>) => {
  if (data && 'path' in data) {
    if (current === data.id) {
      keep = data.keep ?? keep;
      pending.get(data.path)?.(data.bytes); pending.delete(data.path);
    }
    return;
  }
  for (const resolve of pending.values()) resolve();
  pending.clear();
  current = data?.id ?? -1;
  if (data) void paint(data).catch(() => self.postMessage({ id: data.id } satisfies RidgeReply));
};
