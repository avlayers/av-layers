/**
 * Barrier-safe Float32 space-time reach solver (`solveXcGrid`):
 * - Uses `ddaGridSegment` along every advection ray and triangle leg so hazard walls, unavailable data, and high terrain crests
 *   cannot be jumped over at hourly steps.
 * - Uses fractional bilinear upwind continuation so sub-cell steps on coarse grids never self-loop inside a single clear cell.
 * - Transforms geographic displacements through `getLatticeMetricBasis` for projected and rotated grids (`HRDPS`, `RRFS`, `WRF`).
 */
import { ddaGridSegment, lonNear } from '@av/contracts/geometry';
import { getLatticeMetricBasis, type GridMetricBasis, type XcLattice } from './lattice.ts';
import { effectiveXcAirspeedMps, wingFromSpeedKmh, type XcWingPolar } from './polar.ts';
import { solarDayIndex } from './solar-day.ts';

const RAD = Math.PI / 180;
export const DIRS = 16;
const DIR_UX = Float32Array.from({ length: DIRS }, (_, m) => Math.sin((m * 360 / DIRS) * RAD));
const DIR_UY = Float32Array.from({ length: DIRS }, (_, m) => Math.cos((m * 360 / DIRS) * RAD));

const HEADINGS = 8;
const HDG_UX = Float32Array.from({ length: HEADINGS }, (_, k) => DIR_UX[k * 2]!);
const HDG_UY = Float32Array.from({ length: HEADINGS }, (_, k) => DIR_UY[k * 2]!);
const FWD_K0 = Uint8Array.from({ length: DIRS }, (_, m) => (m >> 1) & 7);
const FWD_K1 = Uint8Array.from({ length: DIRS }, (_, m) => ((m >> 1) + 1) & 7);
const FWD_K2 = Uint8Array.from({ length: DIRS }, (_, m) => ((m & 1) ? ((m >> 1) + 2) : ((m >> 1) + 7)) & 7);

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

export const SOLVER_DDA_OPTS = { unwrappedX: true, pinchCorners: true } as const;

/**
 * Bilinear interpolation of `dpNext` directional plane `m` at fractional `(fx, fy)`.
 * Requires the nearest endpoint cell to be passable with active lift (`vAirNext > 0`) and clearance,
 * then renormalizes across passable corners so removing nearby barriers monotonically preserves or increases reach.
 */
function sampleBilinearDp(
  dpNext: Float32Array, okNext: Uint8Array, vAir: Float32Array, nOff: number, crestM: Float32Array,
  refAlt: number, minClr: number, C: number, R: number, wrap: boolean, orig: number, fx: number, fy: number, m: number
): number {
  if (fy < 0 || fy > R - 1 || (!wrap && (fx < 0 || fx > C - 1))) return -1;
  const r0 = Math.min(R - 1, Math.max(0, Math.floor(fy))), r1 = Math.min(R - 1, r0 + 1), ty = fy - r0;
  const wfx = wrap ? ((fx % C) + C) % C : Math.min(C - 1, Math.max(0, fx));
  const c0 = Math.floor(wfx), c1 = wrap ? (c0 + 1) % C : Math.min(C - 1, c0 + 1), tx = wfx - c0;
  const near = (ty < 0.5 ? r0 : r1) * C + (tx < 0.5 ? c0 : c1);
  const ok = (i: number) => okNext[i] === 1 && vAir[nOff + i]! > 0 && refAlt - crestM[i]! >= minClr;
  if (!ok(near)) return -1;
  let sum = 0, wSum = 0, oTerm = 0, oW = 0;
  const add = (i: number, w: number) => {
    if (w <= 1e-4 || !ok(i)) return;
    const v = w * dpNext[i * DIRS + m]!;
    if (near === orig && i === orig) { oTerm += v; oW += w; } else { sum += v; wSum += w; }
  };
  add(r0 * C + c0, (1 - tx) * (1 - ty)); add(r0 * C + c1, tx * (1 - ty));
  add(r1 * C + c0, (1 - tx) * ty); add(r1 * C + c1, tx * ty);
  return near === orig ? (wSum > 1e-4 ? oTerm + (1 - oW) * (sum / wSum) : oW > 1e-4 ? oTerm : -1) : (wSum > 1e-4 ? sum / wSum : -1);
}

function traceAdvectionRay(
  grid: { readonly width: number; readonly height: number; readonly wrapLongitude: boolean },
  orig: number, x0: number, y0: number, fx1: number, fy1: number, totM: number,
  alt0: number, sinkPerM: number, gs: number, minClr: number,
  cov: Uint8Array, land: Uint8Array, crestM: Float32Array, ceilM: Float32Array, clMps: Float32Array,
  haz: Uint8Array, unav: Uint8Array, cOff: number, nOff: number, glideOnly = false
): { reachedM: number; endAltM: number; blocked: boolean; lastLandOtherM: number } {
  if (totM <= 1) return { reachedM: 0, endAltM: alt0, blocked: false, lastLandOtherM: 0 };
  const C = grid.width;
  let reachedM = 0, lastLandOtherM = 0, blocked = false, altM = alt0, rem = totM;
  const halt = () => { blocked = true; return false; };

  ddaGridSegment(grid, x0, y0, fx1, fy1, 0, totM, (col, row, sM, eM) => {
    if (col < 0 || row < 0) return halt();
    const idx = row * C + col, seg = eM - sM, req = crestM[idx]! + minClr;
    if (idx !== orig && (!cov[idx] || haz[cOff + idx] || unav[cOff + idx] || haz[nOff + idx] || unav[nOff + idx] || altM < req)) return halt();
    if (seg <= 1e-3) { reachedM = Math.min(eM, reachedM); return true; }
    const fc = cOff + idx, cl = glideOnly ? 0 : clMps[fc]!, ceil = ceilM[fc]!;
    if (!(!glideOnly && cl > 0.15 && Number.isFinite(ceil) && ceil >= req)) {
      if (sinkPerM > 0) {
        const take = Math.min(seg, rem, Math.max(0, (altM - req) / sinkPerM));
        altM -= take * sinkPerM; rem -= take;
        reachedM = sM + take;
        if (idx !== orig && land[idx] && take > 1) lastLandOtherM = reachedM;
        return (take + 1e-3 < seg || rem <= 1e-3) ? halt() : true;
      }
    } else {
      if (altM > ceil && sinkPerM > 0) {
        altM -= Math.min(seg, rem, (altM - ceil) / sinkPerM) * sinkPerM;
      } else if (altM < ceil) {
        const cost = ((ceil - altM) / cl) * Math.max(1.5, gs);
        if (rem <= cost) { altM += (rem / Math.max(1.5, gs)) * cl; reachedM = sM; return halt(); }
        rem -= cost; altM = ceil;
      }
      const take = Math.min(seg, rem);
      rem -= take; reachedM = sM + take;
      if (idx !== orig && land[idx] && take > 1) lastLandOtherM = reachedM;
      return take + 1e-3 < seg ? halt() : true;
    }
    reachedM = eM;
    if (idx !== orig && land[idx]) lastLandOtherM = eM;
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

export interface SolveXcGridOptions {
  readonly triangleCell?: number;
  readonly triangleCellCrestM?: number;
  readonly triangleCellAirMaxM?: number;
  readonly allowWindHazard?: boolean;
}

interface OpenReachFrameContext {
  readonly lattice: XcLattice;
  readonly basis: GridMetricBasis;
  readonly maxLatticeVAir: number;
  readonly vAirField: Float32Array;
  readonly frameDtSec: Float32Array;
  readonly dpNext: Float32Array;
  readonly dayIds: Int32Array;
}

/** Apply this wing's airspace and hazard limits without mutating the shared source arrays. @public */
export function prepareSolvedLattice(raw: XcLattice, polar: XcWingPolar, opts?: SolveXcGridOptions): XcLattice {
  const triC = opts?.triangleCell, cells = raw.columns * raw.rows, F = raw.frames.length;
  let haz = raw.hazard;
  if (opts?.allowWindHazard && raw.windOnlyHazard) {
    const wh = raw.windOnlyHazard;
    haz = Uint8Array.from(haz, (h, i) => (h && !wh[i] ? 1 : 0));
  }
  let cov = raw.covered, ceil = raw.ceilingM, crest = raw.crestM;
  if (triC !== undefined && opts?.triangleCellCrestM !== undefined && opts.triangleCellCrestM < raw.crestM[triC]!) {
    crest = raw.crestM.slice(); crest[triC] = opts.triangleCellCrestM;
  }
  if (raw.airspace && cells > 0) {
    cov = raw.covered.slice(); ceil = raw.ceilingM.slice();
    for (let c = 0; c < cells; c++) {
      if (!cov[c]) continue;
      const cRef = crest[c]!;
      const cap = c === triC && opts?.triangleCellAirMaxM !== undefined
        ? opts.triangleCellAirMaxM : raw.airspace.maxAltitudeM(raw.lats[c]!, raw.lons[c]!, cRef);
      if (cap < cRef + polar.minClearanceM) cov[c] = 0;
      else if (Number.isFinite(cap)) {
        for (let f = 0; f < F; f++) if (ceil[f * cells + c]! > cap) ceil[f * cells + c] = cap;
      }
    }
  }
  return haz === raw.hazard && cov === raw.covered && ceil === raw.ceilingM && crest === raw.crestM
    ? raw : { ...raw, hazard: haz, covered: cov, ceilingM: ceil, crestM: crest };
}

/** Solve wind-advected, hazard-vetoed, terrain-clearing Open reach across all frames of `rawLattice` (with optional per-cell triangle hook). */
export function solveXcOpenGrid(
  rawLattice: XcLattice,
  polar: XcWingPolar = wingFromSpeedKmh(),
  options?: SolveXcGridOptions,
  evalTriangle?: (ctx: OpenReachFrameContext, f: number, cell: number, openMaxM: number) => number
): SolvedXcFields {
  const lattice = prepareSolvedLattice(rawLattice, polar, options);
  const { columns: C, rows: R, frames, covered, land, hazard, unavailable, daylight, ceilingM, climbMps, crestM, lons } = lattice;
  const cells = C * R, F = frames.length;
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

  const dpNext = new Float32Array(cells * DIRS);
  const dpCur = new Float32Array(cells * DIRS);
  const cellPassableNext = new Uint8Array(cells);
  const scratch: AdvectionScratch = {
    validK: new Uint8Array(HEADINGS),
    canContK: new Uint8Array(HEADINGS),
    dx: new Float32Array(HEADINGS),
    dy: new Float32Array(HEADINGS),
    endFx: new Float32Array(HEADINGS),
    endFy: new Float32Array(HEADINGS)
  };
  const ctx: OpenReachFrameContext = { lattice, basis, maxLatticeVAir, vAirField, frameDtSec, dpNext, dayIds };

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
      if (evalTriangle) {
        const triM = evalTriangle(ctx, f, cell, maxD);
        triangleM[fc] = triM;
        if (triM > dayPeakTriangleM[cell]!) dayPeakTriangleM[cell] = triM;
      }
    }
  }

  return { openM, triangleM, bearingDeg, dayPeakOpenM, dayPeakTriangleM, bestStartFrameIdx, bestDayBearingDeg };
}
