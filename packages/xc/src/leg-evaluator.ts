/** Authoritative Voronoi-DDA trajectory integrator (`createChainEvaluator`) across all occupied forecast frames. */
import { ddaGridSegment, lonNear, METRES_PER_DEGREE } from '@av/contracts/geometry';
import {
  FAI_MIN_LEG_SHARE, FAI_SCORE_MIN_LEG_SHARE, FLAT_MIN_LEG_SHARE,
  MAX_SUGGESTED_ROUTE_M, XC_MULTIPLIERS, type SuggestedXcRoute, type XcRouteMode, type XcTurnpoint
} from '@av/contracts/xc-route';
import type { CandidateGraph } from './candidate-graph.ts';
import { isHardHazard } from './grid-solver.ts';
import type { XcLattice } from './lattice.ts';
import { courseGroundSpeedMps, effectiveXcAirspeedMps, type XcWingPolar } from './polar.ts';

/** Maximum non-thermal final glide distance (m) into goal. */
const MAX_FINAL_GLIDE_M = 12_000;
const GLIDE_CLEARANCE_M = 250;
const SUBSTEP_MAX_M = 2500;
// Match Route Planner hazard traversal on projected grids.
const PROJECTED_STEP_M = 10_000;
const round1 = (v: number) => Math.round(v * 10) / 10;

/** World XContest closed-triangle meter-points (`perimeter * multiplier`) for a 2-turnpoint sub-triangle. */
export function closedSubTriPts(x: number, y: number, z: number): number {
  const p = x + y + z, ml = Math.min(x, y, z);
  return ml < 50 || ml < p * 0.05 ? 0 : p * (ml >= p * FAI_SCORE_MIN_LEG_SHARE ? XC_MULTIPLIERS.fai : XC_MULTIPLIERS.flat);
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
  const reqAlt = Math.max(lGnd + 250, effCrest + minClr);
  return { gnd, lGnd, airMax, reqAlt, flank, effCrest };
}

/** Resolve launch once per departure, before allocating reach fields or turnpoint pairs. */
export function prepareLaunch(
  lattice: XcLattice, polar: XcWingPolar, originCell: number, oTp: XcTurnpoint, daylightFrames: readonly number[],
  originAir: ReturnType<typeof resolveOriginAir>
) {
  const { columns, rows, frames, covered, land, windOnlyHazard, unavailable, daylight, ceilingM, climbMps, airspace } = lattice;
  const cells = columns * rows, F = frames.length;
  const { lGnd, airMax: oAir, reqAlt, flank, effCrest: oCrest } = originAir;
  const lastDayF = daylightFrames.at(-1)!, lastDayMs = frames[lastDayF]!.validMs;
  const blocked = (fc: number, term: boolean): boolean => isHardHazard(lattice, fc, polar, true, term);

  const frameAtMs = (ms: number): number => {
    let best = 0, bestD = Infinity;
    for (let i = 0; i < F; i++) {
      const d = Math.abs(frames[i]!.validMs - ms);
      if (d < bestD) { bestD = d; best = i; }
    }
    return best;
  };

  /** Checks zero hazards and zero unavailable inputs across every instantaneous and trailing interval overlapped by `[t0Ms, t1Ms]`. */
  const spanSafe = (cell: number, t0Ms: number, t1Ms: number, isGoal = false, term = false, fLo = 0): boolean => {
    while (fLo + 1 < F && frames[fLo + 1]!.validMs <= t0Ms + 1) fLo++;
    let fHi = fLo;
    while (fHi + 1 < F && !(frames[fHi]!.validMs >= t1Ms - 1)) fHi++;
    for (let fi = fLo; fi <= fHi; fi++) {
      const fc = fi * cells + cell;
      if (unavailable[fc] || blocked(fc, term)) return false;
      if (!daylight[fc]) {
        if (!(isGoal && fi === fHi && fi > fLo)) return false;
        const prevMs = frames[fi - 1]!.validMs;
        const stepMs = Math.max(3_600_000, frames[fi]!.validMs - prevMs);
        if (t1Ms > prevMs + Math.min(2_400_000, Math.round(stepMs * 0.42))) return false;
      }
    }
    return true;
  };

  const climbOutAt = (depMs: number): { readyMs: number; topAltM: number; minClearM: number; windHaz: boolean; danger: boolean } | null => {
    if (!covered[originCell] || !land[originCell] || depMs > lastDayMs || oAir < lGnd + 200) return null;
    let windHaz = false, tMs = depMs, altM = lGnd;
    const done = (readyMs: number, topAltM: number) => ({
      readyMs, topAltM, minClearM: topAltM - oCrest, windHaz,
      danger: Boolean(airspace && !airspace.empty && airspace.touchesDanger?.(oTp.lat, oTp.lon, lGnd, lGnd, topAltM))
    });

    for (let g = 0; g < 16; g++) {
      if (tMs > lastDayMs) return null;
      const fi = frameAtMs(tMs), fc = fi * cells + originCell;
      if (!daylight[fc] || blocked(fc, true) || unavailable[fc]) return null;
      if (windOnlyHazard?.[fc]) windHaz = true;
      const cl = climbMps[fc]!, ceil = Math.min(ceilingM[fc]!, oAir);
      if (!(cl > 0.15) || !Number.isFinite(ceil) || ceil < reqAlt) return altM >= reqAlt ? done(tMs, altM) : null;
      if (altM >= ceil - 1) return done(tMs, altM);
      const nextMs = fi + 1 < F ? 0.5 * (frames[fi]!.validMs + frames[fi + 1]!.validMs) : lastDayMs;
      const availS = Math.max(60, (Math.min(lastDayMs, Math.max(tMs + 60_000, nextMs)) - tMs) / 1000);
      const needS = (ceil - altM) / cl;
      if (needS <= availS) {
        const endMs = tMs + needS * 1000;
        return endMs <= lastDayMs && spanSafe(originCell, tMs, Math.max(endMs, tMs + 2), false, true) ? done(endMs, ceil) : null;
      }
      const stepEnd = tMs + availS * 1000;
      if (!spanSafe(originCell, tMs, stepEnd, false, true)) return null;
      altM += cl * availS; tMs = stepEnd;
    }
    return altM >= reqAlt && spanSafe(originCell, depMs, Math.max(tMs, depMs + 2), false, true) ? done(tMs, altM) : null;
  };

  const launchCache = new Map<number, ReturnType<typeof climbOutAt>>();

  const climbOutFor = (f0: number, departOffsetMs = 0) => {
    const slot = departOffsetMs === 0 ? 0 : departOffsetMs === 1_800_000 ? 1 : -1;
    const lKey = slot >= 0 ? f0 * 2 + slot : -1;
    let climbOut = lKey >= 0 ? launchCache.get(lKey) : undefined;
    if (climbOut === undefined) {
      climbOut = climbOutAt(frames[f0]!.validMs + departOffsetMs);
      if (lKey >= 0) launchCache.set(lKey, climbOut);
    }
    return { climbOut, lKey };
  };
  const canClimbOut = (f0: number): boolean => climbOutFor(f0, 0).climbOut !== null;
  return { canClimbOut, flank, oCrest, blocked, frameAtMs, spanSafe, climbOutFor, lastDayF, lastDayMs };
}

export function createChainEvaluator(
  lattice: XcLattice,
  polar: XcWingPolar,
  graph: CandidateGraph,
  originCell: number,
  originGroundM: number | null,
  daylightFrames: readonly number[],
  launch?: ReturnType<typeof prepareLaunch>
): ChainEvaluator {
  const {
    columns: C, rows: R, frames, covered, land, windOnlyHazard, unavailable, daylight,
    ceilingM, climbMps, crestM, groundM, windU, windV, dxM, dyM, wrapLongitude, airspace
  } = lattice;
  const cells = C * R, F = frames.length;
  const { vertices, pairDistM, pairUx, pairUy } = graph;
  const V = vertices.length;
  const gridSpec = { width: C, height: R, wrapLongitude };
  const shoreSlopM = 0.55 * Math.hypot(dxM, dyM);
  const oTp = vertices[0]!.tp, cosO = Math.max(0.05, Math.cos((oTp.lat * Math.PI) / 180));
  const vEast = Float64Array.from(vertices, v => (lonNear(v.tp.lon, oTp.lon) - oTp.lon) * METRES_PER_DEGREE * cosO);
  const vNorth = Float64Array.from(vertices, v => (v.tp.lat - oTp.lat) * METRES_PER_DEGREE);
  const simpleQuad = (a: number, b: number, c: number): boolean => {
    const ax = vEast[a]!, ay = vNorth[a]!, bx = vEast[b]!, by = vNorth[b]!, cx = vEast[c]!, cy = vNorth[c]!;
    const s1 = ax * by - ay * bx, s2 = bx * cy - by * cx, s3 = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    return s1 * s2 > 0 && s1 * s3 > 0;
  };
  const { flank, oCrest, blocked, frameAtMs, spanSafe, climbOutFor, lastDayF, lastDayMs } = launch ?? prepareLaunch(
    lattice, polar, originCell, oTp, daylightFrames, resolveOriginAir(lattice, polar, originCell, oTp.lat, oTp.lon, originGroundM)
  );
  const routeWindShares = new WeakMap<SuggestedXcRoute, number>();
  const routeDangerShares = new WeakMap<SuggestedXcRoute, number>();

  const stepMs = lastDayF > 0 ? Math.max(3_600_000, lastDayMs - frames[lastDayF - 1]!.validMs) : 3_600_000;
  const twiMaxMs = lastDayMs + Math.min(2_400_000, Math.round(stepMs * 0.42));
  const nomMaxMs = Math.min(frames[F - 1]!.validMs, twiMaxMs);
  const delMaxMs = lastDayF < F - 1 ? nomMaxMs : twiMaxMs;

  const trimAir = polar.trimSpeedKmh / 3.6, trimSink = polar.trimSinkMps;
  const minGs = 1.8;
  let maxW = 0, maxCl = 0;
  for (let f = 0; f < F; f++) {
    const fOff = f * cells;
    for (let c = 0; c < cells; c++) {
      const fc = fOff + c;
      if (!daylight[fc]) continue;
      const w = Math.hypot(windU[fc]!, windV[fc]!);
      if (w > maxW) maxW = w;
      if (climbMps[fc]! > maxCl) maxCl = climbMps[fc]!;
    }
  }
  const maxGs = Math.max(effectiveXcAirspeedMps(polar, maxCl), trimAir) + maxW + 0.05;

  const flyLeg = (u: number, v: number, depMs: number, alt0: number, isGoal: boolean, maxArrMs: number): LegOutcome | null => {
    const uv = u * V + v, distM = pairDistM[uv]!;
    if (distM < 2500 || distM > MAX_SUGGESTED_ROUTE_M) return null;
    const ux = pairUx[uv]!, uy = pairUy[uv]!, vu = vertices[u]!, vv = vertices[v]!;
    const endCol = wrapLongitude ? (((Math.round(vv.fx) % C) + C) % C) : Math.max(0, Math.min(C - 1, Math.round(vv.fx)));
    const endCell = Math.max(0, Math.min(R - 1, Math.round(vv.fy))) * C + endCol;
    if (!covered[endCell] || !land[endCell]) return null;

    let tMs = depMs, altM = alt0, minClear = 32_000, clSum = 0, whDist = 0, dangerDistM = 0, waterM = 0, aborted = false;
    let fLo = 0, fNear = frameAtMs(depMs), shelfGlide = false;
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
      const cornerGoal = isGoal && distM - startM <= 1;
      if (!spanSafe(cell, tMs, tMs, isGoal, cornerGoal, fLo)) return stop();
      const crest = ((u === 0 || (isGoal && v === 0)) && cell === originCell && flank) ? oCrest : crestM[cell]!;
      const airGnd = Number.isFinite(groundM[cell]!) ? groundM[cell]! : crest;
      const spanM = endM - startM;
      if (spanM <= 1e-3) return altM - crest < (shelfGlide ? GLIDE_CLEARANCE_M : cornerGoal ? 120 : 180) ? stop() : true;

      const subN = Math.max(1, Math.ceil(spanM / stepCapM)), ds = spanM / subN, isLand = land[cell] === 1;
      if (isLand) waterM = 0;

      for (let s = 0; s < subN; s++) {
        if (tMs > maxArrMs) return stop();
        const segEnd = startM + ds * (s + 1), atGoal = isGoal && distM - segEnd <= 1, term = atGoal;
        let fc = fNear * cells + cell;
        if (!daylight[fc] || unavailable[fc] || blocked(fc, term) || (!isGoal && tMs > lastDayMs)) return stop();
        if (!isLand) {
          waterM += ds;
          if (waterM - shoreSlopM > Math.min(15_000, Math.max(0, altM - 150) * polar.glideRatio * 0.7)) return stop();
        }

        let airMax = Infinity;
        const altBeforeAir = altM;
        let segLat0 = 0, segLon0 = 0, segLat1 = 0, segLon1 = 0;
        if (airspace && !airspace.empty) {
          const startF = (segEnd - ds) / distM, endF = segEnd / distM;
          segLat0 = latA + dLat * startF; segLon0 = lonA + dLon * startF;
          segLat1 = latA + dLat * endF; segLon1 = lonA + dLon * endF;
          airMax = airspace.segmentMaxAltitudeM
            ? airspace.segmentMaxAltitudeM(segLat0, segLon0, segLat1, segLon1, airGnd)
            : Math.min(
              airspace.maxAltitudeM(latA + dLat * ((segEnd - 0.5 * ds) / distM), lonA + dLon * ((segEnd - 0.5 * ds) / distM), airGnd),
              airspace.maxAltitudeM(segLat1, segLon1, airGnd)
            );
          if (airMax < crest + (atGoal ? 120 : 180)) return stop();
          if (altM > airMax) {
            const tDescMs = tMs + ((altM - airMax) / Math.max(1.5, polar.maxSpeedSinkMps)) * 1000;
            if (tDescMs > maxArrMs || (!isGoal && tDescMs > lastDayMs) || !spanSafe(cell, tMs, tDescMs, isGoal, term, fLo)) return stop();
            tMs = tDescMs;
            altM = airMax;
            stepF();
            fc = fNear * cells + cell;
            if (!daylight[fc] || unavailable[fc] || blocked(fc, term)) return stop();
          }
        }
        const altEntry = altM;
        if (windOnlyHazard?.[fc]) whDist += ds;

        const darkNext = fLo + 1 < F && !daylight[(fLo + 1) * cells + cell];
        const darkAfterNext = !darkNext && fLo + 2 < F && !daylight[(fLo + 2) * cells + cell];
        const inTwilight = darkNext || tMs > lastDayMs;
        const cl = climbMps[fc]!, top = ceilingM[fc]!, ceil = Math.min(top, airMax);
        const lift = isLand && !inTwilight && cl > 0.15 && Number.isFinite(ceil);
        const canTherm = lift && ceil - crest >= polar.minClearanceM;
        const entClr = altM - crest;
        // Only a shelf over usable lift permits a low glide en route. Recover before the next turn.
        if (shelfGlide || (!canTherm && entClr < 550)) {
          shelfGlide = !(isGoal && distM - (segEnd - ds) <= MAX_FINAL_GLIDE_M);
          if (shelfGlide && !(lift && Number.isFinite(top) && top - crest >= polar.minClearanceM)) return stop();
        }
        if (entClr < (atGoal ? 120 : canTherm && !shelfGlide ? 200 : GLIDE_CLEARANCE_M)) return stop();
        if (entClr < minClear) minClear = entClr;

        let dtSec: number;
        if (canTherm && altM <= ceil) {
          const vEff = effectiveXcAirspeedMps(polar, cl);
          const gs = courseGroundSpeedMps(vEff, windU[fc]!, windV[fc]!, ux, uy, minGs);
          if (gs <= 0) return stop();
          dtSec = ds / gs;
          const darkSec = darkAfterNext ? Math.max(0, (tMs + dtSec * 1000 - frames[fLo + 1]!.validMs) / 1000) : 0;
          if (darkSec > 0) {
            altM -= trimSink * darkSec;
          } else if (ceil > altM + 1) {
            let climbSec = Math.max(90 * (ds / spanM), (ds / Math.max(4, vEff)) * 1.6);
            if (darkAfterNext) climbSec = Math.min(climbSec, Math.max(0, (frames[fLo + 1]!.validMs - (tMs + dtSec * 1000)) / 1000));
            const gain = Math.min(ceil - altM, cl * climbSec);
            if (gain > 0) { dtSec += gain / cl; altM += gain; }
          }
          clSum += cl * ds * Math.max(0, 1 - darkSec / Math.max(1e-6, dtSec));
        } else if (canTherm && altM > ceil) {
          const gsG = courseGroundSpeedMps(trimAir, windU[fc]!, windV[fc]!, ux, uy, minGs);
          if (gsG <= 0) return stop();
          const dG = Math.max(0, ((altM - ceil) / trimSink) * gsG);
          if (dG >= ds) { dtSec = ds / gsG; altM -= trimSink * dtSec; }
          else {
            const dT = ds - dG, gsT = courseGroundSpeedMps(effectiveXcAirspeedMps(polar, cl), windU[fc]!, windV[fc]!, ux, uy, minGs);
            if (gsT <= 0) return stop();
            const thermSec = dT / gsT;
            dtSec = dG / gsG + thermSec;
            const darkSec = darkAfterNext ? Math.min(thermSec, Math.max(0, (tMs + dtSec * 1000 - frames[fLo + 1]!.validMs) / 1000)) : 0;
            altM = ceil - trimSink * darkSec;
            clSum += cl * dT * Math.max(0, 1 - darkSec / Math.max(1e-6, thermSec));
          }
        } else {
          const gs = courseGroundSpeedMps(trimAir, windU[fc]!, windV[fc]!, ux, uy, minGs);
          if (gs <= 0) return stop();
          dtSec = ds / gs; altM -= trimSink * dtSec;
        }

        const tNext = tMs + dtSec * 1000;
        if (tNext > maxArrMs || (!isGoal && tNext > lastDayMs) || !spanSafe(cell, tMs, tNext, isGoal, term, fLo)) return stop();
        const exClr = altM - crest;
        if (exClr < (shelfGlide ? GLIDE_CLEARANCE_M : atGoal ? 100 : 180)) return stop();
        if (shelfGlide && canTherm && exClr >= polar.minClearanceM) shelfGlide = false;
        if (exClr < minClear) minClear = exClr;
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
        tMs = tNext;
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
    if (shelfGlide) return null;
    return {
      arr: tMs, alt: altM, clr: minClear < 32_000 ? Math.round(minClear) : 400,
      clW: clSum, whM: whDist, dangerM: dangerDistM, dist: distM, clip: clipped
    };
  };

  const leg1Cache = new Map<number, LegOutcome | null>();
  const isLeg1Blocked = (f0: number, v: number): boolean => leg1Cache.get((f0 * 2 * V + v) * 2) === null;

  const evalChain = (chain: readonly number[], f0: number, mode: XcRouteMode, departOffsetMs = 0): SuggestedXcRoute | null => {
    if (chain.length < 2) return null;
    const departMs = frames[f0]!.validMs + departOffsetMs;
    const depFrameIdx = departOffsetMs ? frameAtMs(departMs) : f0;
    const { climbOut, lKey } = climbOutFor(f0, departOffsetMs);
    if (!climbOut) return null;

    const launchDwellSeconds = Math.max(0, Math.round((climbOut.readyMs - departMs) / 1000));
    const maxArr = departOffsetMs > 0 ? delMaxMs : nomMaxMs;
    let tMs = departMs + launchDwellSeconds * 1000;
    const numLegs = chain.length - 1;
    let remM = 0;
    for (let i = 0; i < numLegs; i++) remM += pairDistM[chain[i]! * V + chain[i + 1]!]!;
    if (remM < 5000 || remM > MAX_SUGGESTED_ROUTE_M || remM > Math.max(0, (maxArr - tMs) / 1000) * maxGs) return null;

    let altM = climbOut.topAltM, minClear = Math.round(climbOut.minClearM);
    let clW = 0, whM = climbOut.windHaz ? 4000 : 0, dangerM = 0, clipped = false, totalM = 0;
    const legDists = new Array<number>(numLegs), legSpeedsKmh = new Array<number>(numLegs);

    for (let i = 0; i < numLegs; i++) {
      const u = chain[i]!, v = chain[i + 1]!, isGoal = i === numLegs - 1;
      let out: LegOutcome | null | undefined;
      if (i === 0 && u === 0 && lKey >= 0) {
        const k1 = (lKey * V + v) * 2 + (isGoal ? 1 : 0);
        out = leg1Cache.get(k1);
        if (out === undefined) { out = flyLeg(0, v, tMs, altM, isGoal, maxArr); leg1Cache.set(k1, out); }
      } else {
        out = flyLeg(u, v, tMs, altM, isGoal, maxArr);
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
      if (remM > 1 && remM > Math.max(0, (maxArr - tMs) / 1000) * maxGs) return null;
      altM = out.alt;
      if (out.clr < minClear) minClear = out.clr;
      clW += out.clW;
      whM += out.whM;
      dangerM += out.dangerM;
      if (out.clip) clipped = true;
    }

    if (totalM < 5000 || totalM > MAX_SUGGESTED_ROUTE_M) return null;
    const closed = chain.length > 2 && chain[0] === chain.at(-1);
    const isTri = mode === 'fai' || mode === 'flat';
    const flownShares = legDists.map(d => d / totalM);
    let scoredM = totalM, triShares = flownShares;
    if (isTri) {
      if (!closed) return null;
      if (chain.length === 4) {
        triShares = flownShares;
      } else if (chain.length === 5) {
        const a = chain[1]!, b = chain[2]!, c = chain[3]!, dBase = pairDistM[c * V + a]!, d0b = pairDistM[b]!;
        if (legDists[0]! < 2500 || legDists[3]! < 2500 || dBase < 2500 || legDists[0]! + legDists[3]! > 1.05 * dBase || !simpleQuad(a, b, c)) return null;
        scoredM = legDists[1]! + legDists[2]! + dBase;
        if (scoredM < 5000) return null;
        if (
          Math.max(
            closedSubTriPts(legDists[0]!, legDists[1]!, d0b),
            closedSubTriPts(d0b, legDists[2]!, legDists[3]!),
            closedSubTriPts(legDists[0]!, dBase, legDists[3]!)
          ) >=
          scoredM * XC_MULTIPLIERS[mode] - 1e-3
        ) return null;
        triShares = [legDists[1]! / scoredM, legDists[2]! / scoredM, dBase / scoredM];
      } else {
        return null;
      }
    }
    const minSh = Math.min(...triShares);
    if (mode === 'fai' && minSh < FAI_MIN_LEG_SHARE) return null;
    if (mode === 'flat' && (minSh < FLAT_MIN_LEG_SHARE || minSh >= FAI_SCORE_MIN_LEG_SHARE)) return null;

    const xcMultiplier = XC_MULTIPLIERS[mode];
    const totalSec = Math.max(60, (tMs - departMs) / 1000);
    const hasDanger = climbOut.danger || dangerM > 0;
    const windShare = Math.min(1, whM / Math.max(1, totalM + 4000));
    const built: SuggestedXcRoute = {
      mode, closed,
      distanceKm: Math.max(1, Math.round(scoredM / 1000)),
      xcMultiplier,
      xcPoints: Math.round(Math.round(scoredM / 10) * xcMultiplier) / 100,
      legShares: flownShares.map(sh => Math.round(sh * 1000) / 1000),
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

  const maxRouteM = Math.min(
    MAX_SUGGESTED_ROUTE_M,
    Math.max(5000, ((Math.max(nomMaxMs, delMaxMs) - frames[daylightFrames[0]!]!.validMs) / 1000) * maxGs + 100)
  );
  return { maxRouteM, isLeg1Blocked, evalChain, simpleQuad, windHazardShare: r => routeWindShares.get(r) ?? 0, dangerShare: r => routeDangerShares.get(r) ?? 0 };
}
