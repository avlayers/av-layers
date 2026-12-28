/**
 * Multi-mode (`fai`, `flat`, `oar`, `open`) XC task optimizer orchestrating `buildCandidateGraph` and `createChainEvaluator`:
 * - Enforces `preferredStartMs` as a strict lower bound (never time-traveling backward into earlier hours).
 * - Evaluates `+30 min` (`1_800_000 ms`) late-departure robustness BEFORE discarding runner-up candidates.
 * - Reports only verified path distances in `summary`.
 */
import { bearingDeg, normalizeLon } from '@av/contracts/geometry';
import type { XcPolarId } from '@av/contracts/layers';
import {
  FAI_MIN_LEG_SHARE, FAI_SCORE_MIN_LEG_SHARE, FLAT_MIN_LEG_SHARE, MAX_SUGGESTED_ROUTE_M, XC_MULTIPLIERS,
  type RouteEstimateResponse, type SuggestedXcRoute, type UnflyableReason, type XcQueryMode, type XcRouteMode, type XcTurnpoint
} from '@av/contracts/xc-route';
import { buildCandidateGraph } from './candidate-graph.ts';
import { solveXcGrid, type SolvedXcFields } from './grid-solver.ts';
import { locateLatticePoint, type XcLattice } from './lattice.ts';
import { createChainEvaluator } from './leg-evaluator.ts';
import { resolveXcPolar } from './polar.ts';

const round5 = (v: number) => Math.round(v * 1e5) / 1e5;

interface SuggestXcOptions {
  readonly mode?: XcQueryMode;
  readonly polar?: XcPolarId;
  readonly speedKmh?: number;
  readonly preferredStartMs?: number | null;
  readonly solved?: SolvedXcFields;
}

function rankRoute(r: SuggestedXcRoute, lastDaylightMs: number, robust = r.robustLate30m): number {
  const base = r.xcPoints * Math.min(1.15, Math.max(0.75, r.cruxClearanceM / 600)) * (robust ? 1.07 : 0.93);
  const bufferHrs = Math.max(0, (lastDaylightMs - Date.parse(r.arrivalTime)) / 3_600_000);
  return base + Math.min(0.02, bufferHrs * 0.002);
}

export function suggestXcRoutes(
  lattice: XcLattice,
  origin: { readonly lat: number; readonly lon: number; readonly name?: string; readonly groundM?: number | null },
  options: SuggestXcOptions = {}
): RouteEstimateResponse {
  const polar = resolveXcPolar(options.polar, options.speedKmh);
  const { columns: C, rows: R, frames, covered, land, hazard, unavailable, daylight, ceilingM, climbMps, crestM, groundM } = lattice;
  const cells = C * R, F = frames.length;
  const origLoc = locateLatticePoint(lattice, origin.lat, origin.lon);
  const solved = options.solved ?? solveXcGrid(lattice, polar, { triangleCell: origLoc.cell });
  const originGnd = origin.groundM ?? (Number.isFinite(groundM[origLoc.cell]!) ? Math.round(groundM[origLoc.cell]!) : null);
  const originTp: XcTurnpoint = {
    lat: round5(origin.lat),
    lon: round5(normalizeLon(origin.lon)),
    ...(origin.name ? { name: origin.name } : {}),
    groundM: originGnd
  };

  const diagnoseEmptyReason = (eligibleFrames: readonly number[]): UnflyableReason => {
    if (!eligibleFrames.length) return 'no-daylight';
    let originHazard = false, originUnavail = false;
    for (const f of eligibleFrames) {
      const fc = f * cells + origLoc.cell;
      if (hazard[fc]) originHazard = true;
      else if (unavailable[fc]) originUnavail = true;
    }
    if (originHazard && eligibleFrames.every(f => hazard[f * cells + origLoc.cell] || unavailable[f * cells + origLoc.cell])) {
      return 'hazard';
    }
    if (originUnavail && eligibleFrames.every(f => unavailable[f * cells + origLoc.cell])) {
      return 'unavailable';
    }
    const r0 = (origLoc.cell / C) | 0, c0 = origLoc.cell - r0 * C;
    let ringCells = 0, ringHazard = 0, ringUnavail = 0;
    for (let dr = -2; dr <= 2; dr++) {
      const nr = r0 + dr;
      if (nr < 0 || nr >= R) continue;
      for (let dc = -2; dc <= 2; dc++) {
        if (dr === 0 && dc === 0) continue;
        const nc = c0 + dc;
        if (nc < 0 || nc >= C) continue;
        const idx = nr * C + nc;
        ringCells++;
        if (eligibleFrames.every(f => hazard[f * cells + idx] === 1)) ringHazard++;
        else if (eligibleFrames.every(f => unavailable[f * cells + idx] === 1)) ringUnavail++;
      }
    }
    if (ringCells > 0 && ringHazard >= Math.ceil(ringCells * 0.6)) return 'hazard';
    if (ringCells > 0 && ringUnavail >= Math.ceil(ringCells * 0.6)) return 'unavailable';
    if (originHazard) return 'hazard';
    if (originUnavail) return 'unavailable';
    return 'no-lift';
  };

  const formatResponse = (reason: UnflyableReason | null, routes: SuggestedXcRoute[] = [], best?: Map<XcRouteMode, SuggestedXcRoute>): RouteEstimateResponse => {
    const openRoute = best?.get('open');
    const topRoute = routes[0];
    return {
      version: 1,
      model: lattice.model,
      buildId: lattice.buildId,
      origin: { lat: originTp.lat, lon: originTp.lon, ...(originTp.name ? { name: originTp.name } : {}), groundM: originGnd },
      localSolarDate: lattice.localSolarDate,
      ...(polar.id !== 'custom' ? { polar: polar.id } : {}),
      trimSpeedKmh: Math.round(polar.trimSpeedKmh * 10) / 10,
      summary: {
        maxOpenKm: openRoute?.distanceKm ?? 0,
        maxFaiTriangleKm: best?.get('fai')?.distanceKm ?? 0,
        maxFlatTriangleKm: best?.get('flat')?.distanceKm ?? 0,
        maxOutAndReturnKm: best?.get('oar')?.distanceKm ?? 0,
        recommendedMode: topRoute?.mode ?? null,
        bestStartFrame: topRoute?.startFrame ?? null,
        bestBearingDeg: openRoute && openRoute.turnpoints.length >= 2
          ? Math.round(bearingDeg(openRoute.turnpoints[0]!, openRoute.turnpoints.at(-1)!)) % 360
          : null,
        unflyableReason: reason
      },
      routes
    };
  };

  if (!F) return formatResponse('no-daylight');
  if (origLoc.clipped || !covered[origLoc.cell] || !land[origLoc.cell]) return formatResponse('outside-domain');

  const allDaylightFrames: number[] = [];
  for (let f = 0; f < F; f++) {
    if (daylight[f * cells + origLoc.cell]) allDaylightFrames.push(f);
  }
  if (!allDaylightFrames.length) return formatResponse('no-daylight');

  let minStartFrameIdx = 0;
  if (options.preferredStartMs != null && Number.isFinite(options.preferredStartMs)) {
    const reqMs = options.preferredStartMs;
    minStartFrameIdx = F;
    for (let i = 0; i < F; i++) {
      if (frames[i]!.validMs >= reqMs) {
        minStartFrameIdx = i;
        break;
      }
    }
  }

  const eligibleDaylightFrames = allDaylightFrames.filter(f => f >= minStartFrameIdx);
  if (!eligibleDaylightFrames.length) return formatResponse('no-daylight');

  const launchGndVal = originGnd ?? groundM[origLoc.cell]!;
  const minDepartureClearM = Math.max(250, polar.minClearanceM);
  const reqLaunchAltM = Math.max(launchGndVal + 250, crestM[origLoc.cell]! + minDepartureClearM);
  const validStarts = eligibleDaylightFrames.filter(f => {
    const fc = f * cells + origLoc.cell;
    return !hazard[fc] && !unavailable[fc]
      && climbMps[fc]! > 0.15
      && ceilingM[fc]! >= reqLaunchAltM;
  });

  if (!validStarts.length) {
    return formatResponse(diagnoseEmptyReason(eligibleDaylightFrames));
  }

  const rankedStarts = [...validStarts].sort((a, b) => solved.openM[b * cells + origLoc.cell]! - solved.openM[a * cells + origLoc.cell]!);
  const activeStarts: number[] = [validStarts[0]!];
  for (const f of rankedStarts) {
    if (activeStarts.length >= 3) break;
    if (!activeStarts.includes(f)) activeStarts.push(f);
  }

  const lastDaylightMs = frames[allDaylightFrames.at(-1)!]!.validMs;
  // Pass `allDaylightFrames` into `buildCandidateGraph` so `graph` is deterministic across `preferredStartMs` and matches external replay harnesses
  const graph = buildCandidateGraph(lattice, solved, originTp, origLoc, allDaylightFrames);
  const { evalChain } = createChainEvaluator(lattice, polar, graph, origLoc.cell, originGnd, allDaylightFrames);
  const { vertices, triVertexLimit, oarVertexLimit, pairDistM } = graph;
  const V = vertices.length;

  const best = new Map<XcRouteMode, SuggestedXcRoute>();
  const bestRankByMode = new Map<XcRouteMode, number>();

  const consider = (chain: readonly number[], f0: number, mode: XcRouteMode) => {
    const base = evalChain(chain, f0, mode, 0);
    if (!base) return;
    const curBestRank = bestRankByMode.get(mode) ?? -1;
    const optRank = rankRoute(base, lastDaylightMs, true);
    if (optRank <= curBestRank) return;
    const lateOk = evalChain(chain, f0, mode, 1_800_000) !== null;
    const verified: SuggestedXcRoute = { ...base, robustLate30m: lateOk };
    const vRank = rankRoute(verified, lastDaylightMs, lateOk);
    if (vRank > curBestRank) {
      bestRankByMode.set(mode, vRank);
      best.set(mode, verified);
    }
  };

  const want = options.mode ?? 'auto';

  for (let u = 1; u < V; u++) {
    const dM = pairDistM[u]!;
    for (const f0 of activeStarts) {
      if ((want === 'auto' || want === 'oar') && u < oarVertexLimit && dM * 2 <= MAX_SUGGESTED_ROUTE_M) {
        consider([0, u, 0], f0, 'oar');
      }
      if (want === 'auto' || want === 'open') {
        consider([0, u], f0, 'open');
      }
    }
  }

  const maxTriV = Math.min(V, triVertexLimit);
  const triPairs: { u: number; v: number; perimM: number; mult: number; mode: 'fai' | 'flat' }[] = [];
  for (let u = 1; u < maxTriV; u++) {
    const au = vertices[u]!, du = pairDistM[u]!;
    for (let v = u + 1; v < maxTriV; v++) {
      const av = vertices[v]!, dv = pairDistM[v]!;
      let dAz = Math.abs(au.azDeg - av.azDeg);
      if (dAz > 180) dAz = 360 - dAz;

      if ((want === 'auto' || want === 'open') && dAz <= 55) {
        const [mid, far] = du < dv ? [u, v] : [v, u];
        const farD = pairDistM[far]!, midD = pairDistM[mid]!;
        const twoLegM = midD + pairDistM[mid * V + far]!;
        const bestOpenKm = best.get('open')?.distanceKm ?? 0;
        if (twoLegM <= MAX_SUGGESTED_ROUTE_M && farD > bestOpenKm * 880 && farD > midD * 1.25) {
          for (const f0 of activeStarts) consider([0, mid, far], f0, 'open');
        }
      }

      if ((want === 'auto' || want === 'fai' || want === 'flat') && dAz >= 22 && dAz <= 148) {
        const d3 = pairDistM[u * V + v]!, perimM = du + dv + d3;
        if (perimM > MAX_SUGGESTED_ROUTE_M) continue;
        const minShare = Math.min(du, dv, d3) / perimM;
        if (minShare < FLAT_MIN_LEG_SHARE) continue;
        const tMode = minShare >= FAI_MIN_LEG_SHARE ? 'fai' : 'flat';
        const mult = minShare >= FAI_SCORE_MIN_LEG_SHARE ? XC_MULTIPLIERS.fai : XC_MULTIPLIERS[tMode];
        if (want === 'auto' || want === tMode) triPairs.push({ u, v, perimM, mult, mode: tMode });
      }
    }
  }

  triPairs.sort((a, b) => b.perimM * b.mult - a.perimM * a.mult);
  for (let p = 0; p < triPairs.length; p++) {
    const { u, v, perimM, mult, mode: tMode } = triPairs[p]!;
    const cut = bestRankByMode.get(tMode) ?? -1;
    if (cut > 0 && (perimM / 1000) * mult * 1.2305 + 0.1 <= cut) continue;
    for (const f0 of activeStarts) {
      consider([0, u, v, 0], f0, tMode);
      consider([0, v, u, 0], f0, tMode);
    }
  }

  const routes = [...best.values()].sort((a, b) => rankRoute(b, lastDaylightMs) - rankRoute(a, lastDaylightMs));
  return formatResponse(routes.length ? null : diagnoseEmptyReason(eligibleDaylightFrames), routes, best);
}
