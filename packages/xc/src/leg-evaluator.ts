/**
 * Authoritative Voronoi-DDA flight trajectory integrator (`createChainEvaluator`):
 * - Traverses every crossed Voronoi cell `[col ± 0.5, row ± 0.5]` via `ddaGridSegment` and checks every occupied forecast frame.
 * - Starts on launch at `launchGnd` and charges full initial thermal climb time plus any mid-flight net height gain beyond
 *   level-cruise MacCready maintenance; evaluates clearance on segment entry and exit before any climb credit.
 * - Replays every candidate from exact `(tMs, altM)` state (caching only exact Leg-1 departures from origin, zero bucketing),
 *   guaranteeing 100% replay determinism independent of cache warmth or candidate evaluation order.
 */
import { ddaGridSegment } from '@av/contracts/geometry';
import {
  FAI_MIN_LEG_SHARE, FAI_SCORE_MIN_LEG_SHARE, FLAT_MIN_LEG_SHARE,
  MAX_SUGGESTED_ROUTE_M, XC_MULTIPLIERS, type SuggestedXcRoute, type XcRouteMode
} from '@av/contracts/xc-route';
import type { CandidateGraph } from './candidate-graph.ts';
import type { XcLattice } from './lattice.ts';
import { courseGroundSpeedMps, effectiveXcAirspeedMps, type XcWingPolar } from './polar.ts';

/** Maximum non-thermal final glide distance (m) into goal. */
const MAX_FINAL_GLIDE_M = 12_000;
const SUBSTEP_MAX_M = 2500;
const round1 = (v: number) => Math.round(v * 10) / 10;

interface ChainEvaluator {
  evalChain(chain: readonly number[], startFrameIdx: number, mode: XcRouteMode, departOffsetMs?: number): SuggestedXcRoute | null;
  frameAtMs(ms: number): number;
}

interface LegOutcome {
  readonly arrMs: number;
  readonly endAltM: number;
  readonly minClearM: number;
  readonly climbWeightedSum: number;
  readonly distM: number;
  readonly clipped: boolean;
}

export function createChainEvaluator(
  lattice: XcLattice,
  polar: XcWingPolar,
  graph: CandidateGraph,
  originCell: number,
  originGroundM: number | null,
  daylightFrames: readonly number[]
): ChainEvaluator {
  const {
    columns: C, rows: R, frames, covered, land, hazard, unavailable, daylight,
    ceilingM, climbMps, crestM, groundM, windU, windV, wrapLongitude
  } = lattice;
  const cells = C * R, F = frames.length;
  const { vertices, pairDistM, pairUx, pairUy } = graph;
  const V = vertices.length;
  const gridSpec = { width: C, height: R, wrapLongitude };

  const lastDayIdx = daylightFrames.at(-1)!;
  const lastDaylightMs = frames[lastDayIdx]!.validMs;
  const frameStepMs = lastDayIdx > 0 ? Math.max(3_600_000, lastDaylightMs - frames[lastDayIdx - 1]!.validMs) : 3_600_000;
  const twilightMaxMs = lastDaylightMs + Math.min(2_400_000, Math.round(frameStepMs * 0.42));
  const nominalMaxArrivalMs = Math.min(frames[F - 1]!.validMs, twilightMaxMs);
  const delayedMaxArrivalMs = lastDayIdx < F - 1 ? nominalMaxArrivalMs : twilightMaxMs;

  const trimAirMps = polar.trimSpeedKmh / 3.6;
  const trimSinkMps = polar.trimSinkMps;
  const minLegGsMps = polar.id === 'custom' && polar.cruiseCapMps < 8.5 ? 0.9 : 1.8;
  let maxWindMps = 0;
  for (let f = 0; f < F; f++) {
    const fOff = f * cells;
    for (let c = 0; c < cells; c++) {
      if (!daylight[fOff + c]) continue;
      const w = Math.hypot(windU[fOff + c]!, windV[fOff + c]!);
      if (w > maxWindMps) maxWindMps = w;
    }
  }
  const maxPossibleGsMps = Math.max(polar.cruiseCapMps, trimAirMps) + maxWindMps + 0.05;

  const frameAtMs = (ms: number): number => {
    let best = 0, bestDiff = Infinity;
    for (let i = 0; i < F; i++) {
      const d = Math.abs(frames[i]!.validMs - ms);
      if (d < bestDiff) { bestDiff = d; best = i; }
    }
    return best;
  };

  /**
   * Checks that `cell` has zero hazards and zero unavailable inputs across every instantaneous AND trailing interval
   * `(t_{f-1}, t_f]` overlapped by `[t0Ms, t1Ms]` (aligned with `packages/client/src/route/hazards.ts`).
   */
  const intervalFramesSafe = (cell: number, t0Ms: number, t1Ms: number, isGoalEnd = false): boolean => {
    let fLo = 0;
    for (let i = 1; i < F; i++) {
      if (frames[i]!.validMs <= t0Ms + 1) fLo = i;
      else break;
    }
    let fHi = fLo;
    for (let i = fLo; i < F; i++) {
      fHi = i;
      if (frames[i]!.validMs >= t1Ms - 1) break;
    }
    for (let fi = fLo; fi <= fHi; fi++) {
      const fc = fi * cells + cell;
      if (unavailable[fc] || hazard[fc]) return false;
      if (!daylight[fc] && !(isGoalEnd && fi === fHi && fi > fLo)) return false;
    }
    return true;
  };

  /**
   * Simulates initial thermal climb from `launchGnd` at `departMs` up to working top in `originCell`,
   * stepping across frame boundaries when climbs take longer than one forecast interval.
   */
  const simulateLaunchClimb = (departMs: number, launchGnd: number): { readyMs: number; topAltM: number; minClearM: number } | null => {
    if (!covered[originCell] || !land[originCell] || departMs > lastDaylightMs) return null;
    const crest0 = crestM[originCell]!;
    const reqSafeAlt = Math.max(launchGnd + 250, crest0 + Math.max(250, polar.minClearanceM));
    const done = (readyMs: number, topAltM: number) => ({ readyMs, topAltM, minClearM: topAltM - crest0 });
    let tMs = departMs, altM = launchGnd;

    for (let guard = 0; guard < 16; guard++) {
      if (tMs > lastDaylightMs) return null;
      const fi = frameAtMs(tMs), fc = fi * cells + originCell;
      if (!daylight[fc] || hazard[fc] || unavailable[fc]) return null;
      const cl = climbMps[fc]!, ceil = ceilingM[fc]!;
      if (!(cl > 0.15) || !Number.isFinite(ceil) || ceil < reqSafeAlt) {
        return altM >= reqSafeAlt ? done(tMs, altM) : null;
      }
      if (altM >= ceil - 1) return done(tMs, altM);
      const nextBoundaryMs = fi + 1 < F ? 0.5 * (frames[fi]!.validMs + frames[fi + 1]!.validMs) : lastDaylightMs;
      const availSec = Math.max(60, (Math.min(lastDaylightMs, Math.max(tMs + 60_000, nextBoundaryMs)) - tMs) / 1000);
      const neededSec = (ceil - altM) / cl;
      if (neededSec <= availSec) {
        const tEndMs = tMs + neededSec * 1000;
        if (tEndMs > lastDaylightMs || !intervalFramesSafe(originCell, tMs, Math.max(tEndMs, tMs + 2))) return null;
        return done(tEndMs, ceil);
      }
      const tStepMs = tMs + availSec * 1000;
      if (!intervalFramesSafe(originCell, tMs, tStepMs)) return null;
      altM += cl * availSec;
      tMs = tStepMs;
    }
    if (altM < reqSafeAlt || !intervalFramesSafe(originCell, departMs, Math.max(tMs, departMs + 2))) return null;
    return done(tMs, altM);
  };

  /** Exact leg integration from `(u, departMs, startAltM)` to `v` across every Voronoi cell touched by `(vu.fx, vu.fy) -> (vv.fx, vv.fy)`. */
  const integrateLegExact = (u: number, v: number, departMs: number, startAltM: number, isGoal: boolean, maxArrivalMs: number): LegOutcome | null => {
    const uv = u * V + v, distM = pairDistM[uv]!;
    if (distM < 2500 || distM > MAX_SUGGESTED_ROUTE_M) return null;
    const ux = pairUx[uv]!, uy = pairUy[uv]!;
    const vu = vertices[u]!, vv = vertices[v]!;
    const endCol = wrapLongitude ? (((Math.round(vv.fx) % C) + C) % C) : Math.max(0, Math.min(C - 1, Math.round(vv.fx)));
    const endRow = Math.max(0, Math.min(R - 1, Math.round(vv.fy)));
    const endCell = endRow * C + endCol;
    if (!covered[endCell] || !land[endCell]) return null;

    let tMs = departMs, altM = startAltM, minClear = 32_000, climbWeightedSum = 0, aborted = false;
    const clipped = vu.clipped || vv.clipped;
    const stop = () => { aborted = true; return false; };

    const ok = ddaGridSegment(gridSpec, vu.fx, vu.fy, vv.fx, vv.fy, 0, distM, (col, row, startM, endM) => {
      if (col < 0 || row < 0) return stop();
      const cell = row * C + col;
      if (!covered[cell]) return stop();
      const atCornerGoal = isGoal && distM - startM <= 1;
      if (!intervalFramesSafe(cell, tMs, tMs, isGoal)) return stop();
      const crest = crestM[cell]!, spanM = endM - startM;
      if (spanM <= 1e-3) return altM - crest < (atCornerGoal ? 120 : 180) ? stop() : true;

      const subCount = Math.max(1, Math.ceil(spanM / SUBSTEP_MAX_M)), ds = spanM / subCount;

      for (let s = 0; s < subCount; s++) {
        if (tMs > maxArrivalMs) return stop();
        const atFinalArrival = isGoal && distM - (startM + ds * (s + 1)) <= 1;
        const fi0 = frameAtMs(tMs), fc = fi0 * cells + cell;
        if (!daylight[fc] || unavailable[fc] || hazard[fc] || (!isGoal && tMs > lastDaylightMs)) return stop();

        const cl = climbMps[fc]!, ceil = ceilingM[fc]!;
        const canThermal = cl > 0.15 && Number.isFinite(ceil) && ceil - crest >= polar.minClearanceM;

        // 1. Check pre-climb entry clearance against `crest` BEFORE crediting any thermal gain
        const entryClear = altM - crest;
        if (entryClear < (atFinalArrival ? 120 : canThermal ? 200 : 250)) return stop();
        if (entryClear < minClear) minClear = entryClear;

        // 2. Integrate horizontal cruise + any net altitude change
        let dtSec: number;
        if (canThermal && altM <= ceil) {
          const vEff = effectiveXcAirspeedMps(polar, cl);
          const gs = courseGroundSpeedMps(vEff, windU[fc]!, windV[fc]!, ux, uy, minLegGsMps);
          if (gs <= 0) return stop();
          dtSec = ds / gs;
          if (ceil > altM + 1) {
            const maxGain = Math.min(ceil - altM, cl * Math.max(90, (ds / Math.max(4, vEff)) * 1.6));
            dtSec += maxGain / cl;
            altM += maxGain;
          }
          climbWeightedSum += cl * ds;
        } else if (canThermal && altM > ceil) {
          const gsGlide = courseGroundSpeedMps(trimAirMps, windU[fc]!, windV[fc]!, ux, uy, minLegGsMps);
          if (gsGlide <= 0) return stop();
          const glideToCeilM = Math.max(0, ((altM - ceil) / trimSinkMps) * gsGlide);
          if (glideToCeilM >= ds) {
            dtSec = ds / gsGlide;
            altM -= trimSinkMps * dtSec;
          } else {
            const dTherm = ds - glideToCeilM;
            const vEff = effectiveXcAirspeedMps(polar, cl);
            const gsTherm = courseGroundSpeedMps(vEff, windU[fc]!, windV[fc]!, ux, uy, minLegGsMps);
            if (gsTherm <= 0) return stop();
            dtSec = glideToCeilM / gsGlide + dTherm / gsTherm;
            altM = ceil;
            climbWeightedSum += cl * dTherm;
          }
        } else {
          if (!(isGoal && distM - startM <= MAX_FINAL_GLIDE_M) && altM - crest < 550) return stop();
          const gs = courseGroundSpeedMps(trimAirMps, windU[fc]!, windV[fc]!, ux, uy, minLegGsMps);
          if (gs <= 0) return stop();
          dtSec = ds / gs;
          altM -= trimSinkMps * dtSec;
        }

        const tNextMs = tMs + dtSec * 1000;
        if (tNextMs > maxArrivalMs || (!isGoal && tNextMs > lastDaylightMs)) return stop();
        if (!intervalFramesSafe(cell, tMs, tNextMs, isGoal)) return stop();
        const exitClear = altM - crest;
        if (exitClear < (atFinalArrival ? 100 : 180)) return stop();
        if (exitClear < minClear) minClear = exitClear;
        tMs = tNextMs;
      }
      return true;
    }, { pinchCorners: true });

    if (!ok || aborted) return null;
    return {
      arrMs: tMs,
      endAltM: altM,
      minClearM: minClear < 32_000 ? Math.round(minClear) : 400,
      climbWeightedSum,
      distM,
      clipped
    };
  };

  // Exact (zero-bucket) caches for initial launch climb and Leg-1 (`0 -> v`) from origin at `(f0, offsetKey)`
  const launchClimbCache = new Map<number, { readyMs: number; topAltM: number; minClearM: number } | null>();
  const firstLegCache = new Map<number, LegOutcome | null>();

  const evalChain = (chain: readonly number[], f0: number, mode: XcRouteMode, departOffsetMs = 0): SuggestedXcRoute | null => {
    if (chain.length < 2) return null;
    const sf = frames[f0]!;
    const departMs = sf.validMs + departOffsetMs;
    const depFrameIdx = departOffsetMs ? frameAtMs(departMs) : f0;
    const launchGnd = originGroundM ?? (Number.isFinite(groundM[originCell]!) ? groundM[originCell]! : 500);

    const offsetSlot = departOffsetMs === 0 ? 0 : departOffsetMs === 1_800_000 ? 1 : -1;
    const launchKey = offsetSlot >= 0 ? f0 * 2 + offsetSlot : -1;
    let climbOut = launchKey >= 0 ? launchClimbCache.get(launchKey) : undefined;
    if (climbOut === undefined) {
      climbOut = simulateLaunchClimb(departMs, launchGnd);
      if (launchKey >= 0) launchClimbCache.set(launchKey, climbOut);
    }
    if (!climbOut) return null;

    const launchDwellSeconds = Math.max(0, Math.round((climbOut.readyMs - departMs) / 1000));
    const maxArrivalMs = departOffsetMs > 0 ? delayedMaxArrivalMs : nominalMaxArrivalMs;
    let tMs = departMs + launchDwellSeconds * 1000;
    const numLegs = chain.length - 1;
    let remDistM = 0;
    for (let i = 0; i < numLegs; i++) remDistM += pairDistM[chain[i]! * V + chain[i + 1]!]!;
    if (remDistM < 5000 || remDistM > MAX_SUGGESTED_ROUTE_M) return null;
    if (remDistM > Math.max(0, (maxArrivalMs - tMs) / 1000) * maxPossibleGsMps) return null;

    let altM = climbOut.topAltM;
    let minClear = Math.round(climbOut.minClearM);
    let climbWeightedSum = 0;
    let clipped = false;
    let totalM = 0;
    const legDists = new Array<number>(numLegs);
    const legSpeedsKmh = new Array<number>(numLegs);

    for (let i = 0; i < numLegs; i++) {
      const u = chain[i]!, v = chain[i + 1]!;
      const isGoal = i === numLegs - 1;
      let outcome: LegOutcome | null | undefined;
      if (i === 0 && u === 0 && launchKey >= 0) {
        const leg1Key = (launchKey * V + v) * 2 + (isGoal ? 1 : 0);
        outcome = firstLegCache.get(leg1Key);
        if (outcome === undefined) {
          outcome = integrateLegExact(0, v, tMs, altM, isGoal, maxArrivalMs);
          firstLegCache.set(leg1Key, outcome);
        }
      } else {
        outcome = integrateLegExact(u, v, tMs, altM, isGoal, maxArrivalMs);
      }
      if (!outcome) return null;

      // Each leg's speed is pure horizontal cruise ground speed (`tMs -> outcome.arrMs`); stationary launch climb lives in `launchDwellSeconds`
      const legDurSec = Math.max(1, (outcome.arrMs - tMs) / 1000);
      legDists[i] = outcome.distM;
      const roundedKmh = Math.max(1.8, Math.round((outcome.distM / legDurSec) * 360) / 100);
      legSpeedsKmh[i] = roundedKmh;
      totalM += outcome.distM;
      remDistM -= outcome.distM;
      if (totalM > MAX_SUGGESTED_ROUTE_M) return null;

      tMs += (outcome.distM / (roundedKmh / 3.6)) * 1000;
      if (tMs > maxArrivalMs) return null;
      if (remDistM > 1 && remDistM > Math.max(0, (maxArrivalMs - tMs) / 1000) * maxPossibleGsMps) return null;
      altM = outcome.endAltM;
      if (outcome.minClearM < minClear) minClear = outcome.minClearM;
      climbWeightedSum += outcome.climbWeightedSum;
      if (outcome.clipped) clipped = true;
    }

    if (totalM < 5000 || totalM > MAX_SUGGESTED_ROUTE_M) return null;
    const exactShares = legDists.map(d => d / totalM);
    const minExactShare = Math.min(...exactShares);
    const closed = chain.length > 2 && chain[0] === chain.at(-1);
    if (mode === 'fai' && (!closed || chain.length !== 4 || minExactShare < FAI_MIN_LEG_SHARE)) return null;
    if (mode === 'flat' && (!closed || chain.length !== 4 || minExactShare < FLAT_MIN_LEG_SHARE || minExactShare >= FAI_MIN_LEG_SHARE)) return null;

    const legShares = exactShares.map(sh => Math.round(sh * 1000) / 1000);
    const recognizedCentiKm = Math.round(totalM / 10);
    const distanceKm = Math.max(1, Math.round(totalM / 1000));
    const xcMultiplier = closed && chain.length === 4 && minExactShare >= FAI_SCORE_MIN_LEG_SHARE
      ? XC_MULTIPLIERS.fai
      : XC_MULTIPLIERS[mode];
    const xcPoints = Math.round(recognizedCentiKm * xcMultiplier) / 100;
    const totalSec = Math.max(60, (tMs - departMs) / 1000);
    const durationMinutes = Math.max(1, Math.round(totalSec / 60));

    return {
      mode,
      closed,
      distanceKm,
      xcMultiplier,
      xcPoints,
      legShares,
      legSpeedsKmh,
      ...(launchDwellSeconds > 0 ? { launchDwellSeconds } : {}),
      startFrame: frames[depFrameIdx]!.id,
      startTime: new Date(departMs).toISOString(),
      arrivalTime: new Date(tMs).toISOString(),
      durationMinutes,
      averageSpeedKmh: Math.max(1, round1((totalM / totalSec) * 3.6)),
      cruxClearanceM: minClear < 32_000 ? minClear : 400,
      meanClimbMps: round1(climbWeightedSum / Math.max(1, totalM)),
      robustLate30m: true,
      domainClipped: clipped,
      turnpoints: chain.map(idx => vertices[idx]!.tp)
    };
  };

  return { evalChain, frameAtMs };
}
