/**
 * Closed-triangle grid field evaluator (`solveXcGrid`) layered over `solveXcOpenGrid`.
 * Kept in its own module so `suggestXcRoutes` (and `@av/api`) tree-shakes the 12-ray grid-triangle field pass.
 */
import { KPH_PER_MPS } from '@av/contracts/units';
import { ddaGridSegment } from '@av/contracts/geometry';
import {
  DIRS, SOLVER_DDA_OPTS, solveXcOpenGrid,
  type OpenReachFrameContext, type SolvedXcFields, type SolveXcGridOptions
} from './grid-solver.ts';
import type { GridMetricBasis, XcLattice } from './lattice.ts';
import { SPAN_EPSILON_M, MIN_COURSE_SPEED_MPS } from './flight.ts';
import { courseGroundSpeedMps, wingFromSpeedKmh, type XcWingPolar } from './polar.ts';

const RAD = Math.PI / 180;
const TRI_DIRS = 12;
const TRI12_UX = Float32Array.from({ length: TRI_DIRS }, (_, d) => Math.sin((d * (360 / TRI_DIRS)) * RAD));
const TRI12_UY = Float32Array.from({ length: TRI_DIRS }, (_, d) => Math.cos((d * (360 / TRI_DIRS)) * RAD));
const TRI12_DP_M0 = Uint8Array.from({ length: TRI_DIRS }, (_, d) => Math.floor((d * DIRS) / TRI_DIRS) & (DIRS - 1));
const TRI12_DP_M1 = Uint8Array.from({ length: TRI_DIRS }, (_, d) => (Math.floor((d * DIRS) / TRI_DIRS) + 1) & (DIRS - 1));
const TRI12_DP_FRAC = Float32Array.from({ length: TRI_DIRS }, (_, d) => {
  const pos = (d * DIRS) / TRI_DIRS;
  return pos - Math.floor(pos);
});
const MAX_TRI_WINDOW_FRAMES = 14;
const MIN_SEGMENT_M = 1000, REUSE_SPEED_M = 200, RETRACE_SHORTENING_M = 500;
// Rounded fractions of daylight allocated to each leg, with a half-leg either side of a split start.
const FIRST_TURN = 0.34, SECOND_TURN = 0.67, SPLIT_OUT = 0.17, SPLIT_IN = 0.83;
const MAX_GAP_M = 7500, GAP_MARGIN_M = 250;
const MIN_SIDE_M = 1500, MIN_PERIMETER_M = 3 * MIN_SIDE_M, MIN_OPEN_M = 2 * MIN_SIDE_M;
const MAX_RAY_M = 360_000, PROBE_SHARE = 0.85, MID_RAY_FACTOR = 1.12;
// The alternate start splits one side at its midpoint. Retain the solver's rounded sqrt(3)/2.
const EQUILATERAL_HEIGHT_SHARE = 0.866, MIN_SPLIT_SIDE_M = 3000, MIN_SPLIT_CELLS = 1.5;
const SPLIT_VERTEX_FACTOR = 1.16, SPLIT_BEST_FACTOR = 1.05;
/** Keeps a shortened ray inside its last clear cell. */
const CLEAR_MARGIN = 0.995;
/** A triangle with a blocked leg is tried again at this share of its size, up to `MAX_LEG_TRIES` sizes. */
const LEG_RETRY = 0.9, MAX_LEG_TRIES = 11;

interface SpanEnv {
  readonly gridSpec: { readonly width: number; readonly height: number; readonly wrapLongitude: boolean };
  readonly C: number;
  readonly cells: number;
  readonly minClearM: number;
  readonly trimAirMps: number;
  readonly trimSinkMps: number;
  readonly covered: Uint8Array;
  readonly land: Uint8Array;
  readonly hazard: Uint8Array;
  readonly unavailable: Uint8Array;
  readonly ceilingM: Float32Array;
  readonly crestM: Float32Array;
  readonly vAirField: Float32Array;
  readonly windU: Float32Array;
  readonly windV: Float32Array;
  /** Metres of lift cells clear along the last corridor. */
  clearM: number;
}

interface TriScratch {
  readonly rayCap12: Float32Array;
  readonly probeDist12: Float32Array;
  readonly probeFx12: Float32Array;
  readonly probeFy12: Float32Array;
  readonly gsOut12: Float32Array;
  readonly gsBack12: Float32Array;
  /** Metres probed outward. */
  readonly outM12: Float32Array;
  /** Longest leg each way: the clear distance where a barrier cut the probe, else `rayCap12`. */
  readonly outCap12: Float32Array;
  readonly backCap12: Float32Array;
  env: SpanEnv | null;
}

/** Mean ground speed (m/s) along a corridor, or 0 when a barrier cuts it past `env.clearM`. */
function corridorSpanEffectiveGs(
  env: SpanEnv, fStart: number, fEnd: number, fHazEnd: number,
  fx0: number, fy0: number, fx1: number, fy1: number, distM: number, ux: number, uy: number
): number {
  env.clearM = 0;
  if (distM < MIN_SEGMENT_M) return 0;
  const { gridSpec, C, cells, minClearM, trimAirMps, trimSinkMps, covered, land, hazard, unavailable, ceilingM, crestM, vAirField, windU, windV } = env;
  let totalSec = 0, endCell = -1, lastThermCell = -1, inGap = false, gapCell = -1, gapSegM = 0;
  const nFrames = fEnd - fStart + 1;
  const ok = ddaGridSegment(gridSpec, fx0, fy0, fx1, fy1, 0, distM, (col, row, startM, endM) => {
    if (col < 0 || row < 0) return false;
    const idx = row * C + col;
    if (!covered[idx]) return false;
    const segM = endM - startM;
    if (segM > SPAN_EPSILON_M) endCell = idx;
    if (fHazEnd > fEnd) {
      const hFc = fHazEnd * cells + idx;
      if (hazard[hFc] || unavailable[hFc]) return false;
    }
    let invGsSum = 0, thermOk = true;
    for (let fi = fStart; fi <= fEnd; fi++) {
      const fc = fi * cells + idx, va = vAirField[fc]!;
      if (va <= 0) { thermOk = false; break; }
      if (segM > SPAN_EPSILON_M) {
        const gs = courseGroundSpeedMps(va, windU[fc]!, windV[fc]!, ux, uy);
        if (gs <= 0) return false;
        invGsSum += 1 / gs;
      }
    }
    if (thermOk) {
      if (segM > SPAN_EPSILON_M) {
        if (inGap) {
          const nextReq = crestM[idx]! + minClearM;
          for (let fi = fStart; fi <= fEnd; fi++) {
            const gFc = fi * cells + gapCell;
            const gGs = courseGroundSpeedMps(trimAirMps, windU[gFc]!, windV[gFc]!, ux, uy);
            if (gGs <= 0 || ceilingM[fi * cells + lastThermCell]! - gapSegM * (trimSinkMps / gGs) < nextReq) return false;
          }
          inGap = false;
        }
        lastThermCell = idx;
        env.clearM = endM;
      }
    } else {
      if (!land[idx] || inGap || lastThermCell < 0 || segM > MAX_GAP_M) return false;
      const crest = crestM[idx]!;
      invGsSum = 0;
      for (let fi = fStart; fi <= fEnd; fi++) {
        const fc = fi * cells + idx;
        if (hazard[fc] || unavailable[fc]) return false;
        const entryAlt = ceilingM[fi * cells + lastThermCell]!;
        if (entryAlt - crest < minClearM + GAP_MARGIN_M) return false;
        const gs = courseGroundSpeedMps(trimAirMps, windU[fc]!, windV[fc]!, ux, uy);
        if (gs <= 0 || entryAlt - segM * (trimSinkMps / gs) - crest < minClearM) return false;
        if (segM > SPAN_EPSILON_M) invGsSum += 1 / gs;
      }
      if (segM > SPAN_EPSILON_M) { inGap = true; gapCell = idx; gapSegM = segM; }
    }
    if (segM > SPAN_EPSILON_M) totalSec += segM * (invGsSum / nFrames);
    return true;
  }, SOLVER_DDA_OPTS);
  return ok && !inGap && totalSec > 0 && endCell >= 0 && land[endCell] ? distM / totalSec : 0;
}

const LAND_RAY_CAP_CACHE = new WeakMap<Uint8Array, { readonly tag: number; readonly caps: Float32Array }>();

function precomputeLandRayCaps(lattice: XcLattice, basis: GridMetricBasis, onlyCell?: number): Float32Array {
  const { columns: C, rows: R, covered, land, dxM, dyM, wrapLongitude } = lattice;
  const cells = C * R;
  let tag = (((C * 65537 + R) ^ Math.imul(Math.round(dxM), 257) ^ Math.imul(Math.round(dyM), 131)) << 1) | (wrapLongitude ? 1 : 0);
  if (onlyCell === undefined) {
    for (let i = 0; i < cells; i++) tag = (Math.imul(tag, 31) + (covered[i]! << 1) + land[i]!) | 0;
    const hit = LAND_RAY_CAP_CACHE.get(land);
    if (hit && hit.tag === tag && hit.caps.length === cells * TRI_DIRS) return hit.caps;
  }
  const maxDomainM = Math.min(MAX_RAY_M, Math.hypot(C * dxM, R * dyM));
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
        if (endM - startM > SPAN_EPSILON_M) cap = endM;
        return true;
      }, SOLVER_DDA_OPTS);
      caps[base + d] = cap;
    }
  }
  if (onlyCell === undefined) LAND_RAY_CAP_CACHE.set(land, { tag, caps });
  return caps;
}

function evalCellClosedTriangleAtFrame(
  ctx: OpenReachFrameContext,
  landRayCaps: Float32Array,
  f0: number,
  cell: number,
  openMaxM: number,
  sc: TriScratch
): number {
  if (openMaxM < MIN_OPEN_M) return 0;
  const { lattice, basis, maxLatticeVAir, maxWindMps, maxCircuitGsMps, vAirField, flightSec, dpNext, dayIds, termBlocked } = ctx;
  const { columns: C, windU, windV } = lattice;
  const cells = C * lattice.rows, F = lattice.frames.length;
  const startDay = dayIds[f0 * cells + cell]!;
  const { rayCap12, probeDist12, probeFx12, probeFy12, gsOut12, gsBack12, outM12, outCap12, backCap12 } = sc;
  const env = sc.env!;

  let maxWin = 0, fullWinSec = 0;
  while (maxWin < MAX_TRI_WINDOW_FRAMES && f0 + maxWin < F) {
    const fc = (f0 + maxWin) * cells + cell;
    if (dayIds[fc] !== startDay || vAirField[fc]! <= 0) break;
    fullWinSec += flightSec(f0 + maxWin, cell);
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
    if (maxDistM >= MIN_SIDE_M) {
      const pDist = Math.max(MIN_SIDE_M, Math.min(maxDistM * PROBE_SHARE, maxTimeLegM));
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
  if (maxRayCap < MIN_SIDE_M) return 0;

  let maxVertexCap = 0, maxTCap = 0, bestTD0 = -1, bestTSign = 1, secondTCap = 0, secondTD0 = -1, secondTSign = 1;
  for (let d0 = 0; d0 < TRI_DIRS; d0++) {
    const c0Cap = rayCap12[d0]!;
    if (c0Cap < MIN_SIDE_M) continue;
    for (let signIdx = 0; signIdx < 2; signIdx++) {
      const turnSign = signIdx === 0 ? 1 : -1;
      const dMid = (d0 + turnSign + TRI_DIRS) % TRI_DIRS;
      const d2 = (d0 + 2 * turnSign + TRI_DIRS) % TRI_DIRS;
      const cap3 = 3 * Math.min(c0Cap, rayCap12[d2]!, rayCap12[dMid]! * MID_RAY_FACTOR, openMaxM * 0.5);
      if (cap3 > maxVertexCap) maxVertexCap = cap3;
      const dOpp = (d0 + 6) % TRI_DIRS, dApex = (d0 + 3 * turnSign + TRI_DIRS) % TRI_DIRS;
      const capT = 3 * Math.min(2 * c0Cap, 2 * rayCap12[dOpp]!, rayCap12[dApex]! / EQUILATERAL_HEIGHT_SHARE, openMaxM * 0.5);
      if (capT > maxTCap) {
        secondTCap = maxTCap; secondTD0 = bestTD0; secondTSign = bestTSign;
        maxTCap = capT; bestTD0 = d0; bestTSign = turnSign;
      } else if (capT > secondTCap) {
        secondTCap = capT; secondTD0 = d0; secondTSign = turnSign;
      }
    }
  }
  const allowT = maxTCap > Math.max(MIN_PERIMETER_M, maxVertexCap * SPLIT_VERTEX_FACTOR);
  const tRayMask = allowT
    ? (1 << bestTD0) | (1 << ((bestTD0 + 6) % TRI_DIRS)) | (secondTD0 >= 0 ? (1 << secondTD0) | (1 << ((secondTD0 + 6) % TRI_DIRS)) : 0)
    : 0;
  const max3LegCap = allowT ? Math.max(maxVertexCap, maxTCap) : maxVertexCap;
  if (max3LegCap < MIN_PERIMETER_M) return 0;
  const minTLegM = Math.max(MIN_SPLIT_SIDE_M, MIN_SPLIT_CELLS * Math.max(lattice.dxM, lattice.dyM));

  const returnBlocked = (fA: number, fB: number): boolean => {
    if (!termBlocked) return false;
    for (let fi = fA; fi <= fB; fi++) if (termBlocked[fi * cells + cell]) return true;
    return false;
  };
  /** Probe ray `d` from the launch, out or back, again at the clear distance when a barrier cuts it. */
  const probeRay = (d: number, sign: 1 | -1, fA: number, fB: number, fHaz: number): void => {
    const fx = probeFx12[d]!, fy = probeFy12[d]!, ux = sign * TRI12_UX[d]!, uy = sign * TRI12_UY[d]!;
    let distM = Math.max(MIN_SIDE_M, Math.min(probeDist12[d]!, (totalSec * maxLatticeVAir) / 3)), capM = rayCap12[d]!, gs = 0;
    for (let tries = 0; tries < 2; tries++) {
      const k = distM / probeDist12[d]!;
      gs = corridorSpanEffectiveGs(env, fA, fB, fHaz, c0, r0, c0 + (fx - c0) * k, r0 + (fy - r0) * k, distM, ux, uy);
      const clearM = env.clearM * CLEAR_MARGIN;
      if (gs > 0 || clearM < MIN_SIDE_M) break;
      distM = capM = clearM;
    }
    (sign > 0 ? gsOut12 : gsBack12)[d] = gs;
    (sign > 0 ? outCap12 : backCap12)[d] = capM;
    if (sign > 0) outM12[d] = distM;
  };
  let bestTriM = 0, totalSec = fullWinSec, triedT = false;
  for (let winLen = maxWin; winLen >= 1; winLen--) {
    if (Math.min(max3LegCap, totalSec * maxCircuitGsMps) <= bestTriM + 1) break;
    const s1 = f0, e1 = f0 + ((winLen * FIRST_TURN) | 0), h1 = Math.min(F - 1, e1 + 1);
    const s2 = e1, e2 = f0 + ((winLen * SECOND_TURN) | 0), h2 = Math.min(F - 1, e2 + 1);
    const s3 = e2, e3 = f0 + winLen - 1, h3 = Math.min(F - 1, e3 + 1);
    const vBlocked = returnBlocked(s3, h3);
    const ts4 = f0 + ((winLen * SPLIT_IN) | 0);
    const checkT = allowT && !triedT && !returnBlocked(ts4, h3);
    if (vBlocked && !checkT) {
      totalSec -= flightSec(f0 + winLen - 1, cell);
      continue;
    }

    for (let d = 0; d < TRI_DIRS; d++) {
      const pDist = probeDist12[d]!;
      const probeBound = checkT && (tRayMask & (1 << d)) ? Math.min(2 * rayCap12[d]!, openMaxM * 0.5) : rayCap12[d]!;
      if (pDist < MIN_SIDE_M || 3 * Math.min(probeBound, openMaxM * 0.5) <= bestTriM + 1) {
        gsOut12[d] = 0;
        gsBack12[d] = 0;
        continue;
      }
      probeRay(d, 1, s1, e1, h1);
      probeRay(d, -1, s3, e3, h3);
    }

    const midFc = s2 * cells + cell;
    const midVa = Math.max(0.5, vAirField[midFc]!), midWu = windU[midFc]!, midWv = windV[midFc]!;
    for (let d0 = 0; !vBlocked && d0 < TRI_DIRS; d0++) {
      const gs1 = gsOut12[d0]!, cap0 = gs1 > 0 ? outCap12[d0]! : 0;
      if (cap0 < MIN_SIDE_M) continue;

      for (let signIdx = 0; signIdx < 2; signIdx++) {
        const turnSign = signIdx === 0 ? 1 : -1;
        const dMid = (d0 + turnSign + TRI_DIRS) % TRI_DIRS;
        const d2 = (d0 + 2 * turnSign + TRI_DIRS) % TRI_DIRS;
        const gs3 = gsBack12[d2]!;
        if (gs3 <= 0) continue;
        const maxLegM = Math.min(cap0, backCap12[d2]!, rayCap12[dMid]! * MID_RAY_FACTOR, openMaxM * 0.5);
        if (3 * maxLegM <= bestTriM + 1 || maxLegM < MIN_SIDE_M) continue;
        if (3 * Math.min(maxLegM, totalSec / (1 / gs1 + 1 / maxGs2Bound + 1 / gs3)) <= bestTriM + 1) continue;

        const leg2Dir = (d0 + 4 * turnSign + TRI_DIRS) % TRI_DIRS;
        const estGs2 = Math.max(MIN_COURSE_SPEED_MPS, courseGroundSpeedMps(midVa, midWu, midWv, TRI12_UX[leg2Dir]!, TRI12_UY[leg2Dir]!));
        let candLegM = Math.min(maxLegM, totalSec / (1 / gs1 + 1 / estGs2 + 1 / gs3));
        for (let tries = 0; tries < MAX_LEG_TRIES; tries++, candLegM *= LEG_RETRY) {
          if (candLegM < MIN_SIDE_M || candLegM * 3 <= bestTriM + 1) break;

          const e1M = candLegM * TRI12_UX[d0]!, n1M = candLegM * TRI12_UY[d0]!;
          const fv1x = c0 + e1M * fxE + n1M * fxN, fv1y = r0 + e1M * fyE + n1M * fyN;
          const e2M = candLegM * TRI12_UX[d2]!, n2M = candLegM * TRI12_UY[d2]!;
          const fv2x = c0 + e2M * fxE + n2M * fxN, fv2y = r0 + e2M * fyE + n2M * fyN;

          const rgs2 = corridorSpanEffectiveGs(env, s2, e2, h2, fv1x, fv1y, fv2x, fv2y, candLegM, TRI12_UX[leg2Dir]!, TRI12_UY[leg2Dir]!);
          if (rgs2 <= 0) continue;

          const rgs1 = Math.abs(candLegM - outM12[d0]!) <= REUSE_SPEED_M
            ? gs1
            : corridorSpanEffectiveGs(env, s1, e1, h1, c0, r0, fv1x, fv1y, candLegM, TRI12_UX[d0]!, TRI12_UY[d0]!);
          if (rgs1 <= 0) continue;

          const backDir = (d2 + 6) % TRI_DIRS;
          // The probe ran outward. Gaps between lift differ coming back.
          const rgs3 = corridorSpanEffectiveGs(env, s3, e3, h3, fv2x, fv2y, c0, r0, candLegM, TRI12_UX[backDir]!, TRI12_UY[backDir]!);
          if (rgs3 <= 0) continue;

          const legM = Math.min(candLegM, totalSec / (1 / rgs1 + 1 / rgs2 + 1 / rgs3));
          if (legM < MIN_SIDE_M || 3 * legM <= bestTriM) break;
          // The radial legs shorten in place. The chord moves inward and can cross different cells.
          if (legM < candLegM - RETRACE_SHORTENING_M) {
            const scale = legM / candLegM;
            const gs = corridorSpanEffectiveGs(
              env, s2, e2, h2,
              c0 + (fv1x - c0) * scale, r0 + (fv1y - r0) * scale, c0 + (fv2x - c0) * scale, r0 + (fv2y - r0) * scale, legM,
              TRI12_UX[leg2Dir]!, TRI12_UY[leg2Dir]!
            );
            if (gs <= 0 || legM * (1 / rgs1 + 1 / gs + 1 / rgs3) > totalSec + 1) continue;
          }
          bestTriM = 3 * legM;
          break;
        }
      }
    }

    // Ridge-midpoint equilateral T-triangle when 60° vertex sectors are geometrically pinched (e.g. ridge/valley corridors)
    if (checkT) {
      for (let ti = 0; ti < 2; ti++) {
        const d0 = ti === 0 ? bestTD0 : secondTD0, turnSign = ti === 0 ? bestTSign : secondTSign;
        if (d0 < 0) break;
        const cap0 = rayCap12[d0]!, gs1 = gsOut12[d0]!, dOpp = (d0 + 6) % TRI_DIRS, gs4 = gsBack12[dOpp]!;
        if (cap0 < MIN_SIDE_M || gs1 <= 0 || gs4 <= 0) continue;
        const dApex = (d0 + 3 * turnSign + TRI_DIRS) % TRI_DIRS;
        const maxTLegM = Math.min(2 * cap0, 2 * rayCap12[dOpp]!, rayCap12[dApex]! / EQUILATERAL_HEIGHT_SHARE, openMaxM * 0.5);
        if (3 * maxTLegM <= Math.max(bestTriM * SPLIT_BEST_FACTOR, maxVertexCap * SPLIT_VERTEX_FACTOR) || maxTLegM < minTLegM) continue;
        if (3 * Math.min(maxTLegM, totalSec / (0.5 / gs1 + 2 / maxGs2Bound + 0.5 / gs4)) <= bestTriM + 1) continue;

        const tDir2 = (d0 + 4 * turnSign + TRI_DIRS) % TRI_DIRS;
        const tDir3 = (d0 + 8 * turnSign + TRI_DIRS) % TRI_DIRS;
        const estT2 = Math.max(MIN_COURSE_SPEED_MPS, courseGroundSpeedMps(midVa, midWu, midWv, TRI12_UX[tDir2]!, TRI12_UY[tDir2]!));
        const estT3 = Math.max(MIN_COURSE_SPEED_MPS, courseGroundSpeedMps(midVa, midWu, midWv, TRI12_UX[tDir3]!, TRI12_UY[tDir3]!));
        const tLegM = Math.min(maxTLegM, totalSec / (0.5 / gs1 + 1 / estT2 + 1 / estT3 + 0.5 / gs4));
        if (tLegM < minTLegM || 3 * tLegM <= bestTriM + 1) continue;

        const halfL = 0.5 * tLegM;
        const ea = halfL * TRI12_UX[d0]!, na = halfL * TRI12_UY[d0]!;
        const ax = c0 + ea * fxE + na * fxN, ay = r0 + ea * fyE + na * fyN;
        const cx = c0 - ea * fxE - na * fxN, cy = r0 - ea * fyE - na * fyN;

        const ts1 = f0, te1 = f0 + ((winLen * SPLIT_OUT) | 0), th1 = Math.min(F - 1, te1 + 1);
        const ts2 = te1, te2 = f0 + ((winLen * 0.50) | 0), th2 = Math.min(F - 1, te2 + 1);
        const ts3 = te2, te3 = f0 + ((winLen * SPLIT_IN) | 0), th3 = Math.min(F - 1, te3 + 1);
        const ts4 = te3, te4 = f0 + winLen - 1, th4 = Math.min(F - 1, te4 + 1);

        const tgs1 = corridorSpanEffectiveGs(env, ts1, te1, th1, c0, r0, ax, ay, halfL, TRI12_UX[d0]!, TRI12_UY[d0]!);
        if (tgs1 <= 0) continue;
        const tgs4 = corridorSpanEffectiveGs(env, ts4, te4, th4, cx, cy, c0, r0, halfL, TRI12_UX[d0]!, TRI12_UY[d0]!);
        if (tgs4 <= 0 || 3 * Math.min(tLegM, totalSec / (0.5 / tgs1 + 2 / maxGs2Bound + 0.5 / tgs4)) <= bestTriM + 1) continue;

        const eb = ea + tLegM * TRI12_UX[tDir2]!, nb = na + tLegM * TRI12_UY[tDir2]!;
        const bx = c0 + eb * fxE + nb * fxN, by = r0 + eb * fyE + nb * fyN;
        const tgs2 = corridorSpanEffectiveGs(env, ts2, te2, th2, ax, ay, bx, by, tLegM, TRI12_UX[tDir2]!, TRI12_UY[tDir2]!);
        if (tgs2 <= 0) continue;
        const tgs3 = corridorSpanEffectiveGs(env, ts3, te3, th3, bx, by, cx, cy, tLegM, TRI12_UX[tDir3]!, TRI12_UY[tDir3]!);
        if (tgs3 <= 0) continue;

        const vLegM = Math.min(tLegM, totalSec / (0.5 / tgs1 + 1 / tgs2 + 1 / tgs3 + 0.5 / tgs4));
        if (vLegM < MIN_SIDE_M || 3 * vLegM <= bestTriM) continue;
        if (vLegM < tLegM - RETRACE_SHORTENING_M) {
          const s = vLegM / tLegM;
          const sax = c0 + (ax - c0) * s, say = r0 + (ay - r0) * s;
          const sbx = c0 + (bx - c0) * s, sby = r0 + (by - r0) * s;
          const scx = c0 + (cx - c0) * s, scy = r0 + (cy - r0) * s;
          const rgs2 = corridorSpanEffectiveGs(env, ts2, te2, th2, sax, say, sbx, sby, vLegM, TRI12_UX[tDir2]!, TRI12_UY[tDir2]!);
          if (rgs2 <= 0) continue;
          const rgs3 = corridorSpanEffectiveGs(env, ts3, te3, th3, sbx, sby, scx, scy, vLegM, TRI12_UX[tDir3]!, TRI12_UY[tDir3]!);
          if (rgs3 <= 0 || vLegM * (0.5 / tgs1 + 1 / rgs2 + 1 / rgs3 + 0.5 / tgs4) > totalSec + 1) continue;
        }
        bestTriM = 3 * vLegM;
        triedT = true;
      }
    }
    totalSec -= flightSec(f0 + winLen - 1, cell);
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
    gsBack12: new Float32Array(TRI_DIRS),
    outM12: new Float32Array(TRI_DIRS),
    outCap12: new Float32Array(TRI_DIRS),
    backCap12: new Float32Array(TRI_DIRS),
    env: null
  };
  return solveXcOpenGrid(rawLattice, polar, options, (ctx, f, cell, maxD) => {
    if (maxD < MIN_OPEN_M || (onlyTriCell !== undefined && cell !== onlyTriCell)) return 0;
    const { lattice, vAirField } = ctx;
    sc.env ??= {
      gridSpec: { width: lattice.columns, height: lattice.rows, wrapLongitude: lattice.wrapLongitude },
      C: lattice.columns, cells: lattice.columns * lattice.rows, minClearM: polar.minClearanceM,
      trimAirMps: polar.trimSpeedKmh / KPH_PER_MPS, trimSinkMps: polar.trimSinkMps,
      covered: lattice.covered, land: lattice.land, hazard: lattice.hazard, unavailable: lattice.unavailable,
      ceilingM: lattice.ceilingM, crestM: lattice.crestM, vAirField, windU: lattice.windU, windV: lattice.windV,
      clearM: 0
    };
    landRayCaps ??= precomputeLandRayCaps(lattice, ctx.basis, onlyTriCell);
    return evalCellClosedTriangleAtFrame(ctx, landRayCaps, f, cell, maxD, sc);
  });
}
