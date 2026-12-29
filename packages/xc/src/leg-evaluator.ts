/**
 * Authoritative Voronoi-DDA flight trajectory integrator (`createChainEvaluator`):
 * - Traverses every crossed Voronoi cell `[col ± 0.5, row ± 0.5]` via `ddaGridSegment` and checks every occupied forecast frame.
 * - Starts on launch at `launchGnd` and charges full initial thermal climb time plus any mid-flight net height gain beyond
 *   level-cruise MacCready maintenance; evaluates clearance on segment entry and exit before any climb credit.
 * - Replays every candidate from exact `(tMs, altM)` state (caching only exact Leg-1 departures from origin, zero bucketing),
 *   guaranteeing 100% replay determinism independent of cache warmth or candidate evaluation order.
 */
import { ddaGridSegment, lonNear } from '@av/contracts/geometry';
import {
  FAI_MIN_LEG_SHARE, FAI_SCORE_MIN_LEG_SHARE, FLAT_MIN_LEG_SHARE,
  MAX_SUGGESTED_ROUTE_M, XC_MULTIPLIERS, type SuggestedXcRoute, type XcRouteMode
} from '@av/contracts/xc-route';
import type { CandidateGraph } from './candidate-graph.ts';
import { isHardHazard } from './grid-solver.ts';
import type { XcLattice } from './lattice.ts';
import { courseGroundSpeedMps, effectiveXcAirspeedMps, type XcWingPolar } from './polar.ts';

/** Maximum non-thermal final glide distance (m) into goal. */
const MAX_FINAL_GLIDE_M = 12_000;
const SUBSTEP_MAX_M = 2500;
// Match Route Planner hazard traversal on projected grids.
const PROJECTED_STEP_M = 10_000;
const round1 = (v: number) => Math.round(v * 10) / 10;

interface ChainEvaluator {
  evalChain(chain: readonly number[], startFrameIdx: number, mode: XcRouteMode, departOffsetMs?: number): SuggestedXcRoute | null;
  windHazardShare(route: SuggestedXcRoute): number;
  dangerShare(route: SuggestedXcRoute): number;
  frameAtMs(ms: number): number;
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

export function resolveOriginAir(
  lattice: XcLattice, polar: XcWingPolar, cell: number, lat: number, lon: number, rawGnd: number | null | undefined
) {
  const { covered, groundM, crestM, airspace } = lattice;
  const gCell = groundM[cell]!, cCell = crestM[cell]!;
  let gnd: number | null;
  if (rawGnd != null && Number.isFinite(rawGnd)) {
    gnd = rawGnd;
    if (covered[cell]) {
      if (Number.isFinite(gCell) && gnd < gCell - 500) gnd = gCell - 500;
      if (Number.isFinite(cCell) && gnd > cCell + 500) gnd = cCell + 500;
    }
  } else gnd = Number.isFinite(gCell) ? Math.round(gCell) : null;
  const lGnd = gnd ?? 500;
  const airMax = airspace ? airspace.maxAltitudeM(lat, lon, lGnd) : Infinity;
  const minClr = Math.max(250, polar.minClearanceM);
  const flank = Number.isFinite(airMax) && airMax >= lGnd + minClr && airMax < cCell + minClr
    && Boolean(airspace?.hasFreeCarveout?.(lat, lon, lGnd));
  const effCrest = flank ? Math.min(cCell, Math.max(lGnd, Number.isFinite(gCell) ? gCell : lGnd)) : cCell;
  return { gnd, lGnd, airMax, minClr, flank, effCrest };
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
    columns: C, rows: R, frames, covered, land, windOnlyHazard, unavailable, daylight,
    ceilingM, climbMps, crestM, groundM, windU, windV, wrapLongitude, airspace
  } = lattice;
  const cells = C * R, F = frames.length;
  const { vertices, pairDistM, pairUx, pairUy } = graph;
  const V = vertices.length;
  const gridSpec = { width: C, height: R, wrapLongitude };
  const hardHaz = (fc: number): boolean => isHardHazard(lattice, fc, polar, true);
  const originTp = vertices[0]!.tp;
  const { lGnd, airMax: oAirMax, minClr, flank, effCrest } = resolveOriginAir(
    lattice, polar, originCell, originTp.lat, originTp.lon, originGroundM
  );
  const routeWindShares = new WeakMap<SuggestedXcRoute, number>();
  const routeDangerShares = new WeakMap<SuggestedXcRoute, number>();

  const lastDayIdx = daylightFrames.at(-1)!;
  const lastDaylightMs = frames[lastDayIdx]!.validMs;
  const frameStepMs = lastDayIdx > 0 ? Math.max(3_600_000, lastDaylightMs - frames[lastDayIdx - 1]!.validMs) : 3_600_000;
  const twilightMaxMs = lastDaylightMs + Math.min(2_400_000, Math.round(frameStepMs * 0.42));
  const nominalMaxArrivalMs = Math.min(frames[F - 1]!.validMs, twilightMaxMs);
  const delayedMaxArrivalMs = lastDayIdx < F - 1 ? nominalMaxArrivalMs : twilightMaxMs;

  const trimAirMps = polar.trimSpeedKmh / 3.6;
  const trimSinkMps = polar.trimSinkMps;
  const minLegGsMps = 1.8;
  let maxWindMps = 0, maxClimbMps = 0;
  for (let f = 0; f < F; f++) {
    const fOff = f * cells;
    for (let c = 0; c < cells; c++) {
      const fc = fOff + c;
      if (!daylight[fc]) continue;
      const w = Math.hypot(windU[fc]!, windV[fc]!);
      if (w > maxWindMps) maxWindMps = w;
      if (climbMps[fc]! > maxClimbMps) maxClimbMps = climbMps[fc]!;
    }
  }
  // `integrateLegExact` only flies at `effectiveXcAirspeedMps(polar, cl)` or `trimAirMps` (never `polar.maxSpeedKmh / 3.6`); update if speed-bar glide is added.
  const maxPossibleGsMps = Math.max(effectiveXcAirspeedMps(polar, maxClimbMps), trimAirMps) + maxWindMps + 0.05;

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
  const intervalFramesSafe = (cell: number, t0Ms: number, t1Ms: number, isGoalEnd = false, fLo = 0): boolean => {
    while (fLo + 1 < F && frames[fLo + 1]!.validMs <= t0Ms + 1) fLo++;
    let fHi = fLo;
    while (fHi + 1 < F && !(frames[fHi]!.validMs >= t1Ms - 1)) fHi++;
    for (let fi = fLo; fi <= fHi; fi++) {
      const fc = fi * cells + cell;
      if (unavailable[fc] || hardHaz(fc)) return false;
      if (!daylight[fc]) {
        if (!(isGoalEnd && fi === fHi && fi > fLo)) return false;
        const prevMs = frames[fi - 1]!.validMs;
        const stepMs = Math.max(3_600_000, frames[fi]!.validMs - prevMs);
        if (t1Ms > prevMs + Math.min(2_400_000, Math.round(stepMs * 0.42))) return false;
      }
    }
    return true;
  };

  /**
   * Simulates initial thermal climb from `launchGnd` at `departMs` up to working top in `originCell`,
   * stepping across frame boundaries when climbs take longer than one forecast interval.
   */
  const simulateLaunchClimb = (departMs: number): { readyMs: number; topAltM: number; minClearM: number; windHaz: boolean; danger: boolean } | null => {
    if (!covered[originCell] || !land[originCell] || departMs > lastDaylightMs || oAirMax < lGnd + 200) return null;
    const reqSafeAlt = Math.max(lGnd + 250, effCrest + minClr);
    let windHaz = false;
    const done = (readyMs: number, topAltM: number) => ({
      readyMs, topAltM, minClearM: topAltM - effCrest, windHaz,
      danger: Boolean(airspace && !airspace.empty && airspace.touchesDanger?.(originTp.lat, originTp.lon, lGnd, lGnd, topAltM))
    });
    let tMs = departMs, altM = lGnd;

    for (let guard = 0; guard < 16; guard++) {
      if (tMs > lastDaylightMs) return null;
      const fi = frameAtMs(tMs), fc = fi * cells + originCell;
      if (!daylight[fc] || hardHaz(fc) || unavailable[fc]) return null;
      if (windOnlyHazard?.[fc]) windHaz = true;
      const cl = climbMps[fc]!, ceil = Math.min(ceilingM[fc]!, oAirMax);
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

    let tMs = departMs, altM = startAltM, minClear = 32_000, climbWeightedSum = 0, windHazDistM = 0, dangerDistM = 0, aborted = false;
    let fLo = 0, fNear = frameAtMs(departMs);
    const stepF = () => {
      while (fLo + 1 < F && frames[fLo + 1]!.validMs <= tMs + 1) fLo++;
      while (fNear + 1 < F && Math.abs(frames[fNear + 1]!.validMs - tMs) < Math.abs(frames[fNear]!.validMs - tMs)) fNear++;
    };
    stepF();
    const clipped = vu.clipped || vv.clipped;
    const latA = vu.tp.lat, lonA = vu.tp.lon, dLat = vv.tp.lat - latA, dLon = lonNear(vv.tp.lon, lonA) - lonA;
    const stepCapM = airspace && !airspace.empty ? 500 : SUBSTEP_MAX_M;
    const stop = () => { aborted = true; return false; };

    const visit = (col: number, row: number, startM: number, endM: number) => {
      if (col < 0 || row < 0) return stop();
      const cell = row * C + col;
      if (!covered[cell]) return stop();
      const atCornerGoal = isGoal && distM - startM <= 1;
      if (!intervalFramesSafe(cell, tMs, tMs, isGoal, fLo)) return stop();
      const crest = ((u === 0 || (isGoal && v === 0)) && cell === originCell && flank) ? effCrest : crestM[cell]!;
      const airGnd = Number.isFinite(groundM[cell]!) ? groundM[cell]! : crest;
      const spanM = endM - startM;
      if (spanM <= 1e-3) return altM - crest < (atCornerGoal ? 120 : 180) ? stop() : true;

      const subCount = Math.max(1, Math.ceil(spanM / stepCapM)), ds = spanM / subCount;

      for (let s = 0; s < subCount; s++) {
        if (tMs > maxArrivalMs) return stop();
        const segEndPos = startM + ds * (s + 1);
        const atFinalArrival = isGoal && distM - segEndPos <= 1;
        let fc = fNear * cells + cell;
        if (!daylight[fc] || unavailable[fc] || hardHaz(fc) || (!isGoal && tMs > lastDaylightMs)) return stop();

        let airMax = Infinity;
        const altBeforeAir = altM;
        let segLat0 = 0, segLon0 = 0, segLat1 = 0, segLon1 = 0;
        if (airspace && !airspace.empty) {
          const startF = (segEndPos - ds) / distM, endF = segEndPos / distM;
          segLat0 = latA + dLat * startF; segLon0 = lonA + dLon * startF;
          segLat1 = latA + dLat * endF; segLon1 = lonA + dLon * endF;
          airMax = airspace.segmentMaxAltitudeM
            ? airspace.segmentMaxAltitudeM(segLat0, segLon0, segLat1, segLon1, airGnd)
            : Math.min(
              airspace.maxAltitudeM(latA + dLat * ((segEndPos - 0.5 * ds) / distM), lonA + dLon * ((segEndPos - 0.5 * ds) / distM), airGnd),
              airspace.maxAltitudeM(segLat1, segLon1, airGnd)
            );
          if (airMax < crest + (atFinalArrival ? 120 : 180)) return stop();
          if (altM > airMax) {
            const tDescMs = tMs + ((altM - airMax) / Math.max(1.5, polar.maxSpeedSinkMps)) * 1000;
            if (tDescMs > maxArrivalMs || (!isGoal && tDescMs > lastDaylightMs) || !intervalFramesSafe(cell, tMs, tDescMs, isGoal, fLo)) return stop();
            tMs = tDescMs;
            altM = airMax;
            stepF();
            fc = fNear * cells + cell;
            if (!daylight[fc] || unavailable[fc] || hardHaz(fc)) return stop();
          }
        }
        const altEntry = altM;
        if (windOnlyHazard?.[fc]) windHazDistM += ds;

        const darkNext = fLo + 1 < F && !daylight[(fLo + 1) * cells + cell];
        const darkAfterNext = !darkNext && fLo + 2 < F && !daylight[(fLo + 2) * cells + cell];
        const inTwilight = darkNext || (isGoal && tMs > lastDaylightMs);
        const cl = climbMps[fc]!, ceil = Math.min(ceilingM[fc]!, airMax);
        const canThermal = !inTwilight && cl > 0.15 && Number.isFinite(ceil) && ceil - crest >= polar.minClearanceM;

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
          const darkSec = darkAfterNext ? Math.max(0, (tMs + dtSec * 1000 - frames[fLo + 1]!.validMs) / 1000) : 0;
          if (darkSec > 0) {
            altM -= trimSinkMps * darkSec;
          } else if (ceil > altM + 1) {
            let climbSec = Math.max(90 * (ds / spanM), (ds / Math.max(4, vEff)) * 1.6);
            if (darkAfterNext) climbSec = Math.min(climbSec, Math.max(0, (frames[fLo + 1]!.validMs - (tMs + dtSec * 1000)) / 1000));
            const maxGain = Math.min(ceil - altM, cl * climbSec);
            if (maxGain > 0) {
              dtSec += maxGain / cl;
              altM += maxGain;
            }
          }
          climbWeightedSum += cl * ds * Math.max(0, 1 - darkSec / Math.max(1e-6, dtSec));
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
            const thermSec = dTherm / gsTherm;
            dtSec = glideToCeilM / gsGlide + thermSec;
            const darkSec = darkAfterNext ? Math.min(thermSec, Math.max(0, (tMs + dtSec * 1000 - frames[fLo + 1]!.validMs) / 1000)) : 0;
            altM = ceil - trimSinkMps * darkSec;
            climbWeightedSum += cl * dTherm * Math.max(0, 1 - darkSec / Math.max(1e-6, thermSec));
          }
        } else {
          if (!(isGoal && distM - (segEndPos - ds) <= MAX_FINAL_GLIDE_M) && altM - crest < 550) return stop();
          const gs = courseGroundSpeedMps(trimAirMps, windU[fc]!, windV[fc]!, ux, uy, minLegGsMps);
          if (gs <= 0) return stop();
          dtSec = ds / gs;
          altM -= trimSinkMps * dtSec;
        }

        const tNextMs = tMs + dtSec * 1000;
        if (tNextMs > maxArrivalMs || (!isGoal && tNextMs > lastDaylightMs)) return stop();
        if (!intervalFramesSafe(cell, tMs, tNextMs, isGoal, fLo)) return stop();
        const exitClear = altM - crest;
        if (exitClear < (atFinalArrival ? 100 : 180)) return stop();
        if (exitClear < minClear) minClear = exitClear;
        if (airspace && !airspace.empty) {
          const altLo = Math.min(altBeforeAir, altEntry, altM), altHi = Math.max(altBeforeAir, altEntry, altM);
          const hitDanger = airspace.segmentTouchesDanger
            ? airspace.segmentTouchesDanger(segLat0, segLon0, segLat1, segLon1, airGnd, altLo, altHi)
            : Boolean(
              airspace.touchesDanger?.(0.5 * (segLat0 + segLat1), 0.5 * (segLon0 + segLon1), airGnd, altLo, altHi)
              || airspace.touchesDanger?.(segLat1, segLon1, airGnd, altLo, altHi)
            );
          if (hitDanger) dangerDistM += ds;
        }
        tMs = tNextMs;
        stepF();
      }
      return true;
    };

    // The map draws a straight line in unwrapped degrees. Its image in a projected grid can bow across a storm cell.
    const project = lattice.projectToLattice;
    const steps = project && distM > 50_000 ? Math.ceil(distM / PROJECTED_STEP_M) : 1;
    let x = vu.fx, y = vu.fy, from = 0;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps, to = distM * t;
      const end = i === steps ? vv : project!(latA + dLat * t, lonNear(lonA + dLon * t, 0));
      if (!end || !ddaGridSegment(gridSpec, x, y, end.fx, end.fy, from, to, visit, { pinchCorners: true }) || aborted) return null;
      x = end.fx; y = end.fy; from = to;
    }
    return {
      arr: tMs, alt: altM, clr: minClear < 32_000 ? Math.round(minClear) : 400,
      clW: climbWeightedSum, whM: windHazDistM, dangerM: dangerDistM, dist: distM, clip: clipped
    };
  };

  const launchCache = new Map<number, { readyMs: number; topAltM: number; minClearM: number; windHaz: boolean; danger: boolean } | null>();
  const leg1Cache = new Map<number, LegOutcome | null>();

  const evalChain = (chain: readonly number[], f0: number, mode: XcRouteMode, departOffsetMs = 0): SuggestedXcRoute | null => {
    if (chain.length < 2) return null;
    const departMs = frames[f0]!.validMs + departOffsetMs;
    const depFrameIdx = departOffsetMs ? frameAtMs(departMs) : f0;
    const slot = departOffsetMs === 0 ? 0 : departOffsetMs === 1_800_000 ? 1 : -1;
    const lKey = slot >= 0 ? f0 * 2 + slot : -1;
    let climbOut = lKey >= 0 ? launchCache.get(lKey) : undefined;
    if (climbOut === undefined) {
      climbOut = simulateLaunchClimb(departMs);
      if (lKey >= 0) launchCache.set(lKey, climbOut);
    }
    if (!climbOut) return null;

    const launchDwellSeconds = Math.max(0, Math.round((climbOut.readyMs - departMs) / 1000));
    const maxArr = departOffsetMs > 0 ? delayedMaxArrivalMs : nominalMaxArrivalMs;
    let tMs = departMs + launchDwellSeconds * 1000;
    const numLegs = chain.length - 1;
    let remM = 0;
    for (let i = 0; i < numLegs; i++) remM += pairDistM[chain[i]! * V + chain[i + 1]!]!;
    if (remM < 5000 || remM > MAX_SUGGESTED_ROUTE_M || remM > Math.max(0, (maxArr - tMs) / 1000) * maxPossibleGsMps) return null;

    let altM = climbOut.topAltM, minClear = Math.round(climbOut.minClearM);
    let clW = 0, whM = climbOut.windHaz ? 4000 : 0, dangerM = 0, clipped = false, totalM = 0;
    const legDists = new Array<number>(numLegs), legSpeedsKmh = new Array<number>(numLegs);

    for (let i = 0; i < numLegs; i++) {
      const u = chain[i]!, v = chain[i + 1]!, isGoal = i === numLegs - 1;
      let out: LegOutcome | null | undefined;
      if (i === 0 && u === 0 && lKey >= 0) {
        const k1 = (lKey * V + v) * 2 + (isGoal ? 1 : 0);
        out = leg1Cache.get(k1);
        if (out === undefined) { out = integrateLegExact(0, v, tMs, altM, isGoal, maxArr); leg1Cache.set(k1, out); }
      } else {
        out = integrateLegExact(u, v, tMs, altM, isGoal, maxArr);
      }
      if (!out) return null;

      const durS = Math.max(1, (out.arr - tMs) / 1000);
      legDists[i] = out.dist;
      // The planner replays the published speeds. Rounding up would start its next leg before the simulated arrival.
      const kmh = Math.floor((out.dist / durS) * 360) / 100;
      if (kmh < 1.8) return null;
      legSpeedsKmh[i] = kmh;
      totalM += out.dist;
      remM -= out.dist;
      tMs += (out.dist / (kmh / 3.6)) * 1000;
      if (totalM > MAX_SUGGESTED_ROUTE_M || tMs > maxArr) return null;
      if (remM > 1 && remM > Math.max(0, (maxArr - tMs) / 1000) * maxPossibleGsMps) return null;
      altM = out.alt;
      if (out.clr < minClear) minClear = out.clr;
      clW += out.clW;
      whM += out.whM;
      dangerM += out.dangerM;
      if (out.clip) clipped = true;
    }

    if (totalM < 5000 || totalM > MAX_SUGGESTED_ROUTE_M) return null;
    const shares = legDists.map(d => d / totalM), minSh = Math.min(...shares);
    const closed = chain.length > 2 && chain[0] === chain.at(-1);
    if (mode === 'fai' && (!closed || chain.length !== 4 || minSh < FAI_MIN_LEG_SHARE)) return null;
    if (mode === 'flat' && (!closed || chain.length !== 4 || minSh < FLAT_MIN_LEG_SHARE || minSh >= FAI_SCORE_MIN_LEG_SHARE)) return null;

    const xcMultiplier = XC_MULTIPLIERS[mode];
    const totalSec = Math.max(60, (tMs - departMs) / 1000);
    const hasDanger = climbOut.danger || dangerM > 0;
    const windShare = Math.min(1, whM / Math.max(1, totalM + 4000));
    const built: SuggestedXcRoute = {
      mode, closed,
      distanceKm: Math.max(1, Math.round(totalM / 1000)),
      xcMultiplier,
      xcPoints: Math.round(Math.round(totalM / 10) * xcMultiplier) / 100,
      legShares: shares.map(sh => Math.round(sh * 1000) / 1000),
      legSpeedsKmh,
      ...(launchDwellSeconds > 0 ? { launchDwellSeconds } : {}),
      startFrame: frames[depFrameIdx]!.id,
      startTime: new Date(departMs).toISOString(),
      arrivalTime: new Date(tMs).toISOString(),
      durationMinutes: Math.max(1, Math.round(totalSec / 60)),
      averageSpeedKmh: Math.max(1, round1((totalM / totalSec) * 3.6)),
      cruxClearanceM: minClear < 32_000 ? minClear : 400,
      meanClimbMps: round1(clW / Math.max(1, totalM)),
      robustLate30m: true,
      domainClipped: clipped,
      ...(hasDanger ? { dangerAirspace: true } : {}),
      ...(windShare > 0 ? { windAdvisory: true } : {}),
      turnpoints: chain.map(idx => vertices[idx]!.tp)
    };
    routeWindShares.set(built, windShare);
    routeDangerShares.set(built, hasDanger ? Math.min(1, (dangerM + (climbOut.danger ? 4000 : 0)) / Math.max(1, totalM + 4000)) : 0);
    return built;
  };

  return { evalChain, windHazardShare: r => routeWindShares.get(r) ?? 0, dangerShare: r => routeDangerShares.get(r) ?? 0, frameAtMs };
}
