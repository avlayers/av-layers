/** Barrier-safe Float32 space-time reach solver (`solveXcOpenGrid`) over `ddaGridSegment` and `getLatticeMetricBasis`. */
import { ddaGridSegment, lonNear } from '@av/contracts/geometry';
import {
  getLatticeMetricBasis, XC_HAZ_GUST, XC_HAZ_LOW_CLOUD, XC_HAZ_RAIN, XC_HAZ_STORM, XC_HAZ_WIND_ALOFT, XC_SEVERE_STORM,
  type GridMetricBasis, type XcLattice
} from './lattice.ts';
import { aloftWindCeilingMps, effectiveXcAirspeedMps, maxTerminalGustMps, wingFromSpeedKmh, type XcWingPolar } from './polar.ts';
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
  lastSafeM: number;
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
}

/** Return null on a clear ray, otherwise the distance to the last terminal-safe land beyond the origin. */
function traceAdvectionRay(
  env: RayEnv, orig: number, x0: number, y0: number, fx1: number, fy1: number,
  totM: number, alt0: number, sinkPerM: number, gs: number, minClr: number,
  glideOnly = false, requireLandEnd = false, at?: Continuation
): number | null {
  if (totM <= 1) return null;
  const { grid, C, cov, land, crestM, ceilM, clMps, haz, unav, termBlk, cOff, nOff, airCapM, slopM, gr } = env;
  const hasAir = airCapM !== undefined;
  let lastLandOtherM = 0, endIdx = orig, altM = alt0, rem = totM, waterM = 0;
  const clear = ddaGridSegment(grid, x0, y0, fx1, fy1, 0, totM, (col, row, sM, eM) => {
    if (col < 0 || row < 0) return false;
    const idx = row * C + col, seg = eM - sM, req = crestM[idx]! + minClr;
    if (hasAir && altM > airCapM[idx]!) altM = airCapM[idx]!;
    if (idx !== orig && (!cov[idx] || haz[cOff + idx] || unav[cOff + idx] || haz[nOff + idx] || unav[nOff + idx] || altM < req)) return false;
    endIdx = idx;
    if (seg <= 1e-3) return true;
    const isLand = land[idx] === 1;
    if (isLand) {
      if (waterM > 0) waterM = 0;
    } else if (idx !== orig) {
      waterM += seg;
      if (waterM - slopM > Math.min(15_000, Math.max(0, altM - 150) * gr * 0.7)) return false;
    }
    const fc = cOff + idx, landOk = isLand && !termBlk?.[fc] && !termBlk?.[nOff + idx];
    const cl = glideOnly || !isLand ? 0 : clMps[fc]!, ceil = ceilM[fc]!;
    if (!(cl > 0.15 && Number.isFinite(ceil) && ceil >= req)) {
      if (sinkPerM > 0) {
        const take = Math.min(seg, rem, Math.max(0, (altM - req) / sinkPerM));
        altM -= take * sinkPerM; rem -= take;
        if (idx !== orig && landOk && take > 1) lastLandOtherM = sM + take;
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
      if (idx !== orig && landOk && take > 1) lastLandOtherM = sM + take;
      return !(take + 1e-3 < seg);
    }
    if (idx !== orig && landOk) lastLandOtherM = eM;
    return true;
  }, SOLVER_DDA_OPTS);

  if (at) { at.endAltM = altM; at.lastSafeM = lastLandOtherM; }
  return clear && (!requireLandEnd || (land[endIdx] === 1 && !termBlk?.[cOff + endIdx] && !termBlk?.[nOff + endIdx])) ? null : lastLandOtherM;
}

function stepSubframe(
  lattice: XcLattice, basis: GridMetricBasis, polar: XcWingPolar, vAir: Float32Array, termBlk: Uint8Array | undefined,
  f: number, subDt: number, contFOff: number, dpNext: Float32Array, dpCur: Float32Array, okNext: Uint8Array, at: Continuation, checkpoint?: () => void
): void {
  const {
    columns: C, rows: R, frames, covered, land, hazard, unavailable, daylight,
    ceilingM, climbMps, crestM, groundM, windU, windV, dxM, dyM, wrapLongitude: wrap, airCapM
  } = lattice;
  const cells = C * R, F = frames.length, cOff = f * cells, nOff = (f + 1 < F ? f + 1 : f) * cells;
  const trimAir = polar.trimSpeedKmh / 3.6, trimSink = polar.trimSinkMps, minClr = polar.minClearanceM, gr = polar.glideRatio;
  const minStepM = Math.min(dxM, dyM) * 0.72, slopM = 0.55 * Math.hypot(dxM, dyM);
  const env: RayEnv = {
    grid: { width: C, height: R, wrapLongitude: wrap }, C, cov: covered, land, crestM,
    ceilM: ceilingM, clMps: climbMps, haz: hazard, unav: unavailable, termBlk, cOff, nOff, airCapM, slopM, gr
  };
  const { dFxEast, dFyEast, dFxNorth, dFyNorth } = basis;
  const safeEnd = (idx: number): boolean => land[idx] === 1 && !termBlk?.[cOff + idx] && !termBlk?.[nOff + idx];

  for (let i = 0; i < cells; i++) {
    const fc0 = cOff + i, fc1 = nOff + i;
    okNext[i] = covered[i] && !hazard[fc0] && !unavailable[fc0] && !hazard[fc1] && !unavailable[fc1] ? 1 : 0;
  }

  dpCur.fill(0);
  for (let cell = 0; cell < cells; cell++) {
    if (!(cell & 255)) checkpoint?.();
    const fc = cOff + cell;
    if (!covered[cell] || !land[cell] || hazard[fc] || unavailable[fc] || !daylight[fc]) continue;
    if (f + 1 < F && (hazard[nOff + cell] || unavailable[nOff + cell])) continue;

    const r = (cell / C) | 0, c = cell - r * C, ceil = ceilingM[fc]!, crest = crestM[cell]!;
    if (!Number.isFinite(ceil) || ceil - crest < 150) continue;
    const wu = windU[fc]!, wv = windV[fc]!, workM = Math.max(0, ceil - Math.max(groundM[cell]!, crest) - 150);
    const va = vAir[fc]!, cBase = cell * DIRS;
    const fxE = dFxEast[cell]!, fyE = dFyEast[cell]!, fxN = dFxNorth[cell]!, fyN = dFyNorth[cell]!;

    if (va > 0) {
      const bonusM = land[cell] && workM > 350 ? Math.min(8000, (workM - 350) * gr * 0.45) : 0;
      for (let k = 0; k < HEADINGS; k++) {
        const hx = DIR_UX[k * 2]!, hy = DIR_UY[k * 2]!;
        const rDx = (va * hx + wu) * subDt, rDy = (va * hy + wv) * subDt, totM = Math.hypot(rDx, rDy);
        if (totM < 100) continue;
        const sink = trimSink / Math.max(1.5, Math.hypot(trimAir * hx + wu, trimAir * hy + wv));
        const tFx = c + rDx * fxE + rDy * fxN, tFy = r + rDx * fyE + rDy * fyN;
        const stopM = traceAdvectionRay(env, cell, c, r, tFx, tFy, totM, ceil, sink, totM / subDt, minClr, false, false, at);
        if (stopM !== null && stopM < minStepM) continue;
        const frac = stopM === null ? 1 : stopM / totM;
        const dx = Math.fround(rDx * frac), dy = Math.fround(rDy * frac), eFx = Math.fround(tFx), eFy = Math.fround(tFy);
        const canCont = stopM === null && prepareContinuation(at, okNext, vAir, contFOff, crestM, at.endAltM, minClr, C, R, wrap, cell, eFx, eFy);

        let dest = -1, rawOk = false, stepOk = false, canBonus = false;
        for (let off = -3; off <= 2; off++) {
          const m = (k * 2 + off + DIRS) % DIRS, ux = DIR_UX[m]!, uy = DIR_UY[m]!, gain = dx * ux + dy * uy;
          if (gain <= 0) continue;
          let tot = gain;
          if (stopM === null) {
            const cont = canCont ? continuationM(dpNext, at, m) : 0;
            if (cont > 0) tot += cont;
            else {
              if (dest < 0) {
                stepNeighbors(c, r, eFx, eFy, C, R, wrap);
                dest = STEP_NB[0]!;
                const fwd = STEP_NB[1]!;
                const fwdOk = fwd !== cell && land[fwd] === 1 && okNext[fwd] === 1 && at.endAltM - crestM[fwd]! >= minClr;
                rawOk = (dest !== cell && land[dest] === 1) || fwdOk;
                const endC = dest !== cell && land[dest] === 1 ? dest : fwd;
                stepOk = rawOk && !termBlk?.[cOff + endC] && !termBlk?.[nOff + endC];
                canBonus = stepOk && bonusM > 100 && climbMps[cOff + dest]! > 0.15;
              }
              if (!stepOk) {
                if (!rawOk || at.lastSafeM < minStepM) continue;
                tot = gain * (at.lastSafeM / totM);
              } else if (canBonus) {
                // Even an unobstructed terminal glide adds at most bonusM to this Float32 score.
                if (Math.fround(gain + bonusM) < dpCur[cBase + m]!) continue;
                const bE = bonusM * ux, bN = bonusM * uy, bGs = Math.max(1.5, Math.hypot(trimAir * ux + wu, trimAir * uy + wv));
                tot += traceAdvectionRay(env, dest, eFx, eFy, eFx + bE * fxE + bN * fxN, eFy + bE * fyE + bN * fyN, bonusM, at.endAltM, trimSink / bGs, bGs, 150, true, true) ?? bonusM;
              }
            }
          }
          if (tot > dpCur[cBase + m]!) dpCur[cBase + m] = tot;
        }
      }
      continue;
    }

    if (workM <= 0) continue;
    const gSec = Math.min(subDt, workM / trimSink);
    for (let m = 0; m < DIRS; m++) {
      const ux = DIR_UX[m]!, uy = DIR_UY[m]!;
      const rDx = (trimAir * ux + wu) * gSec, rDy = (trimAir * uy + wv) * gSec, gain = rDx * ux + rDy * uy, totM = Math.hypot(rDx, rDy);
      if (gain <= 0 || totM < minStepM) continue;
      const tFx = c + rDx * fxE + rDy * fxN, tFy = r + rDx * fyE + rDy * fyN;
      if (traceAdvectionRay(env, cell, c, r, tFx, tFy, totM, ceil, (trimSink * gSec) / totM, totM / Math.max(1, gSec), 150, true) !== null) continue;
      stepNeighbors(c, r, tFx, tFy, C, R, wrap);
      const dest = STEP_NB[0]!, fwd = STEP_NB[1]!;
      if (dest === cell && (fwd === cell || !okNext[fwd] || !land[fwd] || ceil - crestM[fwd]! < 150)) continue;
      const lDest = dest === cell ? fwd : dest;
      let best = safeEnd(lDest) ? gain : 0;
      const endAlt = ceil - gSec * trimSink;
      if (workM >= 600 && climbMps[contFOff + lDest]! > 0.25 && endAlt - Math.max(groundM[lDest]!, crestM[lDest]!) >= minClr) {
        if (prepareContinuation(at, okNext, vAir, contFOff, crestM, endAlt, 150, C, R, wrap, cell, tFx, tFy)) {
          const cont = continuationM(dpNext, at, m);
          if (cont > 0) best = gain + cont;
        }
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
  readonly allowWindHazard?: boolean;
}

export interface OpenReachFrameContext {
  readonly lattice: XcLattice;
  readonly basis: GridMetricBasis;
  readonly maxLatticeVAir: number;
  readonly maxWindMps: number;
  readonly maxCircuitGsMps: number;
  readonly vAirField: Float32Array;
  readonly frameDtSec: Float32Array;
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
  if (speedSq > ceil * ceil || (lattice.windLayerQ?.[fc] ?? 0) * 0.25 > ceil) return true;
  if (!lattice.hazard[fc]) return false;
  if (!allowWindHazard || !Number.isFinite(speedSq) || !lattice.windOnlyHazard?.[fc]) return true;
  return terminal && (lattice.windTermQ?.[fc] ?? 0) * 0.25 > maxTerminalGustMps(polar);
}

export type WeatherHazardCause = 'storm' | 'rain' | 'low-cloud' | 'gusts' | 'wind-aloft' | 'hazard';

export interface HardHazardClassification {
  readonly cause: WeatherHazardCause;
  readonly windKmh?: number;
}

const ceilKmh = (mps: number): number | undefined => {
  if (!Number.isFinite(mps) || mps <= 0) return undefined;
  const v = Math.min(500, Math.ceil(mps * 3.6 - 1e-6));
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
  const layerMps = (lattice.windLayerQ?.[fc] ?? 0) * 0.25;
  const aloftExceeded = speedSq > ceil * ceil || layerMps > ceil;
  const hasHazard = Boolean(lattice.hazard[fc]);
  const relaxedWind = allowWindHazard && Number.isFinite(speedSq) && Boolean(lattice.windOnlyHazard?.[fc]);
  const aloftVal = () => ceilKmh(Math.max(Number.isFinite(speedSq) ? Math.sqrt(speedSq) : 0, layerMps));
  const termMps = (lattice.windTermQ?.[fc] ?? 0) * 0.25;
  const gustHard = termMps * 3.6 >= 60 || (terminal && termMps > maxTerminalGustMps(polar));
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
        ? opts.triangleCellAirMaxM : raw.airspace.maxAltitudeM(raw.lats[c]!, raw.lons[c]!, gRef);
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
  rawLattice: XcLattice,
  polar: XcWingPolar = wingFromSpeedKmh(),
  options?: SolveXcGridOptions,
  evalTriangle?: (ctx: OpenReachFrameContext, f: number, cell: number, openMaxM: number) => number
): SolvedXcFields {
  // Two direction buffers, daily fields, longitude and passability, plus the optional launch and airspace copies.
  const staticBytes = 8 * DIRS + 12 + 8 + 1 + 4 + (rawLattice.airspace ? 5 : 0);
  const frameBytes = 10 + 8 + 1 + (options?.allowWindHazard && rawLattice.windTermQ ? 1 : 0) + (rawLattice.airspace ? 4 : 0);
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
  let maxLatticeVAir = 0.1, maxWindSq = 0, hasThermalGap = false;
  let minWu = Infinity, maxWu = -Infinity, minWv = Infinity, maxWv = -Infinity;
  for (let f = 0; f < F; f++) {
    const ms = frames[f]!.validMs, fOff = f * cells;
    for (let cell = 0; cell < cells; cell++) {
      const fc = fOff + cell;
      dayIds[fc] = solarDayIndex(normLons[cell]!, ms);
      if (!covered[cell] || hazard[fc] || unavailable[fc] || !daylight[fc]) continue;
      if (land[cell]) {
        if (evalTriangle) {
          const wu = lattice.windU[fc]!, wv = lattice.windV[fc]!;
          if (wu < minWu) minWu = wu;
          if (wu > maxWu) maxWu = wu;
          if (wv < minWv) minWv = wv;
          if (wv > maxWv) maxWv = wv;
        }
        const cl = climbMps[fc]!;
        if (cl > 0.12 && ceilingM[fc]! - crestM[cell]! >= polar.minClearanceM) {
          const va = effectiveXcAirspeedMps(polar, cl);
          vAirField[fc] = va;
          if (va > maxLatticeVAir) maxLatticeVAir = va;
          if (evalTriangle) maxWindSq = Math.max(maxWindSq, lattice.windU[fc]! ** 2 + lattice.windV[fc]! ** 2);
        } else if (evalTriangle) {
          hasThermalGap = true;
        }
      }
    }
  }
  const windSpreadMps = minWu <= maxWu ? 0.5 * Math.hypot(maxWu - minWu, maxWv - minWv) : 0;
  const maxCircuitGsMps = (hasThermalGap ? Math.max(maxLatticeVAir, polar.trimSpeedKmh / 3.6) : maxLatticeVAir) + windSpreadMps;

  let termBlocked: Uint8Array | undefined;
  if (allowWindHazard && rawLattice.windOnlyHazard && rawLattice.windTermQ) {
    termBlocked = Uint8Array.from({ length: F * cells }, (_, fc) =>
      isHardHazard(rawLattice, fc, polar, true, true) ? 1 : 0
    );
  }

  const dpNext = new Float32Array(cells * DIRS);
  const dpCur = new Float32Array(cells * DIRS);
  const cellPassableNext = new Uint8Array(cells);
  const at: Continuation = {
    cells: new Int32Array(4), weights: new Float64Array(4),
    endAltM: 0, lastSafeM: 0, count: 0, origin: -1, originWeight: 0, otherWeight: 0
  };
  const ctx: OpenReachFrameContext = {
    lattice, basis, maxLatticeVAir, maxWindMps: Math.sqrt(maxWindSq), maxCircuitGsMps,
    vAirField, frameDtSec, dpNext, dayIds, ...(termBlocked ? { termBlocked } : {})
  };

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
      stepSubframe(lattice, basis, polar, vAirField, termBlocked, f, subDt, contFOff, dpNext, dpCur, cellPassableNext, at, options?.checkpoint);
    }

    for (let cell = 0; cell < cells; cell++) {
      const fc = curFOff + cell;
      if (!covered[cell] || !land[cell] || hazard[fc] || unavailable[fc] || !daylight[fc]) continue;
      if (termBlocked?.[fc] || (f + 1 < F && termBlocked?.[nextFOff + cell])) continue;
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
