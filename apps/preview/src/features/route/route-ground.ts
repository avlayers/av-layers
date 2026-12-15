import { DEM_PACK_ZOOM, DEM_TILE_SIZE as SIZE, DEM_TILES } from '../map/dem';
import { lruSet } from '../../platform/lru';
import { lonNear } from '../map/mercator';
import { pointAlong } from './route-model';

/** Decoded tiles kept between edits; each is 512 KB. Dropped with `releaseGround`. */
const MAX_TILES = 8;
/** Consecutive 404 fetches allowed per tile before treating it as absent until `releaseGround`. */
const MAX_MISSING_ATTEMPTS = 2;
/** Bounded negative cache of 404 attempt counts, separate from `tiles` so missing tiles never evict decoded ones. */
const MAX_MISSING_KEYS = 64;
const tiles = new Map<string, Promise<Int16Array | null>>();
const missingAttempts = new Map<string, number>();
let generation = 0;

/**
 * Ground height (m MSL, NaN where unknown) at each point, from Terrarium tiles at the finest zoom a pack holds
 * that needs at most `MAX_TILES` tiles.
 */
export async function groundAlong(points: readonly { lat: number; lon: number }[], signal: AbortSignal): Promise<Float32Array> {
  const pixels = groundPixels(points);
  const keys = [...new Set(pixels.map(p => p.key))];
  const decoded = new Map(await Promise.all(keys.map(async key => [key, await groundTile(key, signal)] as const)));
  const out = new Float32Array(points.length).fill(Number.NaN);
  pixels.forEach((p, i) => { const data = decoded.get(p.key); if (data) out[i] = data[p.y * SIZE + p.x]!; });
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

/** The ground under a route, m MSL, at each of `groundAt`'s entries (NaN unknown); `failed` when a terrain tile failed to load. */
export interface GroundEnvelope {
  /** The highest ground the line crosses within half an entry's spacing: what a ceiling must clear. */
  readonly high: Float32Array;
  /** Highest terrain in the final half-spacing before the touchdown pixel. */
  readonly approach?: { readonly atM: number; readonly m: number };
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
  // The tiles a line crosses are the "pixels" it crosses on a grid of tiles: cheap to count before any pixel walk.
  while (zoom > 0 && tilesCrossed(points, zoom) > MAX_TILES) zoom--;
  const n = 2 ** zoom * SIZE, keys = new Set<string>(), length = cumulative.at(-1) ?? 0;
  const read = (point: { lat: number; lon: number }) => { const at = pixelAt(point, zoom); keys.add(at.key); return at; };
  const midPixels = groundAt.map(atM => read(pointAlong(points, cumulative, atM))), turnpointPixels = points.map(read);
  const visits: { key: string; x: number; y: number; atM: number }[] = [];
  walk(points, cumulative, n, (px, py, atM) => { const at = pixelIn(px, py, n); keys.add(at.key); visits.push({ ...at, atM }); });
  const decoded = new Map(await Promise.all([...keys].map(async key => [key, await groundTile(key, signal)] as const)));
  let failed = false;
  const height = ({ key, x, y }: { key: string; x: number; y: number }) => {
    const data = decoded.get(key);
    if (!data) { failed = true; return NaN; }
    return data[y * SIZE + x]!;
  };
  const mid = Float32Array.from(midPixels, height), high = Float32Array.from(mid), low = Float32Array.from(mid), count = groundAt.length;
  const step = count > 1 ? length / (count - 1) : 0;
  const goal = turnpointPixels.at(-1)!;
  const lastApproach = visits.findLastIndex(p => p.x !== goal.x || p.y !== goal.y || p.key !== goal.key);
  let approach: GroundEnvelope['approach'];
  for (let i = 0; i < visits.length; i++) {
    const visit = visits[i]!;
    const m = height(visit);
    if (i <= lastApproach && visit.atM >= length - step / 2 && (!approach || m > approach.m || Number.isNaN(m))) {
      approach = { atM: visit.atM, m };
    }
    // The entries whose half-spacing holds this pixel; one on a boundary counts for both, a route with no length for all.
    const from = step > 0 ? Math.max(0, Math.ceil(visit.atM / step - 0.5 - 1e-9)) : 0, to = step > 0 ? Math.min(count - 1, Math.floor(visit.atM / step + 0.5 + 1e-9)) : count - 1;
    for (let j = from; j <= to; j++) {
      // NaN sticks: an entry with any unknown pixel is unknown.
      high[j] = Math.max(high[j]!, m);
      low[j] = Math.min(low[j]!, m);
    }
  }
  return { high, low, mid, approach, turnpoints: Float32Array.from(turnpointPixels, height), failed };
}

/** How many tiles the route's line crosses at `zoom`. */
function tilesCrossed(points: readonly { lat: number; lon: number }[], zoom: number): number {
  const n = 2 ** zoom, seen = new Set<number>();
  walk(points, null, n, (px, py) => seen.add(((px % n) + n) % n * n + Math.min(n - 1, Math.max(0, py))));
  return seen.size;
}

/**
 * Every cell the line crosses on a world grid `n` cells wide (Mercator): each leg stepped at most a cell at a time,
 * and on a step that moves both ways the two corner cells too, so a corner the line clips counts. `atM` is the
 * distance along the route of each visit (0 when `cumulative` is null).
 */
function walk(points: readonly { lat: number; lon: number }[], cumulative: readonly number[] | null, n: number, visit: (px: number, py: number, atM: number) => void) {
  for (let leg = 0; leg + 1 < points.length; leg++) {
    const a = points[leg]!, b = { lat: points[leg + 1]!.lat, lon: lonNear(points[leg + 1]!.lon, a.lon) };
    const from = cumulative?.[leg] ?? 0, span = cumulative ? cumulative[leg + 1]! - from : 0;
    const at = (t: number) => ({ px: Math.floor(worldX(a.lon + (b.lon - a.lon) * t, n)), py: Math.floor(worldY(a.lat + (b.lat - a.lat) * t, n)) });
    let t0 = 0, p0 = at(0);
    visit(p0.px, p0.py, from);
    const end = at(1), steps = 2 * Math.max(Math.abs(end.px - p0.px), Math.abs(end.py - p0.py));
    if (steps === 0) { if (span > 0) visit(p0.px, p0.py, from + span); continue; }
    for (let k = 1; k <= steps; k++) {
      // Mercator y is not linear in latitude: a step that still jumps more than a cell is halved until it doesn't.
      let t1 = k / steps, p1 = at(t1);
      while (Math.max(Math.abs(p1.px - p0.px), Math.abs(p1.py - p0.py)) > 1 && t1 - t0 > 1e-9) { t1 = (t0 + t1) / 2; p1 = at(t1); }
      const atM = from + span * t1;
      if (p1.px !== p0.px && p1.py !== p0.py) {
        // The two cells clipped on the final step precede touchdown.
        const cornerM = t1 === 1 && leg === points.length - 2 ? from + span * (t0 + t1) / 2 : atM;
        visit(p1.px, p0.py, cornerM); visit(p0.px, p1.py, cornerM);
      }
      visit(p1.px, p1.py, atM);
      t0 = t1; p0 = p1;
      if (t1 < k / steps) k--;
    }
  }
}

const worldX = (lon: number, n: number) => ((lon + 180) / 360) * n;
function worldY(lat: number, n: number) {
  const sin = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * Math.PI / 180);
  return (0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n;
}
/** The tile and pixel of world pixel `px`, `py` (x wrapped round the world, y clamped). */
function pixelIn(px: number, py: number, n: number) {
  const x = ((px % n) + n) % n, y = Math.min(n - 1, Math.max(0, py)), zoom = Math.log2(n / SIZE);
  return { key: `${zoom}/${Math.floor(x / SIZE)}/${Math.floor(y / SIZE)}`, x: x % SIZE, y: y % SIZE };
}

/** Frees decoded tiles and missing-tile retry state when the planner closes. */
export function releaseGround(): void {
  generation += 1;
  tiles.clear();
  missingAttempts.clear();
}

function pixelAt({ lat, lon }: { lat: number; lon: number }, zoom: number) {
  const n = 2 ** zoom * SIZE, sin = Math.sin(Math.max(-85.05, Math.min(85.05, lat)) * Math.PI / 180);
  const px = Math.min(n - 1, Math.max(0, Math.floor(((lon + 180) / 360 - Math.floor((lon + 180) / 360)) * n)));
  const py = Math.min(n - 1, Math.max(0, Math.floor((0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)) * n)));
  return { key: `${zoom}/${Math.floor(px / SIZE)}/${Math.floor(py / SIZE)}`, x: px % SIZE, y: py % SIZE };
}

/** Shared Terrarium z/x/y tile in whole metres MSL, or null where unavailable. */
export function groundTile(key: string, signal: AbortSignal): Promise<Int16Array | null> {
  const cached = tiles.get(key);
  if (cached) { lruSet(tiles, key, cached, MAX_TILES); return cached; }
  const misses = missingAttempts.get(key) ?? 0;
  if (misses >= MAX_MISSING_ATTEMPTS) {
    lruSet(missingAttempts, key, misses, MAX_MISSING_KEYS);
    return Promise.resolve(null);
  }
  if (signal.aborted) return Promise.resolve(null);
  const [z, x, y] = key.split('/');
  const url = DEM_TILES[0]!.replace('{z}', z!).replace('{x}', x!).replace('{y}', y!);
  const gen = generation;
  // A shared tile outlives the edit that asked for it, so it is not tied to that edit's signal.
  const load = fetch(url, { mode: 'cors', priority: 'low' } as RequestInit).then(async response => {
    if (response.status === 404) {
      if (tiles.get(key) === load) tiles.delete(key);
      // Bound retries for genuinely absent open-ocean tiles while letting transient 404s recover.
      if (gen === generation) lruSet(missingAttempts, key, (missingAttempts.get(key) ?? 0) + 1, MAX_MISSING_KEYS);
      return null;
    }
    if (!response.ok) { if (tiles.get(key) === load) tiles.delete(key); return null; }
    const bitmap = await createImageBitmap(await response.blob(), { premultiplyAlpha: 'none', colorSpaceConversion: 'none' });
    const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(SIZE, SIZE) : Object.assign(document.createElement('canvas'), { width: SIZE, height: SIZE });
    const context = canvas.getContext('2d', { willReadFrequently: true }) as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null;
    if (!context) { bitmap.close(); if (tiles.get(key) === load) tiles.delete(key); return null; }
    context.drawImage(bitmap, 0, 0);
    bitmap.close();
    const rgba = context.getImageData(0, 0, SIZE, SIZE).data, heights = new Int16Array(SIZE * SIZE);
    // Whole metres; preserves below-sea-level land basins (e.g. Death Valley, Dead Sea) while reading ocean bathymetry as 0 m.
    for (let i = 0; i < heights.length; i++) {
      const m = rgba[i * 4]! * 256 + rgba[i * 4 + 1]! - 32768;
      heights[i] = m < -500 ? 0 : m;
    }
    if (gen === generation) missingAttempts.delete(key);
    return heights;
  }).catch(() => { if (tiles.get(key) === load) tiles.delete(key); return null; });
  lruSet(tiles, key, load, MAX_TILES);
  return load;
}
