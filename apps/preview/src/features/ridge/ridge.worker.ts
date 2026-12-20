/** One transferable image per camera and hour. Only decoded terrain survives a render. */
import { constrainedNetwork, type Connection } from '../../platform/connection';
import { RIDGE_DETAIL_BUILD, RIDGE_MAX_TILES, RIDGE_MAX_ZOOM } from './ridge-release';
import { STABLE_LOST, type RidgeImage } from './ridge-rules';
import { renderRidgeTile, type RidgeTileAt, type RidgeWind } from './ridge-render';
import { decodeDetail, decodeRidgeTile, hasDetail, readRidgeManifest, responseTiles, RIDGE_ZOOM, type RidgeDetail, type RidgeTile } from './ridge-tile';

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
  /** Refine the whole crop. A matching pin can only use cached terrain. */
  readonly detail?: boolean;
}
export type RidgeReply = { id: number; image?: RidgeImage; partial?: boolean; terrainReady?: boolean; read?: string; detail?: boolean; refine?: boolean };
export type RidgeBytes = { id: number; path: string; bytes?: ArrayBuffer; keep?: number };

const count = 2 ** RIDGE_ZOOM, decoded = new Map<string, RidgeDetail>();
const tileKey = (x: number, y: number) => `${RIDGE_ZOOM}/${(x + count) % count}/${y}`;
const detailKey = ({ x, y }: Tile) => `${RIDGE_MAX_ZOOM}/${x}/${y}`;
const pending = new Map<string, (value?: ArrayBuffer) => void>();
const isBase = (tile?: RidgeDetail): tile is RidgeTile => !!tile && 'relief' in tile;

type Manifest = Awaited<ReturnType<typeof readRidgeManifest>>;
let manifest: Manifest | undefined, fine: Manifest | undefined;
let current = -1, keep = 0;

async function read(id: number, path: string, detail = false) {
  const bytes = await new Promise<ArrayBuffer | undefined>(resolve => {
    pending.set(path, resolve);
    self.postMessage({ id, read: path, detail } satisfies RidgeReply);
  });
  if (!bytes || current !== id) throw new Error('Terrain unavailable');
  return new Uint8Array(bytes);
}

function touch(key: string) {
  const tile = decoded.get(key);
  if (tile) { decoded.delete(key); decoded.set(key, tile); }
  return tile;
}

async function load({ id, spare }: RidgeJob, key: string, failed: Set<string>, protectedKeys?: Set<string>) {
  const hit = touch(key);
  if (hit) return hit;
  let tile: RidgeDetail;
  try {
    const [z, x, y] = key.split('/').map(Number);
    const bytes = await read(id, key, z === RIDGE_MAX_ZOOM);
    tile = await (z === RIDGE_MAX_ZOOM ? decodeDetail : decodeRidgeTile)(bytes, { x, y });
  } catch { failed.add(key); return; }
  if (current !== id) return;
  if (decoded.size >= keep) {
    // A competing lease may take the spare slots during the read.
    const oldest = decoded.keys().next().value;
    if (spare !== undefined && (!oldest || !protectedKeys || protectedKeys.has(oldest))) { failed.add(key); return; }
    if (!oldest) return tile;
    decoded.delete(oldest);
  }
  decoded.set(key, tile);
  return tile;
}

function detailKeys({ z, tiles }: RidgeJob, parents: number) {
  if (!RIDGE_DETAIL_BUILD || z !== RIDGE_MAX_ZOOM || tiles.length > 16 || !tiles.some(({ wind }) => wind.night.includes(0))) return;
  for (const { wind } of tiles) {
    if (!wind.u.every(Number.isFinite) || !wind.v.every(Number.isFinite) || !wind.gust.every(Number.isFinite)
      || wind.stable.includes(0) || wind.stable.includes(STABLE_LOST)) return;
  }
  const keys = new Set(tiles.map(detailKey));
  if (parents + keys.size <= RIDGE_MAX_TILES) return keys;
}

function canReadDetail({ tiles }: RidgeJob) {
  const nav = globalThis.navigator as Navigator & { connection?: Connection }, built = fine;
  return nav?.onLine !== false && !constrainedNetwork() && (nav?.connection?.effectiveType !== '3g' || tiles.length <= 4)
    && (!built || tiles.every(({ x, y }) => hasDetail(built, x, y)));
}

function cached(keys: Set<string>) {
  for (const key of keys) if (!decoded.has(key)) return false;
  return true;
}

/** The selected hour can replace old terrain. Move the entire current footprint behind eviction candidates first. */
async function refine(job: RidgeJob, required: Set<string>, children: Set<string>) {
  const { id, spare } = job;
  if (spare === undefined || spare < 0 || required.size + children.size > keep + spare || !canReadDetail(job)) return false;
  for (const key of required) if (!touch(key)) return false;
  if (!fine) {
    const built = await readRidgeManifest(await read(id, 'manifest', true), true);
    if (current !== id) return false;
    fine = built;
    if (!canReadDetail(job)) return false;
  }
  const missing = [...children].filter(key => !touch(key));
  const failed = new Set<string>();
  await Promise.all(missing.map(key => load(job, key, failed, required)));
  return current === id && !failed.size && cached(children) && cached(required);
}

async function paint(job: RidgeJob) {
  const { id, z, width, height, spare } = job;
  const skip = () => self.postMessage({ id, terrainReady: false } satisfies RidgeReply);
  if ((job.detail || spare !== undefined) && !manifest) return skip();
  const built = manifest ?? await readRidgeManifest(await read(id, 'manifest'));
  if (current !== id) return;
  manifest = built;
  // Share overlapping upwind rings. A z9 tile and its margins can span 16 response tiles.
  const plans = job.tiles.map(tile => ({ tile, tiles: responseTiles(built, z, tile.x, tile.y, tile.wind) }));
  const required = new Set<string>();
  let missing = false;
  for (const { tiles } of plans) for (const { x, y, state } of tiles) {
    if (state === 'stored') required.add(tileKey(x, y));
    if (state === 'missing') missing = true;
  }
  const point = width * height === 1;
  const children = (!point || job.detail) && !missing ? detailKeys(job, required.size) : undefined;
  let detail = !!children && cached(children) && cached(required);
  if (job.detail && !detail) {
    if (point || !children || !await refine(job, required, children)) return skip();
    detail = true;
  } else if (spare !== undefined) {
    let remaining = Math.min(RIDGE_MAX_TILES - keep, spare);
    for (const key of required) if (!decoded.has(key) && --remaining < 0) return skip();
  }
  const sample = job.sampleIndex === undefined ? undefined : { index: job.sampleIndex, mps: null };
  const image = { width, height, data: new Uint8ClampedArray(width * height), sample };
  const failed = new Set<string>();
  for (let i = 0; i < plans.length;) {
    const reads = new Map<string, Promise<RidgeTile | 'unknown'>>();
    const group = [];
    while (i < plans.length) {
      const { tile, tiles } = plans[i]!;
      if (reads.size && reads.size + tiles.length > 24) break;
      i++;
      const index = Promise.all(tiles.map(({ x, y, state }) => {
        if (state !== 'stored') return state === 'flat' ? 'flat' as const : null;
        const key = tileKey(x, y);
        if (failed.has(key)) return 'unknown' as const;
        if (!reads.has(key)) reads.set(key, load(job, key, failed).then(tile => isBase(tile) ? tile : 'unknown'));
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
      renderRidgeTile(z, x, y, tileAt, wind, job.ramp, job.rampTopMps, undefined, { image, drawX, drawY, detail: detail ? touch(detailKey(part.tile)) : undefined });
      // Check for a newer selection between CPU-bound tiles, including all-cache hits.
      if (part.tile !== job.tiles.at(-1)) await new Promise(resolve => setTimeout(resolve, 0));
      if (current !== id) return;
    }
  }
  const terrainReady = cached(required), partial = failed.size > 0;
  const canRefine = !detail && !partial && terrainReady && children && canReadDetail(job);
  self.postMessage({ id, image, partial, terrainReady, detail, refine: canRefine || undefined } satisfies RidgeReply, { transfer: [image.data.buffer] });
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
