/**
 * Barrier-safe Float32 space-time reach solver (`solveXcGrid`):
 * - Uses `ddaGridSegment` along every advection ray and triangle leg so hazard walls, unavailable data, and high terrain crests
 *   cannot be jumped over at hourly steps.
 * - Uses fractional bilinear upwind continuation so sub-cell steps on coarse grids never self-loop inside a single clear cell.
 * - Transforms geographic displacements through `getLatticeMetricBasis` for projected and rotated grids (`HRDPS`, `RRFS`, `WRF`).
 */
import { ddaGridSegment, lonNear } from '@av/contracts/geometry';
import { getLatticeMetricBasis, type GridMetricBasis, type XcLattice } from './lattice.ts';
import { courseGroundSpeedMps, effectiveXcAirspeedMps, wingFromSpeedKmh, type XcWingPolar } from './polar.ts';
import { solarDayIndex } from './solar-day.ts';

const RAD = Math.PI / 180;
const DIRS = 16;
const DIR_UX = Float32Array.from({ length: DIRS }, (_, m) => Math.sin((m * 360 / DIRS) * RAD));
const DIR_UY = Float32Array.from({ length: DIRS }, (_, m) => Math.cos((m * 360 / DIRS) * RAD));

const HEADINGS = 8;
const HDG_UX = Float32Array.from({ length: HEADINGS }, (_, k) => DIR_UX[k * 2]!);
const HDG_UY = Float32Array.from({ length: HEADINGS }, (_, k) => DIR_UY[k * 2]!);
const FWD_K0 = Uint8Array.from({ length: DIRS }, (_, m) => (m >> 1) & 7);
const FWD_K1 = Uint8Array.from({ length: DIRS }, (_, m) => ((m >> 1) + 1) & 7);
const FWD_K2 = Uint8Array.from({ length: DIRS }, (_, m) => ((m & 1) ? ((m >> 1) + 2) : ((m >> 1) + 7)) & 7);

const TRI_DIRS = 12;
const TRI12_UX = Float32Array.from({ length: TRI_DIRS }, (_, d) => Math.sin((d * 30) * RAD));
const TRI12_UY = Float32Array.from({ length: TRI_DIRS }, (_, d) => Math.cos((d * 30) * RAD));
const TRI12_DP_M0 = Uint8Array.from({ length: TRI_DIRS }, (_, d) => Math.floor((d * DIRS) / TRI_DIRS) & 15);
const TRI12_DP_M1 = Uint8Array.from({ length: TRI_DIRS }, (_, d) => (Math.floor((d * DIRS) / TRI_DIRS) + 1) & 15);
const TRI12_DP_FRAC = Float32Array.from({ length: TRI_DIRS }, (_, d) => {
  const pos = (d * DIRS) / TRI_DIRS;
  return pos - Math.floor(pos);
});
const MAX_TRI_WINDOW_FRAMES = 14;

export interface SolvedXcFields {
  readonly openM: Float32Array;
  readonly triangleM: Float32Array;
  readonly bearingDeg: Int16Array;
  readonly dayPeakOpenM: Float32Array;
  readonly dayPeakTriangleM: Float32Array;
  readonly bestStartFrameIdx: Int16Array;
  readonly bestDayBearingDeg: Int16Array;
}

interface AdvectionScratch {
  readonly validK: Uint8Array;
  readonly canContK: Uint8Array;
  readonly dx: Float32Array;
  readonly dy: Float32Array;
  readonly endFx: Float32Array;
  readonly endFy: Float32Array;
  readonly rayCap12: Float32Array;
  readonly probeDist12: Float32Array;
  readonly probeFx12: Float32Array;
  readonly probeFy12: Float32Array;
  readonly gsOut12: Float32Array;
  readonly gsBack12: Float32Array;
}

function wrapCol(c: number, C: number): number {
  return ((c % C) + C) % C;
}

function stepNeighbors(c: number, r: number, endFx: number, endFy: number, C: number, R: number, wrap: boolean): [number, number] {
  const destC = wrap ? wrapCol(Math.round(endFx), C) : Math.min(C - 1, Math.max(0, Math.round(endFx)));
  const destR = Math.min(R - 1, Math.max(0, Math.round(endFy)));
  const dfx = endFx - c, dfy = endFy - r;
  const fwdC = dfx > 1e-4 ? (wrap ? wrapCol(c + 1, C) : Math.min(C - 1, c + 1)) : dfx < -1e-4 ? (wrap ? wrapCol(c - 1, C) : Math.max(0, c - 1)) : c;
  const fwdR = dfy > 1e-4 ? Math.min(R - 1, r + 1) : dfy < -1e-4 ? Math.max(0, r - 1) : r;
  return [destR * C + destC, fwdR * C + fwdC];
}

const SOLVER_DDA_OPTS = { unwrappedX: true, pinchCorners: true } as const;

/**
 * Bilinear interpolation of `dpNext` directional plane `m` at fractional `(fx, fy)`.
 * Requires the nearest endpoint cell to be passable with active lift (`vAirNext > 0`) and clearance,
 * then renormalizes across passable corners so removing nearby barriers monotonically preserves or increases reach.
 */
function sampleBilinearDp(
  dpNext: Float32Array,
  cellPassableNext: Uint8Array,
  vAirNext: Float32Array,
  nextFOff: number,
  crestM: Float32Array,
  refAltM: number,
  minClearM: number,
  C: number,
  R: number,
  wrapLongitude: boolean,
  originCell: number,
  fx: number,
  fy: number,
  m: number
): number {
  if (fy < 0 || fy > R - 1 || (!wrapLongitude && (fx < 0 || fx > C - 1))) return -1;
  const r0 = Math.min(R - 1, Math.max(0, Math.floor(fy)));
  const r1 = Math.min(R - 1, r0 + 1);
  const ty = fy - r0;
  let c0: number, c1: number, tx: number;
  if (wrapLongitude) {
    const wfx = ((fx % C) + C) % C;
    c0 = Math.floor(wfx); c1 = (c0 + 1) % C; tx = wfx - c0;
  } else {
    const cfx = Math.min(C - 1, Math.max(0, fx));
    c0 = Math.floor(cfx); c1 = Math.min(C - 1, c0 + 1); tx = cfx - c0;
  }
  const nearIdx = (ty < 0.5 ? r0 : r1) * C + (tx < 0.5 ? c0 : c1);
  const cornerOk = (idx: number) => cellPassableNext[idx] === 1 && vAirNext[nextFOff + idx]! > 0 && refAltM - crestM[idx]! >= minClearM;
  if (!cornerOk(nearIdx)) return -1;
  const i00 = r0 * C + c0, i10 = r0 * C + c1, i01 = r1 * C + c0, i11 = r1 * C + c1;
  const w00 = (1 - tx) * (1 - ty), w10 = tx * (1 - ty), w01 = (1 - tx) * ty, w11 = tx * ty;
  let sum = 0, wSum = 0, origTerm = 0, origW = 0;
  const add = (idx: number, w: number) => {
    if (w <= 1e-4 || !cornerOk(idx)) return;
    const v = w * dpNext[idx * DIRS + m]!;
    if (nearIdx === originCell && idx === originCell) { origTerm += v; origW += w; }
    else { sum += v; wSum += w; }
  };
  add(i00, w00); add(i10, w10); add(i01, w01); add(i11, w11);
  if (nearIdx === originCell) {
    return wSum > 1e-4 ? origTerm + (1 - origW) * (sum / wSum) : origW > 1e-4 ? origTerm : -1;
  }
  return wSum > 1e-4 ? sum / wSum : -1;
}

/**
 * Traces `(x0, y0) -> (fx1, fy1)` across `totalM` using `ddaGridSegment`, checking every crossed cell for coverage,
 * hazard/unavailability (across `[curFOff, nextFOff]`), terrain clearance, and 3D glide-sink & thermal-recovery continuity
 * so dead-air gaps wider than `(altM - (crestM + minClearM)) / sinkPerMeter` terminate at exact glide exhaustion.
 */
function traceAdvectionRay(
  gridSpec: { readonly width: number; readonly height: number; readonly wrapLongitude: boolean },
  originCell: number,
  x0: number,
  y0: number,
  fx1: number,
  fy1: number,
  totalM: number,
  startAltM: number,
  sinkPerMeter: number,
  gsMps: number,
  minClearM: number,
  covered: Uint8Array,
  land: Uint8Array,
  crestM: Float32Array,
  ceilingM: Float32Array,
  climbMps: Float32Array,
  hazard: Uint8Array,
  unavailable: Uint8Array,
  curFOff: number,
  nextFOff: number,
  pureGlide = false
): { reachedM: number; endAltM: number; blocked: boolean; lastLandOtherM: number } {
  if (totalM <= 1) return { reachedM: 0, endAltM: startAltM, blocked: false, lastLandOtherM: 0 };
  const C = gridSpec.width;
  let reachedM = 0, lastLandOtherM = 0, blocked = false;
  let altM = startAltM, budgetM = totalM;

  ddaGridSegment(gridSpec, x0, y0, fx1, fy1, 0, totalM, (col, row, startM, endM) => {
    if (col < 0 || row < 0) { blocked = true; return false; }
    const idx = row * C + col;
    const segM = endM - startM;
    const reqAlt = crestM[idx]! + minClearM;
    if (idx !== originCell) {
      if (!covered[idx]
        || hazard[curFOff + idx] || unavailable[curFOff + idx]
        || hazard[nextFOff + idx] || unavailable[nextFOff + idx]
        || altM < reqAlt) {
        blocked = true;
        return false;
      }
    }
    if (segM <= 1e-3) {
      reachedM = Math.min(endM, reachedM);
      return true;
    }
    const fc = curFOff + idx;
    const cl = pureGlide ? 0 : climbMps[fc]!, ceil = ceilingM[fc]!;
    const canTherm = !pureGlide && cl > 0.15 && Number.isFinite(ceil) && ceil >= reqAlt;
    if (!canTherm) {
      if (sinkPerMeter > 0) {
        const allowM = Math.max(0, (altM - reqAlt) / sinkPerMeter);
        const takeM = Math.min(segM, budgetM, allowM);
        altM -= takeM * sinkPerMeter;
        budgetM -= takeM;
        const stopAt = startM + takeM;
        reachedM = stopAt;
        if (idx !== originCell && land[idx] && takeM > 1) lastLandOtherM = stopAt;
        if (takeM + 1e-3 < segM || budgetM <= 1e-3) {
          blocked = true;
          return false;
        }
        return true;
      }
    } else {
      if (altM > ceil && sinkPerMeter > 0) {
        const dDown = Math.min(segM, budgetM, (altM - ceil) / sinkPerMeter);
        altM -= dDown * sinkPerMeter;
      } else if (altM < ceil) {
        const climbCostM = ((ceil - altM) / cl) * Math.max(1.5, gsMps);
        if (budgetM <= climbCostM) {
          altM += (budgetM / Math.max(1.5, gsMps)) * cl;
          reachedM = startM;
          blocked = true;
          return false;
        }
        budgetM -= climbCostM;
        altM = ceil;
      }
      const takeM = Math.min(segM, budgetM);
      budgetM -= takeM;
      const stopAt = startM + takeM;
      reachedM = stopAt;
      if (idx !== originCell && land[idx] && takeM > 1) lastLandOtherM = stopAt;
      if (takeM + 1e-3 < segM) {
        blocked = true;
        return false;
      }
      return true;
    }
    reachedM = endM;
    if (idx !== originCell && land[idx]) lastLandOtherM = endM;
    return true;
  }, SOLVER_DDA_OPTS);

  return { reachedM, endAltM: altM, blocked, lastLandOtherM };
}

function stepOpenReachSubframe(
  lattice: XcLattice,
  basis: GridMetricBasis,
  polar: XcWingPolar,
  vAirField: Float32Array,
  f: number,
  sub: number,
  subDt: number,
  dpNext: Float32Array,
  dpCur: Float32Array,
  cellPassableNext: Uint8Array,
  sc: AdvectionScratch
): void {
  const {
    columns: C, rows: R, frames, covered, land, hazard, unavailable, daylight,
    ceilingM, climbMps, crestM, groundM, windU, windV, dxM, dyM, wrapLongitude
  } = lattice;
  const cells = C * R, F = frames.length;
  const curFOff = f * cells, nextFOff = (f + 1 < F ? f + 1 : f) * cells;
  const trimAirMps = polar.trimSpeedKmh / 3.6, trimSinkMps = polar.trimSinkMps;
  const minCellStepM = Math.min(dxM, dyM) * 0.72;
  const gridSpec = { width: C, height: R, wrapLongitude };
  const { dFxEast, dFyEast, dFxNorth, dFyNorth } = basis;
  const { validK, canContK, dx: sDx, dy: sDy, endFx, endFy } = sc;

  for (let cell = 0; cell < cells; cell++) {
    const fcCur = curFOff + cell, fcNext = nextFOff + cell;
    cellPassableNext[cell] = covered[cell] && !hazard[fcCur] && !unavailable[fcCur] && !hazard[fcNext] && !unavailable[fcNext] ? 1 : 0;
  }

  dpCur.fill(0);
  for (let cell = 0; cell < cells; cell++) {
    const fc = curFOff + cell;
    if (!covered[cell] || hazard[fc] || unavailable[fc] || !daylight[fc]) continue;
    // Trailing-interval hazards (`(t_f, t_{f+1}]` stored on `f + 1`) apply throughout `[t_f, t_{f+1}]`
    if (f + 1 < F && (hazard[nextFOff + cell] || unavailable[nextFOff + cell])) continue;

    const r = (cell / C) | 0, c = cell - r * C;
    const ceil = ceilingM[fc]!, crest = crestM[cell]!;
    if (!Number.isFinite(ceil) || ceil - crest < 150) continue;
    const wu = windU[fc]!, wv = windV[fc]!;
    const refTerrainM = Math.max(groundM[cell]!, crest);
    const workM = Math.max(0, ceil - refTerrainM - 150);
    const vAirXc = vAirField[fc]!;
    const cellBase = cell * DIRS;
    const fxE = dFxEast[cell]!, fyE = dFyEast[cell]!, fxN = dFxNorth[cell]!, fyN = dFyNorth[cell]!;

    if (vAirXc > 0) {
      let anyValid = false;
      for (let k = 0; k < HEADINGS; k++) {
        const rawDx = (vAirXc * HDG_UX[k]! + wu) * subDt;
        const rawDy = (vAirXc * HDG_UY[k]! + wv) * subDt;
        const totalM = Math.hypot(rawDx, rawDy);
        if (totalM < 100) { validK[k] = 0; continue; }
        const gsK = totalM / subDt;
        const glideGsK = Math.max(1.5, Math.hypot(trimAirMps * HDG_UX[k]! + wu, trimAirMps * HDG_UY[k]! + wv));
        const sinkPerM = trimSinkMps / glideGsK;
        const dfx = rawDx * fxE + rawDy * fxN;
        const dfy = rawDx * fyE + rawDy * fyN;
        const targetFx = c + dfx, targetFy = r + dfy;

        const tr = traceAdvectionRay(
          gridSpec, cell, c, r, targetFx, targetFy, totalM,
          ceil, sinkPerM, gsK, polar.minClearanceM,
          covered, land, crestM, ceilingM, climbMps, hazard, unavailable, curFOff, nextFOff
        );

        if (!tr.blocked) {
          validK[k] = 1;
          canContK[k] = 1;
          sDx[k] = rawDx;
          sDy[k] = rawDy;
          endFx[k] = targetFx;
          endFy[k] = targetFy;
          anyValid = true;
        } else if (tr.lastLandOtherM >= minCellStepM) {
          const frac = tr.lastLandOtherM / totalM;
          validK[k] = 1;
          canContK[k] = 0;
          sDx[k] = rawDx * frac;
          sDy[k] = rawDy * frac;
          endFx[k] = c + dfx * frac;
          endFy[k] = r + dfy * frac;
          anyValid = true;
        } else {
          validK[k] = 0;
          canContK[k] = 0;
        }
      }
      if (!anyValid) continue;

      const rawBonusM = land[cell] && workM > 350 ? Math.min(8000, (workM - 350) * polar.glideRatio * 0.45) : 0;
      for (let m = 0; m < DIRS; m++) {
        const ux = DIR_UX[m]!, uy = DIR_UY[m]!;
        let best = 0;
        for (let slot = 0; slot < 3; slot++) {
          const k = slot === 0 ? FWD_K0[m]! : slot === 1 ? FWD_K1[m]! : FWD_K2[m]!;
          if (!validK[k]) continue;
          const stepGain = sDx[k]! * ux + sDy[k]! * uy;
          if (stepGain <= 0) continue;
          let total = 0;
          if (canContK[k]) {
            const cont = sampleBilinearDp(dpNext, cellPassableNext, vAirField, nextFOff, crestM, ceil, polar.minClearanceM, C, R, wrapLongitude, cell, endFx[k]!, endFy[k]!, m);
            if (cont > 0) {
              total = stepGain + cont;
            } else {
              const [destIdx, fwdIdx] = stepNeighbors(c, r, endFx[k]!, endFy[k]!, C, R, wrapLongitude);
              const fwdOpen = fwdIdx !== cell && land[fwdIdx] === 1 && cellPassableNext[fwdIdx] === 1 && ceil - crestM[fwdIdx]! >= polar.minClearanceM;
              if ((destIdx !== cell && land[destIdx]) || fwdOpen) {
                let verifiedBonusM = 0;
                if (rawBonusM > 100 && climbMps[curFOff + destIdx]! > 0.15) {
                  const bEast = rawBonusM * ux, bNorth = rawBonusM * uy;
                  const bFx1 = endFx[k]! + bEast * fxE + bNorth * fxN;
                  const bFy1 = endFy[k]! + bEast * fyE + bNorth * fyN;
                  const bGs = Math.max(1.5, Math.hypot(trimAirMps * ux + wu, trimAirMps * uy + wv));
                  const bTr = traceAdvectionRay(
                    gridSpec, destIdx, endFx[k]!, endFy[k]!, bFx1, bFy1, rawBonusM,
                    ceil, trimSinkMps / bGs, bGs, 150,
                    covered, land, crestM, ceilingM, climbMps, hazard, unavailable, curFOff, nextFOff, true
                  );
                  verifiedBonusM = bTr.blocked ? bTr.lastLandOtherM : rawBonusM;
                }
                total = stepGain + verifiedBonusM;
              }
            }
          } else {
            total = stepGain;
          }
          if (total > best) best = total;
        }
        dpCur[cellBase + m] = best;
      }
      continue;
    }

    if (workM <= 0) continue;
    const glideSec = Math.min(subDt, workM / trimSinkMps), isLand = land[cell] === 1;
    for (let m = 0; m < DIRS; m++) {
      const ux = DIR_UX[m]!, uy = DIR_UY[m]!;
      const rawDx = (trimAirMps * ux + wu) * glideSec, rawDy = (trimAirMps * uy + wv) * glideSec;
      const gain = rawDx * ux + rawDy * uy;
      const totalM = Math.hypot(rawDx, rawDy);
      if (gain <= 0 || totalM < minCellStepM) continue;
      const dfx = rawDx * fxE + rawDy * fxN, dfy = rawDx * fyE + rawDy * fyN;
      const targetFx = c + dfx, targetFy = r + dfy;
      const sinkPerM = (trimSinkMps * glideSec) / totalM;
      const tr = traceAdvectionRay(
        gridSpec, cell, c, r, targetFx, targetFy, totalM,
        ceil, sinkPerM, totalM / Math.max(1, glideSec), 150,
        covered, land, crestM, ceilingM, climbMps, hazard, unavailable, curFOff, nextFOff, true
      );
      if (tr.blocked) continue;
      const [dest, fwdIdx] = stepNeighbors(c, r, targetFx, targetFy, C, R, wrapLongitude);
      if (dest === cell && (fwdIdx === cell || !cellPassableNext[fwdIdx] || !land[fwdIdx] || ceil - crestM[fwdIdx]! < 150)) continue;
      const landDest = dest === cell ? fwdIdx : dest;
      let best = isLand && land[landDest] ? gain : 0;
      const endGlideAlt = ceil - glideSec * trimSinkMps;
      if (workM >= 600 && climbMps[nextFOff + landDest]! > 0.25 && endGlideAlt - Math.max(groundM[landDest]!, crestM[landDest]!) >= polar.minClearanceM) {
        const cont = sampleBilinearDp(dpNext, cellPassableNext, vAirField, nextFOff, crestM, endGlideAlt, 150, C, R, wrapLongitude, cell, targetFx, targetFy, m);
        if (cont > 0 && gain + cont > best) best = gain + cont;
      }
      dpCur[cellBase + m] = best;
    }
  }
  dpNext.set(dpCur);
}

/**
 * Integrates effective ground speed across EVERY cell along `(fx0, fy0) -> (fx1, fy1)` across `[fStart..fEnd]` (plus `hazardCheckEnd`),
 * rejecting immediately if any crossed cell (or diagonal corner pinch) is uncovered, hazardous, unavailable, lacks lift, or fails `minClearanceM`.
 */
function corridorSpanEffectiveGs(
  gridSpec: { readonly width: number; readonly height: number; readonly wrapLongitude: boolean },
  C: number,
  cells: number,
  fStart: number,
  fEnd: number,
  fHazEnd: number,
  fx0: number,
  fy0: number,
  fx1: number,
  fy1: number,
  distM: number,
  ux: number,
  uy: number,
  minClearM: number,
  covered: Uint8Array,
  land: Uint8Array,
  hazard: Uint8Array,
  unavailable: Uint8Array,
  ceilingM: Float32Array,
  crestM: Float32Array,
  vAirField: Float32Array,
  windU: Float32Array,
  windV: Float32Array
): number {
  if (distM < 1000) return 0;
  let totalSec = 0, endCell = -1;
  const nFrames = fEnd - fStart + 1;
  const ok = ddaGridSegment(gridSpec, fx0, fy0, fx1, fy1, 0, distM, (col, row, startM, endM) => {
    if (col < 0 || row < 0) return false;
    const idx = row * C + col;
    if (!covered[idx]) return false;
    const segM = endM - startM;
    if (segM > 1e-3) endCell = idx;
    const crest = crestM[idx]!;
    for (let fi = fStart; fi <= fHazEnd; fi++) {
      const fc = fi * cells + idx;
      if (hazard[fc] || unavailable[fc]) return false;
    }
    let invGsSum = 0;
    for (let fi = fStart; fi <= fEnd; fi++) {
      const fc = fi * cells + idx, va = vAirField[fc]!;
      if (va <= 0 || ceilingM[fc]! - crest < minClearM) return false;
      if (segM > 1e-3) {
        const gs = courseGroundSpeedMps(va, windU[fc]!, windV[fc]!, ux, uy);
        if (gs <= 0) return false;
        invGsSum += 1 / gs;
      }
    }
    if (segM > 1e-3) totalSec += segM * (invGsSum / nFrames);
    return true;
  }, SOLVER_DDA_OPTS);
  return ok && totalSec > 0 && endCell >= 0 && land[endCell] ? distM / totalSec : 0;
}

/** Precomputes maximum contiguous land distance along each of the 12 triangle rays using exact Voronoi cell traversal. */
function precomputeLandRayCaps(lattice: XcLattice, basis: GridMetricBasis, onlyCell?: number): Float32Array {
  const { columns: C, rows: R, covered, land, dxM, dyM, wrapLongitude } = lattice;
  const cells = C * R;
  const maxDomainM = Math.min(360_000, Math.hypot(C * dxM, R * dyM));
  const gridSpec = { width: C, height: R, wrapLongitude };
  const { dFxEast, dFyEast, dFxNorth, dFyNorth } = basis;
  const caps = new Float32Array(cells * TRI_DIRS);
  const startCell = onlyCell ?? 0, endCell = onlyCell !== undefined ? onlyCell + 1 : cells;

  for (let cell = startCell; cell < endCell; cell++) {
    if (!covered[cell] || !land[cell]) continue;
    const r0 = (cell / C) | 0, c0 = cell - r0 * C;
    const fxE = dFxEast[cell]!, fyE = dFyEast[cell]!, fxN = dFxNorth[cell]!, fyN = dFyNorth[cell]!;
    const base = cell * TRI_DIRS;
    for (let d = 0; d < TRI_DIRS; d++) {
      const eM = maxDomainM * TRI12_UX[d]!, nM = maxDomainM * TRI12_UY[d]!;
      const fx1 = c0 + eM * fxE + nM * fxN, fy1 = r0 + eM * fyE + nM * fyN;
      let cap = 0;
      ddaGridSegment(gridSpec, c0, r0, fx1, fy1, 0, maxDomainM, (col, row, startM, endM) => {
        if (col < 0 || row < 0) return false;
        const idx = row * C + col;
        if (!covered[idx] || !land[idx]) return false;
        if (endM - startM > 1e-3) cap = endM;
        return true;
      }, SOLVER_DDA_OPTS);
      caps[base + d] = cap;
    }
  }
  return caps;
}

function evalCellClosedTriangleAtFrame(
  lattice: XcLattice,
  basis: GridMetricBasis,
  polar: XcWingPolar,
  maxLatticeVAir: number,
  vAirField: Float32Array,
  landRayCaps: Float32Array,
  f0: number,
  cell: number,
  openMaxM: number,
  frameDtSec: Float32Array,
  dpNext: Float32Array,
  dayIds: Int32Array,
  sc: AdvectionScratch
): number {
  if (openMaxM < 3000) return 0;
  const {
    columns: C, rows: R, covered, land, hazard, unavailable, ceilingM, crestM, windU, windV, wrapLongitude
  } = lattice;
  const cells = C * R, F = lattice.frames.length;
  const startDay = dayIds[f0 * cells + cell]!;
  const gridSpec = { width: C, height: R, wrapLongitude };
  const { rayCap12, probeDist12, probeFx12, probeFy12, gsOut12, gsBack12 } = sc;

  let maxWin = 0, fullWinSec = 0;
  while (maxWin < MAX_TRI_WINDOW_FRAMES && f0 + maxWin < F) {
    const fc = (f0 + maxWin) * cells + cell;
    if (dayIds[fc] !== startDay || vAirField[fc]! <= 0) break;
    fullWinSec += frameDtSec[f0 + maxWin]!;
    maxWin++;
  }
  if (!maxWin) return 0;

  const r0 = (cell / C) | 0, c0 = cell - r0 * C;
  const fxE = basis.dFxEast[cell]!, fyE = basis.dFyEast[cell]!, fxN = basis.dFxNorth[cell]!, fyN = basis.dFyNorth[cell]!;
  const cellBase = cell * DIRS, landCapBase = cell * TRI_DIRS;
  const maxTimeLegM = (fullWinSec * maxLatticeVAir) / 3;

  let maxRayCap = 0;
  for (let d = 0; d < TRI_DIRS; d++) {
    const m0 = TRI12_DP_M0[d]!, m1 = TRI12_DP_M1[d]!, frac = TRI12_DP_FRAC[d]!;
    const dpRay = dpNext[cellBase + m0]! * (1 - frac) + dpNext[cellBase + m1]! * frac;
    const maxDistM = Math.min(openMaxM, dpRay, landRayCaps[landCapBase + d]!);
    rayCap12[d] = maxDistM;
    if (maxDistM > maxRayCap) maxRayCap = maxDistM;
    if (maxDistM >= 1500) {
      const pDist = Math.max(1500, Math.min(maxDistM * 0.85, maxTimeLegM));
      probeDist12[d] = pDist;
      const eM = pDist * TRI12_UX[d]!, nM = pDist * TRI12_UY[d]!;
      probeFx12[d] = c0 + eM * fxE + nM * fxN;
      probeFy12[d] = r0 + eM * fyE + nM * fyN;
    } else {
      probeDist12[d] = 0;
      probeFx12[d] = c0;
      probeFy12[d] = r0;
    }
  }
  if (maxRayCap < 1500) return 0;

  let max3LegCap = 0;
  for (let d0 = 0; d0 < TRI_DIRS; d0++) {
    const c0Cap = rayCap12[d0]!;
    if (c0Cap < 1500) continue;
    for (let signIdx = 0; signIdx < 2; signIdx++) {
      const turnSign = signIdx === 0 ? 1 : -1;
      const dMid = (d0 + turnSign + TRI_DIRS) % TRI_DIRS;
      const d2 = (d0 + 2 * turnSign + TRI_DIRS) % TRI_DIRS;
      const cap3 = 3 * Math.min(c0Cap, rayCap12[d2]!, rayCap12[dMid]! * 1.12, openMaxM * 0.5);
      if (cap3 > max3LegCap) max3LegCap = cap3;
    }
  }
  if (max3LegCap < 4500) return 0;

  let bestTriM = 0, totalSec = fullWinSec;
  for (let winLen = maxWin; winLen >= 1; winLen--) {
    if (Math.min(max3LegCap, totalSec * maxLatticeVAir) <= bestTriM + 1) break;

    // Partition `[f0 .. f0 + winLen - 1]` contiguously across Leg 1, Leg 2, and Leg 3 with zero skipped frames
    const s1 = f0, e1 = f0 + ((winLen * 0.34) | 0), h1 = Math.min(F - 1, e1 + 1);
    const s2 = e1, e2 = f0 + ((winLen * 0.67) | 0), h2 = Math.min(F - 1, e2 + 1);
    const s3 = e2, e3 = f0 + winLen - 1, h3 = Math.min(F - 1, e3 + 1);

    for (let d = 0; d < TRI_DIRS; d++) {
      const pDist = probeDist12[d]!;
      if (pDist < 1500 || 3 * Math.min(rayCap12[d]!, openMaxM * 0.5) <= bestTriM + 1) {
        gsOut12[d] = 0;
        gsBack12[d] = 0;
        continue;
      }
      const ux = TRI12_UX[d]!, uy = TRI12_UY[d]!;
      gsOut12[d] = corridorSpanEffectiveGs(
        gridSpec, C, cells, s1, e1, h1, c0, r0, probeFx12[d]!, probeFy12[d]!, pDist,
        ux, uy, polar.minClearanceM, covered, land, hazard, unavailable, ceilingM, crestM, vAirField, windU, windV
      );
      gsBack12[d] = corridorSpanEffectiveGs(
        gridSpec, C, cells, s3, e3, h3, c0, r0, probeFx12[d]!, probeFy12[d]!, pDist,
        -ux, -uy, polar.minClearanceM, covered, land, hazard, unavailable, ceilingM, crestM, vAirField, windU, windV
      );
    }

    const maxGs2Bound = Math.max(4, maxLatticeVAir * 1.6);
    const midFc = s2 * cells + cell;
    const midVa = Math.max(0.5, vAirField[midFc]!), midWu = windU[midFc]!, midWv = windV[midFc]!;
    for (let d0 = 0; d0 < TRI_DIRS; d0++) {
      const cap0 = rayCap12[d0]!, gs1 = gsOut12[d0]!;
      if (cap0 < 1500 || gs1 <= 0) continue;

      for (let signIdx = 0; signIdx < 2; signIdx++) {
        const turnSign = signIdx === 0 ? 1 : -1;
        const dMid = (d0 + turnSign + TRI_DIRS) % TRI_DIRS;
        const d2 = (d0 + 2 * turnSign + TRI_DIRS) % TRI_DIRS;
        const gs3 = gsBack12[d2]!;
        if (gs3 <= 0) continue;
        const maxLegM = Math.min(cap0, rayCap12[d2]!, rayCap12[dMid]! * 1.12, openMaxM * 0.5);
        if (3 * maxLegM <= bestTriM + 1 || maxLegM < 1500) continue;
        if (3 * Math.min(maxLegM, totalSec / (1 / gs1 + 1 / maxGs2Bound + 1 / gs3)) <= bestTriM + 1) continue;

        const leg2Dir = (d0 + 4 * turnSign + TRI_DIRS) % TRI_DIRS;
        const estGs2 = Math.max(2.0, courseGroundSpeedMps(midVa, midWu, midWv, TRI12_UX[leg2Dir]!, TRI12_UY[leg2Dir]!));
        const candLegM = Math.min(maxLegM, totalSec / (1 / gs1 + 1 / estGs2 + 1 / gs3));
        if (candLegM < 1500 || candLegM * 3 <= bestTriM + 1) continue;

        const e1M = candLegM * TRI12_UX[d0]!, n1M = candLegM * TRI12_UY[d0]!;
        const fv1x = c0 + e1M * fxE + n1M * fxN, fv1y = r0 + e1M * fyE + n1M * fyN;
        const e2M = candLegM * TRI12_UX[d2]!, n2M = candLegM * TRI12_UY[d2]!;
        const fv2x = c0 + e2M * fxE + n2M * fxN, fv2y = r0 + e2M * fyE + n2M * fyN;

        const rgs2 = corridorSpanEffectiveGs(
          gridSpec, C, cells, s2, e2, h2, fv1x, fv1y, fv2x, fv2y, candLegM,
          TRI12_UX[leg2Dir]!, TRI12_UY[leg2Dir]!, polar.minClearanceM,
          covered, land, hazard, unavailable, ceilingM, crestM, vAirField, windU, windV
        );
        if (rgs2 <= 0) continue;

        const rgs1 = Math.abs(candLegM - probeDist12[d0]!) <= 200
          ? gs1
          : corridorSpanEffectiveGs(
            gridSpec, C, cells, s1, e1, h1, c0, r0, fv1x, fv1y, candLegM,
            TRI12_UX[d0]!, TRI12_UY[d0]!, polar.minClearanceM,
            covered, land, hazard, unavailable, ceilingM, crestM, vAirField, windU, windV
          );
        if (rgs1 <= 0) continue;

        const backDir = (d2 + 6) % TRI_DIRS;
        const rgs3 = Math.abs(candLegM - probeDist12[d2]!) <= 200
          ? gs3
          : corridorSpanEffectiveGs(
            gridSpec, C, cells, s3, e3, h3, fv2x, fv2y, c0, r0, candLegM,
            TRI12_UX[backDir]!, TRI12_UY[backDir]!, polar.minClearanceM,
            covered, land, hazard, unavailable, ceilingM, crestM, vAirField, windU, windV
          );
        if (rgs3 <= 0) continue;

        const verifiedTriM = 3 * Math.min(candLegM, totalSec / (1 / rgs1 + 1 / rgs2 + 1 / rgs3));
        if (verifiedTriM >= 4500 && verifiedTriM > bestTriM) bestTriM = verifiedTriM;
      }
    }
    totalSec -= frameDtSec[f0 + winLen - 1]!;
  }
  return bestTriM;
}

interface SolveXcGridOptions {
  /** When set, evaluates closed triangles only at `triangleCell` (for point `/route-estimate` queries). */
  readonly triangleCell?: number;
}

/** Solve wind-advected, hazard-vetoed, terrain-clearing Open and Closed-Triangle reach across all frames of `lattice`. */
export function solveXcGrid(
  lattice: XcLattice,
  polar: XcWingPolar = wingFromSpeedKmh(),
  options?: SolveXcGridOptions
): SolvedXcFields {
  const { columns: C, rows: R, frames, covered, land, hazard, unavailable, daylight, ceilingM, climbMps, crestM, lons } = lattice;
  const cells = C * R, F = frames.length;
  const onlyTriCell = options?.triangleCell;
  const openM = new Float32Array(F * cells), triangleM = new Float32Array(F * cells);
  const bearingDeg = new Int16Array(F * cells).fill(-1);
  const dayPeakOpenM = new Float32Array(cells), dayPeakTriangleM = new Float32Array(cells);
  const bestStartFrameIdx = new Int16Array(cells).fill(-1), bestDayBearingDeg = new Int16Array(cells).fill(-1);
  if (!F || !cells) return { openM, triangleM, bearingDeg, dayPeakOpenM, dayPeakTriangleM, bestStartFrameIdx, bestDayBearingDeg };

  const basis = getLatticeMetricBasis(lattice);
  const frameDtSec = Float32Array.from({ length: F }, (_, f) =>
    f + 1 < F ? Math.max(900, Math.min(10_800, (frames[f + 1]!.validMs - frames[f]!.validMs) / 1000)) : 3600
  );

  const normLons = Float64Array.from({ length: cells }, (_, i) => lonNear(lons[i]!, 0));
  const dayIds = new Int32Array(F * cells);
  const vAirField = new Float32Array(F * cells);
  let maxLatticeVAir = 0.1;
  for (let f = 0; f < F; f++) {
    const ms = frames[f]!.validMs, fOff = f * cells;
    for (let cell = 0; cell < cells; cell++) {
      const fc = fOff + cell;
      dayIds[fc] = solarDayIndex(normLons[cell]!, ms);
      if (!covered[cell] || hazard[fc] || unavailable[fc] || !daylight[fc]) continue;
      const cl = climbMps[fc]!;
      if (cl > 0.12 && ceilingM[fc]! - crestM[cell]! >= polar.minClearanceM) {
        const va = effectiveXcAirspeedMps(polar, cl);
        vAirField[fc] = va;
        if (va > maxLatticeVAir) maxLatticeVAir = va;
      }
    }
  }

  const landRayCaps = precomputeLandRayCaps(lattice, basis, onlyTriCell);
  const dpNext = new Float32Array(cells * DIRS);
  const dpCur = new Float32Array(cells * DIRS);
  const cellPassableNext = new Uint8Array(cells);
  const scratch: AdvectionScratch = {
    validK: new Uint8Array(HEADINGS),
    canContK: new Uint8Array(HEADINGS),
    dx: new Float32Array(HEADINGS),
    dy: new Float32Array(HEADINGS),
    endFx: new Float32Array(HEADINGS),
    endFy: new Float32Array(HEADINGS),
    rayCap12: new Float32Array(TRI_DIRS),
    probeDist12: new Float32Array(TRI_DIRS),
    probeFx12: new Float32Array(TRI_DIRS),
    probeFy12: new Float32Array(TRI_DIRS),
    gsOut12: new Float32Array(TRI_DIRS),
    gsBack12: new Float32Array(TRI_DIRS)
  };

  for (let f = F - 1; f >= 0; f--) {
    if (f + 1 < F) {
      const curOff = f * cells, nextOff = (f + 1) * cells;
      for (let cell = 0; cell < cells; cell++) {
        if (dayIds[curOff + cell] !== dayIds[nextOff + cell]) {
          dpNext.fill(0, cell * DIRS, (cell + 1) * DIRS);
        }
      }
    }

    const dtSec = frameDtSec[f]!;
    const subSteps = dtSec >= 5400 ? 2 : 1, subDt = dtSec / subSteps;
    for (let sub = subSteps - 1; sub >= 0; sub--) {
      stepOpenReachSubframe(lattice, basis, polar, vAirField, f, sub, subDt, dpNext, dpCur, cellPassableNext, scratch);
    }

    const curFOff = f * cells;
    for (let cell = 0; cell < cells; cell++) {
      const fc = curFOff + cell;
      if (!covered[cell] || !land[cell] || hazard[fc] || unavailable[fc] || !daylight[fc]) continue;
      if (!Number.isFinite(ceilingM[fc]!) || ceilingM[fc]! - crestM[cell]! < 150) continue;
      const cellBase = cell * DIRS;
      let maxD = 0, bestM = -1;
      for (let m = 0; m < DIRS; m++) {
        const d = dpNext[cellBase + m]!;
        if (d > maxD) { maxD = d; bestM = m; }
      }
      openM[fc] = maxD;
      if (bestM >= 0 && maxD >= 1000) bearingDeg[fc] = Math.round((bestM * 360) / DIRS) % 360;
      if (maxD > dayPeakOpenM[cell]!) {
        dayPeakOpenM[cell] = maxD;
        bestStartFrameIdx[cell] = f;
        bestDayBearingDeg[cell] = bearingDeg[fc]!;
      }
      if (maxD >= 3000 && (onlyTriCell === undefined || cell === onlyTriCell)) {
        const triM = evalCellClosedTriangleAtFrame(
          lattice, basis, polar, maxLatticeVAir, vAirField, landRayCaps,
          f, cell, maxD, frameDtSec, dpNext, dayIds, scratch
        );
        triangleM[fc] = triM;
        if (triM > dayPeakTriangleM[cell]!) dayPeakTriangleM[cell] = triM;
      }
    }
  }

  return { openM, triangleM, bearingDeg, dayPeakOpenM, dayPeakTriangleM, bestStartFrameIdx, bestDayBearingDeg };
}
