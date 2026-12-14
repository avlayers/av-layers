import { DEM_PACK_ZOOM, DEM_TILE_SIZE as SIZE, DEM_TILES } from '../map/dem';
import { lruSet } from '../../platform/lru';
import { lonNear } from '../map/mercator';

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

/** The ground under a route, m MSL, at each of `groundAt`'s entries (NaN unknown); `failed` when a terrain tile failed to load. */
export interface GroundEnvelope {
  /** The highest ground the line crosses within half an entry's spacing: what a ceiling must clear. */
  readonly high: Float32Array;
  /** The lowest ground there: what an airspace floor counts AGL from. */
  readonly low: Float32Array;
  /** Ground under the entry's own point. */
  readonly mid: Float32Array;
  /** Ground under each turnpoint. */
  readonly turnpoints: Float32Array;
  readonly failed: boolean;
}

interface Visit { readonly key: string; readonly x: number; readonly y: number; readonly atM: number }

/**
 * The ground along a route from every terrain pixel its line crosses (legs linear in degrees, as drawn), so a crest
 * between two entries still counts, at the finest zoom whose pixels fall in at most `MAX_TILES` tiles.
 */
export async function groundEnvelope(points: readonly { lat: number; lon: number }[], cumulative: readonly number[], groundAt: readonly number[], signal: AbortSignal): Promise<GroundEnvelope> {
  const length = cumulative.at(-1) ?? 0, along = (atM: number) => pointOn(points, cumulative, atM);
  let zoom = DEM_PACK_ZOOM, plan = envelopePlan(points, cumulative, groundAt, along, zoom);
  while (zoom > 0 && plan.keys.size > MAX_TILES) plan = envelopePlan(points, cumulative, groundAt, along, --zoom);
  const decoded = new Map(await Promise.all([...plan.keys].map(async key => [key, await tile(key, signal)] as const)));
  let failed = false;
  const height = ({ key, x, y }: { key: string; x: number; y: number }) => {
    const data = decoded.get(key);
    if (!data) { failed = true; return NaN; }
    return data === SEA ? 0 : data[y * SIZE + x]!;
  };
  const count = groundAt.length, high = new Float32Array(count).fill(-Infinity), low = new Float32Array(count).fill(Infinity), unknown = new Uint8Array(count);
  const step = count > 1 ? length / (count - 1) : 0;
  for (const visit of plan.visits) {
    const m = height(visit);
    // The entries whose half-spacing holds this pixel; one on a boundary counts for both, a route with no length for all.
    const from = step > 0 ? Math.max(0, Math.ceil(visit.atM / step - 0.5 - 1e-9)) : 0, to = step > 0 ? Math.min(count - 1, Math.floor(visit.atM / step + 0.5 + 1e-9)) : count - 1;
    for (let j = from; j <= to; j++) {
      if (Number.isNaN(m)) { unknown[j] = 1; continue; }
      if (m > high[j]!) high[j] = m;
      if (m < low[j]!) low[j] = m;
    }
  }
  for (let j = 0; j < count; j++) if (unknown[j] || high[j] === -Infinity) high[j] = low[j] = NaN;
  return { high, low, mid: Float32Array.from(plan.mid, height), turnpoints: Float32Array.from(plan.turnpoints, height), failed };
}

/** The point `atM` along the route, as `pointAlong` places it, with its longitude unwrapped from the leg's start. */
function pointOn(points: readonly { lat: number; lon: number }[], cumulative: readonly number[], atM: number) {
  const last = points.length - 1;
  let leg = 0;
  while (leg < last - 1 && cumulative[leg + 1]! < atM) leg++;
  const a = points[leg]!, b = points[Math.min(leg + 1, last)]!, span = (cumulative[leg + 1] ?? 0) - cumulative[leg]!;
  const t = span > 0 ? Math.min(1, Math.max(0, (atM - cumulative[leg]!) / span)) : 0;
  return { lat: a.lat + (b.lat - a.lat) * t, lon: a.lon + (lonNear(b.lon, a.lon) - a.lon) * t };
}

/**
 * Every pixel the line crosses at `zoom`: each leg stepped at most a pixel at a time in Mercator pixels, and on a step
 * that moves both ways the two corner pixels too, so a corner the line clips counts. The entries' own points and the
 * turnpoints are read at the same zoom from the same tiles.
 */
function envelopePlan(points: readonly { lat: number; lon: number }[], cumulative: readonly number[], groundAt: readonly number[], along: (atM: number) => { lat: number; lon: number }, zoom: number) {
  const visits: Visit[] = [], keys = new Set<string>(), n = 2 ** zoom * SIZE;
  const visit = (px: number, py: number, atM: number) => {
    const at = pixelIn(px, py, n);
    keys.add(at.key);
    visits.push({ ...at, atM });
  };
  for (let leg = 0; leg + 1 < points.length; leg++) {
    const a = points[leg]!, b = { lat: points[leg + 1]!.lat, lon: lonNear(points[leg + 1]!.lon, a.lon) }, from = cumulative[leg]!, span = cumulative[leg + 1]! - from;
    const at = (t: number) => ({ px: Math.floor(worldX(a.lon + (b.lon - a.lon) * t, n)), py: Math.floor(worldY(a.lat + (b.lat - a.lat) * t, n)) });
    let t0 = 0, p0 = at(0);
    visit(p0.px, p0.py, from);
    if (span <= 0) continue;
    const start = at(0), end = at(1), steps = Math.max(1, 2 * Math.max(Math.abs(end.px - start.px), Math.abs(end.py - start.py)));
    for (let k = 1; k <= steps; k++) {
      // Mercator y is not linear in latitude: a step that still jumps more than a pixel is halved until it doesn't.
      let t1 = k / steps, p1 = at(t1);
      while (Math.max(Math.abs(p1.px - p0.px), Math.abs(p1.py - p0.py)) > 1 && t1 - t0 > 1e-9) { t1 = (t0 + t1) / 2; p1 = at(t1); }
      const atM = from + span * t1;
      if (p1.px !== p0.px && p1.py !== p0.py) { visit(p1.px, p0.py, atM); visit(p0.px, p1.py, atM); }
      visit(p1.px, p1.py, atM);
      t0 = t1; p0 = p1;
      if (t1 < k / steps) k--;
    }
  }
  const read = (point: { lat: number; lon: number }) => { const at = pixelAt(point, zoom); keys.add(at.key); return at; };
  return { visits, keys, mid: groundAt.map(atM => read(along(atM))), turnpoints: points.map(read) };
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
