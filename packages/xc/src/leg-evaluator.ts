/** Authoritative Voronoi-DDA trajectory integrator (`createChainEvaluator`) across all occupied forecast frames. */
import { MINUTE_MS } from '@av/contracts/time';
import { KPH_PER_MPS } from '@av/contracts/units';
import { FLAT_MIN_SHARE, MIN_GEOM_M } from '@av/contracts/fai';
import { SPEED_PRECISION, MIN_LEG_SPEED_KMH, PROJECTED_STEP_M } from '@av/contracts/route-limits';
import { ddaGridSegment, lonNear, METRES_PER_DEGREE } from '@av/contracts/geometry';
import {
  FAI_MIN_LEG_SHARE, FAI_SCORE_MIN_LEG_SHARE, FLAT_MIN_LEG_SHARE,
  MAX_SUGGESTED_ROUTE_M, XC_MULTIPLIERS, type SuggestedXcRoute, type XcRouteMode, type XcTurnpoint
} from '@av/contracts/xc-route';
import type { LegAirspace } from './airspace.ts';
import type { CandidateGraph } from './candidate-graph.ts';
import {
  SPAN_EPSILON_M, SCORE_EPSILON_M, LATE_START_MS, MAX_BASE_DETOUR, MIN_LEG_M, MIN_TASK_M, MIN_THERMAL_MPS, ROUTE_CLEARANCE_M,
  SHORE_DIAGONALS, afterLastFrameMs, cellSunsetMs, waterRangeM
} from './flight.ts';
import { isHardHazard } from './grid-solver.ts';
import { oct8, wrapDx, type XcLattice } from './lattice.ts';
import { courseGroundSpeedMps, effectiveXcAirspeedMps, type XcWingPolar } from './polar.ts';

/** Maximum non-thermal final glide distance (m) into goal. */
const MAX_FINAL_GLIDE_M = 12_000;
const GLIDE_CLEARANCE_M = 250;
const SUBSTEP_MAX_M = 2500, AIRSPACE_SUBSTEP_M = 500, PROJECT_FROM_M = 50_000;
// Steep-flank launch and open neighbour (#1828), ground correction around pooled terrain.
const STEEP_FLANK_M = 300, MAX_EXIT_RISE_M = 150, GROUND_MARGIN_M = 500, FALLBACK_GROUND_M = 500;
const MIN_LAUNCH_CLEARANCE_M = 250, MIN_CLIMB_OUT_M = 200, MAX_CLIMB_OUT_STEPS = 16;
// The shelf glide in #1808 has a stricter floor than thermalling or finishing.
const SHELF_ENTRY_M = 550, THERMAL_ENTRY_M = 200, GOAL_ENTRY_M = 120, GOAL_EXIT_M = 100;
const MIN_DESCENT_MPS = 1.5, MIN_LEG_PROGRESS_MPS = 1.8;
const CLIMB_TIME_S = 90, CLIMB_PACE_FLOOR_MPS = 4, CLIMB_TIME_FACTOR = 1.6;
const UNSET_CLEARANCE_M = 32_000, FALLBACK_CLEARANCE_M = 400;
// Launch and open-goal landing weight (m) for stationary hazard exposure.
const LAUNCH_WEIGHT_M = 4000;
const round1 = (v: number) => Math.round(v * 10) / 10;
/**
 * Most drift credited for climbs timed as standing still (launch climb-out, climb time past the cruise average), m.
 * Lift, hazards and airspace are read on the turnpoint line, so a pilot is never credited far from it.
 */
const DRIFT_CAP_M = 3000;
/** `[e, n]` scaled down to at most `limitM` long. */
function capDrift(e: number, n: number, limitM: number): [number, number] {
  const m = Math.hypot(e, n);
  return m > limitM ? [(e * limitM) / m, (n * limitM) / m] : [e, n];
}

/** World XContest closed-triangle meter-points (`perimeter * multiplier`) for a 2-turnpoint sub-triangle. */
export function closedSubTriPts(x: number, y: number, z: number): number {
  const p = x + y + z, ml = Math.min(x, y, z);
  return ml < MIN_GEOM_M || ml < p * FLAT_MIN_SHARE ? 0 : p * (ml >= p * FAI_SCORE_MIN_LEG_SHARE ? XC_MULTIPLIERS.fai : XC_MULTIPLIERS.flat);
}

interface ChainEvaluator {
  readonly maxRouteM: number;
  isLeg1Blocked(startFrameIdx: number, vertexIdx: number): boolean;
  evalChain(chain: readonly number[], startFrameIdx: number, mode: XcRouteMode, departOffsetMs?: number): SuggestedXcRoute | null;
  simpleQuad(a: number, b: number, c: number): boolean;
  windHazardShare(route: SuggestedXcRoute): number;
  dangerShare(route: SuggestedXcRoute): number;
}

interface LegOutcome {
  readonly arr: number;
  readonly alt: number;
  readonly clr: number;
  readonly clW: number;
  readonly whM: number;
  readonly dangerM: number;
  readonly dist: number;
  readonly clip: boolean;
}

const DC8 = [1, 1, 0, -1, -1, -1, 0, 1] as const;
const nbCr = new Float64Array(8);

export function resolveOriginAir(
  lattice: XcLattice, polar: XcWingPolar, cell: number, lat: number, lon: number,
  rawGnd: number | null | undefined, origLoc?: { readonly fx: number; readonly fy: number }
) {
  const C = lattice.columns, R = lattice.rows, wrap = lattice.wrapLongitude;
  const { covered: cov, groundM: gM, crestM: crM, airspace: air } = lattice, gC = gM[cell]!, cC = crM[cell]!;
  let gnd: number | null;
  if (rawGnd != null && Number.isFinite(rawGnd)) {
    gnd = cov[cell]
      ? Math.min(Number.isFinite(cC) ? cC + GROUND_MARGIN_M : Infinity, Math.max(Number.isFinite(gC) ? gC - GROUND_MARGIN_M : -Infinity, rawGnd))
      : rawGnd;
  } else gnd = Number.isFinite(gC) ? Math.round(gC) : null;
  const lGnd = gnd ?? FALLBACK_GROUND_M, minClr = Math.max(MIN_LAUNCH_CLEARANCE_M, polar.minClearanceM);
  // A launch of known height keeps its own ground for AGL floors; otherwise the cell's lowest ground counts (#1987).
  const low = lattice.lowGroundM?.[cell], airLow = (rawGnd != null && Number.isFinite(rawGnd)) || !(low! < gC) ? lGnd : low!;
  const airMax = air ? air.maxAltitudeM(lat, lon, lGnd, airLow) : Infinity;
  const carveoutFlank = Number.isFinite(airMax) && airMax >= lGnd + minClr && airMax < cC + minClr && Boolean(air?.hasFreeCarveout(lat, lon, lGnd, airLow));
  let flank = carveoutFlank, safeExitMask = carveoutFlank ? 0xff : 0;
  let effCrest = carveoutFlank ? Math.min(cC, Math.max(lGnd, Number.isFinite(gC) ? gC : lGnd)) : cC;
  if (!carveoutFlank && cov[cell] === 1 && airMax >= lGnd + minClr && cC - lGnd >= STEEP_FLANK_M) {
    const oR = (cell / C) | 0, oC = cell - oR * C;
    let lo = 0, rx = 0, ry = 0, bCr = Infinity, bK = -1;
    for (let k = 0; k < 8; k++) {
      const dc = DC8[k]!, dr = DC8[(k + 6) & 7]!, nr = oR + dr, nc = wrap ? (((oC + dc) % C) + C) % C : oC + dc;
      if (nr < 0 || nr >= R || nc < 0 || nc >= C) continue;
      const nb = nr * C + nc, cr = crM[nb]!;
      if (cov[nb] !== 1 || !Number.isFinite(cr)) continue;
      const s = (k & 1 ? Math.SQRT1_2 : 1) * (cC - Math.min(cC, cr));
      nbCr[k] = cr; rx += dc * s; ry += dr * s;
      if (cr <= lGnd + MAX_EXIT_RISE_M) { lo |= 1 << k; if (cr < bCr) { bCr = cr; bK = k; } }
    }
    if (lo) {
      const sc = 2 * (cC - lGnd), dx = origLoc ? wrapDx(origLoc.fx - oC, C, wrap) : 0, dy = origLoc ? origLoc.fy - oR : 0;
      let vx = rx, vy = ry;
      for (let p = 0; p < 4; p++) {
        if ((lo & (1 << p)) && (lo & (1 << (p + 4)))) {
          const s = p & 1 ? Math.SQRT1_2 : 1, ux = DC8[p]! * s, uy = DC8[(p + 6) & 7]! * s, d = (dx * ux + dy * uy) * sc;
          vx += d * ux; vy += d * uy;
        }
      }
      const pick = (x: number, y: number): [number, number] => {
        let m = 0, ex = Infinity;
        for (let k = 0; k < 8; k++) {
          const s = k & 1 ? Math.SQRT1_2 : 1;
          if ((lo & (1 << k)) && (DC8[k]! * x + DC8[(k + 6) & 7]! * y) * s > 1e-6) { m |= 1 << k; ex = Math.min(ex, nbCr[k]!); }
        }
        return [m, ex];
      };
      let [m, minEx] = Math.hypot(vx, vy) >= 1e-3 ? pick(vx, vy) : [0, Infinity];
      if (!m && bK >= 0) { const s = bK & 1 ? Math.SQRT1_2 : 1; [m, minEx] = pick(DC8[bK]! * s, DC8[(bK + 6) & 7]! * s); }
      if (m) { flank = true; safeExitMask = m; effCrest = Math.min(cC, Math.max(lGnd, minEx)); }
    }
  }
  const reqAlt = Math.max(lGnd, effCrest) + minClr;
  return { gnd, lGnd, airLow, airMax, reqAlt, minClr, flank, carveoutFlank, safeExitMask, effCrest };
}

/** Resolve launch once per departure, before allocating reach fields or turnpoint pairs. */
export function prepareLaunch(
  lattice: XcLattice, polar: XcWingPolar, originCell: number, oTp: XcTurnpoint, daylightFrames: readonly number[],
  originAir: ReturnType<typeof resolveOriginAir>
) {
  const { columns, rows, frames, covered: cov, land, windOnlyHazard: wh, unavailable: unav, daylight: day, ceilingM: ceilM, climbMps: clM, windU: wU, windV: wV, airspace: air } = lattice;
  const cells = columns * rows, F = frames.length, frameMs = Float64Array.from(frames, f => f.validMs);
  const { lGnd, airMax: oAir, reqAlt, flank, carveoutFlank, safeExitMask, effCrest: oCrest } = originAir;
  const lastDayF = daylightFrames.at(-1)!;
  // Every step ends by sunset at its cell, as on the map (#2075), found on first use. `sunsetMs` is sunset at launch.
  const sunsetMemo = new Float64Array(cells).fill(NaN);
  const sunsetAt = (cell: number): number => {
    let ms = sunsetMemo[cell]!;
    if (Number.isNaN(ms)) {
      let f = F - 1;
      while (f >= 0 && !day[f * cells + cell]) f--;
      sunsetMemo[cell] = ms = f >= 0 ? cellSunsetMs(lattice, f, cell) : -Infinity;
    }
    return ms;
  };
  // No cell's sunset is past the frame after the last frame with daylight anywhere, or `afterLastFrameMs`.
  let lastLitF = F - 1;
  while (lastLitF > 0 && !day.subarray(lastLitF * cells, (lastLitF + 1) * cells).includes(1)) lastLitF--;
  const dayEndMs = lastLitF + 1 < F ? frameMs[lastLitF + 1]! : afterLastFrameMs(lattice),
    sunsetMs = sunsetAt(originCell);
  /** Daylight at frame `fi`, or the hour after the last daylight frame, which callers end at sunset. */
  const lit = (fi: number, cell: number): boolean => day[fi * cells + cell] === 1 || (fi > 0 && day[(fi - 1) * cells + cell] === 1);
  // Read on every step of every leg. 1 stops only a launch or a landing, 2 everything.
  const shut = new Uint8Array(F * cells);
  for (let fc = 0; fc < shut.length; fc++) {
    shut[fc] = unav[fc] || isHardHazard(lattice, fc, polar, true) ? 2 : isHardHazard(lattice, fc, polar, true, true) ? 1 : 0;
  }
  const blocked = (fc: number, term: boolean): boolean => shut[fc]! > (term ? 0 : 1);

  const frameAtMs = (ms: number): number => {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < F; i++) {
      const d = Math.abs(frames[i]!.validMs - ms);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  };

  const spanSafe = (cell: number, t0Ms: number, t1Ms: number, term = false, fLo = 0): boolean => {
    if (t1Ms > sunsetAt(cell)) return false;
    while (fLo + 1 < F && frameMs[fLo + 1]! <= t0Ms + 1) fLo++;
    let fHi = fLo;
    while (fHi + 1 < F && frameMs[fHi]! < t1Ms - 1) fHi++;
    for (let fi = fLo; fi <= fHi; fi++) {
      const fc = fi * cells + cell;
      if (blocked(fc, term) || !lit(fi, cell)) return false;
    }
    return true;
  };

  /** The climb from launch: when it tops out, how high, and how far the wind drifts it meanwhile (`driftE`/`driftN`, m, uncapped). */
  const climbOutAt = (depMs: number): { readyMs: number; topAltM: number; minClearM: number; windHaz: boolean; danger: boolean; driftE: number; driftN: number } | null => {
    if (!cov[originCell] || !land[originCell] || depMs > sunsetMs || oAir < lGnd + MIN_CLIMB_OUT_M) return null;
    let windHaz = false, tMs = depMs, altM = lGnd, driftE = 0, driftN = 0;
    const done = (readyMs: number, topAltM: number) => ({
      readyMs, topAltM, minClearM: topAltM - oCrest, windHaz, driftE, driftN,
      danger: Boolean(air && !air.empty && air.touchesDanger(oTp.lat, oTp.lon, lGnd, lGnd, topAltM))
    });
    for (let g = 0; g < MAX_CLIMB_OUT_STEPS; g++) {
      if (tMs > sunsetMs) return null;
      const fi = frameAtMs(tMs), fc = fi * cells + originCell;
      if (!lit(fi, originCell) || blocked(fc, true)) return null;
      if (wh?.[fc]) windHaz = true;
      const cl = clM[fc]!, ceil = Math.min(ceilM[fc]!, oAir);
      if (!(cl > MIN_THERMAL_MPS) || !Number.isFinite(ceil) || ceil < reqAlt) return altM >= reqAlt ? done(tMs, altM) : null;
      if (altM >= ceil - 1) return done(tMs, altM);
      const nextMs = fi + 1 < F ? 0.5 * (frames[fi]!.validMs + frames[fi + 1]!.validMs) : sunsetMs;
      const availS = Math.max(60, (Math.min(sunsetMs, Math.max(tMs + MINUTE_MS, nextMs)) - tMs) / 1000), needS = (ceil - altM) / cl;
      if (needS <= availS) {
        const endMs = tMs + needS * 1000;
        driftE += wU[fc]! * needS; driftN += wV[fc]! * needS;
        return endMs <= sunsetMs && spanSafe(originCell, tMs, Math.max(endMs, tMs + 2), true) ? done(endMs, ceil) : null;
      }
      const stepEnd = tMs + availS * 1000;
      if (!spanSafe(originCell, tMs, stepEnd, true)) return null;
      altM += cl * availS; tMs = stepEnd;
      driftE += wU[fc]! * availS; driftN += wV[fc]! * availS;
    }
    return altM >= reqAlt && spanSafe(originCell, depMs, Math.max(tMs, depMs + 2), true) ? done(tMs, altM) : null;
  };

  const launchCache = new Map<number, ReturnType<typeof climbOutAt>>();

  const climbOutFor = (f0: number, departOffsetMs = 0) => {
    const slot = departOffsetMs === 0 ? 0 : departOffsetMs === LATE_START_MS ? 1 : -1, lKey = slot >= 0 ? f0 * 2 + slot : -1;
    let co = lKey >= 0 ? launchCache.get(lKey) : undefined;
    if (co === undefined) { co = climbOutAt(frames[f0]!.validMs + departOffsetMs); if (lKey >= 0) launchCache.set(lKey, co); }
    return { co, lKey };
  };
  const canClimbOut = (f0: number): boolean => climbOutFor(f0, 0).co !== null;
  let maxW = 0, maxCl = 0;
  for (let f = 0; f < F; f++) {
    const fOff = f * cells;
    for (let c = 0; c < cells; c++) {
      const fc = fOff + c;
      if (!day[fc]) continue;
      const w = Math.hypot(wU[fc]!, wV[fc]!), cl = clM[fc]!;
      if (w > maxW) maxW = w;
      if (cl > maxCl) maxCl = cl;
    }
  }
  const maxGs = Math.max(effectiveXcAirspeedMps(polar, maxCl), polar.trimSpeedKmh / KPH_PER_MPS) + maxW + 0.05;
  return { canClimbOut, maxGs, flank, carveoutFlank, safeExitMask, oCrest, frameMs, blocked, frameAtMs, spanSafe, climbOutFor, lastDayF, sunsetMs, sunsetAt, dayEndMs, lit };
}

export function createChainEvaluator(
  lattice: XcLattice, polar: XcWingPolar, graph: Pick<CandidateGraph, 'vertices' | 'pairDistM' | 'pairUx' | 'pairUy'>, originCell: number, originGroundM: number | null,
  daylightFrames: readonly number[], launch?: ReturnType<typeof prepareLaunch>
): ChainEvaluator {
  const {
    columns: C, rows: R, frames, covered: cov, land, windOnlyHazard: wh,
    ceilingM: ceilM, climbMps: clM, crestM: crM, groundM: gM, lowGroundM: lowGM, windU: wU, windV: wV, dxM, dyM, wrapLongitude: wrap, airspace: air
  } = lattice;
  const cells = C * R, F = frames.length, { vertices, pairDistM, pairUx, pairUy } = graph, V = vertices.length;
  const gridSpec = { width: C, height: R, wrapLongitude: wrap }, shoreSlopM = SHORE_DIAGONALS * Math.hypot(dxM, dyM);
  const oTp = vertices[0]!.tp, cosO = Math.max(0.05, Math.cos((oTp.lat * Math.PI) / 180));
  const vEast = Float64Array.from(vertices, v => (lonNear(v.tp.lon, oTp.lon) - oTp.lon) * METRES_PER_DEGREE * cosO);
  const vNorth = Float64Array.from(vertices, v => (v.tp.lat - oTp.lat) * METRES_PER_DEGREE);
  const simpleQuad = (a: number, b: number, c: number): boolean => {
    const ax = vEast[a]!, ay = vNorth[a]!, bx = vEast[b]!, by = vNorth[b]!, cx = vEast[c]!, cy = vNorth[c]!;
    const s1 = ax * by - ay * bx, s2 = bx * cy - by * cx, s3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    return s1 * s2 > 0 && s1 * s3 > 0;
  };
  const { maxGs, flank, carveoutFlank, safeExitMask, oCrest, frameMs, blocked, frameAtMs, spanSafe, climbOutFor, sunsetAt, dayEndMs, lit } = launch ?? prepareLaunch(
    lattice, polar, originCell, oTp, daylightFrames, resolveOriginAir(lattice, polar, originCell, oTp.lat, oTp.lon, originGroundM, vertices[0])
  );
  const rWh = new WeakMap<SuggestedXcRoute, number>(), rDn = new WeakMap<SuggestedXcRoute, number>();

  const trimAir = polar.trimSpeedKmh / KPH_PER_MPS, trimSink = polar.trimSinkMps, minGs = MIN_LEG_PROGRESS_MPS;

  /** Legs that airspace shuts at any hour. The last step is left out: a goal needs less height there than a turn. */
  const shutLegs = new Set<number>();
  const legAirs = new Map<number, LegAirspace>();

  /**
   * One leg from turnpoint `u` to `v`. A climb timed as standing still (the launch climb-out's `driftE`/`driftN`, m, and
   * climb time past the cruise average) leaves the pilot downwind of the line. That drift, capped, is ground the rest of
   * the leg no longer flies: each step flies `ds * (u - k)`, k being the drift still credited per metre to go, so the leg
   * ends on the turnpoint. In uniform wind below the caps this is exact: |D - W t| = S (t - T).
   */
  const flyLeg = (u: number, v: number, depMs: number, alt0: number, isGoal: boolean, maxArrMs: number, driftE = 0, driftN = 0): LegOutcome | null => {
    const uv = u * V + v, distM = pairDistM[uv]!;
    if (distM < MIN_LEG_M || distM > MAX_SUGGESTED_ROUTE_M || shutLegs.has(uv)) return null;
    const ux = pairUx[uv]!, uy = pairUy[uv]!, vu = vertices[u]!, vv = vertices[v]!;
    const endCol = wrap ? (((Math.round(vv.fx) % C) + C) % C) : Math.max(0, Math.min(C - 1, Math.round(vv.fx)));
    const endCell = Math.max(0, Math.min(R - 1, Math.round(vv.fy))) * C + endCol;
    if (!cov[endCell] || !land[endCell]) return null;

    let tMs = depMs, altM = alt0, minClear = UNSET_CLEARANCE_M, clSum = 0, whDist = 0, dngM = 0, waterM = 0, aborted = false;
    let fLo = 0, fNear = frameAtMs(depMs), shelfGlide = false;
    // Drift per metre to go. It stays constant between climbs, so identical steps stay identical.
    let kE = 0, kN = 0;
    const credit = (e: number, n: number, toGoM: number) => {
      [e, n] = capDrift(e, n, Math.min(DRIFT_CAP_M, 0.5 * toGoM));
      kE = e / toGoM; kN = n / toGoM;
    };
    if (driftE || driftN) credit(driftE, driftN, distM);
    const stepF = () => {
      while (fLo + 1 < F && frameMs[fLo + 1]! <= tMs + 1) fLo++;
      while (fNear + 1 < F && Math.abs(frameMs[fNear + 1]! - tMs) < Math.abs(frameMs[fNear]! - tMs)) fNear++;
    };
    stepF();
    const dfx = wrapDx(vv.fx - vu.fx, C, wrap), dfy = vv.fy - vu.fy;
    const ox = u === 0 ? dfx : isGoal && v === 0 ? -dfx : 0, oy = u === 0 ? dfy : isGoal && v === 0 ? -dfy : 0;
    const useOCrest = (u === 0 || (isGoal && v === 0)) && (carveoutFlank || (flank && (safeExitMask & (1 << oct8(ox, oy))) !== 0));
    const clipped = vu.clipped || vv.clipped;
    const latA = vu.tp.lat, lonA = vu.tp.lon, dLat = vv.tp.lat - latA, dLon = lonNear(vv.tp.lon, lonA) - lonA;
    let legAir = air && !air.empty ? legAirs.get(uv) : undefined;
    if (air && !air.empty && !legAir) legAirs.set(uv, legAir = air.traceLeg(latA, lonA, vv.tp.lat, lonA + dLon));
    const stepCapM = legAir ? AIRSPACE_SUBSTEP_M : SUBSTEP_MAX_M;
    const stop = () => { aborted = true; return false; };

    const visit = (col: number, row: number, startM: number, endM: number) => {
      if (col < 0 || row < 0) return stop();
      const cell = row * C + col;
      if (!cov[cell]) return stop();
      const cornerGoal = isGoal && distM - startM <= 1;
      if (!spanSafe(cell, tMs, tMs, cornerGoal, fLo)) return stop();
      const crest = cell === originCell && useOCrest ? oCrest : crM[cell]!, airGnd = Number.isFinite(gM[cell]!) ? gM[cell]! : crest;
      const spanM = endM - startM;
      if (spanM <= SPAN_EPSILON_M) return altM - crest < (shelfGlide ? GLIDE_CLEARANCE_M : cornerGoal ? GOAL_ENTRY_M : ROUTE_CLEARANCE_M) ? stop() : true;

      const subN = Math.max(1, Math.ceil(spanM / stepCapM)), ds = spanM / subN, isLand = land[cell] === 1;
      if (isLand) waterM = 0;
      let edge = legAir ? -Infinity : Infinity;

      for (let s = 0; s < subN; s++) {
        if (tMs > maxArrMs) return stop();
        const segEnd = startM + ds * (s + 1), atGoal = isGoal && distM - segEnd <= 1;
        let fc = fNear * cells + cell;
        if (tMs > sunsetAt(cell) || !lit(fNear, cell) || blocked(fc, atGoal)) return stop();
        if (!isLand) {
          waterM += ds;
          if (waterM - shoreSlopM > waterRangeM(altM, polar.glideRatio)) return stop();
        }

        let airMax = Infinity;
        const altPre = altM, t0 = (segEnd - ds) / distM, t1 = segEnd / distM;
        if (legAir) {
          airMax = legAir.maxAltitudeM(t0, t1, airGnd, lowGM?.[cell]);
          if (airMax < crest + (atGoal ? GOAL_ENTRY_M : ROUTE_CLEARANCE_M)) { if (distM - segEnd > 1) shutLegs.add(uv); return stop(); }
          if (altM > airMax) {
            const tDescMs = tMs + ((altM - airMax) / Math.max(MIN_DESCENT_MPS, polar.maxSpeedSinkMps)) * 1000;
            if (tDescMs > maxArrMs || !spanSafe(cell, tMs, tDescMs, atGoal, fLo)) return stop();
            tMs = tDescMs; altM = airMax; stepF(); fc = fNear * cells + cell;
            if (!lit(fNear, cell) || blocked(fc, atGoal)) return stop();
          }
        }
        const altEnt = altM, lo = fLo, near = fNear;
        if (wh?.[fc]) whDist += ds;

        const cl = clM[fc]!, top = ceilM[fc]!, ceil = Math.min(top, airMax);
        const lift = isLand && cl > MIN_THERMAL_MPS && Number.isFinite(ceil);
        const canTherm = lift && ceil - crest >= polar.minClearanceM;
        const entClr = altM - crest;
        // Only a shelf over usable lift permits a low glide en route. Recover before the next turn.
        if (shelfGlide || (!canTherm && entClr < SHELF_ENTRY_M)) {
          shelfGlide = !(isGoal && distM - (segEnd - ds) <= MAX_FINAL_GLIDE_M);
          if (shelfGlide && !(lift && Number.isFinite(top) && top - crest >= polar.minClearanceM)) return stop();
        }
        if (entClr < (atGoal ? GOAL_ENTRY_M : canTherm && !shelfGlide ? THERMAL_ENTRY_M : GLIDE_CLEARANCE_M)) return stop();
        if (entClr < minClear) minClear = entClr;

        // The ground this step flies: `ds` along the line less the drift it is credited, `gd` long along (cx, cy).
        let cx = ux, cy = uy, gd = ds;
        if (kE !== 0 || kN !== 0) {
          const gx = ux - kE, gy = uy - kN, r = Math.hypot(gx, gy);
          cx = gx / r; cy = gy / r; gd = r * ds;
        }
        let dtSec: number;
        if (canTherm && altM <= ceil) {
          const vEff = effectiveXcAirspeedMps(polar, cl), gs = courseGroundSpeedMps(vEff, wU[fc]!, wV[fc]!, cx, cy, minGs);
          if (gs <= 0) return stop();
          dtSec = gd / gs;
          if (ceil > altM + 1) {
            // A climb stops at sunset.
            const climbSec = Math.min(Math.max(CLIMB_TIME_S * (ds / spanM), (ds / Math.max(CLIMB_PACE_FLOOR_MPS, vEff)) * CLIMB_TIME_FACTOR), (sunsetAt(cell) - tMs) / 1000 - dtSec);
            const gain = Math.min(ceil - altM, cl * climbSec);
            if (gain > 0) {
              const upS = gain / cl, toGoM = distM - segEnd;
              dtSec += upS; altM += gain;
              // The pilot drifts while climbing; the steps left make it good. None is credited at the turnpoint.
              if (toGoM > 1) credit(kE * toGoM + wU[fc]! * upS, kN * toGoM + wV[fc]! * upS, toGoM);
              else kE = kN = 0;
            }
          }
          clSum += cl * ds;
        } else if (canTherm && altM > ceil) {
          const gsG = courseGroundSpeedMps(trimAir, wU[fc]!, wV[fc]!, cx, cy, minGs);
          if (gsG <= 0) return stop();
          const dG = Math.max(0, ((altM - ceil) / trimSink) * gsG);
          if (dG >= gd) { dtSec = gd / gsG; altM -= trimSink * dtSec; }
          else {
            const dT = gd - dG, gsT = courseGroundSpeedMps(effectiveXcAirspeedMps(polar, cl), wU[fc]!, wV[fc]!, cx, cy, minGs);
            if (gsT <= 0) return stop();
            dtSec = dG / gsG + dT / gsT;
            altM = ceil;
            clSum += cl * (gd === ds ? dT : (dT / gd) * ds);
          }
        } else {
          const gs = courseGroundSpeedMps(trimAir, wU[fc]!, wV[fc]!, cx, cy, minGs);
          if (gs <= 0) return stop();
          dtSec = gd / gs; altM -= trimSink * dtSec;
        }

        const tNext = tMs + dtSec * 1000;
        if (tNext > maxArrMs || !spanSafe(cell, tMs, tNext, atGoal, fLo)) return stop();
        const exClr = altM - crest;
        if (exClr < (shelfGlide ? GLIDE_CLEARANCE_M : atGoal ? GOAL_EXIT_M : ROUTE_CLEARANCE_M)) return stop();
        if (shelfGlide && canTherm && exClr >= polar.minClearanceM) shelfGlide = false;
        if (exClr < minClear) minClear = exClr;
        const danger = legAir?.touchesDanger(t0, t1, airGnd, Math.min(altPre, altEnt, altM), Math.max(altPre, altEnt, altM)) === true;
        if (danger) dngM += ds;
        tMs = tNext; stepF();

        // At the top of the lift a step changes nothing but the time. The next ones repeat it up to an edge of airspace, the next hour, the end of the day or the goal.
        if (!canTherm || altM !== altPre || shelfGlide) continue;
        if (legAir && edge < t0) edge = legAir.edgeIn(t0, endM / distM);
        const until = Math.min(sunsetAt(cell), lo + 1 < F ? frameMs[lo + 1]! - 1 : Infinity, near + 1 < F ? 0.5 * (frameMs[near]! + frameMs[near + 1]!) : Infinity);
        for (; s + 1 < subN && tMs + dtSec * 1000 < until; s++) {
          const next = startM + ds * (s + 2);
          if (next / distM >= edge || (isGoal && distM - next <= 1)) break;
          tMs += dtSec * 1000; clSum += cl * ds;
          if (wh?.[fc]) whDist += ds;
          if (danger) dngM += ds;
        }
      }
      return true;
    };

    const proj = lattice.projectToLattice, steps = proj && distM > PROJECT_FROM_M ? Math.ceil(distM / PROJECTED_STEP_M) : 1;
    let x = vu.fx, y = vu.fy, from = 0;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, to = distM * t, end = i === steps ? vv : proj!(latA + dLat * t, lonNear(lonA + dLon * t, 0));
      if (!end || !ddaGridSegment(gridSpec, x, y, end.fx, end.fy, from, to, visit, { pinchCorners: true }) || aborted) return null;
      x = end.fx; y = end.fy; from = to;
    }
    if (shelfGlide) return null;
    if (isGoal && v && legAir) {
      const g = Number.isFinite(gM[endCell]!) ? gM[endCell]! : crM[endCell]!;
      if (air!.touchesDanger(vv.tp.lat, vv.tp.lon, g, g, altM)) dngM += LAUNCH_WEIGHT_M;
    }
    return { arr: tMs, alt: altM, clr: minClear < UNSET_CLEARANCE_M ? Math.round(minClear) : FALLBACK_CLEARANCE_M, clW: clSum, whM: whDist, dangerM: dngM, dist: distM, clip: clipped };
  };

  const leg1Cache = new Map<number, LegOutcome | null>();
  const isLeg1Blocked = (f0: number, v: number): boolean => leg1Cache.get((f0 * 2 * V + v) * 2) === null;

  const evalChain = (chain: readonly number[], f0: number, mode: XcRouteMode, departOffsetMs = 0): SuggestedXcRoute | null => {
    if (chain.length < 2) return null;
    const depMs = frames[f0]!.validMs + departOffsetMs, depFi = departOffsetMs ? frameAtMs(depMs) : f0;
    const { co, lKey } = climbOutFor(f0, departOffsetMs);
    if (!co) return null;

    const launchDwellSeconds = Math.max(0, Math.round((co.readyMs - depMs) / 1000));
    let tMs = depMs + launchDwellSeconds * 1000, remM = 0;
    const nLegs = chain.length - 1;
    for (let i = 0; i < nLegs; i++) remM += pairDistM[chain[i]! * V + chain[i + 1]!]!;
    // Up to the cap of the route is flown by the climb-out's drift.
    const driftM = Math.min(DRIFT_CAP_M, Math.hypot(co.driftE, co.driftN));
    if (remM < MIN_TASK_M || remM > MAX_SUGGESTED_ROUTE_M || remM - driftM > Math.max(0, (dayEndMs - tMs) / 1000) * maxGs) return null;

    let altM = co.topAltM, minClear = Math.round(co.minClearM), clW = 0, whM = co.windHaz ? LAUNCH_WEIGHT_M : 0, dngM = 0, clipped = false, totM = 0;
    const legDists = new Array<number>(nLegs), legSpeedsKmh = new Array<number>(nLegs);

    for (let i = 0; i < nLegs; i++) {
      const u = chain[i]!, v = chain[i + 1]!, isGoal = i === nLegs - 1;
      let out: LegOutcome | null | undefined;
      if (i === 0 && u === 0 && lKey >= 0) {
        const k1 = (lKey * V + v) * 2 + (isGoal ? 1 : 0);
        out = leg1Cache.get(k1);
        if (out === undefined) { out = flyLeg(0, v, tMs, altM, isGoal, dayEndMs, co.driftE, co.driftN); leg1Cache.set(k1, out); }
      } else out = flyLeg(u, v, tMs, altM, isGoal, dayEndMs, i ? 0 : co.driftE, i ? 0 : co.driftN);
      if (!out) return null;

      const kmh = Math.floor((out.dist / Math.max(1, (out.arr - tMs) / 1000)) * (KPH_PER_MPS * SPEED_PRECISION)) / SPEED_PRECISION;
      if (kmh < MIN_LEG_SPEED_KMH) return null;
      legDists[i] = out.dist; legSpeedsKmh[i] = kmh;
      totM += out.dist; remM -= out.dist; tMs += (out.dist / (kmh / KPH_PER_MPS)) * 1000;
      if (totM > MAX_SUGGESTED_ROUTE_M || tMs > dayEndMs || (remM > 1 && remM > Math.max(0, (dayEndMs - tMs) / 1000) * maxGs)) return null;
      altM = out.alt; minClear = Math.min(minClear, out.clr);
      clW += out.clW; whM += out.whM; dngM += out.dangerM; clipped ||= out.clip;
    }

    if (totM < MIN_TASK_M || totM > MAX_SUGGESTED_ROUTE_M) return null;
    const closed = chain.length > 2 && chain[0] === chain.at(-1), isTri = mode === 'fai' || mode === 'flat';
    const flownShares = legDists.map(d => d / totM);
    let scoredM = totM, triShares = flownShares;
    if (isTri) {
      if (!closed) return null;
      if (chain.length === 5) {
        const a = chain[1]!, b = chain[2]!, c = chain[3]!, dBase = pairDistM[c * V + a]!, d0b = pairDistM[b]!;
        if (legDists[0]! < MIN_LEG_M || legDists[3]! < MIN_LEG_M || dBase < MIN_LEG_M || legDists[0]! + legDists[3]! > MAX_BASE_DETOUR * dBase || !simpleQuad(a, b, c)) return null;
        scoredM = legDists[1]! + legDists[2]! + dBase;
        if (scoredM < MIN_TASK_M || Math.max(closedSubTriPts(legDists[0]!, legDists[1]!, d0b), closedSubTriPts(d0b, legDists[2]!, legDists[3]!), closedSubTriPts(legDists[0]!, dBase, legDists[3]!)) >= scoredM * XC_MULTIPLIERS[mode] - SCORE_EPSILON_M) return null;
        triShares = [legDists[1]! / scoredM, legDists[2]! / scoredM, dBase / scoredM];
      } else if (chain.length !== 4) return null;
    }
    const minSh = Math.min(...triShares);
    if ((mode === 'fai' && minSh < FAI_MIN_LEG_SHARE) || (mode === 'flat' && (minSh < FLAT_MIN_LEG_SHARE || minSh >= FAI_SCORE_MIN_LEG_SHARE))) return null;

    const xcMultiplier = XC_MULTIPLIERS[mode], totSec = Math.max(60, (tMs - depMs) / 1000);
    const hasDanger = co.danger || dngM > 0, windShare = Math.min(1, whM / Math.max(1, totM + LAUNCH_WEIGHT_M));
    const built: SuggestedXcRoute = {
      mode, closed, distanceKm: Math.max(1, Math.round(scoredM / 1000)), xcMultiplier,
      xcPoints: Math.round(Math.round(scoredM / 10) * xcMultiplier) / 100,
      legShares: flownShares.map(sh => Math.round(sh * 1000) / 1000), legSpeedsKmh,
      ...(launchDwellSeconds > 0 ? { launchDwellSeconds } : {}),
      startFrame: frames[depFi]!.id, startTime: new Date(depMs).toISOString(), arrivalTime: new Date(tMs).toISOString(),
      durationMinutes: Math.max(1, Math.round(totSec / 60)), averageSpeedKmh: Math.max(1, round1((totM / totSec) * KPH_PER_MPS)),
      cruxClearanceM: minClear < UNSET_CLEARANCE_M ? minClear : FALLBACK_CLEARANCE_M, meanClimbMps: round1(clW / Math.max(1, totM)),
      robustLate30m: true, domainClipped: clipped,
      ...(hasDanger ? { dangerAirspace: true } : {}), ...(windShare > 0 ? { windAdvisory: true } : {}),
      turnpoints: chain.map(idx => vertices[idx]!.tp)
    };
    rWh.set(built, windShare);
    rDn.set(built, hasDanger ? Math.min(1, (dngM + (co.danger ? LAUNCH_WEIGHT_M : 0)) / Math.max(1, totM + LAUNCH_WEIGHT_M)) : 0);
    return built;
  };

  const maxRouteM = Math.min(MAX_SUGGESTED_ROUTE_M, Math.max(MIN_TASK_M, ((dayEndMs - frames[daylightFrames[0]!]!.validMs) / 1000) * maxGs + 100));
  return { maxRouteM, isLeg1Blocked, evalChain, simpleQuad, windHazardShare: r => rWh.get(r) ?? 0, dangerShare: r => rDn.get(r) ?? 0 };
}
