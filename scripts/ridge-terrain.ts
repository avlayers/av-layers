// Ridge faces at a launch from Copernicus GLO-30 heights, for `pnpm sites:build` (the soarable tier, ridge-lift.ts).
import type { Site } from '../apps/preview/src/features/sites/site-catalog';

const BEARINGS = 36, STEP_DEG = 10, RAD = Math.PI / 180;
/** Ring radii (m): every 50 m to 500 m, then every 100 m to 1 km. */
const RINGS_M = [50, 100, 150, 200, 250, 300, 350, 400, 450, 500, 600, 700, 800, 900, 1000];
const RINGS = RINGS_M.length, FALL_FROM = 1, FALL_TO = 9, BEHIND_TO = 5, ABOVE_FROM = 5;
/** A lobe of falls holds bearings falling at least the minimum relief and this share of the steepest. */
const LOBE_SHARE = 0.5;
/** Two faces this far apart make a knife-edge; one lobe wider than this is a summit. */
const MIN_APART_DEG = 120, MAX_LOBE_DEG = 180;
/** Scope: relief, slope, pin near the top, the mean rise 300 m–1 km behind the crest, and the sea share that flags a coast. */
const MIN_RELIEF_M = 30, MAX_RELIEF_M = 400, MIN_SLOPE_DEG = 8, TOP_M = 30, TOP_SHARE = 0.3, ABOVE_SHARE = 0.25, SEA_M = 1, COAST_SHARE = 0.1;
/** A DEM face further than this from every listed sector is a pin or DEM mismatch. */
const SECTOR_SLACK_DEG = 45;

const angle = (a: number, b: number) => Math.abs(((a - b) % 360 + 540) % 360 - 180);
const sample = (heights: ArrayLike<number>, k: number, ring: number) => heights[1 + (k + BEARINGS) % BEARINGS * RINGS + ring]!;

/** Offsets (east m, north m) of the samples: the pin, then 36 bearings (N clockwise by 10°) × `RINGS_M`. */
export const RIDGE_OFFSETS_M: readonly (readonly [number, number])[] = [[0, 0], ...Array.from({ length: BEARINGS }, (_, k) =>
  RINGS_M.map(r => [r * Math.sin(k * STEP_DEG * RAD), r * Math.cos(k * STEP_DEG * RAD)] as const)).flat()];

/** A face a paraglider can soar, as the DEM shows it: the bearing it faces (wind from there blows up it), its relief below the crest, and whether sea lies below. */
export interface DemFace { readonly demDeg: number; readonly reliefM: number; readonly coast: boolean }

/**
 * The faces at a pin from `heights` (m MSL, NaN where unread) at `RIDGE_OFFSETS_M`, none outside scope: a lone
 * escarpment, ridge, dune or coastal cliff of 30–400 m relief with the pin near its top.
 */
export function demFaces(heights: ArrayLike<number>): DemFace[] {
  const z0 = heights[0]!;
  if (heights.length !== 1 + BEARINGS * RINGS || !Number.isFinite(z0)) return [];
  return (faceLobes(heights, z0) ?? []).flatMap(demDeg => {
    const shape = faceShape(heights, z0, demDeg);
    return shape ? [{ demDeg, reliefM: shape.reliefM, coast: shape.coast }] : [];
  });
}

/** Bearings of `faces` a launch keeps: sourced `site` sectors keep a face within 45° of a listed sector, clamped to the nearest sector edge. */
export function faceBearings(faces: readonly DemFace[], site: Pick<Site, 'wind' | 'windEstimated'>): number[] {
  return faces.flatMap(face => { const deg = sectorGuard(face.demDeg, site); return deg === null ? [] : [deg]; });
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

/** The face falling toward `demDeg`: its relief and coast flag; null where it fails the scope. */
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
  return { reliefM, coast: below.filter(z => z <= SEA_M).length >= COAST_SHARE * below.length };
}
