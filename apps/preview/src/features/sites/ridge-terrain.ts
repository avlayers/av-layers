import type { GeoPoint } from '@av/client';
import { lonNear, METRES_PER_DEGREE } from '../map/mercator';
import { constrainedNetwork } from '../../platform/network';
import { spotKey } from './saved-places';
import type { Site } from './site-catalog';

/**
 * A ridge face a paraglider can soar: the bearing it faces (`alphaDeg`, wind from there blows up it), its slope and its
 * relief below the crest. `zc` is the crest (m MSL); `coast` marks sea below a face.
 */
export interface RidgeFace { readonly alphaDeg: number; readonly thetaDeg: number; readonly reliefM: number }
export interface RidgeTerrain { readonly zc: number; readonly coast: boolean; readonly faces: readonly RidgeFace[] }

const BEARINGS = 36, STEP_DEG = 10, RAD = Math.PI / 180;
/** Ring radii (m): every 50 m to 500 m, then every 100 m to 1 km. */
const RINGS_M = [50, 100, 150, 200, 250, 300, 350, 400, 450, 500, 600, 700, 800, 900, 1000];
const RINGS = RINGS_M.length, FALL_FROM = 1, FALL_TO = 9, BEHIND_TO = 5, ABOVE_FROM = 5;
/** A lobe of falls holds bearings falling at least the minimum relief and this share of the steepest. */
const LOBE_SHARE = 0.5;
/** Two faces this far apart make a knife-edge; one lobe wider than this is a summit. */
const MIN_APART_DEG = 120, MAX_LOBE_DEG = 180;
/** Scope (plan v2 §4.1): relief, slope, pin near the top, the mean rise 300 m–1 km behind the crest, and the sea share that flags a coast. */
const MIN_RELIEF_M = 30, MAX_RELIEF_M = 400, MIN_SLOPE_DEG = 8, TOP_M = 30, TOP_SHARE = 0.3, ABOVE_SHARE = 0.25, SEA_M = 1, COAST_SHARE = 0.1;
/** A DEM face further than this from every listed sector is a pin or DEM mismatch. */
const SECTOR_SLACK_DEG = 45;
/** Decoded DEM tiles one read may touch. */
const MAX_TILES = 2;
/** Catalogue names that mark a launch closed, for hang gliders, or for ground handling. */
const EXCLUDED = /\((?:no PG|HG|closed|g(?:rou)?nd ?handling only)\)/i;

const angle = (a: number, b: number) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
const sample = (heights: ArrayLike<number>, k: number, ring: number) => heights[1 + (k + BEARINGS) % BEARINGS * RINGS + ring]!;

/** `[center, ...36 bearings (N clockwise by 10°) × RINGS_M]` around `center`. */
export function ridgeSamplePoints(center: GeoPoint): GeoPoint[] {
  const cosLat = Math.max(0.05, Math.cos(center.lat * RAD)), points: GeoPoint[] = [center];
  for (let k = 0; k < BEARINGS; k++) {
    const sin = Math.sin(k * STEP_DEG * RAD), cos = Math.cos(k * STEP_DEG * RAD);
    for (const r of RINGS_M) points.push({ lat: center.lat + r * cos / METRES_PER_DEGREE, lon: lonNear(center.lon + r * sin / (METRES_PER_DEGREE * cosLat), 0) });
  }
  return points;
}

/**
 * Which `ridgeSamplePoints` to read, given each one's DEM tile, so the read touches at most two tiles: all of them, else
 * the half disc facing the site's sectors and 300 m behind the pin; null when that still needs more.
 */
export function ridgeSampleMask(tileKeys: readonly string[], site: Pick<Site, 'wind'>): Uint8Array | null {
  const mask = new Uint8Array(tileKeys.length).fill(1), tiles = () => new Set(tileKeys.filter((_, i) => mask[i])).size;
  if (tiles() <= MAX_TILES) return mask;
  const facing = sectorMean(site.wind ?? 0);
  if (facing === null) return null;
  for (let k = 0; k < BEARINGS; k++) {
    if (angle(k * STEP_DEG, facing) <= 90) continue;
    for (let ring = BEHIND_TO + 1; ring < RINGS; ring++) mask[1 + k * RINGS + ring] = 0;
  }
  return tiles() <= MAX_TILES ? mask : null;
}

/** Circular mean of the good sectors' centres, else of the possible ones; null without sectors. */
function sectorMean(sectors: number): number | null {
  for (const level of [2, 1]) {
    let x = 0, y = 0;
    for (let s = 0; s < 8; s++) if ((sectors >> 2 * s & 3) === level) { x += Math.sin(s * 45 * RAD); y += Math.cos(s * 45 * RAD); }
    if (x || y) return (Math.atan2(x, y) / RAD + 360) % 360;
  }
  return null;
}

/**
 * The ridge at a pin from `heights` (m MSL, NaN where unread) at `ridgeSamplePoints`, or null outside scope: a lone
 * escarpment, ridge, dune or coastal cliff of 30–400 m relief with the pin near its top. Sourced `site` sectors keep a
 * face within 45° of a listed sector and clamp its bearing to the nearest sector edge.
 */
export function ridgeFromHeights(heights: ArrayLike<number>, site: Pick<Site, 'wind' | 'windEstimated'> = {}): RidgeTerrain | null {
  const z0 = heights[0]!;
  if (heights.length !== 1 + BEARINGS * RINGS || !Number.isFinite(z0)) return null;
  const lobes = faceLobes(heights, z0);
  if (!lobes) return null;
  let zc = z0, coast = false;
  const faces: RidgeFace[] = [];
  for (const demDeg of lobes) {
    const alphaDeg = sectorGuard(demDeg, site);
    const face = alphaDeg === null ? null : faceShape(heights, z0, demDeg);
    if (!face) continue;
    faces.push({ alphaDeg: alphaDeg!, thetaDeg: face.thetaDeg, reliefM: face.reliefM });
    zc = Math.max(zc, face.zc);
    coast ||= face.coast;
  }
  return faces.length ? { zc, coast, faces } : null;
}

/** Bearings (DEM degrees) of the one or two fall lobes around the pin; null for none, a summit or a corner. */
function faceLobes(heights: ArrayLike<number>, z0: number): number[] | null {
  const raw = Array.from({ length: BEARINGS }, (_, k) => {
    let sum = 0;
    for (let ring = FALL_FROM; ring <= FALL_TO; ring++) sum += sample(heights, k, ring);
    return z0 - sum / (FALL_TO - FALL_FROM + 1);
  });
  // A bearing with any fall unread has none; the rest are smoothed over ±10° with the neighbours that were read.
  const fall = raw.map((f, k) => {
    if (Number.isNaN(f)) return Number.NaN;
    const near = [raw[(k + BEARINGS - 1) % BEARINGS]!, raw[(k + 1) % BEARINGS]!].filter(Number.isFinite);
    return (2 * f + near.reduce((a, b) => a + b, 0)) / (2 + near.length);
  });
  const steepest = Math.max(...fall.filter(Number.isFinite));
  if (!(steepest >= MIN_RELIEF_M)) return null;
  const floor = Math.max(MIN_RELIEF_M, LOBE_SHARE * steepest), inLobe = fall.map(f => f >= floor);
  if (inLobe.every(Boolean)) return null;
  const lobes: number[] = [];
  for (let k = 0; k < BEARINGS; k++) {
    if (!inLobe[k] || inLobe[(k + BEARINGS - 1) % BEARINGS]) continue;
    let x = 0, y = 0, width = 0;
    for (let j = k; inLobe[j % BEARINGS]; j++, width++) { x += fall[j % BEARINGS]! * Math.sin(j * STEP_DEG * RAD); y += fall[j % BEARINGS]! * Math.cos(j * STEP_DEG * RAD); }
    if (width * STEP_DEG > MAX_LOBE_DEG) return null;
    lobes.push((Math.atan2(x, y) / RAD + 360) % 360);
  }
  if (lobes.length > 2 || lobes.length === 2 && angle(lobes[0]!, lobes[1]!) < MIN_APART_DEG) return null;
  return lobes;
}

/** A face bearing kept by the site's sourced sectors: itself inside one, clamped to the nearest edge within 45°, else null. */
function sectorGuard(demDeg: number, { wind, windEstimated }: Pick<Site, 'wind' | 'windEstimated'>): number | null {
  if (!wind || windEstimated || wind === 0xaaaa) return demDeg;
  let best: number | null = null, gap = Infinity;
  for (let s = 0; s < 8; s++) {
    if (!(wind >> 2 * s & 3)) continue;
    const off = angle(demDeg, s * 45) - 22.5;
    if (off <= 0) return demDeg;
    if (off < gap) {
      gap = off;
      const side = ((demDeg - s * 45) % 360 + 540) % 360 - 180 > 0 ? 1 : -1;
      best = (s * 45 + side * 22.5 + 360) % 360;
    }
  }
  return gap <= SECTOR_SLACK_DEG ? best : null;
}

/** The face falling toward `demDeg`: its crest, relief, slope and coast flag; null where it fails the scope. */
function faceShape(heights: ArrayLike<number>, z0: number, demDeg: number) {
  const k0 = Math.round(demDeg / STEP_DEG), back = k0 + BEARINGS / 2, finite = (zs: number[]) => zs.filter(Number.isFinite);
  const wedge = (centre: number, half: number, from: number, to: number) => {
    const zs: number[] = [];
    for (let k = centre - half; k <= centre + half; k++) for (let ring = from; ring <= to; ring++) zs.push(sample(heights, k, ring));
    return finite(zs);
  };
  const zc = Math.max(z0, ...wedge(back, 2, 0, BEHIND_TO));
  const below = wedge(k0, 4, 0, RINGS - 1).sort((a, b) => a - b);
  if (!below.length) return null;
  const reliefM = zc - below[Math.floor(0.2 * (below.length - 1))]!;
  const above = wedge(back, 2, ABOVE_FROM, RINGS - 1);
  if (reliefM > MAX_RELIEF_M || z0 < zc - Math.max(TOP_M, TOP_SHARE * reliefM) || above.reduce((sum, z) => sum + z, 0) / above.length - zc > ABOVE_SHARE * reliefM) return null;
  // Mean fall over the first min(H, 500 m) down the face, cut where the ground reaches 70% of the relief.
  const run = Math.max(RINGS_M[0]!, Math.min(reliefM, 500));
  let thetaDeg = Number.NaN;
  for (let ring = 0; ring < RINGS && RINGS_M[ring]! <= run; ring++) {
    const z = finite([-1, 0, 1].map(dk => sample(heights, k0 + dk, ring)));
    if (!z.length) continue;
    const mean = z.reduce((a, b) => a + b, 0) / z.length;
    thetaDeg = Math.atan2(z0 - mean, RINGS_M[ring]!) / RAD;
    if (mean <= zc - 0.7 * reliefM) break;
  }
  if (!(thetaDeg >= MIN_SLOPE_DEG)) return null;
  return { zc, reliefM, thetaDeg, coast: below.filter(z => z <= SEA_M).length >= COAST_SHARE * below.length };
}

/**
 * The ridge at a catalogue launch or saved point: reads `ground` (m MSL, NaN where unknown) at the samples kept by the
 * two-tile cap on `tileKeys`; null outside scope, past the cap, and at closed, hang-glider and ground-handling launches.
 */
export async function readRidge(site: Site, tileKeys: (points: GeoPoint[]) => string[], ground: (points: GeoPoint[]) => Promise<ArrayLike<number>>): Promise<RidgeTerrain | null> {
  if (EXCLUDED.test(site.name)) return null;
  const points = ridgeSamplePoints(site), mask = ridgeSampleMask(tileKeys(points), site);
  if (!mask) return null;
  const read = await ground(points.filter((_, i) => mask[i])), heights = new Float32Array(points.length).fill(Number.NaN);
  for (let i = 0, j = 0; i < points.length; i++) if (mask[i]) heights[i] = read[j++]!;
  return ridgeFromHeights(heights, site);
}

const memo = new Map<string, Promise<RidgeTerrain | null>>();

/** `readRidge` on the basemap's DEM tiles, once per spot and session; null offline and on Save-Data. The card wires it behind `?ridge=1` (plan v2 PR 3). @internal */
export function ridgeTerrain(site: Site, signal: AbortSignal): Promise<RidgeTerrain | null> {
  if (constrainedNetwork()) return Promise.resolve(null);
  const key = spotKey(site), known = memo.get(key);
  if (known) return known;
  const read = (async () => {
    const { groundAlong, groundPixels } = await import('../route/route-ground');
    let unread = false;
    const ridge = await readRidge(site, points => groundPixels(points).map(pixel => pixel.key), async points => {
      const heights = await groundAlong(points, signal);
      unread = !Number.isFinite(heights[0]!);
      return heights;
    });
    // A read cut short (aborted, offline) is tried again on the next open.
    if (signal.aborted || unread) memo.delete(key);
    return signal.aborted ? null : ridge;
  })();
  memo.set(key, read);
  return read;
}
