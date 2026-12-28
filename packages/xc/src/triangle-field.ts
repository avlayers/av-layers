/**
 * Closed-triangle grid field evaluator (`solveXcGrid`) layered over `solveXcOpenGrid`.
 * Kept in its own module so `suggestXcRoutes` (and `@av/api`) tree-shakes the 12-ray grid-triangle field pass.
 */
import { ddaGridSegment } from '@av/contracts/geometry';
import {
  DIRS, SOLVER_DDA_OPTS, solveXcOpenGrid,
  type SolvedXcFields, type SolveXcGridOptions
} from './grid-solver.ts';
import type { GridMetricBasis, XcLattice } from './lattice.ts';
import { courseGroundSpeedMps, wingFromSpeedKmh, type XcWingPolar } from './polar.ts';

const RAD = Math.PI / 180;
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

interface TriScratch {
  readonly rayCap12: Float32Array;
  readonly probeDist12: Float32Array;
  readonly probeFx12: Float32Array;
  readonly probeFy12: Float32Array;
  readonly gsOut12: Float32Array;
  readonly gsBack12: Float32Array;
}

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
  maxWindMps: number,
  vAirField: Float32Array,
  landRayCaps: Float32Array,
  f0: number,
  cell: number,
  openMaxM: number,
  frameDtSec: Float32Array,
  dpNext: Float32Array,
  dayIds: Int32Array,
  sc: TriScratch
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
  const maxGs2Bound = maxLatticeVAir + maxWindMps;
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
    if (Math.min(max3LegCap, totalSec * maxGs2Bound) <= bestTriM + 1) break;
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

        const legM = Math.min(candLegM, totalSec / (1 / rgs1 + 1 / rgs2 + 1 / rgs3));
        if (legM < 1500 || 3 * legM <= bestTriM) continue;
        // The radial legs shorten in place. The chord moves inward and can cross different cells.
        if (legM < candLegM - 500) {
          const scale = legM / candLegM;
          const gs = corridorSpanEffectiveGs(
            gridSpec, C, cells, s2, e2, h2,
            c0 + (fv1x - c0) * scale, r0 + (fv1y - r0) * scale, c0 + (fv2x - c0) * scale, r0 + (fv2y - r0) * scale, legM,
            TRI12_UX[leg2Dir]!, TRI12_UY[leg2Dir]!, polar.minClearanceM,
            covered, land, hazard, unavailable, ceilingM, crestM, vAirField, windU, windV
          );
          if (gs <= 0 || legM * (1 / rgs1 + 1 / gs + 1 / rgs3) > totalSec + 1) continue;
        }
        bestTriM = 3 * legM;
      }
    }
    totalSec -= frameDtSec[f0 + winLen - 1]!;
  }
  return bestTriM;
}

/** Solve wind-advected, hazard-vetoed, terrain-clearing Open and Closed-Triangle reach across all frames of `rawLattice`. */
export function solveXcGrid(
  rawLattice: XcLattice,
  polar: XcWingPolar = wingFromSpeedKmh(),
  options?: SolveXcGridOptions
): SolvedXcFields {
  const onlyTriCell = options?.triangleCell;
  let landRayCaps: Float32Array | null = null;
  const sc: TriScratch = {
    rayCap12: new Float32Array(TRI_DIRS),
    probeDist12: new Float32Array(TRI_DIRS),
    probeFx12: new Float32Array(TRI_DIRS),
    probeFy12: new Float32Array(TRI_DIRS),
    gsOut12: new Float32Array(TRI_DIRS),
    gsBack12: new Float32Array(TRI_DIRS)
  };
  return solveXcOpenGrid(rawLattice, polar, options, (ctx, f, cell, maxD) => {
    if (maxD < 3000 || (onlyTriCell !== undefined && cell !== onlyTriCell)) return 0;
    const { lattice } = ctx;
    landRayCaps ??= precomputeLandRayCaps(lattice, ctx.basis, onlyTriCell);
    return evalCellClosedTriangleAtFrame(
      lattice, ctx.basis, polar, ctx.maxLatticeVAir, ctx.maxWindMps, ctx.vAirField, landRayCaps,
      f, cell, maxD, ctx.frameDtSec, ctx.dpNext, ctx.dayIds, sc
    );
  });
}
