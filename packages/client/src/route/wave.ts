/** Fixed-hour route section shared by the Wave chart and assistant. */
import type { TransectResponse } from '@av/contracts/transect';

export const W_MASK_MPS = 0.5;
const CLOUD_RH_THRESHOLD = 90;
// Route section screen (#901). Reversal tolerates missing levels. Shear requires adjacent levels.
const ROTOR_AGL_MAX_M = 1600, ROTOR_PADDING_M = 150;
const REVERSAL_FROM_MPS = 2, REVERSAL_TO_MPS = 1, SHEAR_STEP_MPS = 8;
const MAX_COLUMN_SPACING_GRIDS = 3, CLOUD_HALF_DEPTH_M = 125;
const AXIS_STEP_M = 500, MIN_AXIS_SPAN_M = 1000;

export interface RectCell { readonly x0: number; readonly x1: number; readonly z0: number; readonly z1: number }

/** The top of the air a foot-launched pilot uses: about FL195, or this far over the route's highest ground where that is higher. */
const FLYABLE_TOP_M = 6000, OVER_TERRAIN_M = 3000;

/**
 * The section's height range: from the lowest ground to the flyable top, within the model's levels. It follows the
 * terrain alone, so the axis holds still from hour to hour.
 */
export function altitudeRange(transect: TransectResponse): { minZ: number; maxZ: number } {
  let minZ = Infinity, maxZ = -Infinity, peak = -Infinity;
  for (const col of transect.columns) {
    if (col.terrainM !== null) { minZ = Math.min(minZ, col.terrainM); peak = Math.max(peak, col.terrainM); }
    for (const z of col.z) if (z !== null) { minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
  }
  if (!Number.isFinite(minZ) || !Number.isFinite(maxZ) || maxZ <= minZ) return { minZ: 0, maxZ: FLYABLE_TOP_M };
  const floor = Math.max(0, Math.floor(minZ / AXIS_STEP_M) * AXIS_STEP_M);
  const ceil = Math.ceil(Math.min(maxZ, Math.max(FLYABLE_TOP_M, peak + OVER_TERRAIN_M)) / AXIS_STEP_M) * AXIS_STEP_M;
  return { minZ: floor, maxZ: Math.max(floor + MIN_AXIS_SPAN_M, ceil) };
}

/** Cloud deck cells where RH >= 90%. */
export function extractCloudCells(transect: TransectResponse, thresholdRh = CLOUD_RH_THRESHOLD): RectCell[] {
  const cols = transect.columns, cells: RectCell[] = [];
  for (let i = 0; i < cols.length; i++) {
    const col = cols[i]!;
    if (col.status !== 'valid') continue;
    const x0 = i === 0 ? col.distanceM : (cols[i - 1]!.distanceM + col.distanceM) / 2;
    const x1 = i === cols.length - 1 ? col.distanceM : (col.distanceM + cols[i + 1]!.distanceM) / 2;
    for (let k = 0; k < col.z.length; k++) {
      const z = col.z[k] ?? null, rh = col.rh[k] ?? null;
      if (z === null || rh === null || rh < thresholdRh) continue;
      const zPrev = k > 0 ? col.z[k - 1] ?? null : col.terrainM;
      const zNext = k < col.z.length - 1 ? col.z[k + 1] ?? null : null;
      const z0 = zPrev !== null ? (zPrev + z) / 2 : z - CLOUD_HALF_DEPTH_M;
      const z1 = zNext !== null ? (z + zNext) / 2 : z + CLOUD_HALF_DEPTH_M;
      cells.push({ x0, x1, z0, z1 });
    }
  }
  return cells;
}

/** True when the model resolves waves and column spacing stays within 3× the native grid. */
export function isRouteWaveCapable(transect: TransectResponse): boolean {
  if (!transect.waveCapable) return false;
  const cols = transect.columns.length;
  if (cols < 2 || !(transect.gridKm > 0)) return false;
  return transect.lengthM / (cols - 1) <= MAX_COLUMN_SPACING_GRIDS * transect.gridKm * 1000;
}

/** Lee-rotor hazard bands, gated strictly on route wave capability (gridKm <= 3.5 and spacing <= 3× gridKm). */
export function detectLeeRotorBands(transect: TransectResponse): RectCell[] {
  if (!isRouteWaveCapable(transect)) return [];
  const cols = transect.columns, bands: RectCell[] = [];
  for (let i = 0; i < cols.length; i++) {
    const col = cols[i]!;
    if (col.status !== 'valid' || col.terrainM === null) continue;
    const x0 = i === 0 ? col.distanceM : (cols[i - 1]!.distanceM + col.distanceM) / 2;
    const x1 = i === cols.length - 1 ? col.distanceM : (col.distanceM + cols[i + 1]!.distanceM) / 2;
    // Detect low-level rotor: along-track wind reversal or shear within 1.6 km AGL.
    let minRotorZ = Infinity, maxRotorZ = -Infinity, previous = -1;
    for (let k = 0; k < col.z.length; k++) {
      const z = col.z[k] ?? null, u = col.uAlong[k] ?? null;
      if (z === null || u === null || z < col.terrainM || z > col.terrainM + ROTOR_AGL_MAX_M) continue;
      // Opposite measured winds establish a reversal across a hole. A shear step needs adjacent levels.
      const prevU = previous < 0 ? null : col.uAlong[previous] ?? null;
      const reversal = prevU !== null && ((prevU > REVERSAL_FROM_MPS && u < -REVERSAL_TO_MPS)
        || (prevU < -REVERSAL_FROM_MPS && u > REVERSAL_TO_MPS));
      const shear = prevU !== null && previous === k - 1 && Math.abs(u - prevU) >= SHEAR_STEP_MPS;
      if (reversal || shear) {
        minRotorZ = Math.min(minRotorZ, z);
        maxRotorZ = Math.max(maxRotorZ, z);
      }
      previous = k;
    }
    if (Number.isFinite(minRotorZ)) {
      bands.push({ x0, x1, z0: Math.max(col.terrainM, minRotorZ - ROTOR_PADDING_M), z1: maxRotorZ + ROTOR_PADDING_M });
    }
  }
  return bands;
}
