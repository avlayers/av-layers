/** Barrier-safe Float32 space-time reach solver (`solveXcOpenGrid`) over `ddaGridSegment` and `getLatticeMetricBasis`. */
import { MAX_DIAGNOSTIC_WIND_KMH } from '@av/contracts/route-limits';
import { WIND_ROUNDING_EPSILON, KPH_PER_MPS } from '@av/contracts/units';
import { solarDayIndex } from '@av/contracts/xc-day';
import { ddaGridSegment, lonNear } from '@av/contracts/geometry';
import {
  getLatticeMetricBasis, oct8, wrapDx,
  XC_HAZ_GUST, XC_HAZ_LOW_CLOUD, XC_HAZ_RAIN, XC_HAZ_STORM, XC_HAZ_WIND_ALOFT, XC_SEVERE_STORM,
  type GridMetricBasis, type XcLattice
} from './lattice.ts';
import { SPAN_EPSILON_M, MIN_CRUISE_CLIMB_MPS, DRIFT_CAP_M, capDrift, cellSunsetMs, MIN_THERMAL_MPS, SEVERE_WIND_KMH, SHORE_DIAGONALS, WIND_STEP_MPS, waterRangeM } from './flight.ts';
import { aloftWindCeilingMps, effectiveXcAirspeedMps, maxTerminalGustMps, wingFromSpeedKmh, type XcWingPolar } from './polar.ts';

const RAD = Math.PI / 180;
export const DIRS = 16;
const DIR_UX = Float32Array.from({ length: DIRS }, (_, m) => Math.sin((m * 360 / DIRS) * RAD));
const DIR_UY = Float32Array.from({ length: DIRS }, (_, m) => Math.cos((m * 360 / DIRS) * RAD));

const HEADINGS = DIRS / 2;

// Open reach (#1580). A terminal glide uses only surplus height. A glide
// that continues into another thermal needs a deeper start and stronger lift.
const GLIDE_CLEARANCE_M = 150, BONUS_RESERVE_M = 350, BONUS_RANGE_M = 8000, BONUS_GLIDE_SHARE = 0.45;
const RESTART_HEIGHT_M = 600, RESTART_CLIMB_MPS = 0.25;
const MIN_GROUND_SPEED_MPS = 1.5, MIN_STEP_CELLS = 0.72, MIN_PROGRESS_M = 100;
const MIN_FRAME_S = 900, MAX_FRAME_S = 10_800, SPLIT_FRAME_S = 5400;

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
  lastSafeM: number;
  /** Metres flown in the step. Climbing to a higher ceiling takes time, so this can be short of the ray. */
  reachM: number;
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
  triC: number, rawTriCrestM: number,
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
    const cM = i === triC && orig !== triC ? rawTriCrestM : crestM[i]!;
    if (!(okNext[i] === 1 && vAir[nOff + i]! > 0 && refAlt - cM >= minClr)) {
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

interface RayEnv {
  readonly grid: { readonly width: number; readonly height: number; readonly wrapLongitude: boolean };
  readonly C: number;
  readonly cov: Uint8Array;
  readonly land: Uint8Array;
  readonly crestM: Float32Array;
  readonly ceilM: Float32Array;
  readonly clMps: Float32Array;
  readonly haz: Uint8Array;
  readonly unav: Uint8Array;
  readonly termBlk: Uint8Array | undefined;
  readonly cOff: number;
  readonly nOff: number;
  readonly airCapM: Float32Array | undefined;
  readonly slopM: number;
  readonly gr: number;
  readonly triC: number;
  readonly rawTriCrestM: number;
  readonly exitMask: number;
  readonly polarClr: number;
}

/** `null` while still flying at the end of the step (`at.reachM`), else metres to the last safe landing before a barrier. */
function traceAdvectionRay(
  env: RayEnv, orig: number, x0: number, y0: number, fx1: number, fy1: number,
  totM: number, alt0: number, sink: number, gs: number, minClr: number,
  glide = false, reqLand = false, at?: Continuation
): number | null {
  if (totM <= 1) return null;
  const { grid, C, cov, land, crestM, ceilM, clMps, haz, unav, termBlk, cOff, nOff, airCapM, slopM, gr, triC, rawTriCrestM, exitMask, polarClr } = env;
  if (orig === triC && exitMask !== 0xff && (exitMask & (1 << oct8(wrapDx(fx1 - x0, C, grid.wrapLongitude), fy1 - y0))) === 0 && alt0 < rawTriCrestM + polarClr) return 0;
  const hasAir = airCapM !== undefined;
  let safeM = 0, endI = orig, altM = alt0, rem = totM, wM = 0, reachM = totM, timeUp = false;
  const endStep = (m: number) => { reachM = m; timeUp = true; return false; };
  const clear = ddaGridSegment(grid, x0, y0, fx1, fy1, 0, totM, (col, row, sM, eM) => {
    if (col < 0 || row < 0) return false;
    const idx = row * C + col, seg = eM - sM, req = (idx === triC && orig !== triC ? rawTriCrestM : crestM[idx]!) + minClr;
    if (hasAir && altM > airCapM[idx]!) altM = airCapM[idx]!;
    if (idx !== orig && (!cov[idx] || haz[cOff + idx] || unav[cOff + idx] || haz[nOff + idx] || unav[nOff + idx] || altM < req)) return false;
    endI = idx;
    if (seg <= SPAN_EPSILON_M) return true;
    const isL = land[idx] === 1;
    if (isL) wM = 0;
    else if (idx !== orig && (wM += seg) - slopM > waterRangeM(altM, gr)) return false;
    const fc = cOff + idx, lOk = isL && !termBlk?.[fc] && !termBlk?.[nOff + idx], cl = glide || !isL ? 0 : clMps[fc]!, ceil = ceilM[fc]!;
    if (!(cl > MIN_THERMAL_MPS && Number.isFinite(ceil) && ceil >= req)) {
      if (sink > 0) {
        const tk = Math.min(seg, rem, Math.max(0, (altM - req) / sink));
        altM -= tk * sink; rem -= tk;
        if (idx !== orig && lOk && tk > 1) safeM = sM + tk;
        const short = tk + SPAN_EPSILON_M < seg;
        return rem <= SPAN_EPSILON_M && (short || eM < totM - SPAN_EPSILON_M) ? endStep(sM + tk) : !short;
      }
    } else {
      if (altM > ceil && sink > 0) altM -= Math.min(seg, rem, (altM - ceil) / sink) * sink;
      else if (altM < ceil) {
        const cost = ((ceil - altM) / cl) * Math.max(MIN_GROUND_SPEED_MPS, gs);
        if (rem <= cost) return endStep(sM);
        rem -= cost; altM = ceil;
      }
      const tk = Math.min(seg, rem);
      rem -= tk;
      if (idx !== orig && lOk && tk > 1) safeM = sM + tk;
      return tk + SPAN_EPSILON_M < seg ? endStep(sM + tk) : true;
    }
    if (idx !== orig && lOk) safeM = eM;
    return true;
  }, SOLVER_DDA_OPTS);
  if (at) { at.endAltM = altM; at.lastSafeM = safeM; at.reachM = reachM; }
  return (clear || timeUp) && (!reqLand || (land[endI] === 1 && !termBlk?.[cOff + endI] && !termBlk?.[nOff + endI])) ? null : safeM;
}

function stepSubframe(
  L: XcLattice, basis: GridMetricBasis, polar: XcWingPolar, vAir: Float32Array, termBlk: Uint8Array | undefined,
  f: number, subDt: number, subStartS: number, flightSec: (f: number, cell: number) => number, contOff: number, dpNext: Float32Array, dpCur: Float32Array, okNext: Uint8Array, at: Continuation,
  triC: number, rawTriCrestM: number, exitMask: number, checkpoint?: () => void
): void {
  const C = L.columns, R = L.rows, wrap = L.wrapLongitude;
  const { frames, covered: cov, land, hazard: haz, unavailable: unav, daylight: day, ceilingM: ceilM, climbMps: clMps, crestM, groundM, windU, windV, dxM, dyM, airCapM } = L;
  const cells = C * R, F = frames.length, cOff = f * cells, nOff = (f + 1 < F ? f + 1 : f) * cells;
  const tAir = polar.trimSpeedKmh / KPH_PER_MPS, tSink = polar.trimSinkMps, minClr = polar.minClearanceM, gr = polar.glideRatio;
  const minStep = Math.min(dxM, dyM) * MIN_STEP_CELLS, slopM = SHORE_DIAGONALS * Math.hypot(dxM, dyM);
  const env: RayEnv = { grid: { width: C, height: R, wrapLongitude: wrap }, C, cov, land, crestM, ceilM, clMps, haz, unav, termBlk, cOff, nOff, airCapM, slopM, gr, triC, rawTriCrestM, exitMask, polarClr: minClr };
  const { dFxEast, dFyEast, dFxNorth, dFyNorth } = basis;
  const safeEnd = (i: number) => land[i] === 1 && !termBlk?.[cOff + i] && !termBlk?.[nOff + i];

  for (let i = 0; i < cells; i++) okNext[i] = cov[i] && !haz[cOff + i] && !unav[cOff + i] && !haz[nOff + i] && !unav[nOff + i] ? 1 : 0;

  dpCur.fill(0);
  for (let cell = 0; cell < cells; cell++) {
    if (!(cell & 255)) checkpoint?.();
    const fc = cOff + cell;
    if (!cov[cell] || !land[cell] || haz[fc] || unav[fc] || !day[fc] || (f + 1 < F && (haz[nOff + cell] || unav[nOff + cell]))) continue;

    const r = (cell / C) | 0, c = cell - r * C, ceil = ceilM[fc]!, crest = crestM[cell]!;
    const dt = Math.min(subDt, flightSec(f, cell) - subStartS);
    if (!Number.isFinite(ceil) || ceil - crest < GLIDE_CLEARANCE_M || dt <= 0) continue;
    const wu = windU[fc]!, wv = windV[fc]!, workM = Math.max(0, ceil - Math.max(groundM[cell]!, crest) - GLIDE_CLEARANCE_M);
    const va = vAir[fc]!, cBase = cell * DIRS, fxE = dFxEast[cell]!, fyE = dFyEast[cell]!, fxN = dFxNorth[cell]!, fyN = dFyNorth[cell]!;

    if (va > 0) {
      const bonusM = land[cell] && workM > BONUS_RESERVE_M ? Math.min(BONUS_RANGE_M, (workM - BONUS_RESERVE_M) * gr * BONUS_GLIDE_SHARE) : 0;
      let oddMask = 0;
      for (let pass = 0; pass < 2; pass++) {
        if (pass === 1 && !oddMask) break;
        for (let k = 0; k < HEADINGS; k++) {
          if (pass === 1 && !(oddMask & (1 << k))) continue;
          const h = k * 2 + pass;
          const hx = DIR_UX[h]!, hy = DIR_UY[h]!, rDx = (va * hx + wu) * dt, rDy = (va * hy + wv) * dt, totM = Math.hypot(rDx, rDy);
          if (totM < MIN_PROGRESS_M) continue;
          const sink = tSink / Math.max(MIN_GROUND_SPEED_MPS, Math.hypot(tAir * hx + wu, tAir * hy + wv)), tFx = c + rDx * fxE + rDy * fxN, tFy = r + rDx * fyE + rDy * fyN;
          const stopM = traceAdvectionRay(env, cell, c, r, tFx, tFy, totM, ceil, sink, totM / dt, minClr, false, false, at);
          if (pass === 0 && stopM !== null) oddMask |= (1 << k) | (1 << ((k + HEADINGS - 1) % HEADINGS));
          if (stopM !== null && stopM < minStep) continue;
          const legM = stopM ?? at.reachM, frac = legM / totM, dx = Math.fround(rDx * frac), dy = Math.fround(rDy * frac);
          const eFx = Math.fround(frac < 1 ? c + (tFx - c) * frac : tFx), eFy = Math.fround(frac < 1 ? r + (tFy - r) * frac : tFy);
          const canCont = stopM === null && prepareContinuation(at, okNext, vAir, contOff, crestM, triC, rawTriCrestM, at.endAltM, minClr, C, R, wrap, cell, eFx, eFy);

          let dest = -1, stepOk = false, canBonus = false;
          for (let off = pass ? 0 : -3, end = pass ? 0 : 2; off <= end; off++) {
            const m = (h + off + DIRS) % DIRS, ux = DIR_UX[m]!, uy = DIR_UY[m]!, gain = dx * ux + dy * uy;
            if (gain <= 0) continue;
            let tot = gain;
            if (stopM === null) {
              const cont = canCont ? continuationM(dpNext, at, m) : 0;
              if (cont > 0) tot += cont;
              else {
                if (dest < 0) {
                  stepNeighbors(c, r, eFx, eFy, C, R, wrap);
                  dest = STEP_NB[0]!;
                  const fwd = STEP_NB[1]!, fwdOk = fwd !== cell && land[fwd] === 1 && okNext[fwd] === 1 && at.endAltM - (fwd === triC ? rawTriCrestM : crestM[fwd]!) >= minClr;
                  stepOk = dest !== cell ? safeEnd(dest) : fwdOk && safeEnd(fwd);
                  canBonus = stepOk && bonusM > MIN_PROGRESS_M && clMps[cOff + dest]! > MIN_THERMAL_MPS;
                }
                if (!stepOk) {
                  if (at.lastSafeM < minStep) continue;
                  tot = gain * (at.lastSafeM / legM);
                } else if (canBonus) {
                  // Even an unobstructed terminal glide adds at most bonusM to this Float32 score.
                  if (Math.fround(gain + bonusM) < dpCur[cBase + m]!) continue;
                  const bGs = Math.max(MIN_GROUND_SPEED_MPS, Math.hypot(tAir * ux + wu, tAir * uy + wv));
                  // The final glide ends by sunset where it starts (#2322).
                  const glideM = f + 1 < F && day[nOff + dest] ? bonusM : Math.min(bonusM, (flightSec(f, dest) - subStartS - dt) * bGs);
                  if (glideM > MIN_PROGRESS_M) {
                    const bE = glideM * ux, bN = glideM * uy;
                    tot += traceAdvectionRay(env, dest, eFx, eFy, eFx + bE * fxE + bN * fxN, eFy + bE * fyE + bN * fyN, glideM, at.endAltM, tSink / bGs, bGs, GLIDE_CLEARANCE_M, true, true) ?? glideM;
                  }
                }
              }
            }
            if (tot > dpCur[cBase + m]!) dpCur[cBase + m] = tot;
          }
        }
      }
      continue;
    }

    if (workM <= 0) continue;
    const gSec = Math.min(dt, workM / tSink);
    for (let m = 0; m < DIRS; m++) {
      const ux = DIR_UX[m]!, uy = DIR_UY[m]!, rDx = (tAir * ux + wu) * gSec, rDy = (tAir * uy + wv) * gSec, gain = rDx * ux + rDy * uy, totM = Math.hypot(rDx, rDy);
      if (gain <= 0 || totM < minStep) continue;
      const tFx = c + rDx * fxE + rDy * fxN, tFy = r + rDx * fyE + rDy * fyN;
      if (traceAdvectionRay(env, cell, c, r, tFx, tFy, totM, ceil, (tSink * gSec) / totM, totM / Math.max(1, gSec), GLIDE_CLEARANCE_M, true) !== null) continue;
      stepNeighbors(c, r, tFx, tFy, C, R, wrap);
      const dest = STEP_NB[0]!, fwd = STEP_NB[1]!;
      if (dest === cell && (fwd === cell || !okNext[fwd] || !land[fwd] || ceil - (fwd === triC ? rawTriCrestM : crestM[fwd]!) < GLIDE_CLEARANCE_M)) continue;
      const lDest = dest === cell ? fwd : dest, endAlt = ceil - gSec * tSink;
      let best = safeEnd(lDest) ? gain : 0;
      if (workM >= RESTART_HEIGHT_M && clMps[contOff + lDest]! > RESTART_CLIMB_MPS && endAlt - Math.max(groundM[lDest]!, lDest === triC && lDest !== cell ? rawTriCrestM : crestM[lDest]!) >= minClr
        && prepareContinuation(at, okNext, vAir, contOff, crestM, triC, rawTriCrestM, endAlt, GLIDE_CLEARANCE_M, C, R, wrap, cell, tFx, tFy)) {
        const cont = continuationM(dpNext, at, m);
        if (cont > 0) best = gain + cont;
      }
      dpCur[cBase + m] = best;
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
  readonly triangleCellExitMask?: number;
  readonly allowWindHazard?: boolean;
}

export interface OpenReachFrameContext {
  readonly lattice: XcLattice;
  readonly basis: GridMetricBasis;
  readonly maxLatticeVAir: number;
  readonly maxWindMps: number;
  readonly maxCircuitGsMps: number;
  readonly vAirField: Float32Array;
  /** Seconds `cell` may fly from daylight frame `f`: the frame's step, ending at sunset after the last one. */
  readonly flightSec: (f: number, cell: number) => number;
  readonly dpNext: Float32Array;
  readonly dayIds: Int32Array;
  readonly termBlocked?: Uint8Array;
}

/**
 * Single source of truth for cell-frame hard hazards across grid reach, triangle fields, candidate graphs,
 * leg evaluation, archive `xc/v1` tiles, and `/route-estimate` diagnostics.
 */
export function isHardHazard(
  lattice: Pick<XcLattice, 'hazard' | 'windOnlyHazard' | 'windLayerQ' | 'windTermQ' | 'windU' | 'windV'>,
  fc: number,
  polar: XcWingPolar,
  allowWindHazard = false,
  terminal = false
): boolean {
  const ceil = aloftWindCeilingMps(polar);
  const wu = lattice.windU[fc]!, wv = lattice.windV[fc]!;
  const speedSq = wu * wu + wv * wv;
  if (speedSq > ceil * ceil || (lattice.windLayerQ?.[fc] ?? 0) * WIND_STEP_MPS > ceil) return true;
  if (!lattice.hazard[fc]) return false;
  if (!allowWindHazard || !Number.isFinite(speedSq) || !lattice.windOnlyHazard?.[fc]) return true;
  return terminal && (lattice.windTermQ?.[fc] ?? 0) * WIND_STEP_MPS > maxTerminalGustMps(polar);
}

export type WeatherHazardCause = 'storm' | 'rain' | 'low-cloud' | 'gusts' | 'wind-aloft' | 'hazard';

export interface HardHazardClassification {
  readonly cause: WeatherHazardCause;
  readonly windKmh?: number;
}

const ceilKmh = (mps: number): number | undefined => {
  if (!Number.isFinite(mps) || mps <= 0) return undefined;
  const v = Math.min(MAX_DIAGNOSTIC_WIND_KMH, Math.ceil(mps * KPH_PER_MPS - WIND_ROUNDING_EPSILON));
  return v > 0 ? v : undefined;
};

/**
 * Classifies a cell-frame hard hazard with strict boolean equivalence to `isHardHazard`,
 * enforcing meteorological priority (`storm -> rain -> low-cloud -> gusts -> wind-aloft -> hazard`)
 * so convective storms with strong aloft wind report `storm` instead of `wind-aloft`.
 */
export function classifyHardHazard(
  lattice: Pick<XcLattice, 'hazard' | 'hazardMask' | 'severeHazard' | 'windOnlyHazard' | 'windLayerQ' | 'windTermQ' | 'windU' | 'windV'>,
  fc: number,
  polar: XcWingPolar,
  allowWindHazard = false,
  terminal = false
): HardHazardClassification | null {
  const ceil = aloftWindCeilingMps(polar);
  const wu = lattice.windU[fc]!, wv = lattice.windV[fc]!;
  const speedSq = wu * wu + wv * wv;
  const layerMps = (lattice.windLayerQ?.[fc] ?? 0) * WIND_STEP_MPS;
  const aloftExceeded = speedSq > ceil * ceil || layerMps > ceil;
  const hasHazard = Boolean(lattice.hazard[fc]);
  const relaxedWind = allowWindHazard && Number.isFinite(speedSq) && Boolean(lattice.windOnlyHazard?.[fc]);
  const aloftVal = () => ceilKmh(Math.max(Number.isFinite(speedSq) ? Math.sqrt(speedSq) : 0, layerMps));
  const termMps = (lattice.windTermQ?.[fc] ?? 0) * WIND_STEP_MPS;
  const gustHard = termMps * KPH_PER_MPS >= SEVERE_WIND_KMH || (terminal && termMps > maxTerminalGustMps(polar));
  const gustHit = (): HardHazardClassification => {
    const windKmh = ceilKmh(termMps);
    return windKmh !== undefined ? { cause: 'gusts', windKmh } : { cause: 'gusts' };
  };
  const aloftHit = (): HardHazardClassification => {
    const windKmh = aloftVal();
    return windKmh !== undefined ? { cause: 'wind-aloft', windKmh } : { cause: 'wind-aloft' };
  };

  if (hasHazard && !relaxedWind) {
    const mask = lattice.hazardMask?.[fc];
    if (mask !== undefined) {
      if (mask & XC_HAZ_STORM) return { cause: 'storm' };
      if (mask & XC_HAZ_RAIN) return { cause: 'rain' };
      if (mask & XC_HAZ_LOW_CLOUD) return { cause: 'low-cloud' };
      if ((mask & XC_HAZ_GUST) && gustHard) return gustHit();
      if (aloftExceeded) return aloftHit();
      if (mask & XC_HAZ_GUST) return gustHit();
      if (mask & XC_HAZ_WIND_ALOFT) return aloftHit();
      return { cause: 'hazard' };
    }
    if ((lattice.severeHazard?.[fc] ?? 0) & XC_SEVERE_STORM) return { cause: 'storm' };
    if (gustHard) return gustHit();
    if (aloftExceeded) return aloftHit();
    return { cause: 'hazard' };
  }

  if (aloftExceeded) return aloftHit();
  if (hasHazard && relaxedWind && terminal && termMps > maxTerminalGustMps(polar)) return gustHit();
  return null;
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
  let cov = raw.covered, ceil = raw.ceilingM, crest = raw.crestM, airCap: Float32Array | undefined;
  if (triC !== undefined && opts?.triangleCellCrestM !== undefined && opts.triangleCellCrestM < raw.crestM[triC]!) {
    crest = raw.crestM.slice(); crest[triC] = opts.triangleCellCrestM;
  }
  if (raw.airspace && cells > 0) {
    cov = raw.covered.slice(); ceil = raw.ceilingM.slice(); airCap = new Float32Array(cells).fill(Infinity);
    for (let c = 0; c < cells; c++) {
      if (!(c & 255)) opts?.checkpoint?.();
      if (!cov[c]) continue;
      const cRef = crest[c]!, gRef = Number.isFinite(raw.groundM[c]!) ? raw.groundM[c]! : cRef;
      const cap = c === triC && opts?.triangleCellAirMaxM !== undefined
        ? opts.triangleCellAirMaxM : raw.airspace.maxAltitudeM(raw.lats[c]!, raw.lons[c]!, gRef, raw.lowGroundM?.[c]);
      airCap[c] = cap;
      if (cap < cRef + polar.minClearanceM) cov[c] = 0;
      else if (Number.isFinite(cap)) {
        for (let f = 0; f < F; f++) if (ceil[f * cells + c]! > cap) ceil[f * cells + c] = cap;
      }
    }
  }
  return haz === raw.hazard && cov === raw.covered && ceil === raw.ceilingM && crest === raw.crestM && !airCap
    ? raw : { ...raw, hazard: haz, covered: cov, ceilingM: ceil, crestM: crest, ...(airCap ? { airCapM: airCap } : {}) };
}

/** Solve wind-advected, hazard-vetoed, terrain-clearing Open reach across all frames of `rawLattice` (with optional per-cell triangle hook). */
export function solveXcOpenGrid(
  raw: XcLattice,
  polar: XcWingPolar = wingFromSpeedKmh(),
  opts?: SolveXcGridOptions,
  /**
   * Closed triangle at frame `f` from `cell`, capped by `openMaxM`, the Open reach after the climb from launch (#2388),
   * and flown in the time left after that climb's `climbS` seconds (#2405).
   */
  evalTri?: (ctx: OpenReachFrameContext, f: number, cell: number, openMaxM: number, climbS: number) => number
): SolvedXcFields {
  const sB = 8 * DIRS + 35 + (raw.airspace ? 5 : 0), fB = 19 + (opts?.allowWindHazard && raw.windTermQ ? 1 : 0) + (raw.airspace ? 4 : 0);
  opts?.onAllocateBytes?.(raw.columns * raw.rows * (sB + raw.frames.length * fB) + 4 * raw.frames.length + 48);
  const allowWindHazard = Boolean(opts?.allowWindHazard), rTri = opts?.triangleCell;
  const triC = rTri !== undefined && ((opts?.triangleCellCrestM !== undefined && opts.triangleCellCrestM < raw.crestM[rTri]!) || (opts?.triangleCellExitMask !== undefined && opts.triangleCellExitMask > 0 && opts.triangleCellExitMask < 0xff)) ? rTri : -1;
  const rawTriCr = triC >= 0 ? raw.crestM[triC]! : 0, exitM = triC >= 0 ? (opts?.triangleCellExitMask ?? 0xff) : 0xff;
  const lattice = prepareSolvedLattice(raw, polar, opts);
  const C = lattice.columns, R = lattice.rows, { frames, covered: cov, land, hazard: haz, unavailable: unav, daylight: day, ceilingM: ceilM, climbMps: clM, crestM: crM, lons } = lattice;
  const cells = C * R, F = frames.length;
  const openM = new Float32Array(F * cells), triangleM = new Float32Array(F * cells), bearingDeg = new Int16Array(F * cells).fill(-1);
  const dayPeakOpenM = new Float32Array(cells), dayPeakTriangleM = new Float32Array(cells);
  const bestStartFrameIdx = new Int16Array(cells).fill(-1), bestDayBearingDeg = new Int16Array(cells).fill(-1);
  if (!F || !cells) return { openM, triangleM, bearingDeg, dayPeakOpenM, dayPeakTriangleM, bestStartFrameIdx, bestDayBearingDeg, allowWindHazard };

  const basis = getLatticeMetricBasis(lattice);
  const frameDtSec = Float32Array.from({ length: F }, (_, f) => f + 1 < F ? Math.max(MIN_FRAME_S, Math.min(MAX_FRAME_S, (frames[f + 1]!.validMs - frames[f]!.validMs) / 1000)) : 3600);
  const sunF = new Int16Array(cells).fill(-1), sunS = new Float32Array(cells), baseM = new Float32Array(cells);
  const flightSec = (f: number, cell: number): number => {
    const dt = frameDtSec[f]!;
    if (f + 1 < F && day[(f + 1) * cells + cell]) return dt;
    if (sunF[cell] !== f) { sunF[cell] = f; sunS[cell] = (cellSunsetMs(lattice, f, cell) - frames[f]!.validMs) / 1000; }
    return Math.min(dt, sunS[cell]!);
  };
  /** Seconds to climb from launch to cloud base at frame-cell `fc`, at that frame's lift. */
  const climbSec = (fc: number, cell: number): number => {
    const g = lattice.groundM[cell]!;
    return Math.max(0, ceilM[fc]! - (Number.isFinite(g) ? g : crM[cell]!)) / clM[fc]!;
  };
  /**
   * Reach from a launch at frame `f` (#2322): the reach from cloud base when the climb from the ground at the frame's lift
   * tops out, read between this frame's `fromBaseM` and the next frame's `nextFromBaseM` by the climb's share of the step,
   * or toward 0 at sunset.
   */
  const launchReachM = (f: number, cell: number, fromBaseM: number, nextFromBaseM: number): number => {
    const fc = f * cells + cell;
    if (!(clM[fc]! > MIN_THERMAL_MPS) || !(fromBaseM > 0)) return 0;
    const climbS = climbSec(fc, cell), flyS = flightSec(f, cell);
    const nextM = f + 1 < F && flyS >= frameDtSec[f]! && dayIds[fc] === dayIds[fc + cells] ? nextFromBaseM : 0;
    return fromBaseM + Math.min(1, climbS / flyS) * (nextM - fromBaseM);
  };
  /**
   * Open reach from a launch with the climb's drift (capped, as in the finder): reach along the heading that gains most
   * from it, plus the drift along that heading. Sets `driftBestM` to that heading. Only a launch with reach gains any.
   */
  let driftBestM = -1;
  const driftReachM = (f: number, cell: number, base: number, openM0: number, nextFromBaseM: number): number => {
    const fc = f * cells + cell;
    const upS = Math.min(climbSec(fc, cell), flightSec(f, cell));
    const [kE, kN] = capDrift(lattice.windU[fc]! * upS, lattice.windV[fc]! * upS, DRIFT_CAP_M);
    let best = openM0;
    driftBestM = -1;
    if (!(openM0 > 0) || (!kE && !kN)) return best;
    best = -Infinity;
    for (let m = 0; m < DIRS; m++) {
      const d = dpNext[base + m]!;
      if (!(d > 0)) continue;
      const reach = launchReachM(f, cell, d, nextFromBaseM) + kE * DIR_UX[m]! + kN * DIR_UY[m]!;
      if (reach > best) { best = reach; driftBestM = m; }
    }
    return Math.max(0, best);
  };
  const normLons = Float64Array.from({ length: cells }, (_, i) => lonNear(lons[i]!, 0));
  const dayIds = new Int32Array(F * cells), vAirField = new Float32Array(F * cells);
  let maxVa = 0.1, maxWSq = 0, hasGap = false, minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;
  for (let f = 0; f < F; f++) {
    const ms = frames[f]!.validMs, fOff = f * cells;
    for (let cell = 0; cell < cells; cell++) {
      const fc = fOff + cell;
      dayIds[fc] = solarDayIndex(normLons[cell]!, ms);
      if (!cov[cell] || haz[fc] || unav[fc] || !day[fc] || !land[cell]) continue;
      if (evalTri) {
        const wu = lattice.windU[fc]!, wv = lattice.windV[fc]!;
        minU = Math.min(minU, wu); maxU = Math.max(maxU, wu); minV = Math.min(minV, wv); maxV = Math.max(maxV, wv);
      }
      const cl = clM[fc]!;
      if (cl > MIN_CRUISE_CLIMB_MPS && ceilM[fc]! - crM[cell]! >= polar.minClearanceM) {
        const va = effectiveXcAirspeedMps(polar, cl);
        vAirField[fc] = va; maxVa = Math.max(maxVa, va);
        if (evalTri) maxWSq = Math.max(maxWSq, lattice.windU[fc]! ** 2 + lattice.windV[fc]! ** 2);
      } else if (evalTri) hasGap = true;
    }
  }
  const maxCircuitGsMps = (hasGap ? Math.max(maxVa, polar.trimSpeedKmh / KPH_PER_MPS) : maxVa) + (minU <= maxU ? 0.5 * Math.hypot(maxU - minU, maxV - minV) : 0);
  const termBlocked = allowWindHazard && raw.windOnlyHazard && raw.windTermQ
    ? Uint8Array.from({ length: F * cells }, (_, fc) => isHardHazard(raw, fc, polar, true, true) ? 1 : 0) : undefined;

  const dpNext = new Float32Array(cells * DIRS), dpCur = new Float32Array(cells * DIRS), okNext = new Uint8Array(cells);
  const at: Continuation = { cells: new Int32Array(4), weights: new Float64Array(4), endAltM: 0, lastSafeM: 0, reachM: 0, count: 0, origin: -1, originWeight: 0, otherWeight: 0 };
  const ctx: OpenReachFrameContext = {
    lattice, basis, maxLatticeVAir: maxVa, maxWindMps: Math.sqrt(maxWSq), maxCircuitGsMps,
    vAirField, flightSec, dpNext, dayIds, ...(termBlocked ? { termBlocked } : {})
  };

  for (let f = F - 1; f >= 0; f--) {
    opts?.checkpoint?.();
    const curOff = f * cells, nextOff = (f + 1 < F ? f + 1 : f) * cells;
    if (f + 1 < F) {
      for (let cell = 0; cell < cells; cell++) if (dayIds[curOff + cell] !== dayIds[nextOff + cell]) dpNext.fill(0, cell * DIRS, (cell + 1) * DIRS);
    }
    const dtSec = frameDtSec[f]!, subSteps = dtSec >= SPLIT_FRAME_S ? 2 : 1, subDt = dtSec / subSteps;
    for (let sub = subSteps - 1; sub >= 0; sub--) {
      stepSubframe(lattice, basis, polar, vAirField, termBlocked, f, subDt, sub * subDt, flightSec, sub === subSteps - 1 ? nextOff : curOff, dpNext, dpCur, okNext, at, triC, rawTriCr, exitM, opts?.checkpoint);
    }
    for (let cell = 0; cell < cells; cell++) {
      const fc = curOff + cell, nextBaseM = baseM[cell]!;
      baseM[cell] = 0;
      if (!cov[cell] || !land[cell] || haz[fc] || unav[fc] || !day[fc] || termBlocked?.[fc] || (f + 1 < F && termBlocked?.[nextOff + cell])) continue;
      if (!Number.isFinite(ceilM[fc]!) || ceilM[fc]! - crM[cell]! < GLIDE_CLEARANCE_M) continue;
      const base = cell * DIRS;
      let maxD = 0, bestM = -1;
      for (let m = 0; m < DIRS; m++) { const d = dpNext[base + m]!; if (d > maxD) { maxD = d; bestM = m; } }
      baseM[cell] = maxD;
      const openU = launchReachM(f, cell, maxD, nextBaseM), openD = driftReachM(f, cell, base, openU, nextBaseM);
      if (driftBestM >= 0) bestM = driftBestM;
      openM[fc] = openD;
      if (bestM >= 0 && openD >= 1000) bearingDeg[fc] = Math.round((bestM * 360) / DIRS) % 360;
      if (openD > dayPeakOpenM[cell]!) { dayPeakOpenM[cell] = openD; bestStartFrameIdx[cell] = f; bestDayBearingDeg[cell] = bearingDeg[fc]!; }
      if (evalTri) {
        // The triangle keeps today's cap unless the drift shortens Open.
        const triM = evalTri(ctx, f, cell, Math.min(openU, openD), climbSec(fc, cell));
        triangleM[fc] = triM;
        if (triM > dayPeakTriangleM[cell]!) dayPeakTriangleM[cell] = triM;
      }
    }
  }
  return { openM, triangleM, bearingDeg, dayPeakOpenM, dayPeakTriangleM, bestStartFrameIdx, bestDayBearingDeg, allowWindHazard };
}
