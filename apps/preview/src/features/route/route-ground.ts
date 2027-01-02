import { DEM_PACK_ZOOM, DEM_TILES, SEA_HEADER, seaQuarter } from '@av/packs/sources';
import { TERRAIN_TILE_SIZE as SIZE, decodeTerrarium } from '@av/client/terrain';
import { lruGet, lruSet } from '../../platform/lru';
import { lonNear } from '../map/mercator';
import { pointAlong } from '@av/client/route/model';
import type { GroundStretch } from '@av/client/route/reading';

/** Decoded tiles kept between edits; each is 512 KB. Dropped with `releaseGround`. */
const MAX_TILES = 8;
/** Any zoom may show the ground of a long route. */
const ROUTE_LIMIT = { tiles: MAX_TILES, coarsest: 0 };
/** Consecutive 404 fetches allowed per tile before treating it as absent until `releaseGround`. */
const MAX_MISSING_ATTEMPTS = 2;
/** Bounded negative cache of 404 attempt counts, separate from `tiles` so missing tiles never evict decoded ones. */
const MAX_MISSING_KEYS = 64;
const tiles = new Map<string, ReturnType<typeof loadTile>>();
const missingAttempts = new Map<string, number>();
/** Limit the profile wait separately from Glide and task exports sharing these tiles. */
const TERRAIN_WAIT_MS = 3000;

/**
 * Ground height (m MSL, NaN where unknown) at each point, from Terrarium tiles at the finest zoom a pack holds
 * within `limit`.
 */
export async function groundAlong(points: readonly { lat: number; lon: number }[], signal: AbortSignal, limit = ROUTE_LIMIT): Promise<Float32Array> {
  const pixels = groundPixels(points, limit);
  const keys = [...new Set(pixels.map(p => p.key))];
  const decoded = new Map(await Promise.all(keys.map(async key => [key, await groundTile(key, signal)] as const)));
  const out = new Float32Array(points.length).fill(Number.NaN);
  pixels.forEach((p, i) => { const data = decoded.get(p.key); if (data) out[i] = data[p.y * SIZE + p.x]!; });
  return out;
}

/** Each point's terrain pixel, at the finest zoom with at most `limit.tiles` tiles. Where that is below `limit.coarsest`, at the finest of all. */
export function groundPixels(points: readonly { lat: number; lon: number }[], limit = ROUTE_LIMIT): { key: string; x: number; y: number }[] {
  const at = (zoom: number) => points.map(point => pixelAt(point, zoom)), finest = at(DEM_PACK_ZOOM);
  let pixels = finest;
  for (let zoom = DEM_PACK_ZOOM; new Set(pixels.map(p => p.key)).size > limit.tiles; pixels = at(zoom)) {
    if (--zoom < limit.coarsest) return finest;
  }
  return pixels;
}

/** The ground under a route, m MSL, at each of `groundAt`'s entries (NaN unknown); `failed` when a terrain tile failed to load. */
export interface GroundEnvelope {
  /** The highest ground the line crosses within half an entry's spacing: what a ceiling must clear. */
  readonly high: Float32Array;
  /** The terrain crossed in the final half-spacing before the touchdown pixel. */
  readonly approach?: readonly GroundStretch[];
  /** The lowest ground there: what an airspace floor counts AGL from. */
  readonly low: Float32Array;
  /** Ground under the entry's own point. */
  readonly mid: Float32Array;
  /** Ground under each turnpoint. */
  readonly turnpoints: Float32Array;
  readonly failed: boolean;
}

/**
 * The ground along a route from every terrain pixel its line crosses (legs linear in degrees, as drawn), so a crest
 * between two entries still counts, at the finest zoom whose crossed tiles number at most `MAX_TILES`. `groundAt` must
 * be evenly spaced from 0 to the route's length (as `planSamples` lays it out): each entry holds the pixels within
 * half a spacing of it, plus its own point.
 */
export async function groundEnvelope(points: readonly { lat: number; lon: number }[], cumulative: readonly number[], groundAt: readonly number[], signal: AbortSignal): Promise<GroundEnvelope> {
  let zoom = DEM_PACK_ZOOM;
  const mids = groundAt.map(atM => pointAlong(points, cumulative, atM)), reads = [...points, ...mids];
  // The tiles a line crosses are the "pixels" it crosses on a grid of tiles: cheap to count before any pixel walk.
  while (zoom > 0 && tilesCrossed(points, reads, zoom) > MAX_TILES) zoom--;
  const n = 2 ** zoom * SIZE, keys = new Set<string>(), length = cumulative.at(-1) ?? 0;
  const read = (point: { lat: number; lon: number }) => { const at = pixelAt(point, zoom); keys.add(at.key); return at; };
  const midPixels = mids.map(read), turnpointPixels = points.map(read);
  const visits: { key: string; x: number; y: number; fromM: number; toM: number }[] = [];
  walk(points, cumulative, n, (px, py, fromM, toM) => { const at = pixelIn(px, py, n); keys.add(at.key); visits.push({ ...at, fromM, toM }); });
  const wait = AbortSignal.any([signal, AbortSignal.timeout(TERRAIN_WAIT_MS)]);
  const decoded = new Map(await Promise.all([...keys].map(async key => [key, await groundTile(key, wait)] as const)));
  signal.throwIfAborted();
  let failed = false;
  const height = ({ key, x, y }: { key: string; x: number; y: number }) => {
    const data = decoded.get(key);
    if (!data) { failed = true; return NaN; }
    return data[y * SIZE + x]!;
  };
  const mid = Float32Array.from(midPixels, height), high = Float32Array.from(mid), low = Float32Array.from(mid), count = groundAt.length;
  const step = count > 1 ? length / (count - 1) : 0, finalM = length - step / 2;
  const goal = turnpointPixels.at(-1)!;
  const lastApproach = visits.findLastIndex(p => p.x !== goal.x || p.y !== goal.y || p.key !== goal.key);
  const approach: GroundStretch[] = [];
  for (let i = 0; i < visits.length; i++) {
    const visit = visits[i]!;
    const m = height(visit);
    if (i <= lastApproach && visit.toM > finalM) approach.push({ fromM: Math.max(visit.fromM, finalM), toM: visit.toM, m });
    // The entries whose half-spacing this stretch reaches; one on a boundary counts for both, a route with no length for all.
    const from = step > 0 ? Math.max(0, Math.ceil(visit.fromM / step - 0.5 - 1e-9)) : 0, to = step > 0 ? Math.min(count - 1, Math.floor(visit.toM / step + 0.5 + 1e-9)) : count - 1;
    for (let j = from; j <= to; j++) {
      // NaN sticks: an entry with any unknown pixel is unknown.
      high[j] = Math.max(high[j]!, m);
      low[j] = Math.min(low[j]!, m);
    }
  }
  return { high, low, mid, approach, turnpoints: Float32Array.from(turnpointPixels, height), failed };
}

/** How many tiles the route's line and the points in `reads` need at `zoom`. */
function tilesCrossed(points: readonly { lat: number; lon: number }[], reads: readonly { lat: number; lon: number }[], zoom: number): number {
  const n = 2 ** zoom, seen = new Set<number>();
  const add = (px: number, py: number) => seen.add(((px % n) + n) % n * n + Math.min(n - 1, Math.max(0, py)));
  walk(points, null, n, add);
  for (const { lat, lon } of reads) add(Math.floor(worldX(lon, n)), Math.floor(worldY(lat, n)));
  return seen.size;
}

/** Grid edges crossed within this many degrees (0.1 mm) are crossed together: the line passes through their corner. */
const CORNER_DEG = 1e-9;

/**
 * Every cell the line crosses on a world grid `n` cells wide (Mercator), in order, with the stretch of the route in it
 * (0 when `cumulative` is null). A cell holds its west and north edges, so a line along an edge is in the cell east or
 * south of it. A line through a corner skips the cells it only touches there.
 */
function walk(points: readonly { lat: number; lon: number }[], cumulative: readonly number[] | null, n: number, visit: (px: number, py: number, fromM: number, toM: number) => void) {
  for (let leg = 0; leg + 1 < points.length; leg++) {
    const a = points[leg]!, b = points[leg + 1]!, bLon = lonNear(b.lon, a.lon), x0 = worldX(a.lon, n), x1 = worldX(bLon, n);
    const corner = CORNER_DEG / Math.max(Math.abs(bLon - a.lon), Math.abs(b.lat - a.lat));
    const from = cumulative?.[leg] ?? 0, span = cumulative ? cumulative[leg + 1]! - from : 0;
    const endX = Math.floor(x1), endY = Math.floor(worldY(b.lat, n));
    let px = Math.floor(x0), py = Math.floor(worldY(a.lat, n)), t = 0;
    const east = endX > px, south = endY > py;
    for (;;) {
      // The share of the leg, linear in degrees, at the next column edge and the next row edge.
      const tx = px === endX ? Infinity : ((east ? px + 1 : px) - x0) / (x1 - x0);
      const ty = py === endY ? Infinity : (edgeLat(south ? py + 1 : py, n) - a.lat) / (b.lat - a.lat);
      const next = Math.min(tx, ty), until = Math.max(t, Math.min(1, next));
      visit(px, py, from + span * t, from + span * until);
      // Past the last edge, or a position that is not a number.
      if (!(next < Infinity && corner < Infinity)) break;
      if (tx <= next + corner) px += east ? 1 : -1;
      if (ty <= next + corner) py += south ? 1 : -1;
      t = until;
    }
  }
}

const worldX = (lon: number, n: number) => ((lon + 180) / 360) * n;
function worldY(lat: number, n: number) {
  const sin = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * Math.PI / 180);
  return (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n;
}
/** The latitude of row edge `y`: the inverse of `worldY`. */
const edgeLat = (y: number, n: number) => Math.atan(Math.sinh(Math.PI * (1 - 2 * y / n))) * 180 / Math.PI;
/** The tile and pixel of world pixel `px`, `py` (x wrapped round the world, y clamped). */
function pixelIn(px: number, py: number, n: number) {
  const x = ((px % n) + n) % n, y = Math.min(n - 1, Math.max(0, py)), zoom = Math.log2(n / SIZE);
  return { key: `${zoom}/${Math.floor(x / SIZE)}/${Math.floor(y / SIZE)}`, x: x % SIZE, y: y % SIZE };
}

/** Frees decoded tiles and missing-tile retry state when the planner closes. */
export function releaseGround(): void {
  tiles.clear();
  missingAttempts.clear();
}

function pixelAt({ lat, lon }: { lat: number; lon: number }, zoom: number) {
  const n = 2 ** zoom * SIZE;
  return pixelIn(Math.floor(worldX(lon, n)), Math.floor(worldY(lat, n)), n);
}

function loadTile(key: string) {
  const owner = new AbortController();
  const [z, x, y] = key.split('/');
  const url = DEM_TILES[0]!.replace('{z}', z!).replace('{x}', x!).replace('{y}', y!);
  const load = fetch(url, { mode: 'cors', priority: 'low', signal: owner.signal } as RequestInit).then(async response => {
    if (response.status === 404 && tiles.get(key)?.owner === owner) {
      lruSet(missingAttempts, key, (missingAttempts.get(key) ?? 0) + 1, MAX_MISSING_KEYS);
    }
    if (response.status === 204) {
      if (response.headers.get(SEA_HEADER) !== '1' || Number(z) <= 2) return null;
      const parent = await groundTile(`${Number(z) - 1}/${Number(x) >> 1}/${Number(y) >> 1}`, owner.signal);
      return seaQuarter(parent, Number(x), Number(y)) ? new Int16Array(SIZE * SIZE) : null;
    }
    return response.ok ? decodeTerrarium(await response.blob()) : null;
  }).catch(() => null).then(data => {
    if (tiles.get(key)?.owner === owner) {
      if (data) missingAttempts.delete(key);
      else tiles.delete(key);
    }
    return data;
  });
  return { owner, load, readers: 0 };
}

/** A caller can stop waiting through fetch, body or decode without interrupting another reader. */
export async function groundTile(key: string, signal: AbortSignal): Promise<Int16Array | null> {
  if (signal.aborted || (missingAttempts.get(key) ?? 0) >= MAX_MISSING_ATTEMPTS) return null;
  const tile = lruGet(tiles, key, MAX_TILES, () => loadTile(key));
  tile.readers++;
  let stop!: () => void;
  const aborted = new Promise<null>(resolve => { stop = () => resolve(null); signal.addEventListener('abort', stop, { once: true }); });
  const data = await Promise.race([tile.load, aborted]);
  signal.removeEventListener('abort', stop);
  if (!--tile.readers && !data && signal.aborted) {
    if (tiles.get(key) === tile) tiles.delete(key);
    tile.owner.abort();
  }
  return data;
}
