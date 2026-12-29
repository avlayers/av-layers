/**
 * Barrier-safe Float32 space-time reach solver (`solveXcGrid`):
 * - Uses `ddaGridSegment` along every advection ray and triangle leg so hazard walls, unavailable data, and high terrain crests
 *   cannot be jumped over at hourly steps.
 * - Uses fractional bilinear upwind continuation so sub-cell steps on coarse grids never self-loop inside a single clear cell.
 * - Transforms geographic displacements through `getLatticeMetricBasis` for projected and rotated grids (`HRDPS`, `RRFS`, `WRF`).
 */
import { ddaGridSegment, lonNear } from '@av/contracts/geometry';
import { getLatticeMetricBasis, type GridMetricBasis, type XcLattice } from './lattice.ts';
import { aloftWindCeilingMps, effectiveXcAirspeedMps, wingFromSpeedKmh, type XcWingPolar } from './polar.ts';
import { solarDayIndex } from './solar-day.ts';

const RAD = Math.PI / 180;
export const DIRS = 16;
const DIR_UX = Float32Array.from({ length: DIRS }, (_, m) => Math.sin((m * 360 / DIRS) * RAD));
const DIR_UY = Float32Array.from({ length: DIRS }, (_, m) => Math.cos((m * 360 / DIRS) * RAD));

const HEADINGS = DIRS / 2;

export interface SolvedXcFields {
  readonly openM: Float32Array;
  readonly triangleM: Float32Array;
  readonly bearingDeg: Int16Array;
  readonly dayPeakOpenM: Float32Array;
  readonly dayPeakTriangleM: Float32Array;
  readonly bestStartFrameIdx: Int16Array;
  readonly bestDayBearingDeg: Int16Array;
  readonly allowWindHazard?: boolean;
}

function wrapCol(c: number, C: number): number {
  return ((c % C) + C) % C;
}

const STEP_NB = new Int32Array(2);
function stepNeighbors(c: number, r: number, endFx: number, endFy: number, C: number, R: number, wrap: boolean): void {
  const destC = wrap ? wrapCol(Math.round(endFx), C) : Math.min(C - 1, Math.max(0, Math.round(endFx)));
  const destR = Math.min(R - 1, Math.max(0, Math.round(endFy)));
  const dfx = endFx - c, dfy = endFy - r;
  const fwdC = dfx > 1e-4 ? (wrap ? wrapCol(c + 1, C) : Math.min(C - 1, c + 1)) : dfx < -1e-4 ? (wrap ? wrapCol(c - 1, C) : Math.max(0, c - 1)) : c;
  const fwdR = dfy > 1e-4 ? Math.min(R - 1, r + 1) : dfy < -1e-4 ? Math.max(0, r - 1) : r;
  STEP_NB[0] = destR * C + destC;
  STEP_NB[1] = fwdR * C + fwdC;
}

export const SOLVER_DDA_OPTS = { unwrappedX: true, pinchCorners: true } as const;

interface Continuation {
  endAltM: number;
  readonly cells: Int32Array;
  readonly weights: Float64Array;
  count: number;
  origin: number;
  originWeight: number;
  otherWeight: number;
}

/** All directions following the same ray share its endpoint and passable bilinear corners. */
function prepareContinuation(
  out: Continuation, okNext: Uint8Array, vAir: Float32Array, nOff: number, crestM: Float32Array,
  refAlt: number, minClr: number, C: number, R: number, wrap: boolean, orig: number, fx: number, fy: number
): boolean {
  if (fy < 0 || fy > R - 1 || (!wrap && (fx < 0 || fx > C - 1))) return false;
  const r0 = Math.floor(fy), r1 = Math.min(R - 1, r0 + 1), ty = fy - r0;
  const wfx = wrap ? wrapCol(fx, C) : fx;
  const c0 = Math.floor(wfx), c1 = wrap ? (c0 + 1) % C : Math.min(C - 1, c0 + 1), tx = wfx - c0;
  const near = (ty < 0.5 ? r0 : r1) * C + (tx < 0.5 ? c0 : c1);
  out.count = 0;
  out.origin = near === orig ? orig : -1;
  out.originWeight = out.otherWeight = 0;
  for (let corner = 0; corner < 4; corner++) {
    const right = corner & 1, bottom = corner & 2;
    const i = (bottom ? r1 : r0) * C + (right ? c1 : c0);
    const w = (right ? tx : 1 - tx) * (bottom ? ty : 1 - ty);
    if (w <= 1e-4) continue;
    if (!(okNext[i] === 1 && vAir[nOff + i]! > 0 && refAlt - crestM[i]! >= minClr)) {
      if (i === near) return false;
      continue;
    }
    out.cells[out.count] = i;
    out.weights[out.count++] = w;
    if (i === out.origin) out.originWeight += w;
    else out.otherWeight += w;
  }
  return true;
}

/** Keep the origin's own weight on sub-cell steps. Renormalize only the remaining corners. */
function continuationM(dpNext: Float32Array, at: Continuation, m: number): number {
  let sum = 0, origin = 0;
  for (let j = 0; j < at.count; j++) {
    const cell = at.cells[j]!, v = at.weights[j]! * dpNext[cell * DIRS + m]!;
    if (cell === at.origin) origin += v;
    else sum += v;
  }
  if (at.otherWeight <= 1e-4) return origin;
  return origin + (1 - at.originWeight) * (sum / at.otherWeight);
}

/** Return null on a clear ray, otherwise the distance to the last land beyond the origin. */
function traceAdvectionRay(
  grid: { readonly width: number; readonly height: number; readonly wrapLongitude: boolean },
  orig: number, x0: number, y0: number, fx1: number, fy1: number, totM: number,
  alt0: number, sinkPerM: number, gs: number, minClr: number,
  cov: Uint8Array, land: Uint8Array, crestM: Float32Array, ceilM: Float32Array, clMps: Float32Array,
  haz: Uint8Array, unav: Uint8Array, cOff: number, nOff: number, glideOnly = false, requireLandEnd = false, at?: Continuation
): number | null {
  if (totM <= 1) return null;
  const C = grid.width;
  let lastLandOtherM = 0, endIdx = orig, altM = alt0, rem = totM;
  const clear = ddaGridSegment(grid, x0, y0, fx1, fy1, 0, totM, (col, row, sM, eM) => {
    if (col < 0 || row < 0) return false;
    const idx = row * C + col, seg = eM - sM, req = crestM[idx]! + minClr;
    if (idx !== orig && (!cov[idx] || haz[cOff + idx] || unav[cOff + idx] || haz[nOff + idx] || unav[nOff + idx] || altM < req)) return false;
    endIdx = idx;
    if (seg <= 1e-3) return true;
    const fc = cOff + idx, cl = glideOnly ? 0 : clMps[fc]!, ceil = ceilM[fc]!;
    if (!(cl > 0.15 && Number.isFinite(ceil) && ceil >= req)) {
      if (sinkPerM > 0) {
        const take = Math.min(seg, rem, Math.max(0, (altM - req) / sinkPerM));
        altM -= take * sinkPerM; rem -= take;
        if (idx !== orig && land[idx] && take > 1) lastLandOtherM = sM + take;
        return !(take + 1e-3 < seg) && (rem > 1e-3 || eM >= totM - 1e-3);
      }
    } else {
      if (altM > ceil && sinkPerM > 0) {
        altM -= Math.min(seg, rem, (altM - ceil) / sinkPerM) * sinkPerM;
      } else if (altM < ceil) {
        const cost = ((ceil - altM) / cl) * Math.max(1.5, gs);
        if (rem <= cost) return false;
        rem -= cost; altM = ceil;
      }
      const take = Math.min(seg, rem);
      rem -= take;
      if (idx !== orig && land[idx] && take > 1) lastLandOtherM = sM + take;
      return !(take + 1e-3 < seg);
    }
    if (idx !== orig && land[idx]) lastLandOtherM = eM;
    return true;
  }, SOLVER_DDA_OPTS);

  if (at) at.endAltM = altM;
  return clear && (!requireLandEnd || land[endIdx] === 1) ? null : lastLandOtherM;
}

function stepOpenReachSubframe(
  lattice: XcLattice,
  basis: GridMetricBasis,
  polar: XcWingPolar,
  vAirField: Float32Array,
  f: number,
  subDt: number,
  contFOff: number,
  dpNext: Float32Array,
  dpCur: Float32Array,
  cellPassableNext: Uint8Array,
  at: Continuation,
  checkpoint?: () => void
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

  for (let cell = 0; cell < cells; cell++) {
    const fcCur = curFOff + cell, fcNext = nextFOff + cell;
    cellPassableNext[cell] = covered[cell] && !hazard[fcCur] && !unavailable[fcCur] && !hazard[fcNext] && !unavailable[fcNext] ? 1 : 0;
  }

  dpCur.fill(0);
  for (let cell = 0; cell < cells; cell++) {
    if (!(cell & 255)) checkpoint?.();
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
      const rawBonusM = land[cell] && workM > 350 ? Math.min(8000, (workM - 350) * polar.glideRatio * 0.45) : 0;
      for (let k = 0; k < HEADINGS; k++) {
        const rawDx = (vAirXc * DIR_UX[k * 2]! + wu) * subDt;
        const rawDy = (vAirXc * DIR_UY[k * 2]! + wv) * subDt;
        const totalM = Math.hypot(rawDx, rawDy);
        if (totalM < 100) continue;
        const gsK = totalM / subDt;
        const glideGsK = Math.max(1.5, Math.hypot(trimAirMps * DIR_UX[k * 2]! + wu, trimAirMps * DIR_UY[k * 2]! + wv));
        const sinkPerM = trimSinkMps / glideGsK;
        const dfx = rawDx * fxE + rawDy * fxN;
        const dfy = rawDx * fyE + rawDy * fyN;
        const targetFx = c + dfx, targetFy = r + dfy;

        const stoppedM = traceAdvectionRay(
          gridSpec, cell, c, r, targetFx, targetFy, totalM,
          ceil, sinkPerM, gsK, polar.minClearanceM,
          covered, land, crestM, ceilingM, climbMps, hazard, unavailable, curFOff, nextFOff, false, false, at
        );

        if (stoppedM !== null && stoppedM < minCellStepM) continue;
        const frac = stoppedM === null ? 1 : stoppedM / totalM;
        // The reach recurrence uses Float32 displacements and endpoints.
        const dx = Math.fround(rawDx * frac), dy = Math.fround(rawDy * frac);
        const endFx = Math.fround(targetFx), endFy = Math.fround(targetFy);
        const canContinue = stoppedM === null && prepareContinuation(
          at, cellPassableNext, vAirField, contFOff, crestM, at.endAltM, polar.minClearanceM, C, R, wrapLongitude, cell, endFx, endFy
        );

        // Each of the 16 directions takes the max of its three nearest headings.
        // On odd directions the tie goes clockwise, so heading k serves offsets −3 through +2.
        let dest = -1, stepOk = false, canBonus = false;
        for (let offset = -3; offset <= 2; offset++) {
          const m = (k * 2 + offset + DIRS) % DIRS, ux = DIR_UX[m]!, uy = DIR_UY[m]!;
          const stepGain = dx * ux + dy * uy;
          if (stepGain <= 0) continue;
          let total = stepGain;
          if (stoppedM === null) {
            const cont = canContinue ? continuationM(dpNext, at, m) : 0;
            if (cont > 0) total += cont;
            else {
              if (dest < 0) {
                stepNeighbors(c, r, endFx, endFy, C, R, wrapLongitude);
                dest = STEP_NB[0]!;
                const fwd = STEP_NB[1]!;
                stepOk = Boolean(dest !== cell && land[dest]) || (fwd !== cell && land[fwd] === 1 && cellPassableNext[fwd] === 1 && at.endAltM - crestM[fwd]! >= polar.minClearanceM);
                canBonus = stepOk && rawBonusM > 100 && climbMps[curFOff + dest]! > 0.15;
              }
              if (!stepOk) continue;
              if (canBonus) {
                const bEast = rawBonusM * ux, bNorth = rawBonusM * uy;
                const bFx1 = endFx + bEast * fxE + bNorth * fxN;
                const bFy1 = endFy + bEast * fyE + bNorth * fyN;
                const bGs = Math.max(1.5, Math.hypot(trimAirMps * ux + wu, trimAirMps * uy + wv));
                total += traceAdvectionRay(
                  gridSpec, dest, endFx, endFy, bFx1, bFy1, rawBonusM,
                  at.endAltM, trimSinkMps / bGs, bGs, 150,
                  covered, land, crestM, ceilingM, climbMps, hazard, unavailable, curFOff, nextFOff, true, true
                ) ?? rawBonusM;
              }
            }
          }
          if (total > dpCur[cellBase + m]!) dpCur[cellBase + m] = total;
        }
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
      const stoppedM = traceAdvectionRay(
        gridSpec, cell, c, r, targetFx, targetFy, totalM,
        ceil, sinkPerM, totalM / Math.max(1, glideSec), 150,
        covered, land, crestM, ceilingM, climbMps, hazard, unavailable, curFOff, nextFOff, true
      );
      if (stoppedM !== null) continue;
      stepNeighbors(c, r, targetFx, targetFy, C, R, wrapLongitude);
      const dest = STEP_NB[0]!, fwdIdx = STEP_NB[1]!;
      if (dest === cell && (fwdIdx === cell || !cellPassableNext[fwdIdx] || !land[fwdIdx] || ceil - crestM[fwdIdx]! < 150)) continue;
      const landDest = dest === cell ? fwdIdx : dest;
      let best = isLand && land[landDest] ? gain : 0;
      const endGlideAlt = ceil - glideSec * trimSinkMps;
      if (workM >= 600 && climbMps[contFOff + landDest]! > 0.25 && endGlideAlt - Math.max(groundM[landDest]!, crestM[landDest]!) >= polar.minClearanceM) {
        if (prepareContinuation(at, cellPassableNext, vAirField, contFOff, crestM, endGlideAlt, 150, C, R, wrapLongitude, cell, targetFx, targetFy)) {
          const cont = continuationM(dpNext, at, m);
          if (cont > 0) best = gain + cont;
        }
      }
      dpCur[cellBase + m] = best;
    }
  }
  dpNext.set(dpCur);
}

export interface SolveXcGridOptions {
  readonly checkpoint?: () => void;
  readonly onAllocateBytes?: (bytes: number) => void;
  readonly triangleCell?: number;
  readonly triangleCellCrestM?: number;
  readonly triangleCellAirMaxM?: number;
  readonly allowWindHazard?: boolean;
}

interface OpenReachFrameContext {
  readonly lattice: XcLattice;
  readonly basis: GridMetricBasis;
  readonly maxLatticeVAir: number;
  readonly maxWindMps: number;
  readonly vAirField: Float32Array;
  readonly frameDtSec: Float32Array;
  readonly dpNext: Float32Array;
  readonly dayIds: Int32Array;
}

/**
 * Single source of truth for cell-frame hard hazards across grid reach, triangle fields, candidate graphs,
 * leg evaluation, archive `xc/v1` tiles, and `/route-estimate` diagnostics.
 */
export function isHardHazard(
  lattice: Pick<XcLattice, 'hazard' | 'windOnlyHazard' | 'windU' | 'windV'>,
  fc: number,
  polar: XcWingPolar,
  allowWindHazard = false
): boolean {
  const ceil = aloftWindCeilingMps(polar);
  const wu = lattice.windU[fc]!, wv = lattice.windV[fc]!;
  const speedSq = wu * wu + wv * wv;
  if (speedSq > ceil * ceil) return true;
  if (!lattice.hazard[fc]) return false;
  if (!allowWindHazard || !Number.isFinite(speedSq)) return true;
  return !lattice.windOnlyHazard?.[fc];
}

/** Apply this wing's airspace and hazard limits without mutating the shared source arrays. @public */
export function prepareSolvedLattice(raw: XcLattice, polar: XcWingPolar, opts?: SolveXcGridOptions): XcLattice {
  const triC = opts?.triangleCell, cells = raw.columns * raw.rows, F = raw.frames.length;
  const allowWh = Boolean(opts?.allowWindHazard);
  let haz = raw.hazard;
  for (let i = 0; i < haz.length; i++) {
    const h = isHardHazard(raw, i, polar, allowWh) ? 1 : 0;
    if (h !== haz[i]) {
      if (haz === raw.hazard) haz = raw.hazard.slice();
      haz[i] = h;
    }
  }
  let cov = raw.covered, ceil = raw.ceilingM, crest = raw.crestM;
  if (triC !== undefined && opts?.triangleCellCrestM !== undefined && opts.triangleCellCrestM < raw.crestM[triC]!) {
    crest = raw.crestM.slice(); crest[triC] = opts.triangleCellCrestM;
  }
  if (raw.airspace && cells > 0) {
    cov = raw.covered.slice(); ceil = raw.ceilingM.slice();
    for (let c = 0; c < cells; c++) {
      if (!(c & 255)) opts?.checkpoint?.();
      if (!cov[c]) continue;
      const cRef = crest[c]!, gRef = Number.isFinite(raw.groundM[c]!) ? raw.groundM[c]! : cRef;
      const cap = c === triC && opts?.triangleCellAirMaxM !== undefined
        ? opts.triangleCellAirMaxM : raw.airspace.maxAltitudeM(raw.lats[c]!, raw.lons[c]!, gRef);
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
  // Two direction buffers, daily fields, longitude and passability, plus the optional launch and airspace copies.
  const staticBytes = 8 * DIRS + 12 + 8 + 1 + 4 + (rawLattice.airspace ? 1 : 0);
  const frameBytes = 10 + 8 + 1 + (rawLattice.airspace ? 4 : 0);
  options?.onAllocateBytes?.(rawLattice.columns * rawLattice.rows * (staticBytes + rawLattice.frames.length * frameBytes)
    + 4 * rawLattice.frames.length + 48);
  const allowWindHazard = Boolean(options?.allowWindHazard);
  const lattice = prepareSolvedLattice(rawLattice, polar, options);
  const { columns: C, rows: R, frames, covered, land, hazard, unavailable, daylight, ceilingM, climbMps, crestM, lons } = lattice;
  const cells = C * R, F = frames.length;
  const openM = new Float32Array(F * cells), triangleM = new Float32Array(F * cells);
  const bearingDeg = new Int16Array(F * cells).fill(-1);
  const dayPeakOpenM = new Float32Array(cells), dayPeakTriangleM = new Float32Array(cells);
  const bestStartFrameIdx = new Int16Array(cells).fill(-1), bestDayBearingDeg = new Int16Array(cells).fill(-1);
  if (!F || !cells) return { openM, triangleM, bearingDeg, dayPeakOpenM, dayPeakTriangleM, bestStartFrameIdx, bestDayBearingDeg, allowWindHazard };

  const basis = getLatticeMetricBasis(lattice);
  const frameDtSec = Float32Array.from({ length: F }, (_, f) =>
    f + 1 < F ? Math.max(900, Math.min(10_800, (frames[f + 1]!.validMs - frames[f]!.validMs) / 1000)) : 3600
  );

  const normLons = Float64Array.from({ length: cells }, (_, i) => lonNear(lons[i]!, 0));
  const dayIds = new Int32Array(F * cells);
  const vAirField = new Float32Array(F * cells);
  let maxLatticeVAir = 0.1, maxWindSq = 0;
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
        if (evalTriangle) maxWindSq = Math.max(maxWindSq, lattice.windU[fc]! ** 2 + lattice.windV[fc]! ** 2);
      }
    }
  }

  const dpNext = new Float32Array(cells * DIRS);
  const dpCur = new Float32Array(cells * DIRS);
  const cellPassableNext = new Uint8Array(cells);
  const at: Continuation = {
    cells: new Int32Array(4), weights: new Float64Array(4),
    endAltM: 0, count: 0, origin: -1, originWeight: 0, otherWeight: 0
  };
  const ctx: OpenReachFrameContext = { lattice, basis, maxLatticeVAir, maxWindMps: Math.sqrt(maxWindSq), vAirField, frameDtSec, dpNext, dayIds };

  for (let f = F - 1; f >= 0; f--) {
    options?.checkpoint?.();
    if (f + 1 < F) {
      const curOff = f * cells, nextOff = (f + 1) * cells;
      for (let cell = 0; cell < cells; cell++) {
        if (dayIds[curOff + cell] !== dayIds[nextOff + cell]) {
          dpNext.fill(0, cell * DIRS, (cell + 1) * DIRS);
        }
      }
    }

    const curFOff = f * cells, nextFOff = (f + 1 < F ? f + 1 : f) * cells;
    const dtSec = frameDtSec[f]!;
    const subSteps = dtSec >= 5400 ? 2 : 1, subDt = dtSec / subSteps;
    for (let sub = subSteps - 1; sub >= 0; sub--) {
      const contFOff = sub === subSteps - 1 ? nextFOff : curFOff;
      stepOpenReachSubframe(lattice, basis, polar, vAirField, f, subDt, contFOff, dpNext, dpCur, cellPassableNext, at, options?.checkpoint);
    }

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

  return { openM, triangleM, bearingDeg, dayPeakOpenM, dayPeakTriangleM, bestStartFrameIdx, bestDayBearingDeg, allowWindHazard };
}
